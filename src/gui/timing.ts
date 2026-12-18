import { span, type StepRow, type StepTimingRow, type TurnTimingRow } from "../shared/report.ts"
import { TIMING_COLOR, stackedRibbon, type PanelView } from "./panelSupport.ts"
import type { Translate } from "./milestoneText.ts"

export interface TimingParams {
  readonly t: Translate
  readonly view: PanelView
  readonly stepTiming: readonly StepTimingRow[]
  readonly turnTiming: readonly TurnTimingRow[]
  readonly granularity: "step" | "turn"
  readonly hover?: string
  readonly selectedStep?: StepRow
}

export function timingTrendKey(row: StepTimingRow | TurnTimingRow): string {
  return "id" in row ? row.id : `turn:${row.turn}`
}

export function timingTrendTotal(row: StepTimingRow | TurnTimingRow): number {
  return (
    (row.ttft ?? 0) +
    (row.split ? row.reasoning + row.text + row.toolArgs + row.genLeftover : row.gen) +
    row.tool +
    row.question +
    row.overhead
  )
}

export function timingChartTotal(row: StepTimingRow | TurnTimingRow): number {
  return Math.max(0, timingTrendTotal(row) - row.question)
}

export function timingSegmentsOf(t: Translate, row: StepTimingRow | TurnTimingRow, withWait = false) {
  const segments: Array<{ key: string; label: string; ms: number; color: string }> = [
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
    ...(withWait ? [{ key: "question", label: t("timing.question"), ms: row.question, color: TIMING_COLOR.question }] : []),
    { key: "other", label: t("timing.other"), ms: row.overhead + (row.split ? row.genLeftover : 0), color: TIMING_COLOR.other },
  )
  return segments.filter((segment) => segment.ms > 0)
}

export function buildTimingModel(params: TimingParams) {
  const { t, view, stepTiming, turnTiming, granularity, hover, selectedStep } = params
  const rows: Array<StepTimingRow | TurnTimingRow> =
    view === "browser" ? (granularity === "turn" ? [...turnTiming] : [...stepTiming]) : []
  const keyIndex = new Map<string, number>()
  rows.forEach((row, index) => keyIndex.set(timingTrendKey(row), index))
  const timingRender = rows.length === 0 ? { from: 0, to: -1 } : { from: 0, to: rows.length - 1 }
  const trendMax = Math.max(1, ...rows.map((row) => timingChartTotal(row)))
  const timingTrendLabel = (row: StepTimingRow | TurnTimingRow) =>
    "id" in row
      ? t("timing.stepLabel", { turn: String(row.turn), step: String(row.step) })
      : t("timing.turnLabel", { turn: String(row.turn), steps: String(row.steps) })
  const timingRibbon = (() => {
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
      max = Math.max(max, timingChartTotal(row))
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
    const colorOf = (key: string): string => {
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
    const polygons = stackedRibbon(rows.length, order, max, valueAt).map((polygon) => ({
      ...polygon,
      color: colorOf(polygon.key),
    }))
    return { polygons, max }
  })()
  const timingRibbonAxis = [span(timingRibbon.max), span(Math.round(timingRibbon.max * 0.75)), span(Math.round(timingRibbon.max * 0.5)), span(Math.round(timingRibbon.max * 0.25)), "0"]
  const timingTrendGroups: Array<{ turn: number; count: number; key: string }> = []
  for (const row of rows) {
    const last = timingTrendGroups.at(-1)
    if (last !== undefined && last.turn === row.turn) {
      last.count += 1
      last.key = timingTrendKey(row)
      continue
    }
    timingTrendGroups.push({ turn: row.turn, count: 1, key: timingTrendKey(row) })
  }
  const timingSelected = (() => {
    if (selectedStep === undefined) return undefined
    const key = granularity === "turn" ? `turn:${selectedStep.turn}` : selectedStep.id
    const index = keyIndex.get(key)
    return index === undefined ? undefined : rows[index]
  })()
  const timingTrendActive = (() => {
    const index = hover === undefined ? undefined : keyIndex.get(hover)
    if (index !== undefined) return rows[index]
    return timingSelected ?? rows.at(-1)
  })()
  const timingGroupSteps = (group: { turn: number; count: number }) => {
    if (granularity === "turn") {
      const row = rows[keyIndex.get(`turn:${group.turn}`) ?? -1]
      return row !== undefined && "steps" in row ? row.steps : group.count
    }
    return group.count
  }
  const activeIndex = timingTrendActive === undefined ? -1 : (keyIndex.get(timingTrendKey(timingTrendActive)) ?? -1)
  const timingRibbonMarker = activeIndex < 0 ? undefined : rows.length <= 1 ? 500 : (activeIndex / (rows.length - 1)) * 1000
  return {
    rows,
    keyIndex,
    timingRender,
    timingTrendMax: trendMax,
    timingTrendLabel,
    timingSegmentsOf: (row: StepTimingRow | TurnTimingRow, withWait = false) => timingSegmentsOf(t, row, withWait),
    timingRibbon,
    timingRibbonAxis,
    timingTrendGroups,
    timingSelected,
    timingTrendActive,
    timingGroupSteps,
    timingRibbonMarker,
    timingTrendTotal,
    timingChartTotal,
  }
}
