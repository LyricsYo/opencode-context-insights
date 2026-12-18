import { fmt, groupDeltas, type BrowserGroup, type StepRow } from "../shared/report.ts"
import type { PanelView } from "./panelSupport.ts"

export interface BrowserParams {
  readonly view: PanelView
  readonly browserStep?: StepRow
  readonly browserLive: boolean
  readonly trendPreview?: string
  readonly trendPreviewStep?: StepRow
  readonly groups: readonly BrowserGroup[]
  readonly deltaGroups?: readonly BrowserGroup[]
  readonly browserDelta: "off" | "step" | "turn"
  readonly latestDone?: StepRow
  readonly selectedStep?: StepRow
  readonly browserOpen?: string
  readonly browserAll: boolean
  readonly browserFlat: boolean
  readonly browserRowQuery: string
  readonly browserQuery: string
  readonly toolSort: "size" | "calls" | "name"
}

export function buildBrowserModel(params: BrowserParams) {
  const { view, browserLive, trendPreview, trendPreviewStep, groups, deltaGroups, browserDelta, latestDone, selectedStep, browserOpen, browserAll, browserFlat, browserRowQuery, browserQuery, toolSort } = params
  const browserGroups = view === "browser" ? [...groups] : []
  const browserTotal = browserGroups.reduce((sum, group) => sum + group.tokens, 0)
  const browserProvider = trendPreview !== undefined ? trendPreviewStep?.prompt : browserLive ? latestDone?.prompt : selectedStep?.prompt
  const browserDeltas = browserDelta === "off" || browserLive ? {} : groupDeltas(browserGroups, deltaGroups)
  const signed = (value: number) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${fmt(Math.abs(value))}`
  const rowMatches = (row: any, needle: string) =>
    `${row.name} ${row.preview} ${row.searchText ?? ""} ${row.text ?? ""} ${row.input ?? ""} ${row.output ?? ""} ${row.description ?? ""} ${row.schema ?? ""} ${row.files?.map((file: any) => file.name).join(" ") ?? ""}`
      .toLowerCase()
      .includes(needle)
  const browserRowsOf = (group: BrowserGroup) => {
    const needle = browserRowQuery.trim().toLowerCase()
    let rows = group.rows as any[]
    if (needle !== "") rows = rows.filter((row) => rowMatches(row, needle))
    if (group.key === "tools") {
      const sort = toolSort
      rows = [...rows].sort((left, right) =>
        sort === "calls"
          ? (right.calls ?? 0) - (left.calls ?? 0) || left.name.localeCompare(right.name)
          : sort === "size"
            ? right.tokens - left.tokens || left.name.localeCompare(right.name)
            : left.name.localeCompare(right.name),
      )
    }
    return rows
  }
  const browserOpenGroup = browserGroups.find((group) => group.key === browserOpen)
  const browserOpenRows = browserOpenGroup ? browserRowsOf(browserOpenGroup) : []
  const browserOpenTokens = browserOpenRows.reduce((sum, row) => sum + row.tokens, 0)
  const browserFlatRows = (() => {
    if (!browserFlat) return []
    const needle = browserQuery.trim().toLowerCase()
    const rows = browserGroups.flatMap((group) => group.rows.map((row) => ({ row, category: group.key })) as Array<{ row: any; category: any }>)
    const matched = needle === "" ? rows : rows.filter(({ row }) => rowMatches(row, needle))
    return matched.sort(
      (left, right) =>
        Number(left.row.tail === true) - Number(right.row.tail === true) ||
        (right.row.position ?? 0) - (left.row.position ?? 0) ||
        right.row.at - left.row.at,
    )
  })()
  const browserFlatTokens = browserFlatRows.reduce((sum, { row }) => sum + row.tokens, 0)
  const browserOpenShown = browserAll ? browserOpenRows : browserOpenRows.slice(0, 200)
  const browserFlatShown = browserAll ? browserFlatRows : browserFlatRows.slice(0, 200)
  return {
    browserGroups,
    browserTotal,
    browserProvider,
    browserDeltas,
    signed,
    browserRowsOf,
    browserOpenGroup,
    browserOpenRows,
    browserOpenTokens,
    browserFlatRows,
    browserFlatTokens,
    browserOpenShown,
    browserFlatShown,
  }
}

export type BrowserViewData = ReturnType<typeof buildBrowserModel>
