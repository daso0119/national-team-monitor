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
// 北向资金实时（东方财富 push2，加强 UA 模拟）
// ============================================================
async function handleNorthFlowRealtime() {
  const apiUrl = "https://push2.eastmoney.com/api/qt/kamt.rtmin/get" +
    "?fields1=f1,f3" +
    "&fields2=f51,f52,f54,f56";

  try {
    const resp = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "Referer": "https://data.eastmoney.com/hsgt/index.html",
        "Origin": "https://data.eastmoney.com"
      }
    });

    const text = await resp.text();

    // 检查是否返回了 HTML 错误页
    if (text.startsWith("<") || text.includes("error code")) {
      return jsonResponse({
        success: false,
        error: "东方财富接口暂不可用（非交易时段或IP受限），请交易时段重试",
        raw: text.slice(0, 200)
      }, 502);
    }

    const data = JSON.parse(text);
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
