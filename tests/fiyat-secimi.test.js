// Gün içinde hangi fiyat kullanılır: Yahoo BIST fiyatını ~15 dakika geriden verir. Midas okuması kotasyondan
// yeniyse Midas'ın, kotasyon okumadan yeniyse kotasyonun fiyatı geçerlidir. Kodlar ve tutarlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

// Site saati: 28 Aralık 2026 Pazartesi (İstanbul), testlerde ilerletilir.
const RealDate = Date;
let now = 0;
globalThis.Date = class extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(now); }
  static now() { return now; }
};
const at = (time) => RealDate.parse(`2026-12-28T${time}:00+03:00`);

const { DB } = await import('../assets/js/data.js');
const store = await import('../assets/js/store.js');
const { addSiteMarketMetrics, applyDailyMarketTransactions } = await import('../assets/js/asset-groups.js');
const near = (actual, expected, eps = 0.006) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} ≠ ${expected}`);

DB.calendar = ['2026-11-03', '2026-12-24', '2026-12-25'];
DB.indexOf = new Map(DB.calendar.map((d, i) => [d, i]));
DB.benchmarks = {};
DB.byCode = new Map([['HSSA', { code: 'HSSA', kind: 'HISSE', currency: 'TRY', price: 19.9, date: '2026-12-25' }]]);
DB.meta = { lastDataDate: '2026-12-25' };

// 10:07'de 1.000 adet 20,162 ₺'den alındı; Midas ortalama maliyeti 20,16 yazar.
const scan = '10:12';
const position = (extra = {}) => ({
  code: 'HSSA', units: 1000, price: 20.22, avgCost: 20.16, currency: 'TRY', kind: 'HISSE',
  midasStockSnapshot: true, midasSnapshotCapturedAt: new RealDate(at(scan)).toISOString(), ...extra,
});
const quote = (time, price, extra = {}) => ({
  code: 'HSSA', price, previousClose: 19.9, currency: 'TRY', date: '2026-12-28', timestamp: at(time),
  exchangeTimezoneName: 'Europe/Istanbul', isRegularSessionBar: true, isRegularSessionNow: true, ...extra,
});
function see(time, live) {
  now = at(time);
  store.saveMidasAccountSnapshot({
    capturedAt: new RealDate(at(scan)).toISOString(), stockCapturedAt: new RealDate(at(scan)).toISOString(),
    positionsCaptured: true, positionsSource: 'midas-visible-v1', positions: [position()],
  });
  if (live) store.saveMidasLiveQuotes({ HSSA: live });
  return addSiteMarketMetrics([position()])[0];
}
const buy = [{ source: 'midas', code: 'HSSA', type: 'AL', units: 1000, price: 20.162, date: '2026-12-28', time: '10:07:00', currency: 'TRY' }];
const daily = (row) => applyDailyMarketTransactions([row], buy, '2026-12-28', { positionsComplete: true }).rows[0].dailyPLTRY;

test('Alıştan hemen sonra okutulunca: gecikmeli kotasyon Midas’ın yeni fiyatının önüne geçmez, kâr zarar görünmez', () => {
  const row = see('10:13', quote('09:55', 19.88));
  near(row.price, 20.22, 1e-9);
  near(row.totalPLTRY, 60);
  near(daily(row), 1000 * (20.22 - 20.162));
});

test('Kotasyon okumadan yeni olunca kotasyon kullanılır', () => {
  const row = see('10:30', quote('10:15', 20.3));
  near(row.price, 20.3, 1e-9);
  near(daily(row), 1000 * (20.3 - 20.162));
});

test('Seans kapanınca sabahki okumaya dönülmez: günün son kotasyonu kalır', () => {
  const row = see('20:30', quote('17:59', 20.1, { isRegularSessionNow: false }));
  near(row.price, 20.1, 1e-9);
  near(daily(row), 1000 * (20.1 - 20.162));
});

test('Önceki günün kotasyonu ya da seans dışı kotasyon bugünkü okumanın yerine geçmez', () => {
  near(see('10:13', quote('09:55', 19.9, { date: '2026-12-25', timestamp: RealDate.parse('2026-12-25T17:59:00+03:00') })).price, 20.22, 1e-9);
  near(see('20:30', quote('18:20', 20.1, { isRegularSessionBar: false })).price, 20.22, 1e-9);
});

test('Toplam kâr, kuruşa yuvarlanan ortalama maliyetten değil gerçek alış tutarından; defter uyuşmuyorsa Midas maliyetinden', () => {
  store.setSetting('trackingStart', '2026-11-03');
  store.setTrackingBaseline('2026-11-03', { HSSB: { units: 1, unitTRY: 1, midasCost: 1 } });
  store.syncSinceStartLedger({ positions: { HSSA: { units: 1000, cost: 20162, costNative: 20162 } }, realized: [] });
  const row = see('10:13', quote('09:55', 19.88));
  near(row.totalPLTRY, 58);
  near(row.totalPct, 58 / 20162 * 100, 1e-6);
  near(row.purchasePLTRY, 60);
  store.syncSinceStartLedger({ positions: { HSSA: { units: 1000, cost: 20200, costNative: 20200 } }, realized: [] });
  near(see('10:13', quote('09:55', 19.88)).totalPLTRY, 60);
});
