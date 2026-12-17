export const STEP_TICK_EVERY = 5

const OVERVIEW_TICK_FRACTIONS = [0.25, 0.5, 0.75, 1] as const

export interface OverviewTick {
  readonly x: number
  readonly label: string
}

/** Quartile tick labels for the overview ribbon: step ordinal or turn number per granularity. */
export function overviewTicksOf(
  rows: readonly { readonly turn: number }[],
  granularity: "step" | "turn",
): OverviewTick[] {
  const count = rows.length
  if (count <= 1) return []
  const span = count - 1
  const seen = new Set<number>()
  const ticks: OverviewTick[] = []
  for (const fraction of OVERVIEW_TICK_FRACTIONS) {
    const index = Math.round(fraction * span)
    if (index <= 0 || seen.has(index)) continue
    seen.add(index)
    ticks.push({
      x: (index / span) * 100,
      label: String(granularity === "step" ? index + 1 : rows[index]!.turn),
    })
  }
  return ticks
}

/** Step-number flag every fifth bar in step granularity; turn mode has no step scale. */
export function stepTickOf(granularity: "step" | "turn", index: number): number | undefined {
  return granularity === "step" && (index + 1) % STEP_TICK_EVERY === 0 ? index + 1 : undefined
}

const TURN_LABEL_CHAR_PX = 6
const TURN_LABEL_PAD_PX = 8

/** Index of the one tab stop in a turn strip: the active turn, or 0 when none matches. */
export function turnTabStopOf(
  groups: readonly { readonly turn: number }[],
  activeTurn: number | undefined,
): number {
  const index = groups.findIndex((group) => group.turn === activeTurn)
  return index < 0 ? 0 : index
}

/** Arrow, Home and End move focus between the turn buttons of one strip. */
export function moveTurnFocus(event: KeyboardEvent, index: number): void {
  let target: number
  if (event.key === "ArrowLeft") target = index - 1
  else if (event.key === "ArrowRight") target = index + 1
  else if (event.key === "Home") target = 0
  else if (event.key === "End") target = Number.MAX_SAFE_INTEGER
  else return
  const strip = (event.currentTarget as HTMLElement).closest(".oc-trend-turns")
  if (strip === null) return
  const buttons = strip.children
  const next = Math.min(Math.max(0, target), buttons.length - 1)
  const button = buttons[next]
  if (!(button instanceof HTMLButtonElement)) return
  event.preventDefault()
  button.focus()
}

/** Show a turn's label only when its block is wide enough to hold the digits without clipping. */
export function visibleTurnLabels(
  groups: readonly { readonly turn: number; readonly count: number }[],
  contentWidth: number,
): boolean[] {
  const total = groups.reduce((sum, group) => sum + group.count, 0)
  return groups.map((group) => {
    const blockWidth = (group.count / Math.max(1, total)) * contentWidth
    return blockWidth >= String(group.turn).length * TURN_LABEL_CHAR_PX + TURN_LABEL_PAD_PX
  })
}
