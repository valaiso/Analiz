/* Aylık raporun A4 parçaları: antet, göstergeler, bölümler, tablolar, çubuklar ve çizgi grafik. Tasarım TEFAS Quant'ın
   views/bulten.js dosyasıyla aynıdır; stil css/rapor.css'te. Burada hesap yapılmaz, veri views/rapor.js'ten gelir. */

import { h, isNum, num } from '../util.js';

/* ---------------------------------------------------------------- sayı biçimi */

/** Gösterilen basamağa yuvarlanmış değerin işareti: "−%0,0" ya da kırmızı sıfır yazılmaz. */
const signOf = (value, digits) => (!isNum(value) || Math.round(Math.abs(value) * 10 ** digits) === 0 ? 0 : Math.sign(value));
const signText = (value, digits) => ({ 1: '+', '-1': '−' }[signOf(value, digits)] || '');

export const tone = (value, digits = 2) => ({ 1: 'up', '-1': 'down' }[signOf(value, digits)] || '');
/** Yüzde: %29,9 */
export const pct = (value, digits = 1) => (isNum(value) ? `%${num(Math.abs(value), digits)}` : '—');
/** İşaretli yüzde: +%24,3 · −%0,39 · %0,0 */
export const pctS = (value, digits = 2) => (isNum(value) ? `${signText(value, digits)}%${num(Math.abs(value), digits)}` : '—');
/** Tam lira: 1.105.615 ₺; işaretli: −4.605 ₺ */
export const lira = (value, signed = false) => (isNum(value) ? `${signed ? signText(value, 0) : ''}${num(Math.abs(value), 0)} ₺` : '—');

/* ------------------------------------------------------------- sayfa iskeleti */

export const page = (...children) => h('article', { class: 'rp-page' }, ...children);

/** Üst şerit: logo, belge ailesi ve sağda baskı etiketi. */
export const band = (edition) => h('header', { class: 'bl-band' },
  h('div', { class: 'bl-brand' }, h('img', { src: '/Analiz/iconV1.png', alt: '' }), h('b', {}, 'Analiz'), h('i', { 'aria-hidden': 'true' }),
    h('span', { class: 'bl-series' }, 'AYLIK PORTFÖY RAPORU')),
  h('span', { class: 'bl-edition' }, edition));

/** İlk sayfanın başlığı; meta: [etiket, değer][] */
export const head = (title, sub, meta) => h('div', { class: 'bl-head' },
  h('div', { class: 'bl-title' }, h('h1', {}, title), h('p', { class: 'bl-dek' }, sub)),
  h('dl', { class: 'bl-meta' }, meta.flatMap(([label, value]) => [h('dt', {}, label), h('dd', {}, value)])));

/** Devam sayfasının başlığı. */
export const pageTitle = (title, sub) => h('div', { class: 'bl-ptitle' }, h('h1', {}, title), h('p', {}, sub));

export const kpis = (...items) => h('section', { class: 'bl-kpis', 'aria-label': 'Temel göstergeler' }, ...items);
export const kpi = (label, value, sub = '', valueTone = '') => {
  const [, amount, unit] = String(value).match(/^(.*) (₺)$/) || [null, value, ''];
  return h('div', { class: 'bl-kpi' }, h('div', { class: 'l' }, label),
    h('div', { class: `v ${valueTone}`.trim() }, amount, unit ? h('span', { class: 'u' }, ` ${unit}`) : null), h('div', { class: 's' }, sub));
};

/** Numaralı bölüm. grow: sayfada kalan yüksekliği alır (grafik). */
export const section = ({ no, title, aside = '', grow = false }, ...body) => h('section', { class: `bl-sec${grow ? ' bl-grow' : ''}` },
  h('div', { class: 'bl-sec-h' }, h('span', { class: 'n' }, no), h('h2', {}, title), aside ? h('span', { class: 'a' }, aside) : null), ...body);
/** Belge boyunca artan bölüm numarası: 01, 02 … */
export const numbering = () => { let last = 0; return () => String(++last).padStart(2, '0'); };
export const cols = (left, right) => h('div', { class: 'bl-cols' }, left, right);

export const footer = (source, line, number, total) => h('footer', { class: 'bl-foot' }, h('p', { class: 'src' }, source),
  h('p', { class: 'pg' }, h('b', {}, 'Analiz · Aylık Portföy Raporu'), h('br'), `${line} · Sayfa ${number} / ${total}`));

/* ------------------------------------------------------------------- tablolar */

export const td = (content, cls = '', title = '') => h('td', { class: cls || null, title: title || null }, content);
export const tr = (cells, cls = '') => h('tr', { class: cls || null }, cells);
export const span = (content, columns, cls = '') => h('td', { class: cls || null, colspan: columns }, content);

/** head: [başlık, sınıf][]; fit: telefonda yana kaymadan sığar, "opt" sınıflı sütunlar orada gizlenir. */
export const table = ({ label, head: titles, rows, cls = '', fit = false }) => h('div', { class: 'bl-scroll' },
  h('table', { class: `bl-t${fit ? ' bl-fit' : ''} ${cls}`.trim(), 'aria-label': label },
    h('thead', {}, h('tr', {}, titles.map(([text, name = '']) => h('th', { class: name || null }, text)))), h('tbody', {}, rows)));

/** Çubukların ortak ölçeği: sıfır her zaman içeride, en uzun çubuk bölgenin %97'si. */
export function barScale(values) {
  const list = values.filter(isNum);
  const low = Math.min(0, ...list);
  const range = (Math.max(0, ...list) - low || 1) / 0.97;
  return { zero: -low / range * 100, range };
}
/** Sıfır çizgisinden iki yöne tek renk çubuk; değeri kendi sütununda yazar. */
export function barCell(value, scale) {
  const zero = h('i', { class: 'z', style: `left:${scale.zero.toFixed(2)}%` });
  if (!isNum(value) || value === 0) return h('td', { class: 'bz mini', 'aria-hidden': 'true' }, zero);
  const width = Math.max(Math.abs(value) / scale.range * 100, 0.35);
  return h('td', { class: 'bz mini', 'aria-hidden': 'true' }, zero,
    h('i', { class: 'b', style: `left:${(value > 0 ? scale.zero : scale.zero - width).toFixed(2)}%;width:${width.toFixed(2)}%` }));
}

/* --------------------------------------------------------------------- metin */

export const note = (text) => h('p', { class: 'bl-note' }, text);
export const empty = (text) => h('p', { class: 'bl-empty' }, text);
export const warn = (text) => h('p', { class: 'bl-warn' }, h('b', {}, 'Uyarı:'), ` ${text}`);
export const list = (items, small = false) => h('ul', { class: `bl-list${small ? ' small' : ''}` }, items.map((text) => h('li', {}, text)));
/** Yığılmış pay çubuğu ve satır başındaki kare işareti. */
export const stack = (parts) => h('div', { class: 'bl-stack' }, parts.filter((part) => part.value > 0)
  .map((part) => h('span', { style: `flex:${part.value};background:${part.color}`, title: part.label })));
export const mark = (color) => h('i', { class: 'sw', style: `background:${color}` });

/** Portföy bileşiminin beş tonu (yatırım, TL tahvil, eurobond, TL nakit, dolar nakit). */
export const MIX_TONES = ['#0b2545', '#36557c', '#6f87a8', '#a9b6c7', '#d3dae3'];
/** Lacivertten açık griye eşit adımlı tonlar; tablodaki sırayı izler. */
export const shades = (count) => Array.from({ length: count }, (_, i) => {
  const t = count > 1 ? i / (count - 1) : 0;
  return `rgb(${[[11, 214], [37, 221], [69, 231]].map(([from, to]) => Math.round(from + (to - from) * t)).join(',')})`;
});

/* -------------------------------------------------------------- çizgi grafik */

/* Çizgi rengi, kalınlığı, etiket rengi ve kesik çizgi deseni. */
const LINES = {
  lead: ['#0b2545', 2.2, '#0b2545', ''],
  stock: ['#5a7093', 1.05, '#4a5f80', ''],
  world: ['#5a7093', 1.05, '#4a5f80', '5 3'],
  gold: ['#b08d57', 1.05, '#8a6d3b', '7 3'],
  dollar: ['#9ba6b4', 1.05, '#77828f', '1.6 2.4'],
  cash: ['#9ba6b4', 1.05, '#77828f', ''],
};
const LABEL_GAP = 10;

/** Seri sonu etiketleri çizginin ucuna en yakın yere konur; çakışanlar gap aralıkla dizilir. ideal: yukarıdan aşağı sıralı. */
export function placeLabels(ideal, gap, top, bottom) {
  const clusters = ideal.map((_, i) => [i]);
  const start = (cluster) => cluster.reduce((sum, i) => sum + ideal[i], 0) / cluster.length - (cluster.length - 1) * gap / 2;
  for (let merged = true; merged;) {
    merged = false;
    for (let k = 0; k < clusters.length - 1; k += 1) {
      if (start(clusters[k]) + clusters[k].length * gap > start(clusters[k + 1]) + 1e-6) {
        clusters.splice(k, 2, [...clusters[k], ...clusters[k + 1]]);
        merged = true;
        break;
      }
    }
  }
  let places = clusters.flatMap((cluster) => cluster.map((_, j) => start(cluster) + j * gap));
  if (places.length && places[0] < top) places = places.map((y) => y + top - places[0]);
  if (places.length && places.at(-1) > bottom) { const shift = places.at(-1) - bottom; places = places.map((y) => y - shift); }
  return places;
}

function niceStep(range) {
  const power = 10 ** Math.floor(Math.log10(range / 5 || 1));
  return [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((step) => range / step <= 5) || 10 * power;
}

const leader = (from, to) => `0,${from.toFixed(1)} 5,${from.toFixed(1)} 9,${to.toFixed(1)} 14,${to.toFixed(1)}`;

/**
 * Başlangıcı 100 olan çizgi grafik. Çizgiler gerilen SVG'dir (kalınlık sabit), yazılar HTML'dir; bölümün kalan yüksekliğini alır.
 * @param series { name, values, kind: LINES anahtarı }[] (adlar sabit metindir) @param dayLabel tarih → eksen yazısı
 */
export function lineChart({ dates, series, dayLabel, label }) {
  const all = series.flatMap((item) => item.values).filter(isNum);
  if (!all.length || dates.length < 2) return empty('Grafik için yeterli veri yok.');
  const room = (Math.max(...all) - Math.min(...all) || 1) * 0.04;
  const low = Math.min(...all) - room;
  const high = Math.max(...all) + room;
  const x = (i) => i / (dates.length - 1) * 1000;
  const y = (value) => (1 - (value - low) / (high - low)) * 100; // çizim alanında yüzde
  const step = niceStep(high - low);
  const digits = [0, 1].find((count) => Number.isInteger(Number((step * 10 ** count).toFixed(6)))) ?? 2; // 2,5'lik adımda 97,5 yazılır
  const grid = [];
  for (let level = Math.ceil(low / step) * step; level <= high + 1e-9; level += step) grid.push(Number(level.toFixed(6)));

  const lines = [...series].reverse().map((item) => {
    const [color, width, , dash] = LINES[item.kind];
    const runs = [];
    item.values.forEach((value, i) => {
      if (!isNum(value)) return;
      if (i && isNum(item.values[i - 1]) && runs.length) runs.at(-1).push(i); else runs.push([i]);
    });
    return runs.filter((run) => run.length > 1).map((run) => `<polyline points="${run.map((i) => `${x(i).toFixed(1)},${(y(item.values[i]) * 10).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" `
      + `stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ''} vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>`).join('');
  }).join('');
  const ends = series.map((item) => ({ item, value: item.values.filter(isNum).at(-1) })).filter((end) => isNum(end.value))
    .sort((a, b) => b.value - a.value);
  const ticks = [...new Set([0, 1, 2, 3, 4, 5].map((k) => Math.round(k * (dates.length - 1) / 5)))];
  const figure = h('figure', { class: 'bl-lc bl-lc-fill', style: 'min-height:140px', role: 'img', 'aria-label': label,
    dataset: { ends: JSON.stringify(ends.map((end) => y(end.value))) } },
  h('div', { class: 'bl-lc-plot', html: '<svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true">'
    + grid.map((level) => `<line x1="0" x2="1000" y1="${(y(level) * 10).toFixed(1)}" y2="${(y(level) * 10).toFixed(1)}" class="${level === 100 ? 'base' : 'grid'}" vector-effect="non-scaling-stroke"/>`).join('')
    + `${lines}</svg>` }),
  h('div', { class: 'bl-lc-y', 'aria-hidden': 'true' }, grid.map((level) => h('span', { style: `top:${y(level).toFixed(2)}%` }, num(level, digits)))),
  h('div', { class: 'bl-lc-x', 'aria-hidden': 'true' }, ticks.map((i) => h('span', {
    class: i === 0 ? 'first' : i === dates.length - 1 ? 'last' : null, style: `left:${x(i) / 10}%` }, dayLabel(dates[i])))),
  h('div', { class: 'bl-lc-end' },
    h('div', { html: '<svg viewBox="0 0 14 1000" preserveAspectRatio="none" aria-hidden="true">'
      + `${ends.map((end) => `<polyline class="ld" fill="none" stroke="${LINES[end.item.kind][2]}" vector-effect="non-scaling-stroke"/>`).join('')}</svg>` }),
    ends.map((end) => h('span', { class: end.item.kind === 'lead' ? 'lead' : null, style: `color:${LINES[end.item.kind][2]}` },
      `${end.item.name} ${num(end.value, 1)}`))));
  placeEnds(figure, 200);
  return figure;
}

/** Etiketleri çizim alanının gerçek yüksekliğine göre dizer (en az 10 px ara). */
function placeEnds(figure, height) {
  const ends = JSON.parse(figure.dataset.ends);
  const places = placeLabels(ends.map((end) => end / 100 * height), LABEL_GAP, 4, height - 4).map((place) => place / height * 100);
  figure.querySelectorAll('.bl-lc-end span').forEach((item, i) => { item.style.top = `${places[i].toFixed(2)}%`; });
  figure.querySelectorAll('.bl-lc-end polyline').forEach((line, i) => line.setAttribute('points', leader(ends[i] * 10, places[i] * 10)));
}

/* ---------------------------------------------------------- sayfaya sığdırma */

/** Altbilgi ile içerik arasında kalan boşluk (px); eksiyse sayfa taşıyordur. */
export function pageGap(sheet) {
  const foot = sheet.querySelector(':scope > .bl-foot');
  const bottom = Math.max(...[...sheet.querySelectorAll(':scope > :not(.bl-foot), .bl-lc')].map((item) => item.getBoundingClientRect().bottom));
  return Math.min(foot.getBoundingClientRect().top, sheet.getBoundingClientRect().bottom) - bottom - Math.max(0, sheet.scrollHeight - sheet.clientHeight);
}

/** Uzun sayfada önce grafik kısalır, yetmezse bölüm araları iki kademe daralır. Yazı küçülmez, içerik atılmaz. */
export function fitPages(doc) {
  for (const sheet of doc.querySelectorAll('.rp-page')) {
    sheet.classList.remove('bl-tight', 'bl-tighter');
    for (const name of ['bl-tight', 'bl-tighter']) if (pageGap(sheet) < 12) sheet.classList.add(name);
  }
  for (const figure of doc.querySelectorAll('.bl-lc')) {
    const { height } = figure.querySelector('.bl-lc-plot').getBoundingClientRect();
    if (height > 0) placeEnds(figure, height);
  }
}

let fontReady = null;
/** Raporun yazı tipi; yüklenmeden basılan PDF yedek yazı tipiyle çıkar. En çok 5 saniye beklenir. */
export const loadReportFont = () => (fontReady ??= Promise.race([
  Promise.all([400, 600, 700].map((weight) => document.fonts.load(`${weight} 10px "Noto Sans"`, 'ağ₺'))).catch(() => {}),
  new Promise((done) => { setTimeout(done, 5000); }),
]));

let shown = null; // ekrandaki rapor
/** Şimdi, yazı tipi inince ve baskı düzenine her geçişte sığdırır (telefonda ölçüler baskıda değişir). */
export function autoFit(doc) {
  if (!shown) globalThis.matchMedia?.('print').addEventListener('change', () => { if (shown.isConnected) fitPages(shown); });
  shown = doc;
  fitPages(doc);
  loadReportFont().then(() => { if (doc.isConnected) fitPages(doc); });
}
