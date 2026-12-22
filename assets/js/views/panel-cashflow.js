/* Panelin para giriş/çıkış tespiti: yeni Midas taraması önceki taramayla karşılaştırılır; fiyat
   hareketiyle açıklanamayan fark para yatırma/çekme olabilir, kullanıcıya sorulur (asset-groups.js
   tutarları, store-flows.js kayıtları tutar). */

import { h, tl, fmtDate, toast } from '../util.js';
import {
  midasBaselineState, pendingCashflow, updateMidasBaseline, attachBaselineBook, trackingStart, trackingBaseline,
  sinceStartLedger, valueHistory, cashflows, confirmPendingCashflow, rejectPendingCashflow, revisePendingCashflow,
  dividendsBetween, manualCashflowsBetween, addScanWindows, tradeRecords,
} from '../store.js';
import { indexForDate, usdTryAtIndex } from '../data.js';
import { flowWarnings } from '../trade-checks.js';
import { accountWindows, hasInteriorDays, pendingFlowDate, istanbulDay, scanTradesBetween } from '../scan-rebuild.js';
import {
  midasBaseline, unexplainedChange, cashflowThreshold, weeklyMarketGain, accountBook, bookCashflow, usdCashFxGain,
} from '../asset-groups.js';

/** Günün USD/TRY kuru (yoldaki emrin TL karşılığı için); bilinmiyorsa 0. */
export const usdRateOn = (date) => usdTryAtIndex(Math.max(0, indexForDate(date))) || 0;

// Para hareketi sorusunda seçilen gün: panel dakikada bir yeniden çizilince öneriye dönmesin.
let pendingDateChoice = { key: null, date: null };

/**
 * Yeni Midas taraması geldiyse önceki taramayla karşılaştırır: fiyat hareketiyle açıklanamayan
 * fark para yatırma/çekme olabilir ve soru olarak saklanır. Bekleyen soru eski hesapla açılmışsa
 * aynı tarama için yeniden hesaplanır.
 */
export function checkScanCashflow({ snapshotPositions, stockAccount, cryptoHasHoldings }) {
  const scannedBaseline = midasBaseline();
  const previousBaseline = midasBaselineState();
  // Dolar nakdin takip başlangıcından beri birikmiş kur farkı (veri kontrolünde kartların toplamına eklenir).
  const usdFxGainBefore = previousBaseline?.usdFxGainStart === trackingStart() ? Number(previousBaseline?.usdFxGain) || 0 : 0;
  // Defter (nakit + maliyet + gerçekleşen kâr) taramayla birlikte saklanır; sonraki taramada
  // para girişi fiyatlardan değil bununla bulunur. Kriptoda varlık varsa defter kullanılmaz.
  const currentBaseline = scannedBaseline ? {
    ...scannedBaseline,
    book: trackingStart() && !cryptoHasHoldings ? accountBook(
      snapshotPositions.filter((row) => !row.midasCryptoSnapshot), stockAccount.scanCash ?? stockAccount.cash,
      sinceStartLedger(), trackingBaseline()?.rows) : null,
    usdFxGain: previousBaseline && previousBaseline.key !== scannedBaseline.key
      ? usdFxGainBefore + usdCashFxGain(previousBaseline, scannedBaseline) : usdFxGainBefore,
    usdFxGainStart: trackingStart() || null,
  } : null;
  // İki tarama arasında fiyat hareketiyle (aradaki alım-satımların kârı/zararı dahil) açıklanamayan değişim.
  const detectCashflow = (before, after) => {
    // Kripto hesabı ilk kez okunduysa eklenen değer para girişi değildir.
    const cryptoNewlyCaptured = !before?.key?.split('|')[1] && after.key.split('|')[1];
    const priceChange = before && !cryptoNewlyCaptured
      ? unexplainedChange(before, after, scanTradesBetween(before.key, after.key)) : null;
    const booked = priceChange ? bookCashflow(before.book, after.book, usdCashFxGain(before, after)) : null;
    const rawChange = priceChange && Number.isFinite(booked) ? { ...priceChange, amount: booked, method: 'defter' } : priceChange;
    if (!rawChange) return null;
    // Bu aralıkta girilmiş temettüler para girişi değildir; elle girilen nakit zaten
    // kayıtlıdır. İkisi de tespitten düşülür ki aynı para ikinci kez sorulmasın.
    const from = String(before.at || '').slice(0, 10);
    const to = String(after.at || '').slice(0, 10);
    const amount = rawChange.amount - dividendsBetween(from, to) - manualCashflowsBetween(from, to);
    // Eşik: son 1 haftanın piyasa kazancının %50'si, en az oynayan kısmın binde 1'i.
    // Hafta, yeni taramanın gününden öncesine kadar sayılır (sorgulanan para kendini saymasın).
    const weekly = weeklyMarketGain(valueHistory(), cashflows(), to);
    const threshold = cashflowThreshold(before, weekly);
    return { ...rawChange, amount, threshold, weekly, significant: Math.abs(amount) >= threshold };
  };
  if (currentBaseline && previousBaseline?.key !== currentBaseline.key) {
    const change = detectCashflow(previousBaseline, currentBaseline);
    const updated = updateMidasBaseline(currentBaseline, change?.significant ? change : null);
    // İki tarama arasındaki günler okunan emirler ve para hareketleriyle düzeltilir (scan-rebuild.js).
    if (updated && previousBaseline?.key) {
      addScanWindows(currentBaseline.key, accountWindows(previousBaseline.key, currentBaseline.key).filter(hasInteriorDays));
    }
  } else if (currentBaseline?.book) {
    attachBaselineBook(currentBaseline.key, currentBaseline.book);
  }
  // Bekleyen soru eski hesapla açılmış olabilir: aynı tarama için yeniden hesaplanır.
  {
    const open = pendingCashflow();
    if (open?.previousBaseline && currentBaseline && open.key === currentBaseline.key) {
      const again = detectCashflow(open.previousBaseline, currentBaseline);
      if (again) revisePendingCashflow(open.key, again.amount, again.significant);
    }
  }
}

/** Bekleyen para giriş/çıkışı sorusu (yoksa null): gün seçimi ve Evet / Hayır düğmeleri. */
export function pendingCashflowNotice(ctx) {
  const { navigate } = ctx;
  const pending = pendingCashflow();
  if (!pending) return null;
  const deposit = pending.amount > 0;
  // Para hangi gün girdi/çıktı: aradaki emirlerden önerilir, kullanıcı değiştirebilir. Gün,
  // gerçek getiride ve aradaki günlerin düzeltilmesinde kullanılır.
  const when = pendingFlowDate(pending);
  const choiceKey = `${pending.key || ''}|${pending.date}|${pending.amount}`;
  if (pendingDateChoice.key !== choiceKey) pendingDateChoice = { key: choiceKey, date: when.date };
  const dateInput = h('input', {
    type: 'date', value: pendingDateChoice.date, min: when.min, max: when.max,
    'aria-label': deposit ? 'Paranın yatırıldığı gün' : 'Paranın çekildiği gün',
    onchange: (event) => { pendingDateChoice = { key: choiceKey, date: event.target.value }; },
  });
  const chosenDate = () => {
    const value = dateInput.value;
    return value && value >= when.min && value <= when.max ? value : when.date;
  };
  const dateReason = when.reason === 'alim' ? 'aradaki alımlara önceki nakit ilk bu gün yetmedi'
    : when.reason === 'satis' ? 'çekilen tutar kadar nakit ilk bu gün oluştu'
      : 'aradaki işlemlerden gün çıkarılamadı; bilmiyorsan böyle bırak';
  const dateField = h('div', { class: 'cashflow-date' },
    h('label', {}, deposit ? 'Hangi gün yatırdın? ' : 'Hangi gün çektin? ', dateInput),
    h('span', { class: 'dim' }, ` Öneri: ${fmtDate(when.date)} (${dateReason}).`));
  // Hesaba henüz geçmemiş (ya da yeni geçmiş) bir emir para hareketi sanılmış olabilir.
  const orderHint = flowWarnings({ ...tradeRecords(), flows: cashflows(), pending, today: pending.date, rateOf: usdRateOn }).pending;
  return h('div', { class: 'notice warn' },
    h('strong', {}, deposit ? `Hesaba ${tl(pending.amount)} para eklendi mi?` : `Hesaptan ${tl(-pending.amount)} para çekildi mi?`),
    ` Son iki Midas taraması arasında (${pending.from ? fmtDate(istanbulDay(pending.from) || pending.from.slice(0, 10)) : '—'} → ${fmtDate(istanbulDay(pending.to) || pending.date)}) toplam değer, hisse/fon/ETF/kripto fiyat hareketiyle açıklanamayacak kadar ${deposit ? 'arttı' : 'azaldı'}. `
    + 'Evet dersen yatırılan para olarak kaydedilir ve gerçek getiri hesabında getiri sayılmaz. '
    + 'Bu tutarın içinde temettü varsa İşlemler → Temettü Geliri’ne gir; temettü kadarı otomatik olarak getiriye geçer. ',
    orderHint ? h('p', { style: 'margin:8px 0' }, h('strong', {}, orderHint)) : null,
    dateField,
    h('button', {
      class: 'btn btn-sm btn-primary', type: 'button', style: 'margin-left:6px',
      onclick: () => { confirmPendingCashflow(null, chosenDate()); ctx.refresh(); },
    }, deposit ? 'Evet, para ekledim' : 'Evet, para çektim'),
    deposit ? h('button', {
      class: 'btn btn-sm', type: 'button', style: 'margin-left:6px',
      title: 'Kripto satıp parayı yatırım hesabına aktardıysan seç: yeni para sayılmaz, kâr gibi de görünmez',
      onclick: () => { confirmPendingCashflow('kripto', chosenDate()); toast('Kripto aktarımı olarak kaydedildi; yeni para sayılmadı'); ctx.refresh(); },
    }, 'Hayır, kripto parası aktarıldı') : null,
    h('button', {
      class: 'btn btn-sm', type: 'button', style: 'margin-left:6px',
      onclick: () => { rejectPendingCashflow(); navigate('islemler'); },
    }, 'Hayır, Midas’ı yeniden eşitle'));
}
