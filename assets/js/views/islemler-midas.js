/* İşlemler sayfasının Midas aktarımı: eklentiyle yatırım ve kripto emir geçmişini okuma, önizleme ve
   içe aktarma ve aktarım yanıt geçmişi. Kayıtlı işlemler silinmez (bkz. midas-merge.js). renderIslemler midasSection'ı çağırır. */

import { h, tl, money, units as fmtUnits, toast, openModal, fmtDate } from '../util.js';
import {
  DB, indexForDate, addLocalMarketAssets, trimSoldMarketAssets, usdTryAtIndex, loadHistories, tradePriceFits,
} from '../data.js';
import {
  allTransactions, addMidasTransactions, previewMidasTransactions, removeMidasTransactions, saveMidasAccountSnapshot,
  recordScanTrades, recordMidasRead, trackingBaseline, trackingStart, getMidasAccountSnapshot,
} from '../store.js';
import { currentMidasPositions, FROZEN_FUND_CODES } from '../asset-groups.js';
import { judgePositions, judgeRead, samePrice } from '../midas-merge.js';
import { istanbulDay } from '../scan-rebuild.js';
import { compareUnits, readProblems, salesWithoutPurchase, summarizeRead } from '../trade-checks.js';
import { tonedSection, paginatedRows } from './common.js';
import { requestMidasHistory } from '../midas-import.js';

/** Kod başına eldeki adet, ilk ve son işlem günü: varlık tamamen satılmış mı buradan anlaşılır. */
function transactionCycles(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    const code = String(row.code || '').trim().toLocaleUpperCase('tr');
    if (!code || !row.date || !(Number(row.units) > 0) || !['AL', 'SAT'].includes(row.type)) continue;
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(row);
  }
  const out = new Map();
  for (const [code, list] of groups) {
    list.sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')));
    let units = 0;
    for (const row of list) units = row.type === 'AL' ? units + Number(row.units) : Math.max(0, units - Number(row.units));
    out.set(code, { units, firstDate: list[0].date, lastDate: list.at(-1).date, sold: units <= 1e-8 && list.at(-1).type === 'SAT' });
  }
  return out;
}

let midasActivity = [];
let midasLogField = null;

function logMidas(message) {
  const stamp = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'medium' }).format(new Date());
  midasActivity.push(`[${stamp}] ${message}`);
  midasActivity = midasActivity.slice(-80);
  if (midasLogField) midasLogField.value = midasActivity.join('\n');
}

function logMidasAccount(summary) {
  if (!summary) return;
  const fmt = (value) => Number.isFinite(value)
    ? new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(value)
    : 'okunamadı';
  logMidas(`Midas yatırım hesabı toplam değeri: ${fmt(summary.totalValue)}. Bu güncel hesap değeridir; yatırılan ana para ile aynı şey değildir.`);
  if (Number.isFinite(summary.dailyChange)) logMidas(`Midas günlük hesap değişimi: ${fmt(summary.dailyChange)}.`);
  if (Number.isFinite(summary.tryCash)) logMidas(`Midas TL nakit bakiye: ${fmt(summary.tryCash)}.`);
  if (Number.isFinite(summary.tryBuyingPower)) logMidas(`Midas TL alım gücü: ${fmt(summary.tryBuyingPower)}.`);
  if (Number.isFinite(summary.trySettlement)) logMidas(`Midas TL takas bekleyen bakiye: ${fmt(summary.trySettlement)}.`);
  if (Number.isFinite(summary.usdBalance)) {
    const usd = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'USD' }).format(summary.usdBalance);
    logMidas(`Midas dolar bakiye: ${usd}. Site bunu her gün o günün kuruyla TL'ye çevirir; kur farkı kazanç sayılır.`);
  }
}

function positionDiagnosticText(diagnostic) {
  if (!diagnostic) return '';
  const columns = diagnostic.columns?.length ? ` Sütunlar: ${diagnostic.columns.join(' · ')}.` : '';
  const view = diagnostic.activeViewMatches === false ? 'Yanlış Midas çalışma alanı açık. ' : '';
  const table = diagnostic.tableFound ? 'tablo doğrulandı' : 'tablo doğrulanmadı';
  const empty = diagnostic.emptyStateFound ? '; açık pozisyon olmadığı doğrulandı' : '';
  const parse = diagnostic.parseDiagnostics || {};
  const parser = Number.isFinite(parse.containersChecked)
    ? ` Hücre taraması: ${parse.containersChecked} kapsayıcı, ${parse.directOrderMatches || 0} DOM-sırası, ${parse.geometryMatches || 0} koordinat, ${parse.rowsWithSymbol || 0} sembol, ${parse.rowsWithQuantity || 0} adet; kripto geometrisi ${parse.cryptoGeometrySymbols || 0} sembol/${parse.cryptoGeometryRows || 0} satır (${parse.cryptoGeometryRejected || 0} elendi); elenen: hücre ${parse.rejected?.noCells || 0}, sembol ${parse.rejected?.noSymbol || 0}, adet ${parse.rejected?.noQuantity || 0}, fiyat ${parse.rejected?.noPrice || 0}.`
    : '';
  return `Tanı: ${view}${table}${empty}; Pozisyonlar başlığı ${diagnostic.headingFound ? 'var' : 'yok'}, uygun sütun başlığı ${diagnostic.headerFound ? 'var' : 'yok'}, ${diagnostic.rowCandidates || 0} satır adayı, ${diagnostic.validRows || 0} geçerli açık varlık.${columns}${parser}`;
}

async function copyMidasLog(field) {
  const text = field.value.trim();
  if (!text) { toast('Kopyalanacak aktarım mesajı yok'); return; }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    field.focus(); field.select();
    document.execCommand('copy');
  }
  toast('Aktarım mesajı kopyalandı');
}

/** Okumanın dökümünü hesaba kaydeder, eksiklerini günlüğe yazar. account: 'stock' | 'crypto'. */
function noteRead(result, account) {
  const read = summarizeRead({ report: result.readReport, rows: result.rows, at: istanbulDay(new Date().toISOString()) });
  recordMidasRead(account, read);
  const counts = Object.entries(result.readReport?.statuses || {}).map(([name, count]) => `${name} ${count}`).join(' · ');
  logMidas(`Midas’ta görülen emir: ${read.seen}${read.total ? ` / ${read.total}` : ''}${counts ? ` (${counts})` : ''}.`);
  if (read.partial) logMidas(`Kısmen gerçekleşen ${read.partial} emir, gerçekleşen adediyle okundu.`);
  for (const problem of readProblems(read)) logMidas(`EKSİK OKUMA: ${problem}`);
  return read;
}

/** Reddedilen okumayı anlatan pencere. */
function showRefusal(reason, advice, detail) {
  let close;
  close = openModal('Midas okuması hatalı', h('div', { class: 'stack' },
    h('div', { class: 'notice warn' }, h('strong', {}, 'Hiçbir şey kaydedilmedi, kayıtların olduğu gibi duruyor. '), reason),
    h('p', {}, advice), h('p', { class: 'dim' }, detail),
    h('div', { class: 'btn-row', style: 'justify-content:flex-end' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => close() }, 'Tamam'))));
}

/**
 * Okuma bozuksa (bkz. judgeRead) hiçbir şey kaydedilmez, kullanıcıya kısaca söylenir. Dönen değer: reddedildi mi?
 * Tarama kaydından ve hesap özetinden önce çağrılır.
 */
async function refuseBrokenRead(rows, read, account) {
  const valid = rows.filter((row) => !row.missing?.length);
  // Fiyatlar o günün fiyatıyla karşılaştırılır.
  await loadHistories([...new Set(valid.map((row) => row.code).filter((code) => DB.byCode.has(code)))]);
  const { broken, doubtful, unverified } = judgeRead(previewMidasTransactions(valid), valid, { crypto: account === 'crypto' });
  if (!broken) return false;
  const count = Math.max(doubtful.length, unverified.length);
  recordMidasRead(account, { ...read, broken: count, complete: false });
  const examples = (unverified.length ? unverified : doubtful).slice(0, 5)
    .map((row) => `${fmtDate(row.date)} ${row.code} ${fmtUnits(row.units)} × ${money(row.price)}`).join(' · ');
  logMidas(`OKUMA REDDEDİLDİ: ${count} emrin fiyatı ya da tutarı tutmuyor (${examples}). Hiçbir kayıt değişmedi.`);
  showRefusal(`Okunan ${count} emrin fiyatı ya da tutarı tutmuyor; bu yüzden okumanın tamamı reddedildi.`,
    'Midas sekmesini yenile (F5), Emir geçmişi’ni aç ve bir kez daha oku. Aynı uyarı yine çıkarsa Midas’ın sayfası değişmiştir, okuyucunun güncellenmesi gerekir.',
    `Örnek: ${examples}`);
  return true;
}

/**
 * Varlık listesi yanlış tablodan okunmuşsa ya da eksikse (bkz. judgePositions) okumanın tamamı reddedilir; önceki okuma
 * kalır. reading: { rows, positions, positionsCaptured, accountSummary }. Dönen değer: reddedildi mi?
 */
function refuseWrongPositions(reading, read) {
  if (!reading.positionsCaptured) return false;
  const prior = getMidasAccountSnapshot();
  const problem = judgePositions({
    positions: reading.positions, summary: reading.accountSummary, prior, since: istanbulDay(prior?.stockCapturedAt) || '',
    trades: [allTransactions(), reading.rows], usdRate: usdTryAtIndex(Math.max(0, DB.calendar.length - 1)),
  });
  if (!problem) return false;
  if (read) recordMidasRead('stock', { ...read, wrongList: problem.reason, complete: false });
  const why = problem.reason === 'emir' ? 'Varlık listesi yerine emir geçmişi okundu.'
    : `Varlık listesi eksik okundu: ${problem.codes.join(', ')} listede yok ya da adedi azalmış, satışı da görünmüyor.`;
  logMidas(`OKUMA REDDEDİLDİ: ${why} Hiçbir kayıt değişmedi, önceki doğru okuma duruyor.`);
  showRefusal(why, 'Midas sekmesini yenile (F5), Pozisyonlar tablosunun ve Emir geçmişi’nin ekranda göründüğünden emin ol, sonra bir kez daha oku.',
    'Aynı uyarı yine çıkarsa Midas’ın sayfası değişmiştir, okuyucunun güncellenmesi gerekir.');
  return true;
}

/** Bu aktarım kaydedilince de sürecek eksikler: alışı bulunmayan satış, Midas'taki adetle tutmayan varlık. */
function remainingGaps(plan) {
  const matched = new Set(plan.matched.map((pair) => pair.existing));
  const trades = [...plan.unseen, ...[...plan.misread, ...plan.doubtful].map((pair) => pair.existing).filter((tx) => tx && !matched.has(tx)),
    ...[...plan.matched, ...plan.recoded].map((pair) => pair.record), ...plan.added];
  const crypto = new Set((getMidasAccountSnapshot()?.cryptoPositions || []).map((position) => position.code));
  const base = {
    trades, manual: allTransactions().filter((tx) => tx.source !== 'midas'), baselineRows: trackingBaseline()?.rows, start: trackingStart(),
    skip: (code) => FROZEN_FUND_CODES.has(code) || crypto.has(code) || DB.byCode.get(code)?.kind === 'CRYPTO',
  };
  const snapshot = getMidasAccountSnapshot();
  const { wrong } = snapshot?.positionsCaptured && snapshot.positions?.length
    ? compareUnits({ ...base, positions: snapshot.positions, scanAt: snapshot.stockCapturedAt || '' }) : { wrong: [] };
  return [
    ...salesWithoutPurchase(base).map((sale) => `${fmtDate(sale.date)} ${sale.code} satışının ${fmtUnits(sale.units)} adedinin alışı yok`),
    ...wrong.map((item) => `${item.code}: işlemlerden ${fmtUnits(item.expected)}, Midas’ta ${fmtUnits(item.actual)} adet`),
  ];
}

/**
 * scan: { scannedPages, from, crypto, full, read }. read: okumanın dökümü (summarizeRead). from: okumanın kapsadığı ilk gün (boşsa bütün geçmiş);
 * full: kullanıcı Midas'ın tamamını yeniden okuttu.
 */
async function showMidasPreview(rows, scan, ctx, marketErrors = {}, afterImport = null) {
  const candidates = rows.map((row) => ({
    ...row,
    missing: [...(row.missing || [])],
  }));
  // Fiyat veritabanında bulunmayan sembollerin işlemleri de aktarılır: satıştaki kâr/zarar fiyat geçmişi
  // olmadan da hesaplanır; elde duran pozisyon fiyat gelene kadar "fiyat yok" görünür.
  const ready = candidates.filter((row) => !row.missing.length);
  const unmatched = candidates.filter((row) => row.missing.length);
  const unknownCodes = [...new Set(ready.filter((row) => !DB.byCode.has(row.code)).map((row) => row.code))];
  // Kodu yanlış okunan işlem, fiyatı o günün fiyatıyla karşılaştırılarak bulunur.
  await loadHistories([...new Set([...ready, ...allTransactions().filter((tx) => tx.source === 'midas')]
    .map((row) => row.code).filter((code) => DB.byCode.has(code)))]);
  const plan = previewMidasTransactions(ready);
  const newRows = plan.added.map((record) => plan.sourceRows.get(record));
  const knownRows = [...plan.matched, ...plan.recoded, ...plan.misread].map((pair) => plan.sourceRows.get(pair.record));
  const oddRows = newRows.filter((row) => tradePriceFits(row.code, row.date, row.price, row.currency) === false);
  // Kayıtlı olup bu okumada çıkmayan işlemler; yalnızca okumanın kapsadığı günlere bakılır.
  const firstRead = scan.from || ready.map((row) => row.date).filter(Boolean).sort()[0] || '';
  const unseen = firstRead ? plan.unseen.filter((tx) => tx.date >= firstRead
    && (DB.byCode.get(tx.code)?.kind === 'CRYPTO') === Boolean(scan.crypto)) : [];
  // Silme önerisi yalnızca eksiksiz bir tam okumada yapılır; karar kullanıcınındır.
  const problems = readProblems(scan.read);
  const offerRemoval = Boolean(scan.full) && unseen.length > 0 && !unmatched.length && !problems.length;
  // Eski okuyucu fiyatı kuruşa yuvarlıyordu; yenisi tam fiyatı Midas'ın toplam tutarından bulur.
  const repriced = plan.matched.filter(({ existing, record }) => existing.price !== record.price);
  const gaps = scan.crypto ? [] : remainingGaps(plan);
  const removeBox = h('input', { type: 'checkbox' });
  const line = (row) => h('tr', {},
    h('td', {}, row.date || '—'),
    h('td', {}, row.code || '—'),
    h('td', {}, row.type === 'SAT' ? 'Satış' : row.type === 'AL' ? 'Alış' : '—'),
    h('td', {}, row.units > 0 ? fmtUnits(row.units) : '—'),
    h('td', {}, row.price > 0 ? money(row.price) : '—'),
    h('td', { style: 'text-align:left;max-width:360px;white-space:normal' },
      row.missing?.length ? `${row.rawText} · ${row.diagnostic || `Okunamayan: ${row.missing.join(', ')}`}` : row.rawText));

  const table = (items, priceHeading, textHeading) => paginatedRows(items, (pageItems) =>
    h('div', { class: 'table-wrap' },
      h('table', {},
        h('thead', {}, h('tr', {},
          h('th', {}, 'Tarih'),
          h('th', {}, 'Kod'),
          h('th', {}, 'Tür'),
          h('th', {}, 'Miktar'),
          h('th', {}, priceHeading),
          h('th', { style: 'text-align:left' }, textHeading))),
        h('tbody', {}, pageItems.map(line)))));

  const readyContent = h('div', { class: 'stack' },
    newRows.length
      ? table(newRows, 'Birim fiyat', 'Midas satırı')
      : h('div', { class: 'notice' }, h('strong', {}, 'Yeni işlem yok.'),
        ` Okunan ${ready.length} işlemin hepsi zaten kayıtlı${plan.recoded.length ? '; düzeltilecek kayıtlar aşağıda' : ''}.`),
    knownRows.length ? h('details', {},
      h('summary', {}, `Zaten kayıtlı ${knownRows.length} işlemi göster`),
      h('div', { style: 'margin-top:10px' }, table(knownRows, 'Birim fiyat', 'Midas satırı'))) : null);

  const describe = (tx) => `${fmtDate(tx.date)} ${tx.code} ${tx.type === 'SAT' ? 'satış' : 'alış'} ${fmtUnits(tx.units)} × ${money(tx.price)}`;
  const quoteNotice = unknownCodes.length
    ? h('div', { class: 'notice' },
      `${unknownCodes.join(', ')} için fiyat geçmişi yok. İşlemler yine de kaydedilir; satışların kârı/zararı doğru hesaplanır. `
      + Object.entries(marketErrors).map(([code, error]) => `${code}: ${error}`).join(' · '))
    : null;
  const recodedNotice = plan.recoded.length
    ? h('div', { class: 'notice' }, h('strong', {}, 'Kodu düzeltilecek kayıtlar: '),
      plan.recoded.map(({ existing, record }) => `${describe(existing)} → ${record.code}`).join(' · '))
    : null;
  const misreadNotice = plan.misread.length
    ? h('div', { class: 'notice warn' }, h('strong', {}, 'Kodu kayıttakinden farklı okunan satırlar aktarılmayacak: '),
      plan.misread.map(({ existing, record }) => `${describe(record)} (kayıtlı: ${existing.code})`).join(' · '))
    : null;
  const doubtfulNotice = plan.doubtful.length
    ? h('div', { class: 'notice warn' }, h('strong', {}, 'Fiyatı tutmayan satırlar aktarılmayacak: '),
      `${plan.doubtful.map(({ existing, record }) => `${describe(record)}${existing ? ` (kayıtlı: ${money(existing.price)})` : ''}`).join(' · ')}. Midas’a bakıp gerekirse listeden elle düzelt.`)
    : null;
  const oddNotice = oddRows.length
    ? h('div', { class: 'notice warn' }, h('strong', {}, 'Fiyatı o günün fiyatına uymayan işlemler: '),
      `${oddRows.map(describe).join(' · ')}. Midas’taki kodla karşılaştır; yanlışsa aktarımdan sonra listeden düzelt.`)
    : null;
  const unseenNotice = unseen.length
    ? h('div', { class: 'notice warn' },
      h('strong', {}, `Kayıtlı ${unseen.length} işlem Midas’ın bu okumasında görünmedi: `),
      `${(offerRemoval ? unseen : unseen.slice(0, 12)).map(describe).join(' · ')}${!offerRemoval && unseen.length > 12 ? ' …' : ''}. `,
      offerRemoval
        ? h('label', { style: 'display:block;margin-top:8px' }, removeBox,
          ' Midas’ta da olmadıklarını kontrol ettim, bu kayıtları sil')
        : 'Kayıtlar silinmedi.')
    : null;

  const problemNotice = problems.length
    ? h('div', { class: 'notice warn' }, h('strong', {}, 'Midas eksik okundu. '), problems.join(' '))
    : null;
  const gapNotice = gaps.length
    ? h('div', { class: 'notice warn' }, h('strong', {}, 'Bu aktarımdan sonra da eksik kalacak: '),
      `${gaps.slice(0, 12).join(' · ')}${gaps.length > 12 ? ' …' : ''}. Ayrıntısı Ayarlar → Veri Kontrolü’nde.`)
    : null;
  const partialRows = newRows.filter((row) => row.partial);
  const fixNotice = repriced.length || partialRows.length
    ? h('div', { class: 'notice' }, [
      repriced.length ? `${repriced.length} kayıtlı işlemin fiyatı Midas’ın toplam tutarına göre düzeltilecek${repriced.some(({ existing, record }) => !samePrice(existing.price, record.price)) ? '' : ' (en fazla yarım kuruş)'}.` : '',
      partialRows.length ? `Kısmen gerçekleşen ${partialRows.length} emir, yalnızca gerçekleşen adediyle eklenecek.` : '',
    ].filter(Boolean).join(' '))
    : null;

  const unmatchedContent = unmatched.length
    ? h('details', {},
      h('summary', {}, `Atlanacak ${unmatched.length} satırı göster`),
      h('div', { style: 'margin-top:10px' }, table(unmatched, 'Fiyat', 'Okunan satır')))
    : null;

  let close;
  const actions = h('div', { class: 'btn-row', style: 'justify-content:flex-end' },
    h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Vazgeç'),
    h('button', {
      class: 'btn btn-primary', type: 'button',
      onclick: () => {
        const result = addMidasTransactions(ready);
        const removed = offerRemoval && removeBox.checked ? removeMidasTransactions(unseen.map((tx) => tx.id)) : 0;
        afterImport?.();
        logMidas(`${result.added} yeni işlem eklendi, ${result.updated} kayıt güncellendi${result.recoded ? ` (${result.recoded} kaydın kodu düzeltildi)` : ''}, ${result.skipped} satır zaten kayıtlıydı ya da atlandı${removed ? `, ${removed} kayıt senin onayınla silindi` : ''}.`);
        close();
        toast(result.added || result.updated || removed
          ? `${result.added} yeni, ${result.updated} güncellenmiş Midas işlemi kaydedildi${removed ? `; ${removed} kayıt silindi` : ''}`
          : 'Yeni işlem yok; kayıtlar güncel');
        ctx.refresh();
      },
    }, newRows.length ? `${newRows.length} yeni işlemi içe aktar` : 'Tamam'));

  const body = h('div', { class: 'stack' },
    h('p', { class: 'dim' },
      newRows.length
        ? `${newRows.length} yeni işlem bulundu (${scan.scannedPages} sayfa okundu; ${knownRows.length} işlem zaten kayıtlı).`
        : `Yeni işlem yok (${scan.scannedPages} sayfa okundu; ${knownRows.length} işlem zaten kayıtlı).`,
      unmatched.length ? ` ${unmatched.length} satırda işlem bilgisi eksik.` : '',
      unknownCodes.length ? ` ${unknownCodes.length} kodda fiyat geçmişi eksik.` : '',
      ' Midas’a hiçbir emir gönderilmez; işlemler bu tarayıcıda kalır.'),
    problemNotice, gapNotice, fixNotice, recodedNotice, misreadNotice, doubtfulNotice, oddNotice, unseenNotice, quoteNotice,
    readyContent,
    unmatchedContent,
    actions);
  close = openModal('Midas işlem aktarımı · önizleme', body, { wide: true });
}
/**
 * Midas okumasında eski sayfaları atlamak için durma tarihi: bu hesap türündeki (yatırım ya da
 * kripto) kayıtlı en son Midas işleminden 30 gün öncesi. Midas emri verildiği günle gösterir: haftalar önce
 * verilip yeni gerçekleşen (ya da kalanı yeni dolan) emir eski sayfalardadır. Kayıt yoksa tamamı okunur.
 */
function midasStopBefore(crypto) {
  const dates = allTransactions().filter((tx) => tx.source === 'midas'
    && (DB.byCode.get(tx.code)?.kind === 'CRYPTO') === crypto && /^\d{4}-\d{2}-\d{2}/.test(tx.date || ''))
    .map((tx) => tx.date.slice(0, 10)).sort();
  if (!dates.length) return '';
  const last = new Date(`${dates.at(-1)}T12:00:00Z`);
  last.setUTCDate(last.getUTCDate() - 30);
  return last.toISOString().slice(0, 10);
}

/** full: kayıtlı son işlemde durmaz, Midas'taki bütün emir geçmişini okur (eksik kayıtları tamamlamak için). */
async function readMidas(ctx, button, { full = false } = {}) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Midas ve fiyat verileri okunuyor…';
  logMidas('Midas emir geçmişi taraması başlatıldı.');
  if (full) logMidas('Tam okuma: bütün sayfalar okunacak, birkaç dakika sürebilir. Kayıtlı işlemler silinmez, eksikler eklenir.');
  logMidas('Fiyat havuzunda olmayan semboller için Midas işlem geçmişindeki açık alış döneminden başlayan fiyat geçmişi aranacak; mevcut ek varlıkların fiyatları da yenilenecek.');
  let accountLogged = false;
  try {
    const stopBefore = full ? '' : midasStopBefore(false);
    if (stopBefore) logMidas(`${stopBefore} öncesindeki işlemler zaten kayıtlı; okuyucu oraya gelince eski sayfaları atlayacak.`);
    const result = await requestMidasHistory(
      DB.funds.map((fund) => fund.code),
      DB.funds.filter((fund) => fund.localMarketData)
        .map((fund) => ({ code: fund.code, source: fund.catSrc, kind: fund.kind, startDate: fund.startDate })),
      DB.funds.filter((fund) => ['YAT', 'EMK', 'GYF', 'GSYF'].includes(fund.kind))
        .map((fund) => fund.code),
      600_000, { stopBefore },
    );
    if (result.stoppedEarly) {
      // Yalnızca yeni sayfalar okundu. Durma gününden önceki satırlar yarım bir günden kalmış olabilir;
      // o günler zaten kayıtlı olduğu için atılır.
      result.rows = result.rows.filter((row) => !row.date || row.date >= result.stopBefore);
      logMidas(`${result.scannedPages} sayfa okundu, kayıtlı son işlemlere ulaşılınca durdu; ${result.stopBefore} öncesindeki kayıtlar olduğu gibi kaldı.`);
    }
    logMidas(`Midas okuyucu sürümü: ${result.extensionVersion}.`);
    const read = noteRead(result, 'stock');
    if (await refuseBrokenRead(result.rows, read, 'stock') || refuseWrongPositions(result, read)) return;
    // Son taramadan beri olan emirler (kapanan pozisyonlarınki dahil) aradaki günlerin düzeltmesi için saklanır.
    recordScanTrades(result.rows, 'stock');
    saveMidasAccountSnapshot({
      capturedAt: new Date().toISOString(),
      summary: result.accountSummary,
      positions: result.positions,
      positionsCaptured: result.positionsCaptured,
      positionsDiagnostic: result.positionsDiagnostic,
    });
    if (result.accountSummary) {
      logMidasAccount(result.accountSummary);
      accountLogged = true;
    }
    const { rows } = result;
    if (!rows.length && !result.stoppedEarly) {
      throw new Error('Tamamlanmış emir satırı bulunamadı. Midas “Emir geçmişi” tablosunda “Gerçekleşti/Tamamlandı” durumundaki kayıtları göster; bekleyen ve iptal emirleri aktarılmaz.');
    }
    const valid = rows.filter((row) => !row.missing?.length);
    const importedStopaj = rows.reduce((sum, row) => sum + (Number(row.withholdingTax) || 0), 0);
    if (importedStopaj > 0) logMidas(`Midas işlem geçmişinden ${tl(importedStopaj)} stopaj okundu.`);
    if (result.positions?.length) {
      const withUnits = result.positions.filter((position) => Number.isFinite(position.units) && position.units > 0).length;
      logMidas(`Midas Pozisyonlar tablosundan ${result.positions.length} açık varlık kaydı okundu; ${withUnits} kayıtta adet bilgisi var.`);
      const latestFxIndex = Math.max(0, DB.calendar.length - 1);
      const positionValueTRY = result.positions.reduce((sum, position) => {
        if (!(position.units > 0) || !(position.price > 0)) return sum;
        const fx = position.currency === 'USD' ? usdTryAtIndex(latestFxIndex) : 1;
        return sum + position.units * position.price * (Number.isFinite(fx) ? fx : 1);
      }, 0);
      logMidas(`Midas canlı adet×fiyat toplamı yaklaşık ${tl(positionValueTRY)}; pozisyon kartı bunu eski emir adetleri yerine kullanacak.`);
      for (const position of result.positions.filter((row) => row.code === 'TP2')) {
        logMidas(`TP2 adet kontrolü: Midas hücresi “${position.unitsText || 'okunamadı'}” → ayrıştırılan adet ${Number.isFinite(position.units) ? fmtUnits(position.units) : 'okunamadı'}.`);
      }
      for (const position of result.positions) {
        logMidas(`${position.code} Midas alanları: adet “${position.unitsText || 'yok'}” → ${Number.isFinite(position.units) ? fmtUnits(position.units) : 'okunamadı'}; fiyat ${Number.isFinite(position.price) ? position.price : 'yok'} ${position.currency}; ort. maliyet ${Number.isFinite(position.avgCost) ? position.avgCost : 'yok'}; dağılım ${Number.isFinite(position.allocationPct) ? `${position.allocationPct}%` : 'yok'}; hücre eşleme ${position.positionAlignment || 'belirlenemedi'}.`);
        if (position.costDiagnostic) logMidas(`${position.code}: ${position.costDiagnostic}. Maliyet K/Z hesabında kullanılmadı.`);
        if (position.domCells?.length) logMidas(`${position.code} sütun tanısı: ${position.domCells.map((cell) => `${cell.header}=[${cell.raw}]`).join(' | ')}.`);
      }
    } else if (result.positionsCaptured) {
      logMidas('Midas Pozisyonlar tablosu doğrulandı; yatırım hesabında açık hisse/fon pozisyonu yok.');
    } else {
      logMidas(`Midas Pozisyonlar tablosundaki açık varlıklar okunamadı. Emir geçmişinden pozisyon türetilmeyecek. ${positionDiagnosticText(result.positionsDiagnostic)}`);
    }
    logMidas(`${result.scannedPages} sayfa tarandı; ${rows.length} satır okundu, ${valid.length} satır aktarılabilir, ${rows.length - valid.length} satır eksik bilgi içeriyor.`);
    if (result.duplicateOrdersRemoved) logMidas(`Aynı emirlerin ${result.duplicateOrdersRemoved} yinelenen satırı elendi.`);
    if (rows.length && !valid.length) {
      const missingCounts = new Map();
      for (const row of rows) for (const field of row.missing || []) {
        missingCounts.set(field, (missingCounts.get(field) || 0) + 1);
      }
      logMidas(`Eksik alan dağılımı: ${[...missingCounts].map(([field, count]) => `${field} ${count}`).join(' · ') || 'belirlenemedi'}.`);
      for (const [index, row] of rows.slice(0, 2).entries()) {
        if (row.diagnostic) logMidas(`Satır tanısı ${index + 1}: ${row.diagnostic}`);
      }
    }
    // Hangi varlık tamamen satılmış? Kayıtlı işlemler ve bu okuma birlikte sayılır. Midas'ta açık pozisyonu
    // olan varlık, işlem satırları eksik olsa da satılmış sayılmaz.
    const positionCodes = new Set((currentMidasPositions() || []).map((position) => position.code));
    const plan = previewMidasTransactions(valid);
    const cycles = transactionCycles([...allTransactions(), ...plan.added]);
    const isSold = (code) => Boolean(cycles.get(code)?.sold) && !positionCodes.has(code);
    // Satılmış varlığın kayıtlı fiyat geçmişi yeterlidir, yeniden güncellenmez.
    const fetchedAssets = Object.values(result.marketData || {})
      .filter((asset) => !(isSold(asset.code) && DB.byCode.has(asset.code)))
      .map((asset) => ({ ...asset, startDate: asset.startDate || cycles.get(asset.code)?.firstDate || '' }));
    const storedCount = addLocalMarketAssets(fetchedAssets);
    if (fetchedAssets.length) {
      for (const asset of fetchedAssets) {
        logMidas(asset.partial
          ? `${asset.code}: fiyat geçmişi güncellendi (${asset.prices.length} yeni nokta, kaynak: ${asset.source}); hesaba ait ortak havuzla eşitlendi.`
          : `${asset.code}: ${asset.startDate ? `${asset.startDate} alış tarihinden` : 'bulunabilen dönemden'} başlayan fiyat geçmişi alındı (${asset.prices.length} nokta, kaynak: ${asset.source}); hesaba ait ortak fiyat havuzuna kaydedildi.`);
      }
      if (storedCount) ctx.refresh();
    }
    for (const [code, error] of Object.entries(result.marketErrors || {})) {
      logMidas(`${code}: ${error}`);
    }
    const stillUnknown = [...new Set(valid.filter((row) => !DB.byCode.has(row.code)).map((row) => row.code))];
    if (stillUnknown.length) logMidas(`Fiyat verisi olmayan semboller: ${stillUnknown.join(', ')}. İşlemleri yine de kaydedilir.`);
    await showMidasPreview(rows, {
      scannedPages: result.scannedPages, from: result.stoppedEarly ? result.stopBefore : '', full, read,
    }, ctx, result.marketErrors || {}, () => trimSoldMarketAssets(Object.fromEntries(
      [...cycles].filter(([code]) => isSold(code)).map(([code, cycle]) => [code, cycle.lastDate]))));
  } catch (error) {
    if (refuseWrongPositions(error, null)) {
      logMidas(`HATA: ${error.message}`);
      return;
    }
    if (error.accountSummary || Object.prototype.hasOwnProperty.call(error, 'positionsCaptured') || error.positions?.length) {
      if (!accountLogged) logMidasAccount(error.accountSummary);
      saveMidasAccountSnapshot({
        capturedAt: new Date().toISOString(), summary: error.accountSummary,
        positions: error.positions, positionsCaptured: error.positionsCaptured,
        positionsDiagnostic: error.positionsDiagnostic,
      });
      if (error.positionsCaptured || error.positions?.length) {
        logMidas(`Emir satırları okunamasa da güncel Midas pozisyonları eşitlendi (${error.positions?.length || 0} varlık).`);
        ctx.refresh();
      } else {
        logMidas(`Midas Pozisyonlar tablosu bu taramada doğrulanamadı; geçmiş işlemler açık pozisyon sayılmayacak. ${positionDiagnosticText(error.positionsDiagnostic)}`);
        ctx.refresh();
      }
    }
    logMidas(`HATA: ${error.message}`);
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

async function readMidasCrypto(ctx, button) {
  button.disabled = true;
  button.textContent = 'Kripto emir geçmişi okunuyor…';
  logMidas('Midas kripto emir geçmişi taraması başlatıldı.');
  try {
    const stopBefore = midasStopBefore(true);
    if (stopBefore) logMidas(`${stopBefore} öncesindeki kripto emirleri zaten kayıtlı; okuyucu oraya gelince eski sayfaları atlayacak.`);
    const result = await requestMidasHistory([], DB.funds.filter((fund) => fund.localMarketData
      && fund.kind === 'CRYPTO' && !['USDT', 'USDC'].includes(String(fund.code).toUpperCase()))
      .map((fund) => ({ code: fund.code, source: fund.catSrc, kind: fund.kind, startDate: fund.startDate })),
    [], 600_000, { cryptoOnly: true, stopBefore });
    if (result.stoppedEarly) {
      logMidas(`${result.scannedPages} sayfa okundu, kayıtlı son kripto emirlerine ulaşılınca durdu.`);
    }
    logMidas(`Midas okuyucu sürümü: ${result.extensionVersion}.`);
    const cryptoPositionValue = (result.cryptoPositions || []).reduce((sum, position) => {
      const nativeValue = Number.isFinite(position.marketValue) ? position.marketValue
        : Number(position.units) * Number(position.price);
      if (!(nativeValue > 0)) return sum;
      const fx = position.currency === 'USD'
        ? usdTryAtIndex(Math.max(0, indexForDate(new Date().toISOString().slice(0, 10)))) : 1;
      return sum + nativeValue * (Number.isFinite(fx) ? fx : 1);
    }, 0);
    saveMidasAccountSnapshot({
      capturedAt: new Date().toISOString(),
      cryptoSummary: result.cryptoPositionsCaptured ? { totalValue: cryptoPositionValue } : null,
      cryptoPositions: result.cryptoPositions || [],
      cryptoPositionsCaptured: result.cryptoPositionsCaptured,
      cryptoPositionsDiagnostic: result.cryptoPositionsDiagnostic,
    });
    if (result.cryptoPositionsCaptured) {
      logMidas((result.cryptoPositions || []).length
        ? `Midas Kripto Pozisyonlar tablosundan ${result.cryptoPositions.length} açık varlık okundu; güncel değer ${tl(cryptoPositionValue)}.`
        : 'Midas Kripto Pozisyonlar tablosu doğrulandı; açık kripto pozisyonu yok.');
      ctx.refresh();
    } else {
      logMidas(`Midas Crypto Pozisyonlar tablosu bu taramada okunamadı; emir geçmişinden açık kripto pozisyonu türetilmeyecek. ${positionDiagnosticText(result.cryptoPositionsDiagnostic)}`);
    }
    const read = noteRead(result, 'crypto');
    if (result.ignoredStablecoinCount) {
      logMidas(`${result.ignoredStablecoinCount} USDT/USDC karşıt para birimi emri kripto varlık işlemi olarak aktarılmadı.`);
    }
    if (!result.rows.length) {
      logMidas('Kripto emir geçmişinde tamamlanmış satır bulunamadı; mevcut pozisyon tablosu eşitlendi.');
      toast('Kripto pozisyonları eşitlendi; aktarılacak tamamlanmış emir bulunamadı.');
      return;
    }
    const assets = Object.values(result.marketData || {}).map((asset) => ({
      ...asset, kind: 'CRYPTO', category: 'Kripto',
    }));
    const assetByCode = new Map(assets.map((asset) => [asset.code, asset]));
    for (const row of result.rows) {
      if (['USDT', 'USDC'].includes(String(row.code || '').toUpperCase())) continue;
      if (!row.code || !row.date || !(row.price > 0) || assetByCode.has(row.code)) continue;
      assetByCode.set(row.code, {
        code: row.code, name: row.code, kind: 'CRYPTO', category: 'Kripto',
        currency: row.currency || 'TRY', source: 'Midas emir geçmişi', partial: true,
        startDate: row.date, prices: [{ date: row.date, price: row.price }],
      });
    }
    for (const row of result.rows) {
      const asset = assetByCode.get(row.code);
      if (!asset || !row.currency || row.currency === asset.currency || !(row.price > 0)) continue;
      const rate = usdTryAtIndex(Math.max(0, indexForDate(row.date)));
      if (!(rate > 0)) continue;
      row.price = row.currency === 'TRY' ? row.price / rate : row.price * rate;
      row.currency = asset.currency;
    }
    if (await refuseBrokenRead(result.rows, read, 'crypto')) return;
    recordScanTrades(result.rows, 'crypto');
    const stored = addLocalMarketAssets([...assetByCode.values()]);
    logMidas(`${result.scannedPages} sayfa tarandı; ${result.rows.length} kripto emri okundu, ${stored} kripto fiyat geçmişi eşitlendi.`);
    for (const [code, error] of Object.entries(result.marketErrors || {})) logMidas(`${code}: ${error}`);
    const unresolvedSymbols = result.rows.filter((row) => row.missing?.includes('sembol'));
    if (unresolvedSymbols.length) {
      logMidas(`${unresolvedSymbols.length} kripto emrinde varlık sembolü okunamadı; USDT/USDC para birimi sembol olarak kullanılmadı. Ayrıntılar önizlemede.`);
    }
    await showMidasPreview(result.rows, {
      scannedPages: result.scannedPages, from: result.stoppedEarly ? result.stopBefore : '', crypto: true, read,
    }, ctx, result.marketErrors || {});
    if (stored) ctx.refresh();
  } catch (error) {
    if (Object.prototype.hasOwnProperty.call(error, 'cryptoPositionsCaptured')) {
      const positions = error.cryptoPositions || [];
      const totalValue = positions.reduce((sum, position) => sum
        + (Number(position.marketValue) || (Number(position.units) * Number(position.price) || 0)), 0);
      saveMidasAccountSnapshot({
        capturedAt: new Date().toISOString(),
        cryptoSummary: error.cryptoPositionsCaptured ? { totalValue } : null,
        cryptoPositions: positions, cryptoPositionsCaptured: error.cryptoPositionsCaptured,
        cryptoPositionsDiagnostic: error.cryptoPositionsDiagnostic,
      });
      logMidas(error.cryptoPositionsCaptured
        ? `Emir satırları okunamasa da güncel kripto pozisyonları eşitlendi (${positions.length} varlık).`
        : `Kripto Pozisyonlar tablosu bu taramada doğrulanamadı; geçmiş işlemler açık pozisyon sayılmayacak. ${positionDiagnosticText(error.cryptoPositionsDiagnostic)}`);
      ctx.refresh();
    }
    logMidas(`Kripto aktarım hatası: ${error.message}`);
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Kripto Emirlerini Oku';
  }
}

/** Midas Aktarımı bölümü: yatırım ve kripto emir geçmişini okuma düğmeleri ve aktarım yanıt geçmişi. */
export function midasSection(ctx) {
  const midasButton = h('button', {
    class: 'btn btn-primary', type: 'button',
    onclick: (event) => readMidas(ctx, event.currentTarget),
  }, 'Midas’tan İşlemleri Oku');
  const fullMidasButton = h('button', {
    class: 'btn', type: 'button', title: 'Bütün emir geçmişini baştan okur, listede eksik olan işlemleri ekler',
    onclick: (event) => readMidas(ctx, event.currentTarget, { full: true }),
  }, 'Midas’ın Tamamını Yeniden Oku');
  const cryptoMidasButton = h('button', {
    class: 'btn', type: 'button',
    onclick: (event) => readMidasCrypto(ctx, event.currentTarget),
  }, 'Kripto Emirlerini Oku');
  const copyLogButton = h('button', {
    class: 'btn', type: 'button', onclick: () => copyMidasLog(midasLogField),
  }, 'Yanıtı kopyala');
  midasLogField = h('textarea', {
    readonly: true, rows: 5, 'aria-label': 'Midas aktarım yanıt geçmişi',
    style: 'width:100%;resize:vertical;font: .8125rem var(--mono);margin-top:10px',
  }, midasActivity.length ? midasActivity.join('\n') : 'Henüz aktarım yapılmadı. Sonuçlar ve hatalar burada görünür.');
  return tonedSection('blue', '⇣', 'Midas Aktarımı',
    'Yatırım veya Kripto ekranında Emir geçmişini açıp ilgili aktarım düğmesine bas. Bekleyen ve iptal emirleri atlanır; kısmen gerçekleşen emrin gerçekleşen adedi alınır. Emir gönderilmez; işlem kayıtları bu tarayıcıda tutulur.',
    h('div', { class: 'btn-row' }, midasButton, fullMidasButton, cryptoMidasButton, copyLogButton),
    h('label', { style: 'display:block;margin-top:12px;font-weight:600' }, 'Aktarım yanıt geçmişi'),
    midasLogField);
}
