import { ui } from "./host.ts"
import type { Env } from "./env.ts"
import { parseHex, toHex, type Palette } from "./palette.ts"
import type { PanelUiState, PanelView } from "./panelSupport.ts"
import type { Dataset } from "./state.ts"

export interface RenderCtx {
  readonly env: Env
  readonly view: any
  readonly props: any
  readonly sessionId: string
  readonly serverId: string
  readonly directory: string
  readonly ui: PanelUiState
  readonly palette: Palette
  readonly width: number
  readonly height: number
  readonly dark: boolean
  readonly reducedMotion: boolean
  readonly ds: Dataset
}

export type Child = any

/** Flatten nested arrays and drop holes so `ui.*` children stay a flat list. */
export function kids(...items: any[]): any[] {
  const out: any[] = []
  const push = (item: any) => {
    if (item === null || item === undefined || item === false || item === true) return
    if (Array.isArray(item)) {
      for (const child of item) push(child)
      return
    }
    out.push(item)
  }
  for (const item of items) push(item)
  return out
}

export function handler(r: RenderCtx, fn: (event?: any) => void): any {
  return r.view.Handler(fn)
}

/** Record a nested scroll container's last offset in panel memory. Rune cannot restore native scrollers programmatically. */
export function recordScroll(r: RenderCtx, key: string, event: any): void {
  const top = Number(event?.y)
  if (!Number.isFinite(top)) return
  const left = Number(event?.x)
  const memory = r.env.memory(r.sessionId)
  const next = { top: Math.max(0, top), left: Number.isFinite(left) ? Math.max(0, left) : 0 }
  const prev = memory.sections.get(key)
  if (prev !== undefined && prev.top === next.top && prev.left === next.left) return
  memory.sections.delete(key)
  memory.sections.set(key, next)
  if (memory.sections.size > 256) memory.sections.delete(memory.sections.keys().next().value as string)
}

/** Record the active tab's main panel scroll offset for hot-state snapshots. */
export function recordViewScroll(r: RenderCtx, view: PanelView, event: any): void {
  const top = Number(event?.y)
  if (!Number.isFinite(top)) return
  r.env.memory(r.sessionId).scroll.set(view, Math.max(0, top))
}

/** Ask the Details tab's Browser marker to scroll into view on its next build. `below` is for callers above the Browser section. */
export function requestBrowserJump(r: RenderCtx, below = false): void {
  r.ds.cache.detailsJump = true
  r.ds.cache.detailsJumpBelow = below
  r.ds.cache.detailsJumpGen = (Number(r.ds.cache.detailsJumpGen) || 0) + 1
}

export function alphaOf(r: RenderCtx, pct: number): string {
  return ui.hex(r.palette.alpha(pct))
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/
const HSL_COLOR_RE = /^hsl\(\s*(-?[\d.]+)[,\s]+([\d.]+)%[,\s]+([\d.]+)%\s*\)$/i

/** Normalize CSS colors (hex or hsl) to the #RRGGBB / #RRGGBBAA form `ui.hex` requires. */
export function cssHex(color: string): string {
  const trimmed = color.trim()
  if (HEX_COLOR_RE.test(trimmed)) return trimmed
  const hsl = HSL_COLOR_RE.exec(trimmed)
  if (hsl === null) return toHex({ ...parseHex(trimmed), a: 255 })
  const h = (((Number(hsl[1]) % 360) + 360) % 360) / 360
  const s = Number(hsl[2]) / 100
  const l = Number(hsl[3]) / 100
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const hue = (t0: number): number => {
    let t = t0
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const channel = (value: number): string =>
    Math.max(0, Math.min(255, Math.round(value * 255))).toString(16).padStart(2, "0")
  if (s === 0) {
    const gray = channel(l)
    return `#${gray}${gray}${gray}`
  }
  return `#${channel(hue(h + 1 / 3))}${channel(hue(h))}${channel(hue(h - 1 / 3))}`
}

export function hex(_r: RenderCtx, color: string): any {
  return ui.hex(cssHex(color))
}

export function colorWithAlpha(r: RenderCtx, color: string, pct: number): any {
  return ui.hex(r.palette.colorAlpha(color, pct))
}

export function Card(r: RenderCtx, props: { key?: string; pad?: number; gap?: number }, ...children: any[]): any {
  return ui.frame(
    {
      key: props.key,
      w: "full",
      pad: props.pad ?? 10,
      px: 12,
      gap: props.gap ?? 8,
      radius: 8,
      border: hex(r, r.palette.borderSoft),
      borderWidth: 1,
      color: r.palette.textBase,
    },
    kids(...children),
  )
}

export function Section(
  r: RenderCtx,
  props: { title: string; hint?: string; actions?: any[]; toolbar?: any[]; scroll?: boolean; maxH?: number; onScroll?: any; key?: string },
  ...children: any[]
): any {
  const header = ui.row(
    { w: "full", gap: 8, align: "center", wrap: true },
    kids(
      ui.text(props.title.toUpperCase(), {
        size: 11,
        weight: "semibold",
        tracking: 0.44,
        color: r.palette.textBase,
        opacity: 0.72,
      }),
      props.hint !== undefined || (props.actions !== undefined && props.actions.length > 0) ? ui.spacer() : null,
      props.hint !== undefined
        ? ui.text(props.hint, { size: 11, color: r.palette.textBase, opacity: 0.48, noWrap: true, shrink: false })
        : null,
      ...(props.actions ?? []),
    ),
  )
  const body = props.scroll === true
    ? ui.col(
        { w: "full", gap: 2, maxH: props.maxH ?? 420, scrollY: true, onScroll: props.onScroll },
        kids(...children),
      )
    : kids(...children)
  return Card(
    r,
    { key: props.key },
    header,
    ...(props.toolbar !== undefined && props.toolbar.length > 0 ? [ui.row({ w: "full", gap: 6, align: "center", wrap: true }, kids(...props.toolbar))] : []),
    ...(Array.isArray(body) ? body : [body]),
  )
}

export function Dot(r: RenderCtx, color: string, size = 8): any {
  return ui.box({ w: size, h: size, radius: 2, fill: hex(r, color), shrink: false })
}

export function Muted(r: RenderCtx, text: string, extra?: any): any {
  return ui.text(text, { size: 12, color: r.palette.textBase, opacity: 0.62, wrap: true, ...(extra ?? {}) })
}

export function Faint(r: RenderCtx, text: string, extra?: any): any {
  return ui.text(text, { size: 11, color: r.palette.textBase, opacity: 0.45, ...(extra ?? {}) })
}

export function Good(r: RenderCtx, text: string, extra?: any): any {
  return ui.text(text, { size: 12, color: hex(r, r.palette.good), ...(extra ?? {}) })
}

export function Bad(r: RenderCtx, text: string, extra?: any): any {
  return ui.text(text, { size: 12, color: hex(r, r.palette.bad), ...(extra ?? {}) })
}

export function Warn(r: RenderCtx, text: string, extra?: any): any {
  return ui.text(text, { size: 12, color: hex(r, r.palette.warn), ...(extra ?? {}) })
}

export function Accent(r: RenderCtx, text: string, extra?: any): any {
  return ui.text(text, { size: 12, color: hex(r, r.palette.accent), ...(extra ?? {}) })
}

/** Inline failure notice with an optional Retry button. */
export function ErrorNotice(
  r: RenderCtx,
  props: { key?: string; text: string; onRetry?: () => void; retryLabel?: string },
): any {
  return ui.row(
    { key: props.key, w: "full", gap: 6, align: "center", wrap: true, minW: 0 },
    kids(
      ui.text(props.text, {
        size: 11,
        color: hex(r, r.palette.bad),
        wrap: true,
        grow: 1,
        minW: 0,
      }),
      props.onRetry !== undefined
        ? PressButton(r, {
            key: props.key !== undefined ? `${props.key}:retry` : undefined,
            text: props.retryLabel ?? r.env.T("retry"),
            onPress: props.onRetry,
            px: 6,
            py: 1,
            size: 10,
          })
        : null,
    ),
  )
}

export function Stat(r: RenderCtx, props: { label: string; value: string; hint?: string; color?: string }): any {
  return ui.col(
    { gap: 1, minW: 0, grow: 1 },
    kids(
      ui.row(
        { gap: 4, align: "center" },
        kids(
          props.color !== undefined ? Dot(r, props.color) : null,
          ui.text(props.label, { size: 11, color: r.palette.textBase, opacity: 0.45, noWrap: true }),
        ),
      ),
      ui.text(props.value, { size: 13, weight: "semibold", color: r.palette.textBase, tabular: true }),
      props.hint !== undefined
        ? ui.text(props.hint, { size: 11, color: r.palette.textBase, opacity: 0.45, wrap: true })
        : null,
    ),
  )
}

export function Chip(r: RenderCtx, props: { key?: string; name?: string; value?: string; color?: string; border?: string }): any {
  return ui.row(
    {
      key: props.key,
      gap: 5,
      px: 8,
      py: 2,
      radius: 999,
      fill: hex(r, r.palette.fill7),
      align: "center",
      shrink: false,
      border: props.border !== undefined ? hex(r, props.border) : undefined,
      borderWidth: props.border !== undefined ? 1 : undefined,
    },
    kids(
      props.color !== undefined ? Dot(r, props.color, 6) : null,
      props.name !== undefined
        ? ui.text(props.name, { size: 11, color: props.border ?? r.palette.textBase, opacity: props.border !== undefined ? 1 : 0.68, noWrap: true })
        : null,
      props.value !== undefined
        ? ui.text(props.value, { size: 11, weight: "semibold", color: props.border ?? r.palette.textBase, tabular: true, noWrap: true })
        : null,
    ),
  )
}

export function ChipRow(r: RenderCtx, chips: any[], key?: string): any {
  void r
  return ui.row({ key, w: "full", gap: 6, align: "center", wrap: true }, kids(...chips))
}

/** A pressable text toggle/segment button (the host segmented control is icon-only). */
export function PressButton(
  r: RenderCtx,
  props: {
    key?: string
    text: string
    active?: boolean
    disabled?: boolean
    help?: string
    color?: string
    onPress?: (event: any) => void
    size?: number
    weight?: any
    px?: number
    py?: number
  },
): any {
  return ui.row(
    {
      key: props.key,
      role: "button",
      label: props.text,
      help: props.help,
      focusable: props.disabled !== true && props.onPress !== undefined,
      px: props.px ?? 8,
      py: props.py ?? 2,
      radius: 5,
      align: "center",
      justify: "center",
      hover: hex(r, r.palette.fill7),
      press: hex(r, r.palette.fill10),
      fill: props.active === true ? hex(r, r.palette.fill10) : undefined,
      opacity: props.disabled === true ? 0.35 : 1,
      disabled: props.disabled === true,
      cursor: props.disabled === true ? "default" : "pointer",
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      onPress: props.onPress !== undefined ? handler(r, props.onPress) : undefined,
    },
    kids(
      ui.text(props.text, {
        size: props.size ?? 11,
        weight: props.weight ?? (props.active === true ? "semibold" : "regular"),
        color: props.color !== undefined ? hex(r, props.color) : r.palette.textBase,
        opacity: props.active === true || props.color !== undefined ? 1 : 0.6,
        noWrap: true,
      }),
    ),
  )
}

export function Segment(
  r: RenderCtx,
  props: { key?: string; items: Array<{ value: string; label: string; help?: string }>; value: string; onChange: (value: string) => void },
): any {
  return ui.row(
    {
      key: props.key,
      gap: 2,
      pad: 1,
      radius: 6,
      border: hex(r, r.palette.alpha(0.14)),
      borderWidth: 1,
      fill: hex(r, r.palette.alpha(0.05)),
      align: "center",
    },
    props.items.map((item) =>
      PressButton(r, {
        key: `${props.key ?? "seg"}:${item.value}`,
        text: item.label,
        help: item.help,
        active: props.value === item.value,
        onPress: () => props.onChange(item.value),
        px: 8,
        py: 2,
      }),
    ),
  )
}

export function ToggleButton(
  r: RenderCtx,
  props: { text: string; active?: boolean; help?: string; onPress: () => void; disabled?: boolean },
): any {
  return PressButton(r, {
    text: props.text,
    active: props.active,
    help: props.help,
    disabled: props.disabled,
    onPress: props.onPress,
    py: 2,
    px: 7,
  })
}

export function StackedBar(
  r: RenderCtx,
  props: { segments: Array<{ key: string; value: number; color: string; help?: string; onPress?: () => void }>; height?: number; background?: string },
): any {
  const total = props.segments.reduce((sum, seg) => sum + Math.max(0, seg.value), 0)
  if (total <= 0) {
    return ui.box({ w: "full", h: props.height ?? 10, radius: 5, fill: hex(r, props.background ?? r.palette.alpha(0.08)) })
  }
  const children = props.segments
    .filter((seg) => seg.value > 0)
    .map((seg) => {
      const pct = `${Math.max(0, (seg.value / total) * 100)}%` as any
      return ui.box(
        {
          key: seg.key,
          w: pct,
          h: props.height ?? 10,
          fill: hex(r, seg.color),
          minW: 2,
          help: seg.help,
          role: seg.onPress !== undefined ? "button" : undefined,
          label: seg.help,
          focusable: seg.onPress !== undefined,
          cursor: seg.onPress !== undefined ? "pointer" : undefined,
          hover: seg.onPress !== undefined ? hex(r, r.palette.fill22) : undefined,
          onPress: seg.onPress !== undefined ? handler(r, seg.onPress) : undefined,
        },
        [],
      )
    })
  return ui.row(
    {
      w: "full",
      h: props.height ?? 10,
      radius: 5,
      fill: hex(r, props.background ?? r.palette.alpha(0.08)),
      clip: 5,
      gap: 0,
      align: "center",
    },
    children,
  )
}

// shortcut: ui.text word-wraps but has no wrap-anywhere prop, so an unbroken token wider than the viewport still clips.
export function Pre(r: RenderCtx, props: { text: string; maxH?: number; mono?: boolean; selectable?: boolean; key?: string }): any {
  return ui.col(
    {
      key: props.key,
      w: "full",
      maxH: props.maxH ?? 260,
      scrollY: true,
      radius: 5,
      fill: hex(r, r.palette.alpha(0.05)),
      pad: 6,
      minW: 0,
      onScroll:
        props.key !== undefined
          ? handler(r, (event: any) => recordScroll(r, `pre:${props.key}`, event))
          : undefined,
    },
    [
      ui.text(props.text, {
        size: 11,
        color: r.palette.textBase,
        mono: props.mono !== false,
        wrap: true,
        selectable: props.selectable !== false,
        w: "full",
        minW: 0,
      }),
    ],
  )
}

export function SearchField(r: RenderCtx, props: { editor: any; placeholder: string; key?: string }): any {
  void r
  return ui.field({
    key: props.key,
    editor: props.editor,
    placeholder: props.placeholder,
    size: "small",
    icon: "search",
    clearable: true,
  })
}

export function SelectControl(
  r: RenderCtx,
  props: { value: string; options: Array<{ value: string; label: string }>; onChange: (value: string) => void; placeholder?: string; disabled?: boolean; key?: string; w?: any; maxW?: number; label?: string },
): any {
  return ui.select({
    key: props.key,
    value: props.value,
    options: props.options,
    placeholder: props.placeholder,
    disabled: props.disabled,
    cursor: props.disabled === true ? "default" : "pointer",
    label: props.label,
    w: props.w,
    maxW: props.maxW,
    onChange: handler(r, (event: any) => {
      if (typeof event?.value === "string") props.onChange(event.value)
    }),
  })
}

export function ScrollList(
  r: RenderCtx,
  props: { key?: string; maxH?: number; onScroll?: (event: any) => void; gap?: number; scrollX?: boolean },
  ...children: any[]
): any {
  const key = props.key
  return ui.col(
    {
      key,
      w: "full",
      maxH: props.maxH ?? 420,
      scrollY: true,
      scrollX: props.scrollX === true,
      onScroll:
        props.onScroll !== undefined || key !== undefined
          ? handler(r, (event: any) => {
              if (key !== undefined) recordScroll(r, key, event)
              props.onScroll?.(event)
            })
          : undefined,
      gap: props.gap ?? 2,
    },
    kids(...children),
  )
}

export function rowText(r: RenderCtx, left: any, right: any, key?: string): any {
  void r
  return ui.row(
    { key, w: "full", gap: 8, align: "end", minW: 0 },
    kids(left, ui.spacer(), right),
  )
}

export type { PanelView }
