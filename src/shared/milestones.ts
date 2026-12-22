import type { EventKind, EventRow } from "./events.ts"

/** Event kinds that get a timeline flag, plus the two derived peaks. */
export type MilestoneKind = Exclude<EventKind, "inject"> | "longest" | "growth"

/** Most important first: the chart shows one glyph and folds the rest into its title. */
export const MILESTONE_PRIORITY: Record<MilestoneKind, number> = {
  error: 0,
  compaction: 1,
  ask: 2,
  spawn: 3,
  agent: 4,
  model: 5,
  skill: 6,
  longest: 7,
  growth: 8,
}

export interface MilestoneFlag {
  readonly kind: MilestoneKind
  /** Events of this kind on the row; 1 for the derived peaks. */
  readonly count: number
  /** Active time for `longest` (ms), prompt growth for `growth` (tokens). */
  readonly value?: number
  /** The events folded into this flag, oldest first. Empty for the derived peaks. */
  readonly events?: readonly EventRow[]
}

export interface MilestoneGroup {
  readonly rowID: string
  readonly flags: readonly MilestoneFlag[]
  readonly lead: MilestoneKind
  readonly total: number
}

/** The row fields flags need, shared by step and turn rows. */
export interface MilestoneRow {
  readonly id: string
  readonly at: number
  readonly turn: number
  readonly step?: number
  readonly total: number
  readonly duration?: number
  readonly afterCompaction: boolean
  readonly headerMissing?: boolean
}

interface FlagEntry {
  count: number
  value?: number
  events?: EventRow[]
}

function lastAtOrBefore(rows: readonly MilestoneRow[], at: number): MilestoneRow | undefined {
  let low = 0
  let high = rows.length - 1
  let candidate: MilestoneRow | undefined
  while (low <= high) {
    const middle = (low + high) >> 1
    const row = rows[middle]
    if (row.at <= at) {
      candidate = row
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return candidate
}

function targetOf(
  rows: readonly MilestoneRow[],
  byID: ReadonlyMap<string, MilestoneRow>,
  byTurn: ReadonlyMap<number, MilestoneRow>,
  event: EventRow,
  granularity: "step" | "turn",
): MilestoneRow | undefined {
  // A failed or interrupted request is the row it happened in, not the retry that follows.
  if (event.kind === "error") return lastAtOrBefore(rows, event.at) ?? rows[0]
  if (granularity === "turn" && event.turn !== undefined) {
    const row = byTurn.get(event.turn)
    if (row !== undefined) return row
  }
  if (event.stepID !== undefined) {
    const row = byID.get(event.stepID)
    if (row !== undefined) return row
  }
  if (event.turn !== undefined && event.step !== undefined) {
    const row = rows.find((item) => item.turn === event.turn && item.step === event.step)
    if (row !== undefined) return row
  }
  // An event after the last request (a late model switch) belongs to the row it happened during.
  return lastAtOrBefore(rows, event.at) ?? rows[0]
}

/** Fold two neighbouring groups into one aggregate marker for the overview. */
export function mergeMilestoneGroups(left: MilestoneGroup, right: MilestoneGroup): MilestoneGroup {
  const byKind = new Map<MilestoneKind, MilestoneFlag>()
  for (const flag of [...left.flags, ...right.flags]) {
    const hit = byKind.get(flag.kind)
    if (hit === undefined) {
      byKind.set(flag.kind, flag)
      continue
    }
    const events =
      hit.events === undefined && flag.events === undefined
        ? undefined
        : [...(hit.events ?? []), ...(flag.events ?? [])]
    byKind.set(flag.kind, {
      kind: flag.kind,
      count: hit.count + flag.count,
      ...(hit.value === undefined && flag.value === undefined
        ? {}
        : { value: Math.max(hit.value ?? 0, flag.value ?? 0) }),
      ...(events === undefined ? {} : { events }),
    })
  }
  const flags = [...byKind.values()].sort(
    (leftFlag, rightFlag) => MILESTONE_PRIORITY[leftFlag.kind] - MILESTONE_PRIORITY[rightFlag.kind],
  )
  return {
    rowID: left.rowID,
    flags,
    lead: flags[0].kind,
    total: flags.reduce((sum, flag) => sum + flag.count, 0),
  }
}

/** Group events and the longest/growth peaks onto the timeline rows. */
export function buildMilestones(
  rows: readonly MilestoneRow[],
  events: readonly EventRow[],
  granularity: "step" | "turn",
): ReadonlyMap<string, MilestoneGroup> {
  if (rows.length === 0) return new Map()
  const byID = new Map(rows.map((row) => [row.id, row]))
  const byTurn = new Map<number, MilestoneRow>()
  for (const row of rows) byTurn.set(row.turn, row)
  const entries = new Map<string, Map<MilestoneKind, FlagEntry>>()
  const add = (row: MilestoneRow, kind: MilestoneKind, value?: number, times = 1) => {
    let flags = entries.get(row.id)
    if (flags === undefined) {
      flags = new Map()
      entries.set(row.id, flags)
    }
    const entry = flags.get(kind)
    if (entry === undefined) {
      flags.set(kind, {
        count: times,
        ...(value === undefined ? {} : { value }),
      })
      return
    }
    entry.count += times
  }

  for (const event of events) {
    if (event.kind === "inject") continue
    const row = targetOf(rows, byID, byTurn, event, granularity)
    // One ask tool call can carry several questions; the flag counts the questions.
    const times = event.kind === "ask" ? Math.max(1, event.count ?? 1) : 1
    if (row !== undefined) {
      add(row, event.kind, undefined, times)
      ;(entries.get(row.id)!.get(event.kind)!.events ??= []).push(event)
    }
  }

  // The request-level boolean covers sessions recorded before events were scanned.
  for (const row of rows) {
    if (row.afterCompaction && !entries.get(row.id)?.has("compaction")) add(row, "compaction")
  }

  // Peaks are per context epoch: a completed compaction starts a new segment and
  // the first request after it never contributes a growth jump.
  let segmentLongest: MilestoneRow | undefined
  let segmentLongestMs = 0
  let segmentGrowth: MilestoneRow | undefined
  let segmentGrowthTokens = 0
  let previous: MilestoneRow | undefined
  const flushPeaks = () => {
    if (segmentLongest !== undefined) add(segmentLongest, "longest", segmentLongestMs)
    if (segmentGrowth !== undefined) add(segmentGrowth, "growth", segmentGrowthTokens)
  }
  for (const row of rows) {
    if (row.afterCompaction) {
      flushPeaks()
      segmentLongest = undefined
      segmentLongestMs = 0
      segmentGrowth = undefined
      segmentGrowthTokens = 0
      previous = undefined
    }
    const duration = row.duration ?? 0
    if (duration > segmentLongestMs) {
      segmentLongest = row
      segmentLongestMs = duration
    }
    // Without both headers, system and tools are missing from one side and the jump is not real.
    if (previous !== undefined && row.headerMissing !== true && previous.headerMissing !== true) {
      const value = row.total - previous.total
      if (value > segmentGrowthTokens) {
        segmentGrowth = row
        segmentGrowthTokens = value
      }
    }
    previous = row
  }
  flushPeaks()

  const groups = new Map<string, MilestoneGroup>()
  for (const [rowID, flags] of entries) {
    const list = [...flags.entries()]
      .map(([kind, entry]) => ({
        kind,
        count: entry.count,
        ...(entry.value === undefined ? {} : { value: entry.value }),
        ...(entry.events === undefined ? {} : { events: entry.events }),
      }))
      .sort((left, right) => MILESTONE_PRIORITY[left.kind] - MILESTONE_PRIORITY[right.kind])
    groups.set(rowID, {
      rowID,
      flags: list,
      lead: list[0].kind,
      total: list.reduce((sum, flag) => sum + flag.count, 0),
    })
  }
  return groups
}
