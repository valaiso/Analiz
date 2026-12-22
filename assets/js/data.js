/* Veri katmanı: yayımlanmış JSON dosyalarını yükler ve sorgular.
   Fon geçmişleri büyük olduğu için yalnızca ihtiyaç duyulan fonlar için
   istek atılır ve bellekte tutulur. */

import { isNum } from './util.js';
import {
  getMarketAssets, saveMarketAssets, getMidasAccountSnapshot, setReferencePriceLookup, setTradePriceCheck, midasTradeCurrency,
} from './store.js';

// Sayfa köküne göre: JS sürüm klasöründen (v/<özet>/assets) yüklense de veri kökteki data/ klasöründedir.
const DATA_URL = new URL('data/', document.baseURI).href;
const LOCAL_ASSET_KEY = 'analiz-local-market-assets-v1';

export const DB = {
  funds: [],            // funds.json içeriği
  byCode: new Map(),    // kod -> fon kaydı
  calendar: [],         // ["YYYY-MM-DD", ...] tüm veri günleri
  indexOf: new Map(),   // tarih -> takvim indeksi
  benchmarks: {},       // { BIST100: {label, unit, values:[...]}, ... }
  meta: {},
};

// Hatalı Midas kayıtlarını ayıklamak için varlığın bilinen son fiyatı.
setReferencePriceLookup((code) => DB.byCode.get(String(code || '').toLocaleUpperCase('tr'))?.price ?? null);


const historyCache = new Map();     // kod -> { i, p, filled }
const pending = new Map();          // kod -> Promise

async function getJSON(path, { bypassCache = false } = {}) {
  // 'reload' tarayıcı önbelleğini tamamen atlar; iOS'ta ana ekrana eklenmiş
  // uygulamada elle yenileme yapılamadığı için bu şart.
  const url = DATA_URL + path + (bypassCache ? `?t=${Date.now()}` : '');
  const res = await fetch(url, { cache: bypassCache ? 'reload' : 'no-cache' });
  if (!res.ok) throw new Error(`${path} yüklenemedi (HTTP ${res.status})`);
  return res.json();
}

/**
 * Uygulama açılışında gereken küçük dosyaları yükler. Fonlar hafif listeden (funds-lite.json: ad, tür,
 * kategori, fiyat, ücret/stopaj, BIST hisse payı) gelir; getiri, risk, varlık dağılımı ve kategori sıraları
 * Fonlar sayfası ya da fon kartı açılınca ensureFullFunds() ile yüklenir. Hafif liste yoksa (eski yayın) tam
 * liste kullanılır.
 */
export async function loadCore({ bypassCache = false } = {}) {
  const opt = { bypassCache };
  const fundsList = getJSON('funds-lite.json', opt).then((list) => ({ list, full: false }))
    .catch(() => getJSON('funds.json', opt).then((list) => ({ list, full: true })));
  const [{ list: funds, full }, calendar, benchmarks, meta] = await Promise.all([
    fundsList,
    getJSON('calendar.json', opt),
    getJSON('benchmarks.json', opt).catch(() => ({})),
    getJSON('meta.json', opt).catch(() => ({})),
  ]);
  DB.fundsFull = full;
  fullFundsLoading = null;
  DB.calendar = calendar;
  DB.benchmarks = benchmarks || {};
  DB.meta = meta || {};
  DB.indexOf = new Map(calendar.map((d, i) => [d, i]));
  const localAssets = readLocalAssets();
  // Upgrade asset histories saved by older releases in localStorage into the
  // account-synced pool, so existing users do not need to fetch them again.
  const syncedByCode = new Map((getMarketAssets() || []).map((asset) => [asset.code, asset]));
  const needsSync = localAssets.some((asset) => {
    const syncedDates = new Map((syncedByCode.get(asset.code)?.prices || [])
      .map((point) => [point.date, point.price]));
    return asset.prices.some((point) => syncedDates.get(point.date) !== point.price);
  });
  if (needsSync) saveMarketAssets(localAssets);
  const serverCodes = new Set(funds.map((fund) => fund.code));
  const localFunds = localAssets.filter((asset) => !serverCodes.has(asset.code))
    .map((asset) => installAssetInMemory(asset)).filter(Boolean);
  DB.funds = [...funds, ...localFunds];
  DB.byCode = new Map(DB.funds.map((f) => [f.code, f]));
  return DB;
}

let fullFundsLoading = null;

/** Tam fon listesi (getiri, risk, varlık dağılımı, kategori sırası): yüklüyse hemen döner. Yeni yüklendiyse true. */
export function ensureFullFunds() {
  if (DB.fundsFull) return Promise.resolve(false);
  if (!fullFundsLoading) {
    fullFundsLoading = getJSON('funds.json').then((full) => {
      for (const fund of Array.isArray(full) ? full : []) {
        const existing = DB.byCode.get(fund.code);
        if (!existing) {
          DB.funds.push(fund);
          DB.byCode.set(fund.code, fund);
        } else if (!existing.localMarketData) Object.assign(existing, fund);
      }
      DB.fundsFull = true;
      return true;
    }).finally(() => { fullFundsLoading = null; });
  }
  return fullFundsLoading;
}

function readLocalAssets() {
  let local = [];
  try {
    const value = JSON.parse(localStorage.getItem(LOCAL_ASSET_KEY) || '[]');
    local = Array.isArray(value) ? value.filter((asset) => asset?.code && Array.isArray(asset.prices)) : [];
  } catch {
    local = [];
  }
  const merged = new Map();
  for (const asset of [...(getMarketAssets() || []), ...local]) {
    if (!asset?.code || !Array.isArray(asset.prices)) continue;
    const key = String(asset.code).toLocaleUpperCase('tr');
    const previous = merged.get(key);
    const points = new Map((previous?.prices || []).map((point) => [point.date, point.price]));
    for (const point of asset.prices) points.set(point.date, point.price);
    merged.set(key, {
      ...(previous || {}), ...asset, code: key,
      prices: [...points].map(([date, price]) => ({ date, price }))
        .sort((a, b) => a.date.localeCompare(b.date)),
    });
  }
  return [...merged.values()];
}

function installAssetInMemory(asset) {
  const byIndex = new Map();
  for (const point of asset.prices) {
    if (!point?.date || !isNum(point.price) || point.price <= 0) continue;
    const idx = indexForDate(point.date);
    if (idx >= 0) byIndex.set(idx, point.price);
  }
  if (!byIndex.size) return null;
  const first = Math.min(...byIndex.keys());
  const end = Math.max(...byIndex.keys());
  const prices = Array.from({ length: end - first + 1 }, (_, offset) => byIndex.get(first + offset) ?? null);
  const history = { i: first, p: prices, filled: forwardFill(prices), local: true };
  historyCache.set(asset.code, history);
  const latest = asset.prices[asset.prices.length - 1];
  return {
    code: asset.code, name: asset.name || asset.code, kind: asset.kind || 'HISSE',
    cat: asset.category || 'Hisse Senedi', catSrc: asset.source || 'local',
    currency: asset.currency || 'TRY', startDate: asset.startDate || null, price: latest?.price ?? null,
    date: latest?.date || null, chg: null, ret: {}, vol: null, mdd: null,
    size: 0, inv: 0, alloc: {}, i0: first, n: prices.length, localMarketData: true,
  };
}

/** Add fetched market history to the account-synced market pool and local cache. */
export function addLocalMarketAssets(assets) {
  const current = new Map(readLocalAssets().map((asset) => [asset.code, asset]));
  let added = 0;
  for (const asset of assets || []) {
    // Alış tarihi belliyse (yeni alınmış hisse) kısa geçmiş de geçerlidir: okuyucu fiyatı alıştan bir hafta
    // önceden başlatır. Eskiden 20 gün şartı aranıyordu; yeni alınan hissenin işlemleri bu yüzden ilk ~20
    // işlem günü hiç aktarılamıyordu (ISCTR, Aralık 2026). Alış tarihi yoksa 20 gün şartı sürer.
    const hasStart = /^\d{4}-\d{2}-\d{2}/.test(String(asset?.startDate || ''));
    if (!asset?.code || !Array.isArray(asset.prices) || (!asset.partial && !hasStart && asset.prices.length < 20)) continue;
    const code = String(asset.code).trim().toLocaleUpperCase('tr');
    const existingMeta = DB.byCode.get(code);
    if (existingMeta && !existingMeta.localMarketData) continue;
    const clean = {
      code, name: String(asset.name || code), kind: String(asset.kind || 'HISSE'),
      category: String(asset.category || 'Hisse Senedi'), currency: asset.currency === 'USD' ? 'USD' : 'TRY',
      source: String(asset.source || current.get(code)?.source || 'local'),
      startDate: String(asset.startDate || current.get(code)?.startDate || ''),
      prices: asset.prices.filter((point) => point?.date && isNum(point.price) && point.price > 0)
        .map((point) => ({ date: String(point.date).slice(0, 10), price: Number(point.price) }))
        .filter((point) => !asset.startDate && !current.get(code)?.startDate
          || point.date >= String(asset.startDate || current.get(code)?.startDate))
        .sort((a, b) => a.date.localeCompare(b.date)),
    };
    const previous = current.get(code);
    if (asset.partial && previous) {
      const byDate = new Map(previous.prices
        .filter((point) => !clean.startDate || point.date >= clean.startDate)
        .map((point) => [point.date, point.price]));
      for (const point of clean.prices) byDate.set(point.date, point.price);
      clean.prices = [...byDate].map(([date, price]) => ({ date, price }))
        .sort((a, b) => a.date.localeCompare(b.date));
    }
    if (clean.prices.length < (clean.startDate ? 1 : 20)) continue;
    current.set(code, clean);
    const fund = installAssetInMemory(clean);
    if (fund) {
      const existingIndex = DB.funds.findIndex((entry) => entry.code === code);
      if (existingIndex >= 0) DB.funds[existingIndex] = fund;
      else DB.funds.push(fund);
      DB.byCode.set(code, fund);
      added += 1;
    }
  }
  if (added) {
    const pool = [...current.values()];
    localStorage.setItem(LOCAL_ASSET_KEY, JSON.stringify(pool));
    saveMarketAssets(pool);
  }
  return added;
}

/**
 * Depolama temizliği: hesaba eşitlenen ek fiyat havuzundan gereksiz kayıtları
 * siler. Silinenler: sitenin yayımlanmış verisinde zaten olan varlıkların
 * kopyaları (ör. SPY) ve hiç tutulmayan, hiçbir işlemde geçmeyen varlıklar.
 * keepCodes: açık pozisyonlar ve işlem kayıtlarındaki kodlar.
 */
export function cleanupLocalMarketAssets(keepCodes = []) {
  const keep = new Set([...keepCodes].map((code) => String(code).toLocaleUpperCase('tr')));
  const published = new Set(DB.funds.filter((fund) => !fund.localMarketData).map((fund) => fund.code));
  const current = readLocalAssets();
  const kept = current.filter((asset) => !published.has(asset.code) && keep.has(asset.code));
  const removed = current.length - kept.length;
  if (removed) {
    try { localStorage.setItem(LOCAL_ASSET_KEY, JSON.stringify(kept)); } catch { /* bulut kopyası yeterli */ }
    saveMarketAssets(kept);
    const keptCodes = new Set(kept.map((asset) => asset.code));
    for (const asset of current) {
      if (keptCodes.has(asset.code) || published.has(asset.code)) continue;
      historyCache.delete(asset.code);
    }
    DB.funds = DB.funds.filter((fund) => !fund.localMarketData || keptCodes.has(fund.code));
    DB.byCode = new Map(DB.funds.map((fund) => [fund.code, fund]));
  }
  return removed;
}

/**
 * Tamamen satılmış varlıkların fiyat geçmişini son satış gününde bitirir (depolama küçük kalsın).
 * Geçmiş silinmez: varlığın elde tutulduğu günlerin değeri ve listedeki adı bundan gelir.
 * soldOn: { KOD: son satış günü }
 */
export function trimSoldMarketAssets(soldOn = {}) {
  let trimmed = 0;
  const kept = readLocalAssets().map((asset) => {
    const end = soldOn[String(asset.code).toLocaleUpperCase('tr')];
    const prices = end ? asset.prices.filter((point) => point.date <= end) : asset.prices;
    if (!prices.length || prices.length === asset.prices.length) return asset;
    trimmed += 1;
    const next = { ...asset, prices };
    const fund = installAssetInMemory(next);
    const index = DB.funds.findIndex((entry) => entry.code === asset.code);
    if (fund && index >= 0) {
      DB.funds[index] = fund;
      DB.byCode.set(fund.code, fund);
    }
    return next;
  });
  if (trimmed) {
    localStorage.setItem(LOCAL_ASSET_KEY, JSON.stringify(kept));
    saveMarketAssets(kept);
  }
  return trimmed;
}

/** Bir fonun fiyat geçmişini yükler (önbelleklenir). */
export async function loadHistory(code) {
  if (historyCache.has(code)) return historyCache.get(code);
  if (pending.has(code)) return pending.get(code);

  const task = getJSON(`history/${encodeURIComponent(code)}.json`)
    .then((raw) => {
      const entry = { i: raw.i | 0, p: raw.p || [], filled: repairedFill(code, raw.i | 0, raw.p || []) };
      historyCache.set(code, entry);
      pending.delete(code);
      return entry;
    })
    .catch((err) => {
      pending.delete(code);
      // Fon TEFAS'tan kalkmış olabilir; boş geçmiş dön ki arayüz çökmesin.
      console.warn(`Geçmiş yüklenemedi: ${code}`, err);
      const entry = { i: 0, p: [], filled: [], missing: true };
      historyCache.set(code, entry);
      return entry;
    });

  pending.set(code, task);
  return task;
}

export function loadHistories(codes) {
  return Promise.all([...new Set(codes)].map(loadHistory));
}

export const cachedHistory = (code) => historyCache.get(code) || null;

/**
 * Tüm veriyi sunucudan yeniden çeker (önbelleği atlayarak).
 * Önceki son veri günü ile yenisini döndürür ki arayüz "yeni veri geldi mi"
 * sorusunu yanıtlayabilsin.
 */
export async function refreshData() {
  const oncekiGun = DB.meta.lastDataDate || null;
  historyCache.clear();
  pending.clear();
  await loadCore({ bypassCache: true });
  return { oncekiGun, yeniGun: DB.meta.lastDataDate || null };
}

/**
 * Boşlukları bir önceki geçerli fiyatla doldurur (tatil/eksik gün).
 * Sıfır ve negatif değerler geçersiz sayılır - TEFAS ara sıra fiyat
 * açıklanmayan günler için 0 yayımlıyor.
 */
const FUND_KINDS = new Set(['YAT', 'EMK', 'GYF', 'GSYF']);
const STALE_DAYS = 5;
// asset-groups.js FROZEN_FUND_CODES ile aynı liste (döngüsel içe aktarmayı önlemek için ayrı).
const FROZEN_CODES = new Set(['THF', 'TP2']);
const MAX_MIDAS_GAP = 0.2;

/**
 * Grafik serisi (filled) için donuk TEFAS fiyatını onarır. TEFAS bir fonun
 * fiyatını yayımlamayı bıraktıysa ve Midas'ta bu fon tutuluyorsa: Midas
 * fiyatından %20'den fazla sapan son noktalar (ör. THF'nin 24.09'daki hatalı
 * ₺0,77'si) atılır, son gerçek noktadan Midas fiyatına düz çizgiyle uzatılır.
 * Ham `p` dizisine dokunulmaz; günlük değişim ve donukluk tespiti onu kullanır.
 */
function repairedFill(code, start, prices) {
  const fallback = () => forwardFill(prices);
  if (!FUND_KINDS.has(String(DB.byCode.get(code)?.kind || '').toUpperCase())) return fallback();
  const snapshot = getMidasAccountSnapshot();
  const position = snapshot?.positionsSource === 'midas-visible-v1'
    ? (snapshot.positions || []).find((row) => row.code === code && row.price > 0) : null;
  const latestDate = DB.meta?.lastDataDate || DB.calendar.at(-1);
  if (!position || !latestDate || !DB.calendar.length) return fallback();
  const real = prices.map((value, k) => [start + k, value]).filter(([, value]) => isNum(value) && value > 0);
  if (!real.length) return fallback();
  const lastDate = DB.calendar[real.at(-1)[0]];
  // Temerrütteki fon (THF, TP2): tüm seri Midas fiyatında sabit; hareket yok.
  if (FROZEN_CODES.has(code)) return new Array(Math.max(prices.length, DB.calendar.length - start)).fill(position.price);
  if (!lastDate || (Date.parse(`${latestDate}T00:00:00Z`) - Date.parse(`${lastDate}T00:00:00Z`)) / 86400000 <= STALE_DAYS) return fallback();
  const midasPrice = position.price;
  // Sondaki hatalı noktaları at (en fazla 10 nokta geriye bakılır).
  let keep = real.length - 1;
  while (keep > 0 && real.length - 1 - keep < 10 && Math.abs(real[keep][1] / midasPrice - 1) > MAX_MIDAS_GAP) keep -= 1;
  const [lastIndex, lastPrice] = real[keep];
  const captureIndex = indexForDate(String(snapshot.stockCapturedAt || latestDate).slice(0, 10));
  const endIndex = Math.max(lastIndex + 1, Math.min(DB.calendar.length - 1, captureIndex >= 0 ? captureIndex : DB.calendar.length - 1));
  const series = prices.slice(0, lastIndex - start + 1);
  for (let k = lastIndex + 1; k <= endIndex; k += 1) {
    series[k - start] = lastPrice + (midasPrice - lastPrice) * (k - lastIndex) / (endIndex - lastIndex);
  }
  return forwardFill(series);
}

function forwardFill(arr) {
  const out = new Array(arr.length);
  let last = null;
  for (let i = 0; i < arr.length; i++) {
    if (isNum(arr[i]) && arr[i] > 0) last = arr[i];
    out[i] = last;
  }
  return out;
}

/**
 * Takvim indeksindeki fiyat. Fonun verisi o gün yoksa en son bilinen fiyat
 * kullanılır; fon henüz kurulmamışsa null döner.
 */
export function priceAtIndex(hist, idx) {
  if (!hist || !hist.filled.length) return null;
  const k = idx - hist.i;
  if (k < 0) return null;
  if (k >= hist.filled.length) return hist.filled[hist.filled.length - 1];
  return hist.filled[k];
}

/** O günkü gerçek (ileri doldurulmamış) fiyat; yoksa null. */
export function exactPriceAtIndex(hist, idx) {
  if (!hist) return null;
  const k = idx - hist.i;
  const value = k >= 0 && k < hist.p.length ? hist.p[k] : null;
  return isNum(value) && value > 0 ? value : null;
}

/** ISO tarihi takvim indeksine çevirir; tam eşleşme yoksa önceki iş günü. */
export function indexForDate(iso) {
  if (DB.indexOf.has(iso)) return DB.indexOf.get(iso);
  const cal = DB.calendar;
  let lo = 0, hi = cal.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cal[mid] <= iso) { best = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return best;
}

/** Belirli bir tarihteki fon fiyatı (işlem formunda otomatik doldurma için). */
export async function priceOnDate(code, iso) {
  const idx = indexForDate(iso);
  if (idx < 0) return null;
  const hist = await loadHistory(code);
  return exactPriceAtIndex(hist, idx) ?? priceAtIndex(hist, idx);
}

/**
 * İşlem fiyatı varlığın o günlerdeki fiyatına yakın mı? true / false; karşılaştıracak fiyat yoksa null.
 * Kodu yanlış okunan işlem böyle bulunur (Aralık 2026: bir hissenin alışı, fiyatı çok daha düşük bir fona yazılmıştı).
 * O günün fiyatı yoksa bilinen son fiyatla, daha gevşek karşılaştırılır.
 */
export function tradePriceFits(code, date, price, currency = '') {
  if (!(price > 0) || (currency && currency !== currencyForCode(code))) return null;
  const hist = historyCache.get(code);
  const idx = indexForDate(date);
  const near = hist && idx >= 0
    ? [idx - 1, idx, idx + 1].map((k) => exactPriceAtIndex(hist, k)).filter((p) => p > 0) : [];
  if (near.length) return near.some((p) => Math.abs(price / p - 1) <= 0.25);
  const last = DB.byCode.get(code)?.price;
  if (!(last > 0)) return null;
  return price / last > 3 || price / last < 1 / 3 ? false : null;
}
setTradePriceCheck(tradePriceFits);

export const lastIndex = () => DB.calendar.length - 1;
export const lastDate = () => DB.calendar[DB.calendar.length - 1];

/** Varlığın işlem/fiyat para birimi. ABD ETF'leri ve kripto USD, diğerleri TRY. */
export function currencyForCode(code) {
  const meta = DB.byCode.get(code);
  // Fiyat listesinde olmayan (ör. satılıp fiyatı artık yayımlanmayan) varlık: işlemde yazan para birimi.
  if (!meta) return midasTradeCurrency(code) === 'USD' ? 'USD' : 'TRY';
  if (meta?.currency) return meta.currency === 'USD' ? 'USD' : 'TRY';
  return meta?.kind === 'US_ETF' || meta?.kind === 'CRYPTO' ? 'USD' : 'TRY';
}

/** Takvim günündeki USD/TRY; seri o güne kadar bilinen son kuru içerir. */
export function usdTryAtIndex(idx) {
  const rate = DB.benchmarks?.USDTRY?.values?.[idx];
  return isNum(rate) && rate > 0 ? rate : null;
}

/** Takvim günündeki EUR/TRY (eurobond için); seri yoksa null. */
export function eurTryAtIndex(idx) {
  const rate = DB.benchmarks?.EURTRY?.values?.[idx];
  return isNum(rate) && rate > 0 ? rate : null;
}

/** Varlığın kendi para biriminden raporlama para birimi TRY'ye çeviri katsayısı. */
export function fxToTRY(code, idx) {
  return currencyForCode(code) === 'USD' ? usdTryAtIndex(idx) : 1;
}

/** Fon kodu/ünvanına göre arama (otomatik tamamlama). */
export function searchFunds(query, limit = 12) {
  const q = (query || '').trim().toLocaleUpperCase('tr');
  if (!q) return [];
  const starts = [], contains = [];
  for (const f of DB.funds) {
    if (f.code === q) { starts.unshift(f); continue; }
    if (f.code.startsWith(q)) starts.push(f);
    else if (f.code.includes(q) || f.name.toLocaleUpperCase('tr').includes(q)) contains.push(f);
    if (starts.length >= limit) break;
  }
  return [...starts, ...contains].slice(0, limit);
}
