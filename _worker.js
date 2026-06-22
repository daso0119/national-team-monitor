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
      return handleETFList();
    }
    if (path === "/api/sector/quote") {
      return handleSectorQuote(env);
    }
    if (path === "/api/north-sector/rank") {
      return handleNorthSectorRank(env);
    }
    if (path === "/api/ai/suggestion") {
      return handleAISuggestion(env);
    }
    if (path === "/api/data/snapshot") {
      return handleDataSnapshot(env, url);
    }

    return env.ASSETS.fetch(request);
  }
};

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
      return jsonResponse({ success: false, error: "北向资金数据不可用（非交易时段）" }, 502);
    }

    const times = data.time || [];
    const hgt = data.hgt || [];
    const sgt = data.sgt || [];

    if (times.length === 0) {
      return jsonResponse({
        success: false,
        error: "非交易时段暂无北向资金数据，请于交易日 9:30-15:00 查看"
      });
    }

    const result = [];
    for (let i = 0; i < times.length; i++) {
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
      data: result,
      summary: { sh: last.sh, sz: last.sz, total: last.total }
    });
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
// 行业板块行情（腾讯 qt + 中证全指行业指数，10个一级行业）+ D1 存储
// ============================================================
async function handleSectorQuote(env) {
  // 行业指数（沪市/深市，腾讯 qt 验证可用）
  // 中证全指一级 + 细分行业 + 特色指数，共 17 个
  const indexMap = {
    "000986": "全指能源", "000987": "全指材料", "000988": "全指工业",
    "000989": "全指可选", "000990": "全指消费", "000991": "全指医药",
    "000992": "全指金融", "000993": "全指信息", "000994": "全指电信",
    "000995": "全指公用",
    "000811": "细分有色", "000812": "细分机械", "000813": "细分化工",
    "000814": "细分医药", "000815": "细分食品",
    "000820": "煤炭指数", "000827": "中证环保"
  };

  const codes = Object.keys(indexMap).map(c => "sh" + c);
  const apiUrl = "http://qt.gtimg.cn/q=" + codes.join(",");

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

    const lines = text.trim().split("\n");
    const result = [];

    for (const line of lines) {
      const match = line.match(/v_(\w+)="(.+)"/);
      if (!match) continue;

      // 提取纯数字代码
      const codeKey = match[1].replace(/^sh/, "");
      const name = indexMap[codeKey];
      if (!name) continue;

      const fields = match[2].split("~");
      // [3]=最新价 [32]=涨跌幅% [37]=成交额(万元) [44]=流通市值
      const changePct = parseFloat(fields[32]) || 0;
      const marketCap = parseFloat(fields[44]) || 0;

      result.push({
        code: codeKey,
        name: name,
        changePct: changePct,
        change: parseFloat(fields[31]) || 0,
        marketCap: marketCap,
        mainInflow: 0  // 腾讯无此字段，保留兼容
      });
    }

    if (result.length === 0) {
      return jsonResponse({ success: false, error: "行业板块数据暂不可用" });
    }

    // 按涨跌幅降序
    result.sort((a, b) => b.changePct - a.changePct);

    // D1: 每天存一次
    if (env.DB) {
      const today = new Date().toISOString().slice(0, 10);
      try {
        const existing = await env.DB.prepare(
          "SELECT id FROM sector_quote WHERE date = ? LIMIT 1"
        ).bind(today).first();
        if (!existing) {
          const stmt = env.DB.prepare(
            "INSERT INTO sector_quote (date, code, name, change_pct, market_cap, main_inflow) VALUES (?, ?, ?, ?, ?, ?)"
          );
          const batch = result.map(r =>
            stmt.bind(today, r.code, r.name, r.changePct, r.marketCap, r.mainInflow)
          );
          await env.DB.batch(batch);
        }
      } catch (e) { /* 静默 */ }
    }

    return jsonResponse({ success: true, data: result });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 北向行业增持排行（东财 datacenter，日级）+ D1 存储
// ============================================================
async function handleNorthSectorRank(env) {
  // 东财 datacenter 北向行业增持排行（可能因接口变更暂时不可用）
  const baseUrl = "https://datacenter-web.eastmoney.com/api/data/v1/get";
  // 手动拼接 URL 避免 URLSearchParams 对 filter 内 = 号的编码问题
  const url = baseUrl +
    "?reportName=RPT_MUTUAL_BOARD_HOLDRANK_WEB" +
    "&columns=ALL" +
    "&sortColumns=ADD_MARKET_CAP" +
    "&sortTypes=-1" +
    "&pageSize=50" +
    "&pageNumber=1" +
    "&source=WEB" +
    "&client=WEB" +
    "&filter=(BOARD_TYPE%3D%22042%22)";

  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://data.eastmoney.com/"
      }
    });

    const json = await resp.json();
    let data = json?.result?.data || [];

    if (data.length === 0) {
      return jsonResponse({ success: false, error: "北向行业增持数据源维护中（东财接口变更）" });
    }

    const result = data.map((item, i) => ({
      name: item.BOARD_NAME || item.INDUSTRY_NAME || "",
      holdMarketCap: parseFloat(item.HOLD_MARKET_CAP) || 0,
      holdPct: parseFloat(item.HOLD_MARKET_RATE) || 0,
      changePct: parseFloat(item.CHANGE_RATE) || 0,
      rank: i + 1
    }));

    // D1: 每天存一次
    if (env.DB) {
      const today = new Date().toISOString().slice(0, 10);
      try {
        const existing = await env.DB.prepare(
          "SELECT id FROM north_sector WHERE date = ? LIMIT 1"
        ).bind(today).first();
        if (!existing) {
          const stmt = env.DB.prepare(
            "INSERT INTO north_sector (date, name, hold_market_cap, hold_pct, change_pct, rank) VALUES (?, ?, ?, ?, ?, ?)"
          );
          const batch = result.map(r =>
            stmt.bind(today, r.name, r.holdMarketCap, r.holdPct, r.changePct, r.rank)
          );
          await env.DB.batch(batch);
        }
      } catch (e) { /* 静默 */ }
    }

    return jsonResponse({ success: true, data: result });
  } catch (e) {
    return jsonResponse({ success: false, error: "北向行业增持数据源维护中（东财接口变更）" }, 500);
  }
}

// ============================================================
// 核心 ETF 行情（腾讯财经接口）
// ============================================================
async function handleETFList() {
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
        code: fields[2],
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
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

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
      data: {
        summary,
        northFlow: {
          today: { total: tTodayB, trend: tTodayB > 0 ? "流入" : "流出" },
          yesterday: { total: tYesterdayB },
          note: tYesterday === today ? "昨日数据不可用，仅限今日分析" : null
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

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET",
      "Cache-Control": "public, max-age=30"
    }
  });
}
