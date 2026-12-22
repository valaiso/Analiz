// Fiyatlar her dakika yenilenirken yarım kalmış form silinmesin: form-guard.js hangi durumda "dolu" der?
import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFormGuard } from '../assets/js/form-guard.js';

/** Sayfanın yerine geçen: içindeki alanlar, dinleyiciler ve odak. */
function page() {
  const listeners = {};
  const fields = new Set();
  const doc = { activeElement: null, focused: true, hasFocus: () => doc.focused };
  const root = {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    contains: (el) => fields.has(el),
  };
  const add = (props) => {
    const el = { tagName: 'INPUT', type: 'text', value: '', defaultValue: '', ...props };
    fields.add(el);
    return el;
  };
  const type = (el, value, event = 'input') => {
    el.value = value;
    (listeners[event] || []).forEach((fn) => fn({ target: el }));
  };
  return { guard: createFormGuard(root, doc), doc, add, type, redraw: () => fields.clear() };
}

test('yazılan tutar ve dekont sayfayı bekletir, silinince beklemez', () => {
  const p = page();
  const amount = p.add({ type: 'number' });
  const receipt = p.add({ tagName: 'TEXTAREA', type: 'textarea' });
  assert.equal(p.guard.busy(), false);
  p.type(amount, '12500');
  assert.equal(p.guard.busy(), true);
  p.type(amount, '');
  assert.equal(p.guard.busy(), false);
  p.type(receipt, 'dekont');
  assert.equal(p.guard.busy(), true);
});

test('sayfa yeniden çizilince eski alanlar unutulur', () => {
  const p = page();
  p.type(p.add({}), 'SPY');
  assert.equal(p.guard.busy(), true);
  p.redraw();
  assert.equal(p.guard.busy(), false);
});

test('koddan doldurulan, salt okunur ve onay kutusu alanları bekletmez', () => {
  const p = page();
  p.add({ type: 'number', value: '42' }); // otomatik gelen fiyat
  p.type(p.add({ tagName: 'TEXTAREA', readOnly: true }), 'aktarım kaydı');
  p.type(p.add({ type: 'checkbox' }), 'on', 'change');
  assert.equal(p.guard.busy(), false);
});

test('seçim listesi ilk seçenekten farklıysa bekletir', () => {
  const p = page();
  const select = p.add({
    tagName: 'SELECT', type: 'select-one', value: 'ekle',
    options: [{ value: 'ekle', defaultSelected: false }, { value: 'cek', defaultSelected: false }],
  });
  p.type(select, 'cek', 'change');
  assert.equal(p.guard.busy(), true);
  p.type(select, 'ekle', 'change');
  assert.equal(p.guard.busy(), false);
});

test('yarım yazılmış sayı da korunur', () => {
  const p = page();
  const amount = p.add({ type: 'number', validity: { badInput: true } });
  p.type(amount, '');
  assert.equal(p.guard.busy(), true);
});

test('imleç alandayken bekler; başka pencereye geçilince boş alan bekletmez', () => {
  const p = page();
  p.doc.activeElement = p.add({});
  assert.equal(p.guard.busy(), true);
  p.doc.focused = false;
  assert.equal(p.guard.busy(), false);
});
