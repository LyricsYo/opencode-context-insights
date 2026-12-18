import type { RenderContext } from "../components.ts"
import { renderBrowserSection } from "./browserSection.ts"
import { renderCommandsSection } from "./commandsSection.ts"
import { renderCompactionSection, renderEventsSection } from "./eventsSection.ts"
import { renderFilesSection } from "./filesSection.ts"
import { renderTimingTrendSection } from "./timingSection.ts"
import { renderTrendSection } from "./trendSection.ts"

export function renderDetails(ctx: RenderContext): any[] {
  const nodes = [
    renderTrendSection(ctx),
    renderTimingTrendSection(ctx),
    renderBrowserSection(ctx),
    renderEventsSection(ctx),
    renderCompactionSection(ctx),
    renderFilesSection(ctx),
    renderCommandsSection(ctx),
  ]
  return nodes.filter((node) => node !== null && node !== undefined)
}
