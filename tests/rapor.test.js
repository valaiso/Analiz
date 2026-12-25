// Aylık raporun yeni düzeni: portföy bileşimi, özet cümleleri, grafik etiketleri, sabit renkler. İşlemler sayfasının sırası.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const { DB } = await import('../assets/js/data.js');
const { buildMonthlyReport } = await import('../assets/js/report.js');
const { placeLabels, pctS, lira, tone, barScale } = await import('../assets/js/views/bulten.js');
const { near } = await import('./setup.js');

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const row = (code, group, value, extra = {}) => ({ code, group, label: '', units: 1, value, unitTRY: value, ...extra });

test('Portföy bileşimi: Midas, TL tahvil, eurobond, TL ve dolar nakit; toplam pozisyonlar + nakit', () => {
  const rows = [row('AAA', 'ETF', 5000), row('BBB', 'Fon', 3000), row('TRT1', 'Tahvil', 1000, { currency: 'TRY' }), row('US9', 'Tahvil', 700, { currency: 'USD' })];
  const snapshots = { '2030-05': { date: '2030-05-31', total: 10200, cash: 500, cashUSD: 200, rows } };
  const { mix, snapshotDate } = buildMonthlyReport({ month: '2030-05', history: { '2030-05-31': 10200 }, snapshots });
  assert.deepEqual(mix, { end: { invest: 8000, bondTL: 1000, bondFx: 700, cashTL: 300, cashUSD: 200, total: 10200, investCount: 2 }, start: null });
  assert.equal(snapshotDate, '2030-05-31');
  // Kaydı olmayan ay ve dolar kısmı bilinmeyen eski kayıt.
  assert.deepEqual(buildMonthlyReport({ month: '2030-06', history: {}, snapshots }).mix.end, null);
  delete snapshots['2030-05'].cashUSD;
  const old = buildMonthlyReport({ month: '2030-05', history: { '2030-05-31': 10200 }, snapshots }).mix.end;
  assert.deepEqual([old.cashTL, old.cashUSD, old.total], [500, 0, 10200]);
});

test('Özet: kıyasla fark 0,05 puanın altındaysa "aynı düzeyde", değilse önde ya da geride', () => {
  DB.calendar = ['2030-04-30', '2030-05-31'];
  const line = (end) => {
    DB.benchmarks = { PARAPIYASASI: { values: [100, end] } };
    const report = buildMonthlyReport({ month: '2030-05', history: { '2030-04-30': 1000, '2030-05-31': 1030 } });
    return report.insights.find((text) => text.startsWith('PPF'));
  };
  assert.match(line(103.04), /portföy aynı düzeyde\.$/);
  assert.match(line(102.96), /portföy aynı düzeyde\.$/);
  assert.match(line(101), /portföy 2,0 puan önde\.$/);
  assert.match(line(104), /portföy 1,0 puan geride\.$/);
  DB.calendar = [];
  DB.benchmarks = null;
});

test('Rapor sayıları: sıfıra yuvarlanan değer işaretsiz ve renksizdir', () => {
  assert.deepEqual([pctS(2.774), pctS(-0.004), pctS(-5.2, 1), pctS(null)], ['+%2,77', '%0,00', '−%5,2', '—']);
  assert.deepEqual([lira(1105614.6), lira(-4605.2, true), lira(-0.3, true), lira(NaN)], ['1.105.615 ₺', '−4.605 ₺', '0 ₺', '—']);
  assert.deepEqual([tone(0.004), tone(-0.004), tone(1), tone(-1), tone(null)], ['', '', 'up', 'down', '']);
  const scale = barScale([3, -1, null]);
  near(assert, scale.zero, 24.25);
  assert.ok(3 / scale.range * 100 + scale.zero <= 100);
});

test('Grafik etiketleri üst üste binmez, sırayı korur ve çizim alanından taşmaz', () => {
  for (const ideal of [[50, 51, 52, 53, 54, 55], [0, 1, 2], [197, 199, 200], [10, 60, 61, 150], []]) {
    const places = placeLabels(ideal, 10, 4, 196);
    assert.equal(places.length, ideal.length);
    for (let i = 1; i < places.length; i += 1) assert.ok(places[i] - places[i - 1] >= 10 - 1e-6, `${ideal}: ${places}`);
    for (const place of places) assert.ok(place >= 4 - 1e-6 && place <= 196 + 1e-6, `${ideal}: ${places}`);
  }
});

test('Rapor her temada aynıdır: sayfada yalnızca kendi renkleri kullanılır, tema kuralları içine girmez', () => {
  const css = read('assets/css/rapor.css');
  const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((match) => match[1]));
  for (const name of used) assert.match(name, /^--(bl|rp)-/, name);
  for (const name of used) assert.ok(css.includes(`${name}:`), `${name} tanımsız`);
  for (const [, path] of css.matchAll(/url\("([^"]+)"\)/g)) assert.ok(existsSync(new URL(path, new URL('../assets/css/', import.meta.url))), path);
  // Atlas'ın sayfa başlığı yazısı rapor başlıklarına uygulanmaz.
  for (const [rule] of read('assets/css/atlas.css').matchAll(/\.at-page h2[^,]*/g)) assert.ok(rule.includes(':not(.rp-doc *)'), rule);
});

test('İşlemler: Nakit Eklenmesi, İşlem Geçmişi, Yeni İşlem bu sırayla en altta; Atlas da aynı sırayı gösterir', () => {
  const source = read('assets/js/views/islemler.js');
  const body = source.slice(source.indexOf('export function renderIslemler'));
  const cash = body.indexOf('root.append(cashSection(ctx))');
  const history = body.lastIndexOf("root.append(tonedSection('slate', '≡', 'İşlem Geçmişi'");
  const above = ['midasSection(ctx)', 'dividendSection(ctx)', "bondSection(ctx, 'tahvil')"].map((name) => body.indexOf(name));
  assert.ok(above.every((place) => place > 0 && place < cash) && history > cash);
  assert.match(body.slice(history), /historyTable\), addSection\);/);
  assert.match(body, /Aşağıdaki formdan ilk alımını ekle\.'\)\), addSection\);/);
  const atlas = read('assets/js/views/atlas.js');
  const titles = [...atlas.match(/islemler: \{([^}]*)\}/)[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(titles, ['Midas Aktarımı', 'Temettü Geliri', 'Tahvil / Bono', 'Eurobond', 'Nakit Eklenmesi', 'İşlem Geçmişi', 'Yeni İşlem']);
  // Atlas bu sayfada yalnızca başlığı, menüyü ve özet şeridini ekler; bölümlerin yerini değiştirmez.
  const arrange = atlas.slice(atlas.indexOf('function islemler('), atlas.indexOf('function fonlar('));
  assert.doesNotMatch(arrange, /(after|before|append|prepend)\([^)]*part\.(cash|history|add)\b/);
});
