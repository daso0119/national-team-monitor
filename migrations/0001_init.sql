-- 国家队资金监控 · D1 数据库初始化
-- 运行方式：wrangler d1 execute national-team-db --file=migrations/0001_init.sql

-- 北向资金分钟级数据
CREATE TABLE IF NOT EXISTS north_flow (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL,
  hgt REAL NOT NULL,
  sgt REAL NOT NULL,
  total REAL NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_north_flow_ts ON north_flow(timestamp);

-- 行业板块每日行情
CREATE TABLE IF NOT EXISTS sector_quote (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  change_pct REAL,
  turnover REAL,
  market_cap REAL,
  main_inflow REAL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sector_quote_date ON sector_quote(date);

-- 北向资金行业增持排行
CREATE TABLE IF NOT EXISTS north_sector (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  hold_market_cap REAL,
  hold_pct REAL,
  change_pct REAL,
  rank INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_north_sector_date ON north_sector(date);
