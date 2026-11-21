// Leer: the reading helper. No network: the reader is swapped.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { _setLeeReader, cleanInput, toMessages, speakable, cleanAnswer, pickVoice, DAY_CAP } from '../src/lee.js';

const CODE = 'leeleelee2345678';
const memKV = () => { const m = new Map(); return { m, async get(k, t) { if (!m.has(k)) return null; return t === 'json' ? JSON.parse(m.get(k)) : m.get(k); }, async put(k, v) { m.set(k, v); } }; };
const env = (over = {}) => ({ LEE_CODE: CODE, TODO_CODE: 'abcdefgh23456789', HUB_KV: memKV(), ANTHROPIC_API_KEY: 'k', ...over });
const post = (e, path, body) => worker.fetch(new Request('https://hub.example/api/' + path, { method: 'POST', body: JSON.stringify(body) }), e);
const get = (e, path) => worker.fetch(new Request('https://hub.example/' + path), e);
const IMG = { media_type: 'image/jpeg', data: 'aGVsbG8=' };

afterEach(() => _setLeeReader(null));

test('cleanInput: needs a photo or a question, rejects odd images, keeps the last 6 turns', () => {
  assert.equal(cleanInput({}).error, 'nothing to read');
  assert.equal(cleanInput({ image: { media_type: 'image/svg+xml', data: 'x' } }).error, 'bad image');
  assert.equal(cleanInput({ image: { media_type: 'image/jpeg', data: 'a b' } }).error, 'bad image');
  const turns = Array.from({ length: 9 }, (_, i) => ({ q: 'q' + i, a: 'a' + i }));
  const out = cleanInput({ image: IMG, turns, question: '  ¿cuánto   es? ' });
  assert.equal(out.turns.length, 6);
  assert.equal(out.turns[0].q, 'q3');
  assert.equal(out.question, '¿cuánto es?');
});

test('toMessages: photo first, then the answers, the question last', () => {
  const one = toMessages({ image: IMG, turns: [], question: '' });
  assert.equal(one.length, 1);
  assert.equal(one[0].content[0].type, 'image');
  assert.equal(one[0].content[1].text, 'Léame esto.');
  const more = toMessages({ image: IMG, turns: [{ q: '', a: 'Es una carta.' }], question: '¿Cuánto debo?' });
  assert.deepEqual(more.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.equal(more[0].content[1].text, 'Léame esto.');
  assert.equal(more[2].content, '¿Cuánto debo?');
  const noPhoto = toMessages({ image: null, turns: [], question: '¿Qué hora es en Ecuador?' });
  assert.deepEqual(noPhoto[0].content, [{ type: 'text', text: '¿Qué hora es en Ecuador?' }]);
});

test('speakable: markdown out', () => {
  assert.equal(speakable('**Es una carta**\n\n- Debe 45 dólares'), 'Es una carta\nDebe 45 dólares');
});

test('cleanAnswer: two facts at most, empty ones dropped, no say is no answer', () => {
  const a = cleanAnswer({ say: '**Hola.**', kind: ' Medicina ', title: '', facts: [{ label: 'Tomar', value: '2 al día' }, { label: '', value: 'x' }, { label: 'Vence', value: '3 mar' }, { label: 'Más', value: '1' }], alert: 'yes' });
  assert.deepEqual(a, { say: 'Hola.', kind: 'Medicina', title: '', facts: [{ label: 'Tomar', value: '2 al día' }, { label: 'Vence', value: '3 mar' }], alert: false, retake: 'none' });
  assert.equal(cleanAnswer({ say: 'Más luz.', retake: 'light' }).retake, 'light');
  assert.equal(cleanAnswer({ say: 'x', retake: 'zoom' }).retake, 'none');
  assert.equal(cleanAnswer({ say: '  ' }), null);
  assert.equal(cleanAnswer(null), null);
});

test('pickVoice: Latin American first, then the downloaded quality, novelty voices last', () => {
  const v = (name, lang, voiceURI) => ({ name, lang, voiceURI });
  const spain = v('Mónica (premium)', 'es-ES', 'com.apple.voice.premium.es-ES.Monica');
  const small = v('Paulina', 'es-MX', 'com.apple.voice.compact.es-MX.Paulina');
  const good = v('Paulina (mejorada)', 'es-MX', 'com.apple.voice.enhanced.es-MX.Paulina');
  const grandpa = v('Abuelo', 'es-MX', 'com.apple.eloquence.es-MX.Grandpa');
  const en = v('Samantha', 'en-US', 'com.apple.voice.compact.en-US.Samantha');
  assert.equal(pickVoice([en, spain, small, good, grandpa]), good);
  assert.equal(pickVoice([en, spain, small, grandpa]), small);
  assert.equal(pickVoice([en, spain, grandpa]), spain);
  assert.equal(pickVoice([en, grandpa]), grandpa);
  assert.equal(pickVoice([en]), null);
  assert.equal(pickVoice(undefined), null);
});

test('the route: wrong code is a 404, the answer comes back, usage counted, no photo kept', async () => {
  const e = env();
  assert.equal((await post(e, 'lee/xxxxxxxxxxxxxxxx', { image: IMG })).status, 404);
  assert.equal((await post(env({ LEE_CODE: undefined }), `lee/${CODE}`, { image: IMG })).status, 404);
  let seen;
  _setLeeReader(async (_e, input) => { seen = input; return { answer: cleanAnswer({ say: 'Es una carta del banco.', kind: 'Carta del banco', title: 'Chase', facts: [{ label: 'Debe', value: '$12.00' }], alert: false }), usage: { model: 'claude-opus-5-5', input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } }; });
  const r = await post(e, `lee/${CODE}`, { image: IMG });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { say: 'Es una carta del banco.', kind: 'Carta del banco', title: 'Chase', facts: [{ label: 'Debe', value: '$12.00' }], alert: false, retake: 'none' });
  assert.equal(seen.image.data, IMG.data);
  const keys = [...e.HUB_KV.m.keys()];
  assert.ok(keys.some((k) => k.startsWith('lee:usage:')));
  assert.ok(keys.some((k) => k.startsWith('lee:day:')));
  assert.ok(![...e.HUB_KV.m.values()].some((v) => String(v).includes(IMG.data)));
});

test('the route: a bad body says sorry, the day cap says enough, a failure says sorry', async () => {
  const e = env();
  const bad = await post(e, `lee/${CODE}`, {});
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).say);
  _setLeeReader(async () => { throw new Error('boom'); });
  const fail = await post(e, `lee/${CODE}`, { question: 'hola' });
  assert.equal(fail.status, 502);
  assert.ok((await fail.json()).say);
  for (const [k] of e.HUB_KV.m) if (k.startsWith('lee:day:')) e.HUB_KV.m.set(k, String(DAY_CAP));
  _setLeeReader(async () => assert.fail('should not call Claude'));
  const capped = await (await post(e, `lee/${CODE}`, { question: 'hola' })).json();
  assert.equal(capped.capped, true);
});

test('the page: served only on the right code, icon is a PNG', async () => {
  const e = env();
  const page = await get(e, `lee/${CODE}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('Content-Type'), /text\/html/);
  const html = await page.text();
  assert.match(html, /<html lang="es">/);
  assert.match(html, /const NAME = '';/);
  assert.match(html, /const pickVoice = function pickVoice\(voices\)/);
  assert.match(html, /id="retake"/);
  const named = await (await get(env({ LEE_NAME: 'Ana<script>' }), `lee/${CODE}`)).text();
  assert.match(named, /const NAME = 'Anascript';/);
  assert.equal((await get(e, 'lee/xxxxxxxxxxxxxxxx')).status, 404);
  assert.equal((await get(e, 'lee')).status, 404);
  const icon = await get(e, 'lee/icon.png');
  assert.equal(icon.headers.get('Content-Type'), 'image/png');
  const b = new Uint8Array(await icon.arrayBuffer());
  assert.deepEqual([...b.slice(1, 4)], [80, 78, 71]);
});
