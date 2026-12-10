# 共享缓存 CDN 加速与 GitHub 公开备份容灾方案

> 关联讨论：Issue #6
> 状态：方案草案（待评审确认后分阶段实施）
> 本文代码路径以仓库根目录为基准。更多文档见 [文档索引](README.md)。

## 1. 背景与目标

BiliSkip 的核心定位是开源的个人 B 站字幕分析工具，用户在配置自有模型 API Key 后即可在本地独立完成识别与跳过，不强依赖官方共享缓存服务。
在此基础上，共享缓存用于让免 Key 用户与社区成员共享已验证的广告区间。随着社区关注度上升及外部同类服务变动，共享缓存链路需要从“单点源站 + 单一国内 CDN”演进为更抗风险、抗突发流量且可由社区接力的结构。

本方案聚焦以下四个目标：

1. **防突发流量与账单风险**：将 99% 的只读查询卸载至不按流量计费的静态分发层，消除突发涌入或恶意遍历造成的带宽账单与源站过载风险。
2. **消除单点故障与雪崩回源**：主 CDN 异常时优先切换备用静态镜像或本地离线快照，避免全量客户端瞬间回源打垮写入服务。
3. **数据公开持久化与社区可接力**：将清洗后的有效广告区间定期归档至独立公开 GitHub 数据仓库；即便官方节点长期停服，社区也可通过 Fork 数据仓库和切换订阅 URL 无缝恢复。
4. **平滑演进、不破坏存量客户端**：先落地数据导出、海外 CDN 与公开备份，再逐步升级客户端订阅机制与无服务器轻量写入（Inbox），保持现有 v2 协议兼容。

## 2. 现状与薄弱点

对照当前仓库实现，现有共享缓存链路存在以下单点约束：

- **端点硬编码**：[extension/lib/constants.js](../extension/lib/constants.js) 仅配置了单一 `DEFAULT_SHARED_URL` 与 `DEFAULT_CDN_URL`。
- **油猴端不可切换服务地址**：Chrome 扩展已支持自定义 `sharedBaseUrl`，但油猴端在 [userscript/runtime.js](../userscript/runtime.js) 中限制只能使用内置官方域名。
- **CDN 异常直接回源**：[extension/lib/providers.js](../extension/lib/providers.js) 在默认 CDN 请求失败时会直接回退请求源站 `DEFAULT_SHARED_URL`；若主 CDN 因限额或封顶停服，大量客户端并发回源可能直接击穿源站容器。
- **读流量依赖按量计费 CDN**：国内 CDN 按流量/带宽计费，面对前缀分桶遍历或 239 MB 本地 ASR 模型高频下载存在超额账单风险。
- **服务端留存面偏宽**：[extension/lib/constants.js](../extension/lib/constants.js) 默认开启 `asrUpload: true`，持续向中心服务上传完整转写字幕文本，扩大了存储与合规暴露面。

## 3. 目标架构：海外 CDN 主力读 + GitHub 公开备份镜像

整体思路是**读写彻底解耦**：静态只读分发扛住全部查询流量，写入入口保持极薄且可随时迁移，公开 GitHub 数据仓库作为权威归档与多通道容灾源。

```text
                        ┌─▶ 主力只读分发：海外 Cloudflare CDN / Pages（自定义域名）
[写入入口 / 未来 Inbox] ─┤       承接日常查询与增量拉取，零出口流量费
                        │
                        └─▶ 定时清洗导出（每 6~24 小时）
                                 │
                                 ▼
                   [独立公开仓库 biliskip-data]
                     ├── manifest.json                 # 清单：版本、哈希、签名、可选提交入口
                     ├── snapshots/latest.json.gz      # 全量紧凑快照（约 3~6 MB，放 Releases）
                     ├── deltas/YYYY-MM-DD.ndjson.gz   # 每日增量（几十 KB）
                     └── v2/skip/{prefix3}.json        # 可选：4,096 个静态按需分桶
                                 │
              ┌──────────────────┼──────────────────┐
              ▼                  ▼                  ▼
     CF Pages（自定义域名）   jsDelivr CDN     社区任意 Fork 镜像
                └────── 客户端只读备用镜像 / 离线订阅源 ──────┘
```

### 3.1 独立公开数据仓库（`biliskip-data`）

- **与主代码仓库分离**：自动定时提交的数据与快照独立存放，不污染主仓库 Git 历史与克隆体积。
- **最小化脱敏边界**：仅导出清洗去重后的有效广告区间元数据（如 `bvid`、`cid`、`duration`、`segments`、`source`、`updated_at` 等），**绝不导出完整转写字幕文本、用户 IP、请求头或任何私密配置**。
- **清单格式（`manifest.json` 草案）**：

```json
{
  "schema_version": 1,
  "name": "BiliSkip Community Dataset",
  "updated_at": "2026-12-10T12:00:00Z",
  "pubkey": "ed25519:<optional-maintainer-pubkey>",
  "snapshot": {
    "version": "2026-12-01",
    "url": "./snapshots/2026-12-01.json.gz",
    "sha256": "<hex>",
    "records": 207412
  },
  "deltas": [
    {
      "day": "2026-12-10",
      "url": "./deltas/2026-12-10.ndjson.gz",
      "sha256": "<hex>"
    }
  ],
  "prefix_endpoint": "./v2/skip/{prefix3}.json",
  "submit_endpoints": [],
  "signature": "<optional-ed25519-signature>"
}
```

### 3.2 关于静态分桶粒度：`prefix4` 与 `prefix3`

- 现有线上动态接口采用 `sha256(bvid)` 前 4 位前缀（`16^4 = 65,536` 个桶），适合动态 SQLite 查询或 R2 对象存储。
- 若使用 **Cloudflare Pages** 托管静态文件，其单次部署文件数上限为 `20,000`，无法直接放入 65,536 个散文件。
- 面向纯静态托管（Pages / GitHub）时，推荐采用**离线全量快照 + 每日增量包**（文件总数仅数十个）；若同时提供静态按需分桶，可采用 **3 位前缀（`16^3 = 4,096` 个桶）**——20 万条记录平均每桶约 50 条、gzip 后约 2~3 KB，既满足 Pages 文件数限制，也能显著提高 CDN 边缘缓存命中率。

### 3.3 一份 GitHub 数据，多条免费加速通道

纯 `raw.githubusercontent.com` 在中国大陆直连不稳定，但同一份 `biliskip-data` 仓库可同时绑定多个零成本分发入口：

- **Cloudflare Pages（绑定独立自定义域名）**：不限流量与静态请求数、无需绑卡、无超额账单风险（单文件上限 25 MiB，足够覆盖快照与增量）。
- **jsDelivr（`cdn.jsdelivr.net/gh/...`）**：作为自动回退镜像之一，无需额外运维。
- **GitHub Releases**：存放周期性全量压缩快照，方便人工下载、审计与社区 Fork 备份。

## 4. 写入路径与向「轻量 Inbox」的平滑演进

读路径静态化后，写入流量仅占总请求的极小比例（每天新增分析与纠错反馈）。写入侧按阶段演进，避免一步过度改造：

### 阶段 A：保留现有 `server/` 作为写入源站，定时导出备份（近期）

- 继续使用现有 [server/app.js](../server/app.js) 接收 `POST /v2/segments` 与 `POST /v2/feedback`。
- 新增只读导出脚本，定时从 SQLite 导出去重后的有效 v2 记录，自动生成 `manifest.json`、增量与快照并推送至 `biliskip-data`。
- 若短期仍保留国内 CDN，必须在云控制台配置**流量包耗尽自动停服或带宽封顶**，杜绝按量计费超额风险。

### 阶段 B：可选迁移至 Cloudflare Workers + D1 轻量 Inbox（中期）

若后续希望彻底摆脱 VPS 运维并实现海外无服务器运行：

- **计算层（Cloudflare Workers Free）**：10 万次请求/天、单次 10 ms CPU，超额自动限流不扣费；可直接复用 [server/validation.js](../server/validation.js) 中无原生依赖的纯 JS 校验函数 `validateV2Segments` 与 `validateV2Feedback`。
- **暂存层（Cloudflare D1 Free）**：内置 Serverless SQLite，5 GB 存储、10 万次写入/天、500 万次读取/天，用于暂存待打包的新提交与踩票反馈（不使用 KV，避免 1,000 次/天写入上限）。
- **打包发布层（GitHub Actions Cron）**：每 15~60 分钟调用受保护的只读导出接口拉取 D1 增量，清洗去重后提交至 `biliskip-data` 并自动触发 Cloudflare Pages 发布。
- **热切换能力**：客户端可优先从 `manifest.json` 的 `submit_endpoints` 获取默认写入地址（同时允许用户自定义覆盖），写入域名变更无需等待应用商店审核。

### 阶段 C：开源模板与社区联邦（长期）

- 将 Worker + D1 + 导出脚本整理为一键部署模板。
- 允许任意社区部署的节点在打包脚本中配置 `upstream_manifests`，互相拉取其他节点的只读 `deltas` 合并去重，形成无单点主服务器的联邦共享网络。

## 5. 国内连通性与大文件分流策略

1. **禁止使用平台默认子域**：`*.workers.dev`、`*.pages.dev`、`*.r2.dev` 在国内长期存在连通性问题，所有面向用户的入口均须绑定独立自定义域名。
2. **离线订阅彻底规避晚高峰抖动**：Cloudflare 免费版直连国内白天延迟约 150~280 ms，晚高峰偶发抖动。对几 KB 的 JSON 查询影响极小；而在支持「3~6 MB 全量快照 + 每日几十 KB 增量写入 IndexedDB」后，日常播放查询变为 **0 ms 本地命中**，完全不受跨国网络波动影响。
3. **大体积 ASR 模型独立分流**：239 MB 的本地语音转写模型文件不放 Cloudflare Pages（超 25 MiB 限制），也不应仅依赖海外免费 CDN；继续保留 `hf-mirror.com` 等多下载源与 SHA-256 校验回退。
4. **R2 使用约束（若后续启用）**：R2 出口流量永久免费，但开通需绑卡且 Class B 读超出 1,000 万次/月按量计费；若使用 R2，必须绑定自定义域名并配置强缓存规则让 CDN 边缘兜住读请求。

## 6. 分阶段实施清单

### Phase 1：公开备份与只读静态源上线（不动客户端协议）

- [ ] 创建独立公开数据仓库 `biliskip-data`（配置许可证、数据说明与自动发布工作流）。
- [ ] 在 `server/` 新增只读导出脚本，支持从 SQLite 导出 `manifest.json`、全量紧凑快照、每日增量与可选静态分桶，并补充单元测试。
- [ ] 配置定时导出任务将最新数据同步至 `biliskip-data`，接入 Cloudflare Pages（自定义域名）与 Releases。
- [ ] 为现有国内 CDN（若继续使用）确认流量封顶策略，防止异常刷量产生超额费用。

### Phase 2：客户端容灾回退与订阅 URL 支持

- [ ] 在 [extension/lib/constants.js](../extension/lib/constants.js) 与设置模型中支持只读备用镜像 / 自定义订阅 URL。
- [ ] 修改 [extension/lib/providers.js](../extension/lib/providers.js)：主 CDN 异常时优先切换备用静态镜像并做失败退避，避免默认无条件回源击穿源站。
- [ ] 解除 [userscript/runtime.js](../userscript/runtime.js) 对内置官方共享域名的强制锁定，与 Chrome 扩展保持一致的自建/镜像配置能力（保持域名白名单与重定向拒绝等安全校验）。
- [ ] 评估在客户端增加「离线快照 + 每日增量」同步到 IndexedDB 的能力。
- [ ] 补充双端单元测试与本地 E2E 回归（`npm run verify`、`npm run e2e:local`）。

### Phase 3：无服务器轻量 Inbox 与联邦化（按需推进）

- [ ] 编写 Cloudflare Workers + D1 轻量 Inbox 模板，复用 [server/validation.js](../server/validation.js) 校验逻辑。
- [ ] 引入 Ed25519 清单签名校验与自动化反投毒过滤规则（限频、多票下线、区间异常拦截）。
- [ ] 发布自部署与社区镜像接入指南。

## 7. 待确认事项

1. **公开数据仓库命名与归属**：暂定 `biliskip-data`（放在同一 GitHub 账号下，便于社区发现与 Fork）。
2. **同步频率**：Phase 1 定时导出周期建议先定为每 6 小时或每日一次，后续视写入量调整。
3. **默认转写字幕上传开关**：是否评估将 `asrUpload` 默认值调整为 `false`（仅在用户显式勾选参与转写评测时开启），进一步收窄服务端数据面。
4. **客户端先做哪一步**：Phase 2 优先做「多静态镜像回退 + 油猴放开自定义地址」，还是同步落地「全量快照 + 增量离线同步」。
