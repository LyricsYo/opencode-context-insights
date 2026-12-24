import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import type {
  AnalysisRequest,
  AnalysisToolScan,
  BrowserDetailRequest,
  BrowserDetailResponse,
  BrowserRequest,
  BrowserResponse,
  BrowserRowDetail,
  CommandListRequest,
  CommandListResponse,
  CommandOutputRequest,
  CommandOutputResponse,
  FileListRequest,
  FileListResponse,
  FileOpsRequest,
  FileOpsResponse,
  FleetDetailRequest,
  FleetDetailResponse,
  FleetRequest,
  FleetResponse,
  HydrateRequest,
  HydrateResponse,
  IngestRequest,
  IngestResponse,
  OverviewResponse,
  SessionAnalysisPayload,
  StepBriefRequest,
  StepBriefResponse,
  ToolScanRequest,
} from "../shared/analysis.ts"
import { buildBrowserGroups, type BrowserGroup, type BrowserPage, type BrowserRow, type StepBrief } from "../shared/browser.ts"
import { summarizeCommands } from "../shared/commands.ts"
import {
  buildCost,
  costChildren,
  costChildrenKey,
  sessionCostOf,
  type CostChild,
  type CostValue,
  type PriceBook,
} from "../shared/cost.ts"
import { buildToolScan, groupFileOps, type FileOpRow, type FileRow } from "../shared/files.ts"
import {
  browserPageOf,
  browserRowText,
  commandListSlice,
  fileListSlice,
  pageBounds,
  pageOf,
  stripBrowserRow,
} from "../shared/lists.ts"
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
  timingSummaryOf,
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
  /** Optional host-side transcript reader (SQLite); absent or undefined falls back to GUI ingest. */
  readonly transcript?: (sessionID: string) => Promise<readonly unknown[] | undefined> | readonly unknown[] | undefined
}

interface AnalysisCache {
  readonly key: string
  readonly payload: SessionAnalysisPayload
  readonly toolScan: AnalysisToolScan
  readonly commandOutputs: ReadonlyMap<string, string>
}

type AnalysisPartName = "messageIds" | "steps" | "tokenSteps" | "stepTiming"

/** Arrays needed to finish an in-flight chunked analyze after the session advances. */
interface AnalysisChunkSnapshot {
  readonly key: string
  readonly revision: number
  readonly priceVersion: number
  /** Message objects the snapshot was built from, so patches start at the first changed message. */
  readonly messages: readonly SessionMessageInfo[]
  readonly parts: Readonly<Record<AnalysisPartName, readonly unknown[]>>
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
  /** Total turns in the session when known; anchors numbered rows of a trailing partial transcript. */
  turnTotal?: number
  messages: SessionMessageInfo[]
  readonly indexById: Map<string, number>
  revision: number
  analysis?: AnalysisCache
  analysisPending?: { readonly key: string; readonly promise: Promise<AnalysisCache> }
  analysisSnapshots?: Map<string, AnalysisChunkSnapshot>
  /** True once the transcript came from the host SQLite reader (or was intentionally left empty). */
  transcriptLoaded?: boolean
  readonly browser: Map<string, BrowserCacheEntry>
  readonly briefs: Map<string, StepBrief>
  recentToolScan?: { readonly key: string; readonly recent: number; readonly scan: AnalysisToolScan }
  fleetDetail?: { readonly key: string; readonly detail: FleetDetail }
}

const SESSION_LIMIT = 256
const BROWSER_LIMIT = 4
const BRIEF_LIMIT = 64
const TAIL_IDS = 500
const ANALYSIS_SNAPSHOT_LIMIT = 3
const ANALYSIS_PATCH_OVERLAP = 2

function tailIdsOf(messages: readonly SessionMessageInfo[]): string[] {
  return messages.slice(-TAIL_IDS).map((message) => (message as { readonly id: string }).id)
}

function compactOverviewPayload(payload: SessionAnalysisPayload): SessionAnalysisPayload {
  const rest = { ...payload }
  delete rest.timingSummary
  return jsonSafe({
    ...rest,
    messageIds: [],
    steps: [],
    tokenSteps: [],
    stepTiming: [],
    events: [],
    compactions: [],
    tokenTurns: [],
    turnTiming: [],
  })
}

function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Key fields shared by snapshots whose arrays can be patched incrementally. */
function analysisInputsKeyOf(key: string): string {
  return key.slice(key.indexOf("|"))
}

function analysisPatchFrom(boundary: number, oldLength: number, newLength: number): number {
  if (oldLength > newLength) return -1
  return Math.max(0, Math.min(boundary, oldLength) - ANALYSIS_PATCH_OVERLAP)
}

/** First message index whose object changed since the snapshot (or the old length for appends). */
function firstChangedMessageOf(snapshot: AnalysisChunkSnapshot, messages: readonly SessionMessageInfo[]): number {
  const limit = Math.min(snapshot.messages.length, messages.length)
  let at = 0
  while (at < limit && snapshot.messages[at] === messages[at]) at += 1
  return at
}

/** First row backed by a message at or after `changedAt`; rows are ordered like `messageIds`. */
function changedRowFrom(
  rows: readonly unknown[],
  positions: ReadonlyMap<string, number>,
  changedAt: number,
): number {
  let low = 0
  let high = rows.length
  while (low < high) {
    const mid = (low + high) >> 1
    const id = (rows[mid] as { readonly id: string }).id
    if ((positions.get(id) as number) >= changedAt) high = mid
    else low = mid + 1
  }
  return low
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

function turnOffsetOf(session: StoredSession): number {
  if (session.turnTotal === undefined) return 0
  let users = 0
  for (const message of session.messages) if (message.type === "user") users += 1
  return Math.max(0, session.turnTotal - users)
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

/** Target JSON size of one chunked RPC response; oversized single rows are sent alone. */
const CHUNK_BYTES = 128 * 1024

/** One slice of a large array crossing to the GUI VM, so its value conversion stays inside a draw slice. */
function chunkRows<T>(
  key: string,
  revision: number,
  part: string,
  source: readonly T[],
  offsetInput: number | undefined,
  limitInput: number | undefined,
  defaultLimit: number,
) {
  const offset = Math.max(0, Math.floor(offsetInput ?? 0))
  const limit = Math.max(1, Math.floor(limitInput ?? defaultLimit))
  const end = Math.min(source.length, offset + limit)
  let stop = offset
  let bytes = 0
  while (stop < end) {
    const size = JSON.stringify(source[stop])!.length
    if (stop > offset && bytes + size > CHUNK_BYTES) break
    bytes += size
    stop += 1
  }
  return {
    chunked: true as const,
    key,
    revision,
    part,
    offset,
    rowCount: source.length,
    rows: source.slice(offset, stop),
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
    const prepend = input.mode === "prepend"
    if (reset) {
      session.messages = []
      session.indexById.clear()
      session.browser.clear()
      session.analysisSnapshots = undefined
      session.turnTotal = undefined
      session.revision += 1
    }
    if (typeof input.turnTotal === "number" && Number.isFinite(input.turnTotal)) {
      session.turnTotal = Math.max(0, Math.floor(input.turnTotal))
    }
    let changed = reset
    const incoming = Array.isArray(input.messages) ? input.messages : []
    const fresh: SessionMessageInfo[] = []
    const freshIds = new Set<string>()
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
      if (prepend) {
        if (freshIds.has(id)) continue
        freshIds.add(id)
        fresh.push(message)
      } else {
        session.indexById.set(id, session.messages.length)
        session.messages.push(message)
      }
      changed = true
    }
    if (fresh.length > 0) {
      session.messages = fresh.concat(session.messages)
      session.indexById.clear()
      for (let index = 0; index < session.messages.length; index++) {
        session.indexById.set((session.messages[index] as { readonly id: string }).id, index)
      }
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
    const turnOffset = turnOffsetOf(session)
    const index = buildSessionIndex(messages, versions, { tools: true, workspace, timing: true, turnOffset })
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
    const turnTiming = buildTurnTiming(stepTiming)
    const lastStep = steps[steps.length - 1]
    const sessionSpan =
      steps.length === 0
        ? 0
        : Math.max(0, lastStep.at + (lastStep.duration ?? 0) - steps[0].at)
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
      events: buildEvents(messages, turnOffset),
      compactions: buildCompactions(messages),
      tokenTurns: buildTokenTurns(tokenSteps),
      turnTiming,
      timingSummary: { step: timingSummaryOf(stepTiming), turn: timingSummaryOf(turnTiming) },
      costStats: buildCost(messages, book),
      ...(children.length > 0 ? { childCosts } : {}),
      turnCount: index.turnCount,
      toolCallCount: tools.reduce((sum, tool) => sum + tool.calls, 0),
      sessionSpan,
      eventCounts: index.eventCounts,
      eventTotal: index.eventTotal,
      commandCount: rawScan.commands.length,
      fileCounts: fileCountsOf(rawScan.files),
      ...(lastAgent === undefined ? {} : { lastAgent }),
      modelReplies: modelRepliesOf(messages),
      ...(latestDone === undefined ? {} : { latestDoneId: latestDone.id, latestStep: latestDone }),
      stepCount: steps.length,
      ...(tokenView === undefined ? {} : { tokenView }),
      topTools,
      priceVersion,
    }
    const commands = rawScan.commands.map((command) => ({ ...command, output: "" }))
    const toolScan: AnalysisToolScan = {
      revision: session.revision,
      commands,
      files: groupFileOps(rawScan.files, workspace),
      commandSummary: summarizeCommands(commands),
    }
    const cache: AnalysisCache = {
      key,
      payload: jsonSafe(payload),
      toolScan: jsonSafe(toolScan),
      commandOutputs: new Map(rawScan.commands.map((command) => [command.id, command.output])),
    }
    let snapshots = session.analysisSnapshots
    if (snapshots === undefined) {
      snapshots = new Map()
      session.analysisSnapshots = snapshots
    }
    snapshots.delete(cache.key)
    snapshots.set(cache.key, {
      key: cache.key,
      revision: cache.payload.revision,
      priceVersion: cache.payload.priceVersion,
      messages: messages.slice(),
      parts: {
        messageIds: cache.payload.messageIds,
        steps: cache.payload.steps,
        tokenSteps: cache.payload.tokenSteps,
        stepTiming: cache.payload.stepTiming,
      },
    })
    if (snapshots.size > ANALYSIS_SNAPSHOT_LIMIT) {
      snapshots.delete(snapshots.keys().next().value as string)
    }
    session.analysis = cache
    return cache
  }

  const ensureAnalysis = async (session: StoredSession): Promise<AnalysisCache> => {
    const versions = await deps.headers.versionsOf(session.id)
    const priceVersion = deps.priceVersion()
    const children = session.children
    const key = `${session.revision}|${session.workspace}|${session.turnTotal ?? 0}|${headersKeyOf(versions)}|${priceVersion}|${session.childrenKey}`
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

  const installTranscript = (session: StoredSession, messages: readonly unknown[]): void => {
    session.messages = messages as SessionMessageInfo[]
    session.indexById.clear()
    for (let index = 0; index < session.messages.length; index++) {
      session.indexById.set((session.messages[index] as { readonly id: string }).id, index)
    }
    session.analysis = undefined
    session.analysisSnapshots = undefined
    session.browser.clear()
    session.briefs.clear()
    session.recentToolScan = undefined
    session.fleetDetail = undefined
    session.turnTotal = undefined
    session.transcriptLoaded = true
    session.revision += 1
  }

  const ensureTranscript = async (session: StoredSession): Promise<boolean> => {
    if (session.transcriptLoaded === true) return true
    if (deps.transcript !== undefined) {
      let loaded: readonly unknown[] | undefined
      try {
        loaded = await deps.transcript(session.id)
      } catch {
        loaded = undefined
      }
      if (loaded !== undefined) {
        installTranscript(session, loaded)
        return true
      }
    }
    return session.messages.length > 0
  }

  const hydrate = async (input: HydrateRequest): Promise<HydrateResponse> => {
    const session = sessionOf(input.sessionID)
    if (typeof input.workspace === "string") session.workspace = input.workspace
    const ok = await ensureTranscript(session)
    if (!ok) return { available: false }
    return { available: true, count: session.messages.length, revision: session.revision, tailIds: tailIdsOf(session.messages) }
  }

  /** Overview-only payload computed on the host; avoids transferring the large step arrays. */
  const overview = async (input: AnalysisRequest): Promise<OverviewResponse> => {
    const session = sessionOf(input.sessionID)
    if (typeof input.workspace === "string") session.workspace = input.workspace
    session.children = costChildren(input.children)
    session.childrenKey = costChildrenKey(session.children)
    const ok = await ensureTranscript(session)
    if (!ok) return { available: false }
    const cache = await ensureAnalysis(session)
    const payload = compactOverviewPayload(cache.payload)
    return {
      available: true,
      count: session.messages.length,
      revision: payload.revision,
      tailIds: tailIdsOf(session.messages),
      payload,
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
    const turnOffset = turnOffsetOf(session)
    const key = [
      session.revision,
      turnOffset,
      input.stepID ?? "",
      input.includeStep ? 1 : 0,
      input.headerState,
      input.headerAt ?? "",
      header?.summary.systemHash ?? "",
      header?.summary.toolsHash ?? "",
    ].join("|")
    const cached = session.browser.get(key)
    if (cached !== undefined) return cached
    const groups = buildBrowserGroups(session.messages, header, input.stepID, input.includeStep, turnOffset)
    const byId = new Map<string, BrowserRow>()
    for (const group of groups) for (const row of group.rows) byId.set(row.id, row)
    const entry: BrowserCacheEntry = { key, groups, byId }
    session.browser.set(key, entry)
    if (session.browser.size > BROWSER_LIMIT) session.browser.delete(session.browser.keys().next().value as string)
    return entry
  }

  const staleAnalysisOf = (cache: AnalysisCache): SessionAnalysisPayload =>
    ({
      chunked: true,
      stale: true,
      key: cache.key,
      revision: cache.payload.revision,
      priceVersion: cache.payload.priceVersion,
    }) as unknown as SessionAnalysisPayload

  const analyze = async (input: AnalysisRequest): Promise<SessionAnalysisPayload> => {
    const session = sessionOf(input.sessionID)
    const part = input.part
    const snapshotPart: AnalysisPartName | undefined =
      part === "messageIds" || part === "steps" || part === "tokenSteps" || part === "stepTiming" ? part : undefined
    if (input.key !== undefined && snapshotPart !== undefined) {
      // Keep an in-flight chunk transfer on the snapshot its core was built from, even while a
      // running session advances and triggers newer analyses.
      const snapshot = session.analysisSnapshots?.get(input.key)
      if (snapshot !== undefined) {
        const chunk = chunkRows(snapshot.key, snapshot.revision, snapshotPart, snapshot.parts[snapshotPart], input.offset, input.limit, 1024)
        return { ...chunk, priceVersion: snapshot.priceVersion } as unknown as SessionAnalysisPayload
      }
    }
    if (typeof input.workspace === "string") session.workspace = input.workspace
    const children = costChildren(input.children)
    session.children = children
    session.childrenKey = costChildrenKey(children)
    const cache = await ensureAnalysis(session)
    const payload = cache.payload
    if (part === "patch") {
      const base = input.key === undefined ? undefined : session.analysisSnapshots?.get(input.key)
      if (base !== undefined && analysisInputsKeyOf(base.key) === analysisInputsKeyOf(cache.key)) {
        const changedAt = firstChangedMessageOf(base, session.messages)
        const positions = new Map<string, number>()
        for (let index = 0; index < base.parts.messageIds.length; index++) {
          positions.set(base.parts.messageIds[index] as string, index)
        }
        const ranges = {
          messageIds: analysisPatchFrom(changedAt, base.parts.messageIds.length, payload.messageIds.length),
          steps: analysisPatchFrom(
            changedRowFrom(base.parts.steps, positions, changedAt),
            base.parts.steps.length,
            payload.steps.length,
          ),
          tokenSteps: analysisPatchFrom(
            changedRowFrom(base.parts.tokenSteps, positions, changedAt),
            base.parts.tokenSteps.length,
            payload.tokenSteps.length,
          ),
          stepTiming: analysisPatchFrom(
            changedRowFrom(base.parts.stepTiming, positions, changedAt),
            base.parts.stepTiming.length,
            payload.stepTiming.length,
          ),
        }
        if (Math.min(ranges.messageIds, ranges.steps, ranges.tokenSteps, ranges.stepTiming) >= 0) {
          return {
            ...payload,
            messageIds: [],
            steps: [],
            tokenSteps: [],
            stepTiming: [],
            chunked: true,
            patch: true,
            key: cache.key,
            ranges,
          } as unknown as SessionAnalysisPayload
        }
      }
      return staleAnalysisOf(cache)
    }
    if (part === undefined) return payload
    // RPC outputs are untyped at the boundary; the GUI narrows chunks by the `chunked` marker.
    if (input.key !== undefined && input.key !== cache.key) return staleAnalysisOf(cache)
    if (part === "core") {
      return { ...payload, steps: [], tokenSteps: [], stepTiming: [], chunked: true, key: cache.key } as unknown as SessionAnalysisPayload
    }
    const source: readonly unknown[] | undefined =
      part === "steps" ? payload.steps : part === "tokenSteps" ? payload.tokenSteps : part === "stepTiming" ? payload.stepTiming : part === "messageIds" ? payload.messageIds : undefined
    if (source === undefined) return payload
    const chunk = chunkRows(cache.key, payload.revision, part, source, input.offset, input.limit, 1024)
    return { ...chunk, priceVersion: payload.priceVersion } as unknown as SessionAnalysisPayload
  }

  const scanOf = async (session: StoredSession, recentInput?: number): Promise<AnalysisToolScan> => {
    const cache = await ensureAnalysis(session)
    const recent = recentInput === undefined ? 0 : Math.max(1, Math.floor(recentInput))
    if (recent > 0 && session.messages.length > recent) {
      // A small newest-messages window keeps the early Details preview out of the GUI heap budget;
      // grouping and summaries still run here on the host.
      const cached = session.recentToolScan
      if (cached !== undefined && cached.key === cache.key && cached.recent === recent) return cached.scan
      const workspace = session.workspace === "" ? undefined : session.workspace
      const raw = buildToolScan(session.messages.slice(-recent), workspace)
      const commands = raw.commands.map((command) => ({ ...command, output: "" }))
      const built: AnalysisToolScan = {
        revision: session.revision,
        commands,
        files: groupFileOps(raw.files, workspace),
        commandSummary: summarizeCommands(commands),
      }
      const scan = jsonSafe(built)
      session.recentToolScan = { key: cache.key, recent, scan }
      return scan
    }
    return cache.toolScan
  }

  const cutoffOf = (session: StoredSession, stepID: string | undefined): number | undefined => {
    if (typeof stepID !== "string" || stepID === "") return undefined
    return session.indexById.get(stepID)
  }

  const scopeFiles = (session: StoredSession, files: readonly FileRow[], cutoff: number | undefined): readonly FileRow[] => {
    if (cutoff === undefined) return files
    const scoped: FileRow[] = []
    for (const row of files) {
      const ops = row.ops.filter((op) => Number(session.indexById.get(op.messageID)) <= cutoff)
      if (ops.length === 0) continue
      let reads = 0
      let writes = 0
      let searches = 0
      let additions = 0
      let deletions = 0
      let latestAt = 0
      for (const op of ops) {
        if (op.kind === "read") reads += 1
        else if (op.kind === "write") writes += 1
        else searches += 1
        additions += op.additions
        deletions += op.deletions
        latestAt = Math.max(latestAt, op.at)
      }
      scoped.push({
        path: row.path,
        reads,
        writes,
        searches,
        additions,
        deletions,
        opsCount: ops.length,
        lines: additions + deletions,
        latestAt,
        ops,
      })
    }
    return scoped
  }

  const toolScan = async (input: ToolScanRequest): Promise<AnalysisToolScan> => {
    const session = sessionOf(input.sessionID)
    if (typeof input.workspace === "string") session.workspace = input.workspace
    const scan = await scanOf(session, input.recent)
    if (input.part === undefined) return scan
    const key = (session.analysis as AnalysisCache).key
    if (input.key !== undefined && input.key !== key) {
      return { chunked: true, stale: true, key, revision: scan.revision } as unknown as AnalysisToolScan
    }
    if (input.part === "core") {
      return {
        chunked: true,
        key,
        revision: scan.revision,
        commands: [],
        files: [],
        commandSummary: scan.commandSummary,
      } as unknown as AnalysisToolScan
    }
    const source: readonly unknown[] | undefined = input.part === "commands" ? scan.commands : input.part === "files" ? scan.files : undefined
    if (source === undefined) return scan
    return chunkRows(key, scan.revision, input.part, source, input.offset, input.limit, 1024) as unknown as AnalysisToolScan
  }

  const fileList = async (input: FileListRequest): Promise<FileListResponse> => {
    const session = sessionOf(input.sessionID)
    if (typeof input.workspace === "string") session.workspace = input.workspace
    const scan = await scanOf(session, input.recent)
    const scoped = scopeFiles(session, scan.files, cutoffOf(session, input.stepID))
    const slice = fileListSlice(scoped, {
      query: input.query,
      filter: input.filter,
      sort: input.sort,
      offset: input.offset,
      limit: input.limit,
    })
    return jsonSafe({
      revision: scan.revision,
      groupCount: slice.groupCount,
      kindCounts: slice.kindCounts,
      total: slice.total,
      added: slice.added,
      removed: slice.removed,
      offset: slice.offset,
      // Row stats and latestAt are precomputed; expanded rows fetch their ops on demand.
      rows: slice.rows.map((row) => ({ ...row, ops: [] })),
    })
  }

  const fileOps = async (input: FileOpsRequest): Promise<FileOpsResponse> => {
    const session = sessionOf(input.sessionID)
    if (typeof input.workspace === "string") session.workspace = input.workspace
    const scan = await scanOf(session, input.recent)
    const row = scan.files.find((file) => file.path === input.path)
    const cutoff = cutoffOf(session, input.stepID)
    const ops =
      row === undefined
        ? []
        : cutoff === undefined
          ? row.ops
          : row.ops.filter((op) => Number(session.indexById.get(op.messageID)) <= cutoff)
    const page = pageOf(ops, input.offset, input.limit)
    return jsonSafe({ revision: scan.revision, total: page.total, offset: page.offset, rows: page.rows })
  }

  const commandList = async (input: CommandListRequest): Promise<CommandListResponse> => {
    const session = sessionOf(input.sessionID)
    if (typeof input.workspace === "string") session.workspace = input.workspace
    const scan = await scanOf(session, input.recent)
    const cutoff = cutoffOf(session, input.stepID)
    const commands =
      cutoff === undefined
        ? scan.commands
        : scan.commands.filter((row) => Number(session.indexById.get(row.messageID)) <= cutoff)
    const summary = cutoff === undefined && scan.commandSummary !== undefined ? scan.commandSummary : summarizeCommands(commands)
    const slice = commandListSlice(
      commands,
      {
        filter: input.filter,
        sort: input.sort,
        query: input.query,
        program: input.program,
        offset: input.offset,
        limit: input.limit,
      },
      summary,
    )
    return jsonSafe({
      revision: scan.revision,
      summary: slice.summary,
      counts: slice.counts,
      total: slice.total,
      offset: slice.offset,
      rows: slice.rows,
      ...(slice.effectiveProgram === undefined ? {} : { effectiveProgram: slice.effectiveProgram }),
    })
  }

  const browser = async (input: BrowserRequest): Promise<BrowserResponse> => {
    const session = sessionOf(input.sessionID)
    const entry = await browserEntry(session, input)
    const paged =
      input.offset !== undefined || input.limit !== undefined || input.focus !== undefined || input.sort !== undefined
    if (paged) {
      const page = browserPageOf(entry.groups, {
        flat: input.flat,
        openCategory: input.openCategory,
        query: input.query,
        focus: input.focus,
        sort: input.sort,
        offset: input.offset,
        limit: input.limit,
      })
      const stripped: BrowserPage = {
        ...page,
        entries: page.entries.map((item) => ({ ...item, row: stripBrowserRow(item.row) })),
      }
      // Unopened groups carry only metadata; the page rows cross separately from the group totals.
      return jsonSafe({
        groups: entry.groups.map((group) => ({
          key: group.key,
          tokens: group.tokens,
          count: group.rows.length,
          rows: [],
        })),
        page: stripped,
      })
    }
    // Unopened groups carry only metadata: a long session's full row list is megabytes.
    const includeRows = input.flat === true
    const groups = entry.groups.map((group) => ({
      key: group.key,
      tokens: group.tokens,
      count: group.rows.length,
      rows: includeRows || group.key === input.openCategory ? group.rows.map(stripBrowserRow) : [],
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

  const fleetDetail = async (input: FleetDetailRequest): Promise<FleetDetailResponse> => {
    const session = sessionOf(input.sessionID)
    const versions = await deps.headers.versionsOf(session.id)
    const key = `${session.revision}|${headersKeyOf(versions)}|${deps.priceVersion()}`
    let detail = session.fleetDetail?.key === key ? session.fleetDetail.detail : undefined
    if (detail === undefined) {
      detail = fleetDetailOf(session.messages, versions, deps.priceBook())
      session.fleetDetail = { key, detail }
    }
    if (input.offset === undefined && input.limit === undefined) return jsonSafe({ detail })
    // The inspector shows newest messages first; only the requested page crosses the RPC boundary.
    const newestFirst = detail.rows.slice().reverse()
    const bounds = pageBounds(newestFirst.length, input.offset, input.limit, 50)
    return jsonSafe({
      detail: {
        ...detail,
        rows: newestFirst.slice(bounds.offset, bounds.offset + bounds.limit),
        rowCount: detail.rows.length,
        offset: bounds.offset,
      },
    })
  }

  return { ingest, hydrate, overview, analyze, toolScan, fileList, fileOps, commandList, browser, browserDetail, brief, commandOutput, fleet, fleetDetail }
}

export type AnalysisStore = ReturnType<typeof createAnalysisStore>
