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

test('Aylık katkı: hesabın ilk doldurulduğu ay düzenli katkı sayılmaz (yeni takipte katkı yok)', () => {
  // Takip 3 Kasım'da başladı; Kasım'daki ~179 bin ₺ hesabın ilk doldurulması. Eskiden bu tutar
  // "her ay 179 bin" sanılıyor ve 1 milyona 4 ayda varılıyordu.
  const flows = [
    { date: '2026-11-04', amount: 106_348.2 }, { date: '2026-11-09', amount: 9_043.32 },
    { date: '2026-11-16', amount: 63_346.36 },
  ];
  assert.equal(G.typicalMonthlyContribution(flows, '2026-11-03', '2026-12-02'), null);
  // Başlangıç ayından sonra 3 tam ay dolmadan da tahmin yok (Aralık, Ocak tam; Şubat yarım).
  assert.equal(G.typicalMonthlyContribution(flows, '2026-11-03', '2027-02-20'), null);
  assert.equal(G.typicalMonthlyContribution(flows, null, '2026-12-02'), null);
});

test('Aylık katkı: tam ayların medyanı; tek seferlik büyük yatırım, kripto ve yarım ay sayılmaz', () => {
  const flows = [
    { date: '2026-11-04', amount: 170_000 },                // başlangıç ayı
    { date: '2026-12-05', amount: 15_000 },
    { date: '2027-01-06', amount: 12_000 }, { date: '2027-01-20', amount: 3_000 },
    { date: '2027-02-03', amount: 250_000 },                // tek seferlik (ikramiye vb.)
    { date: '2027-02-10', amount: 40_000, kind: 'kripto' }, // yeni para değil
    { date: '2027-03-04', amount: -5_000 },
    { date: '2027-04-02', amount: 99_000 },                 // içinde bulunulan ay
  ];
  // Aralık 15k, Ocak 15k, Şubat 250k, Mart −5k → medyan 15k.
  near(assert, G.typicalMonthlyContribution(flows, '2026-11-03', '2027-04-10'), 15_000);
  // 3 tam ay: Aralık 15k, Ocak 15k, Şubat 250k → medyan 15k.
  near(assert, G.typicalMonthlyContribution(flows, '2026-11-03', '2027-03-01'), 15_000);
});

test('Kendi aylık getirilerin: tam aylar, para girişi ayıklanır; başlangıç ayı ve bu ay sayılmaz', () => {
  const history = {
    '2026-11-03': 100_000, '2026-11-30': 102_000,       // Kasım: başlangıç ayı
    '2026-12-10': 155_000, '2026-12-31': 158_100,       // 10 Aralık'ta 50 bin yatırıldı
    '2027-01-29': 161_262,
    '2027-02-10': 170_000,                              // içinde bulunulan ay
  };
  const flows = [{ date: '2026-12-10', amount: 50_000 }];
  const months = G.monthlyReturns(history, flows, '2026-11-03', '2027-02-10');
  assert.deepEqual(months.map((m) => m.month), ['2026-12', '2027-01']);
  near(assert, months[0].pct, ((155_000 - 50_000) / 102_000 * (158_100 / 155_000) - 1) * 100, 1e-9);  // %5
  near(assert, months[1].pct, 2, 1e-9);
  assert.deepEqual(G.monthlyReturns(history, flows, null, '2027-02-10'), []);
});

test('Kendi yıllık getirin: en az 3 tam ay, son 12 ayın bileşik ortalaması', () => {
  const months = (list) => list.map((pct, i) => ({ month: `m${i}`, pct }));
  assert.equal(G.ownAnnualReturn(months([2, 2])), null);
  near(assert, G.ownAnnualReturn(months([2, 2, 2])).annualPct, (1.02 ** 12 - 1) * 100, 1e-9);
  const long = G.ownAnnualReturn(months([50, 50, ...Array(12).fill(1)]));   // ilk iki ay pencere dışında
  near(assert, long.annualPct, (1.01 ** 12 - 1) * 100, 1e-9);
  assert.equal(long.months, 12);
});

test('Getiri kaynağı: girilen > kendi getirin (3 ay dolunca) > para piyasası ortalaması', () => {
  const market = { tufe12m: 29.8, ppf12m: 44.5 };
  assert.equal(G.resolveGoal({}, market).returnPct, 44.5);
  assert.equal(G.resolveGoal({}, market).source.return, 'ppf');
  const own = G.resolveGoal({}, { ...market, own12m: 38.2 });
  assert.equal(own.returnPct, 38.2);
  assert.equal(own.source.return, 'own');
  assert.equal(G.resolveGoal({ returnPct: 30 }, { ...market, own12m: 38.2 }).source.return, 'user');
});

test('Kullanıcının kartı: katkısız 268 bin ₺, %44,5 getiriyle 1 milyona ~3,6 yılda varır', () => {
  const months = G.projectGoal({ value: 268_436, contribution: 0, returnPct: 44.5, inflationPct: 29.8, target: 1_000_000 }).reachedAt;
  assert.ok(months >= 42 && months <= 44, `ay: ${months}`);
  const old = G.projectGoal({ value: 268_436, contribution: 178_973, returnPct: 44.5, inflationPct: 29.8, target: 1_000_000 }).reachedAt;
  assert.equal(old, 4);   // eski varsayımla çıkan Nisan 2027
});

test('Varsayımlar: boş alanlar piyasa verisinden, girilenler kullanıcının', () => {
  const auto = G.resolveGoal({}, { tufe12m: 31.2, ppf12m: 42.5, contributionHint: -500 });
  assert.equal(auto.target, G.GOAL_DEFAULT_TARGET);
  assert.equal(auto.inflationPct, 31.2);
  assert.equal(auto.returnPct, 42.5);
  assert.equal(auto.contribution, 0);            // net çekiliş katkı önerisi olmaz
  assert.equal(auto.real, false);
  assert.deepEqual(auto.source, { inflation: 'tufe', return: 'ppf', contribution: 'flows', tax: 'none' });
  assert.equal(auto.afterTax, true);              // varsayılan: vergi sonrası

  const user = G.resolveGoal({ target: 2e6, returnPct: 35, inflationPct: 25, contribution: 15000, mode: 'real' },
    { tufe12m: 31.2, ppf12m: 42.5, contributionHint: 9000 });
  assert.equal(user.target, 2e6);
  assert.equal(user.returnPct, 35);
  assert.equal(user.contribution, 15000);
  assert.equal(user.real, true);
  assert.deepEqual(user.source, { inflation: 'user', return: 'user', contribution: 'user', tax: 'none' });

  const noData = G.resolveGoal({}, {});
  assert.equal(noData.inflationPct, G.FALLBACK_INFLATION);
  assert.equal(noData.returnPct, G.FALLBACK_INFLATION);   // PPF yoksa reel getiri sıfır
});

test('Vergi sonrası: bugünkü stopaj ve sonraki kazancın vergisi düşülür, katkı vergilenmez', () => {
  // Getiri yok: yalnız katkıyla büyüyen birikimden vergi düşülmez.
  const flat = G.projectGoal({ value: 0, contribution: 1000, returnPct: 0, inflationPct: 0, target: 12_000, taxPct: 17.5 });
  assert.equal(flat.reachedAt, 12);
  // Bugün satılsa 1.000 ₺ stopaj: vergi sonrası değer 99.000 ₺.
  const now = G.projectGoal({ value: 100_000, returnPct: 0, inflationPct: 0, target: 100_000, taxNow: 1000, months: 3 });
  assert.equal(now.nets[0], 99_000);
  assert.equal(now.reachedAt, null);
  // Bir yılda %20 büyüme: 20.000 ₺ kazancın %17,5'i (3.500 ₺) düşülür.
  const year = G.projectGoal({ value: 100_000, returnPct: 20, inflationPct: 0, target: 1e9, taxPct: 17.5, months: 12 });
  assert.ok(Math.abs(year.values[12] - 120_000) < 1e-6);
  assert.ok(Math.abs(year.nets[12] - 116_500) < 1e-6);
  // Kullanıcının kartı: vergi sonrası varış, vergi öncesinden birkaç ay sonra.
  const gross = G.projectGoal({ value: 268_436, returnPct: 44.5, inflationPct: 29.8, target: 1_000_000 }).reachedAt;
  const net = G.projectGoal({ value: 268_436, returnPct: 44.5, inflationPct: 29.8, target: 1_000_000, taxPct: 14.4, taxNow: 1130 }).reachedAt;
  assert.ok(net > gross && net - gross <= 6, `brüt ${gross}, net ${net}`);
  // Oran: kullanıcı girdiyse o, yoksa portföyün ortalaması; vergi öncesi seçilebilir.
  assert.equal(G.resolveGoal({}, { taxPct: 14.4, taxNow: 1130 }).taxPct, 14.4);
  assert.equal(G.resolveGoal({}, { taxPct: 14.4 }).source.tax, 'portfolio');
  assert.equal(G.resolveGoal({ taxPct: 10 }, { taxPct: 14.4 }).taxPct, 10);
  assert.equal(G.resolveGoal({ taxMode: 'gross' }, {}).afterTax, false);
});

test('Tarih ve süre yardımcıları', () => {
  assert.equal(G.addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(G.addMonths('2026-12-02', 19), '2028-07-02');
  assert.equal(G.durationText(19), '1 yıl 7 ay');
  assert.equal(G.durationText(12), '1 yıl');
  assert.equal(G.durationText(5), '5 ay');
});
