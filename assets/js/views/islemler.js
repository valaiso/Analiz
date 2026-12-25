/* İşlemler: alım/satım kayıtlarını ekleme, düzenleme ve silme. */

import {
  h, tl, money, units as fmtUnits, fmtDate, toast, confirmDialog, isNum, openModal,
} from '../util.js';
import {
  DB, priceOnDate, lastDate, indexForDate,
} from '../data.js';
import {
  transactions, addTransaction, updateTransaction, removeTransaction, trackingStart, afterTrackingStart,
} from '../store.js';
import { currentMidasPositions } from '../asset-groups.js';
import { assetLogo } from '../logos.js';
import { isAtlas } from '../theme.js';
import { remember } from '../screen-memory.js';
import { fundPicker, tonedSection, paginatedRows } from './common.js';
import { dividendSection, bondSection, cashSection } from './islemler-kayitlar.js';
import { midasSection } from './islemler-midas.js';

/** Seçilen varlığın USD bazlı olup olmadığını belirler. */
function getAssetCurrency(code) {
  const meta = DB.byCode.get(code);
  const isUsd = meta?.currency ? meta.currency === 'USD'
    : Boolean(meta && (meta.kind === 'US_ETF' || meta.kind === 'CRYPTO'));
  return {
    isUsd,
    sym: isUsd ? '$' : '₺',
    label: isUsd ? 'USD' : 'TRY',
  };
}

/** Alım/satım formu. `existing` verilirse düzenleme modunda çalışır. */
function transactionForm({ existing, onDone, prefillCode }) {
  const isEdit = Boolean(existing);
  const picker = fundPicker({
    value: existing?.code || prefillCode || '',
    placeholder: 'Varlık kodu girin',
    onPick: () => { syncPrice(true); },
  });

  const typeSel = h('select', {},
    h('option', { value: 'AL', selected: existing?.type !== 'SAT' }, 'Alış'),
    h('option', { value: 'SAT', selected: existing?.type === 'SAT' }, 'Satış'));

  const dateInput = h('input', {
    type: 'date', value: existing?.date || lastDate(), max: lastDate(),
  });
  const unitsInput = h('input', {
    type: 'number', step: 'any', min: '0', placeholder: '0',
    value: existing ? String(existing.units) : '',
  });
  if (existing) unitsInput.value = String(existing.units);
  const amountInput = h('input', { type: 'number', step: 'any', min: '0', placeholder: '0,00' });
  const priceInput = h('input', {
    type: 'number', step: 'any', min: '0', placeholder: '0,000000',
    value: existing ? String(existing.price) : '',
  });
  const feeInput = h('input', {
    type: 'number', step: 'any', min: '0', placeholder: '0',
    value: existing?.fee ? String(existing.fee) : '',
  });
  const taxInput = h('input', {
    type: 'number', step: 'any', min: '0', placeholder: '0',
    value: existing?.withholdingTax ? String(existing.withholdingTax) : '',
  });
  const noteInput = h('input', { type: 'text', placeholder: 'İsteğe bağlı', value: existing?.note || '' });

  const priceHint = h('div', { class: 'hint', text: 'Varlık kodu ve tarih seçince otomatik dolar' });
  const nameHint = h('div', { class: 'hint' });
  const availableUnitsHint = h('div', { class: 'hint' });

  // Dinamik etiket elementleri
  const priceLabel = h('label', { text: 'Birim Fiyat (₺)' });
  const amountLabel = h('label', { text: 'Tutar (₺)' });
  const feeLabel = h('label', { text: 'Masraf (₺)' });

  if (existing) {
    const meta = DB.byCode.get(existing.code);
    nameHint.textContent = meta?.name || '';
    amountInput.value = (existing.units * existing.price).toFixed(2);
  }

  /** Seçilen fon+tarih için TEFAS/YFinance fiyatını ve para birimi sembolünü günceller. */
  async function syncPrice(force = false) {
    const code = picker.get();
    const date = dateInput.value;
    const meta = DB.byCode.get(code);
    
    // Para birimi sembolünü belirle
    const { sym } = getAssetCurrency(code);
    priceLabel.textContent = `Birim Fiyat (${sym})`;
    amountLabel.textContent = `Tutar (${sym})`;
    feeLabel.textContent = `Masraf (${sym})`;

    nameHint.textContent = meta?.name || (code ? 'Bu varlık kodunda fiyat verisi bulunamadı' : '');
    nameHint.className = meta || !code ? 'hint' : 'hint warn';
    if (!code || !date || !meta) return;

    if (indexForDate(date) < 0) {
      priceHint.textContent = 'Bu tarih veri aralığının dışında - fiyatı elle gir';
      priceHint.className = 'hint warn';
      return;
    }
    const price = await priceOnDate(code, date);
    if (!isNum(price)) {
      priceHint.textContent = 'Bu tarihte fiyat bulunamadı - elle gir';
      priceHint.className = 'hint warn';
      return;
    }
    if (force || !priceInput.value) {
      priceInput.value = String(price);
      recalcFromAmount();
    }
    priceHint.textContent = `${fmtDate(date)}: ${money(price)} ${sym}`;
    priceHint.className = 'hint';
  }

  // Tutar <-> adet karşılıklı hesaplanır.
  function recalcFromAmount() {
    const price = Number(priceInput.value);
    const amount = Number(amountInput.value);
    if (price > 0 && amount > 0) unitsInput.value = String(Number((amount / price).toFixed(6)));
  }
  function recalcFromUnits() {
    const price = Number(priceInput.value);
    const qty = Number(unitsInput.value);
    if (price > 0 && qty > 0) amountInput.value = String(Number((qty * price).toFixed(2)));
  }

  function refreshAvailableUnits() {
    if (typeSel.value !== 'SAT') {
      availableUnitsHint.textContent = 'Tutar otomatik hesaplanır';
      return;
    }
    const code = picker.get();
    const txRows = transactions().filter((row) => row.code === code && (!existing || row.id !== existing.id));
    let available = txRows.reduce((sum, row) => sum + (row.type === 'AL' ? Number(row.units) : -Number(row.units)), 0);
    if (!txRows.length) {
      const position = (currentMidasPositions() || []).find((row) => row.code === code);
      available = Number(position?.units) || 0;
    }
    availableUnitsHint.textContent = code && available > 0 ? `Mevcut: ${fmtUnits(available)}` : 'Mevcut: —';
  }

  dateInput.addEventListener('change', () => syncPrice(true));
  picker.input.addEventListener('input', refreshAvailableUnits);
  picker.input.addEventListener('blur', () => { syncPrice(true); refreshAvailableUnits(); });
  typeSel.addEventListener('change', refreshAvailableUnits);
  amountInput.addEventListener('input', recalcFromAmount);
  unitsInput.addEventListener('input', recalcFromUnits);
  priceInput.addEventListener('input', () => {
    if (Number(amountInput.value) > 0) recalcFromAmount();
    else recalcFromUnits();
  });

  const error = h('div', { class: 'hint warn' });

  const submit = () => {
    const code = picker.get();
    const qty = Number(unitsInput.value);
    const price = Number(priceInput.value);
    const withholdingTax = Number(taxInput.value) || 0;
    if (!DB.byCode.get(code)) { error.textContent = 'Geçerli bir varlık kodu seç.'; return; }
    if (!(qty > 0)) { error.textContent = 'Adet sıfırdan büyük olmalı.'; return; }
    if (!(price > 0)) { error.textContent = 'Birim fiyat sıfırdan büyük olmalı.'; return; }
    if (!(withholdingTax >= 0)) { error.textContent = 'Stopaj sıfır veya daha büyük olmalı.'; return; }
    if (!dateInput.value) { error.textContent = 'Tarih seç.'; return; }

    const payload = {
      code, type: typeSel.value, date: dateInput.value,
      units: qty, price, fee: Number(feeInput.value) || 0,
      withholdingTax, note: noteInput.value.trim(),
    };
    if (isEdit) {
      updateTransaction(existing.id, payload);
      toast('İşlem güncellendi');
    } else {
      addTransaction(payload);
      toast(`${code} ${payload.type === 'SAT' ? 'satışı' : 'alışı'} eklendi`);
    }
    onDone?.();
  };

  const fieldWithLabel = (labelEl, control, hint) => h('div', { class: 'field' },
    labelEl, control, hint || null);

  const field = (labelStr, control, hint) => h('div', { class: 'field' },
    h('label', { text: labelStr }), control, hint || null);

  const form = h('div', { class: 'stack' },
    h('div', { class: 'form-grid' },
      field('Varlık Kodu', picker.wrap, nameHint),
      field('İşlem', typeSel),
      field('Tarih', dateInput),
      fieldWithLabel(priceLabel, priceInput, priceHint),
      fieldWithLabel(amountLabel, amountInput, h('div', { class: 'hint', text: 'Adet otomatik hesaplanır' })),
      field('Adet', unitsInput, availableUnitsHint),
      fieldWithLabel(feeLabel, feeInput),
      field('Stopaj (₺)', taxInput, h('div', { class: 'hint', text: 'Midas/ekstrede görünen gerçek kesintiyi gir' })),
      field('Not', noteInput)),
    error,
    h('div', { class: 'btn-row', style: 'justify-content:flex-end' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: submit },
        isEdit ? 'Kaydet' : 'İşlemi Ekle')));

  if (existing || prefillCode) syncPrice(!existing);
  refreshAvailableUnits();
  return form;
}

export function renderIslemler(ctx) {
  const root = h('div', { class: 'stack' });
  const allList = transactions();
  const list = allList.filter((tx) => afterTrackingStart(tx.date));
  const hiddenBeforeStart = allList.length - list.length;
  const historyPage = remember('islemler', () => ({ page: 0 }));

  root.append(midasSection(ctx));

  root.append(dividendSection(ctx));
  root.append(cashSection(ctx));
  // Dekontlar yalnızca bilgisayardan yüklenir; telefonda bu alanlar gizli (değer yine toplama katılır).
  root.append(h('div', { class: 'grid grid-2 pc-only' }, bondSection(ctx, 'tahvil'), bondSection(ctx, 'eurobond')));

  /* --------------------------------------------------------------- ekleme formu */

  root.append(tonedSection('indigo', '+', 'Yeni İşlem', 'Varlık kodu ve tarihi seçince fiyat otomatik gelir',
    transactionForm({ prefillCode: ctx.prefill, onDone: () => { historyPage.page = 0; ctx.refresh(); } })));

  /* ---------------------------------------------------------------- işlem listesi */

  if (!list.length) {
    root.append(h('div', { class: 'card empty' },
      h('h3', {}, 'Henüz işlem yok'),
      h('p', {}, hiddenBeforeStart
        ? `Takip ${fmtDate(trackingStart())} tarihinde başladı; bu tarihten sonraki işlemler burada görünecek. Önceki ${hiddenBeforeStart} işlem yalnızca eldeki varlıkların maliyeti için saklanıyor, hiçbir hesapta sayılmıyor.`
        : 'Yukarıdaki formdan ilk alımını ekle.')));
    return root;
  }

  const historyRows = list.slice().reverse();
  const historyTable = paginatedRows(historyRows, (pageRows) => {
    const rows = pageRows.map((t) => {
      const meta = DB.byCode.get(t.code);
      const { sym } = getAssetCurrency(t.code);
      const amount = t.units * t.price;
      const finalAmount = t.type === 'SAT' ? amount - (t.fee || 0) : amount + (t.fee || 0);

      return h('tr', {},
        h('td', {}, fmtDate(t.date)),
        h('td', {},
          isAtlas() // Atlas'ta kodun solunda logo da var
            ? h('span', { class: 'asset-cell' }, assetLogo(t.code, { kind: meta?.kind, currency: meta?.currency }), h('span', { class: 'code-chip' }, t.code))
            : h('span', { class: 'code-chip' }, t.code),
          t.source === 'midas'
            ? h('span', { class: 'dim', style: 'margin-left:6px;font-size:.75rem' }, 'Midas')
            : null),
        h('td', { class: 'name', style: 'text-align:left' }, meta?.name || '—'),
        h('td', {}, h('span', { class: `pill ${t.type === 'SAT' ? 'down' : 'up'}` },
          t.type === 'SAT' ? 'Satış' : 'Alış')),
        h('td', {}, fmtUnits(t.units)),
        h('td', {}, `${money(t.price)} ${sym}`),
        h('td', {}, `${sym}${money(finalAmount)}`),
        h('td', {}, Number(t.withholdingTax) > 0 ? tl(t.withholdingTax) : '—'),
        h('td', { style: 'text-align:right;white-space:nowrap' },
          h('button', {
            class: 'btn btn-sm', type: 'button', title: 'Düzenle',
            onclick: () => {
              const close = openModal('İşlemi Düzenle',
                transactionForm({ existing: t, onDone: () => { close(); ctx.refresh(); } }));
            },
          }, '✎'),
          ' ',
          h('button', {
            class: 'btn btn-sm btn-danger', type: 'button', title: 'Sil',
            onclick: async () => {
              const ok = await confirmDialog('İşlemi sil',
                `${fmtDate(t.date)} tarihli ${t.code} işlemi silinecek. Emin misin?`,
                { danger: true, okLabel: 'Sil' });
              if (ok) { removeTransaction(t.id); toast('İşlem silindi'); ctx.refresh(); }
            },
          }, '🗑')));
    });
    return h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {},
        h('th', { style: 'text-align:left' }, 'Tarih'),
        h('th', { style: 'text-align:left' }, 'Fon'),
        h('th', { style: 'text-align:left' }, 'Ünvan'),
        h('th', { style: 'text-align:left' }, 'Tür'),
        h('th', {}, 'Adet'),
        h('th', {}, 'Birim Fiyat'),
        h('th', {}, 'Tutar'),
        h('th', {}, 'Stopaj'),
        h('th', { style: 'text-align:right' }, ''))),
      h('tbody', {}, rows)));
  }, 'işlem', historyPage);

  root.append(tonedSection('slate', '≡', 'İşlem Geçmişi',
    `${list.length} kayıt · sayfa başına 10 · en yeniden eskiye${hiddenBeforeStart ? ` · ${fmtDate(trackingStart())} öncesi ${hiddenBeforeStart} işlem gizli (yalnızca maliyet için saklanıyor)` : ''}`, historyTable));

  return root;
}
