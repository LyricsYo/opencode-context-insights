import assert from "node:assert/strict"
import { describe, test, vi } from "vitest"

vi.mock("../../src/gui/host.ts", () => {
  const node = (type: string, props: any, children?: any) => ({
    type,
    props: props ?? {},
    children: children ?? [],
  })
  const ui: any = new Proxy(
    {
      hex: (value: string) => value,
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

const sleep = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const tick = async () => {
  for (let i = 0; i < 8; i++) await sleep(0)
}

function signal() {
  let version = 0
  return {
    Fire: () => {
      version += 1
    },
    Version: () => version,
  }
}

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

function makeEnv(overrides: { images?: any; workspace?: any; requestAsync?: any; embeds?: any } = {}): any {
  const requestCalls: any[] = []
  const palette = {
    key: "test-palette",
    textBase: "#ffffff",
    borderSoft: "#333333",
    bad: "#ff0000",
    good: "#00ff00",
    accent: "#0000ff",
    alpha: () => "#000000",
  }
  const env: any = {
    state: { revoked: false, hostServerId: "srv_remote" },
    previewChanged: signal(),
    palette: () => palette,
    T: (key: string) => key,
    services: {
      Sessions: { Get: () => ({ serverId: "srv_remote", directory: "D:/repo" }) },
      Servers: { Current: () => "srv_remote" },
      I18n: { Locale: () => ({ id: "en" }), T: (key: string) => key },
      Images: { Release: () => {}, State: () => ({ status: "loaded", width: 10, height: 10 }), ...(overrides.images ?? {}) },
      Workspace: overrides.workspace ?? {},
      Embeds: overrides.embeds,
      Server: {
        RequestAsync: async (...args: any[]) => {
          requestCalls.push(args)
          return overrides.requestAsync ? overrides.requestAsync(...args) : { ok: true, text: "" }
        },
      },
    },
  }
  env.requestCalls = requestCalls
  return env
}

function makeView(): any {
  return {
    Memo: (_key: string, _version: any, build: () => any) => build(),
    Handler: (fn: any) => fn,
    dark: false,
    reducedMotion: false,
  }
}

describe("file preview fallbacks", () => {
  test("loads workspace images through the server when local workspace images are unavailable", async () => {
    const { renderPreviewPanel, disposePreviews } = await import("../../src/gui/preview.ts")
    const { previewInstanceOf } = await import("../../src/gui/panelSupport.ts")
    const loaded: string[] = []
    const env = makeEnv({
      images: {
        LoadWorkspace: () => null,
        Load: (src: string) => {
          loaded.push(src)
          return 9
        },
        State: (image: number) => ({ status: "loaded", width: 320, height: 200, image }),
      },
    })
    const instance = previewInstanceOf("img/shot.png")!
    const tree = renderPreviewPanel(env, makeView(), {
      sessionId: "ses_preview_img",
      directory: "D:/repo",
      instance,
      width: 400,
      height: 300,
      placement: "tab",
    })
    assert.deepEqual(loaded, ["/api/fs/read/img/shot.png?location%5Bdirectory%5D=D%3A%2Frepo"])
    assert.equal(findByKey(tree, "preview-image")?.props.image, 9)
    disposePreviews(env)
  })

  test("keeps local workspace image loading on desktop", async () => {
    const { renderPreviewPanel, disposePreviews } = await import("../../src/gui/preview.ts")
    const { previewInstanceOf } = await import("../../src/gui/panelSupport.ts")
    const loaded: string[] = []
    const env = makeEnv({
      images: {
        LoadWorkspace: (path: string) => {
          loaded.push(path)
          return 4
        },
        Load: (src: string) => {
          loaded.push(src)
          return 9
        },
      },
    })
    const tree = renderPreviewPanel(env, makeView(), {
      sessionId: "ses_preview_local_img",
      directory: "D:/repo",
      instance: previewInstanceOf("assets/logo.png")!,
      width: 400,
      height: 300,
      placement: "tab",
    })
    assert.deepEqual(loaded, ["assets/logo.png"])
    assert.equal(findByKey(tree, "preview-image")?.props.image, 4)
    disposePreviews(env)
  })

  test("reads markdown through the server when Workspace.ReadFileAsync is unavailable on web/remote", async () => {
    const { renderPreviewPanel, disposePreviews } = await import("../../src/gui/preview.ts")
    const { previewInstanceOf } = await import("../../src/gui/panelSupport.ts")
    const env = makeEnv({
      workspace: {
        ReadFileAsync: async () => ({ text: null, error: "Workspace.ReadFileAsync is not available on wasm32" }),
      },
      requestAsync: () => ({ ok: true, text: "# Remote readme" }),
    })
    const props = {
      sessionId: "ses_preview_md",
      directory: "D:/repo",
      instance: previewInstanceOf("docs/guide.md")!,
      width: 400,
      height: 300,
      placement: "tab",
    }
    renderPreviewPanel(env, makeView(), props)
    await tick()
    assert.deepEqual(env.requestCalls, [
      [
        "GET",
        "/api/fs/read/docs/guide.md?location%5Bdirectory%5D=D%3A%2Frepo",
        undefined,
        { server: "srv_remote", timeout: 60 },
      ],
    ])
    const tree = renderPreviewPanel(env, makeView(), props)
    assert.equal(findByType(tree, "markdown")?.props.source, "# Remote readme")
    disposePreviews(env)
  })

  test("stays local for markdown when Workspace.ReadFileAsync succeeds", async () => {
    const { renderPreviewPanel, disposePreviews } = await import("../../src/gui/preview.ts")
    const { previewInstanceOf } = await import("../../src/gui/panelSupport.ts")
    const env = makeEnv({
      workspace: { ReadFileAsync: async () => ({ text: "# Local readme", error: null }) },
    })
    const props = {
      sessionId: "ses_preview_md_local",
      directory: "D:/repo",
      instance: previewInstanceOf("docs/local.md")!,
      width: 400,
      height: 300,
      placement: "tab",
    }
    renderPreviewPanel(env, makeView(), props)
    await tick()
    assert.deepEqual(env.requestCalls, [])
    const tree = renderPreviewPanel(env, makeView(), props)
    assert.equal(findByType(tree, "markdown")?.props.source, "# Local readme")
    disposePreviews(env)
  })

  test("rebuilds live HTML embeds on every render so clicks do not hide the embed surface", async () => {
    const { renderPreviewPanel, disposePreviews } = await import("../../src/gui/preview.ts")
    const { previewInstanceOf } = await import("../../src/gui/panelSupport.ts")
    const env = makeEnv({
      workspace: { ReadFileAsync: async () => ({ text: "<!doctype html><p>hi</p>", error: null }) },
      embeds: {
        CreateAsync: async () => "emb1",
        State: () => ({ status: "ready", url: "", title: "t", loading: false, canGoBack: false, canGoForward: false }),
        Close: () => {},
      },
    })
    const props = {
      sessionId: "ses_preview_html",
      directory: "D:/repo",
      instance: previewInstanceOf("docs/view.html")!,
      width: 400,
      height: 300,
      placement: "tab",
    }
    const { ui } = await import("../../src/gui/host.ts")
    const node = (type: string, props: any, children?: any) => ({ type, props: props ?? {}, children: children ?? [] })
    let embedCalls = 0
    ;(ui as any).embed = (props: any) => {
      embedCalls += 1
      return node("embed", props, [])
    }
    try {
      const cache = new Map<string, { version: any; tree: any }>()
      const view: any = {
        dark: false,
        reducedMotion: false,
        Handler: (fn: any) => fn,
        Memo: (key: string, version: any, build: () => any) => {
          const hit = cache.get(key)
          if (hit !== undefined && hit.version === version) return hit.tree
          const tree = build()
          cache.set(key, { version, tree })
          return tree
        },
      }
      renderPreviewPanel(env, view, props)
      await tick()
      const embedded = renderPreviewPanel(env, view, props)
      assert.equal(findByType(embedded, "embed")?.props.embed, "emb1")
      assert.equal(embedCalls, 1)
      renderPreviewPanel(env, view, props)
      assert.equal(embedCalls, 2, "live embed subtree must rebuild instead of hitting the memo")
      disposePreviews(env)
    } finally {
      delete (ui as any).embed
    }
  })

  test("uses OpenCode's native Files HTML preview when embeds are unavailable on web/remote", async () => {
    const { previewFileWith, renderPreviewPanel, disposePreviews } = await import("../../src/gui/preview.ts")
    const { previewInstanceOf } = await import("../../src/gui/panelSupport.ts")
    const opened: any[] = []
    const documents: string[] = []
    let reads = 0
    const doc = { Version: () => "1", Missing: () => false, Binary: () => false, Close: () => {} }
    const env = makeEnv({
      embeds: { Available: () => false, CreateAsync: async () => "emb1" },
      workspace: {
        Relative: () => "docs/view.html",
        ReadFileAsync: async () => {
          reads += 1
          return { text: "<h1>Hello</h1>", error: null }
        },
        OpenDocument: (path: string) => {
          documents.push(path)
          return doc
        },
        OpenFile: (...args: any[]) => {
          opened.push(args)
        },
      },
    })
    env.services.Layout = { Narrow: () => false, PanelState: () => "visible", OpenPanel: () => {} }
    const props = {
      sessionId: "ses_preview_html_web",
      directory: "D:/repo",
      instance: previewInstanceOf("docs/view.html")!,
      width: 400,
      height: 300,
      placement: "tab",
    }
    assert.equal(previewFileWith(env, "docs/view.html", props.sessionId, props.directory), true)
    assert.deepEqual(opened, [], "web HTML preview stays in the plugin preview layer")
    const tree = renderPreviewPanel(env, makeView(), props)
    assert.equal(findByType(tree, "embed"), undefined)
    assert.equal(findByType(tree, "markdown"), undefined)
    assert.equal(findByType(tree, "codeView")?.props.doc, doc)
    assert.deepEqual(documents, ["docs/view.html"])
    assert.equal(reads, 0)
    disposePreviews(env)
  })
})
