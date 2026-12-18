import { CATEGORY_ORDER, type Category } from "../../shared/estimate.ts"
import { clock, fmt, percent, span, type MilestoneGroup } from "../../shared/report.ts"
import type { TokenStepRow, TokenTurnRow } from "../../shared/tokens.ts"
import { CATEGORY_COLOR, MILESTONE_COLOR, MILESTONE_GLYPH, TREND_DURATION_COLOR } from "../colors.ts"
import { chip, chipRow, color, dot, muted, segment, section, toggleButton } from "../components.ts"
import type { RenderContext } from "../components.ts"
import { milestoneFlagDetailOf, milestoneFlagTitleOf, milestoneKindLabelOf, milestoneSummaryOf } from "../milestoneText.ts"
import { layoutRibbonMilestones, type RibbonMarker } from "../ribbonLayout.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT, TREND_PITCH } from "../styleMetrics.ts"
import { overviewTicksOf, stepTickOf, visibleTurnLabels } from "../trendTicks.ts"

interface RibbonItemRender extends RibbonMarker {
  readonly maxIcons: number
  readonly align?: "start" | "end"
}

function clampPan(pan: number, zoom: number): number {
  const maxPan = Math.max(0, 1 - 1 / zoom)
  return Math.min(maxPan, Math.max(0, pan))
}

function buildRibbonSvg(
  palette: RenderContext["palette"],
  trend: ReturnType<RenderContext["store"]["trendModel"]>,
  from: number,
  to: number,
  markerItems: Array<{ rowId: string; group: MilestoneGroup; x: number }>,
  rowId: string | undefined,
): string {
  const rows = trend.trendRows
  const count = rows.length
  const slice = rows.slice(from, to + 1)
  const width = 1000
  const height = TREND_HEIGHT
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
  ]
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    const x = fraction * width
    parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="${palette.grid}" stroke-width="1" stroke-dasharray="3 3" opacity="0.8"/>`)
  }
  const n = slice.length
  const xOf = (index: number) => (n <= 1 ? width / 2 : (index / Math.max(1, n - 1)) * width)
  const delta = trend.trendRibbon.polygons.length > 0 && trend.trendRibbon.max > 0
  const max = Math.max(1, trend.trendRibbon.max)
  const acc = new Array<number>(n).fill(0)
  const polygons = trend.trendRibbon.polygons
  // Recompute visible ribbon polygons for the current slice from trendRows.
  const visiblePolygons: Array<{ category: Category; points: string }> = []
  for (const polygon of polygons) {
    const lower = acc.slice()
    const category = polygon.category
    let any = false
    for (let i = 0; i < n; i++) {
      const row = slice[i]
      const value =
        trend.trendMaxima.maxUp !== undefined && trend.trendRibbon.max < trend.trendMaxima.maxTotal
          ? Math.max(0, (trend as any).trendDeltas?.[from + i]?.[category] ?? 0)
          : row.byCategory[category]
      if (value > 0) any = true
      acc[i] += value
    }
    if (!any) continue
    const top: string[] = []
    const bottom: string[] = []
    for (let i = 0; i < n; i++) {
      const x = xOf(i)
      top.push(`${x.toFixed(2)},${(height - (acc[i] / max) * height).toFixed(2)}`)
      bottom.push(`${x.toFixed(2)},${(height - (lower[i] / max) * height).toFixed(2)}`)
    }
    visiblePolygons.push({ category, points: [...top, ...bottom.reverse()].join(" ") })
  }
  void delta
  for (const polygon of visiblePolygons) {
    parts.push(`<polygon points="${polygon.points}" fill="${CATEGORY_COLOR[polygon.category]}" opacity="0.85"/>`)
  }
  if (count > 0) {
    const xAt = (index: number) => {
      if (n <= 1) return width / 2
      const local = ((index - from) / Math.max(1, count - 1)) * (n - 1)
      return (local / Math.max(1, n - 1)) * width
    }
    for (const marker of markerItems) {
      const idx = trend.trendIndexOf.get(marker.rowId)
      if (idx === undefined || idx < from || idx > to) continue
      const x = xAt(idx)
      const c = MILESTONE_COLOR[marker.group.lead]
      parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="${c}" stroke-width="1" stroke-dasharray="3 5" opacity="0.4"/>`)
      parts.push(`<text x="${x}" y="12" text-anchor="middle" font-size="11" fill="${c}">${MILESTONE_GLYPH[marker.group.lead]}</text>`)
    }
    if (rowId !== undefined) {
      const idx = trend.trendIndexOf.get(rowId)
      if (idx !== undefined && idx >= from && idx <= to) {
        const x = xAt(idx)
        parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="${palette.text}" stroke-width="1" opacity="0.55"/>`)
      }
    }
  }
  parts.push("</svg>")
  return parts.join("")
}

function durationOverlaySvg(palette: RenderContext["palette"], lines: readonly string[], width: number): string {
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(1, Math.round(width))}" height="${TREND_HEIGHT}" viewBox="0 0 ${Math.max(1, Math.round(width))} ${TREND_HEIGHT}">`,
  ]
  for (const points of lines) {
    parts.push(`<polyline points="${points}" fill="none" stroke="${palette.bg}" stroke-width="4.5" opacity="0.4" stroke-linecap="round" stroke-linejoin="round"/>`)
    parts.push(`<polyline points="${points}" fill="none" stroke="${TREND_DURATION_COLOR}" stroke-width="2.2" opacity="0.95" stroke-linecap="round" stroke-linejoin="round"/>`)
  }
  parts.push("</svg>")
  return parts.join("")
}

export function renderTrendSection(ctx: RenderContext): any {
  const { ui, t, store, base, controller } = ctx
  const trend = store.trendModel(base)
  if (store.view !== "browser") return null
  const rows = trend.trendRows
  const width = Math.max(220, ctx.width - 88)
  const filtering = store.milestoneFilter.size > 0
  const filterMap = new Map<string, MilestoneGroup>()
  for (const [id, group] of trend.trendMilestones) {
    if (!filtering) {
      filterMap.set(id, group)
      continue
    }
    const flags = group.flags.filter((flag) => store.milestoneFilter.has(flag.kind))
    if (flags.length > 0) filterMap.set(id, { ...group, flags, lead: flags[0].kind, total: flags.reduce((sum, flag) => sum + flag.count, 0) })
  }
  const ribbonRaw = trend.trendRibbonMilestones.flatMap((item) => {
    const group = filterMap.get(item.rowID) ?? undefined
    if (group === undefined) return []
    const flags = filtering ? group.flags : item.group.flags
    return [{ ...item, group: { ...item.group, flags, lead: flags[0].kind, total: flags.reduce((sum, flag) => sum + flag.count, 0) } }]
  })
  const ribbonItems: RibbonItemRender[] = layoutRibbonMilestones(ribbonRaw, width, Math.max(1, rows.length))
  const activeRow = trend.trendActive
  const activeBucket = (() => {
    const hoveredId = store.trendHover
    if (hoveredId !== undefined) {
      const index = trend.trendIndexOf.get(hoveredId)
      if (index !== undefined) return ribbonItems.find((item) => index >= item.index && index <= item.to)
    }
    const selectedIndex = activeRow === undefined ? undefined : trend.trendIndexOf.get(activeRow.id)
    return selectedIndex === undefined ? undefined : ribbonItems.find((item) => selectedIndex >= item.index && selectedIndex <= item.to)
  })()
  const detailMilestones = activeBucket !== undefined && activeBucket.to > activeBucket.index ? activeBucket.group : activeRow === undefined ? undefined : filterMap.get(activeRow.id)
  const hiddenFlagCount = (() => {
    if (!filtering || activeRow === undefined) return 0
    const group = trend.trendMilestones.get(activeRow.id)
    return group === undefined ? 0 : group.flags.filter((flag) => !store.milestoneFilter.has(flag.kind)).length
  })()
  const flaggedIds: string[] = []
  for (const row of rows) if (filterMap.has(row.id)) flaggedIds.push(row.id)
  const activeId = activeRow?.id
  const activeFlagIndex = activeId === undefined ? -1 : flaggedIds.indexOf(activeId)
  const jumpFlag = (direction: -1 | 1) => {
    if (activeId === undefined) return
    let target: string | undefined
    if (direction > 0) target = flaggedIds.find((id) => (trend.trendIndexOf.get(id) ?? -1) > (trend.trendIndexOf.get(activeId) ?? -1))
    else {
      for (let i = flaggedIds.length - 1; i >= 0; i--) {
        if ((trend.trendIndexOf.get(flaggedIds[i]) ?? -1) < (trend.trendIndexOf.get(activeId) ?? -1)) {
          target = flaggedIds[i]
          break
        }
      }
    }
    if (target !== undefined) store.selectStep(target)
  }
  const flagNavEnd = (direction: -1 | 1) => {
    if (activeId === undefined) return true
    const current = trend.trendIndexOf.get(activeId) ?? -1
    return direction > 0
      ? !flaggedIds.some((id) => (trend.trendIndexOf.get(id) ?? -1) > current)
      : !flaggedIds.some((id) => (trend.trendIndexOf.get(id) ?? -1) < current)
  }
  const bucketRangeText = (item: { index: number; to: number }): string => {
    const first = rows[item.index]
    const last = rows[item.to]
    if (first === undefined || last === undefined) return ""
    if (store.granularity === "step") {
      const a = first as TokenStepRow
      const b = last as TokenStepRow
      return a.turn === b.turn
        ? t("events.range", { t: String(a.turn), a: String(a.step), b: String(b.step) })
        : t("events.rangeTo", { a: String(a.turn), as: String(a.step), b: String(b.turn), bs: String(b.step) })
    }
    const a = first as TokenTurnRow
    const b = last as TokenTurnRow
    return a.turn === b.turn
      ? t("trend.turnLabel", { turn: String(a.turn), steps: String(b.steps) })
      : t("trend.bucketTurns", { from: String(a.turn), to: String(b.turn) })
  }
  const selectedId = trend.trendSelected?.id

  const resetZoom = () => {
    store.trendZoom = 1
    store.trendPan = 0
  }
  const setAdaptive = (on: boolean) => {
    store.trendAdaptive = on
    if (on) store.trendOverview = false
    resetZoom()
    store.fire()
  }
  const setOverview = (on: boolean) => {
    store.trendOverview = on
    if (on) store.trendAdaptive = false
    resetZoom()
    store.fire()
  }
  const setMode = (mode: "total" | "delta") => store.setTrendMode(mode)
  const setGranularity = (value: "step" | "turn") => {
    store.setGranularity(value)
    resetZoom()
  }
  const headerActions = [
    segment(ctx, [
      { id: "adaptive", label: t("trend.adaptive"), active: store.trendAdaptive, title: t("trend.adaptiveHint"), onPress: () => setAdaptive(!store.trendAdaptive) },
      { id: "duration", label: t("trend.duration"), active: store.trendDuration, onPress: () => { store.trendDuration = !store.trendDuration; store.fire() } },
      { id: "overview", label: t("trend.overview"), active: store.trendOverview, title: t("trend.overviewTip"), onPress: () => setOverview(!store.trendOverview) },
    ]),
  ]
  if (store.trendOverview && store.trendZoom > 1) {
    headerActions.push(
      toggleButton(ctx, `×${String(Math.round(store.trendZoom * 10) / 10)}`, true, () => {
        resetZoom()
        store.fire()
      }, { title: t("trend.zoomReset"), key: "trend-zoom-chip" }),
    )
  }
  const controlActions = [
    segment(ctx, [
      { id: "steps", label: t("trend.steps"), active: store.granularity === "step", onPress: () => setGranularity("step") },
      { id: "turns", label: t("trend.turns"), active: store.granularity === "turn", onPress: () => setGranularity("turn") },
    ]),
    segment(ctx, [
      { id: "total", label: t("trend.total"), active: store.trendMode === "total", onPress: () => setMode("total") },
      { id: "delta", label: t("trend.delta"), active: store.trendMode === "delta", onPress: () => setMode("delta") },
    ]),
  ]
  const noteParts: any[] = [
    ui.text(t("trend.counts", { turns: String(base.turnCount), steps: String(base.steps.length) }), { size: 10, color: "text-faint" }),
    ui.text(t("trend.hint"), { size: 10, color: "text-faint", wrap: true, grow: 1 }),
  ]
  if (trend.trendMissingCount > 0) noteParts.push(ui.text(t("trend.headerMissingCount", { n: String(trend.trendMissingCount) }), { size: 10, color: "status-warning" }))
  if (filtering) {
    const labels = trend.trendMilestoneKinds.filter((kind) => store.milestoneFilter.has(kind)).map((kind) => milestoneKindLabelOf(t, kind)).join(" · ")
    noteParts.push(
      ui.row({ align: "center", gap: 4 }, [
        ui.text(t("trend.filterActive", { kinds: labels }), { size: 10, color: "text-weak" }),
        ui.button({ text: "×", size: "small", variant: "ghost", help: t("trend.clearFilter"), onPress: () => store.clearMilestoneFilter() }),
      ]),
    )
  }
  if (flaggedIds.length > 0) {
    noteParts.push(
      ui.row({ align: "center", gap: 3 }, [
        ui.button({
          text: "‹",
          size: "small",
          variant: "ghost",
          disabled: flagNavEnd(-1),
          help: t("trend.prevFlag"),
          onPress: () => jumpFlag(-1),
        }),
        ui.text(activeFlagIndex < 0 ? `–/${flaggedIds.length}` : `${activeFlagIndex + 1}/${flaggedIds.length}`, { size: 10, color: "text-faint", tabular: true }),
        ui.button({
          text: "›",
          size: "small",
          variant: "ghost",
          disabled: flagNavEnd(1),
          help: t("trend.nextFlag"),
          onPress: () => jumpFlag(1),
        }),
      ]),
    )
  }

  const body: any[] = [ui.row({ w: "full", align: "center", gap: 6, wrap: true }, noteParts)]
  if (rows.length === 0) {
    body.push(muted(ctx, t("trend.empty")))
  } else {
    if (activeRow !== undefined && trend.trendActiveMilestones !== undefined) {
      // Detail block for the active or bucket row.
      const meta: any[] = []
      if (activeBucket !== undefined && activeBucket.to > activeBucket.index && activeBucket.rowID === activeRow.id) {
        meta.push(ui.text(t("trend.bucketRep"), { size: 10, color: "text-faint" }))
      }
      meta.push(ui.text(trend.trendRowLabel(activeRow), { size: 11, weight: "semibold", color: "text-strong" }))
      if (activeBucket !== undefined && activeBucket.to > activeBucket.index && activeBucket.rowID === activeRow.id) {
        meta.push(ui.text(t("trend.bucketRange", { range: bucketRangeText(activeBucket) }), { size: 10, color: "text-faint" }))
      }
      meta.push(ui.text(clock(activeRow.at), { size: 10, color: "text-faint" }))
      meta.push(ui.text(t("trend.estimated", { value: fmt(activeRow.total) }), { size: 10, color: "text-weak" }))
      if (store.trendMode === "delta") {
        meta.push(
          ui.text(`${trend.trendActiveNet >= 0 ? "+" : ""}${fmt(trend.trendActiveNet)}`, {
            size: 10,
            color: trend.trendActiveNet >= 0 ? "status-success" : "status-danger",
            tabular: true,
          }),
        )
      }
      meta.push(ui.text(span(activeRow.duration), { size: 10, color: "text-faint" }))
      if (activeRow.wait > 0) meta.push(ui.text(t("timing.questionExcluded", { value: span(activeRow.wait) }), { size: 10, color: "text-faint" }))
      if (activeRow.delegation > 0) meta.push(ui.text(t("timing.delegationExcluded", { value: span(activeRow.delegation) }), { size: 10, color: "text-faint" }))
      if (activeRow.headerMissing) meta.push(ui.text(t("trend.headerMissing"), { size: 10, color: "status-warning" }))
      const detailChildren: any[] = [ui.row({ w: "full", align: "center", gap: 8, wrap: true }, meta)]
      if (detailMilestones !== undefined) {
        detailChildren.push(
          ui.col(
            { w: "full", gap: 2 },
            detailMilestones.flags.map((flag) =>
              ui.row({ w: "full", align: "center", gap: 6, help: milestoneFlagTitleOf(t, flag) }, [
                ui.text(MILESTONE_GLYPH[flag.kind], { size: 11, color: color(ui, MILESTONE_COLOR[flag.kind]), noWrap: true }),
                ui.text(milestoneKindLabelOf(t, flag.kind), { size: 10, color: "text-weak", noWrap: true }),
                ui.text(milestoneFlagDetailOf(t, flag), { size: 10, color: "text-faint", grow: 1, truncate: true }),
                ...(flag.count > 1 ? [ui.text(`×${flag.count}`, { size: 10, color: "text-faint" })] : []),
              ]),
            ),
          ),
        )
      }
      if (hiddenFlagCount > 0) detailChildren.push(muted(ctx, t("trend.hiddenFlags", { n: String(hiddenFlagCount) })))
      const heroBlock = (label: string, value: string, extra: any[] = []) =>
        ui.col({ minW: 90, grow: 1, gap: 0 }, [
          ui.text(label, { size: 10, color: "text-faint" }),
          ui.text(value, { size: 14, weight: "semibold", color: "text-strong", tabular: true }),
          ...extra,
        ])
      detailChildren.push(
        ui.row({ w: "full", gap: 12, wrap: true }, [
          heroBlock(t("trend.input"), fmt(activeRow.prompt)),
          heroBlock(t("trend.output"), fmt(activeRow.output)),
          heroBlock(
            t("trend.cacheRate"),
            trend.trendCacheRate,
            trend.trendActiveStep === undefined
              ? []
              : [
                  ui.text(
                    t("trend.cache", { read: fmt(trend.trendActiveStep.cacheRead), write: fmt(trend.trendActiveStep.cacheWrite) }),
                    { size: 10, color: "text-faint" },
                  ),
                ],
          ),
        ]),
      )
      if (store.trendMode === "delta") {
        const delta = trend.trendActiveDelta
        detailChildren.push(
          chipRow(
            ctx,
            delta === undefined
              ? []
              : CATEGORY_ORDER.filter((category) => delta[category] !== 0).map((category) =>
                  chip(ctx, {
                    color: CATEGORY_COLOR[category],
                    name: t(`category.${category}`),
                    value: `${delta[category] > 0 ? "+" : ""}${fmt(delta[category])}`,
                  }),
                ),
          ),
        )
      } else {
        detailChildren.push(
          chipRow(
            ctx,
            CATEGORY_ORDER.filter((category) => activeRow.byCategory[category] > 0).map((category) =>
              chip(ctx, {
                color: CATEGORY_COLOR[category],
                name: t(`category.${category}`),
                value: `${fmt(activeRow.byCategory[category])} · ${percent(activeRow.byCategory[category], activeRow.total)}`,
              }),
            ),
          ),
        )
      }
      body.push(ui.col({ key: "oc-trend-detail", w: "full", gap: 6, pad: 8, radius: 6, fill: "surface-2" }, detailChildren))
    }

    if (!store.trendOverview) {
      const barsRow = ui.row(
        { w: trend.trendWidth, h: TREND_HEIGHT, gap: TREND_GAP, align: "end", shrink: false },
        rows.map((row) => {
          const rowId = row.id
          const selected = selectedId === rowId
          const hovered = store.trendHover === rowId
          const milestones = filterMap.get(rowId)
          const barChildren: any[] = []
          if (milestones !== undefined) {
            barChildren.push(
              ui.row(
                { w: "full", h: 16, align: "center", justify: "center", gap: 0, help: milestoneSummaryOf(t, milestones) },
                milestones.flags.slice(0, 3).map((flag) =>
                  ui.text(MILESTONE_GLYPH[flag.kind], { size: 9, color: color(ui, MILESTONE_COLOR[flag.kind]), noWrap: true }),
                ),
              ),
            )
          } else if (row.afterCompaction) {
            barChildren.push(ui.row({ w: "full", h: 16, align: "center", justify: "center" }, [ui.text("✂", { size: 9, color: "text-faint" })]))
          }
          if (store.trendMode === "total") {
            const segs = CATEGORY_ORDER.filter((category) => row.byCategory[category] > 0).map((category) => {
              const height = Math.max(1, Math.round((row.byCategory[category] / Math.max(1, trend.trendMaxima.maxTotal)) * TREND_HEIGHT))
              return ui.box({
                key: `bar-${rowId}-${category}`,
                w: "full",
                h: height,
                fill: color(ui, CATEGORY_COLOR[category]),
                help: `${t(`category.${category}`)} ${fmt(row.byCategory[category])}`,
                onPress: () => {
                  store.selectStep(rowId)
                  store.browserFlat = false
                  store.browserOpen = category
                  store.clearRowQuery()
                  store.fire()
                },
              })
            })
            barChildren.push(ui.col({ w: "full", grow: 1, justify: "end", gap: 0, align: "stretch", minH: 0 }, segs))
          } else {
            const delta = trend.trendDeltas[trend.trendIndexOf.get(rowId) ?? -1]
            const up = CATEGORY_ORDER.filter((category) => (delta?.[category] ?? 0) > 0).map((category) => {
              const height = Math.max(1, Math.round(((delta?.[category] ?? 0) / Math.max(1, trend.trendMaxima.maxUp)) * (TREND_HEIGHT / 2)))
              return ui.box({
                key: `bar-up-${rowId}-${category}`,
                w: "full",
                h: height,
                fill: color(ui, CATEGORY_COLOR[category]),
                help: `${t(`category.${category}`)} +${fmt(delta?.[category] ?? 0)}`,
                onPress: () => {
                  store.selectStep(rowId)
                  store.browserFlat = false
                  store.browserOpen = category
                  store.clearRowQuery()
                  store.fire()
                },
              })
            })
            const down = CATEGORY_ORDER.filter((category) => (delta?.[category] ?? 0) < 0).map((category) => {
              const height = Math.max(1, Math.round((-(delta?.[category] ?? 0) / Math.max(1, trend.trendMaxima.maxDown)) * (TREND_HEIGHT / 2)))
              return ui.box({
                key: `bar-down-${rowId}-${category}`,
                w: "full",
                h: height,
                fill: color(ui, CATEGORY_COLOR[category]),
                help: `${t(`category.${category}`)} ${fmt(delta?.[category] ?? 0)}`,
                onPress: () => {
                  store.selectStep(rowId)
                  store.browserFlat = false
                  store.browserOpen = category
                  store.clearRowQuery()
                  store.fire()
                },
              })
            })
            barChildren.push(
              ui.col({ w: "full", grow: 1, gap: 0, minH: 0 }, [
                ui.col({ w: "full", h: TREND_HEIGHT / 2, justify: "end", gap: 0, align: "stretch" }, up),
                ui.col({ w: "full", h: TREND_HEIGHT / 2, justify: "start", gap: 0, align: "stretch" }, down),
              ]),
            )
          }
          return ui.col(
            {
              key: `trend-bar-${rowId}`,
              w: TREND_BAR,
              h: TREND_HEIGHT,
              justify: "end",
              gap: 0,
              align: "stretch",
              radius: 3,
              fill: selected ? "surface-selected" : hovered ? "surface-hover" : undefined,
              hover: "surface-hover",
              press: "surface-press",
              role: "button",
              focusable: true,
              label: `${trend.trendRowLabel(row)} · ≈${fmt(row.total)} tokens`,
              help: milestones === undefined ? `${trend.trendRowLabel(row)} · ≈${fmt(row.total)} tokens` : undefined,
              onHover: (event: any) => store.hoverTrendRow(event.entered ? rowId : undefined),
              onPress: () => store.selectStep(rowId),
            },
            barChildren,
          )
        }),
      )
      const durationId =
        store.trendDuration && trend.trendDurationLines.length > 0
          ? controller.svgCache.get(`trend-duration:${trend.trendWidth}:${trend.trendDurationLines.join(";")}:${ctx.palette.dark}`, (palette) =>
              durationOverlaySvg(palette, trend.trendDurationLines, trend.trendWidth),
            )
          : undefined
      const chartBox = ui.box({ w: trend.trendWidth, h: TREND_HEIGHT }, [
        barsRow,
        ...(durationId !== undefined
          ? [ui.image({ key: "trend-duration", image: durationId, w: trend.trendWidth, h: TREND_HEIGHT, fit: "fill", pin: { left: 0, top: 0 } })]
          : []),
      ])
      const tickRow = ui.row(
        { w: trend.trendWidth, gap: TREND_GAP, align: "center", h: 12 },
        rows.map((row) => {
          const idx = trend.trendIndexOf.get(row.id) ?? 0
          const tick = stepTickOf(store.granularity, idx)
          return ui.box({ key: `tick-${row.id}`, w: TREND_BAR, h: 12, center: true }, [
            ...(tick === undefined ? [] : [ui.text(String(tick), { size: 8, color: "text-faint", tabular: true })]),
          ])
        }),
      )
      const turnRow = ui.row(
        { w: trend.trendWidth, gap: TREND_GAP, align: "center" },
        trend.trendGroups.map((group, index) =>
          ui.box(
            {
              key: `turn-${group.turn}`,
              w: group.count * TREND_PITCH - TREND_GAP,
              h: 18,
              radius: 3,
              center: true,
              role: "button",
              focusable: true,
              fill: trend.trendActive?.turn === group.turn ? "surface-selected" : undefined,
              hover: "surface-hover",
              help: t("trend.turnLabel", { turn: String(group.turn), steps: String(trend.trendGroups[index]?.count ?? group.count) }),
              onHover: (event: any) => store.hoverTrendRow(event.entered ? group.id : undefined),
              onPress: () => store.selectStep(group.id),
            },
            [ui.text(String(group.turn), { size: 9, color: "text-faint", tabular: true })],
          ),
        ),
      )
      body.push(
        ui.row({ w: "full", gap: 6, align: "start", minW: 0 }, [
          ui.col({ w: 34, h: TREND_HEIGHT, justify: "between", align: "end", shrink: false }, trend.trendAxisLabels.map((label) => ui.text(label, { size: 9, color: "text-faint", tabular: true, noWrap: true }))),
          ui.col({ w: "full", grow: 1, minW: 0, gap: 2 }, [
            ui.col(
              { w: "full", scrollX: true, key: "oc-trend-scroll", minW: 0 },
              [ui.col({ w: trend.trendWidth, gap: 2 }, [chartBox, tickRow, turnRow])],
            ),
            ...(store.trendDuration
              ? [muted(ctx, `${t("trend.duration")}: ${trend.durationLabels[0]} max`)]
              : []),
          ]),
          ...(store.trendDuration
            ? [ui.col({ w: 36, h: TREND_HEIGHT, justify: "between", align: "end", shrink: false }, trend.durationLabels.map((label) => ui.text(label, { size: 9, color: "text-faint", tabular: true, noWrap: true })))]
            : []),
        ]),
      )
    } else {
      // Overview: a rasterized SVG ribbon on an interactive surface with wheel zoom/pan.
      const zoom = Math.max(1, store.trendZoom)
      const n = rows.length
      const visible = 1 / zoom
      const start = clampPan(store.trendPan, zoom)
      const from = Math.max(0, Math.min(n - 1, Math.floor(start * Math.max(1, n - 1))))
      const to = Math.max(from, Math.min(n - 1, Math.ceil((start + visible) * Math.max(1, n - 1))))
      const markerItems = ribbonItems.map((item) => ({ rowId: item.rowID, group: item.group, x: item.x }))
      const markerKey = markerItems.map((item) => `${item.rowId}:${item.group.lead}:${item.group.total}`).join(",")
      const svgKey = `trend-overview:${n}:${from}:${to}:${trend.trendRibbon.max}:${markerKey}:${selectedId ?? ""}:${ctx.palette.dark}:${ctx.width}`
      const svgId = controller.svgCache.get(svgKey, (palette) => buildRibbonSvg(palette, trend, from, to, markerItems, selectedId))
      const pickRow = (nx: number | undefined) => {
        if (nx === undefined) return undefined
        const ratio = Math.min(1, Math.max(0, nx))
        const index = Math.round(from + ratio * Math.max(0, to - from))
        return rows[Math.min(rows.length - 1, Math.max(0, index))]
      }
      const ticks = overviewTicksOf(rows, store.granularity)
      const turnLabels = visibleTurnLabels(trend.trendGroups, ctx.width)
      const surfaceNode =
        svgId === undefined
          ? ui.box({ w: "full", h: TREND_HEIGHT, fill: "surface-2", radius: 6 })
          : ui.surface({
              key: "oc-trend-overview-surface",
              image: svgId,
              w: "full",
              h: TREND_HEIGHT,
              fit: "fill",
              focusable: true,
              label: t("trend.title"),
              onPointerMove: (event: any) => {
                if (!event.inside) {
                  store.hoverTrendRow(undefined)
                  return
                }
                const row = pickRow(event.nx)
                store.hoverTrendRow(row?.id)
              },
              onPointerDown: (event: any) => {
                if (event.button !== "left" || !event.inside) return
                const row = pickRow(event.nx)
                if (row !== undefined) store.selectStep(row.id)
              },
              onScroll: (event: any) => {
                if (event.shift) {
                  const delta = typeof event.dy === "number" ? event.dy : 0
                  const next = clampPan(store.trendPan + delta / 500, store.trendZoom)
                  store.trendPan = next
                  store.fire()
                  return
                }
                if (Math.abs(event.dx ?? 0) > Math.abs(event.dy ?? 0)) {
                  const next = clampPan(store.trendPan + (event.dx ?? 0) / 600, store.trendZoom)
                  store.trendPan = next
                  store.fire()
                  return
                }
                const dy = typeof event.dy === "number" ? event.dy : 0
                if (dy === 0) return
                const anchor = (store.trendPan + Math.min(1, Math.max(0, event.nx ?? 0.5)) / store.trendZoom)
                const factor = Math.exp(-dy * 0.0015)
                const nextZoom = Math.min(40, Math.max(1, store.trendZoom * factor))
                store.trendZoom = nextZoom
                store.trendPan = clampPan(anchor - Math.min(1, Math.max(0, event.nx ?? 0.5)) / nextZoom, nextZoom)
                store.fire()
              },
            })
      const ribbonNode = ui.box({ w: "full", h: TREND_HEIGHT }, [
        surfaceNode,
      ])
      body.push(
        ui.row({ w: "full", gap: 6, align: "start", minW: 0 }, [
          ui.col({ w: 44, h: TREND_HEIGHT, justify: "between", align: "end", shrink: false }, trend.trendRibbonAxisLabels.map((label) => ui.text(label, { size: 9, color: "text-faint", tabular: true }))),
          ui.col({ w: "full", grow: 1, minW: 0, gap: 2 }, [
            ribbonNode,
            ...(ticks.length > 0
              ? [ui.row({ w: "full", justify: "between" }, ticks.map((tick) => ui.text(tick.label, { size: 9, color: "text-faint", tabular: true })))]
              : []),
            ui.row(
              { w: "full", gap: 0, align: "center" },
              trend.trendGroups.map((group, index) =>
                ui.box(
                  {
                    key: `ov-turn-${group.turn}`,
                    grow: group.count,
                    minW: 0,
                    h: 18,
                    radius: 3,
                    center: true,
                    role: "button",
                    focusable: true,
                    fill: trend.trendActive?.turn === group.turn ? "surface-selected" : undefined,
                    hover: "surface-hover",
                    label: t("trend.turnLabel", { turn: String(group.turn), steps: String(group.count) }),
                    onHover: (event: any) => store.hoverTrendRow(event.entered ? group.id : undefined),
                    onPress: () => store.selectStep(group.id),
                  },
                  [...(turnLabels[index] ? [ui.text(String(group.turn), { size: 9, color: "text-faint", tabular: true })] : [])],
                ),
              ),
            ),
            muted(ctx, t("trend.overviewNote", { count: String(rows.length), max: fmt(trend.trendRibbon.max) })),
          ]),
        ]),
      )
    }

    if (trend.trendLegend.length > 0 || store.trendDuration) {
      const legend: any[] = trend.trendLegend.map((category) =>
        ui.row({ align: "center", gap: 4 }, [
          dot(ui, CATEGORY_COLOR[category], 8),
          ui.text(t(`category.${category}`), { size: 10, color: "text-weak" }),
        ]),
      )
      if (store.trendDuration) {
        legend.push(
          ui.row({ align: "center", gap: 4 }, [
            ui.box({ w: 14, h: 2, radius: 1, fill: color(ui, TREND_DURATION_COLOR) }),
            ui.text(t("trend.duration"), { size: 10, color: "text-weak" }),
          ]),
        )
      }
      body.push(ui.row({ w: "full", gap: 8, wrap: true, align: "center" }, legend))
    }
    if (trend.trendMilestoneKinds.length > 0) {
      const filterLegend: any[] = [ui.text(t("milestone.legend"), { size: 10, color: "text-faint" })]
      for (const kind of trend.trendMilestoneKinds) {
        const kindLabel = milestoneKindLabelOf(t, kind)
        const on = !filtering || store.milestoneFilter.has(kind)
        filterLegend.push(
          ui.box(
            {
              key: `kind-${kind}`,
              role: "button",
              focusable: true,
              hover: "surface-hover",
              press: "surface-press",
              radius: 4,
              px: 5,
              py: 2,
              opacity: on ? 1 : 0.4,
              help: t("trend.filterKind", { kind: kindLabel }),
              onPress: () => store.toggleMilestoneKind(kind),
            },
            [
              ui.row({ align: "center", gap: 4 }, [
                ui.text(MILESTONE_GLYPH[kind], { size: 10, color: color(ui, MILESTONE_COLOR[kind]) }),
                ui.text(kindLabel, { size: 10, color: "text-weak" }),
              ]),
            ],
          ),
        )
      }
      if (filtering) {
        filterLegend.push(
          ui.box(
            { role: "button", focusable: true, hover: "surface-hover", radius: 4, px: 5, py: 2, help: t("trend.clearFilter"), onPress: () => store.clearMilestoneFilter() },
            [
              ui.row({ align: "center", gap: 4 }, [
                ui.text("×", { size: 10, color: "text-weak" }),
                ui.text(t("trend.allKinds"), { size: 10, color: "text-weak" }),
              ]),
            ],
          ),
        )
      }
      body.push(ui.row({ w: "full", gap: 6, wrap: true, align: "center" }, filterLegend))
    }
    if (trend.trendBrief !== undefined) {
      const brief = trend.trendBrief
      const briefRow = (label: string, entries: readonly any[], emptyText: string, response: boolean, opener = false) => {
        const nodes: any[] = []
        if (opener) {
          if (brief.opener === undefined) nodes.push(ui.text(t("trend.brief.none"), { size: 10, color: "text-faint" }))
          else nodes.push(briefChip(ctx, brief.opener, () => store.focusBrief(brief.opener, activeRow!.id, false), t))
        } else if (entries.length === 0) nodes.push(ui.text(emptyText, { size: 10, color: "text-faint" }))
        else {
          for (const entry of entries.slice(0, 6)) nodes.push(briefChip(ctx, entry, () => store.focusBrief(entry, activeRow!.id, response), t))
          if (entries.length > 6) nodes.push(ui.text(`+${entries.length - 6}`, { size: 10, color: "text-faint" }))
        }
        return ui.row({ w: "full", align: "center", gap: 3, minW: 0 }, [
          ui.text(label, { size: 9, color: "text-faint", w: 46, shrink: false }),
          ui.row({ gap: 3, wrap: true, grow: 1, minW: 0 }, nodes),
        ])
      }
      body.push(
        ui.col({ w: "full", gap: 3, pad: 8, radius: 6, fill: "surface-2" }, [
          briefRow(t("trend.brief.user"), [], "", false, true),
          briefRow(t("trend.brief.in"), brief.inputs ?? [], t("trend.brief.noInputs"), false),
          briefRow(t("trend.brief.response"), brief.response ?? [], t("trend.brief.noResponse"), true),
        ]),
      )
    }
  }

  return section(ctx, {
    key: "oc-trend",
    title: t("trend.title"),
    actions: [...headerActions, ...controlActions],
    children: body,
    gap: 8,
  })
}

function briefChip(ctx: RenderContext, entry: any, onPress: () => void, t: RenderContext["t"]): any {
  const preview = entry.preview ? `${entry.name}: ${entry.preview}` : entry.name
  return ctx.ui.box(
    {
      key: `brief-${entry.id}`,
      role: "button",
      focusable: true,
      hover: "surface-hover",
      press: "surface-press",
      radius: 4,
      px: 5,
      py: 2,
      fill: "surface-1",
      maxW: 220,
      help: `${t("trend.select")} · ≈${fmt(entry.tokens)}`,
      onPress,
    },
    [ctx.ui.text(preview, { size: 10, color: "text-weak", truncate: true, maxLines: 1 })],
  )
}
