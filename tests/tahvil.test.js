// Bankadan alınan tahvil: dekont okuma ve dekonttaki faiz/kuponla değerleme (internet gerekmez).
// Dekont ve tutarlar örnektir; kişisel bilgi (müşteri no, IBAN vb.) içermez.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const b = await import('../assets/js/bonds.js');
const near = (a, e, eps = 0.01) => assert.ok(Math.abs(a - e) <= eps, `${a} ≠ ${e}`);

const ALIS = `İŞLEM TİPİ               :PORTFÖYDEN SATIŞ                  FAİZ ORANI    :30,0000
İHRAÇÇI                  :HAZİNE                            TEMİZ FİYAT   :100,00000
TİPİ                     :Devlet Tahvili                    KİRLİ FİYAT   :105,00000
ISIN KODU                :TRT010199T11                      NOMİNAL       :2.000
PARA BİRİMİ              :TL                                İŞLEM TUTARI  :2.100,00 TL
İHRAÇ TARİHİ             :01/01/2030                        KOMİSYON      :-
İTFA TARİHİ              :29/12/2031
İŞLEM TARİHİ:02.03.2030 10:00:00
VALÖR :02/03/2030`;

test('Alış dekontu okunur (iki sütunlu ve tek boşluklu yapıştırma aynı sonucu verir)', () => {
  const r = b.parseBondReceipt(ALIS);
  assert.equal(r.type, 'alis');
  assert.equal(r.isin, 'TRT010199T11');
  assert.equal(r.currency, 'TRY');
  assert.equal(r.nominal, 2000);
  assert.equal(r.amount, 2100);
  assert.equal(r.date, '2030-03-02');
  assert.equal(r.issueDate, '2030-01-01');
  assert.equal(r.maturity, '2031-12-29');
  assert.equal(r.name, 'Hazine Devlet Tahvili');
  assert.deepEqual(b.parseBondReceipt(ALIS.replace(/ {2,}/g, ' ')), r);
});

test('Kupon oranı kirli − temiz fiyattan çıkar; değer iki ödeme arasında sabit: ilk kupona kadar ödenen, sonra alış maliyeti', () => {
  const bond = { ...b.bondFromReceipt(b.parseBondReceipt(ALIS), 'tahvil'), id: 't', coupons: [] };
  const dates = b.couponDates(bond);
  assert.equal(dates.length, 4);
  assert.equal(dates.at(-1), '2031-12-29');
  // 60 günde 5 puan işlemiş → 182 günlük dönemde ≈15,17 puan.
  near(bond.couponRate, 5 * b.daysBetween('2030-01-01', dates[0]) / 60, 0.01);
  // Alışta ödenen işlemiş faiz: (kirli 105 − temiz 100) × 2.000 / 100.
  near(b.purchaseAccrued(bond), 100);
  near(b.bondValueNative(bond, '2030-03-02'), 2100);
  const dayBefore = new Date(Date.parse(`${dates[0]}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  near(b.bondValueNative(bond, '2030-05-15'), 2100, 1e-9);
  near(b.bondValueNative(bond, dayBefore), 2100, 1e-9);
  // İlk kupon günü: alış maliyeti (ödenen − alıştaki işlemiş faiz); sonraki kuponlarda değişmez.
  near(b.bondValueNative(bond, dates[0]), 2000, 1e-9);
  near(b.bondValueNative(bond, dates[2]), 2000, 1e-9);
  assert.equal(b.bondValueNative(bond, '2031-12-29'), 0);
  assert.equal(b.bondValueNative(bond, '2030-03-01'), null);
});

test('Alış para girişi, kupon para çıkışı: kâr her güne bölünmez, kupon günü elde tutulan günlerin faizi yazılır', () => {
  const bond = { ...b.bondFromReceipt(b.parseBondReceipt(ALIS), 'tahvil'), id: 't', coupons: [] };
  const dates = b.couponDates(bond);
  const first = dates[0];
  const flows = b.bondFlows('2031-12-31', [bond]);
  assert.equal(flows[0].amount, 2100);
  assert.equal(flows[0].date, '2030-03-02');
  const coupon = 2000 * bond.couponRate / 100;
  near(flows[1].amount, -coupon);
  // Günlük kâr = değer değişimi − portföyden çıkan para (kupon/anapara bankaya geçer).
  const shift = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  const dayGain = (date) => {
    const out = flows.filter((f) => f.date === date).reduce((sum, f) => sum + f.amount, 0);
    return b.bondValueNative(bond, date) - b.bondValueNative(bond, shift(date, -1)) - out;
  };
  // Kupon olmayan günlerde kâr yok.
  assert.equal(dayGain('2030-05-15'), 0);
  assert.equal(dayGain(shift(first, 5)), 0);
  // İlk kupon günü: kupon − alışta ödenen işlemiş faiz (yalnızca elde tutulan günlerin faizi).
  near(dayGain(first), coupon - 100, 1e-6);
  near(dayGain(first), coupon * b.daysBetween('2030-03-02', first) / b.daysBetween('2030-01-01', first), 0.5);
  // Sonraki kupon günü kuponun tamamı; vade günü son kupon + (anapara − alış maliyeti).
  near(dayGain(dates[1]), coupon, 1e-6);
  near(dayGain('2031-12-29'), coupon + 2000 - 2000, 1e-6);
  // Toplam kâr = gelen kuponlar + anapara − ödenen.
  near(-flows.reduce((sum, f) => sum + f.amount, 0), 4 * coupon + 2000 - 2100, 1e-6);
});

test('Kupon dekontu okunur; satıştan sonra tahvil portföyde yok', () => {
  const kupon = `KUPON SIRASI/TOP.KUPON ADET    :1/4
TİPİ                :DEVLET TAHVILI                         KUPON BRÜT FAİZ ORANI          :15,0000
ISIN KODU           :TRT010199T11                           NOMİNAL                        :2.000
DÖVİZ CİNSİ         :TL                                     HESABA GEÇEN NET KUPON TUTARI  :300,00 TL
KIYMET VADESİ       :29/12/2031
VALÖR :01/07/2030
AÇIKLAMA:TRT010199T11 KUPON İTFA 01/07/2030 /`;
  const r = b.parseBondReceipt(kupon);
  assert.equal(r.type, 'kupon');
  assert.equal(r.amount, 300);
  assert.equal(r.date, '2030-07-01');
  assert.equal(r.couponRate, 15);
  assert.equal(r.couponCount, 4);
  const bond = { ...b.bondFromReceipt(b.parseBondReceipt(ALIS), 'tahvil'), id: 't', coupons: [], sale: { date: '2030-05-01', amount: 2150 } };
  assert.equal(b.bondValueNative(bond, '2030-05-01'), 0);
  const flows = b.bondFlows('2031-12-31', [bond]);
  assert.deepEqual(flows.map((f) => f.amount), [2100, -2150]);
});

test('Dolar tahvil: 6 aylık kupon, değer o günün dolar kuruyla TL', () => {
  const bond = {
    id: 'u', kind: 'eurobond', isin: 'US0000000001', currency: 'USD', nominal: 1000, paid: 990,
    buyDate: '2030-02-01', maturity: '2032-08-15', couponRate: 2.5, coupons: [],
  };
  const dates = b.couponDates(bond);
  assert.equal(dates.find((d) => d > bond.buyDate), '2030-02-15');
  assert.equal(dates.at(-1), '2032-08-15');
  near(b.bondValueNative(bond, '2030-02-01'), 990);
  assert.ok(b.bondYield(bond) > 0.05);
});

test('Web sayfasından kopyalanan dekont (bölünmez boşluklu) da okunur', () => {
  const r = b.parseBondReceipt(ALIS.replace(/ /g, '\u00a0'));
  assert.equal(r.type, 'alis');
  assert.equal(r.amount, 2100);
  assert.equal(r.maturity, '2031-12-29');
});

// Bankanın işlem ekranından kopyalanan alış: iki nokta yok, ad ile değer bitişik. Değerler örnektir.
const EKRAN = `ISINTRT170929T12
İşlem TipiAlış
Kıymet TürüDevlet Tahvilleri
İşlem Tutarı10.525,00 TL
Vergi0,00 TL
Komisyon0,00 TL
Döviz CinsiTL
İşlem Tarihi02/03/2030
Hesap No12345678
Vade / İtfa Tarihi29/09/2031
Valör Tarihi02/03/2030
Nominal10000
Temiz Fiyat100,000000 TL
Kirli Fiyat105,250000 TL
Basit Faiz30,5000
İşlem DurumuOnay`;

test('İşlem ekranından kopyalanan alış (iki noktasız, bitişik) okunur; hesap no kayda girmez', () => {
  const r = b.parseBondReceipt(EKRAN);
  assert.equal(r.type, 'alis');
  assert.equal(r.isin, 'TRT170929T12');
  assert.equal(r.name, 'Devlet Tahvilleri');
  assert.equal(r.currency, 'TRY');
  assert.equal(r.nominal, 10000);
  assert.equal(r.amount, 10525);
  assert.equal(r.date, '2030-03-02');
  assert.equal(r.maturity, '2031-09-29');
  assert.equal(r.cleanPrice, 100);
  assert.equal(r.dirtyPrice, 105.25);
  assert.equal(r.yieldPct, 30.5);
  const bond = b.bondFromReceipt(r, 'tahvil');
  assert.ok(bond.couponRate > 0);
  assert.ok(!JSON.stringify(bond).includes('12345678'));
  // Ad ile değer arasında boşluk/sekme ya da değer alt satırda olsa da sonuç aynı.
  const labels = ['ISIN', 'İşlem Tipi', 'Kıymet Türü', 'İşlem Tutarı', 'Vergi', 'Komisyon', 'Döviz Cinsi', 'İşlem Tarihi', 'Hesap No',
    'Vade / İtfa Tarihi', 'Valör Tarihi', 'Nominal', 'Temiz Fiyat', 'Kirli Fiyat', 'Basit Faiz', 'İşlem Durumu'];
  const rows = EKRAN.split('\n').map((line) => {
    const label = labels.find((name) => line.startsWith(name));
    return [label, line.slice(label.length)];
  });
  assert.deepEqual(b.parseBondReceipt(rows.map(([label, value]) => `${label}\t${value}`).join('\n')), r);
  assert.deepEqual(b.parseBondReceipt(rows.map(([label, value]) => `${label} ${value}`).join('\n')), r);
  assert.deepEqual(b.parseBondReceipt(rows.map(([label, value]) => `${label}\n${value}`).join('\n')), r);
});

test('Vade (anapara) dekontu kupon sanılmaz', () => {
  const itfa = `TİPİ                :DEVLET TAHVILI                         KUPON SIRASI/TOP.KUPON ADET    :4/4
ISIN KODU           :TRT010199T11                           NOMİNAL                        :2.000
DÖVİZ CİNSİ         :TL                                     HESABA GEÇEN NET KUPON TUTARI  :2.300,00 TL
VALÖR :29/12/2031
AÇIKLAMA:TRT010199T11 KUPON VE ANAPARA İTFA 29/12/2031 /`;
  const r = b.parseBondReceipt(itfa);
  assert.equal(r.type, 'itfa');
  assert.equal(r.date, '2031-12-29');
});

test('Kupon stopajı ayarı: yalnızca karar tarihinden sonraki TL kuponlarına uygulanır; dekontlu kupon ve eurobond etkilenmez', async () => {
  const store = await import('../assets/js/store.js');
  const bond = {
    id: 'x', kind: 'tahvil', isin: 'TRT010199T11', currency: 'TRY', nominal: 1000, paid: 1000, couponRate: 10, couponCount: 4,
    buyDate: '2027-06-01', issueDate: '2027-03-15', maturity: '2029-03-15',
  };
  const gross = () => b.bondCashflows(bond).filter((f) => f.kind === 'kupon').map((f) => [f.date, f.amount]);
  assert.ok(gross().every(([, amount]) => amount === 100), 'varsayılan %0');
  store.setSetting('bondCouponTaxPct', 10);
  try {
    // Karar 2027 sonuna kadar: önceki kupon kesintisiz, sonraki ayardaki oranla.
    assert.deepEqual([b.couponTaxPct(bond, '2027-12-31'), b.couponTaxPct(bond, '2028-01-01')], [0, 10]);
    for (const [date, amount] of gross()) near(amount, date > b.BOND_TAX_DECISION_UNTIL ? 90 : 100);
    // Dekontu eklenmiş kupon: hesaba geçen tutar aynen kullanılır.
    const withReceipt = { ...bond, coupons: [{ date: '2028-03-15', amount: 95 }] };
    assert.equal(b.bondCashflows(withReceipt).find((f) => f.date === '2028-03-15').amount, 95);
    // Eurobond (dövizli) kuponunda stopaj yok.
    const euro = { ...bond, kind: 'eurobond', currency: 'USD' };
    assert.ok(b.bondCashflows(euro).filter((f) => f.kind === 'kupon').every((f) => f.amount === 100));
    // Hatırlatma: karar bitmeden yok; bittikten sonra TL tahvil varsa var, "kontrol ettim" sonrası yok.
    assert.equal(b.bondTaxReminderDue('2027-01-02', [bond]), false);
    assert.equal(b.bondTaxReminderDue('2027-12-31', [bond]), false);
    assert.equal(b.bondTaxReminderDue('2028-01-02', [bond]), true);
    assert.equal(b.bondTaxReminderDue('2028-01-02', [euro]), false);
    store.setSetting('bondTaxReminderDone', b.BOND_TAX_DECISION_UNTIL);
    assert.equal(b.bondTaxReminderDue('2028-01-02', [bond]), false);
  } finally {
    store.setSetting('bondCouponTaxPct', 0);
    store.setSetting('bondTaxReminderDone', null);
  }
});

test('Bankanın portföy tablosu: piyasa değeri sütundan, fiyattan (temizse faiz eklenir) ya da yakın sayıdan okunur', () => {
  const bond = {
    id: 't1', kind: 'tahvil', isin: 'TRT010199T11', currency: 'TRY', nominal: 2000, paid: 2100, couponRate: 15, couponCount: 4,
    buyDate: '2030-03-02', issueDate: '2030-01-01', maturity: '2031-12-29',
  };
  const day = '2030-06-01';
  const model = b.bondMarketValueNative(bond, day);
  const accrued = b.accruedInterest(bond, day);
  assert.ok(model > 0 && accrued > 0);
  const tr = (n, d = 2) => n.toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d });
  const market = Math.round(model * 0.98 * 100) / 100;

  // Sekmeli tablo, başlıklı: Piyasa Değeri sütunu (maliyet sütunu karıştırılmaz).
  const tab = `Kıymet\tISIN\tNominal\tMaliyet Tutarı\tPiyasa Değeri\nDevlet Tahvili\tTRT010199T11\t2.000\t${tr(2100)}\t${tr(market)}`;
  let [q] = b.parsePortfolioTable(tab, [bond], day);
  near(q.value, market);
  assert.equal(q.how, 'Piyasa değeri sütunu');
  assert.deepEqual(q.parts, [{ id: 't1', value: q.value }]);

  // Yalnızca temiz piyasa fiyatı: değer = fiyat × nominal / 100 + işlemiş faiz.
  const clean = (model * 1.01 - accrued) / 2000 * 100;
  [q] = b.parsePortfolioTable(`ISIN  Nominal  Piyasa Fiyatı\nTRT010199T11  2.000  ${tr(clean, 5)}`, [bond], day);
  near(q.value, clean * 20 + accrued, 0.05);

  // Web sayfasından kopya: her hücre ayrı satırda.
  [q] = b.parsePortfolioTable(`TRT010199T11\nNominal\n2.000\nPiyasa Değeri\n${tr(market)} TL\nTRT020299T22\nNominal\n5`, [bond], day);
  near(q.value, market);

  // Sütun adı yok: hesaplanana en yakın sayı (nominal ve ödenen tutar alınmaz).
  [q] = b.parsePortfolioTable(`TRT010199T11 2.000 ${tr(2100)} ${tr(market)}`, [bond], day);
  near(q.value, market);

  // Eldeki tahvil tabloda yoksa ya da değer çok uzaksa okunmaz.
  assert.deepEqual(b.parsePortfolioTable('TRT999999T99\t1\t2\t3', [bond], day), []);
  assert.deepEqual(b.parsePortfolioTable(`ISIN\tPiyasa Değeri\nTRT010199T11\t${tr(model * 3)}`, [bond], day), []);
});

test('Piyasa değeri kaydı: portföy değerini değiştirmez; piyasa tahmini o gün bankadakiyle aynı, vadede anapara', () => {
  const bond = {
    id: 't2', kind: 'tahvil', isin: 'TRT010199T11', currency: 'TRY', nominal: 2000, paid: 2100, couponRate: 15, couponCount: 4,
    buyDate: '2030-03-02', issueDate: '2030-01-01', maturity: '2031-12-29',
  };
  const before = b.bondMarketValueNative(bond, '2030-05-01');
  const mark = { date: '2030-06-01', value: Math.round(b.bondMarketValueNative(bond, '2030-06-01') * 0.97 * 100) / 100 };
  const marked = { ...bond, marks: b.withMark(bond, mark) };
  // Portföydeki değer iki ödeme arasında sabit; banka tablosu onu değiştirmez.
  assert.equal(b.bondValueNative(marked, '2030-06-01'), b.bondValueNative(bond, '2030-06-01'));
  assert.equal(b.bondValueNative(marked, '2030-06-02'), 2100);
  near(b.bondMarketValueNative(marked, '2030-05-01'), before);
  near(b.bondMarketValueNative(marked, '2030-06-01'), mark.value);
  assert.ok(b.bondMarketValueNative(marked, '2030-06-02') < b.bondMarketValueNative(bond, '2030-06-02'));
  assert.equal(b.bondMarketValueNative(marked, '2031-12-29'), 0);
  assert.equal(b.bondValueNative(marked, '2031-12-29'), 0);
  // Aynı gün yeniden kaydedilirse eskisi yenilenir.
  assert.equal(b.withMark(marked, { date: '2030-06-01', value: 1 }).length, 1);
});

test('Bildirim için değer planı: plandan hesaplanan değer her gün bondValueNative ile aynı', () => {
  const base = { ...b.bondFromReceipt(b.parseBondReceipt(ALIS), 'tahvil'), id: 't', coupons: [] };
  const bonds = [
    base,
    // Kupon dekontu 3 gün geç gelmiş.
    { ...base, id: 'k', coupons: [{ date: '2030-07-05', amount: 290 }] },
    // Vadeden önce satılmış.
    { ...base, id: 's', sale: { date: '2030-10-01', amount: 2150 } },
    // Kuponsuz (iskontolu) bono.
    { id: 'z', kind: 'tahvil', isin: 'TRB000000001', currency: 'TRY', nominal: 1000, paid: 900, buyDate: '2030-03-02', maturity: '2030-12-30', couponRate: 0, coupons: [] },
    // Eurobond (dolar cinsinden değer).
    { id: 'u', kind: 'eurobond', isin: 'US0000000001', currency: 'USD', nominal: 1000, paid: 990, buyDate: '2030-02-01', maturity: '2032-08-15', couponRate: 2.5, coupons: [] },
  ];
  const plan = b.bondBookSchedule(bonds);
  assert.equal(plan.length, bonds.length);
  assert.equal(plan[1].firstCoupon, '2030-07-05');
  assert.equal(plan[2].end, '2030-10-01');
  assert.equal(plan[3].firstCoupon, null);
  assert.equal(plan[4].currency, 'USD');
  for (let day = '2030-01-15'; day <= '2032-09-01'; day = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10)) {
    bonds.forEach((bond, i) => {
      const expected = b.bondValueNative(bond, day);
      const actual = b.bookValueFromSchedule(plan[i], day);
      if (expected === null) assert.equal(actual, null, `${bond.id} ${day}`);
      else near(actual, expected, 1e-3);
    });
  }
});
