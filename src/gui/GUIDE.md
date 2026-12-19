# GUI migration guide (Psychoscript)

The GUI half lives in `src/gui/` and is bundled by `node scripts/build-gui.mjs` into `gui/init.js`
(CommonJS, externals: `@opencode/plugin`, `@opencode/ui`, `@rune/signal`). It runs in the
Psychoscript VM: **no DOM, no CSS, no fetch, no Node APIs**. Build nodes with `ui.*` from
`src/gui/host.ts`. Handlers are wrapped with `r.view.Handler(fn)`.

## Core files
- `host.ts`: `ui`, `plugin`.
- `state.ts`: `Env`/`Runtime`, `Dataset` (`r.ds`: `info`, `messages`, `headers`, `header`,
  `snapshot`, `config`, `children`, `cache`, `timers`, `loaded`, `loadingHistory`), `FleetState`.
- `env.ts`: `Env` services (`Sessions`, `Models`, `Server`, `Layout`, `Tabs`, `Toast`, `I18n`,
  `Theme`, `Images`, `Workspace`, `Links`, `System`, optional `Contracts`/`Embeds`), editors (`env.editors.browserQuery`,
  `rowQuery`, `fileQuery`, `commandQuery`), `env.setUiField(ui, key, value)` (mutates + bumps ui
  revision + redraws), `env.setQuery(key, text)`, `env.setView(sid, view)`,
  `env.previewFile(path, sid, dir)`, `env.openFleetChild(id)`, `env.copyText(text)`,
  `env.openExternal(url)`, `env.toast*`, `env.ensure*`, `env.refresh(sid, serverId, dir)`.
- `render.ts`: `RenderCtx` (`r.env`, `r.view`, `r.props`, `r.sessionId`, `r.serverId`,
  `r.directory`, `r.ui`, `r.palette`, `r.width`, `r.height`, `r.dark`, `r.reducedMotion`, `r.ds`),
  primitives (`Section`, `Card`, `Stat`, `Dot`, `Chip`, `ChipRow`, `PressButton`, `Segment`,
  `ToggleButton`, `StackedBar`, `Pre`, `SearchField`, `SelectControl`, `ScrollList`, `Muted`,
  `Faint`, `Good`, `Bad`, `Warn`, `Accent`, `alphaOf`, `hex`, `colorWithAlpha`, `handler`, `kids`).
- `derive.ts`: `sessionBaseOf(env, ds, view)` returns cached `SessionBase` (`info`, `messages`,
  `index`, `steps`, `stepByID`, `turnCount`, `latest`, `latestDone`, `events`, `tokenSteps`,
  `tokenTurns`, `turnStepCounts`, `tools`, `generated`, `tokenView`, `tokenStats`, `timing`,
  `stepTiming`, `turnTiming`, `compactions`, `children`, `childrenCost`, `sessionSpan`,
  `lastAgent`, `topTools`, `costStats`). Also `currentContextOf(env, ds, base)`, `indexOf`,
  `childrenOf`, `costChildrenOf`, `buildStepBrief`, `EVENT_KINDS`.
- `panelSupport.ts`: UI state `PanelUiState` (mutate fields then `env.setUiField` or
  `env.commitUi()`), `PanelMemory` (`env.memory(sid)`), hot-state snapshot helpers
  (`serializePanelMemory`/`restorePanelMemory`), constants (`LIST_PAGE`, `STEP_OPTION_MAX`,
  etc.), `stackedRibbon`, `visibleWindowOf`, `revealScrollLeft`, caches.
- `colors.ts`, `styleMetrics.ts`, `fleetModel.ts`, `milestoneText.ts`, `ribbonLayout.ts`,
  `trendTicks.ts`, `overviewZoom.ts`, `paging.ts`, `palette.ts`.
- `sections/overview.ts` (done), `sections/browser.ts` and `sections/fleet.ts`; `preview.ts` owns the
  preview layer (HTML browser/embed, Markdown, images, `codeView` code preview) rendered inside
  `panel-root` over the memoized `panel-context` subtree on desktop (and the `preview` instance
  panel on narrow windows); preview-only redraws fire `env.previewChanged`, not `env.changed`.
  It shares `previewFileWith` with `env.ts`; file preview kinds/instance ids/link resolution live in
  `panelSupport.ts`. Preview hot state uses `previewHotState`/`restorePreviewHotState`.

## Rules
- Never import `solid-js`, old `src/client/**`, `@opencode/plugin/rpc`, or call `fetch`.
- `view.Memo(key, version, build)` caches a subtree. Put every value the subtree reads into
  `version` (e.g. `r.env.state.rev.structure`, `r.env.state.rev.ui`, `r.palette.key`, width,
  selected ids, expanded ids). `r.ui` is mutated in place; read fields at build time and include
  them in the version.
- Use `r.env.state.rev` keys: `data` (info/headers/snapshot/price), `structure` (messages/header
  list), `settle` (stream tail), `ui` (selection/filters/limits), `hover` (chart hover), `fleet`.
- `r.view.Memo` callbacks must be synchronous. Async work: `env.ensure*` (already called by
  `panel.ts`) or `env.refresh`; for lazy per-row work like header detail or file checks use
  `spawnTask` from `data.ts` and `requestJson`/`rpcCall` helpers.
- Rune has no `globalThis`, `window`, `document` or `process`: call the declared globals
  `setTimeout`/`clearTimeout`/`setInterval`/`clearInterval` directly (only guard `.unref` when a
  Node-hosted timer handle is an object).
- Panel tabs keep their own mounted scroll viewports (`panel-body` > `panel-scroll:<tab>` pinned
  on all four edges, inactive `opacity: 0` + `disabled: true`) and a per-tab body memo frozen at
  its last active version. Never unmount an inactive tab: Rune deletes a scroll viewport's offset
  when its NodeId leaves the tree, so remounting loses the main and nested list scroll positions.
- Mutating UI state: set fields on `r.ui` then call `r.env.setUiField(r.ui, "key", value)` (it
  also redraws) or call `r.env.commitUi()` after several changes. Do not mutate without redraw.
- Search fields use the shared Editors: `SearchField(r, { editor: r.env.editors.fileQuery, ... })`.
  `env.syncEditors` only runs on the first render, session switches and hot restore; ordinary renders
  must never overwrite editor text (typing lands in the Editor first and `.Changed` updates the active
  session UI). Keep the matching `Editor.Version()` in the memo version of every subtree containing a field.
- Selects use `SelectControl(r, { value, options, onChange })` (`ui.select` host-drawn).
- Custom text segments/toggles use `PressButton`/`Segment`/`ToggleButton` (`ui.segmented` is
  icon-only).
- Long lists: `ScrollList(r, { maxH: 420, onScroll }, ...)`; on `nearScrollBottom(event)` call
  `r.env.setUiField(r.ui, "<limitKey>", nextLimit(r.ui.<limitKey>, total))`.
- Expandable rows: keep the open id in `r.ui` (e.g. `fileOpen`, `commandOpen`, `browserOpen`) or
  a local per-render `Set` cached in `r.ds.cache`/module-level bounded Map, add the id to the
  row's `version`, toggle with `env.setUiField`.
- Charts: `ui.surface({ image: Images.FromSvg(svg), fit: "fill", w, h, onPointerDown/Move/Up,
  onScroll, onKeyDown })`; put `Images.State(image).status` in the memo version. Keep at most a
  few active SVGs and call `images.Release(old)`. Text/ticks/flags are native `ui.text` nodes.
  Prefer native `ui.box` scroll for lists/tree stage.
- Colors: semantic tokens for text/icons; `ui.hex(...)` for alpha/fixed colors via `r.palette`
  (`r.palette.alpha(0.14)`, `r.palette.colorAlpha(hex, 0.2)`, `r.palette.*`).
- Keep old feature behavior and all `T("...")` keys from `locale/en.json` (same keys in zh).
- Code must be strict TypeScript (`noUnusedLocals/Parameters` on). Import types with `import type`
  where possible. `ui` is `any`, so validate prop names against
  `node_modules/@opencode/plugin/gui-experimental/opencode.d.ts` (align: start|center|end|stretch;
  justify: start|center|end|between; pin numbers only; surface events include x/y/nx/ny/dx/dy/
  shift/mod/ctrl/meta; scroll events include y/maxY/fy; box onScroll is available; surface
  onScroll consumes the wheel).

## References
- The pre-migration SolidJS UI and models live in git history (`git show HEAD:src/client/...` before the migration commit is committed).
- Shared analysis: `src/shared/*.ts` (reuse directly).
- API contract: `C:/Users/Lyrics/AppData/Local/Temp/opencode/opencode-2.6.3/packages/desktop/crates/opencode-plugin-spec/docs/api.md`,
  types `node_modules/@opencode/plugin/gui-experimental/opencode.d.ts`, built-in examples
  `.../packages/desktop/plugins/context/*.js`.
