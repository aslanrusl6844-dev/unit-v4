// Новая админка, шаг 3: обзорные блоки в стиле Ozon над прежними страницами.
//  • «Двор» — сколько магазинов подключено, подписки, оборот; переключатель «Подключён/Отключён»
//    и «+1 месяц подписки» прямо в списке.
//  • «Курьеры» — кто сегодня на смене, сколько в пути и выдано, маршрут на сегодня и документы.
// Прежние вкладки и кнопки остаются ниже как были. Работает только в новом виде (body.mm-shell).
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('ru-RU'));
  const money = (n) => (n == null ? '—' : `${Math.round(Number(n)).toLocaleString('ru-RU')} ₸`);
  const dateRu = (d) => (d ? new Date(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) : '');
  const timeRu = (d) => (d ? new Date(d).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '');
  const maskPhone = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 11 ? `+${d[0]} ${d.slice(1, 4)} *** ${d.slice(7, 9)} ${d.slice(9)}` : p || ''; };
  const shellOn = () => document.body.classList.contains('mm-shell');
  const kpi = (label, value, sub, color) => `<div class="ozk"><div class="ozk__l">${esc(label)}</div><div class="ozk__v" style="color:${color || '#070707'}">${value}</div><div class="ozk__s">${sub || ''}</div></div>`;
  const pill = (text, bg, fg) => `<span class="ozpill" style="background:${bg};color:${fg}">${esc(text)}</span>`;

  // ------------------------------------------------------------ Двор
  let yard = { shops: [], turnover: null, apps: [], tab: 'all', msg: '' };

  function yardBox() {
    let box = document.getElementById('yardOverview');
    if (!box) {
      box = document.createElement('div');
      box.id = 'yardOverview';
      const head = document.querySelector('#page-yard > .page__head');
      head ? head.after(box) : document.getElementById('page-yard')?.prepend(box);
    }
    return box;
  }

  function renderYard() {
    const box = yardBox(); if (!box) return;
    const now = Date.now();
    const paid = (s) => s.paidUntil && new Date(s.paidUntil).getTime() > now;
    const soon = (s) => paid(s) && new Date(s.paidUntil).getTime() - now < 7 * 864e5;
    const on = yard.shops.filter((s) => s.active);
    const tabs = [['all', 'Все', yard.shops.length], ['on', 'Подключены', on.length], ['off', 'Отключены', yard.shops.length - on.length], ['paid', 'С подпиской', yard.shops.filter(paid).length], ['nopay', 'Без подписки', yard.shops.filter((s) => !paid(s)).length]];
    const filt = { all: () => true, on: (s) => s.active, off: (s) => !s.active, paid, nopay: (s) => !paid(s) }[yard.tab];
    const rows = yard.shops.filter(filt).sort((a, b) => Number(b.active) - Number(a.active) || String(a.name).localeCompare(String(b.name), 'ru'));
    const pendingApps = yard.apps.filter((a) => a.status === 'pending').length;
    box.innerHTML = `
      <div class="ozkgrid">
        ${kpi('Подключено магазинов', `${fmt(on.length)} из ${fmt(yard.shops.length)}`, `отключено: ${fmt(yard.shops.length - on.length)}`)}
        ${kpi('С подпиской', fmt(yard.shops.filter(paid).length), `заканчивается за 7 дней: ${fmt(yard.shops.filter(soon).length)}`)}
        ${kpi('Оборот двора', money(yard.turnover?.turnover), `${fmt(yard.turnover?.orderCount)} заказов · комиссия 0 ₸`, '#10893E')}
        ${kpi('Новые заявки', fmt(pendingApps), pendingApps ? 'ниже → вкладка «Заявки»' : 'нет новых', pendingApps ? '#A35A00' : '')}
      </div>
      ${yard.msg ? `<div class="panel" style="background:#FFF7E0;border-color:#F3D98B">${esc(yard.msg)}</div>` : ''}
      <div class="panel">
        <div class="oztabs">${tabs.map(([k, l, n]) => `<button data-ytab="${k}" class="${yard.tab === k ? 'on' : ''}">${esc(l)} <b>${fmt(n)}</b></button>`).join('')}</div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Магазин</th><th>Владелец</th><th>Радиус</th><th>Подписка</th><th>Статус</th><th></th></tr></thead><tbody>
        ${rows.map((s) => `<tr style="opacity:${s.active ? 1 : 0.6}">
          <td><div style="display:flex;gap:10px;align-items:center"><span class="ozava" style="background:${s.photo ? `url('${esc(s.photo)}') center/cover` : '#5BA332'}">${s.photo ? '' : esc(String(s.name || '?').charAt(0).toUpperCase())}</span><b>${esc(s.name)}</b></div></td>
          <td>${esc(s.payeeName || '')} ${esc(s.payeeSurname || '')}<div style="font-size:12px;color:var(--text-muted)">${esc(maskPhone(s.phone))}</div></td>
          <td>${fmt(s.radiusMeters)} м</td>
          <td>${paid(s) ? pill('до ' + dateRu(s.paidUntil), soon(s) ? '#FFF4E0' : '#E3F6EA', soon(s) ? '#A35A00' : '#10893E') : pill('нет подписки', '#F2F4F7', '#5B6878')}</td>
          <td><button class="ozswitch ${s.active ? 'on' : ''}" data-yactive="${esc(s.id)}" data-val="${s.active ? '0' : '1'}" aria-label="Подключить или отключить"><i></i></button> <span style="font-size:13px">${s.active ? 'Подключён' : 'Отключён'}</span></td>
          <td><button class="btn btn--ghost" data-ysub="${esc(s.id)}">+1 месяц</button></td></tr>`).join('') || '<tr><td colspan="6" style="color:var(--text-muted)">Нет магазинов</td></tr>'}
        </tbody></table></div>
        <p class="panel__hint" style="margin:8px 0 0">Отключённый магазин сразу пропадает у покупателей. «+1 месяц» продлевает подписку от сегодняшней даты или от конца текущей. Заявки, полки, заказы и архив — ниже.</p>
      </div>`;
  }

  async function loadYardOverview() {
    if (!shellOn()) return;
    const safe = (p, d) => p.catch(() => d);
    const [shops, turnover, apps] = await Promise.all([safe(api('/yard-admin/shops'), []), safe(api('/yard-admin/turnover'), null), safe(api('/yard-admin/applications'), [])]);
    yard = { ...yard, shops: Array.isArray(shops) ? shops : [], turnover, apps: Array.isArray(apps) ? apps : [] };
    renderYard();
  }

  document.addEventListener('click', async (e) => {
    const box = document.getElementById('yardOverview');
    if (!box || !box.contains(e.target)) return;
    const t = e.target.closest('button'); if (!t) return;
    try {
      if (t.dataset.ytab) { yard.tab = t.dataset.ytab; return renderYard(); }
      if (t.dataset.yactive) {
        const val = t.dataset.val === '1';
        if (!val && !confirm('Отключить магазин? Покупатели перестанут его видеть.')) return;
        await api(`/yard-admin/shops/${t.dataset.yactive}/active`, { method: 'POST', body: JSON.stringify({ active: val }) });
      }
      if (t.dataset.ysub) await api(`/yard-admin/shops/${t.dataset.ysub}/subscription`, { method: 'POST', body: JSON.stringify({ months: 1 }) });
      yard.msg = '';
      await loadYardOverview();
    } catch (err) { yard.msg = err.message; renderYard(); }
  });

  // ------------------------------------------------------------ Курьеры
  let cour = { list: [], today: null, sel: null };
  const ST = { picked: ['забрал', '#E8F0FF', '#005BFF'], in_transit: ['в пути', '#E8F0FF', '#005BFF'], delivered: ['выдан', '#E3F6EA', '#10893E'] };

  function courBox() {
    let box = document.getElementById('mmCourierOverview');
    if (!box) {
      const pane = document.getElementById('mmCouriersPane'); if (!pane) return null;
      box = document.createElement('div');
      box.id = 'mmCourierOverview';
      pane.prepend(box);
    }
    return box;
  }

  function renderCouriers() {
    const box = courBox(); if (!box) return;
    const t = cour.today?.totals || {};
    const byId = new Map((cour.today?.couriers || []).map((c) => [c.courierId, c]));
    const list = cour.list.filter((c) => !c.pendingRegistration).map((c) => ({ ...c, day: byId.get(c.id) || { route: [], inWork: 0, deliveredToday: 0, month: 0, monthEarned: 0 } }))
      .sort((a, b) => (b.day.inWork + b.day.deliveredToday) - (a.day.inWork + a.day.deliveredToday) || Number(b.active) - Number(a.active));
    const waiting = cour.list.filter((c) => c.pendingRegistration).length;
    if (!cour.sel && list.length) cour.sel = list[0].id;
    const cur = list.find((c) => c.id === cour.sel);
    const docs = cur ? [
      ['Удостоверение', cur.idPhotoUrl],
      ['Фото лица', cur.facePhotoUrl],
      ['ИИН', cur.iin ? '✓' : null],
      ['Договор-оферта', cur.agreeContractAt ? 'принят ' + dateRu(cur.agreeContractAt) : null],
      ['Реквизиты', cur.requisitesValue ? (cur.requisitesType === 'kaspi' ? 'Kaspi' : 'карта') : null],
    ] : [];
    box.innerHTML = `
      <div class="ozkgrid">
        ${kpi('На смене сегодня', fmt(t.onShift), `из ${fmt(list.length)} курьеров`)}
        ${kpi('Сейчас в пути', fmt(t.inWork), 'заказов у курьеров', '#005BFF')}
        ${kpi('Выдано сегодня', fmt(t.deliveredToday), 'заказов', '#10893E')}
        ${kpi('Заявки на проверке', fmt(t.pendingApplications), waiting ? `одобрены, ждут регистрации: ${fmt(waiting)}` : 'новые курьеры', t.pendingApplications ? '#A35A00' : '')}
      </div>
      <div class="ozcols">
        <div class="panel" style="margin:0;min-width:0">
          <div class="table-wrap"><table class="table"><thead><tr><th>Курьер</th><th>Сегодня</th><th>Документы</th><th class="num">В пути</th><th class="num">Выдал сегодня</th><th class="num">За месяц</th></tr></thead><tbody>
          ${list.map((c) => {
            const okDocs = c.idPhotoUrl && c.facePhotoUrl && c.iin;
            const onShift = c.day.inWork + c.day.deliveredToday > 0;
            return `<tr data-csel="${esc(c.id)}" style="cursor:pointer;background:${c.id === cour.sel ? '#F5F8FF' : ''};opacity:${c.active ? 1 : 0.55}">
              <td><b>${esc(c.name)}</b><div style="font-size:12px;color:var(--text-muted)">${esc(c.vehicle || '—')}</div></td>
              <td>${!c.active ? pill('заблокирован', '#FDECEE', '#C21A3E') : onShift ? pill('на смене', '#E3F6EA', '#10893E') : pill('нет заказов', '#F2F4F7', '#5B6878')}</td>
              <td style="font-size:13px;color:${okDocs ? '#10893E' : '#A35A00'}">${okDocs ? '✓ все есть' : 'не хватает'}</td>
              <td class="num">${fmt(c.day.inWork)}</td><td class="num">${fmt(c.day.deliveredToday)}</td><td class="num">${fmt(c.day.month)}</td></tr>`;
          }).join('') || '<tr><td colspan="6" style="color:var(--text-muted)">Курьеров пока нет</td></tr>'}
          </tbody></table></div>
        </div>
        <aside class="panel" style="margin:0">${cur ? `
          <div style="display:flex;gap:10px;align-items:center"><span class="ozava" style="width:44px;height:44px;background:${cur.facePhotoUrl ? `url('${esc(cur.facePhotoUrl)}') center/cover` : '#005BFF'}">${cur.facePhotoUrl ? '' : esc(String(cur.name).charAt(0))}</span>
            <div><b style="font-size:16px">${esc(cur.name)}</b><div style="font-size:12px;color:var(--text-muted)">${esc(maskPhone(cur.phone))} · ${esc(cur.vehicle || 'транспорт не указан')}</div></div></div>
          <div class="ozkgrid ozkgrid--mini" style="grid-template-columns:repeat(3,1fr);margin:12px 0">
            ${kpi('сегодня', fmt(cur.day.deliveredToday))}${kpi('за месяц', fmt(cur.day.month))}${kpi('заработал за месяц', money(cur.day.monthEarned))}
          </div>
          <b style="font-size:14px">Документы</b>
          ${docs.map(([n, v]) => `<div class="ozline"><span>${esc(n)}</span>${v && /^https?:/.test(v) ? `<a href="${esc(v)}" target="_blank" rel="noopener">открыть фото</a>` : v ? `<span style="color:#10893E">${esc(v)}</span>` : '<span style="color:#C21A3E">нет</span>'}</div>`).join('')}
          <div style="display:flex;align-items:center;margin-top:14px"><b style="font-size:14px">Маршрут сегодня</b></div>
          ${cur.day.route.map((r) => { const s = ST[r.status] || [r.status, '#F2F4F7', '#5B6878']; return `<div class="ozline"><span style="color:var(--text-muted);width:44px;flex:none">${esc(timeRu(r.at))}</span><span style="flex:1">№ ${esc(r.number)} · ${esc(r.where)}</span>${pill(s[0], s[1], s[2])}</div>`; }).join('') || '<div class="ozline" style="color:var(--text-muted)">Сегодня заказов нет</div>'}
        ` : '<span style="color:var(--text-muted)">Выберите курьера</span>'}</aside>
      </div>`;
  }

  async function loadCourierOverview() {
    if (!shellOn()) return;
    const safe = (p, d) => p.catch(() => d);
    const [list, today] = await Promise.all([safe(api('/shop-admin/couriers'), []), safe(api('/shop-admin/couriers/today'), null)]);
    cour = { ...cour, list: Array.isArray(list) ? list : [], today };
    renderCouriers();
  }

  document.addEventListener('click', (e) => {
    const box = document.getElementById('mmCourierOverview');
    if (!box || !box.contains(e.target)) return;
    const tr = e.target.closest('[data-csel]');
    if (tr && !e.target.closest('a')) { cour.sel = tr.dataset.csel; renderCouriers(); }
  });


  // ------------------------------------------------------------ Эфиры и креаторы
  const pad = (n) => String(n).padStart(2, '0');
  const now0 = new Date();
  let live = { ym: [now0.getFullYear(), now0.getMonth()], data: null, sel: null, day: null, busy: false };

  function liveBox() {
    let box = document.getElementById('mmLiveOverview');
    if (!box) {
      const pane = document.getElementById('mmCreatorsPane'); if (!pane) return null;
      box = document.createElement('div');
      box.id = 'mmLiveOverview';
      pane.prepend(box);
    }
    return box;
  }

  function monthRange() {
    const [y, m] = live.ym;
    const last = new Date(y, m + 1, 0).getDate();
    return { from: `${y}-${pad(m + 1)}-01`, to: `${y}-${pad(m + 1)}-${pad(last)}`, last, firstDow: (new Date(y, m, 1).getDay() + 6) % 7 };
  }

  function renderLive() {
    const box = liveBox(); if (!box) return;
    const d = live.data;
    const list = (d?.creators || []).filter((c) => c.active || c.total.orders || c.total.lives).sort((a, b) => b.total.revenue - a.total.revenue || b.total.lives - a.total.lives);
    if (!live.sel && list.length) live.sel = list[0].id;
    const cur = list.find((c) => c.id === live.sel);
    const r = monthRange();
    const monthName = new Date(live.ym[0], live.ym[1], 1).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
    const todayStr = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
    let cells = '';
    for (let i = 0; i < r.firstDow; i++) cells += '<span></span>';
    for (let day = 1; day <= r.last; day++) {
      const key = `${live.ym[0]}-${pad(live.ym[1] + 1)}-${pad(day)}`;
      const st = cur?.days?.[key];
      const sel = live.day === key;
      const short = st?.revenue ? (st.revenue >= 1000 ? (Math.round(st.revenue / 100) / 10).toString().replace('.', ',') + 'k ₸' : st.revenue + ' ₸') : (st?.lives?.length ? 'эфир' : '');
      cells += `<button class="ozday ${sel ? 'sel' : ''} ${st ? 'has' : ''} ${key === todayStr ? 'today' : ''} ${key > todayStr ? 'future' : ''}" data-lday="${key}"><b>${day}</b><small>${esc(short)}</small>${st?.lives?.length ? '<i></i>' : ''}</button>`;
    }
    const dayStat = cur && live.day ? cur.days[live.day] : null;
    box.innerHTML = `
      <div class="ozcols" style="grid-template-columns:260px minmax(0,1fr)">
        <aside class="panel" style="margin:0">
          <b style="font-size:14px">Креаторы · ${fmt(list.length)}</b>
          ${list.map((c) => `<button class="ozcr ${c.id === live.sel ? 'on' : ''}" data-lcr="${esc(c.id)}">
            <span class="ozava" style="width:36px;height:36px;border-radius:18px;background:${c.avatarUrl ? `url('${esc(c.avatarUrl)}') center/cover` : '#7A3FF2'}">${c.avatarUrl ? '' : esc(String(c.name).charAt(0))}</span>
            <span style="flex:1;min-width:0;text-align:left"><b style="display:block;font-size:14px">${esc(c.name)}</b><small style="color:var(--text-muted)">${fmt(c.percent)}% · ${money(c.total.revenue)}</small></span></button>`).join('') || '<p style="color:var(--text-muted);font-size:13px">Одобренных креаторов пока нет</p>'}
        </aside>
        <div style="min-width:0">
          ${cur ? `<div class="ozkgrid">
            ${kpi('Эфиров за месяц', fmt(cur.total.lives))}
            ${kpi('Заказов из эфиров и видео', fmt(cur.total.orders))}
            ${kpi('Выручка', money(cur.total.revenue))}
            ${kpi('Доход креатора', money(cur.total.income), `${fmt(cur.percent)}% с продаж`, '#10893E')}
          </div>` : ''}
          <div class="ozcols" style="grid-template-columns:minmax(0,1fr) 320px;margin:0">
            <div class="panel" style="margin:0">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px"><button class="btn btn--ghost" data-lmon="-1">‹</button><b style="font-size:15px;text-transform:capitalize">${esc(monthName)}</b><button class="btn btn--ghost" data-lmon="1">›</button><span style="margin-left:auto;font-size:12px;color:var(--text-muted)">выручка по дням · точка — был эфир</span></div>
              <div class="ozcal ozcal--head"><span>пн</span><span>вт</span><span>ср</span><span>чт</span><span>пт</span><span>сб</span><span>вс</span></div>
              <div class="ozcal">${cells}</div>
            </div>
            <div class="panel" style="margin:0">
              ${live.day ? `<b>${esc(new Date(live.day + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }))}${cur ? ' · ' + esc(cur.name) : ''}</b>
                ${dayStat?.lives?.length ? dayStat.lives.map((l) => `<div class="ozline"><span>Эфир «${esc(l.title)}» в ${esc(timeRu(l.startedAt))}</span><span>${fmt(l.peakViewers)} зрит.</span></div>`).join('') : '<div class="ozline" style="color:var(--text-muted)"><span>Эфира в этот день не было</span></div>'}
                ${(dayStat?.items || []).map((i) => `<div class="ozline"><span>${esc(i.name)}</span><span style="color:var(--text-muted)">${fmt(i.qty)} шт</span><b>${money(i.sum)}</b></div>`).join('')}
                <div class="ozline" style="border-top:2px solid #E8EBEF"><span>Выручка за день</span><b>${money(dayStat?.revenue || 0)}</b></div>
                <div class="ozline" style="color:#10893E"><span>Доход креатора</span><b>${money(dayStat?.income || 0)}</b></div>`
                : '<span style="color:var(--text-muted);font-size:13px">Нажмите на день в календаре</span>'}
            </div>
          </div>
          <p class="panel__hint" style="margin:8px 0 14px">Считаются оплаченные заказы, где товар положили в корзину из эфира или видео креатора (приложение 4.30 и новее). Доход — по проценту креатора на момент покупки, без доставки.</p>
        </div>
      </div>`;
  }

  async function loadLiveOverview() {
    if (!shellOn() || live.busy) return;
    live.busy = true;
    try {
      const r = monthRange();
      live.data = await api(`/shop-admin/creators/sales?from=${r.from}&to=${r.to}`);
    } catch (e) { live.data = { creators: [] }; console.warn('Эфиры:', e); }
    finally { live.busy = false; }
    renderLive();
  }

  document.addEventListener('click', (e) => {
    const box = document.getElementById('mmLiveOverview');
    if (!box || !box.contains(e.target)) return;
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.lcr) { live.sel = b.dataset.lcr; return renderLive(); }
    if (b.dataset.lday) { live.day = b.dataset.lday; return renderLive(); }
    if (b.dataset.lmon) {
      let [y, m] = live.ym; m += Number(b.dataset.lmon);
      if (m < 0) { m = 11; y -= 1; } if (m > 11) { m = 0; y += 1; }
      live.ym = [y, m]; live.day = null; loadLiveOverview();
    }
  });


  // ------------------------------------------------------------ Цены и акции
  let promo = { tab: 'banners', banners: [], showcases: [], wow: null };
  const SHOWCASE_TYPE = { brand: 'Бренд', shop: 'Магазин', market: 'Магазин у дома', clothes: 'Мир одежды' };

  function promoBox() {
    let box = document.getElementById('mmPromoOverview');
    if (!box) {
      const tab = document.getElementById('mymarketPricesTab'); if (!tab) return null;
      box = document.createElement('div');
      box.id = 'mmPromoOverview';
      tab.prepend(box);
    }
    return box;
  }

  function discountRows() {
    const list = (typeof myMarketProductsCache !== 'undefined' ? myMarketProductsCache : []) || [];
    return list
      .filter((p) => p.shopActive && p.shopPrice && p.shopOldPrice && p.shopOldPrice > p.shopPrice)
      .map((p) => ({ name: p.name, price: p.shopPrice, old: p.shopOldPrice, pct: Math.round((1 - p.shopPrice / p.shopOldPrice) * 100), article: p.shopArticle || p.sku }))
      .sort((a, b) => b.pct - a.pct);
  }

  function renderPromo() {
    const box = promoBox(); if (!box) return;
    const disc = discountRows();
    const activeBanners = promo.banners.filter((b) => b.active && b.imageUrl);
    const pub = promo.showcases.filter((s) => s.published);
    const brands = promo.showcases.filter((s) => s.type === 'brand');
    const avg = disc.length ? Math.round(disc.reduce((a, d) => a + d.pct, 0) / disc.length) : 0;
    const wowOn = promo.wow ? promo.wow.filter((p) => p.enabled).length : null;
    const tabs = [['banners', 'Баннеры на главной', promo.banners.length], ['brands', 'Витрины', promo.showcases.length], ['discounts', 'Скидки', disc.length]];
    let body = '';
    if (promo.tab === 'banners') {
      body = `<div class="ozpromo">${promo.banners.map((b) => `
        <div class="ozpromo__card">
          <div class="ozpromo__img" style="${b.imageUrl ? `background-image:url('${esc(b.imageUrl)}')` : ''}">${b.imageUrl ? '' : '<span>нет картинки</span>'}<small>Место ${fmt(b.slot + 1)}</small></div>
          <div style="padding:10px 12px;font-size:13px">
            <div style="display:flex;gap:6px;align-items:center">${b.active && b.imageUrl ? pill('Показан', '#E3F6EA', '#10893E') : pill('Выключен', '#F2F4F7', '#5B6878')}<b style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.title || 'без заголовка')}</b></div>
            <div style="color:var(--text-muted);margin-top:4px">${b.linkType === 'sku' ? 'Ведёт на товар ' + esc(b.linkValue || '') : b.linkType === 'category' ? 'Ведёт в категорию «' + esc(b.linkValue || '') + '»' : 'Без ссылки'}</div>
          </div>
        </div>`).join('')}</div>
        <p class="panel__hint" style="margin:8px 0 0">Изменить картинку, текст и ссылку — в блоке «Баннеры главной приложения» ниже. <button class="btn btn--ghost" data-pgo="banners">Перейти к баннерам ↓</button></p>`;
    } else if (promo.tab === 'brands') {
      body = `<div class="ozpromo ozpromo--brands">${promo.showcases.map((s) => `
        <div class="ozpromo__card" style="display:flex;gap:12px;align-items:center;padding:12px">
          <span class="ozava" style="width:52px;height:52px;border-radius:26px;background:${s.logoUrl ? `#fff url('${esc(s.logoUrl)}') center/cover` : '#1F2A44'};border:1px solid #E8EBEF">${s.logoUrl ? '' : esc(String(s.title || '?').slice(0, 2))}</span>
          <div style="flex:1;min-width:0"><b>${esc(s.title)}</b><div style="font-size:12px;color:var(--text-muted)">${esc(SHOWCASE_TYPE[s.type] || s.type)} · ${fmt(s._count?.products)} товаров · ${fmt(s._count?.collections)} подборок</div>
            <div style="margin-top:4px">${s.published ? pill('в приложении', '#E3F6EA', '#10893E') : pill('скрыта', '#F2F4F7', '#5B6878')}</div></div>
        </div>`).join('') || '<p style="color:var(--text-muted)">Витрин пока нет</p>'}</div>
        <p class="panel__hint" style="margin:8px 0 0">Витрины брендов — ряд кружков под баннером в приложении. Создать и изменить — во вкладке «Витрины». <button class="btn btn--ghost" data-nav="showcases">Открыть «Витрины»</button></p>`;
    } else {
      body = `<div class="table-wrap"><table class="table"><thead><tr><th>Товар</th><th class="num">Цена</th><th class="num">Было</th><th class="num">Скидка</th></tr></thead><tbody>
        ${disc.slice(0, 50).map((d) => `<tr><td>${esc(d.name)}<div style="font-size:12px;color:var(--text-muted)">арт. ${esc(d.article)}</div></td><td class="num"><b>${money(d.price)}</b></td><td class="num" style="text-decoration:line-through;color:var(--text-muted)">${money(d.old)}</td><td class="num">${pill('−' + d.pct + '%', '#FDECEE', '#C21A3E')}</td></tr>`).join('') || '<tr><td colspan="4" style="color:var(--text-muted)">Нет товаров со старой ценой. Поставьте «Старую цену» в таблице цен ниже — в приложении появится скидка.</td></tr>'}
        </tbody></table></div>${disc.length > 50 ? `<p class="panel__hint">Показаны 50 из ${fmt(disc.length)}.</p>` : ''}`;
    }
    box.innerHTML = `
      <div class="ozkgrid">
        ${kpi('Баннеры на главной', `${fmt(activeBanners.length)} из ${fmt(promo.banners.length)}`, 'показываются сейчас')}
        ${kpi('Витрины в приложении', `${fmt(pub.length)} из ${fmt(promo.showcases.length)}`, `брендов: ${fmt(brands.length)}`)}
        ${kpi('Товары со скидкой', fmt(disc.length), disc.length ? `в среднем −${avg}%` : 'нет старых цен', disc.length ? '#C21A3E' : '')}
        ${kpi('Подписка «Вау»', wowOn == null ? '—' : fmt(wowOn), 'товаров со скидкой «Вау»', '#7A3FF2')}
      </div>
      <div class="panel"><div class="oztabs">${tabs.map(([k, l, n]) => `<button data-ptab="${k}" class="${promo.tab === k ? 'on' : ''}">${esc(l)} <b>${fmt(n)}</b></button>`).join('')}</div>${body}</div>`;
  }

  async function loadPromoOverview() {
    if (!shellOn()) return;
    const safe = (p, d) => p.catch(() => d);
    const [banners, showcases, wow] = await Promise.all([safe(api('/shop-admin/banners'), []), safe(api('/shop-admin/showcases'), []), safe(api('/shop-admin/wow/products'), null)]);
    promo = { ...promo, banners: Array.isArray(banners) ? banners : [], showcases: Array.isArray(showcases) ? showcases : [], wow: Array.isArray(wow) ? wow : null };
    renderPromo();
  }

  document.addEventListener('click', (e) => {
    const box = document.getElementById('mmPromoOverview');
    if (!box || !box.contains(e.target)) return;
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.ptab) { promo.tab = b.dataset.ptab; renderPromo(); }
    if (b.dataset.pgo === 'banners') document.getElementById('mymarketBannersTitle')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // ------------------------------------------------------------ Финансы и Аналитика (как «Баланс» и «Воронка продаж» Ozon)
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const almatyNow = () => new Date(Date.now() + (new Date().getTimezoneOffset() + 300) * 60000);
  function periodRange(key) {
    const t = almatyNow();
    if (key === 'month') return [ymd(new Date(t.getFullYear(), t.getMonth(), 1)), ymd(t)];
    if (key === 'prevmonth') return [ymd(new Date(t.getFullYear(), t.getMonth() - 1, 1)), ymd(new Date(t.getFullYear(), t.getMonth(), 0))];
    const days = key === '30' ? 30 : 7;
    return [ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - days + 1)), ymd(t)];
  }
  const PERIODS = [['7', '7 дней'], ['30', '30 дней'], ['month', 'Этот месяц'], ['prevmonth', 'Прошлый месяц']];
  const periodSeg = (attr, cur) => `<div class="oztabs" style="margin:0">${PERIODS.map(([k, l]) => `<button ${attr}="${k}" class="${cur === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const dShort = (s) => new Date(s + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  function boxIn(id, tabId) {
    let box = document.getElementById(id);
    if (!box) {
      const tab = document.getElementById(tabId); if (!tab) return null;
      box = document.createElement('div');
      box.id = id;
      tab.prepend(box);
    }
    return box;
  }
  function nextFriday() {
    const t = almatyNow();
    const add = (5 - t.getDay() + 7) % 7;
    return new Date(t.getFullYear(), t.getMonth(), t.getDate() + add);
  }

  let fin = { period: '30', data: null, hist: 'all', err: '' };
  function renderFinance() {
    const box = boxIn('mmFinanceOverview', 'mymarketFinanceTab'); if (!box) return;
    const f = fin.data;
    if (!f) { box.innerHTML = `<div class="panel">${fin.err ? `<p style="color:#C21A3E">${esc(fin.err)}</p>` : '<p style="color:var(--text-muted)">Считаем деньги…</p>'}</div>`; return; }
    const fr = nextFriday();
    const hist = f.history.filter((h) => fin.hist === 'all' || (fin.hist === 'in' ? h.amount > 0 : h.amount < 0));
    box.innerHTML = `
      <div class="panel" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:space-between">
        <div><b style="font-size:18px">Баланс My Market</b><div style="font-size:13px;color:var(--text-muted)">${dShort(f.from)} — ${dShort(f.to)} · только приложение, без Kaspi/Ozon/WB</div></div>
        ${periodSeg('data-fper', fin.period)}
      </div>
      <div class="ozkgrid">
        ${kpi('Поступило', money(f.income.total), `${fmt(f.income.orders)} оплаченных заказов${f.income.wow ? ` · «Вау»: ${money(f.income.wowSum)}` : ''}`, '#10893E')}
        ${kpi('Ждут оплаты', money(f.waiting.sum), `${fmt(f.waiting.orders)} заказов не оплачены`, f.waiting.orders ? '#F08C00' : '')}
        ${kpi('Расходы', money(f.costs.total), `курьеры ${money(f.costs.couriers)} · креаторы ${money(f.costs.creators)}`, '#C21A3E')}
        ${kpi('Остаётся вам', money(f.net), 'поступило − курьеры − креаторы', f.net >= 0 ? '#005BFF' : '#C21A3E')}
      </div>
      <div class="ozgrid2">
        <div class="panel">
          <b style="font-size:16px">Выплаты в пятницу, ${fr.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}</b>
          <div class="ozline"><span>Курьерам (ещё не выплачено)</span><span style="color:var(--text-muted)">${fmt(f.payouts.couriersPendingCount)} доставок</span><b>${money(f.payouts.couriersPending)}</b></div>
          <div class="ozline"><span>Креаторам за период</span><span></span><b>${money(f.payouts.creators)}</b></div>
          <div class="ozline" style="border-top:2px solid #E8EBEF"><span>Всего к выплате</span><span></span><b>${money(f.payouts.couriersPending + f.payouts.creators)}</b></div>
          <p class="panel__hint" style="margin:8px 0 0">Отметить выплату курьеру — во вкладке «Курьеры и эфиры». Доход креаторов по дням — в «Эфиры».</p>
        </div>
        <div class="panel">
          <b style="font-size:16px">Из чего складывается</b>
          <div class="ozline"><span>Оплаченные заказы</span><span style="color:var(--text-muted)">${fmt(f.income.orders)}</span><b style="color:#10893E">+${money(f.income.ordersSum)}</b></div>
          <div class="ozline"><span>Подписка «Вау»</span><span style="color:var(--text-muted)">${fmt(f.income.wow)}</span><b style="color:#10893E">+${money(f.income.wowSum)}</b></div>
          <div class="ozline"><span>Доставка курьерами</span><span></span><b style="color:#C21A3E">−${money(f.costs.couriers)}</b></div>
          <div class="ozline"><span>Процент креаторам</span><span></span><b style="color:#C21A3E">−${money(f.costs.creators)}</b></div>
          <div class="ozline" style="border-top:2px solid #E8EBEF"><span>Остаётся</span><span></span><b>${money(f.net)}</b></div>
          <p class="panel__hint" style="margin:8px 0 0">Возвратов одобрено за период: ${fmt(f.returnsApproved)}. Себестоимость и налог 4% — в таблице «Прибыль по товарам» ниже.</p>
        </div>
      </div>
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><b style="font-size:16px">История операций</b>
          <div class="oztabs" style="margin:0">${[['all', 'Все'], ['in', 'Поступления'], ['out', 'Списания']].map(([k, l]) => `<button data-fhist="${k}" class="${fin.hist === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Дата</th><th>Операция</th><th>Кто</th><th class="num">Сумма</th></tr></thead><tbody>
          ${hist.map((h) => `<tr><td>${dateRu(h.at)} ${timeRu(h.at)}</td><td>${esc(h.op)}</td><td>${esc(h.who)}</td><td class="num"><b style="color:${h.amount >= 0 ? '#10893E' : '#C21A3E'}">${h.amount >= 0 ? '+' : '−'}${money(Math.abs(h.amount))}</b></td></tr>`).join('') || '<tr><td colspan="4" style="color:var(--text-muted)">За этот период операций нет</td></tr>'}
        </tbody></table></div>
      </div>`;
  }
  async function loadFinanceOverview() {
    if (!shellOn()) return;
    const [from, to] = periodRange(fin.period);
    if (!fin.data) renderFinance();
    try { fin.data = await api(`/shop-admin/overview/finance?from=${from}&to=${to}`); fin.err = ''; } catch (e) { fin.data = null; fin.err = 'Не удалось посчитать: ' + (e?.message || e); }
    renderFinance();
  }

  let fun = { period: '7', data: null, err: '', at: 0 };
  const pctOf = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
  function delta(cur, prev) {
    if (!prev) return cur ? '<span style="color:#10893E">новое</span>' : '<span style="color:var(--text-muted)">—</span>';
    const d = Math.round(((cur - prev) / prev) * 100);
    return `<span style="color:${d >= 0 ? '#10893E' : '#C21A3E'}">${d >= 0 ? '▲' : '▼'} ${Math.abs(d)}%</span>`;
  }
  function chartSvg(ch) {
    const n = ch.current.length; if (!n) return '';
    const max = Math.max(1, ...ch.current, ...ch.previous);
    const W = 1200, H = 240, P = 28, step = (W - P * 2) / Math.max(1, n - 1);
    const pts = (arr) => arr.map((v, i) => `${(P + i * step).toFixed(1)},${(H - P - (v / max) * (H - P * 2)).toFixed(1)}`).join(' ');
    const every = Math.ceil(n / 8);
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">
      <line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" stroke="#E8EBEF"/>
      <polyline points="${pts(ch.previous)}" fill="none" stroke="#B9C2CC" stroke-width="2" stroke-dasharray="5 4"/>
      <polyline points="${pts(ch.current)}" fill="none" stroke="#005BFF" stroke-width="2.5"/>
      ${ch.current.map((v, i) => `<circle cx="${(P + i * step).toFixed(1)}" cy="${(H - P - (v / max) * (H - P * 2)).toFixed(1)}" r="3" fill="#005BFF"><title>${dShort(ch.labels[i])}: ${money(v)}</title></circle>`).join('')}
      ${ch.labels.map((l, i) => (i % every === 0 ? `<text x="${(P + i * step).toFixed(1)}" y="${H - 6}" font-size="11" text-anchor="middle" fill="#5B6878">${dShort(l)}</text>` : '')).join('')}
      <text x="${P}" y="14" font-size="11" fill="#5B6878">макс. ${money(max)} в день</text>
    </svg>`;
  }
  function renderFunnel() {
    const box = boxIn('mmFunnelOverview', 'mymarketAnalyticsTab'); if (!box) return;
    const v = fun.data;
    if (!v) { box.innerHTML = `<div class="panel">${fun.err ? `<p style="color:#C21A3E">${esc(fun.err)}</p>` : '<p style="color:var(--text-muted)">Считаем воронку…</p>'}</div>`; return; }
    const c = v.current, p = v.previous;
    const steps = [['Искали в приложении', c.search, p.search, null], ['Открыли карточку', c.view, p.view, null], ['Положили в корзину', c.cart, p.cart, pctOf(c.cart, c.view)], ['Оформили заказ', c.orders, p.orders, pctOf(c.orders, c.cart)], ['Оплатили', c.paid, p.paid, pctOf(c.paid, c.orders)]];
    const top = Math.max(1, ...steps.map((s) => s[1]));
    box.innerHTML = `
      <div class="panel" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:space-between">
        <div><b style="font-size:18px">Воронка продаж</b><div style="font-size:13px;color:var(--text-muted)">${dShort(v.from)} — ${dShort(v.to)} · сравнение с прошлыми ${fmt(v.days)} дн.</div></div>
        ${periodSeg('data-vper', fun.period)}
      </div>
      <div class="ozkgrid">
        ${kpi('Заказано на сумму', money(c.revenue), `${delta(c.revenue, p.revenue)} к прошлому периоду`)}
        ${kpi('Заказов', fmt(c.orders), `${delta(c.orders, p.orders)} · оплачено ${fmt(c.paid)}`)}
        ${kpi('Средний чек', money(c.avgCheck), delta(c.avgCheck, p.avgCheck))}
        ${kpi('Из эфиров креаторов', fmt(c.fromCreators), c.orders ? `${pctOf(c.fromCreators, c.orders)}% заказов` : 'заказов нет', '#7A3FF2')}
      </div>
      <div class="ozgrid2">
        <div class="panel">
          <b style="font-size:16px">Путь покупателя</b>
          ${steps.map(([l, n, pr, conv], i) => `
            <div class="ozfun">
              <div class="ozfun__row"><span>${esc(l)}</span>${conv == null ? '<small></small>' : conv > 100 ? '<small title="В корзину кладут прямо из списка товаров, не открывая карточку">из списка, без карточки</small>' : `<small>конверсия ${conv}%</small>`}<b>${fmt(n)}</b><small>${delta(n, pr)}</small></div>
              <div class="ozfun__bar"><i style="width:${Math.max(2, (n / top) * 100)}%;background:${['#B3CCFF', '#7FA8FF', '#4C84FF', '#005BFF', '#10893E'][i]}"></i></div>
            </div>`).join('')}
          <p class="panel__hint" style="margin:8px 0 0">Поиск, карточка и корзина — действия в приложении (в корзину можно положить и из списка, не открывая карточку, поэтому корзин бывает больше, чем открытий). Заказы — без отменённых и тестовых.</p>
        </div>
        <div class="panel">
          <b style="font-size:16px">Ищут в приложении, но не находят</b>
          <div class="table-wrap"><table class="table"><thead><tr><th>Запрос</th><th class="num">Раз</th><th class="num">Людей</th></tr></thead><tbody>
            ${v.missing.map((m) => `<tr><td>${esc(m.query)}</td><td class="num"><b>${fmt(m.count)}</b></td><td class="num">${fmt(m.people)}</td></tr>`).join('') || '<tr><td colspan="3" style="color:var(--text-muted)">Пустых поисков нет — всё находят 👍</td></tr>'}
          </tbody></table></div>
          <p class="panel__hint" style="margin:8px 0 0">Это готовый список, какие товары добавить. Товаров в продаже: ${fmt(v.stock.active)}, из них без остатка: <b style="color:${v.stock.noStock ? '#C21A3E' : 'inherit'}">${fmt(v.stock.noStock)}</b>.</p>
        </div>
      </div>
      <div class="panel">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><b style="font-size:16px">Заказано на сумму по дням</b>
          <span style="font-size:12px;color:var(--text-muted)"><span style="color:#005BFF">━</span> этот период &nbsp; <span style="color:#B9C2CC">┅</span> прошлый</span></div>
        ${chartSvg(v.chart)}
      </div>`;
  }
  async function loadFunnelOverview(force) {
    if (!shellOn()) return;
    if (!force && fun.data && Date.now() - fun.at < 60000) return; // переключение подвкладок ниже не пересчитывает воронку
    if (!fun.data) renderFunnel();
    const [from, to] = periodRange(fun.period);
    try { fun.data = await api(`/shop-admin/overview/funnel?from=${from}&to=${to}`); fun.err = ''; fun.at = Date.now(); } catch (e) { fun.data = null; fun.err = 'Не удалось посчитать: ' + (e?.message || e); }
    renderFunnel();
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.fper && document.getElementById('mmFinanceOverview')?.contains(b)) { fin.period = b.dataset.fper; fin.data = null; loadFinanceOverview(); }
    if (b.dataset.fhist && document.getElementById('mmFinanceOverview')?.contains(b)) { fin.hist = b.dataset.fhist; renderFinance(); }
    if (b.dataset.vper && document.getElementById('mmFunnelOverview')?.contains(b)) { fun.period = b.dataset.vper; fun.data = null; loadFunnelOverview(true); }
  });

  // ------------------------------------------------------------ Заказы (как «Заказы FBS» Ozon)
  const ORD_CARDS = [
    ['pending_payment', 'Ожидают оплаты', '#F08C00'], ['paid', 'Ожидают сборки', '#005BFF'], ['picked', 'Курьер забрал', '#7A3FF2'],
    ['in_transit', 'В пути', '#7A3FF2'], ['delivered', 'Выданы', '#10893E'], ['cancelled', 'Отменены', '#C21A3E'], ['', 'Все', '#070707'], ['archived', 'Архив', '#5B6878'],
  ];
  const ORD_ST = { pending_payment: 'Ожидает оплаты', paid: 'Оплачен', picked: 'Курьер забрал', in_transit: 'В пути', delivered: 'Выдан', cancelled: 'Отменён' };
  const plural = (n, one, few, many) => { const a = Math.abs(n) % 100, b = a % 10; return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many; };
  const zak = (n) => plural(n, 'заказ', 'заказа', 'заказов');
  let ord = { data: null, counts: {} };
  function renderOrdersOverview() {
    const box = boxIn('mmOrdersOverview', 'mymarketOrdersTab'); if (!box) return;
    const o = ord.data;
    const cur = (typeof mmOrdersActiveTab === 'function' ? mmOrdersActiveTab() : '') || '';
    const cnt = (k) => (k === 'delivered' ? (o ? o.deliveredToday.count : 0) : k === '' || k === 'archived' ? null : ord.counts[k] ?? 0);
    const assemble = o && o.toAssemble.count
      ? `<div class="ozalert"><span style="font-size:20px">📦</span><div style="flex:1"><b>Соберите ${fmt(o.toAssemble.count)} ${zak(o.toAssemble.count)}</b>
          <div style="font-size:13px;color:var(--text-muted)">Алматы — ${fmt(o.toAssemble.almaty)} (курьер), другие города — ${fmt(o.toAssemble.other)} (машина)${o.toAssemble.oldestHours != null ? ` · самый старый ждёт ${fmt(o.toAssemble.oldestHours)} ч` : ''}</div></div>
          <button class="btn" data-ocard="paid">Показать</button></div>`
      : o ? '<div class="ozalert ozalert--ok"><span style="font-size:20px">✅</span><div style="flex:1"><b>Все оплаченные заказы собраны</b></div></div>' : '';
    box.innerHTML = `
      <div class="panel" style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
        <div><b style="font-size:18px">Заказы My Market</b><div style="font-size:13px;color:var(--text-muted)">${o ? `Сегодня выдано ${fmt(o.deliveredToday.count)} на ${money(o.deliveredToday.sum)}${o.cancelledToday ? ` · отменено ${fmt(o.cancelledToday)}` : ''}` : 'Считаем…'}</div></div>
        <button class="btn btn--ghost" data-ocsv="1">⬇ Скачать CSV</button>
      </div>
      ${assemble}
      ${o ? `<div class="ozgrid2" style="margin-bottom:12px">
        <div class="ozalert ozalert--soft"><span style="font-size:20px">🛵</span><div style="flex:1"><b>Курьеры везут: ${fmt(o.picked + o.inTransit)} ${zak(o.picked + o.inTransit)}</b><div style="font-size:13px;color:var(--text-muted)">курьеров в работе: ${fmt(o.couriersBusy)}</div></div><button class="btn btn--ghost" data-nav="couriers">Курьеры</button></div>
        <div class="ozalert ozalert--soft"><span style="font-size:20px">🏪</span><div style="flex:1"><b>Двор: ${fmt(o.yard.toAccept)} ${zak(o.yard.toAccept)} ${o.yard.toAccept === 1 ? 'ждёт' : 'ждут'} магазин</b><div style="font-size:13px;color:var(--text-muted)">в работе ${fmt(o.yard.inWork)} · ждут оплаты ${fmt(o.yard.waitingPayment)}</div></div><button class="btn btn--ghost" data-nav="yard">Двор</button></div>
      </div>` : ''}
      <div class="ozcards">${ORD_CARDS.map(([k, l, c]) => {
        const n = cnt(k);
        return `<button class="ozcard ${cur === k ? 'on' : ''}" data-ocard="${k}" style="--c:${c}"><span>${esc(l)}${k === 'delivered' ? ' сегодня' : ''}</span><b>${n == null ? '→' : fmt(n)}</b>${k === 'pending_payment' && o ? `<small>${money(o.waitingPayment.sum)}</small>` : ''}</button>`;
      }).join('')}</div>`;
  }
  async function loadOrdersOverview() {
    if (!shellOn()) return;
    renderOrdersOverview();
    const [o, c] = await Promise.all([api('/shop-admin/overview/orders').catch(() => null), api('/shop-admin/orders/status-counts').catch(() => ({}))]);
    ord = { data: o, counts: c || {} };
    renderOrdersOverview();
  }
  function ordersCsv() {
    const list = (typeof myMarketOrdersCache !== 'undefined' ? myMarketOrdersCache : []) || [];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['Номер', 'Дата', 'Статус', 'Покупатель', 'Телефон', 'Город', 'Адрес', 'Товары', 'Сумма'];
    const rows = list.map((o) => [o.number, new Date(o.createdAt).toLocaleString('ru-RU'), ORD_ST[o.status] || o.status, o.customerName, o.phone, o.city,
      [o.street, o.house, o.apartment ? 'кв. ' + o.apartment : ''].filter(Boolean).join(', '),
      (o.items || []).map((i) => `${i.name} × ${i.quantity}`).join('; '), Math.round(o.total)]);
    const csv = '\ufeff' + [head, ...rows].map((r) => r.map(q).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `zakazy-mymarket-${ymd(almatyNow())}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  document.addEventListener('click', (e) => {
    const box = document.getElementById('mmOrdersOverview');
    const b = e.target.closest('button'); if (!b || !box || !box.contains(b)) return;
    if (b.dataset.ocard != null) document.querySelector(`#mymarketOrderStatusTabs button[data-status="${b.dataset.ocard}"]`)?.click();
    if (b.dataset.ocsv) ordersCsv();
  });

  // ------------------------------------------------------------ Отзывы и вопросы (как в Ozon)
  let rev = { days: 30, data: null, filter: 'all', open: null, err: '' };
  const stars = (n) => `<span class="ozstars">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`;
  const REV_FILTERS = [['all', 'Все'], ['noreply', 'Без ответа'], ['photos', 'С фото'], ['low', '1–3 ★'], ['reported', 'С жалобами'], ['pinned', 'Закреплённые']];
  function revList() {
    const all = rev.data?.reviews || [];
    const f = rev.filter;
    return all.filter((r) => f === 'all' || (f === 'noreply' && !r.reply) || (f === 'photos' && (r.photos.length || r.video)) || (f === 'low' && r.rating <= 3) || (f === 'reported' && r.reports > 0) || (f === 'pinned' && r.pinned));
  }
  function renderReviews() {
    const page = document.getElementById('page-reviews'); if (!page) return;
    let box = document.getElementById('mmReviewsOverview');
    if (!box) { box = document.createElement('div'); box.id = 'mmReviewsOverview'; const head = page.querySelector('.page__head'); head ? head.after(box) : page.prepend(box); }
    const d = rev.data;
    if (!d) { box.innerHTML = `<div class="panel">${rev.err ? `<p style="color:#C21A3E">${esc(rev.err)}</p>` : '<p style="color:var(--text-muted)">Загружаем отзывы…</p>'}</div>`; return; }
    const r = d.rating, q = d.questions;
    const maxDist = Math.max(1, ...r.dist);
    const list = revList();
    const pctReplied = r.count ? Math.round((r.replied / r.count) * 100) : 0;
    box.innerHTML = `
      <div class="ozkgrid">
        ${kpi('Средняя оценка', r.avg == null ? '—' : String(r.avg).replace('.', ','), `${stars(Math.round(r.avg || 0))} по ${fmt(r.count)} отзывам`, '#F08C00')}
        ${kpi(`Новых за ${d.days} дн.`, fmt(r.recent), `с фото или видео: ${fmt(r.withPhotos)}`)}
        ${kpi('С ответом продавца', `${pctReplied}%`, `${fmt(r.replied)} из ${fmt(r.count)} · закреплено ${fmt(r.pinned)}`, '#005BFF')}
        ${kpi('Вопросы без ответа', fmt(q.unanswered), `Баурсак ответил ${fmt(q.byAi)} · вы ${fmt(q.byAdmin)}${q.medianMinutes != null ? ` · обычно за ${fmt(q.medianMinutes)} мин` : ''}`, q.unanswered ? '#C21A3E' : '#10893E')}
      </div>
      <div class="ozgrid2">
        <div class="panel"><b style="font-size:16px">Оценки</b>
          ${r.dist.map((n, i) => `<div class="ozdist"><span>${5 - i} ★</span><div class="ozfun__bar" style="margin:0"><i style="width:${(n / maxDist) * 100}%;background:#F5A623"></i></div><b>${fmt(n)}</b></div>`).join('')}
          ${d.tags.length ? `<div style="margin-top:10px;font-size:13px"><span style="color:var(--text-muted)">О чём пишут чаще:</span> ${d.tags.map((t) => `<span class="ozchip">${esc(t.tag)} · ${fmt(t.count)}</span>`).join(' ')}</div>` : ''}
        </div>
        <div class="panel"><b style="font-size:16px">Товары с оценкой ниже 4</b>
          ${d.lowProducts.map((p) => `<div class="ozline"><span>${esc(p.name)}</span><span style="color:var(--text-muted)">${fmt(p.count)} отз.</span><b style="color:#C21A3E">${String(p.avg).replace('.', ',')} ★</b></div>`).join('') || '<p style="color:var(--text-muted);font-size:13px">Таких нет — все товары оценены на 4 и выше 👍</p>'}
        </div>
      </div>
      <div class="panel">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;align-items:center"><b style="font-size:16px">Отзывы в приложении</b>
          <div class="oztabs" style="margin:0">${REV_FILTERS.map(([k, l]) => `<button data-rf="${k}" class="${rev.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        <p class="panel__hint" style="margin:6px 0 10px">📌 Закреплённый отзыв показывается первым на карточке товара (до 3 на товар). Ответ продавца виден покупателям под отзывом.</p>
        ${list.slice(0, 60).map((x) => `
          <div class="ozrev ${x.pinned ? 'ozrev--pin' : ''}" data-rid="${esc(x.id)}">
            <div class="ozrev__prod">${x.productImage ? `<img src="${esc(x.productImage)}" alt="">` : '<span></span>'}<div><b>${esc(x.productName)}</b><small>арт. ${esc(x.sku)}</small></div></div>
            <div class="ozrev__body">
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${stars(x.rating)}<b>${esc(x.name)}</b><small style="color:var(--text-muted)">${dateRu(x.date)}</small>${x.pinned ? pill('📌 Закреплён', '#E8F0FF', '#005BFF') : ''}${x.reports ? pill(`жалоб: ${x.reports}`, '#FDECEE', '#C21A3E') : ''}</div>
              <div style="white-space:pre-line;margin-top:4px;font-size:14px">${esc(x.text || '')}</div>
              ${x.photos.length ? `<div class="ozrev__ph">${x.photos.slice(0, 5).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt=""></a>`).join('')}</div>` : ''}
              ${x.video ? `<a href="${esc(x.video)}" target="_blank" rel="noopener" style="font-size:13px">▶ видео отзыва</a>` : ''}
              ${x.reply && rev.open !== x.id ? `<div class="ozrev__reply"><b>Ответ My Market</b> <small style="color:var(--text-muted)">${dateRu(x.replyAt)}</small><div style="white-space:pre-line">${esc(x.reply)}</div></div>` : ''}
              ${rev.open === x.id ? `<div class="ozrev__reply"><textarea rows="3" maxlength="1000" placeholder="Например: Спасибо за отзыв! Рады, что аромат понравился 🌸" style="width:100%;box-sizing:border-box">${esc(x.reply || '')}</textarea>
                <div style="display:flex;gap:8px;margin-top:6px"><button class="btn" data-rsave="1">Сохранить ответ</button>${x.reply ? '<button class="btn btn--ghost" data-rdel="1" style="color:#C21A3E">Убрать ответ</button>' : ''}<button class="btn btn--ghost" data-rcancel="1">Отмена</button></div></div>` : ''}
              <div style="display:flex;gap:8px;margin-top:8px"><button class="btn btn--ghost" data-rpin="${x.pinned ? '0' : '1'}">${x.pinned ? 'Открепить' : '📌 Закрепить'}</button>${rev.open === x.id ? '' : `<button class="btn btn--ghost" data-rreply="1">${x.reply ? 'Изменить ответ' : 'Ответить'}</button>`}</div>
            </div>
          </div>`).join('') || '<p style="color:var(--text-muted)">Здесь пока пусто</p>'}
        ${list.length > 60 ? `<p class="panel__hint">Показаны 60 из ${fmt(list.length)}. Остальные и удаление — в таблице «Отзывы My Market» ниже.</p>` : ''}
      </div>`;
  }
  async function loadReviewsOverview() {
    if (!shellOn()) return;
    renderReviews();
    try { rev.data = await api(`/shop-admin/overview/reviews?days=${rev.days}`); rev.err = ''; } catch (e) { rev.err = 'Не удалось загрузить отзывы: ' + (e?.message || e); }
    renderReviews();
  }
  document.addEventListener('click', async (e) => {
    const box = document.getElementById('mmReviewsOverview');
    const b = e.target.closest('button'); if (!b || !box || !box.contains(b)) return;
    if (b.dataset.rf) { rev.filter = b.dataset.rf; renderReviews(); return; }
    const card = b.closest('[data-rid]'); if (!card) return;
    const id = card.dataset.rid;
    const item = rev.data?.reviews.find((x) => x.id === id); if (!item) return;
    try {
      if (b.dataset.rpin) {
        const r = await api(`/shop-admin/shop-reviews/${encodeURIComponent(id)}/pin`, { method: 'POST', body: JSON.stringify({ pinned: b.dataset.rpin === '1' }) });
        item.pinned = r.pinned; rev.data.rating.pinned += r.pinned ? 1 : -1;
      } else if (b.dataset.rreply) { rev.open = id; }
      else if (b.dataset.rcancel) { rev.open = null; }
      else if (b.dataset.rsave || b.dataset.rdel) {
        const text = b.dataset.rdel ? '' : card.querySelector('textarea')?.value || '';
        const had = !!item.reply;
        const r = await api(`/shop-admin/shop-reviews/${encodeURIComponent(id)}/reply`, { method: 'POST', body: JSON.stringify({ text }) });
        item.reply = r.reply; item.replyAt = r.replyAt; rev.open = null;
        rev.data.rating.replied += (r.reply ? 1 : 0) - (had ? 1 : 0);
      }
    } catch (err) { renderReviews(); alertSoft(err, id); return; }
    renderReviews();
  });
  function alertSoft(err, id) {
    const msg = String(err?.message || err);
    const box = document.querySelector(`#mmReviewsOverview [data-rid="${CSS.escape(id)}"] .ozrev__body`) || document.getElementById('mmReviewsOverview');
    const n = document.createElement('div'); n.className = 'ozalert'; n.style.background = '#FDECEE'; n.textContent = msg.split(' — ').slice(1).join(' — ') || msg;
    n.style.margin = '8px 0 0'; box?.append(n); setTimeout(() => n.remove(), 6000);
  }

  // ------------------------------------------------------------ подключение к страницам
  function hook() {
    if (typeof PAGE_LOADERS !== 'undefined' && PAGE_LOADERS.yard) {
      const orig = PAGE_LOADERS.yard;
      PAGE_LOADERS.yard = async function () { loadYardOverview().catch((e) => console.warn('Двор:', e)); return orig(); };
    }
    if (typeof window.loadMyMarketCouriers === 'function') {
      const orig = window.loadMyMarketCouriers;
      window.loadMyMarketCouriers = async function () { loadCourierOverview().catch((e) => console.warn('Курьеры:', e)); return orig.apply(this, arguments); };
    }
    if (typeof window.loadMmCreators === 'function') {
      const orig = window.loadMmCreators;
      window.loadMmCreators = async function () { loadLiveOverview().catch((e) => console.warn('Эфиры:', e)); return orig.apply(this, arguments); };
    }
    if (typeof window.loadMyMarketPrices === 'function') {
      const orig = window.loadMyMarketPrices;
      // Сначала прежняя вкладка (она грузит товары), потом обзор — скидки считаются из тех же товаров.
      window.loadMyMarketPrices = async function () {
        try { return await orig.apply(this, arguments); } finally { loadPromoOverview().catch((e) => console.warn('Цены и акции:', e)); }
      };
    }
    if (typeof window.loadMyMarketFinance === 'function') {
      const orig = window.loadMyMarketFinance;
      window.loadMyMarketFinance = async function () { loadFinanceOverview().catch((e) => console.warn('Финансы:', e)); return orig.apply(this, arguments); };
    }
    if (typeof window.loadMyMarketAnalytics === 'function') {
      const orig = window.loadMyMarketAnalytics;
      window.loadMyMarketAnalytics = async function () { window.loadDemand?.(); window.loadBaursak?.(); loadFunnelOverview().catch((e) => console.warn('Аналитика:', e)); return orig.apply(this, arguments); };
    }
    if (typeof window.loadMyMarketOrders === 'function') {
      const orig = window.loadMyMarketOrders;
      window.loadMyMarketOrders = async function () {
        try { return await orig.apply(this, arguments); } finally { loadOrdersOverview().catch((e) => console.warn('Заказы:', e)); }
      };
    }
    if (typeof PAGE_LOADERS !== 'undefined' && PAGE_LOADERS.reviews) {
      const orig = PAGE_LOADERS.reviews;
      PAGE_LOADERS.reviews = async function () { loadReviewsOverview().catch((e) => console.warn('Отзывы:', e)); return orig(); };
    }
  }
  hook();
})();
