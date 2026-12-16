/* Kalıcı durum: profiller, işlemler, ayarlar.

   Ana portföy durumu localStorage'dadır ve oturum açıldığında app.js üzerinden
   Supabase'e eşitlenir. Midas içe aktarımları ayrı anahtarda yerel tutulur. */

import { stampChanges, mergeStates, recomputeDetectedAmounts, withBaseAmounts } from './sync-merge.js';
import { tradingDateFor, createValueRecords } from './store-values.js';
import { createFlowRecords } from './store-flows.js';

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

/* Toplam değer geçmişi store-values.js'te; para giriş/çıkışı, geç tarama düzeltmesi, tahvil ve
   temettü kayıtları store-flows.js'te. Dosyanın sonunda bu durumla kurulup buradan dışa aktarılır. */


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

/**
 * Günlük bildirimin (scripts/daily_push.py) paneldeki toplamı bulabilmesi için: TL nakit, dolar nakit
 * (adet) ve tahvillerin değer planı. Yalnızca değişince kaydedilir (hesaba eşitlenir).
 */
export function setPushTotals(totals) {
  if (!totals || JSON.stringify(state.pushTotals || null) === JSON.stringify(totals)) return;
  state.pushTotals = totals;
  persist();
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

/* -------------------------------------------- değer geçmişi ve para hareketleri */

// store-values.js ve store-flows.js fonksiyonları bu dosyanın durumuyla kurulur: testlerde her cihazın
// (store.js'in ayrı kopyası) kendi durumu olur. Getter, içe aktarma/sıfırlamadan sonraki yeni durumu verir.
const records = {
  get state() { return state; },
  persist, afterTrackingStart, uid, isPhantomMidasFill, istanbulDay, GENERIC_CRYPTO_CODES,
};
const {
  valueHistory, recordPortfolioValue, settleRecordedValues, monthlySnapshots, recordMonthlySnapshot,
  setPortfolioValue, removePortfolioValue,
} = createValueRecords(records);
const {
  cashflows, midasBaselineState, pendingCashflow, attachBaselineBook, updateMidasBaseline,
  confirmPendingCashflow, revisePendingCashflow, rejectPendingCashflow, scanRebuild, recordScanTrades,
  addScanWindows, applyScanCorrections, removeCashflow, addManualCashflow, manualCashflowsBetween,
  bonds, addBond, updateBond, removeBond, dividends, addDividend, removeDividend, dividendsBetween,
} = createFlowRecords(records);
export {
  tradingDateFor, valueHistory, recordPortfolioValue, settleRecordedValues, monthlySnapshots,
  recordMonthlySnapshot, setPortfolioValue, removePortfolioValue, cashflows, midasBaselineState,
  pendingCashflow, attachBaselineBook, updateMidasBaseline, confirmPendingCashflow,
  revisePendingCashflow, rejectPendingCashflow, scanRebuild, recordScanTrades, addScanWindows,
  applyScanCorrections, removeCashflow, addManualCashflow, manualCashflowsBetween, bonds, addBond,
  updateBond, removeBond, dividends, addDividend, removeDividend, dividendsBetween,
};
