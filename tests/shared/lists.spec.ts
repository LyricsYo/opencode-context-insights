import assert from "node:assert/strict"
import { describe, test } from "vitest"
import type { BrowserGroup, BrowserRow } from "../../src/shared/browser.ts"
import { summarizeCommands, type CommandRow } from "../../src/shared/commands.ts"
import type { FileRow } from "../../src/shared/files.ts"
import {
  browserFocusIds,
  browserPageOf,
  browserRowText,
  commandListSlice,
  FILE_FILTERS,
  FILE_SORTS,
  fileListSlice,
  isImagePath,
  pageBounds,
  pageOf,
  stripBrowserRow,
  TOOL_SORTS,
} from "../../src/shared/lists.ts"

function fileRow(path: string, overrides: Partial<FileRow> = {}): FileRow {
  return {
    path,
    reads: 0,
    writes: 0,
    searches: 0,
    additions: 0,
    deletions: 0,
    opsCount: 0,
    lines: 0,
    latestAt: 0,
    ops: [],
    ...overrides,
  }
}

function commandRow(id: string, overrides: Partial<CommandRow> = {}): CommandRow {
  return {
    id,
    messageID: "a1",
    at: 1000,
    command: "npm test",
    preview: "npm test",
    tool: "bash",
    nested: false,
    status: "completed",
    duration: 100,
    background: false,
    truncated: false,
    timeoutMs: 30_000,
    program: "npm",
    programs: ["npm"],
    lines: 1,
    heredoc: false,
    inline: false,
    output: "",
    outChars: 0,
    outLines: 0,
    ...overrides,
  }
}

function browserRow(id: string, overrides: Partial<BrowserRow> = {}): BrowserRow {
  return {
    id,
    kind: "toolCall",
    name: "read",
    preview: "preview",
    tokens: 10,
    at: 1000,
    ...overrides,
  }
}

function group(key: BrowserGroup["key"], rows: BrowserRow[]): BrowserGroup {
  return { key, rows, tokens: rows.reduce((sum, row) => sum + row.tokens, 0) }
}

describe("shared list helpers", () => {
  test("exports the canonical filter and sort options", () => {
    assert.deepEqual(TOOL_SORTS, ["size", "calls", "name"])
    assert.deepEqual(FILE_FILTERS, ["all", "read", "write", "search", "image"])
    assert.deepEqual(FILE_SORTS, ["count", "lines", "latest", "path", "name"])
    assert.equal(isImagePath("a/b/Photo.JPEG"), true)
    assert.equal(isImagePath("a/b/icon.svg"), true)
    assert.equal(isImagePath("a/b/file.ts"), false)
  })

  test("clamps page bounds and slices pages", () => {
    assert.deepEqual(pageBounds(10, undefined, undefined), { offset: 0, limit: 50 })
    assert.deepEqual(pageBounds(10, 3.9, 2.9), { offset: 3, limit: 2 })
    assert.deepEqual(pageBounds(10, -5, 0), { offset: 0, limit: 1 })
    assert.deepEqual(pageBounds(10, 99, 5000), { offset: 10, limit: 1000 })
    assert.deepEqual(pageBounds(-1, Number.NaN, Number.POSITIVE_INFINITY, 7), { offset: 0, limit: 7 })
    assert.deepEqual(pageBounds(3, "1", "2"), { offset: 0, limit: 50 })
    assert.deepEqual(pageBounds(3, 1, 2, 9), { offset: 1, limit: 2 })
    assert.deepEqual(pageOf([1, 2, 3, 4], 1, 2), { offset: 1, limit: 2, total: 4, rows: [2, 3] })
    assert.deepEqual(pageOf([1, 2, 3], undefined, undefined, 2), { offset: 0, limit: 2, total: 3, rows: [1, 2] })
    assert.deepEqual(pageOf([], 5, 0), { offset: 0, limit: 1, total: 0, rows: [] })
  })

  test("filters, counts, sorts and pages file activity", () => {
    const files = [
      fileRow(
        "src\\zeta.ts",
        { reads: 2, writes: 1, searches: 3, additions: 5, deletions: 2, opsCount: 6, lines: 7, latestAt: 10 },
      ),
      fileRow("src/alpha.ts", { reads: 0, writes: 0, searches: 0, opsCount: 0, lines: 0, latestAt: 20 }),
      fileRow("assets/Logo.PNG", { reads: 1, writes: 0, searches: 0, additions: 1, deletions: 0, opsCount: 1, lines: 1, latestAt: 30 }),
      fileRow("README", { reads: 0, writes: 0, searches: 1, opsCount: 1, lines: 11, latestAt: 30 }),
    ]
    const full = fileListSlice(files, { limit: 100 })
    assert.equal(full.groupCount, 4)
    assert.equal(full.total, 4)
    assert.deepEqual(full.kindCounts, {
      all: { files: 4, ops: 8 },
      read: { files: 2, ops: 3 },
      write: { files: 1, ops: 1 },
      search: { files: 2, ops: 4 },
      image: { files: 1, ops: 1 },
    })
    assert.equal(full.added, 6)
    assert.equal(full.removed, 2)
    assert.equal(full.offset, 0)
    assert.deepEqual(full.rows.map((row) => row.path), [
      "src\\zeta.ts",
      "assets/Logo.PNG",
      "README",
      "src/alpha.ts",
    ])

    // Default filter/sort plus every explicit filter.
    assert.deepEqual(fileListSlice(files, { filter: "read" }).rows.map((row) => row.path), [
      "src\\zeta.ts",
      "assets/Logo.PNG",
    ])
    assert.deepEqual(fileListSlice(files, { filter: "write" }).rows.map((row) => row.path), ["src\\zeta.ts"])
    assert.deepEqual(
      fileListSlice([fileRow("b.ts", { writes: 2 }), fileRow("a.ts", { writes: 1 })], { filter: "write", sort: "count" }).rows.map(
        (row) => row.path,
      ),
      ["b.ts", "a.ts"],
    )
    assert.deepEqual(fileListSlice(files, { filter: "search" }).rows.map((row) => row.path), [
      "src\\zeta.ts",
      "README",
    ])
    assert.deepEqual(fileListSlice(files, { filter: "image" }).rows.map((row) => row.path), ["assets/Logo.PNG"])

    // Query trims and matches paths case-insensitively.
    assert.deepEqual(fileListSlice(files, { query: "  ALPHA " }).rows.map((row) => row.path), ["src/alpha.ts"])
    assert.equal(fileListSlice(files, { query: "missing" }).total, 0)

    // Every sort, including tie-breakers.
    assert.deepEqual(fileListSlice(files, { sort: "count", filter: "read" }).rows.map((row) => row.path), [
      "src\\zeta.ts",
      "assets/Logo.PNG",
    ])
    assert.deepEqual(fileListSlice(files, { sort: "lines" }).rows.map((row) => row.path), [
      "README",
      "src\\zeta.ts",
      "assets/Logo.PNG",
      "src/alpha.ts",
    ])
    assert.deepEqual(fileListSlice(files, { sort: "latest" }).rows.map((row) => row.path), [
      "assets/Logo.PNG",
      "README",
      "src/alpha.ts",
      "src\\zeta.ts",
    ])
    assert.deepEqual(fileListSlice(files, { sort: "path" }).rows.map((row) => row.path), [
      "README",
      "assets/Logo.PNG",
      "src/alpha.ts",
      "src\\zeta.ts",
    ])
    assert.deepEqual(
      fileListSlice([fileRow("b.ts"), fileRow("a.ts")], { sort: "path" }).rows.map((row) => row.path),
      ["a.ts", "b.ts"],
    )
    assert.deepEqual(
      fileListSlice([fileRow("a.ts"), fileRow("b.ts")], { sort: "path" }).rows.map((row) => row.path),
      ["a.ts", "b.ts"],
    )
    assert.deepEqual(
      fileListSlice(
        [
          fileRow("b.ts", { lines: 5, writes: 1 }),
          fileRow("a.ts", { lines: 5, writes: 1 }),
        ],
        { filter: "write", sort: "lines" },
      ).rows.map((row) => row.path),
      ["a.ts", "b.ts"],
    )
    assert.deepEqual(fileListSlice(files, { sort: "name", filter: "read" }).rows.map((row) => row.path), [
      "assets/Logo.PNG",
      "src\\zeta.ts",
    ])
    assert.deepEqual(
      fileListSlice(
        [
          fileRow("c/other", { writes: 2 }),
          fileRow("b/readme", { writes: 2 }),
          fileRow("a/readme", { writes: 2 }),
          fileRow("README", { writes: 2 }),
        ],
        { sort: "name", filter: "write" },
      ).rows.map((row) => row.path),
      ["README", "c/other", "a/readme", "b/readme"],
    )
    assert.deepEqual(
      fileListSlice(
        [fileRow("a/zeta", { reads: 3, latestAt: 1 }), fileRow("a/alpha", { reads: 3, latestAt: 2 })],
        { sort: "count", filter: "read" },
      ).rows.map((row) => row.path),
      ["a/alpha", "a/zeta"],
    )
    // Pagination clamps offset and keeps the total for the host.
    const page = fileListSlice(files, { offset: 1, limit: 2 })
    assert.equal(page.offset, 1)
    assert.equal(page.total, 4)
    assert.deepEqual(page.rows.map((row) => row.path), ["assets/Logo.PNG", "README"])
  })

  test("filters, counts, sorts and pages command rows", () => {
    const commands = [
      commandRow("c1", {
        at: 500,
        command: "npm test",
        description: undefined,
        workdir: undefined,
        programs: ["npm"],
        status: "failed",
        duration: 20_000,
        background: true,
      }),
      commandRow("c2", {
        at: 300,
        command: "git status",
        description: "check tree",
        workdir: "D:/repo",
        programs: ["git"],
        status: "completed",
        duration: 500,
        background: false,
      }),
      commandRow("c3", {
        at: 500,
        command: "npm build",
        description: "compile",
        workdir: "D:/repo",
        programs: ["npm", "node"],
        status: "completed",
        duration: undefined,
        background: false,
      }),
    ]
    const defaultSummary = summarizeCommands(commands)
    const all = commandListSlice(commands, { limit: 100 })
    assert.deepEqual(all.summary, defaultSummary)
    assert.deepEqual(all.counts, { all: 3, failed: 1, slow: 1, background: 1 })
    assert.equal(all.total, 3)
    assert.deepEqual(all.rows.map((row) => row.id), ["c1", "c3", "c2"])
    assert.equal("effectiveProgram" in all, false)

    const explicitSummary = { ...defaultSummary, runs: 99 }
    assert.deepEqual(commandListSlice(commands, {}, explicitSummary).summary, explicitSummary)

    // Program validation and matching.
    assert.equal(commandListSlice(commands, { program: "npm" }).effectiveProgram, "npm")
    assert.deepEqual(commandListSlice(commands, { program: "npm" }).rows.map((row) => row.id), ["c1", "c3"])
    assert.equal("effectiveProgram" in commandListSlice(commands, { program: "missing" }), false)

    // Search across command, description, workdir and program names.
    assert.deepEqual(commandListSlice(commands, { query: "  CHECK " }).rows.map((row) => row.id), ["c2"])
    assert.deepEqual(commandListSlice(commands, { query: "d:/repo" }).rows.map((row) => row.id), ["c3", "c2"])
    assert.deepEqual(commandListSlice(commands, { query: "node" }).rows.map((row) => row.id), ["c3"])
    assert.equal(commandListSlice(commands, { query: "absent" }).total, 0)
    assert.deepEqual(commandListSlice(commands, { program: "npm", query: "git" }).rows, [])

    // Every filter branch.
    assert.deepEqual(commandListSlice(commands, { filter: "failed" }).rows.map((row) => row.id), ["c1"])
    assert.deepEqual(commandListSlice(commands, { filter: "slow" }).rows.map((row) => row.id), ["c1"])
    assert.deepEqual(commandListSlice(commands, { filter: "background" }).rows.map((row) => row.id), ["c1"])
    assert.deepEqual(commandListSlice(commands, { filter: "all" }).rows.map((row) => row.id), ["c1", "c3", "c2"])

    // Slowest sorting handles missing durations and at ties.
    assert.deepEqual(commandListSlice(commands, { sort: "slowest" }).rows.map((row) => row.id), ["c1", "c2", "c3"])
    const tie = [
      commandRow("t1", { at: 10, duration: 5 }),
      commandRow("t2", { at: 20, duration: 5 }),
    ]
    assert.deepEqual(commandListSlice(tie, { sort: "slowest" }).rows.map((row) => row.id), ["t2", "t1"])
    const missingDuration = [
      commandRow("d1", { at: 10, duration: 5 }),
      commandRow("d2", { at: 20, duration: undefined }),
    ]
    assert.deepEqual(commandListSlice(missingDuration, { sort: "slowest" }).rows.map((row) => row.id), ["d1", "d2"])
    assert.deepEqual(
      commandListSlice(missingDuration.slice().reverse(), { sort: "slowest" }).rows.map((row) => row.id),
      ["d1", "d2"],
    )
    assert.deepEqual(commandListSlice(commands, { sort: "latest", offset: 1, limit: 1 }).rows.map((row) => row.id), ["c3"])
    assert.equal(commandListSlice(commands, { offset: 99, limit: 1 }).offset, 3)
  })

  test("resolves browser focus ids and row text", () => {
    assert.deepEqual(browserFocusIds(undefined), [])
    assert.deepEqual(browserFocusIds(""), [])
    assert.deepEqual(browserFocusIds("p1"), ["p1", "p1:result"])
    assert.deepEqual(browserFocusIds("p1:call"), ["p1:call"])
    assert.deepEqual(browserFocusIds("p1:result"), ["p1:result"])
    assert.deepEqual(browserFocusIds("p1:2"), ["p1:2", "p1:2:result", "p1", "p1:result"])
    assert.deepEqual(browserFocusIds("p1:2:result"), ["p1:2:result"])

    const row = browserRow("r1", {
      name: "Read",
      preview: "Path",
      text: "Body",
      input: "Input",
      output: "Output",
      description: "Desc",
      schema: "Schema",
      files: [{ name: "a.txt", mime: "text/plain" } as any],
    })
    assert.match(browserRowText(row, true), /read path body input output desc schema a\.txt/)
    assert.doesNotMatch(browserRowText(row, false), /a\.txt/)
    const minimal = browserRow("r2", { name: "Bash", preview: "Run" })
    assert.equal(browserRowText(minimal, true).trim(), "bash run")
  })

  test("pages browser rows in flat mode across groups", () => {
    const groups = [
      group("assistant", [
        browserRow("a1", { tokens: 1, at: 10, position: 1 }),
        browserRow("a2", { tokens: 2, at: 30, position: 2 }),
        browserRow("a3", { tokens: 2, at: 30 }),
      ]),
      group("tools", [
        browserRow("t1", { tokens: 3, at: 20, position: 3, tail: true }),
        browserRow("t2", { tokens: 4, at: 20, position: 3 }),
      ]),
    ]
    const all = browserPageOf(groups, { flat: true, offset: 0, limit: 10 })
    assert.equal(all.total, 5)
    assert.equal(all.tokens, 12)
    assert.deepEqual(all.entries.map((entry) => entry.row.id), ["t2", "a2", "a1", "a3", "t1"])
    assert.equal(all.entries[0].category, "tools")

    const paged = browserPageOf(groups, { flat: true, offset: 1, limit: 2 })
    assert.equal(paged.offset, 1)
    assert.equal(paged.limit, 2)
    assert.deepEqual(paged.entries.map((entry) => entry.index), [1, 2])
    assert.deepEqual(paged.entries.map((entry) => entry.row.id), ["a2", "a1"])

    const searched = browserPageOf(groups, { flat: true, query: "preview", offset: 0, limit: 10 })
    assert.deepEqual(searched.entries.map((entry) => entry.row.id), ["t2", "a2", "a1", "a3", "t1"])
    const focusOnly = browserPageOf(groups, { flat: true, query: "missing", focus: "a1", offset: 0, limit: 10 })
    assert.deepEqual(focusOnly.entries.map((entry) => entry.row.id), ["a1"])
    assert.equal(focusOnly.focusIndex, 0)

    // Focused row outside the requested window is appended for reveal.
    const focusInside = browserPageOf(groups, { flat: true, focus: "a1", offset: 0, limit: 3 })
    assert.equal(focusInside.focusIndex, 2)
    assert.deepEqual(focusInside.entries.map((entry) => entry.index), [0, 1, 2])
    const focusBefore = browserPageOf(groups, { flat: true, focus: "t2", offset: 2, limit: 1 })
    assert.equal(focusBefore.focusIndex, 0)
    assert.deepEqual(focusBefore.entries.map((entry) => entry.index), [2, 0])
    const focusAfter = browserPageOf(groups, { flat: true, focus: "a1", offset: 0, limit: 1 })
    assert.equal(focusAfter.focusIndex, 2)
    assert.deepEqual(focusAfter.entries.map((entry) => entry.index), [0, 2])
    const focusOutside = browserPageOf(groups, { flat: true, focus: "t2", offset: 1, limit: 1 })
    assert.deepEqual(focusOutside.entries.map((entry) => entry.index), [1, 0])
    const focusSecondId = browserPageOf(groups, { flat: true, focus: "a1", offset: 1, limit: 1 })
    assert.equal(focusSecondId.focusIndex, 2)
    assert.deepEqual(focusSecondId.entries.map((entry) => entry.index), [1, 2])
    const focusMissing = browserPageOf(groups, { flat: true, focus: "nope", offset: 0, limit: 2 })
    assert.equal(focusMissing.focusIndex, undefined)
    assert.equal("focusIndex" in focusMissing, false)
    const focusCall = browserPageOf(groups, { flat: true, focus: "a2:call", offset: 0, limit: 1 })
    assert.equal(focusCall.focusIndex, undefined)
    const resultFocusGroups = [group("tools", [browserRow("x:result", { tokens: 1, at: 1 })])]
    const resultFocus = browserPageOf(resultFocusGroups, { flat: true, focus: "x", offset: 0, limit: 10 })
    assert.equal(resultFocus.focusIndex, 0)
  })

  test("pages grouped browser rows and sorts tools", () => {
    const toolRows = [
      browserRow("tool:a", { name: "zeta", tokens: 10, calls: 1, description: "desc", files: [{ name: "file.txt", mime: "text/plain", data: "x" } as any] }),
      browserRow("tool:b", { name: "alpha", tokens: 10, calls: 5 }),
      browserRow("tool:c", { name: "beta", tokens: 20, calls: undefined }),
    ]
    const groups = [
      group("user", [browserRow("u1", { kind: "user" }), browserRow("u2", { kind: "user" })]),
      group("tools", toolRows),
      group("system", []),
    ]
    const defaultSize = browserPageOf(groups, { openCategory: "tools", query: "  " })
    assert.deepEqual(defaultSize.entries.map((entry) => entry.row.id), ["tool:c", "tool:b", "tool:a"])
    const bySizeTie = browserPageOf(groups, { openCategory: "tools", sort: "size" })
    assert.deepEqual(bySizeTie.entries.map((entry) => entry.row.id), ["tool:c", "tool:b", "tool:a"])
    const byCalls = browserPageOf(groups, { openCategory: "tools", sort: "calls" })
    assert.deepEqual(byCalls.entries.map((entry) => entry.row.id), ["tool:b", "tool:a", "tool:c"])
    const byName = browserPageOf(groups, { openCategory: "tools", sort: "name" })
    assert.deepEqual(byName.entries.map((entry) => entry.row.id), ["tool:b", "tool:c", "tool:a"])
    const callsTie = [
      browserRow("x", { name: "beta", calls: 2 }),
      browserRow("y", { name: "alpha", calls: 2 }),
    ]
    assert.deepEqual(
      browserPageOf([group("tools", callsTie)], { openCategory: "tools", sort: "calls" }).entries.map((entry) => entry.row.id),
      ["y", "x"],
    )
    const callsMissing = [
      browserRow("x", { name: "beta", calls: 2 }),
      browserRow("y", { name: "alpha", calls: undefined }),
    ]
    assert.deepEqual(
      browserPageOf([group("tools", callsMissing)], { openCategory: "tools", sort: "calls" }).entries.map((entry) => entry.row.id),
      ["x", "y"],
    )
    assert.deepEqual(
      browserPageOf([group("tools", callsMissing.slice().reverse())], { openCategory: "tools", sort: "calls" }).entries.map(
        (entry) => entry.row.id,
      ),
      ["x", "y"],
    )
    const sizeTie = [
      browserRow("x", { name: "beta", tokens: 5 }),
      browserRow("y", { name: "alpha", tokens: 5 }),
    ]
    assert.deepEqual(
      browserPageOf([group("tools", sizeTie)], { openCategory: "tools", sort: "size" }).entries.map((entry) => entry.row.id),
      ["y", "x"],
    )

    const userAll = browserPageOf(groups, { openCategory: "user" })
    assert.deepEqual(userAll.entries.map((entry) => entry.row.id), ["u1", "u2"])
    const userSearch = browserPageOf(groups, { openCategory: "user", query: "preview" })
    assert.equal(userSearch.total, 2)
    const userNoMatch = browserPageOf(groups, { openCategory: "user", query: "absent" })
    assert.equal(userNoMatch.total, 0)
    const toolFileSearch = browserPageOf(groups, { openCategory: "tools", query: "file.txt" })
    assert.deepEqual(toolFileSearch.entries.map((entry) => entry.row.id), ["tool:a"])
    const missing = browserPageOf(groups, { openCategory: "missing" })
    assert.equal(missing.total, 0)
    assert.deepEqual(missing.entries, [])
    const noOpen = browserPageOf(groups, {})
    assert.equal(noOpen.total, 0)

    // Focus inside the page and second focus id lookup.
    const focused = browserPageOf(groups, { openCategory: "user", focus: "u2", offset: 0, limit: 1 })
    assert.equal(focused.focusIndex, 1)
    assert.deepEqual(focused.entries.map((entry) => entry.index), [0, 1])
    const focusedFirstId = browserPageOf(groups, { openCategory: "user", focus: "missing", offset: 0, limit: 1 })
    assert.equal(focusedFirstId.focusIndex, undefined)
  })

  test("strips heavy browser fields", () => {
    const row = browserRow("r1", {
      text: "t",
      input: "i",
      output: "o",
      schema: "s",
      description: "d",
      files: [{ name: "f", mime: "text/plain" } as any],
      status: "completed",
      tokens: 7,
    })
    const light = stripBrowserRow(row)
    assert.deepEqual(light, { id: "r1", kind: "toolCall", name: "read", preview: "preview", tokens: 7, at: 1000, status: "completed" })
    assert.equal("text" in light, false)
    assert.equal("files" in light, false)
  })
})
