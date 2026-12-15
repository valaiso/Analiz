// Midas'taki dolar nakit: TL nakitten ayrı tutulur, her gün o günün kuruyla TL'ye çevrilir;
// kur farkı kazançtır, para girişi sanılmaz. Tutarlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { DB } = await import('../assets/js/data.js');
const store = await import('../assets/js/store.js');
const groups = await import('../assets/js/asset-groups.js');
const { runDataChecks } = await import('../assets/js/verify.js');

const near = (actual, expected, eps = 1e-6) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} ≠ ${expected}`);

// Tarama 11 Aralık (kur 50,5); bugün 14 Aralık (kur 51).
DB.calendar = ['2026-12-10', '2026-12-11', '2026-12-14'];
DB.indexOf = new Map(DB.calendar.map((d, i) => [d, i]));
DB.benchmarks = { USDTRY: { values: [50, 50.5, 51] } };
const SCAN = '2026-12-11T10:00:00.000Z';
const NEXT = '2026-12-14T10:00:00.000Z';
// Midas toplamı: 2 adet 100 $'lık ETF + 5.000 TL nakit + 200 $ nakit, hepsi tarama günü kuruyla.
const TOTAL = 2 * 100 * 50.5 + 5000 + 200 * 50.5;
const rows = [{ code: 'ETFX', units: 2, midasPrice: 100, currency: 'USD', marketValueTRY: 2 * 100 * 51 }];

test('Dolar nakit TL nakitten ayrılır ve bugünün kuruyla hesaplanır; kur farkı nakde eklenir', () => {
  store.saveMidasAccountSnapshot({
    capturedAt: SCAN, positionsCaptured: true, positions: [{ code: 'ETFX', units: 2, price: 100, currency: 'USD' }],
    summary: { totalValue: TOTAL, tryCash: 5000, usdBalance: 200 },
  });
  const account = groups.midasStockAccountValue(rows);
  near(account.cashTRY, 5000);
  assert.equal(account.cashUSD, 200);
  near(account.cashUSDTRY, 200 * 51);
  near(account.cash, 5000 + 200 * 51);
  near(account.scanCash, 5000 + 200 * 50.5);
  near(account.usdFxGainSinceScan, 200 * 0.5);
  near(account.total, 2 * 100 * 51 + 5000 + 200 * 51);
});

test('Eski eklentiyle (dolar okunmadan) nakit eskisi gibi: toplam − pozisyonlar', () => {
  store.saveMidasAccountSnapshot({
    capturedAt: '2026-12-11T11:00:00.000Z', positionsCaptured: true, positions: [{ code: 'ETFX', units: 2, price: 100, currency: 'USD' }],
    summary: { totalValue: TOTAL, tryCash: 5000 },
  });
  const account = groups.midasStockAccountValue(rows);
  near(account.cash, 5000 + 200 * 50.5);
  assert.equal(account.cashUSD, 0);
  assert.equal(account.usdFxGainSinceScan, 0);
});

const baseline = (key, total, unit, usdCash) => ({ key: `${key}|`, at: key, total, units: { ETFX: 2 }, unitTRY: { ETFX: unit }, usdCash });

test('İki tarama arasında kur farkı para girişi sanılmaz; TL ile dolar almak da para girişi değildir', () => {
  const before = baseline(SCAN, TOTAL, 100 * 50.5, 200);
  // Kur 51'e çıktı, hiçbir işlem yok.
  const same = baseline(NEXT, 2 * 100 * 51 + 5000 + 200 * 51, 100 * 51, 200);
  near(groups.usdCashFxGain(before, same), 100);
  near(groups.unexplainedChange(before, same).amount, 0);
  // 5.100 TL ile 100 $ alındı: TL nakit azaldı, dolar arttı; toplam değişmez.
  const converted = baseline(NEXT, 2 * 100 * 51 + (5000 - 100 * 51) + 300 * 51, 100 * 51, 300);
  near(groups.unexplainedChange(before, converted).amount, 0);
  // Dışarıdan 1.000 TL yatırıldıysa yalnızca o sorulur.
  const deposit = baseline(NEXT, 2 * 100 * 51 + 6000 + 200 * 51, 100 * 51, 200);
  near(groups.unexplainedChange(before, deposit).amount, 1000);
});

test('Defter yönteminde de dolar nakdin kur farkı düşülür', () => {
  const before = baseline(SCAN, TOTAL, 100 * 50.5, 200);
  const after = baseline(NEXT, 0, 100 * 51, 200);
  const bookBefore = { cash: 5000 + 200 * 50.5, cost: 10000, realized: 0 };
  const bookAfter = { cash: 5000 + 200 * 51, cost: 10000, realized: 0 };
  near(groups.bookCashflow(bookBefore, bookAfter), 100);
  near(groups.bookCashflow(bookBefore, bookAfter, groups.usdCashFxGain(before, after)), 0);
});

test('Veri kontrolü: dolar nakdin kur farkı kartların toplamına eklenir', () => {
  const base = { rows: [{ code: 'ETFX', units: 2, totalPLTRY: 300 }], history: {}, start: '2026-11-03' };
  const title = 'Toplam kazanç kartlarla tutarlı';
  assert.equal(runDataChecks({ ...base, totalGain: 400, usdFxGain: 100 }).checks.find((c) => c.title === title).status, 'ok');
  assert.equal(runDataChecks({ ...base, totalGain: 400 }).checks.find((c) => c.title === title).status, 'error');
});
