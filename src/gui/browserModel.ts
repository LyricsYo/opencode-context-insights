import type { BrowserRequest, BrowserResponse, BrowserScopeInput } from "../shared/analysis.ts"
import { CATEGORY_ORDER, type Category } from "../shared/estimate.ts"
import { browserFocusIds } from "../shared/lists.ts"
import {
  clock,
  EVENT_KINDS,
  fmt,
  groupDeltas,
  SLOW_COMMAND_MS,
  span,
  summarizeCommands,
  type BrowserGroup,
  type BrowserRow,
  type CommandFilter,
  type CommandRow,
  type CommandSort,
  type CommandSummary,
  type EventKind,
  type EventRow,
  type FileRow,
  type StepRow,
} from "../shared/report.ts"
import { headerTimeOf, type SessionBase } from "./derive.ts"
import {
  isImagePath,
  splitFilePath,
  STEP_OPTION_MAX,
  type FileFilterKind,
  type FileSortKind,
  type PanelUiState,
} from "./panelSupport.ts"
import type { Dataset } from "./state.ts"
import type { BrowserDetailBase } from "./data.ts"

export type Translate = (key: string, args?: Record<string, any>) => string

export interface CommonScope {
  readonly selectedID?: string
  readonly selectedStep?: StepRow
  readonly previewStep?: StepRow
  readonly browserStep?: StepRow
  readonly stepScope?: string
}

export function scopeOf(base: SessionBase, ui: PanelUiState): CommonScope {
  const selectedID = ui.selected ?? base.latest?.id
  const selectedStep = selectedID === undefined ? undefined : base.stepByID.get(selectedID)
  const previewStep = ui.trendPreview === undefined ? undefined : base.stepByID.get(ui.trendPreview)
  const browserStep = previewStep ?? (ui.browserLive ? undefined : selectedStep)
  const stepScope = browserStep === undefined ? undefined : `T${browserStep.turn} S${browserStep.step}`
  return { selectedID, selectedStep, previewStep, browserStep, stepScope }
}

export function stepOptionsFor(base: SessionBase, ui: PanelUiState): Array<{ id: string; label: string }> {
  const rows = base.steps
  const option = (step: StepRow) => ({
    id: step.id,
    label: `T${step.turn || "?"} S${step.step} · ${clock(step.at)} · ${fmt(step.prompt)}`,
  })
  if (rows.length <= STEP_OPTION_MAX) return rows.map(option)
  const newest = rows.length - STEP_OPTION_MAX
  const pinned = ui.browserLive ? undefined : ui.selected
  const index = pinned === undefined ? -1 : rows.findIndex((step) => step.id === pinned)
  // Keep the pinned step inside the list even when it is older than the newest window.
  const from = index >= 0 && index < newest ? Math.max(0, index - (STEP_OPTION_MAX >> 1)) : newest
  return rows.slice(from, from + STEP_OPTION_MAX).map(option)
}

export function messageOrderFor(ds: { cache: Record<string, any> }, base: SessionBase): Map<string, number> {
  const cached = ds.cache.messageOrder as { key?: string; value: Map<string, number> } | undefined
  if (cached?.key === base.key && cached.value !== undefined) return cached.value
  const value = new Map<string, number>()
  base.messageIds.forEach((id, index) => value.set(id, index))
  ds.cache.messageOrder = { key: base.key, value }
  return value
}

const stampsCache = new WeakMap<SessionBase, Map<string, { turn: number; step: number }>>()

export function stepStampsFor(base: SessionBase): Map<string, { turn: number; step: number }> {
  const cached = stampsCache.get(base)
  if (cached !== undefined) return cached
  const map = new Map<string, { turn: number; step: number }>()
  for (const step of base.steps) map.set(step.id, { turn: step.turn, step: step.step })
  stampsCache.set(base, map)
  return map
}

export function deltaBaseOf(
  ui: PanelUiState,
  steps: readonly StepRow[],
  current: StepRow | undefined,
): StepRow | undefined {
  const mode = ui.browserDelta
  if (mode === "off" || ui.browserLive) return undefined
  if (current === undefined) return undefined
  const index = steps.findIndex((row) => row.id === current.id)
  if (index <= 0) return undefined
  if (mode === "step") return steps[index - 1]
  for (let at = index - 1; at >= 0; at--) {
    if (steps[at].turn < current.turn) return steps[at]
  }
  return undefined
}

function headerStateOf(ds: Dataset): BrowserScopeInput["headerState"] {
  return ds.header === null ? "missing" : ds.header === undefined ? "pending" : "ready"
}

export function browserScopeInput(
  ds: Dataset,
  ui: PanelUiState,
  base: SessionBase,
  stepID: string | undefined,
  includeStep: boolean,
): BrowserDetailBase {
  const at = headerTimeOf(
    { view: "browser", browserLive: ui.browserLive, selected: ui.selected, trendPreview: ui.trendPreview },
    base.steps,
    base.latest,
    base.latestDone,
  )
  return {
    sessionID: ds.id,
    includeStep,
    headerState: headerStateOf(ds),
    ...(stepID === undefined ? {} : { stepID }),
    ...(at === undefined ? {} : { headerAt: at }),
  }
}

export function browserRequestOf(
  baseInput: BrowserDetailBase,
  ui: PanelUiState,
  page?: { offset: number; limit: number },
): BrowserRequest {
  const paging = page === undefined
    ? {}
    : {
        offset: page.offset,
        limit: page.limit,
        sort: ui.toolSort,
        ...(ui.browserFocus === undefined || ui.browserFocus === "" ? {} : { focus: ui.browserFocus }),
      }
  if (ui.browserFlat) {
    const query = ui.browserQuery.trim()
    return {
      ...baseInput,
      flat: true,
      ...(query === "" ? {} : { query }),
      ...paging,
    }
  }
  const query = ui.browserOpen === undefined ? "" : ui.browserRowQuery.trim()
  return {
    ...baseInput,
    ...(ui.browserOpen === undefined ? {} : { openCategory: ui.browserOpen }),
    ...(query === "" ? {} : { query }),
    ...paging,
  }
}

export function browserScopeKeyOf(ds: Dataset, input: BrowserDetailBase): string {
  return [
    ds.revision,
    ds.directory,
    ds.headersLoaded ? 1 : 0,
    ds.headers?.length ?? 0,
    ds.headerKey ?? "",
    input.stepID ?? "",
    input.includeStep ? 1 : 0,
    input.headerState,
    input.headerAt ?? "",
  ].join("|")
}

export function browserRequestKeyOf(ds: Dataset, input: any): string {
  const query = typeof input.query === "string" ? input.query.trim().toLowerCase() : ""
  return `${browserScopeKeyOf(ds, input)}|${input.flat === true ? 1 : 0}|${input.openCategory ?? ""}|${query}|${input.sort ?? ""}|${input.focus ?? ""}|${input.offset ?? ""}|${input.limit ?? ""}`
}

export function browserDetailInputOf(input: BrowserDetailBase): BrowserDetailBase {
  return {
    sessionID: input.sessionID,
    includeStep: input.includeStep,
    headerState: input.headerState,
    ...(input.stepID === undefined ? {} : { stepID: input.stepID }),
    ...(input.headerAt === undefined ? {} : { headerAt: input.headerAt }),
  }
}

export interface FlatBrowserRow {
  readonly row: BrowserRow
  readonly category: Category
}

export { browserFocusIds }

export function browserFocusMatch(
  groups: readonly BrowserGroup[],
  focus: string | undefined,
): { readonly group: Category; readonly row: BrowserRow } | undefined {
  for (const id of browserFocusIds(focus)) {
    for (const group of groups) {
      const row = group.rows.find((item) => item.id === id)
      if (row !== undefined) return { group: group.key, row }
    }
  }
  return undefined
}

export interface BrowserDerived {
  readonly groups: BrowserGroup[]
  readonly total: number
  readonly provider?: number
  readonly deltas: ReturnType<typeof groupDeltas>
  readonly signed: (value: number) => string
  readonly openRows: BrowserRow[]
  readonly openTokens: number
  readonly openShown: BrowserRow[]
  readonly flatRows: FlatBrowserRow[]
  readonly flatTokens: number
  readonly flatShown: FlatBrowserRow[]
}

const EMPTY_GROUPS: BrowserGroup[] = CATEGORY_ORDER.map((key) => ({ key, rows: [], tokens: 0 }))

export function browserDerivedOf(
  base: SessionBase,
  ui: PanelUiState,
  scope: CommonScope,
  response: BrowserResponse | undefined,
  exact: boolean,
  deltaResponse?: BrowserResponse,
): BrowserDerived {
  const groups = response?.groups ?? EMPTY_GROUPS
  const total = groups.reduce((sum, group) => sum + group.tokens, 0)
  const provider =
    ui.trendPreview !== undefined
      ? scope.previewStep?.prompt
      : ui.browserLive
        ? base.latestDone?.prompt
        : scope.selectedStep?.prompt

  const deltaBase = deltaBaseOf(ui, base.steps, scope.browserStep)
  const deltaGroups = deltaBase === undefined ? undefined : deltaResponse?.groups
  const deltas = groupDeltas(groups, deltaGroups)
  const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${fmt(Math.abs(value))}`

  const matchSet =
    exact && response?.match !== undefined ? new Set(response.match) : undefined
  const focusIds = browserFocusIds(ui.browserFocus)

  const lightMatch = (row: BrowserRow, needle: string): boolean =>
    needle === "" ||
    row.name.toLowerCase().includes(needle) ||
    row.preview.toLowerCase().includes(needle) ||
    (row.status?.toLowerCase().includes(needle) ?? false)
  const rowsOf = (group: BrowserGroup): BrowserRow[] => {
    const needle = ui.browserRowQuery.trim().toLowerCase()
    let rows = group.rows.slice()
    if (needle !== "") {
      if (matchSet !== undefined) {
        rows = rows.filter((row) => matchSet.has(row.id) || focusIds.includes(row.id))
      } else if (!exact || response?.match === undefined) {
        // Keep the list roughly filtered until the host returns the authoritative full-text matches.
        rows = rows.filter((row) => lightMatch(row, needle) || focusIds.includes(row.id))
      }
    }
    if (group.key === "tools") {
      const sort = ui.toolSort
      rows = rows.slice().sort((left, right) =>
        sort === "calls"
          ? (right.calls ?? 0) - (left.calls ?? 0) || left.name.localeCompare(right.name)
          : sort === "size"
            ? right.tokens - left.tokens || left.name.localeCompare(right.name)
            : left.name.localeCompare(right.name),
      )
    }
    return rows
  }

  const shownWithFocus = <T>(rows: readonly T[], idOf: (row: T) => string): T[] => {
    if (ui.browserAll) return rows.slice()
    const shown = rows.slice(0, 200)
    if (focusIds.length === 0) return shown
    const index = rows.findIndex((row) => focusIds.includes(idOf(row)))
    if (index < 0 || index < shown.length) return shown
    return [...rows.slice(0, 199), rows[index]]
  }

  const openGroup = groups.find((group) => group.key === ui.browserOpen)
  const openRows = openGroup === undefined ? [] : rowsOf(openGroup)
  const openTokens = openRows.reduce((sum, row) => sum + row.tokens, 0)
  const openShown = shownWithFocus(openRows, (row) => row.id)

  const flatRows: FlatBrowserRow[] = (() => {
    if (!ui.browserFlat) return []
    const needle = ui.browserQuery.trim().toLowerCase()
    const rows = groups.flatMap((group) => group.rows.map((row) => ({ row, category: group.key })))
    const matched =
      needle === ""
        ? rows
        : matchSet !== undefined
          ? rows.filter(({ row }) => matchSet.has(row.id) || focusIds.includes(row.id))
          : !exact || response?.match === undefined
            ? rows.filter(({ row }) => lightMatch(row, needle) || focusIds.includes(row.id))
            : rows
    return matched.sort(
      (left, right) =>
        Number(left.row.tail === true) - Number(right.row.tail === true) ||
        (right.row.position ?? 0) - (left.row.position ?? 0) ||
        right.row.at - left.row.at,
    )
  })()
  const flatTokens = flatRows.reduce((sum, item) => sum + item.row.tokens, 0)
  const flatShown = shownWithFocus(flatRows, (item) => item.row.id)

  return {
    groups,
    total,
    provider,
    deltas,
    signed,
    openRows,
    openTokens,
    openShown,
    flatRows,
    flatTokens,
    flatShown,
  }
}

export function toggleEventKindOf(current: readonly EventKind[], kind: EventKind): EventKind[] {
  if (current.length === EVENT_KINDS.length) return [kind]
  if (!current.includes(kind)) return [...current, kind]
  return current.length === 1 ? [...EVENT_KINDS] : current.filter((item) => item !== kind)
}

export function filteredEventsOf(events: readonly EventRow[], kinds: readonly EventKind[]): EventRow[] {
  return kinds.length === EVENT_KINDS.length ? events.slice() : events.filter((event) => kinds.includes(event.kind))
}

export function eventLabelOf(t: Translate, event: EventRow): string {
  if (event.kind === "compaction") {
    const reason = event.reason === "auto" ? t("event.reason.auto") : t("event.reason.manual")
    if (event.status === "completed") return `${reason} · ${t("ev.compaction", { count: String(event.count ?? 0) })}`
    if (event.status === "failed") return `${reason} · ${t("ev.compactionFailed")}`
    return `${reason} · ${t("ev.compactionRunning")}`
  }
  if (event.kind === "inject") {
    return [event.name, event.detail].filter((part): part is string => part !== undefined && part !== "").join(" · ")
  }
  if (event.kind === "skill") return event.name ?? ""
  if (event.kind === "ask" || event.kind === "spawn") {
    return [event.name, event.detail].filter((part): part is string => part !== undefined && part !== "").join(" · ")
  }
  if (event.kind === "model") return t("ev.model", { from: event.from ?? "?", to: event.to ?? "?" })
  if (event.kind === "agent") return t("ev.agent", { from: event.from ?? "?", to: event.to ?? "?" })
  return event.status === "interrupted" ? t("ev.interrupted") : (event.error ?? t("ev.failed"))
}

export function eventAtOf(t: Translate, event: EventRow): string | undefined {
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

export interface FileKindCount {
  readonly files: number
  readonly ops: number
}

export interface FilesDerived {
  readonly groupCount: number
  readonly kindCounts: Record<FileFilterKind, FileKindCount>
  readonly shown: FileRow[]
  readonly hint: string
  readonly stamps: Map<string, { turn: number; step: number }>
}

function fileMatchesFilter(row: FileRow, filter: FileFilterKind): boolean {
  if (filter === "all") return true
  if (filter === "image") return isImagePath(row.path)
  if (filter === "read") return row.reads > 0
  if (filter === "write") return row.writes > 0
  return row.searches > 0
}

interface FilesDerivedCore {
  readonly groupCount: number
  readonly kindCounts: Record<FileFilterKind, FileKindCount>
  readonly shown: FileRow[]
  readonly stamps: Map<string, { turn: number; step: number }>
  readonly files: number
  readonly added: number
  readonly removed: number
}

const filesDerivedCache = new WeakMap<
  SessionBase,
  {
    readonly order: Map<string, number>
    readonly scan: SessionBase["toolScan"]
    readonly key: string
    readonly value: FilesDerivedCore
  }
>()

export function filesDerivedOf(
  base: SessionBase,
  ui: PanelUiState,
  scope: CommonScope,
  directory: string,
  order: Map<string, number>,
  t: Translate,
): FilesDerived {
  const key = [ui.fileFilter, ui.fileSort, ui.fileQuery, directory, scope.browserStep?.id ?? "", scope.stepScope ?? ""].join("|")
  const hit = filesDerivedCache.get(base)
  let core: FilesDerivedCore
  if (hit !== undefined && hit.order === order && hit.scan === base.toolScan && hit.key === key) {
    core = hit.value
  } else {
    const allGroups: readonly FileRow[] = base.toolScan?.files ?? []
    const cutoff = scope.browserStep === undefined ? undefined : order.get(scope.browserStep.id)
    let fileGroups: readonly FileRow[]
    if (cutoff === undefined) {
      fileGroups = allGroups
    } else {
      const scoped: FileRow[] = []
      for (const row of allGroups) {
        const ops = row.ops.filter((op) => {
          const index = order.get(op.messageID)
          return index !== undefined && index <= cutoff
        })
        if (ops.length === 0) continue
        let reads = 0
        let writes = 0
        let searches = 0
        let additions = 0
        let deletions = 0
        let latestAt = 0
        for (const op of ops) {
          if (op.kind === "read") reads += 1
          else if (op.kind === "write") writes += 1
          else searches += 1
          additions += op.additions
          deletions += op.deletions
          latestAt = Math.max(latestAt, op.at)
        }
        scoped.push({
          path: row.path,
          reads,
          writes,
          searches,
          additions,
          deletions,
          opsCount: ops.length,
          lines: additions + deletions,
          latestAt,
          ops,
        })
      }
      fileGroups = scoped
    }
    const needle = ui.fileQuery.trim().toLowerCase()
    const searched = needle === "" ? fileGroups : fileGroups.filter((row) => row.path.toLowerCase().includes(needle))

    const kindCounts: Record<FileFilterKind, { files: number; ops: number }> = {
      all: { files: 0, ops: 0 },
      read: { files: 0, ops: 0 },
      write: { files: 0, ops: 0 },
      search: { files: 0, ops: 0 },
      image: { files: 0, ops: 0 },
    }
    for (const row of searched) {
      kindCounts.all.files += 1
      kindCounts.all.ops += row.ops.length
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
        kindCounts.image.ops += row.ops.length
      }
    }

    const filter = ui.fileFilter
    const countOf = (row: FileRow) =>
      filter === "read" ? row.reads : filter === "write" ? row.writes : filter === "search" ? row.searches : row.opsCount
    const latestOf = (row: FileRow) => row.latestAt
    const linesOf = (row: FileRow) => row.lines
    const pathOf = (row: FileRow) => row.path
    const byPath = (left: FileRow, right: FileRow) => (pathOf(left) < pathOf(right) ? -1 : 1)
    const baseOf = (row: FileRow) => splitFilePath(pathOf(row)).base
    const byName = (left: FileRow, right: FileRow) => {
      const leftBase = baseOf(left)
      const rightBase = baseOf(right)
      return leftBase !== rightBase ? (leftBase < rightBase ? -1 : 1) : byPath(left, right)
    }
    const byLatest = (left: FileRow, right: FileRow) => latestOf(right) - latestOf(left)
    const comparators: Record<FileSortKind, (left: FileRow, right: FileRow) => number> = {
      count: (left, right) => countOf(right) - countOf(left) || byLatest(left, right),
      lines: (left, right) => linesOf(right) - linesOf(left) || byPath(left, right),
      latest: byLatest,
      path: byPath,
      name: byName,
    }
    const shown = searched.filter((row) => fileMatchesFilter(row, filter)).sort(comparators[ui.fileSort])

    let added = 0
    let removed = 0
    for (const row of shown) {
      added += row.additions
      removed += row.deletions
    }
    core = {
      groupCount: fileGroups.length,
      kindCounts,
      shown,
      stamps: stepStampsFor(base),
      files: shown.length,
      added,
      removed,
    }
    filesDerivedCache.set(base, { order, scan: base.toolScan, key, value: core })
  }

  const baseHint =
    scope.stepScope === undefined
      ? t("files.hint", { count: String(core.files) })
      : t("files.hintStep", { step: scope.stepScope, count: String(core.files) })
  const hint = core.added + core.removed > 0 ? `${baseHint} · +${fmt(core.added)} −${fmt(core.removed)}` : baseHint

  return {
    groupCount: core.groupCount,
    kindCounts: core.kindCounts,
    shown: core.shown,
    hint,
    stamps: core.stamps,
  }
}

export interface CommandPatch {
  readonly filter?: CommandFilter
  readonly sort?: CommandSort
  readonly query?: string
  readonly program?: string
}

export interface CommandAttentionSpec {
  readonly key: string
  readonly labelKey: string
  readonly value: string
  readonly count: string
  readonly on: boolean
  readonly patch: CommandPatch
}

export function commandAttentionOf(
  summary: CommandSummary,
  current: { readonly filter: CommandFilter; readonly sort: CommandSort; readonly query: string; readonly program?: string },
): CommandAttentionSpec[] {
  const attention: CommandAttentionSpec[] = []
  const push = (
    key: string,
    labelKey: string,
    value: string,
    count: string,
    patch: CommandPatch,
  ) => {
    const on =
      (patch.filter ?? "all") === current.filter &&
      (patch.sort ?? "latest") === current.sort &&
      (patch.query ?? "") === current.query &&
      (patch.program ?? undefined) === current.program
    attention.push({ key, labelKey, value, count, on, patch })
  }
  if (summary.slowest !== undefined) {
    push("slowest", "cmds.rail.slowest", summary.slowest.preview, span(summary.slowest.ms), {
      sort: "slowest",
      query: summary.slowest.preview,
    })
  }
  if (summary.failing !== undefined) {
    push("failing", "cmds.rail.failing", summary.failing.program, `×${summary.failing.count}`, {
      filter: "failed",
      program: summary.failing.program,
      query: summary.failing.program,
    })
  }
  if (summary.repeats !== undefined) {
    push("repeats", "cmds.rail.repeats", summary.repeats.preview, `×${summary.repeats.count}`, {
      query: summary.repeats.preview,
    })
  }
  if (summary.background > 0) {
    push("background", "cmds.rail.bgRuns", "", `×${summary.background}`, { filter: "background" })
  }
  return attention
}

export interface CommandsDerived {
  readonly commands: CommandRow[]
  readonly summary: CommandSummary
  readonly matched: CommandRow[]
  readonly counts: Record<CommandFilter, number>
  readonly shown: CommandRow[]
  readonly effectiveProgram?: string
  readonly attention: CommandAttentionSpec[]
}

const commandsDerivedCache = new WeakMap<
  SessionBase,
  {
    readonly order: Map<string, number>
    readonly scan: SessionBase["toolScan"]
    readonly key: string
    readonly value: CommandsDerived
  }
>()

export function commandsDerivedOf(
  base: SessionBase,
  ui: PanelUiState,
  scope: CommonScope,
  order: Map<string, number>,
): CommandsDerived {
  const key = [
    ui.commandFilter,
    ui.commandSort,
    ui.commandQuery,
    ui.commandProgram ?? "",
    scope.browserStep?.id ?? "",
  ].join("|")
  const hit = commandsDerivedCache.get(base)
  if (hit !== undefined && hit.order === order && hit.scan === base.toolScan && hit.key === key) return hit.value
  const allCommands: readonly CommandRow[] = base.toolScan?.commands ?? []
  const cutoff = scope.browserStep === undefined ? undefined : order.get(scope.browserStep.id)
  const commands: readonly CommandRow[] =
    cutoff === undefined
      ? allCommands
      : allCommands.filter((row) => {
          const index = order.get(row.messageID)
          return index !== undefined && index <= cutoff
        })
  const summary =
    cutoff === undefined && base.toolScan?.commandSummary !== undefined
      ? base.toolScan.commandSummary
      : summarizeCommands(commands)
  const effectiveProgram =
    ui.commandProgram !== undefined && summary.programs.some((entry) => entry.name === ui.commandProgram)
      ? ui.commandProgram
      : undefined
  const needle = ui.commandQuery.trim().toLowerCase()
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
    if ((row.duration ?? 0) >= SLOW_COMMAND_MS) counts.slow += 1
    if (row.background) counts.background += 1
  }
  const filter = ui.commandFilter
  const filtered = matched.filter((row) =>
    filter === "failed"
      ? row.status === "failed"
      : filter === "slow"
        ? (row.duration ?? 0) >= SLOW_COMMAND_MS
        : filter === "background"
          ? row.background
          : true,
  )
  const shown =
    ui.commandSort === "slowest"
      ? filtered.slice().sort((left, right) => (right.duration ?? -1) - (left.duration ?? -1) || right.at - left.at)
      : filtered.slice().sort((left, right) => right.at - left.at)

  const current = {
    filter: ui.commandFilter,
    sort: ui.commandSort,
    query: ui.commandQuery,
    program: effectiveProgram,
  }
  const attention: CommandAttentionSpec[] = []
  const push = (
    key: string,
    labelKey: string,
    value: string,
    count: string,
    patch: CommandPatch,
  ) => {
    const on =
      (patch.filter ?? "all") === current.filter &&
      (patch.sort ?? "latest") === current.sort &&
      (patch.query ?? "") === current.query &&
      (patch.program ?? undefined) === current.program
    attention.push({ key, labelKey, value, count, on, patch })
  }
  if (summary.slowest !== undefined) {
    push("slowest", "cmds.rail.slowest", summary.slowest.preview, span(summary.slowest.ms), {
      sort: "slowest",
      query: summary.slowest.preview,
    })
  }
  if (summary.failing !== undefined) {
    push("failing", "cmds.rail.failing", summary.failing.program, `×${summary.failing.count}`, {
      filter: "failed",
      program: summary.failing.program,
      query: summary.failing.program,
    })
  }
  if (summary.repeats !== undefined) {
    push("repeats", "cmds.rail.repeats", summary.repeats.preview, `×${summary.repeats.count}`, {
      query: summary.repeats.preview,
    })
  }
  if (summary.background > 0) {
    push("background", "cmds.rail.bgRuns", "", `×${summary.background}`, { filter: "background" })
  }

  const value: CommandsDerived = { commands: commands as CommandRow[], summary, matched, counts, shown, effectiveProgram, attention }
  commandsDerivedCache.set(base, { order, scan: base.toolScan, key, value })
  return value
}

export function schemaParams(
  schema: string | undefined,
): ReadonlyArray<{ name: string; type: string; required: boolean; description?: string }> {
  if (!schema) return []
  try {
    const value = JSON.parse(schema) as { properties?: unknown; required?: unknown }
    const properties = value.properties
    if (typeof properties !== "object" || properties === null) return []
    const required = new Set(
      Array.isArray(value.required) ? value.required.filter((item): item is string => typeof item === "string") : [],
    )
    return Object.entries(properties as Record<string, unknown>).map(([name, raw]) => {
      const item = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {}
      return {
        name,
        type: typeof item.type === "string" ? item.type : "any",
        required: required.has(name),
        description: typeof item.description === "string" ? item.description : undefined,
      }
    })
  } catch {
    return []
  }
}

export function bytesLabel(bytes: number | undefined): string | undefined {
  if (bytes === undefined) return undefined
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export function extensionOf(name: string): string {
  const part = name.split(".").at(-1)
  return part && part.length <= 4 ? part : "file"
}
