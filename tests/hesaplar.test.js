// Bu oturumda bulunan hataların tekrar etmemesi için senaryolar ve temel hesaplar.
import { seedStorage, near } from './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

// Midas işlemleri site yüklenmeden önce tarayıcı deposuna konur (aynı gün alış ve satış).
seedStorage('tefas-midas-import-v1', [
  { id: 'm2', source: 'midas', date: '2026-08-21', time: '14:20:05', code: 'BTCX', type: 'SAT', units: 0.00083, price: 75821 },
  { id: 'm1', source: 'midas', date: '2026-08-21', time: '9:58:26', code: 'BTCX', type: 'AL', units: 0.000835, price: 74530 },
  { id: 'm4', source: 'midas', date: '2026-08-22', code: 'ABC', type: 'SAT', units: 5, price: 2 },
  { id: 'm3', source: 'midas', date: '2026-08-22', code: 'ABC', type: 'AL', units: 5, price: 1 },
]);

const store = await import('../assets/js/store.js');
const { buildPositions, riskSummary } = await import('../assets/js/portfolio.js');
const { realReturn, monthReturn, cashflowCalendar, estimatedInflation, spreadMonthlyCpi } = await import('../assets/js/insights.js');
const { cashflowThreshold, unexplainedChange, applyDailyMarketTransactions, weeklyMarketGain } = await import('../assets/js/asset-groups.js');
const { runDataChecks } = await import('../assets/js/verify.js');
const assetGroups = await import('../assets/js/asset-groups.js');

test('Aynı gün işlemleri saate göre sayı olarak sıralanır (9:58 alış, 14:20 satıştan önce)', () => {
  const day = store.transactions().filter((tx) => tx.code === 'BTCX');
  assert.deepEqual(day.map((tx) => tx.type), ['AL', 'SAT']);
});

test('Saati olmayan aynı gün işlemlerinde alış satıştan önce sayılır', () => {
  const day = store.transactions().filter((tx) => tx.code === 'ABC');
  assert.deepEqual(day.map((tx) => tx.type), ['AL', 'SAT']);
});

test('Doğru sıralamayla sahte "alıştan fazla satış" uyarısı çıkmaz', () => {
  const positions = buildPositions(store.transactions().filter((tx) => tx.code === 'BTCX'));
  assert.equal(positions.get('BTCX').oversold, false);
});

test('Para girişi eşiği: haftalık piyasa kazancının %50\'si, en az oynayan kısmın binde 1\'i', () => {
  const base = { total: 525000, frozenValue: 441000 };           // oynayan kısım 84.000
  near(assert, cashflowThreshold(base, 550), 275);               // normal hafta
  near(assert, cashflowThreshold(base, 40), 84);                 // durgun hafta: taban
  near(assert, cashflowThreshold(base, -300), 150);              // eksi hafta: büyüklüğü
  near(assert, cashflowThreshold(base, null), 84);               // geçmiş yok: taban
  near(assert, cashflowThreshold({ total: 1000000, frozenValue: 0 }, 100), 1000); // 1 milyonda taban 1.000
});

test('Taban portföyle büyür: 1,5 milyonda 1.500 TL, 2 milyonda 2.000 TL', () => {
  near(assert, cashflowThreshold({ total: 1500000, frozenValue: 0 }, 100), 1500);
  near(assert, cashflowThreshold({ total: 2000000, frozenValue: 0 }, 100), 2000);
  // Haftalık kazanç büyükse eşik onun yarısıdır: 2 milyonda 10.000 TL kazanç → 5.000 TL eşik.
  near(assert, cashflowThreshold({ total: 2000000, frozenValue: 0 }, 10000), 5000);
  // Tasfiyedeki (fiyatı donmuş) fonlar tabana girmez: 2 milyonun 440 bini donmuşsa taban 1.560 TL.
  near(assert, cashflowThreshold({ total: 2000000, frozenValue: 440000 }, 100), 1560);
});

test('Haftalık piyasa kazancı para hareketlerini çıkarır ve sorgulanan günü saymaz', () => {
  const history = { '2026-11-02': 100000, '2026-11-06': 100300, '2026-11-09': 102700, '2026-11-10': 104000 };
  const flows = [{ date: '2026-11-09', amount: 2000 }];
  // 10 Kasım taraması sorgulanıyor: hafta 2 → 9 Kasım; 102.700 − 100.000 − 2.000 = 700
  near(assert, weeklyMarketGain(history, flows, '2026-11-10'), 700);
  assert.equal(weeklyMarketGain({ '2026-11-03': 1 }, [], null), null);
});

test('2.000 TL\'lik para yatırma artık yakalanır (eskiden 5.250 TL altı kâr sayılıyordu)', () => {
  const previous = { total: 525000, frozenValue: 440000, units: { ZBJ: 10000 }, unitTRY: { ZBJ: 5 } };
  const current = { total: 527000, frozenValue: 440000, units: { ZBJ: 10000 }, unitTRY: { ZBJ: 5 } };
  const change = unexplainedChange(previous, current);
  near(assert, change.amount, 2000);
  assert.equal(change.significant, true);
  // Haftalık kazanç 1.000 TL olsa bile (eşik 500) 2.000 TL yakalanır.
  assert.ok(Math.abs(change.amount) >= cashflowThreshold(previous, 1000));
});

test('Fiyat hareketi para girişi sanılmaz', () => {
  const previous = { total: 100000, frozenValue: 0, units: { ZBJ: 10000 }, unitTRY: { ZBJ: 5 } };
  const current = { total: 100500, frozenValue: 0, units: { ZBJ: 10000 }, unitTRY: { ZBJ: 5.05 } };
  const change = unexplainedChange(previous, current);
  near(assert, change.amount, 0);
  assert.equal(change.significant, false);
});

test('Bugün alınan adetlerin günlük kazancı alış maliyetinden hesaplanır', () => {
  // Dün 11.059 adet (Midas maliyeti 60.935,09); bugün 1.798 adet 10.035,55 TL'ye alındı.
  const row = {
    code: 'ZBJ', units: 12857, price: 5.578, currency: 'TRY',
    dailyUnitPriceNowTRY: 5.578, dailyUnitPricePrevTRY: 5.572391,
    marketValueTRY: 12857 * 5.578, purchasePLTRY: 12857 * 5.578 - (60935.09 + 10035.55),
  };
  const result = applyDailyMarketTransactions([row], [], '2026-11-04', {
    openingRows: { ZBJ: { units: 11059, midasCost: 60935.09 } },
  });
  const expected = 11059 * (5.578 - 5.572391) + (1798 * 5.578 - 10035.55);
  near(assert, result.rows[0].dailyPLTRY, expected, 1e-4);
  near(assert, result.total, expected, 1e-4);
});

test('Bugün ilk kez alınan hissenin günlük kazancı dünkü kapanıştan değil alış maliyetinden', () => {
  // Dün kapanış 9,90; bugün 1.000 adet 10,09'dan alındı, şimdi 10,13 (emir henüz okunmadı).
  const row = {
    code: 'YENI', units: 1000, price: 10.13, currency: 'TRY',
    dailyUnitPriceNowTRY: 10.13, dailyUnitPricePrevTRY: 9.9, dailyPLTRY: 230,
    marketValueTRY: 10130, totalPLTRY: 1000 * (10.13 - 10.09),
  };
  const result = applyDailyMarketTransactions([row], [], '2026-12-08', {
    openingRows: { FON: { units: 10, midasCost: 50 } },
  });
  near(assert, result.rows[0].dailyPLTRY, 40, 1e-6);
  // Gün başı bilinmiyorsa (eski tarama) eskisi gibi dokunulmaz.
  const unknown = applyDailyMarketTransactions([row], [], '2026-12-08', { openingRows: null });
  near(assert, unknown.rows[0].dailyPLTRY, 230, 1e-6);
});

test('Gerçek getiri: ilk günün para girişi getiriyi bozmaz, sonraki giriş kâr sayılmaz', () => {
  const history = { '2026-11-03': 100000, '2026-11-04': 101000, '2026-11-05': 103020 };
  const flows = [{ date: '2026-11-03', amount: 5000 }, { date: '2026-11-05', amount: 1000 }];
  const real = realReturn(history, flows);
  near(assert, real.profit, 103020 - 100000 - 1000);
  near(assert, real.twr, ((101000 / 100000) * ((103020 - 1000) / 101000) - 1) * 100, 1e-9);
});

test('Ay getirisi: önceki ayın son kaydından başlar, aydaki para girişini kâr saymaz', () => {
  const history = { '2026-10-30': 200, '2026-11-03': 210, '2026-11-14': 330, '2026-11-28': 363, '2026-12-01': 999 };
  const flows = [{ date: '2026-11-10', amount: 100 }, { date: '2026-12-01', amount: 500 }];
  const r = monthReturn(history, flows, '2026-11');
  near(assert, r.pct, ((210 / 200) * ((330 - 100) / 210) * (363 / 330) - 1) * 100, 1e-9);
  assert.equal(r.from, '2026-10-30');
  assert.equal(r.to, '2026-11-28');
  assert.equal(r.partial, false);
});

test('Ay getirisi: takip ay içinde başladıysa ilk kayıttan ölçülür, ilk günün girişi sayılmaz', () => {
  const history = { '2026-11-03': 100000, '2026-11-04': 101000, '2026-11-05': 103020 };
  const flows = [{ date: '2026-11-03', amount: 5000 }, { date: '2026-11-05', amount: 1000 }];
  const r = monthReturn(history, flows, '2026-11');
  near(assert, r.pct, realReturn(history, flows).twr, 1e-9);
  assert.equal(r.partial, true);
  assert.equal(monthReturn(history, flows, '2026-10'), null);
  assert.equal(monthReturn({ '2026-11-03': 100 }, [], '2026-11'), null);
});

test('Takip başlangıcından önceki satışlar gerçekleşen kâra ve aylık akışa girmez', () => {
  const txs = [
    { date: '2026-10-01', code: 'X', type: 'AL', units: 10, price: 1 },
    { date: '2026-10-15', code: 'X', type: 'SAT', units: 5, price: 2 },
    { date: '2026-11-10', code: 'X', type: 'SAT', units: 5, price: 3 },
  ];
  const result = cashflowCalendar(txs, '2026-11-03');
  assert.equal(result.realizedSales.length, 1);
  near(assert, result.realizedSales[0].amount, 5 * 3 - 5 * 1);
  assert.deepEqual(result.monthly.map((m) => m.month), ['2026-11']);
});

test('Sharpe ve oynaklık hata payı (Lo 2002) veri arttıkça daralır', () => {
  const series = (n) => Array.from({ length: n }, (_, i) => 100 * (1.0005 ** i) * (1 + (i % 2 ? 0.002 : -0.002)));
  const dates = (n) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  const short = riskSummary(series(120), dates(120), 0);
  const long = riskSummary(series(400), dates(400), 0);
  assert.ok(Number.isFinite(short.sharpeMargin) && Number.isFinite(long.sharpeMargin));
  assert.ok(short.sharpeMargin > long.sharpeMargin);
  near(assert, short.sharpeMargin, 1.96 * Math.sqrt((252 + short.sharpe ** 2 / 2) / short.observations), 1e-9);
  near(assert, short.volMargin, 1.96 * short.vol / Math.sqrt(2 * short.observations), 1e-9);
});

test('Veri kontrolü: özet bandı kartların toplamından saparsa hata verir', () => {
  const rows = [{ code: 'ZBJ', units: 1, totalPLTRY: 64.56 }, { code: 'SCHD', units: 1, totalPLTRY: 46.91 }];
  const base = { rows, history: {}, start: '2026-11-03' };
  const ok = runDataChecks({ ...base, totalGain: 111.48 }).checks.find((c) => c.title === 'Toplam kazanç kartlarla tutarlı');
  const bad = runDataChecks({ ...base, totalGain: 126.74 - 95.32 + 95.32 + 95 }).checks.find((c) => c.title === 'Toplam kazanç kartlarla tutarlı');
  assert.equal(ok.status, 'ok');
  assert.equal(bad.status, 'error');
});

test('Veri kontrolü: fonlar farklı fiyat günlerindeyse uyarır', () => {
  const rows = [
    { code: 'ZBJ', units: 1, currency: 'TRY', kind: 'YAT', quoteDate: '2026-11-04' },
    { code: 'AIS', units: 1, currency: 'TRY', kind: 'YAT', quoteDate: '2026-11-03' },
  ];
  const check = runDataChecks({ rows }).checks.find((c) => c.title === 'Fonlar aynı fiyat gününde');
  assert.equal(check.status, 'warn');
});

test('Veri kontrolü: sabah hissenin dünkü kapanışı fonlarla "farklı gün" sayılmaz', () => {
  const rows = [
    { code: 'ZBJ', units: 1, currency: 'TRY', kind: 'YAT', quoteDate: '2026-12-04' },
    { code: 'AIS', units: 1, currency: 'TRY', kind: 'YAT', quoteDate: '2026-12-04' },
    { code: 'ISCTR', units: 1, currency: 'TRY', kind: 'HISSE', quoteDate: '2026-12-03' },
  ];
  const check = runDataChecks({ rows }).checks.find((c) => c.title === 'Fonlar aynı fiyat gününde');
  assert.equal(check.status, 'ok');
});

test('Tahmini enflasyon: son açıklanan aylık TÜFE geçen güne göre bölünür', () => {
  // Eylül 4.368,20 → Ekim 4.480,88 (%2,58); 2 günlük tahmin ≈ %0,168
  const values = [4289.26, 4289.26, 4368.201771, 4368.201771, 4480.884378, 4480.884378];
  const est = estimatedInflation(values, 2);
  near(assert, est.monthly, (4480.884378 / 4368.201771 - 1) * 100, 1e-9);
  near(assert, est.estimate, ((4480.884378 / 4368.201771) ** (2 / 30.44) - 1) * 100, 1e-9);
  near(assert, estimatedInflation(values, 30.44).estimate, est.monthly, 1e-9);   // tam bir ay = aylık oran
  assert.equal(estimatedInflation([100, 100], 5), null);                          // tek değer: tahmin yok
});

test('Satış sonrası: gerçekleşen kâr ve kart kârı başlangıç değerinden ölçülür, toplamı değer artışına eşit', () => {
  // 3 Kasım öncesi 1.000 adet ortalama 5,51'den alınmış; 3 Kasım değeri 5,572.
  const txs = [
    { date: '2026-10-01', code: 'ZB', type: 'AL', units: 500, price: 5.50 },
    { date: '2026-10-20', code: 'ZB', type: 'AL', units: 500, price: 5.52 },
    { date: '2026-11-06', code: 'ZB', type: 'SAT', units: 400, price: 5.62 },
    { date: '2026-11-09', code: 'ZB', type: 'AL', units: 200, price: 5.60 },
  ];
  const calc = cashflowCalendar(txs, '2026-11-03', { ZB: { unitTRY: 5.572 } });
  // Satış kârı 3 Kasım değerinden: 400 × (5,62 − 5,572) = 19,2 (ortalama maliyetle 44 olurdu)
  near(assert, calc.realizedSales[0].amount, 400 * (5.62 - 5.572), 1e-9);
  // Kalan 800 adedin başlangıçtan beri maliyeti: 600 × 5,572 + 200 × 5,60
  near(assert, calc.sinceStart.ZB.units, 800);
  near(assert, calc.sinceStart.ZB.cost, 600 * 5.572 + 200 * 5.60, 1e-9);
  // Bugün fiyat 5,65 → kart kârı + gerçekleşen = 3 Kasım'dan beri değer artışı (nakit dahil)
  const price = 5.65;
  const cardGain = 800 * price - calc.sinceStart.ZB.cost;
  const valueChange = (800 * price + 400 * 5.62 - 200 * 5.60) - 1000 * 5.572;
  near(assert, cardGain + calc.realizedSales[0].amount, valueChange, 1e-9);
});

test('Sunucu değerleri yalnızca eksik günleri doldurur; cihaz kaydının ve bugünün üzerine yazmaz', () => {
  store.setSetting('trackingStart', '2026-11-03');
  store.setPortfolioValue('2026-11-10', 525550.11);
  const added = store.fillValueGaps([
    { date: '2026-11-10', value: 1 },          // cihaz kaydı var: değişmez
    { date: '2026-11-11', value: 525700.5 },   // eksik gün: doldurulur
    { date: '2026-11-12', value: 2 },          // bugün: cihaz kaydeder, doldurulmaz
    { date: '2026-11-01', value: 3 },          // takip başlangıcından önce: alınmaz
  ], '2026-11-12');
  assert.equal(added, 1);
  const history = store.valueHistory();
  assert.equal(history['2026-11-10'], 525550.11);
  assert.equal(history['2026-11-11'], 525700.5);
  assert.equal(history['2026-11-12'], undefined);
  assert.equal(history['2026-11-01'], undefined);
});

test('12 gün taranmadığında aradaki alımların kârı para girişi sanılmaz (defter yöntemi)', () => {
  const { accountBook, bookCashflow } = assetGroups;
  const ledgerBefore = { positions: { ZBJ: { units: 10000, cost: 55720 } }, realized: [] };
  const base = { ZBJ: { units: 10000, unitTRY: 5.572 }, THF: { units: 1000, unitTRY: 2.7 } };
  const before = accountBook([{ code: 'ZBJ', units: 10000 }, { code: 'THF', units: 1000 }], 100, ledgerBefore, base);
  // 130.000 TL yatırıldı, 23.276 adet 5,58'den alındı (129.880,08), bir satıştan 377 TL kâr geldi.
  const ledgerAfter = { positions: { ZBJ: { units: 33276, cost: 55720 + 129880.08 } }, realized: [{ amount: 377 }] };
  const after = accountBook([{ code: 'ZBJ', units: 33276 }, { code: 'THF', units: 1000 }], 100 + 130000 - 129880.08 + 377, ledgerAfter, base);
  near(assert, bookCashflow(before, after), 130000, 1e-6);
  // Eski fiyat yöntemi aradaki alımın kârını (23.276 × 0,066) para girişi sanıyordu.
  const prev = { total: 10000 * 5.572 + 2700 + 100, frozenValue: 2700, units: { ZBJ: 10000, THF: 1000 }, unitTRY: { ZBJ: 5.572, THF: 2.7 } };
  const cur = { total: 33276 * 5.646 + 2700 + 100 + 130000 - 129880.08 + 377, frozenValue: 2700, units: { ZBJ: 33276, THF: 1000 }, unitTRY: { ZBJ: 5.646, THF: 2.7 } };
  assert.ok(unexplainedChange(prev, cur).amount - 130000 > 1000);
  // Defterdeki adet Midas'la tutmuyorsa (eksik işlem geçmişi) defter kullanılmaz.
  assert.equal(accountBook([{ code: 'ZBJ', units: 33000 }], 100, ledgerAfter, base), null);
});

test('Gün başı adetleri eski bir taramadan geliyorsa artan adetler "bugün alındı" sayılmaz', () => {
  store.recordDayPositions('2026-11-14', { ZBJ: { units: 12857, midasCost: 70970.64 } }, '2026-11-04T11:32:58Z');
  store.recordDayPositions('2026-11-16', { ZBJ: { units: 40028, midasCost: 223756.52 } }, '2026-11-16T14:58:37Z');
  assert.equal(store.dayOpeningRows('2026-11-16', '2026-11-13'), null);
  // Ertesi gün açılış dünkü (güncel) taramadan gelir ve kullanılır.
  store.recordDayPositions('2026-11-17', { ZBJ: { units: 40028, midasCost: 223756.52 } }, '2026-11-17T10:00:00Z');
  assert.equal(store.dayOpeningRows('2026-11-17', '2026-11-16').ZBJ.units, 40028);
});

test('Pazar günü verilen fon emri pazartesinin alımı sayılır', () => {
  const row = {
    code: 'ZBJ', units: 16730, price: 5.65, currency: 'TRY',
    dailyUnitPriceNowTRY: 5.646, dailyUnitPricePrevTRY: 5.63, marketValueTRY: 16730 * 5.646,
  };
  const tx = { source: 'midas', date: '2026-11-15', code: 'ZBJ', type: 'AL', units: 6730, price: 5.65, currency: 'TRY' };
  const result = applyDailyMarketTransactions([row], [tx], '2026-11-16', { windowStart: '2026-11-13' });
  // 10.000 eski adet dünden bugüne; 6.730 yeni adet alış fiyatından.
  near(assert, result.rows[0].dailyPLTRY, 10000 * (5.646 - 5.63) + 6730 * (5.646 - 5.65), 1e-6);
});

test('Getiri grafiği: para girişi birikmiş gerçek getiriyi artırmaz', () => {
  const r = realReturn({ '2026-11-03': 100000, '2026-11-04': 101000, '2026-11-05': 152010 },
    [{ date: '2026-11-05', amount: 50000 }]);
  near(assert, r.growthPct[0], 0);
  near(assert, r.growthPct[1], 1, 1e-9);
  // 5 Kasım: (152.010 − 50.000) / 101.000 = %1 daha → birikmiş %2,01
  near(assert, r.growthPct[2], 2.01, 1e-9);
  near(assert, r.growthPct.at(-1), r.twr, 1e-12);
});

test('TÜFE çizgisi: iki açıklama arasında gerçek rakama doğru yükselir, açıklanmamış ayda önceki ayın oranıyla ilerler', () => {
  const calendar = ['2026-10-03', '2026-10-20', '2026-11-03', '2026-11-18', '2026-12-03', '2026-12-04', '2027-01-20'];
  //                 Eylül açıkl.  aynı          Ekim açıkl. (%2,58) aynı    Kasım açıkl. (%2)  aynı        gecikmiş
  const values = [100, 100, 102.58, 102.58, 104.6316, 104.6316, 104.6316];
  const out = spreadMonthlyCpi(values, calendar);
  for (const i of [0, 2, 4]) near(assert, out[i], values[i]);     // açıklama günleri gerçek değer
  near(assert, out[1], 100 * 1.0258 ** (17 / 31), 1e-9);
  near(assert, out[3], 102.58 * 1.02 ** (15 / 30), 1e-9);         // 18 Kasım: Kasım'ın açıklanan oranı
  near(assert, out[5], 104.6316 * 1.02 ** (1 / 30.44), 1e-9);     // Aralık: Kasım oranıyla
  near(assert, out[6], 104.6316 * 1.02, 1e-9);                    // açıklama gecikirse bir aylık oranda durur
  assert.equal(values[1], 100);                                   // verilen dizi değişmez
});

test('TÜFE çizgisi: enflasyon yavaşlayınca açıklama gününde aşağı atlamaz', () => {
  const calendar = Array.from({ length: 95 }, (_, i) => new Date(Date.UTC(2026, 9, 5 + i)).toISOString().slice(0, 10));
  const values = calendar.map((date) => (date < '2026-11-03' ? 100 : date < '2026-12-03' ? 102.58 : 103.7));
  const out = spreadMonthlyCpi(values, calendar);
  for (let i = 1; i < out.length; i += 1) assert.ok(out[i] >= out[i - 1] - 1e-9, `${calendar[i]}: ${out[i]} < ${out[i - 1]}`);
  assert.deepEqual(spreadMonthlyCpi([null, null], calendar.slice(0, 2)), [null, null]);
});

test('Tasfiyedeki fonlar kayıtlardan bir kez çıkarılır; sunucunun eski kayıtları da düzeltilerek doldurulur', () => {
  store.setSetting('trackingStart', '2026-11-03');
  store.setPortfolioValue('2026-11-17', 706186.47);
  store.setPortfolioValue('2026-11-18', 706500.12);
  assert.equal(store.excludeFrozenFromRecords(['THF', 'TP2'], 440805.2, '2026-12-02'), true);
  near(assert, store.valueHistory()['2026-11-17'], 706186.47 - 440805.2, 0.006);
  near(assert, store.valueHistory()['2026-11-18'], 706500.12 - 440805.2, 0.006);
  // İkinci çağrı hiçbir şeyi değiştirmez (her cihazda bir kez).
  assert.equal(store.excludeFrozenFromRecords(['THF', 'TP2'], 440805.2, '2026-12-02'), false);
  near(assert, store.valueHistory()['2026-11-17'], 706186.47 - 440805.2, 0.006);
  // Sunucunun değişiklikten önceki kaydı tasfiyedekileri içerir: düşülerek doldurulur.
  store.fillValueGaps([{ date: '2026-11-19', value: 706900 }, { date: '2026-12-03', value: 266000 }], '2026-12-04');
  near(assert, store.valueHistory()['2026-11-19'], 706900 - 440805.2, 0.006);
  near(assert, store.valueHistory()['2026-12-03'], 266000, 0.006);
});

test('Fiyatı bir iki gün geciken fon kapanmış sayılmaz; bir haftadan uzun süredir gelmeyen sayılır', async () => {
  const { priceStopped } = await import('../assets/js/util.js');
  const last = '2030-12-25';
  for (const date of ['2030-12-25', '2030-12-24', '2030-12-20', '2030-12-18']) assert.equal(priceStopped(date, last), false, date);
  for (const date of ['2030-12-17', '2030-09-16', '2028-11-29']) assert.equal(priceStopped(date, last), true, date);
  assert.equal(priceStopped(null, last), false);
  assert.equal(priceStopped('2030-12-01', undefined), false);
});
