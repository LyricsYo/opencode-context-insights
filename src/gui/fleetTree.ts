import {
  fleetPositionOf,
  fleetTimeAt,
  type FleetLayout,
  type FleetNode,
  type FleetTimeline,
  type FleetTimelineLink,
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

export function fleetTimelineLinkPath(
  link: FleetTimelineLink,
  timeline: Pick<FleetTimeline, "segments">,
  canvasWidth: number,
): string {
  const x1 = fleetPositionOf(timeline, link.at) * canvasWidth
  const x2 = fleetPositionOf(timeline, link.childStart) * canvasWidth
  const y1 = link.from * FLEET_ROW_H + FLEET_ROW_H / 2
  const y2 = link.to * FLEET_ROW_H + FLEET_ROW_H / 2
  const mid = (y1 + y2) / 2
  return `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`
}

export function fleetTimelineHasActiveNow(timeline: FleetTimeline): boolean {
  return timeline.rows.some((row) =>
    row.spans.some((span) => span.start <= timeline.now && span.end > timeline.now),
  )
}

export interface FleetTimelineSvgArgs {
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
}

/** SVG chart drawn by the timeline surface: grid, links, bars, gaps and row highlight. */
export function buildFleetTimelineSvg(args: FleetTimelineSvgArgs): string {
  const { timeline, canvasWidth, left, top, viewWidth, viewHeight, lit, selectedID, ticks, inkHex } = args
  const rowsHeight = timeline.rows.length * FLEET_ROW_H || FLEET_ROW_H
  const related = (id: string): boolean => lit === undefined || lit.has(id)
  const out: string[] = []

  for (const tick of ticks) {
    const x = tick.position * canvasWidth
    out.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="${rowsHeight}" stroke="${inkHex}" stroke-opacity="0.14" stroke-width="1"/>`,
    )
  }

  for (const link of timeline.links) {
    const child = timeline.rows[link.to]?.node
    const color = fleetSvgColor(fleetHue(child))
    const dash = child?.running === true ? ' stroke-dasharray="4 3"' : ""
    const opacity = related(link.parentID) && related(link.childID) ? 0.55 : 0.1
    out.push(
      `<path d="${fleetTimelineLinkPath(link, timeline, canvasWidth)}" fill="none" stroke="${color}" stroke-width="1.3"${dash} opacity="${opacity}"/>`,
    )
  }

  for (let index = 0; index < timeline.rows.length; index++) {
    const row = timeline.rows[index]
    const y = index * FLEET_ROW_H
    const hue = fleetSvgColor(fleetHue(row.node))
    const parts: string[] = []
    if (selectedID === row.node.id) {
      parts.push(
        `<rect x="0" y="${y}" width="${canvasWidth}" height="${FLEET_ROW_H}" fill="${inkHex}" fill-opacity="0.08"/>`,
      )
    }
    if (row.spans.length === 0) {
      const x = fleetPositionOf(timeline, row.node.createdAt) * canvasWidth
      parts.push(`<rect x="${x}" y="${y + 7}" width="2" height="10" rx="3" ry="3" fill="${hue}" opacity="0.5"/>`)
    } else {
      for (const part of row.spans) {
        const x1 = fleetPositionOf(timeline, part.start) * canvasWidth
        const x2 = fleetPositionOf(timeline, part.end) * canvasWidth
        const width = Math.max(2, x2 - x1)
        parts.push(`<rect x="${x1}" y="${y + 7}" width="${width}" height="10" rx="3" ry="3" fill="${hue}"/>`)
      }
    }
    const opacity = related(row.node.id) ? 1 : 0.35
    out.push(`<g opacity="${opacity}">${parts.join("")}</g>`)
  }

  for (const segment of timeline.segments.slice(1)) {
    if (segment.gap < 60_000) continue
    const x = segment.from * canvasWidth
    out.push(
      `<line x1="${x}" y1="0" x2="${x}" y2="${rowsHeight}" stroke="#f59e0b" stroke-width="2" stroke-dasharray="5 4" opacity="0.85"/>`,
    )
  }

  const transform = `translate(${-left} ${-top})`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${viewWidth}" height="${viewHeight}" viewBox="0 0 ${viewWidth} ${viewHeight}"><g transform="${transform}">${out.join("")}</g></svg>`
}
