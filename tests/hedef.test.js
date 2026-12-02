// Finansal hedef hesapları: projeksiyon, enflasyon düzeltmesi, girdi okuma ve varsayımlar.
import { near } from './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const G = await import('../assets/js/goal.js');

test('Getirisiz, enflasyonsuz: ayda 1.000 ₺ katkıyla 12.000 ₺ hedefe 12. ayda ulaşılır', () => {
  const p = G.projectGoal({ value: 0, contribution: 1000, returnPct: 0, inflationPct: 0, target: 12000 });
  assert.equal(p.reachedAt, 12);
  near(assert, p.values[12], 12000);
  assert.equal(p.values[0], 0);
});

test('Değer hedefin üstündeyse varış 0. ay (bugün)', () => {
  assert.equal(G.projectGoal({ value: 1_200_000, returnPct: 40, inflationPct: 30, target: 1_000_000 }).reachedAt, 0);
});

test('Katkı yok, getiri sıfır: hedefe hiç ulaşılmaz', () => {
  assert.equal(G.projectGoal({ value: 500_000, returnPct: 0, inflationPct: 30, target: 1_000_000 }).reachedAt, null);
});

test('Bugünün parasıyla hedef, nominal hedeften daha geç gelir', () => {
  const input = { value: 400_000, contribution: 20_000, returnPct: 40, inflationPct: 30, target: 1_000_000 };
  const nominal = G.projectGoal(input).reachedAt;
  const real = G.projectGoal({ ...input, real: true }).reachedAt;
  assert.ok(nominal > 0 && real > nominal, `nominal ${nominal}, reel ${real}`);
});

test('Katkı her ay enflasyon kadar artar; reel hedef her ay enflasyonla büyür', () => {
  const p = G.projectGoal({ value: 0, contribution: 1000, returnPct: 0, inflationPct: 12, target: 1e9, real: true, months: 12 });
  const monthly = G.monthlyRate(12);
  const expected = Array.from({ length: 12 }, (_, m) => 1000 * (1 + monthly) ** m).reduce((a, b) => a + b, 0);
  near(assert, p.values[12], expected, 1e-6);
  near(assert, p.targets[12], 1e9 * 1.12, 1e-3);
});

test('Senaryolar: kötü ≤ baz ≤ iyi varış süresi, ±10 puan getiri', () => {
  const [low, base, high] = G.goalScenarios({ value: 400_000, contribution: 15_000, returnPct: 40, inflationPct: 30, target: 1_000_000 });
  assert.deepEqual([low.returnPct, base.returnPct, high.returnPct], [30, 40, 50]);
  assert.ok(high.reachedAt <= base.reachedAt && base.reachedAt <= low.reachedAt);
});

test('Enflasyon düzeltmesi: %30 enflasyonda 2 yıl sonraki 1 milyon bugünün ~591.716 ₺\'si', () => {
  near(assert, G.todaysMoney(1_000_000, 30, 24), 1_000_000 / 1.69, 1e-6);
  near(assert, G.futureMoney(1_000_000, 30, 24), 1_690_000, 1e-6);
});

test('Tutar girişi: binlik nokta, boşluk, ₺ ve ondalık virgül', () => {
  assert.equal(G.parseAmount('1.000.000'), 1_000_000);
  assert.equal(G.parseAmount('250.000,50'), 250000.5);
  assert.equal(G.parseAmount('₺ 40 000'), 40000);
  assert.equal(G.parseAmount(''), null);
  assert.equal(G.parseAmount('abc'), null);
});

test('Yüzde girişi: virgül ya da nokta ondalık, % işareti', () => {
  assert.equal(G.parsePercent('35,5'), 35.5);
  assert.equal(G.parsePercent('35.5'), 35.5);
  assert.equal(G.parsePercent('%30'), 30);
  assert.equal(G.parsePercent(' '), null);
});

/** Günlük takvim ve her ayın 3'ünde basamak yapan (TÜFE gibi) seri. */
function monthlySteps(from, to, startValue, monthlyPct) {
  const calendar = [];
  const values = [];
  let value = startValue;
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const iso = new Date(t).toISOString().slice(0, 10);
    if (iso.endsWith('-03') && calendar.length) value *= 1 + monthlyPct / 100;
    calendar.push(iso);
    values.push(value);
  }
  return { calendar, values };
}

test('Son 12 ayın değişimi: 12 basamak = yıllık bileşik oran; seri kısaysa null', () => {
  const { calendar, values } = monthlySteps('2025-01-01', '2026-12-02', 100, 2);
  near(assert, G.trailingChange(values, calendar, '2026-12-02'), (1.02 ** 12 - 1) * 100, 1e-9);
  assert.equal(G.trailingChange(values, calendar, '2025-06-01'), null);
  near(assert, G.cpiFactor(values, calendar, '2026-09-30', '2026-12-02'), 1.02 ** 2, 1e-12);  // 3 Eki + 3 Kas
  near(assert, G.cpiFactor(values, calendar, '2026-10-05', '2026-12-02'), 1.02, 1e-12);       // yalnız 3 Kas
  assert.equal(G.cpiFactor(values, calendar, '2026-12-02', '2026-12-02'), 1);
});

test('Değer arama: tarihten önceki son geçerli değer; boşlar atlanır', () => {
  const calendar = ['2026-01-01', '2026-01-02', '2026-01-05'];
  assert.equal(G.valueAt([10, null, 12], calendar, '2026-01-04'), 10);
  assert.equal(G.valueAt([10, null, 12], calendar, '2026-01-05'), 12);
  assert.equal(G.valueAt([10, 11, 12], calendar, '2025-12-31'), null);
});

test('Aylık katkı önerisi: kripto aktarımı ve takip öncesi akışlar sayılmaz, en az 1 ay', () => {
  const flows = [
    { date: '2026-10-01', amount: 99_000 },                 // takip öncesi
    { date: '2026-10-20', amount: 20_000 },
    { date: '2026-11-10', amount: 30_000, kind: 'kripto' }, // yeni para değil
    { date: '2026-11-25', amount: 10_000 },
  ];
  near(assert, G.averageMonthlyContribution(flows, '2026-10-16', '2026-10-30'), 20_000);  // 14 gün → 1 ay
  const twoMonths = G.averageMonthlyContribution(flows, '2026-10-16', '2026-12-16');
  near(assert, twoMonths, 30_000 / (61 / 30.4375), 1e-6);
  assert.equal(G.averageMonthlyContribution(flows, null, '2026-12-02'), null);
});

test('Varsayımlar: boş alanlar piyasa verisinden, girilenler kullanıcının', () => {
  const auto = G.resolveGoal({}, { tufe12m: 31.2, ppf12m: 42.5, contributionHint: -500 });
  assert.equal(auto.target, G.GOAL_DEFAULT_TARGET);
  assert.equal(auto.inflationPct, 31.2);
  assert.equal(auto.returnPct, 42.5);
  assert.equal(auto.contribution, 0);            // net çekiliş katkı önerisi olmaz
  assert.equal(auto.real, false);
  assert.deepEqual(auto.source, { inflation: 'tufe', return: 'ppf', contribution: 'flows' });

  const user = G.resolveGoal({ target: 2e6, returnPct: 35, inflationPct: 25, contribution: 15000, mode: 'real' },
    { tufe12m: 31.2, ppf12m: 42.5, contributionHint: 9000 });
  assert.equal(user.target, 2e6);
  assert.equal(user.returnPct, 35);
  assert.equal(user.contribution, 15000);
  assert.equal(user.real, true);
  assert.deepEqual(user.source, { inflation: 'user', return: 'user', contribution: 'user' });

  const noData = G.resolveGoal({}, {});
  assert.equal(noData.inflationPct, G.FALLBACK_INFLATION);
  assert.equal(noData.returnPct, G.FALLBACK_INFLATION);   // PPF yoksa reel getiri sıfır
});

test('Tarih ve süre yardımcıları', () => {
  assert.equal(G.addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(G.addMonths('2026-12-02', 19), '2028-07-02');
  assert.equal(G.durationText(19), '1 yıl 7 ay');
  assert.equal(G.durationText(12), '1 yıl');
  assert.equal(G.durationText(5), '5 ay');
});
