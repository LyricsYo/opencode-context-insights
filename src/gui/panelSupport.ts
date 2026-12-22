import type { PriceBook } from "../shared/cost.ts"
import type { Category } from "../shared/estimate.ts"
import type { HeaderDetail } from "../shared/header.ts"
import type { FleetDelegation, FleetForest, FleetHead, FleetTimeline } from "../shared/fleet.ts"
import type { MilestoneKind } from "../shared/milestones.ts"
import type {
  CommandFilter,
  CommandSort,
  CommandStatus,
  CompactionRow,
  EventKind,
  EventRow,
  SessionIndex,
  StepTimingRow,
  TimingStats,
  TokenStepRow,
  TokenTurnRow,
} from "../shared/report.ts"
import { buildToolScan, buildTokenScan, EVENT_KINDS, SLOW_COMMAND_MS } from "../shared/report.ts"
import type { HeaderSummary } from "../shared/header.ts"
import {
  FILE_FILTERS,
  FILE_SORTS,
  TOOL_SORTS,
  isImagePath,
  type FileFilterKind,
  type FileSortKind,
} from "../shared/lists.ts"
import { LIST_PAGE } from "./paging.ts"
import { TREND_BAR, TREND_GAP, TREND_HEIGHT } from "./styleMetrics.ts"

export { FILE_FILTERS, FILE_SORTS, TOOL_SORTS, isImagePath }
export type { FileFilterKind, FileSortKind }
export const COMMAND_FILTERS: readonly CommandFilter[] = ["all", "failed", "slow", "background"]
export const COMMAND_GLYPH: Record<CommandStatus, { glyph: string; color: string; label: string }> = {
  running: { glyph: "●", color: "#c9a227", label: "cmds.status.running" },
  completed: { glyph: "✓", color: "#22a06b", label: "cmds.status.completed" },
  failed: { glyph: "✕", color: "#d64545", label: "cmds.status.failed" },
  killed: { glyph: "■", color: "#d64545", label: "cmds.status.killed" },
}

export const TIMING_COLOR = {
  ttft: "#3b82f6",
  reasoning: "#8b5cf6",
  text: "#ec4899",
  toolArg: "#f59e0b",
  tools: "#14b8a6",
  question: "#f97316",
  other: "#94a3b8",
} as const

export function commandDurationColor(ms: number): string | undefined {
  if (ms >= 60_000) return "#d64545"
  if (ms >= SLOW_COMMAND_MS) return "#c9a227"
  return undefined
}

export type FilePreviewKind = "html" | "markdown" | "image"
const PREVIEW_HTML_EXTENSIONS = new Set(["html", "htm"])
const PREVIEW_MARKDOWN_EXTENSIONS = new Set(["md", "markdown", "mdx"])
const PREVIEW_IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "jfif", "gif", "webp", "bmp", "ico", "avif", "tif", "tiff", "svg",
])

function fileExtensionOf(path: string): string | undefined {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
  const cut = name.lastIndexOf(".")
  return cut > 0 ? name.slice(cut + 1).toLowerCase() : undefined
}

export function filePreviewKind(path: string): FilePreviewKind | undefined {
  const ext = fileExtensionOf(path)
  if (ext === undefined) return undefined
  if (PREVIEW_HTML_EXTENSIONS.has(ext)) return "html"
  if (PREVIEW_MARKDOWN_EXTENSIONS.has(ext)) return "markdown"
  if (PREVIEW_IMAGE_EXTENSIONS.has(ext)) return "image"
  return undefined
}

export function fileHref(path: string, directory: string): string {
  if (/^([A-Za-z]:[\\/]|\\\\|\/)/.test(path)) return path
  return `${directory.replace(/[\\/]+$/, "")}/${path.replace(/^\.?[\\/]/, "")}`
}

/** Server file route for a workspace-relative path; used when local workspace reads are unavailable (web/remote). */
export function workspaceReadPath(relative: string, directory: string): string {
  const path = relative.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/")
  const query = directory === "" ? "" : `?location%5Bdirectory%5D=${encodeURIComponent(directory)}`
  return `/api/fs/read/${path}${query}`
}

function normalizeAbsolutePath(path: string): string | undefined {
  const norm = path.replaceAll("\\", "/")
  let root: string
  let rest: string
  if (/^[A-Za-z]:\//.test(norm)) {
    root = `${norm[0].toUpperCase()}:/`
    rest = norm.slice(3)
  } else if (norm.startsWith("/") && !norm.startsWith("//")) {
    root = "/"
    rest = norm.slice(1)
  } else {
    return undefined
  }
  const parts: string[] = []
  for (const part of rest.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") {
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return parts.length === 0 ? undefined : `${root}${parts.join("/")}`
}

/** Absolute path for a file outside the workspace (Windows drive or POSIX root), else undefined. */
export function absoluteFilePath(path: string, directory: string): string | undefined {
  if (directory === "" && !/^([A-Za-z]:[\\/]|\\\\|\/)/.test(path)) return undefined
  return normalizeAbsolutePath(fileHref(path, directory))
}

const PREVIEW_OUTSIDE_PREFIX = "p2."

export function outsidePreviewInstanceOf(path: string): string | undefined {
  const norm = normalizeAbsolutePath(path)
  return norm === undefined ? undefined : `${PREVIEW_OUTSIDE_PREFIX}${encodeURIComponent(norm)}`
}

export function outsidePreviewPathOf(instance: string): string | undefined {
  if (!instance.startsWith(PREVIEW_OUTSIDE_PREFIX)) return undefined
  try {
    return normalizeAbsolutePath(decodeURIComponent(instance.slice(PREVIEW_OUTSIDE_PREFIX.length)))
  } catch {
    return undefined
  }
}

export function previewInstanceTarget(instance: string): { path: string; outside: boolean } | undefined {
  const relative = previewPathOf(instance)
  if (relative !== undefined) return { path: relative, outside: false }
  const absolute = outsidePreviewPathOf(instance)
  return absolute === undefined ? undefined : { path: absolute, outside: true }
}

export function toFileUrl(href: string): string {
  return `file:///${href.replaceAll("\\", "/").replace(/^\/+/, "")}`
}

const PREVIEW_INSTANCE_PREFIX = "p1."

function normalizePreviewPath(path: string): string | undefined {
  const norm = path.replaceAll("\\", "/")
  if (norm === "" || norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) return undefined
  for (const part of norm.split("/")) {
    if (part === "" || part === "." || part === "..") return undefined
  }
  return norm
}

export function previewInstanceOf(relative: string): string | undefined {
  const norm = normalizePreviewPath(relative)
  return norm === undefined ? undefined : `${PREVIEW_INSTANCE_PREFIX}${encodeURIComponent(norm)}`
}

export function previewPathOf(instance: string): string | undefined {
  if (!instance.startsWith(PREVIEW_INSTANCE_PREFIX)) return undefined
  try {
    return normalizePreviewPath(decodeURIComponent(instance.slice(PREVIEW_INSTANCE_PREFIX.length)))
  } catch {
    return undefined
  }
}

/** Resolves a relative Markdown link against the document's workspace-relative folder; undefined for web, anchor or outside paths. */
export function resolveLocalLink(href: string, fromRelative: string): string | undefined {
  const trimmed = href.trim()
  if (trimmed === "" || trimmed.startsWith("#")) return undefined
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed) || trimmed.startsWith("//")) return undefined
  const cut = trimmed.search(/[?#]/)
  const raw = cut >= 0 ? trimmed.slice(0, cut) : trimmed
  if (raw === "" || raw.endsWith("/")) return undefined
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // Keep the raw target when a link contains a stray percent sign.
  }
  const path = decoded.replaceAll("\\", "/")
  if (path.startsWith("/")) return undefined
  const parts = fromRelative.replaceAll("\\", "/").split("/")
  parts.pop()
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      if (parts.length === 0) return undefined
      parts.pop()
      continue
    }
    parts.push(segment)
  }
  return parts.length === 0 ? undefined : parts.join("/")
}

export const FILE_GLYPHS: ReadonlyArray<{ test: RegExp; label: string; color: string }> = [
  { test: /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i, label: "IMG", color: "#8b5cf6" },
  { test: /\.(ts|tsx)$/i, label: "TS", color: "#3b82f6" },
  { test: /\.(js|jsx|mjs|cjs)$/i, label: "JS", color: "#eab308" },
  { test: /\.json$/i, label: "{}", color: "#eab308" },
  { test: /\.(md|mdx)$/i, label: "MD", color: "#94a3b8" },
  { test: /\.(css|scss|less)$/i, label: "#", color: "#38bdf8" },
  { test: /\.(html?|vue|svelte)$/i, label: "<>", color: "#f97316" },
  { test: /\.py$/i, label: "PY", color: "#22c55e" },
  { test: /\.go$/i, label: "GO", color: "#22d3ee" },
  { test: /\.rs$/i, label: "RS", color: "#f59e0b" },
  { test: /\.(sh|ps1|bat|cmd)$/i, label: "$", color: "#a3e635" },
]

export function fileGlyphOf(path: string): { label: string; color: string } {
  for (const glyph of FILE_GLYPHS) if (glyph.test.test(path)) return { label: glyph.label, color: glyph.color }
  return { label: "·", color: "#94a3b8" }
}

export function splitFilePath(path: string): { dir: string; base: string } {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"))
  return cut >= 0 ? { dir: path.slice(0, cut + 1), base: path.slice(cut + 1) } : { dir: "", base: path }
}

/** Extensions the Desktop file link handler can preview instead of launching an external app. */
export const PREVIEW_EXTENSIONS = new Set([
  "txt", "text", "log", "md", "markdown", "mdx", "html", "htm",
  "json", "jsonc", "yaml", "yml", "toml", "ini", "cfg", "conf", "csv", "tsv",
  "xml", "svg", "css", "scss", "sass", "less",
  "js", "mjs", "cjs", "ts", "mts", "cts", "jsx", "tsx", "vue", "svelte",
  "py", "rb", "go", "rs", "java", "kt", "c", "h", "cc", "cpp", "hpp", "cs", "php",
  "sh", "bash", "zsh", "ps1", "bat", "cmd", "sql", "graphql", "gql",
  "png", "jpg", "jpeg", "jfif", "gif", "webp", "bmp", "ico", "avif", "tif", "tiff",
])

export function previewableFile(path: string): boolean {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)
  const cut = name.lastIndexOf(".")
  return cut > 0 && PREVIEW_EXTENSIONS.has(name.slice(cut + 1).toLowerCase())
}

export type PanelView = "overview" | "browser" | "fleet"

/** Panel UI state that survives remounts, hot reload and session switches. */
export interface PanelUiState {
  view: PanelView
  selected?: string
  granularity: "step" | "turn"
  browserLive: boolean
  browserOpen?: Category
  browserQuery: string
  browserRowQuery: string
  browserFlat: boolean
  browserAll: boolean
  browserDelta: "off" | "step" | "turn"
  browserFocus?: string
  toolSort: "size" | "calls" | "name"
  fileFilter: FileFilterKind
  fileSort: FileSortKind
  fileQuery: string
  fileOpen?: string
  commandFilter: CommandFilter
  commandSort: CommandSort
  commandQuery: string
  commandProgram?: string
  commandOpen?: string
  trendMode: "total" | "delta"
  eventKinds: EventKind[]
  trendDuration: boolean
  trendOverview: boolean
  trendAdaptive: boolean
  trendHover?: string
  trendPreview?: string
  trendRibbonCat?: Category
  trendZoom: number
  trendPanX: number
  trendMilestoneFilter: MilestoneKind[]
  timingGranularity: "step" | "turn"
  timingAdaptive: boolean
  timingOverview: boolean
  timingHover?: string
  timingZoom: number
  timingPanX: number
  fleetPinned?: string
  fleetFocus?: string
  fleetHover?: string
  fleetMode: "timeline" | "tree"
  fleetTimelineFit: "adaptive" | "overview"
  fleetZoom: number
  fleetPanX: number
  eventLimit: number
  fileLimit: number
  fileOpsLimit: number
  commandLimit: number
  childrenLimit: number
}

export function defaultPanelUi(): PanelUiState {
  return {
    view: "overview",
    granularity: "step",
    browserLive: true,
    browserQuery: "",
    browserRowQuery: "",
    browserFlat: false,
    browserAll: false,
    browserDelta: "off",
    toolSort: "size",
    fileFilter: "all",
    fileSort: "count",
    fileQuery: "",
    commandFilter: "all",
    commandSort: "latest",
    commandQuery: "",
    trendMode: "total",
    eventKinds: [...EVENT_KINDS],
    trendDuration: true,
    trendOverview: false,
    trendAdaptive: true,
    trendZoom: 1,
    trendPanX: 0,
    trendMilestoneFilter: [],
    timingGranularity: "step",
    timingAdaptive: true,
    timingOverview: false,
    timingZoom: 1,
    timingPanX: 0,
    fleetMode: "timeline",
    fleetTimelineFit: "adaptive",
    fleetZoom: 1,
    fleetPanX: 0,
    eventLimit: LIST_PAGE,
    fileLimit: LIST_PAGE,
    fileOpsLimit: LIST_PAGE,
    commandLimit: LIST_PAGE,
    childrenLimit: LIST_PAGE,
  }
}

export interface PanelMemory {
  view: PanelView
  scroll: Map<PanelView, number>
  /** Nested scroll containers, keyed by section / expanded row. */
  sections: Map<string, { top: number; left: number }>
  trendLeft?: number
  timingLeft?: number
  fleetLeft?: number
  fleetTop?: number
  ui: PanelUiState
}

export interface PanelMemorySnapshot {
  id: string
  view: PanelView
  scroll: Array<[PanelView, number]>
  sections: Array<[string, { top: number; left: number }]>
  trendLeft?: number
  timingLeft?: number
  fleetLeft?: number
  fleetTop?: number
  ui: PanelUiState
}

const PANEL_VIEWS: readonly PanelView[] = ["overview", "browser", "fleet"]
const MILESTONE_KIND_VALUES: readonly MilestoneKind[] = ["error", "compaction", "ask", "spawn", "agent", "model", "skill", "longest", "growth"]
const OPTIONAL_UI_KEYS = [
  "selected", "browserOpen", "browserFocus", "fileOpen", "commandProgram", "commandOpen",
  "trendHover", "trendPreview", "trendRibbonCat", "timingHover", "fleetPinned", "fleetFocus", "fleetHover",
] as const

function isPanelView(value: unknown): value is PanelView {
  return typeof value === "string" && (PANEL_VIEWS as readonly string[]).includes(value)
}

function finiteOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function restoreUiState(raw: unknown): PanelUiState {
  const ui = defaultPanelUi()
  if (raw === null || typeof raw !== "object") return ui
  const source = raw as Record<string, unknown>
  for (const key of Object.keys(ui) as Array<keyof PanelUiState>) {
    if (key === "view" || key === "eventKinds" || key === "trendMilestoneFilter") continue
    const base = (ui as any)[key]
    const value = source[key]
    if (typeof base === "number") {
      if (typeof value === "number" && Number.isFinite(value)) (ui as any)[key] = value
    } else if (typeof base === "boolean") {
      if (typeof value === "boolean") (ui as any)[key] = value
    } else if (typeof value === "string") {
      ;(ui as any)[key] = value
    }
  }
  if (isPanelView(source.view)) ui.view = source.view
  if (Array.isArray(source.eventKinds)) {
    ui.eventKinds = source.eventKinds.filter((item): item is EventKind => typeof item === "string" && (EVENT_KINDS as readonly string[]).includes(item))
  }
  if (Array.isArray(source.trendMilestoneFilter)) {
    const seen = new Set<MilestoneKind>()
    for (const item of source.trendMilestoneFilter) {
      if (typeof item === "string" && (MILESTONE_KIND_VALUES as readonly string[]).includes(item)) seen.add(item as MilestoneKind)
    }
    ui.trendMilestoneFilter = [...seen]
  }
  for (const key of OPTIONAL_UI_KEYS) {
    const value = source[key]
    if (typeof value === "string") (ui as any)[key] = value
  }
  return ui
}

/** Plain-data snapshot of every remembered session's panel state, for `ctx.BindHotState`. */
export function serializePanelMemory(): PanelMemorySnapshot[] {
  const out: PanelMemorySnapshot[] = []
  for (const [id, memory] of panelMemory) {
    const snapshot: PanelMemorySnapshot = {
      id,
      view: memory.view,
      scroll: [...memory.scroll.entries()],
      sections: [...memory.sections.entries()].map(([key, section]) => [key, { top: section.top, left: section.left }]),
      ui: { ...memory.ui, eventKinds: [...memory.ui.eventKinds], trendMilestoneFilter: [...memory.ui.trendMilestoneFilter] },
    }
    const trendLeft = finiteOrUndefined(memory.trendLeft)
    if (trendLeft !== undefined) snapshot.trendLeft = trendLeft
    const timingLeft = finiteOrUndefined(memory.timingLeft)
    if (timingLeft !== undefined) snapshot.timingLeft = timingLeft
    const fleetLeft = finiteOrUndefined(memory.fleetLeft)
    if (fleetLeft !== undefined) snapshot.fleetLeft = fleetLeft
    const fleetTop = finiteOrUndefined(memory.fleetTop)
    if (fleetTop !== undefined) snapshot.fleetTop = fleetTop
    out.push(snapshot)
  }
  return out
}

/** Restores a snapshot from `serializePanelMemory`, ignoring malformed or stale entries. */
export function restorePanelMemory(raw: unknown): void {
  panelMemory.clear()
  if (!Array.isArray(raw)) return
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue
    const entry = item as Partial<PanelMemorySnapshot>
    if (typeof entry.id !== "string" || entry.id === "") continue
    const memory: PanelMemory = {
      view: isPanelView(entry.view) ? entry.view : "overview",
      scroll: new Map(),
      sections: new Map(),
      ui: restoreUiState(entry.ui),
    }
    if (Array.isArray(entry.scroll)) {
      for (const pair of entry.scroll) {
        if (!Array.isArray(pair)) continue
        const [view, top] = pair
        const offset = finiteOrUndefined(top)
        if (isPanelView(view) && offset !== undefined) memory.scroll.set(view, offset)
      }
    }
    if (Array.isArray(entry.sections)) {
      for (const pair of entry.sections) {
        if (!Array.isArray(pair)) continue
        const [key, section] = pair
        if (typeof key !== "string" || key === "" || section === null || typeof section !== "object") continue
        const top = finiteOrUndefined((section as { top?: unknown }).top)
        const left = finiteOrUndefined((section as { left?: unknown }).left)
        if (top !== undefined && left !== undefined) memory.sections.set(key, { top, left })
      }
    }
    const trendLeft = finiteOrUndefined(entry.trendLeft)
    if (trendLeft !== undefined) memory.trendLeft = trendLeft
    const timingLeft = finiteOrUndefined(entry.timingLeft)
    if (timingLeft !== undefined) memory.timingLeft = timingLeft
    const fleetLeft = finiteOrUndefined(entry.fleetLeft)
    if (fleetLeft !== undefined) memory.fleetLeft = fleetLeft
    const fleetTop = finiteOrUndefined(entry.fleetTop)
    if (fleetTop !== undefined) memory.fleetTop = fleetTop
    panelMemory.set(entry.id, memory)
  }
  while (panelMemory.size > 32) panelMemory.delete(panelMemory.keys().next().value as string)
}

/** Survives panel remounts, e.g. when a file preview opens its own side tab and the user comes back. */
export const panelMemory = new Map<string, PanelMemory>()

export function panelMemoryOf(sessionID: string): PanelMemory {
  let entry = panelMemory.get(sessionID)
  if (entry === undefined) {
    entry = { view: "overview", scroll: new Map(), sections: new Map(), ui: defaultPanelUi() }
    panelMemory.set(sessionID, entry)
    // shortcut: keep the last 32 sessions; older ones start over after a remount.
    if (panelMemory.size > 32) panelMemory.delete(panelMemory.keys().next().value as string)
  }
  return entry
}

export function resetPanelMemory(): void {
  panelMemory.clear()
}

export const STEP_OPTION_MAX = 200
/** Completed steps / tool events are coalesced so a burst costs one structural rescan. */
export const STRUCTURE_MS = 150
export const NO_TREND_ROWS: Array<TokenStepRow | TokenTurnRow> = []
export const NO_EVENTS: EventRow[] = []
export const NO_TOKEN_SCAN: ReturnType<typeof buildTokenScan> = {
  steps: [],
  generated: { reasoning: 0, answers: 0, calls: 0 },
  tools: [],
}
const EMPTY_EVENT_COUNTS: Record<EventKind, number> = {
  inject: 0, skill: 0, compaction: 0, model: 0, agent: 0, ask: 0, spawn: 0, error: 0,
}
export const NO_SESSION_INDEX: SessionIndex = {
  steps: [],
  scan: NO_TOKEN_SCAN,
  turnCount: 0,
  eventCounts: EMPTY_EVENT_COUNTS,
  eventTotal: 0,
}
export const NO_TOOL_SCAN: ReturnType<typeof buildToolScan> = { commands: [], files: [] }
export const NO_TOKEN_TURNS: TokenTurnRow[] = []
export const NO_TURN_COUNTS: ReadonlyMap<number, number> = new Map<number, number>()
export const NO_STEP_TIMING: StepTimingRow[] = []
export const NO_STEP_OPTIONS: Array<{ id: string; label: string }> = []
export const NO_COST_STATS: ReturnType<typeof import("../shared/cost.ts").buildCost> = {
  total: 0, average: 0, steps: 0, estimated: 0, fallback: 0,
}
export const NO_TIMING_STATS: TimingStats = {
  gen: 0, reasoning: 0, text: 0, toolArgs: 0, split: false, genLeftover: 0,
  reasoningBlocks: 0, textBlocks: 0, toolArgBlocks: 0, tool: 0, toolCalls: 0,
  question: 0, delegation: 0, overhead: 0, wall: 0, active: 0, other: 0, ttftSteps: 0, steps: 0,
  output: 0, decoded: 0, rate: 0,
}
export const NO_CHILDREN: ReturnType<typeof import("../shared/report.ts").buildChildren> = []
export const NO_FILE_COUNTS = { read: 0, write: 0, search: 0 }
export const NO_COMPACTIONS: CompactionRow[] = []
export const NO_FLEET_FOREST: FleetForest = { nodes: [], edges: [], rootID: "", solo: true }
export const NO_FLEET_HUES: ReadonlyMap<string, string> = new Map<string, string>()
export const NO_FLEET_HEADS: ReadonlyMap<string, FleetHead> = new Map<string, FleetHead>()
export const NO_FLEET_DELEGATIONS: ReadonlyMap<string, readonly FleetDelegation[]> = new Map<string, readonly FleetDelegation[]>()
export const NO_FLEET_TIMELINE: FleetTimeline = {
  rows: [], start: 0, end: 1, now: 0, ticks: [], buckets: [], peak: 0, links: [], segments: [],
  active: 0, activeSum: 0,
}

/** Pure visible window calculation for a horizontally scrolled chart. */
export function visibleWindowOf(scrollLeft: number, clientWidth: number, count: number): { from: number; to: number } | undefined {
  if (count === 0 || clientWidth <= 0) return undefined
  const pitch = TREND_BAR + TREND_GAP
  const from = Math.max(0, Math.floor(scrollLeft / pitch))
  const to = Math.min(count - 1, Math.max(from, Math.floor((scrollLeft + clientWidth - 1) / pitch)))
  return { from, to }
}

/** Scroll offset that brings `index` into the middle of a window, clamped to the content. */
export function revealScrollLeft(scrollLeft: number, clientWidth: number, contentWidth: number, index: number | undefined, count: number): number {
  if (index === undefined || index < 0 || index >= count || clientWidth <= 0) return scrollLeft
  const pitch = TREND_BAR + TREND_GAP
  const left = index * pitch
  const right = left + TREND_BAR
  if (left >= scrollLeft && right <= scrollLeft + clientWidth) return scrollLeft
  return Math.max(0, Math.min(Math.max(0, contentWidth - clientWidth), left - (clientWidth - TREND_BAR) / 2))
}

export function stackedRibbon(
  count: number,
  order: readonly string[],
  max: number,
  valueAt: (index: number, key: string) => number,
  // shortcut: the background ribbon samples at most 320 columns; raise if pixel-accurate edges matter.
  maxPoints = 320,
): Array<{ key: string; points: string }> {
  if (count === 0) return []
  const width = 1000
  const height = TREND_HEIGHT
  const xOf = (index: number) => (index / (count - 1)) * width
  const step = Math.max(1, Math.ceil(count / maxPoints))
  const indices: number[] = []
  for (let index = 0; index < count; index += step) indices.push(index)
  if (indices[indices.length - 1] !== count - 1) indices.push(count - 1)
  const acc = new Array<number>(indices.length).fill(0)
  const polygons: Array<{ key: string; points: string }> = []
  for (const key of order) {
    const lower = acc.slice()
    let band = false
    for (let slot = 0; slot < indices.length; slot++) {
      const value = valueAt(indices[slot], key)
      if (value > 0) band = true
      acc[slot] += value
    }
    if (!band) continue
    if (count === 1) {
      const topY = height - (acc[0] / max) * height
      const bottomY = height - (lower[0] / max) * height
      polygons.push({ key, points: `0,${topY} ${width},${topY} ${width},${bottomY} 0,${bottomY}` })
      continue
    }
    const top: string[] = []
    const bottom: string[] = []
    for (let slot = 0; slot < indices.length; slot++) {
      const x = xOf(indices[slot])
      top.push(`${x},${height - (acc[slot] / max) * height}`)
      bottom.push(`${x},${height - (lower[slot] / max) * height}`)
    }
    polygons.push({ key, points: [...top, ...bottom.reverse()].join(" ") })
  }
  return polygons
}

export const headerCache = new Map<string, HeaderDetail>()
/** Card heads survive tab switches and panel remounts; keys include the node's log signature. */
export const fleetHeadCache = new Map<string, FleetHead>()

export type { HeaderSummary, PriceBook }
