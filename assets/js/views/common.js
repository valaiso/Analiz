/* Görünümlerin paylaştığı küçük bileşenler. */

import { h, isNum } from '../util.js';
import { searchFunds } from '../data.js';

/* Telefonda pozisyon tablolarında yalnızca Varlık, Adet ve Günlük görünür.
   Günlük sütununa dokunmak tüm tablolarda Toplam K/Z'ye geçirir (tekrar dokununca geri).
   Seçim sayfa yeniden çizilse de korunur; sıralama tıklamasından önce yakalanır. */
const phoneQuery = typeof matchMedia === 'function' ? matchMedia('(max-width: 640px)') : null;
if (typeof document !== 'undefined') {
  document.addEventListener('click', (event) => {
    if (!phoneQuery?.matches) return;
    const cell = event.target.closest?.('.pos-table .col-daily, .pos-table .col-total, .pos-tiles .col-daily, .pos-tiles .col-total');
    if (!cell) return;
    event.preventDefault();
    event.stopPropagation();
    document.body.classList.toggle('pos-show-total');
  }, true);
}

/** Üstteki büyük sayı kartı. */
export function kpiCard({ label, value, sub, subClass, valueClass, hint, tone }) {
  return h('div', { class: `card kpi${tone ? ` kpi-${tone}` : ''}` },
    h('div', { class: 'kpi-label', text: label }),
    h('div', { class: `kpi-value ${valueClass || ''}`, text: value }),
    sub != null ? h('div', { class: `kpi-sub ${subClass || ''}`, text: sub }) : null,
    hint ? h('div', { class: 'kpi-hint', text: hint }) : null);
}

export function sectionCard(title, sub, ...children) {
  return h('section', { class: 'card' },
    title ? h('div', { class: 'card-head' },
      h('h2', { text: title }),
      sub ? h('span', { class: 'sub', text: sub }) : null) : null,
    ...children);
}

/**
 * Varlık sınıfı / konu başına sabit renk ve simge. Her bölüm kendi rengini
 * taşır; aynı tür (ör. Fon) panelde ve Dağılım'da aynı renktedir.
 */
export const SECTION_TONES = {
  Fon: { tone: 'blue', icon: '◈' },
  ETF: { tone: 'teal', icon: '◎' },
  Hisse: { tone: 'orange', icon: '▲' },
  Kripto: { tone: 'violet', icon: '₿' },
  Diğer: { tone: 'slate', icon: '•' },
};

/**
 * Renkli başlık bantlı bölüm kartı: simge rozeti, başlık/açıklama ve sağda
 * isteğe bağlı özet rakam (ör. grup toplamı ve portföydeki payı).
 */
// Açılır kartların durumu: panel her dakika yeniden çizilse de açılan kart açık kalır.
const openCards = new Set();

export function toneCard({ tone = 'blue', icon = '•', title, sub, badge, figure, figureSub, collapsible }, ...children) {
  const open = !collapsible || openCards.has(collapsible);
  const body = h('div', { class: 'sec-body', hidden: !open }, ...children);
  const head = h('div', {
    class: `sec-head${collapsible ? ' sec-toggle' : ''}`,
    role: collapsible ? 'button' : null,
    tabindex: collapsible ? '0' : null,
    'aria-expanded': collapsible ? String(open) : null,
  },
  h('span', { class: 'sec-icon', 'aria-hidden': 'true' }, icon),
  h('div', { class: 'sec-title' }, h('h2', { text: title }),
    sub || badge ? h('span', { class: 'sub' }, sub || '', badge || null) : null),
  figure != null ? h('div', { class: 'sec-figure' },
    h('strong', {}, figure), figureSub ? h('span', {}, figureSub) : null) : null,
  collapsible ? h('span', { class: 'sec-caret', 'aria-hidden': 'true' }, '▾') : null);
  const card = h('section', { class: `card sec sec-${tone}${collapsible && !open ? ' sec-closed' : ''}` }, head, body);
  if (collapsible) {
    const toggle = () => {
      const next = body.hidden;
      body.hidden = !next;
      if (next) openCards.add(collapsible); else openCards.delete(collapsible);
      head.setAttribute('aria-expanded', String(next));
      card.classList.toggle('sec-closed', !next);
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
    });
  }
  return card;
}

/** sectionCard ile aynı imza, renkli başlık bandıyla. */
export const tonedSection = (tone, icon, title, sub, ...children) => toneCard({ tone, icon, title, sub }, ...children);

export function emptyState(title, message, actionLabel, onAction) {
  return h('div', { class: 'card empty' },
    h('h3', { text: title }),
    h('p', { text: message }),
    actionLabel ? h('button', { class: 'btn btn-primary', type: 'button', onclick: onAction },
      actionLabel) : null);
}

export const RANGES = [
  { key: '1a', label: '1A', days: 30 },
  { key: '3a', label: '3A', days: 90 },
  { key: '6a', label: '6A', days: 180 },
  { key: '1y', label: '1Y', days: 365 },
  { key: '3y', label: '3Y', days: 1095 },
  { key: 'all', label: 'Tümü', days: 0 },
];

/** Zaman aralığı seçici (segment butonları). */
export function rangeSelector(currentKey, onChange, ranges = RANGES) {
  const seg = h('div', { class: 'seg' });
  for (const r of ranges) {
    seg.append(h('button', {
      type: 'button',
      dataset: { range: r.key },
      title: r.title || '',
      'aria-label': r.title || r.label,
      'aria-pressed': r.key === currentKey ? 'true' : 'false',
      onclick: (event) => {
        seg.querySelectorAll('button').forEach((button) => {
          button.setAttribute('aria-pressed', button.dataset.range === r.key ? 'true' : 'false');
        });
        onChange(r, event);
      },
    }, r.label));
  }
  return seg;
}

/**
 * Fon kodu/adı için otomatik tamamlama.
 * @returns {{wrap: HTMLElement, input: HTMLInputElement, get: ()=>string}}
 */
export function fundPicker({ value = '', placeholder = 'Fon kodu veya adı', onPick } = {}) {
  const input = h('input', {
    type: 'text', value, placeholder, autocomplete: 'off', spellcheck: 'false',
    style: 'width:100%;text-transform:uppercase',
  });
  const list = h('div', { class: 'ac-list', hidden: true });
  const wrap = h('div', { class: 'autocomplete' }, input, list);
  let items = [], cursor = -1;

  const close = () => { list.hidden = true; cursor = -1; };

  const choose = (fund) => {
    input.value = fund.code;
    close();
    onPick?.(fund);
  };

  const render = () => {
    list.replaceChildren();
    if (!items.length) { close(); return; }
    items.forEach((f, i) => {
      list.append(h('div', {
        class: 'ac-item', 'aria-selected': i === cursor ? 'true' : 'false',
        onmousedown: (e) => { e.preventDefault(); choose(f); },
      },
      h('span', { class: 'code-chip', text: f.code }),
      h('span', { class: 'ac-name', text: f.name })));
    });
    list.hidden = false;
  };

  input.addEventListener('input', () => {
    input.value = input.value.toLocaleUpperCase('tr');
    items = searchFunds(input.value, 10);
    cursor = -1;
    render();
  });
  input.addEventListener('focus', () => {
    if (input.value) { items = searchFunds(input.value, 10); render(); }
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); cursor = (cursor + 1) % items.length; render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cursor = (cursor - 1 + items.length) % items.length; render(); }
    else if (e.key === 'Enter') {
      if (cursor >= 0) { e.preventDefault(); choose(items[cursor]); }
      else if (items.length === 1) { e.preventDefault(); choose(items[0]); }
    } else if (e.key === 'Escape') close();
  });

  return { wrap, input, get: () => input.value.trim().toLocaleUpperCase('tr') };
}

/**
 * Basit sıralanabilir tablo oluşturur. onSort: kullanıcı sıralamayı değiştirince { key, dir } ile çağrılır.
 * limit: bütün satırlar sıralandıktan sonra gösterilecek satır sayısı (rows önceden kesilirse sıralama eksik kalır).
 */
export function sortableTable({ columns, rows, initialSort, onSort, rowKey, onRowClick, limit = Infinity }) {
  let sortKey = initialSort?.key ?? columns[0].key;
  let sortDir = initialSort?.dir ?? 'desc';

  const table = h('table');
  const thead = h('thead');
  const tbody = h('tbody');
  table.append(thead, tbody);

  const renderHead = () => {
    thead.replaceChildren(h('tr', {}, columns.map((c) => h('th', {
      class: [c.sortable === false ? '' : 'sortable', c.className || ''].join(' ').trim() || null,
      style: c.align ? `text-align:${c.align}` : null,
      title: c.title || null,
      onclick: c.sortable === false ? null : () => {
        if (sortKey === c.key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
        else { sortKey = c.key; sortDir = c.defaultDir || 'desc'; }
        onSort?.({ key: sortKey, dir: sortDir });
        renderHead(); renderBody();
      },
    }, c.label + (sortKey === c.key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '')))));
  };

  const renderBody = () => {
    const col = columns.find((c) => c.key === sortKey);
    const sorted = rows.slice().sort((a, b) => {
      const va = col?.sortValue ? col.sortValue(a) : a[sortKey];
      const vb = col?.sortValue ? col.sortValue(b) : b[sortKey];
      const na = isNum(va), nb = isNum(vb);
      if (na && nb) return sortDir === 'asc' ? va - vb : vb - va;
      if (na !== nb) return na ? -1 : 1;                       // sayısal olmayanlar sona
      const sa = String(va ?? ''), sb = String(vb ?? '');
      return sortDir === 'asc' ? sa.localeCompare(sb, 'tr') : sb.localeCompare(sa, 'tr');
    });
    tbody.replaceChildren(...sorted.slice(0, limit).map((row) => {
      const tr = h('tr', {
        class: onRowClick ? 'row-link' : null,
        dataset: rowKey ? { key: rowKey(row) } : undefined,
        onclick: onRowClick ? (e) => {
          if (e.target.closest('button')) return;
          onRowClick(row);
        } : null,
      }, columns.map((c) => {
        const cell = c.render ? c.render(row) : row[c.key];
        return h('td', {
          class: [c.cellClass ? c.cellClass(row) : '', c.className || ''].join(' ').trim() || null,
          style: c.align ? `text-align:${c.align}` : null,
        }, cell instanceof Node ? cell : String(cell ?? '—'));
      }));
      return tr;
    }));
  };

  renderHead();
  renderBody();
  return { element: h('div', { class: 'table-wrap' }, table), refresh: renderBody };
}

/**
 * Sayfalı tablo: sayfa başına 10 satır, altta aralık ve Önceki / Sonraki düğmeleri.
 * memory: açık sayfa numarası burada tutulur; ekran yeniden çizilince korunması için remember() ile verilir.
 */
export function paginatedRows(items, renderTable, itemLabel = 'işlem', memory = { page: 0 }) {
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const content = h('div', { class: 'stack', style: 'gap:10px' });
  const render = () => {
    const page = Math.max(0, Math.min(memory.page, pageCount - 1));
    memory.page = page;
    const start = page * pageSize;
    const visible = items.slice(start, start + pageSize);
    const range = items.length ? `${start + 1}–${start + visible.length} / ${items.length} ${itemLabel}` : `0 ${itemLabel}`;
    const controls = h('div', { class: 'pagination' },
      h('span', { class: 'dim', text: range }),
      pageCount > 1 ? h('div', { class: 'pagination-controls' },
        h('button', {
          class: 'btn btn-sm', type: 'button', disabled: page === 0,
          'aria-label': 'Önceki sayfa', onclick: () => { memory.page -= 1; render(); },
        }, '‹ Önceki'),
        h('span', { class: 'dim', 'aria-live': 'polite' }, `Sayfa ${page + 1} / ${pageCount}`),
        h('button', {
          class: 'btn btn-sm', type: 'button', disabled: page >= pageCount - 1,
          'aria-label': 'Sonraki sayfa', onclick: () => { memory.page += 1; render(); },
        }, 'Sonraki ›')) : null);
    content.replaceChildren(renderTable(visible), controls);
  };
  render();
  return content;
}
