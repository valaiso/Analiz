/* Kalıcı durum: profiller, işlemler, ayarlar.

   Ana portföy durumu localStorage'dadır ve oturum açıldığında app.js üzerinden
   Supabase'e eşitlenir. Midas içe aktarımları ayrı anahtarda yerel tutulur. */

import { stampChanges, mergeStates, recomputeDetectedAmounts, withBaseAmounts } from './sync-merge.js';

const KEY = 'tefas-portfoy-v1';
// Midas'tan içe aktarılan işlemler yerel kalır; hesaba yalnızca sade kopyaları (midasTxCloud) yazılır.
const MIDAS_KEY = 'tefas-midas-import-v1';
const MIDAS_SNAPSHOT_KEY = 'tefas-midas-account-snapshot-v1';
const GENERIC_CRYPTO_CODES = new Set(['KRIPTO', 'CRYPTO', 'COIN', 'COINS']);
const listeners = new Set();

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function defaultState() {
  return {
    version: 1,
    activeProfile: 'ana',
    profiles: [{ id: 'ana', name: 'Portföyüm' }],
    tx: [],
    marketAssets: [],
    settings: { theme: 'auto', riskFree: 40, costMethod: 'ortalama', bondCouponTaxPct: 0 },
  };
}

function migrate(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const state = {
    ...base,
    ...raw,
    settings: { ...base.settings, ...(raw.settings || {}) },
  };
  if (!Array.isArray(state.profiles) || !state.profiles.length) state.profiles = base.profiles;
  if (!Array.isArray(state.tx)) state.tx = [];
  if (!Array.isArray(state.marketAssets)) state.marketAssets = [];
  if (!state.valueHistory || typeof state.valueHistory !== 'object' || Array.isArray(state.valueHistory)) {
    state.valueHistory = {};
  }
  // 3acb84d sürümü geçmiş günleri işlem kayıtlarından tahminle doldurmuştu.
  // Gerçek kayıt 2026-10-17'de başladı; tahmini günleri sil.
  if (state.valueHistorySeeded) {
    state.valueHistory = Object.fromEntries(Object.entries(state.valueHistory)
      .filter(([date]) => date >= '2026-10-17'));
    delete state.valueHistorySeeded;
  }
  // Eski sürüm hafta sonunu ayrı gün olarak kaydediyordu: Cumartesi/Pazar
  // kayıtları Cuma'ya taşınır (en geç tarihli hafta sonu değeri Cuma kapanışıdır).
  const weekendKeys = Object.keys(state.valueHistory).filter((date) => tradingDateFor(date) !== date).sort();
  for (const date of weekendKeys) {
    state.valueHistory[tradingDateFor(date)] = state.valueHistory[date];
    delete state.valueHistory[date];
  }
  // Profil sistemi kaldırıldı (hesap e-postayla eşitleniyor): tüm işlemler tek
  // portföyde toplanır; eski ek profillerdeki kayıtlar silinmez, ana profile taşınır.
  state.profiles = [state.profiles[0]];
  state.activeProfile = state.profiles[0].id;
  for (const t of state.tx) t.profile = state.activeProfile;
  // Nakit tespitlerinin ilk tutarı saklanır; bulut birleşmesinde tutar bundan yeniden hesaplanır.
  withBaseAmounts(state);
  recomputeDetectedAmounts(state);
  return state;
}

const cloneState = (value) => JSON.parse(JSON.stringify(value));

let state = load();
// Son kaydedilen (ya da buluttan alınan) durum: bir sonraki kayıtta neyin değiştiği buna göre bulunur.
let synced = cloneState(state);
let midasTx = loadMidasTransactions();
let midasSnapshot = loadMidasSnapshot();
if (midasSnapshot && !state.midasPositionsCloud) syncMidasPositionsToCloud();

function loadMidasTransactions() {
  try {
    const value = JSON.parse(localStorage.getItem(MIDAS_KEY));
    return Array.isArray(value) ? value.filter((tx) => !(tx?.source === 'midas'
      && GENERIC_CRYPTO_CODES.has(String(tx.code || '').toLocaleUpperCase('en-US')))) : [];
  } catch {
    return [];
  }
}

function loadMidasSnapshot() {
  try {
    const value = JSON.parse(localStorage.getItem(MIDAS_SNAPSHOT_KEY));
    if (!value || typeof value !== 'object') return null;
    const originalCryptoPositions = Array.isArray(value.cryptoPositions) ? value.cryptoPositions : [];
    const cryptoPositions = Array.isArray(value.cryptoPositions)
      ? originalCryptoPositions.filter((position) => !GENERIC_CRYPTO_CODES.has(
        String(position?.code || '').toLocaleUpperCase('en-US')))
      : value.cryptoPositions;
    if (Array.isArray(value.cryptoPositions) && cryptoPositions.length !== originalCryptoPositions.length) {
      const removedPlaceholder = cryptoPositions.length !== originalCryptoPositions.length;
      const cleaned = { ...value, cryptoPositions,
        ...(removedPlaceholder ? { cryptoSummary: null, cryptoSummarySource: null, cryptoSummaryCapturedAt: null } : {}) };
      try { localStorage.setItem(MIDAS_SNAPSHOT_KEY, JSON.stringify(cleaned)); } catch { /* Bellekteki temiz kayıt yeterli. */ }
      return cleaned;
    }
    return value;
  } catch {
    return null;
  }
}

export const getMidasAccountSnapshot = () => midasSnapshot;

export function saveMidasAccountSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  const hasStockUpdate = ['summary', 'positions', 'positionsCaptured']
    .some((key) => Object.prototype.hasOwnProperty.call(snapshot, key));
  const hasCryptoUpdate = ['cryptoSummary', 'cryptoPositions', 'cryptoPositionsCaptured']
    .some((key) => Object.prototype.hasOwnProperty.call(snapshot, key));
  const capturedAt = snapshot.capturedAt || new Date().toISOString();
  const stockCaptured = snapshot.positionsCaptured === true
    && Array.isArray(snapshot.positions);
  const cryptoCaptured = snapshot.cryptoPositionsCaptured === true
    && Array.isArray(snapshot.cryptoPositions);
  const validCryptoPositions = cryptoCaptured ? snapshot.cryptoPositions.filter((position) => !GENERIC_CRYPTO_CODES.has(
    String(position?.code || '').toLocaleUpperCase('en-US'))) : [];
  const removedGenericCrypto = cryptoCaptured && validCryptoPositions.length !== snapshot.cryptoPositions.length;
  const prior = midasSnapshot || {};
  midasSnapshot = { ...prior, capturedAt };
  if (hasStockUpdate) {
    const summaryValid = Number.isFinite(snapshot.summary?.totalValue) && snapshot.summary.totalValue >= 0;
    if (stockCaptured) {
      midasSnapshot = {
        ...midasSnapshot,
        summary: summaryValid ? snapshot.summary : null,
        summarySource: summaryValid ? 'midas-visible-v1' : null,
        summaryCapturedAt: summaryValid ? capturedAt : null,
        positions: snapshot.positions,
        positionsCaptured: true,
        positionsSource: 'midas-visible-v1',
        stockCapturedAt: capturedAt,
        stockScanFailedAt: null,
        positionsDiagnostic: null,
      };
    } else {
      // An incomplete screen scan must not erase the last valid snapshot. Old
      // snapshots without an authority marker are deliberately not trusted.
      midasSnapshot = {
        ...midasSnapshot,
        summary: summaryValid ? snapshot.summary : prior.summary,
        summarySource: summaryValid ? 'midas-visible-v1' : prior.summarySource,
        summaryCapturedAt: summaryValid ? capturedAt : prior.summaryCapturedAt || null,
        positions: prior.positionsSource === 'midas-visible-v1' ? prior.positions : [],
        positionsCaptured: prior.positionsSource === 'midas-visible-v1' && prior.positionsCaptured === true,
        positionsSource: prior.positionsSource === 'midas-visible-v1' ? prior.positionsSource : null,
        stockCapturedAt: prior.stockCapturedAt || null,
        stockScanFailedAt: capturedAt,
        positionsDiagnostic: snapshot.positionsDiagnostic || prior.positionsDiagnostic || null,
      };
    }
  }
  if (hasCryptoUpdate) {
    if (cryptoCaptured) {
      midasSnapshot = {
        ...midasSnapshot,
        cryptoSummary: removedGenericCrypto ? null : snapshot.cryptoSummary || null,
        cryptoSummarySource: !removedGenericCrypto && snapshot.cryptoSummary ? 'midas-visible-v1' : null,
        cryptoSummaryCapturedAt: !removedGenericCrypto && snapshot.cryptoSummary ? capturedAt : null,
        cryptoPositions: validCryptoPositions,
        cryptoPositionsCaptured: true,
        cryptoPositionsSource: 'midas-visible-v1',
        cryptoCapturedAt: capturedAt,
        cryptoScanFailedAt: null,
        cryptoPositionsDiagnostic: null,
      };
    } else {
      midasSnapshot = {
        ...midasSnapshot,
        cryptoSummary: prior.cryptoPositionsSource === 'midas-visible-v1' ? prior.cryptoSummary : null,
        cryptoSummarySource: prior.cryptoPositionsSource === 'midas-visible-v1' ? prior.cryptoSummarySource : null,
        cryptoSummaryCapturedAt: prior.cryptoSummaryCapturedAt || null,
        cryptoPositions: prior.cryptoPositionsSource === 'midas-visible-v1' ? prior.cryptoPositions : [],
        cryptoPositionsCaptured: prior.cryptoPositionsSource === 'midas-visible-v1' && prior.cryptoPositionsCaptured === true,
        cryptoPositionsSource: prior.cryptoPositionsSource === 'midas-visible-v1' ? prior.cryptoPositionsSource : null,
        cryptoCapturedAt: prior.cryptoCapturedAt || null,
        cryptoScanFailedAt: capturedAt,
        cryptoPositionsDiagnostic: snapshot.cryptoPositionsDiagnostic || prior.cryptoPositionsDiagnostic || null,
      };
    }
  }
  try {
    localStorage.setItem(MIDAS_SNAPSHOT_KEY, JSON.stringify(midasSnapshot));
  } catch (err) {
    console.error('Midas pozisyon özeti bu tarayıcıya kaydedilemedi', err);
  }
  syncMidasPositionsToCloud();
  persist();
}

/**
 * Bu tarayıcıdaki Midas pozisyonları hesaptaki kopyadan yeniyse (veya hesapta
 * hiç yoksa) hesaba yükler. Bulut durumu yüklendikten sonra çağrılır.
 */
export function ensureMidasPositionsSynced() {
  if (!midasSnapshot) return false;
  const cloud = state.midasPositionsCloud;
  const localStock = midasSnapshot.stockCapturedAt || '';
  const localCrypto = midasSnapshot.cryptoCapturedAt || '';
  const stale = !cloud || !state.midasSnapshotCloud
    || localStock > (cloud.stockCapturedAt || '') || localCrypto > (cloud.cryptoCapturedAt || '');
  if (!stale) return false;
  syncMidasPositionsToCloud();
  persist();
  return true;
}

/**
 * Günlük bildirimi gönderen sunucu tarafı adetleri bilmeli: son Midas
 * pozisyonlarının sade kopyası hesaba eşitlenen duruma yazılır.
 */
function syncMidasPositionsToCloud() {
  if (!midasSnapshot) return;
  const slim = (rows) => (Array.isArray(rows) ? rows : [])
    .filter((row) => row?.code && row.units > 0)
    .map((row) => ({ code: row.code, units: row.units, price: row.price ?? null, currency: row.currency || '' }));
  state.midasPositionsCloud = {
    positions: midasSnapshot.positionsSource === 'midas-visible-v1' ? slim(midasSnapshot.positions) : [],
    cryptoPositions: midasSnapshot.cryptoPositionsSource === 'midas-visible-v1' ? slim(midasSnapshot.cryptoPositions) : [],
    stockCapturedAt: midasSnapshot.stockCapturedAt || null,
    cryptoCapturedAt: midasSnapshot.cryptoCapturedAt || null,
  };
  // Diğer cihazlar (telefon) Midas'ı okuyamaz: panelin kullandığı tam pozisyon
  // tablosu hesaba yazılır. Canlı fiyatlar ve tarama tanıları her cihazda yerel kalır.
  const { liveQuotes, liveQuotesCapturedAt, positionsDiagnostic, cryptoPositionsDiagnostic, ...portable } = midasSnapshot;
  state.midasSnapshotCloud = portable;
}

const snapshotStamp = (snapshot) => [snapshot?.stockCapturedAt, snapshot?.cryptoCapturedAt, snapshot?.summaryCapturedAt]
  .filter(Boolean).sort().at(-1) || '';

/**
 * Hesaptaki Midas pozisyonları bu tarayıcıdakinden yeniyse (veya burada hiç
 * yoksa) yerel kopya olarak alınır. Böylece telefon, PC'de yapılan son Midas
 * taramasıyla aynı toplamı gösterir.
 */
function adoptCloudMidasSnapshot() {
  const cloud = state.midasSnapshotCloud;
  if (!cloud || typeof cloud !== 'object') return false;
  if (midasSnapshot && snapshotStamp(midasSnapshot) >= snapshotStamp(cloud)) return false;
  midasSnapshot = { ...cloud, liveQuotes: midasSnapshot?.liveQuotes || {} };
  try { localStorage.setItem(MIDAS_SNAPSHOT_KEY, JSON.stringify(midasSnapshot)); } catch { /* bellekteki kopya yeterli */ }
  return true;
}

/** Store recent market quotes separately from the last Midas account snapshot. */
export function saveMidasLiveQuotes(quotes) {
  if (!midasSnapshot || !quotes || typeof quotes !== 'object') return false;
  midasSnapshot = {
    ...midasSnapshot,
    liveQuotes: { ...(midasSnapshot.liveQuotes || {}), ...quotes },
    liveQuotesCapturedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(MIDAS_SNAPSHOT_KEY, JSON.stringify(midasSnapshot));
  } catch (err) {
    console.error('Piyasa fiyatları bu tarayıcıya kaydedilemedi', err);
  }
  // Canlı fiyatlar yalnızca eklentili PC'de alınır; telefon da aynı değeri
  // göstersin diye en fazla 5 dakikada bir hesaba yazılır.
  const lastCloudQuotes = Date.parse(state.midasLiveQuotesCloud?.at || '') || 0;
  if (Date.now() - lastCloudQuotes >= 5 * 60_000) {
    state.midasLiveQuotesCloud = { at: midasSnapshot.liveQuotesCapturedAt, quotes: midasSnapshot.liveQuotes };
    persist();
  }
  return true;
}

/** Hesaptaki canlı fiyatlardan bu cihazdakinden yeni olanları alır. */
function adoptCloudLiveQuotes() {
  const cloud = state.midasLiveQuotesCloud?.quotes;
  if (!midasSnapshot || !cloud || typeof cloud !== 'object') return false;
  const local = midasSnapshot.liveQuotes || {};
  const newer = Object.entries(cloud).filter(([code, quote]) =>
    Number(quote?.timestamp) > (Number(local[code]?.timestamp) || 0));
  if (!newer.length) return false;
  const at = [midasSnapshot.liveQuotesCapturedAt, state.midasLiveQuotesCloud?.at].filter(Boolean).sort().at(-1);
  midasSnapshot = { ...midasSnapshot, liveQuotes: { ...local, ...Object.fromEntries(newer) }, liveQuotesCapturedAt: at };
  try { localStorage.setItem(MIDAS_SNAPSHOT_KEY, JSON.stringify(midasSnapshot)); } catch { /* bellekteki kopya yeterli */ }
  return true;
}

/**
 * Midas alış/satışlarının sade kopyası (tarih, kod, adet, fiyat, komisyon)
 * hesaba eşitlenen duruma yazılır: Temettü Takvimi ETF'lerin adetlerini ve
 * gerçek alış maliyetini buradan alır. Ham kayıtlar yine yalnızca bu tarayıcıdadır.
 * Midas kaydı olmayan cihaz (telefon) hesaptaki kopyaya dokunmaz.
 */
function midasTxForCloud() {
  return withoutPhantomFills(midasTx)
    .filter((tx) => tx.date && tx.code && tx.units > 0 && tx.price > 0)
    .map((tx) => ({
      date: tx.date, time: tx.time || '', code: tx.code, type: tx.type === 'SAT' ? 'SAT' : 'AL',
      units: tx.units, price: tx.price, fee: Number(tx.fee || 0), currency: tx.currency || '',
    }));
}

function refreshMidasTxCloud() {
  if (!midasTx.length) return false;
  const next = midasTxForCloud();
  if (JSON.stringify(next) === JSON.stringify(state.midasTxCloud || null)) return false;
  state.midasTxCloud = next;
  persist({ notify: false });
  return true;
}

/** Bulut durumu yüklendikten sonra çağrılır: hesaptaki Midas işlem kopyası eksik ya da eskiyse günceller. */
export function ensureMidasTxSynced() {
  const changed = refreshMidasTxCloud();
  if (changed) listeners.forEach((fn) => fn(state));
  return changed;
}

function persistMidasTransactions() {
  try {
    localStorage.setItem(MIDAS_KEY, JSON.stringify(midasTx));
  } catch (err) {
    console.error('Midas işlemleri bu tarayıcıya kaydedilemedi', err);
  }
  refreshMidasTxCloud();
  listeners.forEach((fn) => fn(state));
}

function load() {
  try {
    return migrate(JSON.parse(localStorage.getItem(KEY)));
  } catch {
    return defaultState();
  }
}

/**
 * Durumu bu cihaza kaydeder.
 * stamp: neyin değiştiği bulut birleşmesi için zaman damgasıyla işaretlenir (bkz. sync-merge.js).
 *   Buluttan alınan durum kaydedilirken işaretlenmez.
 * notify: ekranlar ve bulut eşitlemesi haberdar edilir.
 */
function persist({ stamp = true, notify = true } = {}) {
  if (stamp) stampChanges(synced, state);
  synced = cloneState(state);
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (err) {
    console.error('Kaydedilemedi', err);
  }
  if (notify) listeners.forEach((fn) => fn(state));
}

export const getState = () => state;
export const getMarketAssets = () => state.marketAssets;
export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

/** Store fetched market histories in the account-synced state. */
export function saveMarketAssets(assets) {
  state.marketAssets = Array.isArray(assets) ? assets : [];
  persist();
  return state.marketAssets.length;
}

/** Remove completed Midas cycles and keep only the currently open cycle. */
export function pruneMidasHistory(activeCycleStarts = {}, closedCodes = [], synchronizedCodes = []) {
  const closed = new Set((closedCodes || []).map((code) => String(code).toLocaleUpperCase('tr')));
  const synchronized = new Set((synchronizedCodes || []).map((code) => String(code).toLocaleUpperCase('tr')));
  const before = midasTx.length;
  midasTx = midasTx.filter((tx) => {
    const code = String(tx.code || '').toLocaleUpperCase('tr');
    if (closed.has(code)) return false;
    if (synchronized.has(code)) return false;
    const startDate = activeCycleStarts[code];
    return !startDate || tx.date >= startDate;
  });
  const removed = before - midasTx.length;
  if (removed) persistMidasTransactions();
  return removed;
}

/* ------------------------------------------------------- toplam değer geçmişi */

// Günlük toplam portföy değeri { 'YYYY-AA-GG': ₺ } olarak hesaba eşitlenen
// durumda saklanır; grafik her açılışta geçmişi yeniden hesaplamaz.
const VALUE_RECORD_INTERVAL_MS = 30 * 60_000;

export const valueHistory = () => state.valueHistory || {};

/** Bugünün toplamını yazar; aynı gün içinde en fazla 30 dakikada bir buluta gider. */
/**
 * Hafta sonu piyasa kapalıdır ve Midas Cuma kapanışını gösterir: Cumartesi /
 * Pazar değeri ayrı bir gün sayılmaz, önceki Cuma'nın kapanışı olarak yazılır.
 */
export function tradingDateFor(date) {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  if (day !== 0 && day !== 6) return date;
  const friday = new Date(`${date}T12:00:00Z`);
  friday.setUTCDate(friday.getUTCDate() - (day === 6 ? 1 : 2));
  return friday.toISOString().slice(0, 10);
}

/**
 * basis: kaydın hangi fiyatlarla yazıldığı, { KOD: [adet, fiyat] } (yalnızca TL fiyatlı fon/BIST hissesi).
 * Gün kapandıktan sonra o günün kesin fiyatı gelince kayıt bununla düzeltilir (settleRecordedValues).
 */
export function recordPortfolioValue(calendarDate, value, basis = null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(calendarDate)) || !(Number.isFinite(value) && value > 0)) return false;
  const date = tradingDateFor(calendarDate);
  if (!afterTrackingStart(date)) return false;
  const history = { ...(state.valueHistory || {}) };
  const rounded = Math.round(value * 100) / 100;
  const lastAt = Date.parse(state.valueHistoryUpdatedAt || '') || 0;
  if (history[date] === rounded) return false;
  // Değer %5'ten fazla değiştiyse (ör. yanlış fiyatla yazılmış kayıt düzeldi) beklemeden yaz.
  const bigChange = history[date] > 0 && Math.abs(rounded / history[date] - 1) > 0.05;
  if (history[date] !== undefined && !bigChange && Date.now() - lastAt < VALUE_RECORD_INTERVAL_MS) return false;
  history[date] = rounded;
  state.valueHistory = history;
  state.valueHistoryUpdatedAt = new Date().toISOString();
  setValueBasis(date, basis && Object.keys(basis).length ? basis : null);
  persist();
  return true;
}

function setValueBasis(date, basis) {
  const all = { ...(state.valueBasis || {}) };
  if (basis) all[date] = basis; else delete all[date];
  state.valueBasis = all;
}

const VALUE_BASIS_DAYS = 10;
const SETTLE_MAX_SHARE = 0.02;

/**
 * Geçmiş günlerin kaydını o günün kesin fiyatıyla düzeltir. Bir günün son kaydı çoğu zaman o günün
 * fiyatı yayımlanmadan yazılır (ör. akşam okutulan Midas'ta fon dünkü fiyatta, hisse seans içi fiyatta):
 * Aralık 2026'da 3–4 Ara kayıtları bu yüzden düşük kaldı ve 7 Ara'nın zararı kâr gibi göründü.
 * Fiyat gelince fark adet × (kesin fiyat − kullanılan fiyat) olarak eklenir; o kalem bir daha düzeltilmez.
 * exactPrice(code, date): o güne ait gerçek fiyat ya da null (henüz yok / yüklenmedi).
 * Döndürür: [{ date, delta }] düzeltilen günler.
 */
export function settleRecordedValues(today, exactPrice) {
  const all = state.valueBasis || {};
  const dates = Object.keys(all);
  if (!dates.length) return [];
  const cutoff = new Date(`${today}T12:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - VALUE_BASIS_DAYS);
  const oldest = cutoff.toISOString().slice(0, 10);
  const history = { ...(state.valueHistory || {}) };
  const next = { ...all };
  const rebuild = state.scanRebuild || {};
  const written = { ...(rebuild.written || {}) };
  const base = { ...(rebuild.base || {}) };
  const settled = [];
  let changed = false;
  for (const date of dates.sort()) {
    if (date >= today) continue;
    const value = history[date];
    if (date < oldest || !(value > 0)) { delete next[date]; changed = true; continue; }
    let delta = 0;
    const remaining = {};
    for (const [code, entry] of Object.entries(all[date] || {})) {
      const [units, price] = Array.isArray(entry) ? entry : [];
      const close = Number(exactPrice(code, date));
      if (!(units > 0 && price > 0)) continue;
      if (!(close > 0)) { remaining[code] = entry; continue; }
      delta += units * (close - price);
    }
    if (Object.keys(remaining).length) next[date] = remaining; else delete next[date];
    if (Object.keys(remaining).length !== Object.keys(all[date] || {}).length) changed = true;
    // Beklenmedik büyüklükte fark (yanlış veri) kayda yazılmaz.
    if (Math.abs(delta) < 0.01 || Math.abs(delta) > value * SETTLE_MAX_SHARE) continue;
    const corrected = Math.round((value + delta) * 100) / 100;
    // Taramalar arası düzeltme bu günü izliyorsa onun kaydı da kaydırılır (elle düzeltme sayılmasın).
    if (written[date] === value) {
      written[date] = corrected;
      if (base[date] > 0) base[date] = Math.round((base[date] + delta) * 100) / 100;
    }
    history[date] = corrected;
    settled.push({ date, delta: Math.round(delta * 100) / 100 });
  }
  if (!changed && !settled.length) return [];
  if (settled.length) {
    state.valueHistory = history;
    if (rebuild.written) state.scanRebuild = { ...rebuild, written, base };
  }
  state.valueBasis = next;
  persist();
  return settled;
}

/**
 * Aylık rapor için ayın son pozisyon fotoğrafı. Ay içinde her kayıtta üzerine
 * yazılır; ay bitince son yazılan fotoğraf ay sonu durumu olur.
 */
export const monthlySnapshots = () => {
  // Takip başlangıcı gününde eski hesapla (alış maliyetine göre) kaydedilmiş satırlar
  // başlangıçtan beri K/Z'ye çevrilir: o gün başlangıç olduğu için 0.
  const start = state.settings?.trackingStart;
  for (const snap of Object.values(state.monthlySnapshots || {})) {
    if (!start || snap?.date !== start || !Array.isArray(snap.rows)) continue;
    for (const row of snap.rows) {
      if (row && !('purchasePLTRY' in row) && Number.isFinite(row.totalPLTRY)) {
        row.purchasePLTRY = row.totalPLTRY;
        row.totalPLTRY = 0;
        row.totalPct = 0;
      }
    }
  }
  return state.monthlySnapshots || {};
};

/** Ayın son iş günü (hafta sonuna denk gelirse önceki cuma). */
function lastWeekdayOfMonth(month) {
  const [year, mon] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, mon, 0)).toISOString().slice(0, 10);
  return tradingDateFor(last);
}

/**
 * Aylık rapor için pozisyon fotoğrafı (yalnızca Midas taramasından).
 * Her cuma ve ayın son iş günü güncellenir; hafta sonu açılışı cuma sayılır.
 * O ay için hiç kayıt yoksa ilk açılışta bir kez yazılır ki rapor boş kalmasın.
 * Önceki fotoğraftan sonra yeni bir Midas taraması yapıldıysa (adet, maliyet, nakit değişmiş olabilir) gün
 * beklenmeden güncellenir: aksi halde ör. cuma fotoğrafı eski taramayla kalır, rapordaki pozisyon ağırlıkları ve
 * stopaj, sonradan düzeltilen günlük değer kaydıyla çelişir (Kasım 2026: 13.11 fotoğrafı 180 bin TL girişi görmedi).
 * scanAt: en son Midas taramasının zamanı (ISO).
 */
export function recordMonthlySnapshot(calendarDate, snapshot, scanAt = null) {
  if (!snapshot || !Array.isArray(snapshot.rows)) return false;
  const date = tradingDateFor(calendarDate);
  const month = date.slice(0, 7);
  const previous = state.monthlySnapshots?.[month];
  const isFriday = new Date(`${date}T12:00:00Z`).getUTCDay() === 5;
  const lastAt = Date.parse(previous?.savedAt || '') || 0;
  const newScan = Boolean(previous) && (Date.parse(scanAt || '') || 0) > lastAt;
  if (previous && !newScan && !isFriday && date !== lastWeekdayOfMonth(month)) return false;
  if (previous && !newScan && previous.date === date && Date.now() - lastAt < VALUE_RECORD_INTERVAL_MS) return false;
  state.monthlySnapshots = {
    ...(state.monthlySnapshots || {}),
    [month]: { ...snapshot, date, savedAt: new Date().toISOString(), ...(scanAt ? { scanAt } : {}) },
  };
  persist();
  return true;
}

/** Geçmiş bir günün toplam değerini elle yazar (hafta sonu Cuma'ya gider). */
export function setPortfolioValue(calendarDate, value) {
  const amount = Math.round(Number(value) * 100) / 100;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(calendarDate)) || !(amount > 0)) return null;
  const date = tradingDateFor(calendarDate);
  if (!afterTrackingStart(date)) return null;
  state.valueHistory = { ...(state.valueHistory || {}), [date]: amount };
  setValueBasis(date, null); // elle girilen değer sonradan fiyatla düzeltilmez
  persist();
  return date;
}

export function removePortfolioValue(date) {
  const history = { ...(state.valueHistory || {}) };
  delete history[date];
  state.valueHistory = history;
  setValueBasis(date, null);
  persist();
}

/* ------------------------------------------------------ para giriş / çıkışı */

// Onaylanan para yatırma (+) / çekme (−) kayıtları ve son Midas tarama
// fotoğrafı hesapla eşitlenir; gerçek getiri bu kayıtlarla hesaplanır.
export const cashflows = () => (Array.isArray(state.cashflows) ? state.cashflows : []);
export const midasBaselineState = () => state.midasBaseline || null;
export const pendingCashflow = () => state.pendingCashflow || null;

/** Aynı taramanın kaydında defter yoksa (eski sürümde kaydedilmiş) sonradan eklenir. */
export function attachBaselineBook(key, book) {
  if (!book || !state.midasBaseline || state.midasBaseline.key !== key || state.midasBaseline.book) return false;
  state.midasBaseline = { ...state.midasBaseline, book };
  persist();
  return true;
}

/** Yeni tarama geldiyse karşılaştırma için önceki fotoğrafı saklayıp günceller. */
export function updateMidasBaseline(baseline, detected) {
  if (!baseline || state.midasBaseline?.key === baseline.key) return false;
  // Reddedilen tarama yeniden eşitlenene kadar tekrar sorulmaz.
  if (state.rejectedBaselineKey === baseline.key) return false;
  const previous = state.midasBaseline || null;
  state.midasBaseline = baseline;
  if (detected) {
    state.pendingCashflow = {
      amount: Math.round(detected.amount * 100) / 100,
      from: previous?.at || null,
      to: baseline.at,
      // Taramanın değeri hangi güne kaydediliyorsa para da o güne yazılır: İstanbul günü, hafta
      // sonu taramasında Cuma. (UTC günü kullanılınca Cumartesi okutulan para, Cuma değerinde
      // varken Cumartesi'ye düşüyor; sonraki taramanın aradaki gün düzeltmesi onu ikinci kez ekliyordu.)
      date: tradingDateFor(istanbulDay(baseline.at) || String(baseline.at || '').slice(0, 10)),
      key: baseline.key,
      previousBaseline: previous,
    };
  }
  persist();
  return true;
}

/**
 * Kullanıcı "Evet" dedi: tespit edilen tutar para hareketi olarak kaydedilir.
 * kind === 'kripto': yeni para değil, kripto hesabında bekleyen (sitenin saymadığı
 * USDT/TL) paranın yatırım hesabına geçişi. Kâr sayılmasın diye yine girişten düşülür.
 */
export function confirmPendingCashflow(kind, date = null) {
  const pending = state.pendingCashflow;
  if (!pending) return false;
  // Kullanıcının seçtiği gün (iki tarama arası); geçersizse tarama günü.
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) && date <= pending.date ? date : pending.date;
  state.cashflows = [...cashflows(), {
    id: uid(), date: day, amount: pending.amount, baseAmount: pending.amount, source: 'midas-tespit',
    // Aynı soru iki cihazda onaylanırsa bulut birleşmesinde tek kayıt kalsın diye taramanın anahtarı.
    ...(pending.key ? { key: pending.key } : {}),
    from: pending.from ? String(pending.from).slice(0, 10) : null, to: pending.date,
    ...(kind === 'kripto' ? { kind: 'kripto', note: 'kripto bakiyesinin yatırım hesabına geçişi (yeni para değil)' } : {}),
  }].sort((a, b) => a.date.localeCompare(b.date));
  state.pendingCashflow = null;
  state.rejectedBaselineKey = null;
  persist();
  return true;
}

/**
 * Bekleyen soru yeniden hesaplandı (ör. aradaki satışın zararı artık fiyat hareketi sayılıyor):
 * fark eşiğin altına indiyse soru kaldırılır, değiştiyse tutar güncellenir. Tarama kabul edilmiş kalır.
 */
export function revisePendingCashflow(key, amount, significant) {
  const pending = state.pendingCashflow;
  if (!pending || pending.key !== key || !Number.isFinite(amount)) return false;
  const rounded = Math.round(amount * 100) / 100;
  if (significant && Math.abs(rounded - pending.amount) < 1) return false;
  state.pendingCashflow = significant ? { ...pending, amount: rounded } : null;
  persist();
  return true;
}

/**
 * Kullanıcı "Hayır" dedi: tarama şüphelidir. Önceki fotoğraf geri yüklenir ki
 * yeniden eşitlemeden sonraki tarama yine ona göre karşılaştırılsın.
 */
export function rejectPendingCashflow() {
  const pending = state.pendingCashflow;
  if (!pending) return false;
  state.rejectedBaselineKey = state.midasBaseline?.key || null;
  // Şüpheli taramanın aradaki günler penceresi de silinir; sonraki tarama yeni pencere açar.
  const key = pending.key || state.midasBaseline?.key;
  if (key && state.scanRebuild) {
    const current = scanRebuild();
    state.scanRebuild = { ...current, windows: current.windows.filter((w) => w.key !== key) };
  }
  state.midasBaseline = pending.previousBaseline || null;
  state.pendingCashflow = null;
  persist();
  return true;
}

/* ------------------------------------------------------ geç tarama düzeltmesi */

// Midas geç okutulunca aradaki günler işlem geçmişinden düzeltilir (scan-rebuild.js).
// trades: taramada okunan emirler (kapanan pozisyonlarınki dahil; içe aktarım onayı beklenmez);
// windows: bir hesabın iki taraması arası; base: günün düzeltilmemiş değeri; written: düzeltmenin
// yazdığı değer; manual: düzeltmeden sonra elle değiştirilen (bir daha dokunulmayan) gün.
export function scanRebuild() {
  const value = state.scanRebuild || {};
  const map = (item) => (item && typeof item === 'object' && !Array.isArray(item) ? item : {});
  return {
    trades: Array.isArray(value.trades) ? value.trades : [],
    windows: Array.isArray(value.windows) ? value.windows : [],
    base: map(value.base),
    written: map(value.written),
    manual: map(value.manual),
  };
}

/** Son işlenen taramanın bu hesap için günü (sonraki pencere buradan başlar). */
function lastScanDay(account) {
  const part = String(state.midasBaseline?.key || '').split('|')[account === 'crypto' ? 1 : 0];
  return istanbulDay(part);
}

/** Hiçbir pencerenin kullanmadığı ve son taramadan önceki emirler atılır. */
function prunedScanTrades(trades, windows) {
  return trades.filter((t) => {
    const since = lastScanDay(t.account);
    if (!since || t.date >= since) return true;
    return windows.some((w) => w.account === t.account
      && t.date >= (istanbulDay(w.from) || '') && t.date <= (istanbulDay(w.to) || ''));
  });
}

/**
 * Taramada okunan emirleri saklar (yalnızca son taramadan beri olanlar). İçe aktarımdan
 * bağımsızdır: tamamen satılıp kapanan pozisyonun emirleri de aradaki günler için gerekir.
 * account: 'stock' (yatırım hesabı) ya da 'crypto'. Eklenen/değişen emir sayısını döndürür.
 */
export function recordScanTrades(rows, account) {
  if (!Array.isArray(rows) || (account !== 'stock' && account !== 'crypto')) return 0;
  const current = scanRebuild();
  const since = lastScanDay(account) || new Date(Date.now() - 62 * 86400000).toISOString().slice(0, 10);
  const norm = (row) => ({
    code: String(row?.code || '').trim().toLocaleUpperCase('tr'),
    type: row?.type === 'SAT' ? 'SAT' : 'AL',
  });
  const siblings = new Set(rows.filter((row) => Number(row?.price) !== 1)
    .map((row) => [String(row.date || '').slice(0, 10), norm(row).code, norm(row).type, Number(row.units)].join('|')));
  const byKey = new Map(current.trades.map((t) => [t.k, t]));
  let changed = 0;
  for (const row of rows) {
    if (!row || row.missing?.length) continue;
    const { code, type } = norm(row);
    const trade = {
      date: String(row.date || '').slice(0, 10), time: String(row.time || ''), code, type,
      units: Number(row.units), price: Number(row.price),
      currency: row.currency === 'USD' ? 'USD' : row.currency === 'TRY' ? 'TRY' : '',
      fee: Number(row.fee) || 0, withholdingTax: Number(row.withholdingTax) || 0, account,
    };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trade.date) || trade.date < since || !code
      || !(trade.units > 0) || !(trade.price > 0)) continue;
    if (GENERIC_CRYPTO_CODES.has(code.toLocaleUpperCase('en-US')) || ['USDT', 'USDC'].includes(code)) continue;
    if (isPhantomMidasFill({ ...trade, source: 'midas' }, siblings)) continue;
    const k = row.sourceId ? `id:${row.sourceId}`
      : [trade.date, trade.time, code, type, trade.units, trade.price].join('|');
    const next = { k, ...trade };
    if (JSON.stringify(byKey.get(k)) === JSON.stringify(next)) continue;
    byKey.set(k, next);
    changed += 1;
  }
  if (!changed) return 0;
  state.scanRebuild = { ...current, trades: prunedScanTrades([...byKey.values()], current.windows) };
  persist();
  return changed;
}

/** Yeni taramanın pencerelerini ekler (aynı tarama ikinci kez eklenmez). */
export function addScanWindows(key, windows) {
  const list = (windows || []).filter((w) => w?.from && w?.to && (w.account === 'stock' || w.account === 'crypto'));
  if (!key || !list.length) return false;
  const current = scanRebuild();
  if (current.windows.some((w) => w.key === key)) return false;
  state.scanRebuild = {
    ...current,
    windows: [...current.windows, ...list.map((w) => ({ key, account: w.account, from: w.from, to: w.to }))],
  };
  persist();
  return true;
}

/**
 * Aradaki günlerin düzeltmesini yazar. totals: gün → düzeltilmemiş değere eklenecek tutar.
 * Artık hiçbir pencerenin kapsamadığı gün (ör. reddedilen tarama) düzeltilmemiş değerine döner.
 * Değer değiştiyse true döner.
 */
export function applyScanCorrections(totals) {
  const current = scanRebuild();
  const base = { ...current.base };
  const written = { ...current.written };
  const manual = { ...current.manual };
  const history = { ...(state.valueHistory || {}) };
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  let valuesChanged = false;
  let trackingChanged = false;
  for (const day of Object.keys(base)) {
    if (has(totals || {}, day)) continue;
    if (history[day] === written[day] && base[day] > 0 && history[day] !== base[day]) {
      history[day] = base[day];
      valuesChanged = true;
    }
    delete base[day];
    delete written[day];
    trackingChanged = true;
  }
  for (const [day, delta] of Object.entries(totals || {})) {
    if (manual[day] || !Number.isFinite(delta)) continue;
    const value = history[day];
    if (!(value > 0)) {
      if (has(base, day)) { delete base[day]; delete written[day]; trackingChanged = true; }
      continue;
    }
    // Düzeltmeden sonra elle değiştirilen güne bir daha dokunulmaz.
    if (has(written, day) && value !== written[day]) {
      manual[day] = true;
      delete base[day];
      delete written[day];
      trackingChanged = true;
      continue;
    }
    if (!has(base, day)) { base[day] = value; trackingChanged = true; }
    const next = Math.round((base[day] + delta) * 100) / 100;
    if (!(next > 0)) continue;
    if (next !== value) { history[day] = next; valuesChanged = true; }
    if (written[day] !== next) { written[day] = next; trackingChanged = true; }
  }
  if (!valuesChanged && !trackingChanged) return false;
  if (valuesChanged) state.valueHistory = history;
  state.scanRebuild = { ...current, base, written, manual };
  persist();
  return valuesChanged;
}

export function removeCashflow(id) {
  const record = cashflows().find((flow) => flow.id === id);
  // Elle girilen kayıt silinirse, ondan düşülen Midas tespitleri eski tutarına döner.
  const restore = new Map((record?.adjustments || []).map((item) => [item.flowId, item.amount]));
  state.cashflows = cashflows().filter((flow) => flow.id !== id).map((flow) => (restore.has(flow.id)
    ? { ...flow, amount: Math.round((flow.amount + restore.get(flow.id)) * 100) / 100 } : flow));
  persist();
}

/**
 * Elle nakit ekleme/çekme. Para hareketidir, kâr sayılmaz: gerçek getiriden düşülür,
 * yatırılan paraya eklenir. Aynı dönemi Midas taraması zaten tespit ettiyse (bekleyen soru
 * ya da onaylanmış tespit) aynı yöndeki tutar ondan düşülür ki para iki kez sayılmasın.
 */
export function addManualCashflow({ date, amount, note, kind }) {
  const value = Math.round(Number(amount) * 100) / 100;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !value) return null;
  const sign = Math.sign(value);
  let remaining = Math.abs(value);
  const record = { id: uid(), date, amount: value, source: 'elle', note: String(note || '').trim().slice(0, 80), adjustments: [] };
  if (kind === 'kripto') record.kind = 'kripto';
  const pending = state.pendingCashflow;
  if (pending && Math.sign(pending.amount) === sign
    && inWindow(date, pending.from && String(pending.from).slice(0, 10), pending.date)) {
    const used = Math.min(remaining, Math.abs(pending.amount));
    const left = Math.round((Math.abs(pending.amount) - used) * 100) / 100;
    state.pendingCashflow = left < 1 ? null : { ...pending, amount: left * sign };
    remaining -= used;
  }
  state.cashflows = cashflows().map((flow) => {
    if (!(remaining > 0) || flow.source !== 'midas-tespit' || Math.sign(flow.amount) !== sign
      || !inWindow(date, flow.from, flow.to)) return flow;
    const used = Math.min(remaining, Math.abs(flow.amount));
    remaining -= used;
    record.adjustments.push({ flowId: flow.id, amount: used * sign });
    return { ...flow, amount: Math.round((flow.amount - used * sign) * 100) / 100 };
  });
  state.cashflows = [...state.cashflows, record].sort((a, b) => a.date.localeCompare(b.date));
  persist();
  return record;
}

/** İki Midas taraması arasında elle girilen nakit hareketlerinin toplamı (tespitten düşülür). */
export function manualCashflowsBetween(from, to) {
  return cashflows().filter((flow) => flow.source === 'elle' && inWindow(flow.date, from, to))
    .reduce((sum, flow) => sum + flow.amount, 0);
}

/* ------------------------------------------------- tahvil / eurobond (banka) */

// Bankadan alınan tahviller elle (dekont yapıştırarak) eklenir; Midas'la ilgisi yoktur.
// Yalnızca dekonttan okunan tahvil bilgileri saklanır (müşteri no, IBAN vb. saklanmaz).
export const bonds = () => (Array.isArray(state.bonds) ? state.bonds : []);
const deletedBondIds = () => (Array.isArray(state.deletedBondIds) ? state.deletedBondIds : []);

export function addBond(bond) {
  if (!bond?.isin || !(bond.nominal > 0) || !(bond.paid > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(bond.buyDate))) return null;
  const record = { ...bond, id: uid(), coupons: Array.isArray(bond.coupons) ? bond.coupons : [], updatedAt: Date.now() };
  state.bonds = [...bonds(), record].sort((a, b) => a.buyDate.localeCompare(b.buyDate));
  persist();
  return record;
}

export function updateBond(id, patch) {
  let found = null;
  state.bonds = bonds().map((bond) => {
    if (bond.id !== id) return bond;
    found = { ...bond, ...patch, updatedAt: Date.now() };
    return found;
  });
  if (found) persist();
  return found;
}

export function removeBond(id) {
  const before = bonds().length;
  state.bonds = bonds().filter((bond) => bond.id !== id);
  if (state.bonds.length === before) return;
  // Silinen tahvil, eski kaydı tutan başka bir cihazdan geri gelmesin diye hatırlanır.
  state.deletedBondIds = [...deletedBondIds(), id].slice(-200);
  persist();
}

/* --------------------------------------------------------------- temettüler */

// Temettü getiridir, ana para değildir. Midas taraması temettüyü "para
// eklendi" gibi görür; girilen temettü o tespitten düşülür.
export const dividends = () => (Array.isArray(state.dividends) ? state.dividends : []);

const inWindow = (date, from, to) => (!from || date > from) && (!to || date <= to);

/** Temettüyü kaydeder; aynı dönemi kapsayan para girişi varsa temettü kadar azaltır. */
export function addDividend({ date, code, amount }) {
  const value = Math.round(Number(amount) * 100) / 100;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !(value > 0)) return null;
  const record = { id: uid(), date, code: String(code || '').trim().toLocaleUpperCase('tr'), amount: value, adjustments: [] };
  let remaining = value;
  const pending = state.pendingCashflow;
  if (pending && pending.amount > 0 && inWindow(date, pending.from && String(pending.from).slice(0, 10), pending.date)) {
    const used = Math.min(remaining, pending.amount);
    state.pendingCashflow = { ...pending, amount: Math.round((pending.amount - used) * 100) / 100 };
    if (state.pendingCashflow.amount < 1) state.pendingCashflow = null;
    remaining -= used;
  }
  state.cashflows = cashflows().map((flow) => {
    if (!(remaining > 0) || !(flow.amount > 0) || flow.source !== 'midas-tespit'
      || !inWindow(date, flow.from, flow.to)) return flow;
    const used = Math.min(remaining, flow.amount);
    remaining -= used;
    record.adjustments.push({ flowId: flow.id, amount: used });
    return { ...flow, amount: Math.round((flow.amount - used) * 100) / 100 };
  });
  state.dividends = [...dividends(), record].sort((a, b) => a.date.localeCompare(b.date));
  persist();
  return record;
}

/** Temettüyü siler; para girişinden düşülen tutarı geri ekler. */
export function removeDividend(id) {
  const record = dividends().find((item) => item.id === id);
  if (!record) return false;
  const back = new Map((record.adjustments || []).map((item) => [item.flowId, item.amount]));
  state.cashflows = cashflows().map((flow) => (back.has(flow.id)
    ? { ...flow, amount: Math.round((flow.amount + back.get(flow.id)) * 100) / 100 } : flow));
  state.dividends = dividends().filter((item) => item.id !== id);
  persist();
  return true;
}

/** İki tarama arasında girilmiş temettü toplamı (tespit tutarından düşülür). */
export function dividendsBetween(from, to) {
  return dividends().filter((item) => inWindow(item.date, from, to))
    .reduce((sum, item) => sum + item.amount, 0);
}


/* -------------------------------------------------------------------- işlemler */

/**
 * Midas okuyucusu bazı emirleri ikinci bir satırdan fiyatı "1" olarak da
 * okuyor (ör. BIMAS 413,25 TL'nin yanında BIMAS 1 TL). Fiyatı tam 1 olan Midas
 * kaydı; aynı gün/kod/yön/adette gerçek fiyatlı eşi varsa ya da varlığın
 * bilinen fiyatından çok uzaksa hatalı sayılır.
 */
let referencePrice = () => null;
export function setReferencePriceLookup(fn) { referencePrice = typeof fn === 'function' ? fn : () => null; }

function isPhantomMidasFill(tx, siblings) {
  if (tx.source !== 'midas' || Number(tx.price) !== 1) return false;
  const key = [tx.date, tx.code, tx.type, Number(tx.units)].join('|');
  if (siblings.has(key)) return true;
  const ref = Number(referencePrice(tx.code));
  return Number.isFinite(ref) && ref > 0 && (ref > 1.5 || ref < 0.67);
}

function withoutPhantomFills(rows) {
  const siblings = new Set(rows.filter((tx) => tx.source === 'midas' && Number(tx.price) !== 1)
    .map((tx) => [tx.date, tx.code, tx.type, Number(tx.units)].join('|')));
  return rows.filter((tx) => !isPhantomMidasFill(tx, siblings));
}

/**
 * Depolama temizliği (her açılışta): hatalı fiyatı-1 Midas kayıtları kalıcı
 * silinir; artık tutulmayan varlıkların canlı fiyatları atılır.
 * Döner: { phantomFills, staleQuotes }
 */
export function cleanupStoredData() {
  const before = midasTx.length;
  midasTx = withoutPhantomFills(midasTx);
  const phantomFills = before - midasTx.length;
  if (phantomFills) persistMidasTransactions();
  let staleQuotes = 0;
  if (midasSnapshot?.liveQuotes) {
    const held = new Set([...(midasSnapshot.positions || []), ...(midasSnapshot.cryptoPositions || [])]
      .map((row) => row?.code).filter(Boolean));
    const quotes = Object.fromEntries(Object.entries(midasSnapshot.liveQuotes).filter(([code]) => held.has(code)));
    staleQuotes = Object.keys(midasSnapshot.liveQuotes).length - Object.keys(quotes).length;
    if (staleQuotes) {
      midasSnapshot = { ...midasSnapshot, liveQuotes: quotes };
      try { localStorage.setItem(MIDAS_SNAPSHOT_KEY, JSON.stringify(midasSnapshot)); } catch { /* bellekteki kopya yeterli */ }
    }
  }
  return { phantomFills, staleQuotes };
}

/** Portföyün tüm işlemleri (elle girilen + Midas), tarihe göre sıralı. */
export function transactions() {
  const list = [...state.tx, ...withoutPhantomFills(midasTx.filter((tx) => !GENERIC_CRYPTO_CODES.has(
    String(tx.code || '').toLocaleUpperCase('en-US'))))];
  const byDate = new Map();
  for (const row of list) {
    const date = String(row.date || '');
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(row);
  }
  return [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, dayRows]) => {
    // Aynı gündeki işlemler saate göre sıralanır. Saat yazı olarak değil saniye olarak
    // karşılaştırılır ("9:58" yazı sırasında "14:20"den sonra gelir ve satış alıştan önce
    // sayılırdı). Saati olmayan satırda aynı gün alış satıştan önce sayılır.
    if (dayRows.length > 1) {
      const seconds = (row) => {
        const m = String(row.time || '').match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
        return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0) : null;
      };
      const allTimed = dayRows.every((row) => seconds(row) !== null);
      dayRows = dayRows.map((row, index) => ({ row, index })).sort((a, b) => {
        if (allTimed) return seconds(a.row) - seconds(b.row) || a.index - b.index;
        const rank = (row) => (row.type === 'SAT' ? 1 : 0);
        return rank(a.row) - rank(b.row) || a.index - b.index;
      }).map((item) => item.row);
    }
    return dayRows;
  });
}

function transactionFingerprint(tx) {
  return [tx.date, String(tx.code || '').trim().toLocaleUpperCase('tr'), tx.type,
    Number(tx.units), Number(tx.price), Number(tx.fee || 0), Number(tx.withholdingTax || 0)].join('|');
}

function transactionCoreFingerprint(tx) {
  return [tx.date, String(tx.code || '').trim().toLocaleUpperCase('tr'), tx.type,
    Number(tx.units)].join('|');
}

/** Okunan Midas satırı bu tarayıcıda zaten kayıtlı mı? (kaynak kimliği ya da tarih/kod/tür/adet) */
export function isStoredMidasTransaction(row) {
  const code = String(row?.code || '').trim().toLocaleUpperCase('tr');
  const type = row?.type === 'SAT' ? 'SAT' : 'AL';
  const id = String(row?.sourceId || '');
  if (id && midasTx.some((tx) => tx.sourceId === id)) return true;
  const core = transactionCoreFingerprint({ date: row?.date, code, type, units: row?.units });
  return midasTx.some((tx) => transactionCoreFingerprint(tx) === core);
}

/** Midas işlemlerini ayrı localStorage anahtarında saklar; hesaba yalnızca sade kopyaları gider. */
export function addMidasTransactions(rows) {
  const manualFingerprints = new Set(state.tx.map(transactionFingerprint));
  const importedById = new Map(midasTx.filter((t) => t.sourceId).map((t) => [t.sourceId, t]));
  const importedWithoutIdByCore = new Map();
  for (const tx of midasTx.filter((t) => !t.sourceId)) {
    const key = transactionCoreFingerprint(tx);
    if (!importedWithoutIdByCore.has(key)) importedWithoutIdByCore.set(key, []);
    importedWithoutIdByCore.get(key).push(tx);
  }
  const importedFingerprintsWithoutId = new Set(
    midasTx.filter((t) => !t.sourceId).map(transactionFingerprint),
  );
  const batchIds = new Set();
  const batchFingerprintsWithoutId = new Set();
  const profile = state.activeProfile;
  let added = 0, updated = 0, skipped = 0;
  const incomingSiblings = new Set((rows || []).filter((tx) => Number(tx.price) !== 1)
    .map((tx) => [String(tx.date || ''), String(tx.code || '').trim().toLocaleUpperCase('tr'), tx.type === 'SAT' ? 'SAT' : 'AL', Number(tx.units)].join('|')));
  for (const tx of rows || []) {
    const record = {
      id: `midas-${uid()}`,
      profile,
      source: 'midas',
      sourceId: String(tx.sourceId || ''),
      date: String(tx.date || ''),
      time: String(tx.time || ''),
      code: String(tx.code || '').trim().toLocaleUpperCase('tr'),
      type: tx.type === 'SAT' ? 'SAT' : 'AL',
      units: Number(tx.units),
      price: Number(tx.price),
      currency: tx.currency === 'USD' ? 'USD' : tx.currency === 'TRY' ? 'TRY' : '',
      fee: Number(tx.fee || 0),
      withholdingTax: Number(tx.withholdingTax || 0),
      note: tx.note || 'Midas aktarımı',
    };
    if (!record.date || !record.code || !(record.units > 0) || !(record.price > 0)) { skipped += 1; continue; }
    if (isPhantomMidasFill(record, incomingSiblings)) { skipped += 1; continue; }
    if (GENERIC_CRYPTO_CODES.has(record.code.toLocaleUpperCase('en-US'))) { skipped += 1; continue; }
    const fingerprint = transactionFingerprint(record);
    if (manualFingerprints.has(fingerprint)) { skipped += 1; continue; }
    if (record.sourceId) {
      if (batchIds.has(record.sourceId)) { skipped += 1; continue; }
      batchIds.add(record.sourceId);
      const existing = importedById.get(record.sourceId);
      if (existing) {
        const changed = ['date', 'code', 'type', 'units', 'price', 'fee', 'withholdingTax'].some((key) => existing[key] !== record[key])
          || Boolean(record.currency && existing.currency !== record.currency)
          || Boolean(record.time && existing.time !== record.time);
        if (changed) {
          Object.assign(existing, record, {
            id: existing.id, profile: existing.profile,
            currency: record.currency || existing.currency || '',
            time: record.time || existing.time || '',
          });
          updated += 1;
        } else skipped += 1;
        continue;
      }
    } else {
      const sameCore = importedWithoutIdByCore.get(transactionCoreFingerprint(record)) || [];
      if (sameCore.length === 1) {
        const existing = sameCore[0];
        const changed = existing.price !== record.price || existing.fee !== record.fee
          || Number(existing.withholdingTax || 0) !== record.withholdingTax
          || Boolean(record.currency && existing.currency !== record.currency)
          || Boolean(record.time && existing.time !== record.time);
        if (changed) {
          Object.assign(existing, record, {
            id: existing.id, profile: existing.profile,
            currency: record.currency || existing.currency || '',
            time: record.time || existing.time || '',
          });
          updated += 1;
        } else skipped += 1;
        continue;
      }
      if (sameCore.length > 1 || importedFingerprintsWithoutId.has(fingerprint)
        || batchFingerprintsWithoutId.has(fingerprint)) { skipped += 1; continue; }
      batchFingerprintsWithoutId.add(fingerprint);
      importedFingerprintsWithoutId.add(fingerprint);
    }
    midasTx.push(record);
    added += 1;
  }
  if (added || updated) persistMidasTransactions();
  return { added, updated, skipped };
}

export function addTransaction(tx) {
  const record = {
    id: uid(),
    profile: state.activeProfile,
    ...tx,
    code: String(tx.code || '').trim().toLocaleUpperCase('tr'),
    units: Number(tx.units),
    price: Number(tx.price),
    fee: Number(tx.fee || 0),
    withholdingTax: Number(tx.withholdingTax || 0),
  };
  state.tx.push(record);
  persist();
  return record;
}

export function updateTransaction(id, patch) {
  const t = [...state.tx, ...midasTx].find((x) => x.id === id);
  if (!t) return false;
  Object.assign(t, patch);
  t.units = Number(t.units);
  t.price = Number(t.price);
  t.fee = Number(t.fee || 0);
  t.withholdingTax = Number(t.withholdingTax || 0);
  if (t.source === 'midas') persistMidasTransactions();
  else persist();
  return true;
}

export function removeTransaction(id) {
  const before = state.tx.length;
  state.tx = state.tx.filter((t) => t.id !== id);
  const midasBefore = midasTx.length;
  midasTx = midasTx.filter((t) => t.id !== id);
  if (state.tx.length !== before) persist();
  else if (midasTx.length !== midasBefore) persistMidasTransactions();
}

export const allTransactions = () => [...state.tx, ...withoutPhantomFills(midasTx)];

/* --------------------------------------------------------------------- ayarlar */

export const settings = () => state.settings;

// Takip başlangıcı: site bu günden önceki hiçbir veriyi (değer kaydı, para girişi, gerçekleşen
// K/Z, aylık akış, rapor, temettü, işlem listesi) göstermez. Eski işlemler yalnızca açık
// pozisyonların maliyet hesabı için saklanır.
export const trackingStart = () => state.settings?.trackingStart || null;
// Takip başlangıcı günündeki pozisyon değerleri: kartlardaki "Toplam" K/Z bu değerlerden ölçülür.
export const trackingBaseline = () => state.trackingBaseline || null;
export function setTrackingBaseline(date, rows) {
  if (!date || !rows || !Object.keys(rows).length) return false;
  const current = state.trackingBaseline;
  if (current?.date === date && JSON.stringify(current.rows) === JSON.stringify(rows)) return false;
  // Gün içinde fiyat değiştikçe güncellenir; buluta en fazla 10 dakikada bir yazılır.
  const last = Date.parse(current?.at || '') || 0;
  state.trackingBaseline = { date, rows, at: new Date().toISOString() };
  if (current?.date !== date || Date.now() - last >= 10 * 60_000) persist();
  return true;
}
/**
 * Takip başlangıç değeri kartların başlangıç anıyla aynı olsun: başlangıç günü bittikten sonra
 * bir kez, o günün pozisyon değerleri + nakit başlangıç değeri yapılır. Böylece özet bandındaki
 * toplam kazanç, Fon/ETF/Kripto kartlarındaki "Toplam" kazançların toplamına eşit olur.
 */
/** Başlangıç günü boyunca o anki nakit de başlangıç fotoğrafına yazılır. */
export function setTrackingBaselineCash(cash) {
  const base = state.trackingBaseline;
  if (!base || base.date !== trackingStart() || !Number.isFinite(cash)) return;
  if (Math.abs((base.cash ?? -1) - cash) < 0.01) return;
  state.trackingBaseline = { ...base, cash: Math.round(cash * 100) / 100 };
}

export function alignTrackingStartValue(value) {
  const base = state.trackingBaseline;
  const start = trackingStart();
  if (!base || !start || base.date !== start || base.alignedAt || !(value > 0)) return false;
  state.valueHistory = { ...(state.valueHistory || {}), [start]: Math.round(value * 100) / 100 };
  state.trackingBaseline = { ...base, alignedAt: new Date().toISOString(), startValue: Math.round(value * 100) / 100 };
  persist();
  return true;
}

// Midas toplamı − pozisyonlar = nakit. Tarama başına bir kez hesaplanıp sabitlenir; her açılışta
// güncel kurla yeniden hesaplanınca birkaç TL oynuyor ve kazanç rakamlarını kaydırıyordu.
export const scanCash = (key) => (key && state.midasScanCash?.key === key ? state.midasScanCash.cash : null);
export function setScanCash(key, cash) {
  if (!key || !Number.isFinite(cash)) return;
  if (state.midasScanCash?.key === key) return;
  state.midasScanCash = { key, cash: Math.round(cash * 100) / 100 };
  persist();
}
/**
 * Gün başı pozisyonları: her günün son bilinen adetleri ve Midas toplam maliyetleri saklanır;
 * ertesi gün bunlar "açılış" olur. Gün içinde adet artmışsa yeni adetlerin günlük kazancı
 * dünkü kapanıştan değil gerçek alış maliyetinden (Midas maliyet artışı) hesaplanır.
 */
export function recordDayPositions(today, rows, scanAt = null) {
  if (!today || !rows || !Object.keys(rows).length) return;
  const current = state.positionDays;
  if (current?.date === today) {
    const changed = Object.keys(rows).length !== Object.keys(current.rows || {}).length
      || Object.entries(rows).some(([code, row]) => Math.abs((current.rows?.[code]?.units ?? -1) - row.units) > 1e-9)
      || (scanAt || null) !== (current.scanAt || null);
    state.positionDays = { date: today, rows, scanAt: scanAt || null };
    if (changed) persist();
    return;
  }
  if (current?.date && current.date < today) {
    state.positionOpen = { date: today, from: current.date, rows: current.rows, scanAt: current.scanAt || null };
  }
  state.positionDays = { date: today, rows, scanAt: scanAt || null };
  persist();
}
/** ISO zamanının İstanbul günü (YYYY-MM-DD). */
const istanbulDay = (iso) => {
  const time = Date.parse(iso || '');
  return Number.isFinite(time) ? new Date(time + 3 * 3600000).toISOString().slice(0, 10) : null;
};
export function dayOpeningRows(today, previousTradingDay) {
  if (state.positionOpen?.date === today) {
    // Gün başı adetleri önceki işlem gününden eski bir taramadan geliyorsa (örn. 12 gün
    // taranmadı) artan adetlerin bugün alındığı bilinemez; "bugün alındı" sayılmaz.
    const scanDay = istanbulDay(state.positionOpen.scanAt);
    if (scanDay && previousTradingDay && scanDay < previousTradingDay) return null;
    return state.positionOpen.rows;
  }
  // İlk gün: önceki işlem gününün takip başlangıcı fotoğrafı açılış sayılır.
  const base = state.trackingBaseline;
  if (base?.date && base.date === previousTradingDay && !(state.positionDays?.date && state.positionDays.date < today)) return base.rows;
  return null;
}
// FIFO alış partileri (stopaj için): Midas işlem geçmişi yalnızca PC'de olduğu için
// PC'nin çıkardığı partiler hesaba yazılır; telefon aynı partilerle hesaplar.
export const fifoLotsCloud = () => state.fifoLotsCloud?.funds || null;
export function syncFifoLots(funds) {
  const current = state.fifoLotsCloud?.funds;
  if (current && JSON.stringify(current) === JSON.stringify(funds)) return false;
  state.fifoLotsCloud = { funds, at: new Date().toISOString() };
  persist();
  return true;
}

// Başlangıçtan beri maliyet defteri: kartlar ve satışların kârı aynı başlangıç değerinden
// ölçülür. Midas işlemleri yalnızca PC'de olduğu için PC hesaplar ve hesaba yazar.
export const sinceStartLedger = () => state.sinceStartLedgerCloud || null;
export function syncSinceStartLedger(ledger) {
  const slim = JSON.stringify(ledger);
  if (state.sinceStartLedgerCloud && JSON.stringify({ ...state.sinceStartLedgerCloud, at: undefined }) === JSON.stringify({ ...ledger, at: undefined })) return false;
  state.sinceStartLedgerCloud = { ...JSON.parse(slim), at: new Date().toISOString() };
  persist();
  return true;
}
/**
 * Sunucunun kaydettiği günlük değerlerden yalnızca EKSİK günleri doldurur (bugün hariç;
 * cihazın kaydettiği değerlerin üzerine yazmaz). Doldurulan gün sayısını döndürür.
 */
/**
 * Tasfiyedeki fonlar hesaplardan çıkarıldı: daha önce kaydedilmiş günlük değerler, takip başlangıç
 * değeri ve aylık fotoğraflar bir kez (bütün cihazlarda aynı) bu fonların değeri kadar düşürülür.
 * amount: bu fonların takip başlangıcındaki değeri (adet × birim fiyat; tasfiyede sabit).
 */
export function excludeFrozenFromRecords(codes, amount, today) {
  if (state.frozenExcluded || !(amount > 0) || !Array.isArray(codes) || !codes.length) return false;
  const round = (value) => Math.round(value * 100) / 100;
  // Geri dönülebilsin diye dönüşümden önceki değerler saklanır.
  const before = { valueHistory: { ...(state.valueHistory || {}) }, startValue: state.trackingBaseline?.startValue ?? null };
  const history = { ...(state.valueHistory || {}) };
  for (const [date, value] of Object.entries(history)) {
    if (value > amount) history[date] = round(value - amount);
  }
  state.valueHistory = history;
  if (state.trackingBaseline && state.trackingBaseline.startValue > amount) {
    state.trackingBaseline = { ...state.trackingBaseline, startValue: round(state.trackingBaseline.startValue - amount) };
  }
  const snapshots = { ...(state.monthlySnapshots || {}) };
  for (const [month, snap] of Object.entries(snapshots)) {
    if (!snap || snap.frozenCodes) continue;
    const frozenRows = (snap.rows || []).filter((row) => row.frozen || codes.includes(row.code));
    const frozenValue = frozenRows.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
    snapshots[month] = {
      ...snap,
      total: round((Number(snap.total) || 0) - frozenValue),
      frozenValue: round(frozenValue),
      frozenCodes: frozenRows.map((row) => row.code),
      rows: (snap.rows || []).filter((row) => !frozenRows.includes(row)),
    };
  }
  state.monthlySnapshots = snapshots;
  // Sunucunun bu tarihten önce kaydettiği değerler tasfiyedekileri içerir; doldururken düşülür.
  state.frozenExcluded = { at: today, amount: round(amount), codes: [...codes], before };
  persist();
  return true;
}

export function fillValueGaps(rows, today) {
  const history = { ...(state.valueHistory || {}) };
  let added = 0;
  for (const row of rows || []) {
    const date = String(row?.date || '').slice(0, 10);
    let value = Math.round(Number(row?.value) * 100) / 100;
    // Tasfiyedekilerin çıkarıldığı günden önceki sunucu kayıtları onları içerir.
    if (state.frozenExcluded && date < state.frozenExcluded.at) value = Math.round((value - state.frozenExcluded.amount) * 100) / 100;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(value > 0) || date >= today || history[date] > 0) continue;
    if (!afterTrackingStart(date)) continue;
    history[date] = value;
    added += 1;
  }
  if (added) {
    state.valueHistory = history;
    persist();
  }
  return added;
}
export const afterTrackingStart = (date) => { const start = trackingStart(); return !start || String(date || '') >= start; };

export function setSetting(key, value) {
  state.settings[key] = value;
  persist();
}

/* ------------------------------------------------------------- yedekle / geri yükle */

export function exportJSON() {
  // Yedek alındığı anı sakla ki kullanıcıya "en son ne zaman yedekledin"
  // hatırlatması yapılabilsin.
  const metin = JSON.stringify({ ...state, midasTx, exportedAt: new Date().toISOString() }, null, 2);
  state.settings.lastBackup = new Date().toISOString().slice(0, 10);
  persist();
  return metin;
}

/** Son yedekten bu yana geçen gün; hiç yedek alınmadıysa null. */
export function daysSinceBackup() {
  const son = state.settings.lastBackup;
  if (!son) return null;
  return Math.floor((Date.now() - new Date(`${son}T00:00:00`).getTime()) / 86400000);
}

/** Yedeği içe aktarır. mode: 'replace' | 'merge' */
export function importJSON(text, mode = 'replace') {
  const parsed = JSON.parse(text);
  if (!parsed || !Array.isArray(parsed.tx)) throw new Error('Dosya bir portföy yedeği değil.');

  if (mode === 'merge') {
    const existing = new Set(state.tx.map((t) => t.id));
    let added = 0;
    for (const t of parsed.tx) {
      if (existing.has(t.id)) continue;
      state.tx.push({ ...t, id: uid(), profile: state.activeProfile });
      added += 1;
    }
    const knownMidas = new Set(midasTx.map(transactionFingerprint));
    let midasAdded = 0;
    for (const t of Array.isArray(parsed.midasTx) ? parsed.midasTx : []) {
      const fingerprint = transactionFingerprint(t);
      if (knownMidas.has(fingerprint)) continue;
      midasTx.push({ ...t, id: `midas-${uid()}`, profile: state.activeProfile, source: 'midas' });
      knownMidas.add(fingerprint);
      midasAdded += 1;
    }
    persist();
    if (midasAdded) persistMidasTransactions();
    return added;
  }

  state = migrate(parsed);
  // Yedekten geri yükleme yeni bir dönem başlatır: bulutta ve öbür cihazlarda bu durum geçerli olur.
  state.syncEpoch = Date.now();
  if (Array.isArray(parsed.midasTx)) midasTx = parsed.midasTx;
  adoptCloudMidasSnapshot();
  adoptCloudLiveQuotes();
  // Midas kayıtları bu tarayıcıdaysa hesaptaki kopya buradakiyle aynı tutulur.
  if (!Array.isArray(parsed.midasTx)) refreshMidasTxCloud();
  persist();
  if (Array.isArray(parsed.midasTx)) persistMidasTransactions();
  return state.tx.length;
}

/**
 * Buluttaki durumu bu cihazdakiyle birleştirip uygular (bkz. sync-merge.js). Bu cihazda buluttakinden yeni
 * bilgi kaldıysa (ör. eski bir cihazın yazımı onu silmişse) true döner: birleşik durum buluta yazılmalı.
 */
export function adoptCloudState(remoteState) {
  const remote = migrate(remoteState);
  const merged = migrate(mergeStates(state, remote));
  const differs = JSON.stringify(merged) !== JSON.stringify(remote);
  state = merged;
  synced = cloneState(state);
  adoptCloudMidasSnapshot();
  adoptCloudLiveQuotes();
  // Midas kayıtları bu tarayıcıdaysa hesaptaki kopyası buradakiyle aynı tutulur.
  const txChanged = refreshMidasTxCloud();
  persist({ stamp: false });
  return differs || txChanged;
}

export function resetAll() {
  state = defaultState();
  // Sıfırlama yeni bir dönem başlatır: öbür cihazlardaki eski kayıtlar geri gelmez.
  state.syncEpoch = Date.now();
  midasTx = [];
  persist();
  persistMidasTransactions();
}
