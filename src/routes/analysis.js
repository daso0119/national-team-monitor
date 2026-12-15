import { clampDays, getBeijingDate, jsonResponse } from "../utils.js";

// ============================================================
// AI 操作推断（基于 D1 最近两个有数据的交易日，自动适配周末与节假日）
// ============================================================
export async function handleAISuggestion(env) {
  if (!env?.DB) {
    return jsonResponse({ success: false, error: "D1 未绑定，无法生成建议" }, 500, 0);
  }

  try {
    // 查找最近两个有数据的行业交易日
    const latestSectorRow = await env.DB.prepare(
      "SELECT MAX(date) as d FROM sector_quote"
    ).first();
    const latestDate = latestSectorRow?.d || null;

    const prevSectorRow = latestDate
      ? await env.DB.prepare("SELECT MAX(date) as d FROM sector_quote WHERE date < ?").bind(latestDate).first()
      : null;
    const prevDate = prevSectorRow?.d || null;

    // 北向资金：取最近两个有数据日期的最后一条记录（分钟线本身为当日累计净流入，禁止 SUM）
    const latestFlowDateRow = await env.DB.prepare(
      "SELECT MAX(date) as d FROM north_flow"
    ).first();
    const latestFlowDate = latestFlowDateRow?.d || null;
    const prevFlowDateRow = latestFlowDate
      ? await env.DB.prepare("SELECT MAX(date) as d FROM north_flow WHERE date < ?").bind(latestFlowDate).first()
      : null;
    const prevFlowDate = prevFlowDateRow?.d || null;

    const [todayFlow, yesterdayFlow, todaySectors, yesterdaySectors] = await Promise.all([
      latestFlowDate
        ? env.DB.prepare("SELECT total FROM north_flow WHERE date = ? ORDER BY timestamp DESC LIMIT 1").bind(latestFlowDate).first()
        : Promise.resolve(null),
      prevFlowDate
        ? env.DB.prepare("SELECT total FROM north_flow WHERE date = ? ORDER BY timestamp DESC LIMIT 1").bind(prevFlowDate).first()
        : Promise.resolve(null),
      latestDate
        ? env.DB.prepare("SELECT code, name, change_pct FROM sector_quote WHERE date = ? ORDER BY change_pct DESC").bind(latestDate).all()
        : Promise.resolve({ results: [] }),
      prevDate
        ? env.DB.prepare("SELECT code, name, change_pct FROM sector_quote WHERE date = ? ORDER BY change_pct DESC").bind(prevDate).all()
        : Promise.resolve({ results: [] })
    ]);

    const tTodayB = todayFlow?.total ? parseFloat(todayFlow.total) / 1e8 : 0;
    const tYesterdayB = yesterdayFlow?.total ? parseFloat(yesterdayFlow.total) / 1e8 : 0;

    const todayData = todaySectors?.results || [];
    const yesterdayData = yesterdaySectors?.results || [];

    if (todayData.length === 0 && !latestFlowDate) {
      return jsonResponse({ success: false, error: "D1 尚无历史行情数据，请先在交易时段访问或触发定时采集" }, 200, 30);
    }

    const yesterdayMap = {};
    yesterdayData.forEach(s => { yesterdayMap[s.code] = s.change_pct; });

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

    const suggestions = [];
    let summary = "";

    if (tTodayB > 30) {
      summary += `北向资金大幅净流入 ${tTodayB.toFixed(1)} 亿，外资积极做多；`;
      summary += tYesterdayB < 0 ? "较上个交易日由负转正，情绪逆转信号。" : "较上个交易日持续流入。";
    } else if (tTodayB > 0) {
      summary += `北向资金小幅净流入 ${tTodayB.toFixed(1)} 亿，外资温和偏多；`;
    } else if (tTodayB < -30) {
      summary += `北向资金大幅净流出 ${Math.abs(tTodayB).toFixed(1)} 亿，外资离场信号；`;
    } else if (tTodayB < 0) {
      summary += `北向资金小幅净流出 ${Math.abs(tTodayB).toFixed(1)} 亿，外资轻度谨慎；`;
    } else {
      summary += "最新交易日北向资金几近持平，外资观望；";
    }

    if (top3.length > 0) {
      const topNames = top3.map(s => `${s.name} ${s.change_pct > 0 ? "+" : ""}${s.change_pct.toFixed(2)}%`).join("、");
      summary += `行业方面，${topNames} 领涨。`;
    }

    for (const s of top3) {
      if (s.change_pct > 1.5) {
        const prev = yesterdayMap[s.code];
        if (prev !== undefined && prev > 0) {
          suggestions.push({
            action: "加仓",
            target: s.name,
            reason: `连续2日领涨（前日+${prev.toFixed(2)}%，最新+${s.change_pct.toFixed(2)}%），趋势确认`,
            priority: "high"
          });
        } else {
          suggestions.push({
            action: "关注",
            target: s.name,
            reason: `最新领涨 +${s.change_pct.toFixed(2)}%，若次日延续可加仓`,
            priority: "medium"
          });
        }
      }
    }

    if (strengthening.length > 0) {
      suggestions.push({
        action: "关注",
        target: strengthening.slice(0, 4).map(s => s.name).join("、"),
        reason: "前日下跌最新转涨，可能出现板块轮动机会",
        priority: "medium"
      });
    }

    if (weakening.length > 0) {
      suggestions.push({
        action: "减仓",
        target: weakening.slice(0, 4).map(s => s.name).join("、"),
        reason: "前日强势最新转弱，短期动能衰减，建议减仓观望",
        priority: "high"
      });
    }

    const upCount = todayData.filter(s => s.change_pct > 0).length;
    const upRatio = todayData.length > 0 ? upCount / todayData.length : 0;
    let positionAdvice;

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
        compareDates: { latest: latestDate, prev: prevDate, flowDate: latestFlowDate },
        northFlow: {
          today: { total: tTodayB, trend: tTodayB >= 0 ? "流入" : "流出" },
          yesterday: { total: tYesterdayB },
          note: prevDate ? null : "仅单日历史数据，暂无法进行跨日趋势对比"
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
