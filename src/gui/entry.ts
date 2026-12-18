import * as plugin from "@opencode/plugin"
import * as ui from "@opencode/ui"
import { createWindowPlugin } from "./controller.ts"

module.exports = createWindowPlugin(plugin as any, ui as any)
