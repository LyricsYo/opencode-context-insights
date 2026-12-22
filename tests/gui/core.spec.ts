import assert from "node:assert/strict"
import { describe, test } from "vitest"
import { at, headerDetail, headerSummary, assistant } from "../shared/fixtures.ts"
import { createState, datasetOf, bumpRevs, versionOf, memoryOf } from "../../src/gui/state.ts"
import { buildPalette, parseHex, toHex, withAlpha } from "../../src/gui/palette.ts"
import { ZOOM_CAP_FLOOR, ZOOM_FIT, ZOOM_MAX, anchoredScrollLeft, clampZoom, fitViewport, isVerticalWheel, maxZoomFor, maxZoomOf, panByDelta, wheelDeltaPx, wheelZoomFactor, zoomAnchorOf, zoomLabelOf, zoomViewport } from "../../src/gui/overviewZoom.ts"
import { hostStaleOf, rpcPayload, unwrapData } from "../../src/gui/data.ts"
import { childrenOf, costChildrenOf, currentContextOf, headerTimeOf, indexOf, sessionBaseOf } from "../../src/gui/derive.ts"
import { HOST_CONTRACT, REQUIRED_HOST_METHODS } from "../../src/shared/host.ts"
import type { SessionAnalysisPayload } from "../../src/shared/analysis.ts"
import {
  buildCompactions,
  buildEvents,
  buildSessionIndex,
  buildTokenTurns,
  buildTurnTiming,
  stepComposition,
  timingOfRows,
} from "../../src/shared/report.ts"
import { buildCost } from "../../src/shared/cost.ts"
import type { Runtime } from "../../src/gui/state.ts"

describe("palette", () => {
  test("parses and formats RGBA hex values", () => {
    assert.deepEqual(parseHex("#fff"), { r: 255, g: 255, b: 255, a: 255 })
    assert.deepEqual(parseHex("#11223344"), { r: 17, g: 34, b: 51, a: 68 })
    assert.deepEqual(parseHex("#112233"), { r: 17, g: 34, b: 51, a: 255 })
    assert.deepEqual(parseHex("#1g2"), { r: 17, g: 0, b: 34, a: 255 })
    assert.deepEqual(parseHex("#gg2233"), { r: 0, g: 34, b: 51, a: 255 })
    assert.deepEqual(parseHex("oops"), { r: 128, g: 128, b: 128, a: 255 })
    assert.deepEqual(parseHex("112233"), { r: 17, g: 34, b: 51, a: 255 })
    assert.deepEqual(parseHex("#ggg"), { r: 0, g: 0, b: 0, a: 255 })
    assert.deepEqual(parseHex("#11ggzz"), { r: 17, g: 0, b: 0, a: 255 })
    assert.equal(toHex({ r: 1, g: 2, b: 3, a: 4 }), "#01020304")
    assert.equal(withAlpha("#ffffff", 0.5), "#ffffff80")
    const palette = buildPalette("dark", true, (token) => (token === "text-base" ? "#aabbccff" : "#11223344"))
    assert.equal(palette.alpha(0.5), "#aabbcc80")
    assert.equal(palette.colorAlpha("#ffffff", 0.25), "#ffffff40")
    assert.equal(palette.borderSoft, "#aabbcc24")
    assert.equal(palette.dark, true)
    assert.equal(palette.freeTrack, "#aabbcc24")
  })
})

describe("overview zoom math", () => {
  test("wheel conversion, direction and zoom limits", () => {
    assert.equal(wheelDeltaPx(3, 0, 400), 3)
    assert.equal(wheelDeltaPx(3, 1, 400), 48)
    assert.equal(wheelDeltaPx(3, 2, 400), 1200)
    assert.equal(isVerticalWheel({ deltaX: 0, dy: 10 }), true)
    assert.equal(isVerticalWheel({ dx: 20, dy: 10 }), false)
    assert.equal(isVerticalWheel({ ctrl: true, dy: 10 }), false)
    assert.equal(isVerticalWheel({ meta: true, dy: 10 }), false)
    assert.equal(isVerticalWheel({}), true)
    assert.equal(isVerticalWheel({ deltaX: 4 }), false)
    assert.equal(isVerticalWheel({ deltaY: 4 }), true)
    assert.ok(wheelZoomFactor(-100, 0, 400) > 1)
    assert.ok(wheelZoomFactor(100, 0, 400) < 1)
    assert.equal(maxZoomFor(0, 400), ZOOM_MAX)
    assert.equal(maxZoomFor(400, 0), ZOOM_MAX)
    assert.equal(maxZoomFor(400, 100), ZOOM_CAP_FLOOR)
    assert.equal(maxZoomFor(400, 2000), 5)
    assert.equal(maxZoomFor(400, 99_999), ZOOM_MAX)
    assert.equal(maxZoomOf(100, 20), 4.8)
    assert.equal(clampZoom(0.5, 4), ZOOM_FIT)
    assert.equal(clampZoom(3, 4), 3)
    assert.equal(clampZoom(5, 4), 4)
    assert.equal(clampZoom(3, 0), ZOOM_FIT)
    assert.equal(zoomLabelOf(1.26), "×1.3")
    assert.equal(zoomLabelOf(1), "×1")
    assert.deepEqual(zoomAnchorOf(50, 50, 400), { frac: 0.25, vx: 50 })
    assert.equal(zoomAnchorOf(-100, 50, 400).frac, 0)
    assert.equal(zoomAnchorOf(400, 100, 400).frac, 1)
    assert.equal(zoomAnchorOf(0, 0, 0).frac, 0)
    assert.equal(anchoredScrollLeft({ frac: 0.5, vx: 50 }, 800, 400), 350)
    assert.equal(anchoredScrollLeft({ frac: 0, vx: 50 }, 800, 400), 0)
    assert.equal(anchoredScrollLeft({ frac: 1, vx: 0 }, 200, 400), 0)
  })

  test("pans and zooms viewports around the pointer", () => {
    assert.deepEqual(fitViewport(), { zoom: ZOOM_FIT, panX: 0 })
    assert.equal(panByDelta(10, 100, 0, 400, 50), 50)
    assert.equal(panByDelta(150, -1000, 0, 400, 200), 0)
    assert.equal(panByDelta(10, 100, 2, 400, 200), 200)
    assert.deepEqual(zoomViewport({ zoom: 1, panX: 0 }, { dy: -100 }, 0, 4), { zoom: 1, panX: 0 })
    const zoomed = zoomViewport({ zoom: 1, panX: 0 }, { dy: -100 }, 400, 4)
    assert.ok(zoomed.zoom > 1 && zoomed.zoom <= 4)
    assert.equal(zoomViewport({ zoom: 2, panX: 100 }, { dx: 50 }, 400, 4).panX, 150)
    assert.equal(zoomViewport({ zoom: 2, panX: 100 }, { dx: 500 }, 400, 4).panX, 400)
    assert.equal(zoomViewport({ zoom: 2, panX: 300 }, { shift: true, dy: -50 }, 400, 4).panX, 250)
    assert.equal(zoomViewport({ zoom: 4, panX: 0 }, { dy: -100 }, 400, 4).zoom, 4)
    const shrunk = zoomViewport({ zoom: 2, panX: 400 }, { dy: 100 }, 400, 4)
    assert.ok(shrunk.zoom < 2)
    assert.equal(shrunk.panX, Math.max(0, Math.min(400, shrunk.zoom * 400 - 400)))
  })
})

describe("data helpers", () => {
  test("unwraps REST and RPC payloads and detects host staleness", () => {
    assert.deepEqual(unwrapData({ data: { id: "x" } }), { id: "x" })
    assert.deepEqual(unwrapData({ id: "x" }), { id: "x" })
    assert.deepEqual(rpcPayload({ ok: true, json: { output: { a: 1 } } }), { a: 1 })
    assert.deepEqual(rpcPayload({ ok: true, json: { data: { output: { a: 2 } } } }), { a: 2 })
    assert.deepEqual(rpcPayload({ ok: true, json: { plain: true } }), { plain: true })
    assert.equal(rpcPayload({ ok: false, json: { output: 1 } }), undefined)
    assert.equal(rpcPayload(undefined), undefined)
    const state = createState()
    assert.equal(hostStaleOf(state), false)
    state.hostProbeFailed = true
    assert.equal(hostStaleOf(state), true)
    state.hostProbeFailed = false
    state.hostInfo = { plugin: "p", contract: HOST_CONTRACT, storage: 1, app: "a", appVersion: "1", methods: [...REQUIRED_HOST_METHODS] } as never
    assert.equal(hostStaleOf(state), false)
    state.hostInfo = { ...(state.hostInfo as any), contract: 0 } as never
    assert.equal(hostStaleOf(state), true)
    state.hostInfo = { ...(state.hostInfo as any), contract: HOST_CONTRACT, methods: "nope" } as never
    assert.equal(hostStaleOf(state), true)
    state.hostInfo = { ...(state.hostInfo as any), contract: HOST_CONTRACT, methods: ["snapshot"] } as never
    assert.equal(hostStaleOf(state), true)
  })

  test("keeps datasets, revisions and panel memory", () => {
    const state = createState()
    const ds = datasetOf(state, "ses_a", "srv", "D:/repo")
    assert.equal(datasetOf(state, "ses_a", "srv", "D:/repo"), ds)
    assert.equal(ds.directory, "D:/repo")
    assert.equal(ds.loaded, false)
    const again = datasetOf(state, "ses_a", "srv2", "D:/other")
    assert.equal(again.serverId, "srv2")
    assert.equal(again.directory, "D:/other")
    const local = datasetOf(state, "ses_a", "local", "")
    assert.equal(local.serverId, "srv2")
    assert.equal(local.directory, "D:/other")
    bumpRevs(state, "ui")
    assert.equal(versionOf(state, "ui"), "ui:1;")
    assert.equal(memoryOf("ses_mem").ui.view, "overview")
  })
})

describe("derive helpers", () => {
  function fakeRuntime(): { rt: Runtime; state: ReturnType<typeof createState> } {
    const state = createState()
    const rt = {
      state,
      services: {
        Models: { Get: () => ({ contextLimit: 1000, outputLimit: 200, modelName: "Model" }) },
      },
      changed: { Version: () => 0, Fire: () => {} },
      editors: {},
      fire: () => {},
      bump: () => {},
      memory: (id: string) => memoryOf(id),
      T: (key: string) => key,
    } as unknown as Runtime
    return { rt, state }
  }

  test("builds the session base, token stats and current context", () => {
    const { rt, state } = fakeRuntime()
    const ds = datasetOf(state, "ses_a", "local", "D:/repo")
    const summary = headerSummary(at(0), 20, 10)
    ds.info = {
      id: "ses_a",
      title: "Demo",
      agent: "build",
      model: { id: "m", providerID: "p" },
      tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.01,
      time: { created: at(0), updated: at(2) },
      location: { directory: "D:/repo" },
    }
    ds.headers = [summary]
    ds.headersLoaded = true
    ds.header = headerDetail(summary)
    const messages: any[] = [
      { id: "u1", type: "user", text: "inspect", time: { created: at(0) } },
      { ...assistant(100, 10), id: "a1", time: { created: at(1), completed: at(1) + 1000 }, content: [{ type: "text", text: "done" }] },
    ]
    const index = buildSessionIndex(messages, [summary], { tools: true, timing: true })
    const stepTiming = index.stepTiming!
    const analysis: SessionAnalysisPayload = {
      revision: 1,
      messageCount: messages.length,
      messageIds: messages.map((message) => message.id),
      steps: index.steps,
      tokenSteps: index.scan.steps,
      generated: index.scan.generated,
      tools: index.scan.tools,
      stepTiming,
      timing: timingOfRows(stepTiming),
      events: buildEvents(messages),
      compactions: buildCompactions(messages),
      tokenTurns: buildTokenTurns(index.scan.steps),
      turnTiming: buildTurnTiming(stepTiming),
      costStats: buildCost(messages, undefined),
      turnCount: index.turnCount,
      toolCallCount: 0,
      sessionSpan: 1000,
      stepCount: index.steps.length,
      latestStep: index.steps[index.steps.length - 1],
      eventCounts: index.eventCounts,
      eventTotal: index.eventTotal,
      commandCount: 0,
      fileCounts: { read: 0, write: 0, search: 0 },
      lastAgent: "build",
      modelReplies: 1,
      latestDoneId: "a1",
      tokenView: stepComposition(messages, "a1", headerDetail(summary)),
      topTools: [],
      priceVersion: 0,
    }
    ds.revision = 1
    ds.analysis = analysis
    ds.analysisVersion = 1
    ds.config = { auto: true, buffer: "20%" }
    ds.snapshot = { at: at(1) + 5000 } as never
    bumpRevs(state, "structure")
    bumpRevs(state, "data")
    const base = sessionBaseOf(rt, ds, "overview")
    assert.equal(base.steps.length, 1)
    assert.equal(base.latestDone?.id, "a1")
    assert.equal(base.turnCount, 1)
    assert.equal(base.tokenStats?.total, 110)
    assert.ok(base.tokenView !== undefined)
    assert.equal(base.costStats.steps, 1)
    assert.equal(base.lastAgent, "build")
    const cur = currentContextOf(rt, ds, base)
    assert.equal(cur.used, 100)
    assert.equal(cur.limit, 1000)
    assert.equal(cur.free, 900)
    assert.equal(cur.running, true)
    assert.equal(cur.trigger?.auto, true)
    assert.equal(cur.modelName, "Model")
    assert.equal(headerTimeOf({ view: "overview", browserLive: true } as never, base.steps, base.latest, base.latestDone), at(1))
    assert.equal(headerTimeOf({ view: "browser", browserLive: true } as never, base.steps, base.latest, base.latestDone), at(1))
    assert.equal(headerTimeOf({ view: "browser", browserLive: false, selected: undefined } as never, base.steps, base.latest, base.latestDone), at(1))
    assert.equal(headerTimeOf({ view: "fleet", browserLive: true } as never, base.steps, base.latest, base.latestDone), undefined)
    const liveStep = { ...base.steps[0], id: "live", at: at(2) } as never
    assert.equal(headerTimeOf({ view: "browser", browserLive: false } as never, [...base.steps, liveStep], liveStep, base.latestDone), at(2))
    assert.equal(headerTimeOf({ view: "browser", browserLive: false, selected: "missing" } as never, base.steps, base.latest, base.latestDone), undefined)
    assert.equal(sessionBaseOf(rt, ds, "overview"), base)
    assert.equal(sessionBaseOf(rt, ds, "fleet").steps.length, 0)
    assert.equal(indexOf(rt, ds, "fleet").steps.length, 0)
    const browserBase = sessionBaseOf(rt, ds, "browser")
    bumpRevs(state, "data")
    bumpRevs(state, "structure")
    bumpRevs(state, "settle")
    assert.equal(sessionBaseOf(rt, ds, "browser"), browserBase, "live revisions do not invalidate Details base")
    ds.analysisVersion = 2
    assert.notEqual(sessionBaseOf(rt, ds, "browser"), browserBase, "a new analysis invalidates Details base")
    ds.toolScan = { revision: 1, commands: [], files: [] } as never
    ds.revision = 2
    assert.equal(sessionBaseOf(rt, ds, "browser").toolScan, ds.toolScan, "a stale scan stays visible until replaced")
    ds.childrenLoaded = true
    ds.children = []
    state.childrenByParent.set("ses_a", [])
    assert.deepEqual(childrenOf(rt, ds), [])
  })

  test("aggregates loaded descendant costs over reported and estimated values", () => {
    const { rt, state } = fakeRuntime()
    const root = datasetOf(state, "ses_root", "local", "D:/repo")
    root.loaded = true
    root.revision = 1
    root.childrenLoaded = true
    root.children = ["ses_c1", "ses_c2"]
    root.analysis = {
      revision: 1,
      messageCount: 1,
      messageIds: ["a1"],
      steps: [],
      tokenSteps: [],
      generated: { reasoning: 0, answers: 0, calls: 0 },
      tools: [],
      stepTiming: [],
      timing: {
        gen: 0, reasoning: 0, text: 0, toolArgs: 0, split: false, genLeftover: 0,
        reasoningBlocks: 0, textBlocks: 0, toolArgBlocks: 0, tool: 0, toolCalls: 0,
        question: 0, delegation: 0, overhead: 0, wall: 0, active: 0, other: 0, ttftSteps: 0, steps: 0,
        output: 0, decoded: 0, rate: 0,
      },
      events: [],
      compactions: [],
      tokenTurns: [],
      turnTiming: [],
      costStats: { total: 0.4, average: 0.4, steps: 1, estimated: 0, fallback: 1 },
      childCosts: {
        ses_c2: { cost: 0.25, estimated: true },
        ses_c3: { cost: 0.1, estimated: false },
      },
      turnCount: 1,
      eventCounts: { inject: 0, skill: 0, compaction: 0, model: 0, agent: 0, ask: 0, spawn: 0, error: 0 },
      eventTotal: 0,
      commandCount: 0,
      fileCounts: { read: 0, write: 0, search: 0 },
      modelReplies: 1,
      topTools: [],
      priceVersion: 1,
    } as never
    const info = (id: string, parentID: string, cost: number, created: number) => ({
      id,
      parentID,
      title: id,
      agent: "explore",
      model: { providerID: "p", id: "m" },
      cost,
      tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created, updated: created + 1 },
    })
    datasetOf(state, "ses_c1", "local", "D:/repo").info = info("ses_c1", "ses_root", 0.5, 2)
    datasetOf(state, "ses_c2", "local", "D:/repo").info = info("ses_c2", "ses_root", 0, 1)
    datasetOf(state, "ses_c3", "local", "D:/repo").info = info("ses_c3", "ses_c1", 0.1, 3)
    state.childrenByParent.set("ses_root", ["ses_c1", "ses_c2"])
    state.childrenByParent.set("ses_c1", ["ses_c3"])
    bumpRevs(state, "structure")
    bumpRevs(state, "data")
    const base = sessionBaseOf(rt, root, "overview")
    assert.deepEqual(base.childrenCost, { total: 0.85, estimated: 1, reported: 2 })
    const rows = childrenOf(rt, root)
    assert.deepEqual(rows.map((row) => [row.id, row.cost]), [
      ["ses_c2", 0.25],
      ["ses_c1", 0.5],
    ])
    assert.deepEqual(costChildrenOf(rt, root), [
      { id: "ses_c1", cost: 0.5, tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }, model: { providerID: "p", id: "m" } },
      { id: "ses_c2", cost: 0, tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }, model: { providerID: "p", id: "m" } },
      { id: "ses_c3", cost: 0.1, tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } }, model: { providerID: "p", id: "m" } },
    ])
    assert.equal(sessionBaseOf(rt, root, "browser").childrenCost, undefined)
  })
})
