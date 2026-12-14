import assert from "node:assert/strict"
import { describe, test } from "vitest"
import type { MilestoneGroup, MilestoneKind } from "../../src/shared/report.ts"
import { layoutRibbonMilestones, type RibbonMarker } from "../../src/client/ribbonLayout.ts"

function group(rowID: string, kinds: MilestoneKind[], lead = kinds[0]): MilestoneGroup {
  const flags = kinds.map((kind) => ({ kind, count: 1 }))
  return { rowID, flags, lead, total: flags.length }
}

function marker(
  index: number,
  to: number,
  rowID: string,
  x: number,
  kinds: MilestoneKind[],
  lead = kinds[0],
): RibbonMarker {
  return { index, to, rowID, x, group: group(rowID, kinds, lead) }
}

describe("layoutRibbonMilestones", () => {
  test("merges close markers and keeps the step that owns the merged lead kind", () => {
    const items = layoutRibbonMilestones(
      [marker(0, 9, "s9", 9.09, ["skill"]), marker(10, 19, "s12", 12.12, ["error"])],
      600,
      100,
    )

    assert.equal(items.length, 1)
    assert.equal(items[0].index, 0)
    assert.equal(items[0].to, 19)
    assert.equal(items[0].rowID, "s12")
    assert.equal(items[0].x, 12.12)
    assert.deepEqual(items[0].group.flags.map((flag) => flag.kind), ["error", "skill"])
    assert.equal(items[0].maxIcons, 2)
  })

  test("picks the nearer step when both merged sides own the lead kind", () => {
    const items = layoutRibbonMilestones(
      [marker(0, 9, "left", 5, ["skill"]), marker(10, 19, "right", 8, ["skill"])],
      600,
      100,
    )

    assert.equal(items.length, 1)
    assert.equal(items[0].rowID, "right")
    assert.equal(items[0].x, 8)
  })

  test("picks the left step when it is nearer the merged centre", () => {
    const items = layoutRibbonMilestones(
      [marker(0, 0, "left", 5, ["skill"]), marker(1, 1, "right", 6, ["skill"])],
      600,
      100,
    )

    assert.equal(items.length, 1)
    assert.equal(items[0].rowID, "left")
    assert.equal(items[0].x, 5)
  })

  test("places a merged marker in the centre of a single-row session", () => {
    const items = layoutRibbonMilestones(
      [marker(0, 0, "left", 10, ["skill"]), marker(0, 0, "right", 12, ["skill"])],
      600,
      1,
    )

    assert.equal(items.length, 1)
    assert.equal(items[0].index, 0)
    assert.equal(items[0].rowID, "right")
  })

  test("keeps markers apart once the pixel gap fits one icon", () => {
    const markers = [
      marker(0, 0, "a", 8, ["skill"]),
      marker(1, 1, "b", 13, ["ask"]),
    ]
    const wide = layoutRibbonMilestones(markers, 600, 100)
    assert.equal(wide.length, 2)
    assert.deepEqual(wide.map((item) => item.maxIcons), [1, 1])
    assert.deepEqual(wide.map((item) => item.align), [undefined, undefined])

    const narrow = layoutRibbonMilestones(markers, 300, 100)
    assert.equal(narrow.length, 1)
    assert.deepEqual(narrow[0].group.flags.map((flag) => flag.kind).sort(), ["ask", "skill"])
  })

  test("computes icon capacity from the nearest neighbour gap", () => {
    const pair = (right: number) =>
      layoutRibbonMilestones(
        [marker(0, 0, "a", 10, ["skill", "ask"]), marker(1, 1, "b", right, ["ask", "spawn"])],
        600,
        100,
      ).map((item) => item.maxIcons)

    assert.deepEqual(pair(15), [1, 1])
    assert.deepEqual(pair(17), [2, 2])
    assert.equal(
      layoutRibbonMilestones([marker(0, 0, "a", 10, ["skill", "ask", "spawn"])], 600, 100)[0].maxIcons,
      3,
    )
  })

  test("aligns edge markers inward without moving their step", () => {
    const items = layoutRibbonMilestones(
      [
        marker(0, 9, "a", 0, ["skill", "ask", "spawn"]),
        marker(10, 19, "b", 50, ["skill", "ask", "spawn"]),
        marker(20, 29, "c", 100, ["skill", "ask", "spawn"]),
      ],
      600,
      100,
    )

    assert.deepEqual(items.map((item) => item.align), ["start", undefined, "end"])
    assert.deepEqual(items.map((item) => item.maxIcons), [1, 3, 1])
    assert.deepEqual(items.map((item) => item.x), [0, 50, 100])
  })

  test("keeps folding a chain until every packed gap fits", () => {
    const items = layoutRibbonMilestones(
      [
        marker(0, 4, "a", 10, ["skill"]),
        marker(5, 9, "b", 13, ["ask"]),
        marker(10, 14, "c", 15, ["spawn"]),
      ],
      600,
      100,
    )

    assert.equal(items.length, 1)
    assert.equal(items[0].index, 0)
    assert.equal(items[0].to, 14)
    assert.deepEqual(items[0].group.flags.map((flag) => flag.kind).sort(), ["ask", "skill", "spawn"])
  })

  test("returns no markers without a width or without input", () => {
    assert.deepEqual(layoutRibbonMilestones([], 600, 100), [])
    assert.deepEqual(layoutRibbonMilestones([marker(0, 0, "a", 50, ["skill"])], 0, 100), [])
  })
})
