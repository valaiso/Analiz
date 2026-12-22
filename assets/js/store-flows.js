/* Para giriş/çıkışı, geç tarama düzeltmesi, tahvil/eurobond ve temettü kayıtları.
   Durum store.js'te tutulur: her store.js kopyası (testlerde her cihaz) kendi durumunu createFlowRecords'a
   verir. Diğer modüller bu fonksiyonları store.js üzerinden içe aktarır. */

import { tradingDateFor } from './store-values.js';
import { planMidasMerge, withoutRepeats } from './midas-merge.js';

/** store: { state (o anki durum), persist, uid, isPhantomMidasFill, istanbulDay, GENERIC_CRYPTO_CODES, tradePriceFits } — store.js'in kendisi. */
export function createFlowRecords(store) {
  const { persist, uid, isPhantomMidasFill, istanbulDay, GENERIC_CRYPTO_CODES, tradePriceFits } = store;

  /* ------------------------------------------------------ para giriş / çıkışı */

  // Onaylanan para yatırma (+) / çekme (−) kayıtları ve son Midas tarama
  // fotoğrafı hesapla eşitlenir; gerçek getiri bu kayıtlarla hesaplanır.
  const cashflows = () => (Array.isArray(store.state.cashflows) ? store.state.cashflows : []);
  const midasBaselineState = () => store.state.midasBaseline || null;
  const pendingCashflow = () => store.state.pendingCashflow || null;

  /** Aynı taramanın kaydında defter yoksa (eski sürümde kaydedilmiş) sonradan eklenir. */
  function attachBaselineBook(key, book) {
    if (!book || !store.state.midasBaseline || store.state.midasBaseline.key !== key || store.state.midasBaseline.book) return false;
    store.state.midasBaseline = { ...store.state.midasBaseline, book };
    persist();
    return true;
  }

  /** Yeni tarama geldiyse karşılaştırma için önceki fotoğrafı saklayıp günceller. */
  function updateMidasBaseline(baseline, detected) {
    if (!baseline || store.state.midasBaseline?.key === baseline.key) return false;
    // Reddedilen tarama yeniden eşitlenene kadar tekrar sorulmaz.
    if (store.state.rejectedBaselineKey === baseline.key) return false;
    const previous = store.state.midasBaseline || null;
    store.state.midasBaseline = baseline;
    if (detected) {
      store.state.pendingCashflow = {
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
  function confirmPendingCashflow(kind, date = null) {
    const pending = store.state.pendingCashflow;
    if (!pending) return false;
    // Kullanıcının seçtiği gün (iki tarama arası); geçersizse tarama günü.
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) && date <= pending.date ? date : pending.date;
    store.state.cashflows = [...cashflows(), {
      id: uid(), date: day, amount: pending.amount, baseAmount: pending.amount, source: 'midas-tespit',
      // Aynı soru iki cihazda onaylanırsa bulut birleşmesinde tek kayıt kalsın diye taramanın anahtarı.
      ...(pending.key ? { key: pending.key } : {}),
      from: pending.from ? String(pending.from).slice(0, 10) : null, to: pending.date,
      ...(kind === 'kripto' ? { kind: 'kripto', note: 'kripto bakiyesinin yatırım hesabına geçişi (yeni para değil)' } : {}),
    }].sort((a, b) => a.date.localeCompare(b.date));
    store.state.pendingCashflow = null;
    store.state.rejectedBaselineKey = null;
    persist();
    return true;
  }

  /**
   * Bekleyen soru yeniden hesaplandı (ör. aradaki satışın zararı artık fiyat hareketi sayılıyor):
   * fark eşiğin altına indiyse soru kaldırılır, değiştiyse tutar güncellenir. Tarama kabul edilmiş kalır.
   */
  function revisePendingCashflow(key, amount, significant) {
    const pending = store.state.pendingCashflow;
    if (!pending || pending.key !== key || !Number.isFinite(amount)) return false;
    const rounded = Math.round(amount * 100) / 100;
    if (significant && Math.abs(rounded - pending.amount) < 1) return false;
    store.state.pendingCashflow = significant ? { ...pending, amount: rounded } : null;
    persist();
    return true;
  }

  /**
   * Kullanıcı "Hayır" dedi: tarama şüphelidir. Önceki fotoğraf geri yüklenir ki
   * yeniden eşitlemeden sonraki tarama yine ona göre karşılaştırılsın.
   */
  function rejectPendingCashflow() {
    const pending = store.state.pendingCashflow;
    if (!pending) return false;
    store.state.rejectedBaselineKey = store.state.midasBaseline?.key || null;
    // Şüpheli taramanın aradaki günler penceresi de silinir; sonraki tarama yeni pencere açar.
    const key = pending.key || store.state.midasBaseline?.key;
    if (key && store.state.scanRebuild) {
      const current = scanRebuild();
      store.state.scanRebuild = { ...current, windows: current.windows.filter((w) => w.key !== key) };
    }
    store.state.midasBaseline = pending.previousBaseline || null;
    store.state.pendingCashflow = null;
    persist();
    return true;
  }

  /* ------------------------------------------------------ geç tarama düzeltmesi */

  // Midas geç okutulunca aradaki günler işlem geçmişinden düzeltilir (scan-rebuild.js).
  // trades: taramada okunan emirler (kapanan pozisyonlarınki dahil; içe aktarım onayı beklenmez);
  // windows: bir hesabın iki taraması arası; base: günün düzeltilmemiş değeri; written: düzeltmenin
  // yazdığı değer; manual: düzeltmeden sonra elle değiştirilen (bir daha dokunulmayan) gün.
  function scanRebuild() {
    const value = store.state.scanRebuild || {};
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
    const part = String(store.state.midasBaseline?.key || '').split('|')[account === 'crypto' ? 1 : 0];
    return istanbulDay(part);
  }

  /** Hiçbir pencerenin kullanmadığı ve son taramadan önceki emirler atılır. */
  function prunedScanTrades(trades, windows) {
    return withoutRepeats(trades).filter((t) => {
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
  function recordScanTrades(rows, account) {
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
    const readNow = new Set();   // bu okumada görülen emirler
    const fresh = new Map();     // bunlardan kayıtta olmayanlar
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
      readNow.add(k);
      if (!byKey.has(k)) { fresh.set(k, next); continue; }
      if (JSON.stringify(byKey.get(k)) === JSON.stringify(next)) continue;
      byKey.set(k, next);
      changed += 1;
    }
    // Aynı emrin önceki okunuşu (yuvarlak fiyat, henüz dolmamış adet, yanlış kod) yenisiyle değişir; ikisi
    // birden kalırsa aradaki günlere iki kez yazılırdı.
    const { added, matched, recoded } = planMidasMerge(
      [...byKey.values()].filter((t) => t.account === account && !readNow.has(t.k)), [...fresh.values()], tradePriceFits);
    for (const { existing } of [...matched, ...recoded]) byKey.delete(existing.k);
    for (const trade of [...added, ...matched.map((pair) => pair.record), ...recoded.map((pair) => pair.record)]) {
      byKey.set(trade.k, trade);
      changed += 1;
    }
    if (!changed) return 0;
    store.state.scanRebuild = { ...current, trades: prunedScanTrades([...byKey.values()], current.windows) };
    persist();
    return changed;
  }

  /** Yeni taramanın pencerelerini ekler (aynı tarama ikinci kez eklenmez). */
  function addScanWindows(key, windows) {
    const list = (windows || []).filter((w) => w?.from && w?.to && (w.account === 'stock' || w.account === 'crypto'));
    if (!key || !list.length) return false;
    const current = scanRebuild();
    if (current.windows.some((w) => w.key === key)) return false;
    store.state.scanRebuild = {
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
  function applyScanCorrections(totals) {
    const current = scanRebuild();
    const base = { ...current.base };
    const written = { ...current.written };
    const manual = { ...current.manual };
    const history = { ...(store.state.valueHistory || {}) };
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
    if (valuesChanged) store.state.valueHistory = history;
    store.state.scanRebuild = { ...current, base, written, manual };
    persist();
    return valuesChanged;
  }

  function removeCashflow(id) {
    const record = cashflows().find((flow) => flow.id === id);
    // Elle girilen kayıt silinirse, ondan düşülen Midas tespitleri eski tutarına döner.
    const restore = new Map((record?.adjustments || []).map((item) => [item.flowId, item.amount]));
    store.state.cashflows = cashflows().filter((flow) => flow.id !== id).map((flow) => (restore.has(flow.id)
      ? { ...flow, amount: Math.round((flow.amount + restore.get(flow.id)) * 100) / 100 } : flow));
    persist();
  }

  /**
   * Elle nakit ekleme/çekme. Para hareketidir, kâr sayılmaz: gerçek getiriden düşülür,
   * yatırılan paraya eklenir. Aynı dönemi Midas taraması zaten tespit ettiyse (bekleyen soru
   * ya da onaylanmış tespit) aynı yöndeki tutar ondan düşülür ki para iki kez sayılmasın.
   */
  function addManualCashflow({ date, amount, note, kind }) {
    const value = Math.round(Number(amount) * 100) / 100;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !value) return null;
    const sign = Math.sign(value);
    let remaining = Math.abs(value);
    const record = { id: uid(), date, amount: value, source: 'elle', note: String(note || '').trim().slice(0, 80), adjustments: [] };
    if (kind === 'kripto') record.kind = 'kripto';
    const pending = store.state.pendingCashflow;
    if (pending && Math.sign(pending.amount) === sign
      && inWindow(date, pending.from && String(pending.from).slice(0, 10), pending.date)) {
      const used = Math.min(remaining, Math.abs(pending.amount));
      const left = Math.round((Math.abs(pending.amount) - used) * 100) / 100;
      store.state.pendingCashflow = left < 1 ? null : { ...pending, amount: left * sign };
      remaining -= used;
    }
    store.state.cashflows = cashflows().map((flow) => {
      if (!(remaining > 0) || flow.source !== 'midas-tespit' || Math.sign(flow.amount) !== sign
        || !inWindow(date, flow.from, flow.to)) return flow;
      const used = Math.min(remaining, Math.abs(flow.amount));
      remaining -= used;
      record.adjustments.push({ flowId: flow.id, amount: used * sign });
      return { ...flow, amount: Math.round((flow.amount - used * sign) * 100) / 100 };
    });
    store.state.cashflows = [...store.state.cashflows, record].sort((a, b) => a.date.localeCompare(b.date));
    persist();
    return record;
  }

  /** İki Midas taraması arasında elle girilen nakit hareketlerinin toplamı (tespitten düşülür). */
  function manualCashflowsBetween(from, to) {
    return cashflows().filter((flow) => flow.source === 'elle' && inWindow(flow.date, from, to))
      .reduce((sum, flow) => sum + flow.amount, 0);
  }

  /* ------------------------------------------------- tahvil / eurobond (banka) */

  // Bankadan alınan tahviller elle (dekont yapıştırarak) eklenir; Midas'la ilgisi yoktur.
  // Yalnızca dekonttan okunan tahvil bilgileri saklanır (müşteri no, IBAN vb. saklanmaz).
  const bonds = () => (Array.isArray(store.state.bonds) ? store.state.bonds : []);
  const deletedBondIds = () => (Array.isArray(store.state.deletedBondIds) ? store.state.deletedBondIds : []);

  function addBond(bond) {
    if (!bond?.isin || !(bond.nominal > 0) || !(bond.paid > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(String(bond.buyDate))) return null;
    const record = { ...bond, id: uid(), coupons: Array.isArray(bond.coupons) ? bond.coupons : [], updatedAt: Date.now() };
    store.state.bonds = [...bonds(), record].sort((a, b) => a.buyDate.localeCompare(b.buyDate));
    persist();
    return record;
  }

  function updateBond(id, patch) {
    let found = null;
    store.state.bonds = bonds().map((bond) => {
      if (bond.id !== id) return bond;
      found = { ...bond, ...patch, updatedAt: Date.now() };
      return found;
    });
    if (found) persist();
    return found;
  }

  function removeBond(id) {
    const before = bonds().length;
    store.state.bonds = bonds().filter((bond) => bond.id !== id);
    if (store.state.bonds.length === before) return;
    // Silinen tahvil, eski kaydı tutan başka bir cihazdan geri gelmesin diye hatırlanır.
    store.state.deletedBondIds = [...deletedBondIds(), id].slice(-200);
    persist();
  }

  /* --------------------------------------------------------------- temettüler */

  // Temettü getiridir, ana para değildir. Midas taraması temettüyü "para
  // eklendi" gibi görür; girilen temettü o tespitten düşülür.
  const dividends = () => (Array.isArray(store.state.dividends) ? store.state.dividends : []);

  const inWindow = (date, from, to) => (!from || date > from) && (!to || date <= to);

  /** Temettüyü kaydeder; aynı dönemi kapsayan para girişi varsa temettü kadar azaltır. */
  function addDividend({ date, code, amount }) {
    const value = Math.round(Number(amount) * 100) / 100;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !(value > 0)) return null;
    const record = { id: uid(), date, code: String(code || '').trim().toLocaleUpperCase('tr'), amount: value, adjustments: [] };
    let remaining = value;
    const pending = store.state.pendingCashflow;
    if (pending && pending.amount > 0 && inWindow(date, pending.from && String(pending.from).slice(0, 10), pending.date)) {
      const used = Math.min(remaining, pending.amount);
      store.state.pendingCashflow = { ...pending, amount: Math.round((pending.amount - used) * 100) / 100 };
      if (store.state.pendingCashflow.amount < 1) store.state.pendingCashflow = null;
      remaining -= used;
    }
    store.state.cashflows = cashflows().map((flow) => {
      if (!(remaining > 0) || !(flow.amount > 0) || flow.source !== 'midas-tespit'
        || !inWindow(date, flow.from, flow.to)) return flow;
      const used = Math.min(remaining, flow.amount);
      remaining -= used;
      record.adjustments.push({ flowId: flow.id, amount: used });
      return { ...flow, amount: Math.round((flow.amount - used) * 100) / 100 };
    });
    store.state.dividends = [...dividends(), record].sort((a, b) => a.date.localeCompare(b.date));
    persist();
    return record;
  }

  /** Temettüyü siler; para girişinden düşülen tutarı geri ekler. */
  function removeDividend(id) {
    const record = dividends().find((item) => item.id === id);
    if (!record) return false;
    const back = new Map((record.adjustments || []).map((item) => [item.flowId, item.amount]));
    store.state.cashflows = cashflows().map((flow) => (back.has(flow.id)
      ? { ...flow, amount: Math.round((flow.amount + back.get(flow.id)) * 100) / 100 } : flow));
    store.state.dividends = dividends().filter((item) => item.id !== id);
    persist();
    return true;
  }

  /** İki tarama arasında girilmiş temettü toplamı (tespit tutarından düşülür). */
  function dividendsBetween(from, to) {
    return dividends().filter((item) => inWindow(item.date, from, to))
      .reduce((sum, item) => sum + item.amount, 0);
  }

  return {
    cashflows, midasBaselineState, pendingCashflow, attachBaselineBook, updateMidasBaseline,
    confirmPendingCashflow, revisePendingCashflow, rejectPendingCashflow, scanRebuild, recordScanTrades,
    addScanWindows, applyScanCorrections, removeCashflow, addManualCashflow, manualCashflowsBetween,
    bonds, addBond, updateBond, removeBond, dividends, addDividend, removeDividend, dividendsBetween,
  };
}
