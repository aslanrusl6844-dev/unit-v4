// «⇄ Перенос Ozon»: перенос карточек из одного кабинета Ozon в другой (API: /api/ozon-transfer/*).
(function () {
  const root = () => document.getElementById('oztRoot');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');
  const T = { create: ['#EAF7EF', '#16A34A', 'будет создан'], exists: ['#EEF3FF', '#005BFF', 'уже есть'], skip: ['#F3F4F6', '#6B7280', 'пропуск'], error: ['#FDECEC', '#DC2626', 'ошибка'] };
  const tag = (bg, c, t) => `<span style="display:inline-block;padding:2px 8px;border-radius:20px;font-size:11.5px;font-weight:600;background:${bg};color:${c}">${esc(t)}</span>`;
  let st = { state: null, preview: null, statuses: null, polling: null, busy: false, msg: '' };

  const call = (path, body) => api(`/ozon-transfer${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });

  function shopCard(title, s, side) {
    let body;
    if (!s || !s.configured) body = `<div style="color:var(--text-muted)">Не подключён</div>`;
    else body = `<div style="padding:10px 12px;border-radius:8px;background:${s.ok ? '#EAF7EF' : '#FDECEC'}">
        <b style="font-size:15px">${esc(s.name || '—')}</b><br>
        <span style="font-size:12.5px;color:var(--text-muted)">Client-Id ${esc(s.clientId)} · товаров: ${fmt(s.total)} · складов FBS: ${(s.warehouses || []).length}${side === 'source' && !s.custom ? ' · магазин из «Настроек»' : ''}</span>
        ${s.error ? `<div style="color:#DC2626;font-size:12.5px;margin-top:4px">${esc(s.error)}</div>` : ''}</div>`;
    const example = side === 'source' ? '3633837' : '6351066';
    // autocomplete="new-password" — чтобы браузер не подставлял сюда сохранённый пароль админки
    const form = `<form data-ozt-side="${side}" autocomplete="off" style="display:flex;flex-direction:column;gap:6px;margin-top:10px">
        <input name="ozt-client-${side}" placeholder="Client-Id (Seller ID), например ${example}" value="${esc(s?.clientId || '')}" inputmode="numeric" autocomplete="off" />
        <input name="ozt-key-${side}" type="password" placeholder="${s?.configured ? 'Api-Key сохранён ' + esc(s.apiKeyMasked || '') + ' — оставьте пустым, если тот же кабинет' : 'Api-Key (Настройки → Seller API, роль «Администратор»)'}" autocomplete="new-password" />
        <button class="btn btn--ghost" type="submit">Сохранить и проверить</button>
        ${side === 'source' && s?.custom ? '<button class="btn btn--ghost" type="button" data-ozt-reset style="font-size:12px">↺ Взять магазин из «Настроек»</button>' : ''}</form>`;
    return `<div class="panel" style="flex:1;min-width:280px;margin:0"><div class="panel__head"><h2>${title}</h2></div>${body}${form}</div>`;
  }

  function render() {
    const el = root(); if (!el) return;
    const s = st.state || {};
    const job = s.job;
    const bothOk = s.source?.ok && s.target?.ok;
    const p = st.preview;
    let html = `<style>#oztRoot .btn:disabled{opacity:.45;cursor:default}</style><div style="display:flex;gap:14px;align-items:stretch;flex-wrap:wrap">${shopCard('Откуда', s.source, 'source')}<div style="display:flex;align-items:center;font-size:28px;color:#005BFF">→</div>${shopCard('Куда', s.target, 'target')}</div>`;
    if (st.msg) html += `<div class="panel" style="margin-top:12px;background:#FFF7E0;border-color:#F3D98B">${st.msg}</div>`;

    html += `<div class="panel" style="margin-top:14px"><div class="panel__head"><h2>Шаг 1–2. Пробный запуск и перенос</h2></div>
      <label style="display:flex;gap:8px;align-items:center;font-size:13.5px;margin-bottom:10px"><input type="checkbox" id="oztOnlyActive" ${st.onlyActive ? 'checked' : ''}/> Только товары «Продаётся» и «Готов к продаже»</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn--ghost" id="oztPreviewBtn" ${!bothOk || st.busy ? 'disabled' : ''}>1. Пробный запуск (ничего не меняет)</button>
        <button class="btn" id="oztStartBtn" style="background:#005BFF" ${!bothOk || !p || !p.summary.create || st.busy || job?.running ? 'disabled' : ''}>2. Перенести ${p ? p.summary.create : ''} товаров</button>
      </div>`;
    if (job) {
      const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
      html += `<div style="margin-top:14px"><div style="height:8px;background:#EEF0F3;border-radius:5px;overflow:hidden"><i style="display:block;height:100%;width:${job.running ? pct : 100}%;background:#005BFF"></i></div>
        <div style="font-size:13px;margin-top:6px">${job.running ? `Идёт перенос: ${job.done} / ${job.total}` : `Перенос завершён`} · создано: <b>${job.imported}</b> · отклонено: <b style="color:#DC2626">${job.failed}</b>${job.pending ? ` · ждут ответа Ozon: ${job.pending}` : ''}${job.error ? ` · <span style="color:#DC2626">${esc(job.error)}</span>` : ''}</div>`;
      const bad = job.items.filter((i) => i.state === 'failed');
      if (bad.length) html += `<details style="margin-top:8px"><summary style="cursor:pointer;color:#DC2626">Отклонено Ozon: ${bad.length} — почему</summary><div class="table-wrap"><table class="table"><thead><tr><th>Артикул</th><th>Товар</th><th>Причина</th></tr></thead><tbody>${bad.map((i) => `<tr><td>${esc(i.offerId)}</td><td>${esc(i.name)}</td><td style="color:#DC2626">${esc(i.message)}</td></tr>`).join('')}</tbody></table></div></details>`;
      html += `</div>`;
    }
    if (p) {
      const S = p.summary;
      html += `<div style="display:flex;gap:10px;margin:14px 0;flex-wrap:wrap">
        ${[['Будет создано', S.create, '#16A34A'], ['Уже есть в получателе', S.exists, '#005BFF'], ['Пропуск', S.skip, '#6B7280'], ['Ошибка чтения', S.error, '#DC2626'], ['Из них с остатком на складе Ozon (FBO)', S.fbo, '#D97706']].map(([t, v, c]) => `<div style="flex:1;min-width:140px;border:1px solid var(--border);border-radius:10px;padding:10px 12px;background:#fff"><b style="font-size:22px;color:${c}">${fmt(v)}</b><div style="font-size:12px;color:var(--text-muted)">${t}</div></div>`).join('')}
      </div>
      <div class="table-wrap" style="max-height:460px;overflow:auto"><table class="table"><thead><tr><th>Артикул</th><th>Товар</th><th>Статус сейчас</th><th class="num">Цена</th><th class="num">FBS</th><th class="num">FBO</th><th>Результат</th></tr></thead><tbody>
      ${p.rows.map((r) => { const t = T[r.result]; return `<tr><td>${esc(r.offerId)}</td><td>${esc(r.name)}</td><td>${esc(r.status)}</td><td class="num">${fmt(r.price)} ₸</td><td class="num">${r.fbs}</td><td class="num">${r.fbo || ''}</td><td>${tag(t[0], t[1], t[2])}<div style="font-size:11.5px;color:var(--text-muted)">${esc(r.note)}</div></td></tr>`; }).join('')}
      </tbody></table></div>
      <p style="font-size:12.5px;color:var(--text-muted)">Штрихкоды OZN… принадлежат старому кабинету — в новом Ozon выдаст свои. Новые карточки Ozon проверяет обычно от нескольких часов до суток.</p>`;
    }
    html += `</div>`;

    const whs = s.target?.warehouses || [];
    html += `<div class="panel"><div class="panel__head"><h2>Шаг 3. Цены и остатки FBS в новом кабинете</h2></div>
      <p style="font-size:13px;color:var(--text-muted);margin-top:0">Когда карточки создадутся, переносим цену, зачёркнутую и минимальную цену, и остатки с вашего склада (как сейчас в старом кабинете).</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <select id="oztWh" ${!whs.length ? 'disabled' : ''}>${whs.length ? whs.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}${w.address ? ' — ' + esc(w.address) : ''}</option>`).join('') : '<option>В новом кабинете нет склада FBS — создайте его в Ozon (FBS → Склады)</option>'}</select>
        <button class="btn btn--ghost" id="oztStatusBtn" ${!bothOk || st.busy ? 'disabled' : ''}>Обновить статусы</button>
        <button class="btn" id="oztStocksBtn" ${!bothOk || !whs.length || st.busy ? 'disabled' : ''}>3. Перенести цены и остатки</button>
      </div>`;
    if (st.statuses) {
      const S = st.statuses.summary;
      html += `<div style="font-size:13px;margin-top:10px">В старом кабинете: <b>${S.source}</b> · уже в новом: <b>${S.inTarget}</b> · в новом «Продаётся»: <b style="color:#16A34A">${S.onSaleTarget}</b></div>
      <div class="table-wrap" style="max-height:360px;overflow:auto;margin-top:8px"><table class="table"><thead><tr><th>Артикул</th><th>Товар</th><th>Старый кабинет</th><th class="num">FBS</th><th>Новый кабинет</th><th class="num">FBS</th></tr></thead><tbody>
      ${st.statuses.rows.map((r) => `<tr><td>${esc(r.offerId)}</td><td>${esc(r.name)}</td><td>${esc(r.sourceStatus)}</td><td class="num">${r.sourceFbs}</td><td>${r.targetStatus ? esc(r.targetStatus) : '<span style="color:var(--text-muted)">нет</span>'}</td><td class="num">${r.targetFbs ?? ''}</td></tr>`).join('')}
      </tbody></table></div>`;
    }
    html += `</div>`;

    html += `<div class="panel"><div class="panel__head"><h2>Шаг 4. Обнулить остатки FBS в старом кабинете</h2></div>
      <p style="font-size:13px;color:var(--text-muted);margin-top:0">Нажимайте, когда товары в новом кабинете уже «Продаётся». Обнулим только эти товары — после этого заказы будут приходить в новый кабинет. Старый кабинет не закрывайте: туда придут возвраты. Остатки на складе Ozon (FBO) этим не трогаются — их распродать в старом кабинете.</p>
      <button class="btn" id="oztZeroBtn" style="background:#fff;color:#DC2626;border:1px solid #F4C4C4" ${!bothOk || st.busy ? 'disabled' : ''}>4. Обнулить остатки FBS в «${esc(s.source?.name || 'старом кабинете')}»</button></div>`;

    el.innerHTML = html;
    bind();
  }

  async function guard(fn) {
    if (st.busy) return;
    st.busy = true; st.msg = ''; render();
    try { await fn(); } catch (e) { st.msg = `<span style="color:#DC2626">${esc(e.body?.error || e.message)}</span>`; }
    st.busy = false; render();
  }

  function bind() {
    document.getElementById('oztOnlyActive')?.addEventListener('change', (e) => { st.onlyActive = e.target.checked; st.preview = null; render(); });
    document.querySelectorAll('#oztRoot form[data-ozt-side]').forEach((form) => form.addEventListener('submit', (e) => {
      e.preventDefault();
      const side = form.dataset.oztSide;
      const f = new FormData(form);
      guard(async () => {
        st.state = await call(`/${side}`, { clientId: f.get(`ozt-client-${side}`), apiKey: f.get(`ozt-key-${side}`) });
        st.preview = null; st.statuses = null;
        const shop = st.state[side];
        st.msg = shop?.ok ? `✅ «${esc(shop.name || '')}» подключён как «${side === 'source' ? 'Откуда' : 'Куда'}»` : '';
      });
    }));
    document.querySelector('#oztRoot [data-ozt-reset]')?.addEventListener('click', () => guard(async () => {
      st.state = await call('/source', { reset: true }); st.preview = null; st.statuses = null; st.msg = '«Откуда» — снова магазин из «Настроек»';
    }));
    document.getElementById('oztPreviewBtn')?.addEventListener('click', () => guard(async () => { st.msg = 'Читаю карточки… это занимает до минуты.'; render(); st.preview = await call('/preview', { onlyActive: !!st.onlyActive }); st.msg = ''; }));
    document.getElementById('oztStartBtn')?.addEventListener('click', () => {
      const n = st.preview?.summary?.create || 0;
      if (!window.confirm(`Создать ${n} карточек в кабинете «${st.state?.target?.name || ''}»?\n\nВ старом кабинете ничего не меняется.`)) return;
      guard(async () => { const job = await call('/start', { onlyActive: !!st.onlyActive }); st.state.job = job; poll(); });
    });
    document.getElementById('oztStatusBtn')?.addEventListener('click', () => guard(async () => { st.statuses = await call('/statuses'); }));
    document.getElementById('oztStocksBtn')?.addEventListener('click', () => {
      const wid = document.getElementById('oztWh')?.value;
      if (!window.confirm('Перенести цены и остатки FBS в новый кабинет?')) return;
      guard(async () => {
        const r = await call('/stocks', { warehouseId: wid });
        st.msg = `Товаров в новом кабинете: <b>${r.products}</b> · цены обновлены: <b>${r.prices}</b> · остатки обновлены: <b>${r.stocks}</b>${r.errorsTotal ? `<br><span style="color:#DC2626">Ошибок: ${r.errorsTotal}. ${r.errors.map(esc).join('<br>')}</span>` : ''}`;
        st.statuses = await call('/statuses');
      });
    });
    document.getElementById('oztZeroBtn')?.addEventListener('click', () => {
      const name = st.state?.source?.name || 'старом кабинете';
      const typed = window.prompt(`Обнулить остатки FBS в «${name}» у товаров, которые уже продаются в новом кабинете?\n\nНапишите ОБНУЛИТЬ, чтобы подтвердить.`);
      if (typed !== 'ОБНУЛИТЬ') return;
      guard(async () => {
        const r = await call('/zero-source', { confirm: 'ОБНУЛИТЬ' });
        st.msg = `Обнулено у <b>${r.products}</b> товаров (записей: ${r.zeroed}).${r.errors.length ? `<br><span style="color:#DC2626">${r.errors.map(esc).join('<br>')}</span>` : ''}`;
        st.statuses = await call('/statuses');
      });
    });
  }

  function poll() {
    clearInterval(st.polling);
    st.polling = setInterval(async () => {
      try {
        const job = await call('/job');
        if (st.state) st.state.job = job;
        if (!job?.running) clearInterval(st.polling);
        if (!st.busy) render();
      } catch { /* сеть — попробуем снова */ }
    }, 4000);
  }

  window.loadOzonTransferPage = async function () {
    const el = root(); if (!el) return;
    el.innerHTML = '<div class="panel">Проверяю кабинеты Ozon…</div>';
    try {
      st.state = await call('/state');
      if (st.state.job?.running) poll();
    } catch (e) { st.msg = `<span style="color:#DC2626">${esc(e.message)}</span>`; }
    render();
  };
})();
// страница открыта по ссылке #oztransfer до загрузки этого файла
if (location.hash === '#oztransfer') window.loadOzonTransferPage();
