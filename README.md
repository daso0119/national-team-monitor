# 国家队资金监控

基于 **Cloudflare Workers + Static Assets + D1 + Workers AI + Cron Triggers** 的 A 股资金与 ETF 实时监控看板。

## 功能概览

- **自选股票监控**：支持 A 股 / 北交所 / 港股 / 美股实时搜索与行情卡片展示
- **北向资金实时流向**：同花顺分钟级净流入曲线（沪股通 / 深股通 / 合计），并按交易日精确落库
- **行业板块与热力联动**：申万 31 一级行业多周期涨跌、主力净流入、成交额排序，同源驱动行业表、热力网格与净流入条形图
- **国家队核心 ETF & 量能异动**：10 只核心 ETF 实时行情 + 近 5 日成交额异动比率分析与走势图
- **概念赛道监控**：过滤噪音后的概念板块涨前 20 / 跌前 20
- **操作推断 & 数据快照**：基于 D1 最近两个有效交易日对比，自动跳过周末与节假日，给出板块轮动与仓位建议
- **基金自选、重仓透视与持仓管理**：支持实时估值、前 5 大重仓股穿透、盈亏汇总及截图 AI 识别持仓（前端自动压缩）

## 项目结构

```text
├── public/
│   ├── index.html          # 前端主页面
│   ├── styles.css          # 暗色看板样式
│   └── app.js              # 前端交互与图表逻辑
├── src/
│   ├── index.js            # Worker 路由入口 & Cron 入口
│   ├── utils.js            # 时区计算、Edge Cache、超时 fetch 等工具
│   ├── jobs/
│   │   └── collect.js      # 收盘定时采集任务
│   └── routes/
│       ├── market.js       # 北向资金 / 行业 / 概念 / ETF 接口
│       ├── analysis.js     # AI 操作推断 / 多日数据快照
│       ├── stock.js        # 个股搜索与行情
│       └── fund.js         # 基金搜索 / 估值 / 重仓 / 截图识别
├── migrations/
│   └── 0001_init.sql       # D1 数据库表结构与唯一索引
├── scripts/
│   └── smoke-test.mjs      # 本地语法与路由冒烟测试
├── package.json
└── wrangler.toml
```

## 部署指南

### 1. 创建并初始化 D1 数据库

```bash
wrangler d1 create national-team-db
```

将返回的 `database_id` 填入 `wrangler.toml`，然后执行迁移：

```bash
npm run db:migrate
```

### 2. （可选）为截图识别接口配置访问口令

为避免公开站点被恶意消耗 Workers AI 免费额度，建议配置 `SCAN_TOKEN` Secret：

```bash
wrangler secret put SCAN_TOKEN
```

配置后，前端点击「截图识别持仓」若收到 401 会提示输入口令（缓存在当前浏览器会话中）。

### 3. 本地开发与部署

```bash
npm run check   # 运行本地语法与冒烟测试
npm run dev     # 本地启动 Wrangler 调试
npm run deploy  # 部署到 Cloudflare Workers
```

默认配置了周一至周五北京时间 `15:05`（`5 7 * * 1-5` UTC）的 Cron Trigger，自动在收盘后把当日数据写入 D1。

### 4. GitHub Actions 自动部署（无需 Cloudflare Workers Builds）

项目已内置 [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)。在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 添加以下两个 Secret 后，每次向 `main` 分支推送代码都会自动运行冒烟测试并部署到 Cloudflare Workers：

- `CLOUDFLARE_API_TOKEN`（Cloudflare → My Profile → API Tokens → 使用 **Edit Cloudflare Workers** 模板创建）
- `CLOUDFLARE_ACCOUNT_ID`（Cloudflare Dashboard → Workers & Pages 右侧栏复制）


## API 接口

| 端点 | 方法 | 说明 |
|---|---|---|
| `/api/north-flow/realtime` | GET | 北向资金当日分钟级流向 |
| `/api/north-flow/history?days=5` | GET | 北向资金 D1 历史数据 |
| `/api/sector/quote` | GET | 申万 31 行业实时行情与主力净流入 |
| `/api/sector/gn` | GET | 核心概念赛道实时行情 |
| `/api/etf/list` | GET | 10 只国家队核心 ETF 实时行情 |
| `/api/etf/history?days=5&codes=...` | GET | ETF 历史成交额与涨跌幅 |
| `/api/ai/suggestion` | GET | 基于最近两交易日数据的操作推断 |
| `/api/data/snapshot?days=5` | GET | 多日数据汇总快照 |
| `/api/stock/search?q=...` | GET | 股票模糊搜索 |
| `/api/stock/quote?codes=...` | GET | 股票批量实时行情 |
| `/api/fund/search?q=...` | GET | 基金模糊搜索 |
| `/api/fund/estimate?code=...` 或 `?codes=...` | GET | 单只或批量基金实时净值估算 |
| `/api/fund/holdings?code=...` | GET | 基金前十大重仓股 |
| `/api/fund/scan` | POST | 持仓截图 AI 识别 |
