import type { CostStats, CostValue } from "./cost.ts"
import type { BrowserGroup, BrowserPage, BrowserRow, StepBrief } from "./browser.ts"
import type { CommandFilter, CommandRow, CommandSort, CommandSummary } from "./commands.ts"
import type { EventKind, EventRow } from "./events.ts"
import type { FileOpRow, FileRow } from "./files.ts"
import type { FleetDelegation, FleetDetail, FleetForest, FleetHead, FleetTimeline } from "./fleet.ts"
import type { HeaderDetail, HeaderSummary } from "./header.ts"
import type { FileFilterKind, FileKindCount, FileSortKind, ToolSort } from "./lists.ts"
import type { CompactionRow, StepRow } from "./steps.ts"
import type { SurfaceFile } from "./surface.ts"
import type { TimingStats, TimingSummary, StepTimingRow, TurnTimingRow } from "./timing.ts"
import type { GeneratedMix, StepComposition, TokenStepRow, TokenTurnRow, ToolRow } from "./tokens.ts"

/** Host-side statistics for one session, computed away from the 64 MiB GUI VM. */
export interface SessionAnalysisPayload {
  readonly revision: number
  readonly messageCount: number
  readonly messageIds: readonly string[]
  readonly steps: readonly StepRow[]
  readonly tokenSteps: readonly TokenStepRow[]
  readonly generated: GeneratedMix
  readonly tools: readonly ToolRow[]
  readonly stepTiming: readonly StepTimingRow[]
  readonly timing: TimingStats
  readonly events: readonly EventRow[]
  readonly compactions: readonly CompactionRow[]
  readonly tokenTurns: readonly TokenTurnRow[]
  readonly turnTiming: readonly TurnTimingRow[]
  readonly timingSummary?: { readonly step: TimingSummary; readonly turn: TimingSummary }
  readonly costStats: CostStats
  /** Descendant session costs: provider-reported, or models.dev estimates when reported is zero/missing. */
  readonly childCosts?: Readonly<Record<string, CostValue>>
  readonly turnCount: number
  /** Host-reduced Overview totals, so the GUI does not re-sum partial step/tool rows. */
  readonly toolCallCount: number
  readonly sessionSpan: number
  readonly eventCounts: Readonly<Record<EventKind, number>>
  readonly eventTotal: number
  readonly commandCount: number
  readonly fileCounts: { readonly read: number; readonly write: number; readonly search: number }
  readonly lastAgent?: string
  readonly modelReplies: number
  readonly latestDoneId?: string
  readonly stepCount: number
  /** Latest completed step row, included so compact Overview payloads need not carry all steps. */
  readonly latestStep?: StepRow
  readonly tokenView?: StepComposition
  readonly topTools: readonly ToolRow[]
  readonly priceVersion: number
}

export interface HydrateRequest {
  readonly sessionID: string
  readonly workspace?: string
}

export interface HydrateResponse {
  readonly available: boolean
  readonly count?: number
  readonly revision?: number
  /** Newest message ids, so live tail refreshes can stop at the first overlap. */
  readonly tailIds?: readonly string[]
}

export interface OverviewResponse extends HydrateResponse {
  readonly payload?: SessionAnalysisPayload
}

export interface AnalysisToolScan {
  readonly revision: number
  readonly commands: readonly CommandRow[]
  /** File ops already grouped by path on the host. */
  readonly files: readonly FileRow[]
  readonly commandSummary?: CommandSummary
}

export type ToolScanPart = "core" | "commands" | "files"

export interface ToolScanRequest {
  readonly sessionID: string
  readonly workspace?: string
  readonly part?: ToolScanPart
  readonly key?: string
  readonly offset?: number
  readonly limit?: number
  /** Build the scan from only the newest N messages, so early previews stay small while history loads. */
  readonly recent?: number
}

export interface FileListRequest {
  readonly sessionID: string
  readonly workspace?: string
  readonly recent?: number
  readonly stepID?: string
  readonly query?: string
  readonly filter?: FileFilterKind
  readonly sort?: FileSortKind
  readonly offset?: number
  readonly limit?: number
}

export interface FileListResponse {
  readonly revision: number
  readonly groupCount: number
  readonly kindCounts: Readonly<Record<FileFilterKind, FileKindCount>>
  readonly total: number
  readonly added: number
  readonly removed: number
  readonly offset: number
  readonly rows: readonly FileRow[]
}

export interface FileOpsRequest {
  readonly sessionID: string
  readonly workspace?: string
  readonly recent?: number
  readonly path: string
  readonly stepID?: string
  readonly offset?: number
  readonly limit?: number
}

export interface FileOpsResponse {
  readonly revision: number
  readonly total: number
  readonly offset: number
  readonly rows: readonly FileOpRow[]
}

export interface CommandListRequest {
  readonly sessionID: string
  readonly workspace?: string
  readonly recent?: number
  readonly stepID?: string
  readonly filter?: CommandFilter
  readonly sort?: CommandSort
  readonly query?: string
  readonly program?: string
  readonly offset?: number
  readonly limit?: number
}

export interface CommandListResponse {
  readonly revision: number
  readonly summary: CommandSummary
  readonly counts: Readonly<Record<CommandFilter, number>>
  readonly total: number
  readonly offset: number
  readonly rows: readonly CommandRow[]
  readonly effectiveProgram?: string
}

export type IngestMode = "reset" | "append" | "upsert" | "prepend"

export interface IngestRequest {
  readonly sessionID: string
  readonly workspace?: string
  readonly mode: IngestMode
  readonly messages: readonly unknown[]
  /** Total user turns in the session, so partial trailing loads can keep their final turn numbers. */
  readonly turnTotal?: number
}

export interface IngestResponse {
  readonly count: number
  readonly revision: number
}

export type AnalysisPart = "core" | "patch" | "messageIds" | "steps" | "tokenSteps" | "stepTiming"

export interface AnalysisRequest {
  readonly sessionID: string
  readonly workspace?: string
  /** Compact descendant session summaries used to estimate family cost. */
  readonly children?: readonly unknown[]
  /** Chunked transport used by the GUI so no single host value conversion runs past a draw slice. */
  readonly part?: AnalysisPart
  readonly key?: string
  readonly offset?: number
  readonly limit?: number
}

export type BrowserHeaderState = "pending" | "missing" | "ready"

export interface BrowserScopeInput {
  readonly stepID?: string
  readonly includeStep: boolean
  readonly headerState: BrowserHeaderState
  readonly headerAt?: number
}

export interface BrowserRequest extends BrowserScopeInput {
  readonly sessionID: string
  readonly query?: string
  readonly flat?: boolean
  readonly openCategory?: string
  /** Logical row anchor to keep in the page/filtered results. */
  readonly focus?: string
  readonly sort?: ToolSort
  readonly offset?: number
  readonly limit?: number
}

export interface BrowserResponse {
  readonly groups: BrowserGroup[]
  /** Paged rows: only the requested window (and an off-window focus row) crosses to the GUI. */
  readonly page?: BrowserPage
  readonly match?: string[]
}

export interface BrowserRowDetail {
  readonly text?: string
  readonly input?: string
  readonly output?: string
  readonly schema?: string
  readonly description?: string
  readonly files?: readonly SurfaceFile[]
}

export interface BrowserDetailRequest extends BrowserScopeInput {
  readonly sessionID: string
  readonly ids: readonly string[]
}

export interface BrowserDetailResponse {
  readonly details: Readonly<Record<string, BrowserRowDetail>>
}

export interface StepBriefRequest {
  readonly sessionID: string
  readonly stepID: string
}

export interface StepBriefResponse {
  readonly brief: StepBrief
}

export interface CommandOutputRequest {
  readonly sessionID: string
  readonly id: string
}

export interface CommandOutputResponse {
  readonly output: string
}

export interface FleetRequest {
  readonly currentID: string
  readonly now: number
  readonly sessions: readonly unknown[]
  readonly running: readonly string[]
}

export interface FleetResponse {
  readonly forest: FleetForest
  readonly heads: Readonly<Record<string, FleetHead>>
  readonly delegations: Readonly<Record<string, FleetDelegation[]>>
  readonly timeline: FleetTimeline
}

export interface FleetDetailRequest {
  readonly sessionID: string
  readonly offset?: number
  readonly limit?: number
}

export interface FleetDetailResponse {
  readonly detail: FleetDetail
}

export type { HeaderDetail, HeaderSummary, BrowserRow }
