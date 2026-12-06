# 素材来源与许可

## 自有素材

- 蓝色电视、金币与屏蔽标记：仓库 `store/icons/biliskip-tv-coin.svg`，复制到 `public/images/logo.svg`；回归检查逐字节一致。
- 官网：`https://biliskipad.bakapiano.com/`，2026-10-03 实际页面截图。
- 插件界面：当前工作区 `extension/` 的 0.1.10 版本，使用新配置采集。
- 文稿：`narration.json`，按用户确认的介绍结构更新界面与费用样例。
- 合成音频：微软中文女声 `zh-CN-XiaoxiaoNeural`，`edge-tts==7.2.8` 在线生成。
  原始 MP3 及服务返回的逐词时间戳已保存；该工具的许可与微软合成服务条件分别适用。
  工具上游：`https://github.com/rany2/edge-tts`。

## 第三方素材

- 实机演示视频：`https://www.bilibili.com/video/BV1Lmd2BAEad/`，
  《【MC整合包评测】7.5分,〈逆转未来〉评测：七转巅峰》。
  保留原画面作者和平台标记，截取约 7.645 秒用于展示插件的播放器行为，原视频音轨静音。
  原视频、游戏画面和平台商标权利归各自权利人。对外发布时由发布者确认演示引用的使用范围。
- 字体：Noto Sans SC，可变 TTF 原文件，来自本机已安装字体，完整保留。
  字体许可证为 SIL OFL 1.1，全文见 `public/fonts/OFL.txt`。
  对照来源：`https://github.com/google/fonts/tree/main/ofl/notosanssc`。
- Remotion：固定 4.0.532；工具使用依其 Remotion License，独立于本项目 MIT。
  已安装依赖中的原文为 `video/node_modules/remotion/LICENSE.md`。
  上游：`https://github.com/remotion-dev/remotion`。

## 致谢项目

片尾按照项目既有调研记录列出以下参考，具体名单同步保存在 `facts.json`：

- 小电视空降助手：`https://github.com/hanydd/BilibiliSponsorBlock`
- bilijump-ai：`https://github.com/qingmeng1/bilijump-ai`
- biliadskip：`https://github.com/chemhunter/biliadskip`
- bilibili-ai-subtitle：`https://github.com/ccBilly-aipm/bilibili-ai-subtitle`

文字致谢与各仓库的代码许可证分别处理。
