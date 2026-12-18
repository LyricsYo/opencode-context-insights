/** RPC outputs are validated as strict JSON: drop undefined fields and non-finite numbers. */
export function jsonSafe<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => jsonSafe(item)) as T
  if (typeof value === "number") return (Number.isFinite(value) ? value : null) as T
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) out[key] = jsonSafe(item)
    }
    return out as T
  }
  return value
}
