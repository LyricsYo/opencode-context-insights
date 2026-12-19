import assert from "node:assert/strict"
import { describe, test } from "vitest"
import { STEP_TICK_EVERY, moveTurnFocusIndex, overviewTicksOf, stepTickOf, turnTabStopOf, visibleTurnLabels } from "../../src/gui/trendTicks.ts"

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
  })

  test("picks one turn tab stop and moves focus with arrows, Home and End", () => {
    const groups = [{ turn: 1 }, { turn: 3 }]
    assert.equal(turnTabStopOf(groups, 3), 1)
    assert.equal(turnTabStopOf(groups, 1), 0)
    assert.equal(turnTabStopOf(groups, undefined), 0)
    assert.equal(turnTabStopOf(groups, 9), 0)
    assert.equal(moveTurnFocusIndex("ArrowRight", 0, 2), 1)
    assert.equal(moveTurnFocusIndex("ArrowLeft", 1, 2), 0)
    assert.equal(moveTurnFocusIndex("ArrowLeft", 0, 2), 0)
    assert.equal(moveTurnFocusIndex("End", 0, 2), 1)
    assert.equal(moveTurnFocusIndex("Home", 1, 2), 0)
    assert.equal(moveTurnFocusIndex("a", 0, 2), undefined)
    assert.equal(moveTurnFocusIndex("ArrowRight", 0, 0), 0)
  })
})
