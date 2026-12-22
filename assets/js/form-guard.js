/* Sayfada yarım kalmış yazı var mı? Fiyatlar her dakika yenilenince sayfa baştan çizilir; o sırada
   doldurulan form (tutar, dekont, arama...) silinmesin diye app.js önce buraya bakar. */

const TEXT_TYPES = new Set(['text', 'search', 'number', 'date', 'month', 'time', 'email', 'tel', 'url', 'password']);

/** Kullanıcının yazdığı ya da seçtiği alan mı (salt okunur alan, düğme ve onay kutusu değil)? */
function isField(el) {
  if (!el || el.disabled || el.readOnly) return false;
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  return el.tagName === 'INPUT' && TEXT_TYPES.has(el.type);
}

/** Alanın değeri sayfa ilk çizildiğindekinden farklı mı? */
function isChanged(el) {
  if (el.tagName === 'SELECT') {
    const options = [...el.options];
    return el.value !== (options.find((option) => option.defaultSelected) || options[0])?.value;
  }
  // badInput: sayı alanına yazılan yarım değer (ör. "-") value'da boş görünür.
  return el.value !== el.defaultValue || el.validity?.badInput === true;
}

/**
 * root içindeki alanları izler. Yalnızca kullanıcının dokunduğu alanlar sayılır: koddan doldurulan
 * alanlar yenilemeyi durdurmaz. Sayfa yeniden çizilince eski alanlar kendiliğinden düşer.
 */
export function createFormGuard(root, doc = document) {
  const touched = new Set();
  const note = (event) => { if (isField(event.target)) touched.add(event.target); };
  root.addEventListener('input', note);
  root.addEventListener('change', note);
  return {
    /** Doldurulmuş ama kaydedilmemiş ya da o an yazılan bir alan var mı? */
    busy() {
      for (const el of touched) if (!root.contains(el)) touched.delete(el);
      if ([...touched].some(isChanged)) return true;
      const active = doc.activeElement;
      return isField(active) && root.contains(active) && doc.hasFocus();
    },
  };
}
