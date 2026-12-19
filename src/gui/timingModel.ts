import {
  buildTurnTiming,
  span,
  type StepRow,
  type StepTimingRow,
  type TokenStepRow,
  type TokenTurnRow,
  type TurnTimingRow,
} from "../shared/report.ts"
import { NO_STEP_TIMING, stackedRibbon, TIMING_COLOR, type PanelView } from "./panelSupport.ts"
import { TREND_PAD } from "./styleMetrics.ts"

export type TimingRow = StepTimingRow | TurnTimingRow

export interface TimingSegment {
  readonly key: string
  readonly label: string
  readonly ms: number
  readonly color: string
}

export function timingTrendKey(row: TimingRow): string {
  return "id" in row ? row.id : `turn:${row.turn}`
}

export function timingTrendTotal(row: TimingRow): number {
  return (
    (row.ttft ?? 0) +
    (row.split ? row.reasoning + row.text + row.toolArgs + row.genLeftover : row.gen) +
    row.tool +
    row.question +
    row.overhead
  )
}

/** Chart scale: user wait is dropped so one long answer gap cannot flatten every bar. */
export function timingChartTotal(row: TimingRow): number {
  return Math.max(0, timingTrendTotal(row) - row.question)
}

export function timingSegmentsOf(
  t: (key: string, params?: Record<string, any>) => string,
  row: TimingRow,
  withWait = false,
): TimingSegment[] {
  const segments: TimingSegment[] = [
    { key: "ttft", label: t("timing.ttft"), ms: row.ttft ?? 0, color: TIMING_COLOR.ttft },
  ]
  if (row.split) {
    segments.push(
      { key: "reasoning", label: t("timing.reasoning"), ms: row.reasoning, color: TIMING_COLOR.reasoning },
      { key: "text", label: t("timing.text"), ms: row.text, color: TIMING_COLOR.text },
      { key: "toolArgs", label: t("timing.toolArgs"), ms: row.toolArgs, color: TIMING_COLOR.toolArg },
    )
  } else {
    segments.push({ key: "gen", label: t("timing.gen"), ms: row.gen, color: TIMING_COLOR.reasoning })
  }
  segments.push(
    { key: "tools", label: t("timing.tools"), ms: row.tool, color: TIMING_COLOR.tools },
    ...(withWait
      ? [{ key: "question", label: t("timing.question"), ms: row.question, color: TIMING_COLOR.question }]
      : []),
    {
      key: "other",
      label: t("timing.other"),
      ms: row.overhead + (row.split ? row.genLeftover : 0),
      color: TIMING_COLOR.other,
    },
  )
  return segments.filter((segment) => segment.ms > 0)
}

export function timingTrendLabel(
  t: (key: string, params?: Record<string, any>) => string,
  row: TimingRow,
): string {
  return "id" in row
    ? t("timing.stepLabel", { turn: String(row.turn), step: String(row.step) })
    : t("timing.turnLabel", { turn: String(row.turn), steps: String(row.steps) })
}

export interface TimingGroup {
  readonly turn: number
  readonly count: number
  readonly key: string
}

export interface TimingBaseParams {
  readonly view: PanelView
  readonly stepTiming: readonly StepTimingRow[]
  readonly granularity: "step" | "turn"
  readonly t: (key: string, params?: Record<string, any>) => string
}

export interface TimingBase {
  readonly stepTiming: StepTimingRow[]
  readonly turnTiming: TurnTimingRow[]
  readonly rows: TimingRow[]
  readonly keyIndex: Map<string, number>
  readonly ribbon: { polygons: Array<{ key: string; points: string; color: string }>; max: number }
  readonly ribbonAxis: string[]
  readonly groups: TimingGroup[]
  readonly wall: number
  readonly granularity: "step" | "turn"
}

function colorOfTimingKey(key: string): string {
  switch (key) {
    case "ttft":
      return TIMING_COLOR.ttft
    case "gen":
    case "reasoning":
      return TIMING_COLOR.reasoning
    case "text":
      return TIMING_COLOR.text
    case "toolArgs":
      return TIMING_COLOR.toolArg
    case "tools":
      return TIMING_COLOR.tools
    default:
      return TIMING_COLOR.other
  }
}

export function buildTimingBase(params: TimingBaseParams): TimingBase {
  const { view, granularity, t } = params
  const stepTiming = view === "browser" ? (params.stepTiming.length > 0 ? params.stepTiming.slice() : NO_STEP_TIMING) : NO_STEP_TIMING
  const turnTiming = buildTurnTiming(stepTiming)
  const rows = granularity === "turn" ? turnTiming : stepTiming
  const keyIndex = new Map<string, number>()
  rows.forEach((row, index) => keyIndex.set(timingTrendKey(row), index))

  let hasTtft = false
  let hasGen = false
  let hasReasoning = false
  let hasText = false
  let hasToolArgs = false
  let hasTools = false
  let hasOther = false
  let max = 1
  for (const row of rows) {
    if ((row.ttft ?? 0) > 0) hasTtft = true
    if (row.split) {
      if (row.reasoning > 0) hasReasoning = true
      if (row.text > 0) hasText = true
      if (row.toolArgs > 0) hasToolArgs = true
    } else if (row.gen > 0) hasGen = true
    if (row.tool > 0) hasTools = true
    if (row.overhead + (row.split ? row.genLeftover : 0) > 0) hasOther = true
    const total = timingChartTotal(row)
    if (total > max) max = total
  }
  const order = [
    ...(hasTtft ? ["ttft"] : []),
    ...(hasGen ? ["gen"] : []),
    ...(hasReasoning ? ["reasoning"] : []),
    ...(hasText ? ["text"] : []),
    ...(hasToolArgs ? ["toolArgs"] : []),
    ...(hasTools ? ["tools"] : []),
    ...(hasOther ? ["other"] : []),
  ]
  const sampled = new Map<number, Map<string, number>>()
  const valueAt = (index: number, key: string) => {
    let map = sampled.get(index)
    if (map === undefined) {
      map = new Map(timingSegmentsOf(t, rows[index]).map((segment) => [segment.key, segment.ms]))
      sampled.set(index, map)
    }
    return map.get(key) ?? 0
  }
  const polygons = stackedRibbon(rows.length, order, max, valueAt).map((polygon) => ({
    ...polygon,
    color: colorOfTimingKey(polygon.key),
  }))
  const ribbon = { polygons, max }
  const ribbonAxis = [
    span(max),
    span(Math.round((max * 3) / 4)),
    span(Math.round(max / 2)),
    span(Math.round(max / 4)),
    "0",
  ]
  const groups: TimingGroup[] = []
  for (const row of rows) {
    const last = groups[groups.length - 1]
    if (last !== undefined && last.turn === row.turn) {
      groups[groups.length - 1] = { turn: last.turn, count: last.count + 1, key: timingTrendKey(row) }
      continue
    }
    groups.push({ turn: row.turn, count: 1, key: timingTrendKey(row) })
  }
  let wall = 0
  for (const row of rows) wall += row.wall
  return {
    stepTiming,
    turnTiming,
    rows,
    keyIndex,
    ribbon,
    ribbonAxis,
    groups,
    wall,
    granularity,
  }
}

export function timingTrendMaxOf(
  base: TimingBase,
  params: { adaptive: boolean; window?: { from: number; to: number } },
): number {
  const { adaptive, window } = params
  const rows = adaptive && window !== undefined ? base.rows.slice(window.from, window.to + 1) : base.rows
  let max = 1
  for (const row of rows) max = Math.max(max, timingChartTotal(row))
  return max
}

export function timingRenderWindowOf(count: number, window?: { from: number; to: number }): { from: number; to: number } {
  if (count === 0) return { from: 0, to: -1 }
  if (window === undefined) return { from: Math.max(0, count - 80), to: count - 1 }
  return {
    from: Math.max(0, window.from - TREND_PAD),
    to: Math.min(count - 1, window.to + TREND_PAD),
  }
}

export function timingSelectedOf(base: TimingBase, selectedStep: StepRow | undefined): TimingRow | undefined {
  if (selectedStep === undefined) return undefined
  const key = base.granularity === "turn" ? `turn:${selectedStep.turn}` : selectedStep.id
  const index = base.keyIndex.get(key)
  return index === undefined ? undefined : base.rows[index]
}

export function timingTrendActiveOf(
  base: TimingBase,
  selected: TimingRow | undefined,
  hoverKey: string | undefined,
): TimingRow | undefined {
  if (hoverKey !== undefined) {
    const index = base.keyIndex.get(hoverKey)
    if (index !== undefined) return base.rows[index]
  }
  return selected ?? base.rows[base.rows.length - 1]
}

export function timingTrendActiveIndex(base: TimingBase, active: TimingRow | undefined): number {
  return active === undefined ? -1 : (base.keyIndex.get(timingTrendKey(active)) ?? -1)
}

export function timingGroupStepsOf(base: TimingBase, group: { turn: number; count: number }): number {
  if (base.granularity === "turn") {
    const index = base.keyIndex.get(`turn:${group.turn}`)
    const row = index === undefined ? undefined : base.rows[index]
    return row !== undefined && "steps" in row ? row.steps : group.count
  }
  return group.count
}

export function timingRibbonMarkerOf(index: number, count: number): number | undefined {
  return index < 0 ? undefined : count <= 1 ? 500 : (index / (count - 1)) * 1000
}

export interface ChartLinkMaps {
  readonly timingKeyByTurnStep: Map<string, string>
  readonly trendIDByTurn: Map<number, string>
}

export function buildChartLinkMaps(
  stepTiming: readonly StepTimingRow[],
  tokenTurns: readonly TokenTurnRow[],
): ChartLinkMaps {
  const timingKeyByTurnStep = new Map<string, string>()
  for (const row of stepTiming) timingKeyByTurnStep.set(`${row.turn}:${row.step}`, row.id)
  const trendIDByTurn = new Map<number, string>()
  for (const row of tokenTurns) trendIDByTurn.set(row.turn, row.id)
  return { timingKeyByTurnStep, trendIDByTurn }
}

export function timingKeyOfTrend(
  row: TokenStepRow | TokenTurnRow,
  timingGranularity: "step" | "turn",
  maps: ChartLinkMaps,
): string | undefined {
  if (timingGranularity === "turn") return `turn:${row.turn}`
  if ("step" in row) return maps.timingKeyByTurnStep.get(`${row.turn}:${row.step}`)
  return row.id
}

export function trendKeyOfTiming(
  row: TimingRow,
  granularity: "step" | "turn",
  maps: ChartLinkMaps,
): string | undefined {
  if (granularity === "turn") return maps.trendIDByTurn.get(row.turn)
  if ("id" in row) return row.id
  return maps.trendIDByTurn.get(row.turn)
}
