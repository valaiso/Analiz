// Midas aktarımı kayıtlı işlemi silmez; kaybolan, kodu yanlış okunan ve yoldaki emirler veri kontrolünde görünür
// (Aralık 2026: tamamen satılan hisselerin işlemleri her aktarımda siliniyordu). Kodlar ve tutarlar uydurmadır.
import { near } from './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { twoDevices, save, pull, tick } from './cihazlar.js';

const { planMidasMerge, missingTrades } = await import('../assets/js/midas-merge.js');
const { tradeChecks, compareUnits, orderBehindFlow, flowWarnings } = await import('../assets/js/trade-checks.js');
const { DB, addLocalMarketAssets, trimSoldMarketAssets, tradePriceFits, currencyForCode, cachedHistory } = await import('../assets/js/data.js');
const { analyze } = await import('../assets/js/portfolio.js');
const { cashflowCalendar } = await import('../assets/js/insights.js');
const { backupFile } = await import('../assets/js/cloud-backup.js');
const store = await import('../assets/js/store.js');

DB.calendar = Array.from({ length: 30 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
DB.indexOf = new Map(DB.calendar.map((date, index) => [date, index]));
DB.benchmarks = { USDTRY: { values: DB.calendar.map(() => 40) } };

const row = (date, time, type, code, units, price, extra = {}) => ({ date, time, type, code, units, price, currency: 'TRY', fee: 0, ...extra });
const fresh = () => { localStorage.clear(); store.resetAll(); };
const codes = () => store.allTransactions().map((t) => `${t.type} ${t.code} ${t.units}`).sort();
const byTitle = (checks, part) => checks.find((c) => c.title.includes(part));

const BUY = row('2026-12-01', '10:00:00', 'AL', 'SATLK', 100, 12);
const SELL = row('2026-12-03', '11:00:00', 'SAT', 'SATLK', 100, 11);
const HELD = row('2026-12-04', '10:00:00', 'AL', 'KALAN', 10, 5);

test('Tamamen satılan ve fiyat geçmişi olmayan hissenin işlemleri kaydedilir, sonraki aktarımda silinmez', () => {
  fresh();
  assert.equal(store.addMidasTransactions([BUY, SELL, HELD]).added, 3);
  // Sonraki okuma yalnızca son günleri getirir.
  const next = store.addMidasTransactions([HELD, row('2026-12-08', '10:00:00', 'AL', 'KALAN', 5, 6)]);
  assert.deepEqual([next.added, next.updated, next.skipped], [1, 0, 1]);
  assert.equal(store.allTransactions().length, 4);
  const { realizedSales } = cashflowCalendar(store.transactions(), '2026-11-03', {});
  assert.deepEqual(realizedSales.map((s) => [s.code, s.amount]), [['SATLK', -100]]);
});

test('Tam okuma eksik işlemi geri getirir, kayıtlı olanı iki kez yazmaz', () => {
  fresh();
  store.addMidasTransactions([HELD]);
  const result = store.addMidasTransactions([BUY, SELL, HELD]);
  assert.equal(result.added, 2);
  assert.equal(store.addMidasTransactions([BUY, SELL, HELD]).added, 0);
  assert.equal(store.allTransactions().length, 3);
});

test('Aynı gün aynı adet ve fiyattan iki emir ayrı işlemdir; iki kez okunan satır tek işlemdir', () => {
  fresh();
  const first = row('2026-12-04', '10:00:00', 'AL', 'KALAN', 10, 5);
  const second = row('2026-12-04', '14:30:00', 'AL', 'KALAN', 10, 5);
  store.addMidasTransactions([first]);
  assert.equal(store.addMidasTransactions([second, first]).added, 1);
  assert.equal(store.addMidasTransactions([first, second, { ...first }]).added, 0);
  assert.equal(store.allTransactions().length, 2);
});

test('Aynı emrin düzelen fiyatı, büyüyen adedi ve değişen saat biçimi yeni işlem sayılmaz', () => {
  fresh();
  store.addMidasTransactions([row('2026-12-04', '9:58', 'AL', 'KALAN', 10, 5), row('2026-12-07', '10:00:00', 'AL', 'KALAN', 20, 6)]);
  const result = store.addMidasTransactions([row('2026-12-04', '09:58:31', 'AL', 'KALAN', 10, 5.01), row('2026-12-07', '10:00:00', 'AL', 'KALAN', 50, 6)]);
  assert.deepEqual([result.added, result.updated], [0, 2]);
  assert.deepEqual(codes(), ['AL KALAN 10', 'AL KALAN 50']);
});

test('Elle girilmiş kesinti, Midas satırında okunamadıysa korunur', () => {
  fresh();
  store.addMidasTransactions([SELL]);
  store.updateTransaction(store.allTransactions()[0].id, { withholdingTax: 7 });
  store.addMidasTransactions([SELL]);
  assert.equal(store.allTransactions()[0].withholdingTax, 7);
  assert.equal(store.tradeRecords().dropped.length, 0);
});

test('Kodu yanlış okunan emir: kayıttaki yanlış kod düzeltilir, doğru kaydın üstüne yazılmaz', () => {
  const fits = (code, date, price) => (code === 'UCUZF' ? price < 10 : code === 'PAHAL' ? price > 100 : null);
  const right = row('2026-12-02', '10:20:30', 'AL', 'PAHAL', 6, 410);
  const wrong = { ...right, code: 'UCUZF' };
  const fix = planMidasMerge([wrong], [right], fits);
  assert.deepEqual([fix.recoded.length, fix.added.length, fix.unseen.length], [1, 0, 0]);
  const keep = planMidasMerge([right], [wrong], fits);
  assert.deepEqual([keep.misread.length, keep.recoded.length, keep.added.length], [1, 0, 0]);
  // Karar verecek fiyat yoksa kayıt değişmez.
  assert.equal(planMidasMerge([right], [{ ...right, code: 'BASKA' }]).misread.length, 1);
  // Midas'ın satır kimliği başka bir emirde yeniden kullanılmışsa kaydın üstüne yazılmaz.
  const other = planMidasMerge([{ ...right, sourceId: '3' }], [{ ...HELD, sourceId: '3' }], fits);
  assert.deepEqual([other.added.length, other.unseen.length], [1, 1]);
});

test('Okumada görünmeyen kayıt silinmez; kullanıcı onaylarsa silinir ve eksik sayılmaz', () => {
  fresh();
  store.addMidasTransactions([BUY, SELL, HELD]);
  const plan = store.previewMidasTransactions([HELD]);
  assert.equal(plan.unseen.length, 2);
  assert.equal(store.allTransactions().length, 3);
  store.recordScanTrades([BUY, SELL, HELD], 'stock');
  assert.equal(store.removeMidasTransactions(plan.unseen.map((t) => t.id)), 2);
  const records = store.tradeRecords();
  assert.equal(records.dropped.length, 0);
  assert.equal(byTitle(tradeChecks(records), 'Taramada okunan').status, 'ok');
});

test('İki bilgisayar: eski kayıtlı olan üstüne yazınca kaybolan işlem bildirilir, geri gelince uyarı kalkar', async () => {
  const { A, B, cloud } = await twoDevices();
  B.store.addMidasTransactions([HELD]);
  A.store.addMidasTransactions([BUY, SELL, HELD]);
  await tick();
  save(cloud, A);
  pull(cloud, B);
  const lost = byTitle(tradeChecks(B.store.tradeRecords()), 'kaybolmadı');
  assert.equal(lost.status, 'error');
  assert.match(lost.detail, /2 işlem/);
  await tick();
  B.store.addMidasTransactions([BUY, SELL, HELD]);
  assert.equal(B.store.tradeRecords().dropped.length, 0);
});

test('Kontrol: adetler Midas ile aynı; fark son günlerin emri kadarsa emir yoldadır', () => {
  const scanAt = '2026-12-21T11:12:00Z';
  const old = row('2026-12-02', '10:00:00', 'AL', 'KALAN', 1000, 5);
  const waiting = row('2026-12-21', '10:20:30', 'AL', 'KALAN', 200, 6.5);
  const late = row('2026-12-21', '16:00:00', 'AL', 'KALAN', 30, 6.5);
  const base = { positions: [{ code: 'KALAN', units: 1000 }], start: '2026-11-03', scanAt };
  assert.deepEqual(compareUnits({ ...base, trades: [old] }).wrong, []);
  const way = compareUnits({ ...base, trades: [old, waiting, late] });
  assert.deepEqual([way.wrong.length, way.onTheWay[0].trades[0].units], [0, 200]);
  const extra = row('2026-12-02', '10:20:30', 'AL', 'KALAN', 6, 410);
  assert.deepEqual(compareUnits({ ...base, trades: [old, extra] }).wrong, [{ code: 'KALAN', expected: 1006, actual: 1000 }]);
  // Başlangıç kaydındaki adet işlemlerle tutmuyorsa da yoldaki emir ve eksik adet doğru bulunur.
  const baselineRows = { KALAN: { units: 2700 } };
  assert.deepEqual([compareUnits({ ...base, baselineRows, trades: [old, waiting] })].map((r) => [r.wrong.length, r.onTheWay.length]), [[0, 1]]);
  assert.equal(compareUnits({ ...base, baselineRows, trades: [old, extra] }).wrong[0].expected, 1006);
  // Satılmış ama Midas'ta duran, ya da alışı hiç kayıtlı olmayan varlık da bulunur.
  assert.equal(compareUnits({ ...base, trades: [old], positions: [...base.positions, { code: 'YENIX', units: 7 }] }).wrong[0].code, 'YENIX');
  // Midas geçmişinden önce alınmış adet, başlangıç kaydından tamamlanır; atlanan kodlara bakılmaz.
  const vig = { positions: [{ code: 'ETFXX', units: 0.35 }], start: '2026-11-03', scanAt, baselineRows: { ETFXX: { units: 0.1 } } };
  assert.equal(compareUnits({ ...vig, trades: [row('2026-12-02', '', 'AL', 'ETFXX', 0.25, 90)] }).wrong.length, 0);
  assert.equal(compareUnits({ ...base, positions: [{ code: 'DONUK', units: 3 }], trades: [], skip: (code) => code === 'DONUK' }).compared, 0);
});

test('Kontrol: taramada okunup listeye girmeyen işlem ve fiyatı uymayan işlem hata verir', () => {
  const trades = [HELD, row('2026-12-02', '10:20:30', 'AL', 'KALAN', 6, 410)];
  const checks = tradeChecks({ trades, scanTrades: [HELD, SELL], priceFits: (code, date, price) => (code === 'KALAN' ? price < 10 : null) });
  assert.match(byTitle(checks, 'Taramada okunan').detail, /SATLK satış 100/);
  assert.equal(byTitle(checks, 'Taramada okunan').status, 'error');
  assert.equal(byTitle(checks, 'fiyatına uyuyor').status, 'error');
  // Aynı emrin tarama kaydındaki ikinci hâli (fiyatı düzelmiş ya da saatsiz) eksik işlem sayılmaz.
  const clean = tradeChecks({ trades: [HELD], scanTrades: [HELD, { ...HELD, price: 5.01 }, { ...HELD, time: '' }], priceFits: () => true });
  assert.ok(clean.every((c) => c.status === 'ok'));
  assert.deepEqual(tradeChecks({ trades: [] }), []);
});

test('Kontrol: yoldaki alış emri para çekme sanılırsa uyarır; karşılığı gelince uyarı kalkar', () => {
  const trades = [row('2026-12-21', '10:20:30', 'AL', 'KALAN', 200, 6.5), row('2026-12-19', '10:00:00', 'AL', 'SATLK', 40, 90)];
  const flow = { id: 'c', source: 'midas-tespit', date: '2026-12-21', to: '2026-12-21', amount: -1350 };
  near(assert, orderBehindFlow(flow, trades).value, 1300);
  assert.equal(orderBehindFlow({ ...flow, amount: -5000 }, trades), null);
  const base = { flows: [flow], trades, today: '2026-12-22' };
  assert.equal(flowWarnings(base).recorded.length, 1);
  assert.match(flowWarnings({ flows: [], trades, pending: { amount: -1350, date: '2026-12-21' } }).pending, /“Hayır”/);
  const back = { amount: 1310, date: '2026-12-23' };
  const asked = flowWarnings({ ...base, pending: back });
  assert.match(asked.pending, /“Evet”/);
  assert.equal(asked.recorded.length, 0);
  assert.equal(flowWarnings({ ...base, flows: [flow, { ...back, id: 'e', source: 'midas-tespit' }] }).recorded.length, 0);
  assert.equal(flowWarnings({ ...base, today: '2027-01-20' }).recorded.length, 0);
});

test('Satılmış hissenin fiyat geçmişi son satış gününde biter, silinmez; fiyat uyumu ondan bakılır', () => {
  fresh();
  addLocalMarketAssets([{ code: 'SATLK', kind: 'HISSE', startDate: '2026-12-01',
    prices: ['01', '02', '03', '04', '07'].map((d, i) => ({ date: `2026-12-${d}`, price: 12 - i * 0.2 })) }]);
  assert.equal(trimSoldMarketAssets({ SATLK: '2026-12-03' }), 1);
  assert.equal(cachedHistory('SATLK').p.length, 3);
  assert.equal(DB.byCode.has('SATLK'), true);
  assert.equal(trimSoldMarketAssets({ SATLK: '2026-12-03' }), 0);
  assert.equal(tradePriceFits('SATLK', '2026-12-02', 12.4), true);
  assert.equal(tradePriceFits('SATLK', '2026-12-02', 410), false);
  assert.equal(tradePriceFits('YOKKI', '2026-12-02', 5), null);
});

test('Fiyatı olmayan satılmış varlık: kârı sayılır, getiri hesabı bozulmaz; dolar işlem kurla çevrilir', async () => {
  fresh();
  DB.byCode.clear();
  addLocalMarketAssets([{ code: 'KALAN', kind: 'HISSE', startDate: '2026-12-01',
    prices: DB.calendar.map((date) => ({ date, price: 5 })) }]);
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  const warn = console.warn; console.warn = () => {};
  store.addMidasTransactions([row('2026-12-01', '', 'AL', 'USETF', 10, 12, { currency: 'USD' }),
    row('2026-12-03', '', 'SAT', 'USETF', 10, 11, { currency: 'USD' }), { ...HELD, date: '2026-12-01' }]);
  assert.equal(currencyForCode('USETF'), 'USD');
  const result = await analyze(store.transactions());
  console.warn = warn;
  near(assert, result.totals.realized, -400);
  assert.notEqual(result.totals.totalPct, null);
  assert.ok(result.series.twr.every((value) => value > 0));
  near(assert, result.series.value[1], 4850);
});

test('Günlük yedek dosyası "Yedekten Yükle" ile açılır ve Midas işlemlerini geri getirir', () => {
  fresh();
  store.addMidasTransactions([BUY, SELL]);
  const file = backupFile(JSON.parse(JSON.stringify(store.getState())), '2026-12-21');
  fresh();
  store.importJSON(file, 'replace');
  assert.deepEqual(codes(), ['AL SATLK 100', 'SAT SATLK 100']);
  assert.equal(store.tradeRecords().dropped.length, 0);
  assert.equal(store.addMidasTransactions([BUY, SELL]).added, 0);
  assert.equal(missingTrades(store.tradeRecords().trades, [BUY, SELL]).length, 0);
});
