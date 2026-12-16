import { clampDays, getBeijingDate, jsonResponse } from "../utils.js";

const CORE_ETF_CODES = ["sh510300", "sh510050", "sz159919", "sh510500"];
const CORE_ETF_NAMES = {
  sh510300: "沪深300ETF",
  sh510050: "上证50ETF",
  sz159919: "沪深300ETF(深)",
  sh510500: "中证500ETF"
};

function clampScore(val, min = 0, max = 100) {
  return Math.round(Math.min(Math.max(val, min), max));
}

function calcMedian(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// ============================================================
// 操作推断（四维模型：宽基ETF量价 + 行业资金共振 + 市场广度 + 量价背离风控）
// ============================================================
export async function handleAISuggestion(env) {
  if (!env?.DB) {
    return jsonResponse({ success: false, error: "D1 未绑定，无法生成建议" }, 500, 0);
  }

  try {
    const latestSectorRow = await env.DB.prepare(
      "SELECT MAX(date) as d FROM sector_quote"
    ).first();
    const latestDate = latestSectorRow?.d || null;

    const prevSectorRow = latestDate
      ? await env.DB.prepare("SELECT MAX(date) as d FROM sector_quote WHERE date < ?").bind(latestDate).first()
      : null;
    const prevDate = prevSectorRow?.d || null;

    const latestFlowDateRow = await env.DB.prepare(
      "SELECT MAX(date) as d FROM north_flow"
    ).first();
    const latestFlowDate = latestFlowDateRow?.d || null;

    const etfCutoff = getBeijingDate(-14);
    const etfPlaceholders = CORE_ETF_CODES.map(() => "?").join(",");

    const [todayFlow, todaySectors, yesterdaySectors, etfRows] = await Promise.all([
      latestFlowDate
        ? env.DB.prepare("SELECT total FROM north_flow WHERE date = ? ORDER BY timestamp DESC LIMIT 1").bind(latestFlowDate).first()
        : Promise.resolve(null),
      latestDate
        ? env.DB.prepare("SELECT code, name, change_pct, turnover, main_inflow FROM sector_quote WHERE date = ? ORDER BY change_pct DESC").bind(latestDate).all()
        : Promise.resolve({ results: [] }),
      prevDate
        ? env.DB.prepare("SELECT code, name, change_pct, main_inflow FROM sector_quote WHERE date = ? ORDER BY change_pct DESC").bind(prevDate).all()
        : Promise.resolve({ results: [] }),
      env.DB.prepare(
        `SELECT code, date, volume, price, change_pct
         FROM etf_daily
         WHERE code IN (${etfPlaceholders}) AND date >= ?
         ORDER BY date ASC`
      ).bind(...CORE_ETF_CODES, etfCutoff).all()
    ]);

    const todayData = todaySectors?.results || [];
    const yesterdayData = yesterdaySectors?.results || [];

    if (todayData.length === 0) {
      return jsonResponse({ success: false, error: "D1 尚无行业历史数据，请先在交易时段访问或触发定时采集" }, 200, 30);
    }

    // 1. 国家队核心宽基 ETF 量价信号
    const etfByCode = new Map(CORE_ETF_CODES.map(c => [c, []]));
    for (const row of etfRows?.results || []) {
      if (etfByCode.has(row.code)) etfByCode.get(row.code).push(row);
    }

    const etfDetails = [];
    for (const code of CORE_ETF_CODES) {
      const series = (etfByCode.get(code) || []).slice(-6);
      if (series.length < 2) continue;
      const latest = series[series.length - 1];
      const prior = series.slice(0, -1);
      const priorAvg = prior.reduce((acc, r) => acc + (Number(r.volume) || 0), 0) / prior.length;
      const ratio = priorAvg > 0 ? (Number(latest.volume) || 0) / priorAvg : 0;
      etfDetails.push({
        code,
        name: CORE_ETF_NAMES[code] || code,
        date: latest.date,
        ratio: +ratio.toFixed(2),
        changePct: +(Number(latest.change_pct) || 0).toFixed(2)
      });
    }

    const strongEtfs = etfDetails.filter(e => e.ratio >= 1.5 && e.changePct >= -0.3);
    const spikeUpEtfs = etfDetails.filter(e => e.ratio >= 2.0 && e.changePct >= 0);
    const cautionEtfs = etfDetails.filter(e => e.ratio >= 1.5 && e.changePct < -0.5);

    let etfSignal;
    let etfBonus = 5;
    if (etfDetails.length === 0) {
      etfSignal = {
        level: "pending",
        label: "历史不足",
        desc: "核心 ETF 历史不足 2 个交易日，积累后自动识别护盘放量信号",
        items: []
      };
    } else if (strongEtfs.length >= 2 || spikeUpEtfs.length >= 1) {
      const names = (spikeUpEtfs.length >= 1 ? spikeUpEtfs : strongEtfs)
        .map(e => `${e.name}(${e.ratio.toFixed(1)}x/${e.changePct >= 0 ? "+" : ""}${e.changePct.toFixed(2)}%)`)
        .join("、");
      etfSignal = { level: "strong", label: "放量护盘", desc: `${names} 放量承接明显`, items: etfDetails };
      etfBonus = 10;
    } else if (strongEtfs.length === 1) {
      const e = strongEtfs[0];
      etfSignal = {
        level: "mild",
        label: "温和放量",
        desc: `${e.name} 量比 ${e.ratio.toFixed(1)}x（${e.changePct >= 0 ? "+" : ""}${e.changePct.toFixed(2)}%），局部有资金承接`,
        items: etfDetails
      };
      etfBonus = 8;
    } else if (cautionEtfs.length >= 1) {
      const names = cautionEtfs.map(e => `${e.name}(${e.ratio.toFixed(1)}x/${e.changePct.toFixed(2)}%)`).join("、");
      etfSignal = { level: "caution", label: "放量承压", desc: `${names} 放量走弱，警惕抛压`, items: etfDetails };
      etfBonus = 2;
    } else {
      etfSignal = { level: "neutral", label: "量能平稳", desc: "核心宽基 ETF 成交量处于常态区间", items: etfDetails };
    }

    // 2. 市场广度与温度评分（0-100）
    const upCount = todayData.filter(s => (Number(s.change_pct) || 0) > 0).length;
    const totalCount = todayData.length;
    const upRatio = totalCount > 0 ? upCount / totalCount : 0;
    const medianChange = calcMedian(todayData.map(s => Number(s.change_pct) || 0));
    const totalMainInflowYi = todayData.reduce((sum, s) => sum + (Number(s.main_inflow) || 0), 0) / 1e4;

    const breadthScore = upRatio * 50;
    const medianScore = Math.min(Math.max(((medianChange + 2) / 4) * 20, 0), 20);
    const inflowScore = Math.min(Math.max(((totalMainInflowYi + 150) / 300) * 20, 0), 20);
    const score = clampScore(breadthScore + medianScore + inflowScore + etfBonus, 0, 100);

    // 3. 行业量价资金共振 & 背离识别
    const yesterdayMap = {};
    yesterdayData.forEach(s => { yesterdayMap[s.code] = Number(s.change_pct) || 0; });

    const top3 = todayData.slice(0, 3);
    const bottom3 = todayData.slice(-3).reverse();

    const mainAttack = [...todayData]
      .filter(s => (Number(s.change_pct) || 0) > 0.8 && (Number(s.main_inflow) || 0) > 0)
      .sort((a, b) => (Number(b.main_inflow) || 0) - (Number(a.main_inflow) || 0))
      .slice(0, 3);
    const mainAttackCodes = new Set(mainAttack.map(s => s.code));

    const rotation = [...todayData]
      .filter(s => {
        const prev = yesterdayMap[s.code];
        return !mainAttackCodes.has(s.code) &&
          prev !== undefined &&
          prev <= 0 &&
          (Number(s.change_pct) || 0) > 0.3 &&
          (Number(s.main_inflow) || 0) > 0;
      })
      .sort((a, b) => (Number(b.main_inflow) || 0) - (Number(a.main_inflow) || 0))
      .slice(0, 3);

    const divergence = [...todayData]
      .filter(s => (Number(s.change_pct) || 0) > 1.0 && (Number(s.main_inflow) || 0) < 0)
      .sort((a, b) => (Number(b.change_pct) || 0) - (Number(a.change_pct) || 0))
      .slice(0, 3);

    const weakening = [...todayData]
      .filter(s => {
        const prev = yesterdayMap[s.code];
        return prev !== undefined && prev >= 1.0 && (Number(s.change_pct) || 0) < -0.3;
      })
      .sort((a, b) => (Number(a.change_pct) || 0) - (Number(b.change_pct) || 0))
      .slice(0, 3);

    const suggestions = [];
    if (mainAttack.length > 0) {
      suggestions.push({
        action: "资金主攻",
        target: mainAttack.map(s => s.name).join("、"),
        reason: mainAttack
          .map(s => `${s.name}(+${Number(s.change_pct).toFixed(2)}% / 主力+${(Number(s.main_inflow) / 1e4).toFixed(1)}亿)`)
          .join("，") + "，量价与主力资金同向共振",
        priority: "high"
      });
    }

    if (rotation.length > 0) {
      suggestions.push({
        action: "轮动试探",
        target: rotation.map(s => s.name).join("、"),
        reason: "前日回调今日转涨且主力净流入，具备低位轮动承接特征",
        priority: "medium"
      });
    }

    if (divergence.length > 0) {
      suggestions.push({
        action: "量价背离",
        target: divergence.map(s => s.name).join("、"),
        reason: divergence
          .map(s => `${s.name}(+${Number(s.change_pct).toFixed(2)}% / 主力${(Number(s.main_inflow) / 1e4).toFixed(1)}亿)`)
          .join("，") + "，涨幅居前但主力净流出，防短线兑现勿盲目追高",
        priority: "high"
      });
    }

    if (weakening.length > 0) {
      suggestions.push({
        action: "动能衰减",
        target: weakening.map(s => s.name).join("、"),
        reason: "前日强势今日明显回落，短线动量转弱注意控制回撤",
        priority: "medium"
      });
    }

    // 4. 渐进式仓位策略 & 摘要
    let positionAdvice;
    if (score >= 70) {
      const focusNames = (mainAttack.length ? mainAttack : top3).slice(0, 2).map(s => s.name).join("、");
      positionAdvice = `建议维持 6-7 成仓位（温度 ${score}/100）。市场广度与资金共振较强，可围绕主力净流入方向（${focusNames}）适度积极，红利底仓打底。`;
    } else if (score >= 55) {
      positionAdvice = `建议维持 5-6 成仓位（温度 ${score}/100）。结构性轮动为主，采取哑铃配置：一端跟踪主力净流入主攻板块，一端保留高股息/宽基 ETF 底仓。`;
    } else if (score >= 40) {
      positionAdvice = `建议维持 4-5 成仓位（温度 ${score}/100）。多空分歧且资金承接有限，不追高、等放量回踩确认信号后再择机加仓。`;
    } else {
      positionAdvice = `建议降至 3-4 成仓位（温度 ${score}/100）。多数行业走弱且主力资金偏谨慎，以防御控回撤为主，优先高股息（银行/公用事业）及宽基观望。`;
    }

    const inflowSign = totalMainInflowYi >= 0 ? "+" : "";
    const medianSign = medianChange >= 0 ? "+" : "";
    const summary = `市场温度 ${score}/100：申万31行业中 ${upCount}/${totalCount} 个上涨（中位数 ${medianSign}${medianChange.toFixed(2)}%），全市场行业主力净${totalMainInflowYi >= 0 ? "流入" : "流出"} ${inflowSign}${totalMainInflowYi.toFixed(1)} 亿；${etfSignal.label}（${etfSignal.desc}）。`;

    const tTodayB = todayFlow?.total ? parseFloat(todayFlow.total) / 1e8 : null;

    return jsonResponse({
      success: true,
      fetchedAt: new Date().toISOString(),
      data: {
        score,
        summary,
        etfSignal,
        breadth: {
          upCount,
          totalCount,
          upRatio: +upRatio.toFixed(2),
          medianChange: +medianChange.toFixed(2),
          totalMainInflowYi: +totalMainInflowYi.toFixed(2)
        },
        compareDates: { latest: latestDate, prev: prevDate, flowDate: latestFlowDate },
        northFlow: tTodayB !== null ? { today: { total: +tTodayB.toFixed(2) } } : null,
        sectors: {
          topGainers: top3.map(s => ({ name: s.name, changePct: s.change_pct })),
          topLosers: bottom3.map(s => ({ name: s.name, changePct: s.change_pct })),
          strengthening: rotation.map(s => ({ name: s.name, changePct: s.change_pct })),
          weakening: weakening.map(s => ({ name: s.name, changePct: s.change_pct }))
        },
        suggestions,
        positionAdvice
      }
    }, 200, 60);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

// ============================================================
// 数据快照（供外部 Agent / 定时报告 fetch）
// ============================================================
export async function handleDataSnapshot(env, url) {
  if (!env?.DB) {
    return jsonResponse({ success: false, error: "D1 未绑定" }, 500, 0);
  }

  const days = clampDays(url.searchParams.get("days"), 5, 1, 60);
  const cutoffDate = getBeijingDate(-days);

  try {
    const [flowRows, sectorRows] = await Promise.all([
      env.DB.prepare(
        `SELECT nf.date, nf.total as day_total, agg.ticks
         FROM north_flow nf
         INNER JOIN (
           SELECT date, MAX(timestamp) as max_ts, COUNT(*) as ticks
           FROM north_flow
           WHERE date >= ?
           GROUP BY date
         ) agg ON nf.date = agg.date AND nf.timestamp = agg.max_ts
         ORDER BY nf.date DESC`
      ).bind(cutoffDate).all(),
      env.DB.prepare(
        `SELECT date, code, name, change_pct
         FROM sector_quote
         WHERE date >= ?
         ORDER BY date DESC, change_pct DESC`
      ).bind(cutoffDate).all()
    ]);

    const sectorByDate = {};
    for (const r of sectorRows?.results || []) {
      if (!sectorByDate[r.date]) sectorByDate[r.date] = [];
      sectorByDate[r.date].push({ code: r.code, name: r.name, changePct: r.change_pct });
    }

    const dates = Object.keys(sectorByDate).sort().reverse();
    const latestDate = dates[0] || "";
    const prevDate = dates[1] || "";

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
        northFlow: (flowRows?.results || []).map(r => ({
          date: r.date,
          total: +(parseFloat(r.day_total) / 1e8).toFixed(2),
          ticks: r.ticks
        })),
        sectors: {
          latest: sectorByDate[latestDate] || [],
          byDate: sectorByDate,
          comparison: comparison.slice(0, 8)
        }
      }
    }, 200, 30);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}
