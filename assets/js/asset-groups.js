import { isTurkishMarketClosed } from './holidays.js';
import {
  DB, cachedHistory, exactPriceAtIndex, lastIndex, indexForDate, usdTryAtIndex,
} from './data.js';
import { getMidasAccountSnapshot, trackingStart, trackingBaseline, setTrackingBaseline, scanCash, setScanCash, sinceStartLedger } from './store.js';

const GROUP_ORDER = ['ETF', 'Fon', 'Hisse', 'Kripto', 'Diğer'];
// Temerrüde düşen, alım-satımı olmayan fonlar: fiyat Midas'taki değerde sabit,
// günlük değişim 0, kâr/zarar gösterilmez.
export const FROZEN_FUND_CODES = new Set(['THF', 'TP2']);
const NO_DAILY_CHANGE_CODES = FROZEN_FUND_CODES;
const INTRADAY_QUOTE_KINDS = new Set([
  'US_ETF', 'BIST_ETF', 'BYF', 'HISSE', 'BIST_STOCK', 'BIST_HISSE', 'US_STOCK',
]);
const NON_INTRADAY_KINDS = new Set(['YAT', 'EMK', 'GYF', 'GSYF', 'CRYPTO']);

/** Include unclassified Midas equity tickers such as five-letter BIST symbols. */
export function needsIntradayQuote(position) {
  const code = String(position?.code || '').trim().toLocaleUpperCase('tr');
  const meta = DB.byCode.get(code) || {};
  const kind = String(meta.kind || position?.kind || '').toUpperCase();
  if (INTRADAY_QUOTE_KINDS.has(kind)) return true;
  if (kind) return false;
  return position?.currency === 'USD' || /^[A-Z][A-Z0-9.-]{3,7}$/.test(code);
}

function marketDateInTimezone(timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function dateInTimezone(value, timeZone) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function currencyFxToTRY(code, currency, index) {
  if (currency !== 'USD') return 1;
  let cursor = Number.isFinite(index) ? Math.min(index, lastIndex()) : lastIndex();
  while (cursor >= 0) {
    const rate = usdTryAtIndex(cursor);
    if (Number.isFinite(rate) && rate > 0) return rate;
    cursor -= 1;
  }
  return null;
}

function transactionFxToTRY(code, tx, fallbackCurrency, index, referenceUnitTRY, kindHint = '') {
  let currency = tx.currency === 'USD' ? 'USD' : tx.currency === 'TRY' ? 'TRY'
    : fallbackCurrency || DB.byCode.get(code)?.currency || 'TRY';
  const kind = String(kindHint || DB.byCode.get(code)?.kind || '').toUpperCase();
  if (!tx.currency && kind === 'CRYPTO' && currency === 'TRY'
    && Number.isFinite(referenceUnitTRY) && referenceUnitTRY > 0) {
    const usdFx = currencyFxToTRY(code, 'USD', index);
    const nativePrice = Number(tx.price);
    if (Number.isFinite(usdFx) && usdFx > 0 && nativePrice > 0
      && Math.abs(nativePrice * usdFx - referenceUnitTRY) < Math.abs(nativePrice - referenceUnitTRY)) {
      currency = 'USD';
    }
  }
  return currencyFxToTRY(code, currency, index);
}

const STALE_PRICE_DAYS = 5;

/** Fiyat tarihi en son veri gününden 5 günden eskiyse (veya hiç yoksa) donuk sayılır. */
function isStalePriceDate(priceDate, latestDate) {
  if (!latestDate) return false;
  if (!priceDate) return true;
  return (Date.parse(`${latestDate}T00:00:00Z`) - Date.parse(`${priceDate}T00:00:00Z`)) / 86400000 > STALE_PRICE_DAYS;
}

function previousMarketUnitTRY(code, date, currencyHint = '') {
  const hist = cachedHistory(code);
  if (!hist || !DB.calendar.length) return null;
  let index = indexForDate(date);
  if (index >= 0 && DB.calendar[index] === date) index -= 1;
  while (index >= 0) {
    const price = exactPriceAtIndex(hist, index);
    if (Number.isFinite(price) && price > 0) {
      const currency = currencyHint || DB.byCode.get(code)?.currency || 'TRY';
      const fx = currencyFxToTRY(code, currency, index);
      return Number.isFinite(fx) ? price * fx : null;
    }
    index -= 1;
  }
  return null;
}

export function assetType(code, suppliedKind = '', suppliedCategory = '') {
  const kind = String(suppliedKind || DB.byCode.get(code)?.kind || '').toUpperCase();
  const category = String(suppliedCategory || DB.byCode.get(code)?.cat || DB.byCode.get(code)?.category || '').toLocaleLowerCase('tr');
  if (['US_ETF', 'BIST_ETF', 'BYF'].includes(kind) || /\betf\b|borsa yatırım fonu/.test(category)) return 'ETF';
  if (kind === 'CRYPTO') return 'Kripto';
  if (['YAT', 'EMK', 'GYF', 'GSYF'].includes(kind) || /fon|emeklilik/.test(category)) return 'Fon';
  if (['HISSE', 'BIST_STOCK', 'BIST_HISSE'].includes(kind) || /hisse|equity|stock/.test(category)) return 'Hisse';
  return 'Diğer';
}

/** Fonun kısa türü: Dağılım ve Panel tablolarında kodun yanında gösterilir. */
export function fundTypeLabel(code) {
  const meta = DB.byCode.get(String(code || '').toLocaleUpperCase('tr')) || {};
  const name = String(meta.name || '').toLocaleUpperCase('tr');
  const category = String(meta.cat || meta.category || '').toLocaleLowerCase('tr');
  if (assetType(String(code || '').toLocaleUpperCase('tr')) !== 'Fon') return '';
  if (category === 'para piyasası' || name.includes('PARA PİYASASI')) return 'PPF';
  if (name.includes('EUROBOND') || name.includes('DIŞ BORÇLANMA')) return 'Eurobond Fonu';
  if (name.includes('YABANCI') && name.includes('TEKNOLOJ')) return 'Yabancı Teknoloji Fonu';
  if (name.includes('TEKNOLOJ')) return 'Teknoloji Fonu';
  if (name.includes('HİSSE SENEDİ YOĞUN')) return 'Hisse Senedi Yoğun Fon';
  if (name.includes('YABANCI') && name.includes('HİSSE')) return 'Yabancı Hisse Fonu';
  if (category === 'hisse senedi') return 'Hisse Senedi Fonu';
  if (name.includes('ALTIN')) return 'Altın Fonu';
  if (name.includes('GÜMÜŞ') || category === 'kıymetli madenler') return 'Kıymetli Maden Fonu';
  if (name.includes('KİRA SERTİFİKA')) return 'Kira Sertifikası Fonu';
  const byCategory = {
    'borçlanma araçları': 'Borçlanma Araçları Fonu', 'katılım': 'Katılım Fonu',
    'değişken': 'Değişken Fon', 'karma': 'Karma Fon', 'fon sepeti': 'Fon Sepeti Fonu',
    'serbest': 'Serbest Fon', 'endeks': 'Endeks Fonu',
  };
  if (byCategory[category]) return byCategory[category];
  if (meta.kind === 'EMK') return 'Emeklilik Fonu';
  return 'Diğer Fon';
}

/**
 * Bireysel yatırımcı için fon kazancı stopaj oranı (11107 sayılı CK, 27.03.2026):
 * TEFAS'taki hisse senedi yoğun fonlar %0; portföyünün en az %51'i BIST hissesi
 * olan fonlar 1 yıldan uzun tutulursa %0; diğer fonlar %17,5.
 */
export function fundStopajRate(code, holdingStartDate = '', today = new Date().toISOString().slice(0, 10)) {
  const meta = DB.byCode.get(String(code || '').toLocaleUpperCase('tr')) || {};
  const name = String(meta.name || '').toLocaleUpperCase('tr');
  // Hafif fon listesinde varlık dağılımı yok; BIST hisse payı `eq` alanında gelir.
  const bistEquityPct = Number(meta.alloc?.['Hisse Senedi'] ?? meta.eq) || 0;
  if (name.includes('HİSSE SENEDİ YOĞUN') || bistEquityPct >= 80) {
    return { rate: 0, reason: 'Hisse senedi yoğun fon · %0' };
  }
  if (bistEquityPct >= 51) {
    const start = /^\d{4}-\d{2}-\d{2}$/.test(holdingStartDate) ? holdingStartDate : '';
    const oneYear = start ? `${Number(start.slice(0, 4)) + 1}${start.slice(4)}` : '';
    if (oneYear && today > oneYear) return { rate: 0, reason: 'BIST hissesi ≥%51 ve 1 yıldan uzun tutuldu · %0' };
    return {
      rate: 0.175,
      reason: oneYear ? `BIST hissesi ≥%51 · ${oneYear} sonrası satışta %0` : 'BIST hissesi ≥%51 · alış tarihi bilinmiyor, 1 yıl dolunca %0',
    };
  }
  return { rate: 0.175, reason: '%17,5' };
}

/**
 * Son Midas taramasının hesap fotoğrafı: Midas'ın gösterdiği toplam (nakit
 * dahil) ve her varlığın adet × birim fiyatı (₺, tarama günündeki kurla).
 * Para giriş/çıkışını tespit etmek için iki tarama karşılaştırılır.
 */
export function midasBaseline() {
  const snapshot = getMidasAccountSnapshot();
  if (snapshot?.summarySource !== 'midas-visible-v1' || snapshot.positionsSource !== 'midas-visible-v1'
    || snapshot.positionsCaptured !== true || !Number.isFinite(snapshot.summary?.totalValue)) return null;
  const units = {};
  const unitTRY = {};
  // Midas'ın gösterdiği toplam alış maliyeti (adet × ort. maliyet, TL): yeni alınıp emri henüz
  // okunmamış varlığın alıştan beri kazancını para girişi sanmamak için.
  const costTRY = {};
  const fxAt = (currency, at) => currencyFxToTRY('', currency, indexForDate(String(at || '').slice(0, 10)));
  const stockFx = fxAt('USD', snapshot.stockCapturedAt);
  // Midas fon fiyatını kuruşa yuvarlar (0,11559 → 0,12). Binlerce adetli fonda bu, iki tarama
  // arasında yüzlerce TL'lik sahte "açıklanamayan değişim" yaratır; tam TEFAS fiyatı kullanılır.
  const scanDay = dateInTimezone(snapshot.stockCapturedAt, 'Europe/Istanbul');
  const scanIndex = scanDay ? indexForDate(scanDay) : -1;
  let frozenValue = 0;
  for (const row of snapshot.positions || []) {
    if (!(row.units > 0) || !(row.price > 0)) continue;
    const meta = DB.byCode.get(row.code) || {};
    const currency = row.currency || meta.currency || (meta.kind === 'US_ETF' ? 'USD' : 'TRY');
    const fx = currency === 'USD' ? stockFx : 1;
    if (!Number.isFinite(fx)) return null;
    let price = row.price;
    if (currency !== 'USD' && scanIndex >= 0) {
      const exact = exactPriceAtIndex(cachedHistory(row.code), scanIndex);
      if (exact && Math.abs(exact - price) <= 0.005 + 1e-9) price = exact;
    }
    units[row.code] = row.units;
    unitTRY[row.code] = price * fx;
    if (Number(row.avgCost) > 0) costTRY[row.code] = row.units * row.avgCost * fx;
    if (FROZEN_FUND_CODES.has(row.code)) frozenValue += row.units * price * fx;
  }
  let cryptoTotal = 0;
  const cryptoCaptured = snapshot.cryptoPositionsSource === 'midas-visible-v1' && snapshot.cryptoPositionsCaptured === true;
  if (cryptoCaptured) {
    const cryptoFx = fxAt('USD', snapshot.cryptoCapturedAt);
    for (const row of snapshot.cryptoPositions || []) {
      if (!(row.units > 0) || !(row.price > 0)) continue;
      const fx = row.currency === 'USD' ? cryptoFx : 1;
      if (!Number.isFinite(fx)) return null;
      const key = `KRIPTO:${row.code}`;
      units[key] = row.units;
      unitTRY[key] = row.price * fx;
      cryptoTotal += row.units * row.price * fx;
    }
  }
  return {
    key: `${snapshot.stockCapturedAt || ''}|${cryptoCaptured ? snapshot.cryptoCapturedAt || '' : ''}`,
    at: [snapshot.stockCapturedAt, cryptoCaptured ? snapshot.cryptoCapturedAt : null].filter(Boolean).sort().at(-1),
    total: snapshot.summary.totalValue + cryptoTotal,
    frozenValue,
    units,
    unitTRY,
    costTRY,
  };
}

/**
 * Para giriş/çıkışı sorusunun eşiği: son 1 haftanın fiyat hareketiyle oluşan kazancın (ya da
 * kaybın) %50'si; ama en az fiyatı oynayan kısmın binde 1'i. Taban yüzde olduğu için portföy
 * büyüdükçe kendiliğinden büyür ve durgun haftalarda yuvarlama farkları soru açtırmaz.
 * @param baseline     önceki Midas taraması (total, frozenValue)
 * @param weeklyGain   son 1 haftanın para hareketinden arındırılmış değer değişimi (TL) ya da null
 */
export function cashflowThreshold(baseline, weeklyGain = null) {
  const liquid = Math.max(0, Math.abs(Number(baseline?.total) || 0) - (Number(baseline?.frozenValue) || 0));
  const floor = liquid * 0.001;
  const weekly = Number.isFinite(weeklyGain) ? Math.abs(weeklyGain) * 0.5 : 0;
  return Math.max(floor, weekly);
}

/**
 * Kayıtlı günlük değerlerden son 1 haftanın piyasa kazancı: değer farkı − aradaki para hareketleri.
 * `before` gününden önceki kayıtlar kullanılır; böylece sorgulanan yeni para girişi kendi eşiğini
 * büyütmez. 1 haftalık kayıt yoksa eldeki en eski kayıttan hesaplanır; tek kayıt varsa null.
 */
export function weeklyMarketGain(history, flows, before) {
  const dates = Object.keys(history || {}).filter((d) => Number(history[d]) > 0 && (!before || d < before)).sort();
  if (dates.length < 2) return null;
  const last = dates.at(-1);
  const weekAgo = new Date(`${last}T12:00:00Z`);
  weekAgo.setUTCDate(weekAgo.getUTCDate() - 7);
  const limit = weekAgo.toISOString().slice(0, 10);
  const ref = dates.filter((d) => d <= limit).at(-1) || dates[0];
  const flow = (flows || []).filter((f) => f.date > ref && f.date <= last).reduce((sum, f) => sum + (Number(f.amount) || 0), 0);
  return history[last] - history[ref] - flow;
}

/**
 * İki tarama arasında fiyat hareketiyle açıklanamayan değişim. Alım/satım
 * nakit ile varlık arasında yer değiştirdiği için toplamı değiştirmez; geriye
 * kalan fark para yatırma/çekme (veya temettü) olarak yorumlanır.
 */
export function unexplainedChange(previous, current, trades = []) {
  if (!previous || !current) return null;
  // Aradaki emirler (kod → alış/satış): adetler emirlerle tutuyorsa o varlığın kârı/zararı tam
  // hesaplanır: son değer − ilk değer + satış geliri − alış bedeli. Böylece iki tarama arasında
  // satılıp yeni taramada görünmeyen hissenin zararı (Aralık 2026, ISCTR) para çekme sanılmaz.
  const traded = new Map();
  for (const t of trades || []) {
    if (!t?.code || !(t.units > 0) || !(t.price > 0) || !['AL', 'SAT'].includes(t.type)) continue;
    const key = t.account === 'crypto' ? `KRIPTO:${t.code}` : t.code;
    const entry = traded.get(key) || { units: 0, cash: 0 };
    const fx = Number(t.fx) || 1;
    const fee = (Number(t.fee) || 0) * fx;
    const tax = (Number(t.withholdingTax) || 0) * fx;
    const gross = t.units * t.price * fx;
    entry.units += t.type === 'AL' ? t.units : -t.units;
    entry.cash += t.type === 'SAT' ? gross - fee - tax : -(gross + fee);
    traded.set(key, entry);
  }
  const same = (a, b) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6);
  let market = 0;
  const codes = new Set([...Object.keys(previous.units || {}), ...Object.keys(current.units || {})]);
  for (const code of codes) {
    const oldUnits = Number(previous.units?.[code]) || 0;
    const newUnits = Number(current.units?.[code]) || 0;
    const before = previous.unitTRY?.[code];
    const after = current.unitTRY?.[code];
    const flow = traded.get(code);
    const priced = (!oldUnits || Number.isFinite(before)) && (!newUnits || Number.isFinite(after));
    if (flow && priced && same(oldUnits + flow.units, newUnits)) {
      market += (newUnits ? newUnits * after : 0) - (oldUnits ? oldUnits * before : 0) + flow.cash;
    } else if (!flow && !oldUnits && newUnits && Number.isFinite(after) && current.costTRY?.[code] > 0) {
      // Yeni alınmış, emri okunmamış varlık: alıştan beri kazancı Midas'ın gösterdiği maliyetle.
      market += newUnits * after - current.costTRY[code];
    } else if (oldUnits && Number.isFinite(before) && Number.isFinite(after)) {
      market += oldUnits * (after - before);
    }
  }
  const amount = current.total - previous.total - market;
  const threshold = cashflowThreshold(previous);
  return { amount, market, threshold, significant: Math.abs(amount) >= threshold };
}

/**
 * Hesap defteri: taramadaki nakit, eldeki adetlerin başlangıçtan beri maliyeti ve satışlardan
 * gerçekleşen kâr. Bütün adetlerin maliyeti biliniyorsa döner; yoksa null (eksik işlem geçmişi).
 * @param rows      Midas pozisyonları (code, units)
 * @param cash      taramadaki nakit/takas (Midas toplamı − pozisyonlar)
 * @param ledger    başlangıçtan beri maliyet defteri ({ positions:{KOD:{units,cost}}, realized:[{amount}] })
 * @param baseRows  takip başlangıcı fotoğrafı ({ KOD:{units, unitTRY} }); işlem görmeyen varlıkların maliyeti
 */
export function accountBook(rows, cash, ledger, baseRows) {
  if (!Number.isFinite(cash) || !ledger?.positions || !baseRows) return null;
  const same = (a, b) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6);
  let cost = 0;
  for (const row of rows || []) {
    if (!(row?.units > 0)) continue;
    const entry = ledger.positions[row.code];
    const base = baseRows[row.code];
    if (entry && Number.isFinite(entry.cost) && same(entry.units, row.units)) cost += entry.cost;
    else if (!entry && base && Number.isFinite(base.unitTRY) && same(base.units, row.units)) cost += base.units * base.unitTRY;
    else return null;
  }
  const realized = (ledger.realized || []).reduce((sum, sale) => sum + (Number(sale.amount) || 0), 0);
  return { cash, cost, realized };
}

/**
 * İki tarama arasında hesaba giren (+) / çıkan (−) para, fiyatlardan bağımsız muhasebeyle:
 * nakit değişimi + alımlara giden maliyet − satışlardan gelen kâr. Aradaki alımların kârı
 * (fiyat hareketi) para girişi sanılmaz. Defterlerden biri yoksa null.
 */
export function bookCashflow(previousBook, currentBook) {
  if (!previousBook || !currentBook) return null;
  return (currentBook.cash - previousBook.cash) + (currentBook.cost - previousBook.cost)
    - (currentBook.realized - previousBook.realized);
}

// ETF'in neyi takip ettiği ve kısaca ne anlama geldiği.
const ETF_LABELS = {
  SPY: 'S&P 500 (ABD’nin en büyük 500 şirketi)',
  VOO: 'S&P 500 (ABD’nin en büyük 500 şirketi)',
  IVV: 'S&P 500 (ABD’nin en büyük 500 şirketi)',
  SPLG: 'S&P 500 (ABD’nin en büyük 500 şirketi)',
  QQQ: 'Nasdaq 100 (Nasdaq’ın en büyük 100 teknoloji ağırlıklı şirketi)',
  QQQM: 'Nasdaq 100 (Nasdaq’ın en büyük 100 teknoloji ağırlıklı şirketi)',
  SCHD: 'ABD Temettü (düzenli ve yüksek temettü ödeyen 100 şirket)',
  VIG: 'Temettü Büyümesi (en az 10 yıldır temettüsünü artıran şirketler)',
  MGV: 'ABD Mega Değer (çok büyük ve ucuz değerlenen şirketler)',
  VTI: 'Tüm ABD Borsası (ABD’deki neredeyse tüm halka açık şirketler)',
  VT: 'Tüm Dünya Borsası (dünyadaki büyük ve orta ölçekli şirketler)',
  DIA: 'Dow Jones (ABD’nin 30 büyük sanayi şirketi)',
  IWM: 'Russell 2000 (ABD’nin 2000 küçük ölçekli şirketi)',
  VGT: 'ABD Teknoloji (ABD teknoloji sektörü şirketleri)',
  XLK: 'ABD Teknoloji (S&P 500 içindeki teknoloji şirketleri)',
  SMH: 'Yarı İletken (çip üreten en büyük şirketler)',
  GLD: 'Altın (ons altın fiyatını takip eder)',
  IAU: 'Altın (ons altın fiyatını takip eder)',
  TLT: 'ABD Uzun Vadeli Tahvil (20 yıldan uzun vadeli ABD devlet tahvili)',
  BND: 'ABD Tahvil Piyasası (ABD devlet ve şirket tahvilleri)',
  VNQ: 'ABD Gayrimenkul (gayrimenkul yatırım ortaklıkları)',
  VXUS: 'ABD Dışı Dünya (ABD hariç dünya şirketleri)',
  EEM: 'Gelişmekte Olan Piyasalar (Çin, Hindistan, Brezilya vb. şirketler)',
};

/** ETF'in takip ettiği endeks ve açıklaması; bilinmiyorsa boş. */
export function etfLabel(code) {
  const key = String(code || '').toLocaleUpperCase('en-US');
  // Kayıt henüz fiyat havuzunda yoksa (ör. yeni alınan ETF) yine de açıklanır.
  if (DB.byCode.has(key) && assetType(key) !== 'ETF') return '';
  return ETF_LABELS[key] || '';
}

/** Kodun yanındaki kısa açıklama: fon türü veya ETF kapsamı. */
export const assetLabel = (code) => {
  const label = fundTypeLabel(code) || etfLabel(code);
  return FROZEN_FUND_CODES.has(String(code || '').toLocaleUpperCase('tr'))
    ? `${label ? `${label} · ` : ''}temerrüt, fiyat sabit` : label;
};

/** Fon satırlarını türüne göre gruplar; en büyük toplam değerli tür önce gelir. */
export function groupFundsByType(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    const type = fundTypeLabel(row.code) || 'Diğer Fon';
    if (!groups.has(type)) groups.set(type, []);
    groups.get(type).push(row);
  }
  return [...groups.entries()].map(([type, items]) => ({
    type,
    rows: items.sort((a, b) => (b.marketValueTRY || 0) - (a.marketValueTRY || 0)),
    value: items.reduce((sum, row) => sum + (Number.isFinite(row.marketValueTRY) ? row.marketValueTRY : 0), 0),
  })).sort((a, b) => b.value - a.value);
}

export function groupAssetRows(rows) {
  const groups = new Map(GROUP_ORDER.map((label) => [label, []]));
  for (const row of rows || []) groups.get(assetType(row.code, row.kind, row.category))?.push(row);
  return GROUP_ORDER.map((label) => ({ label, rows: groups.get(label) })).filter((group) => group.rows.length);
}

export function currentMidasPositions() {
  const snapshot = getMidasAccountSnapshot();
  if (snapshot?.positionsSource !== 'midas-visible-v1'
    || snapshot.positionsCaptured !== true || !Array.isArray(snapshot.positions)) return null;
  return snapshot.positions.map((row) => {
    const meta = DB.byCode.get(row.code) || {};
    const currency = row.currency || meta.currency || (meta.kind === 'US_ETF' || meta.kind === 'CRYPTO' ? 'USD' : 'TRY');
    return {
      ...row,
      name: meta.name || row.code,
      kind: meta.kind || '',
      category: meta.cat || meta.category || '',
      currency,
      allocationPct: Number.isFinite(row.allocationPct) ? row.allocationPct : null,
      // Midas'ın tarama anındaki fiyatı; addSiteMarketMetrics `price` alanını
      // güncel fiyatla değiştirdiği için nakit hesabında bu değer kullanılır.
      midasPrice: Number.isFinite(row.price) && row.price > 0 ? row.price : null,
      value: Number.isFinite(row.allocationPct) ? row.allocationPct : 0,
      weight: Number.isFinite(row.allocationPct) ? row.allocationPct : 0,
      // Midas'ın anlık pozisyon fiyatı ve getiri alanları eşitleme anında gelir.
      midasStockSnapshot: true,
      midasSnapshotCapturedAt: snapshot.stockCapturedAt || snapshot.capturedAt || null,
      closed: false,
    };
  });
}

/** Current crypto holdings come from Midas's separate Crypto Positions table. */
export function currentMidasCryptoPositions() {
  const snapshot = getMidasAccountSnapshot();
  if (snapshot?.cryptoPositionsSource !== 'midas-visible-v1'
    || snapshot.cryptoPositionsCaptured !== true || !Array.isArray(snapshot.cryptoPositions)) return null;
  const latestIndex = Math.max(0, lastIndex());
  return snapshot.cryptoPositions.map((row) => {
    const meta = DB.byCode.get(row.code) || {};
    const currency = row.currency || 'TRY';
    const units = Number.isFinite(row.units) && row.units > 0 ? row.units : null;
    const history = cachedHistory(row.code);
    const historyCurrency = DB.byCode.get(row.code)?.currency || currency;
    const snapshotCurrency = currency === 'USD' ? 'USD' : 'TRY';
    const currentDate = marketDateInTimezone('Europe/Istanbul');
    const snapshotCapturedAt = snapshot.cryptoCapturedAt || snapshot.capturedAt || null;
    const snapshotPriceIsToday = dateInTimezone(snapshotCapturedAt, 'Europe/Istanbul') === currentDate;
    const liveQuote = snapshot.liveQuotes?.[row.code];
    const liveQuoteTimestamp = Number(liveQuote?.timestamp);
    const liveQuoteAgeMs = Number.isFinite(liveQuoteTimestamp) ? Date.now() - liveQuoteTimestamp : Infinity;
    const liveQuoteFresh = Number.isFinite(liveQuote?.price) && liveQuote.price > 0
      && liveQuoteAgeMs >= -60_000 && liveQuoteAgeMs <= 10 * 60_000;
    const liveQuoteCurrency = liveQuote?.currency === 'USD' ? 'USD' : 'TRY';
    const liveQuoteDate = String(liveQuote?.date || currentDate).slice(0, 10);
    const liveQuoteIndex = Math.max(0, indexForDate(liveQuoteDate));
    const liveQuotePreviousIndex = DB.calendar[liveQuoteIndex] === liveQuoteDate
      ? Math.max(0, liveQuoteIndex - 1) : liveQuoteIndex;
    const liveQuoteCurrentFx = liveQuoteFresh
      ? currencyFxToTRY(row.code, liveQuoteCurrency, latestIndex) : null;
    const liveQuotePreviousFx = liveQuoteFresh
      ? currencyFxToTRY(row.code, liveQuoteCurrency, liveQuotePreviousIndex) : null;
    const liveQuoteCurrentTRY = liveQuoteFresh && Number.isFinite(liveQuoteCurrentFx)
      ? liveQuote.price * liveQuoteCurrentFx : null;
    const liveQuotePreviousTRY = liveQuoteFresh && Number.isFinite(liveQuote?.previousClose)
      && liveQuote.previousClose > 0 && Number.isFinite(liveQuotePreviousFx)
      ? liveQuote.previousClose * liveQuotePreviousFx : null;
    let latestHistoryPrice = null;
    let latestHistoryIndex = -1;
    for (let index = latestIndex; index >= 0; index -= 1) {
      const candidate = exactPriceAtIndex(history, index);
      if (Number.isFinite(candidate) && candidate > 0) {
        latestHistoryPrice = candidate;
        latestHistoryIndex = index;
        break;
      }
    }
    const historyPriceIsToday = latestHistoryIndex >= 0 && DB.calendar[latestHistoryIndex] === currentDate;
    const historyCurrentFx = latestHistoryIndex >= 0
      ? currencyFxToTRY(row.code, historyCurrency, latestHistoryIndex) : null;
    const fallbackHistoryPrice = Number.isFinite(latestHistoryPrice)
      ? historyCurrency === snapshotCurrency ? latestHistoryPrice
        : snapshotCurrency === 'TRY' && Number.isFinite(historyCurrentFx)
          ? latestHistoryPrice * historyCurrentFx
          : snapshotCurrency === 'USD' && Number.isFinite(historyCurrentFx) && historyCurrentFx > 0
            ? latestHistoryPrice / historyCurrentFx : null
      : null;
    const currentFx = currencyFxToTRY(row.code, snapshotCurrency, latestIndex);
    const livePriceInSnapshotCurrency = Number.isFinite(liveQuoteCurrentTRY)
      && Number.isFinite(currentFx) && currentFx > 0 ? liveQuoteCurrentTRY / currentFx : null;
    const price = Number.isFinite(livePriceInSnapshotCurrency) ? livePriceInSnapshotCurrency
      : snapshotPriceIsToday && Number.isFinite(row.price) && row.price > 0 ? row.price
        : historyPriceIsToday && Number.isFinite(fallbackHistoryPrice) ? fallbackHistoryPrice
          : Number.isFinite(row.price) && row.price > 0 ? row.price
            : Number.isFinite(fallbackHistoryPrice) ? fallbackHistoryPrice : null;
    let referenceIndex = -1;
    let referencePrice = null;
    for (let index = latestIndex; index >= 0; index -= 1) {
      if (DB.calendar[index] >= currentDate) continue;
      const candidate = exactPriceAtIndex(history, index);
      if (Number.isFinite(candidate) && candidate > 0) {
        referenceIndex = index;
        referencePrice = candidate;
        break;
      }
    }
    const referenceFx = referenceIndex >= 0
      ? currencyFxToTRY(row.code, snapshotCurrency, referenceIndex) : null;
    const historyFx = referenceIndex >= 0
      ? currencyFxToTRY(row.code, historyCurrency, referenceIndex) : null;
    const referencePriceInSnapshotCurrency = Number.isFinite(referencePrice)
      && (historyCurrency === snapshotCurrency || Number.isFinite(historyFx) && historyFx > 0)
      ? historyCurrency === snapshotCurrency ? referencePrice
        : snapshotCurrency === 'TRY' ? referencePrice * historyFx : referencePrice / historyFx
      : null;
    const currentUnitTRY = Number.isFinite(liveQuoteCurrentTRY) ? liveQuoteCurrentTRY
      : (snapshotPriceIsToday || historyPriceIsToday) && price && Number.isFinite(currentFx)
        ? price * currentFx : null;
    const marketValueTRY = liveQuoteFresh && units && Number.isFinite(liveQuoteCurrentTRY)
      ? units * liveQuoteCurrentTRY
      : Number.isFinite(row.marketValue)
      ? snapshotCurrency === 'USD' ? Number.isFinite(currentFx) ? row.marketValue * currentFx : null
        : row.marketValue
      : units && price && Number.isFinite(currentFx) ? units * price * currentFx : null;
    const historyPreviousUnitTRY = Number.isFinite(referencePriceInSnapshotCurrency) && Number.isFinite(referenceFx)
      ? referencePriceInSnapshotCurrency * referenceFx : null;
    const previousUnitTRY = Number.isFinite(liveQuotePreviousTRY)
      ? liveQuotePreviousTRY : historyPreviousUnitTRY;
    const calculatedDailyPLTRY = units && Number.isFinite(currentUnitTRY) && Number.isFinite(previousUnitTRY)
      ? units * (currentUnitTRY - previousUnitTRY) : null;
    const calculatedDailyPLNative = units && price && Number.isFinite(currentUnitTRY)
      && Number.isFinite(previousUnitTRY) && Number.isFinite(currentFx)
      ? units * (price - previousUnitTRY / currentFx)
      : units && price && Number.isFinite(currentUnitTRY) && Number.isFinite(referencePriceInSnapshotCurrency)
        ? units * (price - referencePriceInSnapshotCurrency) : null;
    const dailyPLNative = calculatedDailyPLNative;
    const dailyPLTRY = calculatedDailyPLTRY;
    const dailyPct = Number.isFinite(previousUnitTRY) && previousUnitTRY > 0 && Number.isFinite(currentUnitTRY)
      ? (currentUnitTRY / previousUnitTRY - 1) * 100 : null;
    const noDailyChange = NO_DAILY_CHANGE_CODES.has(row.code);
    return {
      ...row,
      name: meta.name || row.code,
      kind: 'CRYPTO',
      category: meta.cat || meta.category || 'Kripto',
      currency,
      units,
      price,
      marketValueTRY,
      dailyPLTRY: noDailyChange ? 0 : dailyPLTRY,
      dailyPLNative: noDailyChange ? 0 : dailyPLNative,
      dailyPct: noDailyChange ? 0 : dailyPct,
      dailyUnitPriceNowTRY: currentUnitTRY,
      dailyUnitPricePrevTRY: noDailyChange ? currentUnitTRY : previousUnitTRY,
      marketValuePrevTRY: noDailyChange ? marketValueTRY
        : Number.isFinite(previousUnitTRY) && units ? units * previousUnitTRY : null,
      allocationPct: null,
      value: Number.isFinite(marketValueTRY) ? marketValueTRY : 0,
      weight: null,
      midasCryptoSnapshot: true,
      midasSnapshotCapturedAt: snapshotCapturedAt,
      liveQuoteUsed: liveQuoteFresh && Number.isFinite(liveQuoteCurrentTRY),
      liveQuoteAgeMinutes: Number.isFinite(liveQuoteAgeMs) ? Math.max(0, Math.ceil(liveQuoteAgeMs / 60_000)) : null,
      quoteMissing: !Number.isFinite(liveQuoteCurrentTRY) && !snapshotPriceIsToday && !historyPriceIsToday,
      quoteMissingReason: 'bugünün kripto kotasyonu alınmadı; son fiyat korunuyor',
      closed: false,
      noDailyChange,
    };
  });
}

/**
 * Midas yatırım hesabının güncel değeri = pozisyonlar (güncel fiyatla) + nakit.
 * Midas'ın "Yatırım hesabı" toplamı nakit/takas bakiyesini de içerir; pozisyon
 * tablosunda nakit satırı yoktur. Nakit, aynı taramada okunan hesap toplamından
 * pozisyonların Midas fiyatıyla değeri çıkarılarak bulunur. Güncel fiyatı
 * bulunamayan pozisyon toplamdan düşmez, Midas'taki değeriyle sayılır.
 */
export function midasStockAccountValue(measuredStockRows) {
  const snapshot = getMidasAccountSnapshot();
  const latestIndex = Math.max(0, lastIndex());
  let positions = 0;
  let capturedPositions = 0;
  let capturedComplete = true;
  // Nakit = Midas toplamı − taramadaki pozisyon değerleri. Midas fon fiyatını kuruşa yuvarlar
  // (ör. 0,11559 → 0,12); yuvarlamayla uyumlu TEFAS fiyatı varsa tam fiyat kullanılır,
  // döviz de tarama gününün kuruyla çevrilir. Aksi halde nakit ve toplam birkaç yüz TL kayar.
  const scanDay = dateInTimezone(snapshot?.stockCapturedAt || snapshot?.capturedAt, 'Europe/Istanbul');
  const scanIndex = scanDay ? indexForDate(scanDay) : -1;
  const scanIsDataDay = scanIndex >= 0 && DB.calendar[scanIndex] === scanDay;
  let allExact = scanIsDataDay;
  for (const row of measuredStockRows || []) {
    const fx = currencyFxToTRY(row.code, row.currency, scanIndex >= 0 ? scanIndex : latestIndex);
    let unitPrice = row.midasPrice;
    if (row.currency !== 'USD' && unitPrice > 0 && scanIndex >= 0) {
      const exact = exactPriceAtIndex(cachedHistory(row.code), scanIndex);
      if (exact && Math.abs(exact - unitPrice) <= 0.005 + 1e-9) unitPrice = exact;
      else if (!FROZEN_FUND_CODES.has(row.code)) allExact = false;
    }
    const capturedValue = row.units > 0 && unitPrice > 0 && Number.isFinite(fx)
      ? row.units * unitPrice * fx : null;
    if (capturedValue === null) capturedComplete = false;
    else capturedPositions += capturedValue;
    positions += Number.isFinite(row.marketValueTRY) ? row.marketValueTRY : capturedValue ?? 0;
  }
  const summary = snapshot?.summarySource === 'midas-visible-v1' ? snapshot.summary : null;
  const summaryTotal = Number.isFinite(summary?.totalValue) && summary.totalValue >= 0
    ? summary.totalValue : null;
  const scanKey = summaryTotal !== null ? `${snapshot?.stockCapturedAt || snapshot?.capturedAt || ''}|${summaryTotal}` : null;
  const frozenCash = scanCash(scanKey);
  const computedCash = summaryTotal !== null && capturedComplete
    ? Math.max(0, summaryTotal - capturedPositions)
    : Number.isFinite(summary?.tryCash) && summary.tryCash > 0 ? summary.tryCash : 0;
  // Tarama gününün TEFAS fiyatları yayımlanınca nakit sabitlenir; o zamana kadar her seferinde hesaplanır.
  if (frozenCash === null && allExact && capturedComplete && summaryTotal !== null) setScanCash(scanKey, computedCash);
  const cash = frozenCash ?? computedCash;
  return { positions, cash, total: positions + cash, summaryTotal };
}

/** Midas'ın açık sembollerini site fiyat geçmişi ve yerel işlem adetleriyle birleştir. */
function istanbulToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
}

/**
 * Kartlardaki "Toplam" K/Z takip başlangıcından ölçülür: başlangıç günü elde olan adetlerin
 * maliyeti o günkü değeridir; sonradan alınan adetler Midas alış maliyetiyle sayılır.
 * Başlangıç günü boyunca o günün değerleri başlangıç olarak kaydedilir (gün sonu değeri kalır).
 */
export function addSiteMarketMetrics(positions) {
  const rows = computeSiteMarketMetrics(positions);
  const start = trackingStart();
  if (!start) return rows;
  const unitValue = (row) => (Number.isFinite(row.marketValueTRY) && row.units > 0 ? row.marketValueTRY / row.units : null);
  if (istanbulToday() === start && rows.length) {
    const snapshot = {};
    for (const row of rows) {
      const unitTRY = unitValue(row);
      // midasCost: Midas'ın o anki toplam alış maliyeti; sonradan alınan adetlerin gerçek
      // maliyeti = bugünkü Midas maliyeti − bu değer.
      const midasCost = Number.isFinite(row.totalPLTRY) ? Math.round((row.marketValueTRY - row.totalPLTRY) * 100) / 100 : null;
      if (row.code && Number.isFinite(unitTRY)) snapshot[row.code] = { units: row.units, unitTRY: Math.round(unitTRY * 1e6) / 1e6, midasCost };
    }
    if (rows.every((row) => !row.code || snapshot[row.code] || row.frozen)) setTrackingBaseline(start, snapshot);
  }
  const base = trackingBaseline();
  if (!base || base.date !== start) return rows;
  const ledger = sinceStartLedger()?.positions || {};
  return rows.map((row) => {
    const b = base.rows?.[row.code];
    if (!b || row.frozen || !Number.isFinite(row.totalPLTRY) || !Number.isFinite(row.marketValueTRY) || !(row.units > 0)) return row;
    const entry = ledger[row.code];
    if (entry && Number.isFinite(entry.cost) && Math.abs(entry.units - row.units) <= Math.max(1e-6, row.units * 1e-6)) {
      // Satış/alım sonrası: başlangıç değerinden yürüyen maliyet (satılan adetlerin kârı gerçekleşene geçti).
      const totalPLTRY = Math.round((row.marketValueTRY - entry.cost) * 100) / 100 + 0;
      const fxNative = row.price > 0 ? row.marketValueTRY / (row.units * row.price) : null;
      return {
        ...row,
        totalPLTRY,
        totalPLNative: Number.isFinite(fxNative) && fxNative > 0 ? totalPLTRY / fxNative : row.totalPLNative,
        totalPct: entry.cost > 0 ? totalPLTRY / entry.cost * 100 : null,
        totalSinceTrackingStart: true,
        purchasePLTRY: row.totalPLTRY,
      };
    }
    const midasCostNow = row.marketValueTRY - row.totalPLTRY;
    const keptUnits = Math.min(row.units, b.units);
    const newUnits = row.units - keptUnits;
    // Sonradan alınan adetler kendi alış fiyatıyla: Midas toplam maliyetindeki artış. (Ortalama
    // maliyet eski ucuz alışları da içerdiği için yeni adetleri olduğundan ucuz gösteriyordu.)
    const newCost = newUnits <= 0 ? 0
      : Number.isFinite(b.midasCost) && midasCostNow - b.midasCost > 0 ? midasCostNow - b.midasCost
        : newUnits * (midasCostNow / row.units);
    const cost = keptUnits * b.unitTRY + newCost;
    const totalPLTRY = Math.round((row.marketValueTRY - cost) * 100) / 100 + 0; // −0,00 yerine 0
    const fxNative = row.price > 0 ? row.marketValueTRY / (row.units * row.price) : null;
    return {
      ...row,
      totalPLTRY,
      totalPLNative: Number.isFinite(fxNative) && fxNative > 0 ? totalPLTRY / fxNative : row.totalPLNative,
      totalPct: cost > 0 ? totalPLTRY / cost * 100 : null,
      totalSinceTrackingStart: true,
      purchasePLTRY: row.totalPLTRY, // alış maliyetine göre K/Z (stopaj bununla hesaplanır)
    };
  });
}

/**
 * Borsanın normal seansı şu an açık mı (borsanın yerel saatine göre)? New York 09:30–16:00,
 * İstanbul 10:00–18:10 (kapanış seansı dahil); hafta sonu ve Türkiye tatilleri kapalı.
 */
export function regularSessionOpenNow(timezone, now = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(now)).map((part) => [part.type, part.value]));
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return false;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  if (timezone === 'America/New_York') return minutes >= 570 && minutes < 960;
  if (isTurkishMarketClosed(`${parts.year}-${parts.month}-${parts.day}`)) return false;
  return minutes >= 600 && minutes < 1090;
}

function computeSiteMarketMetrics(positions) {
  const liveQuotes = getMidasAccountSnapshot()?.liveQuotes || {};
  return (positions || []).map((position) => {
    // Midas canlı pozisyonlarında adet yalnızca Midas tablosundan gelmeli.
    // Eski işlem kayıtları açık adetle uyuşmayabilir ve günlük katkıyı büyütür.
    const units = Number.isFinite(position.units) && position.units > 0 ? position.units : null;
    if (position.midasCryptoSnapshot) {
      const price = Number.isFinite(position.price) && position.price > 0 ? position.price : null;
      const avgCost = Number.isFinite(position.avgCost) && position.avgCost > 0 ? position.avgCost : null;
      const noDailyChange = NO_DAILY_CHANGE_CODES.has(position.code);
      const totalPLNative = noDailyChange ? 0
        : units && price && avgCost ? units * (price - avgCost)
          : Number.isFinite(position.totalPL) ? position.totalPL : null;
      const latestIndex = Math.max(0, lastIndex());
      const fx = currencyFxToTRY(position.code, position.currency, latestIndex);
      return {
        ...position,
        units,
        price,
        avgCost,
        dailyPLTRY: noDailyChange ? 0 : position.dailyPLTRY,
        dailyPLNative: noDailyChange ? 0 : position.dailyPLNative,
        dailyPct: noDailyChange ? 0 : position.dailyPct,
        dailyUnitPriceNowTRY: position.dailyUnitPriceNowTRY,
        dailyUnitPricePrevTRY: noDailyChange ? position.dailyUnitPriceNowTRY : position.dailyUnitPricePrevTRY,
        totalPLNative,
        totalPLTRY: noDailyChange ? 0
          : Number.isFinite(totalPLNative) && Number.isFinite(fx) ? totalPLNative * fx : null,
        totalPct: noDailyChange ? 0 : avgCost && price ? ((price / avgCost) - 1) * 100 : null,
        marketValueTRY: Number.isFinite(position.marketValueTRY) ? position.marketValueTRY
          : units && price && Number.isFinite(fx) ? units * price * fx : null,
        marketValuePrevTRY: noDailyChange ? position.marketValueTRY : position.marketValuePrevTRY,
        siteDataAvailable: Boolean(units && price),
        quoteSource: position.liveQuoteUsed ? 'Yahoo Finance canlı fiyatı' : 'Midas Crypto Pozisyonlar',
        quoteMissing: position.quoteMissing === true,
        quoteMissingReason: position.quoteMissingReason || '',
        quoteStale: false,
        quoteAgeMinutes: position.liveQuoteAgeMinutes ?? null,
        noDailyChange,
      };
    }
    if (!(units > 0)) return {
      ...position, units: null,
      dailyPLTRY: NO_DAILY_CHANGE_CODES.has(position.code) ? 0 : null,
      dailyPLNative: NO_DAILY_CHANGE_CODES.has(position.code) ? 0 : null,
      dailyPct: NO_DAILY_CHANGE_CODES.has(position.code) ? 0 : null,
      totalPLTRY: null,
      totalPLNative: null,
      totalPct: null,
      marketValueTRY: null, marketValuePrevTRY: null, siteDataAvailable: false,
    };
    const latestIndex = Math.max(0, lastIndex());
    const hist = cachedHistory(position.code);
    let quoteIndex = -1;
    let priceFromHistory = null;
    for (let index = latestIndex; index >= 0; index -= 1) {
      const candidate = exactPriceAtIndex(hist, index);
      if (Number.isFinite(candidate) && candidate > 0) {
        quoteIndex = index;
        priceFromHistory = candidate;
        break;
      }
    }
    let previousIndex = -1;
    let previousPrice = null;
    for (let index = quoteIndex - 1; index >= 0; index -= 1) {
      const candidate = exactPriceAtIndex(hist, index);
      if (Number.isFinite(candidate) && candidate > 0) {
        previousIndex = index;
        previousPrice = candidate;
        break;
      }
    }
    const quoteDate = quoteIndex >= 0 ? DB.calendar[quoteIndex] : DB.byCode.get(position.code)?.date || null;
    const meta = DB.byCode.get(position.code) || {};
    const kind = String(meta.kind || position.kind || '').toUpperCase();
    const currency = position.currency || meta.currency || 'TRY';
    const canUseIntraday = needsIntradayQuote(position);
    const liveQuote = canUseIntraday ? liveQuotes[position.code] : null;
    const hasLiveQuote = Number.isFinite(liveQuote?.price) && liveQuote.price > 0
      && Number.isFinite(liveQuote?.previousClose) && liveQuote.previousClose > 0;
    const quoteTimestamp = Number(liveQuote?.timestamp);
    const quoteAgeMinutes = Number.isFinite(quoteTimestamp)
      ? Math.max(0, Math.ceil((Date.now() - quoteTimestamp) / 60_000)) : null;
    // "Seans açık" bilgisi kotasyonun alındığı ana aittir. Kotasyon 30 dakikadan eskiyse (ör. akşam
    // alınan ABD ETF fiyatı, sabah bakıldığında) şimdiki saatle yeniden hesaplanır; yoksa borsa kapalıyken
    // ETF'ler "kotasyon 632 dk eski" diye günlük hesaptan düşüyordu.
    const sessionTimezone = liveQuote?.exchangeTimezoneName
      || (['US_ETF', 'US_STOCK'].includes(kind) ? 'America/New_York' : 'Europe/Istanbul');
    const marketSessionOpenNow = !liveQuote ? false
      : quoteAgeMinutes !== null && quoteAgeMinutes <= 30 ? liveQuote.isRegularSessionNow === true
        : regularSessionOpenNow(sessionTimezone);
    const useQuotePrice = hasLiveQuote && liveQuote.isRegularSessionBar !== false
      && marketSessionOpenNow && quoteAgeMinutes !== null && quoteAgeMinutes <= 30;
    // Use a fresh in-session quote when available; otherwise keep the price
    // read from Midas. Historical series must not replace the holding's price:
    // they can be stale or adjusted differently (notably THF/TP2).
    const exchangeTraded = canUseIntraday;
    const defaultTimezone = ['US_ETF', 'US_STOCK'].includes(kind) ? 'America/New_York' : 'Europe/Istanbul';
    const marketTimezone = liveQuote?.exchangeTimezoneName || defaultTimezone;
    const marketToday = exchangeTraded
      ? marketDateInTimezone(marketTimezone) : marketDateInTimezone('Europe/Istanbul');
    // Hafta sonu piyasa kapalı: o gün yapılan Midas taramasındaki fiyat ile
    // son kapanış arasındaki küçük farklar "bugünkü hareket" sayılmaz. Bu fark
    // yalnızca taramayı yapan cihazda oluştuğu için PC ve telefon farklı
    // günlük kazanç gösteriyordu; hafta sonu her cihaz son işlem gününü gösterir.
    // Resmî tatillerde (Türkiye piyasası) de aynı: o günkü tarama farkı hareket sayılmaz.
    // ABD varlıkları için yalnızca hafta sonu kapalıdır; Türkiye tatilinde onlar işlem görür.
    const weekendToday = [0, 6].includes(new Date(`${marketToday}T12:00:00Z`).getUTCDay())
      || (marketTimezone === 'Europe/Istanbul' && isTurkishMarketClosed(marketToday));
    const snapshotPriceIsToday = position.midasStockSnapshot && !weekendToday
      && dateInTimezone(position.midasSnapshotCapturedAt, marketTimezone) === marketToday;
    const historyPriceIsToday = quoteIndex >= 0 && quoteDate === marketToday;
    // TEFAS bir fonun fiyatını yayımlamayı bıraktıysa (ör. THF 24.09'dan beri
    // ₺0,77'de donuk, Midas ₺2,70 gösteriyor) eski seri değerlemede kullanılmaz;
    // Midas'ın okunan fiyatı esas alınır ve günlük değişim 0 sayılır.
    const midasPriceKnown = position.midasStockSnapshot && Number.isFinite(position.price) && position.price > 0;
    const historyStale = !exchangeTraded && midasPriceKnown
      && isStalePriceDate(quoteDate, DB.meta?.lastDataDate || DB.calendar.at(-1));
    const frozen = FROZEN_FUND_CODES.has(position.code) && midasPriceKnown;
    // Geçmiş seride son gün(ler) eksikse (ör. Yahoo bir günün kapanışını boş verdi) elimizdeki
    // daha yeni fiyat kullanılır: son canlı kotasyon ya da işlem gününde yapılmış Midas taraması.
    // Eski kapanış, daha yeni bilinen fiyatın önüne geçmez.
    const tradingDay = (day) => Boolean(day) && ![0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())
      && !(marketTimezone === 'Europe/Istanbul' && isTurkishMarketClosed(day));
    // Tarama o borsanın seansı açılmadan yapıldıysa (ör. 14:16 TR = New York 06:16) gösterilen
    // fiyat önceki kapanıştır; o güne ait yeni fiyat sayılmaz.
    const scanMinutes = (() => {
      const at = Date.parse(position.midasSnapshotCapturedAt || '');
      if (!Number.isFinite(at)) return null;
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: marketTimezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).formatToParts(new Date(at)).map((part) => [part.type, part.value]));
      return Number(parts.hour) * 60 + Number(parts.minute);
    })();
    const sessionOpenMinutes = marketTimezone === 'America/New_York' ? 9 * 60 + 30 : 10 * 60;
    const snapshotDay = position.midasStockSnapshot && Number.isFinite(scanMinutes) && scanMinutes >= sessionOpenMinutes
      ? dateInTimezone(position.midasSnapshotCapturedAt, marketTimezone) : null;
    const newerCandidates = exchangeTraded ? [
      hasLiveQuote && liveQuote.isRegularSessionBar !== false && liveQuote.date && (!quoteDate || liveQuote.date > quoteDate)
        ? { date: liveQuote.date, at: quoteTimestamp || 0, price: liveQuote.price } : null,
      midasPriceKnown && tradingDay(snapshotDay) && (!quoteDate || snapshotDay > quoteDate)
        ? { date: snapshotDay, at: Date.parse(position.midasSnapshotCapturedAt) || 0, price: position.price } : null,
    ].filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at) : [];
    const newerThanHistory = newerCandidates.at(-1) || null;
    const price = frozen ? position.price
      : useQuotePrice ? liveQuote.price
      : historyStale ? position.price
      : historyPriceIsToday && Number.isFinite(priceFromHistory) ? priceFromHistory
        : snapshotPriceIsToday && Number.isFinite(position.price) && position.price > 0 ? position.price
        : newerThanHistory ? newerThanHistory.price
        : Number.isFinite(priceFromHistory) ? priceFromHistory
          : Number.isFinite(DB.byCode.get(position.code)?.price) ? DB.byCode.get(position.code).price
            : Number.isFinite(position.price) && position.price > 0 ? position.price : null;
    const avgCost = Number.isFinite(position.avgCost) && position.avgCost > 0
      ? position.avgCost : null;
    const fx = currencyFxToTRY(position.code, currency, latestIndex);
    const hasSitePrice = Number.isFinite(price) && Number.isFinite(fx);
    // ABD fon/hisselerinin kapanışı Türkiye takviminde çoğunlukla bir gün geridedir.
    // Her varlığı kendi son iki gerçek kapanışından hesapla; global TEFAS tarihiyle
    // birebir eşitlik aramak geçerli fiyatları yanlışlıkla eksik sayıyordu.
    const firstTrackedPoint = !hasLiveQuote && quoteIndex >= 0 && hist?.i === quoteIndex
      && Boolean(meta.startDate);
    const noDailyChange = NO_DAILY_CHANGE_CODES.has(position.code) || historyStale;
    // Kapanış saati varsaymak yerine, kotasyonun piyasa tarihini bugünkü piyasa
    // tarihiyle karşılaştır. Yeni tarihli kotasyon yoksa son fiyat değerlemede
    // kalır; önceki seansın günlük hareketi bugüne kopyalanmaz.
    const quoteIsFromCurrentMarketDate = hasLiveQuote && liveQuote.date === marketToday
      && liveQuote.isRegularSessionBar !== false;
    const useIntradayChange = quoteIsFromCurrentMarketDate
      && (quoteAgeMinutes !== null && quoteAgeMinutes <= 30 || snapshotPriceIsToday || historyPriceIsToday);
    const quoteStale = exchangeTraded && hasLiveQuote && marketSessionOpenNow
      && (quoteAgeMinutes === null || quoteAgeMinutes > 30);
    const quoteMissing = exchangeTraded && (!hasLiveQuote
      || marketSessionOpenNow && !quoteIsFromCurrentMarketDate);
    const quoteMissingReason = !hasLiveQuote
      ? 'piyasa kotasyonu alınmadı; son fiyat korunuyor'
      : 'seans açık ama bugünün kotasyonu henüz gelmedi';
    const dailyReferencePrice = useIntradayChange ? liveQuote.previousClose
      : snapshotPriceIsToday && !historyPriceIsToday && Number.isFinite(priceFromHistory) ? priceFromHistory
        : previousPrice;
    const dailyReferenceIndex = useIntradayChange
      ? Math.max(0, quoteIndex - 1)
      : snapshotPriceIsToday && !historyPriceIsToday ? quoteIndex : previousIndex;
    const previousFx = currencyFxToTRY(position.code, currency, dailyReferenceIndex);
    const hasPreviousPrice = !noDailyChange && hasSitePrice
      && (useIntradayChange || historyPriceIsToday && previousIndex >= 0
        || snapshotPriceIsToday && quoteIndex >= 0)
      && Number.isFinite(dailyReferencePrice) && dailyReferencePrice > 0
      && Number.isFinite(previousFx);
    // Bugün piyasa hareketi yoksa (hafta sonu, tatil, seans öncesi, TEFAS
    // fiyatı henüz yayımlanmadı) son işlem gününün kapanış hareketi gösterilir.
    // Seans açıkken bugünün kotasyonu gelmediyse eski hareket kullanılmaz.
    const lastClose = hasLiveQuote ? liveQuote.price : priceFromHistory;
    const lastPrevClose = hasLiveQuote ? liveQuote.previousClose : previousPrice;
    const lastSessionFx = currencyFxToTRY(position.code, currency, quoteIndex >= 0 ? quoteIndex : latestIndex);
    const lastSessionPrevFx = currencyFxToTRY(position.code, currency,
      hasLiveQuote ? Math.max(0, quoteIndex - 1) : previousIndex);
    // Midas'ın bugünkü fiyatı son kapanışla aynıysa bugün hareket olmamıştır.
    const noMoveToday = hasPreviousPrice && !useIntradayChange && !historyPriceIsToday
      && snapshotPriceIsToday && Math.abs(price - dailyReferencePrice) <= 1e-9 * Math.max(1, price);
    const useToday = hasPreviousPrice && !noMoveToday;
    const useLastSession = !noDailyChange && hasSitePrice && !useToday
      && !(exchangeTraded && marketSessionOpenNow)
      && Number.isFinite(lastClose) && lastClose > 0
      && Number.isFinite(lastPrevClose) && lastPrevClose > 0
      && Number.isFinite(lastSessionFx) && Number.isFinite(lastSessionPrevFx);
    const lastSessionDate = hasLiveQuote ? liveQuote.date : quoteDate;
    const dailyQuoteUnavailable = !hasSitePrice || (!useToday && !useLastSession);
    const calculatedDailyPLNative = noDailyChange ? 0
      : dailyQuoteUnavailable ? null
        : useToday ? units * (price - dailyReferencePrice)
          : units * (lastClose - lastPrevClose);
    const calculatedDailyPLTRY = noDailyChange ? 0
      : dailyQuoteUnavailable ? null
        : useToday ? units * (price * fx - dailyReferencePrice * previousFx)
          : units * (lastClose * lastSessionFx - lastPrevClose * lastSessionPrevFx);
    const calculatedDailyPct = noDailyChange ? 0
      : dailyQuoteUnavailable ? null
        : useToday ? (price / dailyReferencePrice - 1) * 100
          : (lastClose / lastPrevClose - 1) * 100;
    const dailyPLNative = calculatedDailyPLNative;
    const dailyPLTRY = calculatedDailyPLTRY;
    const dailyPct = calculatedDailyPct;
    // Temerrütteki fonda K/Z yok; donuk TEFAS fiyatlı diğer fonlarda Midas fiyatıyla hesaplanır.
    const totalPLNative = FROZEN_FUND_CODES.has(position.code) ? null
      : Number.isFinite(position.totalPL) ? position.totalPL
        : hasSitePrice && Number.isFinite(avgCost) ? units * (price - avgCost)
          : null;
    const totalPLTRY = Number.isFinite(totalPLNative) ? totalPLNative * fx : null;
    const totalPct = FROZEN_FUND_CODES.has(position.code) ? null
      : Number.isFinite(position.totalPct) ? position.totalPct
        : hasSitePrice && Number.isFinite(avgCost) && avgCost > 0 ? ((price / avgCost) - 1) * 100
          : null;
    const dailyUnitPriceNowTRY = hasSitePrice ? price * fx : null;
    const dailyUnitPricePrevTRY = noDailyChange ? dailyUnitPriceNowTRY
      : useToday ? dailyReferencePrice * previousFx
        : useLastSession ? dailyUnitPriceNowTRY - (lastClose * lastSessionFx - lastPrevClose * lastSessionPrevFx)
          : firstTrackedPoint ? price * fx : null;
    const marketValuePrevTRY = Number.isFinite(dailyUnitPricePrevTRY)
      ? noDailyChange ? units * dailyUnitPriceNowTRY : units * dailyUnitPricePrevTRY : null;
    return {
      ...position,
      price,
      units,
      avgCost,
      dailyPLTRY,
      dailyPLNative,
      dailyPct,
      dailyUnitPriceNowTRY,
      dailyUnitPricePrevTRY,
      totalPLTRY,
      totalPLNative,
      totalPct,
      marketValueTRY: hasSitePrice ? units * price * fx : null,
      marketValuePrevTRY,
      siteDataAvailable: hasSitePrice,
      quoteDate: [hasLiveQuote ? liveQuote.date : null, quoteDate, newerThanHistory?.date]
        .filter(Boolean).sort().at(-1) || null,
      priceNewerThanHistory: Boolean(newerThanHistory) && !useQuotePrice && !historyPriceIsToday && !snapshotPriceIsToday,
      quoteSource: hasLiveQuote ? liveQuote.source : 'site',
      quoteMissing,
      quoteMissingReason,
      quoteStale,
      quoteAgeMinutes,
      noDailyChange,
      priceFromMidasBecauseStale: historyStale,
      frozen: FROZEN_FUND_CODES.has(position.code),
      dailyFromLastSession: useLastSession ? lastSessionDate || true : null,
    };
  });
}

/** Compute the daily mark-to-market using market prices and same-day fills. */
export function applyDailyMarketTransactions(positions, transactions, date, { positionsComplete = false, openingRows = null, windowStart = null } = {}) {
  // Hafta sonu/tatilde verilen fon emirleri bir sonraki işlem gününün fiyatından gerçekleşir:
  // önceki işlem gününden sonraki (bugünden önceki) işlemler de bugünün işlemi sayılır.
  // Kripto 7/24 işlem gördüğü için kriptoda yalnızca bugünün işlemleri sayılır.
  const cryptoCodes = new Set((positions || []).filter((row) => row.midasCryptoSnapshot).map((row) => row.code));
  const inWindow = (tx) => {
    const day = String(tx.date || '').slice(0, 10);
    if (day === date) return true;
    const code = String(tx.code || '').trim().toLocaleUpperCase('tr');
    return Boolean(windowStart) && day > windowStart && day < date && !cryptoCodes.has(code);
  };
  const byCode = new Map((transactions || []).filter((tx) => tx.source === 'midas'
    && inWindow(tx) && tx.code)
    .reduce((groups, tx) => {
      const code = String(tx.code).trim().toLocaleUpperCase('tr');
      if (!groups.has(code)) groups.set(code, []);
      groups.get(code).push(tx);
      return groups;
    }, new Map()));
  const missingCodes = [];
  const adjustedRows = (positions || []).map((row) => {
    const fills = byCode.get(row.code) || [];
    byCode.delete(row.code);
    if (row.noDailyChange) return row;
    if (!fills.length) {
      // Bugünkü işlem kaydı yok ama Midas adedi gün başına göre artmış: yeni adetler bugün
      // alınmıştır; günlük kazançları alış maliyetinden (Midas maliyet artışı) hesaplanır.
      // Gün başında hiç olmayan (bugün ilk kez alınan) varlık: açılış adedi 0, maliyeti 0. Yoksa
      // dünkü kapanıştan bugüne bütün hareketi kazanç sayılıyordu (Aralık 2026, AKSA).
      const open = openingRows?.[row.code]
        || (openingRows && !row.midasCryptoSnapshot ? { units: 0, midasCost: 0 } : null);
      const now = row.dailyUnitPriceNowTRY;
      const prev = row.dailyUnitPricePrevTRY;
      const purchasePL = Number.isFinite(row.purchasePLTRY) ? row.purchasePLTRY : row.totalPLTRY;
      if (!open || !(row.units > open.units + 1e-9) || !Number.isFinite(open.midasCost)
        || !Number.isFinite(now) || !Number.isFinite(prev) || !Number.isFinite(purchasePL)
        || !Number.isFinite(row.marketValueTRY)) return row;
      const newUnits = row.units - open.units;
      const newCost = (row.marketValueTRY - purchasePL) - open.midasCost;
      if (!(newCost > 0)) return row;
      const dailyPLTRY = open.units * (now - prev) + (newUnits * now - newCost);
      const openingValueTRY = open.units * prev + newCost;
      const fxNow = Number(row.price) > 0 ? now / Number(row.price) : 1;
      return {
        ...row,
        dailyPLTRY,
        dailyPLNative: fxNow > 0 ? dailyPLTRY / fxNow : dailyPLTRY,
        dailyPct: openingValueTRY > 0 ? dailyPLTRY / openingValueTRY * 100 : null,
        marketValuePrevTRY: openingValueTRY,
        dailyOpeningUnits: open.units,
        dailyBoughtToday: newUnits,
      };
    }
    const previousUnitTRY = row.dailyUnitPricePrevTRY;
    const currentUnitTRY = row.dailyUnitPriceNowTRY;
    const currentUnits = Number(row.units) || 0;
    const bought = fills.filter((tx) => tx.type === 'AL').reduce((sum, tx) => sum + Number(tx.units || 0), 0);
    const sold = fills.filter((tx) => tx.type === 'SAT').reduce((sum, tx) => sum + Number(tx.units || 0), 0);
    const openingUnits = currentUnits - bought + sold;
    const rowIssues = [];
    if (!Number.isFinite(previousUnitTRY)) rowIssues.push(`${row.code} (önceki kapanış fiyatı yok)`);
    if (openingUnits < -1e-6) {
      const formatUnits = (value) => value.toLocaleString('tr-TR', { maximumFractionDigits: 6 });
      rowIssues.push(`${row.code} (Midas adedi ${formatUnits(currentUnits)}, bugünkü net alım ${formatUnits(bought - sold)}; açılış adedi negatif)`);
    }
    if (currentUnits > 1e-8 && !Number.isFinite(currentUnitTRY)) rowIssues.push(`${row.code} (güncel fiyat yok)`);
    if (rowIssues.length) {
      missingCodes.push(...rowIssues);
      return { ...row, dailyPLTRY: null, dailyPLNative: null, dailyPct: null, marketValuePrevTRY: null };
    }
    let adjustmentTRY = 0;
    let validFills = true;
    for (const tx of fills) {
      const units = Number(tx.units);
      const price = Number(tx.price);
      if (!(units > 0) || !(price > 0)) { validFills = false; break; }
      const tradeIndex = Math.max(0, indexForDate(String(tx.date).slice(0, 10)));
      const tradeFx = transactionFxToTRY(row.code, tx,
        row.currency || DB.byCode.get(row.code)?.currency || 'TRY', tradeIndex,
        previousUnitTRY, row.kind);
      if (!Number.isFinite(tradeFx)) { validFills = false; break; }
      const tradeValueTRY = price * tradeFx;
      adjustmentTRY += tx.type === 'SAT'
        ? units * (tradeValueTRY - previousUnitTRY)
        : units * (previousUnitTRY - tradeValueTRY);
      adjustmentTRY -= (Number(tx.fee) || 0) * tradeFx;
    }
    if (!validFills) {
      missingCodes.push(`${row.code} (işlem fiyatı dönüştürülemedi)`);
      return { ...row, dailyPLTRY: null, dailyPLNative: null, dailyPct: null, marketValuePrevTRY: null };
    }
    const dailyPLTRY = (currentUnits > 0 ? currentUnits * (currentUnitTRY - previousUnitTRY) : 0)
      + adjustmentTRY;
    const openingValueTRY = Math.max(0, openingUnits) * previousUnitTRY;
    const currentFx = Number.isFinite(currentUnitTRY) && Number(row.price) > 0
      ? currentUnitTRY / Number(row.price) : 1;
    return {
      ...row,
      dailyPLTRY,
      dailyPLNative: currentFx > 0 ? dailyPLTRY / currentFx : dailyPLTRY,
      dailyPct: openingValueTRY > 0 ? dailyPLTRY / openingValueTRY * 100 : null,
      marketValuePrevTRY: openingValueTRY,
      dailyOpeningUnits: Math.max(0, openingUnits),
      dailyTransactionsApplied: true,
    };
  });

  const closedRows = [];
  if (positionsComplete) {
    for (const [code, fills] of byCode) {
      const meta = DB.byCode.get(code) || {};
      if (NO_DAILY_CHANGE_CODES.has(code)) continue;
      const currency = meta.currency || fills.find((tx) => tx.currency)?.currency || 'TRY';
      const previousUnitTRY = previousMarketUnitTRY(code, date, currency);
      const bought = fills.filter((tx) => tx.type === 'AL').reduce((sum, tx) => sum + Number(tx.units || 0), 0);
      const sold = fills.filter((tx) => tx.type === 'SAT').reduce((sum, tx) => sum + Number(tx.units || 0), 0);
      const openingUnits = sold - bought;
      if (!Number.isFinite(previousUnitTRY) || openingUnits < -1e-6) {
        missingCodes.push(`${code} (günlük referans fiyatı yok)`);
        continue;
      }
      let adjustmentTRY = 0;
      let validFills = true;
      for (const tx of fills) {
        const units = Number(tx.units);
        const price = Number(tx.price);
        if (!(units > 0) || !(price > 0)) { validFills = false; break; }
        const tradeIndex = Math.max(0, indexForDate(String(tx.date).slice(0, 10)));
        const tradeFx = transactionFxToTRY(code, tx, currency, tradeIndex, previousUnitTRY, meta.kind);
        if (!Number.isFinite(tradeFx)) { validFills = false; break; }
        const tradeValueTRY = price * tradeFx;
        adjustmentTRY += tx.type === 'SAT'
          ? units * (tradeValueTRY - previousUnitTRY)
          : units * (previousUnitTRY - tradeValueTRY);
        adjustmentTRY -= (Number(tx.fee) || 0) * tradeFx;
      }
      if (!validFills) {
        missingCodes.push(`${code} (işlem fiyatı dönüştürülemedi)`);
        continue;
      }
      closedRows.push({
        code, dailyPLTRY: adjustmentTRY, marketValuePrevTRY: Math.max(0, openingUnits) * previousUnitTRY,
        dailyTransactionsApplied: true, closedToday: true,
      });
    }
  } else {
    missingCodes.push(...[...byCode.keys()].map((code) => `${code} (pozisyon görüntüsü eksik)`));
  }

  const allRows = [...adjustedRows, ...closedRows];
  const valuedRows = allRows.filter((row) => Number.isFinite(row.dailyPLTRY));
  return {
    rows: adjustedRows,
    closedRows,
    total: valuedRows.length ? valuedRows.reduce((sum, row) => sum + row.dailyPLTRY, 0) : null,
    base: valuedRows.reduce((sum, row) => sum + (Number.isFinite(row.marketValuePrevTRY) ? row.marketValuePrevTRY : 0), 0),
    valuedCount: valuedRows.length,
    missingCodes,
  };
}
