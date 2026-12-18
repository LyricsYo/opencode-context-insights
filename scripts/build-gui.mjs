import { copyFile, mkdir, rm } from "node:fs/promises"
import { build } from "esbuild"

await rm(new URL("../gui/init.js", import.meta.url), { force: true })
await build({
  entryPoints: ["src/gui/entry.ts"],
  outfile: "gui/init.js",
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2020",
  external: ["@opencode/plugin", "@opencode/ui"],
  logLevel: "info",
})
await mkdir(new URL("../gui/locales/", import.meta.url), { recursive: true })
for (const lang of ["en", "zh"]) {
  await copyFile(new URL(`../locale/${lang}.json`, import.meta.url), new URL(`../gui/locales/${lang}.json`, import.meta.url))
}
console.log("Native GUI built (gui/init.js + gui/locales)")
