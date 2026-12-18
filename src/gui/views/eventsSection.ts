import { EVENT_KINDS, clock, fmt, stamp, type CompactionRow, type EventRow } from "../../shared/report.ts"
import { EVENT_COLOR, EVENT_GLYPH } from "../colors.ts"
import { color, growOnScroll, muted, section, toggleButton } from "../components.ts"
import type { RenderContext } from "../components.ts"

export function eventLabelOf(ctx: RenderContext, event: EventRow): string {
  const { t } = ctx
  if (event.kind === "compaction") {
    const reason = event.reason === "auto" ? t("event.reason.auto") : t("event.reason.manual")
    if (event.status === "completed") return `${reason} · ${t("ev.compaction", { count: String(event.count as number) })}`
    if (event.status === "failed") return `${reason} · ${t("ev.compactionFailed")}`
    return `${reason} · ${t("ev.compactionRunning")}`
  }
  if (event.kind === "inject") return [event.name, event.detail].filter((part) => part !== undefined && part !== "").join(" · ")
  if (event.kind === "skill") return String(event.name ?? "")
  if (event.kind === "ask" || event.kind === "spawn") {
    return [event.name, event.detail].filter((part) => part !== undefined && part !== "").join(" · ")
  }
  if (event.kind === "model") return t("ev.model", { from: event.from ?? "?", to: event.to ?? "?" })
  if (event.kind === "agent") return t("ev.agent", { from: event.from ?? "?", to: event.to ?? "?" })
  return event.status === "interrupted" ? t("ev.interrupted") : (event.error ?? t("ev.failed"))
}

export function eventAtOf(ctx: RenderContext, event: EventRow): string | undefined {
  const { t } = ctx
  if (event.turn === undefined || event.step === undefined) return undefined
  if (event.kind === "compaction" && event.fromTurn !== undefined && event.fromStep !== undefined) {
    return event.fromTurn === event.turn
      ? t("events.range", { t: String(event.turn), a: String(event.fromStep), b: String(event.step) })
      : t("events.rangeTo", {
          a: String(event.fromTurn),
          as: String(event.fromStep),
          b: String(event.turn),
          bs: String(event.step),
        })
  }
  return t("events.at", { t: String(event.turn), s: String(event.step) })
}

function eventRow(ctx: RenderContext, event: EventRow): any {
  const { ui, t, store } = ctx
  const label = eventLabelOf(ctx, event)
  const at = eventAtOf(ctx, event)
  const clickable =
    event.stepID !== undefined &&
    (event.kind === "inject" || event.kind === "skill" || event.kind === "compaction" || event.kind === "ask" || event.kind === "spawn")
  const tokens = event.tokens !== undefined && event.tokens > 0 ? event.tokens : undefined
  const children: any[] = [
    ui.text(EVENT_GLYPH[event.kind], { size: 11, color: color(ui, EVENT_COLOR[event.kind]), w: 12, shrink: false }),
    ui.text(t(`event.kind.${event.kind}`), {
      size: 9,
      color: color(ui, EVENT_COLOR[event.kind]),
      px: 4,
      py: 1,
      radius: 3,
      fill: "surface-2",
      noWrap: true,
      shrink: false,
    }),
    ui.text(label, { size: 10, color: "text-weak", grow: 1, truncate: true, minW: 0, help: label }),
  ]
  if (at !== undefined) children.push(ui.text(at, { size: 9, color: "text-faint", tabular: true, noWrap: true }))
  if (tokens !== undefined) {
    children.push(
      ui.text(`${event.kind === "compaction" ? "−" : "+"}${fmt(tokens)}`, {
        size: 10,
        color: event.kind === "compaction" ? "status-danger" : "status-success",
        tabular: true,
        noWrap: true,
        help:
          event.kind === "compaction" && event.grossTokens !== undefined
            ? t("ev.compactionGross", { gross: fmt(event.grossTokens), net: fmt(tokens) })
            : undefined,
      }),
    )
  }
  children.push(ui.text(clock(event.at), { size: 9, color: "text-faint", tabular: true, noWrap: true }))
  return ui.box(
    {
      key: `event-${event.id}`,
      w: "full",
      role: clickable ? "button" : undefined,
      focusable: clickable,
      hover: clickable ? "surface-hover" : undefined,
      press: clickable ? "surface-press" : undefined,
      radius: 4,
      px: 4,
      py: 2,
      onPress: clickable ? () => store.focusEvent(event) : undefined,
    },
    [ui.row({ w: "full", align: "center", gap: 5, minW: 0 }, children)],
  )
}

export function renderEventsSection(ctx: RenderContext): any {
  const { ui, t, store, base } = ctx
  if (store.view !== "browser") return null
  const filtered = store.filteredEvents()
  const shown = filtered.slice(0, store.eventLimit)
  const filters = EVENT_KINDS.map((kind) =>
    toggleButton(
      ctx,
      `${t(`event.kind.${kind}`)} ${String((base.eventCounts as any)[kind] ?? 0)}`,
      store.eventKinds.includes(kind),
      () => store.toggleEventKind(kind),
    ),
  )
  const children: any[] = []
  if (base.events.length === 0) children.push(muted(ctx, t("events.empty")))
  else if (filtered.length === 0) children.push(muted(ctx, t("events.noMatch")))
  else
    children.push(
      ui.col(
        {
          w: "full",
          maxH: 320,
          scrollY: true,
          gap: 2,
          minH: 0,
          onScroll: (event: any) =>
            growOnScroll(event, store.eventLimit, filtered.length, (next) => {
              store.eventLimit = next
              store.fire()
            }),
        },
        shown.map((event) => eventRow(ctx, event)),
      ),
    )
  return section(ctx, {
    key: "oc-events",
    title: t("events.title"),
    toolbar: ui.row({ w: "full", gap: 4, wrap: true, align: "center" }, filters),
    children,
    gap: 4,
  })
}

export function renderCompactionSection(ctx: RenderContext): any {
  const { ui, t, store, base } = ctx
  if (store.view !== "browser") return null
  const rows = base.compactions.map((row: CompactionRow) => {
    const reclaimed = row.reclaimed
    return ui.box(
      {
        key: `compaction-${row.id}`,
        w: "full",
        role: "button",
        focusable: true,
        hover: "surface-hover",
        press: "surface-press",
        radius: 4,
        px: 4,
        py: 3,
        help: t("compaction.jump"),
        onPress: () => store.focusCompaction(row),
      },
      [
        ui.row({ w: "full", align: "center", gap: 8, minW: 0 }, [
          ui.text(stamp(row.at), { size: 10, color: "text-faint", tabular: true, w: 64, shrink: false }),
          ui.text(row.reason === "auto" ? t("event.reason.auto") : t("event.reason.manual"), {
            size: 10,
            weight: "semibold",
            color: "text-strong",
            grow: 1,
          }),
          ui.text(
            `${row.before !== undefined ? fmt(row.before) : "?"} → ${row.after !== undefined ? fmt(row.after) : "?"}${
              reclaimed !== undefined ? ` · ${reclaimed > 0 ? "-" : "+"}${fmt(Math.abs(reclaimed))}` : ""
            }`,
            {
              size: 10,
              color: reclaimed !== undefined && reclaimed > 0 ? "status-success" : "text-faint",
              tabular: true,
              noWrap: true,
            },
          ),
        ]),
      ],
    )
  })
  return section(ctx, {
    key: "oc-compactions",
    title: t("compaction.title"),
    hint: t("compaction.hint"),
    children: rows.length === 0 ? [muted(ctx, t("compaction.empty"))] : [ui.col({ w: "full", gap: 2 }, rows)],
    gap: 4,
  })
}
