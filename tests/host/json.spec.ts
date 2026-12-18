import assert from "node:assert/strict"
import { describe, test } from "vitest"
import { jsonSafe } from "../../src/host/json.ts"

describe("jsonSafe", () => {
  test("drops undefined fields and replaces non-finite numbers", () => {
    const value = {
      text: "ok",
      gone: undefined,
      list: [1, Number.NaN, { nested: Number.POSITIVE_INFINITY, keep: true }],
      link: null,
    }
    assert.deepEqual(jsonSafe(value), {
      text: "ok",
      list: [1, null, { nested: null, keep: true }],
      link: null,
    })
    assert.equal(jsonSafe("plain"), "plain")
    assert.equal(jsonSafe(7), 7)
  })
})
