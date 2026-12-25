import express, { Router } from 'express';
import { env } from '../config/env';
import { logger } from '../utils/logger';
import { SHOP_CATEGORIES } from '../config/shopCategories';
import { supportRouter } from './support.routes';
import { addStrike, answerPhoto, photoGate, phrase, preparePhoto } from '../services/assistantPhoto.service';
import { cityFrom, readChatAsk, saveAsk, saveChatAsk } from '../services/demand.service';
import { wantedKey } from '../services/reminderMatch';
import { MAX_AUDIO_BYTES, audioMime, transcribeAudio } from '../services/speechToText.service';
import {
  ChatMessage, DEFAULT_MODEL, REMIND_SKILL, remindOffer, buildSystemPrompt, fallbackRelatedSkus, skusFromToolResult, missingProductSkus, diverseSample, extractSkus, loadCatalog, matchShowcases, rankProducts, runAssistant,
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

// Простейший лимит на IP: 20 запросов в минуту (память функции; от случайных циклов, не от атак).
const hits = new Map<string, number[]>();
function limited(ip: string): boolean {
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 20;
}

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
/** Что уже предлагали в этом разговоре: приложение присылает метки {{напомнить:…}}. */
export const offeredBefore = (raw: unknown): Set<string> => new Set((Array.isArray(raw) ? raw : []).flatMap((m: any) => [...String(m?.content ?? '').matchAll(/\{\{\s*напомнить:([^|}]*)\|?([^|}]*)[^}]*\}\}/g)].map((x) => wantedKey(x[1], x[2] || null))));

/**
 * Голосовое сообщение (как в WhatsApp): тело запроса — сам файл (audio/mp4, до ~4 МБ), в ответ {text}.
 * Дальше приложение отправляет этот текст Баурсаку обычным запросом.
 */
assistantRouter.post('/transcribe', express.raw({ type: () => true, limit: MAX_AUDIO_BYTES }), async (req, res) => {
  if (limited(clientIp(req))) return res.status(429).json({ error: 'Слишком часто, подождите минуту' });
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
  if (limited(clientIp(req))) return res.status(429).json({ error: 'Слишком часто, подождите минуту' });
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

  const ac = new AbortController();
  res.on('close', () => ac.abort());
  try {
    const t0 = Date.now();
    const a = await answerPhoto({
      apiKey, photo, lang, text: typeof req.body?.text === 'string' ? req.body.text.trim() : '', catalog: await loadCatalog(),
      signal: ac.signal, onStage: (stage) => send('stage', { stage }),
    });
    if (a.verdict === 'explicit') addStrike(client);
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
    if (!ac.signal.aborted) logger.error({ err: e }, 'assistant photo error');
    send('error', { message: 'Не получилось посмотреть фото, попробуйте ещё раз' });
    res.end();
  }
});

assistantRouter.post('/', async (req, res) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'Ассистент пока не подключён (нет ANTHROPIC_API_KEY)' });
  if (limited(clientIp(req))) return res.status(429).json({ error: 'Слишком часто, подождите минуту' });
  const messages = sanitizeMessages(req.body?.messages);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return res.status(400).json({ error: 'Нужен хотя бы один вопрос' });

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const ac = new AbortController();
  res.on('close', () => ac.abort());

  try {
    const { items: catalog, showcases } = await loadCatalog();
    const lastUsers = messages.filter((m) => m.role === 'user').slice(-2).map((m) => m.content).join(' ');
    // Названа витрина/бренд — сначала её товары, потом остальные совпадения.
    const named = matchShowcases(showcases, lastUsers).map((x) => x.title);
    const inNamed = named.length ? catalog.filter((p) => p.showcases?.some((t) => named.includes(t))) : [];
    let found = rankProducts(inNamed.length ? inNamed : catalog, lastUsers, 14);
    if (inNamed.length && found.length < 14) found = [...found, ...inNamed.filter((p) => !found.includes(p))].slice(0, 14);
    if (!found.length) found = diverseSample(catalog, 12);
    const remind = canRemind(req);
    const system = buildSystemPrompt(found, [...SHOP_CATEGORIES], showcases) + (remind ? `\n${REMIND_SKILL}` : '');
    const toolSkus: string[] = [];
    const raw = await runAssistant({
      apiKey, model: process.env.ASSISTANT_MODEL || DEFAULT_MODEL, system, messages, catalog: { items: catalog, showcases }, signal: ac.signal,
      // Звёздочки markdown приложение не рисует — убираем их на лету.
      onDelta: (t) => { const c = t.replace(/\*/g, ''); if (c) send('delta', { text: c }); },
      onToolResult: (name, result) => { if (name === 'search_products') toolSkus.push(...skusFromToolResult(result)); },
    });
    let full = raw.replace(/\*/g, '');
    // Назвал товар без маркера — дописываем маркеры, чтобы у каждого была карточка с фото и корзиной.
    const realSkus = new Set(catalog.map((p) => p.sku));
    const missing = missingProductSkus(full, catalog, Math.max(0, 4 - extractSkus(full).filter((s) => realSkus.has(s)).length));
    if (missing.length) send('delta', { text: `\n${missing.map((s) => `{{${s}}}`).join(' ')}` });
    if (missing.length) full += `\n${missing.map((s) => `{{${s}}}`).join(' ')}`;
    // Модель забыла {{все:…}} — собираем подборку сами, чтобы была кнопка «Смотреть все товары».
    const bySkuAll = new Map(catalog.map((p) => [p.sku, p]));
    const candidates = [...toolSkus.map((s) => bySkuAll.get(s)).filter((p): p is (typeof catalog)[number] => !!p), ...rankProducts(catalog, lastUsers, 60), ...found];
    const related = fallbackRelatedSkus(full, candidates, catalog);
    if (related.length) send('delta', { text: `\n{{все:${related.join(',')}}}` });
    const bySku = new Map(catalog.map((p) => [p.sku, p]));
    const cards = extractSkus(full).map((s) => bySku.get(s)).filter(Boolean).slice(0, 4);
    send('products', { items: cards });
    // Какой товар просили: для «Что хотят покупатели» и для кнопки «Напомнить, когда появится».
    const asks = readChatAsk({
      apiKey, questions: messages.filter((m) => m.role === 'user').map((m) => m.content), reply: stripUiMarkers(full).replace(/\{\{[^}]*\}\}/g, ''), shown: cards.map((c) => c!.name),
    });
    if (remind) {
      // Ответ покупатель уже читает; кнопка появляется под ним через секунду-две. Дольше 8 секунд не держим.
      const wanted = (await Promise.race([asks, new Promise<never[]>((r) => { setTimeout(() => r([]), 8000).unref(); })])).find((i) => i.exact && i.found !== 'yes');
      const offer = wanted ? remindOffer({ items: catalog, showcases }, { product: wanted.product, maxPrice: wanted.max_price }) : null;
      if (offer && !offeredBefore(req.body?.messages).has(wantedKey(offer.query, offer.memory || null))) send('remind', offer);
    }
    send('done', {});
    res.end();
    void asks.then((items) => saveChatAsk(items, { source: req.header('x-ask-by') === 'voice' ? 'voice' : 'chat', city: cityFrom(req.header('x-app-city')), client: clientOf(req) }));
  } catch (e: any) {
    logger.error({ err: e }, 'assistant error');
    send('error', { message: 'Ассистент временно недоступен, попробуйте ещё раз' });
  } finally {
    res.end();
  }
});
