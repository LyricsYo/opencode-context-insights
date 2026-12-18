import { CATEGORY_ORDER, type Category } from "../shared/estimate.ts"
import { buildMilestones, categoryDeltas, fmt, mergeMilestoneGroups, MILESTONE_PRIORITY, percent2, span, type EventRow, type MilestoneGroup, type MilestoneKind, type StepRow, type TokenStepRow, type TokenTurnRow } from "../shared/report.ts"
import { stackedRibbon, type PanelView } from "./panelSupport.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT } from "./styleMetrics.ts"
import type { Translate } from "./milestoneText.ts"

export interface TrendParams {
  readonly t: Translate
  readonly view: PanelView
  readonly granularity: "step" | "turn"
  readonly browserFlat: boolean
  readonly browserOpen?: Category
  readonly selected?: string
  readonly selectedStep?: StepRow
  readonly tokenSteps: readonly TokenStepRow[]
  readonly tokenTurns: readonly TokenTurnRow[]
  readonly turnStepCounts: ReadonlyMap<number, number>
  readonly steps: readonly StepRow[]
  readonly events: readonly EventRow[]
  readonly trendMode: "total" | "delta"
  readonly trendHover?: string
  readonly adaptive: boolean
}

export function buildTrendModel(params: TrendParams) {
  const { t, view, granularity, browserFlat, browserOpen, selected, selectedStep, tokenSteps, tokenTurns, turnStepCounts, steps, events, trendMode, trendHover } = params
  const trendFocus = browserFlat ? undefined : browserOpen
  const baseRows: Array<TokenStepRow | TokenTurnRow> = granularity === "turn" ? [...tokenTurns] : [...tokenSteps]
  const trendRows: Array<TokenStepRow | TokenTurnRow> =
    view !== "browser"
      ? []
      : trendFocus === undefined
        ? baseRows
        : baseRows.map((row) => {
            const value = row.byCategory[trendFocus]
            return {
              ...row,
              total: value,
              byCategory: Object.fromEntries(CATEGORY_ORDER.map((category) => [category, category === trendFocus ? value : 0])) as Record<Category, number>,
            }
          })
  const trendDeltas = categoryDeltas(trendRows)
  const trendIndexOf = new Map<string, number>()
  trendRows.forEach((row, index) => trendIndexOf.set(row.id, index))
  const trendTurnRows = new Map(trendRows.map((row) => [row.turn, row as TokenTurnRow]))
  const stepByID = new Map(steps.map((step) => [step.id, step]))
  const trendRender = trendRows.length === 0 ? { from: 0, to: -1 } : { from: 0, to: trendRows.length - 1 }
  const trendMissingCount = trendRows.reduce((count, row) => count + (row.headerMissing ? 1 : 0), 0)
  const trendCategories = CATEGORY_ORDER.filter((category) => trendRows.some((row) => row.byCategory[category] > 0))
  const deltaCategories = CATEGORY_ORDER.filter((category) => trendDeltas.some((delta) => delta[category] !== 0))
  const trendLegend = trendMode === "delta" ? deltaCategories : trendCategories
  let maxTotal = 1
  let maxUp = 1
  let maxDown = 1
  for (const row of trendRows) maxTotal = Math.max(maxTotal, row.total)
  for (const delta of trendDeltas) {
    let up = 0
    let down = 0
    for (const category of CATEGORY_ORDER) {
      if (delta[category] > 0) up += delta[category]
      else down -= delta[category]
    }
    maxUp = Math.max(maxUp, up)
    maxDown = Math.max(maxDown, down)
  }
  const trendMaxima = { maxTotal, maxUp, maxDown }
  const maxDuration = Math.max(1, ...trendRows.map((row) => row.duration ?? 0))
  const durationLabels = [span(maxDuration), span(Math.round((maxDuration * 3) / 4)), span(Math.round(maxDuration / 2)), span(Math.round(maxDuration / 4)), "0"]
  const trendWidth = Math.max(1, trendRows.length * (TREND_BAR + TREND_GAP) - TREND_GAP)
  const selectedID = selected ?? steps.at(-1)?.id
  const trendSelected = (() => {
    if (selectedID !== undefined) {
      const index = trendIndexOf.get(selectedID)
      if (index !== undefined) return trendRows[index]
    }
    if (granularity !== "turn") return undefined
    const turn = selectedStep?.turn
    return turn === undefined ? undefined : trendTurnRows.get(turn)
  })()
  const trendActive = (() => {
    if (trendRows.length === 0) return undefined
    const hoveredIndex = trendHover === undefined ? undefined : trendIndexOf.get(trendHover)
    if (hoveredIndex !== undefined) return trendRows[hoveredIndex]
    return trendSelected ?? trendRows.at(-1)
  })()
  const trendMilestones = buildMilestones(granularity === "turn" ? tokenTurns : tokenSteps, events, granularity)
  const trendActiveMilestones = trendActive === undefined ? undefined : trendMilestones.get(trendActive.id)
  const milestoneKindSet = new Set<MilestoneKind>()
  for (const group of trendMilestones.values()) for (const flag of group.flags) milestoneKindSet.add(flag.kind)
  const trendMilestoneKinds = [...milestoneKindSet].sort((left, right) => MILESTONE_PRIORITY[left] - MILESTONE_PRIORITY[right])
  const trendRibbonMilestones = (() => {
    const rows = trendRows
    if (rows.length === 0) return []
    const xOf = (index: number) => (rows.length <= 1 ? 50 : (index / (rows.length - 1)) * 100)
    const flagged: Array<{ index: number; rowID: string; group: MilestoneGroup }> = []
    rows.forEach((row, index) => {
      const group = trendMilestones.get(row.id)
      if (group !== undefined) flagged.push({ index, rowID: row.id, group })
    })
    if (flagged.length <= 10) {
      return flagged
        .map((item) => ({ index: item.index, to: item.index, rowID: item.rowID, x: xOf(item.index), group: item.group }))
        .sort((left, right) => left.x - right.x)
    }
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
    const list: Array<{ index: number; to: number; rowID: string; x: number; group: MilestoneGroup }> = []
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
      list.push({ index: bound.from, to: bound.to, rowID: best.rowID, x: xOf(best.index), group: merged })
    }
    return list.sort((left, right) => left.x - right.x)
  })()
  const trendRowLabel = (row: TokenStepRow | TokenTurnRow) =>
    "steps" in row
      ? t("trend.turnLabel", { turn: String(row.turn), steps: String(row.steps) })
      : t("trend.stepLabel", {
          turn: String(row.turn),
          step: String(row.step),
          steps: String(turnStepCounts.get(row.turn) ?? row.step),
        })
  const trendActiveIndex = trendActive === undefined ? -1 : (trendIndexOf.get(trendActive.id) ?? -1)
  const trendRibbonMarker = trendActiveIndex < 0 ? undefined : trendRows.length <= 1 ? 500 : (trendActiveIndex / (trendRows.length - 1)) * 1000
  const trendActiveDelta = trendActiveIndex < 0 ? undefined : trendDeltas[trendActiveIndex]
  const trendActiveNet = trendActiveDelta ? CATEGORY_ORDER.reduce((sum, category) => sum + trendActiveDelta[category], 0) : 0
  const trendActiveStep = trendActive === undefined ? undefined : stepByID.get(trendActive.id)
  const trendCacheRate = trendActive && trendActiveStep ? percent2(trendActiveStep.cacheRead, trendActive.prompt) : "—"
  const trendGroups: Array<{ turn: number; from: number; count: number; id: string }> = []
  trendRows.forEach((row, index) => {
    const last = trendGroups.at(-1)
    if (last && last.turn === row.turn) {
      last.count += 1
      last.id = row.id
    } else {
      trendGroups.push({ turn: row.turn, from: index, count: 1, id: row.id })
    }
  })
  const trendDurationLines: string[] = []
  {
    let run: string[] = []
    const flush = () => {
      if (run.length >= 2) trendDurationLines.push(run.join(" "))
      run = []
    }
    trendRows.forEach((row, index) => {
      if (row.duration === undefined) {
        flush()
        return
      }
      const x = index * (TREND_BAR + TREND_GAP) + TREND_BAR / 2
      const y = TREND_HEIGHT - (row.duration / maxDuration) * TREND_HEIGHT
      run.push(`${x},${Math.round(y * 100) / 100}`)
    })
    flush()
  }
  const trendAxisLabels =
    trendMode === "total"
      ? [fmt(maxTotal), fmt(Math.round((maxTotal * 3) / 4)), fmt(Math.round(maxTotal / 2)), fmt(Math.round(maxTotal / 4)), "0"]
      : [`+${fmt(maxUp)}`, `+${fmt(Math.round(maxUp / 2))}`, "0", `-${fmt(Math.round(maxDown / 2))}`, `-${fmt(maxDown)}`]
  const ribbonMax = Math.max(1, trendMode === "delta" ? maxUp : maxTotal)
  const trendRibbonAxisLabels = [fmt(ribbonMax), fmt(Math.round((ribbonMax * 3) / 4)), fmt(Math.round(ribbonMax / 2)), fmt(Math.round(ribbonMax / 4)), "0"]
  const trendRibbon = {
    polygons: stackedRibbon(trendRows.length, CATEGORY_ORDER, ribbonMax, (index, category) =>
      trendMode === "delta" ? Math.max(0, trendDeltas[index][category as Category]) : trendRows[index].byCategory[category as Category],
    ).map((polygon) => ({ category: polygon.key as Category, points: polygon.points })),
    max: ribbonMax,
  }
  return {
    trendRows,
    trendIndexOf,
    trendRender,
    trendMissingCount,
    trendDeltas,
    trendCategories,
    deltaCategories,
    trendLegend,
    trendMaxima,
    maxDuration,
    durationLabels,
    trendWidth,
    trendSelected,
    trendActive,
    trendRowLabel,
    trendMilestones,
    trendActiveMilestones,
    trendMilestoneKinds,
    trendRibbonMilestones,
    trendActiveIndex,
    trendRibbonMarker,
    trendActiveDelta,
    trendActiveNet,
    trendActiveStep,
    trendCacheRate,
    trendGroups,
    trendDurationLines,
    trendAxisLabels,
    trendRibbonAxisLabels,
    trendRibbon,
    adaptive: params.adaptive,
  }
}
