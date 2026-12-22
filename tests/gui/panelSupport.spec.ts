import assert from "node:assert/strict"
import { beforeEach, describe, test } from "vitest"
import {
  absoluteFilePath,
  COMMAND_GLYPH,
  commandDurationColor,
  defaultPanelUi,
  FILE_FILTERS,
  fileGlyphOf,
  fileHref,
  filePreviewKind,
  isImagePath,
  outsidePreviewInstanceOf,
  outsidePreviewPathOf,
  panelMemory,
  panelMemoryOf,
  previewInstanceOf,
  previewInstanceTarget,
  previewPathOf,
  resetPanelMemory,
  restorePanelMemory,
  serializePanelMemory,
  previewableFile,
  resolveLocalLink,
  revealScrollLeft,
  splitFilePath,
  stackedRibbon,
  toFileUrl,
  visibleWindowOf,
  workspaceReadPath,
} from "../../src/gui/panelSupport.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT } from "../../src/gui/styleMetrics.ts"

describe("commandDurationColor", () => {
  test("marks slow and very slow runs only", () => {
    assert.equal(commandDurationColor(5_000), undefined)
    assert.equal(commandDurationColor(10_000), "#c9a227")
    assert.equal(commandDurationColor(59_999), "#c9a227")
    assert.equal(commandDurationColor(60_000), "#d64545")
  })
})

describe("file helpers", () => {
  test("recognises image paths case-insensitively", () => {
    assert.equal(isImagePath("a/b/shot.PNG"), true)
    assert.equal(isImagePath("a/b/shot.webp"), true)
    assert.equal(isImagePath("a/b/shot.txt"), false)
  })

  test("maps extensions to glyph labels with a neutral fallback", () => {
    assert.deepEqual(fileGlyphOf("src/a.ts"), { label: "TS", color: "#3b82f6" })
    assert.deepEqual(fileGlyphOf("logo.svg"), { label: "IMG", color: "#8b5cf6" })
    assert.deepEqual(fileGlyphOf("README"), { label: "·", color: "#94a3b8" })
  })

  test("splits on the last slash of either kind", () => {
    assert.deepEqual(splitFilePath("src/lib/a.ts"), { dir: "src/lib/", base: "a.ts" })
    assert.deepEqual(splitFilePath("src\\lib\\a.ts"), { dir: "src\\lib\\", base: "a.ts" })
    assert.deepEqual(splitFilePath("a.ts"), { dir: "", base: "a.ts" })
  })

  test("only offers a preview for known text and image extensions", () => {
    assert.equal(previewableFile("a.ts"), true)
    assert.equal(previewableFile("D:/x/report.PDF"), false)
    assert.equal(previewableFile("notes.md"), true)
    assert.equal(previewableFile("archive.tar.gz"), false)
    assert.equal(previewableFile("README"), false)
    assert.equal(previewableFile(".gitignore"), false)
  })

  test("classifies the rich preview formats", () => {
    assert.equal(filePreviewKind("site/INDEX.HTML"), "html")
    assert.equal(filePreviewKind("page.htm"), "html")
    assert.equal(filePreviewKind("docs/guide.md"), "markdown")
    assert.equal(filePreviewKind("notes.markdown"), "markdown")
    assert.equal(filePreviewKind("post.mdx"), "markdown")
    assert.equal(filePreviewKind("shots/a.PNG"), "image")
    assert.equal(filePreviewKind("shots/vector.svg"), "image")
    assert.equal(filePreviewKind("shots/photo.avif"), "image")
    assert.equal(filePreviewKind("main.ts"), undefined)
    assert.equal(filePreviewKind("README"), undefined)
    assert.equal(filePreviewKind(".gitignore"), undefined)
  })

  test("joins relative paths to the workspace and builds file URLs", () => {
    assert.equal(fileHref("D:\\repo\\a.md", "D:/repo"), "D:\\repo\\a.md")
    assert.equal(fileHref("\\\\server\\share\\a.md", "D:/repo"), "\\\\server\\share\\a.md")
    assert.equal(fileHref("/abs/a.md", "D:/repo"), "/abs/a.md")
    assert.equal(fileHref("src/a.md", "D:/repo"), "D:/repo/src/a.md")
    assert.equal(fileHref("./src/a.md", "D:/repo/"), "D:/repo/src/a.md")
    assert.equal(toFileUrl("D:\\repo\\a.md"), "file:///D:/repo/a.md")
    assert.equal(toFileUrl("/tmp/a.md"), "file:///tmp/a.md")
  })

  test("builds encoded server workspace read paths with a location", () => {
    assert.equal(
      workspaceReadPath("docs/My File.md", "D:/repo"),
      "/api/fs/read/docs/My%20File.md?location%5Bdirectory%5D=D%3A%2Frepo",
    )
    assert.equal(workspaceReadPath("a\\b#c.png", ""), "/api/fs/read/a/b%23c.png")
  })

  test("round-trips preview instance ids and rejects unsafe paths", () => {
    const instance = previewInstanceOf("src/My File.md")
    assert.equal(instance, "p1.src%2FMy%20File.md")
    assert.equal(previewInstanceOf("src\\a.md"), "p1.src%2Fa.md")
    assert.equal(previewPathOf(instance!), "src/My File.md")
    assert.equal(previewPathOf("p1.src%5Ca.md"), "src/a.md")
    assert.equal(previewPathOf("other"), undefined)
    assert.equal(previewPathOf("p1.%E0%A4%A"), undefined)
    assert.equal(previewPathOf("p1."), undefined)
    assert.equal(previewInstanceOf(""), undefined)
    assert.equal(previewInstanceOf("/abs/a.md"), undefined)
    assert.equal(previewInstanceOf("C:/a.md"), undefined)
    assert.equal(previewInstanceOf("C:\\a.md"), undefined)
    assert.equal(previewInstanceOf("a//b.md"), undefined)
    assert.equal(previewInstanceOf("a/./b.md"), undefined)
    assert.equal(previewInstanceOf("a/../b.md"), undefined)
  })

  test("round-trips absolute preview instance ids outside the workspace", () => {
    assert.equal(absoluteFilePath("src/a.md", "D:/repo"), "D:/repo/src/a.md")
    assert.equal(absoluteFilePath("../other/a.md", "D:/repo"), "D:/other/a.md")
    assert.equal(absoluteFilePath("../../../../a.md", "D:/repo"), "D:/a.md")
    assert.equal(absoluteFilePath("D:\\repo\\..\\other\\a.md", "ignored"), "D:/other/a.md")
    assert.equal(absoluteFilePath("D:/repo//a/./b.md", "ignored"), "D:/repo/a/b.md")
    assert.equal(absoluteFilePath("/tmp/../var/a.txt", "ignored"), "/var/a.txt")
    assert.equal(absoluteFilePath("/a.md", ""), "/a.md")
    assert.equal(absoluteFilePath("//server/share/a.md", "ignored"), undefined)
    assert.equal(absoluteFilePath("D:/", "ignored"), undefined)
    assert.equal(absoluteFilePath("/", "ignored"), undefined)
    assert.equal(absoluteFilePath("a.md", ""), undefined)
    const win = outsidePreviewInstanceOf("D:\\repo\\a.md")
    assert.equal(win, `p2.${encodeURIComponent("D:/repo/a.md")}`)
    assert.equal(outsidePreviewPathOf(win!), "D:/repo/a.md")
    assert.equal(outsidePreviewInstanceOf("/tmp/a.md"), `p2.${encodeURIComponent("/tmp/a.md")}`)
    assert.equal(outsidePreviewInstanceOf("rel/a.md"), undefined)
    assert.equal(outsidePreviewInstanceOf("//server/share/a.md"), undefined)
    assert.equal(outsidePreviewPathOf("p1.src%2Fa.md"), undefined)
    assert.equal(outsidePreviewPathOf("p2.%E0%A4%A"), undefined)
    assert.equal(outsidePreviewPathOf("p2.rel%2Fa.md"), undefined)
    assert.deepEqual(previewInstanceTarget("p1.src%2Fa.md"), { path: "src/a.md", outside: false })
    assert.deepEqual(previewInstanceTarget(win!), { path: "D:/repo/a.md", outside: true })
    assert.equal(previewInstanceTarget("other"), undefined)
  })

  test("resolves relative Markdown links within the workspace", () => {
    assert.equal(resolveLocalLink("", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink("#usage", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink("https://example.com/a", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink("mailto:a@b.c", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink("//example.com/a", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink("other.md?x=1#part", "docs/readme.md"), "docs/other.md")
    assert.equal(resolveLocalLink("other.md#part", "docs/readme.md"), "docs/other.md")
    assert.equal(resolveLocalLink("other.md", "docs/readme.md"), "docs/other.md")
    assert.equal(resolveLocalLink("?query", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink("folder/", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink("my%20file.md", "docs/readme.md"), "docs/my file.md")
    assert.equal(resolveLocalLink("bad%E0%A4%A.md", "docs/readme.md"), "docs/bad%E0%A4%A.md")
    assert.equal(resolveLocalLink("/abs.md", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink("%2Fabs.md", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink("./a.md", "docs\\sub\\readme.md"), "docs/sub/a.md")
    assert.equal(resolveLocalLink("docs//a.md", "readme.md"), "docs/a.md")
    assert.equal(resolveLocalLink("../img/a.png", "docs/readme.md"), "img/a.png")
    assert.equal(resolveLocalLink("../../a.md", "docs/readme.md"), undefined)
    assert.equal(resolveLocalLink(".", "readme.md"), undefined)
  })
})

describe("panelMemoryOf", () => {
  beforeEach(() => panelMemory.clear())

  test("creates the default view and UI state", () => {
    const memory = panelMemoryOf("ses_a")
    assert.equal(memory.view, "overview")
    assert.equal(memory.sections.size, 0)
    assert.deepEqual(memory.ui, defaultPanelUi())
    assert.equal(memory.ui.eventLimit, 50)
    assert.deepEqual(memory.ui.eventKinds, ["inject", "skill", "compaction", "model", "agent", "ask", "spawn", "error"])
  })

  test("resets all remembered sessions", () => {
    panelMemoryOf("ses_reset")
    resetPanelMemory()
    assert.equal(panelMemory.size, 0)
  })

  test("returns the same memory and keeps the newest 32 sessions", () => {
    assert.equal(panelMemoryOf("ses_a"), panelMemoryOf("ses_a"))
    panelMemory.clear()
    for (let index = 0; index < 33; index++) panelMemoryOf(`ses_${index}`)
    assert.equal(panelMemory.size, 32)
    assert.equal(panelMemory.has("ses_0"), false)
    assert.equal(panelMemory.has("ses_32"), true)
  })

  test("serializes and restores panel state across hot reloads", () => {
    panelMemory.clear()
    const a = panelMemoryOf("ses_a")
    a.view = "browser"
    a.ui.view = "browser"
    a.ui.selected = "step_2"
    a.ui.granularity = "turn"
    a.ui.browserFlat = true
    a.ui.fileFilter = "write"
    a.ui.eventKinds = ["ask", "error"]
    a.ui.trendMilestoneFilter = ["skill", "error"]
    a.scroll.set("browser", 420.5)
    a.sections.set("files-scroll", { top: 12, left: 3 })
    a.trendLeft = 90
    a.timingLeft = 45
    a.fleetLeft = 30
    a.fleetTop = 15
    const b = panelMemoryOf("ses_b")
    b.trendLeft = Number.NaN
    b.timingLeft = Number.POSITIVE_INFINITY
    const snapshot = serializePanelMemory()
    assert.equal(snapshot.length, 2)
    assert.deepEqual(snapshot[0].scroll, [["browser", 420.5]])
    assert.deepEqual(snapshot[0].sections, [["files-scroll", { top: 12, left: 3 }]])
    assert.equal(snapshot[0].trendLeft, 90)
    assert.equal(snapshot[0].timingLeft, 45)
    assert.equal(snapshot[0].fleetLeft, 30)
    assert.equal(snapshot[0].fleetTop, 15)
    assert.equal("trendLeft" in snapshot[1], false)
    assert.equal("timingLeft" in snapshot[1], false)
    a.ui.eventKinds.push("spawn")
    a.ui.trendMilestoneFilter.push("ask")
    assert.deepEqual(snapshot[0].ui.eventKinds, ["ask", "error"])
    assert.deepEqual(snapshot[0].ui.trendMilestoneFilter, ["skill", "error"])
    const plain = JSON.parse(JSON.stringify(snapshot))
    resetPanelMemory()
    restorePanelMemory(plain)
    assert.deepEqual([...panelMemory.keys()], ["ses_a", "ses_b"])
    const ra = panelMemory.get("ses_a")!
    assert.equal(ra.view, "browser")
    assert.equal(ra.ui.view, "browser")
    assert.equal(ra.ui.selected, "step_2")
    assert.equal(ra.ui.granularity, "turn")
    assert.equal(ra.ui.browserFlat, true)
    assert.equal(ra.ui.fileFilter, "write")
    assert.deepEqual(ra.ui.eventKinds, ["ask", "error"])
    assert.deepEqual(ra.ui.trendMilestoneFilter, ["skill", "error"])
    assert.equal(ra.scroll.get("browser"), 420.5)
    assert.deepEqual(ra.sections.get("files-scroll"), { top: 12, left: 3 })
    assert.equal(ra.trendLeft, 90)
    assert.equal(ra.timingLeft, 45)
    assert.equal(ra.fleetLeft, 30)
    assert.equal(ra.fleetTop, 15)
    const rb = panelMemory.get("ses_b")!
    assert.equal(rb.trendLeft, undefined)
    assert.equal(rb.timingLeft, undefined)
    assert.deepEqual(rb.ui, defaultPanelUi())
  })

  test("restores partial snapshots and ignores malformed entries", () => {
    panelMemory.clear()
    restorePanelMemory(undefined)
    assert.equal(panelMemory.size, 0)
    restorePanelMemory([
      null,
      "bad",
      { id: 5 },
      { id: "" },
      { id: "ses_noui", view: "nope", ui: null },
      { id: "ses_undefui" },
      { id: "ses_noevents", ui: {} },
      {
        id: "ses_badview",
        view: "nope",
        scroll: [["bad", 20], ["overview", "x"], ["overview", Number.NaN], "bad-pair"],
        sections: [["bad-top", { top: "x", left: 2 }], ["bad-left", { top: 1, left: Number.NaN }], ["", { top: 1, left: 2 }], [7, { top: 1, left: 2 }], ["null-sec", null], ["str-sec", "x"], ["bad-pair"], null],
        trendLeft: "bad",
        timingLeft: Number.NaN,
        fleetLeft: undefined,
        ui: { view: "nope", granularity: 7, browserLive: "yes", eventLimit: Number.NaN, eventKinds: ["ask", 3, "bogus", "error"], trendMilestoneFilter: ["ask", 3, "bogus", "skill", "ask"], selected: 4, fileSort: "lines" },
      },
      {
        id: "ses_valid",
        view: "fleet",
        scroll: [["browser", 10], ["bad", 20], ["overview", "x"], ["overview", Number.NaN], "bad-pair"],
        sections: [["good", { top: 1, left: 2 }], ["bad-top", { top: "x", left: 2 }], ["bad-left", { top: 1, left: Number.NaN }], ["", { top: 1, left: 2 }], ["null-sec", null], "bad-pair"],
        trendLeft: 5,
        timingLeft: 7,
        fleetLeft: 9,
        fleetTop: 11,
      },
    ])
    assert.deepEqual([...panelMemory.keys()], ["ses_noui", "ses_undefui", "ses_noevents", "ses_badview", "ses_valid"])
    const empty = panelMemory.get("ses_noui")!
    assert.equal(empty.view, "overview")
    assert.deepEqual(empty.ui, defaultPanelUi())
    assert.equal(empty.scroll.size, 0)
    assert.equal(empty.sections.size, 0)
    assert.deepEqual(panelMemory.get("ses_noevents")!.ui, defaultPanelUi())
    const bad = panelMemory.get("ses_badview")!
    assert.equal(bad.view, "overview")
    assert.equal(bad.ui.view, "overview")
    assert.equal(bad.ui.granularity, "step")
    assert.equal(bad.ui.browserLive, true)
    assert.equal(bad.ui.eventLimit, 50)
    assert.deepEqual(bad.ui.eventKinds, ["ask", "error"])
    assert.deepEqual(bad.ui.trendMilestoneFilter, ["ask", "skill"])
    assert.equal(bad.ui.selected, undefined)
    assert.equal(bad.ui.fileSort, "lines")
    assert.equal(bad.scroll.size, 0)
    assert.equal(bad.sections.size, 0)
    assert.equal(bad.trendLeft, undefined)
    assert.equal(bad.timingLeft, undefined)
    assert.equal(bad.fleetLeft, undefined)
    const valid = panelMemory.get("ses_valid")!
    assert.equal(valid.view, "fleet")
    assert.equal(valid.scroll.get("browser"), 10)
    assert.equal(valid.scroll.size, 1)
    assert.deepEqual(valid.sections.get("good"), { top: 1, left: 2 })
    assert.equal(valid.sections.size, 1)
    assert.equal(valid.trendLeft, 5)
    assert.equal(valid.timingLeft, 7)
    assert.equal(valid.fleetLeft, 9)
    assert.equal(valid.fleetTop, 11)
    const many = Array.from({ length: 33 }, (_, index) => ({ id: `ses_${index}`, view: "overview" }))
    restorePanelMemory(many)
    assert.equal(panelMemory.size, 32)
    assert.equal(panelMemory.has("ses_0"), false)
    assert.equal(panelMemory.has("ses_32"), true)
  })
})

describe("visibleWindowOf", () => {
  test("maps the scroll offset to bar indices", () => {
    assert.deepEqual(visibleWindowOf(0, 44, 10), { from: 0, to: 1 })
    assert.deepEqual(visibleWindowOf(2 * (TREND_BAR + TREND_GAP), 44, 10), { from: 2, to: 3 })
    assert.deepEqual(visibleWindowOf(1_000, 44, 10), { from: 45, to: 9 })
  })

  test("returns nothing without bars or width", () => {
    assert.equal(visibleWindowOf(0, 44, 0), undefined)
    assert.equal(visibleWindowOf(0, 0, 5), undefined)
  })
})

describe("revealScrollLeft", () => {
  test("centres an off-screen bar and keeps a visible bar still", () => {
    assert.equal(revealScrollLeft(0, 100, 1_000, 10, 20), 179)
    assert.equal(revealScrollLeft(0, 100, 1_000, 1, 20), 0)
    assert.equal(revealScrollLeft(0, 100, 1_000, undefined, 20), 0)
    assert.equal(revealScrollLeft(0, 100, 1_000, -1, 20), 0)
    assert.equal(revealScrollLeft(0, 100, 1_000, 20, 20), 0)
    assert.equal(revealScrollLeft(0, 0, 1_000, 2, 20), 0)
  })
})

describe("stackedRibbon", () => {
  test("returns nothing for an empty chart", () => {
    assert.deepEqual(stackedRibbon(0, ["a"], 10, () => 1), [])
  })

  test("keeps only bands with values and stacks their heights", () => {
    const polygons = stackedRibbon(3, ["a", "b", "c"], 4, (_index, key) => (key === "a" ? 1 : key === "b" ? 2 : 0))
    assert.deepEqual(polygons.map((polygon) => polygon.key), ["a", "b"])
    assert.match(polygons[0].points, new RegExp(`^0,${TREND_HEIGHT - (1 / 4) * TREND_HEIGHT}`))
    assert.match(polygons[1].points, new RegExp(`^0,${TREND_HEIGHT - (3 / 4) * TREND_HEIGHT}`))
  })

  test("uses a full-width band for a single point", () => {
    const polygons = stackedRibbon(1, ["a"], 10, () => 5)
    assert.deepEqual(polygons, [{ key: "a", points: `0,${TREND_HEIGHT / 2} 1000,${TREND_HEIGHT / 2} 1000,${TREND_HEIGHT} 0,${TREND_HEIGHT}` }])
  })

  test("samples long series at most 320 columns", () => {
    const polygons = stackedRibbon(1_000, ["a"], 10, () => 1)
    const points = polygons[0].points.split(" ")
    assert.equal(points.length, 2 * 251)
  })
})

describe("constants", () => {
  test("lists the filters and command glyphs the sections render", () => {
    assert.deepEqual(FILE_FILTERS, ["all", "read", "write", "search", "image"])
    assert.equal(COMMAND_GLYPH.failed.glyph, "✕")
    assert.equal(COMMAND_GLYPH.running.label, "cmds.status.running")
  })
})
