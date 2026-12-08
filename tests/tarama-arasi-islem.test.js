// İki Midas taraması arasında alınan/satılan varlığın kârı-zararı para giriş/çıkışı sanılmaz
// (Aralık 2026: ara dönemde zararına satılan hisse "Hesaptan para çekildi mi?" sorusu açtırdı).
// Tutarlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { unexplainedChange } = await import('../assets/js/asset-groups.js');
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

const baseline = (units, unitTRY, cash) => ({
  units, unitTRY, frozenValue: 0,
  total: cash + Object.entries(units).reduce((sum, [code, u]) => sum + u * unitTRY[code], 0),
});

test('Aradaki dönemde zararına satılan hisse: fark para çekme değil, zarar', () => {
  const before = baseline({ FON: 1000, HISSE: 100 }, { FON: 10, HISSE: 20 }, 50);
  // Hisse 18'den satıldı (−₺200), fon 10 → 10,1 (+₺100). Nakit 50 + 1800.
  const after = baseline({ FON: 1000 }, { FON: 10.1 }, 1850);
  const old = unexplainedChange(before, after);
  near(old.amount, -200); // eski hesap: satış zararını açıklayamıyordu
  const fixed = unexplainedChange(before, after, [{ code: 'HISSE', type: 'SAT', units: 100, price: 18, account: 'stock' }]);
  near(fixed.amount, 0);
  near(fixed.market, -100);
});

test('Satılan ABD ETF: dolar fiyatı işlem günü kuruyla, komisyon zarar sayılır', () => {
  const before = baseline({ ETF: 2 }, { ETF: 100 * 40 }, 0);
  // 95 dolardan, kur 41 → 7790 TL; 1 dolar komisyon (41 TL).
  const after = baseline({}, {}, 2 * 95 * 41 - 41);
  const change = unexplainedChange(before, after,
    [{ code: 'ETF', type: 'SAT', units: 2, price: 95, fee: 1, fx: 41, account: 'stock' }]);
  near(change.amount, 0);
});

test('Aradaki alımın sonraki fiyat kazancı para girişi sanılmaz; gerçek para girişi yine bulunur', () => {
  const before = baseline({ FON: 100 }, { FON: 10 }, 5000);
  // 500 adet 10'dan alındı, fiyat 11 oldu; ayrıca ₺3.000 yatırıldı.
  const after = baseline({ FON: 600 }, { FON: 11 }, 5000 - 5000 + 3000);
  const change = unexplainedChange(before, after, [{ code: 'FON', type: 'AL', units: 500, price: 10, account: 'stock' }]);
  near(change.amount, 3000);
  near(change.market, 600);
});

test('Emirler adetle tutmuyorsa (eksik işlem) eski hesaba dönülür', () => {
  const before = baseline({ FON: 100 }, { FON: 10 }, 0);
  const after = baseline({ FON: 300 }, { FON: 11 }, 0);
  const change = unexplainedChange(before, after, [{ code: 'FON', type: 'AL', units: 50, price: 10, account: 'stock' }]);
  near(change.market, 100);
});

test('Yeni alınmış, emri okunmamış hisse: alıştan beri kazancı Midas maliyetiyle hesaplanır', () => {
  const before = baseline({ FON: 100 }, { FON: 10 }, 20000);
  // 1000 adet 10,00'dan alındı (emir okunmadı), şimdi 10,20; Midas ort. maliyet 10,00.
  const after = { ...baseline({ FON: 100, YENI: 1000 }, { FON: 10, YENI: 10.2 }, 10000), costTRY: { YENI: 10000 } };
  const change = unexplainedChange(before, after);
  assert.ok(Math.abs(change.amount) < 0.01, String(change.amount));
  near(change.market, 200);
});
