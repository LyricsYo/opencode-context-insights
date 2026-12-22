import { CATEGORY_ORDER, clip } from "../shared/estimate.ts"
import { clock, fmt, percent, span } from "../shared/report.ts"
import { CATEGORY_COLOR } from "./colors.ts"
import {
  fleetCacheOf,
  fleetIdOf,
  type FleetDerived,
  type FleetInspectorUiState,
} from "./fleetDerive.ts"
import {
  ensureFleetMessagePages,
  fleetMessagePagesViewOf,
  fleetMessageRowOf,
  retryFleetDetail,
  type FleetMessagePagesView,
} from "./data.ts"
import type { FleetRow } from "../shared/fleet.ts"
import {
  fleetDelegationMark,
  fleetHue,
  fleetKindColor,
  fleetKindLabel,
  fleetStatusColor,
} from "./fleetModel.ts"
import { MESSAGE_PAGE } from "./paging.ts"
import {
  Dot,
  ErrorNotice,
  Faint,
  Muted,
  Pre,
  PressButton,
  ScrollList,
  handler,
  hex,
  kids,
  listScrollStampOf,
  listScrollStateOf,
  resetListScroll,
  type RenderCtx,
} from "./render.ts"
import { ui } from "./host.ts"
import {
  fleetAvatar,
  fleetBadge,
  fleetChip,
  fleetFieldLabel,
  fleetFieldRow,
  fleetPin,
  fleetUnpin,
} from "./fleetUi.ts"

export function renderFleetInspector(r: RenderCtx, d: FleetDerived, baseVersion: string): any {
  const node = d.inspected
  if (node === undefined) return null
  const cache = fleetCacheOf(r.env, r.sessionId)
  const insp = cache.inspector
  if (insp.nodeId !== node.id) {
    insp.nodeId = node.id
    insp.promptExpanded = false
    insp.openRows = new Set<string>()
    insp.messageLimit = MESSAGE_PAGE
    insp.delegationLimit = MESSAGE_PAGE
  }
  const limit = d.limitOf(node)
  const openKey = [...insp.openRows].sort().join(",")
  const pageStamp = fleetMessagePagesViewOf(r.env.state, d.inspectedDetailKey)?.stamp ?? 0
  const version = [
    baseVersion,
    "inspector",
    node.id,
    fleetIdOf(node),
    insp.promptExpanded ? 1 : 0,
    openKey,
    insp.messageLimit,
    insp.delegationLimit,
    fleetIdOf(d.inspectedDetail),
    d.inspectedDetailStatus,
    d.inspectedDetailKey ?? "",
    pageStamp,
    listScrollStampOf(r.ds, `fleet-messages:${node.id}`),
    listScrollStampOf(r.ds, `fleet-delegations:${node.id}`),
    fleetIdOf(d.heads),
    fleetIdOf(d.delegations),
    fleetIdOf(d.incoming),
    fleetIdOf(d.activeOf),
    limit ?? "",
  ].join("|")
  return r.view.Memo("fleet:inspector", version, () => buildInspector(r, d, insp, limit, baseVersion, openKey))
}

function buildInspector(
  r: RenderCtx,
  d: FleetDerived,
  insp: FleetInspectorUiState,
  limit: number | undefined,
  baseVersion: string,
  openKey: string,
): any {
  const t = r.env.T
  const node = d.inspected
  if (node === undefined) return null
  const detail = d.inspectedDetail
  const activeMs = d.activeOf.get(node.id)
  const pinned = r.ui.fleetPinned === node.id
  const incoming = d.incoming.get(node.id)
  const delegations = d.delegations.get(node.id) ?? []
  const head = d.heads.get(node.id)
  const composition = detail?.composition ?? head?.composition
  const rows = detail?.rows ?? []
  const total = composition?.total ?? 0
  const cost = detail?.cost ?? head?.cost ?? node.cost
  const steps = detail?.steps ?? head?.steps
  const pctValue =
    composition !== undefined && limit !== undefined && limit > 0 && total > 0
      ? Math.round((total / limit) * 100)
      : undefined

  const children: any[] = [
    ui.divider({ key: "inspector-divider", w: "full", color: hex(r, r.palette.alpha(0.12)) }),
  ]

  const actions: any[] = []
  if (pinned) {
    actions.push(
      PressButton(r, {
        key: "unpin",
        text: t("fleet.unpin"),
        onPress: handler(r, () => fleetUnpin(r)),
        px: 7,
        py: 2,
      }),
    )
  }
  if (!node.isCurrent) {
    actions.push(
      PressButton(r, {
        key: "open",
        text: t("fleet.open"),
        onPress: handler(r, () => r.env.openFleetChild(node.id)),
        px: 7,
        py: 2,
      }),
    )
  }
  children.push(
    ui.row(
      { key: "head", w: "full", gap: 6, align: "center", wrap: true, minW: 0 },
      kids(
        fleetAvatar(r, node.title, fleetHue(node)),
        Dot(r, fleetStatusColor(node), 8),
        ui.text(node.title, {
          size: 12,
          weight: "semibold",
          color: r.palette.textBase,
          grow: 1,
          minW: 0,
          truncate: true,
          noWrap: true,
        }),
        node.isCurrent ? fleetBadge(r, t("fleet.self")) : null,
        node.running ? fleetBadge(r, t("fleet.running")) : null,
        !node.running && node.outcome !== undefined
          ? fleetBadge(r, t(`fleet.outcome.${node.outcome}`))
          : null,
        actions.length > 0 ? ui.spacer() : null,
        ...actions,
      ),
    ),
  )

  const chips: any[] = [
    fleetChip(r, {
      key: "tokens",
      name: t("fleet.tokens"),
      value: `↑${fmt(node.prompt)} ↓${fmt(node.output)}`,
    }),
  ]
  if (node.reasoning > 0) {
    chips.push(
      fleetChip(r, {
        key: "reasoning",
        text: t("fleet.reasoning", { value: fmt(node.reasoning) }),
      }),
    )
  }
  if (node.cacheRead > 0 || node.cacheWrite > 0) {
    chips.push(
      fleetChip(r, {
        key: "cache",
        text: t("fleet.cache", { read: fmt(node.cacheRead), write: fmt(node.cacheWrite) }),
      }),
    )
  }
  chips.push(fleetChip(r, { key: "cost", name: t("fleet.cost"), value: `$${cost.toFixed(4)}` }))
  if (activeMs) chips.push(fleetChip(r, { key: "active", text: span(activeMs) }))
  if (steps) {
    chips.push(fleetChip(r, { key: "steps", text: t("fleet.steps", { n: String(steps) }) }))
  }
  if (pctValue !== undefined) chips.push(fleetChip(r, { key: "pct", text: `${pctValue}%` }))
  children.push(ui.row({ key: "chips", w: "full", gap: 6, align: "center", wrap: true }, chips))

  if (detail === undefined) {
    if (d.inspectedDetailStatus === "failed") {
      children.push(
        ErrorNotice(r, {
          key: "fleet-detail-error",
          text: t("loadFailed"),
          onRetry: () => retryFleetDetail(r.env, d.inspectedDetailKey),
        }),
      )
    } else {
      children.push(Muted(r, t("loading"), { size: 11 }))
    }
  }

  if (incoming !== undefined) {
    const parent = incoming.parent
    const delegation = incoming.delegation
    children.push(
      ui.col(
        { key: "incoming", w: "full", gap: 3, py: 6, px: 8, radius: 6, fill: hex(r, r.palette.alpha(0.05)) },
        kids(
          fleetFieldLabel(r, t("fleet.delegatedBy")),
          ui.row(
            { key: "msg", w: "full", gap: 6, align: "center", minW: 0 },
            kids(
              fleetAvatar(r, parent.title, fleetHue(parent)),
              PressButton(r, {
                key: "parent",
                text: parent.title,
                onPress: handler(r, () => fleetPin(r, parent.id)),
                px: 4,
                py: 0,
                size: 12,
                weight: "semibold",
              }),
              Faint(r, clock(delegation.at), { size: 11, noWrap: true, shrink: false }),
            ),
          ),
          delegation.description !== "" ? Muted(r, delegation.description) : null,
        ),
      ),
    )
  }

  const duty = `${node.agent ?? "agent"}${
    node.provider !== undefined && node.model !== undefined
      ? ` · ${node.provider}/${node.model}`
      : node.model !== undefined
        ? ` · ${node.model}`
        : ""
  }`
  children.push(fleetFieldLabel(r, t("fleet.config")))
  children.push(Muted(r, duty))
  children.push(Faint(r, node.id, { mono: true, size: 10 }))

  if (composition !== undefined && composition.total > 0) {
    const categories = CATEGORY_ORDER.filter((category) => composition.byCategory[category] > 0)
    children.push(fleetFieldLabel(r, t("fleet.composition")))
    children.push(
      ui.box(
        { key: "composition", w: "full", cols: 2, gap: 6 },
        categories.map((category) =>
          ui.row(
            { key: category, gap: 6, align: "center", minW: 0 },
            kids(
              Dot(r, CATEGORY_COLOR[category], 8),
              ui.text(t(`category.${category}`), {
                size: 12,
                color: r.palette.textBase,
                truncate: true,
                grow: 1,
                minW: 0,
              }),
              ui.text(`≈${fmt(composition.byCategory[category])} · ${percent(composition.byCategory[category], composition.total)}`, {
                size: 11,
                color: r.palette.textBase,
                opacity: 0.5,
                tabular: true,
                noWrap: true,
                shrink: false,
              }),
            ),
          ),
        ),
      ),
    )
  }

  const prompt = detail?.prompt ?? head?.prompt
  if (prompt !== undefined) {
    const expanded = insp.promptExpanded
    children.push(
      fleetFieldRow(
        r,
        fleetFieldLabel(r, t("fleet.prompt")),
        Faint(r, clock(prompt.at), { size: 11, noWrap: true }),
        "prompt-label",
      ),
    )
    children.push(
      Pre(r, {
        key: "fleet-prompt-pre",
        text: prompt.text,
        maxH: expanded ? 320 : 96,
        mono: true,
        selectable: true,
      }),
    )
    if (prompt.text.length > 300) {
      children.push(
        PressButton(r, {
          key: "fleet-prompt-toggle",
          text: expanded ? t("fleet.collapse") : t("fleet.expand"),
          onPress: handler(r, () => {
            insp.promptExpanded = !insp.promptExpanded
            r.env.commitUi()
          }),
          px: 7,
          py: 2,
        }),
      )
    }
  }

  const paged = detail !== undefined && typeof detail.rowCount === "number" && d.inspectedDetailKey !== undefined
  const rowCount = paged ? (detail?.rowCount ?? 0) : rows.length
  if (rowCount > 0) {
    const listKey = `fleet-messages:${node.id}`
    let pageView: FleetMessagePagesView | undefined
    if (paged) {
      const resetSig = d.inspectedDetailKey ?? ""
      if (r.ds.cache.fleetMessageReset !== resetSig) {
        r.ds.cache.fleetMessageReset = resetSig
        resetListScroll(r.ds, listKey)
      }
      const visible = listScrollStateOf(r.ds, listKey).visible
      pageView = ensureFleetMessagePages(
        r.env,
        node.id,
        d.inspectedDetailKey as string,
        { first: visible.first, last: visible.last },
        d.inspectedServerId ?? r.serverId,
        d.inspectedDirectory ?? r.directory,
      )
    }
    const shownCount = paged ? Math.min(pageView?.loaded ?? 0, rowCount) : rowCount
    children.push(
      fleetFieldRow(
        r,
        fleetFieldLabel(r, t("fleet.messages")),
        Faint(
          r,
          t("fleet.messageCount", {
            shown: String(shownCount),
            total: String(rowCount),
          }),
          { size: 11, noWrap: true },
        ),
        "messages-label",
      ),
    )
    const rowAt = (index: number): FleetRow | undefined => {
      if (paged) return pageView === undefined ? undefined : fleetMessageRowOf(pageView, MESSAGE_PAGE, index)
      return rows[rows.length - 1 - index]
    }
    const anyOpen = insp.openRows.size > 0
    children.push(
      ScrollList(r, {
        key: listKey,
        stateKey: listKey,
        maxH: 240,
        height: anyOpen ? 240 : Math.min(240, Math.max(28, Math.min(rowCount, 8) * 28)),
        gap: 2,
        count: rowCount,
        rowHeight: 26,
        overflow: anyOpen,
        version: [
          baseVersion,
          node.id,
          d.inspectedDetailKey ?? "",
          pageView?.stamp ?? 0,
          pageView?.failed ? 1 : 0,
          openKey,
          r.palette.key,
          r.env.services?.I18n?.Locale?.()?.id ?? "",
          r.reducedMotion ? 1 : 0,
        ].join("|"),
        rowKey: (index) => rowAt(index)?.id ?? `fleet-msg:${index}`,
        renderRow: (index) => {
          const row = rowAt(index)
          if (row === undefined) {
            return ui.row(
              { key: `fleet-msg-loading:${index}`, w: "full", h: 24, px: 4, align: "center", opacity: 0.55 },
              [Faint(r, t("loading"), { size: 11, noWrap: true })],
            )
          }
          return fleetMessageRowNode(r, insp, row)
        },
      }),
    )
  }

  if (delegations.length > 0) {
    const listKey = `fleet-delegations:${node.id}`
    children.push(
      fleetFieldRow(
        r,
        fleetFieldLabel(r, t("fleet.delegations")),
        Faint(
          r,
          t("fleet.delegationCount", {
            shown: String(delegations.length),
            total: String(delegations.length),
          }),
          { size: 11, noWrap: true },
        ),
        "delegations-label",
      ),
    )
    children.push(
      ScrollList(r, {
        key: listKey,
        stateKey: listKey,
        maxH: 240,
        height: Math.min(240, Math.max(28, delegations.length * 24)),
        gap: 1,
        count: delegations.length,
        rowHeight: 24,
        overflow: false,
        version: [
          baseVersion,
          node.id,
          fleetIdOf(delegations),
          r.palette.key,
          r.env.services?.I18n?.Locale?.()?.id ?? "",
          r.reducedMotion ? 1 : 0,
        ].join("|"),
        rowKey: (index) => `delegation:${index}:${delegations[index]?.at ?? ""}`,
        renderRow: (index) => {
          const row = delegations[index]
          if (row === undefined) {
            return ui.row(
              { key: `delegation-loading:${index}`, w: "full", h: 22, px: 4, align: "center", opacity: 0.55 },
              [Faint(r, t("loading"), { size: 11, noWrap: true })],
            )
          }
          return fleetDelegationNode(r, row, index)
        },
      }),
    )
  }

  return ui.col({ key: "fleet-inspector", w: "full", gap: 8 }, children)
}

function fleetMessageRowNode(r: RenderCtx, insp: FleetInspectorUiState, row: FleetRow): any {
  const t = r.env.T
  const open = insp.openRows.has(row.id)
  const kindColor = fleetKindColor(row.kind)
  const head = ui.box(
    {
      key: "head",
      w: "full",
      role: "button",
      focusable: true,
      cursor: "pointer",
      label: clip(row.text, 140),
      help: open ? undefined : row.text,
      px: 4,
      py: 2,
      radius: 4,
      gap: 6,
      align: "center",
      minW: 0,
      fill: open ? hex(r, r.palette.alpha(0.05)) : undefined,
      hover: hex(r, r.palette.alpha(0.06)),
      onPress: handler(r, () => {
        if (insp.openRows.has(row.id)) insp.openRows.delete(row.id)
        else insp.openRows.add(row.id)
        r.env.commitUi()
      }),
      hoverTransition: r.reducedMotion ? "instant" : 0.12,
    },
    kids(
      ui.text(open ? "▾" : "▸", {
        size: 10,
        color: r.palette.textBase,
        opacity: 0.5,
        w: 10,
        shrink: false,
        noWrap: true,
      }),
      fleetBadge(r, fleetKindLabel(t, row.kind), {
        color: kindColor,
        fill: r.palette.colorAlpha(kindColor, 0.14),
      }),
      ui.text(clip(row.text, 140), {
        size: 11,
        color: r.palette.textBase,
        opacity: 0.8,
        truncate: true,
        grow: 1,
        minW: 0,
      }),
      Faint(r, clock(row.at), {
        size: 11,
        tabular: true,
        noWrap: true,
        shrink: false,
      }),
    ),
  )
  const rowChildren: any[] = [head]
  if (open) {
    rowChildren.push(
      ui.box(
        {
          key: "md",
          w: "full",
          maxH: 260,
          scrollY: true,
          pad: 6,
          radius: 5,
          fill: hex(r, r.palette.alpha(0.05)),
        },
        [ui.markdown({ key: "markdown", source: row.text, size: 11, selectable: true })],
      ),
    )
  }
  return ui.col({ key: row.id, w: "full", gap: 2, minW: 0 }, rowChildren)
}

function fleetDelegationNode(r: RenderCtx, row: FleetDerived["delegations"] extends ReadonlyMap<string, readonly (infer T)[]> ? T : never, index: number): any {
  const t = r.env.T
  const linkable = row.childID !== undefined
  const mark = fleetDelegationMark(row.status)
  const text = row.childTitle ?? row.description
  const help = row.result ?? row.prompt ?? row.description
  const props: any = {
    key: `delegation:${index}:${row.at}`,
    w: "full",
    role: linkable ? "button" : undefined,
    focusable: linkable,
    cursor: linkable ? "pointer" : undefined,
    label: text,
    help,
    px: 4,
    py: 2,
    radius: 4,
    gap: 6,
    align: "center",
    minW: 0,
    hover: linkable ? hex(r, r.palette.alpha(0.06)) : undefined,
    onPress: linkable ? handler(r, () => fleetPin(r, row.childID as string)) : undefined,
    hoverTransition: r.reducedMotion ? "instant" : 0.12,
  }
  return ui.box(
    props,
    kids(
      ui.box(
        {
          key: "glyph",
          w: 16,
          h: 16,
          radius: 4,
          align: "center",
          justify: "center",
          shrink: false,
          fill: hex(r, r.palette.colorAlpha(mark.color, 0.16)),
        },
        [ui.text(mark.glyph, { size: 10, color: hex(r, mark.color), noWrap: true })],
      ),
      fleetBadge(r, row.agent ?? t("fleet.subagent")),
      ui.text(text, {
        size: 11,
        color: r.palette.textBase,
        truncate: true,
        grow: 1,
        minW: 0,
        noWrap: true,
      }),
      !row.exact
        ? Faint(r, "≈", { size: 11, help: t("fleet.guessed"), shrink: false, noWrap: true })
        : null,
      Faint(r, clock(row.at), {
        size: 11,
        tabular: true,
        noWrap: true,
        shrink: false,
      }),
    ),
  )
}
