/* Bağımlılıksız SVG grafik motoru: çizgi, halka, çubuk ve ısı haritası.

   Grafikler kapsayıcının genişliğine göre yeniden çizilir; renkler CSS
   değişkenlerinden geldiği için tema değişince otomatik uyum sağlar. */

import { h, isNum, onResize, fmtDateShort, colorAt } from './util.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    el.setAttribute(k, v);
  }
  return el;
}

/** Okunabilir eksen adımları üretir (1, 2, 2.5, 5, 10 katları). */
function niceTicks(min, max, count = 5) {
  if (!isNum(min) || !isNum(max)) return [];
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm >= 7.5 ? 10 : norm >= 3.5 ? 5 : norm >= 1.5 ? 2 : 1) * mag;
  const first = Math.ceil(min / step) * step;
  const ticks = [];
  for (let v = first; v <= max + step * 0.001; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

/* --------------------------------------------------------------- çizgi grafik */

/**
 * Çizgi uçlarındaki yazıların yerleri: her yazı kendi noktasının hizasında durur, sıkışanlar birbirinden `gap` kadar
 * açılır ve hepsi `low`–`high` arasında kalır. Dönen dizi `points` ile aynı sıradadır.
 */
export function spreadLabels(points, gap, low, high) {
  const order = points.map((at, index) => ({ at, index })).sort((a, b) => a.at - b.at || a.index - b.index);
  // sum: kümedeki her yazının, kümenin ilk satırına göre istediği yer. Ortalaması kümenin en uygun yeridir.
  const place = (block) => Math.max(low, Math.min(high - (block.items.length - 1) * gap, block.sum / block.items.length));
  const blocks = [];
  for (const item of order) {
    let block = { items: [item], sum: item.at };
    while (blocks.length && place(blocks.at(-1)) + blocks.at(-1).items.length * gap > place(block)) {
      const above = blocks.pop();
      block = { items: [...above.items, ...block.items], sum: above.sum + block.sum - block.items.length * above.items.length * gap };
    }
    blocks.push(block);
  }
  const out = [];
  for (const block of blocks) block.items.forEach((item, row) => { out[item.index] = place(block) + row * gap; });
  return out;
}

/**
 * @param {HTMLElement} container
 * @param {object} cfg
 *   dates: string[]  - x ekseni (ISO)
 *   series: [{ name, values:number[], color, dashed, fill, width, opacity, strong }]  (sonraki seri öncekinin üstüne çizilir)
 *   height: px ya da (genişlik)=>px, yFormat: (v)=>string, valueFormat: (v)=>string
 *   baseline: y ekseninde vurgulanacak değer (örn. 100 veya 0)
 *   endLabels: alttaki liste yerine her çizginin ucuna adı ve son değeri yazılır (`strong` olanlar belirgin)
 */
export function lineChart(container, cfg) {
  const draw = () => renderLine(container, cfg);
  container.classList.add('chart');
  draw();
  onResize(container, draw);
  return draw;
}

function renderLine(container, cfg) {
  const {
    dates = [], series = [], yFormat = (v) => String(Math.round(v)),
    valueFormat, baseline = null, legend = true, endLabels = false,
    xFormat = (date) => `${date.slice(5, 7)}/${date.slice(0, 4)}`,
  } = cfg;

  const width = Math.max(container.clientWidth || 640, 260);
  const height = typeof cfg.height === 'function' ? cfg.height(width) : cfg.height ?? 260;
  const fmtVal = valueFormat || yFormat;

  const active = series.filter((s) => s.values?.some(isNum));
  container.replaceChildren();
  if (!dates.length || !active.length) {
    container.append(h('p', { class: 'dim', style: 'padding:24px 0;text-align:center' },
      'Grafik için yeterli veri yok.'));
    return;
  }

  let min = Infinity, max = -Infinity;
  for (const s of active) {
    for (const v of s.values) {
      if (!isNum(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (isNum(baseline)) { min = Math.min(min, baseline); max = Math.max(max, baseline); }
  if (min === max) { min -= 1; max += 1; }
  const padY = (max - min) * 0.06;
  min -= padY; max += padY;

  const ticks = niceTicks(min, max, 5);
  const endSize = width < 480 ? 11 : 12.5;
  const ends = endLabels ? active.map((s) => {
    const last = s.values.findLastIndex(isNum);
    return { s, last, text: `${s.name} ${fmtVal(s.values[last], s)}` };
  }) : [];
  const widest = (texts, size) => Math.max(0, ...texts.map((text) => text.length)) * size * .58;
  const pad = {
    top: 12, bottom: 26,
    left: endLabels ? widest(ticks.map(yFormat), 12) + 12 : 58,
    right: endLabels ? widest(ends.map((end) => end.text), endSize) + 18 : 12,
  };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const n = dates.length;
  const x = (i) => pad.left + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v) => pad.top + plotH - ((v - min) / (max - min)) * plotH;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`, width: '100%', height,
    preserveAspectRatio: 'none', role: 'img',
  });

  // Yatay ızgara + y etiketleri
  for (const tick of ticks) {
    const yy = y(tick);
    svg.append(svgEl('line', {
      x1: pad.left, x2: width - pad.right, y1: yy, y2: yy,
      stroke: 'var(--border)', 'stroke-width': 1,
    }));
    const label = svgEl('text', {
      x: pad.left - 8, y: yy + 4, 'text-anchor': 'end',
      fill: 'var(--text-dim)', 'font-size': 12,
    });
    label.textContent = yFormat(tick);
    svg.append(label);
  }

  if (isNum(baseline)) {
    svg.append(svgEl('line', {
      x1: pad.left, x2: width - pad.right, y1: y(baseline), y2: y(baseline),
      stroke: 'var(--text-dim)', 'stroke-width': 1, 'stroke-dasharray': '3 3', opacity: .7,
    }));
  }

  // x etiketleri
  // Az noktalı seride aynı tarih birden çok kez yazılıp üst üste binmesin.
  const labelCount = Math.min(n, Math.max(2, Math.min(6, Math.floor(plotW / 90))));
  const labelIndexes = labelCount === 1 ? [0]
    : [...new Set(Array.from({ length: labelCount }, (_, k) => Math.round((k / (labelCount - 1)) * (n - 1))))];
  for (const [k, i] of labelIndexes.entries()) {
    const t = svgEl('text', {
      x: x(i), y: height - 7,
      'text-anchor': n === 1 ? 'middle' : k === 0 ? 'start' : k === labelIndexes.length - 1 ? 'end' : 'middle',
      fill: 'var(--text-dim)', 'font-size': 12,
    });
    t.textContent = xFormat(dates[i]);
    svg.append(t);
  }

  // Seriler
  active.forEach((s) => {
    let d = '', open = false;
    const pts = [];
    s.values.forEach((v, i) => {
      if (!isNum(v)) { open = false; return; }
      const px = x(i), py = y(v);
      d += `${open ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`;
      pts.push([px, py]);
      open = true;
    });
    if (s.fill && pts.length > 1) {
      const area = `${d}L${pts[pts.length - 1][0].toFixed(1)} ${(pad.top + plotH).toFixed(1)}`
        + `L${pts[0][0].toFixed(1)} ${(pad.top + plotH).toFixed(1)}Z`;
      svg.append(svgEl('path', { d: area, fill: s.color, opacity: .1 }));
    }
    svg.append(svgEl('path', {
      d, fill: 'none', stroke: s.color, 'stroke-width': s.width || 2,
      'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      'stroke-dasharray': s.dashArray || (s.dashed ? '5 4' : null),
      // Vurgulanan çizginin yanında diğerleri soluk çizilebilir (ör. Kıyaslama).
      'stroke-opacity': isNum(s.opacity) ? s.opacity : null,
    }));
  });

  // Çizgi uçları: nokta, ad ve son değer. Sıkıştığı için kayan yazı noktasına ince bir çizgiyle bağlanır.
  const labelY = spreadLabels(ends.map((end) => y(end.s.values[end.last])), endSize + 5, pad.top, pad.top + plotH);
  ends.forEach(({ s, last, text }, k) => {
    const px = x(last), py = y(s.values[last]), edge = width - pad.right;
    if (Math.abs(labelY[k] - py) > 5) {
      svg.append(svgEl('path', { d: `M${px} ${py}L${edge + 12} ${labelY[k]}`, stroke: s.color, 'stroke-width': 1, opacity: .45 }));
    }
    svg.append(svgEl('circle', { cx: px, cy: py, r: s.strong ? 4.5 : 3, fill: s.color }));
    const label = svgEl('text', {
      x: edge + 14, y: labelY[k] + 4, 'font-size': endSize, 'font-weight': s.strong ? 650 : 450,
      fill: s.strong ? 'var(--text)' : 'var(--text-dim)',
    });
    label.textContent = text;
    svg.append(label);
  });

  // İmleç
  const cursor = svgEl('line', {
    y1: pad.top, y2: pad.top + plotH, stroke: 'var(--text-dim)',
    'stroke-width': 1, opacity: 0,
  });
  svg.append(cursor);
  const dots = active.map((s) => {
    const c = svgEl('circle', { r: 3.5, fill: s.color, stroke: 'var(--surface)', 'stroke-width': 1.5, opacity: 0 });
    svg.append(c);
    return c;
  });

  container.append(svg);
  const tip = h('div', { class: 'tooltip', style: 'opacity:0' });
  container.append(tip);

  // Uçları yazılı grafikte kutunun satırları da yüksekten alçağa dizilir: çizgilerin o günkü sırası.
  const rowOrder = (i) => {
    const keys = active.map((_, k) => k);
    return endLabels ? keys.sort((a, b) => (active[b].values[i] ?? -Infinity) - (active[a].values[i] ?? -Infinity)) : keys;
  };
  const move = (evt) => {
    const rect = svg.getBoundingClientRect();
    const clientX = evt.touches ? evt.touches[0].clientX : evt.clientX;
    const rel = ((clientX - rect.left) / rect.width) * width;
    let i = Math.round(((rel - pad.left) / plotW) * (n - 1));
    i = Math.max(0, Math.min(n - 1, i));
    const px = x(i);
    cursor.setAttribute('x1', px);
    cursor.setAttribute('x2', px);
    cursor.setAttribute('opacity', .45);

    const rows = [];
    rowOrder(i).forEach((k) => {
      const s = active[k], v = s.values[i];
      if (isNum(v)) {
        dots[k].setAttribute('cx', px);
        dots[k].setAttribute('cy', y(v));
        dots[k].setAttribute('opacity', 1);
        rows.push(`<div class="t-row"><span><span class="sw" style="background:${s.color}"></span>${s.name}</span><b>${fmtVal(v, s)}</b></div>`);
      } else {
        dots[k].setAttribute('opacity', 0);
      }
    });
    tip.innerHTML = `<div class="t-date">${fmtDateShort(dates[i])} ${dates[i].slice(0, 4)}</div>${rows.join('')}`;
    tip.style.opacity = 1;
    const leftPx = (px / width) * rect.width;
    tip.style.left = `${Math.max(70, Math.min(rect.width - 70, leftPx))}px`;
    tip.style.top = `${Math.max(46, pad.top + plotH * 0.35)}px`;
  };
  const leave = () => {
    cursor.setAttribute('opacity', 0);
    dots.forEach((d) => d.setAttribute('opacity', 0));
    tip.style.opacity = 0;
  };
  svg.addEventListener('mousemove', move);
  svg.addEventListener('mouseleave', leave);
  svg.addEventListener('touchstart', move, { passive: true });
  svg.addEventListener('touchmove', move, { passive: true });
  svg.addEventListener('touchend', leave);

  if (legend && !endLabels && active.length > 1) {
    container.append(h('div', { class: 'chart-legend' },
      active.map((s) => h('span', { class: 'item' },
        h('span', {
          class: 'swatch',
          style: `width:18px;height:3px;border-radius:2px;background:${s.dashArray
            ? `repeating-linear-gradient(to right,${s.color} 0 5px,transparent 5px 8px)`
            : s.dashed ? `repeating-linear-gradient(to right,${s.color} 0 5px,transparent 5px 8px)` : s.color}`,
        }),
        s.name))));
  }
}

/* ---------------------------------------------------------------- halka grafik */

/**
 * @param {object} cfg items:[{label, value, color}], centerTop, centerBottom
 */
export function donutChart(container, cfg) {
  const draw = () => renderDonut(container, cfg);
  container.classList.add('chart');
  draw();
  onResize(container, draw);
  return draw;
}

function renderDonut(container, cfg) {
  const { items = [], size = 200, thickness = 26, centerTop, centerBottom } = cfg;
  container.replaceChildren();
  const data = items.filter((it) => isNum(it.value) && it.value > 0);
  const total = data.reduce((s, it) => s + it.value, 0);
  if (!data.length || total <= 0) {
    container.append(h('p', { class: 'dim', style: 'padding:20px 0;text-align:center' }, 'Veri yok.'));
    return;
  }

  const r = size / 2 - thickness / 2 - 2;
  const cx = size / 2, cy = size / 2;
  const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, width: '100%' });

  let angle = -Math.PI / 2;
  data.forEach((it) => {
    const sweep = (it.value / total) * Math.PI * 2;
    const end = angle + sweep;
    const large = sweep > Math.PI ? 1 : 0;
    const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
    const x2 = cx + r * Math.cos(end), y2 = cy + r * Math.sin(end);
    // Tam daire tek yayla çizilemez; iki yarıya böl.
    const path = sweep >= Math.PI * 2 - 1e-6
      ? `M${cx - r} ${cy}A${r} ${r} 0 1 1 ${cx + r} ${cy}A${r} ${r} 0 1 1 ${cx - r} ${cy}`
      : `M${x1} ${y1}A${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
    const arc = svgEl('path', {
      d: path, fill: 'none', stroke: it.color, 'stroke-width': thickness,
    });
    const separator = svgEl('path', {
      d: path, fill: 'none', stroke: 'var(--surface)', 'stroke-width': thickness + 3,
    });
    const title = svgEl('title');
    title.textContent = `${it.label}: %${((it.value / total) * 100).toFixed(1).replace('.', ',')}`;
    arc.append(title);
    svg.append(separator);
    svg.append(arc);
    angle = end;
  });

  if (centerTop != null) {
    const t = svgEl('text', {
      x: cx, y: cy - (centerBottom != null ? 2 : -5), 'text-anchor': 'middle',
      fill: 'var(--text)', 'font-size': 17, 'font-weight': 700,
    });
    t.textContent = centerTop;
    svg.append(t);
  }
  if (centerBottom != null) {
    const t = svgEl('text', {
      x: cx, y: cy + 17, 'text-anchor': 'middle', fill: 'var(--text-dim)', 'font-size': 12,
    });
    t.textContent = centerBottom;
    svg.append(t);
  }
  container.append(svg);
}

/** Halka grafik + yanında yüzdeli açıklama listesi üretir. */
export function donutWithLegend(items, { centerTop, centerBottom, format } = {}) {
  const coloredItems = items.map((item, index) => ({ ...item, color: item.color || colorAt(index) }));
  const total = coloredItems.reduce((s, it) => s + (it.value > 0 ? it.value : 0), 0);
  const chart = h('div', { class: 'chart' });
  const wrap = h('div', { class: 'donut-wrap' },
    chart,
    h('div', { class: 'donut-legend' },
      coloredItems.slice(0, 12).map((it) => h('div', { class: 'row' },
        h('span', { class: 'swatch', style: `background:${it.color};width:10px;height:10px;border-radius:3px` }),
        h('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, it.label),
        h('span', { class: 'val' },
          format ? format(it.value) : `%${((it.value / total) * 100).toFixed(1).replace('.', ',')}`)))));
  donutChart(chart, { items: coloredItems, centerTop, centerBottom });
  return wrap;
}

/* ---------------------------------------------------------------- çubuk grafik */

/** Yatay çubuk grafik; pozitif/negatif değerleri sıfır ekseninin iki yanına çizer. */
export function barChart(container, cfg) {
  const draw = () => renderBars(container, cfg);
  container.classList.add('chart');
  draw();
  onResize(container, draw);
  return draw;
}

function renderBars(container, cfg) {
  const { items = [], format = (v) => String(v), rowHeight = 26, labelWidth = 74 } = cfg;
  container.replaceChildren();
  if (!items.length) {
    container.append(h('p', { class: 'dim', style: 'padding:20px 0;text-align:center' }, 'Veri yok.'));
    return;
  }
  // Çok geniş kartlarda grafiği sınırlı tut; tüm alanı kaplayan çubuk yerine
  // değerleri çubuğun hemen yanında göster.
  const width = Math.min(Math.max(container.clientWidth || 520, 260), 620);
  const height = items.length * rowHeight + 8;
  const maxAbs = Math.max(...items.map((it) => Math.abs(it.value) || 0), 1e-9);
  const hasNegative = items.some((it) => it.value < 0);
  const plotLeft = labelWidth;
  const usable = Math.max(80, width - labelWidth - 110);
  const maxBar = usable * (hasNegative ? 0.28 : 0.42);
  const zeroX = hasNegative ? plotLeft + maxBar : plotLeft;
  const scale = maxBar / maxAbs;
  const valueX = plotLeft + maxBar * (hasNegative ? 2 : 1) + 10;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${width} ${height}`, width: '100%', height,
    style: 'max-width:620px',
  });

  items.forEach((it, i) => {
    const yTop = i * rowHeight + 4;
    const value = isNum(it.value) ? it.value : 0;
    const len = Math.abs(value) * scale;
    const x0 = value >= 0 ? zeroX : zeroX - len;

    svg.append(svgEl('rect', {
      x: x0, y: yTop, width: Math.max(len, 1.5), height: rowHeight - 11,
      rx: 3, fill: it.color || (value >= 0 ? 'var(--up)' : 'var(--down)'),
      opacity: .9,
    }));

    const label = svgEl('text', {
      x: plotLeft - 8, y: yTop + rowHeight / 2 - 1, 'text-anchor': 'end',
      fill: 'var(--text)', 'font-size': 12, 'font-weight': 600,
    });
    label.textContent = it.label;
    svg.append(label);

    const val = svgEl('text', {
      x: valueX, y: yTop + rowHeight / 2 - 1,
      'text-anchor': 'start', fill: 'var(--text-dim)', 'font-size': 12,
    });
    val.textContent = format(value);
    svg.append(val);
  });

  if (hasNegative) {
    svg.append(svgEl('line', {
      x1: zeroX, x2: zeroX, y1: 0, y2: height,
      stroke: 'var(--border)', 'stroke-width': 1,
    }));
  }
  container.append(svg);
}
/* -------------------------------------------------------------- ısı haritası */

/** Korelasyon matrisi tablosu (-1 kırmızı, +1 yeşil). */
export function correlationTable(labels, matrix) {
  const color = (v) => {
    if (!isNum(v)) return 'transparent';
    const a = Math.min(Math.abs(v), 1) * 0.75;
    return v >= 0
      ? `color-mix(in srgb, var(--up) ${a * 100}%, transparent)`
      : `color-mix(in srgb, var(--down) ${a * 100}%, transparent)`;
  };
  const head = h('tr', {}, h('th', {}, ''), labels.map((l) => h('th', { style: 'text-align:center' }, l)));
  const rows = labels.map((rowLabel, i) => h('tr', {},
    h('td', { style: 'font-weight:600' }, rowLabel),
    labels.map((_, j) => h('td', {
      class: 'heat-cell',
      style: `background:${color(matrix[i][j])};text-align:center`,
    }, isNum(matrix[i][j]) ? matrix[i][j].toFixed(2) : '—'))));
  return h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, head), h('tbody', {}, rows)));
}

/* ------------------------------------------------------- aylık getiri tablosu */

const AY_KISA = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz',
  'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];

/**
 * Yıl × ay getiri tablosu; hücreler kazanç/kayba göre renklenir.
 * @param {{year:number, month:number, ret:number}[]} aylik
 */
export function monthlyReturnTable(aylik, yillik = []) {
  const enBuyuk = Math.max(...aylik.map((a) => Math.abs(a.ret)), 1);
  const renk = (v) => {
    if (!isNum(v)) return 'transparent';
    const yogunluk = Math.min(Math.abs(v) / enBuyuk, 1) * 0.7;
    return v >= 0
      ? `color-mix(in srgb, var(--up) ${yogunluk * 100}%, transparent)`
      : `color-mix(in srgb, var(--down) ${yogunluk * 100}%, transparent)`;
  };

  const yilToplam = new Map(yillik.map((y) => [y.year, y.ret]));

  const bicim = (v) => (isNum(v)
    ? `${v < 0 ? '-' : ''}%${Math.abs(v).toFixed(1).replace('.', ',')}` : '');

  const monthMap = new Map(aylik.map((item) => [`${item.year}-${item.month}`, item.ret]));
  const years = [...new Set(aylik.map((item) => item.year))].sort((a, b) => b - a);
  return h('div', { class: 'table-wrap', style: 'overflow-x:auto' }, h('table', {},
    h('thead', {}, h('tr', {},
      h('th', { style: 'text-align:left' }, 'Yıl'),
      ...AY_KISA.map((month) => h('th', { style: 'text-align:right' }, month)),
      h('th', { style: 'text-align:right' }, 'Yıl toplamı'))),
    h('tbody', {}, years.map((year) => h('tr', {},
      h('td', { style: 'font-weight:600' }, String(year)),
      ...AY_KISA.map((month, index) => {
        const value = monthMap.get(`${year}-${index + 1}`);
        return h('td', {
          class: 'heat-cell',
          style: `background:${renk(value)};text-align:right;min-width:58px`,
          title: `${month} ${year}: ${bicim(value) || 'veri yok'}`,
        }, bicim(value) || '·');
      }),
      h('td', {
        class: 'heat-cell',
        style: `background:${renk(yilToplam.get(year))};text-align:right;font-weight:600`,
      }, bicim(yilToplam.get(year)) || '·'))))));
}

/* ------------------------------------------------------ yığılmış alan grafiği */

/**
 * Zaman içinde yüzde dağılımı (ağırlık kayması).
 * @param {object} cfg dates:string[], codes:string[], rows:[{date, shares:{}}]
 */
export function stackedAreaChart(container, cfg) {
  const draw = () => renderStacked(container, cfg);
  container.classList.add('chart');
  draw();
  onResize(container, draw);
  return draw;
}

function renderStacked(container, cfg) {
  const { rows = [], codes = [], height = 240 } = cfg;
  container.replaceChildren();
  if (!rows.length || !codes.length) {
    container.append(h('p', { class: 'dim', style: 'padding:24px 0;text-align:center' },
      'Grafik için yeterli veri yok.'));
    return;
  }
  const width = Math.max(container.clientWidth || 640, 260);
  const pad = { top: 8, right: 8, bottom: 24, left: 38 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const n = rows.length;
  const x = (i) => pad.left + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (pct) => pad.top + plotH - (pct / 100) * plotH;

  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', height });

  for (const tick of [0, 25, 50, 75, 100]) {
    svg.append(svgEl('line', {
      x1: pad.left, x2: width - pad.right, y1: y(tick), y2: y(tick),
      stroke: 'var(--border)', 'stroke-width': 1,
    }));
    const t = svgEl('text', { x: pad.left - 6, y: y(tick) + 4, 'text-anchor': 'end',
      fill: 'var(--text-dim)', 'font-size': 12 });
    t.textContent = `%${tick}`;
    svg.append(t);
  }

  // Her seri, altındakilerin üstüne yığılır.
  const taban = new Array(n).fill(0);
  codes.forEach((kod, k) => {
    const ust = rows.map((r, i) => taban[i] + (r.shares[kod] || 0));
    let d = `M${x(0)} ${y(taban[0])}`;
    for (let i = 1; i < n; i++) d += `L${x(i)} ${y(taban[i])}`;
    for (let i = n - 1; i >= 0; i--) d += `L${x(i)} ${y(ust[i])}`;
    d += 'Z';
    const path = svgEl('path', { d, fill: colorAt(k), opacity: .85 });
    const title = svgEl('title');
    title.textContent = kod;
    path.append(title);
    svg.append(path);
    for (let i = 0; i < n; i++) taban[i] = ust[i];
  });

  const etiketSayisi = Math.max(2, Math.min(5, Math.floor(plotW / 100)));
  for (let k = 0; k < etiketSayisi; k++) {
    const i = Math.round((k / (etiketSayisi - 1)) * (n - 1));
    const t = svgEl('text', {
      x: x(i), y: height - 6,
      'text-anchor': k === 0 ? 'start' : k === etiketSayisi - 1 ? 'end' : 'middle',
      fill: 'var(--text-dim)', 'font-size': 12,
    });
    t.textContent = fmtDateShort(rows[i].date);
    svg.append(t);
  }

  container.append(svg);
  container.append(h('div', { class: 'chart-legend' },
    codes.map((kod, k) => h('span', { class: 'item' },
      h('span', { class: 'swatch', style: `background:${colorAt(k)}` }), kod))));
}

/* ------------------------------------------------------------ dağılım grafiği */

/**
 * Nokta adlarının yeri: her ad noktasının sağ üstüne yazılır; başka bir adın üstüne binecek ya da `right`ı aşacaksa
 * soluna, sonra altına ve üstüne kayar. points: [{ x, y, text }] → [{ x, y, anchor }], y yazının taban çizgisidir.
 */
export function placeNames(points, { right, top, bottom, charWidth = 8.6, line = 14 }) {
  const taken = [];
  return points.map(({ x, y, text }) => {
    const width = text.length * charWidth;
    const spots = [];
    // Önce noktanın hemen üstü ve altı, sonra birer satır uzağı.
    for (const dy of points.flatMap((_, row) => [-7 - row * line, 16 + row * line, -7 - (row + 0.5) * line, 16 + (row + 0.5) * line])) {
      for (const side of [1, -1]) {
        const left = side > 0 ? x + 9 : x - 9 - width;
        spots.push({ x: x + side * 9, y: y + dy, anchor: side > 0 ? 'start' : 'end', left, right: left + width });
      }
    }
    const inside = spots.filter((spot) => spot.left >= 0 && spot.right <= right && spot.y - line + 3 >= top && spot.y <= bottom);
    const free = inside.find((spot) => !taken.some((other) => spot.left < other.right && other.left < spot.right
      && Math.abs(spot.y - other.y) < line));
    const spot = free || inside[0] || spots[0];
    taken.push(spot);
    return { x: spot.x, y: spot.y, anchor: spot.anchor };
  });
}

/**
 * Risk-getiri dağılımı: x oynaklık, y getiri.
 * @param {object} cfg points:[{x,y,label,highlight}], xLabel, yLabel
 */
export function scatterChart(container, cfg) {
  const draw = () => renderScatter(container, cfg);
  container.classList.add('chart');
  draw();
  onResize(container, draw);
  return draw;
}

function renderScatter(container, cfg) {
  const {
    points = [], height = 340, xLabel = '', yLabel = '', onPick, robust = false,
    xQuantiles = [.01, .99], yQuantiles = [.01, .99], yMinLimit = null, yMaxLimit = null,
  } = cfg;
  container.replaceChildren();
  const veri = points.filter((p) => isNum(p.x) && isNum(p.y));
  if (!veri.length) {
    container.append(h('p', { class: 'dim', style: 'padding:24px 0;text-align:center' },
      'Grafik için yeterli veri yok.'));
    return;
  }
  const width = Math.max(container.clientWidth || 640, 280);
  const pad = { top: 12, right: 14, bottom: 40, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const xs = veri.map((p) => p.x), ys = veri.map((p) => p.y);
  const quantile = (values, q) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) * q)];
  };
  let xMin = robust ? quantile(xs, xQuantiles[0]) : Math.min(...xs);
  let xMax = robust ? quantile(xs, xQuantiles[1]) : Math.max(...xs);
  let yMin = yMinLimit !== null ? yMinLimit : robust ? quantile(ys, yQuantiles[0]) : Math.min(...ys);
  let yMax = yMaxLimit !== null ? yMaxLimit : robust ? quantile(ys, yQuantiles[1]) : Math.max(...ys);
  const hiddenBelowCount = yMinLimit !== null
    ? veri.filter((point) => point.y < yMinLimit).length : 0;
  const hiddenAboveCount = yMaxLimit !== null
    ? veri.filter((point) => point.y > yMaxLimit).length : 0;
  const plottedPoints = veri.filter((point) => (yMinLimit === null || point.y >= yMinLimit)
    && (yMaxLimit === null || point.y <= yMaxLimit));
  const clippedCount = plottedPoints.filter((point) => point.x < xMin || point.x > xMax
    || point.y < yMin || point.y > yMax).length;
  const xPad = (xMax - xMin) * 0.05 || 1;
  const yPad = yMinLimit !== null && yMaxLimit !== null ? 0 : (yMax - yMin) * 0.05 || 1;
  xMin -= xPad; xMax += xPad; yMin -= yPad; yMax += yPad;
  const X = (v) => pad.left + ((Math.max(xMin, Math.min(xMax, v)) - xMin) / (xMax - xMin)) * plotW;
  const Y = (v) => pad.top + plotH - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * plotH;

  const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, width: '100%', height });

  for (const t of niceTicks(yMin, yMax, 5)) {
    svg.append(svgEl('line', { x1: pad.left, x2: width - pad.right, y1: Y(t), y2: Y(t),
      stroke: 'var(--border)', 'stroke-width': 1 }));
    const el = svgEl('text', { x: pad.left - 7, y: Y(t) + 4, 'text-anchor': 'end',
      fill: 'var(--text-dim)', 'font-size': 12 });
    el.textContent = `%${Math.round(t)}`;
    svg.append(el);
  }
  for (const t of niceTicks(xMin, xMax, 5)) {
    const el = svgEl('text', { x: X(t), y: height - 22, 'text-anchor': 'middle',
      fill: 'var(--text-dim)', 'font-size': 12 });
    el.textContent = `%${Math.round(t)}`;
    svg.append(el);
  }
  // Sıfır getiri çizgisi
  if (yMin < 0 && yMax > 0) {
    svg.append(svgEl('line', { x1: pad.left, x2: width - pad.right, y1: Y(0), y2: Y(0),
      stroke: 'var(--text-dim)', 'stroke-width': 1, 'stroke-dasharray': '3 3', opacity: .6 }));
  }

  const eksenX = svgEl('text', { x: pad.left + plotW / 2, y: height - 5,
    'text-anchor': 'middle', fill: 'var(--text-dim)', 'font-size': 12 });
  eksenX.textContent = xLabel;
  svg.append(eksenX);
  const eksenY = svgEl('text', { x: 12, y: pad.top + plotH / 2, 'text-anchor': 'middle',
    fill: 'var(--text-dim)', 'font-size': 12,
    transform: `rotate(-90 12 ${pad.top + plotH / 2})` });
  eksenY.textContent = yLabel;
  svg.append(eksenY);

  // Önce sıradan noktalar, sonra vurgulananlar (üstte kalsın).
  for (const p of [...plottedPoints].sort((a, b) => Number(!!a.highlight) - Number(!!b.highlight))) {
    const c = svgEl('circle', {
      cx: X(p.x), cy: Y(p.y), r: p.highlight ? 6 : 3,
      fill: p.highlight ? 'var(--accent)' : 'var(--text-dim)',
      opacity: p.highlight ? 1 : .32,
      stroke: p.highlight ? 'var(--surface)' : 'none',
      'stroke-width': p.highlight ? 2 : 0,
      style: onPick ? 'cursor:pointer' : null,
    });
    const t = svgEl('title');
    t.textContent = `${p.label}: ${yLabel} %${p.y.toFixed(1)} · ${xLabel} %${p.x.toFixed(1)}`;
    c.append(t);
    if (onPick) c.addEventListener('click', () => onPick(p));
    svg.append(c);
  }
  // Adlar en üstte ve birbirinden ayrı: aynı yerdeki fonların (para piyasası) adları üst üste binmez.
  const named = plottedPoints.filter((p) => p.highlight);
  placeNames(named.map((p) => ({ x: X(p.x), y: Y(p.y), text: p.label })), { right: width, top: 0, bottom: pad.top + plotH })
    .forEach((spot, k) => {
      const et = svgEl('text', { x: spot.x, y: spot.y, 'text-anchor': spot.anchor, fill: 'var(--text)', 'font-size': 12, 'font-weight': 650 });
      et.textContent = named[k].label;
      svg.append(et);
    });
  container.append(svg);
  if (hiddenBelowCount || hiddenAboveCount || clippedCount) container.append(h('p', { class: 'dim', style: 'margin:4px 0 0;font-size:.75rem' },
    [hiddenBelowCount ? `%${yMinLimit} altındaki ${hiddenBelowCount} fon gösterilmiyor` : '',
      hiddenAboveCount ? `%${yMaxLimit} üzerindeki ${hiddenAboveCount} fon gösterilmiyor` : '',
      clippedCount ? `${clippedCount} uç değer grafiğin kenarında gösteriliyor; üzerine gelerek gerçek değerini görebilirsin` : '']
      .filter(Boolean).join(' · ') + '.'));
}

export { colorAt };
