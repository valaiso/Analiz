// Bugün satılan varlığın kazancı günlük toplamda kalır: telefonda da (işlemler hesaptaki kopyadan), bilgisayarda da.
// Satışı aktarılmadıysa bildirilir. Dünkü hareket bugüne yazılmaz. Kodlar ve tutarlar örnektir.
import { near } from './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { twoDevices, save, pull } from './cihazlar.js';

const RealDate = Date;
let now = null;
globalThis.Date = class extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(now ?? RealDate.now()); }
  static now() { return now ?? RealDate.now(); }
};

const { DB, addLocalMarketAssets } = await import('../assets/js/data.js');
const site = await import('../assets/js/store.js');
const { addSiteMarketMetrics, applyDailyMarketTransactions } = await import('../assets/js/asset-groups.js');
const { previousTradingDay } = await import('../assets/js/holidays.js');

DB.calendar = ['2026-12-24', '2026-12-28', '2026-12-29', '2026-12-30'];
DB.indexOf = new Map(DB.calendar.map((d, i) => [d, i]));
DB.benchmarks = { USDTRY: { values: [40, 40, 40, 40] } };
DB.byCode = new Map();
DB.meta = { lastDataDate: '2026-12-30' };
const asset = (code, kind, currency, prices) => ({
  code, name: code, kind, currency, startDate: '2026-12-24', prices: prices.map((price, i) => ({ date: DB.calendar[i], price })),
});
addLocalMarketAssets([
  asset('HSSA', 'HISSE', 'TRY', [19, 19.5, 19.8, 20]),
  asset('ETFA', 'US_ETF', 'USD', [100, 101, 102, 100]),
  asset('ETFB', 'US_ETF', 'USD', [50, 51, 52, 51]),
]);

const today = '2026-12-31';
const sale = { source: 'midas', code: 'HSSA', type: 'SAT', units: 3000, price: 20.1, fee: 0, date: today, time: '10:31:00', currency: 'TRY' };
const buy = { ...sale, type: 'AL', price: 19.4, date: '2026-12-28', time: '10:07:00' };
const fund = { code: 'FON', units: 1000, price: 5.01, currency: 'TRY', dailyPLTRY: 10, dailyUnitPriceNowTRY: 5.01, dailyUnitPricePrevTRY: 5, marketValueTRY: 5010, marketValuePrevTRY: 5000 };
const openingRows = { HSSA: { units: 3000, midasCost: 58200 }, FON: { units: 1000, midasCost: 4900 } };
const day = (trades, extra = {}) => applyDailyMarketTransactions([fund], trades.filter((t) => t.date > '2026-12-30'), today, {
  positionsComplete: true, openingRows, windowStart: '2026-12-30',
  soldCodes: new Set(trades.filter((t) => t.type === 'SAT' && t.date >= '2026-12-30').map((t) => t.code)), ...extra,
});

test('Telefon, satışı hesaptaki kopyadan okur: günlük kazanç bilgisayardakiyle aynı', async () => {
  const { A: pc, B: phone, cloud } = await twoDevices();
  pc.store.addMidasTransactions([buy, sale]);
  save(cloud, pc);
  localStorage.clear(); // telefonda Midas kayıtları yoktur
  pull(cloud, phone);
  assert.equal(phone.store.transactions().length, 0);
  for (const device of [pc, phone]) {
    const result = day(device.store.accountTrades());
    near(assert, result.total, 10 + 3000 * (20.1 - 20), 1e-6);
    near(assert, result.base, 5000 + 60000, 1e-6);
    assert.deepEqual(result.unrecordedSales, []);
  }
});

test('Panel ve fiyat yükleme günün işlemlerini cihazdan değil hesaptan alır', () => {
  const read = (path) => readFileSync(new URL(`../assets/js/${path}`, import.meta.url), 'utf8');
  assert.match(read('views/panel.js'), /const trades = accountTrades\(\);\s+const recentMidasTransactions = trades\.filter/);
  assert.match(read('app.js'), /const sameDayTradeCodes = accountTrades\(\)/);
});

test('Satılan varlıkta borsanın verdiği önceki kapanış kullanılır; başka günün kotasyonu kullanılmaz', () => {
  now = RealDate.parse('2026-12-31T11:00:00+03:00');
  site.saveMidasAccountSnapshot({
    capturedAt: '2026-12-31T07:32:00.000Z', stockCapturedAt: '2026-12-31T07:32:00.000Z',
    positionsCaptured: true, positionsSource: 'midas-visible-v1', positions: [{ code: 'FON', units: 1000, price: 5.01, currency: 'TRY' }],
  });
  site.addMidasTransactions([buy, sale]);
  const live = { code: 'HSSA', price: 20.4, previousClose: 19.98, currency: 'TRY', date: today, timestamp: now, isRegularSessionBar: true };
  site.saveMidasLiveQuotes({ HSSA: live, ESKI: { ...live, code: 'ESKI' } });
  near(assert, day([buy, sale]).total, 10 + 3000 * (20.1 - 19.98), 1e-6);
  // Açılıştaki temizlik satılanın kotasyonunu silmez, ilgisiz olanı siler.
  site.cleanupStoredData();
  assert.deepEqual(Object.keys(site.getMidasAccountSnapshot().liveQuotes), ['HSSA']);
  site.saveMidasLiveQuotes({ HSSA: { ...live, date: '2026-12-30' } });
  near(assert, day([buy, sale]).total, 10 + 3000 * (20.1 - 20), 1e-6);
  now = null;
});

test('Satışı henüz aktarılmamış varlık sessizce düşmez, bildirilir', () => {
  const result = day([buy]);
  assert.deepEqual(result.unrecordedSales, ['HSSA']);
  assert.ok(result.missingCodes.some((text) => text.startsWith('HSSA (satışı henüz aktarılmadı')));
  // Bir kısmı satıldıysa da bildirilir.
  assert.deepEqual(day([], { openingRows: { FON: { units: 1500, midasCost: 7350 } } }).unrecordedSales, ['FON']);
  // Dün, okumadan sonra satılan varlığın satışı kayıtlıdır; bugün eksik sayılmaz.
  assert.deepEqual(day([{ ...sale, date: '2026-12-30' }]).unrecordedSales, []);
  // Gün başı bilinmiyorsa ya da varlık listesi eksikse uyarı çıkmaz.
  assert.deepEqual(day([], { openingRows: null }).unrecordedSales, []);
  assert.deepEqual(day([], { positionsComplete: false }).unrecordedSales, []);
});

test('Önceki işlem günü hafta sonunu ve tatili atlar', () => {
  assert.equal(previousTradingDay('2026-12-31'), '2026-12-30');
  assert.equal(previousTradingDay('2026-12-28'), '2026-12-25');
  assert.equal(previousTradingDay('2027-01-04'), '2026-12-31');
});

test('Fiyatı değişmeyen ETF, öbürü bugün hareket ettiyse dünkü değişimini tekrarlamaz', () => {
  now = RealDate.parse('2026-12-31T10:40:00+03:00');
  const etf = (code, price) => ({
    code, units: 10, price, avgCost: price, currency: 'USD', kind: 'US_ETF', midasStockSnapshot: true,
    midasSnapshotCapturedAt: '2026-12-31T07:32:00.000Z',
  });
  const [a, b] = addSiteMarketMetrics([etf('ETFA', 99), etf('ETFB', 51)]);
  near(assert, a.dailyPLNative, -10, 1e-9);
  near(assert, b.dailyPLNative, 0, 1e-9);
  near(assert, b.dailyPct, 0, 1e-9);
  assert.equal(b.dailyFromLastSession, null);
  // Hiçbiri hareket etmediyse ikisi de son seansın değişimini gösterir.
  const [c, d] = addSiteMarketMetrics([etf('ETFA', 100), etf('ETFB', 51)]);
  near(assert, c.dailyPLNative, -20, 1e-9);
  near(assert, d.dailyPLNative, -10, 1e-9);
  assert.equal(d.dailyFromLastSession, '2026-12-30');
  now = null;
});
