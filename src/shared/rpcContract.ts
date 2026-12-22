/** Dependency-free contract constants shared by the server half and the Psychoscript GUI bundle. */
export const RPC_ID = "opencode-context-insights"

/** Larger fleets are split by the GUI; the host never expands one request past this. */
export const HEADERS_MANY_MAX = 64

export const RPC_METHODS = [
  "hello",
  "prices",
  "snapshot",
  "header",
  "headers",
  "headersMany",
  "ingest",
  "hydrate",
  "overview",
  "analyze",
  "toolScan",
  "fileList",
  "fileOps",
  "commandList",
  "browser",
  "browserDetail",
  "brief",
  "commandOutput",
  "fleet",
  "fleetDetail",
] as const
