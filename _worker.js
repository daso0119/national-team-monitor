export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ---- API 路由 ----
    if (path === "/api/north-flow/realtime") {
      return handleNorthFlowRealtime(env);
    }
    if (path === "/api/north-flow/history") {
      return handleNorthFlowHistory(env, url);
    }
    if (path === "/api/etf/list") {
      return handleETFList(env);
    }
    if (path === "/api/etf/history") {
      return handleETFHistory(env, url);
    }
    if (path === "/api/sector/quote") {
      return handleSectorQuote(env);
    }
    if (path === "/api/sector/gn") {
      return handleConceptQuote(env);
    }
    if (path === "/api/north-sector/rank") {
      return handleNorthSectorRank(env);
    }
    if (path === "/api/ai/suggestion") {
      return handleAISuggestion(env);
    }
    if (path === "/api/stock/search") {
      return handleStockSearch(url);
    }
    if (path === "/api/stock/quote") {
      return handleStockQuote(url);
    }
    if (path === "/api/stock/quote-fast") {
      return handleStockQuoteFast(url);
    }
    if (path === "/api/fund/search") {
      return handleFundSearch(url);
    }
    if (path === "/api/data/snapshot") {
      return handleDataSnapshot(env, url);
    }
    if (path === "/api/fund/estimate") {
      return handleFundEstimate(url);
    }
    if (path === "/api/fund/holdings") {
      return handleFundHoldings(url);
    }
    if (path === "/api/fund/scan" && request.method === "POST") {
      return handleFundScan(env, request);
    }

    return env.ASSETS.fetch(request);
  }
};

// ============================================================
// 辅助函数
// ============================================================
/**
 * 获取北京时间（UTC+8）的本地日期字符串 YYYY-MM-DD
 * 替代 toISOString().slice(0,10) 避免 UTC 时区偏差
 */
function getLocalDate(offsetDays = 0) {
  const cnNow = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }));
  cnNow.setDate(cnNow.getDate() + offsetDays);
  const y = cnNow.getFullYear();
  const m = String(cnNow.getMonth() + 1).padStart(2, "0");
  const d = String(cnNow.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// ============================================================
// 北向资金实时（同花顺 hexin.cn）+ D1 存储
// ============================================================
async function handleNorthFlowRealtime(env) {
  const apiUrl = "https://data.hexin.cn/market/hsgtApi/method/dayChart/";

  try {
    const resp = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Host": "data.hexin.cn",
        "Referer": "https://data.hexin.cn/"
      }
    });

    const text = await resp.text();
    let data;
    try { data = JSON.parse(text); } catch {
      return jsonResponse({ success: false, error: "北向资金数据不可用（非交易时段）" }, 502, 0);
    }

    const times = data.time || [];
    const hgt = data.hgt || [];
    const sgt = data.sgt || [];

    if (times.length === 0) {
      return jsonResponse({
        success: false,
        error: "非交易时段暂无北向资金数据，请于交易日 9:30-15:00 查看"
      }, 200, 300); // 非交易时段可缓存 5 分钟
    }

    const result = [];
    // 以北京时间为准，过滤未来时间点（API 返回 "HH:MM" 格式，含全天 09:10-15:00）
    const cnNow = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }));
    const pad = n => String(n).padStart(2, "0");
    const cnTimeStr = `${pad(cnNow.getHours())}:${pad(cnNow.getMinutes())}`;

    for (let i = 0; i < times.length; i++) {
      if (times[i] > cnTimeStr) continue;
      const h = (parseFloat(hgt[i]) || 0) * 1e8;
      const s = (parseFloat(sgt[i]) || 0) * 1e8;
      result.push({ time: times[i], sh: h, sz: s, total: h + s });
    }

    const last = result[result.length - 1];

    // D1: 仅存最新一条（去重：同 timestamp 跳过）
    if (env.DB) {
      try {
        const ts = last.time;
        const existing = await env.DB.prepare(
          "SELECT id FROM north_flow WHERE timestamp = ?"
        ).bind(ts).first();
        if (!existing) {
          await env.DB.prepare(
            "INSERT INTO north_flow (timestamp, hgt, sgt, total) VALUES (?, ?, ?, ?)"
          ).bind(ts, last.sh, last.sz, last.total).run();
        }
      } catch (e) { /* D1 写入失败静默 */ }
    }

    return jsonResponse({
      success: true,
      fetchedAt: new Date().toISOString(),
      data: result,
      summary: { sh: last.sh, sz: last.sz, total: last.total }
    }, 200, 10);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 北向资金历史（从 D1 读取指定日期范围）
// ============================================================
async function handleNorthFlowHistory(env, url) {
  if (!env.DB) {
    return jsonResponse({ success: false, error: "D1 未绑定" }, 500);
  }

  const days = parseInt(url.searchParams.get("days") || "5", 10);
  try {
    const rows = await env.DB.prepare(
      `SELECT timestamp, hgt, sgt, total
       FROM north_flow
       WHERE timestamp >= datetime('now', ? || ' days', 'localtime')
       ORDER BY timestamp ASC`
    ).bind(`-${days}`).all();

    return jsonResponse({ success: true, data: rows.results || [] });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 行业板块行情（腾讯 rank API → 申万一级行业，31 个全板块）+ D1 存储
// 数据源: proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank?board_type=hy
// ============================================================
async function handleSectorQuote(env) {
  const apiUrl = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank" +
    "?board_type=hy&sort_type=priceChange&direct=down&offset=0&count=50";

  try {
    const resp = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "application/json",
        "Referer": "https://gu.qq.com/"
      }
    });

    if (!resp.ok) {
      return jsonResponse({ success: false, error: `上游返回 ${resp.status}` }, 502);
    }

    const json = await resp.json();
    if (json.code !== 0 || !json.data || !json.data.rank_list) {
      return jsonResponse({ success: false, error: json.msg || "数据不可用" });
    }

    const result = json.data.rank_list.map(r => ({
      code: r.code || "",
      name: r.name || "",
      changePct: parseFloat(r.zdf) || 0,
      changeD5: parseFloat(r.zdf_d5) || 0,
      changeD20: parseFloat(r.zdf_d20) || 0,
      changeYtd: parseFloat(r.zdf_y) || 0,
      mainInflow: parseFloat(r.zljlr) || 0,      // 主力净流入(万)
      mainInflowD5: parseFloat(r.zljlr_d5) || 0,
      turnover: parseFloat(r.turnover) || 0,      // 成交额(万)
      advDecline: r.zgb || "",                     // 涨跌比 "115/142"
      leadStock: r.lzg ? {                         // 领涨股
        code: r.lzg.code,
        name: r.lzg.name,
        changePct: parseFloat(r.lzg.zdf) || 0
      } : null
    }));

    if (result.length === 0) {
      return jsonResponse({ success: false, error: "行业板块数据暂不可用" });
    }

    // D1: 每天存一次
    if (env.DB) {
      const today = getLocalDate();
      try {
        const existing = await env.DB.prepare(
          "SELECT id FROM sector_quote WHERE date = ? LIMIT 1"
        ).bind(today).first();
        if (!existing) {
          const stmt = env.DB.prepare(
            "INSERT INTO sector_quote (date, code, name, change_pct, market_cap, main_inflow) VALUES (?, ?, ?, ?, ?, ?)"
          );
          const batch = result.map(r =>
            stmt.bind(today, r.code, r.name, r.changePct, 0, r.mainInflow)
          );
          await env.DB.batch(batch);
        }
      } catch (e) { /* 静默 */ }
    }

    return jsonResponse({ success: true, fetchedAt: new Date().toISOString(), data: result, count: result.length });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 核心概念赛道（腾讯 rank API → 动态过滤，无需人工维护）
// 规则：全量拉取 → 排除噪音（疾病/体育/昨日涨停等）→ 匹配投资关键词 → 按涨跌幅 Top 15
// 关键词为类别级（科技/新能源/医药...），新增赛道自动覆盖
// ============================================================
async function handleConceptQuote(env) {
  // 投资赛道关键词（类别级，非板块名级）：覆盖科技/新能源/医药/金融/军工/资源/消费/基建/改革
  const INVEST_KEYWORDS = [
    // 科技
    "半导体", "芯片", "人工智能", "AI", "机器人", "量子", "通信", "5G", "6G",
    "算力", "光刻", "云计算", "大数据", "软件", "信创", "数字", "互联网",
    "消费电子", "电子", "传感器", "物联网", "VR", "AR", "元宇宙", "区块链",
    "自动驾驶", "智能驾驶", "车联网", "低空", "飞行汽车", "固态电池",
    "AIGC", "ChatGPT", "大模型", "DeepSeek", "脑机", "人形机器人",
    // 新能源
    "新能源", "锂电", "光伏", "太阳能", "风电", "储能", "充电桩", "氢能",
    "核能", "核电", "碳中和", "碳交易", "绿色", "节能", "电池",
    // 汽车
    "汽车", "整车", "零部件",
    // 医药
    "医药", "医疗", "生物", "创新药", "中药", "基因", "细胞", "医美", "健康",
    // 金融
    "银行", "券商", "证券", "保险", "金融", "数字货币",
    // 军工/航天
    "军工", "航天", "航空", "船舶", "卫星", "航母", "国防", "军民融合",
    // 资源/材料
    "煤炭", "石油", "天然气", "钢铁", "有色", "稀土", "黄金", "化工", "电力",
    "新材料",
    // 消费
    "食品", "饮料", "白酒", "啤酒", "家电", "家居", "零售", "免税", "旅游",
    "酒店", "餐饮", "纺织", "服装", "预制菜",
    // 基建/地产
    "基建", "建筑", "建材", "水泥", "地产", "房地产", "水利", "港口", "航运",
    "高速", "铁路", "机场", "物流", "一带一路",
    // 政策/改革
    "国企改革", "央企", "中特估", "自贸区", "大湾区", "雄安", "东数西算"
  ];
  // 噪音排除：短期事件/技术指标/体育/博彩 等非投资赛道
  const EXCLUDE_PATTERNS = [
    "昨日", "病毒", "猴痘", "新冠", "流感", "口罩", "检测盒",
    "篮球", "足球", "体育", "彩票", "博彩", "养鸡", "养猪", "养鸭"
  ];

  const apiUrl = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank" +
    "?board_type=gn&sort_type=priceChange&direct=down&offset=0&count=200";

  try {
    const resp = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "application/json",
        "Referer": "https://gu.qq.com/"
      }
    });

    if (!resp.ok) {
      return jsonResponse({ success: false, error: `上游返回 ${resp.status}` }, 502);
    }

    const json = await resp.json();
    if (json.code !== 0 || !json.data || !json.data.rank_list) {
      return jsonResponse({ success: false, error: json.msg || "数据不可用" });
    }

    const allList = json.data.rank_list;
    const result = [];

    for (const r of allList) {
      // 排除噪音板块
      if (EXCLUDE_PATTERNS.some(p => r.name.includes(p))) continue;
      // 匹配投资关键词
      if (INVEST_KEYWORDS.some(kw => r.name.includes(kw))) {
        result.push({
          code: r.code || "",
          name: r.name,
          changePct: parseFloat(r.zdf) || 0,
          changeD5: parseFloat(r.zdf_d5) || 0,
          changeD20: parseFloat(r.zdf_d20) || 0,
          changeYtd: parseFloat(r.zdf_y) || 0,
          mainInflow: parseFloat(r.zljlr) || 0,
          mainInflowD5: parseFloat(r.zljlr_d5) || 0,
          turnover: parseFloat(r.turnover) || 0,
          advDecline: r.zgb || "",
          leadStock: r.lzg ? {
            code: r.lzg.code,
            name: r.lzg.name,
            changePct: parseFloat(r.lzg.zdf) || 0
          } : null
        });
      }
    }

    if (result.length === 0) {
      return jsonResponse({ success: false, error: "概念板块数据尚未更新" });
    }

    // 按今日涨跌幅降序
    result.sort((a, b) => b.changePct - a.changePct);

    // 若匹配结果不足 10 条，取全量非噪音板块兜底（去重）
    if (result.length < 10) {
      const existingNames = new Set(result.map(r => r.name));
      for (const r of allList) {
        if (EXCLUDE_PATTERNS.some(p => r.name.includes(p))) continue;
        if (existingNames.has(r.name)) continue; // 去重：已在关键词匹配结果中
        result.push({
          code: r.code || "",
          name: r.name,
          changePct: parseFloat(r.zdf) || 0,
          changeD5: parseFloat(r.zdf_d5) || 0,
          changeD20: parseFloat(r.zdf_d20) || 0,
          changeYtd: parseFloat(r.zdf_y) || 0,
          mainInflow: parseFloat(r.zljlr) || 0,
          mainInflowD5: parseFloat(r.zljlr_d5) || 0,
          turnover: parseFloat(r.turnover) || 0,
          advDecline: r.zgb || "",
          leadStock: r.lzg ? {
            code: r.lzg.code,
            name: r.lzg.name,
            changePct: parseFloat(r.lzg.zdf) || 0
          } : null
        });
      }
      result.sort((a, b) => b.changePct - a.changePct);
    }

    return jsonResponse({ success: true, fetchedAt: new Date().toISOString(), data: result, count: result.length });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

const CACHE_RT = 10;  // 实时数据缓存 10 秒
const CACHE_HISTORY = 30;  // 历史/静态数据缓存 30 秒

// ============================================================
// 北向行业资金流向（push2 板块 API 替代，原东财 datacenter 已失效）
// ============================================================
async function handleNorthSectorRank(env) {
  const url = "https://push2.eastmoney.com/api/qt/clist/get" +
    "?fid=f62&po=1&pz=40&pn=1&np=1&fltt=2&invt=2" +
    "&fs=m:90+t:2" +
    "&fields=f12,f14,f2,f3,f62,f66,f184";

  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://data.eastmoney.com/"
      }
    });

    const json = await resp.json();
    const rawList = json?.data?.diff || [];

    if (rawList.length === 0) {
      return jsonResponse({ success: false, error: "板块资金数据尚未更新" });
    }

    const result = rawList.map((item, i) => ({
      name: item.f14 || "",
      boardCode: item.f12 || "",
      changePct: parseFloat(item.f3) || 0,
      indexValue: parseFloat(item.f2) || 0,
      mainInflow: (parseFloat(item.f62) || 0) / 1e8,
      rank: i + 1
    }));

    return jsonResponse({ success: true, fetchedAt: new Date().toISOString(), data: result });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 核心 ETF 行情（腾讯财经接口）
// ============================================================
async function handleETFList(env) {
  const targetCodes = [
    "sh510300", "sh510050", "sh588000", "sh512100",
    "sz159919", "sh510500", "sz159845", "sh512480",
    "sh512880", "sz159995"
  ];

  const apiUrl = "http://qt.gtimg.cn/q=" + targetCodes.join(",");

  try {
    const resp = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "*/*",
        "Referer": "https://gu.qq.com/"
      }
    });

    const buffer = await resp.arrayBuffer();
    const text = new TextDecoder("gbk").decode(buffer);

    // 腾讯行情字段索引:
    // [1]=名称  [2]=代码  [3]=最新价  [5]=今开
    // [31]=涨跌额  [32]=涨跌幅%  [33]=最高  [34]=最低
    // [37]=成交额(万元)  [44]=总市值(亿元)

    const lines = text.trim().split("\n");
    const result = [];

    for (const line of lines) {
      const match = line.match(/v_(\w+)="(.+)"/);
      if (!match) continue;
      const fields = match[2].split("~");

      result.push({
        code: match[1],
        name: fields[1],
        price: parseFloat(fields[3]) || 0,
        changePct: parseFloat(fields[32]) || 0,
        change: parseFloat(fields[31]) || 0,
        high: parseFloat(fields[33]) || 0,
        low: parseFloat(fields[34]) || 0,
        open: parseFloat(fields[5]) || 0,
        volume: parseFloat(fields[6]) || 0,
        turnover: (parseFloat(fields[37]) || 0) / 1e4,
        marketCap: parseFloat(fields[44]) || 0
      });
    }

    // D1: 每日持久化 ETF 快照，供历史查询
    let d1WriteError = null;
    if (env && env.DB) {
      const today = getLocalDate();
      try {
        // 先建表（不带 PRIMARY KEY，避免冲突干扰排查）
        await env.DB.prepare(
          `CREATE TABLE IF NOT EXISTS etf_daily (code TEXT, date TEXT, volume REAL, price REAL, change_pct REAL)`
        ).run();

        // 先删当日旧数据，再写入（替代 INSERT OR REPLACE）
        await env.DB.prepare(`DELETE FROM etf_daily WHERE date = ?`).bind(today).run();

        for (const etf of result) {
          const stmt = env.DB.prepare(
            `INSERT INTO etf_daily (code, date, volume, price, change_pct) VALUES (?, ?, ?, ?, ?)`
          ).bind(etf.code, today, etf.turnover, etf.price, etf.changePct);
          await stmt.run();
        }

        // 验证：写入后立刻查询确认——使用 all() 读取全部数据
        const verifyRows = await env.DB.prepare(
          `SELECT code, date, volume, price, change_pct FROM etf_daily WHERE date = ? ORDER BY code`
        ).bind(today).all();
        d1WriteError = {
          count: verifyRows.results ? verifyRows.results.length : 0,
          rows: verifyRows.results ? verifyRows.results.slice(0, 3) : [],
          tableTotal: null
        };
        // 再查全表总数
        const totalCheck = await env.DB.prepare(`SELECT COUNT(*) as cnt FROM etf_daily`).first();
        d1WriteError.tableTotal = totalCheck ? totalCheck.cnt : -1;
      } catch (e) {
        d1WriteError = "D1 write error: " + e.message;
      }
    }

    return jsonResponse({ success: true, fetchedAt: new Date().toISOString(), data: result });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// ETF 历史数据（从 D1 读取指定天数）
// ============================================================
async function handleETFHistory(env, url) {
  if (!env.DB) {
    return jsonResponse({ success: false, error: "D1 未绑定" }, 500);
  }

  const days = Math.min(Math.max(parseInt(url.searchParams.get("days") || "5", 10) || 5, 1), 90);
  const codesParam = url.searchParams.get("codes") || "sh510300,sh510050,sz159919,sh510500";
  const codes = codesParam.split(",").map(c => c.trim()).filter(Boolean).slice(0, 20);

  // 用JS计算截止日期，避免D1中SQLite date()函数行为不一致
  const cutoffDate = getLocalDate(-days);

  try {
    const result = [];
    for (const code of codes) {
      const rows = await env.DB.prepare(
        `SELECT date, volume, price, change_pct FROM etf_daily WHERE code = ? AND date >= ? ORDER BY date ASC`
      ).bind(code, cutoffDate).all();
      result.push({ code, history: rows.results || [] });
    }

    return jsonResponse({ success: true, data: result });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// AI 操作推断（基于多日北向资金 + 行业板块 D1 数据）
// ============================================================
async function handleAISuggestion(env) {
  if (!env.DB) {
    return jsonResponse({ success: false, error: "D1 未绑定，无法生成建议" }, 500);
  }

  try {
    const today = getLocalDate();
    const yesterday = getLocalDate(-1);

    // 1. 北向资金：今天 vs 昨天累计
    const [todayFlow, yesterdayFlow, todaySectors, yesterdaySectors] = await Promise.all([
      env.DB.prepare("SELECT SUM(total) as sum_total, COUNT(*) as cnt FROM north_flow WHERE timestamp LIKE ?").bind(`${today}%`).first(),
      env.DB.prepare("SELECT SUM(total) as sum_total FROM north_flow WHERE timestamp LIKE ?").bind(`${yesterday}%`).first(),
      env.DB.prepare("SELECT code, name, change_pct FROM sector_quote WHERE date = ? ORDER BY change_pct DESC").bind(today).all(),
      env.DB.prepare("SELECT code, name, change_pct FROM sector_quote WHERE date = ? ORDER BY change_pct DESC").bind(yesterday).all()
    ]);

    const tToday = (todayFlow && todayFlow.sum_total) ? parseFloat(todayFlow.sum_total) : 0;
    const tYesterday = (yesterdayFlow && yesterdayFlow.sum_total) ? parseFloat(yesterdayFlow.sum_total) : 0;
    const tTodayB = tToday / 1e8;
    const tYesterdayB = tYesterday / 1e8;

    const todayData = (todaySectors && todaySectors.results) ? todaySectors.results : [];
    const yesterdayData = (yesterdaySectors && yesterdaySectors.results) ? yesterdaySectors.results : [];
    const yesterdayMap = {};
    yesterdayData.forEach(s => { yesterdayMap[s.code] = s.change_pct; });

    // 2. 行业分析
    const top3 = todayData.slice(0, 3);
    const bottom3 = todayData.slice(-3).reverse();
    const strengthening = [];
    const weakening = [];

    for (const s of todayData) {
      const prev = yesterdayMap[s.code];
      if (prev !== undefined) {
        if (s.change_pct > 0 && prev <= 0) strengthening.push(s);
        if (s.change_pct < 0 && prev >= 1) weakening.push(s);
      }
    }

    // 3. 规则引擎生成建议
    const suggestions = [];
    let positionAdvice = "";
    let summary = "";

    // 北向资金信号
    const flowStrong = tTodayB > 30;
    const flowMild = tTodayB > 0 && tTodayB <= 30;
    const flowNegative = tTodayB < -30;
    const flowMildNeg = tTodayB < 0 && tTodayB >= -30;

    if (flowStrong) {
      summary += `北向资金大幅净流入 ${tTodayB.toFixed(1)} 亿，外资积极做多；`;
      if (tYesterdayB < 0) summary += "较昨日由负转正，情绪逆转信号。";
      else summary += `较昨日${tYesterdayB > 0 ? '持续' : ''}流入。`;
    } else if (flowMild) {
      summary += `北向资金小幅净流入 ${tTodayB.toFixed(1)} 亿，外资温和偏多；`;
    } else if (flowNegative) {
      summary += `北向资金大幅净流出 ${Math.abs(tTodayB).toFixed(1)} 亿，外资离场信号；`;
    } else if (flowMildNeg) {
      summary += `北向资金小幅净流出 ${Math.abs(tTodayB).toFixed(1)} 亿，外资轻度谨慎；`;
    } else {
      summary += "今日北向资金几近持平，外资观望；";
    }

    // 行业总结
    if (top3.length > 0) {
      const topNames = top3.map(s => `${s.name} ${s.change_pct > 0 ? '+' : ''}${s.change_pct.toFixed(2)}%`).join("、");
      summary += `行业方面，${topNames} 领涨；`;
    }

    // 加仓建议
    for (const s of top3) {
      if (s.change_pct > 1.5) {
        const prev = yesterdayMap[s.code];
        if (prev !== undefined && prev > 0) {
          suggestions.push({
            action: "加仓",
            target: s.name,
            reason: `连续2日领涨（昨${prev > 0 ? '+' : ''}${prev.toFixed(2)}%，今${s.change_pct > 0 ? '+' : ''}${s.change_pct.toFixed(2)}%），趋势确认`,
            priority: "high"
          });
        } else if (prev === undefined || prev <= 0) {
          suggestions.push({
            action: "关注",
            target: s.name,
            reason: `今日领涨 ${s.change_pct > 0 ? '+' : ''}${s.change_pct.toFixed(2)}%，若明日延续可加仓`,
            priority: "medium"
          });
        }
      }
    }

    // 板块轮动信号
    if (strengthening.length > 0) {
      const names = strengthening.map(s => s.name).join("、");
      suggestions.push({
        action: "关注",
        target: names,
        reason: "昨日下跌今日转涨，可能出现板块轮动机会",
        priority: "medium"
      });
    }

    if (weakening.length > 0) {
      const names = weakening.map(s => s.name).join("、");
      suggestions.push({
        action: "减仓",
        target: names,
        reason: "昨日强势今日转弱，短期动能衰减，建议减仓观望",
        priority: "high"
      });
    }

    // 仓位建议
    const upCount = todayData.filter(s => s.change_pct > 0).length;
    const upRatio = todayData.length > 0 ? upCount / todayData.length : 0;

    if (upRatio >= 0.7 && tTodayB > 0) {
      positionAdvice = "建议维持 7-8 成仓位。市场全面回暖，北向资金配合流入，可适度积极。配置方向：强势板块（" + top3.slice(0, 2).map(s => s.name).join("、") + "）为主，高股息红利打底。";
    } else if (upRatio >= 0.5 && tTodayB > -10) {
      positionAdvice = "建议维持 5-6 成仓位。市场结构性分化，哑铃配置：一端高景气进攻，一端高股息防御。";
    } else if (upRatio < 0.3 || tTodayB < -20) {
      positionAdvice = "建议降至 3-4 成仓位。多数板块走弱，北向资金流出，以防御为主。重点持有高股息（银行/公用事业），减仓弹性品种。";
    } else {
      positionAdvice = "建议维持 4-5 成仓位。市场方向不明，控制仓位等待信号。关注北向资金午后动向。";
    }

    return jsonResponse({
      success: true,
      fetchedAt: new Date().toISOString(),
      data: {
        summary,
        northFlow: {
          today: { total: tTodayB, trend: tTodayB > 0 ? "流入" : "流出" },
          yesterday: { total: tYesterdayB },
          note: yesterdayData.length === 0 ? "昨日数据不可用，仅限今日分析" : null
        },
        sectors: {
          topGainers: top3.map(s => ({ name: s.name, changePct: s.change_pct })),
          topLosers: bottom3.map(s => ({ name: s.name, changePct: s.change_pct })),
          strengthening: strengthening.slice(0, 3).map(s => ({ name: s.name, changePct: s.change_pct })),
          weakening: weakening.slice(0, 3).map(s => ({ name: s.name, changePct: s.change_pct }))
        },
        suggestions,
        positionAdvice
      }
    });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 数据快照（供外部 Agent / 定时报告 fetch，返回多日汇总）
// 用法: /api/data/snapshot?days=5
// ============================================================
async function handleDataSnapshot(env, url) {
  if (!env.DB) {
    return jsonResponse({ success: false, error: "D1 未绑定" }, 500);
  }

  const days = parseInt(url.searchParams.get("days") || "3", 10);

  try {
    // 1. 北向资金按日期汇总
    const flowRows = await env.DB.prepare(
      `SELECT DATE(timestamp) as date, SUM(total) as day_total, COUNT(*) as ticks
       FROM north_flow
       WHERE timestamp >= datetime('now', ? || ' days', 'localtime')
       GROUP BY DATE(timestamp)
       ORDER BY date DESC`
    ).bind(`-${days}`).all();

    // 2. 行业板块最新一天 + 前一天对比
    const sectorRows = await env.DB.prepare(
      `SELECT date, code, name, change_pct
       FROM sector_quote
       WHERE date >= date('now', ? || ' days', 'localtime')
       ORDER BY date DESC, change_pct DESC`
    ).bind(`-${days}`).all();

    // 构建行业按日期分组
    const sectorByDate = {};
    if (sectorRows && sectorRows.results) {
      for (const r of sectorRows.results) {
        if (!sectorByDate[r.date]) sectorByDate[r.date] = [];
        sectorByDate[r.date].push({
          code: r.code,
          name: r.name,
          changePct: r.change_pct
        });
      }
    }

    const dates = Object.keys(sectorByDate).sort().reverse();
    const latestDate = dates[0] || "";
    const prevDate = dates[1] || "";

    // 当日与前日对比
    const comparison = [];
    if (latestDate && prevDate) {
      const latestMap = {};
      sectorByDate[latestDate].forEach(s => { latestMap[s.code] = s; });
      sectorByDate[prevDate].forEach(s => {
        const cur = latestMap[s.code];
        if (cur) {
          comparison.push({
            name: cur.name,
            code: cur.code,
            today: cur.changePct,
            yesterday: s.changePct,
            delta: +(cur.changePct - s.changePct).toFixed(2)
          });
        }
      });
      comparison.sort((a, b) => b.delta - a.delta);
    }

    return jsonResponse({
      success: true,
      data: {
        generatedAt: new Date().toISOString(),
        days,
        northFlow: (flowRows && flowRows.results) ? flowRows.results.map(r => ({
          date: r.date,
          total: +(parseFloat(r.day_total) / 1e8).toFixed(2),
          ticks: r.ticks
        })) : [],
        sectors: {
          latest: sectorByDate[latestDate] || [],
          byDate: sectorByDate,
          comparison: comparison.slice(0, 8)  // 变化最大的前8个
        }
      }
    });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 股票搜索（代理 smartbox.gtimg.cn，绕过浏览器跨域限制）
// ============================================================
async function handleStockSearch(url) {
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) {
    return jsonResponse({ success: false, error: "缺少搜索关键词" }, 400);
  }
  if (q.length > 30) {
    return jsonResponse({ success: false, error: "搜索关键词过长" }, 400);
  }
  try {
    const resp = await fetch(`https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(q)}&t=all`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
    });
    const text = await resp.text();
    // 格式: v_hint="市场~代码~Unicode名称~拼音~类型^市场~代码~..."
    const results = [];
    const m = text.match(/v_hint="([^"]*)"/);
    if (!m || !m[1]) return jsonResponse({ success: true, data: [] });
    
    // 解码 Unicode 转义（处理双反斜杠转义）
    const decoded = m[1].replace(/\\\\u([\da-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    
    // 多个结果用 ^ 分隔
    const items = decoded.split('^');
    items.forEach(item => {
      const segs = item.split('~');
      if (segs.length < 5) return;
      const mkt = segs[0];
      let code = segs[1];
      const name = segs[2];
      // 只保留A股和美股
      if (mkt === 'sh' || mkt === 'sz') {
        results.push({ code: `${mkt}${code}`, name, type: 'cn', rawCode: code });
      } else if (mkt === 'us') {
        // 美股代码去掉 .OQ/.N 等后缀
        code = code.replace(/\.(oq?|n|am|ar)$/i, '').toUpperCase();
        results.push({ code: `${mkt}${code}`, name, type: 'us', rawCode: code });
      }
    });
    // 去重
    const seen = new Set();
    const unique = results.filter(r => {
      if (seen.has(r.code)) return false;
      seen.add(r.code);
      return true;
    }).slice(0, 20); // 限制返回数量
    return jsonResponse({ success: true, data: unique });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 股票实时行情（代理 qt.gtimg.cn）
// ============================================================
async function handleStockQuote(url) {
  const codes = (url.searchParams.get("codes") || "").trim();
  if (!codes) {
    return jsonResponse({ success: false, error: "缺少股票代码" }, 400);
  }
  // 限制查询数量
  const codeList = codes.split(",").map(c => c.trim()).filter(Boolean).slice(0, 50);
  if (codeList.length === 0) {
    return jsonResponse({ success: false, error: "缺少股票代码" }, 400);
  }
  try {
    const resp = await fetch(`https://qt.gtimg.cn/q=${codeList.join(",")}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
    });
    // qt 接口返回 GBK 编码，需要正确解码
    const buffer = await resp.arrayBuffer();
    const decoder = new TextDecoder("gbk");
    const text = decoder.decode(buffer);
    const data = [];
    const re = /v_(\w+)="([^"]+)"/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const fullCode = m[1]; // 含市场前缀: sh600519, usAAPL
      const raw = m[2];
      const fields = raw.split('~');
      if (fields.length < 40) continue;
      data.push({
        code: fullCode,          // 完整代码: sh600519 / usAAPL
        rawCode: fields[2],      // 原始代码: 600519 / AAPL.OQ
        name: fields[1],
        price: parseFloat(fields[3]) || 0,
        prevClose: parseFloat(fields[4]) || 0,
        open: parseFloat(fields[5]) || 0,
        volume: parseFloat(fields[6]) || 0,
        high: parseFloat(fields[33]) || 0,
        low: parseFloat(fields[34]) || 0,
        change: parseFloat(fields[31]) || 0,
        pct: parseFloat(fields[32]) || 0,
        marketCap: parseFloat(fields[44]) || 0,
        turnover: parseFloat(fields[37]) || 0,
        time: fields[30]
      });
    }
    return jsonResponse({ success: true, data });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 基金净值实时估算（天天基金实时估值接口）
// ============================================================
async function handleFundEstimate(url) {
  const code = (url.searchParams.get("code") || "025209").trim();
  if (!/^\d{6}$/.test(code)) {
    return jsonResponse({ success: false, error: "基金代码格式错误，应为6位数字" }, 400);
  }
  try {
    const resp = await fetch(`https://fundgz.1234567.com.cn/js/${code}.js`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://fund.eastmoney.com/"
      }
    });
    if (!resp.ok) {
      return jsonResponse({ success: false, error: `天天基金返回 ${resp.status}` }, 502);
    }
    const text = await resp.text();
    const match = text.match(/jsonpgz\((.+)\)/);
    if (!match) {
      return jsonResponse({ success: false, error: "无法解析基金估值数据，可能代码不存在" });
    }
    const raw = JSON.parse(match[1]);
    return jsonResponse({
      success: true,
      data: {
        fundcode: raw.fundcode,
        name: raw.name,
        date: raw.jzrq,
        nav: parseFloat(raw.dwjz) || 0,
        estimatedNav: parseFloat(raw.gsz) || 0,
        estimatedChangePct: parseFloat(raw.gszzl) || 0,
        updateTime: raw.gztime
      }
    }, 200, 30);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 基金前十大重仓股（东方财富基金档案）
// ============================================================
async function handleFundHoldings(url) {
  const code = (url.searchParams.get("code") || "025209").trim();
  if (!/^\d{6}$/.test(code)) {
    return jsonResponse({ success: false, error: "基金代码格式错误" }, 400);
  }
  try {
    const resp = await fetch(
      `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code=${code}&topline=10`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Referer": "https://fundf10.eastmoney.com/"
        }
      }
    );
    if (!resp.ok) {
      return jsonResponse({ success: false, error: `东方财富返回 ${resp.status}` }, 502);
    }
    const html = await resp.text();

    // 解析HTML表格中的重仓股数据
    // 关键模式：每行包含股票名称链接（href含stock）和6位数字代码
    const result = [];
    // 匹配 <tr> 块，提取股票名称、代码、持仓占比、持仓市值
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;
    while ((rowMatch = rowRegex.exec(html)) !== null) {
      const row = rowMatch[1];
      // 股票名称：<a href="...stock...">名称</a>
      const nameMatch = row.match(/<a[^>]*href="[^"]*stock[^"]*"[^>]*>([^<]+)<\/a>/i);
      // 股票代码：6位数字（放在<a>标签中）
      const codeMatch = row.match(/<a[^>]*>\s*(\d{6})\s*<\/a>/);
      if (!nameMatch || !codeMatch) continue;

      const stockName = nameMatch[1].trim();
      const stockCode = codeMatch[1];

      // 持仓占比：在某个<td>中，格式如 "9.85%"
      const weightMatch = row.match(/(\d+\.?\d*)%/);
      // 持仓市值：在某个<td>中，格式如 "12,345.67万" 或 "12345.67"
      const mvMatch1 = row.match(/([\d,]+\.?\d*)\s*万/);
      const mvMatch2 = row.match(/>([\d,]+\.?\d*)</);

      const weight = weightMatch ? parseFloat(weightMatch[1]) : 0;
      let marketValue = 0;
      if (mvMatch1) {
        marketValue = parseFloat(mvMatch1[1].replace(/,/g, ""));
      }

      result.push({
        code: stockCode,
        name: stockName,
        weight: weight,
        marketValue: marketValue
      });

      if (result.length >= 10) break;
    }

    return jsonResponse({ success: true, data: result }, 200, 3600);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 截图识别基金持仓（Workers AI 视觉模型 + 东方财富模糊匹配）
// ============================================================
async function handleFundScan(env, request) {
  if (!env || !env.AI) {
    return jsonPostResponse({ success: false, error: "Workers AI 未绑定，请在 wrangler.toml 中添加 [ai] binding" }, 500);
  }

  try {
    const body = await request.json();
    const image = body.image || "";

    if (!image) {
      return jsonPostResponse({ success: false, error: "图片数据为空" }, 400);
    }
    // base64 编码后体积膨胀约 33%，5MB 图片 ≈ 6.7M 字符
    if (image.length > 7000000) {
      return jsonPostResponse({ success: false, error: "图片过大，请上传 5MB 以内的图片" }, 400);
    }

    // 解码 base64 → Uint8Array → 普通数组
    let imageArray;
    try {
      const binaryStr = atob(image);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      imageArray = [...bytes];
    } catch (e) {
      return jsonPostResponse({ success: false, error: "图片解码失败，请确认是有效的 base64 数据" }, 400);
    }

    // 调用 Workers AI 视觉模型
    let aiResponse;
    try {
      aiResponse = await env.AI.run("@cf/meta/llama-3.2-11b-vision-instruct", {
        image: imageArray,
        prompt: `请仔细识别这张基金持仓截图。提取每只基金的以下信息，以严格的 JSON 数组格式返回，不要添加任何额外说明文字：

[
  {
    "fundName": "截图中显示的完整基金名称",
    "amount": 持有金额或市值（数字，单位元）,
    "profit": 持仓盈亏金额（数字，单位元，亏损为负数）,
    "profitRate": 持仓盈亏百分比（数字，如5.09表示+5.09%）,
    "shares": 持有份额（数字，如截图中有则填，没有则填null）
  }
]

注意：
- fundName 必须保留截图中的完整原始名称，不要简化
- 所有数字字段只填纯数字，不要带单位或百分号
- 如果某些字段在截图中看不到，填 null
- 只输出 JSON 数组，不要输出任何其他文字`,
        max_tokens: 2048
      });
    } catch (e) {
      return jsonPostResponse({ success: false, error: "AI 识别调用失败: " + e.message }, 500);
    }

    // 解析 AI 返回的 JSON
    const text = (aiResponse && aiResponse.response) ? aiResponse.response : "";
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    let extracted = [];
    if (jsonMatch) {
      try { extracted = JSON.parse(jsonMatch[0]); } catch (e) { extracted = []; }
    }

    if (extracted.length === 0) {
      return jsonPostResponse({ success: true, data: [], message: "未能从截图中识别到基金持仓信息" });
    }

    // 对每只基金做名称模糊匹配
    const results = [];
    for (const item of extracted) {
      const rawName = item.fundName || "";
      const keywords = extractFundKeywords(rawName);
      let matchedCode = null;
      let matchedName = null;
      let confidence = "low";

      if (keywords.length > 0) {
        try {
          const searchUrl = `https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=${encodeURIComponent(keywords)}`;
          const searchResp = await fetch(searchUrl, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
              "Referer": "https://fund.eastmoney.com/"
            }
          });
          const searchText = await searchResp.text();

          // 解析 JSONP: var result = {...}
          const jsonpMatch = searchText.match(/var\s+result\s*=\s*(\{[\s\S]*\})/);
          if (jsonpMatch) {
            try {
              const searchData = JSON.parse(jsonpMatch[1]);
              const datas = searchData.Datas || [];
              if (datas.length > 0) {
                const first = datas[0];
                matchedCode = first.CODE;
                matchedName = first.NAME;

                // 置信度判断
                const coreClean = keywords.replace(/\s+/g, "");
                const matchClean = (first.NAME || "").replace(/\s+/g, "");
                // high: 第一条结果 NAME 包含核心关键词或其前6字匹配
                if (matchClean.includes(coreClean) ||
                    (coreClean.length >= 4 && matchClean.substring(0, Math.min(6, matchClean.length)).includes(coreClean.substring(0, 4)))) {
                  confidence = "high";
                } else {
                  // medium: 搜索结果中任意一条部分匹配
                  const partial = datas.some(d => {
                    const dn = (d.NAME || "").replace(/\s+/g, "");
                    return dn.includes(coreClean.substring(0, Math.min(4, coreClean.length)));
                  });
                  confidence = partial ? "medium" : "low";
                }
              }
            } catch (e) { /* JSON 解析失败，保持 low */ }
          }
        } catch (e) { /* 搜索请求失败，保持 low */ }
      }

      results.push({
        rawName: rawName,
        matchedCode: matchedCode,
        matchedName: matchedName,
        confidence: confidence,
        amount: item.amount,
        profit: item.profit,
        profitRate: item.profitRate,
        shares: item.shares
      });
    }

    return jsonPostResponse({ success: true, data: results });
  } catch (e) {
    return jsonPostResponse({ success: false, error: e.message }, 500);
  }
}

function extractFundKeywords(name) {
  return name
    .replace(/混合[型类]?/g, "")
    .replace(/[A-C]类/g, "")
    .replace(/发起式/g, "")
    .replace(/联接[型类]?/g, "")
    .replace(/ETF联接/g, "")
    .replace(/LOF/g, "")
    .replace(/指数[型类]?/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/（[^）]*）/g, "")
    .trim();
}

function jsonPostResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Cache-Control": "no-cache"
    }
  });
}

// ============================================================
// 个股行情快路径（push2，优先于 qt.gtimg.cn）
// ============================================================
async function handleStockQuoteFast(url) {
  const codes = (url.searchParams.get("codes") || "").trim();
  if (!codes) return jsonResponse({ success: false, error: "缺少股票代码" }, 400);
  const codeList = codes.split(",").map(c => c.trim()).filter(Boolean).slice(0, 50);
  if (codeList.length === 0) return jsonResponse({ success: false, error: "缺少股票代码" }, 400);

  const secids = codeList.map(c => {
    const mkt = c.slice(0, 2).toLowerCase();
    const raw = c.slice(2);
    if (mkt === "sh") return `1.${raw}`;
    if (mkt === "sz") return `0.${raw}`;
    if (mkt === "us") return `105.${raw}`;
    return null;
  }).filter(Boolean);

  if (secids.length === 0) return jsonResponse({ success: false, error: "无有效代码" }, 400);

  try {
    const resp = await fetch(
      `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f2,f3,f4,f12,f14,f15,f16,f17,f18,f20,f21,f116&secids=${secids.join(",")}`,
      { headers: { "User-Agent": "Mozilla/5.0", "Referer": "https://quote.eastmoney.com/" } }
    );
    const json = await resp.json();
    const rawList = json?.data?.diff || [];
    const data = rawList.map(item => ({
      code: (item.f12 || "").startsWith("1.") ? "sh" + item.f12.slice(2) :
            (item.f12 || "").startsWith("0.") ? "sz" + item.f12.slice(2) :
            "us" + (item.f12 || "").split(".")[1] || item.f12 || "",
      rawCode: item.f12 || "",
      name: item.f14 || "",
      price: parseFloat(item.f2) || 0,
      prevClose: parseFloat(item.f18) || 0,
      open: parseFloat(item.f17) || 0,
      high: parseFloat(item.f15) || 0,
      low: parseFloat(item.f16) || 0,
      volume: parseFloat(item.f21) || 0,
      change: parseFloat(item.f4) || 0,
      pct: parseFloat(item.f3) || 0,
      marketCap: parseFloat(item.f20) || 0,
      turnover: parseFloat(item.f21) || 0,
      time: ""
    }));
    return jsonResponse({ success: true, data, source: "push2" });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 基金搜索（东方财富 fundsuggest）
// ============================================================
async function handleFundSearch(url) {
  const q = (url.searchParams.get("q") || "").trim();
  if (!q || q.length > 30) return jsonResponse({ success: false, error: "请提供搜索关键词(≤30字)" }, 400);
  try {
    const resp = await fetch(
      `https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=${encodeURIComponent(q)}`,
      { headers: { "User-Agent": "Mozilla/5.0", "Referer": "https://fund.eastmoney.com/" } }
    );
    const text = await resp.text();
    const jsonMatch = text.match(/^\s*var\s+\w+\s*=\s*(\[[\s\S]*\])\s*;?\s*$/);
    let data = [];
    if (jsonMatch) {
      data = JSON.parse(jsonMatch[1]);
    } else {
      try { data = JSON.parse(text); } catch { /* ignore */ }
    }
    const result = data.slice(0, 15).map(item => ({
      code: item.CODE || item.code || "",
      name: item.NAME || item.name || "",
      type: item.FundType || item.TYPE || "",
      pinyin: item.PINYIN || item.JP || ""
    }));
    return jsonResponse({ success: true, data: result });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

function jsonResponse(data, status = 200, maxAge = 30) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET",
      "Cache-Control": `public, max-age=${maxAge}`
    }
  });
}
