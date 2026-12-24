import { ui } from "./host.ts"
import { datasetOf } from "./state.ts"
import { headerTimeOf, sessionBaseOf } from "./derive.ts"
import { panelMemoryOf, type PanelView } from "./panelSupport.ts"
import { ErrorNotice, Warn, kids, recordViewScroll, type RenderCtx } from "./render.ts"
import { retryAnalysis } from "./data.ts"
import { renderOverview } from "./sections/overview.ts"
import { renderBrowser } from "./sections/browser.ts"
import { renderFleet } from "./sections/fleet.ts"
import { activePreviewOf, closeActivePreview, renderPreviewInline } from "./preview.ts"

const TABS: readonly PanelView[] = ["overview", "browser", "fleet"]

interface TabMountState {
  visited: Set<PanelView>
  versions: Map<PanelView, string>
}

const tabMounts = new Map<string, TabMountState>()

function tabMountsOf(sessionId: string): TabMountState {
  let state = tabMounts.get(sessionId)
  if (state === undefined) {
    state = { visited: new Set(), versions: new Map() }
    tabMounts.set(sessionId, state)
    // shortcut: keep visited-tab memo state for the last 32 sessions; older ones remount just the active tab.
    if (tabMounts.size > 32) tabMounts.delete(tabMounts.keys().next().value as string)
  }
  return state
}

function headerNode(r: RenderCtx, subtitle: string): any {
  const t = r.env.T
  const onRefresh = () => {
    r.env.memory(r.sessionId).sections.clear()
    r.env.state.fileChecks.get(r.sessionId)?.clear()
    r.env.refresh(r.sessionId, r.serverId, r.directory)
  }
  const onCopy = () => {
    if (r.env.copyText(r.sessionId)) r.env.toastSuccess(t("panel.copied"))
    else r.env.toastError(t("panel.copyFailed"))
  }
  return ui.row(
    { w: "full", gap: 12, align: "start", justify: "between" },
    kids(
      ui.col(
        { gap: 2, minW: 0, grow: 1, shrink: true },
        kids(
          ui.text(t("panel.title"), { size: 14, weight: "semibold", color: r.palette.textBase, noWrap: true }),
          ui.text(subtitle, { size: 12, color: r.palette.textBase, opacity: 0.62, truncate: true, w: "full" }),
        ),
      ),
      ui.col(
        { gap: 2, align: "end", shrink: false },
        kids(
          ui.button({
            key: "refresh",
            variant: "ghost",
            size: "small",
            icon: "refresh",
            text: t("refresh"),
            cursor: "pointer",
            onPress: r.view.Handler(onRefresh),
          }),
          ui.button({
            key: "copy",
            variant: "ghost",
            size: "small",
            icon: "copy",
            text: t("panel.copySession"),
            cursor: "pointer",
            onPress: r.view.Handler(onCopy),
          }),
        ),
      ),
    ),
  )
}

function tabsNode(r: RenderCtx): any {
  const t = r.env.T
  const tabButton = (tab: PanelView): any => {
    const active = r.ui.view === tab
    return ui.row(
      {
        key: `tab:${tab}`,
        role: "tab",
        label: t(`tab.${tab}`),
        focusable: true,
        cursor: "pointer",
        px: 9,
        py: 3,
        radius: 6,
        selected: active,
        hover: ui.hex(r.palette.fill8),
        press: ui.hex(r.palette.fill14),
        fill: active ? ui.hex(r.palette.fill10) : undefined,
        opacity: active ? 1 : 0.55,
        hoverTransition: r.reducedMotion ? "instant" : 0.12,
        onPress: r.view.Handler(() => r.env.setView(r.sessionId, tab)),
      },
      [ui.text(t(`tab.${tab}`), { size: 11, weight: "semibold", color: r.palette.textBase, noWrap: true })],
    )
  }
  return ui.col(
    { w: "full", gap: 0 },
    kids(
      ui.row({ w: "full", gap: 4, align: "center", pb: 6 }, TABS.map(tabButton)),
      ui.divider({ w: "full", color: ui.hex(r.palette.alpha(0.12)) }),
    ),
  )
}

export function renderPanel(env: any, view: any, props: any): any {
  const sessionId: string = props.sessionId
  const hostSession = env.services.Sessions.Get(sessionId)
  const serverId: string = hostSession?.serverId ?? env.services.Servers?.Current?.() ?? env.state.hostServerId ?? "local"
  const directory: string = props.directory || hostSession?.directory || ""
  const ds = datasetOf(env.state, sessionId, serverId, directory)
  const uiState = panelMemoryOf(sessionId).ui
  const sessionChanged = env.activeSessionId !== sessionId
  env.activeUi = uiState
  env.activeSessionId = sessionId
  // Never reset editor text during ordinary renders: typing changes the editor first and its
  // Changed signal updates ui afterwards, so syncing here would erase the keystroke.
  if (sessionChanged) {
    try {
      env.syncEditors(uiState)
    } catch {
      // editor sync is best-effort
    }
  }
  env.ensure(sessionId, serverId, directory)
  if (uiState.view === "overview") env.ensureOverview(sessionId, serverId, directory)
  if (uiState.view === "fleet") env.ensureFleetFor(sessionId, serverId, directory)
  if (uiState.view === "overview" || uiState.view === "browser") {
    const base = sessionBaseOf(env, ds, uiState.view)
    const at = headerTimeOf({ view: uiState.view, browserLive: uiState.browserLive, selected: uiState.selected, trendPreview: uiState.trendPreview }, base.steps, base.latest, base.latestDone)
    env.requestHeaderFor(ds, at)
  }
  const palette = env.palette()
  const localeId = env.services.I18n.Locale?.().id ?? "en"
  const activePreview = activePreviewOf(sessionId)
  const contextVersion = [
    env.changed.Version(),
    palette.key,
    props.width,
    props.height,
    props.placement,
    props.compact === true ? 1 : 0,
    view.dark ? 1 : 0,
    view.reducedMotion ? 1 : 0,
    sessionId,
    localeId,
    env.editors?.browserQuery?.Version?.() ?? 0,
    env.editors?.rowQuery?.Version?.() ?? 0,
    env.editors?.fileQuery?.Version?.() ?? 0,
    env.editors?.commandQuery?.Version?.() ?? 0,
  ].join("|")
  // The context subtree is its own memo and keeps its keys (and native scroll state) while a preview overlays it.
  // The preview lives outside that memo so host reads inside it (image/doc state) can redraw the overlay alone.
  const context = view.Memo("panel-context", contextVersion, () => {
    const liveHost = env.services.Sessions.Get(sessionId)
    const subtitle = [
      ds.info?.title || liveHost?.title || sessionId,
      ds.info?.agent || liveHost?.agent || "agent",
      ds.info?.model?.id || liveHost?.modelId || "model",
    ].join(" · ")
    const r: RenderCtx = {
      env,
      view,
      props,
      sessionId,
      serverId,
      directory,
      ui: uiState,
      palette,
      width: typeof props.width === "number" ? props.width : 400,
      height: typeof props.height === "number" ? props.height : 600,
      dark: view.dark === true,
      reducedMotion: view.reducedMotion === true,
      ds,
    }
    // Each visited tab keeps its own mounted scroll viewport; hiding one with opacity rather than
    // unmounting it keeps Rune's per-node scroll state (the main panel and nested lists) alive.
    const mounts = tabMountsOf(sessionId)
    mounts.visited.add(uiState.view)
    mounts.versions.set(uiState.view, contextVersion)
    const bodies = TABS.filter((tab) => mounts.visited.has(tab)).map((tab) => {
      const active = uiState.view === tab
      return ui.col(
        {
          key: `panel-scroll:${tab}`,
          pin: { left: 0, top: 0, right: 0, bottom: 0 },
          scrollY: true,
          onScroll: view.Handler((event: any) => recordViewScroll(r, tab, event)),
          gap: 12,
          opacity: active ? 1 : 0,
          disabled: !active,
        },
        [
          view.Memo(`panel-tab:${tab}`, mounts.versions.get(tab) ?? contextVersion, () => {
            if (tab === "overview") return renderOverview(r)
            if (tab === "browser") return renderBrowser(r)
            return renderFleet(r)
          }),
        ],
      )
    })
    const notices: any[] = []
    if (ds.loadError !== undefined && ds.loadError !== "") {
      notices.push(
        ErrorNotice(r, {
          key: "panel-load-error",
          text: `${env.T("loadFailed")} · ${ds.loadError}`,
          onRetry: () => r.env.refresh(r.sessionId, r.serverId, r.directory),
        }),
      )
    }
    if (r.ds.analysisFailed === true && !(uiState.view === "overview" && r.ds.overview !== undefined)) {
      notices.push(
        ErrorNotice(r, {
          key: "panel-analysis-error",
          text: env.T("loadFailed"),
          onRetry: () => retryAnalysis(r.env, r.ds),
        }),
      )
    }
    if (r.env.hostStale()) notices.push(Warn(r, env.T("host.stale"), { size: 11, wrap: true }))
    return ui.col(
      {
        key: "panel-context",
        w: "full",
        h: "full",
        pad: 14,
        gap: 12,
        color: palette.textBase,
      },
      kids(
        headerNode(r, subtitle),
        tabsNode(r),
        ...notices,
        ui.col({ key: "panel-body", w: "full", grow: 1, minH: 0 }, bodies),
        ui.text(`${env.T("note")}${env.hostStale() ? ` · ${env.T("host.stale")}` : ""}`, {
          size: 11,
          color: palette.textBase,
          opacity: 0.4,
          wrap: true,
          shrink: false,
        }),
      ),
    )
  })
  if (activePreview === undefined) {
    return ui.col({ key: "panel-root", w: "full", h: "full" }, [context])
  }
  const preview = renderPreviewInline(env, view, props, sessionId, directory, activePreview)
  return ui.col(
    { key: "panel-root", w: "full", h: "full" },
    kids(
      context,
      ui.frame(
        {
          key: "panel-preview-overlay",
          pin: { left: 0, top: 0, right: 0, bottom: 0 },
          fill: palette.bgBase,
          clip: true,
          keys: ["Escape"],
          onKey: view.Handler(() => closeActivePreview(env, sessionId, activePreview)),
        },
        [preview],
      ),
    ),
  )
}
