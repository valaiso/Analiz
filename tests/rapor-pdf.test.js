// Rapor sayfası yazdırılırken (PDF) yalnızca rapor çıkmalı: sayfanın üstüne konan fiyat uyarısı PDF'e basılırsa
// rapor iki yerine üç sayfa olur.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Fiyat gecikmesi ve tatil uyarısı PDF’e basılmaz', () => {
  const body = read('assets/js/app.js').match(/function stalenessNotice\(\) \{[\s\S]*?\n\}/)[0];
  const classes = [...body.matchAll(/class: '([^']+)'/g)].map((match) => match[1]);
  assert.equal(classes.length, 2);
  for (const name of classes) assert.ok(name.split(' ').includes('no-print'), name);
  assert.match(read('assets/css/style.css'), /@media print \{[\s\S]*?\.no-print[^{]*\{ display: none !important; \}/);
});
