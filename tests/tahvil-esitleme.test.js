// Bulut portföyü tek parça yazar: eski durumu tutan başka bir cihaz yazınca öbür cihazda eklenen
// tahvil kayboluyordu (Aralık 2026). Tahviller kayıt kayıt birleştirilir. Kayıtlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { twoDevices, save, pull, blindWrite, tick } from './cihazlar.js';

const example = (isin = 'TRT010199T11') => ({ kind: 'tahvil', isin, currency: 'TRY', nominal: 1000, paid: 1050, buyDate: '2030-03-02', maturity: '2031-12-29', couponRate: 15 });

test('Başka cihazın eski yazımı tahvili silmez: bulutta olmayan tahvil korunur', async () => {
  const { A, B, cloud } = await twoDevices();
  save(cloud, A); pull(cloud, B);
  await tick();
  const bond = A.store.addBond(example());
  save(cloud, A);
  await tick();
  B.store.setSetting('riskFree', 41);
  blindWrite(cloud, B);
  assert.equal(pull(cloud, A), true);
  assert.deepEqual(A.store.bonds().map((b) => b.id), [bond.id]);
  assert.deepEqual(cloud.state.bonds.map((b) => b.id), [bond.id]);
});

test('Başka cihazda eklenen tahvil bu cihaza gelir', async () => {
  const { A, B, cloud } = await twoDevices();
  save(cloud, A); pull(cloud, B);
  const mine = A.store.addBond(example('TRT010199T11'));
  save(cloud, A);
  await tick();
  const theirs = B.store.addBond(example('TRT020299T22'));
  save(cloud, B);
  pull(cloud, A);
  for (const device of [A, B]) {
    assert.deepEqual(device.store.bonds().map((b) => b.id).sort(), [mine.id, theirs.id].sort());
  }
});

test('Bir cihazda silinen tahvil öbür cihazdan geri gelmez; öbür cihazda da silinir', async () => {
  const { A, B, cloud } = await twoDevices();
  const bond = A.store.addBond(example());
  save(cloud, A); pull(cloud, B);
  await tick();
  A.store.removeBond(bond.id);
  save(cloud, A);
  await tick();
  // B tahvili hâlâ tutuyor ve körlemesine yazıyor.
  B.store.setSetting('riskFree', 42);
  blindWrite(cloud, B);
  pull(cloud, A);
  assert.equal(A.store.bonds().length, 0);
  pull(cloud, B);
  assert.equal(B.store.bonds().length, 0);
});

test('İki cihazda da olan tahvilde son değiştirilen kalır (kupon kaybolmaz)', async () => {
  const { A, B, cloud } = await twoDevices();
  const bond = A.store.addBond(example());
  save(cloud, A); pull(cloud, B);
  await tick();
  A.store.updateBond(bond.id, { coupons: [{ date: '2030-06-30', amount: 150 }] });
  save(cloud, A);
  await tick();
  B.store.setSetting('riskFree', 43);
  blindWrite(cloud, B);
  pull(cloud, A);
  assert.equal(A.store.bonds()[0].coupons.length, 1);
  pull(cloud, B);
  await tick();
  B.store.updateBond(bond.id, { sale: { date: '2030-09-01', amount: 1100 } });
  save(cloud, B);
  pull(cloud, A);
  assert.deepEqual(A.store.bonds()[0].sale, { date: '2030-09-01', amount: 1100 });
  assert.equal(A.store.bonds()[0].coupons.length, 1);
});

test('Silme kaydı ve tahviller buluta giden durumda yer alır', async () => {
  const { A } = await twoDevices();
  const bond = A.store.addBond(example());
  A.store.removeBond(bond.id);
  const state = A.store.getState();
  assert.ok(state.deletedBondIds.includes(bond.id));
  assert.ok(Array.isArray(state.bonds));
});
