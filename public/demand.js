// «Что хотят покупатели» (My Market → Аналитика, сверху): поиск, Баурсак и фото в одном списке, с городами.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SRC = { search: 'Поиск', chat: 'Баурсак', voice: 'Голос', photo: 'Фото' };
  const RSRC = { search: 'Поиск', product: 'Карточка товара', chat: 'Баурсак', voice: 'Голос', photo: 'Фото' };
  const ST = { no: ['#C21A3E', 'У нас нет'], out: ['#C21A3E', 'Закончился'], similar: ['#8A5200', 'Есть похожее'], yes: ['#10893E', 'Есть в продаже'] };
  const HINT = { '': 'Поиск, вопросы Баурсаку, голос и фото вместе.', search: 'Что набирали в поиске на главной.', chat: 'Что писали Баурсаку текстом.', voice: 'Что говорили Баурсаку голосом.', photo: 'Какие товары присылали Баурсаку на фото.', wait: 'Нажмите на товар, чтобы увидеть его города.' };
  const f = { days: 7, src: '', city: '', missing: false, open: '', all: false };
  let data = null, err = '', seq = 0;
  const ymd = (d) => d.toISOString().slice(0, 10);
  function box() {
    const tab = document.getElementById('mymarketAnalyticsTab'); if (!tab) return null;
    let b = document.getElementById('mmDemand');
    if (!b) { b = document.createElement('div'); b.id = 'mmDemand'; b.style.marginBottom = '16px'; }
    if (tab.firstElementChild !== b) tab.prepend(b);
    return b;
  }
  const sum = (r, city, src) => r.cells.reduce((n, c) => n + ((!city || c.city === city) && (!src || c.source === src) ? c.count : 0), 0);
  const group = (cells, key) => { const m = {}; cells.forEach((c) => { m[c[key]] = (m[c[key]] || 0) + c.count; }); return Object.entries(m).sort((a, b) => b[1] - a[1]); };
  const bars = (list) => { const top = Math.max(1, ...list.map((x) => x[1])); return list.map(([l, n]) => `<div style="display:grid;grid-template-columns:minmax(90px,130px) minmax(0,1fr) 40px;gap:10px;align-items:center;min-height:28px;font-size:14px"><span>${esc(l)}</span><i style="display:block;height:10px;border-radius:0 4px 4px 0;background:#005BFF;width:${Math.max(2, n / top * 100)}%"></i><b style="text-align:right">${n}</b></div>`).join(''); };
  const chip = (attr, v, on, t) => `<button data-dm="${attr}" data-v="${esc(v)}" aria-pressed="${on}" style="min-height:40px;padding:0 14px;border:0;border-radius:10px;font:600 14px var(--font-body);cursor:pointer;background:${on ? '#070707' : '#F2F4F7'};color:${on ? '#fff' : '#070707'}">${t}</button>`;
  const tg = (n) => Math.round(n).toLocaleString('ru-RU') + ' ₸';
  const EMPTY = '<p style="color:var(--text-muted)">Пока пусто.</p>';
  const wide = () => (box()?.clientWidth || 0) >= 760;
  /** Строка списка: нажали — справа (на телефоне сразу под строкой) города именно этого товара. */
  const row = (id, name, n, sub, detail) => { const on = f.open === id; return `<div style="border-top:1px solid #E8EBEF">
    <button data-dm="open" data-v="${esc(id)}" aria-expanded="${on}" style="width:100%;border:0;border-radius:10px;background:${on ? '#E8F0FF' : 'none'};text-align:left;padding:11px 10px;cursor:pointer;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 12px;font:inherit;color:inherit"><b style="font-size:15px;overflow-wrap:anywhere">${esc(name)}</b><b style="font-size:18px">${n}</b>
    <span style="grid-column:1/-1;font-size:13px;color:var(--text-muted)">${sub}</span></button>${on && !wide() ? `<div style="padding:4px 10px 14px">${detail()}</div>` : ''}</div>`; };
  /** Правая сторона: города выбранного товара, а пока ничего не выбрано — города всего раздела. */
  const side = (picked, cities) => `<div><div style="position:sticky;top:120px">${picked && wide()
    ? `<div style="display:flex;gap:10px;align-items:center;justify-content:space-between"><b style="font-size:16px;overflow-wrap:anywhere">${esc(picked.name)}</b><button class="btn btn--ghost" data-dm="open" data-v="${esc(picked.id)}" style="min-height:40px;white-space:nowrap">Все товары</button></div><div style="margin-top:8px">${picked.detail()}</div>`
    : `<b style="font-size:16px">Города по всем товарам</b><div style="margin-top:8px">${bars(cities.slice(0, 15)) || EMPTY}</div>`}</div></div>`;
  const part = (t, html) => `<div style="margin-top:14px"><b style="font-size:13px">${t}</b>${html}</div>`;
  const GRID = '<div class="ozgrid2" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));margin:0;align-items:start">';
  // Напоминания: кто-то нажал «Напомнить, когда появится» — самый точный спрос.
  function waits() {
    const rows = (data.reminders || []).map((r) => ({ ...r, here: f.city ? (r.cities.find((c) => c.city === f.city) || {}).count || 0 : r.people })).filter((r) => r.here);
    const total = (k) => rows.reduce((n, r) => n + r[k], 0), all = f.city ? ' (все города)' : '';
    const tile = (t, n, c) => `<div class="ozk"><div class="ozk__l">${t}</div><div class="ozk__v"${c ? ` style="color:${c}"` : ''}>${n}</div></div>`;
    const cities = group((data.reminders || []).flatMap((r) => r.cities.filter((c) => !f.city || c.city === f.city)), 'city');
    const items = rows.map((r) => ({ r, id: r.product + r.memory, name: `${/^[а-яё]/.test(r.product) ? r.product[0].toUpperCase() + r.product.slice(1) : r.product}${r.memory ? `, ${r.memory}` : ''}`,
      detail: () => `${bars(group(r.cities, 'city'))}${part('Где нажали', bars(r.sources.map((c) => [RSRC[c.source] || c.source, c.count])))}<div style="font-size:14px;margin-top:14px">Сообщили: <b>${r.notified}</b> · Купили: <b>${r.bought}</b></div>` }));
    return `<div style="display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(150px,45%),1fr));margin:14px 0">${tile('Попросили напомнить', total('here'))}${tile('Ещё ждут' + all, total('waiting'), '#C21A3E')}${tile('Сообщили' + all, total('notified'))}${tile('Купили' + all, total('bought'))}</div>
      ${GRID}<div><b style="font-size:16px">Чего ждут покупатели</b>
      <div style="font-size:13px;color:var(--text-muted);margin:2px 0 10px">Нажали «Напомнить, когда появится».</div>
      ${items.map(({ r, id, name, detail }) => row(id, name, r.here, `${r.waiting ? `<b style="color:#C21A3E">Ещё ждут: ${r.waiting}</b>` : '<b style="color:#10893E">Всем сообщили</b>'}${r.maxPrice ? ` · готовы платить до ${tg(r.maxPrice.max)}` : ''} · с ${new Date(r.since).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}`, detail)).join('') || '<p style="color:var(--text-muted)">За это время никто не просил напомнить.</p>'}</div>
        ${side(items.find((x) => x.id === f.open), cities)}</div>`;
  }
  function view() {
    const rows = data.rows.map((r) => ({ ...r, n: sum(r, f.city, f.src) })).filter((r) => r.n).sort((a, b) => b.n - a.n);
    const miss = (r) => r.status === 'no' || r.status === 'out';
    const shown = f.missing ? rows.filter(miss) : rows;
    const total = rows.reduce((n, r) => n + r.n, 0), none = rows.filter(miss).reduce((n, r) => n + r.n, 0);
    // В своём разделе — только свои запросы. «Откуда» и слова покупателей нужны лишь во «Всё», где разделы вместе.
    const mine = (r) => r.cells.filter((c) => !f.src || c.source === f.src);
    const cells = shown.flatMap((r) => mine(r).filter((c) => !f.city || c.city === f.city));
    const items = (f.all ? shown : shown.slice(0, 12)).map((r) => ({ r, id: r.name, name: r.name,
      detail: () => `${bars(group(mine(r), 'city'))}${f.src ? '' : part('Откуда спросили', bars(group(r.cells, 'source').map(([k, n]) => [SRC[k] || k, n])))}${!f.src && r.phrases.length ? part('Как спрашивают', `<div style="font-size:14px;color:var(--text-muted);overflow-wrap:anywhere">${r.phrases.map((p) => `«${esc(p)}»`).join(', ')}</div>`) : ''}` }));
    return `<div class="ozkgrid" style="grid-template-columns:repeat(2,minmax(0,1fr));margin:14px 0">
        <div class="ozk"><div class="ozk__l">Всего запросов</div><div class="ozk__v">${total}</div></div>
        <div class="ozk"><div class="ozk__l">Просили то, чего нет</div><div class="ozk__v" style="color:#C21A3E">${none}</div></div></div>
      ${GRID}<div><div style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:4px"><b style="font-size:16px">Чего хотят больше всего</b>${chip('missing', '', f.missing, 'Только чего у нас нет')}</div>
          ${items.map(({ r, detail }) => { const top = group(mine(r), 'city'); return row(r.name, r.name, r.n, `<b style="color:${ST[r.status][0]}">${ST[r.status][1]}</b>${!f.city && top[0] ? ` · ${esc(top[0][0])}${top.length > 1 ? ` и ещё ${top.length - 1}` : ''}` : ''}`, detail); }).join('') || '<p style="color:var(--text-muted)">За это время таких запросов нет.</p>'}
          ${shown.length > 12 ? `<button class="btn btn--ghost" data-dm="all" style="min-height:44px;margin-top:8px">${f.all ? 'Свернуть' : `Показать все: ${shown.length}`}</button>` : ''}</div>
        ${side(items.find((x) => x.id === f.open), group(cells, 'city'))}</div>`;
  }
  function render() {
    const b = box(); if (!b) return;
    const cities = data ? [...new Set([...data.rows.flatMap((r) => r.cells.map((c) => c.city)), ...(data.reminders || []).flatMap((r) => r.cities.map((c) => c.city))])].sort((x, y) => x.localeCompare(y, 'ru')) : [];
    if (f.city && data && !cities.includes(f.city)) f.city = '';
    b.innerHTML = `<div class="panel"><b style="font-size:18px">Что хотят покупатели</b>
      <div style="font-size:13px;color:var(--text-muted);margin:2px 0 12px">${HINT[f.src]} ${f.src !== '' && f.src !== 'chat' ? '' : data && !data.since ? 'Вопросы Баурсаку начнут появляться здесь с первого нового вопроса.' : data ? `Вопросы Баурсаку записываем с ${new Date(data.since).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}.` : ''}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">${[[1, 'Сегодня'], [7, '7 дней'], [30, '30 дней']].map(([v, t]) => chip('days', v, f.days === v, t)).join('')}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">${[['', 'Всё'], ...Object.entries(SRC), ['wait', 'Чего ждут покупатели']].map(([v, t]) => chip('src', v, f.src === v, t)).join('')}
      <select id="mmDemandCity" aria-label="Город" style="min-height:40px;border-radius:10px;border:1px solid #D5DBE2;padding:0 10px;font-size:16px;max-width:100%"><option value="">Все города</option>${cities.map((c) => `<option ${c === f.city ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      ${err ? `<p role="alert" style="color:#C21A3E">${esc(err)}</p>` : data ? (f.src === 'wait' ? waits() : view()) : '<p style="color:var(--text-muted)">Собираем запросы…</p>'}</div>`;
  }
  window.loadDemand = async () => {
    const my = ++seq; render();
    const now = new Date(Date.now() + 5 * 3600e3);
    try {
      const r = await api(`/shop-admin/overview/demand?from=${ymd(new Date(now - (f.days - 1) * 864e5))}&to=${ymd(now)}`);
      if (my !== seq) return; data = r; err = '';
    } catch (e) { if (my !== seq) return; err = 'Не удалось собрать запросы: ' + (e?.message || e); }
    render();
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-dm]'); if (!b || !document.getElementById('mmDemand')?.contains(b)) return;
    const k = b.dataset.dm, v = b.dataset.v;
    if (k === 'days') { f.days = +v; data = null; window.loadDemand(); return; }
    if (k === 'src') { f.src = v; f.open = ''; f.all = false; } else if (k === 'missing') f.missing = !f.missing; else if (k === 'all') f.all = !f.all; else if (k === 'open') f.open = f.open === v ? '' : v;
    render();
  });
  let was = null;
  window.addEventListener('resize', () => { const w = wide(); if (was !== null && w !== was && f.open) render(); was = w; });
  document.addEventListener('change', (e) => { if (e.target.id === 'mmDemandCity') { f.city = e.target.value; render(); } });
}());
