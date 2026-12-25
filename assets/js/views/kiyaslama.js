/* Kıyaslama: portföyün getirisini BIST 100, S&P 500, gram altın, dolar, mevduat, TLREF ve enflasyonla karşılaştırır.
   BIST 100 ve S&P 500 temettüler dahil getiri endeksleridir (portföyün getirisi de temettü dahildir). */

import { h, tl, tlSigned, pctSigned, pctFixed, cls, isNum, colorAt, fmtDate } from '../util.js';
import { sameMoney, spreadMonthlyCpi } from '../insights.js';
import { valueHistory, trackingStart } from '../store.js';
import { DB, indexForDate } from '../data.js';
import { lineChart } from '../charts.js';
import { emptyState, rangeSelector, tonedSection } from './common.js';
import { portfolioHistory, portfolioFlows } from '../bonds.js';

const BENCH_STYLES = {
  BIST100: { color: 'var(--c2)' },
  GRAMALTIN: { color: 'var(--c3)' },
  USDTRY: { color: 'var(--c4)' },
  TUFE: { color: 'var(--c6)' },
  PARAPIYASASI: { color: 'var(--c5)' },
  // Siyah temalarda --c1 portföy çizgisiyle aynı tondadır; S&P 500 orada açık gridir.
  SP500TL: { color: 'var(--sp500, var(--c1))' },
  MEVDUAT: { color: 'var(--c7)' },
  TLREF: { color: 'var(--c8)' },
};

const benchStyle = (key) => BENCH_STYLES[key] || { color: colorAt(Object.keys(BENCH_STYLES).length) };
/** Kıyasların listedeki adı ve çizginin ucuna sığan kısa adı. */
const BENCH_NAMES = {
  BIST100: ['BIST 100 (temettü dahil)', 'BIST 100'],
  SP500TL: ['S&P 500 (TL)', 'S&P 500'],
  GRAMALTIN: ['Gram altın', 'Gram altın'],
  USDTRY: ['Dolar/TL', 'Dolar'],
  TUFE: ['Enflasyon (TÜFE)', 'Enflasyon'],
  PARAPIYASASI: ['PPF ortalaması', 'PPF'],
  MEVDUAT: ['Mevduat (stopaj sonrası)', 'Mevduat'],
  TLREF: ['TLREF (brüt)', 'TLREF'],
};
const benchName = (key, short = false) => BENCH_NAMES[key]?.[short ? 1 : 0] || DB.benchmarks[key].label;

// Çizilen kıyaslar, içlerinden renkli olanı ve aralık: site dakikada bir yeniden çizilince başa dönmesin.
let picked = { shown: new Set(['BIST100', 'SP500TL', 'GRAMALTIN', 'PARAPIYASASI']), focus: 'BIST100' };
let savedRange = 'bas';

/** Kıyasa dokunma: kapalıysa açılıp renklenir, griyse renklenir, renkliyse kapanır. Aynı anda tek kıyas renklidir. */
export function pressBench({ shown, focus }, key) {
  if (focus !== key) return { shown: new Set([...shown, key]), focus: key };
  return { shown: new Set([...shown].filter((item) => item !== key)), focus: null };
}

/** Listenin sırası: getirisi en yüksek olan üstte, seçili dönemde rakamı olmayanlar altta. */
export const rankRates = (rows) => [...rows].sort((a, b) => (isNum(b.rate) ? b.rate : -Infinity) - (isNum(a.rate) ? a.rate : -Infinity) || 0);

export function renderKiyaslama(ctx) {
  const { analysis, navigate } = ctx;
  const { series } = analysis;

  if ((trackingStart() || !series.dates.length) && !Object.keys(valueHistory()).length) {
    return emptyState('Kıyaslama için işlem geçmişi gerekiyor',
      'En az bir alım işlemi girdiğinde portföyünün getirisi endekslerle karşılaştırılır.',
      'İşlem ekle', () => navigate('islemler'));
  }

  const root = h('div', { class: 'stack' });
  // EUR/TL yalnızca eurobond değerlemesi için; gizli seriler (TCMB kuru, Yİ-ÜFE) vergi hesabı için. Kıyaslamada gösterilmez.
  const available = Object.keys(DB.benchmarks || {})
    .filter((key) => key !== 'EURTRY' && !DB.benchmarks[key]?.hidden && DB.benchmarks[key]?.values?.length);

  /* --------------------------------------------------------- grafik ve kontroller */

  // Portföy çizgisi, gerçek değerlerin siteye girilmeye başladığı günden (ilk kayıt,
  // 16.10.2026) itibaren kaydedilen günlük toplamlardan çizilir; para yatırma/çekme
  // getiri sayılmaz (zaman ağırlıklı). İşlem kayıtlarından modellenen eski seri kullanılmaz.
  const history = portfolioHistory();
  const flows = portfolioFlows();
  const historyDates = Object.keys(history).filter((date) => Number(history[date]) > 0).sort();
  const firstRecord = historyDates[0] || null;
  const levels = new Map();
  {
    let level = 100;
    historyDates.forEach((date, i) => {
      if (i > 0) {
        const flow = flows.filter((item) => item.date > historyDates[i - 1] && item.date <= date)
          .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
        const previous = history[historyDates[i - 1]];
        if (previous > 0) level *= (history[date] - flow) / previous;
      }
      levels.set(date, level);
    });
  }
  const levelAt = (date) => {
    let found = null;
    for (const d of historyDates) { if (d > date) break; found = levels.get(d); }
    return found;
  };

  const calendar = DB.calendar || [];
  const lastDate = [calendar.at(-1), historyDates.at(-1)].filter(Boolean).sort().at(-1);
  const minusDays = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
  const RANGE_LIST = [
    { key: '1a', label: '1A', days: 30 },
    { key: '3a', label: '3A', days: 90 },
    { key: '6a', label: '6A', days: 180 },
    { key: '1y', label: '1Y', days: 365 },
    { key: '2y', label: '2Y', days: 730 },
    { key: '3y', label: '3Y', days: 1095 },
    { key: '5y', label: '5Y', days: 1825 },
    { key: 'bas', label: 'Başından', title: `Portföye para girildiğinden itibaren${firstRecord ? ` (${fmtDate(firstRecord)})` : ''}` },
  ];
  const rangeStart = (range) => (range.key === 'bas' ? firstRecord || calendar[0] : minusDays(lastDate, range.days));

  /** Aralıktaki tarihler: TEFAS takvimi + takvimden sonraki kayıtlı günler. */
  const datesFrom = (start) => [...new Set([
    ...calendar.filter((date) => date >= start),
    ...historyDates.filter((date) => date >= start),
  ])].sort();

  // TÜFE: açıklanmamış ay için son açıklanan aylık oran güne yayılır (Kasım'da Ekim'inki).
  const cpiDaily = DB.benchmarks?.TUFE?.values ? spreadMonthlyCpi(DB.benchmarks.TUFE.values, calendar) : null;
  const seriesOf = (key) => (key === 'TUFE' && cpiDaily ? cpiDaily : DB.benchmarks[key]?.values || []);
  /** Kıyas serisinin bir tarihteki değeri (takvim dışındaki günlerde değer yok). */
  const benchAt = (key, date) => {
    const index = DB.indexOf?.get(date);
    const value = index == null ? null : seriesOf(key)[index];
    return value > 0 ? value : null;
  };
  const benchBefore = (key, date) => {
    const values = seriesOf(key);
    for (let i = indexForDate(date); i >= 0; i -= 1) if (values[i] > 0) return values[i];
    return null;
  };

  let rangeKey = savedRange;
  const currentRange = () => RANGE_LIST.find((r) => r.key === rangeKey) || RANGE_LIST.at(-1);

  // Portföy getirisi yalnızca aralığın tamamı kayıtlıysa yazılır; "Başından" ilk kayıttan bugüne.
  const portfolioReturn = (range) => {
    if (!firstRecord) return null;
    const start = rangeStart(range);
    if (range.key !== 'bas' && start < firstRecord) return null;
    const from = levelAt(start);
    const to = levelAt(historyDates.at(-1));
    return from > 0 && to > 0 && historyDates.length > 1 ? (to / from - 1) * 100 : null;
  };
  const benchReturn = (key, range) => {
    const start = rangeStart(range);
    if (range.key !== 'bas' && calendar[0] && start < calendar[0]) return null;
    const from = benchBefore(key, start);
    const to = benchBefore(key, lastDate);
    return from > 0 && to > 0 ? (to / from - 1) * 100 : null;
  };

  // Atlas düzeni portföyün seçili dönemdeki getirisini grafiğin üstüne yazar (views/atlas.js).
  ctx.rates = {
    onChange: null,
    read: () => ({
      period: currentRange().key === 'bas' ? null : currentRange().label, firstRecord,
      portfolio: portfolioReturn(currentRange()), sinceStart: portfolioReturn(RANGE_LIST.at(-1)),
    }),
  };
  const chartBox = h('div', { class: 'chart' });
  const chartNote = h('p', { class: 'dim', style: 'margin:6px 0 0;font-size:.75rem' });

  // Liste: portföy ve kıyaslar, seçili dönemin getirisiyle ve sırasıyla. Atlas onu grafiğin yanına alır.
  const items = [{ key: null, name: 'Portföyüm' }, ...available.map((key) => ({ key, name: benchName(key) }))].map((item) => {
    const mark = h('i', { 'aria-hidden': 'true' });
    const figure = h('b', {});
    const element = item.key
      ? h('button', { class: 'bench-item', type: 'button', onclick: () => { picked = pressBench(picked, item.key); draw(); } }, mark, h('span', {}, item.name), figure)
      : h('div', { class: 'bench-item is-mine' }, mark, h('span', {}, item.name), figure);
    return { ...item, mark, figure, element };
  });
  const list = h('div', { class: 'bench-list' });

  const drawList = () => {
    const range = currentRange();
    const rows = rankRates(items.map((item) => ({ ...item, rate: item.key ? benchReturn(item.key, range) : portfolioReturn(range) })));
    for (const { key, mark, figure, element, rate } of rows) {
      const shown = !key || picked.shown.has(key);
      if (key) {
        element.setAttribute('aria-pressed', String(shown));
        element.title = key === picked.focus ? 'Grafikten kaldır' : shown ? 'Çizgisini renklendir' : 'Grafiğe ekle';
      }
      mark.style.background = !key ? 'var(--accent)' : !shown ? '' : key === picked.focus ? benchStyle(key).color : 'var(--text-dim)';
      figure.textContent = pctFixed(rate, 1);
      figure.className = cls(rate);
    }
    // Sıra değişmediyse öğelere dokunulmaz: klavyeyle seçilen satır odağını kaybetmesin.
    if (rows.some((row, index) => list.children[index] !== row.element)) list.replaceChildren(...rows.map((row) => row.element));
  };

  const draw = () => {
    const range = currentRange();
    const start = rangeStart(range);
    // İlk nokta aralığın başıdır, hafta sonuna gelse de: bütün çizgiler sıfırdan başlar, ucundaki getiri listedekiyle aynı çıkar.
    const from = calendar[0] && start < calendar[0] ? calendar[0] : start;
    const dates = [...new Set([from, ...datesFrom(from)])];
    const change = (value, base) => (value > 0 && base > 0 ? (value / base - 1) * 100 : null);
    // Kıyaslar gri, dokunulan kıyas kendi renginde, portföy en üstte ve kalın.
    const drawn = available.filter((key) => picked.shown.has(key));
    const lines = [...drawn.filter((key) => key !== picked.focus), ...drawn.filter((key) => key === picked.focus)].map((key) => {
      // Verisi aralığın başından sonra başlayan kıyas, kendi ilk gününde sıfırdan başlar.
      const before = benchBefore(key, from);
      const base = before ?? dates.map((date) => benchAt(key, date)).find(isNum);
      const strong = key === picked.focus;
      return {
        name: benchName(key, true),
        values: dates.map((date) => change(date === from ? before : benchAt(key, date), base)),
        strong,
        ...(strong ? { ...benchStyle(key), width: 2.2 } : { color: 'var(--text-dim)', width: 1.5, opacity: 0.55 }),
      };
    });
    const portBase = firstRecord ? levelAt(from > firstRecord ? from : firstRecord) : null;
    lines.push({
      name: 'Portföyüm',
      values: dates.map((date) => (firstRecord && date >= firstRecord ? change(levelAt(date), portBase) : null)),
      color: 'var(--accent)',
      width: 3.4,
      strong: true,
    });
    const plotted = lines.flatMap((line) => line.values).filter(isNum);
    const ySpread = plotted.length ? Math.max(...plotted, 0) - Math.min(...plotted, 0) : 0;
    const yDigits = ySpread < 4 ? 2 : ySpread < 20 ? 1 : 0;
    const spanDays = dates.length ? (Date.parse(dates.at(-1)) - Date.parse(dates[0])) / 86400000 : 0;
    lineChart(chartBox, {
      dates,
      series: lines,
      height: (width) => (width < 480 ? 290 : 350),
      baseline: 0,
      endLabels: true,
      xFormat: spanDays <= 200 ? (date) => `${date.slice(8, 10)}/${date.slice(5, 7)}` : undefined,
      yFormat: (v) => pctSigned(v, yDigits),
      valueFormat: (v) => pctFixed(v, 1),
    });
    chartNote.textContent = [
      firstRecord && firstRecord > from
        ? `Portföy çizgisi ${fmtDate(firstRecord)} tarihinde sıfırdan başlar; kıyaslar aralığın başında.` : '',
      from > start ? `Kıyas verisi ${fmtDate(from)} tarihinden başlıyor.` : '',
    ].filter(Boolean).join(' ');
    drawList();
    ctx.rates.onChange?.();
  };

  const head = h('div', { class: 'card-head' },
    h('div', {},
      h('h2', {}, 'Getiri Kıyaslaması'),
      h('span', { class: 'sub' }, 'Portföyün kalın renkli çizgi, kıyaslar gri. Bir kıyasa dokununca o çizgi renklenir, yeniden dokununca kapanır.')),
    rangeSelector(rangeKey, (r) => {
      rangeKey = r.key;
      savedRange = rangeKey;
      draw();
    }, RANGE_LIST));

  root.append(h('section', { class: 'card sec-lite sec-blue' }, head, chartBox, chartNote, list));
  draw();

  /* ------------------------------------------------------------------- tablo */

  // Satırlarda dönemler, sütunlarda portföy ve kıyaslar; her satırın en yüksek getirisi işaretlenir.
  const PERIODS = [
    { key: '1h', label: '1 Hafta', days: 7 },
    { key: '1a', label: '1 Ay', days: 30 },
    { key: '3a', label: '3 Ay', days: 90 },
    { key: '6a', label: '6 Ay', days: 180 },
    { key: 'ybb', label: 'Yıl başından', start: `${String(lastDate || '').slice(0, 4)}-01-01` },
    { key: '1y', label: '1 Yıl', days: 365 },
    { key: '2y', label: '2 Yıl', days: 730 },
    { key: '3y', label: '3 Yıl', days: 1095 },
    { key: '5y', label: '5 Yıl', days: 1825 },
    { key: 'bas', label: `Başından${firstRecord ? ` (${fmtDate(firstRecord).replace(/ \d{4}$/, '')})` : ''}` },
  ].map((p) => (p.start ? { ...p, days: Math.max(1, Math.round((Date.parse(lastDate) - Date.parse(p.start)) / 86400000)) } : p));
  const COLUMN_INFO = {
    BIST100: { short: 'BIST 100', mark: 'BI' },
    SP500TL: { short: 'S&P 500', mark: 'SP' },
    GRAMALTIN: { short: 'Gram altın', mark: 'Au' },
    USDTRY: { short: 'Dolar/TL', mark: '$' },
    TUFE: { short: 'TÜFE', mark: 'TÜ' },
    PARAPIYASASI: { short: 'PPF', mark: 'PP' },
    MEVDUAT: { short: 'Mevduat (net)', mark: 'MV' },
    TLREF: { short: 'TLREF', mark: 'TR' },
  };
  const ORDER = ['BIST100', 'SP500TL', 'GRAMALTIN', 'USDTRY', 'TUFE', 'PARAPIYASASI', 'MEVDUAT', 'TLREF'];
  const benchKeys = [...ORDER.filter((key) => available.includes(key)), ...available.filter((key) => !ORDER.includes(key))];
  const columns = [
    { key: 'portfoy', label: 'Portföyüm', title: 'Portföyüm (zaman ağırlıklı)', mark: '◆', color: 'var(--accent)', mine: true,
      value: (period) => portfolioReturn(period) },
    ...benchKeys.map((key) => ({
      key, label: COLUMN_INFO[key]?.short || DB.benchmarks[key].label, title: DB.benchmarks[key].label,
      mark: COLUMN_INFO[key]?.mark || key.slice(0, 2), color: benchStyle(key).color,
      value: (period) => benchReturn(key, period),
    })),
  ];
  const periodRows = PERIODS.map((period) => ({ period, cells: columns.map((column) => column.value(period)) }))
    // Hiçbir sütunda verisi olmayan dönem (ör. 5 yıl, veri 3 yıllık) gösterilmez.
    .filter((row) => row.cells.some(isNum));
  const threeYear = periodRows.find((row) => row.period.key === '3y');
  const compoundRow = threeYear ? {
    period: { key: 'yb3', label: 'Yıllık bileşik (3 Yıl)' },
    cells: threeYear.cells.map((v) => (isNum(v) ? ((1 + v / 100) ** (1 / 3) - 1) * 100 : null)),
  } : null;
  const cellsOf = (row) => {
    const values = row.cells.filter(isNum);
    const best = values.length > 1 ? Math.max(...values) : null;
    return row.cells.map((v, i) => h('td', {
      class: [cls(v), columns[i].mine ? 'ret-mine' : '', isNum(v) && v === best ? 'ret-best' : ''].filter(Boolean).join(' '),
    }, pctFixed(v, 2))); // sütunlar hizalı okunsun diye iki ondalık (+%0,30, +%5,00)
  };
  const sectionRow = (text) => h('tr', { class: 'ret-sec' }, h('td', { colspan: String(columns.length + 1) }, text));
  const table = h('div', { class: 'table-wrap' }, h('table', { class: 'ret-table' },
    h('thead', {}, h('tr', {},
      h('th', { class: 'ret-metric' }, 'Metrik'),
      columns.map((column) => h('th', {
        class: column.mine ? 'ret-mine' : '', title: column.title, style: `--col:${column.color}`,
      }, h('span', { class: 'ret-mark', 'aria-hidden': 'true' }, column.mark), h('span', { class: 'ret-name' }, column.label))))),
    h('tbody', {},
      sectionRow('Getiri analizi'),
      periodRows.map((row) => h('tr', {}, h('td', { class: 'ret-metric' }, row.period.label), cellsOf(row))),
      compoundRow ? [sectionRow('Yıllık bileşik'),
        h('tr', {}, h('td', { class: 'ret-metric' }, compoundRow.period.label), cellsOf(compoundRow))] : [])));

  root.append(tonedSection('blue', '⇄', 'Dönemsel Getiriler',
    `● her satırın en yüksek getirisi · Portföyüm zaman ağırlıklı, kayıt ${firstRecord ? fmtDate(firstRecord) : '—'} tarihinde başladığı için daha uzun dönemler “—”`, table));

  /* --------------------------------------------------- karşı-olgusal senaryo */

  // TÜFE bir yatırım aracı değildir; getiri karşılaştırmasında alım gücü eşiği olarak kalır, yatırım senaryosu gibi sunulmaz.
  const real = sameMoney(history, flows);
  const options = available.filter((key) => key !== 'TUFE')
    .map((key) => ({ key, label: benchName(key), ...sameMoney(history, flows, (date) => benchBefore(key, date)) }))
    .filter((row) => isNum(row.value)).sort((a, b) => b.value - a.value);

  if (real && options.length) {
    const rows = [{ label: 'Portföyüm (gerçek)', ...real }, ...options];
    root.append(tonedSection('teal', '↗', 'Aynı Parayı Başka Yere Koysaydım',
      'Senin gerçek yatırım tarihlerin ve tutarlarınla',
      h('p', { class: 'dim', style: 'margin:0 0 12px;font-size:.8125rem' },
        `${fmtDate(firstRecord)} tarihindeki portföy değerin ve o günden sonra eklediğin ya da çektiğin para, aynı günlerde bu seçeneğe `
        + 'gitseydi bugün elinde ne olurdu? Yüzde, kazancın yatırılan paraya oranıdır; paranın geldiği güne bağlı olduğu için yukarıdaki getiriden farklı çıkar.'),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {},
          h('th', { style: 'text-align:left' }, 'Senaryo'),
          h('th', {}, 'Bugünkü değer'), h('th', {}, 'Kazanç'), h('th', {}, 'Getiri'),
          h('th', {}, 'Portföyüne göre'))),
        h('tbody', {}, rows.map((x, i) => h('tr', {
          style: i === 0 ? 'font-weight:650;background:var(--accent-soft)' : null,
        },
        h('td', {},
          h('span', {
            class: 'swatch',
            style: 'width:9px;height:9px;border-radius:3px;display:inline-block;margin-right:7px;'
              + `background:${i === 0 ? 'var(--accent)' : benchStyle(x.key).color}`,
          }),
          x.label),
        h('td', {}, tl(x.value)),
        h('td', { class: cls(x.gain) }, tlSigned(x.gain)),
        h('td', { class: cls(x.gainPct) }, pctFixed(x.gainPct, 1)),
        h('td', { class: i === 0 ? '' : cls(x.value - real.value) },
          i === 0 ? '—' : tlSigned(x.value - real.value)))))))));
  }

  /* ----------------------------------------------------------------- açıklama */

  root.append(h('div', { class: 'notice' },
    h('div', {}, h('b', {}, 'Portföy getirisi nasıl ölçülüyor?')),
    h('div', { style: 'margin-top:5px' },
      'Buradaki portföy getirisi ', h('b', {}, 'zaman ağırlıklıdır'),
      ': para eklemen ya da çekmen getiriyi değiştirmez, yalnızca seçtiğin varlıkların performansını ölçer; '
      + 'bu yüzden endekslerle adil kıyaslanır. Paneldeki “Gerçek getiri” yüzdesi aynı yöntemle, '
      + '“Toplam kazanç” ise TL olarak hesaplanır (değer − yatırılan para). '
      + `Portföy çizgisi ${firstRecord ? `${fmtDate(firstRecord)} tarihinden` : 'ilk kayıttan'} beri kaydedilen günlük değerlerden çizilir.`),
    !available.includes('TUFE')
      ? h('div', { style: 'margin-top:8px' },
        'TÜFE verisi şu an yüklenemedi. EVDS API anahtarını ve veri güncelleme çıktısını kontrol et.')
      : h('div', { style: 'margin-top:8px' },
        'TÜFE yatırım aracı değil, alım gücü ölçütüdür. Ayda bir açıklanır; çizgi iki açıklama arasında eşit hızla yükselir, '
        + 'henüz açıklanmamış ayda son açıklanan aylık oranla ilerler.'),
    h('div', { style: 'margin-top:8px' },
      'BIST 100 ve S&P 500 temettüler dahil getiri endeksleridir: portföyünün getirisi de temettü dahil ölçüldüğü için adil kıyastır. '
      + 'Mevduat, 3 aya kadar vadeli TL mevduatın haftalık ortalama faiziyle (TCMB), stopaj düşülüp faiz 3 ayda bir anaparaya eklenerek; TLREF, Borsa İstanbul’un '
      + 'gecelik referans faiziyle (brüt) her gün işletilerek hesaplanır.')));

  return root;
}
