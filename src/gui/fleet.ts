import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import { CATEGORY_ORDER, type Category } from "../shared/estimate.ts"
import type { PriceBook } from "../shared/cost.ts"
import type { HeaderSummary } from "../shared/header.ts"
import { buildFleet, buildFleetTimeline, delegationsOf, fleetDetailOf, fleetHeadOf, fleetRowsOfMessage, fleetTotals, layoutFleet, type FleetDelegation, type FleetDetail, type FleetHead, type FleetNode, type FleetSpanCacheEntry, type FleetTimeline } from "../shared/fleet.ts"
import { NO_FLEET_DELEGATIONS, NO_FLEET_FOREST, NO_FLEET_HEADS, NO_FLEET_HUES, NO_FLEET_TIMELINE, fleetHeadCache, type PanelView } from "./panelSupport.ts"
import { fleetHue } from "./fleetModel.ts"

export interface FleetCache {
  headIds: WeakMap<FleetHead, number>
  headId: number
  headsLast?: ReadonlyMap<string, FleetHead>
  detailCache: Map<string, FleetDetail>
  delegationCache: Map<string, { key: string; rows: readonly FleetDelegation[] }>
  spanCache: Map<string, FleetSpanCacheEntry>
  timelineLast?: { signature: string; timeline: FleetTimeline }
}

export function createFleetCache(): FleetCache {
  return {
    headIds: new WeakMap<FleetHead, number>(),
    headId: 0,
    detailCache: new Map<string, FleetDetail>(),
    delegationCache: new Map<string, { key: string; rows: readonly FleetDelegation[] }>(),
    spanCache: new Map<string, FleetSpanCacheEntry>(),
  }
}

export interface FleetParams {
  readonly sessionId: string
  readonly view: PanelView
  readonly sessions: readonly SessionInfo[]
  readonly messages: ReadonlyMap<string, SessionMessageInfo[]>
  readonly statuses: ReadonlyMap<string, string>
  readonly headers?: HeaderSummary[]
  readonly fleetHeaders: ReadonlyMap<string, readonly HeaderSummary[]>
  readonly models?: readonly any[]
  readonly priceBook?: PriceBook
  readonly pinned?: string
  readonly hover?: string
  readonly now: number
  readonly structureTick: number
  readonly childStructureTick: number
  readonly streamTick: number
  readonly cache: FleetCache
  readonly stageWidth?: number
}

function timelineSignature(timeline: FleetTimeline): string {
  let signature = `${timeline.now}|${timeline.start}|${timeline.end}|${timeline.active}|${timeline.activeSum}|${timeline.peak}`
  for (const row of timeline.rows) {
    signature += `|${row.node.id}|${row.node.title}|${row.node.running ? 1 : 0}|${row.node.completed ? 1 : 0}|${row.node.outcome ?? ""}|${row.node.family}|${row.node.isCurrent ? 1 : 0}|${row.node.depth}|${row.node.createdAt}`
    for (const span of row.spans) signature += `,${span.start}:${span.end}`
  }
  for (const segment of timeline.segments) signature += `|s${segment.start}:${segment.end}:${segment.from}:${segment.to}:${segment.gap}`
  for (const tick of timeline.ticks) signature += `|t${tick.at}:${tick.position}`
  for (const bucket of timeline.buckets) signature += `|b${bucket}`
  for (const link of timeline.links) signature += `|l${link.parentID}:${link.childID}:${link.at}:${link.childStart}:${link.from}:${link.to}`
  return signature
}

export function buildFleetModel(params: FleetParams) {
  const { sessionId, view, sessions, messages, statuses, headers, fleetHeaders, models, priceBook, pinned, hover, now, structureTick, childStructureTick, cache } = params
  const listOf = (id: string) => messages.get(id) ?? []
  const runningOf = (id: string) => statuses.get(id) === "running"
  const fleetForest = view !== "fleet" && view !== "overview" ? NO_FLEET_FOREST : buildFleet(sessions, sessionId, runningOf)
  const fleet = view === "fleet" ? fleetForest : NO_FLEET_FOREST
  const fleetHues = (() => {
    if (view !== "overview" && view !== "fleet") return NO_FLEET_HUES
    const hues = new Map<string, string>()
    for (const node of fleetForest.nodes) hues.set(node.id, fleetHue(node))
    return hues
  })()
  const fleetByID = new Map(fleet.nodes.map((node) => [node.id, node]))
  const fleetRunning = fleet.nodes.some((node) => node.running)
  const fleetCurrent = fleet.nodes.find((node) => node.isCurrent) ?? fleet.nodes[0]
  const inspectedID = pinned ?? hover
  const fleetInspected = (inspectedID === undefined ? undefined : fleetByID.get(inspectedID)) ?? fleetCurrent
  const fleetLayout = layoutFleet(fleet, params.stageWidth ?? 420)
  const fleetLit = (() => {
    const id = hover ?? pinned
    if (id === undefined) return undefined
    const lit = new Set([id])
    for (const edge of fleet.edges) {
      if (edge.from === id) lit.add(edge.to)
      if (edge.to === id) lit.add(edge.from)
    }
    return lit
  })()
  const fleetLimitOf = (node: FleetNode): number | undefined => {
    if (!models || node.provider === undefined || node.model === undefined) return undefined
    return models.find((model) => model.providerID === node.provider && (model.id === node.model || model.modelID === node.model))
      ?.limit?.context
  }
  const headKeyOf = (node: FleetNode, versions: readonly HeaderSummary[] | undefined, book: PriceBook | undefined): string => {
    const list = listOf(node.id)
    const tail = list.at(-1)
    return [
      node.id,
      String(list.length),
      tail?.id ?? "",
      String(tail?.time?.created ?? 0),
      tail !== undefined && tail.type === "assistant" ? String(tail.time.completed ?? tail.time.streamed ?? 0) : "0",
      String(versions?.length ?? -1),
      book === undefined ? "0" : "1",
    ].join("|")
  }
  const fleetHeads = (() => {
    if (view !== "fleet") return NO_FLEET_HEADS
    const heads = new Map<string, FleetHead>()
    const book = priceBook
    for (const node of fleet.nodes) {
      const versions = node.id === sessionId ? (headers ?? fleetHeaders.get(node.id)) : fleetHeaders.get(node.id)
      const key = headKeyOf(node, versions, book)
      let head = fleetHeadCache.get(key)
      if (head === undefined) {
        head = fleetHeadOf(listOf(node.id), versions, book)
        fleetHeadCache.set(key, head)
        if (fleetHeadCache.size > 512) fleetHeadCache.delete(fleetHeadCache.keys().next().value as string)
      }
      heads.set(node.id, head)
    }
    const previous = cache.headsLast
    if (previous !== undefined && previous.size === heads.size) {
      let same = true
      for (const [id, head] of heads) {
        if (previous.get(id) !== head) {
          same = false
          break
        }
      }
      if (same) return previous
    }
    cache.headsLast = heads
    return heads
  })()
  const headVersion = (head: FleetHead): string => {
    const known = cache.headIds.get(head)
    if (known !== undefined) return String(known)
    cache.headId += 1
    cache.headIds.set(head, cache.headId)
    return String(cache.headId)
  }
  const fleetLiveRows = (detail: FleetDetail, tail: SessionMessageInfo | undefined): FleetDetail => {
    if (tail?.type !== "assistant" || tail.time.completed !== undefined) return detail
    const live = fleetRowsOfMessage(tail)
    const rows = [...detail.rows.filter((row) => row.messageID !== tail.id), ...live]
    if (
      rows.length === detail.rows.length &&
      rows.every((row, index) => {
        const previous = detail.rows[index]
        return previous !== undefined && previous.id === row.id && previous.text === row.text
      })
    ) {
      return detail
    }
    return { ...detail, rows }
  }
  const fleetInspectedDetail = (() => {
    if (view !== "fleet" || fleetInspected === undefined) return undefined
    const node = fleetInspected
    const head = fleetHeads.get(node.id) as FleetHead
    const versions = node.id === sessionId ? (headers ?? fleetHeaders.get(node.id)) : fleetHeaders.get(node.id)
    const list = listOf(node.id)
    const tail = list.at(-1)
    const key = [
      node.id,
      String(list.length),
      tail?.id ?? "",
      tail?.time?.created ?? 0,
      tail !== undefined && tail.type === "assistant" ? (tail.time.completed ?? tail.time.streamed ?? 0) : 0,
      headVersion(head),
      String(versions?.length ?? -1),
      priceBook === undefined ? "0" : "1",
    ].join("|")
    let detail = cache.detailCache.get(key)
    if (detail === undefined) {
      detail = fleetDetailOf(list, versions, priceBook, head)
      cache.detailCache.set(key, detail)
      if (cache.detailCache.size > 8) cache.detailCache.delete(cache.detailCache.keys().next().value as string)
    }
    return fleetLiveRows(detail, tail)
  })()
  const fleetDelegations = (() => {
    if (view !== "fleet") return NO_FLEET_DELEGATIONS
    const childrenOf = new Map<string, FleetNode[]>()
    for (const node of fleet.nodes) {
      if (node.parentID === undefined) continue
      const list = childrenOf.get(node.parentID)
      if (list === undefined) childrenOf.set(node.parentID, [node])
      else list.push(node)
    }
    const delegations = new Map<string, readonly FleetDelegation[]>()
    for (const [parentID, children] of childrenOf) {
      const childRows = children.map((child) => {
        const prompt = fleetHeads.get(child.id)?.prompt?.text
        return { id: child.id, title: child.title, createdAt: child.createdAt, ...(prompt !== undefined ? { prompt } : {}) }
      })
      const list = listOf(parentID)
      const tail = list.at(-1)
      const key = [
        parentID,
        String(list.length),
        tail?.id ?? "",
        String(tail?.time?.created ?? 0),
        tail !== undefined && tail.type === "assistant" ? String(tail.time.completed ?? tail.time.streamed ?? 0) : "0",
        JSON.stringify(childRows),
      ].join("|")
      let entry = cache.delegationCache.get(parentID)
      if (entry === undefined || entry.key !== key) {
        entry = { key, rows: delegationsOf(parentID, list, childRows) }
        cache.delegationCache.set(parentID, entry)
        if (cache.delegationCache.size > 64) cache.delegationCache.delete(cache.delegationCache.keys().next().value as string)
      }
      if (entry.rows.length > 0) delegations.set(parentID, entry.rows)
    }
    return delegations
  })()
  const fleetIncoming = (() => {
    const map = new Map<string, { parent: FleetNode; delegation: FleetDelegation }>()
    for (const [parentID, rows] of fleetDelegations) {
      const parent = fleetByID.get(parentID) as FleetNode
      for (const row of rows) {
        if (row.childID === undefined) continue
        const current = map.get(row.childID)
        if (current === undefined || row.at < current.delegation.at) map.set(row.childID, { parent, delegation: row })
      }
    }
    return map
  })()
  const fleetChain = (() => {
    const id = hover ?? pinned
    if (id === undefined) return undefined
    const lit = new Set([id])
    let changed = true
    while (changed) {
      changed = false
      for (const edge of fleet.edges) {
        if (lit.has(edge.to) && !lit.has(edge.from)) {
          lit.add(edge.from)
          changed = true
        }
        if (lit.has(edge.from) && !lit.has(edge.to)) {
          lit.add(edge.to)
          changed = true
        }
      }
    }
    return lit
  })()
  const fleetTimeline = (() => {
    if (view !== "fleet") return NO_FLEET_TIMELINE
    const spawnAt = new Map<string, number>()
    for (const [childID, incoming] of fleetIncoming) spawnAt.set(childID, incoming.delegation.at)
    const structure = `${structureTick}:${childStructureTick}`
    const timeline = buildFleetTimeline(fleet, listOf, spawnAt, now, cache.spanCache, structure)
    const signature = timelineSignature(timeline)
    if (cache.timelineLast !== undefined && cache.timelineLast.signature === signature) return cache.timelineLast.timeline
    cache.timelineLast = { signature, timeline }
    return timeline
  })()
  const fleetActiveOf = new Map<string, number>()
  for (const row of fleetTimeline.rows) {
    fleetActiveOf.set(
      row.node.id,
      row.spans.reduce((sum, span) => sum + (span.end - span.start), 0),
    )
  }
  const totals = fleetTotals(fleet.nodes)
  const summaryCost = fleet.nodes.reduce((sum, node) => sum + (fleetHeads.get(node.id)?.cost ?? node.cost), 0)
  const fleetSummary = { ...totals, cost: summaryCost }
  const present = new Set<Category>()
  for (const head of fleetHeads.values()) {
    const composition = head.composition
    if (composition === undefined) continue
    for (const category of CATEGORY_ORDER) if (composition.byCategory[category] > 0) present.add(category)
  }
  const fleetCategories = CATEGORY_ORDER.filter((category) => present.has(category))
  return {
    fleetForest,
    fleet,
    fleetByID,
    fleetCurrent,
    fleetInspected,
    fleetLayout,
    fleetLit,
    fleetLimitOf,
    fleetRunning,
    fleetHues,
    fleetHeads,
    fleetInspectedDetail,
    fleetDelegations,
    fleetIncoming,
    fleetChain,
    fleetTimeline,
    fleetActiveOf,
    fleetSummary,
    fleetCategories,
  }
}

export type FleetViewData = ReturnType<typeof buildFleetModel>
