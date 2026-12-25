/* Fonlar: arama, risk-getiri haritası, karşılaştırma ve fon detayı. */

import {
  h, bigTL, pct, pctSigned, money, num, cls, isNum, colorAt, debounce, openModal, fmtDate, addDays, toast, priceStopped,
} from '../util.js';
import {
  DB, loadHistory, loadHistories, cachedHistory, priceAtIndex, lastIndex, indexForDate, ensureFullFunds,
} from '../data.js';
import { lineChart, donutWithLegend, scatterChart, correlationTable } from '../charts.js';
import { dailyReturns, correlation } from '../portfolio.js';
import { rollingReturns } from '../insights.js';
import { sortableTable, RANGES, rangeSelector, tonedSection } from './common.js';
import { remember } from '../screen-memory.js';

const PAGE_SIZE = 60;
const MAX_KARSILASTIRMA = 5;

// SPK sınıflandırmasında serbest şemsiye fonları, GYF ve GSYF nitelikli
// yatırımcıya yöneliktir. Bunları genel fon keşif ekranında göstermiyoruz.
function requiresQualifiedInvestor(fund) {
  const kind = String(fund.kind || '').toUpperCase();
  const descriptor = `${fund.cat || ''} ${fund.name || ''}`.toLocaleLowerCase('tr');
  return ['GYF', 'GSYF'].includes(kind)
    || /serbest|gayrimenkul yatırım fonu|girişim sermayesi yatırım fonu|nitelikli yatırımcı/.test(descriptor);
}

/** Fonun kendi kategorisi içindeki yerini anlatan kısa cümle. */
function yuzdelikMetni(fund) {
  const p = fund.pct?.['1y'];
  if (!isNum(p) || !fund.catRanked) return null;
  return `${fund.cat} kategorisindeki ${fund.catRanked} fon içinde 1 yıllık getiride `
    + `${fund.catRank}. sırada (yüzde ${p.toFixed(0)}'lik dilim).`;
}

/* ------------------------------------------------------------ fon detay penceresi */

export async function showFundDetail(code, ctx) {
  // Fon kartı getiri, risk ve ücretleri gösterir: açılışta yüklenmeyen tam listeyi ister.
  await ensureFullFunds().catch((error) => console.warn('Tam fon listesi yüklenemedi', error));
  const fund = DB.byCode.get(code);
  if (!fund) return;

  const chartBox = h('div', { class: 'chart' });
  const body = h('div', { class: 'stack' });
  const close = openModal(`${fund.code} · ${fund.name}`, body, { wide: true });

  const stat = (label, value, klass) => h('div', { class: 'card kpi' },
    h('div', { class: 'kpi-label', text: label }),
    h('div', { class: `kpi-value ${klass || ''}`, style: 'font-size:1.0625rem', text: value }));

  body.append(h('div', { class: 'grid grid-kpi' },
    stat('Son Fiyat', money(fund.price)),
    stat('Günlük', pctSigned(fund.chg), cls(fund.chg)),
    stat('1 Yıl', pctSigned(fund.ret?.['1y'], 1), cls(fund.ret?.['1y'])),
    stat('Oynaklık', isNum(fund.vol) ? pct(fund.vol, 1) : '—'),
    stat('Maks. Düşüş', isNum(fund.mdd) ? pct(fund.mdd, 1) : '—', 'down')));

  const yuzdelik = yuzdelikMetni(fund);
  if (yuzdelik) {
    body.append(h('div', { class: 'notice' },
      h('b', {}, 'Kategorisindeki yeri: '), yuzdelik,
      isNum(fund.pct?.vol)
        ? ` Oynaklıkta yüzde ${fund.pct.vol.toFixed(0)}'lik dilimde (yüksek dilim = daha dalgalı).`
        : ''));
  }

  let rangeKey = '1y';
  const head = h('div', { class: 'card-head' },
    h('div', {}, h('h3', {}, 'Fiyat Geçmişi'),
      h('span', { class: 'sub' }, `Son veri: ${fmtDate(fund.date)}`)),
    h('div', { class: 'seg' }, RANGES.map((r) => h('button', {
      type: 'button', 'aria-pressed': r.key === rangeKey ? 'true' : 'false',
      onclick: (e) => {
        rangeKey = r.key;
        e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => {
          b.setAttribute('aria-pressed', String(b === e.currentTarget));
        });
        draw();
      },
    }, r.label))));

  body.append(h('section', { class: 'card sec-lite sec-blue' }, head, chartBox));

  const hist = await loadHistory(code);
  const end = lastIndex();

  function draw() {
    const days = RANGES.find((r) => r.key === rangeKey)?.days ?? 0;
    const from = days
      ? Math.max(hist.i, Math.max(0, indexForDate(addDays(DB.calendar[end], -days))))
      : hist.i;
    const dates = [], values = [];
    for (let i = from; i <= end; i++) {
      dates.push(DB.calendar[i]);
      const k = i - hist.i;
      values.push(k >= 0 && k < hist.p.length ? hist.p[k] : null);
    }
    lineChart(chartBox, {
      dates, height: 260, legend: false,
      yFormat: (v) => num(v, 2),
      valueFormat: (v) => `${money(v)} ₺`,
      series: [{ name: fund.code, values, color: 'var(--accent)', fill: true }],
    });
  }
  draw();

  const returnsRow = h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, ['1 Hafta', '1 Ay', '3 Ay', '6 Ay', '1 Yıl', '3 Yıl']
      .map((l) => h('th', { style: 'text-align:center' }, l)))),
    h('tbody', {}, h('tr', {}, ['1h', '1a', '3a', '6a', '1y', '3y'].map((k) => h('td', {
      class: cls(fund.ret?.[k]), style: 'text-align:center',
    }, pctSigned(fund.ret?.[k], 1)))))));
  body.append(tonedSection('blue', '⇄', 'Dönemsel Getiriler', null, returnsRow));

  /* Yuvarlanan getiri: tek bir dönemin şansını tutarlılıktan ayırır. */
  const tarihler = [], fiyatlar = [];
  for (let i = hist.i; i <= end; i++) {
    tarihler.push(DB.calendar[i]);
    fiyatlar.push(priceAtIndex(hist, i));
  }
  const yuvarlanan = rollingReturns(tarihler, fiyatlar, 365);
  if (yuvarlanan) {
    body.append(tonedSection('teal', '↻', 'Yuvarlanan 1 Yıllık Getiri',
      `${yuvarlanan.count} farklı 1 yıllık dönem üzerinden`,
      h('p', { class: 'dim', style: 'margin:0 0 12px;font-size:.8125rem' },
        'Tek bir "1 yıllık getiri" rakamı, hangi güne baktığına göre çok değişir. '
        + 'Bu tablo geçmişteki tüm 1 yıllık dönemleri gösterir: en iyi ile en kötü '
        + 'arasındaki fark ne kadar büyükse, fonun sonucu o kadar zamanlamaya bağlı.'),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {},
          h('th', { style: 'text-align:center' }, 'En kötü'),
          h('th', { style: 'text-align:center' }, 'Ortanca'),
          h('th', { style: 'text-align:center' }, 'En iyi'),
          h('th', { style: 'text-align:center' }, 'Kazançlı dönem oranı'))),
        h('tbody', {}, h('tr', {},
          h('td', { class: cls(yuvarlanan.worst), style: 'text-align:center' },
            pctSigned(yuvarlanan.worst, 1)),
          h('td', { class: cls(yuvarlanan.median), style: 'text-align:center' },
            pctSigned(yuvarlanan.median, 1)),
          h('td', { class: cls(yuvarlanan.best), style: 'text-align:center' },
            pctSigned(yuvarlanan.best, 1)),
          h('td', { style: 'text-align:center' }, pct(yuvarlanan.positiveShare, 0))))))));
  }

  const allocItems = Object.entries(fund.alloc || {})
    .sort((a, b) => b[1] - a[1])
    .map(([label, value], i) => ({ label, value, color: colorAt(i) }));

  body.append(h('div', { class: 'grid grid-2' },
    allocItems.length
      ? tonedSection('violet', '◔', 'Varlık Dağılımı', 'Fonun portföyü', donutWithLegend(allocItems, {
        centerTop: `${allocItems.length}`, centerBottom: 'varlık sınıfı',
        format: (v) => `%${v.toFixed(1)}`,
      }))
      : null,
    tonedSection('slate', 'i', 'Fon Bilgileri', null,
      h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {},
        h('tr', {}, h('td', {}, 'Kategori'), h('td', {},
          fund.cat,
          h('span', { class: 'pill', style: 'margin-left:6px' },
            fund.catSrc === 'tefas' ? 'TEFAS resmi' : 'ünvandan'))),
        h('tr', {}, h('td', {}, 'Tip'), h('td', {},
          { YAT: 'Yatırım Fonu', EMK: 'Emeklilik Fonu', BYF: 'Borsa Yatırım Fonu' }[fund.kind]
          || fund.kind)),
        h('tr', {}, h('td', {}, 'Portföy Büyüklüğü'), h('td', {}, bigTL(fund.size))),
        h('tr', {}, h('td', {}, 'Yatırımcı Sayısı'), h('td', {},
          isNum(fund.inv) ? new Intl.NumberFormat('tr-TR').format(fund.inv) : '—')),
        // Yönetim ücreti ve stopaj: TEFAS Quant'ın haftalık FVT verisinden (veri güncellemesinde eklenir).
        isNum(fund.fee) ? h('tr', {}, h('td', {}, 'Yönetim Ücreti (yıllık)'), h('td', {},
          `%${num(fund.fee, 2)}`,
          isNum(fund.feeCat) ? h('span', {
            class: `pill${fund.fee > fund.feeCat * 1.25 ? ' down' : fund.fee < fund.feeCat * 0.8 ? ' up' : ''}`,
            style: 'margin-left:6px', title: 'Aynı kategorideki fonların ortanca yönetim ücreti',
          }, `kategori ortancası %${num(fund.feeCat, 2)}`) : null)) : null,
        isNum(fund.st) ? h('tr', {}, h('td', {}, 'Stopaj'), h('td', {}, `%${num(fund.st, 1)}`)) : null,
        h('tr', {}, h('td', {}, 'TEFAS Sayfası'), h('td', {},
          h('a', {
            href: `https://www.tefas.gov.tr/FonAnaliz.aspx?FonKod=${encodeURIComponent(fund.code)}`,
            target: '_blank', rel: 'noopener noreferrer', style: 'color:var(--accent)',
          }, 'aç ↗')))))))));

  body.append(h('div', { class: 'btn-row', style: 'justify-content:flex-end' },
    h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Kapat'),
    h('button', {
      class: 'btn btn-primary', type: 'button',
      onclick: () => { close(); ctx.navigate('islemler', { code }); },
    }, 'Bu fona işlem ekle')));
}

/* ---------------------------------------------------------- karşılaştırma ekranı */

async function showComparison(codes, ctx) {
  const fonlar = codes.map((c) => DB.byCode.get(c)).filter(Boolean);
  if (fonlar.length < 2) return;

  const body = h('div', { class: 'stack' });
  openModal(`${fonlar.length} Fon Karşılaştırması`, body, { wide: true });
  const chartBox = h('div', { class: 'chart' });

  let rangeKey = '1y';
  const head = h('div', { class: 'card-head' },
    h('div', {}, h('h3', {}, 'Getiri Karşılaştırması'),
      h('span', { class: 'sub' }, 'Ortak dönem başında her fon 100 birim kabul edilir')),
    h('div', { class: 'seg' }, RANGES.map((r) => h('button', {
      type: 'button', 'aria-pressed': r.key === rangeKey ? 'true' : 'false',
      onclick: (e) => {
        rangeKey = r.key;
        e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => {
          b.setAttribute('aria-pressed', String(b === e.currentTarget));
        });
        draw();
      },
    }, r.label))));
  body.append(h('section', { class: 'card sec-lite sec-blue' }, head, chartBox));

  await loadHistories(codes);
  const end = lastIndex();

  function draw() {
    const days = RANGES.find((r) => r.key === rangeKey)?.days ?? 0;
    const requestedFrom = days
      ? Math.max(0, indexForDate(addDays(DB.calendar[end], -days)))
      : Math.min(...fonlar.map((f) => f.i0 ?? 0));
    const histories = fonlar.map((fund) => cachedHistory(fund.code));
    const availableStart = Math.max(requestedFrom, ...histories.map((history) => history?.i ?? end));
    let commonStart = -1;
    for (let index = availableStart; index <= end; index += 1) {
      if (histories.every((history) => {
        const price = priceAtIndex(history, index);
        return isNum(price) && price > 0;
      })) { commonStart = index; break; }
    }
    if (commonStart < 0 || commonStart >= end) {
      chartBox.replaceChildren(h('p', { class: 'dim', style: 'padding:18px 0;text-align:center' },
        'Seçilen fonlar için ortak dönem fiyat geçmişi yetersiz.'));
      return;
    }
    const dates = DB.calendar.slice(commonStart, end + 1);

    const seriler = fonlar.map((f, k) => {
      const hist = histories[k];
      const taban = priceAtIndex(hist, commonStart);
      const ham = dates.map((_, offset) => priceAtIndex(hist, commonStart + offset));
      return {
        name: f.code,
        color: colorAt(k),
        values: ham.map((v) => (isNum(v) && isNum(taban) && taban > 0 ? (v / taban) * 100 : null)),
      };
    });
    lineChart(chartBox, {
      dates, series: seriler, height: 300, baseline: 100,
      yFormat: (v) => num(v, 0),
      valueFormat: (v) => `${num(v, 2)} birim (${pctSigned(v - 100, 2)})`,
    });
  }
  draw();

  body.append(tonedSection('indigo', '▦', 'Metrikler', null,
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {},
        h('th', { style: 'text-align:left' }, 'Fon'),
        h('th', { style: 'text-align:left' }, 'Kategori'),
        h('th', {}, '1 Ay'), h('th', {}, '1 Yıl'), h('th', {}, '3 Yıl'),
        h('th', {}, 'Oynaklık'), h('th', {}, 'Maks. Düşüş'), h('th', {}, 'Büyüklük'))),
      h('tbody', {}, fonlar.map((f, k) => h('tr', {},
        h('td', {},
          h('span', {
            class: 'swatch',
            style: 'width:9px;height:9px;border-radius:3px;display:inline-block;'
              + `margin-right:7px;background:${colorAt(k)}`,
          }),
          h('span', { class: 'code-chip' }, f.code)),
        h('td', { style: 'text-align:left' }, f.cat),
        h('td', { class: cls(f.ret?.['1a']) }, pctSigned(f.ret?.['1a'], 1)),
        h('td', { class: cls(f.ret?.['1y']) }, pctSigned(f.ret?.['1y'], 1)),
        h('td', { class: cls(f.ret?.['3y']) }, pctSigned(f.ret?.['3y'], 1)),
        h('td', {}, isNum(f.vol) ? pct(f.vol, 1) : '—'),
        h('td', { class: 'down' }, isNum(f.mdd) ? pct(f.mdd, 1) : '—'),
        h('td', {}, bigTL(f.size)))))))));

  // Birlikte hareket eden fonlar çeşitlendirme sağlamaz; korelasyonu göster.
  const bas = Math.max(0, end - 260);
  const getiriler = fonlar.map((f) => {
    const hist = cachedHistory(f.code);
    const fiyatlar = [];
    for (let i = bas; i <= end; i++) fiyatlar.push(priceAtIndex(hist, i));
    return dailyReturns(fiyatlar);
  });
  const matris = fonlar.map((_, i) => fonlar.map((__, j) => (
    i === j ? 1 : correlation(getiriler[i], getiriler[j])
  )));
  body.append(tonedSection('orange', '⋈', 'Aralarındaki Korelasyon',
    "Son 1 yıl · 1'e yakın = aynı yöne hareket eder",
    correlationTable(fonlar.map((f) => f.code), matris)));
}

/* ------------------------------------------------------------------ fon listesi */

export function renderFonlar(ctx) {
  const root = h('div', { class: 'stack' });
  const visibleFunds = DB.funds.filter((fund) => !requiresQualifiedInvestor(fund));
  const comparableFunds = visibleFunds.filter((fund) => ['YAT', 'EMK'].includes(String(fund.kind || '').toUpperCase()));
  const categories = [...new Set(visibleFunds.map((f) => f.cat))]
    .sort((a, b) => a.localeCompare(b, 'tr'));
  const kinds = [...new Set(visibleFunds.map((f) => f.kind))];

  const state = remember('fonlar', () => ({
    query: '', cat: '', kind: '', limit: PAGE_SIZE, onlyMine: false, sort: { key: 'size', dir: 'desc' },
    secili: new Set(), compare: new Set(), compareRange: '1y',
  }));
  const mine = new Set((ctx.analysis?.open || []).map((x) => x.code));
  const { secili, compare: fundCompareSelected } = state;

  const search = h('input', {
    type: 'search', placeholder: 'Fon kodu veya ünvan ara…',
    style: 'min-width:200px;flex:1 1 220px',
  });
  const catSel = h('select', {},
    h('option', { value: '' }, 'Tüm kategoriler'),
    categories.map((c) => h('option', { value: c }, c)));
  const kindSel = h('select', {},
    h('option', { value: '' }, 'Tüm tipler'),
    kinds.map((k) => h('option', { value: k },
      { YAT: 'Yatırım', EMK: 'Emeklilik', BYF: 'Borsa Yatırım' }[k] || k)));
  const mineBtn = h('button', { class: 'btn', type: 'button' }, 'Sadece portföyüm');
  const showMineBtn = () => {
    mineBtn.setAttribute('aria-pressed', String(state.onlyMine));
    mineBtn.style.background = state.onlyMine ? 'var(--accent-soft)' : '';
  };
  search.value = state.query;
  catSel.value = state.cat;
  state.cat = catSel.value; // listede artık olmayan seçim düşer
  kindSel.value = state.kind;
  state.kind = kindSel.value;
  showMineBtn();

  const tableBox = h('div');
  const countLabel = h('span', { class: 'sub' });
  const compareBar = h('div', { style: 'display:none' });

  /* --------------------------------------------------------- risk-getiri haritası */

  const scatterBox = h('div', { class: 'chart' });
  const scatterBilgi = h('span', { class: 'sub' });

  const cizHarita = () => {
    const noktalar = visibleFunds
      .filter((f) => isNum(f.vol) && isNum(f.ret?.['1y']))
      .filter((f) => (!state.cat || f.cat === state.cat))
      .filter((f) => (!state.kind || f.kind === state.kind))
      .map((f) => ({
        x: f.vol, y: f.ret['1y'], label: f.code,
        highlight: mine.has(f.code), code: f.code,
      }));
    scatterBilgi.textContent = `${noktalar.length} fon`
      + (mine.size ? ' · vurgulu noktalar senin fonların' : '');
    scatterChart(scatterBox, {
      points: noktalar,
      height: 340,
      yMinLimit: 0,
      yMaxLimit: 100,
      yQuantiles: [0, 1],
      xQuantiles: [0.01, 0.99],
      xLabel: 'Yıllık oynaklık',
      yLabel: '1 yıllık getiri',
      robust: true,
      onPick: (p) => showFundDetail(p.code, ctx),
    });
  };

  root.append(h('section', { class: 'card sec-lite sec-blue' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h2', {}, 'Risk-Getiri Haritası'), scatterBilgi)),
    h('p', { class: 'dim', style: 'margin:0 0 10px;font-size:.8125rem' },
      'Sağa gidildikçe risk, yukarı çıkıldıkça getiri artar. Yoğun bölgeyi okunur tutmak için '
      + 'eksenler uç değerlerden arındırılmıştır; kenardaki noktaların gerçek değerini üzerine '
      + 'gelerek görebilirsin. Filtreler haritayı daraltır; bir noktaya tıklayınca fon detayı açılır.'),
    scatterBox));

  /* ------------------------------------------------------- fon getiri kıyaslaması */

  const fundCompareSearch = h('input', {
    type: 'search', placeholder: 'Fon kodu veya ünvan yaz…',
    'aria-label': 'Karşılaştırmak için yatırım veya emeklilik fonu ara',
    style: 'min-width:220px;flex:1 1 260px',
  });
  const fundCompareSuggestions = h('div', {
    style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px',
  });
  const fundCompareChart = h('div', { class: 'chart' });
  const fundCompareSelectedList = h('div', { class: 'btn-row', style: 'margin-top:10px' });
  const fundCompareSummary = h('div', { class: 'btn-row', style: 'margin-top:10px' });
  let fundCompareRenderId = 0;
  const renderFundComparison = () => {
    const renderId = ++fundCompareRenderId;
    fundCompareSummary.replaceChildren();
    const query = fundCompareSearch.value.trim().toLocaleUpperCase('tr');
    const matches = query
      ? comparableFunds.filter((fund) => fund.code.toLocaleUpperCase('tr').includes(query)
        || fund.name.toLocaleUpperCase('tr').includes(query)).slice(0, 8)
      : [];
    fundCompareSuggestions.replaceChildren(...matches.map((fund) => h('button', {
      class: 'btn btn-sm', type: 'button',
      disabled: fundCompareSelected.has(fund.code),
      title: fund.name,
      onclick: () => addFundToCompare(fund),
    }, fundCompareSelected.has(fund.code) ? `${fund.code} · Eklendi` : `+ ${fund.code} · ${fund.name}`)));

    const selected = [...fundCompareSelected]
      .map((code) => DB.byCode.get(code))
      .filter((fund) => fund && comparableFunds.includes(fund));
    fundCompareSelectedList.replaceChildren(...selected.map((fund) => h('button', {
      class: 'btn btn-sm', type: 'button',
      'aria-label': `${fund.code} fonunu karşılaştırmadan çıkar`,
      onclick: () => { fundCompareSelected.delete(fund.code); renderFundComparison(); },
    }, `${fund.code} ×`)));
    if (selected.length < 2) {
      fundCompareChart.replaceChildren(h('p', { class: 'dim', style: 'margin:0;padding:18px 0;text-align:center' },
        selected.length
          ? 'Getiri çizgisini görmek için karşılaştırmaya en az bir fon daha ekle.'
          : 'Karşılaştırmak için yukarıdan en az iki fon ara ve ekle.'));
      return;
    }
    const renderSelected = async () => {
      const histories = await loadHistories(selected.map((fund) => fund.code));
      if (renderId !== fundCompareRenderId) return;
      const byCode = new Map(selected.map((fund, index) => [fund.code, histories[index]]));
      const validHistories = selected.map((fund) => byCode.get(fund.code))
        .filter((history) => history && history.p?.length && history.filled?.length);
      if (validHistories.length < 2) {
        fundCompareChart.replaceChildren(h('p', { class: 'dim', style: 'padding:18px 0;text-align:center' },
          'Seçilen fonların en az ikisi için fiyat geçmişi bulunamadı.'));
        return;
      }
      const period = RANGES.find((range) => range.key === state.compareRange) || RANGES[3];
      const latestIndex = Math.min(lastIndex(), ...validHistories.map((history) => history.i + history.p.length - 1));
      const earliestIndex = Math.max(...validHistories.map((history) => history.i));
      const requestedDate = period.days ? addDays(DB.calendar[latestIndex], -period.days) : DB.calendar[0];
      const requestedStart = Math.max(0, indexForDate(requestedDate));
      const startIndex = Math.max(requestedStart, earliestIndex);
      if (latestIndex <= startIndex) {
        fundCompareChart.replaceChildren(h('p', { class: 'dim', style: 'padding:18px 0;text-align:center' },
          'Seçilen dönem için ortak fiyat geçmişi yetersiz.'));
        return;
      }
      const dates = DB.calendar.slice(startIndex, latestIndex + 1);
      const lines = [];
      const endingValues = [];
      for (const fund of selected) {
        const history = byCode.get(fund.code);
        if (!history?.p?.length) continue;
        const basePrice = priceAtIndex(history, startIndex);
        if (!isNum(basePrice) || basePrice <= 0) continue;
        const values = dates.map((_, offset) => {
          const price = priceAtIndex(history, startIndex + offset);
          return isNum(price) && price > 0 ? (price / basePrice) * 100 : null;
        });
        const finalValue = values.at(-1);
        lines.push({ name: fund.code, values, color: colorAt(lines.length), width: 2 });
        endingValues.push({ fund, value: finalValue });
      }
      if (lines.length < 2) {
        fundCompareChart.replaceChildren(h('p', { class: 'dim', style: 'padding:18px 0;text-align:center' },
          'Seçilen fonların ortak başlangıç tarihinde fiyat verisi yetersiz.'));
        return;
      }
      fundCompareChart.replaceChildren();
      lineChart(fundCompareChart, {
        dates,
        series: lines,
        height: 320,
        baseline: 100,
        yFormat: (value) => num(value, 0),
        valueFormat: (value) => `${num(value, 2)} birim · ${pctSigned(value - 100, 2)}`,
      });
      fundCompareSummary.replaceChildren(...endingValues.map(({ fund, value }, index) => h('div', {
        class: 'pill', style: `border-color:${colorAt(index)}`,
      }, `${fund.code}: 100 birim → ${num(value, 2)} birim · ${pctSigned(value - 100, 2)}`)));
    };
    fundCompareChart.replaceChildren(h('p', { class: 'dim', style: 'padding:18px 0;text-align:center' },
      'Fon fiyat geçmişleri yükleniyor…'));
    renderSelected();
  };
  const addFundToCompare = (fund) => {
    if (!fund || fundCompareSelected.has(fund.code)) return;
    if (fundCompareSelected.size >= MAX_KARSILASTIRMA) {
      toast(`En fazla ${MAX_KARSILASTIRMA} fon karşılaştırılabilir`);
      return;
    }
    fundCompareSelected.add(fund.code);
    fundCompareSearch.value = '';
    renderFundComparison();
  };
  fundCompareSearch.addEventListener('input', renderFundComparison);
  fundCompareSearch.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const query = fundCompareSearch.value.trim().toLocaleUpperCase('tr');
    const exact = comparableFunds.find((fund) => fund.code.toLocaleUpperCase('tr') === query);
    const first = exact || comparableFunds.find((fund) => fund.code.toLocaleUpperCase('tr').includes(query)
      || fund.name.toLocaleUpperCase('tr').includes(query));
    if (first) addFundToCompare(first);
  });
  root.append(h('section', { class: 'card sec-lite sec-blue' },
    h('div', { class: 'card-head' }, h('div', {},
      h('h2', {}, 'Fon Getiri Karşılaştırması'),
      h('span', { class: 'sub' }, 'Yalnızca yatırım ve emeklilik fonları · aynı tarihte 100’den başlar')),
      rangeSelector(state.compareRange, (range) => {
        state.compareRange = range.key;
        renderFundComparison();
      })),
    h('p', { class: 'dim', style: 'margin:0 0 10px;font-size:.8125rem' },
      'Her fon için aynı başlangıç gününde 100 birim yatırım varsayılır; çizgiler günlük fiyat değişimine göre kıyaslanır.'),
    fundCompareSearch,
    fundCompareSuggestions,
    fundCompareSelectedList,
    fundCompareSummary,
    h('div', { style: 'margin-top:12px' }, fundCompareChart)));
  renderFundComparison();

  /* ------------------------------------------------------------------- tablo */

  function cizCompareBar() {
    if (!secili.size) { compareBar.style.display = 'none'; return; }
    compareBar.style.display = '';
    compareBar.replaceChildren(h('div', {
      class: 'notice',
      style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap',
    },
    h('span', {}, `${secili.size} fon seçildi: `, h('b', {}, [...secili].join(', '))),
    h('button', {
      class: 'btn btn-sm btn-primary', type: 'button',
      disabled: secili.size < 2,
      onclick: () => showComparison([...secili], ctx),
    }, 'Karşılaştır'),
    h('button', {
      class: 'btn btn-sm', type: 'button',
      onclick: () => { secili.clear(); cizCompareBar(); apply(); },
    }, 'Temizle')));
  }

  const apply = () => {
    const q = state.query.toLocaleUpperCase('tr');
    const rows = visibleFunds.filter((f) => {
      if (state.onlyMine && mine.size && !mine.has(f.code)) return false;
      if (state.cat && f.cat !== state.cat) return false;
      if (state.kind && f.kind !== state.kind) return false;
      if (!q) return true;
      return f.code.includes(q) || f.name.toLocaleUpperCase('tr').includes(q);
    });
    const total = rows.length;
    const shown = Math.min(total, state.limit);
    countLabel.textContent = `${total} fon eşleşti · ${shown} tanesi listeleniyor`;

    const table = sortableTable({
      initialSort: state.sort,
      onSort: (sort) => { state.sort = sort; },
      onRowClick: (row) => showFundDetail(row.code, ctx),
      rows,
      limit: state.limit,
      columns: [
        {
          key: 'sec', label: '', sortable: false,
          render: (f) => {
            const kutu = h('input', {
              type: 'checkbox',
              style: 'width:16px;height:16px;min-height:0;cursor:pointer',
            });
            kutu.checked = secili.has(f.code);
            kutu.addEventListener('click', (e) => e.stopPropagation());
            kutu.addEventListener('change', () => {
              if (kutu.checked) {
                if (secili.size >= MAX_KARSILASTIRMA) {
                  kutu.checked = false;
                  toast(`En fazla ${MAX_KARSILASTIRMA} fon karşılaştırılabilir`);
                  return;
                }
                secili.add(f.code);
              } else secili.delete(f.code);
              cizCompareBar();
            });
            return kutu;
          },
        },
        {
          key: 'code', label: 'Kod', defaultDir: 'asc',
          render: (f) => h('span', {},
            h('span', { class: 'code-chip' }, f.code),
            mine.has(f.code)
              ? h('span', { class: 'pill up', style: 'margin-left:6px' }, 'portföyümde') : null,
            priceStopped(f.date, DB.meta.lastDataDate)
              ? h('span', {
                class: 'pill', style: 'margin-left:6px', title: `Son fiyat ${f.date}`,
              }, 'kapanmış')
              : null),
        },
        {
          key: 'name', label: 'Ünvan', defaultDir: 'asc', align: 'left',
          render: (f) => h('span', { title: f.name }, f.name),
          cellClass: () => 'name',
        },
        { key: 'cat', label: 'Kategori', defaultDir: 'asc', align: 'left' },
        { key: 'price', label: 'Fiyat', render: (f) => money(f.price, 4) },
        {
          key: 'chg', label: 'Günlük',
          render: (f) => h('span', { class: cls(f.chg) }, pctSigned(f.chg)),
        },
        {
          key: 'r1a', label: '1 Ay', sortValue: (f) => f.ret?.['1a'],
          render: (f) => h('span', { class: cls(f.ret?.['1a']) }, pctSigned(f.ret?.['1a'], 1)),
        },
        {
          key: 'r1y', label: '1 Yıl', sortValue: (f) => f.ret?.['1y'],
          render: (f) => h('span', { class: cls(f.ret?.['1y']) }, pctSigned(f.ret?.['1y'], 1)),
        },
        {
          key: 'pct1y', label: 'Kategori sırası', sortValue: (f) => f.pct?.['1y'],
          title: 'Kendi kategorisi içindeki 1 yıllık getiri sırası',
          render: (f) => (isNum(f.pct?.['1y']) && f.catRanked
            ? h('span', { title: yuzdelikMetni(f) || '' },
              `${f.catRank}/${f.catRanked}`,
              h('span', { class: 'dim', style: 'font-size:.75rem;margin-left:5px' },
                `%${f.pct['1y'].toFixed(0)}`))
            : '—'),
        },
        {
          key: 'r3y', label: '3 Yıl', sortValue: (f) => f.ret?.['3y'],
          render: (f) => h('span', { class: cls(f.ret?.['3y']) }, pctSigned(f.ret?.['3y'], 1)),
        },
        { key: 'vol', label: 'Oynaklık', render: (f) => (isNum(f.vol) ? pct(f.vol, 1) : '—') },
        {
          key: 'mdd', label: 'Maks. Düşüş',
          render: (f) => h('span', { class: isNum(f.mdd) ? 'down' : '' },
            isNum(f.mdd) ? pct(f.mdd, 1) : '—'),
        },
        { key: 'size', label: 'Büyüklük', render: (f) => bigTL(f.size) },
      ],
    });

    const more = total > shown
      ? h('div', { style: 'text-align:center;margin-top:12px' },
        h('button', {
          class: 'btn', type: 'button',
          onclick: () => { state.limit += PAGE_SIZE * 3; apply(); },
        }, `Daha fazla göster (${total - shown} kaldı)`))
      : null;

    tableBox.replaceChildren(table.element, more || h('span'));
  };

  search.addEventListener('input', debounce(() => {
    state.query = search.value.trim();
    state.limit = PAGE_SIZE;
    apply();
  }, 200));
  catSel.addEventListener('change', () => {
    state.cat = catSel.value; state.limit = PAGE_SIZE; apply(); cizHarita();
  });
  kindSel.addEventListener('change', () => {
    state.kind = kindSel.value; state.limit = PAGE_SIZE; apply(); cizHarita();
  });
  mineBtn.addEventListener('click', () => {
    state.onlyMine = !state.onlyMine;
    showMineBtn();
    state.limit = PAGE_SIZE;
    apply();
  });

  root.append(h('section', { class: 'card sec-lite sec-blue' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h2', {}, 'Tüm Fonlar'), countLabel)),
    h('div', {
      style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center',
    }, search, catSel, kindSel, mine.size ? mineBtn : null),
    h('p', { class: 'dim', style: 'margin:0 0 10px;font-size:.8125rem' },
      `Karşılaştırmak için soldaki kutuları işaretle (en fazla ${MAX_KARSILASTIRMA} fon). `
      + '"Kategori sırası" sütunu, fonun kendi kategorisindeki yerini gösterir.'),
    compareBar,
    tableBox));

  cizCompareBar();
  apply();
  cizHarita();
  return root;
}
