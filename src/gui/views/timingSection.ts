import { clock, fmt, percent, span, type StepTimingRow, type TurnTimingRow } from "../../shared/report.ts"
import { dot, muted, segment, section, toggleButton } from "../components.ts"
import type { RenderContext } from "../components.ts"
import { TIMING_COLOR } from "../panelSupport.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT, TREND_PITCH } from "../styleMetrics.ts"
import { timingChartTotal, timingSegmentsOf, timingTrendKey } from "../timing.ts"
import { overviewTicksOf, stepTickOf, turnTabStopOf, visibleTurnLabels } from "../trendTicks.ts"

function clampPan(pan: number, zoom: number): number {
  return Math.min(Math.max(0, 1 - 1 / zoom), Math.max(0, pan))
}

function buildTimingRibbonSvg(
  palette: RenderContext["palette"],
  t: RenderContext["t"],
  rows: Array<StepTimingRow | TurnTimingRow>,
  from: number,
  to: number,
  markerKey: number | undefined,
  activeIndex: number,
): string {
  const width = 1000
  const height = TREND_HEIGHT
  const slice = rows.slice(from, to + 1)
  const n = slice.length
  const max = Math.max(1, ...slice.map((row) => timingChartTotal(row)))
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
  ]
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    parts.push(`<line x1="${fraction * width}" y1="0" x2="${fraction * width}" y2="${height}" stroke="${palette.grid}" stroke-width="1" stroke-dasharray="3 3" opacity="0.8"/>`)
  }
  const keys: string[] = []
  const colorOf: Record<string, string> = {
    ttft: TIMING_COLOR.ttft,
    gen: TIMING_COLOR.reasoning,
    reasoning: TIMING_COLOR.reasoning,
    text: TIMING_COLOR.text,
    toolArgs: TIMING_COLOR.toolArg,
    tools: TIMING_COLOR.tools,
    other: TIMING_COLOR.other,
  }
  const values: Array<Map<string, number>> = []
  for (const row of slice) {
    const map = new Map<string, number>()
    for (const segment of timingSegmentsOf(t, row)) {
      if (segment.ms <= 0) continue
      if (!keys.includes(segment.key)) keys.push(segment.key)
      map.set(segment.key, segment.ms)
    }
    values.push(map)
  }
  const acc = new Array<number>(n).fill(0)
  const xOf = (i: number) => (n <= 1 ? width / 2 : (i / Math.max(1, n - 1)) * width)
  for (const key of keys) {
    const lower = acc.slice()
    let any = false
    for (let i = 0; i < n; i++) {
      const value = values[i].get(key) ?? 0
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
    parts.push(`<polygon points="${[...top, ...bottom.reverse()].join(" ")}" fill="${colorOf[key] ?? TIMING_COLOR.other}" opacity="0.85"/>`)
  }
  if (markerKey !== undefined && activeIndex >= 0) {
    const local = activeIndex - from
    const x = n <= 1 ? width / 2 : ((local + 0.5) / n) * width
    if (local >= 0 && local <= n) {
      parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="${palette.text}" stroke-width="1" opacity="0.6"/>`)
    }
  }
  void markerKey
  parts.push("</svg>")
  return parts.join("")
}

export function renderTimingTrendSection(ctx: RenderContext): any {
  const { ui, t, store, base, controller } = ctx
  if (store.view !== "browser") return null
  const timing = store.timingModel(base)
  const rows = timing.rows
  const chartHeight = TREND_HEIGHT
  const active = timing.timingTrendActive
  const resetZoom = () => {
    store.timingZoom = 1
    store.timingPan = 0
  }
  const headerActions = [
    segment(ctx, [
      {
        id: "timing-adaptive",
        label: t("trend.adaptive"),
        active: store.timingAdaptive,
        title: t("trend.adaptiveHint"),
        onPress: () => {
          const on = !store.timingAdaptive
          store.timingAdaptive = on
          if (on) store.timingOverview = false
          resetZoom()
          store.fire()
        },
      },
      {
        id: "timing-overview",
        label: t("trend.overview"),
        active: store.timingOverview,
        title: t("trend.overviewTip"),
        onPress: () => {
          const on = !store.timingOverview
          store.timingOverview = on
          if (on) store.timingAdaptive = false
          resetZoom()
          store.fire()
        },
      },
    ]),
  ]
  if (store.timingOverview && store.timingZoom > 1) {
    headerActions.push(
      toggleButton(ctx, `×${String(Math.round(store.timingZoom * 10) / 10)}`, true, () => {
        resetZoom()
        store.fire()
      }, { title: t("trend.zoomReset") }),
    )
  }
  headerActions.push(
    ui.row({ align: "center", gap: 6, wrap: true }, [
      ui.text(t("timing.trend.hint", { value: span(base.timingWall) }), { size: 10, color: "text-faint" }),
      segment(ctx, [
        { id: "timing-steps", label: t("trend.steps"), active: store.timingGranularity === "step", onPress: () => { store.setTimingGranularity("step"); resetZoom() } },
        { id: "timing-turns", label: t("trend.turns"), active: store.timingGranularity === "turn", onPress: () => { store.setTimingGranularity("turn"); resetZoom() } },
      ]),
    ]),
  )
  const turnTitle = (group: { turn: number; count: number }) =>
    store.timingGranularity === "turn"
      ? t("timing.turnLabel", { turn: String(group.turn), steps: String(timing.timingGroupSteps(group)) })
      : t("trend.turnLabel", { turn: String(group.turn), steps: String(group.count) })
  const pickTrendId = (row: StepTimingRow | TurnTimingRow): string | undefined => {
    if (store.granularity === "turn") return base.tokenTurns.find((entry) => entry.turn === row.turn)?.id
    if ("id" in row) return row.id
    return base.tokenTurns.find((entry) => entry.turn === row.turn)?.id
  }
  const body: any[] = [
    muted(ctx, t("trend.counts", { turns: String(base.turnCount), steps: String(base.steps.length) })),
  ]
  if (rows.length === 0) {
    body.push(muted(ctx, t("timing.trend.empty")))
  } else {
    if (active !== undefined) {
      const activeWall = Math.max(0, active.wall - active.question - active.delegation)
      const hero = (label: string, value: string, extra: string[] = []) =>
        ui.col({ minW: 110, grow: 1, gap: 0 }, [
          ui.text(label, { size: 10, color: "text-faint" }),
          ui.text(value, { size: 14, weight: "semibold", color: "text-strong", tabular: true }),
          ...extra.map((text) => ui.text(text, { size: 10, color: "text-faint" })),
        ])
      const detail: any[] = [
        ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
          ui.text(timing.timingTrendLabel(active), { size: 11, weight: "semibold", color: "text-strong" }),
          ...("at" in active && active.at !== undefined ? [ui.text(clock(active.at), { size: 10, color: "text-faint" })] : []),
        ]),
        ui.row({ w: "full", gap: 12, wrap: true }, [
          hero(t("timing.trend.duration"), span(activeWall), [
            ...(active.question > 0 ? [t("timing.questionExcluded", { value: span(active.question) })] : []),
            ...(active.delegation > 0 ? [t("timing.delegationExcluded", { value: span(active.delegation) })] : []),
          ]),
          hero(t("timing.trend.speed"), `${fmt(active.rate)} tok/s`, [t("timing.outputLine", { output: fmt(active.decoded) })]),
        ]),
        ui.row(
          { w: "full", gap: 4, wrap: true, align: "center" },
          timing.timingSegmentsOf(active, true).map((item) =>
            ui.row({ align: "center", gap: 3, px: 5, py: 1, radius: 4, fill: "surface-2" }, [
              dot(ui, item.color, 6),
              ui.text(item.label, { size: 10, color: "text-faint" }),
              ui.text(span(item.ms), { size: 10, color: "text-weak", tabular: true }),
              ui.text(percent(item.ms, active.wall), { size: 10, color: "text-faint", tabular: true }),
            ]),
          ),
        ),
      ]
      body.push(ui.col({ w: "full", gap: 6, pad: 8, radius: 6, fill: "surface-2" }, detail))
    }

    if (!store.timingOverview) {
      const bars = rows.map((row) => {
        const key = timingTrendKey(row)
        const selected = store.selected !== undefined && ("id" in row ? store.selected === row.id : base.stepsByID.get(store.selected)?.turn === row.turn)
        const hovered = store.timingHover === key
        const segments = timing.timingSegmentsOf(row)
        const colChildren = segments.map((item) =>
          ui.box({
            key: `tseg-${key}-${item.key}`,
            w: "full",
            h: Math.max(1, Math.round((item.ms / Math.max(1, timing.timingTrendMax)) * chartHeight * 100) / 100),
            fill: ui.hex(item.color),
            help: `${item.label} ${span(item.ms)}`,
          }),
        )
        return ui.col(
          {
            key: `timing-bar-${key}`,
            w: TREND_BAR,
            h: chartHeight,
            justify: "end",
            gap: 0,
            align: "stretch",
            radius: 3,
            fill: selected ? "surface-selected" : hovered ? "surface-hover" : undefined,
            hover: "surface-hover",
            press: "surface-press",
            role: "button",
            focusable: true,
            label: `${timing.timingTrendLabel(row)} · ${span(Math.max(0, row.wall - row.question - row.delegation))} · ${fmt(row.rate)} tok/s`,
            onHover: (event: any) => store.hoverTimingRow(event.entered ? key : undefined),
            onPress: () => {
              store.timingHover = key
              const id = pickTrendId(row)
              if (id !== undefined) store.selectStep(id)
              else store.fire()
            },
          },
          colChildren,
        )
      })
      const tickRow = ui.row(
        { w: rows.length * TREND_PITCH - TREND_GAP, gap: TREND_GAP, h: 12, align: "center" },
        rows.map((row, index) => {
          const tick = stepTickOf(store.timingGranularity, index)
          return ui.box({ key: `ttick-${timingTrendKey(row)}`, w: TREND_BAR, h: 12, center: true }, [
            ...(tick === undefined ? [] : [ui.text(String(tick), { size: 8, color: "text-faint", tabular: true })]),
          ])
        }),
      )
      const turnRow = ui.row(
        { w: rows.length * TREND_PITCH - TREND_GAP, gap: TREND_GAP, align: "center" },
        timing.timingTrendGroups.map((group) =>
          ui.box(
            {
              key: `tturn-${group.key}`,
              w: group.count * TREND_PITCH - TREND_GAP,
              h: 18,
              radius: 3,
              center: true,
              role: "button",
              focusable: true,
              fill: timing.timingTrendActive?.turn === group.turn ? "surface-selected" : undefined,
              hover: "surface-hover",
              help: turnTitle(group),
              onHover: (event: any) => store.hoverTimingRow(event.entered ? group.key : undefined),
              onPress: () => {
                const row = rows.find((entry) => timingTrendKey(entry) === group.key)
                const id = row === undefined ? undefined : pickTrendId(row)
                if (id !== undefined) store.selectStep(id)
              },
            },
            [ui.text(String(group.turn), { size: 9, color: "text-faint", tabular: true })],
          ),
        ),
      )
      const axisLabels = [span(timing.timingTrendMax), span(Math.round(timing.timingTrendMax / 2)), "0"]
      body.push(
        ui.row({ w: "full", gap: 6, align: "start", minW: 0 }, [
          ui.col({ w: 44, h: chartHeight, justify: "between", align: "end", shrink: false }, axisLabels.map((label) => ui.text(label, { size: 9, color: "text-faint", tabular: true, noWrap: true }))),
          ui.col({ w: "full", grow: 1, minW: 0, gap: 2 }, [
            ui.col({ w: "full", scrollX: true, key: "oc-timing-scroll", minW: 0 }, [
              ui.col({ w: rows.length * TREND_PITCH - TREND_GAP, gap: 2 }, [
                ui.row({ w: rows.length * TREND_PITCH - TREND_GAP, h: chartHeight, gap: TREND_GAP, align: "end" }, bars),
                tickRow,
                turnRow,
              ]),
            ]),
          ]),
        ]),
      )
    } else {
      const zoom = Math.max(1, store.timingZoom)
      const n = rows.length
      const visible = 1 / zoom
      const start = clampPan(store.timingPan, zoom)
      const from = Math.max(0, Math.min(n - 1, Math.floor(start * Math.max(1, n - 1))))
      const to = Math.max(from, Math.min(n - 1, Math.ceil((start + visible) * Math.max(1, n - 1))))
      const activeIndex = active === undefined ? -1 : (timing.keyIndex.get(timingTrendKey(active)) ?? -1)
      const svgId = controller.svgCache.get(
        `timing-overview:${n}:${from}:${to}:${store.timingGranularity}:${timing.timingRibbonMarker ?? 0}:${activeIndex}:${ctx.palette.dark}:${ctx.width}`,
        (palette) => buildTimingRibbonSvg(palette, t, rows, from, to, timing.timingRibbonMarker, activeIndex),
      )
      const pickRow = (nx: number | undefined) => {
        if (nx === undefined) return undefined
        const ratio = Math.min(1, Math.max(0, nx))
        const index = Math.round(from + ratio * Math.max(0, to - from))
        return rows[Math.min(rows.length - 1, Math.max(0, index))]
      }
      const surfaceNode =
        svgId === undefined
          ? ui.box({ w: "full", h: chartHeight, fill: "surface-2", radius: 6 })
          : ui.surface({
              key: "oc-timing-overview-surface",
              image: svgId,
              w: "full",
              h: chartHeight,
              fit: "fill",
              focusable: true,
              label: t("timing.trend.title"),
              onPointerMove: (event: any) => {
                if (!event.inside) {
                  store.hoverTimingRow(undefined)
                  return
                }
                const row = pickRow(event.nx)
                store.hoverTimingRow(row === undefined ? undefined : timingTrendKey(row))
              },
              onPointerDown: (event: any) => {
                if (event.button !== "left" || !event.inside) return
                const row = pickRow(event.nx)
                const id = row === undefined ? undefined : pickTrendId(row)
                if (id !== undefined) store.selectStep(id)
              },
              onScroll: (event: any) => {
                if (event.shift) {
                  store.timingPan = clampPan(store.timingPan + (event.dy ?? 0) / 500, store.timingZoom)
                  store.fire()
                  return
                }
                if (Math.abs(event.dx ?? 0) > Math.abs(event.dy ?? 0)) {
                  store.timingPan = clampPan(store.timingPan + (event.dx ?? 0) / 600, store.timingZoom)
                  store.fire()
                  return
                }
                const dy = typeof event.dy === "number" ? event.dy : 0
                if (dy === 0) return
                const nx = Math.min(1, Math.max(0, event.nx ?? 0.5))
                const anchor = store.timingPan + nx / store.timingZoom
                const nextZoom = Math.min(40, Math.max(1, store.timingZoom * Math.exp(-dy * 0.0015)))
                store.timingZoom = nextZoom
                store.timingPan = clampPan(anchor - nx / nextZoom, nextZoom)
                store.fire()
              },
            })
      const ticks = overviewTicksOf(rows, store.timingGranularity)
      const turnLabels = visibleTurnLabels(timing.timingTrendGroups, ctx.width)
      const turnStop = turnTabStopOf(timing.timingTrendGroups, timing.timingTrendActive?.turn)
      void turnStop
      body.push(
        ui.row({ w: "full", gap: 6, align: "start", minW: 0 }, [
          ui.col({ w: 44, h: chartHeight, justify: "between", align: "end", shrink: false }, timing.timingRibbonAxis.map((label) => ui.text(label, { size: 9, color: "text-faint", tabular: true, noWrap: true }))),
          ui.col({ w: "full", grow: 1, minW: 0, gap: 2 }, [
            ui.box({ w: "full", h: chartHeight }, [surfaceNode]),
            ...(ticks.length > 0 ? [ui.row({ w: "full", justify: "between" }, ticks.map((tick) => ui.text(tick.label, { size: 9, color: "text-faint", tabular: true })))] : []),
            ui.row(
              { w: "full", gap: 0 },
              timing.timingTrendGroups.map((group, index) =>
                ui.box(
                  {
                    key: `tov-turn-${group.key}`,
                    grow: group.count,
                    minW: 0,
                    h: 18,
                    radius: 3,
                    center: true,
                    role: "button",
                    focusable: true,
                    fill: timing.timingTrendActive?.turn === group.turn ? "surface-selected" : undefined,
                    hover: "surface-hover",
                    label: turnTitle(group),
                    onHover: (event: any) => store.hoverTimingRow(event.entered ? group.key : undefined),
                    onPress: () => {
                      const row = rows.find((entry) => timingTrendKey(entry) === group.key)
                      const id = row === undefined ? undefined : pickTrendId(row)
                      if (id !== undefined) store.selectStep(id)
                    },
                  },
                  [...(turnLabels[index] ? [ui.text(String(group.turn), { size: 9, color: "text-faint", tabular: true })] : [])],
                ),
              ),
            ),
          ]),
        ]),
      )
    }
  }
  return section(ctx, {
    key: "oc-timing-trend",
    title: t("timing.trend.title"),
    actions: headerActions,
    children: body,
    gap: 8,
  })
}
