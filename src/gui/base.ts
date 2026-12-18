import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import { CATEGORY_ORDER, type Category, type Snapshot } from "../shared/estimate.ts"
import { buildCost, type CostStats, type PriceBook } from "../shared/cost.ts"
import type { HeaderDetail, HeaderSummary } from "../shared/header.ts"
import { buildEvents, buildTokenTurns, buildTurnTiming, buildChildren, buildCompactions, buildSessionIndex, compactionTrigger, generatedOfMessage, isQuestionTool, sessionTokenStats, stepComposition, timingOfRows, type ChildRow, type CommandRow, type CompactionRow, type EventRow, type FileOpRow, type SessionIndex, type SessionTokenStats, type StepComposition, type StepRow, type StepTimingRow, type TimingStats, type TokenStepRow, type TokenTurnRow, type ToolRow, type ToolScan } from "../shared/report.ts"
import { NO_COST_STATS, NO_FILE_COUNTS, NO_STEP_TIMING, NO_TOOL_SCAN } from "./panelSupport.ts"

export interface ModelEntryLike {
  readonly providerID?: string
  readonly id?: string
  readonly modelID?: string
  readonly name?: string
  readonly limit?: { readonly context?: number; readonly output?: number }
}

export interface BaseInput {
  readonly sessionId: string
  readonly directory: string
  readonly sessions: ReadonlyMap<string, SessionInfo>
  readonly messages: ReadonlyMap<string, SessionMessageInfo[]>
  readonly headers?: HeaderSummary[]
  readonly models?: readonly ModelEntryLike[]
  readonly priceBook?: PriceBook
  readonly snapshot?: Snapshot
  readonly header?: HeaderDetail | null
  readonly configCompaction?: { readonly auto?: boolean; readonly buffer?: string | number }
}

export interface BaseData {
  readonly info?: SessionInfo
  readonly sessions: readonly SessionInfo[]
  readonly sessionIndex: SessionIndex
  readonly steps: StepRow[]
  readonly stepsByID: Map<string, StepRow>
  readonly turnCount: number
  readonly latest?: StepRow
  readonly latestDone?: StepRow
  readonly events: EventRow[]
  readonly compactions: CompactionRow[]
  readonly children: ChildRow[]
  readonly tokenSteps: TokenStepRow[]
  readonly tokenTurns: TokenTurnRow[]
  readonly turnStepCounts: Map<number, number>
  readonly tools: ToolRow[]
  readonly generated: ReturnType<typeof generatedOfMessage>
  readonly costStats: CostStats
  readonly modelName?: string
  readonly limit?: number
  readonly outputLimit?: number
  readonly tokens: { readonly input: number; readonly output: number; readonly read: number; readonly write: number }
  readonly lastAgent?: string
  readonly tokenView?: StepComposition
  readonly currentRunning: boolean
  readonly currentUsed: number
  readonly currentScale: number
  readonly currentCategories: Category[]
  readonly currentFree: number
  readonly trigger?: { readonly at: number; readonly buffer: number; readonly auto: boolean }
  readonly triggerPct?: number
  readonly tokenStats?: SessionTokenStats
  readonly tokenCategories: Category[]
  readonly timing: TimingStats
  readonly activeTiming: number
  readonly timingWall: number
  readonly sessionSpan: number
  readonly topTools: ToolRow[]
  readonly modelReplies: number
  readonly skillLoads: number
  readonly fileCounts: { readonly read: number; readonly write: number; readonly search: number }
  readonly eventCounts: Record<string, number>
  readonly stepTiming: StepTimingRow[]
  readonly turnTiming: ReturnType<typeof buildTurnTiming>
  readonly toolScan: ToolScan
  readonly allCommands: CommandRow[]
  readonly files: FileOpRow[]
  readonly stepStampByID: Map<string, { turn: number; step: number }>
  readonly messageOrder: Map<string, number>
  readonly fleetHues: Map<string, string>
}

export function buildBase(input: BaseInput): BaseData {
  const info = input.sessions.get(input.sessionId)
  const ownMessages = input.messages.get(input.sessionId) ?? []
  const sessions = [...input.sessions.values()]
  const headers = input.headers ?? []
  const sessionIndex = buildSessionIndex(ownMessages, headers, {
    tools: true,
    workspace: input.directory,
    timing: true,
  })
  const steps = sessionIndex.steps
  const stepsByID = new Map(steps.map((step) => [step.id, step]))
  const latest = steps.at(-1)
  const events = buildEvents(ownMessages)
  const compactions = buildCompactions(ownMessages)
  const children = buildChildren(sessions, input.sessionId)
  const tokenSteps = sessionIndex.scan.steps
  const tools = sessionIndex.scan.tools
  const generated = sessionIndex.scan.generated
  const tokenTurns = buildTokenTurns(tokenSteps)
  const turnStepCounts = new Map<number, number>()
  for (const row of tokenSteps) turnStepCounts.set(row.turn, (turnStepCounts.get(row.turn) ?? 0) + 1)
  const latestDone = (() => {
    for (let index = ownMessages.length - 1; index >= 0; index--) {
      const message = ownMessages[index]
      if (message.type !== "assistant" || !message.tokens || message.time.completed === undefined) continue
      const row = stepsByID.get(message.id)
      if (row) return row
    }
    return undefined
  })()
  const modelInfo = (() => {
    const ref = info?.model
    if (!ref || !input.models) return undefined
    return input.models.find(
      (model) => model.providerID === ref.providerID && (model.id === ref.id || model.modelID === ref.id),
    )
  })()
  const limit = modelInfo?.limit?.context
  const outputLimit = modelInfo?.limit?.output
  const rawTokens = (info?.tokens ?? {}) as unknown as {
    input?: number
    output?: number
    reasoning?: number
    cache?: { read?: number; write?: number }
  }
  const tokens = {
    input: rawTokens.input ?? 0,
    output: rawTokens.output ?? 0,
    read: rawTokens.cache?.read ?? 0,
    write: rawTokens.cache?.write ?? 0,
  }
  let lastAgent: string | undefined
  for (let index = ownMessages.length - 1; index >= 0; index--) {
    const message = ownMessages[index]
    if (message.type === "assistant") {
      lastAgent = message.agent
      break
    }
  }
  const tokenView = latestDone === undefined ? undefined : stepComposition(ownMessages, latestDone.id, input.header)
  const currentUsed = latestDone?.prompt ?? 0
  const currentScale = (tokenView?.total ?? 0) > 0 && currentUsed > 0 ? currentUsed / (tokenView?.total ?? 1) : 1
  const currentCategories = CATEGORY_ORDER.filter((category) => (tokenView?.byCategory[category] ?? 0) > 0)
  const currentFree = Math.max(0, (limit ?? 0) - currentUsed)
  const currentRunning =
    input.snapshot !== undefined && latestDone !== undefined
      ? input.snapshot.at > latestDone.at + (latestDone.duration ?? 0)
      : false
  const trigger = compactionTrigger(limit, input.configCompaction)
  const triggerPct = trigger !== undefined && limit !== undefined && limit > 0 ? (trigger.at / limit) * 100 : undefined
  const tokenStats = sessionTokenStats(tokenView, info?.tokens, generated)
  const tokenCategories = CATEGORY_ORDER.filter((category) => (tokenStats?.byCategory[category] ?? 0) > 0)
  const stepTiming = sessionIndex.stepTiming ?? NO_STEP_TIMING
  const timing = timingOfRows(stepTiming)
  const activeTiming = Math.max(0, timing.wall - timing.question - timing.delegation)
  const timingWall = stepTiming.reduce((sum, row) => sum + row.wall, 0)
  const sessionSpan = (() => {
    if (steps.length === 0) return 0
    const first = steps[0]
    const last = steps[steps.length - 1]
    return Math.max(0, last.at + (last.duration ?? 0) - first.at)
  })()
  const topTools = tools
    .filter((tool) => !isQuestionTool(tool.name))
    .sort((left, right) => right.total - left.total)
    .slice(0, 5)
  const modelReplies = ownMessages.filter(
    (message) => message.type === "assistant" && message.content.some((part) => part.type === "text" && part.text.trim() !== ""),
  ).length
  const skillLoads = sessionIndex.eventCounts.skill
  const toolScan = sessionIndex.toolScan ?? NO_TOOL_SCAN
  const allCommands = toolScan.commands
  const files = toolScan.files
  const fileCounts =
    files.length === 0
      ? NO_FILE_COUNTS
      : {
          read: files.filter((row) => row.kind === "read").length,
          write: files.filter((row) => row.kind === "write").length,
          search: files.filter((row) => row.kind === "search").length,
        }
  const stepStampByID = new Map<string, { turn: number; step: number }>()
  for (const step of steps) stepStampByID.set(step.id, { turn: step.turn, step: step.step })
  const messageOrder = new Map<string, number>()
  ownMessages.forEach((message, index) => messageOrder.set(message.id, index))
  const costStats = buildCost(ownMessages as any, input.priceBook)
  return {
    info,
    sessions,
    sessionIndex,
    steps,
    stepsByID,
    turnCount: sessionIndex.turnCount,
    latest,
    latestDone,
    events,
    compactions,
    children,
    tokenSteps,
    tokenTurns,
    turnStepCounts,
    tools,
    generated,
    costStats: costStats ?? NO_COST_STATS,
    modelName: modelInfo?.name,
    limit,
    outputLimit,
    tokens,
    lastAgent,
    tokenView,
    currentRunning,
    currentUsed,
    currentScale,
    currentCategories,
    currentFree,
    trigger,
    triggerPct,
    tokenStats,
    tokenCategories,
    timing,
    activeTiming,
    timingWall,
    sessionSpan,
    topTools,
    modelReplies,
    skillLoads,
    fileCounts,
    eventCounts: sessionIndex.eventCounts,
    stepTiming,
    turnTiming: buildTurnTiming(stepTiming),
    toolScan,
    allCommands,
    files,
    stepStampByID,
    messageOrder,
    fleetHues: new Map(),
  }
}
