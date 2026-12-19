import { CATEGORY_ORDER, type Category } from "../shared/estimate.ts"
import type { MilestoneKind, TokenStepRow, TokenTurnRow } from "../shared/report.ts"
import { CATEGORY_COLOR, MILESTONE_COLOR, TREND_DURATION_COLOR } from "./colors.ts"
import type { RenderCtx } from "./render.ts"
import { TREND_BAR, TREND_PITCH } from "./styleMetrics.ts"

export interface SvgImageState {
  readonly id: any
  readonly status: string
}

interface PoolEntry {
  id: any
  status: string
  tick: number
  slot: string
  key: string
}

interface ImagePool {
  entries: Map<string, PoolEntry>
  slotCount: Map<string, number>
  tick: number
}

// Keep active chart images well below the host's per-plugin handle budget.
const MAX_POOL_IMAGES = 12
const MAX_SLOT_IMAGES = 3

const pools = new WeakMap<object, ImagePool>()

function poolOf(env: any): ImagePool {
  let pool = pools.get(env)
  if (pool === undefined) {
    pool = { entries: new Map(), slotCount: new Map(), tick: 0 }
    pools.set(env, pool)
  }
  return pool
}

function countSlot(pool: ImagePool, slot: string, delta: number): void {
  pool.slotCount.set(slot, Math.max(0, (pool.slotCount.get(slot) ?? 0) + delta))
}

function releaseImage(images: any, entry: PoolEntry): void {
  try {
    images.Release?.(entry.id)
  } catch {
    // a host that already dropped the handle ignores release
  }
}

function dropEntry(images: any, pool: ImagePool, entry: PoolEntry): void {
  pool.entries.delete(`${entry.slot}\u0000${entry.key}`)
  countSlot(pool, entry.slot, -1)
  releaseImage(images, entry)
}

function evictOne(images: any, pool: ImagePool, skipKey: string, slot?: string): void {
  let oldest: PoolEntry | undefined
  for (const entry of pool.entries.values()) {
    const compound = `${entry.slot}\u0000${entry.key}`
    if (compound === skipKey) continue
    if (slot !== undefined && entry.slot !== slot) continue
    if (oldest === undefined || entry.tick < oldest.tick) oldest = entry
  }
  if (oldest === undefined && slot !== undefined) {
    evictOne(images, pool, skipKey)
    return
  }
  if (oldest !== undefined) dropEntry(images, pool, oldest)
}

/**
 * Resolve one SVG chart image by content key. Images are decoded off the UI thread; callers put
 * `id` and `status` into their memo version so the chart rebuilds when the image lands.
 */
export function resolveSvgImage(
  r: RenderCtx,
  slot: string,
  key: string,
  makeSvg: () => string,
  maxSlot = MAX_SLOT_IMAGES,
): SvgImageState {
  let images: any
  try {
    images = (r.env.services as any)?.Images
  } catch {
    images = undefined
  }
  if (images === undefined || images === null || typeof images.FromSvg !== "function") {
    return { id: undefined, status: "none" }
  }
  const envKey: any = r.env
  const pool = poolOf(envKey)
  const compound = `${slot}\u0000${key}`
  const hit = pool.entries.get(compound)
  if (hit !== undefined) {
    let status = hit.status
    try {
      const state = typeof images.State === "function" ? images.State(hit.id) : undefined
      if (state?.status !== undefined) status = String(state.status)
    } catch {
      status = "failed"
    }
    if (status !== "failed") {
      hit.status = status
      hit.tick = ++pool.tick
      return { id: hit.id, status }
    }
    dropEntry(images, pool, hit)
  }
  let svg = ""
  try {
    svg = makeSvg()
  } catch {
    return { id: undefined, status: "failed" }
  }
  let id: any
  try {
    id = images.FromSvg(svg)
  } catch {
    id = undefined
  }
  if (id === undefined || id === null) return { id: undefined, status: "failed" }
  while (pool.entries.size >= MAX_POOL_IMAGES) {
    const before = pool.entries.size
    evictOne(images, pool, compound)
    if (pool.entries.size === before) break
  }
  while ((pool.slotCount.get(slot) ?? 0) >= Math.max(1, maxSlot)) {
    const before = pool.entries.size
    evictOne(images, pool, compound, slot)
    if (pool.entries.size === before) break
  }
  let status = "loading"
  try {
    const state = typeof images.State === "function" ? images.State(id) : undefined
    if (state?.status !== undefined) status = String(state.status)
    else status = "loaded"
  } catch {
    status = "loaded"
  }
  const entry: PoolEntry = { id, status, tick: ++pool.tick, slot, key }
  pool.entries.set(compound, entry)
  countSlot(pool, slot, 1)
  return { id, status }
}

const TRANSPARENT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" viewBox="0 0 1 1"><rect width="1" height="1" fill="#000000" fill-opacity="0"/></svg>'

export function resolveTransparentImage(r: RenderCtx): SvgImageState {
  return resolveSvgImage(r, "transparent", "t", () => TRANSPARENT_SVG, 1)
}

export function imageVersion(image: SvgImageState | undefined): string {
  return image === undefined ? "none" : `${String(image.id ?? 0)}:${image.status}`
}

const round2 = (value: number): number => Math.round(value * 100) / 100

function svgDocument(
  width: number,
  height: number,
  body: string,
): string {
  const scale = width <= 1200 ? 2 : 1
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.max(1, Math.round(width * scale))}" height="${Math.max(1, Math.round(height * scale))}" viewBox="0 0 ${round2(width)} ${round2(height)}" preserveAspectRatio="none">${body}</svg>`
}

export interface TrendBarsSvgOptions {
  readonly rows: ReadonlyArray<TokenStepRow | TokenTurnRow>
  readonly deltas: ReadonlyArray<Record<Category, number>>
  readonly from: number
  readonly to: number
  /** Logical surface width in points. */
  readonly width: number
  readonly mode: "total" | "delta"
  readonly maxTotal: number
  readonly maxUp: number
  readonly maxDown: number
  readonly durationLines: readonly string[]
  readonly flagLeads: ReadonlyMap<number, MilestoneKind>
  readonly stepTicks: readonly number[]
  readonly ink: string
  readonly top?: number
  readonly height?: number
}

export interface TimingBarSpec {
  readonly ms: number
  readonly color: string
}

export interface TimingBarsSvgOptions {
  readonly rows: ReadonlyArray<{ readonly id?: string; readonly turn: number }>
  readonly segmentsOf: (row: any) => ReadonlyArray<TimingBarSpec>
  readonly from: number
  readonly to: number
  readonly width: number
  readonly max: number
  readonly stepTicks: readonly number[]
  readonly ink: string
  readonly top?: number
  readonly height?: number
}

function gridLines(width: number, top: number, height: number, fractions: readonly number[], ink: string): string {
  const parts: string[] = []
  for (const fraction of fractions) {
    const y = top + height * fraction
    parts.push(
      `<line x1="0" y1="${round2(y)}" x2="${round2(width)}" y2="${round2(y)}" stroke="${ink}" stroke-opacity="0.10" stroke-width="1" stroke-dasharray="3 3"/>`,
    )
  }
  return parts.join("")
}

function stepTickLines(
  from: number,
  to: number,
  ticks: readonly number[],
  top: number,
  height: number,
  ink: string,
): string {
  const parts: string[] = []
  for (const index of ticks) {
    if (index < from || index > to) continue
    const x = (index - from) * TREND_PITCH + TREND_BAR - 1
    parts.push(
      `<line x1="${round2(x)}" y1="${round2(top)}" x2="${round2(x)}" y2="${round2(top + height)}" stroke="${ink}" stroke-opacity="0.22" stroke-width="1"/>`,
    )
  }
  return parts.join("")
}

export function buildTrendBarsSvg(options: TrendBarsSvgOptions): string {
  const top = options.top ?? 34
  const height = options.height ?? 112
  const totalHeight = top + height
  const width = Math.max(1, options.width)
  const { from, to, rows, deltas, ink } = options
  const parts: string[] = []
  parts.push(gridLines(width, top, height, [0, 0.25, 0.5, 0.75, 1], ink))
  if (options.mode === "total") {
    for (let index = from; index <= to; index++) {
      const row = rows[index]
      if (row === undefined) continue
      const x = (index - from) * TREND_PITCH
      let y = top + height
      for (const category of CATEGORY_ORDER) {
        const value = row.byCategory[category]
        if (value <= 0) continue
        const slice = Math.max(1, Math.round((value / Math.max(1, options.maxTotal)) * height))
        const nextY = Math.max(top, y - slice)
        const h = y - nextY
        if (h > 0) {
          parts.push(
            `<rect x="${x}" y="${round2(nextY)}" width="${TREND_BAR}" height="${round2(h)}" fill="${CATEGORY_COLOR[category]}"/>`,
          )
        }
        y = nextY
        if (y <= top) break
      }
    }
  } else {
    const half = height / 2
    const middle = top + half
    const bottom = top + height
    for (let index = from; index <= to; index++) {
      const delta = deltas[index]
      if (delta === undefined) continue
      const x = (index - from) * TREND_PITCH
      let upY = middle
      for (const category of CATEGORY_ORDER) {
        const value = delta[category]
        if (value <= 0) continue
        const slice = Math.max(1, Math.round((value / Math.max(1, options.maxUp)) * half))
        const nextY = Math.max(top, upY - slice)
        const h = upY - nextY
        if (h > 0) {
          parts.push(
            `<rect x="${x}" y="${round2(nextY)}" width="${TREND_BAR}" height="${round2(h)}" fill="${CATEGORY_COLOR[category]}"/>`,
          )
        }
        upY = nextY
        if (upY <= top) break
      }
      let downY = middle
      for (const category of CATEGORY_ORDER) {
        const value = delta[category]
        if (value >= 0) continue
        const slice = Math.max(1, Math.round((-value / Math.max(1, options.maxDown)) * half))
        const nextY = Math.min(bottom, downY + slice)
        const h = nextY - downY
        if (h > 0) {
          parts.push(
            `<rect x="${x}" y="${round2(downY)}" width="${TREND_BAR}" height="${round2(h)}" fill="${CATEGORY_COLOR[category]}"/>`,
          )
        }
        downY = nextY
        if (downY >= bottom) break
      }
    }
  }
  for (const points of options.durationLines) {
    parts.push(
      `<polyline points="${points}" fill="none" stroke="${ink}" stroke-opacity="0.19" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>`,
      `<polyline points="${points}" fill="none" stroke="${TREND_DURATION_COLOR}" stroke-opacity="0.95" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
  }
  for (const [index, kind] of options.flagLeads) {
    if (index < from || index > to) continue
    const x = (index - from) * TREND_PITCH + TREND_BAR / 2
    const color = MILESTONE_COLOR[kind]
    parts.push(
      `<line x1="${round2(x)}" y1="${Math.max(0, top - 16)}" x2="${round2(x)}" y2="${round2(totalHeight)}" stroke="${color}" stroke-opacity="0.35" stroke-width="1" stroke-dasharray="3 5"/>`,
      `<circle cx="${round2(x)}" cy="${round2(totalHeight - 1.5)}" r="1.5" fill="${color}" fill-opacity="0.75"/>`,
    )
  }
  parts.push(stepTickLines(from, to, options.stepTicks, top, height, ink))
  return svgDocument(width, totalHeight, parts.join(""))
}

export function buildTimingBarsSvg(options: TimingBarsSvgOptions): string {
  const top = options.top ?? 14
  const height = options.height ?? 112
  const totalHeight = top + height
  const width = Math.max(1, options.width)
  const { from, to, rows, ink } = options
  const parts: string[] = [gridLines(width, top, height, [0, 0.5, 1], ink)]
  const bottom = top + height
  for (let index = from; index <= to; index++) {
    const row = rows[index]
    if (row === undefined) continue
    const x = (index - from) * TREND_PITCH
    let y = bottom
    for (const segment of options.segmentsOf(row)) {
      if (segment.ms <= 0) continue
      const h = Math.max(1, (segment.ms / Math.max(1, options.max)) * height)
      const nextY = Math.max(top, y - h)
      const slice = y - nextY
      if (slice > 0) {
        parts.push(
          `<rect x="${x}" y="${round2(nextY)}" width="${TREND_BAR}" height="${round2(slice)}" fill="${segment.color}"/>`,
        )
      }
      y = nextY
      if (y <= top) break
    }
  }
  parts.push(stepTickLines(from, to, options.stepTicks, top, height, ink))
  return svgDocument(width, totalHeight, parts.join(""))
}

export interface TrendRibbonSvgOptions {
  readonly polygons: ReadonlyArray<{ category: Category; points: string }>
  readonly markers: ReadonlyArray<{ x: number; color: string }>
  readonly focusCat?: Category
  readonly ink: string
  readonly viewX: number
  readonly viewW: number
  readonly pixelWidth: number
  readonly height: number
}

export function buildTrendRibbonSvg(options: TrendRibbonSvgOptions): string {
  const { ink, height } = options
  const parts: string[] = []
  for (const line of [250, 500, 750, 1000]) {
    parts.push(
      `<line x1="${line}" y1="0" x2="${line}" y2="${height}" stroke="${ink}" stroke-opacity="0.15" stroke-width="1" stroke-dasharray="3 3"/>`,
    )
  }
  for (const polygon of options.polygons) {
    const opacity = options.focusCat === undefined || options.focusCat === polygon.category ? 0.85 : 0.25
    parts.push(
      `<polygon points="${polygon.points}" fill="${CATEGORY_COLOR[polygon.category]}" opacity="${opacity}"/>`,
    )
  }
  for (const marker of options.markers) {
    const x = marker.x * 10
    parts.push(
      `<line x1="${round2(x)}" y1="0" x2="${round2(x)}" y2="${height}" stroke="${marker.color}" stroke-opacity="0.28" stroke-width="1" stroke-dasharray="3 5"/>`,
      `<circle cx="${round2(x)}" cy="${height - 1.5}" r="1.5" fill="${marker.color}" fill-opacity="0.7"/>`,
    )
  }
  const scale = options.pixelWidth <= 1200 ? 2 : 1
  const width = Math.max(1, Math.round(options.pixelWidth * scale))
  const pixelHeight = Math.max(1, Math.round(height * scale))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${pixelHeight}" viewBox="${round2(options.viewX)} 0 ${Math.max(0.0001, round2(options.viewW))} ${height}" preserveAspectRatio="none">${parts.join("")}</svg>`
}

export interface TimingRibbonSvgOptions {
  readonly polygons: ReadonlyArray<{ key: string; points: string; color: string }>
  readonly ink: string
  readonly viewX: number
  readonly viewW: number
  readonly pixelWidth: number
  readonly height: number
}

export function buildTimingRibbonSvg(options: TimingRibbonSvgOptions): string {
  const { ink, height } = options
  const parts: string[] = []
  for (const line of [250, 500, 750, 1000]) {
    parts.push(
      `<line x1="${line}" y1="0" x2="${line}" y2="${height}" stroke="${ink}" stroke-opacity="0.15" stroke-width="1" stroke-dasharray="3 3"/>`,
    )
  }
  for (const polygon of options.polygons) {
    parts.push(`<polygon points="${polygon.points}" fill="${polygon.color}" opacity="0.85"/>`)
  }
  const scale = options.pixelWidth <= 1200 ? 2 : 1
  const width = Math.max(1, Math.round(options.pixelWidth * scale))
  const pixelHeight = Math.max(1, Math.round(height * scale))
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${pixelHeight}" viewBox="${round2(options.viewX)} 0 ${Math.max(0.0001, round2(options.viewW))} ${height}" preserveAspectRatio="none">${parts.join("")}</svg>`
}
