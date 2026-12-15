import { fetchWithTimeout, getDynamicCacheTTL, jsonResponse } from "../utils.js";

const VALID_CODE_RE = /^(sh|sz|bj|hk|us)[a-zA-Z0-9._-]+$/i;

// ============================================================
// 股票搜索（代理 smartbox.gtimg.cn）
// ============================================================
export async function handleStockSearch(url) {
  const q = (url.searchParams.get("q") || "").trim();
  if (!q) {
    return jsonResponse({ success: false, error: "缺少搜索关键词" }, 400, 0);
  }
  if (q.length > 30) {
    return jsonResponse({ success: false, error: "搜索关键词过长" }, 400, 0);
  }

  try {
    const resp = await fetchWithTimeout(
      `https://smartbox.gtimg.cn/s3/?q=${encodeURIComponent(q)}&t=all`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
        }
      }
    );
    if (!resp.ok) {
      return jsonResponse({ success: false, error: `搜索上游返回 ${resp.status}` }, 502, 0);
    }

    const text = await resp.text();
    const m = text.match(/v_hint="([^"]*)"/);
    if (!m || !m[1]) return jsonResponse({ success: true, data: [] }, 200, 60);

    const decoded = m[1].replace(/\\{1,2}u([\da-fA-F]{4})/g, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16))
    );

    const results = [];
    for (const item of decoded.split("^")) {
      const segs = item.split("~");
      if (segs.length < 5) continue;
      const mkt = segs[0].toLowerCase();
      let code = segs[1];
      const name = segs[2];

      if (mkt === "sh" || mkt === "sz" || mkt === "bj" || mkt === "hk") {
        results.push({ code: `${mkt}${code}`, name, type: mkt === "hk" ? "hk" : "cn", rawCode: code });
      } else if (mkt === "us") {
        code = code.replace(/\.(oq?|n|am|ar)$/i, "").toUpperCase();
        results.push({ code: `us${code}`, name, type: "us", rawCode: code });
      }
    }

    const seen = new Set();
    const unique = results
      .filter(r => {
        if (seen.has(r.code)) return false;
        seen.add(r.code);
        return true;
      })
      .slice(0, 20);

    return jsonResponse({ success: true, data: unique }, 200, 60);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

// ============================================================
// 股票实时行情（统一代理 qt.gtimg.cn，支持 A股/北交所/港股/美股）
// ============================================================
export async function handleStockQuote(url) {
  const codes = (url.searchParams.get("codes") || "").trim();
  if (!codes) {
    return jsonResponse({ success: false, error: "缺少股票代码" }, 400, 0);
  }

  const codeList = codes
    .split(",")
    .map(c => c.trim())
    .filter(c => VALID_CODE_RE.test(c))
    .slice(0, 50);

  if (codeList.length === 0) {
    return jsonResponse({ success: false, error: "无有效股票代码" }, 400, 0);
  }

  try {
    const resp = await fetchWithTimeout(`https://qt.gtimg.cn/q=${codeList.join(",")}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://gu.qq.com/"
      }
    });
    if (!resp.ok) {
      return jsonResponse({ success: false, error: `行情上游返回 ${resp.status}` }, 502, 0);
    }

    const buffer = await resp.arrayBuffer();
    const text = new TextDecoder("gbk").decode(buffer);
    const data = [];
    const re = /v_(\w+)="([^"]+)"/g;
    let m;

    while ((m = re.exec(text)) !== null) {
      const fullCode = m[1];
      const fields = m[2].split("~");
      if (fields.length < 40) continue;

      data.push({
        code: fullCode,
        rawCode: fields[2] || "",
        name: fields[1] || fullCode,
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
        time: fields[30] || ""
      });
    }

    return jsonResponse({ success: true, data }, 200, getDynamicCacheTTL(10, 120));
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}
