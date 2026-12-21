// Кабинет Ozon «живыми данными» (шторка из «My Market ⌄» для кабинетов, которые не подключены в
// «Настройках»): сводка, заказы FBS/FBO, товары, выплаты, отзывы — прямо из Ozon Seller API.
// Какой кабинет и вкладку показать — window.__mmOzCab = { id, name, tab } (ставит shell.js).
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('ru-RU'));
  const money = (n) => (n == null ? '—' : `${Math.round(Number(n)).toLocaleString('ru-RU')} ₸`);
  const dt = (s) => (s ? new Date(s).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
  const root = () => document.getElementById('ozcabRoot');
  const cache = new Map();
  let ordersFilter = '';
  let productsQ = '';

  async function get(path) {
    if (cache.has(path)) return cache.get(path);
    const p = api(path);
    cache.set(path, p);
    try { return await p; } catch (e) { cache.delete(path); throw e; }
  }

  const kpi = (label, value, sub, cls) => `<div class="kpi-card"><div class="kpi-card__label">${esc(label)}</div><div class="kpi-card__value ${cls || ''}">${value}</div>${sub ? `<div style="font-size:12px;color:var(--text-muted);margin-top:4px">${sub}</div>` : ''}</div>`;

  function errorsBox(s) {
    if (!s.errors?.length) return '';
    return `<div class="panel" style="background:#FFF7E0;border-color:#F3D98B;font-size:13px"><b>Часть данных Ozon не отдал:</b><br>${s.errors.map(esc).join('<br>')}</div>`;
  }

  function summaryHtml(s) {
    return errorsBox(s) + `<div class="kpi-grid">
      ${kpi('Заказано за период', money(s.orders.sum), `${fmt(s.orders.total)} отправлений`)}
      ${kpi('Доставлено', money(s.orders.deliveredSum), `${fmt(s.orders.delivered)} отправлений`, 'pos')}
      ${kpi('В работе', money(s.orders.inWorkSum), `${fmt(s.orders.inWork)} · ждут сборки ${fmt(s.orders.awaitingPackaging)}`)}
      ${kpi('Отменено', fmt(s.orders.cancelled), '', s.orders.cancelled ? 'neg' : '')}
      ${kpi('Ozon должен выплатить', money(s.payouts.owed), 'баланс на конец периода')}
      ${kpi('Выплачено за период', money(s.payouts.paid), '')}
      ${kpi('Товаров в продаже', fmt(s.products.inSale), `всего ${fmt(s.products.all)} · без остатка ${fmt(s.products.emptyStock)}`)}
      ${kpi('Отзывы без ответа', fmt(s.reviews.unprocessed), s.reviews.total != null ? `всего ${fmt(s.reviews.total)}` : '', s.reviews.unprocessed ? 'neg' : '')}
    </div>
    <p style="font-size:12px;color:var(--text-muted)">Данные прямо из Ozon за ${esc(s.from)} — ${esc(s.to)} (обновляются раз в 5 минут). Период меняется датами сверху.</p>`;
  }

  function ordersHtml(s) {
    const groups = Object.entries(s.orders.byStatus).sort((a, b) => b[1].n - a[1].n);
    const rows = s.orders.list.filter((r) => !ordersFilter || `${r.scheme}:${r.status}` === ordersFilter);
    return errorsBox(s) + `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">
        <button class="btn ${ordersFilter ? 'btn--ghost' : ''}" data-ozf="">Все · ${fmt(s.orders.total)}</button>
        ${groups.map(([k, g]) => `<button class="btn ${ordersFilter === k ? '' : 'btn--ghost'}" data-ozf="${esc(k)}">${esc(g.label)} · ${fmt(g.n)}</button>`).join('')}
      </div>
      <div class="panel"><div class="table-wrap"><table class="table"><thead><tr><th>Отправление</th><th>Схема</th><th>Статус</th><th>Принят</th><th>Товары</th><th class="num">Сумма</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td style="font-family:var(--font-mono);font-size:12px">${esc(r.number)}</td><td>${esc(r.scheme)}</td><td>${esc(r.statusRu)}</td><td>${esc(dt(r.date))}</td>
        <td style="font-size:12.5px">${r.items.map((i) => `${fmt(i.qty)} × ${esc(i.name)} <span style="color:var(--text-muted)">${esc(i.offerId)}</span>`).join('<br>')}</td><td class="num">${money(r.sum)}</td></tr>`).join('') || '<tr><td colspan="6" style="color:var(--text-muted)">Заказов за период нет</td></tr>'}
      </tbody></table></div>${s.orders.list.length >= 300 ? '<p style="font-size:12px;color:var(--text-muted)">Показаны последние 300 — сократите период.</p>' : ''}</div>`;
  }

  function productsHtml(p) {
    const q = productsQ.trim().toLowerCase();
    const list = p.products.filter((x) => !q || x.name.toLowerCase().includes(q) || x.offerId.toLowerCase().includes(q));
    const tag = (st) => {
      const c = /^продаётся$/i.test(st) ? ['#EAF7EF', '#16A34A'] : /готов/i.test(st) ? ['#FFF4E0', '#A35A00'] : ['#F3F4F6', '#6B7280'];
      return `<span style="display:inline-block;padding:2px 8px;border-radius:6px;font-size:12px;font-weight:600;background:${c[0]};color:${c[1]}">${esc(st || '—')}</span>`;
    };
    return `<div style="display:flex;gap:10px;align-items:center;margin-bottom:12px;flex-wrap:wrap">
        <input id="ozcabQ" placeholder="Название или артикул" value="${esc(productsQ)}" style="padding:8px 12px;border:1px solid var(--border);border-radius:8px;min-width:280px">
        <span style="font-size:13px;color:var(--text-muted)">${fmt(list.length)} из ${fmt(p.products.length)}</span></div>
      <div class="panel"><div class="table-wrap"><table class="table"><thead><tr><th>Артикул</th><th>Название</th><th>Статус</th><th class="num">Цена</th><th class="num">FBS</th><th class="num">FBO</th></tr></thead><tbody>
      ${list.map((x) => `<tr><td style="font-family:var(--font-mono);font-size:12px">${esc(x.offerId)}<div style="color:var(--text-faint)">SKU ${esc(x.sku ?? '—')}</div></td><td>${esc(x.name)}${x.errors.length ? `<div style="font-size:12px;color:#DC2626">${x.errors.map(esc).join('; ')}</div>` : ''}</td><td>${tag(x.status)}</td><td class="num">${money(x.price)}</td><td class="num">${fmt(x.fbs)}</td><td class="num">${fmt(x.fbo)}</td></tr>`).join('') || '<tr><td colspan="6" style="color:var(--text-muted)">Ничего не нашлось</td></tr>'}
      </tbody></table></div></div>`;
  }

  function financeHtml(s) {
    const rows = (s.payouts.periods || []).slice().reverse();
    return errorsBox(s) + `<div class="kpi-grid">
        ${kpi('Долг Ozon на начало', money(s.payouts.openingBalance), '')}
        ${kpi('Выплачено за период', money(s.payouts.paid), '', 'pos')}
        ${kpi('Ozon должен сейчас', money(s.payouts.owed), '')}
      </div>
      <div class="panel"><div class="panel__head"><h2>По неделям (финансовый отчёт Ozon)</h2></div><div class="table-wrap"><table class="table"><thead><tr><th>Период</th><th class="num">Баланс на начало</th><th class="num">Выплачено</th><th class="num">Баланс на конец</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${esc(r.begin)} — ${esc(r.end)}</td><td class="num">${money(r.beginBalance)}</td><td class="num">${money(r.paid)}</td><td class="num">${money(r.endBalance)}</td></tr>`).join('') || '<tr><td colspan="4" style="color:var(--text-muted)">Нет данных за период</td></tr>'}
      </tbody></table></div></div>`;
  }

  function reviewsHtml(s) {
    const r = s.reviews;
    return `<div class="kpi-grid">${kpi('Всего отзывов', fmt(r.total), '')}${kpi('Без ответа', fmt(r.unprocessed), '', r.unprocessed ? 'neg' : '')}${kpi('С ответом', fmt(r.processed), '')}</div>
      ${r.error ? `<div class="panel" style="background:#FFF7E0;border-color:#F3D98B;font-size:13px">${esc(r.error)}</div>` : ''}
      <div class="panel" style="font-size:14px">Ответить на отзывы можно в кабинете Ozon: <a href="https://seller.ozon.ru/app/reviews" target="_blank" rel="noopener">seller.ozon.ru → Отзывы</a> (войдите в нужный кабинет).</div>`;
  }

  async function load() {
    const el = root(); if (!el) return;
    const cab = window.__mmOzCab;
    if (!cab) { el.innerHTML = ''; return; }
    const tab = cab.tab || 'summary';
    el.innerHTML = '<div class="panel" style="color:var(--text-muted)">Загружаем данные из Ozon…</div>';
    try {
      if (tab === 'products') {
        const p = await get(`/ozon-cabinets/${encodeURIComponent(cab.id)}/products`);
        if (window.__mmOzCab !== cab) return;
        el.innerHTML = productsHtml(p);
        el._products = p;
        return;
      }
      const s = await get(`/ozon-cabinets/${encodeURIComponent(cab.id)}/summary?from=${state.from}&to=${state.to}`);
      if (window.__mmOzCab !== cab) return;
      el._summary = s;
      el.innerHTML = { summary: summaryHtml, orders: ordersHtml, finance: financeHtml, reviews: reviewsHtml }[tab]?.(s) ?? summaryHtml(s);
    } catch (e) {
      el.innerHTML = `<div class="panel" style="background:#FDECEC;border-color:#F5C2C2">${esc(e.message)}</div>`;
    }
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ozf]');
    const el = root();
    if (!b || !el?.contains(b) || !el._summary) return;
    ordersFilter = b.dataset.ozf;
    el.innerHTML = ordersHtml(el._summary);
  });
  document.addEventListener('input', (e) => {
    if (e.target.id !== 'ozcabQ') return;
    const el = root(); if (!el?._products) return;
    productsQ = e.target.value;
    const pos = e.target.selectionStart;
    el.innerHTML = productsHtml(el._products);
    const inp = document.getElementById('ozcabQ'); inp.focus(); inp.setSelectionRange(pos, pos);
  });

  window.loadOzCabPage = () => { ordersFilter = ''; return load(); };
})();
