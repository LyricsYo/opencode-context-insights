export interface Palette {
  readonly key: string
  readonly dark: boolean
  readonly ink: string
  readonly inkHex: string
  /** Text-base color at the given opacity (0..1). */
  alpha(pct: number): string
  /** Any #RRGGBB/#RRGGBBAA color with its alpha multiplied by opacity (0..1). */
  colorAlpha(color: string, pct: number): string
  readonly textStrong: string
  readonly textBase: string
  readonly textMuted: string
  readonly textFaint: string
  readonly textWeak: string
  readonly borderSoft: string
  readonly borderBase: string
  readonly borderStrong: string
  readonly fill5: string
  readonly fill7: string
  readonly fill8: string
  readonly fill10: string
  readonly fill14: string
  readonly fill16: string
  readonly fill22: string
  readonly fill24: string
  readonly surface1: string
  readonly surface2: string
  readonly bgBase: string
  readonly good: string
  readonly bad: string
  readonly warn: string
  readonly accent: string
  readonly freeTrack: string
}

export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

export function parseHex(color: string): Rgba {
  const raw = color.startsWith("#") ? color.slice(1) : color
  if (raw.length === 3) {
    return {
      r: parseInt(raw[0] + raw[0], 16) || 0,
      g: parseInt(raw[1] + raw[1], 16) || 0,
      b: parseInt(raw[2] + raw[2], 16) || 0,
      a: 255,
    }
  }
  if (raw.length === 6 || raw.length === 8) {
    return {
      r: parseInt(raw.slice(0, 2), 16) || 0,
      g: parseInt(raw.slice(2, 4), 16) || 0,
      b: parseInt(raw.slice(4, 6), 16) || 0,
      a: raw.length === 8 ? parseInt(raw.slice(6, 8), 16) : 255,
    }
  }
  return { r: 128, g: 128, b: 128, a: 255 }
}

const h2 = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0")

export function toHex(color: Rgba): string {
  return `#${h2(color.r)}${h2(color.g)}${h2(color.b)}${h2(color.a)}`
}

/** Multiply a color's alpha by `pct` (0..1). */
export function withAlpha(color: string, pct: number): string {
  const c = parseHex(color)
  return toHex({ ...c, a: c.a * Math.max(0, Math.min(1, pct)) })
}

/** Resolve a theme palette once per theme key; callers cache the result. */
export function buildPalette(
  key: string,
  dark: boolean,
  resolve: (token: string) => string,
): Palette {
  const ink = resolve("text-base")
  const inkHex = toHex({ ...parseHex(ink), a: 255 })
  const alpha = (pct: number) => withAlpha(ink, pct)
  return {
    key,
    dark,
    ink,
    inkHex,
    alpha,
    colorAlpha: withAlpha,
    textStrong: "text-strong",
    textBase: "text-base",
    textMuted: "text-muted",
    textFaint: "text-faint",
    textWeak: "text-weak",
    borderSoft: alpha(0.14),
    borderBase: resolve("border-base"),
    borderStrong: resolve("border-strong"),
    fill5: alpha(0.05),
    fill7: alpha(0.07),
    fill8: alpha(0.08),
    fill10: alpha(0.1),
    fill14: alpha(0.14),
    fill16: alpha(0.16),
    fill22: alpha(0.22),
    fill24: alpha(0.24),
    surface1: "surface-1",
    surface2: "surface-2",
    bgBase: "bg-base",
    good: "#22a06b",
    bad: "#d64545",
    warn: "#c9a227",
    accent: "#5b8def",
    freeTrack: alpha(0.14),
  }
}
