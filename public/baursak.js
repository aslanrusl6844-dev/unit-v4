// «Баурсак»: память ответов, расход на ИИ и потолок (My Market → Аналитика).
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const f = { open: false, tab: 'mem', q: '', take: 30, edit: '', add: false, cap: false };
  let data = null, err = '', note = '', seq = 0, timer = null;
  const FIELD = 'width:100%;box-sizing:border-box;border:1px solid #C9D0D8;border-radius:10px;padding:10px 12px;font:inherit;font-size:16px;background:#fff;color:inherit';
  const usd = (n) => `${(n || 0).toFixed(n && n < 1 ? 2 : n < 100 ? 1 : 0).replace(/\.0+$/, '').replace('.', ',')} $`;
  const count = (n, a, b, c) => { const x = n % 100, y = n % 10; return `${n.toLocaleString('ru-RU')} ${x > 10 && x < 20 ? c : y === 1 ? a : y > 1 && y < 5 ? b : c}`; };
  const btn = (k, v, t, main) => `<button class="btn ${main ? '' : 'btn--ghost'}" data-bk="${k}" data-v="${esc(v)}" style="min-height:44px">${t}</button>`;
  function box() {
    const after = document.getElementById('mmDemand'); if (!after) return null;
    let b = document.getElementById('mmBaursak');
    if (!b) { b = document.createElement('div'); b.id = 'mmBaursak'; b.style.marginBottom = '16px'; }
    if (after.nextElementSibling !== b) after.after(b);
    return b;
  }
  const send = (path, method, body) => api(`/shop-admin/baursak${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  function money() {
    const m = data.money, a = m.answers, free = a.memory + a.ready + a.search + a.plain, all = free + a.ai;
    const part = m.cap > 0 ? Math.min(100, Math.round(m.month / m.cap * 100)) : 100;
    const state = m.state === 'month' ? 'Деньги на месяц закончились. Баурсак отвечает бесплатно: готовые ответы и поиск по каталогу.' : m.state === 'day' ? 'Сегодняшняя часть денег закончилась. До полуночи Баурсак отвечает бесплатно: готовые ответы и поиск.' : '';
    return `<div class="ozkgrid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin:14px 0">
      <div class="ozk"><div class="ozk__l">Потрачено за месяц</div><div class="ozk__v">${usd(m.month)}</div><div style="font-size:13px;color:var(--text-muted)">сегодня ${usd(m.today)}</div></div>
      <div class="ozk"><div class="ozk__l">Ответов за месяц</div><div class="ozk__v">${all.toLocaleString('ru-RU')}</div><div style="font-size:13px;color:var(--text-muted)">${all ? `бесплатно ${Math.round(free / all * 100)}%` : 'пока нет'}</div></div></div>
      <div role="img" aria-label="Потрачено ${part}% потолка" style="height:8px;border-radius:4px;background:#E8EBEF;overflow:hidden"><i style="display:block;height:100%;width:${part}%;background:${part >= 80 ? '#C21A3E' : '#1F7A4D'}"></i></div>
      <div style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin:8px 0 4px"><span>Потолок ${usd(m.cap)} в месяц</span>${f.cap ? '' : btn('cap', '1', 'Изменить потолок')}</div>
      ${f.cap ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-bottom:8px"><label style="flex:1 1 140px;font-size:14px">Долларов в месяц<input id="bkCap" type="number" inputmode="decimal" min="0" max="2000" value="${esc(m.cap)}" style="${FIELD};margin-top:4px"></label>${btn('capsave', '', 'Сохранить', true)}${btn('cap', '', 'Отмена')}</div>` : ''}
      ${state ? `<p role="status" style="color:#C21A3E;margin:4px 0">${state}</p>` : ''}
      ${all ? `<p style="font-size:14px;color:var(--text-muted);margin:4px 0">Отвечал ИИ: ${a.ai}. Из памяти: ${a.memory}. Готовые: ${a.ready}. Поиск без ИИ: ${a.search + a.plain}.</p>` : ''}`;
  }
  const area = (id, v, label) => `<label style="display:block;font-size:14px;margin-top:10px">${label}<textarea id="${id}" rows="5" maxlength="2000" style="${FIELD};margin-top:4px;resize:vertical">${esc(v)}</textarea></label>`;
  function memory() {
    return `${f.add ? `<div style="padding:12px 0"><label style="display:block;font-size:14px">Вопрос покупателя<input id="bkQ" maxlength="200" placeholder="Есть рассрочка?" style="${FIELD};margin-top:4px"></label>${area('bkT', '', 'Ответ Баурсака')}<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${btn('addsave', '', 'Сохранить ответ', true)}${btn('add', '', 'Отмена')}</div></div>` : `<div style="margin:12px 0">${btn('add', '1', 'Добавить свой ответ')}</div>`}
      <input id="bkSearch" type="search" aria-label="Найти вопрос или ответ" placeholder="Найти вопрос или ответ" value="${esc(f.q)}" style="${FIELD}">
      <p style="font-size:14px;color:var(--text-muted);margin:8px 0">${count(data.total, 'ответ', 'ответа', 'ответов')} в памяти. Сверху те, что спрашивают чаще.</p>
      ${data.rows.map((r) => `<div style="border-top:1px solid #E8EBEF;padding:12px 0">
        <div style="display:flex;justify-content:space-between;gap:12px"><b style="font-size:15px;overflow-wrap:anywhere">${esc(r.question)}</b><span style="font-size:13px;white-space:nowrap">${r.hits ? `пригодился ${count(r.hits, 'раз', 'раза', 'раз')}` : 'новый'}</span></div>
        <div style="font-size:13px;color:var(--text-muted);margin-top:2px">${r.kind === 'manual' ? 'Ваш ответ' : r.stale ? 'Цены или наличие изменились, на следующий вопрос ответит заново' : 'Запомнил сам'}</div>
        ${f.edit === r.id ? `${area('bkT', r.text, 'Ответ Баурсака')}<p style="font-size:13px;color:var(--text-muted);margin:6px 0">После правки ответ сам не меняется. Если в нём есть цена, следите за ней.</p><div style="display:flex;gap:8px;flex-wrap:wrap">${btn('save', r.id, 'Сохранить', true)}${btn('edit', '', 'Отмена')}</div>`
    : `<div style="margin-top:6px;white-space:pre-line;overflow-wrap:anywhere;font-size:14px">${esc(r.text)}</div>${r.cards.length ? `<div style="font-size:13px;color:var(--text-muted);margin-top:6px;overflow-wrap:anywhere">Показывает: ${r.cards.map(esc).join(', ')}</div>` : ''}<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">${btn('edit', r.id, 'Изменить')}${btn('del', r.id, 'Удалить')}</div>`}</div>`).join('') || `<p style="color:var(--text-muted)">${f.q ? 'Ничего не нашлось.' : 'Память пока пустая. Первые ответы появятся с первыми вопросами покупателей.'}</p>`}
      ${data.total > data.rows.length && f.take < 200 ? btn('more', '', 'Показать ещё') : ''}`;
  }
  const ready = () => `<p style="font-size:14px;color:var(--text-muted);margin:12px 0">На эти вопросы Баурсак отвечает сразу и бесплатно.</p>${data.ready.map((r) => `<div style="border-top:1px solid #E8EBEF;padding:12px 0"><b style="font-size:15px">${esc(r.title)}</b>${r.own ? '<span style="font-size:13px;color:var(--text-muted)"> · ваш текст</span>' : ''}
      ${f.edit === r.id ? `${area('bkRu', r.ru, 'По-русски')}${area('bkKk', r.kk, 'По-казахски')}<p style="font-size:13px;color:var(--text-muted);margin:6px 0">Пустое поле вернёт первоначальный текст.</p><div style="display:flex;gap:8px;flex-wrap:wrap">${btn('rsave', r.id, 'Сохранить', true)}${btn('edit', '', 'Отмена')}</div>`
    : `<div style="margin-top:6px;font-size:14px;overflow-wrap:anywhere">${esc(r.ru)}</div><div style="margin-top:8px">${btn('edit', r.id, 'Изменить')}</div>`}</div>`).join('')}`;
  function render() {
    const b = box(); if (!b) return;
    const tab = (v, t) => `<button data-bk="tab" data-v="${v}" aria-pressed="${f.tab === v}" style="min-height:44px;padding:0 14px;border-radius:10px;border:1px solid ${f.tab === v ? '#1F2A37' : '#D5DBE2'};background:${f.tab === v ? '#1F2A37' : '#fff'};color:${f.tab === v ? '#fff' : 'inherit'};font:inherit;font-size:14px;cursor:pointer">${t}</button>`;
    b.innerHTML = `<div class="panel"><b style="font-size:18px">Баурсак: ответы и расходы</b>
      <div style="font-size:13px;color:var(--text-muted);margin:2px 0 0">На повторные вопросы он отвечает отсюда, без оплаты за ИИ.</div>
      ${note ? `<p role="status" style="color:#1F7A4D;margin:8px 0 0">${esc(note)}</p>` : ''}${err ? `<p role="alert" style="color:#C21A3E;margin:8px 0 0">${esc(err)}</p>` : ''}
      ${data ? `${money()}${f.open ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">${tab('mem', 'Память')}${tab('ready', 'Готовые ответы')}</div>${f.tab === 'mem' ? memory() : ready()}<div style="margin-top:12px">${btn('open', '', 'Свернуть')}</div>` : `<div style="margin-top:8px">${btn('open', '1', 'Вопросы и ответы')}</div>`}` : err ? '' : '<p style="color:var(--text-muted)">Загружаем…</p>'}</div>`;
  }
  async function load() {
    const my = ++seq;
    try { const r = await api(`/shop-admin/baursak?q=${encodeURIComponent(f.q)}&take=${f.take}`); if (my !== seq) return; data = r; err = ''; } catch (e) { if (my !== seq) return; err = 'Не загрузилось: ' + (e?.message || e); }
    const s = document.activeElement?.id === 'bkSearch' ? document.activeElement.selectionStart : null;
    render();
    if (s != null) { const i = document.getElementById('bkSearch'); i?.focus(); i?.setSelectionRange(s, s); }
  }
  async function act(fn, done) {
    try { await fn(); err = ''; note = done; f.edit = ''; f.add = false; f.cap = false; await load(); } catch (e) {
      // Текст в поле не теряем: показываем ошибку, не перерисовывая форму.
      window.alert(e?.message || 'Не сохранилось, попробуйте ещё раз');
    }
  }
  window.loadBaursak = () => { render(); return load(); };
  const val = (id) => document.getElementById(id)?.value ?? '';
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bk]'); if (!b || !document.getElementById('mmBaursak')?.contains(b)) return;
    const k = b.dataset.bk, v = b.dataset.v; note = '';
    if (k === 'capsave') { const n = Number(val('bkCap').replace(',', '.')); if (val('bkCap').trim() === '') return; return void act(() => send('/cap', 'PATCH', { usd: n }), 'Потолок сохранён'); }
    if (k === 'save') { const t = val('bkT'); return void act(() => send(`/answers/${encodeURIComponent(v)}`, 'PATCH', { text: t }), 'Ответ сохранён'); }
    if (k === 'addsave') { const question = val('bkQ'), text = val('bkT'); return void act(() => send('/answers', 'POST', { question, text }), 'Ответ добавлен'); }
    if (k === 'rsave') { const ru = val('bkRu'), kk = val('bkKk'); return void act(async () => { await send(`/ready/${v}`, 'PATCH', { lang: 'ru', text: ru }); await send(`/ready/${v}`, 'PATCH', { lang: 'kk', text: kk }); }, 'Ответ сохранён'); }
    if (k === 'del') { if (!window.confirm('Удалить этот ответ? На следующий такой вопрос Баурсак ответит заново.')) return; return void act(() => send(`/answers/${encodeURIComponent(v)}`, 'DELETE'), 'Ответ удалён'); }
    if (k === 'more') { f.take = Math.min(200, f.take + 50); return void load(); }
    if (k === 'open' || k === 'add' || k === 'cap') f[k] = !!v; else if (k === 'tab') { f.tab = v; f.edit = ''; } else if (k === 'edit') f.edit = v;
    render();
  });
  document.addEventListener('input', (e) => { if (e.target.id !== 'bkSearch') return; f.q = e.target.value; f.take = 30; clearTimeout(timer); timer = setTimeout(load, 350); });
}());
