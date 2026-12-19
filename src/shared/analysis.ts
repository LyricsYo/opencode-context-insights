import type { CostStats, CostValue } from "./cost.ts"
import type { BrowserGroup, BrowserRow, StepBrief } from "./browser.ts"
import type { CommandRow } from "./commands.ts"
import type { EventKind, EventRow } from "./events.ts"
import type { FileOpRow } from "./files.ts"
import type { FleetDelegation, FleetDetail, FleetForest, FleetHead, FleetTimeline } from "./fleet.ts"
import type { HeaderDetail, HeaderSummary } from "./header.ts"
import type { CompactionRow, StepRow } from "./steps.ts"
import type { SurfaceFile } from "./surface.ts"
import type { TimingStats, StepTimingRow, TurnTimingRow } from "./timing.ts"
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
  readonly costStats: CostStats
  /** Descendant session costs: provider-reported, or models.dev estimates when reported is zero/missing. */
  readonly childCosts?: Readonly<Record<string, CostValue>>
  readonly turnCount: number
  readonly eventCounts: Readonly<Record<EventKind, number>>
  readonly eventTotal: number
  readonly commandCount: number
  readonly fileCounts: { readonly read: number; readonly write: number; readonly search: number }
  readonly lastAgent?: string
  readonly modelReplies: number
  readonly latestDoneId?: string
  readonly tokenView?: StepComposition
  readonly topTools: readonly ToolRow[]
  readonly priceVersion: number
}

export interface AnalysisToolScan {
  readonly revision: number
  readonly commands: readonly CommandRow[]
  readonly files: readonly FileOpRow[]
}

export type IngestMode = "reset" | "append" | "upsert"

export interface IngestRequest {
  readonly sessionID: string
  readonly workspace?: string
  readonly mode: IngestMode
  readonly messages: readonly unknown[]
}

export interface IngestResponse {
  readonly count: number
  readonly revision: number
}

export interface AnalysisRequest {
  readonly sessionID: string
  readonly workspace?: string
  /** Compact descendant session summaries used to estimate family cost. */
  readonly children?: readonly unknown[]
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
}

export interface BrowserResponse {
  readonly groups: BrowserGroup[]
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
}

export interface FleetDetailResponse {
  readonly detail: FleetDetail
}

export type { HeaderDetail, HeaderSummary, BrowserRow }
