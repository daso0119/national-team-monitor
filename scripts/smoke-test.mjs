import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import worker from "../src/index.js";
import { clampDays, getBeijingDate, getBeijingTimeStr } from "../src/utils.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 1. 纯工具函数测试
assert.match(getBeijingDate(), /^\d{4}-\d{2}-\d{2}$/);
assert.match(getBeijingTimeStr(), /^\d{2}:\d{2}$/);
assert.equal(clampDays("abc", 5, 1, 90), 5);
assert.equal(clampDays("-10", 5, 1, 90), 1);
assert.equal(clampDays("999", 5, 1, 90), 90);
assert.equal(clampDays("30", 5, 1, 90), 30);

// 2. OPTIONS 预检测试
{
  const req = new Request("https://example.com/api/fund/scan", { method: "OPTIONS" });
  const resp = await worker.fetch(req, {}, {});
  assert.equal(resp.status, 204);
  assert.equal(resp.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(resp.headers.get("Access-Control-Allow-Headers") || "", /X-Scan-Token/);
}

// 3. /api/fund/estimate 参数校验测试（单只 & 批量）
{
  const badSingle = await worker.fetch(new Request("https://example.com/api/fund/estimate?code=abc"), {}, {});
  assert.equal(badSingle.status, 400);
  const badSingleJson = await badSingle.json();
  assert.equal(badSingleJson.success, false);

  const badBatch = await worker.fetch(new Request("https://example.com/api/fund/estimate?codes=bad,123"), {}, {});
  assert.equal(badBatch.status, 400);
  const badBatchJson = await badBatch.json();
  assert.equal(badBatchJson.success, false);
}

// 4. /api/stock/quote 参数校验测试
{
  const missing = await worker.fetch(new Request("https://example.com/api/stock/quote"), {}, {});
  assert.equal(missing.status, 400);

  const invalid = await worker.fetch(new Request("https://example.com/api/stock/quote?codes=invalid!!"), {}, {});
  assert.equal(invalid.status, 400);
}

// 5. /api/fund/scan 口令校验测试
{
  const envWithToken = { SCAN_TOKEN: "secret-123", AI: { run: async () => ({ response: "[]" }) } };
  const unauthorized = await worker.fetch(
    new Request("https://example.com/api/fund/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: "" })
    }),
    envWithToken,
    {}
  );
  assert.equal(unauthorized.status, 401);

  const authorizedEmpty = await worker.fetch(
    new Request("https://example.com/api/fund/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Scan-Token": "secret-123" },
      body: JSON.stringify({ image: "" })
    }),
    envWithToken,
    {}
  );
  assert.equal(authorizedEmpty.status, 400);
}

// 6. 静态资源回退与未知 API 404 测试
{
  const notFoundApi = await worker.fetch(new Request("https://example.com/api/unknown"), {}, {});
  assert.equal(notFoundApi.status, 404);

  const assetResp = await worker.fetch(
    new Request("https://example.com/"),
    { ASSETS: { fetch: async () => new Response("OK", { status: 200 }) } },
    {}
  );
  assert.equal(assetResp.status, 200);
  assert.equal(await assetResp.text(), "OK");
}

// 7. /api/ai/suggestion 四维推断引擎 mock-D1 测试
{
  const mockDb = {
    prepare(sql) {
      return {
        _params: [],
        bind(...args) { this._params = args; return this; },
        async first() {
          if (sql.includes("FROM sector_quote") && sql.includes("date <")) return { d: "2026-12-14" };
          if (sql.includes("FROM sector_quote")) return { d: "2026-12-15" };
          if (sql.includes("FROM north_flow") && sql.includes("MAX(date)")) return { d: "2026-12-15" };
          if (sql.includes("FROM north_flow")) return { total: -1.5e9 };
          return null;
        },
        async all() {
          if (sql.includes("FROM sector_quote") && this._params[0] === "2026-12-15") {
            return {
              results: [
                { code: "s1", name: "半导体", change_pct: 2.5, turnover: 5000000, main_inflow: 350000 },
                { code: "s2", name: "银行", change_pct: 1.4, turnover: 3000000, main_inflow: -120000 },
                { code: "s3", name: "医药", change_pct: 0.6, turnover: 2000000, main_inflow: 80000 },
                { code: "s4", name: "煤炭", change_pct: -0.8, turnover: 1500000, main_inflow: -60000 }
              ]
            };
          }
          if (sql.includes("FROM sector_quote") && this._params[0] === "2026-12-14") {
            return {
              results: [
                { code: "s1", name: "半导体", change_pct: 0.9, main_inflow: 100000 },
                { code: "s2", name: "银行", change_pct: 0.3, main_inflow: 20000 },
                { code: "s3", name: "医药", change_pct: -0.4, main_inflow: -10000 },
                { code: "s4", name: "煤炭", change_pct: 1.5, main_inflow: 90000 }
              ]
            };
          }
          if (sql.includes("FROM etf_daily")) {
            return {
              results: [
                { code: "sh510300", date: "2026-12-14", volume: 40, price: 4.0, change_pct: -0.2 },
                { code: "sh510300", date: "2026-12-15", volume: 85, price: 4.05, change_pct: 1.2 },
                { code: "sh510050", date: "2026-12-14", volume: 20, price: 2.8, change_pct: -0.1 },
                { code: "sh510050", date: "2026-12-15", volume: 36, price: 2.82, change_pct: 0.7 }
              ]
            };
          }
          return { results: [] };
        }
      };
    }
  };

  const resp = await worker.fetch(new Request("https://example.com/api/ai/suggestion"), { DB: mockDb }, {});
  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.success, true);
  assert.ok(body.data.score >= 0 && body.data.score <= 100);
  assert.equal(body.data.etfSignal.level, "strong");
  assert.equal(body.data.breadth.upCount, 3);
  assert.ok(body.data.suggestions.some(s => s.action === "资金主攻"));
  assert.ok(body.data.suggestions.some(s => s.action === "轮动试探"));
  assert.ok(body.data.suggestions.some(s => s.action === "量价背离"));
  assert.ok(body.data.suggestions.some(s => s.action === "动能衰减"));
  assert.match(body.data.positionAdvice, /成仓位/);
}

// 8. 前端静态文件结构校验（引用存在、无重复 id）
{
  const html = fs.readFileSync(path.join(rootDir, "public/index.html"), "utf8");
  assert.match(html, /href="\.\/styles\.css"/);
  assert.match(html, /src="\.\/app\.js"/);

  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  const dupIds = ids.filter((id, idx) => ids.indexOf(id) !== idx);
  assert.deepEqual(dupIds, [], `Duplicate HTML ids found: ${dupIds.join(", ")}`);

  const appJs = fs.readFileSync(path.join(rootDir, "public/app.js"), "utf8");
  const referencedIds = [...appJs.matchAll(/getElementById\("([^"]+)"\)/g)]
    .map(m => m[1])
    .filter(id => id !== "scanModalOverlay");
  for (const id of referencedIds) {
    assert.ok(ids.includes(id), `app.js references missing HTML id: ${id}`);
  }
}

console.log("All smoke tests passed!");
