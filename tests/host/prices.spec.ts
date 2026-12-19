import assert from "node:assert/strict"
import { afterEach, describe, test, vi } from "vitest"

const raw = { p: { models: { m: { cost: { input: 1, output: 2 } } } } }

async function fresh() {
  vi.resetModules()
  return import("../../src/host/prices.ts")
}

describe("price book cache", () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  test("loads once, dedupes concurrent calls, caches within TTL and keeps the old book on later failure", async () => {
    const prices = await fresh()
    assert.equal(prices.cachedPriceBook(), undefined)
    let calls = 0
    let resolveFetch: (value: unknown) => void = () => {}
    globalThis.fetch = (() => {
      calls += 1
      return new Promise((resolve) => {
        resolveFetch = resolve
      })
    }) as unknown as typeof fetch
    const first = prices.loadPriceBook()
    const second = prices.loadPriceBook()
    assert.equal(calls, 1)
    resolveFetch({ ok: true, status: 200, json: async () => raw })
    const book = await first
    assert.ok(book)
    assert.equal(await second, book)
    assert.equal(prices.cachedPriceBook(), book)
    assert.equal(prices.priceBookVersion(), 1)
    // Within the TTL the cached catalogue is returned without fetching.
    assert.equal(await prices.loadPriceBook(), book)
    assert.equal(calls, 1)
    // Once expired a failed refresh still returns the last good book.
    const now = Date.now()
    vi.spyOn(Date, "now").mockReturnValue(now + 2 * 60 * 60 * 1000)
    globalThis.fetch = (async () => {
      calls += 1
      return { ok: false, status: 503, json: async () => raw }
    }) as unknown as typeof fetch
    assert.equal(await prices.loadPriceBook(), book)
    assert.equal(calls, 2)
  })

  test("backs off after a failed fetch when no book exists", async () => {
    const prices = await fresh()
    globalThis.fetch = (async () => ({ ok: false, status: 500 })) as unknown as typeof fetch
    assert.equal(await prices.loadPriceBook(), undefined)
    assert.equal(prices.cachedPriceBook(), undefined)
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      return { ok: true, status: 200, json: async () => raw }
    }) as unknown as typeof fetch
    assert.equal(await prices.loadPriceBook(), undefined)
    assert.equal(calls, 0)
  })

  test("rejects an invalid catalogue without an AbortSignal timeout helper", async () => {
    const prices = await fresh()
    const signal = AbortSignal as unknown as { timeout?: unknown }
    const originalTimeout = signal.timeout
    signal.timeout = undefined
    try {
      globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => null })) as unknown as typeof fetch
      assert.equal(await prices.loadPriceBook(), undefined)
      assert.equal(prices.cachedPriceBook(), undefined)
    } finally {
      signal.timeout = originalTimeout
    }
  })
})
