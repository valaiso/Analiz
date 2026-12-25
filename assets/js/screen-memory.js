/* Açık sayfadaki seçimler: işaretli kutular, süzgeç, sıralama, sayfa numarası, açılmış ayrıntı. Fiyatlar her
   dakika yenilenince sayfa baştan çizilir; seçimler burada durmazsa kendiliğinden silinir. Kullanıcı başka
   sayfaya geçince (app.js navigate) unutulur ve sayfa ilk hâliyle açılır. */

const screens = new Map();

/** key'in saklanan seçimleri; yoksa initial() ile başlar. Dönen nesne yerinde değiştirilir. */
export function remember(key, initial) {
  if (!screens.has(key)) screens.set(key, initial());
  return screens.get(key);
}

/** <details> öğesini son bırakıldığı gibi (açık ya da kapalı) gösterir. */
export function rememberOpen(box, key) {
  const saved = remember(key, () => ({ open: false }));
  box.open = saved.open;
  box.addEventListener('toggle', () => { saved.open = box.open; });
  return box;
}

export const forgetScreens = () => screens.clear();
