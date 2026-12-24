/**
 * Анкета курьера из приложения → поля сервера.
 * Приложение шлёт name / surname / courierPhone / paymentDetails / regAddress /
 * actualAddress / transport / carNumber (раньше их переименовывал старый
 * промежуточный сервер), а /courier/register ждёт firstName / lastName / phone /
 * requisitesType / requisitesValue / address / vehicle. Принимаем оба вида;
 * если поле сервера уже прислано, оно главнее.
 */
const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');

export function courierFormFromApp(body: unknown): Record<string, unknown> {
  const b = (body && typeof body === 'object' ? { ...(body as Record<string, unknown>) } : {}) as Record<string, unknown>;
  const put = (key: string, value: string) => { if (!text(b[key]) && value) b[key] = value; };
  put('firstName', text(b.name));
  put('lastName', text(b.surname));
  put('phone', text(b.courierPhone));
  put('requisitesValue', text(b.paymentDetails));
  const value = text(b.requisitesValue);
  // 16 цифр — номер карты, всё остальное (телефон) — перевод Kaspi.
  if (value) put('requisitesType', value.replace(/\D/g, '').length === 16 ? 'card' : 'kaspi');
  const reg = text(b.regAddress), actual = text(b.actualAddress);
  put('address', reg && actual && reg !== actual ? `Прописка: ${reg}. Живёт: ${actual}` : actual || reg);
  const transport = text(b.transport), car = text(b.carNumber);
  put('vehicle', transport === 'car' ? `Авто ${car}`.trim() : transport === 'walk' ? 'Пешком' : '');
  return b;
}

const NAMES: Record<string, string> = {
  firstName: 'имя', lastName: 'фамилию', phone: 'телефон', requisitesType: 'реквизиты', requisitesValue: 'реквизиты',
  iin: 'ИИН', address: 'адрес', vehicle: 'способ доставки', idPhotoUrl: 'фото удостоверения', facePhotoUrl: 'фото лица',
};
/** Понятная фраза: каких полей не хватает. */
export function courierFormProblem(fields: string[]): string {
  const list = [...new Set(fields.map((f) => NAMES[f]).filter(Boolean))];
  return list.length ? `Проверьте ${list.join(', ')}` : 'Неверные данные регистрации';
}
