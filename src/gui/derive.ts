import { CATEGORY_ORDER, type Category, type Snapshot } from "../shared/estimate.ts"
import { reportedCostOf, type CostChild, type CostStats, type PriceBook } from "../shared/cost.ts"
import type { HeaderDetail } from "../shared/header.ts"
import {
  buildChildren,
  compactionTrigger,
  EVENT_KINDS,
  sessionTokenStats,
  type ChildRow,
  type CompactionRow,
  type EventKind,
  type EventRow,
  type SessionIndex,
  type SessionTokenStats,
  type StepBrief,
  type StepComposition,
  type StepRow,
  type StepTimingRow,
  type TimingStats,
  type TokenStepRow,
  type TokenTurnRow,
  type TurnTimingRow,
} from "../shared/report.ts"
import type { AnalysisToolScan, SessionAnalysisPayload } from "../shared/analysis.ts"
import {
  NO_CHILDREN,
  NO_COMPACTIONS,
  NO_COST_STATS,
  NO_EVENTS,
  NO_FILE_COUNTS,
  NO_SESSION_INDEX,
  NO_STEP_TIMING,
  NO_TIMING_STATS,
  NO_TOKEN_SCAN,
  NO_TOKEN_TURNS,
  NO_TURN_COUNTS,
  type PanelView,
} from "./panelSupport.ts"
import type { Dataset, Runtime } from "./state.ts"

const NO_MESSAGE_IDS: readonly string[] = []
const NO_TURN_TIMING: readonly TurnTimingRow[] = []

export interface SessionBase {
  readonly key: string
  readonly info: any
  readonly index: SessionIndex
  readonly toolScan?: AnalysisToolScan
  readonly messageIds: readonly string[]
  readonly messageCount: number
  readonly steps: readonly StepRow[]
  readonly stepByID: Map<string, StepRow>
  readonly turnCount: number
  readonly latest?: StepRow
  readonly latestDone?: StepRow
  readonly events: readonly EventRow[]
  readonly tokenSteps: readonly TokenStepRow[]
  readonly tokenTurns: readonly TokenTurnRow[]
  readonly turnStepCounts: ReadonlyMap<number, number>
  readonly tools: SessionIndex["scan"]["tools"]
  readonly generated: SessionIndex["scan"]["generated"]
  readonly tokenView?: StepComposition
  readonly tokenStats?: SessionTokenStats
  readonly timing: TimingStats
  readonly timingSummary?: SessionAnalysisPayload["timingSummary"]
  readonly stepTiming: readonly StepTimingRow[]
  readonly turnTiming: readonly TurnTimingRow[]
  readonly compactions: readonly CompactionRow[]
  readonly children: readonly ChildRow[]
  /** Loaded descendant costs: total plus how many came from models.dev estimates vs reported costs. */
  readonly childrenCost?: { readonly total: number; readonly estimated: number; readonly reported: number }
  readonly sessionSpan: number
  readonly lastAgent?: string
  readonly topTools: SessionIndex["scan"]["tools"]
  readonly costStats: CostStats
  readonly toolCallCount: number
  readonly stepCount: number
  readonly eventCounts: SessionIndex["eventCounts"]
  readonly eventTotal: number
  readonly commandCount: number
  readonly fileCounts: { readonly read: number; readonly write: number; readonly search: number }
  readonly modelReplies: number
}

function selectedAnalysisOf(ds: Dataset, view: PanelView): SessionAnalysisPayload | undefined {
  return view === "fleet" ? ds.analysis : view === "overview" && ds.overview !== undefined ? ds.overview : ds.analysis
}

export function indexOf(_rt: Runtime, ds: Dataset, view: PanelView): SessionIndex {
  if (view === "fleet") return NO_SESSION_INDEX
  const analysis = selectedAnalysisOf(ds, view)
  if (analysis === undefined) return NO_SESSION_INDEX
  // Global revision bumps (usage updates, header/snapshot loads) do not change the analysis.
  const version =
    view === "overview" && ds.overview !== undefined ? (ds.overviewVersion ?? 0) : (ds.analysisVersion ?? 0)
  const source = view === "overview" && ds.overview !== undefined ? "o" : "a"
  const key = `${source}|${analysis.revision}|${analysis.priceVersion}|${version}`
  const cached = ds.cache.index as { key?: string; value?: SessionIndex } | undefined
  if (cached?.key === key && cached.value !== undefined) return cached.value
  const value: SessionIndex = {
    steps: analysis.steps as StepRow[],
    scan: {
      steps: analysis.tokenSteps as TokenStepRow[],
      generated: analysis.generated,
      tools: analysis.tools as SessionIndex["scan"]["tools"],
    },
    turnCount: analysis.turnCount,
    eventCounts: analysis.eventCounts,
    eventTotal: analysis.eventTotal,
  }
  ds.cache.index = { key, value }
  return value
}

function descendantsOf(rt: Runtime, ds: Dataset): Array<{ readonly id: string; readonly info: any }> {
  const childIDs = new Map<string, string[]>()
  const add = (parent: string, id: string): void => {
    const list = childIDs.get(parent)
    if (list === undefined) childIDs.set(parent, [id])
    else if (!list.includes(id)) list.push(id)
  }
  for (const [parent, ids] of rt.state.childrenByParent) for (const id of ids) add(parent, id)
  if (ds.children !== undefined) for (const id of ds.children) add(ds.id, id)
  for (const other of rt.state.datasets.values()) {
    const parent = other.info?.parentID ?? other.info?.parentId
    if (typeof parent === "string" && parent !== "") add(parent, other.id)
  }
  const out: Array<{ readonly id: string; readonly info: any }> = []
  const seen = new Set<string>([ds.id])
  const queue: string[] = [ds.id]
  for (let at = 0; at < queue.length; at++) {
    for (const id of childIDs.get(queue[at]) ?? []) {
      if (seen.has(id)) continue
      seen.add(id)
      queue.push(id)
      const info = rt.state.datasets.get(id)?.info
      if (info !== undefined) out.push({ id, info })
    }
  }
  return out
}

/** Compact loaded descendant summaries for the host's family cost estimates. */
export function costChildrenOf(rt: Runtime, ds: Dataset): CostChild[] {
  return descendantsOf(rt, ds).map(({ id, info }) => ({
    id,
    cost: info.cost,
    tokens: info.tokens,
    model: info.model,
  }))
}

export function childrenOf(rt: Runtime, ds: Dataset): ChildRow[] {
  const ids = rt.state.childrenByParent.get(ds.id) ?? ds.children ?? []
  const infos: any[] = []
  for (const id of ids) {
    const child = rt.state.datasets.get(id)
    if (child?.info !== undefined) infos.push(child.info)
  }
  const rows = buildChildren(infos, ds.id)
  const costs = ds.overview?.childCosts ?? ds.analysis?.childCosts
  if (costs === undefined) return rows
  const infoById = new Map(infos.map((info) => [info.id, info]))
  return rows.map((row) => {
    const cost = reportedCostOf(infoById.get(row.id)?.cost) ?? costs[row.id]?.cost
    return cost === undefined || cost === row.cost ? row : { ...row, cost }
  })
}

export function analysisKeyOf(analysis: SessionAnalysisPayload | undefined, version: number | undefined): string {
  return analysis === undefined
    ? "-"
    : `${analysis.revision}:${analysis.priceVersion}:${analysis.messageCount}:${version ?? 0}`
}

export function browserBaseKeyOf(
  analysis: SessionAnalysisPayload | undefined,
  version: number | undefined,
  directory: string,
): string {
  return ["browser", analysisKeyOf(analysis, version), directory].join("|")
}

export function sessionBaseOf(rt: Runtime, ds: Dataset, view: PanelView): SessionBase {
  const usingOverview = view === "overview" && ds.overview !== undefined
  const analysis = selectedAnalysisOf(ds, view)
  const sourceVersion = usingOverview ? ds.overviewVersion : ds.analysisVersion
  // Keep the last scan visible while a newer revision's scan loads; it is replaced in place.
  const toolScan = view === "browser" ? ds.toolScan : ds.toolScan !== undefined && ds.toolScan.revision === ds.revision ? ds.toolScan : undefined
  const analysisKey = `${usingOverview ? "o" : "a"}:${analysisKeyOf(analysis, sourceVersion)}`
  // Details models only depend on the analysis (plus workspace); unrelated live-event revisions
  // must not invalidate their caches and force a synchronous rebuild inside the draw slice.
  const key =
    view === "browser"
      ? browserBaseKeyOf(analysis, ds.analysisVersion, ds.directory)
      : [
          view,
          rt.state.rev.data,
          rt.state.rev.structure,
          rt.state.rev.settle,
          analysisKey,
          ds.directory,
          ds.childrenLoaded ? 1 : 0,
          ds.children?.length ?? 0,
        ].join("|")
  const cached = ds.cache.base as { key?: string; value?: SessionBase } | undefined
  if (cached?.key === key && cached.value !== undefined) {
    if (cached.value.toolScan === toolScan) return cached.value
    const value = { ...cached.value, toolScan }
    ds.cache.base = { key, value }
    return value
  }

  const index = indexOf(rt, ds, view)
  const steps = view === "fleet" ? NO_SESSION_INDEX.steps : index.steps
  const stepByID = new Map(steps.map((row) => [row.id, row]))
  const latest = steps[steps.length - 1]
  const latestDone =
    view === "fleet"
      ? undefined
      : analysis?.latestDoneId === undefined
        ? analysis?.latestStep
        : (stepByID.get(analysis.latestDoneId) ?? analysis.latestStep)
  const events = view === "browser" ? (analysis?.events ?? NO_EVENTS) : NO_EVENTS
  const tokenSteps = view === "fleet" ? NO_TOKEN_SCAN.steps : (analysis?.tokenSteps ?? NO_TOKEN_SCAN.steps)
  const tools =
    view === "fleet"
      ? NO_TOKEN_SCAN.tools
      : (((analysis?.tools ?? NO_TOKEN_SCAN.tools) as unknown) as SessionIndex["scan"]["tools"])
  const generated = view === "fleet" ? NO_TOKEN_SCAN.generated : (analysis?.generated ?? NO_TOKEN_SCAN.generated)
  const tokenTurns = view === "browser" ? (analysis?.tokenTurns ?? NO_TOKEN_TURNS) : NO_TOKEN_TURNS
  const turnStepCounts = (() => {
    if (view !== "browser") return NO_TURN_COUNTS
    const counts = new Map<number, number>()
    for (const row of tokenSteps) counts.set(row.turn, (counts.get(row.turn) ?? 0) + 1)
    return counts
  })()
  const tokenView = view === "fleet" ? undefined : analysis?.tokenView
  const tokenStats = view === "overview" ? sessionTokenStats(tokenView, ds.info?.tokens, generated) : undefined
  const stepTiming = view === "browser" ? (analysis?.stepTiming ?? NO_STEP_TIMING) : NO_STEP_TIMING
  const turnTiming = view === "browser" ? (analysis?.turnTiming ?? NO_TURN_TIMING) : NO_TURN_TIMING
  const timing = view === "overview" ? (analysis?.timing ?? NO_TIMING_STATS) : NO_TIMING_STATS
  const timingSummary = view === "browser" ? analysis?.timingSummary : undefined
  const compactions = view === "browser" ? (analysis?.compactions ?? NO_COMPACTIONS) : NO_COMPACTIONS
  const children: readonly ChildRow[] = view === "overview" ? childrenOf(rt, ds) : NO_CHILDREN
  let childrenCost: SessionBase["childrenCost"]
  if (view === "overview") {
    const descendants = descendantsOf(rt, ds)
    if (descendants.length > 0) {
      const childCosts = analysis?.childCosts
      let total = 0
      let estimated = 0
      let reported = 0
      for (const { id, info } of descendants) {
        const reportedCost = reportedCostOf(info.cost)
        if (reportedCost !== undefined) {
          total += reportedCost
          reported += 1
          continue
        }
        const value = childCosts?.[id]
        if (value === undefined) continue
        total += value.cost
        if (value.estimated) estimated += 1
        else if (value.cost > 0) reported += 1
      }
      childrenCost = { total, estimated, reported }
    }
  }
  const sessionSpan = view === "fleet" ? 0 : (analysis?.sessionSpan ?? 0)
  const lastAgent = view === "fleet" ? undefined : analysis?.lastAgent
  const topTools =
    view === "fleet"
      ? NO_TOKEN_SCAN.tools
      : (((analysis?.topTools ?? NO_TOKEN_SCAN.tools) as unknown) as SessionIndex["scan"]["tools"])
  const costStats = view === "overview" ? (analysis?.costStats ?? NO_COST_STATS) : NO_COST_STATS

  const value: SessionBase = {
    key,
    info: ds.info,
    index,
    toolScan,
    messageIds: analysis?.messageIds ?? NO_MESSAGE_IDS,
    messageCount: analysis?.messageCount ?? 0,
    steps,
    stepByID,
    turnCount: index.turnCount,
    latest,
    latestDone,
    events,
    tokenSteps,
    tokenTurns,
    turnStepCounts,
    tools,
    generated,
    tokenView,
    tokenStats,
    timing,
    ...(timingSummary === undefined ? {} : { timingSummary }),
    stepTiming,
    turnTiming,
    compactions,
    children,
    ...(childrenCost === undefined ? {} : { childrenCost }),
    sessionSpan,
    lastAgent,
    topTools,
    costStats,
    toolCallCount: view === "overview" ? (analysis?.toolCallCount ?? 0) : 0,
    stepCount: analysis?.stepCount ?? steps.length,
    eventCounts: index.eventCounts,
    eventTotal: index.eventTotal,
    commandCount: analysis?.commandCount ?? 0,
    fileCounts: analysis?.fileCounts ?? NO_FILE_COUNTS,
    modelReplies: analysis?.modelReplies ?? 0,
  }
  ds.cache.base = { key, value }
  return value
}

export function currentContextOf(
  rt: Runtime,
  ds: Dataset,
  base: SessionBase,
): {
  used: number
  limit?: number
  outputLimit?: number
  free: number
  categories: Category[]
  tokens: (value: number) => number
  width: (tokens: number) => number
  trigger?: { auto?: boolean; at: number }
  triggerPct?: number
  running: boolean
  modelName?: string
  scale: number
  modelInfo?: any
} {
  const info = ds.info
  const modelInfo = info?.model !== undefined
    ? rt.services.Models.Get(info.model.providerID, info.model.id)
    : undefined
  const limit = modelInfo?.contextLimit as number | undefined
  const outputLimit = modelInfo?.outputLimit as number | undefined
  const used = base.latestDone?.prompt ?? 0
  const view = base.tokenView
  const total = view?.total ?? 0
  const scale = total > 0 && used > 0 ? used / total : 1
  const categories = CATEGORY_ORDER.filter((category) => (view?.byCategory[category] ?? 0) > 0)
  const free = Math.max(0, (limit ?? 0) - used)
  const tokens = (value: number) => Math.round(value * scale)
  const width = (value: number) => {
    const totalLimit = limit ?? Math.max(1, used)
    return Math.min(100, ((value * scale) / Math.max(1, totalLimit)) * 100)
  }
  const trigger = compactionTrigger(limit, ds.config)
  const triggerPct = trigger !== undefined && limit ? (trigger.at / limit) * 100 : undefined
  const last = base.latestDone
  const snap: Snapshot | undefined = ds.snapshot
  const running = snap !== undefined && last !== undefined && snap.at > last.at + (last.duration ?? 0)
  return {
    used,
    limit,
    outputLimit,
    free,
    categories,
    tokens,
    width,
    trigger,
    triggerPct,
    running,
    modelName: modelInfo?.modelName ?? info?.model?.id,
    scale,
    modelInfo,
  }
}

/** The header timestamp the active view would show; used to request the matching snapshot. */
export function headerTimeOf(ui: { view: PanelView; browserLive: boolean; selected?: string; trendPreview?: string }, steps: readonly StepRow[], latest: StepRow | undefined, latestDone: StepRow | undefined): number | undefined {
  const previewId = ui.trendPreview
  if (previewId !== undefined) {
    const row = steps.find((step) => step.id === previewId)
    if (row !== undefined) return row.at
  }
  if (ui.view === "overview") return latestDone?.at
  if (ui.view !== "browser") return undefined
  if (ui.browserLive) return latest?.at
  const selectedId = ui.selected ?? latest?.id
  const selected = selectedId !== undefined ? steps.find((step) => step.id === selectedId) : undefined
  return selected?.at
}

export { EVENT_KINDS }
export type { Category, EventKind, HeaderDetail, PriceBook, StepBrief }
