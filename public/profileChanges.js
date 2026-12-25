// «Изменения данных на проверке»: курьеры и креаторы меняют карту, имя и документы у себя за шестерёнкой,
// а начинают они работать после «Одобрить» здесь. Блок стоит над списками «Курьеры» и «Креаторы».
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let list = [], busy = false, note = '';
  const box = () => {
    let b = document.getElementById('mmProfileChanges');
    const tab = document.getElementById('mymarketCouriersTab');
    if (!b && tab) { b = document.createElement('div'); b.id = 'mmProfileChanges'; tab.prepend(b); }
    return b;
  };
  const when = (v) => new Date(v).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const pic = (u, t) => (/^https:\/\//.test(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer"><img src="${esc(u)}" alt="${t}" style="display:block;width:130px;height:96px;object-fit:cover;border-radius:10px"></a>` : '<span class="panel__hint">нет</span>');
  const row = (i) => `<div style="padding:10px 0;border-top:1px solid var(--border,#e5e7eb)"><b>${esc(i.label)}</b>
    <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:4px"><div><span class="panel__hint">Было</span><div style="overflow-wrap:anywhere">${i.photo ? pic(i.from, 'Прежнее фото') : esc(i.from || '—')}</div></div>
    <div><span class="panel__hint">Станет</span><div style="overflow-wrap:anywhere;font-weight:700">${i.photo ? pic(i.to, 'Новое фото') : esc(i.to)}</div></div></div></div>`;
  function render() {
    const b = box(); if (!b) return;
    if (!list.length) { b.innerHTML = note ? `<div class="panel" role="status" style="margin-bottom:14px">${esc(note)}</div>` : ''; return; }
    b.innerHTML = `<div class="panel" style="margin-bottom:14px"><div class="panel__head"><h2 style="font-size:16px">Изменения данных на проверке: ${list.length}</h2></div>
      <p class="panel__hint" style="margin-top:0">Пока вы не решили, работают прежние данные и выплаты идут на прежние реквизиты.</p>${note ? `<p role="alert" style="color:var(--loss);font-weight:600">${esc(note)}</p>` : ''}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:14px">${list.map((q, n) => {
    const money = q.items.some((i) => i.key === 'requisites');
    return `<section style="border:1px solid var(--border,#e5e7eb);border-radius:16px;padding:14px"><div style="font-size:16px;font-weight:800">${esc(q.name)}</div>
        <div class="panel__hint" style="margin-bottom:8px">${{ courier: 'Курьер', creator: 'Креатор', yard: 'Магазин «Двора»' }[q.kind]} · ${esc(when(q.at))}</div>${q.items.map(row).join('')}
        ${money ? `<p style="background:#fff4d6;color:#5c4300;border-radius:10px;padding:10px 12px;margin:10px 0 0">Меняются реквизиты. Сначала позвоните: <a href="tel:+${esc(q.phone)}" style="color:inherit;font-weight:700">+${esc(q.phone)}</a></p>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"><button class="btn btn--accent" style="min-height:44px" data-pc="${n}" data-ok="1" ${busy ? 'disabled' : ''}>Одобрить</button><button class="btn btn--ghost" style="min-height:44px" data-pc="${n}" data-ok="0" ${busy ? 'disabled' : ''}>Отклонить</button></div></section>`;
  }).join('')}</div></div>`;
  }
  window.loadProfileChanges = async () => {
    try { const r = await api('/shop-admin/profile-changes'); list = Array.isArray(r) ? r : []; } catch (e) { list = []; note = 'Не удалось проверить запросы на изменение данных: ' + e.message; }
    render();
  };
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pc]'); if (!b || busy || !box()?.contains(b)) return;
    const q = list[+b.dataset.pc], ok = b.dataset.ok === '1'; if (!q) return;
    busy = true; note = ''; render();
    try { await api(`/shop-admin/profile-changes/${q.kind}/${encodeURIComponent(q.id)}`, { method: 'POST', body: JSON.stringify({ at: q.at, approve: ok }) }); note = ok ? `Одобрено: ${q.name}. Новые данные работают.` : `Отклонено: ${q.name}. Данные прежние.`; } catch (err) { note = err.message; }
    busy = false; await window.loadProfileChanges();
    if (q.kind === 'courier') loadMyMarketCouriers().catch(() => {}); else if (mmPeopleView === 'creators') loadMmCreators();
    const m = note; setTimeout(() => { if (note === m) { note = ''; render(); } }, 6000);
  });
}());
