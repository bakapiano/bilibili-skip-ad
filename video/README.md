# BiliSkip 宣传视频

## 1.0 正式版宣传片（Niconico 脱敏演示版）

本轮新增独立 1.0.0 宣传片与封面工程（`video/v1.0/`、`video/public/v1.0/`），采用与上一期一致的微软晓晓女声
`zh-CN-XiaoxiaoNeural`（`+10%`）及 `0.1.10` 节奏参数，结合隔离 Playwright 采集的 1.0 实机播放器与新版设置页录屏，通过 Remotion
完成 5 镜动画、逐词字幕与 16:9 / 4:3 封面渲染。全片及封面采用 N站 / NicoSkip 脱敏包装，成片输出至
`dist/biliskip-v1.0/nicoskip-v1.0.mp4`，工程与复现命令见[本期 README](v1.0/README.md)。

```powershell
npm --prefix video run v1:cover
npm --prefix video run v1:render
npm --prefix video run v1:qa
```

## 0.2 宠物宣传短片

本轮使用用户确认的「吃白饭但是干活的大肥鱼来了」文稿，Playwright采集实机演示，
Remotion完成动画、字幕、配音与成片。当前修订视频约18.8秒，配音自然衔接；封面输出1920×1080和1440×1080的PNG/JPEG。
宠物缩小后与同尺寸Logo并排，气泡保留指定台词。工程与复现说明见[本期README](pet-0.2/README.md)。
修订视频输出于 `dist/biliskip-pet-0.2-r2/`，已确认封面保留在 `dist/biliskip-pet-0.2/`；本期素材与上一期分别保存。

## 上一期：0.1.10 功能介绍

独立 Remotion 工程，使用新版蓝色电视 / 金币图标、官网、扩展设置和真实播放器录屏。
当前口播为微软晓晓女声 `zh-CN-XiaoxiaoNeural`，成片 58.6 秒、1920×1080、30fps。
成片路径：`dist/biliskip-remotion/biliskip-intro-0.1.10.mp4`（从仓库根目录计）。

## 视频封面

标题为「AI 自动跳过 B站恰饭片段」，采用蓝白主题与最新的蓝色电视 / 金币 Logo。
封面使用同一套本地字体和 SVG，排版源码为 `src/cover.js`，独立于正片时间轴。

```powershell
npm --prefix video run cover
```

封面保留主标题和 Logo，二者收拢在画布中央的 4:3 安全区域中。
`cover/` 保存纳入 Git 的 1920×1080（16:9）与 1440×1080（4:3）原图（24 位 RGB PNG / JPG）和 SHA-256 清单；
相同图片复制到 `dist/biliskip-remotion/` 便于上传。
`review/cover-preview.png` 和 `review/cover-thumbnail.png` 用于大图与缩略图版式检查；
`review/cover-4x3-preview.png` 和 `review/cover-4x3-thumbnail.png` 检查中央裁切后的完整性。

## 文件与追踪

- `src/`：React / Remotion 场景，使用原生 ESM JavaScript。
- `narration.json`：公开口播稿与逐句字幕；`voice.json`：微软声线与语速。
- `public/audio/originals/`：八段原始 MP3、文稿 / 音频哈希与微软逐词时间戳。
- `public/audio/`：变速、响度统一后的分段 WAV 与完整口播。
- `timeline.json`、`narration.srt`：从真实音频时长和逐词时间戳生成的分镜与字幕。
- `public/images/`、`public/clips/`：当前页面截图、7.645 秒连续实机录屏、最新 SVG。
- `public/fonts/`：原始 Noto Sans SC 可变字体及 OFL 许可。
- `public/capture.json`、`facts.json`：采集记录、样例费用与参考项目。
- `review/`：八个场景检查图、录屏抽帧、成片验证记录。
- `assets-manifest.json`：所有公开输入素材的大小与 SHA-256。
- `scripts/`、`tests/`：可重复执行的生成、捕获、渲染和回归。

这些源文件、文案、音频、字体、原始录屏与检查记录全部纳入 Git。
成片在根目录 `dist/`，依赖在 `video/node_modules/`，中间缓存和浏览器配置在根目录 `.tmp/`；
三个位置沿用仓库忽略规则。此工程独立于扩展、油猴和后端的发布包。

## 预览与渲染

环境：Node.js 22.13+ 的 22.x 或 Node.js 24+、FFmpeg / FFprobe、Chromium。
从仓库根目录执行：

```powershell
npm --prefix video ci --ignore-scripts
# 已有 Chromium 时可配置 BILISKIP_CHROME；也可安装 Playwright 使用的版本。
node video/node_modules/playwright/cli.js install chromium
npm run video:studio
```

Studio 端口 `43830`，Composition 为 `BiliSkipIntro`。渲染使用仓库中的本地素材：

```powershell
npm --prefix video run verify
node video/scripts/render.mjs --stills-only
npm run video:render
npm --prefix video run qa
```

`render` 生成关键帧后导出 H.264 / AAC 成片。
`qa` 对整片解码，校验时长、1080p、30fps、声轨、响度、真峰值和素材哈希。
测试与渲染使用已保存的配音，TTS 生成是独立的联网制作步骤。

## 修改配音

Python 3.11+。安装固定版本 `edge-tts`，使用微软 Edge 在线 TTS 服务。
生成时仅发送 `narration.json` 的公开稿件，扩展 Key、账号、Cookie 保留在各自存储中。
服务声线会实际核验为中文女声；已生成段落按文稿、声线、语速和文件哈希复用。

```powershell
python -m venv .tmp/remotion-tts-venv
.tmp/remotion-tts-venv/Scripts/python.exe -m pip install -r video/requirements-tts.txt
$env:PYTHON = (Resolve-Path .tmp/remotion-tts-venv/Scripts/python.exe).Path
npm --prefix video run tts
npm --prefix video run audio
```

修改稿件或声线前，将对应的旧 MP3 / JSON 明确备份到 `.tmp/`，再生成这一段：

```powershell
.tmp/remotion-tts-venv/Scripts/python.exe -X utf8 video/scripts/generate-narration.py --segment intro
```

制作脚本串行请求；失败时立即停止并保留已完成段落。
`prepare-audio.mjs` 保留词首 / 词尾余量和句中停顿，按一分钟限制轻微保调变速，统一约 −17 LUFS。
字幕逐句与 Microsoft WordBoundary 对齐，自动检查是否完整覆盖公开文稿。
本次微软合成语速 `+10%`，后处理倍率约 `1.1095×`，每个词的时间戳同步缩放。

## 实机素材

```powershell
npm --prefix video run capture
```

使用新的未登录 Chromium 配置加载真实 `extension/`，访问官网和公开 B站视频，
启用自动跳过、复用真实线上缓存，在播放器里打开侧栏并连续录制两种跳转。
此次采集视频 `BV1Lmd2BAEad`，8 分 46 秒：

- 播放到广告：`125.97 → 175.75` 秒。
- 手动点击广告内部：`140 → 175.75` 秒。
- 配置中 API Key 为空、DeepSeek 请求 0 次。
- 原视频音轨静音；原有作者标记、平台播放器界面保留。

`capture.json` 记录事件墙钟时间；录屏经浏览器编码，抽帧是最终可见跳转的核对依据。
拍摄于 2026-10-03，官网版本标签为 0.1.9，加载的扩展为 0.1.10；两者如实保留。
费用卡采用 2026-10-02 的真实模型请求与 2026-09-29 价格快照；详见 `facts.json`。
它包含模型提供方的输入缓存命中，独立于演示时直接复用广告标记的共享缓存。

## 验证范围与素材许可

关键帧已逐场景检查，实机原片的起点、自动跳转、点击后终点已抽帧检查。
音频生成来源与每词覆盖由 Microsoft 返回值、哈希、时间轴回归及全片解码校验；
真人试听作为观看成片时的最终主观确认。

`scripts/check-narration.py` 是独立的可选本地语音转写辅助检查：需另行安装
`faster-whisper`，并提前在本机缓存 `mobiuslabsgmbh/faster-whisper-large-v3-turbo`。
它只读取生成音轨；当前版本的必需验收使用微软逐词时间戳与媒体检查。

源代码沿用仓库 MIT。字体、Remotion、TTS 服务、原视频画面分别按其来源条件使用，
见 [素材来源与许可](SOURCES.md)。[历史曼波版介绍稿](../store/intro-video-script.md)保留原制作记录。
