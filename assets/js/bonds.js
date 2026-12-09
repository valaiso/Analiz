/* Tahvil / eurobond: bankadan alınan, dekont yapıştırılarak eklenen varlıklar.

   Değer internetten fiyat çekmeden, dekonttaki bilgilerle hesaplanır: ödenen tutar ile tahvilin
   kalan ödemeleri (kuponlar + vadede anapara) arasındaki getiri oranı bulunur ve her gün kalan
   ödemeler bu oranla bugüne indirilir. Alış günü değer tam ödenen tutardır, vadede anaparaya iner.

   Portföy hesabında: alış günü ödenen para "yatırılan para" sayılır (bankadan geldi); kupon ve
   vade ödemeleri banka hesabına geçtiği için o gün portföyden çıkan para sayılır. Böylece kupon
   günü değerin düşmesi zarar görünmez, getiri doğru kalır. */

import { DB, indexForDate, usdTryAtIndex, eurTryAtIndex } from './data.js';
import { bonds, valueHistory, cashflows } from './store.js';

const DAY_MS = 86400000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const toMs = (date) => Date.parse(`${date}T12:00:00Z`);
export const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY_MS);
const addDays = (date, n) => new Date(toMs(date) + n * DAY_MS).toISOString().slice(0, 10);
function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + n, 1, 12));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0, 12)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

/* ------------------------------------------------------------- dekont okuma */

/** "2.100,00 TL" → 2100; "105,25" → 105.25; "1.000" → 1000. */
export function parseTrNumber(text) {
  const match = String(text ?? '').match(/-?\d[\d.]*(?:,\d+)?/);
  if (!match) return null;
  const value = Number(match[0].replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

/** "18.11.2026 10:00:26" ya da "13/09/2028" → "2026-11-18". */
export function parseTrDate(text) {
  const match = String(text ?? '').match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
  if (!match) return null;
  const iso = `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  return ISO.test(iso) && !Number.isNaN(toMs(iso)) ? iso : null;
}

// Dekonttaki alan adları (uzundan kısaya: "İŞLEM TİPİ" içindeki "TİPİ" ayrı alan sanılmasın).
const LABELS = [
  'HESABA GEÇEN BRÜT KUPON TUTARI', 'HESABA GEÇEN NET KUPON TUTARI', 'KUPON SIRASI/TOP.KUPON ADET',
  'KUPON BRÜT FAİZ ORANI', 'VADEYE KALAN GÜN SAYISI', 'STOPAJ KESİNTİSİ', 'HESAP NUMARASI', 'BELGE NUMARASI',
  'PERSONEL SİCİL', 'DEKONT TİPİ', 'DEKONT ETTN', 'BELGE TARİHİ', 'İŞLEM TARİHİ', 'İŞLEM TUTARI', 'İŞLEM TİPİ',
  'İŞLEM REF', 'MÜŞTERİ NO', 'SIRA NO/ID', 'KİRLİ FİYAT', 'TEMİZ FİYAT', 'KIYMET VADESİ', 'İTFA TARİHİ',
  'İHRAÇ TARİHİ', 'İHRAÇ EDEN', 'PARA BİRİMİ', 'DÖVİZ CİNSİ', 'KUPON ORANI', 'KUPON TİPİ', 'FAİZ ORANI',
  'BİRİM FİYAT', 'ISIN KODU', 'IBAN NO', 'İHRAÇÇI', 'KOMİSYON', 'NOMİNAL', 'SENARYO', 'AÇIKLAMA', 'VALÖR',
  'VERGİ', 'TCKN', 'TİPİ', 'VADE',
];
const LABEL_RE = new RegExp(`(?:^|[\\s|])(${LABELS.map((l) => l.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})\\s*:`, 'gu');

// Web sayfasından ya da PDF'ten kopyalanan metinde boşluklar "bölünmez boşluk" gibi farklı
// karakterler olabilir; hepsi normal boşluğa çevrilir.
const cleanText = (text) => String(text || '').normalize('NFC').replace(/[\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff]/g, ' ');

/** Dekont metnindeki "ALAN : değer" çiftleri (aynı satırda iki sütun olabilir). */
export function receiptFields(text) {
  const fields = {};
  for (const line of cleanText(text).split(/\r?\n/)) {
    const hits = [...line.matchAll(LABEL_RE)];
    hits.forEach((hit, i) => {
      const start = hit.index + hit[0].length;
      const end = i + 1 < hits.length ? hits[i + 1].index : line.length;
      const value = line.slice(start, end).trim();
      if (value && !(hit[1] in fields)) fields[hit[1]] = value;
    });
  }
  return fields;
}

const currencyOf = (text) => {
  const value = String(text || '').toLocaleUpperCase('tr');
  if (/USD|DOLAR|\$/.test(value)) return 'USD';
  if (/EUR|AVRO|€/.test(value)) return 'EUR';
  if (/TL|TRY|TÜRK/.test(value)) return 'TRY';
  return null;
};

/**
 * Banka dekontunu okur. Döner:
 *  { type: 'alis'|'satis'|'kupon'|'itfa', isin, name, currency, nominal, date, amount, cleanPrice, dirtyPrice,
 *    yieldPct, issueDate, maturity, couponRate (dönem başı %), couponSeq, couponCount }
 * Tanınmazsa null.
 */
export function parseBondReceipt(text) {
  const f = receiptFields(text);
  const raw = cleanText(text);
  const isin = (f['ISIN KODU'] || raw).match(/\b([A-Z]{2}[A-Z0-9]{9}\d)\b/)?.[1] || null;
  if (!isin) return null;
  const description = String(f['AÇIKLAMA'] || '').toLocaleUpperCase('tr');
  const action = String(f['İŞLEM TİPİ'] || '').toLocaleUpperCase('tr');
  const isCoupon = Boolean(f['HESABA GEÇEN NET KUPON TUTARI'] || f['HESABA GEÇEN BRÜT KUPON TUTARI']) || /KUPON/.test(description);
  let type = null;
  // Vade (anapara) ödemesi: tahvil vade gününde zaten kapanır; kupon sanılıp anapara kupon yazılmasın.
  if (/ANAPARA/.test(description + action) || (/İTFA/.test(action) && !isCoupon)) type = 'itfa';
  else if (isCoupon) type = 'kupon';
  // Banka gözünden yazılır: "PORTFÖYDEN SATIŞ" = banka sattı, müşteri aldı.
  else if (/PORTFÖYDEN|MÜŞTERİYE|ALIM|^ALIŞ/.test(action)) type = 'alis';
  else if (/PORTFÖYE|MÜŞTERİDEN|SATIM|^SATIŞ/.test(action)) type = 'satis';
  else if (/İTFA/.test(description)) type = 'itfa';
  const [seq, count] = String(f['KUPON SIRASI/TOP.KUPON ADET'] || '').split('/').map((v) => parseTrNumber(v));
  const name = [f['İHRAÇÇI'] || f['İHRAÇ EDEN'], f['TİPİ']].filter(Boolean).join(' ')
    .replace(/İ/g, 'i').toLowerCase().replace(/(^|\s)\S/g, (c) => c.toLocaleUpperCase('tr')) || isin;
  const couponAmount = parseTrNumber(f['HESABA GEÇEN NET KUPON TUTARI'] || f['HESABA GEÇEN BRÜT KUPON TUTARI']);
  return {
    type,
    isin,
    name,
    currency: currencyOf(f['PARA BİRİMİ'] || f['DÖVİZ CİNSİ']) || (isin.startsWith('TR') ? 'TRY' : null),
    nominal: parseTrNumber(f['NOMİNAL']),
    date: parseTrDate(f['VALÖR']) || parseTrDate(f['İŞLEM TARİHİ']) || parseTrDate(description),
    amount: type === 'kupon' ? couponAmount : parseTrNumber(f['İŞLEM TUTARI']) ?? (type === 'itfa' ? couponAmount : null),
    cleanPrice: parseTrNumber(f['TEMİZ FİYAT']),
    dirtyPrice: parseTrNumber(f['KİRLİ FİYAT']),
    yieldPct: parseTrNumber(f['FAİZ ORANI']),
    issueDate: parseTrDate(f['İHRAÇ TARİHİ']),
    maturity: parseTrDate(f['İTFA TARİHİ'] || f['KIYMET VADESİ'] || f['VADE']),
    couponRate: parseTrNumber(f['KUPON BRÜT FAİZ ORANI']) ?? null,
    annualCouponRate: parseTrNumber(f['KUPON ORANI']) ?? null,
    couponSeq: Number.isFinite(seq) ? seq : null,
    couponCount: Number.isFinite(count) ? count : null,
  };
}

/* -------------------------------------------------------------- ödeme planı */

/**
 * Kupon tarihleri. TL devlet tahvili: ihraçtan itibaren eşit (≈182 gün) dönemler, sonuncusu vade.
 * Döviz (eurobond): vadeden geriye 6'şar ay. Kuponsuz tahvilde boş.
 */
export function couponDates(bond) {
  if (!(bond?.couponRate > 0) || !ISO.test(bond.maturity || '')) return [];
  if (bond.currency === 'TRY' && ISO.test(bond.issueDate || '')) {
    const total = daysBetween(bond.issueDate, bond.maturity);
    const count = bond.couponCount > 0 ? bond.couponCount : Math.max(1, Math.round(total / 182));
    return Array.from({ length: count }, (_, k) => (k === count - 1 ? bond.maturity : addDays(bond.issueDate, Math.round(total * (k + 1) / count))));
  }
  const out = [];
  const floor = bond.issueDate || addMonths(bond.buyDate || bond.maturity, -6);
  for (let k = 0; k < 400; k += 1) {
    const date = addMonths(bond.maturity, -6 * k);
    if (date <= floor) break;
    out.unshift(date);
  }
  return out;
}

/**
 * Alış dekontundan dönem başı kupon oranı (% nominal): kirli − temiz fiyat = işlemiş faiz;
 * son kupon (ya da ihraç) gününden valöre geçen güne bölünüp dönem uzunluğuyla çarpılır.
 */
export function inferCouponRate({ cleanPrice, dirtyPrice, issueDate, maturity, buyDate, currency, couponCount }) {
  if (!(cleanPrice > 0) || !(dirtyPrice > 0) || !ISO.test(buyDate || '') || !ISO.test(maturity || '')) return null;
  const accrued = dirtyPrice - cleanPrice;
  if (accrued <= 1e-6) return 0;
  // Dönem sınırları için geçici bir oranla plan çıkarılır.
  const dates = couponDates({ couponRate: 1, maturity, issueDate, buyDate, currency, couponCount });
  const next = dates.find((date) => date > buyDate);
  if (!next) return null;
  const previous = [...dates].reverse().find((date) => date <= buyDate)
    || (currency === 'TRY' ? issueDate : addMonths(next, -6));
  if (!ISO.test(previous || '')) return null;
  const elapsed = daysBetween(previous, buyDate);
  const period = daysBetween(previous, next);
  if (!(elapsed > 0) || !(period > 0)) return null;
  return round(accrued * period / elapsed, 3);
}

/** Tahvilin alıştan sonraki ödemeleri: [{ date, amount, kind: 'kupon'|'anapara' }] (tahvilin para biriminde). */
export function bondCashflows(bond) {
  if (!bond || !(bond.nominal > 0) || !ISO.test(bond.maturity || '')) return [];
  const coupon = bond.nominal * (bond.couponRate || 0) / 100;
  const received = Array.isArray(bond.coupons) ? bond.coupons : [];
  const flows = [];
  for (const date of couponDates(bond)) {
    if (date <= bond.buyDate) continue;
    // Gerçekleşen kupon dekontu varsa onun günü ve tutarı kullanılır.
    const actual = received.find((c) => Math.abs(daysBetween(c.date, date)) <= 7);
    flows.push({ date: actual?.date || date, amount: actual?.amount ?? coupon, kind: 'kupon' });
  }
  flows.push({ date: bond.maturity, amount: bond.nominal, kind: 'anapara' });
  // Vadeden önce satıldıysa: satış gününden sonraki ödemeler yok, yerine satış tutarı.
  if (bond.sale?.date && bond.sale.amount > 0 && bond.sale.date < bond.maturity) {
    return [...flows.filter((f) => f.date < bond.sale.date), { date: bond.sale.date, amount: bond.sale.amount, kind: 'satis' }]
      .sort((a, b) => a.date.localeCompare(b.date));
  }
  return flows.sort((a, b) => a.date.localeCompare(b.date));
}

/** Tahvilin bittiği gün: satış ya da vade. */
export const bondEndDate = (bond) => (bond?.sale?.date && bond.sale.date < bond.maturity ? bond.sale.date : bond?.maturity);

/** Ödenen tutarı kalan ödemelere eşitleyen yıllık getiri (bileşik, 365 gün). */
export function bondYield(bond) {
  const flows = bondCashflows(bond).filter((f) => f.date > bond.buyDate);
  if (!flows.length || !(bond.paid > 0)) return null;
  const pv = (rate) => flows.reduce((sum, f) => sum + f.amount / (1 + rate) ** (daysBetween(bond.buyDate, f.date) / 365), 0);
  let low = -0.95;
  let high = 20;
  if (pv(low) < bond.paid || pv(high) > bond.paid) return null;
  for (let i = 0; i < 200; i += 1) {
    const mid = (low + high) / 2;
    if (pv(mid) > bond.paid) low = mid; else high = mid;
  }
  return (low + high) / 2;
}

/** Tahvilin o günkü değeri (kendi para biriminde): kalan ödemelerin bugüne indirilmiş toplamı. */
export function bondValueNative(bond, date) {
  if (!ISO.test(date || '') || date < bond.buyDate) return null;
  if (date >= bondEndDate(bond)) return 0;
  const rate = bondYield(bond);
  if (!Number.isFinite(rate)) return null;
  return bondCashflows(bond).filter((f) => f.date > date)
    .reduce((sum, f) => sum + f.amount / (1 + rate) ** (daysBetween(date, f.date) / 365), 0);
}

/** O günün kuru (TL karşılığı); kur o gün yoksa önceki günlere bakılır. */
export function bondFx(currency, date) {
  if (currency === 'TRY') return 1;
  const pick = currency === 'USD' ? usdTryAtIndex : currency === 'EUR' ? eurTryAtIndex : null;
  if (!pick || !DB.calendar?.length) return null;
  let idx = indexForDate(date);
  for (let back = 0; idx >= 0 && back < 10; back += 1, idx -= 1) {
    const rate = pick(idx);
    if (rate > 0) return rate;
  }
  return null;
}

export function bondValueTRY(bond, date) {
  const native = bondValueNative(bond, date);
  if (!Number.isFinite(native)) return null;
  if (native === 0) return 0;
  const fx = bondFx(bond.currency, date);
  return Number.isFinite(fx) ? native * fx : null;
}

/* --------------------------------------------------------- portföye katılım */

const activeBonds = (list) => (list || bonds()).filter((bond) => bond?.buyDate && bond?.maturity);

/** Bütün tahvillerin o günkü TL değeri toplamı. */
export function bondsValueOn(date, list = null) {
  return activeBonds(list).reduce((sum, bond) => sum + (bondValueTRY(bond, date) || 0), 0);
}

/**
 * Tahvillerin para hareketleri (TL): alış günü + (bankadan gelen para), kupon/vade günü −
 * (banka hesabına geçen para). Yalnızca `until` gününe kadarki ödemeler.
 */
export function bondFlows(until, list = null) {
  const out = [];
  for (const bond of activeBonds(list)) {
    const buyFx = bondFx(bond.currency, bond.buyDate);
    if (Number.isFinite(buyFx)) {
      out.push({ id: `tahvil-${bond.id}`, date: bond.buyDate, amount: round(bond.paid * buyFx), source: 'tahvil', note: `${bond.isin} alış` });
    }
    for (const flow of bondCashflows(bond)) {
      if (until && flow.date > until) continue;
      const fx = bondFx(bond.currency, flow.date);
      if (!Number.isFinite(fx)) continue;
      const what = flow.kind === 'kupon' ? 'kuponu' : flow.kind === 'satis' ? 'satış tutarı' : 'anaparası';
      out.push({ id: `tahvil-${bond.id}-${flow.kind}-${flow.date}`, date: flow.date, amount: -round(flow.amount * fx), source: 'tahvil',
        note: `${bond.isin} ${what} bankaya geçti` });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** Kayıtlı günlük değerlere tahvillerin o günkü değeri eklenir (kayıtlar Midas'tan; tahvil ayrı). */
export function withBondValues(history, list = null) {
  const items = activeBonds(list);
  if (!items.length) return history;
  const out = {};
  for (const [date, value] of Object.entries(history || {})) {
    out[date] = Number(value) > 0 ? round(Number(value) + bondsValueOn(date, items)) : value;
  }
  return out;
}

export function withBondFlows(flows, until, list = null) {
  const extra = bondFlows(until, list);
  return extra.length ? [...(flows || []), ...extra].sort((a, b) => a.date.localeCompare(b.date)) : flows;
}

const istanbulToday = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);

/** Grafik ve getiri hesapları için: Midas kayıtları + tahvillerin değeri. */
export const portfolioHistory = () => withBondValues(valueHistory());

/** Grafik ve getiri hesapları için: para hareketleri + tahvil alış/kupon/vade hareketleri. */
export const portfolioFlows = () => withBondFlows(cashflows(), istanbulToday());

/** Bugün eldeki tahvillerin TL değeri. */
export const bondsValueToday = () => bondsValueOn(istanbulToday());

/** Dekonttan yeni tahvil kaydı (alış). Kupon oranı dekontta yoksa fiyatlardan çıkarılır. */
export function bondFromReceipt(receipt, kind) {
  if (!receipt || receipt.type !== 'alis') return null;
  const base = {
    kind, isin: receipt.isin, name: receipt.name, currency: receipt.currency || 'TRY',
    nominal: receipt.nominal, paid: receipt.amount, buyDate: receipt.date, maturity: receipt.maturity,
    issueDate: receipt.issueDate, cleanPrice: receipt.cleanPrice, dirtyPrice: receipt.dirtyPrice,
    yieldPct: receipt.yieldPct, couponCount: receipt.couponCount,
  };
  const couponRate = receipt.couponRate
    ?? (receipt.annualCouponRate > 0 && base.currency !== 'TRY' ? receipt.annualCouponRate / 2 : null)
    ?? inferCouponRate(base);
  return { ...base, couponRate: couponRate ?? 0 };
}
