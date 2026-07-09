export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ========== 路由处理 ==========

    // 首页 - 返回 HTML
    if (request.method === 'GET' && path === '/') {
      return new Response(HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }

    // OCR 识别基金持仓截图
    if (request.method === 'POST' && path === '/api/ocr') {
      return handleOCR(request, env);
    }

    // 基金估值查询
    if (request.method === 'GET' && path.startsWith('/api/estimate')) {
      return handleEstimate(request);
    }

    return new Response('Not Found', { status: 404 });
  }
};

// ========== OCR 识别 ==========
async function handleOCR(request, env) {
  try {
    const { image } = await request.json();

    if (!image) {
      return json({ error: '缺少图片数据' }, 400);
    }

    // 调用 Cloudflare Workers AI 视觉模型
    const result = await env.AI.run('@cf/meta/llama-3.2-11b-vision-instruct', {
      messages: [{
        role: 'user',
        content: [
          {
            type: 'text',
            text: `请仔细分析这张理财平台/基金APP的持仓截图，提取所有基金信息。

对于每只基金，提取以下字段：
- code: 基金代码（6位数字）
- name: 基金全称
- amount: 持有金额（元，保留2位小数，注意区分"持仓市值"和"持仓成本"两个概念，提取当前市值）
- cost: 持仓成本/买入金额（元，保留2位小数，如有显示）

请严格以JSON数组格式返回，不要包含任何其他文字，不要用markdown代码块包裹：
[
  {"code": "025209", "name": "永赢先锋半导体智选C", "amount": 22007.00, "cost": 21000.00},
  ...
]

如果无法识别任何基金，返回空数组 []。`
          },
          {
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${image}` }
          }
        ]
      }],
      max_tokens: 2048
    });

    // 解析 AI 返回的 JSON
    let funds = [];
    try {
      const text = result.response || '';
      const match = text.match(/\[[\s\S]*\]/);
      if (match) {
        funds = JSON.parse(match[0]);
      }
    } catch (e) {
      console.error('JSON parse error:', e);
    }

    return json({ success: true, funds });
  } catch (error) {
    return json({ error: error.message }, 500);
  }
}

// ========== 基金估值代理 ==========
async function handleEstimate(request) {
  const url = new URL(request.url);

  // 单个基金估值: /api/estimate/025209
  const codeMatch = url.pathname.match(/^\/api\/estimate\/(\d{6})$/);
  if (codeMatch) {
    const code = codeMatch[1];
    const result = await fetchFundEstimate(code);
    return json(result);
  }

  // 批量估值: /api/estimate?codes=025209,012345
  const codesParam = url.searchParams.get('codes');
  if (codesParam) {
    const codes = codesParam.split(',').filter(c => /^\d{6}$/.test(c));
    const results = await Promise.all(codes.map(fetchFundEstimate));
    const data = {};
    codes.forEach((code, i) => {
      data[code] = results[i];
    });
    return json(data);
  }

  return json({ error: '请提供基金代码：/api/estimate/代码 或 /api/estimate?codes=代码1,代码2' }, 400);
}

// 调用东方财富基金估值接口
async function fetchFundEstimate(code) {
  try {
    const body = new URLSearchParams({
      FCODE: code,
      deviceid: 'cf_worker',
      plat: 'web',
      product: 'EFund',
      version: '2.0.0'
    });

    const resp = await fetch('https://fundmobapi.eastmoney.com/FundMNewApi/FundMNFInfo', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Referer': 'https://fundmobapi.eastmoney.com/',
        'User-Agent': 'Mozilla/5.0'
      },
      body: body.toString()
    });

    const data = await resp.json();

    if (data.ErrCode !== 0 || !data.Datas || data.Datas.length === 0) {
      // 降级到天天基金接口
      return await fetchFundEstimateTT(code);
    }

    const fund = data.Datas[0];
    return {
      code: fund.FCODE,
      name: fund.SHORTNAME,
      nav: parseFloat(fund.NAV) || 0,               // 最新净值
      estimateNav: parseFloat(fund.GSZ) || 0,        // 估算净值
      estimateRate: parseFloat(fund.GSZZL) || 0,     // 估算涨跌幅(%)
      estimateTime: fund.GZTIME || '',                 // 估值时间
      lastNav: parseFloat(fund.DWJZ) || 0,            // 昨日净值
      navDate: fund.PDATE || '',
      source: 'eastmoney'
    };
  } catch (e) {
    console.error('EastMoney estimate error:', e);
    // 降级
    return await fetchFundEstimateTT(code);
  }
}

// 备用：天天基金 JSONP 接口
async function fetchFundEstimateTT(code) {
  try {
    const resp = await fetch(`https://fundgz.1234567.com.cn/js/${code}.js?rt=${Date.now()}`, {
      headers: {
        'Referer': 'https://fund.eastmoney.com/',
        'User-Agent': 'Mozilla/5.0'
      }
    });

    const text = await resp.text();
    const match = text.match(/jsonpgz\(({.*})\)/);
    if (!match) throw new Error('JSONP parse failed');

    const fund = JSON.parse(match[1]);
    return {
      code: fund.fundcode,
      name: fund.name,
      nav: parseFloat(fund.dwjz) || 0,
      estimateNav: parseFloat(fund.gsz) || 0,
      estimateRate: parseFloat(fund.gszzl) || 0,
      estimateTime: fund.gztime || '',
      lastNav: parseFloat(fund.dwjz) || 0,
      navDate: fund.jzrq || '',
      source: 'tiantian'
    };
  } catch (e) {
    return {
      code,
      error: '获取估值失败',
      estimateRate: 0,
      estimateNav: 0
    };
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

// ========== 前端 HTML ==========
const HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>National Team Monitor</title>
<style>
  :root {
    --bg: #0a0e17;
    --card-bg: #111827;
    --border: #1e293b;
    --text: #e2e8f0;
    --text-secondary: #94a3b8;
    --accent: #3b82f6;
    --accent-hover: #2563eb;
    --green: #22c55e;
    --red: #ef4444;
    --radius: 12px;
  }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif;
    background: var(--bg);
    color: var(--text);
    min-height: 100vh;
    padding: 24px;
  }
  .container { max-width: 800px; margin: 0 auto; }

  .header {
    text-align: center;
    margin-bottom: 32px;
  }
  .header h1 {
    font-size: 24px;
    font-weight: 700;
    background: linear-gradient(135deg, #3b82f6, #8b5cf6);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    margin-bottom: 8px;
  }
  .header p { color: var(--text-secondary); font-size: 14px; }

  /* 导航 */
  .nav-tabs {
    display: flex;
    gap: 8px;
    margin-bottom: 24px;
    border-bottom: 1px solid var(--border);
    padding-bottom: 0;
  }
  .nav-tab {
    padding: 8px 20px;
    border: none;
    background: none;
    color: var(--text-secondary);
    font-size: 14px;
    cursor: pointer;
    border-bottom: 2px solid transparent;
    transition: all 0.2s;
    font-family: inherit;
  }
  .nav-tab.active {
    color: var(--accent);
    border-bottom-color: var(--accent);
  }
  .nav-tab:hover { color: var(--text); }

  /* 面板 */
  .panel { display: none; }
  .panel.active { display: block; }

  /* 卡片 */
  .card {
    background: var(--card-bg);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 20px;
    margin-bottom: 16px;
  }
  .card-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    margin-bottom: 12px;
  }
  .card-title { font-size: 16px; font-weight: 600; }
  .card-badge {
    font-size: 12px;
    padding: 2px 8px;
    border-radius: 99px;
    background: rgba(59, 130, 246, 0.15);
    color: var(--accent);
  }

  /* 按钮 */
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 16px;
    border: none;
    border-radius: 8px;
    font-size: 13px;
    font-family: inherit;
    cursor: pointer;
    transition: all 0.2s;
  }
  .btn-primary { background: var(--accent); color: #fff; }
  .btn-primary:hover { background: var(--accent-hover); }
  .btn-secondary { background: var(--border); color: var(--text); }
  .btn-secondary:hover { background: #334155; }
  .btn-ghost {
    background: none;
    color: var(--text-secondary);
    padding: 4px 8px;
    font-size: 12px;
  }
  .btn-ghost:hover { color: var(--red); }
  .btn-sm { padding: 4px 10px; font-size: 12px; }

  /* 输入框 */
  .input-row {
    display: flex;
    gap: 8px;
    margin-bottom: 16px;
  }
  .input {
    flex: 1;
    padding: 10px 14px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    color: var(--text);
    font-size: 14px;
    font-family: inherit;
    outline: none;
  }
  .input:focus { border-color: var(--accent); }
  .input::placeholder { color: #475569; }

  /* 估值数据 */
  .fund-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 0;
    border-bottom: 1px solid var(--border);
    gap: 12px;
  }
  .fund-row:last-child { border-bottom: none; }
  .fund-info { flex: 1; min-width: 0; }
  .fund-name {
    font-size: 14px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .fund-code {
    font-size: 12px;
    color: var(--text-secondary);
    margin-top: 2px;
  }
  .fund-metrics { text-align: right; min-width: 140px; }
  .fund-rate {
    font-size: 16px;
    font-weight: 600;
  }
  .fund-rate.up { color: var(--green); }
  .fund-rate.down { color: var(--red); }
  .fund-amount {
    font-size: 12px;
    color: var(--text-secondary);
    margin-top: 2px;
  }
  .fund-est-pnl {
    font-size: 12px;
    margin-top: 2px;
  }
  .fund-est-pnl.up { color: var(--green); }
  .fund-est-pnl.down { color: var(--red); }

  /* 汇总 */
  .summary {
    background: var(--card-bg);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 16px 20px;
    margin-top: 16px;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .summary-label { color: var(--text-secondary); font-size: 13px; }
  .summary-value { font-size: 18px; font-weight: 700; margin-top: 4px; }
  .summary-pnl { text-align: right; }
  .summary-pnl.up { color: var(--green); }
  .summary-pnl.down { color: var(--red); }

  /* 上传区 */
  .upload-zone {
    border: 2px dashed var(--border);
    border-radius: var(--radius);
    padding: 40px;
    text-align: center;
    cursor: pointer;
    transition: all 0.2s;
    margin-bottom: 16px;
  }
  .upload-zone:hover { border-color: var(--accent); background: rgba(59,130,246,0.05); }
  .upload-zone.dragover { border-color: var(--accent); background: rgba(59,130,246,0.1); }
  .upload-icon { font-size: 32px; margin-bottom: 8px; opacity: 0.5; }
  .upload-text { color: var(--text-secondary); font-size: 14px; }
  .upload-hint { color: #475569; font-size: 12px; margin-top: 4px; }

  /* OCR 结果 */
  .ocr-result { margin-top: 16px; }
  .ocr-fund-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px;
    background: var(--bg);
    border-radius: 8px;
    margin-bottom: 8px;
  }
  .ocr-fund-name { font-size: 14px; font-weight: 500; }
  .ocr-fund-detail { font-size: 12px; color: var(--text-secondary); }

  /* 加载动画 */
  .loading {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    color: var(--text-secondary);
    font-size: 13px;
  }
  .spinner {
    width: 16px; height: 16px;
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin 0.6s linear infinite;
    margin-right: 8px;
  }
  @keyframes spin { to { transform: rotate(360deg); } }

  /* 空状态 */
  .empty {
    text-align: center;
    padding: 40px 20px;
    color: var(--text-secondary);
    font-size: 14px;
  }

  /* Toast */
  .toast {
    position: fixed;
    top: 20px;
    left: 50%;
    transform: translateX(-50%);
    padding: 12px 24px;
    border-radius: 8px;
    font-size: 13px;
    z-index: 100;
    animation: fadeInOut 2.5s ease forwards;
    pointer-events: none;
  }
  .toast.success { background: #065f46; color: #a7f3d0; }
  .toast.error { background: #7f1d1d; color: #fecaca; }
  @keyframes fadeInOut {
    0% { opacity: 0; transform: translateX(-50%) translateY(-10px); }
    10% { opacity: 1; transform: translateX(-50%) translateY(0); }
    80% { opacity: 1; }
    100% { opacity: 0; }
  }

  /* 响应式 */
  @media (max-width: 640px) {
    body { padding: 12px; }
    .card { padding: 14px; }
    .fund-row { flex-direction: column; align-items: flex-start; }
    .fund-metrics { text-align: left; }
  }
</style>
</head>
<body>
<div class="container">
  <div class="header">
    <h1>National Team Monitor</h1>
    <p>国家队赛事监控 · 基金实时估值</p>
  </div>

  <div class="nav-tabs">
    <button class="nav-tab active" data-panel="fund">基金估值</button>
    <button class="nav-tab" data-panel="ocr">截图识别</button>
  </div>

  <!-- 基金估值面板 -->
  <div id="panel-fund" class="panel active">
    <div class="input-row">
      <input
        type="text"
        class="input"
        id="fund-input"
        placeholder="输入基金代码（如 025209），按回车添加"
      />
      <button class="btn btn-primary" id="btn-add">添加</button>
      <button class="btn btn-secondary" id="btn-refresh">刷新估值</button>
    </div>

    <div id="fund-list">
      <div class="empty">暂未添加基金。输入代码添加，或切换到「截图识别」上传持仓截图</div>
    </div>

    <div id="summary" class="summary" style="display:none">
      <div>
        <div class="summary-label">持仓总市值</div>
        <div class="summary-value" id="total-value">--</div>
      </div>
      <div class="summary-pnl" id="summary-pnl-container">
        <div class="summary-label">今日估算盈亏</div>
        <div class="summary-value summary-pnl" id="total-pnl">--</div>
      </div>
      <div>
        <div class="summary-label">基金数量</div>
        <div class="summary-value" id="total-count" style="font-size:14px;color:var(--text-secondary)">--</div>
      </div>
    </div>
  </div>

  <!-- 截图识别面板 -->
  <div id="panel-ocr" class="panel">
    <div class="upload-zone" id="upload-zone">
      <div class="upload-icon">📸</div>
      <div class="upload-text">点击或拖拽上传基金持仓截图</div>
      <div class="upload-hint">支持支付宝、天天基金、蛋卷基金等理财平台截图</div>
      <input type="file" id="file-input" accept="image/*" style="display:none" />
    </div>
    <div class="loading" id="ocr-loading" style="display:none">
      <div class="spinner"></div> AI 正在识别持仓信息...
    </div>
    <div id="ocr-result" class="ocr-result"></div>
    <button class="btn btn-primary" id="btn-import-all" style="display:none;margin-top:12px">
      全部导入到基金列表
    </button>
  </div>
</div>

<script>
// ========== 状态管理 ==========
const STORAGE_KEY = 'ntm_funds';
let funds = []; // [{ code, name, amount, cost, estimateRate, estimateNav, nav, source }]
let ocrFunds = [];

function loadFunds() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    funds = raw ? JSON.parse(raw) : [];
  } catch { funds = []; }
}

function saveFunds() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(funds));
}

// ========== UI 切换 ==========
document.querySelectorAll('.nav-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    const panelName = tab.dataset.panel;
    document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('panel-' + panelName).classList.add('active');
  });
});

// ========== 添加基金 ==========
const fundInput = document.getElementById('fund-input');
const btnAdd = document.getElementById('btn-add');
const btnRefresh = document.getElementById('btn-refresh');

async function addFund(code) {
  code = String(code).trim();
  if (!/^\d{6}$/.test(code)) {
    toast('请输入6位基金代码', 'error');
    return;
  }
  if (funds.find(f => f.code === code)) {
    toast('该基金已在列表中', 'error');
    return;
  }

  // 先获取基金估值
  const result = await estimateSingle(code);
  if (result.error) {
    toast('未查询到该基金，请检查代码', 'error');
    return;
  }

  funds.push({
    code: result.code,
    name: result.name || '未知基金',
    amount: parseFloat(prompt('请输入持有金额（元）：', '0')) || 0,
    cost: parseFloat(prompt('请输入持仓成本（元，无则留空）：', '0')) || 0,
  });

  saveFunds();
  await refreshAllFunds();
  fundInput.value = '';
}

fundInput.addEventListener('keydown', async (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const code = fundInput.value.trim();
    if (!code) return;
    await addFund(code);
  }
});

btnAdd.addEventListener('click', async () => {
  const code = fundInput.value.trim();
  if (!code) return;
  await addFund(code);
});

btnRefresh.addEventListener('click', () => refreshAllFunds());

// ========== 估值查询 ==========
async function estimateBatch(codes) {
  const resp = await fetch('/api/estimate?codes=' + codes.join(','));
  return await resp.json();
}

async function estimateSingle(code) {
  const resp = await fetch('/api/estimate/' + code);
  return await resp.json();
}

async function refreshAllFunds() {
  if (funds.length === 0) {
    renderFundList();
    return;
  }

  btnRefresh.textContent = '刷新中...';
  btnRefresh.disabled = true;

  const codes = funds.map(f => f.code);
  const data = await estimateBatch(codes);

  for (const f of funds) {
    const est = data[f.code];
    if (est && !est.error) {
      f.estimateRate = est.estimateRate;
      f.estimateNav = est.estimateNav;
      f.nav = est.nav;
      f.name = est.name || f.name;
      f.source = est.source;
      f.estimateTime = est.estimateTime;
    }
  }

  saveFunds();
  renderFundList();

  btnRefresh.textContent = '刷新估值';
  btnRefresh.disabled = false;
}

// ========== 渲染基金列表 ==========
function renderFundList() {
  const container = document.getElementById('fund-list');
  const summary = document.getElementById('summary');

  if (funds.length === 0) {
    container.innerHTML = '<div class="empty">暂未添加基金。输入代码添加，或切换到「截图识别」上传持仓截图</div>';
    summary.style.display = 'none';
    return;
  }

  let totalAmount = 0;
  let totalEstPnl = 0;

  const rows = funds.map((f, i) => {
    const rate = f.estimateRate || 0;
    const amount = f.amount || 0;
    const cost = f.cost || 0;
    const direction = rate >= 0 ? 'up' : 'down';
    const sign = rate >= 0 ? '+' : '';

    // 估算盈亏：持有金额 × 涨跌幅
    const estPnl = amount * (rate / 100);
    const estPnlDir = estPnl >= 0 ? 'up' : 'down';
    const estPnlSign = estPnl >= 0 ? '+' : '';

    totalAmount += amount;
    totalEstPnl += estPnl;

    // 累计盈亏（如有成本）
    let totalPnlStr = '';
    if (cost > 0) {
      const totalPnl = amount - cost;
      const tpDir = totalPnl >= 0 ? 'up' : 'down';
      const tpSign = totalPnl >= 0 ? '+' : '';
      totalPnlStr = '<div class="fund-amount">累计 ' + tpSign + totalPnl.toFixed(2) + '</div>';
    }

    return \`
      <div class="fund-row">
        <div class="fund-info">
          <div class="fund-name">\${f.name} <span class="card-badge">\${f.code}</span></div>
          <div class="fund-code">
            净值 \${f.nav ? f.nav.toFixed(4) : '--'}
            · 估值 \${f.estimateNav ? f.estimateNav.toFixed(4) : '--'}
            \${f.source ? ' · 来源:'+(f.source==='eastmoney'?'东方财富':'天天基金') : ''}
          </div>
        </div>
        <div style="text-align:right;min-width:80px">
          <div class="fund-amount" style="color:var(--text)">¥\${amount.toFixed(2)}</div>
          \${totalPnlStr}
        </div>
        <div class="fund-metrics">
          <div class="fund-rate \${direction}">\${sign}\${rate.toFixed(2)}%</div>
          <div class="fund-est-pnl \${estPnlDir}">估算 \${estPnlSign}\${Math.abs(estPnl).toFixed(2)}</div>
        </div>
        <button class="btn-ghost" onclick="removeFund(\${i})">删除</button>
      </div>
    \`;
  }).join('');

  container.innerHTML = \`
    <div class="card">\${rows || '<div class="empty">暂未添加基金</div>'}</div>
  \`;

  summary.style.display = 'flex';
  document.getElementById('total-value').textContent = '¥' + totalAmount.toFixed(2);

  const totalDir = totalEstPnl >= 0 ? 'up' : 'down';
  const totalSign = totalEstPnl >= 0 ? '+' : '';
  const pnlEl = document.getElementById('total-pnl');
  pnlEl.textContent = totalSign + totalEstPnl.toFixed(2);
  pnlEl.className = 'summary-value summary-pnl ' + totalDir;

  const pnlContainer = document.getElementById('summary-pnl-container');
  pnlContainer.querySelector('.summary-pnl').className = 'summary-pnl ' + totalDir;

  document.getElementById('total-count').textContent = funds.length + ' 只';
}

function removeFund(index) {
  funds.splice(index, 1);
  saveFunds();
  renderFundList();
  toast('已删除');
}

// ========== OCR 截图识别 ==========
const uploadZone = document.getElementById('upload-zone');
const fileInput = document.getElementById('file-input');
const ocrLoading = document.getElementById('ocr-loading');
const ocrResult = document.getElementById('ocr-result');
const btnImportAll = document.getElementById('btn-import-all');

uploadZone.addEventListener('click', () => fileInput.click());

uploadZone.addEventListener('dragover', e => {
  e.preventDefault();
  uploadZone.classList.add('dragover');
});

uploadZone.addEventListener('dragleave', () => {
  uploadZone.classList.remove('dragover');
});

uploadZone.addEventListener('drop', e => {
  e.preventDefault();
  uploadZone.classList.remove('dragover');
  const file = e.dataTransfer.files[0];
  if (file) processImage(file);
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (file) processImage(file);
});

async function processImage(file) {
  if (!file.type.startsWith('image/')) {
    toast('请上传图片文件', 'error');
    return;
  }

  // 转换为 base64
  const reader = new FileReader();
  reader.onload = async (e) => {
    const base64 = e.target.result.split(',')[1]; // 去除 data:image/...;base64, 前缀

    uploadZone.style.display = 'none';
    ocrLoading.style.display = 'flex';
    ocrResult.innerHTML = '';
    btnImportAll.style.display = 'none';

    try {
      const resp = await fetch('/api/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: base64 })
      });
      const data = await resp.json();

      ocrLoading.style.display = 'none';
      uploadZone.style.display = 'block';

      if (!data.success || data.error) {
        ocrResult.innerHTML = '<div class="empty" style="color:var(--red)">识别失败：' + (data.error || '未知错误') + '</div>';
        return;
      }

      ocrFunds = data.funds || [];

      if (ocrFunds.length === 0) {
        ocrResult.innerHTML = '<div class="empty">未能识别到基金信息。请确保截图包含持仓列表，可尝试裁剪后再上传</div>';
        return;
      }

      ocrResult.innerHTML = ocrFunds.map((f, i) => {
        const amt = f.amount || 0;
        const cst = f.cost || 0;
        return \`
          <div class="ocr-fund-item">
            <div>
              <div class="ocr-fund-name">
                \${f.name || '未知'} <span class="card-badge">\${f.code}</span>
              </div>
              <div class="ocr-fund-detail">
                持仓市值 ¥\${amt.toFixed(2)}
                \${cst > 0 ? ' · 成本 ¥' + cst.toFixed(2) : ''}
              </div>
            </div>
            <button class="btn btn-sm btn-secondary" onclick="importSingleOcr(\${i})">导入</button>
          </div>
        \`;
      }).join('');

      btnImportAll.style.display = 'inline-flex';
    } catch (e) {
      ocrLoading.style.display = 'none';
      uploadZone.style.display = 'block';
      ocrResult.innerHTML = '<div class="empty" style="color:var(--red)">请求失败：' + e.message + '</div>';
    }
  };

  reader.readAsDataURL(file);
}

function importSingleOcr(index) {
  const f = ocrFunds[index];
  if (!f.code) return;

  if (funds.find(ex => ex.code === f.code)) {
    toast('基金 ' + f.code + ' 已在列表中', 'error');
    return;
  }

  funds.push({
    code: f.code,
    name: f.name || '未知基金',
    amount: f.amount || 0,
    cost: f.cost || 0
  });

  saveFunds();
  refreshAllFunds();
  toast('已导入：' + (f.name || f.code));
}

btnImportAll.addEventListener('click', () => {
  let imported = 0;
  for (const f of ocrFunds) {
    if (!f.code || funds.find(ex => ex.code === f.code)) continue;
    funds.push({
      code: f.code,
      name: f.name || '未知基金',
      amount: f.amount || 0,
      cost: f.cost || 0
    });
    imported++;
  }

  if (imported === 0) {
    toast('没有可导入的新基金（可能已存在）', 'error');
    return;
  }

  saveFunds();
  refreshAllFunds();
  toast('已导入 ' + imported + ' 只基金');
  btnImportAll.style.display = 'none';
  ocrResult.innerHTML = '';
  ocrFunds = [];

  // 切换到基金面板
  document.querySelector('[data-panel="fund"]').click();
});

// ========== Toast 通知 ==========
function toast(msg, type = 'success') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

// ========== 初始化 ==========
loadFunds();
refreshAllFunds();
</script>
</body>
</html>`;
