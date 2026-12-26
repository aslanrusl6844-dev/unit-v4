import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { logger } from '../utils/logger';

/**
 * Ключи сервисов, которые владелец меняет сам в админке («Настройки → Ключи сервисов»),
 * без Vercel и без перезапуска: значение из базы подставляется в process.env.
 */
export const SERVICE_KEYS = [
  { name: 'ANTHROPIC_API_KEY', label: 'Claude (Anthropic) — Баурсак, Озон-бот, карточки', hint: 'console.anthropic.com → API Keys, начинается на sk-ant-', test: true },
  { name: 'GEMINI_API_KEY', label: 'Gemini — голосовые сообщения, картинки', hint: 'aistudio.google.com → Get API key' },
  { name: 'OPENAI_API_KEY', label: 'OpenAI — запасной для голоса и картинок', hint: 'platform.openai.com → API keys, начинается на sk-' },
  { name: 'SMS_API_KEY', label: 'SMS (SMSC) — коды входа', hint: 'логин:пароль от smsc.kz' },
  { name: 'WHATSAPP_LOGIN_NUMBER', label: 'WhatsApp — номер для входа покупателей', hint: 'номер, добавленный в Meta, цифрами: 77001234567' },
  { name: 'WHATSAPP_APP_SECRET', label: 'WhatsApp — секрет приложения Meta (My Market Login)', hint: 'developers.facebook.com → My Market Login → Настройки → Основное → Секрет приложения' },
  { name: 'WHATSAPP_TOKEN', label: 'WhatsApp — постоянный токен (ответ «Вы вошли», коды входа)', hint: 'business.facebook.com → Настройки → Системные пользователи → Создать токен' },
  { name: 'WHATSAPP_OTP_DAILY_LIMIT', label: 'WhatsApp — лимит кодов входа в сутки (защита от трат)', hint: 'число, по умолчанию 200; 0 — коды в WhatsApp выключены' },
  { name: 'WA_OTP_NO_LIMIT', label: 'WhatsApp — номера без лимита «3 кода в час»', hint: 'цифрами через запятую, например 77772761813 (владелец — проверять вход). Суточный лимит на всех остаётся' },
  { name: 'SHOP_CONTACT_PHONE', label: 'My Market — телефон «Связаться с нами» (кнопка «Позвонить» в приложении)', hint: 'цифрами, например 77772761813' },
  { name: 'SHOP_CONTACT_WHATSAPP', label: 'My Market — WhatsApp «Связаться с нами» (кнопка «Написать в WhatsApp»)', hint: 'цифрами, например 77772761813; пусто — тот же, что телефон' },
  { name: 'DGIS_API_KEY', label: '2ГИС — подсказки адреса, точка на карте, маршрут в накладной', hint: 'platform.2gis.ru → Ключи → ключ с доступом к Suggest, Geocoder и MapGL' },
  { name: 'FREE_MAP', label: 'Карта — вернуть 2ГИС вместо бесплатной карты', hint: 'пусто — бесплатная карта (OpenStreetMap); 0 — карта, район и маршрут снова через 2ГИС' },
  { name: 'CLOUDFLARE_STREAM_TOKEN', label: 'Cloudflare Stream — эфиры, когда закончатся бесплатные минуты Agora', hint: 'dash.cloudflare.com → Мой профиль → API-токены → Создать токен с правом Stream: Edit' },
  { name: 'LIVE_ALERT_PHONE', label: 'Эфиры — телефон для пуша «бесплатные минуты заканчиваются»', hint: 'цифрами, по умолчанию 77772761813' },
  { name: 'LOGIN_TEST_CODES', label: 'Тестовый вход для проверяющих Google Play / App Store', hint: 'номер:код из 4 цифр, например 77000000001:4821 (несколько — через запятую). Заказы с этого номера — тестовые: без Telegram, оплаты и отчётов. Пусто — тестовый вход выключен' },
  { name: 'OZON_TRANSFER_SOURCE_CLIENT_ID', label: 'Ozon — перенос товаров: Client-Id кабинета-источника', hint: 'Seller ID кабинета, ОТКУДА переносим. Пусто — берётся магазин из «Настроек». Удобнее вводить в разделе «⇄ Перенос Ozon»' },
  { name: 'OZON_TRANSFER_SOURCE_API_KEY', label: 'Ozon — перенос товаров: Api-Key кабинета-источника', hint: 'кабинет-источник → Настройки → Seller API' },
  { name: 'OZON_TRANSFER_TARGET_CLIENT_ID', label: 'Ozon — перенос товаров: Client-Id кабинета-получателя', hint: 'Seller ID кабинета, КУДА переносим товары (например AQ JOL). Удобнее вводить в разделе «⇄ Перенос Ozon»' },
  { name: 'OZON_TRANSFER_TARGET_API_KEY', label: 'Ozon — перенос товаров: Api-Key кабинета-получателя', hint: 'кабинет-получатель → Настройки → Seller API → ключ с ролью «Администратор»' },
  { name: 'FRIEND_OZON_KEY', label: 'Ozon друга — Озон-бот (кнопка «🏪 Магазин»)', hint: 'Client-Id:Api-Key из кабинета Ozon Seller друга, через двоеточие', test: true },
  { name: 'TRIPO_API_KEY', label: 'Tripo — 3D из фото товара (≈0,30–0,40 $ за модель)', hint: 'developers.tripo3d.ai → API Keys, начинается на tsk_. Лимит расходов задаётся в кабинете Tripo. Пусто — «3D из фото» выключено' },
] as const;
export type ServiceKeyName = (typeof SERVICE_KEYS)[number]['name'];
const NAMES = new Set<string>(SERVICE_KEYS.map((k) => k.name));
export const isServiceKeyName = (n: string): n is ServiceKeyName => NAMES.has(n);

/** Показываем только хвост: «•••• 1a2b». */
export function maskKey(v: string | undefined | null): string | null {
  const s = (v ?? '').trim();
  if (!s) return null;
  return s.length <= 8 ? '••••' : `•••• ${s.slice(-4)}`;
}

export function applyServiceKey(name: ServiceKeyName, value: string, target: NodeJS.ProcessEnv = process.env) {
  target[name] = value;
  if (target === process.env && name === 'SMS_API_KEY') (env as any).smsApiKey = value;
}

let loadedAt = 0;
let loading: Promise<void> | null = null;

/** Подтянуть ключи из базы (не чаще раза в минуту). Ошибки не ломают запросы. */
export function refreshServiceKeys(force = false): Promise<void> {
  if (!force && Date.now() - loadedAt < 60_000) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    try {
      const rows = await prisma.serviceKey.findMany();
      for (const r of rows) if (isServiceKeyName(r.name) && r.value) applyServiceKey(r.name, r.value);
      loadedAt = Date.now();
    } catch (err: any) {
      logger.warn({ err: String(err?.message ?? err) }, '[ServiceKeys] не удалось прочитать ключи из базы');
      loadedAt = Date.now();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

export async function listServiceKeys() {
  await refreshServiceKeys(true);
  const rows = await prisma.serviceKey.findMany();
  const byName = new Map(rows.map((r) => [r.name, r]));
  return SERVICE_KEYS.map((k) => ({
    name: k.name, label: k.label, hint: k.hint, canTest: 'test' in k && k.test === true,
    masked: maskKey(process.env[k.name]),
    source: byName.has(k.name) ? 'admin' : process.env[k.name] ? 'server' : null,
    updatedAt: byName.get(k.name)?.updatedAt ?? null,
  }));
}

export async function saveServiceKey(name: ServiceKeyName, value: string) {
  const v = value.trim();
  await prisma.serviceKey.upsert({ where: { name }, create: { name, value: v }, update: { value: v } });
  applyServiceKey(name, v);
}

/** Проверка ключа Anthropic: минимальный запрос к API. */
export async function testAnthropicKey(key = process.env.ANTHROPIC_API_KEY, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  if (!key) return { ok: false, message: 'Ключ не задан' };
  try {
    const r = await fetchImpl('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(15_000),
    });
    if (r.ok) return { ok: true, message: 'Ключ работает ✓' };
    if (r.status === 401) return { ok: false, message: 'Ключ неверный или удалён (401)' };
    if (r.status === 403) return { ok: false, message: 'Нет доступа (403) — проверьте баланс/лимиты в console.anthropic.com' };
    return { ok: false, message: `Anthropic ответил ${r.status}` };
  } catch (err: any) {
    return { ok: false, message: `Нет связи с Anthropic: ${String(err?.message ?? err)}` };
  }
}
