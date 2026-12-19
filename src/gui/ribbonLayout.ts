import { mergeMilestoneGroups, type MilestoneGroup } from "../shared/report.ts"

/** One raw milestone marker before width-aware packing. */
export interface RibbonMarker {
  readonly index: number
  readonly to: number
  readonly rowID: string
  /** Percent of the full session, 0–100. */
  readonly x: number
  readonly group: MilestoneGroup
}

/** A packed marker, ready to render on the measured band. */
export interface RibbonItem extends RibbonMarker {
  /** Number of flags to draw on this marker. */
  readonly maxIcons: number
  /** Edge markers extend inward instead of centring on the step. */
  readonly align?: "start" | "end"
}

export const RIBBON_FALLBACK_WIDTH = 600

// Cell metrics mirror trend.css: 17px per flag, 1px between flags.
const FLAG_PX = 17
const FLAG_GAP_PX = 1
// One 17px flag plus the room edge alignment needs before it reaches its neighbour.
const MIN_MARKER_GAP_PX = 26
// Enough centre distance for two markers that both show 1, 2 or 3 flags.
const CAPACITY_3_PX = 56
const CAPACITY_2_PX = 38

const blockWidth = (flags: number): number => flags * FLAG_PX + Math.max(0, flags - 1) * FLAG_GAP_PX
const alignOf = (center: number, shown: number, width: number): "start" | "end" | undefined =>
  center - blockWidth(shown) / 2 < 0
    ? "start"
    : center + blockWidth(shown) / 2 > width
      ? "end"
      : undefined

/**
 * Merge markers that would collide, then decide how many flags each marker can show.
 * The marker keeps the step of the group that owns its highest-priority kind, so the
 * clicked step always carries the glyph drawn on the icon.
 */
export function layoutRibbonMilestones(
  markers: readonly RibbonMarker[],
  width: number,
  rowCount: number,
): RibbonItem[] {
  if (markers.length === 0 || width <= 0) return []
  const xOf = (index: number) => (rowCount <= 1 ? 50 : (index / (rowCount - 1)) * 100)
  const px = (marker: RibbonMarker) => (marker.x / 100) * width
  const sorted = [...markers].sort((left, right) => left.x - right.x)
  const packed: RibbonMarker[] = []
  for (const marker of sorted) {
    packed.push(marker)
    while (packed.length >= 2) {
      const right = packed[packed.length - 1]
      const left = packed[packed.length - 2]
      if (px(right) - px(left) >= MIN_MARKER_GAP_PX) break
      const group = mergeMilestoneGroups(left.group, right.group)
      const center = (xOf(Math.min(left.index, right.index)) + xOf(Math.max(left.to, right.to))) / 2
      const leftOwns = left.group.flags.some((flag) => flag.kind === group.lead)
      const rightOwns = right.group.flags.some((flag) => flag.kind === group.lead)
      const pick =
        leftOwns !== rightOwns
          ? leftOwns ? left : right
          : Math.abs(left.x - center) <= Math.abs(right.x - center) ? left : right
      packed.splice(-2, 2, {
        index: Math.min(left.index, right.index),
        to: Math.max(left.to, right.to),
        rowID: pick.rowID,
        x: pick.x,
        group,
      })
    }
  }
  return packed.map((item, index) => {
    const leftGap = index > 0 ? px(item) - px(packed[index - 1]) : Number.POSITIVE_INFINITY
    const rightGap = index + 1 < packed.length ? px(packed[index + 1]) - px(item) : Number.POSITIVE_INFINITY
    const spread = Math.min(leftGap, rightGap)
    const capacity = spread >= CAPACITY_3_PX ? 3 : spread >= CAPACITY_2_PX ? 2 : 1
    const center = px(item)
    let shown = Math.min(capacity, item.group.flags.length)
    let align = alignOf(center, shown, width)
    // An edge marker extends inward; shrink it until the shifted block clears the edge.
    while (align !== undefined && shown > 1) {
      shown -= 1
      align = alignOf(center, shown, width)
    }
    return { ...item, maxIcons: Math.min(capacity, shown), ...(align === undefined ? {} : { align }) }
  })
}
