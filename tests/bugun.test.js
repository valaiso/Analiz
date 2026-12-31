// "Bugün" Türkiye günüdür: gece 00:00–03:00 arasında UTC hâlâ dündedir. Kayıtlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Ayarlar ekranı Supabase istemcisini internetten içe aktarır; testte yerine boş bir istemci konur.
register(`data:text/javascript,${encodeURIComponent(`
  export const resolve = (specifier, context, next) => (specifier.startsWith('https://esm.sh/')
    ? { url: 'data:text/javascript,export const createClient = () => ({})', shortCircuit: true }
    : next(specifier, context));
`)}`);

process.env.TZ = 'Europe/Istanbul';   // CI UTC'de çalışır; hata yalnızca Türkiye saatinde görünür
const RealDate = Date;
let now = null;
globalThis.Date = class extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(now ?? RealDate.now()); }
  static now() { return now ?? RealDate.now(); }
};
const at = (iso) => { now = RealDate.parse(iso); };

globalThis.document.addEventListener = () => {};   // ortak görünüm parçaları yüklenirken olay dinler
const { DB } = await import('../assets/js/data.js');
const { addDays } = await import('../assets/js/util.js');
const store = await import('../assets/js/store.js');
const { parseCSV } = await import('../assets/js/views/ayarlar.js');

test('CSV: Türkiye’de 01:00 iken bugünün işlemi alınır, yarının işlemi reddedilir', () => {
  DB.byCode.set('AAA', { code: 'AAA' });
  at('2030-05-03T01:00:00+03:00');   // UTC'de 2 Mayıs 22:00
  const { rows, errors } = parseCSV('AAA;03.05.2030;AL;10;4\nAAA;04.05.2030;AL;10;4');
  assert.deepEqual(rows.map((row) => row.date), ['2030-05-03']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^2\. satır: tarih gelecekte/);
});

test('Yedek tarihi Türkiye günüyle yazılır ve geçen gün aynı günle sayılır', () => {
  at('2030-05-03T01:00:00+03:00');
  store.exportJSON();
  assert.equal(store.settings().lastBackup, '2030-05-03');
  assert.equal(store.daysSinceBackup(), 0);
  at('2030-05-03T23:30:00+03:00');
  assert.equal(store.daysSinceBackup(), 0);
  at('2030-05-04T00:30:00+03:00');   // UTC'de hâlâ 3 Mayıs
  assert.equal(store.daysSinceBackup(), 1);
});

test('Tarihe gün ekleyip çıkarmak Türkiye saatinde bir gün kaymaz', () => {
  assert.equal(new Date(2030, 0, 1).getTimezoneOffset(), -180, 'deneme Türkiye saatinde çalışmalı');
  assert.equal(addDays('2030-06-30', -30), '2030-05-31');
  assert.equal(addDays('2030-05-03', 0), '2030-05-03');
  assert.equal(addDays('2029-12-31', 1), '2030-01-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
});
