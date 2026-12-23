// Безопасность входа в админку: окно «код из телефона» и панель «Настройки → 🛡️ Безопасность».
// Подключается раньше dashboard.js: перехватывает ответ «нужен код» и после ввода повторяет запрос.
(function () {
  const real = window.fetch.bind(window);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const post = async (path, body) => {
    const r = await real('/api/admin-security/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Не получилось, попробуйте ещё раз');
    return j;
  };
  const css = document.createElement('style');
  css.textContent = `
  .sec-ov{position:fixed;inset:0;z-index:100000;background:rgba(15,20,35,.72);display:grid;place-items:center;padding:16px;font-family:Inter,system-ui,sans-serif}
  .sec-card{background:#fff;color:#14182a;border-radius:20px;padding:24px;width:100%;max-width:380px;box-shadow:0 20px 60px rgba(0,0,0,.35)}
  .sec-card h2{margin:0 0 6px;font-size:21px}.sec-card p{margin:0 0 14px;font-size:15px;line-height:1.45;color:#4b5166}
  .sec-in{width:100%;box-sizing:border-box;font-size:26px;letter-spacing:.16em;text-align:center;padding:12px;border:1.5px solid #c9cedd;border-radius:14px;background:#fff;color:#14182a}
  .sec-in:focus{outline:3px solid #9cc0ff;border-color:#005bff}
  .sec-btn{min-height:46px;padding:0 18px;border:0;border-radius:14px;background:#005bff;color:#fff;font-weight:700;font-size:15px;cursor:pointer}.sec-btn[disabled]{opacity:.55}
  .sec-btn--g{background:#eef1f7;color:#14182a}.sec-btn--r{background:#fdecec;color:#b42318}.sec-card .sec-btn{width:100%;margin-top:12px}
  .sec-err{color:#b42318;font-size:14px;min-height:20px;margin-top:8px}
  .sec-row{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}.sec-box{color:#14182a;font-size:15px;line-height:1.5}.sec-box ol{padding-left:20px;margin:10px 0}.sec-box li{margin:8px 0}
  .sec-ok{color:#13803d;font-weight:700}.sec-no{color:#b42318;font-weight:700}
  .sec-key{font-family:"IBM Plex Mono",ui-monospace,monospace;background:#f3f5fa;border-radius:12px;padding:12px;word-break:break-all;font-size:15px;user-select:all}
  .sec-rec{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0}.sec-rec span{font-family:"IBM Plex Mono",ui-monospace,monospace;background:#f3f5fa;border-radius:10px;padding:8px;text-align:center}
  .sec-box .sec-in{max-width:260px;font-size:21px}`;
  document.head.appendChild(css);

  // ---- окно ввода кода
  let asking = null;
  function ask() {
    if (asking) return asking;
    asking = new Promise((resolve) => {
      document.documentElement.classList.remove('mm-boot');
      const ov = document.createElement('div');
      ov.className = 'sec-ov';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      ov.innerHTML = '<form class="sec-card"><h2>Код из телефона</h2><p>Откройте приложение с кодами на телефоне и введите 6 цифр для My Market Admin.</p><input class="sec-in" aria-label="Код из телефона" autocomplete="one-time-code" inputmode="numeric" maxlength="16" required><div class="sec-err" role="alert"></div><button class="sec-btn" type="submit">Войти</button><button class="sec-btn sec-btn--g" type="button">Ввести запасной код</button></form>';
      document.body.appendChild(ov);
      const f = ov.firstChild, inp = f.querySelector('input'), err = f.querySelector('.sec-err'), [go, alt] = f.querySelectorAll('button');
      inp.focus();
      alt.onclick = () => { inp.inputMode = 'text'; inp.value = ''; inp.placeholder = 'xxxxx-xxxxx'; inp.style.fontSize = '20px'; alt.remove(); f.querySelector('p').textContent = 'Введите один из запасных кодов, которые вы сохранили при включении. Каждый работает один раз.'; inp.focus(); };
      inp.oninput = () => { if (/^\d{6}$/.test(inp.value) && !go.disabled) f.requestSubmit(); };
      f.onsubmit = async (e) => {
        e.preventDefault();
        if (go.disabled) return;
        go.disabled = true; err.textContent = '';
        try { await post('verify', { code: inp.value }); ov.remove(); asking = null; resolve(); }
        catch (x) { err.textContent = x.message; inp.value = ''; inp.focus(); }
        go.disabled = false;
      };
    });
    return asking;
  }
  window.fetch = async function (input, init) {
    // Request с телом второй раз не отправить — держим копию.
    const again = input instanceof Request ? input.clone() : input;
    const r = await real(input, init);
    if (r.status !== 403 || r.headers.get('X-Admin-2FA') !== 'required') return r;
    await ask();
    return real(again, init);
  };

  // ---- панель в настройках
  const when = (v) => new Date(v).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const box = () => document.getElementById('securityBox');
  async function load() {
    const el = box();
    if (!el) return;
    let s;
    try { const r = await window.fetch('/api/admin-security/status'); s = await r.json(); if (!r.ok) throw new Error(s.error); if (s.enabled && !s.trusted) { await ask(); return load(); } } catch (e) { el.textContent = 'Не удалось загрузить: ' + e.message; return; }
    const b = s.backup, fresh = b && b.at && Date.now() - Date.parse(b.at) < 36 * 3600e3;
    el.className = 'sec-box';
    el.innerHTML = `<div>Вход с кодом из телефона: ${s.enabled ? '<span class="sec-ok">включён</span>' : '<span class="sec-no">выключен</span>'}${s.enabled ? `<br>Запасных кодов осталось: ${Number(s.recoveryLeft)}` : ''}</div>
      <div style="margin-top:6px">Копия базы: ${b && b.at ? `<span class="${fresh ? 'sec-ok' : 'sec-no'}">${esc(when(b.at))}</span>, вне сервера: ${b.offsite ? '<span class="sec-ok">есть</span>' : '<span class="sec-no">нет</span>'}` : 'данных пока нет'}</div>
      <div class="sec-row">${s.enabled ? `${s.hasBackupKey ? '<button class="sec-btn sec-btn--g" data-a="key">Ключ от копий базы</button>' : ''}<button class="sec-btn sec-btn--g" data-a="out">Выйти на других устройствах</button><button class="sec-btn sec-btn--r" data-a="off">Выключить код</button>` : '<button class="sec-btn" data-a="on">Включить код из телефона</button>'}</div><div class="sec-err" role="alert"></div><div id="secMore"></div>`;
    el.querySelectorAll('[data-a]').forEach((x) => { x.onclick = () => act[x.dataset.a]().catch((e) => { el.querySelector('.sec-err').textContent = e.message; }); });
  }
  const more = (html) => { const m = document.getElementById('secMore'); m.innerHTML = html; return m; };
  const codeForm = (text, btn) => `<form style="margin-top:12px"><p style="margin:0 0 8px">${text}</p><input class="sec-in" aria-label="Код из телефона" inputmode="numeric" autocomplete="one-time-code" maxlength="16" required><div class="sec-err" role="alert"></div><button class="sec-btn" type="submit">${btn}</button></form>`;
  const onCode = (m, f) => { const form = m.querySelector('form'), i = form.querySelector('input'), e = form.querySelector('.sec-err'), b = form.querySelector('button'); i.focus(); form.onsubmit = async (ev) => { ev.preventDefault(); b.disabled = true; e.textContent = ''; try { await f(i.value); } catch (x) { e.textContent = x.message; i.value = ''; } b.disabled = false; }; };
  const copy = (btn, text) => { btn.onclick = async () => { try { await navigator.clipboard.writeText(text); btn.textContent = 'Скопировано ✓'; } catch { btn.textContent = 'Выделите и скопируйте вручную'; } }; };
  const act = {
    async on() {
      const s = await post('setup');
      const m = more(`<ol><li>Установите на телефон <b>Google Authenticator</b> (Play Маркет, бесплатно).</li><li>Если админка открыта на этом же телефоне, нажмите <a href="${esc(s.uri)}">«Добавить в приложение»</a>. Если на компьютере, наведите камеру приложения на картинку:<br><img src="${esc(s.qr)}" width="200" height="200" alt="QR-код для приложения с кодами" style="margin-top:8px;border-radius:12px"><details><summary>Ввести ключ вручную</summary><div class="sec-key">${esc(s.secret)}</div></details></li><li>Введите 6 цифр, которые покажет приложение.</li></ol>${codeForm('Код из приложения', 'Включить')}`);
      onCode(m, async (code) => {
        const r = await post('enable', { code });
        const k = more(`<h3 class="sec-ok">Готово, код включён</h3><p>Сохраните эти запасные коды: сфотографируйте или запишите. Они нужны, если потеряете телефон. Каждый работает один раз, и больше мы их не покажем.</p><div class="sec-rec">${r.recovery.map((c) => `<span>${esc(c)}</span>`).join('')}</div><div class="sec-row"><button class="sec-btn sec-btn--g" type="button">Скопировать</button><button class="sec-btn" type="button">Я сохранил</button></div>`);
        const [c, done] = k.querySelectorAll('button'); copy(c, r.recovery.join('\n')); done.onclick = load;
      });
    },
    async off() { onCode(more(codeForm('Чтобы выключить, введите новый код из телефона', 'Выключить')), async (code) => { await post('disable', { code }); load(); }); },
    async out() { await post('logout-all'); more('<p class="sec-ok">Готово. На других устройствах снова попросят код.</p>'); },
    async key() { onCode(more(codeForm('Чтобы показать ключ, введите новый код из телефона', 'Показать')), async (code) => { const r = await post('backup-key', { code }); const m = more(`<p>Сохраните ключ отдельно от сервера. Без него копию базы не открыть, никому его не присылайте.</p><div class="sec-key">${esc(r.key)}</div><div class="sec-row"><button class="sec-btn sec-btn--g" type="button">Скопировать</button></div>`); copy(m.querySelector('button'), r.key); }); },
  };
  window.loadSecurity = load;
})();
