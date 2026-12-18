import assert from "node:assert/strict"
import { describe, test } from "vitest"
import type { SessionMessageInfo } from "@opencode/client"
import { assistantAt, at, tool } from "../shared/fixtures.ts"
import { makePlugin, makePluginContext, makeStorage } from "./helpers.ts"

const dir = "/tmp/context-insights-test"
const model = { id: "m", modelID: "m", providerID: "p", name: "Model M", limit: { context: 1000, output: 100 } }
const tokens = { input: 100, output: 10, reasoning: 0, cache: { read: 5, write: 2 } }

function session(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    projectID: "project",
    title: id,
    agent: "build",
    model: { providerID: "p", id: "m" },
    cost: 0.01,
    tokens,
    time: { created: at(0), updated: at(5) },
    ...extra,
  }
}

function messages(): SessionMessageInfo[] {
  return [
    { id: "u1", type: "user", text: "hello", time: { created: at(0) } },
    {
      ...assistantAt(100, 10, 1),
      id: "a1",
      content: [{ type: "text", text: "first reply" }],
    },
    {
      ...assistantAt(200, 20, 2),
      id: "a2",
      content: [
        { type: "text", text: "running a command" },
        tool(
          "c1",
          "shell",
          {
            status: "completed",
            input: { command: "echo hi" },
            metadata: { status: "completed", exit: 0 },
            content: [{ type: "text", text: "hi" }],
          },
          at(2),
          at(2) + 1500,
        ),
      ],
    },
  ] as unknown as SessionMessageInfo[]
}

async function setup() {
  const storage = makeStorage()
  const context = makePluginContext(storage)
  await makePlugin().setup(context.ctx as never)
  context.sessions.set("ses_root", session("ses_root"))
  context.sessions.set("ses_child", session("ses_child", { parentID: "ses_root", title: "Child" }))
  context.contexts.set("ses_root", messages())
  context.contexts.set("ses_child", [])
  context.active.add("ses_root")
  context.models.push(model)
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error("offline")
  }) as typeof fetch
  const handlers = context.handlers()
  return { handlers, restore: () => (globalThis.fetch = realFetch) }
}

describe("host analyzer RPC", () => {
  test("serves a session report, browser slices and row details", async () => {
    const { handlers, restore } = await setup()
    try {
      const report = (await handlers.report({ sessionID: "ses_root", directory: dir, version: 1 })) as any
      assert.equal(report.steps.length, 2)
      assert.equal(report.turnCount, 1)
      assert.equal(report.modelName, "Model M")
      assert.equal(report.limit, 1000)
      assert.equal(report.statuses.ses_root, "running")
      assert.equal(report.children.length, 1)
      assert.equal(report.allCommands.length, 1)
      assert.equal(report.allCommands[0].output, "")
      assert.ok(report.fleetHues.ses_root)
      assert.ok(report.fleetHues.ses_child)

      const live = (await handlers.browser({
        sessionID: "ses_root",
        directory: dir,
        version: 1,
        live: true,
        stepID: null,
        at: null,
        deltaBaseStepID: null,
      })) as any
      assert.ok(live.groups.length > 0)
      const resultGroup = live.groups.find((group: any) => group.key === "toolResults")
      assert.ok(resultGroup.rows.length > 0)
      const rowID = resultGroup.rows[0].id

      const detail = (await handlers.browserRow({
        sessionID: "ses_root",
        directory: dir,
        version: 1,
        live: true,
        stepID: null,
        at: null,
        rowID,
      })) as any
      assert.equal(detail.row.output, "hi")

      const scoped = (await handlers.browser({
        sessionID: "ses_root",
        directory: dir,
        version: 1,
        live: false,
        stepID: "a2",
        at: at(2),
        deltaBaseStepID: "a1",
      })) as any
      assert.ok(Array.isArray(scoped.groups))
      assert.ok(Array.isArray(scoped.deltaGroups))

      const brief = (await handlers.brief({ sessionID: "ses_root", directory: dir, version: 1, stepID: "a2" })) as any
      assert.ok(brief.response.length > 0)
      assert.deepEqual(await handlers.brief({ sessionID: "ses_root", directory: dir, version: 1, stepID: "" }), {
        inputs: [],
        response: [],
      })

      const command = (await handlers.commandDetail({
        sessionID: "ses_root",
        directory: dir,
        version: 1,
        rowID: report.allCommands[0].id,
      })) as any
      assert.equal(command.row.output, "hi")
      assert.equal(((await handlers.commandDetail({ sessionID: "ses_root", directory: dir, version: 1, rowID: "missing" })) as any).row, null)
    } finally {
      restore()
    }
  })

  test("serves the fleet forest, inspector detail and missing rows", async () => {
    const { handlers, restore } = await setup()
    try {
      const fleet = (await handlers.fleet({
        sessionID: "ses_root",
        directory: dir,
        version: 1,
        pinned: "ses_child",
        hover: null,
        now: at(6),
        stageWidth: 420,
      })) as any
      assert.equal(fleet.nodes.length, 2)
      assert.equal(fleet.edges.length, 1)
      assert.equal(fleet.rootID, "ses_root")
      assert.equal(fleet.timeline.rows.length, 2)
      assert.equal(fleet.inspected.id, "ses_child")
      assert.ok(fleet.inspectedDetail)
      assert.ok(fleet.limits.ses_root === 1000)

      const missing = (await handlers.browserRow({
        sessionID: "ses_root",
        directory: dir,
        version: 1,
        live: true,
        stepID: null,
        at: null,
        rowID: "missing",
      })) as any
      assert.equal(missing.row, null)
    } finally {
      restore()
    }
  })
})
