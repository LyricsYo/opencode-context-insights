import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import { buildBase, type BaseData, type ModelEntryLike } from "../gui/base.ts"
import { buildFleetModel, createFleetCache, type FleetCache } from "../gui/fleet.ts"
import { fleetHue } from "../gui/fleetModel.ts"
import { buildBrowserGroups, buildStepBrief, type BrowserGroup, type BrowserRow, type CommandRow, type StepBrief } from "../shared/report.ts"
import { buildFleet } from "../shared/fleet.ts"
import { loadPriceBook } from "../shared/cost.ts"
import { headerAt, type HeaderDetail } from "../shared/header.ts"

export interface AnalyzerDeps {
  readonly ctx: any
  readonly headers: {
    versionsOf(sessionID: string): Promise<any[]>
    headerOf(sessionID: string, at: number): Promise<HeaderDetail | null>
  }
  readonly snapshots: {
    get(sessionID: string): any | undefined
  }
  readonly priceBook?: () => Promise<any | undefined>
}

interface CachedMessages {
  version: number
  messages: SessionMessageInfo[]
}

interface CachedBase {
  version: number
  base: BaseData
}

interface CachedGroups {
  groups: BrowserGroup[]
  headerState: string
  headerError?: string
}

interface CachedFleet {
  cache: FleetCache
}

function asArray<T>(value: any): T[] {
  if (Array.isArray(value)) return value
  if (value && Array.isArray(value.data)) return value.data
  return []
}

function toRecord<V>(map: ReadonlyMap<string, V> | Iterable<readonly [string, V]>): Record<string, V> {
  return Object.fromEntries(map instanceof Map ? map.entries() : map)
}

function stripCommand(row: CommandRow): any {
  const { output: _output, ...rest } = row as any
  return { ...rest, output: "" }
}

function trimRow(row: BrowserRow): any {
  const { text, input, output, schema, description, files, ...rest } = row as any
  const search = `${row.name} ${row.preview} ${text ?? output ?? input ?? ""}`.slice(0, 1024)
  return { ...rest, searchText: search }
}

function trimGroups(groups: readonly BrowserGroup[]): any[] {
  return groups.map((group) => ({
    key: group.key,
    tokens: group.tokens,
    rows: group.rows.map(trimRow),
  }))
}

function serializeBase(base: BaseData, fleetHues: Map<string, string>): any {
  const { stepsByID: _stepsByID, turnStepCounts, stepStampByID, messageOrder, modelName, limit, outputLimit, trigger: _trigger, triggerPct: _triggerPct, toolScan: _toolScan, sessionIndex, ...rest } = base
  return {
    ...rest,
    sessionIndex: {
      steps: [],
      scan: { steps: [], generated: sessionIndex.scan.generated, tools: [] },
      turnCount: sessionIndex.turnCount,
      eventCounts: sessionIndex.eventCounts,
      eventTotal: sessionIndex.eventTotal,
    },
    turnStepCounts: Object.fromEntries(turnStepCounts.entries()),
    stepStampByID: toRecord(stepStampByID),
    messageOrder: toRecord(messageOrder),
    allCommands: base.allCommands.map(stripCommand),
    toolScan: { commands: base.allCommands.map(stripCommand), files: base.files },
    fleetHues: toRecord(fleetHues),
    modelName,
    limit,
    outputLimit,
  }
}

export function createAnalyzer(deps: AnalyzerDeps) {
  const { ctx, headers, snapshots } = deps
  const messageCache = new Map<string, CachedMessages>()
  const messageInFlight = new Map<string, { version: number; promise: Promise<SessionMessageInfo[]> }>()
  const headersCache = new Map<string, { version: number; versions: any[] }>()
  const baseCache = new Map<string, CachedBase>()
  const fullGroupsCache = new Map<string, CachedGroups>()
  const fleetCaches = new Map<string, CachedFleet>()
  let priceBookPromise: Promise<any | undefined> | undefined
  const modelsCache = new Map<string, { at: number; models: ModelEntryLike[] }>()
  const loadPrices = deps.priceBook ?? loadPriceBook

  function priceBook(): Promise<any | undefined> {
    if (priceBookPromise === undefined) priceBookPromise = loadPrices().catch(() => undefined)
    return priceBookPromise
  }

  async function modelsFor(directory: string): Promise<ModelEntryLike[]> {
    const cached = modelsCache.get(directory)
    if (cached !== undefined && Date.now() - cached.at < 30_000) return cached.models
    try {
      const result = await ctx.model.list({ location: { directory } })
      const data = Array.isArray(result) ? result : Array.isArray(result?.data) ? result.data : []
      modelsCache.set(directory, { at: Date.now(), models: data })
      return data
    } catch {
      return cached?.models ?? []
    }
  }

  async function messagesFor(sessionID: string, version: number): Promise<SessionMessageInfo[]> {
    const cached = messageCache.get(sessionID)
    if (cached !== undefined && cached.version === version) return cached.messages
    const inFlight = messageInFlight.get(sessionID)
    if (inFlight !== undefined && inFlight.version === version) return inFlight.promise
    const request = (async (): Promise<SessionMessageInfo[]> => {
      try {
        const result = await ctx.session.context({ sessionID })
        const messages = asArray<SessionMessageInfo>(result)
        messageCache.set(sessionID, { version, messages })
        return messages
      } catch {
        return cached?.messages ?? []
      }
    })()
    const promise = request.finally(() => {
      const current = messageInFlight.get(sessionID)
      if (current?.version === version && current.promise === promise) messageInFlight.delete(sessionID)
    })
    messageInFlight.set(sessionID, { version, promise })
    return promise
  }

  async function versionsFor(sessionID: string, version: number): Promise<any[]> {
    const cached = headersCache.get(sessionID)
    if (cached !== undefined && cached.version === version) return cached.versions
    try {
      const versions = await headers.versionsOf(sessionID)
      headersCache.set(sessionID, { version, versions })
      return versions
    } catch {
      return cached?.versions ?? []
    }
  }

  async function childrenFor(parentID: string): Promise<SessionInfo[]> {
    const all: SessionInfo[] = []
    let cursor: string | undefined
    for (let page = 0; page < 50; page++) {
      const result = await ctx.session.list({ parentID, limit: 200, ...(cursor ? { cursor } : {}) })
      const data = asArray<SessionInfo>(result)
      for (const item of data) all.push(item)
      const next = result?.cursor?.next
      if (!next || data.length === 0) break
      cursor = typeof next === "string" ? next : undefined
      if (cursor === undefined) break
    }
    return all
  }

  async function activeStatuses(): Promise<Map<string, string>> {
    const map = new Map<string, string>()
    try {
      const active = await ctx.session.active()
      const data = active?.data && typeof active.data === "object" ? active.data : active
      if (data && typeof data === "object") {
        for (const [id, value] of Object.entries(data)) {
          if (value !== null && value !== undefined) map.set(id, "running")
        }
      }
    } catch {
      // No active map: everything is idle.
    }
    return map
  }

  async function headerFor(sessionID: string, version: number, at: number | undefined): Promise<{ state: string; detail?: HeaderDetail | null; error?: string }> {
    if (at === undefined) return { state: "none", detail: undefined }
    try {
      const versions = await versionsFor(sessionID, version)
      const summary = headerAt(versions, at)
      if (summary === undefined) return { state: "missing", detail: null }
      const detail = await headers.headerOf(sessionID, at)
      return detail === null ? { state: "missing", detail: null } : { state: "ready", detail }
    } catch (error) {
      return { state: "error", detail: null, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async function report(input: any): Promise<any> {
    const sessionID = String(input.sessionID ?? "")
    const directory = String(input.directory ?? "")
    const version = Number(input.version ?? 0)
    if (sessionID === "") throw new Error("report needs sessionID")
    const [session, children, statuses, messages, models, book] = await Promise.all([
      ctx.session.get({ sessionID }).catch(() => undefined),
      childrenFor(sessionID).catch(() => []),
      activeStatuses(),
      messagesFor(sessionID, version),
      modelsFor(directory),
      priceBook(),
    ])
    const sessions = new Map<string, SessionInfo>()
    if (session) sessions.set(session.id, session)
    for (const child of children) sessions.set(child.id, child)
    let latestDoneAt: number | undefined
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      if (message.type === "assistant" && message.tokens && message.time.completed !== undefined) {
        latestDoneAt = message.time.created
        break
      }
    }
    let header: HeaderDetail | null | undefined = undefined
    if (latestDoneAt !== undefined) {
      const headerResult = await headerFor(sessionID, version, latestDoneAt)
      header = headerResult.detail
    }
    const base = buildBase({
      sessionId: sessionID,
      directory,
      sessions,
      messages: new Map([[sessionID, messages]]),
      headers: await versionsFor(sessionID, version),
      models,
      priceBook: book,
      snapshot: snapshots.get(sessionID),
      header,
    })
    baseCache.set(sessionID, { version, base })
    const running = (id: string) => statuses.get(id) === "running"
    const forest = buildFleet([...sessions.values()], sessionID, running)
    const hues = new Map<string, string>()
    for (const node of forest.nodes) hues.set(node.id, fleetHue(node))
    return { ...serializeBase(base, hues), statuses: toRecord(statuses) }
  }

  async function browserGroupsFor(input: any): Promise<CachedGroups & { key: string }> {
    const sessionID = String(input.sessionID ?? "")
    const version = Number(input.version ?? 0)
    const live = input.live === true
    const stepID = typeof input.stepID === "string" && input.stepID !== "" ? input.stepID : undefined
    const at = typeof input.at === "number" ? input.at : undefined
    const key = `${sessionID}|${version}|${live ? "live" : (stepID ?? "none")}|${at ?? ""}`
    const cached = fullGroupsCache.get(key)
    if (cached !== undefined) return { ...cached, key }
    const messages = await messagesFor(sessionID, version)
    const headerResult = await headerFor(sessionID, version, at)
    const headerDetail = headerResult.detail
    const groups = live
      ? buildBrowserGroups(messages, headerDetail, undefined, true)
      : buildBrowserGroups(messages, headerDetail, stepID, false)
    const entry: CachedGroups = { groups, headerState: headerResult.state, ...(headerResult.error !== undefined ? { headerError: headerResult.error } : {}) }
    fullGroupsCache.set(key, entry)
    if (fullGroupsCache.size > 6) fullGroupsCache.delete(fullGroupsCache.keys().next().value as string)
    return { ...entry, key }
  }

  async function browser(input: any): Promise<any> {
    const current = await browserGroupsFor(input)
    let deltaGroups: BrowserGroup[] | undefined
    const deltaBase = typeof input.deltaBaseStepID === "string" && input.deltaBaseStepID !== "" ? input.deltaBaseStepID : undefined
    if (deltaBase !== undefined && input.live !== true) {
      const base = await browserGroupsFor({ ...input, stepID: deltaBase, live: false, deltaBaseStepID: undefined })
      deltaGroups = base.groups
    }
    return {
      groups: trimGroups(current.groups),
      ...(deltaGroups !== undefined ? { deltaGroups: trimGroups(deltaGroups) } : {}),
      headerState: current.headerState,
      ...(current.headerError !== undefined ? { headerError: current.headerError } : {}),
    }
  }

  async function browserRow(input: any): Promise<any> {
    const current = await browserGroupsFor(input)
    const rowID = String(input.rowID ?? "")
    for (const group of current.groups) {
      const row = group.rows.find((entry) => entry.id === rowID)
      if (row !== undefined) return { row }
    }
    return { row: null }
  }

  async function brief(input: any): Promise<StepBrief> {
    const sessionID = String(input.sessionID ?? "")
    const version = Number(input.version ?? 0)
    const stepID = String(input.stepID ?? "")
    if (stepID === "") return { inputs: [], response: [] }
    const messages = await messagesFor(sessionID, version)
    return buildStepBrief(messages, stepID)
  }

  async function fleet(input: any): Promise<any> {
    const sessionID = String(input.sessionID ?? "")
    const directory = String(input.directory ?? "")
    const version = Number(input.version ?? 0)
    const stageWidth = typeof input.stageWidth === "number" ? input.stageWidth : 420
    const [root, statuses, models, book] = await Promise.all([
      ctx.session.get({ sessionID }).catch(() => undefined),
      activeStatuses(),
      modelsFor(directory),
      priceBook(),
    ])
    const sessions = new Map<string, SessionInfo>()
    if (root) sessions.set(root.id, root)
    const queue = [sessionID]
    const seen = new Set<string>([sessionID])
    for (let depth = 0; depth < 8 && queue.length > 0; depth++) {
      const batch = queue.splice(0, queue.length)
      for (const parentID of batch) {
        const children = await childrenFor(parentID).catch(() => [])
        for (const child of children) {
          if (seen.has(child.id)) continue
          seen.add(child.id)
          sessions.set(child.id, child)
          queue.push(child.id)
        }
      }
    }
    const list = [...sessions.values()]
    const messageEntries = await Promise.all(
      list.map(async (session) => [session.id, await messagesFor(session.id, version)] as const),
    )
    const messages = new Map<string, SessionMessageInfo[]>(messageEntries)
    const ownHeaders = await versionsFor(sessionID, version)
    const fleetHeaders = new Map<string, readonly any[]>()
    const otherIDs = list.filter((session) => session.id !== sessionID).map((session) => session.id)
    for (let start = 0; start < otherIDs.length; start += 8) {
      const slice = otherIDs.slice(start, start + 8)
      const results = await Promise.all(slice.map(async (id) => [id, await versionsFor(id, version)] as const))
      for (const [id, versions] of results) fleetHeaders.set(id, versions)
    }
    let fleetCache = fleetCaches.get(sessionID)
    if (fleetCache === undefined) {
      fleetCache = { cache: createFleetCache() }
      fleetCaches.set(sessionID, fleetCache)
    }
    const model = buildFleetModel({
      sessionId: sessionID,
      view: "fleet",
      sessions: list,
      messages,
      statuses,
      headers: ownHeaders,
      fleetHeaders,
      models,
      priceBook: book,
      pinned: typeof input.pinned === "string" ? input.pinned : undefined,
      hover: typeof input.hover === "string" ? input.hover : undefined,
      now: typeof input.now === "number" ? input.now : Date.now(),
      structureTick: version,
      childStructureTick: version,
      streamTick: version,
      cache: fleetCache.cache,
      stageWidth,
    })
    const limits: Record<string, number | undefined> = {}
    for (const node of model.fleet.nodes) limits[node.id] = model.fleetLimitOf(node)
    return {
      nodes: model.fleet.nodes,
      edges: model.fleet.edges,
      rootID: model.fleet.rootID,
      solo: model.fleet.solo,
      layout: model.fleetLayout,
      summary: model.fleetSummary,
      timeline: model.fleetTimeline,
      activeOf: toRecord(
        new Map([...model.fleetActiveOf.entries()].map(([id, value]) => [id, value as any])),
      ),
      categories: model.fleetCategories,
      inspected: model.fleetInspected ?? null,
      inspectedDetail: model.fleetInspectedDetail ?? null,
      incoming: toRecord(model.fleetIncoming),
      delegations: toRecord(model.fleetDelegations),
      heads: toRecord(model.fleetHeads),
      limits,
      chain: model.fleetChain === undefined ? undefined : [...model.fleetChain],
      lit: model.fleetLit === undefined ? undefined : [...model.fleetLit],
      hues: toRecord(model.fleetHues),
      running: model.fleetRunning,
    }
  }

  async function commandDetail(input: any): Promise<any> {
    const sessionID = String(input.sessionID ?? "")
    const directory = String(input.directory ?? "")
    const version = Number(input.version ?? 0)
    const rowID = String(input.rowID ?? "")
    let cached = baseCache.get(sessionID)
    if (cached === undefined || cached.version !== version) {
      await report({ sessionID, directory, version })
      cached = baseCache.get(sessionID)
    }
    if (cached === undefined) return { row: null }
    const row = cached.base.allCommands.find((entry) => entry.id === rowID)
    return { row: row ?? null }
  }

  return { report, browser, browserRow, brief, fleet, commandDetail }
}
