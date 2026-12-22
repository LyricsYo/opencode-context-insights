import { CATEGORY_ORDER, type Category } from "../../shared/estimate.ts"
import {
  clock,
  fmt,
  percent,
  percent2,
  span,
  type MilestoneGroup,
  type MilestoneKind,
  type StepBrief,
  type StepBriefEntry,
  type StepRow,
  type TokenStepRow,
  type TokenTurnRow,
} from "../../shared/report.ts"
import type { SessionBase } from "../derive.ts"
import { CATEGORY_COLOR, MILESTONE_COLOR, MILESTONE_GLYPH, TREND_DURATION_COLOR } from "../colors.ts"
import { ui } from "../host.ts"
import { milestoneFlagDetailOf, milestoneFlagTitleOf, milestoneKindLabelOf, milestoneSummaryOf } from "../milestoneText.ts"
import { ZOOM_FIT, anchoredScrollLeft, clampZoom, maxZoomOf, wheelZoomFactor, zoomAnchorOf, zoomLabelOf } from "../overviewZoom.ts"
import {
  revealScrollLeft,
  visibleWindowOf,
  type PanelUiState,
} from "../panelSupport.ts"
import {
  Dot,
  ErrorNotice,
  Faint,
  Muted,
  PressButton,
  Section,
  Segment,
  Warn,
  handler,
  hex,
  kids,
  requestBrowserJump,
  type RenderCtx,
} from "../render.ts"
import { layoutRibbonMilestones, RIBBON_FALLBACK_WIDTH, type RibbonItem, type RibbonMarker } from "../ribbonLayout.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT, TREND_PITCH } from "../styleMetrics.ts"
import { overviewTicksOf, stepTickOf, visibleTurnLabels } from "../trendTicks.ts"
import {
  buildTrendBase,
  buildTrendView,
  trendBaseCacheKey,
  durationPolylinesInRange,
  filterMilestoneMap,
  filterRibbonMilestones,
  flaggedRowIDsOf,
  trendActiveOf,
  trendRibbonMarkerOf,
  trendRowLabel,
  trendSelectedOf,
  type TrendBase,
  type TrendRow,
  type TrendView,
} from "../trendModel.ts"
import { ensureStepBrief, retryStepBrief, stepBriefStatusOf, stepBriefVersionOf } from "../data.ts"
import {
  buildChartLinkMaps,
  buildTimingBase,
  timingBaseCacheKey,
  timingGroupStepsOf,
  timingKeyOfTrend,
  timingRibbonMarkerOf,
  timingRenderWindowOf,
  timingSegmentsOf,
  timingSelectedOf,
  timingTrendActiveIndex,
  timingTrendActiveOf,
  timingTrendKey,
  timingTrendLabel,
  timingTrendMaxOf,
  trendKeyOfTiming,
  type ChartLinkMaps,
  type TimingBase,
  type TimingRow,
  type TimingSegment,
} from "../timingModel.ts"
import {
  buildTimingBarsSvg,
  buildTimingRibbonSvg,
  buildTrendBarsSvg,
  buildTrendRibbonSvg,
  imageVersion,
  resolveSvgImage,
  resolveTransparentImage,
  type SvgImageState,
} from "../charts.ts"

const TREND_TOP = 34
const TIMING_TOP = 14
const CANVAS_H = TREND_TOP + TREND_HEIGHT
const TIMING_CANVAS_H = TIMING_TOP + TREND_HEIGHT
const TREND_AXIS_W = 48
const TREND_GAP_W = 8
const DURATION_AXIS_W = 46
const BRIEF_CATEGORY: Record<string, Category> = {
  user: "user",
  skill: "skills",
  reply: "assistant",
  reasoning: "reasoning",
  tool: "toolResults",
  compaction: "injected",
  system: "injected",
  synthetic: "injected",
}

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

function revOf(r: RenderCtx, key: string): number {
  try {
    return ((r.env.state as any)?.rev?.[key] as number) ?? 0
  } catch {
    return 0
  }
}

function localeOf(r: RenderCtx): string {
  try {
    return r.env.services?.I18n?.Locale?.()?.id ?? ""
  } catch {
    return ""
  }
}

function cacheOf(r: RenderCtx): Record<string, any> {
  const ds: any = r.ds
  if (ds.cache === undefined || ds.cache === null) ds.cache = {}
  return ds.cache
}

function commitUi(r: RenderCtx): void {
  try {
    r.env.commitUi()
  } catch {
    try {
      r.env.setUiField(r.ui, "trendHover", r.ui.trendHover)
    } catch {
      // a test double may not have commit support
    }
  }
}

function cardWidthOf(r: RenderCtx): number {
  return Math.max(180, r.width - 54)
}

/** Before the first full analysis lands, relative step/turn numbers of a trailing slice are not final. */
function historyPartialOf(r: RenderCtx): boolean {
  return r.ds.cache.historyPartial === true
}

/** Stable content key for an SVG string, so identical redraws reuse the same host image handle. */
function svgContentKeyOf(svg: string): string {
  let hash = 2166136261
  for (let index = 0; index < svg.length; index++) {
    hash ^= svg.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return `${svg.length}:${(hash >>> 0).toString(36)}`
}

function trendPaneWidthOf(uiState: PanelUiState, cardWidth: number, overview: boolean): number {
  const base = cardWidth - TREND_AXIS_W - TREND_GAP_W
  const full = overview ? base : base - (uiState.trendDuration ? DURATION_AXIS_W + TREND_GAP_W : 0)
  return Math.max(56, full)
}

function timingPaneWidthOf(cardWidth: number): number {
  return Math.max(56, cardWidth - TREND_AXIS_W - TREND_GAP_W)
}

function selectedIDOf(base: SessionBase, uiState: PanelUiState): string | undefined {
  return uiState.selected ?? base.latest?.id
}

function selectedStepOf(base: SessionBase, id: string | undefined): StepRow | undefined {
  return id === undefined ? undefined : base.stepByID.get(id)
}

function trendBaseKeyOf(r: RenderCtx, base: SessionBase): string {
  return trendBaseCacheKey(base.key, r.ui, r.ui.view)
}

function trendBaseOf(r: RenderCtx, base: SessionBase, key: string): TrendBase {
  const cache = cacheOf(r)
  const hit = cache.trendBase as { key: string; value: TrendBase } | undefined
  if (hit !== undefined && hit.key === key) return hit.value
  const value = buildTrendBase({
    view: r.ui.view,
    granularity: r.ui.granularity,
    browserFlat: r.ui.browserFlat,
    browserOpen: r.ui.browserOpen,
    tokenSteps: base.tokenSteps,
    tokenTurns: base.tokenTurns,
    turnStepCounts: base.turnStepCounts,
    steps: base.steps,
    events: base.events,
  })
  cache.trendBase = { key, value }
  return value
}

function timingBaseKeyOf(r: RenderCtx, base: SessionBase): string {
  return timingBaseCacheKey(base.key, r.ui, r.ui.view)
}

function timingBaseOf(r: RenderCtx, base: SessionBase, key: string): TimingBase {
  const cache = cacheOf(r)
  const hit = cache.timingBase as { key: string; value: TimingBase } | undefined
  if (hit !== undefined && hit.key === key) return hit.value
  const value = buildTimingBase({
    view: r.ui.view,
    stepTiming: base.stepTiming,
    turnTiming: base.turnTiming,
    ...(base.timingSummary === undefined ? {} : { summary: base.timingSummary[r.ui.timingGranularity] }),
    granularity: r.ui.timingGranularity,
    t: r.env.T,
    ribbon: r.ui.timingOverview,
  })
  cache.timingBase = { key, value }
  return value
}

function linkMapsOf(r: RenderCtx, base: SessionBase): ChartLinkMaps {
  const cache = cacheOf(r)
  const key = `${base.key}|${base.stepTiming.length}|${base.tokenTurns.length}`
  const hit = cache.chartLinks as { key: string; value: ChartLinkMaps } | undefined
  if (hit !== undefined && hit.key === key) return hit.value
  const value = buildChartLinkMaps(base.stepTiming, base.tokenTurns)
  cache.chartLinks = { key, value }
  return value
}

interface HScroll {
  readonly left: number
  readonly paneWidth: number
  readonly contentWidth: number
  readonly maxLeft: number
  readonly window?: { from: number; to: number }
}

function scrollState(
  r: RenderCtx,
  which: "trend" | "timing",
  count: number,
  paneWidth: number,
): HScroll {
  const cache = cacheOf(r)
  const memory = r.env.memory(r.sessionId)
  const contentWidth = which === "trend"
    ? Math.max(1, count * TREND_PITCH - TREND_GAP)
    : Math.max(1, count * TREND_PITCH)
  const maxLeft = Math.max(0, contentWidth - paneWidth)
  const leftKey = which === "trend" ? "trendLeft" : "timingLeft"
  const countKey = which === "trend" ? "trendScrollCount" : "timingScrollCount"
  const saved = memory[leftKey]
  const prevCount = cache[countKey] as number | undefined
  let left: number
  if (prevCount === undefined) {
    left = saved === undefined ? maxLeft : saved
  } else if (prevCount !== count) {
    left = maxLeft
  } else {
    left = saved ?? maxLeft
  }
  left = clamp(left, 0, maxLeft)
  cache[countKey] = count
  memory[leftKey] = left
  return {
    left,
    paneWidth,
    contentWidth,
    maxLeft,
    window: visibleWindowOf(left, paneWidth, count),
  }
}

function currentLeftOf(memoryValue: number | undefined, maxLeft: number): number {
  return clamp(memoryValue ?? maxLeft, 0, maxLeft)
}

function revealTrendIndex(r: RenderCtx, _base: SessionBase, trendBase: TrendBase, index: number | undefined): boolean {
  if (index === undefined || r.ui.trendOverview || index < 0 || index >= trendBase.rows.length) return false
  const cardWidth = cardWidthOf(r)
  const paneWidth = trendPaneWidthOf(r.ui, cardWidth, false)
  const count = trendBase.rows.length
  const contentWidth = Math.max(1, count * TREND_PITCH - TREND_GAP)
  const maxLeft = Math.max(0, contentWidth - paneWidth)
  const memory = r.env.memory(r.sessionId)
  const left = currentLeftOf(memory.trendLeft, maxLeft)
  const next = revealScrollLeft(left, paneWidth, contentWidth, index, count)
  if (next === left) return false
  memory.trendLeft = next
  return true
}

function revealTimingKey(r: RenderCtx, _base: SessionBase, timingBase: TimingBase, key: string | undefined): boolean {
  if (key === undefined || r.ui.timingOverview) return false
  const index = timingBase.keyIndex.get(key)
  if (index === undefined) return false
  const cardWidth = cardWidthOf(r)
  const paneWidth = timingPaneWidthOf(cardWidth)
  const count = timingBase.rows.length
  const contentWidth = Math.max(1, count * TREND_PITCH)
  const maxLeft = Math.max(0, contentWidth - paneWidth)
  const memory = r.env.memory(r.sessionId)
  const left = currentLeftOf(memory.timingLeft, maxLeft)
  const next = revealScrollLeft(left, paneWidth, contentWidth, index, count)
  if (next === left) return false
  memory.timingLeft = next
  return true
}

function schedulePreview(r: RenderCtx, id: string | undefined): void {
  const cache = cacheOf(r)
  const ds: any = r.ds
  if (ds.timers === undefined || ds.timers === null) ds.timers = {}
  const timers = ds.timers as Record<string, any>
  const pending = timers.trendPreview
  if (pending !== undefined) {
    try {
      clearTimeout(pending)
    } catch {
      // ignore cancelled timers
    }
    timers.trendPreview = undefined
  }
  if (id === undefined) {
    r.ui.trendPreview = undefined
    return
  }
  const uiState = r.ui
  timers.trendPreview = setTimeout(() => {
    timers.trendPreview = undefined
    try {
      if ((r.env.state as any)?.revoked === true) return
    } catch {
      // continue
    }
    if (uiState.trendHover !== id) return
    uiState.trendPreview = id
    commitUi(r)
  }, 120)
  void cache
}

/** Mutate hover/preview/linked timing hover; returns whether anything changed. */
function applyTrendHover(
  r: RenderCtx,
  base: SessionBase,
  trendBase: TrendBase,
  timingBase: TimingBase,
  maps: ChartLinkMaps,
  id: string | undefined,
  commit = true,
): boolean {
  const uiState = r.ui
  let changed = false
  const row = id === undefined ? undefined : trendBase.rows[trendBase.index.get(id) ?? -1]
  const key = row === undefined ? undefined : timingKeyOfTrend(row, uiState.timingGranularity, maps)
  if (uiState.trendHover !== id) {
    uiState.trendHover = id
    schedulePreview(r, id)
    changed = true
  }
  if (uiState.timingHover !== key) {
    uiState.timingHover = key
    changed = true
  }
  if (key !== undefined && revealTimingKey(r, base, timingBase, key)) changed = true
  if (changed && commit) commitUi(r)
  return changed
}

function applyTimingHover(
  r: RenderCtx,
  base: SessionBase,
  trendBase: TrendBase,
  timingBase: TimingBase,
  maps: ChartLinkMaps,
  key: string | undefined,
  commit = true,
): boolean {
  const uiState = r.ui
  let changed = false
  const row = key === undefined ? undefined : timingBase.rows[timingBase.keyIndex.get(key) ?? -1]
  const id = row === undefined ? undefined : trendKeyOfTiming(row, uiState.granularity, maps)
  if (uiState.timingHover !== key) {
    uiState.timingHover = key
    changed = true
  }
  if (uiState.trendHover !== id) {
    uiState.trendHover = id
    schedulePreview(r, id)
    changed = true
  }
  if (id !== undefined) {
    const trendBaseForReveal = trendBase
    const index = trendBaseForReveal.index.get(id)
    if (revealTrendIndex(r, base, trendBaseForReveal, index)) changed = true
  }
  if (changed && commit) commitUi(r)
  return changed
}

function setBrowserRowQuery(r: RenderCtx, text: string): void {
  try {
    if (typeof r.env.setQuery === "function") {
      r.env.setQuery("browserRowQuery", text)
      return
    }
  } catch {
    // fall through to the plain UI field
  }
  r.ui.browserRowQuery = text
}

function selectStep(r: RenderCtx, base: SessionBase, id: string, category?: Category): void {
  const uiState = r.ui
  uiState.browserLive = false
  uiState.selected = id
  if (category !== undefined) {
    uiState.browserFlat = false
    uiState.browserOpen = category
    uiState.browserRowQuery = ""
    setBrowserRowQuery(r, "")
    requestBrowserJump(r)
  }
  const trendKey = trendBaseKeyOf(r, base)
  const trendBase = trendBaseOf(r, base, trendKey)
  const timingKey = timingBaseKeyOf(r, base)
  const timingBase = timingBaseOf(r, base, timingKey)
  const selectedStep = selectedStepOf(base, id)
  const trendSelected = trendSelectedOf(trendBase, id, selectedStep, uiState.granularity)
  if (trendSelected !== undefined) revealTrendIndex(r, base, trendBase, trendBase.index.get(trendSelected.id))
  const timingSelected = timingSelectedOf(timingBase, selectedStep)
  if (timingSelected !== undefined) revealTimingKey(r, base, timingBase, timingTrendKey(timingSelected))
  commitUi(r)
}

function openBrowserGroup(r: RenderCtx, category: Category): void {
  r.ui.browserFlat = false
  r.ui.browserOpen = category
  r.ui.browserRowQuery = ""
  setBrowserRowQuery(r, "")
  requestBrowserJump(r)
  commitUi(r)
}

function setMilestoneFilter(r: RenderCtx, filter: ReadonlySet<MilestoneKind>): void {
  r.ui.trendMilestoneFilter = [...filter].sort() as MilestoneKind[]
  commitUi(r)
}

function focusBrief(r: RenderCtx, base: SessionBase, entry: StepBriefEntry, stepID: string, response: boolean): void {
  const category = BRIEF_CATEGORY[entry.kind] ?? "injected"
  if (response) {
    const rows = base.steps
    const index = rows.findIndex((step) => step.id === stepID)
    const next = rows[index + 1]
    r.ui.browserLive = next === undefined
    r.ui.selected = next?.id
  } else {
    r.ui.browserLive = false
    r.ui.selected = stepID
  }
  r.ui.browserFlat = false
  r.ui.browserOpen = category
  r.ui.browserFocus = entry.id
  const query =
    entry.kind === "user" || entry.kind === "reply" || entry.kind === "reasoning"
      ? entry.preview
      : entry.name
  r.ui.browserRowQuery = query
  setBrowserRowQuery(r, query)
  requestBrowserJump(r, true)
  commitUi(r)
}

interface FlagTipRow {
  readonly glyph: string
  readonly color: string
  readonly label: string
  readonly count?: string
  readonly detail?: string
}

function flagTipRowsOf(
  t: (key: string, params?: Record<string, any>) => string,
  group: MilestoneGroup,
  withEvents = true,
  limit = group.flags.length,
): FlagTipRow[] {
  return group.flags.slice(0, limit).map((flag) => {
    const label = milestoneKindLabelOf(t, flag.kind)
    const detail =
      withEvents || flag.kind === "longest" || flag.kind === "growth" ? milestoneFlagDetailOf(t, flag) : ""
    return {
      glyph: MILESTONE_GLYPH[flag.kind],
      color: MILESTONE_COLOR[flag.kind],
      label,
      ...(flag.count > 1 ? { count: `×${flag.count}` } : {}),
      ...(detail === "" || detail === label ? {} : { detail }),
    }
  })
}

function bucketRangeText(
  t: (key: string, params?: Record<string, any>) => string,
  trendBase: TrendBase,
  granularity: "step" | "turn",
  item: { index: number; to: number },
): string {
  const rows = trendBase.rows
  const first = rows[item.index]
  const last = rows[item.to]
  if (first === undefined || last === undefined) return ""
  if (granularity === "step") {
    const a = first as TokenStepRow
    const b = last as TokenStepRow
    return a.turn === b.turn
      ? t("events.range", { t: String(a.turn), a: String(a.step), b: String(b.step) })
      : t("events.rangeTo", {
          a: String(a.turn),
          as: String(a.step),
          b: String(b.turn),
          bs: String(b.step),
        })
  }
  const a = first as TokenTurnRow
  const b = last as TokenTurnRow
  return a.turn === b.turn
    ? t("trend.turnLabel", { turn: String(a.turn), steps: String(b.steps) })
    : t("trend.bucketTurns", { from: String(a.turn), to: String(b.turn) })
}

function bucketSpanOf(
  item: { index: number; to: number } | undefined,
  count: number,
): { x: number; width: number } | undefined {
  if (item === undefined || count <= 1) return undefined
  const xOf = (index: number) => (index / (count - 1)) * 1000
  const width = xOf(item.to) - xOf(item.index)
  return width > 0 ? { x: xOf(item.index), width } : undefined
}

function normalizeViewport(
  r: RenderCtx,
  zoomKey: "trendZoom" | "timingZoom",
  panKey: "trendPanX" | "timingPanX",
  paneWidth: number,
  count: number,
): { zoom: number; panX: number; maxPan: number; maxZoom: number; contentWidth: number } {
  const uiState = r.ui
  const maxZoom = maxZoomOf(paneWidth, Math.max(1, count - 1))
  const zoom = clampZoom(uiState[zoomKey] ?? ZOOM_FIT, maxZoom)
  const contentWidth = Math.max(1, paneWidth * zoom)
  const maxPan = Math.max(0, contentWidth - paneWidth)
  const panX = clamp(uiState[panKey] ?? 0, 0, maxPan)
  if (uiState[zoomKey] !== zoom) uiState[zoomKey] = zoom
  if (uiState[panKey] !== panX) uiState[panKey] = panX
  return { zoom, panX, maxPan, maxZoom, contentWidth }
}

function resetTrendZoom(r: RenderCtx): void {
  r.ui.trendZoom = ZOOM_FIT
  r.ui.trendPanX = 0
}

function resetTimingZoom(r: RenderCtx): void {
  r.ui.timingZoom = ZOOM_FIT
  r.ui.timingPanX = 0
}

function wheelZoomUpdate(
  r: RenderCtx,
  event: any,
  paneWidth: number,
  count: number,
  zoomKey: "trendZoom" | "timingZoom",
  panKey: "trendPanX" | "timingPanX",
  pointerNx: number,
): boolean {
  const uiState = r.ui
  if (event.ctrl === true || event.meta === true) return false
  const dx = typeof event.dx === "number" ? event.dx : 0
  const dy = typeof event.dy === "number" ? event.dy : 0
  const normalized = normalizeViewport(r, zoomKey, panKey, paneWidth, count)
  const horizontal = event.shift === true || Math.abs(dx) > Math.abs(dy)
  if (horizontal) {
    const delta = event.shift === true ? dy : dx
    const nextPan = clamp(normalized.panX + delta, 0, normalized.maxPan)
    if (nextPan === normalized.panX) return false
    uiState[panKey] = nextPan
    return true
  }
  const factor = wheelZoomFactor(dy, 0, paneWidth)
  const nextZoom = clampZoom(normalized.zoom * factor, normalized.maxZoom)
  if (nextZoom === normalized.zoom) return false
  const nx = clamp(pointerNx, 0, 1)
  const vx = clamp(nx * paneWidth, 0, paneWidth)
  const anchor = zoomAnchorOf(normalized.panX, vx, normalized.contentWidth)
  const nextContent = Math.max(1, nextZoom * paneWidth)
  const nextPan = anchoredScrollLeft(anchor, nextContent, paneWidth)
  uiState[zoomKey] = nextZoom
  uiState[panKey] = clamp(nextPan, 0, Math.max(0, nextContent - paneWidth))
  return true
}

// ============================================================================
// Shared UI node helpers
// ============================================================================

function segmentGroup(r: RenderCtx, items: any[]): any {
  return ui.row(
    {
      gap: 2,
      pad: 1,
      radius: 6,
      border: hex(r, r.palette.alpha(0.14)),
      borderWidth: 1,
      fill: hex(r, r.palette.alpha(0.05)),
      align: "center",
      shrink: false,
    },
    kids(...items),
  )
}

function zoomChipNode(r: RenderCtx, label: string, onPress: () => void): any {
  const t = r.env.T
  return ui.row(
    {
      key: "zoom-chip",
      role: "button",
      label: `${label} · ${t("trend.zoomReset")}`,
      help: t("trend.zoomReset"),
      focusable: true,
      cursor: "pointer",
      px: 7,
      py: 1,
      radius: 999,
      border: hex(r, r.palette.alpha(0.22)),
      borderWidth: 1,
      fill: hex(r, r.palette.alpha(0.10)),
      align: "center",
      justify: "center",
      hover: hex(r, r.palette.fill14),
      press: hex(r, r.palette.fill22),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      onPress: handler(r, onPress),
    },
    [ui.text(label, { size: 10, weight: "semibold", tabular: true, noWrap: true, color: r.palette.textBase })],
  )
}

function flagNavButton(
  r: RenderCtx,
  key: string,
  text: string,
  label: string,
  disabled: boolean,
  onPress: () => void,
): any {
  return ui.row(
    {
      key,
      role: "button",
      label,
      help: label,
      disabled,
      focusable: !disabled,
      cursor: disabled ? "default" : "pointer",
      px: 6,
      py: 0,
      radius: 5,
      align: "center",
      justify: "center",
      opacity: disabled ? 0.25 : 0.8,
      hover: disabled ? undefined : hex(r, r.palette.fill7),
      press: disabled ? undefined : hex(r, r.palette.fill14),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      onPress: disabled ? undefined : handler(r, onPress),
    },
    [ui.text(text, { size: 13, color: r.palette.textBase, noWrap: true })],
  )
}

function heroBlock(r: RenderCtx, label: string, value: string, hints: string[] = []): any {
  return ui.col(
    { grow: 1, minW: 88, gap: 2, pad: 6, px: 8, radius: 7, fill: hex(r, r.palette.fill5) },
    kids(
      Faint(r, label),
      ui.text(value, { size: 17, weight: "semibold", color: r.palette.textBase, tabular: true, noWrap: true }),
      ...hints.map((hint) => Faint(r, hint, { size: 11 })),
    ),
  )
}

function chipNode(r: RenderCtx, color: string, name: string, value: string, valueColor?: string): any {
  return ui.row(
    { gap: 5, px: 8, py: 2, radius: 999, fill: hex(r, r.palette.fill7), align: "center", shrink: false },
    kids(
      Dot(r, color),
      ui.text(name, { size: 11, color: r.palette.textBase, opacity: 0.68, noWrap: true }),
      ui.text(value, {
        size: 11,
        weight: "semibold",
        color: valueColor ?? r.palette.textBase,
        tabular: true,
        noWrap: true,
      }),
    ),
  )
}

function flagTipContent(
  r: RenderCtx,
  header: string,
  meta: string | undefined,
  rows: readonly FlagTipRow[],
  moreText: string | undefined,
  footer: string | undefined,
): any {
  return ui.col(
    { gap: 2, maxW: 280 },
    kids(
      ui.text(header, { size: 11, weight: "semibold", color: r.palette.textBase, wrap: true }),
      meta !== undefined && meta !== ""
        ? ui.text(meta, { size: 10, color: r.palette.textBase, opacity: 0.55, wrap: true })
        : null,
      ...rows.map((row, index) =>
        ui.col(
          { key: `tip-row-${index}`, gap: 1 },
          kids(
            ui.row(
              { gap: 4, align: "end" },
              kids(
                ui.text(row.glyph, { size: 11, color: hex(r, row.color), w: 12, textAlign: "center", noWrap: true }),
                ui.text(row.label, { size: 11, weight: "semibold", color: r.palette.textBase, noWrap: true }),
                row.count !== undefined
                  ? ui.text(row.count, { size: 11, color: r.palette.textBase, opacity: 0.7, tabular: true, noWrap: true })
                  : null,
              ),
            ),
            row.detail !== undefined
              ? ui.text(row.detail, {
                  size: 10,
                  color: r.palette.textBase,
                  opacity: 0.65,
                  ml: 17,
                  maxLines: 1,
                  truncate: true,
                })
              : null,
          ),
        ),
      ),
      moreText !== undefined
        ? ui.text(moreText, { size: 10, color: r.palette.textBase, opacity: 0.55, mt: 2 })
        : null,
      footer !== undefined
        ? ui.text(footer, { size: 10, color: r.palette.textBase, opacity: 0.45, mt: 2 })
        : null,
    ),
  )
}

function stepTickLabelNode(r: RenderCtx, x: number, label: string, top: number): any {
  return ui.box(
    {
      key: `step-tick-${label}`,
      pin: { left: x + 1 - 27, top },
      w: 27,
      h: 13,
      radius: 3,
      border: hex(r, r.palette.alpha(0.22)),
      borderWidth: 1,
      fill: hex(r, r.palette.alpha(0.06)),
      align: "center",
      justify: "end",
      px: 3,
    },
    [
      ui.text(label, {
        size: 10,
        weight: "semibold",
        color: r.palette.textBase,
        opacity: 0.8,
        tabular: true,
        noWrap: true,
      }),
    ],
  )
}

function categoryAtTrendPoint(
  row: TrendRow,
  delta: Record<Category, number> | undefined,
  mode: "total" | "delta",
  maxTotal: number,
  maxUp: number,
  maxDown: number,
  plotY: number,
): Category | undefined {
  if (plotY < 0 || plotY > TREND_HEIGHT) return undefined
  if (mode === "total") {
    const fromBottom = TREND_HEIGHT - plotY
    let acc = 0
    for (const category of CATEGORY_ORDER) {
      const value = row.byCategory[category]
      if (value <= 0) continue
      const h = Math.max(1, Math.round((value / Math.max(1, maxTotal)) * TREND_HEIGHT))
      if (fromBottom <= acc + h) return category
      acc += h
    }
    return undefined
  }
  if (delta === undefined) return undefined
  const half = TREND_HEIGHT / 2
  if (plotY < half) {
    const fromBottom = half - plotY
    let acc = 0
    for (const category of CATEGORY_ORDER) {
      const value = delta[category]
      if (value <= 0) continue
      const h = Math.max(1, Math.round((value / Math.max(1, maxUp)) * half))
      if (fromBottom <= acc + h) return category
      acc += h
    }
    return undefined
  }
  const fromMiddle = plotY - half
  let acc = 0
  for (const category of CATEGORY_ORDER) {
    const value = delta[category]
    if (value >= 0) continue
    const h = Math.max(1, Math.round((-value / Math.max(1, maxDown)) * half))
    if (fromMiddle <= acc + h) return category
    acc += h
  }
  return undefined
}

// ============================================================================
// Trend section
// ============================================================================

interface TrendPrep {
  r: RenderCtx
  base: SessionBase
  trendBase: TrendBase
  timingBase: TimingBase
  maps: ChartLinkMaps
  baseKey: string
  viewKey: string
  cardWidth: number
  paneWidth: number
  overview: boolean
  view: TrendView
  filter: Set<MilestoneKind>
  filterKey: string
  filteredMilestones: ReadonlyMap<string, MilestoneGroup>
  filteredRibbon: RibbonMarker[]
  ribbonItems: RibbonItem[]
  flagged: string[]
  selected?: TrendRow
  active?: TrendRow
  activeIndex: number
  activeDelta?: Record<Category, number>
  activeNet: number
  activeStep?: StepRow
  cacheRate: string
  brief?: StepBrief
  briefKey?: string
  briefStatus?: "ready" | "pending" | "failed" | "idle"
  scroll?: HScroll
  renderFrom: number
  renderTo: number
  surfaceWidth: number
  pinLeft: number
  zoom: number
  panX: number
  maxPan: number
  maxZoom: number
  contentWidthPx: number
  hoveredBucketRow?: string
  selectedRibbonIndex?: number
  selectedBucket?: RibbonItem
  hoveredBucket?: RibbonItem
  previewBucket?: RibbonItem
  activeBucket?: RibbonItem
  bucketDetail?: RibbonItem
  detailMilestones?: MilestoneGroup
  hiddenFlagCount: number
  activeBucketSpan?: { x: number; width: number }
  previewBucketSpan?: { x: number; width: number }
  flagLeads: Map<number, MilestoneKind>
  stepTicks: number[]
  durationLines: string[]
  normalImage?: SvgImageState
  overviewImage?: SvgImageState
  transparentImage?: SvgImageState
  normalKey?: string
  overviewKey?: string
}

function filterKeyOf(filter: ReadonlySet<MilestoneKind>): string {
  if (filter.size === 0) return ""
  return [...filter].sort().join(",")
}

function prepareTrend(r: RenderCtx, base: SessionBase): TrendPrep {
  const uiState = r.ui
  const cache = cacheOf(r)
  const baseKey = trendBaseKeyOf(r, base)
  const trendBase = trendBaseOf(r, base, baseKey)
  const timingKey = timingBaseKeyOf(r, base)
  const timingBase = timingBaseOf(r, base, timingKey)
  const maps = linkMapsOf(r, base)
  const cardWidth = cardWidthOf(r)
  const overview = uiState.trendOverview
  const paneWidth = trendPaneWidthOf(uiState, cardWidth, overview)
  const count = trendBase.rows.length

  const filter = new Set<MilestoneKind>(uiState.trendMilestoneFilter ?? [])
  const filterKey = filterKeyOf(filter)

  // Reset the overview viewport when granularity/mode/overview or the first row changes.
  const resetKey = `${overview ? 1 : 0}|${uiState.granularity}|${uiState.trendMode}|${trendBase.rows[0]?.id ?? ""}`
  if (cache.trendZoomResetKey !== resetKey) {
    cache.trendZoomResetKey = resetKey
    resetTrendZoom(r)
  }

  let scroll: HScroll | undefined
  let window: { from: number; to: number } | undefined
  if (!overview) {
    scroll = scrollState(r, "trend", count, paneWidth)
    window = scroll.window
  }
  const viewKey = `${baseKey}|${uiState.trendMode}|${uiState.trendAdaptive ? 1 : 0}|${window !== undefined ? `${window.from}:${window.to}` : "all"}|${overview ? "ribbon" : "bars"}`
  const viewHit = cache.trendView as { key: string; value: TrendView } | undefined
  let view: TrendView
  if (viewHit !== undefined && viewHit.key === viewKey) {
    view = viewHit.value
  } else {
    view = buildTrendView(trendBase, {
      mode: uiState.trendMode,
      adaptive: uiState.trendAdaptive,
      window,
      ribbon: overview,
    })
    cache.trendView = { key: viewKey, value: view }
  }

  const filteredKey = `${baseKey}|${filterKey}`
  const filteredHit = cache.trendFiltered as
    | {
        key: string
        milestones: ReadonlyMap<string, MilestoneGroup>
        ribbon: RibbonMarker[]
        flagged: string[]
      }
    | undefined
  let filteredMilestones: ReadonlyMap<string, MilestoneGroup>
  let filteredRibbon: RibbonMarker[]
  let flagged: string[]
  if (filteredHit !== undefined && filteredHit.key === filteredKey) {
    filteredMilestones = filteredHit.milestones
    filteredRibbon = filteredHit.ribbon
    flagged = filteredHit.flagged
  } else {
    filteredMilestones = filterMilestoneMap(trendBase.milestones, filter)
    filteredRibbon = filterRibbonMilestones(trendBase.ribbonMilestones, filter)
    flagged = flaggedRowIDsOf(trendBase.rows, filteredMilestones)
    cache.trendFiltered = {
      key: filteredKey,
      milestones: filteredMilestones,
      ribbon: filteredRibbon,
      flagged,
    }
  }
  const viewport = overview
    ? normalizeViewport(r, "trendZoom", "trendPanX", paneWidth, count)
    : { zoom: 1, panX: 0, maxPan: 0, maxZoom: 1, contentWidth: paneWidth }
  const layoutWidth = overview ? Math.max(1, Math.round(paneWidth * viewport.zoom)) : RIBBON_FALLBACK_WIDTH
  const ribbonLayoutKey = `${baseKey}|${filterKey}|${layoutWidth}|${count}`
  const ribbonHit = cache.trendRibbonItems as { key: string; value: RibbonItem[] } | undefined
  let ribbonItems: RibbonItem[]
  if (ribbonHit !== undefined && ribbonHit.key === ribbonLayoutKey) {
    ribbonItems = ribbonHit.value
  } else {
    ribbonItems = layoutRibbonMilestones(filteredRibbon, layoutWidth, count)
    cache.trendRibbonItems = { key: ribbonLayoutKey, value: ribbonItems }
  }

  const selectedID = selectedIDOf(base, uiState)
  const selectedStep = selectedStepOf(base, selectedID)
  const selected = trendSelectedOf(trendBase, selectedID, selectedStep, uiState.granularity)
  const active = trendActiveOf(trendBase, selected, uiState.trendHover)
  const activeIndex = active === undefined ? -1 : (trendBase.index.get(active.id) ?? -1)
  const activeDelta = activeIndex >= 0 ? trendBase.deltas[activeIndex] : undefined
  const activeNet =
    activeDelta === undefined
      ? 0
      : CATEGORY_ORDER.reduce((sum, category) => sum + activeDelta[category], 0)
  const activeStep = active === undefined ? undefined : base.stepByID.get(active.id)
  const cacheRate = active !== undefined && activeStep !== undefined ? percent2(activeStep.cacheRead, active.prompt) : "—"
  let brief: StepBrief | undefined
  let briefKey: string | undefined
  let briefStatus: "ready" | "pending" | "failed" | "idle" | undefined
  if (active !== undefined) {
    brief = ensureStepBrief(r.env, r.ds, active.id)
    briefStatus = brief !== undefined ? "ready" : stepBriefStatusOf(r.ds, active.id)
    briefKey = `${active.id}:${briefStatus}:${stepBriefVersionOf(r.ds, active.id)}`
  }

  const hoveredBucketRow = cache.trendBucketHover as string | undefined
  const selectedRibbonIndex = selected === undefined ? undefined : trendBase.index.get(selected.id)
  const selectedBucket =
    selectedRibbonIndex === undefined
      ? undefined
      : ribbonItems.find((item) => selectedRibbonIndex >= item.index && selectedRibbonIndex <= item.to)
  const hoveredBucket =
    hoveredBucketRow === undefined ? undefined : ribbonItems.find((item) => item.rowID === hoveredBucketRow)
  const hoveredRowIndex = uiState.trendHover === undefined ? undefined : trendBase.index.get(uiState.trendHover)
  const previewBucket =
    hoveredRowIndex === undefined
      ? undefined
      : ribbonItems.find((item) => hoveredRowIndex >= item.index && hoveredRowIndex <= item.to)
  const activeBucket = hoveredBucket ?? selectedBucket
  let bucketDetail: RibbonItem | undefined
  if (activeBucket !== undefined && activeBucket.to > activeBucket.index) {
    if (hoveredBucket !== undefined) bucketDetail = activeBucket
    else if (selected?.id === activeBucket.rowID && active?.id === activeBucket.rowID) bucketDetail = activeBucket
  }
  const detailMilestones =
    bucketDetail !== undefined
      ? bucketDetail.group
      : active === undefined
        ? undefined
        : filteredMilestones.get(active.id)
  const hiddenFlagCount =
    filter.size === 0 || active === undefined
      ? 0
      : (trendBase.milestones.get(active.id)?.flags.filter((flag) => !filter.has(flag.kind)).length ?? 0)
  const activeBucketSpan = bucketSpanOf(activeBucket, count)
  const previewBucketSpan =
    previewBucket !== undefined && activeBucket?.rowID !== previewBucket.rowID
      ? bucketSpanOf(previewBucket, count)
      : undefined

  const renderFrom = overview ? 0 : view.render.from
  const renderTo = overview ? count - 1 : view.render.to
  const renderCount = renderFrom <= renderTo ? renderTo - renderFrom + 1 : 0
  const windowWidth = Math.max(1, renderCount * TREND_PITCH - TREND_GAP)
  const surfaceWidth = Math.max(paneWidth, windowWidth)
  const pinLeft = overview || scroll === undefined ? 0 : renderFrom * TREND_PITCH - scroll.left

  const flagLeads = new Map<number, MilestoneKind>()
  const stepTicks: number[] = []
  if (!overview) {
    for (let index = renderFrom; index <= renderTo; index++) {
      const row = trendBase.rows[index]
      if (row === undefined) continue
      const group = filteredMilestones.get(row.id)
      if (group !== undefined) flagLeads.set(index, group.lead)
      if (stepTickOf(uiState.granularity, index) !== undefined) stepTicks.push(index)
    }
  }
  const durationLines =
    !overview && uiState.trendDuration
      ? durationPolylinesInRange(
          trendBase.rows,
          view.maxDuration,
          renderFrom,
          renderTo,
          renderFrom,
          TREND_TOP,
        )
      : []

  let normalImage: SvgImageState | undefined
  let overviewImage: SvgImageState | undefined
  let transparentImage: SvgImageState | undefined
  let normalKey: string | undefined
  let overviewKey: string | undefined
  if (count > 0 && !overview) {
    const layoutKey = [
      viewKey,
      uiState.granularity,
      uiState.trendDuration ? 1 : 0,
      filterKey,
      r.palette.inkHex,
      renderFrom,
      renderTo,
      surfaceWidth,
    ].join("|")
    let built = cache.trendNormalSvg as { key: string; svg: string; content: string } | undefined
    if (built === undefined || built.key !== layoutKey) {
      const svg = buildTrendBarsSvg({
        rows: trendBase.rows,
        deltas: trendBase.deltas,
        from: renderFrom,
        to: renderTo,
        width: surfaceWidth,
        mode: uiState.trendMode,
        maxTotal: view.maxima.maxTotal,
        maxUp: view.maxima.maxUp,
        maxDown: view.maxima.maxDown,
        durationLines,
        flagLeads,
        stepTicks,
        ink: r.palette.inkHex,
        top: TREND_TOP,
        height: TREND_HEIGHT,
      })
      built = { key: layoutKey, svg, content: svgContentKeyOf(svg) }
      cache.trendNormalSvg = built
    }
    normalKey = built.content
    normalImage = resolveSvgImage(r, "trend-normal", normalKey, () => built.svg)
    if (scroll !== undefined && scroll.contentWidth > scroll.paneWidth + 0.5) {
      transparentImage = resolveTransparentImage(r)
    }
  } else if (count > 0 && overview) {
    const markerSig = ribbonItems
      .map((item) =>
        `${item.index}:${item.to}:${item.x.toFixed(3)}:${item.rowID}:${item.maxIcons}:${item.align ?? ""}:${item.group.lead}:${item.group.flags.map((flag) => `${flag.kind}${flag.count}`).join(",")}`,
      )
      .join(";")
    const overviewLayoutKey = [
      viewKey,
      uiState.granularity,
      filterKey,
      uiState.trendRibbonCat ?? "-",
      markerSig,
      r.palette.inkHex,
    ].join("|")
    let built = cache.trendOverviewSvg as { key: string; svg: string; content: string } | undefined
    if (built === undefined || built.key !== overviewLayoutKey) {
      const markers = ribbonItems.map((item) => ({
        x: item.x,
        color: MILESTONE_COLOR[item.group.lead],
      }))
      const svg = buildTrendRibbonSvg({
        polygons: view.ribbon.polygons,
        markers,
        focusCat: uiState.trendRibbonCat,
        ink: r.palette.inkHex,
        viewX: 0,
        viewW: 1000,
        pixelWidth: 1000,
        height: TREND_HEIGHT,
      })
      built = { key: overviewLayoutKey, svg, content: svgContentKeyOf(svg) }
      cache.trendOverviewSvg = built
    }
    overviewKey = built.content
    overviewImage = resolveSvgImage(r, "trend-overview", overviewKey, () => built.svg)
    if (viewport.maxPan > 0.5) transparentImage = resolveTransparentImage(r)
  }

  return {
    r,
    base,
    trendBase,
    timingBase,
    maps,
    baseKey,
    viewKey,
    cardWidth,
    paneWidth,
    overview,
    view,
    filter,
    filterKey,
    filteredMilestones,
    filteredRibbon,
    ribbonItems,
    flagged,
    selected,
    active,
    activeIndex,
    activeDelta,
    activeNet,
    activeStep,
    cacheRate,
    brief,
    briefKey,
    briefStatus,
    scroll,
    renderFrom,
    renderTo,
    surfaceWidth,
    pinLeft,
    zoom: viewport.zoom,
    panX: viewport.panX,
    maxPan: viewport.maxPan,
    maxZoom: viewport.maxZoom,
    contentWidthPx: viewport.contentWidth,
    hoveredBucketRow,
    selectedRibbonIndex,
    selectedBucket,
    hoveredBucket,
    previewBucket,
    activeBucket,
    bucketDetail,
    detailMilestones,
    hiddenFlagCount,
    activeBucketSpan,
    previewBucketSpan,
    flagLeads,
    stepTicks,
    durationLines,
    normalImage,
    overviewImage,
    transparentImage,
    normalKey,
    overviewKey,
  }
}

function trendNoteNode(prep: TrendPrep): any {
  const { r, base, trendBase } = prep
  const t = r.env.T
  const uiState = r.ui
  const children: any[] = [
    Muted(r, t("trend.counts", { turns: String(base.turnCount), steps: historyPartialOf(r) ? "…" : String(base.steps.length) }), { size: 11 }),
    Muted(r, t("trend.hint"), { size: 11 }),
  ]
  if (trendBase.missingCount > 0) {
    children.push(Warn(r, t("trend.headerMissingCount", { n: String(trendBase.missingCount) }), { size: 11 }))
  }
  if (prep.filter.size > 0) {
    const labels = trendBase.milestoneKinds
      .filter((kind) => prep.filter.has(kind))
      .map((kind) => milestoneKindLabelOf(t, kind))
      .join(" · ")
    children.push(
      ui.row(
        { key: "filter-status", gap: 4, align: "center", px: 4, radius: 4, fill: hex(r, r.palette.fill8) },
        kids(
          ui.text(t("trend.filterActive", { kinds: labels }), {
            size: 11,
            color: r.palette.textBase,
            opacity: 0.62,
            noWrap: true,
          }),
          ui.row(
            {
              key: "filter-clear",
              role: "button",
              label: t("trend.clearFilter"),
              help: t("trend.clearFilter"),
              focusable: true,
              cursor: "pointer",
              px: 2,
              radius: 3,
              align: "center",
              justify: "center",
              hover: hex(r, r.palette.fill14),
              onPress: handler(r, () => setMilestoneFilter(r, new Set())),
            },
            [ui.text("×", { size: 12, color: r.palette.textBase, opacity: 0.6, noWrap: true })],
          ),
        ),
      ),
    )
  }
  if (prep.flagged.length > 0) {
    const active = prep.active
    const activePosition = active === undefined ? -1 : (trendBase.index.get(active.id) ?? -1)
    const flagIndexAt = (id: string) => trendBase.index.get(id) ?? -1
    const current = prep.flagged.indexOf(active?.id ?? "")
    const prevDisabled = !prep.flagged.some((id) => flagIndexAt(id) < activePosition)
    const nextDisabled = !prep.flagged.some((id) => flagIndexAt(id) > activePosition)
    const jump = (direction: -1 | 1) => {
      if (direction < 0 && prevDisabled) return
      if (direction > 0 && nextDisabled) return
      let target: string | undefined
      if (direction > 0) {
        target = prep.flagged.find((id) => flagIndexAt(id) > activePosition)
      } else {
        for (let index = prep.flagged.length - 1; index >= 0; index--) {
          const id = prep.flagged[index]
          if (flagIndexAt(id) < activePosition) {
            target = id
            break
          }
        }
      }
      if (target !== undefined) selectStep(r, base, target)
    }
    const position = `${current < 0 ? "–" : String(current + 1)}/${String(prep.flagged.length)}`
    children.push(ui.spacer())
    children.push(
      ui.row(
        { key: "flag-nav", gap: 2, align: "center" },
        kids(
          flagNavButton(r, "prev-flag", "‹", t("trend.prevFlag"), prevDisabled, () => jump(-1)),
          ui.text(position, { size: 11, color: r.palette.textBase, opacity: 0.45, noWrap: true, tabular: true }),
          flagNavButton(r, "next-flag", "›", t("trend.nextFlag"), nextDisabled, () => jump(1)),
        ),
      ),
    )
  }
  void uiState
  return ui.row({ key: "trend-note", w: "full", gap: 8, align: "center", wrap: true }, kids(...children))
}

function trendLegendNode(prep: TrendPrep): any {
  const { r, trendBase } = prep
  const t = r.env.T
  const uiState = r.ui
  const legend = uiState.trendMode === "delta" ? trendBase.deltaCategories : trendBase.categories
  if (legend.length === 0 && !uiState.trendDuration) return null
  const items: any[] = legend.map((category) =>
    ui.row(
      {
        key: `legend:${category}`,
        role: "button",
        label: t(`category.${category}`),
        help: t(`category.${category}`),
        focusable: true,
        cursor: "pointer",
        gap: 6,
        align: "center",
        minW: 0,
        px: 4,
        py: 1,
        radius: 5,
        hover: hex(r, r.palette.fill7),
        hoverTransition: r.reducedMotion ? "instant" : 0.12,
        onPress: handler(r, () => openBrowserGroup(r, category)),
      },
      kids(
        Dot(r, CATEGORY_COLOR[category]),
        ui.text(t(`category.${category}`), {
          size: 12,
          color: r.palette.textBase,
          truncate: true,
          grow: 1,
          minW: 0,
        }),
      ),
    ),
  )
  if (uiState.trendDuration) {
    items.push(
      ui.row(
        { key: "legend:duration", gap: 6, align: "center", px: 4, py: 1 },
        kids(
          ui.box({ w: 14, h: 2, radius: 1, fill: hex(r, TREND_DURATION_COLOR), shrink: false }, []),
          ui.text(t("trend.duration"), { size: 12, color: r.palette.textBase, truncate: true }),
        ),
      ),
    )
  }
  return ui.box({ key: "trend-legend", w: "full", cols: 2, gap: 4 }, items)
}

function milestoneLegendNode(prep: TrendPrep): any {
  const { r, trendBase, filter } = prep
  const t = r.env.T
  if (trendBase.milestoneKinds.length === 0) return null
  const filtering = filter.size > 0
  const items: any[] = [
    ui.text(t("milestone.legend"), {
      key: "milestone-legend-label",
      size: 11,
      color: r.palette.textBase,
      opacity: 0.45,
      noWrap: true,
    }),
  ]
  for (const kind of trendBase.milestoneKinds) {
    const label = milestoneKindLabelOf(t, kind)
    const color = MILESTONE_COLOR[kind]
    const on = !filtering || filter.has(kind)
    items.push(
      ui.row(
        {
          key: `milestone-kind:${kind}`,
          role: "button",
          label,
          help: t("trend.filterKind", { kind: label }),
          focusable: true,
          cursor: "pointer",
          gap: 6,
          align: "center",
          minW: 0,
          px: 4,
          py: 1,
          radius: 5,
          fill: filtering && on ? hex(r, r.palette.colorAlpha(color, 0.13)) : undefined,
          border: filtering && on ? hex(r, r.palette.colorAlpha(color, 0.38)) : undefined,
          borderWidth: filtering && on ? 1 : undefined,
          opacity: on ? 1 : 0.32,
          hover: hex(r, r.palette.fill7),
          hoverTransition: r.reducedMotion ? "instant" : 0.12,
          onPress: handler(r, () => {
            const next = new Set(filter)
            if (next.has(kind)) next.delete(kind)
            else next.add(kind)
            setMilestoneFilter(r, next)
          }),
        },
        kids(
          ui.text(MILESTONE_GLYPH[kind], {
            size: 11,
            color: hex(r, color),
            w: 12,
            textAlign: "center",
            noWrap: true,
          }),
          ui.text(label, { size: 12, color: r.palette.textBase, truncate: true, grow: 1, minW: 0 }),
        ),
      ),
    )
  }
  if (filtering) {
    items.push(
      ui.row(
        {
          key: "milestone-reset",
          role: "button",
          label: t("trend.allKinds"),
          help: t("trend.clearFilter"),
          focusable: true,
          cursor: "pointer",
          gap: 6,
          align: "center",
          px: 4,
          py: 1,
          radius: 5,
          opacity: 0.7,
          hover: hex(r, r.palette.fill7),
          onPress: handler(r, () => setMilestoneFilter(r, new Set())),
        },
        kids(
          ui.text("×", { size: 12, color: r.palette.textBase, opacity: 0.7, noWrap: true }),
          ui.text(t("trend.allKinds"), { size: 12, color: r.palette.textBase, truncate: true }),
        ),
      ),
    )
  }
  return ui.row({ key: "milestone-legend", w: "full", gap: 6, align: "center", wrap: true }, items)
}

function briefChip(r: RenderCtx, entry: StepBriefEntry, onClick: () => void): any {
  return ui.row(
    {
      key: `brief:${entry.id}`,
      role: "button",
      focusable: true,
      label: `${entry.name} ${entry.preview}`,
      help: entry.preview,
      cursor: "pointer",
      gap: 4,
      align: "end",
      maxW: 280,
      px: 6,
      py: 1,
      radius: 999,
      fill: hex(r, r.palette.fill7),
      hover: hex(r, r.palette.fill14),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      shrink: false,
      onPress: handler(r, onClick),
    },
    kids(
      ui.text(entry.name, { size: 10, color: r.palette.textBase, opacity: 0.55, noWrap: true }),
      ui.text(entry.preview, { size: 11, color: r.palette.textBase, truncate: true, maxW: 240 }),
    ),
  )
}

function briefRowNode(r: RenderCtx, label: string, body: any[]): any {
  return ui.row(
    { w: "full", gap: 8, align: "center", h: 22, clip: true },
    kids(
      ui.text(label.toUpperCase(), {
        size: 10,
        weight: "semibold",
        tracking: 0.4,
        color: r.palette.textBase,
        opacity: 0.5,
        w: 64,
        shrink: false,
        noWrap: true,
      }),
      ui.row({ gap: 4, align: "center", grow: 1, minW: 0, clip: true }, body),
    ),
  )
}

function briefShell(r: RenderCtx, rows: any[]): any {
  return ui.col(
    {
      key: "trend-brief",
      w: "full",
      gap: 3,
      pad: 6,
      px: 8,
      radius: 6,
      border: hex(r, r.palette.alpha(0.10)),
      borderWidth: 1,
    },
    rows,
  )
}

function trendBriefNode(prep: TrendPrep): any {
  const { r, base, brief, briefStatus, active } = prep
  if (active === undefined) return null
  const t = r.env.T
  const stepID = active.id
  if (brief === undefined || briefStatus === "failed" || briefStatus === "idle" || briefStatus === "pending") {
    if (briefStatus === "failed") {
      return briefShell(r, [
        ErrorNotice(r, {
          key: "trend-brief-error",
          text: t("loadFailed"),
          onRetry: () => retryStepBrief(r.env, r.ds, stepID),
        }),
      ])
    }
    return briefShell(r, [Muted(r, t("loading"), { size: 11 })])
  }
  const row = (label: string, body: any[]) => briefRowNode(r, label, body)
  const rows: any[] = []
  rows.push(
    row(t("trend.brief.user"), [
      brief.opener !== undefined
        ? briefChip(r, brief.opener, () => focusBrief(r, base, brief.opener!, stepID, false))
        : Faint(r, t("trend.brief.none")),
    ]),
  )
  const inputChips: any[] = []
  if (brief.inputs.length > 0) {
    for (const entry of brief.inputs.slice(0, 6)) {
      inputChips.push(briefChip(r, entry, () => focusBrief(r, base, entry, stepID, false)))
    }
    if (brief.inputs.length > 6) inputChips.push(Faint(r, `+${String(brief.inputs.length - 6)}`))
  } else {
    inputChips.push(Faint(r, t("trend.brief.noInputs")))
  }
  rows.push(row(t("trend.brief.in"), inputChips))
  const responseChips: any[] = []
  if (brief.response.length > 0) {
    for (const entry of brief.response.slice(0, 6)) {
      responseChips.push(briefChip(r, entry, () => focusBrief(r, base, entry, stepID, true)))
    }
    if (brief.response.length > 6) responseChips.push(Faint(r, `+${String(brief.response.length - 6)}`))
  } else {
    responseChips.push(Faint(r, t("trend.brief.noResponse")))
  }
  rows.push(row(t("trend.brief.response"), responseChips))
  return briefShell(r, rows)
}

function trendDetailNode(prep: TrendPrep): any {
  const { r, base, trendBase, active, activeDelta, activeNet, activeStep, cacheRate, bucketDetail, detailMilestones } = prep
  if (active === undefined) return null
  const t = r.env.T
  const uiState = r.ui
  const meta: any[] = []
  if (bucketDetail !== undefined) {
    meta.push(Faint(r, t("trend.bucketRep"), { size: 11 }))
  }
  meta.push(
    ui.text(trendRowLabel(t, active, base.turnStepCounts), {
      size: 11,
      weight: "semibold",
      color: r.palette.textBase,
      noWrap: true,
    }),
  )
  if (bucketDetail !== undefined) {
    meta.push(
      Faint(r, t("trend.bucketRange", { range: bucketRangeText(t, trendBase, uiState.granularity, bucketDetail) }), {
        size: 11,
      }),
    )
  }
  meta.push(Faint(r, clock(active.at), { size: 11 }))
  meta.push(ui.text(t("trend.estimated", { value: fmt(active.total) }), { size: 11, color: r.palette.textBase }))
  if (uiState.trendMode === "delta") {
    meta.push(
      ui.text(`${activeNet >= 0 ? "+" : ""}${fmt(activeNet)}`, {
        size: 11,
        weight: "semibold",
        color: hex(r, activeNet >= 0 ? r.palette.good : r.palette.bad),
        tabular: true,
      }),
    )
  }
  meta.push(Faint(r, span(active.duration), { size: 11 }))
  if (active.wait > 0) meta.push(Faint(r, t("timing.questionExcluded", { value: span(active.wait) }), { size: 11 }))
  if (active.delegation > 0) {
    meta.push(Faint(r, t("timing.delegationExcluded", { value: span(active.delegation) }), { size: 11 }))
  }
  if (active.headerMissing) {
    meta.push(Warn(r, t("trend.headerMissing"), { size: 11 }))
  }
  const children: any[] = [ui.row({ w: "full", gap: 8, align: "center", wrap: true }, kids(...meta))]
  if (detailMilestones !== undefined) {
    children.push(
      ui.col(
        { key: "detail-milestones", w: "full", gap: 2 },
        detailMilestones.flags.map((flag) => {
          const detail = milestoneFlagDetailOf(t, flag)
          return ui.row(
            {
              key: `detail-flag:${flag.kind}`,
              gap: 6,
              align: "end",
              minW: 0,
              help: milestoneFlagTitleOf(t, flag),
            },
            kids(
              ui.text(MILESTONE_GLYPH[flag.kind], {
                size: 11,
                color: hex(r, MILESTONE_COLOR[flag.kind]),
                w: 12,
                textAlign: "center",
                noWrap: true,
              }),
              ui.text(milestoneKindLabelOf(t, flag.kind), {
                size: 11,
                color: r.palette.textBase,
                opacity: 0.65,
                noWrap: true,
                shrink: false,
              }),
              detail !== ""
                ? ui.text(detail, {
                    size: 11,
                    color: r.palette.textBase,
                    opacity: 0.85,
                    truncate: true,
                    grow: 1,
                    minW: 0,
                  })
                : null,
              flag.count > 1
                ? ui.text(`×${flag.count}`, {
                    size: 11,
                    color: r.palette.textBase,
                    opacity: 0.55,
                    tabular: true,
                    noWrap: true,
                  })
                : null,
            ),
          )
        }),
      ),
    )
  }
  if (prep.hiddenFlagCount > 0) {
    children.push(
      Muted(r, t("trend.hiddenFlags", { n: String(prep.hiddenFlagCount) }), {
        size: 11,
      }),
    )
  }
  const cacheHints: string[] = []
  if (activeStep !== undefined) {
    cacheHints.push(t("trend.cache", { read: fmt(activeStep.cacheRead), write: fmt(activeStep.cacheWrite) }))
  }
  children.push(
    ui.row(
      { w: "full", gap: 6, wrap: true },
      kids(
        heroBlock(r, t("trend.input"), fmt(active.prompt)),
        heroBlock(r, t("trend.output"), fmt(active.output)),
        heroBlock(r, t("trend.cacheRate"), cacheRate, cacheHints),
      ),
    ),
  )
  if (uiState.trendMode === "delta") {
    const chips = CATEGORY_ORDER.filter((category) => (activeDelta?.[category] ?? 0) !== 0).map((category) => {
      const value = activeDelta?.[category] ?? 0
      return chipNode(
        r,
        CATEGORY_COLOR[category],
        t(`category.${category}`),
        `${value > 0 ? "+" : ""}${fmt(value)}`,
        hex(r, value > 0 ? r.palette.good : r.palette.bad),
      )
    })
    children.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, chips))
  } else {
    const chips = CATEGORY_ORDER.filter((category) => active.byCategory[category] > 0).map((category) =>
      ui.row(
        { key: `chip:${category}`, gap: 5, px: 8, py: 2, radius: 999, fill: hex(r, r.palette.fill7), align: "center", shrink: false },
        kids(
          Dot(r, CATEGORY_COLOR[category]),
          ui.text(t(`category.${category}`), { size: 11, color: r.palette.textBase, opacity: 0.68, noWrap: true }),
          ui.text(fmt(active.byCategory[category]), {
            size: 11,
            weight: "semibold",
            color: r.palette.textBase,
            tabular: true,
            noWrap: true,
          }),
          ui.text(percent(active.byCategory[category], active.total), {
            size: 11,
            color: r.palette.textBase,
            opacity: 0.68,
            tabular: true,
            noWrap: true,
          }),
        ),
      ),
    )
    children.push(ui.row({ w: "full", gap: 6, align: "center", wrap: true }, chips))
  }
  return ui.col(
    {
      key: `trend-detail:${active.id}`,
      w: "full",
      h: 152,
      scrollY: true,
      gap: 4,
      pad: 6,
      px: 8,
      radius: 6,
      border: hex(r, r.palette.alpha(0.10)),
      borderWidth: 1,
    },
    children,
  )
}

function normalTrendChartNode(prep: TrendPrep): any {
  const { r, base, trendBase, timingBase, maps, selected, active, scroll, view, filteredMilestones } = prep
  if (scroll === undefined) return null
  const t = r.env.T
  const uiState = r.ui
  const cache = cacheOf(r)
  const rows = trendBase.rows
  const deltas = trendBase.deltas
  const count = rows.length
  const from = prep.renderFrom
  const to = prep.renderTo
  const scrollLeft = scroll.left
  const paneWidth = prep.paneWidth
  const surfaceWidth = prep.surfaceWidth
  const pinLeft = prep.pinLeft
  const image = prep.normalImage

  const plotX = (index: number) => index * TREND_PITCH - scrollLeft
  const indexAtEvent = (event: any): number | undefined => {
    if (event === undefined || event === null) return undefined
    if (event.inside === false) return undefined
    if (typeof event.ny === "number") {
      const y = event.ny * CANVAS_H
      if (y < TREND_TOP) return undefined
    }
    const nx = typeof event.nx === "number" ? clamp(event.nx, 0, 1) : 0
    const localX = nx * surfaceWidth
    const contentX = from * TREND_PITCH + localX
    const index = Math.floor(contentX / TREND_PITCH)
    if (index < 0 || index >= count || index < from || index > to) return undefined
    return index
  }
  const paneXAtEvent = (event: any): number => {
    const nx = typeof event?.nx === "number" ? clamp(event.nx, 0, 1) : 0
    return pinLeft + nx * surfaceWidth
  }

  const onPointerDown = (event: any) => {
    if (event?.button !== undefined && event.button !== "left" && event.button !== "none") return
    cache.trendDrag = {
      startPaneX: paneXAtEvent(event),
      startLeft: scrollLeft,
      moved: false,
    }
  }
  const onPointerMove = (event: any) => {
    const drag = cache.trendDrag as { startPaneX: number; startLeft: number; moved: boolean } | undefined
    const buttons = event?.buttons
    if (drag !== undefined && (buttons === undefined || (buttons & 1) !== 0)) {
      const dx = paneXAtEvent(event) - drag.startPaneX
      if (Math.abs(dx) > 3) drag.moved = true
      if (drag.moved) {
        const next = clamp(drag.startLeft - dx, 0, scroll.maxLeft)
        if (next !== scrollLeft) {
          r.env.memory(r.sessionId).trendLeft = next
          commitUi(r)
        }
        return
      }
    }
    const index = indexAtEvent(event)
    if (index === undefined) {
      if (r.ui.trendHover !== undefined) applyTrendHover(r, base, trendBase, timingBase, maps, undefined)
      return
    }
    const row = rows[index]
    if (row !== undefined) applyTrendHover(r, base, trendBase, timingBase, maps, row.id)
  }
  const onPointerUp = (event: any) => {
    const drag = cache.trendDrag as { startPaneX: number; startLeft: number; moved: boolean } | undefined
    if (drag === undefined) return
    cache.trendDrag = undefined
    if (drag.moved) return
    const index = indexAtEvent(event)
    if (index === undefined) return
    const row = rows[index]
    if (row === undefined) return
    let category: Category | undefined
    if (typeof event?.ny === "number") {
      const plotY = event.ny * CANVAS_H - TREND_TOP
      category = categoryAtTrendPoint(
        row,
        deltas[index],
        uiState.trendMode,
        view.maxima.maxTotal,
        view.maxima.maxUp,
        view.maxima.maxDown,
        plotY,
      )
    }
    if (uiState.trendHover !== row.id) applyTrendHover(r, base, trendBase, timingBase, maps, row.id, false)
    selectStep(r, base, row.id, category)
  }
  const onKeyDown = (event: any) => {
    const key = String(event?.key ?? "")
    const activeRow = trendActiveOf(trendBase, selected, uiState.trendHover)
    const current = activeRow === undefined ? -1 : (trendBase.index.get(activeRow.id) ?? -1)
    if (key === "Enter" || key === " " || key === "Space") {
      if (activeRow !== undefined) selectStep(r, base, activeRow.id)
      return
    }
    let target: number | undefined
    if (key === "ArrowLeft") target = current < 0 ? count - 1 : current - 1
    else if (key === "ArrowRight") target = current < 0 ? 0 : current + 1
    else if (key === "Home") target = 0
    else if (key === "End") target = count - 1
    else return
    if (target === undefined || target < 0 || target >= count) return
    const row = rows[target]
    if (row === undefined) return
    const revealed = revealTrendIndex(r, base, trendBase, target)
    const changed = applyTrendHover(r, base, trendBase, timingBase, maps, row.id, false)
    if (revealed || changed) commitUi(r)
  }

  const overlays: any[] = []
  for (let index = from; index <= to; index++) {
    const row = rows[index]
    if (row === undefined) continue
    const x = plotX(index)
    if (uiState.trendHover === row.id || selected?.id === row.id) {
      overlays.push(
        ui.box({
          key: `bar-active:${row.id}`,
          pin: { left: x, top: TREND_TOP },
          w: TREND_BAR,
          h: TREND_HEIGHT,
          radius: 3,
          fill: hex(r, r.palette.alpha(0.08)),
          border: hex(r, r.palette.alpha(0.55)),
          borderWidth: 1,
        }),
      )
    }
    const group = filteredMilestones.get(row.id)
    if (row.afterCompaction && group === undefined) {
      overlays.push(
        ui.text("✂", {
          key: `compact:${row.id}`,
          pin: { left: x + 1, top: 21 },
          size: 10,
          color: r.palette.textBase,
          opacity: 0.55,
          noWrap: true,
        }),
      )
    }
    if (group !== undefined) {
      const label = trendRowLabel(t, row, base.turnStepCounts)
      const color = MILESTONE_COLOR[group.lead]
      const isSelected = selected?.id === row.id
      const isActive = uiState.trendHover === row.id || isSelected
      const meta = [`≈${fmt(row.total)} tokens`, row.duration === undefined ? undefined : span(row.duration)]
        .filter((part): part is string => part !== undefined)
        .join(" · ")
      const tip = flagTipContent(r, label, meta, flagTipRowsOf(t, group), undefined, t("trend.openFlag"))
      const badge =
        group.flags.length > 1
          ? `+${Math.min(9, group.flags.length - 1)}`
          : group.flags[0] !== undefined && group.flags[0].count > 1
            ? group.flags[0].count > 9
              ? "9+"
              : String(group.flags[0].count)
            : undefined
      const flagNode = ui.box(
        {
          key: `flag-trigger:${row.id}`,
          w: 17,
          h: 17,
          radius: 3,
          border: hex(r, r.palette.colorAlpha(color, isActive ? 1 : 0.55)),
          borderWidth: isSelected ? 1.5 : 1,
          fill: hex(r, r.palette.colorAlpha(color, isSelected ? 0.30 : isActive ? 0.26 : 0.14)),
          align: "center",
          justify: "center",
          role: "button",
          focusable: true,
          cursor: "pointer",
          label: `${label} · ${milestoneSummaryOf(t, group)}`,
          hover: hex(r, r.palette.fill14),
          hoverTransition: r.reducedMotion ? "instant" : 0.12,
          onPress: handler(r, () => selectStep(r, base, row.id)),
          onHover: handler(r, (ev: any) => {
            if (ev?.entered === true) applyTrendHover(r, base, trendBase, timingBase, maps, row.id)
            else if (ev?.entered === false) {
              if (r.ui.trendHover === row.id) applyTrendHover(r, base, trendBase, timingBase, maps, undefined)
            }
          }),
        },
        kids(
          ui.text(MILESTONE_GLYPH[group.lead], {
            size: 10,
            color: hex(r, color),
            noWrap: true,
          }),
          badge !== undefined
            ? ui.text(badge, {
                pin: { right: 1, bottom: 0 },
                size: group.flags.length > 1 ? 6 : 7,
                weight: "bold",
                color: hex(r, color),
                opacity: 0.9,
                noWrap: true,
                tabular: true,
              })
            : null,
        ),
      )
      overlays.push(
        ui.tooltip(
          {
            key: `flag-tip:${row.id}`,
            pin: { left: x + TREND_BAR / 2 - 8.5, top: 1 },
            side: "top",
            align: "center",
            gap: 6,
          },
          [flagNode, tip],
        ),
      )
    }
    const tick = stepTickOf(uiState.granularity, index)
    if (tick !== undefined && !historyPartialOf(r)) {
      overlays.push(stepTickLabelNode(r, x + TREND_BAR - 1, String(tick), 20))
    }
  }

  const surface = ui.surface(
    {
      key: "trend-surface",
      pin: { left: pinLeft, top: 0 },
      w: surfaceWidth,
      h: CANVAS_H,
      image: image?.id,
      fit: "fill",
      focusable: true,
      role: "img",
      cursor: "pointer",
      label: t("trend.title"),
      onPointerDown: handler(r, onPointerDown),
      onPointerMove: handler(r, onPointerMove),
      onPointerUp: handler(r, onPointerUp),
      onKeyDown: handler(r, onKeyDown),
    },
    undefined,
  )

  const plot = ui.box(
    {
      key: "trend-plot",
      w: "full",
      h: CANVAS_H,
      clip: true,
      cursor: "pointer",
      onHover: handler(r, (event: any) => {
        if (event?.entered === false) applyTrendHover(r, base, trendBase, timingBase, maps, undefined)
      }),
    },
    kids(surface, overlays),
  )

  const axis = ui.col(
    { key: "trend-axis", w: TREND_AXIS_W, h: TREND_HEIGHT, mt: TREND_TOP, gap: 0, justify: "between", align: "end", shrink: false },
    view.axisLabels.map((label, index) =>
      ui.text(label, {
        key: `axis-${index}`,
        size: 10,
        color: r.palette.textBase,
        opacity: 0.4,
        tabular: true,
        noWrap: true,
        textAlign: "end",
        w: "full",
      }),
    ),
  )
  const durationAxis = uiState.trendDuration
    ? ui.col(
        {
          key: "trend-duration-axis",
          w: DURATION_AXIS_W,
          h: TREND_HEIGHT,
          mt: TREND_TOP,
          gap: 0,
          justify: "between",
          align: "start",
          shrink: false,
        },
        view.durationLabels.map((label, index) =>
          ui.text(label, {
            key: `duration-label-${index}`,
            size: 10,
            color: r.palette.textBase,
            opacity: 0.4,
            tabular: true,
            noWrap: true,
            textAlign: "start",
            w: "full",
          }),
        ),
      )
    : null

  const turns: any[] = []
  const groups = trendBase.groups
  const visibleGroups = groups.filter((group) => {
    const x = plotX(group.from)
    const width = group.count * TREND_PITCH - TREND_GAP
    return x + width > -TREND_PITCH && x < paneWidth + TREND_PITCH
  })
  for (const group of visibleGroups) {
    const groupIndex = groups.indexOf(group)
    const x = plotX(group.from)
    const width = Math.max(1, group.count * TREND_PITCH - TREND_GAP)
    const title = t("trend.turnLabel", {
      turn: String(group.turn),
      steps: String(base.turnStepCounts.get(group.turn) ?? group.count),
    })
    const activeTurn = active?.turn === group.turn
    turns.push(
      ui.box(
        {
          key: `turn:${group.turn}:${group.from}`,
          pin: { left: x, top: 0 },
          w: width,
          h: 18,
          align: "center",
          justify: "center",
          role: "button",
          focusable: true,
          cursor: "pointer",
          label: title,
          help: title,
          fill: hex(r, r.palette.alpha(groupIndex % 2 === 0 ? 0.10 : 0.22)),
          hover: hex(r, r.palette.fill14),
          hoverTransition: r.reducedMotion ? "instant" : 0.12,
          opacity: activeTurn ? 1 : 0.5,
          onPress: handler(r, () => selectStep(r, base, group.id)),
          onHover: handler(r, (event: any) => {
            if (event?.entered === true) applyTrendHover(r, base, trendBase, timingBase, maps, group.id)
          }),
        },
        [
          ui.text(String(group.turn), {
            size: 10,
            weight: activeTurn ? "semibold" : "regular",
            color: r.palette.textBase,
            noWrap: true,
          }),
        ],
      ),
    )
  }
  const turnStrip = ui.frame(
    {
      key: "trend-turns",
      w: "full",
      h: 18,
      clip: true,
      focusGroup: true,
      direction: "box",
      onHover: handler(r, (event: any) => {
        if (event?.entered === false) applyTrendHover(r, base, trendBase, timingBase, maps, undefined)
      }),
    },
    turns,
  )

  const scrollbar = scroll.contentWidth > scroll.paneWidth + 0.5
    ? scrollbarNode(
        r,
        "trend",
        scroll.paneWidth,
        scroll.contentWidth,
        scroll.maxLeft,
        scrollLeft,
        prep.transparentImage,
        (nextLeft) => {
          r.env.memory(r.sessionId).trendLeft = nextLeft
        },
      )
    : null

  const paneColumn = ui.col({ key: "trend-pane", grow: 1, minW: 0, gap: 0 }, kids(plot, turnStrip, scrollbar))
  return ui.row(
    { key: "trend-normal", w: "full", gap: TREND_GAP_W, align: "start" },
    kids(axis, paneColumn, durationAxis),
  )
}

function scrollbarNode(
  r: RenderCtx,
  which: "trend" | "timing" | "trendOverview" | "timingOverview",
  paneWidth: number,
  contentWidth: number,
  maxLeft: number,
  left: number,
  transparent: SvgImageState | undefined,
  setLeft: (left: number) => void,
): any {
  const thumbWidth = Math.max(24, paneWidth * (paneWidth / Math.max(1, contentWidth)))
  const travel = Math.max(1, paneWidth - thumbWidth)
  const thumbX = maxLeft > 0 ? clamp((left / maxLeft) * travel, 0, travel) : 0
  const cache = cacheOf(r)
  const dragKey = `${which}ScrollbarDrag`
  const applyTrackX = (trackX: number, offset: number) => {
    const nextThumbX = clamp(trackX - offset, 0, travel)
    const nextLeft = clamp((nextThumbX / travel) * maxLeft, 0, maxLeft)
    if (Math.abs(nextLeft - left) < 0.01) return
    setLeft(nextLeft)
    commitUi(r)
  }
  const onPointerDown = (event: any) => {
    const nx = typeof event?.nx === "number" ? clamp(event.nx, 0, 1) : 0
    const trackX = nx * paneWidth
    const insideThumb = trackX >= thumbX && trackX <= thumbX + thumbWidth
    const offset = insideThumb ? trackX - thumbX : thumbWidth / 2
    cache[dragKey] = { offset }
    if (!insideThumb) applyTrackX(trackX, offset)
  }
  const onPointerMove = (event: any) => {
    const drag = cache[dragKey] as { offset: number } | undefined
    if (drag === undefined) return
    const buttons = event?.buttons
    if (buttons !== undefined && (buttons & 1) === 0) return
    const nx = typeof event?.nx === "number" ? clamp(event.nx, 0, 1) : 0
    applyTrackX(nx * paneWidth, drag.offset)
  }
  const onPointerUp = () => {
    cache[dragKey] = undefined
  }
  return ui.box(
    { key: `${which}-scrollbar`, w: "full", h: 8, mt: 2, radius: 4, fill: hex(r, r.palette.alpha(0.08)) },
    kids(
      ui.box({
        key: `${which}-thumb`,
        pin: { left: thumbX, top: 0 },
        w: thumbWidth,
        h: 8,
        radius: 4,
        fill: hex(r, r.palette.alpha(0.24)),
      }),
      ui.surface(
        {
          key: `${which}-scroll-track`,
          pin: { left: 0, top: 0 },
          w: "full",
          h: 8,
          image: transparent?.id,
          fit: "fill",
          focusable: false,
          cursor: "pointer",
          onPointerDown: handler(r, onPointerDown),
          onPointerMove: handler(r, onPointerMove),
          onPointerUp: handler(r, onPointerUp),
        },
        undefined,
      ),
    ),
  )
}

function overviewTrendNode(prep: TrendPrep): any {
  const { r, base, trendBase, timingBase, maps, view, active, ribbonItems } = prep
  const t = r.env.T
  const uiState = r.ui
  const cache = cacheOf(r)
  const count = trendBase.rows.length
  const paneWidth = prep.paneWidth
  const zoom = prep.zoom
  const panX = prep.panX
  const maxPan = prep.maxPan
  const contentWidth = prep.contentWidthPx
  const selectedIndex = prep.selectedRibbonIndex

  const indexAtFraction = (fraction: number): number =>
    clamp(Math.round(fraction * Math.max(0, count - 1)), 0, Math.max(0, count - 1))
  const contentFractionAtEvent = (event: any): number =>
    typeof event?.nx === "number" ? clamp(event.nx, 0, 1) : 0
  const paneXAtEvent = (event: any): number =>
    contentFractionAtEvent(event) * contentWidth - panX

  const categoryAt = (rowIndex: number, ny: number): Category | undefined => {
    const row = trendBase.rows[rowIndex]
    if (row === undefined) return undefined
    const total = Math.max(1, view.ribbon.max)
    const yFromBottom = clamp(1 - ny, 0, 1) * TREND_HEIGHT
    const delta = uiState.trendMode === "delta" ? trendBase.deltas[rowIndex] : undefined
    let acc = 0
    for (const category of CATEGORY_ORDER) {
      const value =
        uiState.trendMode === "delta"
          ? Math.max(0, delta?.[category] ?? 0)
          : row.byCategory[category]
      if (value <= 0) continue
      const h = (value / total) * TREND_HEIGHT
      if (yFromBottom <= acc + h) return category
      acc += h
    }
    return undefined
  }

  const onPointerDown = (event: any) => {
    if (event?.button !== undefined && event.button !== "left" && event.button !== "none") return
    cache.trendOverviewDrag = {
      startPaneX: paneXAtEvent(event),
      startPanX: panX,
      moved: false,
    }
  }
  const onPointerMove = (event: any) => {
    const drag = cache.trendOverviewDrag as { startPaneX: number; startPanX: number; moved: boolean } | undefined
    const buttons = event?.buttons
    if (drag !== undefined && (buttons === undefined || (buttons & 1) !== 0)) {
      const dx = paneXAtEvent(event) - drag.startPaneX
      if (Math.abs(dx) > 3) drag.moved = true
      if (drag.moved) {
        const nextPan = clamp(drag.startPanX - dx, 0, maxPan)
        if (nextPan !== panX) {
          uiState.trendPanX = nextPan
          commitUi(r)
        }
        return
      }
    }
    if (event?.inside === false) return
    const index = indexAtFraction(contentFractionAtEvent(event))
    const row = trendBase.rows[index]
    if (row === undefined) return
    let changed = false
    let category: Category | undefined
    if (typeof event?.ny === "number") category = categoryAt(index, clamp(event.ny, 0, 1))
    if (uiState.trendRibbonCat !== category) {
      uiState.trendRibbonCat = category
      changed = true
    }
    if (applyTrendHover(r, base, trendBase, timingBase, maps, row.id, false)) changed = true
    if (changed) commitUi(r)
  }
  const onPointerUp = (event: any) => {
    const drag = cache.trendOverviewDrag as { startPaneX: number; startPanX: number; moved: boolean } | undefined
    if (drag !== undefined) {
      cache.trendOverviewDrag = undefined
      if (drag.moved) return
    }
    const index = indexAtFraction(contentFractionAtEvent(event))
    const row = trendBase.rows[index]
    if (row !== undefined) selectStep(r, base, row.id)
  }
  const onLeave = () => {
    let changed = false
    if (uiState.trendRibbonCat !== undefined) {
      uiState.trendRibbonCat = undefined
      changed = true
    }
    if (applyTrendHover(r, base, trendBase, timingBase, maps, undefined, false)) changed = true
    if (changed) commitUi(r)
  }
  const onScroll = (event: any) => {
    const paneX = contentFractionAtEvent(event) * contentWidth - panX
    const pointerNx = clamp(paneX / Math.max(1, paneWidth), 0, 1)
    if (wheelZoomUpdate(r, event, paneWidth, count, "trendZoom", "trendPanX", pointerNx)) commitUi(r)
  }
  const onKeyDown = (event: any) => {
    const key = String(event?.key ?? "")
    if (key === "Enter" || key === " " || key === "Space") {
      if (active !== undefined) selectStep(r, base, active.id)
      return
    }
    const current = active === undefined ? -1 : (trendBase.index.get(active.id) ?? -1)
    let target: number | undefined
    if (key === "ArrowLeft") target = current < 0 ? count - 1 : current - 1
    else if (key === "ArrowRight") target = current < 0 ? 0 : current + 1
    else if (key === "Home") target = 0
    else if (key === "End") target = count - 1
    else return
    if (target === undefined || target < 0 || target >= count) return
    const row = trendBase.rows[target]
    if (row === undefined) return
    let changed = applyTrendHover(r, base, trendBase, timingBase, maps, row.id, false)
    if (count > 1 && zoom > ZOOM_FIT) {
      const x = (target / (count - 1)) * contentWidth
      let nextPan = panX
      if (x < panX) nextPan = x
      else if (x > panX + paneWidth) nextPan = x - paneWidth
      nextPan = clamp(nextPan, 0, maxPan)
      if (nextPan !== panX) {
        uiState.trendPanX = nextPan
        changed = true
      }
    }
    if (changed) commitUi(r)
  }

  const ticks = historyPartialOf(r) && uiState.granularity === "step" ? [] : overviewTicksOf(trendBase.rows, uiState.granularity)
  const tickNodes = ticks.flatMap((tick) => {
    const screenX = (tick.x / 100) * contentWidth - panX
    if (screenX < -40 || screenX > paneWidth + 40) return []
    return [
      ui.box(
        {
          key: `ov-tick:${tick.label}:${tick.x}`,
          pin: { left: screenX - 30, top: 0 },
          w: 30,
          h: 13,
          align: "center",
          justify: "end",
        },
        kids(
          ui.box(
            {
              px: 3,
              h: 13,
              radius: 3,
              border: hex(r, r.palette.alpha(0.22)),
              borderWidth: 1,
              fill: hex(r, r.palette.alpha(0.06)),
              align: "center",
              justify: "center",
            },
            [
              ui.text(tick.label, {
                size: 10,
                weight: "semibold",
                color: r.palette.textBase,
                opacity: 0.8,
                tabular: true,
                noWrap: true,
              }),
            ],
          ),
        ),
      ),
    ]
  })
  const tickRow = ui.box({ key: "ov-ticks", w: "full", h: 15, clip: true }, tickNodes)

  const markerNodes: any[] = []
  for (let index = 0; index < ribbonItems.length; index++) {
    const item = ribbonItems[index]
    const row = trendBase.rows[trendBase.index.get(item.rowID) ?? -1]
    if (row === undefined) continue
    const merged = item.to > item.index
    const range = merged
      ? t("trend.bucketRange", { range: bucketRangeText(t, trendBase, uiState.granularity, item) })
      : undefined
    const repLabel = trendRowLabel(t, row, base.turnStepCounts)
    const rep = merged ? `${t("trend.bucketRep")} ${repLabel}` : repLabel
    const label = [range, rep, milestoneSummaryOf(t, item.group), t("trend.openFlag")]
      .filter((part): part is string => part !== undefined && part !== "")
      .join(" · ")
    const xPx = (item.x / 100) * contentWidth - panX
    if (xPx < -80 || xPx > paneWidth + 80) continue
    const maxIcons = Math.max(1, item.maxIcons)
    const flagWidth = maxIcons * 17 + Math.max(0, maxIcons - 1) * 1
    const left = item.align === "start" ? xPx : item.align === "end" ? xPx - flagWidth : xPx - flagWidth / 2
    const isSelected = selectedIndex !== undefined && selectedIndex >= item.index && selectedIndex <= item.to
    const isActive = prep.hoveredBucketRow === item.rowID || isSelected
    const isPreview =
      prep.previewBucket?.rowID === item.rowID && prep.activeBucket?.rowID !== item.rowID
    const cells = item.group.flags.slice(0, maxIcons).map((flag, flagIndex) => {
      const color = MILESTONE_COLOR[flag.kind]
      const borderOpacity = isSelected ? 1 : isActive ? 1 : isPreview ? 0.7 : 0.55
      const fillOpacity = isSelected ? 0.30 : isActive ? 0.26 : isPreview ? 0.20 : 0.14
      const moreCorner = item.group.flags.length > maxIcons && flagIndex === maxIcons - 1
      const badge = flag.count > 1 ? (flag.count > 9 ? "9+" : String(flag.count)) : undefined
      const moreBadge = moreCorner ? `+${Math.min(9, item.group.flags.length - maxIcons)}` : undefined
      return ui.box(
        {
          key: `ov-cell:${flag.kind}:${flagIndex}`,
          w: 17,
          h: 17,
          radius: 3,
          border: hex(r, r.palette.colorAlpha(color, borderOpacity)),
          borderWidth: isSelected ? 1.5 : 1,
          fill: hex(r, r.palette.colorAlpha(color, fillOpacity)),
          align: "center",
          justify: "center",
        },
        kids(
          ui.text(MILESTONE_GLYPH[flag.kind], { size: 10, color: hex(r, color), noWrap: true }),
          badge !== undefined
            ? ui.text(badge, {
                pin: { right: 1, bottom: 0 },
                size: 7,
                weight: "bold",
                color: hex(r, color),
                opacity: 0.9,
                noWrap: true,
                tabular: true,
              })
            : null,
          moreBadge !== undefined
            ? ui.text(moreBadge, {
                pin: { right: 1, top: 0 },
                size: 6,
                weight: "bold",
                color: hex(r, color),
                opacity: 0.9,
                noWrap: true,
                tabular: true,
              })
            : null,
        ),
      )
    })
    const leadColor = MILESTONE_COLOR[item.group.lead]
    markerNodes.push(
      ui.box({
        key: `ov-pole:${index}:${item.rowID}`,
        pin: { left: xPx - 0.5, top: 20 },
        w: 1,
        h: 4,
        fill: hex(r, r.palette.colorAlpha(leadColor, isActive ? 0.8 : 0.35)),
      }),
    )
    const trigger = ui.row(
      {
        key: `ov-marker:${index}:${item.rowID}`,
        gap: 1,
        align: "center",
        role: "button",
        cursor: "pointer",
        focusable: true,
        label,
        onPress: handler(r, () => selectStep(r, base, item.rowID)),
        onHover: handler(r, (event: any) => {
          let changed = false
          if (event?.entered === true) {
            if (cache.trendBucketHover !== item.rowID) {
              cache.trendBucketHover = item.rowID
              changed = true
            }
            if (applyTrendHover(r, base, trendBase, timingBase, maps, item.rowID, false)) changed = true
          } else if (event?.entered === false) {
            if (cache.trendBucketHover === item.rowID) {
              cache.trendBucketHover = undefined
              changed = true
            }
            if (applyTrendHover(r, base, trendBase, timingBase, maps, undefined, false)) changed = true
          }
          if (changed) commitUi(r)
        }),
      },
      cells,
    )
    const rowsForTip = flagTipRowsOf(t, item.group, !merged, merged ? 5 : item.group.flags.length)
    const more = item.group.flags.length - (merged ? 5 : item.group.flags.length)
    const tip = flagTipContent(
      r,
      range ?? rep,
      range !== undefined ? rep : undefined,
      rowsForTip,
      more > 0 ? t("trend.moreKinds", { n: String(more) }) : undefined,
      t("trend.openFlag"),
    )
    markerNodes.push(
      ui.tooltip(
        {
          key: `ov-marker-tip:${index}:${item.rowID}`,
          pin: { left, top: 3 },
          side: "top",
          align: "center",
          gap: 6,
          cursor: "pointer",
        },
        [trigger, tip],
      ),
    )
  }
  const bandFrame = ui.frame(
    {
      key: "ov-band",
      w: "full",
      h: 24,
      clip: true,
      focusGroup: true,
      direction: "box",
      onHover: handler(r, (event: any) => {
        if (event?.entered !== false) return
        let changed = false
        if (cache.trendBucketHover !== undefined) {
          cache.trendBucketHover = undefined
          changed = true
        }
        if (applyTrendHover(r, base, trendBase, timingBase, maps, undefined, false)) changed = true
        if (changed) commitUi(r)
      }),
    },
    markerNodes,
  )
  const band = ui.box({ key: "ov-band-clip", w: "full", h: 24, clip: true }, [bandFrame])

  const spans: any[] = []
  const spanPx = (spanValue: { x: number; width: number }, opacity: number, key: string) => {
    const sx = (spanValue.x / 1000) * contentWidth - panX
    const sw = (spanValue.width / 1000) * contentWidth
    if (sw <= 0) return null
    return ui.box({
      key,
      pin: { left: sx, top: 0 },
      w: sw,
      h: TREND_HEIGHT,
      fill: hex(r, r.palette.alpha(opacity)),
    })
  }
  if (prep.previewBucketSpan !== undefined) {
    const node = spanPx(prep.previewBucketSpan, 0.06, "ov-span-preview")
    if (node !== null) spans.push(node)
  }
  if (prep.activeBucketSpan !== undefined) {
    const node = spanPx(prep.activeBucketSpan, 0.12, "ov-span-active")
    if (node !== null) spans.push(node)
  }
  const markerPos = trendRibbonMarkerOf(prep.activeIndex, count)
  if (markerPos !== undefined) {
    const sx = (markerPos / 1000) * contentWidth - panX
    spans.push(
      ui.box({
        key: "ov-active-marker",
        pin: { left: sx, top: 0 },
        w: 1,
        h: TREND_HEIGHT,
        fill: hex(r, r.palette.alpha(0.4)),
      }),
    )
  }
  const surface = ui.surface(
    {
      key: "ov-trend-surface",
      pin: { left: -panX, top: 0 },
      w: Math.max(1, contentWidth),
      h: TREND_HEIGHT,
      image: prep.overviewImage?.id,
      fit: "fill",
      focusable: true,
      role: "img",
      cursor: "pointer",
      label: t("trend.title"),
      onPointerDown: handler(r, onPointerDown),
      onPointerMove: handler(r, onPointerMove),
      onPointerUp: handler(r, onPointerUp),
      onScroll: handler(r, onScroll),
      onKeyDown: handler(r, onKeyDown),
    },
    undefined,
  )
  const chart = ui.box(
    {
      key: "ov-trend-chart",
      w: "full",
      h: TREND_HEIGHT,
      clip: true,
      cursor: "pointer",
      onHover: handler(r, (event: any) => {
        if (event?.entered === false) onLeave()
      }),
    },
    kids(surface, spans),
  )

  const groups = trendBase.groups
  const labels = visibleTurnLabels(groups, contentWidth)
  const turnNodes: any[] = []
  for (const group of groups) {
    const index = groups.indexOf(group)
    const x = (group.from / Math.max(1, count)) * contentWidth - panX
    const width = (group.count / Math.max(1, count)) * contentWidth
    if (x + width < -20 || x > paneWidth + 20) continue
    const title = t("trend.turnLabel", {
      turn: String(group.turn),
      steps: String(base.turnStepCounts.get(group.turn) ?? group.count),
    })
    const activeTurn = active?.turn === group.turn
    turnNodes.push(
      ui.box(
        {
          key: `ov-turn:${group.turn}:${group.from}`,
          pin: { left: x, top: 0 },
          w: Math.max(1, width),
          h: 18,
          align: "center",
          justify: "center",
          role: "button",
          focusable: true,
          cursor: "pointer",
          label: title,
          help: title,
          fill: hex(r, r.palette.alpha(index % 2 === 0 ? 0.10 : 0.22)),
          hover: hex(r, r.palette.fill14),
          hoverTransition: r.reducedMotion ? "instant" : 0.12,
          opacity: activeTurn ? 1 : 0.5,
          onPress: handler(r, () => selectStep(r, base, group.id)),
          onHover: handler(r, (event: any) => {
            if (event?.entered === true) applyTrendHover(r, base, trendBase, timingBase, maps, group.id)
          }),
        },
        labels[index] === true
          ? [
              ui.text(String(group.turn), {
                size: 10,
                weight: activeTurn ? "semibold" : "regular",
                color: r.palette.textBase,
                noWrap: true,
              }),
            ]
          : [],
      ),
    )
  }
  const turnStrip = ui.frame(
    {
      key: "ov-turns",
      w: "full",
      h: 18,
      clip: true,
      focusGroup: true,
      direction: "box",
      onHover: handler(r, (event: any) => {
        if (event?.entered === false) applyTrendHover(r, base, trendBase, timingBase, maps, undefined)
      }),
    },
    turnNodes,
  )

  const axis = ui.col(
    {
      key: "ov-axis",
      w: TREND_AXIS_W,
      h: TREND_HEIGHT,
      mt: 15 + 24,
      gap: 0,
      justify: "between",
      align: "end",
      shrink: false,
    },
    view.ribbonAxisLabels.map((label, index) =>
      ui.text(label, {
        key: `ov-axis:${index}`,
        size: 10,
        color: r.palette.textBase,
        opacity: 0.4,
        tabular: true,
        noWrap: true,
        textAlign: "end",
        w: "full",
      }),
    ),
  )
  const scrollbar = maxPan > 0.5
    ? scrollbarNode(r, "trendOverview", paneWidth, contentWidth, maxPan, panX, prep.transparentImage, (nextLeft) => {
        uiState.trendPanX = nextLeft
      })
    : null
  const main = ui.col({ key: "ov-main", grow: 1, minW: 0, gap: 0 }, kids(tickRow, band, chart, turnStrip, scrollbar))
  const chartRow = ui.row(
    { key: "trend-overview", w: "full", gap: TREND_GAP_W, align: "start" },
    kids(axis, main),
  )
  const note = Muted(r, t("trend.overviewNote", { count: historyPartialOf(r) ? "…" : String(count), max: fmt(view.ribbon.max) }), { size: 12 })
  return ui.col({ w: "full", gap: 4 }, kids(chartRow, note))
}

function trendDetailVersionOf(prep: TrendPrep): string {
  const { r, base, active, activeDelta, activeStep, cacheRate, detailMilestones, bucketDetail, hiddenFlagCount, trendBase } = prep
  if (active === undefined) return ""
  const t = r.env.T
  const by = active.byCategory
  const delta = activeDelta
  const flags =
    detailMilestones === undefined
      ? ""
      : detailMilestones.flags
          .map((flag) => `${flag.kind}:${flag.count}:${flag.value ?? ""}:${milestoneFlagTitleOf(t, flag)}`)
          .join("~")
  return [
    active.id,
    active.turn,
    "step" in active ? active.step : "",
    "steps" in active ? active.steps : "",
    base.turnStepCounts.get(active.turn) ?? "",
    active.at,
    active.total,
    active.prompt,
    active.output,
    active.duration ?? "",
    active.wait,
    active.delegation,
    active.headerMissing === true ? 1 : 0,
    by.system,
    by.tools,
    by.user,
    by.injected,
    by.skills,
    by.assistant,
    by.reasoning,
    by.toolCalls,
    by.toolResults,
    delta?.system ?? 0,
    delta?.tools ?? 0,
    delta?.user ?? 0,
    delta?.injected ?? 0,
    delta?.skills ?? 0,
    delta?.assistant ?? 0,
    delta?.reasoning ?? 0,
    delta?.toolCalls ?? 0,
    delta?.toolResults ?? 0,
    prep.activeNet,
    cacheRate,
    activeStep?.cacheRead ?? "",
    activeStep?.cacheWrite ?? "",
    flags,
    hiddenFlagCount,
    bucketDetail === undefined ? "" : bucketRangeText(t, trendBase, r.ui.granularity, bucketDetail),
    bucketDetail === undefined ? 0 : 1,
    r.ui.trendMode,
    r.ui.granularity,
    r.palette.key,
    localeOf(r),
  ].join("|")
}

export function renderTrendSection(r: RenderCtx, base: SessionBase): any {
  const t = r.env.T
  const uiState = r.ui
  const prep = prepareTrend(r, base)
  const chartVersion = [
    "trend-chart",
    revOf(r, "ui"),
    revOf(r, "hover"),
    base.key,
    uiState.view,
    uiState.granularity,
    uiState.trendMode,
    uiState.trendDuration ? 1 : 0,
    uiState.trendOverview ? 1 : 0,
    uiState.trendAdaptive ? 1 : 0,
    uiState.trendHover ?? "-",
    uiState.trendPreview ?? "-",
    uiState.selected ?? "-",
    uiState.browserLive ? 1 : 0,
    uiState.browserOpen ?? "-",
    uiState.browserFlat ? 1 : 0,
    uiState.trendZoom,
    uiState.trendPanX,
    uiState.trendRibbonCat ?? "-",
    prep.filterKey,
    prep.hoveredBucketRow ?? "-",
    prep.scroll?.left ?? 0,
    prep.renderFrom,
    prep.renderTo,
    imageVersion(prep.normalImage),
    imageVersion(prep.overviewImage),
    imageVersion(prep.transparentImage),
    r.width,
    r.palette.key,
    r.reducedMotion ? 1 : 0,
    localeOf(r),
  ].join("|")
  const detailVersion = trendDetailVersionOf(prep)
  const briefVersion = [prep.briefKey ?? "-", r.palette.key, r.reducedMotion ? 1 : 0, localeOf(r)].join("|")
  const version = [
    "trend-section",
    revOf(r, "ui"),
    revOf(r, "hover"),
    base.key,
    uiState.view,
    uiState.granularity,
    uiState.trendMode,
    uiState.trendDuration ? 1 : 0,
    uiState.trendOverview ? 1 : 0,
    uiState.trendAdaptive ? 1 : 0,
    uiState.trendHover ?? "-",
    uiState.trendPreview ?? "-",
    uiState.selected ?? "-",
    uiState.browserLive ? 1 : 0,
    uiState.browserOpen ?? "-",
    uiState.browserFlat ? 1 : 0,
    uiState.trendZoom,
    uiState.trendPanX,
    uiState.trendRibbonCat ?? "-",
    prep.filterKey,
    prep.briefKey ?? "-",
    prep.hoveredBucketRow ?? "-",
    prep.scroll?.left ?? 0,
    prep.renderFrom,
    prep.renderTo,
    imageVersion(prep.normalImage),
    imageVersion(prep.overviewImage),
    imageVersion(prep.transparentImage),
    r.width,
    r.palette.key,
    r.reducedMotion ? 1 : 0,
    localeOf(r),
  ].join("|")

  return r.view.Memo("trend-section", version, () => {
    if (prep.trendBase.rows.length === 0) {
      return Section(
        r,
        { title: t("trend.title"), key: "trend", actions: trendToolbar(r, prep) },
        trendNoteNode(prep),
        Muted(r, t("trend.empty")),
        trendLegendNode(prep),
        milestoneLegendNode(prep),
      )
    }
    const detailNode =
      prep.active === undefined
        ? null
        : r.view.Memo("trend-detail-card", detailVersion, () => trendDetailNode(prep))
    const chartNode = r.view.Memo("trend-chart", chartVersion, () =>
      !prep.overview ? normalTrendChartNode(prep) : overviewTrendNode(prep),
    )
    const briefNode =
      prep.active === undefined
        ? null
        : r.view.Memo("trend-brief-card", briefVersion, () => trendBriefNode(prep))
    const children: any[] = [
      trendNoteNode(prep),
      detailNode,
      chartNode,
      trendLegendNode(prep),
      milestoneLegendNode(prep),
      briefNode,
    ]
    return Section(
      r,
      { title: t("trend.title"), key: "trend", actions: trendToolbar(r, prep) },
      ...children,
    )
  })
}

function trendToolbar(r: RenderCtx, prep: TrendPrep): any[] {
  const t = r.env.T
  const uiState = r.ui
  const segment = segmentGroup(r, [
    PressButton(r, {
      key: "trend-adaptive-btn",
      text: t("trend.adaptive"),
      active: uiState.trendAdaptive,
      help: t("trend.adaptiveHint"),
      onPress: () => {
        const on = !uiState.trendAdaptive
        uiState.trendAdaptive = on
        if (on) uiState.trendOverview = false
        resetTrendZoom(r)
        commitUi(r)
      },
    }),
    PressButton(r, {
      key: "trend-duration-btn",
      text: t("trend.duration"),
      active: uiState.trendDuration,
      onPress: () => {
        uiState.trendDuration = !uiState.trendDuration
        commitUi(r)
      },
    }),
    PressButton(r, {
      key: "trend-overview-btn",
      text: t("trend.overview"),
      active: uiState.trendOverview,
      help: t("trend.overviewTip"),
      onPress: () => {
        const on = !uiState.trendOverview
        uiState.trendOverview = on
        if (on) uiState.trendAdaptive = false
        resetTrendZoom(r)
        commitUi(r)
      },
    }),
    uiState.trendOverview && prep.zoom > ZOOM_FIT
      ? zoomChipNode(r, zoomLabelOf(prep.zoom), () => {
          resetTrendZoom(r)
          commitUi(r)
        })
      : null,
  ])
  const granularity = Segment(
    r,
    {
      key: "trend-granularity",
      items: [
        { value: "step", label: t("trend.steps") },
        { value: "turn", label: t("trend.turns") },
      ],
      value: uiState.granularity,
      onChange: (value) => {
        const next = value === "turn" ? "turn" : "step"
        if (uiState.granularity === next) return
        uiState.granularity = next
        resetTrendZoom(r)
        commitUi(r)
      },
    },
  )
  const mode = Segment(
    r,
    {
      key: "trend-mode",
      items: [
        { value: "total", label: t("trend.total"), help: t("trend.modeHint") },
        { value: "delta", label: t("trend.delta"), help: t("trend.modeHint") },
      ],
      value: uiState.trendMode,
      onChange: (value) => {
        const next = value === "delta" ? "delta" : "total"
        if (next === "delta" && !uiState.trendOverview) {
          if (uiState.trendMode === next && uiState.trendAdaptive) return
          uiState.trendMode = next
          uiState.trendAdaptive = true
          resetTrendZoom(r)
          commitUi(r)
          return
        }
        if (uiState.trendMode === next) return
        uiState.trendMode = next
        resetTrendZoom(r)
        commitUi(r)
      },
    },
  )
  const ctl = ui.row({ key: "trend-ctl", gap: 6, align: "center", wrap: true }, kids(granularity, mode))
  return [segment, ctl]
}

// ============================================================================
// Timing trend section
// ============================================================================

interface TimingPrep {
  r: RenderCtx
  base: SessionBase
  trendBase: TrendBase
  timingBase: TimingBase
  maps: ChartLinkMaps
  timingKey: string
  cardWidth: number
  paneWidth: number
  overview: boolean
  timingMax: number
  renderFrom: number
  renderTo: number
  surfaceWidth: number
  pinLeft: number
  scroll?: HScroll
  selected?: TimingRow
  active?: TimingRow
  activeIndex: number
  zoom: number
  panX: number
  maxPan: number
  maxZoom: number
  contentWidthPx: number
  stepTicks: number[]
  normalImage?: SvgImageState
  overviewImage?: SvgImageState
  transparentImage?: SvgImageState
}

function prepareTiming(r: RenderCtx, base: SessionBase): TimingPrep {
  const uiState = r.ui
  const cache = cacheOf(r)
  const trendKey = trendBaseKeyOf(r, base)
  const trendBase = trendBaseOf(r, base, trendKey)
  const timingKey = timingBaseKeyOf(r, base)
  const timingBase = timingBaseOf(r, base, timingKey)
  const maps = linkMapsOf(r, base)
  const cardWidth = cardWidthOf(r)
  const overview = uiState.timingOverview
  const paneWidth = timingPaneWidthOf(cardWidth)
  const count = timingBase.rows.length

  const resetKey = `${overview ? 1 : 0}|${uiState.timingGranularity}|${timingBase.rows[0] === undefined ? "" : timingTrendKey(timingBase.rows[0])}`
  if (cache.timingZoomResetKey !== resetKey) {
    cache.timingZoomResetKey = resetKey
    resetTimingZoom(r)
  }

  let scroll: HScroll | undefined
  let window: { from: number; to: number } | undefined
  if (!overview) {
    scroll = scrollState(r, "timing", count, paneWidth)
    window = scroll.window
  }
  const maxKey = `${timingKey}|${uiState.timingAdaptive ? 1 : 0}|${window !== undefined ? `${window.from}:${window.to}` : "all"}`
  const maxHit = cache.timingMax as { key: string; value: number } | undefined
  let timingMax: number
  if (maxHit !== undefined && maxHit.key === maxKey) {
    timingMax = maxHit.value
  } else {
    timingMax = timingTrendMaxOf(timingBase, { adaptive: uiState.timingAdaptive, window })
    cache.timingMax = { key: maxKey, value: timingMax }
  }
  const render = overview
    ? { from: 0, to: count - 1 }
    : timingRenderWindowOf(count, window)
  const renderFrom = render.from
  const renderTo = render.to
  const renderCount = renderFrom <= renderTo ? renderTo - renderFrom + 1 : 0
  const windowWidth = Math.max(1, renderCount * TREND_PITCH - TREND_GAP)
  const surfaceWidth = Math.max(paneWidth, windowWidth)
  const pinLeft = overview || scroll === undefined ? 0 : renderFrom * TREND_PITCH - scroll.left

  const viewport = overview
    ? normalizeViewport(r, "timingZoom", "timingPanX", paneWidth, count)
    : { zoom: 1, panX: 0, maxPan: 0, maxZoom: 1, contentWidth: paneWidth }

  const selectedID = selectedIDOf(base, uiState)
  const selectedStep = selectedStepOf(base, selectedID)
  const selected = timingSelectedOf(timingBase, selectedStep)
  const active = timingTrendActiveOf(timingBase, selected, uiState.timingHover)
  const activeIndex = timingTrendActiveIndex(timingBase, active)

  const stepTicks: number[] = []
  if (!overview) {
    for (let index = renderFrom; index <= renderTo; index++) {
      if (stepTickOf(uiState.timingGranularity, index) !== undefined) stepTicks.push(index)
    }
  }

  let normalImage: SvgImageState | undefined
  let overviewImage: SvgImageState | undefined
  let transparentImage: SvgImageState | undefined
  const t = r.env.T
  if (count > 0 && !overview) {
    const key = [
      timingKey,
      uiState.timingGranularity,
      timingMax,
      renderFrom,
      renderTo,
      surfaceWidth,
      r.palette.inkHex,
    ].join("|")
    normalImage = resolveSvgImage(r, "timing-normal", key, () =>
      buildTimingBarsSvg({
        rows: timingBase.rows,
        segmentsOf: (row: TimingRow) => timingSegmentsOf(t, row, false),
        from: renderFrom,
        to: renderTo,
        width: surfaceWidth,
        max: timingMax,
        stepTicks,
        ink: r.palette.inkHex,
        top: TIMING_TOP,
        height: TREND_HEIGHT,
      }),
    )
    if (scroll !== undefined && scroll.contentWidth > scroll.paneWidth + 0.5) {
      transparentImage = resolveTransparentImage(r)
    }
  } else if (count > 0 && overview) {
    const key = [timingKey, uiState.timingGranularity, r.palette.inkHex].join("|")
    overviewImage = resolveSvgImage(r, "timing-overview", key, () =>
      buildTimingRibbonSvg({
        polygons: timingBase.ribbon.polygons,
        ink: r.palette.inkHex,
        viewX: 0,
        viewW: 1000,
        pixelWidth: 1000,
        height: TREND_HEIGHT,
      }),
    )
    if (viewport.maxPan > 0.5) transparentImage = resolveTransparentImage(r)
  }

  return {
    r,
    base,
    trendBase,
    timingBase,
    maps,
    timingKey,
    cardWidth,
    paneWidth,
    overview,
    timingMax,
    renderFrom,
    renderTo,
    surfaceWidth,
    pinLeft,
    scroll,
    selected,
    active,
    activeIndex,
    zoom: viewport.zoom,
    panX: viewport.panX,
    maxPan: viewport.maxPan,
    maxZoom: viewport.maxZoom,
    contentWidthPx: viewport.contentWidth,
    stepTicks,
    normalImage,
    overviewImage,
    transparentImage,
  }
}

function timingDetailNode(prep: TimingPrep): any {
  const { r, active } = prep
  if (active === undefined) return null
  const t = r.env.T
  const meta: any[] = [
    ui.text(timingTrendLabel(t, active), {
      size: 11,
      weight: "semibold",
      color: r.palette.textBase,
      noWrap: true,
    }),
  ]
  if ("id" in active) {
    meta.push(Faint(r, clock(active.at), { size: 11 }))
  }
  const durationHints: string[] = []
  if (active.question > 0) {
    durationHints.push(t("timing.questionExcluded", { value: span(active.question) }))
  }
  if (active.delegation > 0) {
    durationHints.push(t("timing.delegationExcluded", { value: span(active.delegation) }))
  }
  const segments = timingSegmentsOf(t, active, true)
  const chips = segments.map((segment: TimingSegment) =>
    ui.row(
      { key: `tchip:${segment.key}`, gap: 5, px: 8, py: 2, radius: 999, fill: hex(r, r.palette.fill7), align: "center", shrink: false },
      kids(
        Dot(r, segment.color),
        ui.text(segment.label, { size: 11, color: r.palette.textBase, opacity: 0.68, noWrap: true }),
        ui.text(span(segment.ms), { size: 11, weight: "semibold", color: r.palette.textBase, tabular: true, noWrap: true }),
        ui.text(percent(segment.ms, active.wall), {
          size: 11,
          color: r.palette.textBase,
          opacity: 0.68,
          tabular: true,
          noWrap: true,
        }),
      ),
    ),
  )
  return ui.col(
    {
      key: "timing-detail",
      w: "full",
      gap: 4,
      pad: 6,
      px: 8,
      radius: 6,
      border: hex(r, r.palette.alpha(0.10)),
      borderWidth: 1,
    },
    kids(
      ui.row({ w: "full", gap: 8, align: "center", wrap: true }, meta),
      ui.row(
        { w: "full", gap: 6, wrap: true },
        kids(
          heroBlock(r, t("timing.trend.duration"), span(Math.max(0, active.wall - active.question - active.delegation)), durationHints),
          heroBlock(r, t("timing.trend.speed"), `${fmt(active.rate)} tok/s`, [
            t("timing.outputLine", { output: fmt(active.decoded) }),
          ]),
        ),
      ),
      ui.row({ w: "full", gap: 6, align: "center", wrap: true }, chips),
    ),
  )
}

function normalTimingChartNode(prep: TimingPrep): any {
  const { r, base, trendBase, timingBase, maps, active, selected, scroll, timingMax } = prep
  if (scroll === undefined) return null
  const t = r.env.T
  const uiState = r.ui
  const cache = cacheOf(r)
  const rows = timingBase.rows
  const count = rows.length
  const from = prep.renderFrom
  const to = prep.renderTo
  const scrollLeft = scroll.left
  const paneWidth = prep.paneWidth
  const surfaceWidth = prep.surfaceWidth
  const pinLeft = prep.pinLeft

  const plotX = (index: number) => index * TREND_PITCH - scrollLeft
  const indexAtEvent = (event: any): number | undefined => {
    if (event === undefined || event === null) return undefined
    if (event.inside === false) return undefined
    if (typeof event.ny === "number") {
      const y = event.ny * TIMING_CANVAS_H
      if (y < TIMING_TOP) return undefined
    }
    const nx = typeof event.nx === "number" ? clamp(event.nx, 0, 1) : 0
    const localX = nx * surfaceWidth
    const contentX = from * TREND_PITCH + localX
    const index = Math.floor(contentX / TREND_PITCH)
    if (index < 0 || index >= count || index < from || index > to) return undefined
    return index
  }
  const paneXAtEvent = (event: any): number => {
    const nx = typeof event?.nx === "number" ? clamp(event.nx, 0, 1) : 0
    return pinLeft + nx * surfaceWidth
  }
  const onPointerDown = (event: any) => {
    if (event?.button !== undefined && event.button !== "left" && event.button !== "none") return
    cache.timingDrag = { startPaneX: paneXAtEvent(event), startLeft: scrollLeft, moved: false }
  }
  const onPointerMove = (event: any) => {
    const drag = cache.timingDrag as { startPaneX: number; startLeft: number; moved: boolean } | undefined
    const buttons = event?.buttons
    if (drag !== undefined && (buttons === undefined || (buttons & 1) !== 0)) {
      const dx = paneXAtEvent(event) - drag.startPaneX
      if (Math.abs(dx) > 3) drag.moved = true
      if (drag.moved) {
        const next = clamp(drag.startLeft - dx, 0, scroll.maxLeft)
        if (next !== scrollLeft) {
          r.env.memory(r.sessionId).timingLeft = next
          commitUi(r)
        }
        return
      }
    }
    const index = indexAtEvent(event)
    if (index === undefined) {
      if (uiState.timingHover !== undefined) applyTimingHover(r, base, trendBase, timingBase, maps, undefined)
      return
    }
    const row = rows[index]
    if (row !== undefined) applyTimingHover(r, base, trendBase, timingBase, maps, timingTrendKey(row))
  }
  const onPointerUp = (event: any) => {
    const drag = cache.timingDrag as { startPaneX: number; startLeft: number; moved: boolean } | undefined
    if (drag === undefined) return
    cache.timingDrag = undefined
    if (drag.moved) return
    const index = indexAtEvent(event)
    if (index === undefined) return
    const row = rows[index]
    if (row === undefined) return
    const key = timingTrendKey(row)
    if (uiState.timingHover !== key) applyTimingHover(r, base, trendBase, timingBase, maps, key, false)
    const id = trendKeyOfTiming(row, uiState.granularity, maps)
    if (id !== undefined) selectStep(r, base, id)
    else commitUi(r)
  }
  const onKeyDown = (event: any) => {
    const key = String(event?.key ?? "")
    const activeRow = timingTrendActiveOf(timingBase, selected, uiState.timingHover)
    const current = activeRow === undefined ? -1 : (timingBase.keyIndex.get(timingTrendKey(activeRow)) ?? -1)
    if (key === "Enter" || key === " " || key === "Space") {
      if (activeRow !== undefined) {
        const id = trendKeyOfTiming(activeRow, uiState.granularity, maps)
        if (id !== undefined) selectStep(r, base, id)
      }
      return
    }
    let target: number | undefined
    if (key === "ArrowLeft") target = current < 0 ? count - 1 : current - 1
    else if (key === "ArrowRight") target = current < 0 ? 0 : current + 1
    else if (key === "Home") target = 0
    else if (key === "End") target = count - 1
    else return
    if (target === undefined || target < 0 || target >= count) return
    const row = rows[target]
    if (row === undefined) return
    const timingRowKey = timingTrendKey(row)
    const revealed = revealTimingKey(r, base, timingBase, timingRowKey)
    let changed = applyTimingHover(r, base, trendBase, timingBase, maps, timingRowKey, false)
    if (revealed) changed = true
    if (changed) commitUi(r)
  }

  const overlays: any[] = []
  for (let index = from; index <= to; index++) {
    const row = rows[index]
    if (row === undefined) continue
    const key = timingTrendKey(row)
    const x = plotX(index)
    const isActive = uiState.timingHover === key || ("id" in row ? selected !== undefined && "id" in selected && selected.id === row.id : selected?.turn === row.turn)
    if (isActive) {
      overlays.push(
        ui.box({
          key: `tbar-active:${key}`,
          pin: { left: x, top: TIMING_TOP },
          w: TREND_BAR,
          h: TREND_HEIGHT,
          radius: 3,
          fill: hex(r, r.palette.alpha(0.08)),
          border: hex(r, r.palette.alpha(0.55)),
          borderWidth: 1,
        }),
      )
    }
    const tick = stepTickOf(uiState.timingGranularity, index)
    if (tick !== undefined && !historyPartialOf(r)) {
      overlays.push(stepTickLabelNode(r, x + TREND_BAR - 1, String(tick), 0))
    }
  }
  const surface = ui.surface(
    {
      key: "timing-surface",
      pin: { left: pinLeft, top: 0 },
      w: surfaceWidth,
      h: TIMING_CANVAS_H,
      image: prep.normalImage?.id,
      fit: "fill",
      focusable: true,
      role: "img",
      cursor: "pointer",
      label: t("timing.trend.title"),
      onPointerDown: handler(r, onPointerDown),
      onPointerMove: handler(r, onPointerMove),
      onPointerUp: handler(r, onPointerUp),
      onKeyDown: handler(r, onKeyDown),
    },
    undefined,
  )
  const plot = ui.box(
    {
      key: "timing-plot",
      w: "full",
      h: TIMING_CANVAS_H,
      clip: true,
      cursor: "pointer",
      onHover: handler(r, (event: any) => {
        if (event?.entered === false) applyTimingHover(r, base, trendBase, timingBase, maps, undefined)
      }),
    },
    kids(surface, overlays),
  )
  const axisLabels = [span(timingMax), span(Math.round(timingMax / 2)), "0"]
  const axis = ui.col(
    { key: "timing-axis", w: TREND_AXIS_W, h: TREND_HEIGHT, mt: TIMING_TOP, gap: 0, justify: "between", align: "end", shrink: false },
    axisLabels.map((label, index) =>
      ui.text(label, {
        key: `taxis:${index}`,
        size: 10,
        color: r.palette.textBase,
        opacity: 0.4,
        tabular: true,
        noWrap: true,
        textAlign: "end",
        w: "full",
      }),
    ),
  )

  const groups = timingBase.groups
  const turnNodes: any[] = []
  let groupFrom = 0
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
    const group = groups[groupIndex]
    const x = groupFrom * TREND_PITCH - scrollLeft
    const width = Math.max(1, group.count * TREND_PITCH - TREND_GAP)
    groupFrom += group.count
    if (x + width < -TREND_PITCH || x > paneWidth + TREND_PITCH) continue
    const title =
      uiState.timingGranularity === "turn"
        ? t("timing.turnLabel", {
            turn: String(group.turn),
            steps: String(timingGroupStepsOf(timingBase, group)),
          })
        : t("trend.turnLabel", { turn: String(group.turn), steps: String(group.count) })
    const activeTurn = active?.turn === group.turn
    turnNodes.push(
      ui.box(
        {
          key: `tturn:${group.turn}:${groupIndex}`,
          pin: { left: x, top: 0 },
          w: width,
          h: 18,
          align: "center",
          justify: "center",
          role: "button",
          focusable: true,
          cursor: "pointer",
          label: title,
          help: title,
          fill: hex(r, r.palette.alpha(groupIndex % 2 === 0 ? 0.10 : 0.22)),
          hover: hex(r, r.palette.fill14),
          hoverTransition: r.reducedMotion ? "instant" : 0.12,
          opacity: activeTurn ? 1 : 0.5,
          onPress: handler(r, () => {
            const row = rows.find((entry) => timingTrendKey(entry) === group.key)
            const id = row === undefined ? undefined : trendKeyOfTiming(row, uiState.granularity, maps)
            if (id !== undefined) selectStep(r, base, id)
          }),
          onHover: handler(r, (event: any) => {
            if (event?.entered === true) applyTimingHover(r, base, trendBase, timingBase, maps, group.key)
          }),
        },
        [
          ui.text(String(group.turn), {
            size: 10,
            weight: activeTurn ? "semibold" : "regular",
            color: r.palette.textBase,
            noWrap: true,
          }),
        ],
      ),
    )
  }
  const turnStrip = ui.frame(
    {
      key: "timing-turns",
      w: "full",
      h: 18,
      clip: true,
      focusGroup: true,
      direction: "box",
      onHover: handler(r, (event: any) => {
        if (event?.entered === false) applyTimingHover(r, base, trendBase, timingBase, maps, undefined)
      }),
    },
    turnNodes,
  )
  const scrollbar = scroll.contentWidth > scroll.paneWidth + 0.5
    ? scrollbarNode(
        r,
        "timing",
        scroll.paneWidth,
        scroll.contentWidth,
        scroll.maxLeft,
        scrollLeft,
        prep.transparentImage,
        (nextLeft) => {
          r.env.memory(r.sessionId).timingLeft = nextLeft
        },
      )
    : null
  const paneColumn = ui.col({ key: "timing-pane", grow: 1, minW: 0, gap: 0 }, kids(plot, turnStrip, scrollbar))
  return ui.row(
    { key: "timing-normal", w: "full", gap: TREND_GAP_W, align: "start" },
    kids(axis, paneColumn),
  )
}

function overviewTimingNode(prep: TimingPrep): any {
  const { r, base, trendBase, timingBase, maps, active, selected } = prep
  const t = r.env.T
  const uiState = r.ui
  const cache = cacheOf(r)
  const count = timingBase.rows.length
  const paneWidth = prep.paneWidth
  const zoom = prep.zoom
  const panX = prep.panX
  const maxPan = prep.maxPan
  const contentWidth = prep.contentWidthPx

  const indexAtFraction = (fraction: number): number =>
    clamp(Math.round(fraction * Math.max(0, count - 1)), 0, Math.max(0, count - 1))
  const contentFractionAtEvent = (event: any): number =>
    typeof event?.nx === "number" ? clamp(event.nx, 0, 1) : 0
  const paneXAtEvent = (event: any): number =>
    contentFractionAtEvent(event) * contentWidth - panX

  const onPointerDown = (event: any) => {
    if (event?.button !== undefined && event.button !== "left" && event.button !== "none") return
    cache.timingOverviewDrag = { startPaneX: paneXAtEvent(event), startPanX: panX, moved: false }
  }
  const onPointerMove = (event: any) => {
    const drag = cache.timingOverviewDrag as { startPaneX: number; startPanX: number; moved: boolean } | undefined
    const buttons = event?.buttons
    if (drag !== undefined && (buttons === undefined || (buttons & 1) !== 0)) {
      const dx = paneXAtEvent(event) - drag.startPaneX
      if (Math.abs(dx) > 3) drag.moved = true
      if (drag.moved) {
        const nextPan = clamp(drag.startPanX - dx, 0, maxPan)
        if (nextPan !== panX) {
          uiState.timingPanX = nextPan
          commitUi(r)
        }
        return
      }
    }
    if (event?.inside === false) return
    const index = indexAtFraction(contentFractionAtEvent(event))
    const row = timingBase.rows[index]
    if (row !== undefined) applyTimingHover(r, base, trendBase, timingBase, maps, timingTrendKey(row))
  }
  const onPointerUp = (event: any) => {
    const drag = cache.timingOverviewDrag as { startPaneX: number; startPanX: number; moved: boolean } | undefined
    if (drag !== undefined) {
      cache.timingOverviewDrag = undefined
      if (drag.moved) return
    }
    const index = indexAtFraction(contentFractionAtEvent(event))
    const row = timingBase.rows[index]
    if (row === undefined) return
    const id = trendKeyOfTiming(row, uiState.granularity, maps)
    if (id !== undefined) selectStep(r, base, id)
  }
  const onLeave = () => {
    applyTimingHover(r, base, trendBase, timingBase, maps, undefined)
  }
  const onScroll = (event: any) => {
    const paneX = contentFractionAtEvent(event) * contentWidth - panX
    const pointerNx = clamp(paneX / Math.max(1, paneWidth), 0, 1)
    if (wheelZoomUpdate(r, event, paneWidth, count, "timingZoom", "timingPanX", pointerNx)) commitUi(r)
  }
  const onKeyDown = (event: any) => {
    const key = String(event?.key ?? "")
    const activeRow = timingTrendActiveOf(timingBase, selected, uiState.timingHover)
    const current = activeRow === undefined ? -1 : (timingBase.keyIndex.get(timingTrendKey(activeRow)) ?? -1)
    if (key === "Enter" || key === " " || key === "Space") {
      if (activeRow !== undefined) {
        const id = trendKeyOfTiming(activeRow, uiState.granularity, maps)
        if (id !== undefined) selectStep(r, base, id)
      }
      return
    }
    let target: number | undefined
    if (key === "ArrowLeft") target = current < 0 ? count - 1 : current - 1
    else if (key === "ArrowRight") target = current < 0 ? 0 : current + 1
    else if (key === "Home") target = 0
    else if (key === "End") target = count - 1
    else return
    if (target === undefined || target < 0 || target >= count) return
    const row = timingBase.rows[target]
    if (row === undefined) return
    let changed = applyTimingHover(r, base, trendBase, timingBase, maps, timingTrendKey(row), false)
    if (zoom > ZOOM_FIT) {
      const x = count <= 1 ? 0 : (target / (count - 1)) * contentWidth
      let nextPan = panX
      if (x < panX) nextPan = x
      else if (x > panX + paneWidth) nextPan = x - paneWidth
      nextPan = clamp(nextPan, 0, maxPan)
      if (nextPan !== panX) {
        uiState.timingPanX = nextPan
        changed = true
      }
    }
    if (changed) commitUi(r)
  }

  const ticks = historyPartialOf(r) && uiState.timingGranularity === "step" ? [] : overviewTicksOf(timingBase.rows, uiState.timingGranularity)
  const tickNodes = ticks.flatMap((tick) => {
    const screenX = (tick.x / 100) * contentWidth - panX
    if (screenX < -40 || screenX > paneWidth + 40) return []
    return [
      ui.box(
        {
          key: `tov-tick:${tick.label}:${tick.x}`,
          pin: { left: screenX - 30, top: 0 },
          w: 30,
          h: 13,
          align: "center",
          justify: "end",
        },
        kids(
          ui.box(
            {
              px: 3,
              h: 13,
              radius: 3,
              border: hex(r, r.palette.alpha(0.22)),
              borderWidth: 1,
              fill: hex(r, r.palette.alpha(0.06)),
              align: "center",
              justify: "center",
            },
            [
              ui.text(tick.label, {
                size: 10,
                weight: "semibold",
                color: r.palette.textBase,
                opacity: 0.8,
                tabular: true,
                noWrap: true,
              }),
            ],
          ),
        ),
      ),
    ]
  })
  const tickRow = ui.box({ key: "tov-ticks", w: "full", h: 15, clip: true }, tickNodes)

  const markerPos = timingRibbonMarkerOf(prep.activeIndex, count)
  const markerNode =
    markerPos === undefined
      ? null
      : ui.box({
          key: "tov-marker",
          pin: { left: (markerPos / 1000) * contentWidth - panX, top: 0 },
          w: 1,
          h: TREND_HEIGHT,
          fill: hex(r, r.palette.alpha(0.4)),
        })
  const surface = ui.surface(
    {
      key: "tov-surface",
      pin: { left: -panX, top: 0 },
      w: Math.max(1, contentWidth),
      h: TREND_HEIGHT,
      image: prep.overviewImage?.id,
      fit: "fill",
      focusable: true,
      role: "img",
      cursor: "pointer",
      label: t("timing.trend.title"),
      onPointerDown: handler(r, onPointerDown),
      onPointerMove: handler(r, onPointerMove),
      onPointerUp: handler(r, onPointerUp),
      onScroll: handler(r, onScroll),
      onKeyDown: handler(r, onKeyDown),
    },
    undefined,
  )
  const chart = ui.box(
    {
      key: "tov-chart",
      w: "full",
      h: TREND_HEIGHT,
      clip: true,
      cursor: "pointer",
      onHover: handler(r, (event: any) => {
        if (event?.entered === false) onLeave()
      }),
    },
    kids(surface, markerNode),
  )

  const groups = timingBase.groups
  const labels = visibleTurnLabels(groups, contentWidth)
  const turnNodes: any[] = []
  let groupFrom = 0
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
    const group = groups[groupIndex]
    const start = groupFrom
    groupFrom += group.count
    const x = (start / Math.max(1, count)) * contentWidth - panX
    const width = (group.count / Math.max(1, count)) * contentWidth
    if (x + width < -20 || x > paneWidth + 20) continue
    const title =
      uiState.timingGranularity === "turn"
        ? t("timing.turnLabel", {
            turn: String(group.turn),
            steps: String(timingGroupStepsOf(timingBase, group)),
          })
        : t("trend.turnLabel", { turn: String(group.turn), steps: String(group.count) })
    const activeTurn = active?.turn === group.turn
    turnNodes.push(
      ui.box(
        {
          key: `tov-turn:${group.turn}:${groupIndex}`,
          pin: { left: x, top: 0 },
          w: Math.max(1, width),
          h: 18,
          align: "center",
          justify: "center",
          role: "button",
          focusable: true,
          cursor: "pointer",
          label: title,
          help: title,
          fill: hex(r, r.palette.alpha(groupIndex % 2 === 0 ? 0.10 : 0.22)),
          hover: hex(r, r.palette.fill14),
          hoverTransition: r.reducedMotion ? "instant" : 0.12,
          opacity: activeTurn ? 1 : 0.5,
          onPress: handler(r, () => {
            const row = timingBase.rows.find((entry) => timingTrendKey(entry) === group.key)
            const id = row === undefined ? undefined : trendKeyOfTiming(row, uiState.granularity, maps)
            if (id !== undefined) selectStep(r, base, id)
          }),
          onHover: handler(r, (event: any) => {
            if (event?.entered === true) applyTimingHover(r, base, trendBase, timingBase, maps, group.key)
          }),
        },
        labels[groupIndex] === true
          ? [
              ui.text(String(group.turn), {
                size: 10,
                weight: activeTurn ? "semibold" : "regular",
                color: r.palette.textBase,
                noWrap: true,
              }),
            ]
          : [],
      ),
    )
  }
  const turnStrip = ui.frame(
    {
      key: "tov-turns",
      w: "full",
      h: 18,
      clip: true,
      focusGroup: true,
      direction: "box",
      onHover: handler(r, (event: any) => {
        if (event?.entered === false) applyTimingHover(r, base, trendBase, timingBase, maps, undefined)
      }),
    },
    turnNodes,
  )
  const axis = ui.col(
    {
      key: "tov-axis",
      w: TREND_AXIS_W,
      h: TREND_HEIGHT,
      mt: 15,
      gap: 0,
      justify: "between",
      align: "end",
      shrink: false,
    },
    timingBase.ribbonAxis.map((label, index) =>
      ui.text(label, {
        key: `tov-axis:${index}`,
        size: 10,
        color: r.palette.textBase,
        opacity: 0.4,
        tabular: true,
        noWrap: true,
        textAlign: "end",
        w: "full",
      }),
    ),
  )
  const scrollbar = maxPan > 0.5
    ? scrollbarNode(r, "timingOverview", paneWidth, contentWidth, maxPan, panX, prep.transparentImage, (nextLeft) => {
        uiState.timingPanX = nextLeft
      })
    : null
  const main = ui.col({ key: "tov-main", grow: 1, minW: 0, gap: 0 }, kids(tickRow, chart, turnStrip, scrollbar))
  return ui.row(
    { key: "timing-overview", w: "full", gap: TREND_GAP_W, align: "start" },
    kids(axis, main),
  )
}

function timingToolbar(r: RenderCtx, prep: TimingPrep): any[] {
  const t = r.env.T
  const uiState = r.ui
  const segment = segmentGroup(r, [
    PressButton(r, {
      key: "timing-adaptive-btn",
      text: t("trend.adaptive"),
      active: uiState.timingAdaptive,
      help: t("trend.adaptiveHint"),
      onPress: () => {
        const on = !uiState.timingAdaptive
        uiState.timingAdaptive = on
        if (on) uiState.timingOverview = false
        resetTimingZoom(r)
        commitUi(r)
      },
    }),
    PressButton(r, {
      key: "timing-overview-btn",
      text: t("trend.overview"),
      active: uiState.timingOverview,
      help: t("trend.overviewTip"),
      onPress: () => {
        const on = !uiState.timingOverview
        uiState.timingOverview = on
        if (on) uiState.timingAdaptive = false
        resetTimingZoom(r)
        commitUi(r)
      },
    }),
    uiState.timingOverview && prep.zoom > ZOOM_FIT
      ? zoomChipNode(r, zoomLabelOf(prep.zoom), () => {
          resetTimingZoom(r)
          commitUi(r)
        })
      : null,
  ])
  const hint = ui.text(t("timing.trend.hint", { value: span(prep.timingBase.wall) }), {
    size: 11,
    color: r.palette.textBase,
    opacity: 0.5,
    noWrap: true,
  })
  const granularity = Segment(
    r,
    {
      key: "timing-granularity",
      items: [
        { value: "step", label: t("trend.steps") },
        { value: "turn", label: t("trend.turns") },
      ],
      value: uiState.timingGranularity,
      onChange: (value) => {
        const next = value === "turn" ? "turn" : "step"
        if (uiState.timingGranularity === next) return
        uiState.timingGranularity = next
        resetTimingZoom(r)
        commitUi(r)
      },
    },
  )
  const ctl = ui.row({ key: "timing-ctl", gap: 6, align: "center", wrap: true }, kids(hint, granularity))
  return [segment, ctl]
}

export function renderTimingTrendSection(r: RenderCtx, base: SessionBase): any {
  const t = r.env.T
  const uiState = r.ui
  const prep = prepareTiming(r, base)
  const version = [
    "timing-trend-section",
    revOf(r, "ui"),
    revOf(r, "hover"),
    base.key,
    uiState.view,
    uiState.timingGranularity,
    uiState.timingAdaptive ? 1 : 0,
    uiState.timingOverview ? 1 : 0,
    uiState.timingHover ?? "-",
    uiState.trendHover ?? "-",
    uiState.selected ?? "-",
    uiState.timingZoom,
    uiState.timingPanX,
    prep.scroll?.left ?? 0,
    prep.renderFrom,
    prep.renderTo,
    imageVersion(prep.normalImage),
    imageVersion(prep.overviewImage),
    imageVersion(prep.transparentImage),
    r.width,
    r.palette.key,
    r.reducedMotion ? 1 : 0,
    localeOf(r),
  ].join("|")

  return r.view.Memo("timing-trend-section", version, () => {
    const children: any[] = [
      Muted(r, t("trend.counts", { turns: String(base.turnCount), steps: historyPartialOf(r) ? "…" : String(base.steps.length) }), { size: 11 }),
    ]
    if (prep.timingBase.rows.length === 0) {
      children.push(Muted(r, t("timing.trend.empty")))
    } else {
      children.push(timingDetailNode(prep))
      if (!prep.overview) children.push(normalTimingChartNode(prep))
      else children.push(overviewTimingNode(prep))
    }
    return Section(
      r,
      { title: t("timing.trend.title"), key: "timing-trend", actions: timingToolbar(r, prep) },
      ...children,
    )
  })
}

// Re-export the pure helpers other browser sections may want while wiring.
export { buildTrendBase, buildTrendView, buildTimingBase, timingKeyOfTrend, trendKeyOfTiming }
export type { TrendBase, TrendView, TimingBase }
