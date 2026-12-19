import { readFileSync } from "node:fs"

export type Translate = (key: string, params?: Record<string, string | number>) => string

const en = JSON.parse(readFileSync("locale/en.json", "utf8")) as Record<string, string>
const zh = JSON.parse(readFileSync("locale/zh.json", "utf8")) as Record<string, string>

export function makeTranslate(active: "en" | "zh" = "en"): Translate {
  const dict = active === "zh" ? zh : en
  return (key, params) => {
    let text = dict[key] ?? en[key] ?? key
    if (params) for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{{${name}}}`, String(value))
    return text
  }
}
