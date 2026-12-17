import assert from "node:assert/strict"
import { describe, test } from "vitest"
import { STEP_TICK_EVERY, moveTurnFocus, overviewTicksOf, stepTickOf, turnTabStopOf, visibleTurnLabels } from "../../src/client/trendTicks.ts"

describe("trendTicks", () => {
  test("builds quartile overview ticks for steps and turns", () => {
    assert.deepEqual(overviewTicksOf([], "step"), [])
    assert.deepEqual(overviewTicksOf([{ turn: 1 }], "step"), [])
    assert.deepEqual(overviewTicksOf([{ turn: 1 }, { turn: 2 }], "step"), [{ x: 100, label: "2" }])
    assert.deepEqual(overviewTicksOf([{ turn: 1 }, { turn: 1 }, { turn: 2 }], "step"), [
      { x: 50, label: "2" },
      { x: 100, label: "3" },
    ])
    assert.deepEqual(overviewTicksOf([{ turn: 1 }, { turn: 1 }, { turn: 2 }], "turn"), [
      { x: 50, label: "1" },
      { x: 100, label: "2" },
    ])
  })

  test("marks every fifth step only in step granularity", () => {
    assert.equal(STEP_TICK_EVERY, 5)
    assert.equal(stepTickOf("step", 4), 5)
    assert.equal(stepTickOf("step", 0), undefined)
    assert.equal(stepTickOf("turn", 4), undefined)
  })

  test("shows turn labels only when the block fits the digits without clipping", () => {
    assert.deepEqual(visibleTurnLabels([], 400), [])
    assert.deepEqual(visibleTurnLabels([{ turn: 1, count: 2 }], 0), [false])
    assert.deepEqual(visibleTurnLabels([{ turn: 1, count: 2 }], 14), [true])
    assert.deepEqual(visibleTurnLabels([{ turn: 1, count: 2 }], 13.9), [false])

    const five = [1, 2, 3, 4, 5].map((turn) => ({ turn, count: 2 }))
    assert.deepEqual(visibleTurnLabels(five, 400), [true, true, true, true, true])

    const many = Array.from({ length: 50 }, (_, index) => ({ turn: index + 1, count: 1 }))
    assert.deepEqual(visibleTurnLabels(many, 200), Array(50).fill(false))

    const sessionCounts = [
      258, 1, 40, 11, 17, 27, 2, 11, 16, 23, 13, 12, 3, 7, 4, 3, 4, 9, 4, 2, 9, 43, 16, 5, 50, 1, 15, 14, 8,
      8, 7, 1, 77, 13, 10, 5, 9, 1, 8, 3, 2, 29, 2, 3, 4,
    ]
    const session = sessionCounts.map((count, index) => ({ turn: index + 1, count }))
    const fit = visibleTurnLabels(session, 800)
    assert.equal(fit[0], true, "turn 1 is wide enough")
    assert.equal(fit[9], true, "turn 10 is wide enough")
    assert.equal(fit[24], true, "turn 25 is wide enough")
    assert.equal(fit[27], false, "turn 28 would be clipped at fit")
    assert.equal(fit[44], false, "turn 45 is too narrow at fit")
    const zoomed = visibleTurnLabels(session, 1254)
    assert.equal(zoomed[27], true, "turn 28 appears once its block is wide enough")
    assert.equal(zoomed[44], false, "turn 45 still needs more width")
  })

  test("picks one turn tab stop and moves focus with arrows, Home and End", () => {
    const groups = [{ turn: 1 }, { turn: 3 }]
    assert.equal(turnTabStopOf(groups, 3), 1)
    assert.equal(turnTabStopOf(groups, 1), 0)
    assert.equal(turnTabStopOf(groups, undefined), 0)
    assert.equal(turnTabStopOf(groups, 9), 0)

    const strip = document.createElement("div")
    strip.className = "oc-trend-turns"
    const first = document.createElement("button")
    first.className = "oc-trend-turn"
    const second = document.createElement("button")
    second.className = "oc-trend-turn"
    strip.append(first, second)
    document.body.append(strip)
    const fire = (key: string, target: Element, index: number) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      Object.defineProperty(event, "currentTarget", { configurable: true, get: () => target })
      moveTurnFocus(event, index)
      return event.defaultPrevented
    }
    assert.equal(fire("ArrowRight", first, 0), true)
    assert.equal(document.activeElement, second)
    assert.equal(fire("ArrowLeft", second, 1), true)
    assert.equal(document.activeElement, first)
    assert.equal(fire("ArrowLeft", first, 0), true)
    assert.equal(document.activeElement, first)
    assert.equal(fire("End", first, 0), true)
    assert.equal(document.activeElement, second)
    assert.equal(fire("Home", second, 1), true)
    assert.equal(document.activeElement, first)
    assert.equal(fire("a", first, 0), false)

    const outside = document.createElement("div")
    document.body.append(outside)
    assert.equal(fire("ArrowRight", outside, 0), false)
    const empty = document.createElement("div")
    empty.className = "oc-trend-turns"
    const filler = document.createElement("span")
    empty.append(filler)
    document.body.append(empty)
    assert.equal(fire("ArrowRight", filler, 0), false)
    strip.remove()
    outside.remove()
    empty.remove()
  })
})
