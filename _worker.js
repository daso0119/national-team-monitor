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
// 行业板块行情（腾讯 qt + 申万行业指数，31个一级行业）+ D1 存储
// ============================================================
async function handleSectorQuote(env) {
  // 申万一级行业指数代码 -> 名称
  const swNameMap = {
    801010: "农林牧渔", 801020: "采掘",      801030: "化工",
    801040: "钢铁",     801050: "有色金属",  801080: "电子",
    801110: "家用电器",  801120: "食品饮料",  801130: "纺织服饰",
    801140: "轻工制造",  801150: "医药生物",  801160: "公用事业",
    801170: "交通运输",  801180: "房地产",    801200: "商贸零售",
    801210: "社会服务",  801230: "综合",      801710: "建筑材料",
    801720: "建筑装饰",  801730: "电力设备",  801740: "国防军工",
    801750: "计算机",    801760: "传媒",      801770: "通信",
    801780: "银行",      801790: "非银金融",  801880: "汽车",
    801890: "机械设备",  801950: "煤炭",      801960: "石油石化",
    801970: "环保",      801980: "美容护理"
  };

  const codes = Object.keys(swNameMap).map(c => "s_sz" + c);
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
      const codeKey = match[1].replace(/^s_sz/, "");
      const name = swNameMap[codeKey];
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
  const apiUrl = "https://datacenter-web.eastmoney.com/api/data/v1/get";

  // 取最近7天有数据的交易日
  const now = new Date();
  const maxDate = now.toISOString().slice(0, 10);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  const filterStr = `(HOLD_DATE>='${sevenDaysAgo}')`;

  try {
    const params = new URLSearchParams({
      sortColumns: "ADD_MARKET_CAP",
      sortTypes: "-1",
      pageSize: "50",
      pageNumber: "1",
      columns: "ALL",
      source: "WEB",
      client: "WEB",
      reportName: "RPT_HY_MUTUAL_MARKET_STA",
      filter: filterStr
    });

    const resp = await fetch(`${apiUrl}?${params}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://data.eastmoney.com/"
      }
    });

    const json = await resp.json();
    let data = json?.result?.data || [];

    if (data.length === 0) {
      return jsonResponse({ success: false, error: "北向行业增持数据暂不可用" });
    }

    // 按 HOLD_DATE 降序去重，每个行业取最新一条
    const seen = new Set();
    data = data.filter(item => {
      const key = item.BOARD_NAME;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    const result = data.map((item, i) => ({
      name: item.BOARD_NAME,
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
    return jsonResponse({ success: false, error: e.message }, 500);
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
