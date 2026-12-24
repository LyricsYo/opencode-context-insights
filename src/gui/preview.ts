import { spawnTask } from "./data.ts"
import type { Env } from "./env.ts"
import { ui } from "./host.ts"
import {
  absoluteFilePath,
  fileHref,
  filePreviewKind,
  outsidePreviewInstanceOf,
  previewableFile,
  previewInstanceOf,
  previewInstanceTarget,
  previewPathOf,
  resolveLocalLink,
  splitFilePath,
  toFileUrl,
  workspaceReadPath,
  type FilePreviewKind,
} from "./panelSupport.ts"
import { kids } from "./render.ts"
import type { Runtime } from "./state.ts"

const PREVIEW_CACHE_MAX = 12
const PREVIEW_INSTANCE_KEY = "preview"

interface PreviewEntry {
  readonly id: string
  readonly sessionId: string
  readonly serverId: string
  readonly instance: string
  readonly outside: boolean
  directory: string
  relative: string
  readonly kind: FilePreviewKind | "code" | undefined
  readonly title: string
  revision: number
  token: number
  loading: boolean
  error?: string
  text?: string
  doc?: any
  image?: any
  embedId?: string
  closed: boolean
}

interface PreviewCtx {
  readonly env: Env
  readonly view: any
  readonly sessionId: string
  readonly directory: string
  readonly instance: string | undefined
  readonly inline: boolean
  readonly canClose: boolean
  readonly entry: PreviewEntry | undefined
  readonly imageState: any
  readonly embedState: any
  readonly docMissing: boolean
  readonly palette: any
  readonly dark: boolean
  readonly reducedMotion: boolean
}

const entries = new Map<string, PreviewEntry>()
const lastInstanceBySession = new Map<string, string>()
const activeBySession = new Map<string, string>()

function previewKindFor(relative: string): FilePreviewKind | "code" | undefined {
  return filePreviewKind(relative) ?? (previewableFile(relative) ? "code" : undefined)
}

function entryKey(sessionId: string, instance: string): string {
  return `${sessionId}\u0000${instance}`
}

function errorText(error: unknown): string | undefined {
  if (typeof error === "string" && error !== "") return error
  if (error instanceof Error && error.message !== "") return error.message
  return undefined
}

function releaseCurrent(env: Runtime, entry: PreviewEntry): void {
  if (entry.doc !== undefined) {
    try {
      entry.doc.Close?.()
    } catch {
      // the document handle may already be gone
    }
    entry.doc = undefined
  }
  if (entry.image !== undefined) {
    try {
      env.services.Images?.Release?.(entry.image)
    } catch {
      // the image store may already be gone
    }
    entry.image = undefined
  }
  if (entry.embedId !== undefined) {
    try {
      env.services.Embeds?.Close?.(entry.embedId)
    } catch {
      // the embed may already be closed
    }
    entry.embedId = undefined
  }
}

function releaseEntry(env: Runtime, entry: PreviewEntry): void {
  if (entry.closed) return
  entry.closed = true
  entry.token += 1
  releaseCurrent(env, entry)
  entries.delete(entry.id)
}

function trimCache(env: Runtime, keepId: string): void {
  while (entries.size > PREVIEW_CACHE_MAX) {
    let victim: PreviewEntry | undefined
    for (const candidate of entries.values()) {
      if (candidate.id !== keepId) {
        victim = candidate
        break
      }
    }
    if (victim === undefined) break
    // shortcut: 12 cached previews; older closed/replaced entries release their embed/image handles.
    releaseEntry(env, victim)
  }
}

function storedInstances(env: Env, sessionId: string): Set<string> | undefined {
  try {
    const stored = env.services.Layout?.StoredPanels?.(sessionId)
    if (!Array.isArray(stored)) return undefined
    const out = new Set<string>()
    for (const key of stored) {
      if (typeof key !== "string") continue
      const cut = key.lastIndexOf(":")
      if (cut >= 0) out.add(key.slice(cut + 1))
    }
    return out
  } catch {
    return undefined
  }
}

function pruneSessionEntries(env: Env, sessionId: string, keepInstance: string): void {
  const stored = storedInstances(env, sessionId)
  if (stored === undefined) return
  for (const entry of [...entries.values()]) {
    if (entry.sessionId !== sessionId || entry.instance === keepInstance) continue
    if (!stored.has(entry.instance)) releaseEntry(env, entry)
  }
}

function serverIdOf(env: Env, sessionId: string): string {
  try {
    const serverId =
      env.services.Sessions?.Get?.(sessionId)?.serverId ??
      env.services.Servers?.Current?.() ??
      env.state.hostServerId
    if (typeof serverId === "string" && serverId !== "") return serverId
  } catch {
    // fall through to the local server
  }
  return "local"
}

function loadImage(env: Env, entry: PreviewEntry): void {
  const Images = env.services.Images
  let image: any
  try {
    image = Images?.LoadWorkspace?.(entry.relative)
  } catch {
    // Local workspace images are unavailable on web/remote builds; read them through the server below.
    image = undefined
  }
  if (image === null || image === undefined) {
    try {
      image = Images?.Load?.(workspaceReadPath(entry.relative, entry.directory))
    } catch (error) {
      entry.error = errorText(error) ?? env.T("preview.imageUnavailable")
      return
    }
  }
  if (image === null || image === undefined) {
    entry.error = env.T("preview.imageUnavailable")
  } else {
    entry.image = image
  }
}

function htmlEmbedAvailable(rt: Runtime): boolean {
  try {
    const Embeds = rt.services.Embeds
    if (typeof Embeds?.CreateAsync !== "function") return false
    return typeof Embeds.Available !== "function" || Embeds.Available() !== false
  } catch {
    return false
  }
}

async function createHtmlEmbed(env: Env, entry: PreviewEntry, token: number, html: string): Promise<void> {
  const Embeds = env.services.Embeds
  try {
    if (typeof Embeds?.CreateAsync !== "function") throw new Error(env.T("preview.embedUnavailable"))
    if (typeof Embeds.Available === "function" && Embeds.Available() === false) {
      throw new Error(env.T("preview.embedUnavailable"))
    }
    const embedId = await Embeds.CreateAsync({
      html,
      title: entry.title,
      width: 520,
      height: 600,
    })
    if (entry.closed || token !== entry.token || env.state.revoked) {
      try {
        Embeds.Close?.(embedId)
      } catch {
        // ignore cleanup failure
      }
      return
    }
    entry.embedId = embedId
    entry.loading = false
    entry.revision += 1
    env.previewChanged.Fire()
  } catch (error) {
    if (entry.closed || token !== entry.token || env.state.revoked) return
    entry.loading = false
    entry.error = errorText(error) ?? env.T("preview.embedUnavailable")
    entry.revision += 1
    env.previewChanged.Fire()
  }
}

function loadText(env: Env, entry: PreviewEntry, token: number): void {
  const Workspace = env.services.Workspace
  spawnTask(async () => {
    let text: string | undefined
    let failure: string | undefined
    try {
      const result = await Workspace?.ReadFileAsync?.(entry.relative)
      if (result !== null && result !== undefined && typeof result.text === "string") {
        text = result.text
      } else if (typeof result?.error === "string" && result.error !== "") {
        failure = result.error
      }
    } catch (error) {
      failure = errorText(error)
    }
    if (text === undefined) {
      try {
        const res = await env.services.Server.RequestAsync(
          "GET",
          workspaceReadPath(entry.relative, entry.directory),
          undefined,
          { server: entry.serverId, timeout: 60 },
        )
        if (res?.ok === true && typeof res.text === "string") text = res.text
        else if (typeof res?.error === "string" && res.error !== "") failure = res.error
      } catch (error) {
        failure = errorText(error) ?? failure
      }
    }
    if (entry.closed || token !== entry.token || env.state.revoked) return
    if (text === undefined) {
      entry.loading = false
      entry.error = failure ?? env.T("preview.readFailed")
      entry.revision += 1
      env.previewChanged.Fire()
      return
    }
    if (entry.kind === "markdown") {
      entry.text = text
      entry.loading = false
      entry.revision += 1
      env.previewChanged.Fire()
      return
    }
    if (entry.kind === "html") {
      await createHtmlEmbed(env, entry, token, text)
      return
    }
    entry.loading = false
    entry.error = env.T("preview.unsupported")
    entry.revision += 1
    env.previewChanged.Fire()
  })
}

function openCodeDoc(env: Env, entry: PreviewEntry): void {
  try {
    const doc = env.services.Workspace?.OpenDocument?.(entry.relative)
    if (doc === null || doc === undefined) {
      entry.error = env.T("preview.readFailed")
    } else {
      entry.doc = doc
    }
  } catch (error) {
    entry.error = errorText(error) ?? env.T("preview.readFailed")
  }
}

function docStateOf(entry: PreviewEntry | undefined): { version: string; missing: boolean; binary: boolean } {
  if (entry?.doc === undefined) return { version: "", missing: false, binary: false }
  try {
    return {
      version: String(entry.doc.Version?.() ?? ""),
      missing: entry.doc.Missing?.() === true,
      binary: entry.doc.Binary?.() === true,
    }
  } catch {
    return { version: "", missing: false, binary: false }
  }
}

function startEntry(env: Env, entry: PreviewEntry): void {
  entry.revision += 1
  entry.token += 1
  entry.loading = false
  entry.error = undefined
  entry.text = undefined
  releaseCurrent(env, entry)
  if (entry.kind === "code") {
    if (entry.doc === undefined) openCodeDoc(env, entry)
    return
  }
  if (entry.kind === undefined) {
    entry.error = env.T("preview.unsupported")
    return
  }
  if (entry.kind === "image") {
    loadImage(env, entry)
    return
  }
  entry.loading = true
  loadText(env, entry, entry.token)
}

function reloadEntry(env: Env, entry: PreviewEntry): void {
  if (entry.kind === "code") {
    entry.error = undefined
    if (entry.doc === undefined) {
      openCodeDoc(env, entry)
    } else {
      try {
        entry.doc.Reload?.()
      } catch {
        entry.error = env.T("preview.readFailed")
      }
    }
    entry.revision += 1
    env.previewChanged.Fire()
    return
  }
  startEntry(env, entry)
  env.previewChanged.Fire()
}

function ensureEntry(env: Env, sessionId: string, directory: string, instance: string, relative: string, outside: boolean): PreviewEntry {
  const id = entryKey(sessionId, instance)
  let entry = entries.get(id)
  if (entry !== undefined && !entry.closed) {
    if (entry.directory !== directory) entry.directory = directory
    return entry
  }
  pruneSessionEntries(env, sessionId, instance)
  const previewKind = previewKindFor(relative)
  entry = {
    id,
    sessionId,
    serverId: serverIdOf(env, sessionId),
    instance,
    outside,
    directory,
    relative,
    // The native Files viewer renders HTML inertly when the embed service is absent (web/remote).
    kind: outside ? "code" : previewKind === "html" && !htmlEmbedAvailable(env) ? "code" : previewKind,
    title: splitFilePath(relative).base,
    revision: 0,
    token: 0,
    loading: false,
    closed: false,
  }
  entries.set(id, entry)
  trimCache(env, id)
  startEntry(env, entry)
  return entry
}

function previewInstanceFromProps(props: any): string | undefined {
  const sessionId = typeof props.sessionId === "string" ? props.sessionId : ""
  const instance = typeof props.instance === "string" ? props.instance : ""
  if (previewInstanceTarget(instance) !== undefined) {
    lastInstanceBySession.set(sessionId, instance)
    return instance
  }
  const remembered = lastInstanceBySession.get(sessionId)
  return remembered !== undefined && previewInstanceTarget(remembered) !== undefined ? remembered : undefined
}

function browserContractOf(rt: Runtime): any | undefined {
  try {
    const Contracts = rt.services.Contracts
    if (typeof Contracts?.Use !== "function") return undefined
    const live = Contracts.Use("browser")
    if (live === null || live === undefined || typeof live.State !== "function" || typeof live.Get !== "function") return undefined
    if (live.State() !== "active") return undefined
    return live.Get() ?? undefined
  } catch {
    return undefined
  }
}

function openHtmlInBrowser(rt: Runtime, sessionId: string, relative: string): boolean {
  try {
    const browser = browserContractOf(rt)
    if (browser === undefined || typeof browser.canOpen !== "function" || typeof browser.openFile !== "function") return false
    if (browser.canOpen(sessionId, relative) !== true) return false
    browser.openFile(sessionId, relative)
    return true
  } catch {
    return false
  }
}

export function activePreviewOf(sessionId: string): string | undefined {
  return activeBySession.get(sessionId)
}

function showPreview(rt: Runtime, sessionId: string, instance: string): boolean {
  try {
    lastInstanceBySession.set(sessionId, instance)
    if (rt.services.Layout?.Narrow?.() === true) {
      rt.services.Layout.OpenPanel(PREVIEW_INSTANCE_KEY, { sessionId, instance, mode: "preview" })
      return true
    }
    if (rt.services.Layout?.PanelState?.("context", sessionId) !== "visible") {
      rt.services.Layout.OpenPanel("context", { sessionId, mode: "select" })
    }
    const previous = activeBySession.get(sessionId)
    if (previous !== undefined && previous !== instance) {
      const old = entries.get(entryKey(sessionId, previous))
      if (old !== undefined) releaseEntry(rt, old)
    }
    activeBySession.set(sessionId, instance)
    rt.previewChanged.Fire()
    return true
  } catch {
    return false
  }
}

export function openPreviewPanel(rt: Runtime, sessionId: string, relative: string): boolean {
  const instance = previewInstanceOf(relative)
  return instance !== undefined && showPreview(rt, sessionId, instance)
}

function openAbsolutePreview(rt: Runtime, sessionId: string, path: string): boolean {
  const instance = outsidePreviewInstanceOf(path)
  return instance !== undefined && showPreview(rt, sessionId, instance)
}

export function closeActivePreview(env: Runtime, sessionId: string, instance?: string): void {
  const current = activeBySession.get(sessionId)
  if (current === undefined) return
  if (instance !== undefined && instance !== current) return
  activeBySession.delete(sessionId)
  const entry = entries.get(entryKey(sessionId, current))
  if (entry !== undefined) releaseEntry(env, entry)
  env.previewChanged.Fire()
}

export function closeSessionPreview(env: Runtime, sessionId: string): void {
  const current = activeBySession.get(sessionId)
  if (current === undefined) return
  activeBySession.delete(sessionId)
  const entry = entries.get(entryKey(sessionId, current))
  if (entry !== undefined) releaseEntry(env, entry)
}

export function previewHotState(): Array<[string, string]> {
  return [...activeBySession.entries()]
}

export function restorePreviewHotState(raw: unknown): void {
  activeBySession.clear()
  if (!Array.isArray(raw)) return
  for (const item of raw) {
    if (!Array.isArray(item)) continue
    const [sessionId, instance] = item
    if (typeof sessionId !== "string" || sessionId === "" || typeof instance !== "string" || previewInstanceTarget(instance) === undefined) continue
    activeBySession.set(sessionId, instance)
    lastInstanceBySession.set(sessionId, instance)
    // shortcut: remember active previews for at most 32 sessions; older ones close on hot reload.
    if (activeBySession.size >= 32) break
  }
}

export function previewFileWith(rt: Runtime, path: string, sessionId: string, directory: string): boolean {
  const href = fileHref(path, directory)
  const Workspace = rt.services.Workspace
  const Links = rt.services.Links
  const System = rt.services.System
  let relative: string | undefined
  try {
    const found = Workspace?.Relative?.(href, directory)
    if (typeof found === "string" && found !== "") {
      const instance = previewInstanceOf(found)
      if (instance !== undefined) relative = previewPathOf(instance)
    }
  } catch {
    // fall through to host links / system opener
  }
  if (relative !== undefined) {
    const kind = previewKindFor(relative)
    if (kind === "html") {
      if (openHtmlInBrowser(rt, sessionId, relative)) return true
      if (openPreviewPanel(rt, sessionId, relative)) return true
    } else if (kind === "markdown" || kind === "image" || kind === "code") {
      if (openPreviewPanel(rt, sessionId, relative)) return true
    }
    try {
      Workspace.OpenFile(sessionId, relative, { preview: true })
      return true
    } catch {
      // fall through to absolute preview / host links / system opener
    }
  }
  const absolute = absoluteFilePath(path, directory)
  if (absolute !== undefined && previewKindFor(absolute) !== undefined) {
    if (openAbsolutePreview(rt, sessionId, absolute)) return true
  }
  try {
    if (Links.Open({ href, exact: true, sessionId, base: directory })) return true
  } catch {
    // fall through to the system opener
  }
  try {
    System.OpenExternal(toFileUrl(href))
  } catch {
    // nothing else can open it
  }
  return false
}

function openSource(env: Env, entry: PreviewEntry, closePanel = false): void {
  try {
    env.services.Workspace.OpenFile(entry.sessionId, entry.relative, { preview: true })
  } catch {
    // the host will surface its own failure when the session is gone
    return
  }
  const cleared = activeBySession.get(entry.sessionId) === entry.instance
  if (cleared) activeBySession.delete(entry.sessionId)
  releaseEntry(env, entry)
  if (cleared) env.previewChanged.Fire()
  if (closePanel) {
    try {
      env.services.Layout?.ClosePanel?.(PREVIEW_INSTANCE_KEY, { sessionId: entry.sessionId, instance: entry.instance })
      env.services.Layout?.OpenPanel?.("context", { sessionId: entry.sessionId, mode: "select" })
    } catch {
      // closing the host preview tab is best-effort
    }
  }
}

function openExternal(env: Env, entry: PreviewEntry): void {
  try {
    if (typeof env.services.System?.OpenPath === "function" && env.services.System.OpenPath(entry.relative) === true) return
  } catch {
    // fall back to the file URL opener below
  }
  try {
    env.services.System.OpenExternal(toFileUrl(fileHref(entry.relative, entry.directory)))
  } catch {
    // ignore system opener failures
  }
}

function openPreviewLink(env: Env, entry: PreviewEntry, href: unknown): void {
  if (typeof href !== "string") return
  const target = href.trim()
  if (target === "" || target.startsWith("#")) return
  const local = resolveLocalLink(target, entry.relative)
  if (local !== undefined) {
    previewFileWith(env, local, entry.sessionId, entry.directory)
    return
  }
  try {
    if (env.services.Links?.Open?.({ href: target, exact: false, sessionId: entry.sessionId }) === true) return
  } catch {
    // fall through to the system browser for web links
  }
  if (/^(https?:|mailto:)/i.test(target)) {
    try {
      env.services.System.OpenExternal(target)
    } catch {
      // ignore external opener failures
    }
  }
}

function renderPreview(
  env: Env,
  view: any,
  props: any,
  sessionId: string,
  directory: string,
  instance: string | undefined,
  inline: boolean,
): any {
  const palette = env.palette()
  const target = instance !== undefined ? previewInstanceTarget(instance) : undefined
  const entry = instance !== undefined && target !== undefined
    ? ensureEntry(env, sessionId, directory, instance, target.path, target.outside)
    : undefined
  let imageState: any
  if (entry?.image !== undefined) {
    try {
      imageState = env.services.Images?.State?.(entry.image)
    } catch {
      imageState = undefined
    }
  }
  let embedState: any
  if (entry?.embedId !== undefined) {
    try {
      embedState = env.services.Embeds?.State?.(entry.embedId)
    } catch {
      embedState = undefined
    }
  }
  const docState = docStateOf(entry)
  const localeId = env.services.I18n?.Locale?.()?.id ?? "en"
  const version = [
    env.previewChanged.Version(),
    palette.key,
    props.width,
    props.height,
    props.placement,
    props.compact === true ? 1 : 0,
    view.dark === true ? 1 : 0,
    view.reducedMotion === true ? 1 : 0,
    sessionId,
    directory,
    localeId,
    inline ? "inline" : "tab",
    instance ?? "",
    entry?.outside === true ? "outside" : "relative",
    entry?.revision ?? -1,
    entry?.loading === true ? 1 : 0,
    entry?.error ?? "",
    entry?.image !== undefined ? "img" : "",
    entry?.embedId ?? "",
    imageState?.status ?? "",
    imageState?.width ?? "",
    imageState?.height ?? "",
    embedState?.status ?? "",
    embedState?.loading === true ? 1 : 0,
    embedState?.error ?? "",
    docState.version,
    docState.missing ? 1 : 0,
    docState.binary ? 1 : 0,
  ].join("|")
  const key = inline ? "preview-inline" : `${PREVIEW_INSTANCE_KEY}:${instance ?? "none"}`
  const build = () => {
    const ctx: PreviewCtx = {
      env,
      view,
      sessionId,
      directory,
      instance,
      inline,
      canClose: inline || props.placement === "mobile",
      entry,
      imageState,
      embedState,
      docMissing: docState.missing,
      palette,
      dark: view.dark === true,
      reducedMotion: view.reducedMotion === true,
    }
    return buildPreview(ctx)
  }
  // shortcut: bypass the preview memo for live HTML embeds until opencode#74886 ships; the host
  // hides a memoized ui.embed on the first click when its cached subtree skips re-registering it.
  if (entry?.kind === "html" && entry.embedId !== undefined) return build()
  return view.Memo(key, version, build)
}

export function renderPreviewPanel(env: Env, view: any, props: any): any {
  const sessionId = typeof props.sessionId === "string" ? props.sessionId : ""
  const hostSession = env.services.Sessions?.Get?.(sessionId)
  const directory = (typeof props.directory === "string" && props.directory !== "" ? props.directory : hostSession?.directory) ?? ""
  const instance = previewInstanceFromProps(props)
  return renderPreview(env, view, props, sessionId, directory, instance, false)
}

export function renderPreviewInline(
  env: Env,
  view: any,
  props: any,
  sessionId: string,
  directory: string,
  instance: string,
): any {
  return renderPreview(env, view, props, sessionId, directory, instance, true)
}

function iconButton(ctx: PreviewCtx, key: string, icon: string, label: string, disabled: boolean, onPress: () => void): any {
  return ui.iconButton({
    key,
    icon,
    variant: "ghost-muted",
    size: "small",
    label,
    help: label,
    disabled,
    cursor: disabled ? "default" : "pointer",
    onPress: ctx.view.Handler(onPress),
  })
}

function headerNode(ctx: PreviewCtx): any {
  const { env, entry, palette } = ctx
  const t = env.T
  const title = entry?.title ?? t("preview.title")
  const subtitle = entry?.relative ?? ""
  const unavailable = entry === undefined || entry.outside
  const actions = ui.row(
    { gap: 2, align: "center", shrink: false },
    kids(
      iconButton(ctx, "preview-refresh", "refresh", t("refresh"), entry === undefined || entry.kind === undefined, () => {
        if (entry !== undefined) reloadEntry(env, entry)
      }),
      iconButton(ctx, "preview-source", "code-lines", t("preview.openSource"), unavailable, () => {
        if (entry !== undefined) openSource(env, entry, !ctx.inline)
      }),
      iconButton(ctx, "preview-external", "square-arrow-top-right", t("preview.openExternal"), unavailable, () => {
        if (entry !== undefined) openExternal(env, entry)
      }),
    ),
  )
  const closeButton = ctx.canClose
    ? ui.button({
        key: "preview-back",
        variant: "ghost",
        size: "small",
        icon: "arrow-left",
        text: t("preview.close"),
        cursor: "pointer",
        onPress: ctx.view.Handler(() => {
          if (ctx.inline) {
            closeActivePreview(env, ctx.sessionId, ctx.instance)
            return
          }
          try {
            env.services.Layout?.ClosePanel?.(PREVIEW_INSTANCE_KEY, { sessionId: ctx.sessionId, instance: ctx.instance })
            env.services.Layout?.OpenPanel?.("context", { sessionId: ctx.sessionId, mode: "select" })
          } catch {
            // closing the host tab is best-effort
          }
        }),
      })
    : null
  return ui.row(
    { w: "full", gap: 10, align: "center", justify: "between" },
    kids(
      closeButton,
      ui.col(
        { gap: 1, minW: 0, grow: 1, shrink: true },
        kids(
          ui.text(title, { size: 14, weight: "semibold", color: palette.textBase, noWrap: true, truncate: true, w: "full" }),
          subtitle !== ""
            ? ui.text(subtitle, { size: 11, color: palette.textBase, opacity: 0.5, noWrap: true, truncate: true, w: "full", help: subtitle })
            : null,
        ),
      ),
      actions,
    ),
  )
}

function centeredMessage(children: any[]): any {
  return ui.col(
    { w: "full", grow: 1, minH: 0, align: "center", justify: "center", gap: 8, pad: 18 },
    kids(...children),
  )
}

function loadingNode(ctx: PreviewCtx): any {
  return centeredMessage([
    ui.text(ctx.env.T("preview.loading"), { size: 12, color: ctx.palette.textBase, opacity: 0.55, noWrap: true }),
  ])
}

function errorNode(ctx: PreviewCtx, message: string): any {
  const { env, entry, palette, view } = ctx
  const t = env.T
  const actions: any[] = []
  if (entry !== undefined) {
    actions.push(
      ui.button({
        key: "preview-retry",
        variant: "outline",
        size: "small",
        icon: "refresh",
        text: t("preview.retry"),
        cursor: "pointer",
        onPress: view.Handler(() => reloadEntry(env, entry)),
      }),
    )
    if (!entry.outside) {
      actions.push(
        ui.button({
          key: "preview-error-source",
          variant: "ghost",
          size: "small",
          icon: "code-lines",
          text: t("preview.openSource"),
          cursor: "pointer",
          onPress: view.Handler(() => openSource(env, entry, !ctx.inline)),
        }),
      )
    }
  }
  return centeredMessage([
    ui.icon("circle-exclamation", { size: 22, color: ui.hex(palette.bad) }),
    ui.text(message, { size: 12.5, color: palette.textBase, wrap: true, textAlign: "center", maxW: 420 }),
    actions.length > 0 ? ui.row({ gap: 6, align: "center", wrap: true }, actions) : null,
  ])
}

function markdownBody(ctx: PreviewCtx, entry: PreviewEntry): any {
  const { env, palette, view } = ctx
  return ui.box(
    {
      key: "preview-markdown",
      w: "full",
      grow: 1,
      minH: 0,
      scrollY: true,
      scrollX: false,
      radius: 8,
      border: ui.hex(palette.borderSoft),
      borderWidth: 1,
      fill: ui.hex(palette.alpha(0.03)),
      pad: 14,
    },
    [
      ui.markdown({
        key: "preview-markdown-source",
        source: entry.text ?? "",
        size: 13,
        lineHeight: 20,
        selectable: true,
        w: "full",
        onLink: view.Handler((event: any) => openPreviewLink(env, entry, event?.href)),
      }),
    ],
  )
}

function imageBody(ctx: PreviewCtx, entry: PreviewEntry): any {
  const { env, imageState, palette } = ctx
  const t = env.T
  if (entry.error !== undefined) return errorNode(ctx, entry.error)
  if (entry.image === undefined) return loadingNode(ctx)
  if (imageState?.status === "failed") {
    return errorNode(ctx, errorText(imageState.error) ?? t("preview.imageFailed"))
  }
  if (imageState !== undefined && imageState.status === "loading") return loadingNode(ctx)
  const meta =
    imageState?.width !== undefined && imageState?.height !== undefined
      ? t("preview.meta", { width: String(imageState.width), height: String(imageState.height) })
      : undefined
  return ui.col(
    { w: "full", grow: 1, minH: 0, gap: 6 },
    kids(
      ui.box(
        {
          key: "preview-image-stage",
          w: "full",
          grow: 1,
          minH: 0,
          radius: 8,
          border: ui.hex(palette.borderSoft),
          borderWidth: 1,
          fill: ui.hex(palette.alpha(0.03)),
          align: "center",
          justify: "center",
          clip: true,
        },
        [
          ui.image({
            key: "preview-image",
            image: entry.image,
            w: "full",
            h: "full",
            fit: "contain",
            preview: true,
            label: entry.title,
          }),
        ],
      ),
      meta !== undefined
        ? ui.text(meta, { size: 10.5, color: palette.textBase, opacity: 0.45, tabular: true, noWrap: true })
        : null,
    ),
  )
}

function htmlBody(ctx: PreviewCtx, entry: PreviewEntry): any {
  const { env, embedState, palette } = ctx
  const t = env.T
  if (entry.error !== undefined) return errorNode(ctx, entry.error)
  if (entry.embedId === undefined) return loadingNode(ctx)
  if (embedState !== undefined && (embedState.status === "error" || embedState.status === "unavailable" || embedState.status === "closed")) {
    return errorNode(ctx, errorText(embedState.error) ?? t("preview.embedUnavailable"))
  }
  return ui.col(
    { w: "full", grow: 1, minH: 0, gap: 6 },
    kids(
      ui.text(t("preview.htmlFallback"), {
        size: 10.5,
        color: palette.textBase,
        opacity: 0.5,
        wrap: true,
        shrink: false,
      }),
      ui.embed({
        key: "preview-embed",
        embed: entry.embedId,
        w: "full",
        grow: 1,
        minH: 0,
        radius: 8,
        label: entry.title,
      }),
    ),
  )
}

function codeBody(ctx: PreviewCtx, entry: PreviewEntry): any {
  if (entry.doc === undefined) return errorNode(ctx, ctx.env.T("preview.readFailed"))
  if (ctx.docMissing) return errorNode(ctx, ctx.env.T("preview.missing"))
  return ui.codeView({
    key: "preview-code",
    doc: entry.doc,
    w: "full",
    grow: 1,
    minH: 0,
  })
}

function bodyNode(ctx: PreviewCtx): any {
  const { entry } = ctx
  if (entry === undefined) return errorNode(ctx, ctx.env.T("preview.unknown"))
  if (entry.kind === undefined) return errorNode(ctx, ctx.env.T("preview.unsupported"))
  if (entry.kind === "image") return imageBody(ctx, entry)
  if (entry.error !== undefined) return errorNode(ctx, entry.error)
  if (entry.kind === "code") return codeBody(ctx, entry)
  if (entry.loading) return loadingNode(ctx)
  if (entry.kind === "markdown") {
    if (entry.text === undefined) return loadingNode(ctx)
    return markdownBody(ctx, entry)
  }
  if (entry.kind === "html") return htmlBody(ctx, entry)
  return errorNode(ctx, ctx.env.T("preview.unsupported"))
}

function buildPreview(ctx: PreviewCtx): any {
  return ui.col(
    {
      w: "full",
      h: "full",
      pad: 14,
      gap: 10,
      color: ctx.palette.textBase,
    },
    kids(headerNode(ctx), bodyNode(ctx)),
  )
}

export function closePreview(env: Env, props: any): void {
  const sessionId = typeof props?.sessionId === "string" ? props.sessionId : ""
  const instance = typeof props?.instance === "string" ? props.instance : ""
  if (sessionId === "" || instance === "") return
  const entry = entries.get(entryKey(sessionId, instance))
  if (entry !== undefined) releaseEntry(env, entry)
  if (activeBySession.get(sessionId) === instance) {
    activeBySession.delete(sessionId)
    env.previewChanged.Fire()
  }
}

export function disposePreviews(env: Runtime): void {
  for (const entry of [...entries.values()]) releaseEntry(env, entry)
  entries.clear()
  lastInstanceBySession.clear()
  activeBySession.clear()
}
