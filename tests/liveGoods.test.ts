/** «Оживить товар»: проверка настроек, адреса для приложения, раздача файлов только из своих хранилищ, заготовки 3D. */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
process.env.DATABASE_URL ||= 'postgresql://stub:stub@127.0.0.1:1/none';
process.env.R2_PUBLIC_URL = 'https://pub-test.r2.dev';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { liveSchema, liveError, liveForApp, isOwnMedia, liveMediaHandler, setLiveFetch, LIVE_KINDS } = require('../src/services/liveGoods') as typeof import('../src/services/liveGoods');
const U = 'https://pub-test.r2.dev/shop/a.webp', Q = [[.2, .2], [.8, .2], [.8, .6], [.2, .6]];

describe('настройки', () => {
  test('свои файлы — да, чужие и хитрые адреса — нет', () => {
    assert.ok(isOwnMedia(U)); assert.ok(isOwnMedia('https://abc123.public.blob.vercel-storage.com/x.jpg'));
    for (const u of ['http://pub-test.r2.dev/a', 'https://pub-test.r2.dev.evil.kz/a', 'https://evil.kz/?https://pub-test.r2.dev/', 'https://pub-test.r2.dev@evil.kz/a', 'https://127.0.0.1/', 'https://pub-test.r2.dev:8443/a', 'file:///etc/passwd', 'https://public.blob.vercel-storage.com/a', null, 5, ['x']]) assert.equal(isOwnMedia(u), false, String(u));
  });
  test('лампа: нужны лампочки или фото со светом', () => {
    assert.match(String(liveError({ type: 'light', img: U })), /лампочк/); assert.equal(liveError({ type: 'light', img: U, on: U }), null); assert.equal(liveError({ type: 'light', img: U, lamps: [[.5, .5, .03]] }), null);
    assert.match(String(liveError({ type: 'light', img: 'https://cdn.ozon.ru/a.jpg', on: U })), /чужой сайт/); assert.ok(liveError({ type: 'light', img: U, lamps: [[1.5, 0, .1]] }));
  });
  test('экран: комната или фото с правильными углами', () => {
    assert.equal(liveError({ type: 'screen', room: true }), null); assert.equal(liveError({ type: 'screen', views: [{ img: U, quad: Q }] }), null); assert.ok(liveError({ type: 'screen' }));
    assert.match(String(liveError({ type: 'screen', views: [{ img: U, quad: [Q[0], Q[2], Q[1], Q[3]] }] })), /углам/); assert.match(String(liveError({ type: 'screen', views: [{ img: U, quad: [...Q].reverse() }] })), /углам/);
  });
  test('3D: лишние поля отбрасываются, неизвестный вид — ошибка', () => {
    const r = liveSchema.parse({ type: 'model', kind: 'sofa', w: 220, evil: '<script>', facts: [{ part: 'seat', title: 'Сиденье', text: '' }] }) as any; assert.equal(r.evil, undefined); assert.equal(r.w, 220);
    assert.ok(liveError({ type: 'model', kind: 'tank' })); assert.ok(liveError({ type: 'model', kind: 'sofa', w: -5 })); assert.ok(liveError({ type: 'model', kind: 'sofa', color: 'red' })); assert.ok(liveError({ type: 'x' })); assert.ok(liveError('x'));
  });
  test('приложение получает файлы через наш адрес, битые данные — null', () => {
    const v = liveForApp({ type: 'screen', views: [{ img: U, quad: Q, label: 'Слева' }], channels: [{ name: 'Ролик', url: 'https://pub-test.r2.dev/v.mp4' }] }) as any;
    assert.equal(v.views[0].img, '/live-media?u=' + encodeURIComponent(U)); assert.match(v.channels[0].url, /^\/live-media\?u=/); assert.equal(liveForApp({ type: 'light' }), null); assert.equal(liveForApp('мусор'), null); assert.equal(liveForApp(null), null);
  });
});
describe('раздача файлов', () => {
  let s: http.Server, base = ''; const calls: any[] = [];
  before(async () => { const a = express(); a.get('/live-media', (q, r) => { void liveMediaHandler(q, r); }); s = a.listen(0); await new Promise((r) => s.once('listening', r)); base = `http://127.0.0.1:${(s.address() as any).port}/live-media`; });
  after(() => { s.close(); setLiveFetch(null); });
  const get = (u: string, h: any = {}) => fetch(`${base}?u=${encodeURIComponent(u)}`, { headers: h });
  test('отдаёт фото и части видео', async () => {
    setLiveFetch((async (u: any, o: any) => { calls.push([u, o.headers, o.redirect]); return new Response('abc', { status: o.headers.range ? 206 : 200, headers: { 'content-type': 'video/mp4', 'content-length': '3', ...(o.headers.range ? { 'content-range': 'bytes 0-2/9' } : {}) } }); }) as any);
    const r = await get('https://pub-test.r2.dev/v.mp4', { range: 'bytes=0-2' }); assert.equal(r.status, 206); assert.equal(await r.text(), 'abc'); assert.equal(r.headers.get('content-range'), 'bytes 0-2/9'); assert.equal(calls[0][2], 'error'); assert.match(String(r.headers.get('cache-control')), /immutable/);
  });
  test('чужой адрес не запрашивается, HTML и ошибки не отдаются', async () => {
    const n = calls.length; assert.equal((await get('http://169.254.169.254/latest')).status, 404); assert.equal(calls.length, n);
    setLiveFetch((async () => new Response('<script>', { headers: { 'content-type': 'text/html' } })) as any); assert.equal((await get(U)).status, 404); setLiveFetch((async () => new Response('x', { headers: { 'content-type': 'image/svg+xml' } })) as any); assert.equal((await get(U)).status, 404);
    setLiveFetch((async () => { throw new Error('нет сети'); }) as any); assert.equal((await get(U)).status, 502);
  });
});
describe('заготовки', () => {
  test('список на сервере и на странице совпадает, размеры по умолчанию в своих границах', async () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../public/live/meta.js'), 'utf8'); const m = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
    assert.deepEqual(Object.keys(m.KINDS).sort(), [...LIVE_KINDS].sort());
    for (const k of LIVE_KINDS) { const K = m.KINDS[k], n = m.normalize({ kind: k }); ['w', 'h', 'd'].forEach((x, i) => assert.ok(n[x] >= K.min[i] && n[x] <= K.max[i], k + x)); assert.equal(liveError({ type: 'model', ...n }), null, k); for (const p of Object.keys(K.parts)) assert.match(p, /^[a-z]{1,12}$/); }
    assert.equal(m.normalize({ kind: 'sofa', w: 99999 }).w, 340); assert.equal(m.normalize({ kind: 'нет', color: 'x' }).kind, 'fridge');
  });
});
