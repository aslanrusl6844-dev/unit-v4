/**
 * Вопросы покупателей о товаре (как «Вопросы» у Озона).
 * Покупатель задаёт вопрос на карточке товара — отвечает «My Market Manager»:
 * ИИ (тот же ключ Anthropic, что и у Баурсака) по описанию и характеристикам товара.
 * Ответ виден всем покупателям товара. В админке ответ можно поправить, скрыть или удалить.
 */
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { DEFAULT_MODEL } from './assistant.service';

export const MANAGER_NAME = 'My Market Manager';
export const QUESTION_MIN = 3;
export const QUESTION_MAX = 500;
export const QUESTIONS_PER_HOUR = 5;
/** Сколько ждать ИИ: дольше — вопрос остаётся без ответа, его видно в админке. */
const AI_TIMEOUT_MS = 30_000;
/** Пока вопросу меньше этого и ответа нет — приложение показывает «печатает ответ…». */
export const PENDING_WINDOW_MS = 90_000;

export interface QuestionRow {
  id: string; sku: string; authorName: string | null; authorPhone: string | null; text: string;
  createdAt: Date; answer: string | null; answeredAt: Date | null; answeredBy: string | null; hidden: boolean;
}

/** Имя автора для всех: только имя без фамилии, иначе «Имя скрыто». Телефон наружу не отдаём никогда. */
export function publicAuthorName(name: string | null | undefined): string {
  const first = String(name ?? '').trim().split(/\s+/)[0] ?? '';
  return first ? first.slice(0, 30) : 'Имя скрыто';
}

export function questionToDto(q: QuestionRow, now = Date.now(), aiReady = !!process.env.ANTHROPIC_API_KEY) {
  const pending = !q.answer && aiReady && now - new Date(q.createdAt).getTime() < PENDING_WINDOW_MS;
  return {
    id: q.id,
    text: q.text,
    authorName: publicAuthorName(q.authorName),
    createdAt: q.createdAt,
    answer: q.answer,
    answeredAt: q.answeredAt,
    answeredBy: q.answer ? MANAGER_NAME : null,
    pending,
  };
}

export interface ProductForAnswer {
  name: string; description?: string | null; composition?: string | null; characteristics?: string | null;
  shopPrice?: number | null; shopOldPrice?: number | null; shopStock?: number | null; variantLabel?: string | null;
}

const LANG_NAMES: Record<string, string> = { ru: 'русском', kk: 'казахском', en: 'английском', zh: 'китайском', ko: 'корейском', uz: 'узбекском (латиницей)', ky: 'кыргызском', tr: 'турецком' };

/** Язык ответа по коду языка приложения покупателя; неизвестный — русский. */
export function answerLanguage(code?: string | null): string {
  return LANG_NAMES[String(code ?? '').toLowerCase()] ?? LANG_NAMES.ru;
}

export function buildAnswerPrompt(p: ProductForAnswer, lang?: string | null): string {
  const lines = [
    `Товар: ${p.name}`,
    p.variantLabel ? `Вариант: ${p.variantLabel}` : '',
    p.shopPrice ? `Цена: ${Math.round(p.shopPrice)} ₸` + (p.shopOldPrice && p.shopOldPrice > p.shopPrice ? ` (было ${Math.round(p.shopOldPrice)} ₸)` : '') : '',
    typeof p.shopStock === 'number' ? (p.shopStock > 0 ? `В наличии: ${p.shopStock} шт.` : 'Сейчас нет в наличии') : '',
    p.description ? `Описание: ${p.description.slice(0, 2500)}` : '',
    p.characteristics ? `Характеристики: ${p.characteristics.slice(0, 2000)}` : '',
    p.composition ? `Состав: ${p.composition.slice(0, 800)}` : '',
  ].filter(Boolean);
  return [
    `Ты — ${MANAGER_NAME}, менеджер интернет-магазина My Market (Казахстан). Отвечаешь покупателю на вопрос о товаре в разделе «Вопросы» на карточке товара. Ответ увидят все покупатели.`,
    `Правила: пиши на ${answerLanguage(lang)} языке (на языке покупателя), вежливо и коротко (1–3 предложения), начни с приветствия на этом языке.`,
    'Опирайся только на данные о товаре ниже. Если ответа в них нет — честно скажи, что уточним, и предложи написать в чат поддержки Баурсаку. Ничего не выдумывай: размеров, сроков, гарантий, состава, которых нет в данных.',
    'Не обещай скидок и не называй цены, которых нет в данных. Не упоминай, что ты ИИ. Без эмодзи и разметки.',
    'Если вопрос не о товаре, грубый или это реклама — ответь одной вежливой фразой, что здесь отвечаем на вопросы о товаре.',
    '',
    lines.join('\n'),
  ].join('\n');
}

/** Один ответ ИИ, без потока. null — ключа нет или ИИ не ответил. */
export async function generateAnswer(p: ProductForAnswer, question: string, fetchImpl: typeof fetch = fetch, lang?: string | null): Promise<string | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: process.env.ASSISTANT_MODEL || DEFAULT_MODEL,
        max_tokens: 400,
        system: buildAnswerPrompt(p, lang),
        messages: [{ role: 'user', content: question }],
      }),
      signal: ac.signal,
    });
    if (!res.ok) {
      logger.warn({ status: res.status }, '[Questions] ИИ не ответил');
      return null;
    }
    const data: any = await res.json();
    const text = (data?.content ?? []).filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('').trim();
    return text ? text.slice(0, 1500) : null;
  } catch (err) {
    logger.warn({ err }, '[Questions] ошибка запроса к ИИ');
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** Отвечает на вопрос в фоне. Не удалось — сообщает владельцу в Telegram, ответить можно из админки. */
export async function answerQuestionInBackground(questionId: string, fetchImpl: typeof fetch = fetch, lang?: string | null): Promise<void> {
  try {
    const q = await prisma.shopQuestion.findUnique({ where: { id: questionId } });
    if (!q || q.answer) return;
    const product = await prisma.product.findFirst({ where: { OR: [{ sku: q.sku }, { shopArticle: q.sku }] } });
    const answer = product ? await generateAnswer(product as any, q.text, fetchImpl, lang) : null;
    if (answer) {
      // Админ мог ответить раньше ИИ — тогда его ответ не трогаем.
      await prisma.shopQuestion.updateMany({ where: { id: q.id, answer: null }, data: { answer, answeredAt: new Date(), answeredBy: 'ai' } });
      return;
    }
    const { sendTelegramAdminText } = await import('../lib/telegram');
    await sendTelegramAdminText(`❓ Вопрос о товаре без ответа\n${product?.name ?? q.sku}\n«${q.text}»\nОтветьте в админке: Отзывы → Вопросы покупателей.`).catch(() => 0);
  } catch (err) {
    logger.error({ err, questionId }, '[Questions] не удалось ответить на вопрос');
  }
}
