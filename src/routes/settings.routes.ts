import { Router } from 'express';
import { getKaspiStore, saveKaspiStore, deleteKaspiStore } from '../handlers/kaspiStore';
import { getOzonStore, saveOzonStore } from '../handlers/ozonStore';
import { getWbStore, saveWbStore } from '../handlers/wbStore';
import { getTeezStore, saveTeezStore } from '../handlers/teezStore';
import { getYandexCloudStore, saveYandexCloudStore } from '../handlers/yandexCloudStore';
import { getTaxSettings, saveTaxSettings } from '../handlers/taxSettings';
import { isServiceKeyName, listServiceKeys, saveServiceKey, testAnthropicKey } from '../services/serviceKeys';
import { testOzonKeyPair } from '../integrations/ozon.client';

export const settingsRouter = Router();

settingsRouter.get('/kaspi-store', async (_req, res) => {
  res.json(await getKaspiStore());
});

settingsRouter.post('/kaspi-store', async (req, res) => {
  const result = await saveKaspiStore(req.body);
  res.status(result.status).json(result.body);
});

settingsRouter.delete('/kaspi-store/:id', async (req, res) => {
  const result = await deleteKaspiStore(req.params.id);
  if (result.status === 204) return res.status(204).send();
  res.status(result.status).json(result.body);
});

settingsRouter.get('/ozon-store', async (_req, res) => {
  res.json(await getOzonStore());
});

settingsRouter.post('/ozon-store', async (req, res) => {
  const result = await saveOzonStore(req.body);
  res.status(result.status).json(result.body);
});

settingsRouter.get('/wb-store', async (_req, res) => {
  res.json(await getWbStore());
});

settingsRouter.post('/wb-store', async (req, res) => {
  const result = await saveWbStore(req.body);
  res.status(result.status).json(result.body);
});

settingsRouter.get('/yandex-cloud', async (_req, res) => {
  res.json(await getYandexCloudStore());
});

settingsRouter.post('/yandex-cloud', async (req, res) => {
  const result = await saveYandexCloudStore(req.body);
  res.status(result.status).json(result.body);
});

settingsRouter.get('/teez-store', async (_req, res) => {
  res.json(await getTeezStore());
});

settingsRouter.post('/teez-store', async (req, res) => {
  const result = await saveTeezStore(req.body);
  res.status(result.status).json(result.body);
});

settingsRouter.get('/tax', async (_req, res) => {
  res.json(await getTaxSettings());
});

settingsRouter.post('/tax', async (req, res) => {
  const result = await saveTaxSettings(req.body);
  res.status(result.status).json(result.body);
});

// ---- Ключи сервисов (ИИ, SMS): меняются здесь, без Vercel и без перезапуска ----
settingsRouter.get('/service-keys', async (_req, res) => {
  res.json(await listServiceKeys());
});

settingsRouter.put('/service-keys/:name', async (req, res) => {
  const name = req.params.name;
  if (!isServiceKeyName(name)) return res.status(404).json({ error: 'Неизвестный ключ' });
  const value = typeof req.body?.value === 'string' ? req.body.value.trim() : '';
  if (value.length < 8 || value.length > 500) return res.status(400).json({ error: 'Ключ должен быть от 8 до 500 символов' });
  await saveServiceKey(name, value);
  const test = name === 'ANTHROPIC_API_KEY' ? await testAnthropicKey(value) : name === 'FRIEND_OZON_KEY' ? await testOzonKeyPair(value) : null;
  res.json({ ok: true, test });
});

settingsRouter.post('/service-keys/:name/test', async (req, res) => {
  if (req.params.name === 'FRIEND_OZON_KEY') return res.json(await testOzonKeyPair(process.env.FRIEND_OZON_KEY));
  if (req.params.name !== 'ANTHROPIC_API_KEY') return res.status(400).json({ error: 'Проверка есть только для Claude и Ozon друга' });
  res.json(await testAnthropicKey());
});
