import { CATEGORY_ORDER } from "../../shared/estimate.ts"
import { clock, fmt, span, stamp } from "../../shared/report.ts"
import { fleetPositionOf, fleetTimeAt, type FleetDelegation, type FleetDetail, type FleetHead, type FleetNode, type FleetTimeline } from "../../shared/fleet.ts"
import { CATEGORY_COLOR } from "../colors.ts"
import { chip, chipRow, color, dot, fleetAvatar, muted, section, segment, toggleButton } from "../components.ts"
import type { RenderContext } from "../components.ts"
import { FLEET_BODY_MAX_H, FLEET_LABEL_W, FLEET_PX_PER_SECOND, FLEET_ROW_H, fleetAxisLabel, fleetDelegationMark, fleetHue, fleetKindColor, fleetKindLabel, fleetLinkPath, fleetStatusColor } from "../fleetModel.ts"
import { MESSAGE_PAGE } from "../paging.ts"
import type { FleetViewData } from "../fleet.ts"

function clampPan(pan: number, zoom: number): number {
  return Math.min(Math.max(0, 1 - 1 / zoom), Math.max(0, pan))
}

function buildFleetLinksSvg(_ctx: RenderContext, layout: FleetViewData["fleetLayout"], byId: Map<string, FleetNode>, lit: Set<string> | undefined): string {
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}">`,
  ]
  for (const link of layout.links) {
    const target = byId.get(link.to)
    const related = lit === undefined || (lit.has(link.from) && lit.has(link.to))
    parts.push(
      `<path d="${fleetLinkPath(link)}" fill="none" stroke="${fleetHue(target)}" stroke-width="${link.running ? 2 : 1.4}"${
        link.running ? ` stroke-dasharray="5 4"` : ""
      } opacity="${related ? 0.85 : 0.18}"/>`,
    )
  }
  parts.push("</svg>")
  return parts.join("")
}

function buildTimelineLinksSvg(timeline: FleetTimeline, byId: Map<string, FleetNode>, canvasWidth: number, rowsHeight: number, chain: Set<string> | undefined): string {
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasWidth}" height="${rowsHeight}" viewBox="0 0 ${canvasWidth} ${rowsHeight}">`,
  ]
  for (const link of timeline.links) {
    const x1 = fleetPositionOf(timeline, link.at) * canvasWidth
    const x2 = fleetPositionOf(timeline, link.childStart) * canvasWidth
    const y1 = link.from * FLEET_ROW_H + FLEET_ROW_H / 2
    const y2 = link.to * FLEET_ROW_H + FLEET_ROW_H / 2
    const mid = (y1 + y2) / 2
    const target = timeline.rows[link.to]?.node
    const related = chain === undefined || (chain.has(link.parentID) && chain.has(link.childID))
    parts.push(
      `<path d="M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}" fill="none" stroke="${fleetHue(target)}" stroke-width="1.3"${
        target?.running ? ` stroke-dasharray="4 3"` : ""
      } opacity="${related ? 0.55 : 0.1}"/>`,
    )
  }
  void byId
  parts.push("</svg>")
  return parts.join("")
}

function buildFleetOverviewSvg(
  ctx: RenderContext,
  timeline: FleetTimeline,
  byId: Map<string, FleetNode>,
  chain: Set<string> | undefined,
  plotWidth: number,
  headerH: number,
  rowsHeight: number,
  start: number,
  visible: number,
): string {
  const palette = ctx.palette
  const duration = Math.max(1, timeline.end - timeline.start)
  const height = headerH + rowsHeight
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${plotWidth}" height="${height}" viewBox="0 0 ${plotWidth} ${height}">`,
  ]
  const xOf = (at: number) => ((fleetPositionOf(timeline, at) - start) / visible) * plotWidth
  const axisCount = Math.max(3, Math.min(21, Math.round(plotWidth / 150)))
  for (let index = 0; index < axisCount; index++) {
    const pos = index / (axisCount - 1)
    const timePos = start + pos * visible
    if (pos < 0 || pos > 1) continue
    const at = fleetTimeAt(timeline, Math.min(1, Math.max(0, timePos)))
    const x = pos * plotWidth
    parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" stroke="${palette.grid}" stroke-width="1" opacity="0.65"/>`)
    parts.push(`<text x="${Math.min(plotWidth - 4, Math.max(4, x))}" y="12" text-anchor="${index === 0 ? "start" : index === axisCount - 1 ? "end" : "middle"}" font-size="9" fill="${palette.textFaint}">${fleetAxisLabel(at, duration)}</text>`)
  }
  const peak = Math.max(1, timeline.peak)
  const buckets = timeline.buckets
  if (buckets.length > 0) {
    const barW = Math.max(1, plotWidth / buckets.length - 1)
    for (let index = 0; index < buckets.length; index++) {
      const count = buckets[index]
      const timePos = (index + 0.5) / buckets.length
      if (timePos < start || timePos > start + visible) continue
      const x = ((timePos - start) / visible) * plotWidth
      const h = count > 0 ? Math.max(2, (count / peak) * 20) : 2
      const fill = count > 1 ? "#22a06b" : "#5b8def"
      parts.push(`<rect x="${x - barW / 2}" y="${18 + 24 - h}" width="${barW}" height="${h}" rx="1" fill="${fill}" opacity="${count > 0 ? 0.35 + (0.65 * count) / peak : 0.06}"/>`)
    }
  }
  for (let index = 0; index < timeline.rows.length; index++) {
    const row = timeline.rows[index]
    const hue = fleetHue(row.node)
    const y = headerH + index * FLEET_ROW_H
    const related = chain === undefined || chain.has(row.node.id)
    if (row.node.id === (timeline.rows.find((item) => item.node.isCurrent)?.node.id ?? "")) {
      parts.push(`<rect x="0" y="${y}" width="${plotWidth}" height="${FLEET_ROW_H}" fill="${palette.surface2}" opacity="0.5"/>`)
    }
    for (const part of row.spans) {
      const x1 = xOf(part.start)
      const x2 = xOf(part.end)
      const left = Math.max(0, x1)
      const right = Math.min(plotWidth, x2)
      if (right <= left) continue
      parts.push(`<rect x="${left}" y="${y + 5}" width="${Math.max(2, right - left)}" height="14" rx="3" fill="${hue}" opacity="${related ? 1 : 0.35}"/>`)
    }
    if (row.spans.length === 0) {
      const x = xOf(row.node.createdAt)
      if (x >= 0 && x <= plotWidth) parts.push(`<rect x="${x}" y="${y + 5}" width="2" height="14" fill="${hue}" opacity="0.5"/>`)
    }
  }
  for (const link of timeline.links) {
    const x1 = xOf(link.at)
    const x2 = xOf(link.childStart)
    if ((x1 < 0 && x2 < 0) || (x1 > plotWidth && x2 > plotWidth)) continue
    const y1 = headerH + link.from * FLEET_ROW_H + FLEET_ROW_H / 2
    const y2 = headerH + link.to * FLEET_ROW_H + FLEET_ROW_H / 2
    const mid = (y1 + y2) / 2
    const target = timeline.rows[link.to]?.node
    const related = chain === undefined || (chain.has(link.parentID) && chain.has(link.childID))
    parts.push(
      `<path d="M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}" fill="none" stroke="${fleetHue(target)}" stroke-width="1.3"${
        target?.running ? ` stroke-dasharray="4 3"` : ""
      } opacity="${related ? 0.55 : 0.1}"/>`,
    )
  }
  const nowX = xOf(timeline.now)
  const activeNow = timeline.rows.some((row) => row.spans.some((part) => part.start <= timeline.now && part.end > timeline.now))
  if (activeNow && nowX >= 0 && nowX <= plotWidth) {
    parts.push(`<line x1="${nowX}" y1="${headerH}" x2="${nowX}" y2="${height}" stroke="${palette.accent}" stroke-width="1" opacity="0.7"/>`)
  }
  void byId
  parts.push("</svg>")
  return parts.join("")
}

function fleetCard(ctx: RenderContext, fleet: FleetViewData, node: FleetNode, point: { x: number; y: number }, width: number): any {
  const { ui, t, store } = ctx
  const hue = fleetHue(node)
  const head = fleet.fleetHeads.get(node.id)
  const detail = head as FleetHead | undefined
  const active = fleet.fleetInspected?.id === node.id
  const activeMs = fleet.fleetActiveOf.get(node.id)
  const lit = fleet.fleetLit?.has(node.id)
  const pinned = store.fleetPinned === node.id
  const limit = fleet.fleetLimitOf(node)
  const segments = (() => {
    const composition = detail?.composition
    if (composition !== undefined && composition.total > 0) {
      return CATEGORY_ORDER.filter((category) => composition.byCategory[category] > 0).map((category) => ({
        value: composition.byCategory[category],
        color: CATEGORY_COLOR[category],
      }))
    }
    if (node.prompt + node.output <= 0) return []
    return [
      { value: node.prompt, color: "#5b8def" },
      { value: node.output, color: "#22a06b" },
    ]
  })()
  const total = segments.reduce((sum, item) => sum + item.value, 0)
  const pct = (() => {
    const composition = detail?.composition
    if (composition === undefined || limit === undefined || limit <= 0 || composition.total <= 0) return undefined
    return Math.round((composition.total / limit) * 100)
  })()
  const occupancy = pct === undefined ? 1 : Math.min(100, Math.max(0, pct)) / 100
  const barSegments =
    total > 0
      ? [
          ...segments,
          ...(occupancy < 1 && occupancy > 0 ? [{ value: total * (1 / occupancy - 1), color: ctx.palette.surface2 }] : []),
        ]
      : []
  const meta: any[] = []
  if (activeMs !== undefined && activeMs > 0) meta.push(ui.text(span(activeMs), { size: 9, color: "text-faint" }))
  if (detail?.steps !== undefined) meta.push(ui.text(t("fleet.steps", { n: String(detail.steps) }), { size: 9, color: "text-faint" }))
  if (pct !== undefined) meta.push(ui.text(`${pct}%`, { size: 9, color: "text-faint", tabular: true }))
  const children: any[] = [
    ui.row({ w: "full", align: "center", gap: 4, minW: 0 }, [
      fleetAvatar(ctx, node.title, hue, 16),
      dot(ui, fleetStatusColor(node), 6),
      ui.text(node.title, { size: 10, weight: "semibold", color: "text-strong", truncate: true, grow: 1, minW: 0 }),
      ...(node.isCurrent ? [chip(ctx, { name: t("fleet.self") })] : []),
    ]),
    ui.text(`${node.agent ?? "agent"}${node.model !== undefined ? ` · ${node.model}` : ""}`, {
      size: 9,
      color: "text-faint",
      truncate: true,
    }),
    ui.text(`↑${fmt(node.prompt)} ↓${fmt(node.output)} · $${(detail?.cost ?? node.cost).toFixed(3)}`, {
      size: 9,
      color: "text-weak",
      tabular: true,
      truncate: true,
    }),
  ]
  if (barSegments.length > 0) {
    children.push(
      ui.row(
        { w: "full", h: 5, radius: 2.5, fill: "surface-2", clip: 2.5, gap: 1, align: "stretch" },
        barSegments.map((segment, index) => ui.box({ key: `cardbar-${index}`, grow: segment.value, minW: 1, h: 5, fill: color(ui, segment.color) })),
      ),
    )
  }
  if (meta.length > 0) children.push(ui.row({ w: "full", align: "center", gap: 6, wrap: true }, meta))
  return ui.frame(
    {
      key: `fleet-card-${node.id}`,
      pin: { left: Math.round(point.x - width / 2), top: Math.round(point.y) },
      w: width,
      pad: 7,
      gap: 2,
      radius: 7,
      fill: "surface-1",
      border: active ? color(ui, hue) : "border-weak",
      borderWidth: active ? 1.5 : 1,
      opacity: lit === false ? 0.34 : 1,
      hover: "surface-hover",
      press: "surface-press",
      role: "button",
      focusable: true,
      label: node.title,
      help: node.title,
      onHover: (event: any) => {
        store.fleetHover = event.entered ? node.id : undefined
        store.fire()
      },
      onPress: () => {
        store.fleetPinned = pinned ? undefined : node.id
        store.fire()
      },
    },
    children,
  )
}

function renderInspector(ctx: RenderContext, fleet: FleetViewData, node: FleetNode): any {
  const { ui, t, store, controller } = ctx
  if (store.inspectorNodeId !== node.id) {
    store.inspectorNodeId = node.id
    store.inspectorExpanded = false
    store.inspectorExpandedRows = new Set()
    store.inspectorMessagesLimit = MESSAGE_PAGE
    store.inspectorDelegationsLimit = MESSAGE_PAGE
  }
  const detail: FleetDetail | undefined = fleet.fleetInspectedDetail
  const activeMs = fleet.fleetActiveOf.get(node.id)
  const limit = fleet.fleetLimitOf(node)
  const pinned = store.fleetPinned === node.id
  const incoming = fleet.fleetIncoming.get(node.id)
  const delegations: readonly FleetDelegation[] = fleet.fleetDelegations.get(node.id) ?? []
  const composition = detail?.composition
  const total = composition?.total ?? 0
  const cost = detail?.cost ?? node.cost
  const pct =
    limit !== undefined && limit > 0 && total > 0 ? Math.round((total / limit) * 100) : undefined
  const children: any[] = []
  children.push(
    ui.row({ w: "full", align: "center", gap: 6, minW: 0, wrap: true }, [
      fleetAvatar(ctx, node.title, fleetHue(node), 20),
      dot(ui, fleetStatusColor(node), 8),
      ui.text(node.title, { size: 12, weight: "semibold", color: "text-strong", truncate: true, grow: 1, minW: 0 }),
      ...(node.isCurrent ? [chip(ctx, { name: t("fleet.self") })] : []),
      ...(node.running ? [chip(ctx, { name: t("fleet.running"), color: "#22a06b" })] : []),
      ...(!node.running && node.outcome !== undefined ? [chip(ctx, { name: t(`fleet.outcome.${node.outcome}`) })] : []),
      ...(pinned
        ? [toggleButton(ctx, t("fleet.unpin"), false, () => { store.fleetPinned = undefined; store.fire() })]
        : []),
      ...(!node.isCurrent
        ? [toggleButton(ctx, t("fleet.open"), false, () => controller.openTab(store.serverKey, node.id))]
        : []),
    ]),
  )
  const summaryChips: any[] = [
    chip(ctx, { name: t("fleet.tokens"), value: `↑${fmt(node.prompt)} ↓${fmt(node.output)}` }),
  ]
  if (node.reasoning > 0) summaryChips.push(chip(ctx, { name: t("fleet.reasoning", { value: fmt(node.reasoning) }) }))
  if (node.cacheRead > 0 || node.cacheWrite > 0) {
    summaryChips.push(chip(ctx, { name: t("fleet.cache", { read: fmt(node.cacheRead), write: fmt(node.cacheWrite) }) }))
  }
  summaryChips.push(chip(ctx, { name: t("fleet.cost"), value: `$${cost.toFixed(4)}` }))
  if (activeMs !== undefined) summaryChips.push(chip(ctx, { value: span(activeMs) }))
  if (detail?.steps !== undefined) summaryChips.push(chip(ctx, { value: t("fleet.steps", { n: String(detail.steps) }) }))
  if (pct !== undefined) summaryChips.push(chip(ctx, { value: `${pct}%` }))
  children.push(chipRow(ctx, summaryChips))
  if (incoming !== undefined) {
    children.push(
      ui.col({ w: "full", gap: 2, pad: 6, radius: 5, fill: "surface-2" }, [
        ui.text(t("fleet.delegatedBy"), { size: 10, weight: "semibold", color: "text-weak" }),
        ui.row({ w: "full", align: "center", gap: 6 }, [
          fleetAvatar(ctx, incoming.parent.title, fleetHue(incoming.parent), 16),
          ui.box(
            { role: "button", focusable: true, hover: "surface-hover", radius: 4, px: 4, py: 1, onPress: () => { store.fleetPinned = incoming.parent.id; store.fire() } },
            [ui.text(incoming.parent.title, { size: 10, color: "text-interactive", truncate: true })],
          ),
          ui.text(clock(incoming.delegation.at), { size: 9, color: "text-faint", tabular: true }),
        ]),
        ...(incoming.delegation.description !== ""
          ? [ui.text(incoming.delegation.description, { size: 10, color: "text-faint", wrap: true })]
          : []),
      ]),
    )
  }
  children.push(
    ui.col({ w: "full", gap: 0 }, [
      ui.text(t("fleet.config"), { size: 10, weight: "semibold", color: "text-weak" }),
      ui.text(
        `${node.agent ?? "agent"}${
          node.provider !== undefined && node.model !== undefined
            ? ` · ${node.provider}/${node.model}`
            : node.model !== undefined
              ? ` · ${node.model}`
              : ""
        }`,
        { size: 10, color: "text-weak" },
      ),
      ui.text(node.id, { size: 9, color: "text-faint", mono: true, selectable: true }),
    ]),
  )
  if (composition !== undefined && composition.total > 0) {
    const legend = CATEGORY_ORDER.filter((category) => composition.byCategory[category] > 0).map((category) =>
      ui.row({ w: "full", align: "center", gap: 6 }, [
        dot(ui, CATEGORY_COLOR[category], 8),
        ui.text(t(`category.${category}`), { size: 10, color: "text-weak", grow: 1, truncate: true }),
        ui.text(`≈${fmt(composition.byCategory[category])} · ${((composition.byCategory[category] / composition.total) * 100).toFixed(1)}%`, {
          size: 10,
          color: "text-faint",
          tabular: true,
          noWrap: true,
        }),
      ]),
    )
    children.push(ui.col({ w: "full", gap: 2 }, [ui.text(t("fleet.composition"), { size: 10, weight: "semibold", color: "text-weak" }), ...legend]))
  }
  if (detail?.prompt !== undefined) {
    const prompt = detail.prompt
    children.push(
      ui.col({ w: "full", gap: 2 }, [
        ui.row({ w: "full", align: "center", gap: 6 }, [
          ui.text(t("fleet.prompt"), { size: 10, weight: "semibold", color: "text-weak" }),
          ui.text(clock(prompt.at), { size: 9, color: "text-faint" }),
        ]),
        ui.col({ w: "full", maxH: store.inspectorExpanded ? 320 : 96, scrollY: true, minH: 0, pad: 6, radius: 5, fill: "surface-2" }, [
          ui.text(prompt.text, { size: 10, mono: true, color: "text-weak", wrap: true, selectable: true }),
        ]),
        ...(prompt.text.length > 300
          ? [
              toggleButton(ctx, store.inspectorExpanded ? t("fleet.collapse") : t("fleet.expand"), false, () => {
                store.inspectorExpanded = !store.inspectorExpanded
                store.fire()
              }),
            ]
          : []),
      ]),
    )
  }
  const rows = detail?.rows ?? []
  if (rows.length > 0) {
    const reversed = [...rows].reverse().slice(0, store.inspectorMessagesLimit)
    const msgNodes = reversed.map((row) => {
      const open = store.inspectorExpandedRows.has(row.id)
      const colorValue = fleetKindColor(row.kind)
      return ui.col({ key: `fleet-msg-${row.id}`, w: "full", gap: 2 }, [
        ui.box(
          {
            w: "full",
            role: "button",
            focusable: true,
            hover: "surface-hover",
            press: "surface-press",
            radius: 4,
            px: 4,
            py: 2,
            fill: open ? "surface-selected" : undefined,
            onPress: () => store.toggleSetEntry(store.inspectorExpandedRows, row.id),
          },
          [
            ui.row({ w: "full", align: "center", gap: 4, minW: 0 }, [
              ui.text(open ? "▾" : "▸", { size: 9, color: "text-faint", w: 10, shrink: false }),
              chip(ctx, { name: fleetKindLabel((key) => t(key), row.kind), color: colorValue }),
              ui.text(row.text.length > 140 ? `${row.text.slice(0, 139)}…` : row.text, {
                size: 10,
                color: "text-weak",
                grow: 1,
                truncate: true,
                minW: 0,
              }),
              ui.text(clock(row.at), { size: 9, color: "text-faint", tabular: true, noWrap: true }),
            ]),
          ],
        ),
        ...(open
          ? [ui.col({ w: "full", pad: 6, radius: 5, fill: "surface-2" }, [ui.markdown({ source: row.text, size: 12, selectable: true, w: "full" })])]
          : []),
      ])
    })
    children.push(
      ui.col({ w: "full", gap: 4 }, [
        ui.row({ w: "full", align: "center", gap: 6 }, [
          ui.text(t("fleet.messages"), { size: 10, weight: "semibold", color: "text-weak" }),
          ui.text(
            t("fleet.messageCount", {
              shown: String(Math.min(store.inspectorMessagesLimit, rows.length)),
              total: String(rows.length),
            }),
            { size: 9, color: "text-faint" },
          ),
        ]),
        ui.col(
          {
            w: "full",
            maxH: 220,
            scrollY: true,
            gap: 2,
            minH: 0,
            onScroll: (event: any) => {
              if (store.inspectorMessagesLimit >= rows.length) return
              const near = typeof event.fy === "number" ? event.fy >= 0.97 : typeof event.y === "number" && typeof event.maxY === "number" && event.y >= event.maxY - 24
              if (near) {
                store.inspectorMessagesLimit = Math.min(rows.length, store.inspectorMessagesLimit + MESSAGE_PAGE)
                store.fire()
              }
            },
          },
          msgNodes,
        ),
      ]),
    )
  }
  if (delegations.length > 0) {
    const shown = delegations.slice(0, store.inspectorDelegationsLimit)
    const delNodes = shown.map((row, index) => {
      const linkable = row.childID !== undefined
      const mark = fleetDelegationMark(row.status)
      return ui.box(
        {
          key: `delegation-${row.childID ?? row.agent ?? index}-${row.at}`,
          w: "full",
          role: linkable ? "button" : undefined,
          focusable: linkable,
          hover: linkable ? "surface-hover" : undefined,
          radius: 4,
          px: 4,
          py: 2,
          opacity: linkable ? 1 : 0.75,
          help: row.result ?? row.prompt ?? row.description,
          onPress: linkable
            ? () => {
                store.fleetPinned = row.childID
                store.fire()
              }
            : undefined,
        },
        [
          ui.row({ w: "full", align: "center", gap: 4, minW: 0 }, [
            ui.text(mark.glyph, { size: 10, color: color(ui, mark.color), w: 12, shrink: false }),
            chip(ctx, { name: row.agent ?? t("fleet.subagent") }),
            ui.text(row.childTitle ?? row.description, { size: 10, color: "text-weak", grow: 1, truncate: true, minW: 0 }),
            ...(!row.exact ? [ui.text("≈", { size: 9, color: "text-faint", help: t("fleet.guessed") })] : []),
            ui.text(clock(row.at), { size: 9, color: "text-faint", tabular: true, noWrap: true }),
          ]),
        ],
      )
    })
    children.push(
      ui.col({ w: "full", gap: 4 }, [
        ui.row({ w: "full", align: "center", gap: 6 }, [
          ui.text(t("fleet.delegations"), { size: 10, weight: "semibold", color: "text-weak" }),
          ui.text(
            t("fleet.delegationCount", {
              shown: String(Math.min(store.inspectorDelegationsLimit, delegations.length)),
              total: String(delegations.length),
            }),
            { size: 9, color: "text-faint" },
          ),
        ]),
        ui.col(
          {
            w: "full",
            maxH: 180,
            scrollY: true,
            gap: 2,
            minH: 0,
            onScroll: (event: any) => {
              if (store.inspectorDelegationsLimit >= delegations.length) return
              const near = typeof event.fy === "number" ? event.fy >= 0.97 : typeof event.y === "number" && typeof event.maxY === "number" && event.y >= event.maxY - 24
              if (near) {
                store.inspectorDelegationsLimit = Math.min(delegations.length, store.inspectorDelegationsLimit + MESSAGE_PAGE)
                store.fire()
              }
            },
          },
          delNodes,
        ),
      ]),
    )
  }
  return ctx.ui.frame({ key: "fleet-inspector", w: "full", pad: 10, gap: 6, radius: 7, fill: "surface-1", border: "border-weak", borderWidth: 1 }, children)
}

function renderTimeline(ctx: RenderContext, fleet: FleetViewData, stageWidth: number): any {
  const { ui, t, store, controller } = ctx
  const timeline = fleet.fleetTimeline
  if (timeline.rows.length === 0) return ui.box({ key: "fleet-timeline-empty" })
  const headerH = 42
  const rowsHeight = Math.max(1, timeline.rows.length * FLEET_ROW_H)
  const totalHeight = headerH + rowsHeight
  const duration = Math.max(1, timeline.end - timeline.start)
  const chain = fleet.fleetChain
  const related = (id: string) => chain === undefined || chain.has(id)
  const activeNow = timeline.rows.some((row) => row.spans.some((spanEntry) => spanEntry.start <= timeline.now && spanEntry.end > timeline.now))
  const parallelHeader = ui.row({ w: FLEET_LABEL_W, h: 24, align: "center", gap: 4, px: 4, shrink: false }, [
    ui.text(t("fleet.parallel"), { size: 9, color: "text-faint" }),
    ui.spacer({ grow: 1 }),
    ui.text(t("fleet.peak", { n: String(timeline.peak) }), { size: 9, color: "text-weak", tabular: true }),
  ])
  const labels = ui.col(
    { w: FLEET_LABEL_W, shrink: false, gap: 0 },
    [
      ui.box({ h: 18, w: FLEET_LABEL_W }),
      parallelHeader,
      ...timeline.rows.map((row) => {
        const hue = fleetHue(row.node)
        return ui.box(
          {
            key: `fleet-label-${row.node.id}`,
            w: FLEET_LABEL_W,
            h: FLEET_ROW_H,
            role: "button",
            focusable: true,
            hover: "surface-hover",
            press: "surface-press",
            px: 4,
            opacity: related(row.node.id) ? 1 : 0.35,
            help: row.node.title,
            onHover: (event: any) => {
              store.fleetHover = event.entered ? row.node.id : undefined
              store.fire()
            },
            onPress: () => {
              store.fleetPinned = store.fleetPinned === row.node.id ? undefined : row.node.id
              store.fire()
            },
          },
          [
            ui.row({ w: "full", align: "center", gap: 4, pl: Math.min(row.node.depth, 4) * 8, minW: 0 }, [
              fleetAvatar(ctx, row.node.title, hue, 16),
              ui.text(row.node.title, { size: 10, color: "text-strong", truncate: true, grow: 1, minW: 0 }),
              dot(ui, fleetStatusColor(row.node), 6),
            ]),
          ],
        )
      }),
    ],
  )
  const width = Math.max(160, stageWidth - FLEET_LABEL_W - 24)
  if (store.fleetTimelineFit === "overview") {
    const zoom = Math.max(1, store.fleetTimelineZoom)
    const visible = 1 / zoom
    const start = clampPan(store.fleetTimelinePan, zoom)
    const svgId = controller.svgCache.get(
      `fleet-overview:${timeline.start}:${timeline.end}:${timeline.active}:${timeline.peak}:${timeline.now}:${store.fleetTimelinePan}:${zoom}:${store.fleetPinned ?? ""}:${chain === undefined ? "" : [...chain].sort().join(",")}:${ctx.palette.dark}:${width}:${totalHeight}`,
      (palette) => buildFleetOverviewSvg({ ...ctx, palette }, timeline, fleet.fleetByID, chain, width, headerH, rowsHeight, start, visible),
    )
    const pickRow = (ny: number | undefined) => {
      if (ny === undefined) return undefined
      const y = ny * totalHeight - headerH
      if (y < 0) return undefined
      const index = Math.floor(y / FLEET_ROW_H)
      return timeline.rows[index]?.node
    }
    const surface =
      svgId === undefined
        ? ui.box({ w: "full", h: totalHeight, fill: "surface-2", radius: 6 })
        : ui.surface({
            key: "fleet-overview-surface",
            image: svgId,
            w: "full",
            h: totalHeight,
            fit: "fill",
            focusable: true,
            label: t("fleet.title"),
            onPointerMove: (event: any) => {
              if (!event.inside) {
                store.fleetHover = undefined
                store.fire()
                return
              }
              const node = pickRow(event.ny)
              store.fleetHover = node?.id
              store.fire()
            },
            onPointerDown: (event: any) => {
              if (event.button !== "left" || !event.inside) return
              const node = pickRow(event.ny)
              if (node !== undefined) {
                store.fleetPinned = store.fleetPinned === node.id ? undefined : node.id
                store.fire()
              }
            },
            onScroll: (event: any) => {
              if (event.shift) {
                store.fleetTimelinePan = clampPan(store.fleetTimelinePan + (event.dy ?? 0) / 500, store.fleetTimelineZoom)
                store.fire()
                return
              }
              if (Math.abs(event.dx ?? 0) > Math.abs(event.dy ?? 0)) {
                store.fleetTimelinePan = clampPan(store.fleetTimelinePan + (event.dx ?? 0) / 600, store.fleetTimelineZoom)
                store.fire()
                return
              }
              const dy = typeof event.dy === "number" ? event.dy : 0
              if (dy === 0) return
              const nx = Math.min(1, Math.max(0, event.nx ?? 0.5))
              const anchor = store.fleetTimelinePan + nx / store.fleetTimelineZoom
              const nextZoom = Math.min(40, Math.max(1, store.fleetTimelineZoom * Math.exp(-dy * 0.0015)))
              store.fleetTimelineZoom = nextZoom
              store.fleetTimelinePan = clampPan(anchor - nx / nextZoom, nextZoom)
              store.fire()
            },
          })
    return ui.col({ w: "full", gap: 4 }, [
      ui.row({ w: "full", align: "start", gap: 4, minW: 0 }, [
        labels,
        ui.col({ w: "full", grow: 1, minW: 0, gap: 0 }, [
          ui.box({ w: "full", h: totalHeight, clip: true }, [
            surface,
          ]),
        ]),
      ]),
      ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
        ui.text(t("fleet.timelineHint"), { size: 10, color: "text-faint", wrap: true, grow: 1 }),
        ...(store.fleetTimelineZoom > 1
          ? [
              toggleButton(ctx, `×${String(Math.round(store.fleetTimelineZoom * 10) / 10)}`, true, () => {
                store.fleetTimelineZoom = 1
                store.fleetTimelinePan = 0
                store.fire()
              }, { title: t("trend.zoomReset") }),
            ]
          : []),
      ]),
    ])
  }
  const canvasWidth = Math.max(width, Math.round((timeline.active / 1000) * FLEET_PX_PER_SECOND))
  const pct = (at: number) => fleetPositionOf(timeline, at) * canvasWidth
  const tickCount = Math.max(3, Math.min(21, Math.round(canvasWidth / 150)))
  const ticks = Array.from({ length: tickCount }, (_, index) => {
    const position = index / (tickCount - 1)
    return { at: fleetTimeAt(timeline, position), position }
  })
  const axisNodes = ticks.map((tick, index) =>
    ui.text(fleetAxisLabel(tick.at, duration), {
      key: `fleet-tick-${index}`,
      pin: { left: Math.max(0, Math.min(canvasWidth - 60, tick.position * canvasWidth - (index === 0 ? 0 : index === tickCount - 1 ? 60 : 30))), top: 2 },
      w: 60,
      size: 9,
      color: "text-faint",
      tabular: true,
      noWrap: true,
      textAlign: index === 0 ? "start" : index === tickCount - 1 ? "end" : "center",
    }),
  )
  const peak = Math.max(1, timeline.peak)
  const bucketCount = timeline.buckets.length
  const barWidth = bucketCount > 0 ? Math.max(1, (canvasWidth - (bucketCount - 1)) / bucketCount) : 1
  const parallelBars = timeline.buckets.map((count, index) => {
    const at = fleetTimeAt(timeline, (index + 0.5) / Math.max(1, bucketCount))
    const h = count > 0 ? Math.max(2, Math.round((count / peak) * 20)) : 1
    return ui.box({
      key: `parallel-${index}`,
      w: barWidth,
      h,
      radius: 1,
      fill: color(ui, count > 1 ? "#22a06b" : "#5b8def"),
      opacity: count > 0 ? 0.35 + (0.65 * count) / peak : 0.06,
      help: `${count} · ${stamp(at)}`,
    })
  })
  const headerBox = ui.box({ w: canvasWidth, h: headerH }, [
    ...axisNodes,
    ui.row({ pin: { left: 0, right: 0, top: 18 }, h: 24, gap: 1, align: "end" }, parallelBars),
  ])
  const linksId = controller.svgCache.get(
    `fleet-links:${canvasWidth}:${rowsHeight}:${timeline.links.length}:${chain === undefined ? "" : [...chain].sort().join(",")}:${ctx.palette.dark}`,
    () => buildTimelineLinksSvg(timeline, fleet.fleetByID, canvasWidth, rowsHeight, chain),
  )
  const laneNodes: any[] = []
  for (const tick of ticks) {
    laneNodes.push(ui.box({ key: `fleet-grid-${tick.position}`, pin: { left: tick.position * canvasWidth, top: 0 }, w: 1, h: rowsHeight, fill: "border-weak", opacity: 0.55 }))
  }
  for (let index = 1; index < timeline.segments.length; index++) {
    const segment = timeline.segments[index]
    if (segment.gap < 60_000) continue
    laneNodes.push(
      ui.box({
        key: `fleet-gap-${index}`,
        pin: { left: segment.from * canvasWidth, top: 0 },
        w: Math.max(2, (segment.to - segment.from) * canvasWidth),
        h: rowsHeight,
        fill: "surface-3",
        opacity: 0.45,
        help: t("fleet.gap", { value: span(segment.gap) }),
      }),
    )
  }
  if (linksId !== undefined) {
    laneNodes.push(ui.image({ key: "fleet-links", image: linksId, w: canvasWidth, h: rowsHeight, fit: "fill", pin: { left: 0, top: 0 } }))
  }
  if (activeNow) {
    const nowPos = fleetPositionOf(timeline, timeline.now) * canvasWidth
    laneNodes.push(ui.box({ key: "fleet-now", pin: { left: nowPos, top: 0 }, w: 1, h: rowsHeight, fill: "accent", opacity: 0.7, help: t("fleet.now") }))
  }
  timeline.rows.forEach((row, index) => {
    const hue = fleetHue(row.node)
    const selected = fleet.fleetInspected?.id === row.node.id
    const laneChildren: any[] = []
    for (const [spanIndex, part] of row.spans.entries()) {
      const x1 = pct(part.start)
      const x2 = pct(part.end)
      laneChildren.push(
        ui.box({
          key: `fleet-span-${row.node.id}-${spanIndex}`,
          pin: { left: x1, top: 5 },
          w: Math.max(2, x2 - x1),
          h: 14,
          radius: 3,
          fill: color(ui, hue),
          help: `${row.node.title} · ${stamp(part.start)} → ${stamp(part.end)} · ${span(part.end - part.start)}`,
        }),
      )
    }
    if (row.spans.length === 0) {
      laneChildren.push(
        ui.box({
          key: `fleet-dot-${row.node.id}`,
          pin: { left: pct(row.node.createdAt), top: 5 },
          w: 2,
          h: 14,
          fill: color(ui, hue),
          opacity: 0.5,
        }),
      )
    }
    laneNodes.push(
      ui.box(
        {
          key: `fleet-lane-${row.node.id}`,
          pin: { left: 0, top: index * FLEET_ROW_H },
          w: canvasWidth,
          h: FLEET_ROW_H,
          fill: selected ? "surface-selected" : undefined,
          hover: "surface-hover",
          opacity: related(row.node.id) ? 1 : 0.35,
          onHover: (event: any) => {
            store.fleetHover = event.entered ? row.node.id : undefined
            store.fire()
          },
          onPress: () => {
            store.fleetPinned = store.fleetPinned === row.node.id ? undefined : row.node.id
            store.fire()
          },
          help: row.node.title,
        },
        laneChildren,
      ),
    )
  })
  const lanesBox = ui.box({ w: canvasWidth, h: rowsHeight }, laneNodes)
  const plot = ui.col({ w: canvasWidth, gap: 0 }, [headerBox, lanesBox])
  return ui.col({ w: "full", gap: 4 }, [
    ui.col(
      {
        key: "fleet-timeline-scroll",
        w: "full",
        maxH: FLEET_BODY_MAX_H,
        scrollY: true,
        minH: 0,
        gap: 0,
      },
      [
        ui.row({ w: "full", align: "start", gap: 4, minW: 0 }, [
          labels,
          ui.col({ w: "full", grow: 1, minW: 0, scrollX: true, gap: 0 }, [plot]),
        ]),
      ],
    ),
    ui.text(t("fleet.timelineHint"), { size: 10, color: "text-faint", wrap: true }),
  ])
}

export function renderFleet(ctx: RenderContext): any[] {
  const { ui, t, store, base } = ctx
  const stageWidth = Math.max(320, ctx.width - 56)
  const fleet = store.fleetModel(base, stageWidth)
  if (fleet === undefined) {
    return [
      section(ctx, {
        key: "oc-fleet",
        title: t("fleet.title"),
        hint: t("fleet.hintTimeline"),
        children: [muted(ctx, t("loading"))],
        gap: 8,
      }),
    ]
  }
  const actions = [
    segment(ctx, [
      {
        id: "fleet-adaptive",
        label: t("trend.adaptive"),
        active: store.fleetTimelineFit === "adaptive",
        title: t("fleet.adaptiveHint"),
        disabled: store.fleetMode !== "timeline",
        onPress: () => {
          store.fleetTimelineFit = "adaptive"
          store.fleetTimelineZoom = 1
          store.fleetTimelinePan = 0
          store.fire()
        },
      },
      {
        id: "fleet-overview",
        label: t("trend.overview"),
        active: store.fleetTimelineFit === "overview",
        title: t("fleet.overviewHint"),
        disabled: store.fleetMode !== "timeline",
        onPress: () => {
          store.fleetTimelineFit = "overview"
          store.fleetTimelineZoom = 1
          store.fleetTimelinePan = 0
          store.fire()
        },
      },
    ]),
    segment(ctx, [
      { id: "fleet-timeline", label: t("fleet.timeline"), active: store.fleetMode === "timeline", onPress: () => store.toggleFleetMode("timeline") },
      { id: "fleet-tree", label: t("fleet.tree"), active: store.fleetMode === "tree", onPress: () => store.toggleFleetMode("tree") },
    ]),
  ]
  const summary = fleet.fleetSummary
  const timeline = fleet.fleetTimeline
  const chips: any[] = [
    chip(ctx, { name: t("fleet.agents"), value: String(summary.agents) }),
    chip(ctx, { name: t("fleet.running"), value: String(summary.running), color: summary.running > 0 ? "#22a06b" : undefined }),
    chip(ctx, { name: t("fleet.active"), value: span(timeline.active), title: t("fleet.activeTip") }),
    chip(ctx, { name: t("fleet.activeSum"), value: span(timeline.activeSum), title: t("fleet.activeSumTip") }),
    chip(ctx, { name: t("fleet.tokens"), value: `↑${fmt(summary.prompt)} ↓${fmt(summary.output)}` }),
    chip(ctx, { name: t("fleet.cost"), value: `$${summary.cost.toFixed(4)}` }),
  ]
  if (store.fleetMode === "timeline") chips.push(chip(ctx, { name: t("fleet.parallel"), value: t("fleet.peak", { n: String(timeline.peak) }) }))
  const body: any[] = [chipRow(ctx, chips)]
  if (store.fleetMode === "tree" && fleet.fleetCategories.length > 0) {
    body.push(
      chipRow(
        ctx,
        fleet.fleetCategories.map((category) => chip(ctx, { name: t(`category.${category}`), color: CATEGORY_COLOR[category] })),
      ),
    )
  }
  if (fleet.fleet.nodes.length === 0) {
    body.push(muted(ctx, t("fleet.empty")))
  } else {
    if (store.fleetMode === "tree") {
      const layout = fleet.fleetLayout
      const linksId = ctx.controller.svgCache.get(
        `fleet-tree-links:${layout.width}:${layout.height}:${layout.links.length}:${fleet.fleetLit === undefined ? "" : [...fleet.fleetLit].sort().join(",")}:${ctx.palette.dark}`,
        () => buildFleetLinksSvg(ctx, layout, fleet.fleetByID, fleet.fleetLit),
      )
      const stageChildren: any[] = []
      if (linksId !== undefined) {
        stageChildren.push(ui.image({ key: "fleet-tree-links", image: linksId, w: layout.width, h: layout.height, fit: "fill", pin: { left: 0, top: 0 } }))
      }
      for (const point of layout.points) {
        const node = fleet.fleetByID.get(point.id)
        if (node !== undefined) stageChildren.push(fleetCard(ctx, fleet, node, point, layout.cardWidth))
      }
      body.push(
        ui.col(
          {
            key: "fleet-stage-scroll",
            w: "full",
            maxH: FLEET_BODY_MAX_H,
            scrollY: true,
            scrollX: true,
            minH: 0,
          },
          [ui.box({ w: layout.width, h: layout.height }, stageChildren)],
        ),
      )
    } else {
      body.push(renderTimeline(ctx, fleet, stageWidth))
    }
    if (fleet.fleet.solo) body.push(muted(ctx, t("fleet.solo")))
    if (fleet.fleetInspected !== undefined) body.push(renderInspector(ctx, fleet, fleet.fleetInspected))
  }
  return [
    section(ctx, {
      key: "oc-fleet",
      title: t("fleet.title"),
      hint: store.fleetMode === "timeline" ? t("fleet.hintTimeline") : t("fleet.hint"),
      actions,
      children: body,
      gap: 8,
    }),
  ]
}

