/* Midas hesap fotoğrafı: son taramanın pozisyonları ve özeti, canlı fiyatlar ve bunların hesaba eşitlenen
   kopyaları (telefon ve günlük bildirim bunları kullanır). Fotoğraf bu tarayıcıda ayrı anahtarda durur.
   Her store.js kopyası (testlerde her cihaz) kendi fotoğrafını createMidasSnapshot ile kurar; diğer
   modüller bu fonksiyonları store.js üzerinden içe aktarır. */

import { readFromOrders } from './midas-merge.js';

const MIDAS_SNAPSHOT_KEY = 'tefas-midas-account-snapshot-v1';

/** store: { state (o anki durum), persist, GENERIC_CRYPTO_CODES } — store.js'in kendisi. */
export function createMidasSnapshot(store) {
  const { persist, GENERIC_CRYPTO_CODES } = store;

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

  let midasSnapshot = loadMidasSnapshot();
  if (midasSnapshot && !store.state.midasPositionsCloud) syncMidasPositionsToCloud();

  const getMidasAccountSnapshot = () => midasSnapshot;

  function saveMidasAccountSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    const hasStockUpdate = ['summary', 'positions', 'positionsCaptured']
      .some((key) => Object.prototype.hasOwnProperty.call(snapshot, key));
    const hasCryptoUpdate = ['cryptoSummary', 'cryptoPositions', 'cryptoPositionsCaptured']
      .some((key) => Object.prototype.hasOwnProperty.call(snapshot, key));
    const capturedAt = snapshot.capturedAt || new Date().toISOString();
    // Emir geçmişi tablosundan okunan liste varlık listesi değildir (bkz. midas-merge.js judgePositions).
    const stockCaptured = snapshot.positionsCaptured === true
      && Array.isArray(snapshot.positions) && !readFromOrders(snapshot.positions);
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
        // Toplam ve varlıklar aynı okumadan olmalı: yeni toplam eski listeyle birleşirse aradaki
        // fiyat farkı nakit sanılır. Saklanan bir liste varsa onun toplamı da kalır.
        const keepsPositions = prior.positionsSource === 'midas-visible-v1' && prior.positionsCaptured === true;
        const newSummary = summaryValid && !keepsPositions;
        midasSnapshot = {
          ...midasSnapshot,
          summary: newSummary ? snapshot.summary : prior.summary,
          summarySource: newSummary ? 'midas-visible-v1' : prior.summarySource,
          summaryCapturedAt: newSummary ? capturedAt : prior.summaryCapturedAt || null,
          positions: prior.positionsSource === 'midas-visible-v1' ? prior.positions : [],
          positionsCaptured: keepsPositions,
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
  function ensureMidasPositionsSynced() {
    if (!midasSnapshot) return false;
    const cloud = store.state.midasPositionsCloud;
    const localStock = midasSnapshot.stockCapturedAt || '';
    const localCrypto = midasSnapshot.cryptoCapturedAt || '';
    const stale = !cloud || !store.state.midasSnapshotCloud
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
    store.state.midasPositionsCloud = {
      positions: midasSnapshot.positionsSource === 'midas-visible-v1' ? slim(midasSnapshot.positions) : [],
      cryptoPositions: midasSnapshot.cryptoPositionsSource === 'midas-visible-v1' ? slim(midasSnapshot.cryptoPositions) : [],
      stockCapturedAt: midasSnapshot.stockCapturedAt || null,
      cryptoCapturedAt: midasSnapshot.cryptoCapturedAt || null,
    };
    // Diğer cihazlar (telefon) Midas'ı okuyamaz: panelin kullandığı tam pozisyon
    // tablosu hesaba yazılır. Canlı fiyatlar ve tarama tanıları her cihazda yerel kalır.
    const { liveQuotes, liveQuotesCapturedAt, positionsDiagnostic, cryptoPositionsDiagnostic, ...portable } = midasSnapshot;
    store.state.midasSnapshotCloud = portable;
  }

  const snapshotStamp = (snapshot) => [snapshot?.stockCapturedAt, snapshot?.cryptoCapturedAt, snapshot?.summaryCapturedAt]
    .filter(Boolean).sort().at(-1) || '';

  /**
   * Hesaptaki Midas pozisyonları bu tarayıcıdakinden yeniyse (veya burada hiç
   * yoksa) yerel kopya olarak alınır. Böylece telefon, PC'de yapılan son Midas
   * taramasıyla aynı toplamı gösterir.
   */
  function adoptCloudMidasSnapshot() {
    const cloud = store.state.midasSnapshotCloud;
    if (!cloud || typeof cloud !== 'object') return false;
    if (midasSnapshot && snapshotStamp(midasSnapshot) >= snapshotStamp(cloud)) return false;
    midasSnapshot = { ...cloud, liveQuotes: midasSnapshot?.liveQuotes || {} };
    try { localStorage.setItem(MIDAS_SNAPSHOT_KEY, JSON.stringify(midasSnapshot)); } catch { /* bellekteki kopya yeterli */ }
    return true;
  }

  /** Fotoğrafı bu tarayıcıdan siler ("Tüm Verileri Sil"); hesaptaki kopyası durumla birlikte silinir. */
  function clearMidasSnapshot() {
    midasSnapshot = null;
    try { localStorage.removeItem(MIDAS_SNAPSHOT_KEY); } catch { /* bellekteki silindi */ }
  }

  /** Store recent market quotes separately from the last Midas account snapshot. */
  function saveMidasLiveQuotes(quotes) {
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
    const lastCloudQuotes = Date.parse(store.state.midasLiveQuotesCloud?.at || '') || 0;
    if (Date.now() - lastCloudQuotes >= 5 * 60_000) {
      store.state.midasLiveQuotesCloud = { at: midasSnapshot.liveQuotesCapturedAt, quotes: midasSnapshot.liveQuotes };
      persist();
    }
    return true;
  }

  /** Hesaptaki canlı fiyatlardan bu cihazdakinden yeni olanları alır. */
  function adoptCloudLiveQuotes() {
    const cloud = store.state.midasLiveQuotesCloud?.quotes;
    if (!midasSnapshot || !cloud || typeof cloud !== 'object') return false;
    const local = midasSnapshot.liveQuotes || {};
    const newer = Object.entries(cloud).filter(([code, quote]) =>
      Number(quote?.timestamp) > (Number(local[code]?.timestamp) || 0));
    if (!newer.length) return false;
    const at = [midasSnapshot.liveQuotesCapturedAt, store.state.midasLiveQuotesCloud?.at].filter(Boolean).sort().at(-1);
    midasSnapshot = { ...midasSnapshot, liveQuotes: { ...local, ...Object.fromEntries(newer) }, liveQuotesCapturedAt: at };
    try { localStorage.setItem(MIDAS_SNAPSHOT_KEY, JSON.stringify(midasSnapshot)); } catch { /* bellekteki kopya yeterli */ }
    return true;
  }

  /** Depolama temizliği: artık tutulmayan varlıkların canlı fiyatlarını atar; atılan fiyat sayısını döndürür. */
  function dropStaleQuotes() {
    let staleQuotes = 0;
    if (midasSnapshot?.liveQuotes) {
      // Son günlerde satılanın kotasyonu kalır: satış gününün kazancı onun önceki kapanışıyla hesaplanır.
      const since = new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10);
      const sold = (store.state.midasTxCloud || []).filter((tx) => String(tx?.date || '') >= since);
      const held = new Set([...(midasSnapshot.positions || []), ...(midasSnapshot.cryptoPositions || []), ...sold]
        .map((row) => row?.code).filter(Boolean));
      const quotes = Object.fromEntries(Object.entries(midasSnapshot.liveQuotes).filter(([code]) => held.has(code)));
      staleQuotes = Object.keys(midasSnapshot.liveQuotes).length - Object.keys(quotes).length;
      if (staleQuotes) {
        midasSnapshot = { ...midasSnapshot, liveQuotes: quotes };
        try { localStorage.setItem(MIDAS_SNAPSHOT_KEY, JSON.stringify(midasSnapshot)); } catch { /* bellekteki kopya yeterli */ }
      }
    }
    return staleQuotes;
  }

  return {
    getMidasAccountSnapshot, saveMidasAccountSnapshot, ensureMidasPositionsSynced, saveMidasLiveQuotes,
    adoptCloudMidasSnapshot, adoptCloudLiveQuotes, dropStaleQuotes, clearMidasSnapshot,
  };
}
