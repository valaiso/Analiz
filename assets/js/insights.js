/* Yatırımcıya karar verdiren analizler.

   Buradaki her fonksiyon veriden hesaplanan bir OLGU üretir: tahmin, puanlama
   veya öneri yoktur. Hepsi elle doğrulanabilir aritmetiktir.

   portfolio.js pozisyon ve getiri çekirdeğini tutar; bu modül onun üzerine
   kurulan ikincil analizleri barındırır. */

import { cachedHistory, priceAtIndex, indexForDate, lastIndex, fxToTRY }
  from './data.js';
import { isNum } from './util.js';
import { correlation, dailyReturns } from './portfolio.js';

const EPS = 1e-9;

/* ------------------------------------------------------------ takvim getirileri */

/**
 * TWR serisini aylara böler.
 * Bir ayın getirisi: ayın son değeri / önceki ayın son değeri - 1.
 * @returns {{year:number, month:number, ret:number}[]}
 */
export function monthlyReturns(dates, twr) {
  if (!dates?.length) return [];
  const sonDeger = new Map();                 // "YYYY-MM" -> ayın son TWR değeri
  const sira = [];
  for (let i = 0; i < dates.length; i++) {
    if (!isNum(twr[i])) continue;
    const ay = dates[i].slice(0, 7);
    if (!sonDeger.has(ay)) sira.push(ay);
    sonDeger.set(ay, twr[i]);
  }
  const out = [];
  let taban = twr.find(isNum);                // serinin başlangıç değeri (100)
  for (const ay of sira) {
    const deger = sonDeger.get(ay);
    if (isNum(taban) && taban > EPS) {
      const [y, m] = ay.split('-').map(Number);
      out.push({ year: y, month: m, ret: (deger / taban - 1) * 100 });
    }
    taban = deger;
  }
  return out;
}

/** Yıl bazında bileşik getiri (aylık getirilerden). */
export function yearlyFromMonthly(aylik) {
  const yillar = new Map();
  for (const a of aylik) {
    const carpan = 1 + a.ret / 100;
    yillar.set(a.year, (yillar.get(a.year) ?? 1) * carpan);
  }
  return [...yillar.entries()].map(([year, c]) => ({ year, ret: (c - 1) * 100 }));
}

/* ------------------------------------------------------------------ düşüşler */

/**
 * Zirveden düşüş dönemlerini çıkarır.
 *
 * Bir dönem, seri son zirvesinin altına indiğinde başlar ve o zirveyi geri
 * aldığında biter. Toparlanmamış dönem için `recovered:false` döner.
 * @returns en derinden başlayarak sıralı dönemler
 */
export function drawdownEpisodes(dates, values, limit = 5) {
  const donemler = [];
  let zirve = null, zirveIdx = 0, aktif = null;

  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!isNum(v) || v <= 0) continue;
    if (zirve === null || v >= zirve) {
      if (aktif) {
        aktif.recovered = true;
        aktif.recoveryDate = dates[i];
        aktif.recoveryDays = gunFarki(aktif.troughDate, dates[i]);
        donemler.push(aktif);
        aktif = null;
      }
      zirve = v; zirveIdx = i;
      continue;
    }
    const dusus = (v / zirve - 1) * 100;
    if (!aktif) {
      aktif = {
        peakDate: dates[zirveIdx], peakValue: zirve,
        troughDate: dates[i], troughValue: v, depth: dusus,
        recovered: false, recoveryDate: null, recoveryDays: null,
      };
    } else if (dusus < aktif.depth) {
      aktif.depth = dusus;
      aktif.troughDate = dates[i];
      aktif.troughValue = v;
    }
  }
  if (aktif) {
    aktif.recoveryDays = gunFarki(aktif.troughDate, dates[dates.length - 1]);
    donemler.push(aktif);
  }
  return donemler
    .sort((a, b) => a.depth - b.depth)
    .slice(0, limit)
    .map((d) => ({ ...d, durationDays: gunFarki(d.peakDate, d.recoveryDate || d.troughDate) }));
}

const gunFarki = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);

/* --------------------------------------------------------------- katkı analizi */

/**
 * Toplam getirinin kaç puanının hangi fondan geldiği.
 * Katkı = fonun toplam kâr/zararı / net yatırılan anapara.
 * Katkıların toplamı, panelde gösterilen toplam yüzdeye eşittir.
 */
export function attribution(holdings, netInvested) {
  if (!(netInvested > EPS)) return [];
  return holdings
    .filter((h) => isNum(h.totalPL) && Math.abs(h.totalPL) > 0.005)
    .map((h) => ({
      code: h.code, name: h.name, amount: h.totalPL,
      points: (h.totalPL / netInvested) * 100,
    }))
    .sort((a, b) => b.points - a.points);
}

/* --------------------------------------------------------------- nakit akışı */

/** Ay bazında net yatırılan tutar ve yıl bazında gerçekleşen kâr/zarar. */
/**
 * @param baselineRows  takip başlangıcı fotoğrafı ({ KOD: { units, unitTRY } }). Verilirse başlangıç
 *   gününde eldeki her adedin maliyeti o günkü değere çekilir: başlangıçtan sonraki satışların
 *   kârı, kartlar ve toplam kazançla aynı şekilde 3 Kasım değerinden ölçülür. Başlangıçta elde olup
 *   alışı işlem geçmişinde görünmeyen adetler satılınca da (en çok fotoğraftaki adet kadar) bu değerle eşleşir.
 */
export function cashflowCalendar(txs, fromDate = null, baselineRows = null) {
  const aylik = new Map();
  const gerceklesenYil = new Map();
  const satislar = [];                        // satış başına gerçekleşen kâr/zarar
  const pozisyon = new Map();                 // ortalama maliyet takibi (TL ve varlığın kendi para birimi)
  // Başlangıç günü kuru: başlangıç değeri (TL) varlığın para birimine bununla çevrilir.
  const startFx = (code) => fxToTRY(code, Math.max(0, indexForDate(fromDate)));
  const fromStart = new Map();                // işlem geçmişinde alışı olmayan, başlangıçtan gelen adetler
  let rebased = false;
  const rebaseToStart = () => {
    rebased = true;
    if (!baselineRows) return;
    for (const [code, p] of pozisyon) {
      const unit = baselineRows[code]?.unitTRY;
      if (Number.isFinite(unit) && p.adet > EPS) {
        p.maliyet = p.adet * unit;
        p.maliyetDoviz = p.adet * unit / startFx(code);
      }
    }
  };

  // The store supplies a stable chronological sequence (including same-day
  // Midas fill times); keep it intact so realized totals match portfolio.js.
  for (const t of txs) {
    if (!isNum(t.units) || !isNum(t.price)) continue;
    if (fromDate && !rebased && t.date >= fromDate) rebaseToStart();
    const ay = t.date.slice(0, 7);
    const yil = Number(t.date.slice(0, 4));
    const fx = fxToTRY(t.code, Math.max(0, indexForDate(t.date)));
    const masraf = (Number(t.fee) || 0) * fx;
    const tutarTRY = t.units * t.price * fx;
    const p = pozisyon.get(t.code) || { adet: 0, maliyet: 0, maliyetDoviz: 0 };

    // Takip başlangıcından önceki işlemler yalnızca ortalama maliyeti kurar; sayılmaz.
    const counted = !fromDate || t.date >= fromDate;
    const excludeProfit = t.code === 'THF' || t.code === 'TP2' || !counted;
    if (t.type === 'SAT') {
      // Başlangıçta elde olup alışı işlem geçmişinde görünmeyen adetler (geçmişten önce alınmış)
      // satılınca başlangıç değeriyle eşleşir; yoksa satışın büyük kısmı maliyetsiz kalır ve kârı sayılmaz.
      const base = fromDate && counted && baselineRows?.[t.code];
      if (base && Number.isFinite(base.unitTRY) && t.units > p.adet + EPS) {
        const eklenen = Math.min(t.units - p.adet, Math.max(0, (Number(base.units) || 0) - (fromStart.get(t.code) || 0)));
        if (eklenen > EPS) {
          fromStart.set(t.code, (fromStart.get(t.code) || 0) + eklenen);
          p.adet += eklenen;
          p.maliyet += eklenen * base.unitTRY;
          p.maliyetDoviz += eklenen * base.unitTRY / startFx(t.code);
        }
      }
      const miktar = Math.min(t.units, p.adet);
      const ortalama = p.adet > EPS ? p.maliyet / p.adet : 0;
      const ortalamaDoviz = p.adet > EPS ? p.maliyetDoviz / p.adet : 0;
      const kar = miktar * t.price * fx - masraf - miktar * ortalama;
      if (!excludeProfit) {
        gerceklesenYil.set(yil, (gerceklesenYil.get(yil) || 0) + kar);
        satislar.push({ date: t.date, code: t.code, amount: kar, unmatched: t.units > p.adet + EPS });
      }
      p.maliyet = Math.max(0, p.maliyet - miktar * ortalama);
      p.maliyetDoviz = Math.max(0, p.maliyetDoviz - miktar * ortalamaDoviz);
      p.adet = Math.max(0, p.adet - miktar);
      if (counted) aylik.set(ay, (aylik.get(ay) || 0) - (miktar * t.price * fx - masraf));
    } else {
      p.maliyet += tutarTRY + masraf;
      p.maliyetDoviz += t.units * t.price + (Number(t.fee) || 0);
      p.adet += t.units;
      if (counted) aylik.set(ay, (aylik.get(ay) || 0) + tutarTRY + masraf);
    }
    pozisyon.set(t.code, p);
  }

  if (fromDate && !rebased) rebaseToStart();
  return {
    monthly: [...aylik.entries()].sort().map(([month, amount]) => ({ month, amount })),
    realizedByYear: [...gerceklesenYil.entries()].sort().map(([year, amount]) => ({ year, amount })),
    realizedSales: satislar,
    // Başlangıçtan beri maliyet (elde kalan adet, TL maliyeti ve varlığın kendi para birimindeki
    // maliyeti: dolar varlıkta dolar); kartlar bununla ölçülür.
    sinceStart: Object.fromEntries([...pozisyon].filter(([, p]) => p.adet > EPS)
      .map(([code, p]) => [code, { units: p.adet, cost: p.maliyet, costNative: p.maliyetDoviz }])),
  };
}

/* ------------------------------------------------------------ ağırlık kayması */

/**
 * Zaman içinde fon ağırlıkları. Grafiğin okunabilir kalması için en büyük
 * `topN` fon ayrı ayrı, kalanlar "Diğer" altında toplanır.
 */
export function weightHistory(txs, seriesStart, dates, topN = 6) {
  if (!dates?.length) return { codes: [], rows: [] };

  const byIdx = new Map();
  for (const t of txs) {
    const idx = Math.max(0, indexForDate(t.date));
    if (!byIdx.has(idx)) byIdx.set(idx, []);
    byIdx.get(idx).push(t);
  }

  const adetler = new Map();
  const satirlar = [];
  for (let k = 0; k < dates.length; k++) {
    const idx = seriesStart + k;
    for (const t of byIdx.get(idx) || []) {
      const mevcut = adetler.get(t.code) || 0;
      adetler.set(t.code, t.type === 'SAT'
        ? Math.max(0, mevcut - t.units) : mevcut + t.units);
    }
    const degerler = new Map();
    let toplam = 0;
    for (const [code, adet] of adetler) {
      if (adet <= EPS) continue;
      const p = priceAtIndex(cachedHistory(code), idx);
      const fx = fxToTRY(code, idx);
      if (!isNum(p) || !isNum(fx)) continue;
      const d = adet * p * fx;
      degerler.set(code, d);
      toplam += d;
    }
    satirlar.push({ date: dates[k], total: toplam, values: degerler });
  }

  // En büyük ağırlığa göre ilk topN fonu seç (son gündeki değere göre).
  const sonuncu = satirlar[satirlar.length - 1]?.values || new Map();
  const secilen = [...sonuncu.entries()].sort((a, b) => b[1] - a[1])
    .slice(0, topN).map(([c]) => c);

  const rows = satirlar.map((s) => {
    const pay = {};
    let digerToplam = 0;
    for (const [code, d] of s.values) {
      if (secilen.includes(code)) pay[code] = s.total > EPS ? (d / s.total) * 100 : 0;
      else digerToplam += d;
    }
    if (digerToplam > 0) pay['Diğer'] = s.total > EPS ? (digerToplam / s.total) * 100 : 0;
    return { date: s.date, shares: pay };
  });

  const codes = [...secilen];
  if (rows.some((r) => r.shares['Diğer'] > 0)) codes.push('Diğer');
  return { codes, rows };
}

/* ------------------------------------------------------- çeşitlendirme ölçüsü */

/**
 * Portföyün kaç bağımsız bahse denk geldiği.
 *
 * `hhi`   : ağırlık yoğunlaşmasından, korelasyonu yok sayar (1/Σw²).
 * `effN`  : korelasyonla düzeltilmiş (1/(w'Cw)); birlikte hareket eden fonlar
 *           tek bahis gibi sayılır. Gerçek çeşitlendirmeyi bu gösterir.
 */
export function diversification(holdings, pencere = 260) {
  const acik = holdings.filter((h) => h.value > EPS);
  if (acik.length === 0) return null;
  const toplam = acik.reduce((s, h) => s + h.value, 0);
  const w = acik.map((h) => h.value / toplam);
  const hhi = 1 / w.reduce((s, x) => s + x * x, 0);
  if (acik.length === 1) return { hhi, effN: 1, codes: acik.map((h) => h.code) };

  const son = lastIndex();
  const bas = Math.max(0, son - pencere);
  const getiriler = acik.map((h) => {
    const hist = cachedHistory(h.code);
    const fiyatlar = [];
    for (let i = bas; i <= son; i++) {
      const price = priceAtIndex(hist, i);
      const fx = fxToTRY(h.code, i);
      fiyatlar.push(isNum(price) && isNum(fx) ? price * fx : null);
    }
    return dailyReturns(fiyatlar);
  });

  let wCw = 0;
  for (let i = 0; i < w.length; i++) {
    for (let j = 0; j < w.length; j++) {
      const c = i === j ? 1 : (correlation(getiriler[i], getiriler[j]) ?? 0);
      wCw += w[i] * w[j] * c;
    }
  }
  return {
    hhi,
    effN: wCw > EPS ? 1 / wCw : null,
    codes: acik.map((h) => h.code),
  };
}

/* ------------------------------------------------------- yuvarlanan getiriler */

/**
 * Serideki tüm `windowDays` günlük pencerelerin getirisi.
 * Tek bir dönemin şansını, tutarlı performanstan ayırmak için kullanılır.
 */
export function rollingReturns(dates, values, windowDays = 365) {
  if (!dates?.length) return null;
  const sonuc = [];
  let j = 0;
  for (let i = 0; i < dates.length; i++) {
    if (!isNum(values[i]) || values[i] <= 0) continue;
    const hedef = new Date(dates[i]);
    hedef.setDate(hedef.getDate() - windowDays);
    const hedefISO = hedef.toISOString().slice(0, 10);
    while (j < i && dates[j] < hedefISO) j += 1;
    if (dates[j] > hedefISO || j >= i) continue;
    const taban = values[j];
    if (isNum(taban) && taban > 0) sonuc.push((values[i] / taban - 1) * 100);
  }
  if (sonuc.length < 5) return null;
  const sirali = [...sonuc].sort((a, b) => a - b);
  const ortanca = sirali.length % 2
    ? sirali[(sirali.length - 1) / 2]
    : (sirali[sirali.length / 2 - 1] + sirali[sirali.length / 2]) / 2;
  return {
    count: sonuc.length,
    best: sirali[sirali.length - 1],
    worst: sirali[0],
    median: ortanca,
    positiveShare: (sonuc.filter((r) => r > 0).length / sonuc.length) * 100,
  };
}

/* ------------------------------------------------------- karşı-olgusal senaryo */

/**
 * "Aynı parayı, aynı günlerde X'e koysaydım ne olurdu?"
 *
 * Başlangıçtaki portföy değeri ilk gün, sonradan eklenen (+) ya da çekilen (−) para kendi gününde X'e gider.
 * Alım satımlar sayılmaz: varlık değiştirmek yeni para değildir, takipten önce alınmış varlığın satışı da çekilen
 * para değildir. Gerçek portföy aynı değer ve aynı para hareketleriyle ölçüldüğü için satırlar karşılaştırılabilir.
 * @param history  { 'YYYY-AA-GG': ₺ } kayıtlı günlük toplamlar
 * @param flows    [{ date, amount }] (+ yatırma, − çekme)
 * @param priceOn  X'in bir gündeki değeri; verilmezse gerçek portföyün sonucu döner
 */
export function sameMoney(history, flows, priceOn = null) {
  const dates = Object.keys(history || {}).filter((date) => Number(history[date]) > 0).sort();
  if (dates.length < 2) return null;
  const [first, last] = [dates[0], dates.at(-1)];
  const money = [{ date: first, amount: Number(history[first]) },
    ...(flows || []).filter((flow) => flow.date > first && flow.date <= last && Number(flow.amount))];
  const invested = money.reduce((sum, item) => sum + Number(item.amount), 0);
  let value = Number(history[last]);
  if (priceOn) {
    const end = priceOn(last);
    value = 0;
    for (const item of money) {
      const price = priceOn(item.date);
      if (!(price > 0) || !(end > 0)) return null;
      value += (Number(item.amount) * end) / price;
    }
  }
  return { value, invested, gain: value - invested, gainPct: invested > EPS ? ((value - invested) / invested) * 100 : null };
}

/**
 * Kayıtlı günlük toplamlardan gerçek getiri. Para giriş/çıkışları getiriden
 * ayrılır (zaman ağırlıklı getiri): her gün r = (V_t − F_t) / V_{t−1} − 1.
 * history: { 'YYYY-AA-GG': ₺ }, flows: [{ date, amount }] (+ yatırma, − çekme)
 */
/**
 * Hesaba kaydedilen günlük toplamlardan zaman ağırlıklı endeks (ilk gün 100).
 * Para yatırma/çekme getiri sayılmaz. Risk ve Kıyaslama bu seriyi kullanır.
 */
export function recordedSeries(history, flows) {
  const dates = Object.keys(history || {}).filter((date) => Number(history[date]) > 0).sort();
  let level = 100;
  const twr = dates.map((date, i) => {
    if (i > 0) {
      const flow = (flows || []).filter((item) => item.date > dates[i - 1] && item.date <= date)
        .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      const previous = history[dates[i - 1]];
      if (previous > 0) level *= (history[date] - flow) / previous;
    }
    return level;
  });
  return { dates, twr };
}

/**
 * Dönemin enflasyonu henüz açıklanmadıysa tahmin: son açıklanan aylık enflasyon, geçen gün
 * sayısına göre bileşik olarak bölünür. Gerçek rakam açıklanınca site onu kullanır.
 * @param {number[]} tufeValues  TÜFE endeksi (yayın gününden itibaren geçerli, ileri doldurulmuş)
 * @param {number} days          dönemin takvim günü sayısı
 * @returns {{ monthly: number, estimate: number } | null}  yüzde olarak
 */
export function estimatedInflation(tufeValues, days) {
  const distinct = [];
  for (const value of tufeValues || []) {
    if (value > 0 && value !== distinct.at(-1)) distinct.push(value);
  }
  if (distinct.length < 2 || !(days >= 0)) return null;
  const monthly = distinct.at(-1) / distinct.at(-2) - 1;
  return { monthly: monthly * 100, estimate: ((1 + monthly) ** (days / 30.44) - 1) * 100 };
}

export function realReturn(history, flows) {
  const dates = Object.keys(history || {}).filter((date) => Number(history[date]) > 0).sort();
  if (!dates.length) return null;
  const flowsBetween = (after, upTo) => (flows || [])
    .filter((flow) => flow.date > after && flow.date <= upTo)
    .reduce((sum, flow) => sum + (Number(flow.amount) || 0), 0);
  let growth = 1;
  let netFlows = 0;
  const invested = [history[dates[0]]];
  const growthPct = [0];  // her güne kadar birikmiş gerçek getiri (%), para girişlerinden arındırılmış
  for (let i = 1; i < dates.length; i += 1) {
    const flow = flowsBetween(dates[i - 1], dates[i]);
    netFlows += flow;
    const previous = history[dates[i - 1]];
    if (previous > 0) growth *= (history[dates[i]] - flow) / previous;
    invested.push(history[dates[0]] + netFlows);
    growthPct.push((growth - 1) * 100);
  }
  const startValue = history[dates[0]];
  const endValue = history[dates.at(-1)];
  return {
    dates,
    invested,
    growthPct,
    startDate: dates[0],
    startValue,
    endValue,
    netFlows,
    profit: endValue - startValue - netFlows,
    twr: dates.length > 1 ? (growth - 1) * 100 : null,
  };
}

/**
 * Bir takvim ayının gerçek getirisi (%), aylık TÜFE ile aynı dönem karşılaştırılsın diye:
 * önceki ayın son kayıtlı gününden ayın son kayıtlı gününe, para giriş/çıkışlarından arındırılmış
 * (zaman ağırlıklı). Takip o ay başladıysa ilk kayıttan başlar (partial). Ayda kayıt yoksa null.
 * @param month 'YYYY-AA'
 * @returns {{ pct, from, to, partial } | null}
 */
export function monthReturn(history, flows, month) {
  const dates = Object.keys(history || {}).filter((date) => Number(history[date]) > 0).sort();
  const inMonth = dates.filter((date) => date.slice(0, 7) === month);
  if (!inMonth.length) return null;
  const before = dates.filter((date) => date < `${month}-01`).at(-1);
  const span = before ? [before, ...inMonth] : inMonth;
  if (span.length < 2) return null;
  let growth = 1;
  for (let i = 1; i < span.length; i += 1) {
    const flow = (flows || []).filter((item) => item.date > span[i - 1] && item.date <= span[i])
      .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
    growth *= (history[span[i]] - flow) / history[span[i - 1]];
  }
  return { pct: (growth - 1) * 100, from: span[0], to: span.at(-1), partial: !before };
}

/**
 * TÜFE çizgisi için günlük seri: TÜFE ayda bir açıklanır (seri açıklama gününde basamak yapar).
 * İki açıklama arasında endeks gün gün, eşit oranla yükselir ve açıklama gününde gerçek değerine varır.
 * Son açıklamadan sonra yeni rakam henüz bilinmez: son açıklanan aylık oranla ilerler, bir ay dolunca
 * (açıklama gecikirse) durur. Geçmiş aylar tahminle değil gerçek rakamla yayılır; yoksa enflasyon
 * düşerken her açıklama gününde çizgi aşağı atlar ve o ayın enflasyonu sıfıra yakın çıkar.
 * @param values    TÜFE endeks değerleri (takvim günlerine hizalı, açıklamaya kadar sabit)
 * @param calendar  ISO tarihler (values ile aynı uzunlukta)
 */
export function spreadMonthlyCpi(values, calendar) {
  const out = Array.isArray(values) ? values.slice() : [];
  const time = (i) => Date.parse(`${calendar[i]}T00:00:00Z`) / 86400000;
  const steps = [];   // endeksin değiştiği (açıklandığı) günler
  out.forEach((value, i) => { if (value > 0 && value !== values[steps.at(-1)]) steps.push(i); });
  steps.forEach((from, k) => {
    const next = steps[k + 1];
    const previous = steps[k - 1];
    const rate = next != null ? values[next] / values[from] : previous != null ? values[from] / values[previous] : 1;
    const days = next != null ? time(next) - time(from) : 30.44;
    for (let i = from + 1; i < (next ?? out.length); i += 1) {
      if (values[i] > 0 && days > 0) out[i] = values[from] * rate ** Math.min(1, (time(i) - time(from)) / days);
    }
  });
  return out;
}
