const BJ_OFFSET_MS = 8 * 3600 * 1000;

/**
 * 获取北京时间（UTC+8）日期对象（以 UTC getter 读取年月日时分）
 */
function getBeijingNow(offsetDays = 0) {
  return new Date(Date.now() + BJ_OFFSET_MS + offsetDays * 86400 * 1000);
}

/**
 * 返回北京时间 YYYY-MM-DD
 */
export function getBeijingDate(offsetDays = 0) {
  const d = getBeijingNow(offsetDays);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * 返回北京时间 HH:MM
 */
export function getBeijingTimeStr() {
  const d = getBeijingNow(0);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * 判断当前是否处于 A 股交易时段（周一至周五 09:25-11:35 或 12:55-15:05）
 */
export function isTradingHours() {
  const d = getBeijingNow(0);
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return (mins >= 9 * 60 + 25 && mins <= 11 * 60 + 35) ||
         (mins >= 12 * 60 + 55 && mins <= 15 * 60 + 5);
}

/**
 * 动态缓存 TTL：交易时段短缓存，非交易时段长缓存
 */
export function getDynamicCacheTTL(rtSec = 15, idleSec = 300) {
  return isTradingHours() ? rtSec : idleSec;
}

/**
 * 带超时控制的 fetch 包装
 */
export async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const signal = options.signal || AbortSignal.timeout(timeoutMs);
  return fetch(url, { ...options, signal });
}

/**
 * 限制并校验天数参数
 */
export function clampDays(raw, defaultVal = 5, min = 1, max = 90) {
  const n = parseInt(raw, 10);
  if (Number.isNaN(n)) return defaultVal;
  return Math.min(Math.max(n, min), max);
}

export function jsonResponse(data, status = 200, maxAge = 30, methods = "GET, OPTIONS") {
  const cacheControl = maxAge > 0 ? `public, max-age=${maxAge}` : "no-cache";
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": methods,
      "Access-Control-Allow-Headers": "Content-Type, X-Scan-Token",
      "Cache-Control": cacheControl
    }
  });
}

export function jsonPostResponse(data, status = 200) {
  return jsonResponse(data, status, 0, "GET, POST, OPTIONS");
}

export function corsPreflightResponse() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Scan-Token",
      "Access-Control-Max-Age": "86400"
    }
  });
}

/**
 * Cloudflare Cache API 包装：仅缓存 200 且 success===true 的 GET 响应
 */
export async function withEdgeCache(request, ttlSec, handler) {
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  if (!cache || request.method !== "GET" || ttlSec <= 0) {
    return handler();
  }

  const cacheKey = new Request(request.url, { method: "GET" });
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  const resp = await handler();
  if (resp.status === 200) {
    try {
      const cloned = resp.clone();
      const body = await cloned.json();
      if (body && body.success === true) {
        const toCache = new Response(JSON.stringify(body), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, X-Scan-Token",
            "Cache-Control": `public, max-age=${ttlSec}`
          }
        });
        await cache.put(cacheKey, toCache);
      }
    } catch {
      /* 响应非 JSON 时跳过缓存 */
    }
  }
  return resp;
}
