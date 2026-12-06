# 共享后端 Node 安全更新验收

日期：2026-10-23。线上切换时间：15:57:09（Asia/Shanghai）。

## 完成状态

- 共享 API 容器从 Node.js 24.21.0 更新为 24.22.1。
- Node 内置 Brotli 已包含 CVE-2026-111497 的修复，官方采用补丁回移，版本字符串仍为 1.2.0。
- 容器 running/healthy，切换后 RestartCount=0；公网健康、统计和徽章接口均返回 200。
- 宿主 OpenCloudOS 的 `brotli`、`libbrotli`、`brotli-devel` 仍为 `1.1.0-4.oc9`。
  刷新 BaseOS/AppStream/extras/EPOL 仓库元数据后，可用版本仍与已安装版本相同。
  宿主自定义 RPM 的构建、替换及关联进程重载留待用户单独选择。

## 镜像与来源

```text
node:24.22.1-bookworm-slim@sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205
linux/amd64 manifest:
sha256:2dd9a4f758e173b65fee15388f7706af6fb01ef50cf7a2c0538711d67a6981ae
```

Node 官方 2026-10-21 安全发布说明列出修复提交 `49dff6f57a`，回移 Brotli 上游提交 `0ed4268a4401abcb44720963`。
核验安全修复时同时使用 Node 版本、官方发布说明和新增的
`BROTLI_DECODER_ERROR_FORMAT_BLOCK_SWITCH` 常量；单看 Brotli 的版本字符串会遗漏回移补丁。

官方来源：

```text
https://nodejs.org/en/blog/vulnerability/october-2026-security-releases
https://nodejs.org/en/blog/release/v24.22.1
https://raw.githubusercontent.com/nodejs/node/v24.22.1/deps/brotli/c/common/version.h
https://registry-1.docker.io/v2/library/node/manifests/24.22.1-bookworm-slim
```

生产服务器直接拉取镜像时进度缓慢，因此改由工作站下载官方镜像并逐级核对 index、
amd64 manifest、config 和所有 layer 的 SHA-256，封装为 OCI archive 后传入。
保留官方 index 内容和 digest，使用 Docker 自带 `load` 导入。
传输 archive SHA-256：`aec4fb48fbb5daa87cd90fc6369b2e432f0c924bb02b3be4f8cb2b3aa942d0cb`。
旧下载进程仅在核实其精确命令行后停止，现有 API 在准备期间继续服务。

## 实际修改范围

- 线上仅替换 `/srv/biliskipad/compose.yaml` 的 API image 引用，并重建 `biliskipad-api-1`。
- 本地同步 `server/deploy/compose.yaml` 与 `server/deploy/install.sh` 的镜像引用，确保未来发布沿用修复版本。
- 新增 `tests/runtime-image.test.js`，检查两处引用一致、固定 digest、Node 24.22.1 安全下限及既有运行隔离。
- 应用 release 保持 `/srv/biliskipad/releases/20261009-011233-0fb908d968f4`。
- 七个服务端 JavaScript 文件、首页、固定下载 ZIP、Nginx 虚拟主机配置均通过升级前后 SHA-256 一致性核对。
- Nginx、宿主 Brotli 包、其他容器和其他站点配置保持原样。已有 96 项暂存改动保持原状。

## 验证

### 1. 本地回归

`npm run verify` 通过：ESLint、Prettier、扩展检查和 455 项回归。
日志：`.tmp/node-security-upgrade-verify.log`。

### 2. 新镜像隔离检查

在新镜像中直接使用线上服务源码，挂载只读，网络设为 `none`，所有测试数据库为 `:memory:`。
使用正常合成输入验证以下内容，生产数据库写入为 0：

- Node 24.22.1、Brotli 修复常量与正常压缩／解压往返。
- SQLite 建库、写入与完整性检查。
- 广告提交、读取、幂等回执。
- 转写提交及幂等回执。
- 统计、三类徽章和健康接口。
- 压缩请求体返回 415，保留现有输入限制。

### 3. 数据备份与一致性

备份使用 Node `node:sqlite` 的在线备份 API，源连接只读，覆盖 WAL 中已提交数据。
备份文件权限为 0600，保存于现有私有数据目录。

```text
/srv/biliskipad/data/backups/pre-runtime-20261023-node24221.sqlite
SHA-256: 2873595d22605f0beed80ed5046503e79fece92645cfb8924473b64bc2d72eec
```

备份记录数：广告缓存 7,769，转写 855，`PRAGMA integrity_check` 为 `ok`。
升级后以全列差集比较备份与当前 records/transcripts 表，既有行缺失或变化均为 0。
升级后数据库完整性为 `ok`，并对一条已有缓存完成真实 API GET，返回 labels 与存储值一致。
凭据只在服务端进程内使用，日志仅记录核验结果。

### 4. 线上访问

- 本地回环 `/healthz`、经本站 HTTPS 虚拟主机的 `/healthz`：成功。
- 工作站公网 `/healthz`、`/v1/stats`、`/v1/badges/videos`：HTTP 200。
- 15:57:51 再检查容器为 running/healthy，RestartCount=0。
- 固定下载、首页及 Nginx 配置字节保持原值。

## 回滚与后续

原镜像保留，配置备份：

```text
/srv/biliskipad/backups/runtime-20261023-node24221/compose.yaml
```

部署脚本在切换后任一步验证失败时恢复旧 Compose 并重建 API，数据库保留原位。
本次所有验证成功，回滚流程保持备用；旧 Node 镜像包含已知漏洞，仅作为紧急恢复备选。

宿主 Brotli 的后续选择是等待发行版修复包，或经用户确认后制作可回滚的兼容 RPM。
自行构建宿主包会带来补丁维护责任和使用该库的宿主进程重载需求，应单独记录。

本机审计产物：

- `.tmp/shared-cve-audit-2026-10-23/`：升级前官方资料与线上状态。
- `.tmp/node24221-verified-image.json`：官方镜像 digest 链与导入文件哈希。
- `.tmp/node-security-production-upgrade.log`：线上执行、备份和验证输出。
- `.tmp/node-security-upgrade-2026-10-23.sh`：本次限定目标的部署／回滚脚本。
- `.tmp/node-security-smoke-2026-10-23.mjs`：隔离运行时检查。

线上 `/srv/biliskipad/backups/runtime-20261023-node24221/` 保留 smoke、备份计数、升级后验证和受保护文件哈希。
