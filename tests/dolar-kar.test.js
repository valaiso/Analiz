// Dolar varlıkların takip başlangıcından beri kârı: kartta dolar bazında (kur etkisi hariç), TL toplamlarda
// kur dahil. Başlangıçta elde olup alışı işlem geçmişinde görünmeyen adetlerin satışı başlangıç değeriyle
// eşleşir. Kodlar ve tutarlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { DB } = await import('../assets/js/data.js');
const store = await import('../assets/js/store.js');
const { cashflowCalendar } = await import('../assets/js/insights.js');
const { addSiteMarketMetrics } = await import('../assets/js/asset-groups.js');

const near = (actual, expected, eps = 1e-6) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} ≠ ${expected}`);

// Başlangıç 3 Kasım (kur 50); son veri günü 18 Aralık (kur 51,4).
DB.calendar = ['2026-11-03', '2026-12-15', '2026-12-16', '2026-12-18'];
DB.indexOf = new Map(DB.calendar.map((d, i) => [d, i]));
DB.benchmarks = { USDTRY: { values: [50, 51, 51.2, 51.4] } };
DB.byCode = new Map(['ETFA', 'ETFB', 'ETFC'].map((code) => [code, { code, kind: 'US_ETF', currency: 'USD' }]));
DB.meta = { lastDataDate: '2026-12-18' };
const START = '2026-11-03';

test('Alışı geçmişte görünmeyen başlangıç adetleri satılınca başlangıç değeriyle eşleşir', () => {
  // ETFA: başlangıçta 3 adet (100 $, kur 50) var ama alışı işlem geçmişinde yok; 1 adet sonradan alındı.
  const baseline = { ETFA: { units: 3, unitTRY: 100 * 50 }, ETFC: { units: 1, unitTRY: 100 * 50 } };
  const calc = cashflowCalendar([
    { date: '2026-12-15', code: 'ETFA', type: 'AL', units: 1, price: 98 },
    { date: '2026-12-16', code: 'ETFA', type: 'SAT', units: 4, price: 97 },
    // ETFC: fotoğrafta 1 adet var, 2 adet satılmış: yalnızca 1 adet eşleşir, satış eşleşmemiş sayılır.
    { date: '2026-12-16', code: 'ETFC', type: 'SAT', units: 2, price: 101 },
  ], START, baseline);
  const [etfa, etfc] = calc.realizedSales;
  near(etfa.amount, 4 * 97 * 51.2 - (3 * 100 * 50 + 98 * 51));
  assert.equal(etfa.unmatched, false);
  near(etfc.amount, 101 * 51.2 - 100 * 50);
  assert.equal(etfc.unmatched, true);
  assert.equal(calc.sinceStart.ETFA, undefined);
});

test('Başlangıçtan beri maliyet dolar olarak da tutulur: başlangıç değeri başlangıç kuruyla, alımlar alış fiyatıyla', () => {
  const calc = cashflowCalendar([
    { date: '2026-10-01', code: 'ETFB', type: 'AL', units: 2, price: 190 },
    { date: '2026-12-15', code: 'ETFB', type: 'AL', units: 1, price: 210 },
    { date: '2026-12-16', code: 'ETFB', type: 'SAT', units: 1, price: 205 },
  ], START, { ETFB: { units: 2, unitTRY: 200 * 50 } });
  // Satıştan önce 3 adet: 2 × 200 $ + 210 $ = 610 $ (ortalama 203,33 $); 1 adet satıldı.
  near(calc.sinceStart.ETFB.units, 2);
  near(calc.sinceStart.ETFB.costNative, 610 * 2 / 3, 1e-9);
  near(calc.sinceStart.ETFB.cost, (2 * 200 * 50 + 210 * 51) * 2 / 3, 1e-9);
});

const position = (units) => ({
  code: 'ETFA', units, price: 97, avgCost: 98, currency: 'USD', kind: 'US_ETF',
  // New York seansı açılmadan yapılan tarama: fiyat Midas'ınki (97 $) kalır.
  midasStockSnapshot: true, midasSnapshotCapturedAt: '2026-12-18T13:00:00.000Z',
});

test('Kartta dolar varlığın toplam kârı dolar bazında; TL kârı kur farkını içerir', () => {
  store.setSetting('trackingStart', START);
  store.setTrackingBaseline(START, { ETFA: { units: 2, unitTRY: 100 * 50, midasCost: 2 * 98 * 50 } });
  const [row] = addSiteMarketMetrics([position(2)]);
  near(row.marketValueTRY, 2 * 97 * 51.4);
  near(row.totalPLTRY, 2 * 97 * 51.4 - 2 * 100 * 50, 0.006);       // TL: fiyat düştü ama kur arttı
  near(row.totalPct, row.totalPLTRY / (2 * 100 * 50) * 100, 1e-9);
  near(row.totalPLNative, 2 * 97 - 2 * 100, 1e-9);                  // dolar: −6 $
  near(row.totalPctNative, -3, 1e-9);
  near(row.sinceStartUnitCost, 100, 1e-9);
  assert.equal(row.sinceStartDate, START);
});

test('Satış/alım sonrası defterdeki dolar maliyeti kullanılır', () => {
  // 2 başlangıç adedi (200 $) + 1 adet 102 $'dan alındı (kur 51).
  store.syncSinceStartLedger({ positions: { ETFA: { units: 3, cost: 2 * 100 * 50 + 102 * 51, costNative: 302 } }, realized: [] });
  const [row] = addSiteMarketMetrics([position(3)]);
  near(row.totalPLNative, 3 * 97 - 302, 1e-9);
  near(row.totalPctNative, (3 * 97 - 302) / 302 * 100, 1e-9);
  near(row.totalPLTRY, 3 * 97 * 51.4 - (2 * 100 * 50 + 102 * 51), 0.006);
});

// ETFB başlangıçta yoktu: 15 Aralık'ta (kur 51) 2 adet 200 $'dan alındı; bugün 198 $, kur 51,4.
const later = (units, extra = {}) => ({
  code: 'ETFB', units, price: 198, avgCost: 200, currency: 'USD', kind: 'US_ETF',
  midasStockSnapshot: true, midasSnapshotCapturedAt: '2026-12-18T13:00:00.000Z', ...extra,
});

test('Başlangıçtan sonra ilk kez alınan dolar varlık: TL kârı kur farkını içerir, karttaki dolar kârı değişmez', () => {
  store.syncSinceStartLedger({ positions: { ETFB: { units: 2, cost: 2 * 200 * 51, costNative: 400 } }, realized: [] });
  const [row] = addSiteMarketMetrics([later(2)]);
  near(row.totalPLTRY, 2 * 198 * 51.4 - 2 * 200 * 51, 0.006);
  near(row.totalPct, row.totalPLTRY / (2 * 200 * 51) * 100, 1e-9);
  near(row.totalPLNative, 2 * (198 - 200), 1e-9);
  near(row.totalPctNative, -1, 1e-9);
  // Stopaj ve gün başı maliyeti eski tabanla (Midas maliyeti, bugünkü kur) kalır.
  near(row.purchasePLTRY, 2 * (198 - 200) * 51.4, 1e-6);
  // Kart "3 Kasım'dan ort." değil, alış ortalamasını yazar.
  assert.equal(row.totalSinceTrackingStart, undefined);
});

test('Sonradan alınan dolar varlıkta defter adetle uyuşmuyorsa ya da varlık TL ise hesap eskisi gibi kalır', () => {
  // Emirler henüz okunmadı: 3 adet görünüyor, defterde 2 adet var.
  const [unread] = addSiteMarketMetrics([later(3)]);
  near(unread.totalPLTRY, 3 * (198 - 200) * 51.4, 1e-6);
  assert.equal(unread.purchasePLTRY, undefined);
  store.syncSinceStartLedger({ positions: { HSSY: { units: 10, cost: 1005, costNative: 1005 } }, realized: [] });
  const [share] = addSiteMarketMetrics([later(10, { code: 'HSSY', price: 110, avgCost: 100, currency: 'TRY', kind: 'HISSE' })]);
  near(share.totalPLTRY, 100, 1e-6);
  const [noLedger] = addSiteMarketMetrics([later(2)]);
  near(noLedger.totalPLTRY, 2 * (198 - 200) * 51.4, 1e-6);
});

test('Defter yeniden yazılınca taramadan önceki satışların kâr farkı son taramanın defterine işlenir', () => {
  const scan = '2026-12-18T13:00:00.000Z';
  const sale = (date, amount) => ({ date, code: 'ETFA', amount, unmatched: false });
  // Tarama anındaki defter: o anki maliyet defterinin satış kârlarıyla (−2).
  store.syncSinceStartLedger({ positions: {}, realized: [sale('2026-12-16', -2)] });
  store.updateMidasBaseline({ key: `${scan}|`, at: scan, total: 1000 }, null);
  store.attachBaselineBook(`${scan}|`, { cash: 500, cost: 400, realized: -2 });
  // Daha önceki satışın kârı düzeldi (−2 → −330); tarama günü ve sonrası satışlar deftere eklenmez.
  assert.equal(store.syncSinceStartLedger({
    positions: {}, realized: [sale('2026-12-16', -330), sale('2026-12-18', 15), sale('2026-12-19', 7)],
  }), true);
  near(store.midasBaselineState().book.realized, -330, 1e-9);
  // Aynı defter ikinci kez yazılmaz ve defteri değiştirmez.
  assert.equal(store.syncSinceStartLedger({
    positions: {}, realized: [sale('2026-12-16', -330), sale('2026-12-18', 15), sale('2026-12-19', 7)],
  }), false);
  near(store.midasBaselineState().book.realized, -330, 1e-9);
});

// Bugünkü işlemler ve bugün alınan adetler: kartın günlük tutarı ve yüzdesi dolar fiyat farkıyla.
const { applyDailyMarketTransactions } = await import('../assets/js/asset-groups.js');
const usdRow = (units) => ({
  code: 'ETFA', units, price: 102, currency: 'USD', kind: 'US_ETF',
  // Site hesabı: dün kapanış 100 $ (kur 51,2), bugün 102 $ (kur 51,4).
  dailyPLNative: units * (102 - 100), dailyUnitPriceNowTRY: 102 * 51.4, dailyUnitPricePrevTRY: 100 * 51.2,
  marketValueTRY: units * 102 * 51.4,
});

test('Bugün işlem gören dolar varlığın günlük kârı dolar bazında; TL tutarı kur farkını içerir', () => {
  const tx = { source: 'midas', date: '2026-12-18', code: 'ETFA', type: 'AL', units: 1, price: 101, currency: 'USD' };
  const [row] = applyDailyMarketTransactions([usdRow(3)], [tx], '2026-12-18').rows;
  // 2 eski adet 100 → 102 $, 1 yeni adet 101 → 102 $.
  near(row.dailyPLNative, 2 * (102 - 100) + (102 - 101), 1e-9);
  near(row.dailyPct, (2 * 2 + 1) / (2 * 100) * 100, 1e-9);
  near(row.dailyPLTRY, 3 * (102 * 51.4 - 100 * 51.2) + (100 * 51.2 - 101 * 51.4), 1e-6);
});

test('Bugün alınan dolar adetleri (emir okunmadan): günlük kâr dolar alış maliyetinden', () => {
  // Gün başı 2 adet (Midas maliyeti 2 × 95 $ dünkü kurla); bugün 1 adet 101 $'dan alındı.
  const row = { ...usdRow(3), purchasePLTRY: 3 * 102 * 51.4 - (2 * 95 + 101) * 51.4 };
  const [out] = applyDailyMarketTransactions([row], [], '2026-12-18', {
    openingRows: { ETFA: { units: 2, midasCost: 2 * 95 * 51.2 } },
  }).rows;
  near(out.dailyPLNative, 2 * (102 - 100) + (102 - 101), 1e-9);
  near(out.dailyPct, 5 / (2 * 100 + 101) * 100, 1e-9);
});

test('Seans içinde taranan BIST hissesi kapanıştan biraz farklıysa veri kontrolü uyarmaz; fon yine kuruşuna bakılır', async () => {
  const { runDataChecks } = await import('../assets/js/verify.js');
  const { loadHistories } = await import('../assets/js/data.js');
  DB.byCode.set('HSSX', { code: 'HSSX', kind: 'HISSE', currency: 'TRY' });
  DB.byCode.set('FNX', { code: 'FNX', kind: 'YAT', currency: 'TRY' });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({
    ok: true,
    json: async () => (String(url).includes('HSSX') ? { i: 0, p: [100, 107.5, 108, 109.3] } : { i: 0, p: [5, 5.1, 5.2, 5.312] }),
  });
  try { await loadHistories(['HSSX', 'FNX']); } finally { globalThis.fetch = realFetch; }
  const snapshot = { stockCapturedAt: '2026-12-18T13:33:00.000Z' };
  const check = (rows) => runDataChecks({ snapshot, rows }).checks.find((c) => c.title === 'Fiyatlar Midas ile uyumlu');
  // Hisse: tarama 16:33'te ₺109, kapanış ₺109,30.
  assert.equal(check([{ code: 'HSSX', kind: 'HISSE', currency: 'TRY', units: 10, price: 109.3, midasPrice: 109 }]).status, 'ok');
  // Fon: TEFAS fiyatı 5,312, Midas 5,30 (yarım kuruştan fazla fark).
  const fund = check([{ code: 'FNX', kind: 'YAT', currency: 'TRY', units: 10, price: 5.312, midasPrice: 5.3 }]);
  assert.equal(fund.status, 'warn');
  assert.match(fund.detail, /FNX: Midas ₺5\.3, TEFAS ₺5\.312/);
});
