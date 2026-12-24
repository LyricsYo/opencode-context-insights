# OpenCode v2.6.4+ / v2.6.6（Rune + Psychoscript）迁移方案

目标：把 `opencode-context-insights` 的 GUI 与打包方式完整迁移到 OpenCode Desktop v2.6.4+（Web/远程服务器窗口从 v2.6.6 起加载 GUI）的 Rune + Psychoscript 插件体系，**恢复现有全部功能与视觉呈现**（总览 / 详情 / 编队三个页签、`/context` 命令、菜单入口、文件预览、全部图表与交互、中英文文案）。

服务端半部分（分析用 host RPC、header 快照/存储）基本保留，主要工作是新增 Psychoscript GUI 半部分、替换打包入口，并把旧 SolidJS 客户端对宿主内存数据源的依赖改为 REST + host RPC + SSE。

---

## 0. 结论先行

- **可行**：现有全部功能都能在新 API 1.22（插件清单 contract 1.22）上实现；`src/shared/*` 的纯分析逻辑和测试绝大多数可以原样复用（编译进 GUI bundle）。
- **必须重写的部分**：`src/client/**`（SolidJS + DOM/CSS + `@opencode/plugin/gui`）全部替换为 Psychoscript 节点树与显式状态层；`vite.config.ts` 和 `@opencode/plugin/gui/vite` 移除；`package.json` 的 `./gui-experimental` 改指向 `./gui/plugin.toml`。
- **必须适配的数据层**：`data().session.*`、`props.session.server.data`、`client.rpc`、`data().listen` 消失，改为：
  - REST：`Server.RequestAsync("GET", ...)` 拉会话、分页消息、会话列表、配置；
  - RPC：`Server.RpcAsync("opencode-context-insights", method, input)` 调现有 host 方法；
  - 事件：`Server.OnEvent("session.", { server })` + 节流合并。
- **必须重做的视觉层**：无 CSS/DOM/SVG 节点；用 `ui.*` 节点重建布局/卡片/列表/控件，用 `Images.FromSvg` + `ui.surface` 重建趋势图、耗时趋势图、编队时间轴，原生节点叠加文字/坐标/旗标/提示。颜色用语义 token 或 `ui.hex("#RRGGBBAA")`，字体/间距/圆角/透明度按旧 CSS 数值逐项对齐。
- **无法 100% 像素级一致的部分**：输入框、下拉框、滚动条、焦点环、tooltip 由 Rune 宿主绘制，样式不可自定义；旧 `scrollIntoView` / `scrollLeft` 编程式滚动无等价 API（用 `ui.virtualList` 行内标记、JS 视口与固定布局补偿，仍有残余差异）；流式增量从本地应用变为事件驱动的尾部拉取。这些均在下文给出补偿方案和明确的残余差异。

---

## 1. 平台变化与硬约束

### 1.1 旧栈 → 新栈

| 旧实现 | v2.6.4+ 新机制 | 迁移影响 |
| --- | --- | --- |
| `@opencode/plugin/gui` + SolidJS + JSX + CSS | Psychoscript：`plugin.defineWindow(ctx)` + `ui.*` 节点 + `view.Memo` | 整个 `src/client` 重写 |
| `vite build` 产出 `dist/gui-experimental.cjs` | 包 `exports["./gui-experimental"]` 指向 `gui/plugin.toml`；Desktop 直接读包目录内 `.js` | 旧 `.cjs` 被拒绝并告警；删除 Vite GUI 构建 |
| `props.session.server.data` / `session.message.list/sync/loadMore` | REST `GET /api/session/:id`、`GET /api/session/:id/message?limit=&order=&cursor=`、`GET /api/session?parentID=&limit=&cursor=`、`GET /api/config` | 自建 `data.ts` 缓存、分页、合并、节流 |
| `client.rpc(ContextRpc).method(...)` | `Server.RpcAsync(rpcId, method, input, options)` → `Promise<ServerResponse>`；输出通常在 `res.json.output` | GUI manifest 需声明 `capabilities = ["server-write"]` |
| `data().listen(...)` | `Server.OnEvent(prefix, { server })` → Signal<ServerEvent{type,data,serverId,directory}> | 仅在 step/execution/compaction 完成时触发刷新（`STRUCTURE_MS=150ms` 合并），过程中不拉取数据 |
| `ctx.layout.open/close/state` | `Layout.OpenPanel/ClosePanel/PanelState`，`mode: "select"` | 保留不替换 preview 的打开语义；`PanelState === "visible"` 判断 |
| `ctx.tabs.open({server,id},{focus:true})` | `Tabs.Open({ server, sessionId, focus: true })` | Fleet 检查器“打开” |
| `ctx.links.open/exists`、`ctx.system.openExternal` | `Workspace.OpenFile/StatAsync/Relative`、`Links.Open/Exists`、`System.OpenExternal` | 文件预览/存在检查按本地工作区/远程分流 |
| `ctx.system.copy(...).then(...)` | `System.CopyText(text)`（同步、无返回值） | `env.copyText` 返回 boolean：仅同步抛错时为 false，此时显示 Error toast；成功 toast 仍为乐观提示，见 9 节 |
| `ctx.ui.Markdown` / `Code` | `ui.markdown({source})` / `ui.code({content,language})` | 保留 raw / Markdown / JSON 切换 |
| CSS `color-mix(currentColor …)`、自定义 hex | 语义 token + `ui.hex("#RRGGBB")`/`#RRGGBBAA` | 建主题调色板解析器，按主题缓存 |
| DOM `scrollLeft`、`scrollIntoView`、`ResizeObserver` | `scrollX/scrollY` + `onScroll`(x/y/maxX/maxY/fy)、`ui.virtualList`（`ScrollList` + 自定义可拖动/点击垂直滚动条 + `scrollToIndex` + `onVisibleRows`）、`onDrag`、`Layout.ScrollGet/Set`（只存数值，不恢复滚动） | 图表用 JS 视口状态；列表虚拟化并按可见行请求分页；精确像素恢复不可用 |
| CSS hover/transition | `hover`/`press`/`selected`/`hoverTransition`/`hoverGroup`/`revealOnHover` | 逐项映射；`view.reducedMotion` 时关闭动效 |

### 1.2 运行时硬约束（影响设计）

- GUI 是沙箱 JS VM：**无 DOM、无 CSS、无文件/网络全局**；只通过宿主服务访问外部世界。不要依赖 `fetch`、`atob`（`shared/media.ts` 已改为纯 JS base64 解码，host price loader 已隔离 `fetch`）、Node API。
- **64 MB 堆上限**、每次脚本进入约 **250 ms** 时间预算；必须分页、归一化裁剪、缓存有界、节流重算、用 `view.Memo` 缩短路径。
- `Images` 每插件 VM 有约 32 个图片句柄预算（内置 context 插件注释明确提到）；SVG 图表/链接图片需 LRU 释放，勿每次 hover 分配新图。
- 插件文件夹只允许 `plugin.toml`、`*.js`、`locales/*.json`、`icons/*.svg`；单文件 ≤2 MiB、总大小 ≤16 MiB、文件数 ≤512。不要依赖同目录其他资源。
- 第三方/包安装插件默认拒绝特权能力；首次运行按文件 SHA-256 征求信任，文件变更后需重新授权（开发时用 `--plugin-dir` / `--plugin-hot` 避免频繁授权）。
- GUI 包插件在 2.6.4 仅由 **本地 sidecar** 发现；2.6.6 起 Web（wasm32）和远程 `opencode serve` 也会加载（宿主通过 `GET /api/plugin/gui?include=files` 拉取插件文件，仍受上面的文件数量/大小/扩展名限制），并按来源服务器隔离信任/Store/Secrets 与网络/RPC 目标；插件只能访问其来源服务器（Web/自带服务器允许 `local`/`sidecar` 别名）。

---

## 2. 目标产物与工程结构

### 2.1 目录与构建产物

```text
opencode-context-insights/
├─ gui/                          # 发布到 npm 的 Psychoscript 插件目录
│  ├─ plugin.toml                # id/version/contract/capabilities
│  ├─ init.js                    # 由 scripts/build-gui.mjs 生成的单文件 CJS bundle
│  ├─ locales/en.json            # 由 locale/en.json 复制
│  ├─ locales/zh.json            # 由 locale/zh.json 复制
│  └─ tsconfig.json              # 可选：继承 @opencode/plugin/gui-experimental/tsconfig.json
├─ src/
│  ├─ index.ts                   # server 入口（不变）
│  ├─ host/                      # hook、RPC、header storage（基本不变）
│  ├─ shared/                    # 纯分析逻辑（复用；拆分 server-only 依赖）
│  │  ├─ rpcContract.ts          # 新增：RPC id/method/HEADERS_MANY_MAX 纯常量
│  │  └─ ...
│  └─ gui/                       # 新增：GUI TypeScript 源码（esbuild 打包）
│     ├─ index.ts                # defineWindow：面板/命令/菜单/事件订阅
│     ├─ services.ts             # 服务包装、主题、图标、通知
│     ├─ store.ts                # 会话缓存、UI 状态、revision、LRU、BindHotState
│     ├─ data.ts                 # REST 分页/合并、RPC、config、prices、事件节流
│     ├─ models/                 # 由 shared 纯函数投影出的视图模型（trend/timing/browser/fleet/...）
│     ├─ ui/                     # 节点构建器（primitive + sections + charts）
│     └─ platform.ts             # 运行环境/服务注入接口（便于 Node 测试）
├─ scripts/
│  ├─ build-host.mjs             # 现有 host 构建（保留）
│  └─ build-gui.mjs              # 新增：esbuild 打包 GUI + 复制 locale + 校验 manifest
├─ locale/{en,zh}.json           # 文案源（保留）
└─ tests/                        # shared/host 保留；client 改为 gui 纯逻辑/节点测试
```

落地实现与初始规划的目录名略有差异：实际 `src/gui` 为扁平模块（`data.ts`/`env.ts`/`state.ts`/`derive.ts`/`render.ts`/`panelSupport.ts`/`preview.ts`/`browserModel.ts`/`trendModel.ts`/`timingModel.ts`/`fleet*.ts`/`paging.ts` 等 + `sections/`），没有 `services.ts`/`store.ts`/`models/`/`ui/`/`platform.ts`；环境与服务注入在 `env.ts`，UI primitives 在 `render.ts`，详情组件在 `detailsParts.ts`。

### 2.2 `package.json` 变更

- `dependencies.@opencode/plugin`: 先升到 `2.6.4`，再同步到 `2.6.6`；`devDependencies.@opencode/client`: 同步到 `2.6.6`（仅类型）；移除 `solid-js`、`vite`、`vite-plugin-solid`、`jsdom`。
- `exports`：
  ```json
  {
    ".": "./dist/index.js",
    "./gui-experimental": "./gui/plugin.toml",
    "./rpc": "./dist/rpc.js"
  }
  ```
  （根 `./locale/*.json` 可删；若担心旧消费者可保留，但 GUI 运行时只读 `gui/locales`。）
- `files`: `["src", "dist", "gui"]`。
- `scripts`：`build = node scripts/build-host.mjs && node scripts/build-gui.mjs`，`prepare` 同步；删除 Vite；`lint`/`typecheck`/`check` 覆盖 `src/gui` 与新的测试。
- 删除 `vite.config.ts`；`tsconfig.json` 移除 `src/client/**/*.tsx` 排除，新增 GUI 专用类型检查配置。

### 2.3 `gui/plugin.toml`

```toml
#:schema ../node_modules/@opencode/plugin/gui-experimental/plugin.schema.json
id = "opencode-context-insights"
name = "Context Insights"
version = "0.6.0" # 与 package.json 同步（由 build-gui 校验）
contract = "1.22"
description = "Context composition, window usage, evolution, compaction and the sub-agent fleet"
entry = "init.js"
capabilities = ["server-write", "embeds"]
```

- `id` 与 server 插件 `Plugin.define({ id: "opencode-context-insights" })`、npm 包名保持一致，避免 `Server.RpcAsync`/trust/provenance 对应不上。面板内部 id 为 `context`（完整 key 为 `opencode-context-insights:context`），文件预览实例面板 id 为 `preview`，与内置 `context` 插件不冲突。
- 需要 `server-write`（`Server.RpcAsync` 是 POST；价格抓取保留在 server 端，GUI 不申请 `network`）和 `embeds`（2.6.4 契约 1.22：`Contracts.Use("browser")` 的 HTML 隔离预览与 `Embeds.CreateAsync` 的内联 HTML 兜底）。`embeds` 会让首次加载的信任提示多出 “Open and control embedded web views and browser tabs”。
- 不需要持久 `[[stores]]`：旧面板状态本就只在运行期存在。用 setup 闭包 + `ctx.BindHotState` 保存普通对象；热重载保留 UI 状态，缓存重新拉取。若后续希望跨重启持久化再加 `[[stores]]` + `Store.SessionValue`。

### 2.4 构建脚本（`scripts/build-gui.mjs`）

1. 读取 `package.json.version`，校验/生成 `gui/plugin.toml` 的 version 与 package 同步。
2. 用 esbuild 打包 `src/gui/index.ts`：
   - `bundle: true`、`format: "cjs"`、`platform: "neutral"`、`target: "es2020"`（兼容 Psychoscript 语法子集，必要时降到 `es2019`）；
   - `external: ["@opencode/plugin", "@opencode/ui", "@rune/signal"]`：这三个由宿主 `require` 提供，**必须原样保留**；
   - 禁止把 `@opencode/plugin/rpc`、服务端 Node 模块、`solid-js`、CSS 打进 GUI；
   - 输出 `gui/init.js`（当前约 549 KB，仍远低于 2 MiB 单文件限制）。
3. 复制 `locale/en.json`、`locale/zh.json` 到 `gui/locales/`（键名保持不变）。
4. 断言 `gui/init.js` 仅包含允许的宿主 `require`，且没有 `fetch(`/`@opencode/plugin/rpc` 等禁用引用（构建后 smoke check）。

### 2.5 类型检查

- `@opencode/plugin` 2.6.6 自带 `gui-experimental/opencode.d.ts`（契约 1.22）、`types/plugin.d.ts`、`types/ui.d.ts`、`plugin.schema.json`、`tsconfig.json`。
- 实际类型检查使用根级 `tsconfig.json` / `tsconfig.lint.json`（`src`+`tests`+`scripts`，启用 `noUnused*`）与 `tsconfig.tests.json`，`require`/`task` 通过 `src/gui/ambient.d.ts` 约束；没有单独的 `tsconfig.gui.json` 或 `gui/tsconfig.json`。
- 保留 `npm run check`：依次执行 lint 类型检查、tests 类型检查与 vitest coverage（每文件 100% 阈值）。

### 2.6 服务端半部分（`src/host` / `src/index.ts`）

保持接口与数据兼容，仅做最小适配：

- `Plugin.define`、`ctx.session.hook("context")`、`ctx.rpc.register(ContextRpc, handlers)`、`ctx.storage`（`get/set/remove/scan` 签名与当前 `HeaderStorage` 一致）在 2.6.4/2.6.6 均可用；`ctx.app.name/version/channel` 仍可用。
- RPC 方法：`hello`、`prices`、`snapshot`、`header`、`headers`、`headersMany`，以及契约 2 新增的 `ingest`、`analyze`、`toolScan`、`browser`、`browserDetail`、`brief`、`commandOutput`、`fleet`、`fleetDetail`；契约 3 为 `analyze` 增加可选的 `children`（子会话成本摘要）；契约 4 为 `analyze`/`toolScan` 增加 `part`/`key`/`offset`/`limit` 分块传输、`analyze.timingSummary`、host 预分组 `toolScan.files`/`commandSummary`，并为 `ingest` 增加 `prepend` 模式；契约 5 为 `ingest` 增加可选 `turnTotal`（尾页优先加载时锚定部分分析的末尾轮次/步序编号）；契约 6 为 `toolScan` 增加可选 `recent`（只扫描最新 N 条消息，控制加载期预览内存），并为 host 预计算的 `toolScan.files` 增加 `opsCount`/`lines`/`latestAt` 排序统计字段；契约 7 为 `analyze` 增加 host 计算的 `toolCallCount`/`sessionSpan`，并在 `timing` 增加 `active`/`other`（Overview 不再由 GUI 累加）；契约 8 新增 `hydrate`/`overview` RPC：host 通过只读 SQLite（`bun:sqlite`/`node:sqlite`，路径按 `OPENCODE_DB`/XDG/channel 解析）直接读取转录并返回紧凑 Overview 载荷（`stepCount`/`latestStep`，大数组为空），数据库不可用/结构不符/含 blob 媒体引用时自动回退 GUI REST 分页（`HOST_CONTRACT = 8`）；契约 9 新增 `fileList`/`fileOps`/`commandList` 分页 RPC，`browser` 支持 `offset`/`limit`/`focus`/`sort` 分页响应（未传时保持旧形状），`fleetDetail` 支持 `offset`/`limit` newest-first 分页（未传时保持旧形状），GUI 列表改为只取可见页并用 `ui.virtualList` 虚拟化渲染+可拖动滚动条（`HOST_CONTRACT = 9`）；`HEADER_STORAGE_VERSION = 1` 不升级，旧存储数据（`ver/…`、`sys/…`、`tools/…` 包装 v=1）直接沿用，无迁移。
- `snapshot`/`headersMany` 的 cap（64 ids、并发 8）与按目录分组逻辑保留。
- **拆分纯常量**：把 `RPC_ID = "opencode-context-insights"`、方法名、`HEADERS_MANY_MAX` 移到无依赖的 `src/shared/rpcContract.ts`；`ContextRpc`（仍导入 `@opencode/plugin/rpc`）和 GUI 都引用它，避免 GUI bundle 误引入 server-only 模块。
- **价格抓取与成本计算隔离**：`loadPriceBook()`/`buildPriceBook()` 依赖 Node `fetch`/`AbortSignal.timeout`，只留在 host；成本统计由 host `analyze` 的 `costStats`（当前会话）与 `childCosts`（已加载子会话）提供，优先使用 provider 上报成本，仅在上报为 0/缺失时按 models.dev 单价估算；GUI 不再 import/执行 `buildPriceBookFromEntries`（该同步构建数千条价格目录在 Psychoscript VM 中曾超过 250ms slice），`prices` RPC 只返回 `{ready, version}`。
- 更新 `dist/rpc.js` 构建仍从 `src/shared/rpc.ts` 出口，包 `./rpc` 导出保留。
- 检查 `@opencode/plugin` 2.6.6 类型下 host 编译/测试；如 hook event 类型字段有微调，以实际类型补齐，不改行为。

---

## 3. 新 GUI 分层架构

### 3.1 入口与贡献点（`src/gui/index.ts`）

用 `plugin.defineWindow((ctx) => { ... })`：

- 服务解构：`Sessions, Models, Server, Layout, Tabs, Toast, I18n, Theme, Images, Workspace, Links, System, Commands, Store`。
- `ctx.AddPanel`：
  ```js
  ctx.AddPanel({
    id: "context",
    title: I18n.T("panel.title"),
    description: I18n.T("menu.description"),
    width: 400,
    fallback: true,
    icon: "status",
    mobile: { title: I18n.T("panel.title"), order: 45, kind: "menu", icon: "status" },
    render: (view, props) => renderPanel(view, props),
  })
  ```
  - 旧 `closable:"compact"`/`group:"context"` 无直接对应字段：面板默认行为由宿主 tab 管理；不设 `transient`，保持可保留 tab；`fallback:true` 恢复“关闭选中 tab 时回退到此面板”。如果发现文件预览用 preview tab 替换了本面板，改用 `Layout.OpenPanel("context", {mode:"select"})`（不替换 preview）并避免调用 `TogglePanel`。
- `ctx.AddCommand`：
  ```js
  ctx.AddCommand({
    id: "context",
    title: I18n.T("command.title"),
    group: I18n.T("command.group"),
    keywords: "context tokens window composition cache tools compaction",
    section: "session",
    slash: { name: "context" },
    run: () => togglePanel(),
  })
  ```
  `togglePanel()`：`const s = Sessions.Routed()`；无会话时 `Toast.Info(T("command.title"), T("command.noSession"))`；否则 `Layout.PanelState("context", s.id) === "visible"` → `Layout.ClosePanel("context", { sessionId: s.id })`；否则 `Layout.OpenPanel("context", { mode: "select", sessionId: s.id })`。
- `ctx.AddMenuItem`：
  ```js
  ctx.AddMenuItem({
    menu: "session.panel",
    id: "context",
    title: I18n.T("panel.title"),
    description: I18n.T("menu.description"),
    icon: "status",
    opened: (sid) => Layout.PanelState("context", sid) !== "closed",
    run: (sid) => togglePanel(sid ?? Sessions.Routed()?.id),
  })
  ```
- 监听 `I18n.Changed`、`Theme.Changed`：重建面板标题/命令/菜单项（旧实现每次 setup 用 `ctx.t`，新 API 的标题是字符串且不自动更新，需在语言切换时重注册或使用 `Contribution.Refresh()`；最稳妥是保存 registration 句柄并在 locale 变化时 `Withdraw()` + 重新 `Add*`，如内置 context 插件的做法）。同时使 `uiRevision` 递增，让 memo 重建。
- 图标：`status` 已存在；旧 `outline-rotate-clockwise`/`outline-copy` 需对照 Rune 图标名（新 `refresh`/`copy` 常见），不存在时用 `gui/icons/*.svg` 自带同名图标（`currentColor`、viewBox 安全），保证外观与旧一致。

### 3.2 显式状态、revision 与 `view.Memo`

Psychoscript 无 Solid 细粒度响应式；`render` 必须同步且只读缓存。设计：

- 实际实现（`state.ts`/`env.ts`）保存普通 JS 对象；通过 `ctx.CreateSignal()` 建一个 `changed` 信号（`.Version()`/`.Fire()`），或按域建多个信号（panel/data/ui/hover）。
- 事件/异步回调修改状态后调用 `fire()`；在修改值**之后**再触发，确保重绘看到新值。
- render 顶层：`view.Memo("panel", versionString, () => nodeTree)`；**version 必须包含**：
  - `props.sessionId`、`view.dark`、`view.reducedMotion`、`I18n.Locale().id`、`Theme.Current().id + Theme.IsDark()`、`props.width`/`props.height`（图表与响应式断点依赖）；
  - 数据版本 `dataRev`、结构版本 `structureRev`、settle 版本、UI 选中/筛选项、当前页签、各列表 limit、图表 zoom/window/scroll 状态等。
- 分区 memo 化，避免 hover 重建整棵面板：
  - `panel-header`、`overview`、`browser:trend`、`browser:timing`、`browser:context`、`browser:events`、`browser:compactions`、`browser:files`、`browser:commands`、`fleet` 各自 `view.Memo`；
  - 列表用 `ScrollList`（内部 `ui.virtualList`，见 3.7）虚拟化渲染，只构建可见行；`renderRow` 每次回调都必须新建节点（不能用 render 阶段预构建节点或在其内部调用 `view.Memo` 返回缓存节点，否则报 `a node from an earlier render can't be reused`）；展开态、主题、语言放进列表/区块 version。
- 图表局部状态（hover 柱、当前 flag、zoom）更新时只 bump 对应域的版本，趋势详情、浏览器预览、耗时趋势联动按需重建；避免无谓全树重建满足 250 ms 预算。
- 异步任务只从事件、handler、`onFocus`、`onScroll` 或 render 内一次性 `ensureSession(sid)`（内部 `task.spawn`，不 await）发起；render 本身不 await。
- `ctx.BindHotState(save, load)` 保存可序列化 UI 状态（页签、筛选、选中 step、fleet pin/mode、limit、图表 zoom/pan 等）；不保存消息/派生缓存。

### 3.3 数据层（`data.ts` / `state.ts` / `env.ts`）

#### REST 与 RPC 端点

| 用途 | 调用 | 处理 |
| --- | --- | --- |
| 会话详情 | `GET /api/session/:id` | `res.json.data ?? res.json` → `SessionInfo`（title/model/parentID/location/time/cost/tokens/outcome） |
| 历史消息 | `GET /api/session/:id/message?limit=50&order=desc&cursor=<next>`；另并行 `GET /api/session/:id/message?type=user&limit=50&order=desc` 统计总轮数（最多 100 页/5000 轮，超出则部分态回退本地轮次编号） | 每页 50 条（64 MB VM 堆安全上限），**从最新一页开始**循环 `cursor.next` 向旧页回溯直到空（最多 500 页）；每页反转为升序后，第一页 `ingest(reset, turnTotal)`，后续旧页 `ingest(prepend)` 插到 host 已有后缀之前，保持 oldest→newest 顺序；host 以 `turnOffset = max(0, turnTotal - 已加载 user 数)` 偏移 steps/tokenSteps/stepTiming/events/browser rows 的 turn，使部分分析一开始就显示真实末尾轮次（旧页只往左补）；GUI 不在本地累积消息，Details 可在首屏加载后立即显示部分数据；完整分析到达前隐藏会随加载变化的相对 step 刻度/步数计数 |
| 新消息/尾部同步 | `GET /api/session/:id/message?limit=20&order=desc`，必要时带 `cursor` 向前翻页 | 每页 20 条保持跨 host 转换（响应 + `ingest` 入参）在当前 slice 内；向前翻页直到遇到已同步的消息 id（最多 25 页/500 条，超过用 Refresh 全量重载），再按 oldest→newest 合并 `upsert` 到 host；host 按 id 合并 |
| 子会话列表 | `GET /api/session?parentID=<id>&limit=100`（可分页） | 逐页 `cursor.next`（最多 50 页）；完整加载才替换 `childrenByParent`，失败时保留旧列表并合并已取到的 id；`session.created/updated/moved/deleted` 触发重新加载或移除 |
| 祖先链 | `GET /api/session/:parentID` | 逐级向上直到无 `parentID`/成环/超深度上限 |
| 配置 | `GET /api/config`（`{ server, directory, timeout }`） | 兼容数组或 `{data:[...]}`；过滤 `type==="document"`；合并 `info.compaction` 得 `{auto?,buffer?}` |
| 价格表 | `Server.RpcAsync(RPC_ID, "prices", {}, {server, directory})` | 只返回 `{ready, version}`（不再传 entries）；GUI 按工作区目录记录版本与 TTL，版本变化时让该目录内已有分析重新向 host 请求；host 负责 models.dev 抓取、TTL/退避与成本计算，失败保留 provider 成本 |
| host 握手 | `Server.RpcAsync(RPC_ID, "hello", {})` | 校验 `contract===HOST_CONTRACT(9)` 与 `methods` 含全部 `REQUIRED_HOST_METHODS`（含契约 2、8、9 新方法：`hydrate`/`overview`/`fileList`/`fileOps`/`commandList`）；失败显示顶部 `host.stale` 警告横幅与 footer 提示；GUI 热更新后若 host 仍为旧契约需重启应用/服务端 |
| 快照 | `Server.RpcAsync(RPC_ID, "snapshot", {sessionID})` | 读取 `snapshot`；Refresh/step/compaction/execution 结束时刷新 |
| header 版本列表 | `Server.RpcAsync(RPC_ID, "headers", {sessionID})` | 当前会话加载/Refresh 时刷新 |
| 单步 header | `Server.RpcAsync(RPC_ID, "header", {sessionID, at})` | 按 `systemHash:toolsHash` 缓存最多 16 条；缺失返回 `null`；失败显示 `header.error` + Retry |
| 批量 header | `Server.RpcAsync(RPC_ID, "headersMany", {sessionIDs})` | 仅 host RPC 提供（按目录分组，每 64 个一批）；GUI 不调用，Fleet 由 host `fleet` RPC 内部读取各节点 header 版本 |

- 所有 `RequestAsync`/`RpcAsync` 传入 `{ server: session.serverId, directory: session.directory, timeout }`，保证多服务器/多工作区正确寻址。REST 响应可能带 `{location,data}` 包装，读取时统一用 `unwrap(json)` helper。
- `Server.RpcAsync` 返回 `ServerResponse`：检查 `res.ok`；业务 payload 在 `res.json.output`（兼容 `res.json.data.output`）。
- 模型信息：用 `Models.Get(providerID, modelID)` 取 `contextLimit/outputLimit/modelName/providerName`；当前会话模型取自 session info 或 `Sessions.Get(id)`（`providerId/modelId`）；不要再用旧的 `location.model.list`。Fleet 各节点限长用 `Models.Get(node.provider,node.model)`，按 `provider|model` 缓存。
- 会话运行状态：优先 `Sessions.Get(id)?.busy`/`status`（响应式读取）；对未打开的子会话，用事件维护的 `busy` 映射或 REST 列表 `outcome/time.idle` 兜底。
- 旧 GUI 直接调用 `loadPriceBook()` 的 fallback 删除；GUI 不联网。

#### 消息存储与内存控制（关键）

- GUI 不再做 base64 剥离，也不在 VM 中保存消息数组：REST 分页原样 `ingest` 给 host，host 保存原始消息（含 base64 附件）并维护 transcript。
- `browser` 列表响应通过 `stripBrowserRow` 去掉 `text/input/output/schema/description/files` 等重字段；只有展开/已见/focus 行才由 GUI 用 `browserDetail` 按 ids 懒取详情，`files`（含完整 base64 附件）只在展开行返回，`ui.image` 直接渲染 data URI；附件名/类型/字节数/宽高元数据随详情返回并展示。分页模式下 `browser` 只返回请求窗口（及离窗 focus 行）的 `page.entries` 与 groups 元数据（`rows: []`、`count`/`tokens`），GUI 每页请求 100 行（host 默认上限 200）；旧 host 无 `page` 时由 GUI 的 `browserPageOf` 对旧形状响应本地切页。
- **对象身份复用与缓存由 host 持有**：host 维护 transcript 与 analysis/toolScan/recent toolScan/browser/brief/fleetDetail 缓存（`SESSION_LIMIT=256`、`BROWSER_LIMIT=4`、`BRIEF_LIMIT=64`、`TAIL_IDS=500`）；`fileList`/`fileOps`/`commandList` 复用 host 分析中的 toolScan 缓存；GUI 只缓存紧凑响应与按需详情。
- **GUI 缓存上限**：browser 响应 8 个 key；browserDetails 128 行（LRU，按条数非字节）；brief 64；commandOutput 64；fleet 详情 16 key（同 session 仅保留最新版本）；fleet 消息页 16 个 detail key（每 key 仅保留相邻 ±1 页）；fileList/commandList 各单查询状态（仅保留当前查询的可见 ±1 页，切 key 重建）；fileOps 单展开（最多当前 limit 行）；header 详情 16；滚动状态 `ds.cache.listScrolls` 64 个 key；会话级 UI 记忆 cap 32 个 session（旧 `panelMemory`）。
- **大附件风险**：browserDetails 只按条数控制缓存，单个大图 base64 仍可能占用 VM 堆；极端大会话仍受 host RPC 传输大小与 VM 可渲染节点数约束。

#### 首次加载与实时刷新

- **首次加载当前会话**：`ensureSession(sid)` 先读 `Sessions.Get(sid)` 即时显示标题/用量/成本（若可用），并行发：
  1. `GET /api/session/:id`（详情/模型/parent）
  2. `GET /api/config`（compress 配置）
  3. host `hello`（一次/窗口）
  4. host `prices`（一次/窗口，TTL）
  5. host `headers`（当前会话）
  6. host `snapshot`（未加载时）
  - **Overview 快速路径（契约 8）**：当前页签为 Overview 且未禁用快速路径时，不启动 REST 全量历史，调用 host `overview`（host 通过只读 SQLite 或已有 transcript 计算紧凑 `SessionAnalysisPayload`：保留 `stepCount`/`latestStep` 及概览标量，`steps`/`tokenSteps`/`stepTiming`/`events`/`compactions`/`tokenTurns`/`turnTiming` 为空，返回 count/revision/tailIds）；成功置 `loaded=true`、`overviewFast=true`，`ds.overview` 供 Overview 各卡片使用，加载中显示占位。host 不可用/无 SQLite/旧 host 时回退 REST 链路并置 `overviewUnavailable=true`，避免循环。
  - **Details/Fleet 首次进入**：未经过 Overview 快速路径时调用 `startHydrateOrHistory`，先 `hydrate` RPC（host 从 SQLite 装入转录并返回 count/revision/tailIds，成功后由 `requestAnalysis` 分块拉完整 analyze）；`hydrate` 不可用/旧 host 时回退 REST 全量分页（`loadingHistory=true`，每页 50 条从最新页向旧页回溯并原样 `ingest` 给 host，首屏 `reset(turnTotal)`、后续 `prepend`，完成后才 `loaded=true` 并 bump `structure/settle/data`；任一分页失败则 `loaded=false`、保留 host 已收到的页并记录 `loadError`，由面板顶部 `loadFailed` + Retry 重试）。若 Overview 快速路径已把转录装入 host，切到 Details 直接 `requestAnalysis` 拉完整 analyze；Fleet 子会话各自优先 `hydrate`。
- 显示渐进式 Details（REST 回退链路）：加载中立即渲染详情页外壳与各区块占位/进度行（`browser.loadingHistory` / `browser.loadingHistoryCount`）；详情页可见时首屏（最新 50 条）入库后立即暂停入库并请求一次部分分析，待该部分分析提交后再继续拉旧页，之后约每 `PARTIAL_ANALYSIS_MS=1200ms` 在页面间歇再次暂停并刷新部分分析（防止 host revision 在分块 RPC 期间变化导致 stale）；首帧分析先在 UI 外异步预热图表，随后 staged 更新保留旧树；图表预热中仅 Trend/Timing 显示占位，Browser/Events/Compactions 等列表正常显示部分数据；历史加载期间 Files/Commands 也通过 `fileList`/`commandList` 的 `recent=200` 窗口请求部分页（页数据以分页 RPC 为准，旧 `toolScan` 部分扫描代码仍保留）；加载失败时保留已加载数据、停止加载并允许 Retry/Refresh 重试（不要死循环 cursor）；分析失败显示 `analysisFailed` 的 `loadFailed` + Retry，头部失败显示 `header.error` + Retry，host 陈旧显示 `host.stale` 横幅。
- **实时刷新策略**（`Server.OnEvent("session.", { server: session.serverId })`）：
  - 取 `event.data?.sessionID ?? event.data?.data?.sessionID`；处理当前会话与 fleet 子会话事件。`session.deleted` 同步从 `childrenByParent`/`ds.children` 移除，并在 fleet 打开时重载家族。
  - **仅在完成边界刷新**：`session.step.ended/failed`、`session.compaction.ended/failed`、`session.execution.succeeded/failed/interrupted`、`session.idle` 才调度尾部刷新（`STRUCTURE_MS=150ms` 合并，`fetchTail` 每页 20 条向旧页回溯直到遇到已知消息（最多 25 页/500 条）+ `upsert` + `requestAnalysis` + bump `settle`/`structure`/`fleet` + `fire()`；Overview 快速路径下 `requestAnalysis` 改走轻量 `overview` RPC、不拉完整 analyze 分块）；step/compaction 完成同时重拉 `headers`，当前会话刷 `snapshot`。因此 agent 工作时只在每一步完成后更新一次，步中不刷新数据。
  - **过程中不刷新**：`session.step.started/first-token/streamed`、`session.text.delta/started/ended`、`session.reasoning.delta/started/ended`、`session.tool.input.*`、`session.tool.called/progress/success/failed`、`session.shell.started/ended`、`session.synthetic`、`session.skill.activated`、`session.compaction.started/delta`、`session.execution.started`、`session.status` 均不拉取数据、不 bump、不重绘；待本步 `step.ended/failed` 后再统一收敛（`session.tool.success/failed` 等仍会进入该步末尾的尾部消息）。
  - `session.created/updated/moved` 等会话元数据事件刷新 `info`、按 `parentID` 重新加载子会话列表（`reloadChildren`，加载中再次触发用 `childrenAgain` 排队），并触发 fleet 家族重载；`session.deleted` 移除子会话并刷新。
  - `step.ended` 事件本身携带 tokens/cost/finish，可作为提示，但以 REST 重拉到的消息为准，避免事件与消息字段不一致。
  - `Server.Connected`：重连后重拉当前会话/headers/snapshot（旧客户端断线重连等价处理）。
  - 事件回调里不直接重算重型分析；只更新状态 + 定时器 + `fire()`。手动 Refresh 按钮仍可随时强制刷新。
- **Fleet 加载**（进入 Fleet 页签时）：
  1. 从当前会话向上沿 `parentID` 找到根会话（带环/深度保护），缓存祖先 `SessionInfo`；
  2. 从根/当前家族 BFS 逐层调用 `GET /api/session?parentID=<id>&limit=100` 收集后代（每层最多 50 页），去重；节点上限 `FAMILY_MAX=200`、深度上限 `FAMILY_DEPTH=8`，触达上限时设置 `fleet.truncated` 并在 Fleet 顶部显示 `fleet.truncated` 警告；
  3. 为每个节点加载消息：优先调用 host `hydrate`（SQLite 直接装入转录，返回 count/revision/tailIds，不再拉 REST）；`hydrate` 不可用/旧 host 时回退全量 REST 分页（尾页优先，每页 50 条原样 `ingest`，旧页用 `prepend` 插到 host 已有后缀之前），并发 3；当前会话复用已加载数据；host 保留最多 256 个会话 transcript；
  4. 不调用 `headersMany`：GUI 调用 host `fleet` RPC，由 host 读取各节点 header 版本、消息与 span cache，并返回 forest/heads/delegations/timeline；`headersMany` 仅作为 host RPC 保留；
  5. 子会话 `session.step.ended` 等事件只 bump fleet 版本；`session.created/updated/moved/deleted` 按 3.3 节重载家族或子列表；
  6. 运行中 fleet 每 15 秒更新 `fleetNow`（旧行为），无 running 节点或离开 Fleet 时停止定时器；
  7. 检查器按需调用 `fleetDetail`：传 `offset:0, limit:MESSAGE_PAGE(20)` 取最新一页消息（newest-first，返回 `rowCount`/`offset`），滚动虚拟列表按可见行继续请求相邻页；GUI 详情缓存 16 个 key（同 session 只留最新版本）+ 消息页缓存 16 个 detail key（每 key 仅留相邻 ±1 页），失败显示 `loadFailed` + Retry（`retryFleetDetail`）；`fleet` 请求失败显示错误并可 `retryFleetModel`（即使有旧 forest 也提示）。

#### 共享逻辑运行环境审计

- `src/shared/*` 需在 Psychoscript 中运行（esbuild 打包后）：
  - **`atob`**：`src/shared/media.ts` 已改为纯 JS base64 头部解码（不依赖宿主 `atob`），见 11 节实施记录。
  - **`fetch`/`AbortSignal`**：只在 host price loader（`src/host/prices.ts`），构建后对 GUI bundle 做 grep 断言，确保不被 GUI import。
  - `String.replaceAll`、`Array.prototype.at`、`Object.fromEntries`、`WeakMap`、`Promise`、`setTimeout/clearTimeout/setInterval` 等：Psychoscript 现代 JS 应支持，但需在实机 smoke test；必要时在 `platform.ts` 提供小 polyfill/改写热点（`.at(-1)` → `[len-1]` 成本极低）。
  - 类型导入 `import type { SessionMessageInfo } from "@opencode/client"` 由 esbuild 抹掉，不会进运行时。
  - 共享逻辑中的 `Date.now()`、`Array.sort`、`JSON.stringify` 均可用；避免 `structuredClone`、`crypto`、`TextEncoder/Decoder` 等未知全局（当前 shared 未直接用，审计通过）。

### 3.4 状态与 UI 交互模型

- 每个会话维护 `ui` 状态（对应旧 `PanelUiState`）：`view`、选中 step/live、granularity、browser open/flat/delta/queries/toolSort/all/focus、trend mode/duration/overview/adaptive/window/scrollLeft/zoom/milestoneFilter（`trendMilestoneFilter: MilestoneKind[]`，随 `serializePanelMemory`/`restorePanelMemory` 热状态持久化）、timing granularity/adaptive/overview/window/scrollLeft/zoom、events kinds/limit、files filter/sort/query/limit/open/opsLimit/missing、commands filter/sort/query/program/limit/open/attention、childrenLimit、fleet pinned/focus/hover/mode/fit/stageScroll、limits 等。
- 查询输入框：用 `ctx.CreateEditor("")` 创建固定 4 个编辑器（browserQuery、browserRowQuery、fileQuery、commandQuery），**只在 setup 创建一次**（Editor 按创建顺序在热重载后复用同一字段）。连接 `.Changed` 更新 store 中的字符串并 `fire()`；切会话/首次渲染/热恢复时把保存的 query `SetText` 回填；清空按钮/筛选切换时用 `SetText("")` 同步。默认 `ui.field` 的 `Changed` 由宿主在编辑后补发，因此普通重绘不能调用 `syncEditors`，否则会把刚输入的文本覆盖回旧 `ui` 值；面板与 Details 各分区的 memo 版本必须包含对应 `Editor.Version()`（`browserQuery`/`rowQuery`/`fileQuery`/`commandQuery`），让字段文本/光标/焦点随编辑器更新。Browser 搜索随分页请求直接发给 host（host 端用 `browserPageOf` 做全文匹配/排序/分页）；请求 pending 时沿用同维度上一页的兼容旧数据或显示加载行，不再在 GUI 做本地过滤或切片。避免在 render 里创建 Editor。
- `ui.select` 用于步骤选择、命令程序筛选等；`value` 与 options 保持合法，变更走 `onChange`（`event.value`）。步骤选择 options 最多 200 个（`STEP_OPTION_MAX`），旧逻辑保留（当前选中 step 不在 newest 200 时把窗口居中到它）。
- 输入/选择器为宿主原生控件；`ui.field` 支持 `icon:"search"`、`clearable`、`size:"small"`。旧 `value`/`onInput` 逻辑改为 Editor 信号。

### 3.5 旧 CSS/组件 → 新 UI 节点映射

| 旧实现 | 新实现 |
| --- | --- |
| 根 `.oc-root` flex column，padding 14，gap 12，字号 12 | `ui.col({w:"full", h:"full", pad:14, gap:12})`；默认 `ui.text` size 12、lineHeight 17.4（用 `LINE`/`SMALL` 常量） |
| 头部 title/subtitle + 竖排 Refresh/Copy | `ui.row({justify:"between", align:"start", gap:12})`：左 `ui.col`（title 14 semibold，subtitle 11/12 截断），右 `ui.col({align:"end", gap:2})` 两个 `ui.button({variant:"ghost", size:"small", icon:"refresh"/"copy"})` |
| 页签 `.oc-tabs` + `.oc-tab-active` | 自定义 `ui.row` 文本页签（11 semibold，hover fill，active fill alpha）；底部 `ui.divider`/底边框；**不要用 `ui.segmented`（仅图标）** |
| 卡片 `.oc-card` border 1 currentColor 14%，radius 8，padding 10/12，gap 8 | `ui.col`/`ui.frame({border: alpha("border", ...), borderWidth:1, radius:8, pad:10/12, gap:8, w:"full"})`；`ui.frame` 边框占布局，接近 CSS border-box |
| Section header（标题 11 大写+0.04em，hint 11 nowrap，actions/toolbar） | `ui.row`/`ui.col`，标题 `size:11, weight:"semibold", tracking:0.44`（英文可按需 uppercase 或直接文案），hint `color:"text-faint"`、`noWrap:true` |
| `.oc-chip` 圆角胶囊、背景 currentColor 7% | `ui.row({gap:5, px:8, py:2, radius:999, fill: alpha("text",7), align:"center", shrink:false})`；名称 11 `text-muted`，值 11 semibold `tabular:true` |
| `.oc-legend` 两列 grid | `ui.box({cols:2, columnGap?})` 无列间距字段时用 `gap:12` + 每项 `minW:0`；项 = `ui.row({gap:6, align:"center"})`（dot 8×8 radius 2，label `truncate/shrink`，value 右对齐 `text-faint`） |
| `.oc-stats4` 4 列 / `.oc-stats` 3 列 | `ui.box({cols:4, gap:8})` / `ui.box({cols:3, gap:12})` 或行分组；stat = `ui.col({gap:1})`：label 11 faint，value 13 semibold，hint faint |
| `.oc-summary-row`/`.oc-hero` 响应块 | `ui.row({wrap:true, gap:18/6})`；block = `ui.col({grow:1, minW:88, gap:2})`；summary value 17 semibold tabular，hero value 17 semibold；背景 alpha 5% + radius 7 + padding 6/8 |
| 按钮、toggle、segment、chip 按钮 | 紧凑工具栏用可按压 `ui.row`/`ui.frame`（`role:"button"`, `label`, `hover:"surface-hover"`, `press:"surface-press"`, `hoverTransition:0.12`, 选中 `fill: alpha(...)` + 文字 `text-strong`）；`ui.button` size small/ghost 用于头部与主要动作；旧 `all:unset` 样式通过显式 props 重建 |
| `.oc-search` / `.oc-select` | `ui.field({editor, size:"small", icon:"search", clearable:true})` / `ui.select({value, options, onChange, size:"small"})`（宿主控件外观，差异记录） |
| `<details>/<summary>` 展开行（浏览器条目、文件、命令） | 显式 `open` 状态 + `ui.col`：头部可按压 `ui.row`（chevron + 内容 + 右侧 token/time），展开体按条件渲染；所有可点击的自定义 `role:"button"`/`role:"tab"` 节点显式 `focusable:true`（禁用态除外），Desktop 的 `cx.web_focus()` 负责 Tab 聚焦并用 Space/Enter 调用 `onPress`；`fileFocus`/`commandOpen`/`browserFocus` 状态保留旧展开/定位语义，focus 行可再点折叠/展开 |
| `.oc-pre` / `.oc-md` / raw text | 统一用 `ui.col({scrollY:true, maxH:260, radius:5, fill: alpha("text",5), pad:6, minW:0})` 做纵向滚动容器（不设 `scrollX`，否则 Rune 会把单子节点改成 max-content 不换行并被外层裁切）：`.oc-pre`/raw 放 `ui.text({mono:true, size:11, wrap:true, selectable:true, w:"full", minW:0})`（`ui.text` 无 wrap-anywhere prop，超长无空格 token 仍可能裁剪，已标 `shortcut:`）；Markdown 用 `ui.markdown({source, size:11, w: Math.max(120, r.width - 110)})`（宿主只读数值宽度，默认按 696 排版；宽代码块/表格由内部 `scroll_wide` 自行横向滚动）；JSON 用 `ui.code({content, language:"json", wrap:true})`（宿主上限 2000 行/512 KiB，已标 `shortcut:`）；toolSchema 参数描述加 `shrink:true` 防止 Row 溢出 |
| `color-mix(currentColor X%)` | 主题解析器：`Theme.Resolve("text-base"/"text-strong"/"text-muted"/"border-base")` 得 `#RRGGBBAA`，JS 混合成带 alpha 的 `#RRGGBBAA` 交给 `ui.hex`；固定色板（分类/事件/耗时/状态）用旧 hex 常量；主题变化时重算 palette 并进 memo version |
| 状态颜色 `.oc-text-good`/bad/warn/accent、点 `.oc-dot` | 固定 `ui.hex("#22a06b"/"#d64545"/"#c9a227"/"#5b8def")` 或语义 `status-success/status-danger/status-warning/status-info`；点用 `ui.box({w:8,h:8,radius:2,fill:...})` |
| hover 下划线 `.oc-file-link` | 文件行用 `ui.rich([{text: base, bold: true, href: previewable ? file.path : undefined}], {onLink: previewable ? ... : undefined, cursor: previewable ? "pointer" : undefined, hoverGroupColor})` + 行头 `hoverGroup:true`（`href` 是 `ui.rich` 触发 `onLink` 的必要字段）；不常驻 `underline:true`（宿主没有 hover-only underline），保留可预览手型与 hover 色，展开行点击区与链接点击区分开（文件路径链接触发预览，不触发折叠；预览失败后清存在性缓存并重查，missing 加删除线禁用） |
| 图标（chevron/flag glyph/status glyph） | 文本符号可用 `ui.text`（保留旧 glyph 外观）或 `ui.icon`（状态/复制/刷新等） |
| CSS transition / reduced motion | `hoverTransition: view.reducedMotion ? "instant" : 0.12`；不做 `layout` 动画；`view.reducedMotion` 已由宿主合并系统/设置 |
| 代码/长文本滚动 | `scrollY:true` + `maxH:260/420`；不设自定义滚动条样式（宿主滚动条） |

布局补充：

- 旧 `.oc-section-scroll`/`.oc-table-scroll` max-height 420：用 `ScrollList`（`ui.virtualList` + 自定义可拖动/点击垂直滚动条）：按可见行范围向 host 请求页（Files/Commands 50 行页、Browser 100 行页、Fleet 消息 20 行页），Events/Compactions/Overview 子会话/派发虚拟化已加载数组；`onScroll` 只更新滚动比例/滑块（40ms 节流）与可见行，不再按 `fy` 增长 limit。
- 旧 `@media` 无对应；按 `props.width` 做必要时换行/省略（`props.width` 默认 400，窄屏 `props.placement === "mobile"` 时减少 padding/隐藏次要列）。
- 根 body：`ui.col({w:"full", grow:1, minH:0})` 内按页签叠加 `panel-scroll:<overview|browser|fleet>` 滚动容器（四边 `pin` 铺满；未访问页签不挂载），footer 固定在底部（`shrink:false`）；访问过的页签保持挂载，非活动页签 `opacity:0` + `disabled:true`，正文用 `view.Memo("panel-tab:<tab>", 记住的版本)` 冻结，切回时按稳定 key 复用节点，主滚动与内部列表滚动位置均保留。

### 3.6 图表与舰队可视化（重点：无 DOM/SVG/CSS 下的视觉对等）

#### 总体方案：`ui.surface` + `Images.FromSvg`（纯几何 SVG，不放文字）+ 原生覆盖层

- 将趋势柱图、耗时柱图、Fleet 时间轴的几何图形（网格线、柱形、堆叠色块、delta 上下半区、耗时折线、ribbon 多边形、旗标虚线杆/圆点、舰队 links 曲线、gap 虚线、now 线、parallel 桶）生成 SVG 字符串，用 `Images.FromSvg(svg)` 取 `ImageId`，显示在 `ui.surface({ image, fit:"fill", w:"full", h:HEIGHT, ... })` 上。内置 context 插件已用 `Images.FromSvg` 绘制 `totalCurveSvg` 折线并证明可行；固定宽度 1000 viewBox 缩放可保持清晰。
- **SVG 内不放文字**：所有坐标、刻度、step/turn 标签、图例、工具提示用原生 `ui.text`/`ui.tooltip`，避免字体/中文渲染不可控并保留可访问性/主题。
- 图片对象生命周期：
  - 每个图表维护 LRU（最多 2–4 个 ImageId），SVG 内容 key（数据版本 + 模式 + 视口起点/缩放 + 主题 key + 选中/悬停影响）相同则复用；
  - 替换时 `Images.Release(old)`；总活跃图片控制在 ~8 以内；每次创建后把 `Images.State(id).status` 放入 memo version，加载完自动重建一次。
  - hover/选中高亮尽量用原生 `ui.box` 绝对覆盖层（`pin:{left,top}` + 边框/背景 alpha）而不是重新生成 SVG，减少图片 churn。
- 鼠标/触摸交互统一由 `ui.surface` 的 `onPointerMove/Down/Up` 提供 `x/y/nx/ny/inside/width/height/shift/...`；坐标映射回图表行索引/柱区间/flag 区域。键盘用 `ui.surface` 的 `onKeyDown`（自动 focusable）或外层 `ui.frame({focusable:true, keys, onKey})` 实现方向键/Home/End/Enter/Space。

#### 趋势图（Context trend）与耗时趋势图

- **自适应 / 非全览模式（普通柱图）**：
  - 视口水平偏移与可见窗口由 JS 状态 `viewStart/scrollX` 或 **原生 `ui.box({scrollX:true, onScroll})`** 两种方案二选一：
    - **已落地**：JS 视口 + `ui.surface` **不传 `onScroll`**（宿主不挂 wheel 处理，滚轮仍滚动页面），`onPointerDown/Move/Up` 支持拖动/命中，图表下方提供自定义细横向滚动条（原生 `ui.box` track/thumb，可拖/点击），支持选中定位 `revealIndex`、趋势与耗时趋势双向同步、重挂载恢复滚动位置；柱图只生成可见窗口 ±`TREND_PAD=24` 的几何 SVG，文字覆盖层只渲染可见柱的旗标/step tick。`ui.surface` 带 `onScroll` 会消费垂直滚轮并阻断页面滚动，因此普通柱图不接横向滚轮（残余差异：普通图横向滚动只能拖滚动条/触控，不能用 Shift+滚轮）。
  - 普通模式柱高：`TREND_HEIGHT=112`，`TREND_BAR=18`，`TREND_GAP=4`，`PITCH=22`，顶部 `flagsHead=34`（含 flag 行 14+间隔）；SVG viewBox 宽度取可见柱区域实际点宽，柱子按类别堆叠（`CATEGORY_ORDER` 反序/从底往上；总量模式从底向上，delta 模式以 50% 中线上下堆叠），最小可见高度 1px；每个柱子可点击/悬停区域由 surface 坐标计算（`x / PITCH`），点击选中 step 并固定浏览器；hover 更新 `trendHover`（120 ms 延迟进 `trendPreview`，保留旧防抖），同步 `timingHover`。
  - 耗时折线：`trendDurationLines` 生成折线路径（SVG `<polyline>` 外发光粗线 + 粉色 `#ec4899` 线），按同一坐标投影，绘制到同一张 SVG 或独立叠加 SVG image，随滚动视口裁切；右侧/左侧刻度（`trendAxisLabels`、`trendDurationLabels`）用原生 `ui.col` 文本。
  - 数值校准：每步的估算分类 `byCategory` 按 provider 上报的 `prompt`（输入）等比缩放（四舍五入残差归入最大类，保留分类占比），`total` 取 `prompt`；因此 y 轴刻度、柱高、输入值与类别 chips 之和一致，delta 模式也基于校准后的分类计算（与 Overview 当前上下文校准方式一致）。
  - 柱顶旗标：每个可见柱最多一个 lead flag；原生旗标节点绝对定位在柱顶（`pin:{left:...,top:...}`），内容为 17×17 圆角小框（边框/背景 = flag 色带 alpha 14%/55%，glyph = 旧 `MILESTONE_GLYPH`，角标 count 或 `+N`），点击选中 step；外层包 `ui.tooltip({ side:"top", align:"center" }, [flagNode, richContent])` 显示完整 flag 列表（类型/数量/指标/事件名），替代旧 Portal `FlagTip`。旗杆虚线/底部圆点画进 SVG。
  - 普通柱 hover 摘要：Rune `ui.surface` 无原生 title；详情卡片（`.oc-trend-detail`）实时展示当前 hover/选中行，柱顶 lead flag 仍有原生节点与 rich tooltip；普通视图逐柱浏览器原生 tooltip 不提供（残余差异）。
  - step tick 每 5 步：原生 `ui.text` 小标签（10 semibold，边框/背景 alpha）定位到对应柱右缘上方；turn 标签条：原生 `ui.row` 按钮（宽度按组柱数/总宽计算，`ui.size` 支持百分比或 px，用数值 px 计算）点击选中该 turn 最后一 step、hover 预览；overview 模式只显示能放下的 turn 编号（复用 `visibleTurnLabels` 纯函数）。
- **全览（Overview）模式**：
  - `ui.surface` **传 `onScroll`**：垂直滚轮缩放（`factor = exp(-dy * 0.0015)`，以指针 `nx` 为锚点调整 `zoom/panX`，上限 `maxZoomOf(paneWidth, span)` = min(40, max(2, fullWidth/paneWidth))，下限 1）；`shift+wheel` 或横向手势（`abs(dx) >= abs(dy)` 或 `shift`）平移 `panX`；`ctrl/meta` 事件直接忽略（不缩放不平移）；未使用 `precise` 像素步进字段；滚轮事件被 surface 消费。只有 chart surface 区域接收滚轮，axis/刻度/图例等全览卡片其余区域仍滚动页面（残余差异）。全览图横向溢出时在下方显示可拖拽/点击的细滚动条，绑定 `uiState.trendPanX`/`timingPanX` 并随全览 zoom 更新。
  - 顶部 `×N` chip 通过 `onPress` 复位 `zoom=1, panX=0`；`trendOverview` 切换/粒度/模式/首行变化时重置 zoom（对应旧 `resetOn`）。
  - 几何绘制：使用 `stackedRibbon(count, order, max, valueAt, 320)` 生成各类别多边形（总览/增量模式取绝对值或最大 up 量；同色 alpha 0.85，hover/legend 筛选时其他类别 0.25），SVG `<polygon>`；选中/悬停桶范围用原生/ SVG `<rect>` 覆盖；当前行 marker 竖线；四分位刻度虚线；`overviewTicksOf` 顶部步数/turn 刻度标签（原生文本定位按 x% × 画布点宽）。
  - 旗标带：复用 `trendRibbonMilestones` + `layoutRibbonMilestones(filteredRibbonMilestones, bandWidth, rowCount)` 做宽度感知合并（需面板真实宽度：`props.width` 减去 axis/gap 得到 band 宽，默认 fallback 600；不用 DOM 测量）；标记为原生节点绝对定位在 band 行（每个最多 3 个 17px 旗帜，超出 `+N` 角标，边界 start/end 对齐），点击/悬停选中/预览桶；`ui.tooltip` 显示桶范围/代表 step/合并类型指标/更多计数/定位提示。旗标触发器与前后导航按钮 `focusable:true`（禁用导航除外），键盘可聚焦并用 Enter/Space 选中/定位；旧方向键/Home/End 在旗标间移动与键盘打开富 tooltip 未实现（tooltip 仍为 hover 触发，作为残余差异记录）。
  - 底部/顶部刻度：overview 中显示步数/turn 刻度（原生 `ui.text`，`visibleTurnLabels` 决定 turn 编号是否显示）；turn 条块用交替深浅背景（alpha 10%/22%）与选中/焦点态。
  - 图例与里程碑筛选：原生 2 列 legend；分类图例点击过滤浏览器分类（旧行为：点击柱子类别段调用 `setBrowserOpen(category)` + 滚动到 browser）；里程碑 legend 可点按仅显示某类型/再点恢复，过滤同时影响柱顶、overview ribbon、tooltip 与详情（复用旧 `filterGroup` 逻辑），note 行显示当前过滤与清除按钮。
  - 图下三行 Step brief（用户/新增/回复）：原生卡片，固定行高 22、超出裁剪，chips 可点按焦点条目（`focusBrief` 设 `browserOpen`/`browserFocus=entry.id` 并把 Browser 定位到对应分类组内自动展开的行）；复用 `buildStepBrief`。
  - 详情卡片（`.oc-trend-detail`）：固定高度约 152px 可滚动区域，展示当前 active 行/桶的信息：T/S、时间、估算 token、delta 净值、耗时、等待/子代理排除、headerMissing、旗标明细、Input/Output/Cache Rate 三列 hero、类别 chips；保持旧滚动/布局。
- **耗时趋势图**：布局、交互、同步逻辑完全同上；柱为分段时间叠加（TTFT/Reasoning/Text/ToolArgs 或 Gen、Tools、Other；`question` 等待不计入柱高但详情单独显示），颜色用旧 `TIMING_COLOR`；折线/ribbon 用 `timingRibbon` 多边形；选中 step 联动趋势和浏览器；`timingTrendMaxOf` 按可见窗口或全量重算；`timingWall` hint 显示总时长；详情展示 Duration（减去 question/delegation）、Output speed、分段 chips。
- 两图联动：`hoverTrendRow`/`hoverTimingRow` 互相设置 key、`revealTiming`/`revealTrend`（JS 视口直接设置偏移即可真正“滚入视野”）；点击柱子 `selectStep` 固定浏览器并高亮两图；点击 turn 标签选中该组末 step；`trendKeyOfTiming`/`timingKeyOfTrend` 映射沿用（step/turn 粒度、turn 的 `id` 取最后 step）。

#### Fleet 时间轴

- 高度/密度沿用旧常量：行高 24、标签列宽 132、`FLEET_PX_PER_SECOND=0.2`、体区最大高约 `420-76`、时间轴共享压缩分段/空档。使用 `ui.surface` + SVG 几何绘制：
  - `buildFleetTimeline` 给出 rows（每行 spans）、start/end/now、segments（gap）、ticks、buckets（parallel peak）、links（delegation 曲线）、active/activeSum/peak。
  - SVG 绘制：纵向网格线、空档橙色虚线柱 + 圆点帽、各 Agent 活跃条（圆角 3px、高 10px、颜色 `fleetHue`，min-width 2px；无 spans 则在 createdAt 画 2px 半透明竖条）、links Bezier 曲线（子色、running 虚线 4 3、透明度 0.55/0.1，按 `fleetLit` 高亮链）、橙色 now 竖线（activeNow 时）、顶部 Parallel buckets 柱（count>1 绿色 `#22a06b`，否则蓝 `#5b8def`，透明度按峰值）。
  - 布局：左侧固定标签列（原生 `ui.col`，每个 row 一个 24px 高按钮：头像、缩进名称、状态点；只渲染可见行 + 偏移 `pin` 处理垂直滚动）；上方刻度轴：原生 `ui.row`/绝对定位 `ui.text`（9pt，按当前 `scrollX` 和 `canvasWidth` 计算 tick 位置，tick 数 `clamp(round(canvasWidth/150),3,21)`）；Parallel 条和图表在右侧 plot 容器，surface 填满 plot body。
  - 交互：
    - `fit="adaptive"`：宽度取 `max(viewportWidth, active/1000 * 0.2)`；横向和纵向内容超出时可在 surface 内滚动/拖动（surface `onScroll` 消费滚轮用于垂直滚动或水平平移；trackpad 横向平移/Shift+滚轮平移，与旧 native body scroll 等价）；JS 维护 `scrollX/scrollY` 并保存记忆；hover 行高亮 + `fleetLit` 链高亮；点击行选中/pin `fleetPicked`。
    - `fit="overview"`：画布宽度 = viewportWidth × zoom（fit 时 1），滚轮以指针为锚缩放（maxZoomFor(pane, active*0.2)），Shift+滚轮或横向平移，`×N` 复位到适应宽度（旧 `zoom.reset`）；不缩放时无横向滚动条；纵向仍可滚动。
    - 固定标签列垂直同步：surface `onScroll` 更新 `scrollY` 后重绘原生标签（只渲染可见行，`task.defer`/帧内合并），避免 60Hz 全树重建；行点击/hover 由标签和 surface 共同 hit-test。
    - 键盘：surface focusable，↑/↓ 移动选中行，Enter 选中；标签按钮可聚焦。
  - 注意：旧时间轴有两个同步的 DOM 滚动容器（header/body/labels）；新实现由单一 JS 滚动状态驱动，视觉同步更简单可靠。

#### Fleet 树

- 树布局仍用 `layoutFleet(fleet, stageWidth)`（stageWidth 取面板可用宽 `props.width` 减 padding，或按 `FLEET_BODY_MAX_H` 等计算），卡片绝对定位：`ui.box({w:"full", maxH:420, scrollX:true, scrollY:true, onScroll})` 内放 canvas `ui.box({w:layout.width, h:layout.height})`；
  - 连线：生成 SVG 曲线（`fleetLinkPath(link)`，贝塞尔，颜色子 hue，running 2px 虚线/普通 1.4px，透明度 0.85/0.18）经 `Images.FromSvg` 作为 `ui.image` 或 `ui.surface` 铺在 canvas 底层（pointer-events 不应拦截：image 无交互，放在卡片前面/后面按层叠顺序；Rune 中无交互节点通常不阻断子/兄弟点击，需实机验证；若阻断则用 `ui.surface` 统一处理或把链接放在背景并确保卡片在后方）。
  - 卡片：`ui.col` 纵向堆叠，绝对定位（`pin:{left: point.x - cardWidth/2, top: point.y}`，宽 `layout.cardWidth`，高 112）；Rune 视觉边框不占布局，内边距用 `px:9, py:8` 对齐旧 CSS border-box 的 `border 1 + padding 7×8` 内容盒。左侧 2px hue 条用 `pin:{left:1, top:1, bottom:1}` 画在 1px 边框环内（对应旧 `box-shadow: inset 2px 0 0 hue`），不传 `selected` 以免宿主额外绘制选中底色。内容与原卡片一致：头像圆（`ui.box` 圆形背景 hue + initials 文本）、状态点、标题（`truncate`/`grow:1`/`minW:0`）/self badge、agent · model、↑prompt ↓output · $cost、上下文构成条（按 `detail.composition` 类别色宽占比 × occupancy%）、active 时长/步数/占窗口百分比；标题/职责/指标/元信息、badge 与 Fleet chips 按旧面板继承的 `line-height:1.45` 显式设置 `lineHeight`（Rune 文本默认 1.25）。仅 inspected（pin/hover/current）切换边框与背景（active=10%，否则 6%），hover/暗淡按 `fleetLit` 透明度 1/0.34；点击 pin/unpin。
  - 树视图滚动：使用原生 `scrollX/scrollY`（保留滚动条）；外层 canvas 宽取 `max(stageWidth, layout.width)`，内层按 `offsetX` 居中。Overview 子会话跳转保留用户当前 `fleetMode`：时间轴按行用 JS `fleetTop`/`fleetLeft` 定位；树模式在目标卡片坐标插入 1px 行内 `ui.virtualList` 焦点标记（`scrollY:false` + `scrollToIndex:0`，key 含 focusId+gen），由宿主 `scroll_into_view` 滚动嵌套画布并清除 `fleetFocus`。
  - 空/单节点：空森林且失败时显示 `loadFailed` + Retry（`retryFleetModel`），加载中显示 `loading`；旧 forest 存在但新模型失败时仍显示错误横幅 + 旧数据；`fleet.truncated` 警告超过 200 节点/8 层；`fleet.solo` 显示“没有子代理”提示。

#### Fleet 检查器

- 复用 `fleetInspectedDetail`（GUI 缓存 16 个 key）：头部头像/状态/标题/self/running/outcome badges，右侧 Unpin/Open 按钮（Open 调 `Tabs.Open({server: session.serverId, sessionId: node.id, focus:true})`；当前节点不显示 Open）；详情未到显示 `loading`，失败显示 `loadFailed` + Retry（`retryFleetDetail`），不阻塞头部 chips/配置展示。
- chips：tokens（↑prompt ↓output）、reasoning、cache（read/write）、cost（`fleetSummary` 中节点上报成本优先，0/缺失时按 models.dev 单价估算）、active 时长、steps、上下文占比。
- Delegated by note：父头像、父标题按钮跳转到父节点、时间、description。
- Model config：agent/provider/model、mono node id。
- Context composition legend 2 列（类别色点、label、≈tokens + 占比）。
- Delegated prompt：`oc-pre` max-height 96（展开 320），超过 300 字符显示 Expand/Collapse；注意旧 `.oc-pre` 可滚动。
- Messages：`MESSAGE_PAGE=20`；通过 `fleetDetail({offset,limit})` 按 newest-first 分页取最新消息页（host 返回 `rows/rowCount/offset`），GUI 在 `ScrollList`（maxH 240、虚拟列表、可拖动滚动条）中按可见行继续请求相邻页，最多保留相邻 ±1 页并缓存最近 16 个 detail key；标题显示已加载/总数 `shown/total`（非分页旧 host 用完整 `rows` 倒序虚拟化）；每行：chevron、kind badge（颜色/背景按 `fleetKindColor`/alpha 14%）、`clip(text,140)`、时间；整行 `role:"button"` + `focusable:true`，点击或用 Enter/Space 展开 `ui.markdown({source: row.text})`；openRows 保留展开态。
- Delegations：随 `fleet` 响应一次返回该节点全部派发（不再按 `delegationLimit=20` 分页/触底增长），在 `ScrollList`（maxH 240、虚拟列表、可拖动滚动条）全部渲染；每行状态 glyph（✓/✗/…/• 颜色）、agent badge、child title/description、精确匹配（exact）否则“≈”提示 title `fleet.guessed`、时间；点击 childID 跳转 pin 该节点；不可用 childID 显示为静态行。
- 检查器外壳保持自然高度（不设固定高度，外层由 `panel-scroll:fleet` 滚动），消息/派发子列表各自有 maxH 240 的内部虚拟滚动区；所有文本、提示 key 与旧一致。

### 3.7 滚动、分页与布局记忆

- **分页**：保留旧 `LIST_PAGE=50`、`MESSAGE_PAGE=20`、`STEP_OPTION_MAX=200`、`HEADERS_MANY_MAX=64`、`TREND_PAD=24`、`SECTION_SCROLL_MAX=420` 等常量（`paging.ts`/`styleMetrics.ts` 等）。
  - 列表统一用 `ScrollList`（`ui.virtualList` + 自定义可拖动/点击垂直滚动条）：`onVisibleRows` 把可见行范围写入 `ds.cache.listScrolls[stateKey].visible`，Files/Commands 据此请求覆盖可见范围的 50 行页（`fileList`/`commandList`，页缓存只留相邻 ±1 页），Browser 据此请求 100 行页（`browser`），Fleet 消息据此请求 20 行页（`fleetDetail`）；Events/Compactions/Overview 子会话/Fleet 派发则直接虚拟化当前已加载数组。`onScroll` 只更新 `frac`/`maxY`（40ms 节流重绘滑块）与可见行，不再用 `fy` 增长 limit 或累积完整行数组。
  - 展开文件的 ops 列表通过 `fileOps` RPC 只取前 `fileOpsLimit` 条（初始 50，“Show all” 每次 +50 重新请求前 N 条，不是一次全量）；`file.ops` 在 fileList 页中为空。
- **记忆**：
  - 会话 UI 状态 / 展开项 / limit / 图表 JS 视口 / 选中 / pin / 筛选（含持久化的 `trendMilestoneFilter`）：保存在 setup 闭包 `Map<sessionId, PanelMemory>`，cap 32；`BindHotState` 通过 `serializePanelMemory`/`restorePanelMemory` 保存并恢复全部会话的 UI 状态、scroll/sections 与 trend/timing/fleet 偏移；主面板 `recordViewScroll` 和 Pre/富文本的 `recordScroll` 把偏移写入 `memory.scroll/sections` 供热重载快照使用。预览的每 session 活动实例通过 `previewHotState`/`restorePreviewHotState` 保存（上限 32 session）。
  - 列表滚动状态（`ScrollList` 的 `frac`/`target`/`visible`/`maxY`/drag/rev）保存在每个 Dataset 的 `ds.cache.listScrolls`（最多 64 个 key，不写入 `PanelMemory`、不随 `BindHotState` 持久化）；`resetListScroll` 在筛选/排序/查询/step/详情 key 变化时把 `target` 设为 0 回顶（`syncListReset` 首次记录签名、签名变化才重置；Events 按 kinds、Files/Commands 按 step+筛选/排序/查询、Browser 按 flat/open/query/rowQuery/sort/step、Fleet 按 detail key）。
  - 原生滚动容器：`ui.col`/`ui.box` 的 `scrollY` 没有编程式 scrollTop setter，面板一旦卸载 Rune 会清理该节点的滚动状态（`prune.rs` 按 scene 节点 retain）。因此：① 预览改为在 Context 面板内覆盖显示（`panel-preview-overlay` + 嵌套 `panel-context` memo + 各页签稳定 key `panel-scroll:<tab>`），关闭预览只移除覆盖层、Context 子树保持挂载；② 三个页签在 `panel-body` 内各自保留一个四边 `pin` 重叠的 `panel-scroll:<tab>` 滚动视口，已访问的非活动页签以 `opacity:0` + `disabled:true` 隐藏但不卸载，正文 `view.Memo("panel-tab:<tab>", 上次激活版本)` 冻结，切回时更新版本并按稳定 key 复用节点，因此主面板与内部 `ScrollList` 的滚动状态都保留。预览内部重绘走独立的 `previewChanged` 信号，不会让 Context memo 失效。宿主切换 session/tab 或热重载导致面板真正重挂时，普通容器无法用插件 API 设置滚动位置，列表 `ScrollList` 只用已记住的 `target`（通常是 0/跳转目标）传 `scrollToIndex`。
  - `panelSupport` 的 `scroll`/`sections` 仅记录偏移供热状态快照使用，因 Rune 无 setter 不会在重挂载时恢复；`ScrollList` 只渲染可见窗口，行滚出窗口后节点回收（`seenRows`/展开 set/详情缓存最多保留 64 行左右，行内原生滚动位置不保证保留）；Pre/Markdown/JSON 富文本切换保持同一滚动容器。
  - Details 定位（Files 操作、Commands 定位、Events/Compaction 跳转、Step brief chip、Trend 图例分类跳转）不再打开独立聚焦视图，而是留在详情页内跳转：Details 页签的 7 个区块始终保持为普通子节点（在插件 render 阶段构建，Trend/Timing 等含 `ui.surface`/`ui.image` 的宿主节点不会进入 `ui.virtualList.renderRow`——该回调在布局/测量阶段执行，不在插件 render 帧内，宿主 `ui.surface` 会报 `ui.surface draws only while a plugin renders`；Browser 的 `renderRow` 每次调用都重新调用 builder 构建节点）。页内定位：① Browser 区块容器内的 1px `ui.virtualList` 标记 `details-jump-marker:<detailsJumpGen>`（`scrollY:false`，行内容仅纯 `ui.box`），`pin.top` 在调用方位于 Browser 下方时为 `0`；Trend brief chip 位于 Browser 上方时设为 `r.height - DETAILS_VIEWPORT_CHROME`（保守估算视口，让 Browser 卡片顶部落在视口顶部附近并留少量余量）。② Browser 列表内定位改用 `ScrollList` 的 `scrollToIndex`：目标行在所属分类组内的虚拟列表位置为 `rowSegmentStart + focusIndex`，调用 `setListScrollTarget(ds, "browser", ...)`；`requestBrowserJump(r, below)` 设置 `detailsJump`/`detailsJumpBelow` 并递增 `detailsJumpGen`（`browser-scroll:<gen>` 节点重建），跳转当次卡片标记传 `scrollToIndex:0`。若 `browserFocus` 对应的行尚未到达（host 分页请求 pending），`detailsJump` 保持布防直到目标行首次出现在响应页；`detailsJumpBelow` 跨渲染保留，避免无关重建移动标记。Browser 区块不再把 `browserFocus` 行放到列表顶部：`browserFocusIds`（host `browserPageOf` 与 GUI 共用）把逻辑锚点 id（含嵌套 `:N` 后缀，工具锚点回退到 `${part.id}:result`，skill 事件 id 与 Browser skill 行统一为 `${message.id}:${partIndex}`）解析为真实 BrowserRow id，host 分页结果把离窗 focus 行一并带回，目标行留在所属分类组内并自动高亮/展开（`focused` 传 open，可点行头折叠/展开；焦点切换重置折叠态）；所有定位调用方都设置 `browserOpen` 与 `browserFocus`，`detailIds` 加载当前页内 focus/expanded/seen 行的详情。Browser 每次请求 100 行页，切换 focus 后先定位目标页再滚动到目标行。
  - 图表滚动完全由 JS 状态驱动（zoom/pan/startIndex），可 100% 恢复；`Layout.ScrollGet/Set` 可作为跨热重载备份。
  - Fleet 树 stage 与列表虚拟滚动位置在 remount/热重载后不保证恢复（列表滚动状态在 `ds.cache.listScrolls`，不持久化；`memory.scroll/sections/fleetTop/fleetLeft` 仅记录快照）；切换 Fleet 页签时保持组件 key/缓存尽量由宿主保留。时间轴在 fit 或数据行数变化时重置 zoom/pan/滚动（对应旧 resetOn）。

### 3.8 文件预览、附件、子会话、复制、错误与空态

- **文件活动预览**（`preview.ts` + `panelSupport.ts` 纯助手 + `index.ts` 的 `context`/`preview` 面板）：
  - `fileHref(path, directory)` 保持旧逻辑：绝对路径原样，相对路径拼 `session.directory`；规范化 slash。工作区相对路径统一规范化为 `p1.<encodeURIComponent(relative)>` 作为实例 id（`previewInstanceOf` / `previewPathOf`）。
  - **桌面端保状态方案**：`openPreviewPanel` 在非窄窗口把实例写入 `activeBySession` 并 `previewChanged.Fire()`，由 `renderPanel` 在 Context 外层 `panel-root` 内渲染全尺寸覆盖层 `panel-preview-overlay`（`pin` 四边、`fill: palette.bgBase`、`keys:["Escape"]` 关闭）；Context 子树是独立的 `view.Memo("panel-context", version, ...)`，version 不包含 `previewChanged`，且各页签滚动容器使用稳定 key `panel-scroll:<tab>`，预览打开/关闭不会卸载或破坏 Context 的原生滚动状态。预览头部提供返回按钮（`preview.close`）关闭覆盖层或 Esc；关闭预览只删除 `panel-preview-overlay`，Context 的页签、滚动位置、选中步骤和筛选条件原样保留；点击另一个文件（含 Markdown 预览内相对链接）会释放旧条目并替换活动预览。Context 面板 `onClose` 调用 `closeSessionPreview` 清理活动预览。
  - **窄窗口 / 旧 preview 页签**：`Layout.Narrow()` 为 true 时仍走 `preview` 实例面板（`list` 按实例列出页签，`Layout.OpenPanel("preview", { sessionId, instance, mode:"preview" })`），Context 的 mobile 视图声明 `cached: true` 使窄屏切换时保持挂载；桌面端仍保留 `preview` 面板定义以兼容已保存/窄屏页签，mobile 视图头部也有返回按钮。
  - 预览按扩展名分流（`previewKindFor` = `filePreviewKind`，其余 `previewableFile` 归为 `code`）：
    1. **HTML**（`.html/.htm`）：优先 `Contracts.Use("browser")`（需 `embeds` 能力）→ `canOpen(sessionId, relative)` → `openFile(sessionId, relative)`，走 Desktop 同款 `oc-preview://` 隔离浏览器预览，保留相对 CSS/JS/图片与脚本执行；不可用（窄窗口、远程预览受限、浏览器插件未就绪、引擎不支持）时回落插件内联预览，用 `Embeds.CreateAsync({ html })` + `ui.embed` 渲染（相对资源不加载，顶部显示提示），失败提供重试 / 打开源码 / 用默认应用打开。
    2. **Markdown**（`.md/.markdown/.mdx`）：先 `Workspace.ReadFileAsync(relative)` 读取（本地工作区），失败或不可用（wasm32/远程）时用 `Server.RequestAsync("GET", workspaceReadPath(relative, directory), …)` 走当前会话服务器的 `/api/fs/read/<relative>?location[directory]=…` 读取，再 `ui.markdown({ source, onLink })` 原生渲染表格、代码块、Mermaid 等；`onLink` 用 `resolveLocalLink(href, fromRelative)` 按当前文档所在目录解析相对路径（越出工作区、协议链接、`#anchor` 不当作本地文件），本地文件再走 `previewFileWith`，其余链接走 `Links.Open` / `System.OpenExternal`。
    3. **图片 / SVG**：先 `Images.LoadWorkspace(relative)`（本地工作区直接读盘），返回空或抛错（wasm32/远程）时用 `Images.Load(workspaceReadPath(relative, directory))` 让宿主带登录态从当前服务器 `/api/fs/read/...` 取字节并解码，再 `ui.image({ image, fit:"contain", preview:true, label })`，加载完成后显示尺寸，点击进入应用图片查看器缩放；失败显示错误与重试。
    4. **其余可预览文本 / 代码**：`Workspace.OpenDocument(relative)` + 原生 `ui.codeView({ doc, grow:1, minH:0 })` 在预览层内保留 Desktop Files 同款高亮查看器；`doc.Version()`/`Missing()`/`Binary()` 写入版本并显示缺失/二进制错误；重试调用 `doc.Reload()`，条目释放时调用 `doc.Close()`；不可预览扩展名仍回落到 `Workspace.OpenFile({ preview:true })`。
  - **工作区外文件**：`Workspace.Relative` 返回空（非当前项目目录、`../` 越界等）时，用 `absoluteFilePath` 规范化绝对路径并以 `p2.<encodeURIComponent(path)>` 作为实例 id，同样在预览层中通过 `Workspace.OpenDocument(绝对路径)` + `ui.codeView` 调起 Desktop Files 查看器（图片 / Markdown / HTML / 代码均由原生查看器呈现）；打开源码与默认应用按钮在此类条目上禁用（宿主不允许第三方插件对工作区外文件执行这两项）。
  - 工作区外或非本地工作区无法解析相对路径时，沿用旧兜底：`Links.Open({ href, exact: true, sessionId, base: directory })`，仍失败则 `System.OpenExternal(toFileUrl(href))`。
  - 面板状态：每个实例缓存 `PreviewEntry`（kind、token、revision、loading/error、text、doc、image、embedId、outside），上限 12 条，LRU 释放旧 `doc.Close`/`Images.Release`/`Embeds.Close`；`onClose` 释放当前实例；`StoredPanels(sessionId)` 清理已被 preview 替换的旧实例；窄窗口（mobile 视图无实例 id）用每 session 的最近预览目标恢复显示；插件 dispose 释放全部句柄并清空 `activeBySession`。预览异步加载/重载/关闭统一使用独立 `env.previewChanged.Fire()`（不递增 `env.changed`），避免触发 Context memo 重建；`renderPanel` 不再把覆盖层包进根 memo，使 `Images.State`/`doc.Version()` 等宿主依赖变化时预览层单独重建（否则图片与 codeView 会停在加载态，需手动刷新）。
  - 已知限制：`ui.markdown` 宿主节点无工作区 media store，Markdown 内联本地图片不会渲染（排版、代码块、链接正常）；Web（wasm32）/远程工作区的 Markdown 与图片已通过当前服务器 `/api/fs/read/...` 兜底读取，HTML 隔离浏览器预览仍受宿主路由/窗口限制，不可用时走内联 embed 或错误态 + 源码/默认应用打开；HTML 内联 embed 不加载相对资源；HTML/SVG/图片与 Markdown 预览不保留 `#L12` 行号定位。
  - 存在性检查：可见且可预览的文件用 `Workspace.StatAsync(relPath)`（本地）或 `Links.Exists({href, exact:true, sessionId})`（远程/非工作区）；`exists === false` 时在 `fileMissing` Map 标记为失效：文件名加删除线、禁用预览、保留展开查看历史。检查结果按 session 缓存；Refresh 时清空 `checks` 重新检查；点击预览时若 `previewFile` 返回 false，清除该路径的 `fileChecks` 并立即重新检查存在性。
  - 错误处理：`StatAsync`/`OpenFile`/`ReadFileAsync`/`LoadWorkspace`/`CreateAsync`/`Server.RequestAsync`/`Images.Load` 抛错不崩溃，标记/降级到服务器读取、Links/External 或面板错误态。
- **附件卡片**：
  - 非图片附件显示扩展名 glyph、name、mime、bytes、dims（若有）；打开逻辑同旧：非 `data:` 的 `uri` 先 `Links.Open`/`System.OpenExternal`；整卡 `label:file.name`，可打开时 `role:"button"` + `focusable:true` + 手型。
  - 图片附件：host 保存原始消息与完整 base64；Browser 列表行被 `stripBrowserRow` 去掉 `files`，展开行时 `browserDetail` 懒返回 `files`（含 data），用 `ui.image({ src: "data:<mime>;base64,<data>", w: 42, h: 42, fit: "cover", label: file.name })` 渲染缩略图；宽高优先取附件元数据，否则由 `imageSizeOf` 从 data 计算；`browserDetails` 仅按 128 条 LRU 缓存（非字节控制），失败显示加载/错误态。
- **子会话打开**：Overview 子代理行点击：旧行为是切到 Fleet 并 pin/focus 该子代理（不是打开 tab）；保留：设置 `fleetPinned=focus=child.id`，`view="fleet"`，不改写 `fleetMode`（时间轴按行 JS 定位，树模式用画布内行内 virtualList 标记滚动到卡片）；子会话行使用 `fleetSessionRunning` 判定 running、优先复用 Fleet forest 的 `fleetHue`（未加载 fleet model 时回退 `familyHue`）；Fleet 检查器 Open：`Tabs.Open({ server: session.serverId, sessionId: node.id, focus: true })`。
- **复制 session ID**：`env.copyText(sid)` 返回 boolean（仅当 `System.CopyText(sid)` 同步抛错时返回 false）；`panel.ts` 按返回值显示 `Toast.Success(T("panel.copied"))` 或 `Toast.Error(T("panel.copyFailed"))`。API 无异步失败返回，成功 toast 仍为乐观提示。
- **Refresh**：递增 `revision`，清空 file checks、fleet headers cache、header detail cache；并行重拉当前会话详情、尾部合并、headers、snapshot、prices TTL、fleet 列表/子会话头部（旧 Refresh 重扫现有 messages 并刷新 headers/snapshot/config）；若当前会话历史不完整则继续分页。显示 loading 时不阻塞 UI。
- **空态/错误**：保留全部旧空态文案：`current.empty`、`tokens.empty`、`trend.empty`、`timing.trend.empty`、`browser.emptyGroup`、`browser.noMatch`、`browser.loadingHistory`、`header.loading/empty/error`、`events.empty/noMatch`、`compaction.empty`、`files.empty/emptyStep/noMatch`、`commands.empty/emptyStep/noMatch`、`children.empty`、`fleet.empty/solo`、`timing.toolsEmpty`、`commands.noMatch` 等。新增统一 `ErrorNotice`（`loadFailed` + `retry`）：`ds.loadError`（Retry = `env.refresh`）、`ds.analysisFailed`（Retry = `retryAnalysis`）、`headers/header` 失败（`header.error`，Retry = `retryHeader`）、Browser 分页列表失败（`retryBrowser`）、Browser 行详情失败（`retryBrowserDetail`）、step brief 失败（`retryStepBrief`）、命令输出失败（`retryCommandOutput`）、文件/命令分页列表或 fileOps 失败（`retryListScans`，清除 `fileList`/`commandList`/`fileOps` 缓存后重试；旧 `retryToolScan` 仍保留给 toolScan 兼容路径）、Fleet 模型失败（`retryFleetModel`，有旧数据也提示）、Fleet 检查器详情/消息页失败（`retryFleetDetail`）；加载中的 Browser 列表/行详情/命令输出/brief/Fleet 模型/检查器/Trend 全览/Files/Commands 分页均显示 `loading`。host 握手失败在面板顶部显示 `host.stale` 警告横幅，footer 同时保留 `note · host.stale`（不禁止依赖 host RPC 的功能，调用失败走各自错误态；旧 host 不提供 `fileList`/`fileOps`/`commandList` 时 Files/Commands 会显示加载失败）。

### 3.9 国际化与主题

- 文案：把现有 `locale/en.json`、`locale/zh.json` 全部键迁移到 `gui/locales/en.json`、`zh.json`（键名/占位符不变），构建时复制；`I18n.T(key,{...})` 保留旧参数（旧传字符串的 count 可继续传字符串或数字；新宿主只对数字 `count` 应用复数形式，现有 key 无复数后缀，不受影响）。`I18n.Locale().id` 变化触发重注册贡献点 + memo version 更新；缺失语言自动回退 en（与旧 en/zh catalogs 一致）。
- 数字格式化：旧 `fmt/percent/percent2/span/clock/stamp` 用自定义 K/M 缩写、两位/一位小数等；`I18n.Number` 与本插件紧凑格式（如 `fmt(1234) → 1.2K`）不同，**保留 `shared/format.ts` 的纯函数**确保数值排版一致（`tabular:true` 对齐）；时间显示保留 `clock`/`stamp` 规则（本地时间 `HH:MM:SS`/日期）以匹配旧 UI。需要 locale 感知时（如货币）可后续增强，但首版按旧格式保证视觉一致。
- 颜色：建立 `palette.ts`：
  - 固定色：旧 `CATEGORY_COLOR`、`EVENT_COLOR`、`MILESTONE_COLOR`、`TIMING_COLOR`、`TREND_DURATION_COLOR`、`FILE_GLYPHS`、`COMMAND_GLYPH`、fleet 状态色/LEAD_HUE、`familyHue`（HSL 字符串可用于 SVG fill）保持不变，用 `ui.hex(hex)` 给节点。
  - 语义色：`text-strong/text-base/text-muted/text-faint/text-weak`、`icon-base/icon-weak`、`border-base/border-weak`、`surface-1..4`、`surface-hover/press/selected`、`bg-base/weak/strong`、`status-*` 映射旧 `currentColor`/透明混色；`paletteFor(themeKey, dark)` 用 `Theme.Resolve` 生成带 alpha 的 `#RRGGBBAA`（实现 `hexAlpha(hex, a)` 计算），缓存并放入所有 memo version。
  - 主题变化：`Theme.Changed`/`Theme.IsDark` 改变时刷新 palette、重建 memo；图表 SVG 颜色用 palette 生成后按 theme key 缓存 ImageId。
- 动效：`view.reducedMotion` 为真时 `hoverTransition:"instant"`，不做 layout/scale 动画；否则 hover 120 ms 过渡（`hoverTransition:0.12`），不额外加旧 CSS 没有的动画。

---

## 4. 功能对等清单（按现有页面）

> 以下每项都必须在实机逐条验收；数据源列写新实现读取来源。

### 4.1 入口 / 面板框架 / 全局

| 功能 | 新实现 |
| --- | --- |
| 侧栏面板 `context`，标题 `panel.title`，宽 400，fallback，icon status | `AddPanel` 字段见 3.1 |
| 移动端 More 菜单顺序 45、icon status、kind menu | `mobile:{title,order:45,kind:"menu",icon:"status"}` |
| 打开/关闭命令（palette + `/context` + slash 参数无） | `AddCommand`；无会话 `Toast.Info`；toggle `PanelState("context")==="visible"` |
| 会话面板菜单项（title/description/icon/opened/run） | `AddMenuItem("session.panel")`；`context` 的 `AddPanel` 设 `launcher:false`，避免宿主按单面板规则自动再生成一个 launcher 重复项（菜单项仍负责 toggle/opened） |
| 面板头部标题/副标题（title · agent · model）、Refresh、Copy session ID | 原生节点 + `ui.button`；见 3.5/3.8 |
| 三个页签 Overview / Details / Fleet，页签状态保持 | 自定义文本页签 + store |
| 面板底部 note + host stale 警告 | footer 文本 + 顶部 `host.stale` 警告横幅 + `hello` 校验结果 |
| 面板/章节滚动位置、展开/筛选/选中/页签记忆 | setup Map + BindHotState + JS 图表视口；原生滚动受宿主限制见 3.7 |
| 所有加载/空态/错误提示、中英文、主题/暗色/减少动效 | 见 3.9、4 各节 |

### 4.2 Overview 页签

数据来源：Overview 快速路径调用 host `overview`（内部复用 `ensureAnalysis` 统计并返回紧凑 payload：标量字段齐全、大数组为空）；REST 回退或切到 Details 后由 `analyze` 提供完整数据。`overviewPending`/`historyPartial`/`analysisPending` 期间 Stats、Token Stats、Timing、Current Context 卡片统一显示 `loading` 占位。

| 区块/功能 | 数据来源与要点 |
| --- | --- |
| **Context Stats** 头部三块：输入/输出、缓存命中率+读/写、成本总额（本会话 + 子会话汇总，含拆分）+$/call+provider/估算/混合说明 | `Sessions.Get` usage + host `overview`/`analyze` 的 `costStats`/`childCosts`（host 优先上报成本，0/缺失时 models.dev 估算；GUI 汇总已加载子孙会话成本，零上报子会话取 `childCosts`，`session.usage.updated` 实时更新并按需防抖重算祖先）；空值/格式同旧 |
| 统计网格：Turns、Steps、Model Replies（有可见文本的 assistant）、Skill Loads、Tool Calls、Commands、Files（read/write/search）、Events | host `buildSessionIndex`/`buildEvents` 投影：`turnCount`/`stepCount`/`modelReplies`/`toolCallCount`/`commandCount`/`fileCounts`/`eventCounts`/`eventTotal`；GUI 不再对 `tools`/`steps` 行做累加，`lastAgent` 由 host 推导 |
| 工具 chips 前 8 + `+N`；事件类型 chips 全 8 类计数 | `tools`（host 预计算）、`eventCounts`；点击无（旧仅展示） |
| **Token Stats** 总量、input/output 行、分类堆叠条（按最新请求 composition 缩放至 provider 总量）、2 列图例（dot/label/≈token/percent）、note、headerMissing 提示 | `sessionTokenStats`、`stepComposition`（host `tokenView` 复用旧 tokenView 缓存逻辑）；`tokenCategories` 过滤 >0；host header snapshot 缺提示 |
| **Timing** 活跃时间（减去 question/delegation）、平均输出速度、平均 TTFT+覆盖 steps、7 段分布条、分段统计（含 calls/runs/blocks 计数）、TTFT note、总 note、慢工具 Top5（calls×、total、p50、failed） | host `TimingStats` 预计算 `active`（wall−question−delegation）与 `other`（overhead+split 时 genLeftover），`timingSummary` 供图表复用；`questionWaitOf`/`delegationWaitOf` 等共享逻辑复用 |
| **Current Context** 最近完成 step 的 provider prompt / limit / % used；堆叠分类条（按 provider prompt 缩放）+ 空闲窗口 + 自动压缩触发线/百分比标签；图例（分类、Free window、Auto-compaction at）；Output reservation；trigger reached 警告；request running 警告；no split/empty 状态；note | `latestDone`（host 提供 `latestDoneId`/`latestStep`：最后一个有 tokens 且 `time.completed` 的 assistant）；`Models.Get` 取 contextLimit/outputLimit；`/api/config` 合并 `compaction` 后 `compactionTrigger(limit, config)`；`currentRunning`: snapshot.at > lastDone.at + lastDone.duration；`headerPending/headerMissing` 沿用 |
| **Subagents** 当前会话子列表（按创建时间），头像 hue、状态点（running）、title、agent · cost、in/out tokens；点击切 Fleet 并 pin/focus 该 agent（不强制改 fleetMode）；空态 `children.empty` | `GET /api/session?parentID=` 分页加载子会话（100/页，最多 50 页，完整加载后替换）+ `buildChildren`（meta 事件/refresh 重载）；子会话行 `role:"button"`/`focusable:true`/手型；running 用 `fleetSessionRunning`（Sessions.Get/info busy 兜底）；hue 优先取已加载 `state.fleetModel.forest.nodes` 的 `fleetHue`，否则 `familyHue(index)`；`ScrollList` 虚拟列表渲染并带可拖动滚动条，最大高 420，不再做 50 行切片 |

### 4.3 Details 页签 — Context Trend

| 功能 | 新实现 |
| --- | --- |
| 标题/操作：Adaptive/Overview 切换、Duration 开关、×N 复位 chip、步/轮切换、Total/Delta 切换、counts 与 hint、headerMissingCount、里程碑过滤状态/清除、flag 前/后导航及位置 `i/n` | 原生工具条按钮/自定义 segment；状态进 store；`historyPartial` 期间 steps 计数/step tick 显示 `…`/隐藏，完整分析后显示真实值 |
| 详情卡片：桶代表/范围、T/S 标签、时间、估算 tokens、delta 净值、耗时、question/delegation excluded、headerMissing、旗标明细、hiddenFlags、Input/Output/Cache Rate hero、类别 chips（total 或 delta 正负） | 复用 `trendActive*`/`trendMilestones`/`filteredMilestones` 逻辑；原生节点 |
| 柱图：按步/按轮堆叠柱；类别色；Total/Delta 模式；min 1px；选中/hover 高亮；耗时粉色曲线+刻度；顶部 step tick 每 5 步；turn 条块（交替背景、点击/悬停/键盘、宽度） | SVG 几何（`Images.FromSvg`）+ surface 命中 + 原生覆盖层；见 3.6 |
| 自适应滚动：可见窗口 ±24 预渲染、水平平移/滚动条、hover/选中滚动联动，跟随数据更新滚到末尾/恢复旧偏移 | JS 视口 + 自定义滚动条（可拖拽/点击，可编程定位/同步）；普通柱图不接滚轮（surface 带 onScroll 会吞垂直滚轮，横向只能拖滚动条），见 9 节残余限制 |
| 全览：整段 ribbon 堆叠多边形、步/轮刻度、选中/预览桶高亮、当前 marker、点击/悬停映射 bucket、顶部 turn 标签仅空间足够显示、wheel 以指针为中心缩放、Shift+wheel/横向平移、×N reset、overview note（count/max）、溢出时底部横向滚动条 | surface 几何 + 仅 surface 区域 onScroll 缩放平移（axis/刻度等其余区域滚轮仍滚页面），`ctrl/meta` 忽略，未使用 `precise`；scrollbar 绑定 `trendPanX`；`stackedRibbon`、`overviewTicksOf`、`visibleTurnLabels`、`zoomAnchorOf` 数学复用 |
| 旗标：bar top lead flag + pole + foot + 角标（count 或 +N），overview ribbon band 合并 marker（最多 3 旗/边界对齐/超出 +N），rich tooltip（桶范围、代表 step、类型/数量/指标、前几条事件名、更多 +N、定位提示），普通视图 tooltip 立即出现、滚动/窗口变化收起；里程碑图例按类型过滤（柱顶/overview/tooltip/详情同步） | `buildMilestones`/`mergeMilestoneGroups`/`layoutRibbonMilestones`/`milestoneText` 全部复用；flag 触发器/overview marker/legend/filter/clear/前后导航按钮均 `focusable:true` + 手型（禁用导航除外），Enter/Space 选中；过滤状态 `ui.trendMilestoneFilter` 持久化进热状态；残余：方向键/Home/End 在旗标间移动与键盘打开富 tooltip 未实现（tooltip 仅 hover），见 9 节 |
| Step brief 三行（User / 新增 In / Response），chips 点击定位浏览器条目；无内容文案 | `buildStepBrief` 复用；原生卡片；active step 存在时始终渲染，pending/idle 显示 `loading`，失败显示 `loadFailed` + `retryStepBrief`；chips `focusable:true`，点击/键盘定位到 Browser 行（虚拟列表 `scrollToIndex`） |
| 图例：分类色 legend + Duration 线；点击柱子类别段打开浏览器对应分类并滚动浏览器 | 原生 2 列 legend（`focusable:true` + 手型）；分类图例/柱子类别点击调 `openBrowserGroup`/`selectStep(..., category)` 并 `requestBrowserJump` 触发 Browser 定位；详情卡片 key 含 active.id，切换步骤自动回到顶部 |
| 键盘/无障碍：柱图/全览/timing 图 surface 支持方向键/Home/End/Enter/Space 并滚入视野；所有自定义 `role:"button"`/`role:"tab"` 节点补 `focusable:true`（含 turn 标签、legend、flag、缩放 chip、滚动条轨道、brief chip、Fleet 卡片/标签/检查器行、Overview 子会话行、附件卡、事件/命令/文件行）；aria/label 补齐 | surface `onKeyDown` + Desktop `cx.web_focus()`（Space/Enter 激活 onPress）；残余：旗标带方向键/Home/End 与键盘打开富 tooltip 未实现（见 9 节） |

### 4.4 Details 页签 — Timing Trend

| 功能 | 新实现 |
| --- | --- |
| 标题/操作：Adaptive/Overview、×N、粒度步/轮、duration hint（总 wall 时间） | 原生工具条；`timingWall` |
| 详情卡片：Duration（剔除 question/delegation）、Output speed tok/s + output 行、分段 chips（含等待时长比例）、时间/标签 | `timingSegmentsOf`/`timingTrendActive` 复用 |
| 堆叠柱：TTFT/Gen 或 Reasoning/Text/ToolArgs、Tools、Other；等待不进入柱高；颜色 TIMING_COLOR；y 轴 0/mid/max；步 tick；turn 条；点击选中并联动趋势；hover详情 | SVG 几何 + surface；host `timingSummary`（max/order/groups/wall）与 `timingTrendMaxOf`/`timingChartTotal`；TimingStats 的 `active`/`other` 由 host 预计算 |
| 自适应滚动/全览 ribbon/刻度/缩放平移复位/×N/overview note | 同 Trend（共用 chart 组件与交互模型）；Timing overview 不显示 count/max note（无 note） |
| 两图联动：hover/click 任一柱子/turn 标签，另一图同步 hover/选中并滚到对应项 | 共享 selection/hover key 与 JS 视口 reveal |

### 4.5 Details 页签 — Context Browser

| 功能 | 新实现 |
| --- | --- |
| 标题/hint（Live · next request ≈tokens / Step · ≈tokens）、preview chip（hover preview）、Live/step 选择器（200 上限+保当前选中）、Flat 开关、No diff / vs step / vs turn 切换、provider tokens、total tokens | 原生工具栏 + `ui.select`；`stepOptions` 旧逻辑（含选中在旧窗口时居中）；`browserStep = trendPreviewStep ?? (browserLive ? live : selectedStep)` |
| loadingHistory、header loading/error、header.empty、browser.note 提示 | 原生文本，状态来自 data store |
| 分类折叠视图：总堆叠条（各类别比例段可点打开）、9 类行（chevron、类别点、label、items 数、≈tokens+percent、可选 delta chips ±items/±tokens）；展开显示工具栏（行搜索、host 分页 total/tokens、tools 排序 size/calls/name）、空组提示，虚拟列表按可见窗口请求 100 行页（`offset/limit/sort/focus`），可拖动滚动条 | `buildBrowserGroups`/`groupDeltas`/`browserGroupCount` 复用；`browserOpen`/`browserRowQuery`/`toolSort`；host `browser` 传分页参数时返回 `page`（`entries` 仅当前页+离窗 focus 行，groups 只有 `count`/`tokens` 元数据）；旧 host 无 `page` 时 GUI `browserPageOf` 本地切页；不再使用 200 条切片/`browserAll`/Show all 按钮，`virtualList.renderRow` 每次重建节点 |
| 平铺视图：行搜索、host 分页 items/tokens、每行类别点 + 名称/来源 chip/预览/时间或 T/S/tokens、空搜索提示，虚拟列表按 100 行页请求 | host `browserPageOf` 负责搜索/排序（tail 后置、position 降序、at 降序）/分页；GUI 用 `page.entries` 渲染，旧 host 回退本地 `browserPageOf`；`browserQuery` 随请求发 host |
| 条目展开：toolSchema 描述/参数表/raw JSON；user/injected/skill/reply/reasoning 内容；toolCall 参数；toolResult 参数+状态+结果正文+行数；truncated 警告；附件卡片；内容 raw/Markdown/JSON 切换（JSON 仅当可解析）；行计数；focus 高亮/展开 | `BrowserRowView` 逻辑逐项迁移；列表页行已 `stripBrowserRow` 去重字段，展开/已见/focus 行由 `browserDetail` 按 ids 懒取并缓存（128 条 LRU）；`ui.markdown`/`ui.code`/pre + 原生文本；`ui.rich` 文件链接；附件见 3.8 |
| 工具来源 chip、失败红点、状态文字、token 估算、`browser.focus` 定位到条目（Browser 区块顶部 `details-jump-marker:<gen>` 1px virtualList 标记滚动卡片；列表内定位用 `ScrollList` 的 `scrollToIndex` 到 `rowSegmentStart + focusIndex`，不再有 `details-row-marker`；`browserFocusIds` 解析后的目标行留在所属分类组内自动高亮/展开，无独立顶部块，host 分页会带回离窗 focus 行；行头 `focusable:true` 可点击/键盘折叠展开，行 body 显示 loading/失败 Retry，outer outline 强调 focus；toolSchema raw 为 `ui.collapsible`；分页 pending 时沿用兼容旧页或显示加载行，不做本地过滤） | `ensureBrowser` 返回 data/exact/pending/failed（分页 key 缓存 8 个响应；旧分页 key 用 `browserStaleCompatible` 兼容显示），失败显示 `loadFailed` + `retryBrowser`；行详情状态 `browserDetailStatusOf`，失败 Retry `retryBrowserDetail`，加载/错误态在展开行内显示；切换筛选/排序/step 重置列表滚动回顶；定位补偿见 3.7 |

### 4.6 Details 页签 — Context Events

| 功能 | 新实现 |
| --- | --- |
| 标题、按 8 类型过滤（全选/单选/多选切换逻辑同旧：全选时点一个→仅该类型；单选时点另一个→全选；中间多选增减）、类型计数 | `events`/`EVENT_KINDS`；`toggleEventKind` 保留旧状态机 |
| 事件行：图标/彩色类型 badge（背景 alpha14%）、label、T/S 位置或时间、±tokens（compaction 红色且 gross/net title）、时间；可点击事件（inject/skill/compaction/ask/spawn 且有 stepID）跳 browser；空态/无匹配；列表最高 218（10 条×20 + 9×2 gap）、虚拟列表 + 可拖动滚动条 | `buildEvents` 复用（host 按 `turnOffset` 偏移轮次）；`eventLabelOf`/`eventAtOf` 全部文本逻辑迁移；全量过滤后交 `ScrollList` 虚拟化，不按 50 条增长 |

### 4.7 Details 页签 — Compactions

| 功能 | 新实现 |
| --- | --- |
| 标题、hint、空态、行：完整时间、auto/manual、before→after、reclaimed（正数绿、负数/0 淡化 textBase 非红；Compactions 行 `wrap:true`、`focusable:true` + 手型）；点击/键盘跳转浏览器定位 compaction 摘要；列表最高 218（10 条×20 + 9×2 gap）、虚拟列表 + 可拖动滚动条 | `buildCompactions`；`ScrollList` 虚拟化原生列表；`focusCompaction` 选中对应 step/打开 browser 条目并高亮 |

### 4.8 Details 页签 — File Activity

| 功能 | 新实现 |
| --- | --- |
| 标题/hint（count 或 Through step · count）、空态/step 空态 | host `fileList` 的 meta（`total`/`kindCounts`/`added`/`removed`；`stepID`/`recent` 过滤在 host）；空态/step 空态/noMatch |
| 筛选 All/Read/Write/Search/Images（带 ops 计数，点击已选恢复 all）、搜索、排序 Count/Lines/Latest/Path/Name；noMatch；列表最高 218（10 条×20 + 9×2 gap）、虚拟列表 + 可拖动滚动条 | host `fileList` 负责查询/筛选/排序/计数/分页（`fileListSlice` 与 GUI 共用，依赖 host 预计算 `opsCount`/`lines`/`latestAt`）；输入框 Editor；首次需滚动 Details 或点击“加载文件与命令记录”才展开（`toolScanRequested`，`scan.lazy`/`scan.load`）；加载中按 `recent=200` 请求部分页，历史完成后自动变全量；`ScrollList` 按可见范围请求 50 行页、页缓存只留相邻 ±1、带可拖动滚动条；切换 step/query/filter/sort 重置滚动回顶 |
| 文件行：chevron、文件类型 glyph（颜色+alpha背景）、dir/base、读/写/搜索徽章、+/-行数、时间；base 可预览（手型 + hoverGroup 色，非常驻下划线；点击打开预览；missing 加删除线且禁用）；整行 `focusable:true` 点击/键盘展开/收起；展开 ops 列表（kind/tool/detail、outcome、时间、T/S、failed 红点），ops 前 50 + Show all（每次 +50 重新请求前 N 条）；op 行 `focusable:true` 点击/键盘跳 browser 定位（虚拟列表 `scrollToIndex`）；`fileList`/`fileOps` 失败显示 `loadFailed` + Retry | `fileGlyphOf`/`splitFilePath`/`previewableFile` 复用；预览失败清 `fileChecks` 重查；`ui.rich` `onLink` + 行头 `hoverGroup`；行版本含展开态/opsLimit；`fileOps` RPC 按 `fileOpsLimit` 只取前 N 条（`file.ops` 在分页行中为空），失败与 `fileList` 共用 `retryListScans`；文件行头固定 20 高 |

### 4.9 Details 页签 — Commands

| 功能 | 新实现 |
| --- | --- |
| 标题/hint（runs · total · failed(rate)，step 范围版本）、空态/step 空态/noMatch | host `commandList` 的 `summary`/`counts`/`total`/`effectiveProgram`（host `summarizeCommands`/`commandListSlice` 与 GUI 共用；`stepID`/`recent` 在 host 过滤） |
| 筛选 All/Failed/Slow/Background（带计数，点击已选恢复 all）、最新/最慢排序、搜索（同时清 program）、程序下拉（All programs + name×count）、Attention 条（最慢/失败最多/重复最多/后台，可点选中/再点清除，active 高亮） | host `commandList` 接受 filter/sort/query/program/offset/limit 并返回 summary/counts/rows/effectiveProgram；Attention 构造逻辑迁移，基于 host summary；输入框 Editor；`ui.select` 程序筛选；保留 `cmds.*` 文案；Attention 条固定在虚拟列表上方 |
| 命令行：chevron、状态 glyph/颜色 + title（running 为 `●`）、nested/bg 标签、preview、lines/heredoc/inline 徽章、耗时（运行中显示 Running；≥60s 红、≥10s 黄、其余 textBase，始终 opacity 0.7）、时间/T/S（点击定位 browser）；Attention 条固定在滚动列表上方（不占 10 行视口）；列表最高 218（10 条×20 + 9×2 gap）、虚拟列表 + 可拖动滚动条；展开详情：状态、exit、duration、workdir（纯文本，不触发系统文件管理器）、timeout、output chars/truncated、T/S、Reveal（只定位 browser）、完整命令、输出行数/字符、输出文本（空显示 no text；加载中 loading，失败 `loadFailed` + `retryCommandOutput`）；定位 browser 工具结果；行头 `focusable:true` + 手型；`commandList` 失败显示 `loadFailed` + Retry | `buildCommands`/`commandDurationColor` 状态 glyph 复用；首次需滚动 Details 或点击“加载文件与命令记录”才展开（`toolScanRequested`），加载中 `recent=200` 部分页、历史完成后全量；`ScrollList` 按可见范围请求 50 行页、页缓存相邻 ±1、切换筛选/排序/query/program/step 回顶；`retryListScans` 清除 `commandList` 缓存重试；原生展开行 + 滚动 pre；`focusCommand`（不调用 `System.Reveal`）；`COMMAND_GLYPH.running.glyph="●"` |

### 4.10 Fleet 页签

| 功能 | 新实现 |
| --- | --- |
| 标题/hint（Tree/Timeline 切换）、Adaptive/Overview 切换、Timeline/Tree 切换 | 原生工具条 |
| 汇总 chips：agents、running（绿）、active（tip）、activeSum（tip）、tokens ↑↓、cost（节点上报优先，0/缺失时 models.dev 估算）、Parallel peak；tree 模式类别 chips | `fleetSummary`/`fleetTimeline`/`fleetCategories` 复用 |
| 空/加载/失败/截断/单节点状态 | 空森林按加载/失败显示 `loading` 或 `loadFailed` + Retry（`retryFleetModel`）；有旧数据时失败仍显示错误横幅；`fleet.truncated` 警告；`fleet.solo` 提示 |
| 树视图：tidy tree 布局、宽于侧栏分 band、父子连线贝塞尔（running 虚线/正常、子 hue、hover chain 高亮/暗淡）、卡片全部字段、pin/active/hover/键盘、点击/键盘卡片 pin、overview 跳转 pin+focus 并保留树模式（画布内行内 virtualList 标记滚到目标卡片） | `buildFleet`/`layoutFleet`/`fleetLinkPath` 复用；canvas 居中 `max(stageWidth,layout.width)`；原生卡片 `focusable:true` + 手型 + SVG 链接图（见 3.6） |
| 时间轴：每 agent 一行（顺序同树）、固定标签列（头像/缩进/名称/状态点）、共享压缩时间轴刻度（9pt，按宽度 3–21 tick）、Parallel 桶柱、rows bars（活跃 spans，无 spans 2px 标记）、空档 gap 橙色虚线+圆点+title `collapsed X idle`、links 曲线、now 橙线（仅 activeNow）、hover 高亮链/其他 0.35 透明、点击选中、Adaptive（每 5 活跃秒 1px，超宽可滚，最大高）、Overview 自适应缩放（wheel/Shift/横滚/×N）、hint、×N chip | `buildFleetTimeline`/`fleetPositionOf`/`fleetTimeAt`/`fleetAxisLabel` 复用；JS 滚动/缩放视口 + SVG surface；固定标签列同步 |
| 检查器：头像/状态/title/self/running/outcome、Unpin/Open、tokens/reasoning/cache/cost/active/steps/占比 chips、Delegated by（父链接/时间/描述）、Model config（agent · provider/model + id mono）、Context composition 2列 legend、Delegated prompt（max 96/展开320，>300 展开按钮）、Messages（`fleetDetail` 按 20 行/页 newest-first 请求最新页，`ScrollList` maxH 240 + 可拖动滚动条，计数 shown/total，展开 markdown，行 `focusable:true`）、Delegations（随 `fleet` 返回全部派发，`ScrollList` 虚拟列表 maxH 240，不分页；状态 glyph/agent/child/description/≈guessed/time，可跳转行 `focusable:true`，点击/键盘跳 child）；详情缺失/消息页失败按 pending/failed 显示 loading 或 `loadFailed` + Retry（`retryFleetDetail`） | `fleetHeadOf`/`fleetDetailOf`/`delegationsOf`/`fleetIncoming`/`fleetChain` 复用；原生节点；`Tabs.Open` 打开子会话；version 含 detailStatus/detailKey/页 stamp/滚动 stamp；外层自然高度不做内部滚动（由 `panel-scroll:fleet` 滚动），消息/派发子列表各自虚拟滚动 |

---

## 5. 视觉对等规范（验收基准）

- **字号/行高**（logical points，尽量逐项对应旧 px）：
  - root 正文 12 / lh 17.4；标题 14 semibold；section 标题 11 semibold tracking 0.44（英文可按旧视觉用大写，中文原文）；
  - hint/muted 11；field label 10 tracking 0.4；tabs/segment/toggle 11；chip 11；mono/mono id 10；stat value 13 semibold；hero/summary/current value 17–18 semibold；tooltip title 11 semibold，meta 10，footer 10；fleet card name 11 semibold，duty/metric 10，meta 9，avatar initials 8 bold，timeline label 10，axis tick 9。
- **间距/尺寸**：root pad 14 gap 12；card radius 8 border 1 pad 10×12 gap 8；section 标题行 gap 8；legend 2 列 gap 12/3；stats grid 4 列 gap 8×8（概览）或 3 列 gap 8×12（耗时）；chip pad 2×8 radius 999 gap 5；segment 容器 radius6 pad1 gap2，按钮 pad 2×8 radius5；toggle pad 2×7；bar 高 14 radius4，trigger 线宽 2 高约 15，tag 10 semibold 红；chart 高 112，bar 宽18 gap4，flags 头 34，tick 高15，band 高24；tooltip 最大宽 280/最小150 pad 7×9 radius7；fleet card 112 高，timeline row 24 高，label 列 132，body maxH ≈344；pre/md maxH 260，列表 scroll maxH 420，trend detail 高 152，fleet msg maxH 240。
- **颜色**：固定数据色与旧 hex 完全一致；中性文字/边框/背景/状态按 3.9 语义映射；确保暗色/亮色都检查；图表网格/选中背景用当前主题文字色 alpha（0.08/0.15/0.22/0.4/0.55 等旧值）。
- **交互态**：hover fill alpha 约 8%（旧 inset shadow currentColor 8%），active 边框/背景（旧 alpha 55%/8% 或 selected 状态），disabled opacity 0.25/0.4，focus 由宿主画焦点环（旧自定义 focus 样式不能完全复刻）；tooltip 悬停立即显示（宿主可能有延迟），滚动/窗口变化宿主自动收起或由 `ui.tooltip` 自身关闭，需实机核对；`FlagTip` 指针中心锚点 → 触发器锚点（宿主 tooltip 定位），保留翻转/避让能力。
- **必须截图的验收状态**：`docs/*.png` 对应画面在 light/dark、zh/en、400pt 宽度下重拍对比：overview、stats、token-stats、timing、current-context、subagents、entry、browser、browser-tool-result、trend、timing-trend、events、compactions、file-activity、commands、fleet-tree、fleet-timeline、fleet-inspector、fleet-delegation。

---

## 6. 性能与数据预算（64 MB / 250 ms）

Overview 快速路径：host 通过只读 SQLite（`hydrate`/`overview`）读取转录；Overview 只传紧凑 `SessionAnalysisPayload`（大数组为空），Details/Fleet 需要时才 `hydrate`/分块 `analyze`；Details 列表按可见行走分页 RPC（`fileList`/`fileOps`/`commandList`/`browser`/`fleetDetail`），不把完整行集留在 VM。

1. **消息与附件**：host 保存原始消息与完整 base64 附件；Browser 列表响应剥离 `files/text/input/output/schema/description`，仅展开行通过 `browserDetail` 懒取详情与附件；GUI 只保留紧凑响应和按条数/窗口上限（browser 8、browserDetails 128、brief 64、commandOutput 64、fleetDetail 16、fleetMessagePages 16、fileList/commandList 单查询页 ±1、fileOps 单展开、listScrolls 64）的缓存，不保存 transcript。
2. **避免整表重建**：分页/尾部合并复用未变消息对象，保留 WeakMap 缓存命中；`view.Memo` 区块级版本 + `ScrollList`/`ui.virtualList` 只渲染可见行（`renderRow` 每次新建节点）；hover 只更新相应分组。
3. **增量与刷新节流**：
   - 仅在 step/execution/compaction 完成事件后刷新，`STRUCTURE_MS=150` 合并突发完成事件；步中流式 delta、工具/文本/推理阶段结束等事件不刷新数据；
   - Fleet running 时钟 15 s；
   - 图表图片生成在 data/mode/theme/zoom 变化时做（hover 用原生 overlay），LRU ≤4 每图 + Release；全局活跃 Image ≤8–16；
   - 搜索过滤按输入触发 host 查询，超大 session 可在 Editor 变化后 50–80 ms 防抖再请求分页（旧即时过滤，视觉几乎无差）。
4. **分页**：全量历史 REST 每页 50（最多 500 页），尾部同步每页 20 并向旧页回溯直到与已知消息重叠（最多 25 页/500 条）；子会话列表每页 100（最多 50 页）；Details 列表页：`fileList`/`commandList` 每页 50（按可见范围请求，GUI 页缓存相邻 ±1）、`fileOps` 初始 50 且 Show all 每次 +50 重新请求前 N 条、`browser` 每页 100（host 默认上限 200）、`fleetDetail` 消息每页 20（newest-first，GUI 页缓存相邻 ±1）；Events/Compactions/Overview 子会话/Fleet 派发用 `ScrollList` 虚拟化；步骤下拉 200；`headersMany` 每批 64（仅 host RPC）。历史消息逐页原样 ingest，不在 GUI 累积。
5. **派生缓存**：实际缓存受上表上限约束（host：`SESSION_LIMIT=256`、`BROWSER_LIMIT=4`、`BRIEF_LIMIT=64`、`TAIL_IDS=500`、单条 `recentToolScan`；GUI：browser 8、browserDetails 128、brief 64、commandOutput 64、fleetDetail 16、fleetMessagePages 16、header 16、listScrolls 64、会话 UI 记忆 32，composition/ribbon/trend/timing 等模型按 base/filter/宽度/主题缓存）；缓存 key 需包含 header hash/list length/tail signature。
6. **大 Fleet 保护**：节点上限 200、深度上限 8、消息加载并发 3（优先 `hydrate`，回退 REST 分页）；触达上限时设置 `fleet.truncated` 并在 UI 显示警告（不静默卡死）；host 会话 transcript 上限 256。
7. **性能验证**：用 fixture 长会话（如 1000+ 消息、含大图/长工具输出/多级子代理）在 Rune 2.6.4+/2.6.6 中测首屏、hover、事件流、切页；检查插件 Inspector 的 heap/entry 时间；若超 250 ms，先缩小首屏分析（Overview 走 `overview` 快速路径，Details/Fleet 才 `hydrate`/分块 `analyze`/分页 RPC），而不是放弃功能。

---

## 7. 测试与验收策略

### 7.1 保留与新增测试

- **保留**：`tests/shared/**`（纯数学/分析，100% 覆盖）与 `tests/host/**`（storage/snapshot/handshake/plugin/sqlite；按当前 2.6.6 类型 mock 适配）。更新 `vitest.config.ts` 移除 Solid 插件/jsdom client project；覆盖阈值按文件 100%，当前门禁覆盖 `src/shared`、`src/host` 及纯逻辑 GUI 模块共 44 个文件全覆盖（另有 2 个空文件跳过）；当前 62 个测试文件 / 566 个测试通过（渲染/data 等大模块由 `tests/gui` 行为测试覆盖，未全部纳入 v8 覆盖率门禁）。
- **新增 GUI 纯逻辑测试（Node）**：
  - `data.ts` 解析/分页/合并/原文 ingest（保留附件 base64）/懒详情与各 RPC 失败重试/元数据事件刷新子会话（mock RequestAsync/RpcAsync）；
  - `state.ts`/`env.ts`/`data.ts` 状态机、事件节流合并（fake timers）、LRU、会话切换恢复；
  - 图表几何/视口/缩放/命中测试纯函数（移植 `overviewZoom`、`ribbonLayout`、`trendTicks`、`visibleWindow`、`revealScrollIndex` 数学）；
  - `browserModel`/`trendModel`/`timingModel`/`fleetModel` 投影与旧 Solid memo 行为一致性（对照旧 tests/client/models 用例逐条迁移）；
  - 旧 `tests/client/components` 行为用例迁移：用 fake `@opencode/ui` 记录建树 + 假 `view.Memo/Handler` + 假服务触发 handler，断言节点属性/子节点/文本/可见条件/状态转换（不依赖 DOM）；对 `contextView` 级交互用假服务端到端驱动状态。
  - 覆盖旧 helpers 的逻辑（browserUi/fleetUi/trendUi/session 构造改为纯数据 helper）。
- **删除**：`tests/client/setup.ts` 及 jsdom/Solid 专属挂载测试；`src/client/**` 旧代码在迁移完成后删除。
- **静态/构建检查**：
  - `tsc` 检查 host/shared/gui（含 `@opencode/plugin/gui-experimental/opencode.d.ts` 环境类型）；
  - `build-gui.mjs` 后检查 `gui/init.js` 只 `require` 允许宿主模块、无 server-only/网络/`atob` 硬依赖、大小 <2 MiB；校验 `gui/plugin.toml` id/version/contract/capabilities 与 package 一致；
  - `gui/locales/en.json`、`zh.json` 与旧 locale key 集合一致（diff key 集合）；
  - 包内容检查：`npm pack --dry-run` 含 `dist/index.js`、`dist/rpc.js`、`gui/plugin.toml`、`gui/init.js`、`gui/locales/*`、不含 `gui/tsconfig.json` 以外的多余文件（宿主忽略非白名单文件，但发布干净）。
- **实机验收**：
  - 开发用 `opencode-desktop --plugin-dir <repo/gui>`（免信任提示）或 `--plugin-hot`；`--plugin-index` 确认插件已加载、面板/命令/菜单贡献与错误；`--script`/Inspector 控制台调试。
  - 打包安装用 `opencode plugin add` 或本地包/`opencode.json` 全局配置；验证 trust 弹窗列出 `server-write`、拒绝后不运行、允许后加载、改文件后重新询问；确认 2.6.6+ 远程服务器与 Web 场景按来源服务器加载 GUI、按服务器弹信任提示、面板数据与实时事件正常且请求不跨服务器；旧版远程服务器仅 host RPC 可用。
  - 用 fixture 会话逐条走 4 节所有功能；对照 `docs/*.png` 截图检查视觉；light/dark + zh/en + reducedMotion + 窄屏 mobile + 热重载 + 断线重连 + host 插件未升级/缺失（host stale）演练。

---

## 8. 分阶段实施

| 阶段 | 内容 | 完成判据 |
| --- | --- | --- |
| **0. 打包/骨架** | 升级 `@opencode/plugin`/`@opencode/client` 类型；拆 `rpcContract.ts` 与 host 价格 loader；新增 `build-gui.mjs`、`gui/plugin.toml`、locales 复制、typecheck；空面板 `AddPanel/AddCommand/AddMenuItem` | `pnpm build` 产出 dist + gui/init.js；host typecheck/tests 通过；`--plugin-dir` 能加载空插件并看到入口与 `/context` 开关面板；无旧 `.cjs` 引用 |
| **1. 数据层与框架** | `store.ts`/`data.ts`/`services.ts`；REST 分页/合并/compact；host RPC 调用与 hello/prices/headers/snapshot；事件订阅节流；Refresh/Copy/Header/Footer/页签；主题 palette + i18n 重注册 | 会话能加载全部消息与 header/snapshot/config；事件流下尾部与结构更新正常；host stale/空态/错误显示正确；数据层单测通过 |
| **2. Overview** | 全部 Overview 卡片/统计/Token/Timing/Current Context/Subagents；`ui.field`/select 控件、chip/legend/stat/卡片 primitives | 与旧 overview/stats/tokens/timing/current-context/subagents 截图对照通过；所有状态/空态/成本回退正确 |
| **3. Details — 列表类** | Context Browser（分类/平铺/展开/搜索/排序/附件/raw-md-json）、Events、Compactions、Files、Commands；文件预览与 missing 检查；paging/scroll | 旧 browser/events/compactions/files/commands 全部用例与交互通过；文件预览打开独立 tab 并返回保留状态 |
| **4. Details — 图表类** | Trend + Timing trend 的 SVG surface 几何/交互/全览缩放平移/旗标/legend filter/Step brief/联动/键盘；自适应滚动方案先实机验证 wheel 穿透 | 与 trend/timing-trend 截图/交互逐项通过；wheel 以指针缩放、Shift/横向平移、×N 复位、键盘/联动/记忆均正常 |
| **5. Fleet** | 家族加载（祖先/children/消息/headersMany/LRU）；Tree 布局/连线/卡片；Timeline surface/标签同步/缩放；Inspector 全部内容与分页/打开子会话；running 时钟 | 旧 fleet-tree/fleet-timeline/fleet-inspector/fleet-delegation 用例与截图通过；并行/等待/gap/now/链高亮/子会话打开正确 |
| **6. 收尾** | 视觉细节校准、动效/reduced motion、窄屏、多语言；迁移/补齐测试与 100% 覆盖；README/README_en 更新安装、能力、`--plugin-dir`、Web/远程服务器支持与限制、迁移说明；清理旧 client/Vite 依赖 | `pnpm check` 全绿；`npm pack --dry-run` 正确；实机验收矩阵全部勾选；无残留旧 GUI 构建/依赖 |

---

## 9. 风险、限制与对策

1. **无编程式滚动 API**：原生 `scrollX/scrollY` 无 `scrollLeft/scrollTop` setter；`scrollIntoView` 无等价物；`Layout.ScrollGet/Set` 只存值不恢复。
   - 对策：图表用 JS 视口完全可控；列表用 `ScrollList`（`ui.virtualList` + 自定义可拖动/点击垂直滚动条），`onVisibleRows` 触发分页请求，`scrollToIndex` 定位；Details 定位用一处的 1px 行内 `ui.virtualList` 标记触发 `Tx::scroll_into_view`（`renderRow` 只返回纯 `ui.box`，所有区块仍在正常 render 阶段构建）：Browser 区块顶部的 `details-jump-marker:<gen>` 让卡片对齐视口（`pin.top` 根据调用方在 Browser 上方/下方选择 `0` 或 `r.height-DETAILS_VIEWPORT_CHROME`），Browser 列表内目标行则由 `setListScrollTarget` → `ScrollList.scrollToIndex` 滚动到 `rowSegmentStart + focusIndex`；`virtualList.renderRow` 每次回调必须新建节点（Browser 节点 segment 存 builder 函数），不能返回 render 阶段预构建节点或 `view.Memo` 缓存节点，否则 Rune 报 `a node from an earlier render can't be reused`。跳转在目标行尚未解析（host 分页 pending）时保持布防，目标行首次出现在响应页才消费。Overview→Fleet 保留当前 `fleetMode`：时间轴用 JS 行偏移（`fleetTop/fleetLeft`）定位；树模式在画布内目标卡片坐标放 `ui.virtualList` 焦点标记（`scrollY:false`，`scrollToIndex:0`，key 含 focusId+gen）滚动嵌套画布到卡片。切页签时节点保持挂载可保留主面板与列表滚动；remount/热重载后列表只按已记住的 `target`（通常 0/跳转目标）恢复，`memory.scroll/sections` 仅记录快照。
   - 残余差异：原生滚动像素级恢复、Fleet 树 stage 滚动位置跨 remount、列表滚动位置跨 remount/热重载（`ds.cache.listScrolls` 只用于分页窗口/滑块，不持久化恢复）、虚拟列表行滚出窗口后节点回收及行内滚动丢失、Details 行对齐与旧 `scrollIntoView({block:"start"})`/行居中略有差异；自下而上定位的标记偏移依赖 `r.height` 与固定 chrome 估算 `DETAILS_VIEWPORT_CHROME=140`（面板头部/页签/底部文案高度变化时可能留 20–50px 余量）；若宿主以后放宽 `renderRow` 的 render-frame 限制，可再评估简化。
2. **`ui.surface` 滚轮消费（残余限制）**：带 `onScroll` 的 surface 固定返回 true 消费滚轮。普通趋势/耗时柱图因此不传 `onScroll`，滚轮只滚页面，横向只能拖自定义滚动条/触控（不支持 Shift+滚轮/横向手势平移）；全览模式的 `onScroll` 绑定在 chart surface 上，只有指针位于 surface 内才缩放/平移（axis、刻度、图例、turn 条等区域滚轮仍滚页面），`ctrl/meta` 忽略，未使用 `precise`；全览横向溢出通过下方自定义 scrollbar 拖动/点击。
3. **宿主控件外观不可定制**：`ui.field`/`ui.select`/滚动条/焦点环/`ui.tooltip` 位置与动画由宿主绘制，不能 100% 复刻旧 CSS；布局、字体层级、颜色、间距、图标、数据与交互可保持对等。验收截图需标注这些宿主 chrome 差异。
4. **内存/性能上限**：64 MB 堆、250 ms 预算对超长会话/大 fleet 是硬上限。当前已把转录与统计计算迁到 host（`ingest`/`hydrate`/`overview`/`analyze`/`toolScan`/`fileList`/`fileOps`/`commandList`/`browser`/`browserDetail`/`brief`/`commandOutput`/`fleet`/`fleetDetail`），host 保存原始消息（含 base64 附件），GUI 只保留紧凑响应、按可见行的分页缓存与按需详情；Overview 优先走 host SQLite 紧凑 `overview` 载荷，详情历史走 `hydrate`/分页（全量 REST 回退 50/页、尾部 20 并向前回溯到已知消息、子会话 100/页）、`analyze`/`toolScan` 分块 RPC（核心与单块约 128-160KB）、Details 列表页（Files/Commands 50、Browser 100、Fleet 消息 20）、`ScrollList` 虚拟列表、缓存上限与 LRU 驱逐。注意 `browserDetails` 上限按条数 128 而非字节，展开含大图的少数行仍可能占用 VM 堆；极端会话仍受 host RPC 传输大小和 VM 可渲染节点数约束。200 条/页在含大工具输出的会话里单页可达 ~20 MB JSON（解码 + `ingest` 会超过 64 MB 堆），因此保持 50 条/页；`requestJson` 不再保留原始响应对象，避免响应文本与解析结果同时驻留。
5. **实时流式精度**：不再本地逐 delta 修改消息，也不在步中刷新数据；仅由 `session.step.ended/failed`、`session.compaction.ended/failed`、`session.execution.*` 等完成事件触发尾部 REST 合并（150 ms 合并窗口），每一步完成后更新一次，避免 agent 工作时高频刷新影响查看；事件连接断开期间靠 `Server.Connected` 重连补拉。
6. **`System.CopyText` 无失败反馈**：`env.copyText` 在同步抛错时返回 false 并显示 Error toast（`panel.copyFailed`）；API 无异步失败返回，成功 toast 仍为乐观提示。`panel.ts` 已按返回值选择 Success/Error toast；若需精确失败提示，需要宿主后续提供返回值/异步 API。
7. **配置/事件 shape**：`/api/config` 返回可能为数组或 `{data}`，`RpcAsync` 输出可能在 `res.json.output`/`res.json.data.output`；按 3.3 双重兼容读取，防宿主小版本差异。事件 payload 兼容 `data.sessionID` 与 `data.data.sessionID`（内置 usage 插件已有类似兼容）。
8. **附件懒加载与内存**：host 保存完整 base64；Browser 列表不返回 `files`，仅展开行经 `browserDetail` 懒返回附件并在 GUI 用 data URI 渲染缩略图（宽度 42、按元数据或 `imageSizeOf` 显示尺寸）；`browserDetails` 按 128 条 LRU 缓存而非按字节限制，极端大图可能抬高 VM 内存；非 `data:` 的 `uri` 附件通过 Links/System 打开。
9. **Fleet 家族加载**：旧 `session.sync({children:true})` 能一次性拿子会话；新 REST 需要祖先链 + 逐层 children 分页（100/页、最多 50 页），可能多次请求，已做防环、节点上限 200、深度上限 8，并在触达上限时显示 `fleet.truncated` 警告；`session.created/updated/moved` 重载子列表与 fleet，`session.deleted` 同步从子列表移除，仍可能有一次请求的短暂延迟。
10. **信任/分发**：包安装首次运行要求授权；更新文件后需重新授权；`--plugin-dir` 无授权。远程服务器/Web 端在 OpenCode 2.6.6 起按来源服务器加载 GUI 并分别授权，旧版远程服务器仍只提供 host RPC；2.6.6 的远程/Web 插件被限制只能访问来源服务器（`local`/`sidecar` 别名仅在匹配自带服务器时允许），因此 GUI 所有 RPC/REST 目标使用当前会话的 `serverId`；host half 仍可用 RPC。内置 `context` 插件 id 不冲突（我们的 key 带插件命名空间）。
11. **图标与文案**：旧图标名可能不在 Rune 图标集，需用 `gui/icons/*.svg` 补齐；`title` 原生 tooltip 改为 `help`/`ui.tooltip`，富 tooltip 锚点从指针改为触发器，位置略有差异；section 标题旧 CSS `text-transform: uppercase` 新无对应 CSS，可在英文目录文案/代码中处理（中文无影响）。
12. **测试环境缺失 DOM/VM runner**：无法对 Psychoscript 节点做真正的布局/渲染断言；用纯逻辑/假节点测试 + 实机矩阵覆盖，布局/视觉风险靠实机截图收口。
13. **第三方插件文件预览限制（2.6.4）**：`Workspace.OpenFile` 对第三方插件固定进入 Files source viewer，`Links.Open` 固定走受限链接；HTML 隔离预览依赖 `browser` 契约 + `embeds` 能力且要求路由会话/宽窗口/浏览器插件就绪；Web（wasm32）/远程工作区的本地 `Workspace.ReadFileAsync`/`Images.LoadWorkspace` 不可用，现改用 `Server.RequestAsync`/`Images.Load` 走服务器 `/api/fs/read/...` 兜底，Markdown 内联本地图片仍受 `ui.markdown` 无 media store 限制。已按 3.8 分流并提供错误态/源码/默认应用兜底；若未来宿主为 `ui.markdown` 增加工作区图片可再补齐。

---

## 10. 100% 完成定义

- `src/client/**` 旧 SolidJS 实现与 Vite GUI 构建完全移除；`package.json` 仅保留 server + Psychoscript GUI 入口，发布包含 `gui/plugin.toml` + `gui/init.js` + `gui/locales`。
- Host RPC 仍兼容旧契约并全部由新 GUI 经 `Server.RpcAsync` 调用；旧 header 存储数据可直接读取；`header/headers/headersMany/snapshot/prices/hello` 行为一致。
- 4 节清单中每一项都在实机可用，关键文案/空态/错误态齐全，中英文 key 与旧一致。
- 趋势/耗时/Fleet 时间轴/树/检查器视觉与旧截图对照通过（除明确记录的宿主控件 chrome 差异）；交互（hover/click/键盘/滚轮缩放以指针为锚/Shift+平移/×N/双向联动/筛选/分页/记忆/文件预览/子会话打开）全部通过。
- `pnpm check`（类型检查 + 单测 + 100% per-file 覆盖）、`pnpm build`、`npm pack --dry-run`、实机验收矩阵与信任/安装测试全部通过。

---

## 11. 实施记录（已落地）

- **打包与清单**：`package.json` 的 `./gui-experimental` 指向 `./gui/plugin.toml`，`files` 含 `gui`；`gui/plugin.toml` 声明 `id=opencode-context-insights`、`contract=1.22`、`capabilities=["server-write","embeds"]`；`scripts/build-gui.mjs` 用 esbuild 打 CJS bundle 到 `gui/init.js`、复制 `locale/*.json` 到 `gui/locales/`、同步版本号，并做“仅允许宿主模块 / 无 fetch / 无 server RPC / <2 MiB”烟雾校验。旧 Vite/Solid 依赖与 `vite.config.ts` 移除，`@opencode/plugin`/`@opencode/client` 从 2.6.4 同步至 2.6.6，lockfile 与 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 已更新（contract 仍为 1.22）；当前 `gui/init.js` 约 549 KB。
- **数据层与契约拆分**：`src/shared/rpcContract.ts` 拆出 `RPC_ID/HEADERS_MANY_MAX/RPC_METHODS`；`src/host/prices.ts` 承载 models.dev 抓取，`src/shared/cost.ts` 保持纯函数；`src/shared/media.ts` 改为纯 JS base64 头部解码（不依赖 `atob`）；共享附件类型支持 `width/height/bytes` 元数据以展示附件信息；GUI 不再剥离 base64，原始消息交给 host 存储，Browser 详情按需返回 `files`。
- **Psychoscript GUI**：`src/gui` 下完成状态/修订号（`state.ts`）、REST + RPC + 事件节流 + 分页（原文 ingest）+ 懒详情 + Fleet 家族加载（`data.ts`/`env.ts`）、派生缓存（`derive.ts`）、主题调色板（`palette.ts`）、SVG 图片 LRU 预算（`charts.ts`）、i18n/主题重注册、面板/命令/菜单入口（`index.ts`/`panel.ts`）。三个页签与全部旧卡片、筛选、图表、旗标、检查器、文件预览、子会话打开均完成移植（`sections/overview.ts`、`sections/browser.ts`、`sections/trends.ts`、`sections/fleet.ts` 及其模型/视图辅助模块）。
- **测试与覆盖**：`tests/shared`、`tests/host` 保留；新增 `tests/gui`（纯逻辑、数据层、趋势/详情渲染模型、文件预览路由/链接解析/工作区外绝对路径实例、热状态快照序列化/恢复），当前共 62 个测试文件 / 566 个测试通过；覆盖率门禁覆盖 `src/shared`、`src/host` 与纯逻辑 GUI 模块共 44 个文件 100% statements/branches/functions/lines（另有 2 个空文件跳过）。新增 `tests/shared/lists.spec.ts`、`tests/host/sqlite.spec.ts`、`tests/gui/preview.spec.ts` 及契约 4-9/分页/虚拟列表/滚动条/时区/Web 远程相关回归测试。旧 jsdom/Solid 组件测试不再适用，已移除。
- **统计迁移到 host（性能优化，不降级）**：新增契约 2（`src/shared/analysis.ts`、`rpcContract.ts`、`host.ts`、`rpc.ts`）与 `src/host/analysis.ts`。GUI 只按页（全量 50 条/页、尾部按页并回溯到已知消息，现行 20 条/页）通过 REST 拉取消息并原样逐页 `ingest` 转发（含 base64 附件），不在 VM 内保留转录；host 维护转录并计算 `analyze`（核心统计，不含命令/文件大数组）、按需 `toolScan`（命令输出置空）、`browser`（轻量分组 + 搜索命中 id）、`browserDetail`（展开行懒取 text/input/output/schema/description/files）、`brief`、`commandOutput`、`fleet`/`fleetDetail`（复用 shared 的 forest/head/delegation/timeline 计算与 span cache，并并发读取 header 版本）。所有 RPC 输出经 JSON-safe 清洗；修复 `buildPriceBook` 对 `canonical` 为 `undefined` 的写入导致 `prices` RPC 校验失败，以及 host 对同 key 并发 analyze/toolScan 的重复计算。GUI 侧新增请求串行/失败保护、LRU 上限（browser 响应 8、详情 128、brief 64、命令输出 64、fleet 详情 16）、分析 stamp 避免过期响应与无效重算。真实数据（335 条消息）实测：host `analyze` 首次 60ms/329KB JSON，缓存命中 0ms；`toolScan` 637KB；`browser` 轻量分组 31KB；GUI 侧紧凑数据（analysis+toolScan+browser+fleet+brief）按 64MiB VM 堆模型合计约 1.9MiB（Overview 不保留 toolScan 时约 0.9MiB）。模拟 Rune 渲染首屏 Overview 约 3ms，Details 约 21ms，Fleet 约 4ms。
- **250ms slice 根因修复（价格目录）**：实机错误 `Stopped drawing: The program ran longer than 250ms without awaiting.` 并非渲染节点或统计数据导致（分阶段标记显示 Overview 渲染仅约 2ms），而是 `loadPrices` 在 VM 内同步执行 `buildPriceBookFromEntries(entries)`，处理约 1.5MB 的 models.dev 目录（数千条、每条 12 次 Map 写入与规范化）超过 250ms，触发 VM fatal 后整块面板显示错误卡；同时 `prices` 未传 `directory` 会落到默认工作区的另一个 host 插件实例，导致成本计算未使用价格表、`priceVersion` 不一致并触发 analyze 重试。修复：host `prices` 只返回 `{ready, version}`；GUI 不保留 `priceBook`，只按目录保存 `priceVersions`/失败时间/TTL 并把 `directory` 传入 `prices` RPC；`analyze` 采用 host 返回的 `priceVersion`（最多一次价格版本重试，避免跨 host 实例重启循环）；`fleet`/`fleetDetail` 缓存键按目录价格版本生成。修复后真实 Desktop 中 Overview 与 Details（toolScan 1.26MB、browser 114KB）连续重绘/交互不再触发 slice 错误。
- **成本口径对齐（契约 3）**：`buildCost` 优先使用 `message.cost`（>0），仅在 0/缺失时按 models.dev 单价估算；`analyze` 接收 GUI 汇总的已加载子孙会话摘要（`children`）并返回 `childCosts`（子会话上报为 0 时用会话 tokens + 模型单价估算）；Overview 成本卡显示本会话 + 子会话总成本、拆分与 provider/估算/混合说明；子会话列表优先实时上报成本，零上报时取估算；`session.usage.updated` 实时更新 `info.cost/tokens`，零上报子会话触发祖先防抖重算；`HOST_CONTRACT` 升至 3。README/GUIDE/迁移文档同步，新增 `tests/gui/overviewCost.spec.ts` 等测试。
- **文件活动预览修复（契约 1.22）**：升级 `@opencode/plugin`/`@opencode/client` 到 2.6.4 并把清单改为 `contract = "1.22"`、`capabilities = ["server-write", "embeds"]`。新增 `src/gui/preview.ts`（桌面端在 Context 面板内用覆盖层显示预览、保持 Context 挂载，窄窗口保留 `preview` 实例面板 + Context mobile `cached:true`）：HTML 优先走 `Contracts.Use("browser")` 的 `canOpen/openFile` 隔离浏览器预览，不可用时用 `Embeds.CreateAsync` + `ui.embed` 内联兜底；Markdown 用 `Workspace.ReadFileAsync` + `ui.markdown({ onLink })` 原生渲染并按文档目录解析相对链接；图片/SVG 用 `Images.LoadWorkspace` + `ui.image({ preview:true })`（Web/远程回退到 `Images.Load("/api/fs/read/...")`）；Markdown 在本地读取失败或不可用时回退到 `Server.RequestAsync` 读取同一服务器文件路由；其余可预览文本/代码用 `Workspace.OpenDocument` + `ui.codeView` 原生高亮查看器。预览含返回/重试/打开源码/默认应用打开按钮、12 条预览 LRU 与句柄释放、独立 `previewChanged` 重绘信号、活动预览热状态保存、memo 状态版本联动；Context 嵌套 memo 与各页签 `panel-scroll:<tab>` 稳定 key 保证关闭预览后页签/滚动/选中/筛选全部保留；`panelSupport.ts` 新增并测试 `filePreviewKind`、`previewInstanceOf`/`previewPathOf`、`resolveLocalLink`、`fileHref`/`toFileUrl` 及 `serializePanelMemory`/`restorePanelMemory`，locale 增加 `preview.*`（含 `preview.close`/`preview.missing`）中英文文案，README/迁移文档同步。
- **页签滚动保留与 `globalThis` 崩溃修复**：`panel.ts` 在 `panel-body` 内为访问过的页签各保留一个四边 `pin` 重叠的 `panel-scroll:<tab>` 滚动视口（非活动页签 `opacity:0` + `disabled:true` 隐藏但不卸载），正文用 `view.Memo("panel-tab:<tab>", 记住的版本)` 按页签缓存；切换页签时活动页签更新版本重建、旧页签保持原 memo/节点，Rune 不会 prune 其主滚动与内部 `ScrollList` 的滚动状态。Rune VM 没有 `globalThis`，`fleetDerive.ts` 的 15s 编队时钟与 `data.ts` 的 `scheduleTail`/`scheduleFleetReload` 改为直接调用宿主声明的 `setInterval`/`clearInterval`/`setTimeout`，修复编队页签包含 running 会话时偶发 `ReferenceError: Unknown identifier 'globalThis'` 崩溃。
- **实机体验修复（菜单去重 / 详情页内定位 / 命令 Reveal）**：`context` 面板 `AddPanel` 增加 `launcher:false` 并保留显式 `AddMenuItem("session.panel")`，消除宿主自动 launcher 与菜单项重复；移除独立聚焦视图，改为详情页内 Browser 定位（见 3.7：1px 行内 `ui.virtualList` 滚动标记；7 个区块保持为普通子节点，修复 Trends/Timing 在 `renderRow` 中调用 `ui.surface` 报 `ui.surface draws only while a plugin renders`）；命令 workdir 改回不可点击纯文本，Reveal 与时间/T/S 按钮仅定位 browser，不再调用 `System.Reveal` 打开系统资源管理器；上下文趋势每步分类估算按 provider `prompt` 校准（`buildTrendBase` 的 `calibrateTrendRow`），修复输入值与 y 轴刻度不匹配。
- **刷新时机限制（仅每步完成后）**：`handleServerEvent` 改为只在 `session.step.ended/failed`、`session.compaction.ended/failed`、`session.execution.succeeded/failed/interrupted`、`session.idle` 完成边界调度 `scheduleTail`（`STRUCTURE_MS=150ms` 合并）；步中流式 delta、text/reasoning/tool/shell/synthetic/skill、`step.started/first-token/streamed`、`compaction.started/delta`、`execution.started`、`status` 等事件不再拉取尾部/分析数据、不 bump 版本、不重绘；`scheduleTail` 只保留单一定时器路径，移除 `SETTLE_MS`/`BROWSER_LIVE_MS` 与 `textTail`。手动 Refresh 仍强制刷新。
- **上下文浏览器横向裁切与定位展开修复**：`Pre`、富文本 raw/JSON/Markdown 容器去掉 `scrollX:true`（Rune 横向滚动会把单子节点设为 max-content 不换行并被外层纵向滚动裁切），改为 `ui.col` 纵向滚动 + 满宽换行文本；`ui.markdown` 传入实际可用数值宽度（`r.width - 110`，宿主默认 696），JSON 用 `ui.code({wrap:true})`；toolSchema 参数描述补 `shrink:true`。移除 Browser 顶部独立 focus 块与组内/平铺跳过逻辑，定位统一由 `browserFocusIds`/`browserFocusMatch` 把逻辑锚点解析到真实行 id（工具/嵌套 `:N` 回退到 `:result`；tool skill 事件 id 与 Browser 行对齐），目标行在原分类组内自动展开/高亮（契约 9 后由 host 分页保留离窗 focus 行，不再依赖行搜索/200 条切片）；brief/命令/文件 op 定位都写入 `browserFocus`。
- **可点击元素手型光标修复**：Rune 不会只因 `role:"button"`/`onPress` 自动显示手型，必须显式传 `cursor:"pointer"`（禁用态为 `"default"`）。为 Trend/Timing 柱状图与全览图 surface/绘图区、turn 标签、图例、里程碑筛选、Step brief chip、缩放 chip、旗标导航、滚动条轨道、`PressButton`/`Segment`/`CountToggle`/`StackedBar` 分段、下拉选择、面板页签与头部按钮、预览按钮、Fleet 卡片/时间轴标签/检查器消息与委派行、Overview 子会话行等补齐手型光标。
- **本轮差异修复（P0/P1/P2）**：
  - P0 数据/错误态：`ensureSession`/`loadNodeMessages` 仅完整成功才 `loaded=true`；面板顶部 `loadError`/`analysisFailed`/`hostStale` 提示与 Retry；`analysis`、`headers/header`、`toolScan`、`browser`、`browserDetail`、`brief`、`commandOutput`、`fleet` 模型、`fleetDetail` 增加 loading/失败态与显式重试（`retry*`），并有对应单元测试；`headers` 加载失败会清 `headerLoading` 且 Retry 重新拉 headers；`fetchChildren` 仅完整加载替换且最多 50 页，`session.created/updated/moved/deleted` 维护子会话列表与 fleet；`ensureFleet` 节点上限 200、深度上限 8 且触达时设置 `fleet.truncated`。
  - P0 大图附件：GUI 删除 `compactMessage`/base64 剥离，完整消息原样 `ingest` 给 host；Browser 列表仍用 `stripBrowserRow` 去重字段，展开行由 `browserDetail` 懒返回 `files`（含 data），缩略图用 data URI 渲染，附件卡/图片补 `label` 与可聚焦性。
  - P1 交互：Details 定位保留顶部 `details-jump-marker`（契约 9 后 Browser 列表内定位改为虚拟列表 `scrollToIndex`，不再使用 `details-row-marker`）；host 列表 pending 时保持跳转布防直到目标行出现在响应页；Browser 搜索改为随分页请求发 host（旧本地过滤已移除）；聚焦行可点行头折叠/展开且切换焦点重置折叠；Trend 分类图例/柱子类别点击触发 Browser 跳转、brief 失败重试、详情 key 含 step id 切换回顶；Overview→Fleet 不再强制时间轴，树模式用画布内 virtualList 标记定位；所有自定义 `role:"button"/"tab"` 节点补 `focusable:true`（禁用除外），焦点行加 outline；`trendMilestoneFilter` 接入 `PanelUiState` 并随热状态持久化；Overview 子会话 running/hue 与 Fleet 对齐；Copy 按 `copyText` 返回值 toast；文件预览失败重查存在性，非内联预览打开源码时关闭 preview 面板并回到 Context，预览 `list` 支持 `p2.*` 绝对路径实例。
  - Fleet 树卡片还原：卡片根节点由 `ui.box`（横向 row）改为 `ui.col`，修正头像/指标/构成条/元信息横排；补偿内边距 `px:9, py:8`、hue 条 `pin:{left:1,top:1,bottom:1}`、移除 `selected`、恢复旧 `line-height:1.45`（card texts/badge/chips/avatar）并补 `noWrap`/`truncate`；链接 SVG 去掉旧 DOM 没有的 `stroke-linecap`。细节渲染回归测试锁定列布局、内边距、hue 条与行高。
  - P2 行为视觉：Section hint 右对齐；`COMMAND_GLYPH.running` 恢复 `●`、命令时长始终 opacity 0.7、输出失败 loading/Retry、Attention 条置于滚动列表上方；事件/压缩/文件行头 20 高固定或 minH、四个 Details 列表统一 218 高（10×20 + 9×2）；Compaction 行 `wrap:true` 且负值/0 淡化非红；文件路径移除常驻 `underline:true`；Trend/Timing overview 溢出时加可拖横向滚动条；Fleet 时间轴 fit/数据行数变化重置 zoom/pan/滚动，stage 宽度按面板宽度减 54；Fleet 检查器详情 pending/failed；toolSchema raw 改为 `ui.collapsible`；Browser 行版本包含 detailStatus/rawOpen/localRev。
- **OpenCode 2.6.6 Web/远程 GUI 适配**：host 探测（`hello`）与价格加载（`prices`）不再硬编码 `"local"`，改为传递当前会话/数据集的 `serverId`；`panel.ts`、`env.openFleetChild` 与 fleet 事件重载的兜底改取 `Servers.Current()` / `state.hostServerId`，避免远程插件在 2.6.6 的来源服务器 scope 校验下被拒绝；依赖 `@opencode/plugin`/`@opencode/client` 同步到 2.6.6（contract 仍为 1.22，无 API 变化），README/README_en 更新 Web/远程加载要求（2.6.6+，远程服务器同步升级）。同时优化超长会话 Details 首次打开与重复绘制：`browser` RPC 未打开的分类只返回 `count` 与 token，仅返回已打开分类（或平铺模式）的 light rows，分组增量改按 `count` 计算；`toolScan` 与 header 响应只 bump 局部 section revision / `fire()`，不再递增全局 `data` revision 触发 Trend/Timing/图表全量重建；Files/Commands 的全量 `toolScan` 改为首次滚动 Details 或点击“加载文件与命令记录”时才按需加载（后续契约 9 进一步改为 `fileList`/`commandList` 分页 RPC，首次打开 Details 不再传输全量命令/文件记录），文件派生结果与命令派生结果按 base 缓存，文件存在性检查改为小批量并发；非全览模式跳过 Trend/Timing ribbon polygons 计算；`buildMilestones` 的 `lastAtOrBefore` 改为二分查找。随后修复 Web 超长会话打开详情的内存/超时问题：历史页保持 50 条（实测 `ses_d825…` 200 条/页单页 ~20 MB JSON，会超过 64 MB VM 堆），`requestJson` 丢弃原始响应对象并逐页显示已读取条数；历史加载中、`analysisPending` 或详情模型预热中（`detailsWarm`）当时只显示单一加载卡片，不再请求/绘制半截 Browser 或空图表（后续被渐进加载取代：加载中立即渲染外壳与占位，列表先显示部分数据，仅图表预热时占位）；Trend/Timing 模型只在 Details 激活时预热（`env.setView` 切到 Details 时触发 `ensureBrowserWarm`，`requestAnalysis` 仅在当前视图为 Details 时启动），避免 Overview 打开插件时额外保留大缓存；`toolScan` 到达后异步预热 Files/Commands 派生结果并在步骤间 `setTimeout(0)` 让出 slice；`categoryDeltas`/分类校准循环减少临时分配，ribbon 布局结果按 base/filter/宽度缓存。
- **运行中会话 Details 超时修复**：`session.usage.updated`、header/snapshot 完成与尾部刷新会递增全局 `data/structure/settle` revision；此前 `sessionBaseOf` 的浏览器 base key 与各 Details `view.Memo` 版本都包含这些 revision，导致运行中每步事件都绕过 `detailsWarm` 加载卡，在绘制 slice 内同步重建 `buildTrendBase`/`buildTimingBase` 等模型并超过 250ms（`Stopped drawing: The program ran longer than 250ms without awaiting.`）。现在 Details base key 只随 analysis/workspace 变化（`indexOf` 同理），Browser/Events/Compactions/Files/Commands 与 Trend/Timing 的 memo 版本去掉无关全局 revision，Browser section 单独跟踪 revision/header 字段；运行中事件只做轻量重绘，新 analysis 仍走 `ensureBrowserWarm` 异步预热。新增回归测试锁定跨全局 revision bump 不失效、analysis 变化才重建。运行中刷新进一步改为局部更新：Details 已显示时，新 analysis 先在 UI 外异步构建 trend/timing 模型并保持旧树挂载，就绪后一次性替换 analysis 与缓存，不再切到加载卡（避免整页刷新和滚动位置丢失）；`session.usage.updated` 与 snapshot 在 Details 可见时不触发重绘；Browser 请求跨 revision 时暂时沿用兼容的旧行直到新数据返回（避免列表区先清空再出现），`toolScan` 同样保留旧结果直到新 scan 到达；Files/Commands/Compactions 的 memo 不再依赖 base.key，只在各自数据变化时重建，Trend/Timing/Browser/Events 等区块各自局部更新且内部滚动容器 key 保持稳定。
- **运行中编队局部更新与滚动保留**：Fleet 的 `baseVersion` 不再包含 `rev.fleet/structure/settle/ui/data`、`fleetNow`、`priceAt` 与所有派生对象 ID，改为只含主题/语言/尺寸/固定与悬停状态；Tree/Timeline/Inspector 各自把真正依赖的派生对象（layout/heads/activeOf、timeline、node/detail/delegations/incoming）放进自己的 memo 版本，无关实时事件与详情到达只命中缓存。`ensureFleetModel` 只提交与 `fleetModelWanted` 一致的最新响应，丢弃 in-flight 期间已被新请求取代的中间模型，避免一步内多次提交重绘；Fleet 请求/详情 key 改用稳定的 headers 列表签名，`reloadHeaders` 开始时的 `headersLoaded=false` 不再制造多余请求。`ensureFleetDetail` 在新 revision 加载期间返回同会话上一版 detail（列表不消失、内部 ScrollList key 不变，详情滚动位置保留），新 detail 到达后替换并淘汰同会话旧缓存，避免长会话每步累积多份完整 rows；快照完成仅在 Overview 可见时 bump data，usage 更新在 Details/Fleet 可见时合入下一轮模型刷新。运行中 Tree/Timeline 的稳定容器 key 保持不变，仅模型真正变化时按区块更新。
- **时间显示按客户端时区**：Psychoscript/Rune VM 的 `Date` 在 Web/wasm 上取不到本地时区（本地时间 getter 回退 UTC+0）。GUI 初始化时通过 `System.UtcOffset(at)`（入参为毫秒时间戳，返回该时刻 UTC 偏移秒数；宿主按客户端/浏览器时区与夏令时计算）安装全局偏移解析器，`clock`/`stamp`/`localTimeParts` 与 Fleet 时间轴 `fleetAxisLabel` 统一按客户端时区格式化；缺少该服务时回退到运行时 `Date` 本地时区。新增单元测试锁定正偏移跨日、Fleet 刻度与 `createEnv` 安装的偏移。
- **编队 hover 切换保留滚动位置**：Inspector 外壳保持自然高度（不设固定高度，滚动放在 Fleet 卡片内；契约 9 后消息/派发子列表各自是 maxH 240 的虚拟滚动区）；pending detail 时先复用 `fleet` 响应中的 `heads`（prompt/步骤/构成/成本）渲染，减少内容塌缩。`renderFleet` 用 `memory.scroll.fleet` 记录的外层滚动偏移给 Fleet 卡片设 `minH = offset + 视口估算高度`（仅滚动后生效），即使 Inspector 内容因 hover 切换或 detail pending 变短，`panel-scroll:fleet` 的新 `max` 也不会低于当前偏移，避免被 Rune clamp 回顶。`fleetHoverHandler` 的 leave 事件仅在当前仍悬停该节点时清除 `fleetHover`，防止快速跨卡片时旧 leave 清掉新 hover。新增回归测试锁定自然高度、head 回退渲染、滚动 minH 与跨节点 hover 行为。
- **运行中 Details 250ms 切片根因修复（buildTrendBase）**：在 2.6.6 Web/wasm32 中实测，2247 步会话的 `buildTrendBase` 单次同步执行约 168-180ms（行校准+delta 约 103ms、Map/分类扫描约 40ms、milestones 约 8ms、ribbon/groups 约 15ms）；运行中每次新 analysis 在 `requestAnalysis` 的 staged `buildBrowserWarmModels` 内同步构建它，稍有步骤增长、GC 或 CPU 抖动即超过 250ms slice 并触发 `Stopped drawing`。修复：① `buildTrendBase` 合并行校准与 focus 过滤、用固定分类字段替代 `CATEGORY_ORDER` 动态循环、单遍构建 rows/deltas/index/turnRows/分类集合，`trendGroupsOf` 按 turn 段分组不再逐行创建对象，`buildTrendView` 的最大值计算改为单遍固定字段；② 新增 `buildTrendBaseChunked`（默认每批 384 行，批间 `setTimeout(0)` 让出 VM slice），`buildBrowserWarmModels` 的首次预热与运行中 staged 更新统一使用它，使单 slice 保持在约 15-25ms；③ `trendBaseCacheKey` 按实际 focus 归一化，未打开分类时切换平铺不再无谓重建 Trend 模型。实测同上会话：chunked 趋势预热总计约 203-262ms（分散到多个 slice），运行中 staged 更新 `sourceMs≈3ms`、Trend chunked、Timing 约 35ms、提交后 `renderBrowser` 约 39ms；`toolScan` 预热 files≈67ms / commands≈40ms，全览渲染约 61ms（`buildTrendView` 约 37ms），均无 250ms 超时。新增 chunked 与同步模型等价、平铺缓存键归一化回归测试。
- **Host 侧预计算与分块 RPC（继续压缩运行中 Details 大 slice）**：实测真实长会话（2401 消息/2247 steps）`analyze` 响应约 2.24MB、`toolScan` 约 2.79MB（commands 2.34MB、files 0.5MB）、tail100 约 0.85MB；host 调用等待不计入 GUI CPU，但 `Server.RpcAsync` 返回值跨 host→VM 转换发生在 VM `run()` 内，单次 2MB+ 转换会占满甚至超过 250ms slice。处理：① host 预计算并返回 `toolScan.files` 按 workspace 分组后的 `FileRow[]` 与 `commandSummary`，GUI 不再全量分组/汇总（有 step cutoff 时只过滤重算）；`analyze` 新增 `timingSummary` 并复用 `turnTiming`，GUI `buildTimingBase` 直接使用 host 汇总与 turn 行。② `analyze`/`toolScan` 支持 `part` 分块：`core` 返回除大数组外的主体，随后按 `steps`/`tokenSteps`/`stepTiming` 与 `commands`/`files` 逐块取 `rows`；host 按每块约 128KB JSON 预算打包（单行超大时独占一块，行数上限 1024），带缓存快照 `key` 检测过期（`stale`）并重试，旧的整包响应仍直接兼容。真实数据下 `analyze` core 约 160KB、后续单块最大约 129KB（steps 5 块、tokenSteps 7 块、stepTiming 7 块），`toolScan` commands 19 块、files 5 块、单块最大约 128KB（改造前 2.79MB 单次转换）。③ 运行中尾部同步从 100 条降为 20 条并向前翻页直到与已知消息 id 重叠（最多 25 页），把 REST 响应与 `ingest` 入参两次跨 host 转换都压到小页（典型约 74KB），不丢消息。④ `requestAnalysis` 的 staged 预热前、`warmToolScanModels` 与 `buildTrendBaseChunked` 起始显式 `await` 让出 slice；`browserWarmSource` 不再构造未使用的 `turnStepCounts`。新增 host 分块/过期 key 与 GUI 分块重组/尾部重叠翻页回归测试。
- **详情渐进加载（尾页优先 + 部分态）**：超长会话此前 `renderBrowser` 在 `loadingHistory` / `analysisPending` / `detailsWarm` 任一状态都返回单一加载卡，必须等全部分页、完整分析与预热结束才显示。现改为：① 历史分页从最新 50 条开始向旧页回溯，host `ingest` 新增 `prepend` 模式（含重叠更新/页内去重）把旧页插到已有后缀之前，host 始终按 oldest→newest 保存完整转录；② 详情页可见时首屏入库后立即请求部分分析，加载期间每约 1.2s 刷新一次部分分析（加载中 stale/重试不标记 `analysisFailed`，完成后由 `ensureSession` 最终请求完整分析）；③ `renderBrowser` 不再整页阻塞，立即渲染外壳、进度行与区块占位，部分分析到达后 Browser/Events/Compactions 等列表先显示实时数据，Trend/Timing 仅在预热时占位（预热完成或 staged 更新后替换），`toolScan` 在用户滚动到文件/命令区域后于首个部分分析检查点先拉取一批最新数据（历史加载完成后自动刷新为全量扫描）；④ 部分分析请求期间暂停下一页 ingest（最多等待约 1.6s），保证 host 分析缓存 revision 在分块 RPC 期间不变化，避免部分分析反复 stale 直到全量读完；⑤ 只加载末尾切片时轮次会从 1 重新编号（真实最后为 Turn 41），视觉上仍像从第 1 轮涨到第 41 轮：GUI 并行用便宜的 `type=user` 分页统计总轮数，首屏 `ingest(reset)` 带 `turnTotal`，host 以已加载 user 消息数计算 `turnOffset` 并传给 `buildSessionIndex`/`buildEvents`/`buildBrowserGroups`，使部分态一开始就显示真实末尾轮次/步序，旧页 prepend 只在左侧补更早轮次；完整分析到达前 `historyPartial` 期间隐藏会从 1 变到 N 的 step 刻度、全览步数标签与 `steps` 计数（显示 `…`），完成后显示真实总数。新增 host offset/末尾轮次回归测试、shared offset 测试、GUI `type=user` 计数与 `historyPartial` 清理/渲染测试。
- **加载中趋势图/摘要闪烁修复**：此前 `ensureStepBrief` 缓存键用每次分页 ingest 都会递增的 `ds.revision`，历史加载期间每页都会把当前 step brief 变成 pending→重新请求→ready，`briefKey` 变化使整个 `trend-section` Memo 反复重建（连带重建图表与详情卡）；即使选中步骤没变也会持续闪烁。现改为：① brief 缓存按当前展示的 `analysisVersion` 失效（分页 ingest 不再失效），并采用 stale-while-revalidate：已有内容继续显示，后台刷新新分析快照，响应内容相同则只更新缓存键、不递增版本也不 `fire()`；只有内容变化才递增 `briefVersion`/触发一次重绘；② `trend-section` 内再拆出 `trend-chart`、`trend-detail-card`、`trend-brief-card` 三个子 Memo：brief 内容/状态变化只重建 brief 卡片，图表与详情摘要 Memo 版本不变时复用，不随外层重建；③ 趋势图 SVG 按内容哈希（SVG 实际字符串的 FNV 哈希 + 长度）复用 `Images.FromSvg` 句柄：部分分析更新但可见 SVG 内容相同时不再新建/解码图片句柄，避免图表闪一下；缓存按布局键存放 SVG 仅在布局变化时重建。新增 brief SWR、子 Memo 版本隔离与相同 SVG 复用句柄回归测试。
- **文件活动/命令执行偶发加载失败修复**：`toolScan` 一次加载要串行跨过 20+ 个分块 RPC（真实长会话 commands 19 块、files 5 块），此前任一 RPC 瞬时失败（或 host 分析快照因 revision/headers/price 更新返回 stale）都会立即置 `toolScanFailed`；若 host 因并发/乱序 ingest 的 revision 领先于 GUI，则会因 revision 不匹配反复失败。现改为：① `toolScan` 对瞬时失败、stale 和 revision 不匹配最多重试 3 次并带 100ms/200ms 退避，退避期间保持 pending 不并行重发；② 若 host 返回的 revision 比 GUI 新（乱序 ingest 或另一面板推进），采纳新 revision 并触发 `requestAnalysis` 同步分析，而不是报错；③ GUI `applyIngest` 对非 reset 响应只接受不回退的 revision，避免并发 tail/history ingest 响应乱序把本地 revision 写回旧值。新增瞬时失败自动重试、host revision 领先自愈、乱序 ingest 不回退回归测试。
- **文件/命令渐进显示与 host 侧排序统计**：文件活动/命令执行此前要等全部历史加载完才按需拉取 `toolScan`。契约 6 阶段改为：用户在历史加载中滚动到 Files/Commands 时登记 `toolScanRequested`，REST 历史回退链路的 `startHistoryLoad` 在下一个部分分析检查点与部分分析共用暂停窗口调用 `ensureToolScan`（`recent=200` 只扫描最新消息，失败/stale 在加载中不显示加载失败、不阻断后续历史）；`recent` 扫描与全量扫描共用 host 分析缓存并单独缓存最近窗口，部分结果带 `toolScanPartial` 标记。全量/部分视图的排序统计由 host 预计算：`groupFileOps` 返回每个文件的 `opsCount`（总操作数）、`lines`（新增+删除行）、`latestAt`（最新操作时间），连同既有的 reads/writes/searches/additions/deletions 与 `commandSummary` 一起供 GUI 排序/展示使用，GUI 不再按 ops 计算排序计数/行数/时间；`HOST_CONTRACT` 升至 6。契约 9 后 Files/Commands 的页面数据改由 `fileList`/`commandList` 分页 RPC 提供（`ensureToolScan`/`retryToolScan` 仅保留兼容/旧路径，GUI 不再主动请求全量 toolScan 刷新；历史加载中 `recent=200` 的旧部分扫描代码仍在但页面不读取 `ds.toolScan`）。新增加载中滚动队列部分扫描、部分扫描到达渲染与 host 排序字段回归测试。
- **Overview 统计改由 host 直接产出**：总览的上下文统计/耗时统计不再由 GUI 对 `tools`/`steps`/timing 字段做累加或加减：host `analyze` 新增 `toolCallCount`（工具调用总数，替代 `tools.reduce`）与 `sessionSpan`（首末 step 跨度，替代 GUI 计算），`TimingStats` 新增 host 计算的 `active`（wall - question - delegation）与 `other`（overhead + split 时 genLeftover），GUI 直接读取这些字段。详情历史加载中的部分分析会把共享 `ds.analysis` 暂时变成尾部快照，因此总览的上下文统计、Token 统计、耗时统计与当前上下文卡片在 `historyPartial` 期间统一显示 Loading 占位，等完整分析到达且 `historyPartial` 清除后再渲染，避免把部分尾页统计当全量展示。新增 host/shared/GUI 回归测试覆盖宿主统计字段与部分态占位；`HOST_CONTRACT` 升至 7。
- **Overview 只读 SQLite 快速路径与 Details 按需加载（契约 8）**：总览不再先通过 REST 拉取全部会话历史再等所有分析分块。新增 `src/host/sqlite.ts`：按 OpenCode 路径规则定位数据库（`OPENCODE_DB` 相对数据目录解析、`XDG_DATA_HOME`/`~/.local/share/opencode`、`OPENCODE_DISABLE_CHANNEL_DB=1/true`、channel 文件名 `opencode-<channel>.db` 及 `opencode.db` 回退；`:memory:` 视为不可用），运行时依次尝试 `bun:sqlite` 与 `node:sqlite` 并以只读方式打开；读取 `session_message` 与 `session_part`（按 `ordinal` 排序后合入 assistant `content`，兼容内联旧内容），遇到缺失/异常/畸形行或 `media:` blob 引用时返回 `undefined` 让 GUI 回退原有 REST 分页链路。host `createAnalysisStore` 新增 `hydrate`/`overview`：`hydrate` 将 SQLite 转录装入 host 会话并返回 `count`/`revision`/`tailIds`（用于尾部刷新停止点）；`overview` 复用现有 `ensureAnalysis` 精确统计后返回紧凑 `SessionAnalysisPayload`（`messageIds`/`steps`/`tokenSteps`/`stepTiming`/`events`/`compactions`/`tokenTurns`/`turnTiming` 为空，带 `stepCount`/`latestStep`，约 24KB JSON）并缓存完整分析供后续 Details 复用。GUI：Overview 页签首次进入只调用 `overview` RPC，不启动 REST 历史下载也不拉取完整 analyze 分块（当时实测约 37 块）；`SessionBase`/Overview 使用 host `stepCount` 与 `latestStep`，加载中由 `overviewPending` 显示占位；切到 Details/Fleet 时再按需 `hydrate`（或回退 REST）并请求完整分析，Fleet 子会话加载也优先 `hydrate`；运行中 tail 刷新仍先 `fetchTail` 拉最新 20 条 ingest 到 host，但分析改走轻量 `overview` RPC（不拉完整 analyze 分块），价格/headers/子会话/尾部 revision 变化会自动重新请求并保留旧数据，REST 回退后禁用快速路径避免循环。真实 `ses_d77b…` 会话（消息/步骤随会话增长；早期 4854 消息/4625 steps 实测首次 `overview` 约 1.6s、返回 24KB、缓存命中 ~0ms，后续 tail 刷新约 0.46s；当前只读探针 5149 消息/4911 steps）旧链路本机仅 REST 下载即 ~6.5s/80MB 再加完整 analyze 分块 RPC。新增 `tests/host/sqlite.spec.ts`（路径、驱动适配、真实 SQLite 读写、媒体引用/畸形数据回退）与 host/GUI 快速路径、hydrate 回退及契约 8 回归测试。
- **Details/列表分页 RPC 与虚拟列表（契约 9）**：新增共享 `src/shared/lists.ts` 承载文件/命令/Browser 列表的过滤、排序、分页与 focus 逻辑（`fileListSlice`/`commandListSlice`/`browserPageOf`/`pageBounds`/`pageOf`/`browserFocusIds`/`stripBrowserRow`），host 与 GUI 共用。host 新增 `fileList`/`fileOps`/`commandList` RPC（复用 host 分析缓存；`fileList` 行内 `ops=[]`，排序统计由 host 预计算；`fileOps` 按 `offset/limit` 返回 ops；`commandList` 返回 `summary`/`counts`/`total`/`effectiveProgram`/`rows`）；`browser` 在传 `offset`/`limit`/`focus`/`sort` 任一时返回 `page`（`entries` 只含请求窗口与离窗 focus 行，行经 `stripBrowserRow`；groups 仅 `count`/`tokens` 元数据且 `rows: []`；GUI 请求 100 行/页，host `browserPageOf` 默认上限 200；未传分页参数保持旧形状）；`fleetDetail` 传 `offset`/`limit` 时按 newest-first 返回 `rows`/`rowCount`/`offset`（host 默认上限 50，GUI 请求 20；未传时保留旧完整响应）。GUI 的 Files/Commands 页面不再读取 `ds.toolScan`，改为按可见范围请求 50 行页（历史加载中带 `recent=200` 部分扫描，历史完成后自动请求全量页；切换筛选/排序/step/query 重置滚动回顶）；文件展开时 `fileOps` 按 `fileOpsLimit` 每 50 递增重新请求前 N 条（“Show all” 每次 +50）；Browser 按 100 行页请求（旧 host 无 `page` 时 GUI 用 `browserPageOf` 本地切页）；Fleet Inspector 消息按 `MESSAGE_PAGE=20` 请求最新页（旧 host 无 `rowCount` 时回退完整 `rows` 反向虚拟化），派发随 `fleet` 全量返回并虚拟化。分页缓存：fileList/commandList 仅保留当前查询及相邻 ±1 页、fileOps 单展开当前 limit、browser 响应 8 key LRU、fleetDetail 16 key（同 session 单版本）+ fleetMessagePages 16 detail key（相邻 ±1 页）；`syncListReset` 在筛选/排序/step/详情 key 变化时重置列表滚动（回顶 `target=0`）。所有列表经 `ScrollList` 改为 `ui.virtualList` 渲染并内置可拖动/点击的垂直滚动条（`scrollToIndex` 定位、`onVisibleRows` 触发页加载、`onScroll` 40ms 节流更新滑块/比例、滚动状态存于 `ds.cache.listScrolls` 上限 64 key），Overview 子会话、Events、Compactions、Files、Commands、Browser、Fleet 消息与派发均为虚拟列表；`ui.virtualList.renderRow` 每次回调必须新建节点（Browser 区块节点 segment 存 builder；不得返回 render 阶段预构建节点或 `view.Memo` 节点，修复 `a node from an earlier render can't be reused`），其他列表均在回调内新建节点。`HOST_CONTRACT` 升至 9（需重启 OpenCode 服务/Desktop 加载新 host）；旧 host：`fetchAnalysis`/`fetchToolScan` 兼容忽略 `part` 的整包响应，`browser`/`fleetDetail` 旧响应形状可本地切页/反向虚拟化，但 `fileList`/`fileOps`/`commandList` 为必需新 RPC，旧 host 下 Files/Commands 显示加载失败与 `host.stale` 横幅（不再渲染旧全量 `toolScan`）。真实会话 `ses_d77b…` 以只读探针实测（会话持续增长）：5149 消息/4911 steps，旧 analysis 4.82MB、toolScan 6.95MB（7554 commands/480 files）；分页后 `fileList` 84.3KB、`commandList` 单页 ~48KB、`fileOps` 单页 ~11KB、`browser` 平铺分页 ~30KB、`fleetDetail` 分页 ~18KB（`rowCount` 197），GUI 只保留可见页。新增 `tests/shared/lists.spec.ts`、`tests/host/sqlite.spec.ts`、`tests/gui/preview.spec.ts` 以及 host 分页/focus/step 截断/fleet 分页、GUI 分页/滚动条拖拽/延迟扫描/虚拟行重建回归测试。
- **已知残余差异**：普通趋势/耗时柱图无横向滚轮（`ui.surface` 带 `onScroll` 会吞垂直滚轮，改用自定义滚动条拖动/点击）；全览图只有 chart surface 区域响应滚轮/缩放，axis/刻度等其余区域仍滚页面，`ctrl/meta` 忽略，无 `precise` 像素步进，Timing overview 无 note；旗标带方向键/Home/End 与键盘打开富 tooltip 未实现（触发器可聚焦并用 Enter/Space 选中）；分类 hover/选中会触发 overview SVG 重编码（缓存 key 含 hover 状态，极端慢机可能有轻微闪烁）；Fleet 时间轴柱条用 surface SVG 绘制，未逐条提供原生 tooltip（gap/now/parallel 仍有）；Fleet 树 stage 与列表虚拟滚动位置在 remount/热重载后不保留（`ds.cache.listScrolls` 只服务分页窗口与滑块，`memory` 仅快照；`ScrollList` 只渲染可见行，行滚出窗口后节点回收、行内原生滚动不保留），时间轴重置策略与旧 DOM 逐像素滚动存在差异；`headersMany` 仅 host RPC 提供，GUI 不调用；`ui.field`/`ui.select`/滚动条/焦点环由宿主绘制（列表自定义滚动条为原生 overlay）；文件预览的 Markdown 内联本地图片与 HTML 内联兜底的相对资源加载存在 2.6.4 SDK 限制（见 3.8/9.13）；`browserDetails` 缓存按条数非字节控制大附件内存；实机需用 `opencode-desktop --plugin-dir <repo>/gui` 在 Rune 中验证交互与 wheel/pointer 语义。
