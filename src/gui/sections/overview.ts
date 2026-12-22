import { EVENT_KINDS, fmt, percent, percent2, span, type ChildRow, type ToolRow } from "../../shared/report.ts"
import { CATEGORY_ORDER, type Category } from "../../shared/estimate.ts"
import { familyHue } from "../../shared/fleet.ts"
import { CATEGORY_COLOR } from "../colors.ts"
import { currentContextOf, sessionBaseOf, type SessionBase } from "../derive.ts"
import { fleetSessionRunning } from "../fleetDerive.ts"
import { fleetHue, fleetInitials } from "../fleetModel.ts"
import { TIMING_COLOR } from "../panelSupport.ts"
import { Bad, Chip, ChipRow, Dot, Faint, Muted, ScrollList, Section, StackedBar, Stat, Warn, hex, kids, type RenderCtx } from "../render.ts"
import { ui } from "../host.ts"

function overviewLoadingOf(r: RenderCtx): boolean {
  if (r.ds.overview !== undefined) return false
  if (r.ds.overviewPending === true) return true
  if (r.ds.cache.historyPartial === true) return true
  return r.ds.analysisPending === true
}

function summaryBlock(r: RenderCtx, label: string, value: string, hints: string[] = []): any {
  return ui.col(
    { gap: 1, minW: 0, shrink: false },
    kids(
      Faint(r, label, { noWrap: true }),
      ui.text(value, { size: 17, weight: "semibold", color: r.palette.textBase, tabular: true, noWrap: true }),
      ...hints.map((hint) => Faint(r, hint, { noWrap: true, size: 11 })),
    ),
  )
}

function legendItem(r: RenderCtx, color: string, label: string, value?: string): any {
  return ui.row(
    { gap: 6, align: "center", minW: 0 },
    kids(
      Dot(r, color),
      ui.text(label, { size: 12, color: r.palette.textBase, truncate: true, grow: 1, minW: 0 }),
      value !== undefined ? ui.text(value, { size: 11, color: r.palette.textBase, opacity: 0.5, noWrap: true, tabular: true, shrink: false }) : null,
    ),
  )
}

function legendGrid(r: RenderCtx, items: any[]): any {
  void r
  return ui.box({ w: "full", cols: 2, gap: 6 }, items)
}

function statsGrid(r: RenderCtx, cols: number, items: any[]): any {
  void r
  return ui.box({ w: "full", cols, gap: 8 }, items)
}

function categoryBar(r: RenderCtx, base: SessionBase, categories: Category[], values: (category: Category) => number, total: number, onPick?: (category: Category) => void): any {
  void base
  void total
  return StackedBar(r, {
    height: 14,
    segments: categories.map((category) => {
      const value = values(category)
      return {
        key: category,
        value,
        color: CATEGORY_COLOR[category],
        help: `${r.env.T(`category.${category}`)} · ${fmt(value)}`,
        onPress: onPick !== undefined ? () => onPick(category) : undefined,
      }
    }),
  })
}

function TimingCategoryRow(r: RenderCtx, row: { key: string; label: string; ms: number; color: string; count?: string }, wall: number): any {
  const hint = [percent(row.ms, wall), row.count].filter((part) => part !== undefined).join(" · ")
  return Stat(r, { label: row.label, value: span(row.ms), hint, color: row.color })
}

function TimingSection(r: RenderCtx, base: SessionBase): any {
  const t = r.env.T
  if (overviewLoadingOf(r)) {
    return Section(r, { title: t("timing.title"), key: "timing" }, Muted(r, t("loading")))
  }
  const timing = base.timing
  const rows: Array<{ key: string; label: string; ms: number; color: string; count?: string }> = [
    { key: "ttft", label: t("timing.ttft"), ms: timing.ttft ?? 0, color: TIMING_COLOR.ttft, count: t("timing.callTimes", { n: fmt(timing.ttftSteps) }) },
  ]
  if (timing.split) {
    rows.push(
      { key: "reasoning", label: t("timing.reasoning"), ms: timing.reasoning, color: TIMING_COLOR.reasoning, count: timing.reasoningBlocks > 0 ? t("timing.blockTimes", { n: fmt(timing.reasoningBlocks) }) : undefined },
      { key: "text", label: t("timing.text"), ms: timing.text, color: TIMING_COLOR.text, count: timing.textBlocks > 0 ? t("timing.blockTimes", { n: fmt(timing.textBlocks) }) : undefined },
      { key: "toolArgs", label: t("timing.toolArgs"), ms: timing.toolArgs, color: TIMING_COLOR.toolArg, count: timing.toolArgBlocks > 0 ? t("timing.blockTimes", { n: fmt(timing.toolArgBlocks) }) : undefined },
    )
  } else {
    rows.push({ key: "gen", label: t("timing.gen"), ms: timing.gen, color: TIMING_COLOR.reasoning })
  }
  rows.push(
    { key: "tools", label: t("timing.tools"), ms: timing.tool, color: TIMING_COLOR.tools, count: t("timing.toolTimes", { n: fmt(timing.toolCalls) }) },
    { key: "question", label: t("timing.question"), ms: timing.question, color: TIMING_COLOR.question },
    { key: "other", label: t("timing.other"), ms: timing.other, color: TIMING_COLOR.other },
  )
  const distribution = StackedBar(r, {
    height: 10,
    segments: rows.filter((row) => row.ms > 0).map((row) => ({ key: row.key, value: row.ms, color: row.color, help: `${row.label} ${span(row.ms)}` })),
  })

  const heroBlock = (label: string, value: string, hints: string[] = []): any =>
    ui.col(
      { grow: 1, minW: 88, gap: 2, pad: 6, px: 8, radius: 7, fill: hex(r, r.palette.fill5) },
      kids(
        Faint(r, label),
        ui.text(value, { size: 17, weight: "semibold", color: r.palette.textBase, tabular: true, noWrap: true }),
        ...hints.map((hint) => Faint(r, hint, { size: 11 })),
      ),
    )

  const hero = ui.row(
    { w: "full", gap: 6, wrap: true },
    kids(
      heroBlock(t("timing.activeTitle"), span(timing.active), [
        ...(timing.question > 0 ? [t("timing.questionExcluded", { value: span(timing.question) })] : []),
        ...(timing.delegation > 0 ? [t("timing.delegationExcluded", { value: span(timing.delegation) })] : []),
      ]),
      heroBlock(t("timing.rateTitle"), `${fmt(timing.rate)} tok/s`, [t("timing.outputLine", { output: fmt(timing.decoded) })]),
      heroBlock(t("timing.ttftTitle"), timing.ttftAvg === undefined ? "—" : span(timing.ttftAvg), [
        t("timing.ttftCoverage", { known: String(timing.ttftSteps), total: String(timing.steps) }),
      ]),
    ),
  )

  const topTools = base.topTools.map((tool: ToolRow) =>
    ui.row(
      { key: tool.name, w: "full", gap: 8, align: "end", minW: 0 },
      kids(
        ui.text(tool.name, { size: 12, color: r.palette.textBase, truncate: true, grow: 1, minW: 0 }),
        ui.row(
          { gap: 2, align: "end", shrink: false },
          kids(
            ui.text(`${tool.calls}× · ${span(tool.total)} · p50 ${span(tool.p50)}`, {
              size: 11,
              color: r.palette.textBase,
              opacity: 0.45,
              tabular: true,
              noWrap: true,
            }),
            tool.failed > 0 ? Bad(r, ` · ${String(tool.failed)} failed`, { size: 11, noWrap: true }) : null,
          ),
        ),
      ),
    ),
  )

  return Section(
    r,
    { title: t("timing.title"), key: "timing" },
    hero,
    Muted(r, t("timing.distribution")),
    distribution,
    statsGrid(r, 3, rows.map((row) => TimingCategoryRow(r, row, timing.wall))),
    Muted(r, t("timing.ttftNote")),
    Muted(r, t("timing.note", { span: base.sessionSpan > 0 ? span(base.sessionSpan) : "—" })),
    Muted(r, t("timing.toolsTitle")),
    topTools.length > 0 ? ui.col({ w: "full", gap: 2 }, topTools) : Muted(r, t("timing.toolsEmpty")),
  )
}

function StatsSection(r: RenderCtx, base: SessionBase): any {
  const t = r.env.T
  if (overviewLoadingOf(r)) {
    return Section(r, { title: t("stats.title"), hint: t("stats.hint"), key: "stats" }, Muted(r, t("loading")))
  }
  const info = base.info
  const tokens = {
    input: info?.tokens?.input ?? 0,
    output: info?.tokens?.output ?? 0,
    read: info?.tokens?.cache?.read ?? 0,
    write: info?.tokens?.cache?.write ?? 0,
  }
  const cost = base.costStats
  const childCost = base.childrenCost
  const totalCost = cost.total + (childCost?.total ?? 0)
  const estimatedCalls = cost.estimated + (childCost?.estimated ?? 0)
  const reportedCalls = cost.fallback + (childCost?.reported ?? 0)
  const costNote =
    estimatedCalls === 0 ? t("stats.costProvider") : reportedCalls === 0 ? t("stats.costNote") : t("stats.costMixed")
  const modelReplies = base.modelReplies
  const inputTotal = tokens.input + tokens.read + tokens.write

  return Section(
    r,
    { title: t("stats.title"), hint: t("stats.hint"), key: "stats" },
    ui.row(
      { w: "full", gap: 18, wrap: true, align: "start" },
      kids(
        summaryBlock(r, t("stats.ioTitle"), `${fmt(inputTotal)} / ${fmt(tokens.output)}`),
        summaryBlock(r, t("stats.cacheHit"), percent2(tokens.read, inputTotal), [t("stats.cache", { read: fmt(tokens.read), write: fmt(tokens.write) })]),
        summaryBlock(r, t("stats.cost"), `$${totalCost.toFixed(4)}`, [
          ...(childCost !== undefined ? [t("stats.costBreakdown", { own: `$${cost.total.toFixed(4)}`, children: `$${childCost.total.toFixed(4)}` })] : []),
          t("stats.costStep", { value: `$${cost.average.toFixed(4)}` }),
          costNote,
        ]),
      ),
    ),
    statsGrid(r, 4, [
      Stat(r, { label: t("stats.turns"), value: String(base.turnCount) }),
      Stat(r, { label: t("stats.steps"), value: String(base.stepCount) }),
      Stat(r, { label: t("stats.modelReplies"), value: String(modelReplies), hint: t("stats.modelRepliesHint") }),
      Stat(r, { label: t("stats.skills"), value: String(base.eventCounts.skill ?? 0) }),
    ]),
    statsGrid(r, 4, [
      Stat(r, { label: t("stats.toolCalls"), value: String(base.toolCallCount) }),
      Stat(r, { label: t("stats.commands"), value: String(base.commandCount) }),
      Stat(r, { label: t("stats.filesLabel"), value: `${base.fileCounts.read} / ${base.fileCounts.write} / ${base.fileCounts.search}`, hint: t("stats.filesHint") }),
      Stat(r, { label: t("stats.eventsLabel"), value: String(base.eventTotal) }),
    ]),
    ChipRow(
      r,
      kids(
        base.tools.slice(0, 8).map((tool: ToolRow) => Chip(r, { key: tool.name, name: tool.name, value: String(tool.calls) })),
        base.tools.length > 8 ? Chip(r, { key: "more-tools", value: `+${base.tools.length - 8}` }) : null,
      ),
    ),
    ChipRow(
      r,
      EVENT_KINDS.map((kind) => Chip(r, { key: kind, name: t(`event.kind.${kind}`), value: String(base.eventCounts[kind] ?? 0) })),
    ),
  )
}

function TokenSection(r: RenderCtx, base: SessionBase): any {
  const t = r.env.T
  if (overviewLoadingOf(r)) {
    return Section(r, { title: t("tokens.title"), key: "tokens" }, Muted(r, t("loading")))
  }
  const stats = base.tokenStats
  const hint = stats?.cacheHit === undefined ? undefined : t("stats.cacheHitValue", { value: stats.cacheHit.toFixed(2) })
  const categories = stats === undefined ? [] : CATEGORY_ORDER.filter((category) => (stats.byCategory[category] ?? 0) > 0)
  const body = stats === undefined
    ? [Muted(r, t("tokens.empty"))]
    : [
        ui.row(
          { w: "full", gap: 6, align: "end", wrap: true },
          kids(
            ui.text(fmt(stats.total), { size: 18, weight: "semibold", color: r.palette.textBase, tabular: true }),
            Faint(r, `${t("tokens.total")} · ${t("tokens.inputOutput", { input: fmt(stats.input), output: fmt(stats.output) })}`),
          ),
        ),
        categoryBar(r, base, categories, (category) => stats.byCategory[category], stats.total),
        legendGrid(
          r,
          categories.map((category) =>
            legendItem(r, CATEGORY_COLOR[category], t(`category.${category}`), `≈${fmt(stats.byCategory[category])} (${percent(stats.byCategory[category], stats.total)})`),
          ),
        ),
        Muted(r, t("tokens.note")),
        base.tokenView?.headerMissing === true ? Muted(r, t("tokens.headerMissing")) : null,
      ]
  return Section(r, { title: t("tokens.title"), hint, key: "tokens" }, ...body)
}

function CurrentSection(r: RenderCtx, base: SessionBase): any {
  const t = r.env.T
  if (overviewLoadingOf(r)) {
    return Section(r, { title: t("current.title"), key: "current" }, Muted(r, t("loading")))
  }
  const cur = currentContextOf(r.env, r.ds, base)
  const contentWidth = Math.max(200, r.width - 54)
  const header = ui.row(
    { w: "full", gap: 6, align: "end", wrap: true },
    kids(
      ui.text(fmt(cur.used), { size: 18, weight: "semibold", color: r.palette.textBase, tabular: true }),
      Faint(
        r,
        cur.limit
          ? ` / ${fmt(cur.limit)} tokens · ${percent(cur.used, cur.limit)} ${t("current.used")}`
          : ` ${t("current.tokens")}`,
      ),
    ),
  )
  if (cur.used <= 0) {
    return Section(
      r,
      { title: t("current.title"), hint: cur.modelName, key: "current" },
      Muted(r, r.ds.loadingHistory ? t("loading") : t("current.empty")),
    )
  }
  const view = base.tokenView
  const children: any[] = [header]
  if (view === undefined) {
    children.push(Muted(r, t("current.noSplit")))
  } else {
    const freePct = cur.limit ? (cur.free / Math.max(1, cur.limit)) * 100 : 0
    const freeNode = cur.limit && cur.limit > cur.used
      ? ui.box({ key: "free", w: `${Math.max(0, freePct)}%` as any, h: 14, minW: 2, fill: hex(r, r.palette.freeTrack), help: `${t("current.free")} ${fmt(cur.free)}` }, [])
      : null
    const barRow = ui.row(
      { w: "full", h: 14, radius: 4, clip: 4, gap: 0, fill: hex(r, r.palette.fill8), align: "stretch" },
      kids(
        cur.categories.map((category) => {
          const w = cur.width(view.byCategory[category])
          return ui.box(
            {
              key: category,
              w: `${Math.max(0, w)}%` as any,
              h: 14,
              minW: 2,
              fill: hex(r, CATEGORY_COLOR[category]),
              help: `${t(`category.${category}`)} · ${fmt(cur.tokens(view.byCategory[category]))}`,
            },
            [],
          )
        }),
        freeNode,
      ),
    )
    const triggerNode = cur.trigger?.auto === true && cur.triggerPct !== undefined && cur.limit !== undefined
      ? ui.box(
          { key: "trigger-line", pin: { left: Math.max(0, Math.min(contentWidth - 2, (cur.triggerPct / 100) * contentWidth - 1)), top: 15 }, w: 2, h: 14, radius: 1, fill: hex(r, r.palette.bad), help: t("current.triggerTip", { value: fmt(cur.trigger.at), pct: `${Math.round(cur.triggerPct)}%` }) },
          [],
        )
      : null
    const triggerTag = cur.trigger?.auto === true && cur.triggerPct !== undefined
      ? ui.text(`${Math.round(cur.triggerPct)}%`, {
          key: "trigger-tag",
          pin: { left: Math.max(0, Math.min(contentWidth - 34, (cur.triggerPct / 100) * contentWidth - 17)), top: 0 },
          size: 10,
          weight: "semibold",
          color: hex(r, r.palette.bad),
          tabular: true,
          noWrap: true,
        })
      : null
    const barWrap = ui.box({ w: "full", h: 30 }, [ui.box({ key: "bar-holder", pin: { left: 0, right: 0, top: 15 }, h: 14 }, [barRow]), triggerNode, triggerTag])
    children.push(barWrap)
    children.push(
      legendGrid(
        r,
        kids(
          cur.categories.map((category) =>
            legendItem(r, CATEGORY_COLOR[category], t(`category.${category}`), `≈${fmt(cur.tokens(view.byCategory[category]))} (${percent(cur.tokens(view.byCategory[category]), Math.max(1, cur.used))})`),
          ),
          cur.limit
            ? legendItem(r, r.palette.alpha(0.24), t("current.free"), fmt(cur.free))
            : null,
          cur.trigger?.auto === true && cur.limit
            ? legendItem(r, r.palette.bad, t("current.trigger"), fmt(cur.trigger.at))
            : null,
        ),
      ),
    )
    if (view.headerPending) children.push(Muted(r, t("header.loading")))
    if (view.headerMissing) children.push(Warn(r, t("composition.noHeader"), { size: 12 }))
  }
  children.push(
    statsGrid(r, 3, [
      Stat(r, { label: t("current.used"), value: fmt(cur.used), hint: cur.limit ? percent(cur.used, cur.limit) : undefined }),
      Stat(r, { label: t("current.free"), value: cur.limit ? fmt(cur.free) : "—", hint: cur.limit ? percent(cur.free, cur.limit) : undefined }),
      Stat(r, { label: t("current.output"), value: cur.outputLimit ? fmt(cur.outputLimit) : "—", hint: cur.outputLimit ? t("current.outputHint") : undefined }),
      Stat(r, {
        label: t("current.trigger"),
        value: cur.trigger ? (cur.trigger.auto ? fmt(cur.trigger.at) : t("current.off")) : "—",
        hint: cur.trigger?.auto && cur.limit ? percent(cur.trigger.at, cur.limit) : undefined,
      }),
    ]),
  )
  if (cur.trigger?.auto === true && cur.used >= cur.trigger.at) children.push(Bad(r, t("current.triggerReached"), { size: 12 }))
  if (cur.running) children.push(Muted(r, t("current.running")))
  children.push(Muted(r, t("current.note")))
  return Section(r, { title: t("current.title"), hint: cur.modelName, key: "current" }, ...children)
}

function avatarNode(r: RenderCtx, title: string, hue: string): any {
  return ui.box(
    { w: 16, h: 16, radius: 8, fill: hex(r, hue), align: "center", justify: "center", shrink: false },
    [ui.text(fleetInitials(title), { size: 8, weight: "bold", color: hex(r, "#ffffff"), noWrap: true })],
  )
}

function ChildrenSection(r: RenderCtx, base: SessionBase): any {
  const t = r.env.T
  const children = base.children
  const hint = children.length > 0 ? t("children.hint") : undefined
  if (children.length === 0) {
    return Section(r, { title: t("children.title"), hint, key: "children" }, Muted(r, t("children.empty")))
  }
  const fleetNodes = new Map((r.env.state.fleetModel?.forest.nodes ?? []).map((node) => [node.id, node]))
  const renderChild = (index: number): any => {
    const child: ChildRow | undefined = children[index]
    if (child === undefined) return loadingChildRow(r, index)
    const node = fleetNodes.get(child.id)
    const hue = node !== undefined ? fleetHue(node) : familyHue(index)
    const host = r.env.services.Sessions.Get(child.id)
    const running = fleetSessionRunning(r.env, child.id, r.env.state.datasets.get(child.id)?.info ?? host)
    const tone = running ? "#22a06b" : "#7f8c8d"
    const jump = () => {
      r.ui.fleetPinned = child.id
      r.ui.fleetFocus = child.id
      r.env.setView(r.sessionId, "fleet")
    }
    return ui.row(
      {
        key: child.id,
        w: "full",
        gap: 8,
        align: "center",
        pad: 3,
        px: 4,
        radius: 4,
        role: "button",
        label: child.title,
        focusable: true,
        cursor: "pointer",
        hover: hex(r, r.palette.fill7),
        help: t("children.jump"),
        onPress: r.view.Handler(jump),
        hoverTransition: r.reducedMotion ? "instant" : 0.12,
      },
      kids(
        avatarNode(r, child.title, hue),
        ui.col(
          { grow: 1, minW: 0, gap: 1 },
          kids(
            ui.row(
              { gap: 5, align: "center", minW: 0 },
              kids(
                Dot(r, tone, 6),
                ui.text(child.title, { size: 11, weight: "semibold", color: r.palette.textBase, truncate: true, grow: 1, minW: 0 }),
              ),
            ),
            ui.text(`${child.agent ?? "agent"} · $${child.cost.toFixed(3)}`, {
              size: 10,
              color: r.palette.textBase,
              opacity: 0.5,
              truncate: true,
            }),
          ),
        ),
        ui.text(`${fmt(child.prompt)} in / ${fmt(child.output)} out`, {
          size: 10,
          color: r.palette.textBase,
          opacity: 0.45,
          tabular: true,
          noWrap: true,
          shrink: false,
        }),
      ),
    )
  }
  const list = ScrollList(r, {
    key: "children-list",
    stateKey: "children-list",
    maxH: 420,
    height: Math.min(420, Math.max(32, children.length * 32 + Math.max(0, children.length - 1) * 2)),
    gap: 2,
    count: children.length,
    rowHeight: 32,
    overflow: false,
    version: `${base.key}|${children.length}|${r.palette.key}|${r.env.services.I18n?.Locale?.().id ?? ""}|${r.reducedMotion ? 1 : 0}`,
    rowKey: (index) => children[index]?.id ?? `child:${index}`,
    renderRow: renderChild,
  })
  return Section(r, { title: t("children.title"), hint, key: "children" }, ui.col({ w: "full" }, [list]))
}

function loadingChildRow(r: RenderCtx, index: number): any {
  return ui.row({ key: `child-loading:${index}`, w: "full", h: 32, px: 4, align: "center", opacity: 0.55 }, [
    Faint(r, r.env.T("loading"), { size: 11, noWrap: true }),
  ])
}

export function renderOverview(r: RenderCtx): any {
  const base = sessionBaseOf(r.env, r.ds, "overview")
  return ui.col({ w: "full", gap: 12 }, kids(StatsSection(r, base), TokenSection(r, base), TimingSection(r, base), CurrentSection(r, base), ChildrenSection(r, base)))
}
