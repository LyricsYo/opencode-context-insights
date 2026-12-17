import { createSignal } from "solid-js"
import { describe, test } from "vitest"
import assert from "node:assert/strict"
import {
  ZOOM_CAP_FLOOR,
  ZOOM_FIT,
  ZOOM_MAX,
  anchoredScrollLeft,
  clampZoom,
  createOverviewZoom,
  isVerticalWheel,
  maxZoomFor,
  maxZoomOf,
  panByWheel,
  wheelDeltaPx,
  wheelZoomFactor,
  zoomAnchorOf,
  zoomLabelOf,
  type OverviewZoom,
} from "../../src/client/overviewZoom.ts"
import { mount } from "./helpers/mount.tsx"
import { nextFrame } from "./helpers/zoom.ts"

const panEvent = (patch: Partial<WheelEvent> = {}): WheelEvent =>
  ({ deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, deltaX: 0, shiftKey: false, clientX: 0, preventDefault() {}, ...patch }) as WheelEvent

const wheelEvent = (init: WheelEventInit): WheelEvent => new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init })

function setBox(el: HTMLElement, width: number, left = 0): void {
  Object.defineProperty(el, "clientWidth", { configurable: true, get: () => width })
  el.getBoundingClientRect = () =>
    ({ left, top: 0, width, height: 112, right: left + width, bottom: 112, x: left, y: 0, toJSON() {} }) as DOMRect
}

interface HarnessProps {
  readonly enabled?: () => boolean
  readonly maxZoom?: (pane: number) => number
  readonly resetOn?: () => unknown
  readonly resetEarly?: boolean
  readonly separateWheel?: boolean
  readonly onReady?: (zoom: OverviewZoom) => void
}

function Harness(props: HarnessProps) {
  const zoom = createOverviewZoom({
    enabled: props.enabled ?? (() => true),
    maxZoom: props.maxZoom ?? ((pane) => maxZoomOf(pane, 10)),
    resetOn: props.resetOn ?? (() => "fit"),
  })
  props.onReady?.(zoom)
  if (props.resetEarly === true) zoom.reset()
  return (
    <div>
      <div
        ref={zoom.attach}
        class="scroller"
        style={{ width: zoom.width() }}
        data-zoomed={String(zoom.zoomed())}
        data-label={zoom.label()}
        data-content-width={String(zoom.contentWidth())}
      />
      {props.separateWheel === true ? <div ref={zoom.attachWheel} class="wheel" /> : null}
      <button type="button" class="reset" onClick={zoom.reset}>
        reset
      </button>
    </div>
  )
}

const resetClick = (container: HTMLElement) => container.querySelector<HTMLButtonElement>(".reset")!.click()

describe("overviewZoom", () => {
  test("wheel math and zoom helpers", () => {
    assert.equal(wheelDeltaPx(3, 0, 400), 3)
    assert.equal(wheelDeltaPx(3, 1, 400), 48)
    assert.equal(wheelDeltaPx(3, 2, 400), 1200)

    assert.equal(isVerticalWheel({ ctrlKey: false, metaKey: false, deltaX: 0, deltaY: 10 }), true)
    assert.equal(isVerticalWheel({ ctrlKey: false, metaKey: false, deltaX: 5, deltaY: 5 }), true)
    assert.equal(isVerticalWheel({ ctrlKey: true, metaKey: false, deltaX: 0, deltaY: 10 }), false)
    assert.equal(isVerticalWheel({ ctrlKey: false, metaKey: true, deltaX: 0, deltaY: 10 }), false)
    assert.equal(isVerticalWheel({ ctrlKey: false, metaKey: false, deltaX: 20, deltaY: 10 }), false)

    assert.ok(wheelZoomFactor(-100, 0, 400) > 1)
    assert.ok(wheelZoomFactor(100, 0, 400) < 1)

    assert.equal(maxZoomFor(0, 400), ZOOM_MAX)
    assert.equal(maxZoomFor(400, 0), ZOOM_MAX)
    assert.equal(maxZoomFor(400, 100), ZOOM_CAP_FLOOR)
    assert.equal(maxZoomFor(400, 2000), 5)
    assert.equal(maxZoomFor(400, 99_999), ZOOM_MAX)
    assert.equal(maxZoomOf(100, 20), 4.8)

    assert.equal(clampZoom(0.5, 4), ZOOM_FIT)
    assert.equal(clampZoom(3, 4), 3)
    assert.equal(clampZoom(5, 4), 4)
    assert.equal(clampZoom(3, 0), ZOOM_FIT)
    assert.equal(zoomLabelOf(1.26), "×1.3")
    assert.equal(zoomLabelOf(1), "×1")

    assert.deepEqual(zoomAnchorOf(50, 50, 400), { frac: 0.25, vx: 50 })
    assert.equal(zoomAnchorOf(-100, 50, 400).frac, 0)
    assert.equal(zoomAnchorOf(400, 100, 400).frac, 1)
    assert.equal(zoomAnchorOf(0, 0, 0).frac, 0)

    assert.equal(anchoredScrollLeft({ frac: 0.5, vx: 50 }, 800, 400), 350)
    assert.equal(anchoredScrollLeft({ frac: 0, vx: 50 }, 800, 400), 0)
    assert.equal(anchoredScrollLeft({ frac: 1, vx: 0 }, 800, 400), 400)
    assert.equal(anchoredScrollLeft({ frac: 1, vx: 0 }, 200, 400), 0)
  })

  test("pans horizontally with wheel deltas and clamps to the scroll range", () => {
    const el = document.createElement("div")
    setBox(el, 400)
    el.scrollLeft = 10
    panByWheel(el, panEvent({ deltaY: 100 }), 50)
    assert.equal(el.scrollLeft, 50)
    panByWheel(el, panEvent({ deltaY: 100 }), 200)
    assert.equal(el.scrollLeft, 150)
    panByWheel(el, panEvent({ deltaY: -1000 }), 200)
    assert.equal(el.scrollLeft, 0)
    panByWheel(el, panEvent({ deltaY: 0 }), 200)
    assert.equal(el.scrollLeft, 0)
    panByWheel(el, panEvent({ deltaY: 1, deltaMode: 2 }), 200)
    assert.equal(el.scrollLeft, 200)
  })

  test("zooms around the pointer, pans with Shift+wheel and resets on control and key changes", async () => {
    const [enabled, setEnabled] = createSignal(true)
    const [key, setKey] = createSignal("fit")
    let api!: OverviewZoom
    const { container, dispose } = mount(() => <Harness enabled={enabled} resetOn={key} onReady={(value) => (api = value)} />)
    const scroller = container.querySelector<HTMLElement>(".scroller")!
    setBox(scroller, 400, 20)

    const horizontal = wheelEvent({ deltaX: 100, deltaY: 0, clientX: 100 })
    scroller.dispatchEvent(horizontal)
    assert.equal(horizontal.defaultPrevented, false)
    assert.equal(api.zoom(), ZOOM_FIT)

    const pinched = wheelEvent({ deltaY: -100, ctrlKey: true, clientX: 100 })
    scroller.dispatchEvent(pinched)
    assert.equal(pinched.defaultPrevented, false)
    assert.equal(api.zoom(), ZOOM_FIT)

    setEnabled(false)
    const blocked = wheelEvent({ deltaY: -100, clientX: 100 })
    scroller.dispatchEvent(blocked)
    assert.equal(blocked.defaultPrevented, false)
    assert.equal(api.zoom(), ZOOM_FIT)
    setEnabled(true)

    const zoomIn = wheelEvent({ deltaY: -200, clientX: 120 })
    scroller.dispatchEvent(zoomIn)
    await nextFrame()
    assert.equal(zoomIn.defaultPrevented, true)
    assert.ok(api.zoom() > 1)
    assert.equal(api.zoomed(), true)
    assert.equal(api.label(), zoomLabelOf(api.zoom()))
    assert.equal(scroller.style.width, api.width())
    assert.ok(api.contentWidth() > 400)
    assert.equal(api.contentWidth(), api.zoom() * 400)
    assert.ok(scroller.scrollLeft > 0)

    scroller.scrollLeft = 20
    scroller.dispatchEvent(wheelEvent({ deltaY: 50, shiftKey: true }))
    assert.equal(scroller.scrollLeft, 70)
    scroller.dispatchEvent(wheelEvent({ deltaY: 100_000, shiftKey: true }))
    assert.equal(scroller.scrollLeft, Math.max(0, api.zoom() * 400 - 400))

    setKey("other")
    await Promise.resolve()
    assert.equal(api.zoom(), ZOOM_FIT)
    assert.equal(scroller.style.width, "100%")
    assert.equal(scroller.scrollLeft, 0)
    assert.equal(api.zoomed(), false)

    const zoomOutAtFit = wheelEvent({ deltaY: 100, clientX: 120 })
    scroller.dispatchEvent(zoomOutAtFit)
    await nextFrame()
    assert.equal(api.zoom(), ZOOM_FIT)
    assert.equal(zoomOutAtFit.defaultPrevented, true)

    scroller.dispatchEvent(wheelEvent({ deltaY: -200, clientX: 120 }))
    await nextFrame()
    assert.ok(api.zoom() > 1)
    resetClick(container)
    assert.equal(api.zoom(), ZOOM_FIT)
    assert.equal(scroller.scrollLeft, 0)
    dispose()
  })

  test("coalesces wheel events into one animation frame around the latest pointer", async () => {
    let api!: OverviewZoom
    const { container, dispose } = mount(() => <Harness onReady={(value) => (api = value)} />)
    const scroller = container.querySelector<HTMLElement>(".scroller")!
    setBox(scroller, 400, 20)

    scroller.dispatchEvent(wheelEvent({ deltaY: -100, clientX: 100 }))
    scroller.dispatchEvent(wheelEvent({ deltaY: -100, clientX: 200 }))
    assert.equal(api.zoom(), ZOOM_FIT, "zoom commits on the next frame")
    await nextFrame()
    const expected = clampZoom(wheelZoomFactor(-100, 0, 400) ** 2, maxZoomOf(400, 10))
    assert.equal(api.zoom(), expected)
    const anchored = anchoredScrollLeft(
      zoomAnchorOf(0, 180, 400),
      expected * 400,
      400,
    )
    assert.equal(scroller.scrollLeft, anchored)
    dispose()
  })

  test("routes wheel gestures from a larger host into the scroll pane", async () => {
    let api!: OverviewZoom
    const { container, dispose } = mount(() => <Harness separateWheel onReady={(value) => (api = value)} />)
    const scroller = container.querySelector<HTMLElement>(".scroller")!
    const wheelHost = container.querySelector<HTMLElement>(".wheel")!
    setBox(scroller, 400, 20)

    const direct = wheelEvent({ deltaY: -200, clientX: 250 })
    scroller.dispatchEvent(direct)
    assert.equal(direct.defaultPrevented, false)
    assert.equal(api.zoom(), ZOOM_FIT)

    const viaHost = wheelEvent({ deltaY: -200, clientX: 250 })
    wheelHost.dispatchEvent(viaHost)
    await nextFrame()
    assert.equal(viaHost.defaultPrevented, true)
    assert.ok(api.zoom() > 1)
    assert.ok(scroller.scrollLeft > 0)
    dispose()
  })

  test("tracks pane resizes and works without ResizeObserver", () => {
    const saved = globalThis.ResizeObserver
    const callbacks: ResizeObserverCallback[] = []
    let disconnected = 0
    class CapturingObserver {
      readonly callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
        callbacks.push(callback)
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {
        disconnected += 1
      }
    }
    globalThis.ResizeObserver = CapturingObserver as unknown as typeof ResizeObserver
    try {
      let api!: OverviewZoom
      const { container, dispose } = mount(() => <Harness onReady={(value) => (api = value)} />)
      const scroller = container.querySelector<HTMLElement>(".scroller")!
      setBox(scroller, 500)
      assert.equal(api.contentWidth(), 0)
      assert.equal(callbacks.length, 1)
      callbacks[0]([], {} as ResizeObserver)
      assert.equal(api.contentWidth(), 500)
      dispose()
      assert.equal(disconnected, 1)
    } finally {
      globalThis.ResizeObserver = saved
    }

    delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver
    try {
      let api!: OverviewZoom
      const { dispose } = mount(() => <Harness onReady={(value) => (api = value)} />)
      assert.equal(api.contentWidth(), 0)
      dispose()
    } finally {
      globalThis.ResizeObserver = saved
    }
  })

  test("resets before attach, zooms without a measured viewport and cleans up", async () => {
    let api!: OverviewZoom
    const early = mount(() => <Harness resetEarly onReady={(value) => (api = value)} />)
    assert.equal(api.zoom(), ZOOM_FIT)
    const earlyScroller = early.container.querySelector<HTMLElement>(".scroller")!
    earlyScroller.dispatchEvent(wheelEvent({ deltaY: -200, clientX: 10 }))
    await nextFrame()
    assert.ok(api.zoom() > 1)
    assert.equal(earlyScroller.scrollLeft, 0)
    const afterReset = early.container.querySelector<HTMLButtonElement>(".reset")!
    afterReset.click()
    assert.equal(api.zoom(), ZOOM_FIT)
    early.dispose()

    let second!: OverviewZoom
    const now = mount(() => <Harness resetEarly onReady={(value) => (second = value)} />)
    const scroller = now.container.querySelector<HTMLElement>(".scroller")!
    now.container.querySelector<HTMLButtonElement>(".reset")!.addEventListener("click", () => second.reset())
    setBox(scroller, 400)
    scroller.dispatchEvent(wheelEvent({ deltaY: -100, clientX: 10 }))
    await nextFrame()
    assert.ok(second.zoom() > 1)
    now.dispose()

    let third!: OverviewZoom
    const pending = mount(() => <Harness onReady={(value) => (third = value)} />)
    const pendingScroller = pending.container.querySelector<HTMLElement>(".scroller")!
    setBox(pendingScroller, 400)
    pendingScroller.dispatchEvent(wheelEvent({ deltaY: -200, clientX: 10 }))
    pending.container.querySelector<HTMLButtonElement>(".reset")!.click()
    await nextFrame()
    assert.equal(third.zoom(), ZOOM_FIT)
    pending.dispose()
  })
})
