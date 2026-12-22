// Eksik ya da yuvarlanarak okunan Midas emirleri: kısmen gerçekleşen emir atlanmaz, tam fiyat eski kaydı ikilemez,
// alışı okunmamış satış ve eksik okuma veri kontrolünde görünür (Aralık 2026). Kodlar ve tutarlar uydurmadır.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { twoDevices, save, pull, tick } from './cihazlar.js';

const { planMidasMerge, samePrice } = await import('../assets/js/midas-merge.js');
const {
  tradeChecks, compareUnits, salesWithoutPurchase, summarizeRead, readProblems,
} = await import('../assets/js/trade-checks.js');
const store = await import('../assets/js/store.js');

const row = (date, time, type, code, units, price, extra = {}) => ({ date, time, type, code, units, price, currency: 'TRY', fee: 0, ...extra });
const fresh = () => { localStorage.clear(); store.resetAll(); };
const byTitle = (checks, part) => checks.find((c) => c.title.includes(part));
const START = '2026-11-03';

test('Aynı emrin tam fiyatı yuvarlak kaydı düzeltir, yeni işlem eklemez', () => {
  fresh();
  store.addMidasTransactions([row('2026-12-04', '10:00:00', 'AL', 'FONXX', 900, 2.35), row('2026-12-04', '14:00:00', 'AL', 'FONXX', 900, 2.35)]);
  const result = store.addMidasTransactions([
    row('2026-12-04', '10:00:00', 'AL', 'FONXX', 900, 2.3456), row('2026-12-04', '14:00:00', 'AL', 'FONXX', 900, 2.3511)]);
  assert.deepEqual([result.added, result.updated], [0, 2]);
  assert.deepEqual(store.allTransactions().map((t) => [t.time, t.price]), [['10:00:00', 2.3456], ['14:00:00', 2.3511]]);
  assert.equal(samePrice(2.35, 2.3456), true);
  assert.equal(samePrice(2.35, 2.36), false);
});

test('Kısmen gerçekleşen emrin kalanı dolunca adedi büyür, ortalama fiyatı değişse de ikinci işlem olmaz', () => {
  fresh();
  store.addMidasTransactions([row('2026-12-04', '10:00:00', 'AL', 'KISMI', 300, 8.1)]);
  const result = store.addMidasTransactions([row('2026-12-04', '10:00:00', 'AL', 'KISMI', 500, 8.1234)]);
  assert.deepEqual([result.added, result.updated], [0, 1]);
  assert.deepEqual(store.allTransactions().map((t) => [t.units, t.price]), [[500, 8.1234]]);
  // Fiyatı çok farklı olan, aynı saniyede verilmiş başka bir emirdir.
  assert.equal(planMidasMerge([row('2026-12-04', '10:00:00', 'AL', 'KISMI', 300, 8)], [row('2026-12-04', '10:00:00', 'AL', 'KISMI', 500, 12)]).added.length, 1);
});

test('Kodu yanlış kaydedilmiş emir, fiyatı yuvarlak olsa da bulunup düzeltilir', () => {
  const fits = (code, date, price) => (code === 'UCUZF' ? price < 10 : price > 100);
  const plan = planMidasMerge([row('2026-12-02', '10:20:30', 'AL', 'UCUZF', 6, 410.13)], [row('2026-12-02', '10:20:30', 'AL', 'PAHAL', 6, 410.1267)], fits);
  assert.deepEqual([plan.recoded.length, plan.added.length], [1, 0]);
});

test('Elle girilmiş işlem Midas’tan da okununca iki kez yazılmaz; ikinci özdeş emir yine eklenir', () => {
  fresh();
  store.addTransaction({ date: '2026-12-04', type: 'AL', code: 'KISMI', units: 750, price: 8.12, fee: 3 });
  const first = row('2026-12-04', '10:00:00', 'AL', 'KISMI', 750, 8.1234);
  assert.equal(store.addMidasTransactions([first]).added, 0);
  const second = row('2026-12-04', '15:00:00', 'AL', 'KISMI', 750, 8.12);
  assert.equal(store.addMidasTransactions([first, { ...first }, second]).added, 1);
  assert.equal(store.allTransactions().length, 2);
});

test('Tarama kaydı: aynı emrin yeni okunuşu eskisinin yerine geçer, aynı gün verilmiş özdeş emir kalır', () => {
  fresh();
  const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const buy = row(day, '10:00:00', 'AL', 'FONXX', 900, 2.35);
  const twin = row(day, '14:00:00', 'AL', 'FONXX', 900, 2.35);
  const open = row(day, '11:00:00', 'AL', 'KISMI', 300, 8.1);
  store.recordScanTrades([buy, open], 'stock');
  store.recordScanTrades([buy, twin, open], 'stock');
  assert.equal(store.scanRebuild().trades.length, 3);
  store.recordScanTrades([{ ...buy, price: 2.3456 }, twin, { ...open, units: 500 }], 'stock');
  assert.deepEqual(store.scanRebuild().trades.map((t) => [t.time, t.units, t.price]).sort(),
    [['10:00:00', 900, 2.3456], ['11:00:00', 500, 8.1], ['14:00:00', 900, 2.35]]);
});

test('Kontrol: tamamen satılan varlığın alışı okunmamışsa hata verir', () => {
  const sell = row('2026-12-15', '10:00:00', 'SAT', 'KISMI', 750, 8);
  const other = row('2026-12-01', '10:00:00', 'AL', 'KALAN', 10, 5);
  const base = { trades: [other, sell], positions: [{ code: 'KALAN', units: 10 }], start: START, scanAt: '2026-12-20T10:00:00Z' };
  // Elde kalan iki tarafta da sıfırdır; adet karşılaştırması bunu göremez.
  assert.equal(compareUnits(base).wrong.length, 0);
  const check = byTitle(tradeChecks(base), 'Her satışın alışı');
  assert.equal(check.status, 'error');
  assert.match(check.detail, /15\.12\.2026 KISMI satışının 750 adedi/);
  const status = (extra) => byTitle(tradeChecks({ ...base, ...extra }), 'Her satışın alışı').status;
  // Alış okununca, elle girilince ya da adet başlangıçta eldeyse sorun yoktur.
  assert.equal(status({ trades: [other, row('2026-12-08', '10:00:00', 'AL', 'KISMI', 750, 8.1), sell] }), 'ok');
  assert.equal(status({ manual: [row('2026-12-08', '', 'AL', 'KISMI', 750, 8.1)] }), 'ok');
  assert.equal(status({ baselineRows: { KISMI: { units: 750 } } }), 'ok');
  // Bir kısmının alışı varsa yalnızca eksik adet; takip başlangıcından önceki satışa bakılmaz.
  assert.deepEqual(salesWithoutPurchase({ ...base, trades: [row('2026-12-08', '', 'AL', 'KISMI', 700, 8.1), sell] }).map((s) => s.units), [50]);
  assert.equal(salesWithoutPurchase({ ...base, trades: [{ ...sell, date: '2026-10-15' }] }).length, 0);
  assert.equal(salesWithoutPurchase({ trades: [{ ...sell, date: '2026-10-15' }], start: null }).length, 1);
});

test('Adet karşılaştırması elle tamamlanan alışı da sayar; iki kez yazılmış işlem bildirilir', () => {
  const buy = row('2026-12-08', '10:00:00', 'AL', 'KALAN', 40, 5);
  const base = { trades: [buy], positions: [{ code: 'KALAN', units: 50 }], start: START };
  assert.equal(compareUnits(base).wrong.length, 1);
  assert.equal(compareUnits({ ...base, manual: [row('2026-12-01', '', 'AL', 'KALAN', 10, 5)] }).wrong.length, 0);
  assert.equal(byTitle(tradeChecks({ ...base, manual: [{ ...buy, time: '' }] }), 'iki kez').status, 'warn');
  assert.equal(byTitle(tradeChecks(base), 'iki kez'), undefined);
});

test('Okumanın dökümü: eksik emir, okunamayan satır, tanınmayan durum ve tek sayılan emir bildirilir', () => {
  const rows = [row('2026-12-04', '10:00:00', 'AL', 'KISMI', 750, 8, { missing: [], partial: { filled: 750, ordered: 1000 } })];
  const report = { totalOrders: 60, seenOrders: 60, missingOrders: 0, shortPages: [], droppedOrders: 0, unknownStatuses: [], stoppedEarly: false };
  const clean = summarizeRead({ report, rows, at: '2026-12-20' });
  assert.deepEqual([clean.complete, clean.partial, readProblems(clean).length], [true, 1, 0]);
  const bad = summarizeRead({
    at: '2026-12-20', rows: [...rows, { date: '2026-12-05', type: 'AL', code: 'BOZUK', missing: ['fiyat'] }],
    report: { ...report, seenOrders: 57, missingOrders: 3, droppedOrders: 1, unknownStatuses: ['Beklenmedik'] },
  });
  assert.equal(bad.complete, false);
  const text = readProblems(bad).join(' ');
  for (const part of ['60 emir gösteriyor, 3 emir okunamadı', '05.12.2026 BOZUK alış (fiyat okunamadı)', '“Beklenmedik”', 'tek sayıldı']) assert.ok(text.includes(part), part);
  // Yalnızca yeni sayfalar okunduysa kalan sayfalar eksik sayılmaz; okunan sayfanın kendi eksiği sayılır.
  const early = { ...report, missingOrders: 0, stoppedEarly: true, shortPages: [{ page: '1-5 / 60', expected: 5, seen: 4 }] };
  assert.equal(summarizeRead({ report: early, rows, at: '' }).missing, 1);
  const trades = [row('2026-12-04', '10:00:00', 'AL', 'KISMI', 750, 8)];
  assert.equal(byTitle(tradeChecks({ trades, lastRead: { stock: bad } }), 'Son Midas okuması').status, 'error');
  assert.equal(byTitle(tradeChecks({ trades, lastRead: { stock: clean } }), 'Son Midas okuması').status, 'ok');
  assert.equal(byTitle(tradeChecks({ trades, lastRead: { stock: { ...bad, missing: 0 } } }), 'Son Midas okuması').status, 'warn');
  assert.equal(byTitle(tradeChecks({ trades }), 'Son Midas okuması'), undefined);
});

test('Eksik okuma telefonda da görünür; yalnızca yeni sayfaları okuyan okuma bildirimi kaldırmaz, tam okuma kaldırır', async () => {
  const { A, B, cloud } = await twoDevices();
  const read = (extra) => ({ at: '2026-12-20', total: 60, seen: 60, missing: 0, dropped: 0, unread: [], unknown: [], partial: 0, stoppedEarly: false, complete: true, ...extra });
  A.store.recordMidasRead('stock', read({ seen: 57, missing: 3, complete: false }));
  await tick();
  save(cloud, A);
  pull(cloud, B);
  assert.equal(B.store.tradeRecords().lastRead.stock.missing, 3);
  A.store.recordMidasRead('stock', read({ stoppedEarly: true }));
  assert.equal(A.store.tradeRecords().lastRead.stock.missing, 3);
  A.store.recordMidasRead('stock', read());
  assert.equal(A.store.tradeRecords().lastRead.stock.complete, true);
});

test('Fiyat geçmişi olmayan varlıkta yanlış kod, aynı kodun yakın günlerdeki işlemlerinden anlaşılır', () => {
  const trades = [row('2026-12-02', '10:00:00', 'AL', 'UCUZH', 10, 48), row('2026-12-05', '10:00:00', 'SAT', 'UCUZH', 10, 47),
    row('2026-12-04', '10:17:29', 'SAT', 'UCUZH', 4, 409), row('2026-12-03', '10:00:00', 'AL', 'PAHAL', 9, 405), row('2026-12-08', '10:00:00', 'SAT', 'PAHAL', 5, 400)];
  const check = byTitle(tradeChecks({ trades, start: START }), 'İşlem fiyatları');
  assert.equal(check.status, 'error');
  assert.match(check.detail, /UCUZH satış 4 × 409/);
  const plan = planMidasMerge(trades, trades.map((t) => ({ ...t, code: t.units === 4 ? 'PAHAL' : t.code })));
  assert.deepEqual(plan.recoded.map((pair) => pair.record.code), ['PAHAL']);
  assert.deepEqual([plan.added.length, plan.misread.length, plan.unseen.length], [0, 0, 0]);
  // Karşılaştıracak işlem yoksa kod değişmez.
  assert.equal(byTitle(tradeChecks({ trades: trades.slice(2, 3) }), 'İşlem fiyatları'), undefined);
});
