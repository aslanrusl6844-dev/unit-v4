// Страница «живого» товара. Её открывают и приложение (внутри карточки), и админка (предпросмотр).
// Настройки приходят: из адреса #c=<base64url>, через window.liveSet(cfg) или postMessage({ live: cfg }).
const $ = (i) => document.getElementById(i), esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const host = (m) => { try { if (window.AndroidLive) window.AndroidLive.post(String(m.live)); else if (window.webkit?.messageHandlers?.live) window.webkit.messageHandlers.live.postMessage(m.live); else if (window.parent !== window) window.parent.postMessage(m, location.origin); } catch { /* хозяина нет */ } };
const buzz = (n) => { if (window.AndroidLive) host({ live: 'buzz' }); else navigator.vibrate && navigator.vibrate(n); };
let eng = null, cfg = null, mode = '', parts = false, flatMod = null;
const ICON = { pw: 'M12 3v8M6.600 6.600a7.600 7.600 0 1 0 10.800 0', ru: 'M4 12h16M4 8v8M20 8v8', fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5M9 12l2 2 4-4', man: 'M12 3.500a2 2 0 1 0 .01 0M12 9v6M8 10.500h8M12 15l-3 6M12 15l3 6', eye: 'M2.500 12s3.500-6 9.500-6 9.500 6 9.500 6-3.500 6-9.500 6-9.500-6-9.500-6zM12 9.500a2.500 2.500 0 1 0 .01 0', st: 'M12 3l1.800 5.200L19 10l-5.200 1.800L12 17l-1.800-5.200L5 10l5.200-1.800z' };
const svg = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[n]}"/></svg>`;
const hooks = { change: () => draw(), touched: () => $('hint').classList.add('off') };
const hint = (t, ms = 3600) => { const h = $('hint'); h.textContent = t; h.classList.remove('off'); clearTimeout(hint.t); if (ms) hint.t = setTimeout(() => h.classList.add('off'), ms); };

function draw() {
  if (!eng || !cfg) return; const three = mode === 'model', r1 = [], r2 = []; let nm = '', lab = '', cr = ''; const b = (id, text, on, ic, cls = '') => `<button data-b="${id}" class="${on ? 'on ' : ''}${cls}" aria-pressed="${!!on}">${ic ? svg(ic) : ''}${esc(text)}</button>`;
  if (three) {
    const m = eng.m, facts = cfg.facts || []; lab = '3D-модель, вид примерный'; m.acts.forEach((a, i) => { const on = a.ids.some((x) => eng.open[x]); r2.push(b('a' + i, on ? a.on : a.off, on)); }); if (m.power) r2.push(b('pw', eng.on ? 'Выключить' : 'Включить', eng.on, 'pw', 'pw')); r2.push(b('dims', 'Размеры', eng.dims, 'ru'), b('fit', 'Подойдёт?', !!eng.place, 'fit'), b('man', 'Рост 170', eng.person, 'man'), b('parts', facts.length ? 'Особенности' : 'Рассмотреть', parts, 'eye'));
    if (parts) Object.entries(m.parts).forEach(([id, p]) => r1.push(b('p' + id, p[0], eng.focus === id, facts.some((f) => f.part === id) ? 'st' : '')));
    else if (m.dial && eng.on) r1.push(`<div class="dial g"><button data-b="d-" aria-label="Меньше">−</button><span>${esc(m.dial.label())}</span><button data-b="d+" aria-label="Больше">+</button></div>`);
    const f = parts && eng.focus && facts.find((x) => x.part === eng.focus); const extra = !f && !parts && m.bedSize && eng.open.bed ? `<b>Спальное место</b>${Math.round(m.bedSize[0] * 100)} × ${Math.round(m.bedSize[1] * 100)} см, примерно` : !f && !parts && m.people && eng.open.seats ? `<b>Сядет ${m.people(eng.open)} человек${m.people(eng.open) % 10 > 1 && m.people(eng.open) % 10 < 5 && m.people(eng.open) < 11 ? 'а' : ''}</b>Считаем примерно по 60 см на каждого` : ''; const html = f ? `<b>${esc(f.title)}</b>${esc(f.text)}` : extra; $('card').hidden = !html; if ($('card').dataset.h !== html) { $('card').innerHTML = html; $('card').dataset.h = html; }
  } else {
    $('card').hidden = true; const on = eng.on, v = eng.views[eng.view] || {}; nm = eng.views.length > 1 ? v.label || `${eng.view + 1} из ${eng.views.length}` : ''; $('al').hidden = eng.view === 0; $('ar').hidden = eng.view >= eng.views.length - 1; r2.push(b('pw', (on ? 'Выключить' : 'Включить') + (eng.light ? ' свет' : ' экран'), on, 'pw', 'pw'));
    if (eng.light) { lab = on ? 'Свет показан примерно' : ''; if (on) { const T = flatMod.TINTS; (cfg.tints && cfg.tints.length ? cfg.tints : ['warm']).forEach((t, _i, a) => { if (T[t] && a.length > 1) r2.push(`<button data-b="t${t}" class="${eng.tint === t ? 'on' : ''}" aria-pressed="${eng.tint === t}"><i class="dot" style="background:${T[t][2]}"></i>${T[t][0]}</button>`); }); if (cfg.blink) r2.push(b('blink', 'Мигает', eng.blink)); r1.push(`<label class="br g">Яркость<input type="range" id="bri" min="15" max="100" value="${Math.round(eng.br * 100)}"></label>`); } }
    else { lab = on ? 'Пример изображения' : ''; if (on) { const q = eng.vd.muted; r1.push(`<div class="dial g"><button data-b="v-" aria-label="Тише">−</button><button class="w" data-b="mute" style="font-size:13.5px" aria-label="${q ? 'Включить звук' : 'Выключить звук'}">${q ? 'Без звука' : 'Звук ' + Math.round(eng.vol * 100) + '%'}</button><button data-b="v+" aria-label="Громче">+</button></div>`, `<div class="dial g"><button data-b="c-" aria-label="Предыдущий канал">‹</button><span>Канал ${eng.ch + 1}</span><button data-b="c+" aria-label="Следующий канал">›</button></div>`); const c = eng.chs[eng.ch]; if (c[2]) cr = /MDN/.test(c[2]) ? `Ролик: ${c[2]} © Blender Foundation, CC BY 3.0` : `Ролик: ${c[2]}, © Blender Foundation, CC BY 3.0`; } }
  }
  $('lab').hidden = !lab; $('lab').textContent = lab; $('nm').textContent = nm; $('cr').hidden = !cr; $('cr').textContent = cr;
  const row = (id, a) => { const el = $(id), h = a.join(''); el.hidden = !a.length; if (el.dataset.h !== h && !(document.activeElement?.id === 'bri' && id === 'r1' && a.length)) { const x = el.scrollLeft; el.innerHTML = h; el.dataset.h = h; el.scrollLeft = x; } el.classList.toggle('c', el.scrollWidth <= el.clientWidth + 1); }; row('r1', r1); row('r2', r2);
  if (three) { const top = (cfg.ui?.top || 0) + 14, bottom = Math.min(innerHeight * .4, $('bot').offsetHeight + 16 + (cfg.ui?.bottom || 0)); if (!eng.pad || eng.pad.top !== top || eng.pad.bottom !== bottom) { eng.pad = { top, bottom }; eng.go(); } }
}
function act(id) {
  hooks.touched(); buzz(12); if (mode === 'model') {
    if (id[0] === 'a' && /^a\d+$/.test(id)) eng.act(eng.m.acts[+id.slice(1)]); else if (id === 'pw') eng.power(!eng.on); else if (id === 'dims') { eng.dims = !eng.dims; eng.guides(); eng.go(); } else if (id === 'man') { eng.person = !eng.person; if (eng.person) eng.look(null); eng.guides(); eng.go(); } else if (id === 'fit') return sheet(); else if (id === 'parts') { parts = !parts; if (!parts) eng.look(null); } else if (id === 'd-' || id === 'd+') { eng.m.dial.turn(id === 'd+' ? 1 : -1); eng.go(); } else if (id[0] === 'p') { const p = id.slice(1); eng.look(eng.focus === p ? null : p); }
  } else if (id === 'pw') eng.power(!eng.on); else if (id === 'blink') { eng.blink = !eng.blink; eng.go(); } else if (id === 'mute') eng.mute(); else if (id === 'v-' || id === 'v+') eng.louder(id === 'v+' ? 1 : -1); else if (id === 'c-' || id === 'c+') eng.chan(id === 'c+' ? 1 : -1); else if (id[0] === 't') { eng.tint = id.slice(1); eng.go(); }
  draw();
}
$('bot').addEventListener('click', (e) => { const b = e.target.closest('[data-b]'); if (b) act(b.dataset.b); });
$('bot').addEventListener('input', (e) => { if (e.target.id === 'bri') { eng.br = e.target.value / 100; eng.go(); } }); $('bot').addEventListener('change', (e) => { if (e.target.id === 'bri') e.target.blur(); });
$('al').onclick = () => { buzz(10); eng.look(-1); }; $('ar').onclick = () => { buzz(10); eng.look(1); }; $('ex').onclick = () => { buzz(10); host({ live: 'expand' }); }; addEventListener('resize', () => draw());

// ---- «Подойдёт?»: место покупателя
const mem = (() => { try { return JSON.parse(localStorage.getItem('livePlace') || '{}'); } catch { return {}; } })();
function sheet() {
  const s = $('sheet'), flat = eng.m.flat, sz = eng.size, key = eng.m.o.kind, old = mem[key] || {}, cm = (v) => Math.round(v * 100); const fld = (id, t) => `<label>${t}<input id="q${id}" inputmode="decimal" autocomplete="off" maxlength="5" placeholder="${{ w: cm(sz.w) + 10, d: cm(sz.d) + 10, h: cm(sz.h) + 10 }[id]}" value="${esc(old[id] || '')}"></label>`;
  s.innerHTML = `<h2>Подойдёт ли вам?</h2><p>Измерьте место рулеткой и впишите сантиметры.</p><div class="f3">${fld('w', 'Ширина')}${fld('d', flat ? 'Длина' : 'Глубина')}${flat ? '' : fld('h', 'Высота')}</div><div id="res" role="status"></div><button class="bb" id="qs">Показать на модели</button><button class="bb s" id="qx">Закрыть</button>`; s.hidden = false;
  const num = (id) => { const e = $('q' + id); const v = e ? parseFloat(e.value.replace(',', '.')) : NaN; return v > 0 && v < 5000 ? v / 100 : 0; };
  const calc = () => { const p = { w: num('w'), d: num('d'), h: num('h') }; mem[key] = { w: $('qw').value, d: $('qd').value, h: $('qh')?.value || '' }; try { localStorage.setItem('livePlace', JSON.stringify(mem)); } catch { /* без памяти */ } if (!p.w || !p.d) { eng.setPlace(null); $('res').innerHTML = ''; $('qs').disabled = true; $('qs').style.opacity = .5; return; } $('qs').disabled = false; $('qs').style.opacity = 1; const r = eng.setPlace(p); $('res').innerHTML = `<div class="res ${r.ok ? 'y' : 'n'}"><b>${esc(r.title)}</b>${esc(r.text)}</div>`; };
  s.oninput = calc; calc(); $('qs').onclick = () => { s.hidden = true; eng.look(null); parts = false; draw(); }; $('qx').onclick = () => { s.hidden = true; eng.setPlace(null); draw(); };
}
/** Применить настройки. Неизвестный вид товара — понятный текст, а не пустой экран. */
let busy = Promise.resolve();
window.liveSet = (c) => (busy = busy.then(() => apply(c)).catch((e) => { console.error(e); hint(e && e.message ? 'Не получилось показать: ' + e.message : 'Не получилось показать', 0); host({ live: 'error' }); }));
async function apply(c) {
  if (typeof c === 'string') c = JSON.parse(c); if (!c || !['light', 'screen', 'model'].includes(c.type)) throw new Error('нет настроек'); const old = mode; cfg = c; mode = c.type; const ui = c.ui || {}, B = document.body; B.style.setProperty('--t', (ui.top || 0) + 'px'); B.style.setProperty('--b', (ui.bottom || 0) + 'px'); B.classList.toggle('inline', !!ui.inline); B.classList.toggle('flat', mode !== 'model'); $('ex').hidden = !ui.expand; $('sheet').hidden = true;
  const same = eng && (old === mode); if (!same && eng) { eng.dispose(); eng = null; parts = false; }
  if (!eng) { hint('Загружаю…', 0); if (mode === 'model') { const { Scene3D } = await import('./scene3d.js'); eng = new Scene3D($('box'), hooks); } else { flatMod = await import('./flat.js'); eng = new flatMod.Flat($('box'), hooks); } }
  if (mode !== 'model') { $('zz').hidden = true; } else { $('al').hidden = $('ar').hidden = true; eng.night = !!ui.dark; }
  await eng.set(c); draw(); if (!same) hint(mode === 'model' ? 'Крутите пальцем, нажмите на товар' : eng.views.length > 1 ? 'Листайте и приближайте пальцами' : 'Приближайте двумя пальцами'); if (ui.start && !same && mode !== 'model') eng.power(true); host({ live: 'ready' });
}
/** Приложение: карточку раскрыли на весь экран, свернули или переключили день и ночь. */
window.liveUi = (ui) => { if (!cfg) return; cfg.ui = { ...cfg.ui, ...ui }; const u = cfg.ui, B = document.body; B.style.setProperty('--t', (u.top || 0) + 'px'); B.style.setProperty('--b', (u.bottom || 0) + 'px'); B.classList.toggle('inline', !!u.inline); $('ex').hidden = !u.expand; if (mode === 'model' && eng) { eng.night = !!u.dark; eng.go(); } draw(); };
window.livePause = () => { if (eng && mode !== 'model' && eng.on) eng.power(false); };
addEventListener('message', (e) => { if (e.origin === location.origin && e.data && e.data.live && typeof e.data.live === 'object') window.liveSet(e.data.live); });
const m = /[#&]c=([A-Za-z0-9_-]+)/.exec(location.hash); if (m) { try { window.liveSet(new TextDecoder().decode(Uint8Array.from(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')), (x) => x.charCodeAt(0)))); } catch { hint('Неверная ссылка', 0); } }
window.__live = { get eng() { return eng; } }; host({ live: 'loaded' });
