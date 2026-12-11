/* Toplam değer geçmişi: günlük portföy değeri, ay sonu fotoğrafları ve elle girilen gün değerleri.
   Durum store.js'te tutulur: her store.js kopyası (testlerde her cihaz) kendi durumunu createValueRecords'a
   verir. Diğer modüller bu fonksiyonları store.js üzerinden içe aktarır. */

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

/** store: { state (o anki durum), persist, afterTrackingStart } — store.js'in kendisi. */
export function createValueRecords(store) {
  const { persist, afterTrackingStart } = store;

  // Günlük toplam portföy değeri { 'YYYY-AA-GG': ₺ } olarak hesaba eşitlenen
  // durumda saklanır; grafik her açılışta geçmişi yeniden hesaplamaz.
  const VALUE_RECORD_INTERVAL_MS = 30 * 60_000;

  const valueHistory = () => store.state.valueHistory || {};


  /**
   * Bugünün toplamını yazar; aynı gün içinde en fazla 30 dakikada bir buluta gider.
   * basis: kaydın hangi fiyatlarla yazıldığı, { KOD: [adet, fiyat] } (yalnızca TL fiyatlı fon/BIST hissesi).
   * Gün kapandıktan sonra o günün kesin fiyatı gelince kayıt bununla düzeltilir (settleRecordedValues).
   */
  function recordPortfolioValue(calendarDate, value, basis = null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(calendarDate)) || !(Number.isFinite(value) && value > 0)) return false;
    const date = tradingDateFor(calendarDate);
    if (!afterTrackingStart(date)) return false;
    const history = { ...(store.state.valueHistory || {}) };
    const rounded = Math.round(value * 100) / 100;
    const lastAt = Date.parse(store.state.valueHistoryUpdatedAt || '') || 0;
    if (history[date] === rounded) return false;
    // Değer %5'ten fazla değiştiyse (ör. yanlış fiyatla yazılmış kayıt düzeldi) beklemeden yaz.
    const bigChange = history[date] > 0 && Math.abs(rounded / history[date] - 1) > 0.05;
    if (history[date] !== undefined && !bigChange && Date.now() - lastAt < VALUE_RECORD_INTERVAL_MS) return false;
    history[date] = rounded;
    store.state.valueHistory = history;
    store.state.valueHistoryUpdatedAt = new Date().toISOString();
    setValueBasis(date, basis && Object.keys(basis).length ? basis : null);
    persist();
    return true;
  }

  function setValueBasis(date, basis) {
    const all = { ...(store.state.valueBasis || {}) };
    if (basis) all[date] = basis; else delete all[date];
    store.state.valueBasis = all;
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
  function settleRecordedValues(today, exactPrice) {
    const all = store.state.valueBasis || {};
    const dates = Object.keys(all);
    if (!dates.length) return [];
    const cutoff = new Date(`${today}T12:00:00Z`);
    cutoff.setUTCDate(cutoff.getUTCDate() - VALUE_BASIS_DAYS);
    const oldest = cutoff.toISOString().slice(0, 10);
    const history = { ...(store.state.valueHistory || {}) };
    const next = { ...all };
    const rebuild = store.state.scanRebuild || {};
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
      store.state.valueHistory = history;
      if (rebuild.written) store.state.scanRebuild = { ...rebuild, written, base };
    }
    store.state.valueBasis = next;
    persist();
    return settled;
  }

  /**
   * Aylık rapor için ayın son pozisyon fotoğrafı. Ay içinde her kayıtta üzerine
   * yazılır; ay bitince son yazılan fotoğraf ay sonu durumu olur.
   */
  const monthlySnapshots = () => {
    // Takip başlangıcı gününde eski hesapla (alış maliyetine göre) kaydedilmiş satırlar
    // başlangıçtan beri K/Z'ye çevrilir: o gün başlangıç olduğu için 0.
    const start = store.state.settings?.trackingStart;
    for (const snap of Object.values(store.state.monthlySnapshots || {})) {
      if (!start || snap?.date !== start || !Array.isArray(snap.rows)) continue;
      for (const row of snap.rows) {
        if (row && !('purchasePLTRY' in row) && Number.isFinite(row.totalPLTRY)) {
          row.purchasePLTRY = row.totalPLTRY;
          row.totalPLTRY = 0;
          row.totalPct = 0;
        }
      }
    }
    return store.state.monthlySnapshots || {};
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
  function recordMonthlySnapshot(calendarDate, snapshot, scanAt = null) {
    if (!snapshot || !Array.isArray(snapshot.rows)) return false;
    const date = tradingDateFor(calendarDate);
    const month = date.slice(0, 7);
    const previous = store.state.monthlySnapshots?.[month];
    const isFriday = new Date(`${date}T12:00:00Z`).getUTCDay() === 5;
    const lastAt = Date.parse(previous?.savedAt || '') || 0;
    const newScan = Boolean(previous) && (Date.parse(scanAt || '') || 0) > lastAt;
    if (previous && !newScan && !isFriday && date !== lastWeekdayOfMonth(month)) return false;
    if (previous && !newScan && previous.date === date && Date.now() - lastAt < VALUE_RECORD_INTERVAL_MS) return false;
    store.state.monthlySnapshots = {
      ...(store.state.monthlySnapshots || {}),
      [month]: { ...snapshot, date, savedAt: new Date().toISOString(), ...(scanAt ? { scanAt } : {}) },
    };
    persist();
    return true;
  }

  /** Geçmiş bir günün toplam değerini elle yazar (hafta sonu Cuma'ya gider). */
  function setPortfolioValue(calendarDate, value) {
    const amount = Math.round(Number(value) * 100) / 100;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(calendarDate)) || !(amount > 0)) return null;
    const date = tradingDateFor(calendarDate);
    if (!afterTrackingStart(date)) return null;
    store.state.valueHistory = { ...(store.state.valueHistory || {}), [date]: amount };
    setValueBasis(date, null); // elle girilen değer sonradan fiyatla düzeltilmez
    persist();
    return date;
  }

  function removePortfolioValue(date) {
    const history = { ...(store.state.valueHistory || {}) };
    delete history[date];
    store.state.valueHistory = history;
    setValueBasis(date, null);
    persist();
  }

  return { valueHistory, recordPortfolioValue, settleRecordedValues, monthlySnapshots, recordMonthlySnapshot, setPortfolioValue, removePortfolioValue };
}
