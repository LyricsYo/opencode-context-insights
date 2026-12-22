import { CATEGORY_ORDER, type Category } from "../shared/estimate.ts"
import {
  buildMilestones,
  fmt,
  mergeMilestoneGroups,
  MILESTONE_PRIORITY,
  span,
  type EventRow,
  type MilestoneGroup,
  type MilestoneKind,
  type StepRow,
  type TokenStepRow,
  type TokenTurnRow,
} from "../shared/report.ts"
import type { RibbonMarker } from "./ribbonLayout.ts"
import { stackedRibbon, type PanelUiState, type PanelView } from "./panelSupport.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT, TREND_PAD, TREND_PITCH } from "./styleMetrics.ts"

export type TrendRow = TokenStepRow | TokenTurnRow

/** Cache key shared by the Details renderer and the async prewarm task. */
export function trendBaseCacheKey(
  baseKey: string,
  ui: Pick<PanelUiState, "granularity" | "browserFlat" | "browserOpen">,
  view: PanelView,
): string {
  // Flat and unopened views share the unfocused model, so toggling flat alone reuses the cache.
  return `${baseKey}|${view}|${ui.granularity}|${trendFocusOf(ui.browserFlat, ui.browserOpen) ?? "-"}`
}

export interface TrendBaseParams {
  readonly view: PanelView
  readonly granularity: "step" | "turn"
  readonly browserFlat: boolean
  readonly browserOpen?: Category
  readonly tokenSteps: readonly TokenStepRow[]
  readonly tokenTurns: readonly TokenTurnRow[]
  readonly turnStepCounts?: ReadonlyMap<number, number>
  readonly steps: readonly StepRow[]
  readonly events: readonly EventRow[]
}

export interface TrendGroup {
  readonly turn: number
  readonly from: number
  readonly count: number
  readonly id: string
}

export interface TrendBase {
  readonly focus?: Category
  readonly rows: TrendRow[]
  readonly deltas: Record<Category, number>[]
  readonly index: Map<string, number>
  readonly turnRows: Map<number, TokenTurnRow>
  readonly stepByID: Map<string, StepRow>
  readonly missingCount: number
  readonly categories: Category[]
  readonly deltaCategories: Category[]
  readonly milestones: ReadonlyMap<string, MilestoneGroup>
  readonly milestoneKinds: MilestoneKind[]
  readonly ribbonMilestones: RibbonMarker[]
  readonly groups: TrendGroup[]
  readonly width: number
}

export function trendFocusOf(browserFlat: boolean, browserOpen: Category | undefined): Category | undefined {
  return browserFlat ? undefined : browserOpen
}

function focusedCategories(focus: Category, value: number): Record<Category, number> {
  return {
    system: focus === "system" ? value : 0,
    tools: focus === "tools" ? value : 0,
    user: focus === "user" ? value : 0,
    injected: focus === "injected" ? value : 0,
    skills: focus === "skills" ? value : 0,
    assistant: focus === "assistant" ? value : 0,
    reasoning: focus === "reasoning" ? value : 0,
    toolCalls: focus === "toolCalls" ? value : 0,
    toolResults: focus === "toolResults" ? value : 0,
  }
}

/** Scale the estimated split to the provider-reported prompt so bars, axis and input agree. */
function calibrateTrendRow(row: TrendRow, focus: Category | undefined): TrendRow {
  const by = row.byCategory
  const sSystem = by.system
  const sTools = by.tools
  const sUser = by.user
  const sInjected = by.injected
  const sSkills = by.skills
  const sAssistant = by.assistant
  const sReasoning = by.reasoning
  const sToolCalls = by.toolCalls
  const sToolResults = by.toolResults
  const estimate =
    sSystem + sTools + sUser + sInjected + sSkills + sAssistant + sReasoning + sToolCalls + sToolResults
  if (row.prompt <= 0 || estimate <= 0 || estimate === row.prompt) {
    if (focus === undefined) return row
    const value = by[focus] ?? 0
    return { ...row, total: value, byCategory: focusedCategories(focus, value) }
  }
  let largest: Category = "system"
  let largestValue = sSystem
  if (sTools > largestValue) { largest = "tools"; largestValue = sTools }
  if (sUser > largestValue) { largest = "user"; largestValue = sUser }
  if (sInjected > largestValue) { largest = "injected"; largestValue = sInjected }
  if (sSkills > largestValue) { largest = "skills"; largestValue = sSkills }
  if (sAssistant > largestValue) { largest = "assistant"; largestValue = sAssistant }
  if (sReasoning > largestValue) { largest = "reasoning"; largestValue = sReasoning }
  if (sToolCalls > largestValue) { largest = "toolCalls"; largestValue = sToolCalls }
  if (sToolResults > largestValue) { largest = "toolResults"; largestValue = sToolResults }
  const scale = row.prompt / estimate
  const vSystem = Math.max(0, Math.round(sSystem * scale))
  const vTools = Math.max(0, Math.round(sTools * scale))
  const vUser = Math.max(0, Math.round(sUser * scale))
  const vInjected = Math.max(0, Math.round(sInjected * scale))
  const vSkills = Math.max(0, Math.round(sSkills * scale))
  const vAssistant = Math.max(0, Math.round(sAssistant * scale))
  const vReasoning = Math.max(0, Math.round(sReasoning * scale))
  const vToolCalls = Math.max(0, Math.round(sToolCalls * scale))
  const vToolResults = Math.max(0, Math.round(sToolResults * scale))
  const assigned =
    vSystem + vTools + vUser + vInjected + vSkills + vAssistant + vReasoning + vToolCalls + vToolResults
  const residual = row.prompt - assigned
  if (focus !== undefined) {
    const base =
      focus === "system" ? vSystem
        : focus === "tools" ? vTools
          : focus === "user" ? vUser
            : focus === "injected" ? vInjected
              : focus === "skills" ? vSkills
                : focus === "assistant" ? vAssistant
                  : focus === "reasoning" ? vReasoning
                    : focus === "toolCalls" ? vToolCalls
                      : vToolResults
    const value = largest === focus ? Math.max(0, base + residual) : base
    return { ...row, total: value, byCategory: focusedCategories(focus, value) }
  }
  const rounded: Record<Category, number> = {
    system: vSystem,
    tools: vTools,
    user: vUser,
    injected: vInjected,
    skills: vSkills,
    assistant: vAssistant,
    reasoning: vReasoning,
    toolCalls: vToolCalls,
    toolResults: vToolResults,
  }
  if (residual !== 0) rounded[largest] = Math.max(0, rounded[largest] + residual)
  return { ...row, total: row.prompt, byCategory: rounded }
}

function deltaTrendRow(row: TrendRow, previous: TrendRow | undefined): Record<Category, number> {
  const by = row.byCategory
  const prev = previous?.byCategory
  const headerUnknown = row.headerMissing === true || previous?.headerMissing === true
  return {
    system: headerUnknown ? 0 : by.system - (prev === undefined ? 0 : prev.system),
    tools: headerUnknown ? 0 : by.tools - (prev === undefined ? 0 : prev.tools),
    user: by.user - (prev === undefined ? 0 : prev.user),
    injected: by.injected - (prev === undefined ? 0 : prev.injected),
    skills: by.skills - (prev === undefined ? 0 : prev.skills),
    assistant: by.assistant - (prev === undefined ? 0 : prev.assistant),
    reasoning: by.reasoning - (prev === undefined ? 0 : prev.reasoning),
    toolCalls: by.toolCalls - (prev === undefined ? 0 : prev.toolCalls),
    toolResults: by.toolResults - (prev === undefined ? 0 : prev.toolResults),
  }
}

function noteTrendCategories(
  row: TrendRow,
  delta: Record<Category, number>,
  usedCategories: Set<Category>,
  usedDeltas: Set<Category>,
): void {
  const by = row.byCategory
  if (by.system > 0) usedCategories.add("system")
  if (by.tools > 0) usedCategories.add("tools")
  if (by.user > 0) usedCategories.add("user")
  if (by.injected > 0) usedCategories.add("injected")
  if (by.skills > 0) usedCategories.add("skills")
  if (by.assistant > 0) usedCategories.add("assistant")
  if (by.reasoning > 0) usedCategories.add("reasoning")
  if (by.toolCalls > 0) usedCategories.add("toolCalls")
  if (by.toolResults > 0) usedCategories.add("toolResults")
  if (delta.system !== 0) usedDeltas.add("system")
  if (delta.tools !== 0) usedDeltas.add("tools")
  if (delta.user !== 0) usedDeltas.add("user")
  if (delta.injected !== 0) usedDeltas.add("injected")
  if (delta.skills !== 0) usedDeltas.add("skills")
  if (delta.assistant !== 0) usedDeltas.add("assistant")
  if (delta.reasoning !== 0) usedDeltas.add("reasoning")
  if (delta.toolCalls !== 0) usedDeltas.add("toolCalls")
  if (delta.toolResults !== 0) usedDeltas.add("toolResults")
}

interface TrendBaseParts {
  readonly focus?: Category
  readonly rows: TrendRow[]
  readonly deltas: Record<Category, number>[]
  readonly index: Map<string, number>
  readonly turnRows: Map<number, TokenTurnRow>
  readonly usedCategories: Set<Category>
  readonly usedDeltas: Set<Category>
  missingCount: number
}

function appendTrendRow(parts: TrendBaseParts, slot: number, raw: TrendRow): void {
  const row = calibrateTrendRow(raw, parts.focus)
  const delta = deltaTrendRow(row, slot > 0 ? parts.rows[slot - 1] : undefined)
  parts.rows[slot] = row
  parts.deltas[slot] = delta
  parts.index.set(row.id, slot)
  parts.turnRows.set(row.turn, row as TokenTurnRow)
  noteTrendCategories(row, delta, parts.usedCategories, parts.usedDeltas)
  if (row.headerMissing) parts.missingCount += 1
}

function completeTrendBase(
  parts: TrendBaseParts,
  stepByID: Map<string, StepRow>,
  milestones: ReadonlyMap<string, MilestoneGroup>,
): TrendBase {
  const kinds = new Set<MilestoneKind>()
  for (const group of milestones.values()) {
    for (const flag of group.flags) kinds.add(flag.kind)
  }
  const milestoneKinds = [...kinds].sort((left, right) => MILESTONE_PRIORITY[left] - MILESTONE_PRIORITY[right])
  const ribbonMilestones = buildRibbonMilestones(parts.rows, milestones)
  const groups = trendGroupsOf(parts.rows)
  const width = Math.max(1, parts.rows.length * TREND_PITCH - TREND_GAP)
  return {
    focus: parts.focus,
    rows: parts.rows,
    deltas: parts.deltas,
    index: parts.index,
    turnRows: parts.turnRows,
    stepByID,
    missingCount: parts.missingCount,
    categories: CATEGORY_ORDER.filter((category) => parts.usedCategories.has(category)),
    deltaCategories: CATEGORY_ORDER.filter((category) => parts.usedDeltas.has(category)),
    milestones,
    milestoneKinds,
    ribbonMilestones,
    groups,
    width,
  }
}

function createTrendBaseParts(params: TrendBaseParams): TrendBaseParts {
  const { view, granularity, browserFlat, browserOpen, tokenSteps, tokenTurns } = params
  const focus = trendFocusOf(browserFlat, browserOpen)
  const count = view === "browser" ? (granularity === "turn" ? tokenTurns.length : tokenSteps.length) : 0
  return {
    focus,
    rows: new Array<TrendRow>(count),
    deltas: new Array<Record<Category, number>>(count),
    index: new Map<string, number>(),
    turnRows: new Map<number, TokenTurnRow>(),
    usedCategories: new Set<Category>(),
    usedDeltas: new Set<Category>(),
    missingCount: 0,
  }
}

export function buildTrendBase(params: TrendBaseParams): TrendBase {
  const { granularity, tokenSteps, tokenTurns, steps, events } = params
  const parts = createTrendBaseParts(params)
  const raw: readonly TrendRow[] = granularity === "turn" ? tokenTurns : tokenSteps
  for (let slot = 0; slot < parts.rows.length; slot += 1) appendTrendRow(parts, slot, raw[slot])
  const stepByID = new Map<string, StepRow>()
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    stepByID.set(step.id, step)
  }
  const milestones = buildMilestones(granularity === "turn" ? tokenTurns : tokenSteps, events, granularity)
  return completeTrendBase(parts, stepByID, milestones)
}

/** Same model as `buildTrendBase`, built across timer slices so long sessions stay off the 250 ms VM budget. */
export async function buildTrendBaseChunked(
  params: TrendBaseParams,
  yieldNow: () => Promise<void>,
  chunkSize = 384,
): Promise<TrendBase> {
  // Start on a fresh slice: the RPC continuation and source prep already spent part of this frame.
  await yieldNow()
  const { granularity, tokenSteps, tokenTurns, steps, events } = params
  const parts = createTrendBaseParts(params)
  const raw: readonly TrendRow[] = granularity === "turn" ? tokenTurns : tokenSteps
  const size = Math.max(1, Math.floor(chunkSize))
  for (let slot = 0; slot < parts.rows.length; slot += 1) {
    appendTrendRow(parts, slot, raw[slot])
    if ((slot + 1) % size === 0) await yieldNow()
  }
  await yieldNow()
  const stepByID = new Map<string, StepRow>()
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    stepByID.set(step.id, step)
    if ((index + 1) % size === 0) await yieldNow()
  }
  await yieldNow()
  const milestones = buildMilestones(granularity === "turn" ? tokenTurns : tokenSteps, events, granularity)
  await yieldNow()
  return completeTrendBase(parts, stepByID, milestones)
}

function buildRibbonMilestones(
  rows: readonly TrendRow[],
  groups: ReadonlyMap<string, MilestoneGroup>,
): RibbonMarker[] {
  if (rows.length === 0) return []
  const xOf = (index: number) => (rows.length <= 1 ? 50 : (index / (rows.length - 1)) * 100)
  const flagged: Array<{ index: number; rowID: string; group: MilestoneGroup }> = []
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    const group = groups.get(row.id)
    if (group !== undefined) flagged.push({ index, rowID: row.id, group })
  }
  // A short session keeps one marker per event, exactly over its step.
  if (flagged.length <= 10) {
    return flagged
      .map((item) => ({
        index: item.index,
        to: item.index,
        rowID: item.rowID,
        x: xOf(item.index),
        group: item.group,
      }))
      .sort((left, right) => left.x - right.x)
  }
  // Dense sessions bucket by progress; the client then packs these raw markers to the measured width.
  const BUCKETS = Math.min(16, Math.max(10, Math.ceil(flagged.length / 4)))
  const width = 100 / BUCKETS
  const buckets = new Map<number, typeof flagged>()
  const bounds = new Map<number, { from: number; to: number }>()
  for (const item of flagged) {
    const bucket = Math.min(BUCKETS - 1, Math.floor(xOf(item.index) / width))
    const group = buckets.get(bucket)
    if (group === undefined) buckets.set(bucket, [item])
    else group.push(item)
  }
  for (let index = 0; index < rows.length; index += 1) {
    const bucket = Math.min(BUCKETS - 1, Math.floor(xOf(index) / width))
    const bound = bounds.get(bucket)
    if (bound === undefined) bounds.set(bucket, { from: index, to: index })
    else bound.to = index
  }
  const list: RibbonMarker[] = []
  for (const [bucket, entries] of buckets) {
    const center = (bucket + 0.5) * width
    let merged = entries[0].group
    for (let index = 1; index < entries.length; index++) merged = mergeMilestoneGroups(merged, entries[index].group)
    const lead = merged.lead
    const pool = entries.filter((item) => item.group.flags.some((flag) => flag.kind === lead))
    let best = pool[0]
    for (const item of pool) {
      if (Math.abs(xOf(item.index) - center) < Math.abs(xOf(best.index) - center)) best = item
    }
    const bound = bounds.get(bucket)!
    list.push({
      index: bound.from,
      to: bound.to,
      rowID: best.rowID,
      x: xOf(best.index),
      group: merged,
    })
  }
  return list.sort((left, right) => left.x - right.x)
}

export function trendGroupsOf(rows: readonly TrendRow[]): TrendGroup[] {
  const groups: TrendGroup[] = []
  let index = 0
  while (index < rows.length) {
    const turn = rows[index].turn
    const from = index
    let id = rows[index].id
    index += 1
    while (index < rows.length && rows[index].turn === turn) {
      id = rows[index].id
      index += 1
    }
    groups.push({ turn, from, count: index - from, id })
  }
  return groups
}

export interface TrendViewParams {
  readonly mode: "total" | "delta"
  readonly adaptive: boolean
  readonly window?: { from: number; to: number }
  /** The overview ribbon is only drawn in overview mode; skip its polygons otherwise. */
  readonly ribbon?: boolean
}

export interface TrendView {
  readonly windowed?: { rows: TrendRow[]; deltas: Record<Category, number>[] }
  readonly maxima: { maxTotal: number; maxUp: number; maxDown: number }
  readonly maxDuration: number
  readonly durationLabels: string[]
  readonly axisLabels: string[]
  readonly ribbonAxisLabels: string[]
  readonly ribbon: { polygons: Array<{ category: Category; points: string }>; max: number }
  readonly render: { from: number; to: number }
}

export function buildTrendView(base: TrendBase, params: TrendViewParams): TrendView {
  const { mode, adaptive, window } = params
  const windowed = adaptive && window !== undefined
    ? { rows: base.rows.slice(window.from, window.to + 1), deltas: base.deltas.slice(window.from, window.to + 1) }
    : undefined
  const rows = windowed?.rows ?? base.rows
  const deltas = windowed?.deltas ?? base.deltas
  let maxTotal = 1
  let maxUp = 1
  let maxDown = 1
  let maxDuration = 1
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (row.total > maxTotal) maxTotal = row.total
    const duration = row.duration ?? 0
    if (duration > maxDuration) maxDuration = duration
  }
  for (let index = 0; index < deltas.length; index += 1) {
    const delta = deltas[index]
    const s = delta.system
    const t = delta.tools
    const u = delta.user
    const i = delta.injected
    const sk = delta.skills
    const a = delta.assistant
    const r = delta.reasoning
    const tc = delta.toolCalls
    const tr = delta.toolResults
    let up = 0
    let down = 0
    if (s > 0) up += s; else down -= s
    if (t > 0) up += t; else down -= t
    if (u > 0) up += u; else down -= u
    if (i > 0) up += i; else down -= i
    if (sk > 0) up += sk; else down -= sk
    if (a > 0) up += a; else down -= a
    if (r > 0) up += r; else down -= r
    if (tc > 0) up += tc; else down -= tc
    if (tr > 0) up += tr; else down -= tr
    if (up > maxUp) maxUp = up
    if (down > maxDown) maxDown = down
  }
  const maxima = { maxTotal, maxUp, maxDown }
  const durationLabels = [
    span(maxDuration),
    span(Math.round((maxDuration * 3) / 4)),
    span(Math.round(maxDuration / 2)),
    span(Math.round(maxDuration / 4)),
    "0",
  ]
  const axisLabels =
    mode === "total"
      ? [
          fmt(maxima.maxTotal),
          fmt(Math.round((maxima.maxTotal * 3) / 4)),
          fmt(Math.round(maxima.maxTotal / 2)),
          fmt(Math.round(maxima.maxTotal / 4)),
          "0",
        ]
      : [
          `+${fmt(maxima.maxUp)}`,
          `+${fmt(Math.round(maxima.maxUp / 2))}`,
          "0",
          `-${fmt(Math.round(maxima.maxDown / 2))}`,
          `-${fmt(maxima.maxDown)}`,
        ]
  const ribbonMax = Math.max(1, mode === "delta" ? maxima.maxUp : maxima.maxTotal)
  const ribbonAxisLabels = [
    fmt(ribbonMax),
    fmt(Math.round((ribbonMax * 3) / 4)),
    fmt(Math.round(ribbonMax / 2)),
    fmt(Math.round(ribbonMax / 4)),
    "0",
  ]
  const deltaMode = mode === "delta"
  const ribbon = {
    polygons:
      params.ribbon === false
        ? []
        : stackedRibbon(base.rows.length, CATEGORY_ORDER, ribbonMax, (index, category) =>
            deltaMode
              ? Math.max(0, base.deltas[index][category as Category])
              : base.rows[index].byCategory[category as Category],
          ).map((polygon) => ({ category: polygon.key as Category, points: polygon.points })),
    max: ribbonMax,
  }
  const count = base.rows.length
  const render =
    count === 0
      ? { from: 0, to: -1 }
      : window === undefined
        ? { from: Math.max(0, count - 80), to: count - 1 }
        : { from: Math.max(0, window.from - TREND_PAD), to: Math.min(count - 1, window.to + TREND_PAD) }
  return {
    windowed,
    maxima,
    maxDuration,
    durationLabels,
    axisLabels,
    ribbonAxisLabels,
    ribbon,
    render,
  }
}

export function trendRowLabel(
  t: (key: string, params?: Record<string, any>) => string,
  row: TrendRow,
  turnStepCounts: ReadonlyMap<number, number>,
): string {
  return "steps" in row
    ? t("trend.turnLabel", { turn: String(row.turn), steps: String(row.steps) })
    : t("trend.stepLabel", {
        turn: String(row.turn),
        step: String(row.step),
        steps: String(turnStepCounts.get(row.turn) ?? row.step),
      })
}

export function trendSelectedOf(
  base: TrendBase,
  selectedID: string | undefined,
  selectedStep: StepRow | undefined,
  granularity: "step" | "turn",
): TrendRow | undefined {
  if (selectedID !== undefined) {
    const index = base.index.get(selectedID)
    if (index !== undefined) return base.rows[index]
  }
  if (granularity !== "turn") return undefined
  const turn = selectedStep?.turn
  return turn === undefined ? undefined : base.turnRows.get(turn)
}

export function trendActiveOf(
  base: TrendBase,
  selected: TrendRow | undefined,
  hoverID: string | undefined,
): TrendRow | undefined {
  if (base.rows.length === 0) return undefined
  if (hoverID !== undefined) {
    const index = base.index.get(hoverID)
    if (index !== undefined) return base.rows[index]
  }
  return selected ?? base.rows[base.rows.length - 1]
}

export function trendRibbonMarkerOf(index: number, count: number): number | undefined {
  return index < 0 ? undefined : count <= 1 ? 500 : (index / (count - 1)) * 1000
}

export function trendDurationLinesOf(
  rows: readonly TrendRow[],
  maxDuration: number,
  top = 0,
): string[] {
  return durationPolylinesInRange(rows, maxDuration, 0, rows.length - 1, 0, top)
}

/** Duration polyline runs clipped to a rendered bar window; each point is in local SVG coordinates. */
export function durationPolylinesInRange(
  rows: readonly TrendRow[],
  maxDuration: number,
  from: number,
  to: number,
  originFrom: number,
  top = 0,
): string[] {
  const count = rows.length
  if (count === 0) return []
  const start = Math.max(0, from - 1)
  const stop = Math.min(count - 1, to + 1)
  const max = Math.max(1, maxDuration)
  const lines: string[] = []
  let run: string[] = []
  const flush = () => {
    if (run.length >= 2) lines.push(run.join(" "))
    run = []
  }
  for (let index = start; index <= stop; index++) {
    const row = rows[index]
    if (row.duration === undefined) {
      flush()
      continue
    }
    const x = (index - originFrom) * TREND_PITCH + TREND_BAR / 2
    const y = top + TREND_HEIGHT - (row.duration / max) * TREND_HEIGHT
    run.push(`${x},${Math.round(y * 100) / 100}`)
  }
  flush()
  return lines
}

/** Filter a milestone group down to the kinds the legend allows. */
export function filterMilestoneGroup(
  group: MilestoneGroup | undefined,
  filter: ReadonlySet<MilestoneKind>,
): MilestoneGroup | undefined {
  if (group === undefined || filter.size === 0) return group
  const flags = group.flags.filter((flag) => filter.has(flag.kind))
  if (flags.length === 0) return undefined
  return { ...group, flags, lead: flags[0].kind, total: flags.reduce((sum, flag) => sum + flag.count, 0) }
}

export function filterMilestoneMap(
  map: ReadonlyMap<string, MilestoneGroup>,
  filter: ReadonlySet<MilestoneKind>,
): ReadonlyMap<string, MilestoneGroup> {
  if (filter.size === 0) return map
  const next = new Map<string, MilestoneGroup>()
  for (const [id, group] of map) {
    const filtered = filterMilestoneGroup(group, filter)
    if (filtered !== undefined) next.set(id, filtered)
  }
  return next
}

export function filterRibbonMilestones(
  markers: readonly RibbonMarker[],
  filter: ReadonlySet<MilestoneKind>,
): RibbonMarker[] {
  if (filter.size === 0) return markers.slice()
  const out: RibbonMarker[] = []
  for (const item of markers) {
    const group = filterMilestoneGroup(item.group, filter)
    if (group !== undefined) out.push({ ...item, group })
  }
  return out
}

export function flaggedRowIDsOf(
  rows: readonly TrendRow[],
  groups: ReadonlyMap<string, MilestoneGroup>,
): string[] {
  const ids: string[] = []
  for (const row of rows) if (groups.has(row.id)) ids.push(row.id)
  return ids
}


