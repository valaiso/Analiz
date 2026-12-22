/* Vergi beyanı özeti (tahmini): bir yılın gelirleri, ertesi yılın Mart ayında verilen yıllık beyanname için.

   Kapsam (Türkiye'de yerleşik birey):
   - Yurt dışı hisse/ETF satış kazancı (değer artışı): alış ve satış bedeli işlem günü geçerli TCMB döviz
     alış kuruyla TL'ye çevrilir; Yİ-ÜFE artışı %10 ve üzeriyse maliyet, satıştan önceki ayın endeksine göre
     artırılır (GVK mük. 81). Aynı yılın zararı kazançtan düşülür. İstisna yok: kazanç varsa beyan edilir.
   - Yurt dışı temettü: brüt tutar (ABD'de kesilen vergi dahil) beyan sınırını aşarsa beyan edilir; ABD'de
     kesilen vergi Türkiye'de hesaplanan vergiden mahsup edilebilir.
   - Eurobond kuponu (Hazine, stopaj %0): tevkifata tabi gelir; toplamı sınırı aşarsa beyan edilir.
   - Fon, BIST hissesi, TL devlet tahvili: stopaj nihai vergidir, beyan edilmez.
   Tutarlar tahmindir; kesin beyan için aracı kurumun yıllık raporu ve bir mali müşavir esas alınmalı. */

import { DB, indexForDate, usdTryAtIndex } from './data.js';
import { fifoLots } from './tax.js';
import { bondCashflows, bondFx } from './bonds.js';

/**
 * Gelir yılına göre beyan sınırları (GVK 86): tevkifatsız (yurt dışı) gelir ve tevkifata tabi gelir (103. maddedeki
 * tarifenin ikinci dilimi). Yeni yılın tutarları aralık sonunda Resmî Gazete'deki Gelir Vergisi Genel Tebliği ile
 * açıklanır (2026: Seri No 332); açıklanınca buraya eklenir.
 */
export const TAX_LIMITS = {
  2025: { foreignIncome: 18000, withheldIncome: 330000 },
  2026: { foreignIncome: 22000, withheldIncome: 400000 },
};
/** Yılın sınırları; o yıl girilmemişse en yakın bilinen yılınki (`year` hangi yılın sınırı olduğunu söyler). */
export function limitsFor(year) {
  const known = Object.keys(TAX_LIMITS).map(Number);
  const earlier = known.filter((y) => y <= year);
  const used = earlier.length ? Math.max(...earlier) : Math.min(...known);
  return { year: used, ...TAX_LIMITS[used] };
}

/** ABD'nin Türkiye'de yerleşik bireyin temettüsünden kestiği vergi (vergi anlaşması oranı). */
export const US_DIVIDEND_TAX = 0.2;

/** Beyanı yaklaşan gelir yılı: Ocak–Mart'ta geçen yıl, sonrasında içinde bulunulan yıl. */
export function declarationYear(today) {
  const year = Number(String(today).slice(0, 4));
  return Number(String(today).slice(5, 7)) <= 3 ? year - 1 : year;
}

const minusDay = (iso) => new Date(Date.parse(`${iso}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);

/**
 * İşlem günü geçerli dolar kuru: TCMB alış kuru (bir önceki iş günü ilan edilen). TCMB serisi yoksa
 * işlem gününün piyasa kuru kullanılır ve `official: false` döner.
 */
export function usdRateFor(date) {
  const official = DB.benchmarks?.USDTRY_TCMB?.values;
  if (official?.length) {
    for (let idx = indexForDate(minusDay(date)), back = 0; idx >= 0 && back < 10; idx -= 1, back += 1) {
      if (official[idx] > 0) return { rate: official[idx], official: true };
    }
  }
  for (let idx = indexForDate(date), back = 0; idx >= 0 && back < 10; idx -= 1, back += 1) {
    const market = usdTryAtIndex(idx);
    if (market > 0) return { rate: market, official: false };
  }
  return { rate: null, official: false };
}

const previousMonth = (date) => {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, '0')}`;
};

/** Maliyet endeksleme oranı: satıştan önceki ayın Yİ-ÜFE'si / alıştan önceki ayınki; artış %10'dan azsa 1, veri yoksa null. */
export function indexationRatio(buyDate, sellDate, monthly = DB.benchmarks?.YIUFE?.monthly) {
  const from = monthly?.[previousMonth(buyDate)];
  const to = monthly?.[previousMonth(sellDate)];
  if (!(from > 0) || !(to > 0)) return null;
  return to / from >= 1.1 ? to / from : 1;
}

/** Yurt dışı menkul kıymet mi (ABD ETF/hisse; kripto değil)? */
export function isForeignSecurity(code, currency = '') {
  const meta = DB.byCode?.get(code);
  if (meta?.kind === 'CRYPTO') return false;
  return meta?.kind === 'US_ETF' || meta?.currency === 'USD' || currency === 'USD';
}

const inYear = (date, year) => String(date || '').startsWith(`${year}-`);

/**
 * Yılın yurt dışı hisse/ETF satışları, ilk giren ilk çıkar (FIFO) partileriyle.
 * Döner: { rows: [{ code, date, units, proceeds, cost, indexedCost, indexed, gain }], gain, proceeds, problems, official }
 */
export function foreignSales(txs, year) {
  const foreign = (txs || []).filter((tx) => tx?.code && isForeignSecurity(tx.code, tx.currency));
  const codes = [...new Set(foreign.filter((tx) => tx.type === 'SAT' && inYear(tx.date, year)).map((tx) => tx.code))].sort();
  const rows = [];
  const problems = new Set();
  let official = true;
  for (const code of codes) {
    const list = foreign.filter((tx) => tx.code === code);
    const rates = new Map(list.map((tx) => [tx.date, usdRateFor(tx.date)]));
    if ([...rates.values()].some((r) => !(r.rate > 0))) {
      problems.add(`${code}: bazı işlem günlerinin dolar kuru sitede yok; bu kodun satışları hesaba katılmadı`);
      continue;
    }
    if ([...rates.values()].some((r) => !r.official)) official = false;
    // Fiyat TL yazılmış işlem kurla çarpılmaz.
    const { sold, oversold } = fifoLots(list, code, (tx) => (tx.currency === 'TRY' ? 1 : rates.get(tx.date).rate));
    if (oversold) problems.add(`${code}: satılan adedin bir kısmının alış kaydı yok; o kısım hesaba katılmadı`);
    for (const sale of sold) {
      if (!inYear(sale.date, year) || !(sale.units > 0)) continue;
      let indexedCost = 0;
      let indexed = false;
      for (const lot of sale.lots) {
        const ratio = indexationRatio(lot.date, sale.date);
        if (ratio === null) problems.add('Yİ-ÜFE verisi sitede yok: maliyetler endekslenmeden hesaplandı');
        if (ratio > 1) indexed = true;
        indexedCost += lot.units * lot.unitCost * (ratio || 1);
      }
      rows.push({ code, date: sale.date, units: sale.units, proceeds: sale.proceeds, cost: sale.cost, indexedCost, indexed,
        gain: sale.proceeds - indexedCost });
    }
  }
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return {
    rows,
    gain: rows.reduce((sum, row) => sum + row.gain, 0),
    proceeds: rows.reduce((sum, row) => sum + row.proceeds, 0),
    problems: [...problems],
    official,
  };
}

/** Yılın temettüleri: yurt dışı (brüt tahmini ve ABD'de kesilen vergi), yurt içi ve kodsuz/bilinmeyen. */
export function dividendSummary(list, year) {
  const rows = (list || []).filter((item) => inYear(item.date, year) && item.amount > 0);
  const foreign = rows.filter((item) => item.code && isForeignSecurity(item.code));
  const unknown = rows.filter((item) => !item.code || !DB.byCode?.get(item.code));
  const domestic = rows.filter((item) => !foreign.includes(item) && !unknown.includes(item));
  const foreignNet = foreign.reduce((sum, item) => sum + item.amount, 0);
  const foreignGross = foreignNet / (1 - US_DIVIDEND_TAX);
  return {
    foreignNet, foreignGross, foreignTaxPaid: foreignGross - foreignNet, foreignCount: foreign.length,
    domesticNet: domestic.reduce((sum, item) => sum + item.amount, 0),
    unknownNet: unknown.filter((item) => !foreign.includes(item)).reduce((sum, item) => sum + item.amount, 0),
  };
}

/** Yılın tahvil kuponları (TL karşılığı, ödeme günü kuruyla). `expected`: henüz ödenmemiş (tahmini). */
export function couponSummary(list, year, today) {
  const rows = [];
  for (const bond of list || []) {
    if (!bond?.maturity) continue;
    for (const flow of bondCashflows(bond)) {
      if (flow.kind !== 'kupon' || !inYear(flow.date, year)) continue;
      const fx = bond.currency === 'USD' ? usdRateFor(flow.date).rate : bondFx(bond.currency || 'TRY', flow.date);
      rows.push({
        isin: bond.isin, currency: bond.currency || 'TRY', date: flow.date, amount: flow.amount,
        amountTRY: fx > 0 ? flow.amount * fx : null, expected: flow.date > today,
      });
    }
  }
  const sum = (filter) => rows.filter(filter).reduce((total, row) => total + (row.amountTRY || 0), 0);
  return {
    rows: rows.sort((a, b) => a.date.localeCompare(b.date)),
    euroTRY: sum((row) => row.currency !== 'TRY'),
    tlTRY: sum((row) => row.currency === 'TRY'),
    missingRate: rows.some((row) => row.amountTRY === null),
  };
}
