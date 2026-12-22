import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, test } from "vitest"
import { databasePath, openSqlite, readSqliteTranscript, type SqliteDatabase } from "../../src/host/sqlite.ts"

const roots: string[] = []
function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "oc-sqlite-"))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function dataDir(root: string): string {
  const base = path.join(root, "data", "opencode")
  mkdirSync(base, { recursive: true })
  return base
}

function createDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT);
    CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, data TEXT);
  `)
  return db
}

function addMessage(db: DatabaseSync, id: string, sessionID: string, type: string, seq: number, data: unknown): void {
  db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)").run(id, sessionID, type, seq, typeof data === "string" ? data : JSON.stringify(data))
}

function addPart(db: DatabaseSync, messageID: string, sessionID: string, ordinal: number, data: unknown): void {
  db.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?)").run(messageID, sessionID, ordinal, typeof data === "string" ? data : JSON.stringify(data))
}

describe("SQLite database path", () => {
  test("resolves OPENCODE_DB, channel names and the opencode.db fallback", () => {
    const root = tempRoot()
    const base = dataDir(root)
    const data = path.join(root, "data")
    assert.equal(databasePath({ env: { OPENCODE_DB: ":memory:" } }), undefined)
    assert.equal(databasePath({ env: { XDG_DATA_HOME: data, OPENCODE_DB: "custom.db" }, home: root }), path.join(base, "custom.db"))
    assert.equal(databasePath({ env: { XDG_DATA_HOME: data, OPENCODE_DB: path.join(root, "abs.db") }, home: root }), path.join(root, "abs.db"))
    // Empty OPENCODE_DB falls through to channel resolution; no database exists yet.
    assert.equal(databasePath({ channel: "prod", env: { XDG_DATA_HOME: data, OPENCODE_DB: "" }, home: root }), undefined)
    assert.equal(databasePath({ channel: "stable", env: { XDG_DATA_HOME: data }, home: root }), undefined)

    writeFileSync(path.join(base, "opencode.db"), "")
    assert.equal(databasePath({ env: { XDG_DATA_HOME: data, OPENCODE_DB: "" }, home: root }), path.join(base, "opencode.db"))
    assert.equal(databasePath({ channel: "latest", env: { XDG_DATA_HOME: data }, home: root }), path.join(base, "opencode.db"))
    assert.equal(databasePath({ channel: "beta", env: { XDG_DATA_HOME: data }, home: root }), path.join(base, "opencode.db"))
    // Unknown channel file is missing, so it falls back to the legacy opencode.db.
    assert.equal(databasePath({ channel: "stable", env: { XDG_DATA_HOME: data }, home: root }), path.join(base, "opencode.db"))
    assert.equal(databasePath({ channel: "stable", env: { XDG_DATA_HOME: data, OPENCODE_DISABLE_CHANNEL_DB: "1" }, home: root }), path.join(base, "opencode.db"))
    assert.equal(databasePath({ channel: "stable", env: { XDG_DATA_HOME: data, OPENCODE_DISABLE_CHANNEL_DB: "true" }, home: root }), path.join(base, "opencode.db"))
    assert.equal(databasePath({ channel: "stable", env: { XDG_DATA_HOME: data, OPENCODE_DISABLE_CHANNEL_DB: "0" }, home: root }), path.join(base, "opencode.db"))

    writeFileSync(path.join(base, "opencode-stable.db"), "")
    writeFileSync(path.join(base, "opencode-custom-x.db"), "")
    assert.equal(databasePath({ channel: "stable", env: { XDG_DATA_HOME: data }, home: root }), path.join(base, "opencode-stable.db"))
    assert.equal(databasePath({ channel: "custom?x", env: { XDG_DATA_HOME: data }, home: root }), path.join(base, "opencode-custom-x.db"))

    const home = tempRoot()
    const homeBase = path.join(home, ".local", "share", "opencode")
    mkdirSync(homeBase, { recursive: true })
    writeFileSync(path.join(homeBase, "opencode.db"), "")
    assert.equal(databasePath({ channel: "prod", env: {}, home }), path.join(homeBase, "opencode.db"))
  })
})

describe("SQLite driver adapter", () => {
  test("loads Bun or Node drivers and skips unusable modules", async () => {
    const calls: unknown[][] = []
    const bun = await openSqlite("bun.db", async (specifier) => {
      if (specifier === "bun:sqlite") throw new Error("not bun")
      return {
        Database: class {
          constructor(file: string, options: unknown) {
            calls.push(["bun-open", file, options])
          }
          query(sql: string) {
            calls.push(["bun-query", sql])
            return {
              all: (...params: string[]) => {
                calls.push(["bun-all", params])
                return [{ ok: 1 }]
              },
            }
          }
          close() {
            calls.push(["bun-close"])
          }
        },
      }
    })
    assert.deepEqual(bun!.all("SELECT ?", "a"), [{ ok: 1 }])
    bun!.close()
    assert.deepEqual(calls, [
      ["bun-open", "bun.db", { readonly: true }],
      ["bun-query", "SELECT ?"],
      ["bun-all", ["a"]],
      ["bun-close"],
    ])

    const nodeCalls: unknown[][] = []
    const node = await openSqlite("node.db", async () => ({
      Database: 1,
      DatabaseSync: class {
        constructor(file: string, options: unknown) {
          nodeCalls.push(["node-open", file, options])
        }
        prepare(sql: string) {
          nodeCalls.push(["node-prepare", sql])
          return {
            all: (...params: string[]) => {
              nodeCalls.push(["node-all", params])
              return [{ ok: 2 }]
            },
          }
        }
        close() {
          nodeCalls.push(["node-close"])
        }
      },
    }))
    assert.deepEqual(node!.all("SELECT ?", "b"), [{ ok: 2 }])
    node!.close()
    assert.deepEqual(nodeCalls, [
      ["node-open", "node.db", { readOnly: true }],
      ["node-prepare", "SELECT ?"],
      ["node-all", ["b"]],
      ["node-close"],
    ])

    assert.equal(await openSqlite("none.db", async () => null), undefined)
    assert.equal(await openSqlite("none.db", async () => ({})), undefined)
    const sequence = async (specifier: string) => {
      if (specifier === "bun:sqlite") return null
      return {}
    }
    assert.equal(await openSqlite("none.db", sequence), undefined)
    assert.equal(
      await openSqlite("none.db", async () => {
        throw new Error("missing")
      }),
      undefined,
    )
  })
})

describe("SQLite transcript reader", () => {
  test("reconstructs messages with parts and legacy inline content", async () => {
    const root = tempRoot()
    const base = dataDir(root)
    const data = path.join(root, "data")
    const db = createDb(path.join(base, "opencode.db"))
    addMessage(db, "u1", "ses_1", "user", 1, {
      text: "hello",
      time: { created: 1 },
      files: [{ name: "a.txt", uri: "data:x" }, null, { uri: 5 }, { uri: "file://x" }],
    })
    addMessage(db, "u2", "ses_1", "user", 2, { text: "plain", time: { created: 2 } })
    addMessage(db, "a1", "ses_1", "assistant", 3, { content: [{ type: "text", text: "inline" }], tokens: { output: 2 } })
    addMessage(db, "a2", "ses_1", "assistant", 4, { content: [] })
    addMessage(db, "a3", "ses_1", "assistant", 5, {})
    addMessage(db, "a4", "ses_1", "assistant", 6, { content: [{ type: "text", text: "legacy" }] })
    addPart(db, "a1", "ses_1", 0, { type: "reasoning", text: "r" })
    addPart(db, "a1", "ses_1", 1, { type: "tool", name: "read", state: { status: "completed", content: [] } })
    addPart(db, "a2", "ses_1", 0, { type: "tool", name: "shell", state: null })
    addPart(db, "a3", "ses_1", 0, { type: "tool", name: "grep" })
    addPart(db, "a3", "ses_1", 1, { type: "text", text: "block" })
    db.close()

    const messages = await readSqliteTranscript("ses_1", { env: { XDG_DATA_HOME: data }, channel: "prod" })
    assert.deepEqual(messages, [
      {
        text: "hello",
        time: { created: 1 },
        files: [{ name: "a.txt", uri: "data:x" }, null, { uri: 5 }, { uri: "file://x" }],
        id: "u1",
        type: "user",
      },
      { text: "plain", time: { created: 2 }, id: "u2", type: "user" },
      {
        content: [
          { type: "reasoning", text: "r" },
          { type: "tool", name: "read", state: { status: "completed", content: [] } },
          { type: "text", text: "inline" },
        ],
        tokens: { output: 2 },
        id: "a1",
        type: "assistant",
      },
      { content: [{ type: "tool", name: "shell", state: null }], id: "a2", type: "assistant" },
      {
        content: [
          { type: "tool", name: "grep" },
          { type: "text", text: "block" },
        ],
        id: "a3",
        type: "assistant",
      },
      { content: [{ type: "text", text: "legacy" }], id: "a4", type: "assistant" },
    ])
    assert.deepEqual(await readSqliteTranscript("missing", { env: { XDG_DATA_HOME: data }, channel: "prod" }), [])
    assert.equal(await readSqliteTranscript("ses_1", { env: { OPENCODE_DB: ":memory:" } }), undefined)
  })

  test("falls back for blob media refs, malformed rows and unavailable databases", async () => {
    const root = tempRoot()
    const base = dataDir(root)
    const data = path.join(root, "data")
    const db = createDb(path.join(base, "opencode.db"))
    addMessage(db, "um", "ses_media_user", "user", 1, { text: "x", files: [{ uri: "media:abc" }] })
    addMessage(db, "at", "ses_media_tool", "assistant", 1, { content: [] })
    addPart(db, "at", "ses_media_tool", 0, { type: "tool", state: { content: [{ uri: "media:abc" }] } })
    addMessage(db, "bp", "ses_bad_part_json", "assistant", 1, { content: [] })
    addPart(db, "bp", "ses_bad_part_json", 0, "{")
    addMessage(db, "np", "ses_null_part", "assistant", 1, { content: [] })
    addPart(db, "np", "ses_null_part", 0, "null")
    addMessage(db, "sp", "ses_scalar_part", "assistant", 1, { content: [] })
    addPart(db, "sp", "ses_scalar_part", 0, "5")
    addMessage(db, "bm", "ses_bad_message_json", "user", 1, "{")
    db.close()

    for (const sessionID of ["ses_media_user", "ses_media_tool", "ses_bad_part_json", "ses_null_part", "ses_scalar_part", "ses_bad_message_json"]) {
      assert.equal(
        await readSqliteTranscript(sessionID, { env: { XDG_DATA_HOME: data }, channel: "prod" }),
        undefined,
        sessionID,
      )
    }

    const opened: SqliteDatabase = {
      all: () => [],
      close: () => {},
    }
    assert.equal(await readSqliteTranscript("ses_x", { env: { XDG_DATA_HOME: data }, channel: "prod", open: async () => undefined }), undefined)
    assert.equal(
      await readSqliteTranscript("ses_x", {
        env: { XDG_DATA_HOME: data },
        channel: "prod",
        open: async () => {
          throw new Error("locked")
        },
      }),
      undefined,
    )
    assert.deepEqual(
      await readSqliteTranscript("ses_x", { env: { XDG_DATA_HOME: data }, channel: "prod", open: async () => opened }),
      [],
    )
  })
})
