// İki cihazı ve bulutu taklit eder. Her cihaz store.js'in ayrı bir kopyasıdır (ayrı bellek durumu).
// Kaydetme ve çekme, app.js'teki bulut eşitlemesiyle aynı sırada yapılır. Kayıtlar örnektir.
import { seedStorage } from './setup.js';

let counter = 0;
const clone = (value) => JSON.parse(JSON.stringify(value));
/** Damgalar milisaniyedir: sırası önemli iki işlem arasında biraz beklenir. */
export const tick = () => new Promise((resolve) => setTimeout(resolve, 3));

/** Boş tarayıcı deposuyla iki yeni cihaz ve boş bir bulut. */
export async function twoDevices(seed = null) {
  localStorage.clear();
  if (seed) seedStorage('tefas-portfoy-v1', seed);
  counter += 1;
  const make = async (name) => ({ name, store: await import(`../assets/js/store.js?${name}${counter}`), seen: 0 });
  return { A: await make('a'), B: await make('b'), cloud: { state: null, version: 0 } };
}

/** app.js enqueueCloudSave: bulut bu cihazın son gördüğünden yeniyse önce birleştirilir, sonra yazılır. */
export function save(cloud, device) {
  if (cloud.state && device.seen !== cloud.version) device.store.adoptCloudState(clone(cloud.state));
  cloud.state = clone(device.store.getState());
  cloud.version += 1;
  device.seen = cloud.version;
}

/** app.js pullCloudChanges: buluttaki yeni durum birleştirilir; bu cihazda yeni bilgi kaldıysa geri yazılır. */
export function pull(cloud, device) {
  if (!cloud.state || device.seen === cloud.version) return false;
  device.seen = cloud.version;
  const needsWrite = device.store.adoptCloudState(clone(cloud.state));
  if (needsWrite) save(cloud, device);
  return needsWrite;
}

/** Eski sürümün ya da yarışın yaptığı gibi: buluttakine bakmadan kendi (eski) durumunu yazar. */
export function blindWrite(cloud, device) {
  cloud.state = clone(device.store.getState());
  cloud.version += 1;
  device.seen = cloud.version;
}
