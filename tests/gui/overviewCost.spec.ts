import assert from "node:assert/strict"
import { describe, test, vi } from "vitest"
import { at } from "../shared/fixtures.ts"
import { makeTranslate } from "./translate.ts"

vi.mock("../../src/gui/host.ts", () => {
  const node = (type: string, props: any, children?: any) => ({
    type,
    props: props ?? {},
    children: children ?? [],
  })
  const ui: any = new Proxy(
    {
      hex: (value: string) => value,
      text: (text: any, props: any) => node("text", { ...(props ?? {}), text }, []),
      rich: (items: any, props: any) => node("rich", { ...(props ?? {}), items }, []),
      virtualList: (props: any) => node("virtualList", props, []),
    },
    {
      get(target: any, prop: string | symbol) {
        if (prop in target) return target[prop]
        return (props: any, children?: any) => node(String(prop), props ?? {}, children ?? [])
      },
    },
  )
  return { ui, plugin: {} }
})

function texts(node: any): string[] {
  if (node === null || typeof node !== "object") return []
  const out: string[] = []
  if (node.type === "text" && typeof node.props?.text === "string") out.push(node.props.text)
  if (node.type === "virtualList" && typeof node.props?.renderRow === "function") {
    const count = Math.min(Number(node.props.count) || 0, 50)
    for (let index = 0; index < count; index++) out.push(...texts(node.props.renderRow(index)))
  }
  const children = Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]
  for (const child of children) out.push(...texts(child))
  return out
}

describe("overview cost", () => {
  test("shows current plus descendant costs with breakdown and mixed estimate note", async () => {
    const { createState, datasetOf, bumpRevs, memoryOf } = await import("../../src/gui/state.ts")
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { renderOverview } = await import("../../src/gui/sections/overview.ts")
    const state = createState()
    const root = datasetOf(state, "ses_root", "local", "D:/repo")
    root.info = {
      id: "ses_root",
      title: "Root",
      agent: "build",
      model: { id: "m", providerID: "p" },
      tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.4,
      time: { created: at(0), updated: at(2) },
      location: { directory: "D:/repo" },
    }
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
      childCosts: { ses_c2: { cost: 0.25, estimated: true } },
      turnCount: 1,
      toolCallCount: 0,
      sessionSpan: 0,
      eventCounts: { inject: 0, skill: 0, compaction: 0, model: 0, agent: 0, ask: 0, spawn: 0, error: 0 },
      eventTotal: 0,
      commandCount: 0,
      fileCounts: { read: 0, write: 0, search: 0 },
      modelReplies: 1,
      topTools: [],
      priceVersion: 1,
    } as any
    root.analysisVersion = 1
    const childInfo = (id: string, cost: number, created: number) => ({
      id,
      parentID: "ses_root",
      title: id,
      agent: "explore",
      model: { id: "m", providerID: "p" },
      cost,
      tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created, updated: created },
    })
    datasetOf(state, "ses_c1", "local", "D:/repo").info = childInfo("ses_c1", 0.5, 2)
    datasetOf(state, "ses_c2", "local", "D:/repo").info = childInfo("ses_c2", 0, 1)
    state.childrenByParent.set("ses_root", ["ses_c1", "ses_c2"])
    bumpRevs(state, "structure")
    bumpRevs(state, "data")
    const palette = buildPalette("dark", true, (token) => (token === "text-base" ? "#cfd2d6ff" : "#888888"))
    const memory = memoryOf("ses_root")
    const env: any = {
      state,
      services: {
        I18n: { Locale: () => ({ id: "en" }) },
        Models: { Get: () => ({ contextLimit: 1000, outputLimit: 200, modelName: "Model" }) },
        Sessions: { Get: () => undefined },
      },
      changed: { Version: () => 1, Fire: () => {} },
      editors: {},
      activeUi: memory.ui,
      activeSessionId: "ses_root",
      T: makeTranslate("en"),
      bump: (key: any) => bumpRevs(state, key),
      fire: () => {},
      memory: (id: string) => memoryOf(id),
      commitUi: () => {},
      setUiField: (ui: any, key: string, value: any) => {
        ui[key] = value
        bumpRevs(state, "ui")
      },
      setQuery: () => {},
      palette: () => palette,
    }
    const view = { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn }
    const r: any = {
      env,
      view,
      props: {},
      sessionId: "ses_root",
      serverId: "local",
      directory: "D:/repo",
      ui: memory.ui,
      palette,
      width: 400,
      height: 700,
      dark: true,
      reducedMotion: false,
      ds: root,
    }
    // Overview totals come from the host payload instead of client-side sums of rows.
    const prior = root.analysis!
    root.analysis = {
      ...prior,
      tools: [{ name: "read", calls: 2, failed: 0, unfinished: 0, total: 0 }],
      toolCallCount: 7,
      sessionSpan: 120_000,
      timing: { ...prior.timing, active: 5000, other: 1500, wall: 6500 },
    } as any
    root.cache.historyPartial = true
    const loading = texts(renderOverview(r))
    assert.equal(loading.filter((text) => text === "Loading…").length, 4, "partial history hides volatile Overview sections")
    assert.equal(loading.includes("7"), false)

    root.cache.historyPartial = false
    const all = texts(renderOverview(r))
    assert.ok(all.includes("$1.1500"), `expected total cost, got ${all.filter((text) => text.startsWith("$")).join(", ")}`)
    assert.ok(all.includes("own $0.4000 + subagents $0.7500"))
    assert.ok(all.includes("includes models.dev estimates"))
    assert.ok(all.some((text) => text.includes("$0.250")))
    assert.ok(all.some((text) => text.includes("$0.500")))
    assert.ok(all.includes("7"), "tool call total uses the host count, not the tool rows")
    assert.ok(all.includes("5.0s"), "active time uses the host timing value")
    assert.ok(all.includes("1.5s"), "other time uses the host timing value")
    assert.ok(all.some((text) => text.includes("2m00s")), "session span uses the host value")
  })
})
