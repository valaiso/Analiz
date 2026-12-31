/* Panel: portföyün özeti - toplam değer, günlük ve toplam kazanç, pozisyonlar. */

import { h, tl, tlSigned, pct, pctSigned, units as fmtUnits, money, cls, isNum, fmtDate, priceStopped } from '../util.js';
import { DB, cachedHistory, exactPriceAtIndex, tradePriceFits } from '../data.js';
import { cashflowCalendar, realReturn } from '../insights.js';
import { runDataChecks } from '../verify.js';
import { previousTradingDay } from '../holidays.js';
import {
  transactions, daysSinceBackup, getMidasAccountSnapshot, valueHistory,
  recordPortfolioValue, settleRecordedValues, recordMonthlySnapshot, setPushTotals, cashflows,
  midasBaselineState, pendingCashflow, trackingStart, trackingBaseline, alignTrackingStartValue, setTrackingBaselineCash,
  recordDayPositions, dayOpeningRows, excludeFrozenFromRecords, sinceStartLedger, syncSinceStartLedger,
  dividends, bonds, settings, setSetting, tradeRecords, accountTrades,
} from '../store.js';
import { rebuildScanGaps } from '../scan-rebuild.js';
import {
  currentMidasPositions, currentMidasCryptoPositions, addSiteMarketMetrics, applyDailyMarketTransactions,
  groupAssetRows, assetType, midasStockAccountValue, assetLabel, FROZEN_FUND_CODES,
} from '../asset-groups.js';
import { summarizeClasses } from '../account-summary.js';
import { readFromOrders } from '../midas-merge.js';
import { groupTiles, plBadge } from './tiles.js';
import { sectionCard, toneCard, SECTION_TONES, emptyState, sortableTable } from './common.js';
import { remember } from '../screen-memory.js';
import { goalSection } from './goal.js';
import {
  valueChartSection, cashflowMonthsCard, realizedCard, oversoldNotice, bondHoldingsCard, todayInIstanbul,
} from './panel-sections.js';
import { heroSection } from './panel-hero.js';
import { checkScanCashflow, pendingCashflowNotice, usdRateOn } from './panel-cashflow.js';
import { estimateStopaj, stopajCard, goalTaxRate } from './panel-stopaj.js';
import { portfolioHistory, portfolioFlows, bondsValueToday, bondPositionRows, bondSnapshotRow, bondBookSchedule, bondTaxReminderDue, BOND_TAX_DECISION_UNTIL } from '../bonds.js';

const fiyatiDurmus = (holding) => priceStopped(holding.lastPriceDate, DB.meta.lastDataDate);

function signedCurrency(value, currency = 'TRY') {
  if (!isNum(value)) return '—';
  const rendered = new Intl.NumberFormat('tr-TR', {
    style: 'currency', currency: currency === 'USD' ? 'USD' : 'TRY', maximumFractionDigits: 2,
  }).format(Math.abs(value));
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${rendered}`;
}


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
          costNative: Math.round(entry.costNative * 1e4) / 1e4,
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
  // Önceki sürümün kaydettiği hatalı okuma: varlık listesi emir geçmişinden. Yenisi okunana kadar bu rakamlar kaydedilmez.
  const wrongPositionList = stockPositionsCaptured && readFromOrders(midasSnapshot.positions);
  const midasSnapshotComplete = !missingStockSnapshot && !missingCryptoSnapshot && !wrongPositionList;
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
  const lastTradingDay = previousTradingDay(todayInIstanbul());
  const openingRows = stockPositionsCaptured ? dayOpeningRows(todayInIstanbul(), lastTradingDay) : null;
  if (stockPositionsCaptured && !wrongPositionList) {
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
  const trades = accountTrades();
  const recentMidasTransactions = trades.filter((tx) => (lastTradingDay ? String(tx.date || '').slice(0, 10) > lastTradingDay
    : String(tx.date || '').slice(0, 10) === todayInIstanbul())
    && String(tx.date || '').slice(0, 10) <= todayInIstanbul());
  const dailyMarket = applyDailyMarketTransactions(snapshotPositions, recentMidasTransactions,
    todayInIstanbul(), { positionsComplete: dailyPositionCoverageComplete, openingRows, windowStart: lastTradingDay,
      // Gün başı listesi önceki işlem gününün okumasındandır: o gün okumadan sonra satılan da kayıtlı sayılır.
      soldCodes: lastTradingDay && !wrongPositionList ? new Set(trades.filter((tx) => tx.type === 'SAT'
        && String(tx.date || '').slice(0, 10) >= lastTradingDay).map((tx) => String(tx.code || '').toUpperCase())) : null });
  const dailyNote = dailyMarket.unrecordedSales.length
    ? `${dailyMarket.unrecordedSales.join(', ')} satışı henüz aktarılmadı; bugünkü kazancı bu rakama dahil değil` : '';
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
  // Pozisyonlara ek olarak dolar nakdin kur farkı (TL nakit değişmez). Tahvil günlük kazanca girmez:
  // değeri piyasa fiyatı değil dekonttan hesaplanır, işleyen faizi kazanç ve getiriye zamanla girer.
  const usdCashDaily = stockPositionsCaptured ? stockAccount.usdDailyFx || 0 : 0;
  const usdCashDailyBase = stockPositionsCaptured ? stockAccount.usdPrevTRY || 0 : 0;
  const dailyExtra = usdCashDaily;
  const siteDailyChange = isNum(dailyMarket.total) ? dailyMarket.total + dailyExtra : dailyMarket.total;
  const siteDailyBase = dailyMarket.base - dailyPositions.filter((row) => row.frozen)
    .reduce((sum, row) => sum + (isNum(row.marketValuePrevTRY) ? row.marketValuePrevTRY : 0), 0)
    + usdCashDailyBase;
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
  if (wrongPositionList) {
    root.append(h('div', { class: 'notice warn' },
      h('strong', {}, 'Son Midas okuması hatalı: varlık listesi yerine emir geçmişi okunmuş. '),
      'Aşağıdaki toplam, kazanç ve dağılım doğru değil; yeniden okuyana kadar kaydedilmez. Midas’ta Pozisyonlar tablosu ekranda görünürken yeniden oku. ',
      h('button', {
        class: 'btn btn-sm', type: 'button', style: 'margin-left:6px', onclick: () => navigate('islemler'),
      }, 'Midas’tan yeniden oku')));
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
    // Günlük bildirim paneldeki toplamı gösterebilsin: nakit (TL + dolar adedi) ve tahvil değer planı.
    setPushTotals({
      ...(stockPositionsCaptured && stockAccount.scanKey ? {
        scanKey: stockAccount.scanKey,
        cashTRY: Math.round(stockAccount.cashTRY * 100) / 100,
        cashUSD: Math.round((stockAccount.cashUSD || 0) * 100) / 100,
      } : {}),
      bonds: bondBookSchedule(),
    });
    const settled = settleRecordedValues(todayInIstanbul(), (code, date) => {
      const index = DB.indexOf.get(date);
      return index === undefined ? null : exactPriceAtIndex(cachedHistory(code), index);
    });
    if (settled.length) console.info('Geçmiş gün kayıtları kesin fiyatla düzeltildi', settled);
    // Aylık rapor için ayın son pozisyon fotoğrafı (ay boyunca güncellenir); tasfiyedekiler hariç.
    // Bankadaki tahviller de pozisyon olarak girer: toplam paneldeki portföy toplamıyla aynı olur.
    const bondRowsToday = bondPositionRows(todayInIstanbul());
    const snapshotCash = stockPositionsCaptured ? stockAccount.cash : 0;
    recordMonthlySnapshot(todayInIstanbul(), {
      total: Math.round((calcTotal + bondRowsToday.reduce((sum, row) => sum + row.marketValueTRY, 0)) * 100) / 100,
      frozenValue: Math.round(frozenValue * 100) / 100,
      frozenCodes: frozenRows.map((row) => row.code),
      cash: snapshotCash,
      // Nakdin dolar kısmı (o günün kuruyla TL); Ay Ay Dağılım'da TL / dolar diye ayrılır.
      cashUSD: snapshotCash > 0 && stockAccount.cashUSDTRY > 0 ? Math.round(Math.min(stockAccount.cashUSDTRY, snapshotCash) * 100) / 100 : 0,
      rows: [...snapshotPositions.filter((row) => !row.frozen && isNum(row.marketValueTRY) && row.marketValueTRY > 0).map((row) => ({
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
      })), ...bondRowsToday.map(bondSnapshotRow)],
    }, [midasSnapshot?.stockCapturedAt, midasSnapshot?.cryptoCapturedAt].filter(Boolean).sort().at(-1) || null);
  }

  /* ------------------------------------------------- para giriş/çıkış tespiti */

  // Yeni taramada fiyatla açıklanamayan fark para giriş/çıkışı olarak sorulur (panel-cashflow.js).
  if (!wrongPositionList) checkScanCashflow({ snapshotPositions, stockAccount, cryptoHasHoldings });
  const cashflowNotice = pendingCashflowNotice(ctx);
  if (cashflowNotice) root.append(cashflowNotice);
  // Geç okutulan taramada aradaki günler düzeltilir; değer değiştiyse panel yeniden çizilir.
  rebuildScanGaps().then((changed) => { if (changed) ctx.refresh(); })
    .catch((error) => console.warn('Aradaki günler düzeltilemedi', error));
  const real = hasMidasTotal ? realReturn(portfolioHistory(), portfolioFlows()) : null;

  const txs = ctx.analysisTransactions || transactions();
  // Tahmini stopaj (bugün satılsa) ve finansal hedefin vergi oranı: panel-stopaj.js.
  const { rows: stopajRows, total: stopajEstimate } = estimateStopaj(snapshotPositions, txs);
  const goalTaxPct = goalTaxRate(snapshotPositions, bondsNow);

  /* ------------------------------------------------------------------ KPI'lar */

  // Kurumsal özet bandı (panel-hero.js).
  const { node: heroNode, dailyAmount, totalGain } = heroSection({
    totals, real, hasMidasTotal, hasMidasImportState, midasTotalPartial, midasSnapshotComplete,
    midasPortfolioTotal, stockMidasTotal, stockAccount, stockPositionsCaptured, cryptoTotal,
    frozenValue, frozenRows, bondsNow, portfolioTotal, snapshotTime, stopajEstimate, siteDailyChange,
    siteDailyPct, dailyRows, dailyLastSessionNote, dailyCryptoScope, usdCashDaily, dailyIncompleteHint, dailyNote,
  });
  root.append(heroNode);
  // Atlas düzeninin bandı ve dağılım listesi aynı rakamlardan kurulur (views/atlas.js).
  if (hasMidasTotal && positionsVerified && positionSnapshotConsistent) {
    ctx.summary = {
      ...summarizeClasses({
        rows: displayPositions, bondRows: bondPositionRows(todayInIstanbul()), cash: stockPositionsCaptured ? stockAccount.cash : 0,
      }),
      shownTotal: portfolioTotal, day: dailyAmount, dayPct: siteDailyPct, dayNote: dailyNote, gain: totalGain.total, gainPct: totalGain.totalPct,
    };
  }

  // Veri kontrolü: rakamlar kendi içinde ve kaynaklarla tutarlı mı? Sonuç Ayarlar'da gösterilir
  // (↻ Yenile ile tekrar çalışır).
  if (hasMidasTotal) {
    runDataChecks({
      snapshot: midasSnapshot, rows: displayPositions, stockAccount, cryptoTotal, total: midasPortfolioTotal, recordTotal: calcTotal,
      dailyAmount, dailyExtra, history: valueHistory(), flows: cashflows(), start: trackingStart(), baseline: trackingBaseline(),
      // Tahvilin kazancı kartlarda yok; karşılaştırmadan önce çıkarılır.
      totalGain: isNum(totalGain.total) ? totalGain.total - bondsProfit : null, openingRows,
      usdFxGain: (midasBaselineState()?.usdFxGainStart === trackingStart() ? Number(midasBaselineState()?.usdFxGain) || 0 : 0)
        + (stockPositionsCaptured ? stockAccount.usdFxGainSinceScan || 0 : 0),
      realizedSinceStart: !trackingStart() ? 0
        : (ledgerRealized || cashflowCalendar(txs, trackingStart(), startRows).realizedSales
          .filter((sale) => sale.date >= trackingStart())).reduce((sum, sale) => sum + sale.amount, 0),
      dividendsSinceStart: trackingStart() ? dividends().filter((item) => item.date >= trackingStart())
        .reduce((sum, item) => sum + item.amount, 0) : 0,
      pending: pendingCashflow(), oversold: analysis.holdings.filter((x) => x.oversold
        && (!trackingStart() || String(x.oversoldDate || '') >= trackingStart())).map((x) => x.code),
      tradeRecords: {
        ...tradeRecords(), scanAt: midasSnapshot?.stockCapturedAt || '',
        positions: stockPositionsCaptured ? midasSnapshot.positions : null,
        priceFits: tradePriceFits, rateOf: usdRateOn,
        // Tasfiyedeki fonlar hesaplara katılmaz; kripto ayrı hesaptadır.
        skip: (code) => FROZEN_FUND_CODES.has(code) || DB.byCode.get(code)?.kind === 'CRYPTO'
          || (midasSnapshot?.cryptoPositions || []).some((row) => row.code === code),
      },
    });
  }

  const stopajSection = stopajCard(stopajRows, stopajEstimate);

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

  // Midas hesabında grafik yalnızca hesaba kaydedilen günlük toplamlardan çizilir; bugünün toplamı önce kaydedilir.
  if (hasMidasTotal && midasSnapshotComplete) recordPortfolioValue(todayInIstanbul(), calcTotal, valueBasis);
  const valueChart = valueChartSection({ series, real, hasMidasTotal, midasPortfolioTotal, missingCryptoSnapshot, frozenValue, frozenRows, ctx });
  if (valueChart) { root.append(valueChart.node); valueChart.draw(); }

  /* ---------------------------------------------------------------- pozisyonlar */

  if (displayPositions.length) {
    const groupTitles = { ETF: 'ETF’ler', Fon: 'Fonlar', Hisse: 'Hisseler', Kripto: 'Kripto', Tahvil: 'Tahvil / Eurobond', Diğer: 'Diğer Varlıklar' };
    const positionGroups = groupAssetRows(displayPositions).map((group) => ({
      ...group,
      rows: [...group.rows].sort((a, b) => (b.frozen ? -1 : b.marketValueTRY ?? -1) - (a.frozen ? -1 : a.marketValueTRY ?? -1)),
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
    const saved = remember('panel-pozisyonlar', () => ({ sort: { key: 'value', dir: 'desc' } }));
    const table = sortableTable({
      initialSort: saved.sort,
      onSort: (sort) => { saved.sort = sort; },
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

  const bondCard = bondHoldingsCard({ bondsNow, portfolioTotal });
  if (bondCard) root.append(bondCard);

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
  const nakitSection = cashflowMonthsCard();
  if (nakitSection) root.append(h('div', { class: 'grid grid-2' }, stopajSection, nakitSection));
  else root.append(stopajSection);

  const realizedBox = realizedCard({ nakit, ledgerRealized, yearlyRealizedTotal });
  if (realizedBox) root.append(realizedBox);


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
  const oversoldBox = oversoldNotice({ analysis, ctx });
  if (oversoldBox) root.append(oversoldBox);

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
    onProgress: (value, target) => {
      ctx.goal = Object.assign(ctx.goal || {}, { value, target });
      ctx.goal.onChange?.();
    },
  }));

  return root;
}
