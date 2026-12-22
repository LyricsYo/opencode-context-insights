import assert from "node:assert/strict"
import { describe, test, vi } from "vitest"

vi.mock("../../src/gui/host.ts", () => {
  const node = (type: string, props: any, children?: any) => ({
    type,
    props: props ?? {},
    children: children ?? [],
  })
  const ui: any = new Proxy(
    { hex: (value: string) => value },
    {
      get(target: any, prop: string | symbol) {
        if (prop in target) return target[prop]
        return (props: any, children?: any) => node(String(prop), props ?? {}, children ?? [])
      },
    },
  )
  return { ui, plugin: {} }
})

function signal<T extends any[] = []>() {
  const listeners: Array<(...args: T) => void> = []
  let version = 0
  return {
    Connect: (listener: (...args: T) => void) => {
      listeners.push(listener)
      return { Disconnect: () => {} }
    },
    Fire: (...args: T) => {
      version += 1
      for (const listener of listeners) listener(...args)
    },
    Version: () => version,
  }
}

function makeEditor() {
  let text = ""
  let version = 0
  let focused = false
  const changed = signal<[string]>()
  return {
    Text: () => text,
    SetText: (value: string) => {
      text = value
      version += 1
    },
    Version: () => version,
    Focused: () => focused,
    Focus: () => {
      focused = true
      version += 1
    },
    Blur: () => {
      focused = false
      version += 1
    },
    Changed: changed,
    // Host default `ui.field` applies typing to the editor first; `Changed` arrives after.
    type: (value: string) => {
      text = value
      version += 1
    },
  }
}

describe("panel editors", () => {
  test("typing survives a redraw before Changed and session switches resync editors", async () => {
    const { createEnv } = await import("../../src/gui/env.ts")
    const { renderPanel } = await import("../../src/gui/panel.ts")
    const { memoryOf } = await import("../../src/gui/state.ts")

    const editors = [makeEditor(), makeEditor(), makeEditor(), makeEditor()]
    let nextEditor = 0
    const services: Record<string, any> = {
      I18n: { T: (key: string) => key, Locale: () => ({ id: "en" }), Changed: signal() },
      Theme: { Changed: signal(), Current: () => ({ id: "default" }), IsDark: () => true, Resolve: () => "#888888" },
      Server: { OnEvent: () => ({ Connect: () => {} }), Connected: signal() },
      Sessions: { Get: () => undefined, Changed: signal() },
    }
    const ctx: any = {
      GetService: (name: string) => services[name],
      CreateSignal: () => signal(),
      CreateEditor: () => editors[nextEditor++],
      Disposing: signal(),
    }
    const env = createEnv(ctx)
    env.ensure = () => {}
    env.ensureOverview = () => {}
    env.ensureFleetFor = () => {}
    env.requestHeaderFor = () => {}

    const versions: string[] = []
    const view = {
      Memo: (key: string, version: any, build: () => any) => {
        if (key === "panel-context") {
          versions.push(String(version))
          return build()
        }
        return null
      },
      Handler: (fn: any) => fn,
      dark: true,
      reducedMotion: false,
    }

    const memA = memoryOf("ses_a")
    memA.ui.view = "overview"
    memA.ui.browserRowQuery = "old"
    renderPanel(env, view, { sessionId: "ses_a" })
    const row = env.editors.rowQuery
    assert.equal(row.Text(), "old", "first render syncs the saved session query into the editor")

    // A redraw driven by the editor's own version must not reset the half-typed text to ui state.
    row.type("needle")
    assert.equal(env.changed.Version(), 0, "typing alone has not fired Changed yet")
    renderPanel(env, view, { sessionId: "ses_a" })
    assert.equal(row.Text(), "needle")
    assert.equal(memA.ui.browserRowQuery, "old")
    assert.notEqual(versions[1], versions[0], "editor versions are part of the panel memo version")

    // Changed then lands and updates the session query.
    row.Changed.Fire("needle")
    assert.equal(memA.ui.browserRowQuery, "needle")

    // Switching sessions still restores that session's saved query, then switching back restores A's.
    const memB = memoryOf("ses_b")
    memB.ui.browserRowQuery = "other"
    renderPanel(env, view, { sessionId: "ses_b" })
    assert.equal(row.Text(), "other")
    assert.equal(env.activeUi, memB.ui)
    renderPanel(env, view, { sessionId: "ses_a" })
    assert.equal(row.Text(), "needle")
    assert.equal(env.activeUi, memA.ui)

    // Programmatic updates sync editor and UI through setQuery.
    env.setQuery("browserRowQuery", "cleared")
    assert.equal(row.Text(), "cleared")
    assert.equal(memA.ui.browserRowQuery, "cleared")
  })

  test("formats clock and stamp with the client System.UtcOffset", async () => {
    const { createEnv } = await import("../../src/gui/env.ts")
    const { clock, setUtcOffset, stamp } = await import("../../src/shared/format.ts")
    const ctx: any = {
      GetService: (name: string) => (name === "System" ? { UtcOffset: () => 20_700 } : undefined),
      CreateSignal: () => signal(),
      CreateEditor: () => makeEditor(),
      Disposing: signal(),
    }
    try {
      createEnv(ctx)
      const at = Date.UTC(2026, 10, 16, 8, 41, 7)
      assert.equal(clock(at), "11-16 14:26")
      assert.equal(stamp(at), "2026-11-16 14:26:07")
    } finally {
      setUtcOffset()
    }
  })
})
