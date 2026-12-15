import {
  fetchWithTimeout,
  getDynamicCacheTTL,
  jsonPostResponse,
  jsonResponse
} from "../utils.js";

const FUND_CODE_RE = /^\d{6}$/;

/**
 * 解析东方财富 FundSearchAPI 返回文本（支持 `var result = {"Datas":[...]}` 和纯 JSON 数组）
 */
function parseFundSearchPayload(text) {
  const objMatch = text.match(/var\s+\w+\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
  if (objMatch) {
    try {
      const parsed = JSON.parse(objMatch[1]);
      if (Array.isArray(parsed.Datas)) return parsed.Datas;
    } catch {
      /* ignore */
    }
  }

  const arrMatch = text.match(/var\s+\w+\s*=\s*(\[[\s\S]*\])\s*;?\s*$/);
  if (arrMatch) {
    try {
      const parsed = JSON.parse(arrMatch[1]);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* ignore */
    }
  }

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.Datas)) return parsed.Datas;
  } catch {
    /* ignore */
  }
  return [];
}

// ============================================================
// 基金搜索（东方财富 fundsuggest）
// ============================================================
export async function handleFundSearch(url) {
  const q = (url.searchParams.get("q") || "").trim();
  if (!q || q.length > 30) {
    return jsonResponse({ success: false, error: "请提供搜索关键词(≤30字)" }, 400, 0);
  }

  try {
    const resp = await fetchWithTimeout(
      `https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=${encodeURIComponent(q)}`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Referer": "https://fund.eastmoney.com/"
        }
      }
    );
    if (!resp.ok) {
      return jsonResponse({ success: false, error: `基金搜索上游返回 ${resp.status}` }, 502, 0);
    }

    const text = await resp.text();
    const rawItems = parseFundSearchPayload(text);
    const seen = new Set();
    const result = [];

    for (const item of rawItems) {
      const code = String(item.CODE || item.code || "").trim();
      if (!FUND_CODE_RE.test(code) || seen.has(code)) continue;
      seen.add(code);
      result.push({
        code,
        name: item.NAME || item.name || code,
        type: item.FundBaseInfo?.FTYPE || item.FundType || item.TYPE || "",
        pinyin: item.PINYIN || item.JP || ""
      });
      if (result.length >= 15) break;
    }

    return jsonResponse({ success: true, data: result }, 200, 60);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

async function fetchSingleFundEstimate(code) {
  const resp = await fetchWithTimeout(`https://fundgz.1234567.com.cn/js/${code}.js`, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Referer": "https://fund.eastmoney.com/"
    }
  });
  if (!resp.ok) return null;

  const text = await resp.text();
  const match = text.match(/jsonpgz\((.+)\)/);
  if (!match) return null;

  const raw = JSON.parse(match[1]);
  return {
    code: raw.fundcode || code,
    name: raw.name || code,
    navDate: raw.jzrq || "",
    nav: parseFloat(raw.dwjz) || 0,
    estimatedNav: parseFloat(raw.gsz) || 0,
    estimatedChangePct: parseFloat(raw.gszzl) || 0,
    updateTime: raw.gztime || ""
  };
}

// ============================================================
// 基金净值实时估算（支持单只 ?code= 与批量 ?codes=）
// ============================================================
export async function handleFundEstimate(url) {
  const codesParam = (url.searchParams.get("codes") || "").trim();
  const singleParam = (url.searchParams.get("code") || "").trim();
  const ttl = getDynamicCacheTTL(30, 300);

  if (codesParam) {
    const codeList = [...new Set(
      codesParam.split(",").map(c => c.trim()).filter(c => FUND_CODE_RE.test(c))
    )].slice(0, 30);

    if (codeList.length === 0) {
      return jsonResponse({ success: false, error: "无有效6位基金代码" }, 400, 0);
    }

    try {
      const settled = await Promise.allSettled(codeList.map(c => fetchSingleFundEstimate(c)));
      const data = settled
        .filter(r => r.status === "fulfilled" && r.value)
        .map(r => r.value);
      return jsonResponse({ success: true, data }, 200, ttl);
    } catch (e) {
      return jsonResponse({ success: false, error: e.message }, 500, 0);
    }
  }

  const code = singleParam || "025209";
  if (!FUND_CODE_RE.test(code)) {
    return jsonResponse({ success: false, error: "基金代码格式错误，应为6位数字" }, 400, 0);
  }

  try {
    const item = await fetchSingleFundEstimate(code);
    if (!item) {
      return jsonResponse({ success: false, error: "无法解析基金估值数据，可能代码不存在" }, 200, 60);
    }
    return jsonResponse({ success: true, data: item }, 200, ttl);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

// ============================================================
// 基金前十大重仓股（东方财富基金档案）
// ============================================================
export async function handleFundHoldings(url) {
  const code = (url.searchParams.get("code") || "025209").trim();
  if (!FUND_CODE_RE.test(code)) {
    return jsonResponse({ success: false, error: "基金代码格式错误" }, 400, 0);
  }

  try {
    const resp = await fetchWithTimeout(
      `https://fundf10.eastmoney.com/FundArchivesDatas.aspx?type=jjcc&code=${code}&topline=10`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Referer": "https://fundf10.eastmoney.com/"
        }
      }
    );
    if (!resp.ok) {
      return jsonResponse({ success: false, error: `东方财富返回 ${resp.status}` }, 502, 0);
    }

    const html = await resp.text();
    const result = [];
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;

    while ((rowMatch = rowRegex.exec(html)) !== null) {
      const row = rowMatch[1];
      const nameMatch = row.match(/<a[^>]*href="[^"]*stock[^"]*"[^>]*>([^<]+)<\/a>/i);
      const codeMatch = row.match(/<a[^>]*>\s*(\d{5,6})\s*<\/a>/);
      if (!nameMatch || !codeMatch) continue;

      const weightMatch = row.match(/(\d+\.?\d*)%/);
      const mvMatch = row.match(/([\d,]+\.?\d*)\s*万/);

      result.push({
        code: codeMatch[1],
        name: nameMatch[1].trim(),
        weight: weightMatch ? parseFloat(weightMatch[1]) : 0,
        marketValue: mvMatch ? parseFloat(mvMatch[1].replace(/,/g, "")) : 0
      });

      if (result.length >= 10) break;
    }

    return jsonResponse({ success: true, data: result }, 200, 3600);
  } catch (e) {
    return jsonResponse({ success: false, error: e.message }, 500, 0);
  }
}

// ============================================================
// 截图识别基金持仓（Workers AI 视觉模型 + 并发东财匹配）
// ============================================================
function extractFundKeywords(name) {
  return String(name || "")
    .replace(/混合[型类]?/g, "")
    .replace(/[A-C]类/g, "")
    .replace(/发起式/g, "")
    .replace(/联接[型类]?/g, "")
    .replace(/ETF联接/g, "")
    .replace(/LOF/g, "")
    .replace(/指数[型类]?/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/（[^）]*）/g, "")
    .trim();
}

async function matchFundByName(item) {
  const rawName = String(item.fundName || "").trim();
  const keywords = extractFundKeywords(rawName);
  let matchedCode = null;
  let matchedName = null;
  let confidence = "low";

  if (keywords.length > 0) {
    try {
      const searchUrl = `https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=${encodeURIComponent(keywords)}`;
      const searchResp = await fetchWithTimeout(searchUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
          "Referer": "https://fund.eastmoney.com/"
        }
      }, 6000);
      const searchText = await searchResp.text();
      const datas = parseFundSearchPayload(searchText);

      if (datas.length > 0) {
        const first = datas[0];
        matchedCode = first.CODE || first.code || null;
        matchedName = first.NAME || first.name || null;

        const coreClean = keywords.replace(/\s+/g, "");
        const matchClean = (matchedName || "").replace(/\s+/g, "");
        if (
          matchClean.includes(coreClean) ||
          (coreClean.length >= 4 && matchClean.slice(0, Math.min(6, matchClean.length)).includes(coreClean.slice(0, 4)))
        ) {
          confidence = "high";
        } else {
          const partial = datas.some(d => {
            const dn = (d.NAME || d.name || "").replace(/\s+/g, "");
            return dn.includes(coreClean.slice(0, Math.min(4, coreClean.length)));
          });
          confidence = partial ? "medium" : "low";
        }
      }
    } catch {
      /* 匹配失败保持 low */
    }
  }

  return {
    rawName,
    matchedCode,
    matchedName,
    confidence,
    amount: item.amount ?? null,
    profit: item.profit ?? null,
    profitRate: item.profitRate ?? null,
    shares: item.shares ?? null
  };
}

export async function handleFundScan(env, request) {
  if (env?.SCAN_TOKEN) {
    const token = request.headers.get("X-Scan-Token") || "";
    if (token !== env.SCAN_TOKEN) {
      return jsonPostResponse({ success: false, error: "未授权：请提供有效的识别口令 (X-Scan-Token)" }, 401);
    }
  }

  if (!env?.AI) {
    return jsonPostResponse({ success: false, error: "Workers AI 未绑定，请在 wrangler.toml 中添加 [ai] binding" }, 500);
  }

  try {
    const body = await request.json();
    const image = typeof body?.image === "string" ? body.image : "";

    if (!image) {
      return jsonPostResponse({ success: false, error: "图片数据为空" }, 400);
    }
    // 限制 base64 ≤ 2.8M 字符（约 2MB 原图），防止 Worker 128MB 内存溢出
    if (image.length > 2_800_000) {
      return jsonPostResponse({ success: false, error: "图片过大，请上传 2MB 以内的压缩图片" }, 400);
    }

    let imageArray;
    try {
      const binaryStr = atob(image);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i++) {
        bytes[i] = binaryStr.charCodeAt(i);
      }
      imageArray = Array.from(bytes);
    } catch {
      return jsonPostResponse({ success: false, error: "图片解码失败，请确认是有效的 base64 数据" }, 400);
    }

    let aiResponse;
    try {
      aiResponse = await env.AI.run("@cf/meta/llama-3.2-11b-vision-instruct", {
        image: imageArray,
        prompt: `请仔细识别这张基金持仓截图。提取每只基金的以下信息，以严格的 JSON 数组格式返回，不要添加任何额外说明文字：

[
  {
    "fundName": "截图中显示的完整基金名称",
    "amount": 持有金额或市值（数字，单位元）,
    "profit": 持仓盈亏金额（数字，单位元，亏损为负数）,
    "profitRate": 持仓盈亏百分比（数字，如5.09表示+5.09%）,
    "shares": 持有份额（数字，如截图中有则填，没有则填null）
  }
]

注意：
- fundName 必须保留截图中的完整原始名称，不要简化
- 所有数字字段只填纯数字，不要带单位或百分号
- 如果某些字段在截图中看不到，填 null
- 只输出 JSON 数组，不要输出任何其他文字`,
        max_tokens: 2048
      });
    } catch (e) {
      return jsonPostResponse({ success: false, error: "AI 识别调用失败: " + e.message }, 500);
    }

    const text = aiResponse?.response ? aiResponse.response : "";
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    let extracted = [];
    if (jsonMatch) {
      try {
        extracted = JSON.parse(jsonMatch[0]);
      } catch {
        extracted = [];
      }
    }

    if (!Array.isArray(extracted) || extracted.length === 0) {
      return jsonPostResponse({ success: true, data: [], message: "未能从截图中识别到基金持仓信息" });
    }

    const results = await Promise.all(extracted.slice(0, 15).map(matchFundByName));
    return jsonPostResponse({ success: true, data: results });
  } catch (e) {
    return jsonPostResponse({ success: false, error: e.message }, 500);
  }
}
