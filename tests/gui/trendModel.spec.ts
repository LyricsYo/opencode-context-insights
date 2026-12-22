import assert from "node:assert/strict"
import { describe, test, vi } from "vitest"
import { CATEGORY_ORDER, type Category } from "../../src/shared/estimate.ts"
import { at, headerDetail, headerSummary } from "../shared/fixtures.ts"
import { makeTranslate } from "./translate.ts"
import { buildTrendBase, buildTrendBaseChunked, buildTrendView, trendBaseCacheKey } from "../../src/gui/trendModel.ts"
import {
  buildCompactions,
  buildEvents,
  buildSessionIndex,
  buildTokenTurns,
  buildTurnTiming,
  stepComposition,
  timingOfRows,
  timingSummaryOf,
} from "../../src/shared/report.ts"
import { buildCost } from "../../src/shared/cost.ts"
import type { SessionAnalysisPayload } from "../../src/shared/analysis.ts"
import {
  buildTimingBase,
  timingChartTotal,
  timingGroupStepsOf,
  timingKeyOfTrend,
  timingSegmentsOf,
  timingTrendActiveOf,
  timingTrendKey,
  timingTrendLabel,
  timingTrendTotal,
  trendKeyOfTiming,
  buildChartLinkMaps,
} from "../../src/gui/timingModel.ts"
import type { StepTimingRow, TokenStepRow, TokenTurnRow } from "../../src/shared/report.ts"
import { TIMING_COLOR } from "../../src/gui/panelSupport.ts"

vi.mock("../../src/gui/host.ts", () => {
  const node = (type: string, props: any, children?: any) => ({ type, props: props ?? {}, children: children ?? [] })
  const svgs: string[] = []
  let nextImage = 1
  const ui = {
    hex: (value: string) => value,
    frame: (props: any, children?: any) => node("frame", props, children),
    row: (props: any, children?: any) => node("row", props, children),
    col: (props: any, children?: any) => node("col", props, children),
    box: (props: any, children?: any) => node("box", props, children),
    text: (text: string, props: any) => node("text", { ...props, text }),
    spacer: (props?: any) => node("spacer", props),
    divider: (props?: any) => node("divider", props),
    surface: (props: any, fallback?: any) => node("surface", props, fallback),
    tooltip: (props: any, children?: any) => node("tooltip", props, children),
  }
  const images = {
    FromSvg: (svg: string) => {
      svgs.push(svg)
      const id = nextImage++
      return id
    },
    State: () => ({ status: "loaded" }),
    Release: () => {},
  }
  return { ui, plugin: {}, __svgs: svgs, __images: images }
})

const zero = (): Record<Category, number> =>
  Object.fromEntries(CATEGORY_ORDER.map((key) => [key, 0])) as Record<Category, number>

const tokenStep = (patch: Partial<TokenStepRow> = {}): TokenStepRow => ({
  id: "a1",
  at: at(1),
  turn: 1,
  step: 1,
  prompt: 100,
  output: 10,
  duration: 1000,
  wait: 0,
  delegation: 0,
  total: 100,
  byCategory: { ...zero(), system: 60, user: 40 },
  headerMissing: false,
  afterCompaction: false,
  ...patch,
})

const tokenTurn = (patch: Partial<TokenTurnRow> = {}): TokenTurnRow => ({
  id: "a2",
  turn: 1,
  at: at(1),
  steps: 2,
  prompt: 100,
  output: 10,
  duration: 2000,
  wait: 0,
  delegation: 0,
  total: 100,
  byCategory: { ...zero(), system: 60, user: 40 },
  headerMissing: false,
  afterCompaction: false,
  ...patch,
})

const timingStep = (patch: Partial<StepTimingRow> = {}): StepTimingRow => ({
  id: "a1",
  at: at(1),
  turn: 1,
  step: 1,
  ttft: 100,
  gen: 1000,
  reasoning: 100,
  text: 600,
  toolArgs: 100,
  split: true,
  genLeftover: 200,
  reasoningBlocks: 1,
  textBlocks: 1,
  toolArgBlocks: 1,
  tool: 0,
  toolCalls: 0,
  question: 0,
  delegation: 0,
  overhead: 100,
  wall: 1200,
  output: 100,
  decoded: 100,
  decode: 1000,
  rate: 100,
  ...patch,
})

describe("trend model", () => {
  const baseParams = {
    view: "browser" as const,
    granularity: "step" as const,
    browserFlat: false,
    browserOpen: undefined,
    tokenSteps: [
      tokenStep({ id: "a1", turn: 1, step: 1 }),
      tokenStep({ id: "a2", turn: 2, step: 1 }),
      tokenStep({ id: "a3", turn: 2, step: 2 }),
    ],
    tokenTurns: [tokenTurn({ id: "a1" }), tokenTurn({ id: "a3", turn: 2 })],
    turnStepCounts: new Map([[1, 2]]),
    steps: [],
    events: [],
  }

  test("filters by browser category and flips to turn rows", () => {
    const focused = buildTrendBase({ ...baseParams, browserOpen: "user" })
    assert.deepEqual(focused.rows.map((row) => row.total), [40, 40, 40])
    assert.equal(focused.rows[0].byCategory.system, 0)
    const flat = buildTrendBase({ ...baseParams, browserOpen: "user", browserFlat: true })
    assert.equal(flat.rows.length, 3)
    assert.deepEqual(flat.focus, undefined)
    const turns = buildTrendBase({ ...baseParams, granularity: "turn" })
    assert.deepEqual(turns.rows.map((row) => row.id), ["a1", "a3"])
    assert.deepEqual(turns.groups, [
      { turn: 1, from: 0, count: 1, id: "a1" },
      { turn: 2, from: 1, count: 1, id: "a3" },
    ])
    const overview = buildTrendBase({ ...baseParams, view: "overview" })
    assert.equal(overview.rows.length, 0)
  })

  test("scales estimated rows to the provider prompt", () => {
    const steps = [
      tokenStep({ id: "a1", prompt: 300 }),
      tokenStep({
        id: "a2",
        prompt: 10,
        byCategory: { ...zero(), system: 1, tools: 1, user: 1 },
      }),
    ]
    const base = buildTrendBase({ ...baseParams, tokenSteps: steps })
    assert.equal(base.rows[0].total, 300)
    assert.equal(base.rows[0].byCategory.system, 180)
    assert.equal(base.rows[0].byCategory.user, 120)
    assert.equal(base.rows[1].total, 10)
    assert.deepEqual(
      [base.rows[1].byCategory.system, base.rows[1].byCategory.tools, base.rows[1].byCategory.user],
      [4, 3, 3],
    )
    const view = buildTrendView(base, { mode: "total", adaptive: true, window: { from: 0, to: 1 } })
    assert.equal(view.maxima.maxTotal, 300)
    assert.equal(view.axisLabels[0], "300")

    const focused = buildTrendBase({ ...baseParams, tokenSteps: steps, browserOpen: "user" })
    assert.deepEqual(focused.rows.map((row) => row.total), [120, 3])

    const turns = buildTrendBase({
      ...baseParams,
      granularity: "turn",
      tokenTurns: [tokenTurn({ id: "a1", prompt: 200 })],
    })
    assert.equal(turns.rows[0].total, 200)
    assert.equal(turns.rows[0].byCategory.system, 120)
    assert.equal(turns.rows[0].byCategory.user, 80)

    const fallbacks = buildTrendBase({
      ...baseParams,
      tokenSteps: [
        tokenStep({ id: "b1", prompt: 0 }),
        tokenStep({ id: "b2", prompt: 100, total: 0, byCategory: zero() }),
      ],
    })
    assert.equal(fallbacks.rows[0].total, 100)
    assert.equal(fallbacks.rows[1].total, 0)
  })

  test("builds milestones and dense ribbon buckets", () => {
    const steps = Array.from({ length: 40 }, (_, index) =>
      tokenStep({ id: `s${index}`, turn: 1, step: index + 1, at: at(index), duration: 0 }),
    )
    const events = steps.map((step, index) => ({
      id: `e${index}`,
      at: at(index),
      kind: "skill" as const,
      turn: 1,
      step: index + 1,
      stepID: step.id,
      failed: false,
    }))
    const base = buildTrendBase({ ...baseParams, tokenSteps: steps, events })
    assert.equal(base.milestoneKinds.includes("skill"), true)
    assert.equal(base.ribbonMilestones.length, 10)
    for (const item of base.ribbonMilestones) {
      const index = steps.findIndex((step) => step.id === item.rowID)
      assert.ok(index >= item.index && index <= item.to)
      assert.equal(item.x, (index / (steps.length - 1)) * 100)
    }
    assert.equal(base.ribbonMilestones[0].index, 0)
    assert.equal(base.ribbonMilestones[base.ribbonMilestones.length - 1].to, steps.length - 1)
  })

  test("computes maxima, labels, ribbon, render window and duration lines", () => {
    const base = buildTrendBase(baseParams)
    const view = buildTrendView(base, { mode: "total", adaptive: true, window: { from: 0, to: 0 } })
    assert.equal(view.maxima.maxTotal, 100)
    assert.equal(view.render.from, 0)
    assert.equal(view.render.to, 2)
    assert.equal(view.axisLabels.at(-1), "0")
    assert.deepEqual(view.ribbon.polygons.map((polygon) => polygon.category), ["system", "user"])
    assert.equal(view.ribbon.max, 100)
    assert.equal(view.windowed?.rows.length, 1)

    const delta = buildTrendView(base, { mode: "delta", adaptive: true, window: { from: 0, to: 1 } })
    assert.equal(delta.maxima.maxTotal, 100)
    assert.equal(delta.maxima.maxUp, 100)
    assert.equal(delta.maxima.maxDown, 1)
    assert.match(delta.axisLabels[0], /^\+/)
    assert.match(delta.axisLabels[3], /^-/)
    assert.equal(delta.ribbon.max, 100)

    const noWindow = buildTrendView(base, { mode: "total", adaptive: true })
    assert.deepEqual(noWindow.render, { from: 0, to: 2 })
    const barsOnly = buildTrendView(base, { mode: "total", adaptive: true, ribbon: false })
    assert.deepEqual(barsOnly.ribbon.polygons, [])
    assert.equal(barsOnly.ribbon.max, 100)
  })

  test("chunked prewarm matches the synchronous model across slices", async () => {
    const steps = [
      tokenStep({ id: "s1", prompt: 300 }),
      tokenStep({
        id: "s2",
        turn: 2,
        prompt: 10,
        headerMissing: true,
        byCategory: { ...zero(), system: 1, tools: 1, user: 1 },
      }),
      tokenStep({ id: "s3", turn: 2, step: 2, prompt: 10, byCategory: { ...zero(), user: 2, system: 1, tools: 1 } }),
      tokenStep({ id: "s4", turn: 3, prompt: 100, byCategory: { ...zero(), assistant: 60, reasoning: 40 } }),
    ]
    const events = [
      { id: "e1", at: at(1), kind: "skill" as const, turn: 1, step: 1, stepID: "s1", failed: false },
      { id: "e2", at: at(2), kind: "error" as const, turn: 2, step: 1, stepID: "s2", failed: true },
    ]
    const params = { ...baseParams, tokenSteps: steps, events }
    let yields = 0
    const yieldNow = async () => {
      yields += 1
    }
    const variants = [
      params,
      { ...params, browserOpen: "user" as const },
      { ...params, browserOpen: "system" as const, browserFlat: true },
      { ...params, granularity: "turn" as const, tokenTurns: [tokenTurn({ id: "s1", prompt: 300 }), tokenTurn({ id: "s3", turn: 2, prompt: 10, headerMissing: true })] },
      { ...params, view: "overview" as const },
    ]
    for (const variant of variants) {
      const sync = buildTrendBase(variant)
      yields = 0
      const chunked = await buildTrendBaseChunked(variant, yieldNow, 2)
      assert.deepEqual(chunked, sync)
      assert.ok(yields >= 3)
    }
    assert.equal(trendBaseCacheKey("b", { granularity: "step", browserFlat: false, browserOpen: undefined }, "browser"), trendBaseCacheKey("b", { granularity: "step", browserFlat: true, browserOpen: undefined }, "browser"))
    assert.notEqual(trendBaseCacheKey("b", { granularity: "step", browserFlat: false, browserOpen: "user" }, "browser"), trendBaseCacheKey("b", { granularity: "step", browserFlat: true, browserOpen: "user" }, "browser"))
  })

  test("filters milestone groups and keeps flag rows", () => {
    const steps = [tokenStep({ id: "s1" }), tokenStep({ id: "s2" })]
    const events = [
      { id: "e1", at: at(1), kind: "skill" as const, turn: 1, step: 1, stepID: "s1", failed: false },
      { id: "e2", at: at(1), kind: "compaction" as const, turn: 1, step: 2, stepID: "s2", failed: false },
    ]
    const base = buildTrendBase({ ...baseParams, tokenSteps: steps, events })
    const group = base.milestones.get("s1")
    assert.ok(group !== undefined)
    const filtered = base.milestoneKinds.filter((kind) => kind !== "compaction")
    assert.ok(filtered.length > 0)
  })
})

describe("timing model", () => {
  const t = makeTranslate("en")
  const rows = [
    timingStep({ id: "a1", turn: 1, step: 1 }),
    timingStep({ id: "a2", turn: 2, step: 1 }),
    timingStep({ id: "a3", turn: 2, step: 2 }),
  ]
  const base = buildTimingBase({ view: "browser", stepTiming: rows, granularity: "step", t })

  test("totals, chart scale and segments match the old model", () => {
    assert.equal(timingTrendTotal(timingStep()), 100 + (100 + 600 + 100 + 200) + 0 + 0 + 100)
    assert.equal(timingTrendTotal(timingStep({ split: false, gen: 500, ttft: undefined, overhead: 0 })), 500)
    assert.equal(timingChartTotal(timingStep({ question: 50 })), 1200)
    assert.equal(timingChartTotal(timingStep({ question: 5000 })), 1200)
    const segments = timingSegmentsOf(t, timingStep())
    assert.deepEqual(segments.map((segment) => segment.key), ["ttft", "reasoning", "text", "toolArgs", "other"])
    assert.equal(segments[0].color, TIMING_COLOR.ttft)
    const withWait = timingSegmentsOf(t, timingStep({ question: 40 }), true)
    assert.ok(withWait.some((segment) => segment.key === "question"))
  })

  test("builds rows, groups, ribbon, labels and active row", () => {
    assert.deepEqual(base.rows.map((row) => timingTrendKey(row)), ["a1", "a2", "a3"])
    assert.equal(base.rows.length, 3)
    assert.equal(base.turnTiming.length, 2)
    assert.equal(base.keyIndex.get("a2"), 1)
    assert.equal(base.ribbon.max, 1200)
    assert.deepEqual(base.ribbon.polygons.map((polygon) => polygon.key), ["ttft", "reasoning", "text", "toolArgs", "other"])
    const barsOnly = buildTimingBase({ view: "browser", stepTiming: rows, granularity: "step", t, ribbon: false })
    assert.deepEqual(barsOnly.ribbon.polygons, [])
    assert.equal(barsOnly.ribbon.max, base.ribbon.max)
    assert.equal(timingTrendLabel(t, timingStep({ turn: 2, step: 3 })), "Turn 2 · step 3")
    assert.deepEqual(base.groups, [
      { turn: 1, count: 1, key: "a1" },
      { turn: 2, count: 2, key: "a3" },
    ])
    assert.equal(timingGroupStepsOf(base, { turn: 2, count: 2 }), 2)
    const active = timingTrendActiveOf(base, undefined, "a2")
    assert.equal(active !== undefined && "id" in active ? active.id : undefined, "a2")
    const selected = timingTrendActiveOf(base, undefined, undefined)
    assert.equal(selected !== undefined && "id" in selected ? selected.id : undefined, "a3")
  })

  test("host-precomputed timing summary and turn rows match the local build", () => {
    const summary = timingSummaryOf(rows)
    assert.equal(summary.max, base.ribbon.max)
    assert.deepEqual(summary.groups, base.groups)
    assert.equal(summary.wall, base.wall)
    const turns = buildTurnTiming(rows)
    const host = buildTimingBase({
      view: "browser",
      stepTiming: rows,
      turnTiming: turns,
      summary: timingSummaryOf(turns),
      granularity: "turn",
      t,
    })
    assert.deepEqual(host.turnTiming, turns)
    assert.deepEqual(host.groups, [
      { turn: 1, count: 1, key: "turn:1" },
      { turn: 2, count: 1, key: "turn:2" },
    ])
  })

  test("timing summary covers non-split segments, tools and empty rows", () => {
    const nonSplit = timingSummaryOf([
      timingStep({
        id: "n1",
        ttft: undefined,
        split: false,
        gen: 500,
        reasoning: 0,
        text: 0,
        toolArgs: 0,
        genLeftover: 0,
        tool: 20,
        overhead: 0,
        question: 0,
      }),
    ])
    assert.deepEqual(nonSplit.order, ["gen", "tools"])
    assert.equal(nonSplit.max, 520)
    const empty = timingSummaryOf([
      timingStep({
        id: "z1",
        ttft: undefined,
        split: false,
        gen: 0,
        reasoning: 0,
        text: 0,
        toolArgs: 0,
        genLeftover: 0,
        tool: 0,
        overhead: 0,
        question: 0,
        wall: 0,
      }),
      timingStep({
        id: "z2",
        ttft: 0,
        split: true,
        gen: 0,
        reasoning: 0,
        text: 0,
        toolArgs: 0,
        genLeftover: 0,
        tool: 0,
        overhead: 0,
        question: 100,
        wall: 0,
      }),
    ])
    assert.deepEqual(empty.order, [])
    assert.equal(empty.max, 1)
    assert.deepEqual(empty.groups, [{ turn: 1, count: 2, key: "z2" }])
  })

  test("maps linked keys between trend and timing rows", () => {
    const maps = buildChartLinkMaps(
      [timingStep({ id: "a1", turn: 1, step: 1 }), timingStep({ id: "a2", turn: 2, step: 1 })],
      [tokenTurn({ id: "a2", turn: 2 })],
    )
    const trendStep = tokenStep({ id: "a2", turn: 2, step: 1 })
    assert.equal(timingKeyOfTrend(trendStep, "step", maps), "a2")
    assert.equal(timingKeyOfTrend(trendStep, "turn", maps), "turn:2")
    assert.equal(timingKeyOfTrend(tokenTurn({ id: "a2", turn: 2 }), "step", maps), "a2")
    assert.equal(trendKeyOfTiming(timingStep({ id: "a1", turn: 1 }), "step", maps), "a1")
    assert.equal(trendKeyOfTiming(timingStep({ id: "a1", turn: 1 }), "turn", maps), undefined)
    assert.equal(trendKeyOfTiming({ ...base.turnTiming[0], turn: 2 }, "step", maps), "a2")
  })
})

describe("trend render smoke", () => {
  test("renders trend and timing sections and toolbar mutations", async () => {
    const host = (await import("../../src/gui/host.ts")) as any
    const { createState, datasetOf, bumpRevs, memoryOf } = await import("../../src/gui/state.ts")
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { sessionBaseOf } = await import("../../src/gui/derive.ts")
    const { renderTrendSection, renderTimingTrendSection } = await import("../../src/gui/sections/trends.ts")
    const state = createState()
    const ds = datasetOf(state, "ses_render", "local", "D:/repo")
    const messages: any[] = [
      { id: "u1", type: "user", text: "inspect the repo", time: { created: at(0) } },
      { id: "sk1", type: "skill", name: "demo", text: "skill body", time: { created: at(0) } },
      {
        id: "a1",
        type: "assistant",
        agent: "build",
        model: { id: "m", providerID: "p" },
        time: { created: at(1), completed: at(1) + 1000 },
        content: [{ type: "text", text: "the answer" }],
        tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 25, write: 0 } },
        cost: 0.01,
      },
      { id: "u2", type: "user", text: "continue", time: { created: at(2) } },
      {
        id: "a2",
        type: "assistant",
        agent: "build",
        model: { id: "m", providerID: "p" },
        time: { created: at(3), completed: at(3) + 500 },
        content: [{ type: "text", text: "more" }],
        tokens: { input: 120, output: 8, reasoning: 0, cache: { read: 30, write: 0 } },
        cost: 0.01,
      },
    ]
    const summary = headerSummary(at(1), 20, 10)
    const detail = headerDetail(summary)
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
      sessionSpan: 0,
      stepCount: index.steps.length,
      latestStep: index.steps[index.steps.length - 1],
      eventCounts: index.eventCounts,
      eventTotal: index.eventTotal,
      commandCount: 0,
      fileCounts: { read: 0, write: 0, search: 0 },
      lastAgent: "build",
      modelReplies: 2,
      latestDoneId: "a2",
      tokenView: stepComposition(messages, "a2", detail),
      topTools: [],
      priceVersion: 0,
    }
    ds.revision = 1
    ds.analysis = analysis
    ds.analysisVersion = 1
    ds.toolScan = { revision: 1, commands: [], files: [] }
    ds.loaded = true
    bumpRevs(state, "structure")
    bumpRevs(state, "data")
    const t = makeTranslate("en")
    const images = host.__images
    const env: any = {
      state,
      services: {
        Images: images,
        I18n: { Locale: () => ({ id: "en" }) },
        Server: {
          async RpcAsync(_id: string, method: string) {
            if (method !== "brief") return { ok: false, status: 404, text: "", json: undefined }
            return {
              ok: true,
              status: 200,
              text: "",
              json: { output: { brief: { inputs: [], response: [{ id: "a1", kind: "reply", preview: "the answer", text: "the answer", name: "Reply", tokens: 2, messageID: "a1" }] } } },
            }
          },
        },
      },
      changed: { Version: () => 0, Fire: () => {} },
      editors: {},
      activeUi: undefined,
      activeSessionId: undefined,
      T: t,
      bump: (key: any) => bumpRevs(state, key),
      fire: () => {},
      memory: (id: string) => memoryOf(id),
      commitUi: () => bumpRevs(state, "ui"),
      setUiField: (ui: any, key: string, value: any) => {
        ui[key] = value
        bumpRevs(state, "ui")
      },
      setQuery: (key: string, value: string) => {
        if (env.activeUi) env.activeUi[key] = value
        bumpRevs(state, "ui")
      },
      palette: () => palette,
    }
    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : token === "border-base" ? "#3a3a40" : "#888888",
    )
    const memory = memoryOf("ses_render")
    memory.view = "browser"
    memory.ui.view = "browser"
    env.activeUi = memory.ui
    const memoVersions = new Map<string, string>()
    const view = {
      Memo: (key: string, version: string, build: () => any) => {
        memoVersions.set(key, version)
        return build()
      },
      Handler: (fn: any) => fn,
    }
    const r: any = {
      env,
      view,
      props: {},
      sessionId: "ses_render",
      serverId: "local",
      directory: "D:/repo",
      ui: memory.ui,
      palette,
      width: 400,
      height: 700,
      dark: true,
      reducedMotion: false,
      ds,
    }
    const base = sessionBaseOf(env, ds, "browser")
    const trendNode = renderTrendSection(r, base)
    const timingNode = renderTimingTrendSection(r, base)
    assert.equal(trendNode.type, "frame")
    assert.equal(timingNode.type, "frame")
    assert.ok(host.__svgs.some((svg: string) => svg.includes("<rect")))
    assert.ok(host.__svgs.some((svg: string) => svg.includes("<polyline") || svg.includes("<rect")))

    const findKey = (node: any, key: string): any => {
      if (node === null || typeof node !== "object") return undefined
      if (node.props?.key === key) return node
      for (const child of Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]) {
        const found = findKey(child, key)
        if (found !== undefined) return found
      }
      return undefined
    }
    const findKeyPrefix = (node: any, prefix: string): any => {
      if (node === null || typeof node !== "object") return undefined
      if (typeof node.props?.key === "string" && node.props.key.startsWith(prefix)) return node
      for (const child of Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]) {
        const found = findKeyPrefix(child, prefix)
        if (found !== undefined) return found
      }
      return undefined
    }
    const findParent = (node: any, target: any): any => {
      if (node === null || typeof node !== "object") return undefined
      for (const child of Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]) {
        if (child === target) return node
        const found = findParent(child, target)
        if (found !== undefined) return found
      }
      return undefined
    }

    assert.equal(findKey(trendNode, "trend-surface")?.props.cursor, "pointer", "clickable trend chart shows a hand cursor")
    assert.equal(findKey(timingNode, "timing-surface")?.props.cursor, "pointer", "clickable timing chart shows a hand cursor")

    // Normal chart hover, click and linked timing hover.
    const trendSurface = findKey(trendNode, "trend-surface")
    assert.ok(trendSurface !== undefined)
    trendSurface.props.onPointerMove({ nx: 0.05, ny: 0.8, inside: true, buttons: 0 })
    assert.equal(memory.ui.trendHover, "a1")
    assert.equal(memory.ui.timingHover, "a1")
    trendSurface.props.onPointerDown({ button: "left", nx: 0.05, ny: 0.8, inside: true, buttons: 1 })
    trendSurface.props.onPointerUp({ nx: 0.05, ny: 0.8, inside: true })
    assert.equal(memory.ui.selected, "a1")
    assert.equal(memory.ui.browserLive, false)

    // Category legend click opens the browser group.
    const legendUser = findKey(trendNode, "legend:user")
    assert.ok(legendUser !== undefined)
    assert.equal(legendUser.props.cursor, "pointer")
    assert.equal(legendUser.props.focusable, true)
    const legendJumpGen = Number(ds.cache.detailsJumpGen) || 0
    legendUser.props.onPress({})
    assert.equal(memory.ui.browserOpen, "user")
    assert.equal(memory.ui.browserFlat, false)
    assert.equal(ds.cache.detailsJump, true)
    assert.ok((Number(ds.cache.detailsJumpGen) || 0) > legendJumpGen)
    memory.ui.browserOpen = undefined

    // Milestone filter toggles and clears from the legend.
    const skillLegend = findKey(trendNode, "milestone-kind:skill")
    assert.ok(skillLegend !== undefined)
    assert.equal(skillLegend.props.focusable, true)
    skillLegend.props.onPress({})
    assert.deepEqual(memory.ui.trendMilestoneFilter, ["skill"])
    assert.equal(ds.cache.trendMilestoneFilter, undefined)
    const filteredNode = renderTrendSection(r, base)
    const reset = findKey(filteredNode, "milestone-reset")
    assert.ok(reset !== undefined)
    reset.props.onPress({})
    assert.deepEqual(memory.ui.trendMilestoneFilter, [])

    // Brief chip focuses the browser row.
    const briefOpener = findKeyPrefix(trendNode, "brief:")
    if (briefOpener !== undefined) {
      assert.equal(briefOpener.props.cursor, "pointer")
      briefOpener.props.onPress({})
      assert.equal(memory.ui.browserLive, false)
      assert.equal(memory.ui.browserOpen, "user")
      assert.equal(memory.ui.browserFocus, briefOpener.props.key.slice("brief:".length))
      assert.equal(ds.cache.detailsJump, true)
      assert.equal(ds.cache.detailsJumpBelow, true)
      assert.equal((ds.cache.detailsJumpGen as number) > 0, true)
    }

    // Overview toggle, marker band, zoom and reset chip.
    const overviewBtn = findKey(trendNode, "trend-overview-btn")
    assert.ok(overviewBtn !== undefined)
    overviewBtn.props.onPress({})
    assert.equal(memory.ui.trendOverview, true)
    const overviewNode = renderTrendSection(r, base)
    assert.ok(overviewNode !== null)
    assert.equal(findKey(overviewNode, "ov-trend-surface")?.props.cursor, "pointer", "clickable overview chart shows a hand cursor")
    assert.ok(
      host.__svgs.some((svg: string) => svg.includes("<polygon")),
      "overview renders ribbon polygons",
    )
    const marker = findKeyPrefix(overviewNode, "ov-marker:")
    assert.ok(marker !== undefined)
    assert.equal(marker.props.cursor, "pointer", "clickable overview markers show a hand cursor")
    assert.equal(marker.props.focusable, true)
    marker.props.onHover({ entered: true })
    assert.equal(memory.ui.trendHover, "a1")
    marker.props.onPress({})
    assert.equal(memory.ui.selected, "a1")
    const ovSurface = findKey(overviewNode, "ov-trend-surface")
    assert.ok(ovSurface !== undefined)
    ovSurface.props.onScroll({ dy: -120, dx: 0, nx: 0.5, ny: 0.5, ctrl: false, meta: false })
    assert.ok(memory.ui.trendZoom > 1)
    const zoomedNode = renderTrendSection(r, base)
    const resetChip = findKey(zoomedNode, "zoom-chip")
    assert.ok(resetChip !== undefined)
    assert.equal(resetChip.props.focusable, true)
    assert.notEqual(findParent(zoomedNode, resetChip)?.props.wrap, true, "zoom chip stays inline with its segment buttons")
    resetChip.props.onPress({})
    assert.equal(memory.ui.trendZoom, 1)
    assert.equal(memory.ui.trendPanX, 0)

    // Timing chart hover/click links back to the trend row.
    const timingSurface = findKey(timingNode, "timing-surface")
    assert.ok(timingSurface !== undefined)
    timingSurface.props.onPointerMove({ nx: 0.05, ny: 0.8, inside: true, buttons: 0 })
    assert.equal(memory.ui.timingHover, "a1")
    timingSurface.props.onPointerDown({ button: "left", nx: 0.05, ny: 0.8, inside: true, buttons: 1 })
    timingSurface.props.onPointerUp({ nx: 0.05, ny: 0.8, inside: true })
    assert.equal(memory.ui.selected, "a1")

    const timingOverviewBtn = findKey(timingNode, "timing-overview-btn")
    assert.ok(timingOverviewBtn !== undefined)
    timingOverviewBtn.props.onPress({})
    assert.equal(memory.ui.timingOverview, true)
    const timingOverview = renderTimingTrendSection(r, base)
    assert.equal(findKey(timingOverview, "tov-surface")?.props.cursor, "pointer", "clickable timing overview shows a hand cursor")
    const tovSurface = findKey(timingOverview, "tov-surface")
    assert.ok(tovSurface !== undefined)
    tovSurface.props.onScroll({ dy: -120, dx: 0, nx: 0.5, ny: 0.5, ctrl: false, meta: false })
    assert.ok(memory.ui.timingZoom > 1)
    const timingZoomed = renderTimingTrendSection(r, base)
    const timingReset = findKey(timingZoomed, "zoom-chip")
    assert.ok(timingReset !== undefined)
    assert.notEqual(findParent(timingZoomed, timingReset)?.props.wrap, true, "timing zoom chip stays inline with its segment buttons")
    timingReset.props.onPress({})
    assert.equal(memory.ui.timingZoom, 1)

    // Brief updates reuse the chart and detail card memos so they do not flash the whole trend card.
    for (let index = 0; index < 12; index++) await new Promise((resolve) => setTimeout(resolve, 0))
    renderTrendSection(r, base)
    const briefs = ds.cache.briefs as any
    const briefEntry = briefs.map.get("a1")
    assert.ok(briefEntry !== undefined)
    const chartMemo = memoVersions.get("trend-chart")
    const detailMemo = memoVersions.get("trend-detail-card")
    const briefMemo = memoVersions.get("trend-brief-card")
    briefEntry.version += 1
    renderTrendSection(r, base)
    assert.equal(memoVersions.get("trend-chart"), chartMemo)
    assert.equal(memoVersions.get("trend-detail-card"), detailMemo)
    assert.notEqual(memoVersions.get("trend-brief-card"), briefMemo)

    // Identical SVG output after an analysis refresh reuses the same host image handle.
    const svgCount = host.__svgs.length
    const chartImage = findKey(renderTrendSection(r, base), "trend-surface")?.props.image
    ds.analysis = { ...ds.analysis, revision: 2 } as any
    ds.revision = 2
    ds.analysisVersion = 2
    const refreshed = renderTrendSection(r, sessionBaseOf(env, ds, "browser"))
    assert.equal(host.__svgs.length, svgCount)
    assert.equal(findKey(refreshed, "trend-surface")?.props.image, chartImage)
  })
})
