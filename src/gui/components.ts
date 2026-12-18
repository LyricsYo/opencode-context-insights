import type { BaseData } from "./base.ts"
import type { Controller } from "./controller.ts"
import { LIST_PAGE } from "./paging.ts"
import { SECTION_SCROLL_MAX } from "./styleMetrics.ts"
import type { Translate } from "./milestoneText.ts"
import type { SessionStore } from "./store.ts"
import type { ThemePalette } from "./ui.ts"
import type { Editor, UiEvent, UiModule, UiNode, View } from "./rune.ts"

export interface RenderContext {
  readonly ui: UiModule
  readonly view: View
  readonly controller: Controller
  readonly store: SessionStore
  readonly base: BaseData
  readonly palette: ThemePalette
  readonly t: Translate
  readonly width: number
  readonly height: number
  readonly active: boolean
}

function hslToHex(value: string): string | undefined {
  const match = /^hsl\(\s*([\d.]+)(?:deg)?[ ,]+([\d.]+)%[ ,]+([\d.]+)%\s*\)$/i.exec(value.trim())
  if (match === null) return undefined
  const h = ((Number(match[1]) % 360) + 360) % 360 / 360
  const s = Math.min(1, Math.max(0, Number(match[2]) / 100))
  const l = Math.min(1, Math.max(0, Number(match[3]) / 100))
  const hue = (p: number, q: number, t: number) => {
    let v = t
    if (v < 0) v += 1
    if (v > 1) v -= 1
    if (v < 1 / 6) return p + (q - p) * 6 * v
    if (v < 1 / 2) return q
    if (v < 2 / 3) return p + (q - p) * (2 / 3 - v) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const toHex = (x: number) => Math.round(x * 255).toString(16).padStart(2, "0")
  return `#${toHex(hue(p, q, h + 1 / 3))}${toHex(hue(p, q, h))}${toHex(hue(p, q, h - 1 / 3))}`
}

export function color(ui: UiModule, value: string): any {
  if (value.startsWith("#")) return ui.hex(value)
  const hex = hslToHex(value)
  return hex === undefined ? value : ui.hex(hex)
}

export function dot(ui: UiModule, value: string, size = 8): UiNode {
  return ui.box({ w: size, h: size, radius: size / 2, fill: color(ui, value), shrink: false })
}

export function muted(ctx: RenderContext, text: string, tone?: string): UiNode {
  return ctx.ui.text(text, { size: 10, color: tone ?? "text-faint", wrap: true, w: "full", minW: 0, shrink: true })
}

export function card(ctx: RenderContext, key: string, children: UiNode[], props: Record<string, unknown> = {}): UiNode {
  return ctx.ui.frame(
    {
      key,
      w: "full",
      fill: "surface-1",
      border: "border-weak",
      borderWidth: 1,
      radius: 8,
      pad: 12,
      gap: 8,
      ...props,
    },
    children,
  )
}

export function section(
  ctx: RenderContext,
  opts: {
    key: string
    title: string
    hint?: string
    actions?: UiNode[]
    toolbar?: UiNode
    children: UiNode[]
    scroll?: boolean
    maxHeight?: number
    onScroll?: (event: UiEvent) => void
    gap?: number
  },
): UiNode {
  const { ui } = ctx
  const headerChildren: UiNode[] = [
    ui.text(opts.title, { size: 12, weight: "semibold", color: "text-strong", noWrap: true }),
  ]
  if (opts.hint !== undefined && opts.hint !== "") {
    headerChildren.push(ui.text(opts.hint, { size: 10, color: "text-faint", truncate: true, grow: 1, minW: 0, shrink: true }))
  } else {
    headerChildren.push(ui.spacer({ grow: 1 }))
  }
  if (opts.actions !== undefined && opts.actions.length > 0) {
    headerChildren.push(ui.row({ align: "center", gap: 4, shrink: false }, opts.actions))
  }
  const body: UiNode[] = []
  if (opts.toolbar !== undefined) body.push(opts.toolbar)
  if (opts.scroll) {
    body.push(
      ui.col(
        {
          w: "full",
          maxH: opts.maxHeight ?? SECTION_SCROLL_MAX,
          scrollY: true,
          gap: opts.gap ?? 6,
          minH: 0,
          onScroll: opts.onScroll,
        },
        opts.children,
      ),
    )
  } else {
    body.push(ui.col({ w: "full", gap: opts.gap ?? 6, minW: 0 }, opts.children))
  }
  return card(ctx, opts.key, [ui.row({ w: "full", align: "center", gap: 8, minW: 0 }, headerChildren), ...body], {
    label: opts.title,
  })
}

export function stat(
  ctx: RenderContext,
  props: { label: string; value: string; hint?: string; color?: string },
): UiNode {
  const { ui } = ctx
  const labelRow: UiNode[] = []
  if (props.color !== undefined) labelRow.push(dot(ui, props.color, 6))
  labelRow.push(ui.text(props.label, { size: 10, color: "text-faint", noWrap: true, truncate: true }))
  const children: UiNode[] = [
    ui.row({ align: "center", gap: 4, minW: 0 }, labelRow),
    ui.text(props.value, { size: 14, weight: "semibold", color: "text-strong", tabular: true, noWrap: true }),
  ]
  if (props.hint !== undefined && props.hint !== "") {
    children.push(ui.text(props.hint, { size: 10, color: "text-faint", wrap: true }))
  }
  return ui.col({ minW: 0, gap: 1, grow: 1 }, children)
}

export function statGrid(ctx: RenderContext, children: UiNode[], cols = 4): UiNode {
  const { ui } = ctx
  return ui.box({ w: "full", cols, gap: 8 }, children)
}

export function chip(ctx: RenderContext, opts: { name?: string; value?: string; color?: string; title?: string; children?: UiNode[] }): UiNode {
  const { ui } = ctx
  const children: UiNode[] = []
  if (opts.color !== undefined) children.push(dot(ui, opts.color, 6))
  if (opts.name !== undefined) children.push(ui.text(opts.name, { size: 10, color: "text-faint", noWrap: true }))
  if (opts.value !== undefined) children.push(ui.text(opts.value, { size: 10, color: "text-weak", tabular: true, noWrap: true }))
  if (opts.children !== undefined) children.push(...opts.children)
  return ui.row(
    {
      align: "center",
      gap: 3,
      px: 6,
      py: 2,
      radius: 4,
      fill: "surface-2",
      minW: 0,
      shrink: true,
      help: opts.title,
    },
    children,
  )
}

export function chipRow(ctx: RenderContext, children: UiNode[], props: Record<string, unknown> = {}): UiNode {
  return ctx.ui.row({ w: "full", gap: 4, wrap: true, align: "center", ...props }, children)
}

export function toggleButton(
  ctx: RenderContext,
  label: string,
  active: boolean,
  onPress: () => void,
  options: { title?: string; disabled?: boolean; key?: string } = {},
): UiNode {
  return ctx.ui.button({
    key: options.key,
    text: label,
    size: "small",
    variant: active ? "secondary" : "ghost",
    pressed: active,
    disabled: options.disabled,
    help: options.title,
    onPress: () => onPress(),
  })
}

export function segment(ctx: RenderContext, items: Array<{ id: string; label: string; active: boolean; onPress: () => void; title?: string; disabled?: boolean }>): UiNode {
  return ctx.ui.row(
    { align: "center", gap: 2, pad: 2, radius: 6, fill: "surface-2", shrink: false },
    items.map((item) =>
      toggleButton(ctx, item.label, item.active, item.onPress, {
        key: item.id,
        title: item.title,
        disabled: item.disabled,
      }),
    ),
  )
}

export function toolbar(ctx: RenderContext, children: UiNode[], props: Record<string, unknown> = {}): UiNode {
  return ctx.ui.row({ w: "full", align: "center", gap: 6, wrap: true, minW: 0, ...props }, children)
}

export function searchField(ctx: RenderContext, name: "browserQuery" | "browserRowQuery" | "fileQuery" | "commandQuery", placeholder: string): UiNode {
  const editor: Editor = ctx.controller.editor(name)
  const text = editor.Text()
  return ctx.ui.field({
    editor,
    placeholder,
    variant: "filter",
    clearable: text !== "",
    grow: 1,
    minW: 110,
    maxW: 260,
  })
}

/** Grow a paged list when its scroll container nears the end. */
export function growOnScroll(event: UiEvent, shown: number, total: number, grow: (next: number) => void): void {
  if (shown >= total) return
  let nearEnd = false
  if (typeof event.y === "number" && typeof event.maxY === "number") {
    nearEnd = event.y >= event.maxY - 24
  } else if (typeof event.fy === "number") {
    nearEnd = event.fy >= 0.97
  }
  if (nearEnd) grow(Math.min(total, shown + LIST_PAGE))
}

export function progressBar(ctx: RenderContext, segments: Array<{ value: number; color: string; title?: string; onPress?: () => void }>, height = 8): UiNode {
  const { ui } = ctx
  const visible = segments.filter((segment) => segment.value > 0)
  return ui.row(
    { w: "full", h: height, radius: height / 2, fill: "surface-2", clip: height / 2, gap: 1, align: "stretch" },
    visible.map((segment, index) =>
      ui.box({
        key: `seg-${index}`,
        grow: segment.value,
        minW: 1.5,
        h: "full",
        fill: color(ui, segment.color),
        help: segment.title,
        onPress: segment.onPress,
        role: segment.onPress === undefined ? undefined : "button",
        focusable: segment.onPress !== undefined,
        hover: segment.onPress === undefined ? undefined : "surface-hover",
      }),
    ),
  )
}

export function flagGlyph(ctx: RenderContext, glyph: string, colorValue: string, size = 11): UiNode {
  return ctx.ui.text(glyph, { size, color: color(ctx.ui, colorValue), noWrap: true, shrink: false })
}

export function sectionHeaderRow(ctx: RenderContext, children: UiNode[]): UiNode {
  return ctx.ui.row({ w: "full", align: "center", gap: 6, minW: 0 }, children)
}

export function scrollArea(ctx: RenderContext, key: string, children: UiNode[], onScroll?: (event: UiEvent) => void, maxH = SECTION_SCROLL_MAX): UiNode {
  return ctx.ui.col({ key, w: "full", maxH, scrollY: true, gap: 6, minH: 0, onScroll }, children)
}

export function fleetAvatar(ctx: RenderContext, title: string, hue: string, size = 18): UiNode {
  const initials = (() => {
    const clean = title.trim()
    if (clean === "") return "?"
    if (/[\u3400-\u9fff]/.test(clean)) return clean.slice(0, 1)
    const words = clean.split(/\s+/).filter(Boolean)
    return words.slice(0, 2).map((word) => word.charAt(0).toUpperCase()).join("")
  })()
  return ctx.ui.box(
    { w: size, h: size, radius: size / 2, fill: color(ctx.ui, hue), center: true, shrink: false },
    [ctx.ui.text(initials, { size: Math.max(8, Math.floor(size * 0.48)), weight: "semibold", color: ctx.ui.hex("#ffffff"), noWrap: true })],
  )
}
