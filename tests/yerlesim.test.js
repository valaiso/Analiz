// Üst üste binme: alan haritasının kutuları, fon haritasındaki adlar ve dar ekranda taşan parçaların kuralları.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

document.addEventListener = () => {}; // görünüm dosyaları yüklenirken tıklama dinleyicisi ekler
const { treemapLayout } = await import('../assets/js/views/allocation-charts.js');
const { placeNames } = await import('../assets/js/charts.js');

const css = readFileSync(new URL('../assets/css/style.css', import.meta.url), 'utf8');
const randomFrom = (start) => { let seed = start; return () => (seed = (seed * 48271) % 2147483647) / 2147483647; };
const crossing = (a, b) => a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;
const groupsOf = (values) => values
  .map((rows) => ({ value: rows.reduce((sum, value) => sum + value, 0), rows: [...rows].sort((a, b) => b - a).map((marketValueTRY) => ({ marketValueTRY })) }))
  .sort((a, b) => b.value - a.value);

test('Alan haritası: hiçbir kutu başka bir kutunun üstüne binmez, çerçeveden taşmaz, kaybolmaz', () => {
  const random = randomFrom(11);
  for (let round = 0; round < 400; round += 1) {
    // Değerler bir liradan yüz binlere: bir fon hesabın çoğuyken yanında çok küçük varlıklar bulunabilir.
    const values = Array.from({ length: 1 + Math.floor(random() * 6) },
      () => Array.from({ length: 1 + Math.floor(random() * 9) }, () => 10 ** (random() * 5)));
    const [width, height] = [[270, 280], [328, 328], [366, 366], [700, 364], [1100, 460]][round % 5];
    const layout = treemapLayout(groupsOf(values), width, height);
    const cells = layout.flatMap((group) => group.cells);
    assert.equal(cells.length, values.flat().length, 'her varlığın bir kutusu olur');
    cells.forEach((cell, i) => {
      assert.ok(cell.w > 0 && cell.h > 0, 'kutu kaybolmaz');
      assert.ok(cell.x >= -1e-6 && cell.y >= -1e-6 && cell.x + cell.w <= width + 1e-6 && cell.y + cell.h <= height + 1e-6, 'çerçevenin içinde');
      for (const other of cells.slice(i + 1)) assert.ok(!crossing(cell, other), `${JSON.stringify(cell)} × ${JSON.stringify(other)}`);
    });
  }
});

test('Alan haritası: kutu büyüklüğü değerle orantılı, sınıf adı kutuların üstünde kalır', () => {
  const [fund, stock] = treemapLayout(groupsOf([[600, 200], [200]]), 400, 400);
  const area = (cell) => (cell.w + 2) * (cell.h + 2);
  assert.ok(Math.abs(area(fund.cells[0]) / area(fund.cells[1]) - 3) < 0.05);
  assert.equal(fund.labelH, 18);
  for (const group of [fund, stock]) assert.ok(group.cells.every((cell) => cell.y >= group.y + group.labelH));
});

test('Alan haritası: iç boşluk yalnızca yazılı kutuda (ince kutuyu şişirip komşusuna bindiriyordu)', () => {
  const [, base] = css.match(/\n\.treemap-cell \{([^}]*)\}/);
  assert.doesNotMatch(base, /padding|border:|min-width|min-height/);
  assert.match(css, /\.treemap-cell:not\(\.small\) \{ padding:/);
});

test('Fon haritası: aynı yerdeki fonların adları üst üste binmez ve grafiğin dışına çıkmaz', () => {
  const area = { right: 320, top: 0, bottom: 300 };
  const boxes = (points) => placeNames(points, area).map((spot, i) => {
    const w = points[i].text.length * 8.6;
    return { x: spot.anchor === 'start' ? spot.x : spot.x - w, y: spot.y - 11, w, h: 14 };
  });
  assert.deepEqual(placeNames([{ x: 100, y: 100, text: 'AAA' }], area), [{ x: 109, y: 93, anchor: 'start' }]);
  assert.equal(placeNames([{ x: 310, y: 100, text: 'AAA' }], area)[0].anchor, 'end');
  const random = randomFrom(7);
  for (let round = 0; round < 300; round += 1) {
    const [x, y] = [60 + random() * 250, 20 + random() * 270];
    const points = ['AAA', 'BBB', 'CCC', 'DDD'].slice(0, 1 + round % 4).map((text) => ({ x: x + random() * 3, y: y + random() * 3, text }));
    const placed = boxes(points);
    placed.forEach((box, i) => {
      assert.ok(box.x >= 0 && box.x + box.w <= area.right + 1e-6, 'grafiğin içinde');
      for (const other of placed.slice(i + 1)) assert.ok(!crossing(box, other), JSON.stringify([points, placed]));
    });
  }
});

test('Dar ekran: iki sütunlu düzen ekrandan geniş olmaz, uzun kâr/zarar rozeti alt satıra iner', () => {
  assert.match(css, /\.grid-2 \{[^}]*minmax\(min\(100%, 330px\), 1fr\)/);
  assert.match(css, /\.pl-badge \{ flex-wrap: wrap;[^}]*white-space: normal/);
});
