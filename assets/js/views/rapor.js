/* Rapor: aylık portföy raporu (2 sayfa A4, PDF olarak kaydedilebilir). Tasarım TEFAS Quant raporuyla aynıdır:
   ortak parçalar bulten.js'te, stil css/rapor.css'te. Sayfa 1: özet, bileşim, değer köprüsü, kıyaslar ve seyir.
   Sayfa 2: dağılım, katkılar, pozisyonlar ve açıklamalar. */

import { h, tl, tlSigned, units as fmtUnits, isNum, fmtDate } from '../util.js';
import { DB, loadHistories } from '../data.js';
import { dividends, monthlySnapshots, transactions, afterTrackingStart, trackingStart, fifoLotsCloud, allTransactions, tradeRecords, bonds } from '../store.js';
import { declarationYear, foreignSales, dividendSummary, couponSummary, limitsFor, US_DIVIDEND_TAX } from '../tax-report.js';
import { buildMonthlyReport, reportMonths, reportPriceCodes, monthLabel, FIRST_REPORT_MONTH } from '../report.js';
import { tonedSection } from './common.js';
import { rememberOpen } from '../screen-memory.js';
import { portfolioHistory, portfolioFlows, snapshotsWithBonds } from '../bonds.js';
import {
  tone, pct, pctS, lira, page, band, head, pageTitle, kpis, kpi, section, numbering, cols, footer, td, tr, span, table,
  barScale, barCell, note, empty, warn, list, stack, mark, MIX_TONES, shades, lineChart, fitPages, autoFit, loadReportFont,
} from './bulten.js';

const PAGE_COUNT = 2;
const SOURCE = 'Kaynak: Midas (adet, fiyat), banka dekontları (tahvil), TEFAS (fon fiyatları), Yahoo Finance ve TCMB (kıyaslar). Getiriler zaman ağırlıklıdır; para yatırma ve çekme getiri sayılmaz. Yatırım tavsiyesi değildir.';

const currentMonth = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit',
}).format(new Date()).slice(0, 7);

const share = (value, total) => (total > 0 ? pct(value / total * 100) : '—');
const muted = (text) => h('span', { class: 'na' }, text);
const colored = (value, text, digits = 2) => td(h('span', { class: tone(value, digits) || null }, text), isNum(value) ? 'r' : 'r na');
const plain = (value, text, cls = '') => td(isNum(value) ? text : '—', `r${isNum(value) ? '' : ' na'} ${cls}`.trim());

/* --------------------------------------------------------------- bölümler */

const MIX = [['invest', 'Midas yatırımları'], ['bondTL', 'TL tahvil'], ['bondFx', 'Eurobond'], ['cashTL', 'Nakit · Türk lirası'], ['cashUSD', 'Nakit · Dolar']];

/** Portföy bileşimi: para nerede (Midas, banka) ve hangi birimde (TL, dolar). */
function mixBlock({ mix: { end, start } }) {
  if (!(end?.total > 0)) return [empty('Ay sonu pozisyon kaydı yok. Ay içinde siteyi bir kez açmak kaydı oluşturur.')];
  const items = MIX.map(([key, label], i) => ({ key, label, color: MIX_TONES[i] })).filter(({ key }) => end[key] > 0.5 || start?.[key] > 0.5);
  const detail = { invest: `${end.investCount} varlık`, bondTL: 'banka', bondFx: 'banka' };
  return [
    stack(items.map(({ key, label, color }) => ({ value: end[key], color, label }))),
    table({ label: 'Portföy bileşimi', cls: 'kp-mix', fit: true, head: [['Kalem'], ['Değer', 'r kp-val'], ['Pay', 'r kp-sh'], ['Önceki ay', 'r kp-prev']],
      rows: [
        ...items.map(({ key, label, color }) => tr([
          td([mark(color), label, detail[key] ? muted(` · ${detail[key]}`) : null]), td(lira(end[key]), 'r'), td(share(end[key], end.total), 'r'),
          td(start ? share(start[key], start.total) : '—', 'r na')])),
        tr([td('Toplam'), td(lira(end.total), 'r'), td('%100', 'r'), td('')], 'total'),
      ] }),
  ];
}

/** Değer köprüsü: ay başı değerinden ay sonu değerine. */
function bridgeBlock(m) {
  const moves = [['Yatırılan para', m.deposits], ['Çekilen para', -m.withdrawals], ['Temettü', m.dividends], ['Piyasa etkisi', m.market]];
  const scale = barScale(moves.map(([, value]) => value));
  return table({ label: 'Değer köprüsü', cls: 'kp-bridge', fit: true, head: [['Kalem', 'kp-item'], [''], ['Tutar', 'r kp-amt']],
    rows: [
      tr([td('Ay başı değeri'), td(''), td(lira(m.startValue), 'r')], 'lead'),
      ...moves.map(([label, value]) => tr([td(label), barCell(value, scale), colored(value, lira(value, true), 0)])),
      tr([td('Ay sonu değeri'), td(''), td(lira(m.endValue), 'r')], 'total'),
    ] });
}

/** Portföy ve kıyaslar: bu ay (çubuklu), reel, yılbaşından ve başlangıçtan. */
function returnsTable(rows) {
  const scale = barScale(rows.map((row) => row.month));
  const line = (row, cls) => tr([td(row.label), colored(row.month, pctS(row.month)), barCell(row.month, scale),
    ...[row.realMonth, row.ytd, row.inception, row.realInception].map((value) => plain(value, pctS(value)))], cls);
  return table({ label: 'Getiri ve kıyaslar', cls: 'kp-ret',
    head: [['Portföy / kıyas'], ['Bu ay', 'r kp-m'], ['', 'kp-bar'], ['Bu ay reel', 'r kp-r'], ['Yılbaşından', 'r kp-r'], ['Başlangıçtan', 'r kp-i'], ['Başl. reel', 'r kp-r']],
    rows: [line(rows[0], 'lead'), tr([span('Kıyaslar', 7)], 'grp'), ...rows.slice(1).map((row) => line(row))] });
}

const CHART_LINES = {
  PORTFOY: ['Portföyüm', 'lead'], BIST100: ['BIST 100', 'stock'], SP500TL: ['S&P 500', 'world'], GRAMALTIN: ['Gram altın', 'gold'],
  USDTRY: ['Dolar/TL', 'dollar'], PARAPIYASASI: ['PPF', 'cash'],
};

/** Varlık dağılımı: yığılmış çubuk ve yan yana iki yarım tablo. */
function allocationBlock(report) {
  const { allocation, hasStartSnapshot } = report;
  if (!allocation.length) return [empty('Ay sonu pozisyon kaydı yok. Ay içinde siteyi bir kez açmak kaydı oluşturur.')];
  const total = allocation.reduce((sum, row) => sum + row.value, 0);
  const tones = shades(allocation.length);
  const rows = allocation.map((row, i) => tr([td([mark(tones[i]), row.label], '', row.label), td(share(row.value, total), 'r'),
    hasStartSnapshot ? td(isNum(row.startWeight) ? pct(row.startWeight) : 'yeni', 'r na') : null]));
  const half = Math.ceil(rows.length / 2);
  const part = (items) => (items.length ? table({ label: 'Varlık dağılımı', fit: true, rows: items,
    head: [['Varlık grubu'], ['Pay', 'r kp-sh'], ...(hasStartSnapshot ? [['Önceki ay', 'r kp-prev']] : [])] }) : null);
  return [stack(allocation.map((row, i) => ({ value: row.value, color: tones[i], label: row.label }))),
    h('div', { class: 'bl-split' }, part(rows.slice(0, half)), part(rows.slice(half)))];
}

const isFund = (row) => row.group === 'Fon';
/** Fon adından parantezli ekler ve sondaki "FONU" atılır; öbür varlıklarda sitedeki ad. */
const assetName = (row) => {
  const name = DB.byCode.get(row.code)?.name || row.label || '';
  return isFund(row) ? name.replace(/\s*\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().replace(/\s+FONU$/u, '') : name;
};

function moversTable(rows, label, reason) {
  if (!rows.length) return empty(reason);
  return table({ label, cls: 'kp-movers', fit: true, head: [['#', 'r w-rk'], ['Varlık'], ['Katkı', 'r kp-val'], ['Ay içi', 'r kp-prev']],
    rows: rows.map((row, i) => tr([td(String(i + 1), 'rk'),
      td([h('b', {}, row.code), muted(` ${[row.closed ? 'satıldı' : '', isFund(row) ? String(row.label || '').split(' · ')[0] : assetName(row)].filter(Boolean).join(' · ')}`)], '', assetName(row)),
      td(lira(row.contribution, true), 'r'), plain(row.monthPct ?? row.returnPct, pctS(row.monthPct ?? row.returnPct, 1))])) });
}

const CLASSES = [['Fon', 'Yatırım fonları'], ['Hisse', 'Hisse senetleri'], ['ETF', 'Borsa yatırım fonları (ETF)'], ['Kripto', 'Kripto varlıklar'],
  ['Tahvil', 'Tahvil ve eurobond · banka'], ['Diğer', 'Diğer varlıklar']];
const classOf = (row) => (CLASSES.some(([key]) => key === row.group) ? row.group : 'Diğer');
/* İkinci sayfaya sığan satır sayısı (sınıf başlıkları ve nakit dahil). Açıklamalar bu sayfadaysa yer azalır. */
const ROOM = { withNotes: 24, alone: 34 };

const cashRows = ({ mix: { end } }) => [['Türk lirası', end?.cashTL], ['Dolar', end?.cashUSD]].filter(([, value]) => value > 0.5);
/** Pozisyon tablosunun toplam satırı dışındaki satır sayısı. */
function positionLines(report) {
  const cash = cashRows(report).length;
  return report.positions.length + new Set(report.positions.map(classOf)).size + (cash ? cash + 1 : 0);
}

/** Pozisyonlar varlık sınıfına göre. Sığmıyorsa her sınıfta en büyükler yazılır, kalanı tek satırda toplanır. */
function positionsTable(report, room) {
  const { positions, endTotal, hasStartSnapshot } = report;
  const groups = CLASSES.map(([key, title]) => ({ title, rows: positions.filter((row) => classOf(row) === key) })).filter((group) => group.rows.length);
  const over = positionLines(report) - room;
  const capOf = (count) => (over > 0 ? Math.max(2, Math.floor(count * (positions.length - over) / positions.length)) : count);
  // Adet ve K/Z % telefonda gizlenir (opt): toplam satırları da aynı sütunları ayrı hücrede tutar.
  const total = (text, value, cls, name = '') => tr([span(text, 2, name), td('', 'opt'), td(lira(value), 'r'), td(cls === 'total' ? '%100' : share(value, endTotal), 'r'), td(''), td('', 'opt')], cls);
  const title = (text, count, value) => total([text, h('span', { class: 'n' }, ` ${count}`)], value, 'grp');
  const sumOf = (rows) => rows.reduce((sum, row) => sum + row.value, 0);
  const monthCell = (row) => {
    if (row.frozen) return td(hasStartSnapshot ? 'sabit' : 'temerrüt', 'r na');
    if (!hasStartSnapshot) return colored(row.totalPLTRY, lira(row.totalPLTRY, true), 0);
    return isNum(row.monthPct) || isNum(row.startWeight) ? colored(row.monthPct, pctS(row.monthPct, 1), 1) : td('yeni', 'r na');
  };
  const line = (row) => tr([td(row.code, 'code'), td(assetName(row), 'nm', assetName(row)), plain(row.units, fmtUnits(row.units), 'opt'),
    td(lira(row.value), 'r'), plain(row.weight, pct(row.weight)), monthCell(row), row.frozen ? td('—', 'r na opt') : plain(row.totalPct, pctS(row.totalPct, 1), 'opt')]);
  const body = groups.flatMap(({ title: name, rows }) => {
    const cap = capOf(rows.length);
    const shown = rows.length > cap ? rows.slice(0, cap - 1) : rows;
    const rest = rows.slice(shown.length);
    return [title(name, rows.length, sumOf(rows)), ...shown.map(line),
      rest.length ? total(`Diğer ${rest.length} varlık`, sumOf(rest), '', 'nm') : null];
  });
  const cash = cashRows(report);
  return table({ label: 'Pozisyonlar', fit: true, cls: `kp-pos${positions.some((row) => row.code.length > 6) ? ' kp-isin' : ''}`,
    head: [['Kod', 'kp-code'], ['Varlık'], ['Adet / nominal', 'r kp-units opt'], ['Değer', 'r kp-val'], ['Ağırlık', 'r kp-w'],
      [hasStartSnapshot ? 'Ay içi' : 'Toplam K/Z', 'r kp-mo'], ['K/Z %', 'r kp-pl opt']],
    rows: [...body,
      cash.length ? title('Nakit ve bekleyen emirler', cash.length, report.cash) : null,
      ...cash.map(([name, value]) => tr([td('NAKİT', 'code'), td(name, 'nm'), td('—', 'r na opt'), td(lira(value), 'r'), td(share(value, endTotal), 'r'), td(''), td('', 'opt')])),
      total('Toplam', endTotal, 'total')] });
}

/* --------------------------------------------------------------- sayfalar */

function renderReport(report, { preview }) {
  const m = report.periods.month;
  const real = report.comparisonRows[0]?.realMonth;
  const change = m ? m.endValue - m.startValue : null;
  const { risk } = report;
  const shortNote = `Bu dönem için en az iki kayıtlı gün gerekiyor (ilk kayıt ${fmtDate(report.firstDate)}). Getiri ve kıyaslar sonraki işlem günlerinde dolacak.`;
  const generated = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeZone: 'Europe/Istanbul' }).format(new Date());
  const period = m ? `${fmtDate(m.startDate)} – ${fmtDate(m.endDate)}` : report.label;
  const assets = `${risk.positionCount || 0} varlık${report.cash > 0.5 ? ' ve nakit' : ''}`;
  const no = numbering();
  const foot = (number) => footer(SOURCE, `Oluşturma ${generated}`, number, PAGE_COUNT);

  const notes = () => section({ no: no(), title: 'Açıklamalar' }, list([
    `Değerler hesaba kaydedilen günlük toplamlardan gelir (ilk kayıt ${fmtDate(report.firstDate)}); hafta sonları atlanır.`,
    report.frozenCodes.length ? `${report.frozenCodes.join(', ')} temerrüttedir; fiyatı Midas’taki değerde sabittir, getiri ve K/Z hesaplanmaz.` : '',
    'Kıyaslar: BIST 100, S&P 500 (TL), gram altın, dolar (Yahoo Finance); PPF ortalaması TEFAS para piyasası fonlarından; TÜFE TCMB/TÜİK verisinden.',
    report.hasStartSnapshot ? 'Katkı, varlığın ayın piyasa etkisindeki payıdır; ay içinde alınan ve satılanlar da sayılır, temettü sayılmaz.' : '',
    report.staleCodes.length ? `${report.staleCodes.join(', ')}: ay başı ya da ay sonu fiyatı bulunamadı, o ayın son Midas okumasındaki fiyat kullanıldı.` : '',
    'Stopaj tahminidir: hisse yoğun fonlarda %0, diğer fonlarda %17,5; portföy değerini etkilemez.',
  ].filter(Boolean), true));
  // Varlık çoksa açıklamalar birinci sayfaya alınır, ikinci sayfada pozisyonlara yer açılır.
  const notesFirst = positionLines(report) > ROOM.withNotes;

  /* ------------------------------------------------------------- sayfa 1 */
  const compareRows = report.comparisonRows.filter((row) => row.key !== 'TUFE' || isNum(row.month));
  const chart = report.chart.series.filter((item) => CHART_LINES[item.key])
    .map((item) => ({ name: CHART_LINES[item.key][0], kind: CHART_LINES[item.key][1], values: item.values }));
  const hasChart = m && report.chart.dates.length >= 3;
  const page1 = page(
    band(preview ? 'ÖNİZLEME' : report.complete ? 'AYLIK RAPOR' : 'ARA RAPOR'),
    head(`${report.label} Portföy Raporu`, `${assets} · ilk kayıt ${fmtDate(report.firstDate)}`,
      [['Dönem', period], ['Rapor tarihi', generated], ['Gizlilik', 'Kişiye özel']]),
    kpis(
      kpi('Ay sonu değeri', lira(m?.endValue ?? report.endTotal), isNum(change) ? `${lira(change, true)} değişim` : 'ay başı kaydı bekleniyor'),
      kpi('Aylık getiri', pctS(m?.twr), 'para hareketlerinden arındırılmış', tone(m?.twr)),
      kpi('Reel getiri', pctS(real), 'TÜFE düşülmüş', tone(real)),
      kpi('Net para girişi', m ? lira(m.deposits - m.withdrawals, true) : '—', `temettü ${lira(m?.dividends || 0)}`)),
    section({ no: no(), title: 'Özet' }, report.insights.length ? list(report.insights) : empty('Ay ilerledikçe öne çıkan gelişmeler burada özetlenir.')),
    cols(section({ no: no(), title: 'Portföy bileşimi' }, ...mixBlock(report)),
      section({ no: no(), title: 'Değer köprüsü', aside: m ? period : '' }, m ? bridgeBlock(m) : empty(shortNote))),
    section({ no: no(), title: 'Getiri ve kıyaslar' }, m ? returnsTable(compareRows) : empty(shortNote),
      note(`Yılbaşı ve başlangıç sütunları ${fmtDate(report.firstDate)} tarihli ilk kayıttan itibaren hesaplanır. TÜFE son açıklanan aya kadardır.`)),
    section({ no: no(), title: 'Dönem içi seyir', aside: hasChart ? `başlangıç (${fmtDate(report.chart.dates[0])}) = 100` : '', grow: hasChart },
      hasChart ? lineChart({ dates: report.chart.dates, series: chart, dayLabel: (date) => `${date.slice(8, 10)}.${date.slice(5, 7)}`,
        label: 'Portföy ve kıyaslar, dönem içi seyir' }) : empty(m ? 'Grafik için en az üç kayıtlı gün gerekiyor.' : shortNote)),
    notesFirst ? notes() : null,
    foot(1));

  /* ------------------------------------------------------------- sayfa 2 */
  const moversNote = report.hasStartSnapshot ? 'Bu ay yok.' : 'Varlık bazında katkı, önceki ay sonu pozisyon kaydı oluşunca görünür.';
  const recorded = report.snapshotDate ? `${fmtDate(report.snapshotDate)} kaydı` : 'ay sonu kaydı';
  const page2 = page(
    band('VARLIKLAR'),
    pageTitle('Pozisyonlar, dağılım ve risk', `${report.label} · ${period} · ${assets}`),
    kpis(
      kpi('En büyük pozisyon', risk.largestCode || '—', isNum(risk.largestWeight) ? `portföydeki payı ${pct(risk.largestWeight)}` : ''),
      kpi('İlk 3 varlık', pct(risk.top3Weight), `${risk.positionCount} varlık içinde`),
      kpi('En büyük düşüş', pctS(risk.maxDrawdown), 'ay içi, zirveden', tone(risk.maxDrawdown)),
      kpi('Tahmini stopaj', lira(report.stopajTotal), 'satışta fon kârından')),
    section({ no: no(), title: 'Varlık dağılımı' }, ...allocationBlock(report)),
    cols(section({ no: no(), title: 'En çok kazandıranlar' }, moversTable(report.winners, 'En çok kazandıranlar', moversNote)),
      section({ no: no(), title: 'En çok kaybettirenler' }, moversTable(report.losers, 'En çok kaybettirenler', moversNote))),
    section({ no: no(), title: 'Pozisyonlar', aside: trackingStart() ? `${recorded} · K/Z ${fmtDate(trackingStart())} tarihinden beri` : recorded },
      report.positions.length ? positionsTable(report, notesFirst ? ROOM.alone : ROOM.withNotes) : empty('Ay sonu pozisyon kaydı yok.'),
      risk.largestWeight > 40 ? warn(`Portföyün %${Math.round(risk.largestWeight)} kadarı tek varlıkta (${risk.largestCode}); bu varlıktaki bir gelişme portföyün tamamını belirgin şekilde etkiler.`) : null),
    notesFirst ? null : notes(),
    foot(2));

  return h('div', { class: 'rp-doc' }, page1, page2);
}

/**
 * Rapor yalnızca Midas verisiyle hazırlanır; elle girilen eski işlemler kullanılmaz. Hesaptaki kopya okunur:
 * telefonda Midas emirlerinin kendisi yoktur, rapor her cihazda aynı çıkmalıdır.
 */
const midasTrades = () => {
  const { trades } = tradeRecords();
  return (trades.length ? trades : transactions().filter((tx) => tx.source === 'midas')).filter((tx) => afterTrackingStart(tx.date));
};

/** Ayın raporu için varlıkların fiyat geçmişini yükler; ay verilmezse sayfanın ilk açtığı ay. */
export function loadReportPrices(month = null) {
  const snapshots = monthlySnapshots();
  const shown = month || reportMonths(portfolioHistory(), snapshots)[0];
  return shown ? loadHistories(reportPriceCodes({ month: shown, snapshots, transactions: midasTrades() })) : Promise.resolve();
}

export function renderRapor() {
  const root = h('div', { class: 'stack' });
  const history = portfolioHistory();
  // Tahvil eklenmeden önce yazılmış ay sonu kayıtlarına o günün tahvilleri eklenir.
  const snapshots = snapshotsWithBonds(monthlySnapshots());
  const months = reportMonths(history, snapshots);
  const input = (month) => ({
    month, history, flows: portfolioFlows().filter((f) => afterTrackingStart(f.date)),
    dividends: dividends().filter((d) => afterTrackingStart(d.date)), snapshots,
    transactions: midasTrades(),
    fifoLots: fifoLotsCloud(),
  });

  const holder = h('div');
  let shownMonth = null;
  const printButton = h('button', {
    class: 'btn btn-primary', type: 'button',
    onclick: async () => {
      await loadReportFont();
      const doc = holder.querySelector('.rp-doc');
      if (doc) fitPages(doc);
      const previous = document.title;
      document.title = `Analiz-Portfoy-Raporu-${shownMonth || ''}`; // PDF dosya adı
      window.print();
      setTimeout(() => { document.title = previous; }, 500);
    },
  }, '⤓ PDF olarak indir');
  const show = (month, preview = false) => {
    shownMonth = month;
    const doc = renderReport(buildMonthlyReport(input(month)), { preview });
    holder.replaceChildren(doc);
    requestAnimationFrame(() => { if (doc.isConnected) autoFit(doc); }); // ölçü için sayfada olmalı
  };
  const toolbar = (...actions) => h('div', { class: 'rp-toolbar no-print' },
    h('div', {}, h('h2', {}, 'Aylık portföy raporu'),
      h('p', { class: 'dim' }, 'Getiri, kıyaslama, dağılım ve pozisyonlar · PDF için yazdırma penceresinde “PDF olarak kaydet” seç')),
    h('div', { class: 'rp-actions' }, ...actions));

  if (months.length) {
    const select = h('select', { 'aria-label': 'Rapor ayı' },
      months.map((month) => h('option', { value: month }, monthLabel(month))));
    select.addEventListener('change', async () => {
      const month = select.value;
      // Fiyatlar yüklenene kadar ekrandaki rapor önceki ayındır: soluk görünür, PDF'i alınamaz.
      holder.style.opacity = '.45';
      printButton.disabled = true;
      await loadReportPrices(month);
      if (select.value !== month) return; // yüklenirken başka ay seçildi, onu öbür çağrı çizer
      show(month);
      holder.style.opacity = '';
      printButton.disabled = false;
    });
    root.append(toolbar(select, printButton), holder);
    show(months[0]);
  } else {
    const now = currentMonth();
    const intro = tonedSection('blue', '▤', 'Aylık Rapor',
      `İlk rapor ${monthLabel(FIRST_REPORT_MONTH)} ayıyla başlar`,
      h('p', { style: 'margin:0' },
        `${monthLabel(FIRST_REPORT_MONTH)} raporu ay boyunca ara rapor olarak, ay bitince tam rapor olarak burada görünür. `
        + 'Rapor; günlük kayıtlar, para hareketleri, temettüler ve ay sonu pozisyonlarından otomatik hazırlanır.'),
      h('div', { class: 'btn-row', style: 'margin-top:12px' },
        h('button', {
          class: 'btn', type: 'button',
          onclick: () => {
            intro.replaceWith(toolbar(h('span', { class: 'dim', style: 'font-size:.8125rem' },
              `Önizleme: ${monthLabel(now)} verisiyle`), printButton));
            show(now, true);
          },
        }, `Görünüme göz at (${monthLabel(now)} verisiyle önizleme)`)));
    intro.classList.add('no-print');
    root.append(intro, holder);
  }
  root.append(taxSection());
  return root;
}

/* ------------------------------------------------------------ vergi beyanı özeti */

/**
 * Yıllık beyanname için tahmini özet: yurt dışı ETF satış kazancı, yurt dışı temettü, eurobond kuponu.
 * Hesap tax-report.js'te; burada yalnızca gösterilir. Yazdırılan aylık rapora girmez.
 */
function taxSection() {
  const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  const body = h('div', { class: 'stack' });
  const years = [declarationYear(today), declarationYear(today) - 1];
  const select = h('select', { 'aria-label': 'Gelir yılı' },
    years.map((year) => h('option', { value: String(year) }, `${year} gelirleri · beyan Mart ${year + 1}`)));
  const status = (needed, text) => h('span', { class: needed ? 'tax-due' : 'tax-ok' }, text);
  const draw = () => {
    const year = Number(select.value);
    const limits = limitsFor(year);
    const sales = foreignSales(allTransactions(), year);
    const div = dividendSummary(dividends(), year);
    const coupons = couponSummary(bonds(), year, today);
    const rows = [
      ['Yurt dışı hisse/ETF satış kazancı', sales.rows.length ? tlSigned(sales.gain) : '—',
        sales.gain > 0 ? status(true, 'Beyan edilir (istisna yok)')
          : status(false, sales.rows.length ? 'Kazanç yok, beyan gerekmez' : 'Bu yıl satış yok'),
        sales.rows.length ? `${sales.rows.length} satış · satış bedeli ${tl(sales.proceeds)}`
          + `${sales.rows.some((row) => row.indexed) ? ' · maliyet Yİ-ÜFE ile endekslendi' : ''}` : ''],
      ['Yurt dışı temettü (brüt, tahmini)', div.foreignCount ? tl(div.foreignGross) : '—',
        div.foreignGross > limits.foreignIncome
          ? status(true, `Beyan edilir; ABD’de kesilen ~${tl(div.foreignTaxPaid)} vergi mahsup edilebilir`)
          : status(false, `${tl(limits.foreignIncome)} sınırının altında, beyan edilmez`),
        div.foreignCount ? `hesaba geçen net ${tl(div.foreignNet)} · ABD vergisi %${Math.round(US_DIVIDEND_TAX * 100)} varsayıldı` : ''],
      ['Eurobond kuponu (TL karşılığı)', coupons.euroTRY > 0 ? tl(coupons.euroTRY) : '—',
        coupons.euroTRY > limits.withheldIncome
          ? status(true, 'Beyan edilir (stopaj %0, tevkifata tabi gelir sınırı aşıldı)')
          : status(false, `${tl(limits.withheldIncome)} sınırının altında, beyan edilmez`),
        coupons.rows.some((row) => row.currency !== 'TRY' && row.expected) ? 'yıl sonuna kadarki beklenen kuponlar dahil' : ''],
      ['Fon, BIST hissesi, TL devlet tahvili', '—', status(false, 'Stopaj nihai vergidir, beyan edilmez'),
        [coupons.tlTRY > 0 ? `TL tahvil kuponu ${tl(coupons.tlTRY)}` : '', div.domesticNet > 0 ? `yurt içi temettü (net) ${tl(div.domesticNet)}` : '']
          .filter(Boolean).join(' · ')],
    ];
    // replaceChildren null'u ve dizileri metne çevirir: boş öğeler atılır, uyarılar tek tek eklenir.
    body.replaceChildren(...[
      h('div', { class: 'table-wrap' }, h('table', { class: 'tax-table' },
        h('thead', {}, h('tr', {}, h('th', { style: 'text-align:left' }, 'Gelir'), h('th', {}, 'Tutar'), h('th', { style: 'text-align:left' }, 'Durum'))),
        h('tbody', {}, rows.map(([label, amount, state, note]) => h('tr', {},
          h('td', { style: 'text-align:left' }, label, note ? h('div', { class: 'dim', style: 'font-size:.75rem' }, note) : null),
          h('td', {}, amount),
          h('td', { style: 'text-align:left' }, state)))))),
      sales.rows.length ? rememberOpen(h('details', {},
        h('summary', {}, `Satışların ayrıntısı (${sales.rows.length})`),
        h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', { style: 'text-align:left' }, 'Tarih'), h('th', { style: 'text-align:left' }, 'Kod'),
            h('th', {}, 'Adet'), h('th', {}, 'Satış bedeli'), h('th', {}, 'Maliyet'), h('th', {}, 'Endeksli maliyet'), h('th', {}, 'Kazanç'))),
          h('tbody', {}, sales.rows.map((row) => h('tr', {},
            h('td', { style: 'text-align:left' }, fmtDate(row.date)), h('td', { style: 'text-align:left' }, h('span', { class: 'code-chip' }, row.code)),
            h('td', {}, fmtUnits(row.units)), h('td', {}, tl(row.proceeds)), h('td', {}, tl(row.cost)),
            h('td', {}, row.indexed ? tl(row.indexedCost) : '—'), h('td', { class: row.gain >= 0 ? 'up' : 'down' }, tlSigned(row.gain)))))))), 'satis-ayrintisi') : null,
      ...[limits.year !== year ? `${year} beyan sınırları siteye henüz girilmedi; ${limits.year} sınırları kullanılıyor. `
        + 'Yeni tutarlar aralık sonunda Resmî Gazete’de yayımlanır; “beyan edilmez” sonucu değişebilir.' : '',
      ...sales.problems, coupons.missingRate ? 'Bazı kuponların kuru sitede yok; o kuponlar toplama girmedi' : '']
        .filter(Boolean).map((text) => h('div', { class: 'notice warn' }, text)),
      h('p', { class: 'dim', style: 'margin:0;font-size:.75rem' },
        `Tahmindir. Satışlarda alış ve satış bedeli işlem günü geçerli ${sales.official ? 'TCMB döviz alış kuruyla' : 'dolar kuruyla (TCMB kuru sitede yoksa piyasa kuru)'} `
        + 'TL’ye çevrilir; Yİ-ÜFE artışı %10’u geçtiyse maliyet endekslenir; aynı yılın zararı kazançtan düşülür. '
        + 'Satışlar Midas işlem geçmişinden okunur; geçmiş bu cihazda yoksa görünmez. '
        + `Beyanname ${year + 1} Mart ayında verilir; kesin tutar için aracı kurumun yıllık vergi raporuna ve bir mali müşavire başvur.`),
    ].filter(Boolean));
  };
  select.addEventListener('change', draw);
  draw();
  const section = tonedSection('amber', '§', 'Vergi Beyanı Özeti', 'Yıllık beyannameye girebilecek gelirler · tahmini', select, body);
  section.classList.add('no-print');
  return section;
}

