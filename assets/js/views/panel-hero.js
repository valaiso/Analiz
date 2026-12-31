/* Panelin özet bandı: toplam değer, günlük ⇄ toplam kazanç, gerçek getiri (TÜFE'ye göre), para ağırlıklı
   getiri (XIRR) ve tahmini stopaj. renderPanel hesapladığı değerleri verir; veri kontrolü için günlük
   kazanç ve toplam kazanç geri döner. */

import { h, tl, tlSigned, pctSigned, money, isNum, fmtDate } from '../util.js';
import { DB, indexForDate } from '../data.js';
import { xirr } from '../portfolio.js';
import { monthReturn, estimatedInflation } from '../insights.js';
import { isTefasFund } from '../verify.js';
import { dividends, trackingStart } from '../store.js';
import { portfolioHistory, portfolioFlows } from '../bonds.js';
import { todayInIstanbul } from './panel-sections.js';

// Özet bandındaki kutu: sayfa açılınca günlük kazanç; dokununca toplam kazanç (panel her
// dakika yeniden çizilse de seçim korunur, sayfa yenilenince günlüğe döner).
let heroShowsTotal = false;
// Gerçek getiri kutusu: sayfa açılınca son açıklanan TÜFE ayının getirisi; dokununca tüm zamanlar.
let heroShowsAllTimeReal = false;
// Özet bandındaki "ⓘ ayrıntı" açık mı (panel dakikada bir yeniden çizilince kapanmasın).
let heroDetailsOpen = false;

/** Özet bandı. Döner: { node, dailyAmount, totalGain } (veri kontrolü bu ikisini kullanır). */
export function heroSection({
  totals, real, hasMidasTotal, hasMidasImportState, midasTotalPartial, midasSnapshotComplete,
  midasPortfolioTotal, stockMidasTotal, stockAccount, stockPositionsCaptured, cryptoTotal, frozenValue,
  frozenRows, bondsNow, portfolioTotal, snapshotTime, stopajEstimate, siteDailyChange, siteDailyPct,
  dailyRows, dailyLastSessionNote, dailyCryptoScope, usdCashDaily, dailyIncompleteHint, dailyNote = '',
}) {
  const totalValueText = hasMidasTotal ? tl(midasPortfolioTotal) : hasMidasImportState ? '—' : tl(totals.value);
  const totalValueSub = hasMidasTotal
    ? `Hisse/Fon/ETF ${tl(stockMidasTotal)}${stockAccount.cash > 0.5 && stockPositionsCaptured ? ` (${tl(stockAccount.cash)} nakit/takas dahil${stockAccount.cashUSD > 0 ? `; bunun ${tl(stockAccount.cashUSDTRY)} kadarı $${money(stockAccount.cashUSD, 2)} dolar, bugünün kuruyla` : ''})` : ''} + Kripto ${tl(cryptoTotal)}${midasTotalPartial ? ' · kısmi toplam' : ''}${frozenValue > 0.5 ? ` · ${tl(frozenValue)} tasfiyede (${frozenRows.map((row) => row.code).join(', ')}), hesaplamalara katılmaz` : ''}`
    : hasMidasImportState
      ? 'Midas’ın açık pozisyonları doğrulanana kadar hesaplanmıyor'
      : `${totals.fundCount} varlık · ${fmtDate(totals.lastDate)}`;
  const dailyAmount = hasMidasTotal ? siteDailyChange : hasMidasImportState ? null : totals.dayPL;
  const dailyPctValue = hasMidasTotal ? siteDailyPct : hasMidasImportState ? null : totals.dayPct;
  // Hangi fiyat gününün kullanıldığı: fonlar TEFAS'ın ilan ettiği fiyat günüyle (fonun değerleme
  // günü izahnamesine göre önceki iş günü olabilir), ABD varlıkları son seans kapanışıyla.
  const priceDatesOf = (rows) => [...new Set(rows.map((row) => row.quoteDate).filter(Boolean))].sort();
  const liveRows = dailyRows.filter((row) => row.units > 0 && !row.frozen && !row.noDailyChange);
  const fundDates = priceDatesOf(liveRows.filter((row) => isTefasFund(row)));
  const bistDates = priceDatesOf(liveRows.filter((row) => row.currency !== 'USD' && !row.midasCryptoSnapshot && !isTefasFund(row)));
  const usDates = priceDatesOf(liveRows.filter((row) => row.currency === 'USD'));
  const short = (iso) => fmtDate(iso).replace(/ \d{4}$/, '');
  const priceDateNote = [
    fundDates.length ? `fonlar ${fundDates.map(short).join(' / ')} TEFAS fiyatıyla` : '',
    bistDates.length ? `BIST hisseleri ${bistDates.map(short).join(' / ')} fiyatıyla` : '',
    usDates.length ? `ABD ETF'leri ${usDates.map(short).join(' / ')} kapanışıyla` : '',
  ].filter(Boolean).join(', ');
  const dailyHint = hasMidasTotal
    ? (isNum(siteDailyChange)
      ? `Piyasa fiyatlarından hesaplandı${priceDateNote ? ` · ${priceDateNote}` : ''}${dailyLastSessionNote ? ` · ${dailyLastSessionNote}` : ''}${dailyCryptoScope ? ` · ${dailyCryptoScope}` : ''}${usdCashDaily ? ` · dolar nakdin kur farkı ${tlSigned(usdCashDaily)}` : ''}${dailyIncompleteHint ? ` · kısmi: ${dailyIncompleteHint}` : ''}`
      : `Günlük fiyat hareketi hesaplanamadı; eksik: ${dailyIncompleteHint || 'açık pozisyon fiyatı bulunamadı'}`)
    : hasMidasImportState
      ? 'Midas pozisyonları doğrulanana kadar günlük değişim hesaplanmıyor'
      : `${fmtDate(totals.prevDate)} kapanışına göre`;
  const heroTrend = (value) => (value > 0 ? 'hero-up' : value < 0 ? 'hero-down' : '');
  // Toplam kazanç: grafikteki "portföy değeri − yatırılan anapara" farkıyla aynı hesap
  // (ilk kayıttan beri, para giriş/çıkışı hariç; yüzde zaman ağırlıklı). Maliyete göre
  // kâr/zarar Fonlar/ETF/Kripto kartlarındaki "Toplam" rozetlerinde kalır.
  // Bugünün kaydı en fazla 30 dakikada bir yazılır; kutu kartlarla aynı anı göstersin diye
  // son kaydın yerine anlık toplam değer kullanılır.
  const liveEnd = hasMidasTotal && midasSnapshotComplete && real?.endValue > 0 ? portfolioTotal : real?.endValue;
  const totalGain = real && isNum(real.twr)
    ? { total: liveEnd - real.startValue - real.netFlows, totalPct: ((1 + real.twr / 100) * (liveEnd / real.endValue) - 1) * 100 }
    : { total: null, totalPct: null };
  // Son açıklanan aylık TÜFE ve ait olduğu ay (ör. 3 Aralık'ta açıklanan "Kasım 2026 TÜFE %1,11").
  // TÜFE serisi açıklandığı günden itibaren yeni değeri taşır; değerin ait olduğu ay, açıklandığı ayın bir öncesidir.
  const cpi = (() => {
    const values = (DB.benchmarks?.TUFE?.values || []).slice(0, indexForDate(todayInIstanbul()) + 1);
    const est = estimatedInflation(values, 0);
    let pub = todayInIstanbul();
    for (let i = values.length - 1; i > 0; i -= 1) {
      if (values[i] > 0 && values[i - 1] > 0 && values[i] !== values[i - 1]) { pub = DB.calendar[i] || pub; break; }
    }
    const measured = new Date(`${pub.slice(0, 7)}-15T12:00:00Z`);
    measured.setUTCMonth(measured.getUTCMonth() - 1);
    const name = new Intl.DateTimeFormat('tr-TR', { month: 'long', timeZone: 'UTC' }).format(measured);
    const monthName = `${name.charAt(0).toLocaleUpperCase('tr')}${name.slice(1)}`;
    const label = `${monthName} ${measured.getUTCFullYear()} TÜFE (son açıklanan)`;
    return {
      month: measured.toISOString().slice(0, 7),
      monthName,
      text: est ? `${label} %${est.monthly.toFixed(2).replace('.', ',')}` : `${label} —`,
      shortText: est ? `TÜFE %${est.monthly.toFixed(2).replace('.', ',')}` : 'TÜFE —',
    };
  })();
  // Gerçek getiri (para girişlerinden arındırılmış): normalde yanındaki TÜFE ile aynı ayın getirisi;
  // yeni TÜFE açıklanınca o aya geçer. Tüm zamanlar görünümü "Toplam kazanç"taki yüzdeyle aynıdır.
  const cpiMonthReturn = hasMidasTotal ? monthReturn(portfolioHistory(), portfolioFlows(), cpi.month) : null;
  const dividendSum = (from, to) => dividends()
    .filter((item) => item.date > from && (!to || item.date <= to) && item.date >= (trackingStart() || ''))
    .reduce((sum, item) => sum + item.amount, 0);
  const withDividends = (text, amount) => `${text}${amount > 0 ? ` · ${tl(amount)} temettü dahil` : ''}`;
  // Telefonda kutular dar: aynı not kısa haliyle (ör. "TÜFE %1,11 · 3–30 Kas") gösterilir.
  const dayRange = (from, to) => {
    if (from.slice(0, 7) !== to.slice(0, 7)) return `${short(from)} – ${short(to)}`;
    return `${Number(from.slice(8, 10))}–${short(to).replace(/^0/, '')}`;
  };
  const twoNotes = (longText, shortText) => [
    h('small', { class: 'note-long' }, longText), h('small', { class: 'note-short' }, shortText)];
  const cpiMonthNote = () => {
    if (!cpiMonthReturn) return twoNotes(`${cpi.text} · ${cpi.monthName} için yeterli kayıt yok`, `${cpi.shortText} · kayıt yok`);
    return twoNotes(withDividends(
      `${cpi.text}${cpiMonthReturn.partial ? ` · getiri ${short(cpiMonthReturn.from)} – ${short(cpiMonthReturn.to)}` : ''}`,
      dividendSum(cpiMonthReturn.from, cpiMonthReturn.to)),
    `${cpi.shortText}${cpiMonthReturn.partial ? ` · ${dayRange(cpiMonthReturn.from, cpiMonthReturn.to)}` : ''}`);
  };
  const allTimeRealNote = () => (isNum(totalGain.totalPct)
    ? twoNotes(withDividends(`${short(real.startDate)} – bugün · ${cpi.text}`, dividendSum(real.startDate)),
      `${short(real.startDate).replace(/^0/, '')}’den beri · ${cpi.shortText}`)
    : 'ikinci kayıt gününden itibaren');
  // Para ağırlıklı getiri (XIRR): ne zaman ne kadar para eklendiği/çekildiği de hesaba girer ("senin paranın" getirisi).
  // Zaman ağırlıklı "Gerçek getiri" ise para hareketlerinden etkilenmez; ikisi birlikte okunur.
  const moneyWeighted = (() => {
    if (!real || !(real.startValue > 0) || !(liveEnd > 0) || real.dates.length < 2) return null;
    const end = todayInIstanbul();
    const flows = [{ date: real.startDate, amount: -real.startValue }];
    for (const flow of portfolioFlows()) {
      const amount = Number(flow.amount) || 0;
      if (amount && flow.date > real.startDate && flow.date <= end) flows.push({ date: flow.date, amount: -amount });
    }
    flows.sort((a, b) => a.date.localeCompare(b.date));
    flows.push({ date: end, amount: liveEnd });
    const annual = xirr(flows);
    const days = Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${real.startDate}T12:00:00Z`)) / 86400000);
    if (!isNum(annual) || !(days > 0)) return null;
    return { annual, days, period: ((1 + annual / 100) ** (days / 365) - 1) * 100 };
  })();
  const swapIcon = () => h('i', { class: 'hero-swap', 'aria-hidden': 'true' }, ' ⇄');
  // Dokununca iki görünüm arasında geçen özet kutusu (klavyede Enter/Boşluk).
  const heroToggle = (paint, flip) => {
    const box = h('div', { class: 'hero-toggle', role: 'button', tabindex: '0' });
    const toggle = () => { flip(); paint(box); };
    box.addEventListener('click', toggle);
    box.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
    });
    paint(box);
    return box;
  };
  const heroGainBox = () => heroToggle((box) => {
    const total = heroShowsTotal;
    const amount = total ? (isNum(totalGain.totalPct) ? totalGain.total : null) : dailyAmount;
    const share = total ? totalGain.totalPct : dailyPctValue;
    box.replaceChildren(
      h('span', {}, total ? 'Toplam kazanç' : 'Günlük kazanç', swapIcon()),
      h('strong', { class: heroTrend(amount) }, isNum(amount) ? tlSigned(amount) : '—'),
      h('em', { class: heroTrend(share) }, isNum(share) ? pctSigned(share) : ''));
    box.title = 'Dokun: günlük ⇄ toplam kazanç';
    box.setAttribute('aria-label', total ? 'Toplam kazanç; dokununca günlük kazanç' : 'Günlük kazanç; dokununca toplam kazanç');
  }, () => { heroShowsTotal = !heroShowsTotal; });
  const heroRealBox = () => heroToggle((box) => {
    const allTime = heroShowsAllTimeReal;
    const value = allTime ? totalGain.totalPct : cpiMonthReturn?.pct;
    box.replaceChildren(
      h('span', {}, `Gerçek getiri · ${allTime ? 'tüm zamanlar' : cpi.monthName}`, swapIcon()),
      h('strong', { class: heroTrend(value) }, isNum(value) ? pctSigned(value) : '—'),
      h('em', {}, ...[allTime ? allTimeRealNote() : cpiMonthNote()].flat()));
    box.title = `Dokun: ${cpi.monthName} ⇄ tüm zamanlar`;
    box.setAttribute('aria-label', allTime
      ? `Tüm zamanların gerçek getirisi; dokununca ${cpi.monthName} ayı`
      : `${cpi.monthName} ayının gerçek getirisi; dokununca tüm zamanlar`);
  }, () => { heroShowsAllTimeReal = !heroShowsAllTimeReal; });
  // Kurumsal özet bandı. Büyük rakam getiri ve kazancın hesaplandığı toplam (tasfiyedekiler hariç,
  // tahvil dahil); Midas'ın gösterdiği toplam altında küçük yazılır. Uzun açıklamalar "ⓘ ayrıntı"da.
  const showCalc = hasMidasTotal && (frozenValue > 0.5 || bondsNow > 0);
  const heroDetails = hasMidasTotal ? h('details', {
    class: 'hero-more', open: heroDetailsOpen || null,
    ontoggle: (event) => { heroDetailsOpen = event.currentTarget.open; },
  },
  h('summary', {}, `ⓘ ayrıntı${dailyIncompleteHint || midasTotalPartial ? ' · bazı değerler kısmi' : ''}`),
  h('p', {}, totalValueSub),
  showCalc ? h('p', {}, `Getiri ve kazanç ${tl(portfolioTotal)} üzerinden hesaplanır`
    + `${frozenValue > 0.5 ? ' (tasfiyedekiler hariç' : ' ('}${bondsNow > 0 ? `${frozenValue > 0.5 ? ', ' : ''}bankadaki tahvil dahil` : ''}).`) : null,
  h('p', {}, `Günlük kazanç: ${dailyHint}`),
  moneyWeighted ? h('p', {}, `Para ağırlıklı getiri (XIRR): ilk kayıttan (${fmtDate(real.startDate)}) bugüne, ne zaman ne kadar para `
    + `eklediğin de hesaba girer; yıllık karşılığı ${pctSigned(moneyWeighted.annual)}. Gerçek getiri ise zaman ağırlıklıdır, `
    + 'para eklemen ya da çekmen onu değiştirmez.') : null) : null;
  const node = h('section', { class: 'hero' },
    h('div', {},
      h('span', { class: 'hero-eyebrow' }, `PORTFÖY ÖZETİ${snapshotTime ? ` · MİDAS ${snapshotTime}` : ''}`),
      h('h2', {}, showCalc ? tl(portfolioTotal) : totalValueText),
      showCalc
        ? h('p', { class: 'hero-sub' }, [`Midas toplamı ${totalValueText}`,
          frozenValue > 0.5 ? `tasfiyede ${tl(frozenValue)} hariç` : '', bondsNow > 0 ? `tahvil ${tl(bondsNow)} dahil` : '']
          .filter(Boolean).join(' · '))
        : !hasMidasTotal ? h('p', {}, totalValueSub) : null,
      dailyNote ? h('p', { class: 'hero-sub hero-day-note' }, `Günlük kazanç: ${dailyNote}.`) : null),
    h('div', { class: 'hero-figures' },
      heroGainBox(),
      heroRealBox(),
      h('div', { title: 'Para ağırlıklı getiri (XIRR): para eklediğin ya da çektiğin zamanlar da hesaba girer' },
        h('span', {}, 'Para ağırlıklı getiri'),
        h('strong', { class: heroTrend(moneyWeighted?.period) }, moneyWeighted ? pctSigned(moneyWeighted.period) : '—'),
        h('em', {}, ...(moneyWeighted
          ? twoNotes(`${short(real.startDate)} – bugün · XIRR${moneyWeighted.days >= 365 ? ` · yıllık ${pctSigned(moneyWeighted.annual)}` : ''}`,
            `${short(real.startDate).replace(/^0/, '')}’den beri`)
          : ['ikinci kayıt gününden itibaren']))),
      h('div', {},
        h('span', {}, 'Stopaj (tahmini)'),
        h('strong', {}, tl(stopajEstimate)),
        h('em', {}, 'satışta fon kârından')),
      hasMidasTotal ? null : h('p', { class: 'hero-note' }, dailyHint)),
    heroDetails);
  return { node, dailyAmount, totalGain };
}
