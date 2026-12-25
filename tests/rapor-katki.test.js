// Aylık raporda ay içi getiri ve "en çok kazandıran / kaybettiren" listeleri. Bütün kodlar, tutarlar ve fiyatlar uydurmadır.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { DB, loadHistory } = await import('../assets/js/data.js');
const { monthMovers, moverCodes, unitPriceOn } = await import('../assets/js/month-movers.js');
const { buildMonthlyReport, reportPriceCodes } = await import('../assets/js/report.js');
const { near } = await import('./setup.js');

const close = (actual, expected, eps = 1e-6) => near(assert, actual, expected, eps);
const pos = (code, units, unitTRY, group = 'Hisse') => ({ code, group, label: '', units, unitTRY, value: units * unitTRY });
const snap = (date, rows, extra = {}) => ({ date, scanAt: `${date}T12:00:00.000Z`, cash: 0, total: rows.reduce((s, r) => s + r.value, 0), rows, ...extra });
const deal = (date, type, code, units, price, extra = {}) => ({ date, time: '11:00:00', type, code, units, price, currency: 'TRY', fee: 0, ...extra });
/** Uydurma fiyat geçmişi: { KOD: { gün: fiyat } } */
const prices = (table) => (code, date) => table[code]?.[date] ?? null;
const run = (over) => monthMovers({ from: '2030-04-30', to: '2030-05-31', trades: [], priceAt: () => null, ...over });

test('Ay sonu fotoğrafı eski günden kalmışsa ay içi getiri ay başı fiyatından hesaplanır', () => {
  // Nisan'ın son okuması 23 Nisan'da: fiyat 5,60. Ay başı (30 Nisan) fiyatı 5,70; 31 Mayıs 5,85.
  const move = run({
    start: snap('2030-04-23', [pos('FON', 1000, 5.6, 'Fon')]), end: snap('2030-05-31', [pos('FON', 1000, 5.85, 'Fon')]),
    priceAt: prices({ FON: { '2030-04-30': 5.7 } }),
  }).get('FON');
  close(move.monthPct, (5.85 / 5.7 - 1) * 100);
  close(move.contribution, 150);
  assert.equal(move.stale, false);
});

test('Bu ayın son okuması ay sonundan eskiyse son fiyat ve adet ay sonuna taşınır', () => {
  const move = run({
    start: snap('2030-04-30', [pos('AAA', 100, 10)]), end: snap('2030-05-20', [pos('AAA', 100, 11)]),
    trades: [deal('2030-05-27', 'AL', 'AAA', 50, 12)], priceAt: prices({ AAA: { '2030-05-31': 13 } }),
  }).get('AAA');
  close(move.contribution, 150 * 13 - 100 * 10 - 50 * 12);
  close(move.monthPct, 30);
});

test('Ay içinde alınıp satılan varlığın zararı komisyon ve stopajla sayılır', () => {
  const move = run({
    start: snap('2030-04-30', [pos('AAA', 1, 10)]), end: snap('2030-05-31', [pos('AAA', 1, 10)]),
    trades: [deal('2030-05-03', 'AL', 'BBB', 100, 12, { fee: 2 }), deal('2030-05-05', 'SAT', 'BBB', 100, 11, { fee: 1, withholdingTax: 3 })],
  }).get('BBB');
  close(move.contribution, 1100 - 1 - 3 - 1202);
  close(move.returnPct, -106 / 1202 * 100);
  assert.deepEqual([move.closed, move.monthPct], [true, null]);
});

test('Ay içinde alınan varlık alış fiyatından, ay içinde satılan varlık ay başı fiyatından sayılır', () => {
  const moves = run({
    start: snap('2030-04-23', [pos('ESKI', 10, 90)]), end: snap('2030-05-31', [pos('YENI', 20, 47)]),
    trades: [deal('2030-05-10', 'AL', 'YENI', 20, 50), deal('2030-05-09', 'SAT', 'ESKI', 10, 105)],
    priceAt: prices({ ESKI: { '2030-04-30': 100 } }),
  });
  close(moves.get('YENI').contribution, -60);
  close(moves.get('YENI').returnPct, -6);
  assert.equal(moves.get('YENI').monthPct, null);
  close(moves.get('ESKI').contribution, 50);
  assert.equal(moves.get('ESKI').closed, true);
});

test('Dolarla alınan varlıkta alış, işlem gününün kuruyla sayılır; kuru bilinmiyorsa katkı yazılmaz', () => {
  DB.calendar = ['2030-04-30', '2030-05-10', '2030-05-31'];
  DB.indexOf = new Map(DB.calendar.map((date, i) => [date, i]));
  DB.benchmarks = { USDTRY: { values: [40, 41, 42] } };
  const input = {
    start: snap('2030-04-30', [pos('AAA', 1, 10)]), end: snap('2030-05-31', [pos('ETF', 2, 100 * 42, 'ETF')]),
    trades: [deal('2030-05-10', 'AL', 'ETF', 2, 99, { currency: 'USD', fee: 1.5 })],
  };
  close(run(input).get('ETF').contribution, 2 * 100 * 42 - (2 * 99 + 1.5) * 41);
  DB.benchmarks = {};
  assert.equal(run(input).get('ETF').contribution, null);
});

test('Emri okunmamış adet değişimi kâr ya da zarar sayılmaz', () => {
  const start = snap('2030-04-30', [pos('AAA', 100, 10), pos('BBB', 100, 10)]);
  const moves = run({ start, end: snap('2030-05-31', [pos('AAA', 150, 12), pos('BBB', 40, 12)]) });
  close(moves.get('AAA').contribution, 200);
  close(moves.get('BBB').contribution, 80);
});

test('Ay başı fiyatı hiçbir yerde yoksa son okumadaki fiyat kullanılır ve bu bildirilir', () => {
  const report = buildMonthlyReport({
    month: '2030-05', history: { '2030-04-30': 1000, '2030-05-31': 1100 }, priceAt: () => null,
    snapshots: { '2030-04': snap('2030-04-23', [pos('AAA', 100, 10)]), '2030-05': snap('2030-05-31', [pos('AAA', 100, 11)]) },
  });
  assert.deepEqual(report.staleCodes, ['AAA']);
  close(report.positions[0].contribution, 100);
});

test('Hafta sonu okuması: cumartesi işlemi iki kez ya da hiç sayılmaz', () => {
  // 31 Mayıs 2030 cuma; okuma ve satış 1 Haziran cumartesi. Fotoğraf cumaya yazılır ama satıştan sonraki adettedir.
  const may = snap('2030-05-31', [pos('AAA', 60, 10)], { scanAt: '2030-06-01T12:00:00.000Z' });
  const trades = [deal('2030-06-01', 'SAT', 'AAA', 40, 9)];
  const april = snap('2030-04-30', [pos('AAA', 100, 10)]);
  close(run({ start: april, end: may, trades }).get('AAA').contribution, 0);
  const june = monthMovers({ start: may, end: snap('2030-06-28', [pos('AAA', 60, 10)]), from: '2030-05-31', to: '2030-06-28', trades, priceAt: () => null });
  close(june.get('AAA').contribution, -40);
});

test('Katkıların toplamı değer köprüsündeki piyasa etkisine eşittir', () => {
  // Rastgele ama tekrarlanabilir hesaplar: alış, satış, ay içinde kapanan ve yeni açılan varlıklar.
  let seed = 7;
  const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const day = (n) => `2030-05-${String(n).padStart(2, '0')}`;
  for (let round = 0; round < 200; round += 1) {
    const codes = ['AAA', 'BBB', 'CCC', 'DDD'];
    const price = Object.fromEntries(codes.map((code) => [code, Array.from({ length: 32 }, () => 5 + rnd() * 20)]));
    const units = Object.fromEntries(codes.map((code) => [code, rnd() < 0.4 ? 0 : Math.ceil(rnd() * 500)]));
    // Nisan fotoğrafı 23 Nisan'da; 25 Nisan'daki alış fotoğrafta yok.
    const early = { ...units };
    const trades = [deal('2030-04-25', 'AL', 'AAA', 30, 9)];
    units.AAA += 30;
    let cash = 5000;
    const value = (at) => cash + codes.reduce((sum, code) => sum + units[code] * price[code][at], 0);
    const first = value(0);
    for (let n = 2; n < 31; n += 3) {
      const code = codes[Math.floor(rnd() * 4)];
      const sell = units[code] > 0 && rnd() < 0.55;
      const amount = sell ? (rnd() < 0.5 ? units[code] : Math.ceil(units[code] / 2)) : Math.ceil(rnd() * 200);
      const fee = Math.round(rnd() * 300) / 100;
      const tax = sell ? Math.round(rnd() * 500) / 100 : 0;
      trades.push(deal(day(n), sell ? 'SAT' : 'AL', code, amount, price[code][n], { fee, withholdingTax: tax }));
      units[code] += sell ? -amount : amount;
      cash += sell ? amount * price[code][n] - fee - tax : -(amount * price[code][n] + fee);
    }
    const deposit = 1500;
    cash += deposit;
    const report = buildMonthlyReport({
      month: '2030-05', history: { '2030-04-30': first, '2030-05-31': value(31) }, transactions: trades,
      flows: [{ date: '2030-05-15', amount: deposit }], priceAt: (code, date) => (date === '2030-04-30' ? price[code][0] : null),
      snapshots: {
        '2030-04': snap('2030-04-23', codes.filter((code) => early[code]).map((code) => pos(code, early[code], 1))),
        '2030-05': snap('2030-05-31', codes.filter((code) => units[code]).map((code) => pos(code, units[code], price[code][31]))),
      },
    });
    const total = [...report.movers.values()].reduce((sum, move) => sum + move.contribution, 0);
    close(total, report.periods.month.market, 1e-6);
  }
});

test('Listeler: satılanlar da girer, temerrüttekiler ve önceki ay kaydı olmayan ay girmez; özet cümlesi buna uyar', () => {
  const rows = [pos('AAA', 100, 12), pos('CCC', 10, 100)];
  const base = {
    month: '2030-05', history: { '2030-04-30': 2000, '2030-05-31': 2200 }, priceAt: () => null,
    transactions: [deal('2030-05-03', 'AL', 'BBB', 100, 12), deal('2030-05-05', 'SAT', 'BBB', 100, 11), deal('2030-05-06', 'SAT', 'THF', 10, 1)],
  };
  const april = snap('2030-04-30', [pos('AAA', 100, 10), pos('CCC', 10, 100)]);
  const report = buildMonthlyReport({ ...base, snapshots: { '2030-04': april, '2030-05': snap('2030-05-31', rows) } });
  assert.deepEqual(report.winners.map((row) => row.code), ['AAA']);
  assert.deepEqual(report.losers.map((row) => [row.code, row.closed, Math.round(row.contribution)]), [['BBB', true, -100]]);
  assert.ok(report.insights.includes('Ayın en çok kazandıranı AAA, en çok kaybettireni BBB.'));
  assert.deepEqual(report.positions.map((row) => row.code), ['AAA', 'CCC'], 'satılan varlık pozisyonlara eklenmez');
  const calm = buildMonthlyReport({ ...base, transactions: [], snapshots: { '2030-04': april, '2030-05': snap('2030-05-31', rows) } });
  assert.ok(calm.insights.includes('Ayın en çok kazandıranı AAA; kaybettiren varlık yok.'));
  const first = buildMonthlyReport({ ...base, snapshots: { '2030-05': snap('2030-05-31', rows) } });
  assert.deepEqual([first.winners, first.losers, first.staleCodes], [[], [], []]);
  assert.ok(!first.insights.some((text) => text.includes('kazandıran')));
});

test('Yüklenecek kodlar: iki fotoğraftaki ve ay içinde işlem gören varlıklar; tahvil ve temerrüttekiler hariç', () => {
  const snapshots = {
    '2030-04': snap('2030-04-23', [pos('AAA', 1, 1), pos('TRT1', 1, 1, 'Tahvil')]),
    '2030-05': snap('2030-05-31', [pos('BBB', 1, 1), pos('THF', 1, 1, 'Fon')]),
  };
  const transactions = [deal('2030-04-25', 'AL', 'CCC', 1, 1), deal('2030-03-01', 'AL', 'DDD', 1, 1)];
  assert.deepEqual(reportPriceCodes({ month: '2030-05', snapshots, transactions }).sort(), ['AAA', 'BBB', 'CCC']);
  assert.deepEqual(reportPriceCodes({ month: '2030-04', snapshots, transactions }), []);
  assert.deepEqual(moverCodes({ start: null, end: null }), []);
});

test('Rapor emirleri hesaptaki kopyadan okur: Midas kaydı olmayan telefonda da satılan varlıkların zararı görünür', async () => {
  const { twoDevices, save, pull } = await import('./cihazlar.js');
  const { A, B, cloud } = await twoDevices();
  A.store.addMidasTransactions([deal('2030-05-03', 'AL', 'BBB', 100, 12), deal('2030-05-05', 'SAT', 'BBB', 100, 11)]);
  save(cloud, A);
  localStorage.clear(); // telefonda eklentinin yazdığı kayıt yoktur
  pull(cloud, B);
  assert.equal(B.store.transactions().length, 0);
  const move = run({ start: snap('2030-04-30', [pos('AAA', 1, 10)]), end: snap('2030-05-31', [pos('AAA', 1, 10)]), trades: B.store.tradeRecords().trades }).get('BBB');
  close(move.contribution, -100);
  const source = readFileSync(new URL('../assets/js/views/rapor.js', import.meta.url), 'utf8');
  assert.match(source, /const \{ trades \} = tradeRecords\(\);/);
});

test('Fiyat geçmişi: gün yoksa önceki iş günü, bir haftadan eskiyse kullanılmaz; dolarlı varlık günün kuruyla', async () => {
  DB.calendar = Array.from({ length: 20 }, (_, i) => `2030-05-${String(i + 1).padStart(2, '0')}`);
  DB.indexOf = new Map(DB.calendar.map((date, i) => [date, i]));
  DB.byCode = new Map([['TLX', { code: 'TLX', currency: 'TRY', kind: 'HISSE' }], ['USX', { code: 'USX', currency: 'USD', kind: 'US_ETF' }]]);
  DB.benchmarks = { USDTRY: { values: DB.calendar.map((_, i) => 40 + i) } };
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (String(url).includes('TLX') ? { i: 2, p: [10, null, 12] } : { i: 0, p: [5, 6] }) });
  await Promise.all(['TLX', 'USX'].map(loadHistory));
  assert.equal(unitPriceOn('TLX', '2030-05-03'), 10);
  assert.equal(unitPriceOn('TLX', '2030-05-04'), 10);
  assert.equal(unitPriceOn('TLX', '2030-05-08'), 12);
  assert.equal(unitPriceOn('TLX', '2030-05-20'), null);
  assert.equal(unitPriceOn('TLX', '2030-05-01'), null, 'ilk fiyattan önce');
  assert.equal(unitPriceOn('USX', '2030-05-03'), 6 * 42);
  assert.equal(unitPriceOn('YOK', '2030-05-03'), null);
});
