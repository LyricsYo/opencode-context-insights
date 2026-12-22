import { buildPalette, type Palette } from "./palette.ts"
import { panelMemoryOf } from "./panelSupport.ts"
import { setUtcOffset } from "../shared/format.ts"
import {
  ensureChildren,
  ensureBrowserWarm,
  ensureFleet,
  ensureSession,
  handleServerEvent,
  hostStaleOf,
  probeHost,
  refreshSession,
  requestHeader,
  scheduleFleetReload,
  spawnTask,
  loadPrices,
  ensureHeaders,
  ensureInfo,
  ensureSnapshot,
  ensureConfig,
} from "./data.ts"
import { disposePreviews, previewFileWith } from "./preview.ts"
import type { AppState, Dataset, Runtime, RuntimeServices } from "./state.ts"
import { bumpRevs, createState } from "./state.ts"
import type { PanelMemory, PanelView } from "./panelSupport.ts"

export { fileHref, toFileUrl } from "./panelSupport.ts"
export { previewFileWith }

export interface Env extends Runtime {
  ctx: any
  palette(): Palette
  hostStale(): boolean
  commitUi(): void
  setUiField<K extends keyof PanelMemory["ui"]>(ui: PanelMemory["ui"], key: K, value: PanelMemory["ui"][K]): void
  setQuery(key: "browserQuery" | "browserRowQuery" | "fileQuery" | "commandQuery", value: string): void
  syncEditors(ui: PanelMemory["ui"]): void
  setView(sessionId: string, view: PanelView): void
  requestHeaderFor(ds: Dataset, at: number | undefined): void
  ensureOverview(sessionId: string, serverId: string, directory: string): void
  ensureFleetFor(sessionId: string, serverId: string, directory: string): void
  activeView(sessionId: string): PanelView
  paletteCache: { key?: string; value?: Palette }
  openExternal(url: string): void
  copyText(text: string): boolean
  toastInfo(title: string, description?: string): void
  toastSuccess(title: string, description?: string): void
  toastError(title: string, description?: string): void
}

export function createEnv(ctx: any): Env {
  const state: AppState = createRuntimeState()
  const changed = ctx.CreateSignal()
  const previewChanged = ctx.CreateSignal()
  const optionalService = (name: string): any => {
    try {
      return ctx.GetService(name)
    } catch {
      return undefined
    }
  }
  const services: RuntimeServices = {
    Sessions: ctx.GetService("Sessions"),
    Models: ctx.GetService("Models"),
    Server: ctx.GetService("Server"),
    Servers: optionalService("Servers"),
    Layout: ctx.GetService("Layout"),
    Tabs: ctx.GetService("Tabs"),
    Toast: ctx.GetService("Toast"),
    I18n: ctx.GetService("I18n"),
    Theme: ctx.GetService("Theme"),
    Images: ctx.GetService("Images"),
    Workspace: ctx.GetService("Workspace"),
    Links: ctx.GetService("Links"),
    System: ctx.GetService("System"),
    Contracts: optionalService("Contracts"),
    Embeds: optionalService("Embeds"),
  }
  // The Rune VM's Date uses UTC on the web; format displayed clock times with the host's client offset.
  setUtcOffset((at) => {
    try {
      const offset = services.System?.UtcOffset?.(at)
      if (typeof offset === "number" && Number.isFinite(offset)) return offset
    } catch {
      // fall back to the runtime's local zone
    }
    return -new Date(at).getTimezoneOffset() * 60
  })
  // The Editors are created once in a fixed order so hot reload keeps their fields.
  const editors = {
    browserQuery: ctx.CreateEditor(""),
    rowQuery: ctx.CreateEditor(""),
    fileQuery: ctx.CreateEditor(""),
    commandQuery: ctx.CreateEditor(""),
  }
  const env = {
    state,
    services,
    changed,
    previewChanged,
  } as Env
  env.ctx = ctx
  env.editors = editors
  env.paletteCache = {}
  env.fire = () => {
    changed.Fire()
  }
  env.bump = (key) => {
    bumpRevs(state, key)
    changed.Fire()
  }
  env.commitUi = () => {
    bumpRevs(state, "ui")
    changed.Fire()
  }
  env.memory = (sessionId) => panelMemoryOf(sessionId)
  env.T = (key, args) => services.I18n.T(key, args)
  env.ensure = (sessionId, serverId = "local", directory = "") => {
    ensureSession(env, sessionId, serverId, directory)
  }
  env.ensureFleet = (sessionId, serverId = "local", directory = "") => {
    state.fleetDirectory = directory
    ensureFleet(env, sessionId, serverId, directory)
  }
  env.refresh = (sessionId, serverId = "local", directory = "") => {
    refreshSession(env, sessionId, serverId, directory)
  }
  env.requestHeaderFor = (ds, at) => {
    requestHeader(env, ds, at)
  }
  env.ensureOverview = (sessionId, serverId, directory) => {
    ensureChildren(env, sessionId, serverId, directory)
  }
  env.ensureFleetFor = (sessionId, serverId, directory) => {
    state.fleetDirectory = directory
    ensureFleet(env, sessionId, serverId, directory)
  }
  env.openFleetChild = (sessionId) => {
    try {
      const hostSession = services.Sessions.Get(sessionId)
      const serverId = hostSession?.serverId ?? services.Servers?.Current?.() ?? state.hostServerId ?? "local"
      services.Tabs.Open({ server: serverId, sessionId, focus: true })
    } catch {
      // opening a tab is a host action; ignore failures
    }
  }
  env.previewFile = (path, sessionId, directory) => previewFileWith(env, path, sessionId, directory)
  env.palette = () => {
    const theme = services.Theme.Current()
    const key = `${theme?.id ?? "default"}|${services.Theme.IsDark() ? 1 : 0}`
    if (env.paletteCache.key !== key || env.paletteCache.value === undefined) {
      env.paletteCache = {
        key,
        value: buildPalette(key, services.Theme.IsDark(), (token) => services.Theme.Resolve(token)),
      }
    }
    return env.paletteCache.value!
  }
  env.hostStale = () => hostStaleOf(state)
  env.activeView = (sessionId) => panelMemoryOf(sessionId).ui.view
  env.setView = (sessionId, view) => {
    const memory = panelMemoryOf(sessionId)
    if (memory.view === view && memory.ui.view === view) return
    memory.view = view
    memory.ui.view = view
    memory.ui.trendHover = undefined
    memory.ui.trendPreview = undefined
    memory.ui.timingHover = undefined
    memory.ui.fleetHover = undefined
    const ds = state.datasets.get(sessionId)
    if (ds !== undefined) {
      delete ds.cache.detailsJump
      delete ds.cache.detailsJumpBelow
      if (view === "browser") ensureBrowserWarm(env, ds)
    }
    bumpRevs(state, "ui")
    bumpRevs(state, "fleet")
    changed.Fire()
  }
  env.setUiField = (ui, key, value) => {
    ;(ui as any)[key] = value
    bumpRevs(state, "ui")
    changed.Fire()
  }
  env.setQuery = (key, value) => {
    const ui = env.activeUi
    const editorKey = key === "browserRowQuery" ? "rowQuery" : key
    const editor = (editors as any)[editorKey]
    if (editor !== undefined && editor.Text() !== value) editor.SetText(value)
    if (ui !== undefined && ui[key] !== value) {
      ;(ui as any)[key] = value
      bumpRevs(state, "ui")
      changed.Fire()
    }
  }
  env.syncEditors = (ui) => {
    const pairs: Array<[any, string]> = [
      [editors.browserQuery, ui.browserQuery],
      [editors.rowQuery, ui.browserRowQuery],
      [editors.fileQuery, ui.fileQuery],
      [editors.commandQuery, ui.commandQuery],
    ]
    for (const [editor, text] of pairs) {
      try {
        if (editor.Text() !== text) editor.SetText(text)
      } catch {
        // ignore editor sync failures
      }
    }
  }
  env.openExternal = (url) => {
    try {
      services.System.OpenExternal(url)
    } catch {
      // ignore
    }
  }
  env.copyText = (text) => {
    try {
      services.System.CopyText(text)
      return true
    } catch {
      return false
    }
  }
  env.toastInfo = (title, description) => services.Toast.Info(title, description)
  env.toastSuccess = (title, description) => services.Toast.Success(title, description)
  env.toastError = (title, description) => services.Toast.Error(title, description)

  const bindEditor = (editor: any, key: "browserQuery" | "browserRowQuery" | "fileQuery" | "commandQuery") => {
    editor.Changed.Connect((text: string) => {
      const ui = env.activeUi
      if (ui === undefined || ui[key] === text) return
      ;(ui as any)[key] = text
      bumpRevs(state, "ui")
      changed.Fire()
    })
  }
  bindEditor(editors.browserQuery, "browserQuery")
  bindEditor(editors.rowQuery, "browserRowQuery")
  bindEditor(editors.fileQuery, "fileQuery")
  bindEditor(editors.commandQuery, "commandQuery")

  // Live server events for every connected server; only known datasets are refreshed.
  try {
    services.Server.OnEvent("session.", { server: "*" }).Connect((event: any) => {
      handleServerEvent(env, event, env.activeSessionId)
    })
    services.Server.Connected.Connect((up: boolean) => {
      if (!up || state.revoked) return
      for (const ds of state.datasets.values()) {
        if (ds.loaded || ds.loadingHistory) {
          ensureHeaders(env, ds)
          ensureSnapshot(env, ds)
          if (ds.id === env.activeSessionId) ensureInfo(env, ds)
        }
      }
      changed.Fire()
    })
  } catch {
    // event subscription is best-effort; the Refresh button still reloads
  }
  try {
    services.Sessions?.Changed?.Connect?.(() => {
      if (!state.revoked) changed.Fire()
    })
    services.Theme?.Changed?.Connect?.(() => {
      if (!state.revoked) changed.Fire()
    })
    services.I18n?.Changed?.Connect?.(() => {
      if (!state.revoked) changed.Fire()
    })
  } catch {
    // optional reactive hooks
  }
  ctx.Disposing?.Connect?.(() => {
    state.revoked = true
    disposePreviews(env)
    if (state.fleetNowTimer !== undefined) clearInterval(state.fleetNowTimer)
    for (const ds of state.datasets.values()) {
      for (const key of Object.keys(ds.timers)) {
        const handle = ds.timers[key]
        if (handle !== undefined) clearTimeout(handle)
      }
    }
  })
  return env
}

function createRuntimeState(): AppState {
  return createState()
}

export { ensureConfig, ensureFleet, ensureHeaders, ensureInfo, ensureSession, ensureSnapshot, loadPrices, probeHost, scheduleFleetReload, spawnTask }
export type { AppState, Dataset }
