// Bulut eşitlemesi: eski durumu tutan bir cihaz yazınca öbür cihazda girilen kayıt silinmemeli.
// İki cihaz ve bulut taklit edilir (tests/cihazlar.js). Kayıtlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { twoDevices, save, pull, blindWrite, tick } from './cihazlar.js';
import { mergeStates, stampChanges } from '../assets/js/sync-merge.js';

const detected = (store) => store.cashflows().filter((flow) => flow.source === 'midas-tespit');

test('Eski durumu tutan cihaz yazınca öbür cihazda eklenen nakit girişi silinmez', async () => {
  const { A, B, cloud } = await twoDevices();
  save(cloud, A); pull(cloud, B);
  await tick();
  A.store.addManualCashflow({ date: '2030-02-01', amount: 500, note: 'banka' });
  save(cloud, A);
  await tick();
  // B çekmeden kendi değişikliğini körlemesine yazar (eski sürüm ya da yarış).
  B.store.setSetting('riskFree', 41);
  blindWrite(cloud, B);
  assert.equal(cloud.state.cashflows.length, 0);
  // A çekince kendi kaydını korur ve buluta geri yazar; B'nin ayarı da kalır.
  assert.equal(pull(cloud, A), true);
  assert.equal(A.store.cashflows().length, 1);
  assert.equal(cloud.state.cashflows.length, 1);
  assert.equal(A.store.settings().riskFree, 41);
  pull(cloud, B);
  assert.equal(B.store.cashflows().length, 1);
  assert.equal(B.store.cashflows()[0].amount, 500);
});

test('Kaydetmeden önce buluttaki yeni kayıtlar birleştirilir (körlemesine yazılmaz)', async () => {
  const { A, B, cloud } = await twoDevices();
  save(cloud, A); pull(cloud, B);
  await tick();
  A.store.addDividend({ date: '2030-02-03', code: 'AAA', amount: 40 });
  save(cloud, A);
  await tick();
  B.store.addManualCashflow({ date: '2030-02-04', amount: -100, note: 'çekim' });
  save(cloud, B);
  assert.equal(cloud.state.dividends.length, 1);
  assert.equal(cloud.state.cashflows.length, 1);
  pull(cloud, A);
  assert.equal(A.store.dividends().length, 1);
  assert.equal(A.store.cashflows().length, 1);
});

test('Bir cihazda silinen temettü öbür cihazın eski yazımıyla geri gelmez', async () => {
  const { A, B, cloud } = await twoDevices();
  A.store.addDividend({ date: '2030-03-01', code: 'AAA', amount: 50 });
  save(cloud, A); pull(cloud, B);
  assert.equal(B.store.dividends().length, 1);
  await tick();
  A.store.removeDividend(A.store.dividends()[0].id);
  save(cloud, A);
  await tick();
  B.store.setSetting('riskFree', 42);
  blindWrite(cloud, B);
  assert.equal(cloud.state.dividends.length, 1);
  pull(cloud, A);
  assert.equal(A.store.dividends().length, 0);
  assert.equal(cloud.state.dividends.length, 0);
  pull(cloud, B);
  assert.equal(B.store.dividends().length, 0);
});

test('Elle girilen işlem kayıt kayıt birleşir; düzeltme ve silme öbür cihaza geçer', async () => {
  const { A, B, cloud } = await twoDevices();
  const tx = A.store.addTransaction({ date: '2030-03-02', code: 'aaa', type: 'AL', units: 10, price: 5 });
  save(cloud, A); pull(cloud, B);
  await tick();
  B.store.addTransaction({ date: '2030-03-03', code: 'BBB', type: 'AL', units: 1, price: 100 });
  save(cloud, B);
  await tick();
  // A, B'nin yazımını görmeden kendi işlemini düzeltir; kaydederken birleştirir.
  A.store.updateTransaction(tx.id, { units: 12 });
  save(cloud, A);
  pull(cloud, B);
  for (const device of [A, B]) {
    assert.deepEqual(device.store.getState().tx.map((t) => [t.code, t.units]).sort(), [['AAA', 12], ['BBB', 1]]);
  }
  await tick();
  B.store.removeTransaction(tx.id);
  save(cloud, B);
  pull(cloud, A);
  assert.deepEqual(A.store.getState().tx.map((t) => t.code), ['BBB']);
});

test('İki cihazda ayrı ayrı girilen nakit ve temettü, Midas tespitinden bir kez düşülür', async () => {
  const { A, B, cloud } = await twoDevices();
  A.store.updateMidasBaseline({ key: 'k1', at: '2030-01-10T10:00:00Z' }, { amount: 1000 });
  A.store.confirmPendingCashflow();
  save(cloud, A); pull(cloud, B);
  assert.equal(detected(B.store)[0].amount, 1000);
  await tick();
  A.store.addManualCashflow({ date: '2030-01-09', amount: 300, note: 'elle' });
  assert.equal(detected(A.store)[0].amount, 700);
  save(cloud, A);
  await tick();
  // B, A'nın girişini görmeden temettü girer: kendi kopyasında tespit 800'e iner.
  B.store.addDividend({ date: '2030-01-09', code: 'XYZ', amount: 200 });
  assert.equal(detected(B.store)[0].amount, 800);
  save(cloud, B);
  pull(cloud, A);
  for (const device of [A, B]) assert.equal(detected(device.store)[0].amount, 500);
  assert.equal(detected({ cashflows: () => cloud.state.cashflows })[0].amount, 500);
  // Elle giriş silinince düşülen tutar iki cihazda da geri gelir.
  await tick();
  const manual = A.store.cashflows().find((flow) => flow.source === 'elle');
  A.store.removeCashflow(manual.id);
  save(cloud, A); pull(cloud, B);
  for (const device of [A, B]) assert.equal(detected(device.store)[0].amount, 800);
});

test('Aynı Midas sorusu iki cihazda onaylanırsa tek nakit kaydı kalır', async () => {
  const { A, B, cloud } = await twoDevices();
  A.store.updateMidasBaseline({ key: 'k2', at: '2030-06-05T10:00:00Z' }, { amount: 700 });
  save(cloud, A); pull(cloud, B);
  await tick();
  A.store.confirmPendingCashflow();
  save(cloud, A);
  await tick();
  B.store.confirmPendingCashflow();
  save(cloud, B);
  pull(cloud, A);
  for (const device of [A, B]) {
    assert.equal(detected(device.store).length, 1);
    assert.equal(device.store.pendingCashflow(), null);
  }
});

test('Ayarlar anahtar anahtar birleşir: iki cihazda değişen iki ayar da kalır', async () => {
  const { A, B, cloud } = await twoDevices();
  save(cloud, A); pull(cloud, B);
  await tick();
  A.store.setSetting('goal', { target: 1000, mode: 'nominal' });
  save(cloud, A);
  await tick();
  B.store.setSetting('theme', 'dark');
  blindWrite(cloud, B);
  pull(cloud, A);
  pull(cloud, B);
  for (const device of [A, B]) {
    assert.deepEqual(device.store.settings().goal, { target: 1000, mode: 'nominal' });
    assert.equal(device.store.settings().theme, 'dark');
  }
});

test('Elle düzeltilen gün değeri eski cihazın yazımıyla geri dönmez; silinen gün geri gelmez', async () => {
  const { A, B, cloud } = await twoDevices();
  A.store.setPortfolioValue('2030-04-01', 4000);
  save(cloud, A); pull(cloud, B);
  await tick();
  A.store.setPortfolioValue('2030-04-01', 5000);
  save(cloud, A);
  await tick();
  B.store.setPortfolioValue('2030-04-02', 4100);
  blindWrite(cloud, B);
  pull(cloud, A);
  assert.equal(A.store.valueHistory()['2030-04-01'], 5000);
  assert.equal(A.store.valueHistory()['2030-04-02'], 4100);
  pull(cloud, B);
  assert.equal(B.store.valueHistory()['2030-04-01'], 5000);
  await tick();
  A.store.removePortfolioValue('2030-04-02');
  save(cloud, A);
  await tick();
  B.store.setSetting('riskFree', 43);
  blindWrite(cloud, B);
  pull(cloud, A);
  assert.equal('2030-04-02' in A.store.valueHistory(), false);
  pull(cloud, B);
  assert.equal('2030-04-02' in B.store.valueHistory(), false);
});

test('Damgası olmayan (eski sürümde yazılmış) bilgide buluttaki geçerlidir', async () => {
  const legacy = { tx: [], cashflows: [{ id: 'eski', date: '2030-05-01', amount: 100, source: 'elle', adjustments: [] }],
    valueHistory: { '2030-05-01': 900 } };
  const { A } = await twoDevices(legacy);
  assert.equal(A.store.cashflows().length, 1);
  // Bulutta bu kayıt ve gün yok (eski sürümde başka cihaz silmiş): bulut geçerlidir, buluta yazılmaz.
  const needsWrite = A.store.adoptCloudState({ tx: [], cashflows: [], valueHistory: {} });
  assert.equal(A.store.cashflows().length, 0);
  assert.deepEqual(A.store.valueHistory(), {});
  assert.equal(needsWrite, false);
});

test('Değişiklik yoksa birleştirme buluta yeniden yazdırmaz', async () => {
  const { A, B, cloud } = await twoDevices();
  A.store.addDividend({ date: '2030-08-01', code: 'AAA', amount: 5 });
  A.store.setPortfolioValue('2030-08-01', 100);
  A.store.setSetting('riskFree', 44);
  save(cloud, A); pull(cloud, B);
  assert.equal(A.store.adoptCloudState(JSON.parse(JSON.stringify(cloud.state))), false);
  assert.equal(B.store.adoptCloudState(JSON.parse(JSON.stringify(cloud.state))), false);
});

test('Yedekten geri yükleme bütün cihazlarda geçerli olur', async () => {
  const { A, B, cloud } = await twoDevices();
  A.store.addDividend({ date: '2030-07-01', code: 'BBB', amount: 10 });
  save(cloud, A); pull(cloud, B);
  const backup = JSON.stringify({ ...JSON.parse(JSON.stringify(A.store.getState())), dividends: [] });
  await tick();
  B.store.addDividend({ date: '2030-07-02', code: 'CCC', amount: 20 });
  save(cloud, B);
  await tick();
  A.store.importJSON(backup, 'replace');
  save(cloud, A);
  pull(cloud, B);
  assert.equal(A.store.dividends().length, 0);
  assert.equal(B.store.dividends().length, 0);
  assert.equal(cloud.state.dividends.length, 0);
});

test('Damgalama: değişen kayıt ve gün işaretlenir, değişmeyene dokunulmaz', () => {
  const prev = { cashflows: [{ id: 'a', amount: 1 }, { id: 'b', amount: 2 }], valueHistory: { '2030-01-01': 5 }, settings: { x: 1 } };
  const next = JSON.parse(JSON.stringify(prev));
  next.cashflows[0].amount = 3;
  next.cashflows.splice(1, 1);
  next.valueHistory['2030-01-02'] = 6;
  next.settings.x = 2;
  next.midasBaseline = { key: 'k' };
  stampChanges(prev, next, 1000);
  assert.equal(next.cashflows[0].updatedAt, 1000);
  assert.deepEqual(next.deletedCashflowIds, ['b']);
  assert.equal(next.syncAt['valueHistory.2030-01-02'], 1000);
  assert.equal(next.syncAt['valueHistory.2030-01-01'], undefined);
  assert.equal(next.syncAt['settings.x'], 1000);
  assert.equal(next.syncAt.midasBaseline, 1000);
  // Bulut aynı alanı daha yeni değiştirdiyse bulut kazanır.
  const remote = { ...JSON.parse(JSON.stringify(next)), midasBaseline: { key: 'yeni' }, syncAt: { ...next.syncAt, midasBaseline: 2000 } };
  assert.deepEqual(mergeStates(next, remote).midasBaseline, { key: 'yeni' });
  assert.deepEqual(mergeStates(remote, next).midasBaseline, { key: 'yeni' });
});
