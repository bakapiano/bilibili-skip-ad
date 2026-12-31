# 双端 E2E 功能验收清单

本清单是 BiliSkip **Chrome 扩展 + 油猴脚本（Tampermonkey）双端真实浏览器 E2E** 的长期权威目录，与 [scripts/e2e/scenarios/index.mjs](../../scripts/e2e/scenarios/index.mjs) 保持一一对应。

## 协作约束

1. **新功能须确认 E2E 补齐**：每当新增用户可见功能或修复核心播放器 / 转写 / 双端适配缺陷时，必须主动与用户确认是否需要在本清单与 `scripts/e2e/scenarios/` 中新增或扩充对应场景。
2. **PR 必须逐项汇报结果**：涉及扩展 UI、设置页、播放器跳过、快捷键、语音转写、页面注入或双端适配的 PR，PR 正文必须按本清单**逐项列出 Chrome 扩展与油猴双端的 E2E 检查结果**（通过及耗时，或明确注明跳过原因）。
3. **发版前全量双端验收**：发版前使用 `npm run e2e`（或在独立无头模式下执行 `node scripts/e2e-browser.mjs --target=both --headless`）跑通全部 13 项双端场景。

---

## 一、本地设置与链路套件（`--suite=local`，4 项，零外网依赖 / 零费用）

| #   | 场景 ID            | 覆盖端        | 核心验证点                                                                                                                                                                                                                                                                        |
| --- | ------------------ | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `settings-presets` | Chrome + 油猴 | AI 提供商预设切换（DeepSeek / OpenAI / Ollama / 自定义）、本地 SVG 图标、明文 HTTP 警告、手动模型输入、6 栏设置分区（共享缓存与语音转写拆分、桌宠挂件末位）、共享缓存内空降助手社区卡片默认开启与匿名 ID 自动生成、自定义快捷键录制 / 重载持久化 / 恢复默认、本地诊断日志导出按钮 |
| 2   | `llm-gateway`      | Chrome + 油猴 | 兼容模型网关拉取模型目录、OpenAI Chat / Responses 自动回退、Anthropic 协议探测、非法 JSON 报错兜底                                                                                                                                                                                |
| 3   | `asr-api`          | Chrome + 油猴 | 语音转写独立 Tab、API 模型置顶排序、OpenAI Audio（`verbose_json -> json` 降级）与 Chat Audio 双协议探测与缓存命中                                                                                                                                                                 |
| 4   | `spa-autoplay`     | Chrome + 油猴 | 合集连播与分 P 切换、慢速本地 AI 识别中切集自动中止旧任务、无需刷新渲染原生金色进度条与自动跳过                                                                                                                                                                                   |

---

## 二、真实 B 站播放器套件（`--suite=player`，9 项，真实 B 站视频页）

| #   | 场景 ID              | 覆盖端        | 核心验证点                                                                                                                                                                                                                                               |
| --- | -------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5   | `player-skip`        | Chrome + 油猴 | 线上共享缓存基准视频（0 模型费用）、金色进度条色带、原生右侧抽屉开关、自动跳过、刷新后命中 `local-cache`                                                                                                                                                 |
| 6   | `playback-urls`      | Chrome + 油猴 | 播单页（`/list/*`）、稍后再看页（`/watchlater`）与 AV 号页（`/video/av*`）双端注入与标记                                                                                                                                                                 |
| 7   | `manual-mark`        | Chrome + 油猴 | 播放器按钮与 `;` 快捷键手动打点标记起止、边界微调、编辑模式暂停自动跳过、本地保存与刷新持久化                                                                                                                                                            |
| 8   | `player-shortcuts`   | Chrome + 油猴 | `BV1pikzzgEGm` 无缝两段广告连跳合并、跳过后仅「不是广告」单按钮与 `⌫` 角标、提示条关闭后 `Backspace` 仍可标非广告并跳回且不复跳、`Shift+S` 切换自动跳过、右侧视频抽屉保持打开与关闭状态下 `Enter` / `Shift+S` 均正常生效且 `Escape` 关闭抽屉、输入框屏蔽 |
| 9   | `long-video-asr`     | Chrome + 油猴 | 718s 无字幕长视频 + CDP 严格拦截无 `Range` 返 `567` / 超 16 MiB 返 `403`（守住 Issue #15）+ 在线 API 转写与本地缓存复用                                                                                                                                  |
| 10  | `local-asr`          | Chrome + 油猴 | 无字幕视频本地离线 SenseVoice WASM 转写全链路（Chrome Offscreen `./asr/vendor/` 与油猴 SRI `@resource` Worker），真实生成字幕、标记广告并复用本地缓存（守住 PR #17）                                                                                     |
| 11  | `collection-stress`  | Chrome + 油猴 | 真实合集快速连播切集防 `BUSY` 与双标签并发 FIFO 任务队列压测                                                                                                                                                                                             |
| 12  | `bsb-community`      | Chrome + 油猴 | `BV1CRUezVEHd` 空降助手实时社区直连命中（含 302 镜像跳转、零手动授权、零模型调用）、抽屉 `空降助手社区` 徽标与刷新复用 `local-cache`，以及 `BV1pikzzgEGm` 人工核对提交清单 UI（只读断言，不发送真实 POST）                                               |
| 13  | `no-subtitle-shared` | Chrome + 油猴 | `BV11t2TzFEK6` 无字幕视频关闭 BSB 与 ASR 后，通过精确 `cid + 时长` 回退命中他人转写上传的共享缓存（0 转写、0 模型调用），抽屉显示 `线上缓存` 并刷新命中 `local-cache`                                                                                    |

---

## PR 逐项报告模板

```markdown
### 双端 E2E 逐项验收报告

| #   | 场景 ID              | Chrome 扩展 | 油猴脚本 | 说明 |
| --- | -------------------- | ----------- | -------- | ---- |
| 1   | `settings-presets`   | PASS        | PASS     |      |
| 2   | `llm-gateway`        | PASS        | PASS     |      |
| 3   | `asr-api`            | PASS        | PASS     |      |
| 4   | `spa-autoplay`       | PASS        | PASS     |      |
| 5   | `player-skip`        | PASS        | PASS     |      |
| 6   | `playback-urls`      | PASS        | PASS     |      |
| 7   | `manual-mark`        | PASS        | PASS     |      |
| 8   | `player-shortcuts`   | PASS        | PASS     |      |
| 9   | `long-video-asr`     | PASS        | PASS     |      |
| 10  | `local-asr`          | PASS        | PASS     |      |
| 11  | `collection-stress`  | PASS        | PASS     |      |
| 12  | `bsb-community`      | PASS        | PASS     |      |
| 13  | `no-subtitle-shared` | PASS        | PASS     |      |
```
