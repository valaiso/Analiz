// Bulut portföyü tek parça yazar: eski durumu tutan başka bir cihaz yazınca öbür cihazda eklenen
// tahvil kayboluyordu (Aralık 2026). Tahviller kayıt kayıt birleştirilir. Kayıtlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const store = await import('../assets/js/store.js');
const reset = () => { for (const bond of store.bonds()) store.removeBond(bond.id); store.importJSON(JSON.stringify({ ...store.getState(), bonds: [], deletedBondIds: [] })); };
const example = (isin = 'TRT010199T11') => ({ kind: 'tahvil', isin, currency: 'TRY', nominal: 1000, paid: 1050, buyDate: '2030-03-02', maturity: '2031-12-29', couponRate: 15 });

test('Başka cihazın eski yazımı tahvili silmez: bulutta olmayan tahvil korunur', () => {
  reset();
  const bond = store.addBond(example());
  // Eski cihazın durumu: hiç tahvil yok, silme kaydı da yok.
  const stale = { bonds: [], deletedBondIds: [] };
  assert.equal(store.mergeBondsFrom(stale), false);
  assert.deepEqual(store.bonds().map((b) => b.id), [bond.id]);
});

test('Başka cihazda eklenen tahvil bu cihaza gelir', () => {
  reset();
  const mine = store.addBond(example('TRT010199T11'));
  const theirs = { ...example('TRT020299T22'), id: 'baska-cihaz', coupons: [], updatedAt: Date.now() };
  assert.equal(store.mergeBondsFrom({ bonds: [theirs] }), true);
  assert.deepEqual(store.bonds().map((b) => b.id).sort(), [mine.id, 'baska-cihaz'].sort());
});

test('Bir cihazda silinen tahvil öbür cihazdan geri gelmez; öbür cihazda da silinir', () => {
  reset();
  const bond = store.addBond(example());
  const copy = JSON.parse(JSON.stringify(bond));
  store.removeBond(bond.id);
  // Eski cihaz tahvili hâlâ tutuyor.
  store.mergeBondsFrom({ bonds: [copy] });
  assert.equal(store.bonds().length, 0);
  // Öbür yönde: bu cihaz tutuyor, diğeri silmiş.
  reset();
  const kept = store.addBond(example());
  assert.equal(store.mergeBondsFrom({ bonds: [], deletedBondIds: [kept.id] }), true);
  assert.equal(store.bonds().length, 0);
});

test('İki cihazda da olan tahvilde son değiştirilen kalır (kupon kaybolmaz)', async () => {
  reset();
  const bond = store.addBond(example());
  const old = JSON.parse(JSON.stringify(bond));
  await new Promise((r) => setTimeout(r, 5));
  store.updateBond(bond.id, { coupons: [{ date: '2030-06-30', amount: 150 }] });
  // Eski sürüm bu cihazdakini ezmez.
  store.mergeBondsFrom({ bonds: [old] });
  assert.equal(store.bonds()[0].coupons.length, 1);
  // Öbür cihazdaki daha yeni sürüm alınır.
  const newer = { ...store.bonds()[0], sale: { date: '2030-09-01', amount: 1100 }, updatedAt: Date.now() + 1000 };
  store.mergeBondsFrom({ bonds: [newer] });
  assert.deepEqual(store.bonds()[0].sale, { date: '2030-09-01', amount: 1100 });
});

test('Silme kaydı ve tahviller buluta giden durumda yer alır', () => {
  reset();
  const bond = store.addBond(example());
  store.removeBond(bond.id);
  const state = store.getState();
  assert.ok(state.deletedBondIds.includes(bond.id));
  assert.ok(Array.isArray(state.bonds));
});
