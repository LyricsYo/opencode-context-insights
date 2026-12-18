import assert from "node:assert/strict"
import { describe, test } from "vitest"
import { at } from "../shared/fixtures.ts"
import type { BrowserGroup, EventRow, TokenStepRow } from "../../src/shared/report.ts"
import { buildBrowserModel } from "../../src/gui/browser.ts"
import { color } from "../../src/gui/components.ts"
import { buildTimingModel } from "../../src/gui/timing.ts"
import { buildTrendModel } from "../../src/gui/trend.ts"

const t = (key: string) => key

function tokenStep(id: string, turn: number, step: number, total: number): TokenStepRow {
  return {
    id,
    at: at(turn),
    turn,
    step,
    total,
    prompt: total,
    output: 10,
    duration: 1000,
    wait: 0,
    delegation: 0,
    afterCompaction: false,
    headerMissing: false,
    byCategory: {
      system: total / 5,
      tools: total / 5,
      user: total / 5,
      injected: 0,
      skills: 0,
      assistant: 0,
      reasoning: 0,
      toolCalls: total / 5,
      toolResults: total / 5,
    },
  } as unknown as TokenStepRow
}

describe("native GUI models", () => {
  test("builds trend and timing models from step rows", () => {
    const tokens = [tokenStep("a1", 1, 1, 100), tokenStep("a2", 2, 1, 150)]
    const steps = tokens.map((row) => ({
      ...row,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
      agent: "build",
    }))
    const trend = buildTrendModel({
      t,
      view: "browser",
      granularity: "step",
      browserFlat: false,
      browserOpen: undefined,
      selected: "a2",
      selectedStep: steps[1],
      tokenSteps: tokens,
      tokenTurns: [],
      turnStepCounts: new Map([[1, 1], [2, 1]]),
      steps,
      events: [] as EventRow[],
      trendMode: "total",
      trendHover: undefined,
      adaptive: true,
    })
    assert.equal(trend.trendRows.length, 2)
    assert.equal(trend.trendActive?.id, "a2")
    assert.equal(trend.trendDeltas.length, 2)
    assert.equal(trend.trendGroups.length, 2)

    const timing = buildTimingModel({
      t,
      view: "browser",
      stepTiming: [
        { ...steps[0], ttft: 100, split: false, gen: 200, reasoning: 0, text: 0, toolArgs: 0, genLeftover: 0, tool: 50, question: 0, overhead: 10 },
        { ...steps[1], ttft: 150, split: false, gen: 300, reasoning: 0, text: 0, toolArgs: 0, genLeftover: 0, tool: 70, question: 20, overhead: 10 },
      ] as any,
      turnTiming: [],
      granularity: "step",
      hover: "a1",
      selectedStep: steps[1],
    })
    assert.equal(timing.rows.length, 2)
    assert.equal((timing.timingTrendActive as any)?.id, "a1")
    assert.equal(timing.timingRibbon.polygons.length > 0, true)
  })

  test("builds browser groups, deltas and flat results", () => {
    const group = (key: any, tokens: number, rows: any[]): BrowserGroup => ({ key, tokens, rows })
    const groups = [
      group("tools", 30, [
        { id: "t1", kind: "toolSchema", name: "read", preview: "Read", tokens: 20, at: 1, calls: 2 },
        { id: "t2", kind: "toolSchema", name: "shell", preview: "Shell", tokens: 10, at: 2, calls: 1 },
      ]),
      group("user", 10, [{ id: "u1", kind: "user", name: "User", preview: "hello", tokens: 10, at: 3 }]),
    ]
    const base = [group("tools", 20, []), group("user", 10, [{ id: "u0", kind: "user", name: "User", preview: "old", tokens: 10, at: 0 }])]
    const model = buildBrowserModel({
      view: "browser",
      browserLive: false,
      trendPreview: undefined,
      trendPreviewStep: undefined,
      groups,
      deltaGroups: base,
      browserDelta: "step",
      latestDone: undefined,
      selectedStep: undefined,
      browserOpen: "tools",
      browserAll: false,
      browserFlat: true,
      browserRowQuery: "",
      browserQuery: "",
      toolSort: "calls",
    })
    assert.equal(model.browserTotal, 40)
    assert.equal(model.browserDeltas.tools?.tokens, 10)
    assert.equal(model.browserOpenRows[0].name, "read")
    assert.equal(model.browserFlatRows.length, 3)
    assert.equal(model.signed(10), "+10")
    assert.equal(model.signed(-10), "−10")
  })

  test("converts hex and hsl colors for Rune UI props", () => {
    const ui = { hex: (value: string) => value }
    assert.equal(color(ui as any, "#112233"), "#112233")
    assert.equal(color(ui as any, "hsl(0 58% 52%)"), "#cc3e3e")
    assert.equal(color(ui as any, "accent"), "accent")
  })
})
