# 项目协作规范

## 项目边界

BiliSkip 是 Chrome Manifest V3 扩展与 Tampermonkey 油猴双端脚本，使用 DeepSeek 及 OpenAI / Anthropic 兼容网关分析 B 站字幕，
通过 IndexedDB / GM 存储保存标记并控制视频跳过。项目同时提供可选的自部署共享缓存后端。
源码统一采用严格 TypeScript 与 Preact TSX 维护在 `src/`，通过 `npm run build:extension` 编译输出到 `extension/`，
保持浏览器直接加载 `extension/` 的工作方式，发布包仅包含该目录。
油猴版通过 esbuild 从 `src/adapters/userscript/` 打包共享模块，产物位于 `dist/biliskip.user.js`。

## 目录约定

- `src/`：TypeScript 与 Preact TSX 一手源码目录（严禁使用 `any`、禁用 `@ts-ignore` / `@ts-nocheck` 与规避守卫的 `eslint-disable`）：
  - `src/core/`：字幕解析、模型网关、两阶段识别、语音转写（含 `src/core/asr/`）、缓存、校验与共享服务工厂。
  - `src/player/`：播放器核心、进度条色带、原生抽屉宿主、跳过提示、桌宠挂件与页面控制器（`src/player/controller/`）。
  - `src/ui/`：Preact TSX 设置页（`src/ui/settings/`）、视频操作面板（`src/ui/panel/`）及共用主题/图标组件（`src/ui/shared/`）。
  - `src/adapters/chrome/`：Chrome 扩展后台 Worker、Offscreen、内容脚本、设置页与弹窗适配入口。
  - `src/adapters/userscript/`：Tampermonkey 网络、GM 存储、菜单、ASR 资源门控与入口。
  - `src/types/`：跨模块领域类型与全局声明。
- `extension/`：Chrome 扩展可直接加载的静态页面、图标、样式及 `npm run build:extension` 生成的运行时产物（`extension/lib/`、`extension/asr/`、`extension/*.js`）。
  - 生成产物（`extension/lib/*.js`、`extension/asr/*.js`、除 `extension/pet-assets.js` 外的 `extension/*.js`、`extension/options.css`）已加入 `.gitignore`，禁止手工编辑或提交；全新克隆后先执行 `npm run build:extension`（`npm test` 通过 `pretest`、`npm run dev` / `npm run e2e*` 启动时也会自动构建）。
  - 继续纳入 Git 的静态资源：`manifest.json`、`LICENSE`、`icons/`、`*.html`、手写 CSS（`popup.css`、`player-panel.css`、`switches.css`、`pet-settings.css`、`pet.css`）、`pet-assets.js`（由 `scripts/build-pet-assets.js` 生成）与 `asr/vendor/`。
- `userscript/`：油猴说明与历史验证文档（如 `userscript/README.md`）；油猴源码位于 `src/adapters/userscript/`，产物位于 `dist/biliskip.user.js`。
- `tests/userscript/`：油猴适配、构建和端到端模拟回归。
- `server/`：Node 原生 HTTP + SQLite 共享缓存服务，独立于扩展运行和打包。
- `server/site/`：官网静态页面与公开截图；`scripts/build-site.js` 构建到 `.tmp/site-build/`，由部署脚本与扩展下载包一起发布。
- `tests/extension/`：可重复执行的扩展单元测试、回归测试与固定测试数据。
- `tests/`：工具链等正式回归测试。
- `scripts/`：需要提交的项目检查、构建和打包工具。
- `prompt/`：本机Prompt评测服务、数据整理、采集、指标、界面和`tests/`回归测试。有效字幕数据置`prompt/data/`，运行记录置`prompt/runs/`，二者Git忽略；与线上服务及扩展打包独立。
- `docs/`：跨模块使用说明、架构与协议文档，入口为 `docs/README.md`。
- `docs/testing/`：扩展回归、E2E 与历史排查记录，按验收版本和日期保留原始结论。
- `store/`：商店介绍、隐私说明草稿及宣传图的可重建文案；截图和交付素材保存在 `dist/`。
- `video/`：独立Remotion宣传视频项目；代码、文案、配音、字体、录屏素材及验证记录纳入Git。成片输出到`dist/biliskip-remotion/`，依赖与临时渲染缓存保持忽略。
- `.tmp/`：临时调试、一次性接口探测、浏览器人工验证脚本及其输出，已加入 Git 忽略。
- `data/`、`runs/`、`.models/`、`.runtime/`、`dist/`：本地数据、历史运行结果、模型、运行时和产物，保持 Git 忽略。

新增一次性测试脚本首先放入 `.tmp/`。具备长期回归价值后，将用例整理到 `tests/`，
使用固定数据和模拟服务，随对应功能一起提交。正式 npm 命令只引用仓库内可获取的文件。
根目录 Markdown 保留 `README.md` 和 `AGENTS.md`；新增文档放入 `docs/` 或所属模块目录。
移动文档时同步更新 Markdown 链接、正文路径引用和文档索引。

## TypeScript、JavaScript 和文件格式

- 开发运行时使用 Node.js 22.13+ 的 22.x 或 Node.js 24+，依赖通过 `npm ci --ignore-scripts` 安装。
- `src/` 下统一使用 TypeScript（`.ts`）与 Preact TSX（`.tsx`），由 `tsconfig.json`（`strict`、`verbatimModuleSyntax`、`erasableSyntaxOnly`、`jsxImportSource: "preact"`）进行类型检查，并通过 `npm run build:extension` / `npm run build:userscript` 由 esbuild 编译打包。
- 其余脚本与测试默认使用 ESM；Chrome 内容脚本编译产物保持普通脚本；确需 CommonJS 的文件使用 `.cjs`。
- ESLint 使用 `eslint.config.js` flat config，覆盖项目的 `.js`、`.cjs`、`.mjs`、`.ts`、`.tsx` 源文件，并对 `src/**/*.{ts,tsx}` 强制执行质量守卫（`--max-warnings 0`）：
  - 文件与函数规模：`max-lines: 450`、`max-lines-per-function: 120`（`.ts`）/ `150`（`.tsx`）。
  - 防压行：`max-statements-per-line: 1`、`max-statements: 40`（`.ts`）/ `50`（`.tsx`）、`curly: "all"`、`one-var: "never"`。
  - 圈复杂度与嵌套：`complexity: 15`、`max-depth: 4`、`max-nested-callbacks: 3`、`max-params: 5`。
  - 严格类型与防绕过：`@typescript-eslint/no-explicit-any: "error"`、`@typescript-eslint/consistent-type-imports: "error"`、`@typescript-eslint/ban-ts-comment`（禁止 `@ts-ignore` / `@ts-nocheck`），并禁止在 `src/` 中使用 `eslint-disable` 绕过上述规则。
- 浏览器页面、扩展 Worker、油猴与 Node 使用各自的全局变量配置。新增运行环境时更新精确文件匹配。
- Prettier 是排版规则的唯一来源；配置位于 `.prettierrc.json`。
- UTF-8、LF、文件末尾换行；JavaScript、JSON、HTML、CSS 使用两个空格缩进。
- PowerShell 使用四个空格缩进。
- JavaScript 使用双引号、分号、尾逗号；目标行宽为 100。
- 每条语句单独成行，每条变量声明只声明一个变量；控制流始终使用花括号。
- 函数体、控制流和多个赋值按逻辑展开，保持可读性；较长样式使用多行 CSS。
- 优先 `const`，需要重新赋值时使用 `let`；比较使用严格相等。
- 函数和变量使用 camelCase，类使用 PascalCase，模块常量使用 UPPER_SNAKE_CASE。
- 文件名沿用 kebab-case；正式回归测试使用 `*.test.js`。
- 注释说明原因、约束和边界；测试替身必须显式标明用途。
- **界面文案规范**：界面文案禁用中点 `·` 拼接（例如不要写 `2 段广告 · 净时长`、`本地缓存 · 0.8s`、`已跳过·品牌`），改用左右布局分区、空格或自然中文短语表达。

## 测试与验证规范

### 1. 静态检查与单元测试（改动必跑）

```powershell
npm run build:extension
npm run build:userscript
npm run typecheck
npm run lint
npm run lint:fix
npm run format
npm run format:check
npm run verify
npm run pack
```

- `build:extension` 将 `src/` 编译同步到 `extension/`，`typecheck` 执行全量 `tsc --noEmit`，`lint:fix` 修复可自动处理的代码问题，`format` 统一排版；提交前必须运行 `npm run verify`。
- **分支与 Pull Request 协作规范**：**所有代码与文档改动一律在独立功能分支开发，并通过 Pull Request（PR）合入 `main`**，禁止直接向 `main` 推送日常改动；PR 合并前需通过 `npm run verify`（及涉及 UI / 播放器 / 转写 / 双端适配时的真实浏览器 E2E 验收）。
- **PR 双端 E2E 逐项检查报告与新功能补齐约定**：
  - 完整双端（Chrome 扩展 + 油猴）E2E 功能目录维护在 `docs/testing/e2e-checklist.md`（与 `scripts/e2e/scenarios/index.mjs` 一一对应）。
  - 涉及扩展 UI、设置页、播放器跳过、快捷键、语音转写、页面注入或双端适配的 PR，**PR 正文必须按 `docs/testing/e2e-checklist.md` 逐项汇报 Chrome 扩展与油猴双端的 E2E 检查结果**（写明通过状态或跳过原因）。
  - **新增功能时必须先与用户确认是否需要在 `docs/testing/e2e-checklist.md` 与 `scripts/e2e/scenarios/` 中补齐对应的双端 E2E 场景**，不得静默跳过。
- 所有自动化单元测试位于 `tests/`（含 `tests/extension/`、`tests/userscript/`）、`prompt/tests/`、`video/tests/`，均使用固定数据和模拟请求，**禁止**在默认测试中触发真实付费模型调用。
- 新增源文件、脚本和测试时同步确认 ESLint 环境匹配与检查覆盖范围；修复现有问题时必须补充对应回归用例。

### 2. 真实浏览器双端 E2E（唯一正式入口）

涉及扩展 UI、播放器跳过行为、B 站页面注入或油猴适配的改动，统一使用 `scripts/e2e-browser.mjs` 在真实 B 站视频页验收，**不再在 `.tmp/` 另起零散一次性浏览器脚本**：

```powershell
npm run e2e:local           # 单会话双端本地设置/LLM/ASR 点击 E2E（0 外网 LLM 费用，headless）
npm run e2e:chrome          # 独立浏览器加载 extension/ 源码并自动断言
npm run e2e:userscript      # 重新构建 dist/biliskip.user.js，自动安装进真实 Tampermonkey 5.4+ 并断言
npm run e2e                 # 依次验收 Chrome 扩展 + 油猴双端（默认 --suite=all，可用 --suite=local|player 与 --only=id1,id2 筛选）
npm run e2e:preview         # 双端并排弹窗、跑完断言后保持打开（--keep-open）供人工查验效果
npm run e2e:login           # 首次需要 B 站登录态时打开隔离 Profile 扫码登录（持久化复用）
```

- **环境隔离**：双端测试使用独立持久化 Profile（`.runtime/e2e/profiles/{chrome-ext,userscript}`）与只读 Tampermonkey 副本（`.runtime/e2e/extensions/tampermonkey`），位于 `.runtime/`（Git 忽略），严禁复用或污染用户日常 Chrome Profile。
- **默认约束**：默认 `--mute-audio`（静音）、`--lang=zh-CN`、`--no-proxy-server`（直连 B 站避免跳转 `/zh-Hans/`）；默认走免 DeepSeek Key 的线上共享缓存基准视频（0 模型费用），断言 `apiCalls === 0`、金色进度条色带、原生面板开关、自动跳过及刷新后命中 `local-cache`；截图与 JSON 报告输出到 `.tmp/e2e/<timestamp>/`。
- **静默自检 vs 人工看效果**：Agent 自检可加 `--headless` 快速跑完；给用户看效果时统一用 `npm run e2e:preview`（或 `--keep-open`），按需支持 `--video=BV...`、`--fresh`、`--unmute`。
- **多文件改动 / `/swarm` 暂停热重载**：若 `npm run dev` 正在运行，开始多文件改动或 `/swarm` 前先执行 `npm run dev:pause` 挂起中间热重载（30 分钟自动过期防死锁）；待改动完成并通过 `npm run verify` 后执行 `npm run dev:reload` 触发单次合并构建与重载。

### 3. 真实付费 API 与历史验收记录

- 真实付费模型调用（DeepSeek / 兼容网关）独立显式触发，不混入默认 `npm run verify` 或默认 `npm run e2e`。
- 真实模型调用、浏览器 E2E 与模拟测试分别记录验证范围和结果；有留档价值的验收结论按版本与日期沉淀到 `docs/testing/`。

## 发布渠道与自动发版配置

- **版本号递增约定（`x.y.z`）**：扩展版本遵循 `x.y.z`（油猴自动派生为 `x.y.z.1`）：「加一个 `x` 版本」→ `(x+1).0.0`、「加一个 `y` 版本」→ `x.(y+1).0`、「加一个 `z` 版本」→ `x.y.(z+1)`；收到「加一个 x/y/z 版本发布」指令时直接按此规则推进全渠道发版，无需额外解释。
- **Chrome 应用商店（Chrome Web Store API v2）**：
  - 扩展商店条目：`BiliSkip · AI 广告跳过`（Item ID、Publisher ID、GCP 项目与 Service Account 配置见本地 `docs/ops.local.md`）。
  - 本机 Service Account JSON 位于 `.runtime/`（已加入 `.gitignore`，严禁提交到仓库；CI 通过 GitHub Secrets 注入）。
- **油猴（Greasy Fork）**：
  - 源码同步方式：`automatic`（同步分支 `userscript-dist`，构建命令 `npm run build:userscript` 生成 `dist/biliskip.user.js` 后仅推送该单文件到独立产物分支，保持 `main` 与 `dist/` 忽略策略不变；每次发版递增 `@version`）。
  - 详细脚本 ID 与发布地址见 `docs/ops.local.md`。

## 服务器、CDN 与本地运维配置

- 生产服务器地址、SSH / 跳板机连接方式、云账号 UID、实例 ID、CDN 流量包与域名配置、TLS 证书续签命令以及数据库备份/回滚手册均集中维护在本地未追踪文档 `docs/ops.local.md`（已被 `.gitignore` 忽略，含 `*.local.md` 规则）。
- 本机云运维与发布凭据统一放置在 `.runtime/` 下，严格受 `.gitignore`（`.runtime/`、`*AccessKey*.csv`、`*SecretKey*.csv`、`*-service-account.json`）保护，**严禁**将密钥原文写入任何 Markdown、源码、日志或提交记录。

## 安全与行为约束

- API Key、Cookie、会话令牌通过用户设置或环境变量提供，凭据保留在本机。
- 调试记录使用脱敏信息；临时脚本遵循与正式代码相同的凭据隔离要求。
- 字幕、视频标题、模型结果和共享缓存均按外部数据处理，进入现有校验流程。
- 维护视频身份、字幕哈希、编号、区间边界、消息来源和授权校验。
- 原生 `fetch` 作为客户端成员保存时，保留 `fetcher.bind(globalThis)`。
- 模型与提示词的语义变化同步评估版本号、缓存身份和回归用例。
- 真实付费 API 测试独立执行；常规回归使用模拟请求。
- 两个平台共用字幕、提示词、缓存协议、播放器控制器和面板视图；平台凭据、权限与生命周期分别适配。
- 油猴采用默认运行环境，Key 保存在 GM 专属存储，保持请求域名白名单、重定向拒绝和跨标签页任务锁。
- 保留用户已有的本地数据和工作区改动；清理临时文件时核对具体路径。
- 提交前检查暂存区和凭据扫描结果，按用户请求执行提交与推送。
- **GitHub Issue 公开回复与发版关闭规范**：
  - 仅在用户明确指示时代表作者对外回复 GitHub Issue；回复正文必须明确表明自身为 AI 助手，并写明由仓库作者（`@bakapiano`）确认授权后代为排查或回复，不得冒充人类作者。
  - 已修复或已上线且对应版本已完成全渠道发布（GitHub Release、Greasy Fork、Chrome 商店提交、官网部署）的 Issue，按规范附版本号与下载入口回复后（注明如仍有问题可随时评论重开），顺手以 `--reason completed` 关闭；未排期的长期需求保持 Open。
- 项目采用 MIT；保持根目录和 `extension/LICENSE` 内容一致，油猴产物附 `@license MIT` 与许可全文，发布包保留许可文件。
