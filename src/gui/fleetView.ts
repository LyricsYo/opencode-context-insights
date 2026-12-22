import { CATEGORY_ORDER } from "../shared/estimate.ts"
import {
  fleetPositionOf,
  fleetTimeAt,
  type FleetHead,
  type FleetNode,
  type FleetPoint,
  type FleetTimeline,
  type FleetTimelineRow,
} from "../shared/fleet.ts"
import { fmt, span, stamp } from "../shared/report.ts"
import { CATEGORY_COLOR } from "./colors.ts"
import {
  fleetCacheOf,
  fleetIdOf,
  type FleetDerived,
  type FleetSessionCache,
} from "./fleetDerive.ts"
import {
  FLEET_BODY_MAX_H,
  FLEET_LABEL_W,
  FLEET_PX_PER_SECOND,
  FLEET_ROW_H,
  fleetAxisLabel,
  fleetHue,
  fleetStatusColor,
} from "./fleetModel.ts"
import {
  buildFleetTimelineSvg,
  fleetTreeLinksSvg,
  fleetSetKey,
  fleetTickCount,
  fleetTimelineHasActiveNow,
  fleetTimelineTicks,
} from "./fleetTree.ts"
import {
  fleetAvatar,
  fleetBadge,
  fleetHoverHandler,
  fleetSetHover,
  fleetTogglePin,
} from "./fleetUi.ts"
import {
  anchoredScrollLeft,
  clampZoom,
  maxZoomFor,
  wheelZoomFactor,
  zoomAnchorOf,
  zoomLabelOf,
} from "./overviewZoom.ts"
import { Dot, PressButton, handler, hex, kids, type RenderCtx } from "./render.ts"
import { spawnTask } from "./data.ts"
import { ui } from "./host.ts"

interface ImageSlotEntry {
  readonly key: string
  readonly image: any
  tick: number
}

interface ImageStore {
  readonly slots: Map<string, ImageSlotEntry>
  tick: number
}

const imageStores = new WeakMap<object, ImageStore>()
const MAX_IMAGE_SLOTS = 8

/** Keep one SVG image per active fleet slot and release the oldest when the VM image budget fills. */
function fleetSvgImageFor(
  r: RenderCtx,
  slot: string,
  key: string,
  make: () => string,
): { image: any; status: string } {
  const images = r.env.services?.Images
  if (images === undefined || images === null || typeof images.FromSvg !== "function") {
    return { image: undefined, status: "none" }
  }
  let store = imageStores.get(images)
  if (store === undefined) {
    store = { slots: new Map<string, ImageSlotEntry>(), tick: 0 }
    imageStores.set(images, store)
  }
  const stateOf = (image: any): any => {
    try {
      return typeof images.State === "function" ? images.State(image) : undefined
    } catch {
      return undefined
    }
  }
  const release = (image: any): void => {
    try {
      if (typeof images.Release === "function") images.Release(image)
    } catch {
      // image release is best-effort
    }
  }
  const existing = store.slots.get(slot)
  if (existing !== undefined) {
    if (existing.key === key) {
      const state = stateOf(existing.image)
      if (state === undefined || state === null || state.status !== "failed") {
        store.tick += 1
        existing.tick = store.tick
        return { image: existing.image, status: state?.status ?? "loaded" }
      }
    }
    release(existing.image)
    store.slots.delete(slot)
  }
  if (store.slots.size >= MAX_IMAGE_SLOTS) {
    let oldestKey: string | undefined
    let oldestTick = Number.POSITIVE_INFINITY
    for (const [candidate, entry] of store.slots) {
      if (entry.tick < oldestTick) {
        oldestTick = entry.tick
        oldestKey = candidate
      }
    }
    if (oldestKey !== undefined) {
      const dead = store.slots.get(oldestKey)
      if (dead !== undefined) release(dead.image)
      store.slots.delete(oldestKey)
    }
  }
  let image: any
  try {
    image = images.FromSvg(make())
  } catch {
    image = undefined
  }
  if (image === undefined || image === null) return { image: undefined, status: "none" }
  store.tick += 1
  store.slots.set(slot, { key, image, tick: store.tick })
  const state = stateOf(image)
  return { image, status: state?.status ?? "loaded" }
}

function clearFleetFocus(r: RenderCtx, focusId: string): void {
  spawnTask(() => {
    if (r.env.state.revoked) return
    if (r.env.activeSessionId !== r.sessionId || r.env.activeUi !== r.ui) return
    if (r.ui.fleetFocus !== focusId) return
    r.ui.fleetFocus = undefined
    r.env.fire()
  })
}

export function renderFleetTree(r: RenderCtx, d: FleetDerived, baseVersion: string): any {
  const focusId = r.ui.fleetFocus
  let focusGen = Number(r.ds.cache.fleetFocusGen) || 0
  if (focusId !== undefined) {
    if (r.ds.cache.fleetFocusSeen !== focusId) {
      r.ds.cache.fleetFocusSeen = focusId
      focusGen += 1
      r.ds.cache.fleetFocusGen = focusGen
    }
  } else {
    r.ds.cache.fleetFocusSeen = undefined
  }
  if (focusId !== undefined) clearFleetFocus(r, focusId)
  const layout = d.layout
  const lit = d.lit
  const litKey = fleetSetKey(lit)
  const imageInfo = fleetSvgImageFor(
    r,
    `tree:${r.sessionId}`,
    `${fleetIdOf(layout)}|${litKey}`,
    () => fleetTreeLinksSvg(layout, d.byID, lit),
  )
  const limitsKey = d.forest.nodes.map((node) => `${node.id}:${d.limitOf(node) ?? ""}`).join(",")
  const version = [
    baseVersion,
    "tree",
    fleetIdOf(layout),
    fleetIdOf(d.heads),
    fleetIdOf(d.activeOf),
    litKey,
    imageInfo.status,
    limitsKey,
    focusId ?? "",
    focusGen,
    d.stageWidth,
  ].join("|")
  return r.view.Memo("fleet:tree", version, () => buildTree(r, d, imageInfo.image, focusId, focusGen))
}

function buildTree(r: RenderCtx, d: FleetDerived, image: any, focusId?: string, focusGen = 0): any {
  const layout = d.layout
  const inspectedId = d.inspected?.id
  const pinnedId = r.ui.fleetPinned
  const canvasChildren: any[] = []
  // Layering: the link SVG is emitted first, before the card boxes. Later siblings paint and
  // hit-test above it, and ui.image has no press handlers, so the links stay pointer-silent.
  if (image !== undefined) {
    canvasChildren.push(
      ui.image({
        key: "fleet-links",
        image,
        w: layout.width,
        h: layout.height,
        fit: "fill",
        pin: { left: 0, top: 0 },
      }),
    )
  }
  for (const point of layout.points) {
    const node = d.byID.get(point.id)
    if (node === undefined) continue
    canvasChildren.push(
      buildFleetCard(r, d, node, point, layout.cardWidth, {
        active: inspectedId === node.id,
        pinned: pinnedId === node.id,
      }),
    )
  }
  if (focusId !== undefined && focusGen > 0) {
    const point = layout.points.find((item) => item.id === focusId)
    if (point !== undefined) {
      canvasChildren.push(
        ui.virtualList({
          key: `fleet-focus-marker:${focusId}:${focusGen}`,
          pin: { left: point.x, top: point.y },
          w: 1,
          h: 1,
          scrollY: false,
          count: 1,
          estimatedRowHeight: 1,
          version: focusGen,
          rowKey: () => "marker",
          scrollToIndex: 0,
          renderRow: () => ui.box({ w: 1, h: 1, opacity: 0, disabled: true }, []),
        }),
      )
    }
  }
  const stageWidth = Math.max(d.stageWidth, layout.width)
  const offsetX = Math.max(0, Math.round((stageWidth - layout.width) / 2))
  return ui.box(
    {
      key: "fleet-stage",
      w: "full",
      h: Math.min(420, layout.height),
      maxH: 420,
      scrollX: true,
      scrollY: true,
      radius: 7,
      fill: hex(r, r.palette.alpha(0.03)),
    },
    [
      ui.box(
        {
          key: "fleet-canvas",
          w: stageWidth,
          h: layout.height,
        },
        [
          ui.box(
            {
              key: "fleet-canvas-inner",
              w: layout.width,
              h: layout.height,
              pin: { left: offsetX, top: 0 },
            },
            canvasChildren,
          ),
        ],
      ),
    ],
  )
}

function buildFleetCard(
  r: RenderCtx,
  d: FleetDerived,
  node: FleetNode,
  point: FleetPoint,
  width: number,
  state: { active: boolean; pinned: boolean },
): any {
  const t = r.env.T
  const hue = fleetHue(node)
  const detail: FleetHead | undefined = d.heads.get(node.id)
  const limit = d.limitOf(node)
  const activeMs = d.activeOf.get(node.id)
  const lit = d.lit
  const related = lit === undefined || lit.has(node.id)
  const composition = detail?.composition
  const pctValue =
    composition !== undefined && limit !== undefined && limit > 0 && composition.total > 0
      ? Math.round((composition.total / limit) * 100)
      : undefined
  const occupancy = pctValue === undefined ? 1 : Math.min(100, Math.max(0, pctValue)) / 100
  const segments: Array<{ key: string; value: number; color: string }> = []
  if (composition !== undefined && composition.total > 0) {
    for (const category of CATEGORY_ORDER) {
      const value = composition.byCategory[category]
      if (value > 0) segments.push({ key: category, value, color: CATEGORY_COLOR[category] })
    }
  } else if (node.prompt + node.output > 0) {
    segments.push(
      { key: "in", value: node.prompt, color: "#5b8def" },
      { key: "out", value: node.output, color: "#22a06b" },
    )
  }
  const total = segments.reduce((sum, segment) => sum + segment.value, 0)
  const cost = detail?.cost ?? node.cost

  const barChildren =
    total > 0
      ? segments.map((segment) =>
          ui.box(
            {
              key: segment.key,
              w: `${(segment.value / total) * 100 * occupancy}%` as any,
              h: 5,
              fill: hex(r, segment.color),
            },
            [],
          ),
        )
      : []

  // Old fleet.css inherits line-height 1.45 from the panel root; Rune text defaults to 1.25.
  const metaStyle = { size: 9, color: r.palette.textBase, opacity: 0.5, tabular: true, noWrap: true, lineHeight: 13.05 }
  const meta: any[] = []
  if (activeMs) meta.push(ui.text(span(activeMs), { key: "active", ...metaStyle }))
  if (detail?.steps) meta.push(ui.text(t("fleet.steps", { n: String(detail.steps) }), { key: "steps", ...metaStyle }))
  if (pctValue !== undefined) meta.push(ui.text(`${pctValue}%`, { key: "pct", ...metaStyle }))

  return ui.col(
    {
      key: `card:${node.id}`,
      pin: { left: point.x - width / 2, top: point.y },
      w: width,
      h: 112,
      // CSS border takes 1px of layout on each side; Rune paints the border inside the box.
      px: 9,
      py: 8,
      gap: 3,
      radius: 7,
      clip: 7,
      role: "button",
      focusable: true,
      cursor: "pointer",
      label: node.title,
      help: node.title,
      fill: hex(r, r.palette.alpha(state.active ? 0.1 : 0.06)),
      border: state.active ? hex(r, hue) : hex(r, r.palette.alpha(0.16)),
      borderWidth: 1,
      opacity: related ? 1 : 0.34,
      onHover: fleetHoverHandler(r, node.id),
      onPress: handler(r, () => fleetTogglePin(r, node.id)),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
    },
    kids(
      // Old CSS inset 2px left shadow, drawn inside the 1px border ring.
      ui.box({ key: "hue", pin: { left: 1, top: 1, bottom: 1 }, w: 2, fill: hex(r, hue) }, []),
      ui.row(
        { key: "head", w: "full", gap: 5, align: "center", minW: 0 },
        kids(
          fleetAvatar(r, node.title, hue),
          Dot(r, fleetStatusColor(node), 8),
          ui.text(node.title, {
            size: 11,
            weight: "semibold",
            color: r.palette.textBase,
            lineHeight: 15.95,
            truncate: true,
            grow: 1,
            shrink: true,
            minW: 0,
            noWrap: true,
          }),
          node.isCurrent ? fleetBadge(r, t("fleet.self")) : null,
        ),
      ),
      ui.text(`${node.agent ?? "agent"}${node.model !== undefined ? ` · ${node.model}` : ""}`, {
        key: "duty",
        size: 10,
        color: r.palette.textBase,
        opacity: 0.55,
        lineHeight: 14.5,
        truncate: true,
        noWrap: true,
        w: "full",
      }),
      ui.text(`↑${fmt(node.prompt)} ↓${fmt(node.output)} · $${cost.toFixed(3)}`, {
        key: "metric",
        size: 10,
        color: r.palette.textBase,
        opacity: 0.8,
        lineHeight: 14.5,
        tabular: true,
        truncate: true,
        noWrap: true,
        w: "full",
      }),
      ui.row(
        {
          key: "bar",
          w: "full",
          h: 5,
          radius: 3,
          clip: 3,
          gap: 0,
          align: "center",
          fill: hex(r, r.palette.alpha(0.09)),
        },
        barChildren,
      ),
      ui.row({ key: "meta", w: "full", gap: 6, align: "center", minW: 0 }, meta),
    ),
  )
}

interface TimelineGeometry {
  readonly adaptive: boolean
  readonly plotW: number
  readonly rowsH: number
  readonly bodyH: number
  readonly maxTop: number
  readonly canvasW: number
  readonly maxLeft: number
  readonly zoom: number
  readonly maxZoom: number
  readonly panX: number
  readonly left: number
  readonly top: number
  readonly ticks: readonly { at: number; position: number }[]
  readonly lit: ReadonlySet<string> | undefined
  readonly selectedId: string | undefined
  readonly image: any
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(Math.max(value, min), Math.max(min, max))
}

export function renderFleetTimeline(r: RenderCtx, d: FleetDerived, baseVersion: string): any {
  const memory = r.env.memory(r.sessionId)
  const cache = fleetCacheOf(r.env, r.sessionId)
  const timeline = d.timeline
  const adaptive = r.ui.fleetTimelineFit !== "overview"
  const fitKey = `${adaptive ? "adaptive" : "overview"}|${timeline.start}|${timeline.rows.length}`
  if (cache.timelineFitKey !== undefined && cache.timelineFitKey !== fitKey) {
    memory.fleetLeft = undefined
    memory.fleetTop = undefined
    r.ui.fleetZoom = 1
    r.ui.fleetPanX = 0
  }
  cache.timelineFitKey = fitKey
  const contentWidth = Math.max(200, Math.round(r.width - 54))
  const plotW = Math.max(120, contentWidth - FLEET_LABEL_W)
  const rowsH = timeline.rows.length * FLEET_ROW_H || FLEET_ROW_H
  const bodyH = adaptive ? Math.min(rowsH, FLEET_BODY_MAX_H) : rowsH
  const maxTop = Math.max(0, rowsH - bodyH)
  const activeFullWidth = (timeline.active / 1000) * FLEET_PX_PER_SECOND
  const maxZoom = maxZoomFor(plotW, activeFullWidth)
  const rawZoom = typeof r.ui.fleetZoom === "number" && Number.isFinite(r.ui.fleetZoom) ? r.ui.fleetZoom : 1
  const zoom = adaptive ? 1 : clampZoom(rawZoom, maxZoom)
  const canvasW = adaptive ? Math.max(plotW, Math.round(activeFullWidth)) : Math.max(1, Math.round(plotW * zoom))
  const maxLeft = Math.max(0, canvasW - plotW)
  const rawPanX = typeof r.ui.fleetPanX === "number" && Number.isFinite(r.ui.fleetPanX) ? r.ui.fleetPanX : 0
  let panX = Math.round(clampNumber(rawPanX, 0, maxLeft))
  let left = adaptive
    ? Math.round(clampNumber(typeof memory.fleetLeft === "number" ? memory.fleetLeft : 0, 0, maxLeft))
    : panX
  let top = Math.round(clampNumber(typeof memory.fleetTop === "number" ? memory.fleetTop : 0, 0, maxTop))

  // Overview -> Fleet jump: position the picked row once without any DOM scrollIntoView.
  const focusId = r.ui.fleetFocus
  if (focusId !== undefined) {
    if (cache.lastFocus !== focusId) {
      cache.lastFocus = focusId
      const index = timeline.rows.findIndex((row) => row.node.id === focusId)
      if (index >= 0) {
        const row = timeline.rows[index]
        const nextTop = Math.min(maxTop, index * FLEET_ROW_H)
        if (nextTop !== top) {
          top = nextTop
          memory.fleetTop = top
        }
        if (adaptive || zoom > 1) {
          const start = fleetPositionOf(timeline, row.start) * canvasW
          const nextLeft = Math.max(0, Math.min(maxLeft, Math.round(start - 16)))
          if (nextLeft !== left) {
            left = nextLeft
            memory.fleetLeft = left
            if (!adaptive) {
              panX = left
              r.ui.fleetPanX = panX
            }
          }
        }
      }
    }
    clearFleetFocus(r, focusId)
  } else if (cache.lastFocus !== undefined) {
    cache.lastFocus = undefined
  }

  const tickCount = fleetTickCount(canvasW)
  const ticks = fleetTimelineTicks(timeline, tickCount)
  const lit = d.chain
  const selectedId = d.inspected?.id
  const litKey = fleetSetKey(lit)
  const svgKey = [
    fleetIdOf(timeline),
    canvasW,
    left,
    top,
    plotW,
    bodyH,
    litKey,
    selectedId ?? "",
    r.palette.inkHex,
  ].join("|")
  const imageInfo = fleetSvgImageFor(r, `timeline:${r.sessionId}`, svgKey, () =>
    buildFleetTimelineSvg({
      timeline,
      canvasWidth: canvasW,
      left,
      top,
      viewWidth: plotW,
      viewHeight: bodyH,
      lit,
      selectedID: selectedId,
      ticks,
      inkHex: r.palette.inkHex,
    }),
  )
  const geometry: TimelineGeometry = {
    adaptive,
    plotW,
    rowsH,
    bodyH,
    maxTop,
    canvasW,
    maxLeft,
    zoom,
    maxZoom,
    panX,
    left,
    top,
    ticks,
    lit,
    selectedId,
    image: imageInfo.image,
  }
  const version = [
    baseVersion,
    "timeline",
    fleetIdOf(timeline),
    adaptive ? "adaptive" : "overview",
    zoom,
    panX,
    left,
    top,
    plotW,
    bodyH,
    canvasW,
    litKey,
    selectedId ?? "",
    r.ui.fleetPinned ?? "",
    r.ui.fleetHover ?? "",
    r.palette.key,
    imageInfo.status,
  ].join("|")
  return r.view.Memo("fleet:timeline", version, () => buildTimeline(r, d, geometry))
}

function buildTimeline(r: RenderCtx, d: FleetDerived, geo: TimelineGeometry): any {
  const t = r.env.T
  const memory = r.env.memory(r.sessionId)
  const cache: FleetSessionCache = fleetCacheOf(r.env, r.sessionId)
  const timeline: FleetTimeline = d.timeline
  const {
    adaptive,
    plotW,
    rowsH,
    bodyH,
    maxTop,
    canvasW,
    maxLeft,
    zoom,
    maxZoom,
    panX,
    left,
    top,
    ticks,
    lit,
    selectedId,
    image,
  } = geo
  const duration = Math.max(1, timeline.end - timeline.start)
  const activeNow = fleetTimelineHasActiveNow(timeline)
  const related = (id: string): boolean => lit === undefined || lit.has(id)

  const eventX = (event: any): number => {
    if (typeof event?.x === "number" && Number.isFinite(event.x)) return event.x
    if (typeof event?.nx === "number" && Number.isFinite(event.nx)) return event.nx * plotW
    return 0
  }
  const eventY = (event: any): number => {
    if (typeof event?.y === "number" && Number.isFinite(event.y)) return event.y
    if (typeof event?.ny === "number" && Number.isFinite(event.ny)) return event.ny * bodyH
    return 0
  }
  const rowAt = (event: any): FleetTimelineRow | undefined => {
    if (timeline.rows.length === 0) return undefined
    const y = eventY(event)
    const index = Math.floor((top + y) / FLEET_ROW_H)
    if (index < 0 || index >= timeline.rows.length) return undefined
    return timeline.rows[index]
  }

  const onScroll = handler(r, (event: any) => {
    const dx = Number(event?.dx ?? 0)
    const dy = Number(event?.dy ?? 0)
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return
    const shift = event?.shift === true
    if (!adaptive) {
      if (event?.ctrl === true || event?.meta === true) return
      if (shift || Math.abs(dx) > Math.abs(dy)) {
        const delta = shift && Math.abs(dy) > Math.abs(dx) ? dy : dx
        if (maxLeft <= 0 || delta === 0) return
        const next = Math.round(clampNumber(panX + delta, 0, maxLeft))
        if (next === panX) return
        memory.fleetLeft = next
        r.ui.fleetPanX = next
        r.env.commitUi()
        return
      }
      const vx = clampNumber(eventX(event), 0, plotW)
      const factor = wheelZoomFactor(dy, 0, plotW)
      const nextZoom = clampZoom(zoom * factor, maxZoom)
      if (nextZoom === zoom) return
      const anchor = zoomAnchorOf(panX, vx, zoom * plotW)
      const nextPan = clampNumber(
        anchoredScrollLeft(anchor, nextZoom * plotW, plotW),
        0,
        Math.max(0, nextZoom * plotW - plotW),
      )
      memory.fleetLeft = nextPan
      r.ui.fleetZoom = nextZoom
      r.ui.fleetPanX = nextPan
      r.env.commitUi()
      return
    }
    let nextLeft = left
    let nextTop = top
    const horizontalDelta = shift ? dy : dx
    if (maxLeft > 0 && horizontalDelta !== 0) {
      nextLeft = Math.round(clampNumber(left + horizontalDelta, 0, maxLeft))
    }
    if (maxTop > 0 && !shift && dy !== 0) {
      nextTop = Math.round(clampNumber(top + dy, 0, maxTop))
    }
    if (nextLeft === left && nextTop === top) return
    memory.fleetLeft = nextLeft
    memory.fleetTop = nextTop
    r.env.fire()
  })

  const onPointerDown = handler(r, (event: any) => {
    const button = event?.button
    if (typeof button === "string" && button !== "left" && button !== "none") return
    if (typeof button !== "string" && typeof event?.buttons === "number" && (event.buttons & 1) === 0) return
    const row = rowAt(event)
    cache.drag = {
      x: eventX(event),
      y: eventY(event),
      left,
      top,
      panX,
      moved: false,
      ...(row !== undefined ? { rowId: row.node.id } : {}),
    }
  })

  const onPointerMove = handler(r, (event: any) => {
    const drag = cache.drag
    const x = eventX(event)
    const y = eventY(event)
    if (drag !== undefined) {
      if (typeof event?.buttons === "number" && event.buttons === 0) {
        cache.drag = undefined
      } else {
        const dx = x - drag.x
        const dy = y - drag.y
        if (!drag.moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) drag.moved = true
        if (drag.moved) {
          if (adaptive) {
            const nextLeft = Math.round(clampNumber(drag.left - dx, 0, maxLeft))
            const nextTop = Math.round(clampNumber(drag.top - dy, 0, maxTop))
            if (nextLeft !== left || nextTop !== top) {
              memory.fleetLeft = nextLeft
              memory.fleetTop = nextTop
              r.env.fire()
            }
          } else {
            const nextPan = Math.round(clampNumber(drag.panX - dx, 0, maxLeft))
            const nextTop = Math.round(clampNumber(drag.top - dy, 0, maxTop))
            if (nextPan !== panX || nextTop !== top) {
              memory.fleetLeft = nextPan
              memory.fleetTop = nextTop
              r.ui.fleetPanX = nextPan
              r.env.commitUi()
            }
          }
        }
        return
      }
    }
    if (typeof event?.buttons === "number" && (event.buttons & 1) !== 0) return
    const row = rowAt(event)
    fleetSetHover(r, row?.node.id)
  })

  const onPointerUp = handler(r, () => {
    const drag = cache.drag
    cache.drag = undefined
    if (drag !== undefined && !drag.moved && drag.rowId !== undefined) {
      fleetTogglePin(r, drag.rowId)
    }
  })

  const onKeyDown = handler(r, (event: any) => {
    const key = event?.key
    if (timeline.rows.length === 0) return
    if (key === "ArrowDown" || key === "ArrowUp") {
      const currentId = r.ui.fleetPinned ?? r.ui.fleetHover ?? selectedId
      let index = currentId === undefined ? -1 : timeline.rows.findIndex((row) => row.node.id === currentId)
      if (index < 0) index = key === "ArrowDown" ? 0 : timeline.rows.length - 1
      else index = Math.max(0, Math.min(timeline.rows.length - 1, index + (key === "ArrowDown" ? 1 : -1)))
      const nextId = timeline.rows[index].node.id
      if (r.ui.fleetHover !== nextId) r.env.setUiField(r.ui, "fleetHover", nextId)
      return
    }
    if (key === "Enter" || key === " ") {
      const target = r.ui.fleetHover ?? selectedId ?? r.ui.fleetPinned ?? timeline.rows[0].node.id
      fleetTogglePin(r, target)
      return
    }
    if (key === "Escape") {
      if (r.ui.fleetHover !== undefined) r.env.setUiField(r.ui, "fleetHover", undefined)
      else if (r.ui.fleetPinned !== undefined) r.env.setUiField(r.ui, "fleetPinned", undefined)
    }
  })

  // Axis tick labels in the fixed header column; pinned boxes approximate translateX alignment.
  const tickNodes: any[] = []
  for (let index = 0; index < ticks.length; index++) {
    const tick = ticks[index]
    const x = tick.position * canvasW - left
    const align = index === 0 ? "start" : index === ticks.length - 1 ? "end" : "center"
    const boxLeft = align === "start" ? x : align === "end" ? x - 140 : x - 70
    tickNodes.push(
      ui.box(
        {
          key: `tick:${index}`,
          pin: { left: boxLeft, top: 0 },
          w: 140,
          h: 16,
          align: "center",
          justify: align === "start" ? "start" : align === "end" ? "end" : "center",
        },
        [
          ui.text(fleetAxisLabel(tick.at, duration), {
            size: 9,
            color: r.palette.textBase,
            opacity: 0.5,
            tabular: true,
            noWrap: true,
            textAlign: align,
          }),
        ],
      ),
    )
  }
  const clearHoverOnEnter = handler(r, (event: any) => {
    if (event?.entered !== false) fleetSetHover(r, undefined)
  })
  const axisBox = ui.box({ key: "fleet-axis", w: plotW, h: 16, clip: true, onHover: clearHoverOnEnter }, tickNodes)

  const peak = Math.max(1, timeline.peak)
  const bucketNodes = timeline.buckets.map((count, index) => {
    const at = fleetTimeAt(timeline, (index + 0.5) / Math.max(1, timeline.buckets.length))
    const ratio = count / peak
    return ui.box(
      {
        key: `bucket:${index}`,
        grow: 1,
        h: count > 0 ? Math.max(2, ratio * 22) : 0,
        minH: count > 0 ? 2 : 0,
        fill: hex(r, count > 1 ? "#22a06b" : "#5b8def"),
        opacity: count > 0 ? 0.35 + 0.65 * ratio : 0.06,
        radius: 1,
        help: `${count} · ${stamp(at)}`,
      },
      [],
    )
  })
  const parallelBox = ui.row({ key: "fleet-parallel", w: plotW, h: 28, clip: true, align: "center", onHover: clearHoverOnEnter }, [
    ui.row(
      {
        key: "fleet-parallel-bars",
        w: canvasW,
        h: 22,
        gap: 1,
        align: "end",
        offset: { x: -left, y: 0 },
      },
      bucketNodes,
    ),
  ])

  const labelRows = timeline.rows.map((row) =>
    ui.box(
      {
        key: `label:${row.node.id}`,
        w: "full",
        h: FLEET_ROW_H,
        shrink: false,
        px: 6,
        gap: 4,
        align: "center",
        role: "button",
        focusable: true,
        cursor: "pointer",
        label: row.node.title,
        help: row.node.title,
        opacity: related(row.node.id) ? 1 : 0.35,
        hover: hex(r, r.palette.alpha(0.08)),
        press: hex(r, r.palette.alpha(0.1)),
        onHover: fleetHoverHandler(r, row.node.id),
        onPress: handler(r, () => fleetTogglePin(r, row.node.id)),
        hoverTransition: r.reducedMotion ? "instant" : 0.12,
      },
      kids(
        ui.row(
          {
            key: "row",
            grow: 1,
            minW: 0,
            gap: 4,
            align: "center",
            pl: Math.min(row.node.depth, 4) * 8,
          },
          kids(
            fleetAvatar(r, row.node.title, fleetHue(row.node)),
            ui.text(row.node.title, {
              size: 10,
              color: r.palette.textBase,
              grow: 1,
              minW: 0,
              truncate: true,
              noWrap: true,
            }),
          ),
        ),
        Dot(r, fleetStatusColor(row.node), 8),
      ),
    ),
  )
  const labelsViewport = ui.box(
    { key: "fleet-labels", w: FLEET_LABEL_W, h: bodyH, clip: true },
    [
      ui.col(
        { key: "fleet-labels-col", w: FLEET_LABEL_W, gap: 0, offset: { x: 0, y: -top } },
        labelRows,
      ),
    ],
  )

  const bodyChildren: any[] = []
  const surfaceProps: any = {
    key: "fleet-surface",
    w: plotW,
    h: bodyH,
    fit: "fill",
    focusable: true,
    cursor: "grab",
    onScroll,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onKeyDown,
  }
  if (image !== undefined) surfaceProps.image = image
  bodyChildren.push(ui.surface(surfaceProps))
  for (let index = 1; index < timeline.segments.length; index++) {
    const segment = timeline.segments[index]
    if (segment.gap < 60_000) continue
    const x = segment.from * canvasW - left
    bodyChildren.push(
      ui.box(
        {
          key: `gap:${index}`,
          pin: { left: x - 3.5, top: 0 },
          w: 7,
          h: bodyH,
          help: t("fleet.gap", { value: span(segment.gap) }),
          fill: hex(r, r.palette.alpha(0.001)),
          onHover: clearHoverOnEnter,
        },
        [
          ui.box(
            { key: "cap", pin: { left: 1, top: -top }, w: 5, h: 5, radius: 2.5, fill: hex(r, "#f59e0b") },
            [],
          ),
        ],
      ),
    )
  }
  if (activeNow) {
    const x = fleetPositionOf(timeline, timeline.now) * canvasW - left
    bodyChildren.push(
      ui.box(
        {
          key: "fleet-now",
          pin: { left: x, top: 0 },
          w: 1,
          h: bodyH,
          fill: hex(r, "#f59e0b"),
          opacity: 0.5,
          help: t("fleet.now"),
        },
        [],
      ),
    )
  }
  if (maxLeft > 0) {
    const thumbW = Math.max(12, Math.round((plotW / Math.max(1, canvasW)) * plotW))
    const thumbLeft = Math.max(
      0,
      Math.min(plotW - thumbW, Math.round((left / maxLeft) * (plotW - thumbW))),
    )
    bodyChildren.push(
      ui.box(
        {
          key: "fleet-hscroll",
          pin: { left: thumbLeft, top: Math.max(0, bodyH - 3) },
          w: thumbW,
          h: 3,
          radius: 1.5,
          fill: hex(r, r.palette.alpha(0.22)),
        },
        [],
      ),
    )
  }
  if (maxTop > 0) {
    const thumbH = Math.max(12, Math.round((bodyH / Math.max(1, rowsH)) * bodyH))
    const thumbTop = Math.max(
      0,
      Math.min(bodyH - thumbH, Math.round((top / maxTop) * (bodyH - thumbH))),
    )
    bodyChildren.push(
      ui.box(
        {
          key: "fleet-vscroll",
          pin: { left: Math.max(0, plotW - 3), top: thumbTop },
          w: 3,
          h: thumbH,
          radius: 1.5,
          fill: hex(r, r.palette.alpha(0.22)),
        },
        [],
      ),
    )
  }
  const bodyBox = ui.box({ key: "fleet-body", w: plotW, h: bodyH, clip: true }, bodyChildren)

  const fixedCol = ui.col({ key: "fleet-fixed", w: FLEET_LABEL_W, shrink: false, gap: 2 }, [
    ui.box({ key: "fleet-spacer", w: "full", h: 16 }, []),
    ui.row(
      { key: "fleet-parallel-head", w: "full", h: 28, px: 6, gap: 4, align: "center" },
      kids(
        ui.text(t("fleet.parallel"), {
          size: 11,
          color: r.palette.textBase,
          opacity: 0.45,
          noWrap: true,
        }),
        ui.text(t("fleet.peak", { n: String(timeline.peak) }), {
          size: 11,
          weight: "semibold",
          color: r.palette.textBase,
          tabular: true,
          noWrap: true,
        }),
      ),
    ),
    labelsViewport,
  ])
  const plotCol = ui.col({ key: "fleet-plot", grow: 1, minW: 0, gap: 2 }, [
    axisBox,
    parallelBox,
    bodyBox,
  ])

  const hint = ui.text(t("fleet.timelineHint"), {
    key: "fleet-hint",
    size: 10,
    color: r.palette.textBase,
    opacity: 0.5,
    noWrap: true,
    truncate: true,
    grow: 1,
    minW: 0,
    help: t("fleet.timelineHint"),
  })
  const resetChip =
    !adaptive && zoom > 1
      ? PressButton(r, {
          key: "fleet-zoom-reset",
          text: zoomLabelOf(zoom),
          help: t("trend.zoomReset"),
          px: 6,
          py: 1,
          onPress: handler(r, () => {
            memory.fleetLeft = 0
            r.ui.fleetZoom = 1
            r.ui.fleetPanX = 0
            r.env.commitUi()
          }),
        })
      : null
  const hintRow = ui.row(
    { key: "fleet-timeline-head", w: "full", gap: 6, align: "center", px: 6, onHover: clearHoverOnEnter },
    kids(hint, resetChip),
  )

  return ui.box(
    {
      key: "fleet-timeline",
      w: "full",
      gap: 2,
      py: 6,
      radius: 7,
      clip: 7,
      fill: hex(r, r.palette.alpha(0.03)),
      maxH: adaptive ? 420 : undefined,
      onHover: handler(r, (event: any) => {
        if (event?.entered === false) fleetSetHover(r, undefined)
      }),
    },
    [
      ui.row(
        { key: "fleet-timeline-row", w: "full", align: "start", minW: 0, gap: 0 },
        [fixedCol, plotCol],
      ),
      hintRow,
    ],
  )
}
