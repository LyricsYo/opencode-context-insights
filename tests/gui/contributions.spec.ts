import assert from "node:assert/strict"
import { describe, test, vi } from "vitest"

vi.mock("../../src/gui/host.ts", () => {
  const ui = new Proxy(
    { hex: (value: string) => value },
    {
      get(target: any, prop: string | symbol) {
        if (prop in target) return target[prop]
        return (props: any, children?: any) => ({ type: String(prop), props: props ?? {}, children: children ?? [] })
      },
    },
  )
  return { ui, plugin: { defineWindow: (setup: any) => setup } }
})

function signal() {
  const listeners: Array<() => void> = []
  return {
    Fire: () => {
      for (const listener of listeners) listener()
    },
    Connect: (listener: () => void) => listeners.push(listener),
    Version: () => 1,
  }
}

function editor() {
  let text = ""
  return {
    Text: () => text,
    SetText: (value: string) => {
      text = value
    },
    Changed: signal(),
  }
}

describe("plugin contributions", () => {
  test("context registers one launcher menu item without the auto-launcher duplicate", async () => {
    const { default: setup } = await import("../../src/gui/index.ts")
    const panels: any[] = []
    const commands: any[] = []
    const menuItems: any[] = []
    const openCalls: any[] = []
    const closeCalls: any[] = []
    let panelState = "closed"
    const dispose = signal()
    const i18nChanged = signal()
    const services: Record<string, any> = {
      I18n: {
        T: (key: string) => key,
        Locale: () => ({ id: "en" }),
        Changed: i18nChanged,
      },
      Layout: {
        PanelState: () => panelState,
        OpenPanel: (id: string, options: any) => openCalls.push({ id, options }),
        ClosePanel: (id: string, options: any) => closeCalls.push({ id, options }),
      },
      Sessions: { Get: () => undefined, Routed: () => ({ id: "ses_1" }), Changed: signal() },
      Theme: { Changed: signal(), Current: () => ({ id: "default" }), IsDark: () => true, Resolve: () => "#ffffff" },
      Server: { OnEvent: () => ({ Connect: () => {} }), Connected: signal() },
    }
    const ctx: any = {
      GetService: (name: string) => services[name],
      CreateSignal: () => signal(),
      CreateEditor: () => editor(),
      Disposing: dispose,
      AddPanel: (spec: any) => {
        panels.push(spec)
        return {
          Withdraw: () => {
            const index = panels.indexOf(spec)
            if (index >= 0) panels.splice(index, 1)
          },
        }
      },
      AddCommand: (spec: any) => {
        commands.push(spec)
        return {
          Withdraw: () => {
            const index = commands.indexOf(spec)
            if (index >= 0) commands.splice(index, 1)
          },
        }
      },
      AddMenuItem: (spec: any) => {
        menuItems.push(spec)
        return {
          Withdraw: () => {
            const index = menuItems.indexOf(spec)
            if (index >= 0) menuItems.splice(index, 1)
          },
        }
      },
    }

    setup(ctx)

    assert.equal(panels.length, 2)
    const context = panels.find((panel) => panel.id === "context")
    assert.ok(context !== undefined)
    assert.equal(context.launcher, false, "auto launcher must be off so the explicit menu item is the only entry")
    assert.equal(panels.find((panel) => panel.id === "preview")?.launcher, false)
    assert.equal(menuItems.length, 1)
    assert.equal(menuItems[0].menu, "session.panel")
    assert.equal(menuItems[0].id, "context")
    assert.equal(commands.length, 1)

    // Menu item toggles the panel; opened() follows the panel state.
    assert.equal(menuItems[0].opened("ses_1"), false)
    menuItems[0].run("ses_1")
    assert.equal(openCalls.length, 1)
    assert.equal(openCalls[0].id, "context")
    panelState = "visible"
    assert.equal(menuItems[0].opened("ses_1"), true)
    menuItems[0].run("ses_1")
    assert.equal(closeCalls.length, 1)
    assert.equal(closeCalls[0].id, "context")

    // Locale changes re-register without duplicating items.
    i18nChanged.Fire()
    assert.equal(menuItems.length, 1)
    assert.equal(panels.filter((panel) => panel.id === "context").length, 1)
  })

  test("the panel entry and title use the distinct insights name", async () => {
    const { makeTranslate } = await import("./translate.ts")
    assert.equal(makeTranslate("zh")("panel.title"), "上下文洞察")
    assert.equal(makeTranslate("en")("panel.title"), "Context Insights")
  })
})
