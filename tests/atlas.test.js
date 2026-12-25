// Atlas düzeni (views/atlas.js) sayfaları bölüm başlıklarından tanıyıp yeniden dizer. Buradaki testler başlıkların
// yerinde durduğunu, Atlas stillerinin öbür temalara sızmadığını ve özet rakamlarını denetler. Tutarlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

document.addEventListener = () => {}; // görünüm dosyaları yüklenirken tıklama dinleyicisi ekler
const { DB } = await import('../assets/js/data.js');
const store = await import('../assets/js/store.js');
const groups = await import('../assets/js/asset-groups.js');
const { bondPositionRows } = await import('../assets/js/bonds.js');
const { summarizeClasses, accountSummary } = await import('../assets/js/account-summary.js');
const { TITLES } = await import('../assets/js/views/atlas.js');

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const near = (actual, expected, eps = 0.01) => assert.ok(Math.abs(actual - expected) <= eps, `${actual} ≠ ${expected}`);
const atlasCss = read('assets/css/atlas.css');

test('Atlas’ın aradığı bölüm başlıkları görünümlerde duruyor', () => {
  const sources = readdirSync(new URL('../assets/js/views/', import.meta.url))
    .filter((name) => name.endsWith('.js') && !name.startsWith('atlas')).map((name) => read(`assets/js/views/${name}`)).join('\n');
  for (const [view, titles] of Object.entries(TITLES)) for (const title of Object.values(titles)) {
    assert.ok(new RegExp(`['"\`>]${title.replace(/[/().]/g, '\\$&')}`).test(sources), `${view}: "${title}" başlığı bulunamadı`);
  }
});

test('Atlas stilleri öbür temalara sızmaz: her kural Atlas seçimine ya da Atlas’ın kendi öğelerine bağlı', () => {
  const plain = atlasCss.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\('data:[^']*'\)/g, 'url()').replace(/@font-face\s*\{[^}]*\}/g, '');
  const own = /^(html(\[data-theme="\w+"\])?\[data-palette="atlas"\]|\.at-|\.theme-preview\[data-palette="atlas(-gece|-grafit)?"\]|\.topbar-brand$|#settingsBtn$)/;
  // Parantez içindeki virgüller (:is(a, b)) seçici ayırmaz.
  const split = (text) => {
    const parts = [''];
    let depth = 0;
    for (const char of text) {
      if (char === '(') depth += 1;
      if (char === ')') depth -= 1;
      if (char === ',' && !depth) parts.push(''); else parts[parts.length - 1] += char;
    }
    return parts.map((part) => part.trim()).filter(Boolean);
  };
  const selectors = [...plain.matchAll(/([^{}]+)\{/g)].map((match) => match[1].trim()).filter((text) => !text.startsWith('@')).flatMap(split);
  assert.ok(selectors.length > 150);
  assert.deepEqual(selectors.filter((selector) => !own.test(selector)), []);
  assert.equal((plain.match(/\{/g) || []).length, (plain.match(/\}/g) || []).length, 'açılan ve kapanan süslü parantezler');
});

test('Sayfanın bütün CSS dosyaları yayındaki sürümleme listesinde; Atlas’ın dosyaları yerinde', () => {
  const html = read('index.html');
  const update = read('scripts/update.py');
  for (const [, path] of html.matchAll(/href="(assets\/css\/[^"]+)"/g)) {
    assert.ok(update.includes(`("href", "${path}")`), `${path} update.py listesinde yok`);
  }
  assert.ok(html.indexOf('atlas.css') > html.indexOf('themes.css'), 'atlas.css en sonda yüklenir');
  for (const [, path] of atlasCss.matchAll(/url\('(?!data:)([^']+)'\)/g)) {
    assert.ok(existsSync(new URL(path, new URL('../assets/css/', import.meta.url))), `${path} bulunamadı`);
  }
});

const row = (code, kind, value, extra = {}) => ({ code, kind, marketValueTRY: value, ...extra });

test('Sınıf özeti: toplam = varlıklar + tahvil + nakit, paylar 100’e tamamlanır, tasfiyedeki fon sayılmaz', () => {
  const summary = summarizeClasses({
    rows: [row('AAA', 'US_ETF', 3000), row('BBB', 'BIST_STOCK', 5000), row('CCC', 'BIST_STOCK', 1000), row('DON', 'FUND', 800, { frozen: true })],
    bondRows: [row('TRT010199T11', 'BOND', 600, { label: 'TL tahvil' })],
    cash: 400,
  });
  near(summary.total, 10000);
  assert.deepEqual(summary.classes.map((item) => [item.label, item.value]), [['Hisse', 6000], ['ETF', 3000], ['Tahvil', 600], ['Nakit', 400]]);
  near(summary.classes.reduce((sum, item) => sum + item.share, 0), 100, 1e-9);
  assert.deepEqual(summary.assets.map((item) => item.name), ['BBB', 'AAA', 'CCC', 'TL tahvil']);
});

test('Sınıf özeti: nakit yoksa ya da eksiyse satırı çıkmaz; boş hesapta sıfıra bölünmez', () => {
  const summary = summarizeClasses({ rows: [row('AAA', 'US_ETF', 3000)], cash: -50 });
  assert.deepEqual(summary.classes.map((item) => [item.label, item.share]), [['ETF', 100]]);
  assert.equal(summary.cash, 0);
  assert.deepEqual(summarizeClasses({ rows: [] }), { total: 0, cash: 0, assets: [], classes: [] });
});

test('Hesap özeti: tarama yoksa yok; varsa Midas toplamına tahvil eklenmiş hâliyle aynı', () => {
  DB.calendar = ['2030-05-14', '2030-05-15'];
  DB.indexOf = new Map(DB.calendar.map((day, index) => [day, index]));
  DB.benchmarks = { USDTRY: { values: [50, 50] } };
  assert.equal(accountSummary('2030-05-15'), null);
  store.saveMidasAccountSnapshot({
    capturedAt: '2030-05-15T10:00:00.000Z', positionsCaptured: true, positionsSource: 'midas-visible-v1',
    positions: [{ code: 'ETFX', units: 2, price: 100, currency: 'USD', name: 'Örnek ETF' }],
    summary: { totalValue: 2 * 100 * 50 + 5000, tryCash: 5000 },
  });
  store.addBond({
    kind: 'tahvil', isin: 'TRT010199T11', name: 'Hazine Devlet Tahvili', currency: 'TRY', nominal: 2000, paid: 2100,
    buyDate: '2030-03-02', maturity: '2031-12-29', issueDate: '2030-01-01', couponRate: 15, coupons: [],
  });
  const summary = accountSummary('2030-05-15');
  const rows = groups.addSiteMarketMetrics(groups.currentMidasPositions());
  const bonds = bondPositionRows('2030-05-15').reduce((sum, item) => sum + item.marketValueTRY, 0);
  assert.ok(bonds > 0);
  near(summary.total, groups.midasStockAccountValue(rows).total + bonds);
  assert.equal(summary.classes.at(-1).label, 'Nakit');
  near(summary.cash, 5000);
});
