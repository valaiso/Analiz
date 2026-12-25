/* Bulut eşitlemesi: iki cihazın portföy durumunu birleştirme.

   Bulut portföyün tamamını tek parça tutar. Eski durumu tutan bir cihaz (ör. arka planda açık kalan
   sekme) yazınca, öbür cihazda eklenen kayıt siliniyordu (Aralık 2026'da tahvil böyle kayboldu).
   Bu yüzden:
   - Her kayıtta neyin değiştiği zaman damgasıyla işaretlenir (stampChanges).
   - Birleştirmede yalnızca damgası daha yeni olan taraf kazanır (mergeStates):
     - nakit, temettü, işlem ve tahvil kayıtları kayıt kayıt birleşir; silinenler "silindi" listesinde tutulur;
     - günlük değerler gün gün, ayarlar anahtar anahtar, diğer alanlar alan alan birleşir.
   - Damgası olmayan (bu sürümden önce yazılmış) bilgide buluttaki geçerlidir; bu eski davranıştır.
   - Yedekten geri yükleme ya da sıfırlama yeni bir dönem (syncEpoch) başlatır. Dönemi yeni olan durum
     olduğu gibi geçer. Sıfırlamada resetEpoch da yazılır: öbür cihaz Midas kayıtlarını siler (store.js adoptCloudState).

   Bu dosya tarayıcıya bağlı değildir; testler doğrudan çağırır. */

/** Kayıt kayıt birleştirilen listeler ve silinenlerin kimlik listeleri. */
export const COLLECTIONS = [
  ['cashflows', 'deletedCashflowIds'],
  ['dividends', 'deletedDividendIds'],
  ['tx', 'deletedTxIds'],
  ['bonds', 'deletedBondIds'],
];
const TOMBSTONE_LIMIT = 300;
// Tarihe göre sıralı tutulan listeler (işlemler eklendiği sırada kalır).
const SORT_FIELD = { cashflows: 'date', dividends: 'date', bonds: 'buyDate' };
// Kendi kuralıyla birleştirilen ya da hiç birleştirilmeyen alanlar.
const SPECIAL = new Set(['syncAt', 'syncEpoch', 'settings', 'valueHistory', 'valueBasis',
  'version', 'profiles', 'activeProfile', ...COLLECTIONS.flat()]);

const json = (value) => JSON.stringify(value === undefined ? null : value);
const has = (obj, key) => Boolean(obj) && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
const keysOf = (...objects) => new Set(objects.flatMap((obj) => (obj && typeof obj === 'object' ? Object.keys(obj) : [])));
const listOf = (value) => (Array.isArray(value) ? value : []);
const withoutStamp = (record) => {
  if (!record || typeof record !== 'object') return record;
  const { updatedAt, ...rest } = record;
  return rest;
};
const round2 = (value) => Math.round(value * 100) / 100;
// Saati geri kalan cihazda da damga her değişiklikte büyür.
const bump = (at, key, now) => Math.max(now, Number(at[key] || 0) + 1);
const dayState = (state, day) => json([state?.valueHistory?.[day], state?.valueBasis?.[day]]);

/**
 * Kaydetmeden hemen önce çağrılır. prev: son kaydedilen (ya da buluttan alınan) durum; next: şimdiki durum.
 * next yerinde güncellenir:
 * - değişen ya da yeni kayda updatedAt yazılır;
 * - silinen kaydın kimliği "silindi" listesine eklenir;
 * - değişen gün, ayar ve alanın damgası syncAt'e yazılır.
 */
export function stampChanges(prev, next, now = Date.now()) {
  if (!next || typeof next !== 'object') return next;
  const before = prev && typeof prev === 'object' ? prev : {};
  const at = { ...(next.syncAt || {}) };

  for (const [key, tombKey] of COLLECTIONS) {
    if (!Array.isArray(next[key])) continue;
    const old = new Map(listOf(before[key]).filter((r) => r?.id).map((r) => [r.id, r]));
    const ids = new Set();
    next[key] = next[key].map((record) => {
      if (!record?.id) return record;
      ids.add(record.id);
      const previous = old.get(record.id);
      if (previous && json(withoutStamp(previous)) === json(withoutStamp(record))) return record;
      if (!previous && Number(record.updatedAt) > 0) return record;
      return { ...record, updatedAt: Math.max(now, Number(previous?.updatedAt || 0) + 1) };
    });
    const removed = [...old.keys()].filter((id) => !ids.has(id));
    if (removed.length) next[tombKey] = [...new Set([...listOf(next[tombKey]), ...removed])].slice(-TOMBSTONE_LIMIT);
  }

  for (const day of keysOf(before.valueHistory, next.valueHistory, before.valueBasis, next.valueBasis)) {
    if (dayState(before, day) !== dayState(next, day)) at[`valueHistory.${day}`] = bump(at, `valueHistory.${day}`, now);
  }
  for (const key of keysOf(before.settings, next.settings)) {
    if (json(before.settings?.[key]) !== json(next.settings?.[key])) at[`settings.${key}`] = bump(at, `settings.${key}`, now);
  }
  for (const key of keysOf(before, next)) {
    if (SPECIAL.has(key)) continue;
    if (json(before[key]) !== json(next[key])) at[key] = bump(at, key, now);
  }
  next.syncAt = at;
  return next;
}

/**
 * Nakit tespitlerinin (midas-tespit) tutarı, ilk tespit tutarından (baseAmount) onlardan düşülen elle
 * girişler ve temettüler çıkarılarak yeniden hesaplanır. Böylece iki cihazda ayrı ayrı girilen kayıtlar
 * birleşince tutar iki kez ya da hiç düşülmemiş kalmaz.
 */
export function recomputeDetectedAmounts(state) {
  const flows = listOf(state?.cashflows);
  const used = new Map();
  for (const record of [...flows.filter((flow) => flow?.source !== 'midas-tespit'), ...listOf(state?.dividends)]) {
    for (const adj of listOf(record?.adjustments)) {
      if (adj?.flowId) used.set(adj.flowId, (used.get(adj.flowId) || 0) + (Number(adj.amount) || 0));
    }
  }
  state.cashflows = flows.map((flow) => {
    if (flow?.source !== 'midas-tespit' || !Number.isFinite(flow.baseAmount)) return flow;
    const amount = round2(flow.baseAmount - (used.get(flow.id) || 0));
    return amount === flow.amount ? flow : { ...flow, amount };
  });
  return state;
}

/** Eski tespitlere ilk tutarlarını (o anki tutar + ondan düşülenler) yazar. */
export function withBaseAmounts(state) {
  const flows = listOf(state?.cashflows);
  if (!flows.some((flow) => flow?.source === 'midas-tespit' && !Number.isFinite(flow.baseAmount))) return state;
  const used = new Map();
  for (const record of [...flows.filter((flow) => flow?.source !== 'midas-tespit'), ...listOf(state?.dividends)]) {
    for (const adj of listOf(record?.adjustments)) {
      if (adj?.flowId) used.set(adj.flowId, (used.get(adj.flowId) || 0) + (Number(adj.amount) || 0));
    }
  }
  state.cashflows = flows.map((flow) => (flow?.source === 'midas-tespit' && !Number.isFinite(flow.baseAmount)
    ? { ...flow, baseAmount: round2((Number(flow.amount) || 0) + (used.get(flow.id) || 0)) } : flow));
  return state;
}

/** Aynı Midas sorusu iki cihazda ayrı ayrı onaylandıysa tek kayıt kalır; ondan düşülenler kalana taşınır. */
function dedupeDetected(out) {
  const keep = new Map();
  const moved = new Map();
  out.cashflows = listOf(out.cashflows).filter((flow) => {
    if (flow?.source !== 'midas-tespit' || !flow.key) return true;
    const first = keep.get(flow.key);
    if (!first) { keep.set(flow.key, flow.id); return true; }
    moved.set(flow.id, first);
    return false;
  });
  if (!moved.size) return;
  const remap = (record) => (listOf(record?.adjustments).some((adj) => moved.has(adj.flowId))
    ? { ...record, adjustments: record.adjustments.map((adj) => (moved.has(adj.flowId) ? { ...adj, flowId: moved.get(adj.flowId) } : adj)) }
    : record);
  out.cashflows = out.cashflows.map(remap);
  out.dividends = listOf(out.dividends).map(remap);
  out.deletedCashflowIds = [...new Set([...listOf(out.deletedCashflowIds), ...moved.keys()])].slice(-TOMBSTONE_LIMIT);
}

/**
 * local: bu cihazın durumu; remote: buluttaki durum. İkisinin birleşimini yeni bir nesne olarak döndürür.
 * Kural: bir bilgi yalnızca bu cihazdaki damgası buluttakinden daha yeniyse bu cihazdan alınır.
 */
export function mergeStates(local, remote) {
  const L = local && typeof local === 'object' ? local : {};
  const R = remote && typeof remote === 'object' ? remote : {};
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const localEpoch = Number(L.syncEpoch || 0);
  const remoteEpoch = Number(R.syncEpoch || 0);
  if (localEpoch > remoteEpoch) return clone(L);
  if (remoteEpoch > localEpoch) return clone(R);

  const La = L.syncAt || {};
  const Ra = R.syncAt || {};
  const localNewer = (key) => Number(La[key] || 0) > Number(Ra[key] || 0);
  const out = { ...R };
  const at = { ...Ra };

  for (const key of keysOf(L, R)) {
    if (SPECIAL.has(key) || !localNewer(key)) continue;
    if (has(L, key)) out[key] = L[key]; else delete out[key];
    at[key] = La[key];
  }

  const settingsOut = { ...(R.settings || {}) };
  for (const key of keysOf(L.settings, R.settings)) {
    const stamp = `settings.${key}`;
    if (!localNewer(stamp)) continue;
    if (has(L.settings, key)) settingsOut[key] = L.settings[key]; else delete settingsOut[key];
    at[stamp] = La[stamp];
  }
  if (has(R, 'settings') || has(L, 'settings')) out.settings = settingsOut;

  const history = { ...(R.valueHistory || {}) };
  const basis = { ...(R.valueBasis || {}) };
  for (const day of keysOf(L.valueHistory, R.valueHistory, L.valueBasis, R.valueBasis)) {
    const stamp = `valueHistory.${day}`;
    if (!localNewer(stamp)) continue;
    if (has(L.valueHistory, day)) history[day] = L.valueHistory[day]; else delete history[day];
    if (has(L.valueBasis, day)) basis[day] = L.valueBasis[day]; else delete basis[day];
    at[stamp] = La[stamp];
  }
  if (has(R, 'valueHistory') || has(L, 'valueHistory')) out.valueHistory = history;
  if (has(R, 'valueBasis') || has(L, 'valueBasis')) out.valueBasis = basis;

  for (const [key, tombKey] of COLLECTIONS) {
    if (!has(R, key) && !has(L, key)) continue;
    const deleted = new Set([...listOf(L[tombKey]), ...listOf(R[tombKey])]);
    const merged = new Map();
    const withoutId = listOf(R[key]).filter((record) => !record?.id);
    for (const record of listOf(R[key])) if (record?.id && !deleted.has(record.id)) merged.set(record.id, record);
    for (const record of listOf(L[key])) {
      if (!record?.id || deleted.has(record.id)) continue;
      const theirs = merged.get(record.id);
      if (Number(record.updatedAt || 0) > Number(theirs?.updatedAt || 0)) merged.set(record.id, record);
    }
    const list = [...withoutId, ...merged.values()];
    const field = SORT_FIELD[key];
    // Kararlı sıralama: aynı tarihteki kayıtlar buluttaki sırasını korur.
    out[key] = field ? list.sort((a, b) => String(a?.[field] || '').localeCompare(String(b?.[field] || ''))) : list;
    if (deleted.size || has(R, tombKey) || has(L, tombKey)) out[tombKey] = [...deleted].slice(-TOMBSTONE_LIMIT);
  }

  if (has(R, 'syncAt') || has(L, 'syncAt')) out.syncAt = at;
  const result = clone(out);
  if (has(result, 'cashflows')) {
    dedupeDetected(result);
    recomputeDetectedAmounts(result);
  }
  return result;
}
