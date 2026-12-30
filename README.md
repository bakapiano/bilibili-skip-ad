<div align="center">

<a href="https://biliskipad.bakapiano.com/">
  <img src="store/icons/biliskip-tv-coin.svg" width="88" height="88" alt="BiliSkip 图标" />
</a>

# BiliSkip

**自动识别并跳过 B 站视频里的植入广告**

内置 20 万+ 历史社区广告库，免 Key 开箱即用；新视频支持 AI 字幕与语音转写识别并自动共享。

[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/oebfplajlnbkabikbcadhhjhjdijahjk?label=Chrome%20Web%20Store&logo=googlechrome&logoColor=white&color=4285f4&style=flat-square)](https://chromewebstore.google.com/detail/oebfplajlnbkabikbcadhhjhjdijahjk)
[![Greasy Fork](https://img.shields.io/greasyfork/v/597956?label=Greasy%20Fork&logo=tampermonkey&logoColor=white&color=1f2937&style=flat-square)](https://greasyfork.org/zh-CN/scripts/597956-biliskip-ai-%E5%B9%BF%E5%91%8A%E8%B7%B3%E8%BF%87)
[![油猴累计安装量](https://img.shields.io/greasyfork/dt/597956?label=%E6%B2%B9%E7%8C%B4%E5%AE%89%E8%A3%85&color=0ea5e9&style=flat-square)](https://greasyfork.org/zh-CN/scripts/597956-biliskip-ai-%E5%B9%BF%E5%91%8A%E8%B7%B3%E8%BF%87)
[![MIT License](https://img.shields.io/badge/License-MIT-6366f1?style=flat-square)](LICENSE)

[![缓存视频](https://img.shields.io/endpoint?url=https%3A%2F%2Fbiliskipad.bakapiano.com%2Fv1%2Fbadges%2Fvideos&style=flat-square&cacheSeconds=300)](https://biliskipad.bakapiano.com/)
[![广告片段](https://img.shields.io/endpoint?url=https%3A%2F%2Fbiliskipad.bakapiano.com%2Fv1%2Fbadges%2Fsegments&style=flat-square&cacheSeconds=300)](https://biliskipad.bakapiano.com/)
[![节省时间](https://img.shields.io/endpoint?url=https%3A%2F%2Fbiliskipad.bakapiano.com%2Fv1%2Fbadges%2Fsaved-time&style=flat-square&cacheSeconds=300)](https://biliskipad.bakapiano.com/)

[官网](https://biliskipad.bakapiano.com/) | [快速安装](#快速安装) | [核心功能](#核心功能) | [更新日志](docs/releases/1.5.0.md) | [反馈问题](https://github.com/bakapiano/bilibili-skip-ad/issues)

</div>

<p align="center">
  <img src="server/site/assets/ad-markers.png" alt="BiliSkip 在 B 站原生进度条标记广告区间" />
</p>

<p align="center">
  打开 <a href="https://www.bilibili.com/video/BV1Lmd2BAEad/">示例视频</a> 即可体验免 Key 共享缓存与自动跳过 ｜ 当前版本：扩展 <b>1.5.0</b> / 油猴 <b>1.5.0.1</b>
</p>

---

## 快速安装

> Chrome 扩展与油猴脚本功能一致、共享同一套线上广告库，**任选其一安装即可**。

| 方式                 | 入口                                                                                                                                             | 适合人群                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| **油猴脚本**（推荐） | [Greasy Fork 一键安装](https://greasyfork.org/zh-CN/scripts/597956-biliskip-ai-%E5%B9%BF%E5%91%8A%E8%B7%B3%E8%BF%87)                             | 已装 Tampermonkey 5.4+，更新最快 |
| **Chrome 扩展**      | [Chrome 应用商店](https://chromewebstore.google.com/detail/oebfplajlnbkabikbcadhhjhjdijahjk)                                                     | 不装油猴，直接用浏览器原生扩展   |
| **离线 ZIP**         | [下载 ZIP](https://biliskipad.bakapiano.com/downloads/biliskip.zip)（[SHA-256](https://biliskipad.bakapiano.com/downloads/biliskip.zip.sha256)） | 无法访问商店时手动加载           |

### 油猴版

安装 Tampermonkey 5.4+ 后，在 [Greasy Fork 页面](https://greasyfork.org/zh-CN/scripts/597956-biliskip-ai-%E5%B9%BF%E5%91%8A%E8%B7%B3%E8%BF%87) 点击安装并刷新 B 站即可使用；如需自行识别未缓存的新视频，在播放器右侧面板打开设置填写个人 API Key。

### Chrome 扩展

在 [Chrome 应用商店](https://chromewebstore.google.com/detail/oebfplajlnbkabikbcadhhjhjdijahjk) 添加扩展并刷新 B 站即可命中共享缓存；如需识别新视频，在扩展设置页配置个人模型接口即可。

<details>
<summary>离线 ZIP 或源码手动加载步骤</summary>

1. 下载上方 ZIP 并解压，或克隆本仓库后运行 `npm ci --ignore-scripts && npm run build:extension`（需 Node.js 22.13+ 或 24+）。
2. 打开 `chrome://extensions`，启用右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择解压目录或仓库中的 `extension/`。

</details>

## 核心功能

- **20 万+ 历史广告库 + 实时社区同步**：完整继承清洗后的 [BilibiliSponsorBlock 归档库](https://github.com/bakapiano/bsbsb-database-archive) 并叠加阿里云 CDN 加速，同时支持优先直连 [Re:BilibiliSponsorBlock](https://github.com/BilibiliSponsorBlock) 实时社区（默认开启、可随时关闭），人工核对后也可一键向社区贡献新广告段。
- **AI 识别新视频，一次识别全员共享**：未命中缓存的新视频，支持接入 **DeepSeek** 或任意 **OpenAI / Anthropic 兼容接口**（内置 10+ 常用服务商预设及本地 Ollama），新结果经校验后自动脱敏回传共享库。
- **无字幕也能语音转写**：遇到无字幕视频，可选用浏览器本机离线语音转写或外接 API 语音转写，同样自动找出恰饭段落。
- **原生进度条 + 顺手快捷键**：在 B 站进度条直接画出金色广告区间，覆盖普通视频、合集、收藏夹与稍后再看；支持自定义快捷键（默认 `Enter` 跳过当前广告、`Backspace` 标为非广告并跳回、`Shift + S` 开关自动跳过、`;` 手动打点）以及 0.1 秒边界微调。

## 隐私与费用

- **缓存命中零费用**：读取本地与共享缓存完全免费，仅在主动触发 AI 识别新视频时消耗个人模型额度。
- **凭据只留本机**：API Key 与自定义网关地址仅保存在本地浏览器存储，绝不上传；共享数据仅包含脱敏后的时间区间与摘要。
- **不暴露观看历史**：共享查询采用哈希前缀分桶拉取，服务端无法得知具体观看的 BV 号。详见 [隐私说明](https://biliskipad.bakapiano.com/privacy.html)。

<details>
<summary>顶部徽章统计口径说明</summary>

- 油猴安装量来自 Greasy Fork 的公开累计安装次数；Chrome / Edge 用户统计以对应商店为准。
- 缓存视频与广告片段统计 BiliSkip 自有共享缓存库中的有效记录（同一视频分 P 去重取最新有效结果，零广告也计入缓存视频数）；20 万+ 历史社区库通过 v2 接口独立提供命中。
- 节省时间按自有有效广告片段总时长汇总，每个分 P 计一次。

</details>

## 开发与文档

运行环境要求 Node.js 22.13+ 或 24+，常用命令：

```powershell
npm ci --ignore-scripts
npm run verify            # 构建扩展 + 类型检查 + Lint + 格式检查 + 全量单测
npm run build:userscript  # 生成油猴单文件 dist/biliskip.user.js
npm run e2e               # 隔离浏览器验收 Chrome 扩展与油猴双端
```

深入文档：[使用说明](docs/extension.md) | [油猴构建说明](userscript/README.md) | [共享缓存与自部署](server/README.md) | [协作规范](AGENTS.md) | [全部文档索引](docs/README.md)

## 致谢与许可

感谢 [BilibiliSponsorBlock](https://github.com/hanydd/BilibiliSponsorBlock)、[bsbsb-database-archive](https://github.com/bakapiano/bsbsb-database-archive)、[bilijump-ai](https://github.com/qingmeng1/bilijump-ai)、[biliadskip](https://github.com/chemhunter/biliadskip) 与 [bilibili-ai-subtitle](https://github.com/ccBilly-aipm/bilibili-ai-subtitle) 的开源贡献与灵感参考。

本项目采用 [MIT License](LICENSE) 开源，欢迎提交 Issue 与 Pull Request。

## Star History

<a href="https://star-history.com/#bakapiano/bilibili-skip-ad&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=bakapiano/bilibili-skip-ad&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=bakapiano/bilibili-skip-ad&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=bakapiano/bilibili-skip-ad&type=Date" />
  </picture>
</a>
