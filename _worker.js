export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/api/north-flow/realtime") {
      return handleNorthFlowRealtime();
    }
    if (path === "/api/etf/list") {
      return handleETFList();
    }

    return env.ASSETS.fetch(request);
  }
};

// ============================================================
// 北向资金实时（同花顺 hexin.cn，零鉴权低封IP风险）
// ============================================================
async function handleNorthFlowRealtime() {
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
    try {
      data = JSON.parse(text);
    } catch {
      return jsonResponse({
        success: false,
        error: "北向资金数据不可用（非交易时段）",
        raw: text.slice(0, 200)
      }, 502);
    }

    const times = data.time || [];
    const hgt = data.hgt || [];  // 沪股通，亿元
    const sgt = data.sgt || [];  // 深股通，亿元

    if (times.length === 0) {
      return jsonResponse({
        success: false,
        error: "非交易时段暂无北向资金数据，请于交易日 9:30-15:00 查看"
      });
    }

    const result = [];
    for (let i = 0; i < times.length; i++) {
      const h = (parseFloat(hgt[i]) || 0) * 1e8;  // 亿元→元，与前端除法匹配
      const s = (parseFloat(sgt[i]) || 0) * 1e8;
      result.push({
        time: times[i],
        sh: h,
        sz: s,
        total: h + s
      });
    }

    const last = result[result.length - 1];
    return jsonResponse({
      success: true,
      data: result,
      summary: {
        sh: last.sh,
        sz: last.sz,
        total: last.total
      }
    });
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500);
  }
}

// ============================================================
// 核心 ETF 行情（腾讯财经接口，对 Workers 友好）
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

    // 腾讯返回的是 GBK 编码
    const buffer = await resp.arrayBuffer();
    const text = new TextDecoder("gbk").decode(buffer);

    // 腾讯行情格式 (已验证字段索引):
    // [1]=名称  [2]=代码  [3]=最新价  [5]=今开  [6]=成交量(手)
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
        volume: parseFloat(fields[6]) || 0,       // 手
        turnover: (parseFloat(fields[37]) || 0) / 1e4,  // 万→亿
        marketCap: parseFloat(fields[44]) || 0           // 已是亿元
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
