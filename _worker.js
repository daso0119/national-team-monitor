export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // API routes
    if (path === "/api/north-flow/realtime") {
      return handleNorthFlowRealtime();
    }
    if (path === "/api/north-flow/history") {
      return handleNorthFlowHistory(url);
    }
    if (path === "/api/etf/list") {
      return handleETFList();
    }

    // Static assets - let Pages handle them
    return new Response("Not found", { status: 404 });
  }
};

// --- 北向资金实时分钟级数据 ---
async function handleNorthFlowRealtime() {
  const apiUrl = "https://push2.eastmoney.com/api/qt/kamt.rtmin/get" +
    "?fields1=f1,f3" +
    "&fields2=f51,f52,f54,f56";

  try {
    const resp = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0",
        "Referer": "https://data.eastmoney.com/"
      }
    });
    const data = await resp.json();

    // data.data.s2n (沪股通), data.data.s4n (深股通)
    // fields: f51=时间, f52=沪股通净流入, f54=深股通净流入, f56=合计
    const lines = data?.data?.s2n || [];
    const result = lines.map(line => {
      const parts = line.split(",");
      return {
        time: parts[0],
        sh: parseFloat(parts[1]) || 0,
        sz: parseFloat(parts[2]) || 0,
        total: parseFloat(parts[3]) || 0
      };
    });

    return jsonResponse({
      success: true,
      data: result,
      summary: result.length > 0 ? {
        sh: result[result.length - 1].sh,
        sz: result[result.length - 1].sz,
        total: result[result.length - 1].total
      } : null
    });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// --- 北向资金历史日K ---
async function handleNorthFlowHistory(url) {
  const days = parseInt(url.searchParams.get("days") || "30");
  const apiUrl = "https://push2his.eastmoney.com/api/qt/stock/fflow/kline/get" +
    "?secid=1.000001" +
    "&secid2=0.399001" +
    "&klt=101" +
    `&lmt=${days}` +
    "&fields1=f1,f2,f3,f7" +
    "&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63";

  try {
    const resp = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0",
        "Referer": "https://data.eastmoney.com/"
      }
    });
    const data = await resp.json();
    const lines = data?.data?.klines || [];
    const result = lines.map(line => {
      const parts = line.split(",");
      return {
        date: parts[0],
        mainNet: parseFloat(parts[1]) || 0,       // 主力净流入
        smallNet: parseFloat(parts[2]) || 0,      // 小单净流入
        midNet: parseFloat(parts[3]) || 0,        // 中单净流入
        largeNet: parseFloat(parts[4]) || 0,      // 大单净流入
        superLargeNet: parseFloat(parts[5]) || 0, // 超大单净流入
        shClose: parseFloat(parts[11]) || 0,
        szClose: parseFloat(parts[13]) || 0
      };
    });

    return jsonResponse({ success: true, data: result });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// --- 核心 ETF 列表（份额、净值） ---
async function handleETFList() {
  // 重点监控 ETF 代码
  const targetCodes = [
    "510300", // 华泰柏瑞沪深300
    "510050", // 华夏上证50
    "588000", // 易方达科创50
    "512100", // 南方中证1000
    "159919", // 易方达沪深300
    "510500", // 南方中证500
    "159845", // 华夏中证1000
    "512480", // 国联安半导体
    "512880", // 国泰证券ETF
    "159995"  // 华夏芯片ETF
  ];

  const apiUrl = "https://push2.eastmoney.com/api/qt/clist/get" +
    "?pn=1&pz=500&po=1&np=1" +
    "&ut=bd1d9ddb04089700cf9c27f6f7426281" +
    "&fltt=2&invt=2" +
    "&fid=f3" +
    "&fs=b:MK0021,b:MK0022,b:MK0023,b:MK0024" +
    "&fields=f2,f3,f4,f12,f14,f15,f16,f17,f18,f20,f21";

  try {
    const resp = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0",
        "Referer": "https://quote.eastmoney.com/"
      }
    });
    const data = await resp.json();
    const allETFs = data?.data?.diff || [];

    // 筛选目标 ETF 并格式化
    const result = allETFs
      .filter(item => targetCodes.includes(item.f12))
      .map(item => ({
        code: item.f12,
        name: item.f14,
        price: item.f2,           // 最新价
        changePct: item.f3,       // 涨跌幅 %
        change: item.f4,          // 涨跌额
        high: item.f15,           // 最高
        low: item.f16,            // 最低
        open: item.f17,           // 开盘
        volume: item.f18,         // 成交量
        turnover: item.f20,       // 成交额
        marketCap: item.f21       // 总市值
      }));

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
