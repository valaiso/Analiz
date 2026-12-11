/* Verileri Excel'de açılan CSV olarak indirme.

   Türkçe Excel için: UTF-8 (BOM'lu), ayraç noktalı virgül, ondalık virgül, tarih GG.AA.YYYY.
   Saf fonksiyonlar: tablolar dışarıdan verilir, böylece test edilebilir. */

const BOM = '﻿';

/** Hücre: sayı ondalık virgülle (binlik ayraçsız), tarih GG.AA.YYYY, metin gerekirse tırnaklı. */
export function csvCell(value) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return String(Math.round(value * 1e6) / 1e6).replace('.', ',');
  }
  let text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) text = `${text.slice(8, 10)}.${text.slice(5, 7)}.${text.slice(0, 4)}`;
  // Excel'in formül sanmaması için =, +, -, @ ile başlayan metinlerin önüne kesme işareti konur.
  if (/^[=+\-@]/.test(text) && !/^-?\d/.test(text)) text = `'${text}`;
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** { title, columns: [başlık], rows: [[hücre]] } → CSV satırları. */
const tableLines = ({ columns, rows }) => [columns, ...rows].map((row) => row.map(csvCell).join(';'));

/** Tek tablo ya da başlıklı birden çok tablo (aralarında boş satır) → CSV metni. */
export function toCsv(tables) {
  const list = Array.isArray(tables) ? tables : [tables];
  const lines = list.length === 1 ? tableLines(list[0])
    : list.flatMap((table, i) => [...(i ? [''] : []), csvCell(table.title), ...tableLines(table)]);
  return BOM + lines.join('\r\n') + '\r\n';
}

const SOURCE = { midas: 'Midas', elle: 'Elle', 'midas-tespit': 'Midas tespiti', tahvil: 'Tahvil' };

/** Sitedeki kayıtlardan indirilecek tablolar. */
export function exportTables({ transactions = [], cashflows = [], dividends = [], bonds = [], history = {}, bondValue = () => null, today }) {
  return {
    islemler: {
      title: 'İşlemler',
      columns: ['Tarih', 'Saat', 'Kod', 'İşlem', 'Adet', 'Fiyat', 'Para birimi', 'Komisyon', 'Kaynak'],
      rows: [...transactions].sort((a, b) => String(a.date).localeCompare(String(b.date)))
        .map((tx) => [tx.date, tx.time || '', tx.code, tx.type === 'SAT' ? 'Satış' : 'Alış', Number(tx.units), Number(tx.price),
          tx.currency || '', Number(tx.fee) || 0, SOURCE[tx.source] || (tx.source ? tx.source : 'Elle')]),
    },
    nakit: {
      title: 'Nakit hareketleri',
      columns: ['Tarih', 'Tür', 'Tutar (TL)', 'Kaynak', 'Not'],
      rows: cashflows.map((flow) => [flow.date, flow.kind === 'kripto' ? 'Kripto aktarımı' : flow.amount >= 0 ? 'Ekleme' : 'Çekme',
        Number(flow.amount), SOURCE[flow.source] || flow.source || '', flow.note || '']),
    },
    temettu: {
      title: 'Temettüler',
      columns: ['Tarih', 'Kod', 'Net tutar (TL)'],
      rows: dividends.map((item) => [item.date, item.code || '', Number(item.amount)]),
    },
    tahvil: {
      title: 'Tahvil ve eurobondlar',
      columns: ['ISIN', 'Ad', 'Tür', 'Para birimi', 'Nominal', 'Ödenen', 'Alış tarihi', 'Vade', 'Kupon (dönem, %)', 'Bugünkü değer', 'Satış tarihi', 'Satış tutarı'],
      rows: bonds.map((bond) => [bond.isin, bond.name || '', bond.kind === 'eurobond' ? 'Eurobond' : 'Tahvil/bono', bond.currency || 'TRY',
        Number(bond.nominal), Number(bond.paid), bond.buyDate, bond.maturity, Number(bond.couponRate) || 0, bondValue(bond, today),
        bond.sale?.date || '', bond.sale?.amount ?? '']),
    },
    gunluk: {
      title: 'Günlük portföy değeri',
      columns: ['Tarih', 'Değer (TL)'],
      rows: Object.keys(history || {}).filter((date) => Number(history[date]) > 0).sort().map((date) => [date, Number(history[date])]),
    },
  };
}

export const EXPORT_CHOICES = [
  ['hepsi', 'Hepsi (tek dosya)'], ['islemler', 'İşlemler'], ['nakit', 'Nakit hareketleri'], ['temettu', 'Temettüler'],
  ['tahvil', 'Tahvil ve eurobondlar'], ['gunluk', 'Günlük portföy değeri'],
];
