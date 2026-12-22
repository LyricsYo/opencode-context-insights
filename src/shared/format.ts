

export function fmt(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 10_000) return `${Math.round(value / 1000)}k`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(Math.round(value))
}

export function percent(value: number, total: number): string {
  return total > 0 ? `${Math.round((value / total) * 100)}%` : "—"
}

/** Percentage with two decimals, for metrics where rounding to 1% hides the difference. */
export function percent2(value: number, total: number): string {
  return total > 0 ? `${((value / total) * 100).toFixed(2)}%` : "—"
}

export type UtcOffsetAt = (at: number) => number

const localOffsetAt: UtcOffsetAt = (at) => -new Date(at).getTimezoneOffset() * 60
let utcOffsetAt: UtcOffsetAt = localOffsetAt

/** Install the client's UTC offset in seconds (e.g. System.UtcOffset) for displayed times. */
export function setUtcOffset(resolver?: UtcOffsetAt): void {
  utcOffsetAt = resolver ?? localOffsetAt
}

const pad2 = (value: number) => String(value).padStart(2, "0")

/** Wall-clock fields of `at` in the installed client time zone. */
export function localTimeParts(at: number) {
  const date = new Date(at + utcOffsetAt(at) * 1000)
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  }
}

/** Local date and time, e.g. 11-16 09:41; use stamp() when the year matters. */
export function clock(at: number): string {
  const part = localTimeParts(at)
  return `${pad2(part.month)}-${pad2(part.day)} ${pad2(part.hour)}:${pad2(part.minute)}`
}

/** Full local date and time, e.g. 2026-11-13 09:41:07. */
export function stamp(at: number): string {
  const part = localTimeParts(at)
  return `${part.year}-${pad2(part.month)}-${pad2(part.day)} ${pad2(part.hour)}:${pad2(part.minute)}:${pad2(part.second)}`
}

export function span(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—"
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 3_600_000) {
    const minutes = Math.floor(ms / 60_000)
    const seconds = Math.round((ms - minutes * 60_000) / 1000)
    return `${minutes}m${String(seconds).padStart(2, "0")}s`
  }
  const hours = Math.floor(ms / 3_600_000)
  const minutes = Math.floor((ms - hours * 3_600_000) / 60_000)
  return `${hours}h${String(minutes).padStart(2, "0")}m`
}
