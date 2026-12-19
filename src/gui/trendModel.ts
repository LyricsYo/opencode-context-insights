import { CATEGORY_ORDER, type Category } from "../shared/estimate.ts"
import {
  buildMilestones,
  categoryDeltas,
  fmt,
  mergeMilestoneGroups,
  MILESTONE_PRIORITY,
  span,
  type EventRow,
  type MilestoneGroup,
  type MilestoneKind,
  type StepRow,
  type TokenStepRow,
  type TokenTurnRow,
} from "../shared/report.ts"
import type { RibbonMarker } from "./ribbonLayout.ts"
import { stackedRibbon, type PanelView } from "./panelSupport.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT, TREND_PAD, TREND_PITCH } from "./styleMetrics.ts"

export type TrendRow = TokenStepRow | TokenTurnRow

export interface TrendBaseParams {
  readonly view: PanelView
  readonly granularity: "step" | "turn"
  readonly browserFlat: boolean
  readonly browserOpen?: Category
  readonly tokenSteps: readonly TokenStepRow[]
  readonly tokenTurns: readonly TokenTurnRow[]
  readonly turnStepCounts: ReadonlyMap<number, number>
  readonly steps: readonly StepRow[]
  readonly events: readonly EventRow[]
}

export interface TrendGroup {
  readonly turn: number
  readonly from: number
  readonly count: number
  readonly id: string
}

export interface TrendBase {
  readonly focus?: Category
  readonly rows: TrendRow[]
  readonly deltas: Record<Category, number>[]
  readonly index: Map<string, number>
  readonly turnRows: Map<number, TokenTurnRow>
  readonly stepByID: Map<string, StepRow>
  readonly missingCount: number
  readonly categories: Category[]
  readonly deltaCategories: Category[]
  readonly milestones: ReadonlyMap<string, MilestoneGroup>
  readonly milestoneKinds: MilestoneKind[]
  readonly ribbonMilestones: RibbonMarker[]
  readonly groups: TrendGroup[]
  readonly width: number
}

export function trendFocusOf(browserFlat: boolean, browserOpen: Category | undefined): Category | undefined {
  return browserFlat ? undefined : browserOpen
}

/** Scale the estimated split to the provider-reported prompt so bars, axis and input agree. */
function calibrateTrendRow(row: TrendRow): TrendRow {
  const estimate = CATEGORY_ORDER.reduce((sum, category) => sum + row.byCategory[category], 0)
  if (row.prompt <= 0 || estimate <= 0 || estimate === row.prompt) return row
  const scale = row.prompt / estimate
  const byCategory = {} as Record<Category, number>
  let assigned = 0
  let largest: Category = CATEGORY_ORDER[0]
  for (const category of CATEGORY_ORDER) {
    const value = Math.max(0, Math.round(row.byCategory[category] * scale))
    byCategory[category] = value
    assigned += value
    if (row.byCategory[category] > row.byCategory[largest]) largest = category
  }
  const residual = row.prompt - assigned
  if (residual !== 0) byCategory[largest] = Math.max(0, byCategory[largest] + residual)
  return { ...row, total: row.prompt, byCategory }
}

export function buildTrendBase(params: TrendBaseParams): TrendBase {
  const { view, granularity, browserFlat, browserOpen, tokenSteps, tokenTurns, steps, events } = params
  const focus = trendFocusOf(browserFlat, browserOpen)
  let rows: TrendRow[] = []
  if (view === "browser") {
    const raw: readonly TrendRow[] = granularity === "turn" ? tokenTurns : tokenSteps
    const source = raw.map(calibrateTrendRow)
    if (focus === undefined) {
      rows = source.slice()
    } else {
      rows = source.map((row) => {
        const value = row.byCategory[focus] ?? 0
        return {
          ...row,
          total: value,
          byCategory: Object.fromEntries(
            CATEGORY_ORDER.map((category) => [category, category === focus ? value : 0]),
          ) as Record<Category, number>,
        }
      })
    }
  }
  const deltas = categoryDeltas(rows)
  const index = new Map<string, number>()
  rows.forEach((row, slot) => index.set(row.id, slot))
  const turnRows = new Map<number, TokenTurnRow>()
  for (const row of rows) turnRows.set(row.turn, row as TokenTurnRow)
  const stepByID = new Map<string, StepRow>()
  for (const step of steps) stepByID.set(step.id, step)
  let missingCount = 0
  for (const row of rows) if (row.headerMissing) missingCount += 1
  const categories = CATEGORY_ORDER.filter((category) => rows.some((row) => row.byCategory[category] > 0))
  const deltaCategories = CATEGORY_ORDER.filter((category) => deltas.some((delta) => delta[category] !== 0))
  const milestones = buildMilestones(
    granularity === "turn" ? tokenTurns : tokenSteps,
    events,
    granularity,
  )
  const kinds = new Set<MilestoneKind>()
  for (const group of milestones.values()) {
    for (const flag of group.flags) kinds.add(flag.kind)
  }
  const milestoneKinds = [...kinds].sort((left, right) => MILESTONE_PRIORITY[left] - MILESTONE_PRIORITY[right])
  const ribbonMilestones = buildRibbonMilestones(rows, milestones)
  const groups = trendGroupsOf(rows)
  const width = Math.max(1, rows.length * TREND_PITCH - TREND_GAP)
  return {
    focus,
    rows,
    deltas,
    index,
    turnRows,
    stepByID,
    missingCount,
    categories,
    deltaCategories,
    milestones,
    milestoneKinds,
    ribbonMilestones,
    groups,
    width,
  }
}

function buildRibbonMilestones(
  rows: readonly TrendRow[],
  groups: ReadonlyMap<string, MilestoneGroup>,
): RibbonMarker[] {
  if (rows.length === 0) return []
  const xOf = (index: number) => (rows.length <= 1 ? 50 : (index / (rows.length - 1)) * 100)
  const flagged: Array<{ index: number; rowID: string; group: MilestoneGroup }> = []
  rows.forEach((row, index) => {
    const group = groups.get(row.id)
    if (group !== undefined) flagged.push({ index, rowID: row.id, group })
  })
  // A short session keeps one marker per event, exactly over its step.
  if (flagged.length <= 10) {
    return flagged
      .map((item) => ({
        index: item.index,
        to: item.index,
        rowID: item.rowID,
        x: xOf(item.index),
        group: item.group,
      }))
      .sort((left, right) => left.x - right.x)
  }
  // Dense sessions bucket by progress; the client then packs these raw markers to the measured width.
  const BUCKETS = Math.min(16, Math.max(10, Math.ceil(flagged.length / 4)))
  const width = 100 / BUCKETS
  const buckets = new Map<number, typeof flagged>()
  const bounds = new Map<number, { from: number; to: number }>()
  for (const item of flagged) {
    const bucket = Math.min(BUCKETS - 1, Math.floor(xOf(item.index) / width))
    const group = buckets.get(bucket)
    if (group === undefined) buckets.set(bucket, [item])
    else group.push(item)
  }
  rows.forEach((_, index) => {
    const bucket = Math.min(BUCKETS - 1, Math.floor(xOf(index) / width))
    const bound = bounds.get(bucket)
    if (bound === undefined) bounds.set(bucket, { from: index, to: index })
    else bound.to = index
  })
  const list: RibbonMarker[] = []
  for (const [bucket, entries] of buckets) {
    const center = (bucket + 0.5) * width
    let merged = entries[0].group
    for (let index = 1; index < entries.length; index++) merged = mergeMilestoneGroups(merged, entries[index].group)
    const lead = merged.lead
    const pool = entries.filter((item) => item.group.flags.some((flag) => flag.kind === lead))
    let best = pool[0]
    for (const item of pool) {
      if (Math.abs(xOf(item.index) - center) < Math.abs(xOf(best.index) - center)) best = item
    }
    const bound = bounds.get(bucket)!
    list.push({
      index: bound.from,
      to: bound.to,
      rowID: best.rowID,
      x: xOf(best.index),
      group: merged,
    })
  }
  return list.sort((left, right) => left.x - right.x)
}

export function trendGroupsOf(rows: readonly TrendRow[]): TrendGroup[] {
  const groups: TrendGroup[] = []
  rows.forEach((row, index) => {
    const last = groups[groups.length - 1]
    if (last !== undefined && last.turn === row.turn) {
      const next = { turn: last.turn, from: last.from, count: last.count + 1, id: row.id }
      groups[groups.length - 1] = next
    } else {
      groups.push({ turn: row.turn, from: index, count: 1, id: row.id })
    }
  })
  return groups
}

export interface TrendViewParams {
  readonly mode: "total" | "delta"
  readonly adaptive: boolean
  readonly window?: { from: number; to: number }
}

export interface TrendView {
  readonly windowed?: { rows: TrendRow[]; deltas: Record<Category, number>[] }
  readonly maxima: { maxTotal: number; maxUp: number; maxDown: number }
  readonly maxDuration: number
  readonly durationLabels: string[]
  readonly axisLabels: string[]
  readonly ribbonAxisLabels: string[]
  readonly ribbon: { polygons: Array<{ category: Category; points: string }>; max: number }
  readonly render: { from: number; to: number }
}

export function buildTrendView(base: TrendBase, params: TrendViewParams): TrendView {
  const { mode, adaptive, window } = params
  const windowed = adaptive && window !== undefined
    ? { rows: base.rows.slice(window.from, window.to + 1), deltas: base.deltas.slice(window.from, window.to + 1) }
    : undefined
  const rows = windowed?.rows ?? base.rows
  const deltas = windowed?.deltas ?? base.deltas
  let maxTotal = 1
  let maxUp = 1
  let maxDown = 1
  for (const row of rows) maxTotal = Math.max(maxTotal, row.total)
  for (const delta of deltas) {
    let up = 0
    let down = 0
    for (const category of CATEGORY_ORDER) {
      if (delta[category] > 0) up += delta[category]
      else down -= delta[category]
    }
    maxUp = Math.max(maxUp, up)
    maxDown = Math.max(maxDown, down)
  }
  const maxima = { maxTotal, maxUp, maxDown }
  let maxDuration = 1
  for (const row of rows) maxDuration = Math.max(maxDuration, row.duration ?? 0)
  const durationLabels = [
    span(maxDuration),
    span(Math.round((maxDuration * 3) / 4)),
    span(Math.round(maxDuration / 2)),
    span(Math.round(maxDuration / 4)),
    "0",
  ]
  const axisLabels =
    mode === "total"
      ? [
          fmt(maxima.maxTotal),
          fmt(Math.round((maxima.maxTotal * 3) / 4)),
          fmt(Math.round(maxima.maxTotal / 2)),
          fmt(Math.round(maxima.maxTotal / 4)),
          "0",
        ]
      : [
          `+${fmt(maxima.maxUp)}`,
          `+${fmt(Math.round(maxima.maxUp / 2))}`,
          "0",
          `-${fmt(Math.round(maxima.maxDown / 2))}`,
          `-${fmt(maxima.maxDown)}`,
        ]
  const ribbonMax = Math.max(1, mode === "delta" ? maxima.maxUp : maxima.maxTotal)
  const ribbonAxisLabels = [
    fmt(ribbonMax),
    fmt(Math.round((ribbonMax * 3) / 4)),
    fmt(Math.round(ribbonMax / 2)),
    fmt(Math.round(ribbonMax / 4)),
    "0",
  ]
  const deltaMode = mode === "delta"
  const ribbon = {
    polygons: stackedRibbon(base.rows.length, CATEGORY_ORDER, ribbonMax, (index, category) =>
      deltaMode
        ? Math.max(0, base.deltas[index][category as Category])
        : base.rows[index].byCategory[category as Category],
    ).map((polygon) => ({ category: polygon.key as Category, points: polygon.points })),
    max: ribbonMax,
  }
  const count = base.rows.length
  const render =
    count === 0
      ? { from: 0, to: -1 }
      : window === undefined
        ? { from: Math.max(0, count - 80), to: count - 1 }
        : { from: Math.max(0, window.from - TREND_PAD), to: Math.min(count - 1, window.to + TREND_PAD) }
  return {
    windowed,
    maxima,
    maxDuration,
    durationLabels,
    axisLabels,
    ribbonAxisLabels,
    ribbon,
    render,
  }
}

export function trendRowLabel(
  t: (key: string, params?: Record<string, any>) => string,
  row: TrendRow,
  turnStepCounts: ReadonlyMap<number, number>,
): string {
  return "steps" in row
    ? t("trend.turnLabel", { turn: String(row.turn), steps: String(row.steps) })
    : t("trend.stepLabel", {
        turn: String(row.turn),
        step: String(row.step),
        steps: String(turnStepCounts.get(row.turn) ?? row.step),
      })
}

export function trendSelectedOf(
  base: TrendBase,
  selectedID: string | undefined,
  selectedStep: StepRow | undefined,
  granularity: "step" | "turn",
): TrendRow | undefined {
  if (selectedID !== undefined) {
    const index = base.index.get(selectedID)
    if (index !== undefined) return base.rows[index]
  }
  if (granularity !== "turn") return undefined
  const turn = selectedStep?.turn
  return turn === undefined ? undefined : base.turnRows.get(turn)
}

export function trendActiveOf(
  base: TrendBase,
  selected: TrendRow | undefined,
  hoverID: string | undefined,
): TrendRow | undefined {
  if (base.rows.length === 0) return undefined
  if (hoverID !== undefined) {
    const index = base.index.get(hoverID)
    if (index !== undefined) return base.rows[index]
  }
  return selected ?? base.rows[base.rows.length - 1]
}

export function trendRibbonMarkerOf(index: number, count: number): number | undefined {
  return index < 0 ? undefined : count <= 1 ? 500 : (index / (count - 1)) * 1000
}

export function trendDurationLinesOf(
  rows: readonly TrendRow[],
  maxDuration: number,
  top = 0,
): string[] {
  return durationPolylinesInRange(rows, maxDuration, 0, rows.length - 1, 0, top)
}

/** Duration polyline runs clipped to a rendered bar window; each point is in local SVG coordinates. */
export function durationPolylinesInRange(
  rows: readonly TrendRow[],
  maxDuration: number,
  from: number,
  to: number,
  originFrom: number,
  top = 0,
): string[] {
  const count = rows.length
  if (count === 0) return []
  const start = Math.max(0, from - 1)
  const stop = Math.min(count - 1, to + 1)
  const max = Math.max(1, maxDuration)
  const lines: string[] = []
  let run: string[] = []
  const flush = () => {
    if (run.length >= 2) lines.push(run.join(" "))
    run = []
  }
  for (let index = start; index <= stop; index++) {
    const row = rows[index]
    if (row.duration === undefined) {
      flush()
      continue
    }
    const x = (index - originFrom) * TREND_PITCH + TREND_BAR / 2
    const y = top + TREND_HEIGHT - (row.duration / max) * TREND_HEIGHT
    run.push(`${x},${Math.round(y * 100) / 100}`)
  }
  flush()
  return lines
}

/** Filter a milestone group down to the kinds the legend allows. */
export function filterMilestoneGroup(
  group: MilestoneGroup | undefined,
  filter: ReadonlySet<MilestoneKind>,
): MilestoneGroup | undefined {
  if (group === undefined || filter.size === 0) return group
  const flags = group.flags.filter((flag) => filter.has(flag.kind))
  if (flags.length === 0) return undefined
  return { ...group, flags, lead: flags[0].kind, total: flags.reduce((sum, flag) => sum + flag.count, 0) }
}

export function filterMilestoneMap(
  map: ReadonlyMap<string, MilestoneGroup>,
  filter: ReadonlySet<MilestoneKind>,
): ReadonlyMap<string, MilestoneGroup> {
  if (filter.size === 0) return map
  const next = new Map<string, MilestoneGroup>()
  for (const [id, group] of map) {
    const filtered = filterMilestoneGroup(group, filter)
    if (filtered !== undefined) next.set(id, filtered)
  }
  return next
}

export function filterRibbonMilestones(
  markers: readonly RibbonMarker[],
  filter: ReadonlySet<MilestoneKind>,
): RibbonMarker[] {
  if (filter.size === 0) return markers.slice()
  const out: RibbonMarker[] = []
  for (const item of markers) {
    const group = filterMilestoneGroup(item.group, filter)
    if (group !== undefined) out.push({ ...item, group })
  }
  return out
}

export function flaggedRowIDsOf(
  rows: readonly TrendRow[],
  groups: ReadonlyMap<string, MilestoneGroup>,
): string[] {
  const ids: string[] = []
  for (const row of rows) if (groups.has(row.id)) ids.push(row.id)
  return ids
}


