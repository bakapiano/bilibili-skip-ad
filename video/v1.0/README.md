# NicoSkip 1.0 正式版宣传视频

本轮为 1.0.0 正式版宣传片与封面工程，位于独立目录 `video/v1.0/` 与 `video/public/v1.0/`，不影响旧版 `0.1.10` 和 `pet-0.2`。

## 内容与脱敏约定

- 全片采用「N站 / Niconico / NicoSkip / 推广片段」统一叙事，口播、字幕、画面、封面零 B站文字、零粉色与中点拼接文案；视觉沿用项目原版蓝色 Logo（`public/images/logo.svg`）与清透蓝白 / 深蓝灰主色调，进度条推广区间保持琥珀金色对比。
- 5 镜结构：`hook`（长视频痛点）→ `demo`（实机播放器自动跳过与手动回拖）→ `cache`（20 万+ 历史库与 CDN 共享缓存免 Key 开箱即用）→ `models`（全新 1.0 设置页与多模型预设）→ `outro`（本地离线转写与双端开源获取）。
- 配音与上一期 `0.1.10` 保持一致，使用微软晓晓女声 `zh-CN-XiaoxiaoNeural`（语速 `+10%`，后处理倍率 `1.00×`，统一响度约 `-17 LUFS`），沿用 `0.1.10` 节奏参数（`9/6/18/0.12/0.22`），字幕按 Microsoft WordBoundary 逐词对齐。

## 目录与产出

- `narration.json` / `voice.json` / `pacing.json` / `timeline.json` / `narration.srt`：口播稿、声线配置与逐词字幕时间轴。
- `capture.json` 与 `../public/v1.0/{clips,images}/`：隔离 Playwright Chromium 采集的真实播放器录屏、新版设置页录屏与浅/深主题静帧（0 次付费模型调用）。
- `cover/`：1920×1080（16:9）与 1440×1080（4:3）封面原图（24 位 RGB PNG 与 JPG）及 `manifest.json`。
- `review/`：封面大图/4:3/缩略图预览、各镜关键帧检查图与 `verification.json`。
- `assets-manifest.json`：`public/v1.0/` 所有输入素材的大小与 SHA-256 清单。
- 成片输出到仓库根目录 `dist/biliskip-v1.0/nicoskip-v1.0.mp4`（同步复制封面、`nicoskip-v1.0.srt`、`nicoskip-v1.0-narration.wav`、`verification.json` 与 `SHA256SUMS.txt`）。

## 复现命令

```powershell
npm --prefix video run v1:tts
npm --prefix video run v1:audio
npm --prefix video run v1:capture
npm --prefix video run v1:cover
npm --prefix video run v1:render
npm --prefix video run v1:qa
npm --prefix video run verify
```
