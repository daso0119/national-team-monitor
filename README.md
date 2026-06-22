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
- **行业板块行情**：申万31个一级行业，含今日/5日/20日/年初至今涨跌幅 + 主力净流入 + 领涨股
- **核心 ETF 行情**：国家队重点持有的 10 只 ETF 实时行情一览
- **北向行业增持**：东财 datacenter 日级北向资金行业配置数据
- **AI 操作推断**：基于 D1 历史数据生成操盘建议
- **自动刷新**：每 60 秒自动拉取最新数据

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
| `/api/sector/quote` | 申万31行业板块（多周期涨跌幅 + 主力净流入 + 领涨股） |
| `/api/north-sector/rank` | 北向行业增持排行（日级） |
| `/api/ai/suggestion` | AI 操盘建议（基于 D1 多日数据） |

## 数据来源

| 数据项 | 来源 |
|---|---|
| 北向资金实时 | 同花顺 |
| ETF 行情 | 腾讯财经 (qt.gtimg.cn) |
| 行业板块行情 | 腾讯财经 rank API (proxy.finance.qq.com) |
| 北向行业增持 | 东方财富 datacenter |

## 限制

- ETF 份额变动仅盘后更新，当前版本展示的是实时行情（价格/涨跌幅），不含份额历史趋势
- 北向资金、行业板块非交易日无数据
- 免费数据源，稳定性取决于上游接口
*（内容由AI生成，仅供参考）*
