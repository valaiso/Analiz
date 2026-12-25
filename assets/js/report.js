/* Aylık portföy raporu: tüm rakamlar burada hesaplanır, görünüm views/rapor.js'te.

   Kaynaklar: hesaba kaydedilen günlük toplamlar (valueHistory), onaylanan para
   giriş/çıkışları, temettüler, ay sonu pozisyon fotoğrafları (monthlySnapshots)
   ve sitenin kıyaslama serileri (BIST100, altın, dolar, S&P 500, PPF, mevduat, TLREF, TÜFE). */

import { DB, indexForDate } from './data.js';
import { realReturn } from './insights.js';
import { fundStopajRate, FROZEN_FUND_CODES } from './asset-groups.js';
import { fifoStopaj, lotsMatchUnits } from './tax.js';
import { monthMovers, moverCodes } from './month-movers.js';

export const FIRST_REPORT_MONTH = '2026-11';

const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
export const monthLabel = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** Kıyaslama sırası ve adları; TÜFE reel getiri için ayrıca kullanılır. */
export const BENCHMARK_ORDER = [
  ['BIST100', 'BIST 100 (temettü dahil)'],
  ['SP500TL', 'S&P 500 (TL, temettü dahil)'],
  ['GRAMALTIN', 'Gram Altın'],
  ['USDTRY', 'Dolar/TL'],
  ['PARAPIYASASI', 'PPF Ortalaması'],
  ['MEVDUAT', 'Mevduat (stopaj sonrası)'],
  ['TLREF', 'TLREF'],
  ['TUFE', 'Enflasyon (TÜFE)'],
];

const previousMonth = (month) => {
  const date = new Date(`${month}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 7);
};

/** Raporu çizmeden önce fiyat geçmişi yüklenmesi gereken kodlar. */
export const reportPriceCodes = ({ month, snapshots = {}, transactions = [] }) => moverCodes({
  start: snapshots[previousMonth(month)], end: snapshots[month], trades: transactions,
});

/** Raporu hazırlanabilecek aylar: ilk rapor ayından itibaren kayıt olan aylar. */
export function reportMonths(history, snapshots) {
  const months = new Set([
    ...Object.keys(history || {}).map((date) => date.slice(0, 7)),
    ...Object.keys(snapshots || {}),
  ]);
  return [...months].filter((month) => month >= FIRST_REPORT_MONTH).sort().reverse();
}

/** İki tarih arasında kıyaslama serisinin getirisi (%); veri yoksa null. */
function benchmarkReturn(key, fromDate, toDate) {
  const values = DB.benchmarks?.[key]?.values || [];
  const at = (date) => {
    for (let i = indexForDate(date); i >= 0; i -= 1) if (values[i] > 0) return values[i];
    return null;
  };
  const start = at(fromDate);
  const end = at(toDate);
  return start > 0 && end > 0 ? (end / start - 1) * 100 : null;
}

/** Kıyaslama serisini başlangıç tarihinde 100 olacak şekilde günlere göre verir. */
function benchmarkIndex(key, dates) {
  const values = DB.benchmarks?.[key]?.values || [];
  const raw = dates.map((date) => {
    for (let i = indexForDate(date); i >= 0; i -= 1) if (values[i] > 0) return values[i];
    return null;
  });
  const base = raw.find((value) => value > 0);
  return raw.map((value) => (base && value > 0 ? value / base * 100 : null));
}

const realOf = (nominal, inflation) => (Number.isFinite(nominal) && Number.isFinite(inflation)
  ? ((1 + nominal / 100) / (1 + inflation / 100) - 1) * 100 : null);

/** Belirli bir dönem için portföyün zaman ağırlıklı getirisi ve değer köprüsü. */
function periodReturn(history, flows, dividends, fromDate, toDate) {
  const dates = Object.keys(history).filter((date) => date >= fromDate && date <= toDate).sort();
  if (dates.length < 2) return null;
  const subset = Object.fromEntries(dates.map((date) => [date, history[date]]));
  const real = realReturn(subset, flows);
  const startDate = dates[0];
  const endDate = dates.at(-1);
  const inPeriod = (item) => item.date > startDate && item.date <= endDate;
  const deposits = flows.filter((flow) => inPeriod(flow) && flow.amount > 0).reduce((sum, flow) => sum + flow.amount, 0);
  const withdrawals = flows.filter((flow) => inPeriod(flow) && flow.amount < 0).reduce((sum, flow) => sum - flow.amount, 0);
  const dividendTotal = dividends.filter(inPeriod).reduce((sum, item) => sum + item.amount, 0);
  const startValue = history[startDate];
  const endValue = history[endDate];
  return {
    startDate, endDate, startValue, endValue,
    twr: real?.twr ?? null,
    deposits, withdrawals, dividends: dividendTotal,
    market: endValue - startValue - deposits + withdrawals - dividendTotal,
    dates, real,
  };
}

/** Portföy bileşimi: Midas'taki yatırımlar, bankadaki TL tahvil ve eurobond, Türk lirası ve dolar nakit. */
function composition(snap) {
  if (!snap) return null;
  const sum = (rows) => rows.reduce((total, row) => total + (Number(row.value) || 0), 0);
  const rows = snap.rows || [];
  const invested = rows.filter((row) => row.group !== 'Tahvil');
  const bonds = rows.filter((row) => row.group === 'Tahvil');
  const isLira = (row) => (row.currency || 'TRY') === 'TRY';
  const cash = Math.max(0, Number(snap.cash) || 0);
  const cashUSD = Math.min(Math.max(0, Number(snap.cashUSD) || 0), cash);
  const parts = {
    invest: sum(invested), bondTL: sum(bonds.filter(isLira)), bondFx: sum(bonds.filter((row) => !isLira(row))),
    cashTL: cash - cashUSD, cashUSD,
  };
  return { ...parts, total: Object.values(parts).reduce((total, value) => total + value, 0), investCount: invested.length };
}

/** Kayıtlı günlerden para giriş/çıkışından arındırılmış endeks (başlangıç 100) ve en büyük düşüş. */
function portfolioIndex(history, flows, dates) {
  let level = 100;
  let peak = 100;
  let maxDrawdown = 0;
  const index = dates.map((date, i) => {
    if (i > 0) {
      const flow = flows.filter((item) => item.date > dates[i - 1] && item.date <= date)
        .reduce((sum, item) => sum + item.amount, 0);
      const previous = history[dates[i - 1]];
      if (previous > 0) level *= (history[date] - flow) / previous;
    }
    peak = Math.max(peak, level);
    maxDrawdown = Math.min(maxDrawdown, (level / peak - 1) * 100);
    return level;
  });
  return { index, maxDrawdown };
}

/**
 * Ayın raporunu hesaplar.
 * input: { month, history, flows, dividends, snapshots, transactions, fifoLots, priceAt }
 * priceAt(code, date): varlığın o günkü TL birim fiyatı; verilmezse yüklenmiş fiyat geçmişi kullanılır.
 */
export function buildMonthlyReport({ month, history = {}, flows = [], dividends = [], snapshots = {}, transactions = [], fifoLots = null, priceAt }) {
  const monthDates = Object.keys(history).filter((date) => date.startsWith(month)).sort();
  const priorDates = Object.keys(history).filter((date) => date < `${month}-01`).sort();
  // Dönem, önceki ayın son kayıtlı gününden (ay başı değeri) bu ayın son gününe kadardır.
  const fromDate = priorDates.at(-1) || monthDates[0];
  const toDate = monthDates.at(-1);
  const firstDate = Object.keys(history).sort()[0];
  const yearStart = Object.keys(history).filter((date) => date < `${month.slice(0, 4)}-01-01`).sort().at(-1) || firstDate;
  // Ay bitti mi? (İstanbul saatine göre bugünün ayı rapor ayından sonraysa.)
  const currentMonth = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit' })
    .format(new Date()).slice(0, 7);
  const complete = month < currentMonth;

  const periods = {
    month: fromDate && toDate ? periodReturn(history, flows, dividends, fromDate, toDate) : null,
    ytd: yearStart && toDate ? periodReturn(history, flows, dividends, yearStart, toDate) : null,
    inception: firstDate && toDate ? periodReturn(history, flows, dividends, firstDate, toDate) : null,
  };

  const comparison = BENCHMARK_ORDER.map(([key, label]) => {
    const row = { key, label };
    for (const [name, period] of Object.entries(periods)) {
      row[name] = period ? benchmarkReturn(key, period.startDate, period.endDate) : null;
    }
    return row;
  }).filter((row) => DB.benchmarks?.[row.key]);
  const inflation = comparison.find((row) => row.key === 'TUFE') || {};
  const portfolioRow = {
    key: 'PORTFOY', label: 'Portföyüm',
    month: periods.month?.twr ?? null, ytd: periods.ytd?.twr ?? null, inception: periods.inception?.twr ?? null,
  };
  const comparisonRows = [portfolioRow, ...comparison].map((row) => ({
    ...row,
    realMonth: row.key === 'TUFE' ? null : realOf(row.month, inflation.month),
    realYtd: row.key === 'TUFE' ? null : realOf(row.ytd, inflation.ytd),
    realInception: row.key === 'TUFE' ? null : realOf(row.inception, inflation.inception),
  }));

  // Grafik: dönem içi günler, portföy ve kıyaslamalar 100'den başlar.
  const chartDates = periods.month?.dates || [];
  const portfolio = portfolioIndex(history, flows, chartDates);
  const chartSeries = [
    { key: 'PORTFOY', label: 'Portföyüm', values: portfolio.index },
    ...comparison.filter((row) => row.key !== 'TUFE').map((row) => ({
      key: row.key, label: row.label, values: benchmarkIndex(row.key, chartDates),
    })),
  ];

  // Nakit: kayıtta dolar kısmı varsa Türk lirası ve dolar diye ayrı satırlar.
  const addCashGroups = (map, snap) => {
    const total = Number(snap?.cash) || 0;
    if (!(total > 0.5)) return;
    const usd = Math.min(Number(snap?.cashUSD) || 0, total);
    if (usd > 0.5 && total - usd > 0.5) { map.set('Nakit · Türk lirası', total - usd); map.set('Nakit · Dolar', usd); }
    else map.set(usd > 0.5 ? 'Nakit · Dolar' : 'Nakit', total);
  };
  // Pozisyonlar: ay sonu fotoğrafı ve önceki ay sonu fotoğrafı.
  const end = snapshots[month] || null;
  const start = snapshots[previousMonth(month)] || null;
  const startByCode = new Map((start?.rows || []).map((row) => [row.code, row]));
  const endTotal = end?.total || periods.month?.endValue || 0;
  // Varlıkların aya katkısı, değer köprüsüyle aynı günler arasında (month-movers.js).
  const movers = monthMovers({
    start, end, trades: transactions, priceAt,
    from: periods.month?.startDate || start?.date, to: periods.month?.endDate || end?.date,
  });
  const positions = (end?.rows || []).map((row) => {
    const before = startByCode.get(row.code);
    // Tahvil: değeri iki ödeme arasında sabit, ilk kupon günü alış maliyetine iner; ayın katkısı
    // değer farkı değil kâr farkıdır (kupon bankaya geçtiği ay kâr yazılır). Ay içinde alış olduysa hesaplanmaz.
    if (row.group === 'Tahvil') {
      const sameHolding = before && before.units === row.units;
      const contribution = sameHolding && Number.isFinite(row.totalPLTRY) && Number.isFinite(before.totalPLTRY)
        ? row.totalPLTRY - before.totalPLTRY : null;
      return {
        ...row,
        weight: endTotal > 0 ? row.value / endTotal * 100 : null,
        startWeight: start?.total > 0 && before ? before.value / start.total * 100 : null,
        monthPct: contribution !== null && before.value > 0 ? contribution / before.value * 100 : null, contribution,
      };
    }
    const move = row.frozen ? null : movers.get(row.code);
    return {
      ...row,
      weight: endTotal > 0 ? row.value / endTotal * 100 : null,
      startWeight: start?.total > 0 && before ? before.value / start.total * 100 : null,
      monthPct: move?.monthPct ?? null, returnPct: move?.returnPct ?? null,
      contribution: row.frozen ? 0 : move?.contribution ?? null,
    };
  }).sort((a, b) => b.value - a.value);
  const cash = end?.cash || 0;

  const groups = new Map();
  for (const row of positions) {
    const key = row.group === 'Fon' ? `Fon · ${String(row.label || 'Diğer').split(' · ')[0]}` : row.group;
    groups.set(key, (groups.get(key) || 0) + row.value);
  }
  addCashGroups(groups, end);
  const startGroups = new Map();
  for (const row of start?.rows || []) {
    const key = row.group === 'Fon' ? `Fon · ${String(row.label || 'Diğer').split(' · ')[0]}` : row.group;
    startGroups.set(key, (startGroups.get(key) || 0) + row.value);
  }
  addCashGroups(startGroups, start);
  const allocation = [...groups.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({
    label, value,
    weight: endTotal > 0 ? value / endTotal * 100 : null,
    startWeight: start?.total > 0 && startGroups.has(label) ? startGroups.get(label) / start.total * 100 : null,
  }));

  // Ay içinde tamamen satılanlar pozisyonlarda yoktur ama ayın kazancında ve kaybında vardır.
  const held = new Set(positions.map((row) => row.code));
  const sold = [...movers].filter(([code, move]) => move.closed && !held.has(code))
    .map(([code, move]) => ({ code, group: startByCode.get(code)?.group || '', label: startByCode.get(code)?.label || '', ...move }));
  // Yarım liradan küçük katkı listede "0 ₺" görünürdü.
  const ranked = [...positions, ...sold].filter((row) => Math.abs(row.contribution ?? 0) >= 0.5 && !row.frozen);
  const winners = [...ranked].sort((a, b) => b.contribution - a.contribution).filter((row) => row.contribution > 0).slice(0, 3);
  const losers = [...ranked].sort((a, b) => a.contribution - b.contribution).filter((row) => row.contribution < 0).slice(0, 3);

  // Ayın hareketleri.
  const monthTransactions = transactions.filter((tx) => String(tx.date || '').startsWith(month))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const monthFlows = flows.filter((flow) => flow.date.startsWith(month) && flow.amount);
  const monthDividends = dividends.filter((item) => item.date.startsWith(month));
  const fees = monthTransactions.reduce((sum, tx) => sum + (Number(tx.fee) || 0), 0);

  // Risk ve yoğunlaşma.
  const weights = positions.map((row) => row.weight || 0).sort((a, b) => b - a);
  const largest = positions[0] || null;
  const risk = {
    maxDrawdown: chartDates.length > 1 ? portfolio.maxDrawdown : null,
    largestCode: largest?.code || null,
    largestWeight: largest?.weight ?? null,
    top3Weight: weights.slice(0, 3).reduce((sum, value) => sum + value, 0),
    positionCount: positions.length,
  };

  // Tahmini stopaj (fon kârı üzerinden; temerrüt fonları hariç).
  // Panelle aynı yöntem: adetleri tutan FIFO partileri varsa onlarla, yoksa ortalama maliyetle.
  const asOf = toDate || `${month}-28`;
  const stopaj = positions.filter((row) => row.group === 'Fon' && !FROZEN_FUND_CODES.has(row.code))
    .map((row) => {
      const lots = fifoLots?.[row.code]?.lots;
      if (lots && lotsMatchUnits(lots, row.units) && Number.isFinite(row.unitTRY)) {
        const result = fifoStopaj(lots, row.unitTRY, (date) => fundStopajRate(row.code, date, asOf));
        return { code: row.code, profit: result.profit, rate: result.rate, amount: result.amount };
      }
      const profit = Number.isFinite(row.purchasePLTRY) ? row.purchasePLTRY : row.totalPLTRY;
      const { rate } = fundStopajRate(row.code, '', asOf);
      return { code: row.code, profit, rate, amount: profit > 0 ? profit * rate : 0 };
    })
    .filter((row) => row.amount > 0);

  // Kurallara göre özet cümleler.
  const insights = [];
  const m = periods.month;
  const fmt = (value) => `${value >= 0 ? '+' : '−'}%${Math.abs(value).toLocaleString('tr-TR', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
  const pts = (value) => `${Math.abs(value).toLocaleString('tr-TR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} puan`;
  if (Number.isFinite(m?.twr)) {
    insights.push(`Portföy bu ay para giriş/çıkışları hariç ${fmt(m.twr)} getiri sağladı.`);
    for (const row of comparison) {
      if (!Number.isFinite(row.month) || row.key === 'TUFE') continue;
      if (['BIST100', 'SP500TL', 'PARAPIYASASI', 'MEVDUAT'].includes(row.key)) {
        const diff = m.twr - row.month;
        const place = Math.abs(diff) < 0.05 ? 'aynı düzeyde' : `${pts(diff)} ${diff > 0 ? 'önde' : 'geride'}`;
        insights.push(`${row.label} ${fmt(row.month)}; portföy ${place}.`);
      }
    }
    if (Number.isFinite(inflation.month)) {
      const realMonth = realOf(m.twr, inflation.month);
      insights.push(`Enflasyon (TÜFE) dönemde ${fmt(inflation.month)}; reel getiri ${fmt(realMonth)}.`);
    }
  }
  if (risk.largestWeight > 40) {
    insights.push(`Tek varlığın (${risk.largestCode}) portföydeki payı %${Math.round(risk.largestWeight)}; yoğunlaşma yüksek.`);
  }
  if (winners[0] && losers[0]) insights.push(`Ayın en çok kazandıranı ${winners[0].code}, en çok kaybettireni ${losers[0].code}.`);
  else if (winners[0]) insights.push(`Ayın en çok kazandıranı ${winners[0].code}; kaybettiren varlık yok.`);
  else if (losers[0]) insights.push(`Ayın en çok kaybettireni ${losers[0].code}; kazandıran varlık yok.`);

  return {
    month, label: monthLabel(month), complete,
    fromDate, toDate, firstDate,
    periods, comparisonRows, chart: { dates: chartDates, series: chartSeries },
    positions, cash, endTotal, allocation, winners, losers, movers,
    // Ay başı ya da ay sonu gününün fiyatı bulunamayanlar: son okumadaki fiyatla hesaplandı.
    staleCodes: [...movers].filter(([, move]) => move.stale).map(([code]) => code),
    monthTransactions, monthFlows, monthDividends, fees,
    risk, stopaj, stopajTotal: stopaj.reduce((sum, row) => sum + row.amount, 0),
    insights,
    frozenCodes: [...new Set([...positions.filter((row) => row.frozen).map((row) => row.code), ...(end?.frozenCodes || [])])],
    mix: { end: composition(end), start: composition(start) }, snapshotDate: end?.date || null,
    hasSnapshot: Boolean(end), hasStartSnapshot: Boolean(start),
  };
}
