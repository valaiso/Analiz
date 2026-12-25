/* Finansal Hedef kartı (Panel'in en altı): hedefe ilerleme halkası, enflasyondan arındırılmış
   hedef, tahmini varış tarihi (kötü / baz / iyi senaryo) ve projeksiyon grafiği.
   Hesaplar ../goal.js'te. */

import { h, tl, pct, pctSigned, isNum, fmtDate, toast } from '../util.js';
import { DB } from '../data.js';
import { lineChart } from '../charts.js';
import { settings, setSetting, cashflows, valueHistory } from '../store.js';
import { rangeSelector } from './common.js';
import { portfolioHistory, portfolioFlows } from '../bonds.js';
import {
  SCENARIO_SPREAD, MAX_MONTHS, MIN_OWN_RETURN_MONTHS, OWN_RETURN_WINDOW, monthlyReturns, ownAnnualReturn,
  addMonths, durationText, parseAmount, parsePercent, trailingChange, cpiFactor,
  MIN_CONTRIBUTION_MONTHS, typicalMonthlyContribution, resolveGoal, goalScenarios, projectGoal, todaysMoney,
} from '../goal.js';

// Panel dakikada bir yeniden çizilir: açık ayar formu, yazılmakta olan değerler ve imlecin
// bulunduğu kutu bu değişkenlerde korunur.
let formOpen = false;
let draft = {};
let focusedField = null;
// Halka yalnızca ilk görünüşte dolarak gelir; her dakikalık çizimde yeniden oynamaz.
let ringAnimated = false;
let gradientSeq = 0;

const MONTH_YEAR = new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthYear = (iso) => MONTH_YEAR.format(new Date(`${iso}T12:00:00Z`));
const grouped = (value, digits = 0) => (isNum(value)
  ? new Intl.NumberFormat('tr-TR', { maximumFractionDigits: digits }).format(value) : '');
const round1 = (value) => (isNum(value) ? Math.round(value * 10) / 10 : null);

const SOURCE_TEXT = {
  return: { user: 'senin girdiğin', ppf: 'son 12 ay para piyasası fonu ortalaması', inflation: 'PPF verisi yok, enflasyon kadar' },
  inflation: { user: 'senin girdiğin', tufe: 'son 12 ayın TÜFE’si', fallback: 'varsayılan' },
  contribution: {
    user: 'senin girdiğin',
    flows: 'tam aylarda yatırdığın paranın medyanı',
    none: `en az ${MIN_CONTRIBUTION_MONTHS} tam aylık yatırım kaydı yok, katkı varsayılmadı`,
  },
  tax: {
    user: 'senin girdiğin',
    portfolio: 'portföyündeki varlıkların vergi oranlarının değere göre ortalaması',
    none: 'oran bilinmiyor',
  },
};

/** Hedef için otomatik varsayımlar: piyasa verisi, kendi aylık getirilerin ve portföyün vergi oranı. */
function marketInputs(today, start, tax) {
  const calendar = DB.calendar || [];
  const hint = typicalMonthlyContribution(cashflows(), start, today);
  const ownMonths = monthlyReturns(portfolioHistory(), portfolioFlows(), start, today);
  const own = ownAnnualReturn(ownMonths);
  return {
    tufe12m: round1(trailingChange(DB.benchmarks?.TUFE?.values, calendar, today)),
    ppf12m: round1(trailingChange(DB.benchmarks?.PARAPIYASASI?.values, calendar, today)),
    own12m: own ? round1(own.annualPct) : null,
    ownMonthCount: Math.min(ownMonths.length, OWN_RETURN_WINDOW),
    contributionHint: isNum(hint) ? Math.round(hint) : null,
    taxPct: isNum(tax?.pct) ? round1(tax.pct) : null,
    taxNow: isNum(tax?.now) ? tax.now : null,
  };
}

/** Getiri varsayımının kaynağı; kendi getirine geçişe kaç tam ay kaldığını da söyler. */
function returnSourceText(source, market) {
  if (source === 'own') return `son ${market.ownMonthCount} tam ayın kendi getirin, yıllığa çevrilmiş`;
  const progress = `kendi getirin ${market.ownMonthCount}/${MIN_OWN_RETURN_MONTHS} tam ay; ${MIN_OWN_RETURN_MONTHS} ay dolunca ona geçer`;
  if (source === 'ppf') return `son 12 ay para piyasası fonu ortalaması; ${progress}`;
  return SOURCE_TEXT.return[source];
}

/** Hedef halkası. SVG, h() HTML ad alanında ürettiği için metinden kurulur (yalnızca sayılar girer). */
function progressRing(progress, valueText, label) {
  const radius = 70;
  const circumference = 2 * Math.PI * radius;
  const filled = Math.max(0, Math.min(1, progress));
  const offset = circumference * (1 - filled);
  const id = `goalGradient${gradientSeq += 1}`;
  const wrap = h('div', { class: 'goal-ring', role: 'img', 'aria-label': `${label}: ${valueText}` });
  wrap.innerHTML = `<svg viewBox="0 0 170 170" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" style="stop-color:var(--goal)"/><stop offset="1" style="stop-color:var(--goal-2)"/>
    </linearGradient></defs>
    <circle class="goal-ring-track" cx="85" cy="85" r="${radius}" fill="none" stroke-width="14"/>
    <circle class="goal-ring-bar" cx="85" cy="85" r="${radius}" fill="none" stroke="url(#${id})" stroke-width="14"
      stroke-linecap="round" stroke-dasharray="${circumference.toFixed(2)}"
      stroke-dashoffset="${(ringAnimated ? offset : circumference).toFixed(2)}"/>
  </svg>`;
  if (!ringAnimated) {
    ringAnimated = true;
    const bar = wrap.querySelector('.goal-ring-bar');
    requestAnimationFrame(() => requestAnimationFrame(() => bar.setAttribute('stroke-dashoffset', offset.toFixed(2))));
  }
  wrap.append(h('div', { class: 'goal-ring-center' },
    h('strong', {}, valueText),
    h('span', {}, label)));
  return wrap;
}

const stat = (label, value, sub, key = false) => h('div', { class: `goal-stat${key ? ' is-key' : ''}` },
  h('span', {}, label), h('strong', { title: value }, value), sub ? h('em', {}, sub) : null);

/**
 * @param {object} p
 * @param {number|null} p.value  hedefe sayılan portföy değeri (tasfiyedeki fonlar hariç); null: henüz yok
 * @param {string} p.today       İstanbul'a göre bugün (YYYY-AA-GG)
 * @param {string|null} p.start  takip başlangıcı
 * @param {string[]} [p.notes]   değerin altına yazılacak kısa notlar
 * @param {{ pct: number|null, now: number }} [p.tax]  bundan sonraki kazancın ağırlıklı vergi oranı (%) ve
 *   bugün satılsa kesilecek stopaj (₺); vergi sonrası hedef hesabında kullanılır
 * @param {(value: number, target: number) => void} [p.onProgress] kart her çizildiğinde hedefe sayılan değer ve hedef
 */
export function goalSection({ value, today, start, notes = [], tax = null, onProgress = null }) {
  const card = h('section', { class: 'card goal', 'aria-label': 'Finansal hedef' });

  const repaint = () => {
    const saved = settings().goal || {};
    const market = marketInputs(today, start, tax);
    const goal = resolveGoal(saved, market);
    // "Bugünün parasıyla" hedef, hedefin girildiği günden bu yana açıklanan TÜFE kadar büyür.
    const targetNow = goal.real
      ? goal.target * cpiFactor(DB.benchmarks?.TUFE?.values, DB.calendar, goal.since, today)
      : goal.target;
    card.replaceChildren(...[
      header(goal, targetNow),
      formOpen ? settingsForm(saved, market) : null,
      body(goal, targetNow, market),
    ].filter(Boolean));
    if (formOpen && focusedField) {
      // Yeniden çizimden önce yazılan kutuya geri dön (kart o an sayfaya eklenmiş olur).
      const { key, caret } = focusedField;
      setTimeout(() => {
        const input = card.querySelector(`[name="${key}"]`);
        if (!input || !card.isConnected) return;
        input.focus();
        try { input.setSelectionRange(caret, caret); } catch { /* bazı tarayıcılar desteklemez */ }
      }, 0);
    }
  };

  /* ------------------------------------------------------------------ başlık */
  const header = (goal, targetNow) => {
    const modes = rangeSelector(goal.real ? 'real' : 'nominal', (option) => {
      const saved = settings().goal || {};
      setSetting('goal', { ...saved, mode: option.key, since: saved.since || today });
      repaint();
    }, [
      { key: 'nominal', label: 'Nominal', title: 'Hedef sabit bir TL tutarı' },
      { key: 'real', label: 'Bugünün parasıyla', title: 'Hedef enflasyon kadar büyür; bugünkü alım gücü korunur' },
    ]);
    const taxModes = rangeSelector(goal.afterTax ? 'net' : 'gross', (option) => {
      const saved = settings().goal || {};
      setSetting('goal', { ...saved, taxMode: option.key });
      repaint();
    }, [
      { key: 'net', label: 'Vergi sonrası', title: 'Satışta kesilecek stopaj ve vergi düşülmüş değerle' },
      { key: 'gross', label: 'Vergi öncesi', title: 'Vergi düşülmeden, brüt değerle' },
    ]);
    const sub = goal.real
      ? (goal.since && goal.since < today && Math.abs(targetNow - goal.target) >= 1
        ? `${tl(goal.target)} (${fmtDate(goal.since)} parasıyla) · bugün ${tl(targetNow)}`
        : `${tl(goal.target)} · bugünün parasıyla, enflasyonla büyür`)
      : `${tl(goal.target)} · nominal tutar`;
    const taxSub = goal.afterTax ? ' · vergi sonrası' : ' · vergi öncesi';
    return h('div', { class: 'goal-head' },
      h('span', {
        class: 'goal-icon', 'aria-hidden': 'true',
        html: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/></svg>',
      }),
      h('div', { class: 'goal-title' }, h('h2', {}, 'Finansal Hedef'), h('span', { class: 'sub' }, sub + taxSub)),
      h('div', { class: 'goal-actions' }, modes, taxModes,
        h('button', {
          class: `btn btn-sm${formOpen ? ' btn-primary' : ''}`, type: 'button', 'aria-expanded': String(formOpen),
          onclick: () => { formOpen = !formOpen; focusedField = null; repaint(); },
        }, formOpen ? 'Kapat' : 'Ayarla')));
  };

  /* ------------------------------------------------------------- ayar formu */
  const settingsForm = (saved, market) => {
    const field = (key, label, { percent = false, placeholder = '', hint = '' } = {}) => {
      const shown = key in draft ? draft[key] : grouped(saved[key], percent ? 2 : 0);
      const input = h('input', {
        type: 'text', inputmode: 'decimal', autocomplete: 'off', name: key, id: `goal-${key}`,
        value: shown, placeholder,
      });
      input.addEventListener('input', () => {
        draft[key] = input.value;
        focusedField = { key, caret: input.selectionStart ?? input.value.length };
      });
      input.addEventListener('focus', () => { focusedField = { key, caret: input.selectionStart ?? input.value.length }; });
      input.addEventListener('blur', () => { if (focusedField?.key === key && card.isConnected) focusedField = null; });
      return h('label', { for: `goal-${key}` }, label, input, hint ? h('small', {}, hint) : null);
    };
    const read = (key, parse) => parse(card.querySelector(`[name="${key}"]`)?.value);
    const save = () => {
      const target = read('target', parseAmount);
      const contribution = read('contribution', parseAmount);
      const returnPct = read('returnPct', parsePercent);
      const inflationPct = read('inflationPct', parsePercent);
      const taxPct = read('taxPct', parsePercent);
      if (target !== null && !(target > 0)) { toast('Hedef tutarı 0’dan büyük olmalı'); return; }
      if ((contribution ?? 0) < 0) { toast('Aylık katkı eksi olamaz'); return; }
      const badRate = (rate) => rate !== null && !(rate > -50 && rate < 500);
      if (badRate(returnPct) || badRate(inflationPct)) { toast('Getiri ve enflasyon -%50 ile %500 arasında olmalı'); return; }
      if (taxPct !== null && !(taxPct >= 0 && taxPct <= 60)) { toast('Vergi oranı %0 ile %60 arasında olmalı'); return; }
      const targetChanged = (target ?? null) !== (saved.target ?? null);
      setSetting('goal', {
        ...saved, target, contribution, returnPct, inflationPct, taxPct,
        since: targetChanged || !saved.since ? today : saved.since,
      });
      draft = {};
      focusedField = null;
      formOpen = false;
      toast('Hedef kaydedildi');
      repaint();
    };
    const reset = () => {
      const saved = settings().goal || {};
      setSetting('goal', { mode: saved.mode, taxMode: saved.taxMode, since: today });
      draft = {};
      focusedField = null;
      toast('Hedef varsayılanlara döndü');
      repaint();
    };
    return h('form', {
      class: 'goal-form', novalidate: true,
      onsubmit: (event) => { event.preventDefault(); save(); },
    },
    field('target', 'Hedef tutarı (₺)', { placeholder: '1.000.000', hint: 'Boş bırakılırsa 1.000.000 ₺' }),
    field('contribution', 'Aylık katkı (₺)', {
      placeholder: isNum(market.contributionHint) ? `otomatik: ${grouped(Math.max(0, market.contributionHint))}` : '0',
      hint: 'Her ay eklediğin para; her ay enflasyon kadar artırılır',
    }),
    field('returnPct', 'Beklenen yıllık getiri (%)', {
      percent: true,
      placeholder: isNum(market.own12m ?? market.ppf12m) ? `otomatik: ${grouped(market.own12m ?? market.ppf12m, 1)}` : '',
      hint: `Boşsa: ${MIN_OWN_RETURN_MONTHS} tam ay dolunca son 12 ayın kendi getirin, o zamana kadar para piyasası fonu ortalaması`,
    }),
    field('inflationPct', 'Beklenen yıllık enflasyon (%)', {
      percent: true,
      placeholder: isNum(market.tufe12m) ? `otomatik: ${grouped(market.tufe12m, 1)}` : '',
      hint: 'Boşsa son 12 ayın TÜFE’si',
    }),
    field('taxPct', 'Kazanç vergisi (%)', {
      percent: true,
      placeholder: isNum(market.taxPct) ? `otomatik: ${grouped(market.taxPct, 1)}` : '0',
      hint: 'Vergi sonrası hesapta bundan sonraki kazançtan düşülür. Boşsa portföyündeki varlıkların oranlarının ortalaması',
    }),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-sm btn-primary', type: 'submit' }, 'Kaydet'),
      h('button', { class: 'btn btn-sm', type: 'button', onclick: reset }, 'Varsayılana dön'),
      h('button', {
        class: 'btn btn-sm', type: 'button',
        onclick: () => { formOpen = false; draft = {}; focusedField = null; repaint(); },
      }, 'Vazgeç')));
  };

  /* ------------------------------------------------------------------ gövde */
  const body = (goal, targetNow, market) => {
    const wrap = h('div', { class: 'goal-body' });
    if (!isNum(value)) {
      wrap.append(h('p', { class: 'dim', style: 'margin:0' },
        'Portföy değeri doğrulanınca hedefe ilerleme burada hesaplanır.'));
      return wrap;
    }
    const taxInput = goal.afterTax ? { taxPct: goal.taxPct, taxNow: goal.taxNow } : {};
    const scenarios = goalScenarios({
      value, contribution: goal.contribution, returnPct: goal.returnPct,
      inflationPct: goal.inflationPct, target: targetNow, real: goal.real, ...taxInput,
    });
    const base = scenarios.find((s) => s.key === 'base');
    const months = base.reachedAt;
    // Vergi sonrası: bugün satılsa eline geçecek değer (stopaj düşülmüş).
    const netValue = base.nets[0];
    const progress = targetNow > 0 ? netValue / targetNow : 0;
    onProgress?.(netValue, targetNow);
    const remaining = Math.max(0, targetNow - netValue);
    const arrival = isNum(months) ? addMonths(today, months) : null;
    const withContribution = goal.contribution > 0;
    const contributionText = withContribution ? `aylık ${tl(goal.contribution, { compact: true })} katkıyla` : 'katkısız, yalnız getiriyle';
    // Katkı varsayıldıysa yalnız getiriyle (katkısız) varış da gösterilir: büyümenin payı görünsün.
    const growthOnly = withContribution && months > 0
      ? projectGoal({ value, contribution: 0, returnPct: goal.returnPct, inflationPct: goal.inflationPct, target: targetNow, real: goal.real, ...taxInput }).reachedAt
      : null;

    // Hedefin enflasyondan arındırılmış karşılığı: nominal hedefte varış günü alım gücü,
    // "bugünün parasıyla" hedefte varış günü gereken nominal tutar.
    let realStat;
    if (months === null) {
      realStat = stat('Hedefin gerçek değeri', '—', `baz senaryoda ${MAX_MONTHS / 12} yılda ulaşılmıyor`);
    } else if (months === 0) {
      realStat = stat('Hedefin gerçek değeri', tl(targetNow), 'hedefe bugün ulaşıldı');
    } else if (goal.real) {
      realStat = stat('Varışta gereken nominal', tl(base.targets[months]),
        `bugünün ${tl(targetNow)} alım gücü o tarihte bu kadar TL eder`);
    } else {
      const worth = todaysMoney(goal.target, goal.inflationPct, months);
      realStat = stat('Varışta gerçek değeri', tl(worth),
        `${tl(goal.target)} o tarihte bugünün parasıyla bu kadar eder · alım gücü kaybı ${pct((1 - worth / goal.target) * 100, 0)}`);
    }

    wrap.append(h('div', { class: 'goal-main' },
      progressRing(progress, progress >= 1 ? '✓' : pct(progress * 100, progress < 0.1 ? 1 : 0),
        progress >= 1 ? 'hedefe ulaşıldı' : 'hedefin'),
      h('div', { class: 'goal-stats' },
        goal.afterTax
          ? stat('Vergi sonrası değer', tl(netValue), [
            goal.taxNow >= 1 ? `${tl(value)} − bugün satılsa ${tl(goal.taxNow)} stopaj` : `${tl(value)} · bugün satılsa stopaj yok`,
            ...notes.filter(Boolean)].join(' · '))
          : stat('Şu anki değer', tl(value), notes.filter(Boolean).join(' · ') || 'hedefe sayılan portföy'),
        stat('Hedefe kalan', remaining > 0 ? tl(remaining) : 'Ulaşıldı', goal.real ? 'bugünün parasıyla' : 'nominal'),
        stat('Tahmini varış', arrival ? (months === 0 ? 'Bugün' : monthYear(arrival)) : `${MAX_MONTHS / 12}+ yıl`,
          months > 0 ? `${durationText(months)} sonra · ${contributionText}` : months === 0 ? 'hedefe ulaşıldı' : 'bu varsayımlarla ulaşılmıyor', true),
        realStat)));

    // Senaryolar: beklenen getiri ± SCENARIO_SPREAD puan; reel getiri enflasyondan arındırılmış.
    wrap.append(h('div', { class: 'goal-scenarios' }, scenarios.map((scenario) => {
      const realPct = ((1 + scenario.returnPct / 100) / (1 + goal.inflationPct / 100) - 1) * 100;
      const reached = scenario.reachedAt;
      return h('div', { class: `goal-chip ${scenario.key}` },
        h('span', {}, `${scenario.label} · yıllık ${pct(scenario.returnPct, 1)}`),
        h('strong', {}, reached === null ? `${MAX_MONTHS / 12}+ yıl` : reached === 0 ? 'Ulaşıldı' : monthYear(addMonths(today, reached))),
        h('em', {}, `${reached > 0 ? `${durationText(reached)} · ` : ''}reel ${pctSigned(realPct, 1)}`));
    })));

    // Projeksiyon grafiği: baz senaryo dolgulu; kötü / iyi senaryo, hedef ve (nominalde) bazın
    // bugünün parasıyla karşılığı kesikli.
    const horizon = months === null ? 120 : Math.min(360, Math.max(12, months + 6));
    const dates = Array.from({ length: horizon + 1 }, (_, m) => addMonths(today, m));
    const slice = (list) => list.slice(0, horizon + 1);
    const low = scenarios.find((s) => s.key === 'low');
    const high = scenarios.find((s) => s.key === 'high');
    const series = [
      { name: goal.afterTax ? 'Baz senaryo (vergi sonrası)' : 'Baz senaryo', values: slice(base.nets), color: 'var(--accent)', fill: true },
      !goal.real ? {
        name: 'Baz · bugünün parasıyla',
        values: slice(base.nets).map((v, m) => todaysMoney(v, goal.inflationPct, m)),
        color: 'var(--teal)', dashed: true, width: 1.6,
      } : null,
      { name: `İyi (+${SCENARIO_SPREAD} puan)`, values: slice(high.nets), color: 'var(--up)', dashed: true, width: 1.4 },
      { name: `Kötü (−${SCENARIO_SPREAD} puan)`, values: slice(low.nets), color: 'var(--warn)', dashed: true, width: 1.4 },
      { name: goal.real ? 'Hedef (enflasyonla büyür)' : 'Hedef', values: slice(base.targets), color: 'var(--down)', dashed: true, width: 1.8 },
    ].filter(Boolean);
    const chartBox = h('div', { class: 'goal-chart' });
    wrap.append(h('div', {},
      h('div', { class: 'goal-subhead' }, h('h3', {}, 'Birikim projeksiyonu'),
        h('span', {}, `${durationText(horizon)} · ${contributionText}`)),
      chartBox));
    lineChart(chartBox, {
      dates, series, height: 240,
      xFormat: (date) => `${date.slice(5, 7)}/${date.slice(2, 4)}`,
      yFormat: (x) => tl(x, { compact: true }),
      valueFormat: (x) => tl(x),
    });

    wrap.append(h('p', { class: 'goal-foot' },
      `Varsayımlar: yıllık getiri ${pct(goal.returnPct, 1)} (${returnSourceText(goal.source.return, market)}), `
      + `enflasyon ${pct(goal.inflationPct, 1)} (${SOURCE_TEXT.inflation[goal.source.inflation]}), `
      + `aylık katkı ${tl(goal.contribution, { compact: true })} (${SOURCE_TEXT.contribution[goal.source.contribution]}`
      + `${withContribution ? '; her ay enflasyon kadar artar' : ''}). `
      + (goal.afterTax
        ? `Vergi sonrası: bugünkü kazancın stopajı ${tl(goal.taxNow)} ve bundan sonraki kazancın %${grouped(goal.taxPct, 1)}'i `
          + `(${SOURCE_TEXT.tax[goal.source.tax]}) düşüldü; yatırdığın para vergilenmez. `
        : 'Vergi düşülmedi (vergi öncesi). ')
      + (withContribution && months > 0
        ? `Katkısız, yalnız getiriyle varış: ${growthOnly === null ? `${MAX_MONTHS / 12}+ yıl` : monthYear(addMonths(today, growthOnly))}. ` : '')
      + (goal.source.contribution === 'user' ? '' : 'Her ay düzenli yatırım yapıyorsan tutarını Ayarla’dan gir. ')
      + `Senaryolar ±${SCENARIO_SPREAD} puan. Tahmindir, garanti değildir.`));
    return wrap;
  };

  repaint();
  return card;
}
