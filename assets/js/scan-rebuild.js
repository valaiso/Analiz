/* Geç okutulan Midas taraması: aradaki günlerin düzeltmesi.

   İki tarama arasındaki günlerin kayıtlı değeri eski taramanın adet ve nakdiyle yazılır
   (yalnızca fiyatlar güncel). Yeni tarama gelince aradaki alış/satışlar, para hareketleri
   ve temettüler kendi günlerinden itibaren bu değerlere eklenir: 10 Aralık'ta okutulup
   15 Aralık'ta işlem yapılan, 30 Aralık'ta yeniden okutulan hesapta işlemin etkisi
   15–29 Aralık günlerine o günlerin kapanış fiyatlarıyla yazılır.

   Pencere: bir hesabın (yatırım / kripto) iki taraması arası. Pencereler, taramada okunan
   emirler ve düzeltilmemiş günlük değerler hesapta saklanır (store.js → scanRebuild); her
   çalışmada düzeltme baştan hesaplanır. Böylece sonradan onaylanan para girişi, girilen
   temettü ya da silinen kayıt da aradaki günlere yansır. */

import {
  tradingDateFor, scanRebuild, pendingCashflow, midasBaselineState, valueHistory, cashflows, dividends,
  allTransactions, applyScanCorrections,
} from './store.js';
import { loadHistories, cachedHistory, exactPriceAtIndex, priceAtIndex, indexForDate, fxToTRY, usdTryAtIndex, currencyForCode } from './data.js';

const TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** ISO zamanının İstanbul günü (Türkiye yıl boyu UTC+3). */
export function istanbulDay(iso) {
  const time = Date.parse(iso || '');
  return Number.isFinite(time) ? new Date(time + 3 * 3600000).toISOString().slice(0, 10) : null;
}

/** Taramanın işlem günü: hafta sonu taraması Cuma sayılır (değer kaydı da Cuma'ya yazılır). */
const scanTradingDay = (iso) => {
  const day = istanbulDay(iso);
  return day ? tradingDateFor(day) : null;
};

/**
 * Emir taramadan sonra mı gerçekleşti? Emir saati İstanbul saatidir. Tarama günündeki
 * saatsiz emir taramaya dahil sayılır (aynı gün içinde sırası bilinemez).
 */
export function tradedAfter(trade, scanAt) {
  const scanMs = Date.parse(scanAt || '');
  if (!Number.isFinite(scanMs) || !trade?.date) return false;
  const scanDay = istanbulDay(scanAt);
  if (trade.date !== scanDay) return trade.date > scanDay;
  const m = String(trade.time || '').match(TIME);
  if (!m) return false;
  return Date.parse(`${trade.date}T${m[1].padStart(2, '0')}:${m[2]}:${m[3] || '00'}+03:00`) > scanMs;
}

/**
 * Önceki ve yeni taramanın anahtarlarından ("yatırımZamanı|kriptoZamanı") değişen hesapların
 * pencereleri. Önceki taraması olmayan hesap (ilk kez okunan kripto) pencere açmaz.
 */
export function accountWindows(previousKey, currentKey) {
  const [prevStock = '', prevCrypto = ''] = String(previousKey || '').split('|');
  const [curStock = '', curCrypto = ''] = String(currentKey || '').split('|');
  const windows = [];
  const add = (account, from, to) => {
    if (!from || !to || from === to) return;
    if (!(Date.parse(to) > Date.parse(from))) return;
    windows.push({ account, from, to });
  };
  add('stock', prevStock, curStock);
  add('crypto', prevCrypto, curCrypto);
  return windows;
}

/** Pencerenin içinde (iki tarama günü arasında) en az bir takvim günü var mı? */
export function hasInteriorDays(window) {
  const fromDay = scanTradingDay(window.from);
  const toDay = scanTradingDay(window.to);
  if (!fromDay || !toDay) return false;
  const next = new Date(`${fromDay}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10) < toDay;
}

/** Emrin nakde etkisi (TL): alış nakdi azaltır, satış artırır. trade.fx: işlem günündeki kur. */
export function tradeCash(trade) {
  const fx = Number(trade.fx) || 1;
  const gross = trade.units * trade.price * fx;
  const fee = (Number(trade.fee) || 0) * fx;
  const tax = (Number(trade.withholdingTax) || 0) * fx;
  return trade.type === 'SAT' ? gross - fee - tax : -(gross + fee);
}

const byTime = (a, b) => {
  if (a.date !== b.date) return a.date.localeCompare(b.date);
  const sec = (t) => {
    const m = String(t.time || '').match(TIME);
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0) : -1;
  };
  return sec(a) - sec(b);
};

/** Pencereye düşen emirler: hesabın önceki taramasından sonra, yeni tarama gününden önce. */
function windowTrades(window, trades, untilDay) {
  return trades.filter((t) => t.account === window.account && t.date <= untilDay && tradedAfter(t, window.from))
    .sort(byTime);
}

/**
 * Bir pencerenin aradaki günlere ekleyeceği tutarlar (gün → TL).
 * @param window    { account: 'stock'|'crypto', from, to } (ISO tarama zamanları)
 * @param days      değer kaydı olan günler
 * @param trades    taramada okunan emirler ({ date, time, code, type, units, price, fee, withholdingTax, account, fx })
 * @param events    yatırım hesabının nakdine giren (+) / çıkan (−) tutarlar: para hareketleri ve temettüler
 * @param priceTRY  (kod, gün) → o günün kapanış birim fiyatı (TL) ya da null
 */
export function windowCorrections(window, days, trades, events, priceTRY) {
  const fromDay = scanTradingDay(window.from);
  const toDay = scanTradingDay(window.to);
  if (!fromDay || !toDay) return {};
  const inside = (days || []).filter((day) => day > fromDay && day < toDay);
  if (!inside.length) return {};
  const own = windowTrades(window, trades, inside.at(-1));
  // Nakit yatırım hesabındadır: para hareketi ve temettü yatırım hesabı penceresiyle eklenir.
  const cash = window.account === 'stock'
    ? (events || []).filter((e) => e.date > fromDay && e.date < toDay && Number.isFinite(e.amount)) : [];
  const out = {};
  for (const day of inside) {
    let delta = 0;
    for (const t of own) {
      if (t.date > day) break;
      const unit = priceTRY(t.code, day) ?? t.price * (Number(t.fx) || 1);
      delta += (t.type === 'SAT' ? -1 : 1) * t.units * unit + tradeCash(t);
    }
    for (const e of cash) if (e.date <= day) delta += e.amount;
    out[day] = delta;
  }
  return out;
}

/**
 * Para hareketinin tarihi için öneri. Yatırma: aradaki alımlara önceki taramanın nakdinin
 * yetmediği ilk gün (para en geç o gün gelmiş olmalı). Çekme: nakdin çekilen tutarı ilk
 * karşıladığı gün. Bilinemiyorsa tarama günü.
 * @returns {{ date, reason: 'alim'|'satis'|null }}
 */
export function suggestFlowDate({ amount, cash, trades, toDay }) {
  if (!Number.isFinite(cash) || !Number.isFinite(amount) || !amount) return { date: toDay, reason: null };
  const tolerance = Math.max(1, Math.abs(amount) * 0.01);
  let balance = cash;
  const ordered = [...(trades || [])].filter((t) => t.date <= toDay).sort(byTime);
  if (amount > 0) {
    for (const t of ordered) {
      balance += tradeCash(t);
      if (balance < -tolerance) return { date: t.date, reason: 'alim' };
    }
    return { date: toDay, reason: null };
  }
  const need = -amount;
  if (balance >= need - tolerance) return { date: toDay, reason: null };
  for (const t of ordered) {
    balance += tradeCash(t);
    if (balance >= need - tolerance) return { date: t.date, reason: 'satis' };
  }
  return { date: toDay, reason: null };
}

/** Taramadaki nakit: Midas toplamı − pozisyonların değeri (kripto hesabının nakdi sayılmaz). */
export function baselineCash(baseline) {
  if (!baseline || !Number.isFinite(baseline.total)) return null;
  let positions = 0;
  for (const [code, units] of Object.entries(baseline.units || {})) {
    const unit = baseline.unitTRY?.[code];
    if (Number.isFinite(units) && Number.isFinite(unit)) positions += units * unit;
  }
  return baseline.total - positions;
}

/* --------------------------------------------------------- sitede çalıştırma */

/** İşlem günündeki kur (TL karşılığı); kur o gün yoksa önceki günlere bakılır. */
function tradeFx(trade) {
  const currency = trade.currency === 'USD' || trade.currency === 'TRY' ? trade.currency : currencyForCode(trade.code);
  if (currency !== 'USD') return 1;
  let idx = indexForDate(trade.date);
  for (let back = 0; idx >= 0 && back < 10; back += 1, idx -= 1) {
    const rate = usdTryAtIndex(idx);
    if (rate > 0) return rate;
  }
  return null;
}

function pricedTrades(trades) {
  return trades.map((t) => ({ ...t, fx: tradeFx(t) })).filter((t) => t.fx > 0);
}

function priceTRY(code, day) {
  const idx = indexForDate(day);
  if (idx < 0) return null;
  const hist = cachedHistory(code);
  const price = exactPriceAtIndex(hist, idx) ?? priceAtIndex(hist, idx);
  const fx = fxToTRY(code, idx);
  return price > 0 && fx > 0 ? price * fx : null;
}

/**
 * İki tarama arasında gerçekleşen emirler (TL kuruyla): her hesabın önceki taramasından sonra,
 * yeni taramasından önce. Para giriş/çıkışı tespitinde satılan/alınan varlığın kârı-zararı için.
 */
export function scanTradesBetween(previousKey, currentKey) {
  const windows = accountWindows(previousKey, currentKey);
  if (!windows.length) return [];
  return pricedTrades(scanRebuild().trades || [])
    .filter((t) => windows.some((w) => w.account === t.account && tradedAfter(t, w.from) && !tradedAfter(t, w.to)));
}

/** Bekleyen para hareketi sorusu için tarih aralığı ve öneri. */
export function pendingFlowDate(pending) {
  const key = pending?.key || midasBaselineState()?.key;
  const toDay = String(pending?.date || '').slice(0, 10);
  const windows = accountWindows(pending?.previousBaseline?.key, key);
  const fromDays = windows.map((w) => scanTradingDay(w.from)).filter(Boolean).sort();
  const fromDay = fromDays[0] || String(pending?.from || '').slice(0, 10) || null;
  const minDay = fromDay ? (() => {
    const next = new Date(`${fromDay}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    return next.toISOString().slice(0, 10);
  })() : null;
  const trades = pricedTrades(scanRebuild().trades)
    .filter((t) => windows.some((w) => w.account === t.account && tradedAfter(t, w.from)));
  const suggestion = suggestFlowDate({
    amount: Number(pending?.amount), cash: baselineCash(pending?.previousBaseline), trades, toDay,
  });
  const date = minDay && suggestion.date < minDay ? toDay : suggestion.date;
  return { date, reason: date === suggestion.date ? suggestion.reason : null, min: minDay && minDay <= toDay ? minDay : toDay, max: toDay };
}

let running = null;

/**
 * Pencerelerin düzeltmesini hesaplar ve günlük değerlere yazar. Yalnızca Midas işlem geçmişi
 * olan cihazda (taramanın yapıldığı bilgisayar) çalışır; telefon düzeltilmiş değerleri hesaptan
 * okur. Bekleyen para hareketi sorusu cevaplanana kadar o taramanın penceresi beklenir.
 * Değer değiştiyse true döner.
 */
export function rebuildScanGaps() {
  if (running) return running;
  running = (async () => {
    const { windows, trades } = scanRebuild();
    if (!windows.length) return false;
    if (!allTransactions().some((tx) => tx.source === 'midas')) return false;
    const pendingKey = pendingCashflow() ? (pendingCashflow().key || midasBaselineState()?.key) : null;
    const active = windows.filter((w) => w.key !== pendingKey);
    const priced = pricedTrades(trades);
    await loadHistories(priced.map((t) => t.code));
    const events = [
      ...cashflows().map((f) => ({ date: f.date, amount: Number(f.amount) })),
      ...dividends().map((d) => ({ date: d.date, amount: Number(d.amount) })),
    ];
    const days = Object.keys(valueHistory()).filter((day) => valueHistory()[day] > 0).sort();
    const totals = {};
    for (const window of active) {
      for (const [day, delta] of Object.entries(windowCorrections(window, days, priced, events, priceTRY))) {
        totals[day] = (totals[day] || 0) + delta;
      }
    }
    return applyScanCorrections(totals);
  })().finally(() => { running = null; });
  return running;
}
