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
const ATLAS = {
  atlas: { 'data-theme': 'light', 'data-palette': 'atlas' },
  'atlas-gece': { 'data-theme': 'dark', 'data-palette': 'atlas' },
  'atlas-grafit': { 'data-theme': 'dark', 'data-palette': 'atlas', 'data-tone': 'grafit' },
};
const GRAFIT = { 'data-theme': 'dark', 'data-palette': 'grafit' };
const REMOVED = ['mavi', 'yesil', 'mor'];

/** <html> öğesinin yerine geçer; index.html'deki başlangıç öznitelikleriyle kurulur. */
function fakeRoot() {
  const attrs = { 'data-theme': 'dark', 'data-palette': 'grafit' };
  return {
    attrs,
    setAttribute: (name, value) => { attrs[name] = value; },
    removeAttribute: (name) => { delete attrs[name]; },
  };
}

function applied(palette, root = fakeRoot()) {
  store.setSetting('palette', palette);
  const bar = {};
  document.documentElement = root;
  document.querySelector = () => ({ setAttribute: (name, value) => { bar[name] = value; } });
  applyTheme();
  return { attrs: root.attrs, bar: bar.content };
}

/** Bir temanın renk değişkenleri (Ayarlar'daki önizlemeyle aynı blokta yazılır). */
function palette(key) {
  const block = `${css}${atlasCss}`.match(new RegExp(`\\.theme-preview\\[data-palette="${key}"\\] \\{([^}]*)\\}`))[1];
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('Ana tema Grafit: seçim yoksa, tanınmıyorsa ya da kaldırılmış bir temaysa Grafit geçerli', () => {
  assert.equal(currentTheme().key, 'grafit');
  for (const key of ['bilinmeyen', ...REMOVED]) {
    assert.deepEqual(applied(key).attrs, GRAFIT, key);
    assert.equal(currentTheme().key, 'grafit', key);
    assert.equal(isAtlas(), false, key);
  }
  assert.match(html, /<html lang="tr" data-theme="dark" data-palette="grafit">/);
});

test('Ayarlardaki temalar: Grafit, Atlas, Atlas Gece ve Atlas Grafit', () => {
  assert.deepEqual(THEMES.map((theme) => theme.label), ['Grafit', 'Atlas', 'Atlas Gece', 'Atlas Grafit']);
  for (const { key } of THEMES) {
    assert.ok(`${css}${atlasCss}`.includes(`.theme-preview[data-palette="${key}"]`), `${key}: önizleme rengi`);
  }
});

test('Atlas üç renktedir; düzeni yalnızca onlarda açılır ve temadan temaya geçince önceki temanın izi kalmaz', () => {
  const root = fakeRoot();
  for (const key of ['atlas-grafit', 'atlas-gece', 'atlas-grafit', 'atlas', 'atlas-grafit', 'grafit', 'atlas']) {
    assert.deepEqual(applied(key, root).attrs, ATLAS[key] || GRAFIT, key);
    assert.equal(isAtlas(), key !== 'grafit', key);
  }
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
  for (const stored of [null, '', 'bozuk|kayıt', ...REMOVED, 'mavi|dark', 'mor|auto']) assert.deepEqual(firstPaint(stored), GRAFIT, String(stored));
  for (const { key } of THEMES) {
    const { attrs } = applied(key);
    assert.deepEqual(firstPaint(localStorage.getItem(THEME_KEY)), attrs, key);
    assert.deepEqual(firstPaint(`${key}|auto`), attrs, `${key}: eski biçimli kayıt`);
  }
});

test('Grafit: yazılar okunur, üst çubuk zeminle aynı renktedir', () => {
  const p = palette('grafit');
  for (const ink of ['--text', '--text-dim', '--up', '--down', '--warn']) {
    for (const ground of ['--bg', '--surface', '--surface-2']) {
      assert.ok(contrast(p[ink], p[ground]) >= 4.5, `${ink} / ${ground} ${contrast(p[ink], p[ground]).toFixed(2)}`);
    }
  }
  assert.ok(contrast(p['--accent'], p['--surface']) >= 4.5, 'vurgu / kart');
  assert.ok(contrast(p['--on-accent'], p['--accent']) >= 3.7, 'düğme yazısı');
  assert.equal(THEMES.find((theme) => theme.key === 'grafit').bar, p['--bg'], 'üst çubuk');
});

test('Atlas: yazılar üç renkte de okunur; telefonun üst çubuğu menüyle aynı renktedir', () => {
  const names = Object.keys(palette('atlas')).sort();
  for (const key of Object.keys(ATLAS)) {
    const p = palette(key);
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

test('Atlas Grafit: sınıf ve grafik renkleri Grafit temasıyla aynıdır; bantta Atlas yeşili kalmaz', () => {
  const [graphite, tone] = [palette('grafit'), palette('atlas-grafit')];
  for (const name of Object.keys(graphite)) {
    if (/^--(bg|surface|fon|hisse|etf|kripto|nakit|diger|tahvil|c\d|shade\d)/.test(name)) assert.equal(tone[name], graphite[name], name);
  }
  const rule = atlasCss.match(/html\[data-palette="atlas"\]\[data-tone="grafit"\] \{([^}]*)\}/)[1];
  const own = Object.fromEntries([...rule.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  // Yedek renkle yazılmış her değişken (var(--ad, #yeşil)) burada karşılığını bulmalı.
  const fallbacks = new Set([...atlasCss.matchAll(/var\((--[\w-]+), ?[^)]/g)].map((m) => m[1]));
  assert.ok(fallbacks.size >= 12, `${fallbacks.size} değişken`);
  for (const name of fallbacks) assert.ok(own[name], `${name} Atlas Grafit'te tanımsız: yeşil kalır`);
  // Bandın koyu ve açık ucunda yazılar okunur.
  for (const ground of tone['--hero'].match(/#[0-9a-f]{6}/g)) {
    for (const ink of ['--band-text', '--band-warm', '--band-up', '--band-down']) assert.ok(contrast(own[ink], ground) >= 4.5, `${ink} / ${ground}`);
  }
  assert.ok(contrast('#ffffff', own['--button']) >= 4.5, 'düğme yazısı');
});
