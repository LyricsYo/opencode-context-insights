import type { Category } from "../../shared/estimate.ts"
import { clock, fmt, percent, type BrowserRow, type SurfaceFile } from "../../shared/report.ts"
import { CATEGORY_COLOR } from "../colors.ts"
import { chip, dot, muted, section, segment, toolbar, searchField, toggleButton } from "../components.ts"
import type { RenderContext } from "../components.ts"
import { STEP_OPTION_MAX, TOOL_SORTS } from "../panelSupport.ts"

export function bytesLabel(bytes: number | undefined): string | undefined {
  if (bytes === undefined) return undefined
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export function extensionOf(name: string): string {
  const part = name.split(".").at(-1)
  return part && part.length <= 4 ? part : "file"
}

export function schemaParams(schema: string | undefined): ReadonlyArray<{ name: string; type: string; required: boolean; description?: string }> {
  if (!schema) return []
  try {
    const value = JSON.parse(schema) as { properties?: unknown; required?: unknown }
    const properties = value.properties
    if (typeof properties !== "object" || properties === null) return []
    const required = new Set(Array.isArray(value.required) ? value.required.filter((item): item is string => typeof item === "string") : [])
    return Object.entries(properties as Record<string, unknown>).map(([name, raw]) => {
      const item = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {}
      return {
        name,
        type: typeof item.type === "string" ? item.type : "any",
        required: required.has(name),
        description: typeof item.description === "string" ? item.description : undefined,
      }
    })
  } catch {
    return []
  }
}

function isJsonText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false
  try {
    JSON.parse(trimmed)
    return true
  } catch {
    return false
  }
}

function richTextBlock(ctx: RenderContext, props: { text: string; label?: string; meta?: string; scrollKey: string }): any {
  const { ui, t, store } = ctx
  const mode = store.richMode(props.scrollKey)
  const json = isJsonText(props.text)
  const modes: Array<"raw" | "md" | "json"> = json ? ["raw", "md", "json"] : ["raw", "md"]
  const header = ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
    ui.text(props.label ?? t("browser.content"), { size: 10, weight: "semibold", color: "text-weak" }),
    ...(props.meta !== undefined ? [ui.text(props.meta, { size: 10, color: "text-faint" })] : []),
    ui.spacer({ grow: 1 }),
    segment(
      ctx,
      modes.map((pick) => ({
        id: pick,
        label: pick === "raw" ? t("browser.rawText") : pick === "md" ? t("browser.markdown") : t("browser.json"),
        active: mode === pick,
        onPress: () => store.setRichMode(props.scrollKey, pick),
      })),
    ),
  ])
  let content: any
  if (mode === "md") {
    content = ui.col({ w: "full", maxH: 260, scrollY: true, minH: 0, radius: 5 }, [
      ui.markdown({ source: props.text, size: 12, selectable: true, w: "full" }),
    ])
  } else if (mode === "json" && json) {
    content = ui.code({ content: props.text, language: "json", wrap: true, maxLines: 18, w: "full" })
  } else {
    content = ui.col(
      { w: "full", maxH: 220, scrollY: true, minH: 0, pad: 6, radius: 5, fill: "surface-2" },
      [ui.text(props.text, { size: 10, mono: true, color: "text-weak", wrap: true, selectable: true, w: "full" })],
    )
  }
  return ui.col({ w: "full", gap: 4 }, [header, content])
}

function attachmentCards(ctx: RenderContext, files: readonly SurfaceFile[]): any {
  const { ui, t, controller, store } = ctx
  const openCard = (file: SurfaceFile) => {
    const uri = file.uri
    if (uri === undefined) return
    if (controller.openLink(uri, store.sessionId)) return
    controller.openExternal(uri)
  }
  return ui.col({ w: "full", gap: 4 }, [
    ui.text(t("browser.attachments", { count: String(files.length) }), { size: 10, weight: "semibold", color: "text-weak" }),
    ui.row(
      { w: "full", gap: 6, wrap: true },
      files.map((file) => {
        const bytes = file.data ? Math.round((file.data.length * 3) / 4) : undefined
        const openable = file.uri !== undefined && !file.uri.startsWith("data:")
        const image = file.mime.startsWith("image/") && file.data
        const body: any[] = []
        if (image) {
          body.push(
            ui.image({
              src: `data:${file.mime};base64,${file.data}`,
              w: 120,
              h: 72,
              fit: "cover",
              radius: 4,
              label: file.name,
              preview: true,
            }),
          )
        } else {
          body.push(ui.text(extensionOf(file.name), { size: 10, weight: "semibold", color: "text-weak" }))
        }
        body.push(
          ui.col({ minW: 0, gap: 0 }, [
            ui.text(file.name, { size: 10, color: "text-strong", truncate: true, maxW: 180 }),
            ui.text(
              `${file.mime}${bytesLabel(bytes) ? ` · ${bytesLabel(bytes)}` : ""}`,
              { size: 9, color: "text-faint", truncate: true },
            ),
          ]),
        )
        return ui.box(
          {
            key: `attach-${file.name}`,
            role: openable ? "button" : undefined,
            focusable: openable,
            hover: openable ? "surface-hover" : undefined,
            radius: 5,
            pad: 4,
            fill: "surface-2",
            help: file.description ?? file.uri ?? file.name,
            onPress: openable ? () => openCard(file) : undefined,
          },
          [
            ui.row({ align: "center", gap: 6, minW: 0 }, body),
          ],
        )
      }),
    ),
  ])
}

function browserRowView(ctx: RenderContext, row: BrowserRow, category: Category, showCategory: boolean): any {
  const { ui, t, store } = ctx
  const open = store.isBrowserRowOpen(row.id, store.browserFocus === row.id)
  const failed = row.status === "error" || row.status === "failed"
  const detailRow = open ? store.browserRowDetail(ctx.base, row.id) : undefined
  const viewRow: BrowserRow = detailRow ? { ...row, ...detailRow } : row
  const params = open ? schemaParams(viewRow.schema) : []
  const lineCount = (text: string | undefined) => (text ? text.split("\n").length : 0)
  const status = (() => {
    const value = row.status
    if (value === undefined) return undefined
    if (value === "completed") return t("browser.status.ok")
    if (value === "error" || value === "failed") return t("browser.status.error")
    return value
  })()
  const head: any[] = [
    ui.text(open ? "▾" : "▸", { size: 10, color: "text-faint", w: 10, shrink: false }),
  ]
  if (failed) head.push(dot(ui, "#d64545", 6))
  if (showCategory) head.push(dot(ui, CATEGORY_COLOR[category], 6))
  head.push(ui.text(row.name, { size: 10, weight: "semibold", color: "text-strong", truncate: true, maxW: 180 }))
  if (row.kind === "toolSchema" && row.source) head.push(chip(ctx, { name: row.source, title: t("browser.source") }))
  head.push(ui.text(row.preview, { size: 10, color: "text-faint", grow: 1, truncate: true, minW: 0 }))
  if (row.turn !== undefined || row.at !== undefined) {
    head.push(
      ui.text(row.turn !== undefined ? `T${row.turn} S${row.step ?? "?"}` : clock(row.at!), {
        size: 9,
        color: "text-faint",
        tabular: true,
        noWrap: true,
      }),
    )
  }
  head.push(ui.text(`≈${fmt(row.tokens)}`, { size: 10, color: "text-weak", tabular: true, noWrap: true }))
  const headerRow = ui.box(
    {
      key: `browser-row-head-${row.id}`,
      w: "full",
      role: "button",
      focusable: true,
      hover: "surface-hover",
      press: "surface-press",
      radius: 4,
      px: 4,
      py: 3,
      fill: store.browserFocus === row.id ? "surface-selected" : undefined,
      onPress: () => store.toggleBrowserRow(row.id),
    },
    [ui.row({ w: "full", align: "center", gap: 5, minW: 0 }, head)],
  )
  if (!open) return ui.col({ key: `browser-row-${row.id}`, w: "full", gap: 0 }, [headerRow])
  if (detailRow === undefined) {
    return ui.col({ key: `browser-row-${row.id}`, w: "full", gap: 4, pad: 4, radius: 5, fill: "surface-2" }, [
      headerRow,
      ui.col({ w: "full", gap: 4, pl: 14 }, [muted(ctx, t("loading"))]),
    ])
  }
  const body: any[] = []
  if (viewRow.kind !== "toolSchema" && status !== undefined) {
    body.push(ui.text(status, { size: 10, color: failed ? "status-danger" : "text-faint" }))
  }
  if (viewRow.kind === "toolSchema") {
    if (viewRow.description) body.push(muted(ctx, viewRow.description))
    if (params.length > 0) {
      body.push(
        ui.col({ w: "full", gap: 2 }, [
          ui.text(t("browser.params"), { size: 10, weight: "semibold", color: "text-weak" }),
          ui.col(
            { w: "full", gap: 2 },
            params.map((param) =>
              ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
                ui.text(param.name, { size: 10, mono: true, color: "text-strong", noWrap: true }),
                ui.text(`${param.type}${param.required ? " · required" : ""}`, { size: 9, color: "text-faint", noWrap: true }),
                ...(param.description !== undefined ? [ui.text(param.description, { size: 10, color: "text-weak", grow: 1, wrap: true })] : []),
              ]),
            ),
          ),
        ]),
      )
    } else {
      body.push(muted(ctx, t("browser.noParams")))
    }
    if (viewRow.schema) {
      const schemaOpen = store.isSchemaOpen(row.id)
      body.push(
        ui.col({ w: "full", gap: 2 }, [
          ui.box(
            { role: "button", focusable: true, hover: "surface-hover", radius: 4, px: 4, py: 2, onPress: () => store.toggleSchemaRow(row.id) },
            [ui.text(`${schemaOpen ? "▾" : "▸"} ${t("browser.raw")}`, { size: 10, color: "text-faint" })],
          ),
          ...(schemaOpen
            ? [ui.code({ content: viewRow.schema, language: "json", wrap: true, maxLines: 16, w: "full" })]
            : []),
        ]),
      )
    }
  }
  if (viewRow.kind !== "toolSchema" && viewRow.text) {
    body.push(richTextBlock(ctx, { text: viewRow.text, scrollKey: `browser:${row.id}:text` }))
  }
  if ((viewRow.kind === "toolCall" || viewRow.kind === "toolResult") && viewRow.input !== undefined) {
    body.push(
      ui.col({ w: "full", gap: 2 }, [
        ui.text(t("browser.args"), { size: 10, weight: "semibold", color: "text-weak" }),
        ui.col(
          { w: "full", maxH: 180, scrollY: true, minH: 0, pad: 6, radius: 5, fill: "surface-2" },
          [ui.text(viewRow.input!, { size: 10, mono: true, color: "text-weak", wrap: true, selectable: true })],
        ),
      ]),
    )
  }
  if (viewRow.kind === "toolResult" && viewRow.output !== undefined) {
    body.push(
      richTextBlock(ctx, {
        text: viewRow.output,
        label: t("browser.result"),
        meta: t("browser.lines", { count: String(lineCount(viewRow.output)) }),
        scrollKey: `browser:${row.id}:output`,
      }),
    )
  }
  if (viewRow.truncated) body.push(muted(ctx, t("browser.truncated"), "status-warning"))
  if (viewRow.files && viewRow.files.length > 0) body.push(attachmentCards(ctx, viewRow.files))
  return ui.col({ key: `browser-row-${row.id}`, w: "full", gap: 4, pad: 4, radius: 5, fill: "surface-2" }, [
    headerRow,
    ui.col({ w: "full", gap: 4, pl: 14 }, body),
  ])
}

export function renderBrowserSection(ctx: RenderContext): any {
  const { ui, t, store, base } = ctx
  if (store.view !== "browser") return null
  const model = store.browserModel(base)
  const headerState = store.browserHeaderState(base)
  const headerLoading = headerState.state === "loading"
  const headerError = headerState.error
  const selectedStep = store.selectedStep(base)
  const previewStep = store.trendPreviewStep(base)
  const selectedID = store.selectedID(base)
  const stepOptions = (() => {
    const rows = base.steps
    const option = (step: (typeof rows)[number]) => ({
      value: step.id,
      label: `T${step.turn || "?"} S${step.step} · ${clock(step.at)} · ${fmt(step.prompt)}`,
    })
    if (rows.length <= STEP_OPTION_MAX) return rows.map(option)
    const newest = rows.length - STEP_OPTION_MAX
    const pinned = store.browserLive ? undefined : store.selected
    const index = pinned === undefined ? -1 : rows.findIndex((step) => step.id === pinned)
    const from = index >= 0 && index < newest ? Math.max(0, index - (STEP_OPTION_MAX >> 1)) : newest
    return rows.slice(from, from + STEP_OPTION_MAX).map(option)
  })()
  const selectOptions = [{ value: "live", label: t("browser.live") }, ...stepOptions]
  const selectValue = store.browserLive ? "live" : (selectedID ?? "")
  const tool: any[] = [
    ui.select({
      value: selectValue,
      options: selectOptions,
      onChange: (event: any) => {
        const value = String(event.value ?? "live")
        if (value === "live") {
          store.browserLive = true
          store.selected = undefined
        } else {
          store.browserLive = false
          store.selected = value
        }
        store.browserOpen = undefined
        store.ui.browserRowQuery = ""
        ctx.controller.syncEditor("browserRowQuery", "")
        store.browserFocus = undefined
        store.fire()
      },
      minW: 150,
      maxW: 260,
    }),
  ]
  if (previewStep !== undefined) {
    tool.push(chip(ctx, { name: t("browser.preview", { step: `T${previewStep.turn} S${previewStep.step}` }), title: t("browser.previewHint") }))
  }
  tool.push(toggleButton(ctx, t("browser.flat"), store.browserFlat, () => { store.browserFlat = !store.browserFlat; store.fire() }))
  if (!store.browserFlat && !store.browserLive && selectedStep !== undefined) {
    tool.push(
      segment(ctx, [
        { id: "delta-off", label: t("browser.delta.off"), active: store.browserDelta === "off", onPress: () => { store.browserDelta = "off"; store.fire() } },
        { id: "delta-step", label: t("browser.delta.step"), active: store.browserDelta === "step", onPress: () => { store.browserDelta = "step"; store.fire() } },
        { id: "delta-turn", label: t("browser.delta.turn"), active: store.browserDelta === "turn", onPress: () => { store.browserDelta = "turn"; store.fire() } },
      ]),
    )
  }
  if (model.browserProvider !== undefined && (model.browserProvider ?? 0) > 0) {
    tool.push(ui.text(t("browser.provider", { tokens: fmt(model.browserProvider) }), { size: 10, color: "text-faint" }))
  }
  if (model.browserTotal > 0) {
    tool.push(ui.text(t("browser.total", { tokens: fmt(model.browserTotal) }), { size: 10, color: "text-faint" }))
  }
  const toolbarNode = toolbar(ctx, tool)

  const body: any[] = []
  if (store.loadingHistory) body.push(muted(ctx, t("browser.loadingHistory")))
  if (headerLoading) body.push(muted(ctx, t("header.loading")))
  if (!headerLoading && headerError !== undefined) body.push(muted(ctx, t("header.error"), "status-danger"))
  if (!store.browserFlat) {
    body.push(
      ui.row(
        { w: "full", h: 8, radius: 4, fill: "surface-2", clip: 4, gap: 1, align: "stretch" },
        model.browserGroups
          .filter((group) => group.tokens > 0)
          .map((group) =>
            ui.box({
              key: `browser-seg-${group.key}`,
              grow: group.tokens,
              minW: 1.5,
              h: "full",
              fill: ui.hex(CATEGORY_COLOR[group.key]),
              role: "button",
              focusable: true,
              hover: "surface-hover",
              help: `${t(`category.${group.key}`)} ≈${fmt(group.tokens)}`,
              onPress: () => store.openBrowserGroup(group.key),
            }),
          ),
      ),
    )
    const groups: any[] = []
    for (const group of model.browserGroups) {
      const open = store.browserOpen === group.key
      const delta = model.browserDeltas[group.key]
      const head: any[] = [
        ui.text(open ? "▾" : "▸", { size: 10, color: "text-faint", w: 10, shrink: false }),
        dot(ui, CATEGORY_COLOR[group.key], 8),
        ui.text(t(`category.${group.key}`), { size: 10, weight: "semibold", color: "text-strong", grow: 1, truncate: true }),
        ui.text(t("browser.items", { count: String(group.rows.length) }), { size: 9, color: "text-faint", noWrap: true }),
        ui.text(`≈${fmt(group.tokens)} · ${percent(group.tokens, model.browserTotal)}`, {
          size: 10,
          color: "text-weak",
          tabular: true,
          noWrap: true,
        }),
      ]
      if (store.browserDelta !== "off" && delta !== undefined && (delta.tokens !== 0 || delta.items !== 0)) {
        const parts: any[] = []
        if (delta.items !== 0) {
          parts.push(
            ui.text(`${delta.items > 0 ? "+" : "−"}${Math.abs(delta.items)}`, {
              size: 9,
              color: delta.items > 0 ? "status-success" : "status-danger",
              tabular: true,
            }),
          )
        }
        parts.push(
          ui.text(model.signed(delta.tokens), {
            size: 9,
            color: delta.tokens > 0 ? "status-success" : "status-danger",
            tabular: true,
          }),
        )
        head.push(ui.row({ align: "center", gap: 3, help: t("browser.deltaTip") }, parts))
      }
      const openRows = open && store.browserOpen === group.key ? model.browserOpenRows : []
      let groupBody: any = null
      if (open) {
        const rowNodes: any[] = []
        if (openRows.length === 0) {
          rowNodes.push(muted(ctx, t("browser.emptyGroup")))
        } else {
          const shown = store.browserAll ? openRows : openRows.slice(0, 200)
          for (const row of shown) rowNodes.push(browserRowView(ctx, row, group.key, false))
          if (!store.browserAll && openRows.length > shown.length) {
            rowNodes.push(
              toggleButton(ctx, t("browser.showAll", { count: String(openRows.length) }), false, () => {
                store.browserAll = true
                store.fire()
              }),
            )
          }
        }
        const rowToolbar: any[] = [
          searchField(ctx, "browserRowQuery", t("browser.search.category")),
          ui.text(`${t("browser.items", { count: String(openRows.length) })} · ≈${fmt(model.browserOpenTokens)}`, {
            size: 10,
            color: "text-faint",
            noWrap: true,
          }),
        ]
        if (group.key === "tools") {
          for (const sort of TOOL_SORTS) {
            rowToolbar.push(
              toggleButton(ctx, t(`browser.sort.${sort}`), store.toolSort === sort, () => {
                store.toolSort = sort
                store.fire()
              }),
            )
          }
        }
        groupBody = ui.col({ w: "full", gap: 4, pl: 12 }, [toolbar(ctx, rowToolbar), ...rowNodes])
      }
      groups.push(
        ui.col({ key: `browser-group-${group.key}`, w: "full", gap: 4 }, [
          ui.box(
            {
              key: `browser-group-head-${group.key}`,
              w: "full",
              role: "button",
              focusable: true,
              hover: "surface-hover",
              press: "surface-press",
              radius: 4,
              px: 4,
              py: 3,
              opacity: group.rows.length === 0 ? 0.45 : 1,
              disabled: group.rows.length === 0,
              onPress: () => store.toggleBrowserGroup(group.key),
            },
            [ui.row({ w: "full", align: "center", gap: 5, minW: 0 }, head)],
          ),
          ...(groupBody === null ? [] : [groupBody]),
        ]),
      )
    }
    body.push(ui.col({ w: "full", gap: 2 }, groups))
  } else {
    body.push(
      toolbar(ctx, [
        searchField(ctx, "browserQuery", t("browser.search.flat")),
        ui.text(`${t("browser.items", { count: String(model.browserFlatRows.length) })} · ≈${fmt(model.browserFlatTokens)}`, {
          size: 10,
          color: "text-faint",
          noWrap: true,
        }),
      ]),
    )
    if (model.browserFlatRows.length === 0) {
      body.push(muted(ctx, t("browser.noMatch")))
    } else {
      const rows: any[] = []
      const shown = store.browserAll ? model.browserFlatRows : model.browserFlatShown
      for (const entry of shown) rows.push(browserRowView(ctx, entry.row, entry.category, true))
      if (!store.browserAll && model.browserFlatRows.length > shown.length) {
        rows.push(
          toggleButton(ctx, t("browser.showAll", { count: String(model.browserFlatRows.length) }), false, () => {
            store.browserAll = true
            store.fire()
          }),
        )
      }
      body.push(ui.col({ w: "full", gap: 2 }, rows))
    }
  }
  if (!headerLoading && headerError === undefined && (headerState.state === "missing" || headerState.state === "none") && !store.browserFlat) {
    body.push(muted(ctx, t("header.empty")))
  }
  body.push(muted(ctx, t("browser.note")))

  return section(ctx, {
    key: "oc-browser",
    title: t("browser.title"),
    hint:
      store.browserStep(base) !== undefined
        ? t("browser.stepHint", {
            step: `T${store.browserStep(base)?.turn ?? "?"} S${store.browserStep(base)?.step ?? "?"}`,
            tokens: fmt(model.browserTotal),
          })
        : t("browser.liveHint", { tokens: fmt(model.browserTotal) }),
    toolbar: toolbarNode,
    children: body,
    gap: 6,
  })
}

