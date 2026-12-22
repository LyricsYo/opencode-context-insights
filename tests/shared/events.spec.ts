import assert from "node:assert/strict"
import { describe, test } from "vitest"
import type { SessionMessageInfo } from "@opencode/client"
import { buildEvents } from "../../src/shared/events.ts"
import { buildTokenSteps, buildTools } from "../../src/shared/sessionIndex.ts"
import { buildBrowserGroups } from "../../src/shared/browser.ts"
import { assistant, at } from "./fixtures.ts"

describe("buildEvents", () => {
  test("carries turn spans, kinds and compaction deltas", () => {
    const messages = [
      { id: "u1", type: "user", text: "hello", time: { created: at(1) } },
      { id: "s1", type: "system", text: "AGENTS.md rules", description: "AGENTS.md", time: { created: at(2) } },
      assistant(100, 10, { id: "a1", content: [{ type: "text", text: "first" }] }),
      { id: "c1", type: "compaction", status: "completed", reason: "auto", summary: "summarized so far", time: { created: at(4) } },
      assistant(40, 5, { id: "a2", content: [{ type: "text", text: "second" }] }),
      {
        id: "m1",
        type: "model-switched",
        model: { id: "m2", providerID: "p" },
        previous: { id: "m1", providerID: "p" },
        time: { created: at(6) },
      },
      { id: "i1", type: "idle", outcome: "failed", error: { message: "boom" }, time: { created: at(7) } },
    ] as SessionMessageInfo[]

    const rows = buildEvents(messages)
    assert.deepEqual(
      rows.map((row) => row.kind),
      ["error", "model", "compaction", "inject"],
    )

    const inject = rows.find((row) => row.kind === "inject")!
    assert.equal(inject.name, "AGENTS.md")
    assert.equal(inject.turn, 1)
    assert.equal(inject.step, 1)
    assert.equal(inject.stepID, "a1")
    assert.ok((inject.tokens ?? 0) > 0)

    const compaction = rows.find((row) => row.kind === "compaction")!
    assert.equal(compaction.reason, "auto")
    assert.equal(compaction.status, "completed")
    assert.equal(compaction.fromTurn, 1)
    assert.equal(compaction.fromStep, 1)
    assert.equal(compaction.turn, 1)
    assert.equal(compaction.step, 2)
    assert.equal(compaction.stepID, "a2")
    assert.equal(compaction.count, 3)
    assert.equal(compaction.grossTokens, 100)
    assert.ok((compaction.tokens ?? 0) >= 0)

    const model = rows.find((row) => row.kind === "model")!
    assert.equal(model.from, "m1")
    assert.equal(model.to, "m2")
    assert.equal(model.stepID, undefined)
    assert.equal(model.turn, undefined)

    const error = rows.find((row) => row.kind === "error")!
    assert.equal(error.status, "failed")
    assert.equal(error.error, "boom")
    assert.equal(error.failed, true)
  })

  test("offsets event turns and browser rows for a trailing partial transcript", () => {
    const messages = [
      assistant(100, 10, { id: "a3", content: [] }),
      { id: "u4", type: "user", text: "four", time: { created: at(4) } },
      { id: "s4", type: "system", text: "note", time: { created: at(4) + 1 } },
      assistant(100, 10, { id: "a4", content: [{ type: "text", text: "last" }] }),
    ] as SessionMessageInfo[]
    const rows = buildEvents(messages, 3)
    const inject = rows.find((row) => row.kind === "inject")!
    assert.equal(inject.fromTurn, 3)
    assert.equal(inject.turn, 4)
    const groups = buildBrowserGroups(messages, null, undefined, true, 3)
    const user = groups.find((group) => group.key === "user")!.rows[0]
    assert.equal(user.turn, 4)
    assert.ok(groups.find((group) => group.key === "assistant")!.rows.every((row) => row.turn === 4))
  })

  test("records question and subagent tool calls as ask and spawn events", () => {
    const messages = [
      { id: "u1", type: "user", text: "go", time: { created: at(1) } },
      assistant(100, 10, {
        id: "a1",
        time: { created: at(2), completed: at(3) },
        content: [
          {
            type: "tool",
            id: "q1",
            name: "question",
            time: { created: at(2) },
            state: {
              status: "completed",
              input: { questions: [{ question: "Ship it?" }, { question: "Which branch?" }] },
              content: [],
            },
          },
          {
            type: "tool",
            id: "s1",
            name: "subagent",
            time: { created: at(3) },
            state: { status: "completed", input: { description: "Scan tests", prompt: "Look at tests" }, content: [] },
          },
          {
            type: "tool",
            id: "q2",
            name: "question",
            time: { created: at(3) },
            state: { status: "completed", input: { question: "Single?" }, content: [] },
          },
        ],
      }),
      assistant(120, 5, { id: "a2", time: { created: at(4), completed: at(5) }, content: [] }),
    ] as SessionMessageInfo[]

    const rows = buildEvents(messages)
    const ask = rows.find((row) => row.id === "q1")!
    assert.equal(ask.id, "q1")
    assert.equal(ask.name, "Ship it?")
    assert.equal(ask.detail, "Which branch?")
    assert.equal(ask.count, 2)
    assert.equal(ask.toolName, "question")
    assert.equal(ask.turn, 1)
    assert.equal(ask.step, 2)
    assert.equal(ask.stepID, "a2")
    assert.equal(ask.failed, false)

    assert.equal(rows.find((row) => row.id === "q2")?.name, "Single?")

    const spawn = rows.find((row) => row.kind === "spawn")!
    assert.equal(spawn.id, "s1")
    assert.equal(spawn.name, "Scan tests")
    assert.equal(spawn.detail, "Look at tests")
    assert.equal(spawn.toolName, "subagent")
    assert.equal(spawn.stepID, "a2")
    assert.equal(spawn.failed, false)
  })

  test("falls back through question headers and subagent fields", () => {
    const messages = [
      { id: "u1", type: "user", text: "go", time: { created: at(1) } },
      assistant(100, 10, {
        id: "a1",
        time: { created: at(2), completed: at(3) },
        content: [
          {
            type: "tool",
            id: "q1",
            name: "question",
            time: { created: at(2) },
            state: { status: "completed", input: { questions: [{ header: "Header only" }] }, content: [] },
          },
          {
            type: "tool",
            id: "q2",
            name: "question",
            time: { created: at(2) },
            state: { status: "completed", input: { questions: [{}] }, content: [] },
          },
          {
            type: "tool",
            id: "s1",
            name: "subagent",
            time: { created: at(3) },
            state: { status: "completed", input: { agent: "build" }, content: [] },
          },
          {
            type: "tool",
            id: "s2",
            name: "subagent",
            time: { created: at(3) },
            state: { status: "completed", input: { prompt: 42 }, content: [] },
          },
        ],
      }),
      assistant(120, 5, { id: "a2", time: { created: at(4), completed: at(5) }, content: [] }),
    ] as SessionMessageInfo[]

    const rows = buildEvents(messages)
    assert.equal(rows.find((row) => row.id === "q1")?.name, "Header only")
    assert.equal(rows.find((row) => row.id === "q2")?.name, "question")
    assert.equal(rows.find((row) => row.id === "s1")?.name, "build")
    assert.equal(rows.find((row) => row.id === "s1")?.detail, undefined)
    assert.equal(rows.find((row) => row.id === "s2")?.name, "subagent")
    assert.equal(rows.find((row) => row.id === "s2")?.detail, undefined)
  })

  test("turns skill tool calls into skill injections", () => {
    const messages = [
      { id: "u1", type: "user", text: "use skill", time: { created: at(1) } },
      assistant(100, 10, {
        id: "a1",
        content: [
          {
            type: "tool",
            id: "call_skill",
            name: "skill",
            time: { created: at(2) },
            state: {
              status: "completed",
              input: { id: "opencode" },
              metadata: { name: "OpenCode" },
              content: [{ type: "text", text: '<skill_content name="OpenCode">guides</skill_content>' }],
            },
          },
        ],
      }),
      assistant(120, 5, { id: "a2", content: [{ type: "text", text: "done" }] }),
    ] as SessionMessageInfo[]

    const skill = buildEvents(messages).find((event) => event.kind === "skill")!
    assert.equal(skill.name, "OpenCode")
    assert.equal(skill.turn, 1)
    assert.equal(skill.step, 2)
    assert.equal(skill.stepID, "a2")
    assert.ok((skill.tokens ?? 0) > 0)

    assert.equal(buildTools(messages).some((tool) => tool.name === "skill"), false)
    const groups = buildBrowserGroups(messages, null, "a2", false)
    const skills = groups.find((group) => group.key === "skills")!
    assert.equal(skills.rows.length, 1)
    assert.equal(skills.rows[0].name, "OpenCode")
    assert.equal(skill.id, skills.rows[0].id, "skill events share the browser row id so locate can focus them")
    assert.ok((buildTokenSteps(messages, [])[1].byCategory.skills ?? 0) > 0)
  })
})
