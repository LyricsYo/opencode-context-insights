import type { ImagesService, ThemeService } from "./rune.ts"

export interface ThemePalette {
  readonly dark: boolean
  readonly bg: string
  readonly surface: string
  readonly surface2: string
  readonly surface3: string
  readonly text: string
  readonly textStrong: string
  readonly textWeak: string
  readonly textFaint: string
  readonly border: string
  readonly accent: string
  readonly grid: string
}

export function resolvePalette(theme: ThemeService): ThemePalette {
  const dark = theme.IsDark()
  const fallback = (token: string): string => {
    switch (token) {
      case "bg-base":
        return dark ? "#1b1b1e" : "#ffffff"
      case "surface-1":
        return dark ? "#222226" : "#f7f7f8"
      case "surface-2":
        return dark ? "#2a2a30" : "#efeff1"
      case "surface-3":
        return dark ? "#34343c" : "#e3e3e7"
      case "text-base":
        return dark ? "#f2f2f3" : "#1b1b1e"
      case "text-strong":
        return dark ? "#ffffff" : "#111113"
      case "text-weak":
        return dark ? "#b7b7bf" : "#55555f"
      case "text-faint":
        return dark ? "#85858f" : "#777781"
      case "border-base":
        return dark ? "#3a3a42" : "#d6d6dc"
      case "accent":
        return dark ? "#6ea8fe" : "#2f6fed"
      default:
        return dark ? "#85858f" : "#777781"
    }
  }
  const resolve = (token: string): string => {
    try {
      const value = theme.Resolve(token)
      if (typeof value === "string" && value !== "") return value
    } catch {
      // Use the built-in fallback.
    }
    return fallback(token)
  }
  return {
    dark,
    bg: resolve("bg-base"),
    surface: resolve("surface-1"),
    surface2: resolve("surface-2"),
    surface3: resolve("surface-3"),
    text: resolve("text-base"),
    textStrong: resolve("text-strong"),
    textWeak: resolve("text-weak"),
    textFaint: resolve("text-faint"),
    border: resolve("border-base"),
    accent: resolve("accent"),
    grid: resolve("border-weak"),
  }
}

export interface CachedSvg {
  readonly id: number
  tick: number
}

export class SvgCache {
  private readonly cache = new Map<string, CachedSvg>()
  private readonly tickCounter = { value: 0 }
  private readonly max: number

  constructor(
    private readonly images: ImagesService,
    private readonly theme: ThemeService,
    max = 10,
  ) {
    this.max = max
  }

  palette(): ThemePalette {
    return resolvePalette(this.theme)
  }

  get(key: string, build: (palette: ThemePalette) => string): number | undefined {
    const hit = this.cache.get(key)
    if (hit !== undefined) {
      let status = "loading"
      try {
        status = this.images.State(hit.id)?.status ?? "failed"
      } catch {
        status = "failed"
      }
      if (status !== "failed") {
        this.tickCounter.value += 1
        hit.tick = this.tickCounter.value
        return hit.id
      }
      this.images.Release(hit.id)
      this.cache.delete(key)
    }
    let svg: string
    try {
      svg = build(this.palette())
    } catch {
      return undefined
    }
    let id: number | null | undefined
    try {
      id = this.images.FromSvg(svg)
    } catch {
      id = undefined
    }
    if (!id) return undefined
    this.tickCounter.value += 1
    this.cache.set(key, { id, tick: this.tickCounter.value })
    if (this.cache.size > this.max) {
      let oldestKey: string | undefined
      let oldestTick = Number.POSITIVE_INFINITY
      for (const [entryKey, entry] of this.cache) {
        if (entryKey !== key && entry.tick < oldestTick) {
          oldestTick = entry.tick
          oldestKey = entryKey
        }
      }
      if (oldestKey !== undefined) {
        const dead = this.cache.get(oldestKey)
        if (dead !== undefined) {
          this.images.Release(dead.id)
          this.cache.delete(oldestKey)
        }
      }
    }
    try {
      this.images.State(id)
    } catch {
      // A state read is only a readiness hint.
    }
    return id
  }

  clear(): void {
    for (const entry of this.cache.values()) {
      try {
        this.images.Release(entry.id)
      } catch {
        // The host may already have released it.
      }
    }
    this.cache.clear()
  }
}
