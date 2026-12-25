// Renk teması: seçim, sayfaya uygulanışı, açılıştaki ilk çizim ve renklerin okunurluğu.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = await import('../assets/js/store.js');
const { THEMES, THEME_KEY, currentTheme, applyTheme, isAtlas } = await import('../assets/js/theme.js');

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const html = read('index.html');
const css = read('assets/css/themes.css');
const atlasCss = read('assets/css/atlas.css');
const BLACK = ['grafit', 'yesil', 'mor'];
const ATLAS = { atlas: 'light', 'atlas-gece': 'dark' };

/** <html> öğesinin yerine geçer; index.html'deki başlangıç öznitelikleriyle kurulur. */
function fakeRoot() {
  const attrs = { 'data-theme': 'dark', 'data-palette': 'grafit' };
  return {
    attrs,
    setAttribute: (name, value) => { attrs[name] = value; },
    removeAttribute: (name) => { delete attrs[name]; },
  };
}

function applied(palette, mode) {
  store.setSetting('palette', palette);
  store.setSetting('theme', mode);
  const root = fakeRoot();
  const bar = {};
  document.documentElement = root;
  document.querySelector = () => ({ setAttribute: (name, value) => { bar[name] = value; } });
  applyTheme();
  return { attrs: root.attrs, bar: bar.content };
}

/** Bir temanın renk değişkenleri. */
function palette(key, { source = css, name = key, mode = 'dark' } = {}) {
  const block = source.match(new RegExp(`html\\[data-theme="${mode}"\\]\\[data-palette="${name}"\\][^{]*\\{([^}]*)\\}`))[1];
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('Ana tema Grafit: seçim yoksa ya da tanınmıyorsa Grafit geçerli', () => {
  assert.equal(currentTheme().key, 'grafit');
  store.setSetting('palette', 'bilinmeyen');
  assert.equal(currentTheme().key, 'grafit');
  assert.match(html, /<html lang="tr" data-theme="dark" data-palette="grafit">/);
});

test('Ayarlardaki temalar: Grafit, Mavi, Yeşil, Mor, Atlas ve Atlas Gece', () => {
  assert.deepEqual(THEMES.map((theme) => theme.label), ['Grafit', 'Mavi', 'Yeşil', 'Mor', 'Atlas', 'Atlas Gece']);
  for (const { key } of THEMES) {
    assert.ok(`${css}${atlasCss}`.includes(`.theme-preview[data-palette="${key}"]`), `${key}: önizleme rengi`);
  }
});

test('Atlas açık ve gece olarak iki temadır; gece/gündüz ayarından etkilenmez, düzeni yalnızca onlarda açılır', () => {
  for (const [key, mode] of Object.entries(ATLAS)) for (const setting of ['auto', 'light', 'dark']) {
    assert.deepEqual(applied(key, setting).attrs, { 'data-theme': mode, 'data-palette': 'atlas' });
    assert.equal(isAtlas(), true);
  }
  for (const key of [...BLACK, 'mavi']) {
    applied(key, 'auto');
    assert.equal(isAtlas(), false, key);
  }
});

test('Siyah temalar gece/gündüz ayarından etkilenmez; Mavi eski görünümü ve ayarı korur', () => {
  for (const key of BLACK) for (const mode of ['auto', 'light', 'dark']) {
    assert.deepEqual(applied(key, mode).attrs, { 'data-theme': 'dark', 'data-palette': key });
  }
  assert.deepEqual(applied('mavi', 'auto').attrs, {});
  assert.deepEqual(applied('mavi', 'light').attrs, { 'data-theme': 'light' });
  assert.deepEqual(applied('mavi', 'dark').attrs, { 'data-theme': 'dark' });
});

test('Açılıştaki ilk çizim (index.html) seçili temayla aynıdır', () => {
  const script = html.match(/\(function \(\) \{\s*var saved[\s\S]*?\}\)\(\);/)[0];
  const firstPaint = (stored) => {
    const root = fakeRoot();
    new Function('document', 'localStorage', script)({ documentElement: root }, {
      getItem: (key) => (key === THEME_KEY ? stored : null),
    });
    return root.attrs;
  };
  assert.deepEqual(firstPaint(null), { 'data-theme': 'dark', 'data-palette': 'grafit' });
  assert.deepEqual(firstPaint('bozuk|kayıt'), { 'data-theme': 'dark', 'data-palette': 'grafit' });
  for (const { key } of THEMES) for (const mode of ['auto', 'light', 'dark']) {
    const { attrs } = applied(key, mode);
    assert.deepEqual(firstPaint(localStorage.getItem(THEME_KEY)), attrs, `${key} · ${mode}`);
  }
});

test('Siyah temalar aynı değişkenleri tanımlar; yazılar okunur, üst çubuk zeminle aynı renktedir', () => {
  const names = Object.keys(palette('grafit')).sort();
  for (const key of BLACK) {
    const p = palette(key);
    assert.deepEqual(Object.keys(p).sort(), names, key);
    for (const ink of ['--text', '--text-dim', '--up', '--down', '--warn']) {
      for (const ground of ['--bg', '--surface', '--surface-2']) {
        assert.ok(contrast(p[ink], p[ground]) >= 4.5, `${key}: ${ink} / ${ground} ${contrast(p[ink], p[ground]).toFixed(2)}`);
      }
    }
    assert.ok(contrast(p['--accent'], p['--surface']) >= 4.5, `${key}: vurgu / kart`);
    assert.ok(contrast(p['--on-accent'], p['--accent']) >= 3.7, `${key}: düğme yazısı`);
    assert.equal(THEMES.find((theme) => theme.key === key).bar, p['--bg'], `${key}: üst çubuk`);
  }
});

test('Atlas: yazılar açıkta da gecede de okunur; telefonun üst çubuğu menüyle aynı renktedir', () => {
  const names = Object.keys(palette('atlas', { source: atlasCss, name: 'atlas', mode: 'light' })).sort();
  for (const [key, mode] of Object.entries(ATLAS)) {
    const p = palette(key, { source: atlasCss, name: 'atlas', mode });
    assert.deepEqual(Object.keys(p).sort(), names, key);
    for (const name of Object.keys(palette('grafit'))) {
      if (/^--(bg|surface|text|accent|on-accent|up|down|warn|border|teal)/.test(name)) assert.ok(p[name], `${key}: ${name} tanımsız`);
    }
    for (const ink of ['--text', '--text-dim', '--up', '--down', '--warn', '--accent']) {
      for (const ground of ['--bg', '--surface', '--surface-2']) {
        assert.ok(contrast(p[ink], p[ground]) >= 4.5, `${key}: ${ink} / ${ground} ${contrast(p[ink], p[ground]).toFixed(2)}`);
      }
    }
    for (const tone of ['up', 'down', 'warn', 'accent']) {
      assert.ok(contrast(p[`--${tone}`], p[`--${tone}-soft`]) >= 4.5, `${key}: ${tone} etiketi ${contrast(p[`--${tone}`], p[`--${tone}-soft`]).toFixed(2)}`);
    }
    assert.ok(contrast(p['--on-accent'], p['--accent']) >= 4.5, `${key}: düğme yazısı`);
    assert.equal(THEMES.find((theme) => theme.key === key).bar, p['--surface'], `${key}: üst çubuk`);
  }
});
