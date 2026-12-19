import type {
  AnalysisToolScan,
  BrowserDetailRequest,
  BrowserDetailResponse,
  BrowserRequest,
  BrowserResponse,
  BrowserRowDetail,
  FleetDetailResponse,
  FleetResponse,
  SessionAnalysisPayload,
  StepBriefResponse,
} from "../shared/analysis.ts"
import type { StepBrief } from "../shared/browser.ts"
import { costChildren, costChildrenKey, reportedCostOf, type CostChild } from "../shared/cost.ts"
import type { Snapshot } from "../shared/estimate.ts"
import type { FleetDetail } from "../shared/fleet.ts"
import { headerAt, type HeaderDetail, type HeaderSummary } from "../shared/header.ts"
import { HOST_CONTRACT, REQUIRED_HOST_METHODS, type HostInfo } from "../shared/host.ts"
import { RPC_ID } from "../shared/rpcContract.ts"
import { STRUCTURE_MS } from "./panelSupport.ts"
import { costChildrenOf } from "./derive.ts"
import {
  bumpDatasetLocal,
  datasetOf,
  priceVersionOf,
  type AppState,
  type CompactionConfig,
  type Dataset,
  type FleetModelRequest,
  type Runtime,
} from "./state.ts"

/** Run async work on the host frame clock when available, else a microtask. */
export function spawnTask(fn: () => unknown): void {
  try {
    if (typeof task !== "undefined" && task && typeof task.spawn === "function") {
      task.spawn(() => {
        Promise.resolve(fn()).catch((error) => console.error(error))
      })
      return
    }
  } catch {
    // fall through to the microtask below
  }
  Promise.resolve()
    .then(fn)
    .catch((error) => console.error(error))
}

const PAGE_LIMIT = 50
const TAIL_LIMIT = 100

export function unwrapData(body: any): any {
  if (body !== null && typeof body === "object" && "data" in body) return body.data
  return body
}

export function rpcPayload(res: any): any {
  if (res === null || res === undefined) return undefined
  if (!res.ok) return undefined
  const json = res.json
  if (json === null || typeof json !== "object") return json
  if (json.output !== undefined) return json.output
  if (json.data !== null && typeof json.data === "object" && json.data.output !== undefined) return json.data.output
  return json
}

export async function requestJson(
  rt: Runtime,
  serverId: string,
  directory: string | undefined,
  method: "GET" | "POST",
  path: string,
  body?: any,
): Promise<{ ok: boolean; data?: any; error?: string; raw?: any }> {
  try {
    const options: any = { server: serverId }
    if (directory !== undefined && directory !== "") options.directory = directory
    const res = await rt.services.Server.RequestAsync(method, path, body, options)
    if (!res || !res.ok) return { ok: false, error: res?.error ?? `HTTP ${res?.status ?? 0}`, raw: res }
    return { ok: true, data: res.json ?? res.text, raw: res }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function rpcCall(
  rt: Runtime,
  serverId: string,
  directory: string | undefined,
  method: string,
  input: any,
): Promise<any | undefined> {
  try {
    const options: any = { server: serverId }
    if (directory !== undefined && directory !== "") options.directory = directory
    const res = await rt.services.Server.RpcAsync(RPC_ID, method, input, options)
    return rpcPayload(res)
  } catch {
    return undefined
  }
}

export function hostStaleOf(state: AppState): boolean {
  if (state.hostProbeFailed) return true
  const info = state.hostInfo
  if (info === undefined) return false
  const methods = info.methods
  if (!Array.isArray(methods)) return true
  return info.contract !== HOST_CONTRACT || REQUIRED_HOST_METHODS.some((name) => !methods.includes(name as any))
}

/** Probe the host half once per window and fetch the models.dev catalogue through it. */
export function probeHost(rt: Runtime): void {
  if (rt.state.hostProbed || rt.state.hostProbePending) return
  rt.state.hostProbePending = true
  spawnTask(async () => {
    const info = await rpcCall(rt, "local", undefined, "hello", {})
    if (rt.state.revoked) return
    rt.state.hostProbePending = false
    rt.state.hostProbed = true
    if (info && typeof info === "object") {
      rt.state.hostInfo = info as HostInfo
      rt.state.hostProbeFailed = false
    } else {
      rt.state.hostProbeFailed = true
    }
    rt.fire()
  })
}

const PRICE_TTL = 60 * 60 * 1000
const PRICE_RETRY = 30 * 1000
export function loadPrices(rt: Runtime, directory: string, force = false): void {
  const state = rt.state
  if (state.pricePending.has(directory)) return
  const now = Date.now()
  const known = state.priceVersions.get(directory)
  const failedAt = state.priceFailedAt.get(directory) ?? 0
  if (!force && known !== undefined && now - state.priceAt < PRICE_TTL) return
  if (!force && known === undefined && failedAt !== 0 && now - failedAt < PRICE_RETRY) return
  state.pricePending.add(directory)
  spawnTask(async () => {
    const payload = await rpcCall(rt, "local", directory === "" ? undefined : directory, "prices", {})
    state.pricePending.delete(directory)
    if (state.revoked) return
    if (payload !== null && typeof payload === "object" && payload.ready === true && typeof payload.version === "number") {
      const changed = state.priceVersions.get(directory) !== payload.version
      state.priceVersions.set(directory, payload.version)
      state.priceAt = Date.now()
      state.priceFailedAt.delete(directory)
      if (changed) {
        for (const ds of state.datasets.values()) {
          if (ds.directory === directory && (ds.analysis !== undefined || ds.analysisPending === true)) requestAnalysis(rt, ds)
        }
        rt.fire()
      }
      return
    }
    state.priceFailedAt.set(directory, Date.now())
  })
}

/** Fetch /api/config once per session and merge the document compaction block. */
export function ensureConfig(rt: Runtime, ds: Dataset): void {
  if (ds.configLoaded) return
  ds.configLoaded = true
  spawnTask(async () => {
    const res = await requestJson(rt, ds.serverId, ds.directory, "GET", "/api/config")
    if (rt.state.revoked) return
    if (!res.ok) return
    const body = res.data
    const entries: any[] = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : []
    const merged = entries
      .filter((entry) => entry?.type === "document")
      .reduce<CompactionConfig>((acc, entry) => ({ ...acc, ...(entry.info?.compaction ?? {}) }), {})
    ds.config = merged
    rt.fire()
  })
}

export function ensureInfo(rt: Runtime, ds: Dataset, force = false): void {
  if (!force && (ds.info !== undefined || ds.cache.infoPending === true || ds.cache.infoFailed === true)) return
  ds.cache.infoPending = true
  ds.cache.infoFailed = false
  spawnTask(async () => {
    try {
      const res = await requestJson(rt, ds.serverId, ds.directory, "GET", `/api/session/${encodeURIComponent(ds.id)}`)
      if (rt.state.revoked) return
      if (!res.ok) {
        ds.cache.infoFailed = true
        return
      }
      const info = unwrapData(res.data)
      if (info && typeof info === "object") {
        ds.info = info
        const directory = info.location?.directory ?? info.directory
        const changed = typeof directory === "string" && directory !== "" && directory !== ds.directory
        if (typeof directory === "string" && directory !== "") ds.directory = directory
        if (changed) {
          loadPrices(rt, ds.directory)
          if (ds.revision > 0) requestAnalysis(rt, ds)
        }
        rt.bump("data")
      } else {
        ds.cache.infoFailed = true
      }
    } finally {
      ds.cache.infoPending = false
    }
  })
}

export function ensureSnapshot(rt: Runtime, ds: Dataset): void {
  if (ds.snapshotLoading) return
  ds.snapshotLoading = true
  spawnTask(async () => {
    try {
      const payload = await rpcCall(rt, ds.serverId, ds.directory, "snapshot", { sessionID: ds.id })
      if (rt.state.revoked) return
      ds.snapshot = (payload?.snapshot ?? undefined) as Snapshot | undefined
      ds.snapshotLoaded = true
      rt.bump("data")
    } finally {
      ds.snapshotLoading = false
    }
  })
}

function headersSigOf(ds: Dataset): string {
  const list = ds.headers ?? []
  const tail = list[list.length - 1]
  return `${list.length}:${tail?.at ?? 0}:${tail?.systemHash ?? ""}:${tail?.toolsHash ?? ""}`
}

function costInputOf(rt: Runtime, ds: Dataset): { readonly children: CostChild[]; readonly key: string } {
  const children = costChildren(costChildrenOf(rt, ds))
  return { children, key: costChildrenKey(children) }
}

function analysisStampOf(rt: Runtime, ds: Dataset, childrenKey: string): string {
  return `${ds.revision}|${ds.directory}|${headersSigOf(ds)}|${priceVersionOf(rt.state, ds.directory)}|${childrenKey}`
}

function sessionInput(ds: Dataset): { sessionID: string; workspace?: string } {
  return ds.directory === "" ? { sessionID: ds.id } : { sessionID: ds.id, workspace: ds.directory }
}

export function reloadHeaders(rt: Runtime, ds: Dataset): void {
  ds.headersLoaded = false
  ds.cache.headersPending = false
  ds.cache.headersFailed = false
  ds.headerError = undefined
  ensureHeaders(rt, ds)
}

export function ensureHeaders(rt: Runtime, ds: Dataset): void {
  if (ds.headersLoaded || ds.cache.headersPending) return
  ds.cache.headersPending = true
  spawnTask(async () => {
    try {
      const payload = await rpcCall(rt, ds.serverId, ds.directory, "headers", { sessionID: ds.id })
      if (rt.state.revoked) return
      if (payload === null || payload === undefined || !Array.isArray(payload.headers)) {
        ds.headers = []
        ds.headersLoaded = true
        ds.cache.headersFailed = true
        ds.headerError = "headers"
        ds.headerLoading = false
        rt.bump("structure")
        rt.fire()
        return
      }
      const list = payload.headers as HeaderSummary[]
      const hadSig = ds.cache.headersSig as string | undefined
      ds.headers = list
      ds.headersLoaded = true
      ds.cache.headersFailed = false
      if (ds.headerError === "headers") ds.headerError = undefined
      const nextSig = headersSigOf(ds)
      ds.cache.headersSig = nextSig
      rt.bump("structure")
      rt.fire()
      if (hadSig !== undefined && hadSig !== nextSig && ds.revision > 0) requestAnalysis(rt, ds)
    } finally {
      ds.cache.headersPending = false
    }
  })
}

/** Ask the host for the session's compact statistics; stale or outdated replies are retried. */
export function requestAnalysis(rt: Runtime, ds: Dataset, attempt = 0): void {
  if (rt.state.revoked) return
  const costInput = costInputOf(rt, ds)
  const stamp = analysisStampOf(rt, ds, costInput.key)
  if (ds.analysis !== undefined && ds.cache.analysisStamp === stamp) return
  if (ds.analysisPending) {
    if (ds.cache.analysisPendingStamp !== stamp) ds.analysisAgain = true
    return
  }
  ds.analysisPending = true
  ds.analysisAgain = false
  ds.analysisFailed = false
  ds.cache.analysisPendingStamp = stamp
  const headersAtRequest = headersSigOf(ds)
  const workspaceAtRequest = ds.directory
  const childrenKeyAtRequest = costInput.key
  const childrenAtRequest = costInput.children
  spawnTask(async () => {
    let retry = false
    try {
      const payload = (await rpcCall(rt, ds.serverId, ds.directory, "analyze", {
        ...sessionInput(ds),
        children: childrenAtRequest,
      })) as SessionAnalysisPayload | undefined
      if (rt.state.revoked) return
      if (payload === null || payload === undefined || typeof payload.revision !== "number") {
        ds.analysisFailed = true
        rt.fire()
        return
      }
      if (payload.revision < ds.revision) {
        retry = true
        return
      }
      if (payload.revision > ds.revision) {
        ds.revision = payload.revision
        ds.toolScanFailed = false
      }
      if (typeof payload.priceVersion === "number" && payload.priceVersion > priceVersionOf(rt.state, ds.directory)) {
        rt.state.priceVersions.set(ds.directory, payload.priceVersion)
      }
      ds.messageCount = typeof payload.messageCount === "number" ? payload.messageCount : ds.messageCount
      ds.analysis = payload
      ds.analysisVersion = (ds.analysisVersion ?? 0) + 1
      ds.analysisFailed = false
      const hostPriceVersion = typeof payload.priceVersion === "number" ? payload.priceVersion : priceVersionOf(rt.state, ds.directory)
      const headersOk = headersSigOf(ds) === headersAtRequest
      const workspaceOk = ds.directory === workspaceAtRequest
      const childrenOk = costInputOf(rt, ds).key === childrenKeyAtRequest
      const priceCurrent = hostPriceVersion >= priceVersionOf(rt.state, ds.directory)
      if (headersOk && workspaceOk && childrenOk && priceCurrent) {
        // Keep the host's newer price version so a still-pending price RPC does not force a second pass.
        ds.cache.analysisStamp = `${ds.revision}|${ds.directory}|${headersAtRequest}|${hostPriceVersion}|${childrenKeyAtRequest}`
      } else if (headersOk && workspaceOk && childrenOk && attempt >= 1) {
        // The host is authoritative after a retry: adopt its version instead of looping.
        rt.state.priceVersions.set(ds.directory, hostPriceVersion)
        ds.cache.analysisStamp = `${ds.revision}|${ds.directory}|${headersAtRequest}|${hostPriceVersion}|${childrenKeyAtRequest}`
      } else {
        retry = true
      }
      rt.bump("data")
    } finally {
      ds.analysisPending = false
      if (rt.state.revoked) return
      if (ds.analysisAgain) {
        ds.analysisAgain = false
        requestAnalysis(rt, ds)
      } else if (retry) {
        if (attempt < 2) requestAnalysis(rt, ds, attempt + 1)
        else {
          ds.analysisFailed = true
          rt.fire()
        }
      }
    }
  })
}

function applyIngest(ds: Dataset, response: any): boolean {
  if (response === null || typeof response !== "object") return false
  if (typeof response.revision !== "number" || typeof response.count !== "number") return false
  ds.revision = response.revision
  ds.messageCount = response.count
  ds.toolScanFailed = false
  ds.analysisFailed = false
  return true
}

async function ingestPage(rt: Runtime, ds: Dataset, mode: "reset" | "append" | "upsert", messages: any[]): Promise<boolean> {
  // Attachments travel with the page so browserDetail can return them lazily for expanded rows.
  const payload = await rpcCall(rt, ds.serverId, ds.directory, "ingest", {
    ...sessionInput(ds),
    mode,
    messages,
  })
  if (rt.state.revoked) return false
  return applyIngest(ds, payload)
}

/** Stream every history page into the host's analysis store, oldest first. */
export async function fetchAllMessages(rt: Runtime, ds: Dataset): Promise<boolean> {
  const encoded = encodeURIComponent(ds.id)
  let cursor: string | undefined
  let reset = true
  // shortcut: cap at 500 pages (25k messages at limit 50); larger sessions truncate at the tail.
  for (let page = 0; page < 500; page++) {
    const path = cursor !== undefined
      ? `/api/session/${encoded}/message?cursor=${encodeURIComponent(cursor)}&limit=${PAGE_LIMIT}`
      : `/api/session/${encoded}/message?limit=${PAGE_LIMIT}&order=asc`
    const res = await requestJson(rt, ds.serverId, ds.directory, "GET", path)
    if (rt.state.revoked) return false
    if (!res.ok) {
      ds.loadError = res.error ?? "load failed"
      return false
    }
    const body = res.data
    const data: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
    const ok = await ingestPage(rt, ds, reset ? "reset" : "append", data)
    reset = false
    if (!ok) {
      ds.loadError = ds.loadError ?? "ingest failed"
      return false
    }
    const next = body?.cursor?.next
    if (typeof next !== "string" || next === "" || data.length === 0) break
    cursor = next
  }
  return true
}

/** Fetch the newest page and upsert it into the host store. */
export async function fetchTail(rt: Runtime, ds: Dataset): Promise<boolean> {
  const encoded = encodeURIComponent(ds.id)
  const res = await requestJson(rt, ds.serverId, ds.directory, "GET", `/api/session/${encoded}/message?limit=${TAIL_LIMIT}&order=desc`)
  if (rt.state.revoked) return false
  if (!res.ok) return false
  const body = res.data
  const data: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
  const asc = data.slice().reverse()
  return ingestPage(rt, ds, "upsert", asc)
}

/** Full initial load for the panel's session. */
export function ensureSession(rt: Runtime, sessionId: string, serverId = "local", directory = ""): void {
  const ds = datasetOf(rt.state, sessionId, serverId, directory)
  probeHost(rt)
  ensureConfig(rt, ds)
  ensureInfo(rt, ds)
  ensureHeaders(rt, ds)
  loadPrices(rt, ds.directory)
  if (ds.snapshotLoaded !== true) ensureSnapshot(rt, ds)
  if (ds.loaded) {
    if (ds.revision > 0 && ds.analysis === undefined && !ds.analysisPending && !ds.analysisFailed) requestAnalysis(rt, ds)
    return
  }
  if (ds.loadingHistory) return
  ds.loadingHistory = true
  ds.loadError = undefined
  rt.bump("ui")
  spawnTask(async () => {
    const ok = await fetchAllMessages(rt, ds)
    ds.loadingHistory = false
    ds.loaded = ok
    if (ok) ds.loadError = undefined
    if (ds.revision > 0) requestAnalysis(rt, ds)
    rt.bump("structure")
    rt.bump("settle")
    rt.bump("data")
  })
}

/** Re-read the tail, and metadata when the host supports it. */
export function refreshSession(rt: Runtime, sessionId: string, serverId = "local", directory = ""): void {
  const ds = datasetOf(rt.state, sessionId, serverId, directory)
  probeHost(rt)
  ensureInfo(rt, ds, true)
  ensureConfig(rt, ds)
  ds.childrenLoaded = false
  ds.childrenLoading = false
  ds.cache.browser = undefined
  ds.cache.browserDetails = undefined
  ds.cache.briefs = undefined
  ds.cache.commandOutputs = undefined
  ds.cache.infoFailed = false
  ds.analysisFailed = false
  ds.toolScanFailed = false
  ds.snapshotLoaded = false
  reloadHeaders(rt, ds)
  ensureSnapshot(rt, ds)
  loadPrices(rt, ds.directory, true)
  spawnTask(async () => {
    if (!ds.loaded && !ds.loadingHistory) {
      ensureSession(rt, sessionId, serverId, directory)
      return
    }
    const ok = await fetchTail(rt, ds)
    if (ok) {
      ds.loaded = true
      requestAnalysis(rt, ds)
      rt.bump("structure")
      rt.bump("settle")
      rt.bump("data")
    }
    const fleet = rt.state.fleet
    if (fleet.familyFor === sessionId || fleet.loadedFamily === sessionId) {
      rt.state.fleetModelFailedKey = undefined
      rt.state.fleetDetailFailed.clear()
      ensureFleet(rt, sessionId, serverId, directory, true)
    }
  })
  const missing = rt.state.fileMissing.get(sessionId)
  if (missing !== undefined) missing.clear()
  rt.state.fileChecks.get(sessionId)?.clear()
  rt.bump("ui")
}

/** Request the detailed header snapshot for a timestamp, caching by system/tools hashes. */
/** Retry the host analysis after an explicit user action. */
export function retryAnalysis(rt: Runtime, ds: Dataset): void {
  if (ds.analysisPending === true) return
  ds.analysisFailed = false
  requestAnalysis(rt, ds)
  rt.fire()
}

export function requestHeader(rt: Runtime, ds: Dataset, at: number | undefined): void {
  if (at === undefined) {
    if (ds.header !== undefined || ds.headerLoading) {
      ds.header = undefined
      ds.headerLoading = false
    }
    ds.headerKey = undefined
    ds.headerRequestedAt = undefined
    return
  }
  ds.headerRequestedAt = at
  if (!ds.headersLoaded) {
    if (ds.header !== undefined) ds.header = undefined
    ds.headerLoading = true
    return
  }
  if (ds.cache.headersFailed === true) {
    ds.header = undefined
    ds.headerLoading = false
    return
  }
  const versions = ds.headers ?? []
  const summary = headerAt(versions, at)
  if (summary === undefined) {
    ds.header = null
    ds.headerLoading = false
    ds.headerKey = undefined
    ds.headerError = undefined
    return
  }
  const key = `${summary.systemHash}:${summary.toolsHash}`
  if (ds.headerKey === key && (ds.header !== undefined || ds.headerLoading)) return
  ds.headerKey = key
  const cached = ds.cache.headerDetails?.get(key)
  if (cached !== undefined) {
    ds.header = cached
    ds.headerLoading = false
    ds.headerError = undefined
    return
  }
  ds.header = undefined
  ds.headerLoading = true
  ds.headerError = undefined
  const detailKey = key
  spawnTask(async () => {
    const payload = await rpcCall(rt, ds.serverId, ds.directory, "header", { sessionID: ds.id, at })
    if (rt.state.revoked) return
    if (ds.headerKey !== detailKey) return
    if (payload === null || payload === undefined || typeof payload !== "object" || !("header" in payload)) {
      ds.header = undefined
      ds.headerLoading = false
      ds.headerError = "request"
      rt.bump("data")
      return
    }
    const detail = (payload.header ?? null) as HeaderDetail | null
    if (detail !== null) {
      let map = ds.cache.headerDetails as Map<string, HeaderDetail> | undefined
      if (map === undefined) {
        map = new Map<string, HeaderDetail>()
        ds.cache.headerDetails = map
      }
      map.set(detailKey, detail)
      if (map.size > 16) map.delete(map.keys().next().value as string)
      ds.header = detail
    } else {
      ds.header = null
    }
    ds.headerLoading = false
    ds.headerError = undefined
    rt.bump("data")
  })
}

/** Clear a header failure and request the currently selected snapshot again. */
export function retryHeader(rt: Runtime, ds: Dataset): void {
  const failedHeaders = ds.cache.headersFailed === true || ds.headerError === "headers"
  ds.headerError = undefined
  ds.headerKey = undefined
  ds.cache.headersFailed = false
  if (!failedHeaders && ds.headersLoaded === true && ds.headerRequestedAt !== undefined) {
    requestHeader(rt, ds, ds.headerRequestedAt)
  } else {
    reloadHeaders(rt, ds)
  }
  rt.fire()
}

/** Load the file/command scan on demand for the Details view. */
export function ensureToolScan(rt: Runtime, ds: Dataset, force = false): void {
  if (rt.state.revoked || ds.revision <= 0) return
  if (!force && ds.toolScan !== undefined && ds.toolScan.revision === ds.revision) return
  if (ds.toolScanPending) {
    if (ds.cache.toolScanPendingRevision !== ds.revision) ds.cache.toolScanAgain = true
    return
  }
  if (!force && ds.toolScanFailed === true) return
  ds.toolScanPending = true
  ds.toolScanFailed = false
  ds.cache.toolScanAgain = false
  const revisionAtRequest = ds.revision
  ds.cache.toolScanPendingRevision = revisionAtRequest
  spawnTask(async () => {
    let retry = false
    try {
      const payload = (await rpcCall(rt, ds.serverId, ds.directory, "toolScan", sessionInput(ds))) as
        | AnalysisToolScan
        | undefined
      if (rt.state.revoked) return
      if (
        payload === null ||
        payload === undefined ||
        typeof payload.revision !== "number" ||
        !Array.isArray(payload.commands) ||
        !Array.isArray(payload.files)
      ) {
        ds.toolScanFailed = true
        return
      }
      if (payload.revision !== ds.revision) {
        if (ds.revision !== revisionAtRequest) retry = true
        else ds.toolScanFailed = true
        return
      }
      ds.toolScan = payload
      ds.toolScanFailed = false
      rt.bump("data")
    } finally {
      ds.toolScanPending = false
      if (rt.state.revoked) return
      if (ds.cache.toolScanAgain === true) retry = true
      if (retry) {
        ds.cache.toolScanAgain = false
        ds.toolScanFailed = false
        ensureToolScan(rt, ds)
      } else if (ds.toolScanFailed === true) {
        rt.fire()
      }
    }
  })
}

/** Explicit retry for a failed file/command scan. */
export function retryToolScan(rt: Runtime, ds: Dataset): void {
  if (ds.toolScanPending === true) return
  ds.toolScanFailed = false
  ensureToolScan(rt, ds, true)
  rt.fire()
}

interface BriefState {
  map: Map<string, StepBrief>
  pending: Set<string>
  failed: Set<string>
}

function briefStateOf(ds: Dataset): BriefState {
  let state = ds.cache.briefs as BriefState | undefined
  if (state === undefined) {
    state = { map: new Map(), pending: new Set(), failed: new Set() }
    ds.cache.briefs = state
  }
  return state
}

/** Lazily fetch the hovered step's brief from the host. */
export function ensureStepBrief(rt: Runtime, ds: Dataset, stepID: string): StepBrief | undefined {
  if (rt.state.revoked || ds.revision <= 0) return undefined
  const cache = briefStateOf(ds)
  const key = `${ds.revision}|${stepID}`
  const hit = cache.map.get(key)
  if (hit !== undefined) return hit
  if (cache.pending.has(key) || cache.failed.has(key)) return undefined
  cache.pending.add(key)
  spawnTask(async () => {
    const payload = (await rpcCall(rt, ds.serverId, ds.directory, "brief", { sessionID: ds.id, stepID })) as
      | StepBriefResponse
      | undefined
    if (rt.state.revoked) return
    cache.pending.delete(key)
    const brief = payload?.brief
    if (brief !== null && brief !== undefined && typeof brief === "object") {
      cache.map.set(key, brief as StepBrief)
      if (cache.map.size > 64) cache.map.delete(cache.map.keys().next().value as string)
      rt.fire()
    } else {
      cache.failed.add(key)
      if (cache.failed.size > 64) cache.failed.delete(cache.failed.keys().next().value as string)
      rt.fire()
    }
  })
  return undefined
}

export function stepBriefStatusOf(ds: Dataset, stepID: string): "ready" | "pending" | "failed" | "idle" {
  const cache = ds.cache.briefs as BriefState | undefined
  if (cache === undefined) return "idle"
  const key = `${ds.revision}|${stepID}`
  if (cache.map.has(key)) return "ready"
  if (cache.failed.has(key)) return "failed"
  if (cache.pending.has(key)) return "pending"
  return "idle"
}

/** Retry a failed step brief after the user asks for it. */
export function retryStepBrief(rt: Runtime, ds: Dataset, stepID: string): void {
  const cache = briefStateOf(ds)
  cache.failed.delete(`${ds.revision}|${stepID}`)
  rt.fire()
}

interface CommandOutputState {
  map: Map<string, string>
  pending: Set<string>
  failed: Set<string>
}

function commandOutputStateOf(ds: Dataset): CommandOutputState {
  let state = ds.cache.commandOutputs as CommandOutputState | undefined
  if (state === undefined) {
    state = { map: new Map(), pending: new Set(), failed: new Set() }
    ds.cache.commandOutputs = state
  }
  return state
}

/** Lazily fetch one command's stdout when its row expands. */
export function ensureCommandOutput(
  rt: Runtime,
  ds: Dataset,
  id: string,
): { output?: string; pending: boolean; failed: boolean } {
  const cache = commandOutputStateOf(ds)
  const key = `${ds.revision}|${id}`
  if (cache.map.has(key)) return { output: cache.map.get(key) as string, pending: false, failed: false }
  if (cache.failed.has(key)) return { pending: false, failed: true }
  if (cache.pending.has(key)) return { pending: true, failed: false }
  cache.pending.add(key)
  spawnTask(async () => {
    const payload = (await rpcCall(rt, ds.serverId, ds.directory, "commandOutput", { sessionID: ds.id, id })) as
      | { output?: string }
      | undefined
    if (rt.state.revoked) return
    cache.pending.delete(key)
    if (payload !== null && payload !== undefined && typeof payload === "object" && typeof payload.output === "string") {
      cache.map.set(key, payload.output)
      if (cache.map.size > 64) cache.map.delete(cache.map.keys().next().value as string)
      cache.failed.delete(key)
    } else {
      cache.failed.add(key)
      if (cache.failed.size > 64) cache.failed.delete(cache.failed.keys().next().value as string)
    }
    bumpDatasetLocal(ds, "commands")
    rt.fire()
  })
  return { pending: true, failed: false }
}

/** Clear a cached command-output failure and let the next render request it again. */
export function retryCommandOutput(rt: Runtime, ds: Dataset, id: string): void {
  const cache = commandOutputStateOf(ds)
  cache.failed.delete(`${ds.revision}|${id}`)
  bumpDatasetLocal(ds, "commands")
  rt.fire()
}

/** Read a cached command output without starting a fetch. */
export function commandOutputOf(ds: Dataset, id: string): string | undefined {
  const cache = commandOutputStateOf(ds)
  const key = `${ds.revision}|${id}`
  return cache.map.get(key)
}

interface BrowserSlot {
  wanted?: { key: string; scopeKey: string; input: BrowserRequest }
  running: boolean
  failedKey?: string
}

interface BrowserEntry {
  readonly key: string
  readonly scopeKey: string
  readonly data: BrowserResponse
}

interface BrowserCacheState {
  readonly entries: Map<string, BrowserEntry>
  readonly main: BrowserSlot
  readonly delta: BrowserSlot
}

function browserCacheOf(ds: Dataset): BrowserCacheState {
  let cache = ds.cache.browser as BrowserCacheState | undefined
  if (cache === undefined) {
    cache = {
      entries: new Map(),
      main: { running: false },
      delta: { running: false },
    }
    ds.cache.browser = cache
  }
  return cache
}

export interface BrowserView {
  readonly data?: BrowserResponse
  readonly exact: boolean
  readonly pending: boolean
  readonly failed: boolean
}

/** Return the cached light browser groups and keep the host request in sync with the wanted key. */
export function ensureBrowser(
  rt: Runtime,
  ds: Dataset,
  slotName: "main" | "delta",
  input: BrowserRequest,
  key: string,
  scopeKey: string,
): BrowserView {
  const cache = browserCacheOf(ds)
  const hit = cache.entries.get(key)
  let view: BrowserView = { data: hit?.data, exact: hit !== undefined, pending: false, failed: false }
  if (hit === undefined) {
    for (const entry of cache.entries.values()) {
      if (entry.scopeKey === scopeKey) view = { data: entry.data, exact: false, pending: false, failed: false }
    }
  }
  const slot = cache[slotName]
  if (slot.wanted?.key !== key) slot.wanted = { key, scopeKey, input }
  const failed = slot.failedKey === key
  const pending = !failed && hit === undefined && slot.wanted?.key === key
  view = { ...view, pending, failed }
  if (rt.state.revoked) return view
  if (hit !== undefined || slot.failedKey === key || slot.running) return view
  slot.running = true
  spawnTask(async () => {
    try {
      for (;;) {
        if (rt.state.revoked) return
        const want = slot.wanted
        if (want === undefined) return
        if (cache.entries.has(want.key) || slot.failedKey === want.key) return
        const payload = (await rpcCall(rt, ds.serverId, ds.directory, "browser", want.input)) as
          | BrowserResponse
          | undefined
        if (rt.state.revoked) return
        const current = slot.wanted
        if (payload !== null && payload !== undefined && Array.isArray(payload.groups)) {
          const response = payload as BrowserResponse
          cache.entries.delete(want.key)
          cache.entries.set(want.key, { key: want.key, scopeKey: want.scopeKey, data: response })
          if (cache.entries.size > 8) cache.entries.delete(cache.entries.keys().next().value as string)
          if (current?.key === want.key) {
            bumpDatasetLocal(ds, "browser")
            rt.fire()
            return
          }
          continue
        }
        if (current?.key === want.key) {
          slot.failedKey = want.key
          bumpDatasetLocal(ds, "browser")
          rt.fire()
          return
        }
      }
    } finally {
      slot.running = false
    }
  })
  return view
}

/** Clear a failed browser-list request so the next render retries it. */
export function retryBrowser(rt: Runtime, ds: Dataset): void {
  const cache = browserCacheOf(ds)
  cache.main.failedKey = undefined
  cache.delta.failedKey = undefined
  bumpDatasetLocal(ds, "browser")
  rt.fire()
}

interface BrowserDetailsCache {
  scopeKey?: string
  readonly map: Map<string, BrowserRowDetail>
  readonly pending: Set<string>
  readonly failed: Set<string>
}

function browserDetailsCacheOf(ds: Dataset): BrowserDetailsCache {
  let cache = ds.cache.browserDetails as BrowserDetailsCache | undefined
  if (cache === undefined) {
    cache = { map: new Map(), pending: new Set(), failed: new Set() }
    ds.cache.browserDetails = cache
  }
  return cache
}

export type BrowserDetailBase = Omit<BrowserDetailRequest, "ids">

export function browserDetailOf(ds: Dataset, id: string): BrowserRowDetail | undefined {
  const cache = ds.cache.browserDetails as BrowserDetailsCache | undefined
  return cache?.map.get(id)
}

export function browserDetailStatusOf(ds: Dataset, id: string): "ready" | "pending" | "failed" | "idle" {
  const cache = ds.cache.browserDetails as BrowserDetailsCache | undefined
  if (cache === undefined) return "idle"
  if (cache.map.has(id)) return "ready"
  if (cache.failed.has(id)) return "failed"
  if (cache.pending.has(id)) return "pending"
  return "idle"
}

/** Clear one failed browser-row detail request so the next render fetches it again. */
export function retryBrowserDetail(rt: Runtime, ds: Dataset, id: string): void {
  const cache = browserDetailsCacheOf(ds)
  if (cache.scopeKey !== undefined) cache.failed.delete(id)
  bumpDatasetLocal(ds, "browser")
  rt.fire()
}

/** Fetch the heavy fields (texts, schemas, attachments) only for expanded browser rows. */
export function ensureBrowserDetails(
  rt: Runtime,
  ds: Dataset,
  input: BrowserDetailBase,
  scopeKey: string,
  ids: readonly string[],
): void {
  if (rt.state.revoked || ids.length === 0 || ds.revision <= 0) return
  const cache = browserDetailsCacheOf(ds)
  if (cache.scopeKey !== scopeKey) {
    cache.scopeKey = scopeKey
    cache.map.clear()
    cache.pending.clear()
    cache.failed.clear()
  }
  const missing: string[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    if (cache.map.has(id) || cache.pending.has(id) || cache.failed.has(id)) continue
    missing.push(id)
  }
  if (missing.length === 0) return
  for (const id of missing) cache.pending.add(id)
  const missingIds = missing.slice()
  spawnTask(async () => {
    const payload = (await rpcCall(rt, ds.serverId, ds.directory, "browserDetail", {
      ...input,
      ids: missingIds,
    })) as BrowserDetailResponse | undefined
    if (rt.state.revoked) return
    if (cache.scopeKey !== scopeKey) return
    const details = payload?.details
    if (details !== null && details !== undefined && typeof details === "object") {
      const table = details as Record<string, BrowserRowDetail>
      for (const id of missingIds) {
        cache.pending.delete(id)
        const detail = table[id]
        if (detail !== null && detail !== undefined && typeof detail === "object") {
          cache.map.delete(id)
          cache.map.set(id, detail)
          if (cache.map.size > 128) cache.map.delete(cache.map.keys().next().value as string)
        } else {
          cache.failed.add(id)
        }
      }
      if (cache.failed.size > 128) {
        while (cache.failed.size > 128) cache.failed.delete(cache.failed.keys().next().value as string)
      }
    } else {
      for (const id of missingIds) {
        cache.pending.delete(id)
        cache.failed.add(id)
      }
      if (cache.failed.size > 128) {
        while (cache.failed.size > 128) cache.failed.delete(cache.failed.keys().next().value as string)
      }
    }
    bumpDatasetLocal(ds, "browser")
    rt.fire()
  })
}

/** Load direct children of a session (one paged list call). */
export async function fetchChildren(rt: Runtime, parentId: string, serverId: string, directory: string): Promise<string[]> {
  const ids: string[] = []
  let cursor: string | undefined
  let complete = true
  for (let page = 0; page < 50; page++) {
    const query = cursor !== undefined
      ? `?cursor=${encodeURIComponent(cursor)}`
      : `?parentID=${encodeURIComponent(parentId)}&limit=100`
    const res = await requestJson(rt, serverId, directory, "GET", `/api/session${query}`)
    if (rt.state.revoked) {
      complete = false
      break
    }
    if (!res.ok) {
      complete = false
      break
    }
    const body = res.data
    const data: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
    for (const info of data) {
      if (info === null || typeof info !== "object" || typeof info.id !== "string") continue
      ids.push(info.id)
      const child = datasetOf(rt.state, info.id, serverId, info.location?.directory ?? info.directory ?? directory)
      child.info = child.info === undefined || child.info.parentID === undefined ? { ...info, parentID: info.parentID ?? parentId } : child.info
    }
    const next = body?.cursor?.next
    if (typeof next !== "string" || next === "" || data.length === 0) break
    if (page === 49) {
      complete = false
      break
    }
    cursor = next
  }
  if (complete) {
    rt.state.childrenByParent.set(parentId, ids.slice())
  } else if (ids.length > 0) {
    const previous = rt.state.childrenByParent.get(parentId) ?? []
    const set = new Set([...previous, ...ids])
    rt.state.childrenByParent.set(parentId, [...set])
  }
  return ids
}

export function reloadChildren(rt: Runtime, ds: Dataset): void {
  if (ds.childrenLoading) {
    ds.cache.childrenAgain = true
    return
  }
  ds.childrenLoaded = false
  ensureChildren(rt, ds.id, ds.serverId, ds.directory)
}

export function ensureChildren(rt: Runtime, sessionId: string, serverId: string, directory: string): void {
  const ds = datasetOf(rt.state, sessionId, serverId, directory)
  if (ds.childrenLoaded || ds.childrenLoading) return
  ds.childrenLoading = true
  spawnTask(async () => {
    const ids = await fetchChildren(rt, sessionId, serverId, directory)
    ds.childrenLoading = false
    ds.childrenLoaded = true
    ds.children = ids
    rt.bump("data")
    rt.bump("fleet")
    if (ds.loaded && ds.revision > 0) requestAnalysis(rt, ds)
    if (ds.cache.childrenAgain === true) {
      ds.cache.childrenAgain = false
      reloadChildren(rt, ds)
    }
  })
}

const FAMILY_MAX = 200
const FAMILY_DEPTH = 8

/** Ancestors from the current session to its root, guarding against cycles. */
async function ancestorChain(rt: Runtime, sessionId: string, serverId: string, directory: string): Promise<string[]> {
  const chain: string[] = [sessionId]
  const seen = new Set<string>(chain)
  let current = datasetOf(rt.state, sessionId, serverId, directory)
  ensureInfo(rt, current)
  // Wait for the info if it was just requested by reading one more time later; try a direct request here.
  for (let depth = 0; depth < 32; depth++) {
    let info = current.info
    if (info === undefined) {
      const res = await requestJson(rt, serverId, current.directory || directory, "GET", `/api/session/${encodeURIComponent(current.id)}`)
      if (res.ok) {
        info = unwrapData(res.data)
        if (info && typeof info === "object") current.info = info
      }
    }
    const loc = info?.location?.directory ?? info?.directory
    if (typeof loc === "string" && loc !== "") current.directory = loc
    const parentId = info?.parentID ?? info?.parentId
    if (typeof parentId !== "string" || parentId === "" || seen.has(parentId)) break
    seen.add(parentId)
    chain.push(parentId)
    current = datasetOf(rt.state, parentId, serverId, info?.location?.directory ?? current.directory ?? directory)
  }
  return chain
}

/** Load every message for a fleet child without the full panel metadata pipeline. */
async function loadNodeMessages(rt: Runtime, ds: Dataset): Promise<void> {
  const ok = await fetchAllMessages(rt, ds)
  ds.loaded = ok
  ds.loadError = ok ? undefined : ds.loadError
}

export function ensureFleet(rt: Runtime, sessionId: string, serverId = "local", directory = "", force = false): void {
  const state = rt.state
  const fleet = state.fleet
  if (!force && (fleet.loadingFamily || fleet.loadedFamily === sessionId)) return
  fleet.loadingFamily = true
  const generation = (fleet.generation = (fleet.generation ?? 0) + 1)
  spawnTask(async () => {
    probeHost(rt)
    const chain = await ancestorChain(rt, sessionId, serverId, directory)
    if (state.revoked || fleet.generation !== generation) return
    const rootId = chain[chain.length - 1]
    const root = datasetOf(state, rootId, serverId, directory)
    ensureInfo(rt, root)
    // BFS over the whole family so the fleet forest is complete even when viewing a child.
    const order: string[] = [rootId]
    const seen = new Set(order)
    const depth = new Map<string, number>([[rootId, 0]])
    const truncated = { value: false }
    let limitHit = false
    for (let at = 0; at < order.length && !limitHit; at++) {
      const id = order[at]
      const d = depth.get(id) ?? 0
      const node = datasetOf(state, id, serverId, nodeDirectory(state, id, directory))
      if (d >= FAMILY_DEPTH) {
        const res = await requestJson(rt, node.serverId, node.directory || directory, "GET", `/api/session?parentID=${encodeURIComponent(id)}&limit=1`)
        if (res.ok) {
          const body = res.data
          const children = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
          if (children.some((child: any) => child !== null && typeof child === "object" && typeof child.id === "string" && !seen.has(child.id))) truncated.value = true
        }
        continue
      }
      const children = await fetchChildren(rt, id, node.serverId, node.directory || directory)
      node.children = children
      node.childrenLoaded = true
      node.childrenLoading = false
      for (const child of children) {
        if (seen.has(child)) continue
        if (order.length >= FAMILY_MAX) {
          truncated.value = true
          limitHit = true
          break
        }
        seen.add(child)
        order.push(child)
        depth.set(child, d + 1)
      }
    }
    if (state.revoked || fleet.generation !== generation) return
    fleet.truncated = truncated.value
    fleet.nodeCount = order.length
    fleet.familyFor = sessionId
    rt.bump("fleet")
    // Stream child transcripts into the host store with a small concurrency window.
    const pending = order.filter((id) => id !== sessionId && !datasetOf(state, id, serverId, nodeDirectory(state, id, directory)).loaded)
    let cursor = 0
    const worker = async () => {
      while (cursor < pending.length) {
        const id = pending[cursor++]
        const ds = datasetOf(state, id, serverId, nodeDirectory(state, id, directory))
        if (ds.loaded || ds.cache.fleetLoading) continue
        ds.cache.fleetLoading = true
        await loadNodeMessages(rt, ds)
        ds.cache.fleetLoading = false
        if (state.revoked) return
        rt.bump("fleet")
        rt.bump("settle")
      }
    }
    await Promise.all([worker(), worker(), worker()])
    if (state.revoked || fleet.generation !== generation) return
    fleet.loadingFamily = false
    fleet.loadedFamily = sessionId
    state.fleetModelFailedKey = undefined
    state.fleetDetailFailed.clear()
    rt.bump("fleet")
    rt.bump("structure")
  })
}

function nodeDirectory(state: AppState, id: string, fallback: string): string {
  const ds = state.datasets.get(id)
  if (ds !== undefined && ds.directory !== "") return ds.directory
  return fallback
}

/** Ask the host for the fleet model built from compact family metadata and stored transcripts. */
export function ensureFleetModel(rt: Runtime, request: FleetModelRequest): void {
  const state = rt.state
  state.fleetModelWanted = request
  if (state.fleetModelKey === request.key) return
  if (state.fleetModelFailedKey === request.key) return
  if (state.fleetModelPending === true) return
  state.fleetModelPending = true
  spawnTask(async () => {
    try {
      for (;;) {
        if (state.revoked) return
        const want = state.fleetModelWanted
        if (want === undefined) return
        if (state.fleetModelKey === want.key || state.fleetModelFailedKey === want.key) return
        const input = {
          currentID: want.currentID,
          now: want.now,
          sessions: want.sessions,
          running: want.running,
        }
        const payload = (await rpcCall(rt, want.serverId, want.directory, "fleet", input)) as
          | FleetResponse
          | undefined
        if (state.revoked) return
        const current = state.fleetModelWanted
        if (
          payload !== null &&
          payload !== undefined &&
          payload.forest !== undefined &&
          payload.heads !== undefined &&
          payload.delegations !== undefined &&
          payload.timeline !== undefined
        ) {
          state.fleetModel = payload
          state.fleetModelKey = want.key
          if (state.fleetModelFailedKey !== undefined) state.fleetModelFailedKey = undefined
          if (current?.key === want.key) {
            rt.fire()
            return
          }
          continue
        }
        if (current?.key === want.key) {
          state.fleetModelFailedKey = want.key
          rt.fire()
          return
        }
      }
    } finally {
      state.fleetModelPending = false
    }
  })
}

/** Clear a failed fleet model request so the next render asks the host again. */
export function retryFleetModel(rt: Runtime): void {
  rt.state.fleetModelFailedKey = undefined
  rt.fire()
}

/** Lazily load the inspector detail of the pinned/hovered fleet node. */
export function ensureFleetDetail(
  rt: Runtime,
  sessionID: string,
  key: string,
  serverId = "local",
  directory = "",
): FleetDetail | undefined {
  const state = rt.state
  const cached = state.fleetDetailCache.get(key)
  if (cached !== undefined) return cached
  if (state.revoked || state.fleetDetailPending.has(key) || state.fleetDetailFailed.has(key)) return undefined
  state.fleetDetailPending.add(key)
  spawnTask(async () => {
    const payload = (await rpcCall(rt, serverId, directory, "fleetDetail", { sessionID })) as
      | FleetDetailResponse
      | undefined
    if (state.revoked) return
    state.fleetDetailPending.delete(key)
    const detail = payload?.detail
    if (detail !== null && detail !== undefined && typeof detail === "object" && Array.isArray(detail.rows)) {
      state.fleetDetailCache.delete(key)
      state.fleetDetailCache.set(key, detail)
      if (state.fleetDetailCache.size > 16) state.fleetDetailCache.delete(state.fleetDetailCache.keys().next().value as string)
      state.fleetDetailFailed.delete(key)
      rt.fire()
      return
    }
    state.fleetDetailFailed.add(key)
    if (state.fleetDetailFailed.size > 32) state.fleetDetailFailed.delete(state.fleetDetailFailed.keys().next().value as string)
    rt.fire()
  })
  return undefined
}

/** Clear a failed fleet inspector detail request so the next render retries it. */
export function retryFleetDetail(rt: Runtime, key: string | undefined): void {
  if (key !== undefined) rt.state.fleetDetailFailed.delete(key)
  rt.fire()
}

/** Debounced tail refresh after a step, execution or compaction completes. */
export function scheduleTail(rt: Runtime, ds: Dataset): void {
  if (ds.timers.structureTail !== undefined) return
  const spawnRefresh = () => {
    ds.timers.structureTail = undefined
    if (rt.state.revoked) return
    spawnTask(async () => {
      if (!ds.loaded && !ds.loadingHistory) return
      const ok = await fetchTail(rt, ds)
      if (rt.state.revoked || !ok) return
      requestAnalysis(rt, ds)
      rt.bump("settle")
      rt.bump("structure")
      rt.bump("fleet")
      if (ds.cache.fleetCurrent) ensureSnapshot(rt, ds)
      rt.fire()
    })
  }
  ds.timers.structureTail = setTimeout(spawnRefresh, STRUCTURE_MS)
}

const REFRESH_EVENTS = new Set([
  "session.step.ended",
  "session.step.failed",
  "session.compaction.ended",
  "session.compaction.failed",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.idle",
])
const SESSION_META_EVENTS = new Set(["session.created", "session.updated", "session.moved"])

function removeDeletedChild(state: AppState, id: string): void {
  for (const [parentID, list] of state.childrenByParent) {
    if (!list.includes(id)) continue
    state.childrenByParent.set(parentID, list.filter((item) => item !== id))
  }
  for (const ds of state.datasets.values()) {
    if (ds.children?.includes(id) === true) ds.children = ds.children.filter((item) => item !== id)
  }
}

function scheduleChildCost(rt: Runtime, parentID: string): void {
  const state = rt.state
  const parent = state.datasets.get(parentID)
  if (parent === undefined || (parent.analysis === undefined && parent.analysisPending !== true)) return
  if (parent.timers.childCost !== undefined) clearTimeout(parent.timers.childCost)
  parent.timers.childCost = setTimeout(() => {
    parent.timers.childCost = undefined
    if (state.revoked) return
    requestAnalysis(rt, parent)
  }, STRUCTURE_MS)
}

/** A zero-reported child's tokens changed: refresh ancestor costs that depend on models.dev estimates. */
function notifyAncestors(rt: Runtime, sessionID: string, info: any): void {
  let parentID = info?.parentID ?? info?.parentId
  const seen = new Set<string>([sessionID])
  while (typeof parentID === "string" && parentID !== "" && !seen.has(parentID)) {
    seen.add(parentID)
    scheduleChildCost(rt, parentID)
    const parentInfo = rt.state.datasets.get(parentID)?.info
    parentID = parentInfo?.parentID ?? parentInfo?.parentId
  }
}

export function handleServerEvent(rt: Runtime, event: any, activeSessionId?: string): void {
  if (rt.state.revoked || event === null || typeof event !== "object") return
  const type: string = event.type ?? ""
  const data = event.data
  const sessionID: string | undefined = data?.sessionID ?? data?.data?.sessionID ?? data?.sessionId
  if (sessionID === undefined) return
  const state = rt.state
  const known = state.datasets.get(sessionID)
  const isActive = sessionID === activeSessionId
  const meta = data?.info ?? data?.data?.info ?? {}
  const parentID: string | undefined =
    (typeof data?.parentID === "string" && data.parentID !== "" ? data.parentID : undefined) ??
    (typeof data?.data?.parentID === "string" && data.data.parentID !== "" ? data.data.parentID : undefined) ??
    (typeof meta.parentID === "string" && meta.parentID !== "" ? meta.parentID : undefined) ??
    (known?.info?.parentID as string | undefined)
  if (type === "session.deleted") {
    removeDeletedChild(state, sessionID)
    if (state.fleet.familyFor !== undefined) scheduleFleetReload(rt, state.fleet.familyFor, "local", state.fleetDirectory ?? "")
    rt.bump("data")
  }
  if (SESSION_META_EVENTS.has(type)) {
    if (known !== undefined) {
      known.info = undefined
      ensureInfo(rt, known)
    }
    if (state.fleet.familyFor !== undefined) {
      scheduleFleetReload(rt, state.fleet.familyFor, known?.serverId ?? "local", known?.directory ?? state.fleetDirectory ?? "")
    }
  }
  if ((SESSION_META_EVENTS.has(type) || type === "session.deleted") && parentID !== undefined) {
    const parentDs = state.datasets.get(parentID)
    if (parentDs !== undefined && (parentDs.childrenLoaded === true || parentDs.children !== undefined)) reloadChildren(rt, parentDs)
  }
  if (known === undefined) return
  if (type === "session.usage.updated" && known.info !== undefined) {
    const cost = data?.cost ?? data?.data?.cost
    const tokens = data?.tokens ?? data?.data?.tokens
    if (typeof cost === "number" && Number.isFinite(cost)) {
      known.info = {
        ...known.info,
        cost,
        ...(tokens !== null && tokens !== undefined && typeof tokens === "object" ? { tokens } : {}),
      }
      rt.bump("data")
      if (reportedCostOf(cost) === undefined) notifyAncestors(rt, sessionID, known.info)
    }
  }
  if (REFRESH_EVENTS.has(type)) {
    scheduleTail(rt, known)
    if (type.startsWith("session.step") || type.startsWith("session.compaction")) {
      reloadHeaders(rt, known)
      if (isActive) ensureSnapshot(rt, known)
    }
    if (type === "session.step.ended" && state.fleet.familyFor !== undefined) rt.bump("fleet")
  }
}

export function scheduleFleetReload(rt: Runtime, sessionId: string, serverId: string, directory: string): void {
  const state = rt.state
  if (state.fleet.reloadTimer !== undefined) return
  const run = () => {
    state.fleet.reloadTimer = undefined
    state.fleet.loadedFamily = undefined
    state.fleetModelFailedKey = undefined
    state.fleetDetailFailed.clear()
    ensureFleet(rt, sessionId, serverId, directory, true)
    rt.fire()
  }
  state.fleet.reloadTimer = setTimeout(run, 300)
}
