// Gün kaydı, o günün fiyatı yayımlanmadan yazıldıysa kesin fiyat gelince düzeltilir
// (Aralık 2026: kayıtlar fonun dünkü fiyatıyla kaldı, ertesi iş gününün zararı kâr göründü).
// Tutarlar örnektir.
import { near } from './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const store = await import('../assets/js/store.js');

const load = (valueHistory = {}) => store.importJSON(JSON.stringify({
  tx: [], settings: { trackingStart: '2026-11-03' }, valueHistory,
}));

test('Dünkü fon fiyatıyla yazılan kayıt, o günün fiyatı gelince adet × fark kadar düzelir', () => {
  load();
  store.recordPortfolioValue('2026-12-03', 100000, { FON: [10000, 5.0], HISSE: [1000, 10.0] });
  const prices = { FON: { '2026-12-03': 5.01 }, HISSE: { '2026-12-03': 10.2 } };
  const exact = (code, date) => prices[code]?.[date] ?? null;
  // Aynı gün içinde düzeltme yapılmaz (kayıt zaten canlı güncelleniyor).
  assert.deepEqual(store.settleRecordedValues('2026-12-03', exact), []);
  const settled = store.settleRecordedValues('2026-12-04', exact);
  assert.equal(settled.length, 1);
  near(assert, settled[0].delta, 100 + 200, 0.01);
  near(assert, store.valueHistory()['2026-12-03'], 100300, 0.01);
  // İkinci kez eklenmez.
  assert.deepEqual(store.settleRecordedValues('2026-12-05', exact), []);
  near(assert, store.valueHistory()['2026-12-03'], 100300, 0.01);
});

test('Fiyat henüz yoksa beklenir; gelince düzeltilir', () => {
  load();
  store.recordPortfolioValue('2026-12-04', 50000, { FON: [10000, 2.0] });
  const prices = {};
  const exact = (code, date) => prices[date] ?? null;
  assert.deepEqual(store.settleRecordedValues('2026-12-07', exact), []);
  assert.equal(store.valueHistory()['2026-12-04'], 50000);
  prices['2026-12-04'] = 1.99;
  const settled = store.settleRecordedValues('2026-12-08', exact);
  near(assert, settled[0].delta, -100, 0.01);
  near(assert, store.valueHistory()['2026-12-04'], 49900, 0.01);
});

test('Beklenmedik büyük fark (yanlış veri) kayda yazılmaz; elle girilen gün düzeltilmez', () => {
  load();
  store.recordPortfolioValue('2026-12-03', 100000, { FON: [10000, 5.0] });
  assert.deepEqual(store.settleRecordedValues('2026-12-04', () => 5.8), []); // +₺8.000 = %8
  assert.equal(store.valueHistory()['2026-12-03'], 100000);

  store.recordPortfolioValue('2026-12-04', 100000, { FON: [10000, 5.0] });
  store.setPortfolioValue('2026-12-04', 99000);
  assert.deepEqual(store.settleRecordedValues('2026-12-07', () => 5.01), []);
  assert.equal(store.valueHistory()['2026-12-04'], 99000);
});

test('10 günden eski kayıtların fiyat dayanağı silinir', () => {
  load();
  store.recordPortfolioValue('2026-11-20', 100000, { FON: [10000, 5.0] });
  assert.deepEqual(store.settleRecordedValues('2026-12-08', () => null), []);
  assert.deepEqual(store.getState().valueBasis, {});
});
