import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import type {
  AnalysisRequest,
  AnalysisToolScan,
  BrowserDetailRequest,
  BrowserDetailResponse,
  BrowserRequest,
  BrowserResponse,
  BrowserRowDetail,
  CommandOutputRequest,
  CommandOutputResponse,
  FleetDetailResponse,
  FleetRequest,
  FleetResponse,
  IngestRequest,
  IngestResponse,
  SessionAnalysisPayload,
  StepBriefRequest,
  StepBriefResponse,
} from "../shared/analysis.ts"
import { buildBrowserGroups, type BrowserGroup, type BrowserRow, type StepBrief } from "../shared/browser.ts"
import {
  buildCost,
  costChildren,
  costChildrenKey,
  sessionCostOf,
  type CostChild,
  type CostValue,
  type PriceBook,
} from "../shared/cost.ts"
import type { FileOpRow } from "../shared/files.ts"
import {
  buildFleet,
  buildFleetTimeline,
  delegationsOf,
  fleetDetailOf,
  fleetHeadOf,
  type FleetDelegation,
  type FleetDetail,
  type FleetForest,
  type FleetHead,
  type FleetNode,
  type FleetSpanCacheEntry,
  type FleetTimeline,
} from "../shared/fleet.ts"
import type { HeaderDetail, HeaderSummary } from "../shared/header.ts"
import {
  buildCompactions,
  buildEvents,
  buildSessionIndex,
  buildStepBrief,
  buildTokenTurns,
  buildTurnTiming,
  isQuestionTool,
  stepComposition,
  timingOfRows,
} from "../shared/report.ts"
import type { StepRow } from "../shared/steps.ts"

export interface AnalysisHeaders {
  versionsOf(sessionID: string): Promise<HeaderSummary[]>
  headerOf(sessionID: string, at: number): Promise<HeaderDetail | null>
}

export interface AnalysisDeps {
  readonly headers: AnalysisHeaders
  readonly priceBook: () => PriceBook | undefined
  readonly priceVersion: () => number
}

interface AnalysisCache {
  readonly key: string
  readonly payload: SessionAnalysisPayload
  readonly toolScan: AnalysisToolScan
  readonly commandOutputs: ReadonlyMap<string, string>
}

interface BrowserCacheEntry {
  readonly key: string
  readonly groups: BrowserGroup[]
  readonly byId: ReadonlyMap<string, BrowserRow>
}

interface StoredSession {
  readonly id: string
  workspace: string
  children: readonly CostChild[]
  childrenKey: string
  messages: SessionMessageInfo[]
  readonly indexById: Map<string, number>
  revision: number
  analysis?: AnalysisCache
  analysisPending?: { readonly key: string; readonly promise: Promise<AnalysisCache> }
  readonly browser: Map<string, BrowserCacheEntry>
  readonly briefs: Map<string, StepBrief>
  fleetDetail?: { readonly key: string; readonly detail: FleetDetail }
}

const SESSION_LIMIT = 256
const BROWSER_LIMIT = 4
const BRIEF_LIMIT = 64

function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function headersKeyOf(versions: readonly HeaderSummary[]): string {
  const last = versions[versions.length - 1]
  return `${versions.length}:${last?.at ?? 0}:${last?.systemHash ?? ""}:${last?.toolsHash ?? ""}`
}

function latestDoneOf(messages: readonly SessionMessageInfo[], steps: readonly StepRow[]): StepRow | undefined {
  const byID = new Map(steps.map((step) => [step.id, step]))
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at]
    if (message.type !== "assistant" || !message.tokens || message.time.completed === undefined) continue
    return byID.get(message.id)
  }
  return undefined
}

function lastAgentOf(messages: readonly SessionMessageInfo[]): string | undefined {
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at]
    if (message.type === "assistant") return message.agent
  }
  return undefined
}

function modelRepliesOf(messages: readonly SessionMessageInfo[]): number {
  let count = 0
  for (const message of messages) {
    if (message.type !== "assistant") continue
    if (message.content.some((part) => part.type === "text" && part.text.trim() !== "")) count += 1
  }
  return count
}

function fileCountsOf(files: readonly FileOpRow[]): { read: number; write: number; search: number } {
  const counts = { read: 0, write: 0, search: 0 }
  for (const file of files) counts[file.kind] += 1
  return counts
}

function browserRowText(row: BrowserRow, withFiles: boolean): string {
  const files = withFiles ? (row.files?.map((file) => file.name).join(" ") ?? "") : ""
  return `${row.name} ${row.preview} ${row.text ?? ""} ${row.input ?? ""} ${row.output ?? ""} ${row.description ?? ""} ${row.schema ?? ""} ${files}`.toLowerCase()
}

function stripBrowserRow(row: BrowserRow): BrowserRow {
  const light: Record<string, unknown> = { ...row }
  delete light.text
  delete light.input
  delete light.output
  delete light.schema
  delete light.description
  delete light.files
  return light as unknown as BrowserRow
}

function detailOfRow(row: BrowserRow | undefined): BrowserRowDetail {
  if (row === undefined) return {}
  return {
    ...(row.text === undefined ? {} : { text: row.text }),
    ...(row.input === undefined ? {} : { input: row.input }),
    ...(row.output === undefined ? {} : { output: row.output }),
    ...(row.schema === undefined ? {} : { schema: row.schema }),
    ...(row.description === undefined ? {} : { description: row.description }),
    ...(row.files === undefined ? {} : { files: row.files }),
  }
}

/** Server-side transcript cache and statistics, away from the GUI VM's 64 MiB heap. */
export function createAnalysisStore(deps: AnalysisDeps) {
  const sessions = new Map<string, StoredSession>()
  const fleetSpanCache = new Map<string, FleetSpanCacheEntry>()

  const sessionOf = (id: string): StoredSession => {
    const existing = sessions.get(id)
    if (existing !== undefined) {
      sessions.delete(id)
      sessions.set(id, existing)
      return existing
    }
    const created: StoredSession = {
      id,
      workspace: "",
      children: [],
      childrenKey: "",
      messages: [],
      indexById: new Map(),
      revision: 0,
      browser: new Map(),
      briefs: new Map(),
    }
    sessions.set(id, created)
    if (sessions.size > SESSION_LIMIT) sessions.delete(sessions.keys().next().value as string)
    return created
  }

  const messagesOf = (id: string): readonly SessionMessageInfo[] => {
    const stored = sessions.get(id)
    return stored === undefined ? [] : stored.messages
  }

  const ingest = (input: IngestRequest): IngestResponse => {
    const session = sessionOf(input.sessionID)
    if (typeof input.workspace === "string") session.workspace = input.workspace
    const reset = input.mode === "reset"
    if (reset) {
      session.messages = []
      session.indexById.clear()
      session.browser.clear()
      session.revision += 1
    }
    let changed = reset
    const incoming = Array.isArray(input.messages) ? input.messages : []
    for (const raw of incoming) {
      if (raw === null || typeof raw !== "object") continue
      const message = raw as SessionMessageInfo
      const id = (message as { readonly id?: unknown }).id
      if (typeof id !== "string") continue
      const existing = session.indexById.get(id)
      if (existing !== undefined) {
        const previous = session.messages[existing]
        if (JSON.stringify(previous) === JSON.stringify(message)) continue
        session.messages[existing] = message
        changed = true
        continue
      }
      session.indexById.set(id, session.messages.length)
      session.messages.push(message)
      changed = true
    }
    if (!reset && changed) session.revision += 1
    return { count: session.messages.length, revision: session.revision }
  }

  const computeAnalysis = async (
    session: StoredSession,
    versions: HeaderSummary[],
    priceVersion: number,
    key: string,
    children: readonly CostChild[],
  ): Promise<AnalysisCache> => {
    const messages = session.messages
    const workspace = session.workspace === "" ? undefined : session.workspace
    const index = buildSessionIndex(messages, versions, { tools: true, workspace, timing: true })
    const steps = index.steps
    const tokenSteps = index.scan.steps
    const stepTiming = index.stepTiming!
    const rawScan = index.toolScan!
    const latestDone = latestDoneOf(messages, steps)
    const tokenView =
      latestDone === undefined
        ? undefined
        : stepComposition(messages, latestDone.id, await deps.headers.headerOf(session.id, latestDone.at))
    const tools = index.scan.tools
    const topTools = tools
      .filter((tool) => !isQuestionTool(tool.name))
      .sort((left, right) => right.total - left.total)
      .slice(0, 5)
    const lastAgent = lastAgentOf(messages)
    const book = deps.priceBook()
    const childCosts: Record<string, CostValue> = {}
    for (const child of children) childCosts[child.id] = sessionCostOf(child, book)
    const payload: SessionAnalysisPayload = {
      revision: session.revision,
      messageCount: messages.length,
      messageIds: messages.map((message) => (message as { readonly id: string }).id),
      steps,
      tokenSteps,
      generated: index.scan.generated,
      tools,
      stepTiming,
      timing: timingOfRows(stepTiming),
      events: buildEvents(messages),
      compactions: buildCompactions(messages),
      tokenTurns: buildTokenTurns(tokenSteps),
      turnTiming: buildTurnTiming(stepTiming),
      costStats: buildCost(messages, book),
      ...(children.length > 0 ? { childCosts } : {}),
      turnCount: index.turnCount,
      eventCounts: index.eventCounts,
      eventTotal: index.eventTotal,
      commandCount: rawScan.commands.length,
      fileCounts: fileCountsOf(rawScan.files),
      ...(lastAgent === undefined ? {} : { lastAgent }),
      modelReplies: modelRepliesOf(messages),
      ...(latestDone === undefined ? {} : { latestDoneId: latestDone.id }),
      ...(tokenView === undefined ? {} : { tokenView }),
      topTools,
      priceVersion,
    }
    const toolScan: AnalysisToolScan = {
      revision: session.revision,
      commands: rawScan.commands.map((command) => ({ ...command, output: "" })),
      files: rawScan.files,
    }
    const cache: AnalysisCache = {
      key,
      payload: jsonSafe(payload),
      toolScan: jsonSafe(toolScan),
      commandOutputs: new Map(rawScan.commands.map((command) => [command.id, command.output])),
    }
    session.analysis = cache
    return cache
  }

  const ensureAnalysis = async (session: StoredSession): Promise<AnalysisCache> => {
    const versions = await deps.headers.versionsOf(session.id)
    const priceVersion = deps.priceVersion()
    const children = session.children
    const key = `${session.revision}|${session.workspace}|${headersKeyOf(versions)}|${priceVersion}|${session.childrenKey}`
    if (session.analysis !== undefined && session.analysis.key === key) return session.analysis
    const pending = session.analysisPending
    if (pending !== undefined && pending.key === key) return pending.promise
    const promise = computeAnalysis(session, versions, priceVersion, key, children)
    const record = { key, promise }
    session.analysisPending = record
    try {
      return await promise
    } finally {
      if (session.analysisPending === record) session.analysisPending = undefined
    }
  }

  const resolveHeader = async (
    sessionID: string,
    input: { readonly headerState: string; readonly headerAt?: number },
  ): Promise<HeaderDetail | null | undefined> => {
    if (input.headerState === "pending") return undefined
    if (input.headerState === "missing") return null
    if (input.headerAt === undefined) return null
    return deps.headers.headerOf(sessionID, input.headerAt)
  }

  const browserEntry = async (session: StoredSession, input: BrowserRequest): Promise<BrowserCacheEntry> => {
    const header = await resolveHeader(session.id, input)
    const key = [
      session.revision,
      input.stepID ?? "",
      input.includeStep ? 1 : 0,
      input.headerState,
      input.headerAt ?? "",
      header?.summary.systemHash ?? "",
      header?.summary.toolsHash ?? "",
    ].join("|")
    const cached = session.browser.get(key)
    if (cached !== undefined) return cached
    const groups = buildBrowserGroups(session.messages, header, input.stepID, input.includeStep)
    const byId = new Map<string, BrowserRow>()
    for (const group of groups) for (const row of group.rows) byId.set(row.id, row)
    const entry: BrowserCacheEntry = { key, groups, byId }
    session.browser.set(key, entry)
    if (session.browser.size > BROWSER_LIMIT) session.browser.delete(session.browser.keys().next().value as string)
    return entry
  }

  const analyze = async (input: AnalysisRequest): Promise<SessionAnalysisPayload> => {
    const session = sessionOf(input.sessionID)
    if (typeof input.workspace === "string") session.workspace = input.workspace
    const children = costChildren(input.children)
    session.children = children
    session.childrenKey = costChildrenKey(children)
    return (await ensureAnalysis(session)).payload
  }

  const toolScan = async (input: { readonly sessionID: string; readonly workspace?: string }): Promise<AnalysisToolScan> => {
    const session = sessionOf(input.sessionID)
    if (typeof input.workspace === "string") session.workspace = input.workspace
    return (await ensureAnalysis(session)).toolScan
  }

  const browser = async (input: BrowserRequest): Promise<BrowserResponse> => {
    const session = sessionOf(input.sessionID)
    const entry = await browserEntry(session, input)
    const groups = entry.groups.map((group) => ({
      key: group.key,
      tokens: group.tokens,
      rows: group.rows.map(stripBrowserRow),
    }))
    const needle = (input.query ?? "").trim().toLowerCase()
    if (needle === "") return jsonSafe({ groups })
    const match: string[] = []
    if (input.flat === true) {
      for (const group of entry.groups) {
        for (const row of group.rows) {
          if (browserRowText(row, false).includes(needle)) match.push(row.id)
        }
      }
    } else {
      const open = entry.groups.find((group) => group.key === input.openCategory)
      if (open !== undefined) {
        for (const row of open.rows) {
          if (browserRowText(row, true).includes(needle)) match.push(row.id)
        }
      }
    }
    return jsonSafe({ groups, match })
  }

  const browserDetail = async (input: BrowserDetailRequest): Promise<BrowserDetailResponse> => {
    const session = sessionOf(input.sessionID)
    const entry = await browserEntry(session, input as BrowserRequest)
    const details: Record<string, BrowserRowDetail> = {}
    for (const id of input.ids) details[id] = detailOfRow(entry.byId.get(id))
    return jsonSafe({ details })
  }

  const brief = async (input: StepBriefRequest): Promise<StepBriefResponse> => {
    const session = sessionOf(input.sessionID)
    const key = `${session.revision}|${input.stepID}`
    let value = session.briefs.get(key)
    if (value === undefined) {
      value = buildStepBrief(session.messages, input.stepID)
      session.briefs.set(key, value)
      if (session.briefs.size > BRIEF_LIMIT) session.briefs.delete(session.briefs.keys().next().value as string)
    }
    return jsonSafe({ brief: value })
  }

  const commandOutput = async (input: CommandOutputRequest): Promise<CommandOutputResponse> => {
    const session = sessionOf(input.sessionID)
    const cache = await ensureAnalysis(session)
    return { output: cache.commandOutputs.get(input.id) ?? "" }
  }

  const fleet = async (input: FleetRequest): Promise<FleetResponse> => {
    const running = new Set(input.running)
    const forest: FleetForest = buildFleet(
      input.sessions as SessionInfo[],
      input.currentID,
      (id) => running.has(id),
      input.now,
    )
    const book = deps.priceBook()
    const headEntries = await Promise.all(
      forest.nodes.map(async (node) => {
        const versions = await deps.headers.versionsOf(node.id)
        return [node.id, fleetHeadOf(messagesOf(node.id), versions, book)] as const
      }),
    )
    const heads: Record<string, FleetHead> = {}
    for (const [id, head] of headEntries) heads[id] = head
    const childrenByParent = new Map<string, FleetNode[]>()
    for (const node of forest.nodes) {
      if (node.parentID === undefined) continue
      const list = childrenByParent.get(node.parentID)
      if (list === undefined) childrenByParent.set(node.parentID, [node])
      else list.push(node)
    }
    const delegations: Record<string, FleetDelegation[]> = {}
    const spawnAt = new Map<string, number>()
    for (const [parentID, children] of childrenByParent) {
      const childRows = children.map((child) => {
        const prompt = heads[child.id].prompt?.text
        return {
          id: child.id,
          title: child.title,
          createdAt: child.createdAt,
          ...(prompt === undefined ? {} : { prompt }),
        }
      })
      const rows = delegationsOf(parentID, messagesOf(parentID), childRows)
      if (rows.length === 0) continue
      delegations[parentID] = rows
      for (const row of rows) {
        if (row.childID === undefined) continue
        const previous = spawnAt.get(row.childID)
        spawnAt.set(row.childID, previous === undefined ? row.at : Math.min(previous, row.at))
      }
    }
    const structure = forest.nodes
      .map((node) => `${node.id}:${sessions.get(node.id)?.revision ?? 0}`)
      .join(",")
    const timeline: FleetTimeline = buildFleetTimeline(
      forest,
      (id) => messagesOf(id),
      spawnAt,
      input.now,
      fleetSpanCache,
      structure,
    )
    return jsonSafe({ forest, heads, delegations, timeline })
  }

  const fleetDetail = async (input: { readonly sessionID: string }): Promise<FleetDetailResponse> => {
    const session = sessionOf(input.sessionID)
    const versions = await deps.headers.versionsOf(session.id)
    const key = `${session.revision}|${headersKeyOf(versions)}|${deps.priceVersion()}`
    let detail = session.fleetDetail?.key === key ? session.fleetDetail.detail : undefined
    if (detail === undefined) {
      detail = fleetDetailOf(session.messages, versions, deps.priceBook())
      session.fleetDetail = { key, detail }
    }
    return jsonSafe({ detail })
  }

  return { ingest, analyze, toolScan, browser, browserDetail, brief, commandOutput, fleet, fleetDetail }
}

export type AnalysisStore = ReturnType<typeof createAnalysisStore>
