import { fetchConfig, type ApiScope } from "./api.ts"
import type { BaseData } from "./base.ts"
import { buildBrowserModel, type BrowserViewData } from "./browser.ts"
import { type FleetViewData } from "./fleet.ts"
import { buildTimingModel } from "./timing.ts"
import { buildTrendModel } from "./trend.ts"
import { compactionTrigger, type BrowserGroup, type BrowserRow, type CommandRow, type EventRow, type StepBrief, type StepRow, type TokenStepRow, type TokenTurnRow } from "../shared/report.ts"
import type { HostInfo } from "../shared/host.ts"
import type { FleetDelegation, FleetHead, FleetNode, FleetTimeline } from "../shared/fleet.ts"
import { LIST_PAGE, MESSAGE_PAGE } from "./paging.ts"
import { panelMemoryOf, previewableFile, type FileFilterKind, type FileSortKind, type PanelMemory, type PanelUiState, type PanelView } from "./panelSupport.ts"
import type { Editor, ServerService, ServerEvent, WindowContext } from "./rune.ts"

export type EditorName = "browserQuery" | "browserRowQuery" | "fileQuery" | "commandQuery"

export interface StoreHost {
  readonly ctx: WindowContext
  readonly server: ServerService
  readonly changed: { Version(): number; Fire(): void }
  readonly hostInfo?: HostInfo
  readonly hostProbeFailed: boolean
  t(key: string, args?: Record<string, any>): string
  editor(name: EditorName): Editor
  syncEditor(name: EditorName, value: string): void
  activeStoreId(): string | undefined
  fire(): void
  rpc(method: string, input: Record<string, any>): Promise<any>
  linkExists(href: string, sessionId: string): boolean
  openLink(href: string, sessionId: string): boolean
  openExternal(uri: string): void
  toast(spec: Record<string, unknown>): void
  openTab(server: string | undefined, sessionId: string): void
  clearLinkChecks(): void
  rpcId: string
}

export type TrendViewData = ReturnType<typeof buildTrendModel> & { trendBrief?: StepBrief }
export type TimingViewData = ReturnType<typeof buildTimingModel>

interface FleetDTO {
  nodes: FleetNode[]
  edges: any[]
  rootID: string
  solo: boolean
  layout: FleetViewData["fleetLayout"]
  summary: FleetViewData["fleetSummary"]
  timeline: FleetTimeline
  activeOf: Record<string, number>
  categories: any[]
  inspected: FleetNode | null
  inspectedDetail: any | null
  incoming: Record<string, { parent: FleetNode; delegation: FleetDelegation }>
  delegations: Record<string, FleetDelegation[]>
  heads: Record<string, FleetHead>
  limits: Record<string, number | undefined>
  chain?: string[]
  lit?: string[]
  hues: Record<string, string>
  running: boolean
}

function decodeBase(dto: any, configCompaction: { auto?: boolean; buffer?: string | number } | undefined): BaseData {
  const base = {
    ...dto,
    stepsByID: new Map<string, StepRow>((dto.steps ?? []).map((step: StepRow) => [step.id, step])),
    turnStepCounts: new Map<number, number>(Object.entries(dto.turnStepCounts ?? {}).map(([key, value]) => [Number(key), value as number])),
    stepStampByID: new Map<string, { turn: number; step: number }>(Object.entries(dto.stepStampByID ?? {})),
    messageOrder: new Map<string, number>(Object.entries(dto.messageOrder ?? {}).map(([key, value]) => [key, value as number])),
    fleetHues: new Map<string, string>(Object.entries(dto.fleetHues ?? {})),
  } as unknown as BaseData
  const trigger = compactionTrigger(base.limit, configCompaction)
  const triggerPct = trigger !== undefined && base.limit !== undefined && base.limit > 0 ? (trigger.at / base.limit) * 100 : undefined
  return { ...base, trigger, triggerPct }
}

function fleetAdapter(dto: FleetDTO): FleetViewData {
  const nodes = dto.nodes ?? []
  const forest = { nodes, edges: dto.edges ?? [], rootID: dto.rootID ?? "", solo: dto.solo }
  const byID = new Map(nodes.map((node) => [node.id, node]))
  return {
    fleetForest: forest,
    fleet: forest,
    fleetByID: byID,
    fleetCurrent: nodes.find((node) => node.isCurrent) ?? nodes[0],
    fleetInspected: dto.inspected ?? undefined,
    fleetLayout: dto.layout,
    fleetLit: dto.lit === undefined ? undefined : new Set(dto.lit),
    fleetLimitOf: (node: FleetNode) => dto.limits?.[node.id],
    fleetRunning: dto.running,
    fleetHues: new Map(Object.entries(dto.hues ?? {})),
    fleetHeads: new Map(Object.entries(dto.heads ?? {})),
    fleetInspectedDetail: dto.inspectedDetail ?? undefined,
    fleetDelegations: new Map(Object.entries(dto.delegations ?? {})),
    fleetIncoming: new Map(Object.entries(dto.incoming ?? {})),
    fleetChain: dto.chain === undefined ? undefined : new Set(dto.chain),
    fleetTimeline: dto.timeline,
    fleetActiveOf: new Map(Object.entries(dto.activeOf ?? {})),
    fleetSummary: dto.summary,
    fleetCategories: dto.categories ?? [],
  } as unknown as FleetViewData
}

export class SessionStore {
  readonly sessionId: string
  readonly directory: string
  readonly serverKey?: string
  readonly host: StoreHost
  readonly memory: PanelMemory
  readonly ui: PanelUiState
  view: PanelView

  statuses = new Map<string, string>()
  configCompaction?: { auto?: boolean; buffer?: string | number }
  loading = true
  loadingHistory = false
  dataVersion = 0
  private versionCounter = 0
  private base?: BaseData
  private started = false
  private disposed = false
  private reportPending = false
  private reportQueued = false
  private reportTimer: any
  private fleetNowTimer: any
  fleetNow = Date.now()
  fleetStageWidth = 420
  fleetPinned?: string
  fleetFocus?: string
  fleetHover?: string
  fleetMode: "timeline" | "tree" = "timeline"
  fleetTimelineFit: "adaptive" | "overview" = "adaptive"
  fleetTimelineZoom = 1
  fleetTimelinePan = 0

  selected?: string
  granularity: "step" | "turn" = "step"
  browserLive = true
  browserOpen?: any
  browserFlat = false
  browserAll = false
  browserDelta: "off" | "step" | "turn" = "off"
  browserFocus?: string
  toolSort: "size" | "calls" | "name" = "size"
  fileFilter: FileFilterKind = "all"
  fileSort: FileSortKind = "count"
  fileOpen?: string
  commandFilter: "all" | "failed" | "slow" | "background" = "all"
  commandSort: "latest" | "slowest" = "latest"
  commandProgram?: string
  commandOpen?: string
  trendMode: "total" | "delta" = "total"
  eventKinds: any[] = []
  trendDuration = true
  trendOverview = false
  trendAdaptive = true
  trendZoom = 1
  trendPan = 0
  timingGranularity: "step" | "turn" = "step"
  timingAdaptive = true
  timingOverview = false
  timingZoom = 1
  timingPan = 0
  eventLimit = LIST_PAGE
  fileLimit = LIST_PAGE
  fileOpsLimit = LIST_PAGE
  commandLimit = LIST_PAGE
  childrenLimit = LIST_PAGE

  trendHover?: string
  trendPreview?: string
  timingHover?: string
  milestoneFilter = new Set<any>()
  browserExpanded = new Set<string>()
  richModes = new Map<string, "raw" | "md" | "json">()
  commandExpanded = new Set<string>()
  fileExpanded = new Set<string>()
  inspectorExpanded = false
  inspectorExpandedRows = new Set<string>()
  inspectorMessagesLimit = MESSAGE_PAGE
  inspectorDelegationsLimit = MESSAGE_PAGE
  inspectorNodeId?: string

  private trendPreviewTimer: any
  private browserCache = new Map<string, { groups: BrowserGroup[]; deltaGroups?: BrowserGroup[]; headerState: string; headerError?: string }>()
  private browserPending = new Set<string>()
  private rowDetailCache = new Map<string, BrowserRow | null>()
  private rowDetailPending = new Set<string>()
  private briefCache = new Map<string, StepBrief>()
  private briefPending = new Set<string>()
  private commandDetailCache = new Map<string, CommandRow | null>()
  private commandDetailPending = new Set<string>()
  private fleetCache = new Map<string, FleetViewData>()
  private fleetPending = new Set<string>()
  private lastFleet?: FleetViewData
  private fileChecks = new Map<string, boolean>()

  constructor(host: StoreHost, sessionId: string, directory: string, serverKey?: string) {
    this.host = host
    this.sessionId = sessionId
    this.directory = directory
    this.serverKey = serverKey
    this.memory = panelMemoryOf(sessionId)
    this.view = this.memory.view
    this.ui = this.memory.ui
    const state = this.memory.ui
    this.selected = state.selected
    this.granularity = state.granularity
    this.browserLive = state.browserLive
    this.browserOpen = state.browserOpen
    this.browserFlat = state.browserFlat
    this.browserAll = state.browserAll
    this.browserDelta = state.browserDelta
    this.browserFocus = state.browserFocus
    this.toolSort = state.toolSort
    this.fileFilter = state.fileFilter
    this.fileSort = state.fileSort
    this.fileOpen = state.fileOpen
    this.commandFilter = state.commandFilter as any
    this.commandSort = state.commandSort as any
    this.commandProgram = state.commandProgram
    this.commandOpen = state.commandOpen
    this.trendMode = state.trendMode
    this.eventKinds = [...state.eventKinds]
    this.trendDuration = state.trendDuration
    this.trendOverview = state.trendOverview
    this.trendAdaptive = state.trendAdaptive
    this.timingGranularity = state.timingGranularity
    this.timingAdaptive = state.timingAdaptive
    this.timingOverview = state.timingOverview
    this.fleetPinned = state.fleetPinned
    this.fleetMode = state.fleetMode
    this.fleetTimelineFit = state.fleetTimelineFit
    this.eventLimit = state.eventLimit ?? LIST_PAGE
    this.fileLimit = state.fileLimit ?? LIST_PAGE
    this.fileOpsLimit = state.fileOpsLimit ?? LIST_PAGE
    this.commandLimit = state.commandLimit ?? LIST_PAGE
    this.childrenLimit = state.childrenLimit ?? LIST_PAGE
  }

  scope(directory = this.directory): ApiScope {
    return { server: this.host.server, serverKey: this.serverKey, directory }
  }

  t(key: string, args?: Record<string, any>): string {
    return this.host.t(key, args)
  }

  query(field: EditorName): string {
    return String((this.ui as any)[field] ?? "")
  }

  private persist(): void {
    this.memory.view = this.view
    this.ui.selected = this.selected
    this.ui.granularity = this.granularity
    this.ui.browserLive = this.browserLive
    this.ui.browserOpen = this.browserOpen
    this.ui.browserQuery = this.query("browserQuery")
    this.ui.browserRowQuery = this.query("browserRowQuery")
    this.ui.browserFlat = this.browserFlat
    this.ui.browserAll = this.browserAll
    this.ui.browserDelta = this.browserDelta
    this.ui.browserFocus = this.browserFocus
    this.ui.toolSort = this.toolSort
    this.ui.fileFilter = this.fileFilter
    this.ui.fileSort = this.fileSort
    this.ui.fileQuery = this.query("fileQuery")
    this.ui.fileOpen = this.fileOpen
    this.ui.commandFilter = this.commandFilter
    this.ui.commandSort = this.commandSort
    this.ui.commandQuery = this.query("commandQuery")
    this.ui.commandProgram = this.commandProgram
    this.ui.commandOpen = this.commandOpen
    this.ui.trendMode = this.trendMode
    this.ui.eventKinds = [...this.eventKinds]
    this.ui.trendDuration = this.trendDuration
    this.ui.trendOverview = this.trendOverview
    this.ui.trendAdaptive = this.trendAdaptive
    this.ui.timingGranularity = this.timingGranularity
    this.ui.timingAdaptive = this.timingAdaptive
    this.ui.timingOverview = this.timingOverview
    this.ui.fleetPinned = this.fleetPinned
    this.ui.fleetMode = this.fleetMode
    this.ui.fleetTimelineFit = this.fleetTimelineFit
    this.ui.eventLimit = this.eventLimit
    this.ui.fileLimit = this.fileLimit
    this.ui.fileOpsLimit = this.fileOpsLimit
    this.ui.commandLimit = this.commandLimit
    this.ui.childrenLimit = this.childrenLimit
  }

  fire(): void {
    this.persist()
    this.host.fire()
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    task.spawn(async () => {
      await this.loadConfig().catch(() => {})
      this.requestReport()
    })
  }

  loadConfig(): Promise<void> {
    return fetchConfig(this.scope())
      .then((entries) => {
        const merged = entries
          .filter((entry: any) => entry && entry.type === "document")
          .reduce((acc: { auto?: boolean; buffer?: string | number }, entry: any) => ({ ...acc, ...(entry.info?.compaction ?? {}) }), {})
        this.configCompaction = merged
        if (this.base !== undefined) this.base = decodeBase(this.base, this.configCompaction)
        this.fire()
      })
      .catch(() => {
        this.configCompaction = undefined
      })
  }

  private requestReport(): void {
    if (this.disposed) return
    if (this.reportPending) {
      this.reportQueued = true
      return
    }
    this.reportPending = true
    const version = ++this.versionCounter
    task.spawn(async () => {
      try {
        const dto = await this.host.rpc("report", { sessionID: this.sessionId, directory: this.directory, version })
        if (this.disposed) return
        this.dataVersion = version
        this.base = decodeBase(dto, this.configCompaction)
        this.statuses = new Map(Object.entries(dto.statuses ?? {}))
        this.loading = false
        this.loadingHistory = false
        this.browserCache.clear()
        this.rowDetailCache.clear()
        this.briefCache.clear()
        this.commandDetailCache.clear()
        this.fleetCache.clear()
        this.lastFleet = undefined
      } catch {
        if (this.base === undefined) this.loading = false
      } finally {
        this.reportPending = false
        if (this.reportQueued) {
          this.reportQueued = false
          this.requestReport()
        } else {
          this.fire()
        }
      }
    })
  }

  private scheduleReport(): void {
    if (this.disposed) return
    if (this.reportTimer !== undefined) return
    this.reportTimer = setTimeout(() => {
      this.reportTimer = undefined
      this.requestReport()
    }, 250)
  }

  refresh(): void {
    this.host.clearLinkChecks()
    this.fileChecks.clear()
    this.browserCache.clear()
    this.briefCache.clear()
    this.commandDetailCache.clear()
    this.rowDetailCache.clear()
    this.fleetCache.clear()
    this.lastFleet = undefined
    this.requestReport()
    task.spawn(() => this.loadConfig().catch(() => {}))
  }

  syncBeforeRender(): void {
    this.start()
  }

  getBase(): BaseData | undefined {
    return this.base
  }

  selectedID(base: BaseData): string | undefined {
    return this.selected ?? base.latest?.id
  }

  selectedStep(base: BaseData): StepRow | undefined {
    const id = this.selectedID(base)
    return id === undefined ? undefined : base.stepsByID.get(id)
  }

  trendPreviewStep(base: BaseData): StepRow | undefined {
    return this.trendPreview === undefined ? undefined : base.stepsByID.get(this.trendPreview)
  }

  browserStep(base: BaseData): StepRow | undefined {
    return this.trendPreviewStep(base) ?? (this.browserLive ? undefined : this.selectedStep(base))
  }

  stepScopeLabel(base: BaseData): string | undefined {
    const step = this.browserStep(base)
    return step === undefined ? undefined : `T${step.turn} S${step.step}`
  }

  headerTime(base: BaseData): number | undefined {
    const preview = this.trendPreviewStep(base)
    if (preview !== undefined) return preview.at
    if (this.view === "overview") return base.latestDone?.at
    if (this.view === "browser" && this.browserLive) return base.latest?.at
    return this.selectedStep(base)?.at
  }

  trendModel(base: BaseData): TrendViewData {
    const model = buildTrendModel({
      t: (key, params) => this.t(key, params),
      view: this.view,
      granularity: this.granularity,
      browserFlat: this.browserFlat,
      browserOpen: this.browserOpen,
      selected: this.selected,
      selectedStep: this.selectedStep(base),
      tokenSteps: base.tokenSteps,
      tokenTurns: base.tokenTurns,
      turnStepCounts: base.turnStepCounts,
      steps: base.steps,
      events: base.events,
      trendMode: this.trendMode,
      trendHover: this.trendHover,
      adaptive: this.trendAdaptive,
    })
    return { ...model, trendBrief: this.briefFor(base, model.trendActive?.id) }
  }

  timingModel(base: BaseData): TimingViewData {
    return buildTimingModel({
      t: (key, params) => this.t(key, params),
      view: this.view,
      stepTiming: base.stepTiming,
      turnTiming: base.turnTiming,
      granularity: this.timingGranularity,
      hover: this.timingHover,
      selectedStep: this.selectedStep(base),
    })
  }

  private browserContext(base: BaseData) {
    const previewStep = this.trendPreviewStep(base)
    const browserStep = this.browserStep(base)
    const live = this.browserLive && this.trendPreview === undefined
    const at = this.headerTime(base)
    const selectedStep = this.selectedStep(base)
    let deltaBaseStepID: string | undefined
    if (this.browserDelta !== "off" && !live && browserStep !== undefined) {
      const index = base.steps.findIndex((row) => row.id === browserStep.id)
      if (index > 0) {
        if (this.browserDelta === "step") deltaBaseStepID = base.steps[index - 1].id
        else {
          for (let i = index - 1; i >= 0; i--) {
            if (base.steps[i].turn < browserStep.turn) {
              deltaBaseStepID = base.steps[i].id
              break
            }
          }
        }
      }
    }
    const stepID = live ? undefined : browserStep?.id
    const key = `${this.dataVersion}|${stepID ?? "live"}|${live ? 1 : 0}|${at ?? ""}|${deltaBaseStepID ?? ""}`
    return { previewStep, browserStep, live, at, selectedStep, deltaBaseStepID, stepID, key }
  }

  private ensureBrowser(base: BaseData): string {
    const context = this.browserContext(base)
    if (this.browserCache.has(context.key) || this.browserPending.has(context.key)) return context.key
    this.browserPending.add(context.key)
    const version = this.dataVersion
    task.spawn(async () => {
      try {
        const result = await this.host.rpc("browser", {
          sessionID: this.sessionId,
          directory: this.directory,
          version,
          stepID: context.stepID ?? null,
          live: context.live,
          at: context.at ?? null,
          deltaBaseStepID: context.deltaBaseStepID ?? null,
        })
        if (this.dataVersion === version) {
          this.browserCache.set(context.key, {
            groups: result?.groups ?? [],
            deltaGroups: result?.deltaGroups,
            headerState: String(result?.headerState ?? "none"),
            headerError: typeof result?.headerError === "string" ? result.headerError : undefined,
          })
          if (this.browserCache.size > 8) this.browserCache.delete(this.browserCache.keys().next().value as string)
        }
      } catch {
        if (this.dataVersion === version) {
          this.browserCache.set(context.key, { groups: [], headerState: "error", headerError: "request failed" })
        }
      } finally {
        this.browserPending.delete(context.key)
        this.fire()
      }
    })
    return context.key
  }

  browserModel(base: BaseData): BrowserViewData {
    const context = this.browserContext(base)
    const key = this.ensureBrowser(base)
    const cached = this.browserCache.get(key)
    return buildBrowserModel({
      view: this.view,
      browserStep: context.browserStep,
      browserLive: this.browserLive,
      trendPreview: this.trendPreview,
      trendPreviewStep: context.previewStep,
      groups: cached?.groups ?? [],
      deltaGroups: cached?.deltaGroups,
      browserDelta: this.browserDelta,
      latestDone: base.latestDone,
      selectedStep: context.selectedStep,
      browserOpen: this.browserOpen,
      browserAll: this.browserAll,
      browserFlat: this.browserFlat,
      browserRowQuery: this.query("browserRowQuery"),
      browserQuery: this.query("browserQuery"),
      toolSort: this.toolSort,
    })
  }

  browserHeaderState(base: BaseData): { state: string; error?: string } {
    const context = this.browserContext(base)
    const cached = this.browserCache.get(context.key)
    if (cached === undefined) return { state: context.at === undefined ? "none" : "loading" }
    return { state: cached.headerState, error: cached.headerError }
  }

  browserRowDetail(base: BaseData, rowID: string): BrowserRow | null | undefined {
    const context = this.browserContext(base)
    const key = `${context.key}|${rowID}`
    const cached = this.rowDetailCache.get(key)
    if (cached !== undefined) return cached
    if (this.rowDetailPending.has(key)) return undefined
    this.rowDetailPending.add(key)
    const version = this.dataVersion
    task.spawn(async () => {
      try {
        const result = await this.host.rpc("browserRow", {
          sessionID: this.sessionId,
          directory: this.directory,
          version,
          stepID: context.stepID ?? null,
          live: context.live,
          at: context.at ?? null,
          rowID,
        })
        if (this.dataVersion === version) {
          this.rowDetailCache.set(key, result?.row ?? null)
          if (this.rowDetailCache.size > 32) this.rowDetailCache.delete(this.rowDetailCache.keys().next().value as string)
        }
      } catch {
        if (this.dataVersion === version) this.rowDetailCache.set(key, null)
      } finally {
        this.rowDetailPending.delete(key)
        this.fire()
      }
    })
    return undefined
  }

  briefFor(base: BaseData, stepID: string | undefined): StepBrief | undefined {
    if (stepID === undefined) return undefined
    const key = `${this.dataVersion}|${stepID}`
    const cached = this.briefCache.get(key)
    if (cached !== undefined) return cached
    if (this.briefPending.has(key)) return undefined
    this.briefPending.add(key)
    const version = this.dataVersion
    task.spawn(async () => {
      try {
        const result = await this.host.rpc("brief", { sessionID: this.sessionId, directory: this.directory, version, stepID })
        if (this.dataVersion === version) {
          this.briefCache.set(key, result ?? { inputs: [], response: [] })
          if (this.briefCache.size > 64) this.briefCache.delete(this.briefCache.keys().next().value as string)
        }
      } catch {
        if (this.dataVersion === version) this.briefCache.set(key, { inputs: [], response: [] })
      } finally {
        this.briefPending.delete(key)
        this.fire()
      }
    })
    void base
    return undefined
  }

  commandDetail(base: BaseData, rowID: string): CommandRow | null | undefined {
    const key = `${this.dataVersion}|${rowID}`
    const cached = this.commandDetailCache.get(key)
    if (cached !== undefined) return cached
    if (this.commandDetailPending.has(key)) return undefined
    this.commandDetailPending.add(key)
    const version = this.dataVersion
    task.spawn(async () => {
      try {
        const result = await this.host.rpc("commandDetail", { sessionID: this.sessionId, directory: this.directory, version, rowID })
        if (this.dataVersion === version) {
          this.commandDetailCache.set(key, result?.row ?? null)
          if (this.commandDetailCache.size > 64) this.commandDetailCache.delete(this.commandDetailCache.keys().next().value as string)
        }
      } catch {
        if (this.dataVersion === version) this.commandDetailCache.set(key, null)
      } finally {
        this.commandDetailPending.delete(key)
        this.fire()
      }
    })
    void base
    return undefined
  }

  fleetModel(base: BaseData, stageWidth?: number): FleetViewData | undefined {
    const width = stageWidth ?? this.fleetStageWidth
    const key = `${this.dataVersion}|${this.fleetPinned ?? ""}|${this.fleetHover ?? ""}|${this.fleetNow}|${Math.round(width)}`
    const cached = this.fleetCache.get(key)
    if (cached !== undefined) {
      this.lastFleet = cached
      return cached
    }
    if (!this.fleetPending.has(key)) {
      this.fleetPending.add(key)
      const version = this.dataVersion
      const pinned = this.fleetPinned
      const hover = this.fleetHover
      const now = this.fleetNow
      task.spawn(async () => {
        try {
          const dto = await this.host.rpc("fleet", {
            sessionID: this.sessionId,
            directory: this.directory,
            version,
            pinned: pinned ?? null,
            hover: hover ?? null,
            now,
            stageWidth: width,
          })
          if (this.dataVersion === version) {
            const model = fleetAdapter(dto)
            this.fleetCache.set(key, model)
            if (this.fleetCache.size > 6) this.fleetCache.delete(this.fleetCache.keys().next().value as string)
            this.lastFleet = model
            this.syncFleetTimer(model.fleetRunning)
          }
        } catch {
          // Keep the previous fleet view.
        } finally {
          this.fleetPending.delete(key)
          this.fire()
        }
      })
    }
    void base
    return this.lastFleet
  }

  private syncFleetTimer(running: boolean): void {
    if (!running) {
      if (this.fleetNowTimer !== undefined) {
        clearInterval(this.fleetNowTimer)
        this.fleetNowTimer = undefined
      }
      return
    }
    if (this.fleetNowTimer === undefined) {
      this.fleetNowTimer = setInterval(() => {
        if (this.disposed || this.view !== "fleet") return
        this.fleetNow = Date.now()
        this.fire()
      }, 15_000)
    }
  }

  clearFileChecks(): void {
    this.fileChecks.clear()
  }

  filteredEvents(): EventRow[] {
    const base = this.base
    if (base === undefined) return []
    return this.eventKinds.length === 0 || this.eventKinds.length === this.eventKinds.length && this.eventKinds.length === 8
      ? this.eventKinds.length === 0
        ? base.events
        : base.events.filter((event) => this.eventKinds.includes(event.kind))
      : base.events.filter((event) => this.eventKinds.includes(event.kind))
  }

  setTrendHover(id: string | undefined): void {
    if (this.trendHover === id) return
    this.trendHover = id
    if (this.trendPreviewTimer !== undefined) {
      clearTimeout(this.trendPreviewTimer)
      this.trendPreviewTimer = undefined
    }
    if (id === undefined) {
      this.trendPreview = undefined
      this.fire()
      return
    }
    const base = this.base
    if (base !== undefined) {
      const row = this.trendIndexOf(base, id)
      if (row !== undefined) this.timingHover = this.timingKeyForTrend(base, row)
    }
    this.trendPreviewTimer = setTimeout(() => {
      this.trendPreviewTimer = undefined
      if (this.disposed) return
      this.trendPreview = id
      this.fire()
    }, 120)
    this.fire()
  }

  private trendIndexOf(base: BaseData, id: string): TokenStepRow | TokenTurnRow | undefined {
    const rows: Array<TokenStepRow | TokenTurnRow> = this.granularity === "turn" ? base.tokenTurns : base.tokenSteps
    return rows.find((row) => row.id === id)
  }

  private timingKeyForTrend(base: BaseData, row: TokenStepRow | TokenTurnRow): string | undefined {
    if (this.timingGranularity === "turn") return `turn:${row.turn}`
    if ("step" in row) return base.stepTiming.find((entry) => entry.turn === row.turn && entry.step === row.step)?.id
    return row.id
  }

  setTimingHover(key: string | undefined): void {
    if (this.timingHover === key) return
    this.timingHover = key
    const base = this.base
    if (key !== undefined && base !== undefined) {
      const rows = this.timingGranularity === "turn" ? base.turnTiming : base.stepTiming
      const row = rows.find((entry) => ("id" in entry ? entry.id : `turn:${entry.turn}`) === key)
      if (row !== undefined) {
        const trendID =
          this.granularity === "turn"
            ? base.tokenTurns.find((entry) => entry.turn === row.turn)?.id
            : "id" in row
              ? row.id
              : base.tokenTurns.find((entry) => entry.turn === row.turn)?.id
        this.trendHover = trendID
      }
    }
    this.fire()
  }

  hoverTrendRow(id: string | undefined): void {
    this.setTrendHover(id)
  }

  hoverTimingRow(key: string | undefined): void {
    this.setTimingHover(key)
  }

  selectStep(id: string | undefined): void {
    this.browserLive = id === undefined
    this.selected = id
    this.fire()
  }

  setQuery(field: EditorName, value: string): void {
    if (field === "commandQuery") this.commandProgram = undefined
    ;(this.ui as any)[field] = value
    this.host.syncEditor(field, value)
    this.fire()
  }

  applyEditorValue(field: EditorName, value: string): void {
    if (this.query(field) === value) return
    if (field === "commandQuery") this.commandProgram = undefined
    ;(this.ui as any)[field] = value
    this.fire()
  }

  clearRowQuery(): void {
    this.ui.browserRowQuery = ""
    this.host.syncEditor("browserRowQuery", "")
  }

  setView(view: PanelView): void {
    if (this.view === view) return
    this.view = view
    this.trendHover = undefined
    this.timingHover = undefined
    this.trendPreview = undefined
    this.fleetHover = undefined
    if (view !== "fleet" && this.fleetNowTimer !== undefined) {
      clearInterval(this.fleetNowTimer)
      this.fleetNowTimer = undefined
    }
    this.fire()
  }

  setGranularity(value: "step" | "turn"): void {
    this.granularity = value
    this.fire()
  }

  setTimingGranularity(value: "step" | "turn"): void {
    this.timingGranularity = value
    this.fire()
  }

  setTrendMode(mode: "total" | "delta"): void {
    this.trendMode = mode
    if (mode === "delta" && !this.trendOverview) this.trendAdaptive = true
    this.fire()
  }

  toggleEventKind(kind: any): void {
    const allKinds = 8
    if (this.eventKinds.length === allKinds) this.eventKinds = [kind]
    else if (!this.eventKinds.includes(kind)) this.eventKinds = [...this.eventKinds, kind]
    else if (this.eventKinds.length === 1) this.eventKinds = [...this.eventKinds]
    else this.eventKinds = this.eventKinds.filter((item) => item !== kind)
    this.fire()
  }

  toggleMilestoneKind(kind: any): void {
    const next = new Set(this.milestoneFilter)
    if (next.has(kind)) next.delete(kind)
    else next.add(kind)
    this.milestoneFilter = next
    this.fire()
  }

  clearMilestoneFilter(): void {
    this.milestoneFilter = new Set()
    this.fire()
  }

  toggleBrowserGroup(key: any): void {
    this.browserOpen = this.browserOpen === key ? undefined : key
    this.clearRowQuery()
    this.fire()
  }

  openBrowserGroup(key: any): void {
    this.browserOpen = key
    this.clearRowQuery()
    this.fire()
  }

  toggleFleetMode(mode: "timeline" | "tree"): void {
    this.fleetMode = mode
    this.fire()
  }

  private findStepAfter(messageID: string): StepRow | undefined {
    const base = this.base
    if (base === undefined) return undefined
    const index = base.steps.findIndex((step) => step.id === messageID)
    return index >= 0 ? base.steps[index + 1] : undefined
  }

  focusFileOp(messageID: string, query: string): void {
    const next = this.findStepAfter(messageID)
    this.browserLive = next === undefined
    this.selected = next?.id
    this.browserFlat = false
    this.browserOpen = "toolResults"
    this.ui.browserRowQuery = query
    this.host.syncEditor("browserRowQuery", query)
    this.browserFocus = undefined
    this.fire()
  }

  focusCommand(row: { messageID: string }): void {
    const next = this.findStepAfter(row.messageID)
    this.trendHover = undefined
    this.timingHover = undefined
    this.trendPreview = undefined
    this.browserLive = next === undefined
    this.selected = next?.id
    this.browserFlat = false
    this.browserOpen = "toolResults"
    this.ui.browserRowQuery = ""
    this.host.syncEditor("browserRowQuery", "")
    this.fire()
  }

  focusBrief(entry: any, stepID: string, response: boolean): void {
    const briefCategory: Record<string, any> = {
      user: "user",
      skill: "skills",
      reply: "assistant",
      reasoning: "reasoning",
      tool: "toolResults",
      compaction: "injected",
      system: "injected",
      synthetic: "injected",
    }
    const category = briefCategory[entry.kind] ?? "injected"
    if (response) {
      const next = this.findStepAfter(stepID)
      this.browserLive = next === undefined
      this.selected = next?.id
    } else {
      this.browserLive = false
      this.selected = stepID
    }
    this.browserFlat = false
    this.browserOpen = category
    const query = entry.kind === "user" || entry.kind === "reply" || entry.kind === "reasoning" ? entry.preview : entry.name
    this.ui.browserRowQuery = query
    this.host.syncEditor("browserRowQuery", query)
    this.fire()
  }

  focusEvent(event: EventRow): void {
    this.trendHover = undefined
    this.timingHover = undefined
    this.trendPreview = undefined
    this.browserFlat = false
    this.browserOpen = event.kind === "skill" ? "skills" : event.kind === "ask" || event.kind === "spawn" ? "toolResults" : "injected"
    const query = event.kind === "compaction" ? "" : String((event as any).toolName ?? event.name ?? "")
    this.ui.browserRowQuery = query
    this.host.syncEditor("browserRowQuery", query)
    this.browserLive = false
    this.selected = event.stepID
    this.browserFocus = event.id
    this.fire()
  }

  focusCompaction(row: { id: string; stepID?: string }): void {
    this.trendHover = undefined
    this.timingHover = undefined
    this.trendPreview = undefined
    this.browserFlat = false
    this.browserOpen = "injected"
    this.ui.browserRowQuery = ""
    this.host.syncEditor("browserRowQuery", "")
    if (row.stepID === undefined) {
      this.browserLive = true
      this.selected = undefined
    } else {
      this.browserLive = false
      this.selected = row.stepID
    }
    this.browserFocus = row.id
    this.fire()
  }

  fileHref(path: string): string {
    return /^([A-Za-z]:[\\/]|\\\\|\/)/.test(path)
      ? path
      : `${this.directory.replace(/[\\/]+$/, "")}/${path.replace(/^\.?[\\/]/, "")}`
  }

  previewFile(path: string): void {
    const href = this.fileHref(path)
    if (this.host.openLink(href, this.sessionId)) return
    this.host.openExternal(`file:///${href.replaceAll("\\", "/").replace(/^\/+/, "")}`)
    this.fileChecks.delete(path)
  }

  fileExists(path: string): boolean {
    if (!previewableFile(path)) return true
    const cached = this.fileChecks.get(path)
    if (cached !== undefined) return cached
    const exists = this.host.linkExists(this.fileHref(path), this.sessionId)
    this.fileChecks.set(path, exists)
    return exists
  }

  toggleBrowserRow(id: string): void {
    const key = `row:${id}`
    if (this.browserExpanded.has(key)) this.browserExpanded.delete(key)
    else this.browserExpanded.add(key)
    this.fire()
  }

  isBrowserRowOpen(id: string, focused: boolean): boolean {
    if (focused) return true
    return this.browserExpanded.has(`row:${id}`)
  }

  toggleSchemaRow(id: string): void {
    const key = `schema:${id}`
    if (this.browserExpanded.has(key)) this.browserExpanded.delete(key)
    else this.browserExpanded.add(key)
    this.fire()
  }

  isSchemaOpen(id: string): boolean {
    return this.browserExpanded.has(`schema:${id}`)
  }

  richMode(key: string): "raw" | "md" | "json" {
    return this.richModes.get(key) ?? "raw"
  }

  setRichMode(key: string, mode: "raw" | "md" | "json"): void {
    this.richModes.set(key, mode)
    this.fire()
  }

  toggleSetEntry(set: Set<string>, key: string): void {
    if (set.has(key)) set.delete(key)
    else set.add(key)
    this.fire()
  }

  onSessionEvent(event: ServerEvent): void {
    const type = event.type
    const data = event.data && typeof event.data === "object" ? event.data : {}
    const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
    const base = this.base
    let relevant = sessionID === undefined || sessionID === this.sessionId
    if (!relevant && sessionID !== undefined) {
      if (this.view === "fleet" && this.lastFleet !== undefined) {
        relevant = this.lastFleet.fleetByID.has(sessionID)
      }
      if (!relevant && type === "session.created" && data.parentID === this.sessionId) relevant = true
      if (!relevant && base !== undefined) {
        relevant = base.children.some((child) => child.id === sessionID)
      }
    }
    if (!relevant) return
    if (
      type.startsWith("session.") ||
      type === "session" ||
      sessionID === this.sessionId
    ) {
      this.scheduleReport()
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.reportTimer !== undefined) clearTimeout(this.reportTimer)
    if (this.trendPreviewTimer !== undefined) clearTimeout(this.trendPreviewTimer)
    if (this.fleetNowTimer !== undefined) clearInterval(this.fleetNowTimer)
  }
}
