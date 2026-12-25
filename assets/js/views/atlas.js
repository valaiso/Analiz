/* Atlas düzeni. Sayfalar her temada aynı kodla çizilir; Atlas seçiliyse çizilen sayfa burada yeniden dizilir.
   Bölümler kopyalanmaz, taşınır: düğmeleri ve canlı güncellemeleri çalışmaya devam eder. Bir bölüm bulunamazsa
   o parça atlanır, sayfanın geri kalanı yerinde kalır. Rakamlar görünümlerden (ctx.summary, ctx.goal, ctx.rates),
   account-summary.js'ten ve kayıtlardan gelir. Görünüş css/atlas.css'te. */

import { h, tlSigned, pct, pctSigned, cls, isNum, fmtDate } from '../util.js';
import { DB } from '../data.js';
import { transactions, afterTrackingStart, getMidasAccountSnapshot } from '../store.js';
import { accountSummary } from '../account-summary.js';
import { isAtlas } from '../theme.js';
import { lastDataChecks } from '../verify.js';
import { usdRateOn } from './panel-cashflow.js';
import { todayInIstanbul } from './panel-sections.js';
import { rememberOpen } from '../screen-memory.js';
import { icon } from './atlas-icons.js';

/** Görünümlerdeki bölüm başlıkları. Biri değişirse tests/atlas.test.js uyarır. */
export const TITLES = {
  panel: { chart: 'Portföy Değeri', Fon: 'Fonlar', Hisse: 'Hisseler', ETF: 'ETF’ler', Kripto: 'Kripto', Tahvil: 'Tahvil / Eurobond', Diğer: 'Diğer Varlıklar', Nakit: 'Para Giriş' },
  dagilim: { classes: 'Varlık Sınıfları', map: 'Alan Haritası' },
  risk: { drawdown: 'Zirveden Düşüş', spread: 'Çeşitlendirme' },
  islemler: { cash: 'Nakit Eklenmesi', history: 'İşlem Geçmişi', add: 'Yeni İşlem', midas: 'Midas Aktarımı', dividend: 'Temettü Geliri', bond: 'Tahvil / Bono', euro: 'Eurobond' },
  fonlar: { list: 'Tüm Fonlar', map: 'Risk-Getiri Haritası', compare: 'Fon Getiri Karşılaştırması' },
  ayarlar: { account: 'Hesap ve eşitleme', theme: 'Tema', checks: 'Veri Kontrolü', push: 'Günlük Bildirim', tax: 'Vergi', backup: 'Yedekleme', data: 'Veri Durumu', danger: 'Tehlikeli Bölge' },
};

const CLASSES = {
  Fon: { name: 'Yatırım fonları', color: 'var(--fon)' },
  ETF: { name: 'ETF’ler', color: 'var(--etf)' },
  Hisse: { name: 'Hisseler', color: 'var(--hisse)' },
  Kripto: { name: 'Kripto', color: 'var(--kripto)' },
  Tahvil: { name: 'Tahvil', color: 'var(--tahvil)' },
  Nakit: { name: 'Nakit', color: 'var(--nakit)' },
  Diğer: { name: 'Diğer', color: 'var(--diger)' },
};
const classInfo = (label) => CLASSES[label] || { name: label, color: 'var(--diger)' };

/* Sayfa her dakika yeniden çizilse de açılan bölümler açık kalır. */
let classDetailsOpen = false;
let previewOpen = false;

const HIDE_KEY = 'analiz-tutar-gizli';
let amountsHidden = (() => {
  try { return localStorage.getItem(HIDE_KEY) === '1'; } catch { return false; }
})();

/* ------------------------------------------------------------------ yardımcılar */

const lira = (value) => (isNum(value) ? `₺${value.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—');
const whole = (value) => (isNum(value) ? `₺${Math.round(value).toLocaleString('tr-TR')}` : '—');

function section(node, title) {
  return [...node.querySelectorAll('h2')].find((item) => item.textContent.trim().startsWith(title))?.closest('section') || null;
}

/** Bölüme gider; kapalı kartı önce açar. */
function goTo(target) {
  if (!target) return;
  if (target.classList.contains('sec-closed')) target.querySelector('.sec-toggle')?.click();
  target.scrollIntoView({ block: 'start' });
}

const button = (label, name, onclick, primary = false) => h('button', { class: `btn at-btn${primary ? ' btn-primary' : ''}`, type: 'button', onclick, html: `${icon(name, 16)}<span>${label}</span>` });

function head(node, title, ...actions) {
  const element = h('div', { class: 'at-head no-print' }, h('h1', {}, title), actions.length ? h('div', { class: 'at-actions' }, ...actions) : null);
  node.prepend(element);
  return element;
}

/** Sayfa içi kısa menü. @param entries [etiket, bölüm][] */
function jump(entries) {
  const bar = h('nav', { class: 'at-jump no-print', 'aria-label': 'Sayfa bölümleri' });
  for (const [label, target] of entries) {
    if (!target) continue;
    bar.append(h('button', {
      type: 'button', class: target.closest('.pc-only') ? 'pc-only' : null, 'aria-current': bar.childElementCount ? null : 'true',
      onclick: (event) => {
        bar.querySelector('[aria-current]')?.removeAttribute('aria-current');
        event.currentTarget.setAttribute('aria-current', 'true');
        goTo(target);
      },
    }, label));
  }
  return bar;
}

const band = (cells) => h('section', { class: 'at-band no-print' }, cells.map(([label, value, note, isAmount]) => h('div', { class: 'at-cell' },
  h('span', {}, label), h('b', { class: isAmount ? 'at-amount' : null }, value), h('small', {}, note))));

/** Varlık sınıflarının halkası: dilimler arasında ince boşluk, ortada varlık sayısı. */
function ring(summary) {
  let offset = 0;
  const arcs = summary.classes.map((item) => {
    const arc = `<circle cx="100" cy="100" r="86" fill="none" style="stroke:${classInfo(item.label).color}" stroke-width="21" pathLength="100" `
      + `stroke-dasharray="${Math.max(item.share - 0.8, 0.4)} 100" stroke-dashoffset="${-(offset + 0.4)}" transform="rotate(-90 100 100)"/>`;
    offset += item.share;
    return arc;
  });
  const text = summary.classes.map((item) => `${classInfo(item.label).name} ${pct(item.share, 1)}`).join(', ');
  return h('div', { class: 'at-ring' }, h('span', { html: `<svg viewBox="0 0 200 200" role="img" aria-label="${text}">${arcs.join('')}</svg>` }),
    h('div', {}, h('b', {}, String(summary.assets.length)), 'varlık'));
}

const classList = (summary, onPick) => h('div', { class: 'at-list' }, summary.classes.map((item) => h('button', { type: 'button', onclick: () => onPick(item.label) },
  h('i', { style: `background:${classInfo(item.label).color}` }), classInfo(item.label).name,
  h('span', { class: 'at-amount' }, whole(item.value)), h('b', {}, pct(item.share, 1)))));

const shareOf = (value, summary) => pct(value / summary.total * 100, 1);

function lastScan() {
  const at = getMidasAccountSnapshot()?.stockCapturedAt;
  if (!at) return null;
  const format = (options) => new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', ...options }).format(new Date(at));
  return { day: format({ dateStyle: 'short' }), time: format({ timeStyle: 'short' }) };
}

/* ---------------------------------------------------------------------- sayfalar */

function panel(node, ctx) {
  const { summary } = ctx;
  const hero = node.querySelector('.hero');
  if (!summary?.classes.length || !hero) return;
  const goalCard = node.querySelector('.goal');

  const eye = h('button', { class: 'at-eye', type: 'button' });
  const showEye = () => {
    node.classList.toggle('at-hide', amountsHidden);
    eye.innerHTML = icon(amountsHidden ? 'eyeOff' : 'eye', 17);
    eye.setAttribute('aria-pressed', String(amountsHidden));
    eye.setAttribute('aria-label', amountsHidden ? 'Tutarları göster' : 'Tutarları gizle');
    eye.title = eye.getAttribute('aria-label');
  };
  eye.addEventListener('click', () => {
    amountsHidden = !amountsHidden;
    try { localStorage.setItem(HIDE_KEY, amountsHidden ? '1' : '0'); } catch { /* depo kapalıysa yalnızca bu açılışta geçerli */ }
    showEye();
  });
  showEye();

  const [units, cents] = lira(summary.shownTotal).split(',');
  const wealth = h('section', { class: 'at-band at-wealth' },
    h('div', { class: 'at-total' },
      h('div', {}, 'Toplam portföy değeri', eye),
      h('strong', { class: 'at-amount' }, units, cents ? h('small', {}, `,${cents}`) : null),
      isNum(summary.day) ? h('div', { class: `at-day${summary.day < 0 ? ' is-down' : ''}` },
        isNum(summary.dayPct) ? h('span', { html: `${icon(summary.day < 0 ? 'down' : 'up', 14)}${pct(Math.abs(summary.dayPct), 2)}` }) : null,
        h('b', { class: 'at-amount' }, tlSigned(summary.day)), 'bugün') : null),
    h('div', { class: 'at-gain' },
      h('div', {}, 'Toplam kazanç', h('b', { class: 'at-amount' }, tlSigned(summary.gain))),
      h('div', {}, 'Toplam getiri', h('b', {}, pctSigned(summary.gainPct)))),
    goalCard && ctx.goal ? goalButton(ctx, goalCard) : null);

  // Eski özet kutuları ve "ayrıntı" açıklaması grafiğin altına iner.
  const details = h('div', { class: 'at-details' }, hero.querySelector('.hero-figures'), hero.querySelector('details'));
  hero.replaceWith(wealth);

  const list = h('section', { class: 'card at-classes' },
    h('div', { class: 'at-card-head' }, h('h2', {}, 'Varlık dağılımı'),
      h('button', { class: 'at-round', type: 'button', title: 'Dağılım sayfası', 'aria-label': 'Dağılım sayfasını aç', onclick: () => ctx.navigate('dagilim'), html: icon('up') })),
    h('div', { class: 'at-stack', 'aria-hidden': 'true' }, summary.classes.map((item) => h('i', { style: `flex:${item.share};background:${classInfo(item.label).color}` }))),
    classList(summary, (label) => goTo(section(node, TITLES.panel[label]))));

  const chart = section(node, TITLES.panel.chart);
  if (chart) {
    const pair = h('div', { class: 'at-pair' });
    chart.before(pair);
    pair.append(chart, list);
    // Başlık ve dönem düğmeleri bir satırda, Değer / Kazanç / Getiri seçimi altında.
    const top = chart.querySelector('.card-head');
    const title = top?.querySelector('h2');
    const modes = top?.querySelector('.chart-title-row .seg');
    const ranges = top?.querySelector(':scope > .seg');
    const note = top?.querySelector('.sub');
    if (title && modes && ranges) {
      top.replaceChildren(title, ranges);
      top.after(h('div', { class: 'at-chart-tools' }, modes, note));
    }
    pair.after(details);
  } else {
    wealth.after(list, details);
  }
  for (const { label } of summary.classes) {
    if (label !== 'Nakit') section(node, TITLES.panel[label])?.style.setProperty('--sec', classInfo(label).color);
  }
}

/** Banttaki hedef kutusu; hedef kartındaki seçim (nominal / bugünün parası, vergi) değişince güncellenir. */
function goalButton(ctx, goalCard) {
  const box = h('button', { class: 'at-goal', type: 'button', title: 'Finansal hedefe git', onclick: () => goTo(goalCard) });
  const show = () => {
    const { value, target } = ctx.goal;
    const percent = target > 0 ? value / target * 100 : 0;
    box.replaceChildren(
      h('span', {}, h('span', { style: 'display:contents', html: icon('target') }), 'Birikim hedefi', h('b', {}, pct(percent, 1))),
      h('i', {}, h('i', { style: `width:${Math.min(100, Math.max(0, percent))}%` })),
      h('span', { class: 'at-amount' }, h('span', {}, whole(value)), h('span', {}, whole(target))));
  };
  ctx.goal.onChange = show;
  show();
  return box;
}

function dagilim(node, ctx) {
  const top = head(node, 'Dağılım');
  const summary = accountSummary(todayInIstanbul());
  const classes = section(node, TITLES.dagilim.classes);
  const map = section(node, TITLES.dagilim.map);
  if (!summary || !classes || !map) return;
  const details = h('details', { class: 'at-fold', open: classDetailsOpen },
    h('summary', {}, 'Sınıfların günlük ve toplam kâr/zararı'), classes.querySelector('.sec-body'));
  details.addEventListener('toggle', () => { classDetailsOpen = details.open; });
  const pair = h('div', { class: 'at-pair is-half' },
    h('section', { class: 'card' },
      h('div', { class: 'at-card-head' }, h('h2', {}, TITLES.dagilim.classes), h('span', {}, `${summary.classes.length} sınıf`)),
      h('div', { class: 'at-ring-row' }, ring(summary), classList(summary, () => ctx.navigate('panel'))), details),
    h('section', { class: 'card at-map' },
      h('div', { class: 'at-card-head' }, h('h2', {}, TITLES.dagilim.map), h('span', {}, 'Kutu: değer · renk: kâr/zarar')),
      map.querySelector('.sec-body')));
  classes.remove();
  map.remove();
  const [first] = summary.assets;
  const three = summary.assets.slice(0, 3);
  top.after(pair, band([
    ['Toplam değer', lira(summary.total), `${summary.assets.length} varlık`, true],
    ['En büyük pozisyon', first.name, shareOf(first.value, summary)],
    ['İlk üç varlık', shareOf(three.reduce((sum, item) => sum + item.value, 0), summary), three.map((item) => item.name).join(' · ')],
    ['Nakit', lira(summary.cash), shareOf(summary.cash, summary), true],
  ]));
}

/** Dönem düğmesinin kısa yazısı ('3A') cümle içinde: 'son 3 ay'. */
const periodText = (label) => label.replace(/^(\d+)([HAY])$/, (_, count, unit) => `son ${count} ${{ H: 'hafta', A: 'ay', Y: 'yıl' }[unit]}`);

function kiyaslama(node, ctx) {
  const chartCard = node.querySelector('.sec-lite');
  const toggles = chartCard?.querySelector('.btn-row');
  const ranges = chartCard?.querySelector('.seg');
  const chart = chartCard?.querySelector('.chart');
  if (!toggles || !ranges || !chart || !ctx.rates) { head(node, 'Getiri Kıyaslaması'); return; }
  const top = head(node, 'Getiri Kıyaslaması', ranges);
  chartCard.querySelector('h2').textContent = 'Getirilerin seyri';
  const now = h('div', { class: 'at-gain-now' });
  chart.before(now);
  const rate = () => h('b', { class: 'at-rate' });
  const mine = rate();
  const buttons = [...toggles.querySelectorAll('button')].map((item) => {
    const value = rate();
    item.append(value);
    return value;
  });
  top.after(h('div', { class: 'at-pair' }, chartCard, h('section', { class: 'card at-benches' }, h('h2', {}, 'Kıyas ölçütleri'),
    h('div', { class: 'at-mine' }, h('i', { html: '✓' }), 'Portföyüm', mine), toggles)));
  const write = (element, value) => {
    element.textContent = isNum(value) ? pctSigned(value, 1) : '—';
    element.className = `at-rate ${cls(value)}`;
  };
  const show = () => {
    const rates = ctx.rates.read();
    // Kayıt seçili dönemden kısaysa portföyün getirisi ilk kayıttan beri yazılır; listede dönem uymadığı için boş kalır.
    const covered = isNum(rates.portfolio) && rates.period;
    const value = covered ? rates.portfolio : rates.sinceStart;
    now.replaceChildren(h('b', { class: cls(value) }, isNum(value) ? pctSigned(value, 1) : '—'),
      h('small', {}, `Portföyün getirisi · ${covered ? periodText(rates.period) : `${fmtDate(rates.firstRecord)} tarihinden beri`}`));
    write(mine, rates.portfolio);
    buttons.forEach((element, index) => write(element, rates.benchmarks[index]));
  };
  ctx.rates.onChange = show;
  show();
}

function risk(node) {
  const measures = node.querySelector('.grid-kpi');
  const form = measures?.nextElementSibling;
  const input = form?.querySelector('input');
  if (!input) { head(node, 'Risk analizi'); return; }
  head(node, 'Risk analizi', button(`Risksiz getiri · %${input.value.replace('.', ',')}`, 'settings', () => { goTo(form); input.focus({ preventScroll: true }); }));
  measures.className = 'at-band at-measures';
  const hints = rememberOpen(h('details', { class: 'at-hints' }, h('summary', {}, 'Ölçülerin açıklamaları')), 'olcu-aciklamalari');
  for (const hint of measures.querySelectorAll('.kpi-hint')) {
    hints.append(h('p', {}, h('b', {}, hint.parentElement.querySelector('.kpi-label').textContent), ` · ${hint.textContent}`));
    hint.remove();
  }
  const drawdown = section(node, TITLES.risk.drawdown);
  const spread = section(node, TITLES.risk.spread);
  if (drawdown && spread) {
    measures.after(h('div', { class: 'at-pair' }, drawdown, spread));
    const summary = accountSummary(todayInIstanbul());
    if (summary) {
      const [first] = summary.assets;
      spread.querySelector('.sec-body')?.prepend(h('div', { class: 'at-spread' }, ring(summary),
        h('div', {}, h('small', {}, 'En büyük pozisyon'), h('b', {}, first.name), shareOf(first.value, summary))));
    }
  }
  node.append(form, ...(hints.childElementCount > 1 ? [hints] : []));
}

/** Takip başlangıcından beri alış ve satış tutarları (dolar işlemler o günün kuruyla TL). */
function tradeTotals() {
  const totals = { AL: { count: 0, sum: 0 }, SAT: { count: 0, sum: 0 } };
  for (const tx of transactions()) {
    const side = totals[tx.type];
    if (!side || !afterTrackingStart(tx.date)) continue;
    const currency = tx.currency || DB.byCode.get(tx.code)?.currency;
    side.count += 1;
    side.sum += tx.units * tx.price * (currency === 'USD' ? usdRateOn(tx.date) : 1) || 0;
  }
  return totals;
}

function islemler(node) {
  const part = Object.fromEntries(Object.entries(TITLES.islemler).map(([key, title]) => [key, section(node, title)]));
  const top = head(node, 'İşlemler', button('Midas’tan aktar', 'swap', () => goTo(part.midas)), button('Yeni işlem', 'plus', () => goTo(part.add), true));
  const { AL: buys, SAT: sells } = tradeTotals();
  const scan = lastScan();
  top.after(jump(Object.keys(TITLES.islemler).map((key) => [TITLES.islemler[key], part[key]])));
  // Sıra: nakit, işlem geçmişi (işlem yoksa boş kart), yeni işlem; aktarım, temettü ve tahviller altta.
  const list = part.history || node.querySelector('.card.empty');
  top.nextElementSibling.after(...[part.cash, list, part.add].filter(Boolean));
  if (!part.history) return;
  part.history.classList.add('at-ledger');
  top.nextElementSibling.after(band([
    ['Alış tutarı', lira(buys.sum), `${buys.count} işlem`, true],
    ['Satış tutarı', lira(sells.sum), `${sells.count} işlem`, true],
    ['Net alım', lira(buys.sum - sells.sum), 'takip başlangıcından beri', true],
    ['Son Midas taraması', scan?.time || '—', scan?.day || 'henüz yok'],
  ]));
}

function fonlar(node) {
  const list = section(node, TITLES.fonlar.list);
  const map = section(node, TITLES.fonlar.map);
  const compare = section(node, TITLES.fonlar.compare);
  const top = head(node, 'Fonlar', compare ? button('Karşılaştır', 'swap', () => goTo(compare), true) : null);
  if (list) {
    list.classList.add('at-funds');
    top.after(list);
  }
  top.after(jump([[TITLES.fonlar.list, list], [TITLES.fonlar.map, map], [TITLES.fonlar.compare, compare]]));
}

function rapor(node) {
  const toolbar = node.querySelector('.rp-toolbar');
  const holder = node.querySelector('.rp-doc')?.parentElement;
  const print = toolbar?.querySelector('.btn-primary');
  const picker = toolbar?.querySelector('select');
  if (!holder || !print || !picker) { head(node, 'Rapor'); return; }
  const top = head(node, 'Rapor', picker);
  const month = h('h2');
  const showMonth = () => { month.textContent = picker.selectedOptions[0]?.textContent || ''; };
  picker.addEventListener('change', showMonth);
  showMonth();
  const preview = button('', 'eye', () => { previewOpen = !previewOpen; showPreview(); });
  const showPreview = () => {
    holder.classList.toggle('is-open', previewOpen);
    preview.innerHTML = `${icon(previewOpen ? 'close' : 'eye', 16)}<span>${previewOpen ? 'Önizlemeyi kapat' : 'Önizle'}</span>`;
    preview.setAttribute('aria-expanded', String(previewOpen));
  };
  holder.classList.add('at-preview');
  showPreview();
  print.classList.add('at-btn');
  print.innerHTML = `${icon('printer', 16)}<span>PDF olarak indir</span>`;
  toolbar.remove();
  top.after(h('section', { class: 'at-band at-report no-print' }, h('i', { html: icon('file', 34) }),
    h('div', {}, h('span', {}, 'AYLIK PORTFÖY RAPORU'), month, h('small', {}, '2 sayfa · A4')),
    h('div', { class: 'at-actions' }, preview, print)));
}

function ayarlar(node) {
  const part = Object.fromEntries(Object.entries(TITLES.ayarlar).map(([key, title]) => [key, section(node, title)]));
  const top = head(node, 'Ayarlar');
  const checks = lastDataChecks()?.checks || [];
  const errors = checks.filter((item) => item.status === 'error').length;
  const warnings = checks.filter((item) => item.status === 'warn').length;
  const scan = lastScan();
  const title = !checks.length ? 'Henüz denetlenmedi' : errors ? `${errors} hata var` : warnings ? `${warnings} uyarı var` : 'Her şey yolunda';
  const status = h('section', { class: 'at-band at-status' }, h('div', {},
    h('i', { html: icon(errors || warnings ? 'alert' : 'check', 28) }), h('h2', {}, title),
    h('span', {}, checks.length ? `Veri kontrolü · ${checks.length - errors - warnings}/${checks.length} doğru` : 'Veri kontrolü Midas taramasından sonra çalışır'),
    h('p', {}, scan ? `Son Midas taraması ${scan.day} ${scan.time}` : 'Midas taraması yok')));
  const left = h('div', { class: 'at-account' }, part.account, part.theme);
  top.after(jump(Object.keys(TITLES.ayarlar).map((key) => [
    { account: 'Hesap' }[key] || TITLES.ayarlar[key], part[key],
  ])), h('div', { class: 'at-pair' }, left, status), ...(part.checks ? [part.checks] : []));
}

const LAYOUTS = { panel, dagilim, kiyaslama, risk, islemler, fonlar, rapor, ayarlar };

/** Çizilen sayfayı Atlas düzenine sokar; başka tema seçiliyse ya da sayfa boş durumdaysa dokunmaz. */
export function arrangeAtlas(view, node, ctx) {
  if (!isAtlas() || !LAYOUTS[view] || !node.classList.contains('stack')) return;
  node.classList.add('at-page', `at-${view}`);
  LAYOUTS[view](node, ctx);
}
