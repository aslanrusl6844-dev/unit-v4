// Новая админка My Market (в стиле Ozon Seller), часть 2: Товары, Покупатели, Витрины, фильтры Заказов.
// Работает только в новом виде (body.mm-shell). Старые экраны и их кнопки остаются как были.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('ru-RU'));
  const money = (n) => (n == null ? '—' : `${Math.round(Number(n)).toLocaleString('ru-RU')} ₸`);
  const dateRu = (d) => (d ? new Date(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: '2-digit' }) : '');
  const shellOn = () => document.body.classList.contains('mm-shell');
  const kpi = (label, value, sub, color) => `<div class="ozk"><div class="ozk__l">${esc(label)}</div><div class="ozk__v" style="color:${color || '#070707'}">${value}</div><div class="ozk__s">${sub || ''}</div></div>`;
  const pill = (text, bg, fg) => `<span class="ozpill" style="background:${bg};color:${fg}">${esc(text)}</span>`;
  const fmtPhone = (p) => { const d = String(p || ''); return d.length === 11 ? `+${d[0]} ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9)}` : d; };
  const arr = (v) => { if (Array.isArray(v)) return v; try { const a = v ? JSON.parse(v) : []; return Array.isArray(a) ? a : []; } catch { return []; } };

  // ================================================================ ТОВАРЫ
  // Контент-рейтинг карточки (0–100), как у Ozon: чем полнее карточка, тем лучше её покупают.
  const CONTENT = [
    ['photos', 'фото (3+)', 25], ['video', 'видео', 15], ['desc', 'описание (200+ знаков)', 20], ['cat', 'категория и тип', 15],
    ['brand', 'бренд', 5], ['specs', 'состав / характеристики', 10], ['details', 'детали (фото деталей, сертификаты)', 5], ['reviews', 'отзыв покупателя', 5],
  ];
  function contentOf(p, revCount) {
    const photos = arr(p.images).length;
    const videos = (p.videos || []).length + (p.shopVideo ? 1 : 0) + (p.videoUrl ? 1 : 0);
    const desc = String(p.description || '').trim().length;
    const has = {
      photos: photos >= 3 ? 1 : photos === 2 ? 0.7 : photos === 1 ? 0.4 : 0,
      video: videos ? 1 : 0,
      desc: desc >= 200 ? 1 : desc >= 50 ? 0.5 : 0,
      cat: p.category && p.type ? 1 : p.category ? 0.5 : 0,
      brand: p.brand ? 1 : 0,
      specs: (p.composition && String(p.composition).trim()) || arr(p.characteristics).length ? 1 : 0,
      details: arr(p.details).length ? 1 : 0,
      reviews: revCount > 0 ? 1 : 0,
    };
    const score = Math.round(CONTENT.reduce((a, [k, , w]) => a + has[k] * w, 0));
    const missing = CONTENT.filter(([k]) => has[k] < 1).map(([, label, w]) => ({ label, w }));
    return { score, missing, photos, videos };
  }
  const scoreColor = (s) => (s >= 80 ? '#10893E' : s >= 50 ? '#F08C00' : '#C21A3E');

  const STATUSES = [
    ['sale', 'В продаже', '#10893E'], ['nostock', 'Нет в наличии', '#F08C00'], ['ready', 'Готовы, скрыты', '#005BFF'],
    ['nodata', 'Не хватает данных', '#C21A3E'], ['review', 'От сотрудников на проверке', '#7A3FF2'], ['archived', 'Архив', '#5B6878'], ['all', 'Все', '#070707'],
  ];
  function statusOf(p) {
    if (p.shopArchived) return 'archived';
    if (p.shopActive) return (p.shopStock ?? 0) > 0 ? 'sale' : 'nostock';
    if (p.staffReview) return 'review';
    const photos = arr(p.images).length;
    const ok = p.category && p.type && p.shopPrice > 0 && photos > 0;
    return ok ? 'ready' : 'nodata';
  }
  const STATUS_LABEL = { sale: ['В продаже', '#E3F6EA', '#10893E'], nostock: ['Нет в наличии', '#FFF3E0', '#B26A00'], ready: ['Готов, скрыт', '#E8F0FF', '#005BFF'], nodata: ['Не хватает данных', '#FDECEE', '#C21A3E'], review: ['На проверке', '#F1EAFE', '#7A3FF2'], archived: ['Архив', '#F2F4F7', '#5B6878'] };

  let prod = { stat: 'sale', q: '', sort: 'content', limit: 50, extra: null, oldView: false };
  function prodList() {
    const all = (typeof myMarketProductsCache !== 'undefined' ? myMarketProductsCache : []) || [];
    const isShop = typeof isMyMarketShopProduct === 'function' ? isMyMarketShopProduct : () => true;
    const rev = prod.extra?.reviews || {};
    const sold = prod.extra?.sold30 || {};
    return all.filter((p) => !p.sellerId && isShop(p)).map((p) => {
      const r = rev[p.sku] || rev[p.shopArticle] || { count: 0, avg: null };
      const c = contentOf(p, r.count);
      return { p, st: statusOf(p), rev: r, sold: (sold[p.sku] || 0) + (p.shopArticle ? sold[p.shopArticle] || 0 : 0), ...c };
    });
  }
  function thumb(p) {
    const img = arr(p.images)[0] || arr(p.marketImages)[0];
    return img ? `<img class="ozp__img" src="${esc(img)}" alt="" loading="lazy">` : '<span class="ozp__img"></span>';
  }
  function renderProducts() {
    const tab = document.getElementById('mymarketProductsTab'); if (!tab) return;
    let box = document.getElementById('mmProductsOverview');
    if (!box) { box = document.createElement('div'); box.id = 'mmProductsOverview'; tab.prepend(box); }
    tab.classList.toggle('mm-ozlist', !prod.oldView);
    const list = prodList();
    const count = (k) => (k === 'all' ? list.length : list.filter((x) => x.st === k).length);
    const q = prod.q.trim().toLowerCase();
    let rows = list.filter((x) => (prod.stat === 'all' || x.st === prod.stat) && (!q || String(x.p.name).toLowerCase().includes(q) || String(x.p.shopArticle || '').includes(q) || String(x.p.sku).toLowerCase().includes(q) || String(x.p.brand || '').toLowerCase().includes(q)));
    const sorters = { content: (a, b) => a.score - b.score, sold: (a, b) => b.sold - a.sold, stock: (a, b) => (a.p.shopStock ?? 0) - (b.p.shopStock ?? 0), name: (a, b) => String(a.p.name).localeCompare(String(b.p.name), 'ru') };
    rows.sort(sorters[prod.sort] || sorters.content);
    const live = list.filter((x) => x.st === 'sale' || x.st === 'nostock');
    const avgScore = live.length ? Math.round(live.reduce((a, x) => a + x.score, 0) / live.length) : 0;
    const weak = live.filter((x) => x.score < 60).length;
    box.innerHTML = `
      <div class="panel" style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
        <div><b style="font-size:18px">Список товаров</b><div style="font-size:13px;color:var(--text-muted)">Товары витрины My Market · ${fmt(list.length)} карточек</div></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn--accent" data-pact="new">+ Добавить товар</button>
          <button class="btn btn--ghost" data-pact="tpl">⬇ Скачать шаблон</button>
          <button class="btn btn--ghost" data-nav="upload">⬆ Загрузить Excel</button>
          <button class="btn btn--ghost" data-pact="old">${prod.oldView ? '← Новый список' : 'Полки оптовиков и старая таблица'}</button>
        </div>
      </div>
      ${prod.oldView ? '' : `
      <div class="ozkgrid">
        ${kpi('Контент-рейтинг', `${avgScore} из 100`, 'в среднем по товарам в продаже', scoreColor(avgScore))}
        ${kpi('Карточки слабее 60', fmt(weak), weak ? 'добавьте фото, видео, описание — покупают лучше' : 'все карточки заполнены хорошо 👍', weak ? '#C21A3E' : '#10893E')}
        ${kpi('Продано за 30 дней', fmt(list.reduce((a, x) => a + x.sold, 0)) + ' шт', `товаров с продажами: ${fmt(list.filter((x) => x.sold).length)}`)}
        ${kpi('Нет в наличии', fmt(count('nostock')), 'включены, но остаток 0 — в приложении «нет в наличии»', count('nostock') ? '#F08C00' : '')}
      </div>
      <div class="ozcards">${STATUSES.map(([k, l, c]) => `<button class="ozcard ${prod.stat === k ? 'on' : ''}" data-pstat="${k}" style="--c:${c}"><span>${esc(l)}</span><b>${fmt(count(k))}</b></button>`).join('')}</div>
      <div class="panel">
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
          <input id="mmOzProdQ" placeholder="Поиск: название, артикул, бренд" value="${esc(prod.q)}" style="flex:1;min-width:240px;padding:9px 12px;border:1px solid #E8EBEF;border-radius:10px;font:inherit">
          <label style="font-size:13px;color:var(--text-muted)">Сортировка
            <select id="mmOzProdSort" style="padding:8px;border-radius:8px;border:1px solid #E8EBEF;font:inherit">
              ${[['content', 'сначала слабые карточки'], ['sold', 'больше продаж'], ['stock', 'меньше остаток'], ['name', 'по названию']].map(([k, l]) => `<option value="${k}" ${prod.sort === k ? 'selected' : ''}>${l}</option>`).join('')}
            </select></label>
          <span style="font-size:13px;color:var(--text-muted)">${fmt(rows.length)} шт</span>
        </div>
        <div class="table-wrap"><table class="table ozptable"><thead><tr><th>Фото</th><th>Артикул</th><th>Название</th><th>Статус</th><th class="num">Цена</th><th class="num">Остаток</th><th class="num">Продано 30 дн</th><th class="num">Фото / видео</th><th class="num">Отзывы</th><th class="num">Рейтинг</th><th>Контент-рейтинг</th><th></th></tr></thead><tbody>
          ${rows.slice(0, prod.limit).map((x) => {
            const [sl, sb, sf] = STATUS_LABEL[x.st];
            const p = x.p;
            return `<tr>
              <td>${thumb(p)}</td>
              <td style="white-space:nowrap">${esc(p.shopArticle || '—')}</td>
              <td class="name-cell"><b>${esc(p.name)}</b><div style="font-size:12px;color:var(--text-muted)">${esc([p.brand, p.category, p.type].filter(Boolean).join(' · ') || 'без категории')}</div></td>
              <td>${pill(sl, sb, sf)}</td>
              <td class="num">${p.shopPrice ? money(p.shopPrice) : '—'}${p.shopOldPrice > p.shopPrice ? `<div style="font-size:12px;color:var(--text-muted);text-decoration:line-through">${money(p.shopOldPrice)}</div>` : ''}</td>
              <td class="num" style="color:${(p.shopStock ?? 0) > 0 ? 'inherit' : '#C21A3E'}">${fmt(p.shopStock ?? 0)}</td>
              <td class="num">${x.sold ? fmt(x.sold) : '—'}</td>
              <td class="num">${fmt(x.photos)} / ${fmt(x.videos)}</td>
              <td class="num">${x.rev.count ? fmt(x.rev.count) : '—'}</td>
              <td class="num">${x.rev.avg != null ? `<span style="color:#F5A623">★</span> ${String(x.rev.avg).replace('.', ',')}` : '—'}</td>
              <td><div class="ozscore"><b style="color:${scoreColor(x.score)}">${x.score}</b><i><s style="width:${x.score}%;background:${scoreColor(x.score)}"></s></i></div>
                ${x.missing.length ? `<div class="ozscore__miss" title="${esc(x.missing.map((m) => `+${m.w} — ${m.label}`).join('\n'))}">добавьте: ${esc(x.missing.slice(0, 2).map((m) => m.label.split(' (')[0]).join(', '))}${x.missing.length > 2 ? '…' : ''}</div>` : ''}</td>
              <td><button class="btn btn--ghost" data-popen="${esc(p.id)}">Открыть</button></td>
            </tr>`;
          }).join('') || '<tr><td colspan="12" style="color:var(--text-muted)">Нет товаров</td></tr>'}
        </tbody></table></div>
        ${rows.length > prod.limit ? `<button class="btn btn--ghost" data-pmore="1" style="margin-top:10px">Показать ещё ${fmt(Math.min(50, rows.length - prod.limit))}</button>` : ''}
        <p class="panel__hint" style="margin:10px 0 0">Контент-рейтинг: фото (3+) — 25, видео — 15, описание от 200 знаков — 20, категория и тип — 15, состав/характеристики — 10, бренд — 5, детали — 5, есть отзыв — 5.</p>
      </div>`}`;
  }
  async function loadProductsOverview() {
    if (!shellOn()) return;
    renderProducts();
    try { prod.extra = await api('/shop-admin/overview/products'); } catch { prod.extra = { reviews: {}, sold30: {} }; }
    renderProducts();
  }
  document.addEventListener('click', (e) => {
    const box = document.getElementById('mmProductsOverview');
    const b = e.target.closest('button'); if (!b || !box || !box.contains(b)) return;
    if (b.dataset.pstat) { prod.stat = b.dataset.pstat; prod.limit = 50; renderProducts(); }
    if (b.dataset.pmore) { prod.limit += 50; renderProducts(); }
    if (b.dataset.popen && typeof openMyMarketProductCard === 'function') openMyMarketProductCard(b.dataset.popen);
    if (b.dataset.pact === 'new') document.getElementById('mymarketNewProductBtn')?.click();
    if (b.dataset.pact === 'tpl') document.getElementById('mymarketDownloadTemplateBtn')?.click();
    if (b.dataset.pact === 'old') { prod.oldView = !prod.oldView; renderProducts(); window.scrollTo(0, 0); }
  });
  let prodT = null;
  document.addEventListener('input', (e) => {
    if (e.target?.id !== 'mmOzProdQ') return;
    prod.q = e.target.value; prod.limit = 50;
    clearTimeout(prodT);
    prodT = setTimeout(() => { renderProducts(); const s = document.getElementById('mmOzProdQ'); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }, 250);
  });
  document.addEventListener('change', (e) => { if (e.target?.id === 'mmOzProdSort') { prod.sort = e.target.value; renderProducts(); } });

  // ================================================================ ПОКУПАТЕЛИ
  let cust = { data: null, err: '', q: '', filter: 'all', limit: 100 };
  const CUST_F = [['all', 'Все'], ['repeat', 'Покупали 2+ раза'], ['new', 'Новые за 30 дней'], ['wow', 'С «Вау»'], ['nopaid', 'Без оплаченных заказов']];
  function custPage() {
    let p = document.getElementById('page-customers');
    if (!p) {
      p = document.createElement('section');
      p.className = 'page'; p.id = 'page-customers'; p.hidden = true;
      p.innerHTML = '<div id="custRoot"></div>';
      document.querySelector('.pages')?.appendChild(p);
    }
    return document.getElementById('custRoot');
  }
  function renderCustomers() {
    const root = custPage(); if (!root) return;
    const d = cust.data;
    if (!d) { root.innerHTML = `<div class="panel">${cust.err ? `<p style="color:#C21A3E">${esc(cust.err)}</p>` : '<p style="color:var(--text-muted)">Загружаем покупателей…</p>'}</div>`; return; }
    const t = d.totals;
    const q = cust.q.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    const rows = d.customers.filter((c) => {
      const f = cust.filter;
      if (f === 'repeat' && c.paidOrders < 2) return false;
      if (f === 'new' && !c.isNew) return false;
      if (f === 'wow' && !c.wowUntil) return false;
      if (f === 'nopaid' && c.paidOrders > 0) return false;
      return !q || String(c.name || '').toLowerCase().includes(q) || (digits && c.phone.includes(digits)) || String(c.city || '').toLowerCase().includes(q);
    });
    root.innerHTML = `
      <div class="panel" style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
        <div><b style="font-size:18px">Покупатели</b><div style="font-size:13px;color:var(--text-muted)">Все, кто оформлял заказы в приложении My Market</div></div>
        <button class="btn btn--ghost" data-ccsv="1">⬇ Скачать CSV</button>
      </div>
      <div class="ozkgrid">
        ${kpi('Покупателей', fmt(t.buyers), `оформляли заказ: ${fmt(t.customers)}`)}
        ${kpi('Покупают повторно', fmt(t.repeat), t.buyers ? `${Math.round((t.repeat / t.buyers) * 100)}% покупателей` : '', '#10893E')}
        ${kpi('Новые за 30 дней', fmt(t.newIn30), 'первый заказ в этом месяце', '#005BFF')}
        ${kpi('Подписка «Вау»', fmt(t.wow), `средняя сумма покупок: ${money(t.avgSum)}`, '#7A3FF2')}
      </div>
      <div class="panel">
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:space-between;margin-bottom:10px">
          <input id="custQ" placeholder="Поиск: имя, телефон, город" value="${esc(cust.q)}" style="flex:1;min-width:240px;padding:9px 12px;border:1px solid #E8EBEF;border-radius:10px;font:inherit">
          <div class="oztabs" style="margin:0">${CUST_F.map(([k, l]) => `<button data-cf="${k}" class="${cust.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        </div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Покупатель</th><th>Телефон</th><th>Город</th><th class="num">Заказов</th><th class="num">Оплачено на</th><th>Последний заказ</th><th>«Вау»</th><th></th></tr></thead><tbody>
          ${rows.slice(0, cust.limit).map((c) => `<tr>
            <td class="name-cell"><b>${esc(c.name || '—')}</b>${c.isNew ? ` ${pill('новый', '#E8F0FF', '#005BFF')}` : ''}${c.paidOrders >= 2 ? ` ${pill('постоянный', '#E3F6EA', '#10893E')}` : ''}</td>
            <td style="white-space:nowrap">${esc(fmtPhone(c.phone))}</td>
            <td>${esc(c.city || '')}</td>
            <td class="num">${fmt(c.orders)}${c.cancelled ? `<div style="font-size:12px;color:var(--text-muted)">отмен: ${fmt(c.cancelled)}</div>` : ''}</td>
            <td class="num"><b>${money(c.sum)}</b></td>
            <td>№ ${esc(c.lastNumber)} · ${dateRu(c.lastAt)}</td>
            <td>${c.wowUntil ? pill('до ' + dateRu(c.wowUntil), '#F1EAFE', '#7A3FF2') : '—'}</td>
            <td><button class="btn btn--ghost" data-cwa="${esc(c.phone)}" title="Открыть переписку WhatsApp">💬</button></td>
          </tr>`).join('') || '<tr><td colspan="8" style="color:var(--text-muted)">Никого не нашлось</td></tr>'}
        </tbody></table></div>
        ${rows.length > cust.limit ? `<button class="btn btn--ghost" data-cmore="1" style="margin-top:10px">Показать ещё</button>` : ''}
        <p class="panel__hint" style="margin:10px 0 0">«Оплачено на» — сумма оплаченных, переданных курьеру и выданных заказов. Тестовые заказы проверяющих Google/Apple не считаются.</p>
      </div>`;
  }
  async function loadCustomers() {
    renderCustomers();
    try { cust.data = await api('/shop-admin/overview/customers'); cust.err = ''; } catch (e) { cust.err = 'Не удалось загрузить покупателей: ' + (e?.message || e); }
    renderCustomers();
  }
  function custCsv() {
    const list = cust.data?.customers || [];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = '\ufeff' + [['Имя', 'Телефон', 'Город', 'Заказов', 'Оплачено', 'Последний заказ', 'Дата', 'Вау до'],
      ...list.map((c) => [c.name, c.phone, c.city, c.orders, c.sum, c.lastNumber, dateRu(c.lastAt), c.wowUntil ? dateRu(c.wowUntil) : ''])].map((r) => r.map(q).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'pokupateli-mymarket.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  document.addEventListener('click', (e) => {
    const root = document.getElementById('custRoot');
    const b = e.target.closest('button'); if (!b || !root || !root.contains(b)) return;
    if (b.dataset.cf) { cust.filter = b.dataset.cf; cust.limit = 100; renderCustomers(); }
    if (b.dataset.cmore) { cust.limit += 100; renderCustomers(); }
    if (b.dataset.ccsv) custCsv();
    if (b.dataset.cwa) document.querySelector('.mmtop__wa')?.click();
  });
  let custT = null;
  document.addEventListener('input', (e) => {
    if (e.target?.id !== 'custQ') return;
    cust.q = e.target.value; cust.limit = 100;
    clearTimeout(custT);
    custT = setTimeout(() => { renderCustomers(); const s = document.getElementById('custQ'); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }, 250);
  });

  // ================================================================ ВИТРИНЫ (список карточками)
  const SC_TYPE = { brand: 'Бренд', shop: 'Магазин', market: 'Магазин у дома', clothes: 'Мир одежды' };
  function showcasesHtml() {
    const s = typeof scState !== 'undefined' ? scState : { list: [], q: '' };
    const list = s.list || [];
    const pub = list.filter((x) => x.published).length;
    const prods = list.reduce((a, x) => a + (x._count?.products || 0), 0);
    const cards = list.map((x, i) => `
      <tr data-id="${esc(x.id)}" class="ozsc">
        <td class="ozsc__top"><span class="ozsc__logo" style="${x.logoUrl ? `background-image:url('${esc(x.logoUrl)}')` : ''}">${x.logoUrl ? '' : esc(String(x.title || '?').slice(0, 2))}</span>
          <span style="min-width:0"><b>${esc(x.title)}</b><small>${esc(SC_TYPE[x.type] || x.type)} · место ${i + 1}</small></span>
          ${x.published ? pill('в приложении', '#E3F6EA', '#10893E') : pill('скрыта', '#F2F4F7', '#5B6878')}</td>
        <td class="ozsc__nums"><span><b>${fmt(x._count?.products || 0)}</b> товаров</span><span><b>${fmt(x._count?.collections || 0)}</b> подборок</span></td>
        <td class="ozsc__btns">
          <button type="button" class="btn btn--ghost" data-sc="up" ${i === 0 || s.q ? 'disabled' : ''} title="Выше">↑</button>
          <button type="button" class="btn btn--ghost" data-sc="down" ${i === list.length - 1 || s.q ? 'disabled' : ''} title="Ниже">↓</button>
          <button type="button" class="btn btn--ghost" data-sc="toggle">${x.published ? 'Скрыть' : 'Опубликовать'}</button>
          <button type="button" class="btn" data-sc="edit">Открыть</button>
          <button type="button" class="btn btn--ghost" data-sc="delete" style="color:#C21A3E">Удалить</button>
        </td>
      </tr>`).join('');
    return `
      <div style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
        <div><b style="font-size:18px">Витрины</b><div style="font-size:13px;color:var(--text-muted)">Кружки брендов и магазинов под баннером приложения. Порядок здесь = порядок в приложении.</div></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="text" id="scSearch" placeholder="Поиск по названию" value="${esc(s.q)}" style="max-width:220px;padding:8px 12px;border:1px solid #E8EBEF;border-radius:10px;font:inherit" />
          <button type="button" class="btn btn--accent" data-sc="new">+ Новая витрина</button>
        </div>
      </div>
      <div class="ozkgrid" style="margin-top:12px">
        ${kpi('Витрин', fmt(list.length), `в приложении: ${fmt(pub)}`)}
        ${kpi('Бренды', fmt(list.filter((x) => x.type === 'brand').length), 'витрины брендов')}
        ${kpi('Магазины', fmt(list.filter((x) => x.type === 'shop' || x.type === 'market').length), 'магазины и «у дома»')}
        ${kpi('Товаров в витринах', fmt(prods), 'всего во всех витринах')}
      </div>
      <p id="scStatus" class="panel__hint" style="color:${s.statusKind === 'error' ? 'var(--loss)' : 'var(--text-muted)'}">${esc(s.status || '')}</p>
      ${s.loadError ? `<p style="color:var(--loss)">${esc(s.loadError)}</p><button type="button" class="btn btn--accent" data-sc="reload">Повторить</button>`
        : s.loading && !list.length ? '<p class="panel__hint">Загрузка…</p>'
          : list.length ? `<table class="ozsc-grid"><tbody>${cards}</tbody></table>` : `<p class="panel__hint">${s.q ? 'Ничего не найдено.' : 'Витрин пока нет.'}</p>`}`;
  }

  // ================================================================ ЗАКАЗЫ: город и дни, сколько ждёт
  let ordF = { where: 'all', day: 'all' };
  const isAlmaty = (c) => /алмат|almaty/i.test(String(c || ''));
  const dayKey = (d) => { const t = new Date(new Date(d).getTime() + 5 * 3600000); return t.toISOString().slice(0, 10); };
  function ordFilter(list) {
    const today = dayKey(new Date());
    const yest = dayKey(new Date(Date.now() - 86400000));
    return (list || []).filter((o) => (ordF.where === 'all' || (ordF.where === 'almaty' ? isAlmaty(o.city) : !isAlmaty(o.city)))
      && (ordF.day === 'all' || dayKey(o.createdAt) === (ordF.day === 'today' ? today : yest)));
  }
  function ordFiltersHtml() {
    const seg = (attr, cur, items) => `<div class="oztabs" style="margin:0">${items.map(([k, l]) => `<button ${attr}="${k}" class="${cur === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    return `${seg('data-ofw', ordF.where, [['all', 'Все города'], ['almaty', 'Алматы · курьер'], ['other', 'Другие города · машина']])}
      ${seg('data-ofd', ordF.day, [['all', 'Все дни'], ['today', 'Сегодня'], ['yesterday', 'Вчера']])}`;
  }
  function ordAgeBadges() {
    const list = typeof myMarketOrdersCache !== 'undefined' ? myMarketOrdersCache : [];
    for (const o of list) {
      if (o.status !== 'paid') continue;
      const cb = document.querySelector(`#mymarketOrdersTable [data-order-select="${CSS.escape(o.id)}"]`);
      const cell = cb?.closest('tr')?.children[9];
      if (!cell || cell.querySelector('.ozage')) continue;
      const h = Math.floor((Date.now() - new Date(o.paidAt || o.createdAt).getTime()) / 3600000);
      const [bg, fg] = h >= 24 ? ['#FDECEE', '#C21A3E'] : h >= 12 ? ['#FFF3E0', '#B26A00'] : ['#E3F6EA', '#10893E'];
      cell.insertAdjacentHTML('beforeend', `<div class="ozage" style="background:${bg};color:${fg}">ждёт ${h < 1 ? 'меньше часа' : h < 48 ? h + ' ч' : Math.floor(h / 24) + ' дн'}</div>`);
    }
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-ofw],button[data-ofd]'); if (!b) return;
    if (b.dataset.ofw) ordF.where = b.dataset.ofw;
    if (b.dataset.ofd) ordF.day = b.dataset.ofd;
    const holder = document.getElementById('mmOrdersFilters'); if (holder) holder.innerHTML = ordFiltersHtml();
    if (typeof window.renderMyMarketOrdersTable === 'function') window.renderMyMarketOrdersTable();
  });

  // ================================================================ подключение
  function hook() {
    if (typeof window.loadMyMarketProducts === 'function') {
      const orig = window.loadMyMarketProducts;
      window.loadMyMarketProducts = async function () {
        try { return await orig.apply(this, arguments); } finally { loadProductsOverview().catch((err) => console.warn('Товары:', err)); }
      };
    }
    if (typeof PAGE_LOADERS !== 'undefined') PAGE_LOADERS.customers = () => loadCustomers();
    custPage();
    if (typeof window.scListHtml === 'function') {
      const orig = window.scListHtml;
      window.scListHtml = function () { return shellOn() ? showcasesHtml() : orig.apply(this, arguments); };
    }
    if (typeof window.renderMyMarketOrdersTable === 'function') {
      const orig = window.renderMyMarketOrdersTable;
      window.renderMyMarketOrdersTable = function () {
        if (!shellOn()) return orig.apply(this, arguments);
        if (!document.getElementById('mmOrdersFilters')) {
          const search = document.getElementById('mmOrdersSearch');
          const row = search?.closest('.inline-form')?.parentElement;
          if (row) { const d = document.createElement('div'); d.id = 'mmOrdersFilters'; d.className = 'ozofilters'; d.innerHTML = ordFiltersHtml(); row.before(d); }
        }
        const all = myMarketOrdersCache;
        myMarketOrdersCache = ordFilter(all); // eslint-disable-line no-global-assign
        try { return orig.apply(this, arguments); } finally { myMarketOrdersCache = all; ordAgeBadges(); } // eslint-disable-line no-global-assign
      };
    }
  }
  hook();
})();
