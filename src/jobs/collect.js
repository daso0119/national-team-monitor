import { collectETFList, collectNorthFlow, collectSectorQuote } from "../routes/market.js";

/**
 * Cron 定时采集（每个交易日收盘后自动写入 D1，避免漏数据或停留在早盘数据）
 */
export async function runScheduledCollection(env) {
  const results = await Promise.allSettled([
    collectNorthFlow(env).then(r => r.persistPromise),
    collectSectorQuote(env).then(r => r.persistPromise),
    collectETFList(env).then(r => r.persistPromise)
  ]);

  const errors = results
    .filter(r => r.status === "rejected")
    .map(r => String(r.reason));

  if (errors.length > 0) {
    console.error("Scheduled collection partial errors:", errors);
  }
}
