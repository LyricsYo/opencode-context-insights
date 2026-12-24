import { CATEGORY_ORDER, type Category } from "../shared/estimate.ts"
import {
  fleetTotals,
  layoutFleet,
  type FleetDelegation,
  type FleetDetail,
  type FleetForest,
  type FleetHead,
  type FleetLayout,
  type FleetNode,
  type FleetRow,
  type FleetTimeline,
  type FleetTotals,
} from "../shared/fleet.ts"
import { ensureFleetDetail, ensureFleetModel } from "./data.ts"
import { fleetHue } from "./fleetModel.ts"
import { MESSAGE_PAGE } from "./paging.ts"
import {
  NO_FLEET_DELEGATIONS,
  NO_FLEET_FOREST,
  NO_FLEET_HEADS,
  NO_FLEET_TIMELINE,
} from "./panelSupport.ts"
import type { FleetModelRequest, Runtime } from "./state.ts"
import { priceVersionOf } from "./state.ts"
import type { RenderCtx } from "./render.ts"

export interface FleetSummary extends FleetTotals {
  readonly cost: number
}

export interface FleetIncomingEntry {
  readonly parent: FleetNode
  readonly delegation: FleetDelegation
}

export interface FleetDerived {
  readonly forest: FleetForest
  readonly hues: ReadonlyMap<string, string>
  readonly byID: ReadonlyMap<string, FleetNode>
  readonly running: boolean
  readonly current?: FleetNode
  readonly inspected?: FleetNode
  readonly lit?: ReadonlySet<string>
  readonly chain?: ReadonlySet<string>
  readonly layout: FleetLayout
  readonly heads: ReadonlyMap<string, FleetHead>
  readonly inspectedDetail?: FleetDetail
  readonly delegations: ReadonlyMap<string, readonly FleetDelegation[]>
  readonly incoming: ReadonlyMap<string, FleetIncomingEntry>
  readonly timeline: FleetTimeline
  readonly activeOf: ReadonlyMap<string, number>
  readonly summary: FleetSummary
  readonly categories: readonly Category[]
  readonly limitOf: (node: FleetNode) => number | undefined
  readonly stageWidth: number
  readonly now: number
  readonly loading: boolean
  readonly failed: boolean
  readonly truncated: boolean
  readonly inspectedDetailStatus: "ready" | "pending" | "failed" | "idle"
  readonly inspectedDetailKey?: string
  readonly inspectedServerId?: string
  readonly inspectedDirectory?: string
}

export interface FleetInspectorUiState {
  nodeId?: string
  promptExpanded: boolean
  openRows: Set<string>
  messageLimit: number
  delegationLimit: number
}

export interface FleetDragState {
  readonly x: number
  readonly y: number
  readonly left: number
  readonly top: number
  readonly panX: number
  moved: boolean
  readonly rowId?: string
}

export interface FleetScrollDragState {
  readonly key: string
  readonly offset: number
}

export interface FleetSessionCache {
  huesForest?: FleetForest
  hues?: ReadonlyMap<string, string>
  byIDForest?: FleetForest
  byID?: ReadonlyMap<string, FleetNode>
  layoutLast?: { readonly forest: FleetForest; readonly width: number; readonly layout: FleetLayout }
  setsLast?: { readonly forest: FleetForest; readonly id?: string; readonly lit?: ReadonlySet<string>; readonly chain?: ReadonlySet<string> }
  headsLast?: { readonly record: Readonly<Record<string, FleetHead>>; readonly map: ReadonlyMap<string, FleetHead> }
  delegationsLast?: {
    readonly record: Readonly<Record<string, readonly FleetDelegation[]>>
    readonly map: ReadonlyMap<string, readonly FleetDelegation[]>
  }
  incomingLast?: {
    readonly delegations: ReadonlyMap<string, readonly FleetDelegation[]>
    readonly byID: ReadonlyMap<string, FleetNode>
    readonly map: ReadonlyMap<string, FleetIncomingEntry>
  }
  activeOfLast?: { readonly timeline: FleetTimeline; readonly map: ReadonlyMap<string, number> }
  summaryLast?: { readonly forest: FleetForest; readonly heads: ReadonlyMap<string, FleetHead>; readonly value: FleetSummary }
  categoriesLast?: { readonly heads: ReadonlyMap<string, FleetHead>; readonly value: readonly Category[] }
  inspector: FleetInspectorUiState
  drag?: FleetDragState
  scrollDrag?: FleetScrollDragState
  treePress?: { readonly id: string; readonly x: number; readonly y: number }
  lastFocus?: string
  timelineFitKey?: string
  treeLeft?: number
  treeTop?: number
  idleNow?: number
}

const NO_HEADS_RECORD: Readonly<Record<string, FleetHead>> = {}
const NO_DELEGATIONS_RECORD: Readonly<Record<string, readonly FleetDelegation[]>> = {}

function createFleetSessionCache(): FleetSessionCache {
  return {
    inspector: {
      promptExpanded: false,
      openRows: new Set<string>(),
      messageLimit: MESSAGE_PAGE,
      delegationLimit: MESSAGE_PAGE,
    },
  }
}

const runtimeCaches = new WeakMap<object, Map<string, FleetSessionCache>>()

/** Per-runtime, per-session cache shared by the model and the fleet view handlers. */
export function fleetCacheOf(runtime: object, sessionId: string): FleetSessionCache {
  let map = runtimeCaches.get(runtime)
  if (map === undefined) {
    map = new Map<string, FleetSessionCache>()
    runtimeCaches.set(runtime, map)
  }
  let cache = map.get(sessionId)
  if (cache === undefined) {
    cache = createFleetSessionCache()
    map.set(sessionId, cache)
    // shortcut: keep the last 32 sessions; older entries start from scratch.
    if (map.size > 32) map.delete(map.keys().next().value as string)
  } else if (map.size > 1) {
    map.delete(sessionId)
    map.set(sessionId, cache)
  }
  return cache
}

const objectIDs = new WeakMap<object, number>()
let nextObjectID = 0

/** Stable identity token for a derived object, used inside view.Memo versions. */
export function fleetIdOf(value: unknown): string {
  if (value === null || value === undefined) return "0"
  if (typeof value !== "object" && typeof value !== "function") return String(value)
  const object = value as object
  let id = objectIDs.get(object)
  if (id === undefined) {
    nextObjectID += 1
    id = nextObjectID
    objectIDs.set(object, id)
  }
  return String(id)
}

export function fleetStageWidthOf(width: number | undefined): number {
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return 420
  // Panel horizontal padding (28) plus Card padding and border (26) leave this much stage width.
  return Math.max(260, width - 54)
}

export function fleetSessionRunning(rt: Runtime, id: string, info: any): boolean {
  try {
    const host = rt.services?.Sessions?.Get?.(id)
    if (host !== undefined && host !== null) {
      if (typeof host.busy === "boolean") return host.busy
      if (typeof host.status === "string") return host.status === "busy"
    }
  } catch {
    // fall back to the session metadata below
  }
  if (info !== null && typeof info === "object") {
    if (typeof info.busy === "boolean") return info.busy
    if (info.status === "busy") return true
    const time = info.time
    if (time !== null && typeof time === "object") {
      if (typeof time.busy === "boolean") return time.busy
      if (typeof time.busy === "number") {
        if (typeof time.idle === "number") return time.busy > time.idle
        return true
      }
    }
  }
  return false
}

interface SessionEntry {
  readonly id: string
  readonly info: any
  readonly ds: { revision: number; directory: string; serverId: string; headersLoaded?: boolean; headers?: unknown[]; headerKey?: string }
}

function normalizeSessionInfo(raw: any, ds: { id: string; directory: string }): any {
  const needsId = raw.id !== ds.id
  const needsParent = raw.parentID === undefined && typeof raw.parentId === "string"
  const needsTime = raw.time === null || typeof raw.time !== "object"
  const needsTokens =
    raw.tokens === null || typeof raw.tokens !== "object" || raw.tokens.cache === null || typeof raw.tokens.cache !== "object"
  const needsLocation =
    raw.location === null ||
    typeof raw.location !== "object" ||
    typeof raw.location.directory !== "string"
  const needsModel =
    raw.model === undefined && (raw.providerId !== undefined || raw.modelId !== undefined)
  if (!needsId && !needsParent && !needsTime && !needsTokens && !needsLocation && !needsModel) {
    return raw
  }
  const time = needsTime
    ? {
        created: typeof raw.created === "number" ? raw.created : 0,
        updated: typeof raw.updated === "number" ? raw.updated : 0,
      }
    : raw.time
  const usage = raw.usage
  const tokens = needsTokens
    ? {
        input: raw.tokens?.input ?? usage?.input ?? 0,
        output: raw.tokens?.output ?? usage?.output ?? 0,
        reasoning: raw.tokens?.reasoning ?? usage?.reasoning ?? 0,
        cache: {
          read: raw.tokens?.cache?.read ?? usage?.cacheRead ?? 0,
          write: raw.tokens?.cache?.write ?? usage?.cacheWrite ?? 0,
        },
      }
    : raw.tokens
  const fixedTokens =
    tokens.cache === null || typeof tokens.cache !== "object"
      ? { ...tokens, cache: { read: 0, write: 0 } }
      : tokens
  const location = needsLocation ? { ...(raw.location ?? {}), directory: ds.directory } : raw.location
  const model = needsModel ? { providerID: raw.providerId, id: raw.modelId } : raw.model
  return {
    ...raw,
    id: ds.id,
    ...(needsParent ? { parentID: raw.parentId } : {}),
    time,
    tokens: fixedTokens,
    location,
    ...(model !== undefined ? { model } : {}),
  }
}

/** Datasets that belong to the current session's family: its ancestors and every descendant. */
function familyEntries(state: RenderCtx["env"]["state"], currentId: string): SessionEntry[] {
  const all = new Map<string, SessionEntry>()
  for (const ds of state.datasets.values()) {
    const raw = ds.info
    if (raw === null || typeof raw !== "object") continue
    const info = normalizeSessionInfo(raw, ds)
    all.set(ds.id, { id: ds.id, info, ds })
  }
  const current = all.get(currentId)
  if (current === undefined) return []

  for (const [parent, ids] of state.childrenByParent) {
    if (!all.has(parent)) continue
    for (const id of ids) {
      const entry = all.get(id)
      if (entry === undefined) continue
      if (entry.info.parentID === undefined && entry.info.parentId === undefined) {
        const info = { ...entry.info, parentID: parent }
        all.set(id, { id, ds: entry.ds, info })
      }
    }
  }

  const included = new Set<string>([currentId])
  let rootId = currentId
  const seen = new Set<string>([rootId])
  for (;;) {
    const entry = all.get(rootId)
    const parent = entry?.info?.parentID ?? entry?.info?.parentId
    if (typeof parent !== "string" || seen.has(parent) || !all.has(parent)) break
    seen.add(parent)
    included.add(parent)
    rootId = parent
  }

  const childrenOf = new Map<string, string[]>()
  const addChild = (parent: string, child: string): void => {
    const list = childrenOf.get(parent)
    if (list === undefined) childrenOf.set(parent, [child])
    else if (!list.includes(child)) list.push(child)
  }
  for (const entry of all.values()) {
    const parent = entry.info?.parentID ?? entry.info?.parentId
    if (typeof parent === "string" && all.has(parent)) addChild(parent, entry.id)
  }
  for (const [parent, ids] of state.childrenByParent) {
    if (!all.has(parent)) continue
    for (const id of ids) if (all.has(id)) addChild(parent, id)
  }
  const queue = [rootId]
  const visited = new Set(queue)
  while (queue.length > 0) {
    const id = queue.shift() as string
    for (const child of childrenOf.get(id) ?? []) {
      if (visited.has(child)) continue
      visited.add(child)
      included.add(child)
      queue.push(child)
    }
  }
  const entries: SessionEntry[] = []
  for (const id of included) {
    const entry = all.get(id)
    if (entry !== undefined) entries.push(entry)
  }
  entries.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
  return entries
}

function fleetSessionsSignature(entries: readonly SessionEntry[], running: ReadonlyMap<string, boolean>): string {
  const parts: string[] = []
  for (const entry of entries) {
    const info = entry.info
    const time = info.time ?? {}
    const tokens = info.tokens ?? {}
    const cache = tokens.cache ?? {}
    const model = info.model
    parts.push(
      [
        entry.id,
        info.parentID ?? info.parentId ?? "",
        info.title ?? "",
        info.agent ?? "",
        model?.providerID ?? "",
        model?.id ?? "",
        info.location?.directory ?? "",
        time.created ?? 0,
        time.updated ?? 0,
        time.busy ?? 0,
        time.idle ?? 0,
        time.archived ?? 0,
        info.outcome ?? "",
        info.cost ?? 0,
        tokens.input ?? 0,
        tokens.output ?? 0,
        tokens.reasoning ?? 0,
        cache.read ?? 0,
        cache.write ?? 0,
        running.get(entry.id) === true ? 1 : 0,
      ].join(","),
    )
  }
  return parts.join(";")
}

/** Start or stop the 15s fleet clock; the single timer lives on AppState so dispose clears it. */
export function syncFleetNowTimer(rt: Runtime, running: boolean): void {
  const state = rt.state
  if (running) {
    if (state.fleetNowTimer === undefined && !state.revoked) {
      state.fleetNow = Date.now()
      state.fleetNowTimer = setInterval(() => {
        if (state.revoked) return
        if (rt.activeUi !== undefined && rt.activeUi.view !== "fleet") {
          clearInterval(state.fleetNowTimer)
          state.fleetNowTimer = undefined
          return
        }
        state.fleetNow = Date.now()
        if (typeof rt.bump === "function") rt.bump("fleet")
        else if (typeof rt.fire === "function") rt.fire()
      }, 15_000)
      // Keep a Node-hosted timer from holding test processes open; Rune timers are numbers.
      if (
        state.fleetNowTimer !== null &&
        typeof state.fleetNowTimer === "object" &&
        typeof state.fleetNowTimer.unref === "function"
      ) {
        state.fleetNowTimer.unref()
      }
    }
  } else if (state.fleetNowTimer !== undefined) {
    clearInterval(state.fleetNowTimer)
    state.fleetNowTimer = undefined
  }
}

function fleetHeadersSig(ds: { headers?: any[] } | undefined): string {
  const list = ds?.headers ?? []
  const tail = list[list.length - 1]
  return `${list.length}:${tail?.at ?? 0}:${tail?.systemHash ?? ""}:${tail?.toolsHash ?? ""}`
}

export function fleetModelLimitOf(rt: Runtime, node: FleetNode): number | undefined {
  if (node.provider === undefined || node.model === undefined) return undefined
  try {
    const info = rt.services?.Models?.Get?.(node.provider, node.model)
    const limit = info?.contextLimit
    return typeof limit === "number" ? limit : undefined
  } catch {
    return undefined
  }
}

/** Compact fleet model: the host builds forest/heads/delegations/timeline from stored transcripts. */
export function deriveFleet(r: RenderCtx): FleetDerived {
  const env = r.env
  const state = env.state
  const cache = fleetCacheOf(env, r.sessionId)
  const idleNow = cache.idleNow ?? (cache.idleNow = Date.now())
  const initialNow = state.fleetNow !== 0 ? state.fleetNow : idleNow

  const entries = familyEntries(state, r.sessionId)
  const runningByID = new Map<string, boolean>()
  for (const entry of entries) runningByID.set(entry.id, fleetSessionRunning(env, entry.id, entry.info))
  const sessionsSignature = fleetSessionsSignature(entries, runningByID)
  const runningNow = entries.some((entry) => runningByID.get(entry.id) === true)
  syncFleetNowTimer(env, runningNow)
  const now = state.fleetNow !== 0 ? state.fleetNow : initialNow

  const transcriptsSignature = entries
    .map((entry) => {
      const ds = entry.ds
      return `${entry.id}:${ds.revision}:${ds.directory}:${fleetHeadersSig(ds)}`
    })
    .join(",")
  const requestKey = [
    r.sessionId,
    r.serverId,
    r.directory,
    String(now),
    sessionsSignature,
    transcriptsSignature,
    String(priceVersionOf(state, r.directory)),
  ].join("||")
  const modelPrefix = `${r.sessionId}||`
  const sameSessionModel = state.fleetModel !== undefined && (state.fleetModelKey?.startsWith(modelPrefix) ?? false)
    ? state.fleetModel
    : undefined
  if (state.fleet.loadingFamily !== true && state.fleetModelKey !== requestKey) {
    const request: FleetModelRequest = {
      key: requestKey,
      serverId: r.serverId,
      directory: r.directory,
      currentID: r.sessionId,
      now,
      sessions: entries.map((entry) => entry.info),
      running: entries.filter((entry) => runningByID.get(entry.id) === true).map((entry) => entry.id),
    }
    ensureFleetModel(env, request)
  }

  const response = sameSessionModel
  const forest = response?.forest ?? NO_FLEET_FOREST
  const headsRecord = response?.heads ?? NO_HEADS_RECORD
  const delegationsRecord = response?.delegations ?? NO_DELEGATIONS_RECORD
  const timeline = response?.timeline ?? NO_FLEET_TIMELINE

  let hues = cache.hues
  if (cache.huesForest !== forest || hues === undefined) {
    const map = new Map<string, string>()
    for (const node of forest.nodes) map.set(node.id, fleetHue(node))
    cache.huesForest = forest
    cache.hues = map
    hues = map
  }

  let byID = cache.byID
  if (cache.byIDForest !== forest || byID === undefined) {
    const map = new Map<string, FleetNode>()
    for (const node of forest.nodes) map.set(node.id, node)
    cache.byIDForest = forest
    cache.byID = map
    byID = map
  }

  const current = forest.nodes.find((node) => node.isCurrent) ?? forest.nodes[0]
  const pinned = r.ui.fleetPinned
  const hovered = r.ui.fleetHover
  const inspectId = pinned ?? hovered
  const inspected = (inspectId === undefined ? undefined : byID.get(inspectId)) ?? current

  const setKey = hovered ?? pinned
  let lit = cache.setsLast?.lit
  let chain = cache.setsLast?.chain
  if (cache.setsLast?.forest !== forest || cache.setsLast?.id !== setKey) {
    if (setKey === undefined) {
      lit = undefined
      chain = undefined
    } else {
      const direct = new Set<string>([setKey])
      for (const edge of forest.edges) {
        if (edge.from === setKey) direct.add(edge.to)
        if (edge.to === setKey) direct.add(edge.from)
      }
      const connected = new Set<string>([setKey])
      let changed = true
      while (changed) {
        changed = false
        for (const edge of forest.edges) {
          if (connected.has(edge.to) && !connected.has(edge.from)) {
            connected.add(edge.from)
            changed = true
          }
          if (connected.has(edge.from) && !connected.has(edge.to)) {
            connected.add(edge.to)
            changed = true
          }
        }
      }
      lit = direct
      chain = connected
    }
    cache.setsLast = { forest, id: setKey, lit, chain }
  }

  const stageWidth = fleetStageWidthOf(r.width)
  let layout = cache.layoutLast?.layout
  if (cache.layoutLast === undefined || cache.layoutLast.forest !== forest || cache.layoutLast.width !== stageWidth) {
    layout = layoutFleet(forest, stageWidth)
    cache.layoutLast = { forest, width: stageWidth, layout }
  }
  const resolvedLayout = layout as FleetLayout

  let heads = cache.headsLast?.map
  if (cache.headsLast?.record !== headsRecord || heads === undefined) {
    heads = Object.keys(headsRecord).length === 0 ? NO_FLEET_HEADS : new Map(Object.entries(headsRecord))
    cache.headsLast = { record: headsRecord, map: heads }
  }
  const resolvedHeads = heads as ReadonlyMap<string, FleetHead>

  let delegations = cache.delegationsLast?.map
  if (cache.delegationsLast?.record !== delegationsRecord || delegations === undefined) {
    delegations =
      Object.keys(delegationsRecord).length === 0
        ? NO_FLEET_DELEGATIONS
        : new Map(Object.entries(delegationsRecord).map(([id, rows]) => [id, rows]))
    cache.delegationsLast = { record: delegationsRecord, map: delegations }
  }
  const resolvedDelegations = delegations as ReadonlyMap<string, readonly FleetDelegation[]>

  let incoming: ReadonlyMap<string, FleetIncomingEntry>
  if (cache.incomingLast !== undefined && cache.incomingLast.delegations === resolvedDelegations && cache.incomingLast.byID === byID) {
    incoming = cache.incomingLast.map
  } else {
    const map = new Map<string, FleetIncomingEntry>()
    for (const [parentID, rows] of resolvedDelegations) {
      const parent = byID.get(parentID)
      if (parent === undefined) continue
      for (const row of rows) {
        if (row.childID === undefined) continue
        const existing = map.get(row.childID)
        if (existing === undefined || row.at < existing.delegation.at) {
          map.set(row.childID, { parent, delegation: row })
        }
      }
    }
    cache.incomingLast = { delegations: resolvedDelegations, byID, map }
    incoming = map
  }

  let activeOf: ReadonlyMap<string, number>
  if (cache.activeOfLast !== undefined && cache.activeOfLast.timeline === timeline) {
    activeOf = cache.activeOfLast.map
  } else {
    const map = new Map<string, number>()
    for (const row of timeline.rows) {
      let sum = 0
      for (const span of row.spans) sum += span.end - span.start
      map.set(row.node.id, sum)
    }
    cache.activeOfLast = { timeline, map }
    activeOf = map
  }

  let summary: FleetSummary
  if (cache.summaryLast !== undefined && cache.summaryLast.forest === forest && cache.summaryLast.heads === resolvedHeads) {
    summary = cache.summaryLast.value
  } else {
    const totals = fleetTotals(forest.nodes)
    let cost = 0
    for (const node of forest.nodes) cost += resolvedHeads.get(node.id)?.cost ?? node.cost
    summary = { ...totals, cost }
    cache.summaryLast = { forest, heads: resolvedHeads, value: summary }
  }

  let categories: readonly Category[]
  if (cache.categoriesLast !== undefined && cache.categoriesLast.heads === resolvedHeads) {
    categories = cache.categoriesLast.value
  } else {
    const present = new Set<Category>()
    for (const head of resolvedHeads.values()) {
      const composition = head.composition
      if (composition === undefined) continue
      for (const category of CATEGORY_ORDER) if (composition.byCategory[category] > 0) present.add(category)
    }
    categories = CATEGORY_ORDER.filter((category) => present.has(category))
    cache.categoriesLast = { heads: resolvedHeads, value: categories }
  }

  let inspectedDetail: FleetDetail | undefined
  let inspectedDetailStatus: "ready" | "pending" | "failed" | "idle" = "idle"
  let inspectedDetailKey: string | undefined
  let inspectedServerId: string | undefined
  let inspectedDirectory: string | undefined
  if (inspected !== undefined && response !== undefined) {
    const ds = state.datasets.get(inspected.id)
    const detailDirectory = ds?.directory ?? r.directory
    const detailServerId = ds?.serverId ?? r.serverId
    const detailKey = [
      inspected.id,
      ds?.revision ?? 0,
      detailDirectory,
      fleetHeadersSig(ds),
      priceVersionOf(state, detailDirectory),
    ].join("|")
    inspectedDetailKey = detailKey
    inspectedServerId = detailServerId
    inspectedDirectory = detailDirectory
    inspectedDetail = ensureFleetDetail(env, inspected.id, detailKey, detailServerId, detailDirectory)
    inspectedDetailStatus = inspectedDetail !== undefined
      ? "ready"
      : state.fleetDetailFailed.has(detailKey)
        ? "failed"
        : state.fleetDetailPending.has(detailKey)
          ? "pending"
          : "idle"
  }

  const limitOf = (node: FleetNode): number | undefined => fleetModelLimitOf(env, node)
  const loading =
    state.fleet.loadingFamily === true || (sameSessionModel === undefined && state.fleetModelPending === true)
  const failed = state.fleetModelFailedKey === requestKey

  return {
    forest,
    hues,
    byID,
    running: forest.nodes.some((node) => node.running),
    current,
    inspected,
    lit,
    chain,
    layout: resolvedLayout,
    heads: resolvedHeads,
    inspectedDetail,
    delegations: resolvedDelegations,
    incoming,
    timeline,
    activeOf,
    summary,
    categories,
    limitOf,
    stageWidth,
    now,
    loading,
    failed,
    truncated: state.fleet.truncated === true,
    inspectedDetailStatus,
    inspectedDetailKey,
    ...(inspectedServerId === undefined ? {} : { inspectedServerId }),
    ...(inspectedDirectory === undefined ? {} : { inspectedDirectory }),
  }
}

export type { FleetRow }
