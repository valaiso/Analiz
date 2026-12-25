// "Tüm Verileri Sil" gerçekten her şeyi siler (son Midas taraması ve öbür cihazdaki kopyası dahil) ve bir yedek
// kaç kez birleştirilirse birleştirilsin işlem çift yazılmaz. Kayıtlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { twoDevices, save, pull, tick } from './cihazlar.js';

const { absentTrades } = await import('../assets/js/midas-merge.js');
const EL = { code: 'AAA', type: 'AL', date: '2030-05-02', units: 100, price: 4 };
const MIDAS = { date: '2030-05-03', time: '10:00:00', code: 'BBB', type: 'AL', units: 10, price: 20.004, currency: 'TRY' };
const TARAMA = {
  capturedAt: '2030-05-03T10:00:00.000Z', summary: { totalValue: 1000 }, positionsCaptured: true,
  positions: [{ code: 'BBB', units: 10, price: 21, currency: 'TRY' }],
};
const count = (store) => store.transactions().length;
const backupOf = (store) => store.exportJSON();

test('Sıfırlama son Midas taramasını da siler; tarayıcıda ve hesapta kopyası kalmaz', async () => {
  const { A } = await twoDevices();
  A.store.addTransaction(EL);
  A.store.addMidasTransactions([MIDAS]);
  A.store.saveMidasAccountSnapshot(TARAMA);
  assert.ok(A.store.getMidasAccountSnapshot());
  A.store.resetAll();
  assert.equal(A.store.getMidasAccountSnapshot(), null);
  assert.equal(localStorage.getItem('tefas-midas-account-snapshot-v1'), null);
  assert.equal(count(A.store), 0);
  assert.equal(A.store.ensureMidasPositionsSynced(), false);
  const { midasSnapshotCloud, midasPositionsCloud, midasTxCloud } = A.store.getState();
  assert.deepEqual([midasSnapshotCloud, midasPositionsCloud, midasTxCloud], [undefined, undefined, undefined]);
});

test('Bir cihazda sıfırlanınca öbür cihaz eski taramayı ve Midas işlemlerini hesaba geri yazmaz', async () => {
  const { A, B, cloud } = await twoDevices();
  for (const device of [A, B]) {
    device.store.addMidasTransactions([MIDAS]);
    device.store.saveMidasAccountSnapshot(TARAMA);
  }
  save(cloud, A); pull(cloud, B);
  await tick();
  A.store.resetAll();
  save(cloud, A);
  pull(cloud, B);
  B.store.ensureMidasPositionsSynced();
  B.store.ensureMidasTxSynced();
  save(cloud, B); pull(cloud, A);
  for (const device of [A, B]) {
    assert.equal(device.store.getMidasAccountSnapshot(), null, device.name);
    assert.equal(count(device.store), 0, device.name);
  }
  assert.equal(cloud.state.midasTxCloud, undefined);
  assert.equal(cloud.state.midasSnapshotCloud, undefined);
});

test('Sıfırlamadan sonra yapılan yeni tarama silinmez; öbür cihaza da yenisi gelir', async () => {
  const { A, B, cloud } = await twoDevices();
  B.store.addMidasTransactions([MIDAS]);
  B.store.saveMidasAccountSnapshot(TARAMA);
  save(cloud, B); pull(cloud, A);
  await tick();
  A.store.resetAll();
  A.store.addMidasTransactions([{ ...MIDAS, code: 'CCC' }]);
  A.store.saveMidasAccountSnapshot({ ...TARAMA, capturedAt: '2030-05-04T10:00:00.000Z', positions: [{ code: 'CCC', units: 1, price: 5, currency: 'TRY' }] });
  save(cloud, A); pull(cloud, B); pull(cloud, A);
  assert.deepEqual(B.store.getMidasAccountSnapshot().positions.map((p) => p.code), ['CCC']);
  assert.deepEqual(A.store.transactions().map((t) => t.code), ['CCC']);
  assert.deepEqual(cloud.state.midasTxCloud.map((t) => t.code), ['CCC']);
  // Aynı dönemde yeniden eşitlemek de bir şey silmez.
  A.store.addTransaction(EL);
  save(cloud, A); pull(cloud, B); save(cloud, B); pull(cloud, A);
  assert.equal(count(A.store), 2);
});

test('Sıfırla, yedeği geri yükle: işlemler ve son tarama yedekteki gibi gelir, öbür cihaz da silmez', async () => {
  const { A, B, cloud } = await twoDevices();
  A.store.addTransaction(EL);
  A.store.addMidasTransactions([MIDAS]);
  A.store.saveMidasAccountSnapshot(TARAMA);
  save(cloud, A); pull(cloud, B);
  const backup = backupOf(A.store);
  A.store.resetAll();
  await tick();
  assert.equal(A.store.importJSON(backup, 'replace'), 2);
  assert.equal(count(A.store), 2);
  assert.equal(A.store.getMidasAccountSnapshot().summary.totalValue, 1000);
  save(cloud, A); pull(cloud, B);
  assert.equal(B.store.getMidasAccountSnapshot().summary.totalValue, 1000);
  assert.equal(cloud.state.midasTxCloud.length, 1);
});

test('Aynı yedek iki kez birleştirilince işlem çift yazılmaz (elle girilen de Midas da)', async () => {
  const { A } = await twoDevices();
  A.store.addTransaction(EL);
  A.store.addMidasTransactions([MIDAS]);
  const backup = backupOf(A.store);
  assert.equal(A.store.importJSON(backup, 'merge'), 0);
  A.store.resetAll();
  assert.equal(A.store.importJSON(backup, 'merge'), 2);
  assert.equal(A.store.importJSON(backup, 'merge'), 0);
  assert.equal(count(A.store), 2);
});

test('Birleştirilen kayıt sonradan düzeltilirse aynı yedek eski hâlini yeniden eklemez', async () => {
  const { A, B } = await twoDevices();
  A.store.addTransaction(EL);
  const backup = backupOf(A.store);
  assert.equal(B.store.importJSON(backup, 'merge'), 1);
  B.store.updateTransaction(B.store.transactions()[0].id, { units: 150 });
  assert.equal(B.store.importJSON(backup, 'merge'), 0);
  assert.deepEqual(B.store.transactions().map((t) => t.units), [150]);
});

test('Silinen işlem birleştirmeyle geri gelir ve eşitlemede yeniden silinmez', async () => {
  const { A, B, cloud } = await twoDevices();
  A.store.addTransaction(EL);
  save(cloud, A); pull(cloud, B);
  const backup = backupOf(A.store);
  A.store.removeTransaction(A.store.transactions()[0].id);
  save(cloud, A); pull(cloud, B);
  assert.equal(count(B.store), 0);
  assert.equal(A.store.importJSON(backup, 'merge'), 1);
  assert.equal(A.store.importJSON(backup, 'merge'), 0);
  save(cloud, A); pull(cloud, B); save(cloud, B); pull(cloud, A);
  assert.equal(count(A.store), 1);
  assert.equal(count(B.store), 1);
});

test('Karşılaştırma: iki özdeş işlemden eksik olan eklenir, kuruşa yuvarlı fiyat aynı sayılır, farklı fiyat ayrı işlemdir', () => {
  const t = (id, more = {}) => ({ id, ...EL, ...more });
  const ids = (list) => list.map((x) => x.id);
  assert.deepEqual(ids(absentTrades([t('a'), t('b')], [t('x')])), ['b']);
  assert.deepEqual(ids(absentTrades([t('a'), t('b')], [t('b')])), ['a']);
  assert.deepEqual(ids(absentTrades([t('a', { price: 20 })], [t('x', { price: 20.004 })])), []);
  assert.deepEqual(ids(absentTrades([t('a', { price: 21 })], [t('x', { price: 20 })])), ['a']);
  assert.deepEqual(ids(absentTrades([t('a')], [t('x', { type: 'SAT' })])), ['a']);
  assert.deepEqual(absentTrades([], [t('x')]), []);
  assert.deepEqual(ids(absentTrades([{ ...EL }], [])), [undefined]);
});
