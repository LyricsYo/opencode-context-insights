import { ui } from "./host.ts"
import { Dot, PressButton, handler, hex, kids, type RenderCtx } from "./render.ts"
import { fleetInitials } from "./fleetModel.ts"

export function fleetAvatar(r: RenderCtx, title: string, hue: string, size = 16): any {
  return ui.box(
    {
      key: "avatar",
      w: size,
      h: size,
      radius: size / 2,
      fill: hex(r, hue),
      align: "center",
      justify: "center",
      shrink: false,
    },
    [ui.text(fleetInitials(title), { size: size >= 16 ? 8 : 7, weight: "bold", color: hex(r, "#ffffff"), noWrap: true, lineHeight: (size >= 16 ? 8 : 7) * 1.45 })],
  )
}

export function fleetBadge(
  r: RenderCtx,
  text: string,
  options?: { color?: string; fill?: string; help?: string },
): any {
  const color = options?.color !== undefined ? hex(r, options.color) : r.palette.textBase
  const fill = options?.fill !== undefined ? hex(r, options.fill) : hex(r, r.palette.alpha(0.1))
  return ui.box(
    {
      px: 4,
      radius: 3,
      align: "center",
      justify: "center",
      shrink: false,
      fill,
      help: options?.help,
      opacity: 0.75,
    },
    [ui.text(text, { size: 9, color, noWrap: true, lineHeight: 13.05 })],
  )
}

export function fleetChip(
  r: RenderCtx,
  props: {
    key?: string
    name?: string
    value?: string
    text?: string
    dot?: string
    color?: string
    help?: string
    border?: string
  },
): any {
  const color = props.color !== undefined ? hex(r, props.color) : r.palette.textBase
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
      help: props.help,
      border: props.border !== undefined ? hex(r, props.border) : undefined,
      borderWidth: props.border !== undefined ? 1 : undefined,
    },
    kids(
      props.dot !== undefined ? Dot(r, props.dot, 8) : null,
      props.name !== undefined
        ? ui.text(props.name, {
            size: 11,
            color,
            opacity: 0.68,
            noWrap: true,
            lineHeight: 15.95,
          })
        : null,
      props.value !== undefined
        ? ui.text(props.value, { size: 11, weight: "semibold", color, tabular: true, noWrap: true, lineHeight: 15.95 })
        : null,
      props.text !== undefined ? ui.text(props.text, { size: 11, color, noWrap: true, lineHeight: 15.95 }) : null,
    ),
  )
}

export function fleetSegment(
  r: RenderCtx,
  key: string,
  items: ReadonlyArray<{ value: string; label: string; help?: string; active?: boolean; disabled?: boolean; onPress: () => void }>,
): any {
  return ui.row(
    {
      key,
      gap: 2,
      pad: 1,
      radius: 6,
      border: hex(r, r.palette.alpha(0.14)),
      borderWidth: 1,
      fill: hex(r, r.palette.alpha(0.05)),
      align: "center",
    },
    items.map((item) =>
      PressButton(r, {
        key: `${key}:${item.value}`,
        text: item.label,
        help: item.help,
        active: item.active === true,
        disabled: item.disabled === true,
        onPress: item.onPress,
        px: 8,
        py: 2,
      }),
    ),
  )
}

export function fleetSetHover(r: RenderCtx, id: string | undefined): void {
  if (r.ui.fleetHover === id) return
  r.env.setUiField(r.ui, "fleetHover", id)
}

export function fleetHoverHandler(r: RenderCtx, id: string): any {
  return handler(r, (event: any) => {
    const entered = event?.entered !== false
    if (entered) fleetSetHover(r, id)
    else if (r.ui.fleetHover === id) fleetSetHover(r, undefined)
  })
}

export function fleetTogglePin(r: RenderCtx, id: string): void {
  const next = r.ui.fleetPinned === id ? undefined : id
  if (r.ui.fleetPinned !== next) r.env.setUiField(r.ui, "fleetPinned", next)
}

export function fleetPin(r: RenderCtx, id: string): void {
  if (r.ui.fleetPinned !== id) r.env.setUiField(r.ui, "fleetPinned", id)
}

export function fleetUnpin(r: RenderCtx): void {
  if (r.ui.fleetPinned !== undefined) r.env.setUiField(r.ui, "fleetPinned", undefined)
}

export function fleetFieldLabel(r: RenderCtx, text: string): any {
  return ui.text(text, {
    size: 10,
    color: r.palette.textBase,
    opacity: 0.45,
    tracking: 0.4,
    noWrap: true,
    shrink: false,
  })
}

export function fleetFieldRow(r: RenderCtx, left: any, right: any, key?: string): any {
  void r
  return ui.row({ key, w: "full", gap: 6, align: "center", justify: "between", wrap: true }, kids(left, right))
}
