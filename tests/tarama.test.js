// Geç okutulan Midas taraması: aradaki günlerin işlem geçmişinden düzeltilmesi.
// Senaryo: 10 Aralık'ta okutuldu, 15 Aralık'ta işlem yapıldı, 30 Aralık'ta yeniden okutuldu.
import { near } from './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const store = await import('../assets/js/store.js');
const {
  tradedAfter, accountWindows, hasInteriorDays, windowCorrections, suggestFlowDate, baselineCash, tradeCash,
} = await import('../assets/js/scan-rebuild.js');

// 10 Aralık 12:00 ve 30 Aralık 12:00 (İstanbul) taramaları
const SCAN1 = '2026-12-10T09:00:00.000Z';
const SCAN2 = '2026-12-30T09:00:00.000Z';
const stock = { account: 'stock', from: SCAN1, to: SCAN2 };
const DAYS = ['2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-29', '2026-12-30'];
const PRICES = {
  FON: { '2026-12-15': 10.5, '2026-12-16': 11, '2026-12-29': 12 },
  XYZ: { '2026-12-11': 20, '2026-12-14': 20, '2026-12-15': 20, '2026-12-16': 21, '2026-12-29': 25 },
};
const priceTRY = (code, day) => PRICES[code]?.[day] ?? null;
const trade = (fields) => ({ account: 'stock', fx: 1, fee: 0, time: '', ...fields });

test('Emir tarama anından sonra mı: aynı gün saate, saatsizse taramaya dahil sayılır', () => {
  assert.equal(tradedAfter({ date: '2026-12-10', time: '13:30' }, SCAN1), true);
  assert.equal(tradedAfter({ date: '2026-12-10', time: '11:59:59' }, SCAN1), false);
  assert.equal(tradedAfter({ date: '2026-12-10' }, SCAN1), false);
  assert.equal(tradedAfter({ date: '2026-12-11' }, SCAN1), true);
  assert.equal(tradedAfter({ date: '2026-12-09', time: '23:00' }, SCAN1), false);
});

test('Pencereler: yalnızca yeniden okunan hesap; ilk kez okunan kripto pencere açmaz', () => {
  assert.deepEqual(accountWindows(`${SCAN1}|K1`, `${SCAN2}|K1`), [stock]);
  assert.deepEqual(accountWindows(`${SCAN1}|`, `${SCAN2}|${SCAN2}`), [stock]);
  assert.deepEqual(accountWindows(null, `${SCAN2}|`), []);
});

test('Arada gün yoksa pencere tutulmaz; hafta sonu taraması Cuma sayılır', () => {
  assert.equal(hasInteriorDays({ from: '2026-12-10T09:00:00Z', to: '2026-12-11T09:00:00Z' }), false);
  assert.equal(hasInteriorDays({ from: '2026-12-10T09:00:00Z', to: '2026-12-12T09:00:00Z' }), false); // Cmt → Cuma 11
  assert.equal(hasInteriorDays({ from: '2026-12-10T09:00:00Z', to: '2026-12-14T09:00:00Z' }), true);
});

test('15 Aralık alımı: 15–29 Aralık o günlerin fiyatıyla, para girişi kendi gününden', () => {
  const trades = [trade({ date: '2026-12-15', time: '10:00', code: 'FON', type: 'AL', units: 100, price: 10 })];
  const events = [{ date: '2026-12-15', amount: 1000 }];
  const out = windowCorrections(stock, DAYS, trades, events, priceTRY);
  assert.deepEqual(Object.keys(out), ['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-29']);
  near(assert, out['2026-12-11'], 0);
  near(assert, out['2026-12-14'], 0);
  near(assert, out['2026-12-15'], 1050);   // 100 × 10,5 − 1000 nakit + 1000 giriş
  near(assert, out['2026-12-16'], 1100);
  near(assert, out['2026-12-29'], 1200);
});

test('Tamamen satılan pozisyon: satıştan sonra kazancı sayılmaz, satış parası nakde geçer', () => {
  const trades = [trade({ date: '2026-12-16', time: '11:00', code: 'XYZ', type: 'SAT', units: 50, price: 20, fee: 2 })];
  const out = windowCorrections(stock, DAYS, trades, [], priceTRY);
  near(assert, out['2026-12-15'], 0);
  near(assert, out['2026-12-16'], -50 * 21 + 998);
  near(assert, out['2026-12-29'], -50 * 25 + 998);
});

test('Önceki taramadan önceki emir ve tarama günündeki para hareketi eklenmez', () => {
  const trades = [
    trade({ date: '2026-12-10', time: '11:00', code: 'FON', type: 'AL', units: 100, price: 10 }), // taramada var
    trade({ date: '2026-12-30', time: '10:00', code: 'FON', type: 'AL', units: 100, price: 10 }), // yeni taramada var
  ];
  const events = [{ date: '2026-12-10', amount: 500 }, { date: '2026-12-30', amount: 700 }];
  const out = windowCorrections(stock, DAYS, trades, events, priceTRY);
  assert.ok(Object.values(out).every((value) => value === 0));
});

test('Kripto penceresi para hareketi eklemez (nakit yatırım hesabında)', () => {
  const crypto = { account: 'crypto', from: SCAN1, to: SCAN2 };
  const out = windowCorrections(crypto, DAYS, [], [{ date: '2026-12-15', amount: 1000 }], priceTRY);
  assert.ok(Object.values(out).every((value) => value === 0));
});

test('Fiyatı bulunamayan günde işlem fiyatı kullanılır (yalnız masraf etkisi kalır)', () => {
  const trades = [trade({ date: '2026-12-11', code: 'YOK', type: 'AL', units: 10, price: 5, fee: 1 })];
  const out = windowCorrections(stock, DAYS, trades, [], priceTRY);
  near(assert, out['2026-12-11'], -1);
});

test('USD emir: nakit işlem günündeki kurla', () => {
  near(assert, tradeCash({ type: 'AL', units: 2, price: 100, fee: 1, fx: 40 }), -(8000 + 40));
  near(assert, tradeCash({ type: 'SAT', units: 2, price: 100, fee: 1, withholdingTax: 0, fx: 40 }), 8000 - 40);
});

test('Para girişi günü önerisi: önceki nakdin yetmediği ilk alım günü', () => {
  const trades = [
    trade({ date: '2026-12-12', code: 'A', type: 'AL', units: 1, price: 30 }),
    trade({ date: '2026-12-15', code: 'B', type: 'AL', units: 1, price: 1000 }),
  ];
  assert.deepEqual(suggestFlowDate({ amount: 1000, cash: 500, trades, toDay: '2026-12-30' }),
    { date: '2026-12-15', reason: 'alim' });
  // Nakit hiç eksiye düşmüyorsa gün bilinemez: tarama günü
  assert.deepEqual(suggestFlowDate({ amount: 1000, cash: 5000, trades, toDay: '2026-12-30' }),
    { date: '2026-12-30', reason: null });
});

test('Para çekme günü önerisi: nakdin çekilen tutarı ilk karşıladığı satış günü', () => {
  const trades = [trade({ date: '2026-12-16', code: 'A', type: 'SAT', units: 1, price: 2000 })];
  assert.deepEqual(suggestFlowDate({ amount: -1500, cash: 100, trades, toDay: '2026-12-30' }),
    { date: '2026-12-16', reason: 'satis' });
  assert.deepEqual(suggestFlowDate({ amount: -50, cash: 100, trades, toDay: '2026-12-30' }),
    { date: '2026-12-30', reason: null });
});

test('Taramadaki nakit: Midas toplamı − pozisyonlar', () => {
  near(assert, baselineCash({ total: 1000, units: { A: 2 }, unitTRY: { A: 300 } }), 400);
  assert.equal(baselineCash(null), null);
});

/* ------------------------------------------------------------------ hesap kaydı */

test('Düzeltme yazılır, tekrarında değişmez, yeniden hesapta düzeltilmemiş değerden başlar', () => {
  store.setPortfolioValue('2026-12-11', 10000);
  store.setPortfolioValue('2026-12-14', 10100);
  assert.equal(store.applyScanCorrections({ '2026-12-11': 50, '2026-12-14': 100 }), true);
  assert.equal(store.valueHistory()['2026-12-11'], 10050);
  assert.equal(store.valueHistory()['2026-12-14'], 10200);
  assert.equal(store.applyScanCorrections({ '2026-12-11': 50, '2026-12-14': 100 }), false);
  assert.equal(store.valueHistory()['2026-12-14'], 10200);
  // Para girişi sonradan onaylandı: düzeltme değişir, üst üste eklenmez
  store.applyScanCorrections({ '2026-12-11': 0, '2026-12-14': 10 });
  assert.equal(store.valueHistory()['2026-12-11'], 10000);
  assert.equal(store.valueHistory()['2026-12-14'], 10110);
});

test('Pencere kalkınca gün düzeltilmemiş değerine döner; elle değiştirilen güne dokunulmaz', () => {
  store.applyScanCorrections({ '2026-12-14': 10 });
  assert.equal(store.valueHistory()['2026-12-11'], 10000);
  store.setPortfolioValue('2026-12-14', 9999);
  store.applyScanCorrections({ '2026-12-14': 500 });
  assert.equal(store.valueHistory()['2026-12-14'], 9999);
  assert.equal(store.scanRebuild().manual['2026-12-14'], true);
});

test('Taramada okunan emirler saklanır: hatalı 1 TL eşi, stablecoin ve eksik satır atlanır', () => {
  const rows = [
    { sourceId: 's1', date: '2026-12-15', time: '10:00', code: 'fon', type: 'AL', units: 100, price: 10 },
    { date: '2026-12-15', time: '10:00', code: 'FON', type: 'AL', units: 100, price: 1 },
    { date: '2026-12-16', code: 'USDT', type: 'AL', units: 5, price: 40 },
    { date: '2026-12-17', code: 'ABC', type: 'AL', units: 5, price: 40, missing: ['fiyat'] },
  ];
  assert.equal(store.recordScanTrades(rows, 'stock'), 1);
  const saved = store.scanRebuild().trades;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].code, 'FON');
  assert.equal(saved[0].account, 'stock');
  assert.equal(store.recordScanTrades(rows, 'stock'), 0); // aynı tarama ikinci kez eklenmez
});

test('Para girişi seçilen günle kaydedilir; reddedilen taramanın penceresi silinir', () => {
  const previous = { key: `${SCAN1}|`, at: SCAN1, total: 1000, units: {}, unitTRY: {} };
  const current = { key: `${SCAN2}|`, at: SCAN2, total: 2000, units: {}, unitTRY: {} };
  store.updateMidasBaseline(previous, null);
  store.updateMidasBaseline(current, { amount: 1000 });
  assert.equal(store.pendingCashflow().key, current.key);
  store.addScanWindows(current.key, accountWindows(previous.key, current.key));
  assert.equal(store.scanRebuild().windows.length, 1);
  store.confirmPendingCashflow(null, '2026-12-15');
  const flow = store.cashflows().find((item) => item.amount === 1000);
  assert.equal(flow.date, '2026-12-15');
  assert.equal(flow.to, '2026-12-30');

  // Yeni şüpheli tarama: reddedilince penceresi de gider
  const third = { key: '2027-01-05T09:00:00.000Z|', at: '2027-01-05T09:00:00.000Z', total: 9000, units: {}, unitTRY: {} };
  store.updateMidasBaseline(third, { amount: 7000 });
  store.addScanWindows(third.key, accountWindows(current.key, third.key));
  assert.equal(store.scanRebuild().windows.length, 2);
  store.rejectPendingCashflow();
  assert.deepEqual(store.scanRebuild().windows.map((w) => w.key), [current.key]);
});

test('Hafta sonu taramasında bulunan para Cuma\'ya yazılır; sonraki düzeltmede ikinci kez eklenmez', () => {
  const fri = { key: '2026-12-04T09:00:00.000Z|', at: '2026-12-04T09:00:00.000Z', total: 1000, units: {}, unitTRY: {} };
  const sat = { key: '2026-12-12T09:00:00.000Z|', at: '2026-12-12T09:00:00.000Z', total: 2000, units: {}, unitTRY: {} };
  store.updateMidasBaseline(fri, null);
  store.updateMidasBaseline(sat, { amount: 1000 });
  assert.equal(store.pendingCashflow().date, '2026-12-11');   // Cumartesi 12 → Cuma 11
  store.confirmPendingCashflow();
  const flow = store.cashflows().find((item) => item.amount === 1000 && item.to === '2026-12-11');
  assert.equal(flow.date, '2026-12-11');
  // Cumartesi taramasından 30 Aralık'a kadarki pencere: Cuma'ya yazılan para tekrar eklenmez
  const next = { account: 'stock', from: sat.at, to: SCAN2 };
  const out = windowCorrections(next, ['2026-12-11', '2026-12-14', '2026-12-29'], [], [{ date: flow.date, amount: flow.amount }], priceTRY);
  assert.deepEqual(out, { '2026-12-14': 0, '2026-12-29': 0 });
});

test('Gece yarısından sonraki tarama İstanbul gününe yazılır (UTC\'de önceki gün olsa da)', () => {
  const a = { key: '2027-03-01T09:00:00.000Z|', at: '2027-03-01T09:00:00.000Z', total: 1, units: {}, unitTRY: {} };
  const b = { key: '2027-03-09T22:30:00.000Z|', at: '2027-03-09T22:30:00.000Z', total: 900, units: {}, unitTRY: {} }; // 10 Mart 01:30
  store.updateMidasBaseline(a, null);
  store.updateMidasBaseline(b, { amount: 899 });
  assert.equal(store.pendingCashflow().date, '2027-03-10');
  store.confirmPendingCashflow();
});

test('Geçersiz gün seçilirse para hareketi tarama gününe yazılır', () => {
  const a = { key: '2027-02-01T09:00:00.000Z|', at: '2027-02-01T09:00:00.000Z', total: 1, units: {}, unitTRY: {} };
  const b = { key: '2027-02-10T09:00:00.000Z|', at: '2027-02-10T09:00:00.000Z', total: 500, units: {}, unitTRY: {} };
  store.updateMidasBaseline(a, null);
  store.updateMidasBaseline(b, { amount: 499 });
  store.confirmPendingCashflow(null, '2027-03-01'); // tarama gününden sonra: geçersiz
  assert.equal(store.cashflows().find((item) => item.amount === 499).date, '2027-02-10');
});
