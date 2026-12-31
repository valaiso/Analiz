/* İşlemler sayfasının kayıt bölümleri: temettüler, tahvil/eurobond (banka dekontu ve portföy tablosu)
   ve elle girilen nakit hareketleri. renderIslemler bunları çağırır. */

import { h, tl, money, pct, units as fmtUnits, fmtDate, toast, confirmDialog, isNum } from '../util.js';
import {
  afterTrackingStart, dividends, addDividend, removeDividend, cashflows, addManualCashflow, removeCashflow,
  bonds, addBond, updateBond, removeBond,
} from '../store.js';
import {
  parseBondReceipt, bondFromReceipt, bondValueNative, bondMarketValueNative, bondYield, bondCashflows, parsePortfolioTable, withMark, lastBondMark,
} from '../bonds.js';
import { tonedSection } from './common.js';
import { todayInIstanbul } from './panel-sections.js';

/** Temettü geliri: girilen tutar getiri sayılır, ana paraya eklenmez. */
export function dividendSection(ctx) {
  const dateInput = h('input', { type: 'date', value: todayInIstanbul() });
  const codeInput = h('input', { type: 'text', placeholder: 'Örn. SPY', maxlength: 12, style: 'text-transform:uppercase' });
  const amountInput = h('input', { type: 'number', step: 'any', min: '0', placeholder: '0,00' });
  const error = h('div', { class: 'hint', style: 'color:var(--down)' });
  const field = (label, control, hint) => h('div', { class: 'field' },
    h('label', { text: label }), control, hint ? h('div', { class: 'hint', text: hint }) : null);
  const submit = () => {
    const record = addDividend({ date: dateInput.value, code: codeInput.value, amount: amountInput.value });
    if (!record) { error.textContent = 'Tarih ve 0’dan büyük bir tutar gir.'; return; }
    toast(record.adjustments.length
      ? `${tl(record.amount)} temettü kaydedildi; aynı dönemdeki para girişinden düşüldü`
      : `${tl(record.amount)} temettü kaydedildi`);
    ctx.refresh();
  };
  const list = dividends().filter((item) => afterTrackingStart(item.date)).slice().reverse();
  const total = list.reduce((sum, item) => sum + item.amount, 0);
  const year = new Date().getFullYear();
  const thisYear = list.filter((item) => item.date.startsWith(String(year))).reduce((sum, item) => sum + item.amount, 0);
  const table = list.length ? h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Tarih'), h('th', {}, 'Varlık'), h('th', {}, 'Net tutar'), h('th', {}, ''))),
    h('tbody', {}, list.map((item) => h('tr', {},
      h('td', {}, fmtDate(item.date)),
      h('td', {}, item.code ? h('span', { class: 'code-chip' }, item.code) : '—'),
      h('td', {}, tl(item.amount)),
      h('td', {}, h('button', {
        class: 'btn btn-sm', type: 'button',
        onclick: async () => {
          if (await confirmDialog('Temettüyü sil', `${fmtDate(item.date)} ${item.code || ''} ${tl(item.amount)} temettü kaydı silinsin mi?`)) {
            removeDividend(item.id);
            ctx.refresh();
          }
        },
      }, 'Sil'))))))) : null;
  return tonedSection('teal', '₺', 'Temettü Geliri',
    'Hesabına geçen net tutarı gir. Temettü getiri sayılır, ana paraya eklenmez; Midas taramasının “para eklendi” tespitinden otomatik düşülür.',
    h('div', { class: 'form-grid' },
      field('Tarih', dateInput),
      field('Varlık kodu', codeInput, 'İsteğe bağlı'),
      field('Net tutar (₺)', amountInput, 'Vergi kesintisi sonrası hesaba geçen')),
    error,
    h('div', { class: 'btn-row', style: 'justify-content:flex-end' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: submit }, 'Temettüyü Ekle')),
    list.length ? h('p', { class: 'dim', style: 'margin:0' },
      `Toplam ${tl(total)} · ${year} yılı ${tl(thisYear)}`) : null,
    table);
}

/**
 * Tahvil / eurobond: bankanın dekontu yapıştırılır, sistem okur ve ekler. Alış dekontu yeni tahvil
 * ekler; kupon dekontu var olan tahvile kuponu, satış dekontu satışı yazar. Değer dekonttaki
 * faiz/kuponla hesaplanır (internet gerekmez).
 */
export function bondSection(ctx, kind) {
  const isEuro = kind === 'eurobond';
  // İstanbul günü: banka tablosundan bugün kaydedilen piyasa değeri gece yarısından sonra da görünsün.
  const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  const textarea = h('textarea', {
    rows: 6, 'aria-label': isEuro ? 'Eurobond dekontu' : 'Tahvil dekontu',
    placeholder: 'Bankadaki dekontun tamamını (alış, kupon ya da satış) ya da bankanın portföy tablosunu buraya yapıştır',
    style: 'width:100%;resize:vertical;font: .8125rem var(--mono)',
  });
  const preview = h('div', { class: 'hint', style: 'white-space:pre-line' });
  const addButton = h('button', { class: 'btn btn-primary', type: 'button', disabled: true }, 'Ekle');
  let pending = null;
  const sym = (currency) => (currency === 'USD' ? '$' : currency === 'EUR' ? '€' : '₺');
  const amountText = (value, currency) => (currency === 'TRY' || !currency ? tl(value) : `${sym(currency)}${money(value, 2)}`);
  const read = () => {
    pending = null;
    addButton.disabled = true;
    addButton.textContent = 'Ekle';
    const text = textarea.value.trim();
    if (!text) { preview.textContent = ''; return; }
    const receipt = parseBondReceipt(text);
    // Dekont değilse bankanın portföy tablosu olabilir: eldeki tahvillerin piyasa değeri okunur.
    if (!receipt?.type) {
      const quotes = parsePortfolioTable(text);
      if (quotes.length) {
        pending = () => quotes.every((quote) => quote.parts.every((part) => {
          const bond = bonds().find((item) => item.id === part.id);
          return bond && updateBond(bond.id, { marks: withMark(bond, { date: quote.date, value: part.value }) });
        }));
        preview.textContent = quotes.map((quote) => {
          const diff = quote.value - quote.model;
          return `Piyasa değeri: ${quote.isin} · ${amountText(quote.value, quote.currency)} (${quote.how}) · `
            + `tahmin ${amountText(quote.model, quote.currency)} · fark ${diff >= 0 ? '+' : '−'}${amountText(Math.abs(diff), quote.currency)}`;
        }).join('\n') + '\nBankadaki “piyasa değeri” ile aynıysa kaydet. Bilgi olarak gösterilir; portföy değeri değişmez '
          + '(tahvil iki ödeme arasında sabit, kâr kupon ve vade günü yazılır).';
        addButton.textContent = 'Piyasa değerini kaydet';
        addButton.disabled = false;
        return;
      }
    }
    if (!receipt) { preview.textContent = 'Dekontta ISIN kodu bulunamadı.'; return; }
    const existing = bonds().find((bond) => bond.isin === receipt.isin);
    if (receipt.type === 'alis') {
      const bond = bondFromReceipt(receipt, kind);
      const missing = [!bond.nominal && 'nominal', !bond.paid && 'işlem tutarı', !bond.buyDate && 'tarih', !bond.maturity && 'vade',
        !bond.currency && 'para birimi'].filter(Boolean);
      if (missing.length) { preview.textContent = `Dekonttan okunamadı: ${missing.join(', ')}.`; return; }
      if (isEuro !== (bond.currency !== 'TRY')) {
        preview.textContent = isEuro ? 'Bu dekont TL; Tahvil / Bono alanına yapıştır.' : 'Bu dekont dövizli; Eurobond alanına yapıştır.';
        return;
      }
      if (existing && existing.buyDate === bond.buyDate && existing.paid === bond.paid) { preview.textContent = 'Bu alış zaten ekli.'; return; }
      pending = () => addBond(bond);
      preview.textContent = `Alış: ${bond.isin} · ${bond.name} · nominal ${fmtUnits(bond.nominal)} · ${fmtDate(bond.buyDate)} · ödenen ${amountText(bond.paid, bond.currency)} · vade ${fmtDate(bond.maturity)}`
        + (bond.couponRate > 0 ? ` · kupon dönem başı ${pct(bond.couponRate, 2)}` : ' · kuponsuz');
    } else if (receipt.type === 'kupon') {
      if (!existing) { preview.textContent = `${receipt.isin} için önce alış dekontunu ekle.`; return; }
      if (!receipt.date || !(receipt.amount > 0)) { preview.textContent = 'Kupon tarihi ya da tutarı okunamadı.'; return; }
      if ((existing.coupons || []).some((c) => c.date === receipt.date)) { preview.textContent = 'Bu kupon zaten ekli.'; return; }
      pending = () => updateBond(existing.id, {
        coupons: [...(existing.coupons || []), { date: receipt.date, amount: receipt.amount }],
        ...(receipt.couponRate > 0 ? { couponRate: receipt.couponRate } : {}),
        ...(receipt.couponCount > 0 ? { couponCount: receipt.couponCount } : {}),
      });
      preview.textContent = `Kupon: ${receipt.isin} · ${fmtDate(receipt.date)} · ${amountText(receipt.amount, existing.currency)} hesabına geçmiş`;
    } else if (receipt.type === 'satis') {
      if (!existing) { preview.textContent = `${receipt.isin} için önce alış dekontunu ekle.`; return; }
      if (!receipt.date || !(receipt.amount > 0)) { preview.textContent = 'Satış tarihi ya da tutarı okunamadı.'; return; }
      pending = () => updateBond(existing.id, { sale: { date: receipt.date, amount: receipt.amount } });
      preview.textContent = `Satış: ${receipt.isin} · ${fmtDate(receipt.date)} · ${amountText(receipt.amount, existing.currency)}`;
    } else if (receipt.type === 'itfa') {
      // Vade ödemesi ayrıca kaydedilmez: tahvil vade gününde kendiliğinden kapanır, anapara bankaya geçmiş sayılır.
      preview.textContent = existing
        ? `Vade ödemesi: ${receipt.isin}${receipt.date ? ` · ${fmtDate(receipt.date)}` : ''}. Tahvil vade gününde kendiliğinden kapanır; ayrıca eklemeye gerek yok.`
        : `Vade ödemesi: ${receipt.isin}. Bu tahvilin alışı ekli değil; eklemeye gerek yok.`;
      return;
    } else {
      preview.textContent = 'Dekontun türü (alış, kupon, satış, vade) anlaşılamadı. Portföy tablosuysa eldeki tahvilin ISIN kodu ve piyasa değeri satırda olmalı.';
      return;
    }
    addButton.disabled = false;
  };
  textarea.addEventListener('input', read);
  addButton.addEventListener('click', () => {
    if (!pending) return;
    const saved = pending();
    if (!saved) { toast('Kaydedilemedi; dekontu kontrol et'); return; }
    toast(addButton.textContent === 'Piyasa değerini kaydet' ? 'Piyasa değeri kaydedildi' : 'Tahvil kaydı güncellendi');
    ctx.refresh();
  });

  const list = bonds().filter((bond) => (bond.kind === 'eurobond') === isEuro);
  const table = list.length ? h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {},
      h('th', { style: 'text-align:left' }, 'ISIN'), h('th', {}, 'Nominal'), h('th', {}, 'Alış'), h('th', {}, 'Ödenen'),
      h('th', {}, 'Bugünkü değer'), h('th', {}, 'Yıllık getiri'), h('th', {}, 'Sonraki ödeme'), h('th', {}, ''))),
    h('tbody', {}, list.map((bond) => {
      const value = bondValueNative(bond, today);
      const rate = bondYield(bond);
      const next = bondCashflows(bond).find((flow) => flow.date > today);
      const mark = lastBondMark(bond, today);
      const market = bondMarketValueNative(bond, today);
      return h('tr', {},
        h('td', { style: 'text-align:left' }, h('span', { class: 'code-chip' }, bond.isin),
          h('div', { class: 'dim', style: 'font-size:.75rem' }, `${bond.name || ''} · vade ${fmtDate(bond.maturity)}${bond.sale ? ` · ${fmtDate(bond.sale.date)} satıldı` : ''}`
            + (isNum(market) && market > 0 ? ` · piyasa değeri ${mark ? `${fmtDate(mark.date)} banka tablosuna göre` : 'tahmini'} ${amountText(market, bond.currency)}` : ''))),
        h('td', {}, fmtUnits(bond.nominal)),
        h('td', {}, fmtDate(bond.buyDate)),
        h('td', {}, amountText(bond.paid, bond.currency)),
        h('td', {}, isNum(value) ? amountText(value, bond.currency) : '—'),
        h('td', {}, isNum(rate) ? pct(rate * 100, 1) : '—'),
        h('td', {}, next ? `${fmtDate(next.date)} · ${amountText(next.amount, bond.currency)}` : '—'),
        h('td', {}, h('button', {
          class: 'btn btn-sm', type: 'button',
          onclick: async () => {
            if (await confirmDialog('Tahvili sil', `${bond.isin} kaydı silinsin mi? Portföy değeri ve getiri geçmişi bu tahvil olmadan yeniden hesaplanır.`)) {
              removeBond(bond.id);
              ctx.refresh();
            }
          },
        }, 'Sil')));
    })))) : null;
  return tonedSection(isEuro ? 'indigo' : 'teal', isEuro ? '€' : '%', isEuro ? 'Eurobond' : 'Tahvil / Bono',
    `Bankadan aldığın ${isEuro ? 'eurobondun (USD/EUR)' : 'TL tahvil ve bononun'} dekontunu yapıştır; sistem okuyup ekler. `
      + 'Değer iki ödeme arasında sabittir: ilk kupona kadar ödediğin tutar, sonra alış maliyeti (alışta ödenen işlemiş faiz hariç). '
      + 'Kâr her güne bölünmez; kupon bankaya geçtiği gün ve vadede yazılır. Bankanın portföy tablosunu yapıştırırsan piyasa değeri bilgi olarak görünür. '
      + 'Alış günü ödenen para yatırılan para sayılır; kupon ve vade ödemeleri bankaya geçtiği için o gün çıkan para sayılır. '
      + 'Müşteri no, IBAN gibi bilgiler saklanmaz.',
    textarea, preview,
    h('div', { class: 'btn-row', style: 'justify-content:flex-end' }, addButton),
    table);
}

/** Elle nakit ekleme/çekme: para hareketi olarak kaydedilir, kâr sayılmaz. */
export function cashSection(ctx) {
  const dateInput = h('input', { type: 'date', value: todayInIstanbul() });
  const typeInput = h('select', {}, h('option', { value: 'ekle' }, 'Nakit ekleme (yatırma)'),
    h('option', { value: 'kripto' }, 'Kripto parası aktarımı (yeni para değil)'), h('option', { value: 'cek' }, 'Nakit çekme'));
  const amountInput = h('input', { type: 'number', step: 'any', min: '0', placeholder: '0,00' });
  const noteInput = h('input', { type: 'text', maxlength: 80, placeholder: 'Örn. maaş' });
  const error = h('div', { class: 'hint', style: 'color:var(--down)' });
  const field = (label, control, hint) => h('div', { class: 'field' },
    h('label', { text: label }), control, hint ? h('div', { class: 'hint', text: hint }) : null);
  const submit = () => {
    const amount = Number(amountInput.value);
    if (!(amount > 0)) { error.textContent = 'Tarih ve 0’dan büyük bir tutar gir.'; return; }
    const record = addManualCashflow({ date: dateInput.value, amount: typeInput.value === 'cek' ? -amount : amount, note: noteInput.value || (typeInput.value === 'kripto' ? 'kripto bakiyesinin yatırım hesabına geçişi' : ''), kind: typeInput.value === 'kripto' ? 'kripto' : undefined });
    if (!record) { error.textContent = 'Tarih ve 0’dan büyük bir tutar gir.'; return; }
    toast(record.adjustments.length
      ? `${tl(Math.abs(record.amount))} ${record.amount > 0 ? 'nakit ekleme' : 'nakit çekme'} kaydedildi; Midas tespitiyle çakışan kısım düşüldü`
      : `${tl(Math.abs(record.amount))} ${record.amount > 0 ? 'nakit ekleme' : 'nakit çekme'} kaydedildi`);
    ctx.refresh();
  };
  const list = cashflows().filter((flow) => afterTrackingStart(flow.date)).slice().reverse();
  const net = list.reduce((sum, flow) => sum + flow.amount, 0);
  const sourceLabel = (flow) => (flow.source === 'elle' ? 'Elle' : flow.source === 'midas-tespit' ? 'Midas tespiti' : '—');
  const table = list.length ? h('div', { class: 'table-wrap cash-table' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Tarih'), h('th', {}, 'Tür'), h('th', {}, 'Tutar'), h('th', {}, 'Kaynak'), h('th', {}, 'Not'), h('th', {}, ''))),
    h('tbody', {}, list.map((flow) => h('tr', {},
      h('td', {}, fmtDate(flow.date)),
      h('td', {}, flow.kind === 'kripto' ? 'Kripto aktarımı' : flow.amount >= 0 ? 'Ekleme' : 'Çekme'),
      h('td', { class: flow.amount >= 0 ? 'up' : 'down' }, `${flow.amount >= 0 ? '+' : '−'}${tl(Math.abs(flow.amount))}`),
      h('td', { class: 'dim' }, sourceLabel(flow)),
      h('td', { class: 'dim' }, flow.note || ''),
      h('td', {}, h('button', {
        class: 'btn btn-sm', type: 'button',
        onclick: async () => {
          if (await confirmDialog('Nakit kaydını sil', `${fmtDate(flow.date)} ${tl(Math.abs(flow.amount))} ${flow.amount >= 0 ? 'ekleme' : 'çekme'} kaydı silinsin mi? Gerçek getiri yeniden hesaplanır.`)) {
            removeCashflow(flow.id);
            ctx.refresh();
          }
        },
      }, 'Sil'))))))) : null;
  return tonedSection('blue', '₺', 'Nakit Eklenmesi',
    'Hesaba kendin para eklediğinde ya da çektiğinde gir. Kâr sayılmaz: gerçek getiriden düşülür, yatırılan paraya eklenir. Midas taraması aynı parayı tespit ederse tekrar sorulmaz.',
    h('div', { class: 'form-grid' },
      field('Tarih', dateInput),
      field('İşlem', typeInput),
      field('Tutar (₺)', amountInput),
      field('Not', noteInput, 'İsteğe bağlı')),
    error,
    h('div', { class: 'btn-row', style: 'justify-content:flex-end' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: submit }, 'Kaydet')),
    list.length ? h('p', { class: 'dim', style: 'margin:0' }, `Net para girişi ${net >= 0 ? '+' : '−'}${tl(Math.abs(net))} · ${list.length} kayıt`) : null,
    table);
}
