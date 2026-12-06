# BiliSkip 0.2 · 宠物宣传短片

本期按用户确认的「吃白饭但是干活的大肥鱼来了」文稿制作，目标为一分钟以内。
旧版0.1.10视频及素材保留在原路径，本期素材独立置于 `video/public/pet-0.2/`。

## 成片与封面

- 当前成片：`dist/biliskip-pet-0.2-r2/biliskip-pet-0.2-r2.mp4`，约18.8秒、1920×1080、30fps、H.264/AAC。
- 旁白按修订稿自然衔接，句间约0.3–0.4秒；开场增加DeepSeek识别并自动跳过恰饭片段的说明。
- 封面：`biliskip-pet-cover-1920x1080.png/.jpg` 与 `biliskip-pet-cover-1440x1080.png/.jpg`。
  保留在 `dist/biliskip-pet-0.2/`。气泡台词为「帮你跳过恰饭片段的好模型」；宠物缩至480×480，Logo在气泡外以相同尺寸并排。
- 同目录附独立口播WAV、SRT、校验清单及验证摘要。

## 工程与复现

Remotion负责开场弹性入场、气泡动画、分镜转场、字幕、声轨混合及最终MP4渲染。
Playwright录制真实B站页面上的扩展行为，录屏作为 `OffthreadVideo` 轨道进入Remotion。

从仓库根目录执行：

```powershell
node video/scripts/capture-pet.mjs
.tmp/remotion-tts-venv/Scripts/python.exe -X utf8 video/scripts/generate-narration.py --project-dir video/pet-0.2 --output-dir video/public/pet-0.2/audio/originals
node video/scripts/prepare-audio.mjs video/pet-0.2 pet-0.2/audio
node video/scripts/render-pet.mjs --video-only --revision=r2
node video/scripts/qa-pet.mjs --revision=r2
npm --prefix video run verify
```

文稿、逐词时间戳、音频哈希和字幕时间轴在本期目录及 `video/public/pet-0.2/audio/` 中保留。
微软晓晓女声 `zh-CN-XiaoxiaoNeural`，合成语速+5%，后处理保持原速；只重新生成「识别并跳过」和「DSH的余额挂件」两段。
声音合成只发送公开文稿，模型Key与浏览器凭据保留在本机。

## 实机范围与素材

- 当前扩展0.2.0，新建未登录浏览器配置，真实共享标记，模型请求为0。
- 实机视频 `BV1Lmd2BAEad`（MC整合包评测）；实际自动跳过与点击事件见 `video/public/pet-0.2/capture.json`。
  录屏保留平台及作者画面，原视频音轨静音。片中标注「共享标记·实机演示」，右侧为同一录屏的局部放大。
- 点击声音复用运行时的两段小黄鸭素材，按录制的点击时间以10%音量混合。
- 灵感与致谢：`https://github.com/MeteorNOX/DeepSeek-Balance-Whale-Widget`。
- 角色图、小黄鸭声音沿用 `assets/pet/NOTICE.md` 的独立声明，公开分发前需确认授权。
- 字体Noto Sans SC及OFL全文、Remotion与微软语音工具的来源见 `video/SOURCES.md`。
  Logo使用项目现有SVG，第三方许可保留在源文件内。

本期输出为本地制作文件，发布渠道由用户选择。机器检查覆盖媒体解码、时长、响度、字幕内容和哈希；
压缩预览用于版式核对，用户观看成片时可作最终试听确认。
