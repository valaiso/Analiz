// CSV dışa aktarma: Türkçe Excel biçimi (BOM, noktalı virgül, ondalık virgül, GG.AA.YYYY).
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const x = await import('../assets/js/export-csv.js');

test('Hücreler Türkçe Excel biçiminde; tırnak, ayraç ve formül sanılan metin korunur', () => {
  assert.equal(x.csvCell(1234.5), '1234,5');
  assert.equal(x.csvCell(-0.25), '-0,25');
  assert.equal(x.csvCell('2026-12-10'), '10.12.2026');
  assert.equal(x.csvCell('a;b'), '"a;b"');
  assert.equal(x.csvCell('5" ekran'), '"5"" ekran"');
  assert.equal(x.csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(x.csvCell(null), '');
  assert.equal(x.csvCell(NaN), '');
});

test('Tablolar: tek tablo başlıksız, birden çoğu başlıklı ve boş satırla ayrılır', () => {
  const tables = x.exportTables({
    transactions: [{ date: '2026-11-02', code: 'ABC', type: 'SAT', units: 2, price: 10.5, source: 'midas' }],
    cashflows: [{ date: '2026-11-01', amount: -100, source: 'elle', note: 'kira' }],
    dividends: [{ date: '2026-11-03', code: 'XYZ', amount: 12.34 }],
    bonds: [], history: { '2026-11-01': 1000, '2026-11-02': 0 }, today: '2026-11-03',
  });
  const one = x.toCsv(tables.islemler);
  assert.ok(one.startsWith('﻿Tarih;Saat;Kod;İşlem'));
  assert.ok(one.includes('02.11.2026;;ABC;Satış;2;10,5;;0;Midas'));
  const all = x.toCsv(Object.values(tables));
  assert.ok(all.includes('\r\n\r\nNakit hareketleri\r\nTarih;Tür;Tutar (TL);Kaynak;Not\r\n01.11.2026;Çekme;-100;Elle;kira'));
  assert.ok(all.includes('Günlük portföy değeri\r\nTarih;Değer (TL)\r\n01.11.2026;1000\r\n'), 'değeri 0 olan gün yazılmaz');
});
