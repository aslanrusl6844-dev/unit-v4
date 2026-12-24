import test from 'node:test';
import assert from 'node:assert/strict';
import { courierFormFromApp, courierFormProblem } from '../src/services/courierForm';

// Ровно то, что шлёт приложение 4.53 (CourierRegistration).
const app = { courierPhone: '+77010000000', name: ' Иван ', surname: 'Иванов', paymentDetails: '+7 701 000 00 00', iin: '000000000000', regAddress: 'Алматы, А', actualAddress: 'Алматы, Б', transport: 'car', carNumber: '123ABC02', idPhotoUrl: 'https://x/a.jpg', facePhotoUrl: 'https://x/b.jpg', city: 'Алматы' };

test('анкета приложения превращается в поля сервера', () => {
  const r = courierFormFromApp(app);
  assert.deepEqual([r.firstName, r.lastName, r.phone, r.requisitesType, r.requisitesValue, r.address, r.vehicle, r.iin],
    ['Иван', 'Иванов', '+77010000000', 'kaspi', '+7 701 000 00 00', 'Прописка: Алматы, А. Живёт: Алматы, Б', 'Авто 123ABC02', '000000000000']);
});
test('карта, пешком, одинаковый адрес', () => {
  const r = courierFormFromApp({ ...app, paymentDetails: '0000 0000 0000 0000', transport: 'walk', carNumber: '', regAddress: 'А', actualAddress: 'А' });
  assert.deepEqual([r.requisitesType, r.address, r.vehicle], ['card', 'А', 'Пешком']);
});
test('старый вид не меняется, пустого не выдумываем', () => {
  const old = { firstName: 'А', lastName: 'Б', phone: '1', requisitesType: 'card', requisitesValue: '2', address: 'В', vehicle: 'Г', name: 'другое' };
  assert.deepEqual(courierFormFromApp(old), old);
  assert.equal(courierFormFromApp({}).firstName, undefined);
  assert.deepEqual(courierFormFromApp(null), {});
});
test('ошибка понятными словами', () => {
  assert.equal(courierFormProblem(['requisitesType', 'requisitesValue', 'facePhotoUrl']), 'Проверьте реквизиты, фото лица');
  assert.equal(courierFormProblem([]), 'Неверные данные регистрации');
});
