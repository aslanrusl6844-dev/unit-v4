import express, { Router } from 'express';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { SHOP_CATEGORIES } from '../config/shopCategories';
import { supportRouter } from './support.routes';
import { addStrike, answerPhoto, photoGate, phrase, preparePhoto } from '../services/assistantPhoto.service';
import { cityFrom, readChatAsk, saveAsk, saveChatAsk } from '../services/demand.service';
import { aiFetch, aiResting, budget, chatModel, countAnswer } from '../services/assistantAi.service';
import { lead, langOf, plainAnswer, plainPhrase, readQuestion, recall, remember, waitLeader } from '../services/assistantMemory.service';
import { MAX_AUDIO_BYTES, audioMime, transcribeAudio } from '../services/speechToText.service';
import {
  ChatMessage, REMIND_SKILL, remindOffer, buildSystemPrompt, fallbackRelatedSkus, skusFromToolResult, missingProductSkus, diverseSample, extractSkus, loadCatalog, matchShowcases, rankProducts, runAssistant,
} from '../services/assistant.service';

export const assistantRouter = Router();

// Свой x-app-key (роутер смонтирован раньше shopRouter, его проверка сюда не доходит).
assistantRouter.use((req, res, next) => {
  if (!env.shopAppKey) return res.status(503).json({ error: 'SHOP_APP_KEY не настроен' });
  if (req.header('x-app-key') !== env.shopAppKey) return res.status(401).json({ error: 'Неверный x-app-key' });
  next();
});

// Чат с живым оператором (ответы через Telegram-бот).
assistantRouter.use('/support', supportRouter);

/** Адрес клиента: за nginx сам req.ip — это 127.0.0.1, один на всех, и лимит стал бы общим. */
export function clientIp(req: { ip?: string; headers: Record<string, any> }): string {
  const ip = String(req.ip ?? '').replace(/^::ffff:/, '');
  if (ip && ip !== '127.0.0.1' && ip !== '::1') return ip;
  // Последний адрес дописывает наш nginx, предыдущие мог прислать сам клиент.
  const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',').pop()!.trim();
  return fwd || String(req.headers['x-real-ip'] ?? '').trim() || ip || 'x';
}

/** Телефоны одного оператора часто выходят с одного адреса, поэтому считаем по установке приложения. */
function clientOf(req: express.Request): string {
  const device = String(req.header('x-device-id') ?? '').replace(/[^\w-]/g, '').slice(0, 64);
  return device.length >= 8 ? `d:${device}` : `ip:${clientIp(req)}`;
}

// Считаем по телефону: у мобильного оператора тысячи людей выходят с одного адреса, и общий лимит закрыл бы Баурсака всем.
const DAY = 86_400_000;
const seenAt = new Map<string, number[]>();
function over(key: string, perMinute: number, perDay: number, now: number): boolean {
  const a = (seenAt.get(key) ?? []).filter((t) => now - t < DAY);
  const stop = a.length >= perDay || a.filter((t) => now - t < 60_000).length >= perMinute;
  if (!stop) a.push(now);
  seenAt.set(key, a);
  return stop;
}
export function tooOften(client: string, ip: string, now = Date.now()): boolean {
  if (seenAt.size > 50_000) for (const [k, v] of seenAt) if (now - v[v.length - 1] > 60_000 || seenAt.size > 200_000) seenAt.delete(k);
  if (client.startsWith('ip:')) return over(client, 20, 300, now);
  return over(client, 15, 200, now) || over(`net:${ip}`, 300, 20_000, now);
}
const limited = (req: express.Request) => tooOften(clientOf(req), clientIp(req));

// Одновременно думает не больше 40 вопросов, остальные ждут очереди. Не дождались — ответ без ИИ.
export const LANES = { max: 40, wait: 10_000 };
let busy = 0;
const line: Array<() => void> = [];
async function takeLane(): Promise<(() => void) | null> {
  const free = () => { busy--; line.shift()?.(); };
  if (busy >= LANES.max) {
    const ok = await new Promise<boolean>((r) => {
      const go = () => { clearTimeout(t); r(true); };
      const t = setTimeout(() => { const i = line.indexOf(go); if (i >= 0) line.splice(i, 1); r(false); }, LANES.wait);
      line.push(go);
    });
    if (!ok) return null;
  }
  busy++;
  let done = false;
  return () => { if (!done) { done = true; free(); } };
}

/**
 * Кнопки [[…]] собираем в один набор и отдаём в конце: приложение рисует только последний, и «Соединить с оператором» терялась.
 * «Напомнить» среди них лишнее, настоящую кнопку ставит сервер.
 */
export function quickFilter(out: (t: string) => void): { push: (t: string) => void; end: () => void } {
  let hold = '';
  const quick: string[] = [];
  const run = (last: boolean) => {
    hold = hold.replace(/\[\[([^\]]*)\]\]/g, (_m, list: string) => {
      for (const x of list.split('|').map((v) => v.trim())) if (x && !quick.includes(x) && !/напомн|еске сал|ескерт|remind/i.test(x)) quick.push(x);
      return '';
    });
    // «{{all:…}}» приложение показало бы текстом: метка подборки по-русски.
    hold = hold.replace(/\{\{\s*(?!витрина|все|напомнить)\p{L}+\s*:(?=[\s\d,]+\}\})/giu, '{{все:');
    const open = [hold.indexOf('[['), hold.indexOf('{{', hold.lastIndexOf('}}') + 1)].filter((i) => i >= 0);
    let at = open.length ? Math.min(...open) : -1;
    if (at < 0 && /[[{]$/.test(hold)) at = hold.length - 1;
    const ready = last || at < 0 ? hold : hold.slice(0, at);
    hold = hold.slice(ready.length);
    if (ready) out(ready);
  };
  return { push: (t) => { hold += t; run(false); }, end: () => { run(true); if (quick.length) out(`\n[[${quick.slice(0, 6).join(' | ')}]]`); } };
}

export function stripUiMarkers(text: string): string {
  return text.replace(/\{\{\s*(?:все|напомнить):[^}]*\}\}/g, '').replace(/\[\[[^\]]*\]\]/g, '').trim();
}

export function sanitizeMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const out = raw
    .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    // Служебные маркеры приложения (подборка {{все:…}}, кнопки [[…]]) модели не нужны.
    .map((m: any) => ({ role: m.role as 'user' | 'assistant', content: stripUiMarkers(String(m.content)).slice(0, 2000) }))
    .filter((m) => m.content.trim())
    .slice(-20);
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

/** Приложение 4.65+ рисует под ответом кнопку «Напомнить, когда появится». Старым её не обещаем. */
const canRemind = (req: express.Request) => req.header('x-app-remind') === '1';

/**
 * Голосовое сообщение (как в WhatsApp): тело запроса — сам файл (audio/mp4, до ~4 МБ), в ответ {text}.
 * Дальше приложение отправляет этот текст Баурсаку обычным запросом.
 */
assistantRouter.post('/transcribe', express.raw({ type: () => true, limit: MAX_AUDIO_BYTES }), async (req, res) => {
  if (limited(req)) return res.status(429).json({ error: 'Слишком часто, подождите минуту' });
  const audio = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (audio.length < 800) return res.status(400).json({ error: 'Пустая запись' });
  try {
    const t0 = Date.now();
    const lang = String(req.header('x-app-lang') ?? '').slice(0, 5).toLowerCase() || null;
    const text = await transcribeAudio({ audio, mime: audioMime(req.header('content-type')), lang });
    logger.info({ ms: Date.now() - t0, bytes: audio.length, chars: text.length }, 'assistant transcribe ok');
    res.json({ text });
  } catch (e: any) {
    logger.error({ err: e }, 'assistant transcribe error');
    res.status(502).json({ error: 'Не удалось распознать голос, попробуйте ещё раз' });
  }
});

/**
 * Фото покупателя: { image: base64 (jpeg/png/webp), text? } → поток событий:
 * stage {stage: look|search}, delta {text}, photo {verdict, matches: [{sku, level}], note}, done | error.
 * Снимок не сохраняем; в логе — только вердикт.
 */
assistantRouter.post('/photo', async (req, res) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'Ассистент пока не подключён (нет ANTHROPIC_API_KEY)' });
  if (limited(req)) return res.status(429).json({ error: 'Слишком часто, подождите минуту' });
  const lang = String(req.header('x-app-lang') ?? '').slice(0, 5).toLowerCase() || null;
  const client = clientOf(req);
  const gate = photoGate(client);
  const photo = gate === 'ok' ? await preparePhoto(req.body?.image) : null;

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const finish = (text: string, verdict: string, matches: unknown[] = [], note = '') => {
    send('photo', { verdict, matches, note });
    send('delta', { text });
    send('done', {});
    res.end();
  };
  if (gate !== 'ok') return finish(phrase(gate, lang), gate);
  if (!photo) return finish(phrase('bad_file', lang), 'bad_file');

  const appLang = lang ?? 'ru';
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  try {
    const t0 = Date.now();
    if (aiResting() || (await budget().catch(() => null))?.state === 'month') { void countAnswer('plain'); return finish(plainPhrase('photo', appLang), 'slow'); }
    const a = await answerPhoto({
      apiKey, photo, lang, text: typeof req.body?.text === 'string' ? req.body.text.trim() : '', catalog: await loadCatalog(),
      signal: ac.signal, onStage: (stage) => send('stage', { stage }),
    });
    if (a.verdict === 'explicit') addStrike(client);
    void countAnswer('ai');
    logger.info({ ms: Date.now() - t0, verdict: a.verdict, matches: a.matches.length }, 'assistant photo');
    // Такого товара нет — под ответом кнопка «Напомнить». Проверяем по каталогу ещё раз: вдруг он есть под другим фото.
    if (canRemind(req) && a.verdict === 'product' && a.product && !a.matches.some((m) => m.level === 'same')) {
      const offer = remindOffer(await loadCatalog(), { product: a.product });
      if (offer) send('remind', offer);
    }
    finish(a.text, a.verdict, a.matches, a.note);
    if (a.verdict === 'product' && a.product) {
      const found = a.matches.some((m) => m.level === 'same') ? 'yes' : a.matches.length ? 'similar' : 'no';
      await saveAsk({ source: 'photo', product: a.product, phrase: a.label, found, city: cityFrom(req.header('x-app-city')), client }).catch((err) => logger.warn({ err }, 'demand: фото не записано'));
    }
  } catch (e: any) {
    if (ac.signal.aborted) return void res.end();
    logger.error({ err: e }, 'assistant photo error');
    finish(plainPhrase('photo', appLang), 'slow');
  }
});

assistantRouter.post('/', async (req, res) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'Ассистент пока не подключён (нет ANTHROPIC_API_KEY)' });
  if (limited(req)) return res.status(429).json({ error: 'Слишком часто, подождите минуту' });
  const messages = sanitizeMessages(req.body?.messages);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return res.status(400).json({ error: 'Нужен хотя бы один вопрос' });

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const remind = canRemind(req), lang = String(req.header('x-app-lang') ?? '').slice(0, 5).toLowerCase() || null;
  const users = messages.filter((m) => m.role === 'user').map((m) => m.content);
  const question = users[users.length - 1];
  const note = (items: Awaited<ReturnType<typeof readChatAsk>>) => void saveChatAsk(items, { source: req.header('x-ask-by') === 'voice' ? 'voice' : 'chat', city: cityFrom(req.header('x-app-city')), client: clientOf(req) });
  let started = false, freeLane: (() => void) | null = null, leadDone: (() => void) | null = null;
  let whole: Awaited<ReturnType<typeof loadCatalog>> | null = null;
  /** Ответ целиком, без ИИ: из памяти, готовый или поиск по каталогу. */
  const reply = (text: string, offer: unknown) => {
    const bySku = new Map(whole!.items.map((p) => [p.sku, p]));
    send('delta', { text });
    send('products', { items: extractSkus(text).map((s) => bySku.get(s)).filter(Boolean).slice(0, 4) });
    if (offer) send('remind', offer);
    send('done', {});
  };
  const plain = () => { const p = plainAnswer(whole!, question, { lang, remind }); void countAnswer(p.kind); reply(p.text, p.offer); };

  try {
    whole = await loadCatalog();
    const { items: catalog, showcases } = whole;
    const q = readQuestion(users, lang);
    const known = async () => {
      const r = await recall(q, whole!, { lang, remind });
      if (!r) return false;
      void countAnswer(r.kind);
      reply(r.text, r.offer);
      note(r.asks);
      return true;
    };
    if (await known()) return;
    if (q.key && q.save) {
      leadDone = lead(q.key);
      // Тот же вопрос уже разбирают для другого покупателя — ждём его ответ.
      if (!leadDone) { await waitLeader(q.key); if (ac.signal.aborted || await known()) return; leadDone = lead(q.key); }
    }
    const money = await budget().catch(() => null);
    if (aiResting() || (money && money.state !== 'ok')) return plain();
    freeLane = await takeLane();
    if (ac.signal.aborted) return;
    if (!freeLane) return plain();

    const lastUsers = users.slice(-2).join(' ');
    // Названа витрина/бренд — сначала её товары, потом остальные совпадения.
    const named = matchShowcases(showcases, lastUsers).map((x) => x.title);
    const inNamed = named.length ? catalog.filter((p) => p.showcases?.some((t) => named.includes(t))) : [];
    let found = rankProducts(inNamed.length ? inNamed : catalog, lastUsers, 14);
    if (inNamed.length && found.length < 14) found = [...found, ...inNamed.filter((p) => !found.includes(p))].slice(0, 14);
    if (!found.length) found = diverseSample(catalog, 12);
    const system = buildSystemPrompt(found, [...SHOP_CATEGORIES], showcases) + (remind ? `\n${REMIND_SKILL}` : '');
    const toolSkus: string[] = [];
    let full = '';
    const say = quickFilter((t) => { started = true; full += t; send('delta', { text: t }); });
    await runAssistant({
      apiKey, model: chatModel(), system, messages, catalog: whole, signal: ac.signal, fetchImpl: aiFetch(),
      // Звёздочки markdown приложение не рисует — убираем их на лету.
      onDelta: (t) => { const c = t.replace(/\*/g, ''); if (c) say.push(c); },
      onToolResult: (name, result) => { if (name === 'search_products') toolSkus.push(...skusFromToolResult(result)); },
    });
    say.end();
    freeLane();
    if (!full.trim()) return plain();
    void countAnswer('ai');
    const add = (t: string) => { full += t; send('delta', { text: t }); };
    // Назвал товар без маркера — дописываем маркеры, чтобы у каждого была карточка с фото и корзиной.
    const bySku = new Map(catalog.map((p) => [p.sku, p]));
    const missing = missingProductSkus(full, catalog, Math.max(0, 4 - extractSkus(full).filter((s) => bySku.has(s)).length));
    if (missing.length) add(`\n${missing.map((s) => `{{${s}}}`).join(' ')}`);
    // Модель забыла {{все:…}} — собираем подборку сами, чтобы была кнопка «Смотреть все товары».
    const candidates = [...toolSkus.map((s) => bySku.get(s)).filter((p): p is (typeof catalog)[number] => !!p), ...rankProducts(catalog, lastUsers, 60), ...found];
    const related = fallbackRelatedSkus(full, candidates, catalog);
    if (related.length) add(`\n{{все:${related.join(',')}}}`);
    const cards = extractSkus(full).map((s) => bySku.get(s)).filter(Boolean).slice(0, 4);
    send('products', { items: cards });
    // Какой товар просили: для «Что хотят покупатели» и для кнопки «Напомнить, когда появится».
    const asks = readChatAsk({
      apiKey, questions: users, reply: stripUiMarkers(full).replace(/\{\{[^}]*\}\}/g, ''), shown: cards.map((c) => c!.name),
    });
    const offerFrom = (items: Awaited<typeof asks>) => {
      const wanted = items.find((i) => i.exact && i.found !== 'yes');
      return wanted ? remindOffer(whole!, { product: wanted.product, maxPrice: wanted.max_price }) : null;
    };
    if (remind) {
      // Ответ покупатель уже читает; кнопка появляется под ним через секунду-две. Дольше 8 секунд не держим.
      const offer = offerFrom(await Promise.race([asks, new Promise<never[]>((r) => { setTimeout(() => r([]), 8000).unref(); })]));
      if (offer) send('remind', offer);
    }
    send('done', {});
    res.end();
    const items = await asks;
    note(items);
    // Старое приложение кнопку «Напомнить» не рисует: ответ «такого нет» от него новым не подойдёт.
    const offer = offerFrom(items);
    if (remind || !offer) await remember(q, { text: full, offer, asks: items }, whole);
  } catch (e: any) {
    if (ac.signal.aborted) return;
    logger.error({ err: e }, 'assistant error');
    if (started) { send('delta', { text: `\n\n${plainPhrase('cut', langOf(question, lang))}` }); send('done', {}); }
    else if (whole) plain();
    else send('error', { message: 'Ассистент временно недоступен, попробуйте ещё раз' });
  } finally {
    freeLane?.();
    leadDone?.();
    res.end();
  }
});
