import assert from "node:assert/strict"
import { describe, test, vi } from "vitest"
import type { BrowserGroup } from "../../src/shared/browser.ts"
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

function findByKey(node: any, key: string): any {
  if (node === null || typeof node !== "object") return undefined
  if (node.props?.key === key) return node
  const children = Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]
  for (const child of children) {
    const found = findByKey(child, key)
    if (found !== undefined) return found
  }
  if (node.type === "virtualList" && typeof node.props?.renderRow === "function") {
    const count = Math.min(Number(node.props.count) || 0, 500)
    for (let index = 0; index < count; index++) {
      const found = findByKey(node.props.renderRow(index), key)
      if (found !== undefined) return found
    }
  }
  return undefined
}

function findByType(node: any, type: string): any {
  if (node === null || typeof node !== "object") return undefined
  if (node.type === type) return node
  const children = Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]
  for (const child of children) {
    const found = findByType(child, type)
    if (found !== undefined) return found
  }
  return undefined
}

function findByText(node: any, text: string): any {
  if (node === null || typeof node !== "object") return undefined
  if (node.type === "text" && node.props?.text === text) return node
  const children = Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]
  for (const child of children) {
    const found = findByText(child, text)
    if (found !== undefined) return found
  }
  if (node.type === "virtualList" && typeof node.props?.renderRow === "function") {
    const count = Math.min(Number(node.props.count) || 0, 500)
    for (let index = 0; index < count; index++) {
      const found = findByText(node.props.renderRow(index), text)
      if (found !== undefined) return found
    }
  }
  return undefined
}

function countByKey(node: any, key: string): number {
  if (node === null || typeof node !== "object") return 0
  let count = node.props?.key === key ? 1 : 0
  const children = Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]
  for (const child of children) count += countByKey(child, key)
  if (node.type === "virtualList" && typeof node.props?.renderRow === "function") {
    const rows = Math.min(Number(node.props.count) || 0, 500)
    for (let index = 0; index < rows; index++) count += countByKey(node.props.renderRow(index), key)
  }
  return count
}

describe("details render", () => {
  test("jumps inside the details page and command locate never opens the OS file manager", async () => {
    const { createState, datasetOf, bumpRevs, memoryOf } = await import("../../src/gui/state.ts")
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { sessionBaseOf } = await import("../../src/gui/derive.ts")
    const { renderBrowser } = await import("../../src/gui/sections/browser.ts")

    const state = createState()
    const ds = datasetOf(state, "ses_details", "local", "D:/repo")
    const step: any = {
      id: "a1",
      at: at(1),
      turn: 1,
      step: 1,
      duration: 1000,
      prompt: 100,
      output: 10,
      wait: 0,
      delegation: 0,
      total: 100,
      byCategory: {},
      headerMissing: false,
      afterCompaction: false,
    }
    const command: any = {
      id: "cmd_1",
      messageID: "a1",
      at: at(1),
      command: "npm test",
      preview: "npm test",
      description: "run tests",
      workdir: "D:/repo/packages/app",
      tool: "bash",
      nested: false,
      status: "completed",
      exit: 0,
      duration: 1234,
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
    }
    ds.revision = 1
    ds.messageCount = 1
    ds.analysis = {
      revision: 1,
      messageCount: 1,
      messageIds: ["a1"],
      steps: [step],
      tokenSteps: [],
      generated: { reasoning: 0, answers: 0, calls: 0 },
      tools: [],
      stepTiming: [],
      timing: {},
      events: [],
      compactions: [{ id: "c1", at: at(1), reason: "auto", summary: 0, before: 100, after: 20, reclaimed: 80 }],
      tokenTurns: [],
      turnTiming: [],
      costStats: { total: 0, average: 0, steps: 0, estimated: 0, fallback: 0 },
      turnCount: 1,
      eventCounts: { inject: 0, skill: 0, compaction: 0, model: 0, agent: 0, ask: 0, spawn: 0, error: 0 },
      eventTotal: 0,
      commandCount: 1,
      fileCounts: { read: 0, write: 0, search: 0 },
      lastAgent: "build",
      modelReplies: 1,
      latestDoneId: "a1",
      topTools: [],
      priceVersion: 0,
    } as any
    ds.analysisVersion = 1
    ds.toolScan = { revision: 1, commands: [command], files: [] }
    ds.cache.toolScanRequested = true
    ds.cache.commandList = {
      key: ["1", "D:/repo", "", "", "all", "latest", "", ""].join("|"),
      stamp: 1,
      meta: {
        revision: 1,
        summary: {
          runs: 1,
          failed: 0,
          totalMs: 1234,
          background: 0,
          programs: [{ name: "npm", count: 1 }],
          slowest: { command: "npm test", preview: "npm test", ms: 1234 },
        },
        counts: { all: 1, failed: 0, slow: 0, background: 0 },
        total: 1,
        offset: 0,
        rows: [],
      },
      pages: new Map([[0, [command]]]),
      pending: new Set(),
      failed: false,
    }
    ds.loaded = true
    state.revoked = true // keep ensure* loaders idle; this test only exercises render + click handlers
    bumpRevs(state, "structure")
    bumpRevs(state, "data")

    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : token === "border-base" ? "#3a3a40" : "#888888",
    )
    const t = makeTranslate("en")
    const memory = memoryOf("ses_details")
    memory.view = "browser"
    memory.ui.view = "browser"
    memory.ui.commandOpen = command.id
    let fires = 0
    let revealCalls = 0
    const env: any = {
      state,
      services: {
        I18n: { Locale: () => ({ id: "en" }) },
        System: {
          Reveal: () => {
            revealCalls += 1
          },
        },
      },
      changed: { Version: () => 1, Fire: () => {} },
      editors: {},
      activeUi: memory.ui,
      activeSessionId: "ses_details",
      T: t,
      bump: (key: any) => bumpRevs(state, key),
      fire: () => {
        fires += 1
      },
      memory: (id: string) => memoryOf(id),
      commitUi: () => {
        bumpRevs(state, "ui")
        fires += 1
      },
      setUiField: (ui: any, key: string, value: any) => {
        ui[key] = value
        bumpRevs(state, "ui")
      },
      setQuery: (key: string, value: string) => {
        memory.ui[key as keyof typeof memory.ui] = value as never
      },
      palette: () => palette,
    }
    const view = { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn }
    const r: any = {
      env,
      view,
      props: {},
      sessionId: "ses_details",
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

    // A locate request asks the Browser marker virtual list to reveal itself on this build.
    const { requestBrowserJump } = await import("../../src/gui/render.ts")
    requestBrowserJump(r, true)
    const firstGen = Number(ds.cache.detailsJumpGen)
    const first = renderBrowser(r)
    assert.equal(first.type, "col")
    assert.equal(first.children.length, 7, "details sections stay normal children so host nodes render in render phase")
    const list = findByType(first, "virtualList")
    assert.ok(list !== undefined)
    assert.equal(list.props.key, `details-jump-marker:${firstGen}`)
    assert.equal(list.props.scrollY, false)
    assert.equal(list.props.scrollToIndex, 0)
    assert.equal(list.props.count, 1)
    assert.equal(list.props.rowKey(), "marker")
    assert.ok(list.props.pin.top > 0, "a jump from above pins the marker one viewport down")
    assert.equal(list.children.length, 0, "the marker virtual list holds its scroll target in renderRow, not host nodes as children")
    const markerRow = list.props.renderRow(0)
    assert.equal(markerRow.type, "box")
    assert.equal(markerRow.children.length, 0)
    assert.equal(ds.cache.detailsJump, undefined, "the one-shot jump flag is cleared after building the list")
    assert.equal(ds.cache.detailsJumpBelow, true, "the marker side stays put so an unrelated re-render cannot move the pending target")
    assert.ok(findByKey(first, "trend") !== undefined, "trend card renders in the normal render pass")
    assert.ok(findByKey(first, "timing-trend") !== undefined, "timing card renders in the normal render pass")
    assert.ok(findByKey(first, "browser") !== undefined, "browser card renders normally")

    // The four Details lists use a 10-row viewport (10 * 20 + 9 * 2 = 218) and 20pt row headers.
    const commandsScroll = findByKey(first, "commands-scroll")
    assert.ok(commandsScroll !== undefined)
    assert.equal(commandsScroll.props.h, 218)
    const commandsList = findByKey(first, "commands-scroll:rows")
    assert.ok(commandsList !== undefined)
    assert.equal(commandsList.props.gap, 2)
    assert.equal(commandsList.props.count, 1)
    assert.equal(findByKey(commandsScroll, "command-attention"), undefined, "the attention rail sits above the scroll viewport")
    assert.ok(findByKey(first, "command-attention") !== undefined)
    assert.equal(findByKey(first, `cmd-row:${command.id}`).props.h, 20)
    const compactionsScroll = findByKey(first, "compactions-scroll")
    assert.ok(compactionsScroll !== undefined)
    assert.equal(compactionsScroll.props.h, 20)
    const compactionsList = findByKey(first, "compactions-scroll:rows")
    assert.ok(compactionsList !== undefined)
    assert.equal(compactionsList.props.gap, 2)
    assert.equal(findByKey(compactionsList.props.renderRow(0), "compaction:c1").props.minH, 20)

    // Next build has no scrollToIndex, keeps the marker side, and a later jump still gets a fresh key.
    const second = renderBrowser(r)
    const plainList = findByType(second, "virtualList")
    assert.ok(plainList !== undefined)
    assert.equal("scrollToIndex" in plainList.props, false)
    assert.equal(plainList.props.pin.top, list.props.pin.top)
    assert.equal(ds.cache.detailsJumpBelow, true)

    // A jump from a section below the Browser section pins the marker at the card top so reveal starts there.
    requestBrowserJump(r)
    const belowList = findByType(renderBrowser(r), "virtualList")
    assert.ok(belowList !== undefined)
    assert.equal(belowList.props.scrollToIndex, 0)
    assert.equal(belowList.props.pin.top, 0)
    assert.notEqual(belowList.props.key, list.props.key, "each jump uses a fresh list key so scrollToIndex re-arms")
    assert.equal(ds.cache.detailsJumpBelow, false)

    // The command row renders the workdir as plain text and its Reveal/time buttons only locate in the browser.
    const cwd = findByKey(second, `cmd-cwd:${command.id}`)
    assert.ok(cwd !== undefined)
    assert.equal(cwd.props.onPress, undefined)
    assert.equal(cwd.props.role, undefined)
    const revealButton = findByKey(second, `cmd-reveal:${command.id}`)
    assert.ok(revealButton !== undefined)
    assert.equal(typeof revealButton.props.onPress, "function")
    revealButton.props.onPress({})
    assert.equal(revealCalls, 0)
    assert.equal(memory.ui.browserOpen, "toolResults")
    assert.equal(memory.ui.browserFocus, command.id)
    assert.equal(ds.cache.detailsJump, true)
    assert.equal(ds.cache.detailsJumpBelow, false)
    assert.equal((ds.cache.detailsJumpGen as number) > 0, true)
    assert.equal(fires, 1)

    // Time button does the same locate action and still never reveals the workdir in the OS.
    ds.cache.detailsJump = undefined
    memory.ui.browserOpen = undefined
    const timeButton = findByKey(second, `cmd-time:${command.id}`)
    assert.ok(timeButton !== undefined)
    timeButton.props.onPress({})
    assert.equal(revealCalls, 0)
    assert.equal(memory.ui.browserOpen, "toolResults")
    assert.equal(memory.ui.browserFocus, command.id)
    assert.equal(ds.cache.detailsJump, true)
    assert.equal(fires, 2)

    // Browser focus still resolves against the session base built from the same store.
    const base = sessionBaseOf(env, ds, "browser")
    assert.equal(base.steps.length, 1)
  })

  test("browser content wraps inside a vertical viewport and markdown uses the real width", async () => {
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { memoryOf } = await import("../../src/gui/state.ts")
    const { Pre } = await import("../../src/gui/render.ts")
    const { renderBrowserRow, renderRichTextBlock } = await import("../../src/gui/detailsParts.ts")
    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : token === "border-base" ? "#3a3a40" : "#888888",
    )
    const ds: any = { cache: {} }
    const env: any = {
      services: { I18n: { Locale: () => ({ id: "en" }) } },
      T: makeTranslate("en"),
      memory: (id: string) => memoryOf(id),
      fire: () => {},
      commitUi: () => {},
    }
    const view = { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn }
    const r: any = {
      env,
      view,
      props: {},
      sessionId: "ses_layout",
      serverId: "local",
      directory: "D:/repo",
      ui: { browserFocus: undefined },
      palette,
      width: 400,
      height: 700,
      dark: true,
      reducedMotion: false,
      ds,
    }

    const pre = Pre(r, { key: "pre-x", text: "a long line of raw text" })
    assert.equal(pre.type, "col")
    assert.equal(pre.props.scrollY, true)
    assert.equal("scrollX" in pre.props, false)
    const preText = pre.children[0]
    assert.equal(preText.type, "text")
    assert.equal(preText.props.wrap, true)
    assert.equal(preText.props.w, "full")

    const raw = renderRichTextBlock(r, { text: "raw body line", modeKey: "m1" })
    assert.equal(findByKey(raw, "rich-seg:m1:raw").props.cursor, "pointer")
    const rawScroll = findByKey(raw, "rich-scroll:m1")
    assert.equal(rawScroll.type, "col")
    assert.equal(rawScroll.props.scrollY, true)
    assert.equal("scrollX" in rawScroll.props, false)
    assert.equal(rawScroll.children[0].props.wrap, true)
    assert.equal(rawScroll.children[0].props.w, "full")

    ds.cache.richModes = new Map([["m2", "md"]])
    const md = renderRichTextBlock(r, { text: "# heading\n\nbody", modeKey: "m2" })
    const mdScroll = findByKey(md, "rich-scroll:m2")
    assert.equal(mdScroll.type, "col")
    assert.equal(mdScroll.props.scrollY, true)
    assert.equal("scrollX" in mdScroll.props, false)
    const markdown = findByType(md, "markdown")
    assert.equal(typeof markdown.props.w, "number")
    assert.equal(markdown.props.w, 290)

    ds.cache.richModes = new Map([["m3", "json"]])
    const json = renderRichTextBlock(r, { text: '{"a": 1}', modeKey: "m3" })
    const jsonScroll = findByKey(json, "rich-scroll:m3")
    assert.equal(jsonScroll.type, "col")
    assert.equal("scrollX" in jsonScroll.props, false)
    const code = findByType(json, "code")
    assert.equal(code.props.wrap, true)

    const schemaRow: any = {
      id: "tool:read",
      kind: "toolSchema",
      name: "read",
      preview: "Read a file",
      tokens: 40,
      at: at(1),
      schema: JSON.stringify({
        properties: { path: { type: "string", description: "Path to the file to read from disk" } },
        required: ["path"],
      }),
    }
    const rowNode = renderBrowserRow(r, {
      row: schemaRow,
      category: "tools",
      showCategory: true,
      focused: false,
      expanded: true,
      onToggle: () => {},
    })
    const description = findByText(rowNode, "Path to the file to read from disk")
    assert.equal(description.props.shrink, true)
    assert.equal(findByKey(rowNode, "browser-head:tool:read").props.focusable, true)
    assert.equal(findByKey(rowNode, "browser-head:tool:read").props.cursor, "pointer")
    const rawCollapsible = findByKey(rowNode, "browser-raw:tool:read")
    assert.ok(rawCollapsible !== undefined)
    assert.equal(rawCollapsible.props.open, false)
    assert.equal(rawCollapsible.props.ghost, true)
    rawCollapsible.props.onToggle({ open: true })
    assert.equal((ds.cache.browserRawOpen as Set<string>).has("tool:read"), true)
    const rawOpenNode = renderBrowserRow(r, {
      row: schemaRow,
      category: "tools",
      showCategory: true,
      focused: false,
      expanded: true,
      onToggle: () => {},
    })
    assert.equal(findByKey(rawOpenNode, "browser-raw:tool:read").props.open, true)
    let retried = 0
    const detailFailed = renderBrowserRow(r, {
      row: schemaRow,
      category: "tools",
      showCategory: true,
      focused: true,
      expanded: true,
      detailStatus: "failed",
      onToggle: () => {},
      onRetryDetail: () => {
        retried += 1
      },
    })
    assert.equal(detailFailed.props.outlineWidth, 1)
    assert.ok(findByKey(detailFailed, "browser-detail-error:tool:read") !== undefined)
    findByKey(detailFailed, "browser-detail-error:tool:read:retry").props.onPress({})
    assert.equal(retried, 1)
    const detailPending = renderBrowserRow(r, {
      row: schemaRow,
      category: "tools",
      showCategory: true,
      focused: false,
      expanded: true,
      detailStatus: "pending",
      onToggle: () => {},
    })
    assert.ok(findByText(detailPending, env.T("loading")) !== undefined)
  })

  test("locating from other sections expands the focus row inside its own category group", async () => {
    const { createState, datasetOf, bumpRevs, memoryOf } = await import("../../src/gui/state.ts")
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { sessionBaseOf } = await import("../../src/gui/derive.ts")
    const { scopeOf, browserScopeInput, browserRequestOf, browserRequestKeyOf, browserScopeKeyOf } = await import(
      "../../src/gui/browserModel.ts"
    )
    const { renderBrowser } = await import("../../src/gui/sections/browser.ts")
    const state = createState()
    const ds = datasetOf(state, "ses_focus", "local", "D:/repo")
    const step: any = {
      id: "a1",
      at: at(1),
      turn: 1,
      step: 1,
      duration: 1000,
      prompt: 100,
      output: 10,
      wait: 0,
      delegation: 0,
      total: 100,
      byCategory: {},
      headerMissing: false,
      afterCompaction: false,
    }
    ds.revision = 1
    ds.messageCount = 1
    ds.analysis = {
      revision: 1,
      messageCount: 1,
      messageIds: ["a1"],
      steps: [step],
      tokenSteps: [],
      generated: { reasoning: 0, answers: 0, calls: 0 },
      tools: [],
      stepTiming: [],
      timing: {},
      events: [{ id: "p1", at: at(1), kind: "ask", name: "Question", toolName: "question", stepID: "a1", failed: false }],
      compactions: [],
      tokenTurns: [],
      turnTiming: [],
      costStats: { total: 0, average: 0, steps: 0, estimated: 0, fallback: 0 },
      turnCount: 1,
      eventCounts: { inject: 0, skill: 0, compaction: 0, model: 0, agent: 0, ask: 1, spawn: 0, error: 0 },
      eventTotal: 1,
      commandCount: 0,
      fileCounts: { read: 0, write: 0, search: 0 },
      lastAgent: "build",
      modelReplies: 1,
      latestDoneId: "a1",
      topTools: [],
      priceVersion: 0,
    } as any
    ds.analysisVersion = 1
    ds.toolScan = {
      revision: 1,
      commands: [],
      files: [
        {
          path: "src/a.ts",
          reads: 0,
          writes: 1,
          searches: 0,
          additions: 1,
          deletions: 0,
          opsCount: 1,
          lines: 1,
          latestAt: at(2),
          ops: [
            {
              id: "p9:0",
              messageID: "a1",
              at: at(2),
              kind: "write",
              path: "src/a.ts",
              tool: "edit",
              additions: 1,
              deletions: 0,
              status: "completed",
            },
          ],
        },
      ],
    }
    ds.loaded = true
    const fileFixture = ds.toolScan.files[0]
    const fileListState = (key: string) => ({
      key,
      stamp: 1,
      meta: {
        revision: 1,
        groupCount: 1,
        kindCounts: {
          all: { files: 1, ops: 1 },
          read: { files: 0, ops: 0 },
          write: { files: 1, ops: 1 },
          search: { files: 0, ops: 0 },
          image: { files: 0, ops: 0 },
        },
        total: 1,
        added: 1,
        removed: 0,
        offset: 0,
        rows: [],
      },
      pages: new Map([[0, [fileFixture]]]),
      pending: new Set(),
      failed: false,
    })
    ds.cache.toolScanRequested = true
    ds.cache.fileList = fileListState(["1", "D:/repo", "", "", "", "all", "count"].join("|"))
    state.revoked = true
    bumpRevs(state, "structure")
    bumpRevs(state, "data")

    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : token === "border-base" ? "#3a3a40" : "#888888",
    )
    const t = makeTranslate("en")
    const memory = memoryOf("ses_focus")
    memory.view = "browser"
    memory.ui.view = "browser"
    memory.ui.browserLive = true
    memory.ui.browserFlat = false
    memory.ui.browserOpen = "toolResults"
    memory.ui.browserRowQuery = "needle"
    memory.ui.browserFocus = "p1"
    let fires = 0
    const env: any = {
      state,
      services: { I18n: { Locale: () => ({ id: "en" }) } },
      changed: { Version: () => 1, Fire: () => {} },
      editors: {},
      activeUi: memory.ui,
      activeSessionId: "ses_focus",
      T: t,
      bump: (key: any) => bumpRevs(state, key),
      fire: () => {
        fires += 1
      },
      memory: (id: string) => memoryOf(id),
      commitUi: () => {
        bumpRevs(state, "ui")
        fires += 1
      },
      setUiField: (ui: any, key: string, value: any) => {
        ui[key] = value
        bumpRevs(state, "ui")
      },
      setQuery: (key: string, value: string) => {
        memory.ui[key as keyof typeof memory.ui] = value as never
      },
      palette: () => palette,
    }
    const view = { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn }
    const r: any = {
      env,
      view,
      props: {},
      sessionId: "ses_focus",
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
    const scope = scopeOf(base, memory.ui)
    const live = memory.ui.browserLive && memory.ui.trendPreview === undefined
    const mainBase = browserScopeInput(ds, memory.ui, base, scope.browserStep?.id, live)
    const mainInput = browserRequestOf(mainBase, memory.ui, { offset: 0, limit: 100 })
    const mainKey = browserRequestKeyOf(ds, mainInput)
    const mainScope = browserScopeKeyOf(ds, mainBase)
    const groups: BrowserGroup[] = [
      {
        key: "toolResults",
        tokens: 30,
        rows: [
          { id: "p1:result", kind: "toolResult", name: "read", preview: "needle one", tokens: 10, at: at(3), status: "completed" },
          { id: "p2:result", kind: "toolResult", name: "grep", preview: "needle two", tokens: 10, at: at(2), status: "completed" },
          { id: "p3:result", kind: "toolResult", name: "edit", preview: "other", tokens: 10, at: at(1), status: "completed" },
        ],
      },
    ]
    const { browserPageOf } = await import("../../src/shared/lists.ts")
    const page = browserPageOf(groups, {
      flat: false,
      openCategory: "toolResults",
      query: "needle",
      focus: "p1",
      sort: memory.ui.toolSort,
      offset: 0,
      limit: 100,
    })
    assert.equal(page.focusIndex, 0)
    ds.cache.browser = {
      entries: new Map([[mainKey, { key: mainKey, scopeKey: mainScope, input: mainInput, data: { groups, page } }]]),
      main: { running: false },
      delta: { running: false },
    }
    ds.cache.browserDetails = {
      map: new Map([["p1:result", { output: "focused output body" }]]),
      pending: new Set(),
      failed: new Set(),
    }

    const root = renderBrowser(r)
    const eventsScroll = findByKey(root, "events-scroll")
    assert.ok(eventsScroll !== undefined)
    assert.equal(eventsScroll.props.h, 20)
    const eventsList = findByKey(root, "events-scroll:rows")
    assert.ok(eventsList !== undefined)
    assert.equal(eventsList.props.gap, 2)
    assert.equal(eventsList.props.count, 1)
    assert.equal(findByKey(eventsList.props.renderRow(0), "event:p1").props.h, 20)
    const filesScroll = findByKey(root, "files-scroll")
    assert.ok(filesScroll !== undefined)
    assert.equal(filesScroll.props.h, 20)
    const filesList = findByKey(root, "files-scroll:rows")
    assert.ok(filesList !== undefined)
    assert.equal(filesList.props.gap, 2)
    assert.equal(filesList.props.count, 1)
    assert.equal(findByKey(filesList.props.renderRow(0), "file-head:src/a.ts").props.h, 20)
    const browserList = findByKey(root, "browser-scroll:0:rows")
    assert.ok(browserList !== undefined)
    const browserItems = Array.from({ length: browserList.props.count }, (_, index) => browserList.props.renderRow(index))
    const itemIndex = (key: string) => browserItems.findIndex((node) => findByKey(node, key) !== undefined)
    const catBody = findByKey(root, "cat-body:toolResults")
    assert.ok(catBody !== undefined, "the focus category group is expanded")
    const catIndex = itemIndex("cat-body:toolResults")
    const focusIndex = itemIndex("browser-row:p1:result")
    const matchIndex = itemIndex("browser-row:p2:result")
    assert.ok(catIndex >= 0 && focusIndex > catIndex && matchIndex > catIndex, "focus and query rows follow their category group")
    assert.notEqual(
      browserList.props.renderRow(catIndex),
      browserList.props.renderRow(catIndex),
      "virtual list rows must rebuild nodes for every render call",
    )
    assert.notEqual(
      browserList.props.renderRow(focusIndex),
      browserList.props.renderRow(focusIndex),
      "browser rows must not reuse nodes across virtual list render calls",
    )
    assert.equal(countByKey(root, "browser-row:p1:result"), 1, "the focus row has no separate top block")
    assert.equal(findByKey(root, "browser-row:p3:result"), undefined, "non-matching rows are still filtered")
    const focusedRow = findByKey(root, "browser-row:p1:result")
    assert.ok(focusedRow.props.fill !== undefined, "the focus row keeps its focus highlight")
    const focusedBody = findByKey(focusedRow, "browser-body:p1:result")
    assert.equal(focusedBody.props.h, undefined, "the focus row is expanded")
    assert.equal(focusedBody.props.disabled, undefined)
    assert.ok(findByText(focusedBody, "focused output body") !== undefined, "focused details are rendered in place")

    const eventNode = findByKey(root, "event:p1")
    assert.ok(eventNode !== undefined)
    eventNode.props.onPress({})
    assert.equal(memory.ui.browserOpen, "toolResults")
    assert.equal(memory.ui.browserFocus, "p1")
    assert.equal(memory.ui.browserRowQuery, "question")
    assert.equal(memory.ui.browserLive, false)
    assert.equal(memory.ui.selected, "a1")
    assert.equal(ds.cache.detailsJump, true)

    const rerendered = renderBrowser(r)
    ds.cache.fileList = fileListState(["1", "D:/repo", "", "a1", "", "all", "count"].join("|"))
    const rerenderedWithFile = renderBrowser(r)
    const fileHead = findByKey(rerenderedWithFile, "file-head:src/a.ts") ?? findByKey(rerendered, "file-head:src/a.ts")
    assert.ok(fileHead !== undefined)
    const fileLink = findByKey(rerenderedWithFile, "file-link:src/a.ts") ?? findByKey(rerendered, "file-link:src/a.ts")
    assert.ok(fileLink !== undefined)
    assert.equal(fileLink.props.items[0].href, "src/a.ts")
    assert.equal(typeof fileLink.props.onLink, "function")
    assert.equal(fileLink.props.cursor, "pointer")
    fileHead.props.onPress({})
    const opened = renderBrowser(r)
    const opNode = findByKey(opened, "file-op:p9:0")
    assert.ok(opNode !== undefined)
    opNode.props.onPress({})
    assert.equal(memory.ui.browserOpen, "toolResults")
    assert.equal(memory.ui.browserFocus, "p9:0")
    assert.equal(memory.ui.browserRowQuery, "src/a.ts")
    assert.equal(memory.ui.browserLive, true)
  })

  test("renders the Details shell immediately with section placeholders while loading", async () => {
    const { createState, datasetOf, memoryOf } = await import("../../src/gui/state.ts")
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { renderBrowser } = await import("../../src/gui/sections/browser.ts")
    const { recordViewScroll } = await import("../../src/gui/render.ts")
    const state = createState()
    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : token === "border-base" ? "#3a3a40" : "#888888",
    )
    const t = makeTranslate("en")
    const rpcCalls: string[] = []
    const env: any = {
      state,
      services: {
        I18n: { Locale: () => ({ id: "en" }) },
        Server: {
          async RpcAsync(_id: string, method: string) {
            rpcCalls.push(method)
            if (method === "fileList") {
              return {
                ok: true,
                status: 200,
                json: {
                  output: {
                    revision: 1,
                    groupCount: 0,
                    kindCounts: {
                      all: { files: 0, ops: 0 },
                      read: { files: 0, ops: 0 },
                      write: { files: 0, ops: 0 },
                      search: { files: 0, ops: 0 },
                      image: { files: 0, ops: 0 },
                    },
                    total: 0,
                    added: 0,
                    removed: 0,
                    offset: 0,
                    rows: [],
                  },
                },
                text: "",
              }
            }
            if (method === "commandList") {
              return {
                ok: true,
                status: 200,
                json: {
                  output: {
                    revision: 1,
                    summary: { runs: 0, failed: 0, totalMs: 0, background: 0, programs: [] },
                    counts: { all: 0, failed: 0, slow: 0, background: 0 },
                    total: 0,
                    offset: 0,
                    rows: [],
                  },
                },
                text: "",
              }
            }
            return { ok: true, status: 200, json: { output: {} }, text: "" }
          },
        },
      },
      changed: { Version: () => 0, Fire: () => {} },
      editors: {},
      T: t,
      bump: () => {},
      fire: () => {},
      memory: (id: string) => memoryOf(id),
      commitUi: () => {},
      setUiField: () => {},
      setQuery: () => {},
      palette: () => palette,
    }
    const ds = datasetOf(state, "ses_loading", "local", "D:/repo")
    ds.revision = 1
    ds.loadingHistory = true
    const memory = memoryOf("ses_loading")
    memory.ui.view = "browser"
    memory.ui.browserLive = true
    const r: any = {
      env,
      view: { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn },
      props: {},
      sessionId: "ses_loading",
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
    const loading = renderBrowser(r)
    assert.ok(findByKey(loading, "details-progress") !== undefined)
    assert.ok(findByText(loading, t("browser.loadingHistory")) !== undefined)
    assert.ok(findByKey(loading, "trend-loading") !== undefined)
    assert.ok(findByKey(loading, "timing-trend-loading") !== undefined)
    assert.ok(findByKey(loading, "browser-loading") !== undefined)
    assert.ok(findByKey(loading, "events-loading") !== undefined)
    assert.ok(findByKey(loading, "compactions-loading") !== undefined)
    assert.equal(findByKey(loading, "browser-groups"), undefined)
    ds.messageCount = 321
    const progress = renderBrowser(r)
    assert.ok(findByText(progress, t("browser.loadingHistoryCount", { count: "321" })) !== undefined)
    ds.messageCount = 0
    recordViewScroll(r, "browser", { y: 30 })
    assert.equal(ds.cache.toolScanRequested, true, "scrolling during loading queues the list scan")
    assert.equal(rpcCalls.length, 0, "the list scan waits for the render slice")
    renderBrowser(r)
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.ok(rpcCalls.includes("fileList"))
    assert.ok(rpcCalls.includes("commandList"))
    assert.equal(rpcCalls.includes("toolScan"), false, "Details lists never request the full tool scan")
    const partialScan = renderBrowser(r)
    assert.ok(findByText(partialScan, t("files.empty")) !== undefined)
    assert.ok(findByText(partialScan, t("commands.empty")) !== undefined)

    ds.loadingHistory = false
    ds.loaded = true
    ds.analysisPending = true
    const analyzing = renderBrowser(r)
    assert.ok(findByText(analyzing, t("browser.loadingAnalysis")) !== undefined)
    assert.ok(findByKey(analyzing, "trend-loading") !== undefined)

    ds.analysisPending = false
    ds.analysisFailed = true
    const failed = renderBrowser(r)
    assert.equal(failed.children.length, 7)
    assert.equal(findByKey(failed, "details-progress"), undefined)
    ds.analysis = {
      revision: 1,
      messageCount: 0,
      messageIds: [],
      steps: [],
      tokenSteps: [],
      generated: { reasoning: 0, answers: 0, calls: 0 },
      tools: [],
      stepTiming: [],
      timing: {},
      events: [],
      compactions: [],
      tokenTurns: [],
      turnTiming: [],
      costStats: { total: 0, average: 0, steps: 0, estimated: 0, fallback: 0 },
      turnCount: 0,
      eventCounts: { inject: 0, skill: 0, compaction: 0, model: 0, agent: 0, ask: 0, spawn: 0, error: 0 },
      eventTotal: 0,
      commandCount: 0,
      fileCounts: { read: 0, write: 0, search: 0 },
      modelReplies: 0,
      topTools: [],
      priceVersion: 0,
    } as any
    ds.analysisFailed = false
    ds.cache.detailsWarm = true
    const preparing = renderBrowser(r)
    assert.ok(findByKey(preparing, "trend-loading") !== undefined)
    assert.ok(findByKey(preparing, "timing-trend-loading") !== undefined)
    assert.ok(findByKey(preparing, "browser") !== undefined, "lists stay visible while charts warm")
    assert.ok(findByKey(preparing, "details-progress") !== undefined || findByText(preparing, t("loading")) !== undefined)
    ds.cache.detailsWarm = false
    ds.analysis = { ...ds.analysis, turnCount: 4 } as any
    ds.analysisVersion = 1
    ds.cache.historyPartial = true
    const partial = renderBrowser(r)
    assert.ok(findByText(partial, t("trend.counts", { turns: "4", steps: "…" })) !== undefined)
    ds.cache.historyPartial = false
    const settled = renderBrowser(r)
    assert.ok(findByText(settled, t("trend.counts", { turns: "4", steps: "0" })) !== undefined)
    state.revoked = true
  })

  test("keeps the file and command scan lazy until Details is scrolled or loaded", async () => {
    const { createState, datasetOf, bumpRevs, memoryOf } = await import("../../src/gui/state.ts")
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { renderBrowser } = await import("../../src/gui/sections/browser.ts")
    const { recordViewScroll } = await import("../../src/gui/render.ts")
    const state = createState()
    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : token === "border-base" ? "#3a3a40" : "#888888",
    )
    const t = makeTranslate("en")
    const analysis = {
      revision: 1,
      messageCount: 1,
      messageIds: ["a1"],
      steps: [
        {
          id: "a1",
          at: at(1),
          turn: 1,
          step: 1,
          duration: 1000,
          prompt: 100,
          output: 10,
          reasoning: 0,
          cacheRead: 0,
          cacheWrite: 0,
          cost: 0,
          wait: 0,
          delegation: 0,
          total: 100,
          byCategory: {},
          headerMissing: false,
          afterCompaction: false,
        },
      ],
      tokenSteps: [],
      generated: { reasoning: 0, answers: 0, calls: 0 },
      tools: [],
      stepTiming: [],
      timing: {},
      events: [],
      compactions: [],
      tokenTurns: [],
      turnTiming: [],
      costStats: { total: 0, average: 0, steps: 0, estimated: 0, fallback: 0 },
      turnCount: 1,
      eventCounts: { inject: 0, skill: 0, compaction: 0, model: 0, agent: 0, ask: 0, spawn: 0, error: 0 },
      eventTotal: 0,
      commandCount: 0,
      fileCounts: { read: 0, write: 0, search: 0 },
      lastAgent: "build",
      modelReplies: 1,
      latestDoneId: "a1",
      topTools: [],
      priceVersion: 0,
    } as any
    const calls: string[] = []
    let fires = 0
    const ok = (output: any) => ({ ok: true, status: 200, json: { output }, text: "" })
    const env: any = {
      state,
      services: {
        I18n: { Locale: () => ({ id: "en" }) },
        Server: {
          async RpcAsync(_id: string, method: string) {
            calls.push(method)
            if (method === "fileList") {
              return ok({
                revision: 1,
                groupCount: 1,
                kindCounts: {
                  all: { files: 1, ops: 1 },
                  read: { files: 0, ops: 0 },
                  write: { files: 1, ops: 1 },
                  search: { files: 0, ops: 0 },
                  image: { files: 0, ops: 0 },
                },
                total: 1,
                added: 1,
                removed: 0,
                offset: 0,
                rows: [
                  {
                    path: "src/a.ts",
                    reads: 0,
                    writes: 1,
                    searches: 0,
                    additions: 1,
                    deletions: 0,
                    opsCount: 1,
                    lines: 1,
                    latestAt: at(1),
                    ops: [],
                  },
                ],
              })
            }
            if (method === "commandList") {
              return ok({
                revision: 1,
                summary: { runs: 0, failed: 0, totalMs: 0, background: 0, programs: [] },
                counts: { all: 0, failed: 0, slow: 0, background: 0 },
                total: 0,
                offset: 0,
                rows: [],
              })
            }
            if (method === "browser") return ok({ groups: [] })
            if (method === "brief") return ok({ brief: { inputs: [], response: [] } })
            return ok({})
          },
        },
      },
      changed: { Version: () => fires, Fire: () => {} },
      editors: {},
      T: t,
      bump: (key: any) => bumpRevs(state, key),
      fire: () => {
        fires += 1
      },
      memory: (id: string) => memoryOf(id),
      commitUi: () => {
        bumpRevs(state, "ui")
        fires += 1
      },
      setUiField: (ui: any, key: string, value: any) => {
        ui[key] = value
        bumpRevs(state, "ui")
      },
      setQuery: (key: string, value: string) => {
        memoryOf("ses_lazy_button").ui[key as keyof ReturnType<typeof memoryOf>["ui"]] = value as never
      },
      palette: () => palette,
    }
    const view = { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn }
    const makeR = (id: string, ds: any) => {
      const memory = memoryOf(id)
      memory.view = "browser"
      memory.ui.view = "browser"
      memory.scroll.clear()
      memory.ui.browserLive = true
      env.activeUi = memory.ui
      env.activeSessionId = id
      return {
        env,
        view,
        props: {},
        sessionId: id,
        serverId: "local",
        directory: "D:/repo",
        ui: memory.ui,
        palette,
        width: 400,
        height: 700,
        dark: true,
        reducedMotion: false,
        ds,
      } as any
    }
    const setup = (id: string) => {
      const ds = datasetOf(state, id, "local", "D:/repo")
      ds.revision = 1
      ds.analysis = analysis
      ds.analysisVersion = 1
      ds.loaded = true
      bumpRevs(state, "structure")
      bumpRevs(state, "data")
      return ds
    }
    const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
    const tick = async () => {
      for (let i = 0; i < 12; i++) await sleep(0)
    }

    const scanCalls = (method: string) => calls.filter((name) => name === method).length

    const ds = setup("ses_lazy_button")
    const r = makeR("ses_lazy_button", ds)
    const first = renderBrowser(r)
    assert.equal(scanCalls("toolScan"), 0, "opening Details does not request the full scan")
    assert.equal(scanCalls("fileList"), 0)
    assert.equal(scanCalls("commandList"), 0)
    assert.ok(findByKey(first, "files-load") !== undefined)
    assert.ok(findByKey(first, "commands-load") !== undefined)
    assert.equal(findByKey(first, "files-scroll"), undefined)
    const load = findByKey(first, "files-load")
    load.props.onPress({})
    assert.equal(ds.cache.toolScanRequested, true)
    const pending = renderBrowser(r)
    assert.equal(findByKey(pending, "files-load"), undefined)
    assert.ok(findByText(pending, t("loading")) !== undefined)
    await tick()
    assert.equal(scanCalls("fileList"), 1)
    assert.equal(scanCalls("commandList"), 1)
    assert.equal(scanCalls("toolScan"), 0)
    assert.equal(ds.toolScan, undefined)
    const loaded = renderBrowser(r)
    assert.ok(findByKey(loaded, "files-scroll") !== undefined)
    assert.ok(findByText(loaded, t("commands.empty")) !== undefined)
    assert.equal(findByKey(loaded, "files-load"), undefined)
    assert.equal(findByKey(loaded, "commands-load"), undefined)
    assert.equal(scanCalls("fileList"), 1, "loaded pages are not re-requested on every render")

    // Scrolling the main Details viewport starts the same lazy request.
    const ds2 = setup("ses_lazy_scroll")
    const r2 = makeR("ses_lazy_scroll", ds2)
    renderBrowser(r2)
    recordViewScroll(r2, "overview", { y: 30 })
    recordViewScroll(r2, "browser", { y: 0 })
    assert.equal(ds2.cache.toolScanRequested, undefined)
    assert.equal(scanCalls("fileList"), 1)
    recordViewScroll(r2, "browser", { y: 30 })
    assert.equal(ds2.cache.toolScanRequested, true)
    renderBrowser(r2)
    await tick()
    assert.equal(scanCalls("fileList"), 2)
    assert.equal(scanCalls("commandList"), 2)
    assert.equal(scanCalls("toolScan"), 0)
    assert.equal(ds2.toolScan, undefined)
    state.revoked = true
  })

  test("fleet tree cards keep the old column layout, hue bar and text rhythm", async () => {
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { layoutFleet } = await import("../../src/shared/fleet.ts")
    const { renderFleetTree } = await import("../../src/gui/fleetView.ts")
    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : "#888888",
    )
    const root: any = {
      id: "root",
      title: "Root",
      agent: "manager",
      model: "gpt",
      prompt: 10,
      output: 5,
      cost: 0.12,
      createdAt: 1,
      updatedAt: 2,
      running: false,
      completed: true,
      directory: "",
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      depth: 0,
      family: -1,
      isCurrent: true,
    }
    const forest: any = { nodes: [root], edges: [], rootID: "root", solo: true }
    const layout = layoutFleet(forest, 420)
    const d: any = {
      forest,
      layout,
      byID: new Map([["root", root]]),
      heads: new Map(),
      activeOf: new Map([["root", 3_720_000]]),
      limitOf: () => undefined,
      stageWidth: 420,
      inspected: root,
    }
    const env: any = {
      services: {},
      state: { revoked: true },
      T: makeTranslate("en"),
      fire: () => {},
    }
    const view = { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn }
    const r: any = {
      env,
      view,
      sessionId: "ses_tree",
      serverId: "local",
      directory: "D:/repo",
      ui: {},
      palette,
      width: 474,
      height: 700,
      dark: true,
      reducedMotion: false,
      ds: { cache: {} },
    }
    const tree = renderFleetTree(r, d, "v1")
    assert.equal(tree.props.key, "fleet-stage")
    assert.equal(findByKey(tree, "fleet-tree-hscroll"), undefined)
    assert.equal(findByKey(tree, "fleet-tree-vscroll"), undefined)
    const card = findByKey(tree, "card:root")
    assert.ok(card !== undefined)
    assert.equal(card.type, "col", "card children stack vertically like the old flex-direction: column card")
    assert.equal(card.props.h, 112)
    assert.equal(card.props.px, 9)
    assert.equal(card.props.py, 8)
    assert.equal(card.props.gap, 3)
    assert.equal("selected" in card.props, false, "pin state must not repaint the card as a selected surface")
    const hue = findByKey(card, "hue")
    assert.ok(hue !== undefined)
    assert.deepEqual(hue.props.pin, { left: 1, top: 1, bottom: 1 })
    assert.equal(hue.props.w, 2)
    assert.equal(findByKey(card, "head").type, "row")
    const duty = findByKey(card, "duty")
    assert.equal(duty.props.noWrap, true)
    assert.equal(duty.props.lineHeight, 14.5)
    const metric = findByKey(card, "metric")
    assert.equal(metric.props.noWrap, true)
    assert.equal(metric.props.lineHeight, 14.5)
    assert.equal(findByKey(card, "active").props.lineHeight, 13.05)
    const badge = findByText(card, env.T("fleet.self"))
    assert.ok(badge !== undefined)
    assert.equal(badge.props.lineHeight, 13.05)
  })

  test("fleet tree draws draggable scrollbars only when the layout overflows", async () => {
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { layoutFleet } = await import("../../src/shared/fleet.ts")
    const { renderFleetTree } = await import("../../src/gui/fleetView.ts")
    const { fleetCacheOf } = await import("../../src/gui/fleetDerive.ts")
    const palette = buildPalette("dark", true, (token) => (token === "text-base" ? "#cfd2d6ff" : "#888888"))
    const fleetNode = (id: string, title: string, parentID?: string, depth = 0): any => ({
      id,
      title,
      ...(parentID === undefined ? {} : { parentID }),
      agent: "build",
      model: "m",
      prompt: 10,
      output: 5,
      cost: 0.12,
      createdAt: 1,
      updatedAt: 2,
      running: false,
      completed: true,
      directory: "",
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      depth,
      family: -1,
      isCurrent: id === "root",
    })
    const root = fleetNode("root", "Root")
    const children = Array.from({ length: 12 }, (_, index) => fleetNode(`child${index}`, `Child ${index}`, "root", 1))
    const forest: any = {
      nodes: [root, ...children],
      edges: children.map((child) => ({ from: "root", to: child.id })),
      rootID: "root",
      solo: false,
    }
    const layout = layoutFleet(forest, 420)
    assert.ok(layout.width > 300 && layout.height > 420)
    const d: any = {
      forest,
      layout,
      byID: new Map([root, ...children].map((node) => [node.id, node])),
      heads: new Map(),
      activeOf: new Map([["root", 3_720_000]]),
      limitOf: () => undefined,
      stageWidth: 300,
      inspected: root,
    }
    let fires = 0
    const env: any = {
      services: {},
      state: { revoked: true },
      T: makeTranslate("en"),
      fire: () => {
        fires += 1
      },
      setUiField: (ui: any, key: string, value: any) => {
        ui[key] = value
      },
    }
    const view = { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn }
    const r: any = {
      env,
      view,
      sessionId: "ses_tree_scroll",
      serverId: "local",
      directory: "D:/repo",
      ui: {},
      palette,
      width: 354,
      height: 700,
      dark: true,
      reducedMotion: false,
      ds: { cache: {} },
    }
    const cache = fleetCacheOf(env, "ses_tree_scroll")
    const first = renderFleetTree(r, d, "v1")
    assert.equal(cache.treeLeft, 0)
    assert.equal(cache.treeTop, 0)
    const horizontal = findByKey(first, "fleet-tree-hscroll-hit")
    const vertical = findByKey(first, "fleet-tree-vscroll-hit")
    assert.ok(horizontal !== undefined && vertical !== undefined)
    const overlay = findByKey(first, "fleet-tree-surface")
    assert.ok(overlay !== undefined)
    overlay.props.onPointerDown({ x: 50, y: 200, button: "left", buttons: 1 })
    overlay.props.onPointerUp({ x: 50, y: 200 })
    assert.equal(r.ui.fleetPinned, "child0", "the wheel overlay forwards card clicks")
    r.ui.fleetPinned = undefined
    overlay.props.onPointerMove({ x: 50, y: 200, buttons: 0 })
    assert.equal(r.ui.fleetHover, "child0", "the wheel overlay forwards card hover")
    overlay.props.onPointerMove({ x: 1, y: 1, buttons: 0 })
    assert.equal(r.ui.fleetHover, undefined)

    horizontal.props.onPointerDown({ nx: 1 })
    assert.ok(cache.treeLeft !== undefined && cache.treeLeft > 0)
    assert.ok(fires > 0)
    const scrolled = renderFleetTree(r, d, "v1")
    assert.ok(findByKey(scrolled, "fleet-tree-hscroll").props.pin.left > 0)
    findByKey(scrolled, "fleet-tree-hscroll-hit").props.onPointerMove({ nx: 0, buttons: 1 })
    assert.equal(cache.treeLeft, 0)
    const released = renderFleetTree(r, d, "v1")
    findByKey(released, "fleet-tree-hscroll-hit").props.onPointerUp()
    const afterRelease = fires
    findByKey(released, "fleet-tree-hscroll-hit").props.onPointerMove({ nx: 1, buttons: 1 })
    assert.equal(fires, afterRelease, "moving without an active drag is ignored")

    findByKey(scrolled, "fleet-tree-vscroll-hit").props.onPointerDown({ ny: 1 })
    const maxTop = layout.height - 420
    assert.equal(cache.treeTop, maxTop)
    const verticalScrolled = renderFleetTree(r, d, "v1")
    assert.ok(findByKey(verticalScrolled, "fleet-tree-vscroll").props.pin.top > 0)
    assert.equal(findByKey(verticalScrolled, "fleet-canvas").props.pin.top, -maxTop)

    // Mouse wheel over the tree scrolls its vertical viewport; negative dy moves toward later rows.
    cache.treeTop = 0
    const wheelBase = renderFleetTree(r, d, "v1")
    const firesBeforeWheel = fires
    findByKey(wheelBase, "fleet-tree-surface").props.onScroll({ dy: -100 })
    assert.equal(cache.treeTop, 100)
    assert.ok(fires > firesBeforeWheel)
    findByKey(renderFleetTree(r, d, "v1"), "fleet-tree-surface").props.onScroll({ dy: 40 })
    assert.equal(cache.treeTop, 60)
  })

  test("fleet timeline scrollbars drag both adaptive and overview viewports", async () => {
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { renderFleetTimeline } = await import("../../src/gui/fleetView.ts")
    const palette = buildPalette("dark", true, (token) => (token === "text-base" ? "#cfd2d6ff" : "#888888"))
    const timelineNode = (index: number): any => ({
      id: `n${index}`,
      title: `Node ${index}`,
      agent: "build",
      model: "m",
      prompt: 10,
      output: 5,
      cost: 0.1,
      createdAt: 1,
      updatedAt: 2,
      running: false,
      completed: true,
      directory: "",
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      depth: 0,
      family: -1,
      isCurrent: index === 0,
    })
    const rows = Array.from({ length: 20 }, (_, index) => ({
      node: timelineNode(index),
      spans: [{ start: 1, end: 2 }],
      start: 1,
      end: 2,
    }))
    const timeline: any = {
      rows,
      start: 1,
      end: 2_000_001,
      now: 2_000_001,
      ticks: [],
      buckets: Array.from({ length: 20 }, () => 1),
      peak: 2,
      links: [],
      segments: [{ start: 1, end: 2_000_001, from: 0, to: 1, gap: 0 }],
      active: 2_000_000,
      activeSum: 2_000_000,
    }
    const d: any = { timeline, chain: undefined, inspected: undefined }
    let fires = 0
    let commits = 0
    let svgCalls = 0
    const memory: any = { ui: {} }
    const env: any = {
      services: {
        Images: {
          FromSvg: () => {
            svgCalls += 1
            return "img"
          },
          State: () => ({ status: "loading" }),
          Release: () => {},
        },
      },
      state: { revoked: true },
      T: makeTranslate("en"),
      memory: () => memory,
      fire: () => {
        fires += 1
      },
      commitUi: () => {
        commits += 1
      },
    }
    const r: any = {
      env,
      view: { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn },
      sessionId: "ses_timeline_scroll",
      serverId: "local",
      directory: "D:/repo",
      ui: memory.ui,
      palette,
      width: 400,
      height: 700,
      dark: true,
      reducedMotion: false,
      ds: { cache: {} },
    }
    const first = renderFleetTimeline(r, d, "v1")
    const firstCanvas = findByKey(first, "fleet-timeline-canvas")
    assert.equal(firstCanvas.type, "canvas")
    assert.ok(Array.isArray(firstCanvas.props.shapes) && firstCanvas.props.shapes.length > 0)
    assert.ok(firstCanvas.props.shapes.some((op: any) => op.kind === "rect"))
    assert.equal(findByKey(first, "fleet-surface").type, "surface")
    const horizontal = findByKey(first, "fleet-hscroll-hit")
    const vertical = findByKey(first, "fleet-vscroll-hit")
    assert.ok(horizontal !== undefined && vertical !== undefined)
    const svgCallsBeforePan = svgCalls

    horizontal.props.onPointerDown({ nx: 1 })
    assert.ok(memory.fleetLeft > 0)
    assert.ok(fires > 0)
    const scrolled = renderFleetTimeline(r, d, "v1")
    assert.ok(findByKey(scrolled, "fleet-hscroll").props.pin.left > 0)
    assert.notDeepEqual(findByKey(scrolled, "fleet-timeline-canvas").props.shapes, firstCanvas.props.shapes)
    assert.equal(svgCalls, svgCallsBeforePan, "timeline panning never decodes another SVG image")
    findByKey(scrolled, "fleet-vscroll-hit").props.onPointerDown({ ny: 1 })
    assert.ok(memory.fleetTop > 0)
    const afterScroll = fires
    findByKey(scrolled, "fleet-vscroll-hit").props.onPointerMove({ ny: 0, buttons: 0 })
    assert.equal(fires, afterScroll, "moves without the primary button are ignored")
    findByKey(scrolled, "fleet-vscroll-hit").props.onPointerUp()
    findByKey(scrolled, "fleet-vscroll-hit").props.onPointerMove({ ny: 0, buttons: 1 })
    assert.equal(fires, afterScroll, "moves after pointer up are ignored")

    // Adaptive wheel direction: negative dy scrolls toward later rows.
    memory.fleetLeft = 0
    memory.fleetTop = 0
    const wheelBase = renderFleetTimeline(r, d, "v1")
    const firesBeforeWheel = fires
    findByKey(wheelBase, "fleet-surface").props.onScroll({
      dy: -100,
      dx: 0,
      x: 20,
      y: 20,
      shift: false,
      ctrl: false,
      meta: false,
    })
    assert.equal(memory.fleetTop, 100)
    assert.ok(fires > firesBeforeWheel)
    findByKey(renderFleetTimeline(r, d, "v1"), "fleet-surface").props.onScroll({
      dy: 40,
      dx: 0,
      x: 20,
      y: 20,
      shift: false,
      ctrl: false,
      meta: false,
    })
    assert.equal(memory.fleetTop, 60)

    // Dragging updates the viewport and redraws vector shapes synchronously, without image handles.
    memory.fleetLeft = 0
    memory.fleetTop = 0
    const dragBase = renderFleetTimeline(r, d, "v1")
    const dragSurface = findByKey(dragBase, "fleet-surface")
    const dragShapes = findByKey(dragBase, "fleet-timeline-canvas").props.shapes
    dragSurface.props.onPointerDown({ x: 100, y: 50, button: "left", buttons: 1 })
    dragSurface.props.onPointerMove({ x: 80, y: 50, buttons: 1 })
    assert.equal(memory.fleetLeft, 20)
    const dragged = renderFleetTimeline(r, d, "v1")
    assert.notDeepEqual(findByKey(dragged, "fleet-timeline-canvas").props.shapes, dragShapes)
    assert.equal(svgCalls, svgCallsBeforePan)

    // Overview zoom shows only the horizontal scrollbar and updates the pan state.
    memory.ui.fleetTimelineFit = "overview"
    renderFleetTimeline(r, d, "v1")
    memory.ui.fleetZoom = 2
    const zoomed = renderFleetTimeline(r, d, "v1")
    assert.equal(findByKey(zoomed, "fleet-vscroll-hit"), undefined)
    const overviewHorizontal = findByKey(zoomed, "fleet-hscroll-hit")
    assert.ok(overviewHorizontal !== undefined)
    overviewHorizontal.props.onPointerDown({ nx: 1 })
    assert.ok(memory.ui.fleetPanX > 0)
    assert.ok(commits > 0)
  })

  test("keeps Details models cached across live-event revision bumps", async () => {
    const { createState, datasetOf, bumpRevs, memoryOf } = await import("../../src/gui/state.ts")
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { renderBrowser } = await import("../../src/gui/sections/browser.ts")
    const state = createState()
    state.revoked = true
    const ds = datasetOf(state, "ses_live", "local", "D:/repo")
    ds.revision = 1
    ds.messageCount = 1
    ds.loaded = true
    ds.analysisVersion = 1
    ds.analysis = {
      revision: 1,
      messageCount: 1,
      messageIds: ["u1"],
      steps: [],
      tokenSteps: [],
      generated: { reasoning: 0, answers: 0, calls: 0 },
      tools: [],
      stepTiming: [],
      timing: {},
      events: [],
      compactions: [],
      tokenTurns: [],
      turnTiming: [],
      costStats: { total: 0, average: 0, steps: 0, estimated: 0, fallback: 0 },
      turnCount: 0,
      eventCounts: { inject: 0, skill: 0, compaction: 0, model: 0, agent: 0, ask: 0, spawn: 0, error: 0 },
      eventTotal: 0,
      commandCount: 0,
      fileCounts: { read: 0, write: 0, search: 0 },
      modelReplies: 0,
      topTools: [],
      priceVersion: 0,
    } as any
    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : token === "border-base" ? "#3a3a40" : "#888888",
    )
    const memory = memoryOf("ses_live")
    memory.view = "browser"
    memory.ui.view = "browser"
    const env: any = {
      state,
      services: { I18n: { Locale: () => ({ id: "en" }) } },
      changed: { Version: () => 0, Fire: () => {} },
      editors: {},
      T: makeTranslate("en"),
      bump: (key: any) => bumpRevs(state, key),
      fire: () => {},
      memory: (id: string) => memoryOf(id),
      commitUi: () => {},
      setUiField: () => {},
      setQuery: () => {},
      palette: () => palette,
    }
    const versions = new Map<string, string>()
    const view = {
      Memo: (key: string, version: string, build: () => any) => {
        versions.set(key, version)
        return build()
      },
      Handler: (fn: any) => fn,
    }
    const r: any = {
      env,
      view,
      props: {},
      sessionId: "ses_live",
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
    renderBrowser(r)
    assert.equal(ds.cache.detailsShown, true)
    const base = ds.cache.base.value
    const trend = ds.cache.trendBase.value
    const timing = ds.cache.timingBase.value
    const browserVersion = versions.get("details-browser")
    const trendVersion = versions.get("trend-section")
    const timingVersion = versions.get("timing-trend-section")
    const filesVersion = versions.get("details-files")
    const commandsVersion = versions.get("details-commands")
    const compactionsVersion = versions.get("details-compactions")
    bumpRevs(state, "data")
    bumpRevs(state, "structure")
    bumpRevs(state, "settle")
    renderBrowser(r)
    assert.equal(ds.cache.base.value, base)
    assert.equal(ds.cache.trendBase.value, trend)
    assert.equal(ds.cache.timingBase.value, timing)
    assert.equal(versions.get("details-browser"), browserVersion)
    assert.equal(versions.get("trend-section"), trendVersion)
    assert.equal(versions.get("timing-trend-section"), timingVersion)
    assert.equal(versions.get("details-files"), filesVersion)
    assert.equal(versions.get("details-commands"), commandsVersion)
    assert.equal(versions.get("details-compactions"), compactionsVersion)
    ds.analysis = { ...ds.analysis, revision: 2 } as any
    ds.analysisVersion = 2
    renderBrowser(r)
    assert.notEqual(ds.cache.trendBase.value, trend)
    assert.notEqual(ds.cache.timingBase.value, timing)
    assert.equal(versions.get("details-files"), filesVersion, "files only rebuilds when its scan or filters change")
    assert.equal(versions.get("details-commands"), commandsVersion, "commands only rebuilds when its scan or filters change")
    assert.equal(versions.get("details-compactions"), compactionsVersion, "unchanged compactions keep their memo")
  })

  test("keeps fleet sections stable across unrelated live revisions", async () => {
    const { createState, datasetOf, bumpRevs, memoryOf } = await import("../../src/gui/state.ts")
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { renderFleet } = await import("../../src/gui/sections/fleet.ts")
    const state = createState()
    state.revoked = true
    const ds = datasetOf(state, "ses_fleet", "local", "D:/repo")
    ds.info = {
      id: "ses_fleet",
      title: "Fleet root",
      agent: "build",
      model: { id: "m", providerID: "p" },
      tokens: { input: 10, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.1,
      time: { created: 1, updated: 2 },
      location: { directory: "D:/repo" },
    }
    ds.revision = 1
    ds.loaded = true
    const root: any = {
      id: "ses_fleet",
      title: "Fleet root",
      agent: "build",
      provider: "p",
      model: "m",
      directory: "D:/repo",
      createdAt: 1,
      updatedAt: 2,
      running: false,
      completed: true,
      prompt: 10,
      output: 2,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0.1,
      depth: 0,
      family: -1,
      isCurrent: true,
    }
    const forest = { nodes: [root], edges: [], rootID: "ses_fleet", solo: true }
    const timeline = {
      rows: [{ node: root, spans: [{ start: 1, end: 2 }], start: 1, end: 2 }],
      start: 1,
      end: 2,
      now: 2,
      ticks: [],
      buckets: [],
      peak: 1,
      links: [],
      segments: [{ start: 1, end: 2, from: 0, to: 1, gap: 0 }],
      active: 1,
      activeSum: 1,
    }
    state.fleetModel = { forest, heads: {}, delegations: {}, timeline } as never
    state.fleetModelKey = "ses_fleet||1"
    state.fleet.loadingFamily = true
    const memory = memoryOf("ses_fleet")
    memory.view = "fleet"
    memory.ui.view = "fleet"
    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : token === "border-base" ? "#3a3a40" : "#888888",
    )
    const env: any = {
      state,
      services: { I18n: { Locale: () => ({ id: "en" }) } },
      changed: { Version: () => 0, Fire: () => {} },
      editors: {},
      T: makeTranslate("en"),
      bump: (key: any) => bumpRevs(state, key),
      fire: () => {},
      memory: (id: string) => memoryOf(id),
      commitUi: () => {},
      setUiField: () => {},
      setQuery: () => {},
      palette: () => palette,
    }
    const versions = new Map<string, string>()
    const view = {
      Memo: (key: string, version: string, build: () => any) => {
        versions.set(key, version)
        return build()
      },
      Handler: (fn: any) => fn,
    }
    const r: any = {
      env,
      view,
      props: {},
      sessionId: "ses_fleet",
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
    renderFleet(r)
    const timelineVersion = versions.get("fleet:timeline")
    const inspectorVersion = versions.get("fleet:inspector")
    assert.ok(timelineVersion !== undefined && inspectorVersion !== undefined)
    bumpRevs(state, "data")
    bumpRevs(state, "structure")
    bumpRevs(state, "settle")
    bumpRevs(state, "fleet")
    state.fleetNow = 999
    renderFleet(r)
    assert.equal(versions.get("fleet:timeline"), timelineVersion, "unrelated live revisions keep the timeline memo")
    assert.equal(versions.get("fleet:inspector"), inspectorVersion, "unrelated live revisions keep the inspector memo")
    memory.ui.fleetTimelineFit = "overview"
    bumpRevs(state, "ui")
    renderFleet(r)
    assert.notEqual(versions.get("fleet:timeline"), timelineVersion, "timeline fit rebuilds only the timeline")
    assert.equal(versions.get("fleet:inspector"), inspectorVersion, "timeline fit does not rebuild the inspector")
    memory.ui.fleetMode = "tree"
    renderFleet(r)
    const treeVersion = versions.get("fleet:tree")
    assert.ok(treeVersion !== undefined)
    bumpRevs(state, "data")
    bumpRevs(state, "structure")
    bumpRevs(state, "settle")
    bumpRevs(state, "fleet")
    state.fleetNow = 1001
    renderFleet(r)
    assert.equal(versions.get("fleet:tree"), treeVersion, "unrelated live revisions keep the tree memo")
    memory.scroll.set("fleet", 240)
    const scrolled = renderFleet(r)
    assert.equal(scrolled.props.key, "fleet")
    assert.equal(scrolled.props.minH, Math.ceil(240 + Math.max(160, 700 - 120)))
    memory.scroll.set("fleet", 0)
    assert.equal(renderFleet(r).props.minH, undefined)
  })

  test("virtualizes ScrollList rows and drags the custom scrollbar", async () => {
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { createState, datasetOf, memoryOf } = await import("../../src/gui/state.ts")
    const { ScrollList, listScrollStateOf, resetListScroll } = await import("../../src/gui/render.ts")
    const { ui } = await import("../../src/gui/host.ts")
    const palette = buildPalette("dark", true, (token) => (token === "text-base" ? "#cfd2d6ff" : "#888888"))
    const state = createState()
    const ds = datasetOf(state, "ses_scroll", "local", "D:/repo")
    let fires = 0
    const env: any = {
      state,
      services: { I18n: { Locale: () => ({ id: "en" }) } },
      T: makeTranslate("en"),
      memory: (id: string) => memoryOf(id),
      fire: () => {
        fires += 1
      },
    }
    const r: any = {
      env,
      view: { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn },
      sessionId: "ses_scroll",
      serverId: "local",
      directory: "D:/repo",
      ui: memoryOf("ses_scroll").ui,
      palette,
      width: 400,
      height: 700,
      dark: true,
      reducedMotion: false,
      ds,
    }
    const props = {
      key: "demo",
      stateKey: "demo",
      maxH: 100,
      height: 100,
      gap: 2,
      count: 50,
      rowHeight: 20,
      version: "v1",
      rowKey: (index: number) => `row-key:${index}`,
      renderRow: (index: number) => ui.row({ key: `row-${index}`, h: 20 }, []),
    }
    const build = () => ScrollList(r, props)
    const first = build()
    assert.equal(findByKey(first, "demo").props.h, 100)
    const list = findByKey(first, "demo:rows")
    assert.ok(list !== undefined)
    assert.equal(list.props.count, 50)
    assert.equal(list.props.gap, 2)
    assert.equal(list.props.estimatedRowHeight, 20)
    assert.equal(list.props.rowKey(3), "row-key:3")
    assert.equal("scrollToIndex" in list.props, false)
    assert.ok(findByKey(first, "demo-track") !== undefined)
    assert.ok(findByKey(first, "demo-thumb") !== undefined)
    const thumb = findByKey(first, "demo-thumb")
    assert.equal(thumb.props.pin.top, 0)
    assert.equal(thumb.props.h, 24)
    const track = findByKey(first, "demo-scroll-track")
    assert.ok(track !== undefined)
    assert.equal(track.type, "surface")
    assert.equal(track.props.pin.right, 0)
    assert.equal(track.props.w, 10)
    assert.equal(track.props.h, 100)

    // Clicking the middle of the track jumps to the matching row and arms scrollToIndex.
    track.props.onPointerDown({ ny: 0.5 })
    const scrollState = listScrollStateOf(ds, "demo")
    assert.equal(scrollState.drag !== undefined, true)
    assert.equal(scrollState.target, 25)
    assert.ok(Math.abs(scrollState.frac - 0.5) < 0.01)
    const jumped = build()
    assert.equal(findByKey(jumped, "demo:rows").props.scrollToIndex, 25)
    assert.ok(findByKey(jumped, "demo-thumb").props.pin.top > 0)
    const beforeDragFires = fires

    // Dragging past the end clamps to the last row; releasing ends the drag.
    findByKey(jumped, "demo-scroll-track").props.onPointerMove({ ny: 1, buttons: 1 })
    assert.equal(scrollState.target, 49)
    assert.equal(scrollState.frac, 1)
    assert.equal(fires, beforeDragFires + 1)
    const dragged = build()
    assert.equal(findByKey(dragged, "demo:rows").props.scrollToIndex, 49)
    findByKey(dragged, "demo-scroll-track").props.onPointerUp()
    assert.equal(scrollState.drag, undefined)
    const afterUp = fires
    findByKey(dragged, "demo-scroll-track").props.onPointerMove({ ny: 0.5, buttons: 1 })
    assert.equal(fires, afterUp, "moves after pointer up are ignored")
    findByKey(dragged, "demo-scroll-track").props.onPointerMove({ ny: 0.5, buttons: 0 })
    assert.equal(fires, afterUp, "moves without the primary button are ignored")

    // Clicking inside the thumb keeps the grab offset; clicking outside centers the thumb.
    resetListScroll(ds, "demo")
    const reset = build()
    assert.equal(findByKey(reset, "demo:rows").props.scrollToIndex, 0)
    findByKey(reset, "demo-scroll-track").props.onPointerDown({ ny: 0.1 })
    assert.equal(scrollState.target, 0)
    findByKey(reset, "demo-scroll-track").props.onPointerUp()

    // Native wheel scrolling updates the thumb fraction (throttled) and visible rows.
    const scrollList = findByKey(reset, "demo:rows")
    scrollList.props.onScroll({ fy: 0.4, maxY: 998 })
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(scrollState.frac, 0.4)
    const afterWheel = fires
    scrollList.props.onScroll({ y: 499, maxY: 998 })
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.ok(Math.abs(scrollState.frac - 0.5) < 0.01)
    assert.ok(fires > afterWheel)
    scrollList.props.onVisibleRows({ first: 10, last: 20 })
    assert.deepEqual(scrollState.visible, { first: 10, last: 20 })
    const afterVisible = fires
    scrollList.props.onVisibleRows({ first: 10, last: 20 })
    assert.equal(fires, afterVisible, "unchanged visible rows do not repaint")
    state.revoked = true

    // Short lists need no scrollbar.
    const short = ScrollList(r, { ...props, key: "short", stateKey: "short", count: 2 })
    assert.equal(findByKey(short, "short-track"), undefined)
    assert.equal(findByKey(short, "short-scroll-track"), undefined)
    assert.equal(findByKey(short, "short:rows").props.pr, 0)
  })

  test("fleet inspector keeps natural height and keeps head data while detail loads", async () => {
    const { buildPalette } = await import("../../src/gui/palette.ts")
    const { createState } = await import("../../src/gui/state.ts")
    const { renderFleetInspector } = await import("../../src/gui/fleetInspector.ts")
    const { fleetHoverHandler } = await import("../../src/gui/fleetUi.ts")
    const palette = buildPalette("dark", true, (token) =>
      token === "text-base" ? "#cfd2d6ff" : token === "border-base" ? "#3a3a40" : "#888888",
    )
    const baseNode: any = {
      id: "root",
      title: "Root",
      agent: "manager",
      model: "gpt",
      prompt: 10,
      output: 5,
      cost: 0.12,
      createdAt: 1,
      updatedAt: 2,
      running: false,
      completed: true,
      directory: "",
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      depth: 0,
      family: -1,
      isCurrent: true,
    }
    const child: any = { ...baseNode, id: "child", title: "Child", isCurrent: false, agent: "explore" }
    const detail: any = {
      ...baseNode,
      steps: 1,
      prompt: { at: 1, text: "do things" },
      rows: [{ id: "r1", kind: "assistant", text: "done", at: 2 }],
    }
    const head: any = {
      prompt: { at: 1, text: "child prompt" },
      steps: 2,
      cost: 0.5,
      composition: { total: 100, byCategory: { user: 100 } },
    }
    const t = makeTranslate("en")
    const view = { Memo: (_key: string, _version: string, build: () => any) => build(), Handler: (fn: any) => fn }
    const uiState: any = { fleetPinned: undefined, fleetHover: "root" }
    const calls: Array<{ key: string; value: any }> = []
    const state = createState()
    state.revoked = true
    const env: any = {
      services: {},
      state,
      T: t,
      fire: () => {},
      commitUi: () => {},
      setUiField: (_ui: any, key: string, value: any) => {
        uiState[key] = value
        calls.push({ key, value })
      },
    }
    const r: any = {
      env,
      view,
      sessionId: "ses_inspector",
      serverId: "local",
      directory: "D:/repo",
      ui: uiState,
      palette,
      width: 400,
      height: 700,
      dark: true,
      reducedMotion: false,
      ds: { cache: {} },
    }
    const d: any = {
      forest: { nodes: [baseNode, child], edges: [], rootID: "root", solo: false },
      byID: new Map([
        ["root", baseNode],
        ["child", child],
      ]),
      heads: new Map([["child", head]]),
      activeOf: new Map(),
      limitOf: () => undefined,
      inspected: baseNode,
      inspectedDetail: detail,
      inspectedDetailKey: "root|1",
      inspectedDetailStatus: "ready",
      delegations: new Map(),
      incoming: new Map(),
    }
    const first = renderFleetInspector(r, d, "v1")
    assert.equal(first.props.key, "fleet-inspector")
    assert.equal(first.props.scrollY, undefined, "inspector keeps natural height instead of an inner scroll pane")
    assert.equal(first.props.h, undefined)
    assert.equal(first.props.maxH, undefined)
    // Switching the hovered node swaps the inspector content but keeps its natural layout.
    uiState.fleetHover = "child"
    d.inspected = child
    d.inspectedDetail = undefined
    d.inspectedDetailKey = "child|1"
    d.inspectedDetailStatus = "pending"
    const second = renderFleetInspector(r, d, "v1|child")
    assert.equal(second.props.key, "fleet-inspector")
    assert.equal(second.props.scrollY, undefined)
    assert.equal(second.props.h, undefined)
    assert.equal(second.props.maxH, undefined)
    assert.ok(findByText(second, "child prompt") !== undefined, "pending detail keeps the head prompt visible")
    assert.ok(findByText(second, t("fleet.steps", { n: "2" })) !== undefined)
    // A stale leave from the previous card must not erase the newly hovered node.
    uiState.fleetHover = "child"
    fleetHoverHandler(r, "root")({ entered: false })
    assert.equal(uiState.fleetHover, "child")
    fleetHoverHandler(r, "child")({ entered: false })
    assert.equal(uiState.fleetHover, undefined)
    fleetHoverHandler(r, "child")({ entered: true })
    assert.equal(uiState.fleetHover, "child")
    assert.equal(calls.filter((call) => call.key === "fleetHover").length, 2)

    // Host-paged transcript rows render newest-first and show the total count.
    d.inspected = baseNode
    d.inspectedDetail = { ...baseNode, steps: 1, prompt: { at: 1, text: "paged prompt" }, rows: [], rowCount: 100, offset: 0 }
    d.inspectedDetailKey = "root|paged"
    d.inspectedDetailStatus = "ready"
    state.fleetMessagePages.set("root|paged", {
      key: "root|paged",
      stamp: 2,
      pages: new Map([
        [0, [{ id: "m0", messageID: "m0", kind: "assistant", name: "assistant", text: "newest message", at: 3 }]],
      ]),
      pending: new Set(),
      failed: false,
    })
    const paged = renderFleetInspector(r, d, "v3")
    assert.ok(findByText(paged, t("fleet.messageCount", { shown: "1", total: "100" })) !== undefined)
    const pagedList = findByKey(paged, "fleet-messages:root:rows")
    assert.ok(pagedList !== undefined)
    assert.equal(pagedList.props.count, 100)
    assert.ok(findByText(pagedList.props.renderRow(0), "newest message") !== undefined)
    assert.ok(findByText(pagedList.props.renderRow(1), t("loading")) !== undefined)
  })
})
