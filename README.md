<div align="center">

<a href="https://biliskipad.bakapiano.com/">
  <img src="store/icons/biliskip-tv-coin.svg" width="104" height="104" alt="BiliSkip 蓝色电视与广告屏蔽图标" />
</a>

# BiliSkip

**继承 20 万+ B 站历史社区广告库，结合 AI 字幕识别与阿里云 CDN 加速，在原生进度条标记并自动跳过植入广告。**

[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/oebfplajlnbkabikbcadhhjhjdijahjk?label=Chrome%20Web%20Store&logo=googlechrome&logoColor=white&color=4285f4&style=flat-square)](https://chromewebstore.google.com/detail/oebfplajlnbkabikbcadhhjhjdijahjk)
[![Greasy Fork](https://img.shields.io/greasyfork/v/597956?label=Greasy%20Fork&logo=tampermonkey&logoColor=white&color=1f2937&style=flat-square)](https://greasyfork.org/zh-CN/scripts/597956-biliskip-ai-%E5%B9%BF%E5%91%8A%E8%B7%B3%E8%BF%87)
[![油猴累计安装量](https://img.shields.io/greasyfork/dt/597956?label=%E6%B2%B9%E7%8C%B4%E5%AE%89%E8%A3%85&color=0ea5e9&style=flat-square)](https://greasyfork.org/zh-CN/scripts/597956-biliskip-ai-%E5%B9%BF%E5%91%8A%E8%B7%B3%E8%BF%87)
[![MIT License](https://img.shields.io/badge/License-MIT-6366f1?style=flat-square)](LICENSE)

[![缓存视频](https://img.shields.io/endpoint?url=https%3A%2F%2Fbiliskipad.bakapiano.com%2Fv1%2Fbadges%2Fvideos&style=flat-square&cacheSeconds=300)](https://biliskipad.bakapiano.com/)
[![广告片段](https://img.shields.io/endpoint?url=https%3A%2F%2Fbiliskipad.bakapiano.com%2Fv1%2Fbadges%2Fsegments&style=flat-square&cacheSeconds=300)](https://biliskipad.bakapiano.com/)
[![节省时间](https://img.shields.io/endpoint?url=https%3A%2F%2Fbiliskipad.bakapiano.com%2Fv1%2Fbadges%2Fsaved-time&style=flat-square&cacheSeconds=300)](https://biliskipad.bakapiano.com/)

[官网](https://biliskipad.bakapiano.com/) | [核心亮点](#核心亮点) | [安装与使用](#安装与使用) | [使用说明](docs/extension.md) | [更新日志](docs/releases/1.4.1.md) | [反馈问题](https://github.com/bakapiano/bilibili-skip-ad/issues)

</div>

---

| 油猴脚本（推荐快速上手）                                                                                         | Chrome 扩展                                                                                  | ZIP / 源码加载                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [Greasy Fork 安装](https://greasyfork.org/zh-CN/scripts/597956-biliskip-ai-%E5%B9%BF%E5%91%8A%E8%B7%B3%E8%BF%87) | [Chrome 应用商店](https://chromewebstore.google.com/detail/oebfplajlnbkabikbcadhhjhjdijahjk) | [下载 ZIP](https://biliskipad.bakapiano.com/downloads/biliskip.zip) / [校验值](https://biliskipad.bakapiano.com/downloads/biliskip.zip.sha256) |
| Tampermonkey 5.4+，支持 Chrome / Edge 等浏览器                                                                   | 工具栏弹窗、独立设置页与原生进度条标记                                                       | 解压后加载，或直接加载仓库 `extension/` 目录                                                                                                   |

> 当前源码版本：扩展 **1.4.1**，油猴 **1.4.1.1**。官网、Chrome 应用商店与 Greasy Fork 按各自发布流程同步更新。

<details>
<summary>统计口径说明</summary>

- 油猴安装量来自 Greasy Fork 的公开累计安装次数，用于展示该分发渠道的使用规模；Chrome / Edge 的用户统计以对应商店为准。
- 缓存视频与广告片段徽章统计 BiliSkip 自有共享缓存库中的有效记录（含官方模型与自定义网关贡献，不含社区历史归档库；同一视频分 P 去重取最新有效结果，零广告结果亦计入缓存视频数）。历史社区广告库通过 v2 接口独立提供命中加速。
- 节省时间按这些自有有效广告片段的总时长汇总，每个分 P 计一次，反映自有共享缓存覆盖的广告总时长。
- 徽章由 Shields.io 渲染，本站提供只读聚合接口，更新存在数分钟缓存。

</details>

## 核心亮点

- **20 万+ B 站历史广告库，免 Key 开箱即用**：BiliSkip v2 共享缓存已完整继承并清洗 [BilibiliSponsorBlock 归档库（`bsbsb-database-archive`）](https://github.com/bakapiano/bsbsb-database-archive) 的历史商业植入数据（覆盖约 **20.7 万个独立 B 站视频**、**23.2 万条清洗去重后的有效商业植入片段**）。无需配置 API Key，甚至在视频没有字幕时也能直接命中并跳过已知广告。
- **多协议 AI 识别，内置 10 个常用服务商预设**：未命中共享缓存的新视频，支持直连 **DeepSeek**，或接入 **OpenAI（Chat / Responses 自动适配与流式解析）** 与 **Anthropic Messages** 协议网关；内置 OpenAI、Claude、智谱 GLM、Kimi、MiniMax、硅基流动、阿里百炼、火山方舟、OpenRouter、Ollama 快捷预设与「无需 API Key」开关，校验通过的新结果可自动脱敏共享给社区（绝不上传网关地址或 API Key）。
- **阿里云 CDN 前缀分桶加速**：v2 查询按 `sha256(bvid)` 前 4 位前缀分桶（`GET /v2/skip/:prefix4`），通过阿里云国内 CDN（`cdn.biliskipad.bakapiano.com`）低延迟分发，既不向服务端暴露具体观看的 BV 号，又在 CDN 异常时自动回退源站。
- **本地离线与自定义 API 语音转写（ASR）**：视频完全无字幕轨道时，可选浏览器本机 CPU 离线转写（SenseVoiceSmall INT8，约 239 MB，CDN 优先下载并统一校验 SHA-256），也可切换 **API 语音转写**（支持 OpenAI Audio 与 Chat Audio、静音谷底自动切片、8 个内置服务商预设、局域网与免 Key 模式），并在设置页一键「测试识别」与「测试转写」。
- **双端统一界面与全站 UGC 播放支持**：扩展与油猴共享统一设置页与播放器面板（支持跟随系统 / 浅色 / 深色主题），覆盖普通视频、稍后再看、收藏夹与合集播单、AV 号页及活动专题页，在 B 站原生进度条绘制金色广告色带，支持自动跳过、边界试听、分析中止、手动跳过、撤销保留、短视频豁免与共享误标匿名纠错投票。

## 实际效果

![BiliSkip 在 B站原生进度条标记广告区间](server/site/assets/ad-markers.png)

查看 [官网实机展示](https://biliskipad.bakapiano.com/#screenshot-title)，或直接打开 [示例视频](https://www.bilibili.com/video/BV1Lmd2BAEad/) 体验免 Key 共享缓存与自动跳过。

## 宠物：吃白饭，也干活

0.2 新增可选播放器宠物，陪你一起识别并跳过恰饭片段。在设置页的「宠物」分区开启即可使用，Chrome 扩展与油猴版共用同一套交互体验。

<p align="center">
  <img src="server/site/assets/pet-bubble.jpg" width="320" alt="BiliSkip 0.2 宠物实机截图：自动跳过49.6秒恰饭片段后，蓝边气泡显示跳过提醒" />
</p>

- **状态提醒**：识别中、完成分析与自动跳过时展示分组台词，新识别完成后可查看本次参考费用；缓存命中时安静陪伴。
- **戳一戳互动**：点击宠物会回弹、播放音效并显示待机台词；点击气泡内的图标可快速打开操作面板。
- **自由摆放**：支持拖拽、左右镜像与贴底停靠，气泡按可用空间自动展开。
- **自定义搭子**：支持本机上传并裁剪角色图片、自定义台词与点击音频；默认小黄鸭音效，初始音量为 10%。

<details>
<summary>查看完整播放器与宠物设置截图</summary>

![BiliSkip 0.2 实机播放器与宠物跳过提醒](server/site/assets/pet-player.jpg)

![宠物设置：显示、镜像、10%音量、音频上传、图片裁剪与气泡台词](server/site/assets/pet-settings.jpg)

</details>

适用于 **0.2 及以上版本**，详细配置见 [宠物使用说明](docs/pet-preview.md)。
灵感参考 [DSH 的余额挂件](https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget)，感谢原作者；默认角色与音效的素材声明见 [来源说明](assets/pet/NOTICE.md)。

## 安装与使用

Chrome 扩展与油猴脚本共用线上共享缓存，本地数据各自独立，**请只启用其中一个版本控制播放器**。

### 油猴版

1. 安装 Tampermonkey 5.4+（支持 Chrome / Edge 等浏览器），按其提示开启脚本运行权限。
2. 打开 [BiliSkip 的 Greasy Fork 页面](https://greasyfork.org/zh-CN/scripts/597956-biliskip-ai-%E5%B9%BF%E5%91%8A%E8%B7%B3%E8%BF%87)，点击「安装此脚本」并在油猴确认页完成安装。
3. 刷新 B 站视频页，即可自动命中 20 万+ 共享缓存并在进度条显示金色广告区间。需要识别未缓存的新视频时，从油猴菜单打开「打开面板」进入设置，填写个人 DeepSeek Key 或兼容网关并确认字幕发送授权。

源码构建安装：运行 `npm run build:userscript`，将生成的 `dist/biliskip.user.js` 粘贴至油猴新建脚本并保存。详情见 [userscript/README.md](userscript/README.md)。

### Chrome 扩展

1. 打开 [BiliSkip 的 Chrome 应用商店页面](https://chromewebstore.google.com/detail/oebfplajlnbkabikbcadhhjhjdijahjk)，点击「添加至 Chrome」完成安装，并将图标固定在工具栏。
2. 打开任意 B 站视频，已有共享缓存会自动读取并绘制金色区间；点击工具栏图标或播放器原生面板可试听广告边界、按需开启自动跳过。
3. 需要识别新视频时，在扩展设置页配置个人 DeepSeek Key 或自定义 OpenAI 兼容网关，并确认字幕发送授权。关闭弹窗后，进行中的分析、上传与自动跳过仍会在后台继续运行。

#### ZIP / 源码安装

1. 下载顶部 ZIP 包并解压到固定目录，或克隆本仓库（需 Chrome 120+）。源码用户需先执行 `npm ci --ignore-scripts && npm run build:extension`，将 `src/` TypeScript 源码编译到 `extension/`（编译产物已加入 Git 忽略）。
2. 打开 `chrome://extensions`，启用右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」：ZIP 用户选择含 `manifest.json` 的解压目录，源码用户选择构建后的 `extension/`。

## 默认设置与工作流程

### 默认设置

| 设置         | 首次默认值      | 作用说明                                           |
| ------------ | --------------- | -------------------------------------------------- |
| 查询共享缓存 | 开启            | 本地未命中时优先通过 CDN 查询 v2 共享缓存与历史库  |
| 允许上传     | 开启            | 自动上传与手动上传的总开关                         |
| 自动上传     | 开启            | 新识别结果保存本地后自动共享给社区，可单独关闭     |
| 自动跳过     | 关闭            | 开启后在播放或拖动进入广告区间时自动跳至广告末尾   |
| 自动分析     | 关闭            | 开启后对前台尚无缓存的新视频自动发起 AI 识别       |
| 宠物显示     | 关闭            | 在「宠物」分区开启，展示状态提醒与点击互动         |
| 本地转写     | 关闭，2 路 CPU  | 无字幕时按需本机转写音频，支持 1 / 2 / 4 / 6 / 8路 |
| 转写字幕上传 | 开启            | 独立开关，用于上传新生成的本地转写字幕以评估准确度 |
| 短视频豁免   | 关闭，预设 3 分 | 开启后低于设定分钟数的短视频跳过识别与广告跳过     |

### 缓存与识别流程

1. **身份核对与豁免**：打开或切换视频（含分 P 与侧边推荐）时核对 BV、CID 与时长，先判断是否命中短视频豁免。
2. **本地与 v2 共享缓存查询**：先查本机 IndexedDB 缓存；未命中时通过 `GET /v2/skip/:prefix4` 经阿里云 CDN 查询前缀桶（失败自动回退源站），按优先级匹配有效记录：
   - **官方 AI 识别** > **BSBSB 锁定片段** > **自定义兼容网关识别** > **BSBSB 社区历史片段**。
   - 命中 BSBSB 历史片段时，无需字幕、无需 API Key 即可直接应用广告区间。
3. **字幕读取与本地转写**：需发起新识别时，按中文 → 英文 → 其他语言读取 B 站字幕；全部轨道不可用且已开启本地转写时，使用浏览器本机 SenseVoiceSmall INT8 语音模型转写音频（详见 [ASR 说明](docs/asr-trial.md) 与 [油猴降级验收](docs/testing/userscript-fallback-0.1.9.1.md)）。
4. **AI 分析与共享回传**：请求 `deepseek-flash` 或用户配置的兼容网关，返回广告起止句编号并绑定原始字幕时间轴。通过时长与重叠校验的有效结果（**含 0 段广告结果**）先落本地，再按设置幂等上传至 `POST /v2/segments`。

> 新分析按个人 API 账户用量计费，缓存命中零费用。提示词方案与 1000 条样本对照评测见 [0.1.9 更新说明](docs/releases/0.1.9.md) 与 [评测报告](prompt/experiments/expanded-1000-json-v2-2026-10-02.md)。

## 数据与隐私

- **凭据仅留本机**：DeepSeek Key 与自定义兼容网关地址、密钥仅保存在本机存储（扩展 `storage` 或油猴 GM 专属存储）；使用兼容网关上传共享结果时，仅发送脱敏后的模型名称、片段区间与摘要，服务端严格拒绝含 URL 或密钥特征的字段。
- **前缀分桶保护观看隐私**：查询 v2 共享缓存时，客户端仅发送 `sha256(bvid)` 的前 4 位十六进制前缀，在本地筛选对应视频。
- **可控的字幕与音频处理**：仅在用户明确授权并触发新识别时，才将当前视频标题与字幕发送给所选模型接口；本地 ASR 音频全程在本机 CPU 处理，语音模型下载固定快照并校验 SHA-256，可选本站 CDN、HF-Mirror 或 Hugging Face。
- **匿名限流与纠错**：共享服务按来源 IP 控制提交频率（IPv6 按 `/64` 统计，计数保留最近 7 个 UTC 日期），误标反馈仅保存单向哈希用于去重。完整说明见 [隐私页](https://biliskipad.bakapiano.com/privacy.html)。

## 开发与自部署

运行环境要求 Node.js 22.13+（22.x）或 Node.js 24+。

```powershell
npm ci --ignore-scripts
npm run build:extension   # 将 src/ 编译到 extension/（生成的 JS 与 options.css 已被 Git 忽略）
npm run verify            # 构建 + 类型检查 + ESLint + Prettier + 扩展检查 + 全部回归测试
npm run build:userscript  # 构建单文件油猴产物到 dist/biliskip.user.js
npm run pack              # 校验并打包扩展 ZIP 与 SHA-256 到 dist/
npm run e2e:local         # 双端本机 Mock 网关设置与测试链路 E2E（0 外网费用）
npm run e2e               # 独立隔离 Profile 验收 Chrome 扩展与油猴双端
npm run prompt            # 启动本机 Prompt 评测界面 (http://127.0.0.1:43820/)
```

<details>
<summary>查看仓库目录结构</summary>

```text
src/                 TypeScript + Preact TSX 源码（core、player、ui、adapters/{chrome,userscript}、types）
extension/           Chrome 扩展静态页面、样式、图标与随包 ASR 资源；运行时 JS 由 build:extension 生成
  lib/               编译生成的字幕、模型、v2 缓存、校验及消息模块
  asr/               编译生成的本地转写引擎与 Worker，`vendor/` 存放随包 JS/WASM 资源
userscript/          油猴说明与验证文档（源码位于 src/adapters/userscript/）
server/              Node 原生 HTTP + SQLite 共享缓存后端（兼容 v1 与 v2）
  site/              静态官网、隐私说明与公开截图
scripts/             检查、构建、BSBSB 离线导入、CDN 与 E2E 验收工具
tests/               扩展、油猴、服务端 v1/v2、官网构建与工具链回归测试
prompt/              本机 Prompt 评测工具、指标对比与回归测试
docs/                使用说明、共享协议、发布记录与测试归档
store/               商店介绍、权限披露与宣传文案
AGENTS.md            项目协作、格式与测试规范
```

</details>

### 自部署共享服务

共享后端仅依赖 Node 原生 HTTP 与内置 SQLite（WAL 模式），同时提供 `/v2/skip/:prefix4`、`/v2/segments`、`/v2/feedback` 及兼容 `/v1/*` 接口：

```sh
npm run server
```

默认监听 `127.0.0.1:8787`，数据保存在 `data/shared-cache.sqlite`。可通过 `scripts/import-bsbsb.mjs` 离线导入清洗后的 BSBSB 归档数据或迁移旧版 v1 记录。服务配置、限流策略与部署流程详见 [后端说明](server/README.md) 与 [部署说明](server/DEPLOYMENT.md)；完整开发与协作约束见 [AGENTS.md](AGENTS.md)，Prompt 评测方法见 [prompt/README.md](prompt/README.md) 与 [首轮审计报告](docs/testing/prompt-lab-audit-2026-10-02.md)。

## 文档索引

- [完整文档与回归 / E2E 索引](docs/README.md)
- [Chrome 扩展安装、架构与开发说明](docs/extension.md)
- [油猴安装、构建与代码共享说明](userscript/README.md)
- [共享缓存 API 协议](docs/shared-cache-api.md)
- [后端运行与部署说明](server/DEPLOYMENT.md)
- [Chrome 应用商店打包与材料](docs/chrome-web-store.md)
- [一分钟介绍视频稿](store/intro-video-script.md)

## 许可证

本项目源码采用 [MIT License](LICENSE)。油猴发布文件随附 `@license MIT` 与完整许可文本，Chrome 扩展包随附 `LICENSE`。第三方项目、历史数据归档、截图与音频素材按各自许可证或权利授权使用。

## 致谢与参考

- [BilibiliSponsorBlock（小电视空降助手）](https://github.com/hanydd/BilibiliSponsorBlock) 与 [bsbsb-database-archive](https://github.com/bakapiano/bsbsb-database-archive)：社区广告标记生态与历史商业植入归档数据。
- [bilijump-ai](https://github.com/qingmeng1/bilijump-ai)、[biliadskip](https://github.com/chemhunter/biliadskip)：AI 广告识别与跳过思路参考。
- [bilibili-ai-subtitle](https://github.com/ccBilly-aipm/bilibili-ai-subtitle)：B 站字幕获取与处理思路参考。

欢迎提交 Issue、复现样本与 Pull Request；贡献代码前请阅读 [项目协作规范](AGENTS.md)。

## Star History

<a href="https://star-history.com/#bakapiano/bilibili-skip-ad&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=bakapiano/bilibili-skip-ad&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=bakapiano/bilibili-skip-ad&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=bakapiano/bilibili-skip-ad&type=Date" />
  </picture>
</a>
