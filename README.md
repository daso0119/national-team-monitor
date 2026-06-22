---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 094a9c553e8932b8b81f019f1f170744_4a660e236de711f18805525400d9a7a1
    ReservedCode1: 5qE1Wucck5lJ5CJZXiJdm3zUfmJjhbvwczCLvPiP/YdYLbbH7lA30PXcxgUEzbj9+OAb2sZfgiHnfwm2EWL4h7OgSv91YYa3sCMTS28qpyNbIbzzdiROdVeOMVUmep776d9NvnE+qBEr9CDEqAqFFbR8i4ZCQwcRcTfCfRYZsavQX7dvSDn72JZC1C0=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 094a9c553e8932b8b81f019f1f170744_4a660e236de711f18805525400d9a7a1
    ReservedCode2: 5qE1Wucck5lJ5CJZXiJdm3zUfmJjhbvwczCLvPiP/YdYLbbH7lA30PXcxgUEzbj9+OAb2sZfgiHnfwm2EWL4h7OgSv91YYa3sCMTS28qpyNbIbzzdiROdVeOMVUmep776d9NvnE+qBEr9CDEqAqFFbR8i4ZCQwcRcTfCfRYZsavQX7dvSDn72JZC1C0=
---

# 国家队资金监控

基于 Cloudflare Workers + Pages 的国家队资金走向每日监控面板。

## 功能

- **北向资金实时监控**：分钟级更新，沪股通 / 深股通 / 合计净流入曲线图
- **核心 ETF 行情**：国家队重点持有的 10 只 ETF 实时行情一览
- **自动刷新**：每 60 秒自动拉取最新数据
- **纯快照模式**：不依赖 D1 数据库，零存储成本

## 部署步骤

### 前提

1. 安装 [Node.js](https://nodejs.org/) 和 npm
2. 安装 Wrangler CLI：`npm install -g wrangler`
3. 注册 [Cloudflare](https://cloudflare.com) 账号

### 部署

```bash
# 1. 登录 Cloudflare
wrangler login

# 2. 部署
wrangler deploy
```

部署完成后，Cloudflare 会返回一个 `*.workers.dev` 域名。

### 绑定 GitHub 自动部署

1. 将本项目 push 到你的 GitHub 仓库
2. 登录 Cloudflare Dashboard → Workers & Pages → Pages
3. 点击「连接到 Git」→ 选择你的仓库
4. 构建配置：
   - 构建命令：（留空）
   - 输出目录：`.`
5. 保存后，每次 `git push` Cloudflare 自动拉取部署

### 添加 D1（可选，用于历史趋势）

```bash
# 创建 D1 数据库
wrangler d1 create national-team-db

# 在 wrangler.toml 添加：
# [[d1_databases]]
# binding = "DB"
# database_name = "national-team-db"
# database_id = "<your-db-id>"

# 部署
wrangler deploy
```

## 项目结构

```
├── index.html      # 前端仪表盘
├── _worker.js      # Cloudflare Worker（API 代理 + 数据聚合）
├── wrangler.toml   # Cloudflare 配置
└── README.md
```

## 数据接口

| 端点 | 说明 |
|---|---|
| `/api/north-flow/realtime` | 北向资金当日分钟级流向 |
| `/api/north-flow/history?days=30` | 北向资金历史日K数据 |
| `/api/etf/list` | 10 只核心 ETF 实时行情 |

数据来源：东方财富公开接口。

## 限制

- ETF 份额变动仅盘后更新，当前版本展示的是实时行情（价格/涨跌幅），不含份额历史趋势
- 北向资金非交易日无数据
- 此为免费数据源，稳定性取决于东方财富接口
*（内容由AI生成，仅供参考）*
