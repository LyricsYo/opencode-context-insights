import { Plugin } from "@opencode/plugin"
import { cachedPriceBook, loadPriceBook, priceBookVersion } from "./prices.ts"
import { createAnalysisStore } from "./analysis.ts"
import { compose } from "../shared/estimate.ts"
import type { HeaderSummary } from "../shared/header.ts"
import { HOST_CONTRACT } from "../shared/host.ts"
import { ContextRpc, HEADERS_MANY_MAX } from "../shared/rpc.ts"
import type {
  AnalysisRequest,
  BrowserDetailRequest,
  BrowserRequest,
  CommandListRequest,
  CommandOutputRequest,
  FileListRequest,
  FileOpsRequest,
  FleetDetailRequest,
  FleetRequest,
  HydrateRequest,
  IngestRequest,
  StepBriefRequest,
  ToolScanRequest,
} from "../shared/analysis.ts"
import { HEADER_STORAGE_VERSION } from "./headers/schema.ts"
import { createHeaderStore } from "./headers/store.ts"
import { createSnapshotStore } from "./snapshots.ts"
import { readSqliteTranscript } from "./sqlite.ts"

const HEADERS_MANY_CONCURRENCY = 8

/** Deduped, capped request IDs: a stale client cannot turn one call into unbounded work. */
function wantedIDs(ids: readonly string[]): string[] {
  const seen = new Set<string>()
  const wanted: string[] = []
  for (const id of ids) {
    if (id === "" || seen.has(id)) continue
    seen.add(id)
    wanted.push(id)
    if (wanted.length >= HEADERS_MANY_MAX) break
  }
  return wanted
}

/** RPC outputs are JSON values; optional undefined properties would fail schema encoding. */
function safeJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export default Plugin.define({
  id: "opencode-context-insights",
  async setup(ctx) {
    const snapshots = createSnapshotStore()
    const headers = createHeaderStore(ctx.storage)
    const analysis = createAnalysisStore({
      headers,
      priceBook: cachedPriceBook,
      priceVersion: priceBookVersion,
      transcript: (sessionID) => readSqliteTranscript(sessionID, { channel: ctx.app.channel }),
    })

    await ctx.session.hook("context", async (event) => {
      snapshots.set(event.sessionID, {
        ...compose({ system: event.system, messages: event.messages, tools: event.tools }),
        sessionID: event.sessionID,
        at: Date.now(),
        agent: event.agent,
        model: {
          providerID: event.model.providerID,
          id: event.model.id,
          variant: event.model.variant,
        },
      })
      await headers.record(event).catch(() => {
        // Recording must never block the model request.
      })
    })

    await ctx.rpc.register(ContextRpc, {
      hello: async () => ({
        plugin: "opencode-context-insights",
        contract: HOST_CONTRACT,
        storage: HEADER_STORAGE_VERSION,
        app: ctx.app.name,
        appVersion: ctx.app.version,
        methods: Object.keys(ContextRpc.methods),
      }),
      prices: async () => {
        const book = await loadPriceBook()
        return safeJson({
          ready: book !== undefined,
          version: priceBookVersion(),
        })
      },
      snapshot: async (input) => safeJson({
        snapshot: snapshots.get((input as { sessionID: string }).sessionID) ?? null,
      }),
      header: async (input) => {
        const { sessionID, at } = input as { sessionID: string; at: number }
        return safeJson({ header: await headers.headerOf(sessionID, at) })
      },
      headers: async (input) => safeJson({
        headers: await headers.versionsOf((input as { sessionID: string }).sessionID),
      }),
      headersMany: async (input) => {
        const ids = wantedIDs((input as { sessionIDs: string[] }).sessionIDs)
        const entries: Array<readonly [string, HeaderSummary[]]> = []
        for (let start = 0; start < ids.length; start += HEADERS_MANY_CONCURRENCY) {
          const batch = ids.slice(start, start + HEADERS_MANY_CONCURRENCY)
          const results = await Promise.all(
            batch.map(async (id) => {
              try {
                return [id, await headers.versionsOf(id)] as const
              } catch {
                return [id, [] as HeaderSummary[]] as const
              }
            }),
          )
          entries.push(...results)
        }
        return safeJson({ headers: Object.fromEntries(entries) })
      },
      ingest: async (input) => analysis.ingest(input as IngestRequest),
      hydrate: async (input) => analysis.hydrate(input as HydrateRequest),
      overview: async (input) => analysis.overview(input as AnalysisRequest),
      analyze: async (input) => analysis.analyze(input as AnalysisRequest),
      toolScan: async (input) => analysis.toolScan(input as ToolScanRequest),
      fileList: async (input) => analysis.fileList(input as FileListRequest),
      fileOps: async (input) => analysis.fileOps(input as FileOpsRequest),
      commandList: async (input) => analysis.commandList(input as CommandListRequest),
      browser: async (input) => analysis.browser(input as BrowserRequest),
      browserDetail: async (input) => analysis.browserDetail(input as BrowserDetailRequest),
      brief: async (input) => analysis.brief(input as StepBriefRequest),
      commandOutput: async (input) => analysis.commandOutput(input as CommandOutputRequest),
      fleet: async (input) => analysis.fleet(input as FleetRequest),
      fleetDetail: async (input) => analysis.fleetDetail(input as FleetDetailRequest),
    })
  },
})
