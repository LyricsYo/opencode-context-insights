import { fmt, span, type EventRow, type MilestoneFlag, type MilestoneGroup, type MilestoneKind } from "../shared/report.ts"

export type Translate = (key: string, params?: Record<string, string | number>) => string

/** The kind's own name, independent of any one flag's value. */
export function milestoneKindLabelOf(t: Translate, kind: MilestoneKind): string {
  return kind === "longest" || kind === "growth" ? t(`milestone.${kind}`) : t(`event.kind.${kind}`)
}

/** The concrete event behind a flag, as one readable line. */
export function milestoneEventText(t: Translate, event: EventRow): string {
  switch (event.kind) {
    case "compaction": {
      const reason =
        event.reason === "auto"
          ? t("event.reason.auto")
          : event.reason === "manual"
            ? t("event.reason.manual")
            : ""
      const status =
        event.status === "completed"
          ? t("ev.compaction", { count: String(event.count ?? 0) })
          : event.status === "failed"
            ? t("ev.compactionFailed")
            : t("ev.compactionRunning")
      const net =
        event.tokens !== undefined && event.tokens > 0 ? t("ev.reclaimed", { value: fmt(event.tokens) }) : ""
      return [reason, status, net].filter((part) => part !== "").join(" · ")
    }
    case "skill":
      return event.name ?? t("event.kind.skill")
    case "ask": {
      const text = [event.name, event.detail].filter((part) => part !== undefined && part !== "").join(" · ")
      return text === "" ? t("event.kind.ask") : text
    }
    case "spawn": {
      const text = [event.name, event.detail].filter((part) => part !== undefined && part !== "").join(" · ")
      return text === "" ? t("event.kind.spawn") : text
    }
    case "model":
      return t("ev.model", { from: event.from ?? "?", to: event.to ?? "?" })
    case "agent":
      return t("ev.agent", { from: event.from ?? "?", to: event.to ?? "?" })
    case "error":
      return event.status === "interrupted" ? t("ev.interrupted") : (event.error ?? t("ev.failed"))
    case "inject":
      return event.name ?? event.detail ?? t("event.kind.inject")
  }
}

function eventTextsOf(t: Translate, flag: MilestoneFlag): string[] {
  const texts: string[] = []
  for (const event of flag.events ?? []) {
    const text = milestoneEventText(t, event)
    if (text !== "" && !texts.includes(text)) texts.push(text)
  }
  return texts
}

/** The compact line under the selected step: first descriptions plus the count. */
export function milestoneFlagDetailOf(t: Translate, flag: MilestoneFlag): string {
  if (flag.kind === "longest") return `${span(flag.value ?? 0)} · ${t("milestone.segmentHint")}`
  if (flag.kind === "growth") return `+${fmt(flag.value ?? 0)} · ${t("milestone.segmentHint")}`
  const texts = eventTextsOf(t, flag)
  if (texts.length <= 2) return texts.join(" · ")
  return `${texts.slice(0, 2).join(" · ")} +${texts.length - 2}`
}

/** The full readout for a selected flag, including every folded event. */
export function milestoneFlagTitleOf(t: Translate, flag: MilestoneFlag): string {
  const label = milestoneKindLabelOf(t, flag.kind)
  const count = flag.count > 1 ? ` ×${flag.count}` : ""
  if (flag.kind === "longest" || flag.kind === "growth") {
    return `${label}${count} ${milestoneFlagDetailOf(t, flag)}`
  }
  const texts = eventTextsOf(t, flag)
  if (texts.length === 0) return `${label}${count}`
  const listed = texts.slice(0, 6).join(" · ")
  const more = texts.length > 6 ? ` +${texts.length - 6}` : ""
  return `${label}${count}: ${listed}${more}`
}

/** The bar's native tooltip lists every flag folded into its one glyph. */
export function milestoneTitleOf(t: Translate, group: MilestoneGroup): string {
  return group.flags.map((flag) => milestoneFlagTitleOf(t, flag)).join(" · ")
}

/** The compact aggregate line for an overview marker, including peak values. */
export function milestoneSummaryOf(t: Translate, group: MilestoneGroup): string {
  return group.flags
    .map((flag) => {
      const label = milestoneKindLabelOf(t, flag.kind)
      const count = flag.count > 1 ? ` ×${flag.count}` : ""
      const value =
        flag.kind === "longest" ? ` ${span(flag.value ?? 0)}` : flag.kind === "growth" ? ` +${fmt(flag.value ?? 0)}` : ""
      return `${label}${count}${value}`
    })
    .join(" · ")
}
