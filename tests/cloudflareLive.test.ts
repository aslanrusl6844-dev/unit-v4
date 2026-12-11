/** Cloudflare Stream Live: создание входа эфира и поиск готовой записи. Сеть — заглушка. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DATABASE_URL = 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.CLOUDFLARE_STREAM_TOKEN = 'tok';
process.env.R2_ACCOUNT_ID = 'acc1';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cf = require('../src/services/cloudflareLive.service');

function fakeFetch(handler: (url: string, init: any) => any) {
  return (async (url: string, init: any) => {
    const body = handler(url, init);
    return { ok: body.success !== false, status: body.success === false ? 400 : 200, json: async () => body };
  }) as any;
}

test('создаёт вход эфира: WHIP для ведущего, WHEP для зрителей, запись автоматически', async () => {
  let sent: any = null;
  let calledUrl = '';
  const f = fakeFetch((url, init) => {
    calledUrl = url; sent = JSON.parse(init.body);
    return { success: true, result: { uid: 'in1', webRTC: { url: 'https://cf/whip/in1' }, webRTCPlayback: { url: 'https://cf/whep/in1' } } };
  });
  const r = await cf.createLiveInput('Эфир', f);
  assert.deepEqual(r, { uid: 'in1', whipUrl: 'https://cf/whip/in1', whepUrl: 'https://cf/whep/in1' });
  assert.equal(calledUrl, 'https://api.cloudflare.com/client/v4/accounts/acc1/stream/live_inputs');
  assert.equal(sent.recording.mode, 'automatic');
});

test('ошибка Cloudflare (нет подписки) — понятное исключение', async () => {
  const f = fakeFetch(() => ({ success: false, errors: [{ message: 'Authorization Failure' }] }));
  await assert.rejects(cf.createLiveInput('x', f), /Cloudflare Stream: Authorization Failure/);
});

test('запись: берём готовую и самую длинную', async () => {
  const f = fakeFetch(() => ({ success: true, result: [
    { uid: 'v1', readyToStream: false, duration: 100, playback: { hls: 'h1' } },
    { uid: 'v2', readyToStream: true, duration: 30, playback: { hls: 'h2' } },
    { uid: 'v3', readyToStream: true, duration: 90, playback: { hls: 'h3' } },
  ] }));
  assert.deepEqual(await cf.liveInputRecording('in1', f), { videoUid: 'v3', hls: 'h3' });
  const none = fakeFetch(() => ({ success: true, result: [] }));
  assert.equal(await cf.liveInputRecording('in1', none), null);
});
