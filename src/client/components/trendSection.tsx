import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { CATEGORY_ORDER } from "../../shared/estimate.ts"
import { clock, fmt, percent, span, type MilestoneGroup, type MilestoneKind } from "../../shared/report.ts"
import type { TokenStepRow, TokenTurnRow } from "../../shared/tokens.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT, TREND_PITCH } from "../styleMetrics.ts"
import { CATEGORY_COLOR, MILESTONE_COLOR, MILESTONE_GLYPH, TREND_DURATION_COLOR } from "../colors.ts"
import { milestoneFlagDetailOf, milestoneFlagTitleOf, milestoneKindLabelOf, milestoneSummaryOf } from "../milestoneText.ts"
import { Dot, Section, TrendBriefChip, TrendBriefRow, TrendChartBar } from "./common.tsx"
import { flagTipPlacementOf, flagTipRows, FlagTip, type FlagTipData } from "./flagTip.tsx"
import { createTrendModel } from "../models/trend.ts"
import { createTimingModel } from "../models/timing.ts"
import { createBrowserModel } from "../models/browser.ts"
import { createSessionModel } from "../models/session.ts"
import { layoutRibbonMilestones, RIBBON_FALLBACK_WIDTH } from "../ribbonLayout.ts"
import { createOverviewZoom, maxZoomOf } from "../overviewZoom.ts"
import { overviewTicksOf, stepTickOf, visibleTurnLabels, moveTurnFocus, turnTabStopOf } from "../trendTicks.ts"
import type { BrowserUi } from "./browserPanel.tsx"

export interface TrendSectionProps {
  readonly session: ReturnType<typeof createSessionModel>
  readonly trend: ReturnType<typeof createTrendModel>
  readonly timing: ReturnType<typeof createTimingModel>
  readonly browser: ReturnType<typeof createBrowserModel>
  readonly ui: BrowserUi
  readonly attachTrendScroll: (el: HTMLDivElement) => void
  readonly attachTimingScroll: (el: HTMLDivElement) => void
  readonly attachBrowserAnchor: (el: HTMLElement) => void
  readonly attachBrowserSelect: (el: HTMLSelectElement) => void
  readonly measureTrendWindow: (el: HTMLDivElement) => void
  readonly measureTimingWindow: (el: HTMLDivElement) => void
  readonly refreshTrendWindow: () => void
  readonly refreshTimingWindow: () => void
  readonly scrollToBrowser: () => void
}

export function TrendSection(props: TrendSectionProps) {
  const ctx = usePlugin()
  const { steps, turnCount } = props.session
  const { trendRows, trendIndexOf, trendRender, trendMissingCount, trendDeltas, trendLegend, trendMaxima, trendDurationLabels, trendWidth, trendSelected, trendActive, trendRowLabel, trendRibbonMarker, trendActiveDelta, trendActiveNet, trendActiveStep, trendCacheRate, trendBrief, trendGroups, trendDurationLines, trendAxisLabels, trendRibbonAxisLabels, trendRibbon, trendMilestones, trendMilestoneKinds, trendRibbonMilestones } = props.trend
  const { selectStep, hoverTrendRow, measureTrendWindow, focusBrief, setTrendAdaptive, setBrowserRowQuery, setTrendRibbonCat, trendRibbonCat, trendAdaptive, setTrendOverview, granularity, setGranularity, setTrendMode, trendMode, setBrowserFlat, setBrowserOpen, setTrendDuration, trendHover, turnStepCounts, trendDuration, trendOverview, rememberChartScroll } = props.ui
  const zoom = createOverviewZoom({
    enabled: () => trendOverview(),
    maxZoom: (pane) => maxZoomOf(pane, Math.max(1, trendRows().length - 1)),
    resetOn: () => `${trendOverview()}|${granularity()}|${trendMode()}|${trendRows()[0]?.id ?? ""}`,
  })
  const overviewTicks = createMemo(() => overviewTicksOf(trendRows(), granularity()))
  const turnTabStop = createMemo(() => turnTabStopOf(trendGroups(), trendActive()?.turn))
  const turnLabels = createMemo(() => {
    if (!trendOverview()) return []
    return visibleTurnLabels(trendGroups(), zoom.contentWidth())
  })
  const turnTitle = (turn: number, count: number) =>
    ctx.t("trend.turnLabel", { turn: String(turn), steps: String(turnStepCounts().get(turn) ?? count) })
  const selectedRibbonIndex = () => {
    const row = trendSelected()
    return row === undefined ? undefined : trendIndexOf().get(row.id)
  }
  const selectedRibbon = (item: { index: number; to: number }) => {
    const index = selectedRibbonIndex()
    return index !== undefined && index >= item.index && index <= item.to
  }
  const [bandWidth, setBandWidth] = createSignal(0)
  let bandObserver: ResizeObserver | undefined
  const attachBand = (el: HTMLDivElement) => {
    setBandWidth(el.clientWidth)
    if (typeof ResizeObserver === "undefined") return
    bandObserver = new ResizeObserver(() => setBandWidth(el.clientWidth))
    bandObserver.observe(el)
  }
  createEffect(() => {
    if (trendOverview()) return
    bandObserver?.disconnect()
    bandObserver = undefined
  })
  onCleanup(() => bandObserver?.disconnect())
  const [milestoneFilter, setMilestoneFilter] = createSignal<ReadonlySet<MilestoneKind>>(new Set())
  const filteringKinds = () => milestoneFilter().size > 0
  const kindVisible = (kind: MilestoneKind) => !filteringKinds() || milestoneFilter().has(kind)
  const toggleMilestoneKind = (kind: MilestoneKind) => {
    setMilestoneFilter((previous) => {
      const next = new Set(previous)
      if (next.has(kind)) next.delete(kind)
      else next.add(kind)
      return next
    })
  }
  const clearMilestoneFilter = () => setMilestoneFilter(new Set<MilestoneKind>())
  const activeFilterLabels = () =>
    trendMilestoneKinds()
      .filter((kind) => milestoneFilter().has(kind))
      .map((kind) => milestoneKindLabelOf(ctx.t, kind))
      .join(" · ")
  const filterGroup = (group: MilestoneGroup | undefined): MilestoneGroup | undefined => {
    if (group === undefined || !filteringKinds()) return group
    const filter = milestoneFilter()
    const flags = group.flags.filter((flag) => filter.has(flag.kind))
    if (flags.length === 0) return undefined
    return { ...group, flags, lead: flags[0].kind, total: flags.reduce((sum, flag) => sum + flag.count, 0) }
  }
  const filteredMilestones = createMemo(() => {
    if (!filteringKinds()) return trendMilestones()
    const map = new Map<string, MilestoneGroup>()
    for (const [id, group] of trendMilestones()) {
      const filtered = filterGroup(group)
      if (filtered !== undefined) map.set(id, filtered)
    }
    return map
  })
  const filteredRibbonMilestones = createMemo(() =>
    trendRibbonMilestones().flatMap((item) => {
      const group = filterGroup(item.group)
      return group === undefined ? [] : [{ ...item, group }]
    }),
  )
  const ribbonItems = createMemo(() =>
    layoutRibbonMilestones(filteredRibbonMilestones(), bandWidth() || RIBBON_FALLBACK_WIDTH, trendRows().length),
  )
  const [ribbonFocus, setRibbonFocus] = createSignal(0)
  const ribbonTabIndex = (index: number) => {
    const items = ribbonItems()
    const active = Math.min(ribbonFocus(), Math.max(0, items.length - 1))
    return index === active ? 0 : -1
  }
  // Keep the tab stop on the pinned bucket without stealing focus while arrows move it.
  createEffect(
    on(selectedRibbonIndex, (index) => {
      if (index === undefined) return
      const match = ribbonItems().findIndex((item) => index >= item.index && index <= item.to)
      if (match >= 0) setRibbonFocus(match)
    }),
  )
  const [barFocusID, setBarFocusID] = createSignal<string>()
  createEffect(
    on(() => trendSelected()?.id, (id) => {
      if (id !== undefined) setBarFocusID(id)
    }),
  )
  const barTabID = () => {
    const rows = trendRows()
    const { from, to } = trendRender()
    const inWindow = (id: string | undefined) => {
      if (id === undefined) return false
      const index = trendIndexOf().get(id)
      return index !== undefined && index >= from && index <= to
    }
    if (inWindow(barFocusID())) return barFocusID()
    const selected = trendSelected()?.id
    if (inWindow(selected)) return selected
    return rows[from]?.id
  }
  let trendScrollEl: HTMLDivElement | undefined
  const attachTrend = (el: HTMLDivElement) => {
    trendScrollEl = el
    props.attachTrendScroll(el)
  }
  const focusBarAt = (index: number) => {
    const scroll = trendScrollEl!
    const row = trendRows()[index]!
    setBarFocusID(row.id)
    scroll.scrollLeft = Math.max(0, index * TREND_PITCH - scroll.clientWidth / 2)
    let tries = 0
    const tick = () => {
      const bar = scroll.querySelector<HTMLElement>(`.oc-trend-bar[data-index="${index}"]`)
      if (bar !== null) {
        bar.focus()
        return
      }
      if (tries++ < 4) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }
  const moveRibbonFocus = (event: KeyboardEvent, index: number) => {
    let target: number
    if (event.key === "ArrowLeft") target = index - 1
    else if (event.key === "ArrowRight") target = index + 1
    else if (event.key === "Home") target = 0
    else if (event.key === "End") target = ribbonItems().length - 1
    else return
    const band = (event.currentTarget as HTMLElement).closest(".oc-trend-ribbon-band")
    const buttons = band === null ? [] : [...band.querySelectorAll<HTMLButtonElement>(".oc-ribbon-flag")]
    if (buttons.length === 0) return
    event.preventDefault()
    const next = Math.min(Math.max(0, target), buttons.length - 1)
    setRibbonFocus(next)
    buttons[next]?.focus()
  }
  const flaggedRowIDs = createMemo(() => {
    const groups = filteredMilestones()
    const ids: string[] = []
    for (const row of trendRows()) {
      if (groups.has(row.id)) ids.push(row.id)
    }
    return ids
  })
  const currentFlagIndex = () => flaggedRowIDs().indexOf(trendActive()!.id)
  const flagIndexAt = (id: string) => trendIndexOf().get(id) ?? -1
  const jumpFlag = (direction: -1 | 1) => {
    const ids = flaggedRowIDs()
    const index = flagIndexAt(trendActive()!.id)
    let target: string | undefined
    if (direction > 0) {
      target = ids.find((id) => flagIndexAt(id) > index)
    } else {
      for (let at = ids.length - 1; at >= 0; at--) {
        if (flagIndexAt(ids[at]) < index) {
          target = ids[at]
          break
        }
      }
    }
    // The nav buttons disable at the ends, so an enabled click always finds a target.
    selectStep(target!)
  }
  const flagNavEnd = (direction: -1 | 1) => {
    const index = flagIndexAt(trendActive()!.id)
    const ids = flaggedRowIDs()
    return direction > 0
      ? !ids.some((id) => flagIndexAt(id) > index)
      : !ids.some((id) => flagIndexAt(id) < index)
  }
  const flagPosition = () => {
    const current = currentFlagIndex()
    return `${current < 0 ? "–" : current + 1}/${flaggedRowIDs().length}`
  }
  const [hoveredBucketRow, setHoveredBucketRow] = createSignal<string>()
  const hoveredBucket = createMemo(() => {
    const id = hoveredBucketRow()
    return id === undefined ? undefined : ribbonItems().find((item) => item.rowID === id)
  })
  const selectedBucket = createMemo(() => {
    const index = selectedRibbonIndex()
    return index === undefined ? undefined : ribbonItems().find((item) => index >= item.index && index <= item.to)
  })
  const hoveredRowIndex = () => {
    const id = trendHover()
    return id === undefined ? undefined : trendIndexOf().get(id)
  }
  const previewBucket = createMemo(() => {
    const index = hoveredRowIndex()
    return index === undefined ? undefined : ribbonItems().find((item) => index >= item.index && index <= item.to)
  })
  // The icon marks the bucket containing the pinned step, while only a hovered/pinned representative opens its summary.
  const activeBucket = createMemo(() => hoveredBucket() ?? selectedBucket())
  const previewMarker = (item: { rowID: string }) =>
    previewBucket()?.rowID === item.rowID && activeBucket()?.rowID !== item.rowID
  const bucketDetail = createMemo(() => {
    const item = activeBucket()
    if (item === undefined || item.to <= item.index) return undefined
    if (hoveredBucket() !== undefined) return item
    return trendSelected()?.id === item.rowID && trendActive()?.id === item.rowID ? item : undefined
  })
  const detailMilestones = createMemo(() => {
    const bucket = bucketDetail()
    if (bucket !== undefined) return bucket.group
    const active = trendActive()
    return active === undefined ? undefined : filteredMilestones().get(active.id)
  })
  const hiddenFlagCount = createMemo(() => {
    if (!filteringKinds()) return 0
    const group = trendMilestones().get(trendActive()!.id)
    return group === undefined ? 0 : group.flags.filter((flag) => !milestoneFilter().has(flag.kind)).length
  })
  const bucketRangeText = (item: { index: number; to: number }): string => {
    const rows = trendRows()
    const first = rows[item.index]!
    const last = rows[item.to]!
    if (granularity() === "step") {
      const a = first as TokenStepRow
      const b = last as TokenStepRow
      return a.turn === b.turn
        ? ctx.t("events.range", { t: String(a.turn), a: String(a.step), b: String(b.step) })
        : ctx.t("events.rangeTo", {
            a: String(a.turn),
            as: String(a.step),
            b: String(b.turn),
            bs: String(b.step),
          })
    }
    const a = first as TokenTurnRow
    const b = last as TokenTurnRow
    return a.turn === b.turn
      ? ctx.t("trend.turnLabel", { turn: String(a.turn), steps: String(b.steps) })
      : ctx.t("trend.bucketTurns", { from: String(a.turn), to: String(b.turn) })
  }
  const bucketSpanOf = (item: { index: number; to: number } | undefined) => {
    const count = trendRows().length
    if (item === undefined || count <= 1) return undefined
    const xOf = (index: number) => (index / (count - 1)) * 1000
    const width = xOf(item.to) - xOf(item.index)
    return width > 0 ? { x: xOf(item.index), width } : undefined
  }
  const [flagTip, setFlagTip] = createSignal<FlagTipData>()
  const hideBucketTip = () => setFlagTip(undefined)
  const showBucketTip = (el: Element, item: { index: number; to: number; rowID: string; group: MilestoneGroup }) => {
    const row = trendRows()[trendIndexOf().get(item.rowID)!]
    const merged = item.to > item.index
    const range = merged ? ctx.t("trend.bucketRange", { range: bucketRangeText(item) }) : undefined
    const rep = merged ? `${ctx.t("trend.bucketRep")} ${trendRowLabel(row)}` : trendRowLabel(row)
    const limit = merged ? 5 : item.group.flags.length
    const more = item.group.flags.length - limit
    setFlagTip({
      ...flagTipPlacementOf(el),
      anchor: el,
      header: range ?? rep,
      ...(range !== undefined ? { meta: rep } : {}),
      rows: flagTipRows(ctx.t, item.group, !merged, limit),
      ...(more > 0 ? { moreText: ctx.t("trend.moreKinds", { n: String(more) }) } : {}),
      footer: ctx.t("trend.openFlag"),
    })
  }
  const activeBucketSpan = createMemo(() => bucketSpanOf(activeBucket()))
  const previewBucketSpan = createMemo(() => {
    const item = previewBucket()
    return item !== undefined && activeBucket()?.rowID !== item.rowID ? bucketSpanOf(item) : undefined
  })
  let detailEl: HTMLDivElement | undefined
  createEffect(() => {
    trendActive()?.id
    if (detailEl !== undefined) detailEl.scrollTop = 0
  })
  return (
    <>
        <Section
          title={ctx.t("trend.title")}
          headerActions={
            <>
              <span class="oc-segment">
                <button
                  type="button"
                  class="oc-ctx-hover oc-segment-btn" classList={{ "oc-segment-btn-on": trendAdaptive() }}
                  title={ctx.t("trend.adaptiveHint")}
                  onClick={() => {
                    const on = !trendAdaptive()
                    setTrendAdaptive(on)
                    if (on) {
                      setTrendOverview(false)
                      props.refreshTrendWindow()
                    }
                  }}
                >
                  {ctx.t("trend.adaptive")}
                </button>
                <button
                  type="button"
                  class="oc-ctx-hover oc-segment-btn" classList={{ "oc-segment-btn-on": trendDuration() }}
                  onClick={() => setTrendDuration((value) => !value)}
                >
                  {ctx.t("trend.duration")}
                </button>
                <button
                  type="button"
                  class="oc-ctx-hover oc-segment-btn" classList={{ "oc-segment-btn-on": trendOverview() }}
                  title={ctx.t("trend.overviewTip")}
                  onClick={() => {
                    const on = !trendOverview()
                    setTrendOverview(on)
                    if (on) setTrendAdaptive(false)
                  }}
                >
                  {ctx.t("trend.overview")}
                </button>
                <Show when={trendOverview() && zoom.zoomed()}>
                  <button
                    type="button"
                    class="oc-ctx-hover oc-zoom-chip"
                    title={ctx.t("trend.zoomReset")}
                    aria-label={`${zoom.label()} · ${ctx.t("trend.zoomReset")}`}
                    onClick={zoom.reset}
                  >
                    {zoom.label()}
                  </button>
                </Show>
              </span>
              <span class="oc-trend-ctl">
                <span class="oc-segment">
                  <button
                    type="button"
                    class="oc-ctx-hover oc-segment-btn" classList={{ "oc-segment-btn-on": granularity() === "step" }}
                    onClick={() => setGranularity("step")}
                  >
                    {ctx.t("trend.steps")}
                  </button>
                  <button
                    type="button"
                    class="oc-ctx-hover oc-segment-btn" classList={{ "oc-segment-btn-on": granularity() === "turn" }}
                    onClick={() => setGranularity("turn")}
                  >
                    {ctx.t("trend.turns")}
                  </button>
                </span>
                <span class="oc-segment" title={ctx.t("trend.modeHint")}>
                  <button
                    type="button"
                    class="oc-ctx-hover oc-segment-btn" classList={{ "oc-segment-btn-on": trendMode() === "total" }}
                    onClick={() => setTrendMode("total")}
                  >
                    {ctx.t("trend.total")}
                  </button>
                  <button
                    type="button"
                    class="oc-ctx-hover oc-segment-btn" classList={{ "oc-segment-btn-on": trendMode() === "delta" }}
                    onClick={() => {
                      setTrendMode("delta")
                      if (!trendOverview()) setTrendAdaptive(true)
                    }}
                  >
                    {ctx.t("trend.delta")}
                  </button>
                </span>
              </span>
            </>
          }
        >
          <div class="oc-trend-note">
            <span class="oc-muted">{ctx.t("trend.counts", { turns: String(turnCount()), steps: String(steps().length) })}</span>
            <span class="oc-muted">{ctx.t("trend.hint")}</span>
            <Show when={trendMissingCount() > 0}>
              <span class="oc-text-warn">
                {ctx.t("trend.headerMissingCount", { n: String(trendMissingCount()) })}
              </span>
            </Show>
            <Show when={filteringKinds()}>
              <span class="oc-trend-filter">
                <span>{ctx.t("trend.filterActive", { kinds: activeFilterLabels() })}</span>
                <button
                  type="button"
                  class="oc-ctx-hover oc-trend-filter-clear"
                  title={ctx.t("trend.clearFilter")}
                  aria-label={ctx.t("trend.clearFilter")}
                  onClick={clearMilestoneFilter}
                >
                  ×
                </button>
              </span>
            </Show>
            <Show when={flaggedRowIDs().length > 0}>
              <span class="oc-trend-flag-nav">
                <button
                  type="button"
                  class="oc-ctx-hover oc-segment-btn"
                  title={ctx.t("trend.prevFlag")}
                  aria-label={ctx.t("trend.prevFlag")}
                  disabled={flagNavEnd(-1)}
                  onClick={() => jumpFlag(-1)}
                >
                  ‹
                </button>
                <span class="oc-faint" aria-hidden="true">
                  {flagPosition()}
                </span>
                <button
                  type="button"
                  class="oc-ctx-hover oc-segment-btn"
                  title={ctx.t("trend.nextFlag")}
                  aria-label={ctx.t("trend.nextFlag")}
                  disabled={flagNavEnd(1)}
                  onClick={() => jumpFlag(1)}
                >
                  ›
                </button>
              </span>
            </Show>
          </div>
          <Show when={trendRows().length > 0} fallback={<span class="oc-muted">{ctx.t("trend.empty")}</span>}>
            <Show when={trendActive()}>
              {(row) => (
                <div class="oc-trend-detail oc-trend-detail-flags" ref={(el) => (detailEl = el)}>
                  <div class="oc-trend-meta">
                    <Show when={bucketDetail()}>
                      <span class="oc-faint">{ctx.t("trend.bucketRep")}</span>
                    </Show>
                    <b>{trendRowLabel(row())}</b>
                    <Show when={bucketDetail()}>
                      {(item) => (
                        <span class="oc-faint">{ctx.t("trend.bucketRange", { range: bucketRangeText(item()) })}</span>
                      )}
                    </Show>
                    <span class="oc-faint">{clock(row().at)}</span>
                    <span>{ctx.t("trend.estimated", { value: fmt(row().total) })}</span>
                    <Show when={trendMode() === "delta"}>
                      <span classList={{ "oc-text-good": trendActiveNet() >= 0, "oc-text-bad": trendActiveNet() < 0 }}>
                        {trendActiveNet() >= 0 ? "+" : ""}
                        {fmt(trendActiveNet())}
                      </span>
                    </Show>
                    <span class="oc-faint">{span(row().duration)}</span>
                    <Show when={row().wait > 0}>
                      <span class="oc-faint">{ctx.t("timing.questionExcluded", { value: span(row().wait) })}</span>
                    </Show>
                    <Show when={row().delegation > 0}>
                      <span class="oc-faint">{ctx.t("timing.delegationExcluded", { value: span(row().delegation) })}</span>
                    </Show>
                    <Show when={row().headerMissing}>
                      <span class="oc-faint oc-text-warn">{ctx.t("trend.headerMissing")}</span>
                    </Show>
                  </div>
                  <Show when={detailMilestones()}>
                    {(group) => (
                      <div class="oc-trend-milestones">
                        <For each={group().flags}>
                          {(flag) => (
                            <div class="oc-milestone-row" title={milestoneFlagTitleOf(ctx.t, flag)}>
                              <span class="oc-milestone-glyph" style={{ color: MILESTONE_COLOR[flag.kind] }}>
                                {MILESTONE_GLYPH[flag.kind]}
                              </span>
                              <span class="oc-milestone-kind">{milestoneKindLabelOf(ctx.t, flag.kind)}</span>
                              <Show when={milestoneFlagDetailOf(ctx.t, flag)}>
                                {(text) => <span class="oc-milestone-text">{text()}</span>}
                              </Show>
                              <Show when={flag.count > 1}>
                                <span class="oc-milestone-count">×{flag.count}</span>
                              </Show>
                            </div>
                          )}
                        </For>
                      </div>
                    )}
                  </Show>
                  <Show when={hiddenFlagCount() > 0}>
                    <div class="oc-muted oc-trend-filter-note">
                      {ctx.t("trend.hiddenFlags", { n: String(hiddenFlagCount()) })}
                    </div>
                  </Show>
                  <div class="oc-hero">
                    <div class="oc-hero-block">
                      <span class="oc-faint">{ctx.t("trend.input")}</span>
                      <span class="oc-hero-value">{fmt(row().prompt)}</span>
                    </div>
                    <div class="oc-hero-block">
                      <span class="oc-faint">{ctx.t("trend.output")}</span>
                      <span class="oc-hero-value">{fmt(row().output)}</span>
                    </div>
                    <div class="oc-hero-block">
                      <span class="oc-faint">{ctx.t("trend.cacheRate")}</span>
                      <span class="oc-hero-value">{trendCacheRate()}</span>
                      <Show when={trendActiveStep()}>
                        {(step) => (
                          <span class="oc-faint">
                            {ctx.t("trend.cache", { read: fmt(step().cacheRead), write: fmt(step().cacheWrite) })}
                          </span>
                        )}
                      </Show>
                    </div>
                  </div>
                  <Show
                    when={trendMode() === "total"}
                    fallback={
                      <div class="oc-chip-row">
                        <For each={CATEGORY_ORDER.filter((category) => (trendActiveDelta()?.[category] ?? 0) !== 0)}>
                          {(category) => {
                            const value = () => trendActiveDelta()![category]
                            return (
                              <span class="oc-chip">
                                <Dot color={CATEGORY_COLOR[category]} />
                                <span class="oc-chip-name">{ctx.t(`category.${category}`)}</span>
                                <span class="oc-chip-value" classList={{ "oc-text-good": value() > 0, "oc-text-bad": value() <= 0 }}>
                                  {value() > 0 ? "+" : ""}
                                  {fmt(value())}
                                </span>
                              </span>
                            )
                          }}
                        </For>
                      </div>
                    }
                  >
                    <div class="oc-chip-row">
                      <For each={CATEGORY_ORDER.filter((category) => row().byCategory[category] > 0)}>
                        {(category) => (
                          <span class="oc-chip">
                            <Dot color={CATEGORY_COLOR[category]} />
                            <span class="oc-chip-name">{ctx.t(`category.${category}`)}</span>
                            <span class="oc-chip-value">{fmt(row().byCategory[category])}</span>
                            <span class="oc-chip-name">{percent(row().byCategory[category], row().total)}</span>
                          </span>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              )}
            </Show>
            <Show when={!trendOverview()}>
            <div class="oc-row-gap-8">
              <div class="oc-trend-axis oc-trend-axis-flags">
                <For each={trendAxisLabels()}>{(label) => <span>{label}</span>}</For>
              </div>
              <div
                class="oc-trend-scroll"
                ref={(el) => attachTrend(el)}
                onScroll={(event) => {
                  rememberChartScroll("trend", event.currentTarget)
                  measureTrendWindow(event.currentTarget)
                }}
                onMouseLeave={() => hoverTrendRow(undefined)}
              >
                <div class="oc-trend-canvas oc-trend-canvas-flags" style={{ width: `${trendWidth()}px` }}>
                  <div class="oc-trend-grid">
                    <div class="oc-trend-grid-line oc-trend-grid-0" />
                    <div class="oc-trend-grid-line oc-trend-grid-25" />
                    <div class="oc-trend-grid-line oc-trend-grid-50" />
                    <div class="oc-trend-grid-line oc-trend-grid-75" />
                    <div class="oc-trend-grid-line oc-trend-grid-100" />
                  </div>
                  <div class="oc-trend-plot">
                    <Show when={trendRender().from > 0}>
                      <div
                        style={{
                          width: `${trendRender().from * TREND_PITCH - TREND_GAP}px`,
                          "flex-shrink": 0,
                        }}
                      />
                    </Show>
                    <For each={trendRows().slice(trendRender().from, trendRender().to + 1)}>
                      {(row) => {
                        const at = () => trendIndexOf().get(row.id) ?? 0
                        const stepTick = () => stepTickOf(granularity(), at())
                        return (
                          <>
                            <TrendChartBar
                              row={row}
                              label={trendRowLabel(row)}
                              delta={trendDeltas()[at()]}
                              mode={trendMode()}
                              maxTotal={trendMaxima().maxTotal}
                              maxUp={trendMaxima().maxUp}
                              maxDown={trendMaxima().maxDown}
                              selected={trendSelected()?.id === row.id}
                              hovered={trendHover() === row.id}
                              tabIndex={barTabID() === row.id ? 0 : -1}
                              rowIndex={at()}
                              rowCount={trendRows().length}
                              milestones={filteredMilestones().get(row.id)}
                              onHover={hoverTrendRow}
                              onFocus={() => setBarFocusID(row.id)}
                              onFocusIndex={focusBarAt}
                              onSelect={selectStep}
                              onPick={(category) => {
                                selectStep(row.id)
                                setBrowserFlat(false)
                                setBrowserOpen(category)
                                setBrowserRowQuery("")
                                props.scrollToBrowser()
                              }}
                            />
                            <Show when={stepTick()}>
                              <span
                                class="oc-trend-step-flag"
                                style={{ left: `${at() * TREND_PITCH + TREND_BAR - 1}px` }}
                                aria-hidden="true"
                              >
                                <span class="oc-trend-tick-label">{stepTick()}</span>
                              </span>
                            </Show>
                          </>
                        )
                      }}
                    </For>
                    <Show when={trendRender().to < trendRows().length - 1}>
                      <div
                        style={{
                          width: `${(trendRows().length - 1 - trendRender().to) * TREND_PITCH - TREND_GAP}px`,
                          "flex-shrink": 0,
                        }}
                      />
                    </Show>
                  </div>
                  <Show when={trendDuration() && trendDurationLines().length > 0}>
                    <svg
                      class="oc-trend-overlay"
                      style={{ width: `${trendWidth()}px`, height: `${TREND_HEIGHT}px` }}
                      viewBox={`0 0 ${trendWidth()} ${TREND_HEIGHT}`}
                      preserveAspectRatio="none"
                    >
                      <For each={trendDurationLines()}>
                        {(points) => (
                          <>
                            <polyline
                              points={points}
                              fill="none"
                              stroke="color-mix(in srgb, currentColor 55%, transparent)"
                              stroke-width="4.5"
                              opacity="0.35"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            />
                            <polyline
                              points={points}
                              fill="none"
                              stroke={TREND_DURATION_COLOR}
                              stroke-width="2.2"
                              opacity="0.95"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            />
                          </>
                        )}
                      </For>
                    </svg>
                  </Show>
                  <div class="oc-trend-turns" style={{ width: `${trendWidth()}px` }} onMouseLeave={() => hoverTrendRow(undefined)}>
                    <For each={trendGroups()}>
                      {(group, index) => (
                        <button
                          type="button"
                          class="oc-ctx-hover oc-trend-turn"
                          classList={{ "oc-trend-turn-active": trendActive()?.turn === group.turn }}
                          tabIndex={index() === turnTabStop() ? 0 : -1}
                          style={{ width: `${group.count * (TREND_BAR + TREND_GAP) - TREND_GAP}px` }}
                          title={turnTitle(group.turn, group.count)}
                          aria-label={turnTitle(group.turn, group.count)}
                          onFocus={() => hoverTrendRow(group.id)}
                          onMouseEnter={() => hoverTrendRow(group.id)}
                          onKeyDown={(event) => moveTurnFocus(event, index())}
                          onClick={() => selectStep(group.id)}
                        >
                          {group.turn}
                        </button>
                      )}
                    </For>
                  </div>
                </div>
              </div>
              <Show when={trendDuration()}>
                <div class="oc-trend-axis oc-trend-axis-left oc-trend-axis-flags">
                  <For each={trendDurationLabels()}>{(label) => <span>{label}</span>}</For>
                </div>
              </Show>
            </div>
            </Show>
            <Show when={trendOverview()}>
              <div class="oc-row-gap-8" ref={(el) => zoom.attachWheel(el)}>
                <div class="oc-trend-axis oc-trend-axis-flush oc-trend-axis-ribbon">
                  <For each={trendRibbonAxisLabels()}>{(label) => <span>{label}</span>}</For>
                </div>
                <div class="oc-trend-ribbon-main oc-trend-ribbon-scroll" ref={(el) => zoom.attach(el)}>
                  <div class="oc-trend-ribbon-canvas" style={{ width: zoom.width() }}>
                  <div class="oc-trend-ribbon-plot">
                  <For each={overviewTicks()}>
                    {(tick) => (
                      <span class="oc-trend-tick" style={{ left: `${tick.x}%` }} aria-hidden="true">
                        <span class="oc-trend-tick-label">{tick.label}</span>
                      </span>
                    )}
                  </For>
                  <div
                    class="oc-trend-ribbon-band"
                    ref={attachBand}
                    onMouseLeave={() => {
                      setHoveredBucketRow(undefined)
                      hoverTrendRow(undefined)
                      hideBucketTip()
                    }}
                  >
                    <For each={ribbonItems()}>
                      {(item, index) => {
                        const repRow = () => trendRows()[trendIndexOf().get(item.rowID)!]
                        const label = () => {
                          const row = repRow()
                          const range =
                            item.to > item.index
                              ? ctx.t("trend.bucketRange", { range: bucketRangeText(item) })
                              : undefined
                          const rep =
                            item.to > item.index
                              ? `${ctx.t("trend.bucketRep")} ${trendRowLabel(row)}`
                              : trendRowLabel(row)
                          return [range, rep, milestoneSummaryOf(ctx.t, item.group), ctx.t("trend.openFlag")]
                            .filter((part): part is string => part !== undefined && part !== "")
                            .join(" · ")
                        }
                        return (
                          <div
                            class="oc-ribbon-mark"
                            classList={{
                              "oc-ribbon-mark-start": item.align === "start",
                              "oc-ribbon-mark-end": item.align === "end",
                              "oc-ribbon-mark-active": hoveredBucketRow() === item.rowID || selectedRibbon(item),
                              "oc-ribbon-mark-preview": previewMarker(item),
                            }}
                            style={{ left: `${item.x}%`, "--oc-flag-color": MILESTONE_COLOR[item.group.lead] }}
                          >
                            <button
                              type="button"
                              class="oc-ribbon-flag"
                              classList={{ "oc-ribbon-flag-selected": selectedRibbon(item) }}
                              tabIndex={ribbonTabIndex(index())}
                              aria-label={label()}
                              aria-current={selectedRibbon(item) ? "true" : undefined}
                              onMouseEnter={(event) => {
                                setHoveredBucketRow(item.rowID)
                                hoverTrendRow(item.rowID)
                                showBucketTip(event.currentTarget, item)
                              }}
                              onMouseLeave={hideBucketTip}
                              onFocus={(event) => {
                                setRibbonFocus(index())
                                setHoveredBucketRow(item.rowID)
                                hoverTrendRow(item.rowID)
                                showBucketTip(event.currentTarget, item)
                              }}
                              onBlur={() => {
                                setHoveredBucketRow(undefined)
                                hoverTrendRow(undefined)
                                hideBucketTip()
                              }}
                              onKeyDown={(event) => moveRibbonFocus(event, index())}
                              onClick={() => selectStep(item.rowID)}
                            >
                              <For each={item.group.flags.slice(0, item.maxIcons)}>
                                {(flag, index) => (
                                  <span
                                    class="oc-ribbon-flag-item"
                                    style={{ "--oc-flag-color": MILESTONE_COLOR[flag.kind] }}
                                  >
                                    <span class="oc-ribbon-flag-glyph">{MILESTONE_GLYPH[flag.kind]}</span>
                                    <Show when={flag.count > 1}>
                                      <span class="oc-ribbon-flag-count">
                                        {flag.count > 9 ? "9+" : flag.count}
                                      </span>
                                    </Show>
                                    <Show
                                      when={
                                        item.group.flags.length > item.maxIcons &&
                                        index() === item.maxIcons - 1
                                      }
                                    >
                                      <span class="oc-ribbon-flag-count oc-ribbon-flag-more oc-ribbon-flag-more-corner">
                                        +{Math.min(9, item.group.flags.length - item.maxIcons)}
                                      </span>
                                    </Show>
                                  </span>
                                )}
                              </For>
                            </button>
                            <span class="oc-ribbon-pole" aria-hidden="true" />
                          </div>
                        )
                      }}
                    </For>
                  </div>
                  <svg
                    viewBox={`0 0 1000 ${TREND_HEIGHT}`}
                    preserveAspectRatio="none"
                    class="oc-trend-chart-box"
                    onMouseMove={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect()
                      const ratio = (event.clientX - rect.left) / Math.max(1, rect.width)
                      const index = Math.round(ratio * Math.max(0, trendRows().length - 1))
                      hoverTrendRow(trendRows()[index]?.id)
                    }}
                    onMouseLeave={() => {
                      hoverTrendRow(undefined)
                      setTrendRibbonCat(undefined)
                    }}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect()
                      const ratio = (event.clientX - rect.left) / Math.max(1, rect.width)
                      const index = Math.round(ratio * Math.max(0, trendRows().length - 1))
                      const row = trendRows()[index]
                      if (row) selectStep(row.id)
                    }}
                  >
                    <For each={trendRibbon().polygons}>
                      {(polygon) => (
                        <polygon
                          points={polygon.points}
                          fill={CATEGORY_COLOR[polygon.category]}
                          opacity={trendRibbonCat() === undefined || trendRibbonCat() === polygon.category ? 0.85 : 0.25}
                          onMouseEnter={() => setTrendRibbonCat(polygon.category)}
                          onMouseLeave={() => setTrendRibbonCat(undefined)}
                        />
                      )}
                    </For>
                    <Show when={previewBucketSpan()}>
                      {(span) => (
                        <rect
                          class="oc-trend-ribbon-span-preview"
                          x={span().x}
                          y={0}
                          width={span().width}
                          height={TREND_HEIGHT}
                          fill="currentColor"
                          opacity="0.06"
                          pointer-events="none"
                        />
                      )}
                    </Show>
                    <Show when={activeBucketSpan()}>
                      {(span) => (
                        <rect
                          class="oc-trend-ribbon-span"
                          x={span().x}
                          y={0}
                          width={span().width}
                          height={TREND_HEIGHT}
                          fill="currentColor"
                          opacity="0.12"
                          pointer-events="none"
                        />
                      )}
                    </Show>
                    <For each={ribbonItems()}>
                      {(item) => {
                        const x = (item.x / 100) * 1000
                        const color = MILESTONE_COLOR[item.group.lead]
                        return (
                          <g pointer-events="none">
                            <line
                              x1={x}
                              x2={x}
                              y1={0}
                              y2={TREND_HEIGHT}
                              stroke={color}
                              stroke-width="1"
                              stroke-dasharray="3 5"
                              opacity="0.28"
                            />
                            <circle cx={x} cy={TREND_HEIGHT - 1.5} r={1.5} fill={color} opacity="0.7" />
                          </g>
                        )
                      }}
                    </For>
                    <line
                      x1={trendRibbonMarker() ?? 0}
                      x2={trendRibbonMarker() ?? 0}
                      y1={0}
                      y2={TREND_HEIGHT}
                      stroke="currentColor"
                      opacity="0.4"
                      stroke-width="1"
                    />
                    <For each={[0.25, 0.5, 0.75, 1]}>
                      {(fraction) => (
                        <line
                          x1={fraction * 1000}
                          x2={fraction * 1000}
                          y1={0}
                          y2={TREND_HEIGHT}
                          stroke="currentColor"
                          opacity="0.15"
                          stroke-dasharray="3 3"
                        />
                      )}
                    </For>
                  </svg>
                  </div>
                  <div class="oc-trend-turns oc-trend-turns-overview" onMouseLeave={() => hoverTrendRow(undefined)}>
                    <For each={trendGroups()}>
                      {(group, index) => (
                        <button
                          type="button"
                          class="oc-ctx-hover oc-trend-turn"
                          classList={{ "oc-trend-turn-active": trendActive()?.turn === group.turn }}
                          tabIndex={index() === turnTabStop() ? 0 : -1}
                          style={{ width: `${(group.count / trendRows().length) * 100}%` }}
                          title={turnTitle(group.turn, group.count)}
                          aria-label={turnTitle(group.turn, group.count)}
                          onFocus={() => hoverTrendRow(group.id)}
                          onMouseEnter={() => hoverTrendRow(group.id)}
                          onKeyDown={(event) => moveTurnFocus(event, index())}
                          onClick={() => selectStep(group.id)}
                        >
                          <Show when={turnLabels()[index()]}>
                            <span class="oc-trend-turn-label">{group.turn}</span>
                          </Show>
                        </button>
                      )}
                    </For>
                  </div>
                  </div>
                </div>
              </div>
              <div class="oc-muted">
                {ctx.t("trend.overviewNote", { count: String(trendRows().length), max: fmt(trendRibbon().max) })}
              </div>
            </Show>
          </Show>
          <Show when={trendLegend().length > 0 || trendDuration()}>
            <div class="oc-legend">
              <For each={trendLegend()}>
                {(category) => (
                  <div class="oc-legend-item">
                    <Dot color={CATEGORY_COLOR[category]} />
                    <span class="oc-legend-label">{ctx.t(`category.${category}`)}</span>
                  </div>
                )}
              </For>
              <Show when={trendDuration()}>
                <div class="oc-legend-item">
                  <span
                    style={{
                      width: "14px",
                      height: "2px",
                      "border-radius": "1px",
                      background: TREND_DURATION_COLOR,
                      "flex-shrink": 0,
                    }}
                  />
                  <span class="oc-legend-label">{ctx.t("trend.duration")}</span>
                </div>
              </Show>
            </div>
          </Show>
          <Show when={trendMilestoneKinds().length > 0}>
            <div class="oc-legend" classList={{ "oc-legend-filtering": filteringKinds() }}>
              <span class="oc-faint">{ctx.t("milestone.legend")}</span>
              <For each={trendMilestoneKinds()}>
                {(kind) => {
                  const label = () => milestoneKindLabelOf(ctx.t, kind)
                  return (
                    <button
                      type="button"
                      class="oc-legend-item oc-legend-pick"
                      style={{ "--oc-legend-color": MILESTONE_COLOR[kind] }}
                      aria-pressed={kindVisible(kind)}
                      title={ctx.t("trend.filterKind", { kind: label() })}
                      onClick={() => toggleMilestoneKind(kind)}
                    >
                      <span class="oc-legend-glyph" style={{ color: MILESTONE_COLOR[kind] }}>
                        {MILESTONE_GLYPH[kind]}
                      </span>
                      <span class="oc-legend-label">{label()}</span>
                    </button>
                  )
                }}
              </For>
              <Show when={filteringKinds()}>
                <button
                  type="button"
                  class="oc-legend-item oc-legend-pick oc-legend-reset"
                  title={ctx.t("trend.clearFilter")}
                  onClick={clearMilestoneFilter}
                >
                  <span class="oc-legend-reset-mark" aria-hidden="true">
                    ×
                  </span>
                  <span class="oc-legend-label">{ctx.t("trend.allKinds")}</span>
                </button>
              </Show>
            </div>
          </Show>
          <Show when={trendBrief()}>
            {(brief) => (
              <div class="oc-trend-brief">
                <TrendBriefRow label={ctx.t("trend.brief.user")}>
                  <Show when={brief().opener} fallback={<span class="oc-faint">{ctx.t("trend.brief.none")}</span>}>
                    {(entry) => (
                      <TrendBriefChip entry={entry()} onClick={() => focusBrief(entry(), trendActive()!.id, false)} />
                    )}
                  </Show>
                </TrendBriefRow>
                <TrendBriefRow label={ctx.t("trend.brief.in")}>
                  <Show when={brief().inputs.length > 0} fallback={<span class="oc-faint">{ctx.t("trend.brief.noInputs")}</span>}>
                    <For each={brief().inputs.slice(0, 6)}>
                      {(entry) => <TrendBriefChip entry={entry} onClick={() => focusBrief(entry, trendActive()!.id, false)} />}
                    </For>
                    <Show when={brief().inputs.length > 6}>
                      <span class="oc-faint">+{brief().inputs.length - 6}</span>
                    </Show>
                  </Show>
                </TrendBriefRow>
                <TrendBriefRow label={ctx.t("trend.brief.response")}>
                  <Show when={brief().response.length > 0} fallback={<span class="oc-faint">{ctx.t("trend.brief.noResponse")}</span>}>
                    <For each={brief().response.slice(0, 6)}>
                      {(entry) => <TrendBriefChip entry={entry} onClick={() => focusBrief(entry, trendActive()!.id, true)} />}
                    </For>
                    <Show when={brief().response.length > 6}>
                      <span class="oc-faint">+{brief().response.length - 6}</span>
                    </Show>
                  </Show>
                </TrendBriefRow>
              </div>
            )}
          </Show>
        </Section>
        <Show when={flagTip()}>
          {(data) => <FlagTip data={data()} onDismiss={hideBucketTip} />}
        </Show>
    </>
  )
}
