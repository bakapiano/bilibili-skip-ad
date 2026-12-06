# 本版验证记录

素材采集与微软女声生成：2026-10-03。最终数值见 [verification.json](verification.json)。

## 音轨与视频

- 声线：Microsoft `zh-CN-XiaoxiaoNeural`，在线列表核验 `Female / zh-CN`。
- 八段公开文稿均已生成，原始音频 SHA-256、文稿哈希及逐词时间戳保存在 `public/audio/originals/`。
- 再次运行 TTS 脚本时八段全部复用，语音请求为零。
- 全部字幕逐句匹配原稿和词时间戳；帧率变换与保调变速按统一倍率计算。
- 成片 58.603 秒、1,758 帧、1920×1080、30fps、H.264 / AAC 48kHz。
- FFmpeg 全片解码通过；响度 −17.43 LUFS，真峰值 −5.00 dBTP。
- 成片 7,313,381 字节，SHA-256 为 `92c7c93afe1e7dd7f2d4ddafa440385e21fe4637faf9e82d55be1dda459932b9`。

## 画面与实机

- 已检查 `intro`、`install`、`settings`、`demo`、`cost`、`asr`、`references`、`outro` 八张场景图，帧位置见 `frames.json`。
- 最新 SVG 与仓库图标逐字节一致；官网为 2026-10-03 的实际页面，扩展为 0.1.10。
- 页面采集使用新浏览器配置与空 Key；实际命中共享缓存，DeepSeek 请求为零。
- `source-demo-01.png` 至 `source-demo-06.png` 是源片第 0、75、105、165、185、220 帧。
  已核对广告前播放、自动跳过后的面板提示，以及点击广告后回到约 02:56 的播放器。
- `final-demo.png`、`final-outro.png` 分别从最终 MP4 的 25.5 秒和 58.3 秒抽取，确认成片中的实机镜头与完整片尾。
- 录屏包含原作者 / 平台标记，原视频静音，账号与个人 Key 保留在采集范围之外。

## 自动化范围

- `npm run verify`：ESLint、Prettier、扩展结构 / 资源 / 凭据检查和 349 项回归全部通过。
- `npm --prefix video run verify`：6 项视频回归全部通过。
- `npm --prefix video run qa`：最终 MP4、音轨和 35 项公开输入素材哈希检查通过。
- 当前音轨验收包括来源核验、完整词覆盖、时轴检查和媒体测量；声线听感由观看成片时确认。

全部检查记录和源素材纳入 Git；成片与 SHA-256 伴随文件位于根目录忽略的 `dist/biliskip-remotion/`。
