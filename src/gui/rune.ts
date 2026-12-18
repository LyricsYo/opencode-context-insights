/**
 * Structural typings for the OpenCode Desktop 2.6 Rune plugin API (Psychoscript).
 * The host supplies `@opencode/plugin` and `@opencode/ui`; keeping the surface local lets the
 * native GUI code stay testable without the Desktop runtime.
 */

export type UiNode = any

export interface UiEvent {
  kind?: string
  key?: string
  entered?: boolean
  text?: string
  checked?: boolean
  path?: string
  value?: string
  first?: number
  last?: number
  shift?: boolean
  alt?: boolean
  mod?: boolean
  x?: number
  y?: number
  nx?: number
  ny?: number
  width?: number
  height?: number
  button?: string
  buttons?: number
  inside?: boolean
  ctrl?: boolean
  meta?: boolean
  dx?: number
  dy?: number
  precise?: boolean
  keyName?: string
  data?: string
  group?: string
  placement?: string
  size?: number
  cancelled?: boolean
  href?: string
  phase?: string
  maxX?: number
  maxY?: number
  fx?: number
  fy?: number
  [key: string]: unknown
}

export type UiHandler = (event: UiEvent) => void

export interface UiModule {
  [name: string]: (...args: any[]) => any
}

export interface View {
  readonly dark?: boolean
  Memo(key: string, version: unknown, build: () => UiNode): UiNode
  Handler?(callback: UiHandler): UiHandler
}

export interface Connection {
  Disconnect(): void
  readonly Connected?: boolean
}

export interface Signal<T extends unknown[] = []> {
  Connect(callback: (...args: T) => void): Connection
  Once?(callback: (...args: T) => void): Connection
  Wait?(): Promise<T[0]>
}

export interface ScriptSignal<T extends unknown[] = []> {
  Version(): number
  Fire(...args: T): void
  Connect(callback: (...args: T) => void): Connection
}

export interface Editor {
  Text(): string
  SetText(text: string): void
  Version(): number
  Focus(): void
  Blur(): void
  SelectAll(): void
  Focused(): boolean
  Changed: Signal<[string]>
  Submitted: Signal<[string]>
  FocusChanged: Signal<[boolean]>
  KeyPressed: Signal<[string]>
}

export interface TaskHandle {
  cancel(): void
}

declare global {
  const task: {
    spawn<A extends unknown[], R>(callback: (...args: A) => R, ...args: A): TaskHandle
    defer<A extends unknown[], R>(callback: (...args: A) => R, ...args: A): TaskHandle
    delay<A extends unknown[], R>(seconds: number, callback: (...args: A) => R, ...args: A): TaskHandle
    wait(seconds?: number): Promise<number>
    cancel(handle: TaskHandle): void
  }
}

export interface ServerResponse {
  readonly ok: boolean
  readonly status: number
  readonly json?: any
  readonly text?: string
  readonly error?: string
}

export interface ServerEvent {
  readonly type: string
  readonly data?: any
  readonly serverId?: string
  readonly directory?: string
}

export interface ServerRequestOptions {
  readonly directory?: string
  readonly server?: string
  readonly timeout?: number
}

export interface ServerService {
  RequestAsync(method: string, path: string, body?: unknown, options?: ServerRequestOptions): Promise<ServerResponse>
  RpcAsync(rpcId: string, method: string, input?: unknown, options?: ServerRequestOptions): Promise<ServerResponse>
  OnEvent(prefix: string, options?: { server?: string }): Signal<[ServerEvent]>
  EncodeUri(text: string): string
  Version(): string | null
  IsLocal(): boolean
}

export interface SessionService {
  Get(sessionId: string, server?: string): any
  Routed(): any
  List(options?: unknown): any[]
}

export interface ServersService {
  Current(): string | null
  List(): any[]
}

export interface I18nService {
  T(key: string, args?: Record<string, any>): string
  Locale(): { id: string; [key: string]: unknown }
  Changed: Signal<[unknown]>
}

export interface ThemeService {
  IsDark(): boolean
  Resolve(color: string): string
  Changed: Signal<[unknown]>
}

export interface LayoutService {
  OpenPanel(panelId: string, options?: unknown): void
  TogglePanel(panelId: string, options?: unknown): void
  ClosePanel(panelId: string, options?: unknown): void
  PanelState(panelId: string, sessionId?: string): string
}

export interface LinksService {
  Open(link: { href: string; exact?: boolean; sessionId?: string }): boolean
  Exists(link: { href: string; exact?: boolean; sessionId?: string }): boolean
}


export interface SystemService {
  CopyText(text: string): void | Promise<void>
  OpenExternal(uri: string): void
}

export interface TabsService {
  Open(spec?: Record<string, any>): string | null | undefined
}

export interface ToastService {
  Show(spec: Record<string, any>): void
}

export interface ImagesService {
  FromSvg(svg: string): number | null | undefined
  State(image: number): { status: string; width?: number; height?: number; error?: string }
  Release(image: number): void
}

export interface PanelProps {
  readonly sessionId: string
  readonly directory: string
  readonly instance?: string
  readonly active: boolean
  readonly placement: "side" | "mobile"
  readonly width: number
  readonly height: number
  readonly drawer?: Record<string, any> | null
  readonly pane?: string
  readonly compact?: boolean
}

export interface PanelContribution {
  Withdraw(): void
  Refresh?(): void
}

export interface CommandContribution {
  Withdraw(): void
  Refresh?(): void
}

export interface WindowContext {
  readonly id: string
  CreateSignal<T extends unknown[] = []>(): ScriptSignal<T>
  CreateEditor(initial?: string): Editor
  GetService(name: string): any
  AddPanel(spec: Record<string, any>): PanelContribution
  AddCommand(spec: Record<string, any>): CommandContribution
  Disposing: Signal<[string?]>
}

export interface PluginHalfModule {
  defineWindow(setup: (ctx: WindowContext) => void): unknown
}
