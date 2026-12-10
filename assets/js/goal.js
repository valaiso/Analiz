/* Finansal hedef hesapları: hedefe ilerleme, enflasyondan arındırılmış hedef ve tahmini varış
   tarihi. DOM'a dokunmaz; görünüm views/goal.js'te. */

export const GOAL_DEFAULT_TARGET = 1_000_000;
/** Kötü ve iyi senaryo: beklenen yıllık getirinin bu kadar puan altı ve üstü. */
export const SCENARIO_SPREAD = 10;
/** Piyasa verisi yoksa kullanılan varsayımlar (yıllık %). */
export const FALLBACK_INFLATION = 30;
/** Projeksiyonun en uzun süresi: 50 yıl. */
export const MAX_MONTHS = 600;

const DAY = 86_400_000;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const toTime = (iso) => Date.parse(`${iso}T00:00:00Z`);

/* ------------------------------------------------------------------ tarih */

export const shiftDate = (iso, days) => new Date(toTime(iso) + days * DAY).toISOString().slice(0, 10);

/** `months` ay sonrası; ayın günü kısa ayda ay sonuna çekilir (31 Ocak + 1 ay = 28/29 Şubat). */
export function addMonths(iso, months) {
  const d = new Date(`${iso}T12:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

/** 19 → "1 yıl 7 ay". */
export function durationText(months) {
  if (!isNum(months)) return '';
  if (months <= 0) return 'şimdi';
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return [years ? `${years} yıl` : '', rest ? `${rest} ay` : ''].filter(Boolean).join(' ');
}

/* -------------------------------------------------------------- girdi okuma */

/** Tutar girişi: "1.000.000", "1 000 000", "250000,50" → sayı. Boş ya da geçersizse null. */
export function parseAmount(text) {
  const clean = String(text ?? '').replace(/[\s₺]/g, '').replace(/\./g, '').replace(',', '.');
  if (!clean) return null;
  const value = Number(clean);
  return Number.isFinite(value) ? value : null;
}

/** Yüzde girişi: "35,5", "35.5", "%35" → 35.5. Boş ya da geçersizse null. */
export function parsePercent(text) {
  const clean = String(text ?? '').replace(/[\s%]/g, '').replace(',', '.');
  if (!clean) return null;
  const value = Number(clean);
  return Number.isFinite(value) ? value : null;
}

/* ------------------------------------------------------------ piyasa serileri */

/** Takvime hizalı seride bir tarihteki (o gün ya da öncesindeki son geçerli) değer. */
export function valueAt(values, calendar, date) {
  if (!Array.isArray(values) || !Array.isArray(calendar)) return null;
  let low = 0;
  let high = calendar.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (calendar[mid] <= date) low = mid + 1; else high = mid;
  }
  for (let i = Math.min(low, values.length) - 1; i >= 0; i -= 1) if (values[i] > 0) return values[i];
  return null;
}

/** Serinin `endDate`'e kadar son `days` gündeki değişimi (%). Seri o kadar eskiye gitmiyorsa null. */
export function trailingChange(values, calendar, endDate, days = 365) {
  const start = shiftDate(endDate, -days);
  if (!calendar?.length || calendar[0] > start) return null;
  const from = valueAt(values, calendar, start);
  const to = valueAt(values, calendar, endDate);
  return from > 0 && to > 0 ? (to / from - 1) * 100 : null;
}

/** İki tarih arasındaki TÜFE çarpanı (ör. 1,05 = %5 artış); veri yoksa 1. */
export function cpiFactor(values, calendar, fromDate, toDate) {
  if (!fromDate || !toDate || fromDate >= toDate) return 1;
  const from = valueAt(values, calendar, fromDate);
  const to = valueAt(values, calendar, toDate);
  return from > 0 && to > 0 ? to / from : 1;
}

/* ------------------------------------------------------------- varsayımlar */

/** Aylık katkı tahmini için gereken en az tam ay. */
export const MIN_CONTRIBUTION_MONTHS = 3;

/**
 * Düzenli aylık yatırımın tahmini: takip başlangıcından sonraki tam takvim aylarında (en çok son
 * 12) yatırılan net paranın medyanı. Başlangıç ayı (hesabın ilk kez doldurulduğu ay) ve içinde
 * bulunulan yarım ay sayılmaz; medyan tek seferlik büyük yatırımı ayıklar. Kripto aktarımı yeni
 * para değildir. En az MIN_CONTRIBUTION_MONTHS tam ay yoksa null: ilk yatırım aylık katkı sanılmaz.
 */
export function typicalMonthlyContribution(flows, start, today) {
  if (!start || !today || start > today) return null;
  const nextMonth = (month) => addMonths(`${month}-01`, 1).slice(0, 7);
  const months = [];
  for (let month = nextMonth(start.slice(0, 7)); month < today.slice(0, 7); month = nextMonth(month)) months.push(month);
  if (months.length < MIN_CONTRIBUTION_MONTHS) return null;
  const totals = new Map(months.slice(-12).map((month) => [month, 0]));
  for (const flow of flows || []) {
    const month = String(flow.date || '').slice(0, 7);
    if (flow.kind !== 'kripto' && totals.has(month)) totals.set(month, totals.get(month) + (Number(flow.amount) || 0));
  }
  const sorted = [...totals.values()].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Kendi getirine geçmek için gereken en az tam ay. */
export const MIN_OWN_RETURN_MONTHS = 3;
/** Kendi getirin bu kadar son tam ayın ortalamasıdır. */
export const OWN_RETURN_WINDOW = 12;

/**
 * Kendi aylık getirilerin, Rapor sekmesindeki gibi: her ay, önceki ayın son kayıtlı gününden o
 * ayın son kayıtlı gününe kadar, para giriş/çıkışlarından arındırılmış (zaman ağırlıklı) getiri.
 * Yalnızca takip başlangıcından sonraki tam takvim ayları sayılır: başlangıç ayı ve içinde
 * bulunulan ay sayılmaz.
 * @param {Record<string, number>} history  günlük toplam değer { 'YYYY-AA-GG': ₺ }
 * @returns {{ month: string, pct: number }[]}
 */
export function monthlyReturns(history, flows, start, today) {
  if (!start || !today || start > today) return [];
  const dates = Object.keys(history || {}).filter((date) => history[date] > 0).sort();
  const nextMonth = (month) => addMonths(`${month}-01`, 1).slice(0, 7);
  const out = [];
  for (let month = nextMonth(start.slice(0, 7)); month < today.slice(0, 7); month = nextMonth(month)) {
    const from = dates.filter((date) => date < `${month}-01`).at(-1);
    const to = dates.filter((date) => date.startsWith(month)).at(-1);
    if (!from || !to) continue;
    const span = dates.filter((date) => date >= from && date <= to);
    let growth = 1;
    for (let i = 1; i < span.length; i += 1) {
      const flow = (flows || []).filter((item) => item.date > span[i - 1] && item.date <= span[i])
        .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      growth *= (history[span[i]] - flow) / history[span[i - 1]];
    }
    if (Number.isFinite(growth) && growth > 0) out.push({ month, pct: (growth - 1) * 100 });
  }
  return out;
}

/**
 * Son 12 tam ayın (en az 3) getirisinin bileşik ortalaması, yıllığa çevrilmiş:
 * (∏(1 + aylık))^(12 / ay sayısı) − 1. Yeterli ay yoksa null.
 */
export function ownAnnualReturn(monthly) {
  const last = (monthly || []).slice(-OWN_RETURN_WINDOW);
  if (last.length < MIN_OWN_RETURN_MONTHS) return null;
  const growth = last.reduce((product, item) => product * (1 + item.pct / 100), 1);
  return { annualPct: (growth ** (12 / last.length) - 1) * 100, months: last.length };
}

/**
 * Kayıtlı ayarlar + piyasa verisi → hesapta kullanılacak varsayımlar. Boş bırakılan alanlar
 * otomatik dolar: enflasyon son 12 ayın TÜFE'si, getiri son 12 ayın para piyasası fonu (PPF)
 * ortalaması, aylık katkı tam aylarda yatırılan paranın medyanı (veri azsa katkı yok).
 * PPF verisi yoksa getiri enflasyona eşit alınır (reel getiri sıfır).
 * @param {object} saved   settings().goal
 * Getiri: en az 3 tam ay biriktiyse son 12 ayın kendi getirin (yıllık), yoksa para piyasası
 * fonu ortalaması.
 * Vergi: hedef varsayılan olarak vergi sonrası değerle ölçülür (taxMode 'gross' ise vergi öncesi).
 * Oran boşsa portföydeki varlıkların stopaj oranlarının değere göre ağırlıklı ortalamasıdır (taxPct).
 * @param {{ tufe12m?: number|null, ppf12m?: number|null, own12m?: number|null,
 *   contributionHint?: number|null, taxPct?: number|null, taxNow?: number|null }} market
 */
export function resolveGoal(saved = {}, market = {}) {
  const pick = (value) => (isNum(value) ? value : null);
  const autoInflation = pick(market.tufe12m);
  const inflationPct = pick(saved.inflationPct) ?? autoInflation ?? FALLBACK_INFLATION;
  const ownReturn = pick(market.own12m);
  const autoReturn = ownReturn ?? pick(market.ppf12m);
  const returnPct = pick(saved.returnPct) ?? autoReturn ?? inflationPct;
  const autoContribution = isNum(market.contributionHint) ? Math.max(0, market.contributionHint) : 0;
  const target = pick(saved.target) > 0 ? saved.target : GOAL_DEFAULT_TARGET;
  const autoTax = pick(market.taxPct);
  return {
    target,
    real: saved.mode === 'real',
    afterTax: saved.taxMode !== 'gross',
    taxPct: Math.max(0, pick(saved.taxPct) ?? autoTax ?? 0),
    taxNow: Math.max(0, pick(market.taxNow) ?? 0),
    since: typeof saved.since === 'string' ? saved.since : null,
    contribution: pick(saved.contribution) !== null ? Math.max(0, saved.contribution) : autoContribution,
    inflationPct,
    returnPct,
    source: {
      inflation: pick(saved.inflationPct) !== null ? 'user' : autoInflation !== null ? 'tufe' : 'fallback',
      return: pick(saved.returnPct) !== null ? 'user' : ownReturn !== null ? 'own' : autoReturn !== null ? 'ppf' : 'inflation',
      contribution: pick(saved.contribution) !== null ? 'user' : isNum(market.contributionHint) ? 'flows' : 'none',
      tax: pick(saved.taxPct) !== null ? 'user' : autoTax !== null ? 'portfolio' : 'none',
    },
  };
}

/* ------------------------------------------------------------ projeksiyon */

/** Yıllık bileşik oranın aylık karşılığı. */
export const monthlyRate = (annualPct) => (1 + annualPct / 100) ** (1 / 12) - 1;

/**
 * Ay ay birikim. Her ay önce getiri işler, sonra katkı eklenir. Katkı her ay enflasyon kadar
 * artar (maaşla birlikte büyüyen birikim). `real` ise hedef de bugünün parasıyla sabittir:
 * nominal karşılığı her ay enflasyonla büyür.
 * Vergi sonrası (taxPct, taxNow): satışta bugünkü kazancın stopajı (taxNow, ₺) ve bundan sonraki
 * büyümenin vergisi (taxPct, %) düşülür; yatırılan para (katkı) vergilenmez. İkisi de 0 ise net = brüt.
 * @returns {{ values: number[], nets: number[], targets: number[], reachedAt: number|null }}
 *   values[m] / nets[m] / targets[m]: m ay sonraki brüt değer, vergi sonrası değer ve hedef (m = 0 bugün);
 *   reachedAt: vergi sonrası değerin hedefe ulaştığı ilk ay (MAX_MONTHS içinde ulaşılmıyorsa null).
 */
export function projectGoal({
  value, contribution = 0, returnPct, inflationPct, target, real = false, months = MAX_MONTHS, taxPct = 0, taxNow = 0,
}) {
  const growth = 1 + monthlyRate(returnPct);
  const inflation = 1 + monthlyRate(inflationPct);
  const start = Math.max(0, Number(value) || 0);
  const rate = Math.max(0, Number(taxPct) || 0) / 100;
  const owed = Math.min(start, Math.max(0, Number(taxNow) || 0));
  const netOf = (gross, invested) => gross - owed - rate * Math.max(0, gross - start - invested);
  const values = [start];
  const nets = [netOf(start, 0)];
  const targets = [target];
  let reachedAt = nets[0] >= target ? 0 : null;
  let current = start;
  let invested = 0;
  for (let month = 1; month <= months; month += 1) {
    const added = contribution * inflation ** (month - 1);
    current = current * growth + added;
    invested += added;
    const goal = real ? target * inflation ** month : target;
    const net = netOf(current, invested);
    values.push(current);
    nets.push(net);
    targets.push(goal);
    if (reachedAt === null && net >= goal) reachedAt = month;
  }
  return { values, nets, targets, reachedAt };
}

/** Kötü / baz / iyi senaryolar: beklenen getiri ± SCENARIO_SPREAD puan. */
export function goalScenarios(input) {
  return [
    { key: 'low', label: 'Kötü', returnPct: input.returnPct - SCENARIO_SPREAD },
    { key: 'base', label: 'Baz', returnPct: input.returnPct },
    { key: 'high', label: 'İyi', returnPct: input.returnPct + SCENARIO_SPREAD },
  ].map((scenario) => ({ ...scenario, ...projectGoal({ ...input, returnPct: scenario.returnPct }) }));
}

/** Nominal tutarın `months` ay sonraki alım gücü, bugünün parasıyla. */
export const todaysMoney = (nominal, inflationPct, months) => nominal / (1 + inflationPct / 100) ** (months / 12);

/** Bugünün parasıyla bir tutarın `months` ay sonraki nominal karşılığı. */
export const futureMoney = (amount, inflationPct, months) => amount * (1 + inflationPct / 100) ** (months / 12);
