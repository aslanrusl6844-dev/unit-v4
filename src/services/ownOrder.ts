/**
 * Курьеру нельзя забрать и выдать заказ, оформленный на его же номер: иначе он «доставлял» бы сам себе ради выплаты.
 * Исключение — владелец магазина (номера из ключа WA_OTP_NO_LIMIT): он возит сам и проверяет приложение.
 * За такой заказ выплата курьеру не начисляется.
 */
const tail = (v: string) => { const d = v.replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
export function mayCarryOwnOrder(phone: string, owners = process.env.WA_OTP_NO_LIMIT ?? ''): boolean {
  const me = tail(phone);
  return !!me && owners.split(',').some((n) => tail(n) === me);
}
