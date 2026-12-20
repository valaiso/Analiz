/* Dağılım: Midas canlı pozisyonları veya manuel işlem kayıtlarından türetilir. */

import { h, tl, tlSigned, pct, pctSigned, colorAt, isNum, money, fmtDate } from '../util.js';
import { donutWithLegend, barChart, stackedAreaChart } from '../charts.js';
import { weightHistory, attribution } from '../insights.js';
import { transactions, getMidasAccountSnapshot, monthlySnapshots } from '../store.js';
import { currentMidasPositions, currentMidasCryptoPositions, addSiteMarketMetrics, groupAssetRows, assetType, fundTypeLabel, midasStockAccountValue, groupFundsByType } from '../asset-groups.js';
import { assetLogo } from '../logos.js';
import { plBadge } from './tiles.js';
import { treemapCard, monthlyAllocationCard, classBarCard } from './allocation-charts.js';
import { sectionCard, emptyState, toneCard, SECTION_TONES } from './common.js';
import { bondPositionRows, snapshotsWithBonds } from '../bonds.js';

const cls2 = (v) => (!isNum(v) || v === 0 ? '' : v > 0 ? 'up' : 'down');

function signedCurrency(value, currency = 'TRY') {
  if (!isNum(value)) return '—';
  const rendered = new Intl.NumberFormat('tr-TR', {
    style: 'currency', currency: currency === 'USD' ? 'USD' : 'TRY', maximumFractionDigits: 2,
  }).format(Math.abs(value));
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${rendered}`;
}

export function renderDagilim(ctx) {
  const { analysis, navigate } = ctx;
  const { open, totals } = analysis;
  const snapshot = getMidasAccountSnapshot();
  const stockPositionsCaptured = snapshot?.positionsSource === 'midas-visible-v1'
    && snapshot.positionsCaptured === true;
  const cryptoPositionsCaptured = snapshot?.cryptoPositionsSource === 'midas-visible-v1'
    && snapshot.cryptoPositionsCaptured === true;
  const usingMidas = stockPositionsCaptured || cryptoPositionsCaptured;
  const cryptoScanFailed = Boolean(snapshot?.cryptoScanFailedAt
    && (!snapshot.cryptoCapturedAt || snapshot.cryptoScanFailedAt > snapshot.cryptoCapturedAt));
  const cryptoSnapshotStale = cryptoPositionsCaptured && cryptoScanFailed;
  const cryptoNotIncluded = usingMidas && !cryptoPositionsCaptured;
  const liveRaw = [
    ...(currentMidasPositions() || []),
    ...(currentMidasCryptoPositions() || []),
  ];
  // Tasfiyedeki fonlar (THF, TP2) dağılıma ve paylara katılmaz.
  const measuredAll = addSiteMarketMetrics(liveRaw || []);
  const hasFrozen = measuredAll.some((row) => row.frozen);
  const measuredLive = measuredAll.filter((row) => !row.frozen);
  // Nakit (Midas toplamı − pozisyonlar) bütün pozisyonlarla hesaplanmalı: tasfiyedekiler listeden
  // önce çıkarılırsa değerleri nakit sanılır (ve bu yanlış nakit tarama kaydına yazılabilir).
  const stockAccount = midasStockAccountValue(measuredAll.filter((row) => !row.midasCryptoSnapshot));
  const frozenValue = measuredAll.filter((row) => row.frozen && isNum(row.marketValueTRY))
    .reduce((sum, row) => sum + row.marketValueTRY, 0);
  const stockSummaryTotal = snapshot?.summarySource === 'midas-visible-v1'
    ? Number(snapshot.summary?.totalValue) || 0 : 0;
  const stockTotal = (stockPositionsCaptured ? stockAccount.total : stockSummaryTotal) - frozenValue;
  const cryptoTotal = measuredLive.filter((row) => row.midasCryptoSnapshot)
    .reduce((sum, row) => sum + (row.marketValueTRY || 0), 0);
  const midasTotal = stockTotal + cryptoTotal;
  const live = measuredLive.map((row) => row.midasCryptoSnapshot && midasTotal > 0 && isNum(row.marketValueTRY)
    ? { ...row, allocationPct: row.marketValueTRY / midasTotal * 100 }
    : row);
  const liveValueTotal = live.reduce((sum, row) => sum + (isNum(row.marketValueTRY) ? row.marketValueTRY : 0), 0);
  const trustedSummaryTotal = stockSummaryTotal;
  const liveValuesReconcile = !usingMidas || live.every((row) => isNum(row.marketValueTRY))
    && (!trustedSummaryTotal || liveValueTotal <= midasTotal * 1.1);
  const positions = usingMidas ? live : open;
  // Bankadan alınan tahvil/eurobond: Midas'ta yok; değeri dekonttan her gün hesaplanır (panelle aynı).
  const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  const bondRows = usingMidas ? bondPositionRows(today) : [];
  const bondsTotal = bondRows.reduce((sum, row) => sum + row.marketValueTRY, 0);

  if (!positions.length) {
    return emptyState('Dağılım için açık pozisyon gerekiyor',
      'Midas’tan işlemleri okuyunca açık ETF, fon ve hisseler burada gruplu görünür.',
      'İşlemlere git', () => navigate('islemler'));
  }

  const root = h('div', { class: 'stack' });
  if (usingMidas) {
    if (cryptoNotIncluded || cryptoSnapshotStale) {
      root.append(h('div', { class: 'notice warn' }, cryptoSnapshotStale
        ? 'Son kripto aktarımı başarısız oldu. Dağılımda son doğrulanmış kripto görüntüsü kullanılıyor; güncel ETH ve diğer kripto adetleri için Midas Kripto ekranında Pozisyonlar tablosunu açıp aktarımı yeniden çalıştır.'
        : 'Bu dağılım doğrulanmış yatırım hesabını gösteriyor; Midas Kripto Pozisyonlar tablosu henüz aktarılmadığı için ETH ve diğer kripto varlıkları ile kripto değeri toplamda yok. Midas Kripto ekranında Pozisyonlar tablosunu açıp kripto aktarımını çalıştır.'));
    }
    const priced = [
      ...live.filter((row) => row.marketValueTRY > 0)
        .map((row) => ({ ...row, pieValue: row.marketValueTRY })),
    ];
    const byTypeMap = new Map();
    for (const row of priced) {
      if (!(row.pieValue > 0)) continue;
      const baseType = assetType(row.code, row.kind, row.category);
      const type = baseType === 'Hisse' && row.currency !== 'USD' ? 'BIST Hisse'
        : baseType === 'Fon' ? `Fon · ${fundTypeLabel(row.code) || 'Diğer Fon'}` : baseType;
      byTypeMap.set(type, (byTypeMap.get(type) || 0) + row.pieValue);
    }
    const securitiesValue = priced.reduce((sum, row) => sum + row.pieValue, 0);
    const missingPositionValue = live.filter((row) => !(row.units > 0) || !isNum(row.marketValueTRY));
    const valuesReconcile = liveValuesReconcile && !missingPositionValue.length
      && (!Number.isFinite(midasTotal) || securitiesValue <= midasTotal * 1.1);
    const cashValue = valuesReconcile && Number.isFinite(midasTotal) ? Math.max(0, midasTotal - securitiesValue) : 0;
    // Dolar nakit (bugünün kuruyla TL) nakdin içinde ayrı dilim ve ayrı satırdır.
    const usdCashValue = stockAccount.cashUSDTRY > 0 ? Math.min(stockAccount.cashUSDTRY, cashValue) : 0;
    if (cashValue > 0.01) {
      if (usdCashValue > 0.01) byTypeMap.set('Nakit · Dolar', usdCashValue);
      if (cashValue - usdCashValue > 0.01) byTypeMap.set(usdCashValue > 0.01 ? 'Nakit · Türk lirası' : 'Nakit', cashValue - usdCashValue);
      priced.push({ code: 'Nakit', pieValue: cashValue, kind: 'CASH' });
    }
    for (const row of bondRows) byTypeMap.set(row.label, (byTypeMap.get(row.label) || 0) + row.marketValueTRY);
    const byType = [...byTypeMap.entries()].sort((a, b) => b[1] - a[1])
      .map(([label, value], index) => ({ label, value, color: colorAt(index) }));
    const bistRows = priced.filter((row) => assetType(row.code, row.kind, row.category) === 'Hisse'
      && row.currency !== 'USD' && row.kind !== 'US_ETF' && row.kind !== 'CRYPTO');
    const bistSlices = bistRows.filter((row) => row.pieValue > 0)
      .sort((a, b) => b.pieValue - a.pieValue)
      .map((row, index) => ({ label: row.code, value: row.pieValue, color: colorAt(index) }));
    const pieTotal = (Number.isFinite(midasTotal) ? midasTotal : priced.reduce((sum, row) => sum + (row.pieValue || 0), 0)) + bondsTotal;
    // Tek BIST hissesi varken halka tek dilim olur, bir şey anlatmaz: sade bir satır gösterilir.
    const bistCard = bistSlices.length > 1
      ? toneCard({ ...SECTION_TONES.Hisse, title: 'BIST Hisseleri', sub: 'BIST hisselerinin kendi içindeki dağılımı' }, donutWithLegend(bistSlices, {
        centerTop: tl(bistRows.reduce((sum, row) => sum + (row.pieValue || 0), 0), { compact: true }),
        centerBottom: 'BIST toplamı',
      }))
      : bistSlices.length === 1
        ? toneCard({ ...SECTION_TONES.Hisse, title: 'BIST Hissesi', sub: 'Portföyde tek BIST hissesi var' },
          h('div', { class: 'single-asset-row' },
            h('span', { class: 'code-chip' }, bistSlices[0].label),
            h('strong', {}, tl(bistSlices[0].value)),
            pieTotal > 0 ? h('span', { class: 'dim' },
              `portföydeki payı %${(bistSlices[0].value / pieTotal * 100).toFixed(1).replace('.', ',')}`) : null))
        : null;
    if (valuesReconcile) root.append(h('div', { class: bistSlices.length > 1 ? 'grid grid-2' : 'stack' },
      toneCard({ tone: 'blue', icon: '◔', title: 'Portföy Dağılımı', sub: 'ETF · Fon türleri · BIST hissesi · yabancı hisse · Tahvil · Kripto · Nakit' }, donutWithLegend(byType, {
        centerTop: tl(pieTotal, { compact: true }),
        centerBottom: cryptoSnapshotStale ? 'Kripto verisi eski'
          : cryptoNotIncluded ? 'Kripto hariç' : hasFrozen ? 'Tasfiyedeki fonlar hariç'
            : bondsTotal > 0 ? 'Midas + tahvil' : 'Midas toplamı',
      })),
      bistCard));
    else root.append(h('div', { class: 'notice warn' },
      missingPositionValue.length
        ? `Dağılım grafiği bekletiliyor: Midas adedi/fiyatı okunamayan varlıklar: ${missingPositionValue.map((row) => row.code).join(', ')}. Eklentiyi yenileyip Midas aktarımını tekrar çalıştır.`
        : `Dağılım grafiği bekletiliyor: pozisyon fiyatlarından hesaplanan ${tl(securitiesValue)} değeri Midas hesap toplamı ${tl(midasTotal)} ile uyuşmuyor. Eklentiyi yenileyip Midas aktarımını tekrar çalıştır.`));
    // Varlık sınıfları tek çubukta (Quant model sepeti gibi): Fon · ETF · Kripto · Nakit.
    const sortedGroups = groupAssetRows(positions).map((group) => ({
      ...group,
      key: group.label,
      value: group.rows.reduce((sum, row) => sum + (row.marketValueTRY || 0), 0),
      subs: group.label === 'Fon'
        ? groupFundsByType(group.rows).sort((a, b) => b.value - a.value)
          .map((t) => ({ label: t.type, value: t.value, pl: plBadge(t.rows) }))
        : null,
    }));
    const classTotal = (Number.isFinite(midasTotal) && midasTotal > 0
      ? midasTotal : sortedGroups.reduce((sum, g) => sum + g.value, 0)) + bondsTotal;
    // Alt dilimler sınıf renginin iki tonu: kendisi ve yüzeye karışmış açığı (her temada geçerli).
    const toneOf = (index) => (index === 0 ? 'var(--cls)' : 'color-mix(in srgb, var(--cls) 55%, var(--surface))');
    // Nakit satırına dokununca Türk lirası / dolar diye açılır.
    const cashSubs = usdCashValue > 0.01 && cashValue - usdCashValue > 0.01 ? [
      { label: 'Türk lirası', value: cashValue - usdCashValue, color: toneOf(0) },
      { label: `Dolar ($${money(stockAccount.cashUSD, 2)})`, value: usdCashValue, color: toneOf(1) },
    ] : null;
    // Tahvil: TL tahvil ve eurobond ikisi de varsa satır ikiye açılır.
    const bondKinds = ['TL tahvil', 'Eurobond'].map((label) => ({
      label, rows: bondRows.filter((row) => row.label === label),
    })).filter((kind) => kind.rows.length);
    const bondSubs = bondKinds.length > 1 ? bondKinds.map((kind, index) => ({
      label: kind.label, value: kind.rows.reduce((sum, row) => sum + row.marketValueTRY, 0), color: toneOf(index), pl: plBadge(kind.rows),
    })) : null;
    const classes = [
      ...sortedGroups,
      ...(bondsTotal > 0.01 ? [{ key: 'Tahvil', label: 'Tahvil', value: bondsTotal, rows: bondRows, subs: bondSubs }] : []),
      ...(cashValue > 0.01 ? [{ key: 'Nakit', label: 'Nakit / takas', value: cashValue, rows: [], subs: cashSubs }] : []),
    ];
    if (liveValuesReconcile) {
      root.append(toneCard({ tone: 'blue', icon: '⊟', title: 'Varlık Sınıfları',
        sub: 'Portföyün sınıflara göre payı · günlük ve toplam K/Z' },
      classBarCard(classes, classTotal, { plOf: (c) => (c.rows?.length ? plBadge(c.rows) : null) })));
    }
    if (valuesReconcile) {
      root.append(toneCard({ tone: 'indigo', icon: '⊞', title: 'Alan Haritası',
        sub: 'Kutu büyüklüğü varlığın değeri, rengi kâr/zararı · üzerine gel ya da dokun' },
      treemapCard([...live, ...bondRows], { portfolioTotal: classTotal })));
    }
    const currentMonth = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit' })
      .format(new Date()).slice(0, 7);
    root.append(toneCard({ tone: 'teal', icon: '≣', title: 'Ay Ay Dağılım',
      sub: 'Ay sonu kayıtlarından · varlık sınıflarının portföydeki payı' }, monthlyAllocationCard(snapshotsWithBonds(monthlySnapshots()), currentMonth)));
  } else {
    const byFund = open.filter((row) => row.value > 0)
      .map((row, i) => ({ label: row.code, value: row.value, color: colorAt(i) }));
    const catMap = new Map();
    for (const row of open) if (row.value > 0) catMap.set(row.cat, (catMap.get(row.cat) || 0) + row.value);
    const byCat = [...catMap.entries()].sort((a, b) => b[1] - a[1])
      .map(([label, value], i) => ({ label, value, color: colorAt(i) }));
    root.append(h('div', { class: 'grid grid-2' },
      sectionCard('Dağılım', `${open.length} açık varlık`, donutWithLegend(byFund, {
        centerTop: tl(totals.value, { compact: true }), centerBottom: 'toplam',
      })),
      sectionCard('Kategori Dağılımı', 'İşlem geçmişinden hesaplanır', donutWithLegend(byCat, {
        centerTop: String(byCat.length), centerBottom: 'kategori',
      }))));
  }

  /* Midas pozisyonları okunduysa yalnızca canlı tabloyu göster. */
  if (usingMidas && live.length) {
    for (const group of groupAssetRows(live)) {
      if (!['Fon', 'Hisse'].includes(group.label)) continue;
      const currencies = [...new Set(group.rows.map((row) => row.currency === 'USD' ? 'USD' : 'TRY'))];
      for (const currency of currencies) {
        const rows = group.rows.filter((row) => liveValuesReconcile && (row.currency === 'USD' ? 'USD' : 'TRY') === currency
          && isNum(row.totalPLNative));
        if (!rows.length) continue;
        const box = h('div');
        const table = h('div', { class: 'table-wrap', style: 'margin-top:12px' }, h('table', {},
          h('thead', {}, h('tr', {},
            h('th', { style: 'text-align:left' }, 'Varlık'),
            h('th', {}, `Toplam K/Z (${currency})`), h('th', {}, 'Getiri'))),
          h('tbody', {}, rows.map((row) => h('tr', {},
            h('td', {}, h('span', { class: 'asset-cell' }, assetLogo(row.code, { kind: row.kind, currency: row.currency }), h('span', { class: 'code-chip' }, row.code))),
            h('td', { class: cls2(row.totalPLNative) }, signedCurrency(row.totalPLNative, currency)),
            h('td', { class: cls2(row.totalPctNative ?? row.totalPct) }, isNum(row.totalPctNative ?? row.totalPct) ? pctSigned(row.totalPctNative ?? row.totalPct, 2) : '—'))))));
        const groupPL = rows.reduce((sum, row) => sum + row.totalPLNative, 0);
        root.append(toneCard({
          ...(SECTION_TONES[group.label] || SECTION_TONES.Diğer),
          icon: '±', title: `${group.label} · Kâr/Zarar Katkısı (${currency})`,
          sub: rows.some((row) => row.totalSinceTrackingStart)
            ? `Takip başlangıcından (${fmtDate(rows.find((row) => row.sinceStartDate)?.sinceStartDate)}) beri, ${currency === 'USD' ? 'dolar bazında (kur etkisi hariç)' : 'güncel fiyat ve adetle'}`
            : 'Açık pozisyonlarda Midas’ın güncel fiyatı, ortalama maliyeti ve adediyle hesaplanır',
          figure: signedCurrency(groupPL, currency), figureSub: `${rows.length} varlık`,
        }, box, table));
        barChart(box, { items: rows.map((row) => ({ label: row.code, value: row.totalPLNative })),
          format: (value) => signedCurrency(value, currency) });
      }

    }
  } else {
    const katkilar = attribution(analysis.holdings.filter((holding) => !holding.closed), totals.netInvested);
    if (katkilar.length) {
      const box = h('div');
      const toplamPuan = katkilar.reduce((sum, item) => sum + item.points, 0);
      root.append(sectionCard('Kâr/Zarar Katkısı',
        `Toplam getirinin ${pctSigned(toplamPuan, 1)} puanı bu dağılımdan geliyor`,
        h('p', { class: 'dim', style: 'margin:0 0 12px;font-size:.8125rem' },
          'İşlem geçmişinden hesaplanır.'), box,
        h('div', { class: 'table-wrap', style: 'margin-top:12px' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', { style: 'text-align:left' }, 'Varlık'),
            h('th', {}, 'Kâr/Zarar'), h('th', {}, 'Getiriye katkısı'))),
          h('tbody', {}, katkilar.map((item) => h('tr', {},
            h('td', {}, h('span', { class: 'code-chip' }, item.code)),
            h('td', { class: cls2(item.amount) }, tlSigned(item.amount)),
            h('td', { class: cls2(item.points) }, `${pctSigned(item.points, 2)} puan`))))))));
      barChart(box, { items: katkilar.map((item) => ({ label: item.code, value: item.points })), format: (v) => `${pctSigned(v, 2)} puan` });
    }
  }

  if (!usingMidas && analysis.series.dates.length > 20) {
    const drift = weightHistory(ctx.analysisTransactions || transactions(), analysis.series.start, analysis.series.dates);
    if (drift.codes.length > 1) {
      const box = h('div');
      root.append(sectionCard('Ağırlık Kayması', 'İşlem geçmişinden modellenmiştir', box));
      stackedAreaChart(box, { rows: drift.rows, codes: drift.codes });
    }
  }

  const top = positions.filter((row) => isNum(row.weight)).sort((a, b) => b.weight - a.weight)[0];
  if (!usingMidas && top && top.weight > 40) {
    root.append(h('div', { class: 'notice warn' },
      `Portföy ağırlığının ${pct(top.weight, 0)}’ı tek varlıkta (${top.code}).`));
  }
  return root;
}
