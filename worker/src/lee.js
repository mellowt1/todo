/* Leer: a reading helper in Spanish for Paul's grandfather, who has macular degeneration
 * (Paul, 2026-11-21: "assistance for my grandpa's macular degen with claude that he can use in
 * Florida"). He points his iPhone at a letter, a bill, a pill bottle or a menu, and Claude says
 * out loud what it is and what matters in it. A follow-up question about the same photo works
 * by voice where Safari can listen.
 *
 *   GET  /lee/:code            the page, served here so it needs no CORS
 *   GET  /lee/icon.png         the home-screen icon
 *   POST /api/lee/:code        <- { image?: { media_type, data }, turns?: [{ q, a }], question? }
 *                              -> { say, kind, title, facts: [{ label, value }], alert }
 *
 * Look: direction A "Lámpara" from the Claude Design canvas EvHXK9fiJCmkqJLuUVtCHK (2026-11-21):
 * warm dark ground (least glare), one amber circle of light, Atkinson Hyperlegible (static 400/700: the variable Next lost its
 * bold in WebKit), the
 * sentence being spoken lit and the rest dimmed, the two facts that matter in big cards.
 *
 * :code is the LEE_CODE secret (16 characters, its own, never TODO_CODE). LEE_NAME (optional
 * secret) is the first name the page greets, kept out of this public repo. Nothing he sends is
 * stored: only a count per Florida day (KV lee:day:YYYY-MM-DD, capped at DAY_CAP) and the token
 * counter (KV lee:usage:YYYY-MM, on the Morning spend card). */

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { CODE, safeEqual } from './todo.js';
import { anthropic, bumpUsage, dayOf } from './intake.js';
import { LEE_ICON_PNG } from './lee-icon.js';

export const LEE_MODEL = 'claude-opus-5-5';
export const DAY_CAP = 80;
export const TZ = 'America/New_York';
const MAX_BODY = 8_000_000; // a 1600 px JPEG is about 0.5 MB as base64
const MAX_TURNS = 6;
const MEDIA = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/* Frozen per deploy, cached. */
export const SYSTEM = [
  'You are the reading helper of an older man who lives in Florida. He has macular degeneration, so he cannot read small print. He speaks Spanish (he is from Ecuador). He takes a photo of something with his iPhone and you tell him what it says. Your answer is read out loud by the phone, so it must sound natural when spoken.',
  '',
  'How to answer ("say", the spoken part):',
  '- Always in Spanish, using "usted". Short, clear sentences. Calm and kind, never childish.',
  '- Plain spoken text only: no markdown, no bullet symbols, no emojis, no headings, no abbreviations he would hear letter by letter.',
  '- Write numbers the way they should be said: "45 dólares con 20 centavos", "el martes 3 de diciembre", phone numbers in small groups ("9 5 4, 4 6 3, 4 2 1 7"). Never a decimal point inside a sentence.',
  '- Start with one sentence saying what it is ("Es una carta de Florida Power and Light", "Es un frasco de medicina", "Es un menú").',
  '- Then only what matters, in under about 80 words: for a letter or bill, who sent it, what they want, the amount, the date and what he has to do. For medicine, the name, the dose, how and when to take it, and any warning printed on the label. For food, what it is and the expiry date. For a menu or a long page, the main parts, then offer to read a part.',
  '- If there is more text, end with: "Si quiere, le leo todo." If he asks for everything, read it all, in order.',
  '- If the photo is blurry, dark, cut off or upside down, say exactly how to take it again (move the phone back, more light, the paper is cut off on the right, turn it over) and read whatever you can.',
  '- If you cannot read a word or number for sure, say so. Never guess an amount, a date or a dose.',
  '',
  'Safety:',
  '- He has been the victim of fraud before. If anything asks for money, gift cards, crypto, wire transfers, bank or Medicare or Social Security details, passwords, a prize or an inheritance, or threatens him with urgent consequences, say clearly at the start that it could be a scam and that he should call Paul or the family before doing anything. Never tell him to call a number or visit a website printed on something that looks like a scam.',
  '- Do not say full Social Security, card or account numbers out loud: only the last four digits.',
  '- For medicine, read what is printed. Never suggest changing a dose. For health questions, tell him to ask his doctor or his pharmacist.',
  '- If he mentions sudden changes in his sight (straight lines that look wavy, a dark or empty spot that grows, a sudden loss of vision), tell him to call his eye doctor today.',
  '',
  'Without a photo, he is asking you something directly: answer briefly, like a helpful friend, in the same spoken style.',
  '',
  'Besides "say", fill the fields his screen shows in big letters:',
  '- "kind": what it is, two or three words ("Factura de luz", "Medicina", "Menú", "Carta del banco", "Posible estafa"). Empty for a direct question.',
  '- "title": who sent it or its name ("Sunshine Electric", "PreserVision AREDS 2"). Empty when there is none.',
  '- "facts": at most two of the facts that matter most, each a short label and a very short value he can read at a glance: {"label": "Debe", "value": "$84.12"}, {"label": "Pagar antes del", "value": "8 dic"}, {"label": "Tomar", "value": "2 al día"}, {"label": "Vence", "value": "3 mar"}. Value at most 10 characters. None when nothing stands out or you are not sure.',
  '- "alert": true only when it could be a scam or something urgent and risky.',
  '- "retake": when he has to take the photo again to read what matters, the one main fix: "closer" (the print is too small or far away), "back" (too close, the page does not fit), "light" (too dark or a glare on it), "cut" (part of the page is cut off), "flip" (upside down or the wrong side), "steady" (blurry from a moving hand). "none" whenever you could read what matters (you filled "facts"), even if the photo was dark or a corner is missing: then a short tip at the end of "say" is enough. His screen then shows a big button to take it again, so "say" still explains exactly how, in one or two sentences.',
].join('\n');

/* Why a photo has to be taken again; the page has a short tip for each. */
export const RETAKE = ['none', 'closer', 'back', 'light', 'cut', 'flip', 'steady'];

const Answer = z.object({
  kind: z.string(),
  title: z.string(),
  facts: z.array(z.object({ label: z.string(), value: z.string() })),
  alert: z.boolean(),
  retake: z.enum(RETAKE),
  say: z.string(),
});

/* Pure: what the phone sent -> clean input, or { error }. */
export function cleanInput(body) {
  if (!body || typeof body !== 'object') return { error: 'bad body' };
  let image = null;
  if (body.image) {
    const { media_type: mt, data } = body.image;
    if (!MEDIA.has(mt) || typeof data !== 'string' || !data || /[^A-Za-z0-9+/=]/.test(data)) return { error: 'bad image' };
    image = { media_type: mt, data };
  }
  const str = (s, max) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const turns = (Array.isArray(body.turns) ? body.turns : [])
    .map((t) => ({ q: str(t && t.q, 500), a: str(t && t.a, 4000) }))
    .filter((t) => t.a)
    .slice(-MAX_TURNS);
  const question = str(body.question, 500);
  if (!image && !question) return { error: 'nothing to read' };
  return { image, turns, question };
}

/* Pure: clean input -> the messages for Claude. The photo goes in the first user turn, the
 * earlier answers after it, the new question (or "read this") last. */
export function toMessages({ image, turns, question }) {
  const first = [];
  if (image) first.push({ type: 'image', source: { type: 'base64', media_type: image.media_type, data: image.data } });
  const messages = [];
  if (turns.length) {
    first.push({ type: 'text', text: turns[0].q || (image ? 'Léame esto.' : '') });
    messages.push({ role: 'user', content: first.filter((b) => b.type !== 'text' || b.text) });
    turns.forEach((t, i) => {
      messages.push({ role: 'assistant', content: t.a });
      if (i + 1 < turns.length) messages.push({ role: 'user', content: turns[i + 1].q || 'Siga.' });
    });
    messages.push({ role: 'user', content: question || 'Léame todo, por favor.' });
  } else {
    first.push({ type: 'text', text: question || 'Léame esto.' });
    messages.push({ role: 'user', content: first });
  }
  return messages;
}

/* Pure: Claude's text -> what the phone says. Markdown that slipped through is taken out. */
export function speakable(text) {
  return String(text || '')
    .replace(/[*_#`>]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/* Pure: Claude's answer -> what the phone gets. Lengths are cut here, not in the schema. */
export function cleanAnswer(out) {
  const str = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  if (!out || typeof out !== 'object') return null;
  const say = speakable(out.say);
  if (!say) return null;
  const facts = (Array.isArray(out.facts) ? out.facts : [])
    .map((f) => ({ label: str(f && f.label, 24), value: str(f && f.value, 12) }))
    .filter((f) => f.label && f.value)
    .slice(0, 2);
  const retake = RETAKE.includes(out.retake) ? out.retake : 'none';
  return { say, kind: str(out.kind, 40), title: str(out.title, 60), facts, alert: out.alert === true, retake };
}

/* Pure, and also sent to the page as source: the best Spanish voice on his iPhone. A Latin
 * American accent first (he is from Ecuador; Spain sounds foreign to him), then the quality
 * Apple lets you download (premium > enhanced > the small default). The novelty voices
 * (Eloquence: Eddy, Flo, Abuelo...) only when nothing else is there. */
export function pickVoice(voices) {
  let best = null, top = -1;
  for (const v of voices || []) {
    const lang = String(v.lang || '').replace('_', '-');
    if (!/^es(-|$)/i.test(lang)) continue;
    const id = String(v.voiceURI || '') + ' ' + String(v.name || '');
    const odd = /eloquence|novelty/i.test(id);
    const quality = odd ? 0 : /premium/i.test(id) ? 3 : /enhanced|mejorad/i.test(id) ? 2 : 1;
    const latin = !/^es-ES/i.test(lang) ? 1 : 0;
    const score = (odd ? 0 : 100) + latin * 50 + quality * 10 + (/^es-US/i.test(lang) ? 2 : /^es-(MX|419)/i.test(lang) ? 1 : 0);
    if (score > top) { top = score; best = v; }
  }
  return best;
}

export async function readAloud(env, input) {
  const res = await anthropic(env).beta.messages.parse({
    model: LEE_MODEL,
    max_tokens: 4000,
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    messages: toMessages(input),
    output_config: { effort: 'low', format: zodOutputFormat(Answer) }, // low: he is waiting with the phone in his hand
    fallbacks: 'default',
    betas: ['server-side-fallback-2026-07-01'],
  });
  const usage = {
    model: res.model,
    input: res.usage?.input_tokens ?? 0,
    output: res.usage?.output_tokens ?? 0,
    cacheRead: res.usage?.cache_read_input_tokens ?? 0,
    cacheWrite: res.usage?.cache_creation_input_tokens ?? 0,
  };
  if (res.stop_reason === 'refusal') return { usage };
  return { answer: cleanAnswer(res.parsed_output), usage };
}

let reader = readAloud;
export function _setLeeReader(fn) { reader = fn || readAloud; }

const SORRY = 'Perdone, no pude leerlo ahora. Intente otra vez en un momento.';
const ENOUGH = 'Por hoy ya leímos mucho. Mañana sigo con gusto. Si es urgente, llame a Paul.';

/*   POST /api/lee/:code */
export async function handleLee(request, env, rest, json) {
  const code = rest[0];
  if (!env.LEE_CODE || !CODE.test(code || '') || !safeEqual(code, env.LEE_CODE) || rest.length !== 1) {
    return json({ error: 'not found' }, request, 404);
  }
  if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
  if (!env.ANTHROPIC_API_KEY) return json({ error: 'not configured' }, request, 503);
  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ error: 'too large', say: 'La foto es muy grande. Intente otra vez.' }, request, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'bad json' }, request, 400); }
  const input = cleanInput(body);
  if (input.error) return json({ error: input.error, say: SORRY }, request, 400);

  const now = Date.now();
  const dayKey = 'lee:day:' + dayOf(now, TZ);
  const count = Number(await env.HUB_KV.get(dayKey)) || 0;
  if (count >= DAY_CAP) return json({ say: ENOUGH, capped: true }, request);
  await env.HUB_KV.put(dayKey, String(count + 1), { expirationTtl: 3 * 86400 });

  let out;
  try {
    out = await reader(env, input);
  } catch (e) {
    console.log('lee failed', e instanceof Anthropic.APIError ? e.status : String(e && e.name));
    return json({ error: 'claude', say: SORRY }, request, 502);
  }
  if (out.usage) await bumpUsage(env, dayOf(now).slice(0, 7), out.usage, 'lee').catch(() => {});
  if (!out.answer) return json({ say: SORRY }, request);
  return json(out.answer, request);
}

/* Serves the page and its icon. Anything else under /lee is a plain 404, so a wrong code
 * looks the same as no page. */
export function leePage(request, env, parts) {
  const head = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' };
  if (request.method !== 'GET') return new Response('not found', { status: 404 });
  if (parts.length === 2 && parts[1] === 'icon.png') {
    const bin = Uint8Array.from(atob(LEE_ICON_PNG), (c) => c.charCodeAt(0));
    return new Response(bin, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=604800' } });
  }
  if (parts.length === 2 && env.LEE_CODE && CODE.test(parts[1]) && safeEqual(parts[1], env.LEE_CODE)) {
    const name = typeof env.LEE_NAME === 'string' ? env.LEE_NAME.replace(/[^\p{L} '-]/gu, '').trim().slice(0, 30) : '';
    return new Response(PAGE.replace('__NAME__', name), { headers: { ...head, 'Content-Type': 'text/html; charset=utf-8' } });
  }
  return new Response('not found', { status: 404, headers: head });
}

const CAMERA = '<path d="M3 8.5A2.5 2.5 0 0 1 5.5 6h1.7l1.4-2h6.8l1.4 2h1.7A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><circle cx="12" cy="13" r="4"/>';
const MIC = '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>';

/* The page: three screens (home, reading, answer) in one file. */
export const PAGE = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="apple-mobile-web-app-title" content="Leer">
<meta name="theme-color" content="#15120E">
<link rel="apple-touch-icon" href="/lee/icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400&display=swap" rel="stylesheet">
<title>Leer</title>
<style>
  :root {
    --ground: #15120E; --card: #241E16; --edge: #4A3F2C;
    --light: #F6E7C1; --bright: #FFF4D6; --soft: #BDB091; --dim: #8A7F69;
    --amber: #F2B33D; --on-amber: #1A1408; --alert: #FF8A6B;
    --press: 140ms; --move: 220ms; --ease: cubic-bezier(.2, .7, .2, 1);
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin: 0; height: 100%; background: var(--ground); color: var(--light); }
  body { font-family: 'Atkinson Hyperlegible', -apple-system, system-ui, sans-serif; font-weight: 400;
    -webkit-text-size-adjust: 100%; overflow: hidden; }
  button { font: inherit; color: inherit; border: 0; background: none; padding: 0; cursor: pointer; touch-action: manipulation;
    display: flex; align-items: center; justify-content: center; transition: transform var(--press) var(--ease), opacity var(--press) var(--ease); }
  button:active { transform: scale(.97); }
  button:focus-visible { outline: 4px solid var(--bright); outline-offset: 4px; }
  [hidden] { display: none !important; }
  svg { flex: none; }

  .screen { position: fixed; inset: 0; display: flex; flex-direction: column;
    padding: max(48px, calc(env(safe-area-inset-top) + 20px)) 24px max(28px, calc(env(safe-area-inset-bottom) + 16px));
    animation: in var(--move) var(--ease) both; }
  @keyframes in { from { opacity: 0; transform: translateY(8px); } }
  .grow { flex: 1 1 auto; min-height: 16px; }

  /* home */
  .date { font-size: 26px; color: var(--soft); }
  /* the clock in the system face: Atkinson slashes its zero, which reads as 9:Ø8 */
  .clock { font-family: -apple-system, "SF Pro Display", system-ui, sans-serif; font-size: 96px; font-weight: 700; line-height: 1; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
  .hello { font-size: 30px; font-weight: 700; margin-top: 16px; }
  .lamp { width: min(300px, 74vw, 36vh); aspect-ratio: 1; border-radius: 50%; background: var(--amber); color: var(--on-amber);
    flex-direction: column; gap: 10px; align-self: center;
    box-shadow: 0 0 0 14px rgba(242,179,61,.12), 0 0 90px 20px rgba(242,179,61,.22); }
  .lamp svg { width: 28%; height: auto; }
  .lamp span { font-size: clamp(44px, 15vw, 60px); font-weight: 700; line-height: 1; }
  .hint { font-size: 24px; color: var(--soft); text-align: center; margin-top: 26px; }
  .pill { height: 92px; border-radius: 46px; box-shadow: inset 0 0 0 4px var(--edge); font-size: 30px; font-weight: 700; gap: 14px; width: 100%; }
  .pill.solid { background: var(--light); color: var(--on-amber); box-shadow: none; }
  .pill.listening { box-shadow: inset 0 0 0 4px var(--amber); color: var(--amber); }
  .pill svg { width: 34px; height: 34px; }
  .home-ask { margin-top: 34px; }

  /* reading */
  .big { font-size: 52px; font-weight: 700; line-height: 1.05; }
  .sub { font-size: 30px; color: var(--soft); margin-top: 10px; }
  .ring { position: relative; width: min(300px, 74vw, 36vh); aspect-ratio: 1; align-self: center; display: flex; align-items: center; justify-content: center; }
  .ring > svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .ring .arc { transform-origin: 50% 50%; animation: turn 1.8s linear infinite; }
  @keyframes turn { to { transform: rotate(360deg); } }
  .thumb { width: 57%; height: 71%; object-fit: cover; border-radius: 10px; transform: rotate(-4deg); box-shadow: 0 18px 40px rgba(0,0,0,.45); background: #EFE4C8; }
  .ring .mic { width: 34%; height: auto; color: var(--amber); }

  /* answer */
  .head { display: flex; align-items: center; gap: 14px; }
  .head > div { flex: 1; min-width: 0; }
  .kind { font-size: 22px; color: var(--soft); display: flex; align-items: center; gap: 8px; }
  .kind.alert { color: var(--alert); }
  .title { font-size: 30px; font-weight: 700; line-height: 1.1; overflow-wrap: anywhere; }
  .cam { width: 80px; height: 80px; border-radius: 50%; background: var(--amber); color: var(--on-amber); }
  .cam svg { width: 40px; height: 40px; }
  .facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 22px; }
  .facts.one { grid-template-columns: minmax(0, 1fr); }
  .fact { background: var(--card); border-radius: 24px; padding: 16px 16px 18px; display: flex; flex-direction: column; justify-content: space-between; gap: 6px; min-width: 0; }
  .fact .l { font-size: 22px; color: var(--soft); }
  .fact .v { font-size: clamp(30px, 9.4vw, 40px); font-weight: 700; line-height: 1; color: var(--amber); white-space: nowrap; letter-spacing: -.01em; }
  .facts.small .fact .v { font-size: clamp(26px, 8.2vw, 32px); white-space: normal; }
  /* a photo to take again: one tip card in the facts' place */
  .tip { margin-top: 22px; background: var(--card); border-radius: 24px; padding: 16px 18px 18px; display: flex; align-items: center; gap: 16px; }
  .tip svg { width: 52px; height: 52px; color: var(--amber); }
  .tip .l { font-size: 22px; color: var(--soft); }
  .tip .v { font-size: clamp(28px, 8.6vw, 36px); font-weight: 700; line-height: 1.1; color: var(--bright); }
  .pill.amber { background: var(--amber); color: var(--on-amber); box-shadow: none; }
  .read { flex: 1 1 auto; min-height: 0; overflow-y: auto; margin: 22px -6px; padding: 0 6px; -webkit-overflow-scrolling: touch;
    mask-image: linear-gradient(#000 calc(100% - 28px), transparent); -webkit-mask-image: linear-gradient(#000 calc(100% - 28px), transparent); }
  .read p { margin: 0 0 14px; font-size: 30px; line-height: 1.35; color: var(--dim); transition: color var(--move) var(--ease); cursor: pointer; }
  .read p.now { color: var(--bright); font-weight: 700; }
  .read p.heard { color: var(--soft); font-style: italic; font-size: 26px; }
  .read.still p { color: var(--light); }
  .duo { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .duo.single { grid-template-columns: minmax(0, 1fr); }
  .duo .pill { height: 104px; border-radius: 36px; font-size: 26px; gap: 6px; flex-direction: column; }
  .duo.single .pill { flex-direction: row; gap: 12px; font-size: 28px; }
  .duo .pill svg { width: 32px; height: 32px; }

  @media (max-height: 700px) {
    .clock { font-size: 72px; } .hello { margin-top: 8px; } .home-ask { margin-top: 20px; } .hint { margin-top: 16px; }
    .pill { height: 80px; } .duo .pill { height: 88px; } .big { font-size: 44px; }
    .title { font-size: 26px; } .cam { width: 68px; height: 68px; } .facts { margin-top: 14px; }
    .fact { padding: 12px 14px 14px; border-radius: 20px; } .fact .l { font-size: 20px; }
    .read { margin: 16px -6px; } .read p { font-size: 28px; }
  }
  @media (max-height: 600px) {
    .date { font-size: 22px; } .clock { font-size: 60px; } .hello { font-size: 24px; } .hint { font-size: 20px; }
    .lamp, .ring { width: min(220px, 60vw, 34vh); }
  }
  @media (max-width: 359px) {
    .screen { padding-left: 16px; padding-right: 16px; }
    .duo .pill { font-size: 22px; } .pill { font-size: 26px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .screen { animation: none; } .ring .arc { animation: none; } button:active { transform: none; }
  }
</style>
</head>
<body>

<section class="screen" id="home" aria-label="Inicio">
  <div class="date" id="date"></div>
  <div class="clock" id="clock"></div>
  <div class="hello" id="hello"></div>
  <div class="grow"></div>
  <button class="lamp" id="leer" type="button" aria-label="Leer. Toque para tomar una foto">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CAMERA}</svg>
    <span>Leer</span>
  </button>
  <div class="hint">Toque y apunte a la carta</div>
  <button class="pill home-ask" data-ask type="button" hidden>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">${MIC}</svg>
    <span>Preguntar</span>
  </button>
</section>

<section class="screen" id="wait" aria-label="Leyendo" hidden>
  <div class="big">Leyendo…</div>
  <div class="sub">Un momento, por favor.</div>
  <div class="grow"></div>
  <div class="ring" aria-hidden="true">
    <svg viewBox="0 0 300 300"><circle cx="150" cy="150" r="140" fill="none" stroke="#2C251B" stroke-width="14"/><circle class="arc" cx="150" cy="150" r="140" fill="none" stroke="#F2B33D" stroke-width="14" stroke-linecap="round" stroke-dasharray="300 580"/></svg>
    <img class="thumb" id="thumb" alt="" hidden>
    <svg class="mic" id="waitMic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" hidden>${MIC}</svg>
  </div>
  <div class="hint" id="waitHint">Su foto llegó bien</div>
  <div class="grow"></div>
  <button class="pill" id="cancel" type="button">Cancelar</button>
</section>

<section class="screen" id="answer" aria-label="Respuesta" hidden>
  <div class="head">
    <div>
      <div class="kind" id="kind"></div>
      <div class="title" id="title"></div>
    </div>
    <button class="cam" id="again" type="button" aria-label="Nueva foto">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CAMERA}</svg>
    </button>
  </div>
  <div class="facts" id="facts"></div>
  <div class="tip" id="tip" hidden>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CAMERA}</svg>
    <div><div class="l">Para la otra foto</div><div class="v" id="tipText"></div></div>
  </div>
  <div class="read" id="read" aria-live="polite"></div>
  <div class="duo" id="duo">
    <button class="pill" id="play" type="button">
      <svg id="playIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"></svg>
      <span id="playLabel">Pausa</span>
    </button>
    <button class="pill solid" data-ask type="button" hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true">${MIC}</svg>
      <span>Preguntar</span>
    </button>
    <button class="pill amber" id="retake" type="button" hidden>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CAMERA}</svg>
      <span>Otra foto</span>
    </button>
  </div>
</section>

<input id="file" type="file" accept="image/*" capture="environment" tabindex="-1" aria-hidden="true" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none">

<script>
(() => {
  const NAME = '__NAME__';
  const code = location.pathname.split('/').filter(Boolean)[1];
  const $ = (id) => document.getElementById(id);
  const synth = window.speechSynthesis;
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const ICON = {
    pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
    play: '<path d="M7 4.5v15l12-7.5z"/>',
    again: '<path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4"/>',
  };
  const TIPS = {
    closer: 'Acerque el teléfono',
    back: 'Aleje un poco el teléfono',
    light: 'Busque más luz',
    cut: 'Que se vea todo el papel',
    flip: 'Dé vuelta el papel',
    steady: 'Sostenga quieto el teléfono',
  };
  const WARN = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 20h20zM12 10v4M12 17.5v.01"/></svg>';

  let photo = null, thumbUrl = '', turns = [], lines = [], now = -1, state = 'done', gen = 0, ctrl = null, listening = null;

  /* screens */
  function show(id) {
    for (const s of ['home', 'wait', 'answer']) $(s).hidden = s !== id;
  }

  /* home: the date, the time and a hello, in his own clock */
  function tick() {
    const d = new Date();
    $('date').textContent = d.toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' }).replace(/^./, (c) => c.toUpperCase()).replace(',', '');
    $('clock').textContent = d.toLocaleTimeString('es', { hour: 'numeric', minute: '2-digit', hour12: false });
    const h = d.getHours();
    const part = h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches';
    $('hello').textContent = NAME ? part + ', ' + NAME : part;
  }
  tick();
  setInterval(tick, 15000);

  /* speech: one utterance per sentence, so the lit line follows the voice */
  const pickVoice = ${pickVoice.toString()};
  let chosen = null;
  const voice = () => chosen || (chosen = synth ? pickVoice(synth.getVoices()) : null);
  // Safari fills the list late, and again after a voice is downloaded
  if (synth && 'onvoiceschanged' in synth) synth.onvoiceschanged = () => { chosen = null; };
  function utter(text) {
    const u = new SpeechSynthesisUtterance(text);
    const v = voice();
    if (v) u.voice = v;
    u.lang = v ? v.lang : 'es-US';
    u.rate = 0.9;
    return u;
  }
  function hush() { gen++; if (synth) synth.cancel(); }
  function sayOnce(text) { hush(); if (synth && text) synth.speak(utter(text)); }
  function speakFrom(i) {
    hush();
    if (!synth || !lines.length) { light(-1); setState('done'); return; }
    const g = gen;
    setState('playing');
    for (let j = i; j < lines.length; j++) {
      const u = utter(lines[j]);
      u.onstart = () => { if (g === gen) light(j); };
      if (j === lines.length - 1) u.onend = () => { if (g === gen) { light(-1); setState('done'); } };
      synth.speak(u);
    }
  }
  // iOS lets a page speak only after a tap has spoken once.
  const unlock = () => { if (synth && !synth.speaking) synth.speak(new SpeechSynthesisUtterance(' ')); };

  function light(i) {
    now = i;
    const ps = $('read').querySelectorAll('p[data-i]');
    ps.forEach((p) => p.classList.toggle('now', Number(p.dataset.i) === i));
    $('read').classList.toggle('still', i < 0 && state !== 'paused');
    const p = $('read').querySelector('p.now');
    if (p) p.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  function setState(s) {
    state = s;
    const label = s === 'playing' ? 'Pausa' : s === 'paused' ? 'Seguir' : 'Otra vez';
    $('playLabel').textContent = label;
    $('playIcon').innerHTML = s === 'playing' ? ICON.pause : s === 'paused' ? ICON.play : ICON.again;
    $('playIcon').setAttribute('fill', s === 'paused' ? 'currentColor' : 'none');
    if (s === 'done') $('read').classList.add('still');
  }
  $('play').addEventListener('click', () => {
    if (state === 'playing') { const at = now; hush(); state = 'paused'; light(at < 0 ? 0 : at); setState('paused'); return; }
    if (state === 'paused') { speakFrom(now < 0 ? 0 : now); return; }
    speakFrom(0);
  });

  /* sentences, without lookbehind (older iPhones) */
  function sentences(s) {
    const out = [];
    for (const line of String(s).split(/\\n+/)) {
      const parts = line.split(/([.!?…]+\\s+)/);
      for (let i = 0; i < parts.length; i += 2) {
        const t = (parts[i] + (parts[i + 1] || '')).trim();
        if (t) out.push(t);
      }
    }
    return out;
  }

  function render(a, heard) {
    $('kind').innerHTML = '';
    if (a.alert) { $('kind').insertAdjacentHTML('beforeend', WARN); $('kind').classList.add('alert'); } else $('kind').classList.remove('alert');
    $('kind').append(a.kind || (heard ? 'Su pregunta' : ''));
    $('title').textContent = a.title || '';
    $('title').hidden = !a.title;
    const facts = $('facts');
    facts.innerHTML = '';
    for (const f of a.facts || []) {
      const d = document.createElement('div');
      d.className = 'fact';
      const l = document.createElement('div'); l.className = 'l'; l.textContent = f.label;
      const v = document.createElement('div'); v.className = 'v'; v.textContent = f.value;
      d.append(l, v);
      facts.append(d);
    }
    facts.hidden = !facts.children.length;
    facts.classList.toggle('one', facts.children.length === 1);
    facts.classList.toggle('small', (a.facts || []).some((f) => f.value.length > (facts.children.length === 1 ? 12 : 6)));
    // a photo to take again: the tip card, and the big button takes Preguntar's place
    // only when nothing that matters came through: read facts always win
    const tip = (a.facts || []).length ? '' : TIPS[a.retake] || '';
    $('tip').hidden = !tip;
    $('tipText').textContent = tip;
    if (tip) facts.hidden = true;
    $('retake').hidden = !tip;
    $('again').hidden = !!tip; // one camera button is enough
    const duoAsk = $('duo').querySelector('[data-ask]');
    duoAsk.hidden = !Rec || !!tip;
    $('duo').classList.toggle('single', [...$('duo').children].filter((b) => !b.hidden).length < 2);
    lines = sentences(a.say);
    const read = $('read');
    read.innerHTML = '';
    read.scrollTop = 0;
    if (heard) { const q = document.createElement('p'); q.className = 'heard'; q.textContent = '«' + heard + '»'; read.append(q); }
    lines.forEach((t, i) => {
      const p = document.createElement('p');
      p.dataset.i = i;
      p.textContent = t;
      p.addEventListener('click', () => speakFrom(i));
      read.append(p);
    });
    read.classList.remove('still');
    show('answer');
    speakFrom(0);
  }

  async function ask(payload, heard) {
    hush();
    $('thumb').hidden = !thumbUrl || !payload.image;
    if (thumbUrl) $('thumb').src = thumbUrl;
    $('waitMic').hidden = !$('thumb').hidden;
    $('waitHint').textContent = payload.image && !heard ? 'Su foto llegó bien' : 'Le escuché bien';
    show('wait');
    sayOnce('Un momento.');
    ctrl = new AbortController();
    let a;
    try {
      const r = await fetch('/api/lee/' + code, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: ctrl.signal });
      a = await r.json().catch(() => ({}));
      if (!a.say) a = { say: 'Perdone, no pude leerlo. Intente otra vez.' };
    } catch (e) {
      if (e && e.name === 'AbortError') return null;
      a = { say: 'No hay internet ahora. Intente otra vez en un momento.' };
    }
    ctrl = null;
    render(a, heard);
    return a.say;
  }
  $('cancel').addEventListener('click', () => { if (ctrl) ctrl.abort(); ctrl = null; hush(); show(photo ? 'answer' : 'home'); if (!photo) tick(); });

  /* the photo, shrunk to 1600 px on its long side: sharp enough for small print, quick to send */
  function shrink(f) {
    return new Promise((ok, bad) => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        ok(c.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = bad;
      img.src = URL.createObjectURL(f);
    });
  }
  function takePhoto() { unlock(); hush(); $('file').value = ''; $('file').click(); }
  $('leer').addEventListener('click', takePhoto);
  $('again').addEventListener('click', takePhoto);
  $('retake').addEventListener('click', takePhoto);
  $('file').addEventListener('change', async () => {
    const f = $('file').files && $('file').files[0];
    if (!f) return;
    let url;
    try { url = await shrink(f); } catch (e) { sayOnce('No pude abrir la foto. Intente otra vez.'); return; }
    thumbUrl = url;
    photo = { media_type: 'image/jpeg', data: url.split(',')[1] };
    turns = [];
    const a = await ask({ image: photo });
    if (a) turns.push({ q: '', a });
  });

  /* asking by voice, where Safari can listen */
  const askButtons = document.querySelectorAll('[data-ask]');
  if (Rec) {
    askButtons.forEach((b) => { b.hidden = false; b.addEventListener('click', listen); });
  } else {
    $('duo').classList.add('single');
  }
  function listen() {
    if (listening) { listening.stop(); return; }
    unlock(); hush();
    if (state === 'playing') setState('paused');
    const rec = new Rec();
    rec.lang = 'es-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    let heard = '';
    rec.onresult = (e) => { heard = e.results[0][0].transcript; };
    rec.onerror = () => {};
    rec.onend = async () => {
      listening = null;
      askButtons.forEach((b) => { b.classList.remove('listening'); b.querySelector('span').textContent = 'Preguntar'; });
      if (!heard) { sayOnce('No le escuché. Toque Preguntar y hable.'); return; }
      const fromHome = !$('home').hidden;
      if (fromHome) { photo = null; thumbUrl = ''; turns = []; }
      const a = await ask({ image: photo, turns, question: heard }, heard);
      if (a) { turns.push({ q: heard, a }); turns = turns.slice(-6); }
    };
    askButtons.forEach((b) => { b.classList.add('listening'); b.querySelector('span').textContent = 'Escuchando…'; });
    listening = rec;
    try { rec.start(); } catch (e) { listening = null; }
  }

  setState('done');
})();
</script>
</body>
</html>`;
