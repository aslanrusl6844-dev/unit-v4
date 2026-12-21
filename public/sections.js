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
  }
  hook();
})();
