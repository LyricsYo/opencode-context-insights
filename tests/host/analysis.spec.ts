import assert from "node:assert/strict"
import { describe, test } from "vitest"
import { createAnalysisStore, type AnalysisDeps } from "../../src/host/analysis.ts"
import { buildPriceBook, type PriceBook } from "../../src/shared/cost.ts"
import type { HeaderDetail, HeaderSummary } from "../../src/shared/header.ts"
import { at, headerSummary } from "../shared/fixtures.ts"

const summary = headerSummary(at(1), 10, 5)
const detail: HeaderDetail = {
  summary,
  system: [{ key: "core", text: "system prompt" }],
  tools: [
    {
      name: "read",
      description: "read a file",
      schema: '{"type":"object","properties":{"path":{"type":"string"}}}',
      source: "core",
    },
  ],
}

const book: PriceBook = buildPriceBook({
  p: { models: { m: { cost: { input: 1, output: 2 } } } },
})!

function makeDeps(overrides: Partial<AnalysisDeps> = {}) {
  let versions: HeaderSummary[] = [summary]
  let header: HeaderDetail | null = detail
  let currentBook: PriceBook | undefined = book
  let version = 1
  const calls = { headerAt: [] as number[] }
  const deps: AnalysisDeps = {
    headers: {
      versionsOf: async (id) => (id === "ses_empty" ? [] : versions),
      headerOf: async (_id, timestamp) => {
        calls.headerAt.push(timestamp)
        return header
      },
    },
    priceBook: () => currentBook,
    priceVersion: () => version,
    ...overrides,
  }
  return {
    deps,
    calls,
    setVersions: (next: HeaderSummary[]) => {
      versions = next
    },
    setHeader: (next: HeaderDetail | null) => {
      header = next
    },
    setBook: (next: PriceBook | undefined) => {
      currentBook = next
    },
    bumpPriceVersion: () => {
      version += 1
    },
  }
}

const userMessage = (id: string, text: string, minute = 0, files?: unknown[]) =>
  ({
    id,
    type: "user",
    text,
    ...(files === undefined ? {} : { files }),
    time: { created: at(minute) },
  }) as never

const assistantMessage = (
  id: string,
  content: unknown[],
  extra: Record<string, unknown> = {},
) =>
  ({
    id,
    type: "assistant",
    agent: "build",
    model: { id: "m", providerID: "p" },
    time: { created: at(1), completed: at(1) + 1000 },
    content,
    tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
    cost: 0.01,
    ...extra,
  }) as never

function transcript() {
  return [
    userMessage("u1", "explain needle", 0, [
      { type: "file", name: "a.txt", mime: "text/plain", data: "QUJD" },
    ]),
    assistantMessage(
      "a1",
      [
        { type: "text", text: "answer with needle" },
        {
          type: "tool",
          id: "t1",
          name: "read",
          time: { created: at(1) + 10, ran: at(1) + 10, completed: at(1) + 20 },
          state: {
            status: "completed",
            input: { path: "src/a.ts", limit: 2 },
            content: [{ type: "text", text: "ok" }],
          },
        },
        {
          type: "tool",
          id: "t2",
          name: "write",
          time: { created: at(1) + 30, ran: at(1) + 30, completed: at(1) + 40 },
          state: {
            status: "completed",
            input: { path: "src/b.ts", content: "one\ntwo" },
            content: [],
          },
        },
        {
          type: "tool",
          id: "t3",
          name: "grep",
          time: { created: at(1) + 50, ran: at(1) + 50, completed: at(1) + 60 },
          state: {
            status: "completed",
            input: { pattern: "needle", path: "src" },
            content: [{ type: "text", text: "matches" }],
            metadata: { matches: 2 },
          },
        },
        {
          type: "tool",
          id: "s1",
          name: "shell",
          time: { created: at(1) + 70, ran: at(1) + 70, completed: at(1) + 80 },
          state: {
            status: "completed",
            input: { command: "echo needle", description: "echo it" },
            content: [{ type: "text", text: "needle output" }],
            metadata: { exit: 0 },
          },
        },
        {
          type: "tool",
          id: "sk1",
          name: "skill",
          time: { created: at(1) + 90 },
          state: {
            status: "completed",
            input: { id: "demo" },
            content: [{ type: "text", text: "skill body" }],
            metadata: { name: "demo" },
          },
        },
      ],
    ),
    // A streaming tail with tokens but no completion must not become latestDone.
    assistantMessage(
      "a2",
      [{ type: "text", text: "tail" }],
      { time: { created: at(3), streamed: at(3) + 500 } },
    ),
    // An assistant without usage is skipped by latestDone.
    {
      id: "a3",
      type: "assistant",
      agent: "build",
      time: { created: at(4) },
      content: [],
    },
  ]
}

describe("analysis store ingest", () => {
  test("merges pages, replaces changed messages and tracks revisions", () => {
    const store = createAnalysisStore(makeDeps().deps)
    assert.deepEqual(store.ingest({ sessionID: "ses_a", mode: "reset", messages: [] }), { count: 0, revision: 1 })
    assert.deepEqual(
      store.ingest({
        sessionID: "ses_a",
        workspace: "D:/work",
        mode: "append",
        messages: [userMessage("u1", "hi"), null, {}, { id: 4 }, userMessage("u2", "more")],
      }),
      { count: 2, revision: 2 },
    )
    // Same messages are a no-op revision-wise.
    assert.deepEqual(
      store.ingest({ sessionID: "ses_a", mode: "upsert", messages: [userMessage("u1", "hi")] }),
      { count: 2, revision: 2 },
    )
    // A changed message replaces in place.
    assert.deepEqual(
      store.ingest({ sessionID: "ses_a", mode: "upsert", messages: [userMessage("u1", "changed")] }),
      { count: 2, revision: 3 },
    )
    // A new id appends.
    assert.deepEqual(
      store.ingest({ sessionID: "ses_a", mode: "upsert", messages: [userMessage("u3", "new")] }),
      { count: 3, revision: 4 },
    )
    // Malformed messages value falls back to an empty list without bumping.
    assert.deepEqual(
      store.ingest({ sessionID: "ses_a", mode: "upsert", messages: null as never }),
      { count: 3, revision: 4 },
    )
    // Reset clears the transcript and bumps even for empty input.
    assert.deepEqual(
      store.ingest({ sessionID: "ses_a", mode: "reset", messages: [userMessage("u1", "fresh")] }),
      { count: 1, revision: 5 },
    )
  })

  test("bounds the stored session count", () => {
    const store = createAnalysisStore(makeDeps().deps)
    for (let index = 0; index < 257; index++) {
      store.ingest({ sessionID: `ses_${index}`, mode: "reset", messages: [] })
    }
    assert.equal(store.ingest({ sessionID: "ses_256", mode: "upsert", messages: [] }).count, 0)
  })
})

describe("analysis stats", () => {
  test("computes the session payload, tool scan and command outputs", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    const messages = transcript()
    store.ingest({ sessionID: "ses_a", workspace: "D:/work", mode: "reset", messages })
    const payload = await store.analyze({ sessionID: "ses_a" })
    assert.equal(payload.revision, 1)
    assert.equal(payload.messageCount, messages.length)
    assert.deepEqual(payload.messageIds, ["u1", "a1", "a2", "a3"])
    assert.equal(payload.latestDoneId, "a1")
    assert.equal(payload.turnCount, 1)
    assert.equal(payload.lastAgent, "build")
    assert.equal(payload.modelReplies, 2)
    assert.equal(payload.commandCount, 1)
    assert.deepEqual(payload.fileCounts, { read: 1, write: 1, search: 1 })
    assert.equal(payload.tokenView?.prompt, 100)
    assert.ok(payload.tokenView?.headerMissing === false)
    assert.ok(payload.topTools.length > 0)
    assert.equal(payload.priceVersion, 1)
    assert.ok(payload.steps.length > 0)
    assert.ok(payload.events.some((event) => event.kind === "skill"))
    // The cached payload is returned until something invalidating changes.
    assert.equal(await store.analyze({ sessionID: "ses_a", workspace: "D:/work" }), payload)
    fake.bumpPriceVersion()
    const next = await store.analyze({ sessionID: "ses_a" })
    assert.notEqual(next, payload)
    assert.equal(next.priceVersion, 2)

    const scan = await store.toolScan({ sessionID: "ses_a", workspace: "D:/work" })
    assert.equal(scan.revision, 1)
    assert.equal(scan.commands.length, 1)
    assert.equal(scan.commands[0].output, "")
    assert.equal(scan.commands[0].outChars, "needle output".length)
    assert.equal(scan.files.length, 3)
    const scanAgain = await store.toolScan({ sessionID: "ses_a" })
    assert.equal(scanAgain.revision, 1)

    assert.deepEqual(await store.commandOutput({ sessionID: "ses_a", id: "s1" }), { output: "needle output" })
    assert.deepEqual(await store.commandOutput({ sessionID: "ses_a", id: "missing" }), { output: "" })
  })

  test("prices descendant sessions and keys the cache by their summaries", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    store.ingest({
      sessionID: "ses_root",
      workspace: "D:/work",
      mode: "reset",
      messages: [userMessage("u1", "hi"), assistantMessage("a1", [{ type: "text", text: "ok" }])],
    })
    const base = await store.analyze({ sessionID: "ses_root" })
    assert.equal("childCosts" in base, false)
    const tokens = { input: 1_000_000, output: 0, cache: { read: 0, write: 0 } }
    const model = { providerID: "p", id: "m" }
    const children = [
      { id: "ses_child1", cost: 0.5, tokens, model },
      { id: "ses_child2", cost: 0, tokens, model },
      { id: "ses_child3", cost: 0, tokens, model: { providerID: "missing", id: "none" } },
      null,
    ]
    const withChildren = await store.analyze({ sessionID: "ses_root", children })
    assert.notEqual(withChildren, base)
    assert.deepEqual(withChildren.childCosts, {
      ses_child1: { cost: 0.5, estimated: false },
      ses_child2: { cost: 1, estimated: true },
      ses_child3: { cost: 0, estimated: false },
    })
    assert.equal(await store.analyze({ sessionID: "ses_root", children }), withChildren)
    const next = await store.analyze({
      sessionID: "ses_root",
      children: [{ id: "ses_child2", cost: 2, tokens, model }],
    })
    assert.notEqual(next, withChildren)
    assert.deepEqual(next.childCosts, { ses_child2: { cost: 2, estimated: false } })
    const cleared = await store.analyze({ sessionID: "ses_root" })
    assert.equal("childCosts" in cleared, false)
  })

  test("handles empty sessions and missing headers or price books", async () => {
    const fake = makeDeps()
    fake.setBook(undefined)
    const store = createAnalysisStore(fake.deps)
    store.ingest({ sessionID: "ses_empty", mode: "reset", messages: [] })
    const payload = await store.analyze({ sessionID: "ses_empty", workspace: "" })
    assert.equal(payload.messageCount, 0)
    assert.equal(payload.commandCount, 0)
    assert.equal(payload.latestDoneId, undefined)
    assert.equal(payload.lastAgent, undefined)
    assert.equal(payload.tokenView, undefined)
    assert.equal(payload.costStats.total, 0)

    // A recorded header that is unavailable marks the composition missing.
    fake.setHeader(null)
    const messages = [userMessage("u1", "hi"), assistantMessage("a1", [{ type: "text", text: "yo" }])]
    store.ingest({ sessionID: "ses_noheader", mode: "reset", messages })
    const missing = await store.analyze({ sessionID: "ses_noheader" })
    assert.equal(missing.tokenView?.headerMissing, true)
    assert.equal(missing.latestDoneId, "a1")

    // A user-only transcript has no agent or completed step.
    store.ingest({ sessionID: "ses_user", mode: "reset", messages: [userMessage("u2", "hello")] })
    const userOnly = await store.analyze({ sessionID: "ses_user" })
    assert.equal(userOnly.latestDoneId, undefined)
    assert.equal(userOnly.lastAgent, undefined)
  })
})

describe("analysis browser and briefs", () => {
  test("serves light rows, search matches and row details", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    store.ingest({ sessionID: "ses_a", workspace: "D:/work", mode: "reset", messages: transcript() })

    const base = { sessionID: "ses_a", includeStep: true, headerState: "ready" as const, headerAt: at(1) }
    const live = await store.browser(base)
    assert.ok(live.groups.length > 0)
    assert.equal("match" in live, false)
    const rows = live.groups.flatMap((group) => group.rows)
    assert.ok(rows.length > 0)
    assert.equal(rows.some((row) => "text" in row || "input" in row || "output" in row || "schema" in row || "files" in row), false)
    // Cache hit returns the same shape.
    assert.deepEqual(await store.browser(base), live)

    // Flat search matches across groups without file names.
    const flat = await store.browser({ ...base, query: " NEEDLE ", flat: true })
    assert.ok((flat.match?.length ?? 0) > 0)

    // Grouped search only matches the open category, including attachment names.
    const byUser = await store.browser({ ...base, query: "a.txt", openCategory: "user" })
    assert.deepEqual(byUser.match, ["u1"])
    const byTools = await store.browser({ ...base, query: "src/a.ts", openCategory: "toolCalls" })
    assert.ok((byTools.match?.length ?? 0) > 0)
    const noOpen = await store.browser({ ...base, query: "needle", openCategory: "missing" })
    assert.deepEqual(noOpen.match, [])
    // Every field variant is exercised by the system, schema, user and tool rows.
    const everything = await store.browser({ ...base, query: "a", openCategory: "toolResults" })
    assert.ok((everything.match?.length ?? 0) > 0)

    // Pending, missing and ready-without-at header states build separate cache entries.
    await store.browser({ sessionID: "ses_a", includeStep: false, headerState: "pending" })
    await store.browser({ sessionID: "ses_a", includeStep: false, headerState: "missing" })
    await store.browser({ sessionID: "ses_a", includeStep: false, headerState: "ready" })
    await store.browser({ sessionID: "ses_a", stepID: "a1", includeStep: false, headerState: "ready", headerAt: at(1) })
    await store.browser({ sessionID: "ses_a", stepID: "a2", includeStep: false, headerState: "ready", headerAt: at(1) })

    const detail = await store.browserDetail({
      ...base,
      ids: ["sys:0", "tool:read", "u1", "t1:call", "t1:result", "t1:call", "missing"],
    })
    assert.equal(detail.details["sys:0"].text, "system prompt")
    assert.equal(detail.details["tool:read"].description, "read a file")
    assert.ok(detail.details["tool:read"].schema?.includes("path"))
    assert.equal(detail.details.u1.text, "explain needle")
    assert.ok(Array.isArray(detail.details.u1.files))
    assert.equal(detail.details.u1.files?.[0].data, "QUJD")
    assert.ok(detail.details["t1:call"].input?.includes("src/a.ts"))
    assert.equal(detail.details["t1:result"].output, "ok")
    assert.deepEqual(detail.details.missing, {})
  })

  test("excludes question tools from top tools regardless of namespace", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    store.ingest({
      sessionID: "ses_q",
      workspace: "D:/work",
      mode: "reset",
      messages: [
        userMessage("u1", "ask me", 0),
        assistantMessage(
          "a1",
          [
            {
              type: "tool",
              id: "q1",
              name: "mcp.question",
              time: { created: at(1) + 10, ran: at(1) + 10, completed: at(1) + 20 },
              state: { status: "completed", input: { question: "?" }, content: [] },
            },
          ],
          { time: { created: at(1), completed: at(1) + 1000 } },
        ),
      ],
    })
    const payload = await store.analyze({ sessionID: "ses_q" })
    assert.equal(payload.topTools.some((tool) => tool.name === "mcp.question"), false)
  })

  test("dedupes overlapping analysis requests and restarts when the cache key changes", async () => {
    const fake = makeDeps()
    const originalHeaderOf = fake.deps.headers.headerOf
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let hold = true
    let headerCalls = 0
    const store = createAnalysisStore({
      ...fake.deps,
      headers: {
        versionsOf: fake.deps.headers.versionsOf,
        headerOf: async (id, timestamp) => {
          headerCalls += 1
          if (hold) {
            hold = false
            await gate
          }
          return originalHeaderOf(id, timestamp)
        },
      },
    })
    store.ingest({ sessionID: "ses_a", mode: "reset", messages: transcript() })
    const first = store.analyze({ sessionID: "ses_a" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const same = store.toolScan({ sessionID: "ses_a" })
    fake.bumpPriceVersion()
    const next = store.analyze({ sessionID: "ses_a" })
    release()
    const [one, two, three] = await Promise.all([first, same, next])
    assert.equal(one.revision, 1)
    assert.equal(one.priceVersion, 1)
    assert.ok(one.steps.length > 0)
    assert.equal(two.revision, 1)
    assert.equal(two.commands.length, 1)
    assert.equal(three.priceVersion, 2)
    assert.equal(headerCalls, 2)
  })

  test("caches briefs and evicts beyond the brief cap", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    store.ingest({ sessionID: "ses_a", mode: "reset", messages: transcript() })
    const first = await store.brief({ sessionID: "ses_a", stepID: "a1" })
    assert.ok(first.brief.response.length > 0)
    assert.deepEqual(await store.brief({ sessionID: "ses_a", stepID: "a1" }), first)
    for (let index = 0; index < 65; index++) {
      await store.brief({ sessionID: "ses_a", stepID: `step_${index}` })
    }
    assert.deepEqual((await store.brief({ sessionID: "ses_a", stepID: "step_64" })).brief.inputs, [])
  })
})

describe("analysis fleet", () => {
  const sessions = [
    {
      id: "ses_root",
      title: "root",
      agent: "build",
      model: { id: "m", providerID: "p" },
      cost: 0.1,
      tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at(0), updated: at(10) },
      location: { directory: "D:/work" },
    },
    {
      id: "ses_child",
      parentID: "ses_root",
      title: "scan repo",
      agent: "explore",
      model: { id: "m", providerID: "p" },
      cost: 0.2,
      tokens: { input: 20, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at(1), updated: at(10), idle: at(10) },
      location: { directory: "D:/work" },
      outcome: "succeeded",
    },
    {
      id: "ses_grand",
      parentID: "ses_child",
      title: "grandchild",
      agent: "explore",
      model: { id: "m", providerID: "p" },
      cost: 0.05,
      tokens: { input: 5, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at(2), updated: at(10) },
      location: { directory: "D:/work" },
    },
    {
      id: "ses_sibling",
      parentID: "ses_root",
      title: "sibling",
      agent: "explore",
      model: { id: "m", providerID: "p" },
      cost: 0.01,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: at(1), updated: at(10) },
      location: { directory: "D:/work" },
    },
  ]

  function delegationCall(id: string, minute: number, content: string, description: string) {
    return assistantMessage(
      id,
      [
        {
          type: "tool",
          id,
          name: "subagent",
          time: { created: at(minute), ran: at(minute) },
          state: {
            status: "completed",
            input: { description, prompt: `prompt ${description}`, agent: "explore" },
            content: [{ type: "text", text: content }],
          },
        },
      ],
      { time: { created: at(minute), completed: at(minute) + 1000 } },
    )
  }

  test("builds heads, delegations and the shared timeline", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    store.ingest({
      sessionID: "ses_root",
      mode: "reset",
      messages: [
        userMessage("u1", "root prompt", 0),
        delegationCall("d1", 2, "spawned ses_child", "first"),
        delegationCall("d2", 1, "spawned ses_child again", "second"),
        delegationCall("d3", 100, "no child", "unmatched"),
      ],
    })
    store.ingest({
      sessionID: "ses_child",
      mode: "reset",
      messages: [
        userMessage("u2", "child prompt", 1),
        assistantMessage("c1", [{ type: "text", text: "child reply" }], {
          time: { created: at(1), completed: at(2) },
        }),
      ],
    })
    // ses_grand has no stored transcript at all, exercising the missing-session paths.

    const result = await store.fleet({
      currentID: "ses_root",
      now: at(10),
      sessions,
      running: ["ses_root"],
    })
    assert.equal(result.forest.nodes.length, 4)
    assert.equal(result.heads.ses_root.steps, 3)
    assert.equal(result.heads.ses_child.prompt?.text, "child prompt")
    assert.equal(result.heads.ses_grand.prompt, undefined)
    assert.equal(result.delegations.ses_root.length, 3)
    assert.equal(result.delegations.ses_root[0].childID, "ses_child")
    assert.equal(result.delegations.ses_root[2].childID, undefined)
    assert.ok(result.timeline.rows.length === 4)
    const second = await store.fleet({ currentID: "ses_root", now: at(11), sessions, running: [] })
    assert.equal(second.forest.nodes.length, 4)

    // Unknown current session yields an empty fleet.
    const solo = await store.fleet({ currentID: "ses_unknown", now: at(10), sessions, running: [] })
    assert.equal(solo.forest.nodes.length, 0)
    assert.equal(solo.timeline.rows.length, 0)
  })

  test("serves session detail and reuses it until revisions change", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    store.ingest({
      sessionID: "ses_root",
      mode: "reset",
      messages: [userMessage("u1", "root prompt", 0)],
    })
    const first = await store.fleetDetail({ sessionID: "ses_root" })
    assert.equal(first.detail.prompt?.text, "root prompt")
    assert.ok(first.detail.rows.length > 0)
    assert.deepEqual(await store.fleetDetail({ sessionID: "ses_root" }), first)
    fake.bumpPriceVersion()
    const next = await store.fleetDetail({ sessionID: "ses_root" })
    assert.deepEqual(next, first)
    assert.notEqual(next, first)
  })
})
