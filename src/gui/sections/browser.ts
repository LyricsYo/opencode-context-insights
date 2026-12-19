import type { BrowserResponse } from "../../shared/analysis.ts"
import type { Category } from "../../shared/estimate.ts"
import {
  clock,
  EVENT_KINDS,
  fmt,
  percent,
  span,
  stamp,
  type BrowserRow,
  type CommandRow,
  type CompactionRow,
  type EventRow,
  type FileRow,
} from "../../shared/report.ts"
import { CATEGORY_COLOR, EVENT_COLOR, EVENT_GLYPH } from "../colors.ts"
import { sessionBaseOf, type SessionBase } from "../derive.ts"
import {
  browserDetailStatusOf,
  browserDetailOf,
  commandOutputOf,
  ensureBrowser,
  ensureBrowserDetails,
  ensureCommandOutput,
  ensureToolScan,
  retryBrowser,
  retryBrowserDetail,
  retryCommandOutput,
  retryHeader,
  retryToolScan,
  spawnTask,
} from "../data.ts"
import { fileHref } from "../env.ts"
import { ui } from "../host.ts"
import { nextLimit, nearScrollBottom, LIST_PAGE } from "../paging.ts"
import {
  COMMAND_FILTERS,
  COMMAND_GLYPH,
  FILE_FILTERS,
  FILE_SORTS,
  TOOL_SORTS,
  commandDurationColor,
  fileGlyphOf,
  previewableFile,
  splitFilePath,
} from "../panelSupport.ts"
import {
  Dot,
  ErrorNotice,
  Faint,
  Muted,
  Pre,
  PressButton,
  ScrollList,
  SearchField,
  Section,
  Segment,
  SelectControl,
  StackedBar,
  colorWithAlpha,
  handler,
  hex,
  kids,
  requestBrowserJump,
  type RenderCtx,
} from "../render.ts"
import {
  browserDetailInputOf,
  browserFocusMatch,
  browserDerivedOf,
  browserRequestKeyOf,
  browserRequestOf,
  browserScopeInput,
  browserScopeKeyOf,
  commandsDerivedOf,
  deltaBaseOf,
  eventAtOf,
  eventLabelOf,
  filteredEventsOf,
  filesDerivedOf,
  messageOrderFor,
  scopeOf,
  stepOptionsFor,
  stepStampsFor,
  toggleEventKindOf,
  type CommandAttentionSpec,
} from "../browserModel.ts"
import {
  CountToggle,
  applyUi,
  bumpLocalRevision,
  localRevision,
  renderBrowserRow,
  richModeOf,
  wireCommandQueryEditor,
} from "../detailsParts.ts"
import { renderTimingTrendSection, renderTrendSection } from "./trends.ts"

/** Four Details lists show ten compact rows: 20pt rows plus the 2pt ScrollList gap. */
const DETAILS_LIST_ROW_H = 20
const DETAILS_LIST_GAP = 2
const DETAILS_LIST_MAX_H = 10 * DETAILS_LIST_ROW_H + 9 * DETAILS_LIST_GAP

function cardVersion(r: RenderCtx, base: SessionBase, extra: unknown): string {
  const rev = r.env.state.rev
  const localeId = r.env.services.I18n?.Locale?.().id ?? "en"
  return JSON.stringify([
    r.sessionId,
    localeId,
    r.palette.key,
    r.width,
    r.dark ? 1 : 0,
    r.reducedMotion ? 1 : 0,
    base.key,
    rev.structure,
    rev.settle,
    rev.data,
    extra,
  ])
}

function expandedSetOf(r: RenderCtx): Set<string> {
  let set = r.ds.cache.browserExpanded as Set<string> | undefined
  if (set === undefined) {
    set = new Set<string>()
    r.ds.cache.browserExpanded = set
  }
  return set
}

function toggleBrowserRow(r: RenderCtx, id: string, focused = false): void {
  if (focused) {
    r.ds.cache.browserFocusCollapsed = r.ds.cache.browserFocusCollapsed === id ? undefined : id
  } else {
    const set = expandedSetOf(r)
    if (set.has(id)) set.delete(id)
    else {
      set.add(id)
      if (set.size > 200) set.delete(set.values().next().value as string)
    }
  }
  bumpLocalRevision(r, "browser")
}

function seenSetOf(r: RenderCtx, name: string, cap: number): Set<string> {
  let set = r.ds.cache[name] as Set<string> | undefined
  if (set === undefined) {
    set = new Set<string>()
    r.ds.cache[name] = set
  }
  if (set.size > cap) set.delete(set.values().next().value as string)
  return set
}

function markSeen(set: Set<string>, id: string, cap: number): void {
  if (set.has(id)) return
  set.add(id)
  if (set.size > cap) set.delete(set.values().next().value as string)
}

function locateAndApply(r: RenderCtx, patch: Parameters<typeof applyUi>[1]): void {
  requestBrowserJump(r)
  if (!applyUi(r, patch)) r.env.fire()
}

function focusFileOpAction(r: RenderCtx, base: SessionBase, messageID: string, query: string, focusID: string): void {
  const rows = base.steps
  const index = rows.findIndex((step) => step.id === messageID)
  const next = index >= 0 ? rows[index + 1] : undefined
  locateAndApply(r, {
    browserLive: next === undefined,
    selected: next?.id,
    browserFlat: false,
    browserOpen: "toolResults",
    browserRowQuery: query,
    browserFocus: focusID,
  })
}

function focusCommandAction(r: RenderCtx, base: SessionBase, row: CommandRow): void {
  const rows = base.steps
  const index = rows.findIndex((step) => step.id === row.messageID)
  const next = index >= 0 ? rows[index + 1] : undefined
  locateAndApply(r, {
    trendHover: undefined,
    timingHover: undefined,
    trendPreview: undefined,
    browserLive: next === undefined,
    selected: next?.id,
    browserFlat: false,
    browserOpen: "toolResults",
    browserRowQuery: "",
    browserFocus: row.id,
  })
}

function focusEventAction(r: RenderCtx, event: EventRow): void {
  locateAndApply(r, {
    trendHover: undefined,
    timingHover: undefined,
    trendPreview: undefined,
    browserFlat: false,
    browserOpen:
      event.kind === "skill"
        ? "skills"
        : event.kind === "ask" || event.kind === "spawn"
          ? "toolResults"
          : "injected",
    browserRowQuery: event.kind === "compaction" ? "" : (event.toolName ?? event.name ?? ""),
    browserLive: false,
    selected: event.stepID,
    browserFocus: event.id,
  })
}

function focusCompactionAction(r: RenderCtx, row: CompactionRow): void {
  locateAndApply(r, {
    trendHover: undefined,
    timingHover: undefined,
    trendPreview: undefined,
    browserFlat: false,
    browserOpen: "injected",
    browserRowQuery: "",
    ...(row.stepID === undefined ? { browserLive: true, selected: undefined } : { browserLive: false, selected: row.stepID }),
    browserFocus: row.id,
  })
}

function previewFileAt(r: RenderCtx, path: string): void {
  if (r.env.previewFile(path, r.sessionId, r.directory)) return
  r.env.state.fileChecks.get(r.sessionId)?.delete(path)
  checkFileExistence(r, path)
}

function checkFileExistence(r: RenderCtx, path: string): void {
  const state = r.env.state
  let checks = state.fileChecks.get(r.sessionId)
  if (checks === undefined) {
    checks = new Set<string>()
    state.fileChecks.set(r.sessionId, checks)
  }
  if (checks.has(path)) return
  checks.add(path)
  let queue = state.fileCheckQueues.get(r.sessionId)
  if (queue === undefined) {
    queue = []
    state.fileCheckQueues.set(r.sessionId, queue)
  }
  queue.push(path)
  if (state.fileCheckPending.get(r.sessionId) === true) return
  state.fileCheckPending.set(r.sessionId, true)
  const sessionId = r.sessionId
  const directory = r.directory
  spawnTask(async () => {
    try {
      while (true) {
        const list = state.fileCheckQueues.get(sessionId)
        if (list === undefined || list.length === 0) break
        const batch = list.splice(0, list.length)
        let dirty = false
        for (const item of batch) {
          if (state.revoked) return
          const href = fileHref(item, directory)
          let exists = false
          try {
            let done = false
            try {
              const relative = r.env.services.Workspace.Relative(href, directory)
              if (typeof relative === "string" && relative !== "") {
                const stat = await r.env.services.Workspace.StatAsync(relative)
                exists = stat?.exists === true
                done = true
              }
            } catch {
              done = false
            }
            if (!done) {
              exists = r.env.services.Links.Exists({ href, exact: true, sessionId }) === true
            }
          } catch {
            // The check failed; let a later render retry it.
            state.fileChecks.get(sessionId)?.delete(item)
            continue
          }
          const current = state.fileMissing.get(sessionId)
          if (current?.get(item) === exists) continue
          const next = new Map<string, boolean>(current ?? [])
          next.set(item, exists)
          state.fileMissing.set(sessionId, next)
          dirty = true
        }
        if (dirty) bumpLocalRevision(r, "files")
      }
    } finally {
      state.fileCheckPending.set(sessionId, false)
    }
  })
}

function eventRow(r: RenderCtx, event: EventRow): any {
  const t = r.env.T
  const label = eventLabelOf(t, event)
  const at = eventAtOf(t, event)
  const clickable =
    event.stepID !== undefined &&
    (event.kind === "inject" ||
      event.kind === "skill" ||
      event.kind === "compaction" ||
      event.kind === "ask" ||
      event.kind === "spawn")
  const props: any = {
    key: `event:${event.id}`,
    w: "full",
    h: DETAILS_LIST_ROW_H,
    gap: 8,
    align: "center",
    px: 4,
    py: 2,
    radius: 4,
    minW: 0,
  }
  if (clickable) {
    props.role = "button"
    props.label = label
    props.focusable = true
    props.onPress = handler(r, () => focusEventAction(r, event))
    props.hover = hex(r, r.palette.fill7)
    props.hoverTransition = r.reducedMotion ? "instant" : 0.12
    props.cursor = "pointer"
  }
  const tokens = event.tokens !== undefined && event.tokens > 0 ? event.tokens : undefined
  return ui.row(
    props,
    kids(
      ui.text(EVENT_GLYPH[event.kind], {
        size: 12,
        weight: "semibold",
        color: hex(r, EVENT_COLOR[event.kind]),
        w: 14,
        textAlign: "center",
        noWrap: true,
        shrink: false,
      }),
      ui.row(
        {
          gap: 0,
          px: 5,
          py: 1,
          radius: 4,
          shrink: false,
          fill: colorWithAlpha(r, EVENT_COLOR[event.kind], 0.14),
        },
        [
          ui.text(t(`event.kind.${event.kind}`), {
            size: 10,
            weight: "semibold",
            color: hex(r, EVENT_COLOR[event.kind]),
            noWrap: true,
          }),
        ],
      ),
      ui.text(label, {
        size: 11,
        color: r.palette.textBase,
        grow: 1,
        minW: 0,
        truncate: true,
        help: label,
      }),
      at !== undefined
        ? ui.text(at, {
            size: 11,
            color: r.palette.textBase,
            opacity: 0.55,
            tabular: true,
            noWrap: true,
            shrink: false,
          })
        : null,
      tokens !== undefined
        ? ui.text(`${event.kind === "compaction" ? "−" : "+"}${fmt(tokens)}`, {
            size: 11,
            weight: "semibold",
            color: hex(r, event.kind === "compaction" ? "#d64545" : "#22a06b"),
            tabular: true,
            noWrap: true,
            shrink: false,
            help:
              event.kind === "compaction" && event.grossTokens !== undefined
                ? t("ev.compactionGross", { gross: fmt(event.grossTokens), net: fmt(tokens) })
                : undefined,
          })
        : null,
      ui.text(clock(event.at), {
        size: 11,
        color: r.palette.textBase,
        opacity: 0.45,
        tabular: true,
        noWrap: true,
        shrink: false,
      }),
    ),
  )
}

function CompactionRowView(r: RenderCtx, row: CompactionRow): any {
  const t = r.env.T
  const reclaimed = row.reclaimed
  return ui.row(
    {
      key: `compaction:${row.id}`,
      w: "full",
      minH: DETAILS_LIST_ROW_H,
      gap: 8,
      align: "center",
      wrap: true,
      minW: 0,
      px: 4,
      py: 2,
      radius: 4,
      role: "button",
      label: t("compaction.jump"),
      focusable: true,
      help: t("compaction.jump"),
      hover: hex(r, r.palette.fill7),
      press: hex(r, r.palette.fill10),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      cursor: "pointer",
      onPress: handler(r, () => focusCompactionAction(r, row)),
    },
    kids(
      ui.text(stamp(row.at), {
        size: 11,
        color: r.palette.textBase,
        opacity: 0.55,
        tabular: true,
        noWrap: true,
        shrink: false,
      }),
      ui.text(row.reason === "auto" ? t("event.reason.auto") : t("event.reason.manual"), {
        size: 12,
        color: r.palette.textBase,
        grow: 1,
        truncate: true,
        minW: 0,
      }),
      ui.row(
        { gap: 0, align: "center", shrink: false },
        kids(
          ui.text(
            `${row.before !== undefined ? fmt(row.before) : "?"} → ${row.after !== undefined ? fmt(row.after) : "?"}`,
            {
              size: 11,
              color: r.palette.textBase,
              opacity: 0.45,
              tabular: true,
              noWrap: true,
            },
          ),
          reclaimed !== undefined
            ? ui.text(` · ${reclaimed > 0 ? "-" : "+"}${fmt(Math.abs(reclaimed))}`, {
                size: 11,
                color: reclaimed > 0 ? hex(r, r.palette.good) : r.palette.textBase,
                opacity: reclaimed > 0 ? 1 : 0.45,
                tabular: true,
                noWrap: true,
              })
            : null,
        ),
      ),
    ),
  )
}

function fileOpRow(
  r: RenderCtx,
  base: SessionBase,
  stamps: Map<string, { turn: number; step: number }>,
  op: {
    readonly id: string
    readonly messageID: string
    readonly at: number
    readonly kind: "read" | "write" | "search"
    readonly path: string
    readonly tool: string
    readonly status: string
    readonly additions: number
    readonly deletions: number
    readonly hits?: number
    readonly lines?: number
    readonly detail?: string
  },
): any {
  const t = r.env.T
  const stampRow = stamps.get(op.messageID)
  const outcome =
    op.kind === "write"
      ? `+${fmt(op.additions)} −${fmt(op.deletions)}`
      : op.kind === "read"
        ? op.lines !== undefined
          ? t("files.lines", { n: fmt(op.lines) })
          : op.status
        : op.hits !== undefined
          ? t("files.matches", { n: fmt(op.hits) })
          : op.status
  const failed = op.status === "failed" || op.status === "error"
  return ui.row(
    {
      key: `file-op:${op.id}`,
      w: "full",
      gap: 6,
      align: "center",
      minW: 0,
      px: 4,
      py: 1,
      radius: 4,
      role: "button",
      label: t("files.open"),
      focusable: true,
      help: t("files.open"),
      hover: hex(r, r.palette.fill7),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      cursor: "pointer",
      onPress: handler(r, () => focusFileOpAction(r, base, op.messageID, op.path, op.id)),
    },
    kids(
      ui.text(t(`file.${op.kind}`).toUpperCase(), {
        size: 10,
        color: r.palette.textBase,
        opacity: 0.5,
        noWrap: true,
        shrink: false,
        w: 48,
      }),
      ui.text(op.tool, {
        size: 10,
        color: r.palette.textBase,
        opacity: 0.5,
        noWrap: true,
        shrink: false,
      }),
      ui.text(op.detail ?? "", {
        size: 11,
        color: r.palette.textBase,
        opacity: 0.7,
        grow: 1,
        minW: 0,
        truncate: true,
      }),
      ui.row(
        { gap: 6, align: "center", shrink: false },
        kids(
          ui.text(outcome, {
            size: 11,
            color: r.palette.textBase,
            opacity: 0.55,
            tabular: true,
            noWrap: true,
          }),
          ui.text(clock(op.at), {
            size: 11,
            color: r.palette.textBase,
            opacity: 0.45,
            tabular: true,
            noWrap: true,
          }),
          stampRow !== undefined
            ? ui.text(`T${stampRow.turn} S${stampRow.step}`, {
                size: 11,
                color: r.palette.textBase,
                opacity: 0.45,
                tabular: true,
                noWrap: true,
              })
            : null,
        ),
      ),
      failed ? Dot(r, r.palette.bad, 6) : null,
    ),
  )
}

function fileRow(
  r: RenderCtx,
  base: SessionBase,
  stamps: Map<string, { turn: number; step: number }>,
  file: FileRow,
  missingMap: ReadonlyMap<string, boolean> | undefined,
): any {
  const t = r.env.T
  const glyph = fileGlyphOf(file.path)
  const parts = splitFilePath(file.path)
  const open = r.ui.fileOpen === file.path
  const seenFiles = seenSetOf(r, "seenFiles", 32)
  if (open) markSeen(seenFiles, file.path, 32)
  const keepOps = open || seenFiles.has(file.path)
  const missing = missingMap?.get(file.path) === false
  const previewable = !missing && previewableFile(file.path)
  const toggle = () => applyUi(r, { fileOpen: open ? undefined : file.path, fileOpsLimit: LIST_PAGE })
  const baseSegment: any = {
    text: parts.base,
    bold: true,
    ...(missing ? { strike: true } : {}),
    // href is what makes ui.rich deliver onLink clicks; it does not require underline.
    ...(previewable ? { href: file.path } : {}),
  }
  const baseNode = ui.rich([baseSegment], {
    key: `file-link:${file.path}`,
    size: 11,
    color: r.palette.textBase,
    opacity: missing ? 0.65 : 1,
    help: missing ? t("files.missing") : previewable ? t("files.preview") : undefined,
    cursor: previewable ? "pointer" : undefined,
    hoverGroupColor: hex(r, r.palette.accent),
    onLink: previewable ? handler(r, () => previewFileAt(r, file.path)) : undefined,
  })
  const deltaText =
    file.additions + file.deletions > 0
      ? ui.row(
          { gap: 4, align: "center", shrink: false },
          kids(
            file.additions > 0
              ? ui.text(`+${fmt(file.additions)}`, {
                  size: 11,
                  color: hex(r, r.palette.good),
                  tabular: true,
                  noWrap: true,
                })
              : null,
            file.deletions > 0
              ? ui.text(`−${fmt(file.deletions)}`, {
                  size: 11,
                  color: hex(r, r.palette.bad),
                  tabular: true,
                  noWrap: true,
                })
              : null,
          ),
        )
      : null
  const header = ui.row(
    {
      key: `file-head:${file.path}`,
      w: "full",
      h: DETAILS_LIST_ROW_H,
      gap: 6,
      align: "center",
      minW: 0,
      px: 4,
      py: 2,
      radius: 4,
      role: "button",
      label: file.path,
      focusable: true,
      help: file.path,
      fill: open ? hex(r, r.palette.fill5) : undefined,
      hover: hex(r, r.palette.fill7),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      cursor: "pointer",
      hoverGroup: true,
      onPress: handler(r, toggle),
    },
    kids(
      ui.text(open ? "▾" : "▸", {
        size: 10,
        color: r.palette.textBase,
        opacity: 0.5,
        noWrap: true,
        shrink: false,
        w: 10,
      }),
      ui.box(
        {
          px: 4,
          py: 1,
          radius: 3,
          fill: colorWithAlpha(r, glyph.color, 0.16),
          shrink: false,
          align: "center",
          justify: "center",
        },
        [
          ui.text(glyph.label, {
            size: 9,
            weight: "bold",
            color: hex(r, glyph.color),
            noWrap: true,
          }),
        ],
      ),
      ui.row(
        { grow: 1, minW: 0, gap: 0, align: "center", clip: true },
        kids(
          ui.text(parts.dir, {
            size: 11,
            color: r.palette.textBase,
            opacity: 0.5,
            noWrap: true,
          }),
          baseNode,
        ),
      ),
      file.reads > 0
        ? ui.text(`R${fmt(file.reads)}`, {
            size: 10,
            color: hex(r, r.palette.accent),
            tabular: true,
            noWrap: true,
            shrink: false,
            help: t("files.kind.read"),
          })
        : null,
      file.writes > 0
        ? ui.text(`W${fmt(file.writes)}`, {
            size: 10,
            color: hex(r, r.palette.good),
            tabular: true,
            noWrap: true,
            shrink: false,
            help: t("files.kind.write"),
          })
        : null,
      file.searches > 0
        ? ui.text(`S${fmt(file.searches)}`, {
            size: 10,
            color: hex(r, r.palette.warn),
            tabular: true,
            noWrap: true,
            shrink: false,
            help: t("files.kind.search"),
          })
        : null,
      deltaText,
      ui.text(clock(file.ops[0]?.at ?? 0), {
        size: 11,
        color: r.palette.textBase,
        opacity: 0.45,
        tabular: true,
        noWrap: true,
        shrink: false,
      }),
    ),
  )
  let ops: any = null
  if (keepOps) {
    const opNodes = file.ops.slice(0, r.ui.fileOpsLimit).map((op) => fileOpRow(r, base, stamps, op))
    if (file.ops.length > r.ui.fileOpsLimit) {
      opNodes.push(
        PressButton(r, {
          key: `file-ops-all:${file.path}`,
          text: t("browser.showAll", { count: String(file.ops.length) }),
          onPress: () => applyUi(r, { fileOpsLimit: file.ops.length }),
        }),
      )
    }
    ops = ui.col(
      {
        key: `file-ops:${file.path}`,
        w: "full",
        gap: open ? 2 : 0,
        pl: open ? 20 : 0,
        pb: open ? 4 : 0,
        ...(open ? {} : { h: 0, maxH: 0, clip: true, disabled: true, opacity: 0 }),
      },
      kids(...opNodes),
    )
  }
  return ui.col({ key: `file:${file.path}`, w: "full", gap: 0, minW: 0 }, kids(header, ops))
}

function commandAttentionRail(r: RenderCtx, specs: readonly CommandAttentionSpec[]): any {
  const t = r.env.T
  const chips = specs.map((chip) => {
    const patch = chip.on
      ? {
          commandFilter: "all" as const,
          commandSort: "latest" as const,
          commandQuery: "",
          commandProgram: undefined,
        }
      : {
          commandFilter: chip.patch.filter ?? ("all" as const),
          commandSort: chip.patch.sort ?? ("latest" as const),
          commandQuery: chip.patch.query ?? "",
          commandProgram: chip.patch.program,
        }
    return ui.row(
      {
        key: `attn:${chip.key}`,
        role: "button",
        label: t(chip.labelKey),
        help: t("cmds.attentionTip"),
        focusable: true,
        gap: 4,
        px: 7,
        py: 2,
        radius: 999,
        align: "center",
        shrink: false,
        border: hex(r, r.palette.alpha(chip.on ? 0.3 : 0.14)),
        borderWidth: 1,
        fill: chip.on ? hex(r, r.palette.fill10) : undefined,
        hover: hex(r, r.palette.fill7),
        hoverTransition: r.reducedMotion ? "instant" : 0.12,
        cursor: "pointer",
        onPress: handler(r, () => applyUi(r, patch)),
      },
      kids(
        ui.box({ w: 5, h: 5, radius: 999, fill: hex(r, "#c9a227"), shrink: false }, []),
        ui.text(t(chip.labelKey), {
          size: 10,
          color: r.palette.textBase,
          opacity: 0.6,
          noWrap: true,
        }),
        chip.value !== ""
          ? ui.text(chip.value, {
              size: 10,
              color: r.palette.textBase,
              truncate: true,
              maxW: 150,
            })
          : null,
        ui.text(chip.count, {
          size: 10,
          color: r.palette.textBase,
          opacity: 0.5,
          tabular: true,
          noWrap: true,
        }),
      ),
    )
  })
  return ui.row(
    { key: "command-attention", w: "full", gap: 6, align: "center", wrap: true, pb: 4 },
    kids(
      ui.text(t("cmds.attention"), {
        size: 10,
        color: r.palette.textBase,
        opacity: 0.6,
        noWrap: true,
        shrink: false,
      }),
      chips,
    ),
  )
}

function commandRow(
  r: RenderCtx,
  base: SessionBase,
  stamps: Map<string, { turn: number; step: number }>,
  row: CommandRow,
): any {
  const t = r.env.T
  const open = r.ui.commandOpen === row.id
  const seen = seenSetOf(r, "seenCommands", 32)
  if (open) markSeen(seen, row.id, 32)
  const keepDetail = open || seen.has(row.id)
  const glyph = COMMAND_GLYPH[row.status]
  let output = row.output
  let outputPending = false
  let outputFailed = false
  if (row.outChars > 0 && output === "") {
    if (open) {
      const loaded = ensureCommandOutput(r.env, r.ds, row.id)
      if (loaded.output !== undefined) output = loaded.output
      else if (loaded.pending) outputPending = true
      else if (loaded.failed) outputFailed = true
    } else {
      const cached = commandOutputOf(r.ds, row.id)
      if (cached !== undefined) output = cached
    }
  }
  const stampRow = stamps.get(row.messageID)
  const stampText = stampRow === undefined ? "" : `T${stampRow.turn} S${stampRow.step}`
  const durationColor = row.duration !== undefined ? commandDurationColor(row.duration) : "#c9a227"
  const durationText = row.duration === undefined ? t("cmds.status.running") : span(row.duration)
  const tag = (key: string, text: string) =>
    ui.row(
      { key, px: 4, py: 0, radius: 3, fill: hex(r, r.palette.fill10), shrink: false },
      [ui.text(text, { size: 9, color: r.palette.textBase, opacity: 0.8, noWrap: true })],
    )
  const badge = (key: string, text: string) =>
    ui.text(text, { key, size: 9, color: r.palette.textBase, opacity: 0.5, noWrap: true, shrink: false })
  const toggleRow = ui.row(
    {
      key: `cmd-toggle:${row.id}`,
      grow: 1,
      minW: 0,
      gap: 6,
      align: "center",
      role: "button",
      label: row.preview,
      focusable: true,
      help: row.description ?? row.command,
      cursor: "pointer",
      hover: hex(r, r.palette.fill7),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
      px: 2,
      radius: 4,
      onPress: handler(r, () => applyUi(r, { commandOpen: open ? undefined : row.id })),
    },
    kids(
      ui.text(open ? "▾" : "▸", {
        size: 10,
        color: r.palette.textBase,
        opacity: 0.5,
        noWrap: true,
        shrink: false,
        w: 10,
      }),
      ui.text(glyph.glyph, {
        size: 10,
        weight: "semibold",
        color: hex(r, glyph.color),
        noWrap: true,
        shrink: false,
        w: 12,
        textAlign: "center",
        help: t(glyph.label),
      }),
      row.nested ? tag(`cmd-nested:${row.id}`, t("cmds.tool.nested")) : null,
      row.background ? tag(`cmd-bg:${row.id}`, t("cmds.bgBadge")) : null,
      ui.text(row.preview, {
        size: 11,
        color: r.palette.textBase,
        grow: 1,
        minW: 0,
        truncate: true,
      }),
      row.lines > 1 ? badge(`cmd-lines:${row.id}`, t("cmds.lines", { n: fmt(row.lines) })) : null,
      row.heredoc ? badge(`cmd-heredoc:${row.id}`, t("cmds.heredoc")) : null,
      row.inline ? badge(`cmd-inline:${row.id}`, t("cmds.inline")) : null,
      ui.text(durationText, {
        size: 11,
        color: durationColor !== undefined ? hex(r, durationColor) : r.palette.textBase,
        opacity: 0.7,
        tabular: true,
        noWrap: true,
        shrink: false,
      }),
    ),
  )
  const timeButton = PressButton(r, {
    key: `cmd-time:${row.id}`,
    text: `${stampText !== "" ? `${stampText} · ` : ""}${clock(row.at)}`,
    size: 10,
    help: t("cmds.revealTip"),
    px: 4,
    py: 1,
    onPress: () => focusCommandAction(r, base, row),
  })
  const header = ui.row(
    {
      key: `cmd-row:${row.id}`,
      w: "full",
      h: DETAILS_LIST_ROW_H,
      gap: 4,
      align: "center",
      minW: 0,
      px: 4,
      py: 2,
      radius: 4,
      fill: open ? hex(r, r.palette.fill5) : undefined,
    },
    kids(toggleRow, timeButton),
  )
  let detail: any = null
  if (keepDetail) {
    const fact = (key: string, text: string, extra?: any) =>
      ui.text(text, {
        key,
        size: 10,
        color: r.palette.textBase,
        opacity: 0.7,
        noWrap: true,
        ...(extra ?? {}),
      })
    const facts: any[] = [
      fact(`cmd-status:${row.id}`, t(glyph.label), { color: hex(r, glyph.color) }),
    ]
    if (row.exit !== undefined) facts.push(fact(`cmd-exit:${row.id}`, t("cmds.exit", { n: String(row.exit) })))
    if (row.duration !== undefined) facts.push(fact(`cmd-duration:${row.id}`, span(row.duration)))
    if (row.workdir !== undefined) {
      facts.push(
        ui.row(
          {
            key: `cmd-cwd:${row.id}`,
            px: 2,
            py: 0,
            radius: 3,
          },
          [
            ui.text(row.workdir, {
              size: 10,
              color: r.palette.textBase,
              opacity: 0.7,
              truncate: true,
              maxW: 220,
              help: row.workdir,
            }),
          ],
        ),
      )
    }
    if (row.timeoutMs !== undefined) {
      facts.push(fact(`cmd-timeout:${row.id}`, t("cmds.timeoutSet", { t: span(row.timeoutMs) })))
    }
    if (row.outChars > 0) {
      facts.push(
        fact(
          `cmd-out:${row.id}`,
          `${t("cmds.output", { n: fmt(row.outChars) })}${row.truncated ? ` · ${t("cmds.outTruncated")}` : ""}`,
        ),
      )
    }
    if (stampText !== "") facts.push(fact(`cmd-stamp:${row.id}`, stampText))
    facts.push(
      PressButton(r, {
        key: `cmd-reveal:${row.id}`,
        text: t("cmds.reveal"),
        size: 10,
        help: t("cmds.revealTip"),
        px: 6,
        py: 1,
        onPress: () => focusCommandAction(r, base, row),
      }),
    )
    detail = ui.col(
      {
        key: `cmd-detail:${row.id}`,
        w: "full",
        gap: open ? 6 : 0,
        pt: open ? 4 : 0,
        pb: open ? 8 : 0,
        pl: open ? 20 : 0,
        pr: open ? 4 : 0,
        ...(open ? {} : { h: 0, maxH: 0, clip: true, disabled: true, opacity: 0 }),
      },
      kids(
        ui.row({ w: "full", gap: 8, align: "center", wrap: true }, kids(...facts)),
        Pre(r, { key: `command:${row.id}:code`, text: row.command, maxH: 220 }),
        outputPending
          ? Muted(r, t("loading"), { size: 11 })
          : outputFailed
            ? ErrorNotice(r, {
                key: `cmd-output-error:${row.id}`,
                text: t("loadFailed"),
                onRetry: () => retryCommandOutput(r.env, r.ds, row.id),
              })
            : output !== ""
            ? ui.col(
                { w: "full", gap: 2 },
                kids(
                  ui.text(`${t("cmds.lines", { n: fmt(row.outLines) })} · ${t("cmds.output", { n: fmt(row.outChars) })}`, {
                    size: 10,
                    color: r.palette.textBase,
                    opacity: 0.5,
                    noWrap: true,
                  }),
                  Pre(r, { key: `command:${row.id}:output`, text: output, maxH: 260 }),
                ),
              )
            : Muted(r, t("cmds.result.empty"), { size: 11 }),
      ),
    )
  }
  return ui.col({ key: `command:${row.id}`, w: "full", gap: 0, minW: 0 }, kids(header, detail))
}

function BrowserSection(r: RenderCtx, base: SessionBase, jump = false, jumpBelow = false): any {
  const extra = {
    rev: localRevision(r, "browser"),
    loadingHistory: r.ds.loadingHistory === true ? 1 : 0,
    loaded: r.ds.loaded === true ? 1 : 0,
    headerLoading: r.ds.headerLoading === true ? 1 : 0,
    headerError: r.ds.headerError ?? "",
    headerState: r.ds.header === null ? "null" : r.ds.header === undefined ? "undef" : (r.ds.headerKey ?? "h"),
    browserLive: r.ui.browserLive ? 1 : 0,
    selected: r.ui.selected ?? "",
    browserOpen: r.ui.browserOpen ?? "",
    browserQuery: r.ui.browserQuery,
    browserRowQuery: r.ui.browserRowQuery,
    browserQueryVersion: r.env.editors?.browserQuery?.Version?.() ?? 0,
    rowQueryVersion: r.env.editors?.rowQuery?.Version?.() ?? 0,
    browserFlat: r.ui.browserFlat ? 1 : 0,
    browserAll: r.ui.browserAll ? 1 : 0,
    browserDelta: r.ui.browserDelta,
    browserFocus: r.ui.browserFocus ?? "",
    toolSort: r.ui.toolSort,
    trendPreview: r.ui.trendPreview ?? "",
    scrollGen: Number(r.ds.cache.detailsJumpGen) || 0,
    jump: jump ? 1 : 0,
    jumpBelow: jumpBelow ? 1 : 0,
    height: r.height,
  }
  return r.view.Memo("details-browser", cardVersion(r, base, extra), () => buildBrowserSection(r, base, jump, jumpBelow))
}

function jumpMarkerNode(key: string, gen: number, jump: boolean, pin?: any): any {
  return ui.virtualList({
    key,
    w: 1,
    h: 1,
    ...(pin !== undefined ? { pin } : {}),
    scrollY: false,
    count: 1,
    estimatedRowHeight: 1,
    version: gen,
    rowKey: () => "marker",
    ...(jump ? { scrollToIndex: 0 } : {}),
    renderRow: () => ui.box({ w: 1, h: 1, opacity: 0, disabled: true }, []),
  })
}

function buildBrowserSection(r: RenderCtx, base: SessionBase, jump = false, jumpBelow = false): any {
  const t = r.env.T
  const scrollGen = Number(r.ds.cache.detailsJumpGen) || 0
  const localeId = r.env.services.I18n?.Locale?.().id ?? "en"
  const scope = scopeOf(base, r.ui)
  const live = r.ui.browserLive && r.ui.trendPreview === undefined
  const mainBase = browserScopeInput(r.ds, r.ui, base, scope.browserStep?.id, live)
  const mainInput = browserRequestOf(mainBase, r.ui)
  const mainScope = browserScopeKeyOf(r.ds, mainBase)
  const mainKey = browserRequestKeyOf(r.ds, mainInput)
  const mainView = ensureBrowser(r.env, r.ds, "main", mainInput, mainKey, mainScope)
  const deltaStep = deltaBaseOf(r.ui, base.steps, scope.browserStep)
  let deltaData: BrowserResponse | undefined
  if (deltaStep !== undefined) {
    const deltaBase = browserScopeInput(r.ds, r.ui, base, deltaStep.id, false)
    const deltaKey = browserRequestKeyOf(r.ds, deltaBase)
    const deltaScope = browserScopeKeyOf(r.ds, deltaBase)
    const deltaView = ensureBrowser(r.env, r.ds, "delta", deltaBase, deltaKey, deltaScope)
    if (deltaView.exact) deltaData = deltaView.data
  }
  const derived = browserDerivedOf(base, r.ui, scope, mainView.data, mainView.exact, deltaData)
  const expanded = expandedSetOf(r)
  const seenRows = seenSetOf(r, "browserSeenRows", 64)
  const focusID = r.ui.browserFocus
  const focusedMatch = browserFocusMatch(derived.groups, focusID)
  const focusRowId = focusedMatch?.row.id
  if (r.ds.cache.browserFocusSeen !== focusRowId) {
    r.ds.cache.browserFocusSeen = focusRowId
    r.ds.cache.browserFocusCollapsed = undefined
  }
  const focusCollapsed = r.ds.cache.browserFocusCollapsed
  const visibleRows: BrowserRow[] = r.ui.browserFlat ? derived.flatShown.map((item) => item.row) : derived.openShown
  // Keep a focus jump armed until the pending host response resolves the target row, so the inline
  // marker is present on the frame that first renders the row.
  const focusRendered = focusRowId !== undefined && visibleRows.some((row) => row.id === focusRowId)
  const jumpPending = jump && focusID !== undefined && !focusRendered && mainView.pending && !mainView.failed
  if (jump && !jumpPending) delete r.ds.cache.detailsJump
  const detailIds: string[] = []
  const seenDetail = new Set<string>()
  for (const row of visibleRows) {
    if (focusRowId !== row.id && !expanded.has(row.id) && !seenRows.has(row.id)) continue
    if (seenDetail.has(row.id)) continue
    seenDetail.add(row.id)
    detailIds.push(row.id)
  }
  if (focusedMatch !== undefined && !seenDetail.has(focusedMatch.row.id)) {
    detailIds.push(focusedMatch.row.id)
  }
  if (detailIds.length > 0) {
    ensureBrowserDetails(r.env, r.ds, browserDetailInputOf(mainBase), mainScope, detailIds)
  }
  const stepOptions = [{ value: "live", label: t("browser.live") }, ...stepOptionsFor(base, r.ui).map((option) => ({ value: option.id, label: option.label }))]
  const toolbar: any[] = [
    SelectControl(r, {
      key: "browser-step",
      value: r.ui.browserLive ? "live" : (scope.selectedID ?? ""),
      options: stepOptions,
      maxW: 280,
      onChange: (value) => {
        if (value === "live") {
          applyUi(r, {
            browserLive: true,
            selected: undefined,
            browserOpen: undefined,
            browserRowQuery: "",
            browserFocus: undefined,
          })
        } else {
          applyUi(r, {
            browserLive: false,
            selected: value,
            browserOpen: undefined,
            browserRowQuery: "",
            browserFocus: undefined,
          })
        }
      },
    }),
  ]
  if (scope.previewStep !== undefined) {
    toolbar.push(
      ui.row(
        {
          key: "browser-preview",
          gap: 5,
          px: 8,
          py: 2,
          radius: 999,
          fill: colorWithAlpha(r, r.palette.accent, 0.14),
          align: "center",
          shrink: false,
          help: t("browser.previewHint"),
        },
        [
          ui.text(t("browser.preview", { step: `T${scope.previewStep.turn} S${scope.previewStep.step}` }), {
            size: 11,
            color: hex(r, r.palette.accent),
            noWrap: true,
          }),
        ],
      ),
    )
  }
  toolbar.push(
    PressButton(r, {
      key: "browser-flat",
      text: t("browser.flat"),
      active: r.ui.browserFlat,
      onPress: () => applyUi(r, { browserFlat: !r.ui.browserFlat }),
    }),
  )
  if (!r.ui.browserFlat && !r.ui.browserLive && scope.selectedStep !== undefined) {
    toolbar.push(
      ui.row(
        { key: "browser-delta-wrap", help: t("browser.deltaTip") },
        [
          Segment(r, {
            key: "browser-delta",
            value: r.ui.browserDelta,
            items: (["off", "step", "turn"] as const).map((mode) => ({
              value: mode,
              label: t(`browser.delta.${mode}`),
            })),
            onChange: (value) => applyUi(r, { browserDelta: value as "off" | "step" | "turn" }),
          }),
        ],
      ),
    )
  }
  if (derived.provider !== undefined && derived.provider > 0) {
    toolbar.push(Faint(r, t("browser.provider", { tokens: fmt(derived.provider) })))
  }
  if (derived.total > 0) {
    toolbar.push(Faint(r, t("browser.total", { tokens: fmt(derived.total) })))
  }

  const hint =
    scope.browserStep !== undefined
      ? t("browser.stepHint", {
          step: `T${scope.browserStep.turn ?? "?"} S${scope.browserStep.step ?? "?"}`,
          tokens: fmt(derived.total),
        })
      : t("browser.liveHint", { tokens: fmt(derived.total) })

  const rowNode = (row: BrowserRow, category: Category, showCategory: boolean): any => {
    const detail = browserDetailOf(r.ds, row.id)
    const detailStatus = detail === undefined ? browserDetailStatusOf(r.ds, row.id) : "ready"
    const full: BrowserRow = detail === undefined ? row : { ...row, ...detail }
    const focused = focusRowId === row.id
    const expandedRow = focused ? focusCollapsed !== row.id : expanded.has(row.id)
    if (expandedRow) markSeen(seenRows, row.id, 64)
    const mounted = expandedRow || seenRows.has(row.id)
    const textMode = richModeOf(r, `${row.id}:text`)
    const outputMode = richModeOf(r, `${row.id}:output`)
    const rawOpen = (r.ds.cache.browserRawOpen as Set<string> | undefined)?.has(row.id) === true
    const rowVersion = JSON.stringify([
      r.palette.key,
      localeId,
      row.id,
      row.name,
      row.preview,
      row.tokens,
      row.status ?? "",
      full.text?.length ?? -1,
      full.input?.length ?? -1,
      full.output?.length ?? -1,
      full.schema?.length ?? -1,
      full.description?.length ?? -1,
      row.source ?? "",
      row.truncated === true ? 1 : 0,
      full.files?.length ?? 0,
      full.files?.map((file) => `${file.name}:${file.data?.length ?? -1}:${file.bytes ?? -1}`).join(",") ?? "",
      focused ? (r.ui.browserFocus ?? "focus") : "",
      focused ? 1 : 0,
      expandedRow ? 1 : 0,
      mounted ? 1 : 0,
      detailStatus,
      rawOpen ? 1 : 0,
      localRevision(r, "browser"),
      textMode,
      outputMode,
      r.reducedMotion ? 1 : 0,
    ])
    return r.view.Memo(`browser-row:${category}:${row.id}:${showCategory ? 1 : 0}`, rowVersion, () =>
      renderBrowserRow(r, {
        row: full,
        category,
        showCategory,
        focused,
        expanded: expandedRow,
        mounted,
        detailStatus,
        onToggle: () => toggleBrowserRow(r, row.id, focused),
        onRetryDetail: () => retryBrowserDetail(r.env, r.ds, row.id),
      }),
    )
  }

  const body: any[] = []
  if (r.ds.loadingHistory) body.push(Muted(r, t("browser.loadingHistory")))
  if (r.ds.headerLoading) body.push(Muted(r, t("header.loading")))
  if (!r.ds.headerLoading && r.ds.headerError !== undefined && r.ds.headerError !== "") {
    body.push(
      ErrorNotice(r, {
        key: "header-error",
        text: t("header.error"),
        onRetry: () => retryHeader(r.env, r.ds),
      }),
    )
  }
  if (mainView.failed) {
    body.push(ErrorNotice(r, { key: "browser-error", text: t("loadFailed"), onRetry: () => retryBrowser(r.env, r.ds) }))
  } else if (mainView.pending) {
    body.push(Muted(r, t("loading"), { size: 11 }))
  }

  if (!r.ui.browserFlat) {
    const barSegments = derived.groups
      .filter((group) => group.tokens > 0)
      .map((group) => ({
        key: group.key,
        value: group.tokens,
        color: CATEGORY_COLOR[group.key],
        help: `${t(`category.${group.key}`)} ≈${fmt(group.tokens)}`,
        onPress: () => applyUi(r, { browserOpen: group.key, browserRowQuery: "" }),
      }))
    body.push(StackedBar(r, { segments: barSegments, height: 10 }))

    const groupNodes = derived.groups.map((group) => {
      const isOpen = r.ui.browserOpen === group.key
      const disabled = group.rows.length === 0
      const delta = derived.deltas[group.key]
      const deltaNode =
        r.ui.browserDelta !== "off" && delta !== undefined && (delta.tokens !== 0 || delta.items !== 0)
          ? ui.row(
              { gap: 4, align: "center", shrink: false, help: t("browser.deltaTip") },
              kids(
                delta.items !== 0
                  ? ui.text(`${delta.items > 0 ? "+" : "−"}${Math.abs(delta.items)}`, {
                      size: 10,
                      color: hex(r, delta.items > 0 ? r.palette.good : r.palette.bad),
                      tabular: true,
                      noWrap: true,
                    })
                  : null,
                ui.text(derived.signed(delta.tokens), {
                  size: 10,
                  color: hex(r, delta.tokens > 0 ? r.palette.good : r.palette.bad),
                  tabular: true,
                  noWrap: true,
                }),
              ),
            )
          : null
      const groupHeader = ui.row(
        {
          key: `cat:${group.key}`,
          w: "full",
          gap: 6,
          align: "center",
          minW: 0,
          px: 6,
          py: 4,
          radius: 5,
          role: "button",
          label: t(`category.${group.key}`),
          focusable: !disabled,
          disabled,
          opacity: disabled ? 0.45 : 1,
          fill: isOpen ? hex(r, r.palette.fill7) : undefined,
          hover: hex(r, r.palette.fill7),
          press: hex(r, r.palette.fill10),
          hoverTransition: r.reducedMotion ? "instant" : 0.12,
          cursor: disabled ? "default" : "pointer",
          onPress: disabled
            ? undefined
            : handler(r, () => applyUi(r, { browserOpen: isOpen ? undefined : group.key, browserRowQuery: "" })),
        },
        kids(
          ui.text(isOpen ? "▾" : "▸", {
            size: 10,
            color: r.palette.textBase,
            opacity: 0.5,
            noWrap: true,
            shrink: false,
            w: 10,
          }),
          Dot(r, CATEGORY_COLOR[group.key]),
          ui.text(t(`category.${group.key}`), {
            size: 12,
            color: r.palette.textBase,
            truncate: true,
            grow: 1,
            minW: 0,
          }),
          ui.text(t("browser.items", { count: String(group.rows.length) }), {
            size: 10,
            color: r.palette.textBase,
            opacity: 0.35,
            tabular: true,
            noWrap: true,
            shrink: false,
          }),
          ui.text(`≈${fmt(group.tokens)} · ${percent(group.tokens, derived.total)}`, {
            size: 10,
            color: r.palette.textBase,
            opacity: 0.45,
            tabular: true,
            noWrap: true,
            shrink: false,
          }),
          deltaNode,
        ),
      )
      let groupBody: any = null
      if (isOpen) {
        const groupToolbarChildren: any[] = [
          SearchField(r, {
            key: `browser-row-search:${group.key}`,
            editor: r.env.editors.rowQuery,
            placeholder: t("browser.search.category"),
          }),
          Faint(r, `${t("browser.items", { count: String(derived.openRows.length) })} · ≈${fmt(derived.openTokens)}`),
        ]
        if (group.key === "tools") {
          for (const sort of TOOL_SORTS) {
            groupToolbarChildren.push(
              PressButton(r, {
                key: `tool-sort:${sort}`,
                text: t(`browser.sort.${sort}`),
                active: r.ui.toolSort === sort,
                onPress: () => applyUi(r, { toolSort: sort }),
              }),
            )
          }
        }
        const bodyChildren: any[] = [
          ui.row({ w: "full", gap: 6, align: "center", wrap: true }, kids(...groupToolbarChildren)),
        ]
        if (derived.openRows.length > 0) {
          for (const row of derived.openShown) {
            if (jump && focusRowId === row.id) {
              bodyChildren.push(jumpMarkerNode(`details-row-marker:${scrollGen}`, scrollGen, true))
            }
            bodyChildren.push(rowNode(row, group.key, false))
          }
          if (!r.ui.browserAll && derived.openRows.length > derived.openShown.length) {
            bodyChildren.push(
              PressButton(r, {
                key: "browser-open-all",
                text: t("browser.showAll", { count: String(derived.openRows.length) }),
                onPress: () => applyUi(r, { browserAll: true }),
              }),
            )
          }
        } else {
          bodyChildren.push(Muted(r, t("browser.emptyGroup")))
        }
        groupBody = ui.col({ key: `cat-body:${group.key}`, w: "full", gap: 4, pl: 16, pb: 4 }, kids(...bodyChildren))
      }
      return ui.col({ key: `cat-wrap:${group.key}`, w: "full", gap: 0 }, kids(groupHeader, groupBody))
    })
    body.push(ui.col({ key: "browser-groups", w: "full", gap: 2 }, kids(...groupNodes)))
  } else {
    body.push(
      ui.row(
        { w: "full", gap: 6, align: "center", wrap: true },
        kids(
          SearchField(r, {
            key: "browser-flat-search",
            editor: r.env.editors.browserQuery,
            placeholder: t("browser.search.flat"),
          }),
          Faint(r, `${t("browser.items", { count: String(derived.flatRows.length) })} · ≈${fmt(derived.flatTokens)}`),
        ),
      ),
    )
    if (derived.flatRows.length > 0) {
      const flatChildren = derived.flatShown.flatMap((item) => {
        const node = rowNode(item.row, item.category, true)
        if (jump && focusRowId === item.row.id) {
          return [jumpMarkerNode(`details-row-marker:${scrollGen}`, scrollGen, true), node]
        }
        return [node]
      })
      body.push(ui.col({ key: "browser-flat-rows", w: "full", gap: 2 }, flatChildren))
      if (!r.ui.browserAll && derived.flatRows.length > derived.flatShown.length) {
        body.push(
          PressButton(r, {
            key: "browser-flat-all",
            text: t("browser.showAll", { count: String(derived.flatRows.length) }),
            onPress: () => applyUi(r, { browserAll: true }),
          }),
        )
      }
    } else {
      body.push(Muted(r, t("browser.noMatch")))
    }
  }

  if (!r.ds.headerLoading && !r.ds.headerError && r.ds.header === null && !r.ui.browserFlat) {
    body.push(Muted(r, t("header.empty")))
  }
  body.push(Faint(r, t("browser.note")))

  // A 1px inline virtual list pinned inside the Browser card is a scroll_into_view target: Rune has
  // no scrollTop setter, and row content built at layout time must stay pure Rune UI (host nodes
  // like ui.surface only draw during the plugin render phase). A fresh key per jump re-arms
  // scrollToIndex without an extra re-render that could move the marker before the reveal resolves.
  const jumpMarker = jumpMarkerNode(`details-jump-marker:${scrollGen}`, scrollGen, jump, {
    left: 0,
    top: jumpBelow ? Math.max(0, r.height - DETAILS_VIEWPORT_CHROME) : 0,
  })
  return ui.col(
    { key: "browser-section-wrap", w: "full", gap: 0 },
    kids(
      jumpMarker,
      Section(
        r,
        { title: t("browser.title"), hint, key: "browser", toolbar },
        ScrollList(r, { key: `browser-scroll:${scrollGen}`, maxH: 420 }, kids(...body)),
      ),
    ),
  )
}

/** Conservative lower bound of the panel chrome above the Details scroll viewport. */
const DETAILS_VIEWPORT_CHROME = 140

function EventsSection(r: RenderCtx, base: SessionBase): any {
  const extra = {
    eventKinds: r.ui.eventKinds,
    eventLimit: r.ui.eventLimit,
  }
  return r.view.Memo("details-events", cardVersion(r, base, extra), () => {
    const t = r.env.T
    const kinds = r.ui.eventKinds
    const filtered = filteredEventsOf(base.events, kinds)
    const counts = base.eventCounts
    const toolbar = EVENT_KINDS.map((kind) =>
      CountToggle(r, {
        key: `ev-filter:${kind}`,
        text: t(`event.kind.${kind}`),
        count: counts[kind] ?? 0,
        active: kinds.includes(kind),
        onPress: () => applyUi(r, { eventKinds: toggleEventKindOf(kinds, kind) }),
      }),
    )
    let content: any
    if (base.events.length === 0) {
      content = Muted(r, t("events.empty"))
    } else if (filtered.length === 0) {
      content = Muted(r, t("events.noMatch"))
    } else {
      const rows = filtered.slice(0, r.ui.eventLimit).map((event) => eventRow(r, event))
      content = ScrollList(
        r,
        {
          key: "events-scroll",
          maxH: DETAILS_LIST_MAX_H,
          gap: DETAILS_LIST_GAP,
          onScroll: (event: any) => {
            if (!nearScrollBottom(event)) return
            const next = nextLimit(r.ui.eventLimit, filtered.length)
            if (next !== r.ui.eventLimit) r.env.setUiField(r.ui, "eventLimit", next)
          },
        },
        kids(...rows),
      )
    }
    return Section(r, { title: t("events.title"), key: "events", toolbar }, content)
  })
}

function CompactionsSection(r: RenderCtx, base: SessionBase): any {
  return r.view.Memo("details-compactions", cardVersion(r, base, ""), () => {
    const t = r.env.T
    const content =
      base.compactions.length === 0
        ? Muted(r, t("compaction.empty"))
        : ScrollList(
            r,
            { key: "compactions-scroll", maxH: DETAILS_LIST_MAX_H, gap: DETAILS_LIST_GAP },
            kids(...base.compactions.map((row) => CompactionRowView(r, row))),
          )
    return Section(
      r,
      { title: t("compaction.title"), hint: t("compaction.hint"), key: "compactions" },
      content,
    )
  })
}

function FilesSection(r: RenderCtx, base: SessionBase): any {
  const extra = {
    rev: localRevision(r, "files"),
    fileFilter: r.ui.fileFilter,
    fileSort: r.ui.fileSort,
    fileQuery: r.ui.fileQuery,
    fileQueryVersion: r.env.editors?.fileQuery?.Version?.() ?? 0,
    fileOpen: r.ui.fileOpen ?? "",
    fileLimit: r.ui.fileLimit,
    fileOpsLimit: r.ui.fileOpsLimit,
    browserLive: r.ui.browserLive ? 1 : 0,
    selected: r.ui.selected ?? "",
    trendPreview: r.ui.trendPreview ?? "",
    toolScanFailed: r.ds.toolScanFailed === true ? 1 : 0,
  }
  return r.view.Memo("details-files", cardVersion(r, base, extra), () => {
    const t = r.env.T
    const scope = scopeOf(base, r.ui)
    const order = messageOrderFor(r.ds, base)
    const derived = filesDerivedOf(base, r.ui, scope, r.directory, order, t)
    const visible = derived.shown.slice(0, r.ui.fileLimit)
    for (const file of visible) checkFileExistence(r, file.path)

    const filters = FILE_FILTERS.map((kind) =>
      CountToggle(r, {
        key: `file-filter:${kind}`,
        text: t(`files.kind.${kind}`),
        count: derived.kindCounts[kind].ops,
        active: r.ui.fileFilter === kind,
        help: t("files.chipTip", {
          files: String(derived.kindCounts[kind].files),
          ops: String(derived.kindCounts[kind].ops),
        }),
        onPress: () => applyUi(r, { fileFilter: r.ui.fileFilter === kind ? "all" : kind }),
      }),
    )
    const sorts = FILE_SORTS.map((sort) =>
      PressButton(r, {
        key: `file-sort:${sort}`,
        text: t(`files.sort.${sort}`),
        active: r.ui.fileSort === sort,
        onPress: () => applyUi(r, { fileSort: sort }),
      }),
    )
    const toolbar = [
      ui.col(
        { w: "full", gap: 6 },
        kids(
          ui.row({ w: "full", gap: 4, align: "center", wrap: true }, kids(...filters)),
          ui.row(
            { w: "full", gap: 6, align: "center", wrap: true },
            kids(
              SearchField(r, {
                key: "file-search",
                editor: r.env.editors.fileQuery,
                placeholder: t("files.search"),
              }),
              sorts,
            ),
          ),
        ),
      ),
    ]

    let content: any
    if (derived.groupCount === 0) {
      content = Muted(r, t(scope.stepScope === undefined ? "files.empty" : "files.emptyStep"))
    } else if (derived.shown.length === 0) {
      content = Muted(r, t("files.noMatch"))
    } else {
      const missingMap = r.env.state.fileMissing.get(r.sessionId)
      const rows = visible.map((file) => fileRow(r, base, derived.stamps, file, missingMap))
      content = ScrollList(
        r,
        {
          key: "files-scroll",
          maxH: DETAILS_LIST_MAX_H,
          gap: DETAILS_LIST_GAP,
          onScroll: (event: any) => {
            if (!nearScrollBottom(event)) return
            const next = nextLimit(r.ui.fileLimit, derived.shown.length)
            if (next !== r.ui.fileLimit) r.env.setUiField(r.ui, "fileLimit", next)
          },
        },
        kids(...rows),
      )
    }
    if (r.ds.toolScanFailed === true) {
      content = ui.col(
        { w: "full", gap: 4 },
        kids(
          ErrorNotice(r, {
            key: "files-scan-error",
            text: t("loadFailed"),
            onRetry: () => retryToolScan(r.env, r.ds),
          }),
          derived.groupCount === 0 ? Muted(r, t(scope.stepScope === undefined ? "files.empty" : "files.emptyStep")) : content ?? null,
        ),
      )
    }
    return Section(
      r,
      { title: t("files.title"), hint: derived.hint, key: "files", toolbar },
      content,
    )
  })
}

function CommandsSection(r: RenderCtx, base: SessionBase): any {
  const extra = {
    rev: localRevision(r, "commands"),
    commandFilter: r.ui.commandFilter,
    commandSort: r.ui.commandSort,
    commandQuery: r.ui.commandQuery,
    commandQueryVersion: r.env.editors?.commandQuery?.Version?.() ?? 0,
    commandProgram: r.ui.commandProgram ?? "",
    commandOpen: r.ui.commandOpen ?? "",
    commandLimit: r.ui.commandLimit,
    browserLive: r.ui.browserLive ? 1 : 0,
    selected: r.ui.selected ?? "",
    trendPreview: r.ui.trendPreview ?? "",
    toolScanFailed: r.ds.toolScanFailed === true ? 1 : 0,
  }
  return r.view.Memo("details-commands", cardVersion(r, base, extra), () => {
    const t = r.env.T
    const scope = scopeOf(base, r.ui)
    const order = messageOrderFor(r.ds, base)
    const derived = commandsDerivedOf(base, r.ui, scope, order)
    if (r.ui.commandProgram !== undefined && derived.effectiveProgram === undefined) {
      const stale = r.ui.commandProgram
      spawnTask(() => {
        if (r.env.state.revoked) return
        if (r.env.activeUi === r.ui && r.ui.commandProgram === stale) {
          r.env.setUiField(r.ui, "commandProgram", undefined)
        }
      })
    }
    const stamps = stepStampsFor(base)

    const filterRow = ui.row(
      { w: "full", gap: 4, align: "center", wrap: true },
      kids(
        COMMAND_FILTERS.map((kind) =>
          CountToggle(r, {
            key: `cmd-filter:${kind}`,
            text: t(`cmds.filter.${kind}`),
            count: derived.counts[kind],
            active: r.ui.commandFilter === kind,
            onPress: () => applyUi(r, { commandFilter: r.ui.commandFilter === kind ? "all" : kind }),
          }),
        ),
        ui.spacer(),
        (["latest", "slowest"] as const).map((sort) =>
          PressButton(r, {
            key: `cmd-sort:${sort}`,
            text: t(`cmds.sort.${sort}`),
            active: r.ui.commandSort === sort,
            help: t("cmds.sortTip"),
            onPress: () => applyUi(r, { commandSort: sort }),
          }),
        ),
      ),
    )
    const searchRow = ui.row(
      { w: "full", gap: 6, align: "center", wrap: true },
      kids(
        SearchField(r, {
          key: "command-search",
          editor: r.env.editors.commandQuery,
          placeholder: t("cmds.search"),
        }),
        SelectControl(r, {
          key: "command-program",
          value: derived.effectiveProgram ?? "",
          options: [
            { value: "", label: t("cmds.allPrograms") },
            ...derived.summary.programs.map((program) => ({
              value: program.name,
              label: `${program.name} ×${program.count}`,
            })),
          ],
          maxW: 220,
          onChange: (value) => applyUi(r, { commandProgram: value === "" ? undefined : value }),
        }),
      ),
    )
    const toolbar = [ui.col({ w: "full", gap: 6 }, kids(filterRow, searchRow))]
    const hint = t(scope.stepScope === undefined ? "commands.hint" : "commands.hintStep", {
      step: scope.stepScope ?? "",
      runs: String(derived.summary.runs),
      time: span(derived.summary.totalMs),
      failed: String(derived.summary.failed),
      rate: percent(derived.summary.failed, Math.max(1, derived.summary.runs)),
    })

    let content: any
    if (derived.commands.length === 0) {
      content = Muted(r, t(scope.stepScope === undefined ? "commands.empty" : "commands.emptyStep"))
    } else {
      const rail = derived.attention.length > 0 ? commandAttentionRail(r, derived.attention) : null
      if (derived.shown.length === 0) {
        content = ui.col({ w: "full", gap: 2 }, kids(rail, Muted(r, t("commands.noMatch"))))
      } else {
        const rows = derived.shown.slice(0, r.ui.commandLimit).map((row) => commandRow(r, base, stamps, row))
        const list = ScrollList(
          r,
          {
            key: "commands-scroll",
            maxH: DETAILS_LIST_MAX_H,
            gap: DETAILS_LIST_GAP,
            onScroll: (event: any) => {
              if (!nearScrollBottom(event)) return
              const next = nextLimit(r.ui.commandLimit, derived.shown.length)
              if (next !== r.ui.commandLimit) r.env.setUiField(r.ui, "commandLimit", next)
            },
          },
          kids(...rows),
        )
        // Keep the attention rail out of the 10-row viewport so rows are not pushed out of view.
        content = rail !== null ? ui.col({ w: "full", gap: 2 }, kids(rail, list)) : list
      }
    }
    if (r.ds.toolScanFailed === true) {
      content = ui.col(
        { w: "full", gap: 4 },
        kids(
          ErrorNotice(r, {
            key: "commands-scan-error",
            text: t("loadFailed"),
            onRetry: () => retryToolScan(r.env, r.ds),
          }),
          derived.commands.length === 0 ? Muted(r, t(scope.stepScope === undefined ? "commands.empty" : "commands.emptyStep")) : content,
        ),
      )
    }
    return Section(r, { title: t("commands.title"), hint, key: "commands", toolbar }, content)
  })
}

export function renderBrowser(r: RenderCtx): any {
  wireCommandQueryEditor(r)
  ensureToolScan(r.env, r.ds)
  const base = sessionBaseOf(r.env, r.ds, "browser")
  const jump = r.ds.cache.detailsJump === true
  const jumpBelow = r.ds.cache.detailsJumpBelow === true
  return ui.col(
    { w: "full", gap: 12 },
    kids(
      renderTrendSection(r, base),
      renderTimingTrendSection(r, base),
      BrowserSection(r, base, jump, jumpBelow),
      EventsSection(r, base),
      CompactionsSection(r, base),
      FilesSection(r, base),
      CommandsSection(r, base),
    ),
  )
}
