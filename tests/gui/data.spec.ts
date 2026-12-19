import assert from "node:assert/strict"
import { describe, test } from "vitest"
import {
  browserDetailOf,
  browserDetailStatusOf,
  commandOutputOf,
  ensureBrowser,
  ensureBrowserDetails,
  ensureChildren,
  ensureCommandOutput,
  ensureFleet,
  ensureFleetDetail,
  ensureFleetModel,
  ensureHeaders,
  ensureSession,
  ensureStepBrief,
  ensureToolScan,
  fetchAllMessages,
  fetchTail,
  handleServerEvent,
  probeHost,
  reloadChildren,
  requestHeader,
  refreshSession,
  retryAnalysis,
  retryBrowser,
  retryBrowserDetail,
  retryCommandOutput,
  retryFleetDetail,
  retryFleetModel,
  retryHeader,
  retryStepBrief,
  retryToolScan,
  stepBriefStatusOf,
} from "../../src/gui/data.ts"
import { createState, datasetOf, memoryOf, type FleetModelRequest, type Runtime } from "../../src/gui/state.ts"
import { HOST_CONTRACT } from "../../src/shared/host.ts"
import { RPC_METHODS } from "../../src/shared/rpcContract.ts"
import { headerSummary, at } from "../shared/fixtures.ts"

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const tick = async () => {
  for (let i = 0; i < 12; i++) await sleep(0)
}

interface FakeHostSession {
  messages: any[]
  revision: number
  index: Map<string, number>
}

const emptyEventCounts = { inject: 0, skill: 0, compaction: 0, model: 0, agent: 0, ask: 0, spawn: 0, error: 0 }
const emptyTiming = {
  gen: 0, reasoning: 0, text: 0, toolArgs: 0, split: false, genLeftover: 0,
  reasoningBlocks: 0, textBlocks: 0, toolArgBlocks: 0, tool: 0, toolCalls: 0,
  question: 0, delegation: 0, overhead: 0, wall: 0, ttftSteps: 0, steps: 0,
  output: 0, decoded: 0, rate: 0,
}

function analysisPayload(host: FakeHostSession, priceVersion = 1) {
  return {
    revision: host.revision,
    messageCount: host.messages.length,
    messageIds: host.messages.map((message) => message.id),
    steps: [],
    tokenSteps: [],
    generated: { reasoning: 0, answers: 0, calls: 0 },
    tools: [],
    stepTiming: [],
    timing: emptyTiming,
    events: [],
    compactions: [],
    tokenTurns: [],
    turnTiming: [],
    costStats: { total: 0, average: 0, steps: 0, estimated: 0, fallback: 0 },
    turnCount: 0,
    eventCounts: emptyEventCounts,
    eventTotal: 0,
    commandCount: 0,
    fileCounts: { read: 0, write: 0, search: 0 },
    modelReplies: 0,
    topTools: [],
    priceVersion,
  }
}

interface FakeOptions {
  readonly fail?: (method: string, path: string) => boolean
  readonly pages?: (path: string) => any
  readonly rpc?: (method: string, input: any) => any
  readonly info?: Record<string, any>
  readonly config?: any
  readonly children?: Record<string, any[]>
  readonly analysisPriceVersion?: number
}

function fakeRuntime(options: FakeOptions = {}) {
  const state = createState()
  state.fleetNow = 0
  const calls: Array<{ kind: string; method: string; path: string; body?: any; input?: any; directory?: string }> = []
  let fireCount = 0
  const sessions = new Map<string, any>()
  const messages = new Map<string, any[]>()
  const host = new Map<string, FakeHostSession>()
  const hostOf = (id: string): FakeHostSession => {
    let entry = host.get(id)
    if (entry === undefined) {
      entry = { messages: [], revision: 0, index: new Map() }
      host.set(id, entry)
    }
    return entry
  }
  const sessionInfo = (id: string) => {
    if (options.info?.[id] !== undefined) return options.info[id]
    return {
      id,
      title: `Session ${id}`,
      agent: "build",
      model: { id: "m", providerID: "p" },
      tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.01,
      time: { created: at(0), updated: at(1) },
      location: { directory: "D:/repo" },
    }
  }
  const Server = {
    async RequestAsync(method: string, path: string, body?: any) {
      calls.push({ kind: "rest", method, path, body })
      if (options.fail?.(method, path)) return { ok: false, status: 500, error: "boom", text: "", json: undefined }
      if (options.pages?.(path) !== undefined) {
        const page = options.pages(path)
        return { ok: true, status: 200, json: page, text: "" }
      }
      if (path === "/api/config") return { ok: true, status: 200, json: options.config ?? { data: [{ type: "document", info: { compaction: { auto: true, buffer: "20%" } } }] }, text: "" }
      if (/^\/api\/session\/[^/]+$/.test(path)) return { ok: true, status: 200, json: { data: sessionInfo(decodeURIComponent(path.split("/").pop()!)) }, text: "" }
      if (path.includes("/message")) {
        const id = decodeURIComponent(path.split("/")[3])
        const list = messages.get(id) ?? []
        if (path.includes("order=desc")) return { ok: true, status: 200, json: { data: list.slice(-200).reverse() }, text: "" }
        if (path.includes("cursor=")) return { ok: true, status: 200, json: { data: [], cursor: {} }, text: "" }
        return { ok: true, status: 200, json: { data: list, cursor: {} }, text: "" }
      }
      if (path.startsWith("/api/session?")) {
        const params = new URLSearchParams(path.slice(path.indexOf("?") + 1))
        if (params.get("cursor") !== null) return { ok: true, status: 200, json: { data: [], cursor: {} }, text: "" }
        const parent = params.get("parentID") ?? ""
        const children = options.children?.[parent] ?? []
        return { ok: true, status: 200, json: { data: children.map((child) => sessionInfo(child.id)), cursor: {} }, text: "" }
      }
      return { ok: true, status: 200, json: {}, text: "" }
    },
    async RpcAsync(rpcId: string, method: string, input: any, rpcOptions?: any) {
      calls.push({ kind: "rpc", method, path: rpcId, input, directory: rpcOptions?.directory })
      if (options.fail?.(method, "rpc")) return { ok: false, status: 500, error: "rpc boom", text: "" }
      const custom = options.rpc?.(method, input)
      if (custom !== undefined) return { ok: true, status: 200, json: { output: custom }, text: "" }
      const out = (value: any) => ({ ok: true, status: 200, json: { output: value }, text: "" })
      if (method === "hello") {
        return out({
          plugin: "opencode-context-insights",
          contract: HOST_CONTRACT,
          storage: 1,
          app: "opencode",
          appVersion: "2.6.3",
          methods: [...RPC_METHODS],
        })
      }
      if (method === "prices") return out({ ready: true, version: 1 })
      if (method === "snapshot") return out({ snapshot: { at: 123, sessionID: input.sessionID } })
      if (method === "headers") return out({ headers: [headerSummary(at(1), 10, 5)] })
      if (method === "headersMany") {
        const headers: Record<string, any[]> = {}
        for (const id of input.sessionIDs) headers[id] = [headerSummary(at(1), 1, 1)]
        return out({ headers })
      }
      if (method === "header") return out({ header: { summary: headerSummary(at(1), 10, 5), system: [], tools: [] } })
      if (method === "ingest") {
        const session = hostOf(input.sessionID)
        const reset = input.mode === "reset"
        if (reset) {
          session.messages = []
          session.index.clear()
          session.revision += 1
        }
        let changed = reset
        for (const raw of Array.isArray(input.messages) ? input.messages : []) {
          if (raw === null || typeof raw !== "object" || typeof raw.id !== "string") continue
          const existing = session.index.get(raw.id)
          if (existing !== undefined) {
            if (JSON.stringify(session.messages[existing]) === JSON.stringify(raw)) continue
            session.messages[existing] = raw
            changed = true
            continue
          }
          session.index.set(raw.id, session.messages.length)
          session.messages.push(raw)
          changed = true
        }
        if (!reset && changed) session.revision += 1
        return out({ count: session.messages.length, revision: session.revision })
      }
      if (method === "analyze") return out(analysisPayload(hostOf(input.sessionID), options?.analysisPriceVersion ?? 1))
      if (method === "toolScan") {
        const session = hostOf(input.sessionID)
        return out({ revision: session.revision, commands: [], files: [] })
      }
      if (method === "browser") return out({ groups: [] })
      if (method === "browserDetail") {
        const details: Record<string, any> = {}
        for (const id of input.ids) details[id] = { text: `detail ${id}` }
        return out({ details })
      }
      if (method === "brief") return out({ brief: { inputs: [], response: [{ id: "a1", kind: "reply", preview: "hi", text: "hi" }] } })
      if (method === "commandOutput") return out({ output: "output" })
      if (method === "fleet") {
        return out({
          forest: { nodes: [], edges: [], rootID: "", solo: true },
          heads: {},
          delegations: {},
          timeline: { rows: [], start: 0, end: 1, now: 0, ticks: [], buckets: [], peak: 0, links: [], segments: [], active: 0, activeSum: 0 },
        })
      }
      if (method === "fleetDetail") return out({ detail: { rows: [], steps: 0 } })
      return out({})
    },
    OnEvent: () => ({ Connect: () => ({ Disconnect: () => {} }) }),
    Connected: { Connect: () => ({ Disconnect: () => {} }) },
  }
  const services: any = {
    Server,
    Sessions: { Get: (id: string) => sessions.get(id) ?? null, Changed: { Connect: () => ({ Disconnect: () => {} }) }, Routed: () => null },
    Theme: { Changed: { Connect: () => ({ Disconnect: () => {} }) }, IsDark: () => true, Current: () => ({ id: "t" }), Resolve: (_x: string) => "#aabbccff" },
    I18n: { Changed: { Connect: () => ({ Disconnect: () => {} }) }, Locale: () => ({ id: "en" }), T: (key: string) => key },
    Tabs: { Open: () => {} },
  }
  const rt = {
    state,
    services,
    changed: { Version: () => 0, Fire: () => {} },
    editors: {},
    fire: () => {
      fireCount += 1
    },
    bump: () => {},
    memory: (id: string) => memoryOf(id),
    T: (key: string) => key,
    ensure: () => {},
    ensureFleet: () => {},
    refresh: () => {},
    openFleetChild: () => {},
    previewFile: () => {},
  } as unknown as Runtime
  return { rt, state, calls, messages, host, get fireCount() { return fireCount } }
}

describe("session loading", () => {
  test("streams history pages into the host, then loads compact analysis and metadata", async () => {
    const fake = fakeRuntime({
      pages: (path) => {
        if (path.includes("order=asc")) return { data: [{ id: "u1", type: "user", text: "hi", time: { created: 1 } }], cursor: { next: "next-page" } }
        if (path.includes("cursor=next-page")) return { data: [{ id: "a1", type: "assistant", content: [], time: { created: 2 } }], cursor: {} }
        return undefined
      },
    })
    ensureSession(fake.rt, "ses_a", "local", "D:/repo")
    await tick()
    const ds = fake.state.datasets.get("ses_a")!
    assert.equal(ds.loaded, true)
    assert.equal(ds.loadingHistory, false)
    assert.equal(ds.messageCount, 2)
    assert.ok(ds.revision > 0)
    assert.equal(ds.analysis?.messageCount, 2)
    assert.equal(ds.analysis?.revision, ds.revision)
    assert.equal(ds.info?.id, "ses_a")
    assert.equal(ds.headers?.length, 1)
    assert.equal(ds.headersLoaded, true)
    assert.equal(ds.config?.auto, true)
    assert.equal(ds.snapshot?.at, 123)
    assert.equal(ds.loadError, undefined)
    assert.ok(fake.state.hostInfo !== undefined)
    assert.equal(fake.state.priceVersions.get("D:/repo"), 1)
    assert.equal(fake.host.get("ses_a")?.messages.length, 2)
    assert.ok(fake.calls.some((call) => call.kind === "rpc" && call.method === "prices"))
    assert.ok(fake.calls.some((call) => call.kind === "rpc" && call.method === "ingest" && call.input.mode === "reset"))
    assert.ok(fake.calls.some((call) => call.kind === "rpc" && call.method === "ingest" && call.input.mode === "append"))
    assert.ok(fake.calls.some((call) => call.kind === "rpc" && call.method === "analyze"))
    // Second ensure does not start another history load or analysis.
    const before = fake.calls.length
    ensureSession(fake.rt, "ses_a", "local", "D:/repo")
    await tick()
    assert.equal(fake.calls.length, before)
  })

  test("keeps partial data when a page fails and reports load errors", async () => {
    const fake = fakeRuntime({ fail: (_method, path) => path.includes("/message") })
    ensureSession(fake.rt, "ses_b", "local", "D:/repo")
    await tick()
    const ds = fake.state.datasets.get("ses_b")!
    assert.equal(ds.loaded, false)
    assert.equal(ds.loadingHistory, false)
    assert.equal(ds.loadError, "boom")
  })

  test("fetches tail pages, upserts into the host and refreshes", async () => {
    const fake = fakeRuntime()
    const ds = datasetOf(fake.state, "ses_t", "local", "D:/repo")
    fake.messages.set("ses_t", [{ id: "u1", type: "user", text: "hi", time: { created: 1 } }])
    assert.equal(await fetchAllMessages(fake.rt, ds), true)
    assert.equal(ds.messageCount, 1)
    fake.messages.set("ses_t", [
      { id: "u1", type: "user", text: "hi", time: { created: 1 } },
      { id: "a1", type: "assistant", content: [], time: { created: 2 } },
    ])
    assert.equal(await fetchTail(fake.rt, ds), true)
    assert.equal(ds.messageCount, 2)
    assert.equal(fake.host.get("ses_t")?.messages.length, 2)
    ds.loaded = true
    refreshSession(fake.rt, "ses_t", "local", "D:/repo")
    await tick()
    assert.equal(ds.messageCount, 2)
    assert.ok(fake.calls.some((call) => call.kind === "rpc" && call.method === "snapshot"))
    assert.ok(fake.calls.some((call) => call.kind === "rpc" && call.method === "ingest" && call.input.mode === "upsert"))
  })

  test("tracks price versions per directory and avoids analysis retry loops", async () => {
    const fake = fakeRuntime({ analysisPriceVersion: 0 })
    fake.state.priceVersions.set("D:/repo", 1)
    ensureSession(fake.rt, "ses_p", "local", "D:/repo")
    await tick()
    const ds = fake.state.datasets.get("ses_p")!
    assert.equal(ds.analysis?.priceVersion, 0)
    assert.notEqual(ds.analysisFailed, true)
    assert.equal(fake.state.priceVersions.get("D:/repo"), 0)
    const analyzeCalls = fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze")
    assert.equal(analyzeCalls.length, 2)
    const priceCall = fake.calls.find((call) => call.kind === "rpc" && call.method === "prices")
    assert.equal(priceCall?.directory, "D:/repo")
  })

  test("handles a missing host probe and missing prices", async () => {
    const fake = fakeRuntime({ fail: (_method, path) => path === "rpc" })
    probeHost(fake.rt)
    await tick()
    assert.equal(fake.state.hostProbeFailed, true)
    assert.equal(fake.state.hostProbed, true)
  })
})

describe("headers, children and fleet", () => {
  test("requests and caches header details by summary hash", async () => {
    const fake = fakeRuntime()
    const ds = datasetOf(fake.state, "ses_h", "local", "D:/repo")
    ds.headers = [headerSummary(at(10), 4, 2)]
    ds.headersLoaded = true
    requestHeader(fake.rt, ds, 0)
    assert.equal(ds.header, null)
    requestHeader(fake.rt, ds, at(10))
    assert.equal(ds.headerLoading, true)
    await tick()
    assert.equal(ds.headerLoading, false)
    assert.ok(ds.header !== null && ds.header !== undefined)
    const calls = fake.calls.length
    requestHeader(fake.rt, ds, at(10))
    assert.equal(fake.calls.length, calls)
  })

  test("loads paged children and records parent links", async () => {
    const fake = fakeRuntime({
      pages: (path) => {
        if (path.startsWith("/api/session?") && path.includes("parentID=ses_root")) {
          return { data: [{ id: "ses_c1" }], cursor: { next: "c2" } }
        }
        if (path.startsWith("/api/session?") && path.includes("cursor=c2")) return { data: [{ id: "ses_c2" }], cursor: {} }
        return undefined
      },
    })
    ensureChildren(fake.rt, "ses_root", "local", "D:/repo")
    await tick()
    const ds = datasetOf(fake.state, "ses_root", "local", "D:/repo")
    assert.equal(ds.childrenLoaded, true)
    assert.deepEqual(ds.children, ["ses_c1", "ses_c2"])
    assert.deepEqual(fake.state.childrenByParent.get("ses_root"), ["ses_c1", "ses_c2"])
    assert.ok(fake.state.datasets.has("ses_c1"))
  })

  test("sends loaded descendant summaries with analysis and re-requests when children arrive", async () => {
    const fake = fakeRuntime({ children: { ses_root: [{ id: "ses_c1" }] } })
    fake.messages.set("ses_root", [{ id: "a1", type: "assistant", content: [], time: { created: 1 } }])
    ensureSession(fake.rt, "ses_root", "local", "D:/repo")
    await tick()
    ensureChildren(fake.rt, "ses_root", "local", "D:/repo")
    await tick()
    const analyzeCalls = fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze")
    assert.ok(analyzeCalls.length >= 2)
    const last = analyzeCalls[analyzeCalls.length - 1]
    assert.deepEqual(last.input.children, [
      {
        id: "ses_c1",
        cost: 0.01,
        tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        model: { id: "m", providerID: "p" },
      },
    ])
  })

  test("keeps child usage live and refreshes ancestor analysis for zero-cost children", async () => {
    const fake = fakeRuntime()
    const root = datasetOf(fake.state, "ses_root", "local", "D:/repo")
    root.loaded = true
    root.analysis = analysisPayload({ messages: [], revision: 0, index: new Map() } as any, 1) as any
    const child = datasetOf(fake.state, "ses_child", "local", "D:/repo")
    child.info = {
      id: "ses_child",
      parentID: "ses_root",
      title: "child",
      cost: 0,
      tokens: { input: 5, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
      model: { id: "m", providerID: "p" },
      time: { created: 1, updated: 2 },
    }
    fake.state.childrenByParent.set("ses_root", ["ses_child"])
    const tokens = { input: 20, output: 4, reasoning: 0, cache: { read: 1, write: 0 } }
    handleServerEvent(fake.rt, { type: "session.usage.updated", data: { sessionID: "ses_child", cost: 0.4, tokens } })
    assert.equal(child.info.cost, 0.4)
    assert.deepEqual(child.info.tokens, tokens)
    assert.equal(root.timers.childCost, undefined)
    handleServerEvent(fake.rt, { type: "session.usage.updated", data: { sessionID: "ses_child", cost: 0, tokens } })
    assert.equal(child.info.cost, 0)
    assert.ok(root.timers.childCost !== undefined)
    await sleep(200)
    await tick()
    assert.equal(root.timers.childCost, undefined)
    const analyze = fake.calls.find(
      (call) => call.kind === "rpc" && call.method === "analyze" && call.input.sessionID === "ses_root",
    )
    assert.ok(analyze !== undefined)
    assert.deepEqual(analyze.input.children, [
      { id: "ses_child", cost: 0, tokens, model: { id: "m", providerID: "p" } },
    ])
  })

  test("loads a whole family with child transcripts streamed to the host", async () => {
    const fake = fakeRuntime({
      children: {
        ses_grand: [{ id: "ses_parent" }],
        ses_parent: [{ id: "ses_child" }],
        ses_child: [],
      },
      pages: (path) => {
        if (path.startsWith("/api/session?")) return undefined
        return undefined
      },
    })
    fake.messages.set("ses_child", [{ id: "c1", type: "user", text: "child", time: { created: 5 } }])
    fake.messages.set("ses_parent", [])
    ensureFleet(fake.rt, "ses_grand", "local", "D:/repo")
    await tick()
    await sleep(20)
    await tick()
    const state = fake.state
    assert.equal(state.fleet.loadingFamily, false)
    assert.equal(state.fleet.loadedFamily, "ses_grand")
    assert.ok(state.fleet.nodeCount >= 3)
    const child = state.datasets.get("ses_child")!
    assert.equal(child.loaded, true)
    assert.equal(child.messageCount, 1)
    assert.equal(fake.host.get("ses_child")?.messages.length, 1)
    assert.equal(fake.host.get("ses_child")?.messages[0].id, "c1")
    assert.equal(fake.calls.some((call) => call.kind === "rpc" && call.method === "headersMany"), false)
  })

  test("refreshes only after steps, executions or compactions complete", async () => {
    const fake = fakeRuntime()
    const ds = datasetOf(fake.state, "ses_e", "local", "D:/repo")
    ds.loaded = true
    fake.messages.set("ses_e", [{ id: "a0", type: "assistant", content: [], time: { created: 1 } }])
    const midStep = [
      "session.step.started",
      "session.step.first-token",
      "session.step.streamed",
      "session.text.delta",
      "session.text.ended",
      "session.reasoning.delta",
      "session.reasoning.ended",
      "session.tool.input.delta",
      "session.tool.input.ended",
      "session.tool.called",
      "session.tool.progress",
      "session.tool.success",
      "session.tool.failed",
      "session.shell.started",
      "session.shell.ended",
      "session.synthetic",
      "session.skill.activated",
      "session.compaction.started",
      "session.compaction.delta",
      "session.execution.started",
      "session.status",
    ]
    for (const type of midStep) handleServerEvent(fake.rt, { type, data: { sessionID: "ses_e" } })
    await sleep(200)
    assert.equal(ds.timers.structureTail, undefined)
    assert.equal(ds.messageCount, 0)
    assert.equal(fake.calls.some((call) => call.method === "analyze" || (call.kind === "rest" && call.path.includes("/message?limit=100"))), false)

    // Completion events coalesce into a single tail refresh.
    handleServerEvent(fake.rt, { type: "session.step.ended", data: { sessionID: "ses_e" } })
    assert.ok(ds.timers.structureTail !== undefined)
    handleServerEvent(fake.rt, { type: "session.execution.succeeded", data: { sessionID: "ses_e" } })
    await sleep(200)
    await tick()
    assert.equal(ds.timers.structureTail, undefined)
    assert.equal(ds.messageCount, 1)
    assert.equal(ds.analysis?.messageCount, 1)
    assert.equal(fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze").length, 1)

    // Compaction completion refreshes; a step failure does too.
    fake.messages.set("ses_e", [
      { id: "a0", type: "assistant", content: [], time: { created: 1 } },
      { id: "a1", type: "assistant", content: [], time: { created: 2 } },
    ])
    handleServerEvent(fake.rt, { type: "session.compaction.ended", data: { sessionID: "ses_e" } })
    await sleep(200)
    await tick()
    assert.equal(ds.messageCount, 2)
    handleServerEvent(fake.rt, { type: "session.step.failed", data: { sessionID: "ses_e" } })
    await sleep(200)
    await tick()

    // Unknown sessions are ignored.
    handleServerEvent(fake.rt, { type: "session.step.ended", data: { sessionID: "ses_unknown" } })
    handleServerEvent(fake.rt, { type: "x", data: {} })
  })

  test("skips tail refresh for unloaded, failed or disposed datasets", async () => {
    const unloaded = fakeRuntime()
    const idle = datasetOf(unloaded.state, "ses_idle", "local", "D:/repo")
    handleServerEvent(unloaded.rt, { type: "session.step.ended", data: { sessionID: "ses_idle" } })
    await sleep(200)
    await tick()
    assert.equal(idle.timers.structureTail, undefined)
    assert.equal(unloaded.calls.some((call) => call.method === "analyze" || (call.kind === "rest" && call.path.includes("/message?limit=100"))), false)

    const failed = fakeRuntime({ fail: (method, path) => method === "GET" && path.includes("/message?limit=100") })
    const broken = datasetOf(failed.state, "ses_broken", "local", "D:/repo")
    broken.loaded = true
    handleServerEvent(failed.rt, { type: "session.step.ended", data: { sessionID: "ses_broken" } })
    await sleep(200)
    await tick()
    assert.equal(broken.timers.structureTail, undefined)
    assert.equal(broken.messageCount, 0)
    assert.equal(failed.calls.some((call) => call.kind === "rpc" && call.method === "analyze"), false)

    const revoked = fakeRuntime()
    const gone = datasetOf(revoked.state, "ses_gone", "local", "D:/repo")
    gone.loaded = true
    revoked.messages.set("ses_gone", [{ id: "a0", type: "assistant", content: [], time: { created: 1 } }])
    handleServerEvent(revoked.rt, { type: "session.step.ended", data: { sessionID: "ses_gone" } })
    revoked.state.revoked = true
    await sleep(200)
    await tick()
    assert.equal(gone.timers.structureTail, undefined)
    assert.equal(revoked.fireCount, 0)
  })
})

describe("lazy host data", () => {
  test("loads tool scans, browser rows/details, briefs, command output and fleet model/cache", async () => {
    const fake = fakeRuntime()
    const ds = datasetOf(fake.state, "ses_lazy", "local", "D:/repo")
    fake.messages.set("ses_lazy", [{ id: "u1", type: "user", text: "hi", time: { created: 1 } }])
    assert.equal(await fetchAllMessages(fake.rt, ds), true)
    ensureToolScan(fake.rt, ds)
    await tick()
    assert.equal(ds.toolScan?.revision, ds.revision)
    const scopeInput = { sessionID: "ses_lazy", includeStep: true, headerState: "pending" as const }
    const first = ensureBrowser(fake.rt, ds, "main", { ...scopeInput, flat: true, query: "hi" }, "key-1", "scope-1")
    assert.equal(first.data, undefined)
    assert.equal(first.exact, false)
    await tick()
    const second = ensureBrowser(fake.rt, ds, "main", { ...scopeInput, flat: true, query: "hi" }, "key-1", "scope-1")
    assert.equal(second.exact, true)
    assert.deepEqual(second.data, { groups: [] })
    ensureBrowserDetails(fake.rt, ds, scopeInput, "scope-1", ["u1", "u1"])
    await tick()
    assert.deepEqual(browserDetailOf(ds, "u1"), { text: "detail u1" })
    assert.equal(ensureStepBrief(fake.rt, ds, "a1"), undefined)
    await tick()
    assert.ok(ensureStepBrief(fake.rt, ds, "a1") !== undefined)
    const output = ensureCommandOutput(fake.rt, ds, "c1")
    assert.equal(output.pending, true)
    await tick()
    assert.deepEqual(ensureCommandOutput(fake.rt, ds, "c1"), { output: "output", pending: false, failed: false })
    const request: FleetModelRequest = {
      key: "fleet-1",
      serverId: "local",
      directory: "D:/repo",
      currentID: "ses_lazy",
      now: 1,
      sessions: [],
      running: [],
    }
    ensureFleetModel(fake.rt, request)
    await tick()
    assert.equal(fake.state.fleetModelKey, "fleet-1")
    assert.equal(ensureFleetDetail(fake.rt, "ses_lazy", "detail-1", "local", "D:/repo"), undefined)
    await tick()
    assert.deepEqual(fake.state.fleetDetailCache.get("detail-1")?.rows, [])
  })
})

describe("failures, retries and live metadata", () => {
  test("preserves raw attachment data through ingest", async () => {
    const fake = fakeRuntime()
    const ds = datasetOf(fake.state, "ses_att", "local", "D:/repo")
    const data = "A".repeat(70_000)
    fake.messages.set("ses_att", [
      { id: "u1", type: "user", text: "look", files: [{ name: "big.png", mime: "image/png", data }], time: { created: 1 } },
    ])
    assert.equal(await fetchAllMessages(fake.rt, ds), true)
    const ingest = fake.calls.find((call) => call.kind === "rpc" && call.method === "ingest" && call.input.mode === "reset")
    assert.equal(ingest?.input.messages[0].files[0].data, data)
    assert.equal(fake.host.get("ses_att")?.messages[0].files[0].data, data)
  })

  test("surfaces failures and retries analysis, headers, scans, browser data, briefs, output and fleet", async () => {
    const failures = new Set<string>()
    const fake = fakeRuntime({
      fail: (method) => failures.has(method),
      rpc: (method) => (method === "toolScan" ? { revision: 1, commands: [], files: [] } : undefined),
    })
    const rt = fake.rt

    failures.add("analyze")
    ensureSession(rt, "ses_fail", "local", "D:/repo")
    await tick()
    const ds = fake.state.datasets.get("ses_fail")!
    assert.equal(ds.loaded, true)
    assert.equal(ds.analysisFailed, true)
    failures.delete("analyze")
    retryAnalysis(rt, ds)
    await tick()
    assert.equal(ds.analysisFailed, false)
    assert.ok(ds.analysis !== undefined)

    const hds = datasetOf(fake.state, "ses_header", "local", "D:/repo")
    failures.add("headers")
    ensureHeaders(rt, hds)
    requestHeader(rt, hds, at(10))
    assert.equal(hds.headerLoading, true)
    await tick()
    assert.equal(hds.headerError, "headers")
    assert.equal(hds.headerLoading, false)
    assert.equal(hds.cache.headersFailed, true)
    failures.delete("headers")
    retryHeader(rt, hds)
    await tick()
    assert.equal(hds.headersLoaded, true)
    assert.equal(hds.cache.headersFailed, false)
    requestHeader(rt, hds, at(10))
    await tick()
    assert.ok(hds.header !== undefined && hds.header !== null)
    hds.cache.headerDetails = undefined
    hds.header = undefined
    hds.headerKey = undefined
    failures.add("header")
    requestHeader(rt, hds, at(10))
    await tick()
    assert.equal(hds.headerError, "request")
    failures.delete("header")
    retryHeader(rt, hds)
    await tick()
    assert.equal(hds.headerError, undefined)

    const tds = datasetOf(fake.state, "ses_tool", "local", "D:/repo")
    tds.revision = 1
    failures.add("toolScan")
    ensureToolScan(rt, tds)
    await tick()
    assert.equal(tds.toolScanFailed, true)
    failures.delete("toolScan")
    retryToolScan(rt, tds)
    await tick()
    assert.equal(tds.toolScanFailed, false)
    assert.equal(tds.toolScan?.revision, 1)

    const input = { sessionID: "ses_tool", includeStep: true, headerState: "pending" as const }
    failures.add("browser")
    const pending = ensureBrowser(rt, tds, "main", { ...input, flat: true }, "b-key", "b-scope")
    assert.equal(pending.pending, true)
    await tick()
    const failed = ensureBrowser(rt, tds, "main", { ...input, flat: true }, "b-key", "b-scope")
    assert.equal(failed.failed, true)
    failures.delete("browser")
    retryBrowser(rt, tds)
    const retried = ensureBrowser(rt, tds, "main", { ...input, flat: true }, "b-key", "b-scope")
    assert.equal(retried.pending, true)
    await tick()
    const ok = ensureBrowser(rt, tds, "main", { ...input, flat: true }, "b-key", "b-scope")
    assert.equal(ok.exact, true)
    assert.deepEqual(ok.data, { groups: [] })

    failures.add("browserDetail")
    ensureBrowserDetails(rt, tds, input, "b-scope", ["r1"])
    assert.equal(browserDetailStatusOf(tds, "r1"), "pending")
    await tick()
    assert.equal(browserDetailStatusOf(tds, "r1"), "failed")
    failures.delete("browserDetail")
    retryBrowserDetail(rt, tds, "r1")
    assert.equal(browserDetailStatusOf(tds, "r1"), "idle")
    ensureBrowserDetails(rt, tds, input, "b-scope", ["r1"])
    await tick()
    assert.equal(browserDetailStatusOf(tds, "r1"), "ready")
    assert.deepEqual(browserDetailOf(tds, "r1"), { text: "detail r1" })

    failures.add("brief")
    assert.equal(ensureStepBrief(rt, tds, "step-1"), undefined)
    assert.equal(stepBriefStatusOf(tds, "step-1"), "pending")
    await tick()
    assert.equal(stepBriefStatusOf(tds, "step-1"), "failed")
    failures.delete("brief")
    retryStepBrief(rt, tds, "step-1")
    assert.equal(stepBriefStatusOf(tds, "step-1"), "idle")
    assert.equal(ensureStepBrief(rt, tds, "step-1"), undefined)
    await tick()
    assert.equal(stepBriefStatusOf(tds, "step-1"), "ready")
    assert.ok(ensureStepBrief(rt, tds, "step-1") !== undefined)

    failures.add("commandOutput")
    assert.equal(ensureCommandOutput(rt, tds, "cmd-1").pending, true)
    await tick()
    assert.equal(ensureCommandOutput(rt, tds, "cmd-1").failed, true)
    assert.equal(commandOutputOf(tds, "cmd-1"), undefined)
    failures.delete("commandOutput")
    retryCommandOutput(rt, tds, "cmd-1")
    assert.equal(ensureCommandOutput(rt, tds, "cmd-1").pending, true)
    await tick()
    assert.equal(commandOutputOf(tds, "cmd-1"), "output")

    const request: FleetModelRequest = {
      key: "fleet-fail",
      serverId: "local",
      directory: "D:/repo",
      currentID: "ses_tool",
      now: 1,
      sessions: [],
      running: [],
    }
    failures.add("fleet")
    ensureFleetModel(rt, request)
    await tick()
    assert.equal(fake.state.fleetModelFailedKey, "fleet-fail")
    failures.delete("fleet")
    retryFleetModel(rt)
    ensureFleetModel(rt, request)
    await tick()
    assert.equal(fake.state.fleetModelKey, "fleet-fail")
    failures.add("fleetDetail")
    assert.equal(ensureFleetDetail(rt, "ses_tool", "detail-fail", "local", "D:/repo"), undefined)
    await tick()
    assert.equal(fake.state.fleetDetailFailed.has("detail-fail"), true)
    failures.delete("fleetDetail")
    retryFleetDetail(rt, "detail-fail")
    ensureFleetDetail(rt, "ses_tool", "detail-fail", "local", "D:/repo")
    await tick()
    assert.equal(fake.state.fleetDetailFailed.has("detail-fail"), false)
    assert.ok(fake.state.fleetDetailCache.get("detail-fail") !== undefined)
  })

  test("refreshes children on metadata events and removes deleted sessions", async () => {
    const children: Record<string, any[]> = { ses_meta: [] }
    const fake = fakeRuntime({
      pages: (path) => {
        if (path.includes("parentID=ses_meta")) return { data: children.ses_meta.slice(), cursor: {} }
        return undefined
      },
    })
    ensureChildren(fake.rt, "ses_meta", "local", "D:/repo")
    await tick()
    const ds = datasetOf(fake.state, "ses_meta", "local", "D:/repo")
    assert.deepEqual(fake.state.childrenByParent.get("ses_meta"), [])
    children.ses_meta = [{ id: "ses_new", type: "session", parentID: "ses_meta" }]
    handleServerEvent(fake.rt, { type: "session.created", data: { sessionID: "ses_new", parentID: "ses_meta" } })
    await tick()
    assert.deepEqual(fake.state.childrenByParent.get("ses_meta"), ["ses_new"])
    assert.deepEqual(ds.children, ["ses_new"])
    ds.childrenLoading = true
    reloadChildren(fake.rt, ds)
    assert.equal(ds.cache.childrenAgain, true)
    ds.childrenLoading = false
    ds.cache.childrenAgain = false
    children.ses_meta = []
    handleServerEvent(fake.rt, { type: "session.deleted", data: { sessionID: "ses_new" } })
    assert.deepEqual(fake.state.childrenByParent.get("ses_meta"), [])
    fake.state.fleet.familyFor = "ses_meta"
    handleServerEvent(fake.rt, { type: "session.deleted", data: { sessionID: "ses_new" } })
    assert.ok(fake.state.fleet.reloadTimer !== undefined)
    clearTimeout(fake.state.fleet.reloadTimer as any)
    fake.state.fleet.reloadTimer = undefined
    await tick()
  })
})
