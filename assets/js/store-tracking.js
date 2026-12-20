/* Panelin hesaba eşitlenen kayıtları: takip başlangıcı fotoğrafı, günlük bildirimin toplamları, tarama nakdi,
   gün başı adetleri, FIFO alış partileri, başlangıçtan beri maliyet defteri, tasfiyedeki fonların kayıtlardan
   çıkarılması ve sunucudan eksik günlerin doldurulması. Durum store.js'te tutulur: her store.js kopyası
   (testlerde her cihaz) kendi durumunu createTrackingRecords'a verir. Diğer modüller bu fonksiyonları
   store.js üzerinden içe aktarır. */

/** store: { state (o anki durum), persist, trackingStart, afterTrackingStart, istanbulDay } — store.js'in kendisi. */
export function createTrackingRecords(store) {
  const { persist, trackingStart, afterTrackingStart, istanbulDay } = store;

  // Takip başlangıcı günündeki pozisyon değerleri: kartlardaki "Toplam" K/Z bu değerlerden ölçülür.
  const trackingBaseline = () => store.state.trackingBaseline || null;
  function setTrackingBaseline(date, rows) {
    if (!date || !rows || !Object.keys(rows).length) return false;
    const current = store.state.trackingBaseline;
    if (current?.date === date && JSON.stringify(current.rows) === JSON.stringify(rows)) return false;
    // Gün içinde fiyat değiştikçe güncellenir; buluta en fazla 10 dakikada bir yazılır.
    const last = Date.parse(current?.at || '') || 0;
    store.state.trackingBaseline = { date, rows, at: new Date().toISOString() };
    if (current?.date !== date || Date.now() - last >= 10 * 60_000) persist();
    return true;
  }
  /** Başlangıç günü boyunca o anki nakit de başlangıç fotoğrafına yazılır. */
  function setTrackingBaselineCash(cash) {
    const base = store.state.trackingBaseline;
    if (!base || base.date !== trackingStart() || !Number.isFinite(cash)) return;
    if (Math.abs((base.cash ?? -1) - cash) < 0.01) return;
    store.state.trackingBaseline = { ...base, cash: Math.round(cash * 100) / 100 };
  }

  /**
   * Takip başlangıç değeri kartların başlangıç anıyla aynı olsun: başlangıç günü bittikten sonra
   * bir kez, o günün pozisyon değerleri + nakit başlangıç değeri yapılır. Böylece özet bandındaki
   * toplam kazanç, Fon/ETF/Kripto kartlarındaki "Toplam" kazançların toplamına eşit olur.
   */
  function alignTrackingStartValue(value) {
    const base = store.state.trackingBaseline;
    const start = trackingStart();
    if (!base || !start || base.date !== start || base.alignedAt || !(value > 0)) return false;
    store.state.valueHistory = { ...(store.state.valueHistory || {}), [start]: Math.round(value * 100) / 100 };
    store.state.trackingBaseline = { ...base, alignedAt: new Date().toISOString(), startValue: Math.round(value * 100) / 100 };
    persist();
    return true;
  }

  /**
   * Günlük bildirimin (scripts/daily_push.py) paneldeki toplamı bulabilmesi için: TL nakit, dolar nakit
   * (adet) ve tahvillerin değer planı. Yalnızca değişince kaydedilir (hesaba eşitlenir).
   */
  function setPushTotals(totals) {
    if (!totals || JSON.stringify(store.state.pushTotals || null) === JSON.stringify(totals)) return;
    store.state.pushTotals = totals;
    persist();
  }

  // Midas toplamı − pozisyonlar = nakit. Tarama başına bir kez hesaplanıp sabitlenir; her açılışta
  // güncel kurla yeniden hesaplanınca birkaç TL oynuyor ve kazanç rakamlarını kaydırıyordu.
  const scanCash = (key) => (key && store.state.midasScanCash?.key === key ? store.state.midasScanCash.cash : null);
  function setScanCash(key, cash) {
    if (!key || !Number.isFinite(cash)) return;
    if (store.state.midasScanCash?.key === key) return;
    store.state.midasScanCash = { key, cash: Math.round(cash * 100) / 100 };
    persist();
  }
  /**
   * Gün başı pozisyonları: her günün son bilinen adetleri ve Midas toplam maliyetleri saklanır;
   * ertesi gün bunlar "açılış" olur. Gün içinde adet artmışsa yeni adetlerin günlük kazancı
   * dünkü kapanıştan değil gerçek alış maliyetinden (Midas maliyet artışı) hesaplanır.
   */
  function recordDayPositions(today, rows, scanAt = null) {
    if (!today || !rows || !Object.keys(rows).length) return;
    const current = store.state.positionDays;
    if (current?.date === today) {
      const changed = Object.keys(rows).length !== Object.keys(current.rows || {}).length
        || Object.entries(rows).some(([code, row]) => Math.abs((current.rows?.[code]?.units ?? -1) - row.units) > 1e-9)
        || (scanAt || null) !== (current.scanAt || null);
      store.state.positionDays = { date: today, rows, scanAt: scanAt || null };
      if (changed) persist();
      return;
    }
    if (current?.date && current.date < today) {
      store.state.positionOpen = { date: today, from: current.date, rows: current.rows, scanAt: current.scanAt || null };
    }
    store.state.positionDays = { date: today, rows, scanAt: scanAt || null };
    persist();
  }
  function dayOpeningRows(today, previousTradingDay) {
    if (store.state.positionOpen?.date === today) {
      // Gün başı adetleri önceki işlem gününden eski bir taramadan geliyorsa (örn. 12 gün
      // taranmadı) artan adetlerin bugün alındığı bilinemez; "bugün alındı" sayılmaz.
      const scanDay = istanbulDay(store.state.positionOpen.scanAt);
      if (scanDay && previousTradingDay && scanDay < previousTradingDay) return null;
      return store.state.positionOpen.rows;
    }
    // İlk gün: önceki işlem gününün takip başlangıcı fotoğrafı açılış sayılır.
    const base = store.state.trackingBaseline;
    if (base?.date && base.date === previousTradingDay && !(store.state.positionDays?.date && store.state.positionDays.date < today)) return base.rows;
    return null;
  }
  // FIFO alış partileri (stopaj için): Midas işlem geçmişi yalnızca PC'de olduğu için
  // PC'nin çıkardığı partiler hesaba yazılır; telefon aynı partilerle hesaplar.
  const fifoLotsCloud = () => store.state.fifoLotsCloud?.funds || null;
  function syncFifoLots(funds) {
    const current = store.state.fifoLotsCloud?.funds;
    if (current && JSON.stringify(current) === JSON.stringify(funds)) return false;
    store.state.fifoLotsCloud = { funds, at: new Date().toISOString() };
    persist();
    return true;
  }

  // Başlangıçtan beri maliyet defteri: kartlar ve satışların kârı aynı başlangıç değerinden
  // ölçülür. Midas işlemleri yalnızca PC'de olduğu için PC hesaplar ve hesaba yazar.
  const sinceStartLedger = () => store.state.sinceStartLedgerCloud || null;
  function syncSinceStartLedger(ledger) {
    const previous = store.state.sinceStartLedgerCloud;
    if (previous && JSON.stringify({ ...previous, at: undefined }) === JSON.stringify({ ...ledger, at: undefined })) return false;
    store.state.sinceStartLedgerCloud = { ...JSON.parse(JSON.stringify(ledger)), at: new Date().toISOString() };
    // Taramadan önceki satışların kârı sonradan değişirse (hesap düzeltildi, eksik işlem eklendi) o
    // taramanın defterindeki gerçekleşen kâr da aynı kadar düzeltilir; yoksa bir sonraki taramada
    // bu fark para girişi/çıkışı sanılır.
    if (previous) {
      const shiftBook = (baseline) => {
        const day = baseline?.book && Number.isFinite(baseline.book.realized) ? istanbulDay(baseline.at) : null;
        if (!day) return baseline;
        const before = (book) => (book?.realized || []).filter((sale) => sale.date < day)
          .reduce((sum, sale) => sum + (Number(sale.amount) || 0), 0);
        const delta = before(ledger) - before(previous);
        if (Math.abs(delta) < 0.005) return baseline;
        return { ...baseline, book: { ...baseline.book, realized: Math.round((baseline.book.realized + delta) * 100) / 100 } };
      };
      if (store.state.midasBaseline) store.state.midasBaseline = shiftBook(store.state.midasBaseline);
      const pending = store.state.pendingCashflow;
      if (pending?.previousBaseline) store.state.pendingCashflow = { ...pending, previousBaseline: shiftBook(pending.previousBaseline) };
    }
    persist();
    return true;
  }
  /**
   * Tasfiyedeki fonlar hesaplardan çıkarıldı: daha önce kaydedilmiş günlük değerler, takip başlangıç
   * değeri ve aylık fotoğraflar bir kez (bütün cihazlarda aynı) bu fonların değeri kadar düşürülür.
   * amount: bu fonların takip başlangıcındaki değeri (adet × birim fiyat; tasfiyede sabit).
   */
  function excludeFrozenFromRecords(codes, amount, today) {
    if (store.state.frozenExcluded || !(amount > 0) || !Array.isArray(codes) || !codes.length) return false;
    const round = (value) => Math.round(value * 100) / 100;
    // Geri dönülebilsin diye dönüşümden önceki değerler saklanır.
    const before = { valueHistory: { ...(store.state.valueHistory || {}) }, startValue: store.state.trackingBaseline?.startValue ?? null };
    const history = { ...(store.state.valueHistory || {}) };
    for (const [date, value] of Object.entries(history)) {
      if (value > amount) history[date] = round(value - amount);
    }
    store.state.valueHistory = history;
    if (store.state.trackingBaseline && store.state.trackingBaseline.startValue > amount) {
      store.state.trackingBaseline = { ...store.state.trackingBaseline, startValue: round(store.state.trackingBaseline.startValue - amount) };
    }
    const snapshots = { ...(store.state.monthlySnapshots || {}) };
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
    store.state.monthlySnapshots = snapshots;
    // Sunucunun bu tarihten önce kaydettiği değerler tasfiyedekileri içerir; doldururken düşülür.
    store.state.frozenExcluded = { at: today, amount: round(amount), codes: [...codes], before };
    persist();
    return true;
  }

  /**
   * Sunucunun kaydettiği günlük değerlerden yalnızca EKSİK günleri doldurur (bugün hariç;
   * cihazın kaydettiği değerlerin üzerine yazmaz). Doldurulan gün sayısını döndürür.
   */
  function fillValueGaps(rows, today) {
    const history = { ...(store.state.valueHistory || {}) };
    let added = 0;
    for (const row of rows || []) {
      const date = String(row?.date || '').slice(0, 10);
      let value = Math.round(Number(row?.value) * 100) / 100;
      // Tasfiyedekilerin çıkarıldığı günden önceki sunucu kayıtları onları içerir.
      if (store.state.frozenExcluded && date < store.state.frozenExcluded.at) value = Math.round((value - store.state.frozenExcluded.amount) * 100) / 100;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(value > 0) || date >= today || history[date] > 0) continue;
      if (!afterTrackingStart(date)) continue;
      history[date] = value;
      added += 1;
    }
    if (added) {
      store.state.valueHistory = history;
      persist();
    }
    return added;
  }

  return {
    trackingBaseline, setTrackingBaseline, setTrackingBaselineCash, alignTrackingStartValue, setPushTotals,
    scanCash, setScanCash, recordDayPositions, dayOpeningRows, fifoLotsCloud, syncFifoLots,
    sinceStartLedger, syncSinceStartLedger, excludeFrozenFromRecords, fillValueGaps,
  };
}
