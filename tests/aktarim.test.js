// Midas aktarımı: listede olmayan, yeni alınmış bir hissenin kısa fiyat geçmişi kabul edilir
// (ISCTR, Aralık 2026: 20 gün şartı yüzünden işlemleri hiç aktarılamıyordu).
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { DB, addLocalMarketAssets } = await import('../assets/js/data.js');

const days = ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'];
DB.calendar = days;
DB.indexOf = new Map(days.map((day, index) => [day, index]));

test('Alış tarihi belli yeni hisse: birkaç günlük fiyat geçmişi kabul edilir', () => {
  const added = addLocalMarketAssets([{
    code: 'ISCTR', name: 'İş Bankası (C)', kind: 'HISSE', startDate: '2026-12-02',
    prices: [
      { date: '2026-11-25', price: 11.7 }, { date: '2026-12-01', price: 11.9 },
      { date: '2026-12-02', price: 12.04 }, { date: '2026-12-03', price: 11.96 },
    ],
  }]);
  assert.equal(added, 1);
  assert.equal(DB.byCode.get('ISCTR')?.kind, 'HISSE');
  assert.equal(DB.byCode.get('ISCTR')?.price, 11.96);
});

test('Alış tarihi olmayan kısa geçmiş eskisi gibi reddedilir (en az 20 gün)', () => {
  const added = addLocalMarketAssets([{
    code: 'XYZAB', kind: 'HISSE',
    prices: [{ date: '2026-12-02', price: 5 }, { date: '2026-12-03', price: 5.1 }],
  }]);
  assert.equal(added, 0);
  assert.equal(DB.byCode.has('XYZAB'), false);
});

test('Seans açık mı: şimdiki saate göre (eski kotasyonun "açık" bilgisine göre değil)', async () => {
  const { regularSessionOpenNow } = await import('../assets/js/asset-groups.js');
  const at = (iso) => Date.parse(iso);
  // 4 Aralık 2026 Cuma 08:12 İstanbul = 00:12 New York: iki borsa da kapalı.
  assert.equal(regularSessionOpenNow('America/New_York', at('2026-12-04T05:12:00Z')), false);
  assert.equal(regularSessionOpenNow('Europe/Istanbul', at('2026-12-04T05:12:00Z')), false);
  // 17:00 İstanbul = 10:00 New York: ikisi de açık.
  assert.equal(regularSessionOpenNow('America/New_York', at('2026-12-04T15:00:00Z')), true);
  assert.equal(regularSessionOpenNow('Europe/Istanbul', at('2026-12-04T14:00:00Z')), true);
  // Cumartesi kapalı.
  assert.equal(regularSessionOpenNow('America/New_York', at('2026-12-05T16:00:00Z')), false);
});
