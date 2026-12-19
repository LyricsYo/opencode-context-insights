import assert from "node:assert/strict"
import { describe, test } from "vitest"
import { browserDerivedOf, browserFocusIds, browserFocusMatch } from "../../src/gui/browserModel.ts"

function row(id: string, extra: Record<string, unknown> = {}): any {
  return { id, kind: "toolResult", name: id, preview: id, tokens: 1, at: 1, ...extra }
}

describe("browser focus", () => {
  test("resolves logical anchors to the real browser row", () => {
    assert.deepEqual(browserFocusIds(undefined), [])
    assert.deepEqual(browserFocusIds(""), [])
    assert.deepEqual(browserFocusIds("p1"), ["p1", "p1:result"])
    assert.deepEqual(browserFocusIds("p1:2"), ["p1:2", "p1:2:result", "p1", "p1:result"])
    assert.deepEqual(browserFocusIds("a1:result"), ["a1:result"])
    assert.deepEqual(browserFocusIds("a1:call"), ["a1:call"])

    const groups: any[] = [
      { key: "toolResults", tokens: 3, rows: [row("p1:call"), row("p1:result"), row("call:1:result")] },
      { key: "assistant", tokens: 1, rows: [row("a1:0", { kind: "reply" })] },
    ]
    assert.deepEqual(browserFocusMatch(groups, "p1")?.row.id, "p1:result")
    assert.equal(browserFocusMatch(groups, "p1")?.group, "toolResults")
    assert.equal(browserFocusMatch(groups, "p1:2")?.row.id, "p1:result")
    assert.equal(browserFocusMatch(groups, "call:1")?.row.id, "call:1:result")
    assert.equal(browserFocusMatch(groups, "a1:0")?.row.id, "a1:0")
    assert.equal(browserFocusMatch(groups, "missing"), undefined)
    assert.equal(browserFocusMatch(groups, undefined), undefined)
  })

  test("keeps the focus row through query matches, the 200-row slice and flat mode", () => {
    const rows = Array.from({ length: 204 }, (_, index) => row(`r${index}:result`, { position: 205 - index }))
    rows.push(row("p1:result", { position: 1 }))
    const response: any = { groups: [{ key: "toolResults", tokens: 205, rows }], match: ["r0:result"] }
    const base: any = { steps: [], latestDone: undefined }
    const ui: any = {
      browserFocus: "p1",
      browserOpen: "toolResults",
      browserRowQuery: "needle",
      toolSort: "name",
      browserAll: false,
      browserFlat: false,
      browserQuery: "",
      browserDelta: "off",
      browserLive: true,
      trendPreview: undefined,
    }

    const queried = browserDerivedOf(base, ui, {}, response, true)
    assert.deepEqual(queried.openRows.map((item) => item.id), ["r0:result", "p1:result"])

    ui.browserRowQuery = ""
    const sliced = browserDerivedOf(base, ui, {}, response, true)
    assert.equal(sliced.openShown.length, 200)
    assert.equal(sliced.openShown[0].id, "r0:result")
    assert.equal(sliced.openShown.at(-1)?.id, "p1:result")

    ui.browserFocus = "r5"
    const inside = browserDerivedOf(base, ui, {}, response, true)
    assert.equal(inside.openShown.length, 200)
    assert.equal(inside.openShown[5].id, "r5:result")

    ui.browserFocus = undefined
    const unfocused = browserDerivedOf(base, ui, {}, response, true)
    assert.equal(unfocused.openShown.length, 200)
    assert.equal(unfocused.openShown.at(-1)?.id, "r199:result")

    ui.browserFocus = "p1"
    ui.browserAll = true
    const all = browserDerivedOf(base, ui, {}, response, true)
    assert.equal(all.openShown.length, 205)
    assert.equal(all.openShown.at(-1)?.id, "p1:result")

    ui.browserAll = false
    ui.browserFlat = true
    ui.browserQuery = "needle"
    const flatQueried = browserDerivedOf(base, ui, {}, response, true)
    assert.deepEqual(flatQueried.flatRows.map((item) => item.row.id), ["r0:result", "p1:result"])
    assert.deepEqual(flatQueried.flatShown.map((item) => item.row.id), ["r0:result", "p1:result"])

    ui.browserQuery = ""
    const flatSliced = browserDerivedOf(base, ui, {}, response, true)
    assert.equal(flatSliced.flatShown.length, 200)
    assert.equal(flatSliced.flatShown.at(-1)?.row.id, "p1:result")

    ui.browserAll = true
    const flatAll = browserDerivedOf(base, ui, {}, response, true)
    assert.equal(flatAll.flatShown.length, 205)
    assert.equal(flatAll.flatShown.at(-1)?.row.id, "p1:result")
  })

  test("applies a lightweight local filter while the host search is pending", () => {
    const groups: any[] = [
      {
        key: "user",
        tokens: 4,
        rows: [
          row("u1", { name: "alpha", preview: "first message" }),
          row("u2", { name: "beta", preview: "second needle" }),
          row("u3", { name: "gamma", preview: "status hit", status: "error" }),
        ],
      },
      {
        key: "toolResults",
        tokens: 1,
        rows: [row("p1:result", { name: "tool", preview: "other" })],
      },
    ]
    const response: any = { groups }
    const base: any = { steps: [], latestDone: undefined }
    const ui: any = {
      browserFocus: "p1",
      browserOpen: "user",
      browserRowQuery: "needle",
      toolSort: "name",
      browserAll: false,
      browserFlat: false,
      browserQuery: "error",
      browserDelta: "off",
      browserLive: true,
      trendPreview: undefined,
    }
    const pending = browserDerivedOf(base, ui, {}, response, false)
    assert.deepEqual(pending.openRows.map((item) => item.id), ["u2"])
    ui.browserFocus = undefined
    assert.deepEqual(browserDerivedOf(base, ui, {}, response, false).openRows.map((item) => item.id), ["u2"])
    ui.browserRowQuery = "error"
    assert.deepEqual(browserDerivedOf(base, ui, {}, response, false).openRows.map((item) => item.id), ["u3"])
    // An exact response without a match list must not flash the whole group.
    assert.deepEqual(browserDerivedOf(base, ui, {}, response, true).openRows.map((item) => item.id), ["u3"])
    ui.browserFlat = true
    assert.deepEqual(browserDerivedOf(base, ui, {}, response, false).flatRows.map((item) => item.row.id), ["u3"])
    ui.browserQuery = "nomatch"
    assert.deepEqual(browserDerivedOf(base, ui, {}, response, false).flatRows, [])
  })
})
