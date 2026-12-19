import { CATEGORY_ORDER, clip } from "../shared/estimate.ts"
import { clock, fmt, percent, span } from "../shared/report.ts"
import { CATEGORY_COLOR } from "./colors.ts"
import {
  fleetCacheOf,
  fleetIdOf,
  type FleetDerived,
  type FleetInspectorUiState,
} from "./fleetDerive.ts"
import { retryFleetDetail } from "./data.ts"
import {
  fleetDelegationMark,
  fleetHue,
  fleetKindColor,
  fleetKindLabel,
  fleetStatusColor,
} from "./fleetModel.ts"
import { MESSAGE_PAGE, nearScrollBottom, nextLimit } from "./paging.ts"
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
  const version = [
    baseVersion,
    "inspector",
    node.id,
    insp.promptExpanded ? 1 : 0,
    openKey,
    insp.messageLimit,
    insp.delegationLimit,
    fleetIdOf(d.inspectedDetail),
    d.inspectedDetailStatus,
    d.inspectedDetailKey ?? "",
    fleetIdOf(d.delegations),
    fleetIdOf(d.incoming),
    fleetIdOf(d.activeOf),
    limit ?? "",
  ].join("|")
  return r.view.Memo("fleet:inspector", version, () => buildInspector(r, d, insp, limit))
}

function buildInspector(
  r: RenderCtx,
  d: FleetDerived,
  insp: FleetInspectorUiState,
  limit: number | undefined,
): any {
  const t = r.env.T
  const node = d.inspected
  if (node === undefined) return null
  const detail = d.inspectedDetail
  const activeMs = d.activeOf.get(node.id)
  const pinned = r.ui.fleetPinned === node.id
  const incoming = d.incoming.get(node.id)
  const delegations = d.delegations.get(node.id) ?? []
  const composition = detail?.composition
  const rows = detail?.rows ?? []
  const total = composition?.total ?? 0
  const cost = detail?.cost ?? node.cost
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
  if (detail?.steps) {
    chips.push(fleetChip(r, { key: "steps", text: t("fleet.steps", { n: String(detail.steps) }) }))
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

  const prompt = detail?.prompt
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

  if (rows.length > 0) {
    children.push(
      fleetFieldRow(
        r,
        fleetFieldLabel(r, t("fleet.messages")),
        Faint(
          r,
          t("fleet.messageCount", {
            shown: String(Math.min(insp.messageLimit, rows.length)),
            total: String(rows.length),
          }),
          { size: 11, noWrap: true },
        ),
        "messages-label",
      ),
    )
    const shownRows = rows.slice().reverse().slice(0, insp.messageLimit)
    const messageNodes = shownRows.map((row) => {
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
    })
    children.push(
      ScrollList(
        r,
        {
          key: `fleet-messages:${node.id}`,
          maxH: 240,
          gap: 1,
          onScroll: (event: any) => {
            if (!nearScrollBottom(event)) return
            if (insp.messageLimit >= rows.length) return
            const next = nextLimit(insp.messageLimit, rows.length, MESSAGE_PAGE)
            if (next === insp.messageLimit) return
            insp.messageLimit = next
            r.env.commitUi()
          },
        },
        ...messageNodes,
      ),
    )
  }

  if (delegations.length > 0) {
    children.push(
      fleetFieldRow(
        r,
        fleetFieldLabel(r, t("fleet.delegations")),
        Faint(
          r,
          t("fleet.delegationCount", {
            shown: String(Math.min(insp.delegationLimit, delegations.length)),
            total: String(delegations.length),
          }),
          { size: 11, noWrap: true },
        ),
        "delegations-label",
      ),
    )
    const delegationNodes = delegations.slice(0, insp.delegationLimit).map((row, index) => {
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
    })
    children.push(
      ScrollList(
        r,
        {
          key: `fleet-delegations:${node.id}`,
          maxH: 240,
          gap: 1,
          onScroll: (event: any) => {
            if (!nearScrollBottom(event)) return
            if (insp.delegationLimit >= delegations.length) return
            const next = nextLimit(insp.delegationLimit, delegations.length, MESSAGE_PAGE)
            if (next === insp.delegationLimit) return
            insp.delegationLimit = next
            r.env.commitUi()
          },
        },
        ...delegationNodes,
      ),
    )
  }

  return ui.col({ key: "fleet-inspector", w: "full", gap: 8 }, children)
}
