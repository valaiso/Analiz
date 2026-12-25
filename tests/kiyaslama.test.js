// Kıyaslama grafiği: çizgi uçlarındaki yazıların yeri, kıyasa dokunma ve listenin sırası.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

document.addEventListener = () => {}; // görünüm dosyaları yüklenirken tıklama dinleyicisi ekler
const { spreadLabels } = await import('../assets/js/charts.js');
const { pressBench, rankRates } = await import('../assets/js/views/kiyaslama.js');
const { pctFixed } = await import('../assets/js/util.js');
const { sameMoney } = await import('../assets/js/insights.js');

test('Çizgi ucu yazıları: yer varsa noktasında kalır, sıkışanlar ortalanarak açılır', () => {
  assert.deepEqual(spreadLabels([200, 50, 120], 16, 0, 300), [200, 50, 120]);
  assert.deepEqual(spreadLabels([100, 100], 16, 0, 300), [92, 108]);
  assert.deepEqual(spreadLabels([], 16, 0, 300), []);
});

test('Çizgi ucu yazıları: hiçbiri üst üste binmez, sırası bozulmaz, alandan taşmaz', () => {
  let seed = 5;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let round = 0; round < 500; round += 1) {
    const points = Array.from({ length: 1 + Math.floor(random() * 9) }, () => 12 + random() * (round % 2 ? 252 : 30));
    const out = spreadLabels(points, 16, 12, 264);
    const order = points.map((_, i) => i).sort((a, b) => points[a] - points[b] || a - b);
    order.forEach((index, row) => {
      assert.ok(out[index] >= 12 - 1e-9 && out[index] <= 264 + 1e-9, `${out[index]} alanın dışında`);
      if (row) assert.ok(out[index] - out[order[row - 1]] >= 16 - 1e-9, `${points} → ${out}`);
    });
  }
});

test('Kıyasa dokunma: kapalı açılıp renklenir, gri renklenir, renkli kapanır', () => {
  let state = { shown: new Set(['BIST100', 'GRAMALTIN']), focus: 'BIST100' };
  state = pressBench(state, 'TUFE');
  assert.deepEqual([[...state.shown], state.focus], [['BIST100', 'GRAMALTIN', 'TUFE'], 'TUFE']);
  state = pressBench(state, 'GRAMALTIN');
  assert.deepEqual([[...state.shown], state.focus], [['BIST100', 'GRAMALTIN', 'TUFE'], 'GRAMALTIN']);
  state = pressBench(state, 'GRAMALTIN');
  assert.deepEqual([[...state.shown], state.focus], [['BIST100', 'TUFE'], null]);
});

test('Sıralama: en yüksek getiri üstte, rakamı olmayanlar altta ve kendi sırasında', () => {
  const rows = [['a', null], ['b', -4], ['c', 5.5], ['d', null], ['e', 0]].map(([key, rate]) => ({ key, rate }));
  assert.deepEqual(rankRates(rows).map((row) => row.key), ['c', 'e', 'b', 'a', 'd']);
});

test('Sabit ondalıklı yüzde: işaret yuvarlanmış değere göre yazılır', () => {
  assert.deepEqual([5, -4, 0.04, -0.04, 1234.56, null].map((v) => pctFixed(v, 1)), ['+%5,0', '−%4,0', '%0,0', '%0,0', '+%1.234,6', '—']);
});

test('Aynı parayı başka yere koysaydım: başlangıç değeri ilk gün, sonradan gelen para kendi gününde gider', () => {
  const history = { '2030-01-01': 1000, '2030-01-10': 1550, '2030-01-20': 1470 };
  const flows = [{ date: '2029-12-30', amount: 999 }, { date: '2030-01-10', amount: 500 }, { date: '2030-01-15', amount: -100 }, { date: '2030-01-21', amount: 70 }];
  const price = { '2030-01-01': 100, '2030-01-10': 125, '2030-01-15': 80, '2030-01-20': 120 };
  const real = sameMoney(history, flows);
  assert.deepEqual([real.value, real.invested, real.gain], [1470, 1400, 70]);
  const other = sameMoney(history, flows, (date) => price[date]);
  assert.equal(other.invested, 1400);
  assert.ok(Math.abs(other.value - (1200 + 480 - 150)) < 1e-9, String(other.value));
  assert.ok(Math.abs(other.gainPct - (130 / 1400) * 100) < 1e-9);
});

test('Aynı parayı başka yere koysaydım: seçenek portföyle aynı getiriyi verseydi sonuç da aynı çıkar', () => {
  let seed = 9;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const history = { '2030-01-01': 5000 }, level = { '2030-01-01': 1 }, flows = [];
  let last = '2030-01-01';
  for (let day = 2; day <= 28; day += 1) {
    const date = `2030-01-${String(day).padStart(2, '0')}`, growth = 0.97 + random() * 0.06, amount = random() < 0.3 ? Math.round(random() * 2000 - 600) : 0;
    history[date] = history[last] * growth + amount;
    level[date] = level[last] * growth;
    if (amount) flows.push({ date, amount });
    last = date;
  }
  const real = sameMoney(history, flows), same = sameMoney(history, flows, (date) => level[date]);
  assert.ok(flows.length > 3 && Math.abs(real.value - same.value) < 1e-6, `${real.value} ≠ ${same.value}`);
});

test('Aynı parayı başka yere koysaydım: kayıt ya da fiyat yoksa satır çıkmaz', () => {
  assert.equal(sameMoney({}, []), null);
  assert.equal(sameMoney({ '2030-01-01': 10 }, []), null);
  assert.equal(sameMoney({ '2030-01-01': 10, '2030-01-02': 11 }, [], (date) => (date === '2030-01-01' ? null : 5)), null);
});
