const REFRESH_INTERVAL = 60000;
const WATCH_STORAGE_KEY = "ntm_watchlist";
const FUND_STORAGE_KEY = "ntm_fund_watchlist";
const PF_STORAGE_KEY = "ntm_fund_portfolio";
const SCAN_TOKEN_KEY = "ntm_scan_token";

let northChart = null;
let biBarChart = null;
let sectorDataCache = [];
let sectorSortKey = "changePct";
let lastRefreshAt = 0;
let isRefreshing = false;

let scanResultData = [];
const scanConfirmedSet = new Set();
const scanIgnoredSet = new Set();

const SUB_SECTORS = {
  "电子": "半导体、元件、消费电子、光学光电子、电子化学品",
  "医药生物": "化学制药、中药、生物制品、医疗器械、医疗服务",
  "电力设备": "光伏设备、风电设备、电池、电网设备",
  "计算机": "软件开发、IT服务、计算机设备",
  "食品饮料": "白酒、调味品、乳制品、休闲食品",
  "汽车": "乘用车、商用车、汽车零部件",
  "机械设备": "通用设备、专用设备、自动化设备、轨交设备",
  "基础化工": "化学原料、化学制品、农化制品",
  "有色金属": "工业金属、能源金属、贵金属、小金属",
  "国防军工": "航空装备、航天装备、地面兵装、军工电子",
  "非银金融": "证券、保险、多元金融",
  "银行": "国有大行、股份行、城商行、农商行",
  "房地产": "房地产开发、房地产服务",
  "建筑装饰": "房屋建设、基建工程、专业工程",
  "交通运输": "航空运输、航运、铁路公路、物流",
  "公用事业": "电力、燃气、水务",
  "煤炭": "动力煤、焦煤、焦炭",
  "石油石化": "油气开采、油服工程、炼化化工",
  "钢铁": "普钢、特钢、冶钢原料",
  "通信": "通信服务、通信设备",
  "传媒": "游戏、广告营销、影视院线、出版",
  "社会服务": "旅游及景区、酒店餐饮、教育",
  "商贸零售": "百货、超市、电商、贸易",
  "纺织服饰": "品牌服饰、纺织制造、饰品",
  "轻工制造": "造纸、包装印刷、家居用品、文娱用品",
  "家用电器": "白电、黑电、小家电、家电零部件",
  "农林牧渔": "种植业、养殖业、饲料、农产品加工",
  "美容护理": "化妆品、医美、个护用品",
  "建筑材料": "水泥、玻璃玻纤、装修建材",
  "环保": "环保设备、固废治理、水务治理",
  "综合": "综合类"
};

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = String(text ?? "");
  return div.innerHTML;
}

function fmtPctSpan(v) {
  if (v == null || Number.isNaN(Number(v))) return "-";
  const n = Number(v);
  const s = n >= 0 ? "+" : "";
  return `<span class="${n >= 0 ? "up" : "down"}">${s}${n.toFixed(2)}%</span>`;
}

function fmtFetchedTime(iso) {
  return iso ? `数据时间: ${new Date(iso).toLocaleTimeString("zh-CN", { hour12: false })}` : "";
}

function toTencentStockCode(rawCode) {
  const code = String(rawCode || "").trim();
  if (code.length === 5) return `hk${code}`;
  if (code.startsWith("6")) return `sh${code}`;
  if (/^[489]/.test(code)) return `bj${code}`;
  return `sz${code}`;
}

function readStorageList(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStorageList(key, list) {
  localStorage.setItem(key, JSON.stringify(list));
}

// ============================================================
// 北向资金实时
// ============================================================
async function loadNorthFlow() {
  try {
    const resp = await fetch("/api/north-flow/realtime");
    const json = await resp.json();
    const container = document.getElementById("northSummary");
    if (!json.success || !json.data || json.data.length === 0) {
      container.innerHTML = `<div class="empty-center">${escapeHtml(json.error || "非交易时段暂无北向资金数据")}</div>`;
      if (northChart) { northChart.destroy(); northChart = null; }
      document.getElementById("northTime").textContent = "";
      return;
    }

    const data = json.data;
    const labels = data.map(d => d.time);
    const totals = data.map(d => d.total / 1e8);
    const s = json.summary;
    const sgtMissing = s.sz == null || json.sgtAvailable === false;
    const szHtml = sgtMissing
      ? `<div class="value" style="color:var(--text2)">暂缺</div>`
      : `<div class="value ${s.sz >= 0 ? "up" : "down"}">${(s.sz / 1e8).toFixed(2)} 亿</div>`;
    container.innerHTML = `
      <div class="summary-item"><div class="label">沪股通</div><div class="value ${s.sh >= 0 ? "up" : "down"}">${(s.sh / 1e8).toFixed(2)} 亿</div></div>
      <div class="summary-item"><div class="label">深股通</div>${szHtml}</div>
      <div class="summary-item"><div class="label">合计净流入</div><div class="value ${s.total >= 0 ? "up" : "down"}">${(s.total / 1e8).toFixed(2)} 亿</div></div>`;
    const baseTime = fmtFetchedTime(json.fetchedAt);
    document.getElementById("northTime").textContent = sgtMissing
      ? `${baseTime}${baseTime ? " · " : ""}上游深股通盘中暂缺，仅展示沪股通`
      : baseTime;

    if (typeof Chart === "undefined") return;
    const ctx = document.getElementById("northChart").getContext("2d");
    if (northChart) northChart.destroy();
    const gradient = ctx.createLinearGradient(0, 0, 0, 240);
    gradient.addColorStop(0, "rgba(239,83,80,0.25)");
    gradient.addColorStop(1, "rgba(239,83,80,0)");
    northChart = new Chart(ctx, {
      type: "line",
      data: {
        labels,
        datasets: [{
          label: sgtMissing ? "沪股通净流入（亿元）" : "北向净流入（亿元）",
          data: totals,
          borderColor: "#ef5350",
          backgroundColor: gradient,
          fill: true,
          tension: 0.3,
          pointRadius: 0,
          borderWidth: 2
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { intersect: false, mode: "index" },
        plugins: {
          legend: { display: true, labels: { color: "#8888aa", font: { size: 10 } } },
          tooltip: {
            backgroundColor: "#1a1d28",
            titleColor: "#e0e0e0",
            bodyColor: "#e0e0e0",
            borderColor: "#2a2d3a",
            borderWidth: 1,
            callbacks: {
              title: items => items[0]?.label || "",
              label: c => `${c.dataset.label}: ${Number(c.raw).toFixed(2)} 亿`
            }
          }
        },
        scales: {
          x: { ticks: { color: "#666", font: { size: 9 }, maxTicksLimit: 12 }, grid: { color: "rgba(255,255,255,0.04)" } },
          y: { ticks: { color: "#666", font: { size: 9 }, callback: v => Number(v).toFixed(0) }, grid: { color: "rgba(255,255,255,0.04)" } }
        }
      }
    });
  } catch (e) {
    console.error("loadNorthFlow", e);
  }
}

// ============================================================
// 行业板块（单次请求驱动：行业表 + 热力图 + 资金流向条形图）
// ============================================================
async function loadSectorSuite() {
  try {
    const resp = await fetch("/api/sector/quote");
    const json = await resp.json();
    const tbody = document.getElementById("sectorQuoteBody");
    if (!json.success || !Array.isArray(json.data)) {
      tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">${escapeHtml(json.error || "行业数据加载失败")}</td></tr>`;
      renderHeatmap([]);
      return;
    }

    sectorDataCache = json.data;
    const tStr = fmtFetchedTime(json.fetchedAt);
    document.getElementById("sectorQuoteTime").textContent = tStr;
    document.getElementById("heatmapTime").textContent = tStr;
    document.getElementById("biBarTime").textContent = tStr;

    renderSectorTable();
    renderHeatmap(sectorDataCache);
    renderBiBarChart(sectorDataCache);
  } catch (e) {
    console.error("loadSectorSuite", e);
  }
}

function renderSectorTable() {
  const tbody = document.getElementById("sectorQuoteBody");
  if (!sectorDataCache.length) return;
  const sorted = [...sectorDataCache].sort((a, b) => (b[sectorSortKey] || 0) - (a[sectorSortKey] || 0));

  tbody.innerHTML = sorted.map((item, i) => {
    const yi = item.mainInflow != null ? (item.mainInflow / 1e4).toFixed(2) : "-";
    const ic = item.mainInflow >= 0 ? "up" : "down";
    const turnoverYi = item.turnover != null ? (item.turnover / 1e4).toFixed(1) : "-";
    const lead = item.leadStock
      ? `${escapeHtml(item.leadStock.name)} <span class="${item.leadStock.changePct >= 0 ? "up" : "down"}" style="font-size:9px">${item.leadStock.changePct > 0 ? "+" : ""}${item.leadStock.changePct.toFixed(2)}%</span>`
      : "-";
    const subs = SUB_SECTORS[item.name] || "";
    return `<tr>
      <td style="color:var(--text2);font-size:10px">${i + 1}</td>
      <td style="font-weight:500" title="${escapeHtml(subs)}">${escapeHtml(item.name)}</td>
      <td>${fmtPctSpan(item.changePct)}</td>
      <td>${fmtPctSpan(item.changeD5)}</td>
      <td>${fmtPctSpan(item.changeD20)}</td>
      <td>${fmtPctSpan(item.changeYtd)}</td>
      <td class="${ic}">${yi}</td>
      <td style="color:var(--text2)">${turnoverYi}</td>
      <td style="font-size:10px">${lead}</td>
    </tr>`;
  }).join("");
}

function renderHeatmap(data) {
  const grid = document.getElementById("heatmapGrid");
  if (!data || !data.length) {
    grid.innerHTML = '<div class="empty-center" style="grid-column:1/-1">暂无热力图数据</div>';
    return;
  }
  grid.innerHTML = data.map(s => {
    const pct = s.changePct || 0;
    const ratio = Math.min(Math.abs(pct) / 5, 1);
    let bg, textColor, border;
    if (pct >= 0) {
      const r = 239, g = Math.round(83 - ratio * 45), b = Math.round(80 - ratio * 45);
      bg = `rgba(${r},${g},${b},${0.16 + ratio * 0.65})`;
      textColor = `rgb(${r},${g},${b})`;
      border = `rgba(${r},${g},${b},0.48)`;
    } else {
      const r = Math.round(38 - ratio * 18), g = Math.round(166 - ratio * 28), b = Math.round(154 - ratio * 28);
      bg = `rgba(${r},${g},${b},${0.16 + ratio * 0.65})`;
      textColor = `rgb(${r},${g},${b})`;
      border = `rgba(${r},${g},${b},0.48)`;
    }
    const flow = s.mainInflow != null ? (s.mainInflow / 1e4).toFixed(1) : "0.0";
    return `<div class="heatmap-cell" style="background:${bg};border-color:${border}" title="${escapeHtml(s.name)}: ${pct > 0 ? "+" : ""}${pct.toFixed(2)}% | 主力净流入: ${flow}亿">
      <span class="hm-name">${escapeHtml(s.name)}</span>
      <span class="hm-pct" style="color:${textColor}">${pct > 0 ? "+" : ""}${pct.toFixed(2)}%</span>
    </div>`;
  }).join("");
}

function renderBiBarChart(data) {
  const canvas = document.getElementById("biBarChart");
  if (!canvas || typeof Chart === "undefined") return;
  const ctx = canvas.getContext("2d");
  if (biBarChart) biBarChart.destroy();

  const sorted = [...data].sort((a, b) => b.mainInflow - a.mainInflow);
  const labels = sorted.map(s => s.name);
  const values = sorted.map(s => (s.mainInflow || 0) / 1e4);

  biBarChart = new Chart(ctx, {
    type: "bar",
    data: {
      labels,
      datasets: [{
        label: "主力净流入（亿元）",
        data: values,
        backgroundColor: values.map(v => v >= 0 ? "rgba(239,83,80,0.75)" : "rgba(38,166,154,0.75)"),
        borderColor: values.map(v => v >= 0 ? "rgba(239,83,80,1)" : "rgba(38,166,154,1)"),
        borderWidth: 1,
        borderRadius: 3
      }]
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: "#1a1d28",
          titleColor: "#e0e0e0",
          bodyColor: "#e0e0e0",
          borderColor: "#2a2d3a",
          borderWidth: 1,
          callbacks: { label: c => `主力净流入: ${c.raw > 0 ? "+" : ""}${Number(c.raw).toFixed(2)} 亿元` }
        }
      },
      scales: {
        x: { grid: { color: "rgba(255,255,255,0.04)" }, ticks: { color: "#8888aa", font: { size: 10 }, callback: v => `${Number(v).toFixed(0)}亿` } },
        y: { grid: { display: false }, ticks: { color: "#e0e0e0", font: { size: 10 } } }
      }
    }
  });
}

// ============================================================
// 核心 ETF & 量能异动
// ============================================================
async function loadETFList() {
  try {
    const resp = await fetch("/api/etf/list");
    const json = await resp.json();
    const tbody = document.getElementById("etfTable");
    if (!json.success || !Array.isArray(json.data)) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">${escapeHtml(json.error || "数据加载失败")}</td></tr>`;
      return;
    }
    tbody.innerHTML = json.data.map(item => {
      const cc = item.changePct >= 0 ? "up" : "down";
      const signal = item.changePct > 1
        ? '<span class="badge badge-large">放量/强势</span>'
        : item.changePct < -1
          ? '<span class="badge badge-buy">回踩关注</span>'
          : '<span class="badge badge-neutral">—</span>';
      return `<tr>
        <td class="mono" style="color:var(--blue)">${escapeHtml(item.code)}</td>
        <td>${escapeHtml(item.name)}</td>
        <td>${Number(item.price).toFixed(3)}</td>
        <td class="${cc}">${item.changePct > 0 ? "+" : ""}${Number(item.changePct).toFixed(2)}%</td>
        <td style="color:var(--text2)">${Number(item.turnover || 0).toFixed(2)}</td>
        <td>${signal}</td>
      </tr>`;
    }).join("");
    document.getElementById("etfTime").textContent = fmtFetchedTime(json.fetchedAt);
  } catch (e) {
    console.error("loadETFList", e);
  }
}

async function loadETFVolumeHistory() {
  const tbody = document.getElementById("etfVolBody");
  try {
    const resp = await fetch("/api/etf/history?days=5&codes=sh510300,sh510050,sz159919,sh510500");
    const json = await resp.json();
    if (!json.success || !Array.isArray(json.data)) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">${escapeHtml(json.error || "暂无ETF量能数据")}</td></tr>`;
      return;
    }

    const etfNames = {
      sh510300: "沪深300ETF",
      sh510050: "上证50ETF",
      sz159919: "沪深300ETF(深)",
      sh510500: "中证500ETF"
    };
    const allDateSet = new Set();
    const etfData = {};

    json.data.forEach(item => {
      const code = item.code;
      etfData[code] = { name: etfNames[code] || code, rows: {} };
      (item.history || []).forEach(h => {
        if (h.date) {
          etfData[code].rows[h.date] = Number(h.volume || 0);
          allDateSet.add(h.date);
        }
      });
    });

    const allDates = [...allDateSet].sort().slice(-5);
    const codes = Object.keys(etfData);
    if (codes.length === 0 || allDates.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">暂无历史成交额数据（收盘后由 Cron 或访问自动积累）</td></tr>`;
      return;
    }

    // 动态更新表头日期
    const headEl = document.getElementById("etfVolHead");
    if (headEl) {
      headEl.innerHTML = `<th>代码</th><th>名称</th>${allDates.map(d => `<th>${escapeHtml(d.slice(5))}</th>`).join("")}<th>异动比率</th>`;
    }

    tbody.innerHTML = codes.map(code => {
      const etf = etfData[code];
      const vals = allDates.map(d => etf.rows[d] ?? null);
      const todayVal = vals[vals.length - 1];
      const validVals = vals.filter(v => v != null);
      const avg = validVals.length > 0 ? validVals.reduce((a, b) => a + b, 0) / validVals.length : 0;
      const ratio = avg > 0 ? (todayVal ?? 0) / avg : 0;
      let ratioClass = "";
      if (ratio > 3.0) ratioClass = "etf-vol-highlight-red";
      else if (ratio > 2.0) ratioClass = "etf-vol-highlight-yellow";

      const valCells = allDates.map(d => {
        const v = etf.rows[d];
        return `<td>${v != null ? v.toFixed(2) : "-"}</td>`;
      }).join("");

      return `<tr>
        <td class="mono" style="color:var(--blue)">${escapeHtml(code)}</td>
        <td>${escapeHtml(etf.name)}</td>
        ${valCells}
        <td><span class="etf-vol-ratio-cell ${ratioClass}">${ratio.toFixed(2)}x</span></td>
      </tr>`;
    }).join("");

    document.getElementById("etfVolTime").textContent = fmtFetchedTime(json.fetchedAt);
    try {
      drawETFVolChart(allDates, etfData, codes);
    } catch (err) {
      console.error("drawETFVolChart", err);
    }
  } catch (e) {
    console.error("loadETFVolumeHistory", e);
    tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">加载失败</td></tr>`;
  }
}

function drawETFVolChart(dates, etfData, codes) {
  const canvas = document.getElementById("etfVolChart");
  if (!canvas) return;
  const container = canvas.parentElement;
  const dpr = window.devicePixelRatio || 1;
  const rect = container.getBoundingClientRect();
  const W = rect.width;
  const H = rect.height || 220;
  if (W < 10 || H < 10 || dates.length === 0) return;

  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(dpr, dpr);

  ctx.fillStyle = "#1a1d28";
  ctx.fillRect(0, 0, W, H);

  const padding = { top: 30, right: 16, bottom: 34, left: 46 };
  const chartW = W - padding.left - padding.right;
  const chartH = H - padding.top - padding.bottom;
  const n = dates.length;

  const allVals = [];
  codes.forEach(code => {
    dates.forEach(d => {
      const v = etfData[code].rows[d];
      if (v != null) allVals.push(v);
    });
  });
  if (allVals.length === 0) return;
  const maxVal = Math.max(...allVals, 1) * 1.15;
  const valToY = v => padding.top + chartH - (v / maxVal) * chartH;

  ctx.strokeStyle = "rgba(255,255,255,0.05)";
  ctx.lineWidth = 1;
  ctx.font = "9px -apple-system, sans-serif";
  ctx.fillStyle = "#666";
  ctx.textAlign = "right";
  for (let i = 0; i <= 5; i++) {
    const y = padding.top + (chartH / 5) * i;
    const val = maxVal - (maxVal / 5) * i;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(W - padding.right, y);
    ctx.stroke();
    ctx.fillText(val.toFixed(0), padding.left - 6, y + 3);
  }

  const groupW = chartW / n;
  ctx.textAlign = "center";
  ctx.fillStyle = "#666";
  dates.forEach((d, i) => {
    const x = padding.left + groupW * i + groupW / 2;
    ctx.fillText(d.slice(5), x, H - padding.bottom + 15);
  });

  const colors = ["#42a5f5", "#ffd54f", "#26a69a", "#ef5350"];
  const barGroupW = groupW * 0.65;
  const barW = barGroupW / codes.length;
  const barGap = 1.5;

  codes.forEach((code, ci) => {
    ctx.fillStyle = colors[ci % colors.length];
    dates.forEach((d, i) => {
      const v = etfData[code].rows[d];
      if (v == null) return;
      const x = padding.left + groupW * i + (groupW - barGroupW) / 2 + barW * ci + barGap;
      const barWidth = Math.max(barW - barGap * 2, 2);
      const y = valToY(v);
      const barH = padding.top + chartH - y;
      ctx.fillRect(x, y, barWidth, barH);
    });
  });

  let legendX = padding.left;
  ctx.font = "10px -apple-system, sans-serif";
  codes.forEach((code, ci) => {
    ctx.fillStyle = colors[ci % colors.length];
    ctx.fillRect(legendX, 6, 9, 9);
    ctx.fillStyle = "#8888aa";
    ctx.textAlign = "left";
    const name = etfData[code].name;
    ctx.fillText(name, legendX + 13, 14);
    legendX += ctx.measureText(name).width + 24;
  });
}

// ============================================================
// 概念赛道 涨前20 / 跌前20
// ============================================================
async function loadConceptSplit() {
  try {
    const resp = await fetch("/api/sector/gn");
    const json = await resp.json();
    const infoMsg = msg => `<tr><td colspan="8" class="empty-cell">${escapeHtml(msg)}</td></tr>`;
    let gainersHTML = infoMsg("暂无数据");
    let losersHTML = infoMsg("暂无数据");
    const timeStr = fmtFetchedTime(json.fetchedAt);

    const renderRow = (item, i) => {
      const yi = item.mainInflow != null ? (item.mainInflow / 1e4).toFixed(2) : "-";
      const ic = item.mainInflow >= 0 ? "up" : "down";
      const lead = item.leadStock
        ? `${escapeHtml(item.leadStock.name)} <span class="${item.leadStock.changePct >= 0 ? "up" : "down"}" style="font-size:9px">${item.leadStock.changePct > 0 ? "+" : ""}${item.leadStock.changePct.toFixed(2)}%</span>`
        : "-";
      return `<tr>
        <td style="color:var(--text2);font-size:10px">${i + 1}</td>
        <td style="font-weight:500">${escapeHtml(item.name)}</td>
        <td>${fmtPctSpan(item.changePct)}</td>
        <td>${fmtPctSpan(item.changeD5)}</td>
        <td>${fmtPctSpan(item.changeD20)}</td>
        <td>${fmtPctSpan(item.changeYtd)}</td>
        <td class="${ic}">${yi}</td>
        <td style="font-size:10px">${lead}</td>
      </tr>`;
    };

    if (json.success && Array.isArray(json.data) && json.data.length > 0) {
      const d = json.data;
      const gainers = d.filter(x => x.changePct > 0).slice(0, 20);
      const losers = d.filter(x => x.changePct < 0).reverse().slice(0, 20);
      if (gainers.length > 0) gainersHTML = gainers.map(renderRow).join("");
      else if (losers.length > 0) gainersHTML = infoMsg("今日全线飘绿，无上涨赛道");

      if (losers.length > 0) losersHTML = losers.map(renderRow).join("");
      else if (gainers.length > 0) {
        const small = d.filter(x => x.changePct > 0).reverse().slice(0, 20);
        losersHTML = small.map(renderRow).join("") +
          `<tr><td colspan="8" style="text-align:center;color:var(--gold);padding:5px;font-size:10px">今日全线飘红，以上为涨幅最小板块</td></tr>`;
      }
    } else if (!json.success) {
      const err = infoMsg(json.error || "数据加载失败");
      gainersHTML = err;
      losersHTML = err;
    }

    document.getElementById("gainersBody").innerHTML = gainersHTML;
    document.getElementById("losersBody").innerHTML = losersHTML;
    document.getElementById("gainersTime").textContent = timeStr;
    document.getElementById("losersTime").textContent = timeStr;
  } catch (e) {
    console.error("loadConceptSplit", e);
  }
}

// ============================================================
// 操作推断
// ============================================================
async function loadAISuggestion() {
  const container = document.getElementById("aiSuggestion");
  try {
    const resp = await fetch("/api/ai/suggestion");
    const json = await resp.json();
    if (!json.success) {
      container.innerHTML = `<div class="empty-center">${escapeHtml(json.error || "暂无数据")}</div>`;
      return;
    }
    const d = json.data;
    const ac = {
      "资金主攻": "#ef5350",
      "轮动试探": "#42a5f5",
      "量价背离": "#ffd54f",
      "动能衰减": "#26a69a"
    };
    const etfColors = {
      strong: "var(--red)",
      mild: "var(--gold)",
      caution: "var(--green)",
      neutral: "var(--text2)",
      pending: "var(--text2)"
    };
    const score = Number(d.score ?? 50);
    const scoreColor = score >= 65 ? "var(--red)" : score <= 40 ? "var(--green)" : "var(--gold)";
    const b = d.breadth || {};
    const inflowYi = Number(b.totalMainInflowYi || 0);
    const etfSig = d.etfSignal || { level: "pending", label: "—" };

    let html = `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:10px">
      <div class="fund-detail-item"><div class="fd-label">市场温度</div><div class="fd-value" style="color:${scoreColor}">${score}/100</div></div>
      <div class="fund-detail-item"><div class="fd-label">国家队ETF</div><div class="fd-value" style="font-size:12px;color:${etfColors[etfSig.level] || "var(--text)"}">${escapeHtml(etfSig.label)}</div></div>
      <div class="fund-detail-item"><div class="fd-label">行业上涨</div><div class="fd-value">${escapeHtml(String(b.upCount ?? "-"))}/${escapeHtml(String(b.totalCount ?? "-"))}</div></div>
      <div class="fund-detail-item"><div class="fd-label">行业主力</div><div class="fd-value ${inflowYi >= 0 ? "up" : "down"}">${inflowYi >= 0 ? "+" : ""}${inflowYi.toFixed(0)}亿</div></div>
    </div>`;

    html += `<div style="line-height:1.65;margin-bottom:10px;color:#ccc;font-size:12px">${escapeHtml(d.summary)}</div>`;

    if (Array.isArray(d.suggestions) && d.suggestions.length > 0) {
      html += `<div style="margin-bottom:6px;font-size:11px;color:var(--text2);font-weight:600">多维信号</div>`;
      d.suggestions.forEach(s => {
        html += `<div style="display:flex;align-items:flex-start;gap:8px;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.05);font-size:12px">
          <span style="color:${ac[s.action] || "#888"};font-weight:600;min-width:52px;white-space:nowrap">${escapeHtml(s.action)}</span>
          <span style="color:#ddd;flex:1"><strong>${escapeHtml(s.target)}</strong><br><span style="color:var(--text2);font-size:11px">${escapeHtml(s.reason)}</span></span>
        </div>`;
      });
    }

    html += `<div style="margin-top:10px;padding:10px;background:rgba(255,152,0,0.06);border:1px solid rgba(255,152,0,0.18);border-radius:6px">
      <div style="font-size:11px;color:#ff9800;margin-bottom:3px;font-weight:600">仓位策略</div>
      <div style="font-size:12px;color:#ddd;line-height:1.55">${escapeHtml(d.positionAdvice)}</div>
    </div>`;

    const cmp = d.compareDates?.latest
      ? `对比日: ${escapeHtml(d.compareDates.latest)}${d.compareDates.prev ? ` vs ${escapeHtml(d.compareDates.prev)}` : ""}`
      : "";
    html += `<div style="margin-top:6px;font-size:10px;color:var(--text2)">${cmp}${cmp ? " · " : ""}依据 ETF 量价 / 行业资金共振 / 广度 · 仅供参考</div>`;
    container.innerHTML = html;
  } catch (e) {
    console.error("loadAISuggestion", e);
    container.innerHTML = `<div class="empty-center">分析失败</div>`;
  }
}

// ============================================================
// 自选股票
// ============================================================
function renderWatch() {
  const list = readStorageList(WATCH_STORAGE_KEY);
  const grid = document.getElementById("watchGrid");
  const empty = document.getElementById("watchEmpty");
  if (list.length === 0) {
    grid.innerHTML = "";
    empty.style.display = "";
    return;
  }
  empty.style.display = "none";
  grid.innerHTML = list.map(s => `
    <div class="watch-card" id="wc-${escapeHtml(s.code)}">
      <button type="button" class="close-btn" data-remove-watch="${escapeHtml(s.code)}" aria-label="删除">&times;</button>
      <div class="wc-name">${escapeHtml(s.name)} <span class="mono" style="font-size:10px;color:var(--text2)">${escapeHtml(s.code)}</span></div>
      <div class="wc-price">--</div>
      <div class="wc-change">加载中...</div>
      <div class="wc-info"></div>
    </div>
  `).join("");
}

function addToWatch(code, name, type) {
  const list = readStorageList(WATCH_STORAGE_KEY);
  if (list.some(s => s.code === code)) return;
  list.push({ code, name, type });
  writeStorageList(WATCH_STORAGE_KEY, list);
  renderWatch();
  loadWatchQuotes();
}

function removeFromWatch(code) {
  const list = readStorageList(WATCH_STORAGE_KEY).filter(s => s.code !== code);
  writeStorageList(WATCH_STORAGE_KEY, list);
  renderWatch();
  if (list.length > 0) loadWatchQuotes();
}

async function loadWatchQuotes() {
  const list = readStorageList(WATCH_STORAGE_KEY);
  if (list.length === 0) return;
  const codes = list.map(s => s.code).join(",");
  try {
    const resp = await fetch(`/api/stock/quote?codes=${encodeURIComponent(codes)}`);
    const json = await resp.json();
    if (!json.success || !Array.isArray(json.data)) return;

    const results = new Map(json.data.map(item => [item.code, item]));
    list.forEach(s => {
      const card = document.getElementById(`wc-${s.code}`);
      if (!card) return;
      const q = results.get(s.code);
      if (!q) {
        card.querySelector(".wc-price").textContent = "--";
        card.querySelector(".wc-change").textContent = "无数据";
        return;
      }
      const price = Number(q.price) || 0;
      const pct = Number(q.pct) || 0;
      const change = Number(q.change) || 0;
      const color = pct > 0 ? "var(--red)" : pct < 0 ? "var(--green)" : "var(--text)";
      const arrow = pct > 0 ? "↑" : pct < 0 ? "↓" : "→";
      card.querySelector(".wc-price").style.color = color;
      card.querySelector(".wc-price").textContent = price.toFixed(2);
      card.querySelector(".wc-change").innerHTML = `<span style="color:${color}">${arrow} ${change.toFixed(2)} (${pct.toFixed(2)}%)</span>`;

      const vol = Number(q.volume);
      const mktCap = Number(q.marketCap);
      let infoHTML = "";
      if (!Number.isNaN(vol) && vol > 0) {
        infoHTML += `<span>量 ${vol > 1e8 ? (vol / 1e8).toFixed(1) + "亿" : (vol / 1e4).toFixed(0) + "万"}</span>`;
      }
      if (!Number.isNaN(mktCap) && mktCap > 0) {
        infoHTML += `<span>市值 ${mktCap >= 10000 ? (mktCap / 10000).toFixed(2) + "万亿" : mktCap.toFixed(0) + "亿"}</span>`;
      }
      card.querySelector(".wc-info").innerHTML = infoHTML;
    });
  } catch (e) {
    console.error("loadWatchQuotes", e);
  }
}

async function searchStock(q) {
  const dropdown = document.getElementById("searchDropdown");
  try {
    const resp = await fetch(`/api/stock/search?q=${encodeURIComponent(q)}`);
    const json = await resp.json();
    if (!json.success || !Array.isArray(json.data) || json.data.length === 0) {
      dropdown.innerHTML = '<div class="dd-item" style="color:var(--text2);cursor:default">未找到匹配股票</div>';
      dropdown.classList.add("active");
      return;
    }
    const typeLabel = { cn: "A股", hk: "港股", us: "美股" };
    dropdown.innerHTML = json.data.slice(0, 10).map(r => `
      <div class="dd-item" data-add-stock="${escapeHtml(r.code)}" data-name="${escapeHtml(r.name)}" data-type="${escapeHtml(r.type)}">
        <span>${escapeHtml(r.name)}</span>
        <span class="dd-meta">
          <span class="mono">${escapeHtml(r.rawCode)}</span>
          <span class="tag tag-${escapeHtml(r.type)}">${typeLabel[r.type] || "股票"}</span>
        </span>
      </div>
    `).join("");
    dropdown.classList.add("active");
  } catch (e) {
    console.error("searchStock", e);
  }
}

// ============================================================
// 基金自选 + 单基金估值与重仓股透视
// ============================================================
function renderFundCards() {
  const list = readStorageList(FUND_STORAGE_KEY);
  const grid = document.getElementById("fundGrid");
  const empty = document.getElementById("fundEmpty");
  if (list.length === 0) {
    grid.innerHTML = "";
    empty.style.display = "";
    return;
  }
  empty.style.display = "none";
  grid.innerHTML = list.map(f => `
    <div class="fund-card" id="fc-${escapeHtml(f.code)}" data-inspect-fund="${escapeHtml(f.code)}">
      <button type="button" class="close-btn" data-remove-fund="${escapeHtml(f.code)}" aria-label="删除">&times;</button>
      <div class="fc-name">${escapeHtml(f.name)} <span class="mono" style="font-size:10px;color:var(--text2)">${escapeHtml(f.code)}</span></div>
      <div class="fc-nav">--</div>
      <div class="fc-pct">加载中...</div>
      <div class="fc-time"></div>
    </div>
  `).join("");
}

function addFund(code, name) {
  const list = readStorageList(FUND_STORAGE_KEY);
  if (list.some(f => f.code === code)) return;
  list.push({ code, name });
  writeStorageList(FUND_STORAGE_KEY, list);
  renderFundCards();
  loadFundEstimates();
}

function removeFund(code) {
  const list = readStorageList(FUND_STORAGE_KEY).filter(f => f.code !== code);
  writeStorageList(FUND_STORAGE_KEY, list);
  renderFundCards();
  if (list.length > 0) loadFundEstimates();
}

async function loadFundEstimates() {
  const list = readStorageList(FUND_STORAGE_KEY);
  if (list.length === 0) return;
  const codes = list.map(f => f.code).join(",");
  try {
    const resp = await fetch(`/api/fund/estimate?codes=${encodeURIComponent(codes)}`);
    const json = await resp.json();
    if (!json.success || !Array.isArray(json.data)) return;

    json.data.forEach(f => {
      const card = document.getElementById(`fc-${f.code}`);
      if (!card) return;
      const pct = Number(f.estimatedChangePct) || 0;
      const color = pct > 0 ? "var(--red)" : pct < 0 ? "var(--green)" : "var(--text)";
      const arrow = pct > 0 ? "↑" : pct < 0 ? "↓" : "→";
      card.querySelector(".fc-nav").style.color = color;
      card.querySelector(".fc-nav").textContent = Number(f.estimatedNav || 0).toFixed(4);
      card.querySelector(".fc-pct").innerHTML = `<span style="color:${color}">${arrow} ${pct.toFixed(2)}%</span> (净值 ${Number(f.nav || 0).toFixed(4)})`;
      card.querySelector(".fc-time").textContent = `估值: ${f.updateTime || "盘中"} · 净值日 ${f.navDate || "-"}`;
    });
  } catch (e) {
    console.error("loadFundEstimates", e);
  }
}

async function searchFund(q) {
  const dropdown = document.getElementById("fundDropdown");
  try {
    const resp = await fetch(`/api/fund/search?q=${encodeURIComponent(q)}`);
    const json = await resp.json();
    if (!json.success || !Array.isArray(json.data) || json.data.length === 0) {
      dropdown.innerHTML = '<div class="dd-item" style="color:var(--text2);cursor:default">未找到匹配基金</div>';
      dropdown.classList.add("active");
      return;
    }
    dropdown.innerHTML = json.data.slice(0, 12).map(f => `
      <div class="dd-item" data-add-fund="${escapeHtml(f.code)}" data-name="${escapeHtml(f.name)}">
        <span>${escapeHtml(f.name)}</span>
        <span class="dd-meta"><span class="mono">${escapeHtml(f.code)}</span><span>${escapeHtml(f.type || "")}</span></span>
      </div>
    `).join("");
    dropdown.classList.add("active");
  } catch (e) {
    console.error("searchFund", e);
  }
}

async function loadFundEstimateDetail(targetCode) {
  const input = document.getElementById("fundCodeInput");
  if (targetCode) input.value = targetCode;
  const code = input.value.trim() || "025209";
  const container = document.getElementById("fundEstimateContent");
  const holdingsBody = document.getElementById("fundHoldingsBody");

  if (!/^\d{6}$/.test(code)) {
    container.innerHTML = `<div style="color:var(--red);padding:10px">请输入6位有效基金代码</div>`;
    return;
  }

  container.innerHTML = `<div class="empty-center">加载中...</div>`;
  holdingsBody.innerHTML = `<tr><td colspan="4" class="empty-cell">加载中...</td></tr>`;

  try {
    const [estResp, holdResp] = await Promise.all([
      fetch(`/api/fund/estimate?code=${encodeURIComponent(code)}`),
      fetch(`/api/fund/holdings?code=${encodeURIComponent(code)}`)
    ]);
    const estJson = await estResp.json();
    const holdJson = await holdResp.json();

    if (!estJson.success || !estJson.data) {
      container.innerHTML = `<div style="color:var(--red);padding:10px">${escapeHtml(estJson.error || "获取估值失败")}</div>`;
    } else {
      const d = estJson.data;
      const pct = Number(d.estimatedChangePct) || 0;
      const isUp = pct >= 0;
      const colorClass = isUp ? "up" : "down";
      const sign = isUp ? "+" : "";
      const estNav = Number(d.estimatedNav) || 0;
      const nav = Number(d.nav) || 0;

      const bjNow = new Date(Date.now() + 8 * 3600 * 1000);
      const hour = bjNow.getUTCHours();
      const minute = bjNow.getUTCMinutes();
      const isWeekend = bjNow.getUTCDay() === 0 || bjNow.getUTCDay() === 6;
      let marketStatus = "交易中";
      let marketClass = "trading";
      if (isWeekend) { marketStatus = "非交易日"; marketClass = "closed"; }
      else if (hour < 9 || (hour === 9 && minute < 30)) { marketStatus = "未开盘"; marketClass = "closed"; }
      else if (hour >= 15) { marketStatus = "已收盘"; marketClass = "closed"; }
      else if ((hour === 11 && minute >= 30) || hour === 12) { marketStatus = "午休"; marketClass = "closed"; }

      container.innerHTML = `
        <div class="fund-header">
          <span class="fund-name">${escapeHtml(d.name)}</span>
          <span class="fund-code">${escapeHtml(d.code)}</span>
        </div>
        <div class="fund-pct-wrap">
          <span class="fund-pct ${colorClass}">${sign}${pct.toFixed(2)}%</span>
          <span class="fund-status ${marketClass}">${marketStatus}</span>
        </div>
        <div class="fund-detail-row">
          <div class="fund-detail-item"><div class="fd-label">估算净值</div><div class="fd-value ${colorClass}">${estNav.toFixed(4)}</div></div>
          <div class="fund-detail-item"><div class="fd-label">昨日净值</div><div class="fd-value">${nav.toFixed(4)}</div></div>
          <div class="fund-detail-item"><div class="fd-label">估算涨跌额</div><div class="fd-value ${colorClass}">${sign}${(estNav - nav).toFixed(4)}</div></div>
        </div>
        <div class="fund-update">更新于 ${escapeHtml(d.updateTime || d.navDate)} · 净值日期 ${escapeHtml(d.navDate)}</div>
      `;
    }

    if (!holdJson.success || !Array.isArray(holdJson.data) || holdJson.data.length === 0) {
      holdingsBody.innerHTML = `<tr><td colspan="4" class="empty-cell">暂无重仓股数据</td></tr>`;
    } else {
      const top5 = holdJson.data.slice(0, 5);
      const stockCodes = top5.map(s => toTencentStockCode(s.code)).join(",");
      const quoteMap = new Map();
      try {
        const qResp = await fetch(`/api/stock/quote?codes=${encodeURIComponent(stockCodes)}`);
        const qJson = await qResp.json();
        if (qJson.success && Array.isArray(qJson.data)) {
          qJson.data.forEach(q => quoteMap.set(q.code, q));
        }
      } catch { /* 行情失败不影响展示重仓股 */ }

      holdingsBody.innerHTML = top5.map(s => {
        const q = quoteMap.get(toTencentStockCode(s.code));
        const qPct = q ? Number(q.pct) : null;
        const qColor = qPct != null ? (qPct > 0 ? "up" : qPct < 0 ? "down" : "") : "";
        const qDisplay = qPct != null ? `${qPct > 0 ? "+" : ""}${qPct.toFixed(2)}%` : "—";
        return `<tr>
          <td style="font-weight:500">${escapeHtml(s.name)}</td>
          <td class="mono" style="color:var(--text2)">${escapeHtml(s.code)}</td>
          <td>${Number(s.weight || 0).toFixed(2)}%</td>
          <td class="${qColor}">${qDisplay}</td>
        </tr>`;
      }).join("");
    }
  } catch (e) {
    console.error("loadFundEstimateDetail", e);
    container.innerHTML = `<div style="color:var(--red);padding:10px">请求失败: ${escapeHtml(e.message)}</div>`;
  }
}

// ============================================================
// 我的持仓（批量估值 + 汇总 + 截图压缩识别）
// ============================================================
function renderPortfolio() {
  const list = readStorageList(PF_STORAGE_KEY);
  const container = document.getElementById("portfolioList");
  const summaryEl = document.getElementById("portfolioSummary");
  if (list.length === 0) {
    summaryEl.classList.remove("active");
    summaryEl.innerHTML = "";
    container.innerHTML = `<div class="empty-hint">暂无持仓，在上方添加基金或上传截图识别</div>`;
    return;
  }
  container.innerHTML = list.map(p => `
    <div class="pf-item" id="pf-${escapeHtml(p.code)}" data-inspect-fund="${escapeHtml(p.code)}">
      <button type="button" class="close-btn" data-remove-pf="${escapeHtml(p.code)}" aria-label="删除">&times;</button>
      <div>
        <div class="pf-name">${escapeHtml(p.name)} <span class="mono" style="font-size:10px;color:var(--text2)">${escapeHtml(p.code)}</span></div>
        <div class="pf-detail">成本 ${Number(p.cost).toFixed(4)} · ${Number(p.shares).toFixed(2)} 份</div>
      </div>
      <div class="pf-pnl" id="pf-pnl-${escapeHtml(p.code)}">
        <div class="pf-pnl-amount">加载中...</div>
      </div>
    </div>
  `).join("");
}

async function addPortfolio() {
  const code = document.getElementById("pfCodeInput").value.trim();
  const cost = parseFloat(document.getElementById("pfCostInput").value);
  const shares = parseFloat(document.getElementById("pfSharesInput").value);

  if (!/^\d{6}$/.test(code)) { alert("请输入6位有效基金代码"); return; }
  if (Number.isNaN(cost) || cost <= 0) { alert("请输入有效的买入成本净值"); return; }
  if (Number.isNaN(shares) || shares <= 0) { alert("请输入有效的买入份额"); return; }

  const list = readStorageList(PF_STORAGE_KEY);
  if (list.some(p => p.code === code)) {
    alert("该基金已在持仓列表中");
    return;
  }

  let name = code;
  try {
    const resp = await fetch(`/api/fund/estimate?code=${encodeURIComponent(code)}`);
    const json = await resp.json();
    if (json.success && json.data?.name) name = json.data.name;
  } catch { /* ignore */ }

  list.push({ code, name, cost, shares });
  writeStorageList(PF_STORAGE_KEY, list);
  document.getElementById("pfCostInput").value = "";
  document.getElementById("pfSharesInput").value = "";
  renderPortfolio();
  loadPortfolioQuotes();
}

function removePortfolio(code) {
  const list = readStorageList(PF_STORAGE_KEY).filter(p => p.code !== code);
  writeStorageList(PF_STORAGE_KEY, list);
  renderPortfolio();
  if (list.length > 0) loadPortfolioQuotes();
}

async function loadPortfolioQuotes() {
  const list = readStorageList(PF_STORAGE_KEY);
  if (list.length === 0) return;

  const codes = list.map(p => p.code).join(",");
  try {
    const resp = await fetch(`/api/fund/estimate?codes=${encodeURIComponent(codes)}`);
    const json = await resp.json();
    const map = new Map((json.success && Array.isArray(json.data) ? json.data : []).map(d => [d.code, d]));

    let totalValue = 0;
    let totalCost = 0;
    let matchedCount = 0;

    list.forEach(p => {
      const pnlEl = document.getElementById(`pf-pnl-${p.code}`);
      if (!pnlEl) return;
      const d = map.get(p.code);
      if (!d) {
        pnlEl.innerHTML = `<div class="pf-pnl-amount" style="color:var(--text2);font-size:11px">不可用</div>`;
        return;
      }

      const curNav = d.estimatedNav && d.estimatedNav > 0 ? d.estimatedNav : d.nav;
      const marketValue = curNav * p.shares;
      const costValue = p.cost * p.shares;
      const pnl = marketValue - costValue;
      const pnlPct = (curNav / p.cost - 1) * 100;
      const color = pnl >= 0 ? "var(--red)" : "var(--green)";
      const sign = pnl >= 0 ? "+" : "";

      totalValue += marketValue;
      totalCost += costValue;
      matchedCount++;

      pnlEl.innerHTML = `
        <div class="pf-pnl-amount" style="color:${color}">${sign}${pnl.toFixed(2)}</div>
        <div class="pf-pnl-pct" style="color:${color}">${sign}${pnlPct.toFixed(2)}%</div>
        <div style="font-size:10px;color:var(--text2)">市值 ${marketValue.toFixed(2)}</div>
      `;
    });

    const summaryEl = document.getElementById("portfolioSummary");
    if (matchedCount > 0 && totalCost > 0) {
      const totalPnl = totalValue - totalCost;
      const totalPct = (totalValue / totalCost - 1) * 100;
      const color = totalPnl >= 0 ? "var(--red)" : "var(--green)";
      const sign = totalPnl >= 0 ? "+" : "";
      summaryEl.innerHTML = `
        <span>总市值 <strong>${totalValue.toFixed(2)}</strong></span>
        <span>总成本 <strong>${totalCost.toFixed(2)}</strong></span>
        <span>浮动盈亏 <strong style="color:${color}">${sign}${totalPnl.toFixed(2)} (${sign}${totalPct.toFixed(2)}%)</strong></span>
      `;
      summaryEl.classList.add("active");
    }
    document.getElementById("portfolioTime").textContent = `数据时间: ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
  } catch (e) {
    console.error("loadPortfolioQuotes", e);
  }
}

// ============================================================
// 截图识别持仓（Canvas 压缩后上传 + 可选口令）
// ============================================================
function compressImageToBase64(file, maxEdge = 1280, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      let { width, height } = img;
      if (width > maxEdge || height > maxEdge) {
        const scale = maxEdge / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      resolve(dataUrl.split(",")[1]);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("图片解码失败"));
    };
    img.src = objectUrl;
  });
}

async function handleScanUpload(input) {
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;

  if (file.size > 10 * 1024 * 1024) {
    alert("原始图片超过 10MB，请选择更小的截图");
    return;
  }

  scanResultData = [];
  scanConfirmedSet.clear();
  scanIgnoredSet.clear();
  showScanModalLoading();

  try {
    const base64Data = await compressImageToBase64(file);
    const requestScan = async () => {
      const token = sessionStorage.getItem(SCAN_TOKEN_KEY) || "";
      return fetch("/api/fund/scan", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { "X-Scan-Token": token } : {})
        },
        body: JSON.stringify({ image: base64Data })
      });
    };

    let resp = await requestScan();
    if (resp.status === 401) {
      const entered = window.prompt("服务端启用了访问口令保护，请输入 SCAN_TOKEN：");
      if (entered) {
        sessionStorage.setItem(SCAN_TOKEN_KEY, entered.trim());
        resp = await requestScan();
      }
    }

    const json = await resp.json();
    if (!json.success) {
      showScanModalError(json.error || "识别失败");
      return;
    }
    if (!Array.isArray(json.data) || json.data.length === 0) {
      showScanModalError(json.message || "未能识别到基金持仓信息");
      return;
    }
    scanResultData = json.data;
    showScanModalResults(json.data);
  } catch (e) {
    showScanModalError("请求失败: " + e.message);
  }
}

function showScanModalLoading() {
  document.getElementById("scanModalOverlay")?.remove();
  const overlay = document.createElement("div");
  overlay.className = "scan-modal-overlay";
  overlay.id = "scanModalOverlay";
  overlay.innerHTML = `<div class="scan-modal"><h3>截图识别持仓</h3><div class="empty-center" style="padding:36px 0">正在压缩截图并调用 Workers AI 识别，请稍候...</div></div>`;
  document.body.appendChild(overlay);
}

function showScanModalError(msg) {
  const overlay = document.getElementById("scanModalOverlay");
  if (!overlay) return;
  overlay.innerHTML = `<div class="scan-modal">
    <h3>截图识别持仓</h3>
    <div style="color:var(--red);padding:18px;text-align:center">${escapeHtml(msg)}</div>
    <div style="text-align:center"><button type="button" class="btn btn-blue" data-scan-close>关闭</button></div>
  </div>`;
}

function showScanModalResults(data) {
  const overlay = document.getElementById("scanModalOverlay");
  if (!overlay) return;

  const confLabels = { high: "高", medium: "中", low: "低" };
  const confColors = { high: "var(--green)", medium: "var(--gold)", low: "var(--red)" };

  const rowsHTML = data.map((item, i) => {
    const conf = item.confidence || "low";
    const amountDisplay = item.amount != null ? Number(item.amount).toFixed(2) : "—";
    const profitDisplay = item.profit != null ? Number(item.profit).toFixed(2) : "—";
    const profitRateDisplay = item.profitRate != null ? `${Number(item.profitRate) >= 0 ? "+" : ""}${Number(item.profitRate).toFixed(2)}%` : "—";
    const profitColor = (item.profit || 0) >= 0 ? "up" : "down";
    const needManual = conf === "low" || !item.matchedCode;

    return `<tr id="scanRow${i}">
      <td style="font-size:10px;color:var(--text2)">${i + 1}</td>
      <td style="max-width:130px;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(item.rawName)}">${escapeHtml(item.rawName)}</td>
      <td>${escapeHtml(item.matchedName || "未匹配")}</td>
      <td class="mono" style="color:var(--blue)">${escapeHtml(item.matchedCode || "—")}</td>
      <td>${amountDisplay}</td>
      <td style="font-size:10px"><span class="${profitColor}">${profitDisplay}</span><br><span style="font-size:9px" class="${profitColor}">${profitRateDisplay}</span></td>
      <td>
        <span style="color:${confColors[conf]};font-weight:600">${confLabels[conf] || "低"}</span>
        ${needManual ? `<br><input type="text" id="manualCode${i}" class="scan-manual-input" maxlength="6" placeholder="输入6位代码">` : ""}
      </td>
      <td>
        <button type="button" id="scanConfirmBtn${i}" class="btn btn-blue" data-scan-confirm="${i}">确认</button>
        <button type="button" id="scanIgnoreBtn${i}" class="btn-ghost" data-scan-ignore="${i}">忽略</button>
      </td>
    </tr>`;
  }).join("");

  overlay.innerHTML = `<div class="scan-modal">
    <h3>截图识别持仓 · 确认添加</h3>
    <div style="font-size:11px;color:var(--text2);margin-bottom:10px">共识别 ${data.length} 只基金，点击每行「确认」后再点「添加已选」，低置信度请手动补全 6 位代码。</div>
    <div class="table-scroll">
      <table>
        <thead><tr><th>#</th><th>原始名称</th><th>匹配基金</th><th>代码</th><th>金额</th><th>盈亏</th><th>置信度</th><th>操作</th></tr></thead>
        <tbody>${rowsHTML}</tbody>
      </table>
    </div>
    <div style="text-align:center;margin-top:12px;display:flex;justify-content:center;gap:8px">
      <button type="button" class="btn btn-blue" data-scan-confirm-all>添加已确认项</button>
      <button type="button" class="btn-ghost" data-scan-close>取消</button>
    </div>
  </div>`;
}

function updateScanRowState(index) {
  const row = document.getElementById(`scanRow${index}`);
  const confirmBtn = document.getElementById(`scanConfirmBtn${index}`);
  const ignoreBtn = document.getElementById(`scanIgnoreBtn${index}`);
  if (!row) return;

  if (scanConfirmedSet.has(index) && !scanIgnoredSet.has(index)) {
    row.style.background = "rgba(38,166,154,0.08)";
    row.style.opacity = "1";
    if (confirmBtn) { confirmBtn.className = "btn btn-green"; confirmBtn.textContent = "已选"; }
    if (ignoreBtn) { ignoreBtn.textContent = "忽略"; }
  } else if (scanIgnoredSet.has(index)) {
    row.style.background = "";
    row.style.opacity = "0.35";
    if (confirmBtn) { confirmBtn.className = "btn btn-blue"; confirmBtn.textContent = "确认"; }
    if (ignoreBtn) { ignoreBtn.textContent = "已忽略"; }
  }
}

function confirmAllScan() {
  const list = readStorageList(PF_STORAGE_KEY);
  const existingCodes = new Set(list.map(p => p.code));
  let addedCount = 0;

  scanResultData.forEach((item, i) => {
    if (!scanConfirmedSet.has(i) || scanIgnoredSet.has(i)) return;
    let code = item.matchedCode;
    if (item.confidence === "low" || !code) {
      code = document.getElementById(`manualCode${i}`)?.value.trim() || "";
    }
    if (!/^\d{6}$/.test(code || "") || existingCodes.has(code)) return;

    let cost = 1;
    let shares = item.shares != null ? Number(item.shares) : null;
    const amount = item.amount != null ? Number(item.amount) : null;
    const profit = item.profit != null ? Number(item.profit) : null;

    if (amount != null && profit != null && Number.isFinite(amount) && Number.isFinite(profit)) {
      if (shares != null && shares > 0) cost = (amount - profit) / shares;
      else shares = amount;
    } else if (shares == null) {
      shares = 1000;
    }

    list.push({
      code,
      name: item.matchedName || item.rawName || code,
      cost: Number.isFinite(cost) && cost > 0 ? cost : 1,
      shares: Number.isFinite(shares) && shares > 0 ? shares : 1000
    });
    existingCodes.add(code);
    addedCount++;
  });

  writeStorageList(PF_STORAGE_KEY, list);
  document.getElementById("scanModalOverlay")?.remove();
  renderPortfolio();
  loadPortfolioQuotes();

  if (addedCount === 0) {
    setTimeout(() => alert("没有可添加的持仓（请先点行内「确认」，或检查代码是否已存在/有效）"), 80);
  }
}

// ============================================================
// 主刷新调度与可见性节能控制
// ============================================================
function updateStatus() {
  document.getElementById("updateTime").textContent = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  document.getElementById("statusText").textContent = "在线";
  document.getElementById("statusDot").className = "dot live";
}

async function refresh() {
  if (isRefreshing) return;
  isRefreshing = true;
  lastRefreshAt = Date.now();
  renderWatch();
  renderFundCards();
  renderPortfolio();
  try {
    await Promise.all([
      loadNorthFlow(),
      loadSectorSuite(),
      loadETFList(),
      loadETFVolumeHistory(),
      loadConceptSplit(),
      loadAISuggestion(),
      loadWatchQuotes(),
      loadFundEstimates(),
      loadFundEstimateDetail(),
      loadPortfolioQuotes()
    ]);
    updateStatus();
  } finally {
    isRefreshing = false;
  }
}

function bindEvents() {
  document.getElementById("refreshBtn").addEventListener("click", refresh);
  document.getElementById("fundQueryBtn").addEventListener("click", () => loadFundEstimateDetail());
  document.getElementById("addPortfolioBtn").addEventListener("click", addPortfolio);
  document.getElementById("scanTriggerBtn").addEventListener("click", () => document.getElementById("scanInput").click());
  document.getElementById("scanInput").addEventListener("change", e => handleScanUpload(e.target));

  document.getElementById("sectorSortBar").addEventListener("click", e => {
    const btn = e.target.closest(".sort-btn");
    if (!btn) return;
    sectorSortKey = btn.dataset.sort;
    document.querySelectorAll("#sectorSortBar .sort-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    renderSectorTable();
  });

  let stockTimer = null;
  const stockInput = document.getElementById("stockInput");
  const searchDropdown = document.getElementById("searchDropdown");
  stockInput.addEventListener("input", function () {
    clearTimeout(stockTimer);
    const q = this.value.trim();
    if (!q) { searchDropdown.classList.remove("active"); return; }
    stockTimer = setTimeout(() => searchStock(q), 300);
  });
  stockInput.addEventListener("focus", function () {
    if (this.value.trim()) searchDropdown.classList.add("active");
  });

  let fundTimer = null;
  const fundInput = document.getElementById("fundInput");
  const fundDropdown = document.getElementById("fundDropdown");
  fundInput.addEventListener("input", function () {
    clearTimeout(fundTimer);
    const q = this.value.trim();
    if (q.length < 2) { fundDropdown.classList.remove("active"); return; }
    fundTimer = setTimeout(() => searchFund(q), 350);
  });
  fundInput.addEventListener("focus", function () {
    if (this.value.trim().length >= 2) fundDropdown.classList.add("active");
  });

  // 全局点击事件委托（杜绝内联 onclick XSS 风险）
  document.addEventListener("click", e => {
    if (!e.target.closest("#stockInput") && !e.target.closest("#searchDropdown")) {
      searchDropdown.classList.remove("active");
    }
    if (!e.target.closest("#fundInput") && !e.target.closest("#fundDropdown")) {
      fundDropdown.classList.remove("active");
    }

    const addStockEl = e.target.closest("[data-add-stock]");
    if (addStockEl) {
      addToWatch(addStockEl.dataset.addStock, addStockEl.dataset.name, addStockEl.dataset.type);
      searchDropdown.classList.remove("active");
      stockInput.value = "";
      return;
    }

    const removeWatchEl = e.target.closest("[data-remove-watch]");
    if (removeWatchEl) {
      removeFromWatch(removeWatchEl.dataset.removeWatch);
      return;
    }

    const addFundEl = e.target.closest("[data-add-fund]");
    if (addFundEl) {
      addFund(addFundEl.dataset.addFund, addFundEl.dataset.name);
      fundDropdown.classList.remove("active");
      fundInput.value = "";
      return;
    }

    const removeFundEl = e.target.closest("[data-remove-fund]");
    if (removeFundEl) {
      e.stopPropagation();
      removeFund(removeFundEl.dataset.removeFund);
      return;
    }

    const removePfEl = e.target.closest("[data-remove-pf]");
    if (removePfEl) {
      e.stopPropagation();
      removePortfolio(removePfEl.dataset.removePf);
      return;
    }

    const inspectFundEl = e.target.closest("[data-inspect-fund]");
    if (inspectFundEl) {
      loadFundEstimateDetail(inspectFundEl.dataset.inspectFund);
      return;
    }

    const scanConfirmEl = e.target.closest("[data-scan-confirm]");
    if (scanConfirmEl) {
      const idx = Number(scanConfirmEl.dataset.scanConfirm);
      scanIgnoredSet.delete(idx);
      scanConfirmedSet.add(idx);
      updateScanRowState(idx);
      return;
    }

    const scanIgnoreEl = e.target.closest("[data-scan-ignore]");
    if (scanIgnoreEl) {
      const idx = Number(scanIgnoreEl.dataset.scanIgnore);
      scanConfirmedSet.delete(idx);
      scanIgnoredSet.add(idx);
      updateScanRowState(idx);
      return;
    }

    if (e.target.closest("[data-scan-confirm-all]")) {
      confirmAllScan();
      return;
    }

    if (e.target.closest("[data-scan-close]")) {
      document.getElementById("scanModalOverlay")?.remove();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - lastRefreshAt >= REFRESH_INTERVAL) {
      refresh();
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  refresh();
  setInterval(() => {
    if (!document.hidden) refresh();
  }, REFRESH_INTERVAL);
});
