import { createEnv, type Env } from "./env.ts"
import {
  panelMemory,
  panelMemoryOf,
  previewInstanceTarget,
  restorePanelMemory,
  serializePanelMemory,
  splitFilePath,
} from "./panelSupport.ts"
import { plugin } from "./host.ts"
import { renderPanel } from "./panel.ts"
import {
  closePreview,
  closeSessionPreview,
  previewHotState,
  renderPreviewPanel,
  restorePreviewHotState,
} from "./preview.ts"

function registerContributions(env: Env): { withdraw: () => void } {
  const ctx = env.ctx as any
  const services = env.services as any
  let regs: any[] = []

  const toggle = (sessionId?: string) => {
    const sid = sessionId ?? services.Sessions.Routed()?.id
    if (sid === undefined || sid === null || sid === "") {
      services.Toast.Info(env.T("command.title"), env.T("command.noSession"))
      return
    }
    if (services.Layout.PanelState("context", sid) === "visible") {
      services.Layout.ClosePanel("context", { sessionId: sid })
    } else {
      services.Layout.OpenPanel("context", { mode: "select", sessionId: sid })
    }
  }

  const register = () => {
    for (const reg of regs) {
      try {
        reg.Withdraw()
      } catch {
        // ignore withdrawal failures
      }
    }
    regs = []
    regs.push(
      ctx.AddPanel({
        id: "context",
        title: env.T("panel.title"),
        description: env.T("menu.description"),
        icon: "status",
        width: 400,
        launcher: false,
        fallback: true,
        mobile: { title: env.T("panel.title"), order: 45, kind: "menu", icon: "status", cached: true },
        render: (view: any, props: any) => renderPanel(env, view, props),
        onClose: (props: any) => closeSessionPreview(env, typeof props?.sessionId === "string" ? props.sessionId : ""),
      }),
    )
    regs.push(
      ctx.AddPanel({
        id: "preview",
        title: env.T("preview.title"),
        icon: "eye",
        width: 520,
        launcher: false,
        fallback: true,
        mobile: { title: env.T("preview.title"), order: 46, kind: "menu", icon: "eye" },
        list: (_sessionId: string, open: string[]) => {
          const tabs: any[] = []
          for (const instance of open) {
            const target = previewInstanceTarget(instance)
            if (target === undefined) continue
            const base = splitFilePath(target.path).base
            tabs.push({ instance, title: base, icon: `file:${base}`, fallback: true })
          }
          return tabs
        },
        render: (view: any, props: any) => renderPreviewPanel(env, view, props),
        onClose: (props: any) => closePreview(env, props),
      }),
    )
    regs.push(
      ctx.AddCommand({
        id: "context",
        title: env.T("command.title"),
        description: env.T("menu.description"),
        group: env.T("command.group"),
        keywords: "context tokens window composition cache tools compaction",
        section: "session",
        slash: { name: "context" },
        run: () => toggle(),
      }),
    )
    regs.push(
      ctx.AddMenuItem({
        menu: "session.panel",
        id: "context",
        title: env.T("panel.title"),
        description: env.T("menu.description"),
        icon: "status",
        opened: (sessionId?: string) => {
          const sid = sessionId ?? services.Sessions.Routed()?.id
          if (sid === undefined || sid === null || sid === "") return false
          return services.Layout.PanelState("context", sid) !== "closed"
        },
        run: (sessionId?: string) => toggle(sessionId),
      }),
    )
  }

  register()
  if (services.I18n?.Changed?.Connect) {
    services.I18n.Changed.Connect(() => {
      if (!env.state.revoked) register()
    })
  }
  return {
    withdraw: () => {
      for (const reg of regs) reg.Withdraw?.()
      regs = []
    },
  }
}

export default plugin.defineWindow((ctx: any) => {
  const env = createEnv(ctx)
  registerContributions(env)
  if (ctx.BindHotState) {
    ctx.BindHotState(
      () => ({
        activeSessionId: env.activeSessionId ?? null,
        memory: serializePanelMemory(),
        previews: previewHotState(),
      }),
      (saved: any) => {
        restorePanelMemory(saved?.memory)
        restorePreviewHotState(saved?.previews)
        if (typeof saved?.activeSessionId === "string") {
          env.activeSessionId = saved.activeSessionId
          try {
            const memory = panelMemory.get(saved.activeSessionId) ?? panelMemoryOf(saved.activeSessionId)
            env.activeUi = memory.ui
            env.syncEditors(memory.ui)
          } catch {
            // restoring editors is best-effort
          }
        }
      },
    )
  }
})

export { panelMemoryOf }
