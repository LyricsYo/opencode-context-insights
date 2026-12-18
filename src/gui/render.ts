import type { Controller } from "./controller.ts"
import type { RenderContext } from "./components.ts"
import type { PanelProps, UiModule, View } from "./rune.ts"
import type { SessionStore } from "./store.ts"
import { renderDetails } from "./views/details.ts"
import { renderFleet } from "./views/fleet.ts"
import { renderOverview } from "./views/overview.ts"
import type { PanelView } from "./panelSupport.ts"

export interface RenderInput {
  readonly ui: UiModule
  readonly view: View
  readonly controller: Controller
  readonly store: SessionStore
  readonly props: PanelProps
}

const TABS: readonly PanelView[] = ["overview", "browser", "fleet"]

export function renderPanelTree(input: RenderInput): any {
  const { ui, view, controller, store, props } = input
  const base = store.getBase()
  const stale = controller.hostStale()
  const title = controller.t("panel.title")
  if (base === undefined) {
    return ui.col({ key: "oc-root", w: "full", h: "full", minH: 0, fill: "bg-base", color: "text-base", pad: 14, gap: 8 }, [
      ui.row({ w: "full", align: "center", gap: 8 }, [
        ui.text(title, { size: 13, weight: "semibold", color: "text-strong", noWrap: true, grow: 1 }),
        ui.button({
          key: "oc-refresh",
          text: controller.t("refresh"),
          size: "small",
          variant: "ghost",
          onPress: () => store.refresh(),
        }),
        ui.button({
          key: "oc-copy-session",
          text: controller.t("panel.copySession"),
          size: "small",
          variant: "ghost",
          onPress: () => controller.copySession(store.sessionId),
        }),
      ]),
      ui.text(controller.t("loading"), { size: 11, color: "text-faint" }),
      ...(stale ? [ui.text(controller.t("host.stale"), { size: 10, color: "status-warning", wrap: true })] : []),
    ])
  }
  const ctx: RenderContext = {
    ui,
    view,
    controller,
    store,
    base,
    palette: controller.svgCache.palette(),
    t: (key, params) => controller.t(key, params),
    width: props.width,
    height: props.height,
    active: props.active,
  }
  const subtitle = `${base.info?.title || store.sessionId} · ${base.info?.agent || base.lastAgent || "agent"} · ${base.info?.model?.id || "model"}`
  const header = ui.row(
    { key: "oc-header", w: "full", align: "center", gap: 8, px: 14, pt: 12, pb: 6, minW: 0 },
    [
      ui.col({ grow: 1, minW: 0, gap: 1 }, [
        ui.text(title, { size: 13, weight: "semibold", color: "text-strong", noWrap: true, truncate: true }),
        ui.text(subtitle, { size: 10, color: "text-faint", truncate: true, noWrap: true }),
      ]),
      ui.row({ align: "center", gap: 4, shrink: false }, [
        ui.button({
          key: "oc-refresh",
          text: controller.t("refresh"),
          size: "small",
          variant: "ghost",
          onPress: () => store.refresh(),
        }),
        ui.button({
          key: "oc-copy-session",
          text: controller.t("panel.copySession"),
          size: "small",
          variant: "ghost",
          onPress: () => controller.copySession(store.sessionId),
        }),
      ]),
    ],
  )
  const tabs = ui.row(
    { key: "oc-tabs", w: "full", align: "center", gap: 4, px: 14, pb: 8 },
    TABS.map((tab) => {
      const active = store.view === tab
      return ui.button({
        key: `oc-tab-${tab}`,
        text: controller.t(`tab.${tab}`),
        size: "small",
        variant: active ? "secondary" : "ghost",
        pressed: active,
        onPress: () => store.setView(tab),
      })
    }),
  )
  const content =
    store.view === "overview"
      ? renderOverview(ctx)
      : store.view === "browser"
        ? renderDetails(ctx)
        : renderFleet(ctx)
  const footerText = `${controller.t("note")}${stale ? ` · ${controller.t("host.stale")}` : ""}`
  const body = ui.col(
    {
      key: "oc-body",
      w: "full",
      grow: 1,
      minH: 0,
      scrollY: true,
      gap: 10,
      px: 12,
      pb: 12,
    },
    [
      ...content,
      ui.text(footerText, {
        key: "oc-footer",
        size: 10,
        color: stale ? "status-warning" : "text-faint",
        wrap: true,
        w: "full",
      }),
    ],
  )
  return ui.col({ key: "oc-root", w: "full", h: "full", minH: 0, fill: "bg-base", color: "text-base" }, [header, tabs, body])
}
