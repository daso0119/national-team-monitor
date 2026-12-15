import { handleAISuggestion, handleDataSnapshot } from "./routes/analysis.js";
import {
  handleFundEstimate,
  handleFundHoldings,
  handleFundScan,
  handleFundSearch
} from "./routes/fund.js";
import {
  handleConceptQuote,
  handleETFHistory,
  handleETFList,
  handleNorthFlowHistory,
  handleNorthFlowRealtime,
  handleSectorQuote
} from "./routes/market.js";
import { handleStockQuote, handleStockSearch } from "./routes/stock.js";
import { runScheduledCollection } from "./jobs/collect.js";
import {
  corsPreflightResponse,
  getDynamicCacheTTL,
  jsonResponse,
  withEdgeCache
} from "./utils.js";

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return corsPreflightResponse();
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // ---- 市场数据与 D1 历史 ----
    if (path === "/api/north-flow/realtime") {
      return withEdgeCache(request, getDynamicCacheTTL(15, 300), () =>
        handleNorthFlowRealtime(env, ctx)
      );
    }
    if (path === "/api/north-flow/history") {
      return handleNorthFlowHistory(env, url);
    }
    if (path === "/api/etf/list") {
      return withEdgeCache(request, getDynamicCacheTTL(15, 300), () =>
        handleETFList(env, ctx)
      );
    }
    if (path === "/api/etf/history") {
      return handleETFHistory(env, url);
    }
    if (path === "/api/sector/quote") {
      return withEdgeCache(request, getDynamicCacheTTL(20, 300), () =>
        handleSectorQuote(env, ctx)
      );
    }
    if (path === "/api/sector/gn") {
      return withEdgeCache(request, getDynamicCacheTTL(20, 300), () =>
        handleConceptQuote()
      );
    }

    // ---- 智能推断与数据快照 ----
    if (path === "/api/ai/suggestion") {
      return handleAISuggestion(env);
    }
    if (path === "/api/data/snapshot") {
      return handleDataSnapshot(env, url);
    }

    // ---- 个股搜索与行情 ----
    if (path === "/api/stock/search") {
      return withEdgeCache(request, 60, () => handleStockSearch(url));
    }
    if (path === "/api/stock/quote") {
      return withEdgeCache(request, getDynamicCacheTTL(10, 120), () =>
        handleStockQuote(url)
      );
    }

    // ---- 基金搜索 / 估值 / 重仓 / 截图识别 ----
    if (path === "/api/fund/search") {
      return withEdgeCache(request, 60, () => handleFundSearch(url));
    }
    if (path === "/api/fund/estimate") {
      return withEdgeCache(request, getDynamicCacheTTL(30, 300), () =>
        handleFundEstimate(url)
      );
    }
    if (path === "/api/fund/holdings") {
      return withEdgeCache(request, 3600, () => handleFundHoldings(url));
    }
    if (path === "/api/fund/scan" && request.method === "POST") {
      return handleFundScan(env, request);
    }

    if (path.startsWith("/api/")) {
      return jsonResponse({ success: false, error: "未知接口或请求方法不支持" }, 404, 0);
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === "function") {
      return env.ASSETS.fetch(request);
    }
    return new Response("Static ASSETS binding not configured", { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduledCollection(env));
  }
};
