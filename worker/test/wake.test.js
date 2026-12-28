// The morning notification: when it goes, to whom, once a day, and that it really opens on the device.
// The push services and Spotify are mocked: no network. Every key and address here is made up on the spot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { wakeCron, cleanSub, SUBS_KEY, LAST_KEY, AT } from '../src/wake.js';
import { encryptPayload, bytesToB64u, b64uToBytes } from '../src/push.js';
import { DAYS_KEY } from '../src/song.js';

const CODE = 'abcdefgh12345678';
const at = (time, day = '2026-12-29') => Date.parse(`${day}T${time}:03+01:00`);
const enc = new TextEncoder();
const cat = (...p) => Uint8Array.from(p.flatMap((x) => [...x]));

function memKV() {
  const m = new Map();
  return { m, async get(k, t) { const v = m.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); }, async list() { return { keys: [] }; } };
}
async function keys() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return { pub: kp.publicKey, VAPID_PUBLIC_KEY: bytesToB64u(await crypto.subtle.exportKey('raw', kp.publicKey)), VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey('jwk', kp.privateKey)).d };
}
const VAPID = await keys();
async function env(song = true) {
  const e = { HUB_KV: memKV(), TODO_CODE: CODE, VAPID_PUBLIC_KEY: VAPID.VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY: VAPID.VAPID_PRIVATE_KEY };
  if (song) await e.HUB_KV.put(DAYS_KEY, JSON.stringify({ days: [{ date: '2026-12-29', song: { uri: 'spotify:track:0000000000000000000001', title: 'Song One', artist: 'Somebody' } }] }));
  return e;
}
/* A device: its keys, the subscription it hands over, and how it opens a push (RFC 8291, the other side). */
async function device(name, host = 'web.push.apple.com') {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)), auth = crypto.getRandomValues(new Uint8Array(16));
  const hkdf = async (salt, ikm, info, len) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), len * 8));
  return {
    sub: { endpoint: `https://${host}/${name}`, keys: { p256dh: bytesToB64u(pub), auth: bytesToB64u(auth) } },
    async read(body) {
      const salt = body.slice(0, 16), from = body.slice(21, 21 + body[20]);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', from, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, kp.privateKey, 256));
      const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info\0'), pub, from), 32);
      const key = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt']);
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12) }, key, body.slice(21 + body[20])));
      return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
    },
  };
}
const net = { sent: [], status: {} };
globalThis.fetch = async (url, init = {}) => {
  net.sent.push({ url: String(url), headers: init.headers, body: init.body });
  const s = net.status[String(url)];
  if (s === 'down') throw new TypeError('network');
  return new Response(null, { status: s || 201 });
};
const reset = () => { net.sent = []; net.status = {}; };
const call = (e, path, body, method = body ? 'POST' : 'GET') => worker.fetch(new Request('https://hub.example/api/wake/' + path, { method, body: body && (typeof body === 'string' ? body : JSON.stringify(body)) }), e, { waitUntil() {} });

test('one at 7:30, once a day, on every device; the device can open it', async () => {
  reset();
  const e = await env(), phone = await device('phone'), pc = await device('pc', 'fcm.googleapis.com');
  assert.equal((await call(e, CODE, { sub: phone.sub })).status, 200);
  assert.equal((await call(e, CODE, { sub: pc.sub })).status, 200);
  await call(e, CODE, { sub: phone.sub }); // the page hands it over again now and then
  assert.equal((await e.HUB_KV.get(SUBS_KEY, 'json')).subs.length, 2);
  assert.equal(net.sent.length, 0, 'nothing without hello');
  assert.deepEqual(await wakeCron(e, at('07:15')), { skip: 'time' });
  assert.deepEqual(await wakeCron(e, at(AT)), { sent: 2, gone: 0, later: 0 });
  assert.deepEqual(await wakeCron(e, at('07:45')), { skip: 'done' });
  assert.deepEqual(await wakeCron(e, at('12:00')), { skip: 'time' });
  assert.equal(net.sent.length, 2);
  const got = net.sent.find((s) => s.url === phone.sub.endpoint);
  assert.deepEqual(await phone.read(got.body), { date: '2026-12-29', song: { title: 'Song One', artist: 'Somebody' } });
  assert.deepEqual([got.headers.TTL, got.headers.Urgency, got.headers['Content-Encoding']], ['14400', 'high', 'aes128gcm']);
  assert.deepEqual(await wakeCron(e, at(AT, '2026-12-30')), { sent: 2, gone: 0, later: 0 }, 'the next day again');
});

test('7:30 in Amsterdam in summer too', async () => {
  reset();
  const e = await env(false), phone = await device('phone');
  await call(e, CODE, { sub: phone.sub });
  assert.deepEqual(await wakeCron(e, Date.parse('2027-07-01T05:15:00Z')), { skip: 'time' });
  assert.equal((await wakeCron(e, Date.parse('2027-07-01T05:30:00Z'))).sent, 1);
});

test('signed with the hub\'s key, for the push service it goes to', async () => {
  reset();
  const e = await env(), phone = await device('phone');
  await call(e, CODE, { sub: phone.sub, hello: true });
  const [, t, k] = net.sent[0].headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/), [h, b, s] = t.split('.');
  const claims = JSON.parse(new TextDecoder().decode(b64uToBytes(b)));
  assert.equal(k, VAPID.VAPID_PUBLIC_KEY);
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.match(claims.sub, /^https:/);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, VAPID.pub, b64uToBytes(s), enc.encode(h + '.' + b)));
});

test('a device that is away is tried again, one that is gone is forgotten', async () => {
  reset();
  const e = await env(), a = await device('a'), b = await device('b'), c = await device('c');
  for (const d of [a, b, c]) await call(e, CODE, { sub: d.sub });
  net.status = { [a.sub.endpoint]: 'down', [b.sub.endpoint]: 410 };
  assert.deepEqual(await wakeCron(e, at('07:30')), { sent: 1, gone: 1, later: 1 });
  net.sent = []; net.status = {};
  assert.deepEqual(await wakeCron(e, at('07:45')), { sent: 1, gone: 0, later: 0 });
  assert.deepEqual(net.sent.map((s) => s.url), [a.sub.endpoint]);
  assert.equal((await e.HUB_KV.get(LAST_KEY, 'json')).done.length, 2);
});

test('no song: it still goes', async () => {
  reset();
  const e = await env(false), phone = await device('phone');
  await call(e, CODE, { sub: phone.sub });
  assert.equal((await wakeCron(e, at('07:30'))).sent, 1);
  assert.deepEqual(await phone.read(net.sent[0].body), { date: '2026-12-29', song: null });
});

test('turning on shows one at once, turning off ends it', async () => {
  reset();
  const e = await env(), phone = await device('phone');
  assert.deepEqual(await (await call(e, CODE)).json(), { at: '07:30', key: VAPID.VAPID_PUBLIC_KEY });
  assert.deepEqual(await (await call(e, CODE, { sub: phone.sub, hello: true })).json(), { ok: true, sent: true });
  assert.equal(net.sent.length, 1);
  assert.equal((await e.HUB_KV.get(LAST_KEY)), null, 'the one of 7:30 still comes');
  assert.deepEqual(await (await call(e, CODE + '/off', { endpoint: phone.sub.endpoint })).json(), { ok: true });
  assert.deepEqual(await wakeCron(e, at('07:30')), { skip: 'nobody' });
});

test('only his code, only real push services, only when set up', async () => {
  reset();
  const e = await env(), phone = await device('phone');
  assert.equal((await call(e, 'zzzzzzzz12345678', { sub: phone.sub })).status, 404);
  assert.equal((await call(e, 'short', { sub: phone.sub })).status, 400);
  for (const endpoint of ['https://evil.example/x', 'http://web.push.apple.com/x', 'https://web.push.apple.com.evil.example/x', 'https://evilpush.apple.com/x']) assert.equal(cleanSub({ ...phone.sub, endpoint }), null, endpoint);
  assert.ok(cleanSub({ ...phone.sub, endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/x' }));
  assert.equal((await call(e, CODE, 'nonsense')).status, 400);
  assert.equal((await call(e, CODE, { sub: { endpoint: phone.sub.endpoint } })).status, 400);
  assert.equal((await call(e, CODE + '/what', { sub: phone.sub })).status, 404);
  assert.equal((await call(e, CODE + '/off', undefined, 'GET')).status, 405);
  delete e.VAPID_PRIVATE_KEY;
  assert.equal((await call(e, CODE, { sub: phone.sub })).status, 503);
  assert.deepEqual(await wakeCron(e, at('07:30')), { skip: 'not set up' });
  assert.equal(net.sent.length, 0);
});

test('the encryption gives the example of RFC 8291', async () => {
  const body = await encryptPayload('When I grow up, I want to be a watermelon', 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg', {
    publicKey: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  });
  assert.equal(bytesToB64u(body), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});
