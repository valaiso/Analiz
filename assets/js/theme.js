/* Renk teması: Grafit (ana tema), Mavi, Yeşil ve Mor. Renkler css/themes.css ve css/style.css'te.
   Seçim Ayarlar → Tema'dan yapılır, hesaba eşitlenir (settings.palette). Gece/gündüz ayarı
   (settings.theme) yalnızca Mavi temada geçerlidir; diğer üçü her zaman siyah zeminlidir. */

import { settings } from './store.js';

// index.html bu kaydı sayfa çizilmeden okur; açılışta bir an başka tema görünmesin diye.
export const THEME_KEY = 'analiz-tema-v1';

// bar: telefonda ve kurulu uygulamada üst çubuğun rengi.
export const THEMES = [
  { key: 'grafit', label: 'Grafit', bar: '#0f0f0f' },
  { key: 'mavi', label: 'Mavi', bar: '#ffffff' },
  { key: 'yesil', label: 'Yeşil', bar: '#070c0a' },
  { key: 'mor', label: 'Mor', bar: '#0b0912' },
];

/** Seçili tema; seçim yoksa ya da tanınmıyorsa Grafit. */
export const currentTheme = () => THEMES.find((theme) => theme.key === settings().palette) || THEMES[0];

/** Mavi temanın gece/gündüz ayarı: 'auto' | 'light' | 'dark'. */
export const blueMode = () => (['light', 'dark'].includes(settings().theme) ? settings().theme : 'auto');

/** Seçili temayı sayfaya uygular; tekrar çağrılması zararsızdır. */
export function applyTheme() {
  const theme = currentTheme();
  const mode = blueMode();
  const root = document.documentElement;
  if (theme.key === 'mavi') {
    root.removeAttribute('data-palette');
    if (mode === 'auto') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', mode);
  } else {
    root.setAttribute('data-theme', 'dark');
    root.setAttribute('data-palette', theme.key);
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.bar);
  try { localStorage.setItem(THEME_KEY, `${theme.key}|${mode}`); } catch { /* depo kapalıysa açılışta Grafit görünür */ }
}
