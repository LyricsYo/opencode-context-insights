import { buildPriceBook, type PriceBook } from "../shared/cost.ts"

const PRICE_URL = "https://models.dev/api.json"
const PRICE_TTL = 60 * 60 * 1000
const PRICE_BACKOFF = 30 * 1000
const PRICE_TIMEOUT = 8_000
let cache: { at: number; book: PriceBook } | undefined
let pending: Promise<PriceBook | undefined> | undefined
let failedAt = 0
let version = 0

/** Bumped when a fresh catalogue lands, so clients can invalidate resolved rates. */
export function priceBookVersion(): number {
  return version
}

/** The last loaded catalogue without starting a fetch. */
export function cachedPriceBook(): PriceBook | undefined {
  return cache?.book
}

/** Loads the models.dev catalogue once per hour; failures leave the provider cost in place. */
export function loadPriceBook(): Promise<PriceBook | undefined> {
  if (cache !== undefined && Date.now() - cache.at < PRICE_TTL) return Promise.resolve(cache.book)
  if (pending !== undefined) return pending
  if (cache === undefined && failedAt !== 0 && Date.now() - failedAt < PRICE_BACKOFF) {
    return Promise.resolve(undefined)
  }
  // shortcut: one shared catalogue with a one-hour TTL; add a persisted copy if panels must work offline.
  const signal = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(PRICE_TIMEOUT) : undefined
  pending = fetch(PRICE_URL, { signal })
    .then((response) => {
      if (!response.ok) throw new Error(`models.dev ${response.status}`)
      return response.json()
    })
    .then((raw) => {
      const book = buildPriceBook(raw)
      if (book === undefined) throw new Error("invalid models.dev catalogue")
      cache = { at: Date.now(), book }
      version += 1
      failedAt = 0
      return book
    })
    .catch(() => {
      failedAt = Date.now()
      return cache?.book
    })
    .finally(() => {
      pending = undefined
    })
  return pending
}
