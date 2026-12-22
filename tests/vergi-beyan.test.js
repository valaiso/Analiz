// Vergi beyanı özeti: yurt dışı ETF satış kazancı (TCMB kuru, Yİ-ÜFE endekslemesi), temettü, beyan yılı.
// Kodlar ve tutarlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { DB } = await import('../assets/js/data.js');
const v = await import('../assets/js/tax-report.js');
const near = (a, e, eps = 0.01) => assert.ok(Math.abs(a - e) <= eps, `${a} ≠ ${e}`);

function setMarket({ yiufe }) {
  DB.calendar = ['2026-01-13', '2026-01-14', '2026-01-15', '2026-11-19', '2026-11-20'];
  DB.indexOf = new Map(DB.calendar.map((d, i) => [d, i]));
  DB.byCode = new Map([['ABCD', { code: 'ABCD', kind: 'US_ETF', currency: 'USD' }], ['THYX', { code: 'THYX', kind: 'STOCK' }]]);
  DB.benchmarks = {
    USDTRY: { values: [34.9, 35.1, 35.9, 41.9, 42.9] },
    USDTRY_TCMB: { hidden: true, values: [34.8, 35, 36, 42, 43] },
    ...(yiufe ? { YIUFE: { hidden: true, monthly: yiufe } } : {}),
  };
}

const TXS = [
  { code: 'ABCD', type: 'AL', date: '2026-01-15', units: 10, price: 100, fee: 0, currency: 'USD' },
  { code: 'ABCD', type: 'SAT', date: '2026-11-20', units: 10, price: 120, fee: 0, currency: 'USD' },
  { code: 'THYX', type: 'SAT', date: '2026-11-20', units: 5, price: 300, fee: 0, currency: 'TRY' },
];

test('Beyan yılı: Ocak–Mart geçen yıl, sonra içinde bulunulan yıl', () => {
  assert.equal(v.declarationYear('2027-03-31'), 2026);
  assert.equal(v.declarationYear('2027-04-01'), 2027);
  assert.equal(v.declarationYear('2026-12-11'), 2026);
});

test('ETF satışı: işlem günü geçerli TCMB kuru (önceki iş günü), Yİ-ÜFE artışı %10 üzerindeyse maliyet endekslenir', () => {
  setMarket({ yiufe: { '2025-12': 100, '2026-10': 125 } });
  const r = v.foreignSales(TXS, 2026);
  assert.equal(r.rows.length, 1, 'BIST hissesi sayılmaz');
  const [row] = r.rows;
  near(row.proceeds, 10 * 120 * 42);
  near(row.cost, 10 * 100 * 35);
  near(row.indexedCost, 10 * 100 * 35 * 1.25);
  assert.equal(row.indexed, true);
  near(r.gain, 10 * 120 * 42 - 10 * 100 * 35 * 1.25);
  assert.equal(r.official, true);
  assert.deepEqual(r.problems, []);
});

test('Yİ-ÜFE artışı %10’un altındaysa endeksleme yok; veri yoksa uyarı', () => {
  setMarket({ yiufe: { '2025-12': 100, '2026-10': 109 } });
  let [row] = v.foreignSales(TXS, 2026).rows;
  assert.equal(row.indexed, false);
  near(row.indexedCost, row.cost);
  setMarket({ yiufe: null });
  const r = v.foreignSales(TXS, 2026);
  [row] = r.rows;
  near(row.indexedCost, row.cost);
  assert.ok(r.problems.some((p) => p.includes('Yİ-ÜFE')));
});

test('Temettü: yurt dışı brüt tahmini (ABD vergisi %20), yurt içi ve kodsuz ayrı', () => {
  setMarket({ yiufe: null });
  const d = v.dividendSummary([
    { date: '2026-03-01', code: 'ABCD', amount: 800 },
    { date: '2026-05-01', code: 'THYX', amount: 300 },
    { date: '2026-06-01', code: '', amount: 50 },
    { date: '2025-06-01', code: 'ABCD', amount: 999 },
  ], 2026);
  near(d.foreignNet, 800);
  near(d.foreignGross, 1000);
  near(d.foreignTaxPaid, 200);
  near(d.domesticNet, 300);
  near(d.unknownNet, 50);
  assert.deepEqual(v.limitsFor(2026), { year: 2026, foreignIncome: 22000, withheldIncome: 400000 });
  assert.deepEqual(v.limitsFor(2025), { year: 2025, foreignIncome: 18000, withheldIncome: 330000 });
  const latest = Math.max(...Object.keys(v.TAX_LIMITS).map(Number));
  assert.deepEqual(v.limitsFor(2090), { year: latest, ...v.TAX_LIMITS[latest] }, 'yeni yıl sınırı yoksa son bilinen kullanılır, hangi yıl olduğu bellidir');
  assert.equal(v.limitsFor(2020).year, 2025);
});
