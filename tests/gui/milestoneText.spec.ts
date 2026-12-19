import assert from "node:assert/strict"
import { describe, test } from "vitest"
import type { EventRow } from "../../src/shared/events.ts"
import type { MilestoneFlag, MilestoneGroup } from "../../src/shared/milestones.ts"
import {
  milestoneEventText,
  milestoneFlagDetailOf,
  milestoneFlagTitleOf,
  milestoneKindLabelOf,
  milestoneSummaryOf,
  milestoneTitleOf,
} from "../../src/gui/milestoneText.ts"
import { makeTranslate } from "./translate.ts"

const t = makeTranslate()

const event = (patch: Partial<EventRow>): EventRow => ({
  id: "e1",
  at: 0,
  kind: "inject",
  failed: false,
  ...patch,
})

const flag = (patch: Partial<MilestoneFlag>): MilestoneFlag => ({
  kind: "skill",
  count: 1,
  ...patch,
})

const group = (...flags: MilestoneFlag[]): MilestoneGroup => ({
  rowID: "a1",
  flags,
  lead: flags[0].kind,
  total: flags.reduce((sum, item) => sum + item.count, 0),
})

describe("milestone text", () => {
  test("labels every event kind", () => {
    assert.equal(milestoneKindLabelOf(t, "skill"), "skill")
    assert.equal(milestoneKindLabelOf(t, "longest"), "slowest step in segment")
  })

  test("describes compactions with every reason, status and reclaim combination", () => {
    const completed = event({
      kind: "compaction",
      reason: "auto",
      status: "completed",
      count: 2,
      tokens: 1500,
    })
    assert.match(milestoneEventText(t, completed), /auto/)
    assert.match(milestoneEventText(t, completed), /2 messages/)
    assert.match(milestoneEventText(t, completed), /1\.5k/)

    const manual = event({ kind: "compaction", reason: "manual", status: "failed" })
    assert.match(milestoneEventText(t, manual), /manual/)
    assert.match(milestoneEventText(t, manual), /failed/)

    const running = event({ kind: "compaction", status: "running" })
    assert.match(milestoneEventText(t, running), /running/)

    const uncounted = event({ kind: "compaction", status: "completed" })
    assert.match(milestoneEventText(t, uncounted), /0 messages/)
  })

  test("falls back through skill, model and agent fields", () => {
    assert.equal(milestoneEventText(t, event({ kind: "skill", name: "OpenCode" })), "OpenCode")
    assert.equal(milestoneEventText(t, event({ kind: "skill" })), "skill")
    assert.equal(
      milestoneEventText(t, event({ kind: "model", from: "a", to: "b" })),
      "model switched: a → b",
    )
    assert.equal(milestoneEventText(t, event({ kind: "model" })), "model switched: ? → ?")
    assert.equal(
      milestoneEventText(t, event({ kind: "agent", from: "a", to: "b" })),
      "agent switched: a → b",
    )
    assert.equal(milestoneEventText(t, event({ kind: "agent" })), "agent switched: ? → ?")
  })

  test("describes questions and subagents with and without text", () => {
    assert.equal(
      milestoneEventText(t, event({ kind: "ask", name: "Ship it?", detail: "Which branch?" })),
      "Ship it? · Which branch?",
    )
    assert.equal(milestoneEventText(t, event({ kind: "ask" })), "question")
    assert.equal(
      milestoneEventText(t, event({ kind: "spawn", name: "Explore", detail: "Find the files" })),
      "Explore · Find the files",
    )
    assert.equal(milestoneEventText(t, event({ kind: "spawn" })), "subagent")
  })

  test("describes errors and injections", () => {
    assert.equal(milestoneEventText(t, event({ kind: "error", status: "interrupted" })), "run interrupted")
    assert.equal(milestoneEventText(t, event({ kind: "error", error: "boom" })), "boom")
    assert.equal(milestoneEventText(t, event({ kind: "error" })), "run failed")
    assert.equal(milestoneEventText(t, event({ kind: "inject", name: "system" })), "system")
    assert.equal(milestoneEventText(t, event({ kind: "inject", detail: "detail" })), "detail")
    assert.equal(milestoneEventText(t, event({ kind: "inject" })), "inject")
  })

  test("formats peak details with and without a value", () => {
    assert.match(milestoneFlagDetailOf(t, flag({ kind: "longest", value: 1500 })), /1\.5s/)
    assert.match(milestoneFlagDetailOf(t, flag({ kind: "longest" })), /0/)
    assert.match(milestoneFlagDetailOf(t, flag({ kind: "growth", value: 2400 })), /\+2\.4k/)
    assert.match(milestoneFlagDetailOf(t, flag({ kind: "growth" })), /\+0/)
  })

  test("folds event text into a detail line", () => {
    assert.equal(milestoneFlagDetailOf(t, flag({ kind: "skill" })), "")
    const skipped = flag({
      kind: "skill",
      events: [event({ kind: "skill", name: "" }), event({ kind: "skill", name: "x" }), event({ kind: "skill", name: "x" })],
    })
    assert.equal(milestoneFlagDetailOf(t, skipped), "x")
    const two = flag({
      kind: "skill",
      events: [event({ kind: "skill", name: "one" }), event({ kind: "skill", name: "two" })],
    })
    assert.equal(milestoneFlagDetailOf(t, two), "one · two")
    const three = flag({
      kind: "skill",
      events: [
        event({ kind: "skill", name: "one" }),
        event({ kind: "skill", name: "two" }),
        event({ kind: "skill", name: "three" }),
      ],
    })
    assert.equal(milestoneFlagDetailOf(t, three), "one · two +1")
  })

  test("builds full flag titles for peaks, empty lists and long lists", () => {
    assert.match(
      milestoneFlagTitleOf(t, flag({ kind: "longest", count: 2, value: 1500 })),
      /slowest step in segment ×2/,
    )
    assert.equal(milestoneFlagTitleOf(t, flag({ kind: "skill" })), "skill")
    const six = flag({
      kind: "skill",
      events: Array.from({ length: 6 }, (_, index) => event({ kind: "skill", name: `s${index}` })),
    })
    assert.equal(milestoneFlagTitleOf(t, six), "skill: s0 · s1 · s2 · s3 · s4 · s5")
    const seven = flag({
      kind: "skill",
      events: Array.from({ length: 7 }, (_, index) => event({ kind: "skill", name: `s${index}` })),
    })
    assert.equal(milestoneFlagTitleOf(t, seven), "skill: s0 · s1 · s2 · s3 · s4 · s5 +1")
  })

  test("summarizes groups with counts and peak values", () => {
    assert.equal(milestoneTitleOf(t, group(flag({ kind: "skill", count: 2 }))), "skill ×2")
    assert.equal(
      milestoneSummaryOf(
        t,
        group(
          flag({ kind: "longest", value: 1500 }),
          flag({ kind: "growth", value: 2400 }),
          flag({ kind: "skill", count: 2 }),
        ),
      ),
      "slowest step in segment 1.5s · biggest jump in segment +2.4k · skill ×2",
    )
    assert.equal(
      milestoneSummaryOf(t, group(flag({ kind: "longest" }), flag({ kind: "growth" }))),
      "slowest step in segment 0ms · biggest jump in segment +0",
    )
  })
})
