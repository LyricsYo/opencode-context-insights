import { fmt, span } from "../../shared/report.ts"
import { CATEGORY_COLOR } from "../colors.ts"
import { retryFleetModel } from "../data.ts"
import { deriveFleet } from "../fleetDerive.ts"
import { renderFleetInspector } from "../fleetInspector.ts"
import { fleetChip, fleetSegment } from "../fleetUi.ts"
import { renderFleetTimeline, renderFleetTree } from "../fleetView.ts"
import { ChipRow, ErrorNotice, Muted, Section, Warn, type RenderCtx } from "../render.ts"

export function renderFleet(r: RenderCtx): any {
  const t = r.env.T
  const env = r.env
  const d = deriveFleet(r)
  const mode: "timeline" | "tree" = r.ui.fleetMode === "tree" ? "tree" : "timeline"
  const timelineMode = mode === "timeline"
  const fit: "adaptive" | "overview" = r.ui.fleetTimelineFit === "overview" ? "overview" : "adaptive"

  const localeId = env.services?.I18n?.Locale?.()?.id ?? ""
  // Live-event revisions invalidate every tab; Fleet only rebuilds a section when its own
  // derived model, UI selection or inspection data changes (stable keys preserve scroll offsets).
  const baseVersion = [
    r.palette.key,
    localeId,
    r.sessionId,
    r.width,
    r.height,
    r.reducedMotion ? 1 : 0,
    r.ui.fleetPinned ?? "",
    r.ui.fleetFocus ?? "",
    r.ui.fleetHover ?? "",
  ].join("|")

  const fitSegment = fleetSegment(r, "fleet-fit", [
    {
      value: "adaptive",
      label: t("trend.adaptive"),
      help: t("fleet.adaptiveHint"),
      active: timelineMode && fit === "adaptive",
      disabled: !timelineMode,
      onPress: () => {
        if (!timelineMode) return
        if (r.ui.fleetTimelineFit !== "adaptive") r.env.setUiField(r.ui, "fleetTimelineFit", "adaptive")
      },
    },
    {
      value: "overview",
      label: t("trend.overview"),
      help: t("fleet.overviewHint"),
      active: timelineMode && fit === "overview",
      disabled: !timelineMode,
      onPress: () => {
        if (!timelineMode) return
        if (r.ui.fleetTimelineFit !== "overview") r.env.setUiField(r.ui, "fleetTimelineFit", "overview")
      },
    },
  ])
  const modeSegment = fleetSegment(r, "fleet-mode", [
    {
      value: "timeline",
      label: t("fleet.timeline"),
      active: mode === "timeline",
      onPress: () => {
        if (r.ui.fleetMode !== "timeline") r.env.setUiField(r.ui, "fleetMode", "timeline")
      },
    },
    {
      value: "tree",
      label: t("fleet.tree"),
      active: mode === "tree",
      onPress: () => {
        if (r.ui.fleetMode !== "tree") r.env.setUiField(r.ui, "fleetMode", "tree")
      },
    },
  ])

  const summary = d.summary
  const timeline = d.timeline
  const summaryChips: any[] = [
    fleetChip(r, { key: "agents", name: t("fleet.agents"), value: String(summary.agents) }),
    fleetChip(r, {
      key: "running",
      name: t("fleet.running"),
      value: String(summary.running),
      color: summary.running > 0 ? "#22a06b" : undefined,
    }),
    fleetChip(r, {
      key: "active",
      name: t("fleet.active"),
      value: span(timeline.active),
      help: t("fleet.activeTip"),
    }),
    fleetChip(r, {
      key: "activeSum",
      name: t("fleet.activeSum"),
      value: span(timeline.activeSum),
      help: t("fleet.activeSumTip"),
    }),
    fleetChip(r, {
      key: "tokens",
      name: t("fleet.tokens"),
      value: `↑${fmt(summary.prompt)} ↓${fmt(summary.output)}`,
    }),
    fleetChip(r, {
      key: "cost",
      name: t("fleet.cost"),
      value: `$${summary.cost.toFixed(4)}`,
    }),
  ]
  if (timelineMode) {
    summaryChips.push(
      fleetChip(r, {
        key: "parallel",
        name: t("fleet.parallel"),
        value: t("fleet.peak", { n: String(timeline.peak) }),
      }),
    )
  }

  const children: any[] = [ChipRow(r, summaryChips, "fleet-summary-chips")]
  if (mode === "tree" && d.categories.length > 0) {
    children.push(
      ChipRow(
        r,
        d.categories.map((category) =>
          fleetChip(r, {
            key: `category:${category}`,
            dot: CATEGORY_COLOR[category],
            text: t(`category.${category}`),
          }),
        ),
        "fleet-category-chips",
      ),
    )
  }

  if (d.truncated) children.push(Warn(r, t("fleet.truncated"), { size: 11, wrap: true }))
  if (d.failed) {
    children.push(
      ErrorNotice(r, {
        key: "fleet-error",
        text: t("loadFailed"),
        onRetry: () => retryFleetModel(r.env),
      }),
    )
  }
  if (d.forest.nodes.length === 0) {
    children.push(d.failed ? null : Muted(r, t("loading")))
  } else {
    children.push(
      mode === "tree"
        ? renderFleetTree(r, d, baseVersion)
        : renderFleetTimeline(r, d, baseVersion),
    )
    if (d.forest.solo) children.push(Muted(r, t("fleet.solo")))
    const inspector = renderFleetInspector(r, d, baseVersion)
    if (inspector !== null && inspector !== undefined) children.push(inspector)
  }

  // Keep the scrollable content at least as tall as the saved fleet offset so shrinking
  // inspector content on hover cannot clamp the outer panel scroll back up.
  const scrolled = r.env.memory(r.sessionId).scroll.get("fleet") ?? 0
  const panelHeight = Number.isFinite(r.height) ? r.height : 600
  const minH = scrolled > 1 ? Math.ceil(scrolled + Math.max(160, panelHeight - 120)) : undefined

  return Section(
    r,
    {
      key: "fleet",
      title: t("fleet.title"),
      hint: timelineMode ? t("fleet.hintTimeline") : t("fleet.hint"),
      actions: [fitSegment, modeSegment],
      minH,
    },
    ...children,
  )
}
