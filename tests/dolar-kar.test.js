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
