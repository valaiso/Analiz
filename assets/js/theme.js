/* Renk teması: Grafit (ana tema) ve aynı düzenin üç rengi olan Atlas (açık), Atlas Gece, Atlas Grafit. Renkler
   css/themes.css ve css/atlas.css'te. Atlas ayrıca sayfaları yeniden dizer (views/atlas.js).
   Seçim Ayarlar → Tema'dan yapılır, hesaba eşitlenir (settings.palette). */

import { settings } from './store.js';

// index.html bu kaydı sayfa çizilmeden okur; açılışta bir an başka tema görünmesin diye.
export const THEME_KEY = 'analiz-tema-v1';

// bar: telefonda ve kurulu uygulamada üst çubuğun rengi.
export const THEMES = [
  { key: 'grafit', label: 'Grafit', bar: '#0f0f0f', palette: 'grafit', mode: 'dark' },
  { key: 'atlas', label: 'Atlas', bar: '#ffffff', palette: 'atlas', mode: 'light' },
  { key: 'atlas-gece', label: 'Atlas Gece', bar: '#121e1a', palette: 'atlas', mode: 'dark' },
  { key: 'atlas-grafit', label: 'Atlas Grafit', bar: '#191919', palette: 'atlas', mode: 'dark', tone: 'grafit' },
];

/** Seçili tema; seçim yoksa ya da tanınmıyorsa (ör. kaldırılan Mavi, Yeşil, Mor) Grafit. */
export const currentTheme = () => THEMES.find((theme) => theme.key === settings().palette) || THEMES[0];

/** Atlas düzeni seçili mi? (açık, gece ya da Grafit renkli) */
export const isAtlas = () => currentTheme().palette === 'atlas';

/** Seçili temayı sayfaya uygular; tekrar çağrılması zararsızdır. */
export function applyTheme() {
  const theme = currentTheme();
  const root = document.documentElement;
  root.setAttribute('data-theme', theme.mode);
  root.setAttribute('data-palette', theme.palette);
  if (theme.tone) root.setAttribute('data-tone', theme.tone);
  else root.removeAttribute('data-tone');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.bar);
  try { localStorage.setItem(THEME_KEY, theme.key); } catch { /* depo kapalıysa açılışta Grafit görünür */ }
}
