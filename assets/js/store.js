/* Kalıcı durum: profiller, işlemler, ayarlar.

   Ana portföy durumu localStorage'dadır ve oturum açıldığında app.js üzerinden
   Supabase'e eşitlenir. Midas içe aktarımları ayrı anahtarda yerel tutulur. */

import { stampChanges, mergeStates, recomputeDetectedAmounts, withBaseAmounts } from './sync-merge.js';
import { tradingDateFor, createValueRecords } from './store-values.js';
import { createFlowRecords } from './store-flows.js';
import { createMidasSnapshot } from './store-midas.js';
import { planMidasMerge, missingTrades, absentTrades, samePrice, tradeKey } from './midas-merge.js';
import { createTrackingRecords } from './store-tracking.js';

const KEY = 'tefas-portfoy-v1';
// Midas'tan içe aktarılan işlemler yerel kalır; hesaba yalnızca sade kopyaları (midasTxCloud) yazılır.
const MIDAS_KEY = 'tefas-midas-import-v1';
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
    settings: { riskFree: 40, costMethod: 'ortalama', bondCouponTaxPct: 0 },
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
// Midas hesap fotoğrafı ve canlı fiyatlar store-midas.js'te; bu cihazın durumuyla kurulur.
const {
  getMidasAccountSnapshot, saveMidasAccountSnapshot, ensureMidasPositionsSynced, saveMidasLiveQuotes,
  adoptCloudMidasSnapshot, adoptCloudLiveQuotes, dropStaleQuotes, clearMidasSnapshot,
} = createMidasSnapshot({ get state() { return state; }, persist, GENERIC_CRYPTO_CODES });
export { getMidasAccountSnapshot, saveMidasAccountSnapshot, ensureMidasPositionsSynced, saveMidasLiveQuotes };

function loadMidasTransactions() {
  try {
    const value = JSON.parse(localStorage.getItem(MIDAS_KEY));
    return Array.isArray(value) ? value.filter((tx) => !(tx?.source === 'midas'
      && GENERIC_CRYPTO_CODES.has(String(tx.code || '').toLocaleUpperCase('en-US')))) : [];
  } catch {
    return [];
  }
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

function refreshMidasTxCloud({ superseded = [], intended = false } = {}) {
  if (!midasTx.length) return false;
  const next = midasTxForCloud();
  if (JSON.stringify(next) === JSON.stringify(state.midasTxCloud || null)) return false;
  noteDroppedTrades(state.midasTxCloud || [], next, superseded, intended);
  state.midasTxCloud = next;
  persist({ notify: false });
  return true;
}

const DROPPED_DAYS = 60;

/**
 * Hesaptaki kopyadan kullanıcı silmeden düşen işlemler (ör. eski kayıtları tutan başka bir bilgisayar
 * üstüne yazdı) veri kontrolünde uyarılmak üzere saklanır; işlem geri gelince listeden çıkar.
 */
function noteDroppedTrades(previous, next, superseded, intended) {
  const now = new Date();
  const since = new Date(now.getTime() - DROPPED_DAYS * 86400000).toISOString();
  const removed = new Set(state.midasTxRemoved || []);
  const lost = intended ? [] : missingTrades(previous, [...next, ...superseded]).filter((t) => !removed.has(tradeKey(t)));
  const rows = missingTrades([...(state.midasTxDropped || []), ...lost.map((t) => ({ ...t, lostAt: now.toISOString() }))], next)
    .filter((t) => t.lostAt >= since && !removed.has(tradeKey(t))).slice(-100);
  if (rows.length) state.midasTxDropped = rows;
  else delete state.midasTxDropped;
}

/**
 * Midas işlemleri, her cihazda aynı: hesaptaki kopya, henüz yoksa bu cihazdaki kayıtlar. Telefonda cihaz kaydı
 * olmadığı için bugün satılan varlığın kazancı günlük toplamdan düşüyordu (Aralık 2026).
 */
export function accountTrades() {
  const trades = state.midasTxCloud?.length ? state.midasTxCloud : withoutPhantomFills(midasTx);
  return trades.filter((tx) => !GENERIC_CRYPTO_CODES.has(String(tx.code || '').toLocaleUpperCase('en-US')))
    .map((tx) => ({ ...tx, source: 'midas' }));
}

/** Veri kontrolünün baktığı işlem kayıtları (hesaptaki kopya; telefonda da aynıdır). */
export const tradeRecords = () => ({
  trades: state.midasTxCloud || [], scanTrades: scanRebuild().trades,
  dropped: state.midasTxDropped || [], removed: state.midasTxRemoved || [],
  manual: state.tx, lastRead: state.midasLastRead || {},
});

/**
 * Son emir okumasının dökümü (summarizeRead); eksik okuma her cihazda veri kontrolünde görünür. account: 'stock' | 'crypto'.
 * Yalnızca yeni sayfaları okuyan bir okuma, önceki okumanın bildirdiği eksiği gideremez; o bildirim kalır.
 */
export function recordMidasRead(account, read) {
  const previous = state.midasLastRead?.[account];
  if (previous && !previous.complete && read.complete && read.stoppedEarly) return;
  state.midasLastRead = { ...(state.midasLastRead || {}), [account]: read };
  persist();
}

/** Kullanıcının kendi sildiği Midas işlemleri: veri kontrolü bunları eksik saymaz. */
function rememberRemoved(trades) {
  if (trades.length) state.midasTxRemoved = [...new Set([...(state.midasTxRemoved || []), ...trades.map(tradeKey)])].slice(-300);
}

/** Fiyat listesinde olmayan varlığın para birimi: Midas işleminde yazan. */
export function midasTradeCurrency(code) {
  const same = (tx) => tx.code === code && tx.currency;
  return (midasTx.find(same) || (state.midasTxCloud || []).find(same))?.currency || '';
}

/** Bulut durumu yüklendikten sonra çağrılır: hesaptaki Midas işlem kopyası eksik ya da eskiyse günceller. */
export function ensureMidasTxSynced() {
  const changed = refreshMidasTxCloud();
  if (changed) listeners.forEach((fn) => fn(state));
  return changed;
}

/** change: { superseded: düzeltilen kayıtların eski hâli, intended: kullanıcı kendisi sildi } */
function persistMidasTransactions(change = {}) {
  try {
    localStorage.setItem(MIDAS_KEY, JSON.stringify(midasTx));
  } catch (err) {
    console.error('Midas işlemleri bu tarayıcıya kaydedilemedi', err);
  }
  refreshMidasTxCloud(change);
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

/* Toplam değer geçmişi store-values.js'te; para giriş/çıkışı, geç tarama düzeltmesi, tahvil ve
   temettü kayıtları store-flows.js'te; takip başlangıcı fotoğrafı, gün başı adetleri, FIFO partileri ve
   başlangıçtan beri defter store-tracking.js'te. Dosyanın sonunda bu durumla kurulup buradan dışa aktarılır. */


/* -------------------------------------------------------------------- işlemler */

/**
 * Midas okuyucusu bazı emirleri ikinci bir satırdan fiyatı "1" olarak da
 * okuyor (ör. BIMAS 413,25 TL'nin yanında BIMAS 1 TL). Fiyatı tam 1 olan Midas
 * kaydı; aynı gün/kod/yön/adette gerçek fiyatlı eşi varsa ya da varlığın
 * bilinen fiyatından çok uzaksa hatalı sayılır.
 */
let referencePrice = () => null;
export function setReferencePriceLookup(fn) { referencePrice = typeof fn === 'function' ? fn : () => null; }
// İşlem fiyatı o varlığın o günkü fiyatına uyuyor mu (data.js kurar); kodu yanlış okunan emri bulmak için.
let tradePriceFits = () => null;
export function setTradePriceCheck(fn) { tradePriceFits = typeof fn === 'function' ? fn : () => null; }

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
  if (phantomFills) persistMidasTransactions({ intended: true });
  const staleQuotes = dropStaleQuotes();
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

/** Okunan Midas satırlarını kayıt biçimine çevirir; eksik, hatalı ve iki kez okunmuş satırları ayıklar. */
function midasRecords(rows) {
  // Elle girilmiş işlem Midas'ta da okunursa iki kez yazılmaz. Elle girilende fiyat kuruşa yuvarlı, kesinti
  // farklı olabilir; her elle giriş en fazla bir emrin karşılığıdır.
  const manual = [...state.tx];
  const typedByHand = (record) => {
    const index = manual.findIndex((tx) => tradeKey(tx) === tradeKey(record) && samePrice(tx.price, record.price));
    if (index >= 0) manual.splice(index, 1);
    return index >= 0;
  };
  const siblings = new Set((rows || []).filter((tx) => Number(tx.price) !== 1)
    .map((tx) => [String(tx.date || ''), String(tx.code || '').trim().toLocaleUpperCase('tr'), tx.type === 'SAT' ? 'SAT' : 'AL', Number(tx.units)].join('|')));
  const ids = new Set();
  const seen = new Map();
  const records = [];
  const sourceRows = new Map();                // kayıt → Midas'tan okunan satır (önizlemede gösterilir)
  let skipped = 0;
  for (const tx of rows || []) {
    const record = {
      id: `midas-${uid()}`,
      profile: state.activeProfile,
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
    const fingerprint = transactionFingerprint(record);
    // Aynı satır iki kez okunmuşsa (kimliği ya da saati aynı, veya birinde saat yok) tek işlemdir;
    // saatleri farklı iki özdeş emir iki ayrı işlemdir.
    const twice = (record.sourceId && ids.has(record.sourceId)) || (seen.get(fingerprint) || []).some((other) => (
      record.sourceId && other.sourceId ? false : !record.time || !other.time || record.time === other.time));
    if (!record.date || !record.code || !(record.units > 0) || !(record.price > 0)
      || isPhantomMidasFill(record, siblings) || GENERIC_CRYPTO_CODES.has(record.code.toLocaleUpperCase('en-US'))
      || twice) { skipped += 1; continue; }
    if (record.sourceId) ids.add(record.sourceId);
    seen.set(fingerprint, [...(seen.get(fingerprint) || []), record]);
    if (typedByHand(record)) { skipped += 1; continue; }
    sourceRows.set(record, tx);
    records.push(record);
  }
  return { records, sourceRows, skipped };
}

/** Okunan satırlar kaydedilirse ne olacağı (hiçbir şey değiştirmez); alanları için bkz. planMidasMerge. */
export function previewMidasTransactions(rows) {
  const { records, sourceRows, skipped } = midasRecords(rows);
  return { ...planMidasMerge(midasTx, records, tradePriceFits), sourceRows, skipped };
}

/**
 * Midas işlemlerini ayrı localStorage anahtarında saklar; hesaba yalnızca sade kopyaları gider.
 * Kayıtlı hiçbir işlem silinmez: yeni emir eklenir, aynı emrin kaydı düzeltilir (bkz. midas-merge.js).
 */
export function addMidasTransactions(rows) {
  const plan = previewMidasTransactions(rows);
  const superseded = [];
  let skipped = plan.skipped + plan.misread.length + plan.doubtful.length;
  for (const { existing, record } of [...plan.matched, ...plan.recoded]) {
    const next = {
      ...record, id: existing.id, profile: existing.profile, note: existing.note || record.note,
      sourceId: record.sourceId || existing.sourceId || '', time: record.time || existing.time || '',
      currency: record.currency || existing.currency || '',
      // Midas satırında kesinti okunamadıysa kayıttaki (elle girilmiş olabilir) korunur.
      fee: record.fee || Number(existing.fee || 0), withholdingTax: record.withholdingTax || Number(existing.withholdingTax || 0),
    };
    if (Object.keys(next).every((key) => existing[key] === next[key])) { skipped += 1; continue; }
    superseded.push({ ...existing });
    Object.assign(existing, next);
  }
  midasTx.push(...plan.added);
  const added = plan.added.length;
  const updated = superseded.length;
  if (added || updated) persistMidasTransactions({ superseded });
  return { added, updated, skipped, recoded: plan.recoded.length, misread: plan.misread.length };
}

/** Tam okumada Midas'ta bulunmayan kayıtlar, kullanıcı onaylarsa silinir. */
export function removeMidasTransactions(ids) {
  const chosen = new Set(ids || []);
  const removed = midasTx.filter((tx) => chosen.has(tx.id));
  if (!removed.length) return 0;
  midasTx = midasTx.filter((tx) => !chosen.has(tx.id));
  rememberRemoved(removed);
  persistMidasTransactions({ intended: true });
  return removed.length;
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
  const before = { ...t };
  Object.assign(t, patch);
  t.units = Number(t.units);
  t.price = Number(t.price);
  t.fee = Number(t.fee || 0);
  t.withholdingTax = Number(t.withholdingTax || 0);
  if (t.source === 'midas') {
    if (tradeKey(before) !== tradeKey(t)) rememberRemoved([before]);
    persistMidasTransactions({ superseded: [before] });
  } else persist();
  return true;
}

export function removeTransaction(id) {
  const before = state.tx.length;
  state.tx = state.tx.filter((t) => t.id !== id);
  if (state.tx.length !== before) persist();
  else removeMidasTransactions([id]);
}

export const allTransactions = () => [...state.tx, ...withoutPhantomFills(midasTx)];

/* --------------------------------------------------------------------- ayarlar */

export const settings = () => state.settings;

// Takip başlangıcı: site bu günden önceki hiçbir veriyi (değer kaydı, para girişi, gerçekleşen
// K/Z, aylık akış, rapor, temettü, işlem listesi) göstermez. Eski işlemler yalnızca açık
// pozisyonların maliyet hesabı için saklanır.
export const trackingStart = () => state.settings?.trackingStart || null;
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
  state.settings.lastBackup = istanbulDay(new Date().toISOString());
  persist();
  return metin;
}

/** Son yedekten bu yana geçen gün (İstanbul gününe göre); hiç yedek alınmadıysa null. */
export function daysSinceBackup() {
  const son = state.settings.lastBackup;
  if (!son) return null;
  return Math.round((Date.parse(istanbulDay(new Date().toISOString())) - Date.parse(son)) / 86400000);
}

/**
 * Yedeği içe aktarır. mode: 'replace' (her şeyin yerine yedek geçer) | 'merge' (yalnızca hesapta olmayan alım
 * satımlar eklenir). Döner: replace'te toplam, merge'de eklenen işlem sayısı.
 */
export function importJSON(text, mode = 'replace') {
  const parsed = JSON.parse(text);
  if (!parsed || !Array.isArray(parsed.tx)) throw new Error('Dosya bir portföy yedeği değil.');

  if (mode === 'merge') {
    const midasRows = new Set(Array.isArray(parsed.midasTx) ? parsed.midasTx : []);
    const absent = absentTrades([...parsed.tx, ...midasRows], [...state.tx, ...midasTx]);
    // Kimlik korunur ki aynı yedek yeniden birleştirilince kayıt (düzeltilmiş olsa da) tanınsın. Silinen kaydın
    // kimliği yeniden kullanılmaz: eşitleme onu her cihazda silinmiş sayar.
    const deleted = new Set(state.deletedTxIds || []);
    const typed = absent.filter((t) => !midasRows.has(t));
    const imported = absent.filter((t) => midasRows.has(t));
    state.tx.push(...typed.map((t) => ({
      ...t, id: t.id && !deleted.has(t.id) ? t.id : uid(), profile: state.activeProfile,
    })));
    midasTx.push(...imported.map((t) => ({
      ...t, id: t.id || `midas-${uid()}`, profile: state.activeProfile, source: 'midas',
    })));
    persist();
    if (imported.length) persistMidasTransactions();
    return absent.length;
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
  if (Array.isArray(parsed.midasTx)) persistMidasTransactions({ intended: true });
  return state.tx.length + midasTx.length;
}

/**
 * Buluttaki durumu bu cihazdakiyle birleştirip uygular (bkz. sync-merge.js). Bu cihazda buluttakinden yeni
 * bilgi kaldıysa (ör. eski bir cihazın yazımı onu silmişse) true döner: birleşik durum buluta yazılmalı.
 */
export function adoptCloudState(remoteState) {
  const remote = migrate(remoteState);
  // Başka bir cihazda "Tüm Verileri Sil" denmişse bu tarayıcıdaki Midas kayıtları da silinir; yoksa hesaba geri yazılırdı.
  if (remote.resetEpoch && remote.resetEpoch === remote.syncEpoch && remote.resetEpoch > Number(state.syncEpoch || 0)) {
    clearMidasRecords();
  }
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

/** Midas'ın bu tarayıcıda ayrı anahtarlarda duran kayıtları: işlemler ve hesap fotoğrafı. */
function clearMidasRecords() {
  midasTx = [];
  try { localStorage.setItem(MIDAS_KEY, '[]'); } catch { /* bellekteki silindi */ }
  clearMidasSnapshot();
}

export function resetAll() {
  state = defaultState();
  // Sıfırlama yeni bir dönem başlatır: öbür cihazlardaki eski kayıtlar geri gelmez (bkz. adoptCloudState).
  state.syncEpoch = Date.now();
  state.resetEpoch = state.syncEpoch;
  clearMidasRecords();
  persist();
  persistMidasTransactions();
}

/* -------------------------------------------- değer geçmişi ve para hareketleri */

/** ISO zamanının İstanbul günü (YYYY-MM-DD). */
const istanbulDay = (iso) => {
  const time = Date.parse(iso || '');
  return Number.isFinite(time) ? new Date(time + 3 * 3600000).toISOString().slice(0, 10) : null;
};

// store-values.js, store-flows.js ve store-tracking.js fonksiyonları bu dosyanın durumuyla kurulur: testlerde
// her cihazın (store.js'in ayrı kopyası) kendi durumu olur. Getter, içe aktarma/sıfırlamadan sonraki yeni durumu verir.
const records = {
  get state() { return state; },
  persist, trackingStart, afterTrackingStart, uid, isPhantomMidasFill, istanbulDay, GENERIC_CRYPTO_CODES, tradePriceFits,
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
const {
  trackingBaseline, setTrackingBaseline, setTrackingBaselineCash, alignTrackingStartValue, setPushTotals,
  scanCash, setScanCash, recordDayPositions, dayOpeningRows, fifoLotsCloud, syncFifoLots, sinceStartLedger,
  syncSinceStartLedger, excludeFrozenFromRecords, fillValueGaps,
} = createTrackingRecords(records);
export {
  tradingDateFor, valueHistory, recordPortfolioValue, settleRecordedValues, monthlySnapshots,
  recordMonthlySnapshot, setPortfolioValue, removePortfolioValue, cashflows, midasBaselineState,
  pendingCashflow, attachBaselineBook, updateMidasBaseline, confirmPendingCashflow,
  revisePendingCashflow, rejectPendingCashflow, scanRebuild, recordScanTrades, addScanWindows,
  applyScanCorrections, removeCashflow, addManualCashflow, manualCashflowsBetween, bonds, addBond,
  updateBond, removeBond, dividends, addDividend, removeDividend, dividendsBetween,
  trackingBaseline, setTrackingBaseline, setTrackingBaselineCash, alignTrackingStartValue, setPushTotals,
  scanCash, setScanCash, recordDayPositions, dayOpeningRows, fifoLotsCloud, syncFifoLots, sinceStartLedger,
  syncSinceStartLedger, excludeFrozenFromRecords, fillValueGaps,
};
