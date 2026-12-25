/* Ayarlar: hesap, bildirim, tema, yedekleme ve veri durumu. */

import {
  h, toast, confirmDialog, choiceDialog, downloadText, fmtDate, isNum, openModal,
} from '../util.js';
import { DB } from '../data.js';
import {
  settings, setSetting, exportJSON, importJSON, resetAll, addTransaction,
  allTransactions, daysSinceBackup, cashflows, dividends, bonds,
} from '../store.js';
import { sectionCard, toneCard } from './common.js';
import { THEMES, currentTheme, blueMode, applyTheme, isAtlas } from '../theme.js';
import { lastDataChecks } from '../verify.js';
import { pushStatus, enablePush, disablePush, testNotification, pushDiagnostics, permissionPath, syncPushSubscription, registeredDeviceCount } from '../push.js';
import { BOND_TAX_DECISION_UNTIL, bondTaxReminderDue, portfolioHistory, bondValueNative } from '../bonds.js';
import { exportTables, toCsv, EXPORT_CHOICES } from '../export-csv.js';
import { supabase } from '../supabase-client.js';
import { listCloudBackups, loadCloudBackup } from '../cloud-backup.js';

/**
 * Sayıyı hem Türkçe hem İngilizce yazımdan okur.
 * Virgül varsa Türkçe kabul edilir ("1.234,56"); yoksa nokta ondalık ayracıdır
 * ("1234.56"), böylece "1,234567" gibi fiyatlar da doğru okunur.
 */
function parseNumber(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return NaN;
  return Number(text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text);
}

/**
 * CSV satırlarının ayracını belirler.
 *
 * Virgül ayraç olarak KULLANILAMAZ diye varsayılamaz: Türkçe sayılarda virgül
 * ondalık ayracıdır ("1.250,5"). Bu yüzden önce noktalı virgül ve sekme aranır
 * (Excel'in Türkçe yereldeki varsayılanı noktalı virgüldür); yalnızca hiçbiri
 * yoksa virgüle düşülür.
 */
function ayracBelirle(metin) {
  if (metin.includes(';')) return ';';
  if (metin.includes('\t')) return '\t';
  return ',';
}

/** "YYYY-AA-GG" gerçekten var olan bir tarih mi? (31.02 gibi girdileri eler) */
function gecerliTarih(iso) {
  const [y, a, g] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(y, a - 1, g));
  return d.getUTCFullYear() === y && d.getUTCMonth() === a - 1 && d.getUTCDate() === g;
}

/** "kod;tarih;tür;adet;fiyat;masraf;stopaj" satırlarını işleme alır. */
function parseCSV(text) {
  const rows = [];
  const errors = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const ayrac = ayracBelirle(text);
  const bugun = new Date().toISOString().slice(0, 10);

  lines.forEach((line, i) => {
    // Başlık satırını atla.
    if (i === 0 && /kod|fon/i.test(line) && /tarih/i.test(line)) return;
    const parts = line.split(ayrac).map((s) => s.trim());
    if (parts.length < 5) { errors.push(`${i + 1}. satır: en az 5 sütun olmalı`); return; }

    const [rawCode, rawDate, rawType, rawUnits, rawPrice, rawFee, rawTax] = parts;
    const code = rawCode.toLocaleUpperCase('tr');
    if (!DB.byCode.get(code)) { errors.push(`${i + 1}. satır: ${code} bulunamadı`); return; }

    let date = rawDate;
    const dotted = rawDate.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
    if (dotted) {
      date = `${dotted[3]}-${dotted[2].padStart(2, '0')}-${dotted[1].padStart(2, '0')}`;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !gecerliTarih(date)) {
      errors.push(`${i + 1}. satır: geçersiz tarih (${rawDate})`); return;
    }
    if (date > bugun) {
      errors.push(`${i + 1}. satır: tarih gelecekte (${rawDate})`); return;
    }

    const type = /^s/i.test(rawType) ? 'SAT' : 'AL';
    const units = parseNumber(rawUnits);
    const price = parseNumber(rawPrice);
    const fee = parseNumber(rawFee || '0') || 0;
    const withholdingTax = parseNumber(rawTax || '0') || 0;
    if (!(units > 0)) { errors.push(`${i + 1}. satır: adet geçersiz (${rawUnits})`); return; }
    if (!(price > 0)) { errors.push(`${i + 1}. satır: fiyat geçersiz (${rawPrice})`); return; }
    if (!(fee >= 0)) { errors.push(`${i + 1}. satır: masraf geçersiz (${rawFee})`); return; }
    if (!(withholdingTax >= 0)) { errors.push(`${i + 1}. satır: stopaj geçersiz (${rawTax})`); return; }

    rows.push({ code, date, type, units, price, fee, withholdingTax });
  });

  return { rows, errors };
}

/**
 * Toplu işlem içe aktarma penceresi.
 *
 * İçe aktarma sonrası pencere KAPANMAZ: aksi hâlde atlanan satırların raporu
 * anında yok oluyor ve kullanıcı hangi satırların girilmediğini göremiyordu.
 */
function csvImportDialog({ onImported, onClose }) {
  const area = h('textarea', {
    rows: '10', placeholder: 'AAL;15.03.2026;AL;1250,5;3,123456;0',
    style: 'width:100%;font-family:var(--mono);font-size:.8125rem;padding:10px;'
      + 'border:1px solid var(--border);border-radius:9px;background:var(--surface);',
  });
  const result = h('div', { class: 'stack' });

  const iceAktar = () => {
    const { rows, errors } = parseCSV(area.value);
    result.replaceChildren();

    if (rows.length) {
      rows.forEach(addTransaction);
      result.append(h('div', { class: 'notice' },
        h('b', {}, `${rows.length} işlem eklendi.`),
        h('div', { style: 'margin-top:4px;font-size:.8125rem' },
          rows.slice(0, 6).map((r) => `${r.code} ${r.date} ${r.type === 'SAT' ? 'satış' : 'alış'}`)
            .join(' · ') + (rows.length > 6 ? ` · +${rows.length - 6} tane daha` : ''))));
      toast(`${rows.length} işlem eklendi`);
      onImported?.();
      area.value = '';                       // aynı satırlar iki kez eklenmesin
    }

    if (errors.length) {
      result.append(h('div', { class: 'notice warn' },
        h('b', {}, `${errors.length} satır atlandı:`),
        h('div', { style: 'margin-top:4px;font-size:.8125rem' }, errors.slice(0, 10).join(' · ')),
        errors.length > 10
          ? h('div', { style: 'margin-top:4px;font-size:.8125rem' }, `…ve ${errors.length - 10} tane daha`)
          : null));
    }

    if (!rows.length && !errors.length) {
      result.append(h('div', { class: 'notice warn' }, 'İçe aktarılacak satır bulunamadı.'));
    }
  };

  return h('div', { class: 'stack' },
    h('p', { class: 'dim', style: 'margin:0' },
      'Her satır bir işlem: fon kodu; tarih; tür (AL/SAT); adet; birim fiyat; masraf; stopaj (isteğe bağlı). '
      + 'Ayraç olarak noktalı virgül veya sekme kullan - virgül Türkçe sayılarda '
      + 'ondalık ayracı olduğu için ayraç olarak güvenli değildir. '
      + "Excel'den kopyalayıp doğrudan yapıştırabilirsin."),
    area,
    result,
    h('div', { class: 'btn-row', style: 'justify-content:flex-end' },
      h('button', { class: 'btn', type: 'button', onclick: () => onClose?.() }, 'Kapat'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: iceAktar }, 'İçe Aktar')));
}

/** Verileri Excel'de açılan CSV olarak indirme (seçilen tablo ya da hepsi tek dosyada). */
function csvExportRow() {
  const choice = h('select', { 'aria-label': 'İndirilecek veri' },
    EXPORT_CHOICES.map(([value, label]) => h('option', { value }, label)));
  const download = () => {
    const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
    const tables = exportTables({
      transactions: allTransactions(), cashflows: cashflows(), dividends: dividends(), bonds: bonds(),
      history: portfolioHistory(), bondValue: bondValueNative, today,
    });
    const key = choice.value;
    const picked = key === 'hepsi' ? Object.values(tables) : [tables[key]];
    downloadText(`analiz-${key}-${today}.csv`, toCsv(picked), 'text/csv');
    toast('CSV indirildi; Excel’de açabilirsin');
  };
  return h('div', { class: 'btn-row', style: 'margin-top:12px;align-items:center' },
    h('span', { class: 'dim' }, 'Excel için indir:'), choice,
    h('button', { class: 'btn', type: 'button', onclick: download }, '↓ CSV indir'));
}

/** Tema seçimi: önizlemeli seçenekler. Gece/gündüz ayarı yalnızca Mavi seçiliyken görünür. */
function themeCard(ctx) {
  const systemDark = () => Boolean(globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const options = h('div', { class: 'theme-options', role: 'radiogroup', 'aria-label': 'Tema' }, THEMES.map((theme) => h('button', {
    class: 'theme-option', type: 'button', role: 'radio', dataset: { theme: theme.key },
    onclick: () => {
      const before = isAtlas();
      setSetting('palette', theme.key);
      show();
      if (isAtlas() !== before) ctx.refresh(); // Atlas'ın sayfa düzeni farklıdır
    },
  },
  h('span', { class: 'theme-preview', dataset: { palette: theme.key }, 'aria-hidden': 'true' },
    h('i', { class: 'tp-hero' }), h('span', { class: 'tp-row' }, h('i'), h('i'), h('i')), h('i', { class: 'tp-card' })),
  h('span', { class: 'theme-name' }, theme.label))));
  const modeSelect = h('select', { 'aria-label': 'Mavi tema görünümü' },
    [['auto', 'Sistem ayarı'], ['light', 'Açık'], ['dark', 'Koyu']].map(([value, label]) => h('option', { value }, label)));
  modeSelect.addEventListener('change', () => { setSetting('theme', modeSelect.value); show(); });
  const modeField = h('div', { class: 'form-grid', style: 'margin-top:14px' },
    h('div', { class: 'field' }, h('label', {}, 'Görünüm'), modeSelect));

  function show() {
    applyTheme();
    const selected = currentTheme().key;
    const mode = blueMode();
    for (const option of options.children) option.setAttribute('aria-checked', String(option.dataset.theme === selected));
    options.querySelector('[data-palette="mavi"]').dataset.mode = mode === 'dark' || (mode === 'auto' && systemDark()) ? 'dark' : 'light';
    modeSelect.value = mode;
    modeField.hidden = selected !== 'mavi';
  }
  show();
  return sectionCard('Tema', 'Seçimin diğer cihazlarında da geçerli olur', options, modeField);
}

/** Sunucunun her gece aldığı yedekler: gün seçilir ve dosya olarak indirilir (cloud-backup.js). */
function cloudBackupRow() {
  const select = h('select', { 'aria-label': 'Yedek günü' });
  const button = h('button', { class: 'btn', type: 'button' }, '↓ Bu Günü İndir');
  const controls = h('div', { class: 'btn-row', style: 'margin-top:6px', hidden: true }, select, button);
  const line = h('span', { class: 'dim', style: 'font-size:.8125rem' }, 'Yedekler okunuyor…');
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      downloadText(`analiz-yedek-${select.value}.json`, await loadCloudBackup(supabase, select.value));
      toast('Yedek indirildi');
    } catch (error) {
      toast(`Yedek indirilemedi: ${error.message}`);
    } finally {
      button.disabled = false;
    }
  });
  void listCloudBackups(supabase).catch(() => null).then((days) => {
    if (!days?.length) {
      line.textContent = days ? 'İlk yedek bu gece 23:45’te alınacak.' : 'Yedekler okunamadı ya da günlük yedek henüz kurulmadı.';
      return;
    }
    line.textContent = `Son yedek ${fmtDate(days[0])}; ${days.length} günün yedeği var. Geri dönmek için indir, bilgisayarda “Yedekten Yükle” ile aç.`;
    select.append(...days.map((day) => h('option', { value: day }, fmtDate(day))));
    controls.hidden = false;
  });
  return h('div', { style: 'margin-top:14px' },
    h('strong', { style: 'display:block' }, 'Günlük otomatik yedek'), line, controls);
}

export function renderAyarlar(ctx) {
  const root = h('div', { class: 'stack' });
  const cfg = settings();

  /* ------------------------------------------------------- veri kontrolü */

  const result = lastDataChecks();
  if (result) {
    const errors = result.checks.filter((c) => c.status === 'error').length;
    const warns = result.checks.filter((c) => c.status === 'warn').length;
    const okCount = result.checks.length - errors - warns;
    const mark = { ok: '✓', warn: '!', error: '✕' };
    root.append(toneCard({
      tone: errors ? 'red' : warns ? 'amber' : 'green', icon: errors ? '✕' : warns ? '!' : '✓', title: 'Veri Kontrolü',
      sub: `Son kontrol ${new Date(result.at).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' })} · ↻ Yenile’ye basınca tekrar çalışır`,
      figure: `${okCount}/${result.checks.length}`,
      figureSub: errors ? `${errors} hata${warns ? `, ${warns} uyarı` : ''}` : warns ? `${warns} uyarı` : 'hepsi doğru',
    }, h('ul', { class: 'check-list' }, result.checks.map((c) => h('li', {},
      h('span', { class: `ck ck-${c.status}` }, mark[c.status]),
      h('div', {}, h('strong', {}, c.title), h('small', {}, c.detail)))))));
  } else {
    root.append(sectionCard('Veri Kontrolü', 'Midas taraması olmadan kontrol yapılamaz; PC’de Midas’ı tara.'));
  }

  /* --------------------------------------------------------------- hesap */

  // Günlük bildirimin gideceği cihaz sayısı (bu hesaba kayıtlı aboneler).
  const deviceLine = h('span', { class: 'dim', style: 'display:block;font-size:.8125rem' }, 'Bildirim için kayıtlı cihaz: …');
  void registeredDeviceCount().then((count) => {
    deviceLine.textContent = `Bildirim için kayıtlı cihaz: ${count ?? '—'}`;
  }).catch(() => { deviceLine.textContent = 'Bildirim için kayıtlı cihaz: —'; });
  root.append(sectionCard('Hesap ve eşitleme',
    'Supabase hesabı bu tarayıcıda açık kalır. Telefonun Google hesabı otomatik kullanılmaz.',
    h('div', { class: 'btn-row', style: 'align-items:center;justify-content:space-between' },
      h('div', {},
        h('span', { class: 'dim', style: 'display:block' }, `Giriş yapılan hesap: ${ctx.accountEmail || '—'}`),
        deviceLine),
      h('button', {
        class: 'btn', type: 'button',
        onclick: ctx.changeAccount,
      }, 'Çıkış yap / Hesap değiştir'))));

  /* ------------------------------------------------------------- bildirim */

  const pushText = h('p', { class: 'dim', style: 'margin:0' }, 'Durum kontrol ediliyor…');
  const pushButtons = h('div', { class: 'btn-row' });
  const pushDiag = h('p', { class: 'dim', style: 'margin:0;font-size:.75rem' }, `Tanı: ${pushDiagnostics()}`);
  const showPush = async () => {
    const status = await pushStatus().catch(() => 'unsupported');
    // Bu cihazın aboneliği hesaba yeniden yazılır; kayıtlı cihaz sayısı gösterilir.
    const devices = await syncPushSubscription().catch((error) => {
      pushDiag.textContent = `Tanı: ${pushDiagnostics()} · hata: ${error.message || error}`;
      return null;
    });
    if (devices !== null) deviceLine.textContent = `Bildirim için kayıtlı cihaz: ${devices}`;
    pushButtons.replaceChildren();
    const button = (label, primary, action) => h('button', {
      class: `btn${primary ? ' btn-primary' : ''}`, type: 'button',
      onclick: async (event) => {
        event.currentTarget.disabled = true;
        try { await action(); } catch (error) {
          toast(error.message || 'Bildirim ayarlanamadı');
          pushDiag.textContent = `Tanı: ${pushDiagnostics()} · hata: ${error.message || error}`;
        }
        await showPush();
      },
    }, label);
    pushText.textContent = {
      'needs-home-screen': 'Site şu an Safari sayfası olarak açık; iPhone bildirime yalnızca ana ekran uygulamasında izin verir. '
        + 'Ana ekrandaki Analiz simgesini sil → Safari’de siteyi aç → Paylaş → Ana Ekrana Ekle → “Web Uygulaması olarak aç” açık olsun → Ekle. Sonra yeni simgeden aç.',
      unsupported: 'Bu cihaz bildirimleri desteklemiyor. iPhone’da iOS 16.4 veya üstü gerekir (Ayarlar → Genel → Yazılım Güncelleme).',
      denied: `Bildirim izni reddedilmiş. İzni şuradan aç: ${permissionPath()}.`,
      on: 'Açık · her işlem günü (Pzt–Cum) 18:00’de “Portföy bugün 🟢 +%… / 🔴 −%…” bildirimi gelir.',
      off: 'Kapalı · açınca izin sorulur.',
    }[status];
    if (status === 'off') pushButtons.append(button('Bildirimleri aç', true, async () => {
      await enablePush();
      toast('Günlük bildirim açıldı');
    }));
    if (status === 'on') pushButtons.append(
      button('Deneme bildirimi gönder', true, testNotification),
      button('Bildirimleri kapat', false, async () => { await disablePush(); toast('Bildirim kapatıldı'); }));
  };
  root.append(sectionCard('Günlük Bildirim (18:00)',
    'Telefonuna her işlem günü portföyün günlük değişimi gelir', pushText, pushButtons, pushDiag));
  void showPush();

  /* ---------------------------------------------------------------------- görünüm */

  root.append(themeCard(ctx));

  /* ------------------------------------------------------------------------ vergi */

  const istanbulToday = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  const bondTaxInput = h('input', {
    type: 'number', min: '0', max: '100', step: '0.5', inputmode: 'decimal',
    value: String(Number(cfg.bondCouponTaxPct) || 0), 'aria-label': 'TL tahvil kupon stopajı (%)',
  });
  bondTaxInput.addEventListener('change', () => {
    const value = Number(String(bondTaxInput.value).replace(',', '.'));
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      bondTaxInput.value = String(Number(settings().bondCouponTaxPct) || 0);
      toast('0 ile 100 arasında bir oran gir');
      return;
    }
    // Oranı güncellemek Ocak hatırlatmasını da kapatır (kullanıcı kararı kontrol etmiş sayılır).
    if (bondTaxReminderDue(istanbulToday)) setSetting('bondTaxReminderDone', BOND_TAX_DECISION_UNTIL);
    setSetting('bondCouponTaxPct', value);
    toast(`TL tahvil kupon stopajı %${value.toLocaleString('tr-TR')} olarak kaydedildi`);
  });
  root.append(sectionCard('Vergi', 'Tahvil kuponlarının değer ve getiri hesabında kullanılır',
    bondTaxReminderDue(istanbulToday)
      ? h('div', { class: 'notice warn', style: 'margin-bottom:12px' },
        `%0 stopaj kararı ${fmtDate(BOND_TAX_DECISION_UNTIL)} tarihinde sona erdi; uzatıldıysa 0 bırakıp kaydet, değiştiyse yeni oranı yaz.`)
      : null,
    h('div', { class: 'form-grid' },
      h('div', { class: 'field' }, h('label', {}, 'TL tahvil/bono kupon stopajı (%)'), bondTaxInput,
        h('div', { class: 'hint' },
          `Bireysel yatırımcıda TL devlet tahvili kuponunda stopaj ${fmtDate(BOND_TAX_DECISION_UNTIL)} tarihine kadar %0. `
          + 'Buraya yazdığın oran o tarihten sonra ödenecek kuponlara uygulanır; karar uzatılırsa 0 bırak. '
          + 'Dekontunu eklediğin kuponda hesaba geçen net tutar kullanılır. Eurobond kuponunda stopaj kesilmez, beyan edilir.')))));

  /* -------------------------------------------------------------------- yedekleme */

  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const text = await file.text();
    fileInput.value = ''; // vazgeçilirse aynı dosya yeniden seçilebilsin
    const mode = await choiceDialog('Yedeği içe aktar',
      '“Üzerine yaz”: şu anki kayıtların yerine yedektekiler geçer. “Birleştir”: yedekteki alım '
      + 'satımlardan sende olmayanlar eklenir; nakit, temettü ve tahvil kayıtların değişmez.',
      [{ key: 'merge', label: 'Birleştir' }, { key: 'replace', label: 'Üzerine yaz', tone: 'primary' }]);
    if (!mode) return;
    try {
      const count = importJSON(text, mode);
      toast(mode === 'replace' ? `Yedek geri yüklendi: ${count} işlem`
        : count ? `${count} yeni işlem eklendi` : 'Yeni işlem yok; yedektekiler zaten kayıtlı');
      ctx.refresh();
    } catch (err) {
      toast(`İçe aktarılamadı: ${err.message}`);
    }
  });

  const gecenGun = daysSinceBackup();
  const islemSayisi = allTransactions().length;
  const yedekUyarisi = islemSayisi > 0 && (gecenGun === null || gecenGun > 30)
    ? h('div', { class: 'notice warn', style: 'margin-bottom:12px' },
      gecenGun === null
        ? `${islemSayisi} işlem girdin ama henüz hiç yedek almadın. Tarayıcı verilerini `
          + 'temizlersen hepsi kaybolur.'
        : `Son yedeğin ${gecenGun} gün önce alınmış. O tarihten sonra girdiğin işlemler `
          + 'yedekte yok.')
    : (gecenGun !== null
      ? h('p', { class: 'dim', style: 'margin:0 0 10px;font-size:.8125rem' },
        gecenGun === 0 ? 'Son yedek: bugün.' : `Son yedek: ${gecenGun} gün önce.`)
      : null);

  root.append(sectionCard('Yedekleme',
    'Midas aktarımları bu tarayıcıda kalır; oturum açılmış portföy Supabase ile eşitlenir.',
    yedekUyarisi,
    h('p', { class: 'dim', style: 'margin:0 0 12px;font-size:.8125rem' },
      'Yedek dosyası normal işlemlerle Midas aktarımlarını birlikte içerir; başka bir cihazda '
      + 'içe aktararak portföyünü taşıyabilirsin. '
      + 'Aile bireyleri kendi cihazlarında kendi verilerini tutar; istersen yedeği paylaşarak '
      + 'aynı portföyü herkesin görmesini sağlayabilirsin.'),
    h('div', { class: 'btn-row' },
      h('button', {
        class: 'btn btn-primary', type: 'button',
        onclick: () => {
          downloadText(`tefas-portfoy-${new Date().toISOString().slice(0, 10)}.json`, exportJSON());
          toast('Yedek indirildi');
        },
      }, '↓ Yedeği İndir'),
      h('button', { class: 'btn', type: 'button', onclick: () => fileInput.click() },
        '↑ Yedekten Yükle'),
      h('button', {
        class: 'btn', type: 'button',
        onclick: () => {
          let close;
          close = openModal('Toplu İşlem İçe Aktar', csvImportDialog({
            onImported: () => ctx.refresh(),
            onClose: () => close?.(),
          }));
        },
      }, 'Excel/CSV\'den Ekle'),
      fileInput),
    cloudBackupRow(),
    csvExportRow()));

  /* ----------------------------------------------------------------- veri durumu */

  const meta = DB.meta || {};
  root.append(sectionCard('Veri Durumu', null,
    h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {},
      h('tr', {}, h('td', {}, 'Son fiyat günü'), h('td', {}, fmtDate(meta.lastDataDate))),
      h('tr', {}, h('td', {}, 'Veri başlangıcı'), h('td', {}, fmtDate(meta.firstDataDate))),
      h('tr', {}, h('td', {}, 'Kapsanan fon sayısı'), h('td', {},
        isNum(meta.fundCount) ? String(meta.fundCount) : String(DB.funds.length))),
      h('tr', {}, h('td', {}, 'İşlem günü sayısı'), h('td', {}, String(meta.days ?? '—'))),
      h('tr', {}, h('td', {}, 'Kıyaslama serileri'), h('td', {},
        (meta.benchmarks || []).join(', ') || '—')),
      h('tr', {}, h('td', {}, 'Veri üretim zamanı'), h('td', {},
        meta.built ? new Date(meta.built).toLocaleString('tr-TR') : '—')))))));

  /* -------------------------------------------------------------------- sıfırlama */

  root.append(sectionCard('Tehlikeli Bölge', null,
    h('div', { class: 'btn-row' },
      h('button', {
        class: 'btn btn-danger', type: 'button',
        onclick: async () => {
          const ok = await confirmDialog('Her şeyi sil',
            'Bütün kayıtların (işlemler, nakit, temettü, tahvil, günlük değerler, son Midas taraması) bu hesaptan ve '
            + 'bütün cihazlarından kalıcı olarak silinecek. Önce yedek almanı öneririm.',
            { danger: true, okLabel: 'Hepsini sil' });
          if (ok) { resetAll(); toast('Tüm veriler silindi'); ctx.refresh(); }
        },
      }, 'Tüm Verileri Sil'))));

  return root;
}
