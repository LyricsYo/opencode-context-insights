import { For, Show, onCleanup, onMount } from "solid-js"
import { Portal } from "solid-js/web"
import { MILESTONE_COLOR, MILESTONE_GLYPH } from "../colors.ts"
import { milestoneFlagDetailOf, milestoneKindLabelOf, type Translate } from "../milestoneText.ts"
import type { MilestoneGroup } from "../../shared/report.ts"

export interface FlagTipRow {
  readonly glyph: string
  readonly color: string
  readonly label: string
  readonly count?: string
  readonly detail?: string
}

export interface FlagTipData {
  readonly x: number
  readonly y: number
  readonly below: boolean
  readonly anchor?: Element
  readonly header: string
  readonly meta?: string
  readonly rows: readonly FlagTipRow[]
  readonly moreText?: string
  readonly footer?: string
}

/** One tooltip row per kind; merged buckets keep counts and peak values but skip event names. */
export function flagTipRows(t: Translate, group: MilestoneGroup, withEvents = true, limit = group.flags.length): FlagTipRow[] {
  return group.flags.slice(0, limit).map((flag) => {
    const label = milestoneKindLabelOf(t, flag.kind)
    const detail =
      withEvents || flag.kind === "longest" || flag.kind === "growth" ? milestoneFlagDetailOf(t, flag) : ""
    return {
      glyph: MILESTONE_GLYPH[flag.kind],
      color: MILESTONE_COLOR[flag.kind],
      label,
      ...(flag.count > 1 ? { count: `×${flag.count}` } : {}),
      ...(detail === "" || detail === label ? {} : { detail }),
    }
  })
}

/** Keep the fixed tooltip inside the viewport and flip it below anchors near the top edge. */
export function flagTipPlacementOf(el: Element, width = 280): { x: number; y: number; below: boolean } {
  const rect = el.getBoundingClientRect()
  const margin = 8
  const half = Math.min(width / 2, Math.max(0, (window.innerWidth - margin * 2) / 2))
  const x = Math.min(Math.max(rect.left + rect.width / 2, half + margin), window.innerWidth - half - margin)
  const below = rect.top < 140
  return { x, y: below ? rect.bottom : rect.top, below }
}

export function FlagTip(props: { data: FlagTipData; onDismiss?: () => void }) {
  onMount(() => {
    const hide = () => props.onDismiss?.()
    // A smooth reveal of the timing chart used to dismiss the tip through the window
    // scroll listener; only the anchor's own scroll parents should close it.
    const graceUntil = Date.now() + 150
    const onScroll = () => {
      if (Date.now() >= graceUntil) hide()
    }
    const scrollParents: Element[] = []
    const anchor = props.data.anchor
    if (anchor !== undefined) {
      for (let el = anchor.parentElement; el !== null; el = el.parentElement) {
        const style = getComputedStyle(el)
        if (/auto|scroll|overlay/.test(`${style.overflowX} ${style.overflowY}`)) scrollParents.push(el)
      }
    }
    for (const el of scrollParents) el.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("resize", hide)
    onCleanup(() => {
      for (const el of scrollParents) el.removeEventListener("scroll", onScroll)
      window.removeEventListener("resize", hide)
    })
  })
  return (
    <Portal>
      <div
        class="oc-flag-tip"
        classList={{ "oc-flag-tip-below": props.data.below }}
        style={{ left: `${props.data.x}px`, top: `${props.data.y}px` }}
        role="tooltip"
      >
        <div class="oc-flag-tip-head">{props.data.header}</div>
        <Show when={props.data.meta}>
          <div class="oc-flag-tip-meta">{props.data.meta}</div>
        </Show>
        <For each={props.data.rows}>
          {(row) => (
            <div class="oc-flag-tip-row">
              <span class="oc-flag-tip-glyph" style={{ color: row.color }}>
                {row.glyph}
              </span>
              <span class="oc-flag-tip-label">{row.label}</span>
              <Show when={row.count}>
                <span class="oc-flag-tip-count">{row.count}</span>
              </Show>
              <Show when={row.detail}>
                <span class="oc-flag-tip-detail">{row.detail}</span>
              </Show>
            </div>
          )}
        </For>
        <Show when={props.data.moreText}>
          <div class="oc-flag-tip-more">{props.data.moreText}</div>
        </Show>
        <Show when={props.data.footer}>
          <div class="oc-flag-tip-foot">{props.data.footer}</div>
        </Show>
      </div>
    </Portal>
  )
}
