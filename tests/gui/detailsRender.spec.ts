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

function findByKey(node: any, key: string): any {
  if (node === null || typeof node !== "object") return undefined
  if (node.props?.key === key) return node
  const children = Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]
  for (const child of children) {
    const found = findByKey(child, key)
    if (found !== undefined) return found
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
  return undefined
}

function countByKey(node: any, key: string): number {
  if (node === null || typeof node !== "object") return 0
  let count = node.props?.key === key ? 1 : 0
  const children = Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children]
  for (const child of children) count += countByKey(child, key)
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
    assert.equal(commandsScroll.props.maxH, 218)
    assert.equal(commandsScroll.props.gap, 2)
    assert.equal(findByKey(commandsScroll, "command-attention"), undefined, "the attention rail sits above the scroll viewport")
    assert.ok(findByKey(first, "command-attention") !== undefined)
    assert.equal(findByKey(first, `cmd-row:${command.id}`).props.h, 20)
    const compactionsScroll = findByKey(first, "compactions-scroll")
    assert.ok(compactionsScroll !== undefined)
    assert.equal(compactionsScroll.props.maxH, 218)
    assert.equal(compactionsScroll.props.gap, 2)
    assert.equal(findByKey(first, "compaction:c1").props.minH, 20)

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
          id: "p9:0",
          messageID: "a1",
          at: at(2),
          kind: "write",
          path: "src/a.ts",
          tool: "edit",
          additions: 1,
          deletions: 0,
          status: "completed",
        } as any,
      ],
    }
    ds.loaded = true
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
    const mainInput = browserRequestOf(mainBase, memory.ui)
    const mainKey = browserRequestKeyOf(ds, mainInput)
    const mainScope = browserScopeKeyOf(ds, mainBase)
    const groups = [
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
    ds.cache.browser = {
      entries: new Map([[mainKey, { key: mainKey, scopeKey: mainScope, data: { groups, match: ["p2:result"] } }]]),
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
    assert.equal(eventsScroll.props.maxH, 218)
    assert.equal(eventsScroll.props.gap, 2)
    assert.equal(findByKey(root, "event:p1").props.h, 20)
    const filesScroll = findByKey(root, "files-scroll")
    assert.ok(filesScroll !== undefined)
    assert.equal(filesScroll.props.maxH, 218)
    assert.equal(filesScroll.props.gap, 2)
    assert.equal(findByKey(root, "file-head:src/a.ts").props.h, 20)
    const catBody = findByKey(root, "cat-body:toolResults")
    assert.ok(catBody !== undefined, "the focus category group is expanded")
    assert.equal(countByKey(root, "browser-row:p1:result"), 1, "the focus row has no separate top block")
    assert.ok(findByKey(catBody, "browser-row:p1:result") !== undefined, "the focus row stays inside its category group")
    assert.ok(findByKey(catBody, "browser-row:p2:result") !== undefined, "query matches stay in the group")
    assert.equal(findByKey(catBody, "browser-row:p3:result"), undefined, "non-matching rows are still filtered")
    const focusedRow = findByKey(catBody, "browser-row:p1:result")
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
    const fileHead = findByKey(rerendered, "file-head:src/a.ts")
    assert.ok(fileHead !== undefined)
    const fileLink = findByKey(rerendered, "file-link:src/a.ts")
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
})
