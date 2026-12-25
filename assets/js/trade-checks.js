/* İşlem kayıtlarının denetimi: kaybolan, kodu yanlış okunan ya da hesaba henüz geçmemiş işlemler, kazancı ve
   para giriş/çıkışını sessizce bozar. Sonuçlar Ayarlar → Veri Kontrolü'nde gösterilir (verify.js çağırır).

   Hesaptaki kopyayla (midasTxCloud) çalışır; bu yüzden telefonda da aynı sonucu verir. Bu dosya tarayıcıya
   ve duruma bağlı değildir; testler doğrudan çağırır. */

import { fitsOtherTrades, missingTrades, tradeKey, tradeSeconds, withoutRepeats } from './midas-merge.js';

const tl = (value) => new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 2 }).format(value);
const num = (value, digits = 6) => Number(value).toLocaleString('tr-TR', { maximumFractionDigits: digits });
const day = (iso) => String(iso || '').slice(0, 10).split('-').reverse().join('.');
const addDays = (iso, days) => {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const describe = (t) => `${day(t.date)} ${t.code} ${t.type === 'SAT' ? 'satış' : 'alış'} ${num(t.units)} × ${num(t.price)}`;
const listed = (items, limit = 6) => `${items.slice(0, limit).join(' · ')}${items.length > limit ? ` ve ${items.length - limit} tane daha` : ''}`;

/** İşlemin anı (İstanbul); saati yoksa günün başı. */
const tradeTime = (t) => Date.parse(`${t.date}T00:00:00+03:00`) + (tradeSeconds(t.time) || 0) * 1000;

/** Adetler aynı mı: tam sayılı adetlerde (hisse, fon) birebir; kesirli adetlerde Midas'ın yuvarlaması kadar pay. */
function sameUnits(a, b) {
  const whole = (value) => Math.abs(value - Math.round(value)) < 1e-9;
  return Math.abs(a - b) <= (whole(a) && whole(b) ? 0.5 : Math.max(1e-6, Math.max(a, b) * 2e-4));
}

/** İşlemlerin sırayla uygulanmasıyla elde kalan adet. */
const heldUnits = (trades) => trades.reduce((units, t) => (t.type === 'SAT' ? Math.max(0, units - t.units) : units + t.units), 0);

/** Zaman sırası; aynı anda (ya da saatsiz) alış satıştan önce sayılır. */
const inOrder = (trades) => [...trades].sort((a, b) => tradeTime(a) - tradeTime(b) || (a.type === 'SAT' ? 1 : 0) - (b.type === 'SAT' ? 1 : 0));

/**
 * Başlangıçta elde olup alışı kayıtlarda görünmeyen adet (Midas geçmişi hesabın ilk günlerini göstermeyebilir).
 */
const unlistedUnits = (code, list, baselineRows, start) => Math.max(0,
  (Number(baselineRows?.[code]?.units) || 0) - heldUnits(list.filter((t) => t.date <= start)));

/** target adedine eşit olan bir emir ya da emirler grubu (en yeni 10 emir içinde). */
function ordersAddingTo(target, orders) {
  const recent = orders.slice(-10);
  for (let mask = 1; mask < 1 << recent.length; mask += 1) {
    const chosen = recent.filter((_, i) => mask & (1 << i));
    if (sameUnits(chosen.reduce((sum, t) => sum + t.units, 0), target)) return chosen;
  }
  return null;
}

/**
 * Kayıtlı işlemlerden çıkan adetleri Midas'taki adetlerle karşılaştırır. manual: elle girilen işlemler (Midas'ta
 * görünmeyen bir alış elle tamamlanmış olabilir); onlarla ya da onlarsız tutuyorsa sorun yoktur.
 * @returns {{ wrong: {code, expected, actual}[], onTheWay: {code, trades}[], compared: number }}
 *   onTheWay: farkı son günlerin emirleri tam açıklıyor; emir gerçekleşmiş ama adet hesaba henüz geçmemiş.
 */
export function compareUnits({ trades = [], manual = [], positions = [], baselineRows = {}, start = '', scanAt = '', skip = () => false }) {
  const scanMs = Date.parse(scanAt || '');
  const byCode = new Map();
  for (const t of trades) {
    if (Number.isFinite(scanMs) && tradeTime(t) > scanMs) continue;   // taramadan sonraki emir taramada olamaz
    if (!byCode.has(t.code)) byCode.set(t.code, []);
    byCode.get(t.code).push(t);
  }
  const actual = new Map(positions.filter((p) => p.units > 0).map((p) => [p.code, p.units]));
  const wrong = [];
  const onTheWay = [];
  let compared = 0;
  for (const code of new Set([...actual.keys(), ...byCode.keys()])) {
    if (skip(code)) continue;
    compared += 1;
    const list = inOrder(byCode.get(code) || []);
    const units = actual.get(code) || 0;
    // Başlangıçta elde olup alışı görünmeyen adetle birlikte de sayılır. Hangisi Midas'a uyuyorsa o geçerlidir.
    const counted = (rows) => {
      const unlisted = unlistedUnits(code, rows, baselineRows, start);
      return [heldUnits(rows), ...(unlisted ? [heldUnits([{ type: 'AL', units: unlisted }, ...rows])] : [])];
    };
    const typed = manual.filter((t) => t.code === code);
    const counts = [...counted(list), ...(typed.length ? counted(inOrder([...list, ...typed])) : [])];
    if (counts.some((count) => sameUnits(count, units))) continue;
    const since = Number.isFinite(scanMs) ? scanMs - 4 * 86400000 : Infinity;
    const orders = counts.map((count) => ordersAddingTo(Math.abs(count - units),
      list.filter((t) => t.type === (count > units ? 'AL' : 'SAT') && tradeTime(t) >= since))).find(Boolean);
    if (orders) onTheWay.push({ code, trades: orders });
    else wrong.push({ code, expected: counts.sort((x, y) => Math.abs(x - units) - Math.abs(y - units))[0], actual: units });
  }
  return { wrong, onTheWay, compared };
}

/**
 * Alışı kayıtlarda olmayan satışlar (takip başlangıcından beri): kârı/zararı hesaplanamaz. Adet karşılaştırması
 * bunu göremez; tamamen satılan varlıkta iki taraf da sıfırdır (Aralık 2026: kısmen gerçekleşen alış okunmamıştı).
 * @returns {{ code, date, units, sold }[]} units: satışın alışı bilinmeyen adedi
 */
export function salesWithoutPurchase({ trades = [], manual = [], baselineRows = {}, start = '', skip = () => false }) {
  const byCode = new Map();
  for (const t of [...trades, ...manual]) {
    if (!t?.code || !(t.units > 0) || skip(t.code)) continue;
    byCode.set(t.code, [...(byCode.get(t.code) || []), t]);
  }
  const found = [];
  for (const [code, rows] of byCode) {
    const list = inOrder(rows);
    let held = unlistedUnits(code, list, baselineRows, start);
    for (const t of list) {
      if (t.type !== 'SAT') { held += t.units; continue; }
      if ((!start || t.date >= start) && t.units > held && !sameUnits(t.units, held)) found.push({ code, date: t.date, units: t.units - held, sold: t.units });
      held = Math.max(0, held - t.units);
    }
  }
  return found.sort((a, b) => b.date.localeCompare(a.date));
}

/**
 * Emir geçmişi okumasının dökümü. report: eklentinin saydıkları (readReport); rows: okunan satırlar.
 * @returns {{ at, total, seen, missing, extra, dropped, droppedList: string[], unread: string[], unknown: string[],
 *   partial, stoppedEarly, complete }}; okuma reddedildiyse kayda broken (judgeRead) ya da wrongList (judgePositions) da yazılır
 */
export function summarizeRead({ report = null, rows = [], at = '' }) {
  const count = (value) => (Number(value) > 0 ? Number(value) : 0);
  const unread = rows.filter((row) => row.missing?.length)
    .map((row) => `${[row.date && day(row.date), row.code, row.type && (row.type === 'SAT' ? 'satış' : 'alış')].filter(Boolean).join(' ') || 'satır'} (${row.missing.join(', ')} okunamadı)`);
  // Sayfaların kendi eksiği toplamdan bağımsız sayılır: yanlış sayılmış bir satır toplamı tutturup eksiği gizlemesin.
  const short = (report?.shortPages || []).reduce((sum, page) => sum + count(page.expected - page.seen), 0);
  const read = {
    at, total: count(report?.totalOrders) || null, seen: count(report?.seenOrders),
    missing: Math.max(count(report?.missingOrders), short),
    extra: report?.totalOrders && !report.stoppedEarly ? count(report.seenOrders - report.totalOrders) : 0,
    dropped: count(report?.droppedOrders),
    droppedList: (report?.droppedList || []).map((order) => String(order).slice(0, 60)).slice(0, 10),
    unread: unread.slice(0, 20),
    unknown: (report?.unknownStatuses || []).map((status) => String(status).slice(0, 60)).slice(0, 10),
    partial: rows.filter((row) => row.partial && !row.missing?.length).length,
    stoppedEarly: report?.stoppedEarly === true,
  };
  return { ...read, complete: !read.missing && !read.extra && !read.dropped && !read.unread.length && !read.unknown.length };
}

/** Okumanın eksikleri, kullanıcıya gösterilecek cümlelerle. */
export function readProblems(read) {
  if (!read || read.complete) return [];
  const again = 'Midas’ta Emir geçmişini açık bırakıp “Midas’ın Tamamını Yeniden Oku”ya bas.';
  if (read.broken) return [`Okuma hatalıydı (${num(read.broken)} emrin fiyatı ya da tutarı tutmuyordu) ve hiçbir şey kaydedilmedi. ${again}`];
  if (read.wrongList) return ['Son okumada varlık listesi okunamadı ve hiçbir şey kaydedilmedi. Midas’ta Pozisyonlar tablosu ekranda görünürken yeniden oku.'];
  return [
    read.missing ? `Midas ${read.total ? `${num(read.total)} emir gösteriyor, ` : ''}${num(read.missing)} emir okunamadı. ${again}` : '',
    read.unread?.length ? `Bilgisi eksik okunan emir: ${listed(read.unread)}. Bu emirler kaydedilmedi; Midas’ta bakıp elle ekle.` : '',
    read.unknown?.length ? `Tanınmayan emir durumu: ${listed(read.unknown.map((status) => `“${status}”`))}. Bu emirler kaydedilmedi; gerçekleştilerse elle ekle.` : '',
    read.extra ? `Midas ${num(read.total)} emir gösteriyor ama ${num(read.seen)} emir sayıldı; bir satır yanlış okunmuş olabilir. ${again}` : '',
    read.dropped ? `${num(read.dropped)} gerçekleşmiş emir ekranda görüldü ama okunamadı${read.droppedList?.length ? `: ${listed(read.droppedList)}` : ''}. ${again} Yine gelmezse elle ekle.` : '',
  ].filter(Boolean);
}

/**
 * Para çekme/yatırma sanılan değişim aslında hesaba henüz geçmemiş bir emir mi? O günlerin alışları (çekme için)
 * ya da satışları (yatırma için) aynı büyüklükteyse o emirleri döndürür.
 * flow: { amount, from, to } — from/to iki taramanın günleri
 */
export function orderBehindFlow(flow, trades, rateOf = () => 1) {
  const to = String(flow?.to || flow?.date || '').slice(0, 10);
  if (!to || !Number.isFinite(flow?.amount)) return null;
  const type = flow.amount < 0 ? 'AL' : 'SAT';
  const near = new Map();
  for (const t of trades || []) {
    if (t.type !== type || t.date > to || t.date < addDays(to, -2)) continue;
    near.set(t.code, [...(near.get(t.code) || []), t]);
  }
  const size = Math.abs(flow.amount);
  const value = (list) => list.reduce((sum, t) => sum + t.units * t.price * (t.currency === 'USD' ? rateOf(t.date) : 1), 0);
  const candidates = [...near.values()].flatMap((list) => (list.length > 1 ? [...list.map((t) => [t]), list] : [list]))
    .map((list) => ({ trades: list, value: value(list) }))
    .filter((item) => Math.abs(item.value - size) <= size * 0.1)
    .sort((a, b) => Math.abs(a.value - size) - Math.abs(b.value - size));
  return candidates[0] || null;
}

/** Bir para hareketini sonradan geri alan, ters yönde ve aynı büyüklükteki hareket. */
const cancelledBy = (flow, later) => Math.sign(later.amount) === -Math.sign(flow.amount)
  && String(later.date) >= String(flow.date) && Math.abs(Math.abs(later.amount) - Math.abs(flow.amount)) <= Math.abs(flow.amount) * 0.15;

/**
 * Yoldaki emirle karışmış olabilecek para hareketleri için açıklamalar.
 * @returns {{ pending: string, recorded: string[] }} pending: paneldeki açık sorunun yanında da gösterilir
 */
export function flowWarnings({ flows = [], pending = null, trades = [], scanTrades = [], today = '', rateOf }) {
  const known = [...trades, ...missingTrades(withoutRepeats(scanTrades), trades)];
  const detected = flows.filter((f) => f.source === 'midas-tespit' && f.kind !== 'kripto');
  const orderText = (flow, order) => `${tl(Math.abs(flow.amount))} tutarı, ${listed(order.trades.map(describe))} emriyle (${tl(order.value)}) aynı büyüklükte`;
  const recorded = [];
  let answer = '';
  for (const flow of detected) {
    if (flow.date < addDays(today || flow.date, -14) || detected.some((other) => other !== flow && cancelledBy(flow, other))) continue;
    const order = orderBehindFlow(flow, known, rateOf);
    if (!order) continue;
    const out = flow.amount < 0;
    const intro = `${day(flow.date)} para ${out ? 'çekme' : 'yatırma'} kaydı: ${orderText(flow, order)}.`;
    if (pending && cancelledBy(flow, pending)) {
      answer = `Bu tutar büyük olasılıkla yeni para değil: ${intro} Emir artık hesaba geçmiş görünüyor. Para ${out ? 'çekmediysen' : 'yatırmadıysan'} “Evet” de; iki kayıt birbirini götürür.`;
    } else {
      recorded.push(`${intro} Para ${out ? 'çekmediysen' : 'yatırmadıysan'} bir şey silme: emir hesaba geçince “para ${out ? 'eklendi' : 'çekildi'} mi?” sorusu gelir, “Evet” de; ikisi birbirini götürür.`);
    }
  }
  if (pending && !answer) {
    const flow = { ...pending, to: pending.date };
    const order = orderBehindFlow(flow, known, rateOf);
    if (order) answer = `Dikkat: ${orderText(flow, order)}. Emir hesaba henüz geçmemiş olabilir. Para ${flow.amount < 0 ? 'çekmediysen' : 'yatırmadıysan'} “Hayır” de ve emir hesaba geçince yeniden tara.`;
  }
  return { pending: answer, recorded };
}

/**
 * @param trades      hesaptaki işlem kayıtları (midasTxCloud)
 * @param scanTrades  taramalarda okunan emirler (scanRebuild.trades)
 * @param manual      elle girilen işlemler; lastRead: son okumaların dökümü ({ stock, crypto }, bkz. summarizeRead)
 * @param dropped     kullanıcı silmeden kayıtlardan düşen işlemler; removed: kullanıcının sildiği işlemlerin anahtarları
 * @param flows, pending  para giriş/çıkışı kayıtları ve bekleyen soru
 * @param priceFits   (code, date, price, currency) → true/false/null; rateOf: gün → USD/TRY
 * @returns {{status: 'ok'|'warn'|'error', title: string, detail: string}[]}
 */
export function tradeChecks({
  trades = [], manual = [], scanTrades = [], dropped = [], removed = [], lastRead = {}, positions = null,
  baselineRows = {}, start = '', scanAt = '',
  flows = [], pending = null, today = '', skip = () => false, priceFits = () => null, rateOf = () => 1,
}) {
  if (!trades.length) return [];
  const checks = [];
  const add = (status, title, detail) => checks.push({ status, title, detail });
  const reread = 'Bilgisayarda İşlemler → “Midas’ın Tamamını Yeniden Oku” eksikleri tamamlar.';
  const byHand = new Set(removed);

  if (positions) {
    const { wrong, onTheWay, compared } = compareUnits({ trades, manual, positions, baselineRows, start, scanAt, skip });
    const waiting = onTheWay.length
      ? ` Hesaba henüz geçmemiş emir: ${listed(onTheWay.flatMap((item) => item.trades.map(describe)))}.` : '';
    add(wrong.length ? 'error' : 'ok', 'Adetler Midas ile aynı',
      wrong.length
        ? `${listed(wrong.map((w) => `${w.code}: kayıtlı işlemlerden ${num(w.expected)}, Midas’ta ${num(w.actual)}`))}. Eksik ya da kodu yanlış bir işlem var. ${reread}${waiting}`
        : `${compared} varlığın kayıtlı işlemleri Midas’taki adedi veriyor.${waiting}`);
  }

  const unbought = salesWithoutPurchase({ trades, manual, baselineRows, start, skip });
  add(unbought.length ? 'error' : 'ok', 'Her satışın alışı kayıtlı',
    unbought.length ? `${listed(unbought.map((s) => `${day(s.date)} ${s.code} satışının ${num(s.units)} adedi`))}: alışı kayıtlarda yok, kârı/zararı hesaplanmadı. ${reread} Yine gelmezse alışı elle ekle (bölünme ya da bedelsiz hisse de olabilir).`
      : 'Takip başlangıcından beri satılan her adedin alışı biliniyor.');

  const reads = [['Yatırım', lastRead?.stock], ['Kripto', lastRead?.crypto]].filter(([, read]) => read);
  if (reads.length) {
    const lacking = reads.filter(([, read]) => readProblems(read).length);
    const total = reads.map(([name, read]) => `${name}: ${read.total && !read.stoppedEarly ? `${num(read.total)} emrin hepsi` : `${num(read.seen)} emir`}`);
    add(lacking.some(([, read]) => read.missing || read.broken || read.dropped) ? 'error' : lacking.length ? 'warn' : 'ok', 'Son Midas okuması eksiksiz',
      lacking.length ? lacking.map(([name, read]) => `${name} (${day(read.at)}): ${readProblems(read).join(' ')}`).join(' ')
        : `Okunan emir sayısı Midas’ın gösterdiği sayıyla aynı. ${total.join(' · ')}.`);
  }

  const typedTwice = manual.filter((m) => !skip(m.code) && trades.some((t) => tradeKey(t) === tradeKey(m)));
  if (typedTwice.length) {
    add('warn', 'Elle girilen işlem iki kez yazılmamış',
      `${listed(typedTwice.map(describe))}: aynı işlem Midas’tan da okunmuş. Tek işlemse İşlemler’den elle girdiğini sil.`);
  }

  const scanned = withoutRepeats(scanTrades);
  const unsaved = missingTrades(scanned, [...trades, ...manual]).filter((t) => !byHand.has(tradeKey(t)));
  add(unsaved.length ? 'error' : 'ok', 'Taramada okunan işlemler kayıtlı',
    unsaved.length ? `Midas’ta okunup listeye girmeyen ${unsaved.length} işlem: ${listed(unsaved.map(describe))}. Kârı/zararı hesaba katılmıyor. ${reread}`
      : scanned.length ? `Son taramalarda okunan ${scanned.length} işlemin hepsi listede.` : 'Kontrol edilecek yeni tarama işlemi yok.');

  const verdicts = trades.map((t) => ({ t, fits: priceFits(t.code, t.date, t.price, t.currency) ?? fitsOtherTrades(t, trades) }));
  const odd = verdicts.filter((v) => v.fits === false).map((v) => v.t);
  const priced = verdicts.filter((v) => v.fits !== null).length;
  if (priced) {
    add(odd.length ? 'error' : 'ok', 'İşlem fiyatları o günün fiyatına uyuyor',
      odd.length ? `${listed(odd.map(describe))}: fiyat o günkü piyasa fiyatından çok farklı. Kod yanlış okunmuş olabilir (hisse bölündüyse sorun yok). ${reread}`
        : `Karşılaştırılabilen ${priced} işlemin hepsi o günlerin fiyatına yakın.`);
  }

  const lost = missingTrades(dropped, trades).filter((t) => !byHand.has(tradeKey(t)));
  add(lost.length ? 'error' : 'ok', 'Kayıtlı işlem kaybolmadı',
    lost.length ? `Sen silmeden kayıtlardan düşen ${lost.length} işlem: ${listed(lost.map(describe))}. ${reread}`
      : `${trades.length} Midas işlemi kayıtlı.`);

  const warnings = flowWarnings({ flows, pending, trades, scanTrades, today, rateOf });
  const doubtful = [...warnings.recorded, warnings.pending].filter(Boolean);
  add(doubtful.length ? 'warn' : 'ok', 'Para hareketi, yoldaki emirle karışmamış',
    doubtful.length ? doubtful.join(' ') : 'Son iki haftanın para hareketleri hisse/fon emirleriyle çakışmıyor.');
  return checks;
}
