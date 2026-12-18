import { SLOW_COMMAND_MS, clock, fmt, percent, span, summarizeCommands, type CommandFilter, type CommandSort } from "../../shared/report.ts"
import { chip, color, muted, section, searchField, toggleButton, toolbar } from "../components.ts"
import type { RenderContext } from "../components.ts"
import { COMMAND_FILTERS, COMMAND_GLYPH, commandDurationColor } from "../panelSupport.ts"
import { LIST_PAGE } from "../paging.ts"

export function renderCommandsSection(ctx: RenderContext): any {
  const { ui, t, store, base, controller } = ctx
  if (store.view !== "browser") return null
  const step = store.browserStep(base)
  const order = base.messageOrder
  const cutoff = step === undefined ? undefined : order.get(step.id)
  const commands = base.allCommands.filter((row) => {
    if (cutoff === undefined) return true
    const index = order.get(row.messageID)
    return index !== undefined && index <= cutoff
  })
  const summary = summarizeCommands(commands)
  const stepScope = store.stepScopeLabel(base)
  const query = store.query("commandQuery")
  const needle = query.trim().toLowerCase()
  const program = store.commandProgram
  const matched = commands.filter((row) => {
    if (program !== undefined && !row.programs.includes(program)) return false
    if (needle === "") return true
    return `${row.command} ${row.description ?? ""} ${row.workdir ?? ""} ${row.programs.join(" ")}`.toLowerCase().includes(needle)
  })
  const counts: Record<CommandFilter, number> = { all: 0, failed: 0, slow: 0, background: 0 }
  for (const row of matched) {
    counts.all += 1
    if (row.status === "failed") counts.failed += 1
    if ((row.duration ?? 0) >= SLOW_COMMAND_MS) counts.slow += 1
    if (row.background) counts.background += 1
  }
  const filtered = (() => {
    const filter = store.commandFilter
    const rows = matched.filter((row) =>
      filter === "failed"
        ? row.status === "failed"
        : filter === "slow"
          ? (row.duration ?? 0) >= SLOW_COMMAND_MS
          : filter === "background"
            ? row.background
            : true,
    )
    return store.commandSort === "slowest"
      ? rows.sort((left, right) => (right.duration ?? -1) - (left.duration ?? -1) || right.at - left.at)
      : rows.sort((left, right) => right.at - left.at)
  })()
  // A step change can shrink the program list; drop a program that is no longer in scope.
  if (store.commandProgram !== undefined && !summary.programs.some((entry) => entry.name === store.commandProgram)) {
    store.commandProgram = undefined
  }
  const setQueryValue = (value: string) => {
    store.ui.commandQuery = value
    controller.syncEditor("commandQuery", value)
  }
  const attention: Array<{ key: string; label: string; value: string; count: string; on: boolean; apply: () => void }> = []
  const current = {
    filter: store.commandFilter,
    sort: store.commandSort,
    query,
    program: store.commandProgram,
  }
  const pushAttention = (
    key: string,
    label: string,
    value: string,
    count: string,
    patch: { filter?: CommandFilter; sort?: CommandSort; query?: string; program?: string },
  ) => {
    const on =
      (patch.filter ?? "all") === current.filter &&
      (patch.sort ?? "latest") === current.sort &&
      (patch.query ?? "") === current.query &&
      (patch.program ?? undefined) === current.program
    attention.push({
      key,
      label,
      value,
      count,
      on,
      apply: () => {
        if (on) {
          store.commandFilter = "all"
          store.commandSort = "latest"
          setQueryValue("")
          store.commandProgram = undefined
        } else {
          store.commandFilter = patch.filter ?? "all"
          store.commandSort = patch.sort ?? "latest"
          setQueryValue(patch.query ?? "")
          store.commandProgram = patch.program
        }
        store.fire()
      },
    })
  }
  if (summary.slowest !== undefined) {
    pushAttention("slowest", t("cmds.rail.slowest"), summary.slowest.preview, span(summary.slowest.ms), {
      sort: "slowest",
      query: summary.slowest.preview,
    })
  }
  if (summary.failing !== undefined) {
    pushAttention("failing", t("cmds.rail.failing"), summary.failing.program, `×${summary.failing.count}`, {
      filter: "failed",
      program: summary.failing.program,
      query: summary.failing.program,
    })
  }
  if (summary.repeats !== undefined) {
    pushAttention("repeats", t("cmds.rail.repeats"), summary.repeats.preview, `×${summary.repeats.count}`, {
      query: summary.repeats.preview,
    })
  }
  if (summary.background > 0) {
    pushAttention("background", t("cmds.rail.bgRuns"), "", `×${summary.background}`, { filter: "background" })
  }

  const filterButtons = COMMAND_FILTERS.map((kind) =>
    toggleButton(ctx, `${t(`cmds.filter.${kind}`)} ${counts[kind]}`, store.commandFilter === kind, () => {
      store.commandFilter = store.commandFilter === kind ? "all" : kind
      store.fire()
    }),
  )
  const sortButtons = (["latest", "slowest"] as const).map((sort) =>
    toggleButton(ctx, t(`cmds.sort.${sort}`), store.commandSort === sort, () => {
      store.commandSort = sort
      store.fire()
    }, { title: t("cmds.sortTip") }),
  )
  const programOptions = [
    { value: "", label: t("cmds.allPrograms") },
    ...summary.programs.map((entry) => ({ value: entry.name, label: `${entry.name} ×${entry.count}` })),
  ]
  const toolbarNode = ui.col({ w: "full", gap: 4 }, [
    toolbar(ctx, [
      ...filterButtons,
      ui.spacer({ grow: 1 }),
      ...sortButtons,
    ]),
    toolbar(ctx, [
      searchField(ctx, "commandQuery", t("cmds.search")),
      ui.select({
        value: store.commandProgram ?? "",
        options: programOptions,
        onChange: (event: any) => {
          const value = String(event.value ?? "")
          store.commandProgram = value === "" ? undefined : value
          store.fire()
        },
        w: 150,
      }),
    ]),
  ])

  const body: any[] = []
  if (commands.length === 0) {
    body.push(muted(ctx, t(stepScope === undefined ? "commands.empty" : "commands.emptyStep")))
  } else if (filtered.length === 0) {
    body.push(muted(ctx, t("commands.noMatch")))
  } else {
    if (attention.length > 0) {
      body.push(
        ui.row({ w: "full", align: "center", gap: 4, wrap: true }, [
          ui.text(t("cmds.attention"), { size: 10, color: "text-faint" }),
          ...attention.map((item) =>
            ui.box(
              {
                key: `attention-${item.key}`,
                role: "button",
                focusable: true,
                hover: "surface-hover",
                press: "surface-press",
                radius: 5,
                px: 6,
                py: 2,
                fill: item.on ? "surface-selected" : "surface-2",
                help: t("cmds.attentionTip"),
                onPress: item.apply,
              },
              [
                ui.row({ align: "center", gap: 4 }, [
                  ui.box({ w: 5, h: 5, radius: 3, fill: color(ui, "#5b8def") }),
                  ui.text(item.label, { size: 9, color: "text-faint" }),
                  ...(item.value !== "" ? [ui.text(item.value, { size: 9, color: "text-strong", truncate: true, maxW: 140 })] : []),
                  ui.text(item.count, { size: 9, color: "text-weak", tabular: true }),
                ]),
              ],
            ),
          ),
        ]),
      )
    }
    const shownRows = filtered.slice(0, store.commandLimit)
    const rowNodes: any[] = []
    for (const row of shownRows) {
      const open = store.commandExpanded.has(row.id)
      const detailRow = open ? store.commandDetail(base, row.id) : undefined
      const output = detailRow?.output ?? ""
      const glyph = COMMAND_GLYPH[row.status as keyof typeof COMMAND_GLYPH] ?? COMMAND_GLYPH.completed
      const stampRow = base.stepStampByID.get(row.messageID)
      const stampText = stampRow === undefined ? "" : `T${stampRow.turn} S${stampRow.step}`
      const head: any[] = [
        ui.text(open ? "▾" : "▸", { size: 10, color: "text-faint", w: 10, shrink: false }),
        ui.text(glyph.glyph, { size: 10, color: color(ui, glyph.color), w: 12, shrink: false, help: t(glyph.label) }),
      ]
      if (row.nested) head.push(chip(ctx, { name: t("cmds.tool.nested") }))
      if (row.background) head.push(chip(ctx, { name: t("cmds.bgBadge") }))
      head.push(ui.text(row.preview, { size: 10, color: "text-weak", mono: true, grow: 1, truncate: true, minW: 0, help: row.description ?? row.command }))
      if (row.lines > 1) head.push(chip(ctx, { name: t("cmds.lines", { n: fmt(row.lines) }) }))
      if (row.heredoc) head.push(chip(ctx, { name: t("cmds.heredoc") }))
      if (row.inline) head.push(chip(ctx, { name: t("cmds.inline") }))
      const durationColor = row.duration !== undefined ? commandDurationColor(row.duration) : undefined
      head.push(
        ui.text(row.duration === undefined ? t("cmds.status.running") : span(row.duration), {
          size: 10,
          color: durationColor === undefined ? "text-weak" : color(ui, durationColor),
          tabular: true,
          noWrap: true,
        }),
      )
      const detailNodes: any[] = []
      if (open) {
        const facts: any[] = [ui.text(t(glyph.label), { size: 9, color: "text-faint" })]
        if (row.exit !== undefined) facts.push(ui.text(t("cmds.exit", { n: String(row.exit) }), { size: 9, color: "text-faint" }))
        if (row.duration !== undefined) facts.push(ui.text(span(row.duration), { size: 9, color: "text-faint" }))
        if (row.workdir !== undefined) facts.push(ui.text(row.workdir, { size: 9, color: "text-faint", truncate: true, maxW: 240, help: row.workdir }))
        if (row.timeoutMs !== undefined) facts.push(ui.text(t("cmds.timeoutSet", { t: span(row.timeoutMs) }), { size: 9, color: "text-faint" }))
        if (row.outChars > 0) {
          facts.push(ui.text(t("cmds.output", { n: fmt(row.outChars) }) + (row.truncated ? ` · ${t("cmds.outTruncated")}` : ""), { size: 9, color: "text-faint" }))
        }
        if (stampText !== "") facts.push(ui.text(stampText, { size: 9, color: "text-faint", tabular: true }))
        facts.push(
          ui.box(
            { role: "button", focusable: true, hover: "surface-hover", radius: 3, px: 4, py: 1, onPress: () => store.focusCommand(row) },
            [ui.text(t("cmds.reveal"), { size: 9, color: "text-interactive" })],
          ),
        )
        detailNodes.push(
          ui.col({ w: "full", gap: 4, pl: 18 }, [
            ui.row({ w: "full", align: "center", gap: 8, wrap: true }, facts),
            ui.col({ w: "full", maxH: 120, scrollY: true, minH: 0, pad: 6, radius: 5, fill: "surface-2" }, [
              ui.text(row.command, { size: 10, mono: true, color: "text-weak", wrap: true, selectable: true }),
            ]),
            ...(open && detailRow === undefined
              ? [muted(ctx, t("loading"))]
              : output === ""
                ? [muted(ctx, t("cmds.result.empty"))]
                : [
                    ui.text(`${t("cmds.lines", { n: fmt(row.outLines) })} · ${t("cmds.output", { n: fmt(row.outChars) })}`, {
                      size: 9,
                      color: "text-faint",
                    }),
                    ui.col({ w: "full", maxH: 180, scrollY: true, minH: 0, pad: 6, radius: 5, fill: "surface-2" }, [
                      ui.text(output, { size: 10, mono: true, color: "text-weak", wrap: true, selectable: true }),
                    ]),
                  ]),
          ]),
        )
      }
      rowNodes.push(
        ui.col({ key: `cmd-${row.id}`, w: "full", gap: 2 }, [
          ui.row({ w: "full", align: "center", gap: 2, minW: 0 }, [
            ui.box(
              {
                key: `cmd-head-${row.id}`,
                role: "button",
                focusable: true,
                hover: "surface-hover",
                press: "surface-press",
                radius: 4,
                px: 4,
                py: 2,
                grow: 1,
                minW: 0,
                fill: open ? "surface-selected" : undefined,
                help: row.description ?? row.command,
                onPress: () => store.toggleSetEntry(store.commandExpanded, row.id),
              },
              [ui.row({ w: "full", align: "center", gap: 4, minW: 0 }, head)],
            ),
            ui.box(
              {
                role: "button",
                focusable: true,
                hover: "surface-hover",
                radius: 4,
                px: 4,
                py: 2,
                help: t("cmds.revealTip"),
                onPress: () => store.focusCommand(row),
              },
              [
                ui.text(`${stampText !== "" ? `${stampText} · ` : ""}${clock(row.at)}`, {
                  size: 9,
                  color: "text-faint",
                  tabular: true,
                  noWrap: true,
                }),
              ],
            ),
          ]),
          ...detailNodes,
        ]),
      )
    }
    if (filtered.length > shownRows.length) {
      rowNodes.push(
        toggleButton(ctx, t("browser.showAll", { count: String(filtered.length) }), false, () => {
          store.commandLimit = filtered.length
          store.fire()
        }),
      )
    }
    body.push(
      ui.col(
        {
          w: "full",
          maxH: 360,
          scrollY: true,
          gap: 3,
          minH: 0,
          onScroll: (event: any) => {
            if (store.commandLimit >= filtered.length) return
            const near = typeof event.fy === "number" ? event.fy >= 0.97 : typeof event.y === "number" && typeof event.maxY === "number" && event.y >= event.maxY - 24
            if (near) {
              store.commandLimit = Math.min(filtered.length, store.commandLimit + LIST_PAGE)
              store.fire()
            }
          },
        },
        rowNodes,
      ),
    )
  }
  const hint = t(stepScope === undefined ? "commands.hint" : "commands.hintStep", {
    step: stepScope ?? "",
    runs: String(summary.runs),
    time: span(summary.totalMs),
    failed: String(summary.failed),
    rate: percent(summary.failed, Math.max(1, summary.runs)),
  })
  return section(ctx, {
    key: "oc-commands",
    title: t("commands.title"),
    hint,
    toolbar: toolbarNode,
    children: body,
    gap: 4,
  })
}
