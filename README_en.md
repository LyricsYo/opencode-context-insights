# opencode-context-insights

[简体中文](https://github.com/LyricsYo/opencode-context-insights/blob/main/README.md) · English

[![npm version](https://img.shields.io/npm/v/opencode-context-insights)](https://www.npmjs.com/package/opencode-context-insights) [![GitHub stars](https://img.shields.io/github/stars/LyricsYo/opencode-context-insights?style=social)](https://github.com/LyricsYo/opencode-context-insights) [![license](https://img.shields.io/npm/l/opencode-context-insights)](LICENSE)

**A context insight plugin for [OpenCode](https://opencode.ai) Desktop: see what each request is made of, how full the window is, how the context evolves and compacts step by step, and how the sub-agent fleet divides the work.** Inspired by [dsh-context](https://github.com/bowenliang123/dsh-context).

[`opencode-context-insights`](https://www.npmjs.com/package/opencode-context-insights) provides a session-level view of the context lifecycle, all in one resizable panel in the Desktop sidebar:

- **Overview** — session totals for turns, steps, tokens, cache hits, cost and timing, plus the current request's window usage and auto-compaction threshold.
- **Details** — pick **Live** or any retained step to expand what that request actually assembled, with the context trend, timing trend, events, compactions, file activity and command executions.
- **Fleet** — walk up to the root session and expand the whole sub-agent tree: fleet tree, shared timeline, inspector and delegation links.
- **`/context` command** — open or close the panel without leaving the chat.

[![Context insights panel](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/overview.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/overview.png)

## Install / update

### Install in OpenCode

```bash
opencode plugin add opencode-context-insights
```

Or add it to the global `~/.config/opencode/opencode.json(c)`; OpenCode installs missing packages in the background on startup:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-context-insights"]
}
```

Pin a version with `opencode-context-insights@0.6.0`; install from Git with `opencode plugin add github:LyricsYo/opencode-context-insights`.

Requires **OpenCode Desktop 2.6.4 or newer** (the Rune + Psychoscript GUI plugin stack); on OpenCode Web (OpenCode in a browser) and remote-server windows the GUI panel requires **OpenCode 2.6.6 or newer**, and the remote server itself must also run 2.6.6 or newer. Desktop reads the global config; an entry in a project config only affects windows for that project. The bundled GUI asks for the `server-write` (call this plugin's server RPC) and `embeds` (inline HTML embed previews and isolated browser previews) capabilities; it asks for trust once per server on first load and again after a file update, and since 2.6.6 the plugin is isolated per server and can only reach the server it came from.

### From source

```bash
corepack enable
pnpm install
pnpm build
```

`dist/` (server half) plus `gui/init.js` and `gui/locales/` (the Psychoscript GUI plugin folder) are build artifacts and are not committed, so build after cloning. Then add this directory to `plugins` in `opencode.json(c)` (use your actual path):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["<path-to-opencode-context-insights>"]
}
```

While developing the GUI, load the folder directly with `opencode-desktop --plugin-dir <repo>/gui` (or `--plugin-hot`) to skip the trust prompt; after changing `src/gui/` run `node scripts/build-gui.mjs` (or `pnpm build`) to regenerate `gui/init.js`. After changing `src/host/`, `src/shared/` or `src/index.ts`, run `pnpm build` and restart OpenCode.

[![Context entry in the sidebar + menu](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/entry.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/entry.png)

## Usage

Five entry points, one story:

| Entry | What it does |
| --- | --- |
| **Overview** tab | Session totals, token split, timing distribution, current context and the subagent list. |
| **Details** tab | The context browser draws any request's composition, plus trends, events, file activity and commands. |
| **Fleet** tab | The whole agent family: tree, timeline, inspector and delegation links. |
| **`/context` command** | Toggles the panel from the chat; also listed as **Open context insights** in the command palette. |
| **Sidebar + menu** | Pick **Context Insights** to open the panel as a resizable sidebar page. |

[![Overview tab upper half](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/stats.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/stats.png)

## 📊 Overview tab

### Context Stats

Three summary blocks at the top: **input / output**, **cache hit** (read / write) and **cost** (provider-reported cost first; when a call reports zero or no cost, estimated from models.dev list prices; with subagent sessions, the total is the current session plus the subagent sum with a breakdown). Below them is the stat grid: turns, steps, model replies (model responses with visible text; tool-call-only steps don't count), skill loads, tool calls, command executions, file reads / writes / searches and events, followed by tool-call and event chips.

[![Context Stats card](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/context-stats.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/context-stats.png)

### Token Stats

Session token total (including cache reads) and category shares. The total comes from provider usage; the category split is estimated and scaled to that total. Cache hit rate sits in the corner of the card.

[![Token Stats card](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/token-stats.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/token-stats.png)

### Timing

Seven timing segments: TTFT (model wait), model reasoning, model reply, tool arguments, tool execution, waiting for answers, and overhead. The top highlights active time (excluding answer waits), average output speed and average TTFT, followed by the distribution bar, numbers and slowest tools.

- **Waiting for answers** counts only blocking time in the `question` tool, and is the only segment excluded from active time.
- **TTFT** runs from request start to the first content block; OpenCode does not store first-token time, so it is an approximation.
- Per-step / per-turn breakdowns live in the timing trend on the **Details** tab.

[![Timing card](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/timing.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/timing.png)

### Current Context

Current request context overview: provider-reported prompt as a share of the model window, remaining window, output reserve, auto-compaction threshold (red vertical line with a percentage label, with the trigger value and share repeated in the legend), and a stacked bar plus legend broken down by category.

- The compaction line is computed from `compaction.buffer` (default 15% of the window, at least 16k); `compaction.auto=false` shows as "Off".
- The total always comes from the latest **completed** step's provider-reported prompt. While a request is running, the card keeps showing the previous request's total and split instead of an estimate for the new one.

[![Current Context card](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/current-context.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/current-context.png)

### Subagents

Child sessions spawned by the current session, oldest first, showing status, cost (provider-reported, estimated from models.dev when zero or missing) and input / output tokens. The list caps at 420px and virtualizes rows with a draggable scrollbar. Clicking a row switches to the **Fleet** tab and focuses that agent; you can also press **Open** in the inspector to open the child session in the current window.

[![Subagents list](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/subagents.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/subagents.png)

## 🧱 Details tab

### Context Browser

Pick **Live** (the next request) or any retained step to see what that request actually assembled. Nine categories are collapsed by default: system prompt, tool definitions, user messages, injected context, skill injections, assistant messages, reasoning, tool calls and tool results. Each shows item count, estimated tokens and share; expanding reveals every item's full content.

- **Tool rows** show call counts and source chips (`core` / `mcp:<server>` / tool namespace; the request payload has no source field, so it is inferred from the name), sortable by size / call count / name.
- **Tool calls / results**: expanding a call row shows its arguments; expanding a result row shows arguments, status, result body and line count, with a **Raw / Markdown** toggle.
- **Attachments**: images and files in messages render as cards with dimensions, openable in Desktop preview or the system opener, and are excluded from the token split.
- **Compare**: category rows can switch to "vs previous step / vs previous turn", showing ±items and ±tokens.
- **Flat**: lays every item out in request order, tagged with `#position` and `Tturn Sstep`.
- Steps recorded before the plugin was installed have no system / tools snapshot and only show messages; tool results truncated by the host are marked "Truncated".

[![Context Browser](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/browser.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/browser.png)

[![Expanded tool result](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/browser-tool-result.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/browser-tool-result.png)

### Context trend

One horizontal stacked bar per step or turn, split into the nine categories.

- Expanding a category in the browser keeps only that category and rescales the axis; collapsing restores all.
- Switch **by step / by turn** and **total / delta**; the **duration curve** overlays a high-contrast pink line whose right-hand scale matches the peak (active time only, excluding answer waits).
- **Adaptive** scales bars and axis to the visible range and follows scrolling; **Overview** squeezes the whole session into one stacked ribbon with wheel zoom around the pointer, Shift+wheel or horizontal-gesture pan and `×N` fit reset (wheel only works over the chart surface; `Ctrl/Meta` is ignored; a draggable scrollbar appears when zoomed past the pane; the normal chart does not take horizontal wheel input and relies on its scrollbar); top step ticks appear every five steps, overview top and bottom carry step / turn ticks, and turn labels only render when their block fits, with alternating light and dark backgrounds between turns.
- Hover highlights input / output / cache rate and lists the category split; clicking a bar pins it to the browser; hovering a bar or turn label previews that step in the browser below and scrolls the timing trend to match.
- **Timeline flags** mark compaction, skill, model/agent switch, question, subagent and failure events, plus the longest step and biggest jump within each compaction interval, on the request that first carries them. One glyph per bar shows the highest-priority kind; a +N badge marks additional kinds, and hover lists them all. Both the normal chart and overview connect each flag to its bar or ribbon with a dashed pole. **Overview** folds neighbouring or dense flags into a single-row clickable band sized to the panel; when space allows a marker shows up to three flags with a +N badge for kinds beyond the cap, each icon sitting exactly over the step it selects. Hovering the ribbon previews the containing bucket's range; hovering or pinning a bucket highlights its ribbon range and shows the representative step plus the bucket-wide summary, and a flag opens a structured tooltip: a merged bucket lists each kind with its count and peak values, a single step also names its first events, and both add a locate hint. The ‹ › buttons in the note line jump step by step through every flagged step, independent of overview packing; clicking a kind in the milestone legend shows only that kind, clicking it again restores all, and the filter applies to bar flags, overview markers, tooltips and the detail list, with the active filter and a clear button shown in the note line. Flag triggers, legend items, filters and previous/next buttons are focusable and activate with Enter / Space. The normal chart, overview and timing chart surfaces support arrow keys / Home / End / Enter / Space (moving between flags in the overview band with arrow keys / Home / End and opening rich tooltips from the keyboard are not implemented). Hover tooltips appear immediately, dismiss on scroll or resize, and a merged bucket lists at most five kinds before the +N line. The selected step describes each flag's concrete event.
- Three Step brief rows sit under the chart: **User / In / Response**, fixed-height with clipping, each jumping to the matching context.

[![Context trend](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/trend.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/trend.png)

### Timing trend

One stacked bar per step or turn, split into TTFT / reasoning / reply / tool arguments / tool execution / overhead. Bar heights and the axis exclude answer waits, which are listed separately in the hover detail. Supports horizontal scrolling, adaptive and overview modes; overview adds wheel zoom, Shift+wheel / horizontal-gesture pan, plus top step and bottom turn ticks. Clicking selects a step and highlights active time and output speed. The two charts are linked: click a bar or turn label in either one and the other selects and scrolls to it.

[![Timing trend](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/timing-trend.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/timing-trend.png)

### Context events

Compactions, skill loads, system injections, model / agent switches, questions, subagents, failures and interruptions, filterable by type. Rows are virtualized with a draggable scrollbar; each row shows type, T/S position, ±tokens and time. Clicking an injection / skill / compaction row jumps to the matching place in the browser.

[![Context events list](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/events.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/events.png)

### Compactions

Full timestamps, reason, prompt size before and after, and tokens reclaimed. Clicking a record locates its summary in the browser.

[![Compactions card](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/compactions.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/compactions.png)

### File activity

Read / write / search counts and `+added / −removed` lines per file, merging relative and absolute paths automatically.

- Filter **All / Read / Written / Searched / Images**, search by path, and sort by count / lines / latest / path / name.
- Clicking the file name previews previewable types in Desktop (pointer cursor and hover highlight); clicking a directory or empty row space still expands / collapses. Files that no longer exist are struck through and can't be previewed.
- Local workspace HTML opens in Desktop's isolated browser preview first (relative styles, scripts and images load normally); when that is unavailable, the preview layer renders an inline HTML embed instead (scripts still run isolated, but relative assets do not load). On web/remote builds without isolated browser or embed services, the Context preview layer uses OpenCode's native Files static HTML preview instead (no script execution, no external styles or assets, and JS-generated content does not appear). Markdown, images / SVG and other previewable text / code render in the Context panel's preview layer (native Markdown, the image viewer with zoom on click, and the Desktop Files code viewer via `codeView`). On web/remote builds Markdown and images fall back to the server's `/api/fs/read/...` route when local workspace reads are unavailable. Files outside the project folder also open in the preview layer through the native Files viewer.
- On desktop the preview overlays Context while keeping the Context panel mounted, so closing it with the back button or Escape restores the same tab, scroll position, selected step and filters. Switching between the Overview / Details / Fleet tabs also keeps each tab's previous scroll position, including nested scroll lists. In narrow windows the preview opens as a sidebar view while the cached Context view stays mounted. Failed previews offer Retry; workspace files also offer **Open source / Open in default app** in the header. Known limit: natively rendered Markdown does not show workspace-local inline images, though relative links still resolve from the document's folder.
- Expanding a file shows each operation's tool, match / line counts, additions and deletions, time and `Tturn Sstep`; nested shell / read / write / edit / grep calls inside Code Mode also count.

[![File activity](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/file-activity.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/file-activity.png)

### Command executions

All / failed / slow / background filters (with counts), search by command / description / directory / program, latest / slowest sorting, and a program dropdown.

- Rows show status icons, nested / background badges, multiline / heredoc / inline markers and duration; rows are virtualized with a draggable scrollbar.
- Clicking a row expands the full command and output, with **Reveal** jumping to the matching tool result in the browser.
- **Worth a look** at the top surfaces the slowest, most failing, most repeated and background runs; click to apply a filter, click again to clear.

[![Command executions panel](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/commands.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/commands.png)

## 🚢 Fleet tab

Walk up from the current session to the root, then expand the whole sub-agent tree.

### Fleet tree

One card per agent: status dot, title, agent / model, input↑ / output↓ tokens, cost (provider-reported, estimated from models.dev when zero or missing), context composition bar, duration, steps and share of the model window. Parents are centered above their children and leaves share the width; when wider than the sidebar the tree wraps into rows and keeps the connectors. Siblings sort oldest first and children sit right below their parent.

[![Fleet tree](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/fleet-tree.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/fleet-tree.png)

### Timeline

The default view. One row per agent, ordered like the fleet tree; the horizontal axis is a compressed shared timeline, where each bar is that agent's active window and overlaps mean parallel work. The **Parallel** strip at the top buckets concurrency over time and reports the peak.

- `question` waits don't count as active, and a parent waiting on a `subagent` / `task` result doesn't count as active either.
- Idle spans with no active agent collapse, with orange dashed boundaries and dots; hovering shows the hidden duration.
- **Adaptive** widens the timeline to 1px per 5 active seconds and pins the label column and Parallel header; **Overview** squeezes the canvas to the panel width so the whole fleet fits on one screen, with wheel zoom, Shift+wheel / horizontal-gesture pan and `×N` fit reset.
- Top chips show **active time** (parallel spans counted once) and **active time (summed)** (parallel work counted once per agent). Curved arrows between parent and child are delegation links, highlighted end-to-end on hover; an orange "now" line appears while work is active.

[![Fleet timeline](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/fleet-timeline.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/fleet-timeline.png)

### Inspector

Details for the pinned or hovered agent: status, tokens, cost, duration, steps, window share, model config (agent, provider/model and session ID), context category legend, the prompt sent and all messages (prompt / reply / skill / context, newest first, loaded in virtualized pages with a draggable scrollbar). Non-current sessions offer **Open**.

[![Fleet inspector](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/fleet-inspector.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/fleet-inspector.png)

### Delegation links

Reads `subagent` / `task` tool calls from the parent session: matches the `sessionID` in tool-result metadata first, then falls back to `sessionID:` in tool output, child session title vs `description`, first prompt and creation time. A child inspector shows "Delegated by" with parent, time and task description; the parent inspector lists **Delegations**, and clicking a row pins that child. Unmatched calls still appear but are marked as not navigable.

[![Delegation records](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/fleet-delegation.png)](https://raw.githubusercontent.com/LyricsYo/opencode-context-insights/main/docs/fleet-delegation.png)

## Development

```bash
corepack enable
pnpm install
pnpm check      # typecheck + tests + coverage (44 gated files at 100%)
pnpm build      # emits dist/index.js, dist/rpc.js, gui/init.js and gui/locales/
```

Tests are organized by layer: `tests/host`, `tests/shared` and `tests/gui`. GUI tests use pure logic / fake nodes and render harnesses, so no Desktop instance is needed; after changing `src/gui`, run `node scripts/build-gui.mjs` or `pnpm build` to refresh `gui/init.js`.

## Like it?

If this plugin helps you see what your agent is carrying, star it on [GitHub](https://github.com/LyricsYo/opencode-context-insights) — issues and PRs are welcome.

## License

[MIT](LICENSE)
