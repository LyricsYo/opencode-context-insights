import assert from "node:assert/strict"
import { describe, test } from "vitest"
import { LIST_PAGE, MESSAGE_PAGE, nearScrollBottom, nextLimit } from "../../src/gui/paging.ts"

describe("paging", () => {
  test("grows one page when the list nears the bottom", () => {
    assert.equal(nextLimit(50, 200), 100)
  })

  test("stays put away from the bottom or once everything is shown", () => {
    assert.equal(nextLimit(200, 200), 200)
    assert.equal(nextLimit(190, 200), 200)
  })

  test("keeps the list page sizes", () => {
    assert.equal(LIST_PAGE, 50)
    assert.equal(MESSAGE_PAGE, 20)
  })

  test("detects a near-bottom scroll event", () => {
    assert.equal(nearScrollBottom({ fy: 0.9 }), true)
    assert.equal(nearScrollBottom({ fy: 0.5 }), false)
    assert.equal(nearScrollBottom({ y: 980, maxY: 1000 }), true)
    assert.equal(nearScrollBottom({ y: 900, maxY: 1000 }), false)
    assert.equal(nearScrollBottom({}), false)
  })
})
