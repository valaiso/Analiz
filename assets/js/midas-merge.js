/* Midas'tan okunan emirleri kayıtlı işlemlerle birleştirme.

   Eskiden her aktarım, okunan kodların kayıtlarını silip yeniden yazıyordu; tamamen satılan ve fiyat geçmişi
   bulunamayan hisselerin işlemleri geri yazılmıyordu. Satışın kârı/zararı da onlarla kayboluyordu
   (Aralık 2026). Artık hiçbir kayıt kendiliğinden silinmez: okunan her emir en fazla bir
   kayıtla eşleşir, eşleşmeyen emir eklenir, okumada görünmeyen kayıt yerinde kalır.

   Bu dosya tarayıcıya ve duruma bağlı değildir; testler doğrudan çağırır. */

const upper = (value) => String(value || '').trim().toLocaleUpperCase('tr');
const typeOf = (row) => (row?.type === 'SAT' ? 'SAT' : 'AL');
const close = (a, b) => Math.abs(Number(a) - Number(b)) <= Math.max(1e-9, Math.abs(Number(b)) * 1e-9);

/**
 * Birim fiyat aynı mı: Midas fiyatı kuruşa yuvarlar, okuyucu (0.32 ve sonrası) tam fiyatı "Toplam"dan bulur;
 * aynı emrin iki okunuşu yarım kuruşa kadar ayrılabilir.
 */
export const samePrice = (a, b) => close(a, b) || Math.abs(Number(a) - Number(b)) <= 0.0051;

/** "9:58" ile "09:58:00" aynı saattir; okunamayan saat boş sayılır. */
export function tradeSeconds(time) {
  const m = String(time || '').match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0) : null;
}

/** Saat uyuyor mu: ikisi aynı, ya da birinde saat (veya saniye) yok. */
function sameTime(a, b) {
  const x = tradeSeconds(a.time);
  const y = tradeSeconds(b.time);
  if (x === null || y === null) return true;
  if (x === y) return true;
  const minuteOnly = (row) => !/^\d{1,2}:\d{2}:\d{2}/.test(String(row.time));
  return (minuteOnly(a) || minuteOnly(b)) && Math.floor(x / 60) === Math.floor(y / 60);
}
const bothTimed = (a, b) => tradeSeconds(a.time) !== null && tradeSeconds(b.time) !== null;

const sameOrder = (a, b) => a.date === b.date && upper(a.code) === upper(b.code) && typeOf(a) === typeOf(b);

/* En kesin eşleşmeden en gevşeğine. Her kayıt ve her emir yalnızca bir kez eşleşir; bu yüzden aynı gün
   verilmiş birbirinin aynı iki emir iki ayrı işlem olarak kalır. */
const RULES = [
  // Midas'ın emir kimliği (varsa). Kimlik satır sırası gibi bir şeyse yanlış kaydın üstüne yazılmasın.
  (s, r) => Boolean(s.sourceId) && s.sourceId === r.sourceId && typeOf(s) === typeOf(r)
    && (upper(s.code) === upper(r.code) || (s.date === r.date && close(s.units, r.units))),
  (s, r) => sameOrder(s, r) && close(s.units, r.units) && close(s.price, r.price) && sameTime(s, r),
  // Fiyatı sonradan düzelen emir.
  (s, r) => sameOrder(s, r) && close(s.units, r.units) && sameTime(s, r),
  // Saati farklı okunmuş aynı emir (okuyucunun sürümü değişince saat biçimi değişebilir).
  (s, r) => sameOrder(s, r) && close(s.units, r.units) && close(s.price, r.price),
  // Parça parça gerçekleşen emrin adedi sonradan büyür; ortalama fiyatı da biraz değişebilir.
  (s, r) => sameOrder(s, r) && bothTimed(s, r) && sameTime(s, r) && Number(r.units) > Number(s.units)
    && Math.abs(Number(r.price) - Number(s.price)) <= Number(s.price) * 0.1,
];
/** Kodu dışında her şeyi aynı olan emir: iki okumadan birinde kod yanlış okunmuş. */
const codeMisread = (s, r) => s.date === r.date && upper(s.code) !== upper(r.code) && typeOf(s) === typeOf(r)
  && close(s.units, r.units) && samePrice(s.price, r.price) && bothTimed(s, r) && sameTime(s, r);

/**
 * Fiyat geçmişi olmayan varlıkta fiyat, aynı kodun yakın günlerdeki öbür işlemlerine uyuyor mu? Kodu yanlış okunan
 * işlemin fiyatı onların katlarca üstünde ya da altındadır. Karşılaştıracak en az iki işlem yoksa null.
 */
export function fitsOtherTrades(row, trades) {
  const at = Date.parse(row.date);
  const prices = (trades || []).filter((t) => t !== row && upper(t.code) === upper(row.code) && Number(t.price) > 0
    && Math.abs(Date.parse(t.date) - at) <= 15 * 86400000).map((t) => Number(t.price)).sort((a, b) => a - b);
  if (prices.length < 2) return null;
  const middle = prices[Math.floor(prices.length / 2)];
  return Number(row.price) < middle * 2 && Number(row.price) > middle / 2;
}

/**
 * @param stored    kayıtlı Midas işlemleri
 * @param incoming  Midas'tan okunan, eksiksiz satırlar
 * @param priceFits (code, date, price, currency) → fiyat o varlığın o günkü fiyatına uyuyor mu (true/false; bilinmiyorsa null)
 * @returns added:     kayıtlarda olmayan emirler
 *          matched:   [{ existing, record }] aynı işlemin kaydı ve yeni okunuşu
 *          recoded:   [{ existing, record }] kaydın kodu yanlışmış, emirdeki kod doğru
 *          misread:   [{ existing, record }] emrin kodu yanlış okunmuş, kayıttaki kod doğru (emir eklenmez)
 *          unseen:    okumada karşılığı bulunmayan kayıtlar (silinmez)
 */
export function planMidasMerge(stored, incoming, priceFits = () => null) {
  let left = [...(stored || [])];
  let rows = [...(incoming || [])];
  const matched = [];
  const pairUp = (rule, onPair) => {
    rows = rows.filter((record) => {
      const index = left.findIndex((existing) => rule(existing, record));
      if (index < 0) return true;
      const [existing] = left.splice(index, 1);
      onPair({ existing, record });
      return false;
    });
  };
  const fits = (row) => priceFits(upper(row.code), row.date, Number(row.price), row.currency || '') ?? fitsOtherTrades(row, stored);
  const recoded = [];
  const misread = [];
  const settleCode = (pair) => {
    if (upper(pair.existing.code) === upper(pair.record.code)) matched.push(pair);
    // Kayıt yalnızca fiyatı kendi koduna uymuyorsa ve yeni kodla çelişmiyorsa düzeltilir.
    else if (fits(pair.existing) === false && fits(pair.record) !== false) recoded.push(pair);
    else misread.push(pair);
  };
  for (const rule of RULES) pairUp(rule, settleCode);
  pairUp(codeMisread, settleCode);
  return { added: rows, matched, recoded, misread, unseen: left };
}

/** Saatten bağımsız işlem anahtarı: aynı gün, kod, yön ve adet. */
export const tradeKey = (t) => [String(t.date || '').slice(0, 10), upper(t.code), typeOf(t),
  Math.round(Number(t.units) * 1e8) / 1e8].join('|');

/** Tarama kaydında aynı emir iki kez durabilir (fiyatı ya da saati sonradan düzelmiş); son okunuşu kalır. */
export function withoutRepeats(scanTrades) {
  const times = new Map();
  for (const t of scanTrades || []) {
    const key = `${t.account || ''}|${tradeKey(t)}`;
    if (!times.has(key)) times.set(key, new Map());
    times.get(key).set(tradeSeconds(t.time), t);
  }
  return [...times.values()].flatMap((byTime) => {
    if (byTime.size > 1) byTime.delete(null);
    return [...byTime.values()];
  });
}

/** list'te olup others'ta karşılığı olmayan işlemler (aynı anahtardan kaç tane varsa o kadarı aranır). */
export function missingTrades(list, others) {
  const counts = new Map();
  for (const t of others || []) counts.set(tradeKey(t), (counts.get(tradeKey(t)) || 0) + 1);
  return (list || []).filter((t) => {
    const key = tradeKey(t);
    const count = counts.get(key) || 0;
    if (!count) return true;
    counts.set(key, count - 1);
    return false;
  });
}
