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

test('Kupon oranı kirli − temiz fiyattan çıkar; alış günü değer ödenen tutar, kupon günü değer kupon kadar düşer', () => {
  const bond = { ...b.bondFromReceipt(b.parseBondReceipt(ALIS), 'tahvil'), id: 't', coupons: [] };
  const dates = b.couponDates(bond);
  assert.equal(dates.length, 4);
  assert.equal(dates.at(-1), '2031-12-29');
  // 60 günde 5 puan işlemiş → 182 günlük dönemde ≈15,17 puan.
  near(bond.couponRate, 5 * b.daysBetween('2030-01-01', dates[0]) / 60, 0.01);
  near(b.bondValueNative(bond, '2030-03-02'), 2100);
  const before = b.bondValueNative(bond, b.daysBetween(dates[0], dates[0]) === 0 ? '2030-07-01' : dates[0]);
  const after = b.bondValueNative(bond, dates[0]);
  assert.ok(before > after, 'kupon günü değer düşmeli');
  near(before - after, 2000 * bond.couponRate / 100, 3);
  assert.equal(b.bondValueNative(bond, '2031-12-29'), 0);
  assert.equal(b.bondValueNative(bond, '2030-03-01'), null);
});

test('Alış para girişi, kupon para çıkışı: getiri hesabında kupon günü zarar görünmez', () => {
  const bond = { ...b.bondFromReceipt(b.parseBondReceipt(ALIS), 'tahvil'), id: 't', coupons: [] };
  const first = b.couponDates(bond)[0];
  const flows = b.bondFlows(first, [bond]);
  assert.equal(flows[0].amount, 2100);
  assert.equal(flows[0].date, '2030-03-02');
  near(flows[1].amount, -2000 * bond.couponRate / 100);
  // Kupon gününde değer düşüşü + kupon çıkışı = yalnızca bir günlük faiz.
  const dayBefore = new Date(Date.parse(`${first}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const change = b.bondValueNative(bond, first) - b.bondValueNative(bond, dayBefore) - flows[1].amount;
  assert.ok(change > 0 && change < 5, String(change));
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
