import assert from "node:assert/strict"
import { describe, test } from "vitest"
import type { Category } from "../../../src/shared/estimate.ts"
import type { TokenStepRow } from "../../../src/shared/tokens.ts"
import type { MilestoneGroup } from "../../../src/shared/milestones.ts"
import { TrendChartBar } from "../../../src/client/components/trendChart.tsx"
import { TREND_HEIGHT } from "../../../src/client/styleMetrics.ts"
import { mount } from "../helpers/mount.tsx"

const zero = (): Record<Category, number> => ({
  system: 0,
  tools: 0,
  user: 0,
  injected: 0,
  skills: 0,
  assistant: 0,
  reasoning: 0,
  toolCalls: 0,
  toolResults: 0,
})


const row = (patch: Partial<TokenStepRow> = {}): TokenStepRow =>
  ({
    id: "a1",
    turn: 1,
    step: 1,
    at: Date.UTC(2026, 10, 16, 8, 41),
    prompt: 100,
    total: 100,
    byCategory: { ...zero(), system: 50, user: 50 },
    headerMissing: false,
    headerPending: false,
    afterCompaction: false,
    duration: 1000,
    wait: 0,
    ...patch,
  }) as TokenStepRow

function bar(patch: Partial<TokenStepRow> = {}, mode: "total" | "delta" = "total") {
  let hovered: string | undefined
  let selected: string | undefined
  let picked: Category | undefined
  const mounted = mount(() => (
    <TrendChartBar
      row={row(patch)}
      label="Step 1"
      delta={{ ...zero(), system: 2, user: -1 }}
      mode={mode}
      maxTotal={100}
      maxUp={2}
      maxDown={1}
      selected={false}
      hovered={false}
      onHover={(id) => (hovered = id)}
      onSelect={(id) => (selected = id)}
      onPick={(category) => (picked = category)}
    />
  ))
  return { ...mounted, hovered: () => hovered, selected: () => selected, picked: () => picked }
}

describe("TrendChartBar", () => {
  test("stacks the non-empty categories up to the chart height", () => {
    const view = bar()
    const segments = [...view.container.querySelectorAll(".oc-trend-chart-up > div")]
    assert.equal(segments.length, 2)
    assert.equal((segments[0] as HTMLElement).style.height, `${TREND_HEIGHT / 2}px`)
    assert.equal((segments[0] as HTMLElement).style.backgroundColor, "rgb(91, 141, 239)")
    assert.equal(view.container.querySelector(".oc-trend-flag-pole"), null)
    assert.equal(view.container.querySelector(".oc-trend-flag-foot"), null)
    view.dispose()
  })

  test("marks a compaction with the scissors caption", () => {
    const view = bar({ afterCompaction: true })
    assert.equal(view.container.querySelector(".oc-trend-chart-caption")?.textContent, "✂")
    view.dispose()
  })

  test("shows the lead milestone glyph, links its hover and click, and folds the rest into the tooltip", () => {
    const group = {
      rowID: "a1",
      lead: "error" as const,
      total: 3,
      flags: [
        { kind: "error" as const, count: 1 },
        { kind: "skill" as const, count: 2 },
      ],
    }
    let hovered: string | undefined
    let selected: string | undefined
    let picks = 0
    const { container, dispose } = mount(() => (
      <TrendChartBar
        row={row()}
        label="Step 1"
        delta={{ ...zero(), system: 2, user: -1 }}
        mode="total"
        maxTotal={100}
        maxUp={2}
        maxDown={1}
        selected
        hovered={false}
        milestones={group}
        onHover={(id) => (hovered = id)}
        onSelect={(id) => {
          picks += 1
          selected = id
        }}
      />
    ))

    const flags = container.querySelector(".oc-trend-flags")!
    assert.ok(flags.classList.contains("oc-trend-flags-selected"))
    assert.equal(container.querySelectorAll(".oc-trend-flag-pole").length, 1)
    assert.equal(container.querySelectorAll(".oc-trend-flag-foot").length, 1)
    assert.equal(flags.getAttribute("title"), null)
    assert.ok(flags.querySelector(".oc-ribbon-flag-item"))
    assert.equal(flags.querySelector(".oc-ribbon-flag-glyph")?.textContent, "!")
    assert.equal(flags.querySelector(".oc-ribbon-flag-more")?.textContent, "+1")
    assert.match(container.querySelector(".oc-trend-bar")?.getAttribute("aria-label") ?? "", /error · skill ×2/)

    flags.dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(hovered, "a1")
    const tip = document.querySelector(".oc-flag-tip")
    assert.ok(tip)
    assert.match(tip.textContent ?? "", /Step 1/)
    assert.match(tip.textContent ?? "", /error/)
    assert.match(tip.textContent ?? "", /skill/)
    assert.match(tip.textContent ?? "", /×2/)
    assert.match(tip.textContent ?? "", /click to locate this step/)
    flags.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    assert.equal(selected, "a1")
    assert.equal(picks, 1)
    container.querySelector(".oc-trend-bar")?.dispatchEvent(new MouseEvent("mouseleave"))
    assert.equal(document.querySelector(".oc-flag-tip"), null)
    container.querySelector(".oc-trend-bar")?.dispatchEvent(new Event("focus"))
    assert.ok(document.querySelector(".oc-flag-tip"))
    container.querySelector(".oc-trend-bar")?.dispatchEvent(new Event("blur"))
    assert.equal(document.querySelector(".oc-flag-tip"), null)
    dispose()
  })

  test("caps the bar-top count so a wide flag stays inside the bar pitch", () => {
    const group = {
      rowID: "a1",
      lead: "spawn" as const,
      total: 12,
      flags: [{ kind: "spawn" as const, count: 12 }],
    }
    const { container, dispose } = mount(() => (
      <TrendChartBar
        row={row()}
        label="Step 1"
        delta={{ ...zero(), system: 2, user: -1 }}
        mode="total"
        maxTotal={100}
        maxUp={2}
        maxDown={1}
        selected={false}
        hovered={false}
        milestones={group}
        onHover={() => {}}
        onSelect={() => {}}
      />
    ))

    const flags = container.querySelector(".oc-trend-flags")!
    assert.ok(flags.querySelector(".oc-ribbon-flag-item"))
    assert.equal(flags.querySelector(".oc-ribbon-flag-more"), null)
    assert.equal(flags.querySelector(".oc-ribbon-flag-count")?.textContent, "9+")
    dispose()
  })

  test("links keyboard focus to hover and clears it on blur", () => {
    const view = bar()
    const root = view.container.querySelector(".oc-trend-bar")!
    root.dispatchEvent(new Event("focus"))
    assert.equal(view.hovered(), "a1")
    root.dispatchEvent(new Event("blur"))
    assert.equal(view.hovered(), undefined)
    view.dispose()
  })

  test("reports hover, selection and a picked category", () => {
    const view = bar()
    const root = view.container.querySelector(".oc-trend-bar")!
    root.dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(view.hovered(), "a1")
    root.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    assert.equal(view.selected(), "a1")
    view.container.querySelector(".oc-trend-chart-up > div")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    assert.equal(view.picked(), "system")
    view.dispose()
  })

  test("picks a category from either delta half without selecting the bar", () => {
    const view = bar({}, "delta")
    const upper = view.container.querySelector(".oc-trend-chart-upper > div")!
    const lower = view.container.querySelector(".oc-trend-chart-lower > div")!
    upper.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    lower.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    assert.equal(view.picked(), "user")
    assert.equal(view.selected(), undefined)
    view.dispose()
  })

  test("renders without a category picker", () => {
    const { container, dispose } = mount(() => (
      <TrendChartBar
        row={row()}
        label="Step 1"
        delta={{ ...zero(), system: 2, user: -1 }}
        mode="total"
        maxTotal={100}
        maxUp={2}
        maxDown={1}
        selected
        hovered
        onHover={() => {}}
        onSelect={() => {}}
      />
    ))

    assert.ok(container.querySelector(".oc-trend-bar-active"))
    const segment = container.querySelector(".oc-trend-chart-up > div")!
    segment.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    assert.equal(container.querySelectorAll(".oc-trend-chart-up > div").length, 2)
    dispose()
  })

  test("selects on Enter and Space only", () => {
    const view = bar()
    const root = view.container.querySelector(".oc-trend-bar")!
    rootdispatch(root, "a")
    assert.equal(view.selected(), undefined)
    rootdispatch(root, "Enter")
    assert.equal(view.selected(), "a1")
    rootdispatch(root, " ")
    assert.equal(view.selected(), "a1")
    view.dispose()
  })

  test("splits gains and losses in delta mode", () => {
    const view = bar({}, "delta")
    assert.equal(view.container.querySelectorAll(".oc-trend-chart-upper > div").length, 1)
    assert.equal(view.container.querySelectorAll(".oc-trend-chart-lower > div").length, 1)
    assert.equal((view.container.querySelector(".oc-trend-chart-upper > div") as HTMLElement).style.height, `${TREND_HEIGHT / 2}px`)
    assert.equal((view.container.querySelector(".oc-trend-chart-lower > div") as HTMLElement).style.height, `${TREND_HEIGHT / 2}px`)
    view.dispose()
  })

  test("moves focus across row-indexed bars", () => {
    const { container, dispose } = mount(() => (
      <div class="oc-trend-plot">
        {plotBar({ id: "a1" }, 0, 3)}
        {plotBar({ id: "a2" }, 1, 3)}
        {plotBar({ id: "a3" }, 2, 3)}
      </div>
    ))
    const bars = [...container.querySelectorAll<HTMLElement>(".oc-trend-bar")]
    bars[0].focus()
    rootdispatch(bars[0], "ArrowRight")
    assert.equal(document.activeElement, bars[1])
    rootdispatch(bars[1], "End")
    assert.equal(document.activeElement, bars[2])
    rootdispatch(bars[2], "Home")
    assert.equal(document.activeElement, bars[0])
    rootdispatch(bars[0], "ArrowLeft")
    assert.equal(document.activeElement, bars[0])
    dispose()
  })

  test("asks the parent to focus a row that is not rendered", () => {
    const focused: number[] = []
    const { container, dispose } = mount(() => (
      <div class="oc-trend-plot">
        {plotBar({ id: "a1" }, 1, 5, (index) => focused.push(index))}
        {plotBar({ id: "a2" }, 4, 5, (index) => focused.push(index))}
      </div>
    ))
    const bars = [...container.querySelectorAll<HTMLElement>(".oc-trend-bar")]
    rootdispatch(bars[0], "ArrowRight")
    rootdispatch(bars[0], "Home")
    assert.deepEqual(focused, [2, 0])
    rootdispatch(bars[1], "ArrowRight")
    assert.deepEqual(focused, [2, 0])
    dispose()
  })

  test("moves focus between bars without row indexes", () => {
    const { container, dispose } = mount(() => (
      <div class="oc-trend-plot">
        {plotBar({ id: "b1" })}
        {plotBar({ id: "b2" })}
        {plotBar({ id: "b3" })}
      </div>
    ))
    const bars = [...container.querySelectorAll<HTMLElement>(".oc-trend-bar")]
    bars[0].focus()
    rootdispatch(bars[0], "ArrowRight")
    assert.equal(document.activeElement, bars[1])
    rootdispatch(bars[1], "End")
    assert.equal(document.activeElement, bars[2])
    rootdispatch(bars[2], "Home")
    assert.equal(document.activeElement, bars[0])
    rootdispatch(bars[0], "ArrowLeft")
    assert.equal(document.activeElement, bars[0])
    dispose()
  })

  test("ignores arrow keys outside the plot band", () => {
    const { container, dispose } = mount(() => plotBar({ id: "c1" }))
    const barEl = container.querySelector<HTMLElement>(".oc-trend-bar")!
    barEl.focus()
    rootdispatch(barEl, "ArrowRight")
    assert.equal(document.activeElement, barEl)
    dispose()
  })

  test("scrolls the next bar into view", () => {
    const scrolled: Element[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this)
    }
    try {
      const { container, dispose } = mount(() => (
        <div class="oc-trend-plot">
          {plotBar({ id: "d1" }, 0, 2)}
          {plotBar({ id: "d2" }, 1, 2)}
        </div>
      ))
      const bars = [...container.querySelectorAll<HTMLElement>(".oc-trend-bar")]
      rootdispatch(bars[0], "ArrowRight")
      assert.deepEqual(scrolled, [bars[1]])
      dispose()

      const plain = mount(() => (
        <div class="oc-trend-plot">
          {plotBar({ id: "e1" })}
          {plotBar({ id: "e2" })}
        </div>
      ))
      const plainBars = [...plain.container.querySelectorAll<HTMLElement>(".oc-trend-bar")]
      rootdispatch(plainBars[0], "ArrowRight")
      assert.deepEqual(scrolled, [bars[1], plainBars[1]])
      plain.dispose()
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  test("leaves the duration out of the flag tooltip when the step is still running", () => {
    const group: MilestoneGroup = {
      rowID: "a1",
      lead: "skill",
      total: 1,
      flags: [{ kind: "skill", count: 1 }],
    }
    const { container, dispose } = mount(() => (
      <TrendChartBar
        row={row({ duration: undefined })}
        label="Step 1"
        delta={{ ...zero(), system: 2, user: -1 }}
        mode="total"
        maxTotal={100}
        maxUp={2}
        maxDown={1}
        selected={false}
        hovered={false}
        milestones={group}
        onHover={() => {}}
        onSelect={() => {}}
      />
    ))
    container.querySelector(".oc-trend-flags")!.dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(document.querySelector(".oc-flag-tip-meta")?.textContent, "≈100 tokens")
    dispose()
  })
})

function plotBar(
  patch: Partial<TokenStepRow>,
  rowIndex?: number,
  rowCount?: number,
  onFocusIndex?: (index: number) => void,
) {
  return (
    <TrendChartBar
      row={row(patch)}
      label="Step"
      delta={{ ...zero(), system: 2, user: -1 }}
      mode="total"
      maxTotal={100}
      maxUp={2}
      maxDown={1}
      selected={false}
      hovered={false}
      rowIndex={rowIndex}
      rowCount={rowCount}
      onHover={() => {}}
      onSelect={() => {}}
      onFocusIndex={onFocusIndex}
    />
  )
}

function rootdispatch(root: Element, key: string): void {
  root.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
}
