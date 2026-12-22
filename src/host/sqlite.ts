import { existsSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

/** Minimal synchronous SQLite surface shared by Bun's and Node's built-in drivers. */
export interface SqliteDatabase {
  all(sql: string, ...params: readonly string[]): unknown[]
  close(): void
}

export interface SqliteTranscriptOptions {
  readonly channel?: string
  readonly env?: NodeJS.ProcessEnv
  readonly home?: string
  readonly open?: (filename: string) => Promise<SqliteDatabase | undefined>
}

interface BunDriver {
  readonly Database: new (
    filename: string,
    options: { readonly: boolean },
  ) => {
    query(sql: string): { all(...params: string[]): unknown[] }
    close(): void
  }
}

interface NodeDriver {
  readonly DatabaseSync: new (
    filename: string,
    options: { readOnly: boolean },
  ) => {
    prepare(sql: string): { all(...params: string[]): unknown[] }
    close(): void
  }
}

const SQLITE_MODULES = ["bun:sqlite", "node:sqlite"] as const
const CHANNELS = new Set(["latest", "dev", "beta", "next", "prod"])
const DB_FILE = "opencode.db"

type Importer = (specifier: string) => Promise<unknown>

/** OpenCode's database path rules: OPENCODE_DB, the channel filename, then opencode.db. */
export function databasePath(options: { readonly channel?: string; readonly env?: NodeJS.ProcessEnv; readonly home?: string } = {}): string | undefined {
  const env = options.env ?? process.env
  const data = path.join(env.XDG_DATA_HOME || path.join(options.home ?? homedir(), ".local", "share"), "opencode")
  const configured = env.OPENCODE_DB
  if (configured === ":memory:") return undefined
  if (configured !== undefined && configured !== "") return path.resolve(data, configured)
  const channel = options.channel ?? "prod"
  const disabled = env.OPENCODE_DISABLE_CHANNEL_DB === "1" || env.OPENCODE_DISABLE_CHANNEL_DB === "true"
  const filename = CHANNELS.has(channel) || disabled ? DB_FILE : `opencode-${channel.replace(/[^a-zA-Z0-9._-]/g, "-")}.db`
  const preferred = path.join(data, filename)
  if (existsSync(preferred)) return preferred
  const fallback = path.join(data, DB_FILE)
  return existsSync(fallback) ? fallback : undefined
}

/** Load bun:sqlite when the host runs under Bun, else Node's built-in node:sqlite. */
export async function openSqlite(
  filename: string,
  importer: Importer = (specifier) => import(specifier),
): Promise<SqliteDatabase | undefined> {
  for (const specifier of SQLITE_MODULES) {
    let loaded: unknown
    try {
      loaded = await importer(specifier)
    } catch {
      continue
    }
    if (loaded === null || typeof loaded !== "object") continue
    const bun = loaded as Partial<BunDriver>
    if (typeof bun.Database === "function") {
      const db = new bun.Database(filename, { readonly: true })
      return {
        all: (sql, ...params) => db.query(sql).all(...params),
        close: () => db.close(),
      }
    }
    const node = loaded as Partial<NodeDriver>
    if (typeof node.DatabaseSync === "function") {
      const db = new node.DatabaseSync(filename, { readOnly: true })
      return {
        all: (sql, ...params) => db.prepare(sql).all(...params),
        close: () => db.close(),
      }
    }
  }
  return undefined
}

function hasMediaRef(items: unknown): boolean {
  if (!Array.isArray(items)) return false
  for (const item of items) {
    if (item === null || typeof item !== "object") continue
    const uri = (item as { readonly uri?: unknown }).uri
    if (typeof uri === "string" && uri.startsWith("media:")) return true
  }
  return false
}

/**
 * Reads a session transcript from OpenCode's SQLite database without going through HTTP.
 * Returns undefined when the database is unavailable, malformed, or uses blob media refs that
 * need the server's hydration, so the caller can fall back to the REST loader.
 */
export async function readSqliteTranscript(
  sessionID: string,
  options: SqliteTranscriptOptions = {},
): Promise<readonly unknown[] | undefined> {
  const filename = databasePath(options)
  if (filename === undefined) return undefined
  const open = options.open ?? ((file: string) => openSqlite(file))
  let db: SqliteDatabase | undefined
  try {
    db = await open(filename)
    if (db === undefined) return undefined
    const rawMessages = db.all("SELECT id, type, data FROM session_message WHERE session_id = ? ORDER BY seq ASC", sessionID)
    const rawParts = db.all("SELECT message_id, data FROM session_part WHERE session_id = ? ORDER BY message_id ASC, ordinal ASC", sessionID)
    const partsByMessage = new Map<string, unknown[]>()
    for (const raw of rawParts) {
      const row = raw as { readonly message_id: string; readonly data: string }
      const part = JSON.parse(row.data) as { readonly type?: unknown; readonly state?: unknown }
      if (part === null || typeof part !== "object") return undefined
      const state = part.state as { readonly content?: unknown } | null | undefined
      if (part.type === "tool" && state !== null && state !== undefined && hasMediaRef(state.content)) return undefined
      const list = partsByMessage.get(row.message_id)
      if (list === undefined) partsByMessage.set(row.message_id, [part])
      else list.push(part)
    }
    const messages: unknown[] = []
    for (const raw of rawMessages) {
      const row = raw as { readonly id: string; readonly type: string; readonly data: string }
      const data = JSON.parse(row.data) as Record<string, unknown>
      if (row.type === "user" && hasMediaRef(data.files)) return undefined
      const parts = row.type === "assistant" ? partsByMessage.get(row.id) : undefined
      const message: Record<string, unknown> = { ...data, id: row.id, type: row.type }
      if (parts !== undefined) {
        const inline = Array.isArray(data.content) ? data.content : undefined
        message.content = inline === undefined ? parts : [...parts, ...inline]
      }
      messages.push(message)
    }
    return messages
  } catch {
    return undefined
  } finally {
    db?.close()
  }
}
