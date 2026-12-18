import { EVENT_KINDS, fmt, percent, percent2, span } from "../../shared/report.ts"
import { CATEGORY_COLOR } from "../colors.ts"
import { chip, chipRow, color, dot, fleetAvatar, growOnScroll, muted, progressBar, section, stat, statGrid } from "../components.ts"
import type { RenderContext } from "../components.ts"
import { fleetHue } from "../fleetModel.ts"
import { TIMING_COLOR } from "../panelSupport.ts"

export function renderOverview(ctx: RenderContext): any[] {
  const { ui, t, store, base } = ctx
  const out: any[] = []

  const tools = base.tools
  const topTools = tools.slice(0, 8)
  const toolChips = topTools.map((tool) => chip(ctx, { name: tool.name, value: String(tool.calls), title: `${tool.name} ×${tool.calls}` }))
  if (tools.length > 8) toolChips.push(chip(ctx, { value: `+${tools.length - 8}` }))
  const eventChips = EVENT_KINDS.map((kind) =>
    chip(ctx, { name: t(`event.kind.${kind}`), value: String((base.eventCounts as any)[kind] ?? 0) }),
  )

  const summaryBlock = (label: string, value: string, extra: string[] = []) =>
    ui.col({ minW: 110, grow: 1, gap: 1 }, [
      ui.text(label, { size: 10, color: "text-faint", noWrap: true }),
      ui.text(value, { size: 15, weight: "semibold", color: "text-strong", tabular: true, noWrap: true }),
      ...extra.map((text) => ui.text(text, { size: 10, color: "text-faint", wrap: true })),
    ])

  const summaryRow = ui.row({ w: "full", gap: 12, wrap: true }, [
    summaryBlock(t("stats.ioTitle"), `${fmt(base.tokens.input + base.tokens.read + base.tokens.write)} / ${fmt(base.tokens.output)}`),
    summaryBlock(t("stats.cacheHit"), percent2(base.tokens.read, base.tokens.input + base.tokens.read + base.tokens.write), [
      t("stats.cache", { read: fmt(base.tokens.read), write: fmt(base.tokens.write) }),
    ]),
    summaryBlock(t("stats.cost"), `$${base.costStats.total.toFixed(4)}`, [
      t("stats.costStep", { value: `$${base.costStats.average.toFixed(4)}` }),
      base.costStats.estimated > 0 ? t("stats.costNote") : t("stats.costProvider"),
    ]),
  ])

  out.push(
    section(ctx, {
      key: "oc-stats",
      title: t("stats.title"),
      hint: t("stats.hint"),
      children: [
        summaryRow,
        statGrid(ctx, [
          stat(ctx, { label: t("stats.turns"), value: String(base.turnCount) }),
          stat(ctx, { label: t("stats.steps"), value: String(base.steps.length) }),
          stat(ctx, { label: t("stats.modelReplies"), value: String(base.modelReplies), hint: t("stats.modelRepliesHint") }),
          stat(ctx, { label: t("stats.skills"), value: String(base.skillLoads) }),
        ]),
        statGrid(ctx, [
          stat(ctx, { label: t("stats.toolCalls"), value: String(tools.reduce((sum, tool) => sum + tool.calls, 0)) }),
          stat(ctx, { label: t("stats.commands"), value: String(base.allCommands.length) }),
          stat(ctx, {
            label: t("stats.filesLabel"),
            value: `${base.fileCounts.read} / ${base.fileCounts.write} / ${base.fileCounts.search}`,
            hint: t("stats.filesHint"),
          }),
          stat(ctx, { label: t("stats.eventsLabel"), value: String(base.sessionIndex.eventTotal) }),
        ]),
        chipRow(ctx, toolChips),
        chipRow(ctx, eventChips),
      ],
    }),
  )

  const tokenStats = base.tokenStats
  const tokenChildren: any[] = []
  if (tokenStats === undefined) {
    tokenChildren.push(muted(ctx, t("tokens.empty")))
  } else {
    tokenChildren.push(
      ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
        ui.text(fmt(tokenStats.total), { size: 18, weight: "semibold", color: "text-strong", tabular: true }),
        ui.text(t("tokens.total"), { size: 10, color: "text-faint" }),
        ui.text(t("tokens.inputOutput", { input: fmt(tokenStats.input), output: fmt(tokenStats.output) }), {
          size: 10,
          color: "text-faint",
        }),
      ]),
      progressBar(
        ctx,
        base.tokenCategories.map((category) => ({
          value: tokenStats.byCategory[category],
          color: CATEGORY_COLOR[category],
          title: `${t(`category.${category}`)} ≈${fmt(tokenStats.byCategory[category])}`,
        })),
      ),
      ui.col(
        { w: "full", gap: 2 },
        base.tokenCategories.map((category) =>
          ui.row({ w: "full", align: "center", gap: 6 }, [
            dot(ui, CATEGORY_COLOR[category], 8),
            ui.text(t(`category.${category}`), { size: 10, color: "text-weak", grow: 1, truncate: true }),
            ui.text(`≈${fmt(tokenStats.byCategory[category])} (${percent(tokenStats.byCategory[category], tokenStats.total)})`, {
              size: 10,
              color: "text-faint",
              tabular: true,
              noWrap: true,
            }),
          ]),
        ),
      ),
      muted(ctx, t("tokens.note")),
    )
    if (base.tokenView?.headerMissing) tokenChildren.push(muted(ctx, t("tokens.headerMissing")))
  }
  out.push(
    section(ctx, {
      key: "oc-tokens",
      title: t("tokens.title"),
      hint: tokenStats?.cacheHit === undefined ? undefined : t("stats.cacheHitValue", { value: tokenStats.cacheHit.toFixed(2) }),
      children: tokenChildren,
    }),
  )

  // Timing stats.
  const timing = base.timing
  const timingRows: Array<{ key: string; label: string; ms: number; color: string; count?: string }> = [
    {
      key: "ttft",
      label: t("timing.ttft"),
      ms: timing.ttft ?? 0,
      color: TIMING_COLOR.ttft,
      count: t("timing.callTimes", { n: fmt(timing.ttftSteps) }),
    },
  ]
  if (timing.split) {
    timingRows.push(
      {
        key: "reasoning",
        label: t("timing.reasoning"),
        ms: timing.reasoning,
        color: TIMING_COLOR.reasoning,
        count: timing.reasoningBlocks > 0 ? t("timing.blockTimes", { n: fmt(timing.reasoningBlocks) }) : undefined,
      },
      {
        key: "text",
        label: t("timing.text"),
        ms: timing.text,
        color: TIMING_COLOR.text,
        count: timing.textBlocks > 0 ? t("timing.blockTimes", { n: fmt(timing.textBlocks) }) : undefined,
      },
      {
        key: "toolArgs",
        label: t("timing.toolArgs"),
        ms: timing.toolArgs,
        color: TIMING_COLOR.toolArg,
        count: timing.toolArgBlocks > 0 ? t("timing.blockTimes", { n: fmt(timing.toolArgBlocks) }) : undefined,
      },
    )
  } else {
    timingRows.push({ key: "gen", label: t("timing.gen"), ms: timing.gen, color: TIMING_COLOR.reasoning })
  }
  timingRows.push(
    {
      key: "tools",
      label: t("timing.tools"),
      ms: timing.tool,
      color: TIMING_COLOR.tools,
      count: t("timing.toolTimes", { n: fmt(timing.toolCalls) }),
    },
    { key: "question", label: t("timing.question"), ms: timing.question, color: TIMING_COLOR.question },
    {
      key: "other",
      label: t("timing.other"),
      ms: timing.overhead + (timing.split ? timing.genLeftover : 0),
      color: TIMING_COLOR.other,
    },
  )
  const heroBlock = (label: string, value: string, extra: string[] = []) =>
    ui.col({ minW: 110, grow: 1, gap: 1 }, [
      ui.text(label, { size: 10, color: "text-faint", noWrap: true }),
      ui.text(value, { size: 16, weight: "semibold", color: "text-strong", tabular: true, noWrap: true }),
      ...extra.map((text) => ui.text(text, { size: 10, color: "text-faint", wrap: true })),
    ])
  const timingExtra: string[] = []
  if (timing.question > 0) timingExtra.push(t("timing.questionExcluded", { value: span(timing.question) }))
  if (timing.delegation > 0) timingExtra.push(t("timing.delegationExcluded", { value: span(timing.delegation) }))
  const timingToolRows = base.topTools.map((tool) =>
    ui.row({ w: "full", align: "center", gap: 8, pad: 2 }, [
      ui.text(tool.name, { size: 10, color: "text-strong", grow: 1, truncate: true }),
      ui.text(
        `${tool.calls}× · ${span(tool.total)} · p50 ${span(tool.p50)}${tool.failed > 0 ? ` · ${String(tool.failed)} failed` : ""}`,
        { size: 10, color: "text-faint", tabular: true, noWrap: true },
      ),
    ]),
  )
  out.push(
    section(ctx, {
      key: "oc-timing",
      title: t("timing.title"),
      children: [
        ui.row({ w: "full", gap: 12, wrap: true }, [
          heroBlock(t("timing.activeTitle"), span(base.activeTiming), timingExtra),
          heroBlock(t("timing.rateTitle"), `${fmt(timing.rate)} tok/s`, [t("timing.outputLine", { output: fmt(timing.decoded) })]),
          heroBlock(
            t("timing.ttftTitle"),
            timing.ttftAvg === undefined ? "—" : span(timing.ttftAvg ?? 0),
            [t("timing.ttftCoverage", { known: String(timing.ttftSteps), total: String(timing.steps) })],
          ),
        ]),
        muted(ctx, t("timing.distribution")),
        progressBar(
          ctx,
          timingRows.map((row) => ({ value: row.ms, color: row.color, title: `${row.label} ${span(row.ms)}` })),
        ),
        statGrid(
          ctx,
          timingRows.map((row) =>
            stat(ctx, {
              label: row.label,
              value: span(row.ms),
              hint: [percent(row.ms, timing.wall), row.count].filter((part) => part !== undefined).join(" · "),
              color: row.color,
            }),
          ),
          4,
        ),
        muted(ctx, t("timing.ttftNote")),
        muted(ctx, t("timing.note", { span: base.sessionSpan > 0 ? span(base.sessionSpan) : "—" })),
        muted(ctx, t("timing.toolsTitle")),
        base.topTools.length > 0 ? ui.col({ w: "full", gap: 2 }, timingToolRows) : muted(ctx, t("timing.toolsEmpty")),
      ],
    }),
  )

  // Current Context.
  const currentChildren: any[] = []
  if (base.currentUsed <= 0) {
    currentChildren.push(muted(ctx, store.loading ? t("loading") : t("current.empty")))
  } else {
    const limit = base.limit
    const view = base.tokenView
    const currentCategories = base.currentCategories
    const currentTokens = (value: number) => Math.round(value * base.currentScale)
    const barSegments = currentCategories.map((category) => ({
      value: Math.max(0, view?.byCategory[category] ?? 0),
      color: CATEGORY_COLOR[category],
      title: `${t(`category.${category}`)} ≈${fmt(currentTokens(view?.byCategory[category] ?? 0))}`,
    }))
    if (limit !== undefined && limit > base.currentUsed) {
      barSegments.push({
        value: Math.max(0, limit - base.currentUsed),
        color: "#d6d6dc",
        title: `${t("current.free")} ${fmt(base.currentFree)}`,
      })
    }
    const barNode = (() => {
      if (limit === undefined || base.trigger?.auto !== true || base.triggerPct === undefined) {
        return progressBar(ctx, barSegments, 10)
      }
      const pct = Math.max(0, Math.min(100, base.triggerPct))
      return ui.box({ w: "full", h: 14 }, [
        ui.box({ pin: { left: 0, right: 0, top: 2, bottom: 2 } }, [progressBar(ctx, barSegments, 10)]),
        ui.row(
          { pin: { left: 0, right: 0, top: 0, bottom: 0 }, align: "center" },
          [
            ui.spacer({ grow: Math.max(0.001, pct) }),
            ui.box({
              w: 2,
              h: 14,
              radius: 1,
              fill: color(ui, "#d64545"),
              help: t("current.triggerTip", {
                value: fmt(base.trigger.at),
                pct: `${Math.round(base.triggerPct)}%`,
              }),
            }),
            ui.spacer({ grow: Math.max(0.001, 100 - pct) }),
          ],
        ),
      ])
    })()
    currentChildren.push(
      ui.row({ w: "full", align: "center", gap: 6, wrap: true }, [
        ui.text(fmt(base.currentUsed), { size: 18, weight: "semibold", color: "text-strong", tabular: true }),
        ui.text(
          limit !== undefined
            ? `/ ${fmt(limit)} tokens · ${percent(base.currentUsed, limit)} ${t("current.used")}`
            : ` ${t("current.tokens")}`,
          { size: 10, color: "text-faint" },
        ),
      ]),
    )
    if (view === undefined) {
      currentChildren.push(muted(ctx, t("current.noSplit")))
    } else {
      currentChildren.push(barNode)
      const legend: any[] = currentCategories.map((category) =>
        ui.row({ w: "full", align: "center", gap: 6 }, [
          dot(ui, CATEGORY_COLOR[category], 8),
          ui.text(t(`category.${category}`), { size: 10, color: "text-weak", grow: 1, truncate: true }),
          ui.text(
            `≈${fmt(currentTokens(view.byCategory[category]))} (${percent(currentTokens(view.byCategory[category]), Math.max(1, base.currentUsed))})`,
            { size: 10, color: "text-faint", tabular: true, noWrap: true },
          ),
        ]),
      )
      if ((limit ?? 0) > 0) {
        legend.push(
          ui.row({ w: "full", align: "center", gap: 6 }, [
            dot(ui, "#d6d6dc", 8),
            ui.text(t("current.free"), { size: 10, color: "text-weak", grow: 1 }),
            ui.text(fmt(base.currentFree), { size: 10, color: "text-faint", tabular: true }),
          ]),
        )
      }
      if (base.trigger?.auto && (limit ?? 0) > 0) {
        legend.push(
          ui.row({ w: "full", align: "center", gap: 6 }, [
            dot(ui, "#d64545", 8),
            ui.text(t("current.trigger"), { size: 10, color: "text-weak", grow: 1 }),
            ui.text(fmt(base.trigger.at), { size: 10, color: "text-faint", tabular: true }),
          ]),
        )
      }
      currentChildren.push(ui.col({ w: "full", gap: 2 }, legend))
      if (view.headerPending) currentChildren.push(muted(ctx, t("header.loading")))
      if (view.headerMissing) currentChildren.push(muted(ctx, t("composition.noHeader"), "status-warning"))
    }
    currentChildren.push(
      statGrid(ctx, [
        stat(ctx, {
          label: t("current.used"),
          value: fmt(base.currentUsed),
          hint: limit !== undefined ? percent(base.currentUsed, limit) : undefined,
        }),
        stat(ctx, {
          label: t("current.free"),
          value: limit !== undefined ? fmt(base.currentFree) : "—",
          hint: limit !== undefined ? percent(base.currentFree, limit) : undefined,
        }),
        stat(ctx, {
          label: t("current.output"),
          value: base.outputLimit !== undefined ? fmt(base.outputLimit) : "—",
          hint: base.outputLimit !== undefined ? t("current.outputHint") : undefined,
        }),
        stat(ctx, {
          label: t("current.trigger"),
          value: base.trigger === undefined ? "—" : base.trigger.auto ? fmt(base.trigger.at) : t("current.off"),
          hint: base.trigger?.auto && limit !== undefined ? percent(base.trigger.at, limit) : undefined,
        }),
      ]),
    )
    if (base.trigger?.auto && base.currentUsed >= base.trigger.at) {
      currentChildren.push(muted(ctx, t("current.triggerReached"), "status-danger-strong"))
    }
    if (base.currentRunning) currentChildren.push(muted(ctx, t("current.running")))
    currentChildren.push(muted(ctx, t("current.note")))
  }
  out.push(
    section(ctx, {
      key: "oc-current",
      title: t("current.title"),
      hint: base.modelName ?? base.info?.model?.id,
      children: currentChildren,
    }),
  )

  // Subagents.
  const childNodes: any[] = []
  const visibleChildren = base.children.slice(0, store.childrenLimit)
  const childList = ui.col(
    {
      key: "oc-children-list",
      w: "full",
      maxH: 240,
      scrollY: true,
      gap: 2,
      minH: 0,
      onScroll: (event: any) =>
        growOnScroll(event, store.childrenLimit, base.children.length, (next) => {
          store.childrenLimit = next
          store.fire()
        }),
    },
    visibleChildren.map((child) => {
      const tone = store.statuses.get(child.id) === "running" ? "#22a06b" : "#7f8c8d"
      const hue = base.fleetHues.get(child.id) ?? fleetHue(undefined)
      return ui.box(
        {
          key: `child-${child.id}`,
          w: "full",
          role: "button",
          focusable: true,
          hover: "surface-hover",
          press: "surface-press",
          radius: 5,
          px: 4,
          py: 4,
          onPress: () => {
            store.fleetPinned = child.id
            store.fleetFocus = child.id
            store.setView("fleet")
          },
          help: t("children.jump"),
        },
        [
          ui.row({ w: "full", align: "center", gap: 8, minW: 0 }, [
            fleetAvatar(ctx, child.title, hue, 18),
            ui.col({ grow: 1, minW: 0, gap: 0 }, [
              ui.row({ align: "center", gap: 4, minW: 0 }, [
                dot(ui, tone, 6),
                ui.text(child.title, { size: 11, color: "text-strong", truncate: true, grow: 1 }),
              ]),
              ui.text(`${child.agent ?? "agent"} · $${child.cost.toFixed(3)}`, {
                size: 10,
                color: "text-faint",
                truncate: true,
              }),
            ]),
            ui.text(`${fmt(child.prompt)} in / ${fmt(child.output)} out`, {
              size: 10,
              color: "text-faint",
              tabular: true,
              noWrap: true,
            }),
          ]),
        ],
      )
    }),
  )
  childNodes.push(base.children.length === 0 ? muted(ctx, t("children.empty")) : childList)
  out.push(
    section(ctx, {
      key: "oc-children",
      title: t("children.title"),
      hint: base.children.length > 0 ? t("children.hint") : undefined,
      children: childNodes,
    }),
  )

  return out
}

