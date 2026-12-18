import assert from "node:assert/strict"
import { describe, test } from "vitest"
import { buildMilestones, mergeMilestoneGroups, type MilestoneGroup, type MilestoneRow } from "../../src/shared/milestones.ts"
import type { EventRow } from "../../src/shared/events.ts"
import { at } from "./fixtures.ts"

const row = (patch: Partial<MilestoneRow> = {}): MilestoneRow => ({
  id: "a1",
  at: at(10),
  turn: 1,
  step: 1,
  total: 100,
  duration: 1000,
  afterCompaction: false,
  ...patch,
})

const event = (patch: Partial<EventRow> = {}): EventRow => ({
  id: "e1",
  at: at(1),
  kind: "skill",
  failed: false,
  ...patch,
})

describe("buildMilestones", () => {
  test("groups events on the request that first carries them", () => {
    const rows = [row({ id: "a1", total: 300 }), row({ id: "a2", turn: 2, total: 200 })]
    const groups = buildMilestones(
      rows,
      [
        event({ id: "s1", kind: "skill", stepID: "a2", name: "OpenCode" }),
        event({ id: "s2", kind: "skill", stepID: "a2", name: "guide" }),
        event({ id: "c1", kind: "compaction", stepID: "a2" }),
        event({ id: "m1", kind: "model", stepID: "a2" }),
        event({ id: "x1", kind: "error", stepID: "a2", at: at(25) }),
      ],
      "step",
    )

    const group = groups.get("a2")!
    assert.equal(group.lead, "error")
    assert.equal(group.total, 5)
    assert.deepEqual(
      group.flags.map((flag) => [flag.kind, flag.count]),
      [
        ["error", 1],
        ["compaction", 1],
        ["model", 1],
        ["skill", 2],
      ],
    )
    assert.deepEqual(group.flags.find((flag) => flag.kind === "skill")?.events?.map((event) => event.name), [
      "OpenCode",
      "guide",
    ])
  })

  test("merges neighbouring groups for the overview without losing events", () => {
    const left = buildMilestones(
      [row({ id: "a1", duration: 0 })],
      [event({ id: "s1", kind: "skill", stepID: "a1", name: "OpenCode" })],
      "step",
    ).get("a1")!
    const right = buildMilestones(
      [row({ id: "a2", turn: 2, duration: 0 })],
      [event({ id: "c1", kind: "compaction", stepID: "a2" })],
      "step",
    ).get("a2")!
    const merged = mergeMilestoneGroups(left, right)

    assert.equal(merged.rowID, "a1")
    assert.equal(merged.lead, "compaction")
    assert.equal(merged.total, 2)
    assert.equal(merged.flags.find((flag) => flag.kind === "skill")?.events?.[0].name, "OpenCode")
  })

  test("skips injections and falls back to the row the event happened during", () => {
    const rows = [row({ id: "a1", at: at(10) }), row({ id: "a2", turn: 2, at: at(20) })]
    const groups = buildMilestones(
      rows,
      [
        event({ id: "i1", kind: "inject", at: at(15) }),
        event({ id: "m1", kind: "model", at: at(15) }),
        event({ id: "e1", kind: "error", at: at(25) }),
      ],
      "step",
    )

    assert.ok(groups.get("a1")?.flags.some((flag) => flag.kind === "model"))
    assert.ok(groups.get("a2")?.flags.some((flag) => flag.kind === "error"))
    assert.equal([...groups.values()].some((group) => group.flags.some((flag) => String(flag.kind) === "inject")), false)
  })

  test("maps by turn when the chart is grouped by turn", () => {
    const rows = [
      row({ id: "a1", turn: 1, total: 100 }),
      row({ id: "a2", turn: 2, total: 240, duration: 3000 }),
    ]
    const groups = buildMilestones(
      rows,
      [event({ kind: "ask", turn: 2, step: 1, stepID: "a1", at: at(30) })],
      "turn",
    )

    assert.equal(groups.has("a1"), false)
    assert.deepEqual(groups.get("a2")?.flags.map((flag) => flag.kind), ["ask", "longest", "growth"])
  })

  test("adds the compaction fallback and keeps peaks inside each segment", () => {
    const rows = [
      row({ id: "a1", at: at(10), total: 100, duration: 1000 }),
      row({ id: "a2", at: at(20), turn: 2, total: 240, duration: 500, afterCompaction: true }),
      row({ id: "a3", at: at(30), turn: 3, total: 300, duration: 2000 }),
    ]
    const groups = buildMilestones(rows, [], "step")

    assert.deepEqual(
      groups.get("a1")?.flags.map((flag) => [flag.kind, flag.value]),
      [["longest", 1000]],
    )
    const second = groups.get("a2")!
    assert.deepEqual(
      second.flags.map((flag) => [flag.kind, flag.value]),
      [["compaction", undefined]],
    )
    const third = groups.get("a3")!
    assert.deepEqual(
      third.flags.map((flag) => [flag.kind, flag.value]),
      [
        ["longest", 2000],
        ["growth", 60],
      ],
    )
  })

  test("reports the peak of every compaction segment, not the session peak", () => {
    const rows = [
      row({ id: "b1", at: at(10), total: 100, duration: 1000 }),
      row({ id: "b2", at: at(20), turn: 2, total: 300, duration: 9000 }),
      row({ id: "b3", at: at(30), turn: 3, total: 900, duration: 500, afterCompaction: true }),
      row({ id: "b4", at: at(40), turn: 4, total: 950, duration: 3000 }),
      row({ id: "b5", at: at(50), turn: 5, total: 990, duration: 6000 }),
    ]
    const groups = buildMilestones(rows, [], "step")

    assert.deepEqual(
      groups.get("b2")?.flags.map((flag) => [flag.kind, flag.value]),
      [
        ["longest", 9000],
        ["growth", 200],
      ],
    )
    assert.equal(groups.get("b3")?.flags.some((flag) => flag.kind === "growth") ?? false, false)
    assert.deepEqual(
      groups.get("b4")?.flags.map((flag) => [flag.kind, flag.value]),
      [["growth", 50]],
    )
    assert.deepEqual(
      groups.get("b5")?.flags.map((flag) => [flag.kind, flag.value]),
      [["longest", 6000]],
    )
  })

  test("falls back through every target lookup path", () => {
    const rows = [row({ id: "a1", at: at(10), turn: 1, step: 1 }), row({ id: "a2", at: at(20), turn: 2, step: 1 })]

    assert.ok(
      buildMilestones(rows, [event({ kind: "error", at: at(0) })], "step").has("a1"),
    )
    assert.ok(
      buildMilestones(rows, [event({ kind: "skill", at: at(0) })], "step").has("a1"),
    )
    assert.ok(
      buildMilestones(rows, [event({ kind: "skill", stepID: "missing", at: at(15) })], "step").has("a1"),
    )
    assert.ok(
      buildMilestones(rows, [event({ kind: "skill", turn: 1, step: 1, at: at(15) })], "step").has("a1"),
    )
    assert.ok(
      buildMilestones(rows, [event({ kind: "skill", turn: 2, step: 1, at: at(25) })], "turn").has("a2"),
    )
    assert.ok(
      buildMilestones(rows, [event({ kind: "skill", turn: 9, step: 9, at: at(15) })], "turn").has("a1"),
    )
  })

  test("merges events and peak values from either side", () => {
    const first = event({ id: "e1", kind: "skill", name: "first" })
    const left: MilestoneGroup = {
      rowID: "left",
      lead: "skill",
      total: 1,
      flags: [{ kind: "skill", count: 1, value: 100, events: [first] }],
    }
    const right: MilestoneGroup = {
      rowID: "right",
      lead: "skill",
      total: 2,
      flags: [{ kind: "skill", count: 2 }],
    }

    const merged = mergeMilestoneGroups(left, right)
    assert.equal(merged.flags[0].value, 100)
    assert.deepEqual(merged.flags[0].events, [first])

    const reversed = mergeMilestoneGroups(right, left)
    assert.equal(reversed.flags[0].value, 100)
    assert.deepEqual(reversed.flags[0].events, [first])
  })


  test("merges flags with and without events or values, and tolerates missing durations", () => {
    const plainLeft: MilestoneGroup = {
      rowID: "left",
      lead: "skill",
      total: 1,
      flags: [{ kind: "skill", count: 1 }],
    }
    const plainRight: MilestoneGroup = {
      rowID: "right",
      lead: "skill",
      total: 1,
      flags: [{ kind: "skill", count: 1 }],
    }
    const plain = mergeMilestoneGroups(plainLeft, plainRight)
    assert.deepEqual(plain.flags, [{ kind: "skill", count: 2 }])

    const first = event({ id: "e1", kind: "skill", name: "first" })
    const second = event({ id: "e2", kind: "skill", name: "second" })
    const left: MilestoneGroup = {
      rowID: "left",
      lead: "skill",
      total: 1,
      flags: [{ kind: "skill", count: 1, value: 10, events: [first] }],
    }
    const right: MilestoneGroup = {
      rowID: "right",
      lead: "skill",
      total: 1,
      flags: [{ kind: "skill", count: 1, value: 20, events: [second] }],
    }
    const merged = mergeMilestoneGroups(left, right)
    assert.equal(merged.flags[0].value, 20)
    assert.deepEqual(merged.flags[0].events?.map((entry) => entry.name), ["first", "second"])

    const groups = buildMilestones([row({ id: "a1", duration: undefined })], [], "step")
    assert.equal(groups.size, 0)
  })

  test("does not flag a growth that never rises and handles empty rows", () => {
    assert.equal(buildMilestones([], [], "step").size, 0)
    const groups = buildMilestones(
      [row({ id: "a1", total: 300 }), row({ id: "a2", turn: 2, total: 200 })],
      [],
      "step",
    )
    assert.equal(groups.get("a2")?.flags.some((flag) => flag.kind === "growth") ?? false, false)
  })
})
