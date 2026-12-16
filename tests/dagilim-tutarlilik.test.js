// Dağılım ve aylık rapor, paneldeki portföy toplamıyla tutarlı olmalı: bankadaki tahviller ve
// nakdin dolar kısmı hiçbir dağılımda atlanmamalı. Tutarlar ve kodlar örnektir.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const b = await import('../assets/js/bonds.js');
const { assetType, groupAssetRows } = await import('../assets/js/asset-groups.js');
const { buildMonthlyReport } = await import('../assets/js/report.js');
const near = (a, e, eps = 0.01) => assert.ok(Math.abs(a - e) <= eps, `${a} ≠ ${e}`);

// TL tahvil: 2030-03-02'de 2.100 TL'ye 2.000 nominal; 2031 sonunda itfa.
const BOND = {
  id: 'a', kind: 'tahvil', isin: 'TRT010199T11', name: 'Hazine Devlet Tahvili', currency: 'TRY',
  nominal: 2000, paid: 2100, buyDate: '2030-03-02', maturity: '2031-12-29', issueDate: '2030-01-01', couponRate: 15, coupons: [],
};
// Aynı tahvilden ikinci alış: tek satırda birleşmeli.
const SECOND = { ...BOND, id: 'b', nominal: 1000, paid: 1060, buyDate: '2030-04-01' };

test('Tahvil satırları: aynı ISIN birleşir, değer toplamı panelin tahvil değeriyle aynı, sınıfı Tahvil', () => {
  const date = '2030-05-15';
  const rows = b.bondPositionRows(date, [BOND, SECOND]);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.code, 'TRT010199T11');
  assert.equal(row.label, 'TL tahvil');
  assert.equal(row.units, 3000);
  near(row.marketValueTRY, b.bondsValueOn(date, [BOND, SECOND]));
  // Kupon gelmeden değer ödenen tutar, kâr yok (kâr her güne bölünmez, kupon günü yazılır).
  near(row.marketValueTRY, 3160);
  near(row.totalPLTRY, 0);
  // Tahvil günlük kazanca girmez (değer dekonttan; kupon belli günlerde bankaya geçer).
  assert.equal(row.dailyPLTRY, null);
  assert.equal(row.dailyPct, null);
  assert.equal(assetType(row.code, row.kind, row.category), 'Tahvil');
  assert.deepEqual(groupAssetRows([row]).map((group) => group.label), ['Tahvil']);
  assert.equal(b.bondPositionRows(date, [{ ...BOND, kind: 'eurobond' }])[0].label, 'Eurobond');
});

test('Tahvil satırı: alıştan önce yok; alış günü kâr sıfır; kupon günü kupon kâra sayılır (zarar görünmez)', () => {
  assert.deepEqual(b.bondPositionRows('2030-03-01', [BOND]), []);
  near(b.bondPositionRows('2030-03-02', [BOND])[0].totalPLTRY, 0);
  const coupon = b.couponDates(BOND).find((date) => date > BOND.buyDate);
  const onCoupon = b.bondPositionRows(coupon, [BOND])[0];
  const dayBefore = b.bondPositionRows(new Date(Date.parse(`${coupon}T12:00:00Z`) - 86400000).toISOString().slice(0, 10), [BOND])[0];
  near(dayBefore.totalPLTRY, 0);
  assert.ok(onCoupon.marketValueTRY < dayBefore.marketValueTRY, 'ilk kupon günü değer alış maliyetine iner');
  assert.ok(onCoupon.totalPLTRY > 0, 'kâr kupon günü yazılır: kupon − alışta ödenen işlemiş faiz');
  near(onCoupon.totalPLTRY, 2000 * 0.15 - b.purchaseAccrued(BOND));
  // Kupon bankaya geçti: kâr, düşen değer + gelen kupon − ödenen.
  const received = b.bondCashflows(BOND).filter((f) => f.date <= coupon).reduce((sum, f) => sum + f.amount, 0);
  near(onCoupon.totalPLTRY, onCoupon.marketValueTRY + received - 2100);
});

test('Tahvil eklenmeden önce yazılmış ay sonu kaydına o günün tahvilleri eklenir; tahvilli kayıt iki kez eklenmez', () => {
  const snapshots = {
    '2030-02': { date: '2030-02-28', total: 10000, cash: 0, rows: [{ code: 'AAA', group: 'ETF', value: 10000 }] },
    '2030-05': { date: '2030-05-31', total: 10000, cash: 0, rows: [{ code: 'AAA', group: 'ETF', value: 10000 }] },
  };
  const out = b.snapshotsWithBonds(snapshots, [BOND]);
  assert.equal(out['2030-02'], snapshots['2030-02'], 'alıştan önceki ay aynen kalır');
  const bondValue = b.bondsValueOn('2030-05-31', [BOND]);
  near(out['2030-05'].total, 10000 + bondValue);
  assert.deepEqual(out['2030-05'].rows.map((row) => row.group), ['ETF', 'Tahvil']);
  near(out['2030-05'].rows.reduce((sum, row) => sum + row.value, 0) + out['2030-05'].cash, out['2030-05'].total);
  assert.equal(b.snapshotsWithBonds(out, [BOND])['2030-05'], out['2030-05']);
});

test('Aylık rapor: varlık dağılımı toplamı ay sonu toplamına eşit; tahvil ve dolar nakit ayrı satır', () => {
  const month = '2030-05';
  const bondRows = b.bondPositionRows('2030-05-31', [BOND]).map(b.bondSnapshotRow);
  const bondValue = bondRows[0].value;
  const snapshots = {
    [month]: {
      date: '2030-05-31', cash: 1500, cashUSD: 500, total: 8000 + 4000 + bondValue + 1500,
      rows: [
        { code: 'AAA', group: 'ETF', label: '', units: 10, value: 8000, unitTRY: 800 },
        { code: 'BBB', group: 'Hisse', label: '', units: 100, value: 4000, unitTRY: 40 },
        ...bondRows,
      ],
    },
  };
  const history = { '2030-04-30': 13000, '2030-05-31': snapshots[month].total };
  const report = buildMonthlyReport({ month, history, snapshots });
  const byLabel = Object.fromEntries(report.allocation.map((row) => [row.label, row.value]));
  near(byLabel.Tahvil, bondValue);
  near(byLabel['Nakit · Türk lirası'], 1000);
  near(byLabel['Nakit · Dolar'], 500);
  assert.equal(byLabel.Nakit, undefined);
  near(report.allocation.reduce((sum, row) => sum + row.value, 0), snapshots[month].total);
  near(report.allocation.reduce((sum, row) => sum + row.weight, 0), 100, 1e-6);
  const bondPosition = report.positions.find((row) => row.group === 'Tahvil');
  near(bondPosition.weight, bondValue / snapshots[month].total * 100, 1e-6);
});

test('Aylık rapor: dolar kısmı olmayan eski kayıtta nakit tek satır', () => {
  const month = '2030-05';
  const snapshots = { [month]: { date: '2030-05-31', cash: 1500, total: 9500, rows: [{ code: 'AAA', group: 'ETF', units: 10, value: 8000, unitTRY: 800 }] } };
  const report = buildMonthlyReport({ month, history: { '2030-05-31': 9500 }, snapshots });
  assert.deepEqual(report.allocation.map((row) => [row.label, row.value]), [['ETF', 8000], ['Nakit', 1500]]);
});

test('Aylık rapor: tahvilin katkısı kupon ayında kupon kârı (ilk kuponda alıştaki işlemiş faiz düşülür), diğer aylarda sıfır', () => {
  const coupon = b.couponDates(BOND).find((date) => date > BOND.buyDate);
  const month = coupon.slice(0, 7);
  const prevMonthEnd = new Date(Date.parse(`${month}-01T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const base = (date) => ({ date, total: 10000, cash: 0, rows: [{ code: 'AAA', group: 'ETF', units: 10, value: 10000, unitTRY: 1000 }] });
  const snapshots = b.snapshotsWithBonds({
    [prevMonthEnd.slice(0, 7)]: base(prevMonthEnd), [month]: base(`${month}-28`),
  }, [BOND]);
  const history = { [prevMonthEnd]: snapshots[prevMonthEnd.slice(0, 7)].total, [`${month}-28`]: snapshots[month].total };
  const report = buildMonthlyReport({ month, history, snapshots });
  const bond = report.positions.find((row) => row.group === 'Tahvil');
  near(bond.contribution, 2000 * 0.15 - b.purchaseAccrued(BOND));
  assert.ok(report.winners.some((row) => row.code === BOND.isin));
  assert.ok(!report.losers.some((row) => row.code === BOND.isin));
  // Kuponsuz bir önceki ay: katkı sıfır.
  const quiet = buildMonthlyReport({ month: prevMonthEnd.slice(0, 7), history, snapshots: b.snapshotsWithBonds({
    [prevMonthEnd.slice(0, 7)]: base(prevMonthEnd),
    '2030-05': base('2030-05-31'),
  }, [BOND]) });
  assert.equal(prevMonthEnd.slice(0, 7), '2030-06');
  assert.equal(quiet.positions.find((row) => row.group === 'Tahvil').contribution, 0);
});
