// Новый вид админки в стиле Ozon Seller (шаг 2).
// Сверху — шапка «MY MARKET Seller» и меню-вкладки разделов My Market. Справа — «My Market ⌄»:
// список кабинетов Ozon / Wildberries / Kaspi / Tez; кабинет открывается шторкой справа поверх
// My Market — внутри прежние страницы площадки (Обзор, Заказы, Товары, Финансы…), уже с выбранной
// площадкой. Закрыли шторку — снова My Market. Все прежние страницы и кнопки остаются.
// Копия админки без My Market (APP_MODE=marketplaces) этот вид не включает — там всё как было.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtN = (n) => Number(n || 0).toLocaleString('ru-RU');
  const startHash = (window.__mmStartHash || '').replace('#', '');

  const CABS = {
    OZON: { name: 'Ozon', color: '#005BFF', letter: 'O', sub: 'магазин из «Настроек»', tabs: [['overview', 'Обзор'], ['orders', 'Заказы'], ['ozonfbo', 'FBO и FBS'], ['products', 'Товары'], ['finance', 'Финансы'], ['oztransfer', 'Перенос Ozon']] },
    WB: { name: 'Wildberries', color: '#CB11AB', letter: 'W', sub: 'кабинет WB', tabs: [['overview', 'Обзор'], ['orders', 'Заказы'], ['products', 'Товары'], ['finance', 'Финансы']] },
    KASPI: { name: 'Kaspi', color: '#F14635', letter: 'K', sub: 'Магазин на Kaspi.kz', tabs: [['overview', 'Обзор'], ['orders', 'Заказы'], ['products', 'Товары'], ['finance', 'Финансы'], ['reviews', 'Отзывы'], ['demping', 'Демпинг']] },
    TEEZ: { name: 'Tez Market', color: '#FF8A00', letter: 'T', sub: 'кабинет Tez', tabs: [['overview', 'Обзор'], ['orders', 'Заказы'], ['products', 'Товары'], ['finance', 'Финансы']] },
  };

  // Меню My Market: [ключ, подпись, куда]. mm:<tab> — вкладка страницы My Market, page:<id> — страница.
  const NAV = [
    ['home', 'Главная', 'mm:home'],
    ['products', 'Товары', 'mm:products'],
    ['orders', 'Заказы', 'mm:orders'],
    ['reviews', 'Отзывы и вопросы', 'page:reviews'],
    ['prices', 'Цены и акции', 'mm:prices'],
    ['showcases', 'Витрины', 'mm:showcases'],
    ['yard', 'Двор', 'page:yard'],
    ['couriers', 'Курьеры и эфиры', 'mm:couriers'],
    ['finance', 'Финансы', 'mm:finance'],
    ['analytics', 'Аналитика', 'mm:analytics'],
    ['customers', 'Покупатели', 'page:customers'],
    ['staff', 'Сотрудники', 'page:staff'],
  ];
  // Меню «Товары ⌄» (как у Ozon): разделы, которые относятся к карточкам товаров.
  const PRODUCTS_SUB = [
    ['products', 'Список товаров'],
    ['upload', 'Загрузка из Excel'],
    ['catalog', 'Каталог и категории'],
    ['showcases', 'Витрины'],
    ['reviews', 'Отзывы и вопросы'],
    ['staff', 'Товары от сотрудников'],
    ['i18n', 'Переводы карточек'],
  ];
  const MORE = [
    ['wachat', 'WhatsApp', 'page:wachat'],
    ['catalog', 'Каталог', 'mm:catalog'],
    ['wow', 'Подписка «Вау»', 'mm:wow'],
    ['returns', 'Возвраты', 'mm:returns'],
    ['upload', 'Загрузка Excel', 'mm:upload'],
    ['i18n', 'Переводы', 'mm:i18n'],
    ['notifications', 'Уведомления', 'page:notifications'],
    ['broadcast', 'Рассылка', 'page:broadcast'],
    ['cityimages', 'Картинки городов', 'page:cityimages'],
    ['searchstats', 'Аналитика запросов', 'page:searchstats'],
    ['niches', 'Ниши', 'page:niches'],
    ['margin', 'Калькулятор маржи', 'page:margin'],
    ['ads', 'Реклама', 'page:ads'],
    ['settings', 'Настройки', 'page:settings'],
  ];

  let cfg = null;
  let ozCabs = []; // кабинеты Ozon с сервера: [{ id, name, main }]
  const LIVE_TABS = [['summary', 'Сводка'], ['orders', 'Заказы'], ['products', 'Товары'], ['finance', 'Финансы'], ['reviews', 'Отзывы']];
  let current = 'home';
  let cab = null;
  let skipHome = false; // переход сразу на другую вкладку My Market — главную не грузим

  // Адрес раздела: новый раздел — новая запись в истории, чтобы «Назад» в браузере вернуло на прежний.
  let fromHistory = false;
  function setHash(h) {
    if (location.hash === '#' + h) return;
    try { history[fromHistory ? 'replaceState' : 'pushState'](null, '', '#' + h); } catch { /* ignore */ }
  }
  // Страницу открываем мы, поэтому и адрес ставим сами (showPage его не трогает).
  function openPage(id) {
    window.__mmShellNav = true;
    try { showPage(id); } finally { window.__mmShellNav = false; }
  }

  function go(key, target) {
    const [kind, id] = target.split(':');
    current = key;
    if (cab) closeCab(true);
    if (kind === 'mm') {
      // Загрузчик страницы My Market сам берётся за главную — пропускаем, вкладку (и главную) включаем явно.
      skipHome = true;
      try { openPage('mymarket'); } finally { skipHome = false; }
      switchMyMarketTab(id);
      setHash('mm-' + id);
    } else {
      openPage(id);
      setHash(id);
    }
    renderNav();
    window.scrollTo(0, 0);
  }

  function renderNav() {
    const nav = document.getElementById('mmNav'); if (!nav) return;
    const inMore = MORE.some(([k]) => k === current);
    const prodOn = current === 'products' || ['upload', 'catalog', 'i18n'].includes(current);
    nav.innerHTML = NAV.map(([k, label]) => (k === 'products'
      ? `<span class="mmmore"><button data-prodmenu class="${prodOn ? 'on' : ''}">${esc(label)} ⌄</button>
           <span class="mmmenu" id="mmProdMenu" hidden>${PRODUCTS_SUB.map(([sk, sl]) => `<button data-nav="${sk}">${esc(sl)}</button>`).join('')}</span></span>`
      : `<button data-nav="${k}" class="${k === current ? 'on' : ''}">${esc(label)}</button>`)).join('')
      + `<span class="mmmore"><button data-more class="${inMore ? 'on' : ''}">${inMore ? esc(MORE.find(([k]) => k === current)[1]) : 'Ещё'} ⌄</button>
         <span class="mmmenu" id="mmMoreMenu" hidden>${MORE.map(([k, label]) => `<button data-nav="${k}">${esc(label)}</button>`).join('')}</span></span>`;
  }

  // ------------------------------------------------------------ кабинеты
  function enabledCabs() { return ['OZON', 'WB', 'KASPI', 'TEEZ'].filter((m) => (cfg.marketplaces || []).includes(m)); }

  function renderCabMenu() {
    const menu = document.getElementById('mmCabMenu'); if (!menu) return;
    const rows = cabKeys().map((key) => {
      const c = cabInfo(key);
      return `<button class="mmcab__row" data-cab="${esc(key)}"><span class="mmcab__ic" style="background:${c.color}">${c.letter}</span><span class="mmcab__txt"><b>${esc(c.name)}</b><small>${esc(c.sub)}</small></span>${cab === key ? '<span class="mmcab__ok">✓</span>' : '<span class="mmcab__ch">›</span>'}</button>`;
    }).join('');
    const friend = cfg.friendOzon
      ? `<a class="mmcab__row" href="${esc(cfg.friendOzon.url)}/" target="_blank" rel="noopener"><span class="mmcab__ic" style="background:#7A8CA5">O</span><span class="mmcab__txt"><b>${esc(cfg.friendOzon.label)}</b><small>отдельный кабинет · откроется в новой вкладке</small></span><span class="mmcab__ch">↗</span></a>`
      : '';
    menu.innerHTML = `
      <div class="mmcab__row mmcab__me"><span class="mmcab__ic" style="background:#5BA332">MM</span><span class="mmcab__txt"><b>My Market</b><small>ваша админка · приложение</small></span>${cab ? '' : '<span class="mmcab__ok">✓</span>'}</div>
      <div class="mmcab__label">Кабинеты маркетплейсов — откроются шторкой</div>${rows}${friend}`;
  }

  // Ключ кабинета: KASPI / WB / TEEZ / OZON (магазин из «Настроек») или OZON:<Client-Id> (кабинет Ozon
  // «живыми данными»). Если кабинетов Ozon с сервера несколько — каждый отдельной строкой.
  function cabKeys() {
    const keys = [];
    for (const m of enabledCabs()) {
      if (m === 'OZON' && ozCabs.length) ozCabs.forEach((o) => keys.push(o.main ? 'OZON' : 'OZON:' + o.id));
      else keys.push(m);
    }
    return keys;
  }
  function cabInfo(key) {
    if (key === 'OZON' || key.startsWith('OZON:')) {
      const id = key.split(':')[1];
      const o = ozCabs.find((x) => (id ? x.id === id : x.main));
      const label = o ? (o.name || `Client-Id ${o.id}`) : '';
      if (!id) return { ...CABS.OZON, name: label ? `Ozon · ${label}` : 'Ozon', short: label || 'Ozon', sub: 'полный учёт · магазин из «Настроек»' };
      return { ...CABS.OZON, color: '#4F7FE8', name: `Ozon · ${label}`, short: label, sub: 'данные прямо из Ozon', live: true, id, tabs: LIVE_TABS.map(([t, l]) => ['ozcab:' + t, l]) };
    }
    return { ...CABS[key], short: CABS[key]?.name };
  }

  function openCab(key) {
    const c = cabInfo(key); if (!c || !c.tabs) return;
    cab = key;
    document.body.classList.add('mm-cab');
    document.body.dataset.mmcab = c.live ? 'OZLIVE' : key;
    document.body.style.setProperty('--cabc', c.color);
    pickMp(c.live ? '' : key);
    const first = c.tabs[0][0];
    renderCabHead(first);
    if (c.live) { window.__mmOzCab = { id: c.id, tab: 'summary' }; openPage('ozcab'); } else openPage(first);
    setHash('cab-' + key.replace(':', '-'));
    document.querySelector('.main').scrollTop = 0;
    renderCabMenu();
    updateCabBtn();
  }

  function cabTab(page) {
    renderCabHead(page);
    if (page.startsWith('ozcab:')) { window.__mmOzCab = { id: cabInfo(cab).id, tab: page.slice(6) }; openPage('ozcab'); }
    else openPage(page);
    setHash(`cab-${cab.replace(':', '-')}-${page.replace('ozcab:', '')}`);
    document.querySelector('.main').scrollTop = 0;
  }

  function closeCab(silent) {
    cab = null;
    document.body.classList.remove('mm-cab');
    delete document.body.dataset.mmcab;
    pickMp('');
    renderCabMenu();
    updateCabBtn();
    if (!silent) go(current, ([...NAV, ...MORE].find(([k]) => k === current) || NAV[0])[2]);
  }

  // Площадка в фильтре — как будто нажали её кнопку сверху (сбрасывает страницу товаров и выбор).
  function pickMp(mp) {
    const btn = document.querySelector(`.mp-filter__btn[data-mp="${mp}"]`);
    if (btn) { skipHome = true; try { btn.click(); } finally { skipHome = false; } }
    else state.marketplace = mp;
  }

  function renderCabHead(page) {
    const head = document.getElementById('mmCabHead'); if (!head || !cab) return;
    const c = cabInfo(cab);
    const others = cabKeys().filter((m) => m !== cab);
    head.innerHTML = `
      <div class="mmcabhead__row">
        <span class="mmcab__ic" style="background:${c.color};width:38px;height:38px;font-size:16px">${c.letter}</span>
        <div style="min-width:0"><div class="mmcabhead__name">${esc(c.name)}</div><div class="mmcabhead__sub">${esc(c.sub)} · My Market остаётся под шторкой</div></div>
        <div class="mmcabhead__acts">
          ${others.map((m) => `<button class="mmchip" data-cab="${esc(m)}"><i style="background:${cabInfo(m).color}"></i>${esc(cabInfo(m).short)}</button>`).join('')}
          <button class="mmx" data-cabclose aria-label="Закрыть кабинет">✕</button>
        </div>
      </div>
      <nav class="mmcabhead__tabs">${c.tabs.map(([p, label]) => `<button data-cabtab="${p}" class="${p === page ? 'on' : ''}">${esc(label)}</button>`).join('')}</nav>`;
  }

  function updateCabBtn() {
    const b = document.getElementById('mmCabBtn'); if (!b) return;
    b.innerHTML = `${cab ? esc(cabInfo(cab).name) : 'My Market'} <span aria-hidden="true">⌄</span>`;
  }

  // ------------------------------------------------------------ главная как в Ozon
  async function renderOzHome() {
    const tab = document.getElementById('mymarketHomeTab'); if (!tab) return;
    if (!document.getElementById('ozHome')) {
      const wrap = document.createElement('div');
      wrap.id = 'ozHome';
      wrap.innerHTML = `
        <div class="ozgrid">
          <div class="ozmain" id="ozMain"><div class="ozcard"><div class="ozcard__h">Заказы в приложении</div><div id="ozChartSlot"></div></div></div>
          <aside class="ozside"><div class="ozcard" id="ozTasks"><div class="ozcard__h">Задачи</div><div class="ozmuted">Загружаем…</div></div>
            <div class="ozcard ozcard--blue"><b>Товары с телефона</b><div class="ozmuted" style="margin:6px 0 10px">Сотрудники добавляют товары My Market по ссылке <b>${esc(location.host)}/seller/</b> — вход по коду из WhatsApp.</div><button class="ozbtn" data-nav="staff">Сотрудники</button></div></aside>
        </div>
        <div id="ozSections"></div>`;
      tab.prepend(wrap);
      // Прежние KPI и график — внутрь новой карточки (те же элементы, их рисует loadMyMarketHome).
      const kpis = document.getElementById('mymarketKpis');
      const chart = document.getElementById('mymarketChart');
      const slot = document.getElementById('ozChartSlot');
      if (kpis) document.getElementById('ozMain').prepend(kpis);
      if (chart) { const oldPanel = chart.closest('.panel'); slot.appendChild(chart); oldPanel?.remove(); }
    }

    const safe = (p) => p.catch(() => null);
    const [dash, questions, staff, couriers, returns, changes] = await Promise.all([
      safe(api('/shop-admin/dashboard')),
      safe(api('/shop-admin/questions?status=unanswered')),
      safe(api('/staff-admin')),
      safe(api('/shop-admin/courier-applications')),
      safe(api('/shop-admin/returns')),
      safe(api('/shop-admin/profile-changes')),
    ]);
    const n = (v) => (v == null ? '—' : fmtN(v));
    const qCount = Array.isArray(questions) ? questions.length : null;
    const reviewCount = staff ? staff.review.length : null;
    const courierApps = Array.isArray(couriers) ? couriers.filter((a) => a.status === 'pending').length : null;
    const returnsPending = Array.isArray(returns) ? returns.filter((r) => r.status === 'pending').length : null;

    const tasks = [
      ['Ждут сборки', dash?.awaitingAssembly, 'orders'],
      ['Вопросы без ответа', qCount, 'reviews'],
      ['Товары на проверке', reviewCount, 'staff'],
      ['Заявки курьеров', courierApps, 'couriers'],
      ['Меняют реквизиты и данные', Array.isArray(changes) ? changes.length : null, 'couriers'],
      ['Возвраты ждут решения', returnsPending, 'returns'],
    ];
    const active = tasks.filter(([, v]) => v);
    document.getElementById('ozTasks').innerHTML = `<div class="ozcard__h">Задачи</div>` + (active.length
      ? active.map(([l, v, k]) => `<button class="oztask" data-nav="${k}"><span>${esc(l)}</span><b>${n(v)}</b></button>`).join('')
      : '<div class="ozmuted">Всё сделано 👍</div>');

    const card = (title, sub, rows, nav) => `<button class="ozbox" data-nav="${nav}"><div class="ozbox__h">${esc(title)} <span>${esc(sub)}</span></div>${rows.map(([k, v]) => `<div class="ozrow"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}</button>`;
    const section = (title, tip, action, nav, cards) => `<section class="ozsec"><div class="ozsec__h">${esc(title)}</div>
      ${tip ? `<div class="ozrec"><span>📌 <b>Рекомендуем</b> ${esc(tip)}</span><button class="ozbtn ozbtn--soft" data-nav="${nav}">${esc(action)}</button></div>` : ''}
      <div class="ozsec__cards">${cards.join('')}</div></section>`;

    document.getElementById('ozSections').innerHTML = [
      section('Логистика', dash?.awaitingAssembly ? 'соберите заказы — курьер заберёт сегодня' : '', 'Собрать заказы', 'orders', [
        card('Заказы', 'всего', [['Ждут сборки', n(dash?.awaitingAssembly)], ['В доставке', n(dash?.inDelivery)], ['Доставлены', n(dash?.delivered)]], 'orders'),
        card('Возвраты', '', [['Ждут решения', n(returnsPending)], ['Отменены', n(dash?.cancelled)]], 'returns'),
        card('Курьеры', '', [['Заявки на проверке', n(courierApps)]], 'couriers'),
      ]),
      section('Коммуникации и качество', qCount ? 'ответьте на вопросы — это поднимает продажи' : '', 'Ответить', 'reviews', [
        card('Вопросы о товарах', '', [['Без ответа', n(qCount)]], 'reviews'),
        card('Сотрудники', 'товары с телефона', [['На проверке', n(reviewCount)], ['Сотрудников', n(staff?.staff?.length)]], 'staff'),
        card('Каталог', '', [['Переводы на 8 языков', '→']], 'i18n'),
      ]),
      section('Продвижение', '', '', '', [
        card('Витрины брендов', 'под баннером', [['Открыть витрины', '→']], 'showcases'),
        card('Цены и акции', '', [['Скидки и акции', '→']], 'prices'),
        card('Подписка «Вау»', '', [['Участники и товары', '→']], 'wow'),
      ]),
    ].join('');
  }

  // ------------------------------------------------------------ сборка
  function build() {
    document.body.classList.add('mm-shell');
    const top = document.createElement('header');
    top.className = 'mmtop';
    top.innerHTML = `
      <div class="mmtop__row">
        <button class="mmtop__logo" data-nav="home" aria-label="Главная My Market"><b>MY MARKET</b><span>Seller</span></button>
        <div class="mmtop__right">
          <div class="mmcab"><button id="mmCabBtn" class="mmcab__btn" aria-haspopup="true">My Market ⌄</button><div class="mmcab__menu" id="mmCabMenu" hidden></div></div>
          <button class="mmtop__help mmtop__wa" data-nav="wachat" title="Переписка с клиентами в WhatsApp">💬 WhatsApp<span id="mmWaBadge" hidden></span></button>
          <a class="mmtop__help" href="/seller/" target="_blank" rel="noopener" title="Телефонная админка для сотрудников">📱 Для телефона</a>
        </div>
      </div>
      <nav class="mmtop__nav" id="mmNav"></nav>`;
    document.body.prepend(top);

    const head = document.createElement('div');
    head.id = 'mmCabHead';
    document.querySelector('.main').prepend(head);
    // Страница кабинета Ozon «живыми данными» (public/ozonCabinet.js).
    const ozPage = document.createElement('section');
    ozPage.className = 'page';
    ozPage.id = 'page-ozcab';
    ozPage.hidden = true;
    ozPage.innerHTML = '<div id="ozcabRoot"></div>';
    document.querySelector('.pages').appendChild(ozPage);
    PAGE_LOADERS.ozcab = () => window.loadOzCabPage?.();

    const backdrop = document.createElement('div');
    backdrop.id = 'mmCabBackdrop';
    document.body.appendChild(backdrop);

    // Главная My Market рисуется по-новому, прежняя функция рисует свои KPI и график внутри.
    if (typeof window.loadMyMarketHome === 'function') {
      const orig = window.loadMyMarketHome;
      window.loadMyMarketHome = async function () {
        if (skipHome) return;
        await renderOzHome().catch((e) => console.warn('Главная:', e));
        return orig.apply(this, arguments);
      };
    }

    document.addEventListener('click', (e) => {
      const t = e.target;
      const nav = t.closest('[data-nav]');
      const cabMenu = document.getElementById('mmCabMenu');
      const more = document.getElementById('mmMoreMenu');
      if (t.closest('#mmCabBtn')) { cabMenu.hidden = !cabMenu.hidden; renderCabMenu(); return; }
      if (t.closest('[data-more]')) { more.hidden = !more.hidden; const pm = document.getElementById('mmProdMenu'); if (pm) pm.hidden = true; return; }
      if (t.closest('[data-prodmenu]')) { const pm = document.getElementById('mmProdMenu'); if (pm) pm.hidden = !pm.hidden; if (more) more.hidden = true; return; }
      const cabBtn = t.closest('[data-cab]');
      if (cabBtn) { cabMenu.hidden = true; openCab(cabBtn.dataset.cab); return; }
      if (t.closest('[data-cabclose]') || t.id === 'mmCabBackdrop') { closeCab(false); return; }
      const ct = t.closest('[data-cabtab]');
      if (ct) { cabTab(ct.dataset.cabtab); return; }
      if (nav) {
        const k = nav.dataset.nav;
        const item = [...NAV, ...MORE].find(([key]) => key === k);
        if (item) { if (cabMenu) cabMenu.hidden = true; if (more) more.hidden = true; go(k, item[2]); return; }
      }
      if (cabMenu && !t.closest('.mmcab')) cabMenu.hidden = true;
      if (more && !t.closest('.mmmore')) more.hidden = true;
      const pm = document.getElementById('mmProdMenu');
      if (pm && !t.closest('.mmmore')) pm.hidden = true;
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cab) closeCab(false); });

    renderNav();
    updateCabBtn();

    openFromHash(startHash);
    window.addEventListener('popstate', () => {
      fromHistory = true;
      try { openFromHash(location.hash.replace('#', '')); } finally { fromHistory = false; }
    });
  }

  function openFromHash(hash) {
    // Куда открыть: #mm-orders, #staff, #cab-OZON, #cab-OZON-orders; пусто или «overview» — главная My Market.
    const m = /^cab-(OZON|WB|KASPI|TEEZ)(?:-(\d+))?(?:-(\w+))?$/.exec(hash);
    const key = m ? (m[2] ? `${m[1]}:${m[2]}` : m[1]) : null;
    if (key && cabKeys().includes(key)) {
      openCab(key);
      const c = cabInfo(key);
      const want = m[3] ? (c.live ? 'ozcab:' + m[3] : m[3]) : null;
      if (want && c.tabs.some(([p]) => p === want) && want !== c.tabs[0][0]) cabTab(want);
      return;
    }
    const mm = /^mm-(\w+)$/.exec(hash);
    const all = [...NAV, ...MORE];
    if (mm) { const it = all.find(([, , t]) => t === 'mm:' + mm[1]); if (it) return go(it[0], it[2]); }
    const pg = all.find(([, , t]) => t === 'page:' + hash);
    if (pg) return go(pg[0], pg[2]);
    go('home', 'mm:home');
  }

  // Заставка из index.html (html.mm-boot) прячет прежний каркас, пока новый вид не собран.
  const endBoot = () => document.documentElement.classList.remove('mm-boot');
  const rememberOldView = (on) => { try { if (on) localStorage.setItem('mmOldView', '1'); else localStorage.removeItem('mmOldView'); } catch { /* хранилище закрыто */ } };

  (async function start() {
    clearTimeout(window.__mmBootTimer); // дальше заставку снимаем сами: окно входа может висеть долго
    try {
      // Кабинеты Ozon спрашиваем сразу, не дожидаясь настроек, — открывается быстрее.
      const cabs = api('/ozon-cabinets').then((r) => r.cabinets || [], () => []);
      try { cfg = await api('/app-config'); } catch { return; }
      if (!cfg) return;
      rememberOldView(cfg.shop === false);
      if (cfg.shop === false) return; // копия «только площадки» — старый вид
      if ((cfg.marketplaces || []).includes('OZON')) ozCabs = await cabs;
      build();
    } finally {
      endBoot();
    }
  })();
})();
