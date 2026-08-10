/**
 * مرصد المتداولين — الخادم الوسيط (Proxy)
 * ------------------------------------------------------------
 * وظيفته: يجلب البيانات العامة من باينس ويمررها للصفحة.
 * السبب: المتصفح لا يستطيع الاتصال بباينس مباشرة (حماية CORS).
 *
 * لا يحتاج مفتاح API ولا حسابك في باينس — كل البيانات المستخدمة عامة.
 *
 * ⚠️ مهم: نقاط الاتصال أدناه غير موثّقة رسمياً من باينس وقد تتغير.
 *    إذا توقفت البيانات، افتح صفحة Copy Trading في متصفحك،
 *    اضغط F12 → تبويب Network → Fetch/XHR، ثم انسخ الرابط الجديد
 *    وضعه في بلوك ENDPOINTS بالأسفل. لا شيء آخر يحتاج تعديل.
 */

const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const BASE = 'https://www.binance.com';

/* ============================================================
   بلوك نقاط الاتصال — المكان الوحيد الذي قد تحتاج تعديله
   لكل عملية نجرّب أكثر من مسار بالترتيب، وأول واحد ينجح يُعتمد.
   ============================================================ */
const ENDPOINTS = {
  // البحث + قائمة الأفضل (نفس النقطة، تختلف بمعاملات الطلب)
  search: [
    { method: 'POST', url: '/bapi/futures/v1/public/future/copy-trade/lead-portfolio/search' },
    { method: 'POST', url: '/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/search' },
  ],
  // تفاصيل المتداول
  detail: [
    { method: 'GET', url: '/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/detail?portfolioId={id}' },
    { method: 'GET', url: '/bapi/futures/v1/public/future/copy-trade/lead-portfolio/detail?portfolioId={id}' },
  ],
  // المراكز المفتوحة حالياً
  openPositions: [
    { method: 'GET', url: '/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/position?portfolioId={id}' },
    { method: 'GET', url: '/bapi/futures/v1/public/future/copy-trade/lead-portfolio/position?portfolioId={id}' },
  ],
  // الصفقات المغلقة (سجل المراكز)
  closedTrades: [
    { method: 'GET', url: '/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/position-history?portfolioId={id}&pageNumber=1&pageSize=20' },
    { method: 'POST', url: '/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/position-history', body: { pageNumber: 1, pageSize: 20, portfolioId: '{id}' } },
  ],
  // الأداء (ROI / PnL لفترة)
  performance: [
    { method: 'GET', url: '/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/performance?portfolioId={id}&timeRange=90D' },
  ],
};

const HEADERS = {
  'accept': 'application/json, text/plain, */*',
  'accept-language': 'en-US,en;q=0.9',
  'content-type': 'application/json',
  'clienttype': 'web',
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'referer': 'https://www.binance.com/en/copy-trading',
  'origin': 'https://www.binance.com',
};

/* ---------------- ذاكرة مؤقتة بسيطة (تقلل الطلبات وتمنع الحظر) ---------------- */
const cache = new Map();
async function cached(key, ttlMs, producer) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await producer();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/* ---------------- استدعاء باينس مع تجربة عدة مسارات ---------------- */
function fill(obj, id) {
  return JSON.parse(JSON.stringify(obj).replace(/\{id\}/g, String(id)));
}

async function callBinance(candidates, { id, body: extraBody } = {}) {
  const errors = [];
  for (const raw of candidates) {
    const cand = id ? fill(raw, id) : raw;
    try {
      const res = await fetch(BASE + cand.url, {
        method: cand.method,
        headers: HEADERS,
        body:
          cand.method === 'POST'
            ? JSON.stringify({ ...(cand.body || {}), ...(extraBody || {}) })
            : undefined,
      });
      const text = await res.text();
      if (!res.ok) { errors.push(`${res.status} ${cand.url}`); continue; }
      let json;
      try { json = JSON.parse(text); } catch { errors.push(`رد غير JSON من ${cand.url}`); continue; }
      if (json.success === false) { errors.push(json.message || `رفض من ${cand.url}`); continue; }
      return json.data !== undefined ? json.data : json;
    } catch (e) {
      errors.push(`${cand.url}: ${e.message}`);
    }
  }
  const err = new Error('تعذّر جلب البيانات من باينس. غالباً تغيّرت نقطة الاتصال أو تم حظر السيرفر مؤقتاً.');
  err.details = errors;
  throw err;
}

/* ---------------- توحيد شكل البيانات (أسماء الحقول تختلف) ---------------- */
const num = (...v) => {
  for (const x of v) {
    const n = Number(x);
    if (x !== null && x !== undefined && x !== '' && Number.isFinite(n)) return n;
  }
  return null;
};
const pct = (v) => (v === null ? null : Math.abs(v) <= 1.5 ? v * 100 : v);

function normTrader(p = {}) {
  return {
    id: p.leadPortfolioId || p.portfolioId || p.id || null,
    nickname: p.nickname || p.userName || p.name || 'بدون اسم',
    avatar: p.avatarUrl || p.userPhotoUrl || null,
    roi: pct(num(p.roi, p.totalRoi, p.roiValue)),
    pnl: num(p.pnl, p.totalPnl, p.pnlValue),
    winRate: pct(num(p.winRate, p.winningRate, p.winRatio)),
    copiers: num(p.currentCopyCount, p.copyCount, p.followerCount),
    aum: num(p.aumAmount, p.aum),
    badge: p.badgeName || p.status || null,
  };
}

function normClosed(t = {}) {
  const openTime = num(t.opened, t.openTime, t.startTime, t.createTime, t.entryTime);
  const closeTime = num(t.closed, t.closeTime, t.endTime, t.updateTime, t.exitTime);
  return {
    symbol: t.symbol || t.pair || '—',
    side: (t.positionSide || t.side || t.direction || '').toString().toUpperCase(),
    leverage: num(t.leverage, t.maxLeverage),
    entryPrice: num(t.avgCost, t.entryPrice, t.openPrice, t.avgEntryPrice),
    exitPrice: num(t.avgClosePrice, t.closePrice, t.exitPrice),
    pnl: num(t.closingPnl, t.realizedPnl, t.pnl, t.netProfit),
    roi: pct(num(t.roi, t.closingPnlRate, t.pnlRate, t.roe)),
    openTime,
    closeTime,
  };
}

function normOpen(t = {}) {
  return {
    symbol: t.symbol || t.pair || '—',
    side: (t.positionSide || t.side || '').toString().toUpperCase(),
    leverage: num(t.leverage),
    entryPrice: num(t.entryPrice, t.avgCost, t.openPrice),
    markPrice: num(t.markPrice, t.currentPrice),
    pnl: num(t.unrealizedProfit, t.pnl, t.unrealizedPnl),
    roi: pct(num(t.roe, t.roi, t.pnlRate)),
    openTime: num(t.updateTime, t.openTime, t.createTime, t.opened),
  };
}

const listOf = (d) =>
  Array.isArray(d) ? d
  : Array.isArray(d?.list) ? d.list
  : Array.isArray(d?.data) ? d.data
  : Array.isArray(d?.records) ? d.records
  : Array.isArray(d?.positions) ? d.positions
  : [];

/* ============================ المسارات ============================ */

// أفضل 10 متداولين
app.get('/api/top', async (req, res) => {
  const range = req.query.range || '30D';
  try {
    const data = await cached(`top:${range}`, 60_000, () =>
      callBinance(ENDPOINTS.search, {
        body: {
          pageNumber: 1, pageSize: 10, timeRange: range,
          dataType: 'ROI', favoriteOnly: false, hideFull: false,
          nickname: '', order: 'DESC', sortType: 'ROI',
        },
      })
    );
    res.json({ traders: listOf(data).map(normTrader).filter((t) => t.id) });
  } catch (e) {
    res.status(502).json({ error: e.message, details: e.details });
  }
});

// بحث بالاسم
app.get('/api/search', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ traders: [] });
  try {
    const data = await cached(`search:${q}`, 30_000, () =>
      callBinance(ENDPOINTS.search, {
        body: {
          pageNumber: 1, pageSize: 20, timeRange: '30D',
          dataType: 'ROI', favoriteOnly: false, hideFull: false,
          nickname: q, order: 'DESC', sortType: 'ROI',
        },
      })
    );
    const all = listOf(data).map(normTrader).filter((t) => t.id);
    const needle = q.toLowerCase();
    const exact = all.filter((t) => t.nickname.toLowerCase().includes(needle));
    res.json({ traders: exact.length ? exact : all });
  } catch (e) {
    res.status(502).json({ error: e.message, details: e.details });
  }
});

// كل بيانات متداول واحد
app.get('/api/trader/:id', async (req, res) => {
  const id = req.params.id;
  try {
    const [detail, closed, open, perf] = await Promise.allSettled([
      cached(`d:${id}`, 60_000, () => callBinance(ENDPOINTS.detail, { id })),
      cached(`c:${id}`, 30_000, () => callBinance(ENDPOINTS.closedTrades, { id })),
      cached(`o:${id}`, 20_000, () => callBinance(ENDPOINTS.openPositions, { id })),
      cached(`p:${id}`, 300_000, () => callBinance(ENDPOINTS.performance, { id })),
    ]);

    const val = (r) => (r.status === 'fulfilled' ? r.value : null);
    const closedList = listOf(val(closed)).map(normClosed)
      .sort((a, b) => (b.closeTime || 0) - (a.closeTime || 0))
      .slice(0, 10);

    if (!val(detail) && !closedList.length && !listOf(val(open)).length) {
      return res.status(502).json({
        error: 'لم تصل أي بيانات لهذا المتداول. غالباً محفظته مخفية، أو تغيّرت نقاط الاتصال.',
      });
    }

    res.json({
      trader: normTrader(val(detail) || {}),
      closed: closedList,
      open: listOf(val(open)).map(normOpen),
      performance: val(perf) || null,
      hiddenHistory: closedList.length === 0,
      fetchedAt: Date.now(),
    });
  } catch (e) {
    res.status(502).json({ error: e.message, details: e.details });
  }
});

app.get('/api/health', (_, res) => res.json({ ok: true, time: Date.now() }));

app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => console.log(`✅ يعمل على http://localhost:${PORT}`));
