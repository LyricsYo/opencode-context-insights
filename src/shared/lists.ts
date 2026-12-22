import type { BrowserGroup, BrowserPage, BrowserPageEntry, BrowserRow } from "./browser.ts"
import { summarizeCommands, type CommandFilter, type CommandRow, type CommandSort, type CommandSummary } from "./commands.ts"
import type { Category } from "./estimate.ts"
import type { FileOpRow, FileRow } from "./files.ts"

export type ToolSort = "size" | "calls" | "name"
export const TOOL_SORTS: readonly ToolSort[] = ["size", "calls", "name"]

export type FileFilterKind = "all" | "read" | "write" | "search" | "image"
export type FileSortKind = "count" | "latest" | "lines" | "path" | "name"
export const FILE_FILTERS: readonly FileFilterKind[] = ["all", "read", "write", "search", "image"]
export const FILE_SORTS: readonly FileSortKind[] = ["count", "lines", "latest", "path", "name"]

export const isImagePath = (path: string): boolean => /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(path)

export interface PageBounds {
  readonly offset: number
  readonly limit: number
}

/** Clamp a host list page request to non-negative offsets and a bounded page size. */
export function pageBounds(total: number, offsetInput: unknown, limitInput: unknown, defaultLimit = 50): PageBounds {
  const rawOffset = typeof offsetInput === "number" && Number.isFinite(offsetInput) ? Math.floor(offsetInput) : 0
  const rawLimit = typeof limitInput === "number" && Number.isFinite(limitInput) ? Math.floor(limitInput) : defaultLimit
  const offset = Math.min(Math.max(0, rawOffset), Math.max(0, total))
  const limit = Math.max(1, Math.min(1000, rawLimit))
  return { offset, limit }
}

export function pageOf<T>(rows: readonly T[], offsetInput: unknown, limitInput: unknown, defaultLimit = 50): { readonly offset: number; readonly limit: number; readonly total: number; readonly rows: T[] } {
  const bounds = pageBounds(rows.length, offsetInput, limitInput, defaultLimit)
  return {
    offset: bounds.offset,
    limit: bounds.limit,
    total: rows.length,
    rows: rows.slice(bounds.offset, bounds.offset + bounds.limit),
  }
}

export interface FileListQuery {
  readonly query?: string
  readonly filter?: FileFilterKind
  readonly sort?: FileSortKind
  readonly offset?: number
  readonly limit?: number
}

export interface FileKindCount {
  readonly files: number
  readonly ops: number
}

export interface FileListSlice {
  readonly groupCount: number
  readonly kindCounts: Record<FileFilterKind, FileKindCount>
  readonly total: number
  readonly added: number
  readonly removed: number
  readonly offset: number
  readonly rows: FileRow[]
}

function fileMatchesFilter(row: FileRow, filter: FileFilterKind): boolean {
  if (filter === "all") return true
  if (filter === "image") return isImagePath(row.path)
  if (filter === "read") return row.reads > 0
  if (filter === "write") return row.writes > 0
  return row.searches > 0
}

function pathBase(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
  return cut >= 0 ? path.slice(cut + 1) : path
}

/** Filter, count and sort grouped file activity for one page; the host serves only the visible rows. */
export function fileListSlice(files: readonly FileRow[], query: FileListQuery): FileListSlice {
  const needle = (query.query ?? "").trim().toLowerCase()
  const searched = needle === "" ? files : files.filter((row) => row.path.toLowerCase().includes(needle))
  const kindCounts: Record<FileFilterKind, { files: number; ops: number }> = {
    all: { files: 0, ops: 0 },
    read: { files: 0, ops: 0 },
    write: { files: 0, ops: 0 },
    search: { files: 0, ops: 0 },
    image: { files: 0, ops: 0 },
  }
  for (const row of searched) {
    const ops = row.opsCount
    kindCounts.all.files += 1
    kindCounts.all.ops += ops
    if (row.reads > 0) {
      kindCounts.read.files += 1
      kindCounts.read.ops += row.reads
    }
    if (row.writes > 0) {
      kindCounts.write.files += 1
      kindCounts.write.ops += row.writes
    }
    if (row.searches > 0) {
      kindCounts.search.files += 1
      kindCounts.search.ops += row.searches
    }
    if (isImagePath(row.path)) {
      kindCounts.image.files += 1
      kindCounts.image.ops += ops
    }
  }

  const filter = query.filter ?? "all"
  const sort = query.sort ?? "count"
  const countOf = (row: FileRow) =>
    filter === "read" ? row.reads : filter === "write" ? row.writes : filter === "search" ? row.searches : row.opsCount
  const byPath = (left: FileRow, right: FileRow) => (left.path < right.path ? -1 : 1)
  const byName = (left: FileRow, right: FileRow) => {
    const leftBase = pathBase(left.path)
    const rightBase = pathBase(right.path)
    return leftBase !== rightBase ? (leftBase < rightBase ? -1 : 1) : byPath(left, right)
  }
  const byLatest = (left: FileRow, right: FileRow) => right.latestAt - left.latestAt
  const comparators: Record<FileSortKind, (left: FileRow, right: FileRow) => number> = {
    count: (left, right) => countOf(right) - countOf(left) || byLatest(left, right),
    lines: (left, right) => right.lines - left.lines || byPath(left, right),
    latest: byLatest,
    path: byPath,
    name: byName,
  }
  const shown = searched.filter((row) => fileMatchesFilter(row, filter)).sort(comparators[sort])
  let added = 0
  let removed = 0
  for (const row of shown) {
    added += row.additions
    removed += row.deletions
  }
  const page = pageOf(shown, query.offset, query.limit)
  return {
    groupCount: files.length,
    kindCounts,
    total: shown.length,
    added,
    removed,
    offset: page.offset,
    rows: page.rows,
  }
}

export interface CommandListQuery {
  readonly filter?: CommandFilter
  readonly sort?: CommandSort
  readonly query?: string
  readonly program?: string
  readonly offset?: number
  readonly limit?: number
}

export interface CommandListSlice {
  readonly summary: CommandSummary
  readonly counts: Record<CommandFilter, number>
  readonly effectiveProgram?: string
  readonly total: number
  readonly offset: number
  readonly rows: CommandRow[]
}

/** Filter, count and sort command rows for one page; the host serves only the visible rows. */
export function commandListSlice(
  commands: readonly CommandRow[],
  query: CommandListQuery,
  summaryInput?: CommandSummary,
): CommandListSlice {
  const summary = summaryInput ?? summarizeCommands(commands)
  const effectiveProgram =
    query.program !== undefined && summary.programs.some((entry) => entry.name === query.program) ? query.program : undefined
  const needle = (query.query ?? "").trim().toLowerCase()
  const matched = commands.filter((row) => {
    if (effectiveProgram !== undefined && !row.programs.includes(effectiveProgram)) return false
    if (needle === "") return true
    return `${row.command} ${row.description ?? ""} ${row.workdir ?? ""} ${row.programs.join(" ")}`
      .toLowerCase()
      .includes(needle)
  })
  const counts: Record<CommandFilter, number> = { all: 0, failed: 0, slow: 0, background: 0 }
  for (const row of matched) {
    counts.all += 1
    if (row.status === "failed") counts.failed += 1
    if ((row.duration ?? 0) >= 10_000) counts.slow += 1
    if (row.background) counts.background += 1
  }
  const filter = query.filter ?? "all"
  const filtered = matched.filter((row) =>
    filter === "failed"
      ? row.status === "failed"
      : filter === "slow"
        ? (row.duration ?? 0) >= 10_000
        : filter === "background"
          ? row.background
          : true,
  )
  const sort = query.sort ?? "latest"
  const shown =
    sort === "slowest"
      ? filtered.slice().sort((left, right) => (right.duration ?? -1) - (left.duration ?? -1) || right.at - left.at)
      : filtered.slice().sort((left, right) => right.at - left.at)
  const page = pageOf(shown, query.offset, query.limit)
  return {
    summary,
    counts,
    ...(effectiveProgram === undefined ? {} : { effectiveProgram }),
    total: shown.length,
    offset: page.offset,
    rows: page.rows,
  }
}

export function browserFocusIds(focus: string | undefined): string[] {
  if (focus === undefined || focus === "") return []
  const ids = [focus]
  if (!focus.endsWith(":result") && !focus.endsWith(":call")) ids.push(`${focus}:result`)
  const base = focus.replace(/:\d+$/, "")
  if (base !== focus) ids.push(base, `${base}:result`)
  return ids
}

export function browserRowText(row: BrowserRow, withFiles: boolean): string {
  const files = withFiles ? (row.files?.map((file) => file.name).join(" ") ?? "") : ""
  return `${row.name} ${row.preview} ${row.text ?? ""} ${row.input ?? ""} ${row.output ?? ""} ${row.description ?? ""} ${row.schema ?? ""} ${files}`.toLowerCase()
}

export interface BrowserPageQuery {
  readonly flat?: boolean
  readonly openCategory?: string
  readonly query?: string
  readonly focus?: string
  readonly sort?: ToolSort
  readonly offset?: number
  readonly limit?: number
}

/** Slice the browser rows for one page, applying the same search/sort/focus rules as the full list. */
export function browserPageOf(groups: readonly BrowserGroup[], query: BrowserPageQuery): BrowserPage {
  const needle = (query.query ?? "").trim().toLowerCase()
  const focusIds = browserFocusIds(query.focus)
  const focusSet = new Set(focusIds)
  let candidates: Array<{ readonly category: Category; readonly row: BrowserRow }>
  if (query.flat === true) {
    const rows: Array<{ readonly category: Category; readonly row: BrowserRow }> = []
    for (const group of groups) for (const row of group.rows) rows.push({ category: group.key, row })
    candidates =
      needle === ""
        ? rows
        : rows.filter(({ row }) => browserRowText(row, false).includes(needle) || focusSet.has(row.id))
    candidates = candidates.slice().sort(
      (left, right) =>
        Number(left.row.tail === true) - Number(right.row.tail === true) ||
        (right.row.position ?? 0) - (left.row.position ?? 0) ||
        right.row.at - left.row.at,
    )
  } else {
    const open = groups.find((group) => group.key === query.openCategory)
    const rows = open?.rows ?? []
    const filtered =
      needle === "" ? rows.slice() : rows.filter((row) => browserRowText(row, true).includes(needle) || focusSet.has(row.id))
    if (open?.key === "tools") {
      const sort = query.sort === "calls" ? "calls" : query.sort === "name" ? "name" : "size"
      filtered.sort((left, right) =>
        sort === "calls"
          ? (right.calls ?? 0) - (left.calls ?? 0) || left.name.localeCompare(right.name)
          : sort === "size"
            ? right.tokens - left.tokens || left.name.localeCompare(right.name)
            : left.name.localeCompare(right.name),
      )
    }
    candidates = open === undefined ? [] : filtered.map((row) => ({ category: open.key, row }))
  }
  const total = candidates.length
  let tokens = 0
  for (const entry of candidates) tokens += entry.row.tokens
  let focusIndex: number | undefined
  for (const id of focusIds) {
    const index = candidates.findIndex((entry) => entry.row.id === id)
    if (index >= 0) {
      focusIndex = index
      break
    }
  }
  const bounds = pageBounds(total, query.offset, query.limit, 200)
  const end = Math.min(total, bounds.offset + bounds.limit)
  const entries: BrowserPageEntry[] = []
  for (let index = bounds.offset; index < end; index++) entries.push({ index, ...candidates[index] })
  if (focusIndex !== undefined && (focusIndex < bounds.offset || focusIndex >= end)) {
    entries.push({ index: focusIndex, ...candidates[focusIndex] })
  }
  return {
    offset: bounds.offset,
    limit: bounds.limit,
    total,
    tokens,
    ...(focusIndex === undefined ? {} : { focusIndex }),
    entries,
  }
}

export function stripBrowserRow(row: BrowserRow): BrowserRow {
  const light: Record<string, unknown> = { ...row }
  delete light.text
  delete light.input
  delete light.output
  delete light.schema
  delete light.description
  delete light.files
  return light as unknown as BrowserRow
}

export type { FileOpRow, FileRow }
