/* Uygulama çatısı: veri yükleme, sekme yönlendirme, tema ve Supabase eşitlemesi. */

import { $, h, fmtDate, toast } from './util.js';
import { loadCore, loadHistories, refreshData, DB, cleanupLocalMarketAssets, ensureFullFunds } from './data.js';
import { analyze } from './portfolio.js';
import {
  transactions, accountTrades,
  setSetting, subscribe, getState, adoptCloudState, getMidasAccountSnapshot,
  saveMidasLiveQuotes, ensureMidasPositionsSynced, ensureMidasTxSynced, cleanupStoredData, allTransactions, trackingStart, fillValueGaps,
} from './store.js';
import { requestMidasLiveQuotes, requestServerLiveQuotes } from './midas-import.js';
import { holidayName, previousTradingDay } from './holidays.js';
import { createFormGuard } from './form-guard.js';
import { forgetScreens } from './screen-memory.js';
import { lastDataChecks } from './verify.js';
import { syncPushSubscription, initPushButton } from './push.js';
import { needsIntradayQuote } from './asset-groups.js';
import { supabase } from './supabase-client.js';
import { applyTheme, isAtlas } from './theme.js';
import { renderPanel } from './views/panel.js';
import { renderDagilim } from './views/dagilim.js';
import { renderKiyaslama } from './views/kiyaslama.js';
import { renderRisk } from './views/risk.js';
import { renderIslemler } from './views/islemler.js';
import { renderFonlar, showFundDetail } from './views/fonlar.js';
import { renderAyarlar } from './views/ayarlar.js';
import { renderRapor, loadReportPrices } from './views/rapor.js';
import { arrangeAtlas } from './views/atlas.js';

const VIEWS = {
  panel: { render: renderPanel, needsAnalysis: true },
  dagilim: { render: renderDagilim, needsAnalysis: true },
  kiyaslama: { render: renderKiyaslama, needsAnalysis: true },
  risk: { render: renderRisk, needsAnalysis: true },
  islemler: { render: renderIslemler, needsAnalysis: false },
  fonlar: { render: renderFonlar, needsAnalysis: true, needsFullFunds: true },
  rapor: { render: renderRapor, needsAnalysis: false, prepare: () => loadReportPrices() },
  ayarlar: { render: renderAyarlar, needsAnalysis: false },
};

const app = $('#app');
let currentView = 'panel';
let prefillCode = null;
let drawnPrefill = null;
let rendering = false;
let lastDraw = 0;
let redrawWaiting = false;
const formGuard = createFormGuard(app);
let sessionUser = null;
let cloudReady = false;
let applyingCloudState = false;
let lastCloudUpdatedAt = null;
let saveTimer = null;
let pollTimer = null;
let saveQueue = Promise.resolve();
let startingSession = null;
let intradayQuoteTimer = null;
let intradayQuoteBusy = false;

/* ---------------------------------------------------------------- eşitleme */

function showAuthStyles() {
  if (document.getElementById('authStyles')) return;
  const style = document.createElement('style');
  style.id = 'authStyles';
  style.textContent = `
    .auth-shell { min-height: 72vh; display:grid; place-items:center; padding:24px 12px; }
    .auth-card { width:min(440px,100%); padding:24px; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius); box-shadow:var(--shadow); }
    .auth-card h1 { font-size:1.25rem; margin-bottom:6px; }
    .auth-card p { color:var(--text-dim); margin:0 0 18px; }
    .auth-form { display:grid; gap:12px; }
    .auth-form label { display:grid; gap:5px; font-size:.8125rem; color:var(--text-dim); font-weight:600; }
    .auth-form input { width:100%; min-height:42px; }
    .auth-error { color:var(--down); background:var(--down-soft); border-radius:8px; padding:9px 11px; font-size:.8125rem; }
    .auth-note { margin-top:14px!important; font-size:.75rem; }
    .auth-sync { font-size:.75rem; color:var(--text-dim); white-space:nowrap; }
    .quote-time { font-size:.75rem; color:var(--text-dim); white-space:nowrap; font-variant-numeric:tabular-nums; }
    @media(max-width:640px) { .auth-card { padding:19px; } .auth-sync { display:none; } }
  `;
  document.head.append(style);
}

function showLogin(message = '') {
  clearInterval(pollTimer);
  clearInterval(intradayQuoteTimer);
  clearTimeout(saveTimer);
  pollTimer = null;
  intradayQuoteTimer = null;
  saveTimer = null;
  cloudReady = false;
  sessionUser = null;
  const topbar = document.querySelector('.topbar');
  const sidebar = document.querySelector('.sidebar');
  const footer = document.querySelector('.footer');
  if (topbar) topbar.hidden = true;
  if (sidebar) sidebar.hidden = true;
  if (footer) footer.hidden = true;
  showAuthStyles();
  app.className = 'app auth-shell';
  app.innerHTML = `
    <section class="auth-card">
      <h1>Portföy hesabına giriş</h1>
      <p>PC ve telefondaki portföy kayıtlarını eşitlemek için Supabase hesabınla giriş yap.</p>
      <form class="auth-form" id="loginForm">
        <label>E-posta<input id="loginEmail" type="email" autocomplete="username" required></label>
        <label>Parola<input id="loginPassword" type="password" autocomplete="current-password" required></label>
        ${message ? '<div class="auth-error" id="loginError"></div>' : '<div class="auth-error" id="loginError" hidden></div>'}
        <button class="btn btn-primary" id="loginButton" type="submit">Giriş yap</button>
      </form>
      <p class="auth-note">İlk eşitlemeyi, kayıtlarının bulunduğu PC’de yap. Böylece mevcut portföyün buluta aktarılır. Hesap açma kapalıdır; bu ekrandan yeni hesap oluşturulamaz.</p>
    </section>`;
  const err = $('#loginError');
  if (message && err) err.textContent = message;
  $('#loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('#loginButton');
    const email = $('#loginEmail').value.trim();
    const password = $('#loginPassword').value;
    button.disabled = true;
    button.textContent = 'Giriş yapılıyor…';
    err.hidden = true;
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (data.user) await startAuthenticatedSession(data.user);
    } catch (error) {
      err.textContent = friendlyAuthError(error);
      err.hidden = false;
      button.disabled = false;
      button.textContent = 'Giriş yap';
    }
  });
}

async function signOutFromAccount() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    await enqueueCloudSave();
  }
  const { error } = await supabase.auth.signOut();
  if (error) toast(`Çıkış yapılamadı: ${error.message}`);
  else showLogin();
}

function friendlyAuthError(error) {
  const message = String(error?.message || error || 'Bilinmeyen hata');
  if (/invalid login credentials/i.test(message)) return 'E-posta veya parola doğru değil.';
  if (/email not confirmed/i.test(message)) return 'E-posta hesabı henüz doğrulanmamış. Supabase Authentication > Users bölümünü kontrol et.';
  if (/fetch|network|failed to reach/i.test(message)) return 'Supabase bağlantısı kurulamadı. İnternet bağlantını kontrol et.';
  return `Giriş/eşitleme hatası: ${message}`;
}

function showMainUI(user) {
  app.className = 'app';
  const topbar = document.querySelector('.topbar');
  const sidebar = document.querySelector('.sidebar');
  const footer = document.querySelector('.footer');
  if (topbar) topbar.hidden = false;
  if (sidebar) sidebar.hidden = false;
  if (footer) footer.hidden = false;

  let status = $('#cloudStatus');
  if (!status) {
    status = document.createElement('span');
    status.id = 'cloudStatus';
    status.className = 'auth-sync';
    $('.topbar-actions')?.prepend(status);
  }
  // E-posta ekranda kısaltılır (ekran paylaşımında ya da ekran görüntüsünde tamamı görünmesin).
  const masked = String(user.email || '').replace(/^(.{1,2})[^@]*(@.+)$/, '$1•••$2');
  status.textContent = `Bulut · ${masked || 'Giriş yapıldı'}`;
  status.title = 'Portföy kayıtları Supabase hesabınla eşitleniyor';

  let quoteTime = $('#quoteTime');
  if (!quoteTime) {
    quoteTime = document.createElement('span');
    quoteTime.id = 'quoteTime';
    quoteTime.className = 'quote-time';
    quoteTime.setAttribute('aria-label', 'Son kotasyon zamanı');
    $('.topbar-actions')?.prepend(quoteTime);
  }
  updateQuoteTimestamp();

  let signOut = $('#signOutBtn');
  if (!signOut) {
    signOut = document.createElement('button');
    signOut.id = 'signOutBtn';
    signOut.className = 'icon-btn';
    signOut.type = 'button';
    signOut.textContent = '⇥';
    signOut.title = 'Hesaptan çıkış yap';
    signOut.setAttribute('aria-label', 'Hesaptan çıkış yap');
    $('.topbar-actions')?.prepend(signOut);
    signOut.addEventListener('click', signOutFromAccount);
  }
  $('.topbar-actions')?.prepend(quoteTime);
}

function hasLocalPortfolio(state) {
  return Array.isArray(state?.tx) && state.tx.length > 0;
}

async function readCloudState(userId) {
  const { data, error } = await supabase
    .from('portfolio_state')
    .select('state_json, updated_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** Buluttaki kaydın yalnızca saati: değişmediyse bütün portföy yeniden indirilmez. */
async function readCloudStamp(userId) {
  const { data, error } = await supabase
    .from('portfolio_state')
    .select('updated_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return data?.updated_at || null;
}

/**
 * Durumu buluta yazar. expectedUpdatedAt verilirse yalnızca buluttaki sürüm hâlâ oysa yazılır: arada başka
 * bir cihaz yazdıysa false döner ve çağıran önce onun kayıtlarını birleştirip yeniden dener.
 */
async function writeCloudState(snapshot, expectedUpdatedAt = null) {
  if (!sessionUser) return false;
  const row = { state_json: snapshot, updated_at: new Date().toISOString() };
  const query = expectedUpdatedAt
    ? supabase.from('portfolio_state').update(row).eq('user_id', sessionUser.id).eq('updated_at', expectedUpdatedAt)
    : supabase.from('portfolio_state').upsert({ user_id: sessionUser.id, ...row }, { onConflict: 'user_id' });
  const { data, error } = await query.select('updated_at');
  if (error) throw error;
  if (!data?.length) return false;
  lastCloudUpdatedAt = data[0].updated_at;
  return true;
}

/**
 * Buluttaki durumu bu cihazdakiyle kayıt kayıt birleştirir (bkz. sync-merge.js). Bu cihazda buluttakinden
 * yeni bilgi kaldıysa true döner: birleşik durum buluta yazılmalı.
 */
function applyCloudState(remoteState) {
  applyingCloudState = true;
  try {
    return adoptCloudState(remoteState);
  } finally {
    applyingCloudState = false;
  }
}

async function enqueueCloudSave() {
  if (!sessionUser || !cloudReady || applyingCloudState) return;
  let adopted = false;
  // Bir başarısız ağ yazımı sıradaki eşitlemeleri kilitlemesin.
  saveQueue = saveQueue.catch(() => {}).then(async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let stamp = await readCloudStamp(sessionUser.id);
      if (stamp && stamp !== lastCloudUpdatedAt) {
        // Başka bir cihaz bu arada yazdı: önce onun kayıtları bu cihazdakilerle birleştirilir, sonra yazılır.
        const remote = await readCloudState(sessionUser.id);
        if (remote) {
          stamp = remote.updated_at;
          lastCloudUpdatedAt = stamp;
          applyCloudState(remote.state_json);
          adopted = true;
        }
      }
      if (await writeCloudState(JSON.parse(JSON.stringify(getState())), stamp)) return;
    }
    throw new Error('Bulut durumu art arda değişti; sonraki kayıtta yeniden denenecek.');
  });
  try {
    await saveQueue;
    // Başka cihazdan gelen kayıt eklendiyse ekran yenilenir.
    if (adopted) await renderInBackground();
  } catch (error) {
    console.error('Bulut eşitleme hatası', error);
    toast('Cihaza kaydedildi; buluta eşitlenemedi. İnterneti kontrol et.');
  }
}

function scheduleCloudSave() {
  if (!sessionUser || !cloudReady || applyingCloudState) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    enqueueCloudSave();
  }, 700);
}

async function pullCloudChanges() {
  if (!sessionUser || !cloudReady || document.visibilityState === 'hidden' || saveTimer) return;
  // Form doluyken ertelenen çizim, form boşalınca yapılır.
  if (redrawWaiting) await renderInBackground({ preserveScroll: true });
  try {
    const stamp = await readCloudStamp(sessionUser.id);
    if (!stamp || stamp === lastCloudUpdatedAt) return;
    const remote = await readCloudState(sessionUser.id);
    if (!remote) return;
    if (remote.updated_at && remote.updated_at !== lastCloudUpdatedAt) {
      lastCloudUpdatedAt = remote.updated_at;
      // Bu cihazda buluttakinden yeni kayıt kaldıysa (ör. eski bir yazım onu silmişse) geri yazılır.
      if (applyCloudState(remote.state_json)) scheduleCloudSave();
      await renderInBackground();
    }
  } catch (error) {
    console.warn('Bulut verisi kontrol edilemedi', error);
  }
}

/** Gereksiz tarayıcı/hesap verisini temizler; hata olsa da açılışı engellemez. */
function runStorageCleanup() {
  try {
    const { phantomFills, staleQuotes } = cleanupStoredData();
    const snapshot = getMidasAccountSnapshot() || {};
    const keepCodes = [
      ...(snapshot.positions || []), ...(snapshot.cryptoPositions || []), ...allTransactions(),
      // Telefonda Midas işlemleri yalnızca hesaptaki kopyadadır; satılmış varlığın fiyatları silinmesin.
      ...(getState().midasTxCloud || []),
    ].map((row) => row?.code).filter(Boolean);
    const assets = cleanupLocalMarketAssets(keepCodes);
    if (phantomFills || staleQuotes || assets) {
      console.info(`Depolama temizliği: ${phantomFills} hatalı Midas kaydı, ${assets} gereksiz fiyat geçmişi, ${staleQuotes} eski canlı fiyat silindi.`);
    }
  } catch (error) {
    console.warn('Depolama temizliği yapılamadı', error);
  }
}

async function startAuthenticatedSession(user) {
  if (cloudReady && sessionUser?.id === user.id) return;
  if (startingSession) return startingSession;
  startingSession = (async () => {
    sessionUser = user;
    showMainUI(user);
    app.replaceChildren(h('div', { class: 'loading' },
      h('div', { class: 'spinner' }), h('p', {}, 'Portföy bulutla eşitleniyor…')));
    try {
      const remote = await readCloudState(user.id);
      let localNewer = false;
      if (remote) {
        lastCloudUpdatedAt = remote.updated_at;
        localNewer = applyCloudState(remote.state_json);
      } else if (hasLocalPortfolio(getState())) {
        // İlk giriş kayıtların bulunduğu PC'den yapılır; mevcut işlemler ilk kez buluta taşınır.
        await writeCloudState(JSON.parse(JSON.stringify(getState())));
      } else {
        throw new Error('Bulutta henüz portföy kaydı yok. İlk eşitlemeyi, işlemlerinin bulunduğu PC’de yap.');
      }

      cloudReady = true;
      // Bu cihazda buluttakinden yeni kayıt kaldıysa buluta yazılır.
      if (localNewer) scheduleCloudSave();
      // Site açılmayan günlerin değeri sunucuda kaydedilir; eksik günler buradan doldurulur.
      await fillServerValueGaps(user.id);
      // Günlük bildirim için son Midas adetleri hesaba yüklenir.
      ensureMidasPositionsSynced();
      // Temettü Takvimi'nin ETF maliyetleri için Midas işlemlerinin sade kopyası hesaba yazılır.
      ensureMidasTxSynced();
      void syncPushSubscription().catch(() => {});
      await loadCore();
      // Yayımlanmış veri yüklendikten sonra: kopya ve gereksiz kayıtlar silinir.
      runStorageCleanup();
      updateDataStatus();
      navigate(VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'panel');
      clearInterval(pollTimer);
      pollTimer = setInterval(pullCloudChanges, 15000);
      window.addEventListener('focus', pullCloudChanges);
      document.addEventListener('visibilitychange', pullCloudChanges);
      clearInterval(intradayQuoteTimer);
      void refreshIntradayQuotes();
      intradayQuoteTimer = setInterval(refreshIntradayQuotes, 60_000);
    } catch (error) {
      console.error(error);
      cloudReady = false;
      showLogin(friendlyAuthError(error));
    }
  })().finally(() => { startingSession = null; });
  return startingSession;
}

async function fillServerValueGaps(userId) {
  try {
    const start = trackingStart();
    let query = supabase.from('portfolio_value_history').select('date,value').eq('user_id', userId);
    if (start) query = query.gte('date', start);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) return;
    const added = fillValueGaps(data, todayInIstanbul());
    if (added) console.info(`Sunucu kaydından ${added} eksik gün dolduruldu.`);
  } catch { /* tablo yoksa ya da çevrimdışıysa site kendi kayıtlarıyla devam eder */ }
}

function installAuthListener() {
  supabase.auth.onAuthStateChange((event, session) => {
    // Auth callback içinden Supabase sorgusu başlatmamak için işi sonraki kuyruğa bırak.
    queueMicrotask(() => {
      if (session?.user) startAuthenticatedSession(session.user);
      else if (event === 'SIGNED_OUT') showLogin();
    });
  });
}

/* ------------------------------------------------------------------ veri tazeliği */

function istanbulNow() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    date,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    weekday: new Date(`${date}T00:00:00`).getDay(),
  };
}

function stalenessNotice() {
  const last = DB.meta.lastDataDate;
  if (!last) return null;
  const { date, minutes, weekday } = istanbulNow();
  if (last >= date) return null;
  const isWeekday = weekday >= 1 && weekday <= 5;
  if (!isWeekday || minutes < 10 * 60) return null;
  const holiday = holidayName(date);
  if (holiday) {
    return h('div', { class: 'notice no-print', style: 'margin-bottom:14px' },
      h('b', {}, `Bugün resmî tatil (${holiday}). `),
      `TEFAS tatillerde fiyat yayımlamaz; gösterilen değerler ${fmtDate(last)} kapanışına ait. `
      + 'İlk iş günü sabahı fiyatlar kendiliğinden güncellenir.');
  }
  return h('div', { class: 'notice warn no-print', style: 'margin-bottom:14px' },
    h('b', {}, 'Bugünün fiyatları henüz yansımadı. '),
    `Gösterilen değerler ${fmtDate(last)} kapanışına ait. `,
    'TEFAS resmî tatillerde fiyat yayımlamaz; tatil değilse otomatik güncelleme '
    + 'gecikmiş olabilir, genelde kısa sürede düzelir.');
}

function updateDataStatus() {
  const status = $('#dataStatus');
  if (!status) return;
  status.textContent = `Veri: TEFAS · son fiyat günü ${fmtDate(DB.meta.lastDataDate)} · `
    + `${DB.meta.fundCount ?? DB.funds.length} fon kapsanıyor`;
  const disclaimer = document.querySelector('.disclaimer');
  if (disclaimer) disclaimer.textContent = 'Bu araç kişisel takip amaçlıdır, yatırım tavsiyesi değildir. Fiyat verileri TEFAS ve açık piyasa kaynaklarından alınır. Portföy işlemleri Supabase hesabınla eşitlenir; erişim kullanıcı hesabı ve veritabanı kurallarıyla sınırlandırılır.';
}

function updateQuoteTimestamp() {
  const label = $('#quoteTime');
  if (!label) return;
  const snapshot = getMidasAccountSnapshot();
  const activeCodes = new Set([
    ...(snapshot?.positions || []), ...(snapshot?.cryptoPositions || []),
  ].map((position) => String(position.code || '').toUpperCase()));
  const quoteTimes = Object.entries(snapshot?.liveQuotes || {})
    .filter(([code]) => !activeCodes.size || activeCodes.has(String(code).toUpperCase()))
    .map(([, quote]) => Number(quote?.timestamp))
    .filter((timestamp) => Number.isFinite(timestamp) && timestamp > 0);
  const timestamp = quoteTimes.length ? Math.max(...quoteTimes) : Date.parse(snapshot?.capturedAt || '');
  const fmt = (value) => new Intl.DateTimeFormat('tr-TR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(value));
  // Etiket fiyatların en son güncellendiği (eklenti/sunucudan çekildiği) saati gösterir.
  // Piyasa kapalıyken fiyatın kendisi kapanışta kalır; bu bilgi üzerine gelince görünür.
  const checkedAt = Date.parse(snapshot?.liveQuotesCapturedAt || '');
  const shown = quoteTimes.length && Number.isFinite(checkedAt) ? Math.max(timestamp, checkedAt) : timestamp;
  label.textContent = Number.isFinite(shown) ? `${quoteTimes.length ? 'Fiyat' : 'Midas'} ${fmt(shown)}` : '—';
  const stale = Number.isFinite(shown) && Date.now() - shown > 15 * 60 * 1000;
  label.classList.toggle('is-stale', stale);
  label.title = quoteTimes.length
    ? `Fiyatlar en son ${fmt(shown)} itibarıyla güncellendi. Son işlem fiyatının saati: ${fmt(timestamp)}`
      + (shown - timestamp > 30 * 60 * 1000 ? ' (piyasa kapalı, kapanış fiyatı)' : '')
      + (stale ? ' · fiyatlar bir süredir güncellenemedi; Yenile ile tekrar dene' : '')
    : 'Son Midas taramasının tarih ve saati';
}

async function refreshIntradayQuotes() {
  if (intradayQuoteBusy || document.visibilityState === 'hidden') return;
  const snapshot = getMidasAccountSnapshot();
  // Bugün satılan da istenir: kazancı, satıştan önceki gibi borsanın resmî önceki kapanışıyla hesaplanır.
  const positions = [...(snapshot?.positions || []),
    ...accountTrades().filter((tx) => String(tx.date || '').slice(0, 10) === todayInIstanbul())];
  const codes = [...new Set(positions.filter(needsIntradayQuote)
    .map((position) => position.code).filter(Boolean))].slice(0, 40);
  const cryptoCodes = snapshot?.cryptoPositionsSource === 'midas-visible-v1'
    && snapshot.cryptoPositionsCaptured === true
    ? [...new Set((snapshot.cryptoPositions || []).map((position) => String(position.code || '').toUpperCase())
      .filter((code) => code && !['USDT', 'USDC'].includes(code)))].slice(0, 20) : [];
  if (!codes.length && !cryptoCodes.length) return;
  intradayQuoteBusy = true;
  try {
    // Önce bilgisayardaki Midas eklentisi; telefonda eklenti olmadığı için doğrudan sunucu (live-quotes).
    let received = {};
    if (!/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)) {
      received = await requestMidasLiveQuotes(codes, 20_000, cryptoCodes).catch(() => ({}));
    }
    if (!Object.keys(received).length) {
      received = await requestServerLiveQuotes(codes, cryptoCodes).catch((error) => {
        console.warn(error);
        return {};
      });
    }
    if (Object.keys(received).length && saveMidasLiveQuotes(received)) {
      updateQuoteTimestamp();
      await renderInBackground({ preserveScroll: true });
      return true;
    }
  } catch {
    // Keep the last site prices when live quotes are unavailable.
  } finally {
    intradayQuoteBusy = false;
  }
  return false;
}

/* ------------------------------------------------------------------ yenileme */

async function refresh() {
  const btn = $('#refreshBtn');
  if (btn.disabled) return;
  btn.disabled = true;
  btn.classList.add('spinning');
  try {
    const { oncekiGun, yeniGun } = await refreshData();
    updateDataStatus();
    await render({ runChecks: true });
    // Yenile canlı hisse / ETF / kripto fiyatlarını da çeker (telefonda sunucudan)
    const gotQuotes = await refreshIntradayQuotes();
    if (gotQuotes && currentView !== 'panel') await renderInBackground({ preserveScroll: true, runChecks: true });
    // Taze veriyle panel yeniden çizildi; veri kontrolü de yeniden çalıştı.
    const checks = lastDataChecks();
    const problems = checks ? checks.checks.filter((c) => c.status !== 'ok') : [];
    const checkText = checks
      ? problems.length ? ` · Veri kontrolü: ${problems.length} uyarı (${problems.map((c) => c.title).join(', ')})`
        : ` · Veri kontrolü: ${checks.checks.length}/${checks.checks.length} doğru`
      : '';
    if (yeniGun && oncekiGun && yeniGun > oncekiGun) toast(`Yeni veriler yüklendi: ${fmtDate(yeniGun)}${checkText}`);
    else toast(`Veriler güncel: ${fmtDate(yeniGun)}${checkText}`);
    // Canlı fiyat alınamadıysa söyle (piyasa kapalıyken son işlem saatinde kalması normaldir)
    if (!gotQuotes && $('#quoteTime')?.classList.contains('is-stale')) {
      setTimeout(() => toast('Canlı fiyat alınamadı; gösterilen son alınan fiyat'), 2700);
    }
  } catch (error) {
    console.error(error);
    toast('Yenilenemedi - internet bağlantını kontrol et');
  } finally {
    btn.classList.remove('spinning');
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ yönlendirme */

function setActiveTab(view) {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.setAttribute('aria-selected', String(tab.dataset.view === view));
  }
  $('#settingsBtn')?.setAttribute('aria-current', view === 'ayarlar' ? 'page' : 'false');
  const title = document.querySelector('#pageTitle');
  if (title) title.textContent = ({
    panel: 'Panel', dagilim: 'Dağılım', kiyaslama: 'Kıyaslama', risk: 'Risk',
    islemler: 'İşlemler', fonlar: 'Fonlar', rapor: 'Rapor', ayarlar: 'Ayarlar',
  })[view] || 'Panel';
}

function navigate(view, opts = {}) {
  if (!VIEWS[view]) view = 'panel';
  forgetScreens(); // kullanıcı sayfayı kendisi açtı: ilk hâliyle açılır
  currentView = view;
  prefillCode = opts.code || null;
  if (location.hash.slice(1) !== view) history.replaceState(null, '', `#${view}`);
  setActiveTab(view);
  render();
}

function todayInIstanbul() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/* -------------------------------------------------------------------- çizim */

/**
 * Kullanıcı istemeden yapılan çizim (dakikalık fiyat, başka cihazdan gelen kayıt). Formda yarım kalmış
 * yazı varsa sayfa olduğu gibi kalır. Panel her zaman çizilir: fiyatlar orada canlıdır ve alanlarının
 * taslağı zaten saklanır.
 */
async function renderInBackground(options = {}) {
  if (currentView !== 'panel' && formGuard.busy()) {
    redrawWaiting = true;
    return;
  }
  await render({ ...options, background: true });
}

/**
 * Seçili sayfayı çizer. Veri beklenirken yeni bir istek gelirse (ör. Fonlar yüklenirken Risk'e geçmek) eski
 * çizim yarıda bırakılır: başlıkta seçili olan sayfa ile ekrandaki sayfa hep aynı olur.
 */
async function render({ preserveScroll = false, runChecks = false, background = false } = {}) {
  if (!cloudReady) return;
  if (background && rendering) {
    redrawWaiting = true; // süren çizim bitince, sonraki eşitleme turunda yapılır
    return;
  }
  const draw = ++lastDraw;
  const superseded = () => draw !== lastDraw || !cloudReady;
  rendering = true;
  redrawWaiting = false;
  // Fon detayından seçilip gelinen kod, kullanıcı istemeden yapılan çizimde de formda kalır.
  if (!background) drawnPrefill = prefillCode;
  applyTheme(); // başka cihazda seçilen tema eşitlemeyle gelmiş olabilir
  updateQuoteTimestamp();
  const previousScrollY = window.scrollY;
  const view = VIEWS[currentView] || VIEWS.panel;
  try {
    const ctx = {
      navigate,
      refresh: () => { render(); },
      showFund: (code) => showFundDetail(code, ctx),
      prefill: drawnPrefill,
      accountEmail: sessionUser?.email || '',
      changeAccount: signOutFromAccount,
    };
    // Veri kontrolü panel hesaplarıyla yapılır; Ayarlar açıkken ya da ↻ başka sekmede
    // basıldığında panel görünmeden arka planda hesaplanır.
    const checksInBackground = currentView !== 'panel' && (currentView === 'ayarlar' || runChecks);
    const summaryOnRisk = currentView === 'risk' && isAtlas(); // Atlas'ta Risk sayfasında dağılım halkası da var
    if (currentView === 'panel' || currentView === 'dagilim' || summaryOnRisk || checksInBackground) {
      const snapshot = getMidasAccountSnapshot();
      const today = todayInIstanbul();
      const positions = [
        ...(snapshot?.positions || []),
        ...(snapshot?.cryptoPositions || []),
      ].map((position) => position.code);
      // Bugün satılıp listeden çıkan varlığın önceki kapanışı da gerekir (hafta sonu emirleri dahil).
      const since = previousTradingDay(today) || today;
      const sameDayTradeCodes = accountTrades()
        .filter((tx) => String(tx.date || '').slice(0, 10) > since || String(tx.date || '').slice(0, 10) === today)
        .map((tx) => tx.code);
      const marketCodes = [...new Set([...positions, ...sameDayTradeCodes].filter(Boolean))];
      if (marketCodes.length) await loadHistories(marketCodes);
      if (superseded()) return;
    }
    if (view.prepare) {
      await view.prepare();
      if (superseded()) return;
    }
    // Fonlar sayfası tam fon listesini (getiri, risk, dağılım) ister; açılışta yalnızca hafif liste yüklenir.
    if (view.needsFullFunds && !DB.fundsFull) {
      app.replaceChildren(h('div', { class: 'loading' }, h('div', { class: 'spinner' }), h('p', {}, 'Fon listesi yükleniyor…')));
      await ensureFullFunds();
      if (superseded()) return;
    }
    if (view.needsAnalysis || checksInBackground) {
      const txs = transactions();
      // Keep closed Midas orders in the ledger: their realized gains/losses
      // must remain in totals and yearly cashflow. The live Midas snapshot
      // separately controls which open positions are shown on the panel.
      ctx.analysisTransactions = txs;
      if (txs.length && view.needsAnalysis) app.replaceChildren(h('div', { class: 'loading' },
        h('div', { class: 'spinner' }), h('p', {}, 'Hesaplanıyor…')));
      ctx.analysis = await analyze(txs);
      if (superseded()) return;
    }
    if (checksInBackground && ctx.analysis) {
      try { renderPanel({ ...ctx }); } catch (error) { console.warn('Veri kontrolü çalıştırılamadı', error); }
    }
    let node = view.render(ctx);
    try {
      arrangeAtlas(currentView, node, ctx);
    } catch (error) {
      console.warn('Atlas düzeni kurulamadı, sayfa alışılmış düzenle gösteriliyor', error);
      node = view.render(ctx);
    }
    const warning = stalenessNotice();
    app.replaceChildren(...(warning ? [warning, node] : [node]));
    prefillCode = null;
    window.scrollTo({ top: preserveScroll ? previousScrollY : 0, behavior: 'auto' });
  } catch (error) {
    console.error(error);
    if (superseded()) return;
    app.replaceChildren(h('div', { class: 'card empty' },
      h('h3', {}, 'Bir hata oluştu'),
      h('p', {}, String(error?.message || error)),
      h('button', { class: 'btn', type: 'button', onclick: () => render() }, 'Tekrar dene')));
  } finally {
    if (draw === lastDraw) rendering = false;
  }
}

/* --------------------------------------------------------------------- açılış */

async function boot() {
  applyTheme();
  const topbar = document.querySelector('.topbar');
  const sidebar = document.querySelector('.sidebar');
  const footer = document.querySelector('.footer');
  if (topbar) topbar.hidden = true;
  if (sidebar) sidebar.hidden = true;
  if (footer) footer.hidden = true;

  $('#settingsBtn').addEventListener('click', () => navigate('ayarlar'));
  initPushButton($('#pushBtn'), toast);
  $('#refreshBtn').addEventListener('click', refresh);
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => navigate(tab.dataset.view));
  }
  window.addEventListener('hashchange', () => {
    const view = location.hash.slice(1);
    if (VIEWS[view] && view !== currentView) navigate(view);
  });

  subscribe(() => {
    scheduleCloudSave();
  });
  installAuthListener();
  showLogin();

  const { data, error } = await supabase.auth.getSession();
  if (error) {
    showLogin(friendlyAuthError(error));
    return;
  }
  if (data.session?.user) await startAuthenticatedSession(data.session.user);
}

boot();

// GitHub Pages ana sayfayı ~10 dk eski haliyle verebilir. Sorgu parametreli istek sunucu
// önbelleğini atlar: yayındaki sürüm açık olandan farklıysa sayfa yeni sürümle yeniden açılır.
async function checkSiteVersion() {
  const current = (import.meta.url.match(/\/v\/([0-9a-f]+)\/assets\//) || [])[1];
  if (!current || document.visibilityState === 'hidden') return;
  // Yarım kalmış form ya da açık pencere varken sayfa yeniden açılmaz; sonraki kontrolde açılır.
  if (formGuard.busy() || !$('#modalRoot').hidden) return;
  try {
    const response = await fetch(`${location.origin}${location.pathname}?sv=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) return;
    const live = ((await response.text()).match(/v\/([0-9a-f]+)\/assets\/js\/app\.js/) || [])[1];
    if (!live || live === current) return;
    const tried = sessionStorage.getItem('site-version-redirect');
    if (tried === live) return; // aynı sürüme ikinci kez yönlendirme yapma
    sessionStorage.setItem('site-version-redirect', live);
    location.replace(`${location.pathname}?v=${live}${location.hash}`);
  } catch { /* çevrimdışı: açık sürümle devam */ }
}
try { sessionStorage.removeItem('fresh-reload'); } catch { /* yok */ }
checkSiteVersion();
setInterval(checkSiteVersion, 5 * 60_000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkSiteVersion(); });
