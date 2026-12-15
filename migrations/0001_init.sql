-- 国家队资金监控 · D1 数据库初始化
-- 运行方式：wrangler d1 execute national-team-db --remote --file=migrations/0001_init.sql

-- 北向资金分钟级数据（timestamp 格式：YYYY-MM-DD HH:MM）
CREATE TABLE IF NOT EXISTS north_flow (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  timestamp TEXT NOT NULL UNIQUE,
  hgt REAL NOT NULL,
  sgt REAL NOT NULL,
  total REAL NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_north_flow_date ON north_flow(date);
CREATE INDEX IF NOT EXISTS idx_north_flow_ts ON north_flow(timestamp);

-- 行业板块每日行情（申万一级）
CREATE TABLE IF NOT EXISTS sector_quote (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  change_pct REAL,
  turnover REAL,
  main_inflow REAL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(date, code)
);
CREATE INDEX IF NOT EXISTS idx_sector_quote_date ON sector_quote(date);

-- ETF 每日成交额与涨跌幅快照
CREATE TABLE IF NOT EXISTS etf_daily (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  date TEXT NOT NULL,
  volume REAL,
  price REAL,
  change_pct REAL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(code, date)
);
CREATE INDEX IF NOT EXISTS idx_etf_daily_date ON etf_daily(date);
CREATE INDEX IF NOT EXISTS idx_etf_daily_code_date ON etf_daily(code, date);
