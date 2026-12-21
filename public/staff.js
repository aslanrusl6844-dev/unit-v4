// «👥 Сотрудники»: доступ к телефонной админке My Market (/seller/), коды входа и товары «на проверке».
(function () {
  const root = () => document.getElementById('staffRoot');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Number(n || 0).toLocaleString('ru-RU');
  const when = (d) => (d ? new Date(d).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'ещё не входил(а)');
  const ROLE = { products: 'Товары My Market' };
  let st = { data: null, msg: '' };

  const call = (path, method, body) => api(`/staff-admin${path}`, method ? { method, body: body === undefined ? undefined : JSON.stringify(body) } : {});

  function render() {
    const el = root(); if (!el) return;
    const d = st.data || { staff: [], codes: [], review: [] };
    const link = `${location.origin}/seller/`;
    let html = `<style>#staffRoot td,#staffRoot th{padding:10px 8px;text-align:left;border-top:1px solid var(--border,#E8EBEF);vertical-align:middle}#staffRoot th{font-size:12px;color:var(--text-muted);font-weight:500;border-top:0}#staffRoot .btn:disabled{opacity:.45}</style>`;
    if (st.msg) html += `<div class="panel" style="background:#FFF7E0;border-color:#F3D98B">${esc(st.msg)}</div>`;

    html += `<div class="panel"><div class="panel__head"><h2>Ссылка для телефона</h2></div>
      <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
        <code style="font-size:15px;padding:8px 12px;background:#F2F4F7;border-radius:8px">${esc(link)}</code>
        <button class="btn btn--ghost" data-copy="${esc(link)}">Скопировать</button>
      </div>
      <p style="margin:10px 0 0;font-size:13px;color:var(--text-muted)">Отправьте эту ссылку сотруднику. Он входит по своему номеру и коду из WhatsApp и видит только товары My Market — без Ozon, Kaspi, Wildberries и финансов. Можно добавить на главный экран телефона («Добавить на экран Домой»).</p></div>`;

    if (d.codes.length) {
      html += `<div class="panel" style="border-color:#F3D98B"><div class="panel__head"><h2>Коды входа — WhatsApp не доставил</h2></div>
        <table style="width:100%;border-collapse:collapse"><tr><th>Кто</th><th>Номер</th><th>Код</th><th>Действует до</th></tr>
        ${d.codes.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.phone)}</td><td><b style="font-size:20px;letter-spacing:3px">${esc(c.code)}</b></td><td>${esc(when(c.expiresAt))}</td></tr>`).join('')}</table>
        <p style="margin:8px 0 0;font-size:13px;color:var(--text-muted)">Продиктуйте код сотруднику. Код живёт 5 минут.</p></div>`;
    }

    html += `<div class="panel"><div class="panel__head"><h2>Кто имеет доступ</h2></div>
      ${d.staff.length ? `<table style="width:100%;border-collapse:collapse"><tr><th>Сотрудник</th><th>Роль</th><th>Показывает в приложении</th><th>Последний вход</th><th>Доступ</th><th></th></tr>
      ${d.staff.map((m) => `<tr style="opacity:${m.active ? 1 : 0.55}">
        <td><b>${esc(m.name)}</b><div style="font-size:12px;color:var(--text-muted)">${esc(m.phone)}</div></td>
        <td>${esc(ROLE[m.role] || m.role)}</td>
        <td><label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" data-publish="${esc(m.id)}" ${m.canPublish ? 'checked' : ''}/> ${m.canPublish ? 'сразу' : 'после вашей проверки'}</label></td>
        <td style="font-size:13px">${esc(when(m.lastLoginAt))}</td>
        <td><button class="btn btn--ghost" data-active="${esc(m.id)}" data-val="${m.active ? '0' : '1'}">${m.active ? 'Выключить' : 'Включить'}</button></td>
        <td><button class="btn btn--ghost" data-del="${esc(m.id)}" data-name="${esc(m.name)}" style="color:#DC2626">Удалить</button></td></tr>`).join('')}</table>`
        : '<p style="color:var(--text-muted)">Пока никого. Добавьте сотрудника ниже.</p>'}
      <form id="staffAdd" autocomplete="off" style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-top:14px;padding:12px;background:#F7F8FA;border-radius:10px">
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px">Имя<input name="name" required maxlength="60" placeholder="Например: Айгерим" autocomplete="off"/></label>
        <label style="display:flex;flex-direction:column;gap:4px;font-size:12px">Телефон (WhatsApp)<input name="phone" required inputmode="tel" placeholder="+7 7__ ___ __ __" autocomplete="off"/></label>
        <label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" name="canPublish"/> может сразу показывать товары в приложении</label>
        <button class="btn" type="submit">Добавить</button>
      </form></div>`;

    html += `<div class="panel"><div class="panel__head"><h2>Товары на проверке${d.review.length ? ` · ${d.review.length}` : ''}</h2></div>
      ${d.review.length ? `<table style="width:100%;border-collapse:collapse"><tr><th>Фото</th><th>Товар</th><th>Цена / остаток</th><th>Добавил(а)</th><th></th></tr>
      ${d.review.map((p) => `<tr>
        <td><div style="width:48px;height:48px;border-radius:8px;background:#EEF0F2 ${p.cover ? `url('${esc(p.cover)}') center/cover` : ''}"></div></td>
        <td><b>${esc(p.name)}</b><div style="font-size:12px;color:var(--text-muted)">${esc([p.category, p.subcategory, p.type].filter(Boolean).join(' › '))} · ${p.images.length} фото${p.videos.length ? ` · ${p.videos.length} видео` : ''}${p.article ? ` · арт. ${esc(p.article)}` : ''}</div></td>
        <td>${p.price != null ? fmt(p.price) + ' ₸' : '—'}<div style="font-size:12px;color:var(--text-muted)">${fmt(p.stock)} шт</div></td>
        <td>${esc(p.addedBy || '—')}</td>
        <td style="white-space:nowrap"><button class="btn" data-approve="${esc(p.id)}">Показать</button> <button class="btn btn--ghost" data-reject="${esc(p.id)}">В черновики</button></td></tr>`).join('')}</table>`
        : '<p style="color:var(--text-muted)">Нет товаров на проверке.</p>'}</div>`;
    el.innerHTML = html;
  }

  async function load() {
    try { st.data = await call(''); st.msg = ''; } catch (e) { st.msg = e.message; }
    render();
  }

  async function act(fn) {
    try { await fn(); await load(); } catch (e) { st.msg = e.message; render(); }
  }

  document.addEventListener('click', (e) => {
    if (!root()?.contains(e.target)) return;
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.copy) { navigator.clipboard?.writeText(b.dataset.copy); b.textContent = 'Скопировано'; return; }
    if (b.dataset.active) return act(() => call(`/${b.dataset.active}`, 'PATCH', { active: b.dataset.val === '1' }));
    if (b.dataset.del) {
      if (!confirm(`Удалить доступ «${b.dataset.name}»? Добавленные товары останутся.`)) return;
      return act(() => call(`/${b.dataset.del}`, 'DELETE'));
    }
    if (b.dataset.approve) return act(() => call(`/review/${b.dataset.approve}`, 'POST', { action: 'approve' }));
    if (b.dataset.reject) return act(() => call(`/review/${b.dataset.reject}`, 'POST', { action: 'reject' }));
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!root()?.contains(t) || !t.dataset?.publish) return;
    act(() => call(`/${t.dataset.publish}`, 'PATCH', { canPublish: t.checked }));
  });
  document.addEventListener('submit', (e) => {
    if (e.target.id !== 'staffAdd') return;
    e.preventDefault();
    const f = new FormData(e.target);
    act(() => call('', 'POST', { name: String(f.get('name') || ''), phone: String(f.get('phone') || ''), canPublish: f.get('canPublish') === 'on' }));
  });

  window.loadStaffPage = load;
})();
