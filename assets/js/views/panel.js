/* Panel: portföyün özeti - toplam değer, günlük ve toplam kazanç, pozisyonlar. */

import { h, tl, tlSigned, pct, pctSigned, units as fmtUnits, money, cls, isNum, fmtDate, toast, confirmDialog } from '../util.js';
import { DB, indexForDate, cachedHistory, exactPriceAtIndex } from '../data.js';
import { lineChart, barChart } from '../charts.js';
import { sliceLastDays, xirr } from '../portfolio.js';
import { cashflowCalendar, realReturn, monthReturn, estimatedInflation } from '../insights.js';
import { runDataChecks, isTefasFund } from '../verify.js';
import { fifoLots, fifoStopaj, lotsMatchUnits } from '../tax.js';
import { isTurkishMarketClosed } from '../holidays.js';
import {
  transactions, removeTransaction, daysSinceBackup, getMidasAccountSnapshot, valueHistory,
  recordPortfolioValue, settleRecordedValues, recordMonthlySnapshot, setPortfolioValue, removePortfolioValue, cashflows,
  midasBaselineState, pendingCashflow, updateMidasBaseline, attachBaselineBook, trackingStart, trackingBaseline, alignTrackingStartValue, setTrackingBaselineCash,
  recordDayPositions, dayOpeningRows, excludeFrozenFromRecords, fifoLotsCloud, syncFifoLots, sinceStartLedger, syncSinceStartLedger,
  confirmPendingCashflow, rejectPendingCashflow, revisePendingCashflow, dividends, dividendsBetween, manualCashflowsBetween, addScanWindows,
  bonds, settings, setSetting,
} from '../store.js';
import { accountWindows, hasInteriorDays, pendingFlowDate, rebuildScanGaps, istanbulDay, scanTradesBetween } from '../scan-rebuild.js';
import {
  currentMidasPositions, currentMidasCryptoPositions, addSiteMarketMetrics, applyDailyMarketTransactions,
  groupAssetRows, assetType, midasStockAccountValue, assetLabel, fundStopajRate, midasBaseline,
  unexplainedChange, cashflowThreshold, weeklyMarketGain, accountBook, bookCashflow,
} from '../asset-groups.js';
import { tile, fundParts, groupTiles, plBadge } from './tiles.js';
import { sectionCard, toneCard, SECTION_TONES, emptyState, rangeSelector, sortableTable, RANGES } from './common.js';
import { goalSection } from './goal.js';
import { portfolioHistory, portfolioFlows, bondsValueToday, bondValueTRY, bondYield, bondCashflows, bondTaxReminderDue, BOND_TAX_DECISION_UNTIL } from '../bonds.js';

/**
 * Fon TEFAS'ta fiyat yayımlamayı bırakmış mı?
 * Kapanan fonlarda son bilinen fiyat sonsuza kadar taşınır; kullanıcı donmuş
 * bir değere baktığını bilmeli.
 */
const DURMUS_GUN_ESIGI = 7;

function fiyatiDurmus(holding) {
  if (!holding.lastPriceDate || !DB.meta.lastDataDate) return false;
  const fark = (new Date(DB.meta.lastDataDate) - new Date(holding.lastPriceDate)) / 86400000;
  return fark > DURMUS_GUN_ESIGI;
}

function todayInIstanbul() {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function signedCurrency(value, currency = 'TRY') {
  if (!isNum(value)) return '—';
  const rendered = new Intl.NumberFormat('tr-TR', {
    style: 'currency', currency: currency === 'USD' ? 'USD' : 'TRY', maximumFractionDigits: 2,
  }).format(Math.abs(value));
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${rendered}`;
}

// Özet bandındaki kutu: sayfa açılınca günlük kazanç; dokununca toplam kazanç (panel her
// dakika yeniden çizilse de seçim korunur, sayfa yenilenince günlüğe döner).
let heroShowsTotal = false;
// Gerçek getiri kutusu: sayfa açılınca son açıklanan TÜFE ayının getirisi; dokununca tüm zamanlar.
let heroShowsAllTimeReal = false;
// Özet bandındaki "ⓘ ayrıntı" açık mı (panel dakikada bir yeniden çizilince kapanmasın).
let heroDetailsOpen = false;
// Portföy grafiğinin seçimleri: site dakikada bir yeniden çizilince başa dönmesin.
// Site açılınca son 1 hafta gösterilir; seçilen aralık oturum boyunca korunur.
let savedChartRange = '1h';
let savedChartMode = 'deger';
// "Kayıtlı günler" kutusu: dakikalık yeniden çizimde kapanmasın, yazılan tarih/tutar silinmesin.
const historyDraft = { open: false, date: '', value: '' };
// Para hareketi sorusunda seçilen gün: panel dakikada bir yeniden çizilince öneriye dönmesin.
let pendingDateChoice = { key: null, date: null };

export function renderPanel(ctx) {
  const { analysis, navigate } = ctx;
  const { totals, open, series } = analysis;
  // Başlangıçtan beri maliyet defteri ve satış kârları: PC'de Midas işlemlerinden hesaplanıp
  // hesaba yazılır (kartlar bunu kullanır), telefon hesaptan okur. Satılan adetlerin kârı
  // böylece kartlar ve toplam kazançla aynı başlangıç değerinden (3 Kasım) ölçülür.
  const startRows = trackingStart() ? trackingBaseline()?.rows || null : null;
  {
    const midasTxs = (ctx.analysisTransactions || transactions()).filter((tx) => tx.source === 'midas');
    if (trackingStart() && startRows && midasTxs.length) {
      const calc = cashflowCalendar(midasTxs, trackingStart(), startRows);
      syncSinceStartLedger({
        positions: Object.fromEntries(Object.entries(calc.sinceStart).map(([code, entry]) => [code, {
          units: Math.round(entry.units * 1e6) / 1e6, cost: Math.round(entry.cost * 100) / 100,
        }])),
        realized: calc.realizedSales.filter((sale) => sale.date >= trackingStart()).map((sale) => ({
          date: sale.date, code: sale.code, amount: Math.round(sale.amount * 100) / 100, unmatched: Boolean(sale.unmatched),
        })),
      });
    }
  }
  const ledgerRealized = sinceStartLedger()?.realized || null;
  const midasSnapshot = getMidasAccountSnapshot();
  const midasSummary = midasSnapshot?.summary;
  const stockPositionsCaptured = midasSnapshot?.positionsSource === 'midas-visible-v1'
    && midasSnapshot.positionsCaptured === true;
  const stockSummaryCaptured = midasSnapshot?.summarySource === 'midas-visible-v1'
    && Number.isFinite(midasSummary?.totalValue) && midasSummary.totalValue >= 0;
  const cryptoPositionsCaptured = midasSnapshot?.cryptoPositionsSource === 'midas-visible-v1'
    && midasSnapshot.cryptoPositionsCaptured === true;
  const rawSnapshotPositions = [
    ...(currentMidasPositions() || []),
    ...(currentMidasCryptoPositions() || []),
  ];
  const measuredSnapshotPositions = addSiteMarketMetrics(rawSnapshotPositions);
  const stockAccount = midasStockAccountValue(measuredSnapshotPositions
    .filter((row) => !row.midasCryptoSnapshot));
  // Başlangıç günü bitince başlangıç değeri, kartların başlangıç anındaki pozisyon değerleri + nakit olur.
  {
    const start = trackingStart();
    const base = trackingBaseline();
    if (stockPositionsCaptured && start && base && base.date === start && todayInIstanbul() === start) {
      setTrackingBaselineCash(stockAccount.cash);
    }
    // Nakit başlangıç anının nakdi olmalı (sonraki taramada nakit alıma gitmiş olabilir).
    if (stockPositionsCaptured && start && base && base.date === start && !base.alignedAt
      && Number.isFinite(base.cash) && todayInIstanbul() > start) {
      const baseSum = Object.values(base.rows || {}).reduce((sum, row) => sum + row.units * row.unitTRY, 0);
      alignTrackingStartValue(baseSum + base.cash);
    }
  }
  const stockMidasTotal = stockPositionsCaptured ? stockAccount.total
    : stockSummaryCaptured ? midasSummary.totalValue : 0;
  const cryptoRows = measuredSnapshotPositions.filter((row) => row.midasCryptoSnapshot);
  const measuredCryptoValue = cryptoRows.reduce((sum, row) =>
    sum + (isNum(row.marketValueTRY) ? row.marketValueTRY : 0), 0);
  const liveCryptoValuationComplete = cryptoRows.length > 0
    && cryptoRows.every((row) => row.liveQuoteUsed && isNum(row.marketValueTRY));
  const cryptoTotal = cryptoPositionsCaptured
    ? liveCryptoValuationComplete ? measuredCryptoValue
      : Math.max(Number(midasSnapshot?.cryptoSummarySource === 'midas-visible-v1'
        ? midasSnapshot.cryptoSummary?.totalValue : 0) || 0, measuredCryptoValue)
    : 0;
  const midasPortfolioTotal = stockMidasTotal + cryptoTotal;
  const accountTransactions = transactions();
  const midasHistoryCodes = [...new Set(accountTransactions
    .filter((tx) => tx.source === 'midas')
    .map((tx) => String(tx.code || '').toUpperCase())
    .filter(Boolean))];
  const expectsStockSnapshot = midasHistoryCodes.some((code) => DB.byCode.get(code)?.kind !== 'CRYPTO');
  const expectsCryptoSnapshot = midasHistoryCodes.some((code) => DB.byCode.get(code)?.kind === 'CRYPTO');
  const missingCryptoSnapshot = !cryptoPositionsCaptured
    && (expectsCryptoSnapshot || Boolean(midasSnapshot?.cryptoScanFailedAt));
  const missingStockSnapshot = !stockPositionsCaptured && !stockSummaryCaptured
    && (expectsStockSnapshot || Boolean(midasSnapshot?.stockScanFailedAt));
  const midasSnapshotComplete = !missingStockSnapshot && !missingCryptoSnapshot;
  // Show the verified account subtotal even if another Midas workspace could
  // not be read. Hiding a valid ~₺400k investment snapshot because Crypto is
  // missing made the panel look empty and concealed which account was missing.
  const hasMidasTotal = (stockPositionsCaptured || stockSummaryCaptured || cryptoPositionsCaptured)
    && midasPortfolioTotal >= 0;
  const midasTotalPartial = hasMidasTotal && !midasSnapshotComplete;
  const hasMidasImportState = midasHistoryCodes.length > 0
    || Boolean(midasSnapshot?.stockScanFailedAt || midasSnapshot?.cryptoScanFailedAt
      || midasSnapshot?.positionsSource === 'midas-visible-v1'
      || midasSnapshot?.cryptoPositionsSource === 'midas-visible-v1');
  const positionsVerified = stockPositionsCaptured || cryptoPositionsCaptured;
  const snapshotPositions = measuredSnapshotPositions.map((row) =>
    row.midasCryptoSnapshot && midasPortfolioTotal > 0 && isNum(row.marketValueTRY)
      ? { ...row, allocationPct: row.marketValueTRY / midasPortfolioTotal * 100 }
      : row);
  const dailyPositionCoverageComplete = (stockPositionsCaptured || !expectsStockSnapshot)
    && (cryptoPositionsCaptured || !expectsCryptoSnapshot);
  // Gün başı adetleri: bugün adedi artan varlığın yeni adetleri alış maliyetiyle sayılır.
  const previousTradingDay = (() => {
    const day = new Date(`${todayInIstanbul()}T12:00:00Z`);
    for (let i = 0; i < 10; i += 1) {
      day.setUTCDate(day.getUTCDate() - 1);
      const iso = day.toISOString().slice(0, 10);
      if (!isTurkishMarketClosed(iso)) return iso;
    }
    return null;
  })();
  const openingRows = stockPositionsCaptured ? dayOpeningRows(todayInIstanbul(), previousTradingDay) : null;
  if (stockPositionsCaptured) {
    const dayRows = {};
    for (const row of snapshotPositions) {
      const purchasePL = isNum(row.purchasePLTRY) ? row.purchasePLTRY : row.totalPLTRY;
      if (row.code && row.units > 0) dayRows[row.code] = {
        units: row.units,
        midasCost: isNum(row.marketValueTRY) && isNum(purchasePL) ? Math.round((row.marketValueTRY - purchasePL) * 100) / 100 : null,
      };
    }
    recordDayPositions(todayInIstanbul(), dayRows, midasSnapshot.stockCapturedAt || null);
  }
  // Bugünün işlemleri + hafta sonu/tatilde verilip bugün gerçekleşen fon emirleri.
  const recentMidasTransactions = accountTransactions.filter((tx) => tx.source === 'midas'
    && (previousTradingDay ? String(tx.date || '').slice(0, 10) > previousTradingDay
      : String(tx.date || '').slice(0, 10) === todayInIstanbul())
    && String(tx.date || '').slice(0, 10) <= todayInIstanbul());
  const dailyMarket = applyDailyMarketTransactions(snapshotPositions, recentMidasTransactions,
    todayInIstanbul(), { positionsComplete: dailyPositionCoverageComplete, openingRows, windowStart: previousTradingDay });
  const dailyPositions = dailyMarket.rows;
  // Do not infer an open holding from Midas order history.
  const displayPositions = positionsVerified ? dailyPositions
    : hasMidasTotal ? [] : open.filter((row) => !row.closed);
  // Tasfiyedeki fonlar (THF, TP2) yalnızca görüntü için listelenir; hiçbir hesaba katılmaz.
  // Üstteki toplam Midas toplamı olarak kalır; kayıtlar, getiriler, kazanç ve paylar bu
  // fonlar çıkarılmış "hesaplanan toplam" ile yapılır.
  const frozenRows = snapshotPositions.filter((row) => row.frozen && isNum(row.marketValueTRY));
  const frozenValue = frozenRows.reduce((sum, row) => sum + row.marketValueTRY, 0);
  const calcTotal = midasPortfolioTotal - frozenValue;
  // Bankadan alınan tahvil/eurobond (elle eklenir): değeri, getiri ve kazanç hesaplarına katılır.
  // Günlük kayıtlar Midas'tan yazılmaya devam eder; tahvil değeri okurken eklenir (bonds.js).
  const bondsNow = bondsValueToday();
  const portfolioTotal = calcTotal + bondsNow;
  const bondFlowsNow = portfolioFlows().filter((flow) => flow.source === 'tahvil');
  const bondsProfit = bondsNow - bondFlowsNow.reduce((sum, flow) => sum + flow.amount, 0);
  {
    const base = trackingBaseline();
    const codes = frozenRows.map((row) => row.code);
    const amount = codes.reduce((sum, code) => {
      const row = base?.rows?.[code];
      return sum + (row && Number.isFinite(row.units * row.unitTRY) ? row.units * row.unitTRY : 0);
    }, 0);
    if (stockPositionsCaptured && codes.length && amount > 0) excludeFrozenFromRecords(codes, amount, todayInIstanbul());
  }
  const calculatedPositionsValue = snapshotPositions.reduce((sum, row) =>
    sum + (isNum(row.marketValueTRY) ? row.marketValueTRY : 0), 0);
  const accountValueConsistent = !hasMidasTotal || calculatedPositionsValue <= midasPortfolioTotal * 1.1;
  const positionSnapshotConsistent = accountValueConsistent
    && snapshotPositions.every((row) => isNum(row.marketValueTRY));
  const dailyRows = dailyPositions;
  const dailyMissing = dailyRows.filter((row) => !isNum(row.dailyPLTRY)
    && !dailyMarket.missingCodes.some((message) => message === `${row.code} (önceki kapanış fiyatı yok)`))
    .map((row) => {
      if (!(row.units > 0)) return `${row.code} (adet yok)`;
      if (row.quoteStale) return row.quoteAgeMinutes === null
        ? `${row.code} (kotasyon zamanı yok; günlük hesaba alınmadı)`
        : `${row.code} (kotasyon ${row.quoteAgeMinutes} dk eski; günlük hesaba alınmadı)`;
      if (row.quoteMissing) return `${row.code} (${row.quoteMissingReason})`;
      if (!row.siteDataAvailable) return `${row.code} (fiyat yok)`;
      return `${row.code} (önceki kapanış fiyatı yok)`;
    });
  const dailyIncompleteHint = [...new Set([
    ...dailyMarket.missingCodes,
    missingStockSnapshot ? 'yatırım pozisyonları doğrulanmadı' : '',
    missingCryptoSnapshot ? 'kripto hesabı doğrulanmadı' : '',
    ...dailyMissing,
  ].filter(Boolean))].join(', ');
  const dailyCryptoScope = cryptoPositionsCaptured ? 'kripto dahil'
    : missingCryptoSnapshot ? 'kripto hariç' : '';
  // Hesaplanabilen pozisyonların toplamı her zaman gösterilir; eksik kalanlar
  // ipucunda listelenir. Kart hiçbir zaman tümüyle boş kalmamalı.
  const siteDailyChange = dailyMarket.total;
  const siteDailyBase = dailyMarket.base - dailyPositions.filter((row) => row.frozen)
    .reduce((sum, row) => sum + (isNum(row.marketValuePrevTRY) ? row.marketValuePrevTRY : 0), 0);
  const siteDailyPct = siteDailyBase > 0 && isNum(siteDailyChange)
    ? siteDailyChange / siteDailyBase * 100 : null;
  const lastSessionDates = [...new Set(dailyRows.map((row) => row.dailyFromLastSession)
    .filter((value) => typeof value === 'string'))].sort();
  const dailyLastSessionNote = dailyRows.some((row) => row.dailyFromLastSession)
    ? `bugün piyasa hareketi yok; son işlem günü${lastSessionDates.length ? ` (${lastSessionDates.map(fmtDate).join(', ')})` : ''} kapanışına göre`
    : '';
  const snapshotAt = [
    stockPositionsCaptured ? midasSnapshot.stockCapturedAt : null,
    stockSummaryCaptured ? midasSnapshot.summaryCapturedAt : null,
    cryptoPositionsCaptured ? midasSnapshot.cryptoCapturedAt : null,
  ].filter(Boolean).sort().at(-1);
  const snapshotTime = snapshotAt
    ? new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(snapshotAt))
    : null;
  const verifiedAccounts = [
    stockPositionsCaptured || stockSummaryCaptured ? 'yatırım' : '',
    cryptoPositionsCaptured ? 'kripto' : '',
  ].filter(Boolean);
  const accountLabel = `Midas ${verifiedAccounts.join(' + ')} hesabı`;

  if (!open.length && !analysis.closed.length && !snapshotPositions.length && !hasMidasTotal) {
    return emptyState(
      'Henüz işlem yok',
      'Portföyünü görmek için önce fon alım işlemlerini gir. Fon kodunu ve tarihi seçince '
      + 'birim fiyat TEFAS verisinden otomatik doldurulur.',
      'İlk işlemi ekle',
      () => navigate('islemler'),
    );
  }

  const root = h('div', { class: 'stack' });
  const missingPositionScans = [
    missingStockSnapshot
      ? 'yatırım hesabındaki hisse/fon Pozisyonlar tablosu' : '',
    missingCryptoSnapshot
      ? 'Kripto hesabındaki Pozisyonlar tablosu' : '',
  ].filter(Boolean);
  if (missingPositionScans.length) {
    root.append(h('div', { class: 'notice warn' },
      `${missingPositionScans.join(' ve ')} henüz doğrulanmadı. Emir geçmişindeki işlemler açık pozisyon olarak kullanılmıyor; ilgili Midas görünümünde Pozisyonlar tablosunu açıp aktarımı çalıştır.`));
  }
  const lastStockScanFailed = midasSnapshot?.stockScanFailedAt
    && (!midasSnapshot.stockCapturedAt || midasSnapshot.stockScanFailedAt > midasSnapshot.stockCapturedAt);
  const lastCryptoScanFailed = midasSnapshot?.cryptoScanFailedAt
    && (!midasSnapshot.cryptoCapturedAt || midasSnapshot.cryptoScanFailedAt > midasSnapshot.cryptoCapturedAt);
  if (lastStockScanFailed || lastCryptoScanFailed) {
    root.append(h('div', { class: 'notice warn' },
      'Son Midas taraması Pozisyonlar tablosunu doğrulayamadı. Önceki doğrulanmış anlık görüntü korunuyor; yeniden aktarım yapana kadar bu veriler güncel kabul edilmemeli.'));
  }
  // Adet, maliyet ve nakit yalnızca Midas taramasında güncellenir; fiyatlar
  // kendiliğinden yenilense de eski tarama alım/satım/temettüyü kaçırır.
  const MIDAS_STALE_DAYS = 3;
  // Boş kripto hesabı (pozisyon yok, değer 0) eskiyemez: oradaki alım parayı önce yatırım
  // hesabından çeker ve yatırım hesabı taramasında görünür.
  const cryptoHasHoldings = (midasSnapshot?.cryptoPositions || []).some((row) => row?.units > 0)
    || Number(midasSnapshot?.cryptoSummary?.totalValue) > 0;
  const midasScanAges = [
    stockPositionsCaptured ? ['Yatırım hesabının', midasSnapshot.stockCapturedAt] : null,
    cryptoPositionsCaptured && cryptoHasHoldings ? ['Kripto hesabının', midasSnapshot.cryptoCapturedAt] : null,
  ].filter(Boolean).map(([label, at]) => [label, (Date.now() - Date.parse(at)) / 86400000])
    .filter(([, days]) => Number.isFinite(days) && days >= MIDAS_STALE_DAYS);
  const oldestScanDays = midasScanAges.length ? Math.floor(Math.max(...midasScanAges.map(([, days]) => days))) : 0;
  // Ocak hatırlatması: TL devlet tahvili kuponunda %0 stopaj kararının süresi doldu.
  if (bondTaxReminderDue(todayInIstanbul())) {
    root.append(h('div', { class: 'notice warn' },
      `TL devlet tahvili kuponunda %0 stopaj kararı ${fmtDate(BOND_TAX_DECISION_UNTIL)} tarihinde sona erdi. `
      + 'Kararın uzatılıp uzatılmadığına bak (banka ya da Resmî Gazete). Oran değiştiyse Ayarlar → Vergi’de yeni oranı yaz; '
      + `sonraki kuponlar ve tahvilin değeri ona göre hesaplanır (şu an %${Number(settings().bondCouponTaxPct) || 0}). `,
      h('button', { class: 'btn btn-sm', type: 'button', style: 'margin-left:6px', onclick: () => navigate('ayarlar') }, 'Ayarlara git'),
      h('button', {
        class: 'btn btn-sm', type: 'button', style: 'margin-left:6px',
        onclick: () => setSetting('bondTaxReminderDone', BOND_TAX_DECISION_UNTIL),
      }, 'Kontrol ettim')));
  }
  if (oldestScanDays >= MIDAS_STALE_DAYS) {
    root.append(h('div', { class: 'notice warn' },
      `${midasScanAges.map(([label]) => label).join(' ve ')} son Midas taraması ${oldestScanDays} gün önce yapıldı. Fiyatlar güncel ama adet, ortalama maliyet ve nakit o günkü haliyle duruyor; `
      + 'bu sürede alım/satım, temettü ya da para yatırma olduysa toplam değer yanlış olabilir. '
      + 'Okuttuğunda aradaki günler işlem geçmişinden düzeltilir. ',
      h('button', {
        class: 'btn btn-sm', type: 'button', style: 'margin-left:6px',
        onclick: () => navigate('islemler'),
      }, 'Midas’tan yeniden oku')));
  }
  // Kaydın hangi fiyatlarla yazıldığı: TL fiyatlı fon ve BIST hisseleri (gün kapanınca kesin fiyatla düzeltilir).
  const valueBasis = Object.fromEntries(snapshotPositions
    .filter((row) => !row.frozen && !row.priceFromMidasBecauseStale && !row.midasCryptoSnapshot
      && (row.currency || 'TRY') === 'TRY' && row.units > 0 && isNum(row.price) && row.price > 0)
    .map((row) => [row.code, [row.units, row.price]]));
  if (hasMidasTotal && midasSnapshotComplete) {
    recordPortfolioValue(todayInIstanbul(), calcTotal, valueBasis);
    const settled = settleRecordedValues(todayInIstanbul(), (code, date) => {
      const index = DB.indexOf.get(date);
      return index === undefined ? null : exactPriceAtIndex(cachedHistory(code), index);
    });
    if (settled.length) console.info('Geçmiş gün kayıtları kesin fiyatla düzeltildi', settled);
    // Aylık rapor için ayın son pozisyon fotoğrafı (ay boyunca güncellenir); tasfiyedekiler hariç.
    recordMonthlySnapshot(todayInIstanbul(), {
      total: calcTotal,
      frozenValue: Math.round(frozenValue * 100) / 100,
      frozenCodes: frozenRows.map((row) => row.code),
      cash: stockPositionsCaptured ? stockAccount.cash : 0,
      rows: snapshotPositions.filter((row) => !row.frozen && isNum(row.marketValueTRY) && row.marketValueTRY > 0).map((row) => ({
        code: row.code,
        group: assetType(row.code, row.kind, row.category),
        label: assetLabel(row.code) || '',
        currency: row.currency || 'TRY',
        units: row.units,
        price: row.price,
        value: Math.round(row.marketValueTRY * 100) / 100,
        unitTRY: row.units > 0 ? row.marketValueTRY / row.units : null,
        totalPLTRY: isNum(row.totalPLTRY) ? Math.round(row.totalPLTRY * 100) / 100 : null,
        purchasePLTRY: isNum(row.purchasePLTRY) ? Math.round(row.purchasePLTRY * 100) / 100 : null,
        totalPct: isNum(row.totalPct) ? row.totalPct : null,
        frozen: Boolean(row.frozen),
      })),
    }, [midasSnapshot?.stockCapturedAt, midasSnapshot?.cryptoCapturedAt].filter(Boolean).sort().at(-1) || null);
  }

  /* ------------------------------------------------- para giriş/çıkış tespiti */

  // Yeni Midas taraması geldiyse önceki taramayla karşılaştır: fiyat
  // hareketiyle açıklanamayan fark para yatırma/çekme olabilir; kullanıcıya sor.
  const scannedBaseline = midasBaseline();
  // Defter (nakit + maliyet + gerçekleşen kâr) taramayla birlikte saklanır; sonraki taramada
  // para girişi fiyatlardan değil bununla bulunur. Kriptoda varlık varsa defter kullanılmaz.
  const currentBaseline = scannedBaseline ? {
    ...scannedBaseline,
    book: trackingStart() && !cryptoHasHoldings ? accountBook(
      snapshotPositions.filter((row) => !row.midasCryptoSnapshot), stockAccount.cash,
      sinceStartLedger(), trackingBaseline()?.rows) : null,
  } : null;
  const previousBaseline = midasBaselineState();
  // İki tarama arasında fiyat hareketiyle (aradaki alım-satımların kârı/zararı dahil) açıklanamayan değişim.
  const detectCashflow = (before, after) => {
    // Kripto hesabı ilk kez okunduysa eklenen değer para girişi değildir.
    const cryptoNewlyCaptured = !before?.key?.split('|')[1] && after.key.split('|')[1];
    const priceChange = before && !cryptoNewlyCaptured
      ? unexplainedChange(before, after, scanTradesBetween(before.key, after.key)) : null;
    const booked = priceChange ? bookCashflow(before.book, after.book) : null;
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
  const pending = pendingCashflow();
  if (pending) {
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
    root.append(h('div', { class: 'notice warn' },
      h('strong', {}, deposit ? `Hesaba ${tl(pending.amount)} para eklendi mi?` : `Hesaptan ${tl(-pending.amount)} para çekildi mi?`),
      ` Son iki Midas taraması arasında (${pending.from ? fmtDate(istanbulDay(pending.from) || pending.from.slice(0, 10)) : '—'} → ${fmtDate(istanbulDay(pending.to) || pending.date)}) toplam değer, hisse/fon/ETF/kripto fiyat hareketiyle açıklanamayacak kadar ${deposit ? 'arttı' : 'azaldı'}. `
      + 'Evet dersen yatırılan para olarak kaydedilir ve gerçek getiri hesabında getiri sayılmaz. '
      + 'Bu tutarın içinde temettü varsa İşlemler → Temettü Geliri’ne gir; temettü kadarı otomatik olarak getiriye geçer. ',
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
      }, 'Hayır, Midas’ı yeniden eşitle')));
  }
  // Geç okutulan taramada aradaki günler düzeltilir; değer değiştiyse panel yeniden çizilir.
  rebuildScanGaps().then((changed) => { if (changed) ctx.refresh(); })
    .catch((error) => console.warn('Aradaki günler düzeltilemedi', error));
  const real = hasMidasTotal ? realReturn(portfolioHistory(), portfolioFlows()) : null;

  const txs = ctx.analysisTransactions || transactions();
  // Tahmini stopaj (bugün satılsa): aracı kurum gibi "ilk giren ilk çıkar" partileriyle.
  // Partiler Midas işlem geçmişinden çıkarılır (yalnızca PC'de); adetleri Midas'la tutarsa
  // hesaba yazılır ve telefon da aynı partileri kullanır. Tutmazsa (eksik geçmiş) Midas'ın
  // ortalama maliyeti kullanılır. Geçmiş satışların kârı eklenmez: onların stopajı kesildi.
  const hasMidasHistory = txs.some((tx) => tx.source === 'midas');
  const cloudLots = fifoLotsCloud();
  const lotsToSync = {};
  const stopajRows = [];
  for (const position of snapshotPositions) {
    if (assetType(position.code, position.kind, position.category) !== 'Fon'
      || ['THF', 'TP2'].includes(position.code) || !(position.units > 0) || !isNum(position.marketValueTRY)) continue;
    let lots = null;
    if (hasMidasHistory) {
      const built = fifoLots(txs.filter((tx) => tx.source === 'midas'), position.code).lots;
      if (lotsMatchUnits(built, position.units)) {
        lots = built;
        lotsToSync[position.code] = { units: position.units, lots: built.map((lot) => ({
          date: lot.date, units: Math.round(lot.units * 1e6) / 1e6, unitCost: Math.round(lot.unitCost * 1e6) / 1e6,
        })) };
      }
    } else if (cloudLots?.[position.code] && lotsMatchUnits(cloudLots[position.code].lots, position.units)) {
      lots = cloudLots[position.code].lots;
    }
    const price = position.marketValueTRY / position.units;
    if (lots) {
      const result = fifoStopaj(lots, price, (date) => fundStopajRate(position.code, date, todayInIstanbul()));
      if (result.profit > 0 || result.amount > 0) {
        stopajRows.push({ code: position.code, profit: result.profit, rate: result.rate, reason: result.reason,
          amount: result.amount, method: 'FIFO', lots: lots.length });
      }
      continue;
    }
    const purchasePL = Number.isFinite(position.purchasePLTRY) ? position.purchasePLTRY : position.totalPLTRY;
    if (!(purchasePL > 0)) continue;
    const { rate, reason } = fundStopajRate(position.code, '', todayInIstanbul());
    stopajRows.push({ code: position.code, profit: purchasePL, rate, reason: `${reason} · ortalama maliyetle`, amount: purchasePL * rate, method: 'ortalama' });
  }
  if (hasMidasHistory && Object.keys(lotsToSync).length) syncFifoLots(lotsToSync);
  stopajRows.sort((a, b) => b.amount - a.amount);
  const stopajEstimate = stopajRows.reduce((sum, row) => sum + row.amount, 0);

  // Finansal hedefin vergi sonrası hesabı: bundan sonraki kazancın vergi oranı, varlıkların değerine göre
  // ortalama. Fonlar uzun vadede (1 yıl kuralı dahil) stopaj oranıyla, BIST hissesi ve kripto %0, ABD ETF'leri
  // en düşük gelir vergisi dilimi %15, tahviller kupon stopajı ayarıyla.
  const goalTaxPct = (() => {
    let weighted = 0;
    let total = 0;
    for (const position of snapshotPositions) {
      if (['THF', 'TP2'].includes(position.code) || !(position.marketValueTRY > 0)) continue;
      const type = assetType(position.code, position.kind, position.category);
      const usd = position.currency === 'USD' || String(position.kind || '').toUpperCase() === 'US_ETF';
      const rate = type === 'Fon' || (type === 'ETF' && !usd) ? fundStopajRate(position.code, '2000-01-01', todayInIstanbul()).rate
        : type === 'ETF' ? 0.15 : 0;
      weighted += position.marketValueTRY * rate;
      total += position.marketValueTRY;
    }
    if (bondsNow > 0) {
      weighted += bondsNow * (Number(settings().bondCouponTaxPct) || 0) / 100;
      total += bondsNow;
    }
    return total > 0 ? weighted / total * 100 : null;
  })();

  /* ------------------------------------------------------------------ KPI'lar */

  const totalValueText = hasMidasTotal ? tl(midasPortfolioTotal) : hasMidasImportState ? '—' : tl(totals.value);
  const totalValueSub = hasMidasTotal
    ? `Hisse/Fon/ETF ${tl(stockMidasTotal)}${stockAccount.cash > 0.5 && stockPositionsCaptured ? ` (${tl(stockAccount.cash)} nakit/takas dahil)` : ''} + Kripto ${tl(cryptoTotal)}${midasTotalPartial ? ' · kısmi toplam' : ''}${frozenValue > 0.5 ? ` · ${tl(frozenValue)} tasfiyede (${frozenRows.map((row) => row.code).join(', ')}), hesaplamalara katılmaz` : ''}`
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
      ? `Piyasa fiyatlarından hesaplandı${priceDateNote ? ` · ${priceDateNote}` : ''}${dailyLastSessionNote ? ` · ${dailyLastSessionNote}` : ''}${dailyCryptoScope ? ` · ${dailyCryptoScope}` : ''}${dailyIncompleteHint ? ` · kısmi: ${dailyIncompleteHint}` : ''}`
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
  root.append(h('section', { class: 'hero' },
    h('div', {},
      h('span', { class: 'hero-eyebrow' }, `PORTFÖY ÖZETİ${snapshotTime ? ` · MİDAS ${snapshotTime}` : ''}`),
      h('h2', {}, showCalc ? tl(portfolioTotal) : totalValueText),
      showCalc
        ? h('p', { class: 'hero-sub' }, [`Midas toplamı ${totalValueText}`,
          frozenValue > 0.5 ? `tasfiyede ${tl(frozenValue)} hariç` : '', bondsNow > 0 ? `tahvil ${tl(bondsNow)} dahil` : '']
          .filter(Boolean).join(' · '))
        : !hasMidasTotal ? h('p', {}, totalValueSub) : null),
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
    heroDetails));

  // Veri kontrolü: rakamlar kendi içinde ve kaynaklarla tutarlı mı? Sonuç Ayarlar'da gösterilir
  // (↻ Yenile ile tekrar çalışır).
  if (hasMidasTotal) {
    runDataChecks({
      snapshot: midasSnapshot, rows: displayPositions, stockAccount, cryptoTotal, total: midasPortfolioTotal, recordTotal: calcTotal,
      dailyAmount, history: valueHistory(), flows: cashflows(), start: trackingStart(), baseline: trackingBaseline(),
      // Tahvilin kazancı kartlarda yok; karşılaştırmadan önce çıkarılır.
      totalGain: isNum(totalGain.total) ? totalGain.total - bondsProfit : null, openingRows,
      realizedSinceStart: !trackingStart() ? 0
        : (ledgerRealized || cashflowCalendar(txs, trackingStart(), startRows).realizedSales
          .filter((sale) => sale.date >= trackingStart())).reduce((sum, sale) => sum + sale.amount, 0),
      dividendsSinceStart: trackingStart() ? dividends().filter((item) => item.date >= trackingStart())
        .reduce((sum, item) => sum + item.amount, 0) : 0,
      pending: pendingCashflow(), oversold: analysis.holdings.filter((x) => x.oversold
        && (!trackingStart() || String(x.oversoldDate || '') >= trackingStart())).map((x) => x.code),
    });
  }

  const stopajContent = stopajRows.length
    ? h('div', { class: 'fund-tiles' }, stopajRows.map((row) => {
      const parts = fundParts(row.code);
      return tile({
        code: row.code, top: parts.issuer || 'Fon', name: parts.name,
        figs: [
          { label: 'Fon kârı', value: tl(row.profit) },
          { label: 'Oran', value: pct(row.rate * 100, 1) },
          { label: 'Stopaj', value: tl(row.amount) },
        ],
        foot: [row.reason],
      });
    }))
    : h('p', { class: 'dim', style: 'margin:0' },
      'Vergili fonlarda kâr oluştuğunda tahmini stopaj burada gösterilir.');
  const stopajSection = toneCard({
    tone: 'violet', icon: '%', title: 'Stopaj Kesintileri',
    sub: 'Hisse yoğun fonlar %0, ≥%51 BIST hisseli fonlar 1 yıl sonra %0, diğerleri %17,5 · portföy değerini etkilemez',
    figure: tl(stopajEstimate), figureSub: 'tahmini toplam',
  }, stopajContent);

  if (txs.length >= 5 && daysSinceBackup() === null) {
    root.append(h('div', { class: 'notice' },
      `${txs.length} işlem girdin ama henüz yedek almadın. Veriler yalnızca bu `
      + 'tarayıcıda duruyor; tarayıcı verilerini temizlersen kaybolur. ',
      h('button', {
        class: 'btn btn-sm', type: 'button', style: 'margin-left:6px',
        onclick: () => navigate('ayarlar'),
      }, "Ayarlar'dan yedek al")));
  }

  /* ------------------------------------------------------ portföy değeri grafiği */

  let rangeKey = savedChartRange;
  // Grafik görünümü: değer + yatırılan para, kazanç (₺) ya da gerçek getiri (%).
  let chartMode = savedChartMode;
  const chartBox = h('div', { class: 'chart' });
  const untrackedPrincipal = hasMidasTotal
    ? Math.max(0, midasPortfolioTotal - (series.value.at(-1) || 0)) : 0;
  // Son işlem-günü değerini tarih sırasıyla bul (hafta sonu da önceki günü alır).
  const seriesAt = (values, date) => {
    let low = 0, high = series.dates.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (series.dates[mid] <= date) low = mid + 1; else high = mid;
    }
    return low > 0 ? values[low - 1] : null;
  };

  // Midas hesabında grafik yalnızca hesaba kaydedilen günlük toplamlardan
  // çizilir: kayıt ilk Midas toplamının alındığı günden başlar ve her gün eklenir.
  // Midas yoksa işlem kayıtlarından modellenen geçmiş kullanılır.
  if (hasMidasTotal && midasSnapshotComplete) recordPortfolioValue(todayInIstanbul(), calcTotal, valueBasis);
  const storedValues = portfolioHistory();
  const chartDates = hasMidasTotal
    ? Object.keys(storedValues).filter((date) => isNum(storedValues[date])).sort()
    : [...series.dates];
  const chartValues = hasMidasTotal
    ? chartDates.map((date) => storedValues[date])
    : [...series.value];
  // Midas hesabında yatırılan para = kayıt başlangıcındaki değer + onaylanan
  // para giriş/çıkışları. Midas yoksa işlem kayıtlarından modellenir.
  const realInvested = real ? new Map(real.dates.map((date, index) => [date, real.invested[index]])) : null;
  const investedValues = chartDates.map((date) => {
    if (realInvested) return realInvested.get(date) ?? null;
    const invested = seriesAt(series.invested, date);
    return isNum(invested) ? invested + untrackedPrincipal
      : hasMidasTotal ? untrackedPrincipal || null : null;
  });
  const chartStartDate = chartDates[0];
  const chartEndDate = chartDates.at(-1);
  // Gerçek getiri (para girişlerinden arındırılmış, birikmiş %). Midas kaydı yoksa
  // değer / yatırılan para oranından hesaplanır.
  const realGrowth = real ? new Map(real.dates.map((date, index) => [date, real.growthPct[index]])) : null;
  const growthValues = chartDates.map((date, index) => {
    if (realGrowth) return realGrowth.get(date) ?? null;
    const value = chartValues[index];
    const invested = investedValues[index];
    return isNum(value) && isNum(invested) && invested > 0 ? (value / invested - 1) * 100 : null;
  });
  const subTexts = {
    deger: hasMidasTotal
      ? `Toplam değer ${chartStartDate ? fmtDate(chartStartDate) : 'bugün'} tarihinden itibaren her gün kaydedilir · yatırılan para = başlangıç değeri + onayladığın para giriş/çıkışları${missingCryptoSnapshot ? ' · kripto hariç' : ''}`
      : 'Geçmiş alım/satım kayıtlarına göre modellenir.',
    kazanc: 'Kazanç = portföy değeri − yatırılan para · seçilen dönemin başından itibaren (para girişi kazanç sayılmaz)',
    getiri: 'Gerçek getiri (%) · seçilen dönemin başından itibaren, para giriş/çıkışlarından arındırılmış',
  };

  const drawChart = () => {
    const range = { '1h': 7, '1a': 30, '3a': 90, '6a': 180, '1y': 365, '3y': 1095, all: 0 }[rangeKey];
    const sinceStart = Math.max(1, Math.ceil((Date.parse(`${chartEndDate}T00:00:00Z`)
      - Date.parse(`${chartStartDate}T00:00:00Z`)) / 86400000));
    const selectedDays = range || sinceStart;
    const v = sliceLastDays(chartDates, chartValues, selectedDays);
    const inv = sliceLastDays(chartDates, investedValues, selectedDays);
    const visibleDays = v.dates.length > 1
      ? (Date.parse(`${v.dates.at(-1)}T00:00:00Z`) - Date.parse(`${v.dates[0]}T00:00:00Z`)) / 86400000 : 0;
    const xFormat = (date) => visibleDays <= 180 ? `${date.slice(8, 10)}/${date.slice(5, 7)}`
      : `${date.slice(5, 7)}/${date.slice(0, 4)}`;
    const trendColor = (values) => ((values.filter(isNum).at(-1) ?? 0) >= 0 ? 'var(--up)' : 'var(--down)');
    if (chartMode === 'kazanc') {
      // Dönemin ilk günü 0 kabul edilir: "bu dönemde ne kadar kazandım".
      const gains = v.values.map((value, index) => (isNum(value) && isNum(inv.values[index]) ? value - inv.values[index] : null));
      const first = gains.find(isNum) ?? 0;
      const values = gains.map((gain) => (isNum(gain) ? gain - first : null));
      lineChart(chartBox, {
        dates: v.dates, height: 280, xFormat, baseline: 0,
        yFormat: (x) => tl(x, { compact: true }),
        valueFormat: (x) => tlSigned(x),
        series: [{ name: 'Kazanç (₺)', values, color: trendColor(values), fill: true }],
      });
      return;
    }
    if (chartMode === 'getiri') {
      const g = sliceLastDays(chartDates, growthValues, selectedDays);
      const first = g.values.find(isNum) ?? 0;
      const values = g.values.map((x) => (isNum(x) ? ((1 + x / 100) / (1 + first / 100) - 1) * 100 : null));
      lineChart(chartBox, {
        dates: g.dates, height: 280, xFormat, baseline: 0,
        yFormat: (x) => pctSigned(x, 2),
        valueFormat: (x) => pctSigned(x, 2),
        series: [{ name: 'Gerçek getiri (%)', values, color: trendColor(values), fill: true }],
      });
      return;
    }
    lineChart(chartBox, {
      dates: v.dates,
      height: 280,
      xFormat,
      yFormat: (x) => tl(x, { compact: true }),
      valueFormat: (x) => tl(x),
      series: [
        { name: 'Portföy değeri', values: v.values, color: 'var(--accent)', fill: true },
        { name: 'Yatırılan anapara', values: inv.values, color: 'var(--teal)', dashed: true, width: 1.8 },
      ],
    });
  };

  const chartSub = h('span', { class: 'sub' }, subTexts[chartMode] || subTexts.deger);
  const modeSelector = rangeSelector(chartMode, (mode) => {
    chartMode = mode.key;
    savedChartMode = chartMode;
    chartSub.textContent = subTexts[chartMode];
    drawChart();
  }, [
    { key: 'deger', label: 'Değer', title: 'Portföy değeri ve yatırılan para' },
    { key: 'kazanc', label: 'Kazanç ₺', title: 'Para girişleri hariç kazanç (TL)' },
    { key: 'getiri', label: 'Getiri %', title: 'Para girişlerinden arındırılmış gerçek getiri (%)' },
  ]);
  const head = h('div', { class: 'card-head' },
    h('div', {},
      h('div', { class: 'chart-title-row' }, h('h2', {}, 'Portföy Değeri ve Yatırılan Para'), modeSelector),
      chartSub),
    rangeSelector(rangeKey, (r) => {
      rangeKey = r.key;
      savedChartRange = rangeKey;
      drawChart();
    }, [{ key: '1h', label: '1H', days: 7, title: 'Son 1 hafta' }, ...RANGES].map((range) => range.key === 'all'
      ? { ...range, label: 'Başlangıç', title: 'Yatırım başlangıcından itibaren' } : range)));

  // Kayıtlı günler: Midas'ta görülen geçmiş gün toplamları elle eklenip düzeltilebilir.
  const historyEditor = () => {
    const stored = valueHistory();
    const dateInput = h('input', {
      type: 'date', max: todayInIstanbul(), value: historyDraft.date || null,
      oninput: () => { historyDraft.date = dateInput.value; },
    });
    const valueInput = h('input', {
      type: 'number', step: 'any', min: '0', placeholder: 'Hesaplanan toplam ₺', value: historyDraft.value || null,
      oninput: () => { historyDraft.value = valueInput.value; },
    });
    // Hepsi saklanır; liste uzamasın diye yalnızca son 14 günün kaydı gösterilir (eski gün yine tarihle düzeltilebilir).
    const allDates = Object.keys(stored).sort().reverse();
    const cutoff = new Date(`${todayInIstanbul()}T12:00:00Z`);
    cutoff.setUTCDate(cutoff.getUTCDate() - 13);
    const since = cutoff.toISOString().slice(0, 10);
    const rows = allDates.filter((date) => date >= since).map((date) => h('tr', {},
      h('td', { style: 'text-align:left' }, fmtDate(date)),
      h('td', {}, tl(stored[date])),
      h('td', {}, h('button', {
        class: 'btn btn-sm', type: 'button',
        onclick: () => { removePortfolioValue(date); ctx.refresh(); },
      }, 'Sil'))));
    const box = h('details', {
      style: 'margin-top:10px', open: historyDraft.open,
      ontoggle: () => { historyDraft.open = box.open; },
    },
      h('summary', { style: 'cursor:pointer;font-size:.8125rem' }, `Kayıtlı günler (son 14 gün · toplam ${allDates.length}) · geçmiş gün ekle / düzelt`),
      h('p', { class: 'dim', style: 'margin:8px 0;font-size:.8125rem' },
        frozenValue > 0.5
          ? `O günün hesaplanan toplamını gir: Midas toplamından tasfiyedeki fonları (${frozenRows.map((row) => row.code).join(', ')}) çıkar, kripto dahil. Aynı gün varsa üzerine yazılır; hafta sonu tarihi Cuma’ya kaydedilir.`
          : 'Midas’ta gördüğün bir günün toplam değerini (yatırım + kripto) gir. Aynı gün varsa üzerine yazılır; hafta sonu tarihi Cuma’ya kaydedilir.'),
      h('div', { class: 'btn-row', style: 'align-items:center' }, dateInput, valueInput,
        h('button', {
          class: 'btn btn-primary btn-sm', type: 'button',
          onclick: () => {
            const saved = setPortfolioValue(dateInput.value, valueInput.value);
            if (!saved) { toast('Tarih ve 0’dan büyük bir tutar gir'); return; }
            toast(`${fmtDate(saved)} değeri kaydedildi`);
            historyDraft.date = '';
            historyDraft.value = '';
            ctx.refresh();
          },
        }, 'Kaydet')),
      rows.length ? h('div', { class: 'table-wrap', style: 'max-width:420px;margin-top:8px' }, h('table', {},
        h('tbody', {}, rows))) : null);
    return box;
  };

  if (chartDates.length || hasMidasTotal) {
    root.append(h('section', { class: 'card sec-lite sec-blue' }, head, chartBox, hasMidasTotal ? historyEditor() : null));
    drawChart();
  }

  /* ---------------------------------------------------------------- pozisyonlar */

  if (displayPositions.length) {
    const groupTitles = { ETF: 'ETF’ler', Fon: 'Fonlar', Hisse: 'Hisseler', Kripto: 'Kripto', Diğer: 'Diğer Varlıklar' };
    const positionGroups = groupAssetRows(displayPositions).map((group) => ({
      ...group,
      rows: [...group.rows].sort((a, b) => (b.allocationPct ?? -1) - (a.allocationPct ?? -1)),
      // Grup değeri ve payı tasfiyedekiler hariç (kutucukları yine listelenir).
      groupValue: group.rows.reduce((sum, row) => sum + (row.frozen ? 0 : row.marketValueTRY || 0), 0),
    })).sort((a, b) => b.groupValue - a.groupValue);
    const share = (value) => (portfolioTotal > 0 ? value / portfolioTotal * 100 : null);
    const groupCard = (group, sub, ...children) => toneCard({
      ...(SECTION_TONES[group.label] || SECTION_TONES.Diğer),
      title: groupTitles[group.label] || group.label, sub,
      badge: positionSnapshotConsistent ? plBadge(group.rows) : null,
      figure: tl(group.groupValue),
      figureSub: isNum(share(group.groupValue)) ? `portföyün ${pct(share(group.groupValue), 1)}` : `${group.rows.length} varlık`,
      // Kapalı başlar: başlığa basınca türler ve kutucuklar açılır.
      collapsible: `panel-${group.label}`,
    }, ...children);
    // Quant "kategori liderleri" düzeni: her varlık bir kutucuk; fonlar türe göre (PPF'ler yan yana).
    for (const group of positionGroups) {
      root.append(groupCard(group, null,
        ...groupTiles(group, { share, valuesOk: positionSnapshotConsistent })));
    }
  } else if (!hasMidasTotal && open.length) {
    const table = sortableTable({
      initialSort: { key: 'value', dir: 'desc' },
      onRowClick: (row) => ctx.showFund(row.code),
      columns: [
        {
          key: 'code', label: 'Fon', defaultDir: 'asc',
          render: (r) => h('div', { style: 'display:flex;flex-direction:column;gap:2px' },
            h('span', {}, h('span', { class: 'code-chip' }, r.code),
              r.missingPrice ? h('span', { class: 'pill', style: 'margin-left:6px' }, 'fiyat yok') : null,
              fiyatiDurmus(r) ? h('span', { class: 'pill down', style: 'margin-left:6px' }, 'fiyat durmuş') : null),
            h('span', { class: 'dim', style: 'font-size:.75rem;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, r.name)),
        },
        { key: 'units', label: 'Adet', render: (r) => fmtUnits(r.units) },
        { key: 'avgCost', label: 'Ort. Maliyet', render: (r) => `${money(r.avgCost)} ${r.currencySymbol}` },
        { key: 'price', label: 'Güncel Fiyat', render: (r) => `${money(r.price)} ${r.currencySymbol}` },
        {
          key: 'dayPct', label: 'Günlük',
          render: (r) => h('span', { class: cls(r.dayPct) },
            `${pctSigned(r.dayPct)}${isNum(r.dayPL) && r.dayPL !== 0 ? ` · ${tlSigned(r.dayPL)}` : ''}`),
        },
        { key: 'value', label: 'Değer', render: (r) => tl(r.value) },
        {
          key: 'unrealized', label: 'Kâr / Zarar',
          render: (r) => h('span', { class: cls(r.unrealized) },
            `${tlSigned(r.unrealized)} (${pctSigned(r.unrealizedPct)})`),
        },
        { key: 'weight', label: 'Ağırlık', render: (r) => pct(r.weight, 1) },
      ],
      rows: open,
    });

    root.append(sectionCard('Pozisyonlar', `${open.length} açık fon · satır tıklanabilir`,
      table.element));
  }

  // Bankadan alınan tahvil/eurobond: değeri dekonttaki faiz ve kupondan her gün hesaplanır.
  {
    const today = todayInIstanbul();
    const held = bonds().filter((bond) => isNum(bondValueTRY(bond, today)) && bondValueTRY(bond, today) > 0);
    if (held.length) {
      const rows = held.map((bond) => {
        const value = bondValueTRY(bond, today);
        const next = bondCashflows(bond).find((flow) => flow.date > today);
        const rate = bondYield(bond);
        return h('tr', {},
          h('td', { style: 'text-align:left' }, h('span', { class: 'code-chip' }, bond.isin),
            h('div', { class: 'dim', style: 'font-size:.75rem' }, `${bond.kind === 'eurobond' ? 'Eurobond' : 'Tahvil'} · vade ${fmtDate(bond.maturity)}`)),
          h('td', {}, tl(value)),
          h('td', {}, isNum(rate) ? pct(rate * 100, 1) : '—'),
          h('td', {}, next ? fmtDate(next.date) : '—'));
      });
      root.append(toneCard({
        tone: 'teal', icon: '%', title: 'Tahvil / Eurobond',
        sub: 'bankadan · değer dekonttaki faiz ve kupondan',
        figure: tl(bondsNow),
        figureSub: portfolioTotal > 0 ? `portföyün ${pct(bondsNow / portfolioTotal * 100, 1)}` : `${held.length} tahvil`,
        collapsible: 'panel-tahvil',
      }, h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { style: 'text-align:left' }, 'Tahvil'), h('th', {}, 'Değer'),
          h('th', {}, 'Yıllık getiri'), h('th', {}, 'Sonraki ödeme'))),
        h('tbody', {}, rows)))));
    }
  }

  /* --------------------------------------------------------------- nakit akışı */

  const nakit = cashflowCalendar(txs, trackingStart(), startRows);
  const yearlyRealizedTotal = nakit.realizedByYear.reduce((sum, year) => sum + year.amount, 0);
  const realizedDifference = Math.round((totals.realized - yearlyRealizedTotal) * 100) / 100;
  if (!trackingStart() && nakit.realizedByYear.length && Math.abs(realizedDifference) > 0.01) {
    root.append(h('div', { class: 'notice warn' },
      `Gerçekleşen K/Z kartı ile yıllık tablonun toplamı ${tlSigned(realizedDifference)} farklı. `
      + 'İşlem tarihi, adet ve fiyat kayıtlarını kontrol et.'));
  }
  // Para giriş − çıkış: yalnızca hesaba yatırılan (+) ve çekilen (−) para; fon/ETF alım-satımı
  // ve kripto aktarımı (yeni para değil) girmez. Kaynak: onaylanan ve elle girilen nakit kayıtları.
  let nakitSection = null;
  {
    const start = trackingStart();
    const byMonth = new Map();
    for (const flow of portfolioFlows()) {
      if (flow.kind === 'kripto' || (start && flow.date < start) || !Number(flow.amount)) continue;
      const month = String(flow.date).slice(0, 7);
      byMonth.set(month, (byMonth.get(month) || 0) + Number(flow.amount));
    }
    const sonAylar = [...byMonth.entries()].sort().slice(-18).map(([month, amount]) => ({ month, amount }));
    const kutu = h('div');
    nakitSection = toneCard({
      tone: 'indigo', icon: '⇅', title: 'Para Giriş − Çıkış',
      sub: sonAylar.length
        ? `Son ${sonAylar.length} ay · hesaba yatırılan ve çekilen para`
        : `${start ? `${fmtDate(start)}’den beri ` : ''}para girişi ya da çıkışı yok`,
      figure: tlSigned(sonAylar.reduce((sum, m) => sum + m.amount, 0)), figureSub: 'dönem toplamı',
    }, kutu);
    if (!sonAylar.length) kutu.append(h('p', { class: 'dim', style: 'margin:0' }, 'Hesaba para yatırdığında ya da çektiğinde aylar burada görünecek. Fon alım-satımı buraya girmez.'));
    else barChart(kutu, {
      items: sonAylar.map((m) => ({
        label: new Intl.DateTimeFormat('tr-TR', { month: 'short', year: 'numeric', timeZone: 'UTC' })
          .format(new Date(`${m.month}-15T12:00:00Z`)),
        value: m.amount,
      })),
      format: (v) => tlSigned(v),
      labelWidth: 70,
    });
  }
  if (nakitSection) root.append(h('div', { class: 'grid grid-2' }, stopajSection, nakitSection));
  else root.append(stopajSection);

  if (nakit.realizedByYear.length || trackingStart()) {
    // Portföy kaydı 16.10.2026'da başladı: başlıktaki rakam o günden beri gerçekleşen kâr/zarar.
    // Yıl kutucukları o yılın tamamıdır (kayıt öncesi satışlar da dahil).
    const startDate = trackingStart() || Object.keys(valueHistory()).sort()[0] || null;
    const sinceSales = !startDate ? []
      : trackingStart() && ledgerRealized ? ledgerRealized
        : nakit.realizedSales.filter((sale) => sale.date >= startDate);
    const sinceTotal = sinceSales.reduce((sum, sale) => sum + sale.amount, 0);
    const byCode = new Map();
    for (const sale of sinceSales) byCode.set(sale.code, (byCode.get(sale.code) || 0) + sale.amount);
    const codeRows = [...byCode.entries()].sort((x, y) => x[1] - y[1]);
    root.append(toneCard({
      tone: 'slate', icon: '∑', title: 'Gerçekleşen Kâr/Zarar',
      sub: startDate
        ? `Yalnızca satılan pozisyonlardan · ${fmtDate(startDate)}’den beri ve yıllara göre; açık pozisyonlar dahil değil`
        : 'Yalnızca satılan pozisyonlardan; açık pozisyonlar dahil değil',
      figure: tlSigned(startDate ? sinceTotal : yearlyRealizedTotal),
      figureSub: startDate ? `${fmtDate(startDate)}’den beri` : 'toplam',
    },
    h('div', { class: 'year-tiles' },
      startDate ? h('div', { class: `year-tile ${cls(sinceTotal)}` },
        h('span', {}, `${fmtDate(startDate)}’DEN BERİ`),
        h('strong', { class: cls(sinceTotal) }, tlSigned(sinceTotal))) : null,
      nakit.realizedByYear.map((y) => h('div', { class: `year-tile ${cls(y.amount)}` },
        h('span', {}, trackingStart() ? `${y.year}` : `${y.year} (TÜM YIL)`),
        h('strong', { class: cls(y.amount) }, tlSigned(y.amount))))),
    !codeRows.length ? h('p', { class: 'dim', style: 'margin:0' },
      `${fmtDate(startDate)}’den beri satış yok; satış yaptıkça kâr/zararı burada görünecek.`) : null,
    codeRows.length ? h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, `${fmtDate(startDate)}’den beri satılan`), h('th', {}, 'Gerçekleşen K/Z'))),
      h('tbody', {}, codeRows.map(([code, amount]) => h('tr', {},
        h('td', {}, h('span', { class: 'code-chip' }, code)),
        h('td', { class: cls(amount) }, tlSigned(amount))))))) : null,
    sinceSales.some((sale) => sale.unmatched)
      ? h('p', { class: 'dim', style: 'margin:0;font-size:.8125rem' },
        'Bazı satışların alış kaydı eksik (yukarıdaki uyarı); onların eşleşmeyen kısmı hesaba katılmadı.') : null));
  }



  if (analysis.preRange && !trackingStart()) {
    root.append(h('div', { class: 'notice' },
      `Bazı işlemlerin ${fmtDate(series.dates[0])} tarihinden eski. TEFAS'tan `
      + 'yalnızca son 3 yılın fiyatları alındığı için grafikler bu tarihten '
      + 'itibaren çiziliyor; maliyet ve toplam kazanç hesapların gerçek alım '
      + 'fiyatlarınla yapılıyor, etkilenmiyor.'));
  }

  const durmus = hasMidasTotal ? [] : open.filter(fiyatiDurmus);
  const fiyatYok = hasMidasTotal ? [] : open.filter((holding) => holding.missingPrice || holding.missingFx);
  if (fiyatYok.length) {
    root.append(h('div', { class: 'notice warn' },
      `${fiyatYok.map((holding) => holding.code).join(', ')} için fiyat geçmişi bulunamadı. `
      + 'Bu pozisyonların maliyeti ve adetleri işlem kaydında korunur; güncel değer/kâr-zarar toplamına katılmaz. '
      + `Eksik fiyatlı pozisyon maliyeti: ${tl(analysis.totals.unpricedCost)}. `
      + 'Toplam getiri yüzdesi ve XIRR fiyat verisi gelene kadar gösterilmez.'));
  }

  if (durmus.length) {
    root.append(h('div', { class: 'notice warn' },
      `${durmus.map((x) => `${x.code} (son fiyat ${fmtDate(x.lastPriceDate)})`).join(', ')} `
      + 'için TEFAS bir süredir yeni fiyat yayımlamıyor - fon kapanmış olabilir. '
      + 'Bu pozisyonların değeri son bilinen fiyattan hesaplanıyor, yani güncel değil.'));
  }

  // Takip başlangıcından önceki satışlar hiçbir hesapta sayılmadığı için uyarı da verilmez.
  const oversoldHoldings = analysis.holdings.filter((x) => x.oversold
    && (!trackingStart() || String(x.oversoldDate || '') >= trackingStart()));
  const oversold = oversoldHoldings;
  if (oversold.length) {
    // Her sorunlu varlığın işlemleri tarih sırasıyla, elde kalan adetle birlikte: eldekinden
    // fazla satılan satır işaretlenir ve hatalı kayıt buradan silinebilir.
    const allTx = ctx.analysisTransactions || transactions();
    const tradeTable = (code) => {
      let balance = 0;
      const list = allTx.filter((tx) => tx.code === code && tx.units > 0)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.type === 'AL' ? -1 : 1));
      return h('div', { class: 'table-wrap', style: 'margin-top:8px' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Tarih'), h('th', {}, 'İşlem'), h('th', {}, 'Adet'),
          h('th', {}, 'Fiyat'), h('th', {}, 'Elde kalan'), h('th', {}, ''))),
        h('tbody', {}, list.map((tx) => {
          const before = balance;
          balance = tx.type === 'SAT' ? Math.max(0, balance - tx.units) : balance + tx.units;
          const excess = tx.type === 'SAT' && tx.units > before + 1e-9;
          return h('tr', { style: excess ? 'background:var(--down-soft)' : null },
            h('td', {}, fmtDate(tx.date)),
            h('td', { class: tx.type === 'SAT' ? 'down' : 'up' }, tx.type === 'SAT' ? 'Satış' : 'Alış'),
            h('td', {}, fmtUnits(tx.units)),
            h('td', {}, money(tx.price)),
            h('td', {}, excess ? h('span', { class: 'down' }, `eldeki ${fmtUnits(before)} · fazla ${fmtUnits(tx.units - before)}`) : fmtUnits(balance)),
            h('td', {}, h('button', {
              class: 'btn btn-sm btn-danger', type: 'button',
              onclick: async () => {
                const ok = await confirmDialog('İşlemi sil',
                  `${fmtDate(tx.date)} tarihli ${code} ${tx.type === 'SAT' ? 'satış' : 'alış'} kaydı (${fmtUnits(tx.units)} adet) silinsin mi? Midas pozisyonların ve toplam değer etkilenmez.`,
                  { danger: true, okLabel: 'Sil' });
                if (ok) { removeTransaction(tx.id); toast(`${code} işlemi silindi`); ctx.refresh(); }
              },
            }, 'Sil')));
        }))));
    };
    root.append(h('div', { class: 'notice warn' },
      h('div', {}, `Dikkat: ${oversold.map((x) => x.code).join(', ')} satış adetleri kayıtlı alışları aşıyor. `
        + 'Eşleşmeyen fazla adetlerin kâr/zararı hesaplanmadı. Hatalı satışı ya da eksik alışı aşağıdan kontrol et; '
        + 'yanlış kaydı Sil ile kaldırabilirsin. Midas pozisyonların ve toplam değer bu kayıtlardan etkilenmez.'),
      ...oversold.map((holding) => h('details', { style: 'margin-top:8px' },
        h('summary', { style: 'cursor:pointer;font-weight:600' }, `${holding.code} işlemleri`),
        tradeTable(holding.code)))));
  }

  /* ------------------------------------------------------------ finansal hedef */

  // Sayfanın en altı. Tasfiyedeki fonlar diğer hesaplarda olduğu gibi burada da sayılmaz.
  root.append(goalSection({
    value: hasMidasTotal ? portfolioTotal : hasMidasImportState ? null : totals.value,
    today: todayInIstanbul(),
    start: trackingStart(),
    notes: [
      frozenValue > 0.5 ? `${tl(frozenValue)} tasfiyede, hariç` : '',
      midasTotalPartial ? 'kısmi toplam' : '',
    ],
    tax: { pct: goalTaxPct, now: stopajEstimate },
  }));

  return root;
}
