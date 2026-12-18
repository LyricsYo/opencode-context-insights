import type { SessionInfo, SessionMessageInfo } from "@opencode/client"
import type { ServerRequestOptions, ServerResponse, ServerService } from "./rune.ts"

export interface ApiScope {
  readonly server: ServerService
  readonly serverKey?: string
  readonly directory: string
}

export interface SessionSyncResult {
  readonly sessions: SessionInfo[]
  readonly statuses: Record<string, string>
}

function responseError(response: ServerResponse): string {
  const body = response.json
  if (body && typeof body === "object") {
    if (typeof body.message === "string" && body.message !== "") return body.message
    if (typeof body.error === "string" && body.error !== "") return body.error
    if (typeof body._tag === "string" && body._tag !== "") return body._tag
  }
  if (typeof response.error === "string" && response.error !== "") return response.error
  if (typeof response.text === "string" && response.text !== "") return response.text
  return `HTTP ${response.status}`
}

export function requestOptions(scope: ApiScope, directory?: string): ServerRequestOptions {
  const dir = directory || scope.directory
  return {
    ...(dir ? { directory: dir } : {}),
    ...(scope.serverKey ? { server: scope.serverKey } : {}),
  }
}

export async function serverJson<T = unknown>(
  scope: ApiScope,
  method: string,
  path: string,
  body?: unknown,
  directory?: string,
): Promise<T> {
  const response = await scope.server.RequestAsync(method, path, body, requestOptions(scope, directory))
  if (!response.ok) throw new Error(responseError(response))
  if (response.json !== undefined) return response.json as T
  if (typeof response.text === "string" && response.text !== "") return JSON.parse(response.text) as T
  return undefined as T
}

export async function fetchMessages(scope: ApiScope, sessionID: string): Promise<SessionMessageInfo[]> {
  const all: SessionMessageInfo[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  let first = true
  for (let page = 0; page < 200; page++) {
    let path = `/api/session/${scope.server.EncodeUri(sessionID)}/message?limit=200`
    if (first) {
      path += "&order=asc"
      first = false
    } else {
      path += `&cursor=${scope.server.EncodeUri(cursor ?? "")}`
    }
    const result = await serverJson<{ data?: SessionMessageInfo[]; cursor?: { next?: string | null } }>(
      scope,
      "GET",
      path,
      undefined,
      scope.directory,
    )
    const data = result && Array.isArray(result.data) ? result.data : []
    for (const item of data) all.push(item)
    const next = result && result.cursor && result.cursor.next
    if (!next || data.length === 0 || seen.has(next)) break
    seen.add(next)
    cursor = next
  }
  return all
}

export async function fetchSession(scope: ApiScope, sessionID: string): Promise<SessionInfo | undefined> {
  const result = await serverJson<{ data?: SessionInfo }>(
    scope,
    "GET",
    `/api/session/${scope.server.EncodeUri(sessionID)}`,
    undefined,
    scope.directory,
  )
  if (result && typeof result === "object" && "data" in result) return result.data
  return result as unknown as SessionInfo
}

export async function fetchChildren(scope: ApiScope, parentID: string): Promise<SessionInfo[]> {
  const all: SessionInfo[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < 50; page++) {
    let path = `/api/session?parentID=${scope.server.EncodeUri(parentID)}&limit=200`
    if (cursor) path += `&cursor=${scope.server.EncodeUri(cursor)}`
    const result = await serverJson<{ data?: SessionInfo[]; cursor?: { next?: string | null } }>(
      scope,
      "GET",
      path,
      undefined,
      scope.directory,
    )
    const data = result && Array.isArray(result.data) ? result.data : []
    for (const item of data) all.push(item)
    const next = result && result.cursor && result.cursor.next
    if (!next || data.length === 0 || seen.has(next)) break
    seen.add(next)
    cursor = next
  }
  return all
}

export async function fetchActive(scope: ApiScope): Promise<Record<string, unknown>> {
  const result = await serverJson<{ data?: Record<string, unknown> }>(
    scope,
    "GET",
    "/api/session/active",
    undefined,
    scope.directory,
  )
  if (result && typeof result === "object" && result.data && typeof result.data === "object") return result.data
  return {}
}

export async function sessionSync(
  scope: ApiScope,
  sessionID: string,
  children: boolean,
): Promise<SessionSyncResult> {
  const list: SessionInfo[] = []
  const seen = new Set<string>()
  function add(session: SessionInfo | undefined): void {
    if (!session || typeof session.id !== "string" || seen.has(session.id)) return
    seen.add(session.id)
    list.push(session)
  }
  add(await fetchSession(scope, sessionID))
  if (children) {
    const childSessions = await fetchChildren(scope, sessionID)
    for (const child of childSessions) add(child)
  }
  let active: Record<string, unknown> = {}
  try {
    active = await fetchActive(scope)
  } catch {
    active = {}
  }
  const statuses: Record<string, string> = {}
  for (const session of list) statuses[session.id] = active[session.id] ? "running" : "idle"
  return { sessions: list, statuses }
}

export async function fetchModels(scope: ApiScope): Promise<any[]> {
  const result = await serverJson<{ data?: any[] }>(
    scope,
    "GET",
    "/api/model",
    undefined,
    scope.directory,
  )
  return result && Array.isArray(result.data) ? result.data : []
}

export async function fetchConfig(scope: ApiScope, directory?: string): Promise<any[]> {
  const result = await serverJson<any[]>(scope, "GET", "/api/config", undefined, directory ?? scope.directory)
  return Array.isArray(result) ? result : []
}

export async function callRpc(
  scope: ApiScope,
  rpcId: string,
  method: string,
  input: unknown = {},
  directory?: string,
): Promise<any> {
  const response = await scope.server.RpcAsync(rpcId, method, input, requestOptions(scope, directory))
  if (!response.ok) throw new Error(responseError(response))
  const body =
    response.json !== undefined
      ? response.json
      : typeof response.text === "string" && response.text !== ""
        ? JSON.parse(response.text)
        : undefined
  if (body && typeof body === "object" && "output" in body) return body.output
  return body
}

export async function callRpcEach(scope: ApiScope, rpcId: string, method: string, input: unknown): Promise<any> {
  return callRpc(scope, rpcId, method, input, scope.directory)
}
