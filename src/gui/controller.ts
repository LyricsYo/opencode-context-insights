import { callRpc, type ApiScope } from "./api.ts"
import { HOST_CONTRACT, REQUIRED_HOST_METHODS, type HostInfo } from "../shared/host.ts"
import { renderPanelTree } from "./render.ts"
import { SessionStore, type EditorName, type StoreHost } from "./store.ts"
import { SvgCache, resolvePalette } from "./ui.ts"
import type { Editor, ImagesService, I18nService, LayoutService, LinksService, PanelProps, PluginHalfModule, ServerService, ServersService, SessionService, SystemService, TabsService, ThemeService, ToastService, UiModule, View, WindowContext } from "./rune.ts"

const RPC_ID = "opencode-context-insights"
const EDITORS: readonly EditorName[] = ["browserQuery", "browserRowQuery", "fileQuery", "commandQuery"]

export class Controller implements StoreHost {
  readonly ctx: WindowContext
  readonly ui: UiModule
  readonly rpcId = RPC_ID
  readonly server: ServerService
  readonly i18n: I18nService
  readonly theme: ThemeService
  readonly layout: LayoutService
  readonly links: LinksService
  readonly system: SystemService
  readonly toastService: ToastService
  readonly tabs: TabsService
  readonly sessions: SessionService
  readonly servers: ServersService
  readonly images: ImagesService
  readonly changed: { Version(): number; Fire(): void }
  readonly editors: Record<EditorName, Editor>
  readonly stores = new Map<string, SessionStore>()
  readonly svgCache: SvgCache
  readonly connections: Array<{ Disconnect(): void }> = []
  hostInfo?: HostInfo
  hostProbeFailed = false
  private hostStarted = false
  private activeStore?: string
  private disposed = false
  private linkCache = new Map<string, boolean>()

  constructor(ctx: WindowContext, ui: UiModule) {
    this.ctx = ctx
    this.ui = ui
    this.server = ctx.GetService("Server")
    this.i18n = ctx.GetService("I18n")
    this.theme = ctx.GetService("Theme")
    this.layout = ctx.GetService("Layout")
    this.links = ctx.GetService("Links")
    this.system = ctx.GetService("System")
    this.toastService = ctx.GetService("Toast")
    this.tabs = ctx.GetService("Tabs")
    this.sessions = ctx.GetService("Sessions")
    this.servers = ctx.GetService("Servers")
    this.images = ctx.GetService("Images")
    this.changed = ctx.CreateSignal()
    this.svgCache = new SvgCache(this.images, this.theme)
    this.editors = {
      browserQuery: this.makeEditor("browserQuery"),
      browserRowQuery: this.makeEditor("browserRowQuery"),
      fileQuery: this.makeEditor("fileQuery"),
      commandQuery: this.makeEditor("commandQuery"),
    }
    this.connections.push(this.theme.Changed.Connect(() => this.resetTheme()))
    this.connections.push(this.i18n.Changed.Connect(() => this.fire()))
    const sessionEvents = this.server.OnEvent("session.")
    this.connections.push(
      sessionEvents.Connect((event) => {
        for (const store of this.stores.values()) store.onSessionEvent(event)
      }),
    )
    this.connections.push(
      ctx.Disposing.Connect(() => {
        if (this.disposed) return
        this.disposed = true
        for (const store of this.stores.values()) store.dispose()
        this.stores.clear()
        this.svgCache.clear()
        for (const connection of this.connections) {
          try {
            connection.Disconnect()
          } catch {
            // The host disconnects them as the half goes away.
          }
        }
        this.connections.length = 0
      }),
    )
  }

  private makeEditor(name: EditorName): Editor {
    const editor = this.ctx.CreateEditor("")
    editor.Changed.Connect((text) => {
      const store = this.activeStore === undefined ? undefined : this.stores.get(this.activeStore)
      if (store === undefined) return
      store.applyEditorValue(name, String(text ?? ""))
    })
    return editor
  }

  private resetTheme(): void {
    this.svgCache.clear()
    this.fire()
  }

  t(key: string, args?: Record<string, any>): string {
    return this.i18n.T(key, args)
  }

  fire(): void {
    if (this.disposed) return
    this.changed.Fire()
  }

  editor(name: EditorName): Editor {
    return this.editors[name]
  }

  activeStoreId(): string | undefined {
    return this.activeStore
  }

  syncEditor(name: EditorName, value: string): void {
    const editor = this.editors[name]
    if (editor.Text() !== value) editor.SetText(value)
  }

  private serverKeyFor(sessionId: string): string | undefined {
    try {
      const session = this.sessions.Get(sessionId)
      if (session && typeof session.serverId === "string" && session.serverId !== "") return session.serverId
    } catch {
      // Fall back to the window's current server.
    }
    try {
      const current = this.servers.Current()
      if (typeof current === "string" && current !== "") return current
    } catch {
      // No server key available.
    }
    return undefined
  }

  private scope(directory: string, sessionId: string): ApiScope {
    return { server: this.server, serverKey: this.serverKeyFor(sessionId), directory }
  }

  private ensureHost(directory: string, sessionId: string): void {
    if (this.hostStarted) return
    this.hostStarted = true
    const scope = this.scope(directory, sessionId)
    task.spawn(async () => {
      try {
        const info = (await callRpc(scope, RPC_ID, "hello", {})) as HostInfo
        this.hostInfo = info
      } catch {
        this.hostProbeFailed = true
      }
      this.fire()
    })
  }

  rpc(method: string, input: Record<string, any>): Promise<any> {
    const directory = String(input?.directory ?? "")
    const sessionId = String(input?.sessionID ?? "")
    return callRpc(this.scope(directory, sessionId), RPC_ID, method, input)
  }

  storeFor(sessionId: string, directory: string): SessionStore {
    const existing = this.stores.get(sessionId)
    if (existing !== undefined) {
      this.stores.delete(sessionId)
      this.stores.set(sessionId, existing)
      return existing
    }
    const store = new SessionStore(this, sessionId, directory, this.serverKeyFor(sessionId))
    this.stores.set(sessionId, store)
    if (this.stores.size > 16) {
      const oldest = this.stores.keys().next().value as string | undefined
      if (oldest !== undefined && oldest !== sessionId && oldest !== this.activeStore) {
        this.stores.get(oldest)?.dispose()
        this.stores.delete(oldest)
      }
    }
    return store
  }

  renderPanel(view: View, props: PanelProps): any {
    const store = this.storeFor(props.sessionId, props.directory)
    if (props.active) {
      this.activeStore = props.sessionId
      for (const name of EDITORS) this.syncEditor(name, store.query(name))
    } else if (this.activeStore === undefined) {
      this.activeStore = props.sessionId
    }
    this.ensureHost(props.directory, props.sessionId)
    store.syncBeforeRender()
    return renderPanelTree({
      ui: this.ui,
      view,
      controller: this,
      store,
      props,
    })
  }

  onClose(props: PanelProps): void {
    if (this.activeStore === props.sessionId) this.activeStore = undefined
  }

  hostStale(): boolean {
    if (this.hostProbeFailed) return true
    const info = this.hostInfo
    if (info === undefined) return false
    const methods = info.methods
    if (!Array.isArray(methods)) return true
    return info.contract !== HOST_CONTRACT || REQUIRED_HOST_METHODS.some((name) => !methods.includes(name))
  }

  palette() {
    return resolvePalette(this.theme)
  }

  linkExists(href: string, sessionId: string): boolean {
    const key = `${sessionId}|${href}`
    const cached = this.linkCache.get(key)
    if (cached !== undefined) return cached
    let exists = false
    try {
      exists = Boolean(this.links.Exists({ href, exact: true, sessionId }))
    } catch {
      exists = false
    }
    this.linkCache.set(key, exists)
    return exists
  }

  clearLinkChecks(): void {
    this.linkCache.clear()
  }

  openLink(href: string, sessionId: string): boolean {
    try {
      return Boolean(this.links.Open({ href, exact: true, sessionId }))
    } catch {
      return false
    }
  }

  openExternal(uri: string): void {
    try {
      this.system.OpenExternal(uri)
    } catch {
      // The system opener may reject the URI.
    }
  }

  async copyText(text: string): Promise<void> {
    try {
      await this.system.CopyText(text)
    } catch {
      throw new Error("copy failed")
    }
  }

  copySession(sessionId: string): void {
    try {
      this.system.CopyText(sessionId)
      this.toastService.Show({ title: this.t("panel.copied"), variant: "success" })
    } catch {
      this.toastService.Show({ title: this.t("panel.copyFailed"), variant: "error" })
    }
  }

  toast(spec: Record<string, unknown>): void {
    this.toastService.Show(spec)
  }

  openTab(server: string | undefined, sessionId: string): void {
    try {
      this.tabs.Open({ server, sessionId, focus: true } as any)
    } catch {
      // The session may have closed.
    }
  }

  switchView(sessionId: string, view: SessionStore["view"]): void {
    this.stores.get(sessionId)?.setView(view)
  }
}

export function createWindowPlugin(plugin: PluginHalfModule, ui: UiModule): unknown {
  return plugin.defineWindow((ctx) => {
    const i18n = ctx.GetService("I18n") as I18nService
    const toast = ctx.GetService("Toast") as ToastService
    const layout = ctx.GetService("Layout") as LayoutService
    const sessions = ctx.GetService("Sessions") as SessionService
    const controller = new Controller(ctx, ui)
    const title = () => i18n.T("panel.title")
    ctx.AddPanel({
      id: "context",
      title: title(),
      description: i18n.T("menu.description"),
      icon: "status",
      order: 45,
      width: 400,
      fallback: true,
      mobile: {
        title: title(),
        order: 45,
        kind: "menu",
        icon: "status",
      },
      render: (view: View, props: PanelProps) => controller.renderPanel(view, props),
      onClose: (props: PanelProps) => controller.onClose(props),
    })
    ctx.AddCommand({
      id: "context",
      title: i18n.T("command.title"),
      group: i18n.T("command.group"),
      keywords: "context tokens window composition cache tools compaction",
      section: "session",
      slash: { name: "context" },
      run: () => {
        const session = sessions.Routed()
        if (!session) {
          toast.Show({ title: i18n.T("command.title"), description: i18n.T("command.noSession") })
          return
        }
        layout.TogglePanel("context")
      },
    })
  })
}
