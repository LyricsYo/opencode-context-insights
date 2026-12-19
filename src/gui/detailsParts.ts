import type { Category } from "../shared/estimate.ts"
import { imageSizeOf } from "../shared/media.ts"
import { clock, fmt, type BrowserRow, type SurfaceFile } from "../shared/report.ts"
import { CATEGORY_COLOR } from "./colors.ts"
import { ui } from "./host.ts"
import type { PanelUiState } from "./panelSupport.ts"
import { bytesLabel, extensionOf, schemaParams } from "./browserModel.ts"
import {
  Dot,
  ErrorNotice,
  Faint,
  Muted,
  Pre,
  Segment,
  Warn,
  colorWithAlpha,
  handler,
  hex,
  kids,
  recordScroll,
  type RenderCtx,
} from "./render.ts"

const QUERY_KEYS = ["browserQuery", "browserRowQuery", "fileQuery", "commandQuery"] as const
type QueryKey = (typeof QUERY_KEYS)[number]
const isQueryKey = (key: string): key is QueryKey => (QUERY_KEYS as readonly string[]).includes(key)

let suppressCommandClear = 0

export function withSuppressedCommandClear(fn: () => void): void {
  suppressCommandClear += 1
  try {
    fn()
  } finally {
    suppressCommandClear -= 1
  }
}

function commandClearSuppressed(): boolean {
  return suppressCommandClear > 0
}

/** Mutate UI fields and editors together, then redraw once. */
export function applyUi(r: RenderCtx, patch: Partial<PanelUiState>): boolean {
  let changed = false
  for (const key of Object.keys(patch) as Array<keyof PanelUiState>) {
    if (isQueryKey(key as string)) continue
    const value = (patch as any)[key]
    if ((r.ui as any)[key] !== value) {
      ;(r.ui as any)[key] = value
      changed = true
    }
  }
  for (const key of QUERY_KEYS) {
    if (!(key in patch)) continue
    const value = (patch as any)[key]
    if (typeof value !== "string") continue
    if ((r.ui as any)[key] !== value) {
      ;(r.ui as any)[key] = value
      changed = true
    }
    if (key === "commandQuery") withSuppressedCommandClear(() => r.env.setQuery(key, value))
    else r.env.setQuery(key, value)
  }
  if (changed) r.env.commitUi()
  return changed
}

const commandEditorStates = new WeakMap<object, { activeUi: any }>()

/** Typing in the command search clears the program filter, like the old onInput did. */
export function wireCommandQueryEditor(r: RenderCtx): void {
  const editor = r.env.editors.commandQuery
  if (editor === undefined || editor === null) return
  const existing = commandEditorStates.get(editor)
  if (existing !== undefined) {
    existing.activeUi = r.env.activeUi
    return
  }
  const state = { activeUi: r.env.activeUi }
  commandEditorStates.set(editor, state)
  try {
    editor.Changed.Connect((_text: string) => {
      if (commandClearSuppressed()) return
      const current: any = r.env.activeUi
      if (current === undefined) return
      if (current !== state.activeUi) {
        state.activeUi = current
        return
      }
      if (current.commandProgram !== undefined) r.env.setUiField(current, "commandProgram", undefined)
    })
  } catch {
    // editor hooks are best-effort
  }
}

type LocalRevKey = "browser" | "files" | "commands"

function localRevs(r: RenderCtx): Record<string, number> {
  let table = r.ds.cache.detailsRevs as Record<string, number> | undefined
  if (table === undefined) {
    table = { browser: 0, files: 0, commands: 0 }
    r.ds.cache.detailsRevs = table
  }
  return table
}

export function localRevision(r: RenderCtx, key: LocalRevKey): number {
  return localRevs(r)[key] ?? 0
}

export function bumpLocalRevision(r: RenderCtx, key: LocalRevKey): void {
  const table = localRevs(r)
  table[key] = (table[key] ?? 0) + 1
  r.env.fire()
}

export function fieldLabel(r: RenderCtx, text: string): any {
  return ui.text(text.toUpperCase(), {
    size: 10,
    color: r.palette.textBase,
    opacity: 0.45,
    tracking: 0.4,
    noWrap: true,
  })
}

export function CountToggle(
  r: RenderCtx,
  props: {
    key?: string
    text: string
    count?: number | string
    active?: boolean
    help?: string
    onPress: () => void
  },
): any {
  return ui.row(
    {
      key: props.key,
      role: "button",
      label: props.text,
      help: props.help,
      focusable: true,
      cursor: "pointer",
      px: 7,
      py: 2,
      radius: 5,
      gap: 4,
      align: "center",
      shrink: false,
      hover: hex(r, r.palette.fill7),
      press: hex(r, r.palette.fill10),
      fill: props.active === true ? hex(r, r.palette.fill10) : undefined,
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      onPress: handler(r, props.onPress),
    },
    kids(
      ui.text(props.text, {
        size: 11,
        weight: props.active === true ? "semibold" : "regular",
        color: r.palette.textBase,
        opacity: props.active === true ? 1 : 0.55,
        noWrap: true,
      }),
      props.count !== undefined
        ? ui.text(String(props.count), {
            size: 10,
            color: r.palette.textBase,
            opacity: 0.6,
            tabular: true,
            noWrap: true,
          })
        : null,
    ),
  )
}

export type RichMode = "raw" | "md" | "json"

/** Horizontal chrome between the panel edge and the rich text viewport (panel, card, row and list padding). */
const RICH_CHROME_W = 110

function modesMap(r: RenderCtx): Map<string, RichMode> {
  const cached = r.ds.cache.richModes as Map<string, RichMode> | undefined
  if (cached !== undefined) return cached
  const map = new Map<string, RichMode>()
  r.ds.cache.richModes = map
  return map
}

export function richModeOf(r: RenderCtx, key: string): RichMode {
  return modesMap(r).get(key) ?? "raw"
}

function setRichMode(r: RenderCtx, key: string, mode: RichMode): void {
  const map = modesMap(r)
  map.delete(key)
  map.set(key, mode)
  if (map.size > 256) map.delete(map.keys().next().value as string)
  bumpLocalRevision(r, "browser")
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

export function renderRichTextBlock(
  r: RenderCtx,
  props: { text: string; label?: string; meta?: string; modeKey: string },
): any {
  const t = r.env.T
  const json = isJsonText(props.text)
  const mode = richModeOf(r, props.modeKey)
  const items: Array<{ value: string; label: string }> = [
    { value: "raw", label: t("browser.rawText") },
    { value: "md", label: t("browser.markdown") },
  ]
  if (json) items.push({ value: "json", label: t("browser.json") })
  const header = ui.row(
    { w: "full", gap: 6, align: "center", justify: "between", wrap: true },
    kids(
      fieldLabel(r, props.label ?? t("browser.content")),
      ui.row(
        { gap: 6, align: "center", shrink: false },
        kids(
          props.meta !== undefined ? Faint(r, props.meta, { size: 10, noWrap: true }) : null,
          Segment(r, {
            key: `rich-seg:${props.modeKey}`,
            items,
            value: mode,
            onChange: (value) => setRichMode(r, props.modeKey, value as RichMode),
          }),
        ),
      ),
    ),
  )
  let body: any = null
  const modeKey = `rich:${props.modeKey}:${mode}`
  const scrollProps = {
    key: `rich-scroll:${props.modeKey}`,
    w: "full",
    maxH: 260,
    scrollY: true,
    pad: 6,
    radius: 5,
    fill: hex(r, r.palette.alpha(0.05)),
    minW: 0,
    onScroll: handler(r, (event: any) => recordScroll(r, modeKey, event)),
  }
  if (mode === "md") {
    // The markdown host node only reads a numeric `w`; without it code blocks and tables lay out at 696pt.
    body = ui.col(scrollProps, [
      ui.markdown({ source: props.text, size: 11, selectable: true, w: Math.max(120, r.width - RICH_CHROME_W) }),
    ])
  } else if (mode === "json" && json) {
    // shortcut: ui.code in the host caps snippets at 2000 lines / 512 KiB and ui.text cannot wrap anywhere.
    body = ui.col(scrollProps, [ui.code({ content: props.text, language: "json", wrap: true })])
  } else {
    body = ui.col(scrollProps, [
      ui.text(props.text, {
        size: 11,
        color: r.palette.textBase,
        mono: true,
        wrap: true,
        selectable: true,
        w: "full",
        minW: 0,
      }),
    ])
  }
  return ui.col({ w: "full", gap: 4, minW: 0 }, kids(header, body))
}

function attachmentCard(r: RenderCtx, file: SurfaceFile, index: number): any {
  const bytes = file.bytes ?? (file.data !== undefined ? Math.round((file.data.length * 3) / 4) : undefined)
  const size =
    file.width !== undefined && file.height !== undefined && file.width > 0 && file.height > 0
      ? { width: file.width, height: file.height }
      : imageSizeOf(file.data, file.mime)
  const uri = file.uri
  const openable = uri !== undefined && !uri.startsWith("data:")
  const open = () => {
    if (uri === undefined) return
    try {
      if (r.env.services.Links.Open({ href: uri, exact: true })) return
    } catch {
      // fall through to the system opener
    }
    r.env.openExternal(uri)
  }
  const glyph = ui.box(
    {
      w: 42,
      h: 42,
      radius: 4,
      fill: hex(r, r.palette.fill8),
      align: "center",
      justify: "center",
      shrink: false,
    },
    [
      ui.text(extensionOf(file.name).toUpperCase(), {
        size: 10,
        weight: "semibold",
        color: r.palette.textBase,
        noWrap: true,
      }),
    ],
  )
  const image = file.mime.startsWith("image/") && typeof file.data === "string" && file.data !== ""
  const previewNode = image
    ? ui.image(
        {
          key: `attach-img:${file.name}:${index}`,
          w: 42,
          h: 42,
          radius: 4,
          fit: "cover",
          src: `data:${file.mime};base64,${file.data}`,
          placeholder: hex(r, r.palette.fill8),
          label: file.name,
        },
        glyph,
      )
    : glyph
  const meta = [file.mime]
  const bytesText = bytesLabel(bytes)
  if (bytesText !== undefined) meta.push(bytesText)
  if (size !== undefined) meta.push(`${size.width}×${size.height}`)
  return ui.row(
    {
      key: `attach:${file.name}:${index}`,
      gap: 6,
      align: "center",
      pad: 4,
      px: 6,
      radius: 6,
      border: hex(r, r.palette.borderSoft),
      borderWidth: 1,
      minW: 0,
      shrink: true,
      role: openable ? "button" : undefined,
      label: file.name,
      focusable: openable,
      help: file.description ?? file.uri ?? file.name,
      onPress: openable ? handler(r, open) : undefined,
      hover: openable ? hex(r, r.palette.fill7) : undefined,
      cursor: openable ? "pointer" : "default",
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
    },
    kids(
      previewNode,
      ui.col(
        { gap: 1, minW: 0, shrink: true },
        kids(
          ui.text(file.name, {
            size: 12,
            color: r.palette.textBase,
            truncate: true,
            maxW: 220,
          }),
          ui.text(meta.join(" · "), {
            size: 10,
            color: r.palette.textBase,
            opacity: 0.45,
            truncate: true,
            maxW: 220,
          }),
        ),
      ),
    ),
  )
}

export function renderAttachmentCards(r: RenderCtx, files: readonly SurfaceFile[]): any {
  if (files.length === 0) return null
  return ui.col(
    { w: "full", gap: 4, minW: 0 },
    kids(
      fieldLabel(r, r.env.T("browser.attachments", { count: String(files.length) })),
      ui.row(
        { w: "full", gap: 6, align: "center", wrap: true },
        files.map((file, index) => attachmentCard(r, file, index)),
      ),
    ),
  )
}

function rawOpenSetOf(r: RenderCtx): Set<string> {
  let set = r.ds.cache.browserRawOpen as Set<string> | undefined
  if (set === undefined) {
    set = new Set<string>()
    r.ds.cache.browserRawOpen = set
  }
  return set
}

function lineCount(text: string | undefined): number {
  return text ? text.split("\n").length : 0
}

export function renderBrowserRow(
  r: RenderCtx,
  props: {
    row: BrowserRow
    category: Category
    showCategory: boolean
    focused: boolean
    expanded: boolean
    mounted?: boolean
    detailStatus?: "ready" | "pending" | "failed" | "idle"
    onToggle: () => void
    onRetryDetail?: () => void
  },
): any {
  const t = r.env.T
  const row = props.row
  const failed = row.status === "error" || row.status === "failed"
  const status =
    row.status === undefined
      ? undefined
      : row.status === "completed"
        ? t("browser.status.ok")
        : row.status === "error" || row.status === "failed"
          ? t("browser.status.error")
          : row.status
  const open = props.expanded

  const header = ui.row(
    {
      key: `browser-head:${row.id}`,
      w: "full",
      gap: 6,
      align: "center",
      minW: 0,
      px: 2,
      py: 1,
      radius: 4,
      role: "button",
      label: row.name,
      focusable: true,
      hover: hex(r, r.palette.fill7),
      press: hex(r, r.palette.fill10),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      cursor: "pointer",
      onPress: handler(r, props.onToggle),
    },
    kids(
      failed ? Dot(r, r.palette.bad) : null,
      props.showCategory ? Dot(r, CATEGORY_COLOR[props.category]) : null,
      ui.text(row.name, {
        size: 12,
        color: r.palette.textBase,
        truncate: true,
        maxW: 180,
        shrink: false,
      }),
      row.kind === "toolSchema" && row.source
        ? ui.row(
            {
              key: `browser-source:${row.id}`,
              gap: 0,
              px: 4,
              py: 0,
              radius: 3,
              fill: hex(r, r.palette.fill8),
              shrink: false,
              help: t("browser.source"),
            },
            [ui.text(row.source, { size: 9, color: r.palette.textBase, opacity: 0.8, noWrap: true })],
          )
        : null,
      ui.text(row.preview, {
        size: 12,
        color: r.palette.textBase,
        opacity: 0.55,
        truncate: true,
        grow: 1,
        minW: 0,
      }),
      row.turn !== undefined || row.at !== undefined
        ? ui.text(row.turn !== undefined ? `T${row.turn} S${row.step ?? "?"}` : clock(row.at), {
            size: 10,
            color: r.palette.textBase,
            opacity: 0.35,
            tabular: true,
            noWrap: true,
            shrink: false,
          })
        : null,
      ui.text(`≈${fmt(row.tokens)}`, {
        size: 10,
        color: r.palette.textBase,
        opacity: 0.4,
        tabular: true,
        noWrap: true,
        shrink: false,
      }),
    ),
  )

  let body: any = null
  if (open || props.mounted === true) {
    const children: any[] = []
    if (open && props.detailStatus === "failed") {
      children.push(ErrorNotice(r, { key: `browser-detail-error:${row.id}`, text: t("loadFailed"), onRetry: props.onRetryDetail }))
    } else if (open && (props.detailStatus === "pending" || props.detailStatus === "idle")) {
      children.push(Muted(r, t("loading"), { size: 11 }))
    }
    if (row.kind !== "toolSchema" && status !== undefined) {
      children.push(
        ui.text(status, {
          size: 11,
          color: failed ? hex(r, r.palette.bad) : r.palette.textBase,
          opacity: failed ? 1 : 0.45,
          noWrap: true,
        }),
      )
    }
    if (row.kind === "toolSchema") {
      if (row.description !== undefined && row.description !== "") {
        children.push(Muted(r, row.description, { size: 12 }))
      }
      const params = schemaParams(row.schema)
      if (params.length > 0) {
        children.push(fieldLabel(r, t("browser.params")))
        children.push(
          ui.col(
            { w: "full", gap: 2, minW: 0 },
            params.map((param) =>
              ui.row(
                { key: `param:${row.id}:${param.name}`, w: "full", gap: 6, align: "center", wrap: true, minW: 0 },
                kids(
                  ui.text(param.name, {
                    size: 11,
                    weight: "semibold",
                    mono: true,
                    color: r.palette.textBase,
                    noWrap: true,
                  }),
                  ui.text(`${param.type}${param.required ? " · required" : ""}`, {
                    size: 11,
                    color: r.palette.textBase,
                    opacity: 0.55,
                    noWrap: true,
                  }),
                  param.description !== undefined
                    ? ui.text(param.description, {
                        size: 11,
                        color: r.palette.textBase,
                        opacity: 0.6,
                        wrap: true,
                        grow: 1,
                        shrink: true,
                        minW: 0,
                      })
                    : null,
                ),
              ),
            ),
          ),
        )
      } else {
        children.push(Faint(r, t("browser.noParams"), { size: 11 }))
      }
      const rawOpen = rawOpenSetOf(r).has(row.id)
      children.push(
        ui.collapsible(
          {
            key: `browser-raw:${row.id}`,
            title: t("browser.raw"),
            open: rawOpen,
            onToggle: handler(r, (event: any) => {
              const set = rawOpenSetOf(r)
              const next = typeof event?.open === "boolean" ? event.open : !set.has(row.id)
              if (next) set.add(row.id)
              else set.delete(row.id)
              if (set.size > 128) set.delete(set.values().next().value as string)
              bumpLocalRevision(r, "browser")
            }),
            arrow: "start",
            ghost: true,
            size: "small",
          },
          [Pre(r, { key: `browser-schema:${row.id}`, text: row.schema ?? "", maxH: 260 })],
        ),
      )
    }
    if (row.kind !== "toolSchema" && row.text !== undefined && row.text !== "") {
      children.push(
        renderRichTextBlock(r, {
          text: row.text,
          modeKey: `${row.id}:text`,
        }),
      )
    }
    if ((row.kind === "toolCall" || row.kind === "toolResult") && row.input !== undefined) {
      children.push(fieldLabel(r, t("browser.args")))
      children.push(Pre(r, { key: `browser-input:${row.id}`, text: row.input, maxH: 260 }))
    }
    if (row.kind === "toolResult" && row.output !== undefined) {
      children.push(
        renderRichTextBlock(r, {
          text: row.output,
          label: t("browser.result"),
          meta: t("browser.lines", { count: String(lineCount(row.output)) }),
          modeKey: `${row.id}:output`,
        }),
      )
    }
    if (row.truncated === true) {
      children.push(Warn(r, t("browser.truncated"), { size: 11 }))
    }
    if (row.files !== undefined && row.files.length > 0) {
      children.push(renderAttachmentCards(r, row.files))
    }
    body = ui.col(
      {
        key: `browser-body:${row.id}`,
        w: "full",
        gap: open ? 4 : 0,
        pt: open ? 4 : 0,
        minW: 0,
        ...(open ? {} : { h: 0, maxH: 0, clip: true, disabled: true, opacity: 0 }),
      },
      kids(...children),
    )
  }

  return ui.col(
    {
      key: `browser-row:${row.id}`,
      w: "full",
      gap: 0,
      pad: 4,
      px: 7,
      radius: 6,
      border: props.focused ? colorWithAlpha(r, r.palette.accent, 0.6) : hex(r, r.palette.borderSoft),
      borderWidth: 1,
      outline: props.focused ? colorWithAlpha(r, r.palette.accent, 0.3) : undefined,
      outlineWidth: props.focused ? 1 : undefined,
      fill: props.focused ? colorWithAlpha(r, r.palette.accent, 0.08) : undefined,
      minW: 0,
    },
    kids(header, body),
  )
}
