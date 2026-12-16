/* Tahvil / eurobond: bankadan alınan, dekont yapıştırılarak eklenen varlıklar.

   Değer internetten fiyat çekmeden, dekonttaki bilgilerle hesaplanır ve iki ödeme arasında sabittir:
   kâr her güne bölünmez, kupon bankaya geçtiği gün ve vadede yazılır (bondValueNative). Kalan
   ödemelerin indirilmiş değeri (piyasa tahmini) yalnızca bilgi ve banka tablosunu okumak içindir.

   Portföy hesabında: alış günü ödenen para "yatırılan para" sayılır (bankadan geldi); kupon ve
   vade ödemeleri banka hesabına geçtiği için o gün portföyden çıkan para sayılır. Böylece kupon
   günü değerin düşmesi zarar görünmez, getiri doğru kalır. */

import { DB, indexForDate, usdTryAtIndex, eurTryAtIndex } from './data.js';
import { bonds, valueHistory, cashflows, settings } from './store.js';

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

/**
 * Dekont metnindeki "ALAN : değer" çiftleri (aynı satırda iki sütun olabilir). Bu düzende hiçbir alan
 * yoksa metin bankanın işlem ekranından kopyalanmış sayılır (screenFields).
 */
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
  return Object.keys(fields).length ? fields : screenFields(text);
}

// Bankanın internet/mobil şubesindeki işlem ekranının adları → dekonttaki adlar. Hesap no yalnızca
// değerle karışmasın diye tanınır; hiçbir yerde kullanılmaz ve saklanmaz.
const SCREEN_LABELS = [
  ['VADE / İTFA TARİHİ', 'İTFA TARİHİ'], ['VADE TARİHİ', 'İTFA TARİHİ'], ['VALÖR TARİHİ', 'VALÖR'],
  ['BASİT FAİZ', 'FAİZ ORANI'], ['KIYMET TÜRÜ', 'TİPİ'], ['HESAP NO', 'HESAP NUMARASI'],
  ['İŞLEM DURUMU', 'İŞLEM DURUMU'], ['ISIN', 'ISIN KODU'], ...LABELS.map((label) => [label, label]),
].sort((a, b) => b[0].length - a[0].length)
  .map(([label, key]) => [new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/ /g, '\\s*')}`, 'u'), key]);

/** Satır bir alan adıyla başlıyorsa { key, rest } (rest: adın ardından kalan değer). */
function screenLabel(line) {
  const upper = line.toLocaleUpperCase('tr');
  if (upper.length !== line.length) return null;
  for (const [re, key] of SCREEN_LABELS) {
    const match = upper.match(re);
    if (match) return { key, rest: line.slice(match[0].length).replace(/^[\s:|]+/, '').trim() };
  }
  return null;
}

/**
 * İşlem ekranından kopyalanan metin: iki nokta yoktur; ad ile değer bitişik ("İşlem TipiAlış",
 * "ISINTRT170929T12"), boşluk/sekmeyle ayrılmış ya da değer alt satırda olabilir.
 */
function screenFields(text) {
  const fields = {};
  const lines = cleanText(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  lines.forEach((line, i) => {
    const hit = screenLabel(line);
    if (!hit) return;
    const value = hit.rest || (i + 1 < lines.length && !screenLabel(lines[i + 1]) ? lines[i + 1] : '');
    if (value && !(hit.key in fields)) fields[hit.key] = value;
  });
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

/* ------------------------------------------------------------ kupon stopajı */

// Bireysel yatırımcıda TL devlet tahvili kuponunda stopaj, Cumhurbaşkanı kararıyla bu güne kadar %0.
// Karar uzatılırsa bu tarih ilerletilir; uzatılmazsa sonraki kuponlara Ayarlar'daki oran uygulanır.
export const BOND_TAX_DECISION_UNTIL = '2026-12-31';

/** TL tahvil kuponundan o gün kesilecek stopaj (%). Eurobond kuponunda stopaj kesilmez (beyan edilir). */
export function couponTaxPct(bond, date) {
  if (!bond || (bond.currency || 'TRY') !== 'TRY' || !(String(date || '') > BOND_TAX_DECISION_UNTIL)) return 0;
  const pct = Number(settings()?.bondCouponTaxPct);
  return Number.isFinite(pct) && pct > 0 ? Math.min(pct, 100) : 0;
}

/** Ocak hatırlatması: karar süresi dolduysa ve elde TL tahvil varsa, kullanıcı "kontrol ettim" diyene kadar. */
export function bondTaxReminderDue(today, list = null) {
  if (!(String(today || '') > BOND_TAX_DECISION_UNTIL)) return false;
  if (settings()?.bondTaxReminderDone === BOND_TAX_DECISION_UNTIL) return false;
  return (list || bonds()).some((bond) => (bond?.currency || 'TRY') === 'TRY' && bond?.maturity && bondEndDate(bond) > today);
}

/** Tahvilin alıştan sonraki ödemeleri: [{ date, amount, kind: 'kupon'|'anapara' }] (tahvilin para biriminde). */
export function bondCashflows(bond) {
  if (!bond || !(bond.nominal > 0) || !ISO.test(bond.maturity || '')) return [];
  const coupon = bond.nominal * (bond.couponRate || 0) / 100;
  const received = Array.isArray(bond.coupons) ? bond.coupons : [];
  const flows = [];
  for (const date of couponDates(bond)) {
    if (date <= bond.buyDate) continue;
    // Gerçekleşen kupon dekontu varsa onun günü ve hesaba geçen (net) tutarı kullanılır;
    // yoksa kupon, o günkü stopaj düşülerek tahmin edilir.
    const actual = received.find((c) => Math.abs(daysBetween(c.date, date)) <= 7);
    flows.push({ date: actual?.date || date, amount: actual?.amount ?? coupon * (1 - couponTaxPct(bond, date) / 100), kind: 'kupon' });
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

/** `from` günündeki fiyatı o günden sonraki ödemelere eşitleyen yıllık getiri (bileşik, 365 gün). */
function solveYield(flows, from, price) {
  const ahead = flows.filter((f) => f.date > from);
  if (!ahead.length || !(price > 0)) return null;
  const pv = (rate) => ahead.reduce((sum, f) => sum + f.amount / (1 + rate) ** (daysBetween(from, f.date) / 365), 0);
  let low = -0.95;
  let high = 20;
  if (pv(low) < price || pv(high) > price) return null;
  for (let i = 0; i < 200; i += 1) {
    const mid = (low + high) / 2;
    if (pv(mid) > price) low = mid; else high = mid;
  }
  return (low + high) / 2;
}

/** Ödenen tutarı kalan ödemelere eşitleyen yıllık getiri (bileşik, 365 gün). */
export function bondYield(bond) {
  return solveYield(bondCashflows(bond), bond.buyDate, bond.paid);
}

/** Bankanın portföy tablosundan kaydedilen, o güne kadarki son piyasa değeri: { date, value } (tahvilin para biriminde). */
export function lastBondMark(bond, date) {
  let found = null;
  for (const mark of Array.isArray(bond?.marks) ? bond.marks : []) {
    if (!ISO.test(mark?.date || '') || !(mark.value > 0) || mark.date > date || mark.date < bond.buyDate) continue;
    if (!found || mark.date >= found.date) found = mark;
  }
  return found;
}

/**
 * Piyasa değeri tahmini (kendi para biriminde): kalan ödemelerin bugüne indirilmiş toplamı.
 * Bankanın tablosundan piyasa değeri kaydedildiyse o günden sonra o değerin getirisiyle indirilir
 * (kayıt günü değer bankadakiyle aynıdır); öncesinde alış dekontunun getirisi kullanılır.
 * Yalnızca bilgi ve banka tablosunu okurken karşılaştırma için; portföy değeri bondValueNative.
 */
export function bondMarketValueNative(bond, date) {
  if (!ISO.test(date || '') || date < bond.buyDate) return null;
  if (date >= bondEndDate(bond)) return 0;
  const flows = bondCashflows(bond);
  const mark = lastBondMark(bond, date);
  const rate = (mark && solveYield(flows, mark.date, mark.value)) ?? bondYield(bond);
  if (!Number.isFinite(rate)) return null;
  return flows.filter((f) => f.date > date)
    .reduce((sum, f) => sum + f.amount / (1 + rate) ** (daysBetween(date, f.date) / 365), 0);
}

/** Alışta ödenen işlemiş faiz (kendi para biriminde): dekontta kirli − temiz fiyat, yoksa kupon planından. */
export function purchaseAccrued(bond) {
  if (!(bond?.nominal > 0)) return 0;
  if (bond.dirtyPrice > 0 && bond.cleanPrice > 0) return Math.max(0, (bond.dirtyPrice - bond.cleanPrice) * bond.nominal / 100);
  return accruedInterest(bond, bond.buyDate);
}

/**
 * Tahvilin portföydeki değeri (kendi para biriminde). İki ödeme arasında sabittir; kâr her güne
 * bölünmez, kupon bankaya geçtiği gün ve vadede (ya da satışta) yazılır:
 * - alıştan ilk kupon gününe kadar: ödenen tutar (alışta ödenen işlemiş faiz dahil);
 * - ilk kupon gününden sonra: alış maliyeti = ödenen − alıştaki işlemiş faiz. Böylece ilk kupon
 *   günü yalnızca elde tutulan günlerin faizi kâr yazılır;
 * - satış ya da vade günü: 0 (gelen para o gün portföyden çıkan para sayılır, fark kâr/zarardır).
 * Eurobondun TL karşılığı her gün o günün kuruyla hesaplanır (bondValueTRY).
 * Bankanın tablosundan okunan piyasa değeri bu değeri değiştirmez (bilgi olarak gösterilir).
 */
export function bondValueNative(bond, date) {
  if (!ISO.test(date || '') || !ISO.test(bond?.buyDate || '') || date < bond.buyDate) return null;
  if (date >= bondEndDate(bond)) return 0;
  if (!(bond.paid > 0)) return null;
  const firstCoupon = bondCashflows(bond).find((flow) => flow.kind === 'kupon' && flow.date > bond.buyDate);
  if (!firstCoupon || date < firstCoupon.date) return bond.paid;
  return Math.max(0, bond.paid - purchaseAccrued(bond));
}

/**
 * bondValueNative'in sunucuda (günlük bildirim, scripts/daily_push.py) aynen hesaplanabilmesi için
 * her tahvilin değer planı: alıştan ilk kupona kadar `paid`, ilk kupon gününden sonra `afterFirst`,
 * `end` gününden itibaren 0 (kendi para biriminde).
 */
export function bondBookSchedule(list = null) {
  return (list || bonds()).filter((bond) => ISO.test(bond?.buyDate || '') && ISO.test(bond?.maturity || '') && bond.paid > 0)
    .map((bond) => {
      const firstCoupon = bondCashflows(bond).find((flow) => flow.kind === 'kupon' && flow.date > bond.buyDate)?.date || null;
      return {
        currency: bond.currency || 'TRY', buy: bond.buyDate, end: bondEndDate(bond), firstCoupon,
        paid: round(bond.paid, 4), afterFirst: round(Math.max(0, bond.paid - purchaseAccrued(bond)), 4),
      };
    });
}

/** Değer planından o günkü değer (kendi para biriminde); bondValueNative ile aynı sonuç. */
export function bookValueFromSchedule(item, date) {
  if (!item || date < item.buy) return null;
  if (date >= item.end) return 0;
  return item.firstCoupon && date >= item.firstCoupon ? item.afterFirst : item.paid;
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
 * Eldeki tahviller, Dağılım ve aylık kayıtlarda pozisyon gibi: aynı ISIN'in alışları birleşir.
 * Kâr/zarar alıştan beri (TL): bugünkü değer + bankaya geçen kupon/satış − ödenen tutar.
 * Günlük değişim yok: değer piyasa fiyatı değil dekonttaki getiriden hesaplanan düzgün bir eğri,
 * kupon da belli günlerde bankaya geçer. İşleyen faiz kazanç ve getiriye zamanla girer.
 * Döner: [{ code (ISIN), name, label: 'TL tahvil'|'Eurobond', kind: 'BOND', currency, units (nominal),
 *          marketValueTRY, dailyPLTRY: null, dailyPct: null, totalPLTRY, totalPct }]
 */
export function bondPositionRows(date, list = null) {
  if (!ISO.test(date || '')) return [];
  const byIsin = new Map();
  for (const bond of activeBonds(list)) {
    const value = bondValueTRY(bond, date);
    if (!(value > 0)) continue;
    const buyFx = bondFx(bond.currency, bond.buyDate);
    const paid = Number.isFinite(buyFx) ? bond.paid * buyFx : null;
    const flows = bondCashflows(bond).filter((f) => f.date <= date);
    const received = flows.reduce((sum, f) => sum + f.amount * (bondFx(bond.currency, f.date) || 0), 0);
    const row = byIsin.get(bond.isin) || {
      code: bond.isin, name: bond.name || bond.isin, label: bond.kind === 'eurobond' ? 'Eurobond' : 'TL tahvil',
      kind: 'BOND', category: '', currency: bond.currency || 'TRY', units: 0, marketValueTRY: 0,
      totalPLTRY: 0, cost: 0, costKnown: true,
    };
    row.units += Number(bond.nominal) || 0;
    row.marketValueTRY += value;
    if (Number.isFinite(paid)) { row.totalPLTRY += value + received - paid; row.cost += paid - received; } else row.costKnown = false;
    byIsin.set(bond.isin, row);
  }
  return [...byIsin.values()].map(({ cost, costKnown, ...row }) => ({
    ...row,
    marketValueTRY: round(row.marketValueTRY),
    dailyPLTRY: null,
    dailyPct: null,
    totalPLTRY: costKnown ? round(row.totalPLTRY) : null,
    totalPct: costKnown && cost > 0 ? row.totalPLTRY / cost * 100 : null,
  })).sort((a, b) => b.marketValueTRY - a.marketValueTRY);
}

/** Aylık kayıttaki satır biçimi (store → monthlySnapshots.rows). */
export const bondSnapshotRow = (row) => ({
  code: row.code, group: 'Tahvil', label: row.label, currency: row.currency, units: row.units, price: null,
  value: row.marketValueTRY, unitTRY: row.units > 0 ? row.marketValueTRY / row.units : null,
  totalPLTRY: row.totalPLTRY, purchasePLTRY: null, totalPct: row.totalPct, frozen: false,
});

/**
 * Tahvil eklenmeden önce yazılmış ay sonu kayıtları: o günün tahvil değeri satır olarak eklenir,
 * toplam da artar. Kayıtta tahvil satırı varsa (ya da o gün elde tahvil yoksa) kayıt aynen döner.
 */
export function snapshotsWithBonds(snapshots, list = null) {
  const out = {};
  for (const [month, snap] of Object.entries(snapshots || {})) {
    const rows = !snap?.date || !Array.isArray(snap.rows) || snap.rows.some((row) => row.group === 'Tahvil')
      ? [] : bondPositionRows(snap.date, list);
    out[month] = rows.length ? {
      ...snap,
      total: round((Number(snap.total) || 0) + rows.reduce((sum, row) => sum + row.marketValueTRY, 0)),
      rows: [...snap.rows, ...rows.map(bondSnapshotRow)],
    } : snap;
  }
  return out;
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

/* ------------------------------------------------------ bankanın portföy tablosu */

/** O gün işlemiş (birikmiş) brüt kupon faizi, tahvilin para biriminde. */
export function accruedInterest(bond, date) {
  if (!(bond?.couponRate > 0) || !(bond.nominal > 0) || !ISO.test(date || '')) return 0;
  const dates = couponDates(bond);
  const next = dates.find((d) => d > date);
  if (!next) return 0;
  const previous = [...dates].reverse().find((d) => d <= date)
    || (bond.currency === 'TRY' ? bond.issueDate : addMonths(next, -6));
  if (!ISO.test(previous || '')) return 0;
  const period = daysBetween(previous, next);
  const elapsed = daysBetween(previous, date);
  return period > 0 && elapsed >= 0 ? bond.nominal * bond.couponRate / 100 * elapsed / period : 0;
}

const ISIN_RE = /\b([A-Z]{2}[A-Z0-9]{9}\d)\b/g;
const lowerTr = (text) => String(text || '').toLocaleLowerCase('tr').trim();
// Sütun adları: piyasa değeri (tutar) ve piyasa fiyatı. Maliyet/alış sütunları kullanılmaz.
const VALUE_HEAD = /(piyasa|güncel|değerleme|toplam|portföy|cari)\s*(değer|tutar)|^değer(i)?\b|^tutar\b/;
const PRICE_HEAD = /(piyasa|güncel|değerleme|son|kapanış|cari)\s*fiyat|^fiyat\b/;
const COST_HEAD = /maliyet|alış|alım|nominal|kupon|faiz|getiri|oran|vade|adet|kâr|kar\/zarar|zarar/;
const isHead = (cell, re) => re.test(lowerTr(cell)) && !COST_HEAD.test(lowerTr(cell).replace(re, ''));

/** Tablo satırı → hücreler: sekme, | ya da iki ve daha çok boşluk ayırır. */
const cellsOf = (line) => String(line || '').split(/\t|\s*\|\s*|\s{2,}/).map((c) => c.trim()).filter(Boolean);

/** Hücredeki sayı (Türkçe biçim). Tarih, yüzde ve ISIN sayı sayılmaz. */
function cellNumber(cell) {
  const text = String(cell || '').replace(/(?:TL|TRY|USD|EUR|[$€₺])/gi, '').trim();
  if (!text || !/^[-+]?\d[\d.,\s]*$/.test(text) || /\d{1,2}[./-]\d{1,2}[./-]\d{4}/.test(text)) return null;
  return parseTrNumber(text.replace(/\s/g, ''));
}

/**
 * Bankanın portföy ekranından kopyalanan tablo: eldeki tahvillerin piyasa değeri okunur.
 * Önce sütun adlarına (Piyasa Değeri / Piyasa Fiyatı) bakılır; bulunamazsa satırdaki sayılardan
 * hesaplanan değere en yakın olan alınır. Değer temiz (işlemiş faizsiz) yazılmışsa faiz eklenir.
 * Döner: [{ isin, currency, date, value, model, how, parts: [{ id, value }] }]
 */
export function parsePortfolioTable(text, list = null, date = istanbulToday()) {
  const lines = cleanText(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const codesOn = lines.map((line) => [...line.matchAll(ISIN_RE)].map((m) => m[1]));
  const groups = new Map();
  for (const bond of activeBonds(list)) {
    if (!bond.isin || date < bond.buyDate || date >= bondEndDate(bond)) continue;
    groups.set(bond.isin, [...(groups.get(bond.isin) || []), bond]);
  }
  const out = [];
  for (const [isin, group] of groups) {
    const at = codesOn.findIndex((codes) => codes.includes(isin));
    if (at < 0) continue;
    const nominal = group.reduce((sum, bond) => sum + bond.nominal, 0);
    const model = group.reduce((sum, bond) => sum + (bondMarketValueNative(bond, date) || 0), 0);
    const accrued = group.reduce((sum, bond) => sum + accruedInterest(bond, date), 0);
    if (!(model > 0) || !(nominal > 0)) continue;
    let value = null;
    let how = null;
    // Değer temiz mi kirli mi bilinmez: hesaplanana hangisi yakınsa o (fark %40'tan büyükse alınmaz).
    const tryValue = (raw, label) => {
      if (value !== null || !(raw > 0)) return;
      const best = [raw, raw + accrued].reduce((a, b) => (Math.abs(b - model) < Math.abs(a - model) ? b : a));
      if (best >= model * 0.6 && best <= model * 1.4) { value = best; how = label; }
    };
    const tryPrice = (raw, label) => { if (raw > 0) tryValue(raw * nominal / 100, label); };

    let cells = cellsOf(lines[at]);
    if (cells.length >= 3) {
      // Tek satırlık tablo: üstteki aynı sütun sayılı başlık satırı.
      for (let i = at - 1; i >= Math.max(0, at - 40); i -= 1) {
        const head = cellsOf(lines[i]);
        if (head.length !== cells.length || !head.some((c) => isHead(c, VALUE_HEAD) || isHead(c, PRICE_HEAD))) continue;
        head.forEach((c, k) => { if (isHead(c, VALUE_HEAD)) tryValue(cellNumber(cells[k]), 'Piyasa değeri sütunu'); });
        head.forEach((c, k) => { if (isHead(c, PRICE_HEAD)) tryPrice(cellNumber(cells[k]), 'Piyasa fiyatı sütunu'); });
        break;
      }
    } else {
      // Web sayfasından kopyada her hücre ayrı satırda olabilir: bir sonraki ISIN'e kadarki satırlar.
      let end = at + 1;
      while (end < lines.length && end - at < 30 && !codesOn[end].length) end += 1;
      cells = lines.slice(at, end);
    }
    // "Piyasa Değeri" yazısının yanındaki ya da altındaki sayı.
    cells.forEach((cell, k) => {
      const [label, rest] = cell.split(/:(.*)/s);
      const number = cellNumber(rest) ?? cellNumber(cells[k + 1]);
      if (isHead(label, VALUE_HEAD)) tryValue(number, 'Piyasa değeri');
    });
    cells.forEach((cell, k) => {
      const [label, rest] = cell.split(/:(.*)/s);
      const number = cellNumber(rest) ?? cellNumber(cells[k + 1]);
      if (isHead(label, PRICE_HEAD)) tryPrice(number, 'Piyasa fiyatı');
    });
    if (value === null) {
      // Sütun adı yok: satırdaki sayılardan hesaplanana en yakın değer ya da fiyat (nominal ve ödenen tutar hariç).
      const paid = group.reduce((sum, bond) => sum + (bond.paid || 0), 0);
      const numbers = cells.flatMap((cell) => cell.split(/\s+(?=[-+]?\d)/)).map(cellNumber)
        .filter((n) => n > 0 && Math.abs(n - nominal) > 1e-6 && Math.abs(n - paid) > 0.005 * paid);
      const options = numbers.flatMap((n) => [n, n + accrued, n * nominal / 100, n * nominal / 100 + accrued])
        .filter((v) => v >= model * 0.6 && v <= model * 1.4);
      if (options.length) {
        value = options.reduce((a, b) => (Math.abs(b - model) < Math.abs(a - model) ? b : a));
        how = 'hesaplanana en yakın sayı';
      }
    }
    if (value === null) continue;
    value = round(value, 2);
    out.push({
      isin, currency: group[0].currency || 'TRY', date, value, model: round(model, 2), how,
      parts: group.map((bond) => ({ id: bond.id, value: round(value * bond.nominal / nominal, 2) })),
    });
  }
  return out;
}

/** Piyasa değeri kaydı eklenmiş tahvil listesi (aynı gün kaydı yenilenir; en çok 60 kayıt). */
export function withMark(bond, mark) {
  const marks = (Array.isArray(bond?.marks) ? bond.marks : []).filter((m) => m?.date !== mark.date);
  return [...marks, { date: mark.date, value: mark.value }].sort((a, b) => a.date.localeCompare(b.date)).slice(-60);
}
