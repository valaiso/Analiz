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

/** Fiyatlar %10'dan çok mu ayrı? Aynı emrin iki okunuşunda bu, düzeltme değil okuma hatasıdır. */
const farPrice = (a, b) => (!a.currency || !b.currency || a.currency === b.currency)
  && Math.abs(Number(a.price) - Number(b.price)) > Math.max(0.0051, Math.max(Number(a.price), Number(b.price)) * 0.1);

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
  // Fiyatı sonradan düzelen emir; önce kuruşu kuruşuna uyan okunuş aranır.
  (s, r) => sameOrder(s, r) && close(s.units, r.units) && samePrice(s.price, r.price) && sameTime(s, r),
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
 *          doubtful:  [{ existing, record }] fiyatı kayıttakinden ya da aynı emrin öbür okunuşundan çok farklı satır;
 *                     ne eklenir ne de kaydın fiyatını değiştirir (existing yoksa null)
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
  const doubtful = [];
  // Kaydın fiyatı ancak kendisi o güne uymuyorsa bu kadar değişebilir.
  const trusted = matched.filter((pair) => {
    if (!farPrice(pair.existing, pair.record)
      || (fits(pair.existing) === false && fits(pair.record) !== false)) return true;
    doubtful.push(pair);
    return false;
  });
  // Aynı saniye, kod, yön ve adet tek emirdir: başka fiyatla ikinci kez okunmuşsa o satır eklenmez.
  const twin = (a, b) => a !== b && sameOrder(a, b) && close(a.units, b.units) && bothTimed(a, b)
    && tradeSeconds(a.time) === tradeSeconds(b.time) && farPrice(a, b);
  const known = [...matched, ...recoded, ...misread].map((pair) => pair.existing);
  const added = rows.filter((record) => {
    const existing = known.find((other) => twin(other, record)) || null;
    const repeated = existing || (rows.some((other) => twin(other, record)) && fits(record) !== true);
    if (repeated) doubtful.push({ existing, record });
    return !repeated;
  });
  return { added, matched: trusted, recoded, misread, doubtful, unseen: left };
}

/**
 * Okumanın kendisi bozuk mu (Midas sayfası değişmiş, sütunlar karışmış)? Tek tük şüpheli satır atlanır; birkaç
 * taneyse geri kalanına da güvenilmez ve okumanın tamamı reddedilir. rows: okunan satırlar; totalMatched: okuyucu
 * adet × fiyatı Midas'ın toplam tutarıyla doğrulayabildi mi (kriptoda ve eski okuyucuda bilgi yoktur).
 * @returns {{ broken: boolean, doubtful: object[], unverified: object[] }}
 */
export function judgeRead(plan, rows = [], { crypto = false } = {}) {
  const doubtful = (plan.doubtful || []).map((pair) => pair.record);
  const unverified = crypto ? [] : rows.filter((row) => row.totalMatched === false && !row.partial);
  return {
    broken: doubtful.length >= 3 || (unverified.length >= 3 && unverified.length * 10 >= rows.length),
    doubtful, unverified,
  };
}

/** Yalnızca emir geçmişi tablosunda bulunan sütunlar; Pozisyonlar tablosunda yoktur. */
const ORDER_COLUMNS = new Set(['Durum', 'Emir tipi', 'Alış/satış', 'Emir tarihi']);

/** Varlık listesi yanlışlıkla emir geçmişi tablosundan mı okunmuş (25 Aralık 2026: temerrütteki fon nakit sayıldı)? */
export const readFromOrders = (positions) => (Array.isArray(positions) ? positions : [])
  .some((row) => (row?.domCells || []).some((cell) => ORDER_COLUMNS.has(cell?.header)));

/**
 * Okunan varlık listesi güvenilir mi? Emir geçmişinden okunan liste reddedilir. Önceki okumadaki bir varlık satışı
 * görünmeden kaybolmuş ya da azalmışsa ve değeri Midas toplamında açıklanamayan nakit olarak duruyorsa liste eksiktir.
 * Fonun parası gerçekten ödendiyse nakit bakiyesi artar ya da toplam düşer; o liste kabul edilir.
 * prior: önceki okuma (positions, summary); since: onun günü; trades: işlem listeleri (kayıtlı olan, şimdi okunan);
 * usdRate: dolar kuru.
 * @returns {{ reason: 'emir'|'eksik', codes: string[] } | null}
 */
export function judgePositions({ positions = [], summary = null, prior = null, since = '', trades = [], usdRate = null }) {
  if (readFromOrders(positions)) return { reason: 'emir', codes: [] };
  const before = prior?.positionsCaptured === true && !readFromOrders(prior.positions) ? prior.positions || [] : [];
  const isUsd = (row) => row.currency === 'USD';
  const rate = Number(usdRate) > 0 ? Number(usdRate) : null;
  if (!before.length || (!rate && [...before, ...positions].some(isUsd))) return null;
  const valueOf = (row, units = row.units) => (units > 0 && row.price > 0 ? units * row.price * (isUsd(row) ? rate : 1) : 0);
  const sold = (code) => Math.max(0, ...trades.map((list) => (list || [])
    .filter((t) => upper(t.code) === upper(code) && typeOf(t) === 'SAT' && String(t.date || '').slice(0, 10) >= since)
    .reduce((sum, t) => sum + (Number(t.units) || 0), 0)));
  const now = new Map(positions.map((row) => [upper(row.code), Number(row.units) || 0]));
  const lost = before.map((row) => ({ code: row.code, value: valueOf(row, row.units - sold(row.code) - (now.get(upper(row.code)) || 0)) }))
    .filter((item) => item.value > 0).sort((a, b) => b.value - a.value);
  const lostValue = lost.reduce((sum, item) => sum + item.value, 0);
  const total = Number.isFinite(summary?.totalValue) ? summary.totalValue : null;
  if (lostValue <= Math.max(100, 0.02 * (total ?? before.reduce((sum, row) => sum + valueOf(row), 0)))) return null;
  if (total !== null) {
    const amount = (key) => Number(summary[key]) || 0;
    const known = Math.max(amount('tryCash') + amount('trySettlement'), amount('tryBuyingPower')) + amount('usdBalance') * (rate || 0);
    // Midas fon fiyatını kuruşa yuvarlar; çok adetli fonda bu birkaç yüz lira fark yapar.
    const rounding = positions.reduce((sum, row) => sum + (isUsd(row) ? 0 : (Number(row.units) || 0) * 0.005), 0);
    if (total - positions.reduce((sum, row) => sum + valueOf(row), 0) - known - rounding < lostValue / 2) return null;
  }
  return { reason: 'eksik', codes: lost.filter((item) => item.value >= lostValue * 0.02).map((item) => item.code) };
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

/**
 * Yedekteki işlemlerden hesapta karşılığı olmayanlar: önce kimliği aynı olanlar, sonra içeriği (gün, kod, yön,
 * adet, fiyat) aynı olanlar eşleşir; hesaptaki her kayıt en fazla bir yedek kaydının karşılığıdır. Böylece aynı
 * yedek yeniden birleştirilince işlemler çift yazılmaz, iki özdeş işlemden biri eksikse o eklenir.
 */
export function absentTrades(backup, current) {
  const known = new Set((current || []).map((t) => t.id).filter(Boolean));
  const paired = new Set((backup || []).map((t) => t.id).filter((id) => known.has(id)));
  const prices = new Map();
  for (const t of current || []) {
    if (paired.has(t.id)) continue;
    prices.set(tradeKey(t), [...(prices.get(tradeKey(t)) || []), t.price]);
  }
  return (backup || []).filter((t) => {
    if (paired.has(t.id)) return false;
    const left = prices.get(tradeKey(t)) || [];
    const index = left.findIndex((price) => samePrice(price, t.price));
    if (index < 0) return true;
    left.splice(index, 1);
    return false;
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
