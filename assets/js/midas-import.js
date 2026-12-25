import { supabase } from './supabase-client.js';

const CHANNEL = 'ANALIZ_MIDAS_EXTENSION';

/**
 * Eklentisiz cihazlar (telefon) için canlı fiyat: Supabase Edge Function "live-quotes" Yahoo Finance'ten
 * eklentiyle aynı biçimde fiyat döndürür. Yalnızca oturum açmış kullanıcı çağırabilir.
 */
export async function requestServerLiveQuotes(codes = [], cryptoCodes = []) {
  const { data, error } = await supabase.functions.invoke('live-quotes', { body: { codes, cryptoCodes } });
  if (error) throw new Error(`Canlı fiyat sunucusu: ${error.message || error}`);
  if (!data?.ok) throw new Error(data?.error || 'Canlı fiyatlar alınamadı.');
  return data.quotes || {};
}
// 0.32.0: kısmen gerçekleşen emirler, tam fiyat ve okumanın dökümü (readReport). Daha eskisi emir atlayabilir.
// 0.33.0: emir geçmişi tablosu varlık listesi (Pozisyonlar) yerine okunmaz.
const REQUIRED_READER_VERSION = '0.33.0';
const RELOAD_STEPS = 'Edge’de edge://extensions sayfasını aç, “Analiz · Midas işlem aktarımı” kartında Yenile’ye (Yeniden yükle) bas; sonra Midas ve Analiz sekmelerini yenile (F5).';

function compareVersions(left, right) {
  const a = String(left || '').split('.').map((part) => Number(part) || 0);
  const b = String(right || '').split('.').map((part) => Number(part) || 0);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) - (b[index] || 0);
  }
  return 0;
}

function requestReaderVersion(timeoutMs = 5000) {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', receive);
      reject(new Error(`Midas eklentisi bu sekmede yanıt vermedi. Önce Midas ve Analiz sekmelerini yenile (F5) ve yeniden dene. Olmazsa: ${RELOAD_STEPS} Eklenti yalnızca kurulu olduğu tarayıcıda çalışır.`));
    }, timeoutMs);
    function receive(event) {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (data?.channel !== CHANNEL || data.type !== 'VERSION_RESULT' || data.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      const version = data.response?.extensionVersion;
      if (!data.response?.ok || !version) {
        reject(new Error(`Midas eklentisinin sürümü okunamadı. ${RELOAD_STEPS}`));
      } else if (compareVersions(version, REQUIRED_READER_VERSION) < 0) {
        reject(new Error(`Midas eklentisi eski (${version}); ${REQUIRED_READER_VERSION} gerekiyor, eskisi emir geçmişini varlık listesi sanabiliyor. ${RELOAD_STEPS}`));
      } else resolve(version);
    }
    window.addEventListener('message', receive);
    window.postMessage({ channel: CHANNEL, type: 'VERSION', requestId }, location.origin);
  });
}

/** Installed extension reads the already-open Atlas tab and returns visible rows. */
export function requestMidasHistory(knownCodes = [], localAssets = [], fundCodes = [], timeoutMs = 600_000, options = {}) {
  const requestId = crypto.randomUUID();
  return requestReaderVersion().then((extensionVersion) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', receive);
      reject(new Error('Eklentiden yanıt gelmedi. Eklentiyi kurup yenilediğinden emin ol.'));
    }, timeoutMs);

    function receive(event) {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (data?.channel !== CHANNEL || data.type !== 'RESULT' || data.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      if (!data.response?.ok) {
        const error = new Error(data.response?.error || 'Midas geçmişi okunamadı.');
        error.accountSummary = data.response?.accountSummary || null;
        error.positions = data.response?.positions || [];
        error.positionsCaptured = data.response?.positionsCaptured === true;
        error.positionsDiagnostic = data.response?.positionsDiagnostic || null;
        error.cryptoPositions = data.response?.cryptoPositions || [];
        error.cryptoPositionsCaptured = data.response?.cryptoPositionsCaptured === true;
        error.cryptoPositionsDiagnostic = data.response?.cryptoPositionsDiagnostic || null;
        error.duplicateOrdersRemoved = Number(data.response?.duplicateOrdersRemoved) || 0;
        error.ignoredStablecoinCount = Number(data.response?.ignoredStablecoinCount) || 0;
        error.extensionVersion = extensionVersion;
        reject(error);
      } else resolve({
        rows: data.response.rows || [],
        scannedPages: data.response.scannedPages || 1,
        unmatchedCount: data.response.unmatchedCount || 0,
        // Kaç emir görüldü, kaçı okunamadı, tanınmayan durumlar (bkz. trade-checks.js summarizeRead).
        readReport: data.response.readReport || null,
        accountSummary: data.response.accountSummary || null,
        positions: data.response.positions || [],
        positionsCaptured: data.response.positionsCaptured === true,
        positionsDiagnostic: data.response.positionsDiagnostic || null,
        cryptoPositions: data.response.cryptoPositions || [],
        cryptoPositionsCaptured: data.response.cryptoPositionsCaptured === true,
        cryptoPositionsDiagnostic: data.response.cryptoPositionsDiagnostic || null,
        duplicateOrdersRemoved: Number(data.response.duplicateOrdersRemoved) || 0,
        ignoredStablecoinCount: Number(data.response.ignoredStablecoinCount) || 0,
        stoppedEarly: data.response.stoppedEarly === true,
        stopBefore: data.response.stopBefore || '',
        extensionVersion,
        marketData: data.response.marketData || {},
        marketErrors: data.response.marketErrors || {},
      });
    }

    window.addEventListener('message', receive);
    window.postMessage({
      channel: CHANNEL, type: 'READ', requestId, knownCodes, localAssets, fundCodes,
      cryptoOnly: options.cryptoOnly === true,
      // Bu tarihten önceki işlemler Analiz'de kayıtlı: eklenti oraya gelince sayfalamayı durdurur.
      stopBefore: options.stopBefore || '',
    }, location.origin);
  }));
}

/** Fetch fresh intraday quotes through the installed extension, without a Midas tab. */
export function requestMidasLiveQuotes(codes = [], timeoutMs = 20_000, cryptoCodes = []) {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', receive);
      reject(new Error('Canlı fiyat isteği zaman aşımına uğradı.'));
    }, timeoutMs);

    function receive(event) {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (data?.channel !== CHANNEL || data.type !== 'LIVE_QUOTES_RESULT' || data.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      if (!data.response?.ok) reject(new Error(data.response?.error || 'Canlı fiyatlar alınamadı.'));
      else resolve(data.response.quotes || {});
    }

    window.addEventListener('message', receive);
    window.postMessage({ channel: CHANNEL, type: 'LIVE_QUOTES', requestId, codes, cryptoCodes }, location.origin);
  });
}
