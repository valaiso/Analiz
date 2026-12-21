/* Varlık kutucukları (TEFAS Quant "kategori liderleri" düzeni).
   Panel ve Dağılım aynı kutucukları kullanır: her varlık bir kutucuk,
   fonlar türlerine göre (PPF'ler yan yana) şeritlerle ayrılır. */

import { h, tl, tlSigned, pct, pctSigned, units as fmtUnits, cls, isNum } from '../util.js';
import { DB } from '../data.js';
import { assetLabel, groupFundsByType } from '../asset-groups.js';
import { assetLogo } from '../logos.js';

export function moneyByCurrency(value, currency) {
  if (!isNum(value)) return '—';
  return new Intl.NumberFormat('tr-TR', {
    style: 'currency', currency: currency === 'USD' ? 'USD' : 'TRY', maximumFractionDigits: 2,
  }).format(value);
}

function signedMoney(value, currency) {
  if (!isNum(value)) return '—';
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${moneyByCurrency(Math.abs(value), currency)}`;
}

/** "ZİRAAT PORTFÖY BAŞAK PARA PİYASASI (TL) FONU" → { issuer: "ZİRAAT PORTFÖY", name: "BAŞAK PARA PİYASASI" } */
export function fundParts(code) {
  const full = String(DB.byCode.get(code)?.name || '').replace(/\s*YÖNETİMİ A\.Ş\.?/i, '');
  // Azimut gibi bazı kurucular adlarında "PORTFÖY" yerine "PYŞ" kısaltmasını kullanır.
  const match = full.match(/^(.*?(?:PORTFÖY|PYŞ))\s+(.*)$/);
  const clean = (text) => text.replace(/\s+FONU?\b/g, '').replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return { issuer: match ? match[1] : '', name: clean(match ? match[2] : full) };
}

const TOP_LABELS = { ETF: 'ETF', Hisse: 'Hisse', Kripto: 'Kripto', Diğer: 'Varlık' };

/**
 * Tek kutucuk. Genel yapı: üstte logo + küçük başlık + pay rozeti, büyük kod,
 * kısa ad, üç rakam ve en altta ayrıntı satırı.
 */
export function tile({ code, kind, currency, top, name, share, frozen, figs, foot, accent }) {
  return h('article', { class: `fund-tile${frozen ? ' is-frozen' : ''}`, style: accent ? `--sec:${accent}` : null },
    h('div', { class: 'fund-tile-top' },
      assetLogo(code, { kind, currency }),
      h('span', { class: 'fund-tile-type' }, top || ''),
      isNum(share) ? h('span', { class: 'fund-tile-share' }, pct(share, 1)) : null),
    h('div', { class: 'fund-tile-code' }, code),
    h('div', { class: 'fund-tile-name' }, name || ''),
    h('div', { class: 'fund-tile-figs' }, figs.map((fig) => h('div', { class: [fig.className || '', cls(fig.tone)].join(' ').trim() },
      h('span', {}, fig.label), h('b', {}, fig.value), fig.sub ? h('em', {}, fig.sub) : null))),
    foot ? h('div', { class: 'fund-tile-foot' }, ...foot.map((text) => h('span', {}, text))) : null);
}

/** Midas pozisyonu için kutucuk: Değer · Günlük · Toplam K/Z (telefonda Günlük ⇄ Toplam). */
export function positionTile(r, { type, valuesOk = true, accent, share = null } = {}) {
  const fund = type === 'Fon';
  const parts = fund ? fundParts(r.code) : null;
  const label = assetLabel(r.code) || '';
  const daily = r.frozen ? '—' : r.noDailyChange || isNum(r.dailyPLNative) ? signedMoney(r.dailyPLNative, r.currency) : '—';
  const total = r.frozen ? 'temerrüt' : valuesOk && isNum(r.totalPLNative) ? signedMoney(r.totalPLNative, r.currency) : '—';
  return tile({
    code: r.code, kind: r.kind, currency: r.currency, frozen: r.frozen, accent,
    top: fund ? parts.issuer || 'Fon' : `${TOP_LABELS[type] || 'Varlık'}${r.currency === 'USD' ? ' · USD' : ''}`,
    name: fund ? parts.name || label : label.replace(/\s*·.*$/, '') || DB.byCode.get(r.code)?.name || '',
    // Pay tüm portföye göre (tahvil, kripto, nakit dahil): grup kartlarındaki "portföyün %…" ile aynı taban.
    // Midas'ın kendi Dağılım sütunu yalnızca kendi grubu içindeki paydır; o yalnızca taban verilmezse kullanılır.
    share: r.localRecord || r.frozen ? null
      : typeof share === 'function' ? (valuesOk && isNum(r.marketValueTRY) ? share(r.marketValueTRY) : null) : r.allocationPct,
    figs: [
      { label: 'Değer', className: 'fig-value', value: valuesOk && isNum(r.marketValueTRY) ? tl(r.marketValueTRY) : '—' },
      { label: 'Günlük', className: 'col-daily', tone: r.frozen ? null : r.dailyPLNative, value: daily,
        sub: !r.frozen && isNum(r.dailyPct) ? pctSigned(r.dailyPct) : null },
      { label: 'Toplam K/Z', className: 'col-total', tone: r.frozen ? null : r.totalPLNative, value: total,
        sub: !r.frozen && isNum(r.totalPctNative ?? r.totalPct) ? pctSigned(r.totalPctNative ?? r.totalPct) : null },
    ],
    foot: [`${fmtUnits(r.units)} adet`,
      `${moneyByCurrency(r.price, r.currency)}${costText(r)}`,
      fund ? feeText(r.code) : ''].filter(Boolean),
  });
}

// "3 Kasım'dan": ayın adına göre ek.
const MONTHS_FROM = ['Ocak’tan', 'Şubat’tan', 'Mart’tan', 'Nisan’dan', 'Mayıs’tan', 'Haziran’dan',
  'Temmuz’dan', 'Ağustos’tan', 'Eylül’den', 'Ekim’den', 'Kasım’dan', 'Aralık’tan'];
const sinceDay = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))
  ? `${Number(iso.slice(8, 10))} ${MONTHS_FROM[Number(iso.slice(5, 7)) - 1]}` : 'Başlangıçtan');

/** Kartın alt satırındaki maliyet: Toplam K/Z takip başlangıcından ölçülüyorsa o günden beri ortalama
 *  (K/Z ile aynı taban), yoksa Midas'ın ortalama maliyeti. */
function costText(r) {
  if (r.totalSinceTrackingStart && isNum(r.sinceStartUnitCost)) {
    return ` · ${sinceDay(r.sinceStartDate)} ort. ${moneyByCurrency(r.sinceStartUnitCost, r.currency)}`;
  }
  return isNum(r.avgCost) ? ` · ort. ${moneyByCurrency(r.avgCost, r.currency)}` : '';
}

const pctTr = (value, digits) => `%${value.toLocaleString('tr-TR', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
/** Fonun yönetim ücreti (yıllık), kategorisinin ortancası ve stopaj oranı; veri yoksa boş. */
export function feeText(code) {
  const meta = DB.byCode.get(code) || {};
  if (!isNum(meta.fee)) return '';
  return `Ücret ${pctTr(meta.fee, 2)}/yıl${isNum(meta.feeCat) ? ` (kategori ${pctTr(meta.feeCat, 2)})` : ''}`
    + `${isNum(meta.st) ? ` · stopaj ${pctTr(meta.st, 1)}` : ''}`;
}

// Fon türü renkleri; dağılım çubuğu ve kutucuk üst çizgisi aynı rengi taşır. Mavi temada yazılı renkler geçerlidir.
const TYPE_COLORS = ['#1f5fbf', '#ea580c', '#7c3aed', '#0891b2', '#c58b12', '#0b2a5b', '#be123c', '#15803d']
  .map((blue, i) => `var(--type${i + 1}, ${blue})`);

/** Grubun günlük ve toplam kâr/zararı ile yüzdeleri (temerrüttekiler hariç). */
export function groupPL(rows) {
  let daily = 0, dailyBase = 0, total = 0, cost = 0;
  for (const row of rows || []) {
    if (row.frozen || !isNum(row.marketValueTRY)) continue;
    if (isNum(row.dailyPLTRY)) { daily += row.dailyPLTRY; dailyBase += row.marketValueTRY - row.dailyPLTRY; }
    if (isNum(row.totalPLTRY)) { total += row.totalPLTRY; cost += row.marketValueTRY - row.totalPLTRY; }
  }
  return {
    daily, dailyPct: dailyBase > 0 ? daily / dailyBase * 100 : null,
    total, totalPct: cost > 0 ? total / cost * 100 : null,
  };
}

/** Başlık için iki yeşil/kırmızı rozet: Günlük ve Toplam. */
export function plBadge(rows) {
  const pl = groupPL(rows);
  // Rozetler TL'dir: dolar varlıkta kur değişimi de içindedir (kartlar ise dolar bazında).
  const usd = (rows || []).some((row) => !row.frozen && row.currency === 'USD' && isNum(row.totalPLTRY));
  const badge = (label, amount, amountPct, title = null) => (isNum(amountPct)
    ? h('span', { class: `pl-badge ${cls(amount)}`, title },
      h('small', {}, label), `${amount >= 0 ? '▲' : '▼'} ${tlSigned(amount)} · ${pctSigned(amountPct)}`)
    : null);
  const badges = [badge('Günlük', pl.daily, pl.dailyPct),
    usd ? badge('Toplam (kur dahil)', pl.total, pl.totalPct, 'TL tutar: dolar varlıklarda kur değişimi dahil. Kutucuklardaki K/Z dolar bazındadır.')
      : badge('Toplam', pl.total, pl.totalPct)].filter(Boolean);
  return badges.length ? h('span', { class: 'pl-badges' }, badges) : null;
}

/** Quant "Not dağılımı" gibi: türlerin tek çubukta payları ve açıklama satırı. */
function typeDistribution(types, total) {
  return h('div', { class: 'type-dist' },
    h('div', { class: 'dist-bar' }, types.map((t) => h('span', {
      style: `flex:${Math.max(0.0001, t.value)};background:${t.color}`, title: `${t.type}: ${pct(t.value / total * 100, 1)}`,
    }))),
    h('div', { class: 'dist-legend' }, types.map((t) => h('div', { class: 'dist-item' },
      h('i', { style: `background:${t.color}` }),
      h('span', {}, t.type),
      h('b', {}, total > 0 ? pct(t.value / total * 100, 1) : '—'),
      h('em', {}, tl(t.value))))));
}

/** Bir varlık grubunun kutucukları; fonlarda üstte tür dağılım çubuğu. */
export function groupTiles(group, { share = null, valuesOk = true } = {}) {
  const grid = (rows) => h('div', { class: 'fund-tiles pos-tiles' },
    rows.map((row) => positionTile(row, { type: group.label, valuesOk, share })));
  if (group.label !== 'Fon') return [grid(group.rows)];
  // Fonlar tek ızgarada; aynı türdekiler yan yana, tür rengi kutucuğun üst çizgisinde.
  const types = groupFundsByType(group.rows).map((fundGroup, index) => ({ ...fundGroup, color: TYPE_COLORS[index % TYPE_COLORS.length] }));
  const total = types.reduce((sum, t) => sum + t.value, 0);
  return [
    typeDistribution(types, total),
    h('div', { class: 'fund-tiles pos-tiles' }, types.flatMap((t) =>
      t.rows.map((row) => positionTile(row, { type: 'Fon', valuesOk, accent: t.color, share })))),
  ];
}
