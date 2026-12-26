// Обращения Баурсака к ИИ: повтор и запасная модель при сбое, предел ожидания, учёт денег и потолок расходов.
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { sendTelegramAdminText } from '../lib/telegram';
import { DEFAULT_MODEL } from './assistant.service';

export const CHAT_MODEL = 'claude-haiku-5-5';
export const chatModel = () => process.env.ASSISTANT_CHAT_MODEL || CHAT_MODEL;
/** Доллары за миллион токенов: вход, выход. */
const PRICE: Array<[RegExp, number, number]> = [[/haiku-5-5/, 0.1, 0.5], [/haiku-4-5/, 1, 5], [/sonnet/, 2, 10], [/opus/, 5, 25]];
export function costOf(model: string, input: number, output: number): number {
  const p = PRICE.find(([re]) => re.test(model)) ?? [/./, 5, 25];
  return (input * (p[1] as number) + output * (p[2] as number)) / 1e6;
}

const ALMATY = 5 * 3600_000;
export const dayOf = (t = Date.now()) => new Date(t + ALMATY).toISOString().slice(0, 10);

// ------------------------------------------------------------------ деньги
interface Money { at: number; day: string; cap: number; month: number; today: number; told: string }
let money: Money | null = null;
let loading: Promise<Money> | null = null;
export function resetAi(): void { money = null; loading = null; fails = []; restUntil = 0; alerted.clear(); buffer.clear(); }
async function load(): Promise<Money> {
  await flushUsage();
  const day = dayOf();
  const [set, rows] = await Promise.all([
    prisma.assistantSettings.findUnique({ where: { id: 'main' } }),
    prisma.assistantUsage.findMany({ where: { day: { gte: `${day.slice(0, 7)}-01`, lte: `${day.slice(0, 7)}-31` } }, select: { day: true, usd: true } }),
  ]);
  const sum = (l: Array<{ usd: number }>) => l.reduce((n, r) => n + r.usd, 0);
  return { at: Date.now(), day, cap: set?.monthlyUsd ?? 50, month: sum(rows), today: sum(rows.filter((r) => r.day === day)), told: set?.told ?? '' };
}
async function current(): Promise<Money> {
  if (money && Date.now() - money.at < 60_000 && money.day === dayOf()) return money;
  loading ??= load().then((m) => { money = m; return m; }).finally(() => { loading = null; });
  return loading;
}
/** Сколько можно потратить сегодня: тройная ровная доля остатка, чтобы месяц не сгорел за один день. */
export function dayLimit(cap: number, spentBefore: number, day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  const left = new Date(Date.UTC(y, m, 0)).getUTCDate() - d + 1;
  return Math.max(0, cap - spentBefore) * Math.min(1, 3 / left);
}
export async function budget(): Promise<{ state: 'ok' | 'day' | 'month'; cap: number; month: number; today: number; dayCap: number }> {
  const m = await current();
  const dayCap = dayLimit(m.cap, m.month - m.today, m.day);
  return { state: m.month >= m.cap ? 'month' : m.today >= dayCap ? 'day' : 'ok', cap: m.cap, month: m.month, today: m.today, dayCap };
}
export async function setMonthlyCap(usd: number): Promise<void> {
  await prisma.assistantSettings.upsert({ where: { id: 'main' }, create: { id: 'main', monthlyUsd: usd }, update: { monthlyUsd: usd, told: null } });
  money = null;
}
// Счётчики копим и пишем раз в две секунды одной строкой: при наплыве тысяча отдельных записей мешала бы самой базе.
const buffer = new Map<string, { day: string; what: string; calls: number; input: number; output: number; usd: number }>();
let flushing: NodeJS.Timeout | null = null;
function add(what: string, input = 0, output = 0, usd = 0): void {
  const day = dayOf(), k = `${day}|${what}`;
  const r = buffer.get(k) ?? { day, what, calls: 0, input: 0, output: 0, usd: 0 };
  r.calls++; r.input += input; r.output += output; r.usd += usd;
  buffer.set(k, r);
  if (!flushing) { flushing = setTimeout(() => { flushing = null; void flushUsage(); }, 2000); flushing.unref(); }
}
export async function flushUsage(): Promise<void> {
  const rows = [...buffer.values()];
  buffer.clear();
  for (const { day, what, calls, input, output, usd } of rows) {
    try {
      await prisma.assistantUsage.upsert({
        where: { day_what: { day, what } }, create: { day, what, calls, inputTokens: input, outputTokens: output, usd },
        update: { calls: { increment: calls }, inputTokens: { increment: input }, outputTokens: { increment: output }, usd: { increment: usd } },
      });
    } catch (err) { logger.warn({ err, what }, '[Баурсак] расход не записан'); }
  }
}
export type AnswerKind = 'ai' | 'memory' | 'ready' | 'search' | 'plain';
export const countAnswer = (kind: AnswerKind) => add(`answer:${kind}`);

const alerted = new Map<string, number>();
function alertOwner(key: string, text: string, everyMs = 3 * 3600_000): void {
  if (Date.now() - (alerted.get(key) ?? 0) < everyMs) return;
  alerted.set(key, Date.now());
  void sendTelegramAdminText(text).catch(() => undefined);
}
async function spent(model: string, input: number, output: number): Promise<void> {
  const usd = costOf(model, input, output);
  const m = await current().catch(() => null);
  if (m) { m.month += usd; m.today += usd; }
  add(model, input, output, usd);
  if (!m || !(m.cap > 0)) return;
  const month = m.day.slice(0, 7), before = m.told.startsWith(month) ? Number(m.told.split(':')[1]) : 0;
  const level = [100, 80, 50].find((l) => m.month >= m.cap * l / 100 && l > before);
  if (!level) return;
  m.told = `${month}:${level}`;
  await prisma.assistantSettings.upsert({ where: { id: 'main' }, create: { id: 'main', told: m.told }, update: { told: m.told } }).catch(() => undefined);
  const sum = `${m.month.toFixed(2)} $ из ${m.cap} $`;
  await sendTelegramAdminText(level === 100
    ? `🍩 Баурсак: деньги на месяц закончились (${sum}). Он продолжает отвечать бесплатно: готовые ответы и поиск по каталогу. Поднять потолок можно в админке: My Market → Аналитика → «Баурсак».`
    : `🍩 Баурсак: потрачено ${level}% месячного потолка (${sum}).`).catch(() => undefined);
}

// ------------------------------------------------------------------ запрос к ИИ
export class AiDown extends Error {}
class BadRequest extends AiDown {}
let fails: number[] = [];
let restUntil = 0;
/** ИИ подряд не отвечает — минуту не мучаем покупателей ожиданием. */
export const aiResting = () => Date.now() < restUntil;
function failed(reason: string): void {
  const now = Date.now();
  fails = [...fails.filter((t) => now - t < 120_000), now];
  if (/credit balance|billing/i.test(reason)) {
    restUntil = now + 5 * 60_000;
    alertOwner('money', '🚨 Баурсак: на счёте Anthropic закончились деньги. Пополните его, а пока Баурсак отвечает без ИИ: готовые ответы и поиск по каталогу.');
  } else if (fails.length >= 5) {
    restUntil = now + 60_000;
    alertOwner('down', `⚠️ Баурсак: ИИ не отвечает (${reason.slice(0, 120)}). Покупатели получают готовые ответы и поиск по каталогу, проверяю связь каждую минуту.`);
  }
}
export const LIMITS = { first: 12_000, whole: 25_000, idle: 12_000, pause: 400 };

/** fetch для Баурсака: до трёх попыток (модель, она же ещё раз, запасная), предел ожидания и учёт токенов. */
export function aiFetch(impl?: typeof fetch): typeof fetch {
  return (async (url: any, init: any) => {
    const f = impl ?? fetch;
    const body = JSON.parse(init.body);
    const plan = [body.model, body.model, body.model === DEFAULT_MODEL ? chatModel() : DEFAULT_MODEL];
    let last = '';
    for (let i = 0; i < plan.length; i++) {
      const outer: AbortSignal | undefined = init.signal;
      if (outer?.aborted) throw outer.reason ?? new Error('отменено');
      if (i) await new Promise((r) => setTimeout(r, LIMITS.pause * i));
      const ac = new AbortController();
      const stop = () => ac.abort(outer?.reason);
      outer?.addEventListener('abort', stop, { once: true });
      let timer = setTimeout(() => ac.abort(new AiDown('долго нет ответа')), body.stream ? LIMITS.first : LIMITS.whole);
      const done = () => { clearTimeout(timer); outer?.removeEventListener('abort', stop); };
      try {
        const res = await f(url, { ...init, signal: ac.signal, body: i === 2 ? JSON.stringify({ ...body, model: plan[i] }) : init.body });
        if (!res.ok) {
          last = `${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`;
          done();
          // Ошибка в самом запросе повтором не лечится. Нет такой модели — сразу запасная.
          if (res.status === 404 && i < 2) { i = 1; continue; }
          if (res.status < 500 && ![408, 409, 429].includes(res.status)) {
            if (/credit balance|billing/i.test(last) || res.status === 401 || res.status === 403) failed(last);
            throw new BadRequest(`Anthropic ${last}`);
          }
          continue;
        }
        const model = plan[i];
        if (!body.stream) {
          const text = await res.text();
          done();
          try { const u = JSON.parse(text).usage; if (u) void spent(model, tokensIn(u), u.output_tokens ?? 0); } catch { /* разберёт вызывающий */ }
          fails = [];
          return new Response(text, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' } });
        }
        if (!res.body) { done(); last = 'пустой ответ'; continue; }
        // Поток: ждём каждый следующий кусок не дольше предела, попутно считаем токены.
        const reader = (res.body as any).getReader(), dec = new TextDecoder();
        let tail = '', input = 0, output = 0, counted = false;
        const count = () => { if (counted) return; counted = true; done(); if (input || output) void spent(model, input, output); };
        const look = (s: string) => {
          tail += s;
          for (let n = tail.indexOf('\n'); n >= 0; n = tail.indexOf('\n')) {
            const line = tail.slice(0, n); tail = tail.slice(n + 1);
            if (!line.startsWith('data:') || !line.includes('usage')) continue;
            try { const e = JSON.parse(line.slice(5)); if (e.message?.usage) input = tokensIn(e.message.usage); if (e.usage?.output_tokens) output = e.usage.output_tokens; } catch { /* не наша строка */ }
          }
        };
        const next = () => { clearTimeout(timer); timer = setTimeout(() => ac.abort(new AiDown('ответ оборвался')), LIMITS.idle); return reader.read().finally(() => clearTimeout(timer)); };
        const first = await next();
        fails = [];
        const stream = new ReadableStream({
          start(c) { if (first.done) { count(); c.close(); } else { look(dec.decode(first.value, { stream: true })); c.enqueue(first.value); } },
          async pull(c) {
            try { const { done: end, value } = await next(); if (end) { count(); c.close(); } else { look(dec.decode(value, { stream: true })); c.enqueue(value); } } catch (e) { count(); failed(String((e as any)?.message ?? e)); c.error(e); }
          },
          cancel(r) { count(); return reader.cancel(r); },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      } catch (e: any) {
        done();
        if (outer?.aborted || e instanceof BadRequest) throw e;
        last = String(e?.message ?? e);
      }
    }
    failed(last);
    throw new AiDown(`Anthropic ${last}`);
  }) as typeof fetch;
}
const tokensIn = (u: any) => (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);

/** Сводка для админки. */
export async function usageReport(): Promise<{ state: string; cap: number; month: number; today: number; dayCap: number; answers: Record<AnswerKind, number>; days: Array<{ day: string; usd: number; paid: number; free: number }> }> {
  await flushUsage();
  const b = await budget();
  const day = dayOf();
  const rows = await prisma.assistantUsage.findMany({ where: { day: { gte: `${day.slice(0, 7)}-01`, lte: `${day.slice(0, 7)}-31` } } });
  const answers: Record<AnswerKind, number> = { ai: 0, memory: 0, ready: 0, search: 0, plain: 0 };
  const days = new Map<string, { day: string; usd: number; paid: number; free: number }>();
  for (const r of rows) {
    const d = days.get(r.day) ?? { day: r.day, usd: 0, paid: 0, free: 0 };
    days.set(r.day, d);
    d.usd += r.usd;
    if (!r.what.startsWith('answer:')) continue;
    const k = r.what.slice(7) as AnswerKind;
    if (k in answers) answers[k] += r.calls;
    if (k === 'ai') d.paid += r.calls; else d.free += r.calls;
  }
  return { ...b, answers, days: [...days.values()].sort((x, y) => y.day.localeCompare(x.day)) };
}
