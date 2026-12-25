/* Aylık raporda varlıkların aya katkısı ve ay içi fiyat değişimi.

   Katkı = ay sonu değeri − ay başı değeri − alış bedelleri + satış gelirleri (komisyon ve kesilen stopaj dahil).
   Ay içinde alınan ve tamamen satılan varlıklar da sayılır; temettü sayılmaz (değer köprüsünde ayrı satırdır).

   Ay sonu fotoğrafı ayın son Midas okumasında çekilir ve ayın son gününden eski olabilir (Kasım 2026: fotoğraf
   23.11, ay başı değeri 30.11). Adetler aradaki emirlerle, fiyatlar fiyat geçmişiyle dönemin gününe taşınır. */

import { cachedHistory, currencyForCode, exactPriceAtIndex, fxToTRY, indexForDate, usdTryAtIndex } from './data.js';
import { FROZEN_FUND_CODES } from './asset-groups.js';
import { tradeCash, tradedAfter } from './scan-rebuild.js';

// Bayram haftasında da son fiyat bulunsun, yayımlanması bırakılmış eski bir fiyat kullanılmasın.
const PRICE_LOOKBACK = 7;

/** Varlığın o günkü birim fiyatı (TL); o gün ya da hemen öncesinde fiyat yoksa null. */
export function unitPriceOn(code, date) {
  const history = cachedHistory(code);
  const day = indexForDate(date);
  for (let i = day; history && i >= 0 && i > day - PRICE_LOOKBACK; i -= 1) {
    const price = exactPriceAtIndex(history, i);
    if (price > 0) {
      const fx = fxToTRY(code, day);
      return fx > 0 ? price * fx : null;
    }
  }
  return null;
}

const rowsByCode = (snap) => new Map((snap?.rows || []).filter((row) => row.group !== 'Tahvil').map((row) => [row.code, row]));
const signed = (trade) => (trade.type === 'SAT' ? -trade.units : trade.units);
const isAfter = (trade, snap) => (snap.scanAt ? tradedAfter(trade, snap.scanAt) : trade.date > snap.date);

/** Fotoğraftaki adedin, emirlerle `date` gününün sonuna taşınmış hâli. */
function unitsOn(snap, row, trades, date) {
  const units = trades.reduce((sum, trade) => {
    const after = isAfter(trade, snap);
    if (after && trade.date <= date) return sum + signed(trade);
    return !after && trade.date > date ? sum - signed(trade) : sum;
  }, Number(row?.units) || 0);
  return units > 1e-9 ? units : 0;
}

/** Fotoğraf o günün değilse fiyat geçmişten alınır; geçmişte yoksa fotoğraftaki fiyat kalır (stale: true). */
function priceOn(snap, row, code, date, priceAt) {
  const own = row?.unitTRY > 0 ? row.unitTRY : null;
  if (own && snap.date === date) return { price: own };
  const price = priceAt(code, date);
  return price > 0 ? { price } : { price: own, stale: Boolean(own) };
}

/**
 * Önceki ve bu ayın fotoğrafından, `from` gününün sonundan `to` gününün sonuna varlıkların katkısı (kod → sonuç).
 * trades: Midas emirleri. priceAt(code, date): o günkü TL birim fiyat ya da null.
 * Sonuç: { contribution, monthPct, returnPct, closed, stale }. monthPct ay boyunca tutulan varlığın fiyat değişimidir,
 * ay içinde alınanda null'dır; returnPct o varlıkta yatırılan paraya göre kazançtır.
 */
export function monthMovers({ start, end, from, to, trades = [], priceAt = unitPriceOn }) {
  const out = new Map();
  if (!start || !end || !from || !to) return out;
  const startRows = rowsByCode(start);
  const endRows = rowsByCode(end);
  const byCode = new Map();
  for (const trade of trades) {
    if (!trade?.code || !(trade.units > 0) || !(trade.price > 0) || !['AL', 'SAT'].includes(trade.type)) continue;
    if (!byCode.has(trade.code)) byCode.set(trade.code, []);
    byCode.get(trade.code).push(trade);
  }
  for (const code of new Set([...startRows.keys(), ...endRows.keys(), ...byCode.keys()])) {
    if (FROZEN_FUND_CODES.has(code)) continue;
    const list = byCode.get(code) || [];
    const startUnits = unitsOn(start, startRows.get(code), list, from);
    const endUnits = unitsOn(end, endRows.get(code), list, to);
    const inside = list.filter((trade) => trade.date > from && trade.date <= to);
    if (!startUnits && !endUnits && !inside.length) continue;
    const first = startUnits ? priceOn(start, startRows.get(code), code, from, priceAt) : {};
    const last = endUnits ? priceOn(end, endRows.get(code), code, to, priceAt) : {};
    let cash = 0;
    let bought = 0;
    for (const trade of inside) {
      const usd = (trade.currency || currencyForCode(code)) === 'USD';
      const amount = tradeCash({ ...trade, fx: 1 }) * (usd ? usdTryAtIndex(indexForDate(trade.date)) ?? NaN : 1);
      cash += amount;
      if (trade.type === 'AL') bought -= amount;
    }
    // Emirlerle açıklanamayan adet (okunmamış emir) kâr ya da zarar sayılmaz.
    const gap = endUnits - startUnits - inside.reduce((sum, trade) => sum + signed(trade), 0);
    const unknown = Math.abs(gap) > Math.max(1e-6, Math.max(startUnits, endUnits) * 1e-9)
      ? gap * ((gap > 0 ? last.price ?? first.price : first.price ?? last.price) ?? NaN) : 0;
    const startValue = startUnits ? startUnits * (first.price ?? NaN) : 0;
    const value = (endUnits ? endUnits * (last.price ?? NaN) : 0) - startValue + cash - unknown;
    const contribution = Number.isFinite(value) ? value : null;
    const invested = startValue + bought;
    out.set(code, {
      contribution,
      monthPct: startUnits && endUnits && first.price > 0 && last.price > 0 ? (last.price / first.price - 1) * 100 : null,
      returnPct: contribution !== null && invested > 0 ? contribution / invested * 100 : null,
      closed: !endUnits,
      stale: Boolean(first.stale || last.stale),
    });
  }
  return out;
}

/** Raporun fiyat geçmişine ihtiyaç duyduğu kodlar: iki fotoğraftaki varlıklar ve ilk fotoğraftan sonra işlem görenler. */
export function moverCodes({ start, end, trades = [] }) {
  if (!start || !end) return [];
  const traded = trades.filter((trade) => trade.date >= start.date && trade.date <= end.date).map((trade) => trade.code);
  return [...new Set([...rowsByCode(start).keys(), ...rowsByCode(end).keys(), ...traded])].filter((code) => code && !FROZEN_FUND_CODES.has(code));
}
