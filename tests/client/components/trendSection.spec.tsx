import assert from "node:assert/strict"
import { describe, test } from "vitest"
import type { TrendSectionProps } from "../../../src/client/components/trendSection.tsx"
import { TrendSection } from "../../../src/client/components/trendSection.tsx"
import type { MilestoneGroup, StepRow } from "../../../src/shared/report.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT, TREND_PITCH } from "../../../src/client/styleMetrics.ts"
import {
  brief,
  briefEntry,
  makeTrendFixture,
  makeTrendUi,
  milestone,
  milestoneMap,
  stepRow,
  trendRow,
  zeroDelta,
  type TrendFixtureOptions,
  type TrendRowLike,
} from "../helpers/trendUi.ts"
import { mount } from "../helpers/mount.tsx"
import { nextFrame, setZoomBox, wheelEvent } from "../helpers/zoom.ts"

function setup(options: TrendFixtureOptions & { steps?: StepRow[]; turns?: number; attachTrendScroll?: (el: HTMLDivElement) => void } = {}) {
  const { ui, calls, signals } = makeTrendUi()
  const steps = options.steps ?? [stepRow()]
  const trend = makeTrendFixture({ ...options, steps, hover: options.hover ?? ui.trendHover })
  const props = {
    session: { steps: () => steps, turnCount: () => options.turns ?? 2 },
    trend,
    timing: {},
    browser: {},
    ui,
    attachTrendScroll: options.attachTrendScroll ?? (() => {}),
    attachTimingScroll: () => {},
    attachBrowserAnchor: () => {},
    attachBrowserSelect: () => {},
    measureTrendWindow: () => {},
    measureTimingWindow: () => {},
    refreshTrendWindow: () => {
      calls.refreshTrendWindow += 1
    },
    refreshTimingWindow: () => {
      calls.refreshTimingWindow += 1
    },
    scrollToBrowser: () => {
      calls.scrollToBrowser += 1
    },
  } as unknown as TrendSectionProps
  const mounted = mount(() => <TrendSection {...props} />)
  return { ...mounted, ui, calls, signals, steps }
}

function button(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>(".oc-segment-btn")].find((node) => node.textContent === label)
  assert.ok(found, `missing ${label} button`)
  return found
}

function click(node: Element): void {
  node.dispatchEvent(new MouseEvent("click", { bubbles: true }))
}


describe("TrendSection", () => {
  test("renders the empty state and the missing-snapshot warning", () => {
    const { container, dispose } = setup({ rows: [], steps: [], turns: 0, missing: 2 })

    assert.equal(container.querySelector(".oc-section-title")?.textContent, "Trend")
    assert.match(container.textContent ?? "", /0 turns · 0 steps/)
    assert.match(container.textContent ?? "", /No steps yet\./)
    assert.match(container.querySelector(".oc-text-warn")?.textContent ?? "", /2 steps lack system\/tools snapshots/)
    assert.equal(container.querySelector(".oc-trend-scroll"), null)
    assert.equal(container.querySelector(".oc-legend"), null)
    assert.equal(container.querySelector(".oc-trend-detail"), null)
    dispose()
  })

  test("renders the active step detail with totals, wait and cache", () => {
    const rows = [
      trendRow({ id: "a1", turn: 1, step: 1, prompt: 120, output: 30, total: 150, byCategory: { ...zeroDelta(), system: 100, user: 50 } }),
      trendRow({
        id: "a2",
        turn: 2,
        step: 1,
        prompt: 200,
        output: 40,
        total: 240,
        wait: 500,
        delegation: 400,
        headerMissing: true,
        byCategory: { ...zeroDelta(), system: 200, tools: 40 },
      }),
    ]
    const steps = [stepRow({ id: "a1" }), stepRow({ id: "a2", cacheRead: 80, cacheWrite: 20 })]
    const { container, dispose } = setup({ rows, steps, cacheRate: "40.00%" })

    const detail = container.querySelector(".oc-trend-detail")!
    assert.equal(detail.querySelector(".oc-trend-meta b")?.textContent, "T2 S1")
    assert.match(detail.querySelector(".oc-trend-meta")?.textContent ?? "", /≈240 tokens/)
    assert.match(detail.querySelector(".oc-trend-meta")?.textContent ?? "", /excludes 500ms user wait/)
    assert.match(detail.querySelector(".oc-trend-meta")?.textContent ?? "", /excludes 400ms subagent wait/)
    assert.match(detail.querySelector(".oc-trend-meta")?.textContent ?? "", /no system\/tools snapshot/)
    assert.match(detail.querySelector(".oc-trend-meta")?.textContent ?? "", /1\.0s/)

    const heroes = [...detail.querySelectorAll(".oc-hero-block")]
    assert.equal(heroes.length, 3)
    assert.match(heroes[0].textContent ?? "", /Input200/)
    assert.match(heroes[1].textContent ?? "", /Output40/)
    assert.match(heroes[2].textContent ?? "", /Cache rate40\.00%cache 80 \/ 20/)

    const chips = [...detail.querySelectorAll(".oc-chip")]
    assert.equal(chips.length, 2)
    assert.equal(chips[0].querySelector(".oc-chip-name")?.textContent, "System Prompt")
    assert.equal(chips[0].querySelector(".oc-chip-value")?.textContent, "200")
    assert.equal(chips[1].querySelector(".oc-chip-name")?.textContent, "Tool Schemas")
    assert.match(chips[1].textContent ?? "", /17%/)
    assert.match(container.querySelector(".oc-text-warn")?.textContent ?? "", /1 steps lack/)
    dispose()
  })

  test("draws milestone flags on the bar, in the active detail and in the legend", () => {
    const rows = [trendRow({ id: "a1" }), trendRow({ id: "a2", turn: 2 })]
    const group = milestone("a2", "skill", 2)
    const { container, calls, dispose } = setup({
      rows,
      milestones: milestoneMap(group),
      milestoneKinds: ["skill"],
    })

    const flags = [...container.querySelectorAll<HTMLElement>(".oc-trend-flags")]
    assert.equal(flags.length, 1)
    assert.equal(flags[0].querySelector(".oc-ribbon-flag-item")?.getAttribute("data-kind"), "skill")
    assert.equal(flags[0].querySelector(".oc-ribbon-flag-count")?.textContent, "2")
    assert.equal(flags[0].querySelector(".oc-ribbon-flag-more"), null)
    assert.equal(flags[0].getAttribute("title"), null)
    flags[0].dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(calls.hoverTrendRow.at(-1), "a2")
    const tip = document.querySelector(".oc-flag-tip")
    assert.ok(tip)
    assert.ok(tip.classList.contains("oc-flag-tip-below"))
    assert.match(tip.textContent ?? "", /T2 S1/)
    assert.match(tip.textContent ?? "", /skill/)
    assert.match(tip.textContent ?? "", /×2/)
    assert.match(tip.textContent ?? "", /click to locate this step/)
    flags[0].dispatchEvent(new MouseEvent("click", { bubbles: true }))
    assert.equal(calls.selectStep.at(-1), "a2")

    const rowsOut = [...container.querySelectorAll(".oc-trend-milestones .oc-milestone-row")]
    assert.equal(rowsOut.length, 1)
    assert.match(rowsOut[0].textContent ?? "", /skill×2/)

    const legend = [...container.querySelectorAll(".oc-legend")].find((node) =>
      node.textContent?.includes("Timeline flags"),
    )
    assert.ok(legend)
    assert.match(legend?.textContent ?? "", /skill/)
    dispose()
  })

  test("keeps one bar tab stop and moves it with arrows", () => {
    const rows = [
      trendRow({ id: "z1", turn: 1, step: 1 }),
      trendRow({ id: "z2", turn: 2, step: 1 }),
      trendRow({ id: "z3", turn: 3, step: 1 }),
    ]
    const { container, dispose } = setup({ rows })

    const bars = [...container.querySelectorAll<HTMLElement>(".oc-trend-bar")]
    assert.deepEqual(bars.map((bar) => bar.tabIndex), [0, -1, -1])
    bars[0].focus()
    bars[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    assert.equal(document.activeElement, bars[1])
    assert.deepEqual(bars.map((bar) => bar.tabIndex), [-1, 0, -1])
    bars[1].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }))
    assert.equal(document.activeElement, bars[2])
    bars[2].dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }))
    assert.equal(document.activeElement, bars[0])
    bars[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }))
    assert.equal(document.activeElement, bars[0])
    dispose()
  })

  test("describes every flag of the selected step", () => {
    const rows = [trendRow({ id: "a1" }), trendRow({ id: "a2", turn: 2 })]
    const group = {
      rowID: "a2",
      lead: "ask" as const,
      total: 1,
      flags: [
        {
          kind: "ask" as const,
          count: 1,
          events: [
            { id: "q1", at: 0, kind: "ask" as const, name: "Ship it?", detail: "Which branch?", failed: false },
          ],
        },
      ],
    }
    const { container, dispose } = setup({ rows, milestones: milestoneMap(group) })

    const row = container.querySelector(".oc-milestone-row")!
    assert.match(row.textContent ?? "", /question/)
    assert.match(row.textContent ?? "", /Ship it\? · Which branch\?/)
    assert.equal(row.getAttribute("title"), "question: Ship it? · Which branch?")
    dispose()
  })

  test("omits the per-step cache figures when the step row is unknown", () => {
    const { container, dispose } = setup({ rows: [trendRow({ id: "a9" })], steps: [] })

    const third = container.querySelectorAll(".oc-hero-block")[2]
    assert.match(third.textContent ?? "", /Cache rate50\.0%/)
    assert.doesNotMatch(third.textContent ?? "", /cache /)
    dispose()
  })

  test("toggles adaptive, overview, duration, granularity and mode", () => {
    const { container, ui, calls, dispose } = setup({ durationLines: ["10,20 30,40"] })

    const adaptive = button(container, "Adaptive")
    click(adaptive)
    assert.equal(ui.trendAdaptive(), true)
    assert.equal(ui.trendOverview(), false)
    assert.equal(calls.refreshTrendWindow, 1)
    assert.ok(adaptive.classList.contains("oc-segment-btn-on"))
    click(adaptive)
    assert.equal(ui.trendAdaptive(), false)
    assert.equal(calls.refreshTrendWindow, 1)

    click(button(container, "Overview"))
    assert.equal(ui.trendOverview(), true)
    assert.ok(container.querySelector(".oc-trend-chart-box"))
    assert.equal(container.querySelector(".oc-trend-scroll"), null)
    click(button(container, "Delta"))
    assert.equal(ui.trendMode(), "delta")
    assert.equal(ui.trendAdaptive(), false)
    click(button(container, "Total"))
    click(button(container, "Overview"))
    assert.equal(ui.trendOverview(), false)
    assert.equal(ui.trendAdaptive(), false)

    click(button(container, "Delta"))
    assert.equal(ui.trendMode(), "delta")
    assert.equal(ui.trendAdaptive(), true)
    assert.ok(button(container, "Delta").classList.contains("oc-segment-btn-on"))
    click(button(container, "Total"))
    assert.equal(ui.trendMode(), "total")

    button(container, "Turns").click()
    assert.equal(ui.granularity(), "turn")
    assert.ok(button(container, "Turns").classList.contains("oc-segment-btn-on"))
    click(button(container, "Steps"))
    assert.equal(ui.granularity(), "step")

    click(button(container, "Duration"))
    assert.equal(ui.trendDuration(), true)
    assert.ok(container.querySelector("svg.oc-trend-overlay"))
    assert.match(container.querySelector(".oc-legend")?.textContent ?? "", /Duration/)
    click(button(container, "Duration"))
    assert.equal(ui.trendDuration(), false)
    assert.equal(container.querySelector("svg.oc-trend-overlay"), null)
    dispose()
  })

  test("shows the delta detail with signed chips and net change", () => {
    const positive = { ...zeroDelta(), system: 5, user: -3 }
    const negative = { ...zeroDelta(), system: -4, user: -1 }
    const rows = [trendRow({ id: "a1", turn: 1, step: 1 }), trendRow({ id: "a2", turn: 2, step: 1 })]
    const { container, ui, dispose } = setup({ rows, deltas: [positive, negative] })

    ui.setTrendMode("delta")
    ui.hoverTrendRow("a1")

    const meta = container.querySelector(".oc-trend-meta")!
    assert.match(meta.textContent ?? "", /\+2/)
    assert.ok(meta.querySelector(".oc-text-good"))
    let chips = [...container.querySelectorAll(".oc-chip")]
    assert.equal(chips.length, 2)
    assert.equal(chips[0].querySelector(".oc-chip-name")?.textContent, "System Prompt")
    assert.equal(chips[0].querySelector(".oc-chip-value")?.textContent, "+5")
    assert.ok(chips[0].querySelector(".oc-text-good"))
    assert.equal(chips[1].querySelector(".oc-chip-value")?.textContent, "-3")
    assert.ok(chips[1].querySelector(".oc-text-bad"))

    ui.hoverTrendRow("a2")
    assert.match(container.querySelector(".oc-trend-meta")?.textContent ?? "", /-5/)
    assert.ok(container.querySelector(".oc-trend-meta .oc-text-bad"))
    chips = [...container.querySelectorAll(".oc-chip")]
    assert.equal(chips.length, 2)
    assert.ok(chips[0].querySelector(".oc-text-bad"))
    dispose()
  })

  test("treats a category missing from a delta map as unchanged", () => {
    const rows = [trendRow({ id: "p0" }), trendRow({ id: "p1", turn: 2 })]
    const partial = { system: 4 } as unknown as Record<string, number>
    const { container, ui, dispose } = setup({ rows, deltas: [{ ...zeroDelta(), system: 4 }, partial] })

    ui.setTrendMode("delta")
    const chips = [...container.querySelectorAll(".oc-chip")]
    assert.equal(chips.length, 1)
    assert.equal(chips[0].querySelector(".oc-chip-value")?.textContent, "+4")
    dispose()
  })

  test("passes the scroll container to the attach callback", () => {
    const seen: HTMLElement[] = []
    const { container, dispose } = setup({ attachTrendScroll: (el) => seen.push(el) })

    const scroll = container.querySelector<HTMLElement>(".oc-trend-scroll")!
    assert.deepEqual(seen, [scroll])
    dispose()
  })
  test("renders the windowed chart, duration overlay and scroll interactions", () => {
    const rows = [
      trendRow({ id: "r0", turn: 1, step: 1 }),
      trendRow({ id: "r1", turn: 1, step: 2 }),
      trendRow({ id: "r2", turn: 2, step: 1 }),
      trendRow({ id: "r3", turn: 2, step: 2 }),
      trendRow({ id: "r4", turn: 2, step: 3 }),
    ]
    const { container, ui, calls, signals, dispose } = setup({
      rows,
      render: { from: 2, to: 3 },
      selected: rows[2],
      legend: [],
      durationLines: ["10,20 30,40", "50,60 70,80"],
    })
    ui.setTrendDuration(true)

    const canvas = container.querySelector<HTMLElement>(".oc-trend-canvas")!
    assert.equal(canvas.style.width, `${5 * TREND_PITCH - TREND_GAP}px`)
    assert.equal(container.querySelectorAll(".oc-trend-axis:not(.oc-trend-axis-left) span").length, 5)
    assert.equal(container.querySelectorAll(".oc-trend-axis-left span").length, 5)

    const plot = container.querySelector(".oc-trend-plot")!
    assert.equal((plot.children[0] as HTMLElement).style.width, `${2 * TREND_PITCH - TREND_GAP}px`)
    assert.equal((plot.children[plot.children.length - 1] as HTMLElement).style.width, `${1 * TREND_PITCH - TREND_GAP}px`)
    assert.equal(container.querySelectorAll(".oc-trend-bar").length, 2)
    assert.ok(container.querySelector(".oc-trend-bar")!.classList.contains("oc-trend-bar-active"))

    const overlay = container.querySelector("svg.oc-trend-overlay")!
    assert.equal(overlay.getAttribute("viewBox"), `0 0 ${5 * TREND_PITCH - TREND_GAP} ${TREND_HEIGHT}`)
    assert.equal(overlay.querySelectorAll("polyline").length, 4)

    const scroll = container.querySelector<HTMLElement>(".oc-trend-scroll")!
    scroll.dispatchEvent(new Event("scroll"))
    assert.deepEqual(calls.rememberChartScroll, ["trend"])
    assert.equal(calls.measureTrendWindow.length, 1)
    scroll.dispatchEvent(new MouseEvent("mouseleave"))
    assert.equal(calls.hoverTrendRow.at(-1), undefined)

    const firstBar = container.querySelector(".oc-trend-bar")!
    firstBar.dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(calls.hoverTrendRow.at(-1), "r2")
    click(firstBar)
    assert.equal(calls.selectStep.at(-1), "r2")

    const segment = firstBar.querySelector<HTMLElement>(".oc-trend-chart-up > div")!
    click(segment)
    assert.equal(calls.selectStep.at(-1), "r2")
    assert.deepEqual(calls.setBrowserFlat, [false])
    assert.deepEqual(calls.setBrowserOpen, ["system"])
    assert.deepEqual(calls.setBrowserRowQuery, [""])
    assert.equal(calls.scrollToBrowser, 1)

    const turns = [...container.querySelectorAll<HTMLButtonElement>(".oc-trend-turn")]
    assert.equal(turns.length, 2)
    assert.equal(turns[0].title, "Turn 1 · 2 steps")
    signals.setTurnStepCounts(new Map([[1, 7]]))
    assert.equal(turns[0].title, "Turn 1 · 7 steps")
    assert.equal(turns[0].getAttribute("aria-label"), "Turn 1 · 7 steps")
    turns[0].dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(calls.hoverTrendRow.at(-1), "r1")
    click(turns[0])
    assert.equal(calls.selectStep.at(-1), "r1")
    assert.ok(turns[0].classList.contains("oc-trend-turn-active"))
    turns[0].parentElement!.dispatchEvent(new MouseEvent("mouseleave"))
    assert.equal(calls.hoverTrendRow.at(-1), undefined)
    turns[0].focus()
    turns[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }))
    assert.equal(document.activeElement, turns[1])
    assert.equal(calls.hoverTrendRow.at(-1), "r4")
    assert.deepEqual(turns.map((turn) => turn.tabIndex), [-1, 0])
    dispose()
  })

  test("hides the duration overlay until lines are available", () => {
    const { container, ui, dispose } = setup({ legend: [], durationLines: [] })
    ui.setTrendDuration(true)

    assert.equal(container.querySelector("svg.oc-trend-overlay"), null)
    assert.match(container.querySelector(".oc-legend")?.textContent ?? "", /Duration/)
    assert.equal(container.querySelectorAll(".oc-legend-item").length, 1)
    dispose()
  })

  test("shows overview step and turn ticks and a clickable turn strip", async () => {
    const rows = [
      trendRow({ id: "r0", turn: 1, step: 1 }),
      trendRow({ id: "r1", turn: 1, step: 2 }),
      trendRow({ id: "r2", turn: 2, step: 1 }),
    ]
    const { container, ui, calls, signals, dispose } = setup({ rows })
    ui.setTrendOverview(true)

    const labels = () => [...container.querySelectorAll<HTMLElement>(".oc-trend-tick .oc-trend-tick-label")].map((node) => node.textContent)
    assert.deepEqual(labels(), ["2", "3"])
    assert.deepEqual(
      [...container.querySelectorAll<HTMLElement>(".oc-trend-tick")].map((node) => node.style.left),
      ["50%", "100%"],
    )

    const turns = [...container.querySelectorAll<HTMLButtonElement>(".oc-trend-turns-overview .oc-trend-turn")]
    assert.equal(turns.length, 2)
    assert.match(turns[0].style.width, /^66\.66/)
    assert.match(turns[1].style.width, /^33\.33/)
    assert.equal(turns[0].title, "Turn 1 · 2 steps")
    assert.equal(turns[0].getAttribute("aria-label"), "Turn 1 · 2 steps")
    signals.setTurnStepCounts(new Map([[1, 7]]))
    assert.equal(turns[0].title, "Turn 1 · 7 steps")
    turns[0].dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(calls.hoverTrendRow.at(-1), "r1")
    assert.ok(turns[0].classList.contains("oc-trend-turn-active"))
    click(turns[0])
    assert.equal(calls.selectStep.at(-1), "r1")
    click(turns[1])
    assert.equal(calls.selectStep.at(-1), "r2")
    turns[0].parentElement!.dispatchEvent(new MouseEvent("mouseleave"))
    assert.equal(calls.hoverTrendRow.at(-1), undefined)

    const scroll = container.querySelector<HTMLElement>(".oc-trend-ribbon-scroll")!
    const canvas = container.querySelector<HTMLElement>(".oc-trend-ribbon-canvas")!
    const axis = container.querySelector<HTMLElement>(".oc-trend-axis-ribbon")!
    setZoomBox(scroll, 400)
    axis.dispatchEvent(wheelEvent({ deltaY: -200, clientX: 100 }))
    await nextFrame()
    assert.ok(parseFloat(canvas.style.width) > 100)
    click(container.querySelector<HTMLButtonElement>(".oc-zoom-chip")!)
    assert.equal(canvas.style.width, "100%")
    turns[0].focus()
    turns[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }))
    assert.equal(document.activeElement, turns[1])
    assert.equal(calls.hoverTrendRow.at(-1), "r2")

    ui.setGranularity("turn")
    assert.deepEqual(labels(), ["1", "2"])
    dispose()
  })

  test("hides overview turn labels that would be clipped and drops the T prefix", async () => {
    const counts = Array.from({ length: 45 }, (_, index) =>
      index === 0 ? 29 : index === 27 ? 2 : index === 24 ? 8 : index === 32 ? 20 : 1,
    )
    const rows = Array.from({ length: 100 }, (_, index) => trendRow({ id: `s${index}`, turn: 1, step: index + 1 }))
    const groups = counts.map((count, index) => ({ turn: index + 1, count, id: `g${index}` }))
    const { container, ui, dispose } = setup({ rows, groups })
    ui.setTrendOverview(true)
    const scroll = container.querySelector<HTMLElement>(".oc-trend-ribbon-scroll")!
    setZoomBox(scroll, 800)
    scroll.dispatchEvent(wheelEvent({ deltaY: 100, clientX: 100 }))
    await nextFrame()
    const labelOf = (turn: number) =>
      [...container.querySelectorAll<HTMLButtonElement>(".oc-trend-turns-overview .oc-trend-turn")][turn - 1]
        ?.querySelector(".oc-trend-turn-label")?.textContent ?? ""
    assert.equal(labelOf(1), "1")
    assert.equal(labelOf(25), "25")
    assert.equal(labelOf(28), "", "turn 28 would be clipped at fit")
    assert.equal(labelOf(45), "")

    scroll.dispatchEvent(wheelEvent({ deltaY: -300, clientX: 100 }))
    await nextFrame()
    assert.equal(labelOf(28), "28", "turn 28 fits once zoomed")
    assert.equal(labelOf(45), "")
    dispose()
  })

  test("marks every fifth step at the top of the detail chart", () => {
    const rows = Array.from({ length: 5 }, (_, index) => trendRow({ id: `s${index}`, turn: 1, step: index + 1 }))
    const { container, ui, dispose } = setup({ rows })
    const flags = [...container.querySelectorAll<HTMLElement>(".oc-trend-step-flag")]
    assert.equal(flags.length, 1)
    assert.equal(flags[0].querySelector(".oc-trend-tick-label")?.textContent, "5")
    assert.equal(flags[0].style.left, `${4 * TREND_PITCH + TREND_BAR - 1}px`)

    ui.setGranularity("turn")
    assert.equal(container.querySelectorAll(".oc-trend-step-flag").length, 0)
    dispose()
  })

  test("zooms the overview ribbon with the wheel and resets from the ×N chip", async () => {
    const rows = [trendRow({ id: "z1", turn: 1, step: 1 }), trendRow({ id: "z2", turn: 2, step: 1 })]
    const { container, ui, dispose } = setup({
      rows,
      ribbon: {
        polygons: [{ category: "system", points: "0,0 1,1 2,2" }],
        max: 100,
      },
    })
    ui.setTrendOverview(true)
    const scroll = container.querySelector<HTMLElement>(".oc-trend-ribbon-scroll")!
    const canvas = container.querySelector<HTMLElement>(".oc-trend-ribbon-canvas")!
    assert.equal(canvas.style.width, "100%")
    assert.equal(container.querySelector(".oc-zoom-chip"), null)

    setZoomBox(scroll, 400)
    scroll.dispatchEvent(wheelEvent({ deltaY: -200, clientX: 100 }))
    await nextFrame()
    assert.ok(parseFloat(canvas.style.width) > 100)
    const chip = container.querySelector<HTMLButtonElement>(".oc-zoom-chip")!
    assert.ok(chip)
    assert.match(chip.textContent ?? "", /^×\d/)
    assert.match(chip.getAttribute("aria-label") ?? "", /Fit width/)
    assert.equal(chip.getAttribute("title"), "Fit width")

    click(chip)
    assert.equal(canvas.style.width, "100%")
    assert.equal(container.querySelector(".oc-zoom-chip"), null)
    dispose()
  })

  test("renders the overview ribbon, marker, milestone flags and pointer events", () => {
    const rows = [
      trendRow({ id: "o1", turn: 1, step: 1 }),
      trendRow({ id: "o2", turn: 2, step: 1, total: 240, afterCompaction: true }),
    ]
    const compaction = milestone("o2", "compaction", 111)
    const { container, ui, calls, dispose } = setup({
      rows,
      selected: rows[1],
      legend: [],
      marker: 500,
      milestones: milestoneMap(compaction),
      ribbonMilestones: [{ index: 1, to: 1, rowID: "o2", x: 95, group: compaction }],
      ribbon: {
        polygons: [
          { category: "system", points: "0,0 1,1 2,2" },
          { category: "user", points: "2,2 3,3 4,4" },
        ],
        max: 240,
      },
    })
    ui.setTrendOverview(true)

    const svg = container.querySelector<SVGSVGElement>("svg.oc-trend-chart-box")!
    assert.ok(svg)
    assert.match(container.textContent ?? "", /whole session · 2 bars · max ≈240/)

    const polygons = [...svg.querySelectorAll("polygon")]
    assert.equal(polygons.length, 2)
    assert.equal(polygons[0].getAttribute("fill"), "#5b8def")
    assert.equal(polygons[0].getAttribute("opacity"), "0.85")
    assert.equal(polygons[1].getAttribute("opacity"), "0.85")
    polygons[0].dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(polygons[0].getAttribute("opacity"), "0.85")
    assert.equal(polygons[1].getAttribute("opacity"), "0.25")
    polygons[1].dispatchEvent(new MouseEvent("mouseleave"))
    assert.equal(polygons[1].getAttribute("opacity"), "0.85")

    const marker = svg.querySelector('line[opacity="0.4"]')!
    assert.equal(marker.getAttribute("x1"), "500")
    const mark = container.querySelector<HTMLElement>(".oc-ribbon-mark")!
    assert.equal(mark.style.left, "95%")
    const flag = container.querySelector<HTMLButtonElement>(".oc-ribbon-flag")!
    assert.ok(flag)
    const label = flag.getAttribute("aria-label") ?? ""
    assert.match(label, /T2 S1/)
    assert.match(label, /compaction ×111/)
    assert.match(label, /click to locate this step/)
    assert.equal(flag.getAttribute("title"), null)
    assert.equal(flag.textContent, "✂9+")
    assert.ok(flag.classList.contains("oc-ribbon-flag-selected"))
    assert.equal(flag.getAttribute("aria-current"), "true")
    flag.dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(calls.hoverTrendRow.at(-1), "o2")
    const tip = document.querySelector(".oc-flag-tip")
    assert.ok(tip)
    assert.match(tip.textContent ?? "", /T2 S1/)
    assert.match(tip.textContent ?? "", /compaction/)
    assert.match(tip.textContent ?? "", /×111/)
    assert.match(tip.textContent ?? "", /click to locate this step/)
    container.querySelector(".oc-trend-ribbon-band")?.dispatchEvent(new MouseEvent("mouseleave"))
    assert.equal(document.querySelector(".oc-flag-tip"), null)
    flag.dispatchEvent(new MouseEvent("mouseenter"))
    click(flag)
    assert.equal(calls.selectStep.at(-1), "o2")
    assert.equal(svg.querySelectorAll("g.oc-trend-ribbon-flag").length, 0)
    assert.equal(svg.querySelectorAll('line[stroke="currentColor"][opacity="0.15"]').length, 4)

    svg.dispatchEvent(new MouseEvent("mousemove", { clientX: 1, bubbles: true }))
    assert.equal(calls.hoverTrendRow.at(-1), "o2")
    svg.dispatchEvent(new MouseEvent("mousemove", { clientX: -5, bubbles: true }))
    assert.equal(calls.hoverTrendRow.at(-1), undefined)
    svg.dispatchEvent(new MouseEvent("click", { clientX: 1, bubbles: true }))
    assert.equal(calls.selectStep.at(-1), "o2")
    const before = calls.selectStep.length
    svg.dispatchEvent(new MouseEvent("click", { clientX: -5, bubbles: true }))
    assert.equal(calls.selectStep.length, before)
    svg.dispatchEvent(new MouseEvent("mouseleave"))
    assert.equal(calls.hoverTrendRow.at(-1), undefined)
    dispose()
  })

  test("keeps the bucket summary when its representative step is pinned", () => {
    const rows = [
      trendRow({ id: "s1", turn: 1, step: 1 }),
      trendRow({ id: "s2", turn: 1, step: 2 }),
      trendRow({ id: "s3", turn: 1, step: 3 }),
    ]
    const own = milestone("s2", "ask")
    const bucket: MilestoneGroup = {
      rowID: "s1",
      lead: "skill",
      total: 5,
      flags: [{ kind: "skill", count: 5 }],
    }
    const { container, ui, dispose } = setup({
      rows,
      selected: rows[1],
      active: rows[1],
      milestones: milestoneMap(own),
      ribbonMilestones: [{ index: 0, to: 2, rowID: "s2", x: 50, group: bucket }],
    })
    ui.setTrendOverview(true)

    const flag = container.querySelector(".oc-ribbon-flag")!
    assert.ok(flag.classList.contains("oc-ribbon-flag-selected"))
    assert.equal(flag.getAttribute("aria-current"), "true")
    const detail = container.querySelector(".oc-trend-detail")!
    assert.match(detail.textContent ?? "", /representative step/)
    assert.match(detail.textContent ?? "", /bucket T1 S1–3/)
    assert.match(detail.textContent ?? "", /skill/)
    assert.match(detail.textContent ?? "", /×5/)
    assert.doesNotMatch(detail.textContent ?? "", /question/)
    assert.ok(container.querySelector(".oc-trend-ribbon-span"))
    dispose()
  })

  test("marks the bucket around a pinned step but keeps that step's own flags", () => {
    const rows = [
      trendRow({ id: "s1", turn: 1, step: 1 }),
      trendRow({ id: "s2", turn: 1, step: 2 }),
      trendRow({ id: "s3", turn: 1, step: 3 }),
    ]
    const own = milestone("s3", "ask", 2)
    const bucket: MilestoneGroup = {
      rowID: "s1",
      lead: "skill",
      total: 5,
      flags: [{ kind: "skill", count: 5 }],
    }
    const { container, ui, dispose } = setup({
      rows,
      selected: rows[2],
      active: rows[2],
      milestones: milestoneMap(own),
      ribbonMilestones: [{ index: 0, to: 2, rowID: "s2", x: 50, group: bucket }],
    })
    ui.setTrendOverview(true)

    const flag = container.querySelector(".oc-ribbon-flag")!
    assert.ok(flag.classList.contains("oc-ribbon-flag-selected"))
    assert.equal(flag.getAttribute("aria-current"), "true")
    const detail = container.querySelector(".oc-trend-detail")!
    assert.doesNotMatch(detail.textContent ?? "", /representative step/)
    assert.doesNotMatch(detail.textContent ?? "", /×5/)
    assert.match(detail.textContent ?? "", /question/)
    assert.match(detail.textContent ?? "", /×2/)
    assert.ok(container.querySelector(".oc-trend-ribbon-span"))
    dispose()
  })

  test("shows the bucket range, representative step and aggregate flags on overview hover", () => {
    const rows = [
      trendRow({ id: "b1", turn: 1, step: 1 }),
      trendRow({ id: "b2", turn: 1, step: 2 }),
      trendRow({ id: "b3", turn: 1, step: 3 }),
    ]
    const own = milestone("b2", "ask", 2)
    const bucket: MilestoneGroup = {
      rowID: "b1",
      lead: "skill",
      total: 5,
      flags: [{ kind: "skill", count: 5, events: [] }],
    }
    const { container, ui, calls, dispose } = setup({
      rows,
      legend: [],
      milestones: milestoneMap(own),
      ribbonMilestones: [{ index: 0, to: 2, rowID: "b2", x: 50, group: bucket }],
    })
    ui.setTrendOverview(true)

    const flag = container.querySelector<HTMLElement>(".oc-ribbon-flag")!
    flag.dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(calls.hoverTrendRow.at(-1), "b2")

    const detail = container.querySelector(".oc-trend-detail")!
    assert.match(detail.textContent ?? "", /representative step/)
    assert.match(detail.textContent ?? "", /bucket T1 S1–3/)
    assert.match(detail.textContent ?? "", /skill/)
    assert.match(detail.textContent ?? "", /×5/)
    assert.doesNotMatch(detail.textContent ?? "", /question/)
    const tip = document.querySelector(".oc-flag-tip")
    assert.ok(tip)
    assert.match(tip.textContent ?? "", /bucket T1 S1–3/)
    assert.match(tip.textContent ?? "", /representative step T1 S2/)
    assert.match(tip.textContent ?? "", /skill/)
    assert.match(tip.textContent ?? "", /×5/)
    assert.match(tip.textContent ?? "", /click to locate this step/)
    const span = container.querySelector(".oc-trend-ribbon-span")!
    assert.equal(span.getAttribute("x"), "0")
    assert.equal(span.getAttribute("width"), "1000")

    container.querySelector(".oc-trend-ribbon-band")?.dispatchEvent(new MouseEvent("mouseleave"))
    assert.equal(document.querySelector(".oc-flag-tip"), null)
    assert.equal(container.querySelector(".oc-trend-ribbon-span"), null)
    assert.doesNotMatch(container.querySelector(".oc-trend-detail")?.textContent ?? "", /×5/)
    dispose()
  })

  test("keeps a merged bucket tooltip to kinds and counts", () => {
    const rows = [trendRow({ id: "c1", turn: 1, step: 1 }), trendRow({ id: "c2", turn: 1, step: 2 })]
    const group: MilestoneGroup = {
      rowID: "c2",
      lead: "skill",
      total: 6,
      flags: [
        {
          kind: "skill",
          count: 2,
          events: [
            { id: "s1", at: 0, kind: "skill", name: "a very long skill event name", failed: false },
            { id: "s2", at: 1, kind: "skill", name: "another long skill event name", failed: false },
          ],
        },
        { kind: "growth", count: 1, value: 2400 },
        { kind: "ask", count: 1 },
        { kind: "spawn", count: 1 },
        { kind: "agent", count: 1 },
        { kind: "model", count: 1 },
      ],
    }
    const { container, ui, dispose } = setup({
      rows,
      ribbonMilestones: [{ index: 0, to: 1, rowID: "c2", x: 50, group }],
    })
    ui.setTrendOverview(true)

    container.querySelector<HTMLElement>(".oc-ribbon-flag")!.dispatchEvent(new MouseEvent("mouseenter"))
    const tip = document.querySelector(".oc-flag-tip")
    assert.ok(tip)
    assert.match(tip.textContent ?? "", /skill/)
    assert.match(tip.textContent ?? "", /×2/)
    assert.match(tip.textContent ?? "", /biggest jump/)
    assert.match(tip.textContent ?? "", /\+2.4k/)
    assert.match(tip.textContent ?? "", /since the last compaction/)
    assert.doesNotMatch(tip.textContent ?? "", /long skill event name/)
    assert.doesNotMatch(tip.textContent ?? "", /model/)
    assert.match(tip.textContent ?? "", /\+1 more/)
    assert.match(tip.textContent ?? "", /click to locate this step/)
    dispose()
  })

  test("centers the milestone flag and marker on a single-bar overview", () => {
    const rows = [trendRow({ id: "only", afterCompaction: true })]
    const flag = milestone("only", "compaction")
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(flag),
      ribbonMilestones: [{ index: 0, to: 0, rowID: "only", x: 50, group: flag }],
    })
    ui.setTrendOverview(true)

    const svg = container.querySelector("svg.oc-trend-chart-box")!
    assert.equal(container.querySelector<HTMLElement>(".oc-ribbon-mark")?.style.left, "50%")
    assert.equal(svg.querySelector('line[opacity="0.4"]')?.getAttribute("x1"), "0")
    assert.equal(svg.querySelectorAll("g.oc-trend-ribbon-flag").length, 0)
    dispose()
  })

  test("renders up to three kinds with their own counts", () => {
    const rows = [trendRow({ id: "m1", turn: 1, step: 1 })]
    const group: MilestoneGroup = {
      rowID: "m1",
      lead: "skill",
      total: 4,
      flags: [
        { kind: "skill", count: 2 },
        { kind: "ask", count: 1 },
        { kind: "spawn", count: 1 },
      ],
    }
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(group),
      ribbonMilestones: [{ index: 0, to: 0, rowID: "m1", x: 50, group }],
    })
    ui.setTrendOverview(true)

    const flag = container.querySelector<HTMLElement>(".oc-ribbon-flag")!
    const flags = [...flag.querySelectorAll<HTMLElement>(".oc-ribbon-flag-item")]
    assert.equal(flags.length, 3)
    assert.equal(flags[0].textContent, "✦2")
    assert.equal(flags[1].textContent, "?")
    assert.equal(flags[2].textContent, "↳")
    assert.equal(container.querySelectorAll(".oc-ribbon-pole").length, 1)
    const svg = container.querySelector("svg.oc-trend-chart-box")!
    assert.equal(svg.querySelectorAll('line[opacity="0.28"]').length, 1)
    assert.equal(svg.querySelector('line[opacity="0.28"]')?.getAttribute("x1"), "500")
    assert.equal(svg.querySelectorAll("circle").length, 1)
    dispose()
  })

  test("marks overview kinds hidden by the icon cap with +N", () => {
    const rows = [trendRow({ id: "h1", turn: 1, step: 1 })]
    const group: MilestoneGroup = {
      rowID: "h1",
      lead: "compaction",
      total: 4,
      flags: [
        { kind: "compaction", count: 1 },
        { kind: "ask", count: 1 },
        { kind: "spawn", count: 1 },
        { kind: "skill", count: 1 },
      ],
    }
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(group),
      ribbonMilestones: [{ index: 0, to: 0, rowID: "h1", x: 50, group }],
    })
    ui.setTrendOverview(true)

    const flags = [...container.querySelectorAll<HTMLElement>(".oc-ribbon-flag-item")]
    assert.equal(flags.length, 3)
    assert.equal(flags[0].querySelector(".oc-ribbon-flag-more"), null)
    assert.equal(flags[2].querySelector(".oc-ribbon-flag-more")?.textContent, "+1")
    const flag = container.querySelector<HTMLElement>(".oc-ribbon-flag")!
    const label = flag.getAttribute("aria-label") ?? ""
    assert.match(label, /skill/)
    assert.match(label, /click to locate this step/)
    flag.dispatchEvent(new MouseEvent("mouseenter"))
    const tip = document.querySelector(".oc-flag-tip")
    assert.ok(tip)
    assert.match(tip.textContent ?? "", /skill/)
    assert.match(tip.textContent ?? "", /click to locate this step/)
    window.dispatchEvent(new Event("scroll"))
    assert.ok(document.querySelector(".oc-flag-tip"))
    window.dispatchEvent(new Event("resize"))
    assert.equal(document.querySelector(".oc-flag-tip"), null)
    dispose()
  })

  test("flips edge markers inward while keeping their step anchor", () => {
    const rows = [
      trendRow({ id: "e1", turn: 1, step: 1 }),
      trendRow({ id: "e2", turn: 1, step: 2 }),
    ]
    const first = milestone("e1", "skill")
    const second = milestone("e2", "ask")
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(first, second),
      ribbonMilestones: [
        { index: 0, to: 0, rowID: "e1", x: 0, group: first },
        { index: 1, to: 1, rowID: "e2", x: 100, group: second },
      ],
    })
    ui.setTrendOverview(true)

    const marks = [...container.querySelectorAll<HTMLElement>(".oc-ribbon-mark")]
    assert.equal(marks.length, 2)
    assert.ok(marks[0].classList.contains("oc-ribbon-mark-start"))
    assert.ok(marks[1].classList.contains("oc-ribbon-mark-end"))
    assert.equal(marks[0].style.left, "0%")
    assert.equal(marks[1].style.left, "100%")
    dispose()
  })

  test("previews the containing bucket while the overview ribbon is hovered", () => {
    const rows = [
      trendRow({ id: "p1", turn: 1, step: 1 }),
      trendRow({ id: "p2", turn: 1, step: 2 }),
      trendRow({ id: "p3", turn: 1, step: 3 }),
    ]
    const first = milestone("p1", "skill")
    const second = milestone("p3", "ask")
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(first, second),
      ribbonMilestones: [
        { index: 0, to: 1, rowID: "p1", x: 20, group: first },
        { index: 2, to: 2, rowID: "p3", x: 80, group: second },
      ],
    })
    ui.setTrendOverview(true)
    const svg = container.querySelector("svg.oc-trend-chart-box")!
    svg.dispatchEvent(new MouseEvent("mousemove", { clientX: 0, bubbles: true }))

    const marks = [...container.querySelectorAll<HTMLElement>(".oc-ribbon-mark")]
    assert.ok(marks[0].classList.contains("oc-ribbon-mark-preview"))
    assert.equal(marks[1].classList.contains("oc-ribbon-mark-preview"), false)
    const preview = container.querySelector(".oc-trend-ribbon-span-preview")!
    assert.equal(preview.getAttribute("x"), "0")
    assert.equal(preview.getAttribute("width"), "500")
    assert.doesNotMatch(container.querySelector(".oc-trend-detail")?.textContent ?? "", /representative step/)

    svg.dispatchEvent(new MouseEvent("mouseleave"))
    assert.equal(container.querySelector(".oc-ribbon-mark-preview"), null)
    assert.equal(container.querySelector(".oc-trend-ribbon-span-preview"), null)
    dispose()
  })

  test("resets the detail scroll when the active step changes", () => {
    const rows = [
      trendRow({ id: "r1", turn: 1, step: 1 }),
      trendRow({ id: "r2", turn: 1, step: 2 }),
    ]
    const first = milestone("r1", "skill")
    const second = milestone("r2", "ask")
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(first, second),
      ribbonMilestones: [
        { index: 0, to: 0, rowID: "r1", x: 20, group: first },
        { index: 1, to: 1, rowID: "r2", x: 80, group: second },
      ],
    })
    ui.setTrendOverview(true)
    const detail = container.querySelector<HTMLElement>(".oc-trend-detail")!
    detail.scrollTop = 40
    const flags = [...container.querySelectorAll<HTMLElement>(".oc-ribbon-flag")]
    flags[0].dispatchEvent(new MouseEvent("mouseenter"))
    assert.equal(detail.scrollTop, 0)
    dispose()
  })

  test("moves overview focus with arrows and keeps one marker tab stop", () => {
    const rows = [
      trendRow({ id: "k1", turn: 1, step: 1 }),
      trendRow({ id: "k2", turn: 1, step: 2 }),
      trendRow({ id: "k3", turn: 1, step: 3 }),
    ]
    const markers = ["k1", "k2", "k3"].map((rowID, index) => ({
      index,
      to: index,
      rowID,
      x: 10 + index * 40,
      group: milestone(rowID, "skill"),
    }))
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(...markers.map((marker) => marker.group)),
      ribbonMilestones: markers,
    })
    ui.setTrendOverview(true)

    const flags = [...container.querySelectorAll<HTMLButtonElement>(".oc-ribbon-flag")]
    assert.equal(flags.length, 3)
    assert.deepEqual(flags.map((flag) => flag.tabIndex), [0, -1, -1])
    flags[0].focus()
    flags[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    assert.equal(document.activeElement, flags[1])
    assert.deepEqual(flags.map((flag) => flag.tabIndex), [-1, 0, -1])
    flags[1].dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }))
    assert.equal(document.activeElement, flags[2])
    flags[2].dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }))
    assert.equal(document.activeElement, flags[0])
    flags[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }))
    assert.equal(document.activeElement, flags[0])
    dispose()
  })

  test("steps between flags and disables the ends", () => {
    const rows = [
      trendRow({ id: "n1", turn: 1, step: 1 }),
      trendRow({ id: "n2", turn: 1, step: 2 }),
      trendRow({ id: "n3", turn: 1, step: 3 }),
    ]
    const markers = ["n1", "n2", "n3"].map((rowID, index) => ({
      index,
      to: index,
      rowID,
      x: 10 + index * 40,
      group: milestone(rowID, "skill"),
    }))
    const { container, ui, calls, dispose } = setup({
      rows,
      milestones: milestoneMap(...markers.map((marker) => marker.group)),
      ribbonMilestones: markers,
    })

    ui.hoverTrendRow("n2")
    const nav = [...container.querySelectorAll<HTMLButtonElement>(".oc-trend-flag-nav button")]
    assert.equal(nav.length, 2)
    assert.equal(container.querySelector(".oc-trend-flag-nav .oc-faint")?.textContent, "2/3")
    click(nav[0])
    assert.equal(calls.selectStep.at(-1), "n1")
    click(nav[1])
    assert.equal(calls.selectStep.at(-1), "n3")

    ui.hoverTrendRow("n1")
    assert.equal(nav[0].disabled, true)
    assert.equal(nav[1].disabled, false)
    ui.hoverTrendRow("n3")
    assert.equal(nav[0].disabled, false)
    assert.equal(nav[1].disabled, true)
    dispose()
  })

  test("jumps every flagged step even when overview markers are packed", () => {
    const rows = [
      trendRow({ id: "p1", turn: 1, step: 1 }),
      trendRow({ id: "p2", turn: 2, step: 1 }),
      trendRow({ id: "p3", turn: 3, step: 1 }),
      trendRow({ id: "p4", turn: 4, step: 1 }),
      trendRow({ id: "p5", turn: 5, step: 1 }),
    ]
    const groups = [milestone("p1", "skill"), milestone("p3", "skill"), milestone("p5", "skill")]
    const { container, ui, calls, dispose } = setup({
      rows,
      milestones: milestoneMap(...groups),
      ribbonMilestones: [{ index: 0, to: 4, rowID: "p3", x: 50, group: milestone("p3", "skill", 3) }],
    })

    ui.hoverTrendRow("p4")
    const nav = [...container.querySelectorAll<HTMLButtonElement>(".oc-trend-flag-nav button")]
    assert.equal(container.querySelector(".oc-trend-flag-nav .oc-faint")?.textContent, "–/3")
    click(nav[1])
    assert.equal(calls.selectStep.at(-1), "p5")
    ui.hoverTrendRow("p4")
    click(nav[0])
    assert.equal(calls.selectStep.at(-1), "p3")

    ui.hoverTrendRow("p3")
    assert.equal(container.querySelector(".oc-trend-flag-nav .oc-faint")?.textContent, "2/3")
    click(nav[1])
    assert.equal(calls.selectStep.at(-1), "p5")
    dispose()
  })

  test("filters milestone kinds from the legend", () => {
    const rows = [trendRow({ id: "f1", turn: 1, step: 1 }), trendRow({ id: "f2", turn: 2, step: 1 })]
    const error = milestone("f1", "error")
    const skill = milestone("f2", "skill")
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(error, skill),
      milestoneKinds: ["error", "skill"],
      ribbonMilestones: [
        { index: 0, to: 0, rowID: "f1", x: 20, group: error },
        { index: 1, to: 1, rowID: "f2", x: 80, group: skill },
      ],
    })

    const picks = [...container.querySelectorAll<HTMLButtonElement>(".oc-legend-pick")]
    assert.equal(picks.length, 2)
    const errorPick = picks.find((pick) => pick.textContent?.includes("error"))!
    const skillPick = picks.find((pick) => pick.textContent?.includes("skill"))!
    assert.equal(errorPick.getAttribute("aria-pressed"), "true")
    assert.equal(container.querySelectorAll(".oc-trend-flags").length, 2)

    click(errorPick)
    assert.equal(errorPick.getAttribute("aria-pressed"), "true")
    assert.equal(skillPick.getAttribute("aria-pressed"), "false")
    assert.equal(container.querySelectorAll(".oc-trend-flags").length, 1)
    assert.equal(container.querySelector(".oc-ribbon-flag-item")?.getAttribute("data-kind"), "error")
    assert.match(container.querySelector(".oc-trend-filter")?.textContent ?? "", /Filter: error/)
    assert.match(container.querySelector(".oc-trend-filter-note")?.textContent ?? "", /Hidden flags: 1/)

    ui.setTrendOverview(true)
    assert.equal(container.querySelectorAll(".oc-ribbon-flag").length, 1)
    assert.match(container.querySelector(".oc-ribbon-flag")?.getAttribute("aria-label") ?? "", /error/)

    assert.ok(container.querySelector(".oc-legend-reset"))
    const clear = container.querySelector<HTMLButtonElement>(".oc-trend-filter-clear")
    assert.ok(clear)
    click(clear)
    assert.equal(container.querySelector(".oc-legend-reset"), null)
    assert.equal(container.querySelector(".oc-trend-filter"), null)
    assert.equal(container.querySelector(".oc-trend-filter-note"), null)
    assert.equal(errorPick.getAttribute("aria-pressed"), "true")
    assert.equal(skillPick.getAttribute("aria-pressed"), "true")
    assert.equal(container.querySelectorAll(".oc-ribbon-flag").length, 2)
    dispose()
  })

  test("falls back to the first slot when a bar is missing from the index", () => {
    const rows = [trendRow({ id: "m0" }), trendRow({ id: "m1", turn: 2 })]
    const deltas = [{ ...zeroDelta(), system: 4 }, { ...zeroDelta(), system: 60 }]
    const { container, ui, dispose } = setup({ rows, deltas, indexOf: () => new Map() })

    ui.setTrendMode("delta")
    const heights = [...container.querySelectorAll(".oc-trend-chart-upper > div")].map((node) => (node as HTMLElement).style.height)
    assert.equal(heights.length, 2)
    assert.equal(heights[0], heights[1])
    dispose()
  })

  test("renders the brief chips, their overflow counts and click targets", () => {
    const inputs = Array.from({ length: 8 }, (_, index) => briefEntry({ id: `i${index}`, name: `in${index}` }))
    const response = Array.from({ length: 7 }, (_, index) => briefEntry({ id: `r${index}`, name: `out${index}` }))
    const { container, calls, dispose } = setup({ rows: [trendRow({ id: "a1" })], brief: brief({ inputs, response }) })

    const rows = [...container.querySelectorAll(".oc-brief-row")]
    assert.equal(rows.length, 3)
    assert.match(rows[0].textContent ?? "", /Userinspect the repo/)
    assert.equal(rows[0].querySelectorAll(".oc-brief-chip").length, 1)
    assert.equal(rows[1].querySelectorAll(".oc-brief-chip").length, 6)
    assert.match(rows[1].querySelector(".oc-faint")?.textContent ?? "", /^\+2$/)
    assert.equal(rows[2].querySelectorAll(".oc-brief-chip").length, 6)
    assert.match(rows[2].querySelector(".oc-faint")?.textContent ?? "", /^\+1$/)

    click(rows[0].querySelector(".oc-brief-chip")!)
    click(rows[1].querySelector(".oc-brief-chip")!)
    click(rows[2].querySelectorAll(".oc-brief-chip")[5])
    assert.deepEqual(calls.focusBrief, [
      ["e1", "a1", false],
      ["i0", "a1", false],
      ["r5", "a1", true],
    ])
    dispose()
  })

  test("falls back to empty brief rows and hides the brief when absent", () => {
    const empty = setup({ rows: [trendRow()], brief: brief({ opener: undefined, inputs: [], response: [] }) })
    const rows = [...empty.container.querySelectorAll(".oc-brief-row")]
    assert.equal(rows.length, 3)
    assert.equal(rows[0].querySelectorAll(".oc-brief-chip").length, 0)
    assert.match(rows[1].textContent ?? "", /Nothing new at this step\./)
    assert.match(rows[2].textContent ?? "", /No response captured\./)
    empty.dispose()

    const absent = setup({ rows: [trendRow()] })
    assert.equal(absent.container.querySelector(".oc-trend-brief"), null)
    absent.dispose()
  })

  test("focuses a windowed bar once the render catches up", async () => {
    const rows = Array.from({ length: 6 }, (_, index) => trendRow({ id: `w${index}`, turn: 1, step: index + 1 }))
    const first = setup({ rows, render: { from: 0, to: 2 } })
    const scroll = first.container.querySelector<HTMLDivElement>(".oc-trend-scroll")!
    const bars = [...first.container.querySelectorAll<HTMLElement>(".oc-trend-bar")]
    assert.equal(bars.length, 3)
    bars[2].focus()
    bars[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))

    const delayed = document.createElement("div")
    delayed.className = "oc-trend-bar"
    delayed.dataset.index = "3"
    delayed.tabIndex = 0
    scroll.append(delayed)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(document.activeElement, delayed)
    assert.ok(scroll.scrollLeft > 0)
    first.dispose()

    const second = setup({ rows, render: { from: 0, to: 2 } })
    const secondBars = [...second.container.querySelectorAll<HTMLElement>(".oc-trend-bar")]
    secondBars[2].focus()
    secondBars[2].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 40))
    assert.notEqual((document.activeElement as HTMLElement | null)?.dataset.index, "3")
    second.dispose()
  })

  test("renders the overview band without a ResizeObserver", () => {
    const rows = [trendRow({ id: "v1" })]
    const group = milestone("v1", "skill")
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(group),
      ribbonMilestones: [{ index: 0, to: 0, rowID: "v1", x: 50, group }],
    })

    const saved = globalThis.ResizeObserver
    globalThis.ResizeObserver = undefined as unknown as typeof ResizeObserver
    try {
      ui.setTrendOverview(true)
    } finally {
      globalThis.ResizeObserver = saved
    }
    assert.ok(container.querySelector(".oc-trend-ribbon-band"))
    ui.setTrendOverview(false)
    ui.setTrendOverview(true)
    assert.ok(container.querySelector(".oc-trend-ribbon-band"))
    dispose()
  })

  test("ignores ribbon keys outside the band and outside the arrow set", () => {
    const rows = [trendRow({ id: "u1" })]
    const group = milestone("u1", "skill")
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(group),
      ribbonMilestones: [{ index: 0, to: 0, rowID: "u1", x: 50, group }],
    })
    ui.setTrendOverview(true)

    const flag = container.querySelector<HTMLButtonElement>(".oc-ribbon-flag")!
    flag.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }))
    container.append(flag)
    flag.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
    dispose()
  })

  test("re-measures the overview band when it resizes", () => {
    const saved = globalThis.ResizeObserver
    const observers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = []
    class CapturingResizeObserver {
      readonly entry: { callback: ResizeObserverCallback; targets: Element[] }
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: [] }
        observers.push(this.entry)
      }
      observe(target: Element): void {
        this.entry.targets.push(target)
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = CapturingResizeObserver as unknown as typeof ResizeObserver
    try {
      const rows = [trendRow({ id: "s1" })]
      const group = milestone("s1", "skill")
      const { container, ui, dispose } = setup({
        rows,
        milestones: milestoneMap(group),
        ribbonMilestones: [{ index: 0, to: 0, rowID: "s1", x: 50, group }],
      })
      ui.setTrendOverview(true)
      const band = container.querySelector<HTMLElement>(".oc-trend-ribbon-band")!
      const bandObserver = observers.find((observer) => observer.targets.includes(band))
      assert.ok(bandObserver)
      Object.defineProperty(band, "clientWidth", { value: 320, configurable: true })
      bandObserver.callback([], undefined as unknown as ResizeObserver)
      assert.ok(container.querySelector(".oc-ribbon-flag"))
      dispose()
    } finally {
      globalThis.ResizeObserver = saved
    }
  })

  test("toggles an active legend filter off", () => {
    const rows = [trendRow({ id: "z1" })]
    const { container, dispose } = setup({
      rows,
      milestones: milestoneMap(milestone("z1", "skill")),
      milestoneKinds: ["skill"],
    })

    const pick = container.querySelector<HTMLButtonElement>(".oc-legend-pick")!
    click(pick)
    assert.ok(container.querySelector(".oc-trend-filter"))
    click(pick)
    assert.equal(container.querySelector(".oc-trend-filter"), null)
    dispose()
  })

  test("navigates flags when the active row has none", () => {
    const rows = [trendRow({ id: "g1" }), trendRow({ id: "g2", turn: 2 })]
    const group = milestone("g1", "skill")
    const { container, calls, dispose } = setup({
      rows,
      active: trendRow({ id: "ghost", turn: 9, step: 9 }),
      milestones: milestoneMap(group),
      milestoneKinds: ["skill"],
      ribbonMilestones: [{ index: 0, to: 1, rowID: "g1", x: 50, group }],
    })

    const nav = [...container.querySelectorAll<HTMLButtonElement>(".oc-trend-flag-nav button")]
    assert.equal(container.querySelector(".oc-trend-flag-nav .oc-faint")?.textContent, "–/1")
    assert.equal(nav[0].disabled, true)
    click(nav[0])
    assert.equal(calls.selectStep.length, 0)
    click(nav[1])
    assert.equal(calls.selectStep.at(-1), "g1")

    click(container.querySelector<HTMLButtonElement>(".oc-legend-pick")!)
    assert.equal(container.querySelector(".oc-trend-filter-note"), null)
    dispose()
  })

  test("labels merged buckets across steps and turns", () => {
    const rows = [
      { ...trendRow({ id: "r1", turn: 1, step: 1 }), steps: 2 },
      { ...trendRow({ id: "r2", turn: 2, step: 1 }), steps: 2 },
      { ...trendRow({ id: "r3", turn: 2, step: 2 }), steps: 2 },
    ] as unknown as TrendRowLike[]
    const group = milestone("r1", "skill", 3)
    const { container, ui, dispose } = setup({
      rows,
      milestones: milestoneMap(group),
      ribbonMilestones: [
        { index: 0, to: 2, rowID: "r1", x: 30, group },
        { index: 1, to: 2, rowID: "r2", x: 80, group },
      ],
    })
    ui.setTrendOverview(true)

    let flags = [...container.querySelectorAll<HTMLButtonElement>(".oc-ribbon-flag")]
    assert.equal(flags.length, 2)
    flags[0].dispatchEvent(new MouseEvent("mouseenter"))
    assert.match(document.querySelector(".oc-flag-tip-head")?.textContent ?? "", /bucket T1 S1 → T2 S2/)

    ui.setGranularity("turn")
    flags = [...container.querySelectorAll<HTMLButtonElement>(".oc-ribbon-flag")]
    flags[0].dispatchEvent(new MouseEvent("mouseenter"))
    assert.match(document.querySelector(".oc-flag-tip-head")?.textContent ?? "", /bucket turns 1–2/)
    flags[1].dispatchEvent(new MouseEvent("mouseenter"))
    assert.match(document.querySelector(".oc-flag-tip-head")?.textContent ?? "", /bucket Turn 2 · 2 steps/)
    dispose()
  })
})
