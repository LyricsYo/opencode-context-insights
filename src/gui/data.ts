import type {
  AnalysisToolScan,
  BrowserDetailRequest,
  BrowserDetailResponse,
  BrowserRequest,
  BrowserResponse,
  BrowserRowDetail,
  CommandListResponse,
  FileListResponse,
  FileOpsResponse,
  FleetDetailResponse,
  FleetResponse,
  SessionAnalysisPayload,
  StepBriefResponse,
} from "../shared/analysis.ts"
import type { StepBrief } from "../shared/browser.ts"
import type { CommandFilter, CommandRow, CommandSort } from "../shared/commands.ts"
import { costChildren, costChildrenKey, reportedCostOf, type CostChild } from "../shared/cost.ts"
import type { Snapshot } from "../shared/estimate.ts"
import type { FileOpRow, FileRow } from "../shared/files.ts"
import type { FleetDetail, FleetRow } from "../shared/fleet.ts"
import type { FileFilterKind, FileSortKind } from "../shared/lists.ts"
import { headerAt, type HeaderDetail, type HeaderSummary } from "../shared/header.ts"
import { HOST_CONTRACT, REQUIRED_HOST_METHODS, type HostInfo } from "../shared/host.ts"
import { RPC_ID } from "../shared/rpcContract.ts"
import { MESSAGE_PAGE, LIST_PAGE } from "./paging.ts"
import { panelMemoryOf, STRUCTURE_MS, type PanelUiState } from "./panelSupport.ts"
import { browserBaseKeyOf, costChildrenOf, sessionBaseOf, type SessionBase } from "./derive.ts"
import {
  commandsDerivedOf,
  filesDerivedOf,
  messageOrderFor,
  scopeOf,
} from "./browserModel.ts"
import { buildChartLinkMaps, buildTimingBase, timingBaseCacheKey } from "./timingModel.ts"
import { buildTrendBaseChunked, trendBaseCacheKey } from "./trendModel.ts"
import {
  bumpDatasetLocal,
  bumpRevs,
  datasetOf,
  priceVersionOf,
  type AppState,
  type CompactionConfig,
  type Dataset,
  type FleetMessagePages,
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

// Keep pages small: sessions with very large tool outputs can reach ~20 MB of JSON per 200 messages,
// which exceeds the 64 MB Psychoscript VM heap once decoded. 50-message pages stay around ~8 MB worst case.
const PAGE_LIMIT = 50
// Live tail refreshes cross the host boundary twice (response + ingest input); 20 messages keep each
// conversion small, and fetchTail pages back until it overlaps a message the host already has.
const TAIL_LIMIT = 20
const TAIL_MAX_PAGES = 25
const TAIL_KNOWN = 500
// While a long history streams into the host, refresh the partial analysis at this cadence.
const PARTIAL_ANALYSIS_MS = 1200
// Early files/commands previews build from at most the newest N messages, keeping the GUI heap bounded.
const PARTIAL_SCAN_MESSAGES = 200
// Tool scan requests cross many chunk RPCs; transient failures/stale snapshots retry with a short backoff.
const TOOL_SCAN_MAX_ATTEMPTS = 3
const TOOL_SCAN_RETRY_MS = 100
const ANALYSIS_MAX_ATTEMPTS = 3
const OVERVIEW_MAX_ATTEMPTS = 3
const RPC_RETRY_MS = 150
// Count user messages (small payloads) to anchor partial turn numbers at the real end of the session.
const TURN_COUNT_LIMIT = 50
const TURN_COUNT_MAX_PAGES = 100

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
): Promise<{ ok: boolean; data?: any; error?: string }> {
  try {
    const options: any = { server: serverId }
    if (directory !== undefined && directory !== "") options.directory = directory
    const res = await rt.services.Server.RequestAsync(method, path, body, options)
    if (!res || !res.ok) return { ok: false, error: res?.error ?? `HTTP ${res?.status ?? 0}` }
    // Keep only the decoded value: holding the raw response would pin its full JSON text beside the parsed page.
    return { ok: true, data: res.json ?? res.text }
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
export function probeHost(rt: Runtime, serverId: string): void {
  if (rt.state.hostProbed || rt.state.hostProbePending) return
  rt.state.hostServerId = serverId
  rt.state.hostProbePending = true
  spawnTask(async () => {
    const info = await rpcCall(rt, serverId, undefined, "hello", {})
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
export function loadPrices(rt: Runtime, serverId: string, directory: string, force = false): void {
  const state = rt.state
  if (state.pricePending.has(directory)) return
  const now = Date.now()
  const known = state.priceVersions.get(directory)
  const failedAt = state.priceFailedAt.get(directory) ?? 0
  if (!force && known !== undefined && now - state.priceAt < PRICE_TTL) return
  if (!force && known === undefined && failedAt !== 0 && now - failedAt < PRICE_RETRY) return
  state.pricePending.add(directory)
  spawnTask(async () => {
    const payload = await rpcCall(rt, serverId, directory === "" ? undefined : directory, "prices", {})
    state.pricePending.delete(directory)
    if (state.revoked) return
    if (payload !== null && typeof payload === "object" && payload.ready === true && typeof payload.version === "number") {
      const changed = state.priceVersions.get(directory) !== payload.version
      state.priceVersions.set(directory, payload.version)
      state.priceAt = Date.now()
      state.priceFailedAt.delete(directory)
      if (changed) {
        for (const ds of state.datasets.values()) {
          if (ds.directory === directory && (ds.analysis !== undefined || ds.analysisPending === true || ds.overview !== undefined || ds.overviewPending === true)) requestAnalysis(rt, ds)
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
          loadPrices(rt, ds.serverId, ds.directory)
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

/** Whether this session's panel is mounted on the given tab right now. */
function activePanelViewOf(rt: Runtime, sessionId: string): PanelUiState["view"] | undefined {
  return rt.activeSessionId === sessionId ? panelMemoryOf(sessionId).ui.view : undefined
}

function overviewVisibleOf(rt: Runtime, sessionId: string): boolean {
  return activePanelViewOf(rt, sessionId) === "overview"
}

/** Cost/token repaints only matter on Overview; Details and Fleet refresh from their own models. */
function usageRepaintNeededOf(rt: Runtime, sessionId: string): boolean {
  const view = activePanelViewOf(rt, sessionId)
  return view !== "browser" && view !== "fleet"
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
      // Snapshots only feed Overview; Details and Fleet avoid repainting on every step.
      if (overviewVisibleOf(rt, ds.id)) rt.bump("data")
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

function yieldSlice(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

type BrowserWarmUi = Pick<
  PanelUiState,
  "granularity" | "browserFlat" | "browserOpen" | "timingGranularity" | "timingOverview"
>
type BrowserWarmSource = Pick<
  SessionBase,
  "key" | "tokenSteps" | "tokenTurns" | "steps" | "events" | "stepTiming" | "turnTiming"
> & { readonly timingSummary?: SessionAnalysisPayload["timingSummary"] }
interface BrowserWarmCache {
  trendBase?: { key?: string; value?: unknown }
  timingBase?: { key?: string; value?: unknown }
  chartLinks?: { key?: string; value?: unknown }
}

function browserWarmUiOf(ds: Dataset): BrowserWarmUi {
  const ui = panelMemoryOf(ds.id).ui
  return {
    granularity: ui.granularity,
    browserFlat: ui.browserFlat,
    browserOpen: ui.browserOpen,
    timingGranularity: ui.timingGranularity,
    timingOverview: ui.timingOverview,
  }
}

function sameBrowserWarmUi(left: BrowserWarmUi, right: BrowserWarmUi): boolean {
  return (
    left.granularity === right.granularity &&
    left.browserFlat === right.browserFlat &&
    left.browserOpen === right.browserOpen &&
    left.timingGranularity === right.timingGranularity &&
    left.timingOverview === right.timingOverview
  )
}

function browserWarmSourceOf(
  payload: SessionAnalysisPayload,
  version: number,
  directory: string,
): BrowserWarmSource {
  return {
    key: browserBaseKeyOf(payload, version, directory),
    tokenSteps: payload.tokenSteps ?? [],
    tokenTurns: payload.tokenTurns ?? [],
    steps: payload.steps ?? [],
    events: payload.events ?? [],
    stepTiming: payload.stepTiming ?? [],
    turnTiming: payload.turnTiming ?? [],
    ...(payload.timingSummary === undefined ? {} : { timingSummary: payload.timingSummary }),
  }
}

/** Build the heavy Details chart models off the draw slice into `cache`. */
async function buildBrowserWarmModels(
  rt: Runtime,
  cache: BrowserWarmCache,
  source: BrowserWarmSource,
  ui: BrowserWarmUi,
): Promise<void> {
  const view = "browser"
  try {
    const trendKey = trendBaseCacheKey(source.key, ui, view)
    if (cache.trendBase?.key !== trendKey) {
      cache.trendBase = {
        key: trendKey,
        value: await buildTrendBaseChunked(
          {
            view,
            granularity: ui.granularity,
            browserFlat: ui.browserFlat,
            browserOpen: ui.browserOpen,
            tokenSteps: source.tokenSteps,
            tokenTurns: source.tokenTurns,
            steps: source.steps,
            events: source.events,
          },
          yieldSlice,
        ),
      }
    }
  } catch {
    // The render path still computes the models if prewarming fails.
  }
  await yieldSlice()
  try {
    const timingKey = timingBaseCacheKey(source.key, ui, view)
    if (cache.timingBase?.key !== timingKey) {
      cache.timingBase = {
        key: timingKey,
        value: buildTimingBase({
          view,
          stepTiming: source.stepTiming,
          turnTiming: source.turnTiming,
          ...(source.timingSummary === undefined ? {} : { summary: source.timingSummary[ui.timingGranularity] }),
          granularity: ui.timingGranularity,
          t: rt.T,
          ribbon: ui.timingOverview,
        }),
      }
    }
    const linksKey = `${source.key}|${source.stepTiming.length}|${source.tokenTurns.length}`
    if (cache.chartLinks?.key !== linksKey) {
      cache.chartLinks = { key: linksKey, value: buildChartLinkMaps(source.stepTiming, source.tokenTurns) }
    }
  } catch {
    // The render path still computes the models if prewarming fails.
  }
}

async function warmBrowserModels(rt: Runtime, ds: Dataset): Promise<void> {
  const base = sessionBaseOf(rt, ds, "browser")
  await buildBrowserWarmModels(rt, ds.cache, base, browserWarmUiOf(ds))
}

/** Prewarm the Details chart models off the draw slice; only called once the Details view is active. */
export function ensureBrowserWarm(rt: Runtime, ds: Dataset): void {
  if (rt.state.revoked) return
  if (ds.cache.detailsWarm === true) {
    ds.cache.detailsWarmAgain = true
    return
  }
  if (ds.analysis === undefined) return
  ds.cache.detailsWarm = true
  ds.cache.detailsWarmAgain = false
  spawnTask(async () => {
    try {
      for (;;) {
        ds.cache.detailsWarmAgain = false
        await warmBrowserModels(rt, ds)
        if (rt.state.revoked || ds.cache.detailsWarmAgain !== true) break
      }
    } finally {
      ds.cache.detailsWarm = false
      ds.cache.detailsWarmAgain = false
    }
    if (rt.state.revoked) return
    rt.fire()
  })
}

/** Group and sort the lazy file/command scan before the redraw that reveals it. */
async function warmToolScanModels(rt: Runtime, ds: Dataset): Promise<void> {
  await yieldSlice()
  try {
    const base = sessionBaseOf(rt, ds, "browser")
    if (base.toolScan === undefined) return
    const ui = panelMemoryOf(ds.id).ui
    const scope = scopeOf(base, ui)
    const order = messageOrderFor(ds, base)
    filesDerivedOf(base, ui, scope, ds.directory, order, rt.T)
    await yieldSlice()
    commandsDerivedOf(base, ui, scope, order)
  } catch {
    // The render path still computes the derived lists if prewarming fails.
  }
}

/** Ask the host for the session's compact statistics; stale or outdated replies are retried. */
interface ChunkEnvelope {
  readonly chunked?: boolean
  readonly stale?: boolean
  readonly key?: string
  readonly rowCount?: number
  readonly rows?: readonly unknown[]
}

interface ChunkRowsResult {
  readonly rows?: unknown[]
  readonly stale?: boolean
}

interface ChunkInput {
  readonly sessionID: string
  readonly workspace?: string
  readonly children?: readonly unknown[]
  readonly recent?: number
}

/** Fetch one array from a host chunked response, one host call per chunk so each conversion stays inside a slice. */
async function fetchChunkRows(
  rt: Runtime,
  ds: Dataset,
  method: "analyze" | "toolScan",
  base: ChunkInput,
  part: string,
  key: string,
  startOffset = 0,
): Promise<ChunkRowsResult> {
  const rows: unknown[] = []
  let offset = Math.max(0, Math.floor(startOffset))
  for (;;) {
    const chunk = (await rpcCall(rt, ds.serverId, ds.directory, method, {
      ...base,
      part,
      key,
      offset,
    })) as (ChunkEnvelope & { readonly revision?: number }) | undefined
    if (rt.state.revoked) return {}
    if (chunk === null || chunk === undefined || typeof chunk !== "object") return {}
    if (chunk.stale === true) return { stale: true }
    if (chunk.chunked !== true || !Array.isArray(chunk.rows)) return {}
    for (const row of chunk.rows) rows.push(row)
    const total = typeof chunk.rowCount === "number" ? chunk.rowCount : offset + chunk.rows.length
    offset += chunk.rows.length
    if (chunk.rows.length === 0 || offset >= total) return { rows }
  }
}

const ANALYSIS_PARTS = ["steps", "tokenSteps", "stepTiming"] as const
const ANALYSIS_PATCH_PARTS = ["messageIds", "steps", "tokenSteps", "stepTiming"] as const
type AnalysisPatchPart = (typeof ANALYSIS_PATCH_PARTS)[number]
const TOOL_SCAN_PARTS = ["commands", "files"] as const

interface AnalysisPatchBase {
  readonly key: string
  readonly messageIds: number
  readonly steps: number
  readonly tokenSteps: number
  readonly stepTiming: number
}

interface AnalysisPatchData {
  readonly ranges: Record<AnalysisPatchPart, number>
  readonly rows: Record<AnalysisPatchPart, readonly unknown[]>
}

interface AnalysisFetchResult {
  readonly payload?: SessionAnalysisPayload
  readonly stale?: boolean
  readonly key?: string
  readonly patch?: AnalysisPatchData
}

/** Existing analysis can be patched when only the live revision changed, not its inputs. */
function analysisPatchBaseOf(ds: Dataset, stamp: string): AnalysisPatchBase | undefined {
  const analysis = ds.analysis
  const key = ds.cache.analysisKey as string | undefined
  const cachedStamp = ds.cache.analysisStamp as string | undefined
  if (analysis === undefined || ds.loadingHistory === true || typeof key !== "string" || key === "" || typeof cachedStamp !== "string") {
    return undefined
  }
  if (stamp.slice(stamp.indexOf("|")) !== cachedStamp.slice(cachedStamp.indexOf("|"))) return undefined
  return {
    key,
    messageIds: analysis.messageIds.length,
    steps: analysis.steps.length,
    tokenSteps: analysis.tokenSteps.length,
    stepTiming: analysis.stepTiming.length,
  }
}

async function fetchAnalysis(
  rt: Runtime,
  ds: Dataset,
  children: readonly unknown[],
  patchBase?: AnalysisPatchBase,
): Promise<AnalysisFetchResult> {
  const base: ChunkInput = { ...sessionInput(ds), children }
  if (patchBase !== undefined) {
    const patch = (await rpcCall(rt, ds.serverId, ds.directory, "analyze", {
      ...base,
      part: "patch",
      key: patchBase.key,
    })) as (ChunkEnvelope & { readonly patch?: boolean; readonly ranges?: Record<string, unknown> }) | undefined
    if (rt.state.revoked) return {}
    if (patch !== null && patch !== undefined && typeof patch === "object") {
      if (patch.chunked === true && patch.patch === true && typeof patch.key === "string" && patch.ranges !== null && typeof patch.ranges === "object") {
        const ranges = {} as Record<AnalysisPatchPart, number>
        let valid = true
        for (const part of ANALYSIS_PATCH_PARTS) {
          const raw = patch.ranges[part]
          if (typeof raw !== "number" || !Number.isFinite(raw)) {
            valid = false
            break
          }
          const from = Math.floor(raw)
          if (from < 0 || from > patchBase[part]) {
            valid = false
            break
          }
          ranges[part] = from
        }
        if (valid) {
          const rows = {} as Record<AnalysisPatchPart, readonly unknown[]>
          let complete = true
          for (const part of ANALYSIS_PATCH_PARTS) {
            const result = await fetchChunkRows(rt, ds, "analyze", base, part, patch.key, ranges[part])
            if (rt.state.revoked) return {}
            if (result.rows === undefined) {
              complete = false
              break
            }
            rows[part] = result.rows
          }
          if (complete) {
            const payload: any = { ...patch }
            delete payload.chunked
            delete payload.patch
            delete payload.key
            delete payload.ranges
            delete payload.part
            delete payload.rowCount
            delete payload.rows
            delete payload.stale
            return { payload: payload as SessionAnalysisPayload, key: patch.key, patch: { ranges, rows } }
          }
        }
      } else if (patch.chunked !== true && typeof (patch as { readonly revision?: unknown }).revision === "number") {
        // Older hosts ignore unknown parts and return the complete payload; accept it directly.
        return { payload: patch as unknown as SessionAnalysisPayload }
      }
    }
    if (rt.state.revoked) return {}
  }
  const core = (await rpcCall(rt, ds.serverId, ds.directory, "analyze", { ...base, part: "core" })) as
    | (SessionAnalysisPayload & ChunkEnvelope)
    | undefined
  if (rt.state.revoked) return {}
  if (core === null || core === undefined || typeof core.revision !== "number") return {}
  // Older hosts ignore `part` and return the full payload; accept it directly.
  if (core.chunked !== true) return { payload: core }
  if (core.stale === true) return { stale: true }
  if (typeof core.key !== "string" || core.key === "") return {}
  const key = core.key
  const parts: Record<string, unknown[]> = {}
  for (const part of ANALYSIS_PARTS) {
    const result = await fetchChunkRows(rt, ds, "analyze", base, part, key)
    if (result.stale === true) return { stale: true }
    if (result.rows === undefined) return {}
    parts[part] = result.rows
  }
  const payload: any = { ...core, ...parts }
  delete payload.chunked
  delete payload.stale
  delete payload.key
  delete payload.part
  delete payload.rowCount
  delete payload.rows
  return { payload: payload as SessionAnalysisPayload, key }
}

async function fetchToolScan(
  rt: Runtime,
  ds: Dataset,
  recent?: number,
): Promise<{ payload?: AnalysisToolScan; stale?: boolean }> {
  const base: ChunkInput = { ...sessionInput(ds), ...(recent === undefined ? {} : { recent }) }
  const core = (await rpcCall(rt, ds.serverId, ds.directory, "toolScan", { ...base, part: "core" })) as
    | (AnalysisToolScan & ChunkEnvelope)
    | undefined
  if (rt.state.revoked) return {}
  if (core === null || core === undefined || typeof core.revision !== "number") return {}
  if (core.chunked !== true) return { payload: core }
  if (core.stale === true) return { stale: true }
  if (typeof core.key !== "string" || core.key === "") return {}
  const parts: Record<string, unknown[]> = {}
  for (const part of TOOL_SCAN_PARTS) {
    const result = await fetchChunkRows(rt, ds, "toolScan", base, part, core.key)
    if (result.stale === true) return { stale: true }
    if (result.rows === undefined) return {}
    parts[part] = result.rows
  }
  return {
    payload: {
      revision: core.revision,
      commands: parts.commands as AnalysisToolScan["commands"],
      files: parts.files as AnalysisToolScan["files"],
      ...(core.commandSummary === undefined ? {} : { commandSummary: core.commandSummary }),
    },
  }
}

export function requestAnalysis(rt: Runtime, ds: Dataset, attempt = 0): void {
  if (rt.state.revoked) return
  if (
    panelMemoryOf(ds.id).ui.view === "overview" &&
    ds.analysis === undefined &&
    ds.loadingHistory !== true &&
    ds.cache.overviewUnavailable !== true &&
    (ds.cache.overviewFast === true || ds.overviewPending === true)
  ) {
    requestOverview(rt, ds)
    return
  }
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
  const patchBase = analysisPatchBaseOf(ds, stamp)
  spawnTask(async () => {
    let retry = false
    let retryDelay = 0
    try {
      const result = await fetchAnalysis(rt, ds, childrenAtRequest, patchBase)
      if (rt.state.revoked) return
      if (result.stale === true) {
        retry = true
        return
      }
      let payload = result.payload
      if (payload === null || payload === undefined || typeof payload.revision !== "number") {
        if (ds.loadingHistory !== true) {
          retry = true
          retryDelay = RPC_RETRY_MS
        }
        return
      }
      if (result.patch !== undefined) {
        const previous = ds.analysis
        if (previous === undefined) {
          retry = true
          return
        }
        const existing = previous as unknown as Record<AnalysisPatchPart, readonly unknown[]>
        const merged = {} as Record<AnalysisPatchPart, readonly unknown[]>
        for (const part of ANALYSIS_PATCH_PARTS) {
          // Share untouched row objects so only the small array containers and tail rows are new.
          const target = existing[part].slice(0, result.patch.ranges[part]) as unknown[]
          for (const row of result.patch.rows[part]) target.push(row)
          merged[part] = target
        }
        payload = { ...payload, ...merged } as SessionAnalysisPayload
      }
      ds.cache.analysisKey = result.key
      const nextVersion = (ds.analysisVersion ?? 0) + 1
      // While Details is already on screen, prepare the new chart models off-slice and commit the
      // analysis + caches in one shot. The visible tree stays mounted (no loading card, no scroll reset).
      const stageBrowser =
        panelMemoryOf(ds.id).ui.view === "browser" &&
        ds.analysis !== undefined &&
        ds.cache.detailsShown === true &&
        ds.cache.detailsWarm !== true
      let stagedCache: BrowserWarmCache | undefined
      if (stageBrowser) {
        // Let the RPC response and this frame settle before the chunked model build starts.
        await yieldSlice()
        const stagedDirectory = ds.directory
        const source = browserWarmSourceOf(payload, nextVersion, stagedDirectory)
        const target: BrowserWarmCache = {
          trendBase: ds.cache.trendBase,
          timingBase: ds.cache.timingBase,
          chartLinks: ds.cache.chartLinks,
        }
        let ui = browserWarmUiOf(ds)
        for (;;) {
          await buildBrowserWarmModels(rt, target, source, ui)
          if (rt.state.revoked) return
          const nextUi = browserWarmUiOf(ds)
          if (sameBrowserWarmUi(ui, nextUi)) break
          ui = nextUi
        }
        if (ds.directory === stagedDirectory) stagedCache = target
      }
      if (payload.revision > ds.revision) {
        ds.revision = payload.revision
        ds.toolScanFailed = false
      }
      const currentPriceVersion = priceVersionOf(rt.state, ds.directory)
      const hostPriceVersion = typeof payload.priceVersion === "number" ? payload.priceVersion : currentPriceVersion
      if (typeof payload.priceVersion === "number" && hostPriceVersion > currentPriceVersion) {
        rt.state.priceVersions.set(ds.directory, hostPriceVersion)
      }
      if (stagedCache !== undefined) {
        ds.cache.trendBase = stagedCache.trendBase
        ds.cache.timingBase = stagedCache.timingBase
        ds.cache.chartLinks = stagedCache.chartLinks
      }
      ds.messageCount = typeof payload.messageCount === "number" ? payload.messageCount : ds.messageCount
      ds.analysis = payload
      ds.analysisVersion = nextVersion
      ds.analysisFailed = false
      if (ds.overview !== undefined && ds.loadingHistory !== true) {
        ds.overview = payload
        ds.overviewVersion = nextVersion
      }
      if (ds.loadingHistory !== true) ds.cache.historyPartial = false
      if (hostPriceVersion < currentPriceVersion && attempt < 1) {
        // One retry lets the next response adopt the host's authoritative price version.
        ds.cache.analysisStamp = undefined
        retry = true
      } else {
        if (hostPriceVersion < currentPriceVersion) rt.state.priceVersions.set(ds.directory, hostPriceVersion)
        // Stamp the exact snapshot that was loaded; if live state changed during the transfer the
        // next request sees a different stamp and refreshes without treating this pass as a failure.
        ds.cache.analysisStamp = `${payload.revision}|${workspaceAtRequest}|${headersAtRequest}|${hostPriceVersion}|${childrenKeyAtRequest}`
      }
      bumpRevs(rt.state, "data")
      // Keep the compact analysis only; when Details is visible but not yet painted (or hidden),
      // warm asynchronously behind the loading card.
      if (stagedCache === undefined && panelMemoryOf(ds.id).ui.view === "browser") ensureBrowserWarm(rt, ds)
      rt.fire()
    } finally {
      ds.analysisPending = false
      if (rt.state.revoked) return
      if (ds.analysisAgain) {
        ds.analysisAgain = false
        requestAnalysis(rt, ds)
      } else if (retry) {
        // While history pages are still streaming, let the next progress checkpoint (or the
        // final load completion) request a fresh snapshot instead of retrying stale chunks.
        if (ds.loadingHistory === true) return
        if (attempt < ANALYSIS_MAX_ATTEMPTS - 1) {
          if (retryDelay > 0) await yieldSlice(retryDelay)
          requestAnalysis(rt, ds, attempt + 1)
        } else {
          const overviewUsable = panelMemoryOf(ds.id).ui.view === "overview" && ds.overview !== undefined
          if (ds.analysis === undefined && !overviewUsable) {
            ds.analysisFailed = true
            ds.cache.historyPartial = false
            rt.fire()
          }
        }
      }
    }
  })
}

function applyIngest(ds: Dataset, response: any, mode: "reset" | "append" | "upsert" | "prepend"): boolean {
  if (response === null || typeof response !== "object") return false
  if (typeof response.revision !== "number" || typeof response.count !== "number") return false
  // Concurrent tail/history ingests can resolve out of order; never regress to an older snapshot.
  if (mode === "reset") {
    ds.cache.analysisKey = undefined
    ds.cache.analysisStamp = undefined
  }
  if (mode === "reset" || response.revision >= ds.revision) {
    ds.revision = response.revision
    ds.messageCount = response.count
  }
  ds.toolScanFailed = false
  ds.analysisFailed = false
  return true
}

async function ingestPage(
  rt: Runtime,
  ds: Dataset,
  mode: "reset" | "append" | "upsert" | "prepend",
  messages: any[],
  turnTotal?: number,
): Promise<boolean> {
  // Attachments travel with the page so browserDetail can return them lazily for expanded rows.
  const payload = await rpcCall(rt, ds.serverId, ds.directory, "ingest", {
    ...sessionInput(ds),
    mode,
    messages,
    ...(turnTotal === undefined ? {} : { turnTotal }),
  })
  if (rt.state.revoked) return false
  return applyIngest(ds, payload, mode)
}

/** Remember the newest message ids so tail refreshes can stop once they overlap the host's transcript. */
function rememberTailMessages(ds: Dataset, messages: readonly any[]): void {
  let known = ds.cache.tailKnown as Set<string> | undefined
  if (known === undefined) {
    known = new Set<string>()
    ds.cache.tailKnown = known
  }
  for (const message of messages) {
    if (message === null || typeof message !== "object" || typeof message.id !== "string") continue
    known.delete(message.id)
    known.add(message.id)
    if (known.size > TAIL_KNOWN) known.delete(known.values().next().value as string)
  }
}

function rememberTailIds(ds: Dataset, ids: readonly string[] | undefined): void {
  if (!Array.isArray(ids) || ids.length === 0) return
  let known = ds.cache.tailKnown as Set<string> | undefined
  if (known === undefined) {
    known = new Set<string>()
    ds.cache.tailKnown = known
  }
  for (const id of ids) {
    known.delete(id)
    known.add(id)
    if (known.size > TAIL_KNOWN) known.delete(known.values().next().value as string)
  }
}

function tailKnownMessage(ds: Dataset, messages: readonly any[]): boolean {
  const known = ds.cache.tailKnown as Set<string> | undefined
  if (known === undefined || known.size === 0) return false
  for (const message of messages) {
    if (message !== null && typeof message === "object" && known.has(message.id)) return true
  }
  return false
}

/** Count user messages with a type-filtered request, so partial tail analysis keeps final turn numbers. */
async function fetchTurnTotal(rt: Runtime, ds: Dataset): Promise<number | undefined> {
  const encoded = encodeURIComponent(ds.id)
  let cursor: string | undefined
  let total = 0
  // shortcut: count at most 5000 turns; longer sessions fall back to local renumbering until full load.
  for (let page = 0; page < TURN_COUNT_MAX_PAGES; page++) {
    const path = cursor === undefined
      ? `/api/session/${encoded}/message?type=user&limit=${TURN_COUNT_LIMIT}&order=desc`
      : `/api/session/${encoded}/message?type=user&cursor=${encodeURIComponent(cursor)}&limit=${TURN_COUNT_LIMIT}`
    const res = await requestJson(rt, ds.serverId, ds.directory, "GET", path)
    if (rt.state.revoked || !res.ok) return undefined
    const body = res.data
    const data: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
    // Older hosts may ignore `type=user`; mixed rows would overcount, so skip the offset instead.
    for (const message of data) if (message?.type !== "user") return undefined
    total += data.length
    const next = body?.cursor?.next
    if (typeof next !== "string" || next === "" || data.length === 0) return total
    cursor = next
  }
  return undefined
}

/** Stream every history page into the host's analysis store, newest page first so Details can show partial data early. */
export async function fetchAllMessages(
  rt: Runtime,
  ds: Dataset,
  onProgress?: (loaded: number) => void | Promise<void>,
  countTurns = false,
): Promise<boolean> {
  const encoded = encodeURIComponent(ds.id)
  const turnTotalPromise = countTurns ? fetchTurnTotal(rt, ds) : undefined
  let cursor: string | undefined
  let first = true
  ds.cache.tailKnown = new Set<string>()
  // shortcut: cap at 500 pages (100k messages at limit 200); larger sessions truncate at the tail.
  for (let page = 0; page < 500; page++) {
    const path = cursor !== undefined
      ? `/api/session/${encoded}/message?cursor=${encodeURIComponent(cursor)}&limit=${PAGE_LIMIT}`
      : `/api/session/${encoded}/message?limit=${PAGE_LIMIT}&order=desc`
    const res = await requestJson(rt, ds.serverId, ds.directory, "GET", path)
    if (rt.state.revoked) return false
    if (!res.ok) {
      ds.loadError = res.error ?? "load failed"
      return false
    }
    const body = res.data
    const data: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
    const asc = data.slice().reverse()
    const turnTotal = first ? await turnTotalPromise : undefined
    if (rt.state.revoked) return false
    const ok = await ingestPage(rt, ds, first ? "reset" : "prepend", asc, turnTotal)
    if (!ok) {
      ds.loadError = ds.loadError ?? "ingest failed"
      return false
    }
    if (first) rememberTailMessages(ds, asc)
    first = false
    await onProgress?.(ds.messageCount)
    const next = body?.cursor?.next
    if (typeof next !== "string" || next === "" || data.length === 0) break
    cursor = next
  }
  return true
}

/** Fetch the newest page and upsert it into the host store. */
export async function fetchTail(rt: Runtime, ds: Dataset): Promise<boolean> {
  const encoded = encodeURIComponent(ds.id)
  const pages: any[][] = []
  let path = `/api/session/${encoded}/message?limit=${TAIL_LIMIT}&order=desc`
  // shortcut: bridge at most 25 tail pages (500 messages) back to a known message; use Refresh for larger gaps.
  for (let page = 0; page < TAIL_MAX_PAGES; page++) {
    const res = await requestJson(rt, ds.serverId, ds.directory, "GET", path)
    if (rt.state.revoked) return false
    if (!res.ok) return false
    const body = res.data
    const data: any[] = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
    if (data.length === 0) break
    pages.push(data)
    if (tailKnownMessage(ds, data)) break
    const next = body?.cursor?.next
    if (typeof next !== "string" || next === "") break
    path = `/api/session/${encoded}/message?cursor=${encodeURIComponent(next)}&limit=${TAIL_LIMIT}`
  }
  const asc: any[] = []
  for (let at = pages.length - 1; at >= 0; at--) {
    const page = pages[at]
    for (let index = page.length - 1; index >= 0; index--) asc.push(page[index])
  }
  const ok = await ingestPage(rt, ds, "upsert", asc)
  if (ok && asc.length > 0) rememberTailMessages(ds, asc)
  return ok
}

/** Full initial load for the panel's session. */
export function ensureSession(rt: Runtime, sessionId: string, serverId = "local", directory = ""): void {
  const ds = datasetOf(rt.state, sessionId, serverId, directory)
  probeHost(rt, ds.serverId)
  ensureConfig(rt, ds)
  ensureInfo(rt, ds)
  ensureHeaders(rt, ds)
  loadPrices(rt, ds.serverId, ds.directory)
  if (ds.snapshotLoaded !== true) ensureSnapshot(rt, ds)
  const view = panelMemoryOf(ds.id).ui.view
  if (ds.loaded) {
    if (view === "overview" && ds.overview !== undefined && ds.cache.overviewFast === true && ds.analysis === undefined) return
    if (ds.revision > 0 && ds.analysis === undefined && !ds.analysisPending && !ds.analysisFailed) requestAnalysis(rt, ds)
    return
  }
  if (ds.loadingHistory || ds.cache.hydrating === true || ds.overviewPending === true) return
  if (view === "overview" && ds.cache.overviewUnavailable !== true) {
    requestOverview(rt, ds)
    return
  }
  startHydrateOrHistory(rt, ds)
}

/** Ask the host for a compact Overview payload built from its in-memory or SQLite transcript. */
export function requestOverview(rt: Runtime, ds: Dataset, attempt = 0): void {
  if (rt.state.revoked) return
  const costInput = costInputOf(rt, ds)
  const stamp = analysisStampOf(rt, ds, costInput.key)
  if (ds.overview !== undefined && ds.cache.overviewStamp === stamp) return
  if (ds.overviewPending) {
    if (ds.cache.overviewPendingStamp !== stamp) ds.cache.overviewAgain = true
    return
  }
  ds.overviewPending = true
  ds.cache.overviewAgain = false
  ds.cache.overviewPendingStamp = stamp
  const headersAtRequest = headersSigOf(ds)
  const directoryAtRequest = ds.directory
  const priceAtRequest = priceVersionOf(rt.state, ds.directory)
  spawnTask(async () => {
    let retry = false
    let retryDelay = 0
    try {
      const response = await rpcCall(rt, ds.serverId, ds.directory, "overview", {
        ...sessionInput(ds),
        children: costInput.children,
      })
      if (rt.state.revoked) return
      if (response === null || typeof response !== "object") {
        retry = true
        retryDelay = RPC_RETRY_MS
        return
      }
      const payload = response.available === true ? (response.payload as SessionAnalysisPayload | undefined) : undefined
      if (response.available !== true) {
        if (ds.overview === undefined) {
          // Old host or no SQLite access: keep the slow REST path working.
          ds.cache.overviewFast = false
          ds.cache.overviewUnavailable = true
          startHistoryLoad(rt, ds)
          return
        }
        ds.cache.overviewStamp = undefined
        rt.fire()
        return
      }
      if (payload === null || payload === undefined || typeof payload.revision !== "number") {
        retry = true
        retryDelay = RPC_RETRY_MS
        return
      }
      const nextVersion = (ds.overviewVersion ?? 0) + 1
      if (payload.revision > ds.revision) ds.revision = payload.revision
      ds.messageCount = typeof payload.messageCount === "number" ? payload.messageCount : ds.messageCount
      ds.overview = payload
      ds.overviewVersion = nextVersion
      ds.overviewPending = false
      ds.loaded = true
      ds.loadError = undefined
      ds.analysisFailed = false
      ds.cache.overviewFast = true
      ds.cache.overviewUnavailable = false
      ds.cache.historyPartial = false
      rememberTailIds(ds, response.tailIds)
      ds.cache.overviewStamp = `${payload.revision}|${directoryAtRequest}|${headersAtRequest}|${priceAtRequest}|${costInput.key}`
      if (
        headersSigOf(ds) !== headersAtRequest ||
        ds.directory !== directoryAtRequest ||
        priceVersionOf(rt.state, ds.directory) !== priceAtRequest ||
        costInputOf(rt, ds).key !== costInput.key
      ) {
        ds.cache.overviewAgain = true
      }
      bumpRevs(rt.state, "data")
      bumpRevs(rt.state, "structure")
      bumpRevs(rt.state, "settle")
      if (ds.cache.tailDeferred === true) {
        ds.cache.tailDeferred = false
        scheduleTail(rt, ds)
      }
      rt.fire()
      return
    } finally {
      if (rt.state.revoked) {
        ds.overviewPending = false
        return
      }
      if (ds.cache.overviewUnavailable === true) {
        ds.cache.overviewAgain = false
        ds.overviewPending = false
        return
      }
      if (ds.cache.overviewAgain === true) {
        ds.cache.overviewAgain = false
        ds.overviewPending = false
        requestOverview(rt, ds)
      } else if (retry) {
        if (attempt < OVERVIEW_MAX_ATTEMPTS - 1) {
          if (retryDelay > 0) await yieldSlice(retryDelay)
          ds.overviewPending = false
          requestOverview(rt, ds, attempt + 1)
        } else {
          ds.overviewPending = false
          if (ds.overview === undefined) {
            ds.cache.overviewFast = false
            ds.cache.overviewUnavailable = true
            startHistoryLoad(rt, ds)
          } else {
            ds.cache.overviewStamp = undefined
          }
          rt.fire()
        }
      } else {
        ds.overviewPending = false
      }
    }
  })
}

/** Try reading the transcript in the host from SQLite before falling back to REST paging. */
function startHydrateOrHistory(rt: Runtime, ds: Dataset): void {
  ds.cache.hydrating = true
  spawnTask(async () => {
    const response = await rpcCall(rt, ds.serverId, ds.directory, "hydrate", sessionInput(ds))
    if (rt.state.revoked) return
    ds.cache.hydrating = false
    const count = response?.count
    const revision = response?.revision
    if (response?.available === true && typeof count === "number" && typeof revision === "number") {
      if (revision > ds.revision) ds.revision = revision
      ds.messageCount = count
      ds.loaded = true
      ds.loadError = undefined
      ds.cache.historyPartial = false
      rememberTailIds(ds, response.tailIds)
      if (ds.revision > 0) requestAnalysis(rt, ds)
      bumpRevs(rt.state, "structure")
      bumpRevs(rt.state, "settle")
      bumpRevs(rt.state, "data")
      if (ds.cache.tailDeferred === true) {
        ds.cache.tailDeferred = false
        scheduleTail(rt, ds)
      }
      rt.fire()
      return
    }
    startHistoryLoad(rt, ds)
    rt.fire()
  })
}

function startHistoryLoad(rt: Runtime, ds: Dataset): void {
  if (ds.loadingHistory) return
  ds.loadingHistory = true
  ds.cache.historyPartial = true
  ds.cache.tailDeferred = false
  ds.cache.analysisKey = undefined
  ds.cache.analysisStamp = undefined
  ds.loadError = undefined
  rt.bump("ui")
  let progressAt = -1
  let lastPartialAt = 0
  let lastScanAt = 0
  spawnTask(async () => {
    const ok = await fetchAllMessages(rt, ds, async (loaded) => {
      if (rt.state.revoked || ds.loadingHistory !== true) return
      if (loaded === progressAt || panelMemoryOf(ds.id).ui.view !== "browser") return
      progressAt = loaded
      const now = Date.now()
      const analysisDue = ds.analysisPending !== true && (lastPartialAt === 0 || now - lastPartialAt >= PARTIAL_ANALYSIS_MS)
      // The lazy file/command scan also starts on the first partial snapshot; later pages wait for the
      // final full scan so a growing transcript is not re-fetched repeatedly.
      const scanDue =
        ds.cache.toolScanRequested === true &&
        ds.toolScan === undefined &&
        ds.toolScanPending !== true &&
        ds.toolScanFailed !== true &&
        (lastScanAt === 0 || now - lastScanAt >= PARTIAL_ANALYSIS_MS)
      if (analysisDue || scanDue) {
        if (analysisDue) {
          lastPartialAt = now
          requestAnalysis(rt, ds)
        }
        if (scanDue) {
          lastScanAt = now
          ensureToolScan(rt, ds)
        }
        // Pause ingest briefly so the host analysis snapshot stays on one revision while its chunks load.
        // shortcut: wait up to ~1.6s of 4ms timer ticks; slower partial analysis/scans fall back to the next pass.
        for (let spin = 0; spin < 400 && (ds.analysisPending === true || ds.toolScanPending === true); spin++) await yieldSlice()
      }
      if (rt.state.revoked) return
      rt.fire()
    }, true)
    ds.loadingHistory = false
    ds.loaded = ok
    if (ok) ds.loadError = undefined
    if (ds.analysis !== undefined && ds.analysis.revision >= ds.revision) ds.cache.historyPartial = false
    if (ds.revision > 0) requestAnalysis(rt, ds)
    rt.bump("structure")
    rt.bump("settle")
    rt.bump("data")
  })
}

/** Re-read the tail, and metadata when the host supports it. */
export function refreshSession(rt: Runtime, sessionId: string, serverId = "local", directory = ""): void {
  const ds = datasetOf(rt.state, sessionId, serverId, directory)
  probeHost(rt, ds.serverId)
  ensureInfo(rt, ds, true)
  ensureConfig(rt, ds)
  ds.childrenLoaded = false
  ds.childrenLoading = false
  ds.cache.browser = undefined
  ds.cache.browserDetails = undefined
  ds.cache.fileList = undefined
  ds.cache.commandList = undefined
  ds.cache.fileOps = undefined
  ds.cache.briefs = undefined
  ds.cache.commandOutputs = undefined
  ds.cache.infoFailed = false
  ds.analysisFailed = false
  ds.cache.overviewStamp = undefined
  ds.cache.analysisStamp = undefined
  ds.cache.analysisKey = undefined
  if (ds.loadingHistory !== true) ds.cache.overviewUnavailable = false
  ds.toolScanFailed = false
  ds.snapshotLoaded = false
  reloadHeaders(rt, ds)
  ensureSnapshot(rt, ds)
  loadPrices(rt, ds.serverId, ds.directory, true)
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
const LIST_PAGE_SIZE = LIST_PAGE

interface PagedListState<M, T> {
  key: string
  stamp: number
  meta?: M
  pages: Map<number, T[]>
  pending: Set<number>
  failed: boolean
}

function pagedListOf<M, T>(ds: Dataset, name: string, key: string): PagedListState<M, T> {
  let state = ds.cache[name] as PagedListState<M, T> | undefined
  if (state === undefined || state.key !== key) {
    state = {
      key,
      stamp: (ds.cache[name]?.stamp ?? 0) + 1,
      pages: new Map(),
      pending: new Set(),
      failed: false,
    }
    ds.cache[name] = state
  }
  return state
}

function pageIndexesFor(first: number, last: number, size: number): number[] {
  const start = Math.max(0, Math.floor(Math.min(first, last) / size))
  const end = Math.max(0, Math.floor(Math.max(first, last) / size))
  const out: number[] = []
  for (let page = start; page <= end; page++) out.push(page)
  return out
}

function trimPagedPages<T>(pages: Map<number, T[]>, center: number): void {
  for (const page of [...pages.keys()]) {
    if (Math.abs(page - center) > 1) pages.delete(page)
  }
}

function pageRowOf<T>(pages: ReadonlyMap<number, T[]>, size: number, index: number): T | undefined {
  const page = Math.floor(index / size)
  return pages.get(page)?.[index - page * size]
}

export interface ListRange {
  readonly first: number
  readonly last: number
}

export interface FileListQueryInput {
  readonly stepID?: string
  readonly query: string
  readonly filter: FileFilterKind
  readonly sort: FileSortKind
}

export interface FileListView {
  readonly meta?: FileListResponse
  readonly pages: ReadonlyMap<number, FileRow[]>
  readonly pending: boolean
  readonly failed: boolean
  readonly stamp: number
  readonly pageSize: number
}

export function fileListRowOf(view: FileListView, index: number): FileRow | undefined {
  return pageRowOf(view.pages, view.pageSize, index)
}

/** Load only the file-list page(s) covering the visible rows. */
export function ensureFileList(rt: Runtime, ds: Dataset, query: FileListQueryInput, range: ListRange): FileListView {
  const recent = ds.loadingHistory === true ? PARTIAL_SCAN_MESSAGES : undefined
  const key = [ds.revision, ds.directory, recent ?? "", query.stepID ?? "", query.query, query.filter, query.sort].join("|")
  const state = pagedListOf<FileListResponse, FileRow>(ds, "fileList", key)
  for (const pageIndex of rt.state.revoked ? [] : pageIndexesFor(range.first, range.last, LIST_PAGE_SIZE)) {
    if (state.pages.has(pageIndex) || state.pending.has(pageIndex) || state.failed) continue
    state.pending.add(pageIndex)
    spawnTask(async () => {
      const response = (await rpcCall(rt, ds.serverId, ds.directory, "fileList", {
        ...sessionInput(ds),
        ...(recent === undefined ? {} : { recent }),
        ...(query.stepID === undefined ? {} : { stepID: query.stepID }),
        query: query.query,
        filter: query.filter,
        sort: query.sort,
        offset: pageIndex * LIST_PAGE_SIZE,
        limit: LIST_PAGE_SIZE,
      })) as FileListResponse | undefined
      if (ds.cache.fileList !== state) return
      state.pending.delete(pageIndex)
      if (rt.state.revoked) return
      if (response !== null && response !== undefined && typeof response.revision === "number" && Array.isArray(response.rows)) {
        if (response.revision < ds.revision) {
          state.stamp += 1
          rt.fire()
          return
        }
        if (response.revision > ds.revision) {
          ds.revision = response.revision
          requestAnalysis(rt, ds)
          state.stamp += 1
          rt.fire()
          return
        }
        state.meta = { ...response, rows: [] }
        state.pages.set(pageIndex, response.rows.slice())
        trimPagedPages(state.pages, pageIndex)
        state.failed = false
        ds.toolScanFailed = false
        state.stamp += 1
        bumpDatasetLocal(ds, "files")
        rt.fire()
        return
      }
      state.failed = true
      if (recent === undefined && ds.loadingHistory !== true) ds.toolScanFailed = true
      state.stamp += 1
      rt.fire()
    })
  }
  return {
    meta: state.meta,
    pages: state.pages,
    pending: state.pending.size > 0,
    failed: state.failed,
    stamp: state.stamp,
    pageSize: LIST_PAGE_SIZE,
  }
}

export interface CommandListQueryInput {
  readonly stepID?: string
  readonly filter: CommandFilter
  readonly sort: CommandSort
  readonly query: string
  readonly program?: string
}

export interface CommandListView {
  readonly meta?: CommandListResponse
  readonly pages: ReadonlyMap<number, CommandRow[]>
  readonly pending: boolean
  readonly failed: boolean
  readonly stamp: number
  readonly pageSize: number
}

export function commandListRowOf(view: CommandListView, index: number): CommandRow | undefined {
  return pageRowOf(view.pages, view.pageSize, index)
}

/** Load only the command-list page(s) covering the visible rows. */
export function ensureCommandList(rt: Runtime, ds: Dataset, query: CommandListQueryInput, range: ListRange): CommandListView {
  const recent = ds.loadingHistory === true ? PARTIAL_SCAN_MESSAGES : undefined
  const key = [
    ds.revision,
    ds.directory,
    recent ?? "",
    query.stepID ?? "",
    query.filter,
    query.sort,
    query.query,
    query.program ?? "",
  ].join("|")
  const state = pagedListOf<CommandListResponse, CommandRow>(ds, "commandList", key)
  for (const pageIndex of rt.state.revoked ? [] : pageIndexesFor(range.first, range.last, LIST_PAGE_SIZE)) {
    if (state.pages.has(pageIndex) || state.pending.has(pageIndex) || state.failed) continue
    state.pending.add(pageIndex)
    spawnTask(async () => {
      const response = (await rpcCall(rt, ds.serverId, ds.directory, "commandList", {
        ...sessionInput(ds),
        ...(recent === undefined ? {} : { recent }),
        ...(query.stepID === undefined ? {} : { stepID: query.stepID }),
        filter: query.filter,
        sort: query.sort,
        query: query.query,
        ...(query.program === undefined ? {} : { program: query.program }),
        offset: pageIndex * LIST_PAGE_SIZE,
        limit: LIST_PAGE_SIZE,
      })) as CommandListResponse | undefined
      if (ds.cache.commandList !== state) return
      state.pending.delete(pageIndex)
      if (rt.state.revoked) return
      if (
        response !== null &&
        response !== undefined &&
        typeof response.revision === "number" &&
        Array.isArray(response.rows) &&
        typeof response.total === "number" &&
        response.summary !== undefined
      ) {
        if (response.revision < ds.revision) {
          state.stamp += 1
          rt.fire()
          return
        }
        if (response.revision > ds.revision) {
          ds.revision = response.revision
          requestAnalysis(rt, ds)
          state.stamp += 1
          rt.fire()
          return
        }
        state.meta = { ...response, rows: [] }
        state.pages.set(pageIndex, response.rows.slice())
        trimPagedPages(state.pages, pageIndex)
        state.failed = false
        ds.toolScanFailed = false
        state.stamp += 1
        bumpDatasetLocal(ds, "commands")
        rt.fire()
        return
      }
      state.failed = true
      if (recent === undefined && ds.loadingHistory !== true) ds.toolScanFailed = true
      state.stamp += 1
      rt.fire()
    })
  }
  return {
    meta: state.meta,
    pages: state.pages,
    pending: state.pending.size > 0,
    failed: state.failed,
    stamp: state.stamp,
    pageSize: LIST_PAGE_SIZE,
  }
}

export interface FileOpsView {
  readonly rows: readonly FileOpRow[]
  readonly total: number
  readonly pending: boolean
  readonly failed: boolean
  readonly loaded: boolean
  readonly stamp: number
}

/** Fetch the expanded file's ops from the host (only as many as the UI shows). */
export function ensureFileOps(rt: Runtime, ds: Dataset, input: { readonly path: string; readonly stepID?: string; readonly limit: number }): FileOpsView {
  const recent = ds.loadingHistory === true ? PARTIAL_SCAN_MESSAGES : undefined
  const key = [ds.revision, ds.directory, recent ?? "", input.stepID ?? "", input.path].join("|")
  let state = ds.cache.fileOps as
    | { key: string; stamp: number; total: number; rows: FileOpRow[]; pending: boolean; failed: boolean; loadedLimit: number }
    | undefined
  if (state === undefined || state.key !== key) {
    state = { key, stamp: (state?.stamp ?? 0) + 1, total: 0, rows: [], pending: false, failed: false, loadedLimit: 0 }
    ds.cache.fileOps = state
  }
  const limit = Math.max(1, Math.floor(input.limit))
  if (!rt.state.revoked && !state.pending && !state.failed && state.loadedLimit < limit) {
    state.pending = true
    const wanted = limit
    spawnTask(async () => {
      const response = (await rpcCall(rt, ds.serverId, ds.directory, "fileOps", {
        ...sessionInput(ds),
        ...(recent === undefined ? {} : { recent }),
        ...(input.stepID === undefined ? {} : { stepID: input.stepID }),
        path: input.path,
        offset: 0,
        limit: wanted,
      })) as FileOpsResponse | undefined
      if (ds.cache.fileOps !== state) return
      state.pending = false
      if (rt.state.revoked) return
      if (response !== null && response !== undefined && typeof response.total === "number" && Array.isArray(response.rows)) {
        state.rows = response.rows.slice()
        state.total = response.total
        state.loadedLimit = wanted
        state.failed = false
      } else {
        state.failed = true
      }
      state.stamp += 1
      rt.fire()
    })
  }
  return { rows: state.rows, total: state.total, pending: state.pending, failed: state.failed, loaded: state.loadedLimit > 0, stamp: state.stamp }
}

export function fileOpsViewOf(ds: Dataset, path: string, stepID?: string, limit = LIST_PAGE): FileOpsView {
  const recent = ds.loadingHistory === true ? PARTIAL_SCAN_MESSAGES : undefined
  const key = [ds.revision, ds.directory, recent ?? "", stepID ?? "", path].join("|")
  const state = ds.cache.fileOps as
    | { key: string; stamp: number; total: number; rows: FileOpRow[]; pending: boolean; failed: boolean; loadedLimit: number }
    | undefined
  if (state === undefined || state.key !== key) {
    return { rows: [], total: 0, pending: false, failed: false, loaded: false, stamp: 0 }
  }
  return { rows: state.rows, total: state.total, pending: state.pending, failed: state.failed, loaded: state.loadedLimit >= limit, stamp: state.stamp }
}

/** Clear failed file/command pages so the next render requests them again. */
export function retryListScans(rt: Runtime, ds: Dataset): void {
  ds.toolScanFailed = false
  ds.cache.fileList = undefined
  ds.cache.commandList = undefined
  ds.cache.fileOps = undefined
  rt.fire()
}

/** Request the detailed header snapshot for a timestamp, caching by system/tools hashes. */
/** Retry the host analysis after an explicit user action. */
export function retryAnalysis(rt: Runtime, ds: Dataset): void {
  ds.analysisFailed = false
  if (ds.analysisPending === true) {
    ds.analysisAgain = true
    rt.fire()
    return
  }
  ds.cache.analysisKey = undefined
  ds.cache.analysisStamp = undefined
  ds.cache.overviewStamp = undefined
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
      rt.fire()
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
    rt.fire()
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
export function ensureToolScan(rt: Runtime, ds: Dataset, force = false, attempt = 0): void {
  if (rt.state.revoked || ds.revision <= 0) return
  ds.cache.toolScanRequested = true
  if (
    !force &&
    ds.toolScan !== undefined &&
    ds.toolScan.revision === ds.revision &&
    ds.cache.toolScanPartial !== true
  ) {
    return
  }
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
  // The loading preview is capped to the newest messages; the post-history scan loads everything.
  const recent = ds.loadingHistory === true ? PARTIAL_SCAN_MESSAGES : undefined
  spawnTask(async () => {
    let retry = false
    const fail = (): void => {
      // While history is still streaming, the next partial checkpoint retries; keep the section open.
      if (ds.loadingHistory !== true) ds.toolScanFailed = true
    }
    try {
      const result = await fetchToolScan(rt, ds, recent)
      if (rt.state.revoked) return
      if (result.stale === true) {
        if (attempt < TOOL_SCAN_MAX_ATTEMPTS - 1) retry = true
        else fail()
        return
      }
      const payload = result.payload
      if (
        payload === null ||
        payload === undefined ||
        typeof payload.revision !== "number" ||
        !Array.isArray(payload.commands) ||
        !Array.isArray(payload.files)
      ) {
        if (attempt < TOOL_SCAN_MAX_ATTEMPTS - 1) retry = true
        else fail()
        return
      }
      let adopted = false
      if (payload.revision > ds.revision) {
        if (ds.loadingHistory !== true) {
          // The host snapshot is ahead of this GUI (reordered ingest or another panel). Adopt it and
          // refresh the analysis so rows and charts catch up instead of failing the whole scan.
          ds.revision = payload.revision
          adopted = true
        }
      } else if (payload.revision !== ds.revision) {
        if (attempt < TOOL_SCAN_MAX_ATTEMPTS - 1 || ds.revision !== revisionAtRequest) retry = true
        else fail()
        return
      }
      ds.toolScan = payload
      ds.toolScanFailed = false
      ds.cache.toolScanPartial = recent !== undefined
      bumpDatasetLocal(ds, "files")
      bumpDatasetLocal(ds, "commands")
      await warmToolScanModels(rt, ds)
      if (rt.state.revoked) return
      if (adopted) requestAnalysis(rt, ds)
      rt.fire()
    } finally {
      if (rt.state.revoked) {
        ds.toolScanPending = false
        return
      }
      if (ds.cache.toolScanAgain === true) retry = true
      if (retry) {
        ds.cache.toolScanAgain = false
        ds.toolScanFailed = false
        // Keep pending set through the backoff so renders do not start a parallel scan.
        await yieldSlice(TOOL_SCAN_RETRY_MS * (attempt + 1))
        ds.toolScanPending = false
        if (rt.state.revoked) return
        ensureToolScan(rt, ds, false, ds.revision !== revisionAtRequest ? 0 : attempt + 1)
      } else {
        ds.toolScanPending = false
        if (ds.toolScanFailed === true) rt.fire()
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

interface BriefEntry {
  value: StepBrief
  key: string
  version: number
}

interface BriefState {
  map: Map<string, BriefEntry>
  pending: Set<string>
  failed: Set<string>
  nextVersion: number
}

function briefStateOf(ds: Dataset): BriefState {
  let state = ds.cache.briefs as BriefState | undefined
  if (state === undefined) {
    state = { map: new Map(), pending: new Set(), failed: new Set(), nextVersion: 0 }
    ds.cache.briefs = state
  }
  return state
}

/** Key the brief to the displayed analysis snapshot instead of every transcript ingest revision. */
function briefRevisionKeyOf(ds: Dataset): string {
  return String(ds.analysisVersion ?? 0)
}

function requestStepBrief(rt: Runtime, ds: Dataset, cache: BriefState, stepID: string, revisionKey: string): void {
  cache.pending.add(stepID)
  spawnTask(async () => {
    const payload = (await rpcCall(rt, ds.serverId, ds.directory, "brief", { sessionID: ds.id, stepID })) as
      | StepBriefResponse
      | undefined
    if (rt.state.revoked) return
    cache.pending.delete(stepID)
    const brief = payload?.brief
    const failedKey = `${revisionKey}|${stepID}`
    if (brief !== null && brief !== undefined && typeof brief === "object") {
      const next = brief as StepBrief
      const previous = cache.map.get(stepID)
      if (previous !== undefined && JSON.stringify(previous.value) === JSON.stringify(next)) {
        // Same visible brief for the newer analysis: keep the rendered tree and version untouched.
        previous.key = revisionKey
        cache.failed.delete(failedKey)
        return
      }
      cache.nextVersion += 1
      cache.map.delete(stepID)
      cache.map.set(stepID, { value: next, key: revisionKey, version: cache.nextVersion })
      if (cache.map.size > 64) cache.map.delete(cache.map.keys().next().value as string)
      cache.failed.delete(failedKey)
      rt.fire()
    } else {
      cache.failed.add(failedKey)
      if (cache.failed.size > 64) cache.failed.delete(cache.failed.keys().next().value as string)
      if (cache.map.get(stepID) === undefined) rt.fire()
    }
  })
}

/** Lazily fetch the hovered step's brief from the host, keeping stale content visible while refreshing. */
export function ensureStepBrief(rt: Runtime, ds: Dataset, stepID: string): StepBrief | undefined {
  if (rt.state.revoked || ds.revision <= 0) return undefined
  const cache = briefStateOf(ds)
  const revisionKey = briefRevisionKeyOf(ds)
  const entry = cache.map.get(stepID)
  if (entry !== undefined) {
    if (entry.key !== revisionKey && !cache.pending.has(stepID) && !cache.failed.has(`${revisionKey}|${stepID}`)) {
      requestStepBrief(rt, ds, cache, stepID, revisionKey)
    }
    return entry.value
  }
  if (cache.pending.has(stepID) || cache.failed.has(`${revisionKey}|${stepID}`)) return undefined
  requestStepBrief(rt, ds, cache, stepID, revisionKey)
  return undefined
}

export function stepBriefStatusOf(ds: Dataset, stepID: string): "ready" | "pending" | "failed" | "idle" {
  const cache = ds.cache.briefs as BriefState | undefined
  if (cache === undefined) return "idle"
  if (cache.map.has(stepID)) return "ready"
  const key = `${briefRevisionKeyOf(ds)}|${stepID}`
  if (cache.failed.has(key)) return "failed"
  if (cache.pending.has(stepID)) return "pending"
  return "idle"
}

/** Monotonic version that only advances when the displayed brief content actually changes. */
export function stepBriefVersionOf(ds: Dataset, stepID: string): number {
  const cache = ds.cache.briefs as BriefState | undefined
  return cache?.map.get(stepID)?.version ?? 0
}

/** Retry a failed step brief after the user asks for it. */
export function retryStepBrief(rt: Runtime, ds: Dataset, stepID: string): void {
  const cache = briefStateOf(ds)
  cache.failed.delete(`${briefRevisionKeyOf(ds)}|${stepID}`)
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
  readonly input?: BrowserRequest
  readonly data: BrowserResponse
}

function browserStaleCompatible(previous: BrowserRequest, input: BrowserRequest): boolean {
  return (
    previous.sessionID === input.sessionID &&
    previous.includeStep === input.includeStep &&
    previous.stepID === input.stepID &&
    (previous.flat === true) === (input.flat === true) &&
    (previous.openCategory ?? "") === (input.openCategory ?? "") &&
    (previous.query ?? "") === (input.query ?? "") &&
    (previous.sort ?? "") === (input.sort ?? "") &&
    (previous.focus ?? "") === (input.focus ?? "")
  )
}

interface BrowserCacheState {
  readonly entries: Map<string, BrowserEntry>
  readonly main: BrowserSlot
  readonly delta: BrowserSlot
  stamp: number
}

function browserCacheOf(ds: Dataset): BrowserCacheState {
  let cache = ds.cache.browser as BrowserCacheState | undefined
  if (cache === undefined) {
    cache = {
      entries: new Map(),
      main: { running: false },
      delta: { running: false },
      stamp: 0,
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
  readonly stamp: number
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
  let view: BrowserView = { data: hit?.data, exact: hit !== undefined, pending: false, failed: false, stamp: cache.stamp }
  if (hit === undefined) {
    for (const entry of cache.entries.values()) {
      if (entry.input !== undefined && browserStaleCompatible(entry.input, input)) {
        view = { data: entry.data, exact: false, pending: false, failed: false, stamp: cache.stamp }
      }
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
          cache.entries.set(want.key, { key: want.key, scopeKey: want.scopeKey, input: want.input, data: response })
          if (cache.entries.size > 8) cache.entries.delete(cache.entries.keys().next().value as string)
          cache.stamp += 1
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
  const response = await rpcCall(rt, ds.serverId, ds.directory, "hydrate", sessionInput(ds))
  if (rt.state.revoked) return
  const count = response?.count
  const revision = response?.revision
  if (response?.available === true && typeof count === "number" && typeof revision === "number") {
    if (revision > ds.revision) ds.revision = revision
    ds.messageCount = count
    ds.loaded = true
    ds.loadError = undefined
    rememberTailIds(ds, response.tailIds)
    return
  }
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
    probeHost(rt, serverId)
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
          // Discard an intermediate reply when a newer request was queued while it was in flight.
          if (current?.key !== want.key) continue
          state.fleetModel = payload
          state.fleetModelKey = want.key
          if (state.fleetModelFailedKey !== undefined) state.fleetModelFailedKey = undefined
          rt.fire()
          return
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

/** Newest cached detail for one session, kept visible while a newer revision loads. */
function staleFleetDetailOf(state: AppState, sessionID: string): FleetDetail | undefined {
  const prefix = `${sessionID}|`
  let stale: FleetDetail | undefined
  for (const [key, detail] of state.fleetDetailCache) {
    if (key.startsWith(prefix)) stale = detail
  }
  return stale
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
  const stale = staleFleetDetailOf(state, sessionID)
  if (state.revoked || state.fleetDetailPending.has(key) || state.fleetDetailFailed.has(key)) return stale
  state.fleetDetailPending.add(key)
  spawnTask(async () => {
    const payload = (await rpcCall(rt, serverId, directory, "fleetDetail", {
      sessionID,
      offset: 0,
      limit: MESSAGE_PAGE,
    })) as FleetDetailResponse | undefined
    if (state.revoked) return
    state.fleetDetailPending.delete(key)
    const detail = payload?.detail
    if (detail !== null && detail !== undefined && typeof detail === "object" && Array.isArray(detail.rows)) {
      // Keep one snapshot per session: a long transcript re-fetched every step must not pin 16 copies.
      const prefix = `${sessionID}|`
      for (const existingKey of [...state.fleetDetailCache.keys()]) {
        if (existingKey !== key && existingKey.startsWith(prefix)) state.fleetDetailCache.delete(existingKey)
      }
      for (const existingKey of [...state.fleetMessagePages.keys()]) {
        if (existingKey !== key && existingKey.startsWith(prefix)) state.fleetMessagePages.delete(existingKey)
      }
      let stored: FleetDetail = detail
      if (typeof detail.rowCount === "number") {
        const pages = fleetMessagePagesOf(rt, key)
        pages.pages.set(0, detail.rows.slice())
        pages.stamp += 1
        stored = { ...detail, rows: [] }
      }
      state.fleetDetailCache.delete(key)
      state.fleetDetailCache.set(key, stored)
      if (state.fleetDetailCache.size > 16) state.fleetDetailCache.delete(state.fleetDetailCache.keys().next().value as string)
      state.fleetDetailFailed.delete(key)
      rt.fire()
      return
    }
    state.fleetDetailFailed.add(key)
    if (state.fleetDetailFailed.size > 32) state.fleetDetailFailed.delete(state.fleetDetailFailed.keys().next().value as string)
    rt.fire()
  })
  return stale
}

function fleetMessagePagesOf(rt: Runtime, key: string): FleetMessagePages {
  if (rt.state.fleetMessagePages === undefined) rt.state.fleetMessagePages = new Map()
  const map = rt.state.fleetMessagePages
  let pages = map.get(key)
  if (pages === undefined) {
    pages = { key, stamp: 1, pages: new Map(), pending: new Set(), failed: false }
    map.set(key, pages)
    // shortcut: keep loaded inspector pages for the last 16 detail keys; older pages reload on demand.
    while (map.size > 16) map.delete(map.keys().next().value as string)
  } else if (map.size > 1) {
    map.delete(key)
    map.set(key, pages)
  }
  return pages
}

export interface FleetMessagePagesView {
  readonly pages: ReadonlyMap<number, FleetRow[]>
  readonly pending: boolean
  readonly failed: boolean
  readonly stamp: number
  readonly loaded: number
}

export function fleetMessagePagesViewOf(state: AppState, key: string | undefined): FleetMessagePagesView | undefined {
  if (key === undefined) return undefined
  const pages = state.fleetMessagePages?.get(key)
  if (pages === undefined) return undefined
  let loaded = 0
  for (const rows of pages.pages.values()) loaded += rows.length
  return { pages: pages.pages, pending: pages.pending.size > 0, failed: pages.failed, stamp: pages.stamp, loaded }
}

export function fleetMessageRowOf(view: FleetMessagePagesView | undefined, size: number, index: number): FleetRow | undefined {
  return view === undefined ? undefined : pageRowOf(view.pages, size, index)
}

/** Load only the inspector transcript page(s) covering the visible rows. */
export function ensureFleetMessagePages(
  rt: Runtime,
  sessionID: string,
  detailKey: string,
  range: ListRange,
  serverId = "local",
  directory = "",
): FleetMessagePagesView {
  const state = fleetMessagePagesOf(rt, detailKey)
  const view = fleetMessagePagesViewOf(rt.state, detailKey) as FleetMessagePagesView
  if (rt.state.revoked || state.failed) return view
  for (const pageIndex of pageIndexesFor(range.first, range.last, MESSAGE_PAGE)) {
    if (state.pages.has(pageIndex) || state.pending.has(pageIndex)) continue
    state.pending.add(pageIndex)
    spawnTask(async () => {
      const payload = (await rpcCall(rt, serverId, directory, "fleetDetail", {
        sessionID,
        offset: pageIndex * MESSAGE_PAGE,
        limit: MESSAGE_PAGE,
      })) as FleetDetailResponse | undefined
      state.pending.delete(pageIndex)
      if (rt.state.revoked) return
      const detail = payload?.detail
      if (detail !== null && detail !== undefined && typeof detail === "object" && Array.isArray(detail.rows)) {
        state.pages.set(pageIndex, detail.rows.slice())
        for (const loaded of [...state.pages.keys()]) {
          if (Math.abs(loaded - pageIndex) > 1) state.pages.delete(loaded)
        }
        state.failed = false
      } else {
        state.failed = true
      }
      state.stamp += 1
      rt.fire()
    })
  }
  return fleetMessagePagesViewOf(rt.state, detailKey) as FleetMessagePagesView
}

/** Clear a failed fleet inspector detail request so the next render retries it. */
export function retryFleetDetail(rt: Runtime, key: string | undefined): void {
  if (key !== undefined) {
    rt.state.fleetDetailFailed.delete(key)
    rt.state.fleetMessagePages.delete(key)
  }
  rt.fire()
}

/** Debounced tail refresh after a step, execution or compaction completes. */
export function scheduleTail(rt: Runtime, ds: Dataset): void {
  if (ds.timers.structureTail !== undefined) return
  const spawnRefresh = () => {
    ds.timers.structureTail = undefined
    if (rt.state.revoked) return
    spawnTask(async () => {
      if (!ds.loaded && !ds.loadingHistory) {
        // A fast Overview or SQLite hydrate is in flight; catch up once it commits.
        if (ds.overviewPending === true || ds.cache.hydrating === true) ds.cache.tailDeferred = true
        return
      }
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
  if (parent === undefined || (parent.analysis === undefined && parent.analysisPending !== true && parent.overview === undefined)) return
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
    if (state.fleet.familyFor !== undefined) scheduleFleetReload(rt, state.fleet.familyFor, known?.serverId ?? state.hostServerId ?? "local", state.fleetDirectory ?? "")
    rt.bump("data")
  }
  if (SESSION_META_EVENTS.has(type)) {
    if (known !== undefined) {
      known.info = undefined
      ensureInfo(rt, known)
    }
    if (state.fleet.familyFor !== undefined) {
      scheduleFleetReload(rt, state.fleet.familyFor, known?.serverId ?? state.hostServerId ?? "local", known?.directory ?? state.fleetDirectory ?? "")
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
      // Cost/tokens are not shown in Details, and Fleet merges them into its next step/tail model.
      if (usageRepaintNeededOf(rt, sessionID)) rt.bump("data")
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
