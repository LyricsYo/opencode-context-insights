import { mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { build } from "esbuild"

const pkg = JSON.parse(readFileSync("package.json", "utf8"))

mkdirSync("gui/locales", { recursive: true })

const banner = `/* ${pkg.name} v${pkg.version} · Rune/Psychoscript GUI build */\n`

await build({
  entryPoints: ["src/gui/index.ts"],
  outfile: "gui/init.js",
  bundle: true,
  format: "cjs",
  platform: "neutral",
  target: "es2020",
  external: ["@opencode/plugin", "@opencode/ui", "@rune/signal"],
  banner: { js: banner },
  logLevel: "info",
})

for (const file of readdirSync("locale")) {
  if (!file.endsWith(".json")) continue
  copyFileSync(join("locale", file), join("gui/locales", file))
}

const manifestPath = "gui/plugin.toml"
let manifest = readFileSync(manifestPath, "utf8")
const versionLine = `version = "${pkg.version}"`
if (/^version = ".*"$/m.test(manifest)) {
  manifest = manifest.replace(/^version = ".*"$/m, versionLine)
} else {
  manifest = manifest.replace(/^(id = ".*"|name = ".*")$/m, (line) => `${line}\n${versionLine}`)
}
writeFileSync(manifestPath, manifest)

// Smoke checks: the shipped plugin folder must not require server-only modules or fetch the network itself.
const bundle = readFileSync("gui/init.js", "utf8")
const requires = [...bundle.matchAll(/require\("([^"]+)"\)/g)].map((match) => match[1])
const allowed = new Set(["@opencode/plugin", "@opencode/ui", "@rune/signal"])
for (const id of requires) {
  if (!allowed.has(id)) throw new Error(`gui/init.js requires disallowed module: ${id}`)
}
if (/\bfetch\s*\(/.test(bundle)) throw new Error("gui/init.js must not call fetch directly")
if (bundle.includes("@opencode/plugin/rpc")) throw new Error("gui/init.js must not import the server RPC definition")
if (statSync("gui/init.js").size > 2 * 1024 * 1024) throw new Error("gui/init.js exceeds the 2 MiB host limit")
