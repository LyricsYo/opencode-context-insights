export const ZOOM_FIT = 1
export const ZOOM_CAP_FLOOR = 2
export const ZOOM_MAX = 40
export const ZOOM_PITCH_PX = 24
const ZOOM_WHEEL_RATE = 0.0015
const WHEEL_LINE_PX = 16

export function wheelDeltaPx(deltaY: number, deltaMode: number, pagePx: number): number {
  if (deltaMode === 1) return deltaY * WHEEL_LINE_PX
  if (deltaMode === 2) return deltaY * pagePx
  return deltaY
}

/** Vertical wheel gestures zoom; horizontal trackpad swipes and pinch gestures stay native. */
export function isVerticalWheel(event: { ctrlKey?: boolean; metaKey?: boolean; ctrl?: boolean; meta?: boolean; deltaX?: number; dx?: number; deltaY?: number; dy?: number }): boolean {
  const dx = event.deltaX ?? event.dx ?? 0
  const dy = event.deltaY ?? event.dy ?? 0
  const ctrl = event.ctrlKey ?? event.ctrl ?? false
  const meta = event.metaKey ?? event.meta ?? false
  return !ctrl && !meta && Math.abs(dx) <= Math.abs(dy)
}

export function wheelZoomFactor(deltaY: number, deltaMode: number, pagePx: number): number {
  return Math.exp(-wheelDeltaPx(deltaY, deltaMode, pagePx) * ZOOM_WHEEL_RATE)
}

/** Cap zoom so one unit still gets ZOOM_PITCH_PX at most, floored at 2× and capped at ZOOM_MAX. */
export function maxZoomFor(paneWidth: number, fullWidthPx: number): number {
  if (paneWidth <= 0 || fullWidthPx <= 0) return ZOOM_MAX
  return Math.min(ZOOM_MAX, Math.max(ZOOM_CAP_FLOOR, fullWidthPx / paneWidth))
}

export function maxZoomOf(paneWidth: number, span: number): number {
  return maxZoomFor(paneWidth, ZOOM_PITCH_PX * span)
}

export function clampZoom(zoom: number, maxZoom: number): number {
  return Math.min(Math.max(zoom, ZOOM_FIT), Math.max(ZOOM_FIT, maxZoom))
}

export function zoomLabelOf(zoom: number): string {
  return `×${String(Math.round(zoom * 10) / 10)}`
}

export interface ZoomAnchor {
  readonly frac: number
  readonly vx: number
}

export function zoomAnchorOf(scrollLeft: number, vx: number, contentWidth: number): ZoomAnchor {
  return { frac: Math.min(1, Math.max(0, (scrollLeft + vx) / Math.max(1, contentWidth))), vx }
}

export function anchoredScrollLeft(anchor: ZoomAnchor, contentWidth: number, paneWidth: number): number {
  const max = Math.max(0, contentWidth - paneWidth)
  return Math.min(max, Math.max(0, anchor.frac * contentWidth - anchor.vx))
}

export function panByDelta(scrollLeft: number, deltaY: number, deltaMode: number, pagePx: number, max: number): number {
  return Math.max(0, Math.min(scrollLeft + wheelDeltaPx(deltaY, deltaMode, pagePx), Math.max(0, max)))
}

export interface ChartViewport {
  zoom: number
  panX: number
}

export const fitViewport = (): ChartViewport => ({ zoom: ZOOM_FIT, panX: 0 })

/** Apply one wheel gesture to an overview chart viewport. Returns the next viewport and anchor-preserving change. */
export function zoomViewport(
  view: ChartViewport,
  gesture: { dy?: number; dx?: number; precise?: boolean; shift?: boolean },
  paneWidth: number,
  maxZoom: number,
): ChartViewport {
  if (paneWidth <= 0) return view
  const contentWidth = Math.max(1, view.zoom * paneWidth)
  const dx = gesture.dx ?? 0
  const dy = gesture.dy ?? 0
  if (gesture.shift || Math.abs(dx) > Math.abs(dy)) {
    const delta = gesture.shift ? dy : dx
    const panX = Math.max(0, Math.min(view.panX + delta, Math.max(0, contentWidth - paneWidth)))
    return { zoom: view.zoom, panX }
  }
  const factor = Math.exp(-dy * ZOOM_WHEEL_RATE)
  const next = clampZoom(view.zoom * factor, maxZoom)
  if (next === view.zoom) return view
  const nextWidth = next * paneWidth
  const maxPan = Math.max(0, nextWidth - paneWidth)
  return { zoom: next, panX: Math.max(0, Math.min(view.panX, maxPan)) }
}
