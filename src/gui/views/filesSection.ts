import { clock, fmt, groupFileOps, type FileOpRow, type FileRow } from "../../shared/report.ts"
import { LIST_PAGE } from "../paging.ts"
import { color, muted, section, searchField, toggleButton, toolbar } from "../components.ts"
import type { RenderContext } from "../components.ts"
import { FILE_FILTERS, FILE_SORTS, fileGlyphOf, isImagePath, previewableFile, splitFilePath } from "../panelSupport.ts"

function fileHref(ctx: RenderContext, path: string): string {
  return /^([A-Za-z]:[\\/]|\\\\|\/)/.test(path)
    ? path
    : `${ctx.store.directory.replace(/[\\/]+$/, "")}/${path.replace(/^\.?[\\/]/, "")}`
}

export function renderFilesSection(ctx: RenderContext): any {
  const { ui, t, store, base } = ctx
  if (store.view !== "browser") return null
  const step = store.browserStep(base)
  const order = base.messageOrder
  const cutoff = step === undefined ? undefined : order.get(step.id)
  const scopedOps = (base.files as FileOpRow[]).filter((op) => {
    if (cutoff === undefined) return true
    const index = order.get(op.messageID)
    return index !== undefined && index <= cutoff
  })
  const groups = groupFileOps(scopedOps, store.directory)
  const needle = store.query("fileQuery").trim().toLowerCase()
  const searched = needle === "" ? groups : groups.filter((row) => row.path.toLowerCase().includes(needle))
  const fileKindCounts = (() => {
    const counts: Record<string, { files: number; ops: number }> = {
      all: { files: 0, ops: 0 },
      read: { files: 0, ops: 0 },
      write: { files: 0, ops: 0 },
      search: { files: 0, ops: 0 },
      image: { files: 0, ops: 0 },
    }
    for (const row of searched) {
      counts.all.files += 1
      counts.all.ops += row.ops.length
      if (row.reads > 0) {
        counts.read.files += 1
        counts.read.ops += row.reads
      }
      if (row.writes > 0) {
        counts.write.files += 1
        counts.write.ops += row.writes
      }
      if (row.searches > 0) {
        counts.search.files += 1
        counts.search.ops += row.searches
      }
      if (isImagePath(row.path)) {
        counts.image.files += 1
        counts.image.ops += row.ops.length
      }
    }
    return counts
  })()
  const shown: FileRow[] = (() => {
    const filter = store.fileFilter
    const matches = (row: FileRow) =>
      filter === "all"
        ? true
        : filter === "image"
          ? isImagePath(row.path)
          : filter === "read"
            ? row.reads > 0
            : filter === "write"
              ? row.writes > 0
              : row.searches > 0
    const countOf = (row: FileRow) =>
      filter === "read" ? row.reads : filter === "write" ? row.writes : filter === "search" ? row.searches : row.ops.length
    const latestOf = (row: FileRow) => row.ops[0]?.at ?? 0
    const linesOf = (row: FileRow) => row.additions + row.deletions
    const pathOf = (row: FileRow) => row.path
    const byPath = (left: FileRow, right: FileRow) => (pathOf(left) < pathOf(right) ? -1 : 1)
    const baseOf = (row: FileRow) => splitFilePath(pathOf(row)).base
    const byName = (left: FileRow, right: FileRow) =>
      baseOf(left) !== baseOf(right) ? (baseOf(left) < baseOf(right) ? -1 : 1) : byPath(left, right)
    const byLatest = (left: FileRow, right: FileRow) => latestOf(right) - latestOf(left)
    const comparators: Record<string, (left: FileRow, right: FileRow) => number> = {
      count: (left, right) => countOf(right) - countOf(left) || byLatest(left, right),
      lines: (left, right) => linesOf(right) - linesOf(left) || byPath(left, right),
      latest: byLatest,
      path: byPath,
      name: byName,
    }
    return searched.filter(matches).sort(comparators[store.fileSort] ?? comparators.count)
  })()
  const totals = shown.reduce(
    (acc, row) => ({ files: acc.files + 1, added: acc.added + row.additions, removed: acc.removed + row.deletions }),
    { files: 0, added: 0, removed: 0 },
  )
  const scopeLabel = store.stepScopeLabel(base)
  const hintBase =
    scopeLabel === undefined
      ? t("files.hint", { count: String(totals.files) })
      : t("files.hintStep", { step: scopeLabel, count: String(totals.files) })
  const fileHint = totals.added + totals.removed > 0 ? `${hintBase} · +${fmt(totals.added)} −${fmt(totals.removed)}` : hintBase

  const filters = FILE_FILTERS.map((kind) =>
    toggleButton(
      ctx,
      `${t(`files.kind.${kind}`)} ${String(fileKindCounts[kind].ops)}`,
      store.fileFilter === kind,
      () => {
        store.fileFilter = store.fileFilter === kind ? "all" : kind
        store.fire()
      },
      { title: t("files.chipTip", { files: String(fileKindCounts[kind].files), ops: String(fileKindCounts[kind].ops) }) },
    ),
  )
  const sorts = FILE_SORTS.map((sort) =>
    toggleButton(ctx, t(`files.sort.${sort}`), store.fileSort === sort, () => {
      store.fileSort = sort
      store.fire()
    }),
  )
  const toolbarNode = ui.col({ w: "full", gap: 4 }, [
    toolbar(ctx, filters),
    toolbar(ctx, [searchField(ctx, "fileQuery", t("files.search")), ...sorts]),
  ])

  const children: any[] = []
  if (groups.length === 0) {
    children.push(muted(ctx, t(scopeLabel === undefined ? "files.empty" : "files.emptyStep")))
  } else if (shown.length === 0) {
    children.push(muted(ctx, t("files.noMatch")))
  } else {
    const visible = shown.slice(0, store.fileLimit)
    const rows: any[] = []
    for (const file of visible) {
      const glyph = fileGlyphOf(file.path)
      const parts = splitFilePath(file.path)
      const open = store.fileOpen === file.path
      const exists = store.fileExists(file.path)
      const missing = !exists
      const previewable = !missing && previewableFile(file.path)
      const viewBody: any[] = [
        ui.text(open ? "▾" : "▸", { size: 10, color: "text-faint", w: 10, shrink: false }),
        ui.text(glyph.label, {
          size: 8,
          weight: "semibold",
          color: color(ui, glyph.color),
          px: 3,
          py: 1,
          radius: 3,
          fill: "surface-2",
          w: 24,
          textAlign: "center",
          shrink: false,
        }),
        ui.text(parts.dir, { size: 10, color: "text-faint", truncate: true, minW: 0, shrink: true }),
        previewable
          ? ui.box(
              {
                role: "button",
                focusable: true,
                hover: "surface-hover",
                radius: 3,
                px: 2,
                help: `${t("files.preview")} · ${file.path}`,
                onPress: () => store.previewFile(file.path),
              },
              [ui.text(parts.base, { size: 10, weight: "semibold", color: "text-interactive", noWrap: true })],
            )
          : ui.text(parts.base, {
              size: 10,
              weight: "semibold",
              color: missing ? "text-faint" : "text-strong",
              noWrap: true,
              help: missing ? t("files.missing") : file.path,
            }),
      ]
      if (file.reads > 0) viewBody.push(ui.text(`R${fmt(file.reads)}`, { size: 9, color: "text-interactive", tabular: true, help: t("files.kind.read") }))
      if (file.writes > 0) viewBody.push(ui.text(`W${fmt(file.writes)}`, { size: 9, color: "status-success", tabular: true, help: t("files.kind.write") }))
      if (file.searches > 0) viewBody.push(ui.text(`S${fmt(file.searches)}`, { size: 9, color: "status-warning", tabular: true, help: t("files.kind.search") }))
      if (file.additions + file.deletions > 0) {
        viewBody.push(
          ui.row({ align: "center", gap: 2, shrink: false }, [
            ...(file.additions > 0 ? [ui.text(`+${fmt(file.additions)}`, { size: 9, color: "status-success", tabular: true })] : []),
            ...(file.deletions > 0 ? [ui.text(` −${fmt(file.deletions)}`, { size: 9, color: "status-danger", tabular: true })] : []),
          ]),
        )
      }
      viewBody.push(ui.text(clock(file.ops[0]?.at ?? 0), { size: 9, color: "text-faint", tabular: true, noWrap: true }))
      const opNodes: any[] = []
      if (open) {
        const opsShown = file.ops.slice(0, store.fileOpsLimit)
        for (const op of opsShown) {
          const stampRow = base.stepStampByID.get(op.messageID)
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
          opNodes.push(
            ui.box(
              {
                key: `file-op-${op.id}`,
                w: "full",
                role: "button",
                focusable: true,
                hover: "surface-hover",
                radius: 4,
                px: 4,
                py: 2,
                pl: 20,
                help: t("files.open"),
                onPress: () => store.focusFileOp(op.messageID, op.path),
              },
              [
                ui.row({ w: "full", align: "center", gap: 6, minW: 0 }, [
                  ui.text(t(`file.${op.kind}`), { size: 9, color: "text-weak", w: 34, shrink: false }),
                  ui.text(op.tool, { size: 9, color: "text-faint", w: 44, shrink: false, truncate: true }),
                  ui.text(op.detail ?? "", { size: 9, color: "text-faint", grow: 1, truncate: true, minW: 0 }),
                  ui.text(outcome, { size: 9, color: op.status === "failed" || op.status === "error" ? "status-danger" : "text-faint", tabular: true, noWrap: true }),
                  ui.text(clock(op.at), { size: 9, color: "text-faint", tabular: true, noWrap: true }),
                  ...(stampRow !== undefined
                    ? [ui.text(`T${stampRow.turn} S${stampRow.step}`, { size: 9, color: "text-faint", tabular: true, noWrap: true })]
                    : []),
                ]),
              ],
            ),
          )
        }
        if (file.ops.length > store.fileOpsLimit) {
          opNodes.push(
            toggleButton(ctx, t("browser.showAll", { count: String(file.ops.length) }), false, () => {
              store.fileOpsLimit = file.ops.length
              store.fire()
            }),
          )
        }
      }
      rows.push(
        ui.col({ key: `file-${file.path}`, w: "full", gap: 2 }, [
          ui.box(
            {
              key: `file-head-${file.path}`,
              w: "full",
              role: "button",
              focusable: true,
              hover: "surface-hover",
              press: "surface-press",
              radius: 4,
              px: 4,
              py: 2,
              fill: open ? "surface-selected" : undefined,
              help: file.path,
              onPress: () => {
                store.fileOpen = open ? undefined : file.path
                if (!open) store.fileOpsLimit = LIST_PAGE
                store.fire()
              },
            },
            [ui.row({ w: "full", align: "center", gap: 4, minW: 0 }, viewBody)],
          ),
          ...(opNodes.length > 0 ? [ui.col({ w: "full", gap: 1 }, opNodes)] : []),
        ]),
      )
    }
    children.push(
      ui.col(
        {
          w: "full",
          maxH: 340,
          scrollY: true,
          gap: 3,
          minH: 0,
          onScroll: (event: any) => {
            if (store.fileLimit >= shown.length) return
            const near = typeof event.fy === "number" ? event.fy >= 0.97 : typeof event.y === "number" && typeof event.maxY === "number" && event.y >= event.maxY - 24
            if (near) {
              store.fileLimit = Math.min(shown.length, store.fileLimit + LIST_PAGE)
              store.fire()
            }
          },
        },
        rows,
      ),
    )
  }
  return section(ctx, {
    key: "oc-files",
    title: t("files.title"),
    hint: fileHint,
    toolbar: toolbarNode,
    children,
    gap: 4,
  })
}

void fileHref
