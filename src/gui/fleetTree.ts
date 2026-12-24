import {
  fleetPositionOf,
  fleetTimeAt,
  type FleetLayout,
  type FleetNode,
  type FleetTimeline,
} from "../shared/fleet.ts"
import {
  FLEET_ROW_H,
  fleetHue,
  fleetLinkPath,
} from "./fleetModel.ts"

import { cssHex } from "./render.ts"

/** SVG decoders are happiest with #rrggbb; family hues arrive as CSS hsl(). */
export function fleetSvgColor(color: string): string {
  return cssHex(color)
}

export function fleetSetKey(set: ReadonlySet<string> | undefined): string {
  if (set === undefined) return "-"
  return [...set].sort().join(",")
}

export function fleetTreeLinksSvg(
  layout: FleetLayout,
  byID: ReadonlyMap<string, FleetNode>,
  lit: ReadonlySet<string> | undefined,
): string {
  const paths: string[] = []
  for (const link of layout.links) {
    const related = lit === undefined || (lit.has(link.from) && lit.has(link.to))
    const color = fleetSvgColor(fleetHue(byID.get(link.to)))
    const dash = link.running ? ' stroke-dasharray="5 4"' : ""
    paths.push(
      `<path d="${fleetLinkPath(link)}" fill="none" stroke="${color}" stroke-width="${link.running ? 2 : 1.4}"${dash} opacity="${related ? 0.85 : 0.18}"/>`,
    )
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}">${paths.join("")}</svg>`
}

export function fleetTickCount(canvasWidth: number): number {
  if (!Number.isFinite(canvasWidth) || canvasWidth <= 0) return 3
  return Math.max(3, Math.min(21, Math.round(canvasWidth / 150)))
}

export function fleetTimelineTicks(
  timeline: Pick<FleetTimeline, "segments">,
  count: number,
): Array<{ at: number; position: number }> {
  const ticks: Array<{ at: number; position: number }> = []
  const safe = Math.max(2, count)
  for (let index = 0; index < safe; index++) {
    const position = index / (safe - 1)
    ticks.push({ at: fleetTimeAt(timeline, position), position })
  }
  return ticks
}

export function fleetTimelineHasActiveNow(timeline: FleetTimeline): boolean {
  return timeline.rows.some((row) =>
    row.spans.some((span) => span.start <= timeline.now && span.end > timeline.now),
  )
}

export interface FleetTimelineShapesArgs {
  readonly timeline: FleetTimeline
  readonly canvasWidth: number
  readonly left: number
  readonly top: number
  readonly viewWidth: number
  readonly viewHeight: number
  readonly lit: ReadonlySet<string> | undefined
  readonly selectedID: string | undefined
  readonly ticks: readonly { at: number; position: number }[]
  readonly inkHex: string
  readonly paint: (color: string, opacity?: number) => any
}

/** Vector draw commands for the visible timeline viewport, drawn synchronously by `ui.canvas`. */
export function buildFleetTimelineShapes(args: FleetTimelineShapesArgs): any[] {
  const { timeline, canvasWidth, left, top, viewWidth, viewHeight, lit, selectedID, ticks, inkHex, paint } =
    args
  const related = (id: string): boolean => lit === undefined || lit.has(id)
  const out: any[] = []
  const visibleX = (x1: number, x2: number): boolean =>
    Math.max(x1, x2) >= left - 2 && Math.min(x1, x2) <= left + viewWidth + 2
  const startRow = Math.max(0, Math.floor(top / FLEET_ROW_H))
  const endRow = Math.min(timeline.rows.length - 1, Math.ceil((top + viewHeight) / FLEET_ROW_H) - 1)

  for (const tick of ticks) {
    const x = tick.position * canvasWidth - left
    if (x < -1 || x > viewWidth + 1) continue
    out.push({
      kind: "line",
      from: [x, 0],
      to: [x, viewHeight],
      color: paint(inkHex, 0.14),
      width: 1,
    })
  }

  for (const link of timeline.links) {
    const child = timeline.rows[link.to]?.node
    const y1 = link.from * FLEET_ROW_H + FLEET_ROW_H / 2
    const y2 = link.to * FLEET_ROW_H + FLEET_ROW_H / 2
    if (Math.max(y1, y2) < top || Math.min(y1, y2) > top + viewHeight) continue
    const x1c = fleetPositionOf(timeline, link.at) * canvasWidth
    const x2c = fleetPositionOf(timeline, link.childStart) * canvasWidth
    if (!visibleX(x1c, x2c)) continue
    const x1 = x1c - left
    const x2 = x2c - left
    const vy1 = y1 - top
    const vy2 = y2 - top
    const mid = (vy1 + vy2) / 2
    const color = fleetSvgColor(fleetHue(child))
    const opacity = related(link.parentID) && related(link.childID) ? 0.55 : 0.1
    out.push({
      kind: "path",
      d: `M ${x1} ${vy1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${vy2}`,
      stroke: paint(color, opacity),
      strokeWidth: 1.3,
      ...(child?.running === true ? { dash: [4, 3] } : {}),
    })
  }

  for (let index = startRow; index <= endRow; index++) {
    const row = timeline.rows[index]
    const y = index * FLEET_ROW_H - top
    const hue = fleetSvgColor(fleetHue(row.node))
    const opacity = related(row.node.id) ? 1 : 0.35
    if (selectedID === row.node.id) {
      out.push({
        kind: "rect",
        rect: [0, y, viewWidth, FLEET_ROW_H],
        fill: paint(inkHex, 0.08),
      })
    }
    if (row.spans.length === 0) {
      const x = fleetPositionOf(timeline, row.node.createdAt) * canvasWidth - left
      if (x >= -2 && x <= viewWidth + 2) {
        out.push({
          kind: "rect",
          rect: [x, y + 7, 2, 10],
          radius: 3,
          fill: paint(hue, opacity * 0.5),
        })
      }
      continue
    }
    for (const part of row.spans) {
      const x1c = fleetPositionOf(timeline, part.start) * canvasWidth
      const x2c = fleetPositionOf(timeline, part.end) * canvasWidth
      if (x2c < left - 2 || x1c > left + viewWidth + 2) continue
      out.push({
        kind: "rect",
        rect: [x1c - left, y + 7, Math.max(2, x2c - x1c), 10],
        radius: 3,
        fill: paint(hue, opacity),
      })
    }
  }

  for (const segment of timeline.segments.slice(1)) {
    if (segment.gap < 60_000) continue
    const x = segment.from * canvasWidth - left
    if (x < -2 || x > viewWidth + 2) continue
    out.push({
      kind: "line",
      from: [x, 0],
      to: [x, viewHeight],
      color: paint("#f59e0b", 0.85),
      width: 2,
      dash: [5, 4],
    })
  }

  return out
}
