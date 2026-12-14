import assert from "node:assert/strict"
import { describe, test, vi } from "vitest"
import { FlagTip, flagTipPlacementOf, type FlagTipData } from "../../../src/client/components/flagTip.tsx"
import { mount } from "../helpers/mount.tsx"

const data = (patch: Partial<FlagTipData> = {}): FlagTipData => ({
  x: 100,
  y: 100,
  below: false,
  header: "T1 S1",
  rows: [],
  ...patch,
})

const at = (time: number) => vi.setSystemTime(new Date(2026, 0, 1).getTime() + time)

describe("flag tip", () => {
  test("places the tip above or below the anchor", () => {
    const anchor = document.createElement("span")
    document.body.append(anchor)

    anchor.getBoundingClientRect = () =>
      ({ top: 0, bottom: 20, left: 100, right: 120, width: 20, height: 20 }) as DOMRect
    assert.deepEqual(flagTipPlacementOf(anchor), { x: 148, y: 20, below: true })

    anchor.getBoundingClientRect = () =>
      ({ top: 200, bottom: 220, left: 100, right: 120, width: 20, height: 20 }) as DOMRect
    assert.deepEqual(flagTipPlacementOf(anchor), { x: 148, y: 200, below: false })
    anchor.remove()
  })

  test("dismisses on resize without an anchor", () => {
    let dismissed = 0
    const view = mount(() => (
      <FlagTip data={data()} onDismiss={() => (dismissed += 1)} />
    ))

    window.dispatchEvent(new Event("resize"))
    assert.equal(dismissed, 1)
    view.dispose()
  })

  test("dismisses after the grace period only when a scroll parent scrolls", () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      at(0)
      let dismissed = 0
      const parent = document.createElement("div")
      parent.style.overflow = "auto"
      const anchor = document.createElement("span")
      parent.append(anchor)
      document.body.append(parent)

      const view = mount(() => (
        <FlagTip data={data({ anchor })} onDismiss={() => (dismissed += 1)} />
      ))

      parent.dispatchEvent(new Event("scroll"))
      assert.equal(dismissed, 0)
      at(170)
      parent.dispatchEvent(new Event("scroll"))
      assert.equal(dismissed, 1)

      view.dispose()
      parent.remove()
    } finally {
      vi.useRealTimers()
    }
  })

  test("ignores scrolls from elements outside the anchor chain", () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      at(0)
      let dismissed = 0
      const parent = document.createElement("div")
      parent.style.overflow = "auto"
      const anchor = document.createElement("span")
      parent.append(anchor)
      const outside = document.createElement("div")
      document.body.append(parent, outside)

      const view = mount(() => (
        <FlagTip data={data({ anchor })} onDismiss={() => (dismissed += 1)} />
      ))

      at(170)
      outside.dispatchEvent(new Event("scroll"))
      assert.equal(dismissed, 0)

      view.dispose()
      parent.remove()
      outside.remove()
    } finally {
      vi.useRealTimers()
    }
  })
})
