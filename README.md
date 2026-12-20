# League Card

零依赖、纯静态 SVG 英雄联盟个人战绩资料卡。全出血英雄原画搭配 Bento 磨砂玻璃布局，可直接用 `<img>` 或 Markdown 嵌入个人主页、博客与 GitHub README。

![标准深色卡片：演示资料](examples/standard-dark.svg)

![Mini卡片：演示资料](examples/mini.svg)

以上为独立构造的演示资料，不对应真实账号。

## 特性

- **原画全出血 Bento 玻璃设计**：标准卡 `640×350`、Mini 签名卡 `420×120`，深/浅两套玻璃质感。
- **随原画自适应配色**：武装战姬厄运小姐、灵魂莲华阿狸、疾风剑豪亚索、暴走萝莉金克丝四套高光色调自动匹配。
- **真实战绩与模式联动**：支持 `all` / `solo` / `flex` / `ranked` / `hextech` / `aram` / `normal` 队列筛选，单双排与灵活排位独立展示对应段位，娱乐模式不借用排位段位；海克斯大乱斗保持 `KIWI / queueId 2400`。
- **零第三方运行依赖**：纯 Node.js ESM，图片与数字字体全部内嵌去重，无外链图片，支持轻动效、24 帧光效与静态模式（尊重 `prefers-reduced-motion`）。
- **面向国服与外服的双通道自动更新**：
  - **外服（韩服/美服/日服/台服/欧服等）**：配置 `RIOT_API_KEY` 即开启纯云端定时自动更新，无需本机客户端。
  - **国服（艾欧尼亚等腾讯大区）**：提供开机静默后台同步守护器（`pnpm watch:client` + Windows 计划任务脚本），自动监听对局结算并通过国服 SGP（优先，最多拉取 60 局覆盖多模式）+ LCU 回退静默推流到展示服务；**主页只需写死一次 `/card.svg` 链接，打完一局自动更新，无需手动提交文件或重传主页**。

![浅色卡片：演示资料](examples/standard-light.svg)

## 快速开始

### 一键部署（Vercel）

点击一键克隆到自己的 Vercel 账号（可免费绑定 Upstash Redis 持久化快照；填入 `RIOT_API_KEY` 后自动开启外服定时同步与公开 Riot ID 在线查询）：

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/szoxidy/lol-stats-card)

### 本地运行 / Docker 自托管

需要 Node.js 22+ 与 pnpm。

```powershell
git clone https://github.com/szoxidy/lol-stats-card.git
Set-Location lol-stats-card
pnpm install --frozen-lockfile
Copy-Item config/player.example.json config/player.json
pnpm dev
```

打开 `http://127.0.0.1:4187/` 进入暗黑预览工坊，编辑 `config/player.json` 填入你的昵称、标签与大区（该文件已忽略，不会提交）。

### 卡片 URL 参数

```text
/card.svg?layout=wide&theme=dark&background=miss-fortune&motion=subtle&queue=all
```

| 参数 | 可选值 |
| --- | --- |
| `layout` | `wide`（640×350）、`compact`（420×120） |
| `style` | `hex`（六边形雷达，推荐）、`glass`（毛玻璃原画） |
| `theme` | `dark`、`light` |
| `radius` | `20`（默认圆角）、`0`（直角满铺，适合嵌入带自定义裁剪的外层卡片） |
| `background` | `auto`（跟随名片）、`miss-fortune`、`ahri`、`yasuo`、`jinx`、`champ:<id>_0` |
| `motion` | `subtle`、`frames`、`static` |
| `queue` | `ranked`、`solo`、`flex`、`all`、`hextech`、`aram`、`normal` |
| `region` / `name` / `tag` | 服务端配置 `RIOT_API_KEY` 后，可直接按海外服 Riot ID 在线生成卡片（如 `region=KR&name=Faker&tag=KR1`，缓存 15 分钟、不覆盖站长快照） |
| `download` | 存在时返回下载文件 |

---

## 自动更新方式（开源用户按大区自选）

主页只需要引用一次固定链接（如 `https://你的域名/card.svg?layout=wide&theme=dark`），后续服务端快照变化时同一 URL 自动返回新图和新的 `ETag`，**不需要重新构建主页或提交代码**。

### 方式 A：外服账号（纯云端零客户端，推荐）

如果你的账号在 `KR` / `NA1` / `JP1` / `TW2` / `EUW1` 等 Riot 官方 API 覆盖大区：

1. 在 `config/player.json` 中填写大区代码（如 `"region": "KR"`）和 `name` / `tag`。
2. 设置环境变量 `RIOT_API_KEY` 后直接运行 `pnpm start`（可按需设 `RIOT_API_INTERVAL_MS`，默认 15 分钟）。
3. 服务端自动定时拉取最新段位与对局并更新卡片，完全无需本机客户端。

### 方式 B：国服账号（开机静默无感自动推流）

腾讯国服目前没有免鉴权的官方公开 API（详细核验见 [docs/data-sources.md](docs/data-sources.md)）。为了让国服玩家也能“打完一局主页自动变、不用手动操作”：

1. 在 `config/targets.json`（复制自 `config/targets.example.json`）配置你的展示服务写入地址，并在环境变量中提供对应的 32 位以上 Bearer Token。
2. 在 Windows 上以管理员身份执行一次计划任务注册：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-sync-task.ps1
Start-ScheduledTask -TaskName LeagueCardAutoSync
```

后台守护进程（`src/watcher.mjs`）开机静默运行、无窗口、无 UAC 弹窗：
- 未启动游戏时低频休眠；
- 检测到客户端登录与每局游戏结算（`EndOfGame`）时，自动只读采集最新段位与多队列历史（优先国服 SGP 分页，失败无缝回退 LCU 20 局），并发 `PUT /api/snapshot` 推到你的国内/国外展示服务；
- 不注入、不读进程内存、不执行游戏操作；所有认证令牌仅在进程内存中临时使用，绝不落盘、不打印、不上传。

卸载后台任务：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/install-sync-task.ps1 -Uninstall
```

如需手动测试单次本机采集，仍可使用 `pnpm probe:client` / `pnpm sync:client`。

### 可选的图片压缩

采集机安装 `cwebp` 或支持 libwebp 的 FFmpeg 后，采集时会以高画质参数把头像和背景转为 WebP：背景原画保留原始分辨率（`quality=90`，不缩放、不加锐化滤镜，避免发丝和细线条发糊），头像压到 `160×160`（`quality=92`，在 `68px` 展示位保持 2× 以上像素密度）。可以通过 `LOL_CARD_FFMPEG` 指定 FFmpeg 路径；仅在输出更小时采用，缺少编码器或转换失败时沿用原图。展示服务可直接读取这些快照，按需获取的 `champ:*` 原画会在服务端首次缓存前尝试压缩。

已有快照可以先预览节省的字节数，再写入本地文件。默认读取 `LOL_CARD_DATA_DIR` 下的 `profile.json`，也可用 `--file` 指定文件。

```bash
node scripts/optimize-snapshot.mjs --dry-run
node scripts/optimize-snapshot.mjs --file ./data/profile.json --apply
```

默认只预览。写入时只替换头像与背景，保留战绩和同步时间。更新远端展示需要另行推送快照。

---

## 国内与海外双端独立展示

`src/publish.mjs` 并发向多端展示服务推送同一份白名单快照；各端独立保存与渲染，一端失败不影响另一端，访客加载图片不触发上游请求也不跨境回源。

- `PUT /api/snapshot`：Bearer 鉴权写入（Token 至少 32 字符），拒绝错误账号与更旧快照。
- `GET /card.svg`：按 `Accept-Encoding` 返回 Brotli、gzip 或原文，支持 `ETag` / `304`。反向代理应保留 `Vary: Accept-Encoding`。
- `GET /health`：检查服务状态与快照就绪情况。
- Docker 与反向代理模板位于 `deploy/`。

## 开发与校验

```powershell
pnpm check          # 语法检查
pnpm test           # 数据模型、账号隔离、SGP/Riot、静默状态机、动画与双端发布回归测试
pnpm examples       # 生成独立演示 SVG（不读取本地 data/）
pnpm audit:release  # 发布前核查私人路径、账号名与疑似凭据
```

## 许可

原创代码采用 [MIT](LICENSE)。游戏美术、英雄图标与段位素材归 Riot Games 等权利方所有，字体遵循 OFL 许可，详情见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本项目与 Riot Games、腾讯无隶属或背书关系。
