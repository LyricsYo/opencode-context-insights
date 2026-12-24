import assert from "node:assert/strict"
import { describe, test } from "vitest"
import {
  browserDetailOf,
  browserDetailStatusOf,
  commandListRowOf,
  commandOutputOf,
  ensureBrowser,
  ensureBrowserDetails,
  ensureBrowserWarm,
  ensureChildren,
  ensureCommandList,
  ensureCommandOutput,
  ensureFileList,
  ensureFileOps,
  ensureFleet,
  ensureFleetDetail,
  ensureFleetMessagePages,
  ensureFleetModel,
  ensureHeaders,
  ensureSession,
  ensureSnapshot,
  ensureStepBrief,
  ensureToolScan,
  fetchAllMessages,
  fetchTail,
  fileListRowOf,
  fileOpsViewOf,
  fleetMessagePagesViewOf,
  fleetMessageRowOf,
  handleServerEvent,
  probeHost,
  reloadChildren,
  requestAnalysis,
  requestHeader,
  requestOverview,
  refreshSession,
  retryAnalysis,
  retryBrowser,
  retryBrowserDetail,
  retryCommandOutput,
  retryFleetDetail,
  retryListScans,
  retryFleetModel,
  retryHeader,
  retryStepBrief,
  retryToolScan,
  stepBriefStatusOf,
  stepBriefVersionOf,
} from "../../src/gui/data.ts"
import { MESSAGE_PAGE } from "../../src/gui/paging.ts"
import { bumpRevs, createState, datasetOf, memoryOf, type FleetModelRequest, type Runtime } from "../../src/gui/state.ts"
import { HOST_CONTRACT } from "../../src/shared/host.ts"
import { RPC_METHODS } from "../../src/shared/rpcContract.ts"
import { headerSummary, at } from "../shared/fixtures.ts"

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const tick = async () => {
  for (let i = 0; i < 12; i++) await sleep(0)
}
const waitFor = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 300 && !check(); attempt++) await sleep(5)
  assert.equal(check(), true)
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
  question: 0, delegation: 0, overhead: 0, wall: 0, active: 0, other: 0, ttftSteps: 0, steps: 0,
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
  const calls: Array<{ kind: string; method: string; path: string; body?: any; input?: any; directory?: string; server?: string }> = []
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
    async RequestAsync(method: string, path: string, body?: any, requestOptions?: any) {
      calls.push({ kind: "rest", method, path, body, server: requestOptions?.server })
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
        if (path.includes("type=user")) {
          const users = list.filter((message) => message?.type === "user")
          return { ok: true, status: 200, json: { data: users.slice().reverse(), cursor: {} }, text: "" }
        }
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
      calls.push({ kind: "rpc", method, path: rpcId, input, directory: rpcOptions?.directory, server: rpcOptions?.server })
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
        const prepend = input.mode === "prepend"
        if (reset) {
          session.messages = []
          session.index.clear()
          session.revision += 1
        }
        let changed = reset
        const fresh: any[] = []
        const freshIds = new Set<string>()
        for (const raw of Array.isArray(input.messages) ? input.messages : []) {
          if (raw === null || typeof raw !== "object" || typeof raw.id !== "string") continue
          const existing = session.index.get(raw.id)
          if (existing !== undefined) {
            if (JSON.stringify(session.messages[existing]) === JSON.stringify(raw)) continue
            session.messages[existing] = raw
            changed = true
            continue
          }
          if (prepend) {
            if (freshIds.has(raw.id)) continue
            freshIds.add(raw.id)
            fresh.push(raw)
          } else {
            session.index.set(raw.id, session.messages.length)
            session.messages.push(raw)
          }
          changed = true
        }
        if (fresh.length > 0) {
          session.messages = fresh.concat(session.messages)
          session.index.clear()
          for (let index = 0; index < session.messages.length; index++) session.index.set(session.messages[index].id, index)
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
        if (path.includes("order=desc")) return { data: [{ id: "a1", type: "assistant", content: [], time: { created: 2 } }], cursor: { next: "next-page" } }
        if (path.includes("cursor=next-page")) return { data: [{ id: "u1", type: "user", text: "hi", time: { created: 1 } }], cursor: {} }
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
    assert.ok(fake.calls.some((call) => call.kind === "rpc" && call.method === "ingest" && call.input.mode === "prepend"))
    assert.ok(fake.calls.some((call) => call.kind === "rest" && call.path.includes("/message?limit=50&order=desc")))
    assert.ok(fake.calls.some((call) => call.kind === "rpc" && call.method === "analyze"))
    assert.equal(ds.cache.trendBase, undefined, "Overview keeps only compact analysis and does not prewarm Details models")
    assert.equal(ds.cache.timingBase, undefined)
    memoryOf("ses_a").ui.view = "browser"
    ensureBrowserWarm(fake.rt, ds)
    assert.equal(ds.cache.detailsWarm, true)
    await tick()
    assert.equal(ds.cache.detailsWarm, false)
    assert.ok(ds.cache.trendBase !== undefined, "Details prewarms the trend model off the draw slice")
    assert.ok(ds.cache.timingBase !== undefined, "Details prewarms the timing model off the draw slice")
    // Second ensure does not start another history load or analysis.
    const before = fake.calls.length
    ensureSession(fake.rt, "ses_a", "local", "D:/repo")
    await tick()
    assert.equal(fake.calls.length, before)
  })

  test("loads Overview from the host SQLite fast path without REST history", async () => {
    const messages = [
      { id: "u1", type: "user", text: "hi", time: { created: 1 } },
      { id: "a1", type: "assistant", content: [], time: { created: 2, completed: 1002 } },
    ]
    let overviewCalls = 0
    const fake = fakeRuntime({
      rpc: (method) => {
        if (method !== "overview") return undefined
        overviewCalls += 1
        const host = fake.host.get("ses_fast")!
        const full = analysisPayload(host, 1)
        return {
          available: true,
          count: 2,
          revision: 1,
          tailIds: ["u1", "a1"],
          payload: {
            ...full,
            messageIds: [],
            steps: [],
            tokenSteps: [],
            stepTiming: [],
            events: [],
            compactions: [],
            tokenTurns: [],
            turnTiming: [],
            stepCount: 5,
            latestDoneId: "a1",
            latestStep: {
              id: "a1",
              at: 2,
              turn: 1,
              step: 1,
              prompt: 100,
              output: 10,
              reasoning: 0,
              cacheRead: 0,
              cacheWrite: 0,
              cost: 0.01,
              duration: 1000,
              agent: "build",
              afterCompaction: false,
            },
          },
        }
      },
    })
    fake.host.set("ses_fast", { messages, revision: 1, index: new Map([["u1", 0], ["a1", 1]]) })
    ensureSession(fake.rt, "ses_fast", "local", "D:/repo")
    const ds = fake.state.datasets.get("ses_fast")!
    await tick()
    assert.equal(ds.loaded, true)
    assert.equal(ds.overviewPending, false)
    assert.equal(ds.analysis, undefined)
    assert.equal(ds.overview?.stepCount, 5)
    assert.equal(ds.overview?.revision, 1)
    assert.ok(overviewCalls >= 1)
    assert.equal(fake.calls.filter((call) => call.kind === "rest" && call.path.includes("/message")).length, 0)
    assert.equal(fake.calls.filter((call) => call.kind === "rpc" && (call.method === "ingest" || call.method === "analyze")).length, 0)
    const { sessionBaseOf } = await import("../../src/gui/derive.ts")
    const base = sessionBaseOf(fake.rt, ds, "overview")
    assert.equal(base.stepCount, 5)
    assert.equal(base.latestDone?.id, "a1")

    // Live overview refreshes stay on the compact RPC while Details is not open.
    const callsBefore = overviewCalls
    ds.cache.overviewStamp = undefined
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.ok(overviewCalls > callsBefore)
    assert.equal(fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze").length, 0)

    // Opening Details requests the full chunked analysis from the already loaded host session.
    memoryOf("ses_fast").ui.view = "browser"
    ensureSession(fake.rt, "ses_fast", "local", "D:/repo")
    await tick()
    assert.equal((ds.analysis as any)?.revision, 1)
    assert.equal((ds.overview as any)?.steps.length, 0, "the stored overview payload remains compact")
    assert.equal(fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze").length, 1)
  })

  test("hydrates Details from the host transcript before falling back to REST", async () => {
    const messages = [
      { id: "u1", type: "user", text: "hi", time: { created: 1 } },
      { id: "a1", type: "assistant", content: [], time: { created: 2 } },
    ]
    const fake = fakeRuntime({
      rpc: (method) => {
        if (method !== "hydrate") return undefined
        return { available: true, count: 2, revision: 1, tailIds: ["u1", "a1"] }
      },
    })
    fake.host.set("ses_hydrate", { messages, revision: 1, index: new Map([["u1", 0], ["a1", 1]]) })
    memoryOf("ses_hydrate").ui.view = "browser"
    ensureSession(fake.rt, "ses_hydrate", "local", "D:/repo")
    const ds = fake.state.datasets.get("ses_hydrate")!
    await tick()
    assert.equal(ds.loaded, true)
    assert.equal(ds.revision, 1)
    assert.equal(ds.analysis?.messageCount, 2)
    assert.equal(fake.calls.filter((call) => call.kind === "rest" && call.path.includes("/message")).length, 0)
    assert.equal(fake.calls.filter((call) => call.kind === "rpc" && call.method === "ingest").length, 0)
    assert.ok(fake.calls.some((call) => call.kind === "rpc" && call.method === "hydrate"))
  })

  test("shows a partial analysis while older history pages are still loading", async () => {
    const page = (id: string, created: number) => ({ id, type: "assistant", content: [], time: { created } })
    const fake = fakeRuntime({
      pages: (path) => {
        if (path.includes("order=desc")) return { data: [page("m4", 4), page("m3", 3)], cursor: { next: "older-1" } }
        if (path.includes("cursor=older-1")) return { data: [page("m2", 2), page("m1", 1)], cursor: {} }
        return undefined
      },
    })
    let releaseOlder: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      releaseOlder = resolve
    })
    const original = fake.rt.services.Server.RequestAsync
    fake.rt.services.Server.RequestAsync = async (method: string, path: string, body?: any, options?: any) => {
      if (path.includes("cursor=older-1")) await gate
      return original(method, path, body, options)
    }
    memoryOf("ses_progress").ui.view = "browser"
    ensureSession(fake.rt, "ses_progress", "local", "D:/repo")
    const ds = fake.state.datasets.get("ses_progress")!
    const waitFor = async (check: () => boolean) => {
      for (let attempt = 0; attempt < 200 && !check(); attempt++) await sleep(5)
      assert.equal(check(), true)
    }
    await waitFor(() => ds.analysis !== undefined)
    assert.equal(ds.loadingHistory, true)
    assert.equal(ds.loaded, false)
    assert.equal(ds.cache.historyPartial, true)
    assert.equal(ds.analysis?.messageCount, 2, "the newest page is analyzed before older pages arrive")
    assert.deepEqual(ds.analysis?.messageIds, ["m3", "m4"])
    releaseOlder!()
    await waitFor(() => ds.loadingHistory === false && ds.loaded === true && ds.analysis?.messageCount === 4)
    assert.equal(ds.cache.historyPartial, false)
    assert.equal(ds.analysisFailed, false)
    assert.deepEqual(ds.analysis?.messageIds, ["m1", "m2", "m3", "m4"])
    assert.deepEqual(fake.host.get("ses_progress")?.messages.map((item: any) => item.id), ["m1", "m2", "m3", "m4"])
  })

  test("passes the user-message count to ingest so partial turn numbers stay anchored", async () => {
    const fake = fakeRuntime()
    fake.messages.set("ses_turns", [
      { id: "u1", type: "user", text: "one", time: { created: 1 } },
      { id: "a1", type: "assistant", content: [], time: { created: 2 } },
      { id: "u2", type: "user", text: "two", time: { created: 3 } },
      { id: "a2", type: "assistant", content: [], time: { created: 4 } },
    ])
    memoryOf("ses_turns").ui.view = "browser"
    ensureSession(fake.rt, "ses_turns", "local", "D:/repo")
    const ds = fake.state.datasets.get("ses_turns")!
    for (let attempt = 0; attempt < 200 && !(ds.loaded && ds.cache.historyPartial === false); attempt++) await sleep(5)
    assert.equal(ds.analysis?.messageCount, 4)
    const reset = fake.calls.find(
      (call) => call.kind === "rpc" && call.method === "ingest" && call.input.mode === "reset" && call.input.sessionID === "ses_turns",
    )
    assert.equal(reset?.input.turnTotal, 2)
    assert.ok(fake.calls.some((call) => call.kind === "rest" && call.path.includes("type=user")))
    assert.equal(ds.cache.historyPartial, false)
  })

  test("loads a partial tool scan while history is still streaming", async () => {
    const page = (id: string, created: number) => ({ id, type: "user", text: id, time: { created } })
    const fake = fakeRuntime({
      pages: (path) => {
        if (path.includes("type=user")) return { data: [page("m4", 4), page("m3", 3)], cursor: {} }
        if (path.includes("order=desc")) return { data: [page("m4", 4), page("m3", 3)], cursor: { next: "older-1" } }
        if (path.includes("cursor=older-1")) return { data: [page("m2", 2), page("m1", 1)], cursor: {} }
        return undefined
      },
    })
    let releaseOlder: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      releaseOlder = resolve
    })
    const original = fake.rt.services.Server.RequestAsync
    fake.rt.services.Server.RequestAsync = async (method: string, path: string, body?: any, options?: any) => {
      if (path.includes("cursor=older-1")) await gate
      return original(method, path, body, options)
    }
    const ds = datasetOf(fake.state, "ses_partial_scan", "local", "D:/repo")
    ds.cache.toolScanRequested = true
    memoryOf("ses_partial_scan").ui.view = "browser"
    ensureSession(fake.rt, "ses_partial_scan", "local", "D:/repo")
    await waitFor(() => {
      const calls = fake.calls.filter((call) => call.kind === "rpc" && call.method === "toolScan")
      return calls.length > 0 && calls[0].input.recent === 200 && ds.analysis !== undefined && ds.toolScan !== undefined && ds.toolScanPending !== true
    })
    assert.equal(ds.loadingHistory, true)
    assert.equal(ds.loaded, false)
    assert.equal(ds.toolScanFailed, false)
    assert.equal(ds.toolScan?.revision, ds.revision)
    assert.equal(ds.cache.toolScanPartial, true)
    releaseOlder!()
    await waitFor(() => ds.loadingHistory === false && ds.loaded === true && ds.analysis?.messageCount === 4 && ds.analysisPending !== true)
    ensureToolScan(fake.rt, ds)
    await waitFor(() => {
      const calls = fake.calls.filter((call) => call.kind === "rpc" && call.method === "toolScan")
      return calls.some((call) => call.input.recent === undefined && ds.cache.toolScanPartial === false && ds.toolScanPending !== true)
    })
    assert.equal(ds.toolScan?.revision, ds.revision)
    assert.equal(ds.toolScanFailed, false)
  })

  test("refreshes a partial scan on the same revision once history finishes", async () => {
    const fake = fakeRuntime()
    fake.host.set("ses_partial_same", { messages: [{ id: "u1", type: "user", text: "hi", time: { created: 1 } }], revision: 1, index: new Map([["u1", 0]]) })
    const ds = datasetOf(fake.state, "ses_partial_same", "local", "D:/repo")
    ds.revision = 1
    ds.loadingHistory = true
    ensureToolScan(fake.rt, ds)
    await waitFor(() => ds.toolScan !== undefined && ds.toolScanPending === false)
    assert.equal(ds.cache.toolScanPartial, true)
    assert.equal(fake.calls.filter((call) => call.kind === "rpc" && call.method === "toolScan").length, 1)
    ds.loadingHistory = false
    ensureToolScan(fake.rt, ds)
    await waitFor(() => ds.cache.toolScanPartial === false && ds.toolScanPending === false)
    const calls = fake.calls.filter((call) => call.kind === "rpc" && call.method === "toolScan")
    assert.equal(calls.length, 2)
    assert.equal(calls[1].input.recent, undefined)
  })

  test("keeps a ready step brief visible while refreshing it for a newer analysis", async () => {
    let calls = 0
    let payload: any = {
      inputs: [],
      response: [{ id: "a2", kind: "reply", preview: "first", text: "first", name: "Reply", tokens: 1, messageID: "a2" }],
    }
    const fake = fakeRuntime({
      rpc: (method) => {
        if (method !== "brief") return undefined
        calls += 1
        return { brief: payload }
      },
    })
    const ds = datasetOf(fake.state, "ses_brief_swr", "local", "D:/repo")
    ds.revision = 1
    ds.analysisVersion = 1
    assert.equal(ensureStepBrief(fake.rt, ds, "a2"), undefined)
    assert.equal(stepBriefStatusOf(ds, "a2"), "pending")
    await tick()
    const first = ensureStepBrief(fake.rt, ds, "a2")
    assert.equal(first?.response[0].preview, "first")
    assert.equal(stepBriefStatusOf(ds, "a2"), "ready")
    assert.equal(stepBriefVersionOf(ds, "a2"), 1)
    const firesAtReady = fake.fireCount
    const callsAtReady = calls
    // Transcript ingests while history streams do not invalidate the displayed analysis snapshot.
    ds.revision = 2
    assert.equal(ensureStepBrief(fake.rt, ds, "a2"), first)
    assert.equal(stepBriefStatusOf(ds, "a2"), "ready")
    await tick()
    assert.equal(calls, callsAtReady)
    // A newer analysis refreshes in the background and keeps the same rendered content on equal payloads.
    ds.analysisVersion = 2
    assert.equal(ensureStepBrief(fake.rt, ds, "a2"), first)
    assert.equal(stepBriefStatusOf(ds, "a2"), "ready")
    await tick()
    assert.equal(calls, callsAtReady + 1)
    assert.equal(stepBriefVersionOf(ds, "a2"), 1)
    assert.equal(fake.fireCount, firesAtReady)
    // Changed content advances the version and fires once.
    payload = {
      inputs: [],
      response: [{ id: "a2", kind: "reply", preview: "changed", text: "changed", name: "Reply", tokens: 1, messageID: "a2" }],
    }
    ds.analysisVersion = 3
    assert.equal(ensureStepBrief(fake.rt, ds, "a2")?.response[0].preview, "first")
    await tick()
    assert.equal(ensureStepBrief(fake.rt, ds, "a2")?.response[0].preview, "changed")
    assert.equal(stepBriefVersionOf(ds, "a2"), 2)
    assert.ok(fake.fireCount > firesAtReady)
  })

  test("pauses history ingest while a chunked partial analysis is in flight", async () => {
    const page = (id: string, created: number) => ({ id, type: "assistant", content: [], time: { created } })
    let olderStartedWithAnalysis = false
    const fake = fakeRuntime({
      pages: (path) => {
        if (path.includes("order=desc")) return { data: [page("m4", 4), page("m3", 3)], cursor: { next: "older-1" } }
        if (path.includes("cursor=older-1")) {
          const ds = fake.state.datasets.get("ses_order")
          if (ds?.analysis !== undefined) olderStartedWithAnalysis = true
          return { data: [page("m2", 2), page("m1", 1)], cursor: {} }
        }
        return undefined
      },
    })
    const original = fake.rt.services.Server.RpcAsync
    fake.rt.services.Server.RpcAsync = async (id: string, method: string, input: any, options: any) => {
      if (method !== "analyze") return original(id, method, input, options)
      const host = fake.host.get(input.sessionID)!
      const revision = host.revision
      const key = `key-${revision}`
      if (input.part === "core") {
        return {
          ok: true,
          status: 200,
          text: "",
          json: {
            output: {
              ...analysisPayload(host, 1),
              steps: [],
              tokenSteps: [],
              stepTiming: [],
              chunked: true,
              key,
            },
          },
        }
      }
      if (input.key !== key) {
        return { ok: true, status: 200, text: "", json: { output: { chunked: true, stale: true, key, revision } } }
      }
      return {
        ok: true,
        status: 200,
        text: "",
        json: { output: { chunked: true, key, revision, part: input.part, offset: 0, rowCount: 0, rows: [] } },
      }
    }
    memoryOf("ses_order").ui.view = "browser"
    ensureSession(fake.rt, "ses_order", "local", "D:/repo")
    const ds = fake.state.datasets.get("ses_order")!
    for (let attempt = 0; attempt < 200 && !(ds.loaded && ds.analysis?.messageCount === 4); attempt++) await sleep(5)
    assert.equal(olderStartedWithAnalysis, true, "the older page waits until the partial analysis has committed")
    assert.deepEqual(ds.analysis?.messageIds, ["m1", "m2", "m3", "m4"])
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

  test("pages live tail back until it overlaps a known message", async () => {
    const tailPaths: string[] = []
    const message = (id: string) => ({ id, type: "assistant", content: [], time: { created: 1 } })
    const fake = fakeRuntime({
      pages: (path) => {
        if (!path.includes("/message")) return undefined
        if (!path.includes("limit=20")) return undefined
        if (tailPaths[tailPaths.length - 1] !== path) tailPaths.push(path)
        if (path.includes("limit=20&order=desc")) {
          return { data: [message("m4"), message("m3")], cursor: { next: "older-1" } }
        }
        if (path.includes("cursor=older-1")) {
          return { data: [message("m2"), message("m1")], cursor: { next: "older-2" } }
        }
        return undefined
      },
    })
    const ds = datasetOf(fake.state, "ses_tail", "local", "D:/repo")
    fake.messages.set("ses_tail", [message("m1"), message("m2")])
    assert.equal(await fetchAllMessages(fake.rt, ds), true)
    assert.equal(await fetchTail(fake.rt, ds), true)
    assert.equal(tailPaths.length, 2)
    assert.ok(tailPaths[0].includes("/message?limit=20&order=desc"))
    assert.ok(tailPaths[1].includes("cursor=older-1") && tailPaths[1].includes("limit=20"))
    assert.equal(ds.messageCount, 4)
    const upsert = fake.calls.filter((call) => call.kind === "rpc" && call.method === "ingest" && call.input.mode === "upsert")
    const last = upsert[upsert.length - 1]
    assert.deepEqual(
      last.input.messages.map((item: any) => item.id),
      ["m1", "m2", "m3", "m4"],
    )
  })

  test("reassembles chunked analyze responses and retries a stale snapshot", async () => {
    const parts = {
      steps: [{ id: "s1" }, { id: "s2" }, { id: "s3" }],
      tokenSteps: [{ id: "t1" }, { id: "t2" }],
      stepTiming: [{ id: "tm1" }],
    }
    const base = analysisPayload({ messages: [], revision: 1, index: new Map() } as any, 1)
    let phase = 0
    const fake = fakeRuntime({
      rpc: (method, input) => {
        if (method !== "analyze") return undefined
        if (input.part === "core") {
          return {
            ...base,
            steps: [],
            tokenSteps: [],
            stepTiming: [],
            chunked: true,
            key: phase === 0 ? "analysis-old" : "analysis-new",
          }
        }
        if (input.part === "steps" && (input.offset ?? 0) === 0 && phase === 0) {
          phase = 1
          return { chunked: true, stale: true, key: "analysis-new", revision: 1 }
        }
        const part = input.part as keyof typeof parts
        if (parts[part] === undefined) return { ...base }
        const offset = typeof input.offset === "number" ? input.offset : 0
        const rows = parts[part].slice(offset, offset + 2)
        return {
          chunked: true,
          key: input.key,
          revision: 1,
          part: input.part,
          offset,
          rowCount: parts[part].length,
          rows,
        }
      },
    })
    const ds = datasetOf(fake.state, "ses_chunked", "local", "D:/repo")
    ds.loaded = true
    ds.revision = 1
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(phase, 1)
    assert.equal(ds.analysisFailed, false)
    assert.deepEqual(ds.analysis?.steps, parts.steps)
    assert.deepEqual(ds.analysis?.tokenSteps, parts.tokenSteps)
    assert.deepEqual(ds.analysis?.stepTiming, parts.stepTiming)
    assert.equal(ds.analysis?.messageCount, base.messageCount)
    assert.equal((ds.analysis as any)?.chunked, undefined)
    assert.equal((ds.analysis as any)?.key, undefined)
    const analyzeCalls = fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze")
    const cores = analyzeCalls.filter((call) => call.input.part === "core")
    assert.equal(cores.length, 2)
    assert.deepEqual(cores[0].input.children, [])
    const retriedSteps = analyzeCalls.filter((call) => call.input.part === "steps" && call.input.key === "analysis-new")
    assert.deepEqual(
      retriedSteps.map((call) => call.input.offset),
      [0, 2],
    )
  })

  test("reassembles chunked tool scans and retries a stale snapshot", async () => {
    const command = (id: string, atValue: number) => ({
      id,
      messageID: "a1",
      at: atValue,
      command: "echo hi",
      preview: "echo hi",
      tool: "bash",
      nested: false,
      status: "completed",
      exit: 0,
      duration: 100,
      background: false,
      truncated: false,
      program: "echo",
      programs: ["echo"],
      lines: 1,
      heredoc: false,
      inline: false,
      output: "",
      outChars: 0,
      outLines: 0,
    })
    const file = (path: string) => ({
      path,
      reads: 1,
      writes: 0,
      searches: 0,
      additions: 0,
      deletions: 0,
      opsCount: 1,
      lines: 0,
      latestAt: 1,
      ops: [{ id: `op-${path}`, messageID: "a1", at: 1, kind: "read", path, tool: "read", additions: 0, deletions: 0, status: "completed" }],
    })
    const commands = [command("c1", 1), command("c2", 2)]
    const files = [file("src/a.ts"), file("src/b.ts")]
    const commandSummary = { runs: 2, failed: 0, totalMs: 200, background: 0, programs: [{ name: "echo", count: 2 }] }
    let phase = 0
    let staleCalls = 0
    const fake = fakeRuntime({
      rpc: (method, input) => {
        if (method !== "toolScan") return undefined
        if (input.part === "core") {
          return {
            revision: 1,
            commands: [],
            files: [],
            commandSummary,
            chunked: true,
            key: phase === 0 ? "scan-old" : "scan-new",
          }
        }
        if (input.part === "commands" && phase === 0) {
          phase = 1
          staleCalls += 1
          return { chunked: true, stale: true, key: "scan-new", revision: 1 }
        }
        const source = input.part === "commands" ? commands : input.part === "files" ? files : []
        const offset = typeof input.offset === "number" ? input.offset : 0
        const rows = source.slice(offset, offset + 1)
        return {
          chunked: true,
          key: input.key,
          revision: 1,
          part: input.part,
          offset,
          rowCount: source.length,
          rows,
        }
      },
    })
    const ds = datasetOf(fake.state, "ses_scan", "local", "D:/repo")
    ds.loaded = true
    ds.revision = 1
    ensureToolScan(fake.rt, ds)
    await waitFor(() => ds.toolScan !== undefined && ds.toolScanPending === false)
    assert.equal(phase, 1)
    assert.equal(staleCalls, 1)
    assert.equal(ds.toolScanFailed, false)
    assert.equal(ds.toolScan?.revision, 1)
    assert.deepEqual(ds.toolScan?.commands, commands)
    assert.deepEqual(ds.toolScan?.files, files)
    assert.deepEqual(ds.toolScan?.commandSummary, commandSummary)
    const scanCalls = fake.calls.filter((call) => call.kind === "rpc" && call.method === "toolScan")
    const cores = scanCalls.filter((call) => call.input.part === "core")
    assert.equal(cores.length, 2)
    const retriedCommands = scanCalls.filter((call) => call.input.part === "commands" && call.input.key === "scan-new")
    assert.deepEqual(
      retriedCommands.map((call) => call.input.offset),
      [0, 1],
    )
    const retriedFiles = scanCalls.filter((call) => call.input.part === "files" && call.input.key === "scan-new")
    assert.deepEqual(
      retriedFiles.map((call) => call.input.offset),
      [0, 1],
    )
  })

  test("stops retrying a tool scan that stays stale", async () => {
    let cores = 0
    const fake = fakeRuntime({
      rpc: (method, input) => {
        if (method !== "toolScan") return undefined
        if (input.part === "core") {
          cores += 1
          return { revision: 1, commands: [], files: [], chunked: true, key: `scan-${cores}` }
        }
        return { chunked: true, stale: true, key: "scan-new", revision: 1 }
      },
    })
    const ds = datasetOf(fake.state, "ses_scan_stale", "local", "D:/repo")
    ds.loaded = true
    ds.revision = 1
    ensureToolScan(fake.rt, ds)
    await waitFor(() => ds.toolScanFailed === true && ds.toolScanPending === false)
    assert.equal(cores, 3)
    assert.equal(ds.toolScanFailed, true)
    assert.equal(ds.toolScan, undefined)
  })

  test("retries a transient tool scan failure instead of failing the files and commands sections", async () => {
    let failedOnce = false
    const fake = fakeRuntime({
      fail: (method) => {
        if (method !== "toolScan" || failedOnce) return false
        failedOnce = true
        return true
      },
    })
    fake.host.set("ses_scan_retry", { messages: [], revision: 1, index: new Map() })
    const ds = datasetOf(fake.state, "ses_scan_retry", "local", "D:/repo")
    ds.revision = 1
    ensureToolScan(fake.rt, ds)
    assert.equal(ds.toolScanPending, true)
    assert.equal(ds.toolScanFailed, false)
    await waitFor(() => ds.toolScan !== undefined && ds.toolScanPending === false)
    assert.equal(ds.toolScanFailed, false)
    assert.equal(ds.toolScan?.revision, 1)
    assert.equal(fake.calls.filter((call) => call.kind === "rpc" && call.method === "toolScan").length, 2)
  })

  test("adopts a newer host revision from toolScan and refreshes the analysis", async () => {
    const fake = fakeRuntime()
    fake.host.set("ses_scan_ahead", {
      messages: [{ id: "u1", type: "user", text: "hi", time: { created: 1 } }],
      revision: 2,
      index: new Map([["u1", 0]]),
    })
    const ds = datasetOf(fake.state, "ses_scan_ahead", "local", "D:/repo")
    ds.revision = 1
    ensureToolScan(fake.rt, ds)
    await waitFor(() => ds.toolScan !== undefined && ds.analysis?.revision === 2 && ds.toolScanPending === false)
    assert.equal(ds.revision, 2)
    assert.equal(ds.toolScanFailed, false)
    assert.equal(ds.toolScan?.revision, 2)
    assert.equal(ds.analysis?.messageCount, 1)
  })

  test("ignores an out-of-order ingest reply that would regress the dataset revision", async () => {
    const fake = fakeRuntime({
      pages: (path) => {
        if (path.includes("order=desc")) {
          return { data: [{ id: "m2", type: "user", text: "two", time: { created: 2 } }], cursor: { next: "older" } }
        }
        if (path.includes("cursor=older")) {
          return { data: [{ id: "m1", type: "user", text: "one", time: { created: 1 } }], cursor: {} }
        }
        return undefined
      },
      rpc: (method, input) => {
        if (method !== "ingest") return undefined
        return input.mode === "reset" ? { revision: 5, count: 1 } : { revision: 4, count: 2 }
      },
    })
    const ds = datasetOf(fake.state, "ses_reorder", "local", "D:/repo")
    assert.equal(await fetchAllMessages(fake.rt, ds), true)
    assert.equal(ds.revision, 5)
    assert.equal(ds.messageCount, 1)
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

  test("targets the session's server for host probes, prices and requests", async () => {
    const fake = fakeRuntime()
    ensureSession(fake.rt, "ses_remote", "https://remote.example/", "D:/repo")
    await tick()
    const host = (method: string) => fake.calls.find((call) => call.kind === "rpc" && call.method === method)
    assert.equal(host("hello")?.server, "https://remote.example/")
    assert.equal(host("prices")?.server, "https://remote.example/")
    assert.equal(host("analyze")?.server, "https://remote.example/")
    const info = fake.calls.find((call) => call.kind === "rest" && call.path === "/api/session/ses_remote")
    assert.equal(info?.server, "https://remote.example/")
    assert.equal(fake.state.hostServerId, "https://remote.example/")
  })

  test("handles a missing host probe and missing prices", async () => {
    const fake = fakeRuntime({ fail: (_method, path) => path === "rpc" })
    probeHost(fake.rt, "local")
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
    const dataRev = fake.state.rev.data
    requestHeader(fake.rt, ds, at(10))
    assert.equal(ds.headerLoading, true)
    await tick()
    assert.equal(ds.headerLoading, false)
    assert.ok(ds.header !== null && ds.header !== undefined)
    assert.equal(fake.state.rev.data, dataRev)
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

  test("keeps the last fleet detail visible while a newer revision loads", async () => {
    const fake = fakeRuntime()
    assert.equal(ensureFleetDetail(fake.rt, "ses_fd", "ses_fd|r1", "local", "D:/repo"), undefined)
    await tick()
    const first = ensureFleetDetail(fake.rt, "ses_fd", "ses_fd|r1", "local", "D:/repo")
    assert.ok(first !== undefined)
    const stale = ensureFleetDetail(fake.rt, "ses_fd", "ses_fd|r2", "local", "D:/repo")
    assert.equal(stale, first, "the previous detail stays mounted while the next revision loads")
    assert.equal(fake.state.fleetDetailPending.has("ses_fd|r2"), true)
    await tick()
    const next = ensureFleetDetail(fake.rt, "ses_fd", "ses_fd|r2", "local", "D:/repo")
    assert.ok(next !== undefined && next !== first)
    assert.equal(fake.state.fleetDetailCache.has("ses_fd|r1"), false, "older snapshots of the same session are evicted")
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
    assert.equal(fake.calls.some((call) => call.method === "analyze" || (call.kind === "rest" && call.path.includes("/message?limit=20"))), false)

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

  test("does not repaint visible Details or Fleet for usage and snapshot updates", async () => {
    const fake = fakeRuntime()
    const ds = datasetOf(fake.state, "ses_use", "local", "D:/repo")
    ds.info = {
      id: "ses_use",
      title: "session",
      agent: "build",
      cost: 1,
      tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    const bumps: string[] = []
    ;(fake.rt as any).bump = (key: string) => {
      bumps.push(key)
      bumpRevs(fake.state, key as never)
      fake.rt.fire()
    }
    ;(fake.rt as any).activeSessionId = "ses_use"
    memoryOf("ses_use").ui.view = "browser"
    const tokens = { input: 2, output: 3, reasoning: 0, cache: { read: 0, write: 0 } }
    handleServerEvent(fake.rt, { type: "session.usage.updated", data: { sessionID: "ses_use", cost: 2, tokens } })
    assert.equal(ds.info.cost, 2)
    assert.deepEqual(ds.info.tokens, tokens)
    assert.deepEqual(bumps, [], "Details does not show cost/tokens, so no repaint is needed")
    memoryOf("ses_use").ui.view = "fleet"
    handleServerEvent(fake.rt, { type: "session.usage.updated", data: { sessionID: "ses_use", cost: 3, tokens } })
    assert.equal(ds.info.cost, 3)
    assert.deepEqual(bumps, [], "Fleet picks up usage from its next step/tail model refresh")
    memoryOf("ses_use").ui.view = "overview"
    handleServerEvent(fake.rt, { type: "session.usage.updated", data: { sessionID: "ses_use", cost: 4, tokens } })
    assert.equal(ds.info.cost, 4)
    assert.deepEqual(bumps, ["data"], "Overview still refreshes its cost and token stats")

    bumps.length = 0
    for (const view of ["browser", "fleet"] as const) {
      memoryOf("ses_use").ui.view = view
      ensureSnapshot(fake.rt, ds)
      await tick()
      assert.deepEqual(bumps, [], `snapshot completion does not repaint ${view}`)
    }
    memoryOf("ses_use").ui.view = "overview"
    ensureSnapshot(fake.rt, ds)
    await tick()
    assert.deepEqual(bumps, ["data"], "Overview still repaints when its snapshot arrives")
  })

  test("stages background analysis warmup while Details stays visible", async () => {
    const fake = fakeRuntime()
    fake.messages.set("ses_stage", [{ id: "u1", type: "user", text: "hi", time: { created: 1 } }])
    ensureSession(fake.rt, "ses_stage", "local", "D:/repo")
    await tick()
    const ds = fake.state.datasets.get("ses_stage")!
    const ui = memoryOf("ses_stage").ui
    ui.view = "browser"
    ds.cache.detailsShown = true
    ds.cache.trendBase = { key: "old-trend", value: "old" }
    ds.cache.timingBase = { key: "old-timing", value: "old" }
    ds.cache.chartLinks = { key: "old-links", value: "old" }
    fake.messages.set("ses_stage", [
      { id: "u1", type: "user", text: "hi", time: { created: 1 } },
      { id: "a1", type: "assistant", content: [], time: { created: 2 } },
    ])
    assert.equal(await fetchTail(fake.rt, ds), true)
    const oldAnalysis = ds.analysis
    requestAnalysis(fake.rt, ds)
    for (let index = 0; index < 8; index++) await Promise.resolve()
    assert.equal(ds.analysis, oldAnalysis, "new analysis waits for its chart models")
    assert.notEqual(ds.cache.detailsWarm, true, "Details never falls back to the loading card")
    assert.equal(ds.cache.trendBase.value, "old")
    await tick()
    assert.notEqual(ds.analysis, oldAnalysis)
    assert.notEqual(ds.cache.detailsWarm, true)
    assert.notEqual(ds.cache.trendBase.value, "old")
    assert.ok(String(ds.cache.trendBase.key).includes(String(ds.analysisVersion)))
  })

  test("skips tail refresh for unloaded, failed or disposed datasets", async () => {
    const unloaded = fakeRuntime()
    const idle = datasetOf(unloaded.state, "ses_idle", "local", "D:/repo")
    handleServerEvent(unloaded.rt, { type: "session.step.ended", data: { sessionID: "ses_idle" } })
    await sleep(200)
    await tick()
    assert.equal(idle.timers.structureTail, undefined)
    assert.equal(unloaded.calls.some((call) => call.method === "analyze" || (call.kind === "rest" && call.path.includes("/message?limit=20"))), false)

    const failed = fakeRuntime({ fail: (method, path) => method === "GET" && path.includes("/message?limit=20") })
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
    const dataRev = fake.state.rev.data
    ensureToolScan(fake.rt, ds)
    await tick()
    assert.equal(ds.toolScan?.revision, ds.revision)
    assert.equal(fake.state.rev.data, dataRev)
    assert.ok((ds.cache.detailsRevs.files as number) > 0)
    assert.ok((ds.cache.detailsRevs.commands as number) > 0)
    const scopeInput = { sessionID: "ses_lazy", includeStep: true, headerState: "pending" as const }
    const first = ensureBrowser(fake.rt, ds, "main", { ...scopeInput, flat: true, query: "hi" }, "key-1", "scope-1")
    assert.equal(first.data, undefined)
    assert.equal(first.exact, false)
    await tick()
    const second = ensureBrowser(fake.rt, ds, "main", { ...scopeInput, flat: true, query: "hi" }, "key-1", "scope-1")
    assert.equal(second.exact, true)
    assert.deepEqual(second.data, { groups: [] })
    // A new transcript revision reuses the previous rows until the host answers.
    const staleInput = { ...scopeInput, flat: true, query: "hi" }
    ds.revision = 2
    const stale = ensureBrowser(fake.rt, ds, "main", staleInput, "key-2", "scope-2")
    assert.equal(stale.pending, true)
    assert.equal(stale.exact, false)
    assert.deepEqual(stale.data, { groups: [] })
    await tick()
    assert.equal(ensureBrowser(fake.rt, ds, "main", staleInput, "key-2", "scope-2").exact, true)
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

describe("paged host lists", () => {
  test("loads file, command, op and fleet message pages on demand and retries", async () => {
    const fileRows = Array.from({ length: 120 }, (_, index) => ({
      path: `src/f${index}.ts`,
      reads: 1,
      writes: 0,
      searches: 0,
      additions: 0,
      deletions: 0,
      opsCount: 1,
      lines: 0,
      latestAt: 100 - index,
      ops: [],
    }))
    const commandRows = Array.from({ length: 120 }, (_, index) => ({
      id: `cmd_${index}`,
      messageID: "a1",
      at: 100 - index,
      command: `npm run ${index}`,
      preview: `npm run ${index}`,
      tool: "bash",
      nested: false,
      status: "completed",
      duration: index,
      background: false,
      truncated: false,
      timeoutMs: 1000,
      program: "npm",
      programs: ["npm"],
      lines: 1,
      heredoc: false,
      inline: false,
      output: "",
      outChars: 0,
      outLines: 0,
    }))
    const fleetRows = Array.from({ length: 120 }, (_, index) => ({
      id: `row_${index}`,
      kind: "user",
      text: `message ${index}`,
      at: 1000 - index,
    }))
    const opRows = (path: string) =>
      Array.from({ length: 120 }, (_, index) => ({
        id: `op_${index}`,
        messageID: "a1",
        at: 1000 - index,
        kind: "write",
        path,
        tool: "write",
        additions: 1,
        deletions: 0,
        status: "completed",
      }))
    let failPaged = false
    const fake = fakeRuntime({
      rpc: (method, input) => {
        if (method === "fileList") {
          if (failPaged) return {}
          const offset = Number(input.offset) || 0
          return {
            revision: 1,
            groupCount: fileRows.length,
            kindCounts: {
              all: { files: fileRows.length, ops: fileRows.length },
              read: { files: fileRows.length, ops: fileRows.length },
              write: { files: 0, ops: 0 },
              search: { files: 0, ops: 0 },
              image: { files: 0, ops: 0 },
            },
            total: fileRows.length,
            added: 0,
            removed: 0,
            offset,
            rows: fileRows.slice(offset, offset + 50),
          }
        }
        if (method === "commandList") {
          if (failPaged) return {}
          const offset = Number(input.offset) || 0
          return {
            revision: 1,
            summary: { runs: 120, failed: 0, totalMs: 0, background: 0, programs: [{ name: "npm", count: 120 }] },
            counts: { all: 120, failed: 0, slow: 0, background: 0 },
            total: 120,
            offset,
            rows: commandRows.slice(offset, offset + 50),
            ...(input.program === "npm" ? { effectiveProgram: "npm" } : {}),
          }
        }
        if (method === "fileOps") {
          if (failPaged) return {}
          const rows = opRows(input.path)
          const offset = Number(input.offset) || 0
          const limit = Number(input.limit) || 50
          return { revision: 1, total: rows.length, offset, rows: rows.slice(offset, offset + limit) }
        }
        if (method === "fleetDetail") {
          if (failPaged) return {}
          const offset = Number(input.offset) || 0
          const limit = Number(input.limit) || MESSAGE_PAGE
          return {
            detail: {
              sessionID: input.sessionID,
              steps: 1,
              rows: fleetRows.slice(offset, offset + limit),
              rowCount: fleetRows.length,
              offset,
            },
          }
        }
        return undefined
      },
    })
    const ds = datasetOf(fake.state, "ses_paged", "local", "D:/repo")
    ds.revision = 1
    ds.directory = "D:/repo"
    ds.loaded = true

    const fileQuery = { query: "", filter: "all" as const, sort: "count" as const }
    const filePending = ensureFileList(fake.rt, ds, fileQuery, { first: 0, last: 0 })
    assert.equal(filePending.pending, true)
    assert.equal(filePending.meta, undefined)
    await tick()
    const fileFirst = ensureFileList(fake.rt, ds, fileQuery, { first: 0, last: 0 })
    assert.equal(fileFirst.pending, false)
    assert.equal(fileFirst.meta?.total, 120)
    assert.equal(fileListRowOf(fileFirst, 0)?.path, "src/f0.ts")
    const fileCalls = () => fake.calls.filter((call) => call.kind === "rpc" && call.method === "fileList")
    assert.equal(fileCalls().length, 1)
    assert.equal(fileCalls()[0].input.offset, 0)
    assert.equal(fileCalls()[0].input.limit, 50)
    ensureFileList(fake.rt, ds, fileQuery, { first: 0, last: 0 })
    assert.equal(fileCalls().length, 1, "cached file pages are not re-requested")
    ensureFileList(fake.rt, ds, fileQuery, { first: 100, last: 100 })
    await tick()
    const filePage2 = ensureFileList(fake.rt, ds, fileQuery, { first: 100, last: 100 })
    assert.equal(fileCalls().length, 2)
    assert.equal(fileCalls()[1].input.offset, 100)
    assert.equal(fileListRowOf(filePage2, 100)?.path, "src/f100.ts")
    assert.equal(fileListRowOf(filePage2, 0), undefined, "distant pages are evicted")

    ds.loadingHistory = true
    ensureFileList(fake.rt, ds, fileQuery, { first: 0, last: 0 })
    await tick()
    assert.equal(fileCalls().at(-1)?.input.recent, 200, "partial history uses the recent scan window")
    ds.loadingHistory = false

    const commandQuery = {
      filter: "all" as const,
      sort: "latest" as const,
      query: "",
      program: "npm",
    }
    const commandPending = ensureCommandList(fake.rt, ds, commandQuery, { first: 0, last: 0 })
    assert.equal(commandPending.pending, true)
    await tick()
    const commandFirst = ensureCommandList(fake.rt, ds, commandQuery, { first: 0, last: 0 })
    assert.equal(commandFirst.meta?.effectiveProgram, "npm")
    assert.equal(commandListRowOf(commandFirst, 0)?.id, "cmd_0")
    const commandCalls = () => fake.calls.filter((call) => call.kind === "rpc" && call.method === "commandList")
    assert.equal(commandCalls().length, 1)
    assert.equal(commandCalls()[0].input.program, "npm")
    ensureCommandList(fake.rt, ds, commandQuery, { first: 0, last: 0 })
    assert.equal(commandCalls().length, 1)
    ensureCommandList(fake.rt, ds, commandQuery, { first: 60, last: 60 })
    await tick()
    const commandPage1 = ensureCommandList(fake.rt, ds, commandQuery, { first: 60, last: 60 })
    assert.equal(commandCalls().length, 2)
    assert.equal(commandCalls()[1].input.offset, 50)
    assert.equal(commandListRowOf(commandPage1, 60)?.id, "cmd_60")
    assert.equal(commandListRowOf(commandPage1, 0)?.id, "cmd_0", "adjacent page stays cached")
    ensureCommandList(fake.rt, ds, commandQuery, { first: 110, last: 110 })
    await tick()
    const commandPage2 = ensureCommandList(fake.rt, ds, commandQuery, { first: 110, last: 110 })
    assert.equal(commandCalls().length, 3)
    assert.equal(commandCalls()[2].input.offset, 100)
    assert.equal(commandListRowOf(commandPage2, 110)?.id, "cmd_110")
    assert.equal(commandListRowOf(commandPage2, 0), undefined, "distant pages are evicted")

    const opsFirst = ensureFileOps(fake.rt, ds, { path: "src/f0.ts", limit: 50 })
    assert.equal(opsFirst.pending, true)
    assert.equal(opsFirst.loaded, false)
    await tick()
    const opsLoaded = ensureFileOps(fake.rt, ds, { path: "src/f0.ts", limit: 50 })
    assert.equal(opsLoaded.loaded, true)
    assert.equal(opsLoaded.rows.length, 50)
    assert.equal(opsLoaded.total, 120)
    assert.equal(fileOpsViewOf(ds, "src/f0.ts", undefined, 50).loaded, true)
    const opsCalls = () => fake.calls.filter((call) => call.kind === "rpc" && call.method === "fileOps")
    assert.equal(opsCalls().length, 1)
    ensureFileOps(fake.rt, ds, { path: "src/f0.ts", limit: 50 })
    assert.equal(opsCalls().length, 1)
    ensureFileOps(fake.rt, ds, { path: "src/f0.ts", limit: 100 })
    await tick()
    const opsMore = ensureFileOps(fake.rt, ds, { path: "src/f0.ts", limit: 100 })
    assert.equal(opsCalls().length, 2)
    assert.equal(opsCalls()[1].input.limit, 100)
    assert.equal(opsMore.rows.length, 100)

    // Failures flag the list and explicit retry clears the failed cache.
    failPaged = true
    ds.cache.fileList = undefined
    ensureFileList(fake.rt, ds, fileQuery, { first: 0, last: 0 })
    await tick()
    const failedFiles = ensureFileList(fake.rt, ds, fileQuery, { first: 0, last: 0 })
    assert.equal(failedFiles.failed, true)
    assert.equal(ds.toolScanFailed, true)
    retryListScans(fake.rt, ds)
    assert.equal(ds.toolScanFailed, false)
    assert.equal(ds.cache.fileList, undefined)
    failPaged = false
    ensureFileList(fake.rt, ds, fileQuery, { first: 0, last: 0 })
    await tick()
    assert.equal(ensureFileList(fake.rt, ds, fileQuery, { first: 0, last: 0 }).failed, false)

    assert.equal(ensureFleetDetail(fake.rt, "ses_paged", "ses_paged|r1", "local", "D:/repo"), undefined)
    await tick()
    const detail = fake.state.fleetDetailCache.get("ses_paged|r1")
    assert.equal(detail?.rows.length, 0, "paged fleet detail keeps metadata only in the detail cache")
    assert.equal(detail?.rowCount, 120)
    assert.equal(detail?.offset, 0)
    const fleetCalls = () => fake.calls.filter((call) => call.kind === "rpc" && call.method === "fleetDetail" && call.input.offset !== undefined)
    assert.equal(fleetCalls()[0].input.limit, MESSAGE_PAGE)
    let pagesView = fleetMessagePagesViewOf(fake.state, "ses_paged|r1")
    assert.equal(pagesView?.loaded, MESSAGE_PAGE)
    assert.equal(fleetMessageRowOf(pagesView, MESSAGE_PAGE, 0)?.id, "row_0")
    ensureFleetMessagePages(fake.rt, "ses_paged", "ses_paged|r1", { first: 30, last: 30 }, "local", "D:/repo")
    await tick()
    pagesView = fleetMessagePagesViewOf(fake.state, "ses_paged|r1")
    assert.equal(fleetMessageRowOf(pagesView, MESSAGE_PAGE, 30)?.id, "row_30")
    assert.equal(fleetMessageRowOf(pagesView, MESSAGE_PAGE, 0)?.id, "row_0", "adjacent transcript page stays cached")
    ensureFleetMessagePages(fake.rt, "ses_paged", "ses_paged|r1", { first: 50, last: 50 }, "local", "D:/repo")
    await tick()
    pagesView = fleetMessagePagesViewOf(fake.state, "ses_paged|r1")
    assert.equal(fleetMessageRowOf(pagesView, MESSAGE_PAGE, 50)?.id, "row_50")
    assert.equal(fleetMessageRowOf(pagesView, MESSAGE_PAGE, 30)?.id, "row_30", "previous adjacent page stays cached")
    assert.equal(fleetMessageRowOf(pagesView, MESSAGE_PAGE, 0), undefined, "distant transcript pages are dropped")
    assert.equal(pagesView?.loaded, MESSAGE_PAGE * 2)
    const fleetPageCalls = fleetCalls().map((call) => call.input.offset)
    assert.ok(fleetPageCalls.includes(0))
    assert.ok(fleetPageCalls.includes(MESSAGE_PAGE))
    assert.ok(fleetPageCalls.includes(MESSAGE_PAGE * 2))

    // A failed fleet page can be retried through the inspector retry.
    failPaged = true
    fake.state.fleetMessagePages.get("ses_paged|r1")?.pages.delete(1)
    ensureFleetMessagePages(fake.rt, "ses_paged", "ses_paged|r1", { first: 30, last: 30 }, "local", "D:/repo")
    await tick()
    assert.equal(fleetMessagePagesViewOf(fake.state, "ses_paged|r1")?.failed, true)
    failPaged = false
    retryFleetDetail(fake.rt, "ses_paged|r1")
    assert.equal(fleetMessagePagesViewOf(fake.state, "ses_paged|r1"), undefined)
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

  test("keeps a live session usable when analysis arrives a revision behind", async () => {
    let revision = 1
    let analyzeCalls = 0
    const fake = fakeRuntime({
      rpc: (method) => {
        if (method !== "analyze") return undefined
        analyzeCalls += 1
        const payload = analysisPayload({ messages: [], revision, index: new Map() } as any, 1)
        return { ...payload, revision }
      },
    })
    const ds = datasetOf(fake.state, "ses_live_analysis", "local", "D:/repo")
    ds.loaded = true
    ds.revision = 2
    memoryOf(ds.id).ui.view = "browser"
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(analyzeCalls, 1)
    assert.equal(ds.analysis?.revision, 1)
    assert.equal(ds.analysisFailed, false)
    assert.equal(ds.revision, 2)
    revision = 2
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(analyzeCalls, 2)
    assert.equal(ds.analysis?.revision, 2)
    assert.equal(ds.analysisFailed, false)
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(analyzeCalls, 2, "the current snapshot is cached")
  })

  test("applies incremental analyze patches without refetching all rows", async () => {
    let revision = 1
    const arraysFor = (rev: number) => {
      const count = 3 + rev * 2
      const make = (kind: string) =>
        Array.from({ length: count }, (_, index) => ({
          id: `${kind}-${index}`,
          value: index,
          tail: index >= count - 2 ? rev : 0,
        }))
      return {
        messageIds: Array.from({ length: count }, (_, index) => `m-${index}`),
        steps: make("steps"),
        tokenSteps: make("tokenSteps"),
        stepTiming: make("stepTiming"),
      }
    }
    let arrays = arraysFor(revision)
    const basePayload = (rev: number) => ({
      ...analysisPayload({ messages: [], revision: rev, index: new Map() } as any, 1),
      revision: rev,
    })
    const fake = fakeRuntime({
      rpc: (method, input) => {
        if (method !== "analyze") return undefined
        if (input.part === "patch") {
          const baseRev = Number(String(input.key).replace("key-", ""))
          if (!Number.isFinite(baseRev)) return { chunked: true, stale: true, key: `key-${revision}`, revision }
          const old = arraysFor(baseRev)
          return {
            ...basePayload(revision),
            messageIds: [],
            steps: [],
            tokenSteps: [],
            stepTiming: [],
            chunked: true,
            patch: true,
            key: `key-${revision}`,
            ranges: {
              messageIds: Math.max(0, old.messageIds.length - 2),
              steps: Math.max(0, old.steps.length - 2),
              tokenSteps: Math.max(0, old.tokenSteps.length - 2),
              stepTiming: Math.max(0, old.stepTiming.length - 2),
            },
          }
        }
        if (input.part === "core") {
          return {
            ...basePayload(revision),
            ...arrays,
            steps: [],
            tokenSteps: [],
            stepTiming: [],
            chunked: true,
            key: `key-${revision}`,
          }
        }
        if (input.part === "steps" || input.part === "tokenSteps" || input.part === "stepTiming" || input.part === "messageIds") {
          if (input.key !== `key-${revision}`) return { chunked: true, stale: true, key: `key-${revision}`, revision }
          const source = (arrays as Record<string, readonly unknown[]>)[input.part]
          const offset = typeof input.offset === "number" ? input.offset : 0
          const rows = source.slice(offset, offset + 2)
          return {
            chunked: true,
            key: input.key,
            revision,
            part: input.part,
            offset,
            rowCount: source.length,
            rows,
          }
        }
        return undefined
      },
    })
    const ds = datasetOf(fake.state, "ses_patch", "local", "D:/repo")
    ds.loaded = true
    ds.revision = 1
    memoryOf(ds.id).ui.view = "overview"
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(ds.analysis?.revision, 1)
    assert.equal(ds.analysis?.steps.length, 5)
    assert.equal(ds.cache.analysisKey, "key-1")
    const stepsRef = ds.analysis!.steps
    const messageIdsRef = ds.analysis!.messageIds
    const firstStep = stepsRef[0]

    revision = 2
    arrays = arraysFor(revision)
    ds.revision = 2
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(ds.analysis?.revision, 2)
    assert.equal(ds.cache.analysisKey, "key-2")
    assert.notEqual(ds.analysis?.steps, stepsRef)
    assert.notEqual(ds.analysis?.messageIds, messageIdsRef)
    assert.equal(stepsRef.length, 5, "the previous snapshot stays intact until commit")
    assert.equal(messageIdsRef.length, 5)
    assert.equal(ds.analysis!.steps[0], firstStep, "untouched prefix rows keep their identity")
    assert.deepEqual(ds.analysis?.steps, arrays.steps)
    assert.deepEqual(ds.analysis?.tokenSteps, arrays.tokenSteps)
    assert.deepEqual(ds.analysis?.stepTiming, arrays.stepTiming)
    assert.deepEqual(ds.analysis?.messageIds, arrays.messageIds)
    const analyzeCalls = fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze")
    assert.equal(analyzeCalls.filter((call) => call.input.part === "core").length, 1, "the update never refetches the full core")
    assert.equal(analyzeCalls.filter((call) => call.input.part === "patch").length, 1)
    assert.equal(
      analyzeCalls.filter((call) => call.input.part === "steps" && call.input.key === "key-2").length,
      2,
      "only the tail after the overlap is fetched in chunks",
    )

    // An invalid patch range falls back to the full chunked analysis.
    revision = 3
    arrays = arraysFor(revision)
    ds.revision = 3
    const baseRpc = fake.rt.services.Server.RpcAsync
    fake.rt.services.Server.RpcAsync = async (id: string, method: string, input: any, options: any) => {
      if (method === "analyze" && input.part === "patch") {
        return { ok: true, status: 200, text: "", json: { output: { ...basePayload(3), chunked: true, patch: true, key: "key-3", ranges: { messageIds: 999, steps: 999, tokenSteps: 999, stepTiming: 999 } } } }
      }
      return baseRpc(id, method, input, options)
    }
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(ds.analysis?.revision, 3)
    assert.equal(ds.analysis?.steps.length, 9)
    assert.deepEqual(ds.analysis?.steps, arrays.steps)
    const allAnalyze = fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze")
    assert.equal(allAnalyze.filter((call) => call.input.part === "core").length, 2, "invalid patches fall back to the full core")
  })

  test("accepts a complete analyze payload when a host ignores the patch request", async () => {
    let revision = 1
    const rows = { steps: [{ id: "s1" }], tokenSteps: [{ id: "t1" }], stepTiming: [{ id: "d1" }] }
    const fake = fakeRuntime({
      rpc: (method, input) => {
        if (method !== "analyze") return undefined
        const host = fake.host.get("ses_old_patch")!
        if (input.part === "patch") return analysisPayload({ ...host, revision }, 1)
        if (input.part === "core") {
          return {
            ...analysisPayload(host, 1),
            steps: [],
            tokenSteps: [],
            stepTiming: [],
            chunked: true,
            key: `key-${revision}`,
          }
        }
        const source = (rows as Record<string, readonly unknown[]>)[input.part]
        if (!Array.isArray(source)) return undefined
        const offset = typeof input.offset === "number" ? input.offset : 0
        return {
          chunked: true,
          key: input.key,
          revision,
          part: input.part,
          offset,
          rowCount: source.length,
          rows: source.slice(offset, offset + 2),
        }
      },
    })
    fake.host.set("ses_old_patch", { messages: [{ id: "m1" }], revision: 1, index: new Map([["m1", 0]]) })
    const ds = datasetOf(fake.state, "ses_old_patch", "local", "D:/repo")
    ds.loaded = true
    ds.revision = 1
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(ds.analysis?.revision, 1)
    assert.equal(ds.cache.analysisKey, "key-1")
    assert.deepEqual(ds.analysis?.steps, rows.steps)

    const host = fake.host.get("ses_old_patch")!
    host.messages = [{ id: "m1" }, { id: "m2" }]
    host.revision = 2
    revision = 2
    ds.revision = 2
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(ds.analysis?.revision, 2)
    assert.deepEqual(ds.analysis?.messageIds, ["m1", "m2"])
    assert.equal(ds.analysis?.steps.length, 0, "the old-host full payload replaces the previous analysis")
    assert.equal(ds.cache.analysisKey, undefined)
    const parts = fake.calls
      .filter((call) => call.kind === "rpc" && call.method === "analyze")
      .map((call) => call.input.part)
    assert.equal(parts.filter((part) => part === "patch").length, 1)
    assert.equal(parts.filter((part) => part === "core").length, 1, "no follow-up full core request after the patch payload")
  })

  test("retryAnalysis forces a fresh host analysis even when the cached stamp matches", async () => {
    const fake = fakeRuntime()
    fake.host.set("ses_retry_stamp", { messages: [], revision: 1, index: new Map() })
    const ds = datasetOf(fake.state, "ses_retry_stamp", "local", "D:/repo")
    ds.loaded = true
    ds.revision = 1
    memoryOf(ds.id).ui.view = "browser"
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(ds.analysis?.revision, 1)
    const analyzes = () => fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze").length
    assert.equal(analyzes(), 1)
    requestAnalysis(fake.rt, ds)
    await tick()
    assert.equal(analyzes(), 1)
    ds.analysisFailed = true
    retryAnalysis(fake.rt, ds)
    await tick()
    assert.equal(analyzes(), 2)
    assert.equal(ds.analysisFailed, false)
  })

  test("retries a transient Overview failure and accepts a payload behind the live revision", async () => {
    let overviewAttempts = 0
    let overviewRevision = 1
    const fake = fakeRuntime({
      fail: (method) => {
        if (method !== "overview") return false
        overviewAttempts += 1
        return overviewAttempts === 1
      },
      rpc: (method) => {
        if (method !== "overview") return undefined
        const host = fake.host.get("ses_overview_live")!
        const full = analysisPayload(host, 1)
        return {
          available: true,
          count: 2,
          revision: overviewRevision,
          tailIds: ["u1", "a1"],
          payload: {
            ...full,
            revision: overviewRevision,
            messageIds: [],
            steps: [],
            tokenSteps: [],
            stepTiming: [],
            events: [],
            compactions: [],
            tokenTurns: [],
            turnTiming: [],
            stepCount: 4,
          },
        }
      },
    })
    fake.host.set("ses_overview_live", { messages: [], revision: 1, index: new Map() })
    const ds = datasetOf(fake.state, "ses_overview_live", "local", "D:/repo")
    ds.revision = 2
    memoryOf(ds.id).ui.view = "overview"
    requestOverview(fake.rt, ds)
    await waitFor(() => ds.overview?.revision === 1 && ds.overviewPending !== true)
    assert.equal(overviewAttempts, 2)
    assert.equal(ds.loaded, true)
    assert.equal(ds.cache.overviewUnavailable, false)
    assert.equal(ds.analysisFailed, false)
    assert.equal(fake.calls.filter((call) => call.kind === "rest" && call.path.includes("/message")).length, 0)
    // Manual retry forces the fast path again even while overview data is already present.
    overviewRevision = 2
    ds.analysisFailed = true
    retryAnalysis(fake.rt, ds)
    await waitFor(() => ds.overview?.revision === 2 && ds.overviewPending !== true)
    assert.equal(overviewAttempts, 3)
    assert.equal(ds.analysisFailed, false)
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
    await waitFor(() => ds.analysisFailed === true)
    assert.equal(ds.analysisFailed, true)
    assert.equal(fake.calls.filter((call) => call.kind === "rpc" && call.method === "analyze").length, 3)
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
    await waitFor(() => tds.toolScanFailed === true && tds.toolScanPending === false)
    assert.equal(tds.toolScanFailed, true)
    failures.delete("toolScan")
    retryToolScan(rt, tds)
    await waitFor(() => tds.toolScan !== undefined && tds.toolScanPending === false)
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
