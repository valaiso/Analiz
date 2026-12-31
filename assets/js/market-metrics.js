/* Pozisyonların site fiyatlarıyla günlük ve toplam kâr/zararı (addSiteMarketMetrics), seans saatleri
   ve bunların kullandığı piyasa yardımcıları (saat dilimine göre gün, USD/TL kuru, donuk fiyat).
   asset-groups.js bunları kullanır ve dışa aktarır; diğer modüller asset-groups.js üzerinden içe aktarır. */

import { isTurkishMarketClosed } from './holidays.js';
import { DB, cachedHistory, exactPriceAtIndex, indexForDate, lastIndex, usdTryAtIndex } from './data.js';
import { getMidasAccountSnapshot, trackingStart, trackingBaseline, setTrackingBaseline, sinceStartLedger } from './store.js';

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

export function marketDateInTimezone(timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function dateInTimezone(value, timeZone) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function currencyFxToTRY(code, currency, index) {
  if (currency !== 'USD') return 1;
  let cursor = Number.isFinite(index) ? Math.min(index, lastIndex()) : lastIndex();
  while (cursor >= 0) {
    const rate = usdTryAtIndex(cursor);
    if (Number.isFinite(rate) && rate > 0) return rate;
    cursor -= 1;
  }
  return null;
}

const STALE_PRICE_DAYS = 5;

/** Fiyat tarihi en son veri gününden 5 günden eskiyse (veya hiç yoksa) donuk sayılır. */
function isStalePriceDate(priceDate, latestDate) {
  if (!latestDate) return false;
  if (!priceDate) return true;
  return (Date.parse(`${latestDate}T00:00:00Z`) - Date.parse(`${priceDate}T00:00:00Z`)) / 86400000 > STALE_PRICE_DAYS;
}

/** İstanbul'da bugünün tarihi (YYYY-AA-GG). */
function istanbulToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
}

/**
 * Kartlardaki "Toplam" K/Z takip başlangıcından ölçülür: başlangıç günü elde olan adetlerin
 * maliyeti o günkü değeridir; sonradan alınan adetler Midas alış maliyetiyle sayılır.
 * totalPLTRY / totalPct TL'dir (dolar varlıkta kur etkisi dahil); kartta gösterilen totalPLNative /
 * totalPctNative varlığın kendi para birimiyledir (dolar varlıkta başlangıç kuruyla dolar maliyeti).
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
    if (row.frozen || !Number.isFinite(row.totalPLTRY) || !Number.isFinite(row.marketValueTRY) || !(row.units > 0)) return row;
    const entry = ledger[row.code];
    const entryMatches = Boolean(entry) && Number.isFinite(entry.cost)
      && Math.abs(entry.units - row.units) <= Math.max(1e-6, row.units * 1e-6);
    const usd = row.currency === 'USD';
    if (!b) {
      // Başlangıçtan sonra ilk kez alınan varlık: K/Z zaten alış maliyetinden. Dolar varlıkta TL kârı kur farkını
      // da içermeli: maliyet, defterdeki alış günü kuruyla (dolar kârı bugünkü kurla çevrilirse kur farkı kaybolur).
      // Kartın dolar tutarı ve yüzdesi değişmez.
      if (!entryMatches || !(entry.cost > 0)) return row;
      if (!usd) {
        // Midas ortalama maliyeti kuruşa yuvarlar (ör. 20,1625 → 20,16); fark yalnızca bu yuvarlamaysa defterdeki gerçek
        // alış tutarı kullanılır. Daha büyük fark, emirlerin eksik okunduğunu gösterir: Midas maliyeti kalır.
        if (!(Math.abs(entry.cost / row.units - row.avgCost) <= 0.005 + 1e-9)) return row;
        const totalPL = Math.round((row.marketValueTRY - entry.cost) * 100) / 100 + 0;
        const share = totalPL / entry.cost * 100;
        return { ...row, totalPLTRY: totalPL, totalPLNative: totalPL, totalPct: share, totalPctNative: share, purchasePLTRY: row.totalPLTRY };
      }
      const totalPLTRY = Math.round((row.marketValueTRY - entry.cost) * 100) / 100 + 0;
      return {
        ...row, totalPLTRY, totalPct: totalPLTRY / entry.cost * 100, totalPctNative: row.totalPct, purchasePLTRY: row.totalPLTRY,
      };
    }
    // Başlangıç günü kuru: başlangıç değeri (TL) dolar varlıkta bununla dolara çevrilir.
    const startFx = usd ? currencyFxToTRY(row.code, 'USD', indexForDate(start)) : 1;
    let cost;
    let costNative = null;
    if (entryMatches) {
      // Satış/alım sonrası: başlangıç değerinden yürüyen maliyet (satılan adetlerin kârı gerçekleşene geçti).
      cost = entry.cost;
      costNative = usd ? (Number.isFinite(entry.costNative) ? entry.costNative : null) : cost;
    } else {
      const midasCostNow = row.marketValueTRY - row.totalPLTRY;
      const keptUnits = Math.min(row.units, b.units);
      const newUnits = row.units - keptUnits;
      // Sonradan alınan adetler kendi alış fiyatıyla: Midas toplam maliyetindeki artış. (Ortalama
      // maliyet eski ucuz alışları da içerdiği için yeni adetleri olduğundan ucuz gösteriyordu.)
      const newCost = newUnits <= 0 ? 0
        : Number.isFinite(b.midasCost) && midasCostNow - b.midasCost > 0 ? midasCostNow - b.midasCost
          : newUnits * (midasCostNow / row.units);
      cost = keptUnits * b.unitTRY + newCost;
      if (!usd) costNative = cost;
      else if (Number.isFinite(startFx) && startFx > 0 && row.price > 0 && Number.isFinite(row.totalPLNative)) {
        // Aynı hesap dolarla: Midas maliyeti (adet × ortalama maliyet) ve başlangıç değeri başlangıç kuruyla.
        const midasCostNowNative = row.units * row.price - row.totalPLNative;
        const newCostNative = newUnits <= 0 ? 0
          : Number.isFinite(b.midasCost) && midasCostNowNative - b.midasCost / startFx > 0 ? midasCostNowNative - b.midasCost / startFx
            : newUnits * (midasCostNowNative / row.units);
        costNative = keptUnits * b.unitTRY / startFx + newCostNative;
      }
    }
    const totalPLTRY = Math.round((row.marketValueTRY - cost) * 100) / 100 + 0; // −0,00 yerine 0
    // Kartta varlığın kendi para birimiyle: dolar varlıkta 3 Kasım'dan beri dolar kârı (kur etkisi
    // hariç; TL tutarı ve grup toplamları kur etkisini içerir). Dolar maliyeti bilinmiyorsa TL kârı
    // bugünkü kurla çevrilir.
    const fxNative = row.price > 0 ? row.marketValueTRY / (row.units * row.price) : null;
    const totalPLNative = Number.isFinite(costNative) && row.price > 0
      ? (usd ? row.units * row.price - costNative : totalPLTRY)
      : Number.isFinite(fxNative) && fxNative > 0 ? totalPLTRY / fxNative : row.totalPLNative;
    const totalPct = cost > 0 ? totalPLTRY / cost * 100 : null;
    return {
      ...row,
      totalPLTRY,
      totalPLNative,
      totalPct,
      // Kartta gösterilen yüzde: varlığın kendi para birimiyle (TL varlıkta totalPct ile aynı).
      totalPctNative: Number.isFinite(costNative) && costNative > 0 ? totalPLNative / costNative * 100 : totalPct,
      // Başlangıçtan beri birim maliyet (varlığın para birimiyle): kartın alt satırında gösterilir.
      sinceStartUnitCost: Number.isFinite(costNative) && costNative > 0 ? costNative / row.units : null,
      totalSinceTrackingStart: true,
      sinceStartDate: start,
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

/**
 * Fiyatı önceki kapanışla aynı olan varlık, aynı borsadaki bir başkası bugün hareket ettiyse bugün 0 değişmiştir.
 * Hiçbiri hareket etmediyse hepsi son seansın değişimini gösterir; ikisi karışırsa dünkü kayıp bugüne de yazılır.
 */
function computeSiteMarketMetrics(positions) {
  const rows = measurePositions(positions);
  const moved = new Set(rows.map((row) => row.movedMarket).filter(Boolean));
  return moved.size && rows.some((row) => row.unmovedMarket && moved.has(row.unmovedMarket))
    ? measurePositions(positions, moved) : rows;
}

/** Midas'ın açık sembollerini site fiyat geçmişi ve yerel işlem adetleriyle birleştir. */
function measurePositions(positions, movedMarkets = new Set()) {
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
    // Use a fresh in-session quote when it is newer than the Midas read; otherwise keep the price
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
    // Yahoo, Borsa İstanbul fiyatını ~15 dakika geriden verir: Midas o kotasyondan sonra okutulduysa Midas'ın fiyatı
    // daha yenidir (Aralık 2026: sabah alınan hisse, alıştan önceki fiyatla zararda görünüyordu). Kotasyon taramadan
    // yeniyse, seans kapandıktan sonra da kotasyon kullanılır.
    const snapshotIsNewer = snapshotPriceIsToday && midasPriceKnown && Number.isFinite(quoteTimestamp)
      && Date.parse(position.midasSnapshotCapturedAt) > quoteTimestamp;
    const quoteBeatsSnapshot = hasLiveQuote && liveQuote.isRegularSessionBar !== false && liveQuote.date === marketToday
      && Number.isFinite(quoteTimestamp) && !snapshotIsNewer;
    const price = frozen ? position.price
      : useQuotePrice && !snapshotIsNewer ? liveQuote.price
      : historyStale ? position.price
      : historyPriceIsToday && Number.isFinite(priceFromHistory) ? priceFromHistory
        : snapshotPriceIsToday && Number.isFinite(position.price) && position.price > 0
          ? (quoteBeatsSnapshot ? liveQuote.price : position.price)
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
    const useToday = hasPreviousPrice && (!noMoveToday || (exchangeTraded && movedMarkets.has(marketTimezone)));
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
      movedMarket: exchangeTraded && hasPreviousPrice && !noMoveToday ? marketTimezone : null,
      unmovedMarket: exchangeTraded && noMoveToday ? marketTimezone : null,
    };
  });
}
