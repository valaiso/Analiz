// Midas varlık listesinin denetimi: emir geçmişi tablosundan okunan ya da eksik gelen liste reddedilir, önceki doğru okuma
// kalır (25 Aralık 2026: temerrütteki fon listeden düşünce değeri nakit sanıldı). Kodlar ve tutarlar uydurmadır.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { judgePositions, readFromOrders } = await import('../assets/js/midas-merge.js');
const { readProblems } = await import('../assets/js/trade-checks.js');
const store = await import('../assets/js/store.js');
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const cells = (...headers) => headers.map((header) => ({ header, raw: '', selected: '' }));
const POSITION_CELLS = cells('Varlık', 'Adet', 'Fiyat', 'Ort. Maliyet', 'Dağılım', 'Günlük getiri');
const ORDER_CELLS = cells('Varlık', 'Durum', 'Emir tipi', 'Alış/satış', 'Adet', 'Toplam', 'Fiyat', 'Emir tarihi');
const asset = (code, units, price, extra = {}) => ({ code, units, price, currency: 'TRY', domCells: POSITION_CELLS, ...extra });
const order = (code, units, price) => asset(code, units, price, { domCells: ORDER_CELLS });
const sale = (code, units, date = '2030-05-06') => ({ code, units, price: 1, type: 'SAT', date });

// Temerrütteki fon 100.000, para piyasası fonu 50.000, hisse 10.000, ETF 2 × 100 $ (kur 40), nakit 500.
const FROZEN = asset('DONUK', 40000, 2.5);
const FUND = asset('PARAF', 10000, 5);
const STOCK = asset('HISSE', 100, 100);
const ETF = asset('ETFXX', 2, 100, { currency: 'USD' });
const prior = { positionsCaptured: true, positions: [FROZEN, FUND, STOCK, ETF], summary: { totalValue: 168500, tryCash: 500 } };
const judge = (positions, summary, trades = [[], []], extra = {}) => judgePositions({
  positions, summary, prior, since: '2030-05-05', trades, usdRate: 40, ...extra });

test('Emir geçmişi tablosundan okunan liste varlık listesi sayılmaz', () => {
  assert.equal(readFromOrders([order('PARAF', 4, 5)]), true);
  assert.equal(readFromOrders(prior.positions), false);
  assert.equal(readFromOrders(null), false);
  assert.deepEqual(judge([order('PARAF', 4, 5), order('HISSE', 77, 100)], { totalValue: 168600, tryCash: 500 }), { reason: 'emir', codes: [] });
});

test('Temerrütteki fon satılmadan listeden düşer ve değeri nakde eklenirse liste reddedilir', () => {
  assert.deepEqual(judge([FUND, STOCK, ETF], { totalValue: 168500, tryCash: 500 }), { reason: 'eksik', codes: ['DONUK'] });
  // Adedi satılmadan küçülen varlık da eksiktir (emir satırındaki adet eldeki adet sanılmış).
  assert.deepEqual(judge([FROZEN, asset('PARAF', 4, 5), STOCK, ETF], { totalValue: 168500, tryCash: 500 }), { reason: 'eksik', codes: ['PARAF'] });
  // Midas'ın toplamı okunamadıysa da kabul edilmez.
  assert.equal(judge([FUND, STOCK, ETF], null)?.reason, 'eksik');
});

test('Gerçek değişiklikler reddedilmez: satış, fonun ödenmesi, alış, fiyat hareketi ve ilk okuma', () => {
  assert.equal(judge(prior.positions, prior.summary), null);
  // Satılan hisse: satış bu okumada görünür, parası henüz takasta.
  assert.equal(judge([FROZEN, FUND, ETF], { totalValue: 168500, tryCash: 500 }, [[], [sale('HISSE', 100)]]), null);
  // Fonun parası Midas'a nakit ödendi ya da bankaya çıktı.
  assert.equal(judge([FUND, STOCK, ETF], { totalValue: 168500, tryCash: 100500 }), null);
  assert.equal(judge([FUND, STOCK, ETF], { totalValue: 68500, tryCash: 500 }), null);
  // Satış parası takasta ya da dolar olarak duruyor.
  assert.equal(judge([FROZEN, FUND, ETF], { totalValue: 168500, tryCash: 500, trySettlement: 10000 }), null);
  assert.equal(judge([FROZEN, FUND, STOCK], { totalValue: 168500, tryCash: 500, usdBalance: 200 }), null);
  // Nakitle alış ve fiyat artışı.
  assert.equal(judge([FROZEN, FUND, { ...STOCK, units: 105, price: 110 }, ETF], { totalValue: 170050, tryCash: 0 }), null);
  // İlk okuma, önceki okuması hatalı olan hesap ve kuru bilinmeyen gün.
  assert.equal(judge([FUND], { totalValue: 168500 }, [], { prior: null }), null);
  assert.equal(judge(prior.positions, prior.summary, [], { prior: { positionsCaptured: true, positions: [order('SATIL', 500, 100)] } }), null);
  assert.equal(judge([FUND], { totalValue: 168500 }, [], { usdRate: null }), null);
});

test('Önceki okumadan eski bir satış, kaybolan varlığı açıklamaz', () => {
  assert.equal(judge([FROZEN, FUND, ETF], { totalValue: 168500, tryCash: 500 }, [[sale('HISSE', 100, '2030-05-01')], []])?.reason, 'eksik');
});

test('Hatalı ya da okunamayan liste kayda yazılmaz: önceki varlıklar ve onların toplamı birlikte kalır', () => {
  localStorage.clear();
  store.resetAll();
  const save = (positions, totalValue, at, captured = true) => store.saveMidasAccountSnapshot({
    capturedAt: at, summary: { totalValue }, positions, positionsCaptured: captured });
  save(prior.positions, 168500, '2030-05-05T10:00:00.000Z');
  for (const [positions, captured, at] of [[[order('PARAF', 4, 5)], true, '2030-05-06T10:00:00.000Z'], [[], false, '2030-05-07T10:00:00.000Z']]) {
    save(positions, 169900, at, captured);
    const now = store.getMidasAccountSnapshot();
    assert.deepEqual(now.positions.map((row) => row.code), ['DONUK', 'PARAF', 'HISSE', 'ETFXX']);
    assert.equal(now.summary.totalValue, 168500);
    assert.equal(now.stockCapturedAt, '2030-05-05T10:00:00.000Z');
    assert.equal(now.stockScanFailedAt, at);
    assert.equal(store.getState().midasPositionsCloud.positions.length, 4);
  }
  save([FROZEN], 100500, '2030-05-08T10:00:00.000Z');
  assert.equal(store.getMidasAccountSnapshot().summary.totalValue, 100500);
  assert.equal(store.getMidasAccountSnapshot().stockScanFailedAt, null);
});

test('Reddedilen liste veri kontrolünde söylenir', () => {
  const [text] = readProblems({ complete: false, wrongList: 'emir' });
  assert.match(text, /varlık listesi okunamadı/);
  assert.match(text, /hiçbir şey kaydedilmedi/);
});

test('Atlas bandı, toplamın neyi içerdiğini (tasfiyede … hariç) eski özet bandından alıp gösterir', () => {
  assert.match(read('assets/js/views/panel-hero.js'), /class: 'hero-sub' \}[\s\S]{0,200}tasfiyede \$\{tl\(frozenValue\)\} hariç/);
  assert.match(read('assets/js/views/atlas.js'), /querySelector\('\.hero-sub:not\(\.hero-day-note\)'\)[\s\S]*class: 'at-scope at-amount'/);
  assert.match(read('assets/js/views/atlas.js'), /summary\.dayNote \? h\('p', \{ class: 'at-scope' \}/);
});
