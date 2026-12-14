import { For, Show, createSignal } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { CATEGORY_ORDER, type Category } from "../../shared/estimate.ts"
import { TREND_HEIGHT } from "../styleMetrics.ts"
import { CATEGORY_COLOR, MILESTONE_COLOR, MILESTONE_GLYPH } from "../colors.ts"
import { milestoneTitleOf } from "../milestoneText.ts"
import { fmt, span, type MilestoneGroup, type TokenStepRow, type TokenTurnRow } from "../../shared/report.ts"
import { FlagTip, flagTipPlacementOf, flagTipRows, type FlagTipData } from "./flagTip.tsx"

export function TrendChartBar(props: {
  row: TokenStepRow | TokenTurnRow
  label: string
  delta: Record<Category, number>
  mode: "total" | "delta"
  maxTotal: number
  maxUp: number
  maxDown: number
  selected: boolean
  hovered: boolean
  tabIndex?: number
  rowIndex?: number
  rowCount?: number
  milestones?: MilestoneGroup
  onHover: (id: string | undefined) => void
  onFocus?: () => void
  onFocusIndex?: (index: number) => void
  onSelect: (id: string) => void
  onPick?: (category: Category) => void
}) {
  const ctx = usePlugin()
  const totalHeight = (value: number) => Math.max(1, Math.round((value / Math.max(1, props.maxTotal)) * TREND_HEIGHT))
  const half = TREND_HEIGHT / 2
  const upHeight = (value: number) => Math.max(1, Math.round((value / Math.max(1, props.maxUp)) * half))
  const downHeight = (value: number) => Math.max(1, Math.round((value / Math.max(1, props.maxDown)) * half))
  const summary = () =>
    props.milestones === undefined
      ? `${props.label} · ≈${fmt(props.row.total)} tokens`
      : `${props.label} · ≈${fmt(props.row.total)} tokens · ${milestoneTitleOf(ctx.t, props.milestones)}`
  const [tip, setTip] = createSignal<FlagTipData>()
  let flagEl!: HTMLSpanElement
  const closeTip = () => setTip(undefined)
  const openTip = (el: Element, group: MilestoneGroup) => {
    const meta = [`≈${fmt(props.row.total)} tokens`, props.row.duration === undefined ? undefined : span(props.row.duration)]
      .filter((part): part is string => part !== undefined)
      .join(" · ")
    setTip({
      ...flagTipPlacementOf(el),
      anchor: el,
      header: props.label,
      meta,
      rows: flagTipRows(ctx.t, group),
      footer: ctx.t("trend.openFlag"),
    })
  }
  return (
    <div
      class="oc-trend-bar" classList={{ "oc-trend-bar-active": props.hovered || props.selected }}
      data-index={props.rowIndex}
      title={props.milestones === undefined ? summary() : undefined}
      role="button"
      tabIndex={props.tabIndex ?? 0}
      aria-label={summary()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          props.onSelect(props.row.id)
          return
        }
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return
        event.preventDefault()
        const plot = (event.currentTarget as HTMLElement).closest(".oc-trend-plot")
        const rowIndex = props.rowIndex
        const rowCount = props.rowCount
        if (rowIndex !== undefined && rowCount !== undefined) {
          const target =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? rowCount - 1
                : rowIndex + (event.key === "ArrowRight" ? 1 : -1)
          if (target < 0 || target >= rowCount) return
          const bar = plot?.querySelector<HTMLElement>(`.oc-trend-bar[data-index="${target}"]`) ?? null
          if (bar !== null) {
            bar.focus()
            if (typeof bar.scrollIntoView === "function") bar.scrollIntoView({ block: "nearest", inline: "nearest" })
          } else {
            props.onFocusIndex?.(target)
          }
          return
        }
        if (plot === null) return
        const bars = [...plot.querySelectorAll<HTMLElement>(".oc-trend-bar")]
        const index = bars.indexOf(event.currentTarget as HTMLElement)
        const target =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? bars.length - 1
              : index + (event.key === "ArrowRight" ? 1 : -1)
        const next = bars[Math.min(Math.max(0, target), bars.length - 1)]
        next.focus()
        if (typeof next.scrollIntoView === "function") next.scrollIntoView({ block: "nearest", inline: "nearest" })
      }}
      onMouseEnter={() => {
        props.onHover(props.row.id)
        if (props.milestones !== undefined) openTip(flagEl, props.milestones)
      }}
      onMouseLeave={closeTip}
      onWheel={closeTip}
      onFocus={() => {
        props.onHover(props.row.id)
        props.onFocus?.()
        if (props.milestones !== undefined) openTip(flagEl, props.milestones)
      }}
      onBlur={() => {
        props.onHover(undefined)
        closeTip()
      }}
      onClick={() => props.onSelect(props.row.id)}
    >
      <Show
        when={props.milestones}
        fallback={
          <Show when={props.row.afterCompaction}>
            <span class="oc-trend-chart-caption">✂</span>
          </Show>
        }
      >
        {(group) => (
          <>
            <span
              class="oc-trend-flag-pole"
              style={{ color: MILESTONE_COLOR[group().lead] }}
              aria-hidden="true"
            />
            <span
              class="oc-trend-flags"
              classList={{ "oc-trend-flags-selected": props.selected }}
              style={{ color: MILESTONE_COLOR[group().lead], "--oc-flag-color": MILESTONE_COLOR[group().lead] }}
              ref={(el) => (flagEl = el)}
              aria-hidden="true"
              onMouseEnter={(event) => {
                props.onHover(props.row.id)
                openTip(event.currentTarget, group())
              }}
              onClick={(event) => {
                event.stopPropagation()
                props.onSelect(props.row.id)
              }}
            >
              <span class="oc-ribbon-flag-item" data-kind={group().lead}>
                <span class="oc-ribbon-flag-glyph">{MILESTONE_GLYPH[group().lead]}</span>
                <Show
                  when={group().flags.length > 1}
                  fallback={
                    <Show when={group().flags[0].count > 1}>
                      <span class="oc-ribbon-flag-count">
                        {group().flags[0].count > 9 ? "9+" : group().flags[0].count}
                      </span>
                    </Show>
                  }
                >
                  <span class="oc-ribbon-flag-count oc-ribbon-flag-more">
                    +{Math.min(9, group().flags.length - 1)}
                  </span>
                </Show>
              </span>
            </span>
            <span
              class="oc-trend-flag-foot"
              style={{ color: MILESTONE_COLOR[group().lead] }}
              aria-hidden="true"
            />
          </>
        )}
      </Show>
      <Show when={props.mode === "total"}>
        <div class="oc-trend-chart-up">
          <For each={CATEGORY_ORDER.filter((category) => props.row.byCategory[category] > 0)}>
            {(category) => (
              <div
                class="oc-ctx-hover"
                title={`${category} ${fmt(props.row.byCategory[category])}`}
                onClick={(event) => {
                  event.stopPropagation()
                  props.onPick?.(category)
                }}
                style={{
                  height: `${totalHeight(props.row.byCategory[category])}px`,
                  background: CATEGORY_COLOR[category],
                  "min-height": "1px",
                }}
              />
            )}
          </For>
        </div>
      </Show>
      <Show when={props.mode === "delta"}>
        <div class="oc-trend-chart-upper">
          <For each={CATEGORY_ORDER.filter((category) => props.delta[category] > 0)}>
            {(category) => (
              <div
                class="oc-ctx-hover"
                title={`${category} +${fmt(props.delta[category])}`}
                onClick={(event) => {
                  event.stopPropagation()
                  props.onPick?.(category)
                }}
                style={{
                  height: `${upHeight(props.delta[category])}px`,
                  background: CATEGORY_COLOR[category],
                  "min-height": "1px",
                }}
              />
            )}
          </For>
        </div>
        <div class="oc-trend-chart-lower">
          <For each={CATEGORY_ORDER.filter((category) => props.delta[category] < 0)}>
            {(category) => (
              <div
                class="oc-ctx-hover"
                title={`${category} ${fmt(props.delta[category])}`}
                onClick={(event) => {
                  event.stopPropagation()
                  props.onPick?.(category)
                }}
                style={{
                  height: `${downHeight(-props.delta[category])}px`,
                  background: CATEGORY_COLOR[category],
                  "min-height": "1px",
                }}
              />
            )}
          </For>
        </div>
      </Show>
      <Show when={tip()}>
        {(data) => <FlagTip data={data()} onDismiss={closeTip} />}
      </Show>
    </div>
  )
}
