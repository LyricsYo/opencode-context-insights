import type { AnalysisToolScan, FleetResponse, SessionAnalysisPayload } from "../shared/analysis.ts"
import type { Snapshot } from "../shared/estimate.ts"
import type { FleetDetail, FleetNode, FleetRow } from "../shared/fleet.ts"
import type { HeaderDetail, HeaderSummary } from "../shared/header.ts"
import type { HostInfo } from "../shared/host.ts"
import { panelMemoryOf, type PanelMemory, type PanelUiState } from "./panelSupport.ts"

export type RevKey = "data" | "structure" | "settle" | "ui" | "hover" | "fleet"

export interface Revs {
  data: number
  structure: number
  settle: number
  ui: number
  hover: number
  fleet: number
}

export interface CompactionConfig {
  auto?: boolean
  buffer?: string | number
}

export type DatasetLocalKey = "browser" | "files" | "commands"

export interface FleetModelRequest {
  readonly key: string
  readonly serverId: string
  readonly directory: string
  readonly currentID: string
  readonly now: number
  readonly sessions: readonly unknown[]
  readonly running: readonly string[]
}

export interface Dataset {
  id: string
  serverId: string
  directory: string
  info?: any
  /** Host-side transcript revision after the last ingest response. */
  revision: number
  messageCount: number
  /** Full history has finished loading at least once. */
  loaded: boolean
  loadingHistory: boolean
  loadError?: string
  headers?: HeaderSummary[]
  headersLoaded: boolean
  header?: HeaderDetail | null
  headerKey?: string
  headerLoading: boolean
  headerError?: string
  headerRequestedAt?: number
  snapshot?: Snapshot
  snapshotLoading: boolean
  snapshotLoaded?: boolean
  config?: CompactionConfig
  configLoaded?: boolean
  children?: string[]
  childrenLoaded?: boolean
  childrenLoading?: boolean
  analysis?: SessionAnalysisPayload
  /** Compact Overview payload loaded from the host SQLite fast path. */
  overview?: SessionAnalysisPayload
  overviewVersion?: number
  overviewPending?: boolean
  analysisPending?: boolean
  analysisAgain?: boolean
  analysisFailed?: boolean
  analysisVersion?: number
  toolScan?: AnalysisToolScan
  toolScanPending?: boolean
  toolScanFailed?: boolean
  cache: Record<string, any>
  timers: Record<string, any>
  /** Estimated bytes kept for fleet LRU accounting. */
  bytes?: number
}

export interface FleetState {
  /** Session id whose family is currently loaded/loading. */
  familyFor?: string
  loadingFamily: boolean
  loadedFamily?: string
  truncated?: boolean
  nodeCount: number
  reloadTimer?: any
  generation?: number
}

export interface FleetMessagePages {
  key: string
  stamp: number
  pages: Map<number, FleetRow[]>
  pending: Set<number>
  failed: boolean
}

export interface AppState {
  datasets: Map<string, Dataset>
  childrenByParent: Map<string, string[]>
  fleet: FleetState
  fleetModel?: FleetResponse
  fleetModelKey?: string
  fleetModelPending?: boolean
  fleetModelFailedKey?: string
  fleetModelWanted?: FleetModelRequest
  fleetDetailCache: Map<string, FleetDetail>
  fleetDetailPending: Set<string>
  fleetDetailFailed: Set<string>
  fleetMessagePages: Map<string, FleetMessagePages>
  priceVersions: Map<string, number>
  priceAt: number
  priceFailedAt: Map<string, number>
  pricePending: Set<string>
  hostInfo?: HostInfo
  hostServerId?: string
  hostProbed: boolean
  hostProbeFailed: boolean
  hostProbePending: boolean
  revoked: boolean
  rev: Revs
  fileMissing: Map<string, Map<string, boolean>>
  fileChecks: Map<string, Set<string>>
  fileCheckQueues: Map<string, string[]>
  fileCheckPending: Map<string, boolean>
  fleetNow: number
  fleetNowTimer?: any
  snapshotAt: number
  fleetDirectory?: string
}

export function createState(): AppState {
  return {
    datasets: new Map(),
    childrenByParent: new Map(),
    fleet: {
      loadingFamily: false,
      nodeCount: 0,
    },
    fleetDetailCache: new Map(),
    fleetDetailPending: new Set(),
    fleetDetailFailed: new Set(),
    fleetMessagePages: new Map(),
    priceVersions: new Map(),
    priceAt: 0,
    priceFailedAt: new Map(),
    pricePending: new Set(),
    hostProbed: false,
    hostProbeFailed: false,
    hostProbePending: false,
    revoked: false,
    rev: { data: 0, structure: 0, settle: 0, ui: 0, hover: 0, fleet: 0 },
    fileMissing: new Map(),
    fileChecks: new Map(),
    fileCheckQueues: new Map(),
    fileCheckPending: new Map(),
    fleetNow: 0,
    snapshotAt: 0,
  }
}

export function priceVersionOf(state: AppState, directory: string): number {
  return state.priceVersions.get(directory) ?? 0
}

export function datasetOf(state: AppState, id: string, serverId = "local", directory = ""): Dataset {
  let ds = state.datasets.get(id)
  if (ds === undefined) {
    ds = {
      id,
      serverId,
      directory,
      revision: 0,
      messageCount: 0,
      loaded: false,
      loadingHistory: false,
      headersLoaded: false,
      headerLoading: false,
      snapshotLoading: false,
      analysisVersion: 0,
      cache: { detailsRevs: { browser: 0, files: 0, commands: 0 } },
      timers: {},
    }
    state.datasets.set(id, ds)
  } else {
    if (serverId !== "local" || ds.serverId === "local") ds.serverId = serverId
    if (directory !== "") ds.directory = directory
  }
  return ds
}

/** Bump a per-dataset local section revision without invalidating session-wide stats. */
export function bumpDatasetLocal(ds: Dataset, key: DatasetLocalKey): void {
  const table = ds.cache.detailsRevs as Record<DatasetLocalKey, number>
  table[key] += 1
}

export function memoryOf(sessionId: string): PanelMemory {
  return panelMemoryOf(sessionId)
}

export function bumpRevs(state: AppState, key: RevKey): void {
  state.rev[key] += 1
}

export function versionOf(state: AppState, ...keys: RevKey[]): string {
  let out = ""
  for (const key of keys) out += `${key}:${state.rev[key]};`
  return out
}

export interface RuntimeServices {
  Sessions: any
  Models: any
  Server: any
  Servers?: any
  Layout: any
  Tabs: any
  Toast: any
  I18n: any
  Theme: any
  Images: any
  Workspace: any
  Links: any
  System: any
  Contracts?: any
  Embeds?: any
}

export interface Runtime {
  state: AppState
  services: RuntimeServices
  changed: any
  previewChanged: any
  editors: { browserQuery: any; rowQuery: any; fileQuery: any; commandQuery: any }
  activeUi?: PanelUiState
  activeSessionId?: string
  fire(): void
  bump(key: RevKey): void
  memory(sessionId: string): PanelMemory
  T(key: string, args?: Record<string, any>): string
  ensure(sessionId: string, serverId?: string, directory?: string): void
  ensureFleet(sessionId: string, serverId?: string, directory?: string): void
  refresh(sessionId: string, serverId?: string, directory?: string): void
  openFleetChild(sessionId: string): void
  previewFile(path: string, sessionId: string, directory: string): boolean
}

export type { FleetNode, HeaderSummary }
