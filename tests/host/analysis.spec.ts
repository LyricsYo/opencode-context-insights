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
  test("prepends older pages before the existing suffix and deduplicates overlap", async () => {
    const store = createAnalysisStore(makeDeps().deps)
    store.ingest({ sessionID: "ses_prepend", mode: "reset", messages: [userMessage("u3", "three"), userMessage("u4", "four")] })
    assert.deepEqual(
      store.ingest({
        sessionID: "ses_prepend",
        mode: "prepend",
        messages: [userMessage("u0", "zero"), userMessage("u1", "one"), userMessage("u1", "one"), userMessage("u2", "two")],
      }),
      { count: 5, revision: 2 },
    )
    // Overlap with existing messages updates in place without moving them; empty prepend is a no-op.
    assert.deepEqual(
      store.ingest({ sessionID: "ses_prepend", mode: "prepend", messages: [userMessage("u2", "two changed"), userMessage("u4", "four")] }),
      { count: 5, revision: 3 },
    )
    assert.deepEqual(store.ingest({ sessionID: "ses_prepend", mode: "prepend", messages: [] }), { count: 5, revision: 3 })
    const payload = await store.analyze({ sessionID: "ses_prepend" })
    assert.deepEqual(payload.messageIds, ["u0", "u1", "u2", "u3", "u4"])
  })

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
    assert.equal(payload.stepCount, payload.steps.length)
    assert.equal(payload.latestStep?.id, "a1")
    assert.equal(payload.lastAgent, "build")
    assert.equal(payload.modelReplies, 2)
    assert.equal(payload.commandCount, 1)
    assert.deepEqual(payload.fileCounts, { read: 1, write: 1, search: 1 })
    assert.equal(payload.tokenView?.prompt, 100)
    assert.ok(payload.tokenView?.headerMissing === false)
    assert.ok(payload.topTools.length > 0)
    assert.equal(payload.priceVersion, 1)
    assert.ok(payload.steps.length > 0)
    assert.equal(payload.toolCallCount, payload.tools.reduce((sum, tool) => sum + tool.calls, 0))
    assert.ok(payload.toolCallCount > 0)
    const firstStep = payload.steps[0]
    const lastStep = payload.steps[payload.steps.length - 1]
    assert.equal(payload.sessionSpan, Math.max(0, lastStep.at + (lastStep.duration ?? 0) - firstStep.at))
    assert.equal(payload.timing.active, Math.max(0, payload.timing.wall - payload.timing.question - payload.timing.delegation))
    assert.equal(payload.timing.other, payload.timing.overhead + (payload.timing.split ? payload.timing.genLeftover : 0))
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

  test("hydrates from the host transcript and serves compact Overview payloads", async () => {
    let reads = 0
    const loaded = transcript()
    const fake = makeDeps({
      transcript: async () => {
        reads += 1
        return loaded
      },
    })
    const store = createAnalysisStore(fake.deps)
    const overview = await store.overview({ sessionID: "ses_db", workspace: "D:/work", children: [] })
    assert.equal(overview.available, true)
    const hydrateNoWorkspace = (target: typeof store) => target.hydrate({ sessionID: "ses_db" })
    assert.equal(overview.count, loaded.length)
    assert.equal(overview.revision, 1)
    assert.deepEqual(overview.tailIds, loaded.map((message: any) => message.id))
    const payload = overview.payload!
    assert.deepEqual(payload.steps, [])
    assert.deepEqual(payload.tokenSteps, [])
    assert.deepEqual(payload.stepTiming, [])
    assert.deepEqual(payload.events, [])
    assert.deepEqual(payload.messageIds, [])
    assert.equal(payload.timingSummary, undefined)
    const full = await store.analyze({ sessionID: "ses_db" })
    assert.equal(payload.stepCount, full.steps.length)
    assert.equal(payload.latestDoneId, "a1")
    assert.deepEqual(payload.latestStep, full.latestStep)
    assert.equal(payload.tokenView?.prompt, 100)
    assert.equal(payload.toolCallCount, full.toolCallCount)
    assert.equal(reads, 1)
    // Repeated hydrate/overview calls reuse the loaded transcript.
    assert.equal((await store.hydrate({ sessionID: "ses_db", workspace: "D:/work" })).available, true)
    assert.equal((await hydrateNoWorkspace(store)).available, true)
    assert.equal((await store.overview({ sessionID: "ses_db" })).available, true)
    assert.equal(reads, 1)

    // Without a loader, an already ingested session still works; a missing one reports unavailable.
    const ingested = createAnalysisStore(makeDeps().deps)
    ingested.ingest({ sessionID: "ses_ingested", mode: "reset", messages: loaded })
    assert.equal((await ingested.hydrate({ sessionID: "ses_ingested" })).available, true)
    assert.equal((await ingested.overview({ sessionID: "ses_ingested" })).available, true)
    assert.deepEqual(await ingested.hydrate({ sessionID: "ses_none" }), { available: false })
    assert.deepEqual(await ingested.overview({ sessionID: "ses_none" }), { available: false })

    // A failing or missing transcript falls back to whatever was already ingested, else unavailable.
    const failing = createAnalysisStore(
      makeDeps({
        transcript: async () => {
          throw new Error("locked")
        },
      }).deps,
    )
    assert.deepEqual(await failing.hydrate({ sessionID: "ses_fail" }), { available: false })
    const missing = createAnalysisStore(makeDeps({ transcript: async () => undefined }).deps)
    assert.deepEqual(await missing.overview({ sessionID: "ses_missing" }), { available: false })
    missing.ingest({ sessionID: "ses_existing", mode: "reset", messages: loaded })
    assert.equal((await missing.hydrate({ sessionID: "ses_existing" })).available, true)

    // An intentionally empty transcript is available and yields empty Overview stats.
    const empty = createAnalysisStore(makeDeps({ transcript: async () => [] }).deps)
    const emptyOverview = await empty.overview({ sessionID: "ses_zero" })
    assert.equal(emptyOverview.available, true)
    assert.equal(emptyOverview.count, 0)
    assert.equal(emptyOverview.payload?.stepCount, 0)
    assert.equal(emptyOverview.payload?.latestStep, undefined)
  })

  test("builds small recent tool scans on the host for early previews", async () => {
    const store = createAnalysisStore(makeDeps().deps)
    const tool = (id: string, name: string, input: Record<string, unknown>) => ({
      type: "tool",
      id,
      name,
      time: { created: at(1) + 10, ran: at(1) + 10, completed: at(1) + 20 },
      state: { status: "completed", input, content: [] },
    })
    store.ingest({
      sessionID: "ses_recent",
      workspace: "D:/work",
      mode: "reset",
      messages: [
        assistantMessage("old", [tool("r1", "read", { path: "src/old.ts" })]),
        assistantMessage("new", [
          tool("w1", "write", { path: "src/new.ts", content: "a\nb\nc" }),
          {
            type: "tool",
            id: "s1",
            name: "shell",
            time: { created: at(1) + 30, ran: at(1) + 30, completed: at(1) + 40 },
            state: { status: "completed", input: { command: "echo hi" }, content: [], metadata: { exit: 0 } },
          },
        ]),
      ],
    })
    const full = await store.toolScan({ sessionID: "ses_recent" })
    assert.deepEqual(full.files.map((row) => row.path).sort(), ["src/new.ts", "src/old.ts"])
    const recent = await store.toolScan({ sessionID: "ses_recent", recent: 1 })
    assert.deepEqual(recent.files.map((row) => row.path), ["src/new.ts"])
    assert.equal(recent.files[0].opsCount, 1)
    assert.equal(recent.files[0].lines, 3)
    assert.equal(recent.commands.length, 1)
    assert.equal(recent.commands[0].output, "")
    assert.equal(await store.toolScan({ sessionID: "ses_recent", recent: 1 }), recent)
    const wider = await store.toolScan({ sessionID: "ses_recent", recent: 2 })
    assert.equal(wider.files.length, 2)
    const core = (await store.toolScan({ sessionID: "ses_recent", part: "core", recent: 1 })) as any
    const filesPage = (await store.toolScan({
      sessionID: "ses_recent",
      part: "files",
      key: core.key,
      recent: 1,
    })) as any
    assert.deepEqual(filesPage.rows, recent.files)
    assert.equal(await store.toolScan({ sessionID: "ses_recent", recent: 99 }), full)
    store.ingest({ sessionID: "ses_recent", mode: "upsert", messages: [userMessage("u2", "again")] })
    const refreshed = await store.toolScan({ sessionID: "ses_recent", recent: 1 })
    assert.equal(refreshed.files.length, 0)
    store.ingest({
      sessionID: "ses_recent_empty",
      mode: "reset",
      messages: [userMessage("u1", "start"), assistantMessage("a1", [tool("r1", "read", { path: "notes.md" })])],
    })
    const unscoped = await store.toolScan({ sessionID: "ses_recent_empty", recent: 1 })
    assert.deepEqual(unscoped.files.map((row) => row.path), ["notes.md"])
  })

  test("serves analyze and toolScan in chunks keyed by the cached analysis", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    store.ingest({ sessionID: "ses_chunk", workspace: "D:/work", mode: "reset", messages: transcript() })
    const full = await store.analyze({ sessionID: "ses_chunk" })
    const core = (await store.analyze({ sessionID: "ses_chunk", part: "core" })) as any
    assert.equal(core.chunked, true)
    assert.equal(typeof core.key, "string")
    assert.equal(core.revision, full.revision)
    assert.equal(core.priceVersion, full.priceVersion)
    assert.equal(core.messageCount, full.messageCount)
    assert.deepEqual(core.steps, [])
    assert.deepEqual(core.tokenSteps, [])
    assert.deepEqual(core.stepTiming, [])
    assert.deepEqual((await store.analyze({ sessionID: "ses_chunk", part: "steps", key: core.key })) as any, {
      chunked: true,
      key: core.key,
      revision: full.revision,
      part: "steps",
      offset: 0,
      rowCount: full.steps.length,
      rows: full.steps,
      priceVersion: full.priceVersion,
    })
    const stepPage = (await store.analyze({ sessionID: "ses_chunk", part: "steps", key: core.key, offset: 0, limit: 1 })) as any
    assert.deepEqual(stepPage.rows, full.steps.slice(0, 1))
    const tokenPage = (await store.analyze({ sessionID: "ses_chunk", part: "tokenSteps", key: core.key })) as any
    assert.deepEqual(tokenPage.rows, full.tokenSteps)
    const timingPage = (await store.analyze({ sessionID: "ses_chunk", part: "stepTiming", key: core.key })) as any
    assert.deepEqual(timingPage.rows, full.stepTiming)
    // Unkeyed chunk requests still serve the current cache directly.
    for (const part of ["messageIds", "steps", "tokenSteps", "stepTiming"] as const) {
      const direct = (await store.analyze({ sessionID: "ses_chunk", part })) as any
      assert.equal(direct.part, part)
      assert.equal(direct.chunked, true)
      assert.equal(direct.rowCount, full[part].length)
      assert.deepEqual(direct.rows, full[part])
    }
    // Unknown parts fall back to the full payload rather than losing fields.
    const unknown = (await store.analyze({ sessionID: "ses_chunk", part: "bogus" as any })) as any
    assert.equal(unknown.revision, full.revision)
    assert.equal(unknown.chunked, undefined)

    const scan = await store.toolScan({ sessionID: "ses_chunk" })
    const scanCore = (await store.toolScan({ sessionID: "ses_chunk", part: "core" })) as any
    assert.equal(scanCore.chunked, true)
    assert.equal(scanCore.revision, scan.revision)
    assert.equal(typeof scanCore.key, "string")
    assert.deepEqual(scanCore.commands, [])
    assert.deepEqual(scanCore.files, [])
    assert.deepEqual(scanCore.commandSummary, scan.commandSummary)
    const commandsPage = (await store.toolScan({ sessionID: "ses_chunk", part: "commands", key: scanCore.key })) as any
    assert.equal(commandsPage.part, "commands")
    assert.equal(commandsPage.rowCount, scan.commands.length)
    assert.deepEqual(commandsPage.rows, scan.commands)
    const commandsLimited = (await store.toolScan({
      sessionID: "ses_chunk",
      part: "commands",
      key: scanCore.key,
      offset: 0,
      limit: 1,
    })) as any
    assert.deepEqual(commandsLimited.rows, scan.commands.slice(0, 1))
    const filesPage = (await store.toolScan({ sessionID: "ses_chunk", part: "files", key: scanCore.key })) as any
    assert.equal(filesPage.rowCount, scan.files.length)
    assert.deepEqual(filesPage.rows, scan.files)
    // Unknown parts fall back to the complete scan.
    const unknownScan = (await store.toolScan({ sessionID: "ses_chunk", part: "bogus" as any })) as any
    assert.equal(unknownScan.revision, scan.revision)
    assert.equal(unknownScan.chunked, undefined)

    store.ingest({ sessionID: "ses_chunk", mode: "upsert", messages: [userMessage("u2", "more")] })
    const pinnedAnalyze = (await store.analyze({ sessionID: "ses_chunk", part: "steps", key: core.key })) as any
    assert.equal(pinnedAnalyze.stale, undefined)
    assert.equal(pinnedAnalyze.key, core.key)
    assert.equal(pinnedAnalyze.revision, full.revision)
    assert.deepEqual(pinnedAnalyze.rows, full.steps)
    const patchedLatest = (await store.analyze({ sessionID: "ses_chunk" })) as any
    const patch = (await store.analyze({ sessionID: "ses_chunk", part: "patch", key: core.key })) as any
    assert.equal(patch.patch, true)
    assert.equal(patch.chunked, true)
    assert.equal(patch.stale, undefined)
    assert.equal(patch.revision, 2)
    assert.notEqual(patch.key, core.key)
    assert.deepEqual(patch.messageIds, [])
    assert.deepEqual(patch.steps, [])
    assert.deepEqual(patch.tokenSteps, [])
    assert.deepEqual(patch.stepTiming, [])
    for (const part of ["messageIds", "steps", "tokenSteps", "stepTiming"] as const) {
      const from = patch.ranges[part]
      const rows: unknown[] = []
      let offset = from
      for (;;) {
        const page = (await store.analyze({ sessionID: "ses_chunk", part, key: patch.key, offset })) as any
        assert.equal(page.stale, undefined)
        rows.push(...page.rows)
        offset += page.rows.length
        if (page.rows.length === 0 || offset >= page.rowCount) break
      }
      assert.deepEqual(rows, patchedLatest[part].slice(from))
    }
    const noBasePatch = (await store.analyze({ sessionID: "ses_chunk", part: "patch" })) as any
    assert.equal(noBasePatch.stale, true)
    const changedInputPatch = (await store.analyze({
      sessionID: "ses_chunk",
      workspace: "D:/other",
      part: "patch",
      key: core.key,
    })) as any
    assert.equal(changedInputPatch.stale, true)
    assert.notEqual(changedInputPatch.key, core.key)
    const staleAnalyze = (await store.analyze({ sessionID: "ses_chunk", part: "steps", key: "missing" })) as any
    assert.equal(staleAnalyze.stale, true)
    assert.notEqual(staleAnalyze.key, core.key)
    assert.equal(staleAnalyze.revision, 2)
    const staleScan = (await store.toolScan({ sessionID: "ses_chunk", part: "commands", key: scanCore.key })) as any
    assert.equal(staleScan.stale, true)
    assert.notEqual(staleScan.key, scanCore.key)
    assert.equal(staleScan.revision, 2)

    // Only the three newest snapshots stay available for in-flight chunk transfers.
    store.ingest({ sessionID: "ses_chunk", mode: "upsert", messages: [userMessage("u3", "more")] })
    await store.analyze({ sessionID: "ses_chunk", part: "core" })
    store.ingest({ sessionID: "ses_chunk", mode: "upsert", messages: [userMessage("u4", "more")] })
    const latestCore = (await store.analyze({ sessionID: "ses_chunk", part: "core" })) as any
    const evictedAnalyze = (await store.analyze({ sessionID: "ses_chunk", part: "steps", key: core.key })) as any
    assert.equal(evictedAnalyze.stale, true)
    assert.equal(evictedAnalyze.key, latestCore.key)
    assert.equal(evictedAnalyze.revision, 4)
    const staleLatestScan = (await store.toolScan({ sessionID: "ses_chunk", part: "commands", key: scanCore.key })) as any
    assert.equal(staleLatestScan.stale, true)
    assert.equal(staleLatestScan.revision, 4)

    // Resetting the transcript drops retained snapshots as well.
    store.ingest({ sessionID: "ses_chunk", mode: "reset", messages: [] })
    const resetAnalyze = (await store.analyze({ sessionID: "ses_chunk", part: "steps", key: core.key })) as any
    assert.equal(resetAnalyze.stale, true)
    assert.equal(resetAnalyze.revision, 5)

    // A transcript update that shrinks an array falls back to a full analysis instead of a bad patch.
    store.ingest({ sessionID: "ses_shrink", workspace: "D:/work", mode: "reset", messages: transcript() })
    const shrinkCore = (await store.analyze({ sessionID: "ses_shrink", part: "core" })) as any
    store.ingest({ sessionID: "ses_shrink", mode: "upsert", messages: [userMessage("a1", "replaced")] })
    const shrunkPatch = (await store.analyze({ sessionID: "ses_shrink", part: "patch", key: shrinkCore.key })) as any
    assert.equal(shrunkPatch.stale, true)
    assert.equal(shrunkPatch.revision, 2)
  })

  test("starts analyze patches at the first changed message instead of the array tail", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    const pair = (n: number) => [
      userMessage(`u${n}`, `ask ${n}`, n),
      assistantMessage(`a${n}`, [{ type: "text", text: `answer ${n}` }], {
        time: { created: at(n) + 1, completed: at(n) + 20 },
      }),
    ]
    const messages = [pair(1), pair(2), pair(3), pair(4), pair(5)].flat()
    store.ingest({ sessionID: "ses_patch_mid", workspace: "D:/work", mode: "reset", messages })
    const core = (await store.analyze({ sessionID: "ses_patch_mid", part: "core" })) as any
    // Update the last existing assistant row and append another turn.
    store.ingest({
      sessionID: "ses_patch_mid",
      mode: "upsert",
      messages: [
        assistantMessage("a5", [{ type: "text", text: "changed" }], {
          time: { created: at(5) + 1, completed: at(5) + 60 },
        }),
        ...pair(6),
      ],
    })
    const patched = (await store.analyze({ sessionID: "ses_patch_mid" })) as any
    const patch = (await store.analyze({ sessionID: "ses_patch_mid", part: "patch", key: core.key })) as any
    assert.equal(patch.patch, true)
    // Message index 9 changed -> messageIds starts at 7; step row 4 changed -> rows start at 2.
    assert.deepEqual(patch.ranges, { messageIds: 7, steps: 2, tokenSteps: 2, stepTiming: 2 })
    for (const part of ["messageIds", "steps", "tokenSteps", "stepTiming"] as const) {
      const rows: unknown[] = []
      let offset = patch.ranges[part]
      for (;;) {
        const page = (await store.analyze({ sessionID: "ses_patch_mid", part, key: patch.key, offset })) as any
        rows.push(...page.rows)
        offset += page.rows.length
        if (page.rows.length === 0 || offset >= page.rowCount) break
      }
      assert.deepEqual(rows, patched[part].slice(patch.ranges[part]))
    }
  })

  test("splits a chunk before it grows past the response budget", async () => {
    const fake = makeDeps()
    const store = createAnalysisStore(fake.deps)
    const commandTool = (id: string, command: string) => ({
      type: "tool",
      id,
      name: "shell",
      time: { created: at(1), ran: at(1), completed: at(1) + 10 },
      state: {
        status: "completed",
        input: { command, description: "run" },
        content: [],
        metadata: { exit: 0 },
      },
    })
    store.ingest({
      sessionID: "ses_big",
      workspace: "D:/work",
      mode: "reset",
      messages: [
        assistantMessage("a_big", [commandTool("t_big", "x".repeat(140_000)), commandTool("t_small", "echo hi")]),
      ],
    })
    const scan = await store.toolScan({ sessionID: "ses_big" })
    assert.equal(scan.commands.length, 2)
    const core = (await store.toolScan({ sessionID: "ses_big", part: "core" })) as any
    const first = (await store.toolScan({ sessionID: "ses_big", part: "commands", key: core.key })) as any
    assert.equal(first.rowCount, 2)
    assert.equal(first.rows.length, 1)
    assert.equal(first.rows[0].command.length, 140_000)
    const second = (await store.toolScan({
      sessionID: "ses_big",
      part: "commands",
      key: core.key,
      offset: 1,
    })) as any
    assert.equal(second.rows.length, 1)
    assert.equal(second.rows[0].command, "echo hi")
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

  test("anchors partial trailing turn numbers and browser rows with ingest turnTotal", async () => {
    const store = createAnalysisStore(makeDeps().deps)
    store.ingest({
      sessionID: "ses_offset",
      mode: "reset",
      turnTotal: 4,
      messages: [
        assistantMessage("a3", []),
        userMessage("u4", "four", 4),
        { id: "s4", type: "system", text: "note", time: { created: at(4) + 5 } },
        assistantMessage("a4", [{ type: "text", text: "last" }], {
          time: { created: at(4) + 10, completed: at(4) + 20 },
        }),
      ],
    })
    let payload = await store.analyze({ sessionID: "ses_offset" })
    assert.equal(payload.turnCount, 4)
    assert.deepEqual(payload.steps.map((row) => [row.id, row.turn]), [
      ["a3", 3],
      ["a4", 4],
    ])
    assert.equal(payload.events.find((event) => event.kind === "inject")?.turn, 4)
    assert.equal(payload.events.find((event) => event.kind === "inject")?.fromTurn, 3)
    const browser = await store.browser({
      sessionID: "ses_offset",
      includeStep: true,
      headerState: "ready",
      headerAt: at(1),
      openCategory: "user",
    })
    assert.equal(browser.groups.find((group) => group.key === "user")?.rows[0].turn, 4)

    // Prepending older turns keeps the trailing rows on their final turn numbers.
    store.ingest({
      sessionID: "ses_offset",
      mode: "prepend",
      messages: [
        userMessage("u3", "three", 3),
        assistantMessage("a3b", [{ type: "text", text: "three" }], {
          time: { created: at(3) + 10, completed: at(3) + 20 },
        }),
      ],
    })
    payload = await store.analyze({ sessionID: "ses_offset" })
    assert.equal(payload.turnCount, 4)
    assert.deepEqual(payload.steps.map((row) => [row.id, row.turn]), [
      ["a3b", 3],
      ["a3", 3],
      ["a4", 4],
    ])

    // Reset clears the turn total; non-finite values are ignored.
    store.ingest({
      sessionID: "ses_offset",
      mode: "reset",
      turnTotal: Number.NaN,
      messages: [userMessage("u1", "one", 1), assistantMessage("a1", [{ type: "text", text: "one" }])],
    })
    payload = await store.analyze({ sessionID: "ses_offset" })
    assert.equal(payload.turnCount, 1)
    assert.equal(payload.steps[0].turn, 1)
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
    assert.equal(payload.toolCallCount, 0)
    assert.equal(payload.sessionSpan, 0)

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
    assert.equal(userOnly.sessionSpan, 0)

    // A step without an end time still contributes its start to the span.
    store.ingest({
      sessionID: "ses_open",
      mode: "reset",
      messages: [
        userMessage("u3", "open"),
        assistantMessage("a3", [{ type: "text", text: "partial" }], { time: { created: at(1) } }),
      ],
    })
    const open = await store.analyze({ sessionID: "ses_open" })
    assert.equal(open.sessionSpan, 0)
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
    assert.ok(live.groups.some((group) => (group.count ?? 0) > 0))
    assert.equal(live.groups.flatMap((group) => group.rows).length, 0)
    // Opening one category returns only that category's light rows.
    const opened = await store.browser({ ...base, openCategory: "user" })
    const userGroup = opened.groups.find((group) => group.key === "user")!
    assert.ok(userGroup.rows.length > 0)
    assert.equal(opened.groups.filter((group) => group.key !== "user").every((group) => group.rows.length === 0), true)
    const rows = opened.groups.flatMap((group) => group.rows)
    assert.ok(rows.length > 0)
    assert.equal(rows.some((row) => "text" in row || "input" in row || "output" in row || "schema" in row || "files" in row), false)
    // Flat mode still returns every group's rows for cross-group search and sorting.
    const flatLive = await store.browser({ ...base, flat: true })
    assert.ok(flatLive.groups.flatMap((group) => group.rows).length > rows.length)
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

describe("analysis paged lists", () => {
  function toolPart(id: string, name: string, input: Record<string, unknown>, time: Record<string, number>, state: Record<string, unknown> = {}) {
    return {
      type: "tool",
      id,
      name,
      time: { created: at(1), ...time },
      state: { status: "completed", input, content: [], metadata: { exit: 0 }, ...state },
    }
  }

  function pagedSession() {
    return [
      userMessage("u1", "start", 0),
      assistantMessage(
        "a1",
        [
          toolPart("r1", "read", { path: "src/old.ts", limit: 2 }, { created: at(1) + 10 }, { content: [{ type: "text", text: "lines 1-2" }] }),
          toolPart("w1", "write", { path: "src/shared.ts", content: "a\nb" }, { created: at(1) + 20 }),
          toolPart("g1", "grep", { pattern: "needle", path: "src/old.ts" }, { created: at(1) + 30 }, { metadata: { matches: 2 } }),
          toolPart(
            "s1",
            "shell",
            { command: "echo old", description: "old", workdir: "D:/work" },
            { created: at(1) + 40, ran: at(1) + 40, completed: at(1) + 50 },
          ),
        ],
        { time: { created: at(1), completed: at(1) + 1000 } },
      ),
      assistantMessage(
        "a2",
        [
          toolPart("r2", "read", { path: "src/old.ts", limit: 2 }, { created: at(2) + 10 }, { content: [{ type: "text", text: "lines 1-2" }] }),
          toolPart("w2", "write", { path: "assets/logo.png", content: "x" }, { created: at(2) + 20 }),
          toolPart(
            "s2",
            "shell",
            { command: "npm test", description: "run tests", workdir: "D:/work" },
            { created: at(2) + 30, ran: at(2) + 30, completed: at(2) + 20_030 },
            { status: "failed", metadata: { exit: 1 } },
          ),
          toolPart(
            "s3",
            "shell",
            { command: "sleep 10", description: "background", background: true },
            { created: at(2) + 40, ran: at(2) + 40 },
          ),
        ],
        { time: { created: at(2), completed: at(2) + 1000 } },
      ),
    ]
  }

  test("serves paged file lists, file ops and command lists with step scoping", async () => {
    const store = createAnalysisStore(makeDeps().deps)
    store.ingest({ sessionID: "ses_pages", workspace: "D:/work", mode: "reset", messages: pagedSession() })

    const files = await store.fileList({ sessionID: "ses_pages", workspace: "D:/work", limit: 100 })
    assert.equal(files.revision, 1)
    assert.equal(files.groupCount, 3)
    assert.equal(files.total, 3)
    assert.equal(files.added, 3)
    assert.equal(files.removed, 0)
    assert.deepEqual(files.kindCounts, {
      all: { files: 3, ops: 5 },
      read: { files: 1, ops: 2 },
      write: { files: 2, ops: 2 },
      search: { files: 1, ops: 1 },
      image: { files: 1, ops: 1 },
    })
    assert.deepEqual(files.rows.map((row) => row.path), ["src/old.ts", "assets/logo.png", "src/shared.ts"])
    assert.equal(files.rows.every((row) => row.ops.length === 0), true)
    const filtered = await store.fileList({ sessionID: "ses_pages", query: "SHARED", filter: "write" })
    assert.deepEqual(filtered.rows.map((row) => row.path), ["src/shared.ts"])
    const images = await store.fileList({ sessionID: "ses_pages", filter: "image" })
    assert.deepEqual(images.rows.map((row) => row.path), ["assets/logo.png"])
    const recent = await store.fileList({ sessionID: "ses_pages", recent: 1 })
    assert.deepEqual(recent.rows.map((row) => row.path), ["assets/logo.png", "src/old.ts"])
    assert.equal((await store.fileList({ sessionID: "ses_pages", offset: 1, limit: 1 })).offset, 1)

    // Scoping by step keeps only ops through that message and recomputes every stat.
    const scoped = await store.fileList({ sessionID: "ses_pages", stepID: "a1" })
    assert.deepEqual(scoped.rows.map((row) => row.path), ["src/old.ts", "src/shared.ts"])
    assert.equal(scoped.groupCount, 2)
    assert.equal(scoped.total, 2)
    assert.equal(scoped.added, 2)
    assert.equal(scoped.kindCounts.image.files, 0)
    assert.equal(scoped.rows[0].reads, 1)
    assert.equal(scoped.rows[0].searches, 1)
    assert.equal(scoped.rows[0].opsCount, 2)
    assert.equal(scoped.rows[1].writes, 1)
    assert.deepEqual((await store.fileList({ sessionID: "ses_pages", stepID: "missing" })).rows.map((row) => row.path), [
      "src/old.ts",
      "assets/logo.png",
      "src/shared.ts",
    ])
    assert.equal((await store.fileList({ sessionID: "ses_pages", stepID: "" })).total, 3)

    const ops = await store.fileOps({ sessionID: "ses_pages", workspace: "D:/work", path: "src/old.ts" })
    assert.equal(ops.total, 3)
    assert.equal(ops.offset, 0)
    assert.equal(ops.rows.length, 3)
    const scopedOps = await store.fileOps({ sessionID: "ses_pages", path: "src/old.ts", stepID: "a1" })
    assert.equal(scopedOps.total, 2)
    assert.equal(scopedOps.rows.every((row) => row.messageID === "a1"), true)
    const opsPage = await store.fileOps({ sessionID: "ses_pages", path: "src/old.ts", stepID: "a1", offset: 1, limit: 1 })
    assert.equal(opsPage.total, 2)
    assert.equal(opsPage.offset, 1)
    assert.equal(opsPage.rows.length, 1)
    assert.deepEqual(await store.fileOps({ sessionID: "ses_pages", path: "missing" }), {
      revision: 1,
      total: 0,
      offset: 0,
      rows: [],
    })

    const commands = await store.commandList({ sessionID: "ses_pages" })
    assert.equal(commands.total, 3)
    assert.deepEqual(commands.counts, { all: 3, failed: 1, slow: 1, background: 1 })
    assert.equal("effectiveProgram" in commands, false)
    const failed = await store.commandList({
      sessionID: "ses_pages",
      workspace: "D:/work",
      query: "npm",
      filter: "failed",
      sort: "slowest",
      program: "npm",
    })
    assert.equal(failed.effectiveProgram, "npm")
    assert.deepEqual(failed.rows.map((row) => row.id), ["s2"])
    assert.deepEqual(failed.counts, { all: 1, failed: 1, slow: 1, background: 0 })
    const invalidProgram = await store.commandList({ sessionID: "ses_pages", program: "missing" })
    assert.equal("effectiveProgram" in invalidProgram, false)
    assert.equal(invalidProgram.total, 3)
    assert.deepEqual((await store.commandList({ sessionID: "ses_pages", filter: "slow" })).rows.map((row) => row.id), ["s2"])
    assert.deepEqual((await store.commandList({ sessionID: "ses_pages", filter: "background" })).rows.map((row) => row.id), [
      "s3",
    ])
    const scopedCommands = await store.commandList({ sessionID: "ses_pages", stepID: "a1" })
    assert.deepEqual(scopedCommands.rows.map((row) => row.id), ["s1"])
    assert.equal(scopedCommands.total, 1)
    assert.equal(scopedCommands.summary.runs, 1)
    assert.equal((await store.commandList({ sessionID: "ses_pages", stepID: "missing" })).total, 3)
    assert.equal((await store.commandList({ sessionID: "ses_pages", offset: 1, limit: 1 })).offset, 1)
  })

  test("serves paged browser responses with stripped rows and group metadata only", async () => {
    const store = createAnalysisStore(makeDeps().deps)
    store.ingest({ sessionID: "ses_browser_pages", workspace: "D:/work", mode: "reset", messages: pagedSession() })
    const base = { sessionID: "ses_browser_pages", includeStep: true, headerState: "ready" as const, headerAt: at(1) }

    const offsetOnly = await store.browser({ ...base, openCategory: "user", offset: 0 })
    assert.ok(offsetOnly.page !== undefined)
    assert.equal(offsetOnly.groups.every((group) => group.rows.length === 0), true)
    assert.equal(offsetOnly.page.total, 1)
    assert.deepEqual(offsetOnly.page.entries.map((entry) => entry.row.id), ["u1"])
    assert.equal(offsetOnly.page.entries[0].category, "user")
    assert.equal("text" in offsetOnly.page.entries[0].row, false)
    assert.equal("files" in offsetOnly.page.entries[0].row, false)

    const limitOnly = await store.browser({ ...base, openCategory: "user", limit: 1 })
    assert.ok(limitOnly.page !== undefined)
    assert.equal(limitOnly.page.limit, 1)
    assert.equal(limitOnly.page.entries.length, 1)

    const focusOnly = await store.browser({ ...base, openCategory: "user", focus: "u1" })
    assert.ok(focusOnly.page !== undefined)
    assert.equal(focusOnly.page.focusIndex, 0)
    assert.deepEqual(focusOnly.page.entries.map((entry) => entry.row.id), ["u1"])

    const sortOnly = await store.browser({ ...base, openCategory: "user", sort: "name" })
    assert.ok(sortOnly.page !== undefined)
    assert.equal(sortOnly.page.total, 1)

    const flat = await store.browser({ ...base, flat: true, query: "needle", offset: 0, limit: 2 })
    assert.ok(flat.page !== undefined)
    assert.ok(flat.page.total > 0)
    assert.ok(flat.page.entries.length <= 2)
    assert.equal(
      flat.page.entries.some((entry) => "text" in entry.row || "input" in entry.row || "output" in entry.row || "schema" in entry.row || "files" in entry.row),
      false,
    )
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

  test("pages fleet detail newest first with metadata", async () => {
    const store = createAnalysisStore(makeDeps().deps)
    store.ingest({
      sessionID: "ses_detail_pages",
      mode: "reset",
      messages: [
        userMessage("u1", "first", 0),
        assistantMessage("a1", [{ type: "text", text: "reply" }], {
          time: { created: at(1), completed: at(2) },
        }),
      ],
    })
    const full = await store.fleetDetail({ sessionID: "ses_detail_pages" })
    assert.equal(full.detail.rows.length, 2)
    const newest = await store.fleetDetail({ sessionID: "ses_detail_pages", offset: 0, limit: 1 })
    assert.equal(newest.detail.rowCount, 2)
    assert.equal(newest.detail.offset, 0)
    assert.deepEqual(newest.detail.rows, [full.detail.rows[1]])
    const older = await store.fleetDetail({ sessionID: "ses_detail_pages", offset: 1, limit: 1 })
    assert.equal(older.detail.offset, 1)
    assert.deepEqual(older.detail.rows, [full.detail.rows[0]])
    const limitDefault = await store.fleetDetail({ sessionID: "ses_detail_pages", offset: 1 })
    assert.equal(limitDefault.detail.offset, 1)
    assert.deepEqual(limitDefault.detail.rows, [full.detail.rows[0]])
    const offsetDefault = await store.fleetDetail({ sessionID: "ses_detail_pages", limit: 1 })
    assert.equal(offsetDefault.detail.offset, 0)
    assert.deepEqual(offsetDefault.detail.rows, [full.detail.rows[1]])
    const clamped = await store.fleetDetail({ sessionID: "ses_detail_pages", offset: 99, limit: 0 })
    assert.equal(clamped.detail.offset, 2)
    assert.deepEqual(clamped.detail.rows, [])
  })
})
