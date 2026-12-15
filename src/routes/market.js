import {
  clampDays,
  fetchWithTimeout,
  getBeijingDate,
  getBeijingTimeStr,
  getDynamicCacheTTL,
  jsonResponse
} from "../utils.js";

const ETF_TARGET_CODES = [
  "sh510300", "sh510050", "sh588000", "sh512100",
  "sz159919", "sh510500", "sz159845", "sh512480",
  "sh512880", "sz159995"
];

const INVEST_KEYWORDS = [
  "半导体", "芯片", "人工智能", "AI", "机器人", "量子", "通信", "5G", "6G",
  "算力", "光刻", "云计算", "大数据", "软件", "信创", "数字", "互联网",
  "消费电子", "电子", "传感器", "物联网", "VR", "AR", "元宇宙", "区块链",
  "自动驾驶", "智能驾驶", "车联网", "低空", "飞行汽车", "固态电池",
  "AIGC", "ChatGPT", "大模型", "DeepSeek", "脑机", "人形机器人",
  "新能源", "锂电", "光伏", "太阳能", "风电", "储能", "充电桩", "氢能",
  "核能", "核电", "碳中和", "碳交易", "绿色", "节能", "电池",
  "汽车", "整车", "零部件",
  "医药", "医疗", "生物", "创新药", "中药", "基因", "细胞", "医美", "健康",
  "银行", "券商", "证券", "保险", "金融", "数字货币",
  "军工", "航天", "航空", "船舶", "卫星", "航母", "国防", "军民融合",
  "煤炭", "石油", "天然气", "钢铁", "有色", "稀土", "黄金", "化工", "电力", "新材料",
  "食品", "饮料", "白酒", "啤酒", "家电", "家居", "零售", "免税", "旅游",
  "酒店", "餐饮", "纺织", "服装", "预制菜",
  "基建", "建筑", "建材", "水泥", "地产", "房地产", "水利", "港口", "航运",
  "高速", "铁路", "机场", "物流", "一带一路",
  "国企改革", "央企", "中特估", "自贸区", "大湾区", "雄安", "东数西算"
];

const EXCLUDE_PATTERNS = [
  "昨日", "病毒", "猴痘", "新冠", "流感", "口罩", "检测盒",
  "篮球", "足球", "体育", "彩票", "博彩", "养鸡", "养猪", "养鸭"
];

function scheduleBackground(ctx, promise) {
  const safe = Promise.resolve(promise).catch(() => {});
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(safe);
  }
}

function mapTencentRankItem(r) {
  return {
    code: r.code || "",
    name: r.name || "",
    changePct: parseFloat(r.zdf) || 0,
    changeD5: parseFloat(r.zdf_d5) || 0,
    changeD20: parseFloat(r.zdf_d20) || 0,
    changeYtd: parseFloat(r.zdf_y) || 0,
    mainInflow: parseFloat(r.zljlr) || 0,
    mainInflowD5: parseFloat(r.zljlr_d5) || 0,
    turnover: parseFloat(r.turnover) || 0,
    advDecline: r.zgb || "",
    leadStock: r.lzg
      ? {
          code: r.lzg.code,
          name: r.lzg.name,
          changePct: parseFloat(r.lzg.zdf) || 0
        }
      : null
  };
}

// ============================================================
// 北向资金实时（同花顺）+ D1 异步去重/更新
// ============================================================
export async function collectNorthFlow(env) {
  const apiUrl = "https://data.hexin.cn/market/hsgtApi/method/dayChart/";
  const resp = await fetchWithTimeout(apiUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9",
      "Referer": "https://data.hexin.cn/"
    }
  });

  if (!resp.ok) {
    return { ok: false, status: 502, error: `北向资金上游返回 ${resp.status}` };
  }

  const text = await resp.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, status: 200, error: "北向资金数据暂不可用（非交易时段）", cacheSec: 300 };
  }

  const times = Array.isArray(data.time) ? data.time : [];
  const hgt = Array.isArray(data.hgt) ? data.hgt : [];
  const sgt = Array.isArray(data.sgt) ? data.sgt : [];

  if (times.length === 0) {
    return { ok: false, status: 200, error: "非交易时段暂无北向资金数据，请于交易日 9:30-15:00 查看", cacheSec: 300 };
  }

  const cnTimeStr = getBeijingTimeStr();
  const activeIndices = [];
  for (let i = 0; i < times.length; i++) {
    if (times[i] < "09:30" || times[i] > cnTimeStr) continue;
    activeIndices.push(i);
  }

  if (activeIndices.length === 0) {
    return { ok: false, status: 200, error: "盘前集合竞价中，暂无北向资金分钟数据（9:30 开盘后更新）", cacheSec: 30 };
  }

  const lastIdx = activeIndices[activeIndices.length - 1];
  const lastSgtRaw = String(sgt[lastIdx] ?? "").trim();
  const firstSgtNum = parseFloat(sgt[activeIndices[0]]);
  // 同花顺盘中若深股通为空字符串，或早盘出现>200亿的额度余额残留，均判定为深股通暂缺
  const sgtAvailable = lastSgtRaw !== "" &&
    !Number.isNaN(Number(lastSgtRaw)) &&
    !(Number.isFinite(firstSgtNum) && Math.abs(firstSgtNum) > 200);

  const result = activeIndices.map(i => {
    const h = (parseFloat(hgt[i]) || 0) * 1e8;
    const s = sgtAvailable ? (parseFloat(sgt[i]) || 0) * 1e8 : null;
    return {
      time: times[i],
      sh: h,
      sz: s,
      total: s !== null ? h + s : h
    };
  });

  const last = result[result.length - 1];
  const today = getBeijingDate();

  const persistPromise = env?.DB
    ? env.DB.prepare(
        `INSERT INTO north_flow (date, timestamp, hgt, sgt, total)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(timestamp) DO UPDATE SET
           hgt = excluded.hgt,
           sgt = excluded.sgt,
           total = excluded.total`
      ).bind(today, `${today} ${last.time}`, last.sh, last.sz ?? 0, last.total).run()
    : Promise.resolve();

  return {
    ok: true,
    sgtAvailable,
    result,
    summary: { sh: last.sh, sz: last.sz, total: last.total },
    persistPromise
  };
}

export async function handleNorthFlowRealtime(env, ctx) {
  try {
    const res = await collectNorthFlow(env);
    if (!res.ok) {
      return jsonResponse({ success: false, error: res.error }, res.status, res.cacheSec ?? 0);
    }
    scheduleBackground(ctx, res.persistPromise);
    return jsonResponse({
      success: true,
      sgtAvailable: res.sgtAvailable,
      fetchedAt: new Date().toISOString(),
      data: res.result,
      summary: res.summary
    }, 200, getDynamicCacheTTL(15, 300));
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

export async function handleNorthFlowHistory(env, url) {
  if (!env?.DB) {
    return jsonResponse({ success: false, error: "D1 未绑定" }, 500, 0);
  }

  const days = clampDays(url.searchParams.get("days"), 5, 1, 90);
  const cutoffDate = getBeijingDate(-days);

  try {
    const rows = await env.DB.prepare(
      `SELECT date, timestamp, hgt, sgt, total
       FROM north_flow
       WHERE date >= ?
       ORDER BY timestamp ASC`
    ).bind(cutoffDate).all();

    return jsonResponse({ success: true, data: rows.results || [] }, 200, 30);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

// ============================================================
// 行业板块行情（腾讯 rank API · 申万31一级行业）
// ============================================================
export async function collectSectorQuote(env) {
  const apiUrl = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank" +
    "?board_type=hy&sort_type=priceChange&direct=down&offset=0&count=50";

  const resp = await fetchWithTimeout(apiUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Accept": "application/json",
      "Referer": "https://gu.qq.com/"
    }
  });

  if (!resp.ok) {
    return { ok: false, status: 502, error: `上游返回 ${resp.status}` };
  }

  const json = await resp.json();
  if (json.code !== 0 || !json.data || !Array.isArray(json.data.rank_list)) {
    return { ok: false, status: 200, error: json.msg || "行业板块数据不可用" };
  }

  const result = json.data.rank_list.map(mapTencentRankItem);
  if (result.length === 0) {
    return { ok: false, status: 200, error: "行业板块数据暂不可用" };
  }

  const today = getBeijingDate();
  let persistPromise = Promise.resolve();
  if (env?.DB) {
    const stmt = env.DB.prepare(
      `INSERT INTO sector_quote (date, code, name, change_pct, turnover, main_inflow)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(date, code) DO UPDATE SET
         name = excluded.name,
         change_pct = excluded.change_pct,
         turnover = excluded.turnover,
         main_inflow = excluded.main_inflow`
    );
    const batch = result.map(r =>
      stmt.bind(today, r.code, r.name, r.changePct, r.turnover, r.mainInflow)
    );
    persistPromise = env.DB.batch(batch);
  }

  return { ok: true, result, persistPromise };
}

export async function handleSectorQuote(env, ctx) {
  try {
    const res = await collectSectorQuote(env);
    if (!res.ok) {
      return jsonResponse({ success: false, error: res.error }, res.status, 30);
    }
    scheduleBackground(ctx, res.persistPromise);
    return jsonResponse({
      success: true,
      fetchedAt: new Date().toISOString(),
      data: res.result,
      count: res.result.length
    }, 200, getDynamicCacheTTL(20, 300));
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

// ============================================================
// 核心概念赛道（腾讯 rank API）
// ============================================================
export async function handleConceptQuote() {
  const apiUrl = "https://proxy.finance.qq.com/cgi/cgi-bin/rank/pt/getRank" +
    "?board_type=gn&sort_type=priceChange&direct=down&offset=0&count=200";

  try {
    const resp = await fetchWithTimeout(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Accept": "application/json",
        "Referer": "https://gu.qq.com/"
      }
    });

    if (!resp.ok) {
      return jsonResponse({ success: false, error: `上游返回 ${resp.status}` }, 502, 0);
    }

    const json = await resp.json();
    if (json.code !== 0 || !json.data || !Array.isArray(json.data.rank_list)) {
      return jsonResponse({ success: false, error: json.msg || "概念赛道数据不可用" }, 200, 30);
    }

    const allList = json.data.rank_list;
    const result = [];

    for (const r of allList) {
      if (!r.name || EXCLUDE_PATTERNS.some(p => r.name.includes(p))) continue;
      if (INVEST_KEYWORDS.some(kw => r.name.includes(kw))) {
        result.push(mapTencentRankItem(r));
      }
    }

    if (result.length < 10) {
      const existingNames = new Set(result.map(r => r.name));
      for (const r of allList) {
        if (!r.name || EXCLUDE_PATTERNS.some(p => r.name.includes(p))) continue;
        if (existingNames.has(r.name)) continue;
        result.push(mapTencentRankItem(r));
      }
    }

    if (result.length === 0) {
      return jsonResponse({ success: false, error: "概念板块数据尚未更新" }, 200, 30);
    }

    result.sort((a, b) => b.changePct - a.changePct);
    return jsonResponse({
      success: true,
      fetchedAt: new Date().toISOString(),
      data: result,
      count: result.length
    }, 200, getDynamicCacheTTL(20, 300));
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

// ============================================================
// 核心 ETF 行情（腾讯财经 HTTPS）+ D1 异步批量 UPSERT
// ============================================================
export async function collectETFList(env) {
  const apiUrl = "https://qt.gtimg.cn/q=" + ETF_TARGET_CODES.join(",");
  const resp = await fetchWithTimeout(apiUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Accept": "*/*",
      "Referer": "https://gu.qq.com/"
    }
  });

  if (!resp.ok) {
    return { ok: false, status: 502, error: `ETF 上游返回 ${resp.status}` };
  }

  const buffer = await resp.arrayBuffer();
  const text = new TextDecoder("gbk").decode(buffer);
  const lines = text.trim().split("\n");
  const result = [];

  for (const line of lines) {
    const match = line.match(/v_(\w+)="(.+)"/);
    if (!match) continue;
    const fields = match[2].split("~");
    result.push({
      code: match[1],
      name: fields[1] || match[1],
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

  const today = getBeijingDate();
  let persistPromise = Promise.resolve();
  if (env?.DB && result.length > 0) {
    const stmt = env.DB.prepare(
      `INSERT INTO etf_daily (code, date, volume, price, change_pct)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(code, date) DO UPDATE SET
         volume = excluded.volume,
         price = excluded.price,
         change_pct = excluded.change_pct`
    );
    const batch = result.map(etf =>
      stmt.bind(etf.code, today, etf.turnover, etf.price, etf.changePct)
    );
    persistPromise = env.DB.batch(batch);
  }

  return { ok: true, result, persistPromise };
}

export async function handleETFList(env, ctx) {
  try {
    const res = await collectETFList(env);
    if (!res.ok) {
      return jsonResponse({ success: false, error: res.error }, res.status, 0);
    }
    scheduleBackground(ctx, res.persistPromise);
    return jsonResponse({
      success: true,
      fetchedAt: new Date().toISOString(),
      data: res.result
    }, 200, getDynamicCacheTTL(15, 300));
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

export async function handleETFHistory(env, url) {
  if (!env?.DB) {
    return jsonResponse({ success: false, error: "D1 未绑定" }, 500, 0);
  }

  const days = clampDays(url.searchParams.get("days"), 5, 1, 90);
  const codesParam = url.searchParams.get("codes") || "sh510300,sh510050,sz159919,sh510500";
  const codes = codesParam
    .split(",")
    .map(c => c.trim())
    .filter(c => /^(sh|sz)\d{6}$/i.test(c))
    .slice(0, 20);

  if (codes.length === 0) {
    return jsonResponse({ success: false, error: "无有效 ETF 代码" }, 400, 0);
  }

  // 多取几天缓冲，确保周末/节假日也能查到最近 N 个交易日
  const cutoffDate = getBeijingDate(-(days + 7));
  const placeholders = codes.map(() => "?").join(",");

  try {
    const rows = await env.DB.prepare(
      `SELECT code, date, volume, price, change_pct
       FROM etf_daily
       WHERE code IN (${placeholders}) AND date >= ?
       ORDER BY date ASC`
    ).bind(...codes, cutoffDate).all();

    const byCode = new Map(codes.map(c => [c, []]));
    for (const row of rows.results || []) {
      if (byCode.has(row.code)) {
        byCode.get(row.code).push({
          date: row.date,
          volume: row.volume,
          price: row.price,
          change_pct: row.change_pct
        });
      }
    }

    const result = codes.map(code => ({
      code,
      history: (byCode.get(code) || []).slice(-days)
    }));

    return jsonResponse({
      success: true,
      fetchedAt: new Date().toISOString(),
      data: result
    }, 200, 30);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}
