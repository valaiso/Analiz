// Canlı fiyat servisi (supabase/functions/live-quotes) yalnızca oturum açmış kullanıcıya yanıt verir.
// Deno yerine geçenlerle çalışır; TypeScript dosyasını okuyabilen Node sürümü gerekir (yoksa atlanır).
import test from 'node:test';
import assert from 'node:assert/strict';

const PUBLIC_KEY = 'sb_publishable_ornek';

test('oturumu olmayan fiyat alamaz, oturumu olan alır', { skip: !process.features.typescript }, async (t) => {
  let handler;
  let auth = () => new Response(JSON.stringify({ id: 'kullanici' }));
  const calls = { auth: [], yahoo: 0 };
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; delete globalThis.Deno; });
  globalThis.Deno = { serve: (fn) => { handler = fn; }, env: { get: () => 'https://proje.example' } };
  globalThis.fetch = async (url, init) => {
    if (String(url) === 'https://proje.example/auth/v1/user') { calls.auth.push(init.headers); return auth(); }
    calls.yahoo += 1;
    return new Response(JSON.stringify({ chart: { result: [{
      timestamp: [1797000000], indicators: { quote: [{ close: [101] }] },
      meta: { chartPreviousClose: 100, currency: 'USD', exchangeTimezoneName: 'America/New_York' },
    }] } }));
  };
  await import('../supabase/functions/live-quotes/index.ts');
  const call = async (headers, method = 'POST') => {
    const response = await handler(new Request('https://proje.example/functions/v1/live-quotes', {
      method, headers, body: method === 'POST' ? JSON.stringify({ codes: ['SPY'] }) : undefined,
    }));
    return { status: response.status, text: await response.text() };
  };

  assert.equal((await call({})).status, 401, 'anahtarsız');
  assert.equal((await call({ apikey: PUBLIC_KEY })).status, 401, 'yalnızca herkese açık anahtar');
  assert.equal((await call({ apikey: PUBLIC_KEY, Authorization: `Bearer ${PUBLIC_KEY}` })).status, 401, 'anahtar oturum yerine geçmez');
  assert.equal(calls.auth.length, 0);

  const signed = { apikey: PUBLIC_KEY, Authorization: 'Bearer oturum' };
  auth = () => new Response('{}', { status: 403 });
  assert.equal((await call(signed)).status, 401, 'geçersiz ya da süresi dolmuş oturum');
  auth = () => new Response('', { status: 502 });
  assert.equal((await call(signed)).status, 503, 'Auth servisi yanıt vermiyor');
  auth = () => { throw new Error('ağ yok'); };
  assert.equal((await call(signed)).status, 503);
  assert.equal(calls.yahoo, 0, 'oturum doğrulanmadan fiyat istenmez');

  auth = () => new Response(JSON.stringify({ id: 'kullanici' }));
  const ok = await call(signed);
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.text).quotes.SPY.price, 101);
  assert.equal(calls.auth.at(-1).apikey, PUBLIC_KEY);
  assert.equal((await call({}, 'OPTIONS')).status, 200, 'tarayıcının ön sorusu oturum istemez');
});
