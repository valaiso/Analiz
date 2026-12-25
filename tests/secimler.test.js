// Fiyatlar her dakika yenilenince sayfa baştan çizilir: seçimler kalmalı, sayfa değişince unutulmalı.
// Onay pencerelerinde ✕, Esc ve dışına basmak Vazgeç'tir. Uzun tabloda sıralama bütün listeye uygulanır.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { remember, rememberOpen, forgetScreens } = await import('../assets/js/screen-memory.js');

/** h(), openModal ve paginatedRows'a yetecek kadar DOM. */
class El {
  constructor(tag) { Object.assign(this, { tag, children: [], attrs: {}, on: {}, style: {}, dataset: {}, text: '', parent: null }); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(k, fn) { (this.on[k] ||= []).push(fn); }
  append(...list) { for (const c of list) { const n = c instanceof El ? c : Object.assign(new El('#text'), { text: String(c) }); n.parent = this; this.children.push(n); } }
  replaceChildren(...list) { for (const c of this.children) c.parent = null; this.children = []; this.append(...list); }
  get isConnected() { return this === root || Boolean(this.parent?.isConnected); }
  set textContent(v) { this.replaceChildren(String(v)); }
  get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
  click() { for (const fn of this.on.click || []) fn({ target: this, currentTarget: this }); }
  button(label) { return this.all().find((x) => x.tag === 'button' && x.textContent === label); }
}
const root = new El('div');
const keys = new Set();
globalThis.Node = El;
Object.assign(document, {
  createElement: (tag) => new El(tag), createTextNode: (text) => Object.assign(new El('#text'), { text }),
  querySelector: (selector) => (selector === '#modalRoot' ? root : null), body: new El('body'),
  addEventListener: (type, fn) => { if (type === 'keydown') keys.add(fn); },
  removeEventListener: (type, fn) => { if (type === 'keydown') keys.delete(fn); },
});
const press = (key) => { for (const fn of [...keys]) fn({ key }); };

const { choiceDialog, confirmDialog, openModal } = await import('../assets/js/util.js');
const { paginatedRows, sortableTable } = await import('../assets/js/views/common.js');

const ask = () => choiceDialog('Yedeği içe aktar', 'Nasıl?', [{ key: 'merge', label: 'Birleştir' }, { key: 'replace', label: 'Üzerine yaz' }]);

test('Yedek sorusu: Vazgeç, ✕, Esc ve dışına basmak hiçbir şey seçmez; pencere kapanır', async () => {
  for (const cancel of [() => root.button('Vazgeç').click(), () => root.button('✕').click(), () => press('Escape'), () => root.onclick({ target: root })]) {
    const answer = ask();
    cancel();
    assert.equal(await answer, null);
    assert.equal(root.hidden, true);
    assert.equal(keys.size, 0);
  }
});

test('Yedek sorusu: Birleştir ve Üzerine yaz kendi yanıtını verir', async () => {
  let answer = ask();
  root.button('Birleştir').click();
  assert.equal(await answer, 'merge');
  answer = ask();
  root.button('Üzerine yaz').click();
  assert.equal(await answer, 'replace');
});

test('Onay kutusu: yalnızca onay tuşu true döndürür, ✕ ve Esc cevapsız bırakmaz', async () => {
  let answer = confirmDialog('Sil', 'Emin misin?', { danger: true, okLabel: 'Sil' });
  root.button('Sil').click();
  assert.equal(await answer, true);
  for (const cancel of [() => root.button('✕').click(), () => press('Escape')]) {
    answer = confirmDialog('Sil', 'Emin misin?');
    cancel();
    assert.equal(await answer, false);
  }
});

test('Yerine başka pencere açılan pencere kapatılınca yenisi açık kalır', () => {
  const closeFirst = openModal('Bir', new El('p'));
  const closeSecond = openModal('İki', new El('p'));
  closeFirst();
  assert.equal(root.hidden, false);
  closeSecond();
  assert.equal(root.hidden, true);
});

test('Seçimler yeniden çizimde kalır, kullanıcı sayfayı kendisi açınca unutulur', () => {
  const first = remember('x', () => ({ page: 0 }));
  first.page = 3;
  assert.equal(remember('x', () => ({ page: 0 })).page, 3);
  forgetScreens();
  assert.equal(remember('x', () => ({ page: 0 })).page, 0);
});

test('Açılan ayrıntı yeniden çizilince açık kalır', () => {
  const box = rememberOpen(new El('details'), 'd');
  assert.equal(box.open, false);
  box.open = true;
  box.on.toggle[0]();
  assert.equal(rememberOpen(new El('details'), 'd').open, true);
  forgetScreens();
  assert.equal(rememberOpen(new El('details'), 'd').open, false);
});

test('İşlem geçmişi: açık sayfa yeniden çizimde korunur; kayıt azalınca son sayfaya iner', () => {
  const memory = { page: 0 };
  const draw = (count) => paginatedRows(Array.from({ length: count }, (_, i) => i), (rows) => Object.assign(new El('p'), { text: rows.join(',') }), 'işlem', memory);
  draw(25).button('Sonraki ›').click();
  assert.match(draw(25).textContent, /^10,11,.*Sayfa 2 \/ 3/);
  memory.page = 2;
  assert.match(draw(12).textContent, /^10,11.*Sayfa 2 \/ 2/);
  assert.match(draw(0).textContent, /0 işlem$/);
  assert.equal(memory.page, 0);
});

test('Uzun tablo: önce bütün satırlar sıralanır, sonra ilk N tanesi gösterilir', () => {
  const rows = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map((code, i) => ({ code, gain: [1, 5, null, 9, 3][i] }));
  let sort = null;
  const draw = (initialSort) => sortableTable({
    rows, limit: 2, initialSort, onSort: (next) => { sort = next; },
    columns: [{ key: 'code', label: 'Kod', defaultDir: 'asc' }, { key: 'gain', label: 'Getiri' }],
  }).element;
  const codes = (table) => table.all().filter((x) => x.tag === 'td').map((x) => x.textContent).filter((x) => /^[A-Z]{3}$/.test(x));
  const press = (table, label) => table.all().find((x) => x.tag === 'th' && x.textContent.startsWith(label)).click();
  const table = draw({ key: 'gain', dir: 'desc' });
  assert.deepEqual(codes(table), ['DDD', 'BBB']);
  press(table, 'Getiri');
  assert.deepEqual(codes(table), ['AAA', 'EEE']);
  assert.deepEqual(sort, { key: 'gain', dir: 'asc' });
  press(table, 'Kod');
  assert.deepEqual(codes(table), ['AAA', 'BBB']);
  press(table, 'Kod');
  assert.deepEqual(codes(table), ['EEE', 'DDD']);
  // Yeniden çizilen tablo aynı sıralamayla gelir.
  assert.deepEqual(codes(draw(sort)), ['EEE', 'DDD']);
});
