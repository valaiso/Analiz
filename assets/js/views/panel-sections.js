/* Panelin kendi başına çizilen bölümleri: portföy değeri grafiği (ve kayıtlı günler), para giriş−çıkış,
   gerçekleşen kâr/zarar, fazla satış uyarısı ve bankadaki tahviller. renderPanel bunları hesapladığı
   değerlerle çağırır. */

import { h, tl, tlSigned, pct, pctSigned, units as fmtUnits, money, cls, isNum, fmtDate, toast, confirmDialog } from '../util.js';
import { lineChart, barChart } from '../charts.js';
import { sliceLastDays } from '../portfolio.js';
import { transactions, valueHistory, setPortfolioValue, removePortfolioValue, trackingStart, removeTransaction, bonds } from '../store.js';
import { toneCard, rangeSelector, RANGES } from './common.js';
import { rememberOpen } from '../screen-memory.js';
import { portfolioHistory, portfolioFlows, bondValueTRY, bondYield, bondCashflows } from '../bonds.js';

// Portföy grafiğinin seçimleri: site dakikada bir yeniden çizilince başa dönmesin.
// Site açılınca son 1 hafta gösterilir; seçilen aralık oturum boyunca korunur.
let savedChartRange = '1h';
let savedChartMode = 'deger';
// "Kayıtlı günler" kutusu: dakikalık yeniden çizimde kapanmasın, yazılan tarih/tutar silinmesin.
const historyDraft = { open: false, date: '', value: '' };

/** İstanbul'da bugünün tarihi (YYYY-AA-GG). */
export function todayInIstanbul() {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/** Portföy değeri / kazanç / gerçek getiri grafiği ve kayıtlı günler. Döner: { node, draw } ya da null. */
export function valueChartSection({ series, real, hasMidasTotal, midasPortfolioTotal, missingCryptoSnapshot, frozenValue, frozenRows, ctx }) {
  let rangeKey = savedChartRange;
  // Grafik görünümü: değer + yatırılan para, kazanç (₺) ya da gerçek getiri (%).
  let chartMode = savedChartMode;
  const chartBox = h('div', { class: 'chart' });
  const untrackedPrincipal = hasMidasTotal
    ? Math.max(0, midasPortfolioTotal - (series.value.at(-1) || 0)) : 0;
  // Son işlem-günü değerini tarih sırasıyla bul (hafta sonu da önceki günü alır).
  const seriesAt = (values, date) => {
    let low = 0, high = series.dates.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (series.dates[mid] <= date) low = mid + 1; else high = mid;
    }
    return low > 0 ? values[low - 1] : null;
  };

  // Midas hesabında grafik yalnızca hesaba kaydedilen günlük toplamlardan
  // çizilir: kayıt ilk Midas toplamının alındığı günden başlar ve her gün eklenir.
  // Midas yoksa işlem kayıtlarından modellenen geçmiş kullanılır.
  const storedValues = portfolioHistory();
  const chartDates = hasMidasTotal
    ? Object.keys(storedValues).filter((date) => isNum(storedValues[date])).sort()
    : [...series.dates];
  const chartValues = hasMidasTotal
    ? chartDates.map((date) => storedValues[date])
    : [...series.value];
  // Midas hesabında yatırılan para = kayıt başlangıcındaki değer + onaylanan
  // para giriş/çıkışları. Midas yoksa işlem kayıtlarından modellenir.
  const realInvested = real ? new Map(real.dates.map((date, index) => [date, real.invested[index]])) : null;
  const investedValues = chartDates.map((date) => {
    if (realInvested) return realInvested.get(date) ?? null;
    const invested = seriesAt(series.invested, date);
    return isNum(invested) ? invested + untrackedPrincipal
      : hasMidasTotal ? untrackedPrincipal || null : null;
  });
  const chartStartDate = chartDates[0];
  const chartEndDate = chartDates.at(-1);
  // Gerçek getiri (para girişlerinden arındırılmış, birikmiş %). Midas kaydı yoksa
  // değer / yatırılan para oranından hesaplanır.
  const realGrowth = real ? new Map(real.dates.map((date, index) => [date, real.growthPct[index]])) : null;
  const growthValues = chartDates.map((date, index) => {
    if (realGrowth) return realGrowth.get(date) ?? null;
    const value = chartValues[index];
    const invested = investedValues[index];
    return isNum(value) && isNum(invested) && invested > 0 ? (value / invested - 1) * 100 : null;
  });
  const subTexts = {
    deger: hasMidasTotal
      ? `Toplam değer ${chartStartDate ? fmtDate(chartStartDate) : 'bugün'} tarihinden itibaren her gün kaydedilir · yatırılan para = başlangıç değeri + onayladığın para giriş/çıkışları${missingCryptoSnapshot ? ' · kripto hariç' : ''}`
      : 'Geçmiş alım/satım kayıtlarına göre modellenir.',
    kazanc: 'Kazanç = portföy değeri − yatırılan para · seçilen dönemin başından itibaren (para girişi kazanç sayılmaz)',
    getiri: 'Gerçek getiri (%) · seçilen dönemin başından itibaren, para giriş/çıkışlarından arındırılmış',
  };

  const drawChart = () => {
    const range = { '1h': 7, '1a': 30, '3a': 90, '6a': 180, '1y': 365, '3y': 1095, all: 0 }[rangeKey];
    const sinceStart = Math.max(1, Math.ceil((Date.parse(`${chartEndDate}T00:00:00Z`)
      - Date.parse(`${chartStartDate}T00:00:00Z`)) / 86400000));
    const selectedDays = range || sinceStart;
    const v = sliceLastDays(chartDates, chartValues, selectedDays);
    const inv = sliceLastDays(chartDates, investedValues, selectedDays);
    const visibleDays = v.dates.length > 1
      ? (Date.parse(`${v.dates.at(-1)}T00:00:00Z`) - Date.parse(`${v.dates[0]}T00:00:00Z`)) / 86400000 : 0;
    const xFormat = (date) => visibleDays <= 180 ? `${date.slice(8, 10)}/${date.slice(5, 7)}`
      : `${date.slice(5, 7)}/${date.slice(0, 4)}`;
    const trendColor = (values) => ((values.filter(isNum).at(-1) ?? 0) >= 0 ? 'var(--up)' : 'var(--down)');
    if (chartMode === 'kazanc') {
      // Dönemin ilk günü 0 kabul edilir: "bu dönemde ne kadar kazandım".
      const gains = v.values.map((value, index) => (isNum(value) && isNum(inv.values[index]) ? value - inv.values[index] : null));
      const first = gains.find(isNum) ?? 0;
      const values = gains.map((gain) => (isNum(gain) ? gain - first : null));
      lineChart(chartBox, {
        dates: v.dates, height: 280, xFormat, baseline: 0,
        yFormat: (x) => tl(x, { compact: true }),
        valueFormat: (x) => tlSigned(x),
        series: [{ name: 'Kazanç (₺)', values, color: trendColor(values), fill: true }],
      });
      return;
    }
    if (chartMode === 'getiri') {
      const g = sliceLastDays(chartDates, growthValues, selectedDays);
      const first = g.values.find(isNum) ?? 0;
      const values = g.values.map((x) => (isNum(x) ? ((1 + x / 100) / (1 + first / 100) - 1) * 100 : null));
      lineChart(chartBox, {
        dates: g.dates, height: 280, xFormat, baseline: 0,
        yFormat: (x) => pctSigned(x, 2),
        valueFormat: (x) => pctSigned(x, 2),
        series: [{ name: 'Gerçek getiri (%)', values, color: trendColor(values), fill: true }],
      });
      return;
    }
    lineChart(chartBox, {
      dates: v.dates,
      height: 280,
      xFormat,
      yFormat: (x) => tl(x, { compact: true }),
      valueFormat: (x) => tl(x),
      series: [
        { name: 'Portföy değeri', values: v.values, color: 'var(--accent)', fill: true },
        { name: 'Yatırılan anapara', values: inv.values, color: 'var(--teal)', dashed: true, width: 1.8 },
      ],
    });
  };

  const chartSub = h('span', { class: 'sub' }, subTexts[chartMode] || subTexts.deger);
  const modeSelector = rangeSelector(chartMode, (mode) => {
    chartMode = mode.key;
    savedChartMode = chartMode;
    chartSub.textContent = subTexts[chartMode];
    drawChart();
  }, [
    { key: 'deger', label: 'Değer', title: 'Portföy değeri ve yatırılan para' },
    { key: 'kazanc', label: 'Kazanç ₺', title: 'Para girişleri hariç kazanç (TL)' },
    { key: 'getiri', label: 'Getiri %', title: 'Para girişlerinden arındırılmış gerçek getiri (%)' },
  ]);
  const head = h('div', { class: 'card-head' },
    h('div', {},
      h('div', { class: 'chart-title-row' }, h('h2', {}, 'Portföy Değeri ve Yatırılan Para'), modeSelector),
      chartSub),
    rangeSelector(rangeKey, (r) => {
      rangeKey = r.key;
      savedChartRange = rangeKey;
      drawChart();
    }, [{ key: '1h', label: '1H', days: 7, title: 'Son 1 hafta' }, ...RANGES].map((range) => range.key === 'all'
      ? { ...range, label: 'Başlangıç', title: 'Yatırım başlangıcından itibaren' } : range)));

  // Kayıtlı günler: Midas'ta görülen geçmiş gün toplamları elle eklenip düzeltilebilir.
  const historyEditor = () => {
    const stored = valueHistory();
    const dateInput = h('input', {
      type: 'date', max: todayInIstanbul(), value: historyDraft.date || null,
      oninput: () => { historyDraft.date = dateInput.value; },
    });
    const valueInput = h('input', {
      type: 'number', step: 'any', min: '0', placeholder: 'Hesaplanan toplam ₺', value: historyDraft.value || null,
      oninput: () => { historyDraft.value = valueInput.value; },
    });
    // Hepsi saklanır; liste uzamasın diye yalnızca son 14 günün kaydı gösterilir (eski gün yine tarihle düzeltilebilir).
    const allDates = Object.keys(stored).sort().reverse();
    const cutoff = new Date(`${todayInIstanbul()}T12:00:00Z`);
    cutoff.setUTCDate(cutoff.getUTCDate() - 13);
    const since = cutoff.toISOString().slice(0, 10);
    const rows = allDates.filter((date) => date >= since).map((date) => h('tr', {},
      h('td', { style: 'text-align:left' }, fmtDate(date)),
      h('td', {}, tl(stored[date])),
      h('td', {}, h('button', {
        class: 'btn btn-sm', type: 'button',
        onclick: () => { removePortfolioValue(date); ctx.refresh(); },
      }, 'Sil'))));
    const box = h('details', {
      style: 'margin-top:10px', open: historyDraft.open,
      ontoggle: () => { historyDraft.open = box.open; },
    },
      h('summary', { style: 'cursor:pointer;font-size:.8125rem' }, `Kayıtlı günler (son 14 gün · toplam ${allDates.length}) · geçmiş gün ekle / düzelt`),
      h('p', { class: 'dim', style: 'margin:8px 0;font-size:.8125rem' },
        frozenValue > 0.5
          ? `O günün hesaplanan toplamını gir: Midas toplamından tasfiyedeki fonları (${frozenRows.map((row) => row.code).join(', ')}) çıkar, kripto dahil. Aynı gün varsa üzerine yazılır; hafta sonu tarihi Cuma’ya kaydedilir.`
          : 'Midas’ta gördüğün bir günün toplam değerini (yatırım + kripto) gir. Aynı gün varsa üzerine yazılır; hafta sonu tarihi Cuma’ya kaydedilir.'),
      h('div', { class: 'btn-row', style: 'align-items:center' }, dateInput, valueInput,
        h('button', {
          class: 'btn btn-primary btn-sm', type: 'button',
          onclick: () => {
            const saved = setPortfolioValue(dateInput.value, valueInput.value);
            if (!saved) { toast('Tarih ve 0’dan büyük bir tutar gir'); return; }
            toast(`${fmtDate(saved)} değeri kaydedildi`);
            historyDraft.date = '';
            historyDraft.value = '';
            ctx.refresh();
          },
        }, 'Kaydet')),
      rows.length ? h('div', { class: 'table-wrap', style: 'max-width:420px;margin-top:8px' }, h('table', {},
        h('tbody', {}, rows))) : null);
    return box;
  };

  if (!chartDates.length && !hasMidasTotal) return null;
  return { node: h('section', { class: 'card sec-lite sec-blue' }, head, chartBox, hasMidasTotal ? historyEditor() : null), draw: drawChart };
}

/** Para giriş − çıkış: son 18 ayın yatırılan/çekilen parası (fon alım-satımı ve kripto aktarımı hariç). */
export function cashflowMonthsCard() {
  const start = trackingStart();
  const byMonth = new Map();
  for (const flow of portfolioFlows()) {
    if (flow.kind === 'kripto' || (start && flow.date < start) || !Number(flow.amount)) continue;
    const month = String(flow.date).slice(0, 7);
    byMonth.set(month, (byMonth.get(month) || 0) + Number(flow.amount));
  }
  const sonAylar = [...byMonth.entries()].sort().slice(-18).map(([month, amount]) => ({ month, amount }));
  const kutu = h('div');
  const card = toneCard({
    tone: 'indigo', icon: '⇅', title: 'Para Giriş − Çıkış',
    sub: sonAylar.length
      ? `Son ${sonAylar.length} ay · hesaba yatırılan ve çekilen para`
      : `${start ? `${fmtDate(start)}’den beri ` : ''}para girişi ya da çıkışı yok`,
    figure: tlSigned(sonAylar.reduce((sum, m) => sum + m.amount, 0)), figureSub: 'dönem toplamı',
  }, kutu);
  if (!sonAylar.length) kutu.append(h('p', { class: 'dim', style: 'margin:0' }, 'Hesaba para yatırdığında ya da çektiğinde aylar burada görünecek. Fon alım-satımı buraya girmez.'));
  else barChart(kutu, {
    items: sonAylar.map((m) => ({
      label: new Intl.DateTimeFormat('tr-TR', { month: 'short', year: 'numeric', timeZone: 'UTC' })
        .format(new Date(`${m.month}-15T12:00:00Z`)),
      value: m.amount,
    })),
    format: (v) => tlSigned(v),
    labelWidth: 70,
  });
  return card;
}

/** Gerçekleşen kâr/zarar: kayıt başlangıcından beri ve yıllara göre. Döner: kart ya da null. */
export function realizedCard({ nakit, ledgerRealized, yearlyRealizedTotal }) {
  if (!nakit.realizedByYear.length && !trackingStart()) return null;
  // Portföy kaydı 16.10.2026'da başladı: başlıktaki rakam o günden beri gerçekleşen kâr/zarar.
  // Yıl kutucukları o yılın tamamıdır (kayıt öncesi satışlar da dahil).
  const startDate = trackingStart() || Object.keys(valueHistory()).sort()[0] || null;
  const sinceSales = !startDate ? []
    : trackingStart() && ledgerRealized ? ledgerRealized
      : nakit.realizedSales.filter((sale) => sale.date >= startDate);
  const sinceTotal = sinceSales.reduce((sum, sale) => sum + sale.amount, 0);
  const byCode = new Map();
  for (const sale of sinceSales) byCode.set(sale.code, (byCode.get(sale.code) || 0) + sale.amount);
  const codeRows = [...byCode.entries()].sort((x, y) => x[1] - y[1]);
  return toneCard({
    tone: 'slate', icon: '∑', title: 'Gerçekleşen Kâr/Zarar',
    sub: startDate
      ? `Yalnızca satılan pozisyonlardan · ${fmtDate(startDate)}’den beri ve yıllara göre; açık pozisyonlar dahil değil`
      : 'Yalnızca satılan pozisyonlardan; açık pozisyonlar dahil değil',
    figure: tlSigned(startDate ? sinceTotal : yearlyRealizedTotal),
    figureSub: startDate ? `${fmtDate(startDate)}’den beri` : 'toplam',
  },
  h('div', { class: 'year-tiles' },
    startDate ? h('div', { class: `year-tile ${cls(sinceTotal)}` },
      h('span', {}, `${fmtDate(startDate)}’DEN BERİ`),
      h('strong', { class: cls(sinceTotal) }, tlSigned(sinceTotal))) : null,
    nakit.realizedByYear.map((y) => h('div', { class: `year-tile ${cls(y.amount)}` },
      h('span', {}, trackingStart() ? `${y.year}` : `${y.year} (TÜM YIL)`),
      h('strong', { class: cls(y.amount) }, tlSigned(y.amount))))),
  !codeRows.length ? h('p', { class: 'dim', style: 'margin:0' },
    `${fmtDate(startDate)}’den beri satış yok; satış yaptıkça kâr/zararı burada görünecek.`) : null,
  codeRows.length ? h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, `${fmtDate(startDate)}’den beri satılan`), h('th', {}, 'Gerçekleşen K/Z'))),
    h('tbody', {}, codeRows.map(([code, amount]) => h('tr', {},
      h('td', {}, h('span', { class: 'code-chip' }, code)),
      h('td', { class: cls(amount) }, tlSigned(amount))))))) : null,
  sinceSales.some((sale) => sale.unmatched)
    ? h('p', { class: 'dim', style: 'margin:0;font-size:.8125rem' },
      'Bazı satışların alış kaydı eksik (yukarıdaki uyarı); onların eşleşmeyen kısmı hesaba katılmadı.') : null);
}

/** Satış adedi alışları aşan varlıklar: işlemleri ve silme düğmesiyle uyarı. Döner: uyarı ya da null. */
export function oversoldNotice({ analysis, ctx }) {
  const oversold = analysis.holdings.filter((x) => x.oversold
    && (!trackingStart() || String(x.oversoldDate || '') >= trackingStart()));
  if (!oversold.length) return null;
  // Her sorunlu varlığın işlemleri tarih sırasıyla, elde kalan adetle birlikte: eldekinden
  // fazla satılan satır işaretlenir ve hatalı kayıt buradan silinebilir.
  const allTx = ctx.analysisTransactions || transactions();
  const tradeTable = (code) => {
    let balance = 0;
    const list = allTx.filter((tx) => tx.code === code && tx.units > 0)
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.type === 'AL' ? -1 : 1));
    return h('div', { class: 'table-wrap', style: 'margin-top:8px' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Tarih'), h('th', {}, 'İşlem'), h('th', {}, 'Adet'),
        h('th', {}, 'Fiyat'), h('th', {}, 'Elde kalan'), h('th', {}, ''))),
      h('tbody', {}, list.map((tx) => {
        const before = balance;
        balance = tx.type === 'SAT' ? Math.max(0, balance - tx.units) : balance + tx.units;
        const excess = tx.type === 'SAT' && tx.units > before + 1e-9;
        return h('tr', { style: excess ? 'background:var(--down-soft)' : null },
          h('td', {}, fmtDate(tx.date)),
          h('td', { class: tx.type === 'SAT' ? 'down' : 'up' }, tx.type === 'SAT' ? 'Satış' : 'Alış'),
          h('td', {}, fmtUnits(tx.units)),
          h('td', {}, money(tx.price)),
          h('td', {}, excess ? h('span', { class: 'down' }, `eldeki ${fmtUnits(before)} · fazla ${fmtUnits(tx.units - before)}`) : fmtUnits(balance)),
          h('td', {}, h('button', {
            class: 'btn btn-sm btn-danger', type: 'button',
            onclick: async () => {
              const ok = await confirmDialog('İşlemi sil',
                `${fmtDate(tx.date)} tarihli ${code} ${tx.type === 'SAT' ? 'satış' : 'alış'} kaydı (${fmtUnits(tx.units)} adet) silinsin mi? Midas pozisyonların ve toplam değer etkilenmez.`,
                { danger: true, okLabel: 'Sil' });
              if (ok) { removeTransaction(tx.id); toast(`${code} işlemi silindi`); ctx.refresh(); }
            },
          }, 'Sil')));
      }))));
  };
  return h('div', { class: 'notice warn' },
    h('div', {}, `Dikkat: ${oversold.map((x) => x.code).join(', ')} satış adetleri kayıtlı alışları aşıyor. `
      + 'Eşleşmeyen fazla adetlerin kâr/zararı hesaplanmadı. Hatalı satışı ya da eksik alışı aşağıdan kontrol et; '
      + 'yanlış kaydı Sil ile kaldırabilirsin. Midas pozisyonların ve toplam değer bu kayıtlardan etkilenmez.'),
    ...oversold.map((holding) => rememberOpen(h('details', { style: 'margin-top:8px' },
      h('summary', { style: 'cursor:pointer;font-weight:600' }, `${holding.code} işlemleri`),
      tradeTable(holding.code)), `fazla-satis-${holding.code}`)));
}

/** Bankadan alınan tahvil/eurobond kartı (yoksa null): değeri iki ödeme arasında sabit; kâr kupon ve vade günü yazılır (bonds.js). */
export function bondHoldingsCard({ bondsNow, portfolioTotal }) {
  const today = todayInIstanbul();
  const held = bonds().filter((bond) => isNum(bondValueTRY(bond, today)) && bondValueTRY(bond, today) > 0);
  if (!held.length) return null;
  const rows = held.map((bond) => {
    const value = bondValueTRY(bond, today);
    const next = bondCashflows(bond).find((flow) => flow.date > today);
    const rate = bondYield(bond);
    return h('tr', {},
      h('td', { style: 'text-align:left' }, h('span', { class: 'code-chip' }, bond.isin),
        h('div', { class: 'dim', style: 'font-size:.75rem' }, `${bond.kind === 'eurobond' ? 'Eurobond' : 'Tahvil'} · vade ${fmtDate(bond.maturity)}`)),
      h('td', {}, tl(value)),
      h('td', {}, isNum(rate) ? pct(rate * 100, 1) : '—'),
      h('td', {}, next ? fmtDate(next.date) : '—'));
  });
  return toneCard({
    tone: 'teal', icon: '%', title: 'Tahvil / Eurobond',
    sub: 'bankadan · alış değeriyle; kâr kupon ve vade günü yazılır',
    figure: tl(bondsNow),
    figureSub: portfolioTotal > 0 ? `portföyün ${pct(bondsNow / portfolioTotal * 100, 1)}` : `${held.length} tahvil`,
    collapsible: 'panel-tahvil',
  }, h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', { style: 'text-align:left' }, 'Tahvil'), h('th', {}, 'Değer'),
      h('th', {}, 'Yıllık getiri'), h('th', {}, 'Sonraki ödeme'))),
    h('tbody', {}, rows))));
}
