import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js"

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
export function isVerticalWheel(event: Pick<WheelEvent, "ctrlKey" | "metaKey" | "deltaX" | "deltaY">): boolean {
  return !event.ctrlKey && !event.metaKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY)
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

export function panByWheel(el: HTMLElement, event: WheelEvent, max: number): void {
  const next = Math.max(0, Math.min(el.scrollLeft + wheelDeltaPx(event.deltaY, event.deltaMode, el.clientWidth), Math.max(0, max)))
  if (next !== el.scrollLeft) el.scrollLeft = next
}

export interface OverviewZoomOptions {
  /** Reactive switch: wheel zoom only runs while the overview is the active view. */
  readonly enabled: () => boolean
  /** Maximum zoom for a pane width; called while handling a wheel. */
  readonly maxZoom: (paneWidth: number) => number
  /** Reactive key; changing it returns the chart to fit width. */
  readonly resetOn: () => unknown
}

export interface OverviewZoom {
  readonly zoom: Accessor<number>
  readonly zoomed: Accessor<boolean>
  /** Percent width for the zoomed canvas, "100%" at fit. */
  readonly width: Accessor<string>
  readonly label: Accessor<string>
  /** Measured content width in px (pane width × zoom); 0 until layout is available. */
  readonly contentWidth: Accessor<number>
  readonly attach: (el: HTMLElement) => void
  /** Optional larger wheel target (for example a chart row); defaults to the scroll element. */
  readonly attachWheel: (el: HTMLElement) => void
  readonly reset: () => void
}

/** Wheel zoom around the pointer, Shift+wheel pan and a reset-to-fit control for overview charts. */
export function createOverviewZoom(options: OverviewZoomOptions): OverviewZoom {
  const [zoom, setZoom] = createSignal(ZOOM_FIT)
  const [scroller, setScroller] = createSignal<HTMLElement>()
  const [wheelHost, setWheelHost] = createSignal<HTMLElement>()
  const [paneWidth, setPaneWidth] = createSignal(0)
  let anchor: ZoomAnchor | undefined
  let applied = ZOOM_FIT
  let pending: { factor: number; clientX: number } | undefined
  let frame: number | undefined
  // The ResizeObserver keeps the pane width fresh so wheel events avoid forced layout reads.
  const paneOf = (el: HTMLElement) => paneWidth() || el.clientWidth

  const cancelZoomFrame = () => {
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
      frame = undefined
    }
    pending = undefined
  }

  const reset = () => {
    cancelZoomFrame()
    anchor = undefined
    setZoom(ZOOM_FIT)
    const el = scroller()
    if (el !== undefined) el.scrollLeft = 0
  }

  const applyWheelZoom = () => {
    const request = pending!
    frame = undefined
    pending = undefined
    const scroll = scroller()!
    const pane = paneOf(scroll)
    setPaneWidth(pane)
    const next = clampZoom(zoom() * request.factor, options.maxZoom(pane))
    if (next === zoom()) return
    if (pane > 0) {
      const vx = Math.min(Math.max(request.clientX - scroll.getBoundingClientRect().left, 0), pane)
      anchor = zoomAnchorOf(scroll.scrollLeft, vx, zoom() * pane)
    }
    setZoom(next)
  }

  createEffect(on(options.resetOn, reset, { defer: true }))

  createEffect(() => {
    const el = scroller()
    if (el === undefined || typeof ResizeObserver === "undefined") return
    const measure = () => setPaneWidth(el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    onCleanup(() => observer.disconnect())
  })

  createEffect(() => {
    const scroll = scroller()
    if (scroll === undefined) return
    const el = wheelHost() ?? scroll
    const onWheel = (event: WheelEvent) => {
      if (!options.enabled() || !isVerticalWheel(event)) return
      event.preventDefault()
      const pane = paneOf(scroll)
      if (event.shiftKey) {
        panByWheel(scroll, event, zoom() * pane - pane)
        return
      }
      const factor = wheelZoomFactor(event.deltaY, event.deltaMode, pane)
      if (pending === undefined) {
        pending = { factor, clientX: event.clientX }
        frame = requestAnimationFrame(applyWheelZoom)
      } else {
        pending.factor *= factor
        pending.clientX = event.clientX
      }
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    onCleanup(() => {
      el.removeEventListener("wheel", onWheel)
      cancelZoomFrame()
    })
  })

  createEffect(() => {
    const value = zoom()
    if (value === applied) return
    applied = value
    const el = scroller()!
    const pane = paneOf(el)
    const contentWidth = value * pane
    if (anchor !== undefined) {
      el.scrollLeft = anchoredScrollLeft(anchor, contentWidth, pane)
      anchor = undefined
      return
    }
    el.scrollLeft = Math.min(el.scrollLeft, Math.max(0, contentWidth - pane))
  })

  return {
    zoom,
    zoomed: () => zoom() > ZOOM_FIT,
    width: () => `${String(Math.round(zoom() * 1000) / 10)}%`,
    label: () => zoomLabelOf(zoom()),
    contentWidth: () => zoom() * paneWidth(),
    attach: setScroller,
    attachWheel: setWheelHost,
    reset,
  }
}
