// Площадки, включённые на этом сервере (см. applyAppConfig и /api/app-config).
let ENABLED_MPS = ['KASPI', 'OZON', 'WB', 'TEEZ'];
function mpEnabled(mp) { return ENABLED_MPS.includes(String(mp).toUpperCase()); }

const state = {
  marketplace: '',
  from: null,
  to: null,
  groupBy: 'day',
  chart: null,
  currentPage: 'overview',
  loadedPages: new Set(),
};

const fmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const fmtMoney = (n) => fmt.format(Math.round(n || 0)) + ' ₸';
const fmtPct = (n) => (n || 0).toFixed(1) + '%';
const mpLabel = (mp) => (mp === 'KASPI' ? 'Kaspi' : mp === 'OZON' ? 'Ozon' : mp === 'TEEZ' ? 'Tez Market' : 'WB');

/** Точная дата и время заказа — явно в часовом поясе Алматы (не в часовом
 *  поясе браузера пользователя), чтобы всегда совпадало с тем, что видно
 *  в Kaspi Pay/кабинете, независимо от того, где физически открыт браузер. */
function fmtOrderDateTime(isoDate) {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Asia/Almaty',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  }).format(new Date(isoDate));
}

// ВАЖНО: "сегодня"/"N дней назад" всегда считаются по часовому поясу
// Алматы (UTC+5) — явно через Intl API, а не через toISOString() (UTC) или
// локальное время браузера (может отличаться от Алматы). Раньше здесь
// стоял d.toISOString().slice(0,10) — с полуночи до ~5 утра по Алматы это
// возвращало ВЧЕРАШНЮЮ дату вместо сегодняшней (UTC ещё не перевалил за
// полночь), из-за чего "сегодня" в Обзоре могло не совпадать с тем, что
// реально видно в Kaspi Pay.
function todayISO(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Календарная дата "N дней назад" от сегодняшнего дня по Алматы. Считаем
 *  через UTC-арифметику над самой строкой даты (не через локальное время
 *  браузера) — так результат не зависит от часового пояса устройства
 *  пользователя и не может "съехать" на день туда-сюда у полуночи. */
function almatyDateDaysAgo(days, fromDate = new Date()) {
  const todayStr = todayISO(fromDate);
  const [y, m, day] = todayStr.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, day));
  utcDate.setUTCDate(utcDate.getUTCDate() - days);
  return utcDate.toISOString().slice(0, 10);
}

function initDateRange() {
  const toStr = todayISO();
  const fromStr = almatyDateDaysAgo(30);
  document.getElementById('dateTo').value = toStr;
  document.getElementById('dateFrom').value = fromStr;
  state.from = fromStr;
  state.to = toStr;
}

async function api(path, opts = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  if (!res.ok) {
    let detail = '';
    let body = null;
    try {
      body = await res.clone().json();
      detail = body?.error ? ` — ${typeof body.error === 'string' ? body.error : JSON.stringify(body.error)}` : '';
      if (body?.details) detail += ` (${body.details})`;
    } catch {
      // тело не JSON — молча пропускаем, оставим базовое сообщение
    }
    const err = new Error(`API error ${res.status}: ${path}${detail}`);
    // Дополнительно к сообщению — status и разобранное тело, для мест, которым
    // нужно само содержимое ответа (например, 409 со списком конфликтов), а
    // не только текст. Старым обработчикам (err.message) ничего не меняет.
    err.status = res.status;
    err.body = body;
    throw err;
  }
  if (res.status === 204) return null;
  return res.json();
}

function qs(params) {
  const p = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') p.set(k, v); });
  return p.toString();
}

// =====================================================================
// Роутинг между страницами (боковое меню)
// =====================================================================
const PAGE_LOADERS = {
  overview: loadOverviewPage,
  orders: loadOrdersPage,
  ozonfbo: loadOzonPage,
  products: loadProductsPage,
  finance: loadFinancePage,
  reviews: loadReviewsPage,
  mymarket: loadMyMarketPage,
  margin: loadMarginPage,
  niches: loadNichesPage,
  searchstats: loadSearchStatsPage,
  ads: loadAdsPage,
  demping: loadDempingPage,
  oztransfer: () => window.loadOzonTransferPage?.(),
  staff: () => window.loadStaffPage?.(),
  notifications: loadNotificationsPage,
  broadcast: loadBroadcastPage,
  cityimages: loadCityImagesPage,
  settings: loadSettingsPage,
  yard: loadYardPage,
};

function showPage(pageName) {
  if (!PAGE_LOADERS[pageName]) pageName = 'overview';
  state.currentPage = pageName;

  document.querySelectorAll('.page').forEach((el) => {
    el.classList.remove('is-active');
    el.hidden = true;
  });
  const target = document.getElementById(`page-${pageName}`);
  if (target) { target.classList.add('is-active'); target.hidden = false; }

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.page === pageName);
  });

  // В новом виде адресом страницы управляет shell.js (там же — кнопка «Назад» браузера).
  if (!window.__mmShellNav) window.location.hash = pageName;

  // Всегда перезагружаем данные страницы при переходе — так фильтры
  // (даты/площадка) наверху всегда отражаются актуально.
  Promise.resolve(PAGE_LOADERS[pageName]()).catch((err) => {
    console.error(`Ошибка загрузки страницы "${pageName}":`, err);
  });
  state.loadedPages.add(pageName);
}

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => showPage(btn.dataset.page));
});

// =====================================================================
// Waterfall (сигнатурный визуальный элемент — раздел «Финансы»)
// =====================================================================
function renderWaterfall(summary) {
  const el = document.getElementById('waterfall');
  if (!el) return;

  // Три карточки — "Прибыль до налога" / "Налог" / "К выводу" — из тех же
  // данных сводки, что и воронка, так что расхождений между ними быть не может.
  const payout = summary.payout ?? summary.netProfit ?? 0;
  const profitBeforeTax = summary.netProfit || 0;
  const taxAmount = summary.taxAmount || 0;

  const profitBeforeTaxEl = document.getElementById('profitBeforeTaxValue');
  if (profitBeforeTaxEl) {
    profitBeforeTaxEl.textContent = fmtMoney(profitBeforeTax);
    profitBeforeTaxEl.style.color = profitBeforeTax >= 0 ? 'var(--text)' : 'var(--loss)';
  }
  const taxLabelEl = document.getElementById('taxCardLabel');
  if (taxLabelEl) taxLabelEl.textContent = `Налог ИП ${summary.taxRatePct ?? 4}%`;
  const taxValueEl = document.getElementById('taxAmountValue');
  if (taxValueEl) taxValueEl.textContent = fmtMoney(taxAmount);

  const cardValueEl = document.getElementById('netProfitCardValue');
  if (cardValueEl) {
    cardValueEl.textContent = fmtMoney(payout);
    cardValueEl.style.color = payout >= 0 ? 'var(--accent)' : 'var(--loss)';
    const card = document.getElementById('netProfitCard');
    card.style.background = payout >= 0
      ? 'linear-gradient(160deg, var(--accent-soft), var(--surface))'
      : 'linear-gradient(160deg, var(--loss-soft), var(--surface))';
    card.style.borderColor = payout >= 0 ? 'rgba(22,163,74,0.35)' : 'rgba(220,38,38,0.35)';
  }

  const revenue = summary.revenue || 0;
  const cogs = summary.cogs || 0;
  const fees = (summary.marketplaceCommission || 0) + (summary.logisticsCost || 0) + (summary.acquiringCost || 0) + (summary.otherFees || 0);
  const ads = (summary.adSpend || 0) + (summary.manualExpenses || 0);
  const tax = summary.taxAmount || 0;
  const finalPayout = summary.payout ?? (summary.netProfit || 0);

  const total = Math.max(revenue, 1);
  const seg = (val) => Math.max((Math.abs(val) / total) * 100, val === 0 ? 0 : 1.2);

  el.innerHTML = `
    <div class="wf-row">
      <div class="wf-seg wf-seg--revenue" style="flex: ${seg(revenue)}"></div>
      <div class="wf-seg wf-seg--cost" style="flex: ${seg(cogs)}"></div>
      <div class="wf-seg wf-seg--cost" style="flex: ${seg(fees)}"></div>
      <div class="wf-seg wf-seg--cost" style="flex: ${seg(ads)}"></div>
      <div class="wf-seg wf-seg--cost" style="flex: ${seg(tax)}"></div>
      <div class="wf-seg wf-seg--profit" style="flex: ${seg(Math.max(finalPayout,0))}"></div>
    </div>
    <div class="wf-labels">
      <span>Выручка ${fmtMoney(revenue)}</span>
      <span>К выводу ${fmtMoney(finalPayout)}</span>
    </div>
    <div class="wf-legend">
      <div class="wf-legend__item"><span class="wf-legend__swatch" style="background:var(--bg);border:1px solid var(--border)"></span>Выручка</div>
      <div class="wf-legend__item"><span class="wf-legend__swatch" style="background:var(--loss)"></span>Себестоимость ${fmtMoney(cogs)}</div>
      <div class="wf-legend__item"><span class="wf-legend__swatch" style="background:var(--loss)"></span>Комиссии/логистика ${fmtMoney(fees)}</div>
      <div class="wf-legend__item"><span class="wf-legend__swatch" style="background:var(--loss)"></span>Реклама и прочее ${fmtMoney(ads)}</div>
      <div class="wf-legend__item"><span class="wf-legend__swatch" style="background:var(--loss)"></span>Налог ИП ${fmtMoney(tax)}</div>
      <div class="wf-legend__item"><span class="wf-legend__swatch" style="background:var(--accent)"></span>К выводу</div>
    </div>
  `;
}

function kpiCardsHtml(items) {
  return items.map((i) => `
    <div class="kpi-card ${i.accent ? 'kpi-card--accent' : ''}">
      <div class="kpi-card__label">${i.label}</div>
      <div class="kpi-card__value ${i.cls || ''}">${i.value}</div>
    </div>
  `).join('');
}

async function fetchSummary() {
  const summaryResp = await api(`/analytics/summary?${qs({ from: state.from, to: state.to, marketplace: state.marketplace })}`);
  return state.marketplace ? summaryResp : summaryResp.total;
}

// =====================================================================
// ОБЗОР
// =====================================================================
async function loadOverviewPage() {
  const summary = await fetchSummary();

  document.getElementById('overviewKpis').innerHTML = kpiCardsHtml([
    { label: 'Выручка', value: fmtMoney(summary.revenue) },
    { label: 'Прибыль до налога', value: fmtMoney(summary.netProfit), cls: summary.netProfit >= 0 ? 'pos' : 'neg' },
    { label: `Налог ИП ${summary.taxRatePct ?? 4}%`, value: fmtMoney(summary.taxAmount || 0), cls: 'neg' },
    { label: 'К выводу', value: fmtMoney(summary.payout ?? summary.netProfit), cls: (summary.payout ?? summary.netProfit) >= 0 ? 'pos' : 'neg', accent: true },
    { label: 'Маржа', value: fmtPct(summary.marginPct), cls: summary.marginPct >= 0 ? 'pos' : 'neg' },
    { label: 'Заказов', value: fmt.format(summary.ordersCount || 0) },
    { label: 'Средний чек', value: fmtMoney(summary.aov) },
    { label: 'Продано, шт', value: fmt.format(summary.itemsCount || 0) },
  ]);

  await Promise.all([loadTrend(), loadPopularProducts(), loadByCategory()]);
}

async function loadTrend() {
  const canvas = document.getElementById('trendChart');
  if (!canvas) return;

  // Chart.js подключается с CDN отдельным <script> тегом — если сеть
  // подвела именно в этот момент (или скрипт заблокирован расширением),
  // глобальная переменная Chart может быть не определена. Не даём этому
  // уронить всю остальную страницу (и тем более — маскироваться под
  // "ошибку синхронизации", если график перерисовывается сразу после неё).
  if (typeof Chart === 'undefined') {
    console.warn('Chart.js не загрузился — график динамики временно недоступен, остальная страница работает как обычно.');
    return;
  }

  const data = await api(`/analytics/timeseries?${qs({ from: state.from, to: state.to, marketplace: state.marketplace, groupBy: state.groupBy })}`);

  const labels = data.map((d) => d.date);
  const revenue = data.map((d) => d.revenue);
  const profit = data.map((d) => d.profit);

  if (state.chart) state.chart.destroy();
  state.chart = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { type: 'line', label: 'Выручка', data: revenue, borderColor: '#9AA1AC', backgroundColor: 'transparent', tension: 0.3, pointRadius: 0, borderWidth: 1.5 },
        { type: 'bar', label: 'Прибыль', data: profit, backgroundColor: profit.map((p) => (p >= 0 ? 'rgba(22,163,74,0.65)' : 'rgba(220,38,38,0.6)')), borderRadius: 3, maxBarThickness: 28 },
      ],
    },
    options: {
      responsive: true,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: '#6B7280', font: { family: 'Inter', size: 11 } } } },
      scales: {
        x: { ticks: { color: '#9AA1AC', font: { family: 'IBM Plex Mono', size: 10 } }, grid: { color: '#EEF0F3' } },
        y: { ticks: { color: '#9AA1AC', font: { family: 'IBM Plex Mono', size: 10 } }, grid: { color: '#EEF0F3' } },
      },
    },
  });
}

async function loadPopularProducts() {
  // getByProduct на бэкенде уже отсортирован по прибыли (по убыванию) —
  // здесь просто берём первые 8.
  const data = await api(`/analytics/by-product?${qs({ from: state.from, to: state.to, marketplace: state.marketplace })}`);
  const tbody = document.querySelector('#popularProductsTable tbody');
  const top = data.slice(0, 8);
  if (!top.length) {
    tbody.innerHTML = `<tr><td colspan="4" style="color:var(--text-faint)">Продаж пока нет</td></tr>`;
    return;
  }
  tbody.innerHTML = top.map((p) => `
    <tr>
      <td class="name-cell">${p.name}</td>
      <td class="num">${fmt.format(p.quantity)}</td>
      <td class="num">${fmtMoney(p.revenue)}</td>
      <td class="num ${p.profit >= 0 ? 'pos' : 'neg'}">${fmtMoney(p.profit)}</td>
    </tr>
  `).join('');
}

async function loadByCategory() {
  const data = await api(`/analytics/by-category?${qs({ from: state.from, to: state.to, marketplace: state.marketplace })}`);
  const tbody = document.querySelector('#byCategoryTable tbody');
  if (!data.length) {
    tbody.innerHTML = `<tr><td colspan="3" style="color:var(--text-faint)">Продаж пока нет</td></tr>`;
    return;
  }
  tbody.innerHTML = data.map((c) => `
    <tr>
      <td class="name-cell">${c.category}</td>
      <td class="num">${fmt.format(c.quantity)}</td>
      <td class="num">${fmtMoney(c.revenue)}</td>
    </tr>
  `).join('');
}

// =====================================================================
// ЗАКАЗЫ
// =====================================================================
let ordersFiltersWired = false;
let selectedOrderIds = new Set();

function wireOrdersFiltersOnce() {
  if (ordersFiltersWired) return;
  ordersFiltersWired = true;

  document.querySelectorAll('#ordersFilters input, #ordersFilters select').forEach((el) => {
    const evt = el.tagName === 'SELECT' ? 'change' : 'input';
    let debounceTimer;
    el.addEventListener(evt, () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(loadOrders, 300);
    });
  });

  document.getElementById('statusTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#statusTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    selectedOrderIds.clear();
    loadOrders();
  });

  document.getElementById('ordersSelectAll').addEventListener('change', (e) => {
    document.querySelectorAll('#ordersTable tbody input[type="checkbox"][data-order-id]').forEach((cb) => {
      cb.checked = e.target.checked;
      if (e.target.checked) selectedOrderIds.add(cb.dataset.orderId);
      else selectedOrderIds.delete(cb.dataset.orderId);
    });
    updateOrdersSelectedCount();
  });

  document.getElementById('bulkWaybillBtn').addEventListener('click', async () => {
    if (!selectedOrderIds.size) { alert('Сначала выбери заказы (чекбоксы слева от номера)'); return; }
    if (!confirm(`Сформировать накладные для ${selectedOrderIds.size} заказ(ов)? Заявки уйдут в кабинет Kaspi.`)) return;
    const btn = document.getElementById('bulkWaybillBtn');
    btn.textContent = '…'; btn.disabled = true;
    try {
      const res = await api('/orders/bulk-waybill', { method: 'POST', body: JSON.stringify({ ids: Array.from(selectedOrderIds) }) });
      alert(`Готово: успешно ${res.succeeded}, с ошибкой ${res.failed}.` + (res.failed ? '\n' + res.results.filter((r) => !r.ok).map((r) => r.error).join('\n') : ''));
      selectedOrderIds.clear();
      await loadOrders();
    } catch (err) {
      alert('Ошибка: ' + err.message);
    } finally {
      btn.textContent = '📄 Сформировать накладные'; btn.disabled = false;
    }
  });

  document.getElementById('printWaybillsBtn').addEventListener('click', () => {
    if (!selectedOrderIds.size) { alert('Сначала выбери заказы (чекбоксы слева от номера)'); return; }
    window.open(`/api/orders/print/waybills?ids=${Array.from(selectedOrderIds).join(',')}`, '_blank');
  });
}

function updateOrdersSelectedCount() {
  document.getElementById('ordersSelectedCount').textContent = `Выбрано: ${selectedOrderIds.size}`;
}

async function loadOrdersPage() {
  wireOrdersFiltersOnce();
  await loadOrdersMeta();
  await loadOrders();
}

async function loadOrdersMeta() {
  const meta = await api('/orders/meta');
  const citySelect = document.querySelector('#ordersFilters select[name="city"]');
  const deliverySelect = document.querySelector('#ordersFilters select[name="deliveryType"]');
  if (!citySelect.dataset.loaded) {
    meta.cities.forEach((c) => {
      const opt = document.createElement('option'); opt.value = c; opt.textContent = c;
      citySelect.appendChild(opt);
    });
    citySelect.dataset.loaded = '1';
  }
  if (!deliverySelect.dataset.loaded) {
    meta.deliveryTypes.forEach((d) => {
      const opt = document.createElement('option'); opt.value = d; opt.textContent = d;
      deliverySelect.appendChild(opt);
    });
    deliverySelect.dataset.loaded = '1';
  }
}

// Страница «Озон: FBO и возвраты»: две вкладки — FBO и Возвраты.
function ozActiveTab() {
  return document.querySelector('#ozTabs button.is-active')?.dataset.oztab || 'fbo';
}
async function loadOzonPage() {
  const tabs = document.getElementById('ozTabs');
  if (!tabs.dataset.bound) {
    tabs.dataset.bound = '1';
    tabs.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-oztab]');
      if (!btn) return;
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b === btn));
      loadOzonPage();
    });
    document.getElementById('ozReturnsSchema').addEventListener('change', renderOzonReturns);
    document.getElementById('ozReturnsPickup').addEventListener('change', renderOzonReturns);
    document.getElementById('ozDelivScheme').addEventListener('change', () => loadOzonDeliveredPage());
    document.getElementById('ozDelivSearch').addEventListener('input', renderOzonDelivered);
  }
  const tab = ozActiveTab();
  document.getElementById('ozTabFbo').hidden = tab !== 'fbo';
  document.getElementById('ozTabReturns').hidden = tab !== 'returns';
  document.getElementById('ozTabDelivered').hidden = tab !== 'delivered';
  if (tab === 'returns') await loadOzonReturnsPage();
  else if (tab === 'delivered') await loadOzonDeliveredPage();
  else await loadOzonFboPage();
}

// ---------- Возвраты Озон ----------
let ozonReturnsCache = [];
const ozEsc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---- Возвраты к забору: склад возвратов Ozon в Алматы (Ельтай) — все возвраты, без периода ----
async function loadOzonReturnsPickup() {
  const box = document.getElementById('ozReturnsPickupBox');
  if (!box) return;
  box.innerHTML = '<div style="color:var(--text-faint);font-size:12.5px">Проверяю склад возвратов в Алматы…</div>';
  let d;
  try { d = await api('/ozon-returns/pickup'); } catch (err) {
    box.innerHTML = `<div style="color:var(--danger,#d33);font-size:12.5px">Не удалось проверить склад возвратов: ${ozEsc(err.message)}</div>`;
    return;
  }
  const fmtD = (v) => (v ? fmtOrderDateTime(v) : '—');
  // Ozon в блоке storage часто ничего не присылает (даты null, суммы 0) — тогда честно пишем,
  // сколько дней возврат уже лежит (от даты прибытия), а сроки — смотреть в кабинете Ozon.
  const storageText = (st, r, inTransit) => {
    const parts = [];
    const since = r.arrivedAt || r.statusChangedAt;
    if (!inTransit && since) {
      const days = Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 86400000));
      parts.push(`<div><b>Лежит ${days} ${wsPlural(days, 'день', 'дня', 'дней')}</b></div>`);
    }
    const price = (v) => (v && typeof v === 'object' ? Number(v.price) || 0 : Number(v) || 0);
    if (st && typeof st === 'object') {
      if (st.tariffication_start_date) parts.push(`<div>Платное хранение с: ${fmtOrderDateTime(st.tariffication_start_date)}</div>`);
      else if (st.tariffication_first_date) parts.push(`<div>Платное хранение с: ${fmtOrderDateTime(st.tariffication_first_date)}</div>`);
      if (price(st.sum)) parts.push(`<div>Начислено за хранение: ${fmtMoney(price(st.sum))}</div>`);
      if (st.utilization_forecast_date) parts.push(`<div style="color:var(--loss)">Утилизация: ${fmtOrderDateTime(st.utilization_forecast_date)}</div>`);
      if (price(st.utilization_sum)) parts.push(`<div>Стоимость утилизации: ${fmtMoney(price(st.utilization_sum))}</div>`);
    }
    if (!inTransit && !parts.some((x) => /Платное|Утилизация/.test(x))) parts.push('<div style="color:var(--text-faint)">Сроки хранения Ozon не прислал — проверьте в кабинете: Логистика → Возвраты</div>');
    return parts.join('');
  };
  const table = (rows, withTarget) => `<div class="table-wrap"><table class="table" style="font-size:12.5px"><thead><tr><th>Отправление</th><th>Товар</th><th>Артикул</th><th class="num">Кол-во</th><th>${withTarget ? 'Откуда едет' : 'Прибыл на склад'}</th><th>${withTarget ? 'Хранение' : 'Хранение и утилизация'}</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${ozEsc(r.postingNumber || r.orderNumber || '—')}</td><td>${ozEsc(r.productName || '—')}<div style="font-size:11px;color:var(--text-muted)">${ozEsc(r.status || '')}</div></td><td>${ozEsc(r.offerId || '—')}</td><td class="num">${r.quantity}</td><td>${withTarget ? `${ozEsc(r.placeName || '—')} → ${ozEsc(r.targetPlaceName)}` : fmtD(r.arrivedAt || r.statusChangedAt)}</td><td style="font-size:11.5px">${storageText(r.storage, r, withTarget)}</td></tr>`).join('')}
    </tbody></table></div>`;
  box.innerHTML = `
    <div style="border:1px solid #16a34a;border-radius:8px;padding:10px 12px;margin-bottom:10px">
      <b>✅ Готовы к забору в Ельтае (склад возвратов Ozon, Алматы): ${d.ready.length}</b>
      ${d.ready.length ? table(d.ready, false) : '<div style="color:var(--text-faint);font-size:12.5px">Сейчас на складе возвратов ваших товаров нет</div>'}
    </div>
    <div style="border:1px solid var(--border);border-radius:8px;padding:10px 12px">
      <b>🚚 Едут на склад возвратов в Алматы: ${d.coming.length}</b>
      ${d.coming.length ? table(d.coming, true) : '<div style="color:var(--text-faint);font-size:12.5px">Сейчас в пути нет</div>'}
    </div>
    <div style="font-size:11px;color:var(--text-faint);margin-top:4px">Это все возвраты Ozon без учёта периода сверху. Ниже — история возвратов за выбранный период.</div>`;
}

async function loadOzonReturnsPage() {
  loadOzonReturnsPickup();
  const tbody = document.querySelector('#ozReturnsTable tbody');
  const info = document.getElementById('ozReturnsInfo');
  tbody.innerHTML = '<tr><td colspan="8" style="color:var(--text-faint)">Загрузка…</td></tr>';
  try {
    const res = await api(`/ozon-returns?${qs({ from: state.from, to: state.to })}`);
    ozonReturnsCache = res.returns || [];
    info.textContent = `Возвратов за период: ${ozonReturnsCache.length}`;
  } catch (err) {
    ozonReturnsCache = [];
    info.textContent = '';
    tbody.innerHTML = `<tr><td colspan="8" style="color:var(--danger,#d33)">Не удалось загрузить возвраты Озон: ${ozEsc(err.message)}</td></tr>`;
    return;
  }
  renderOzonReturns();
  const search = document.getElementById('ozReturnsSearch');
  if (!search.dataset.bound) { search.dataset.bound = '1'; search.addEventListener('input', renderOzonReturns); }
}

// ---- Возвраты Озон: куда пришёл возврат и нужно ли его забрать ----
const OZ_PICKED_KEY = 'ozReturnsPicked';
function ozPickedSet() {
  try { return new Set(JSON.parse(localStorage.getItem(OZ_PICKED_KEY) || '[]')); } catch { return new Set(); }
}
function ozSetPicked(id, on) {
  const set = ozPickedSet();
  if (on) set.add(id); else set.delete(id);
  try { localStorage.setItem(OZ_PICKED_KEY, JSON.stringify(Array.from(set))); } catch { /* без сохранения отметка живёт до перезагрузки */ }
}
// Возврат идёт в Казахстан, если в названии/адресе места назначения есть Казахстан или казахстанский город.
function ozIsKz(r) {
  return /казахстан|алматы|астана|шымкент|караганд|kazakhstan/i.test(`${r.targetPlaceName || ''} ${r.targetPlaceAddress || ''}`);
}
// Доставлен ли возврат получателю: по тексту статуса Озона (выдан/вручён/доставлен/получен).
function ozIsDelivered(r) {
  return /выдан|вручен|доставлен|получен|забран/i.test(String(r.status || ''));
}
// Три шага пути возврата в Казахстан: 1) на складе Озона, 2) в пути в пункт назначения, 3) доставлен.
// Шаг определяется по тексту статуса Озона; если статус непонятен — показываем 1-й шаг и сам статус Озона.
function ozIsInTransit(r) {
  return /в пути|отправлен|передан|транзит|перевоз|следует/i.test(String(r.status || ''));
}
function ozStepper(r, step) {
  const target = `${ozEsc(r.targetPlaceName || '')}${r.targetPlaceAddress ? `, ${ozEsc(r.targetPlaceAddress)}` : ''}`;
  const from = ozEsc(r.placeName || 'склад Озона');
  const line = (n, text, extra) => {
    const done = n < step;
    const cur = n === step;
    const color = cur ? (n === 3 ? '#15803d' : '#b45309') : (done ? 'var(--text-muted)' : 'var(--text-faint)');
    const mark = done ? '✓' : cur ? (n === 3 ? '✅' : '●') : '○';
    return `<div style="color:${color};${cur ? 'font-weight:600' : ''}">${mark} ${text}${cur && extra ? `<div style="font-weight:400;font-size:11.5px">${extra}</div>` : ''}</div>`;
  };
  return line(1, 'На складе Озона', from) + line(2, 'Отправлен в Казахстан', target) + line(3, 'Доставлен — можно забирать', target);
}
function ozPickupState(r) {
  if (!ozIsKz(r)) return { key: 'ru', html: '<span style="color:var(--text-muted)">Остаётся у Озона (Россия)</span>' };
  if (ozPickedSet().has(r.id)) return { key: 'picked', html: '<span style="color:var(--text-muted)">✓ Забрал</span>' };
  if (ozIsDelivered(r)) return { key: 'ready', html: ozStepper(r, 3) };
  if (ozIsInTransit(r)) return { key: 'waiting', html: ozStepper(r, 2) };
  return { key: 'waiting', html: ozStepper(r, 1) };
}

function renderOzonReturns() {
  const tbody = document.querySelector('#ozReturnsTable tbody');
  const q = (document.getElementById('ozReturnsSearch').value || '').trim().toLowerCase();
  const schema = (document.getElementById('ozReturnsSchema').value || '').toLowerCase();
  const pickupFilter = document.getElementById('ozReturnsPickup').value;
  const rows = ozonReturnsCache.filter((r) => (!pickupFilter || ozPickupState(r).key === pickupFilter) && (!schema || String(r.schema || '').toLowerCase() === schema) && (!q || JSON.stringify([r.postingNumber, r.orderNumber, r.productName, r.offerId, r.reason, r.status, r.placeName, r.placeAddress, r.targetPlaceName, r.targetPlaceAddress]).toLowerCase().includes(q)));
  const reasons = new Map();
  for (const r of rows) reasons.set(r.reason || 'Причина не указана', (reasons.get(r.reason || 'Причина не указана') || 0) + (r.quantity || 1));
  document.getElementById('ozReturnsReasons').innerHTML = reasons.size
    ? 'Причины: ' + Array.from(reasons.entries()).sort((x, y) => y[1] - x[1]).map(([k, v]) => `<span class="mp-tag">${ozEsc(k)} — ${v}</span>`).join(' ')
    : '';
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="8" style="color:var(--text-faint)">Возвратов нет</td></tr>';
    return;
  }
  const place = (name, addr) => (name || addr)
    ? `<div>${ozEsc(name || '—')}</div>${addr ? `<div style="font-size:11.5px;color:var(--text-muted)">${ozEsc(addr)}</div>` : ''}`
    : '—';
  tbody.innerHTML = rows.map((r) => `
    <tr>
      <td>${r.statusChangedAt ? fmtOrderDateTime(r.statusChangedAt) : '—'}</td>
      <td>${ozEsc(r.postingNumber || r.orderNumber || '—')}<div style="font-size:11.5px;color:var(--text-muted)">${ozEsc(r.schema)}</div></td>
      <td>${ozEsc(r.productName || '—')}${r.offerId ? `<div style="font-size:11.5px;color:var(--text-muted)">${ozEsc(r.offerId)}</div>` : ''}</td>
      <td class="num">${r.quantity}</td>
      <td>${ozEsc(r.reason || '—')}</td>
      <td>${(() => { const st = ozPickupState(r); return `${st.html}<div style="font-size:11.5px;color:var(--text-muted)">Статус Озона: ${ozEsc(r.status || '—')}</div>${st.key === 'ready' || st.key === 'waiting' ? `<label style="font-size:12px"><input type="checkbox" data-oz-picked="${ozEsc(r.id)}" /> забрал</label>` : st.key === 'picked' ? `<label style="font-size:12px"><input type="checkbox" checked data-oz-picked="${ozEsc(r.id)}" /> забрал</label>` : ''}<details style="font-size:11px"><summary style="cursor:pointer;color:var(--text-faint)">данные Озона</summary><pre style="white-space:pre-wrap;max-width:320px">${ozEsc(JSON.stringify(r.raw, null, 1))}</pre></details>`; })()}</td>
      <td>${place(r.placeName, r.placeAddress)}</td>
      <td>${place(r.targetPlaceName, r.targetPlaceAddress)}</td>
    </tr>`).join('');
  tbody.querySelectorAll('input[data-oz-picked]').forEach((cb) => {
    cb.addEventListener('change', () => { ozSetPicked(cb.dataset.ozPicked, cb.checked); renderOzonReturns(); });
  });
  const kzReady = rows.filter((r) => ozPickupState(r).key === 'ready').length;
  document.getElementById('ozReturnsInfo').textContent = `Возвратов: ${rows.length}${kzReady ? ` · готовы к выдаче в Казахстане: ${kzReady}` : ''}`;
}

// ---------- FBO Озон ----------
async function loadOzonFboPage() {
  const setBody = (id, html) => { document.querySelector(`#${id} tbody`).innerHTML = html; };
  const err = (id, cols, e) => setBody(id, `<tr><td colspan="${cols}" style="color:var(--danger,#d33)">Не удалось загрузить: ${ozEsc(e)}</td></tr>`);
  const empty = (id, cols) => setBody(id, `<tr><td colspan="${cols}" style="color:var(--text-faint)">Нет данных</td></tr>`);
  document.getElementById('ozFboWarehouses').innerHTML = '<div style="color:var(--text-faint)">Загрузка…</div>';
  setBody('ozFboSoldTable', '<tr><td colspan="4" style="color:var(--text-faint)">Загрузка…</td></tr>');
  let res;
  try { res = await api(`/ozon-fbo?${qs({ from: state.from, to: state.to })}`); }
  catch (e) { document.getElementById('ozFboWarehouses').innerHTML = `<div style="color:var(--danger,#d33)">Не удалось загрузить: ${ozEsc(e.message)}</div>`; err('ozFboSoldTable', 4, e.message); return; }

  const stocks = res.stocks.rows;
  const wh = document.getElementById('ozFboWarehouses');
  if (res.stocks.error) wh.innerHTML = `<div style="color:var(--danger,#d33)">Не удалось загрузить остатки: ${ozEsc(res.stocks.error)}</div>`;
  else if (!stocks.length) wh.innerHTML = '<div style="color:var(--text-faint)">Нет данных</div>';
  else {
    // Группировка по складу (в названии склада Ozon обычно есть город, напр. «ЕКАТЕРИНБУРГ_РФЦ»).
    const byWh = new Map();
    for (const r of stocks) {
      const k = r.warehouse || 'Склад не указан';
      if (!byWh.has(k)) byWh.set(k, []);
      byWh.get(k).push(r);
    }
    const groups = Array.from(byWh.entries()).map(([name, rows]) => ({
      name, rows: rows.sort((x, y) => y.free - x.free),
      free: rows.reduce((s2, r) => s2 + r.free, 0),
      reserved: rows.reduce((s2, r) => s2 + r.reserved, 0),
      promised: rows.reduce((s2, r) => s2 + r.promised, 0),
    })).sort((x, y) => (y.free + y.reserved + y.promised) - (x.free + x.reserved + x.promised));
    wh.innerHTML = groups.map((g) => `
      <details style="margin-bottom:8px" ${groups.length <= 3 ? 'open' : ''}>
        <summary style="cursor:pointer;font-weight:600">${ozEsc(g.name)} — товаров (наименований): ${g.rows.length}, на складе: ${g.free} шт${g.reserved ? `, в резерве: ${g.reserved}` : ''}${g.promised ? `, в пути: ${g.promised}` : ''}</summary>
        <div class="table-wrap"><table class="table"><thead><tr><th>Товар</th><th class="num">Доступно</th><th class="num">В резерве</th><th class="num">В пути</th></tr></thead><tbody>
          ${g.rows.map((r) => `<tr><td>${ozEsc(r.name || r.offerId || r.sku)}${r.offerId ? `<div style="font-size:11.5px;color:var(--text-muted)">${ozEsc(r.offerId)}</div>` : ''}</td><td class="num">${r.free}</td><td class="num">${r.reserved}</td><td class="num">${r.promised}</td></tr>`).join('')}
        </tbody></table></div>
      </details>`).join('');
  }
  document.getElementById('ozFboStockInfo').textContent = res.stocks.error ? '' : `Складов: ${new Set(stocks.map((r) => r.warehouse)).size} · всего на складах: ${stocks.reduce((s2, r) => s2 + r.free, 0)} шт`;

  const sold = res.sold.rows;
  if (res.sold.error) err('ozFboSoldTable', 4, res.sold.error);
  else if (!sold.length) empty('ozFboSoldTable', 4);
  else setBody('ozFboSoldTable', sold.map((r) => `<tr><td>${ozEsc(r.name || r.offerId)}${r.offerId ? `<div style="font-size:11.5px;color:var(--text-muted)">${ozEsc(r.offerId)}</div>` : ''}</td><td class="num">${r.sold}</td><td class="num">${r.cancelled}</td><td class="num">${fmtMoney(r.revenue)}</td></tr>`).join(''));
  document.getElementById('ozFboSoldInfo').textContent = res.sold.error ? '' : `Продано: ${sold.reduce((s, r) => s + r.sold, 0)} шт`;
}

// Те же статусы, что NON_SALE_STATUSES в src/services/analytics.service.ts.
function isNonSaleOrderStatus(status) {
  return /^(cancel|return|not_accepted|kaspi_delivery_return)/i.test(String(status || ''));
}

async function loadOrders() {
  const filters = new FormData(document.getElementById('ordersFilters'));
  const statusGroup = document.querySelector('#statusTabs button.is-active')?.dataset.status || '';
  const res = await api(`/orders?${qs({
    from: state.from, to: state.to, marketplace: state.marketplace, pageSize: 20,
    search: filters.get('search'), city: filters.get('city'), deliveryType: filters.get('deliveryType'), statusGroup,
  })}`);
  const tbody = document.querySelector('#ordersTable tbody');
  document.getElementById('ordersSelectAll').checked = false;
  if (!res.orders.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:var(--text-faint)">Нет заказов за период</td></tr>`;
    updateOrdersSelectedCount();
    return;
  }
  // Причины отмены/возврата для заказов Озон — из «Возвратов Озон» (по номеру отправления).
  const ozonReasons = new Map();
  if (res.orders.some((o) => o.marketplace === 'OZON' && isNonSaleOrderStatus(o.status))) {
    try {
      const rr = await api(`/ozon-returns?${qs({ from: state.from, to: state.to })}`);
      for (const r of rr.returns || []) if (r.postingNumber) ozonReasons.set(r.postingNumber, r);
    } catch { /* причины — вспомогательные, список заказов показываем и без них */ }
  }
  tbody.innerHTML = res.orders.map((o) => {
    // Отменённые/отклонённые/возвращённые — зачёркнуты и не входят в суммы аналитики.
    const dead = isNonSaleOrderStatus(o.status);
    const oz = dead && o.marketplace === 'OZON' ? ozonReasons.get(o.externalId) : null;
    const reasonHtml = oz
      ? `<div style="display:inline-block;text-decoration:none;font-size:11.5px;color:var(--text-muted)">${ozEsc(oz.reason || '')}${oz.targetPlaceName ? ` → ${ozEsc(oz.targetPlaceName)}` : ''}</div>`
      : '';
    const strike = dead ? ' style="text-decoration:line-through;opacity:.55"' : '';
    return `
    <tr>
      <td><input type="checkbox" data-order-id="${o.id}" ${selectedOrderIds.has(o.id) ? 'checked' : ''} /></td>
      <td${strike}>${o.externalId}</td>
      <td><span class="mp-tag"><i class="dot dot--${o.marketplace.toLowerCase()}"></i>${mpLabel(o.marketplace)}</span></td>
      <td${strike}>${fmtOrderDateTime(o.orderDate)}</td>
      <td${strike}>${o.status}${dead ? ' <span style="text-decoration:none;display:inline-block;color:var(--danger,#d33)">· отклонён</span>' : ''}${reasonHtml}</td>
      <td class="num"${strike}>${fmtMoney(o.totalRevenue)}</td>
      <td>${orderActionCell(o)}</td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('input[type="checkbox"][data-order-id]').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) selectedOrderIds.add(cb.dataset.orderId);
      else selectedOrderIds.delete(cb.dataset.orderId);
      updateOrdersSelectedCount();
    });
  });
  updateOrdersSelectedCount();

  tbody.querySelectorAll('button[data-action="accept-order"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.textContent = '…'; btn.disabled = true;
      try {
        await api(`/orders/${btn.dataset.id}/accept`, { method: 'POST' });
        loadOrders();
      } catch (err) {
        alert('Ошибка: ' + err.message);
        btn.textContent = 'Принять'; btn.disabled = false;
      }
    });
  });
  tbody.querySelectorAll('button[data-action="form-waybill"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const input = btn.parentElement.querySelector('input[name="numberOfSpace"]');
      const numberOfSpace = Number(input.value) || 1;
      btn.textContent = '…'; btn.disabled = true;
      try {
        await api(`/orders/${btn.dataset.id}/waybill`, { method: 'POST', body: JSON.stringify({ numberOfSpace }) });
        loadOrders();
      } catch (err) {
        alert('Ошибка: ' + err.message);
        btn.textContent = 'Накладная'; btn.disabled = false;
      }
    });
  });
}

function orderActionCell(o) {
  if (o.marketplace !== 'KASPI') return '—';
  if (o.status === 'NEW') {
    return `<button class="btn btn--ghost" style="padding:4px 8px;font-size:11px" data-action="accept-order" data-id="${o.id}">Принять</button>`;
  }
  if (o.status === 'ACCEPTED_BY_MERCHANT') {
    return `
      <div style="display:flex;gap:4px;align-items:center">
        <input name="numberOfSpace" type="number" min="1" value="${o.numberOfSpace ?? 1}" class="cost-input" style="width:50px" />
        <button class="btn btn--ghost" style="padding:4px 8px;font-size:11px" data-action="form-waybill" data-id="${o.id}">Накладная</button>
      </div>`;
  }
  if (o.status === 'ASSEMBLE') return `<span style="color:var(--accent);font-size:12px">✓ Накладная сформирована</span>`;
  return '—';
}

// =====================================================================
// ТОВАРЫ
// =====================================================================
let productsFormWired = false;
let allProductsCache = [];
let kaspiRatesCache = null; // { "Категория": 12.5, ... } — плоский список название->ставка, для существующих select'ов и валидации файла
let kaspiCategoryOptionsCache = null; // [{name, ratePct, level}] — ПОЛНЫЙ список (top+leaf), для поиска в таблице «Товары»
let productsForecastCache = new Map(); // "productId:MARKETPLACE" -> прогноз "если продать по текущей цене сейчас" (см. getProductForecasts)
let selectedProductIds = new Set(); // выбранные чекбоксами товары — сохраняется между страницами пагинации, сбрасывается при смене фильтра/площадки
let productsCurrentPage = 1;
const PRODUCTS_PAGE_SIZE = 15;

async function loadKaspiCategoriesIntoSelect(selectEl) {
  const categories = await api('/products/kaspi-categories');
  if (!kaspiCategoryOptionsCache) kaspiCategoryOptionsCache = categories;
  if (!kaspiRatesCache) {
    kaspiRatesCache = {};
    categories.forEach((c) => { kaspiRatesCache[c.name] = c.ratePct; });
  }
  if (!selectEl || selectEl.dataset.loaded) return;
  categories
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    .forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.name;
      opt.textContent = `${c.name} (${c.ratePct}%)`;
      selectEl.appendChild(opt);
    });
  selectEl.dataset.loaded = '1';
}

/** По введённому названию находит точную запись в справочнике категорий
 *  (с уровнем top/leaf) — используется, чтобы понять, в какое поле товара
 *  сохранять выбор (kaspiTopCategory для верхнего уровня, kaspiLeafCategory
 *  для точной подкатегории). */
function findKaspiCategoryOption(name) {
  if (!kaspiCategoryOptionsCache) return null;
  return kaspiCategoryOptionsCache.find((c) => c.name === name) || null;
}

function wireProductsFormOnce() {
  if (productsFormWired) return;
  productsFormWired = true;

  document.getElementById('productForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      sku: fd.get('sku'),
      name: fd.get('name'),
      costPrice: Number(fd.get('costPrice')),
      weightKg: Number(fd.get('weightKg')) || 0.5,
      kaspiSku: fd.get('kaspiSku') || null,
      kaspiTopCategory: fd.get('kaspiTopCategory') || null,
      kaspiLeafCategory: fd.get('kaspiLeafCategory') || null,
      ozonOfferId: fd.get('ozonOfferId') || null,
      wbArticle: fd.get('wbArticle') || null,
    };
    const btn = e.target.querySelector('button[type="submit"]');
    const originalText = btn.textContent;
    btn.textContent = '…'; btn.disabled = true;
    try {
      await api('/products', { method: 'POST', body: JSON.stringify(payload) });
      e.target.reset();
      await loadProductsAdminTable();
    } catch (err) {
      alert('Не удалось добавить товар: ' + err.message);
    } finally {
      btn.textContent = originalText; btn.disabled = false;
    }
  });

  document.getElementById('productStatusTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#productStatusTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    productsCurrentPage = 1;
    selectedProductIds.clear();
    renderProductsAdminTable();
  });

  document.getElementById('bulkCategoryBtn').addEventListener('click', (e) => {
    if (!selectedProductIds.size) { alert('Сначала выбери товары (чекбоксы слева)'); return; }
    const btn = document.getElementById('bulkCategoryBtn');
    openCategoryPicker(btn, async (categoryName) => {
      btn.disabled = true;
      try {
        const res = await api('/products/bulk-set-category', { method: 'POST', body: JSON.stringify({ ids: Array.from(selectedProductIds), categoryName }) });
        alert(`Категория «${categoryName}» проставлена: ${res.updated} товар(ов).`);
        await loadProductsAdminTable();
      } catch (err) {
        alert('Не удалось проставить категорию: ' + err.message);
      } finally {
        btn.disabled = false;
      }
    });
  });

  document.getElementById('productsArchiveBtn').addEventListener('click', async () => {
    if (!selectedProductIds.size) { alert('Сначала выбери товары (чекбоксы слева)'); return; }
    if (!confirm(`Снять с продажи (в архив) ${selectedProductIds.size} товар(ов)?`)) return;
    const btn = document.getElementById('productsArchiveBtn');
    btn.disabled = true;
    try {
      const res = await api('/products/bulk-archive', { method: 'POST', body: JSON.stringify({ ids: Array.from(selectedProductIds) }) });
      alert(`Отправлено в архив: ${res.archived}.`);
      selectedProductIds.clear();
      await loadProductsAdminTable();
    } catch (err) {
      alert('Не удалось архивировать: ' + err.message);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('productsDeleteBtn').addEventListener('click', async () => {
    if (!selectedProductIds.size) { alert('Сначала выбери товары (чекбоксы слева)'); return; }
    if (!confirm(`Удалить безвозвратно ${selectedProductIds.size} товар(ов)? Это действие нельзя отменить.`)) return;
    const btn = document.getElementById('productsDeleteBtn');
    btn.disabled = true;
    try {
      const res = await api('/products/bulk-delete', { method: 'POST', body: JSON.stringify({ ids: Array.from(selectedProductIds) }) });
      alert(`Удалено: ${res.deleted}.`);
      selectedProductIds.clear();
      await loadProductsAdminTable();
    } catch (err) {
      alert('Не удалось удалить: ' + err.message);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('bulkCostPriceBtn').addEventListener('click', async () => {
    const input = document.getElementById('bulkCostPriceInput');
    const value = Number(input.value);
    if (!value || value <= 0) { alert('Укажи положительную себестоимость'); return; }
    if (!confirm(`Проставить себестоимость ${value} ₸ всем товарам, у которых сейчас 0?`)) return;
    const btn = document.getElementById('bulkCostPriceBtn');
    btn.textContent = '…'; btn.disabled = true;
    try {
      const res = await api('/products/bulk-set-cost-price', { method: 'POST', body: JSON.stringify({ costPrice: value }) });
      alert(`Обновлено товаров: ${res.updated}.`);
      input.value = '';
      await loadProductsAdminTable();
    } catch (err) {
      alert('Ошибка: ' + err.message);
    } finally {
      btn.textContent = 'Проставить всем с себестоимостью 0'; btn.disabled = false;
    }
  });

  document.getElementById('syncCatalogBtn').addEventListener('click', async () => {
    const btn = document.getElementById('syncCatalogBtn');
    const days = Number(document.getElementById('kaspiSyncDays').value) || 7;
    btn.textContent = '…'; btn.disabled = true;
    try {
      const res = await runChunkedKaspiSync(days);
      alert(`Синхронизировано заказов: ${res.ordersProcessed}. Создано товаров: ${res.productsCreated}.`);
      try {
        await loadProductsAdminTable();
      } catch (renderErr) {
        console.warn('Синхронизация прошла успешно, но при обновлении таблицы возникла ошибка:', renderErr);
      }
    } catch (err) {
      alert('Ошибка синхронизации: ' + err.message);
    } finally {
      btn.textContent = '↻ Каталог Kaspi (из заказов)'; btn.disabled = false;
    }
  });

  document.getElementById('syncOzonCatalogBtn').addEventListener('click', async () => {
    const btn = document.getElementById('syncOzonCatalogBtn');
    btn.textContent = '…'; btn.disabled = true;
    try {
      const res = await api('/sync/ozon-catalog', { method: 'POST' });
      let msg = `Каталог Ozon синхронизирован. Создано товаров: ${res.created}. Обновлено: ${res.updated}.`;
      // Описание, состав, фото и категория для карточек My Market — пачками
      // по 40 (лимит serverless). Только чтение с Ozon; сбой этого шага не
      // отменяет уже прошедший синк каталога.
      try {
        let cursor = null;
        let processed = 0, updated = 0, mapped = 0;
        const unmapped = new Set();
        for (let i = 0; i < 200; i++) {
          btn.textContent = `Описания… ${processed}`;
          const part = await api('/sync/ozon-content', { method: 'POST', body: JSON.stringify({ cursor }) });
          processed += part.processed; updated += part.updated; mapped += part.mapped;
          part.unmappedTypes.forEach((t) => unmapped.add(t));
          if (part.done || !part.nextCursor) break;
          cursor = part.nextCursor;
        }
        msg += `\nОписания Ozon: обработано ${processed}, обновлено карточек ${updated}, категория из словаря — ${mapped}.`;
        if (unmapped.size) msg += `\n⚠ Типов Ozon без соответствия: ${unmapped.size}. Заполните словарь: «Товары» → «Словарь типов Ozon» — до этого category/type остаются пустыми.`;
      } catch (contentErr) {
        msg += `\n⚠ Описания Ozon подтянуть не удалось: ${contentErr.message}`;
      }
      alert(msg);
      try {
        await loadProductsAdminTable();
      } catch (renderErr) {
        console.warn('Синхронизация прошла успешно, но при обновлении таблицы возникла ошибка:', renderErr);
      }
    } catch (err) {
      alert('Ошибка синхронизации каталога Ozon: ' + err.message);
    } finally {
      btn.textContent = '↻ Каталог Ozon'; btn.disabled = false;
    }
  });

  document.getElementById('syncWbCatalogBtn').addEventListener('click', async () => {
    const btn = document.getElementById('syncWbCatalogBtn');
    btn.textContent = '…'; btn.disabled = true;
    try {
      const res = await api('/sync/wb-catalog', { method: 'POST' });
      // Явно показываем диагностику цен — раньше при сбое получения цен
      // (например, у токена нет категории доступа "Цены и скидки") ошибка
      // тихо терялась в логах сервера, и было видно только "обновлено N",
      // без объяснения, почему цена/комиссия всё равно пустые.
      let msg = `Каталог WB синхронизирован. Создано товаров: ${res.created}. Обновлено: ${res.updated}.`;
      if (res.priceError) {
        msg += `\n\n⚠ Цены получить не удалось: ${res.priceError}\nПроверь, что токен WB создан с категорией доступа «Цены и скидки».`;
      } else {
        msg += ` Цены получены: ${res.pricesFetched}.`;
      }
      if (res.subjectMissingCount > 0) {
        msg += `\n⚠ У ${res.subjectMissingCount} товаров WB не прислал "предмет" — для них комиссия останется "—", пока предмет не появится (обычно подтягивается из данных заказа).`;
      }
      alert(msg);
      try {
        await loadProductsAdminTable();
      } catch (renderErr) {
        console.warn('Синхронизация прошла успешно, но при обновлении таблицы возникла ошибка:', renderErr);
      }
    } catch (err) {
      alert('Ошибка синхронизации каталога WB: ' + err.message);
    } finally {
      btn.textContent = '↻ Каталог WB'; btn.disabled = false;
    }
  });

  // Фото Kaspi — пачками по 5 с сервера, пока не останется непроверенных.
  // Ничего не меняет на Kaspi: сервер только читает публичные страницы.
  document.getElementById('syncKaspiPhotosBtn').addEventListener('click', async () => {
    const btn = document.getElementById('syncKaspiPhotosBtn');
    btn.disabled = true;
    const failedIds = [];
    let checked = 0;
    let withPhotos = 0;
    let withoutUrl = 0;
    try {
      for (let i = 0; i < 200; i++) {
        const res = await api('/sync/kaspi-photos', { method: 'POST', body: JSON.stringify({ excludeIds: failedIds }) });
        checked += res.checked;
        withPhotos += res.withPhotos;
        withoutUrl = res.withoutUrl;
        failedIds.push(...res.failedIds);
        btn.textContent = `Фото Kaspi… осталось ${res.remaining}`;
        if (res.remaining === 0 || res.checked === 0) break;
      }
      let msg = `Фото Kaspi: проверено товаров ${checked}, фото найдено у ${withPhotos}.`;
      if (failedIds.length) msg += `\n⚠ Страницу не удалось прочитать у ${failedIds.length} — можно повторить позже.`;
      if (withoutUrl) msg += `\nУ ${withoutUrl} товаров Kaspi не указана ссылка на карточку kaspi.kz — для них фото не подтянуть.`;
      alert(msg);
      try { await loadProductsAdminTable(); } catch (renderErr) { console.warn('Фото подтянуты, но таблица не обновилась:', renderErr); }
    } catch (err) {
      alert('Ошибка синхронизации фото Kaspi: ' + err.message);
    } finally {
      btn.textContent = '↻ Фото Kaspi'; btn.disabled = false;
    }
  });

  document.getElementById('bulkUploadBtn').addEventListener('click', handleBulkUpload);
}

// =====================================================================
// Разбиение синхронизации Kaspi на маленькие последовательные куски —
// вместо одного большого запроса (который на serverless легко упирается
// в лимит времени), запрашиваем по SYNC_CHUNK_DAYS дней за раз, показывая
// прогресс, пока не покроем весь запрошенный период.
// =====================================================================
const SYNC_CHUNK_DAYS = 7;

function showSyncProgress(text) {
  const banner = document.getElementById('syncProgressBanner');
  banner.hidden = false;
  banner.textContent = text;
}
function hideSyncProgress() {
  document.getElementById('syncProgressBanner').hidden = true;
}

/**
 * Синхронизирует Kaspi за totalDays дней, разбивая на куски по
 * SYNC_CHUNK_DAYS дней и вызывая /api/sync/kaspi по очереди для каждого
 * куска. Показывает прогресс, суммирует результат по всем кускам.
 * Останавливается при первой ошибке (но сохранённое в БД за предыдущие
 * успешные куски никуда не пропадает).
 */
async function runChunkedKaspiSync(totalDays) {
  const chunks = [];
  const now = new Date();
  for (let daysAgoEnd = totalDays; daysAgoEnd > 0; daysAgoEnd -= SYNC_CHUNK_DAYS) {
    const daysAgoStart = Math.max(daysAgoEnd - SYNC_CHUNK_DAYS, 0);
    const to = new Date(now.getTime() - daysAgoStart * 24 * 60 * 60 * 1000);
    const from = new Date(now.getTime() - daysAgoEnd * 24 * 60 * 60 * 1000);
    chunks.push({ from, to });
  }

  let ordersProcessed = 0;
  let productsCreated = 0;

  try {
    for (let i = 0; i < chunks.length; i++) {
      const { from, to } = chunks[i];
      showSyncProgress(
        `⏳ Синхронизация Kaspi… кусок ${i + 1} из ${chunks.length} ` +
          `(${from.toLocaleDateString('ru-RU')}–${to.toLocaleDateString('ru-RU')}). Не закрывайте страницу.`,
      );
      const res = await api(`/sync/kaspi?${qs({ from: from.toISOString(), to: to.toISOString() })}`, { method: 'POST' });
      ordersProcessed += res.ordersProcessed ?? 0;
      productsCreated += res.productsCreated ?? 0;
    }
  } finally {
    hideSyncProgress();
  }

  return { ordersProcessed, productsCreated };
}


/**
 * Массовая загрузка товаров из Excel/CSV. Файл целиком разбирается в
 * браузере (PapaParse для CSV, SheetJS для Excel), затем отправляется на
 * сервер ПАЧКАМИ по 150 строк за раз — это специально сделано так, чтобы
 * ни один отдельный запрос не упирался в таймаут serverless-функции, даже
 * если файл на тысячи строк.
 */
let bulkUploadPreviewState = null; // { newRows, duplicateRows } — между показом предпросмотра и нажатием одной из кнопок

async function handleBulkUpload() {
  const fileInput = document.getElementById('bulkUploadFile');
  const file = fileInput.files[0];
  const progressEl = document.getElementById('bulkUploadProgress');
  const btn = document.getElementById('bulkUploadBtn');

  if (!file) { alert('Сначала выбери файл'); return; }

  progressEl.innerHTML = `<p style="color:var(--text-faint);font-size:12.5px">Читаю файл…</p>`;
  btn.disabled = true;

  try {
    const parsed = await parseSpreadsheetFile(file);
    const rows = parsed.rows;
    if (!rows.length) {
      // Показываем ТОЧНО, чего не хватает — раньше писали одинаковый текст
      // "не хватает SKU/Название" независимо от того, что реально нашлось,
      // это вводило в заблуждение, если один из двух на самом деле был найден.
      const d = parsed.diagnostic ?? { foundHeaders: [], hasSku: false, hasName: false };
      const missing = [];
      if (!d.hasSku) missing.push('SKU');
      if (!d.hasName) missing.push('Название');
      const foundText = d.foundHeaders.length
        ? `Нашёл колонки: ${d.foundHeaders.join(', ')}. ${missing.length ? `Не хватает: ${missing.join(', ')}.` : ''}`
        : `В первых ${BULK_UPLOAD_MAX_HEADER_ROWS} строках ни одного листа не нашёл вообще ни одной узнаваемой колонки.`;
      progressEl.innerHTML = `<p style="color:var(--loss);font-size:12.5px">
        Не удалось найти шапку с колонками SKU и Название среди первых ${BULK_UPLOAD_MAX_HEADER_ROWS} строк
        (проверены все листы файла). ${foundText}<br>
        Нужна колонка с артикулом (sku / Артикул / Код / Код товара / vendorCode / Артикул продавца / Артикул товара /
        Артикул на витрине / SKU продавца / Код продавца / Merchant SKU / nmId / Баркод / Штрихкод)
        и колонка с названием (name / Название / Наименование / Товар / Название товара / Название на витрине /
        Название модели / Модель / model / Product name / Title).
      </p>`;
      return;
    }

    // ВАЖНО: файл больше НЕ пишется в базу сразу — сначала показываем
    // предпросмотр (что новое, что уже есть), и ждём явного решения
    // пользователя (одна из двух кнопок ниже). Сверяем и по sku, и по
    // kaspiSku — товар может уже существовать под тем же артикулом Kaspi,
    // даже если внутренний SKU в файле отличается.
    progressEl.innerHTML = `<p style="color:var(--text-faint);font-size:12.5px">Сверяю с уже существующими товарами…</p>`;
    const existingProducts = await api('/products');
    const existingBySku = new Map(existingProducts.map((p) => [p.sku, p]));
    const existingByKaspiSku = new Map(existingProducts.filter((p) => p.kaspiSku).map((p) => [p.kaspiSku, p]));

    const duplicateRows = [];
    const newRows = [];
    for (const row of rows) {
      const existing = existingBySku.get(row.sku) || (row.kaspiSku ? existingByKaspiSku.get(row.kaspiSku) : null);
      if (existing) duplicateRows.push({ row, existing });
      else newRows.push(row);
    }

    bulkUploadPreviewState = { newRows, duplicateRows };
    renderBulkUploadPreview(rows.length, newRows, duplicateRows);
  } catch (err) {
    progressEl.innerHTML = `<p style="color:var(--loss);font-size:12.5px">Ошибка: ${err.message}</p>`;
  } finally {
    btn.disabled = false;
  }
}

function renderBulkUploadPreview(totalCount, newRows, duplicateRows) {
  const progressEl = document.getElementById('bulkUploadProgress');

  const newRowsHtml = newRows.length
    ? newRows.slice(0, 300).map((r) => `<tr><td class="name-cell">${r.sku}</td><td class="name-cell">${r.name}</td></tr>`).join('')
    : `<tr><td colspan="2" style="color:var(--text-faint)">Нет новых товаров</td></tr>`;

  const duplicatesHtml = duplicateRows.length
    ? duplicateRows.slice(0, 300).map(({ row, existing }) => `
        <tr>
          <td class="name-cell">${row.sku}</td>
          <td class="name-cell">${row.name}</td>
          <td class="name-cell" style="font-size:11px;color:var(--text-faint)">
            ${existing.name !== row.name ? `название: «${existing.name}» → «${row.name}»` : ''}
            ${existing.costPrice !== row.costPrice ? `${existing.name !== row.name ? '; ' : ''}себестоимость: ${existing.costPrice} → ${row.costPrice}` : ''}
            ${(existing.name === row.name && existing.costPrice === row.costPrice) ? 'без изменений' : ''}
          </td>
        </tr>
      `).join('')
    : `<tr><td colspan="3" style="color:var(--text-faint)">Совпадений не найдено</td></tr>`;

  progressEl.innerHTML = `
    <div class="panel" style="margin:12px 0;background:var(--bg)">
      <div style="display:flex;gap:24px;flex-wrap:wrap;margin-bottom:12px;font-size:13px">
        <span>Всего в файле: <strong>${totalCount}</strong></span>
        <span style="color:var(--warn)">Повторы: <strong>${duplicateRows.length}</strong></span>
        <span style="color:var(--accent)">Новых: <strong>${newRows.length}</strong></span>
      </div>

      <div style="display:flex;gap:10px;margin-bottom:16px">
        <button class="btn btn--accent" id="bulkUploadConfirmNewBtn">Загрузить только новые (${newRows.length})</button>
        <button class="btn btn--ghost" id="bulkUploadConfirmAllBtn">Обновить повторы тоже (${totalCount})</button>
      </div>

      <div style="font-size:12.5px;font-weight:600;margin-bottom:6px">🆕 Новые, которых нет в каталоге (${newRows.length})</div>
      <div class="table-wrap" style="max-height:220px;overflow-y:auto;margin-bottom:16px">
        <table class="table"><thead><tr><th>SKU</th><th>Название</th></tr></thead><tbody>${newRowsHtml}</tbody></table>
      </div>

      <div style="font-size:12.5px;font-weight:600;margin-bottom:6px">🔁 Уже есть в каталоге — повторы (${duplicateRows.length})</div>
      <div class="table-wrap" style="max-height:220px;overflow-y:auto">
        <table class="table"><thead><tr><th>SKU</th><th>Название (из файла)</th><th>Что изменится при обновлении</th></tr></thead><tbody>${duplicatesHtml}</tbody></table>
      </div>
      ${(newRows.length > 300 || duplicateRows.length > 300) ? `<p class="panel__hint">Показаны первые 300 строк каждого списка — при загрузке обработаются все.</p>` : ''}
    </div>
  `;

  document.getElementById('bulkUploadConfirmNewBtn').addEventListener('click', () => runBulkUpload(bulkUploadPreviewState.newRows));
  document.getElementById('bulkUploadConfirmAllBtn').addEventListener('click', () => {
    if (!confirm(`Обновить ${bulkUploadPreviewState.duplicateRows.length} уже существующих товаров данными из файла?`)) return;
    runBulkUpload([...bulkUploadPreviewState.newRows, ...bulkUploadPreviewState.duplicateRows.map((d) => d.row)]);
  });
}

async function runBulkUpload(rowsToUpload) {
  const fileInput = document.getElementById('bulkUploadFile');
  const progressEl = document.getElementById('bulkUploadProgress');

  if (!rowsToUpload.length) {
    progressEl.innerHTML = `<p style="color:var(--text-faint);font-size:12.5px">Нечего загружать — список пуст.</p>`;
    return;
  }

  try {
    const CHUNK = 150;
    let created = 0, updated = 0;
    const allErrors = [];

    for (let i = 0; i < rowsToUpload.length; i += CHUNK) {
      const chunk = rowsToUpload.slice(i, i + CHUNK);
      progressEl.innerHTML = `<p style="color:var(--text-muted);font-size:12.5px">Загружено ${i} из ${rowsToUpload.length}…</p>`;
      const res = await api('/products/bulk-upsert', { method: 'POST', body: JSON.stringify({ products: chunk }) });
      created += res.created;
      updated += res.updated;
      allErrors.push(...res.errors);
    }

    progressEl.innerHTML = `
      <p style="color:var(--accent);font-size:12.5px">
        Готово: создано ${created}, обновлено ${updated} из ${rowsToUpload.length}.
        ${allErrors.length ? `Ошибок: ${allErrors.length} (первые: ${allErrors.slice(0, 5).join('; ')})` : ''}
      </p>`;
    fileInput.value = '';
    bulkUploadPreviewState = null;
    await loadProductsAdminTable();
  } catch (err) {
    progressEl.innerHTML = `<p style="color:var(--loss);font-size:12.5px">Ошибка: ${err.message}</p>`;
  }
}

/**
 * Псевдонимы колонок — сопоставляем любой из этих вариантов заголовка
 * (регистр и пробелы не важны) с нужным полем товара. Так принимаем файл
 * "как есть" — например, выгрузку из кабинета Kaspi с русскими заголовками,
 * а не только англоязычный формат sku/name.
 */
const BULK_UPLOAD_COLUMN_ALIASES = {
  sku: [
    'sku', 'артикул', 'код', 'код товара', 'vendorcode', 'артикул продавца',
    'артикул товара', 'артикул на витрине', 'sku продавца', 'код продавца',
    'merchant sku', 'nmid', 'баркод', 'штрихкод',
  ],
  name: [
    'name', 'название', 'наименование', 'товар', 'название товара', 'title', 'productname',
    'название на витрине', 'название модели', 'модель', 'product name',
    'model', // англ. "модель" без приставки — так называется колонка в выгрузке Kaspi (ACTIVE.xlsx)
  ],
  kaspiSku: ['kaspisku', 'артикул kaspi', 'артикул магазина'],
  costPrice: ['costprice', 'себестоимость', 'закуп', 'цена закупки', 'закупочная цена'],
  kaspiTopCategory: ['kaspitopcategory', 'категория', 'категория kaspi'],
  // Цена витрины — используется как referencePrice для прогноза Kaspi,
  // если у товара ещё нет цены из реальной продажи (см. ACTIVE.xlsx: price).
  kaspiReferencePrice: ['price', 'цена', 'цена витрины'],
};

const BULK_UPLOAD_MAX_HEADER_ROWS = 30;

/**
 * Ищет строку-шапку среди первых maxRows строк (не только в первой — в
 * реальных выгрузках перед заголовком часто есть титульные/пустые строки)
 * — строка считается шапкой, если среди её ячеек находится хотя бы один
 * псевдоним SKU И хотя бы один псевдоним названия.
 * Возвращает { headerRowIndex, columnIndex, rawHeaders } или null, если не нашли.
 * rawHeaders — исходные (не нормализованные) непустые ячейки строки с
 * наибольшим числом узнанных колонок — нужны для диагностики, если шапку
 * найти не удалось нигде (см. findBulkUploadHeaderAnywhere).
 */
function scanRowsForHeader(aoa, maxRows) {
  let bestCandidate = null; // строка с максимальным числом узнанных (но не обязательно полным набором) колонок
  for (let r = 0; r < Math.min(maxRows, aoa.length); r++) {
    const row = aoa[r] || [];
    const normalizedCells = row.map((cell) => String(cell ?? '').trim().toLowerCase());

    const columnIndex = {};
    for (const [field, aliases] of Object.entries(BULK_UPLOAD_COLUMN_ALIASES)) {
      const idx = normalizedCells.findIndex((cell) => aliases.includes(cell));
      if (idx !== -1) columnIndex[field] = idx;
    }

    const matchedFields = Object.keys(columnIndex);
    const rawHeaders = row.map((c) => String(c ?? '').trim()).filter(Boolean);

    if (columnIndex.sku !== undefined && columnIndex.name !== undefined) {
      return { headerRowIndex: r, columnIndex, rawHeaders };
    }
    if (matchedFields.length > 0 && (!bestCandidate || matchedFields.length > bestCandidate.matchedFields.length)) {
      bestCandidate = { matchedFields, rawHeaders, hasSku: columnIndex.sku !== undefined, hasName: columnIndex.name !== undefined };
    }
  }
  return { headerRowIndex: -1, columnIndex: null, bestCandidate };
}

/** Превращает "сырые" строки (массив массивов, как есть в файле) в массив
 *  товаров для bulk-upsert, используя найденную шапку. */
function extractRowsUsingHeader(aoa, headerRowIndex, columnIndex) {
  const rows = [];
  for (let r = headerRowIndex + 1; r < aoa.length; r++) {
    const row = aoa[r] || [];
    const sku = String(row[columnIndex.sku] ?? '').trim();
    const name = String(row[columnIndex.name] ?? '').trim();
    if (!sku || !name) continue; // лишние/пустые строки — пропускаем, не выдумываем данные

    // kaspiSku: если отдельной колонки "Артикул Kaspi" нет — используем ту
    // же колонку SKU (так в выгрузке Kaspi ACTIVE.xlsx: там один и тот же
    // артикул и служит внутренним SKU, и является артикулом Kaspi).
    const kaspiSku = columnIndex.kaspiSku !== undefined
      ? (String(row[columnIndex.kaspiSku] ?? '').trim() || null)
      : sku;

    const priceRaw = columnIndex.kaspiReferencePrice !== undefined
      ? Number(String(row[columnIndex.kaspiReferencePrice] ?? '').replace(',', '.'))
      : null;

    rows.push({
      sku,
      name,
      kaspiSku,
      costPrice: columnIndex.costPrice !== undefined ? (Number(String(row[columnIndex.costPrice] ?? '').replace(',', '.')) || 0) : 0,
      kaspiTopCategory: columnIndex.kaspiTopCategory !== undefined ? (String(row[columnIndex.kaspiTopCategory] ?? '').trim() || null) : null,
      kaspiReferencePrice: priceRaw && priceRaw > 0 ? priceRaw : null,
    });
  }
  return rows;
}

/**
 * Ищет шапку по ВСЕМ листам (sheets) файла — не только по первому, у
 * некоторых выгрузок данные лежат на втором/третьем листе. Возвращает
 * либо { rows }, либо { rows: [], diagnostic: { foundHeaders } } с тем,
 * что реально нашли (лучший кандидат среди всех просмотренных строк/листов),
 * чтобы показать пользователю точную причину вместо немой ошибки.
 */
function findBulkUploadHeaderAnywhere(sheetsAoa) {
  let bestDiagnostic = null;
  for (const aoa of sheetsAoa) {
    const found = scanRowsForHeader(aoa, BULK_UPLOAD_MAX_HEADER_ROWS);
    if (found.headerRowIndex !== -1) {
      return { rows: extractRowsUsingHeader(aoa, found.headerRowIndex, found.columnIndex) };
    }
    if (found.bestCandidate && (!bestDiagnostic || found.bestCandidate.matchedFields.length > bestDiagnostic.matchedFields.length)) {
      bestDiagnostic = found.bestCandidate;
    }
  }
  return {
    rows: [],
    diagnostic: {
      foundHeaders: bestDiagnostic ? bestDiagnostic.rawHeaders : [],
      hasSku: bestDiagnostic ? bestDiagnostic.hasSku : false,
      hasName: bestDiagnostic ? bestDiagnostic.hasName : false,
    },
  };
}

/** Разбирает CSV (PapaParse) или Excel (SheetJS, ВСЕ листы) в массив строк
 *  для bulk-upsert. Возвращает { rows, diagnostic? }. */
function parseSpreadsheetFile(file) {
  return new Promise((resolve, reject) => {
    const isExcel = /\.xlsx?$/i.test(file.name);

    if (isExcel) {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const wb = XLSX.read(e.target.result, { type: 'array' });
          // Смотрим ВСЕ листы, не только первый — шапка может быть на любом.
          const sheetsAoa = wb.SheetNames.map((name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' }));
          resolve(findBulkUploadHeaderAnywhere(sheetsAoa));
        } catch (err) { reject(err); }
      };
      reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
      reader.readAsArrayBuffer(file);
    } else {
      Papa.parse(file, {
        header: false, // без заголовка — ищем шапку сами среди первых строк
        skipEmptyLines: true,
        complete: (res) => resolve(findBulkUploadHeaderAnywhere([res.data])), // у CSV один "лист"
        error: (err) => reject(err),
      });
    }
  });
}

async function loadProductsPage() {
  wireProductsFormOnce();
  wireWholesalersOnce();
  await loadKaspiCategoriesIntoSelect(document.getElementById('kaspiTopCategorySelect'));
  // loadWholesalers сам показывает ошибку в интерфейсе и не бросает — общая таблица от неё не зависит.
  await Promise.all([loadProductsAdminTable(), loadWholesalers()]);
}

async function loadProductsAdminTable() {
  const [products, forecasts] = await Promise.all([
    api('/products'),
    api('/analytics/forecast'),
  ]);
  allProductsCache = products;
  // Прогноз теперь ПО ПЛОЩАДКЕ: ключ "productId:MARKETPLACE" -> запись прогноза.
  productsForecastCache = new Map(forecasts.map((f) => [`${f.productId}:${f.marketplace}`, f]));
  renderProductsAdminTable();
}

function priceFieldName(marketplace) {
  return marketplace === 'KASPI' ? 'kaspiReferencePrice' : marketplace === 'OZON' ? 'ozonReferencePrice' : marketplace === 'TEEZ' ? 'teezReferencePrice' : 'wbReferencePrice';
}

function isLinkedToMarketplace(p, marketplace) {
  // Tez Market: своего артикула у товара пока нет (каталог Teez ещё не загружается) —
  // раньше сюда проваливались товары WB, поэтому при фильтре «Tez Market» показывались чужие товары.
  if (marketplace === 'TEEZ') return !!p.teezSku;
  return marketplace === 'KASPI' ? !!p.kaspiSku : marketplace === 'OZON' ? !!p.ozonOfferId : !!p.wbArticle;
}

/**
 * Цена — теперь РЕДАКТИРУЕМОЕ поле. Kaspi (как и большинство площадок) не
 * даёт узнать текущую цену товара, пока по нему не было продажи, а нужно
 * видеть прогноз прибыли ДО того, как товар вообще выставлен на продажу —
 * поэтому цену для прогноза можно просто вписать вручную, как и себестоимость.
 */
function renderForecastCells(p, marketplace) {
  const colsForMp = marketplace === 'WB' ? 7 : 6;
  if (!isLinkedToMarketplace(p, marketplace)) {
    // Товар вообще не привязан к этой площадке (нет артикула) — редактировать нечего.
    return `<td class="num" style="border-left:2px solid var(--border);color:var(--text-faint)">—</td>` + '<td class="num">—</td>'.repeat(colsForMp - 1);
  }
  const fc = productsForecastCache.get(`${p.id}:${marketplace}`);
  const badge = (fc?.source === 'historical-average' || fc?.source === 'kaspi-tariff-default')
    ? ` <span style="color:var(--text-faint);font-size:10px" title="${fc.source === 'kaspi-tariff-default' ? 'Категория неизвестна — применена усреднённая ставка комиссии Kaspi (12.5%), укажи категорию для точного расчёта' : `Оценка по средней ставке из прошлых продаж этого товара на ${mpLabel(marketplace)}`}">≈</span>`
    : '';
  const priceValue = fc?.referencePrice != null ? fc.referencePrice : '';
  // "Возврат" — только для WB, справочная колонка (не входит в прибыль
  // ниже, специально приглушённым цветом, чтобы не путать с реальными расходами).
  const returnCell = marketplace === 'WB'
    ? `<td class="num" style="color:var(--text-faint)" title="Справочно: возможная стоимость возврата (на ПВЗ), НЕ вычитается из прибыли — возврат случается не по каждой продаже">${fc?.estReturnCost != null ? fmtMoney(fc.estReturnCost) : '—'}</td>`
    : '';
  // Логистика WB считается по литрам объёма — даём возможность уточнить
  // объём товара прямо тут (по умолчанию 1 литр, если не указано).
  const logisticsCellContent = marketplace === 'WB'
    ? `${fc?.estLogistics != null ? fmtMoney(fc.estLogistics) : '—'}<br><input type="number" step="0.1" min="0.1" placeholder="1 л" value="${p.wbVolumeLiters ?? ''}" data-volume-field="wbVolumeLiters" style="width:55px;font-size:10px;margin-top:2px" title="Объём в литрах (по умолчанию 1 л)" />`
    : (fc?.estLogistics != null ? fmtMoney(fc.estLogistics) + badge : '—');
  return `
    <td class="num" style="border-left:2px solid var(--border)">
      <input class="cost-input" type="number" step="1" placeholder="Цена" value="${priceValue}" data-price-field="${priceFieldName(marketplace)}" style="width:85px" />
    </td>
    <td class="num">${fc?.estCommission != null ? `${fmtMoney(fc.estCommission)}${fc.estCommissionRate != null ? ` <span style="color:var(--text-faint);font-size:10px">(${fc.estCommissionRate}%)</span>` : ''}` + badge : '—'}</td>
    <td class="num">${logisticsCellContent}</td>
    ${returnCell}
    <td class="num">${fc?.estTax != null ? fmtMoney(fc.estTax) : '—'}</td>
    <td class="num ${fc?.estPayout != null ? (fc.estPayout >= 0 ? 'pos' : 'neg') : ''}" title="С учётом налога ИП">${fc?.estPayout != null ? fmtMoney(fc.estPayout) : '—'}</td>
    <td class="num ${fc?.estMarginAfterTaxPct != null ? (fc.estMarginAfterTaxPct >= 0 ? 'pos' : 'neg') : ''}" title="С учётом налога ИП">${fc?.estMarginAfterTaxPct != null ? fmtPct(fc.estMarginAfterTaxPct) : '—'}</td>
  `;
}

/** Выпадающий список категории Kaspi прямо в строке таблицы. Если точной
 *  верхней категории нет, но Kaspi прислал leaf-категорию (например,
 *  "Зонты") — показываем её как есть, это уже реальные данные, а не
 *  "нет категории". Предупреждение — только когда неизвестно вообще всё. */
/**
 * Поле выбора категории Kaspi прямо в строке таблицы — теперь поле поиска
 * (не <select>) с общим <datalist> на всю страницу: начинаешь печатать —
 * браузер сам фильтрует список по подстроке. Список включает ВСЕ категории,
 * по которым у нас есть точная ставка — и верхнего уровня, и leaf-исключения
 * (см. getAllKaspiCategoriesWithRates на сервере), а не только 15-20 верхних
 * разделов, как было раньше.
 */
/**
 * Кнопка выбора категории Kaspi прямо в строке таблицы — открывает
 * всплывающую панель (см. openCategoryPicker) с ОТДЕЛЬНЫМ полем поиска
 * сверху и прокручиваемым списком ВСЕХ категорий снизу. Никакого
 * встроенного в браузер datalist — он даёт нечёткие/непредсказуемые
 * совпадения и мешает менять уже выбранное значение.
 */
function categorySelectHtml(topCategory, leafCategory, productId, productName) {
  let label, borderColor;
  if (topCategory) {
    label = topCategory;
    borderColor = '';
  } else if (leafCategory) {
    // Реальная категория от Kaspi есть, просто не сопоставлена вручную —
    // комиссия всё равно уже считается (по leaf-исключению или безопасному
    // дефолту, см. ≈ у цифр). Кнопка открывает тот же поиск — можно уточнить.
    label = leafCategory;
    borderColor = 'border-color:var(--text-faint)';
  } else {
    label = '⚠ нет категории';
    borderColor = 'border-color:var(--warn)';
  }
  return `<button
      type="button"
      class="cost-input kaspi-category-btn"
      data-product-id="${productId}"
      data-product-name="${(productName || '').replace(/"/g, '&quot;')}"
      style="font-size:11px;margin-top:4px;text-align:left;cursor:pointer;width:100%;${borderColor}"
      title="${leafCategory ? `Категория от Kaspi: ${leafCategory}. ` : ''}Нажми, чтобы выбрать категорию из полного списка (поиск + прокрутка)">${label}</button>`;
}

let categoryPickerState = { productId: null, popupEl: null };

function closeCategoryPicker() {
  if (categoryPickerState.popupEl) {
    categoryPickerState.popupEl.remove();
    document.removeEventListener('mousedown', handleCategoryPickerOutsideClick, true);
    document.removeEventListener('keydown', handleCategoryPickerEscape);
  }
  categoryPickerState = { productId: null, popupEl: null };
}

function handleCategoryPickerOutsideClick(e) {
  if (categoryPickerState.popupEl && !categoryPickerState.popupEl.contains(e.target)) {
    closeCategoryPicker();
  }
}
function handleCategoryPickerEscape(e) {
  if (e.key === 'Escape') closeCategoryPicker();
}

/**
 * Открывает панель выбора категории. onSelect(categoryName, option) —
 * вызывается при клике по категории в списке; сама панель ничего не
 * сохраняет — это делает вызывающий код (либо PUT одного товара, либо
 * массовое проставление выбранным).
 */
/**
 * Подбирает слово из названия товара для подсказки в поиске — берёт самое
 * длинное значимое слово (длиннее стоп-слов вроде "для"/"с"/"и"), которое
 * реально даёт хотя бы одно совпадение в справочнике. Если ни одно слово
 * не дало совпадений — возвращает пустую строку (открываем с полным
 * списком, ничего не подставляем силой).
 */
function suggestCategorySearchQuery(productName) {
  if (!productName || !kaspiCategoryOptionsCache) return '';
  const stopWords = new Set(['для', 'с', 'и', 'от', 'в', 'на', 'без', 'по', 'из', 'не', 'мл', 'шт', 'гр', 'кг']);
  const words = productName
    .toLowerCase()
    .replace(/[^а-яёa-z0-9\s]/gi, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !stopWords.has(w))
    .reverse(); // с конца фразы: в русском последнее слово обычно самое
  // конкретное существительное ("очиститель ДЛЯ ЯЗЫКА" — суть в "языка",
  // а не в общем слове "очиститель", которое совпадёт с чем угодно).

  for (const word of words) {
    const hasMatch = kaspiCategoryOptionsCache.some((c) => c.name.toLowerCase().includes(word));
    if (hasMatch) return word;
  }
  return '';
}

function openCategoryPicker(anchorEl, onSelect, productName) {
  closeCategoryPicker();

  const popup = document.createElement('div');
  popup.style.cssText = `
    position: absolute; z-index: 1000; background: var(--surface); border: 1px solid var(--border);
    border-radius: 8px; box-shadow: 0 10px 30px rgba(0,0,0,0.2); width: 340px; max-height: 380px;
    display: flex; flex-direction: column; padding: 8px;
  `;
  popup.innerHTML = `
    <input type="text" placeholder="Поиск категории…" class="category-picker-search"
      style="margin-bottom:8px;padding:7px 9px;border:1px solid var(--border);border-radius:6px;font-size:13px;background:var(--bg);color:var(--text)" />
    <div class="category-picker-list" style="overflow-y:auto;flex:1"></div>
  `;
  document.body.appendChild(popup);

  const rect = anchorEl.getBoundingClientRect();
  const top = window.scrollY + rect.bottom + 4;
  let left = window.scrollX + rect.left;
  // Не даём панели вылезти за правый край экрана.
  if (left + 340 > window.scrollX + window.innerWidth) left = window.scrollX + window.innerWidth - 350;
  popup.style.top = `${top}px`;
  popup.style.left = `${Math.max(8, left)}px`;

  const searchInput = popup.querySelector('.category-picker-search');
  const listEl = popup.querySelector('.category-picker-list');

  function renderList(query) {
    const q = query.trim().toLowerCase();
    // Строго подстрока в названии — никакой "похожести"/нечёткого поиска
    // (п.6 запроса: не подставлять по похожим словам вроде аккумулятор/авто).
    const all = kaspiCategoryOptionsCache || [];
    const items = q ? all.filter((c) => c.name.toLowerCase().includes(q)) : all;
    listEl.innerHTML = items.length
      ? items.map((c) => `
          <div class="category-picker-item" data-name="${c.name.replace(/"/g, '&quot;')}"
            style="padding:7px 9px;cursor:pointer;border-radius:5px;font-size:12.5px;display:flex;justify-content:space-between;gap:8px">
            <span>${c.name}${c.level === 'leaf' ? ` <span style="color:var(--text-faint);font-size:10px">(${c.topCategory || 'точная'})</span>` : ''}</span>
            <span style="color:var(--text-faint);white-space:nowrap">${c.ratePct}%</span>
          </div>
        `).join('')
      : `<div style="padding:10px;color:var(--text-faint);font-size:12.5px">Ничего не найдено</div>`;

    listEl.querySelectorAll('.category-picker-item').forEach((item) => {
      item.addEventListener('mouseenter', () => { item.style.background = 'var(--bg)'; });
      item.addEventListener('mouseleave', () => { item.style.background = ''; });
      item.addEventListener('click', () => {
        const name = item.dataset.name;
        closeCategoryPicker();
        onSelect(name, findKaspiCategoryOption(name));
      });
    });
  }

  // Подсказка по названию товара — ТОЛЬКО подставляет запрос в поиск,
  // список фильтруется как обычно, и ничего не выбирается автоматически:
  // нужен явный клик пользователя, чтобы категория сохранилась.
  const suggested = suggestCategorySearchQuery(productName);
  searchInput.value = suggested;
  renderList(suggested);
  searchInput.addEventListener('input', () => renderList(searchInput.value));
  searchInput.focus();
  if (suggested) searchInput.select(); // выделяем подсказку, чтобы легко было стереть и напечатать своё

  categoryPickerState = { popupEl: popup };
  // Небольшая задержка перед подпиской на "клик вне панели" — иначе тот же
  // клик, которым открыли панель, сразу же её закрыл бы.
  setTimeout(() => {
    document.addEventListener('mousedown', handleCategoryPickerOutsideClick, true);
    document.addEventListener('keydown', handleCategoryPickerEscape);
  }, 0);
}

async function saveCategorySelection(productId, categoryName) {
  const option = findKaspiCategoryOption(categoryName);
  const payload = option?.level === 'leaf' ? { kaspiLeafCategory: categoryName } : { kaspiTopCategory: categoryName };
  try {
    await api(`/products/${productId}`, { method: 'PUT', body: JSON.stringify(payload) });
    await loadProductsAdminTable();
  } catch (err) {
    alert('Не удалось сохранить категорию: ' + err.message);
  }
}

/** Какие площадки показывать в таблице — строго по фильтру вверху страницы.
 *  Одна выбрана — одна широкая таблица. "Всё вместе" — все три (компромисс,
 *  раз явного выбора нет). */
function getVisibleMarketplaces() {
  if (state.marketplace === 'KASPI') return ['KASPI'];
  if (state.marketplace === 'OZON') return ['OZON'];
  if (state.marketplace === 'WB') return ['WB'];
  if (state.marketplace === 'TEEZ') return ['TEEZ'];
  return ['KASPI', 'OZON', 'WB'].filter(mpEnabled);
}

function renderProductsTableHead(marketplaces) {
  const thead = document.getElementById('productsAdminThead');
  const selectAllCb = `<th rowspan="${marketplaces.length === 1 ? 1 : 2}"><input type="checkbox" id="productsSelectAllOnPage" title="Выбрать все на этой странице" /></th>`;
  // Подпись колонок "Комиссия"/"Логистика" явно поясняет, что это значит на
  // выбранной площадке (Kaspi/Ozon/WB считают и называют это по-разному).
  const commissionTitle = (mp) => mp === 'OZON' ? 'Вознаграждение Ozon (комиссия площадки)' : mp === 'KASPI' ? 'Комиссия Kaspi по официальному тарифу категории' : 'Комиссия площадки';
  const logisticsTitle = (mp) => mp === 'OZON' ? 'Логистика Ozon: магистральная логистика + последняя миля' : mp === 'KASPI' ? 'Логистика Kaspi Доставки по официальному тарифу' : 'Логистика площадки';
  if (marketplaces.length === 1) {
    // Одна площадка — шапка в один ряд, широкие понятные колонки, без group-заголовков.
    const mp = marketplaces[0];
    const returnHeader = mp === 'WB' ? `<th class="num" title="Справочно: НЕ входит в расчёт прибыли">Возврат</th>` : '';
    thead.innerHTML = `
      <tr>
        ${selectAllCb}
        <th>SKU</th><th>Название</th><th>Артикул ${mpLabel(mp)}</th>
        <th class="num">Себестоимость</th>
        <th class="num">Цена</th>
        <th class="num" title="${commissionTitle(mp)}">Комиссия</th>
        <th class="num" title="${logisticsTitle(mp)}">Логистика</th>
        ${returnHeader}
        <th class="num">Налог</th>
        <th class="num" title="С учётом налога ИП">Прибыль/шт</th>
        <th class="num" title="С учётом налога ИП">Маржа</th>
        <th>Активен</th><th></th>
      </tr>
    `;
  } else {
    // "Всё вместе" — три компактных блока, как раньше (без единственно
    // очевидного выбора площадки это разумный компромисс). У WB на одну
    // колонку больше ("Возврат") — это нормально, колонки не обязаны
    // совпадать между блоками разных площадок.
    const groupHeaders = marketplaces.map((mp) => `<th colspan="${mp === 'WB' ? 7 : 6}" style="text-align:center;border-left:2px solid var(--border)"><span class="dot dot--${mp.toLowerCase()}"></span> ${mpLabel(mp)}</th>`).join('');
    const subHeaders = marketplaces.map((mp) => `
      <th class="num" style="border-left:2px solid var(--border)">Цена</th>
      <th class="num" title="${commissionTitle(mp)}">Комиссия</th><th class="num" title="${logisticsTitle(mp)}">Логистика</th>
      ${mp === 'WB' ? `<th class="num" title="Справочно: НЕ входит в расчёт прибыли">Возврат</th>` : ''}
      <th class="num">Налог</th>
      <th class="num" title="С учётом налога ИП">Прибыль/шт</th><th class="num" title="С учётом налога ИП">Маржа</th>
    `).join('');
    thead.innerHTML = `
      <tr>
        ${selectAllCb}
        <th rowspan="2">SKU</th><th rowspan="2">Название</th><th rowspan="2">Артикулы</th>
        <th rowspan="2" class="num">Себестоимость</th>
        ${groupHeaders}
        <th rowspan="2">Активен</th><th rowspan="2"></th>
      </tr>
      <tr>${subHeaders}</tr>
    `;
  }
}

function renderProductsAdminTable() {
  renderWholesalerShelves(); // полки оптовиков — те же кэши и тот же фильтр, что и у таблицы ниже
  const filter = document.querySelector('#productStatusTabs button.is-active')?.dataset.filter || 'active';
  let products = allProductsCache;
  if (filter === 'active') products = products.filter((p) => p.active !== false);
  if (filter === 'inactive') products = products.filter((p) => p.active === false);

  // Фильтр по площадке (кнопки Kaspi/Ozon/WB вверху страницы) — товар
  // считается "принадлежащим" площадке, если у него заполнен
  // соответствующий артикул (kaspiSku / ozonOfferId / wbArticle). Тот же
  // фильтр определяет, какую таблицу (широкую по одной площадке или все
  // три компактно) сейчас показывать.
  if (state.marketplace === 'KASPI') products = products.filter((p) => p.kaspiSku);
  if (state.marketplace === 'OZON') products = products.filter((p) => p.ozonOfferId);
  if (state.marketplace === 'WB') products = products.filter((p) => p.wbArticle);
  if (state.marketplace === 'TEEZ') products = products.filter((p) => p.teezSku);

  const marketplaces = getVisibleMarketplaces();
  renderProductsTableHead(marketplaces);

  // Сортировка "убыточные — наверх": при одной выбранной площадке сортируем
  // по прогнозной прибыли ПОСЛЕ НАЛОГА (estPayout) по возрастанию — именно
  // это теперь основная колонка "Прибыль/шт" в таблице, самые большие
  // убытки видны сразу, без прокрутки вниз. Товары без прогноза (нет
  // данных) — в самый конец, они не "плохие", просто про них пока нечего сказать.
  if (marketplaces.length === 1) {
    const mp = marketplaces[0];
    products = [...products].sort((a, b) => {
      const pa = productsForecastCache.get(`${a.id}:${mp}`)?.estPayout;
      const pb = productsForecastCache.get(`${b.id}:${mp}`)?.estPayout;
      if (pa == null && pb == null) return 0;
      if (pa == null) return 1;
      if (pb == null) return -1;
      return pa - pb;
    });
  }

  const tbody = document.querySelector('#productsAdminTable tbody');
  const totalCols = 5 + marketplaces.reduce((sum, mp) => sum + (mp === 'WB' ? 7 : 6), 0) + 2; // +1 за колонку чекбокса, 6 колонок на площадку (7 у WB — добавлена "Возврат")

  // Пагинация — по PRODUCTS_PAGE_SIZE карточек на страницу, чтобы даже при
  // тысяче с лишним товаров список оставался удобным.
  const totalPages = Math.max(1, Math.ceil(products.length / PRODUCTS_PAGE_SIZE));
  if (productsCurrentPage > totalPages) productsCurrentPage = totalPages;
  if (productsCurrentPage < 1) productsCurrentPage = 1;
  const pageStart = (productsCurrentPage - 1) * PRODUCTS_PAGE_SIZE;
  const pageProducts = products.slice(pageStart, pageStart + PRODUCTS_PAGE_SIZE);

  renderProductsPagination(totalPages, products.length);
  updateProductsSelectedCount();

  if (!products.length) {
    tbody.innerHTML = `<tr><td colspan="${totalCols}" style="color:var(--text-faint)">Товаров в этой категории нет</td></tr>`;
    return;
  }
  tbody.innerHTML = pageProducts.map((p) => {
    // Одна площадка выбрана — в колонке "Артикул" показываем только его,
    // а для Kaspi ещё и редактируемый выбор категории (без неё точный
    // тариф комиссии не посчитать). "Всё вместе" — показываем все
    // привязанные артикулы разом, категорию там же текстом (не мешаем
    // редактированию в узкой многоплощадочной шапке).
    let articlesCell;
    if (marketplaces.length === 1) {
      const mp = marketplaces[0];
      const value = mp === 'KASPI' ? p.kaspiSku : mp === 'OZON' ? p.ozonOfferId : mp === 'TEEZ' ? p.teezSku : p.wbArticle;
      articlesCell = `${value ?? '—'}${mp === 'KASPI' ? categorySelectHtml(p.kaspiTopCategory, p.kaspiLeafCategory, p.id, p.name) : ''}`;
    } else {
      const kaspiHint = p.kaspiSku
        ? (p.kaspiTopCategory || p.kaspiLeafCategory
            ? `<br><span style="color:var(--text-faint);font-size:11px">${p.kaspiLeafCategory ?? p.kaspiTopCategory}</span>`
            : `<br><span style="color:var(--warn);font-size:11px" title="Категория неизвестна — комиссия считается по усреднённой ставке 12.5%">⚠ нет категории</span>`)
        : '';
      articlesCell = [
        p.kaspiSku ? `<span title="Kaspi"><i class="dot dot--kaspi"></i> ${p.kaspiSku}</span>` : '',
        p.ozonOfferId ? `<span title="Ozon"><i class="dot dot--ozon"></i> ${p.ozonOfferId}</span>` : '',
        p.wbArticle ? `<span title="WB"><i class="dot dot--wb"></i> ${p.wbArticle}</span>` : '',
      ].filter(Boolean).join('<br>') || '—';
      articlesCell += kaspiHint;
    }

    const forecastCells = marketplaces.map((mp) => renderForecastCells(p, mp)).join('');

    return `
    <tr data-id="${p.id}">
      <td><input type="checkbox" class="products-row-select" data-id="${p.id}" ${selectedProductIds.has(p.id) ? 'checked' : ''} /></td>
      <td class="name-cell">${p.sku}</td>
      <td class="name-cell">${p.name}</td>
      <td class="name-cell" style="font-size:11px">${articlesCell}</td>
      <td class="num"><input class="cost-input" type="number" step="0.01" value="${p.costPrice}" data-field="costPrice" /></td>
      ${forecastCells}
      <td><input type="checkbox" data-field="active" ${p.active !== false ? 'checked' : ''} /></td>
      <td><button class="link-btn" data-action="delete">✕</button></td>
    </tr>
  `;
  }).join('');

  // Чекбокс "выбрать всё на странице" — отражает состояние ТОЛЬКО видимых
  // сейчас строк (не всей выборки целиком).
  const selectAllCb = document.getElementById('productsSelectAllOnPage');
  if (selectAllCb) {
    selectAllCb.checked = pageProducts.length > 0 && pageProducts.every((p) => selectedProductIds.has(p.id));
    selectAllCb.onchange = () => {
      pageProducts.forEach((p) => {
        if (selectAllCb.checked) selectedProductIds.add(p.id);
        else selectedProductIds.delete(p.id);
      });
      renderProductsAdminTable();
    };
  }

  tbody.querySelectorAll('input.products-row-select').forEach((cb) => {
    cb.addEventListener('change', (e) => {
      const id = e.target.dataset.id;
      if (e.target.checked) selectedProductIds.add(id);
      else selectedProductIds.delete(id);
      updateProductsSelectedCount();
      const selectAll = document.getElementById('productsSelectAllOnPage');
      if (selectAll) selectAll.checked = pageProducts.every((p) => selectedProductIds.has(p.id));
    });
  });

  tbody.querySelectorAll('input[data-field="costPrice"]').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const id = e.target.closest('tr').dataset.id;
      try {
        await api(`/products/${id}`, { method: 'PUT', body: JSON.stringify({ costPrice: Number(e.target.value) }) });
        await loadProductsAdminTable();
      } catch (err) {
        alert('Не удалось сохранить себестоимость: ' + err.message);
      }
    });
  });
  // Цена по площадке (для прогноза) — редактируется прямо в таблице.
  tbody.querySelectorAll('input[data-price-field]').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const id = e.target.closest('tr').dataset.id;
      const field = e.target.dataset.priceField;
      const value = e.target.value === '' ? null : Number(e.target.value);
      try {
        await api(`/products/${id}`, { method: 'PUT', body: JSON.stringify({ [field]: value }) });
        await loadProductsAdminTable();
      } catch (err) {
        alert('Не удалось сохранить цену: ' + err.message);
      }
    });
  });
  // Объём товара (WB, для расчёта логистики по литрам) — редактируется прямо в таблице.
  tbody.querySelectorAll('input[data-volume-field]').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const id = e.target.closest('tr').dataset.id;
      const field = e.target.dataset.volumeField;
      const value = e.target.value === '' ? null : Number(e.target.value);
      try {
        await api(`/products/${id}`, { method: 'PUT', body: JSON.stringify({ [field]: value }) });
        await loadProductsAdminTable();
      } catch (err) {
        alert('Не удалось сохранить объём: ' + err.message);
      }
    });
  });
  // Категория Kaspi — кнопка открывает панель поиска (см. openCategoryPicker).
  tbody.querySelectorAll('button.kaspi-category-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const productId = btn.dataset.productId;
      openCategoryPicker(btn, (categoryName) => saveCategorySelection(productId, categoryName), btn.dataset.productName);
    });
  });
  tbody.querySelectorAll('input[data-field="active"]').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const id = e.target.closest('tr').dataset.id;
      try {
        await api(`/products/${id}`, { method: 'PUT', body: JSON.stringify({ active: e.target.checked }) });
        await loadProductsAdminTable();
      } catch (err) {
        alert('Не удалось изменить статус: ' + err.message);
        e.target.checked = !e.target.checked;
      }
    });
  });
  tbody.querySelectorAll('button[data-action="delete"]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      const id = e.target.closest('tr').dataset.id;
      if (!confirm('Удалить товар?')) return;
      try {
        await api(`/products/${id}`, { method: 'DELETE' });
        await loadProductsAdminTable();
      } catch (err) {
        alert('Не удалось удалить товар: ' + err.message);
      }
    });
  });
}

function updateProductsSelectedCount() {
  const el = document.getElementById('productsSelectedCount');
  if (el) el.textContent = `Выбрано: ${selectedProductIds.size}`;

  // Счётчик "в продаже" — считается ПО ТЕКУЩЕЙ выбранной площадке (кнопки
  // Kaspi/Ozon/WB вверху), не всегда по Kaspi. При "Всё вместе" показываем
  // по Kaspi как наиболее часто интересующей площадке (там же и главные
  // проблемы с ручным статусом). Это НЕ живой статус с самой площадки (у
  // Kaspi/WB нет такого API-метода) — при изменении переключателя
  // "Активен" число сразу обновится, но реальную рассинхронизацию с
  // кабинетом может показать только сам продавец, переключив статус вручную.
  const countEl = document.getElementById('productsInSaleCount');
  if (countEl) {
    const mp = state.marketplace || 'KASPI';
    const articleField = mp === 'KASPI' ? 'kaspiSku' : mp === 'OZON' ? 'ozonOfferId' : mp === 'TEEZ' ? 'teezSku' : 'wbArticle';
    const mpProducts = allProductsCache.filter((p) => p[articleField]);
    const inSale = mpProducts.filter((p) => p.active !== false).length;
    countEl.textContent = `${inSale} в продаже (${mpLabel(mp)})`;
  }
}

function renderProductsPagination(totalPages, totalCount) {
  const el = document.getElementById('productsPagination');
  if (!el) return;
  if (totalPages <= 1) { el.innerHTML = ''; return; }

  const btn = (label, page, disabled, active) =>
    `<button class="btn btn--ghost" data-page="${page}" ${disabled ? 'disabled' : ''} style="padding:6px 12px;min-width:36px;${active ? 'background:var(--primary);color:#fff' : ''}">${label}</button>`;

  let pages = [];
  // Не более 7 кнопок с номерами страниц — с многоточиями по краям для очень длинных списков.
  if (totalPages <= 7) {
    pages = Array.from({ length: totalPages }, (_, i) => i + 1);
  } else if (productsCurrentPage <= 4) {
    pages = [1, 2, 3, 4, 5, '…', totalPages];
  } else if (productsCurrentPage >= totalPages - 3) {
    pages = [1, '…', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
  } else {
    pages = [1, '…', productsCurrentPage - 1, productsCurrentPage, productsCurrentPage + 1, '…', totalPages];
  }

  el.innerHTML = `
    <span style="font-size:12px;color:var(--text-faint);margin-right:8px">Всего: ${fmt.format(totalCount)}</span>
    ${btn('← Назад', productsCurrentPage - 1, productsCurrentPage === 1, false)}
    ${pages.map((p) => (p === '…' ? `<span style="padding:0 4px;color:var(--text-faint)">…</span>` : btn(String(p), p, false, p === productsCurrentPage))).join('')}
    ${btn('Далее →', productsCurrentPage + 1, productsCurrentPage === totalPages, false)}
  `;

  el.querySelectorAll('button[data-page]').forEach((b) => {
    b.addEventListener('click', () => {
      productsCurrentPage = Number(b.dataset.page);
      renderProductsAdminTable();
      document.getElementById('productsAdminTable')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
}

// =====================================================================
// ФИНАНСЫ
// =====================================================================
let expenseFormWired = false;

function wireExpenseFormOnce() {
  if (expenseFormWired) return;
  expenseFormWired = true;
  const dateInput = document.querySelector('#expenseForm input[name="date"]');
  if (dateInput) dateInput.value = todayISO();

  document.getElementById('expenseForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      marketplace: fd.get('marketplace'),
      date: fd.get('date'),
      amount: Number(fd.get('amount')),
      note: fd.get('note') || undefined,
    };
    await api('/expenses/ad-spend', { method: 'POST', body: JSON.stringify(payload) });
    e.target.reset();
    dateInput.value = todayISO();
    await loadFinancePage();
  });
}

async function loadFinancePage() {
  wireExpenseFormOnce();
  const summary = await fetchSummary();
  renderWaterfall(summary);
  await Promise.all([loadByProductFinance(), loadExpenses()]);
}

async function loadByProductFinance() {
  const data = await api(`/analytics/by-product?${qs({ from: state.from, to: state.to, marketplace: state.marketplace })}`);
  const tbody = document.querySelector('#productsTable tbody');
  const tfoot = document.querySelector('#productsTable tfoot');
  if (!data.length) {
    tbody.innerHTML = `<tr><td colspan="13" style="color:var(--text-faint)">Нет данных за период</td></tr>`;
    tfoot.innerHTML = '';
    return;
  }
  tbody.innerHTML = data.map((p) => `
    <tr>
      <td class="name-cell">${p.name}</td>
      <td class="num">${fmt.format(p.quantity)}</td>
      <td class="num">${fmtMoney(p.avgPrice)}</td>
      <td class="num">${fmtMoney(p.revenue)}</td>
      <td class="num">${fmtMoney(p.cogs)}</td>
      <td class="num">${fmtMoney(p.commission)}${p.commissionRate ? ` <span style="color:var(--text-faint);font-size:10px">(${p.commissionRate}%)</span>` : ''}</td>
      <td class="num">${fmtMoney(p.logistics)}</td>
      <td class="num">${fmtMoney(p.adSpend)}</td>
      <td class="num ${p.netProfit >= 0 ? 'pos' : 'neg'}">${fmtMoney(p.netProfit)}</td>
      <td class="num ${p.marginPct >= 0 ? 'pos' : 'neg'}">${fmtPct(p.marginPct)}</td>
      <td class="num">${fmtMoney(p.tax)}${p.taxRatePct ? ` <span style="color:var(--text-faint);font-size:10px">(${p.taxRatePct}%)</span>` : ''}</td>
      <td class="num ${p.payout >= 0 ? 'pos' : 'neg'}">${fmtMoney(p.payout)}</td>
      <td class="num ${p.marginAfterTaxPct >= 0 ? 'pos' : 'neg'}">${fmtPct(p.marginAfterTaxPct)}</td>
    </tr>
  `).join('');

  // Строка "Итого" — суммы по всем денежным колонкам. Средняя цена и маржа
  // считаются заново от суммарных чисел (не среднее из строк — так корректнее).
  // Сумма "tax" по всем товарам здесь СХОДИТСЯ с summary.taxAmount на карточках
  // выше — обе считаются от одной и той же выручки с одной и той же ставкой.
  const totals = data.reduce((acc, p) => ({
    quantity: acc.quantity + p.quantity,
    revenue: acc.revenue + p.revenue,
    cogs: acc.cogs + p.cogs,
    commission: acc.commission + p.commission,
    logistics: acc.logistics + p.logistics,
    adSpend: acc.adSpend + p.adSpend,
    netProfit: acc.netProfit + p.netProfit,
    tax: acc.tax + p.tax,
    payout: acc.payout + p.payout,
  }), { quantity: 0, revenue: 0, cogs: 0, commission: 0, logistics: 0, adSpend: 0, netProfit: 0, tax: 0, payout: 0 });
  const totalMarginPct = totals.revenue > 0 ? (totals.netProfit / totals.revenue) * 100 : 0;
  const totalMarginAfterTaxPct = totals.revenue > 0 ? (totals.payout / totals.revenue) * 100 : 0;
  const totalAvgPrice = totals.quantity > 0 ? totals.revenue / totals.quantity : 0;

  tfoot.innerHTML = `
    <tr>
      <td>Итого</td>
      <td class="num">${fmt.format(totals.quantity)}</td>
      <td class="num">${fmtMoney(totalAvgPrice)}</td>
      <td class="num">${fmtMoney(totals.revenue)}</td>
      <td class="num">${fmtMoney(totals.cogs)}</td>
      <td class="num">${fmtMoney(totals.commission)}</td>
      <td class="num">${fmtMoney(totals.logistics)}</td>
      <td class="num">${fmtMoney(totals.adSpend)}</td>
      <td class="num ${totals.netProfit >= 0 ? 'pos' : 'neg'}">${fmtMoney(totals.netProfit)}</td>
      <td class="num ${totalMarginPct >= 0 ? 'pos' : 'neg'}">${fmtPct(totalMarginPct)}</td>
      <td class="num">${fmtMoney(totals.tax)}</td>
      <td class="num ${totals.payout >= 0 ? 'pos' : 'neg'}">${fmtMoney(totals.payout)}</td>
      <td class="num ${totalMarginAfterTaxPct >= 0 ? 'pos' : 'neg'}">${fmtPct(totalMarginAfterTaxPct)}</td>
    </tr>
  `;
}

async function loadExpenses() {
  const items = await api(`/expenses/ad-spend?${qs({ from: state.from, to: state.to })}`);
  const tbody = document.querySelector('#expensesTable tbody');
  if (!items.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--text-faint)">Расходы не добавлены</td></tr>`;
    return;
  }
  tbody.innerHTML = items.map((i) => `
    <tr data-id="${i.id}">
      <td>${new Date(i.date).toLocaleDateString('ru-RU')}</td>
      <td><span class="mp-tag"><i class="dot dot--${i.marketplace.toLowerCase()}"></i>${mpLabel(i.marketplace)}</span></td>
      <td class="num">${fmtMoney(i.amount)}</td>
      <td class="name-cell">${i.note ?? ''}</td>
      <td><button class="link-btn" data-action="delete">✕</button></td>
    </tr>
  `).join('');

  tbody.querySelectorAll('button[data-action="delete"]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      const id = e.target.closest('tr').dataset.id;
      await api(`/expenses/ad-spend/${id}`, { method: 'DELETE' });
      await loadFinancePage();
    });
  });
}

// =====================================================================
// ОТЗЫВЫ
// =====================================================================
let reviewsBtnWired = false;

function wireReviewsButtonOnce() {
  if (reviewsBtnWired) return;
  reviewsBtnWired = true;
  document.getElementById('refreshReviewsBtn').addEventListener('click', async () => {
    const btn = document.getElementById('refreshReviewsBtn');
    btn.textContent = '…'; btn.disabled = true;
    try {
      await api('/reviews/refresh-all', { method: 'POST' });
      await loadReviewsPage();
    } finally {
      btn.textContent = '↻ Обновить всё'; btn.disabled = false;
    }
  });
}

// ===== My Market: вопросы покупателей и отзывы приложения =====
let mmQaWired = false;
function mmWireQaOnce() {
  if (mmQaWired) return;
  mmQaWired = true;
  document.getElementById('mmQOnlyUnanswered')?.addEventListener('change', () => mmLoadQuestions());
  document.getElementById('mmReviewsByReports')?.addEventListener('change', () => mmLoadShopReviews());
}
async function mmLoadQuestions() {
  const box = document.getElementById('mmQuestionsList');
  if (!box) return;
  const only = document.getElementById('mmQOnlyUnanswered')?.checked;
  let rows = [];
  try { rows = await api('/shop-admin/questions' + (only ? '?status=unanswered' : '')); } catch (e) { box.innerHTML = `<p style="color:#DC2626">${mmEsc(e.message)}</p>`; return; }
  if (!rows.length) { box.innerHTML = '<p style="color:var(--text-faint)">Вопросов пока нет</p>'; return; }
  box.innerHTML = rows.map((q) => `
    <div class="mm-q" data-id="${q.id}" style="border:1px solid var(--border,#e5e7eb);border-radius:10px;padding:12px;margin-bottom:10px;${q.hidden ? 'opacity:.55' : ''}">
      <div style="font-size:12px;color:var(--text-faint)">${mmEsc(q.productName)}${q.article ? ' · арт. ' + mmEsc(q.article) : ''} · ${new Date(q.createdAt).toLocaleString('ru-RU')} · ${mmEsc(q.authorName || 'Имя скрыто')}${q.hidden ? ' · скрыт' : ''}</div>
      <div style="margin:6px 0;font-weight:600">${mmEsc(q.text)}</div>
      <textarea rows="3" style="width:100%;box-sizing:border-box" placeholder="Ответ My Market Manager">${mmEsc(q.answer || '')}</textarea>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;align-items:center">
        <button class="btn" data-a="save">Сохранить ответ</button>
        <button class="btn btn--ghost" data-a="ai">Ответить ИИ заново</button>
        <button class="btn btn--ghost" data-a="hide">${q.hidden ? 'Показать' : 'Скрыть'}</button>
        <button class="btn btn--ghost" data-a="del" style="color:#DC2626">Удалить</button>
        <span style="font-size:12px;color:var(--text-faint)">${q.answer ? (q.answeredBy === 'admin' ? 'ответ ваш' : 'ответ ИИ') : 'без ответа'}</span>
      </div>
    </div>`).join('');
  box.querySelectorAll('.mm-q').forEach((el) => {
    const id = el.dataset.id;
    const q = rows.find((r) => r.id === id);
    el.querySelectorAll('button[data-a]').forEach((btn) => btn.addEventListener('click', async () => {
      const a = btn.dataset.a;
      btn.disabled = true;
      try {
        if (a === 'save') await api(`/shop-admin/questions/${id}`, { method: 'PATCH', body: JSON.stringify({ answer: el.querySelector('textarea').value }) });
        if (a === 'ai') await api(`/shop-admin/questions/${id}/regenerate`, { method: 'POST' });
        if (a === 'hide') await api(`/shop-admin/questions/${id}`, { method: 'PATCH', body: JSON.stringify({ hidden: !q.hidden }) });
        if (a === 'del') { if (!confirm('Удалить вопрос насовсем?')) return; await api(`/shop-admin/questions/${id}`, { method: 'DELETE' }); }
        await mmLoadQuestions();
      } catch (e) { alert(e.message); } finally { btn.disabled = false; }
    }));
  });
}
async function mmLoadShopReviews() {
  const box = document.getElementById('mmShopReviewsList');
  if (!box) return;
  const byReports = document.getElementById('mmReviewsByReports')?.checked;
  let rows = [];
  try { rows = await api('/shop-admin/shop-reviews' + (byReports ? '?sort=reports' : '')); } catch (e) { box.innerHTML = `<p style="color:#DC2626">${mmEsc(e.message)}</p>`; return; }
  if (!rows.length) { box.innerHTML = '<p style="color:var(--text-faint)">Отзывов пока нет</p>'; return; }
  box.innerHTML = rows.map((r) => `
    <div data-id="${r.id}" style="border:1px solid var(--border,#e5e7eb);border-radius:10px;padding:12px;margin-bottom:10px">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <b>${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</b>
        <span>${mmEsc(r.name)}</span>
        <span style="font-size:12px;color:var(--text-faint)">${mmEsc(r.productName)} · ${new Date(r.date).toLocaleDateString('ru-RU')}</span>
        <span style="margin-left:auto;font-size:12px;${r.reports ? 'color:#DC2626;font-weight:700' : 'color:var(--text-faint)'}">жалоб: ${r.reports}</span>
      </div>
      <div style="margin:6px 0;white-space:pre-line">${mmEsc(r.text || '')}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap">${(r.photos || []).map((u) => `<a href="${mmEsc(u)}" target="_blank" rel="noopener"><img src="${mmEsc(u)}" style="width:56px;height:56px;object-fit:cover;border-radius:6px"></a>`).join('')}${r.video ? `<a href="${mmEsc(r.video)}" target="_blank" rel="noopener">▶ видео</a>` : ''}</div>
      <button class="btn btn--ghost" data-a="del" style="color:#DC2626;margin-top:6px">Удалить отзыв</button>
    </div>`).join('');
  box.querySelectorAll('button[data-a="del"]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!confirm('Удалить отзыв насовсем?')) return;
    const id = btn.closest('[data-id]').dataset.id;
    try { await api(`/shop-admin/shop-reviews/${id}`, { method: 'DELETE' }); await mmLoadShopReviews(); } catch (e) { alert(e.message); }
  }));
}

async function loadReviewsPage() {
  wireReviewsButtonOnce();
  mmWireQaOnce();
  mmLoadQuestions();
  mmLoadShopReviews();
  const reviews = await api('/reviews');
  const tbody = document.querySelector('#reviewsTable tbody');
  if (!reviews.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--text-faint)">Добавь ссылку на Kaspi в разделе «Демпинг», чтобы видеть отзывы</td></tr>`;
    return;
  }
  tbody.innerHTML = reviews.map((r) => `
    <tr data-id="${r.id}">
      <td class="name-cell">${r.name}</td>
      <td class="num">${r.kaspiRating ?? '—'}</td>
      <td class="num">${r.kaspiReviewCount ?? '—'}</td>
      <td>${r.reviewsUpdatedAt ? new Date(r.reviewsUpdatedAt).toLocaleString('ru-RU') : '—'}</td>
      <td><button class="link-btn" data-action="refresh">↻</button></td>
    </tr>
  `).join('');

  tbody.querySelectorAll('button[data-action="refresh"]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      const id = e.target.closest('tr').dataset.id;
      btn.textContent = '…';
      await api(`/reviews/${id}/refresh`, { method: 'POST' });
      await loadReviewsPage();
    });
  });
}

// =====================================================================
// КАЛЬКУЛЯТОР МАРЖИ
// =====================================================================
let marginFormWired = false;
let lastMarginPayload = null; // последний запрос — переиспользуется слайдером "что если"

function buildMarginPayload(fd, priceOverride) {
  return {
    price: priceOverride ?? Number(fd.get('price')),
    price1688: Number(fd.get('price1688')) || 0,
    cargoRatePerKg: Number(fd.get('cargoRatePerKg')) || 0,
    packagingCost: Number(fd.get('packagingCost')) || 0,
    weightKg: Number(fd.get('weightKg')) || 0.5,
    kaspiTopCategory: fd.get('kaspiTopCategory'),
    deliveryZone: fd.get('deliveryZone'),
    targetMarginPct: Number(fd.get('targetMarginPct')) || 20,
  };
}

function renderMarginResult(result) {
  const verdictIsBuy = result.verdict === 'BUY';
  const verdictColor = verdictIsBuy ? 'var(--accent)' : 'var(--loss)';
  const verdictBg = verdictIsBuy ? 'var(--accent-soft)' : 'var(--loss-soft)';

  document.getElementById('marginCalcResult').innerHTML = `
    <div style="display:flex;gap:20px;margin-top:16px;flex-wrap:wrap">
      <div style="flex:1 1 220px;background:${verdictBg};border-radius:10px;padding:18px;">
        <div style="font-family:var(--font-display);font-size:20px;font-weight:700;color:${verdictColor}">
          ${verdictIsBuy ? '✓ Брать' : '✕ Не брать'}
        </div>
        <div style="font-size:13px;color:var(--text-muted);margin-top:4px">прибыль ${fmtMoney(result.netProfit)} с единицы</div>
        <div style="margin-top:14px;font-size:12.5px;color:var(--text-muted)">
          Категория: <strong style="color:var(--text)">${result.kaspiTopCategory ?? '—'}</strong>${result.commissionRate != null ? ` · комиссия ${result.commissionRate}%` : ''}
        </div>
        <div style="font-size:12.5px;color:var(--text-muted);margin-top:4px">
          Цель ${result.targetMarginPct}% —
          <strong style="color:${result.goalReached ? 'var(--accent)' : 'var(--loss)'}">${result.goalReached ? 'достигнута ✓' : `не достигнута (сейчас ${result.marginPct}%)`}</strong>
        </div>
      </div>

      <div style="flex:1 1 260px;background:var(--bg);border-radius:10px;padding:18px;font-family:var(--font-mono);font-size:13px">
        <div style="display:flex;justify-content:space-between;padding:4px 0"><span>Цена Kaspi</span><span>${fmtMoney(result.price)}</span></div>
        <div style="display:flex;justify-content:space-between;padding:4px 0;color:var(--loss)"><span>− Комиссия Kaspi${result.commissionRate != null ? ` (${result.commissionRate}%)` : ''}</span><span>−${fmtMoney(result.commission)}</span></div>
        <div style="display:flex;justify-content:space-between;padding:4px 0;color:var(--loss)"><span>− Логистика Kaspi</span><span>−${fmtMoney(result.logistics)}</span></div>
        <div style="display:flex;justify-content:space-between;padding:4px 0;color:var(--loss)" title="1688: ${fmtMoney(result.price1688)} · карго: ${fmtMoney(result.cargoCost)} · упаковка: ${fmtMoney(result.packagingCost)}">
          <span>− Себестоимость</span><span>−${fmtMoney(result.costPrice)}</span>
        </div>
        <div style="font-size:11px;color:var(--text-faint);padding:0 0 8px">
          1688: ${fmtMoney(result.price1688)} · карго: ${fmtMoney(result.cargoCost)} · упаковка: ${fmtMoney(result.packagingCost)}
        </div>
        <div style="display:flex;justify-content:space-between;padding:8px 0 0;border-top:1px solid var(--border);font-weight:600;color:${verdictColor}">
          <span>= Прибыль</span><span>${fmtMoney(result.netProfit)} (${result.marginPct}%)</span>
        </div>
      </div>
    </div>

    <div class="panel" style="margin-top:16px;background:var(--bg)">
      <div class="panel__head"><h2>Что если уронить цену под демпинг</h2></div>
      <input type="range" id="marginWhatIfSlider" min="${Math.round(result.price * 0.5)}" max="${result.price}" value="${result.price}" style="width:100%" />
      <div id="marginWhatIfResult" style="display:flex;justify-content:space-between;margin-top:8px;font-family:var(--font-mono);font-size:13px">
        <span>при ${fmtMoney(result.price)}</span>
        <span>маржа <strong class="${result.marginPct >= 0 ? 'pos' : 'neg'}">${result.marginPct}%</strong></span>
      </div>
    </div>
  `;

  const slider = document.getElementById('marginWhatIfSlider');
  let debounceTimer;
  slider.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    const price = Number(slider.value);
    debounceTimer = setTimeout(async () => {
      if (!lastMarginPayload) return;
      const whatIfResult = await api('/margin-calculator/calculate', {
        method: 'POST',
        body: JSON.stringify({ ...lastMarginPayload, price }),
      });
      document.getElementById('marginWhatIfResult').innerHTML = `
        <span>при ${fmtMoney(price)}</span>
        <span>маржа <strong class="${whatIfResult.marginPct >= 0 ? 'pos' : 'neg'}">${whatIfResult.marginPct}%</strong></span>
      `;
    }, 250);
  });
}

function wireMarginFormOnce() {
  if (marginFormWired) return;
  marginFormWired = true;

  document.getElementById('marginModeSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#marginModeSeg button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    document.getElementById('marginScrapeForm').style.display = btn.dataset.mode === 'link' ? 'flex' : 'none';
  });

  document.getElementById('marginScrapeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = new FormData(e.target).get('url');
    const btn = e.target.querySelector('button');
    btn.textContent = '…'; btn.disabled = true;
    try {
      const info = await api('/margin-calculator/scrape', { method: 'POST', body: JSON.stringify({ url }) });
      if (info.price) document.querySelector('#marginCalcForm input[name="price"]').value = info.price;
    } catch (err) {
      alert('Не удалось прочитать страницу: ' + err.message);
    } finally {
      btn.textContent = 'Заполнить цену'; btn.disabled = false;
    }
  });

  document.getElementById('marginCalcForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = buildMarginPayload(fd);
    lastMarginPayload = payload;
    try {
      const result = await api('/margin-calculator/calculate', { method: 'POST', body: JSON.stringify(payload) });
      renderMarginResult({ ...result, kaspiTopCategory: payload.kaspiTopCategory });
    } catch (err) {
      alert('Не удалось посчитать: ' + err.message);
    }
  });
}

async function loadMarginPage() {
  wireMarginFormOnce();
  await loadKaspiCategoriesIntoSelect(document.getElementById('marginCategorySelect'));
}

// =====================================================================
// НИШИ (только Kaspi — MVP)
// =====================================================================
let nicheFormWired = false;

function nicheVerdictLabel(verdict) {
  if (verdict === 'strong') return { text: '✓ Сильная ниша', color: 'var(--accent)' };
  if (verdict === 'medium') return { text: '~ Средняя ниша', color: 'var(--warn)' };
  if (verdict === 'weak') return { text: '✕ Слабая ниша', color: 'var(--loss)' };
  return { text: '? Недостаточно данных', color: 'var(--text-faint)' };
}

function renderNicheResult(r) {
  const v = nicheVerdictLabel(r.verdict);
  const el = document.getElementById('nicheResult');

  const ownBlock = r.isOwnProduct && r.ownProductExactData ? `
    <div class="panel" style="border-color:rgba(22,163,74,0.35);background:var(--accent-soft)">
      <div class="panel__head"><h2>✓ Этот артикул уже есть в твоём каталоге</h2></div>
      <p class="panel__hint">Ниже — точные цифры из реальной юнит-экономики (не оценка).</p>
      <div class="kpi-grid">
        ${kpiCardsHtml([
          { label: 'Твоя цена', value: r.ownProductExactData.referencePrice != null ? fmtMoney(r.ownProductExactData.referencePrice) : '—' },
          { label: 'Комиссия', value: r.ownProductExactData.estCommission != null ? fmtMoney(r.ownProductExactData.estCommission) : '—' },
          { label: 'Логистика', value: r.ownProductExactData.estLogistics != null ? fmtMoney(r.ownProductExactData.estLogistics) : '—' },
          { label: 'Налог', value: r.ownProductExactData.estTax != null ? fmtMoney(r.ownProductExactData.estTax) : '—' },
          { label: 'К выводу с 1 шт', value: r.ownProductExactData.estPayout != null ? fmtMoney(r.ownProductExactData.estPayout) : '—', cls: (r.ownProductExactData.estPayout ?? 0) >= 0 ? 'pos' : 'neg', accent: true },
          { label: 'Маржа после налога', value: r.ownProductExactData.estMarginAfterTaxPct != null ? fmtPct(r.ownProductExactData.estMarginAfterTaxPct) : '—' },
        ])}
      </div>
    </div>
  ` : '';

  el.innerHTML = `
    ${ownBlock}
    <div class="panel">
      <div class="panel__head">
        <h2>${r.productName || 'Товар не распознан'}</h2>
        <span style="font-weight:700;color:${v.color}">${v.text}</span>
      </div>
      <p class="panel__hint">${r.verdictReason}</p>
      <p class="panel__hint" style="color:var(--warn)">⚠ ${r.dataQualityWarning}</p>

      <div class="kpi-grid">
        ${kpiCardsHtml([
          { label: 'Категория', value: r.category || '—' },
          { label: 'Продавцов на карточке', value: r.sellerCount ?? '—' },
          { label: 'Диапазон цен', value: (r.priceMin != null && r.priceMax != null) ? `${fmtMoney(r.priceMin)} – ${fmtMoney(r.priceMax)}` : '—' },
          { label: 'Рейтинг / отзывов', value: r.ratingValue != null ? `${r.ratingValue} ⭐ (${r.reviewCount ?? 0})` : '—' },
        ])}
      </div>

      <div class="panel__head" style="margin-top:20px"><h2>Оценка за 30 дней (ориентировочно)</h2></div>
      <div class="kpi-grid">
        ${kpiCardsHtml([
          { label: 'Продано, шт (оценка)', value: r.estimatedMonthlySales ?? '—' },
          { label: 'Выручка (оценка)', value: r.estimatedMonthlyRevenue != null ? fmtMoney(r.estimatedMonthlyRevenue) : '—' },
          { label: `Комиссия (${r.commissionRatePct ?? '—'}%)`, value: r.estimatedMonthlyCommission != null ? fmtMoney(r.estimatedMonthlyCommission) : '—' },
          { label: 'Логистика (оценка)', value: r.estimatedMonthlyLogistics != null ? fmtMoney(r.estimatedMonthlyLogistics) : '—' },
          { label: `Налог ИП ${r.taxRatePct}%`, value: r.estimatedMonthlyTax != null ? fmtMoney(r.estimatedMonthlyTax) : '—' },
          { label: 'Чистая прибыль (оценка)', value: r.estimatedMonthlyNetProfit != null ? fmtMoney(r.estimatedMonthlyNetProfit) : '—', cls: (r.estimatedMonthlyNetProfit ?? 0) >= 0 ? 'pos' : 'neg', accent: true },
        ])}
      </div>
    </div>
  `;
}

function wireNicheFormOnce() {
  if (nicheFormWired) return;
  nicheFormWired = true;

  document.getElementById('nicheAnalyzeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = new FormData(e.target).get('input');
    const btn = e.target.querySelector('button[type="submit"]');
    const originalText = btn.textContent;
    btn.textContent = '…'; btn.disabled = true;
    document.getElementById('nicheResult').innerHTML = `<p class="panel__hint">Читаю страницу товара на kaspi.kz…</p>`;
    try {
      const result = await api('/niches/analyze', { method: 'POST', body: JSON.stringify({ input }) });
      renderNicheResult(result);
    } catch (err) {
      document.getElementById('nicheResult').innerHTML = '';
      alert('Не удалось проанализировать: ' + err.message);
    } finally {
      btn.textContent = originalText; btn.disabled = false;
    }
  });
}

// =====================================================================
// MY MARKET (канал APP) — кабинет продавца: Главная / Товары / Цены и
// акции / Заказы / Финансы / Загрузка Excel. Везде — ТОЛЬКО данные
// ShopOrder/Product.shop* (канал APP), никогда не подмешиваются цифры
// Kaspi/Ozon/WB.
// =====================================================================
let myMarketTabWired = false;
let myMarketProductsCache = [];
let myMarketChartInstance = null;
let myMarketEditingProductId = null;

const MY_MARKET_TABS = ['home', 'products', 'catalog', 'showcases', 'prices', 'wow', 'orders', 'returns', 'analytics', 'couriers', 'finance', 'upload', 'i18n'];

function wireMyMarketTabsOnce() {
  if (myMarketTabWired) return;
  myMarketTabWired = true;

  document.getElementById('mymarketTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    switchMyMarketTab(btn.dataset.tab);
  });

  document.getElementById('mymarketOrderStatusTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#mymarketOrderStatusTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    document.getElementById('mmWaybillsZipStatus').innerHTML = ''; // сообщение про прошлую пачку неактуально для другой вкладки
    document.getElementById('mmOrdersSearch').value = '';
    loadMyMarketOrders();
  });
  document.getElementById('mmOrdersSearch').addEventListener('input', () => renderMyMarketOrdersTable());
  document.getElementById('mmOrdersSelectAll').addEventListener('change', (e) => {
    const box = e.target;
    document.querySelectorAll('#mymarketOrdersTable tbody input[data-order-select]').forEach((cb) => {
      cb.checked = box.checked;
      if (box.checked) myMarketSelectedOrderIds.add(cb.dataset.orderSelect);
      else myMarketSelectedOrderIds.delete(cb.dataset.orderSelect);
    });
    renderMyMarketOrdersTable();
  });
  document.getElementById('mmOrdersBulkArchiveBtn').addEventListener('click', runMyMarketOrdersBulkArchive);
  document.getElementById('mmOrdersBulkDeleteBtn').addEventListener('click', runMyMarketOrdersBulkDelete);
  document.getElementById('mmOrdersDispatchBtn').addEventListener('click', () => runMyMarketOrdersDelivery('dispatch'));
  document.getElementById('mmOrdersArriveBtn').addEventListener('click', () => runMyMarketOrdersDelivery('arrive'));

  // Кнопка больше не качает сразу — открывает список городов (14, как в
  // адресе профиля). Собственно скачивание — по клику на конкретный город.
  document.getElementById('mmDownloadWaybillsZipBtn').addEventListener('click', openMyMarketWaybillCities);
  document.getElementById('mmWaybillCitiesClose').addEventListener('click', () => {
    document.getElementById('mmWaybillCitiesOverlay').hidden = true;
  });

  document.getElementById('mymarketProductFilterTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#mymarketProductFilterTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    renderMyMarketProductsTable();
  });

  document.getElementById('mymarketProductsSearch').addEventListener('input', () => renderMyMarketProductsTable());

  // Массовый выбор товаров витрины. «Выбрать все» работает только по
  // строкам, которые сейчас видны (текущий фильтр + поиск).
  document.getElementById('mmProdSelectAll').addEventListener('change', (e) => {
    const box = e.target;
    document.querySelectorAll('#mymarketProductsTable tbody input[data-select-id]').forEach((cb) => {
      cb.checked = box.checked;
      if (box.checked) myMarketSelectedProductIds.add(cb.dataset.selectId);
      else myMarketSelectedProductIds.delete(cb.dataset.selectId);
    });
    renderMyMarketProductsTable();
  });
  // Словарь типов Ozon — подгружаем при раскрытии панели.
  document.getElementById('mmOzonMapPanel').addEventListener('toggle', (e) => {
    if (e.target.open) loadMyMarketOzonTypeMap().catch((err) => alert('Не удалось загрузить словарь: ' + err.message));
  });
  // Карточка: списки «Категория»/«Тип» и подсказки по названию.
  (() => {
    const form = document.getElementById('mymarketProductCardForm');
    form.elements.category.addEventListener('change', () => {
      myMarketCardCategoryTouched = true;
      const category = form.elements.category.value;
      const prevType = form.elements.type.value;
      const allowed = myMarketCatalog.find((c) => c.category === category)?.types ?? [];
      // Тип подтягивается только из выбранной категории; прежний остаётся, лишь если он оттуда же.
      const prevSub = form.elements.subcategory.value;
      const keepType = mmCanonTypes(category).concat(allowed).includes(prevType) ? prevType : '';
      fillMyMarketSubcategorySelect(category, mmCanonShelves(category).includes(prevSub) ? prevSub : '');
      fillMyMarketTypeSelect(category, keepType);
      mmSyncSubcategoryForType(category, keepType);
    });
    form.elements.type.addEventListener('change', () => {
      myMarketCardCategoryTouched = true;
      const isCustom = form.elements.type.value === MM_CUSTOM_TYPE_OPTION;
      mmShowCustomTypeField(isCustom);
      if (isCustom) form.elements.typeCustom.focus();
      else {
        mmSyncSubcategoryForType(form.elements.category.value, form.elements.type.value);
        mmUpdateTypeCanonNote(form.elements.category.value, form.elements.type.value);
      }
    });
    let hintTimer = null;
    form.elements.name.addEventListener('input', () => {
      clearTimeout(hintTimer);
      hintTimer = setTimeout(refreshMyMarketCardHints, 350);
    });
  })();
  document.getElementById('mmProdApplyNameCatsBtn').addEventListener('click', runMyMarketApplyNameCategories);

  // Вкладка «Варианты» карточки — поиск по уже загруженному списку, без
  // отдельного запроса к серверу.
  document.getElementById('mmVariantSearch').addEventListener('input', () => renderMyMarketVariantsTab());

  // Курьеры / Креаторы — переключатель справа вверху вкладки.
  document.getElementById('mmPeopleSwitch').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-people]');
    if (!btn) return;
    mmPeopleView = btn.dataset.people;
    document.querySelectorAll('#mmPeopleSwitch button').forEach((b) => b.classList.toggle('is-active', b === btn));
    document.getElementById('mmCouriersPane').hidden = mmPeopleView !== 'couriers';
    document.getElementById('mmCreatorsPane').hidden = mmPeopleView !== 'creators';
    if (mmPeopleView === 'creators') loadMmCreators();
    else { loadMyMarketCouriers(); loadMyMarketCourierApplications(); }
  });
  document.getElementById('mmCreatorTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-ctab]');
    if (!btn) return;
    mmCreatorTab = btn.dataset.ctab;
    document.querySelectorAll('#mmCreatorTabs button').forEach((b) => b.classList.toggle('is-active', b === btn));
    loadMmCreators();
  });
  document.getElementById('mmCreatorSearch').addEventListener('input', renderMmCreators);
  document.getElementById('mmCreatorCardClose').addEventListener('click', () => { document.getElementById('mmCreatorCardOverlay').hidden = true; });

  // Заявки курьеров: подвкладки «Заявки»/«Архив», поиск, пачечный перенос.
  document.getElementById('mmCourierAppSubTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#mmCourierAppSubTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    const isInviteTab = btn.dataset.apptab === 'invite';
    document.getElementById('mmCourierInvitePanel').hidden = !isInviteTab;
    document.getElementById('mmCourierAppListWrap').hidden = isInviteTab;
    if (isInviteTab) { loadMyMarketCourierInvites(); return; } // вкладка вакансий: форма + список отправленных
    document.getElementById('mmCourierAppSearch').value = '';
    loadMyMarketCourierApplications();
  });
  document.getElementById('mmCourierInviteSendBtn').addEventListener('click', runMyMarketSendCourierInvite);
  document.getElementById('mmCourierAppSearch').addEventListener('input', () => renderMyMarketCourierApplicationsTable());
  document.getElementById('mmCourierAppSelectAll').addEventListener('change', (e) => {
    const box = e.target;
    document.querySelectorAll('#mmCourierApplicationsTable tbody input[data-courierapp-select]').forEach((cb) => {
      cb.checked = box.checked;
      if (box.checked) myMarketSelectedCourierAppIds.add(cb.dataset.courierappSelect);
      else myMarketSelectedCourierAppIds.delete(cb.dataset.courierappSelect);
    });
    renderMyMarketCourierApplicationsTable();
  });
  document.getElementById('mmCourierAppBulkArchiveBtn').addEventListener('click', () => runMyMarketCourierAppBulkArchive(true));
  document.getElementById('mmCourierAppBulkRestoreBtn').addEventListener('click', () => runMyMarketCourierAppBulkArchive(false));
  document.getElementById('mmCourierAppBulkDeleteBtn').addEventListener('click', runMyMarketCourierAppBulkDelete);

  // Возвраты: подвкладки Ожидает/Одобренные/Отклонённые — фильтруют уже
  // загруженный список, без нового запроса к серверу.
  document.getElementById('mmReturnsStatusTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#mmReturnsStatusTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    renderMyMarketReturnsTable();
  });
  document.getElementById('mmSaveVariantsBtn').addEventListener('click', () => runMyMarketSaveVariants());
  document.getElementById('mmProdBulkArchiveBtn').addEventListener('click', () => runMyMarketArchive([...myMarketSelectedProductIds], true));
  document.getElementById('mmProdBulkRestoreBtn').addEventListener('click', () => runMyMarketArchive([...myMarketSelectedProductIds], false));
  document.getElementById('mmProdBulkDeleteBtn').addEventListener('click', () => runMyMarketRemove([...myMarketSelectedProductIds]));

  document.getElementById('mymarketDownloadTemplateBtn').addEventListener('click', downloadMyMarketTemplate);
  document.getElementById('mymarketDownloadTemplateBtn2').addEventListener('click', downloadMyMarketTemplate);
  document.getElementById('mymarketGoUploadBtn').addEventListener('click', () => switchMyMarketTab('upload'));
  document.getElementById('mymarketNewProductBtn').addEventListener('click', () => { myMarketCardShowcaseLink = null; openMyMarketNewProductCard(); });
  document.getElementById('mmOzonImportBtn').addEventListener('click', runMyMarketOzonImport);

  // --- Загрузка Excel: выбор файла (кнопка / перетаскивание) ---
  document.getElementById('mmChooseUploadFileBtn').addEventListener('click', () => document.getElementById('mymarketUploadFile').click());
  document.getElementById('mymarketUploadFile').addEventListener('change', (e) => {
    if (e.target.files[0]) handleMyMarketFileSelected(e.target.files[0]);
  });
  const uploadDropzone = document.getElementById('mmUploadDropzone');
  uploadDropzone.addEventListener('dragover', (e) => { e.preventDefault(); uploadDropzone.classList.add('is-dragover'); });
  uploadDropzone.addEventListener('dragleave', () => uploadDropzone.classList.remove('is-dragover'));
  uploadDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    uploadDropzone.classList.remove('is-dragover');
    if (e.dataTransfer.files[0]) handleMyMarketFileSelected(e.dataTransfer.files[0]);
  });
  // --- Экран проверки: отмена / подтверждение записи в базу ---
  document.getElementById('mmPreviewCancelBtn').addEventListener('click', resetMmUploadScreen);
  document.getElementById('mmPreviewConfirmBtn').addEventListener('click', confirmMmUpload);

  // Карточка товара — модальное окно
  document.getElementById('mymarketProductCardClose').addEventListener('click', closeMyMarketProductCard);
  document.getElementById('mymarketProductCardCancel').addEventListener('click', closeMyMarketProductCard);
  document.getElementById('mymarketProductCardOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'mymarketProductCardOverlay') closeMyMarketProductCard();
  });
  document.getElementById('mymarketProductCardForm').addEventListener('submit', saveMyMarketProductCard);
  // Esc — тоже закрывает карточку (не было подключено, только крестик/
  // отмена/клик по фону). Реагируем только когда карточка реально открыта.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.getElementById('mymarketProductCardOverlay').hidden) {
      closeMyMarketProductCard();
    }
    if (e.key === 'Escape' && !document.getElementById('mmCourierCardOverlay').hidden) {
      closeCourierCard();
    }
  });

  // Карточка курьера — модальное окно
  document.getElementById('mmCourierCardClose').addEventListener('click', closeCourierCard);
  document.getElementById('mmReturnCardClose').addEventListener('click', () => { document.getElementById('mmReturnCardOverlay').hidden = true; });
  document.getElementById('mmReturnPhotoLightbox').addEventListener('click', () => { document.getElementById('mmReturnPhotoLightbox').hidden = true; });
  document.getElementById('mmCourierCardOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'mmCourierCardOverlay') closeCourierCard();
  });

  // Аналитика — период (7/30 дней) и три подвкладки. Период меняет то,
  // что грузится по факту нового запроса; подвкладки переключают, какая
  // из трёх уже загруженных (или ещё не загруженных) таблиц видна.
  document.getElementById('mmAnalyticsPeriodTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#mmAnalyticsPeriodTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    loadMyMarketAnalytics();
  });
  document.getElementById('mmAnalyticsSubTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#mmAnalyticsSubTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    const subtab = btn.dataset.subtab;
    document.getElementById('mmAnalyticsSearchTab').hidden = subtab !== 'search';
    document.getElementById('mmAnalyticsConversionTab').hidden = subtab !== 'conversion';
    document.getElementById('mmAnalyticsSeasonalityTab').hidden = subtab !== 'seasonality';
    document.getElementById('mmAnalyticsMapTab').hidden = subtab !== 'map';
    // у карты свой выбор периода — общий переключатель 7/30 дней ей не нужен
    document.getElementById('mmAnalyticsPeriodPanel').hidden = subtab === 'map';
    loadMyMarketAnalytics();
  });
  // Фильтр запросов — по мере ввода, без нового запроса к серверу (список
  // уже в кэше). Смена фильтра не трогает явный выбор строки, если он
  // всё ещё виден среди отфильтрованных — иначе подставляется первый.
  document.getElementById('mmSearchQueryFilter').addEventListener('input', () => renderMyMarketSearchAnalytics());

  // Курьеры — поиск (по мере ввода) и вкладки Активные/Заблокированные —
  // оба фильтруют уже загруженный список на клиенте, без нового запроса.
  document.getElementById('mymarketCouriersSearch').addEventListener('input', () => renderMyMarketCouriersTable());
  document.getElementById('mymarketCouriersStatusTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#mymarketCouriersStatusTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    myMarketSelectedCourierIds.clear(); // выбор не переезжает между «Активные»/«Заблокированные»
    renderMyMarketCouriersTable();
  });
  document.getElementById('mmCouriersSelectAll').addEventListener('change', (e) => {
    const rows = mmVisibleCourierRows();
    if (e.target.checked) rows.forEach((c) => myMarketSelectedCourierIds.add(c.id));
    else rows.forEach((c) => myMarketSelectedCourierIds.delete(c.id));
    renderMyMarketCouriersTable();
  });
  document.getElementById('mmCouriersBulkDeleteBtn').addEventListener('click', runMyMarketCouriersBulkDelete);

  // Вкладки внутри карточки товара (Информация/Характеристики/Медиа/Превью)
  document.getElementById('mymarketCardTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    switchMyMarketCardTab(btn.dataset.cardtab);
  });

  // --- Фото: выбор с компьютера/телефона ---
  document.getElementById('mmChoosePhotoBtn').addEventListener('click', () => document.getElementById('mmPhotoFileInput').click());
  document.getElementById('mmPhotoFileInput').addEventListener('change', (e) => {
    if (e.target.files.length) handleMyMarketPhotoFiles(e.target.files);
    e.target.value = '';
  });
  // --- Фото: перетаскивание в зону ---
  const photoDropzone = document.getElementById('mmPhotoDropzone');
  photoDropzone.addEventListener('dragover', (e) => { e.preventDefault(); photoDropzone.classList.add('is-dragover'); });
  photoDropzone.addEventListener('dragleave', () => photoDropzone.classList.remove('is-dragover'));
  photoDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    photoDropzone.classList.remove('is-dragover');
    if (e.dataTransfer.files.length) handleMyMarketPhotoFiles(e.dataTransfer.files);
  });
  // --- Фото: вставка URL ---
  document.getElementById('mmAddPhotoUrlBtn').addEventListener('click', () => {
    const input = document.getElementById('mmPhotoUrlInput');
    const url = input.value.trim();
    if (!url) return;
    if (myMarketCardImages.length >= 10) { alert('Можно не больше 10 фото'); return; }
    myMarketCardImages.push(url);
    renderMyMarketMediaGrid();
    input.value = '';
  });

  // Видео — ТОЛЬКО ссылка, файл не принимается (Vercel режет тело запроса
  // на своей стороне примерно на 4.5 МБ — видео такого размера практически
  // никогда не бывает, поэтому файловую загрузку для видео убрали совсем).
  document.getElementById('mmAddVideoUrlBtn').addEventListener('click', () => {
    const input = document.getElementById('mmVideoUrlInput');
    const url = input.value.trim();
    if (!url) return;
    myMarketCardVideo = url;
    renderMyMarketVideoPreview();
    input.value = '';
  });
  initMyMarketQtyDetails();
}

function switchMyMarketTab(tab) {
  document.querySelectorAll('#mymarketTabs button').forEach((b) => b.classList.remove('is-active'));
  document.querySelector(`#mymarketTabs button[data-tab="${tab}"]`)?.classList.add('is-active');
  MY_MARKET_TABS.forEach((t) => {
    const el = document.getElementById(`mymarket${t.charAt(0).toUpperCase() + t.slice(1)}Tab`);
    if (el) el.hidden = t !== tab;
  });
  if (tab === 'home') loadMyMarketHome();
  if (tab === 'products') {
    // По умолчанию при входе в «Товары» — «В продаже», а не «Все».
    document.querySelectorAll('#mymarketProductFilterTabs button').forEach((b) => b.classList.toggle('is-active', b.dataset.filter === 'active'));
    myMarketSelectedProductIds.clear();
    loadMyMarketProducts();
    mmWireViewTabs();
    if (mmProdView === 'shelves') loadMmShelves();
  }
  if (tab === 'catalog') loadMyMarketCatalog();
  if (tab === 'showcases') loadShowcases();
  if (tab === 'prices') loadMyMarketPrices();
  if (tab === 'wow') loadWowPage();
  if (tab === 'orders') loadMyMarketOrders();
  if (tab === 'returns') loadMyMarketReturns();
  if (tab === 'analytics') loadMyMarketAnalytics();
  if (tab === 'couriers') {
    window.loadProfileChanges?.();
    if (mmPeopleView === 'creators') loadMmCreators();
    else { loadMyMarketCouriers(); loadMyMarketCourierApplications(); }
  }
  if (tab === 'finance') loadMyMarketFinance();
  if (tab === 'i18n') mmLoadI18n();
}

// ---- Переводы витрины (товары и каталог) ----
let mmI18nWired = false;
let mmI18nCurrent = null;
async function mmLoadI18n() {
  if (!mmI18nWired) {
    mmI18nWired = true;
    document.getElementById('mmI18nRunBtn').addEventListener('click', async (e) => {
      const b = e.target; b.disabled = true; b.textContent = 'Переводим…';
      try { const r = await api('/shop-admin/i18n/run', { method: 'POST' }); alert(`Переведено товаров: ${r.products}, подписей каталога: ${r.labels}. Осталось: ${r.left >= 0 ? r.left : '—'}`); }
      catch (err) { alert(err.message); }
      finally { b.disabled = false; b.textContent = 'Перевести сейчас'; mmLoadI18n(); }
    });
    document.getElementById('mmI18nLoadBtn').addEventListener('click', mmOpenI18nProduct);
    document.getElementById('mmI18nLang').addEventListener('change', () => { if (mmI18nCurrent) mmRenderI18nEditor(); });
  }
  const box = document.getElementById('mmI18nStatus');
  try {
    const s = await api('/shop-admin/i18n/status');
    box.innerHTML = `<b>${s.translated}</b> из <b>${s.total}</b> товаров переведены · ждут: ${s.pending} · подписей каталога: ${s.labels}` + (s.aiReady ? '' : ' · <span style="color:#DC2626">нет ключа ИИ (ANTHROPIC_API_KEY)</span>');
  } catch (err) { box.textContent = err.message; }
}
async function mmOpenI18nProduct() {
  const sku = document.getElementById('mmI18nSku').value.trim();
  if (!sku) return;
  try { mmI18nCurrent = await api(`/shop-admin/products/${encodeURIComponent(sku)}/i18n`); mmRenderI18nEditor(); }
  catch (err) { document.getElementById('mmI18nEditor').innerHTML = `<p style="color:#DC2626">${mmEsc(err.message)}</p>`; }
}
function mmRenderI18nEditor() {
  const p = mmI18nCurrent; const lang = document.getElementById('mmI18nLang').value;
  const t = (p.i18n || {})[lang] || {};
  const manual = (p.manual || []).includes(lang);
  document.getElementById('mmI18nEditor').innerHTML = `
    <div style="font-size:12px;color:var(--text-faint)">По-русски: <b>${mmEsc(p.name)}</b></div>
    <label style="display:block;margin-top:8px">Название<input id="mmI18nName" style="width:100%" value="${mmEsc(t.name || '')}"></label>
    <label style="display:block;margin-top:8px">Описание<textarea id="mmI18nDesc" rows="6" style="width:100%">${mmEsc(t.description || '')}</textarea></label>
    <div style="display:flex;gap:8px;margin-top:8px;align-items:center">
      <button class="btn" id="mmI18nSave">Сохранить</button>
      <button class="btn btn--ghost" id="mmI18nReset">Вернуть автоперевод</button>
      <span style="font-size:12px;color:var(--text-faint)">${manual ? 'поправлено вручную' : (t.name ? 'автоперевод' : 'перевода ещё нет')}</span>
    </div>`;
  document.getElementById('mmI18nSave').onclick = async () => {
    try { const r = await api(`/shop-admin/products/${encodeURIComponent(p.sku)}/i18n`, { method: 'PUT', body: JSON.stringify({ lang, name: document.getElementById('mmI18nName').value, description: document.getElementById('mmI18nDesc').value }) }); p.i18n = r.i18n; p.manual = r.manual; mmRenderI18nEditor(); }
    catch (err) { alert(err.message); }
  };
  document.getElementById('mmI18nReset').onclick = async () => {
    if (!confirm('Вернуть автоперевод? Ручная правка этого языка будет заменена при следующем переводе.')) return;
    try { const r = await api(`/shop-admin/products/${encodeURIComponent(p.sku)}/i18n`, { method: 'PUT', body: JSON.stringify({ lang, reset: true }) }); p.manual = r.manual; mmRenderI18nEditor(); }
    catch (err) { alert(err.message); }
  };
}

// =====================================================================
// My Market → Товары → «Полки оптовиков» (как у Kaspi/Ozon, свои оптовики APP):
// товар витрины лежит на полке оптовика или на «Без оптовика»; у полки видно, сколько
// заказов пришло СЕГОДНЯ; накладные ZIP за период сверху, разложены по папкам городов.
// =====================================================================
let mmProdView = 'shelves';
let mmQuery = '';
let mmViewWired = false;
const mmShelf = { wholesalers: [], products: [], todayShelf: {}, periodShelf: {}, cities: [], open: new Set(), selected: new Set(), picked: new Set(), editing: null, adding: false, city: '', error: null, loading: false };

function mmWireViewTabs() {
  const apply = () => {
    document.querySelectorAll('#mmProdViewTabs button').forEach((b) => b.classList.toggle('is-active', b.dataset.view === mmProdView));
    document.getElementById('mmShelvesView').hidden = mmProdView !== 'shelves';
    document.querySelectorAll('[data-mm-table-view]').forEach((el) => { el.hidden = mmProdView !== 'table'; });
  };
  apply();
  if (mmViewWired) return;
  mmViewWired = true;
  const search = document.getElementById('mmShelfSearch');
  let st = null;
  search?.addEventListener('input', () => {
    clearTimeout(st);
    st = setTimeout(() => { mmQuery = search.value; renderMmShelves(); }, 200);
  });
  document.getElementById('mmProdViewTabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (!b) return;
    mmProdView = b.dataset.view;
    apply();
    if (mmProdView === 'shelves') loadMmShelves();
  });
}

function mmShelfQuery(extra) {
  const params = new URLSearchParams({ marketplace: 'APP', ...extra });
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  if (mmShelf.city) params.set('city', mmShelf.city);
  return params.toString();
}

async function loadMmShelves() {
  mmShelf.loading = true;
  renderMmShelves();
  try {
    const q = new URLSearchParams();
    if (state.from) q.set('from', state.from);
    if (state.to) q.set('to', state.to);
    const [ws, ov] = await Promise.all([api('/wholesalers'), api(`/wholesalers/app/overview?${q}`)]);
    mmShelf.wholesalers = ws.wholesalers.filter((w) => w.marketplace === 'APP');
    mmShelf.products = ov.products;
    mmShelf.todayShelf = ov.todayShelf || {};
    mmShelf.periodShelf = ov.periodShelf || {};
    mmShelf.cities = ov.cities || [];
    mmShelf.error = null;
  } catch (err) {
    mmShelf.error = err.message || String(err);
  }
  mmShelf.loading = false;
  renderMmShelves();
}

function mmStatus(text, kind) {
  const el = document.getElementById('mmShelfStatus');
  if (!el) return;
  el.style.color = kind === 'error' ? 'var(--loss)' : kind === 'warn' ? 'var(--warn)' : 'var(--text-muted)';
  el.textContent = text || '';
}

/** Квадратик с числом заказов полки за период сверху страницы (у каждого оптовика свой). */
function mmCountBox(key) {
  const p = mmShelf.periodShelf[key] || { orders: 0, qty: 0 };
  return `<div title="Заказов за период сверху страницы: ${p.orders}, штук: ${p.qty}" style="min-width:74px;text-align:center;border:1px solid var(--border,#d9d9d9);border-radius:8px;padding:4px 8px;line-height:1.15">
    <div style="font-size:17px;font-weight:700;${p.orders ? '' : 'color:var(--text-faint)'}">${fmt.format(p.orders)}</div>
    <div style="font-size:10.5px;color:var(--text-faint)">${wsPlural(p.orders, 'заказ', 'заказа', 'заказов')}</div></div>`;
}

function mmShelfHtml(key, title, w, products) {
  const t = mmShelf.todayShelf[key] || { orders: 0, qty: 0 };
  const open = mmShelf.open.has(key) || (Boolean(shelfMatcher(mmQuery)) && products.length > 0);
  const today = t.orders > 0
    ? `<span style="color:var(--loss);font-weight:600;margin-left:8px" title="Заказов сегодня / штук">+${t.orders} ${wsPlural(t.orders, 'заказ', 'заказа', 'заказов')} сегодня (${t.qty} шт.)</span>`
    : '';
  const editing = w && mmShelf.editing && mmShelf.editing.id === w.id;
  const head = editing
    ? `<form data-mm-edit-form="${wsEsc(w.id)}" class="inline-form" style="flex:1;gap:6px;flex-wrap:wrap">
         <input data-mm-f="firstName" placeholder="Имя" maxlength="60" value="${wsEsc(mmShelf.editing.firstName)}" required />
         <input data-mm-f="lastName" placeholder="Фамилия" maxlength="60" value="${wsEsc(mmShelf.editing.lastName)}" required />
         <input data-mm-f="phone" placeholder="Телефон (можно пустым)" maxlength="40" value="${wsEsc(mmShelf.editing.phone)}" />
         <button class="btn btn--accent" type="submit">Сохранить</button>
         <button class="btn btn--ghost" type="button" data-mm-edit-cancel="1">Отмена</button>
       </form>`
    : `<div style="flex:1;min-width:200px"><div style="font-weight:600;font-size:15px;${w && w.disabled ? 'color:var(--text-faint)' : ''}">${wsEsc(title)}${w && w.disabled ? ' <span style="color:var(--loss);font-size:12px;font-weight:600">· магазин отключён — в приложении нет в наличии</span>' : ''}${today}</div>
         <div style="font-size:12px;color:var(--text-faint)">${products.length ? `${products.length} ${wsPlural(products.length, 'товар', 'товара', 'товаров')}` : 'Полка пуста'}</div></div>`;
  const pickedHere = products.filter((p) => mmShelf.picked.has(p.id)).length;
  const allPicked = products.length > 0 && pickedHere === products.length;
  const rows = open ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px;font-size:12.5px">
      <span style="color:var(--text-muted)">Выбрано товаров: ${pickedHere}</span>
      <span>Количество:</span>
      <input type="number" min="0" step="1" data-mm-bulk-qty="${wsEsc(key)}" placeholder="например 7" style="width:110px" />
      <button class="btn btn--ghost" data-mm-bulk-apply="${wsEsc(key)}" ${pickedHere ? '' : 'disabled'}>Поставить выбранным</button>
      <button class="btn btn--ghost" data-mm-bulk-all="${wsEsc(key)}" ${products.length ? '' : 'disabled'}>Поставить всем на полке</button>
      <span style="margin-left:10px">Переместить выбранных к:</span>
      <select data-mm-bulk-target="${wsEsc(key)}" class="cost-input" style="max-width:240px">
        <option value="">— выберите оптовика —</option>
        ${key !== 'none' ? '<option value="__none__">Без оптовика</option>' : ''}
        ${mmShelf.wholesalers.filter((x) => x.id !== key).map((x) => `<option value="${wsEsc(x.id)}">${wsEsc(wsDisplayName(x))}${x.disabled ? ' (отключён)' : ''}</option>`).join('')}
      </select>
      <button class="btn btn--accent" data-mm-bulk-move="${wsEsc(key)}" ${pickedHere ? '' : 'disabled'}>Переместить</button>
    </div>
    <div class="table-wrap" style="margin-top:8px"><table class="table"><thead><tr>
      <th style="width:28px"><input type="checkbox" data-mm-pick-all="${wsEsc(key)}" ${allPicked ? 'checked' : ''} style="width:auto" title="Выбрать все товары полки" /></th>
      <th>Фото</th><th>Артикул</th><th>Название</th><th>Витрина</th><th class="num">Цена</th><th class="num">Остаток</th><th class="num">Сегодня</th><th>Полка</th></tr></thead><tbody>
      ${products.map((p) => `<tr>
        <td><input type="checkbox" data-mm-pick="${wsEsc(p.id)}" ${mmShelf.picked.has(p.id) ? 'checked' : ''} style="width:auto" /></td>
        <td>${p.image ? `<img src="${wsEsc(p.image)}" alt="" style="width:40px;height:40px;object-fit:cover;border-radius:6px" />` : ''}</td>
        <td>${wsEsc(p.sku)}</td>
        <td><div style="display:flex;gap:6px;align-items:flex-start"><button class="link-btn" data-mm-edit-product="${wsEsc(p.id)}" title="Редактировать карточку товара" aria-label="Редактировать" style="font-size:15px;line-height:1;padding:2px 4px;color:var(--accent)">✎</button><span>${wsEsc(p.name)}</span></div></td>
        <td>${mmShelfSaleCell(p)}</td>
        <td class="num">${p.price != null ? fmtMoney(p.price) : '—'}</td>
        <td class="num"><input type="number" min="0" step="1" data-mm-stock="${wsEsc(p.id)}" value="${p.stock ?? 0}" style="width:76px;text-align:right" title="Изменить остаток — сохраняется сразу" /></td>
        <td class="num" style="${p.todayQty ? 'color:var(--loss);font-weight:600' : 'color:var(--text-faint)'}">${p.todayQty ? `+${p.todayQty}` : '0'}</td>
        <td><select data-mm-move="${wsEsc(p.id)}" class="cost-input" style="max-width:220px">
          <option value="" ${!p.wholesalerId ? 'selected' : ''}>Без оптовика</option>
          ${mmShelf.wholesalers.map((x) => `<option value="${wsEsc(x.id)}" ${p.wholesalerId === x.id ? 'selected' : ''}>${wsEsc(wsDisplayName(x))}${x.disabled ? ' (отключён)' : ''}</option>`).join('')}
        </select></td></tr>`).join('') || '<tr><td colspan="9" style="color:var(--text-faint)">Товаров нет</td></tr>'}
    </tbody></table></div>` : '';
  return `<div style="border:1px solid var(--border,#e5e5e5);border-radius:8px;padding:10px 12px;margin-bottom:8px">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      ${w ? `<input type="checkbox" data-mm-select="${wsEsc(w.id)}" ${mmShelf.selected.has(w.id) ? 'checked' : ''} style="width:auto" />` : '<span style="width:13px"></span>'}
      ${head}
      ${!editing ? mmCountBox(key) : ''}
      ${w && !editing ? `<button class="btn btn--ghost" data-mm-enable="${wsEsc(w.id)}" data-on="${w.disabled ? '1' : '0'}" style="${w.disabled ? 'color:var(--accent)' : 'color:var(--loss)'}">${w.disabled ? 'Включить магазин' : 'Отключить магазин'}</button>
        <button class="btn btn--ghost" data-mm-rename="${wsEsc(w.id)}">Переименовать</button>` : ''}
      <button class="btn btn--ghost" data-mm-toggle="${wsEsc(key)}">${open ? 'Скрыть товары' : 'Показать товары'}</button>
    </div>${rows}</div>`;
}

function renderMmShelves() {
  const root = document.getElementById('mmShelvesRoot');
  if (!root) return;
  if (mmShelf.loading && !mmShelf.products.length) { root.innerHTML = '<p class="panel__hint">Загружаю полки…</p>'; return; }
  if (mmShelf.error) { root.innerHTML = `<p style="color:var(--loss)">Не удалось загрузить полки: ${wsEsc(mmShelf.error)}</p>`; return; }
  const byShelf = new Map([['none', []]]);
  for (const w of mmShelf.wholesalers) byShelf.set(w.id, []);
  const match = shelfMatcher(mmQuery);
  for (const p of mmShelf.products) {
    if (match && !match(p.name, p.sku)) continue;
    (byShelf.get(p.wholesalerId) || byShelf.get('none')).push(p);
  }
  const info = document.getElementById('mmShelfSearchInfo');
  if (info) {
    const found = [...byShelf.values()].reduce((a, l) => a + l.length, 0);
    info.textContent = match ? (found ? `Найдено: ${found}` : 'Ничего не найдено') : '';
  }
  const showShelf = (key) => !match || byShelf.get(key).length > 0;
  const todayTotal = Object.values(mmShelf.todayShelf).reduce((a, t) => a + t.orders, 0);
  const sel = mmShelf.selected.size;
  root.innerHTML = `
    <p class="panel__hint" style="margin-top:0">Товары витрины по оптовикам — чтобы сразу видеть, у кого какие заказы. Число в квадратике — заказы за период сверху страницы, красным — сколько пришло сегодня. «Отключить магазин» — все товары оптовика в приложении станут «нет в наличии» (остаток 0), «Включить» — остатки вернутся${todayTotal ? ` (всего сегодня: <b>${todayTotal}</b>)` : ''}. Обновляется само каждые 5 минут, пока админка открыта.</p>
    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
      <span style="font-size:12.5px;color:var(--text-muted)">Выбрано полок: ${sel}</span>
      <button class="btn btn--ghost" id="mmShelfDisableSelected" ${sel ? '' : 'disabled'}>Отключить выбранные магазины</button>
      <button class="btn btn--ghost" id="mmShelfEnableSelected" ${sel ? '' : 'disabled'}>Включить выбранные</button>
      <button class="btn btn--ghost" id="mmShelfDeleteSelected" style="color:var(--loss)" ${sel ? '' : 'disabled'}>Удалить выбранных</button>
      <span id="mmShelfStatus" style="font-size:12px"></span>
    </div>
    ${showShelf('none') ? mmShelfHtml('none', 'Без оптовика', null, byShelf.get('none')) : ''}
    ${mmShelf.wholesalers.filter((w) => showShelf(w.id)).map((w) => mmShelfHtml(w.id, wsDisplayName(w), w, byShelf.get(w.id))).join('')}
    ${mmShelf.adding
      ? `<form id="mmShelfAddForm" class="inline-form" style="gap:6px;flex-wrap:wrap;margin-top:6px">
           <input data-mm-a="firstName" placeholder="Имя" maxlength="60" required />
           <input data-mm-a="lastName" placeholder="Фамилия" maxlength="60" required />
           <input data-mm-a="phone" placeholder="Телефон (можно пустым)" maxlength="40" />
           <button class="btn btn--accent" type="submit">Сохранить</button>
           <button class="btn btn--ghost" type="button" id="mmShelfAddCancel">Отмена</button>
         </form>`
      : '<button class="btn btn--ghost" id="mmShelfAdd" style="margin-top:6px">Добавить оптовика</button>'}`;
  mmWireShelves(root);
}

/** Колонка «Витрина» на полке: в продаже / выставить / сначала категория из каталога приложения. */
function mmShelfSaleCell(p) {
  if (p.onSale !== false) return '<span style="color:var(--text-muted);font-size:12px">✓ в продаже</span>';
  const needCat = !p.category || (MY_MARKET_TYPE_REQUIRED_FOR_SALE && !p.type);
  return needCat
    ? `<button class="btn btn--ghost" data-mm-sale="${wsEsc(p.id)}" style="color:var(--warn);padding:4px 10px;font-size:12px" title="Нет категории/типа — откроется карточка, выберите их из каталога приложения">Выбрать категорию</button>`
    : `<button class="btn btn--accent" data-mm-sale="${wsEsc(p.id)}" style="padding:4px 10px;font-size:12px" title="${wsEsc(p.category)} → ${wsEsc(p.type || '')}">В витрину</button>`;
}

async function mmZip(url, btn) {
  if (btn) btn.disabled = true;
  mmStatus('Собираю накладные…');
  try {
    const r = await wsDownload(url, 'waybills.zip');
    mmStatus(r.included < r.total ? `Скачано ${r.included} из ${r.total} — сузьте период сверху.` : `Скачано накладных: ${r.included}.`, r.included < r.total ? 'warn' : undefined);
  } catch (err) {
    mmStatus(`Накладные: ${err.message}`, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function mmSetStock(productIds, stock) {
  await api('/wholesalers/app/stock', { method: 'POST', body: JSON.stringify({ productIds, stock }) });
  for (const p of mmShelf.products) if (productIds.includes(p.id)) p.stock = stock;
}

async function mmSetEnabled(ids, enabled) {
  if (!ids.length) return;
  const n = ids.length;
  const text = enabled
    ? `Включить ${n === 1 ? 'магазин' : `магазины (${n})`}? Остатки товаров вернутся.`
    : `Отключить ${n === 1 ? 'магазин' : `магазины (${n})`}? Все их товары в приложении станут «нет в наличии» (остаток 0). Остатки запомнятся и вернутся при включении.`;
  if (!confirm(text)) return;
  try {
    const r = await api('/wholesalers/app/enabled', { method: 'POST', body: JSON.stringify({ ids, enabled }) });
    await loadMmShelves();
    mmStatus(enabled ? `Включено. Товаров с возвращённым остатком: ${r.products}.` : `Отключено. Товаров с остатком 0: ${r.products}.`);
  } catch (err) {
    alert('Не удалось переключить магазин: ' + err.message);
  }
}

function mmWireShelves(root) {
  const shelfProducts = (key) => mmShelf.products.filter((p) => (key === 'none' ? !p.wholesalerId || !mmShelf.wholesalers.some((w) => w.id === p.wholesalerId) : p.wholesalerId === key));
  // ✎ — открыть карточку товара прямо с полки; после «Сохранить» полки обновятся.
  root.querySelectorAll('[data-mm-edit-product]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.mmEditProduct;
    b.disabled = true;
    try {
      if (!myMarketProductsCache.some((x) => x.id === id)) await loadMyMarketProducts();
      if (!myMarketProductsCache.some((x) => x.id === id)) { alert('Товар не найден — обновите страницу'); return; }
      openMyMarketProductCard(id);
      myMarketCardEditDone = () => loadMmShelves();
    } catch (err) {
      alert('Не удалось открыть карточку: ' + err.message);
    } finally { b.disabled = false; }
  }));
  root.querySelectorAll('[data-mm-sale]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.mmSale;
    b.disabled = true;
    try {
      if (!myMarketProductsCache.some((x) => x.id === id)) await loadMyMarketProducts();
      await runMyMarketPutOnSale(id);
      // Если открылась карточка (нет цены/категории) — после её сохранения обновим полки.
      myMarketCardEditDone = () => loadMmShelves();
      await loadMmShelves();
    } finally { b.disabled = false; }
  }));
  root.querySelectorAll('[data-mm-pick]').forEach((c) => c.addEventListener('change', () => {
    if (c.checked) mmShelf.picked.add(c.dataset.mmPick); else mmShelf.picked.delete(c.dataset.mmPick);
    renderMmShelves();
  }));
  root.querySelectorAll('[data-mm-pick-all]').forEach((c) => c.addEventListener('change', () => {
    for (const p of shelfProducts(c.dataset.mmPickAll)) { if (c.checked) mmShelf.picked.add(p.id); else mmShelf.picked.delete(p.id); }
    renderMmShelves();
  }));
  root.querySelectorAll('[data-mm-stock]').forEach((inp) => inp.addEventListener('change', async () => {
    const v = Math.round(Number(inp.value));
    if (!Number.isFinite(v) || v < 0) { alert('Количество — целое число от 0'); return; }
    inp.disabled = true;
    try { await mmSetStock([inp.dataset.mmStock], v); mmStatus('Количество сохранено.'); } catch (err) { alert('Не удалось сохранить: ' + err.message); }
    inp.disabled = false;
  }));
  const bulk = async (key, onlyPicked) => {
    const inp = root.querySelector(`[data-mm-bulk-qty="${CSS.escape(key)}"]`);
    const v = Math.round(Number(inp?.value));
    if (!inp || inp.value === '' || !Number.isFinite(v) || v < 0) { alert('Впишите количество — целое число от 0'); return; }
    const list = shelfProducts(key).filter((p) => !onlyPicked || mmShelf.picked.has(p.id));
    if (!list.length) return;
    if (!confirm(`Поставить количество ${v} шт. — ${list.length} ${wsPlural(list.length, 'товару', 'товарам', 'товарам')}?`)) return;
    try {
      await mmSetStock(list.map((p) => p.id), v);
      list.forEach((p) => mmShelf.picked.delete(p.id));
      renderMmShelves();
      mmStatus(`Количество ${v} шт. поставлено: ${list.length}.`);
    } catch (err) { alert('Не удалось сохранить: ' + err.message); }
  };
  root.querySelectorAll('[data-mm-bulk-move]').forEach((b) => b.addEventListener('click', async () => {
    const key = b.dataset.mmBulkMove;
    const target = root.querySelector(`[data-mm-bulk-target="${CSS.escape(key)}"]`)?.value;
    if (!target) { alert('Выберите оптовика, к которому переместить'); return; }
    const list = shelfProducts(key).filter((p) => mmShelf.picked.has(p.id));
    if (!list.length) return;
    const name = target === '__none__' ? 'Без оптовика' : wsDisplayName(mmShelf.wholesalers.find((w) => w.id === target) || {});
    if (!confirm(`Переместить ${list.length} ${wsPlural(list.length, 'товар', 'товара', 'товаров')} → «${name}»?`)) return;
    b.disabled = true;
    try {
      await api('/wholesalers/app/move-many', { method: 'POST', body: JSON.stringify({ productIds: list.map((p) => p.id), wholesalerId: target === '__none__' ? null : target }) });
      list.forEach((p) => mmShelf.picked.delete(p.id));
      await loadMmShelves();
      mmStatus(`Перемещено: ${list.length} → «${name}».`);
    } catch (err) {
      b.disabled = false;
      alert('Не удалось переместить: ' + err.message);
    }
  }));
  root.querySelectorAll('[data-mm-bulk-apply]').forEach((b) => b.addEventListener('click', () => bulk(b.dataset.mmBulkApply, true)));
  root.querySelectorAll('[data-mm-bulk-all]').forEach((b) => b.addEventListener('click', () => bulk(b.dataset.mmBulkAll, false)));
  root.querySelectorAll('[data-mm-enable]').forEach((b) => b.addEventListener('click', () => mmSetEnabled([b.dataset.mmEnable], b.dataset.on === '1')));
  root.querySelector('#mmShelfDisableSelected')?.addEventListener('click', () => mmSetEnabled([...mmShelf.selected], false));
  root.querySelector('#mmShelfEnableSelected')?.addEventListener('click', () => mmSetEnabled([...mmShelf.selected], true));
  root.querySelectorAll('[data-mm-toggle]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.mmToggle;
    if (mmShelf.open.has(k)) mmShelf.open.delete(k); else mmShelf.open.add(k);
    renderMmShelves();
  }));
  root.querySelectorAll('[data-mm-select]').forEach((c) => c.addEventListener('change', () => {
    if (c.checked) mmShelf.selected.add(c.dataset.mmSelect); else mmShelf.selected.delete(c.dataset.mmSelect);
    renderMmShelves();
  }));
  root.querySelector('#mmShelfCity')?.addEventListener('change', (e) => { mmShelf.city = e.target.value; });
  root.querySelectorAll('[data-mm-zip]').forEach((b) => b.addEventListener('click', () => mmZip(`/wholesalers/${encodeURIComponent(b.dataset.mmZip)}/waybills.zip?${mmShelfQuery({})}`, b)));
  root.querySelector('#mmShelfZipSelected')?.addEventListener('click', (e) => mmZip(`/wholesalers/waybills.zip?${mmShelfQuery({ ids: [...mmShelf.selected].join(',') })}`, e.currentTarget));
  root.querySelector('#mmShelfDeleteSelected')?.addEventListener('click', async () => {
    const ids = [...mmShelf.selected];
    if (!ids.length || !confirm(`Удалить оптовиков: ${ids.length}? Их товары уйдут на полку «Без оптовика»`)) return;
    for (const id of ids) { try { await api(`/wholesalers/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch (err) { mmStatus(err.message, 'error'); } }
    mmShelf.selected.clear();
    await loadMmShelves();
  });
  root.querySelectorAll('[data-mm-move]').forEach((sel) => sel.addEventListener('change', async () => {
    sel.disabled = true;
    try {
      await api('/wholesalers/move', { method: 'POST', body: JSON.stringify({ productId: sel.dataset.mmMove, marketplace: 'APP', wholesalerId: sel.value || null }) });
      const p = mmShelf.products.find((x) => x.id === sel.dataset.mmMove);
      if (p) p.wholesalerId = sel.value || null;
      await loadMmShelves();
    } catch (err) {
      sel.disabled = false;
      alert('Не удалось переместить: ' + err.message);
    }
  }));
  root.querySelectorAll('[data-mm-rename]').forEach((b) => b.addEventListener('click', () => {
    const w = mmShelf.wholesalers.find((x) => x.id === b.dataset.mmRename);
    if (!w) return;
    mmShelf.editing = { id: w.id, firstName: w.firstName, lastName: w.lastName, phone: w.phone || '' };
    renderMmShelves();
  }));
  root.querySelector('[data-mm-edit-cancel]')?.addEventListener('click', () => { mmShelf.editing = null; renderMmShelves(); });
  root.querySelector('[data-mm-edit-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const v = (k) => f.querySelector(`[data-mm-f="${k}"]`).value.trim();
    try {
      await api(`/wholesalers/${encodeURIComponent(mmShelf.editing.id)}`, { method: 'PATCH', body: JSON.stringify({ firstName: v('firstName'), lastName: v('lastName'), phone: v('phone') }) });
      mmShelf.editing = null;
      await loadMmShelves();
    } catch (err) { alert('Не удалось сохранить: ' + err.message); }
  });
  root.querySelector('#mmShelfAdd')?.addEventListener('click', () => { mmShelf.adding = true; renderMmShelves(); });
  root.querySelector('#mmShelfAddCancel')?.addEventListener('click', () => { mmShelf.adding = false; renderMmShelves(); });
  root.querySelector('#mmShelfAddForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const v = (k) => f.querySelector(`[data-mm-a="${k}"]`).value.trim();
    try {
      await api('/wholesalers', { method: 'POST', body: JSON.stringify({ firstName: v('firstName'), lastName: v('lastName'), phone: v('phone'), marketplace: 'APP' }) });
      mmShelf.adding = false;
      await loadMmShelves();
    } catch (err) { alert('Не удалось добавить оптовика: ' + err.message); }
  });
}

async function loadMyMarketPage() {
  wireMyMarketTabsOnce();
  await loadMyMarketHome();
}

// ---------------------------------------------------------------------
// Главная — KPI + график за 14 дней (только ShopOrder)
// ---------------------------------------------------------------------
async function loadMyMarketHome() {
  const stats = await api('/shop-admin/dashboard');

  document.getElementById('mymarketKpis').innerHTML = kpiCardsHtml([
    { label: 'Заказано', value: fmtMoney(stats.totalRevenue) },
    { label: 'Заказано, шт', value: fmt.format(stats.totalItems) },
    { label: 'Ждут сборки', value: fmt.format(stats.awaitingAssembly) },
    { label: 'В доставке', value: fmt.format(stats.inDelivery) },
    { label: 'Доставлены', value: fmt.format(stats.delivered), cls: 'pos' },
    { label: 'Отменены/возвраты', value: fmt.format(stats.cancelled), cls: stats.cancelled > 0 ? 'neg' : '' },
  ]);

  const canvas = document.getElementById('mymarketChartCanvas');
  if (typeof Chart === 'undefined' || !canvas) {
    console.warn('Chart.js не загрузился — график My Market временно недоступен.');
    return;
  }
  const labels = stats.chart.map((d) => d.date.slice(5)); // MM-DD
  const counts = stats.chart.map((d) => d.count);
  const revenues = stats.chart.map((d) => d.revenue);

  if (myMarketChartInstance) myMarketChartInstance.destroy();
  myMarketChartInstance = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { type: 'line', label: 'Выручка', data: revenues, borderColor: '#9AA1AC', backgroundColor: 'transparent', tension: 0.3, pointRadius: 0, borderWidth: 1.5, yAxisID: 'y1' },
        { type: 'bar', label: 'Заказов, шт', data: counts, backgroundColor: 'rgba(59,130,246,0.6)', borderRadius: 3, maxBarThickness: 28 },
      ],
    },
    options: {
      responsive: true,
      interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: '#6B7280', font: { family: 'Inter', size: 11 } } } },
      scales: {
        x: { ticks: { color: '#9AA1AC', font: { family: 'IBM Plex Mono', size: 10 } }, grid: { color: '#EEF0F3' } },
        y: { ticks: { color: '#9AA1AC', font: { family: 'IBM Plex Mono', size: 10 } }, grid: { color: '#EEF0F3' } },
        y1: { position: 'right', ticks: { color: '#9AA1AC', font: { family: 'IBM Plex Mono', size: 10 } }, grid: { display: false } },
      },
    },
  });
}

// ---------------------------------------------------------------------
// Товары — список в стиле «Список товаров» Ozon Seller
// ---------------------------------------------------------------------
function myMarketFirstImage(imagesJson) {
  try {
    const arr = imagesJson ? JSON.parse(imagesJson) : [];
    return Array.isArray(arr) && arr[0] ? arr[0] : null;
  } catch {
    return null;
  }
}

async function loadMyMarketProducts() {
  myMarketProductsCache = await api('/products');
  renderMyMarketProductsTable();
}

/**
 * Товар витрины My Market (а не товар учёта Kaspi/Ozon/WB): sku начинается
 * с MM- (без учёта регистра) ИЛИ у товара заполнено хоть одно витринное
 * поле — значит его явно настраивали как карточку приложения. Товары
 * учёта (kaspi-…, ozon-…, wb-… без витринных полей) сюда не попадают.
 * category/subcategory/type тоже считаются витринными: они нужны только
 * витрине, и частично заполненный товар (например, только категория) не
 * должен пропасть из «Без категории».
 */
/**
 * Артикул витрины для экрана — ТОЛЬКО shopArticle (7 цифр, генерирует сервер,
 * см. services/shopArticle.ts). НЕ производная от sku и не артикул площадки —
 * это отдельное значение, не разбор строки. Пока не сгенерирован (у товара
 * ещё не было ни цены, ни «В продаже») — прочерк, а не какая-то часть sku.
 */
function mmDisplayArticle(p) {
  return p.shopArticle || '—';
}

// Тот же переключатель, что и config/shopRules.ts на сервере — менять нужно
// оба сразу. Сейчас true: без category и type продажу включить нельзя
// (явное требование задачи про артикул витрины).
const MY_MARKET_TYPE_REQUIRED_FOR_SALE = true;

function isMyMarketShopProduct(p) {
  if (/^mm-/i.test(p.sku || '')) return true;
  return p.shopPrice != null
    || (p.shopStock ?? 0) > 0
    || !!p.shopActive
    || !!p.shopArchived
    || !!p.shopDelivery
    // images, совпадающие с marketImages, — просто копия фото площадки (синк Ozon
    // кладёт её в пустое поле), сами по себе карточкой приложения товар не делают.
    || (!!myMarketFirstImage(p.images) && p.images !== p.marketImages)
    || !!p.category
    || !!p.subcategory
    || !!p.type;
}

function myMarketStatusOf(p) {
  // Сначала отсеиваем не-витринные товары, и только потом считаем
  // active / hidden / nocat — иначе весь каталог учёта без категории
  // попадал бы в «Без категории».
  if (!isMyMarketShopProduct(p)) return 'catalog';
  if (p.shopArchived) return 'archived';
  if (!p.category || (MY_MARKET_TYPE_REQUIRED_FOR_SALE && !p.type)) return 'nocat';
  return p.shopActive ? 'active' : 'hidden';
}

/** Откуда данные карточки Ozon-товара: показываем под названием. Про
 *  категорию — только у товаров Ozon (у остальных статус и так виден). */
function myMarketSourceLabels(p) {
  const labels = [];
  if (p.descriptionSource === 'ozon' || p.compositionSource === 'ozon') labels.push('описание с Ozon');
  if (p.ozonOfferId) {
    if (!p.category || !p.type) labels.push('категория не задана');
    else if (p.categorySource === 'dictionary') labels.push('категория из словаря');
  }
  return labels;
}

/** «В витрину» — включает продажу. Цену Ozon мы не подставляем, поэтому без
 *  цены на витрине товар не включаем: открываем карточку, чтобы её указать. */
async function runMyMarketPutOnSale(id) {
  const p = myMarketProductsCache.find((x) => x.id === id);
  if (!p) return;
  if (p.shopPrice == null) {
    alert('Укажите цену на витрине — откроется карточка. Цена с Ozon сама не подставляется.');
    openMyMarketProductCard(id);
    return;
  }
  // Без категории/типа товар в приложении не попадёт в нужный раздел каталога (и сервер не
  // включит продажу) — открываем карточку: там категория, подкатегория и тип из каталога приложения.
  if (!p.category || (MY_MARKET_TYPE_REQUIRED_FOR_SALE && !p.type)) {
    alert('Выберите категорию, подкатегорию и тип из каталога приложения — откроется карточка. Потом поставьте «В продаже» и сохраните.');
    openMyMarketProductCard(id);
    return;
  }
  try {
    await api(`/products/${id}`, { method: 'PUT', body: JSON.stringify({ shopActive: true }) });
    await loadMyMarketProducts();
  } catch (err) {
    alert('Не удалось включить «В продаже»: ' + err.message);
  }
}

// Выбранные галочками товары. При каждой отрисовке из выбора выкидываются
// строки, которых нет в текущем фильтре/поиске — так массовое действие
// никогда не заденет товар, которого пользователь не видит.
let myMarketSelectedProductIds = new Set();

function renderMyMarketProductsTable() {
  const filter = document.querySelector('#mymarketProductFilterTabs button.is-active')?.dataset.filter || 'active';
  const search = document.getElementById('mymarketProductsSearch').value.trim().toLowerCase();

  let rows = myMarketProductsCache;
  if (filter !== 'all') rows = rows.filter((p) => myMarketStatusOf(p) === filter);
  if (search) rows = rows.filter((p) => p.name.toLowerCase().includes(search) || p.sku.toLowerCase().includes(search) || (p.shopArticle && p.shopArticle.includes(search)));

  const tbody = document.querySelector('#mymarketProductsTable tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="11" style="color:var(--text-faint)">Товаров нет</td></tr>`;
    myMarketSelectedProductIds.clear();
    updateMyMarketProductBulkBar([]);
    return;
  }

  const visibleIds = new Set(rows.map((p) => p.id));
  myMarketSelectedProductIds = new Set([...myMarketSelectedProductIds].filter((id) => visibleIds.has(id)));

  tbody.innerHTML = rows.map((p) => {
    // Своё фото витрины приоритетнее; фото с площадки — только если своих нет.
    const img = myMarketFirstImage(p.images) || myMarketFirstImage(p.marketImages);
    const status = myMarketStatusOf(p);
    const statusHtml = status === 'catalog'
      ? `<span class="mm-status--hidden" title="Товар учёта маркетплейса, не карточка приложения">Учёт (не витрина)</span>`
      : status === 'archived'
      ? `<span class="mm-status--hidden" title="В архиве витрины: не показывается в приложении">📥 В архиве</span>`
      : status === 'nocat'
        ? `<span class="mm-status--nocat" title="Нет category или type — нельзя включить «В продаже»">⚠ Без категории</span>`
        : status === 'active'
          ? `<span class="mm-status--active">● В продаже</span>`
          : `<span class="mm-status--hidden">○ Скрыт</span>`;
    return `
    <tr>
      <td><input type="checkbox" data-select-id="${p.id}" ${myMarketSelectedProductIds.has(p.id) ? 'checked' : ''} /></td>
      <td>${img ? `<img src="${img}" alt="" style="width:36px;height:36px;object-fit:cover;border-radius:6px" />` : '<span style="color:var(--text-faint);font-size:11px">—</span>'}</td>
      <td class="name-cell">${mmDisplayArticle(p)}</td>
      <td class="name-cell">${p.name}<br><span style="font-size:10.5px;color:var(--text-faint)">${p.category ?? '—'}${p.type ? ` / ${p.type}` : ''}</span>${myMarketSourceLabels(p).map((l) => `<br><span style="font-size:10.5px;color:${l === 'категория не задана' ? 'var(--warn)' : 'var(--accent)'}">${l}</span>`).join('')}${p.categorySource === 'name' && p.category && p.type ? `<br><span style="font-size:10.5px;color:var(--accent)">категория с названия</span> <button type="button" class="link-btn" data-action="edit-hint" data-id="${p.id}" style="font-size:10px;text-decoration:underline">можно изменить</button>` : ''}</td>
      <td>${statusHtml}</td>
      <td class="num">${p.shopPrice != null ? fmtMoney(p.shopPrice) : '—'}</td>
      <td class="num">${p.shopOldPrice != null ? fmtMoney(p.shopOldPrice) : '—'}</td>
      <td class="num">${p.shopStock ?? 0}</td>
      <td>${p.shopDelivery === 'rocket' ? '🚀' : p.shopDelivery === 'truck' ? '🚚' : '—'}</td>
      <td class="num" id="mm-reviews-${p.sku}">…</td>
      <td style="white-space:nowrap">
        <button class="link-btn" data-action="edit" data-id="${p.id}" title="Открыть карточку">✎</button>
        ${p.category && (!MY_MARKET_TYPE_REQUIRED_FOR_SALE || p.type) && !p.shopActive && !p.shopArchived
          ? `<button class="link-btn" data-action="onsale" data-id="${p.id}" title="Включить «В продаже»" style="color:var(--accent)">В витрину</button>`
          : ''}
        ${status === 'archived'
          ? `<button class="link-btn" data-action="restore" data-id="${p.id}" title="Вернуть из архива">↩</button>`
          : `<button class="link-btn" data-action="archive" data-id="${p.id}" title="В архив">📥</button>`}
        ${isMyMarketAccountingProduct(p)
          ? `<button class="link-btn" data-action="delete" data-id="${p.id}" title="${MY_MARKET_ACCOUNTING_DELETE_MSG}" style="color:var(--text-faint)">🗑</button>`
          : `<button class="link-btn" data-action="delete" data-id="${p.id}" title="Убрать из My Market" style="color:var(--loss)">🗑</button>`}
      </td>
    </tr>
  `;
  }).join('');

  tbody.querySelectorAll('button[data-action="edit"]').forEach((btn) => {
    btn.addEventListener('click', () => openMyMarketProductCard(btn.dataset.id));
  });

  tbody.querySelectorAll('button[data-action="edit-hint"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openMyMarketProductCard(btn.dataset.id);
      switchMyMarketCardTab('attrs'); // сразу к полям «Категория» и «Тип»
    });
  });
  tbody.querySelectorAll('button[data-action="onsale"]').forEach((btn) => {
    btn.addEventListener('click', () => runMyMarketPutOnSale(btn.dataset.id));
  });
  tbody.querySelectorAll('button[data-action="archive"]').forEach((btn) => {
    btn.addEventListener('click', () => runMyMarketArchive([btn.dataset.id], true));
  });
  tbody.querySelectorAll('button[data-action="restore"]').forEach((btn) => {
    btn.addEventListener('click', () => runMyMarketArchive([btn.dataset.id], false));
  });
  tbody.querySelectorAll('button[data-action="delete"]').forEach((btn) => {
    btn.addEventListener('click', () => runMyMarketRemove([btn.dataset.id]));
  });
  tbody.querySelectorAll('input[data-select-id]').forEach((box) => {
    box.addEventListener('change', () => {
      if (box.checked) myMarketSelectedProductIds.add(box.dataset.selectId);
      else myMarketSelectedProductIds.delete(box.dataset.selectId);
      updateMyMarketProductBulkBar(rows);
    });
  });
  updateMyMarketProductBulkBar(rows);

  // Число отзывов — один общий запрос по всем sku сразу (не по одному на
  // строку), через отдельный админский эндпоинт без x-app-key.
  loadMyMarketReviewCounts(rows.map((p) => p.sku));
}

/** Счётчик «Выбрано: N», доступность кнопок и «выбрать все» — по видимым
 *  строкам текущего фильтра (с учётом поиска). */
function updateMyMarketProductBulkBar(visibleRows) {
  const n = myMarketSelectedProductIds.size;
  const filter = document.querySelector('#mymarketProductFilterTabs button.is-active')?.dataset.filter || 'active';
  const inArchive = filter === 'archived';
  document.getElementById('mmProdSelectedCount').textContent = `Выбрано: ${n}`;
  const archiveBtn = document.getElementById('mmProdBulkArchiveBtn');
  const restoreBtn = document.getElementById('mmProdBulkRestoreBtn');
  archiveBtn.hidden = inArchive;
  restoreBtn.hidden = !inArchive;
  archiveBtn.disabled = restoreBtn.disabled = document.getElementById('mmProdBulkDeleteBtn').disabled = n === 0;
  const all = document.getElementById('mmProdSelectAll');
  all.checked = visibleRows.length > 0 && n === visibleRows.length;
  all.indeterminate = n > 0 && n < visibleRows.length;
}

/** Короткое уведомление внизу экрана (само исчезает). */
function showToast(text) {
  const el = document.createElement('div');
  el.textContent = text;
  el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:#111;color:#fff;padding:10px 18px;border-radius:8px;font-size:13.5px;z-index:9999;box-shadow:0 4px 16px rgba(0,0,0,.25)';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

/** Товар учёта маркетплейса (kaspi-/ozon-/wb-* или с идентификатором
 *  площадки): его нельзя удалять из My Market — только архив витрины. */
function isMyMarketAccountingProduct(p) {
  if (/^(kaspi|ozon|wb)-/i.test(p.sku || '')) return true;
  return !!(p.kaspiSku || p.ozonOfferId || p.ozonSku != null || p.wbArticle || p.wbNmId != null || p.kaspiProductUrl);
}
const MY_MARKET_ACCOUNTING_DELETE_MSG = 'Товар учёта. Только архив витрины';

// Пачка на один запрос — с запасом под лимит времени serverless и под
// ограничение сервера (500 id), когда выбрано много строк.
const MY_MARKET_ARCHIVE_CHUNK = 200;

async function runMyMarketArchive(ids, archived) {
  if (!ids.length) return;
  let done = 0;
  try {
    for (let i = 0; i < ids.length; i += MY_MARKET_ARCHIVE_CHUNK) {
      const chunk = ids.slice(i, i + MY_MARKET_ARCHIVE_CHUNK);
      const res = await api('/shop-admin/products/archive', { method: 'POST', body: JSON.stringify({ ids: chunk, archived }) });
      done += res.updated ?? chunk.length;
    }
  } catch (err) {
    alert(`Не удалось изменить архив${done ? ` (успело: ${done})` : ''}: ` + err.message);
  }
  // Что бы ни случилось — выделение снимаем и таблицу обновляем.
  myMarketSelectedProductIds.clear();
  await loadMyMarketProducts();
  if (done) showToast(`${archived ? 'В архив' : 'Из архива'}: ${done}`);
}

async function runMyMarketRemove(ids) {
  if (!ids.length) return;
  // Товары учёта удалять нельзя — только архив. Проверяем ДО подтверждения
  // и до запроса; сервер дублирует запрет (409).
  const selected = ids.map((id) => myMarketProductsCache.find((x) => x.id === id)).filter(Boolean);
  if (selected.some(isMyMarketAccountingProduct)) {
    alert(MY_MARKET_ACCOUNTING_DELETE_MSG);
    return;
  }
  if (!confirm(`Убрать ${ids.length} товар(ов) из My Market? На Kaspi/Ozon/WB это не повлияет.`)) return;
  try {
    const res = await api('/shop-admin/products/remove', { method: 'POST', body: JSON.stringify({ ids }) });
    myMarketSelectedProductIds.clear();
    await loadMyMarketProducts();
    showToast(`Удалено: ${res.deleted}`);
  } catch (err) {
    alert(err.message.includes(MY_MARKET_ACCOUNTING_DELETE_MSG) ? MY_MARKET_ACCOUNTING_DELETE_MSG : 'Не удалось убрать товары: ' + err.message);
  }
}

async function loadMyMarketReviewCounts(skus) {
  try {
    const counts = await api(`/shop-admin/reviews-count?${qs({ skus: skus.join(',') })}`);
    Object.entries(counts).forEach(([sku, count]) => {
      const el = document.getElementById(`mm-reviews-${sku}`);
      if (el) el.textContent = String(count);
    });
    skus.forEach((sku) => {
      const el = document.getElementById(`mm-reviews-${sku}`);
      if (el && el.textContent === '…') el.textContent = '0';
    });
  } catch {
    document.querySelectorAll('[id^="mm-reviews-"]').forEach((el) => { el.textContent = '—'; });
  }
}

function generateMyMarketSku() {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `MM-${rand}`;
}

// Состояние медиа открытой карточки — массив URL фото (порядок важен,
// первое = главное) и URL видео (или null). Живёт, пока карточка открыта.
let myMarketCardImages = [];
let myMarketCardVideo = null;
let myMarketDragFromIndex = null;

// ---------------------------------------------------------------------
// «Количество» (варианты 1/2/3/4 шт или кг с ценой) и «Детали» (фото,
// сертификаты, видео). В товар уходят массивами quantityVariants / details.
// ---------------------------------------------------------------------
let myMarketCardQty = [];
let myMarketCardDetails = [];
let myMarketCardVideos = []; // до 3 видео товара (URL mp4/webm)
const MM_VIDEOS_MAX = 3;

/** Список видео (товар и витрина): превью <video muted>, «Убрать». Кнопка действия — data-vid-remove. */
function mmVideosListHtml(list) {
  if (!list.length) return '<div class="panel__hint">Видео нет</div>';
  return list.map((url, i) => `<div class="mm-video-row" data-i="${i}" style="display:flex;gap:8px;align-items:center;margin:4px 0">
      <video src="${mmxEsc(url)}" muted loop playsinline preload="metadata" style="width:96px;height:64px;object-fit:cover;border-radius:6px;background:var(--bg)"></video>
      <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px">${mmxEsc(url)}</span>
      <button type="button" class="btn btn--ghost" data-vid-remove="${i}" style="font-size:12px">Убрать</button>
    </div>`).join('');
}

function renderMyMarketVideosList() {
  const el = document.getElementById('mmVideosList');
  if (!el) return;
  el.innerHTML = mmVideosListHtml(myMarketCardVideos);
  el.querySelectorAll('[data-vid-remove]').forEach((b) => b.addEventListener('click', () => {
    myMarketCardVideos.splice(Number(b.dataset.vidRemove), 1);
    renderMyMarketVideosList();
  }));
  const add = document.getElementById('mmVideosAddBtn');
  if (add) add.disabled = myMarketCardVideos.length >= MM_VIDEOS_MAX;
}

async function handleMyMarketVideoFile(file) {
  const status = document.getElementById('mmVideosStatus');
  const fail = (msg) => { status.textContent = msg; status.style.color = 'var(--loss)'; };
  if (myMarketCardVideos.length >= MM_VIDEOS_MAX) return fail(`Можно не больше ${MM_VIDEOS_MAX} видео.`);
  status.textContent = `Загружаю ${file.name}…`;
  status.style.color = 'var(--text-faint)';
  try {
    const url = await uploadMyMarketFile(file, {
      video: true,
      onProgress: (pct) => { status.textContent = `Загружаю ${file.name}… ${pct}%`; },
    });
    if (myMarketCardVideos.includes(url)) return fail('Это видео уже добавлено.');
    myMarketCardVideos.push(url);
    status.textContent = 'Видео добавлено — нажмите «Сохранить» в карточке';
    renderMyMarketVideosList();
  } catch (err) {
    fail(err.message);
  }
}

/** Несколько файлов разом (выбор или перетаскивание): по очереди, не больше лимита видео. */
async function mmAddVideoFiles(files) {
  const status = document.getElementById('mmVideosStatus');
  const videos = files.filter((f) => /^video\//.test(f.type) || /\.(mp4|webm)$/i.test(f.name));
  if (!videos.length) { status.textContent = 'Это не видео. Нужен файл MP4 или WEBM.'; status.style.color = 'var(--loss)'; return; }
  for (const f of videos) {
    if (myMarketCardVideos.length >= MM_VIDEOS_MAX) { status.textContent = `Можно не больше ${MM_VIDEOS_MAX} видео.`; status.style.color = 'var(--loss)'; break; }
    // Иногда браузер не знает тип файла — подставляем по расширению.
    const file = f.type ? f : new File([f], f.name, { type: /\.webm$/i.test(f.name) ? 'video/webm' : 'video/mp4' });
    await handleMyMarketVideoFile(file);
  }
}

/**
 * Что перетащили с сайта: само видео (<video src>/<source src> в text/html), ссылку
 * (text/uri-list) или текст-ссылку. blob:/data: ссылки браузер наружу не отдаёт — их не берём.
 */
function mmVideoUrlFromDrop(dt) {
  const ok = (u) => /^https?:\/\//i.test(String(u || '').trim());
  const html = dt.getData('text/html');
  if (html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const src = doc.querySelector('video[src]')?.getAttribute('src')
      || doc.querySelector('video source[src], source[src]')?.getAttribute('src')
      || doc.querySelector('a[href$=".mp4"], a[href$=".webm"]')?.getAttribute('href');
    if (ok(src)) return src.trim();
  }
  const list = (dt.getData('text/uri-list') || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'));
  if (ok(list)) return list.trim();
  const text = dt.getData('text/plain');
  if (ok(text)) return text.trim();
  if (html) {
    const href = new DOMParser().parseFromString(html, 'text/html').querySelector('a[href]')?.getAttribute('href');
    if (ok(href)) return href.trim();
  }
  return null;
}

/** Видео по ссылке/с сайта: сервер скачивает файл к себе (R2), чтобы видео не пропало с чужого сайта. */
async function handleMyMarketVideoUrl(url) {
  const status = document.getElementById('mmVideosStatus');
  const fail = (msg) => { status.textContent = msg; status.style.color = 'var(--loss)'; };
  if (myMarketCardVideos.length >= MM_VIDEOS_MAX) return fail(`Можно не больше ${MM_VIDEOS_MAX} видео.`);
  if (!/^https?:\/\//i.test(url)) return fail('Нужна ссылка, начинающаяся с https://');
  status.textContent = 'Скачиваю видео с сайта… (большое видео — до минуты)';
  status.style.color = 'var(--text-faint)';
  try {
    const res = await fetch('/api/shop/admin/upload-from-url', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
    });
    if (!res.ok) throw await mmUploadError(res);
    const body = await res.json();
    if (myMarketCardVideos.includes(body.url)) return fail('Это видео уже добавлено.');
    myMarketCardVideos.push(body.url);
    status.textContent = 'Видео добавлено — нажмите «Сохранить» в карточке';
    status.style.color = 'var(--text-faint)';
    renderMyMarketVideosList();
  } catch (err) {
    fail(err.message);
  }
}

function mmxEsc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function mmxParse(raw) {
  try { const a = raw ? JSON.parse(raw) : []; return Array.isArray(a) ? a : []; } catch { return []; }
}

function renderMyMarketQtyList() {
  const el = document.getElementById('mmQtyList');
  if (!el) return;
  el.innerHTML = myMarketCardQty.length
    ? myMarketCardQty.map((v, i) => `<div class="mm-qty-row" data-i="${i}" style="display:flex;gap:8px;align-items:center;margin:4px 0"><b>${mmxEsc(v.quantity)} ${mmxEsc(v.unit)}</b><span>— ${mmxEsc(v.price)} ₸</span><button type="button" class="btn btn--ghost" data-qty-remove="${i}" style="font-size:12px">Убрать</button></div>`).join('')
    : '<div class="panel__hint">Вариантов нет</div>';
  el.querySelectorAll('[data-qty-remove]').forEach((b) => b.addEventListener('click', () => {
    myMarketCardQty.splice(Number(b.dataset.qtyRemove), 1);
    renderMyMarketQtyList();
  }));
}

// Цена варианта = цена витрины × количество. Пока поле цены не правили руками — пересчитывается
// при смене количества/единицы/цены витрины; после ручной правки остаётся то, что введено.
function resetMyMarketQtyAddForm() {
  ['mmQtyAddQuantity', 'mmQtyAddPrice'].forEach((id) => { const el = document.getElementById(id); if (el) { el.value = ''; el.dataset.manual = ''; } });
}

function mmQtyAutoPrice(quantity, shopPriceRaw) {
  const shop = shopPriceRaw === '' || shopPriceRaw == null ? NaN : Number(shopPriceRaw);
  if (!(quantity > 0) || !Number.isFinite(shop) || shop < 0) return '';
  return String(Math.round(shop * quantity * 100) / 100);
}

function updateMyMarketQtyAutoPrice() {
  const priceEl = document.getElementById('mmQtyAddPrice');
  if (!priceEl || priceEl.dataset.manual === '1') return;
  const form = document.getElementById('mymarketProductCardForm');
  const qtyRaw = document.getElementById('mmQtyAddQuantity').value;
  priceEl.value = qtyRaw === '' ? '' : mmQtyAutoPrice(Number(qtyRaw), form ? form.elements.shopPrice.value : '');
}

function addMyMarketQtyVariant() {
  const status = document.getElementById('mmQtyStatus');
  const quantity = Number(document.getElementById('mmQtyAddQuantity').value);
  const unit = document.getElementById('mmQtyAddUnit').value === 'кг' ? 'кг' : 'шт';
  const priceRaw = document.getElementById('mmQtyAddPrice').value;
  const price = Number(priceRaw);
  status.textContent = '';
  if (!(quantity > 0)) { status.textContent = 'Укажи количество больше 0.'; return; }
  if (priceRaw === '' || !(price >= 0)) { status.textContent = 'Укажи цену.'; return; }
  if (myMarketCardQty.some((v) => v.quantity === quantity && v.unit === unit)) { status.textContent = `Вариант ${quantity} ${unit} уже есть.`; return; }
  if (myMarketCardQty.length >= 20) { status.textContent = 'Можно не больше 20 вариантов.'; return; }
  myMarketCardQty.push({ quantity, unit, price });
  myMarketCardQty.sort((a, b) => (a.unit === b.unit ? a.quantity - b.quantity : a.unit < b.unit ? -1 : 1));
  document.getElementById('mmQtyAddQuantity').value = '';
  document.getElementById('mmQtyAddPrice').value = '';
  document.getElementById('mmQtyAddPrice').dataset.manual = '';
  renderMyMarketQtyList();
}

const MM_DETAILS_MAX = 10;
function mmxIsVideo(url) { return /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(String(url)); }

function renderMyMarketDetailsList() {
  const el = document.getElementById('mmDetailsList');
  if (!el) return;
  el.innerHTML = myMarketCardDetails.length
    ? myMarketCardDetails.map((url, i) => `<div class="mm-detail-row" data-i="${i}" draggable="true" style="display:flex;gap:8px;align-items:center;margin:4px 0;cursor:grab">
        ${mmxIsVideo(url) ? '<span>🎬</span>' : `<img src="${mmxEsc(url)}" alt="" style="width:44px;height:44px;object-fit:cover;border-radius:6px" />`}
        <b>${mmxIsVideo(url) ? 'Видео' : 'Фото'}</b>
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px">${mmxEsc(url)}</span>
        <button type="button" class="btn btn--ghost" data-det-up="${i}" style="font-size:12px"${i === 0 ? ' disabled' : ''}>↑</button>
        <button type="button" class="btn btn--ghost" data-det-down="${i}" style="font-size:12px"${i === myMarketCardDetails.length - 1 ? ' disabled' : ''}>↓</button>
        <button type="button" class="btn btn--ghost" data-det-remove="${i}" style="font-size:12px">Удалить</button>
      </div>`).join('')
    : '<div class="panel__hint">Пока пусто</div>';
  const move = (i, to) => {
    if (to < 0 || to >= myMarketCardDetails.length) return;
    const [m] = myMarketCardDetails.splice(i, 1);
    myMarketCardDetails.splice(to, 0, m);
    renderMyMarketDetailsList();
  };
  el.querySelectorAll('[data-det-up]').forEach((b) => b.addEventListener('click', () => move(Number(b.dataset.detUp), Number(b.dataset.detUp) - 1)));
  el.querySelectorAll('[data-det-down]').forEach((b) => b.addEventListener('click', () => move(Number(b.dataset.detDown), Number(b.dataset.detDown) + 1)));
  el.querySelectorAll('[data-det-remove]').forEach((b) => b.addEventListener('click', () => {
    myMarketCardDetails.splice(Number(b.dataset.detRemove), 1);
    renderMyMarketDetailsList();
  }));
  // Перетаскивание строк мышью — меняет порядок (как миниатюры в «Медиа»).
  el.querySelectorAll('.mm-detail-row').forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      mmDetailsDragFrom = Number(row.dataset.i);
      row.style.opacity = '0.5';
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', 'mm-detail-row'); } catch { /* не критично */ } }
    });
    row.addEventListener('dragend', () => { row.style.opacity = ''; mmDetailsDragFrom = null; });
    row.addEventListener('dragover', (e) => {
      if (mmDetailsDragFrom === null) return; // тащат файл с компьютера — это обработает зона ниже
      e.preventDefault();
      e.stopPropagation();
      row.style.outline = '2px dashed var(--accent)';
    });
    row.addEventListener('dragleave', () => { row.style.outline = ''; });
    row.addEventListener('drop', (e) => {
      if (mmDetailsDragFrom === null) return;
      e.preventDefault();
      e.stopPropagation();
      row.style.outline = '';
      const to = Number(row.dataset.i);
      const from = mmDetailsDragFrom;
      mmDetailsDragFrom = null;
      if (from === to) return;
      const [m] = myMarketCardDetails.splice(from, 1);
      myMarketCardDetails.splice(to, 0, m);
      renderMyMarketDetailsList();
    });
  });
}
var mmDetailsDragFrom = null;

function addMyMarketDetail(url) {
  const status = document.getElementById('mmDetailsStatus');
  const fail = (msg) => { status.textContent = msg; status.style.color = 'var(--loss)'; return false; };
  if (!/^https?:\/\/\S+$/i.test(url)) return fail('Ссылка должна начинаться с http:// или https://');
  if (myMarketCardDetails.includes(url)) return fail('Этот файл уже добавлен.');
  if (myMarketCardDetails.length >= MM_DETAILS_MAX) return fail(`Можно не больше ${MM_DETAILS_MAX} файлов.`);
  myMarketCardDetails.push(url);
  status.textContent = '';
  renderMyMarketDetailsList();
  return true;
}

const MM_DETAILS_TARGET_BYTES = 2.3 * 1024 * 1024; // до base64 вырастет на треть — должно влезть в лимит Vercel (~4.5 МБ)
const MM_DETAILS_EXT_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function mmDetailsIsZip(file) {
  return /\.zip$/i.test(file.name || '') || /zip/i.test(file.type || '');
}

function mmDetailsNaturalCompare(x, y) {
  return String(x).localeCompare(String(y), 'ru', { numeric: true, sensitivity: 'base' });
}

/** Достаёт картинки из ZIP в браузере: без служебных файлов, по порядку имён (1, 2, … 10). */
async function mmDetailsExtractZip(file) {
  if (typeof JSZip === 'undefined') throw new Error('Не загрузился модуль распаковки ZIP — обнови страницу (Ctrl+F5)');
  let zip;
  try { zip = await JSZip.loadAsync(file); } catch { throw new Error(`Не удалось открыть ZIP «${file.name}» — возможно, он повреждён`); }
  const entries = Object.values(zip.files).filter((f) => {
    if (f.dir) return false;
    const base = f.name.split('/').pop();
    if (!base || base.startsWith('.') || f.name.startsWith('__MACOSX/')) return false;
    return !!MM_DETAILS_EXT_MIME[(base.split('.').pop() || '').toLowerCase()];
  });
  entries.sort((p, q) => mmDetailsNaturalCompare(p.name, q.name));
  const out = [];
  for (const entry of entries) {
    const base = entry.name.split('/').pop();
    const mime = MM_DETAILS_EXT_MIME[base.split('.').pop().toLowerCase()];
    const blob = await entry.async('blob');
    out.push(new File([blob], base, { type: mime }));
  }
  return out;
}

/** Слишком тяжёлое фото сжимаем в браузере (JPEG), чтобы оно прошло лимит загрузки. */
async function mmDetailsFitImage(file) {
  if (MM_IMAGE_TYPES.includes(file.type) && file.size <= MM_DETAILS_TARGET_BYTES) return file;
  if (typeof createImageBitmap !== 'function') return file;
  const bmp = await createImageBitmap(file);
  const baseName = file.name.replace(/\.\w+$/, '') + '.jpg';
  for (const maxSide of [Infinity, 2400, 2000, 1600, 1280]) {
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    for (const q of [0.92, 0.85, 0.78]) {
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
      if (blob && blob.size <= MM_DETAILS_TARGET_BYTES) return new File([blob], baseName, { type: 'image/jpeg' });
    }
  }
  throw new Error(`Не удалось сжать «${file.name}» до допустимого размера`);
}

async function handleMyMarketDetailFiles(files) {
  const status = document.getElementById('mmDetailsStatus');
  const setStatus = (msg, color) => { status.textContent = msg; status.style.color = color || 'var(--text-faint)'; };
  // 1) Разворачиваем: ZIP → картинки внутри, обычные файлы как есть.
  let list = [];
  const problems = [];
  for (const file of Array.from(files)) {
    if (mmDetailsIsZip(file)) {
      setStatus(`Распаковываю ${file.name}…`);
      try {
        const inner = await mmDetailsExtractZip(file);
        if (!inner.length) problems.push(`В ZIP «${file.name}» нет фото JPEG/PNG/WEBP`);
        list = list.concat(inner);
      } catch (err) { problems.push(err.message); }
    } else if (/^image\//.test(file.type) || MM_DETAILS_EXT_MIME[(file.name.split('.').pop() || '').toLowerCase()]) {
      list.push(file);
    } else {
      problems.push(`«${file.name}» — не фото и не ZIP, пропущен`);
    }
  }
  // 2) Лимит 10 на всё: лишнее не загружаем, но остальное берём.
  const room = Math.max(0, MM_DETAILS_MAX - myMarketCardDetails.length);
  let skipped = 0;
  if (list.length > room) { skipped = list.length - room; list = list.slice(0, room); }
  if (skipped) problems.push(`Лимит ${MM_DETAILS_MAX} файлов: ${skipped} шт. не добавлено`);
  // 3) Сжимаем при необходимости и загружаем по очереди.
  let added = 0;
  for (let i = 0; i < list.length; i += 1) {
    const file = list[i];
    setStatus(`Загружаю ${i + 1} из ${list.length}: ${file.name}…`);
    try {
      const url = await uploadMyMarketFile(await mmDetailsFitImage(file));
      if (addMyMarketDetail(url)) added += 1;
    } catch (err) {
      problems.push(`${file.name}: ${err.message}`);
    }
  }
  if (problems.length) setStatus((added ? `Добавлено: ${added}. ` : '') + problems.join(' · '), 'var(--loss)');
  else setStatus(added ? `Добавлено: ${added}` : '', 'var(--text-faint)');
}

function initMyMarketQtyDetails() {
  document.getElementById('mmQtyAddBtn').addEventListener('click', addMyMarketQtyVariant);
  document.getElementById('mmQtyAddQuantity').addEventListener('input', updateMyMarketQtyAutoPrice);
  document.getElementById('mmQtyAddPrice').addEventListener('input', (e) => { e.target.dataset.manual = e.target.value === '' ? '' : '1'; }); // очистил поле — снова авторасчёт
  const shopPriceEl = document.getElementById('mymarketProductCardForm').elements.shopPrice;
  if (shopPriceEl) shopPriceEl.addEventListener('input', updateMyMarketQtyAutoPrice);
  document.getElementById('mmVideosAddBtn').addEventListener('click', () => document.getElementById('mmVideosFileInput').click());
  document.getElementById('mmVideosFileInput').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    mmAddVideoFiles(files);
  });
  const videoUrlInput = document.getElementById('mmVideosUrlInput');
  const addVideoUrl = () => { const v = videoUrlInput.value.trim(); if (v) { videoUrlInput.value = ''; handleMyMarketVideoUrl(v); } };
  document.getElementById('mmVideosUrlBtn').addEventListener('click', addVideoUrl);
  videoUrlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addVideoUrl(); } });
  // Перетаскивание: файлы с компьютера или видео/ссылка прямо с сайта.
  const videoDrop = document.getElementById('mmVideosDropzone');
  videoDrop.addEventListener('dragover', (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; videoDrop.classList.add('is-dragover'); });
  videoDrop.addEventListener('dragleave', (e) => { if (!videoDrop.contains(e.relatedTarget)) videoDrop.classList.remove('is-dragover'); });
  videoDrop.addEventListener('drop', (e) => {
    e.preventDefault();
    videoDrop.classList.remove('is-dragover');
    const dt = e.dataTransfer;
    if (!dt) return;
    const files = Array.from(dt.files || []);
    if (files.length) { mmAddVideoFiles(files); return; }
    const url = mmVideoUrlFromDrop(dt);
    if (url) handleMyMarketVideoUrl(url);
    else { const st = document.getElementById('mmVideosStatus'); st.textContent = 'Не понял, что перетащили. Перетащите файл MP4/WEBM или само видео с сайта.'; st.style.color = 'var(--loss)'; }
  });
  document.getElementById('mmDetailsChooseBtn').addEventListener('click', () => document.getElementById('mmDetailsFileInput').click());
  document.getElementById('mmDetailsFileInput').addEventListener('change', (e) => {
    if (e.target.files.length) handleMyMarketDetailFiles(e.target.files);
    e.target.value = '';
  });
  // Перетаскивание файлов (фото по одному/несколько, ZIP) прямо в зону «Детали».
  const detailsDrop = document.getElementById('mmDetailsDropzone');
  const detailsList = document.getElementById('mmDetailsList');
  [detailsDrop, detailsList].forEach((zone) => {
    zone.addEventListener('dragover', (e) => {
      if (mmDetailsDragFrom !== null) return;
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); detailsDrop.classList.add('is-dragover'); }
    });
    zone.addEventListener('dragleave', () => detailsDrop.classList.remove('is-dragover'));
    zone.addEventListener('drop', (e) => {
      if (mmDetailsDragFrom !== null) return;
      e.preventDefault();
      detailsDrop.classList.remove('is-dragover');
      if (e.dataTransfer.files.length) handleMyMarketDetailFiles(e.dataTransfer.files);
    });
  });
  document.getElementById('mmDetailsAddUrlBtn').addEventListener('click', () => {
    const input = document.getElementById('mmDetailsAddUrl');
    const url = input.value.trim();
    if (!url) return;
    if (addMyMarketDetail(url)) input.value = '';
  });
}

function switchMyMarketCardTab(tab) {
  document.querySelectorAll('#mymarketCardTabs button').forEach((b) => b.classList.toggle('is-active', b.dataset.cardtab === tab));
  document.querySelectorAll('.mm-cardtab').forEach((el) => { el.hidden = el.dataset.cardtabPanel !== tab; });
  if (tab === 'preview') renderMyMarketPreviewCard();
  if (tab === 'variants') renderMyMarketVariantsTab();
  if (tab === 'hanger') mmHangerRender();
  if (window.liveGoodsTab) window.liveGoodsTab(tab === 'live');
}

// ---------------------------------------------------------------------
// Вкладка «Варианты» — несколько РАЗНЫХ товаров (своя цена/остаток/фото/
// shopArticle у каждого) объединены общим variantGroup. Список строится из
// уже загруженного myMarketProductsCache — без отдельного запроса к серверу
// на поиск/листинг; сохраняет только POST /shop-admin/products/:id/variants.
// ---------------------------------------------------------------------
let myMarketVariantState = null; // { productId, originalGroup, selectedIds: Set, labels: {} }

function initMyMarketVariantState(current) {
  const groupMates = current.variantGroup
    ? myMarketProductsCache.filter((x) => x.variantGroup === current.variantGroup && x.id !== current.id)
    : [];
  const labels = {};
  for (const m of groupMates) labels[m.id] = m.variantLabel || '';
  labels[current.id] = current.variantLabel || '';
  myMarketVariantState = {
    productId: current.id,
    originalGroup: current.variantGroup || null,
    selectedIds: new Set(groupMates.map((m) => m.id)),
    labels,
  };
}

function renderMyMarketVariantsTab() {
  const listEl = document.getElementById('mmVariantList');
  const saveBtn = document.getElementById('mmSaveVariantsBtn');
  if (!myMarketEditingProductId) {
    listEl.innerHTML = '<p class="panel__hint" style="padding:12px;margin:0">Сначала сохраните товар — варианты можно добавить после.</p>';
    saveBtn.disabled = true;
    return;
  }
  const current = myMarketProductsCache.find((x) => x.id === myMarketEditingProductId);
  if (!current) return;
  if (!myMarketVariantState || myMarketVariantState.productId !== myMarketEditingProductId) {
    initMyMarketVariantState(current);
  }
  saveBtn.disabled = false;

  const search = (document.getElementById('mmVariantSearch').value || '').trim().toLowerCase();
  const matches = (p) => !search || p.name.toLowerCase().includes(search) || (p.shopArticle && p.shopArticle.includes(search));
  // ТОЛЬКО та же category и тот же type, что у открытой карточки — никакой
  // секции «Остальные товары» больше нет: кофеварка в список краски не
  // попадает ни при каком поиске, список сам по себе уже узкий.
  const sameCategoryType = myMarketProductsCache.filter(
    (p) => p.id !== current.id && p.category === current.category && p.type === current.type && matches(p),
  );

  const row = (p, isCurrent) => {
    const checked = isCurrent || myMarketVariantState.selectedIds.has(p.id);
    // «Уже в группе …» — только для ЧУЖОЙ группы (не той, что мы сейчас редактируем).
    const inOtherGroup = p.variantGroup && p.variantGroup !== myMarketVariantState.originalGroup;
    const img = myMarketFirstImage(p.images) || myMarketFirstImage(p.marketImages);
    const label = myMarketVariantState.labels[p.id] ?? '';
    return `
      <div style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-bottom:1px solid var(--border)">
        <input type="checkbox" data-variant-check="${p.id}" ${checked ? 'checked' : ''} ${isCurrent ? 'disabled title="Этот товар всегда в своей группе"' : ''} />
        ${img ? `<img src="${img}" style="width:36px;height:36px;object-fit:cover;border-radius:6px;flex-shrink:0" onerror="this.style.visibility='hidden'" />` : `<div style="width:36px;height:36px;border-radius:6px;background:var(--bg);flex-shrink:0"></div>`}
        <div style="flex:1;min-width:0">
          <div style="font-size:12.5px;${isCurrent ? 'font-weight:600' : ''}">${mmEsc(p.name)}${isCurrent ? ' <span style="color:var(--text-faint);font-size:10.5px">(этот товар)</span>' : ''}</div>
          <div style="font-size:10.5px;color:var(--text-faint)">${mmEsc(mmDisplayArticle(p))} · ${p.shopPrice != null ? fmtMoney(p.shopPrice) : '—'}${inOtherGroup ? ` · <span style="color:var(--warn)">уже в группе «${mmEsc(p.variantGroup).slice(0, 8)}…»</span>` : ''}</div>
        </div>
        ${checked ? `<input type="text" data-variant-label="${p.id}" value="${mmEsc(label)}" placeholder="Подпись" maxlength="60" style="width:110px" />` : ''}
      </div>
    `;
  };

  listEl.innerHTML = row(current, true)
    + sameCategoryType.map((p) => row(p, false)).join('')
    + (!sameCategoryType.length ? `<p class="panel__hint" style="padding:12px;margin:0">${search ? 'Ничего не найдено' : `Других товаров с категорией «${mmEsc(current.category || '—')}» и типом «${mmEsc(current.type || '—')}» пока нет`}</p>` : '');

  listEl.querySelectorAll('input[data-variant-check]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const id = cb.dataset.variantCheck;
      if (cb.checked) {
        myMarketVariantState.selectedIds.add(id);
        if (!(id in myMarketVariantState.labels)) myMarketVariantState.labels[id] = '';
      } else {
        myMarketVariantState.selectedIds.delete(id);
      }
      renderMyMarketVariantsTab();
    });
  });
  listEl.querySelectorAll('input[data-variant-label]').forEach((inp) => {
    inp.addEventListener('input', () => { myMarketVariantState.labels[inp.dataset.variantLabel] = inp.value; });
  });
}

async function runMyMarketSaveVariants(transferIds) {
  const btn = document.getElementById('mmSaveVariantsBtn');
  const statusEl = document.getElementById('mmVariantSaveStatus');
  btn.disabled = true;
  statusEl.style.color = '';
  statusEl.textContent = 'Сохраняю…';
  const memberIds = [myMarketVariantState.productId, ...myMarketVariantState.selectedIds];
  const labels = {};
  for (const id of memberIds) labels[id] = myMarketVariantState.labels[id] || '';
  try {
    await api(`/shop-admin/products/${myMarketVariantState.productId}/variants`, {
      method: 'POST',
      body: JSON.stringify({ memberIds, labels, transferIds: transferIds || [] }),
    });
    statusEl.style.color = '';
    statusEl.textContent = 'Сохранено.';
    // Список перечитываем с СЕРВЕРА (не оставляем локальное предположение) —
    // у перенесённых/отключённых товаров тоже сменилась группа на бэкенде.
    await loadMyMarketProducts();
    myMarketVariantState = null; // пересчитать заново из обновлённого кэша при следующей отрисовке
    renderMyMarketVariantsTab();
  } catch (err) {
    if (err.status === 409 && Array.isArray(err.body?.items) && err.body.items.length) {
      const names = err.body.items.map((x) => x.name).join(', ');
      statusEl.style.color = '';
      statusEl.textContent = '';
      if (confirm(`Уже в другой группе: ${names}.\nПеренести их в эту группу?`)) {
        await runMyMarketSaveVariants(err.body.items.map((x) => x.id));
        return;
      }
      statusEl.style.color = 'var(--loss)';
      statusEl.textContent = 'Перенос не подтверждён — ничего не сохранено.';
    } else {
      // Падение запроса — явная красная ошибка, не молчаливый сброс выбора:
      // отмеченные галочки и подписи в myMarketVariantState остаются как были,
      // ничего не перечитывается и не затирается.
      statusEl.style.color = 'var(--loss)';
      statusEl.textContent = 'Ошибка: ' + err.message;
    }
  } finally {
    btn.disabled = false;
  }
}

/** Новый товар витрины — пустая карточка, сгенерированный sku вида MM-xxxxxx.
 *  Артикулы Kaspi/Ozon/WB НЕ подставляются вообще — это отдельный товар
 *  только для My Market, не связанный с другими площадками. */
// ---------------------------------------------------------------------
// Категория и тип «по названию» — подсказка, а не публикация. Поля в карточке
// — обычные списки (не замок): всегда можно выбрать другое из каталога, тип
// показывается только из выбранной категории. Подсказки по названию — под
// полями: клик по варианту подставляет оба поля.
// ---------------------------------------------------------------------
let myMarketCatalog = [];              // [{ category, types: [] }] — все известные пары категория/тип
let myMarketCanon = {};                // { категория: { shelves: [{title, types}], types: [] } } — справочник приложения
let myMarketCardCategoryTouched = false; // пользователь сам выбирал категорию/тип в этой карточке
let myMarketHintsSeq = 0;               // отбрасываем устаревшие ответы подсказок

function mmEsc(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Имя именно «Card…»: просто loadMyMarketCatalog объявлено ниже ещё раз (вкладка
// «Каталог»), и вторая функция перекрывала эту — списки карточки не грузились.
async function loadMyMarketCardCatalog() {
  try {
    const r = await api('/shop-admin/category-catalog');
    myMarketCatalog = Array.isArray(r?.categories) ? r.categories : [];
    myMarketCanon = r?.canon && typeof r.canon === 'object' ? r.canon : {};
  } catch {
    // Каталог не загрузился — списки остаются рабочими на текущих значениях.
  }
}

function mmSetSelectOptions(sel, values, selected, customOption) {
  sel.innerHTML = '';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '— выберите —';
  sel.appendChild(placeholder);
  values.forEach((v) => {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = v;
    sel.appendChild(o);
  });
  if (customOption) {
    const o = document.createElement('option');
    o.value = MM_CUSTOM_TYPE_OPTION;
    o.textContent = '+ Свой тип…';
    sel.appendChild(o);
  }
  // Текущее значение может быть типом, которого ещё нет в списке (вписан
  // руками, каталог ещё не догрузился) — тогда список показывает «+ Свой
  // тип…», а само значение остаётся в скрытом поле рядом.
  sel.value = selected && values.includes(selected) ? selected : (selected ? MM_CUSTOM_TYPE_OPTION : '');
}

const MM_CUSTOM_TYPE_OPTION = '__custom__';

/** Показывает/прячет поле «Свой тип» под списком в зависимости от того, стоит
 *  ли список на «+ Свой тип…». show=false — поле прячется и очищается. */
function mmShowCustomTypeField(show) {
  const form = document.getElementById('mymarketProductCardForm');
  document.getElementById('mmCardTypeCustomWrap').hidden = !show;
  if (!show) form.elements.typeCustom.value = '';
}

/** Типы приложения для категории (по порядку приложения). */
function mmCanonTypes(category) {
  const sec = myMarketCanon[category];
  if (!sec) return [];
  const seen = new Set();
  const out = [];
  [...(sec.shelves || []).flatMap((x) => x.types), ...(sec.types || [])].forEach((t) => {
    const k = String(t).toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(t); }
  });
  return out;
}

/** Полки приложения для категории — это значения «Подкатегории». */
function mmCanonShelves(category) {
  return (myMarketCanon[category]?.shelves || []).map((x) => x.title);
}

/** Список типов: сначала типы из приложения для выбранной категории, ниже —
 *  «Прочие» (были заведены раньше, в приложении плитки нет — товар виден только
 *  в «Все товары»), и «+ Свой тип…». Если текущий type вне списка — остаётся в
 *  поле «Свой тип», а не теряется. */
function fillMyMarketTypeSelect(category, type) {
  const form = document.getElementById('mymarketProductCardForm');
  const canon = mmCanonTypes(category);
  const canonKeys = new Set(canon.map((t) => t.toLowerCase()));
  const others = (myMarketCatalog.find((c) => c.category === category)?.types ?? []).filter((t) => !canonKeys.has(t.toLowerCase()));
  const all = [...canon, ...others];
  const isKnown = !type || all.includes(type);
  mmSetSelectOptions(form.elements.type, canon, type, true);
  if (others.length) {
    const sel = form.elements.type;
    const custom = Array.from(sel.options).find((o) => o.value === MM_CUSTOM_TYPE_OPTION);
    const grp = document.createElement('optgroup');
    grp.label = 'Прочие (нет в приложении)';
    others.forEach((v) => { const o = document.createElement('option'); o.value = v; o.textContent = v; grp.appendChild(o); });
    sel.insertBefore(grp, custom || null);
    sel.value = type && all.includes(type) ? type : (type ? MM_CUSTOM_TYPE_OPTION : '');
  }
  mmShowCustomTypeField(!isKnown);
  if (!isKnown) form.elements.typeCustom.value = type;
  mmUpdateTypeCanonNote(category, type);
}

/** Пометка под списками: тип вне справочника приложения. */
function mmUpdateTypeCanonNote(category, type) {
  const el = document.getElementById('mmCardTypeCanonNote');
  if (!el) return;
  const canon = mmCanonTypes(category);
  el.textContent = category && type && canon.length && !canon.some((t) => t.toLowerCase() === type.toLowerCase())
    ? 'Такого типа нет в приложении: товар будет виден только в «Все товары» раздела. Выберите тип из списка.'
    : '';
}

/** Подкатегория = полка приложения. У разделов без полок список пустой. Прежнее
 *  значение, которого нет среди полок, остаётся выбранным (помечено), не стирается. */
function fillMyMarketSubcategorySelect(category, sub) {
  const form = document.getElementById('mymarketProductCardForm');
  const sel = form.elements.subcategory;
  const shelves = mmCanonShelves(category);
  sel.innerHTML = '';
  const ph = document.createElement('option');
  ph.value = '';
  ph.textContent = shelves.length ? '— выберите —' : '— у раздела нет подкатегорий —';
  sel.appendChild(ph);
  shelves.forEach((v) => { const o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o); });
  if (sub && !shelves.includes(sub)) {
    const o = document.createElement('option');
    o.value = sub;
    o.textContent = `${sub} (прежнее, нет в приложении)`;
    sel.appendChild(o);
  }
  sel.value = sub || '';
}

/** Выбран тип → подкатегория подставляется по полке, где он лежит в приложении
 *  (если полок несколько — остаётся уже выбранная, если она подходит). */
function mmSyncSubcategoryForType(category, type) {
  const form = document.getElementById('mymarketProductCardForm');
  const shelves = myMarketCanon[category]?.shelves || [];
  if (!shelves.length || !type) return;
  const hit = shelves.filter((x) => x.types.some((t) => t.toLowerCase() === type.toLowerCase())).map((x) => x.title);
  if (!hit.length) return;
  if (!hit.includes(form.elements.subcategory.value)) fillMyMarketSubcategorySelect(category, hit[0]);
}

/**
 * Жёсткий список разделов витрины — НЕ из мест использования, НЕ из дерева
 * Ozon, ничего сюда не добавляется автоматически. Тот же список, в том же
 * порядке — src/config/shopCategories.ts (SHOP_CATEGORIES), менять нужно оба.
 */
const MM_SHOP_CATEGORIES = [
  'Женская одежда', 'Мужская одежда', 'Детская одежда', 'Обувь', 'Ювелирные украшения', 'Электроника',
  'Бытовая техника', 'Красота и здоровье', 'Дом и сад', 'Мебель', 'Аксессуары', 'Строительство и ремонт',
  'Автотовары', 'Продукты питания', 'Товары для животных', 'Детские товары', 'Спорт и отдых', 'Аптека',
  'Канцелярия', 'Бытовая химия', 'Транспортные средства', 'Игры и консоли', 'Туризм, охота и рыбалка',
];

/**
 * Список «Категория» — фиксированные 23 пункта, без исключений. Если у
 * товара сейчас стоит старое значение вне этого списка (украшение, Кухня,
 * нижний регистр и т.п.) — в select оно НЕ добавляется и НЕ выбирается
 * автоматически: список остаётся на «— выберите —», а рядом показывается,
 * что реально сохранено в базе. Продавец должен явно переизбрать раздел.
 */
function fillMyMarketCategorySelect(category, type, sub) {
  const form = document.getElementById('mymarketProductCardForm');
  // sub не передали (клик по подсказке, перезаполнение) — остаётся то, что выбрано сейчас.
  const wantSub = sub === undefined ? form.elements.subcategory.value : sub;
  mmSetSelectOptions(form.elements.category, MM_SHOP_CATEGORIES, category, false);
  const inList = !!category && MM_SHOP_CATEGORIES.includes(category);
  document.getElementById('mmCardCategoryOutOfListWarn').textContent =
    category && !inList ? `сейчас в базе: «${category}» (вне списка, выберите раздел)` : '';
  fillMyMarketTypeSelect(inList ? category : '', type);
  fillMyMarketSubcategorySelect(inList ? category : '', wantSub);
  if (inList && sub === undefined) mmSyncSubcategoryForType(category, type);
}

/** Блок под полями: «По названию: …» и «Ещё: …» — по одному варианту в строке. */
async function refreshMyMarketCardHints() {
  const box = document.getElementById('mmCardCategoryHints');
  const name = document.getElementById('mymarketProductCardForm').elements.name.value.trim();
  const seq = ++myMarketHintsSeq;
  if (!name) { box.innerHTML = ''; return; }
  let r = null;
  try { r = await api(`/shop-admin/category-hints?name=${encodeURIComponent(name)}`); } catch { r = null; }
  if (seq !== myMarketHintsSeq) return;
  const variants = Array.isArray(r?.variants) ? r.variants : [];
  if (!variants.length) {
    box.innerHTML = '<span style="color:var(--text-faint)">По названию подсказки нет — выберите категорию и тип из списка.</span>';
    return;
  }
  box.innerHTML = variants.map((v, i) => `
    <div>${i === 0 ? 'По названию' : 'Ещё'}: <button type="button" class="link-btn" data-hint-index="${i}" style="color:var(--accent);text-decoration:underline;font-size:12.5px">${mmEsc(v.category)} / ${mmEsc(v.type)}</button></div>
  `).join('');
  box.querySelectorAll('button[data-hint-index]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = variants[Number(btn.dataset.hintIndex)];
      myMarketCardCategoryTouched = true; // выбрано пользователем — источник «с названия» снимается
      const cf = document.getElementById('mymarketProductCardForm');
      fillMyMarketCategorySelect(v.category, v.type, v.category === cf.elements.category.value ? undefined : '');
    });
  });
}

/** Открывает списки и подсказки в карточке; каталог догружается в фоне. */
function initMyMarketCardCategoryFields(category, type, sub) {
  myMarketCardCategoryTouched = false;
  fillMyMarketCategorySelect(category, type, sub || '');
  // Каталог мог быть ещё не загружен (myMarketCatalog=[]) — тогда list из типов
  // пуст, и тип уходит в «+ Свой тип…», даже если он на самом деле известный.
  // Перезаполняем список тем же (исходным!) значением после загрузки каталога —
  // читать form.elements.type.value здесь нельзя: он уже мог стать '__custom__'.
  loadMyMarketCardCatalog().then(() => {
    if (myMarketCardCategoryTouched) return; // пользователь уже сам что-то выбрал — не перебиваем
    fillMyMarketCategorySelect(category, type, sub || '');
  });
  refreshMyMarketCardHints();
}

const MY_MARKET_NAME_CATS_CHUNK = 200;

/** «Проставить категории по названиям»: только товары из «Без категории» с пустыми
 *  category и type, пачками. Спорные (несколько вариантов / нет совпадений) остаются пустыми. */
async function runMyMarketApplyNameCategories() {
  const targets = myMarketProductsCache.filter((p) => myMarketStatusOf(p) === 'nocat' && !p.category && !p.type);
  if (!targets.length) { showToast('В «Без категории» нет товаров с пустыми категорией и типом'); return; }
  if (!confirm(`Проставить категорию и тип по названию для ${targets.length} товар(ов) из «Без категории»? Заполнятся только пустые поля, товары в продажу не включаются. Спорные и без совпадений останутся пустыми.`)) return;

  const btn = document.getElementById('mmProdApplyNameCatsBtn');
  btn.disabled = true;
  const total = { applied: 0, multiple: 0, none: 0, alreadyFilled: 0 };
  const ids = targets.map((p) => p.id);
  try {
    for (let i = 0; i < ids.length; i += MY_MARKET_NAME_CATS_CHUNK) {
      btn.textContent = `Проставляю… ${Math.min(i + MY_MARKET_NAME_CATS_CHUNK, ids.length)} из ${ids.length}`;
      const r = await api('/shop-admin/products/apply-name-categories', { method: 'POST', body: JSON.stringify({ ids: ids.slice(i, i + MY_MARKET_NAME_CATS_CHUNK) }) });
      total.applied += r.applied; total.multiple += r.multiple; total.none += r.none; total.alreadyFilled += r.alreadyFilled;
    }
  } catch (err) {
    alert(`Не удалось проставить категории${total.applied ? ` (успело: ${total.applied})` : ''}: ` + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '🏷 Проставить категории по названиям';
  }

  myMarketSelectedProductIds.clear();
  await loadMyMarketProducts();
  // После простановки открываем «Без категории»: там остались только спорные.
  document.querySelectorAll('#mymarketProductFilterTabs button').forEach((b) => b.classList.toggle('is-active', b.dataset.filter === 'nocat'));
  renderMyMarketProductsTable();
  const left = total.multiple + total.none;
  alert(`Проставлено по названию: ${total.applied}.\nОсталось в «Без категории»: ${left} — спорные: несколько вариантов ${total.multiple}, нет совпадений ${total.none}.${total.alreadyFilled ? `\nПропущено уже заполненных: ${total.alreadyFilled}.` : ''}\nПродажа ни у одного товара не включалась.`);
}

// Новая карточка, открытая из витрины («+ Новый товар»): после создания товар
// сразу привязывается к этой витрине. null — обычное создание из раздела «Товары».
let myMarketCardShowcaseLink = null; // { showcaseId, onDone(message) }
let myMarketCardSaving = false;

function openMyMarketNewProductCardForShowcase(showcaseId, onDone) {
  openMyMarketNewProductCard();
  myMarketCardShowcaseLink = { showcaseId, onDone };
  document.getElementById('mymarketCardWarning').textContent = 'Товар будет виден только в этой витрине и не попадёт в общий каталог My Market. Чтобы он показывался в приложении, включите «В продаже» (нужны категория, тип и цена).';
  document.getElementById('mymarketProductCardForm').elements.shopActive.checked = true;
}

// Редактирование товара из блока «Товары витрины»: та же карточка, что в разделе «Товары».
// После сохранения вызывается onDone(message) — витрина перечитывает список.
let myMarketCardEditDone = null;

async function openMyMarketProductCardForShowcase(productId, onDone) {
  // Свежий список товаров (товара может не быть в кэше раздела «Товары»; и кэш мог устареть).
  myMarketProductsCache = await api('/products');
  if (!myMarketProductsCache.some((x) => x.id === productId)) throw new Error('Товар не найден в каталоге (возможно, удалён)');
  openMyMarketProductCard(productId);
  myMarketCardEditDone = onDone;
}

function openMyMarketNewProductCard() {
  myMarketCardShowcaseLink = null;
  myMarketCardEditDone = null;
  myMarketEditingProductId = null;
  myMarketVariantState = null; // новый товар ещё не сохранён — вкладка «Варианты» покажет подсказку сохранить сначала
  const form = document.getElementById('mymarketProductCardForm');
  form.reset();
  form.elements.id.value = '';
  form.elements.sku.value = generateMyMarketSku();
  document.getElementById('mmCardSkuHint').textContent = ''; // новый товар витрины — своего внутреннего префикса площадки нет
  form.elements.shopStock.value = 0;
  form.elements.shopActive.checked = false;
  myMarketCardImages = [];
  myMarketCardVideo = null;
  initMyMarketCardCategoryFields('', '');
  renderMyMarketMediaGrid();
  renderMyMarketVideoPreview();
  document.getElementById('mymarketCardWarning').textContent = 'Новый товар витрины — не связан с Kaspi/Ozon/WB.';
  switchMyMarketCardTab('info');
  document.getElementById('mymarketProductCardOverlay').hidden = false;
}

function openMyMarketProductCard(id) {
  const p = myMarketProductsCache.find((x) => x.id === id);
  if (!p) return;
  myMarketCardEditDone = null; // обычное открытие; из витрины колбэк выставляется после вызова
  myMarketCardShowcaseLink = null;
  myMarketEditingProductId = id;
  myMarketVariantState = null; // пересчитать с нуля под открываемый товар, не унаследовать от прошлой карточки
  const form = document.getElementById('mymarketProductCardForm');
  form.elements.id.value = p.id;
  form.elements.sku.value = p.sku;
  const skuHintEl = document.getElementById('mmCardSkuHint');
  skuHintEl.textContent = p.shopArticle ? `на витрине: ${p.shopArticle}` : '';
  form.elements.name.value = p.name;
  form.elements.shopPrice.value = p.shopPrice ?? '';
  form.elements.shopOldPrice.value = p.shopOldPrice ?? '';
  form.elements.shopCost.value = p.shopCost ?? '';
  form.elements.shopStock.value = p.shopStock ?? 0;
  form.elements.shopDelivery.value = p.shopDelivery ?? '';
  initMyMarketCardCategoryFields(p.category ?? '', p.type ?? '', p.subcategory ?? '');
  form.elements.description.value = p.description ?? '';
  form.elements.composition.value = p.composition ?? '';
  form.elements.videoUrl.value = p.videoUrl ?? '';
  try { myMarketCardImages = p.images ? JSON.parse(p.images) : []; } catch { myMarketCardImages = []; }
  // Пока своих фото витрины нет — стартуем с фото площадки (marketImages).
  // Если свои есть, они не подменяются.
  if (!Array.isArray(myMarketCardImages) || !myMarketCardImages.length) {
    try {
      const fromMarket = p.marketImages ? JSON.parse(p.marketImages) : [];
      myMarketCardImages = Array.isArray(fromMarket) ? fromMarket.slice(0, 10) : [];
    } catch { myMarketCardImages = []; }
  }
  myMarketCardVideo = p.shopVideo ?? null;
  myMarketCardQty = mmxParse(p.quantityVariants);
  resetMyMarketQtyAddForm();
  myMarketCardDetails = (Array.isArray(p.details) ? p.details : mmxParse(p.details)).filter((u) => typeof u === 'string');
  myMarketCardVideos = Array.isArray(p.videos) ? p.videos.filter((u) => typeof u === 'string') : [];
  mmHangerSet(p.hanger);
  if (window.liveGoodsSet) window.liveGoodsSet(p.live);
  mmDisplaySet(p.displayMode, p.shelfImage, p.hanger);
  mmSizesSet(p.sizes);
  mmClothesSet(p.gender, p.brand);
  document.getElementById('mmVideosStatus').textContent = '';
  renderMyMarketQtyList();
  renderMyMarketDetailsList();
  renderMyMarketVideosList();
  renderMyMarketMediaGrid();
  renderMyMarketVideoPreview();
  form.elements.shopActive.checked = !!p.shopActive;
  document.getElementById('mymarketCardWarning').textContent = (!p.category || !p.type)
    ? 'Без category и type нельзя включить «В продаже».'
    : '';
  switchMyMarketCardTab('info');
  document.getElementById('mymarketProductCardOverlay').hidden = false;
}

function closeMyMarketProductCard() {
  document.getElementById('mymarketProductCardOverlay').hidden = true;
  myMarketEditingProductId = null;
  myMarketCardImages = [];
  myMarketCardVideo = null;
  myMarketCardQty = [];
  resetMyMarketQtyAddForm();
  myMarketCardDetails = [];
  myMarketCardVideos = [];
  mmHangerSet(null);
  if (window.liveGoodsSet) window.liveGoodsSet(null);
  mmDisplaySet(null, null, null);
  mmSizesSet([]);
  mmClothesSet(null, null);
  myMarketCardShowcaseLink = null;
  myMarketCardEditDone = null;
}

// ---------------------------------------------------------------------
// Медиа: сетка фото с drag-переупорядочиванием, загрузка файлом/URL
// ---------------------------------------------------------------------
function renderMyMarketMediaGrid() {
  const grid = document.getElementById('mmMediaGrid');
  if (!myMarketCardImages.length) {
    grid.innerHTML = `<p style="color:var(--text-faint);font-size:12.5px;grid-column:1/-1">Фото ещё не добавлены</p>`;
    return;
  }
  grid.innerHTML = myMarketCardImages.map((url, i) => `
    <div class="mm-media-item" draggable="true" data-index="${i}">
      ${i === 0 ? '<span class="mm-media-item__main-badge">Главное</span>' : ''}
      <img src="${url}" alt="" />
      <button type="button" class="mm-media-item__remove" data-index="${i}" title="Удалить">✕</button>
    </div>
  `).join('');

  grid.querySelectorAll('.mm-media-item__remove').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      myMarketCardImages.splice(Number(btn.dataset.index), 1);
      renderMyMarketMediaGrid();
    });
  });

  // Перетаскивание миниатюр для смены порядка (первая = главная).
  grid.querySelectorAll('.mm-media-item').forEach((item) => {
    item.addEventListener('dragstart', () => {
      myMarketDragFromIndex = Number(item.dataset.index);
      item.classList.add('is-dragging');
    });
    item.addEventListener('dragend', () => item.classList.remove('is-dragging'));
    item.addEventListener('dragover', (e) => { e.preventDefault(); item.classList.add('is-dragover'); });
    item.addEventListener('dragleave', () => item.classList.remove('is-dragover'));
    item.addEventListener('drop', (e) => {
      e.preventDefault();
      item.classList.remove('is-dragover');
      const toIndex = Number(item.dataset.index);
      if (myMarketDragFromIndex === null || myMarketDragFromIndex === toIndex) return;
      const [moved] = myMarketCardImages.splice(myMarketDragFromIndex, 1);
      myMarketCardImages.splice(toIndex, 0, moved);
      myMarketDragFromIndex = null;
      renderMyMarketMediaGrid();
    });
  });
}

function renderMyMarketVideoPreview() {
  const el = document.getElementById('mmVideoPreview');
  el.innerHTML = myMarketCardVideo
    ? `<video src="${myMarketCardVideo}" controls></video><br><button type="button" class="btn btn--ghost" id="mmRemoveVideoBtn" style="font-size:12px">Убрать видео</button>`
    : '';
  const removeBtn = document.getElementById('mmRemoveVideoBtn');
  if (removeBtn) removeBtn.addEventListener('click', () => { myMarketCardVideo = null; renderMyMarketVideoPreview(); });
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]); // без префикса data:...;base64,
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
}

const MM_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// Согласовано с сервером (src/routes/shopMedia.routes.ts) — 2.5 МБ, а не
// изначально заявленные 10, из-за предела Vercel на размер тела запроса.
const MM_IMAGE_MAX_MB = 2.5;

/**
 * Прямой fetch (не через общий хелпер api()) — специально, чтобы показать
 * в статусе загрузки РЕАЛЬНЫЙ текст ошибки от сервера (error + details),
 * а не общее "API error 500", которое раньше скрывало настоящую причину
 * (например, PayloadTooLargeError, замаскированный под "внутреннюю ошибку").
 */
// Баннеры главной: ещё GIF и короткие видео. Предел согласован с сервером (MAX_BANNER_BYTES) —
// Vercel не пропускает тело запроса больше ~4.5 МБ, а в base64 файл вырастает на треть.
const MM_BANNER_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'];
const MM_BANNER_MAX_BYTES = 3000000;
const MM_BANNER_MAX_VIDEO_SEC = 10;
const MM_BANNER_FORMAT_ERROR = 'Формат не поддерживается. Нужен JPEG, PNG, WEBP, GIF, MP4 или WEBM';

function mmIsVideoUrl(url) {
  return /\.(mp4|webm)(\?|#|$)/i.test(String(url || ''));
}

/** Превью баннера: видео → <video autoplay loop muted>, иначе <img>. */
function mmBannerPreviewEl(url) {
  if (mmIsVideoUrl(url)) {
    const v = document.createElement('video');
    v.src = url; v.autoplay = true; v.loop = true; v.muted = true; v.playsInline = true;
    v.setAttribute('autoplay', ''); v.setAttribute('loop', ''); v.setAttribute('muted', ''); v.setAttribute('playsinline', '');
    return v;
  }
  const img = document.createElement('img');
  img.alt = ''; img.src = url;
  return img;
}

/** Длительность видео из метаданных; null — не удалось определить (тогда не блокируем). */
function mmVideoDuration(file) {
  return new Promise((resolve) => {
    try {
      const v = document.createElement('video');
      const objUrl = URL.createObjectURL(file);
      const done = (d) => { URL.revokeObjectURL(objUrl); resolve(d); };
      v.preload = 'metadata';
      v.onloadedmetadata = () => done(Number.isFinite(v.duration) ? v.duration : null);
      v.onerror = () => done(null);
      setTimeout(() => done(null), 4000);
      v.src = objUrl;
    } catch { resolve(null); }
  });
}

// Картинка пуша: Android не показывает в уведомлении файлы тяжелее ~1 МБ — сжимаем в браузере до JPEG ≤ ~800 КБ.
async function mmShrinkForPush(file) {
  try {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || typeof createImageBitmap !== 'function') return file;
    if (file.size <= 700 * 1024 && file.type !== 'image/webp') return file;
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    for (const q of [0.85, 0.75, 0.65, 0.5]) {
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
      if (blob && blob.size <= 800 * 1024) return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
    }
    return file;
  } catch { return file; }
}

/** Ответ сервера → понятная ошибка (error + details как есть). */
async function mmUploadError(res) {
  let body = null;
  try { body = await res.json(); } catch { /* тело не JSON */ }
  const errText = body?.error ?? `HTTP ${res.status}`;
  const detailsText = body?.details ? ` — ${typeof body.details === 'string' ? body.details : JSON.stringify(body.details)}` : '';
  const err = new Error(errText + detailsText);
  err.isBlobMissing = body?.error === 'добавьте Blob';
  err.reason = body?.reason;
  return err;
}

/**
 * Прямая загрузка ВИДЕО в Cloudflare R2 (мимо Vercel, до 100 МБ): сервер выдаёт одноразовую
 * ссылку, браузер кладёт файл PUT-запросом. null — R2 на сервере не настроен (грузим по-старому).
 */
async function mmUploadDirect(file, purpose, onProgress) {
  const res = await fetch('/api/shop/admin/upload-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ purpose, filename: file.name, contentType: file.type, size: file.size }),
  });
  if (res.status === 501) {
    const err = await mmUploadError(res);
    if (err.reason === 'no_r2') return null;
    throw err;
  }
  if (!res.ok) throw await mmUploadError(res);
  const signed = await res.json();
  await new Promise((resolve, reject) => {
    // XHR, а не fetch — чтобы показывать проценты загрузки больших видео.
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', signed.uploadUrl);
    Object.entries(signed.headers || {}).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300
      ? resolve()
      : reject(new Error(`Cloudflare R2 не принял файл (HTTP ${xhr.status}). Проверьте права ключа R2.`)));
    xhr.onerror = async () => {
      // Браузер прячет ответ R2, если в бакете нет CORS-заголовков на ответе, хотя файл мог
      // уже загрузиться. Проверяем по публичной ссылке (тегу <video> CORS не нужен).
      if (await mmVideoUrlPlays(signed.url)) { resolve(); return; }
      reject(new Error(xhr.upload && mmLastPct < 100
        ? `Загрузка в Cloudflare R2 оборвалась на ${mmLastPct}%. Проверьте интернет и CORS бакета mymarket-videos (Cloudflare → R2 → mymarket-videos → Settings → CORS Policy: метод PUT, заголовок Content-Type, адрес https://unit-v4.vercel.app).`
        : 'Cloudflare R2 не ответил браузеру. Проверьте CORS бакета mymarket-videos (Cloudflare → R2 → mymarket-videos → Settings → CORS Policy: метод PUT, заголовок Content-Type, адрес https://unit-v4.vercel.app).'));
    };
    mmLastPct = 0;
    xhr.upload.addEventListener('progress', (e) => { if (e.lengthComputable) mmLastPct = Math.round((e.loaded / e.total) * 100); });
    xhr.send(file);
  });
  return signed.url;
}

let mmLastPct = 0;

const MM_VIDEO_CHUNK = 4 * 1000 * 1000; // как VIDEO_CHUNK_BYTES на сервере (предел Vercel ~4.5 МБ)
const MM_VIDEO_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Видео в R2 кусками по 4 МБ через наш сервер: браузер не соединяется с Cloudflare напрямую
 * (то соединение у части провайдеров рвётся на больших файлах). Упавший кусок — до 5 повторов.
 * null — R2 на сервере не настроен (тогда грузим старым способом).
 */
async function mmUploadVideoChunked(file, onProgress) {
  if (file.size > MM_VIDEO_MAX_BYTES) {
    throw new Error(`Файл слишком большой: ${(file.size / 1024 / 1024).toFixed(1)} МБ, максимум 100 МБ`);
  }
  const uploadId = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);
  const total = Math.max(1, Math.ceil(file.size / MM_VIDEO_CHUNK));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < total; i++) {
    const part = file.slice(i * MM_VIDEO_CHUNK, Math.min(file.size, (i + 1) * MM_VIDEO_CHUNK));
    let lastErr = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      try {
        const res = await fetch(`/api/shop/admin/video-chunk?uploadId=${encodeURIComponent(uploadId)}&index=${i}`, {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: part,
        });
        if (res.status === 501) { const e = await mmUploadError(res); if (e.reason === 'no_r2') return null; throw e; }
        if (!res.ok) throw await mmUploadError(res);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (attempt < 5) await sleep(1000 * attempt);
      }
    }
    if (lastErr) throw new Error(`Видео не загрузилось: часть ${i + 1} из ${total} не дошла после 5 попыток (${lastErr.message}). Проверьте интернет и попробуйте ещё раз.`);
    if (onProgress) onProgress(Math.min(99, Math.round(((i + 1) / total) * 100)));
  }
  if (onProgress) onProgress(99);
  const res = await fetch('/api/shop/admin/video-complete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadId, total, filename: file.name, contentType: file.type }),
  });
  if (res.status === 501) { const e = await mmUploadError(res); if (e.reason === 'no_r2') return null; throw e; }
  if (!res.ok) throw await mmUploadError(res);
  const body = await res.json();
  if (onProgress) onProgress(100);
  return body.url;
}

/** Открывается ли видео по ссылке (метаданные загрузились) — без CORS, через <video>. */
function mmVideoUrlPlays(url, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    const done = (ok) => { clearTimeout(t); v.removeAttribute('src'); v.load(); resolve(ok); };
    const t = setTimeout(() => done(false), timeoutMs);
    v.onloadedmetadata = () => done(true);
    v.onerror = () => done(false);
    v.src = url + (url.includes('?') ? '&' : '?') + 'check=' + Date.now();
  });
}

async function uploadMyMarketFile(file, opts) {
  const video = !!(opts && opts.video); // видео товара/витрины: только MP4/WEBM
  const banner = !!(opts && opts.banner);
  const onProgress = opts && opts.onProgress;
  if (video) {
    if (!['video/mp4', 'video/webm'].includes(file.type)) throw new Error('Формат не поддерживается. Нужен MP4 или WEBM');
  } else if (banner) {
    if (!MM_BANNER_TYPES.includes(file.type)) throw new Error(MM_BANNER_FORMAT_ERROR);
    if (file.type.startsWith('video/')) {
      const dur = await mmVideoDuration(file);
      if (dur !== null && dur > MM_BANNER_MAX_VIDEO_SEC + 0.5) {
        throw new Error(`Видео слишком длинное: ${dur.toFixed(1)} с, максимум ${MM_BANNER_MAX_VIDEO_SEC} с`);
      }
    }
  } else if (!MM_IMAGE_TYPES.includes(file.type)) {
    throw new Error(`Формат ${file.type || '(неизвестен)'} не поддерживается — нужен JPEG/PNG/WEBP`);
  }

  // 1) Видео — в Cloudflare R2 кусками через наш сервер, до 100 МБ (обрыв = повтор одного куска).
  if (file.type.startsWith('video/')) {
    const url = await mmUploadVideoChunked(file, onProgress);
    if (url) return url;
  }

  // 2) Фото (и видео, если R2 не настроен) — как раньше: через сервер, с прежними пределами.
  if (video || banner) {
    if (file.size > MM_BANNER_MAX_BYTES) {
      throw new Error(`Файл слишком большой: ${(file.size / 1e6).toFixed(1)} МБ, максимум ${MM_BANNER_MAX_BYTES / 1e6} МБ`);
    }
  } else if (file.size > MM_IMAGE_MAX_MB * 1024 * 1024) {
    throw new Error(`Файл слишком большой: ${(file.size / 1024 / 1024).toFixed(1)} МБ, максимум ${MM_IMAGE_MAX_MB} МБ`);
  }
  const dataBase64 = await readFileAsBase64(file);
  const res = await fetch('/api/shop/admin/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(banner
      ? { kind: 'image', purpose: 'banner', filename: file.name, contentType: file.type, dataBase64 }
      : video
        ? { kind: 'image', purpose: 'video', filename: file.name, contentType: file.type, dataBase64 }
        : { kind: 'image', filename: file.name, contentType: file.type, dataBase64 }),
  });
  if (!res.ok) throw await mmUploadError(res);
  const body = await res.json();
  return body.url;
}

async function handleMyMarketPhotoFiles(files) {
  const statusEl = document.getElementById('mmPhotoUploadStatus');
  const list = Array.from(files);
  if (myMarketCardImages.length + list.length > 10) {
    statusEl.textContent = `Можно не больше 10 фото (сейчас ${myMarketCardImages.length}, пытаешься добавить ещё ${list.length}).`;
    statusEl.style.color = 'var(--loss)';
    return;
  }
  for (const file of list) {
    statusEl.textContent = `Загружаю ${file.name}…`;
    statusEl.style.color = 'var(--text-faint)';
    try {
      const url = await uploadMyMarketFile(file);
      myMarketCardImages.push(url);
      renderMyMarketMediaGrid();
      statusEl.textContent = '';
    } catch (err) {
      statusEl.textContent = err.message;
      statusEl.style.color = err.isBlobMissing ? 'var(--warn)' : 'var(--loss)';
    }
  }
}

function renderMyMarketPreviewCard() {
  const form = document.getElementById('mymarketProductCardForm');
  const name = form.elements.name.value.trim() || '(без названия)';
  const price = form.elements.shopPrice.value;
  const oldPrice = form.elements.shopOldPrice.value;
  const img = myMarketCardImages[0];
  document.getElementById('mmPreviewCard').innerHTML = `
    ${img ? `<img src="${img}" alt="" />` : `<div style="aspect-ratio:1/1;background:var(--bg);display:flex;align-items:center;justify-content:center;color:var(--text-faint);font-size:12px">нет фото</div>`}
    <div class="mm-preview-body">
      <div class="mm-preview-name">${name}</div>
      <div>
        <span class="mm-preview-price">${price ? fmtMoney(Number(price)) : '—'}</span>
        ${oldPrice ? `<span class="mm-preview-oldprice">${fmtMoney(Number(oldPrice))}</span>` : ''}
      </div>
    </div>
  `;
}

async function saveMyMarketProductCard(e) {
  e.preventDefault();
  const form = e.target;
  const id = form.elements.id.value;
  const sku = form.elements.sku.value.trim();
  const category = form.elements.category.value.trim() || null;
  // Тип — либо из списка, либо (если выбрано «+ Свой тип…») из соседнего текстового
  // поля. Пустой тип по-прежнему можно сохранить — просто товар не попадёт в
  // плитку типа своей категории, останется в общей ленте (см. config/shopRules.ts).
  const typeRaw = form.elements.type.value === MM_CUSTOM_TYPE_OPTION ? form.elements.typeCustom.value : form.elements.type.value;
  const type = typeRaw.replace(/\s+/g, ' ').trim() || null;
  const shopActive = form.elements.shopActive.checked;

  // Тот же переключатель, что и на сервере (routes/products.routes.ts).
  if (shopActive && (!category || (MY_MARKET_TYPE_REQUIRED_FOR_SALE && !type))) {
    document.getElementById('mymarketCardWarning').textContent = MY_MARKET_TYPE_REQUIRED_FOR_SALE
      ? 'Нельзя включить «В продаже» без category и type — заполни оба поля.'
      : 'Нельзя включить «В продаже» без заполненной category.';
    switchMyMarketCardTab('attrs');
    return;
  }
  const liveBad = window.liveGoodsProblem && window.liveGoodsProblem();
  if (liveBad) {
    document.getElementById('mymarketCardWarning').textContent = '«Оживить товар»: ' + liveBad;
    switchMyMarketCardTab('live');
    return;
  }
  if (shopActive && form.elements.shopPrice.value === '') {
    document.getElementById('mymarketCardWarning').textContent = 'Нельзя включить «В продаже» без цены на витрине — укажи цену.';
    switchMyMarketCardTab('info');
    return;
  }

  const payload = {
    name: form.elements.name.value.trim(),
    shopPrice: form.elements.shopPrice.value === '' ? null : Number(form.elements.shopPrice.value),
    shopOldPrice: form.elements.shopOldPrice.value === '' ? null : Number(form.elements.shopOldPrice.value),
    shopCost: form.elements.shopCost.value === '' ? null : Number(form.elements.shopCost.value),
    shopStock: form.elements.shopStock.value === '' ? 0 : Number(form.elements.shopStock.value),
    shopDelivery: form.elements.shopDelivery.value || null,
    category,
    subcategory: form.elements.subcategory.value.trim() || null,
    type,
    description: form.elements.description.value.trim() || null,
    composition: form.elements.composition.value.trim() || null,
    images: myMarketCardImages.length ? JSON.stringify(myMarketCardImages) : null,
    shopVideo: myMarketCardVideo || null,
    videoUrl: form.elements.videoUrl.value.trim() || null,
    quantityVariants: myMarketCardQty,
    details: myMarketCardDetails,
    videos: myMarketCardVideos.slice(),
    hanger: mmHangerPayload(),
    ...(window.liveGoodsPayload ? { live: window.liveGoodsPayload() } : {}),
    displayMode: mmDisplayMode,
    shelfImage: mmDisplayMode === 'shelf' ? (mmHanger.side || null) : null,
    sizes: mmSizesPayload(),
    gender: (document.getElementById('mmGender') || {}).value || null,
    brand: ((document.getElementById('mmBrand') || {}).value || '').trim() || null,
    shopActive,
    // Пользователь сам выбирал категорию/тип (или кликнул вариант) — это уже его
    // выбор: пометка «с названия» снимается, синк Ozon это больше не перезаписывает.
    ...(myMarketCardCategoryTouched ? { categorySource: null } : {}),
    // Создан из витрины — только для витрин (в общий каталог не попадает).
    ...(!id && myMarketCardShowcaseLink ? { showcaseOnly: true } : {}),
  };

  // Новый тип, вписанный руками, — сразу в справочник категории, чтобы в
  // следующий раз он уже был в списке. Не блокирует сохранение карточки: если
  // запрос не прошёл, тип у товара всё равно сохранится, просто в списке его
  // придётся вписать ещё раз при следующей карточке.
  if (category && type && form.elements.type.value === MM_CUSTOM_TYPE_OPTION) {
    const known = myMarketCatalog.find((c) => c.category === category)?.types ?? [];
    if (!known.some((t) => t.toLowerCase() === type.toLowerCase())) {
      try {
        await api('/shop-admin/category-types', { method: 'POST', body: JSON.stringify({ category, type }) });
        await loadMyMarketCardCatalog();
      } catch (err) {
        console.warn('Не удалось добавить тип в справочник (товар всё равно сохранится):', err.message);
      }
    }
  }

  if (myMarketCardSaving) return; // повторный клик «Сохранить» не создаёт второй товар
  myMarketCardSaving = true;
  const showcaseLink = id ? null : myMarketCardShowcaseLink;
  const editDone = id ? myMarketCardEditDone : null;
  try {
    if (id) {
      await api(`/products/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      if (editDone) {
        closeMyMarketProductCard();
        try { await loadMyMarketProducts(); } catch { /* список «Товары» обновится при открытии вкладки */ }
        if (typeof editDone === 'function') await editDone('Изменения товара сохранены');
        return;
      }
    } else {
      // Новый товар витрины — явно НЕ подставляем kaspiSku/ozonOfferId/
      // wbArticle, это отдельный товар только для My Market.
      if (!sku) { document.getElementById('mymarketCardWarning').textContent = 'Не удалось сгенерировать SKU, попробуй ещё раз открыть карточку.'; return; }
      const created = await api('/products', { method: 'POST', body: JSON.stringify({ sku, costPrice: 0, ...payload }) });
      if (showcaseLink) {
        // Товар уже создан в каталоге. Если привязка не удалась — не теряем его и не создаём заново:
        // говорим об этом прямо, товар можно добавить в витрину поиском.
        let msg;
        try {
          await api(`/shop-admin/showcases/${encodeURIComponent(showcaseLink.showcaseId)}/products`, { method: 'POST', body: JSON.stringify({ productId: created.id }) });
          msg = 'Товар создан и добавлен в витрину (в общем каталоге его нет)';
        } catch (err) {
          msg = `Товар создан в каталоге, но в витрину не добавился (${err.message}). Найдите его поиском и добавьте.`;
        }
        closeMyMarketProductCard();
        try { await loadMyMarketProducts(); } catch { /* список «Товары» обновится при открытии вкладки */ }
        if (typeof showcaseLink.onDone === 'function') await showcaseLink.onDone(msg);
        return;
      }
    }
    closeMyMarketProductCard();
    await loadMyMarketProducts();
  } catch (err) {
    document.getElementById('mymarketCardWarning').textContent = 'Не удалось сохранить: ' + err.message;
  } finally {
    myMarketCardSaving = false;
  }
}


// ---------------------------------------------------------------------
// Цены и акции — только товары «В продаже» + баннеры (4 слота)
// ---------------------------------------------------------------------
async function loadMyMarketPrices() {
  const products = await api('/products');
  myMarketProductsCache = products;

  // ТОЛЬКО товары "В продаже" (shopActive=true) — не весь каталог
  // Kaspi/Ozon/WB. Раньше сюда попадали любые товары с намёком на витрину
  // (категория/цена заданы) — теперь строго по фактическому статусу.
  const rows = products.filter((p) => p.shopActive);

  const tableWrap = document.getElementById('mymarketPricesTableWrap');
  const emptyEl = document.getElementById('mymarketPricesEmpty');

  if (!rows.length) {
    tableWrap.hidden = true;
    emptyEl.hidden = false;
    emptyEl.innerHTML = `
      <p class="panel__hint">Нет товаров в продаже.</p>
      <button class="btn btn--accent" id="mymarketPricesGoProductsBtn">Перейти в «Товары»</button>
    `;
    document.getElementById('mymarketPricesGoProductsBtn').addEventListener('click', () => switchMyMarketTab('products'));
  } else {
    tableWrap.hidden = false;
    emptyEl.hidden = true;

    const tbody = document.querySelector('#mymarketPricesTable tbody');
    tbody.innerHTML = rows.map((p) => `
      <tr data-id="${p.id}">
        <td class="name-cell">${mmDisplayArticle(p)}</td>
        <td class="name-cell">${p.name}</td>
        <td class="num"><input class="cost-input" type="number" step="1" data-field="shopPrice" value="${p.shopPrice ?? ''}" placeholder="—" style="width:90px" /></td>
        <td class="num"><input class="cost-input" type="number" step="1" data-field="shopOldPrice" value="${p.shopOldPrice ?? ''}" placeholder="—" style="width:90px" /></td>
        <td class="num"><input class="cost-input" type="number" step="1" data-field="shopStock" value="${p.shopStock ?? 0}" style="width:70px" /></td>
        <td class="num"><input class="cost-input" type="number" step="1" data-field="shopCost" value="${p.shopCost ?? ''}" placeholder="нет закупа" style="width:90px" /></td>
        <td class="num" data-profit-cell>—</td>
        <td class="num" data-margin-cell>—</td>
      </tr>
    `).join('');

    // Сохранение по blur (уход с поля), а не по каждому "change" —
    // ровно как просили, ведёт себя чуть мягче при быстром табе между полями.
    // Себестоимость сохраняется точно так же, как цена (тот же путь).
    tbody.querySelectorAll('[data-field]').forEach((el) => {
      el.addEventListener('blur', async () => {
        const id = el.closest('tr').dataset.id;
        const field = el.dataset.field;
        const value = el.value === '' ? null : Number(el.value);
        try {
          await api(`/products/${id}`, { method: 'PUT', body: JSON.stringify({ [field]: value }) });
        } catch (err) {
          alert('Не удалось сохранить: ' + err.message);
        }
      });
      // Живой пересчёт прибыли/маржи при вводе — не дожидаясь сохранения,
      // чтобы продавец сразу видел эффект от цены/себестоимости.
      el.addEventListener('input', () => recalcMyMarketPriceRow(el.closest('tr')));
    });

    // Первичный расчёт при отрисовке таблицы.
    tbody.querySelectorAll('tr').forEach((tr) => recalcMyMarketPriceRow(tr));
  }

  await renderMyMarketBannerSlots();
  await initBannerTransitionSelect();
  await renderMyMarketUnderShowcase();
  await renderMyMarketStreets();
}

// Логистика APP пока фиксированная — 2000 ₸ с единицы (позже можно брать
// ShopOrder.logisticsCost по факту заказа). Налог APP — фиксированные 4%,
// не общая настраиваемая ставка (та же, что и на бэкенде в getSummary/
// getSummaryByMarketplace для marketplace=APP, см. analytics.routes.ts).
const MM_APP_LOGISTICS_PER_UNIT = 2000;
const MM_APP_TAX_RATE = 0.04;

/**
 * Прибыль = цена − себестоимость − налог(4%) − логистика(2000 фикс).
 * Пока себестоимость не заполнена — честно показываем "нет закупа", а не
 * считаем её нулём (иначе прибыль/маржа выглядели бы завышенными).
 */
function recalcMyMarketPriceRow(tr) {
  const priceInput = tr.querySelector('[data-field="shopPrice"]');
  const costInput = tr.querySelector('[data-field="shopCost"]');
  const profitCell = tr.querySelector('[data-profit-cell]');
  const marginCell = tr.querySelector('[data-margin-cell]');

  const price = priceInput.value === '' ? null : Number(priceInput.value);
  const cost = costInput.value === '' ? null : Number(costInput.value);

  if (price == null) {
    profitCell.textContent = '—';
    marginCell.textContent = '—';
    return;
  }
  if (cost == null) {
    profitCell.textContent = 'нет закупа';
    profitCell.style.color = 'var(--text-faint)';
    marginCell.textContent = '—';
    return;
  }

  const tax = price * MM_APP_TAX_RATE;
  const profit = price - cost - tax - MM_APP_LOGISTICS_PER_UNIT;
  const marginPct = price > 0 ? (profit / price) * 100 : 0;

  profitCell.textContent = fmtMoney(profit);
  profitCell.style.color = profit >= 0 ? 'var(--accent)' : 'var(--loss)';
  marginCell.textContent = fmtPct(marginPct);
  marginCell.style.color = marginPct >= 0 ? 'var(--accent)' : 'var(--loss)';
}

/**
 * Баннеры — отдельная сущность ShopBanner (не поле товара): своя картинка
 * (URL), заголовок, подзаголовок, ссылка на sku ИЛИ категорию, вкл/выкл.
 * 4 фиксированных слота, сервер всегда отдаёт ровно 4 записи.
 */
// Переходы баннеров в приложении (главная и витрины) — сохраняются сразу при выборе.
async function initBannerTransitionSelect() {
  let cur = {};
  try { cur = await api('/shop-admin/ui-settings'); } catch { /* оставляем как есть */ }
  for (const [selId, stId] of [['mmBannerTransition', 'mmBannerTransitionStatus'], ['mmShowcaseTransition', 'mmShowcaseTransitionStatus'], ['mmCaptionEffect', 'mmCaptionEffectStatus']]) {
    const sel = document.getElementById(selId);
    const st = document.getElementById(stId);
    if (!sel) continue;
    sel.value = cur[sel.dataset.key] || sel.options[0].value;
    if (sel.dataset.bound) continue;
    sel.dataset.bound = '1';
    sel.addEventListener('change', async () => {
      st.textContent = 'Сохраняю…';
      try {
        await api('/shop-admin/ui-settings', { method: 'PUT', body: JSON.stringify({ [sel.dataset.key]: sel.value }) });
        st.textContent = 'Сохранено — в приложении обновится при следующем открытии главной';
      } catch (err) {
        st.textContent = 'Ошибка: ' + err.message;
      }
    });
  }
}

async function renderMyMarketBannerSlots(scrollToEnd = false) {
  const container = document.getElementById('mymarketBannerSlots');
  const banners = await api('/shop-admin/banners');
  const titleEl = document.getElementById('mymarketBannersTitle');
  if (titleEl) {
    const on = banners.filter((b) => b.active && b.imageUrl).length;
    titleEl.textContent = `Баннеры главной приложения (${banners.length}, включено ${on})`;
  }

  container.innerHTML = banners.map((b, i) => `
    <div class="banner-slot" data-slot="${b.slot}" data-num="${i + 1}" style="flex:0 0 270px;scroll-snap-align:start">
      ${b.imageUrl && mmIsVideoUrl(b.imageUrl) ? `<video src="${b.imageUrl}" autoplay loop muted playsinline></video>` : b.imageUrl ? `<img src="${b.imageUrl}" alt="" onerror="this.style.display='none'" />` : `<div style="width:100%;height:90px;background:var(--bg);border-radius:6px;display:flex;align-items:center;justify-content:center;color:var(--text-faint);font-size:11px">нет фото</div>`}
      <input type="text" placeholder="URL фото баннера" class="cost-input mm-banner-image" value="${b.imageUrl ?? ''}" />
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <button type="button" class="btn btn--ghost mm-banner-upload-btn" style="font-size:12px">Загрузить с компьютера</button>
        <input type="file" class="mm-banner-file" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm" hidden />
        <span class="mm-banner-upload-status" style="font-size:11px;color:var(--text-faint)"></span>
      </div>
      <input type="text" placeholder="Заголовок" class="cost-input mm-banner-title" value="${b.title ?? ''}" />
      <input type="text" placeholder="Подзаголовок" class="cost-input mm-banner-subtitle" value="${b.subtitle ?? ''}" />
      <div style="display:flex;gap:6px">
        <select class="cost-input mm-banner-linktype" style="flex:1">
          <option value="sku" ${b.linkType === 'sku' || !b.linkType ? 'selected' : ''}>Товар (SKU)</option>
          <option value="category" ${b.linkType === 'category' ? 'selected' : ''}>Категория</option>
        </select>
        <input type="text" placeholder="sku или категория" class="cost-input mm-banner-linkvalue" value="${b.linkValue ?? ''}" style="flex:1" />
      </div>
      <label style="display:flex;align-items:center;gap:6px;flex-direction:row;font-size:12px;color:var(--text-muted)">
        <input type="checkbox" class="mm-banner-active" style="width:auto" ${b.active ? 'checked' : ''} /> Включён (виден в приложении)
      </label>
      <div style="display:flex;gap:6px">
        <button class="btn btn--ghost mm-banner-save" style="font-size:12px;flex:1">Сохранить баннер ${i + 1}</button>
        <button class="btn btn--ghost mm-banner-delete" style="font-size:12px;color:var(--loss)">Удалить</button>
      </div>
    </div>
  `).join('') + `
    <div style="flex:0 0 200px;display:flex;align-items:center;justify-content:center;border:1px dashed var(--border,#ccc);border-radius:8px;min-height:200px">
      <button class="btn btn--ghost" id="mmBannerAdd" style="font-size:13px">+ Добавить баннер</button>
    </div>`;

  document.getElementById('mmBannerAdd').addEventListener('click', async () => {
    try {
      await api('/shop-admin/banners', { method: 'POST' });
      await renderMyMarketBannerSlots(true);
    } catch (err) {
      alert('Не удалось добавить баннер: ' + err.message);
    }
  });
  if (scrollToEnd) container.scrollLeft = container.scrollWidth;

  container.querySelectorAll('.banner-slot').forEach((slotEl) => {
    // Загрузка фото с компьютера: файл → Blob (uploadMyMarketFile) → ссылка в поле «URL фото баннера» + превью.
    // Сохраняется, как и раньше, только по кнопке «Сохранить слот».
    const fileInput = slotEl.querySelector('.mm-banner-file');
    const uploadBtn = slotEl.querySelector('.mm-banner-upload-btn');
    const uploadStatus = slotEl.querySelector('.mm-banner-upload-status');
    uploadBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      uploadBtn.disabled = true;
      uploadStatus.style.color = 'var(--text-faint)';
      uploadStatus.textContent = 'Загружаю…';
      try {
        const url = await uploadMyMarketFile(file, { banner: true });
        slotEl.querySelector('.mm-banner-image').value = url;
        slotEl.firstElementChild.replaceWith(mmBannerPreviewEl(url));
        uploadStatus.textContent = 'Загружено — нажмите «Сохранить слот»';
      } catch (err) {
        uploadStatus.style.color = 'var(--loss)';
        uploadStatus.textContent = 'Не удалось загрузить: ' + err.message;
      } finally {
        uploadBtn.disabled = false;
      }
    });

    slotEl.querySelector('.mm-banner-delete').addEventListener('click', async () => {
      if (!confirm(`Удалить баннер ${slotEl.dataset.num}?`)) return;
      try {
        const left = container.scrollLeft;
        await api(`/shop-admin/banners/${slotEl.dataset.slot}`, { method: 'DELETE' });
        await renderMyMarketBannerSlots();
        container.scrollLeft = left;
      } catch (err) {
        alert('Не удалось удалить баннер: ' + err.message);
      }
    });

    slotEl.querySelector('.mm-banner-save').addEventListener('click', async () => {
      const slot = slotEl.dataset.slot;
      const payload = {
        imageUrl: slotEl.querySelector('.mm-banner-image').value.trim() || null,
        title: slotEl.querySelector('.mm-banner-title').value.trim() || null,
        subtitle: slotEl.querySelector('.mm-banner-subtitle').value.trim() || null,
        linkType: slotEl.querySelector('.mm-banner-linktype').value,
        linkValue: slotEl.querySelector('.mm-banner-linkvalue').value.trim() || null,
        active: slotEl.querySelector('.mm-banner-active').checked,
      };
      try {
        const left = container.scrollLeft;
        await api(`/shop-admin/banners/${slot}`, { method: 'PUT', body: JSON.stringify(payload) });
        await renderMyMarketBannerSlots();
        container.scrollLeft = left;
      } catch (err) {
        alert('Не удалось сохранить баннер: ' + err.message);
      }
    });
  });
}

/** Реклама под витринами — одна полоса (слот 4): фото 1080×250, необязательная ссылка, вкл/выкл. */
/** Подсказки улиц: сколько улиц загружено по городам и кнопки загрузки из OpenStreetMap. */
async function renderMyMarketStreets() {
  const box = document.getElementById('mymarketStreets');
  if (!box) return;
  const statusEl = document.getElementById('mmStreetsStatus');
  const allBtn = document.getElementById('mmStreetsAllBtn');
  let stats;
  try {
    stats = await api('/shop-admin/streets/stats');
  } catch (e) {
    box.textContent = 'Не удалось получить список: ' + e.message;
    return;
  }
  box.innerHTML = stats.cities.map((c) => `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid var(--border,#ddd);border-radius:6px;padding:6px 10px">
      <span style="font-size:13px">${c.city}<br><span class="mm-st-count" data-city="${c.city}" style="font-size:11px;color:var(--text-faint)">${c.count ? c.count + ' улиц' : 'не загружено'}</span></span>
      <button class="btn btn--ghost mm-st-load" data-city="${c.city}" style="font-size:12px">Загрузить</button>
    </div>`).join('');

  async function loadCity(city, btn) {
    const cnt = box.querySelector(`.mm-st-count[data-city="${city}"]`);
    btn.disabled = true;
    cnt.style.color = 'var(--text-faint)';
    cnt.textContent = 'загружаю…';
    try {
      const r = await api('/shop-admin/streets/import', { method: 'POST', body: JSON.stringify({ city }) });
      cnt.textContent = r.count + ' улиц';
      return true;
    } catch (e) {
      cnt.style.color = '#c0392b';
      cnt.textContent = 'ошибка: ' + (e.body?.error || e.message).slice(0, 120);
      return false;
    } finally {
      btn.disabled = false;
    }
  }
  box.querySelectorAll('.mm-st-load').forEach((btn) => {
    btn.addEventListener('click', () => loadCity(btn.dataset.city, btn));
  });
  allBtn.onclick = async () => {
    allBtn.disabled = true;
    const btns = [...box.querySelectorAll('.mm-st-load')];
    let ok = 0;
    for (let i = 0; i < btns.length; i++) {
      statusEl.textContent = `Город ${i + 1} из ${btns.length}…`;
      if (await loadCity(btns[i].dataset.city, btns[i])) ok += 1;
    }
    statusEl.textContent = `Готово: загружено ${ok} из ${btns.length}`;
    allBtn.disabled = false;
  };
}

async function renderMyMarketUnderShowcase() {
  const container = document.getElementById('mymarketUnderShowcase');
  if (!container) return;
  const b = await api('/shop-admin/under-showcase-banner');
  container.innerHTML = `
    <div class="banner-slot" style="display:flex;flex-direction:column;gap:8px">
      ${b.imageUrl ? `<img src="${b.imageUrl}" alt="" style="width:100%;aspect-ratio:1080/250;object-fit:cover;border-radius:6px" onerror="this.style.display='none'" />`
        : `<div style="width:100%;aspect-ratio:1080/250;background:var(--bg);border-radius:6px;display:flex;align-items:center;justify-content:center;color:var(--text-faint);font-size:11px">нет фото</div>`}
      <input type="text" placeholder="URL фото полосы (1080×250)" class="cost-input mm-us-image" value="${b.imageUrl ?? ''}" />
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <button type="button" class="btn btn--ghost mm-us-upload-btn" style="font-size:12px">Загрузить с компьютера</button>
        <input type="file" class="mm-us-file" accept="image/jpeg,image/png,image/webp,image/gif" hidden />
        <span class="mm-us-upload-status" style="font-size:11px;color:var(--text-faint)"></span>
      </div>
      <div style="display:flex;gap:6px">
        <select class="cost-input mm-us-linktype" style="flex:1">
          <option value="sku" ${b.linkType === 'sku' || !b.linkType ? 'selected' : ''}>Товар (SKU)</option>
          <option value="category" ${b.linkType === 'category' ? 'selected' : ''}>Категория</option>
        </select>
        <input type="text" placeholder="sku или категория (можно пусто)" class="cost-input mm-us-linkvalue" value="${b.linkValue ?? ''}" style="flex:1" />
      </div>
      <label style="display:flex;align-items:center;gap:6px;flex-direction:row;font-size:12px;color:var(--text-muted)">
        <input type="checkbox" class="mm-us-active" style="width:auto" ${b.active ? 'checked' : ''} /> Включена (видна в приложении)
      </label>
      <button class="btn btn--ghost mm-us-save" style="font-size:12px">Сохранить</button>
    </div>`;
  const fileInput = container.querySelector('.mm-us-file');
  const uploadBtn = container.querySelector('.mm-us-upload-btn');
  const status = container.querySelector('.mm-us-upload-status');
  uploadBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    uploadBtn.disabled = true;
    status.style.color = 'var(--text-faint)';
    status.textContent = 'Загружаю…';
    try {
      const url = await uploadMyMarketFile(file, { banner: true });
      container.querySelector('.mm-us-image').value = url;
      status.textContent = 'Загружено — нажмите «Сохранить»';
    } catch (err) {
      status.style.color = 'var(--loss)';
      status.textContent = 'Не удалось загрузить: ' + err.message;
    } finally {
      uploadBtn.disabled = false;
    }
  });
  container.querySelector('.mm-us-save').addEventListener('click', async () => {
    const value = container.querySelector('.mm-us-linkvalue').value.trim();
    const payload = {
      imageUrl: container.querySelector('.mm-us-image').value.trim() || null,
      linkType: value ? container.querySelector('.mm-us-linktype').value : null,
      linkValue: value || null,
      active: container.querySelector('.mm-us-active').checked,
    };
    try {
      await api('/shop-admin/under-showcase-banner', { method: 'PUT', body: JSON.stringify(payload) });
      await renderMyMarketUnderShowcase();
    } catch (err) {
      alert('Не удалось сохранить рекламу под витринами: ' + err.message);
    }
  });
}


// ---------------------------------------------------------------------
// Заказы — ShopOrder, статусы, печать накладной
// ---------------------------------------------------------------------
const MY_MARKET_STATUS_LABELS = {
  pending_payment: 'Ожидает оплаты',
  paid: 'Оплачен',
  picked: 'Курьер забрал',
  in_transit: 'В пути',
  delivered: 'Выдан',
  cancelled: 'Отменён',
};

/**
 * Колонка «Товар» в «Заказы APP» — фото 48×48 + название (+ «×N», если
 * позиций больше 1), столбиком, если позиций несколько. Фото: сначала из
 * самой позиции заказа (image/imageUrl/images[0] — на случай, если когда-
 * нибудь появится там), иначе первое фото товара по sku (та же логика,
 * что и на вкладке «Товары» — см. myMarketFirstImage). Нет фото — серый
 * квадрат с первой буквой названия (через onerror — и на случай, если
 * ссылка есть, но битая, не только когда её вообще нет).
 */
function renderMyMarketOrderItemsCell(items, productBySku) {
  if (!items || !items.length) return '<span style="color:var(--text-faint)">—</span>';

  const rows = items.map((item) => {
    const product = productBySku.get(item.sku);
    const directImage = item.image || item.imageUrl || (Array.isArray(item.images) && item.images[0]) || null;
    const imageUrl = directImage || (product ? myMarketFirstImage(product.images) : null);
    const name = item.name || item.title || product?.name || item.sku || 'Товар';
    // Всегда показываем количество — не только когда больше 1. Нет quantity
    // (не должно случаться, но защищаемся) — считаем за 1 штуку.
    const qty = item.quantity > 0 ? item.quantity : 1;
    const initial = (name[0] || '?').toUpperCase();
    // Оба варианта — картинка и серый квадрат-запасной — всегда в DOM
    // сразу; запасной изначально скрыт (display:none), onerror у <img>
    // просто переключает видимость соседнего элемента. Без вставки HTML
    // строкой внутрь onerror — там легко сломать кавычки.
    const photoHtml = imageUrl
      ? `<div style="position:relative;width:48px;height:48px;flex-shrink:0">
          <img src="${imageUrl}" alt="" style="width:48px;height:48px;object-fit:cover;border-radius:8px;display:block" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" />
          <div style="display:none;width:48px;height:48px;border-radius:8px;background:var(--bg);align-items:center;justify-content:center;color:var(--text-faint);font-weight:600;position:absolute;top:0;left:0">${initial}</div>
        </div>`
      : `<div style="width:48px;height:48px;border-radius:8px;background:var(--bg);display:flex;align-items:center;justify-content:center;color:var(--text-faint);font-weight:600;flex-shrink:0">${initial}</div>`;
    return `
      <div style="display:flex;gap:8px;align-items:center">
        ${photoHtml}
        <span style="font-size:12px;line-height:1.3">${name}<br><span style="font-size:10.5px;color:var(--text-faint)">${qty} шт</span></span>
      </div>
    `;
  });

  return `<div style="display:flex;flex-direction:column;gap:6px">${rows.join('')}</div>`;
}

/**
 * Значки-счётчики на вкладках (заказы/возвраты) — текущее число заявок в
 * каждом статусе, не нарастающий итог с полуночи. Ноль — значок убирается,
 * не показывается как «0». allowedKeys ограничивает, на каких именно
 * вкладках вообще может быть значок (для заказов это 5 из 7 кнопок — без
 * «Все» и «В пути», как в задаче).
 */
function mmSetTabBadges(containerId, datasetKey, counts, colorClass, allowedKeys) {
  document.querySelectorAll(`#${containerId} button`).forEach((btn) => {
    const key = btn.dataset[datasetKey];
    let badge = btn.querySelector('.mm-tab-badge');
    const count = allowedKeys.includes(key) ? (counts[key] || 0) : 0;
    if (!count) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = `mm-tab-badge ${colorClass}`;
      btn.appendChild(badge);
    }
    badge.textContent = count > 99 ? '99+' : String(count);
  });
}

let myMarketOrdersCache = [];
let myMarketOrdersProductBySku = new Map();
let myMarketSelectedOrderIds = new Set();

function mmOrdersActiveTab() {
  return document.querySelector('#mymarketOrderStatusTabs button.is-active')?.dataset.status || '';
}

/**
 * Модалка «Накладные по городу» — список всегда из тех же 14 городов, что
 * в адресе профиля (не свой список), в одном и том же порядке, на каждое
 * открытие перечитывается с сервера.
 */
let myMarketWaybillProductsCache = [];
let myMarketWaybillSelectedSkus = new Set();

async function openMyMarketWaybillCities() {
  document.getElementById('mmWaybillCitiesOverlay').hidden = false;
  myMarketWaybillSelectedSkus = new Set(); // каждое открытие окна — заново, без отметок с прошлого раза
  document.getElementById('mmWaybillProductsList').innerHTML = '<p class="panel__hint">Загружаю…</p>';
  await loadMyMarketWaybillProducts();
}

async function loadMyMarketWaybillProducts() {
  try {
    myMarketWaybillProductsCache = await api('/shop-admin/orders/waybills-products-today');
    renderMyMarketWaybillTop();
    renderMyMarketWaybillProductsList();
  } catch (err) {
    document.getElementById('mmWaybillProductsList').innerHTML = `<p style="color:var(--loss)">Ошибка: ${mmEsc(err.message)}</p>`;
  }
}

/** Верхняя часть — пока ни один товар не отмечен, просто подсказка. Иначе,
 *  для каждого отмеченного товара — свои города (только те, где этот
 *  оттенок есть) со штуками и состоянием скачивания. Несколько отмеченных
 *  товаров — отдельный подзаголовок на каждый, но каждая кнопка «Скачать»
 *  всё равно ровно один товар + один город в одном ZIP. */
function renderMyMarketWaybillTop() {
  const banner = document.getElementById('mmWaybillCitiesBanner');
  const list = document.getElementById('mmWaybillCitiesList');

  if (!myMarketWaybillSelectedSkus.size) {
    banner.innerHTML = '';
    list.innerHTML = '<p class="panel__hint" style="margin:0">Отметь товар</p>';
    return;
  }

  const selectedProducts = myMarketWaybillProductsCache.filter((p) => myMarketWaybillSelectedSkus.has(p.sku));
  banner.innerHTML = '';
  list.innerHTML = selectedProducts.map((p) => {
    const header = selectedProducts.length > 1 ? `<p style="font-size:12.5px;font-weight:600;margin:10px 0 4px">${mmEsc(p.name)}</p>` : '';
    const rows = p.cities.map((c) => {
      // Те же три состояния, что и раньше у города — просто теперь на
      // пару (товар, город), а не на город в целом. Город без этого
      // оттенка в cities вообще не попадает — сюда довозить нечего.
      if (c.newQty === 0 && c.hasDownloadedBefore) {
        return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 2px;border-bottom:1px solid var(--border)">
          <span>${mmEsc(c.city)} <span style="color:var(--accent)">✓ Скачан</span></span>
          <button class="btn btn--ghost" data-wb-sku="${mmEsc(p.sku)}" data-wb-city="${mmEsc(c.city)}" data-wb-redownload="true">ещё раз</button>
        </div>`;
      }
      const label = c.hasDownloadedBefore ? `${mmEsc(c.city)} ещё ${c.newQty}` : `${mmEsc(c.city)} ${c.newQty}`;
      return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 2px;border-bottom:1px solid var(--border)">
        <span>${label}</span>
        <button class="btn" data-wb-sku="${mmEsc(p.sku)}" data-wb-city="${mmEsc(c.city)}" data-wb-redownload="false">Скачать</button>
      </div>`;
    }).join('');
    return header + rows;
  }).join('');

  list.querySelectorAll('button[data-wb-sku]').forEach((btn) => {
    btn.addEventListener('click', () => runMyMarketDownloadProductCityWaybills(btn.dataset.wbSku, btn.dataset.wbCity, btn.dataset.wbRedownload === 'true'));
  });
}

/** Нижняя часть — товары за сегодня, один оттенок/артикул = одна строка.
 *  Галочка, без кнопки «Скачать» — скачивание только у города сверху. */
function renderMyMarketWaybillProductsList() {
  const el = document.getElementById('mmWaybillProductsList');
  if (!myMarketWaybillProductsCache.length) {
    el.innerHTML = '<p class="panel__hint">Сегодня оплаченных заказов нет</p>';
    return;
  }
  el.innerHTML = myMarketWaybillProductsCache.map((p) => {
    const citiesLabel = p.todayCities.length ? p.todayCities.join(' и ') : '—';
    const checked = myMarketWaybillSelectedSkus.has(p.sku);
    // Фото приходит готовым с сервера (p.image) — та же логика резолва
    // (sku/shopArticle -> первая картинка), что и в таблице заказов, но
    // посчитана один раз в GET /orders/waybills-products-today, не здесь.
    const imageUrl = p.image || null;
    const initial = (p.name[0] || '?').toUpperCase();
    const photoHtml = imageUrl
      ? `<div style="position:relative;width:48px;height:48px;flex-shrink:0">
          <img src="${imageUrl}" alt="" style="width:48px;height:48px;object-fit:cover;border-radius:8px;display:block" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" />
          <div style="display:none;width:48px;height:48px;border-radius:8px;background:var(--bg);align-items:center;justify-content:center;color:var(--text-faint);font-weight:600;position:absolute;top:0;left:0">${initial}</div>
        </div>`
      : `<div style="width:48px;height:48px;border-radius:8px;background:var(--bg);display:flex;align-items:center;justify-content:center;color:var(--text-faint);font-weight:600;flex-shrink:0">${initial}</div>`;
    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 2px;border-bottom:1px solid var(--border)">
        <div style="display:flex;align-items:center;gap:8px;min-width:0">
          ${photoHtml}
          <span>${p.number}. ${mmEsc(p.name)}, ${p.todayQty} шт, ${mmEsc(citiesLabel)}</span>
        </div>
        <input type="checkbox" data-wb-product-select="${mmEsc(p.sku)}" ${checked ? 'checked' : ''} />
      </div>
    `;
  }).join('');
  el.querySelectorAll('input[data-wb-product-select]').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) myMarketWaybillSelectedSkus.add(cb.dataset.wbProductSelect);
      else myMarketWaybillSelectedSkus.delete(cb.dataset.wbProductSelect);
      renderMyMarketWaybillTop();
    });
  });
}

/** Скачивает ZIP ровно одного товара в ровно одном городе (новые, либо
 *  повторно уже скачанные при redownload=true), триггерит файл браузеру,
 *  затем перечитывает весь список — город этой пары уходит из «новых». */
async function runMyMarketDownloadProductCityWaybills(sku, city, redownload) {
  const btn = document.querySelector(`button[data-wb-sku="${sku}"][data-wb-city="${city}"][data-wb-redownload="${redownload}"]`);
  if (btn) btn.disabled = true;
  try {
    const res = await fetch(`/api/shop-admin/orders/waybills-zip-by-product-city?sku=${encodeURIComponent(sku)}&city=${encodeURIComponent(city)}&redownload=${redownload}`);
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      alert(body?.error || 'Не удалось собрать накладные');
      return;
    }
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename\*=UTF-8''([^;]+)/);
    const filename = match ? decodeURIComponent(match[1]) : `${city}.zip`;

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    // Перечитываем весь список товаров+городов с сервера — у этой пары
    // поменялось состояние скачивания, остальные отмеченные товары тоже
    // должны остаться отмеченными и показать актуальные числа.
    await loadMyMarketWaybillProducts();
  } catch (err) {
    alert('Ошибка: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function loadMyMarketOrders() {
  const tab = mmOrdersActiveTab();
  const isArchiveTab = tab === 'archived';
  // "Архив" — отдельный запрос (?archived=true), игнорирует status целиком;
  // остальные вкладки — как раньше (?status=... или "Все" без параметра).
  const queryPart = isArchiveTab ? '?archived=true' : (tab ? `?status=${tab}` : '');
  // Товары грузим параллельно с заказами — нужны для фото/названия по sku,
  // когда их нет в самом снимке позиции заказа (сейчас там только
  // sku/name/price/quantity, фото там никогда не было). Не трогает
  // GET /shop-admin/orders — он как отдавал items распарсенными, так и отдаёт.
  const [orders, products, orderStatusCounts] = await Promise.all([
    api(`/shop-admin/orders${queryPart}`),
    api('/products'),
    api('/shop-admin/orders/status-counts'),
  ]);
  mmSetTabBadges('mymarketOrderStatusTabs', 'status', orderStatusCounts, 'mm-tab-badge--green', ['pending_payment', 'paid', 'picked', 'in_transit', 'delivered', 'cancelled']);
  // Ключ и по внутреннему sku, и по shopArticle — позиция заказа могла прийти
  // с любым из двух (приложение теперь показывает покупателю shopArticle).
  myMarketOrdersProductBySku = new Map();
  products.forEach((p) => {
    myMarketOrdersProductBySku.set(p.sku, p);
    if (p.shopArticle) myMarketOrdersProductBySku.set(p.shopArticle, p);
  });
  myMarketOrdersCache = orders;
  myMarketSelectedOrderIds.clear();
  renderMyMarketOrdersTable();
  loadMmRekassaStatus();
}

/** Онлайн-касса re:Kassa: строка состояния над заказами. */
async function loadMmRekassaStatus() {
  const el = document.getElementById('mmRekassaStatus');
  if (!el) return;
  try {
    const s = await api('/shop-admin/rekassa/status');
    if (!s.configured) { el.textContent = '🧾 Касса re:Kassa не подключена'; return; }
    if (!s.ok) { el.innerHTML = `🧾 Касса${s.test ? ' (тест)' : ''}: <span style="color:var(--loss)">${mmEsc(s.error || 'ошибка')}</span>`; return; }
    el.textContent = `🧾 Касса${s.test ? ' (тест)' : ''} ${s.serialNumber || ''}: ${s.shiftOpen ? `смена №${s.shiftNumber} открыта` : 'смена закрыта'}${s.auto ? ' · чеки пробиваются сами' : ' · чеки вручную'}`;
  } catch { el.textContent = ''; }
}

/** Ячейка «Чек»: ссылка на фискальный чек, ошибка с повтором, кнопки «Пробить чек» / «Чек возврата». */
function renderMmReceiptCell(o) {
  const rs = o.receipts || [];
  const sell = rs.find((r) => r.operation === 'sell');
  const ret = rs.find((r) => r.operation === 'return');
  const okS = (r) => r && (r.status === 'ok' || r.status === 'offline');
  const line = (r, label) => {
    if (!r) return '';
    if (okS(r)) return `<div style="font-size:11px;margin-top:4px">${r.qrUrl ? `<a class="link-btn" href="${mmEsc(r.qrUrl)}" target="_blank" rel="noopener" style="text-decoration:none">🧾 ${label}</a>` : `🧾 ${label}`}${r.status === 'offline' ? ' <span style="color:var(--text-faint)">(офлайн, дошлётся)</span>' : ''}</div>`;
    return `<div style="font-size:11px;margin-top:4px;color:var(--loss)" title="${mmEsc(r.error || '')}">⚠ ${label}: не пробит</div>`;
  };
  let html = line(sell, 'Чек') + line(ret, 'Чек возврата');
  const paidLike = o.status !== 'pending_payment';
  if (paidLike && o.status !== 'cancelled' && !okS(sell)) {
    html += `<button class="link-btn" data-action="receipt" data-op="sell" data-id="${o.id}" style="font-size:11px;margin-top:2px">${sell ? 'Пробить ещё раз' : 'Пробить чек'}</button>`;
  }
  if (okS(sell) && !okS(ret) && o.status === 'cancelled') {
    html += `<button class="link-btn" data-action="receipt" data-op="return" data-id="${o.id}" style="font-size:11px;margin-top:2px">${ret ? 'Возврат ещё раз' : 'Чек возврата'}</button>`;
  }
  return html;
}

/** Фильтрует уже загруженный список по номеру заказа, названию товара и
 *  артикулу (sku позиции — для заказов, оформленных после перехода на
 *  shopArticle, это он и есть). Работает на любой вкладке, включая «Архив». */
function renderMyMarketOrdersTable() {
  const isArchiveTab = mmOrdersActiveTab() === 'archived';
  document.getElementById('mmOrdersBulkArchiveBtn').hidden = isArchiveTab; // кнопки «В архив» в архиве нет

  const query = (document.getElementById('mmOrdersSearch').value || '').trim().toLowerCase();
  let rows = myMarketOrdersCache;
  if (query) {
    rows = rows.filter((o) => {
      if (o.number.toLowerCase().includes(query)) return true;
      return (o.items || []).some((item) =>
        (item.name || '').toLowerCase().includes(query) || (item.sku || '').toLowerCase().includes(query),
      );
    });
  }

  const tbody = document.querySelector('#mymarketOrdersTable tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="13" style="color:var(--text-faint)">${query ? 'Ничего не найдено' : 'Заказов нет'}</td></tr>`;
    updateMyMarketOrdersBulkBar([]);
    return;
  }
  const productBySku = myMarketOrdersProductBySku;
  tbody.innerHTML = rows.map((o) => {
    const address = [o.city, o.street, o.house, o.apartment ? `кв. ${o.apartment}` : ''].filter(Boolean).join(', ');
    const isCancelled = o.status === 'cancelled';
    // Накладная — обычная ссылка на тот же URL, что открывается напрямую
    // (без JS-обработчика и window.open). Отменённый заказ — серый <span>
    // без href, физически не кликается.
    const waybillCell = isCancelled
      ? `<span class="link-btn" style="color:var(--text-faint);cursor:not-allowed;pointer-events:none" title="Заказ отменён">🖨 Накладная</span>`
      : `<a class="link-btn" href="/api/shop/admin/orders/${o.id}/waybill" target="_blank" rel="noopener" style="text-decoration:none">🖨 Накладная</a>`;
    const statusLabel = MY_MARKET_STATUS_LABELS[o.status] ?? o.status;
    const statusCell = o.status === 'delivered'
      ? `<span style="color:var(--accent);font-weight:600">● ${statusLabel}</span>`
      : (o.status === 'picked' || o.status === 'in_transit')
        ? `<span style="color:#2563eb;font-weight:600">● ${statusLabel}</span>`
        : o.status === 'pending_payment'
          ? `${statusLabel}<br><button class="link-btn" data-action="mark-paid" data-id="${o.id}" style="font-size:11px;margin-top:2px">Отметить оплаченным</button>`
          : statusLabel;
    const truckNote = o.arrivedAt ? `<div style="font-size:11px;color:var(--text-muted)">📍 машина прибыла ${fmtOrderDateTime(o.arrivedAt)}</div>`
      : o.shippedAt ? `<div style="font-size:11px;color:var(--text-muted)">🚚 выехала ${fmtOrderDateTime(o.shippedAt)}</div>` : '';
    // Курьер + сумма к выплате — только у доставленных заказов (courier/
    // payout приходят из include на бэкенде, у остальных статусов null).
    const courierCell = o.courier
      ? `<div style="font-size:11px;line-height:1.5">
          <div>${o.courier.name}</div>
          <div style="color:var(--text-faint)">${o.courier.phone}</div>
          <div style="color:var(--text-faint)">${o.courier.requisitesType === 'kaspi' ? 'Kaspi' : 'Карта'}: ${o.courier.requisitesValue}</div>
          ${o.payout ? `<div style="margin-top:2px;font-weight:600">${fmtMoney(o.payout.amount)}</div>` : ''}
          ${o.payout && o.payout.status === 'pending'
            ? `<button class="link-btn" data-action="payout" data-order-id="${o.id}" style="font-size:11px">Выплачено</button>`
            : o.payout ? `<span style="color:var(--accent);font-size:11px">✓ выплачено</span>` : ''}
        </div>`
      : `<span style="color:var(--text-faint)">—</span>`;
    const itemsCell = renderMyMarketOrderItemsCell(o.items, productBySku);
    // Кол-во по заказу — сумма количества по всем позициям (не число позиций):
    // одна позиция 2 шт -> 2, две позиции 1+2 -> 3. Позиция без quantity — за 1.
    const totalQty = (o.items || []).reduce((sum, item) => sum + (item.quantity > 0 ? item.quantity : 1), 0);
    return `
    <tr>
      <td><input type="checkbox" data-order-select="${o.id}" ${myMarketSelectedOrderIds.has(o.id) ? 'checked' : ''} /></td>
      <td class="name-cell">${o.number}</td>
      <td>${fmtOrderDateTime(o.createdAt)}</td>
      <td>${itemsCell}</td>
      <td class="name-cell">${o.customerName}</td>
      <td>${o.phone}</td>
      <td class="name-cell" style="font-size:11px">${address}</td>
      <td class="num">${fmtMoney(o.total)}</td>
      <td class="num">${totalQty}</td>
      <td>${statusCell}${truckNote}</td>
      <td>${o.pickupCode}</td>
      <td>${courierCell}</td>
      <td>${waybillCell}${renderMmReceiptCell(o)}</td>
    </tr>
  `;
  }).join('');

  tbody.querySelectorAll('button[data-action="mark-paid"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Отметить заказ оплаченным? Пока нет эквайринга — это единственный способ протестировать дальнейший путь заказа.')) return;
      btn.disabled = true;
      try {
        await api(`/shop-admin/orders/${btn.dataset.id}/mark-paid`, { method: 'POST' });
        await loadMyMarketOrders();
      } catch (err) {
        alert('Не удалось отметить оплаченным: ' + err.message);
        btn.disabled = false;
      }
    });
  });

  tbody.querySelectorAll('button[data-action="receipt"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ret = btn.dataset.op === 'return';
      if (!confirm(ret ? 'Пробить чек возврата по этому заказу?' : 'Пробить фискальный чек по этому заказу?')) return;
      btn.disabled = true;
      try {
        await api(`/shop-admin/orders/${btn.dataset.id}/receipt`, { method: 'POST', body: JSON.stringify({ operation: btn.dataset.op }) });
        await loadMyMarketOrders();
      } catch (err) {
        alert(err.message);
        await loadMyMarketOrders();
      }
    });
  });

  tbody.querySelectorAll('button[data-action="payout"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api(`/shop-admin/payouts/${btn.dataset.orderId}/paid`, { method: 'POST' });
        await loadMyMarketOrders();
      } catch (err) {
        alert('Не удалось отметить выплату: ' + err.message);
        btn.disabled = false;
      }
    });
  });

  tbody.querySelectorAll('input[data-order-select]').forEach((box) => {
    box.addEventListener('change', () => {
      if (box.checked) myMarketSelectedOrderIds.add(box.dataset.orderSelect);
      else myMarketSelectedOrderIds.delete(box.dataset.orderSelect);
      updateMyMarketOrdersBulkBar(rows);
    });
  });
  updateMyMarketOrdersBulkBar(rows);
}

function updateMyMarketOrdersBulkBar(visibleRows) {
  const n = myMarketSelectedOrderIds.size;
  const archiveBtn = document.getElementById('mmOrdersBulkArchiveBtn');
  const deleteBtn = document.getElementById('mmOrdersBulkDeleteBtn');
  archiveBtn.disabled = deleteBtn.disabled = n === 0;
  document.getElementById('mmOrdersDispatchBtn').disabled = document.getElementById('mmOrdersArriveBtn').disabled = n === 0;
  const selectAll = document.getElementById('mmOrdersSelectAll');
  selectAll.checked = visibleRows.length > 0 && n === visibleRows.length;
  selectAll.indeterminate = n > 0 && n < visibleRows.length;
}

async function runMyMarketOrdersBulkArchive() {
  const ids = [...myMarketSelectedOrderIds];
  if (!ids.length) return;
  try {
    await api('/shop-admin/orders/archive', { method: 'POST', body: JSON.stringify({ ids }) });
    await loadMyMarketOrders();
  } catch (err) {
    alert('Не удалось перенести заказы в архив: ' + err.message);
  }
}

/** «Машина выехала» / «Машина прибыла» для выбранных заказов (только оплаченные заказы в другие города). */
async function runMyMarketOrdersDelivery(kind) {
  const ids = [...myMarketSelectedOrderIds];
  if (!ids.length) return;
  const label = kind === 'dispatch' ? 'Машина выехала' : 'Машина прибыла';
  if (!confirm(`«${label}» для ${ids.length} заказ(ов)? Клиентам уйдёт уведомление. Заказы в Алматы и неоплаченные пропускаются.`)) return;
  try {
    const r = await api('/shop-admin/orders/' + kind, { method: 'POST', body: JSON.stringify({ ids }) });
    alert(`Готово: отмечено ${r.updated}, пропущено ${r.skipped}` + (r.skipped ? ' (Алматы, не оплачены или уже отмечены).' : '.'));
    await loadMyMarketOrders();
  } catch (err) {
    alert(`Не удалось отметить «${label}»: ` + err.message);
  }
}

async function runMyMarketOrdersBulkDelete() {
  const ids = [...myMarketSelectedOrderIds];
  if (!ids.length) return;
  if (!confirm(`Удалить ${ids.length} заказов? Вернуть нельзя.`)) return;
  try {
    await api('/shop-admin/orders/delete', { method: 'POST', body: JSON.stringify({ ids }) });
    await loadMyMarketOrders();
  } catch (err) {
    alert('Не удалось удалить заказы: ' + err.message);
  }
}

// ---------------------------------------------------------------------
// Аналитика витрины — период 7/30 дней, три подвкладки. Только канал APP.
// ---------------------------------------------------------------------
function mmAnalyticsPeriodDays() {
  return document.querySelector('#mmAnalyticsPeriodTabs button.is-active')?.dataset.days === '30' ? 30 : 7;
}

async function loadMyMarketAnalytics() {
  const subtab = document.querySelector('#mmAnalyticsSubTabs button.is-active')?.dataset.subtab || 'search';
  if (subtab === 'search') return loadMyMarketAnalyticsSearch();
  if (subtab === 'conversion') return loadMyMarketAnalyticsConversion();
  if (subtab === 'seasonality') return loadMyMarketAnalyticsSeasonality();
  if (subtab === 'map') return window.loadMyMarketGeoMap();
}

let myMarketSearchAnalyticsCache = [];
let myMarketSelectedSearchQuery = null; // null = ничего не кликали явно — берём первый из отфильтрованных

async function loadMyMarketAnalyticsSearch() {
  const days = mmAnalyticsPeriodDays();
  myMarketSearchAnalyticsCache = await api(`/shop-admin/analytics/search?days=${days}`);
  myMarketSelectedSearchQuery = null; // при смене периода выбор сбрасываем — старый запрос мог вообще пропасть
  renderMyMarketSearchAnalytics();
}

/** Фильтрует уже загруженные строки по вхождению слова в query (без учёта
 *  регистра) — без нового запроса к серверу, список уже есть в кэше. */
function mmFilteredSearchRows() {
  const q = document.getElementById('mmSearchQueryFilter').value.trim().toLowerCase();
  if (!q) return myMarketSearchAnalyticsCache;
  return myMarketSearchAnalyticsCache.filter((r) => r.query.toLowerCase().includes(q));
}

function renderMyMarketSearchAnalytics() {
  const filtered = mmFilteredSearchRows();
  const tbody = document.querySelector('#mmAnalyticsSearchTable tbody');

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:var(--text-faint)">${myMarketSearchAnalyticsCache.length ? 'Ничего не найдено по фильтру' : 'Поисковых запросов за этот период нет'}</td></tr>`;
    renderMyMarketCitiesByQuery(null);
    return;
  }

  // Если явно ничего не кликали (или выбранного запроса больше нет среди
  // отфильтрованных) — по умолчанию берём первый из отфильтрованного списка.
  const stillVisible = filtered.some((r) => r.query === myMarketSelectedSearchQuery);
  const activeQuery = stillVisible ? myMarketSelectedSearchQuery : filtered[0].query;

  tbody.innerHTML = filtered.map((r) => `
    <tr data-query="${r.query.replace(/"/g, '&quot;')}" class="${r.query === activeQuery ? 'is-selected-row' : ''}" style="cursor:pointer">
      <td class="name-cell">${r.query}</td>
      <td class="num">${fmt.format(r.searchCount)}</td>
      <td class="num">${fmt.format(r.uniquePeople)}</td>
      <td class="num">${fmt.format(r.orderedAfterSearch)}</td>
      <td class="num">${fmtMoney(r.orderedRevenue)}</td>
      <td class="num">${r.avgResultsCount ?? '—'}</td>
      <td class="num">${fmt.format(r.zeroResultsCount)}</td>
    </tr>
  `).join('');

  tbody.querySelectorAll('tr[data-query]').forEach((tr) => {
    tr.addEventListener('click', () => {
      myMarketSelectedSearchQuery = tr.dataset.query;
      renderMyMarketSearchAnalytics();
    });
  });

  const activeRow = myMarketSearchAnalyticsCache.find((r) => r.query === activeQuery) || null;
  renderMyMarketCitiesByQuery(activeRow);
}

/** Правая узкая карточка — города ТОЛЬКО выбранного запроса (не сумма по
 *  всему периоду). cityBreakdown/totalRk уже посчитаны бэкендом именно
 *  для этого конкретного query. */
function renderMyMarketCitiesByQuery(row) {
  const titleEl = document.getElementById('mmCitiesByQueryTitle');
  const bodyEl = document.getElementById('mmCitiesByQueryBody');

  if (!row) {
    titleEl.textContent = 'Города по запросу';
    bodyEl.innerHTML = `<p style="color:var(--text-faint);font-size:12.5px">Выберите запрос слева</p>`;
    return;
  }

  titleEl.textContent = row.query;
  const cityRows = row.cityBreakdown.map((c) => `
    <tr><td>${c.city}</td><td class="num">${fmt.format(c.count)}</td></tr>
  `).join('');
  const noCityRow = row.noCityCount > 0
    ? `<tr><td style="color:var(--text-faint)">без города</td><td class="num" style="color:var(--text-faint)">${fmt.format(row.noCityCount)}</td></tr>`
    : '';

  bodyEl.innerHTML = `
    <table class="table" style="font-size:12.5px">
      <thead><tr><th>Город</th><th class="num">Людей</th></tr></thead>
      <tbody>
        ${cityRows || `<tr><td colspan="2" style="color:var(--text-faint)">Нет городов из списка по этому запросу</td></tr>`}
        ${noCityRow}
      </tbody>
      <tfoot>
        <tr style="font-weight:700"><td>Всего по РК</td><td class="num">${fmt.format(row.totalRk)}</td></tr>
      </tfoot>
    </table>
  `;
}


async function loadMyMarketAnalyticsConversion() {
  const days = mmAnalyticsPeriodDays();
  const rows = await api(`/shop-admin/analytics/conversion?days=${days}`);
  const tbody = document.querySelector('#mmAnalyticsConversionTable tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:var(--text-faint)">Нет событий по товарам за этот период</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map((r) => `
    <tr>
      <td class="name-cell">${r.name}</td>
      <td class="num">${fmt.format(r.views)}</td>
      <td class="num">${fmt.format(r.cart)}</td>
      <td class="num">${fmt.format(r.orders)}</td>
      <td class="num">${fmt.format(r.payments)}</td>
      <td class="num">${fmtPct(r.cartPct)}</td>
      <td class="num">${fmtPct(r.orderPct)}</td>
    </tr>
  `).join('');
}

async function loadMyMarketAnalyticsSeasonality() {
  const days = mmAnalyticsPeriodDays();
  const data = await api(`/shop-admin/analytics/seasonality?days=${days}`);

  const dailyBody = document.querySelector('#mmAnalyticsDailyTable tbody');
  dailyBody.innerHTML = data.daily.length
    ? data.daily.map((d) => `
        <tr>
          <td>${d.date}</td>
          <td class="num">${fmt.format(d.searches)}</td>
          <td class="num">${fmt.format(d.cart)}</td>
          <td class="num">${fmt.format(d.orders)}</td>
          <td class="num">${fmtMoney(d.paidRevenue)}</td>
        </tr>
      `).join('')
    : `<tr><td colspan="5" style="color:var(--text-faint)">Нет данных</td></tr>`;

  const citiesBody = document.querySelector('#mmAnalyticsCitiesTable tbody');
  citiesBody.innerHTML = data.cities.length
    ? data.cities.map((c) => `
        <tr>
          <td>${c.city}</td>
          <td class="num">${fmt.format(c.searches)}</td>
          <td class="num">${fmt.format(c.uniquePeople)}</td>
          <td class="num">${fmt.format(c.orders)}</td>
          <td class="num">${fmtMoney(c.revenue)}</td>
        </tr>
      `).join('')
    : `<tr><td colspan="5" style="color:var(--text-faint)">Нет данных</td></tr>`;
}

// ---------------------------------------------------------------------
// Курьеры — таблица + карточка с фото (только здесь, не в API курьера)
// ---------------------------------------------------------------------
let myMarketCouriersCache = [];
let myMarketSelectedCourierIds = new Set();

const MM_COURIER_APP_STATUS_LABELS = { pending: 'Ожидает', approved: 'Одобрена', rejected: 'Отказано' };
let myMarketCourierAppsCache = [];
let myMarketSelectedCourierAppIds = new Set();

/** Текущая подвкладка: "pending" — Заявки, "active" — Активные (одобренные,
 *  не архивные), "archived" — Архив, "invite" — форма вакансии. */
function mmCourierAppsTab() {
  return document.querySelector('#mmCourierAppSubTabs button.is-active')?.dataset.apptab ?? 'pending';
}

async function runMyMarketSendCourierInvite() {
  const firstName = document.getElementById('mmCourierInviteFirstName').value.trim();
  const lastName = document.getElementById('mmCourierInviteLastName').value.trim();
  const phone = document.getElementById('mmCourierInvitePhone').value.trim();
  const iin = document.getElementById('mmCourierInviteIin').value.trim();
  const statusEl = document.getElementById('mmCourierInviteStatus');
  if (!firstName || !lastName || !phone || !iin) {
    statusEl.style.color = 'var(--loss)';
    statusEl.textContent = 'Заполните все поля.';
    return;
  }
  const btn = document.getElementById('mmCourierInviteSendBtn');
  btn.disabled = true;
  statusEl.style.color = '';
  statusEl.textContent = 'Отправляю…';
  try {
    await api('/shop-admin/courier-invites', { method: 'POST', body: JSON.stringify({ firstName, lastName, phone, iin }) });
    statusEl.style.color = '';
    statusEl.textContent = 'Вакансия отправлена.';
    document.getElementById('mmCourierInviteFirstName').value = '';
    document.getElementById('mmCourierInviteLastName').value = '';
    document.getElementById('mmCourierInvitePhone').value = '';
    document.getElementById('mmCourierInviteIin').value = '';
    await loadMyMarketCourierInvites();
  } catch (err) {
    statusEl.style.color = 'var(--loss)';
    statusEl.textContent = 'Ошибка: ' + err.message;
  } finally {
    btn.disabled = false;
  }
}

/** «+7…» для подтверждения и таблиц: в базе телефон лежит как 77011112233. */
function mmInvitePhoneLabel(phone) {
  const p = String(phone || '');
  return /^\d+$/.test(p) ? '+' + p : p;
}

/** Удалить вакансию по телефону: invite и связанная заявка стираются на сервере; одобренных курьеров сервер не трогает (409). */
async function runMyMarketDeleteCourierInvite(phone) {
  if (!confirm(`Удалить вакансию на ${mmInvitePhoneLabel(phone)}?`)) return;
  try {
    await api(`/shop-admin/courier-invites/${encodeURIComponent(phone)}`, { method: 'DELETE' });
    if (mmCourierAppsTab() === 'invite') await loadMyMarketCourierInvites();
    else await loadMyMarketCourierApplications();
  } catch (err) {
    alert('Не удалось удалить вакансию: ' + err.message);
  }
}

const MM_INVITE_APP_STATUS_LABELS = { pending: 'Ожидает', approved: 'Одобрена', rejected: 'Отказано' };

async function loadMyMarketCourierInvites() {
  const tbody = document.querySelector('#mmCourierInvitesTable tbody');
  try {
    const invites = await api('/shop-admin/courier-invites');
    if (!invites.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="color:var(--text-faint)">Вакансий нет</td></tr>';
      return;
    }
    tbody.innerHTML = invites.map((i) => {
      const appLabel = i.applicationStatus ? (MM_INVITE_APP_STATUS_LABELS[i.applicationStatus] ?? i.applicationStatus) : 'Не подавал';
      // Одобренного курьера не удаляем — кнопки нет (сервер тоже ответит 409).
      const delCell = i.applicationStatus === 'approved'
        ? ''
        : `<button class="link-btn" data-invite-delete="${mmEsc(i.phone)}" style="color:var(--loss)">Удалить</button>`;
      return `
        <tr>
          <td>${mmEsc(mmInvitePhoneLabel(i.phone))}</td>
          <td class="name-cell">${mmEsc(`${i.firstName} ${i.lastName}`.trim())}</td>
          <td>${mmEsc(i.iin || '—')}</td>
          <td>${fmtOrderDateTime(i.createdAt)}</td>
          <td>${mmEsc(appLabel)}</td>
          <td style="white-space:nowrap">${delCell}</td>
        </tr>`;
    }).join('');
    tbody.querySelectorAll('button[data-invite-delete]').forEach((btn) => {
      btn.addEventListener('click', () => runMyMarketDeleteCourierInvite(btn.dataset.inviteDelete));
    });
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" style="color:var(--loss)">Не удалось загрузить вакансии: ${mmEsc(err.message)}</td></tr>`;
  }
}

async function loadMyMarketCourierApplications() {
  const tab = mmCourierAppsTab();
  // «Заявки» и «Активные» оба смотрят на archived=false — разница только в
  // status, который фильтруется ниже на клиенте; «Архив» — archived=true.
  const archived = tab === 'archived';
  myMarketCourierAppsCache = await api(`/shop-admin/courier-applications?archived=${archived}`);
  myMarketSelectedCourierAppIds.clear();
  renderMyMarketCourierApplicationsTable();
}

/** Фильтрует уже загруженный список по вкладке (статус), имени/телефону —
 *  без обращения к серверу заново. Пустой город у заявки не мешает поиску:
 *  он просто не участвует в сравнении, только name и phone. */
function renderMyMarketCourierApplicationsTable() {
  const tab = mmCourierAppsTab();
  const query = (document.getElementById('mmCourierAppSearch').value || '').trim().toLowerCase();
  let rows = myMarketCourierAppsCache;
  if (tab === 'pending') rows = rows.filter((a) => a.status === 'pending');
  else if (tab === 'active') rows = rows.filter((a) => a.status === 'approved');
  // tab === 'archived' — показываем всё, что сервер уже отдал как archived=true.

  if (tab === 'active') {
    // «Появляется в Активные первой строкой» — только что одобренные сверху.
    rows = [...rows].sort((a, b) => new Date(b.reviewedAt || b.createdAt) - new Date(a.reviewedAt || a.createdAt));
  }

  if (query) {
    rows = rows.filter((a) =>
      (a.name || '').toLowerCase().includes(query) || (a.phone || '').toLowerCase().includes(query),
    );
  }

  const emptyLabel = { pending: 'Заявок нет', active: 'Активных заявок нет', archived: 'В архиве пусто' }[tab];
  const tbody = document.querySelector('#mmCourierApplicationsTable tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="color:var(--text-faint)">${emptyLabel}</td></tr>`;
    updateMyMarketCourierAppBulkBar([]);
    return;
  }

  tbody.innerHTML = rows.map((a) => {
    const statusLabel = MM_COURIER_APP_STATUS_LABELS[a.status] ?? a.status;
    const statusHtml = a.status === 'approved'
      ? `<span style="color:var(--accent);font-weight:600">● ${statusLabel}</span>`
      : a.status === 'rejected'
        ? `<span style="color:var(--loss)">● ${statusLabel}</span>`
        : `<span>${statusLabel}</span>`;
    // Кнопки решения — ТОЛЬКО для ещё не решённой (pending) заявки. У
    // одобренной (во «Активных») их быть не должно — решение уже принято.
    let decisionCell = a.status === 'pending'
      ? `<button class="link-btn" data-app-action="approve" data-app-id="${a.id}" style="color:var(--accent)">Одобрить</button>
         <button class="link-btn" data-app-action="reject" data-app-id="${a.id}" style="color:var(--loss)">Отказать</button>`
      : '';
    // В «Архиве» — «Удалить» (вакансия по телефону + заявка). Одобренных не трогаем: кнопки у них нет.
    if (tab === 'archived' && a.status !== 'approved') {
      decisionCell += `<button class="link-btn" data-invite-delete="${mmEsc(a.phone)}" style="color:var(--loss)">Удалить</button>`;
    }
    return `
      <tr>
        <td><input type="checkbox" data-courierapp-select="${a.id}" ${myMarketSelectedCourierAppIds.has(a.id) ? 'checked' : ''} /></td>
        <td>${mmEsc(a.phone)}</td>
        <td class="name-cell">${mmEsc(a.name)}</td>
        <td>${mmEsc(a.iin || '—')}</td>
        <td>${mmEsc(a.city || '—')}</td>
        <td>${fmtOrderDateTime(a.createdAt)}</td>
        <td>${statusHtml}</td>
        <td style="white-space:nowrap">${decisionCell}</td>
      </tr>
    `;
  }).join('');

  tbody.querySelectorAll('button[data-app-action]').forEach((btn) => {
    btn.addEventListener('click', () => runMyMarketCourierApplicationDecision(btn.dataset.appId, btn.dataset.appAction));
  });
  tbody.querySelectorAll('button[data-invite-delete]').forEach((btn) => {
    btn.addEventListener('click', () => runMyMarketDeleteCourierInvite(btn.dataset.inviteDelete));
  });
  tbody.querySelectorAll('input[data-courierapp-select]').forEach((box) => {
    box.addEventListener('change', () => {
      if (box.checked) myMarketSelectedCourierAppIds.add(box.dataset.courierappSelect);
      else myMarketSelectedCourierAppIds.delete(box.dataset.courierappSelect);
      updateMyMarketCourierAppBulkBar(rows);
    });
  });
  updateMyMarketCourierAppBulkBar(rows);
}

function updateMyMarketCourierAppBulkBar(visibleRows) {
  const archived = mmCourierAppsTab() === 'archived';
  const n = myMarketSelectedCourierAppIds.size;
  document.getElementById('mmCourierAppSelectedCount').textContent = `Выбрано: ${n}`;
  const archiveBtn = document.getElementById('mmCourierAppBulkArchiveBtn');
  const restoreBtn = document.getElementById('mmCourierAppBulkRestoreBtn');
  archiveBtn.hidden = archived;
  restoreBtn.hidden = !archived;
  archiveBtn.disabled = restoreBtn.disabled = n === 0;
  const deleteBtn = document.getElementById('mmCourierAppBulkDeleteBtn');
  deleteBtn.hidden = !archived; // «Удалить выбранные» — только в «Архиве»
  deleteBtn.disabled = n === 0;
  const selectAll = document.getElementById('mmCourierAppSelectAll');
  selectAll.checked = visibleRows.length > 0 && n === visibleRows.length;
  selectAll.indeterminate = n > 0 && n < visibleRows.length;
}

async function runMyMarketCourierAppBulkArchive(archived) {
  const ids = [...myMarketSelectedCourierAppIds];
  if (!ids.length) return;
  try {
    await api('/shop-admin/courier-applications/archive', { method: 'POST', body: JSON.stringify({ ids, archived }) });
    await loadMyMarketCourierApplications();
  } catch (err) {
    alert(`Не удалось перенести заявки: ` + err.message);
  }
}

async function runMyMarketCourierAppBulkDelete() {
  const ids = [...myMarketSelectedCourierAppIds];
  if (!ids.length) return;
  if (!confirm(`Удалить ${ids.length} записей? Телефоны освободятся.`)) return;
  try {
    await api('/shop-admin/courier-applications/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) });
    await loadMyMarketCourierApplications();
  } catch (err) {
    alert('Не удалось удалить заявки: ' + err.message);
  }
}

async function runMyMarketCourierApplicationDecision(id, action) {
  try {
    await api(`/shop-admin/courier-applications/${id}/${action}`, { method: 'POST' });
    await loadMyMarketCourierApplications();
    await loadMyMarketCouriers(); // одобренный сразу появляется в «Активных» снизу
  } catch (err) {
    alert(`Не удалось ${action === 'approve' ? 'одобрить' : 'отклонить'} заявку: ` + err.message);
  }
}

const MM_RETURN_STATUS_LABELS = { pending: 'Ожидает', approved: 'Одобрен', rejected: 'Отклонён', collected: 'Забрано' };
let myMarketReturnsCache = [];

/** Текущая подвкладка: pending | approved | rejected. */
function mmReturnsStatusTab() {
  return document.querySelector('#mmReturnsStatusTabs button.is-active')?.dataset.returnstatus ?? 'pending';
}

async function loadMyMarketReturns() {
  myMarketReturnsCache = await api('/shop-admin/returns');
  // Список уже содержит ВСЕ статусы разом (сервер не фильтрует эту ручку) —
  // считаем прямо из него, отдельный запрос на счётчики не нужен.
  const counts = {};
  for (const r of myMarketReturnsCache) counts[r.status] = (counts[r.status] || 0) + 1;
  mmSetTabBadges('mmReturnsStatusTabs', 'returnstatus', counts, 'mm-tab-badge--red', ['pending', 'approved', 'rejected', 'collected']);
  renderMyMarketReturnsTable();
}

function renderMyMarketReturnsTable() {
  const tbody = document.querySelector('#mymarketReturnsTable tbody');
  const status = mmReturnsStatusTab();
  const rows = myMarketReturnsCache.filter((r) => r.status === status);
  if (!rows.length) {
    const emptyLabel = { pending: 'Заявок нет', approved: 'Одобренных заявок нет', rejected: 'Отклонённых заявок нет', collected: 'Забранных заявок нет' }[status];
    tbody.innerHTML = `<tr><td colspan="6" style="color:var(--text-faint)">${emptyLabel}</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map((r) => {
    const statusLabel = MM_RETURN_STATUS_LABELS[r.status] ?? r.status;
    const statusHtml = r.status === 'approved'
      ? `<span style="color:var(--accent);font-weight:600">● ${statusLabel}</span>`
      : r.status === 'rejected'
        ? `<span style="color:var(--loss)">● ${statusLabel}</span>`
        : r.status === 'collected'
          ? `<span style="color:var(--text-muted)">● ${statusLabel}</span>`
          : `<span>${statusLabel}</span>`;
    return `
      <tr data-return-row="${r.id}" style="cursor:pointer">
        <td>${fmtOrderDateTime(r.createdAt)}</td>
        <td class="name-cell">${mmEsc(r.orderNumber)}</td>
        <td class="name-cell">${mmEsc(r.productName || r.sku)}</td>
        <td><a href="tel:${mmEsc(r.customerPhone)}" data-return-phone-link>${mmEsc(r.customerPhone)}</a></td>
        <td>${r.packageOpened ? 'Вскрыта' : 'Не вскрыта'}</td>
        <td>${statusHtml}</td>
      </tr>
    `;
  }).join('');

  // Клик по строке открывает карточку, но клик по самому телефону (tel:)
  // должен звонить, а не открывать карточку поверх — отдельно глушим
  // всплытие на самой ссылке.
  tbody.querySelectorAll('a[data-return-phone-link]').forEach((a) => {
    a.addEventListener('click', (e) => e.stopPropagation());
  });
  tbody.querySelectorAll('tr[data-return-row]').forEach((tr) => {
    tr.addEventListener('click', () => openMyMarketReturnCard(tr.dataset.returnRow));
  });
}

/** Полный адрес заказа — город, улица, дом, кв., подъезд, этаж, домофон.
 *  Заказ не нашёлся на сервере (address: null) — показываем явно, не молчим. */
function mmFormatReturnAddress(address) {
  if (!address) return 'Заказ не найден — адрес неизвестен';
  const parts = [address.city, address.street, address.house].filter(Boolean).join(', ');
  const extra = [
    address.apartment ? `кв. ${address.apartment}` : '',
    address.entrance ? `подъезд ${address.entrance}` : '',
    address.floor ? `этаж ${address.floor}` : '',
    address.intercom ? `домофон ${address.intercom}` : '',
  ].filter(Boolean).join(', ');
  return [parts, extra].filter(Boolean).join(' — ');
}

function openMyMarketReturnCard(id) {
  const r = myMarketReturnsCache.find((x) => x.id === id);
  if (!r) return;
  const photosHtml = r.photos.length
    ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">${r.photos.map((url) => `<img src="${url}" data-return-photo="${mmEsc(url)}" style="width:84px;height:84px;object-fit:cover;border-radius:8px;cursor:zoom-in" />`).join('')}</div>`
    : '<p class="panel__hint">Фото не приложено</p>';
  const decisionHtml = r.status === 'pending'
    ? `<div style="display:flex;gap:8px;margin-top:14px">
        <button class="btn" id="mmReturnApproveBtn" style="background:var(--accent)">Одобрить</button>
        <button class="btn btn--ghost" id="mmReturnRejectBtn" style="color:var(--loss)">Отказать</button>
      </div>`
    : r.status === 'rejected'
      ? `<p class="panel__hint" style="margin-top:14px">Отказано: ${mmEsc(r.rejectReason || '')}</p>`
      : r.status === 'collected'
        ? `<p class="panel__hint" style="margin-top:14px">Товар забран курьером.</p>`
        : `<p class="panel__hint" style="margin-top:14px">Одобрено — покупателю отправлено SMS.</p>`;

  document.getElementById('mmReturnCardBody').innerHTML = `
    <p><b>Заказ:</b> ${mmEsc(r.orderNumber)}</p>
    <p><b>Покупатель:</b> ${mmEsc(r.customerName)} · <a href="tel:${mmEsc(r.customerPhone)}">${mmEsc(r.customerPhone)}</a></p>
    <p><b>Адрес заказа:</b> ${mmEsc(mmFormatReturnAddress(r.address))}</p>
    <p><b>Товар:</b> ${mmEsc(r.productName || r.sku)}</p>
    <p><b>Упаковка:</b> ${r.packageOpened ? 'вскрыта' : 'не вскрыта'}</p>
    <p><b>Причина:</b> ${mmEsc(r.reason)}</p>
    ${photosHtml}
    ${decisionHtml}
  `;
  document.getElementById('mmReturnCardBody').querySelectorAll('img[data-return-photo]').forEach((img) => {
    img.addEventListener('click', () => openMyMarketReturnPhotoLightbox(img.dataset.returnPhoto));
  });
  document.getElementById('mmReturnApproveBtn')?.addEventListener('click', () => runMyMarketReturnDecision(r.id, 'approve'));
  document.getElementById('mmReturnRejectBtn')?.addEventListener('click', () => runMyMarketReturnDecision(r.id, 'reject'));
  document.getElementById('mmReturnCardOverlay').hidden = false;
}

function openMyMarketReturnPhotoLightbox(url) {
  document.getElementById('mmReturnPhotoLightboxImg').src = url;
  document.getElementById('mmReturnPhotoLightbox').hidden = false;
}

async function runMyMarketReturnDecision(id, action) {
  let body;
  if (action === 'reject') {
    const reason = prompt('Короткая причина отказа (увидит покупатель):');
    if (!reason || !reason.trim()) return; // отмена/пусто — ничего не отправляем
    body = JSON.stringify({ reason: reason.trim() });
  }
  try {
    await api(`/shop-admin/returns/${id}/${action}`, { method: 'POST', body });
    document.getElementById('mmReturnCardOverlay').hidden = true;
    await loadMyMarketReturns();
  } catch (err) {
    alert(`Не удалось ${action === 'approve' ? 'одобрить' : 'отклонить'} возврат: ` + err.message);
  }
}

async function loadMyMarketCouriers() {
  const couriers = await api('/shop-admin/couriers');
  myMarketCouriersCache = couriers;
  renderMyMarketCouriersTable();
}

/** Фильтрует уже загруженный список по вкладке (active=true/false) и
 *  поисковой строке (имя, фамилия, телефон, ИИН) — без обращения к
 *  серверу заново, список уже есть в myMarketCouriersCache. */
/** Строки, видимые сейчас в таблице курьеров (вкладка + поиск) — по ним работают «выбрать всех» и массовое удаление. */
function mmVisibleCourierRows() {
  const statusTab = document.querySelector('#mymarketCouriersStatusTabs button.is-active')?.dataset.status || 'active';
  const wantActive = statusTab === 'active';
  const query = document.getElementById('mymarketCouriersSearch').value.trim().toLowerCase();
  let rows = myMarketCouriersCache.filter((c) => c.active === wantActive);
  if (query) {
    rows = rows.filter((c) =>
      c.name.toLowerCase().includes(query) ||
      c.phone.toLowerCase().includes(query) ||
      (c.iin ?? '').toLowerCase().includes(query),
    );
  }
  return rows;
}

function updateMyMarketCouriersBulkBar(rows) {
  const visibleIds = new Set(rows.map((c) => c.id));
  for (const id of [...myMarketSelectedCourierIds]) if (!visibleIds.has(id)) myMarketSelectedCourierIds.delete(id);
  const n = myMarketSelectedCourierIds.size;
  document.getElementById('mmCouriersSelectedCount').textContent = `Выбрано: ${n}`;
  document.getElementById('mmCouriersBulkDeleteBtn').disabled = n === 0;
  const selectAll = document.getElementById('mmCouriersSelectAll');
  selectAll.checked = rows.length > 0 && n === rows.length;
  selectAll.indeterminate = n > 0 && n < rows.length;
}

async function runMyMarketCouriersBulkDelete() {
  const ids = [...myMarketSelectedCourierIds];
  if (!ids.length) return;
  if (!confirm(`Удалить ${ids.length} записей? Телефоны освободятся.`)) return;
  try {
    const r = await api('/shop-admin/couriers/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) });
    myMarketSelectedCourierIds.clear();
    await loadMyMarketCouriers();
    if (r.skipped && r.skipped.length) {
      alert(`Удалено: ${r.deleted}. Не удалены (есть заказы или выплаты — история сохранена):\n` +
        r.skipped.map((s) => `${s.name} ${s.phone}`).join('\n'));
    }
  } catch (err) {
    alert('Не удалось удалить курьеров: ' + err.message);
  }
}

function renderMyMarketCouriersTable() {
  const statusTab = document.querySelector('#mymarketCouriersStatusTabs button.is-active')?.dataset.status || 'active';
  const wantActive = statusTab === 'active';
  const rows = mmVisibleCourierRows();
  updateMyMarketCouriersBulkBar(rows);

  const tbody = document.querySelector('#mymarketCouriersTable tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="12" style="color:var(--text-faint)">${wantActive ? 'Активных курьеров нет' : 'Заблокированных курьеров нет'}</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map((c) => `
    <tr data-id="${c.id}" style="cursor:pointer">
      <td><input type="checkbox" data-courier-select="${c.id}" ${myMarketSelectedCourierIds.has(c.id) ? 'checked' : ''} /></td>
      <td>${c.facePhotoUrl ? `<img src="${mmEsc(c.facePhotoUrl)}" alt="" style="width:36px;height:36px;object-fit:cover;border-radius:50%" />` : '<span style="color:var(--text-faint);font-size:11px">—</span>'}</td>
      <td class="name-cell">${mmEsc(c.name)}</td>
      <td>${mmEsc(c.iin ?? '—')}</td>
      <td>${mmEsc(c.phone)}</td>
      <td class="name-cell" style="font-size:11px">${mmEsc(c.address ?? '—')}</td>
      <td>${mmEsc(c.vehicle ?? '—')}</td>
      <td style="font-size:11px">${c.requisitesValue ? `${c.requisitesType === 'kaspi' ? 'Kaspi' : 'Карта'}: ${mmEsc(c.requisitesValue)}` : '—'}</td>
      <td style="font-size:11px">${c.agreeContractAt ? fmtOrderDateTime(c.agreeContractAt) : '—'}</td>
      <td>${c.pendingRegistration ? '<span style="color:var(--warn)">● Одобрен, ждёт регистрации</span>' : c.active ? '<span style="color:var(--accent)">● Активен</span>' : '<span style="color:var(--loss)">● Заблокирован</span>'}</td>
      <td class="num">${c.ordersClosed ?? 0}</td>
      <td class="num" style="font-weight:700;color:var(--accent)">${fmtMoney(c.totalEarned ?? 0)}</td>
    </tr>
  `).join('');

  tbody.querySelectorAll('tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', () => openCourierCard(tr.dataset.id));
  });
  // Чекбокс не должен открывать карточку курьера (клик по строке).
  tbody.querySelectorAll('input[data-courier-select]').forEach((box) => {
    box.addEventListener('click', (e) => e.stopPropagation());
    box.addEventListener('change', () => {
      if (box.checked) myMarketSelectedCourierIds.add(box.dataset.courierSelect);
      else myMarketSelectedCourierIds.delete(box.dataset.courierSelect);
      updateMyMarketCouriersBulkBar(rows);
    });
  });
}

function openCourierCard(id) {
  const c = myMarketCouriersCache.find((x) => x.id === id);
  if (!c) return;
  document.getElementById('mmCourierCardBody').innerHTML = `
    <div style="display:flex;gap:14px;margin-bottom:14px">
      ${c.facePhotoUrl ? `<img src="${mmEsc(c.facePhotoUrl)}" alt="Лицо" style="width:140px;height:140px;object-fit:cover;border-radius:10px" />` : ''}
      ${c.idPhotoUrl ? `<img src="${mmEsc(c.idPhotoUrl)}" alt="Удостоверение" style="width:220px;height:140px;object-fit:cover;border-radius:10px" />` : ''}
    </div>
    <div class="form-grid">
      <div><strong>ФИО:</strong> ${mmEsc(c.name)}</div>
      <div><strong>ИИН:</strong> ${mmEsc(c.iin ?? '—')}</div>
      <div><strong>Телефон:</strong> ${mmEsc(c.phone)}</div>
      <div><strong>Адрес:</strong> ${mmEsc(c.address ?? '—')}</div>
      <div><strong>Авто:</strong> ${mmEsc(c.vehicle ?? '—')}</div>
      <div><strong>Реквизиты:</strong> ${c.requisitesValue ? `${c.requisitesType === 'kaspi' ? 'Kaspi' : 'Карта'}: ${mmEsc(c.requisitesValue)}` : '—'}</div>
      ${c.city ? `<div><strong>Город:</strong> ${mmEsc(c.city)}</div>` : ''}
      <div><strong>Согласие:</strong> ${c.agreeContractAt ? fmtOrderDateTime(c.agreeContractAt) : '—'}</div>
      <div><strong>Статус:</strong> ${c.pendingRegistration ? 'Одобрен, ждёт регистрации' : c.active ? 'Активен' : 'Заблокирован'}</div>
    </div>
    ${c.pendingRegistration
      ? '<p class="panel__hint" style="margin-top:10px">Заявка одобрена. Фото, адрес, авто и реквизиты появятся здесь, когда курьер заполнит анкету в приложении.</p>'
      : `<div style="display:flex;justify-content:flex-end;margin-top:10px">
      <button class="btn ${c.active ? 'btn--ghost' : 'btn--accent'}" id="mmCourierBlockBtn" style="${c.active ? 'color:var(--loss)' : ''}">
        ${c.active ? 'Заблокировать' : 'Разблокировать'}
      </button>
    </div>`}
  `;
  const blockBtn = document.getElementById('mmCourierBlockBtn');
  if (blockBtn) blockBtn.addEventListener('click', async () => {
    try {
      await api(`/shop-admin/couriers/${c.id}/block`, { method: 'POST', body: JSON.stringify({ active: !c.active }) });
      closeCourierCard();
      await loadMyMarketCouriers();
    } catch (err) {
      alert('Не удалось изменить статус курьера: ' + err.message);
    }
  });
  document.getElementById('mmCourierCardOverlay').hidden = false;
}

function closeCourierCard() {
  document.getElementById('mmCourierCardOverlay').hidden = true;
}

// ---------------------------------------------------------------------
// Финансы APP — только канал APP, не смешивается с Ozon/Kaspi/WB
// ---------------------------------------------------------------------
async function loadMyMarketFinance() {
  const to = todayISO();
  const from = almatyDateDaysAgo(30);
  const [summary, byProduct] = await Promise.all([
    api(`/analytics/summary?${qs({ from, to, marketplace: 'APP' })}`),
    api(`/analytics/by-product?${qs({ from, to, marketplace: 'APP' })}`),
  ]);

  document.getElementById('mymarketFinanceKpis').innerHTML = kpiCardsHtml([
    { label: 'Выручка APP (30д)', value: fmtMoney(summary.revenue) },
    { label: '− Налог 4%', value: fmtMoney(summary.taxAmount) },
    { label: '− Логистика', value: fmtMoney(summary.logisticsCost) },
    { label: '− Себестоимость проданных', value: fmtMoney(summary.cogs) },
    { label: '= Прибыль APP', value: fmtMoney(summary.payout), cls: summary.payout >= 0 ? 'pos' : 'neg', accent: true },
    { label: 'Маржа %', value: summary.revenue > 0 ? fmtPct((summary.payout / summary.revenue) * 100) : '—', cls: summary.payout >= 0 ? 'pos' : 'neg' },
  ]);

  const tbody = document.querySelector('#mymarketFinanceTable tbody');
  if (!byProduct.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="color:var(--text-faint)">Продаж через My Market за последние 30 дней нет</td></tr>`;
    return;
  }
  tbody.innerHTML = byProduct.map((p) => `
    <tr>
      <td class="name-cell">${p.name}</td>
      <td class="num">${fmt.format(p.quantity)}</td>
      <td class="num">${fmtMoney(p.revenue)}</td>
      <td class="num">${fmtMoney(p.cogs)}</td>
      <td class="num">${fmtMoney(p.commission)}</td>
      <td class="num">${fmtMoney(p.logistics)}</td>
      <td class="num ${p.netProfit >= 0 ? 'pos' : 'neg'}">${fmtMoney(p.netProfit)}</td>
      <td class="num ${p.marginPct >= 0 ? 'pos' : 'neg'}">${fmtPct(p.marginPct)}</td>
    </tr>
  `).join('');
}

// ---------------------------------------------------------------------
// Загрузка Excel — только My Market, жёсткие английские названия колонок
// ---------------------------------------------------------------------
function downloadMyMarketTemplate() {
  const headers = [
    'Артикул *', 'Название *', 'Категория *', 'Подкатегория', 'Тип *', 'Код модели', 'Бренд', 'Цвет', 'Размер', 'Пол',
    'Цена на витрине, ₸ *', 'Цена до скидки, ₸', 'Остаток, шт *', 'Доставка', 'В продаже',
    'Ссылки на фото', 'Видео', 'Описание', 'Состав / комплектация',
  ];
  const exampleRows = [
    ['SKU-001', 'Шампунь укрепляющий', 'Красота', 'Уход за волосами', 'Шампунь', '', 'BrandX', '', '', '', 4990, 6990, 25, 'ракета', 'да', 'https://example.com/1.jpg|https://example.com/2.jpg', '', 'Описание товара', 'Состав товара'],
    ['SKU-002', 'Бюстгальтер спортивный', 'Одежда', 'Бельё', 'Бюстгальтер', 'BR-100', 'BrandZ', 'Чёрный', 'M', 'женский', 8990, '', 12, 'грузовик', 'да', 'https://example.com/3.jpg', 'https://example.com/video.mp4', '', ''],
    ['SKU-003', 'Блендер погружной', 'Бытовая техника', '', 'Блендер', '', 'BrandY', '', '', '', 15990, '', 8, 'грузовик', 'да', 'https://example.com/4.jpg', '', '', ''],
  ];
  const ws = XLSX.utils.aoa_to_sheet([headers, ...exampleRows]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Товары');
  XLSX.writeFile(wb, 'my-market-template.xlsx');
}

/**
 * Псевдонимы колонок — русские (основные, из шаблона листа «Товары») +
 * старые английские и старые русские (для обратной совместимости — и
 * прошлый шаблон без единиц измерения, и совсем старый английский, оба
 * по-прежнему принимаются). Звёздочку "*" в заголовке (маркер "обязательно"
 * в шаблоне) при сопоставлении отбрасываем.
 */
const MM_UPLOAD_COLUMN_ALIASES = {
  sku: ['sku', 'артикул'],
  name: ['name', 'название'],
  category: ['category', 'категория'],
  subcategory: ['subcategory', 'подкатегория'],
  type: ['type', 'тип'],
  model: ['код модели', 'модель'],
  brand: ['brand', 'бренд'],
  color: ['color', 'цвет'],
  size: ['size', 'размер'],
  gender: ['gender', 'пол'],
  shopPrice: ['shopprice', 'цена на витрине', 'цена на витрине, ₸'],
  shopOldPrice: ['shopoldprice', 'цена до скидки', 'цена до скидки, ₸'],
  shopStock: ['shopstock', 'остаток', 'остаток, шт'],
  shopDelivery: ['shopdelivery', 'доставка'],
  shopActive: ['shopactive', 'в продаже'],
  images: ['images', 'ссылки на фото'],
  description: ['description', 'описание'],
  composition: ['composition', 'состав', 'состав / комплектация'],
  videoUrl: ['videourl', 'видео'],
};

/**
 * Видео из Excel — строго http(s)-ссылка на .mp4/.webm. Если ячейка не
 * похожа на такую ссылку (мусор, текст, пустая) — просто игнорируем поле
 * (не заполняем videoUrl), НЕ отклоняем строку целиком и не роняем загрузку.
 */
function mmParseVideoUrl(raw) {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  return /^https?:\/\/.+\.(mp4|webm)(\?.*)?$/i.test(v) ? v : null;
}

function mmNormalizeHeaderCell(cell) {
  return String(cell ?? '')
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ') // схлопываем повторяющиеся пробелы — устойчивее к мелким расхождениям в файле
    .trim()
    .toLowerCase();
}

function mmParseDelivery(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'ракета' || v === 'rocket') return 'rocket';
  if (v === 'грузовик' || v === 'truck') return 'truck';
  return null;
}

function mmParseActive(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === '') return true; // по умолчанию — включено, если колонку вообще не заполнили
  return v === 'да' || v === 'true' || v === '1';
}

function mmParseImages(raw) {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  // Уже готовый JSON-массив (старые файлы/API) — оставляем как есть.
  if (v.startsWith('[')) {
    try { JSON.parse(v); return v; } catch { /* не похоже на валидный JSON — разбираем как список ниже */ }
  }
  // Разделитель — "|" ИЛИ перевод строки (в одной ячейке Excel можно
  // вставить перенос строки через Alt+Enter) — принимаем оба варианта.
  const urls = v.split(/[|\n\r]+/).map((s) => s.trim()).filter(Boolean);
  return urls.length ? JSON.stringify(urls) : null;
}

/**
 * Собирает финальное описание товара: исходный текст "Описание" плюс,
 * если заполнены, подписанные строки по Коду модели/Бренду/Цвету/Размеру/
 * Полу — так эти данные не теряются, хотя отдельных полей под них в базе
 * пока нет (как и договаривались — потом можно сделать карточку на модель
 * с выбором размера, эти строки легко парсить обратно по префиксу).
 */
function mmComposeDescription(baseDescription, extras) {
  const lines = [];
  if (baseDescription) lines.push(baseDescription);
  if (extras.model) lines.push(`Модель: ${extras.model}`);
  if (extras.brand) lines.push(`Бренд: ${extras.brand}`);
  if (extras.color) lines.push(`Цвет: ${extras.color}`);
  if (extras.size) lines.push(`Размер: ${extras.size}`);
  if (extras.gender) lines.push(`Пол: ${extras.gender}`);
  return lines.length ? lines.join('\n') : null;
}

function mmParseNum(raw) {
  const v = String(raw ?? '').trim();
  if (v === '') return null;
  const n = Number(v.replace(',', '.'));
  return Number.isNaN(n) ? null : n;
}

/** Разбирает лист (массив объектов от XLSX/Papa с сырыми заголовками) в
 *  { accepted, rejected } — БЕЗ обращения к серверу, ничего не пишет в базу.
 *  accepted — готовые к отправке объекты, rejected — { sku, name, reason }. */
function mmClassifyRows(rawRows) {
  // Строим карту "нормализованный заголовок -> внутреннее имя поля" один раз.
  const headerToField = {};
  for (const [field, aliases] of Object.entries(MM_UPLOAD_COLUMN_ALIASES)) {
    aliases.forEach((a) => { headerToField[a] = field; });
  }

  const accepted = [];
  const rejected = [];

  rawRows.forEach((row, idx) => {
    const norm = {};
    Object.keys(row).forEach((k) => {
      const field = headerToField[mmNormalizeHeaderCell(k)];
      if (field) norm[field] = row[k];
    });

    const sku = norm.sku != null ? String(norm.sku).trim() : '';
    const name = norm.name != null ? String(norm.name).trim() : '';
    const category = norm.category != null ? String(norm.category).trim() : '';
    const type = norm.type != null ? String(norm.type).trim() : '';
    const shopPrice = mmParseNum(norm.shopPrice);
    const shopStock = mmParseNum(norm.shopStock);

    // Полностью пустая строка (например, хвост файла) — тихо пропускаем,
    // это не "отклонённый товар", а просто пустое место в таблице.
    const isBlankRow = !sku && !name && !category && !type && norm.shopPrice == null && norm.shopStock == null;
    if (isBlankRow) return;

    const missing = [];
    if (!sku) missing.push('нет артикула');
    if (!name) missing.push('нет названия');
    if (!category) missing.push('нет категории');
    if (!type) missing.push('нет типа');
    if (shopPrice == null) missing.push('нет цены на витрине');
    if (shopStock == null) missing.push('нет остатка');

    if (missing.length) {
      rejected.push({ sku: sku || `строка ${idx + 2}`, name: name || '—', reason: missing.join(', ') });
      return;
    }

    accepted.push({
      sku,
      name,
      category,
      subcategory: norm.subcategory ? String(norm.subcategory).trim() : null,
      type,
      shopPrice,
      shopOldPrice: mmParseNum(norm.shopOldPrice),
      shopStock,
      shopDelivery: mmParseDelivery(norm.shopDelivery),
      shopActive: mmParseActive(norm.shopActive),
      images: mmParseImages(norm.images),
      description: mmComposeDescription(
        norm.description ? String(norm.description).trim() : null,
        {
          model: norm.model ? String(norm.model).trim() : null,
          brand: norm.brand ? String(norm.brand).trim() : null,
          color: norm.color ? String(norm.color).trim() : null,
          size: norm.size ? String(norm.size).trim() : null,
          gender: norm.gender ? String(norm.gender).trim() : null,
        },
      ),
      composition: norm.composition ? String(norm.composition).trim() : null,
      videoUrl: mmParseVideoUrl(norm.videoUrl),
      // Размер — только для экрана проверки (показываем в таблице группы,
      // если заполнен), в базу уходит уже вшитым в description выше —
      // отдельного поля под размер в Product пока нет.
      sizeForPreview: norm.size ? String(norm.size).trim() : null,
    });
  });

  return { accepted, rejected };
}

function mmReadSpreadsheet(file) {
  return new Promise((resolve, reject) => {
    const isExcel = /\.xlsx?$/i.test(file.name);
    if (isExcel) {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const wb = XLSX.read(e.target.result, { type: 'array' });
          const json = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
          resolve(json);
        } catch (err) { reject(err); }
      };
      reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
      reader.readAsArrayBuffer(file);
    } else {
      Papa.parse(file, {
        header: true,
        skipEmptyLines: true,
        complete: (res) => resolve(res.data),
        error: (err) => reject(err),
      });
    }
  });
}

let mmUploadAccepted = [];
let mmUploadRejected = [];

async function handleMyMarketFileSelected(file) {
  const progressEl = document.getElementById('mymarketUploadProgress');
  if (!file) return;

  if (!/\.xlsx?$/i.test(file.name)) {
    progressEl.innerHTML = `<p style="color:var(--loss);font-size:12.5px">Нужен файл .xlsx или .xls.</p>`;
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    progressEl.innerHTML = `<p style="color:var(--loss);font-size:12.5px">Файл слишком большой: ${(file.size / 1024 / 1024).toFixed(1)} МБ, максимум 10 МБ.</p>`;
    return;
  }

  progressEl.innerHTML = `<p style="color:var(--text-faint);font-size:12.5px">Читаю файл…</p>`;
  try {
    const rawRows = await mmReadSpreadsheet(file);
    const { accepted, rejected } = mmClassifyRows(rawRows);
    if (!accepted.length && !rejected.length) {
      progressEl.innerHTML = `<p style="color:var(--loss);font-size:12.5px">В файле не нашлось ни одной строки — проверь, что заголовки на первой строке совпадают с шаблоном.</p>`;
      return;
    }
    progressEl.innerHTML = '';
    mmUploadAccepted = accepted;
    mmUploadRejected = rejected;
    renderMmUploadPreview();
  } catch (err) {
    progressEl.innerHTML = `<p style="color:var(--loss);font-size:12.5px">Ошибка чтения файла: ${err.message}</p>`;
  }
}

/** Группирует принятые строки по Категория → Тип, с раскрывающимся
 *  списком товаров внутри каждой группы (артикул/название/цена). */
function renderMmUploadPreview() {
  document.getElementById('mmUploadSteps').hidden = true;
  document.getElementById('mmUploadReport').innerHTML = '';
  const previewEl = document.getElementById('mmUploadPreview');
  previewEl.hidden = false;

  document.getElementById('mmPreviewSummary').innerHTML = `
    <span>Всего строк: <strong>${mmUploadAccepted.length + mmUploadRejected.length}</strong></span>
    <span style="color:var(--accent)">Приняты: <strong>${mmUploadAccepted.length}</strong></span>
    <span style="color:${mmUploadRejected.length ? 'var(--loss)' : 'var(--text-faint)'}">Не приняты: <strong>${mmUploadRejected.length}</strong></span>
  `;

  // Группировка Категория -> Тип -> список товаров.
  const groups = new Map();
  mmUploadAccepted.forEach((row) => {
    const catKey = row.category;
    if (!groups.has(catKey)) groups.set(catKey, new Map());
    const typeMap = groups.get(catKey);
    if (!typeMap.has(row.type)) typeMap.set(row.type, []);
    typeMap.get(row.type).push(row);
  });

  const groupsEl = document.getElementById('mmPreviewGroups');
  if (!groups.size) {
    groupsEl.innerHTML = `<p style="color:var(--text-faint);font-size:12.5px">Нет принятых строк.</p>`;
  } else {
    groupsEl.innerHTML = Array.from(groups.entries()).map(([category, typeMap]) => `
      <div style="margin-bottom:10px">
        <div style="font-weight:600;font-size:13.5px;margin-bottom:4px">${category}</div>
        ${Array.from(typeMap.entries()).map(([type, rows]) => `
          <details style="margin:0 0 6px 14px">
            <summary style="cursor:pointer;font-size:12.5px;color:var(--text-muted)">${type} — ${rows.length} шт.</summary>
            <table class="table" style="margin-top:6px">
              <thead><tr><th>Артикул</th><th>Название</th><th class="num">Цена</th><th>Размер</th></tr></thead>
              <tbody>
                ${rows.map((r) => `<tr><td class="name-cell">${r.sku}</td><td class="name-cell">${r.name}</td><td class="num">${fmtMoney(r.shopPrice)}</td><td>${r.sizeForPreview ?? '—'}</td></tr>`).join('')}
              </tbody>
            </table>
          </details>
        `).join('')}
      </div>
    `).join('');
  }

  const rejectedPanel = document.getElementById('mmPreviewRejectedPanel');
  if (mmUploadRejected.length) {
    rejectedPanel.hidden = false;
    document.getElementById('mmPreviewRejectedBody').innerHTML = mmUploadRejected.map((r) => `
      <tr><td class="name-cell">${r.sku}</td><td class="name-cell">${r.name}</td><td style="color:var(--loss);font-size:12px">${r.reason}</td></tr>
    `).join('');
  } else {
    rejectedPanel.hidden = true;
  }
}

function resetMmUploadScreen() {
  document.getElementById('mmUploadSteps').hidden = false;
  document.getElementById('mmUploadPreview').hidden = true;
  document.getElementById('mymarketUploadFile').value = '';
  document.getElementById('mymarketUploadProgress').innerHTML = '';
  mmUploadAccepted = [];
  mmUploadRejected = [];
}

/** Единственное место, которое реально пишет в базу — по нажатию
 *  «Загрузить принятые». До этого момента ничего не отправлялось на сервер. */
const MM_BULK_UPLOAD_CHUNK_SIZE = 8; // согласовано с сервером (см. .max(20) в shopAdmin.routes.ts — с запасом)
const MM_BULK_UPLOAD_TIMEOUT_MS = 60000;

/**
 * Отправляет одну пачку с таймаутом (AbortController) — если сервер не
 * ответит за 60с, запрос обрывается сам, не виснет бесконечно, и в отчёте
 * будет видно, какая именно пачка не прошла, а не общее "не удалось".
 */
async function postMmBulkUploadChunk(products) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MM_BULK_UPLOAD_TIMEOUT_MS);
  try {
    const res = await fetch('/api/shop-admin/bulk-upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ products }),
      signal: controller.signal,
    });
    let body = null;
    try { body = await res.json(); } catch { /* тело не JSON — обработаем через res.ok ниже */ }
    if (!res.ok) {
      const errText = body?.error ?? `HTTP ${res.status}`;
      throw new Error(errText);
    }
    return body;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('таймаут 60 сек — сервер не ответил вовремя');
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Единственное место, которое реально пишет в базу — по нажатию
 * «Загрузить принятые». До этого момента ничего не отправлялось на сервер.
 * Пачками по MM_BULK_UPLOAD_CHUNK_SIZE — так каждый отдельный запрос
 * успевает уложиться в ограничение по времени выполнения на Vercel Hobby,
 * даже если строк много. Картинки в этом запросе не передаются вообще —
 * только текстовые поля товара (сами файлы фото загружаются отдельно,
 * через карточку товара, см. /api/shop/admin/upload).
 */
async function confirmMmUpload() {
  const btn = document.getElementById('mmPreviewConfirmBtn');
  if (!mmUploadAccepted.length) { alert('Нет принятых строк для загрузки'); return; }
  btn.disabled = true;

  const chunks = [];
  for (let i = 0; i < mmUploadAccepted.length; i += MM_BULK_UPLOAD_CHUNK_SIZE) {
    chunks.push(mmUploadAccepted.slice(i, i + MM_BULK_UPLOAD_CHUNK_SIZE));
  }

  let created = 0;
  let updated = 0;
  const errors = [];

  for (let i = 0; i < chunks.length; i++) {
    btn.textContent = `Загружаю… пачка ${i + 1} из ${chunks.length}`;
    try {
      const res = await postMmBulkUploadChunk(chunks[i]);
      created += res.created;
      updated += res.updated;
      if (res.errors?.length) errors.push(...res.errors);
    } catch (err) {
      // Одна пачка упала — не бросаем всё, продолжаем со следующей, но
      // честно фиксируем, какая именно и почему.
      errors.push(`Пачка ${i + 1} (${chunks[i].length} тов.): ${err.message}`);
    }
  }

  document.getElementById('mmUploadPreview').hidden = true;
  document.getElementById('mmUploadReport').innerHTML = `
    <div class="panel">
      <p style="color:var(--accent);font-size:13.5px">
        Готово: принято <strong>${created + updated}</strong>
        (создано ${created}, обновлено ${updated}), отклонено <strong>${mmUploadRejected.length}</strong>.
        ${errors.length ? `<br><span style="color:var(--loss)">Ошибок при записи: ${errors.length}<br>${errors.slice(0, 10).map((e) => `— ${e}`).join('<br>')}</span>` : ''}
      </p>
      <button class="btn btn--ghost" id="mmUploadAnotherBtn">Загрузить ещё файл</button>
    </div>
  `;
  document.getElementById('mmUploadAnotherBtn').addEventListener('click', () => {
    resetMmUploadScreen();
    document.getElementById('mmUploadReport').innerHTML = '';
  });
  mmUploadAccepted = [];
  mmUploadRejected = [];
  await loadMyMarketProducts();

  btn.disabled = false;
  btn.textContent = 'Загрузить принятые';
}


async function loadNichesPage() {
  wireNicheFormOnce();
}

// =====================================================================
// АНАЛИТИКА ЗАПРОСОВ (Google Trends, Wordstat-ссылка, «Мои продажи»)
// =====================================================================
let searchStatsWired = false;
let searchStatsCharts = [];
let ssRunId = 0; // номер запуска: ответы от прошлого нажатия «Показать» не должны попасть на новый экран

const SS_MP_COLORS = { KASPI: '#E2231A', OZON: '#005BFF', WB: '#CB11AB', TEEZ: '#FF6B00', APP: '#16A34A' };
const SS_MP_NAMES = { KASPI: 'Kaspi', OZON: 'Ozon', WB: 'WB', TEEZ: 'Tez Market', APP: 'My Market' };
const ssEsc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function loadSearchStatsPage() {
  if (searchStatsWired) return;
  searchStatsWired = true;

  try {
    const regions = await api('/search-analytics/regions');
    document.getElementById('searchStatsGeo').innerHTML = regions.map((r) => `<option value="${r.code}">${ssEsc(r.label)}</option>`).join('');
  } catch (err) {
    document.getElementById('searchStatsGeo').innerHTML = '<option value="KZ">Казахстан</option>';
  }

  document.getElementById('searchStatsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await runSearchStats(String(fd.get('q')).trim(), String(fd.get('geo')), Number(fd.get('months')));
    } finally {
      btn.disabled = false;
    }
  });
}

function ssDestroyCharts() {
  searchStatsCharts.forEach((c) => c.destroy());
  searchStatsCharts = [];
}

async function runSearchStats(q, geo, months) {
  const runId = ++ssRunId;
  const out = document.getElementById('searchStatsResult');
  ssDestroyCharts();
  const geoSelect = document.getElementById('searchStatsGeo');
  const geoLabel = geoSelect.options[geoSelect.selectedIndex]?.textContent || 'Казахстан';
  const enc = encodeURIComponent(q);
  const wordstatUrl = `https://wordstat.yandex.ru/?words=${enc}`;
  const trendsUrl = `https://trends.google.com/trends/explore?geo=${encodeURIComponent(geo)}&q=${enc}&hl=ru`;

  out.innerHTML = `
    <div class="panel" id="ssSales"><div class="panel__head"><h2>Мои продажи по слову «${ssEsc(q)}»</h2></div><p class="panel__hint">Считаю…</p></div>
    <div class="panel" id="ssTrends"><div class="panel__head"><h2>Google Trends · ${ssEsc(geoLabel)}</h2><a class="btn btn--ghost" href="${trendsUrl}" target="_blank" rel="noopener">Открыть в Google Trends ↗</a></div><p class="panel__hint">Запрашиваю у Google…</p></div>
    <div class="panel" id="ssWordstat"><div class="panel__head"><h2>Яндекс Wordstat</h2><a class="btn btn--ghost" href="${wordstatUrl}" target="_blank" rel="noopener">Открыть в Wordstat ↗</a></div>
      <p class="panel__hint">Запрашиваю у Яндекса…</p></div>
  `;

  const to = new Date();
  const from = new Date(to.getFullYear(), to.getMonth() - months + 1, 1);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  // Каждый блок рисуется сам по готовности и сам ловит свои ошибки: если один
  // упадёт (например, не построился график), остальные всё равно покажутся.
  const settle = (p) => p.then((value) => ({ status: 'fulfilled', value }), (reason) => ({ status: 'rejected', reason }));
  const guarded = (boxId, label, promise, render) => settle(promise).then((res) => {
    if (runId !== ssRunId) return;
    try {
      render(res);
    } catch (err) {
      console.error(`Аналитика запросов: ошибка блока «${label}»`, err);
      const box = document.getElementById(boxId);
      const hint = box && box.querySelector('.panel__hint');
      const msg = `Не удалось показать блок «${label}»: ${ssEsc(err && err.message)}`;
      if (hint) hint.innerHTML = msg;
      else if (box) box.insertAdjacentHTML('beforeend', `<p class="panel__hint">${msg}</p>`);
    }
  });

  await Promise.all([
    guarded('ssSales', 'Мои продажи', api(`/search-analytics/my-sales?${new URLSearchParams({ q, from: iso(from), to: iso(to) })}`), (r) => renderSearchStatsSales(q, r)),
    guarded('ssTrends', 'Google Trends', api(`/search-analytics/google-trends?${new URLSearchParams({ q, geo, months: String(months) })}`), renderSearchStatsTrends),
    guarded('ssWordstat', 'Яндекс Wordstat', api(`/search-analytics/wordstat?${new URLSearchParams({ q, geo })}`), renderSearchStatsWordstat),
  ]);
}

function renderSearchStatsWordstat(settled) {
  const box = document.getElementById('ssWordstat');
  const hint = box.querySelector('.panel__hint');
  if (settled.status !== 'fulfilled') {
    hint.innerHTML = 'Wordstat не ответил: ' + ssEsc(settled.reason.message) + '<br>Можно открыть кнопкой «Открыть в Wordstat» справа сверху.';
    return;
  }
  const d = settled.value;
  if (!d.top.length && !d.associations.length) {
    hint.textContent = 'По этому слову Wordstat ничего не вернул для региона «' + d.regionLabel + '». Попробуй более общее слово или весь Казахстан.';
    return;
  }
  const table = (items) => items.length
    ? `<div class="table-wrap"><table class="table"><thead><tr><th>Запрос</th><th class="num">Запросов в месяц</th></tr></thead><tbody>${items.map((i) => `<tr><td class="name-cell">${ssEsc(i.phrase)}</td><td class="num">${fmt.format(i.count)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="panel__hint">Нет данных.</p>';
  const rest = document.createElement('div');
  rest.innerHTML = `
    <p class="panel__hint" style="margin-bottom:8px">Регион: <strong>${ssEsc(d.regionLabel)}</strong>, только поиск Яндекса${d.total != null ? `, всего по слову: <strong>${fmt.format(d.total)}</strong>` : ''}.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px">
      <div><h3 style="font-size:13px;margin:0 0 6px">Что искали со словом (топ ${d.top.length})</h3>${table(d.top)}</div>
      <div><h3 style="font-size:13px;margin:0 0 6px">Похожие запросы</h3>${table(d.associations)}</div>
    </div>`;
  hint.replaceWith(rest);
}

function renderSearchStatsSales(q, settled) {
  const box = document.getElementById('ssSales');
  if (settled.status !== 'fulfilled') {
    box.querySelector('.panel__hint').textContent = 'Не удалось посчитать: ' + settled.reason.message;
    return;
  }
  const d = settled.value;
  if (!d.totals.all.quantity) {
    box.querySelector('.panel__hint').textContent = 'За выбранный период в наших заказах нет продаж товаров с таким словом в названии. Проверь написание (например, «куртка», а не «куртки») или синхронизируй заказы.';
    return;
  }
  const mps = Object.keys(SS_MP_NAMES).filter((m) => d.totals[m]);
  const totalsRow = mps.map((m) => `<tr><td><span class="mp-tag"><i class="dot dot--${m.toLowerCase()}"></i>${SS_MP_NAMES[m]}</span></td><td class="num">${fmt.format(d.totals[m].quantity)}</td><td class="num">${fmtMoney(d.totals[m].revenue)}</td></tr>`).join('');
  const topRows = d.topProducts.map((p) => `<tr><td>${ssEsc(p.name)}</td><td class="num">${fmt.format(p.quantity)}</td><td class="num">${fmtMoney(p.revenue)}</td></tr>`).join('');
  box.innerHTML = `
    <div class="panel__head"><h2>Мои продажи по слову «${ssEsc(q)}»</h2></div>
    <div class="kpi-grid" style="margin-bottom:12px">
      <div class="kpi-card"><div class="kpi-card__label">Продано, шт</div><div class="kpi-card__value">${fmt.format(d.totals.all.quantity)}</div></div>
      <div class="kpi-card"><div class="kpi-card__label">Выручка</div><div class="kpi-card__value">${fmtMoney(d.totals.all.revenue)}</div></div>
    </div>
    <canvas id="ssSalesChart" height="80"></canvas>
    <div class="table-wrap" style="margin-top:12px"><table class="table"><thead><tr><th>Площадка</th><th class="num">Продано, шт</th><th class="num">Выручка</th></tr></thead><tbody>${totalsRow}</tbody></table></div>
    <div class="table-wrap" style="margin-top:12px"><table class="table"><thead><tr><th>Топ товаров по выручке</th><th class="num">Шт</th><th class="num">Выручка</th></tr></thead><tbody>${topRows}</tbody></table></div>
    ${d.truncated ? '<p class="panel__hint">Показаны не все позиции: слишком много совпадений, сузьте слово.</p>' : ''}
  `;
  searchStatsCharts.push(new Chart(document.getElementById('ssSalesChart'), {
    type: 'bar',
    data: {
      labels: d.months.map((m) => m.month),
      datasets: mps.map((m) => ({
        label: SS_MP_NAMES[m],
        backgroundColor: SS_MP_COLORS[m],
        data: d.months.map((x) => x.byMarketplace[m]?.quantity || 0),
      })),
    },
    options: {
      responsive: true,
      scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true, title: { display: true, text: 'шт' } } },
    },
  }));
}

function renderSearchStatsTrends(settled) {
  const box = document.getElementById('ssTrends');
  const hint = box.querySelector('.panel__hint');
  if (settled.status !== 'fulfilled') {
    hint.innerHTML = 'Google Trends не ответил с нашего сервера: ' + ssEsc(settled.reason.message) + '<br>Открой кнопкой «Открыть в Google Trends» справа сверху — там те же данные.';
    return;
  }
  const d = settled.value;
  if (!d.timeline.length || d.timeline.every((p) => p.value === 0)) {
    hint.textContent = 'По этому слову у Google слишком мало данных для региона. Попробуй более общее слово или весь Казахстан.';
    return;
  }
  const list = (items, valueLabel) => items.length
    ? `<table class="table"><tbody>${items.map((i) => `<tr><td>${ssEsc(i.query)}</td><td class="num">${ssEsc(i.value)}${valueLabel}</td></tr>`).join('')}</tbody></table>`
    : '<p class="panel__hint">Нет данных.</p>';
  const rest = document.createElement('div');
  rest.innerHTML = `
    <canvas id="ssTrendsChart" height="80"></canvas>
    <p class="panel__hint" style="margin-top:6px">Шкала 0–100: 100 — пик интереса за период, остальное считается от него. Это не число запросов.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin-top:12px">
      <div><h3 style="font-size:13px;margin:0 0 6px">Популярные запросы (топ)</h3>${list(d.relatedTop, '')}</div>
      <div><h3 style="font-size:13px;margin:0 0 6px">Растущие запросы</h3>${list(d.relatedRising, '')}</div>
    </div>`;
  hint.replaceWith(rest);
  searchStatsCharts.push(new Chart(document.getElementById('ssTrendsChart'), {
    type: 'line',
    data: { labels: d.timeline.map((p) => p.date), datasets: [{ label: 'Интерес', data: d.timeline.map((p) => p.value), borderColor: '#4285F4', tension: 0.3, pointRadius: 0 }] },
    options: { responsive: true, scales: { y: { min: 0, max: 100 } }, plugins: { legend: { display: false } } },
  }));
}

// =====================================================================
// РЕКЛАМА (каркас: статус подключений)
// =====================================================================
async function loadAdsPage() {
  const body = document.getElementById('adsStatusBody');
  let st = null;
  try {
    st = await api('/ads/status');
  } catch (err) {
    body.innerHTML = `<tr><td colspan="3">Не удалось получить статус: ${ssEsc(err.message)}</td></tr>`;
    return;
  }
  const row = (name, ok, need) => `<tr><td>${name}</td><td>${ok ? '✅ Подключён' : '⚪ Не подключён'}</td><td class="name-cell">${ok ? '—' : need}</td></tr>`;
  body.innerHTML =
    row('Яндекс Wordstat (Yandex Cloud)', st.wordstat.configured, 'Folder ID и API-ключ в «Настройках»') +
    row('Google Ads', st.googleAds.configured, 'Рекламный аккаунт, токен разработчика, доступ Google') +
    row('Яндекс Директ', st.yandexDirect.configured, 'Аккаунт Директа, приложение OAuth, доступ к API');
}

// =====================================================================
// ДЕМПИНГ
// =====================================================================
let runRepricerBtnWired = false;
let repricerRuleFormWired = false;

const STRATEGY_LABELS = {
  FIRST_PLACE: 'Быть на 1-м месте',
  MATCH_FIRST: 'Цена конкурента на 1 месте',
  STICK_TO_FIRST: 'Прижиматься к первому',
  SECOND_PLACE: 'Быть 2-м',
};

function wireRepricerRuleFormOnce(kaspiProducts) {
  const select = document.getElementById('repricerProductSelect');
  // Список товаров для выбора обновляем каждый раз (могли добавиться новые),
  // но сам обработчик submit вешаем только один раз.
  const currentValue = select.value;
  select.innerHTML = '<option value="">Выбери товар (с артикулом Kaspi)...</option>' +
    kaspiProducts.map((p) => `<option value="${p.id}">${p.name} (${p.kaspiSku})</option>`).join('');
  if (currentValue) select.value = currentValue;

  if (repricerRuleFormWired) return;
  repricerRuleFormWired = true;

  document.getElementById('repricerRuleForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const productId = fd.get('productId');
    if (!productId) { alert('Выбери товар'); return; }

    const payload = {
      kaspiProductUrl: fd.get('kaspiProductUrl'),
      repriceStrategy: fd.get('repriceStrategy'),
      minPrice: Number(fd.get('minPrice')),
      maxPrice: fd.get('maxPrice') ? Number(fd.get('maxPrice')) : null,
      repriceStep: Number(fd.get('repriceStep')) || 1,
      autoRepriceEnabled: fd.get('autoRepriceEnabled') === 'on',
    };

    const btn = e.target.querySelector('button[type="submit"]');
    btn.textContent = '…'; btn.disabled = true;
    try {
      await api(`/repricer/${productId}/settings`, { method: 'PUT', body: JSON.stringify(payload) });
      e.target.reset();
      await loadDempingPage();
    } catch (err) {
      alert('Не удалось сохранить правило: ' + err.message);
    } finally {
      btn.textContent = 'Добавить правило'; btn.disabled = false;
    }
  });
}

async function loadDempingPage() {
  document.getElementById('priceFeedUrl').textContent = `${window.location.origin}/api/kaspi/price-feed.xml?token=ВАШ_PRICE_FEED_SECRET`;

  if (!runRepricerBtnWired) {
    runRepricerBtnWired = true;
    document.getElementById('runRepricerBtn').addEventListener('click', async () => {
      const btn = document.getElementById('runRepricerBtn');
      btn.textContent = '…'; btn.disabled = true;
      try {
        const res = await api('/repricer/run', { method: 'POST' });
        alert(`Проверено товаров: ${res.results.length}. Изменена цена у: ${res.results.filter((r) => r.changed).length}.`);
        await loadDempingPage();
      } catch (e) {
        alert('Ошибка: ' + e.message);
      } finally {
        btn.textContent = '▶ Применить сейчас'; btn.disabled = false;
      }
    });
  }

  const products = await api('/products');
  const kaspiProducts = products.filter((p) => p.kaspiSku);
  wireRepricerRuleFormOnce(kaspiProducts);

  const total = kaspiProducts.filter((p) => p.kaspiProductUrl).length;
  const active = kaspiProducts.filter((p) => p.autoRepriceEnabled).length;
  const ready = kaspiProducts.filter((p) => p.autoRepriceEnabled && p.kaspiProductUrl && p.minPrice != null).length;

  document.getElementById('dempingStats').innerHTML = kpiCardsHtml([
    { label: 'Всего правил', value: fmt.format(total) },
    { label: 'Активных', value: fmt.format(active), accent: active > 0 },
    { label: 'Готовы применить', value: fmt.format(ready) },
  ]);

  const tbody = document.querySelector('#repricerTable tbody');
  const rulesProducts = kaspiProducts.filter((p) => p.kaspiProductUrl || p.minPrice != null);
  if (!rulesProducts.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:var(--text-faint)">Правил ещё нет — добавь первое выше</td></tr>`;
    return;
  }

  tbody.innerHTML = rulesProducts.map((p) => `
    <tr data-id="${p.id}">
      <td class="name-cell">${p.name}<br><span style="color:var(--text-faint);font-size:11px">${p.kaspiProductUrl ?? 'ссылка не указана'}</span></td>
      <td>
        <select class="cost-input" style="width:170px" data-field="repriceStrategy">
          ${Object.entries(STRATEGY_LABELS).map(([val, label]) => `<option value="${val}" ${p.repriceStrategy === val ? 'selected' : ''}>${label}</option>`).join('')}
        </select>
      </td>
      <td class="num"><input class="cost-input" type="number" step="1" placeholder="—" value="${p.minPrice ?? ''}" data-field="minPrice" /></td>
      <td class="num"><input class="cost-input" type="number" step="1" placeholder="—" value="${p.maxPrice ?? ''}" data-field="maxPrice" /></td>
      <td class="num"><input class="cost-input" type="number" step="1" value="${p.repriceStep ?? 1}" data-field="repriceStep" /></td>
      <td class="num">${p.currentKaspiPrice ? fmtMoney(p.currentKaspiPrice) : '—'}</td>
      <td><input type="checkbox" data-field="autoRepriceEnabled" ${p.autoRepriceEnabled ? 'checked' : ''} /></td>
    </tr>
  `).join('');

  tbody.querySelectorAll('tr').forEach((row) => {
    const id = row.dataset.id;
    row.querySelectorAll('input, select').forEach((input) => {
      const evt = (input.type === 'checkbox' || input.tagName === 'SELECT') ? 'change' : 'blur';
      input.addEventListener(evt, async () => {
        const field = input.dataset.field;
        let value = input.type === 'checkbox' ? input.checked : input.value;
        if (input.type === 'number') value = value === '' ? null : Number(value);
        await api(`/repricer/${id}/settings`, { method: 'PUT', body: JSON.stringify({ [field]: value }) });
        if (field === 'autoRepriceEnabled') await loadDempingPage();
      });
    });
  });
}

// =====================================================================
// УВЕДОМЛЕНИЯ (журнал синхронизаций как замена нотификациям)
// =====================================================================

// ---------------------------------------------------------------------
// Рассылка пушей: заголовок, текст, картинка (Blob, как фото товаров).
// ---------------------------------------------------------------------
let broadcastWired = false;
let broadcastImage = null;
let broadcastBusy = false;

function renderBroadcastImage() {
  const el = document.getElementById('bcImagePreview');
  el.innerHTML = broadcastImage
    ? `<img src="${mmxEsc(broadcastImage)}" alt="" style="max-width:220px;max-height:160px;border-radius:8px;display:block" /><button type="button" class="btn btn--ghost" id="bcRemoveImageBtn" style="font-size:12px;margin-top:4px">Убрать картинку</button>`
    : '<div class="panel__hint">Картинки нет — пуш уйдёт без неё.</div>';
  const rm = document.getElementById('bcRemoveImageBtn');
  if (rm) rm.addEventListener('click', () => { broadcastImage = null; renderBroadcastImage(); });
}

async function broadcastSend(audience) {
  if (broadcastBusy) return;
  const status = document.getElementById('bcResult');
  const title = document.getElementById('bcTitle').value.trim();
  const body = document.getElementById('bcBody').value.trim();
  const testPhone = document.getElementById('bcTestPhone').value.trim();
  const fail = (m) => { status.textContent = m; status.style.color = 'var(--loss)'; };
  if (!title) return fail('Укажи заголовок.');
  if (!body) return fail('Укажи текст.');
  if (audience === 'test' && !testPhone) return fail('Укажи тестовый номер.');
  if (audience === 'all' && !confirm('Отправить пуш ВСЕМ покупателям с токеном? Отменить отправку нельзя.')) return;
  broadcastBusy = true;
  const btns = [document.getElementById('bcSendTestBtn'), document.getElementById('bcSendAllBtn')];
  btns.forEach((b) => { b.disabled = true; });
  status.style.color = 'var(--text-faint)';
  status.textContent = 'Отправляю…';
  try {
    const r = await api('/push-admin/send', {
      method: 'POST',
      body: JSON.stringify({ title, body, imageUrl: broadcastImage || null, audience, testPhone: audience === 'test' ? testPhone : null, fullText: !!document.getElementById('bcFullText')?.checked }),
    });
    status.style.color = r.failed ? 'var(--warn)' : 'var(--profit, inherit)';
    status.textContent = `Принято: ${r.sent}, ошибок: ${r.failed}` + (r.notRegistered ? ` (устройство не зарегистрировано: ${r.notRegistered})` : '')
      + ` · Firebase: ${r.fcmTokens}, Expo: ${r.expoTokens}` + (r.withImage ? ' · с картинкой' : ' · без картинки')
      + (r.fcmError ? ` · Firebase: ${r.fcmError}` : '')
      + (r.imageWarning ? ` · ⚠ ${r.imageWarning}` : '');
    if (r.fcmError) status.style.color = 'var(--loss)';
    else if (r.imageWarning) status.style.color = 'var(--warn)';
  } catch (err) {
    fail('Не удалось отправить: ' + err.message);
  } finally {
    broadcastBusy = false;
    btns.forEach((b) => { b.disabled = false; });
  }
}

async function loadBroadcastPage() {
  if (!broadcastWired) {
    broadcastWired = true;
    document.getElementById('bcChooseImageBtn').addEventListener('click', () => document.getElementById('bcImageFile').click());
    document.getElementById('bcImageFile').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const st = document.getElementById('bcImageStatus');
      st.style.color = 'var(--text-faint)';
      st.textContent = `Загружаю ${file.name}…`;
      try { broadcastImage = await uploadMyMarketFile(await mmShrinkForPush(file)); st.textContent = ''; renderBroadcastImage(); }
      catch (err) { st.style.color = 'var(--loss)'; st.textContent = err.message; }
    });
    document.getElementById('bcImageUrlBtn').addEventListener('click', () => {
      const input = document.getElementById('bcImageUrl');
      const st = document.getElementById('bcImageStatus');
      const url = input.value.trim();
      if (!url) return;
      if (!/^https:\/\/\S+$/i.test(url)) { st.style.color = 'var(--loss)'; st.textContent = 'Ссылка должна начинаться с https://'; return; }
      broadcastImage = url; input.value = ''; st.textContent = ''; renderBroadcastImage();
    });
    document.getElementById('bcSendTestBtn').addEventListener('click', () => broadcastSend('test'));
    const rmSend = async (kind) => {
      const out = document.getElementById('rmTestResult');
      const phone = document.getElementById('rmTestPhone').value.trim() || document.getElementById('bcTestPhone').value.trim();
      if (!phone) { out.style.color = 'var(--loss)'; out.textContent = 'Введите номер'; return; }
      out.style.color = 'var(--text-faint)'; out.textContent = 'Отправляю…';
      try {
        const r = await api('/shop-admin/reminders/test', { method: 'POST', body: JSON.stringify({ phone, kind }) });
        out.style.color = 'var(--accent)'; out.textContent = r.message;
      } catch (e) {
        out.style.color = 'var(--loss)'; out.textContent = e.body?.error || e.message;
      }
    };
    document.getElementById('rmTestView').addEventListener('click', () => rmSend('view'));
    document.getElementById('rmTestCart').addEventListener('click', () => rmSend('cart'));
    document.getElementById('bcSendAllBtn').addEventListener('click', () => broadcastSend('all'));
    renderBroadcastImage();
  }
  const aud = document.getElementById('bcAudience');
  try {
    const a = await api('/push-admin/audience');
    aud.textContent = `Получателей «всем»: ${a.total} (Firebase: ${a.fcm ?? 0}, Expo: ${a.expo})` + (a.fcm && !a.firebaseConfigured ? ' · FIREBASE_KEY не задан — Firebase-токены не получат пуш.' : '');
  } catch (err) {
    aud.textContent = 'Не удалось получить число получателей: ' + err.message;
  }
}


// ---------------------------------------------------------------------
// Картинки городов: файл → Blob (как фото товаров) → PUT /shop-admin/city-images/:city
// ---------------------------------------------------------------------
let cityImagesWired = false;
let cityImagesBusy = false;
let cityImagesRows = [];
let cityImagesPickCity = null;

function cityImagesSetStatus(text, isError) {
  const el = document.getElementById('cityImagesStatus');
  el.textContent = text || '';
  el.style.color = isError ? 'var(--loss)' : 'var(--text-faint)';
}

function renderCityImages() {
  const el = document.getElementById('cityImagesList');
  el.innerHTML = `<table class="table"><tbody>${cityImagesRows.map((r) => {
    const max = r.max || 10;
    const thumbs = r.images.map((im) => `
      <div class="city-thumb" data-img-id="${mmxEsc(im.id)}" style="position:relative;display:inline-block;margin:0 6px 6px 0">
        <img src="${mmxEsc(im.url)}" alt="" style="width:64px;height:48px;object-fit:cover;border-radius:6px;display:block" />
        <button type="button" data-city-act="delete" title="Удалить картинку" style="position:absolute;top:-6px;right:-6px;width:18px;height:18px;border-radius:50%;border:0;background:var(--loss);color:#fff;font-size:12px;line-height:18px;padding:0;cursor:pointer">×</button>
      </div>`).join('');
    return `
    <tr data-city="${mmxEsc(r.city)}">
      <td style="width:130px"><b>${mmxEsc(r.city)}</b><div class="panel__hint" style="margin:0">${r.images.length} / ${max}</div></td>
      <td>${thumbs || '<span class="panel__hint" style="margin:0">Картинок нет</span>'}</td>
      <td style="white-space:nowrap"><button type="button" class="btn btn--ghost" data-city-act="add"${r.images.length >= max ? ' disabled title="Достигнут максимум"' : ''}>Добавить</button></td>
    </tr>`;
  }).join('')}</tbody></table>`;
}

async function loadCityImagesPage() {
  if (!cityImagesWired) {
    cityImagesWired = true;
    document.getElementById('cityImagesReloadBtn').addEventListener('click', loadCityImagesPage);
    document.getElementById('cityImagesList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-city-act]');
      if (!btn || btn.disabled || cityImagesBusy) return;
      const city = btn.closest('tr').dataset.city;
      if (btn.dataset.cityAct === 'add') { cityImagesPickCity = city; document.getElementById('cityImagesFile').click(); }
      else cityImagesDelete(city, btn.closest('.city-thumb').dataset.imgId);
    });
    document.getElementById('cityImagesFile').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file && cityImagesPickCity) cityImagesUpload(cityImagesPickCity, file);
    });
  }
  cityImagesSetStatus('Загружаю список…', false);
  try {
    cityImagesRows = await api('/shop-admin/city-images');
    cityImagesSetStatus('', false);
    renderCityImages();
  } catch (err) {
    cityImagesSetStatus('Не удалось загрузить список: ' + err.message, true);
  }
}

function cityImagesApply(city, images) {
  const row = cityImagesRows.find((x) => x.city === city);
  if (row) { row.images = images; row.imageUrl = images[0] ? images[0].url : null; }
  renderCityImages();
}

async function cityImagesUpload(city, file) {
  if (cityImagesBusy) return;
  cityImagesBusy = true;
  document.getElementById('cityImagesList').setAttribute('aria-busy', 'true');
  try {
    cityImagesSetStatus(`Загружаю картинку для «${city}»…`, false);
    const url = await uploadMyMarketFile(file);
    const r = await api(`/shop-admin/city-images/${encodeURIComponent(city)}`, { method: 'POST', body: JSON.stringify({ imageUrl: url }) });
    cityImagesApply(city, r.images);
    cityImagesSetStatus(`Картинка для «${city}» добавлена`, false);
  } catch (err) {
    cityImagesSetStatus(`Не удалось добавить картинку для «${city}»: ${err.message}`, true);
  } finally {
    cityImagesBusy = false;
    document.getElementById('cityImagesList').removeAttribute('aria-busy');
  }
}

async function cityImagesDelete(city, id) {
  if (cityImagesBusy) return;
  if (!confirm(`Удалить эту картинку города «${city}»?`)) return;
  cityImagesBusy = true;
  try {
    const r = await api(`/shop-admin/city-images/${encodeURIComponent(city)}/${encodeURIComponent(id)}`, { method: 'DELETE' });
    cityImagesApply(city, r.images);
    cityImagesSetStatus(`Картинка города «${city}» удалена`, false);
  } catch (err) {
    cityImagesSetStatus(`Не удалось удалить: ${err.message}`, true);
  } finally {
    cityImagesBusy = false;
  }
}

let notificationsBtnWired = false;

async function loadNotificationsPage() {
  if (!notificationsBtnWired) {
    notificationsBtnWired = true;
    document.getElementById('refreshNotificationsBtn').addEventListener('click', loadNotificationsPage);
  }

  const logs = await api('/sync/logs');
  const list = document.getElementById('notificationsList');
  if (!logs.length) {
    list.innerHTML = `<p style="color:var(--text-faint);font-size:13px">Событий пока нет — синхронизация ещё не запускалась.</p>`;
    return;
  }

  list.innerHTML = logs.map((log) => {
    const dotClass = log.status === 'SUCCESS' ? 'notif-dot--ok' : log.status === 'ERROR' ? 'notif-dot--err' : 'notif-dot--running';
    const title = `${mpLabel(log.marketplace)}: ${log.status}` + (log.ordersProcessed ? ` — обработано заказов: ${log.ordersProcessed}` : '');
    const meta = `${new Date(log.startedAt).toLocaleString('ru-RU')}${log.message ? ' · ' + log.message : ''}`;
    return `
      <div class="notif-item">
        <span class="notif-dot ${dotClass}"></span>
        <div>
          <div class="notif-title">${title}</div>
          <div class="notif-meta">${meta}</div>
        </div>
      </div>
    `;
  }).join('');
}

// =====================================================================
// НАСТРОЙКИ
// =====================================================================
let kaspiStoreFormWired = false;

function wireKaspiStoreFormOnce() {
  if (kaspiStoreFormWired) return;
  kaspiStoreFormWired = true;

  document.getElementById('kaspiStoreForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      name: fd.get('name'),
      bin: fd.get('bin') || null,
      contactPhone: fd.get('contactPhone') || null,
      contactEmail: fd.get('contactEmail') || null,
      apiToken: fd.get('apiToken'),
      merchantUid: fd.get('merchantUid') || null,
    };
    const btn = e.target.querySelector('button[type="submit"]');
    btn.textContent = '…'; btn.disabled = true;
    try {
      await api('/settings/kaspi-store', { method: 'POST', body: JSON.stringify(payload) });
      alert('Магазин сохранён. Все запросы к Kaspi теперь используют этот токен.');
      e.target.reset();
      await loadKaspiStoreCurrent();
      await refreshSyncStatusMini();
    } catch (err) {
      alert('Не удалось сохранить магазин: ' + err.message);
    } finally {
      btn.textContent = 'Сохранить магазин'; btn.disabled = false;
    }
  });
}

async function loadKaspiStoreCurrent() {
  const store = await api('/settings/kaspi-store');
  const el = document.getElementById('kaspiStoreCurrent');
  if (!store) {
    el.textContent = 'Магазин ещё не добавлен — заполни форму ниже.';
    return;
  }
  el.innerHTML = `Текущий магазин: <strong style="color:var(--text)">${store.name}</strong>` +
    (store.bin ? ` · БИН ${store.bin}` : '') +
    ` · токен: <code>${store.apiTokenMasked}</code>`;
}

let ozonStoreFormWired = false;

function wireOzonStoreFormOnce() {
  if (ozonStoreFormWired) return;
  ozonStoreFormWired = true;

  document.getElementById('ozonStoreForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      clientId: fd.get('clientId'),
      apiKey: fd.get('apiKey'),
    };
    const btn = e.target.querySelector('button[type="submit"]');
    const originalText = btn.textContent;
    btn.textContent = '…'; btn.disabled = true;
    try {
      await api('/settings/ozon-store', { method: 'POST', body: JSON.stringify(payload) });
      alert('Магазин Ozon сохранён. Все запросы к Ozon теперь используют этот Client-Id/Api-Key.');
      e.target.reset();
      await loadOzonStoreCurrent();
      await refreshSyncStatusMini();
    } catch (err) {
      alert('Не удалось сохранить магазин Ozon: ' + err.message);
    } finally {
      btn.textContent = originalText; btn.disabled = false;
    }
  });
}

async function loadOzonStoreCurrent() {
  const store = await api('/settings/ozon-store');
  const el = document.getElementById('ozonStoreCurrent');
  if (!store) {
    el.textContent = 'Магазин ещё не добавлен — заполни форму ниже.';
    return;
  }
  el.innerHTML = `Client-Id: <strong style="color:var(--text)">${store.clientId}</strong> · Api-Key: <code>${store.apiKeyMasked}</code>`;
}

let wbStoreFormWired = false;

function wireWbStoreFormOnce() {
  if (wbStoreFormWired) return;
  wbStoreFormWired = true;

  document.getElementById('wbStoreForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = { apiToken: fd.get('apiToken') };
    const btn = e.target.querySelector('button[type="submit"]');
    const originalText = btn.textContent;
    btn.textContent = '…'; btn.disabled = true;
    try {
      await api('/settings/wb-store', { method: 'POST', body: JSON.stringify(payload) });
      alert('Магазин Wildberries сохранён. Все запросы к WB теперь используют этот токен.');
      e.target.reset();
      await loadWbStoreCurrent();
      await refreshSyncStatusMini();
    } catch (err) {
      alert('Не удалось сохранить магазин WB: ' + err.message);
    } finally {
      btn.textContent = originalText; btn.disabled = false;
    }
  });
}

async function loadWbStoreCurrent() {
  const store = await api('/settings/wb-store');
  const el = document.getElementById('wbStoreCurrent');
  if (!store) {
    el.textContent = 'Магазин ещё не добавлен — заполни форму ниже.';
    return;
  }
  el.innerHTML = `Токен: <code>${store.apiTokenMasked}</code>`;
}

let yandexCloudFormWired = false;

function wireYandexCloudFormOnce() {
  if (yandexCloudFormWired) return;
  yandexCloudFormWired = true;
  document.getElementById('yandexCloudForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = { folderId: fd.get('folderId'), apiKey: fd.get('apiKey') };
    const btn = e.target.querySelector('button[type="submit"]');
    const originalText = btn.textContent;
    btn.textContent = '…'; btn.disabled = true;
    try {
      await api('/settings/yandex-cloud', { method: 'POST', body: JSON.stringify(payload) });
      alert('Настройки Yandex Cloud сохранены.');
      e.target.reset();
      await loadYandexCloudCurrent();
    } catch (err) {
      const fe = err.body && err.body.error && err.body.error.fieldErrors;
      const text = fe ? Object.values(fe).flat().join('\n') : err.message;
      alert('Не удалось сохранить настройки Yandex Cloud:\n' + text);
    } finally {
      btn.textContent = originalText; btn.disabled = false;
    }
  });
}

async function loadYandexCloudCurrent() {
  const store = await api('/settings/yandex-cloud');
  const el = document.getElementById('yandexCloudCurrent');
  if (!store) { el.textContent = 'Ещё не подключено — заполни форму ниже.'; return; }
  el.innerHTML = `Folder ID: <strong style="color:var(--text)">${ssEsc(store.folderId)}</strong> · Ключ: <code>${ssEsc(store.apiKeyMasked)}</code>`;
}

let teezStoreFormWired = false;

function wireTeezStoreFormOnce() {
  if (teezStoreFormWired) return;
  teezStoreFormWired = true;

  document.getElementById('teezStoreForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = { clientId: fd.get('clientId'), clientSecret: fd.get('clientSecret') };
    const btn = e.target.querySelector('button[type="submit"]');
    const originalText = btn.textContent;
    btn.textContent = '…'; btn.disabled = true;
    try {
      const saved = await api('/settings/teez-store', { method: 'POST', body: JSON.stringify(payload) });
      const conn = saved && saved.connection;
      const connText = conn
        ? (conn.ok ? 'Проверка входа в Teez: успешно ✅' : 'Проверка входа в Teez не прошла: ' + (conn.error || 'неверный Client ID или ключ') + '\nДанные сохранены — проверь их и сохрани ещё раз.')
        : '';
      alert('Магазин Tez Market сохранён.' + (connText ? '\n' + connText : ''));
      e.target.reset();
      await loadTeezStoreCurrent();
      await refreshSyncStatusMini();
    } catch (err) {
      alert('Не удалось сохранить магазин Tez Market: ' + err.message);
    } finally {
      btn.textContent = originalText; btn.disabled = false;
    }
  });
}

async function loadTeezStoreCurrent() {
  const store = await api('/settings/teez-store');
  const el = document.getElementById('teezStoreCurrent');
  if (!store) {
    el.textContent = 'Магазин ещё не добавлен — заполни форму ниже.';
    return;
  }
  el.innerHTML = `Client ID: <strong style="color:var(--text)">${store.clientId}</strong> · Ключ: <code>${store.clientSecretMasked}</code>`;
}

let taxSettingsFormWired = false;

function wireTaxSettingsFormOnce() {
  if (taxSettingsFormWired) return;
  taxSettingsFormWired = true;

  document.getElementById('taxSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('button[type="submit"]');
    const originalText = btn.textContent;
    btn.textContent = '…'; btn.disabled = true;
    try {
      await api('/settings/tax', { method: 'POST', body: JSON.stringify({ ratePct: Number(fd.get('ratePct')) }) });
      alert('Ставка налога сохранена. Применится сразу на «Финансы», «Обзоре» и в таблице «Товары».');
    } catch (err) {
      alert('Не удалось сохранить ставку налога: ' + err.message);
    } finally {
      btn.textContent = originalText; btn.disabled = false;
    }
  });
}

async function loadTaxSettings() {
  const settings = await api('/settings/tax');
  document.querySelector('#taxSettingsForm input[name="ratePct"]').value = settings.ratePct;
}

async function loadSettingsPage() {
  if (window.loadSecurity) window.loadSecurity().catch(() => {});
  loadServiceKeys().catch(() => {});
  wireKaspiStoreFormOnce();
  wireOzonStoreFormOnce();
  wireWbStoreFormOnce();
  wireTeezStoreFormOnce();
  wireYandexCloudFormOnce();
  wireTaxSettingsFormOnce();
  await loadKaspiStoreCurrent();
  await loadOzonStoreCurrent();
  await loadWbStoreCurrent();
  await loadTeezStoreCurrent();
  await loadYandexCloudCurrent();
  await loadTaxSettings();

  const status = await api('/sync/status');

  document.querySelector('#connectionsTable tbody').innerHTML = `
    <tr><td><span class="mp-tag"><i class="dot dot--kaspi"></i>Kaspi</span></td><td>${status.kaspi.configured ? '✅ Подключён' : '⚪ Не настроен'}</td></tr>
    <tr><td><span class="mp-tag"><i class="dot dot--ozon"></i>Ozon</span></td><td>${status.ozon.configured ? '✅ Подключён' : '⚪ Не настроен'}</td></tr>
    <tr><td><span class="mp-tag"><i class="dot dot--wb"></i>WB</span></td><td>${status.wb.configured ? '✅ Подключён' : '⚪ Не настроен'}</td></tr>
    <tr><td><span class="mp-tag"><i class="dot dot--teez"></i>Tez Market</span></td><td>${status.teez && status.teez.configured ? '✅ Подключён' : '⚪ Не настроен'}</td></tr>
  `;

  document.getElementById('settingsPriceFeedUrl').textContent = `${window.location.origin}/api/kaspi/price-feed.xml?token=ВАШ_PRICE_FEED_SECRET`;
  document.getElementById('settingsCronInfo').textContent =
    `Встроенный (Vercel) запуск: ${status.cron}. Для более частого запуска настройте внешний планировщик (cron-job.org) — см. README.`;
}

// =====================================================================
// Общие фильтры (дата / площадка / синхронизация) — наверху, действуют
// на текущую открытую страницу.
// =====================================================================
function reloadCurrentPage() {
  return PAGE_LOADERS[state.currentPage]?.();
}

document.getElementById('mpFilter').addEventListener('click', (e) => {
  const btn = e.target.closest('.mp-filter__btn');
  if (!btn || btn.classList.contains('mp-filter__link')) return;
  document.querySelectorAll('.mp-filter__btn').forEach((b) => b.classList.remove('is-active'));
  btn.classList.add('is-active');
  state.marketplace = btn.dataset.mp;
  productsCurrentPage = 1;
  // Выбор товаров чекбоксами — тоже сбрасываем: иначе счётчик "Выбрано"
  // показывал бы товары с ДРУГОЙ площадки, отмеченные до переключения.
  selectedProductIds.clear();
  reloadCurrentPage();
});

document.querySelectorAll('.preset-group button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.preset-group button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    const days = Number(btn.dataset.days);
    const toStr = todayISO();
    const fromStr = almatyDateDaysAgo(days);
    document.getElementById('dateTo').value = toStr;
    document.getElementById('dateFrom').value = fromStr;
    state.from = fromStr;
    state.to = toStr;
    reloadCurrentPage();
  });
});

/**
 * Автообновление периода «Сегодня» после полуночи (по Алматы) — без этого
 * пользователь, оставивший вкладку открытой на ночь, продолжал бы видеть
 * вчерашний день как «сегодня», пока сам не обновит страницу. Проверяем
 * раз в минуту: если активна кнопка «Сегодня» (data-days="0") и
 * календарная дата по Алматы уже сменилась — пересчитываем диапазон и
 * перезагружаем текущую страницу.
 */
setInterval(() => {
  const activeBtn = document.querySelector('.preset-group button.is-active');
  if (!activeBtn || activeBtn.dataset.days !== '0') return;
  const freshToday = todayISO();
  if (freshToday !== state.to) {
    document.getElementById('dateTo').value = freshToday;
    document.getElementById('dateFrom').value = freshToday;
    state.from = freshToday;
    state.to = freshToday;
    reloadCurrentPage();
  }
}, 60 * 1000);

['dateFrom', 'dateTo'].forEach((id) => {
  document.getElementById(id).addEventListener('change', () => {
    state.from = document.getElementById('dateFrom').value;
    state.to = document.getElementById('dateTo').value;
    // Ручной ввод даты — это осознанный выбор пользователя, отличный от
    // пресетов. Снимаем подсветку "активного" пресета (включая «Сегодня»),
    // иначе автообновление в полночь могло бы неожиданно перезаписать то,
    // что человек только что ввёл вручную.
    document.querySelectorAll('.preset-group button').forEach((b) => b.classList.remove('is-active'));
    reloadCurrentPage();
  });
});

document.getElementById('groupBySeg').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  document.querySelectorAll('#groupBySeg button').forEach((b) => b.classList.remove('is-active'));
  btn.classList.add('is-active');
  state.groupBy = btn.dataset.group;
  loadTrend();
});

async function refreshSyncStatusMini() {
  const status = await api('/sync/status');
  const el = document.getElementById('syncStatusMini');
  const parts = [];
  if (status.kaspi.configured) parts.push('Kaspi ✓');
  if (status.ozon.configured) parts.push('Ozon ✓');
  if (status.wb.configured) parts.push('WB ✓');
  if (status.teez && status.teez.configured) parts.push('Tez ✓');
  el.textContent = parts.length ? parts.join(' · ') : 'Площадки не настроены';
}

document.getElementById('syncKaspiBtn').addEventListener('click', async () => {
  const btn = document.getElementById('syncKaspiBtn');
  const days = Number(document.getElementById('kaspiSyncDays').value) || 7;
  btn.textContent = '…'; btn.disabled = true;
  try {
    const res = await runChunkedKaspiSync(days);
    // Сама синхронизация уже прошла успешно к этому моменту — данные
    // сохранены в базе. Ошибку перерисовки страницы (например, график ещё
    // не успел загрузиться) НЕ считаем ошибкой синхронизации — иначе
    // пользователь увидит пугающее "ошибка синхронизации" по товару,
    // который на самом деле уже сохранился.
    try {
      await reloadCurrentPage();
    } catch (renderErr) {
      console.warn('Синхронизация Kaspi прошла успешно, но при обновлении страницы возникла ошибка:', renderErr);
    }
    alert(`Синхронизировано заказов: ${res.ordersProcessed}. Создано товаров: ${res.productsCreated}.`);
  } catch (err) {
    alert('Ошибка синхронизации Kaspi: ' + err.message);
  } finally {
    btn.textContent = '↻ Kaspi'; btn.disabled = false;
  }
});

document.getElementById('syncOzonBtn').addEventListener('click', async () => {
  const btn = document.getElementById('syncOzonBtn');
  btn.textContent = '…'; btn.disabled = true;
  try {
    const res = await api('/sync/ozon?days=7', { method: 'POST' });
    // Кнопка обновляет и живые цены/тарифы Ozon (как «Каталог Ozon»): поменяли цену на Ozon —
    // нажали ↻ Ozon — в таблице сразу новая цена, без ожидания автообновления раз в 30 минут.
    btn.textContent = 'Цены…';
    let pricesErr = null;
    try { await api('/sync/ozon-prices', { method: 'POST' }); } catch (e) { pricesErr = e; }
    btn.textContent = 'Выплаты…';
    try { await api('/sync/ozon-accruals?force=1', { method: 'POST' }); wsPayout.cache.clear(); } catch (e) { console.warn('Начисления Ozon:', e); }
    try {
      await reloadCurrentPage();
    } catch (renderErr) {
      console.warn('Синхронизация Ozon прошла успешно, но при обновлении страницы возникла ошибка:', renderErr);
    }
    alert(`Синхронизация Ozon завершена. Обработано заказов: ${res.ordersProcessed ?? 0}.` + (pricesErr ? `\nЦены Ozon обновить не удалось: ${pricesErr.message}` : '\nЦены Ozon обновлены.'));
  } catch (err) {
    alert('Ошибка синхронизации Ozon: ' + err.message);
  } finally {
    btn.textContent = '↻ Ozon'; btn.disabled = false;
  }
});

document.getElementById('syncWbBtn').addEventListener('click', async () => {
  const btn = document.getElementById('syncWbBtn');
  btn.textContent = '…'; btn.disabled = true;
  try {
    // ВАЖНО: раньше эта кнопка запускала ЕЩЁ и синхронизацию каталога сразу
    // следом — из-за этого общее время могло превышать лимит serverless-
    // функции (таймаут >55с), и каталог с ценами/комиссией даже не успевал
    // запуститься. Теперь кнопка делает только заказы — каталог (цены,
    // комиссия по справочнику WB) синхронизируется отдельно кнопкой
    // «Каталог WB» на странице «Товары», без риска общего таймаута.
    const ordersRes = await api('/sync/wb?days=7', { method: 'POST' });
    try {
      await reloadCurrentPage();
    } catch (renderErr) {
      console.warn('Синхронизация WB прошла успешно, но при обновлении страницы возникла ошибка:', renderErr);
    }
    alert(`Синхронизация заказов WB завершена. Обработано заказов: ${ordersRes.ordersProcessed ?? 0}.\nДля цен и комиссии по каталогу используй кнопку «Каталог WB» на странице «Товары».`);
  } catch (err) {
    alert('Ошибка синхронизации WB: ' + err.message);
  } finally {
    btn.textContent = '↻ WB'; btn.disabled = false;
  }
});

document.getElementById('syncTeezBtn').addEventListener('click', async () => {
  const btn = document.getElementById('syncTeezBtn');
  btn.textContent = '…'; btn.disabled = true;
  try {
    // Сначала каталог (товары, штрихкоды, цены) — чтобы заказы сразу связались с товарами.
    btn.textContent = 'Каталог…';
    let cat = null;
    let catErr = null;
    try { cat = await api('/sync/teez-catalog', { method: 'POST' }); autoSyncTeezCatalogAt = Date.now(); } catch (e) { catErr = e; }
    btn.textContent = 'Заказы…';
    const res = await api('/sync/teez?days=30', { method: 'POST' });
    try {
      await reloadCurrentPage();
    } catch (renderErr) {
      console.warn('Синхронизация Tez прошла успешно, но при обновлении страницы возникла ошибка:', renderErr);
    }
    const unmatched = res.unmatchedItems ? `\nПозиций без товара в «Товарах» (себестоимость 0): ${res.unmatchedItems}.` : '';
    const catMsg = cat ? `\nКаталог Tez: товаров ${cat.total}, новых ${cat.created}, обновлено ${cat.updated}.` : catErr ? `\nКаталог Tez не загрузился: ${catErr.message}` : '';
    alert(`Синхронизация Tez Market завершена. Обработано заказов: ${res.ordersProcessed ?? 0}.${catMsg}${unmatched}`);
  } catch (err) {
    alert('Ошибка синхронизации Tez Market: ' + err.message);
  } finally {
    btn.textContent = '↻ Tez'; btn.disabled = false;
  }
});

// =====================================================================
// Инициализация
// =====================================================================
// ---------------------------------------------------------------------
// Режим сервера (/api/app-config): на копии «только площадки» прячем My Market, приложение,
// рассылки, витрины и площадки, которые не включены (например, оставить только Kaspi и Ozon).
// ---------------------------------------------------------------------
async function applyAppConfig() {
  let cfg;
  try { cfg = await api('/app-config'); } catch { return; }
  ENABLED_MPS = cfg.marketplaces || ENABLED_MPS;
  const MP_BTN = { KASPI: 'syncKaspiBtn', OZON: 'syncOzonBtn', WB: 'syncWbBtn', TEEZ: 'syncTeezBtn' };
  const MP_PANEL = { KASPI: 'Магазин Kaspi', OZON: 'Магазин Ozon', WB: 'Магазин Wildberries', TEEZ: 'Магазин Tez Market' };
  const hidePanelByTitle = (title) => document.querySelectorAll('.panel__head h2').forEach((h) => {
    if (h.textContent.trim() === title) { const p = h.closest('.panel'); if (p) p.hidden = true; }
  });
  for (const mp of ['KASPI', 'OZON', 'WB', 'TEEZ']) {
    if (mpEnabled(mp)) continue;
    document.querySelectorAll(`.mp-filter__btn[data-mp="${mp}"]`).forEach((b) => { b.hidden = true; });
    const btn = document.getElementById(MP_BTN[mp]); if (btn) btn.hidden = true;
    hidePanelByTitle(MP_PANEL[mp]);
  }
  if (!mpEnabled('OZON')) document.querySelectorAll('.nav-item[data-page="ozonfbo"]').forEach((b) => { b.hidden = true; });
  if (!cfg.shop) {
    for (const page of ['mymarket', 'notifications', 'broadcast', 'cityimages', 'yard', 'demping', 'ads', 'searchstats']) {
      document.querySelectorAll(`.nav-item[data-page="${page}"]`).forEach((b) => { b.hidden = true; });
    }
    hidePanelByTitle('Yandex Cloud (Wordstat)');
  }
  // Кнопки каталога площадок, которые выключены
  const CATALOG_BTN = { KASPI: ['syncCatalogBtn', 'syncKaspiPhotosBtn'], WB: ['syncWbCatalogBtn'], OZON: ['syncOzonCatalogBtn'] };
  for (const [mp, ids] of Object.entries(CATALOG_BTN)) {
    if (mpEnabled(mp)) continue;
    ids.forEach((id) => { const b = document.getElementById(id); if (b) b.hidden = true; });
  }
  if (!mpEnabled('KASPI')) { const sel = document.getElementById('kaspiSyncDays'); if (sel) sel.hidden = true; }
  // Одна площадка (кабинет «Озон друга»): «Всё вместе» не нужно, сразу выбрана она.
  if (ENABLED_MPS.length === 1) {
    const only = ENABLED_MPS[0];
    document.querySelectorAll('.mp-filter__btn[data-mp=""]').forEach((b) => { b.hidden = true; });
    document.querySelectorAll('.mp-filter__btn').forEach((b) => b.classList.toggle('is-active', b.dataset.mp === only));
    state.marketplace = only;
    reloadCurrentPage();
  }
  // Кабинет друга: название сверху и кнопка обратно в наш кабинет.
  if (cfg.cabinetName) {
    const t = document.querySelector('.brand-title'); if (t) t.textContent = cfg.cabinetName;
    const sub = document.querySelector('.brand-sub'); if (sub) sub.textContent = ENABLED_MPS.map((m) => ({ KASPI: 'Kaspi', OZON: 'Ozon', WB: 'WB', TEEZ: 'Tez' })[m] || m).join(' · ');
    document.title = `${cfg.cabinetName} · Юнит-экономика`;
  }
  const actions = document.querySelector('.topbar__actions');
  if (cfg.mainCabinetUrl && actions) {
    const back = document.createElement('a');
    back.className = 'btn btn--ghost';
    back.href = cfg.mainCabinetUrl;
    back.textContent = '← Мой кабинет';
    actions.prepend(back);
  }
  // Наш кабинет: «Озон друга» после Tez Market и «↻ Озон друга» после «↻ Tez».
  if (cfg.friendOzon && actions) {
    const go = document.createElement('a');
    go.className = 'mp-filter__btn mp-filter__link';
    go.href = cfg.friendOzon.url + '/';
    go.innerHTML = '<i class="dot dot--ozon"></i>';
    go.append(cfg.friendOzon.label);
    document.getElementById('mpFilter').appendChild(go);
    const sync = document.createElement('a');
    sync.className = 'btn btn--ghost';
    sync.href = cfg.friendOzon.url + '/?sync=ozon';
    sync.title = 'Открыть кабинет друга и обновить его Ozon';
    sync.textContent = '↻ ' + cfg.friendOzon.label;
    actions.appendChild(sync);
  }
  // Пришли по кнопке «↻ Озон друга»: сразу запускаем синхронизацию Ozon.
  const params = new URLSearchParams(location.search);
  if (params.get('sync') === 'ozon' && mpEnabled('OZON')) {
    params.delete('sync');
    history.replaceState(null, '', location.pathname + (params.toString() ? '?' + params : '') + location.hash);
    setTimeout(() => document.getElementById('syncOzonBtn')?.click(), 800);
  }
}
applyAppConfig();
// ---------------------------------------------------------------------
// Автообновление: пока админка открыта, каждые 5 минут тихо (без окон) подтягиваем свежие
// заказы Kaspi / Ozon / WB / Tez за последние 2 дня — то же, что кнопки ↻ сверху, — и
// перерисовываем текущую страницу. Если в этот момент вы что-то вводите — перерисовку
// пропускаем до следующего раза, чтобы не стереть набранное.
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// Ширина рабочей области: справа у страницы — тонкая ручка. Потяните мышкой, чтобы
// расширить или сузить (широкие таблицы помещаются без бегунка). Двойной щелчок — на весь экран.
// Ширина запоминается в этом браузере.
// ---------------------------------------------------------------------
(function setupPagesResizer() {
  const pages = document.querySelector('.pages');
  if (!pages) return;
  const KEY = 'ue.pagesWidth';
  const apply = (w) => { pages.style.maxWidth = w ? `${w}px` : 'none'; };
  try { const saved = localStorage.getItem(KEY); if (saved) apply(saved === 'full' ? null : Number(saved)); } catch { /* без памяти — обычная ширина */ }
  pages.style.position = 'relative';
  const handle = document.createElement('div');
  handle.title = 'Потяните, чтобы изменить ширину страницы. Двойной щелчок — на весь экран';
  handle.style.cssText = 'position:absolute;top:0;right:-7px;width:10px;height:100%;cursor:col-resize;z-index:5;border-right:2px dashed transparent';
  handle.addEventListener('mouseenter', () => { handle.style.borderRightColor = 'var(--accent)'; });
  handle.addEventListener('mouseleave', () => { handle.style.borderRightColor = 'transparent'; });
  handle.addEventListener('dblclick', () => { apply(null); try { localStorage.setItem(KEY, 'full'); } catch { /* ignore */ } });
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const left = pages.getBoundingClientRect().left;
    const move = (ev) => apply(Math.max(900, Math.round(ev.clientX - left)));
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      try { localStorage.setItem(KEY, String(parseInt(pages.style.maxWidth, 10) || 'full')); } catch { /* ignore */ }
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });
  pages.appendChild(handle);
})();

const AUTO_SYNC_MS = 5 * 60 * 1000;
let autoSyncBusy = false;
let autoSyncMissed = false;
let autoSyncTeezCatalogAt = 0;
let autoSyncOzonCatalogAt = 0; // когда последний раз обновляли живые цены Ozon

async function autoSyncTick() {
  if (autoSyncBusy) return;
  if (document.hidden) { autoSyncMissed = true; return; } // вкладка свёрнута — обновим, когда вернётесь
  autoSyncBusy = true;
  autoSyncMissed = false;
  const mini = document.getElementById('syncStatusMini');
  const errors = [];
  try {
    const status = await api('/sync/status').catch(() => null);
    const on = (k) => mpEnabled(k === 'teez' ? 'TEEZ' : k) && (!status || (status[k] && status[k].configured));
    const to = new Date();
    const from = new Date(to.getTime() - 2 * 24 * 3600 * 1000);
    const jobs = [
      ['Kaspi', on('kaspi'), () => api(`/sync/kaspi?${qs({ from: from.toISOString(), to: to.toISOString() })}`, { method: 'POST' })],
      ['Ozon', on('ozon'), () => api('/sync/ozon?days=2', { method: 'POST' })],
      // Живые цены и тарифы Ozon (как кнопка «↻ Каталог Ozon») — раз в 30 минут, а не каждые 5: запрос тяжелее.
      // Живые цены Ozon (с акциями) — каждые 5 минут (сервер их обновляет и сам, без открытой админки).
      ['Цены Ozon', on('ozon'), () => api('/sync/ozon-prices', { method: 'POST' })],
      // Полный каталог (новые товары, фото) — раз в 30 минут: запрос тяжелее.
      ['Каталог Ozon', on('ozon') && Date.now() - autoSyncOzonCatalogAt > 30 * 60 * 1000,
        async () => { await api('/sync/ozon-catalog', { method: 'POST' }); autoSyncOzonCatalogAt = Date.now(); }],
      ['WB', on('wb'), () => api('/sync/wb?days=2', { method: 'POST' })],
      ['Каталог Tez', on('teez') && Date.now() - autoSyncTeezCatalogAt > 30 * 60 * 1000,
        async () => { await api('/sync/teez-catalog', { method: 'POST' }); autoSyncTeezCatalogAt = Date.now(); }],
      ['Tez', on('teez'), () => api('/sync/teez?days=2', { method: 'POST' })],
    ];
    for (const [name, enabled, run] of jobs) {
      if (!enabled) continue;
      if (mini) mini.textContent = `Автообновление: ${name}…`;
      try { await run(); } catch (err) { errors.push(name); console.warn(`Автообновление ${name}:`, err); }
    }
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (!typing) {
      try {
        if (state.currentPage === 'mymarket') {
          const shelves = document.getElementById('mmShelvesView');
          if (shelves && !shelves.hidden && !document.getElementById('mymarketProductsTab')?.hidden) await loadMmShelves();
        } else {
          await reloadCurrentPage();
        }
      } catch (err) { console.warn('Автообновление: перерисовка', err); }
    }
  } finally {
    autoSyncBusy = false;
    const t = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (mini) mini.textContent = errors.length ? `Обновлено ${t} · не вышло: ${errors.join(', ')}` : `Обновлено автоматически в ${t}`;
  }
}

setInterval(autoSyncTick, AUTO_SYNC_MS);
document.addEventListener('visibilitychange', () => { if (!document.hidden && autoSyncMissed) autoSyncTick(); });

(async function init() {
  initDateRange();
  refreshSyncStatusMini();
  setTimeout(autoSyncTick, 20_000); // первое обновление — через 20 секунд после открытия

  const startPage = (window.location.hash || '').replace('#', '') || 'overview';
  showPage(PAGE_LOADERS[startPage] ? startPage : 'overview');
})();

// ---------------------------------------------------------------------
// Словарь «тип Ozon -> category + type My Market». Category/type в карточки
// ставятся ТОЛЬКО по нему (сырую категорию Ozon не пишем, тип не угадываем).
// ---------------------------------------------------------------------
async function loadMyMarketOzonTypeMap() {
  const rows = await api('/shop-admin/ozon-type-map');
  const tbody = document.querySelector('#mmOzonMapTable tbody');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--text-faint)">Типов Ozon пока нет — они появятся после «↻ Каталог Ozon».</td></tr>`;
    return;
  }
  const esc = (v) => String(v ?? '').replace(/"/g, '&quot;');
  tbody.innerHTML = rows.map((r) => `
    <tr data-ozon-type="${esc(r.ozonType)}">
      <td class="name-cell">${r.ozonType}${r.mapped ? '' : ' <span style="color:var(--warn);font-size:11px">нет соответствия</span>'}</td>
      <td class="num">${r.count}</td>
      <td><input type="text" list="mmCategoryList" data-field="category" value="${esc(r.category)}" placeholder="Категория" style="width:170px" /></td>
      <td><input type="text" data-field="type" value="${esc(r.type)}" placeholder="Тип" style="width:170px" /></td>
      <td><button class="link-btn" data-action="save-map" style="color:var(--accent)">Сохранить</button></td>
    </tr>
  `).join('');
  tbody.querySelectorAll('button[data-action="save-map"]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tr = btn.closest('tr');
      const category = tr.querySelector('[data-field="category"]').value.trim();
      const type = tr.querySelector('[data-field="type"]').value.trim();
      if (!category || !type) { alert('Заполните и категорию, и тип.'); return; }
      btn.disabled = true;
      try {
        const res = await api('/shop-admin/ozon-type-map', { method: 'PUT', body: JSON.stringify({ ozonType: tr.dataset.ozonType, category, type }) });
        await loadMyMarketOzonTypeMap();
        await loadMyMarketProducts();
        alert(`Соответствие сохранено. Категория и тип проставлены товарам: ${res.applied} (карточки с уже заполненными вручную категорией/типом не менялись).`);
      } catch (err) {
        alert('Не удалось сохранить соответствие: ' + err.message);
        btn.disabled = false;
      }
    });
  });
}



// =====================================================================
// «Магазин или Двор» — отдельный верхнеуровневый раздел (не вложен в My
// Market: прошлый раз общий код переключения вкладок My Market вызывал
// не тот экран). Свои таблицы, свой API (/api/yard-admin/*). Регистрация
// магазина — та же логика, что у вакансии курьера: сначала админ вручную
// вписывает телефон/имя/фамилию/ИИН («Вакансия»), только тогда в
// приложении появляется форма подачи заявки («Заявки» — одобрить/отказать),
// и только после одобрения открывается кабинет с полкой.
// =====================================================================
const YARD_STATUS_LABELS = {
  waiting_payment: 'Ждёт оплаты',
  paid: 'Оплачен',
  accepted: 'Принят',
  at_door: 'У двери',
  done: 'Выдан',
  no_payment: 'Оплаты нет',
  not_picked: 'Не забрали',
  out_of_stock: 'Нет в наличии',
};
const YARD_APPLICATION_STATUS_LABELS = { pending: 'Ожидает', approved: 'Одобрена', rejected: 'Отклонена' };

let yardApplicationsCache = [];
let yardShopsCache = [];
let yardItemsCache = [];
let yardOrdersCache = [];
let yardTabsWired = false;

function wireYardTabsOnce() {
  if (yardTabsWired) return;
  yardTabsWired = true;
  document.getElementById('yardTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#yardTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    document.getElementById('yardInviteTab').hidden = btn.dataset.yardtab !== 'invite';
    document.getElementById('yardApplicationsTab').hidden = btn.dataset.yardtab !== 'applications';
    document.getElementById('yardShopsTab').hidden = btn.dataset.yardtab !== 'shops';
    document.getElementById('yardItemsTab').hidden = btn.dataset.yardtab !== 'items';
    document.getElementById('yardOrdersTab').hidden = btn.dataset.yardtab !== 'orders';
    document.getElementById('yardArchiveTab').hidden = btn.dataset.yardtab !== 'archive';
  });
  document.getElementById('yardInviteSendBtn').addEventListener('click', runYardSendInvite);
  document.getElementById('yardInstructionSaveBtn').addEventListener('click', runYardSaveInstruction);
  wireYardToolbars();
}

async function loadYardPage() {
  wireYardTabsOnce();
  await Promise.all([loadYardApplications(), loadYardShops(), loadYardItems(), loadYardOrders(), loadYardTurnover(), loadYardInstruction()]);
}

// ---- Видео-инструкция для покупателей (GET/POST /yard-admin/instruction) ----
async function loadYardInstruction() {
  const statusEl = document.getElementById('yardInstructionStatus');
  try {
    const r = await api('/yard-admin/instruction');
    document.getElementById('yardInstructionUrl').value = r.videoUrl || '';
    statusEl.textContent = '';
  } catch (err) {
    statusEl.style.color = 'var(--loss)';
    statusEl.textContent = 'Не удалось загрузить: ' + err.message;
  }
}

document.getElementById('pushSendBtn')?.addEventListener('click', async () => {
  const title = document.getElementById('pushTitle').value.trim();
  const body = document.getElementById('pushBody').value.trim();
  const status = document.getElementById('pushStatus');
  if (!title || !body) { status.textContent = 'Заполните поля'; status.style.color = 'var(--loss)'; return; }
  status.textContent = 'Отправляю…';
  status.style.color = '';
  try {
    const r = await api('/yard-admin/push/broadcast', { method: 'POST', body: JSON.stringify({ title, body }) });
    status.textContent = `Отправлено: ${r.sent} из ${r.total}` + (r.failed ? `, ошибок: ${r.failed}` : '') + (r.fcmError ? ` · Firebase: ${r.fcmError}` : '');
    if (r.failed || r.fcmError) status.style.color = 'var(--loss)';
    document.getElementById('pushTitle').value = '';
    document.getElementById('pushBody').value = '';
  } catch (err) {
    status.textContent = 'Ошибка: ' + err.message;
    status.style.color = 'var(--loss)';
  }
});

async function runYardSaveInstruction() {
  const btn = document.getElementById('yardInstructionSaveBtn');
  const statusEl = document.getElementById('yardInstructionStatus');
  if (btn.disabled) return; // защита от двойной отправки
  const videoUrl = document.getElementById('yardInstructionUrl').value.trim();
  if (videoUrl && !/^https?:\/\//i.test(videoUrl)) {
    statusEl.style.color = 'var(--loss)';
    statusEl.textContent = 'Ссылка должна начинаться с http:// или https://';
    return;
  }
  btn.disabled = true;
  statusEl.style.color = '';
  statusEl.textContent = 'Сохраняю…';
  try {
    const r = await api('/yard-admin/instruction', { method: 'POST', body: JSON.stringify({ videoUrl: videoUrl || null }) });
    document.getElementById('yardInstructionUrl').value = r.videoUrl || '';
    statusEl.textContent = r.videoUrl ? 'Сохранено.' : 'Ссылка очищена — блок у покупателей скрыт.';
  } catch (err) {
    statusEl.style.color = 'var(--loss)';
    statusEl.textContent = 'Ошибка: ' + err.message;
  } finally {
    btn.disabled = false;
  }
}

// ---- Вакансия ----
async function runYardSendInvite() {
  const phone = document.getElementById('yardInvitePhone').value.trim();
  const firstName = document.getElementById('yardInviteFirstName').value.trim();
  const lastName = document.getElementById('yardInviteLastName').value.trim();
  const iin = document.getElementById('yardInviteIin').value.trim();
  const statusEl = document.getElementById('yardInviteStatus');
  if (!phone || !firstName || !lastName || !iin) {
    statusEl.style.color = 'var(--loss)';
    statusEl.textContent = 'Заполните все поля.';
    return;
  }
  const btn = document.getElementById('yardInviteSendBtn');
  btn.disabled = true;
  statusEl.style.color = '';
  statusEl.textContent = 'Отправляю…';
  try {
    await api('/yard-admin/invites', { method: 'POST', body: JSON.stringify({ phone, firstName, lastName, iin }) });
    statusEl.style.color = '';
    statusEl.textContent = 'Вакансия отправлена.';
    document.getElementById('yardInvitePhone').value = '';
    document.getElementById('yardInviteFirstName').value = '';
    document.getElementById('yardInviteLastName').value = '';
    document.getElementById('yardInviteIin').value = '';
  } catch (err) {
    statusEl.style.color = 'var(--loss)';
    statusEl.textContent = 'Ошибка: ' + err.message;
  } finally {
    btn.disabled = false;
  }
}

// ---- Заявки ----
// Три раздела: «Новые» (pending), «Одобренные» (approved), «Отклонённые»
// (rejected). Заявка живёт ровно в одном разделе — общего списка нет.
// «Одобрить» переводит новую заявку в «Одобренные» (и создаёт магазин),
// «Отклонить» — в «Отклонённые». Данные те же: GET /yard-admin/applications.
let yardAppsSection = 'pending';
const YARD_APPS_EMPTY = {
  pending: 'Новых заявок нет',
  approved: 'Одобренных заявок нет',
  rejected: 'Отклонённых заявок нет',
};

async function loadYardApplications() {
  yardApplicationsCache = await api('/yard-admin/applications');
  renderYardApplicationsTable();
}

/** Поиск заявки: по имени, фамилии (и «имя фамилия») и по названию магазина. */
function yardAppMatches(a, q) {
  if (!q) return true;
  return [a.firstName, a.lastName, `${a.firstName} ${a.lastName}`, a.shopName]
    .some((v) => String(v || '').toLowerCase().includes(q));
}

function renderYardApplicationsTable() {
  const tbody = document.querySelector('#yardApplicationsTable tbody');
  const section = yardAppsSection;
  const rows = yardRows('apps');
  const sel = yardSelSet(`apps:${section}`);
  document.getElementById('yardAppsLastTh').textContent = section === 'pending' ? '' : 'Решение';

  if (!rows.length) {
    const inSection = yardApplicationsCache.some((a) => a.status === section);
    tbody.innerHTML = `<tr><td colspan="9" style="color:var(--text-faint)">${inSection ? 'Ничего не найдено' : YARD_APPS_EMPTY[section]}</td></tr>`;
    yardSyncToolbar('apps');
    return;
  }
  tbody.innerHTML = rows.map((a) => {
    const lastCell = section === 'pending'
      ? `<button class="link-btn" data-yard-app-approve="${mmEsc(a.id)}" style="color:var(--accent)">Одобрить</button>
         <button class="link-btn" data-yard-app-reject="${mmEsc(a.id)}" style="color:var(--loss)">Отклонить</button>`
      : (a.reviewedAt ? fmtOrderDateTime(a.reviewedAt) : '—');
    return `
      <tr>
        <td><input type="checkbox" data-yard-row="${mmEsc(a.id)}" ${sel.has(a.id) ? 'checked' : ''} /></td>
        <td>${mmEsc(a.phone)}</td>
        <td class="name-cell">${mmEsc(a.firstName)} ${mmEsc(a.lastName)}</td>
        <td>${mmEsc(a.iin)}</td>
        <td class="name-cell">${mmEsc(a.shopName)}</td>
        <td>${a.shopPhoto ? `<img src="${mmEsc(a.shopPhoto)}" alt="" style="width:36px;height:36px;object-fit:cover;border-radius:6px" onerror="this.style.visibility='hidden'" />` : '—'}</td>
        <td style="font-size:11px">${a.lat.toFixed(4)}, ${a.lng.toFixed(4)}</td>
        <td>${fmtOrderDateTime(a.createdAt)}</td>
        <td style="white-space:nowrap">${lastCell}</td>
      </tr>
    `;
  }).join('');

  yardWireRowChecks(tbody, 'apps');
  tbody.querySelectorAll('button[data-yard-app-approve]').forEach((btn) => {
    btn.addEventListener('click', () => runYardApplicationDecision(btn.dataset.yardAppApprove, 'approve'));
  });
  tbody.querySelectorAll('button[data-yard-app-reject]').forEach((btn) => {
    btn.addEventListener('click', () => runYardApplicationDecision(btn.dataset.yardAppReject, 'reject'));
  });
  yardSyncToolbar('apps');
}

async function runYardApplicationDecision(id, action) {
  try {
    await api(`/yard-admin/applications/${id}/${action}`, { method: 'POST' });
    await Promise.all([loadYardApplications(), loadYardShops()]);
  } catch (err) {
    alert(`Не удалось ${action === 'approve' ? 'одобрить' : 'отклонить'} заявку: ` + err.message);
  }
}


// =====================================================================
// Магазины / Полки / Заказы / Архив — общий каркас: поиск по названию
// магазина, галочка в каждой строке, «отметить все», «В архив», «Удалить».
// Действие применяется ТОЛЬКО к отмеченным строкам; архив — отдельная
// вкладка справа, в общих списках его нет. Контексты (tc):
//   live:shops | live:items | live:orders | archive (внутри — подвкладки)
// =====================================================================
let yardShopsArchiveCache = [];
let yardItemsArchiveCache = [];
let yardOrdersArchiveCache = [];
let yardArchiveKind = 'shops'; // shops | items | orders
const yardSelection = {};      // ключ контекста -> Set отмеченных id

function yardCtxInfo(tc) {
  if (tc === 'apps') return { mode: 'apps', kind: yardAppsSection, key: `apps:${yardAppsSection}` };
  if (tc === 'archive') return { mode: 'archive', kind: yardArchiveKind, key: `archive:${yardArchiveKind}` };
  const [mode, kind] = tc.split(':');
  return { mode, kind, key: tc };
}
function yardToolbarEl(tc) { return document.querySelector(`[data-yard-toolbar="${tc}"]`); }
function yardSelSet(key) {
  if (!yardSelection[key]) yardSelection[key] = new Set();
  return yardSelection[key];
}
function yardSearchQuery(tc) {
  return (yardToolbarEl(tc).querySelector('[data-yard-search]').value || '').trim().toLowerCase();
}
function yardNameMatches(name, q) { return !q || String(name || '').toLowerCase().includes(q); }

/** Строки контекста, уже отфильтрованные поиском по названию магазина. */
function yardRows(tc) {
  const { mode, kind } = yardCtxInfo(tc);
  const q = yardSearchQuery(tc);
  if (mode === 'apps') return yardApplicationsCache.filter((a) => a.status === kind && yardAppMatches(a, q));
  if (kind === 'shops') {
    return (mode === 'live' ? yardShopsCache : yardShopsArchiveCache).filter((s) => yardNameMatches(s.name, q));
  }
  if (kind === 'orders') {
    return (mode === 'live' ? yardOrdersCache : yardOrdersArchiveCache).filter((o) => yardNameMatches(o.shop?.name, q));
  }
  return yardShelfGroups(mode).filter((g) => yardNameMatches(g.name, q));
}
/** Что можно отметить: у пустой полки нечего архивировать/удалять — галочка у неё выключена. */
function yardSelectableIds(tc) {
  const { kind } = yardCtxInfo(tc);
  return yardRows(tc).filter((r) => kind !== 'items' || r.items.length > 0).map((r) => r.id);
}

/** Счётчик, «отметить все», кнопки. Скрытые поиском строки из отмеченных выпадают — под действие они не попадут. */
function yardSyncToolbar(tc) {
  const tb = yardToolbarEl(tc);
  const { key } = yardCtxInfo(tc);
  const sel = yardSelSet(key);
  const ids = yardSelectableIds(tc);
  for (const id of [...sel]) if (!ids.includes(id)) sel.delete(id);
  tb.querySelector('[data-yard-selected]').textContent = `Выбрано: ${sel.size}`;
  const all = tb.querySelector('[data-yard-selectall]');
  all.disabled = ids.length === 0;
  all.checked = ids.length > 0 && sel.size === ids.length;
  all.indeterminate = sel.size > 0 && sel.size < ids.length;
  tb.querySelectorAll('[data-yard-act]').forEach((b) => { b.disabled = sel.size === 0; });
}
function yardWireRowChecks(container, tc) {
  const { key } = yardCtxInfo(tc);
  container.querySelectorAll('input[data-yard-row]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const sel = yardSelSet(key);
      if (cb.checked) sel.add(cb.dataset.yardRow); else sel.delete(cb.dataset.yardRow);
      yardSyncToolbar(tc);
    });
  });
}
function yardRender(tc) {
  if (tc === 'live:shops') renderYardShopsTable();
  else if (tc === 'live:items') renderYardShelves();
  else if (tc === 'live:orders') renderYardOrdersTable();
  else if (tc === 'apps') renderYardApplicationsTable();
  else renderYardArchive();
}

function wireYardToolbars() {
  document.querySelectorAll('[data-yard-toolbar]').forEach((tb) => {
    const tc = tb.dataset.yardToolbar;
    tb.querySelector('[data-yard-search]').addEventListener('input', () => yardRender(tc));
    tb.querySelector('[data-yard-selectall]').addEventListener('change', (e) => {
      const { key } = yardCtxInfo(tc);
      yardSelection[key] = e.target.checked ? new Set(yardSelectableIds(tc)) : new Set();
      yardRender(tc);
    });
    tb.querySelectorAll('[data-yard-act]').forEach((btn) => {
      btn.addEventListener('click', () => runYardBulk(tc, btn.dataset.yardAct));
    });
  });
  document.getElementById('yardAppsSubTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#yardAppsSubTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    yardAppsSection = btn.dataset.yardapps;
    yardToolbarEl('apps').querySelector('[data-yard-search]').value = '';
    renderYardApplicationsTable();
  });
  document.getElementById('yardArchiveSubTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#yardArchiveSubTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    yardArchiveKind = btn.dataset.yardarchive;
    yardToolbarEl('archive').querySelector('[data-yard-search]').value = '';
    renderYardArchive();
  });
  document.getElementById('yardShopCardClose').addEventListener('click', () => {
    document.getElementById('yardShopCardOverlay').hidden = true;
  });
  document.getElementById('yardShopCardSave').addEventListener('click', saveYardShopCard);
}

/** «В архив» / «Вернуть» / «Удалить» — только для отмеченных. Удаление стирает записи на сервере. */
async function runYardBulk(tc, act) {
  const { mode, kind, key } = yardCtxInfo(tc);
  const ids = [...yardSelSet(key)];
  if (!ids.length) return; // без галочки ничего не трогаем
  try {
    if (mode === 'apps') {
      if (act !== 'delete') return;
      if (!window.confirm(`Удалить ${ids.length}?`)) return;
      await api('/yard-admin/applications/delete', { method: 'POST', body: JSON.stringify({ ids }) });
      yardSelSet(key).clear();
      await loadYardApplications();
      return;
    }
    if (act === 'delete') {
      if (!window.confirm(`Удалить ${ids.length}?`)) return;
      const body = kind === 'items' ? { shopIds: ids, archived: mode === 'archive' } : { ids };
      await api(`/yard-admin/${kind}/delete`, { method: 'POST', body: JSON.stringify(body) });
    } else {
      const archived = act === 'archive';
      const body = kind === 'items' ? { shopIds: ids, archived } : { ids, archived };
      await api(`/yard-admin/${kind}/archive`, { method: 'POST', body: JSON.stringify(body) });
    }
    yardSelSet(key).clear();
    await Promise.all([loadYardShops(), loadYardItems(), loadYardOrders(), loadYardTurnover()]);
  } catch (err) {
    alert('Не удалось выполнить действие: ' + err.message);
  }
}

// ---- Магазины ----
async function loadYardShops() {
  const [live, archived] = await Promise.all([api('/yard-admin/shops'), api('/yard-admin/shops?archived=true')]);
  yardShopsCache = live;
  yardShopsArchiveCache = archived;
  renderYardShopsTable();
  renderYardShelves();
  renderYardArchive();
}

function renderYardShopsTable() {
  const tbody = document.querySelector('#yardShopsTable tbody');
  const rows = yardRows('live:shops');
  const sel = yardSelSet('live:shops');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:var(--text-faint)">${yardShopsCache.length ? 'Ничего не найдено' : 'Магазинов двора ещё нет'}</td></tr>`;
    yardSyncToolbar('live:shops');
    return;
  }
  tbody.innerHTML = rows.map((s) => {
    const isLive = s.active && s.paidUntil && new Date(s.paidUntil) > new Date();
    const paidUntilLabel = s.paidUntil ? fmtOrderDateTime(s.paidUntil) : '—';
    const pinLabel = `${s.lat.toFixed(4)}, ${s.lng.toFixed(4)}`;
    return `
      <tr>
        <td><input type="checkbox" data-yard-row="${mmEsc(s.id)}" ${sel.has(s.id) ? 'checked' : ''} /></td>
        <td class="name-cell"><button class="link-btn" data-yard-open="${mmEsc(s.id)}" title="Открыть и поправить название">${mmEsc(s.name)}</button></td>
        <td>${mmEsc(s.phone)}</td>
        <td style="font-size:11px">${pinLabel}</td>
        <td>${paidUntilLabel}</td>
        <td>${isLive ? '<span style="color:var(--accent)">● Видим покупателям</span>' : '<span style="color:var(--loss)">● Не виден (нет подписки)</span>'}</td>
        <td style="white-space:nowrap">
          <button class="link-btn" data-yard-extend="${mmEsc(s.id)}" style="color:var(--accent)">+1 мес</button>
          <button class="link-btn" data-yard-toggle-active="${mmEsc(s.id)}" data-yard-active="${s.active}">${s.active ? 'Выключить' : 'Включить'}</button>
        </td>
      </tr>
    `;
  }).join('');

  yardWireRowChecks(tbody, 'live:shops');
  tbody.querySelectorAll('button[data-yard-open]').forEach((btn) => {
    btn.addEventListener('click', () => openYardShopCard(btn.dataset.yardOpen));
  });
  tbody.querySelectorAll('button[data-yard-extend]').forEach((btn) => {
    btn.addEventListener('click', () => runYardExtendSubscription(btn.dataset.yardExtend));
  });
  tbody.querySelectorAll('button[data-yard-toggle-active]').forEach((btn) => {
    btn.addEventListener('click', () => runYardToggleActive(btn.dataset.yardToggleActive, btn.dataset.yardActive !== 'true'));
  });
  yardSyncToolbar('live:shops');
}

async function runYardExtendSubscription(shopId) {
  try {
    await api(`/yard-admin/shops/${shopId}/subscription`, { method: 'POST', body: JSON.stringify({ months: 1 }) });
    await loadYardShops();
  } catch (err) {
    alert('Не удалось продлить подписку: ' + err.message);
  }
}

async function runYardToggleActive(shopId, nextActive) {
  try {
    await api(`/yard-admin/shops/${shopId}/active`, { method: 'POST', body: JSON.stringify({ active: nextActive }) });
    await loadYardShops();
  } catch (err) {
    alert('Не удалось изменить статус магазина: ' + err.message);
  }
}

// ---- Карточка магазина: открыть, поправить название, сохранить ----
let yardShopCardId = null;

function openYardShopCard(id) {
  const shop = [...yardShopsCache, ...yardShopsArchiveCache].find((s) => s.id === id);
  if (!shop) return;
  yardShopCardId = id;
  document.getElementById('yardShopCardName').value = shop.name;
  document.getElementById('yardShopCardInfo').innerHTML =
    `Телефон: ${mmEsc(shop.phone)} · Булавка: ${shop.lat.toFixed(4)}, ${shop.lng.toFixed(4)} · Подписка до: ${shop.paidUntil ? fmtOrderDateTime(shop.paidUntil) : '—'}`;
  document.getElementById('yardShopCardStatus').textContent = '';
  document.getElementById('yardShopCardOverlay').hidden = false;
}

async function saveYardShopCard() {
  const statusEl = document.getElementById('yardShopCardStatus');
  const name = document.getElementById('yardShopCardName').value.trim();
  if (!yardShopCardId) return;
  if (!name) {
    statusEl.style.color = 'var(--loss)';
    statusEl.textContent = 'Название не может быть пустым.';
    return;
  }
  const btn = document.getElementById('yardShopCardSave');
  btn.disabled = true;
  statusEl.style.color = '';
  statusEl.textContent = 'Сохраняю…';
  try {
    await api(`/yard-admin/shops/${yardShopCardId}/rename`, { method: 'POST', body: JSON.stringify({ name }) });
    document.getElementById('yardShopCardOverlay').hidden = true;
    // Название магазина показывается ещё и в полках и заказах — перечитываем их тоже.
    await Promise.all([loadYardShops(), loadYardItems(), loadYardOrders()]);
  } catch (err) {
    statusEl.style.color = 'var(--loss)';
    statusEl.textContent = 'Ошибка: ' + err.message;
  } finally {
    btn.disabled = false;
  }
}

// ---- Полки ----
// Строка = полка магазина (не отдельный товар). Сгруппированы по магазину:
// сверху название, мелко «N товаров · остаток K», кнопка «Показать всё» у
// каждого магазина раскрывает только его товары. Данные те же:
// GET /yard-admin/items (живые и ?archived=true) + список магазинов.
let yardExpandedShelves = new Set();        // раскрытые полки общего списка
let yardExpandedShelvesArchive = new Set(); // раскрытые полки в архиве

async function loadYardItems() {
  const [live, archived] = await Promise.all([api('/yard-admin/items'), api('/yard-admin/items?archived=true')]);
  yardItemsCache = live;
  yardItemsArchiveCache = archived;
  renderYardShelves();
  renderYardArchive();
}

/** 1 товар, 2 товара, 5 товаров. */
function yardPlural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/**
 * Группы «магазин -> его товары».
 * live: живые магазины (пустой магазин тоже в списке); полка, целиком ушедшая в архив, из общего списка пропадает.
 * archive: только магазины, у которых есть архивные товары.
 */
function yardShelfGroups(mode) {
  if (mode === 'archive') {
    const byShop = new Map();
    for (const item of yardItemsArchiveCache) {
      if (!byShop.has(item.shopId)) byShop.set(item.shopId, { id: item.shopId, name: item.shop?.name ?? '—', items: [] });
      byShop.get(item.shopId).items.push(item);
    }
    return Array.from(byShop.values());
  }
  const archivedShopIds = new Set(yardItemsArchiveCache.map((i) => i.shopId));
  const byShop = new Map();
  for (const shop of yardShopsCache) byShop.set(shop.id, { id: shop.id, name: shop.name, items: [] });
  for (const item of yardItemsCache) {
    if (!byShop.has(item.shopId)) {
      byShop.set(item.shopId, { id: item.shopId, name: item.shop?.name ?? '—', items: [] });
    }
    byShop.get(item.shopId).items.push(item);
  }
  return Array.from(byShop.values()).filter((g) => g.items.length > 0 || !archivedShopIds.has(g.id));
}

function yardShelfSummary(group) {
  if (!group.items.length) return 'Полка пуста';
  const stock = group.items.reduce((sum, i) => sum + (Number(i.stock) || 0), 0);
  const n = group.items.length;
  return `${n} ${yardPlural(n, 'товар', 'товара', 'товаров')} · остаток ${stock}`;
}

/** Карточки полок (общий список и архив). tc — контекст для галочек, expanded — набор раскрытых. */
function renderYardShelvesInto(list, tc, groups, expanded, emptyText) {
  const sel = yardSelSet(yardCtxInfo(tc).key);
  if (!groups.length) {
    list.innerHTML = `<p class="panel__hint" style="margin:0">${emptyText}</p>`;
    yardSyncToolbar(tc);
    return;
  }
  list.innerHTML = groups.map((g) => {
    const hasItems = g.items.length > 0;
    // У пустого магазина раскрывать и архивировать нечего: «Полка пуста» под названием, кнопки нет, галочка выключена.
    const open = hasItems && expanded.has(g.id);
    const body = !open ? '' : `
      <div class="table-wrap" style="margin-top:8px">
        <table class="table">
          <thead><tr><th>Фото</th><th>Товар</th><th>Категория</th><th class="num">Цена</th><th class="num">Остаток</th><th>Статус</th></tr></thead>
          <tbody>
            ${g.items.map((i) => `
              <tr>
                <td>${i.photo ? `<img src="${mmEsc(i.photo)}" alt="" style="width:40px;height:40px;object-fit:cover;border-radius:6px" onerror="this.style.visibility='hidden'" />` : '<span style="color:var(--text-faint)">—</span>'}</td>
                <td class="name-cell">${mmEsc(i.name)}</td>
                <td>${i.category ? mmEsc(i.category) : '<span style="color:var(--text-faint)">—</span>'}</td>
                <td class="num">${fmtMoney(i.price)}</td>
                <td class="num">${i.stock}</td>
                <td>${i.active ? '<span style="color:var(--accent)">● Активен</span>' : '<span style="color:var(--text-faint)">● Скрыт</span>'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>`;
    return `
      <div class="yard-shelf" data-yard-shelf="${mmEsc(g.id)}" style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:8px">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
          <input type="checkbox" data-yard-row="${mmEsc(g.id)}" ${sel.has(g.id) ? 'checked' : ''} ${hasItems ? '' : 'disabled title="На пустой полке нечего архивировать или удалять"'} />
          <div data-yard-shelf-toggle="${mmEsc(g.id)}" role="button" tabindex="0" aria-expanded="${open}" style="cursor:pointer;flex:1;min-width:0">
            <div style="font-weight:600">${mmEsc(g.name)}</div>
            <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">${yardShelfSummary(g)}</div>
          </div>
          ${hasItems ? `<button class="btn btn--ghost" data-yard-shelf-btn="${mmEsc(g.id)}">${open ? 'Свернуть' : 'Показать всё'}</button>` : ''}
        </div>
        ${body}
      </div>
    `;
  }).join('');

  const toggle = (id) => {
    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
    yardRender(tc);
  };
  // Кнопка «Показать всё» — раскрывает/сворачивает только товары СВОЕГО магазина.
  list.querySelectorAll('[data-yard-shelf-btn]').forEach((el) => {
    el.addEventListener('click', () => toggle(el.dataset.yardShelfBtn));
  });
  // Тап по названию/подписи работает так же, как кнопка; у пустого магазина тап ничего не делает.
  list.querySelectorAll('[data-yard-shelf-toggle]').forEach((el) => {
    const id = el.dataset.yardShelfToggle;
    const group = groups.find((g) => g.id === id);
    if (!group || !group.items.length) return;
    el.addEventListener('click', () => toggle(id));
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(id); }
    });
  });
  yardWireRowChecks(list, tc);
  yardSyncToolbar(tc);
}

function renderYardShelves() {
  const groups = yardRows('live:items');
  // Раскрытыми остаются только существующие магазины (на случай, если магазин пропал).
  const known = new Set(groups.map((g) => g.id));
  yardExpandedShelves = new Set([...yardExpandedShelves].filter((id) => known.has(id)));
  renderYardShelvesInto(
    document.getElementById('yardShelvesList'), 'live:items', groups, yardExpandedShelves,
    yardShopsCache.length ? 'Ничего не найдено' : 'Магазинов двора ещё нет',
  );
}

// ---- Заказы ----
async function loadYardTurnover() {
  try {
    const t = await api('/yard-admin/turnover');
    document.getElementById('yardTurnoverSummary').innerHTML =
      `<span class="panel__hint" style="margin:0">Оборот двора: <b>${fmtMoney(t.turnover)}</b> (${t.orderCount} заказов, комиссия 0 — отдельно от юнит-экономики APP)</span>`;
  } catch {
    document.getElementById('yardTurnoverSummary').innerHTML = '';
  }
}

async function loadYardOrders() {
  const [live, archived] = await Promise.all([api('/yard-admin/orders'), api('/yard-admin/orders?archived=true')]);
  yardOrdersCache = live;
  yardOrdersArchiveCache = archived;
  renderYardOrdersTable();
  renderYardArchive();
}

function renderYardOrdersTable() {
  const tbody = document.querySelector('#yardOrdersTable tbody');
  const rows = yardRows('live:orders');
  const sel = yardSelSet('live:orders');
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="9" style="color:var(--text-faint)">${yardOrdersCache.length ? 'Ничего не найдено' : 'Заказов двора ещё нет'}</td></tr>`;
    yardSyncToolbar('live:orders');
    return;
  }
  tbody.innerHTML = rows.map((o) => {
    const statusLabel = YARD_STATUS_LABELS[o.status] ?? o.status;
    let actionsHtml = '';
    if (o.status === 'waiting_payment') {
      actionsHtml = `
        <button class="link-btn" data-yard-pay="${o.id}" data-yard-pay-ok="true" style="color:var(--accent)">Оплата есть</button>
        <button class="link-btn" data-yard-pay="${o.id}" data-yard-pay-ok="false" style="color:var(--loss)">Оплаты нет</button>
      `;
    } else if (o.status === 'paid') {
      actionsHtml = `<button class="link-btn" data-yard-accept="${o.id}" style="color:var(--accent)">Принял</button>`;
    } else if (o.status === 'accepted' || o.status === 'at_door') {
      actionsHtml = `
        <button class="link-btn" data-yard-close="${o.id}" data-yard-close-status="done" style="color:var(--accent)">Выдан</button>
        <button class="link-btn" data-yard-close="${o.id}" data-yard-close-status="not_picked">Не забрали</button>
        <button class="link-btn" data-yard-close="${o.id}" data-yard-close-status="out_of_stock" style="color:var(--loss)">Нет в наличии</button>
      `;
    }
    return `
      <tr>
        <td><input type="checkbox" data-yard-row="${mmEsc(o.id)}" ${sel.has(o.id) ? 'checked' : ''} /></td>
        <td style="font-size:11px">${mmEsc(o.publicId)}</td>
        <td>${fmtOrderDateTime(o.createdAt)}</td>
        <td class="name-cell">${mmEsc(o.shop?.name ?? '—')}</td>
        <td>${mmEsc(o.buyerName)}</td>
        <td class="num">${fmtMoney(o.total)}</td>
        <td>${mmEsc(statusLabel)}</td>
        <td>${o.receiptUrl ? `<a href="${o.receiptUrl}" target="_blank" rel="noopener">Скрин</a>` : '—'}</td>
        <td style="white-space:nowrap">${actionsHtml}</td>
      </tr>
    `;
  }).join('');

  yardWireRowChecks(tbody, 'live:orders');
  tbody.querySelectorAll('button[data-yard-pay]').forEach((btn) => {
    btn.addEventListener('click', () => runYardOrderPayment(btn.dataset.yardPay, btn.dataset.yardPayOk === 'true'));
  });
  tbody.querySelectorAll('button[data-yard-accept]').forEach((btn) => {
    btn.addEventListener('click', () => runYardOrderAccept(btn.dataset.yardAccept));
  });
  tbody.querySelectorAll('button[data-yard-close]').forEach((btn) => {
    btn.addEventListener('click', () => runYardOrderClose(btn.dataset.yardClose, btn.dataset.yardCloseStatus));
  });
  yardSyncToolbar('live:orders');
}

async function runYardOrderPayment(orderId, ok) {
  try {
    await api(`/yard-admin/orders/${orderId}/payment`, { method: 'POST', body: JSON.stringify({ ok }) });
    await Promise.all([loadYardOrders(), loadYardItems(), loadYardTurnover()]);
  } catch (err) {
    alert('Не удалось отметить оплату: ' + err.message);
  }
}

async function runYardOrderAccept(orderId) {
  try {
    await api(`/yard-admin/orders/${orderId}/accept`, { method: 'POST' });
    await loadYardOrders();
  } catch (err) {
    alert('Не удалось принять заказ: ' + err.message);
  }
}

async function runYardOrderClose(orderId, status) {
  try {
    await api(`/yard-admin/orders/${orderId}/close`, { method: 'POST', body: JSON.stringify({ status }) });
    await Promise.all([loadYardOrders(), loadYardItems()]);
  } catch (err) {
    alert('Не удалось закрыть заказ: ' + err.message);
  }
}

// ---- Архив (вкладка справа): магазины / полки / заказы, которые убрали из общих списков ----
function renderYardArchive() {
  const list = document.getElementById('yardArchiveList');
  const rows = yardRows('archive');
  const sel = yardSelSet(yardCtxInfo('archive').key);
  const kind = yardArchiveKind;

  if (kind === 'items') {
    renderYardShelvesInto(list, 'archive', rows, yardExpandedShelvesArchive, 'В архиве полок пусто');
    return;
  }
  if (!rows.length) {
    const total = kind === 'shops' ? yardShopsArchiveCache.length : yardOrdersArchiveCache.length;
    list.innerHTML = `<p class="panel__hint" style="margin:0">${total ? 'Ничего не найдено' : (kind === 'shops' ? 'В архиве магазинов пусто' : 'В архиве заказов пусто')}</p>`;
    yardSyncToolbar('archive');
    return;
  }
  if (kind === 'shops') {
    list.innerHTML = `
      <div class="table-wrap"><table class="table">
        <thead><tr><th style="width:28px"></th><th>Название</th><th>Телефон</th><th>Булавка</th><th>Подписка до</th></tr></thead>
        <tbody>${rows.map((s) => `
          <tr>
            <td><input type="checkbox" data-yard-row="${mmEsc(s.id)}" ${sel.has(s.id) ? 'checked' : ''} /></td>
            <td class="name-cell">${mmEsc(s.name)}</td>
            <td>${mmEsc(s.phone)}</td>
            <td style="font-size:11px">${s.lat.toFixed(4)}, ${s.lng.toFixed(4)}</td>
            <td>${s.paidUntil ? fmtOrderDateTime(s.paidUntil) : '—'}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>`;
  } else {
    list.innerHTML = `
      <div class="table-wrap"><table class="table">
        <thead><tr><th style="width:28px"></th><th>№</th><th>Дата</th><th>Магазин</th><th>Покупатель</th><th class="num">Сумма</th><th>Статус</th><th>Чек</th></tr></thead>
        <tbody>${rows.map((o) => `
          <tr>
            <td><input type="checkbox" data-yard-row="${mmEsc(o.id)}" ${sel.has(o.id) ? 'checked' : ''} /></td>
            <td style="font-size:11px">${mmEsc(o.publicId)}</td>
            <td>${fmtOrderDateTime(o.createdAt)}</td>
            <td class="name-cell">${mmEsc(o.shop?.name ?? '—')}</td>
            <td>${mmEsc(o.buyerName)}</td>
            <td class="num">${fmtMoney(o.total)}</td>
            <td>${mmEsc(YARD_STATUS_LABELS[o.status] ?? o.status)}</td>
            <td>${o.receiptUrl ? `<a href="${o.receiptUrl}" target="_blank" rel="noopener">Скрин</a>` : '—'}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>`;
  }
  yardWireRowChecks(list, 'archive');
  yardSyncToolbar('archive');
}

// =====================================================================
// Оптовики раздела «Товары» (Kaspi / Ozon / WB): у каждого оптовика своя
// полка товаров. Данные те же, что у общей таблицы (allProductsCache и
// productsForecastCache — комиссия, логистика, налог, прибыль считаются
// там же и здесь НЕ пересчитываются), фильтр площадки сверху действует и
// на полки. Привязка «товар -> оптовик» — отдельная таблица на сервере
// (/api/wholesalers): товар без привязки лежит на «Без оптовика» — так
// новый товар из синхронизации попадает туда сам. Прежняя таблица
// каталога осталась во вкладке «Общая таблица».
// =====================================================================
const wholesalersState = { loaded: false, error: null, wholesalers: [], assignments: {} };
const wsOpenShelves = new Set();     // ключи раскрытых полок: 'none' или id оптовика
const wsSelectedShelves = new Set(); // id оптовиков, отмеченных для ZIP накладных
const wsRowLimits = new Map();
const wsPicked = new Set(); // отмеченные товары полок: `${productId}|${площадка}` — для массового переноса       // `${полка}|${площадка}` -> сколько строк показано
const WS_ROWS_STEP = 100;
let wsWired = false;

/** Поиск по полкам: все слова запроса должны встречаться в названии или артикулах (без регистра, ё = е). */
const shelfNorm = (v) => String(v ?? '').toLowerCase().replace(/ё/g, 'е');
function shelfMatcher(query) {
  const words = shelfNorm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  return (...fields) => {
    const hay = shelfNorm(fields.filter(Boolean).join(' '));
    return words.every((w) => hay.includes(w));
  };
}
let wsQuery = '';

const wsEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function wsPlural(n, one, few, many) {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

function wsSetStatus(text, kind) {
  const el = document.getElementById('wholesalerStatus');
  if (!el) return;
  el.style.color = kind === 'error' ? 'var(--loss)' : kind === 'warn' ? 'var(--warn)' : 'var(--text-muted)';
  el.textContent = text || '';
}

let wsSearchWired = false;
function wsWireSearch() {
  if (wsSearchWired) return;
  const inp = document.getElementById('wsSearch');
  if (!inp) return;
  wsSearchWired = true;
  let t = null;
  inp.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => { wsQuery = inp.value; renderWholesalerShelves(); }, 200);
  });
}

async function loadWholesalers() {
  wsWireSearch();
  try {
    const data = await api('/wholesalers');
    wholesalersState.wholesalers = data.wholesalers;
    wholesalersState.assignments = data.assignments;
    wholesalersState.error = null;
    wholesalersState.loaded = true;
  } catch (err) {
    // Не молчим: ошибка видна прямо на месте полок, общая таблица при этом работает.
    wholesalersState.error = err.message || String(err);
    wholesalersState.loaded = false;
  }
  renderWholesalerShelves();
}

/** Товары под фильтрами страницы: вкладка «Активные/Сняты/Все» и площадка сверху — те же, что у общей таблицы. */
function wsVisibleProducts() {
  const filter = document.querySelector('#productStatusTabs button.is-active')?.dataset.filter || 'active';
  let products = allProductsCache;
  if (filter === 'active') products = products.filter((p) => p.active !== false);
  if (filter === 'inactive') products = products.filter((p) => p.active === false);
  if (state.marketplace) products = products.filter((p) => isLinkedToMarketplace(p, state.marketplace));
  const match = shelfMatcher(wsQuery);
  if (match) products = products.filter((p) => match(p.name, p.sku, p.kaspiSku, p.ozonOfferId, p.ozonSku, p.wbArticle, p.wbNmId, p.shopArticle));
  return products;
}

/** Полки: «Без оптовика» первой (туда падают новые товары), дальше оптовики в порядке добавления. */
/** «АСЛАН ТУШКЕЕВ (+7 705 356 1035)»; без телефона — только имя и фамилия, без скобок. */
function wsDisplayName(w) {
  const phone = String(w.phone || '').trim();
  return `${w.firstName} ${w.lastName}${phone ? ` (${phone})` : ''}`;
}

/** «Удалить выбранных»: стираются только оптовик и привязка; товары падают на «Без оптовика». */
async function wsDeleteSelected() {
  const ids = [...wsSelectedShelves];
  if (!ids.length) return;
  const text = ids.length === 1
    ? 'Удалить оптовика? Товары уйдут на полку Без оптовика'
    : `Удалить оптовиков: ${ids.length}? Товары уйдут на полку Без оптовика`;
  if (!confirm(text)) return;
  const btn = document.getElementById('wholesalerDeleteSelectedBtn');
  if (btn) btn.disabled = true;
  const failed = [];
  for (const id of ids) {
    try {
      await api(`/wholesalers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      wsSelectedShelves.delete(id);
      wsOpenShelves.delete(id);
      if (wsEditing && wsEditing.key === id) wsEditing = null;
    } catch (err) {
      // 404 — оптовика уже нет (удалён в другой вкладке): для нас это то же самое.
      if (/\b404\b/.test(String(err.message))) { wsSelectedShelves.delete(id); wsOpenShelves.delete(id); } else failed.push(err.message || String(err));
    }
  }
  await loadWholesalers();
  const done = ids.length - failed.length;
  wsSetStatus(failed.length
    ? `Удалено: ${done}. Не удалось: ${failed.length} — ${failed[0]}`
    : `Удалено оптовиков: ${done}. Их товары теперь на полке «Без оптовика».`, failed.length ? 'error' : undefined);
}

// Редактирование оптовика на месте («Переименовать»). Черновик хранится вне DOM,
// чтобы перерисовка полок (например, когда догрузились продажи) не стирала набранное.
let wsEditing = null; // { key, firstName, lastName, phone, error, saving }

function wsEditFormHtml(g) {
  const d = wsEditing;
  return `<form data-ws-edit-form="${wsEsc(g.key)}" class="inline-form" style="flex:1;min-width:220px;gap:6px;flex-wrap:wrap">
      <input data-ws-edit-field="firstName" placeholder="Имя" maxlength="60" value="${wsEsc(d.firstName)}" required />
      <input data-ws-edit-field="lastName" placeholder="Фамилия" maxlength="60" value="${wsEsc(d.lastName)}" required />
      <input data-ws-edit-field="phone" placeholder="Телефон (можно пустым)" maxlength="40" inputmode="tel" value="${wsEsc(d.phone)}" />
      <button class="btn btn--accent" type="submit" ${d.saving ? 'disabled' : ''}>Сохранить</button>
      <button class="btn btn--ghost" type="button" data-ws-edit-cancel="1">Отмена</button>
      <span data-ws-edit-error style="font-size:12px;color:var(--loss)">${wsEsc(d.error || '')}</span>
    </form>`;
}

async function wsSaveEdit() {
  const d = wsEditing;
  if (!d || d.saving) return;
  const firstName = d.firstName.trim();
  const lastName = d.lastName.trim();
  if (!firstName || !lastName) {
    d.error = 'Имя и фамилия не могут быть пустыми.';
    renderWholesalerShelves();
    return;
  }
  d.saving = true; d.error = '';
  renderWholesalerShelves();
  try {
    await api(`/wholesalers/${encodeURIComponent(d.key)}`, { method: 'PATCH', body: JSON.stringify({ firstName, lastName, phone: d.phone.trim() }) });
    wsEditing = null;
    await loadWholesalers();
    wsSetStatus(`Оптовик «${firstName} ${lastName}» сохранён.`);
  } catch (err) {
    d.saving = false;
    d.error = 'Ошибка: ' + (err.message || err);
    renderWholesalerShelves();
  }
}

function wsGroups() {
  const MPS = ['KASPI', 'OZON', 'WB'];
  const wMp = (w) => ([...MPS, 'TEEZ'].includes(w.marketplace) ? w.marketplace : 'KASPI');
  const sel = state.marketplace;
  const mps = sel ? [sel] : MPS.filter(mpEnabled);
  const groups = [];
  // «Без оптовика»: на одной площадке — одна полка 'none', на «Все вместе» — своя у каждой площадки.
  const noneBy = new Map();
  for (const mp of mps) {
    const g = { key: sel ? 'none' : `none:${mp}`, name: 'Без оптовика', wholesaler: null, mp, products: [] };
    groups.push(g);
    noneBy.set(mp, g);
  }
  const byId = new Map();
  for (const w of wholesalersState.wholesalers) {
    if (w.marketplace === 'APP') continue; // оптовики витрины My Market — в разделе My Market
    if (sel && wMp(w) !== sel) continue; // оптовик другой площадки здесь не показывается
    const g = { key: w.id, name: wsDisplayName(w), wholesaler: w, mp: wMp(w), products: [] };
    groups.push(g);
    byId.set(w.id, g);
  }
  let unlinkedGroup = null;
  for (const p of wsVisibleProducts()) {
    let placed = false;
    for (const mp of mps) {
      if (!isLinkedToMarketplace(p, mp)) continue; // товар чужой площадки на эту полку не кладём
      placed = true;
      const wid = wholesalersState.assignments[`${mp}:${p.id}`];
      const wg = wid ? byId.get(wid) : null;
      (wg && wg.mp === mp ? wg : noneBy.get(mp)).products.push(p);
    }
    if (!placed && !sel) {
      if (!unlinkedGroup) { unlinkedGroup = { key: 'none:NONE', name: 'Без оптовика · без площадки', wholesaler: null, mp: null, products: [] }; groups.push(unlinkedGroup); }
      unlinkedGroup.products.push(p);
    }
  }
  return groups;
}

function wsFirstImage(p) {
  for (const raw of [p.marketImages, p.images]) {
    try {
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr) && arr[0]) return arr[0];
    } catch { /* битый JSON — пробуем следующий источник */ }
  }
  return null;
}

function wsPhotoHtml(p) {
  const url = wsFirstImage(p);
  const initial = wsEsc((p.name || '?')[0].toUpperCase());
  const box = 'width:40px;height:40px;border-radius:6px;background:var(--bg);align-items:center;justify-content:center;color:var(--text-faint);font-weight:600';
  return url
    ? `<div style="position:relative;width:40px;height:40px"><img src="${wsEsc(url)}" alt="" style="width:40px;height:40px;object-fit:cover;border-radius:6px;display:block" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" /><div style="display:none;${box};position:absolute;top:0;left:0">${initial}</div></div>`
    : `<div style="display:flex;${box}">${initial}</div>`;
}

/** Числа — ровно те же поля прогноза и тот же вид, что у общей таблицы (см. renderForecastCells). */
function wsNumberCells(p, mp) {
  const fc = productsForecastCache.get(`${p.id}:${mp}`);
  const badge = (fc?.source === 'historical-average' || fc?.source === 'kaspi-tariff-default')
    ? ' <span style="color:var(--text-faint);font-size:10px">≈</span>' : '';
  const priceText = fc?.referencePrice != null ? fmtMoney(fc.referencePrice) : '—';
  // Ozon: цену можно поменять прямо здесь — она уйдёт на Ozon (окно «Цена на Ozon»).
  const price = mp === 'OZON' && p.ozonOfferId
    ? `<button class="link-btn" data-ozon-price="${wsEsc(p.id)}" title="Поменять цену на Ozon" style="white-space:nowrap">${priceText} <span style="color:var(--accent)">✎</span></button>`
    : priceText;
  const commission = fc?.estCommission != null
    ? `${fmtMoney(fc.estCommission)}${fc.estCommissionRate != null ? ` <span style="color:var(--text-faint);font-size:10px">(${fc.estCommissionRate}%)</span>` : ''}${badge}`
    : '—';
  const logistics = fc?.estLogistics != null ? fmtMoney(fc.estLogistics) + (mp === 'WB' ? '' : badge) : '—';
  const tax = fc?.estTax != null ? fmtMoney(fc.estTax) : '—';
  const profitCls = fc?.estPayout != null ? (fc.estPayout >= 0 ? 'pos' : 'neg') : '';
  const profit = fc?.estPayout != null ? fmtMoney(fc.estPayout) : '—';
  return `<td class="num">${price}</td><td class="num">${commission}</td><td class="num">${logistics}</td><td class="num">${tax}</td><td class="num ${profitCls}">${profit}</td>`;
}

function wsArticle(p, mp) {
  return mp === 'KASPI' ? p.kaspiSku : mp === 'OZON' ? p.ozonOfferId : mp === 'WB' ? p.wbArticle : mp === 'TEEZ' ? p.teezSku : null;
}

/** Таблица одной площадки внутри раскрытой полки (mp = null — товары без привязки к площадкам). */
function wsTableHtml(group, mp, products) {
  if (mp) {
    products = [...products].sort((a, b) => {
      const pa = productsForecastCache.get(`${a.id}:${mp}`)?.estPayout;
      const pb = productsForecastCache.get(`${b.id}:${mp}`)?.estPayout;
      if (pa == null && pb == null) return 0;
      if (pa == null) return 1;
      if (pb == null) return -1;
      return pa - pb; // как в общей таблице: убыточные наверх
    });
  }
  const limitKey = `${group.key}|${mp || 'none'}`;
  const limit = wsRowLimits.get(limitKey) || WS_ROWS_STEP;
  const shown = products.slice(0, limit);
  const rest = products.length - shown.length;
  const head = `${mp ? `<span class="dot dot--${mp.toLowerCase()}"></span> ${mpLabel(mp)}` : 'Без площадки'} · ${products.length}`;
  const rows = shown.map((p) => `
    <tr data-ws-row="${wsEsc(p.id)}">
      <td style="white-space:nowrap">${mp ? `<input type="checkbox" data-ws-pick="${wsEsc(p.id)}" data-ws-pick-shelf="${wsEsc(group.key)}" ${wsPicked.has(p.id + '|' + mp) ? 'checked' : ''} style="width:auto;margin-right:6px;vertical-align:middle" /><button class="link-btn" data-ws-move="${wsEsc(p.id)}" data-ws-shelf="${wsEsc(group.key)}" data-ws-move-mp="${mp}">Переместить</button>` : ''}</td>
      <td>${wsPhotoHtml(p)}</td>
      <td class="name-cell">${wsEsc(p.name)}</td>
      <td class="name-cell">${wsEsc(p.sku)}</td>
      <td class="name-cell" style="font-size:11px">${wsEsc(mp ? (wsArticle(p, mp) ?? '—') : '—')}</td>
      <td class="num"><input class="cost-input" type="number" min="0" step="1" value="${Number(p.costPrice) || 0}" data-ws-cost="${wsEsc(p.id)}" title="Себестоимость за 1 шт — впишите и нажмите Enter, прибыль пересчитается" style="width:90px;text-align:right" /></td>
      ${mp ? wsNumberCells(p, mp) : '<td class="num">—</td>'.repeat(5)}
      <td>${mp ? `<button class="link-btn" data-ws-pdf="${wsEsc(p.id)}" data-ws-mp="${mp}" title="Накладная PDF на последний заказ этого товара на ${mpLabel(mp)}">Накладная</button>` : ''}</td>
    </tr>`).join('');
  const pickedHere = mp ? products.filter((p) => wsPicked.has(p.id + '|' + mp)).length : 0;
  const allPicked = mp && products.length > 0 && pickedHere === products.length;
  const bulkBar = mp ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0;font-size:12.5px">
      <span style="color:var(--text-muted)">Выбрано товаров: ${pickedHere}</span>
      <span>Переместить выбранных к:</span>
      <select data-ws-bulk-target="${wsEsc(group.key)}" class="cost-input" style="max-width:260px">
        <option value="">— выберите оптовика —</option>
        ${group.wholesaler ? '<option value="__none__">Без оптовика</option>' : ''}
        ${wholesalersState.wholesalers.filter((w) => (w.marketplace || 'KASPI') === mp && w.id !== group.key).map((w) => `<option value="${wsEsc(w.id)}">${wsEsc(wsDisplayName(w))}</option>`).join('')}
      </select>
      <button class="btn btn--accent" data-ws-bulk-move="${wsEsc(group.key)}" data-ws-bulk-mp="${mp}" ${pickedHere ? '' : 'disabled'}>Переместить</button>
      ${mp === 'OZON' ? `<button class="btn btn--ghost" data-ws-bulk-price="${wsEsc(group.key)}" ${pickedHere ? '' : 'disabled'} title="Поменять цену, зачёркнутую и минимальную для акций сразу у всех выбранных">₸ Цены на Ozon выбранным</button>` : ''}
    </div>` : '';
  return `
    <div style="margin:10px 0 4px;font-weight:600;font-size:12.5px">${head}</div>
    ${bulkBar}
    <div class="table-wrap">
      <table class="table">
        <thead><tr><th style="white-space:nowrap">${mp ? `<input type="checkbox" data-ws-pick-all="${wsEsc(group.key)}" data-ws-pick-mp="${mp}" ${allPicked ? 'checked' : ''} style="width:auto" title="Выбрать все товары полки" /> все` : ''}</th><th>Фото</th><th>Название</th><th>SKU</th><th>Артикул</th><th class="num">Себестоимость</th><th class="num">Цена</th><th class="num">Комиссия</th><th class="num">Логистика</th><th class="num">Налог</th><th class="num">Прибыль</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${rest > 0 ? `<div style="margin-top:6px"><button class="btn btn--ghost" data-ws-more="${wsEsc(limitKey)}">Показать ещё (осталось ${rest})</button></div>` : ''}`;
}

/** Содержимое раскрытой полки: у каждой полки своя площадка, одна таблица. */
function wsShelfBody(group) {
  return wsTableHtml(group, group.mp, group.products);
}

// ---- Продажи оптовика (маленький экран справа у открытой полки) ----
// Берём ГОТОВЫЕ цифры из того же /analytics/by-product, что кормит «Финансы» и
// «Популярные товары»: за период и площадку, выбранные сверху. Комиссия,
// логистика, налог заново НЕ считаются. В сумму идут только товары этой полки
// (сопоставление по SKU), чужие продажи не входят.
const wsStats = { key: null, rows: null, loading: false, error: null };

/** Площадки, по которым грузим цифры: выбранная сверху или все три (по отдельности, чтобы ничего не посчитать дважды). */
function wsMpList() {
  return state.marketplace ? [state.marketplace] : ['KASPI', 'OZON', 'WB'].filter(mpEnabled);
}

/** rows приходят как { KASPI: [...], OZON: [...], WB: [...] }. */
function wsFetchRowsByMp(from, to) {
  const mps = wsMpList();
  return Promise.all(mps.map((mp) => api(`/analytics/by-product?${qs({ from, to, marketplace: mp })}`)))
    .then((all) => Object.fromEntries(mps.map((mp, i) => [mp, Array.isArray(all[i]) ? all[i] : []])));
}

function wsStatsKey() {
  return `${state.from || ''}|${state.to || ''}|${state.marketplace || ''}`;
}

function wsEnsureStats() {
  const key = wsStatsKey();
  if (wsStats.key === key && (wsStats.loading || wsStats.rows || wsStats.error)) return;
  Object.assign(wsStats, { key, rows: null, loading: true, error: null });
  wsFetchRowsByMp(state.from, state.to)
    .then((rows) => { if (wsStats.key === key) { wsStats.rows = rows; wsStats.loading = false; } })
    .catch((err) => { if (wsStats.key === key) { wsStats.error = err.message || String(err); wsStats.loading = false; } })
    .finally(() => { if (wsStats.key === key) renderWholesalerShelves(); });
}

/** Суммы по товарам одной полки (строки её площадки). cogs = себестоимость проданного = сколько причитается оптовику. */
function wsShelfTotals(group, rows) {
  const list = ((rows || wsStats.rows || {})[group.mp]) || [];
  const bySku = new Map(list.map((r) => [r.sku, r]));
  const t = { quantity: 0, revenue: 0, cogs: 0, profit: 0 };
  for (const p of group.products) {
    const r = bySku.get(p.sku);
    if (!r) continue;
    t.quantity += r.quantity || 0;
    t.revenue += r.revenue || 0;
    t.cogs += r.cogs || 0;
    t.profit += r.netProfit || 0;
  }
  return t;
}

// ---- Красное «+N» у подписи полки: продано СЕГОДНЯ ----
// Считается только за сегодняшний календарный день по Алматы (UTC+5) и от
// периода сверху (7/30/90 дней) не зависит; площадка сверху действует. Это те же
// готовые цифры /analytics/by-product, но с from = to = сегодня. В 00:00 по
// Алматы день меняется — старое число пропадает, счёт идёт с нуля. Экран
// «Продано, шт» справа остаётся за выбранный период (wsStats выше).
const wsToday = { key: null, rows: null, error: null, loading: false };

/** Сегодняшняя дата по Алматы, «ГГГГ-ММ-ДД». */
function wsAlmatyToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function wsTodayKey() {
  return `${wsAlmatyToday()}|${state.marketplace || ''}`;
}

/** Загрузка за сегодня. Новый день или другая площадка — старое число сразу сбрасывается; обычный опрос меняет данные без мигания. */
function wsEnsureToday(force) {
  const key = wsTodayKey();
  const changed = wsToday.key !== key;
  if (!changed && !force && (wsToday.loading || wsToday.rows || wsToday.error)) return;
  if (wsToday.loading && !changed) return;
  if (changed) Object.assign(wsToday, { key, rows: null, error: null });
  wsToday.loading = true;
  const day = key.split('|')[0];
  wsFetchRowsByMp(day, day)
    .then((rows) => {
      if (wsToday.key !== key) return;
      wsToday.rows = rows;
      wsToday.error = null;
    })
    .catch((err) => { if (wsToday.key === key && !wsToday.rows) wsToday.error = err.message || String(err); })
    .finally(() => {
      if (wsToday.key === key) wsToday.loading = false;
      // Пока человек правит имя оптовика, перерисовку не делаем (не сбить ввод): цифры подтянутся при закрытии формы.
      if (wsToday.key === key && !wsEditing) renderWholesalerShelves();
    });
}

/** Раз в минуту: смена дня по Алматы (в 00:00 число пропадает) и подтягивание новых продаж. */
function wsTodayTick() {
  if (document.hidden) return;
  const list = document.getElementById('wholesalerShelvesList');
  const view = document.getElementById('productsShelvesView');
  if (!list || !view || view.hidden || !wholesalersState.loaded) return;
  if (wsToday.key !== wsTodayKey()) {
    Object.assign(wsToday, { key: wsTodayKey(), rows: null, error: null, loading: false });
    if (!wsEditing) renderWholesalerShelves(); // старое число пропало сразу
  }
  wsEnsureToday(true);
}

function wsSoldBadge(group) {
  if (!wsToday.rows) return '';
  const q = wsShelfTotals(group, wsToday.rows).quantity;
  return q > 0 ? ` <span class="ws-sold" style="color:var(--loss);font-weight:600;margin-left:6px" title="Продано сегодня">+${fmt.format(q)}</span>` : '';
}

// ---- Ozon: выплаты по полке оптовика ----
// Для полок Ozon справа вместо краткой сводки — расчёт по выплатам Ozon: сколько Ozon начислил
// к выплате за выбранный период выплат (1–15 / 16–конец месяца), сколько отдать оптовику
// (оптовые цены = себестоимость), налог и чистая прибыль; что ещё ожидается; периоды выплат.
const wsPayout = { period: null, cache: new Map() }; // period: 'ГГГГ-ММ-ДД|ГГГГ-ММ-ДД' или 'top' (период сверху)

/** Периоды выплат Ozon (по Алматы): текущий и 5 предыдущих полумесяцев. */
function wsPayoutPeriods() {
  const out = [];
  const [y0, m0, d0] = wsAlmatyToday().split('-').map(Number);
  let y = y0, m = m0, half = d0 <= 15 ? 1 : 2;
  const months = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  for (let i = 0; i < 6; i++) {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const mm = String(m).padStart(2, '0');
    const from = `${y}-${mm}-${half === 1 ? '01' : '16'}`;
    const to = `${y}-${mm}-${half === 1 ? '15' : String(last)}`;
    out.push({ value: `${from}|${to}`, label: `${half === 1 ? '1–15' : `16–${last}`} ${months[m - 1]}${i === 0 ? ' (текущий)' : ''}` });
    if (half === 2) half = 1; else { half = 2; m -= 1; if (m === 0) { m = 12; y -= 1; } }
  }
  return out;
}

function wsPayoutRange() {
  if (!wsPayout.period) wsPayout.period = wsPayoutPeriods()[1].value; // по умолчанию — прошлый (закрытый) период
  if (wsPayout.period === 'top') return { from: state.from, to: state.to };
  const [from, to] = wsPayout.period.split('|');
  return { from, to };
}

// Календарь периода: стрелками листаем месяцы, клик по дню — начало, второй клик — конец,
// дни между ними подсвечиваются синим. Быстрые кнопки: 1–15, 16–конец, весь месяц.
const WS_MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const wsCal = { openKey: null, y: null, m: null, pickStart: null }; // календарь открыт только у одной полки

function wsIso(y, m, d) { return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }

function wsPayoutCalendarHtml(groupKey) {
  const isOpen = wsCal.openKey === groupKey;
  const { from, to } = wsPayoutRange();
  if (wsCal.y == null) { const [y, m] = (from || wsAlmatyToday()).split('-').map(Number); wsCal.y = y; wsCal.m = m; }
  const fmtD = (iso) => { const [y, m, d] = String(iso || '').split('-'); return d ? `${d}.${m}.${y}` : ''; };
  const label = isOpen && wsCal.pickStart ? `с ${fmtD(wsCal.pickStart)} — выберите конец` : `${fmtD(from)} — ${fmtD(to)}`;
  const head = `<button class="btn btn--ghost" data-ws-cal-toggle="${wsEsc(groupKey)}" style="width:100%;margin:2px 0 8px;justify-content:space-between;display:flex">📅 ${label}<span>${isOpen ? '▴' : '▾'}</span></button>`;
  if (!isOpen) return head;
  const y = wsCal.y, m = wsCal.m;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstDow = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Пн = 0
  const today = wsAlmatyToday();
  const a = wsCal.pickStart || from;
  const b = wsCal.pickStart ? wsCal.pickStart : to;
  let cells = '';
  for (let i = 0; i < firstDow; i++) cells += '<span></span>';
  for (let d = 1; d <= last; d++) {
    const iso = wsIso(y, m, d);
    const inRange = iso >= a && iso <= b;
    const edge = iso === a || iso === b;
    const style = `padding:5px 0;border-radius:6px;border:0;cursor:pointer;font-size:12px;${inRange ? `background:${edge ? '#2563eb' : '#dbeafe'};color:${edge ? '#fff' : '#1e3a8a'};` : 'background:transparent;'}${iso === today ? 'outline:1px solid #2563eb;' : ''}`;
    cells += `<button data-ws-cal-day="${iso}" style="${style}">${d}</button>`;
  }
  const dow = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((x) => `<span style="font-size:10.5px;color:var(--text-faint);text-align:center">${x}</span>`).join('');
  return `${head}
    <div style="border:1px solid var(--border);border-radius:8px;padding:8px;margin:-4px 0 10px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <button class="btn btn--ghost" data-ws-cal-nav="-1" style="padding:2px 10px">‹</button>
        <b>${WS_MONTHS[m - 1]} ${y}</b>
        <button class="btn btn--ghost" data-ws-cal-nav="1" style="padding:2px 10px">›</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:2px;text-align:center">${dow}${cells}</div>
      <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
        <button class="btn btn--ghost" data-ws-cal-quick="h1" style="padding:3px 8px;font-size:11.5px">1–15</button>
        <button class="btn btn--ghost" data-ws-cal-quick="h2" style="padding:3px 8px;font-size:11.5px">16–${last}</button>
        <button class="btn btn--ghost" data-ws-cal-quick="month" style="padding:3px 8px;font-size:11.5px">Весь месяц</button>
      </div>
      <div style="font-size:10.5px;color:var(--text-faint);margin-top:6px">Нажмите день начала, потом день конца. Ozon платит за 1–15 и 16–конец месяца.</div>
    </div>`;
}

function wsCalClick(e) {
  const t = e.target.closest('[data-ws-cal-toggle],[data-ws-cal-nav],[data-ws-cal-day],[data-ws-cal-quick]');
  if (!t) return false;
  e.preventDefault();
  if (t.dataset.wsCalToggle !== undefined) { wsCal.openKey = wsCal.openKey === t.dataset.wsCalToggle ? null : t.dataset.wsCalToggle; wsCal.pickStart = null; }
  else if (t.dataset.wsCalNav) {
    wsCal.m += Number(t.dataset.wsCalNav);
    if (wsCal.m < 1) { wsCal.m = 12; wsCal.y -= 1; }
    if (wsCal.m > 12) { wsCal.m = 1; wsCal.y += 1; }
  } else if (t.dataset.wsCalDay) {
    const iso = t.dataset.wsCalDay;
    if (!wsCal.pickStart) wsCal.pickStart = iso;
    else {
      const [a, b] = [wsCal.pickStart, iso].sort();
      wsPayout.period = `${a}|${b}`;
      wsCal.pickStart = null;
      wsCal.openKey = null;
    }
  } else if (t.dataset.wsCalQuick) {
    const last = new Date(Date.UTC(wsCal.y, wsCal.m, 0)).getUTCDate();
    const q = t.dataset.wsCalQuick;
    const a = wsIso(wsCal.y, wsCal.m, q === 'h2' ? 16 : 1);
    const b = wsIso(wsCal.y, wsCal.m, q === 'h1' ? 15 : last);
    wsPayout.period = `${a}|${b}`;
    wsCal.pickStart = null;
    wsCal.openKey = null;
  }
  renderWholesalerShelves();
  return true;
}

function wsPayoutWholesalerId(group) {
  return group.wholesaler ? group.wholesaler.id : '__none__';
}

function wsEnsurePayout(group) {
  const { from, to } = wsPayoutRange();
  const key = `${group.mp}|${wsPayoutWholesalerId(group)}|${from}|${to}`;
  const cur = wsPayout.cache.get(key);
  if (cur && (cur.loading || cur.data || cur.error) && !(cur.data && Date.now() - cur.at > 5 * 60 * 1000)) return cur;
  const entry = { loading: true, data: cur?.data || null, error: null, at: Date.now() };
  wsPayout.cache.set(key, entry);
  api(`/wholesalers/ozon-payouts?${qs({ from, to, wholesalerId: wsPayoutWholesalerId(group), marketplace: group.mp })}`)
    .then((d) => { entry.data = d; entry.error = null; })
    .catch((err) => { entry.error = err.message || String(err); })
    .finally(() => { entry.loading = false; entry.at = Date.now(); if (!wsEditing) renderWholesalerShelves(); });
  return entry;
}

function wsPayoutHtml(group) {
  const entry = wsEnsurePayout(group);
  const select = wsPayoutCalendarHtml(group.key);
  const box = (inner) => `<aside data-ws-stats="${wsEsc(group.key)}" style="flex:0 0 310px;border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-top:10px;font-size:12.5px">
      <div style="font-weight:600;margin-bottom:4px">Выплаты ${group.mp === 'TEEZ' ? 'Tez Market' : 'Ozon'}: ${wsEsc(group.name)}</div>
      <div style="font-size:10.5px;color:var(--text-faint);margin-bottom:4px">Только товары этого оптовика</div>${select}${inner}</aside>`;
  if (entry.error && !entry.data) return box(`<div style="color:var(--loss)">Не удалось загрузить: ${wsEsc(entry.error)}</div>`);
  if (!entry.data) return box('<div style="color:var(--text-faint)">Считаю выплаты Ozon…</div>');
  const d = entry.data;
  const MPN = group.mp === 'TEEZ' ? 'Tez Market' : 'Ozon';
  const row = (label, val, cls, hint) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:2px 0"${hint ? ` title="${wsEsc(hint)}"` : ''}><span style="color:var(--text-muted)">${label}</span><b class="${cls || ''}">${val}</b></div>`;
  const neg = (v) => (v ? '−' + fmtMoney(v) : fmtMoney(0));
  const s = d.settled;
  const p = d.pending;
  const sec = (t) => `<div style="margin:10px 0 4px;font-weight:600;font-size:12px">${t}</div>`;
  const fmtD = (iso) => { if (!iso) return ''; const [y, m, dd] = String(iso).slice(0, 10).split('-'); return `${dd}.${m}`; };
  const periodRows = (d.periods || []).map((r) => `<tr><td>${fmtD(r.from)}–${fmtD(r.to)}</td><td class="num">${fmtMoney(r.payout)}</td><td class="num">${fmtMoney(r.wholesaler)}</td><td class="num ${r.net >= 0 ? 'pos' : 'neg'}">${fmtMoney(r.net)}</td></tr>`).join('');
  return box(`
      ${entry.loading ? '<div style="font-size:10.5px;color:var(--text-faint)">обновляю…</div>' : ''}
      ${sec(`Начислено ${MPN} за период · ${s.orders} ${wsPlural(s.orders, 'заказ', 'заказа', 'заказов')}`)}
      ${row('Продано, шт', fmt.format(s.quantity))}
      ${row('Выручка', fmtMoney(s.revenue))}
      ${row(`Комиссия ${MPN}`, neg(s.commission))}
      ${group.mp === 'TEEZ' && !s.logistics ? '' : row(`Логистика ${MPN}`, neg(s.logistics))}
      ${s.otherFees ? row('Прочие удержания', neg(s.otherFees)) : ''}
      ${row(`К выплате от ${MPN}`, fmtMoney(s.payout), '', `Выручка минус все удержания ${MPN} по этим заказам — по данным ${MPN}`)}
      ${row(`Налог ${d.taxRatePct}%`, neg(s.tax), '', 'Налог ИП от выручки')}
      ${row('Отдать оптовику', neg(s.wholesaler), '', 'Оптовая цена (себестоимость) × проданное количество')}
      ${row('Чистая прибыль', fmtMoney(s.net), s.net >= 0 ? 'pos' : 'neg', 'К выплате − налог − оптовику')}
      ${p.orders ? `${sec(`Ожидается (${MPN} ещё не засчитал) · ${p.orders} ${wsPlural(p.orders, 'заказ', 'заказа', 'заказов')}`)}
      ${row('Выручка', fmtMoney(p.revenue))}
      ${row('≈ К выплате', fmtMoney(p.payout), '', 'Прогноз по текущим тарифам Ozon: заказы в пути или ждут доставки')}
      ${row('≈ Оптовику', neg(p.wholesaler))}
      ${row('≈ Чистая прибыль', fmtMoney(p.net), p.net >= 0 ? 'pos' : 'neg')}` : ''}
      ${periodRows || p.orders ? `${sec('По периодам выплат — только этот оптовик')}
      <table class="table" style="font-size:11.5px"><thead><tr><th>Период</th><th class="num">К выплате</th><th class="num">Оптовику</th><th class="num">Прибыль</th></tr></thead><tbody>
      ${p.orders ? `<tr><td>ожидается</td><td class="num">≈${fmtMoney(p.payout)}</td><td class="num">≈${fmtMoney(p.wholesaler)}</td><td class="num ${p.net >= 0 ? 'pos' : 'neg'}">≈${fmtMoney(p.net)}</td></tr>` : ''}
      ${periodRows}</tbody></table>` : ''}
      <div style="margin-top:6px;font-size:10.5px;color:var(--text-faint)">${group.mp === 'TEEZ' ? 'Заказ попадает в период по дате, когда покупатель получил товар. Комиссию и сумму к выплате считает сам Teez.' : 'Заказ попадает в период по дате, когда Ozon начислил продажу (после доставки). Ozon платит за период 1–15 и 16–конец месяца отдельно.'}</div>`);
}

/** Над полками Ozon: общее по магазину (баланс и выплаты Ozon) — отдельно от расчёта по оптовикам. */
function wsOzonStoreStrip() {
  if (state.marketplace !== 'OZON') return '';
  let d = null;
  for (const e of wsPayout.cache.values()) if (e.data) { d = e.data; break; }
  if (!d) return '';
  const fmtD = (iso) => { if (!iso) return ''; const [, m, dd] = String(iso).slice(0, 10).split('-'); return `${dd}.${m}`; };
  const paid = (d.store?.cashFlows || []).filter((c) => c.paid > 0).sort((a, b) => String(b.begin).localeCompare(String(a.begin))).slice(0, 4);
  const bal = d.store?.balance?.closing;
  return `<div style="border:1px dashed var(--border);border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:12.5px;display:flex;gap:18px;flex-wrap:wrap;align-items:center">
      <b>Ozon — весь магазин</b>
      ${bal != null ? `<span>Сейчас на балансе Ozon: <b>${fmtMoney(bal)}</b></span>` : ''}
      ${paid.length ? `<span>Выплачено: ${paid.map((c) => `${fmtD(c.begin)}–${fmtD(c.end)} — <b>${fmtMoney(c.paid)}</b>`).join(' · ')}</span>` : '<span style="color:var(--text-faint)">Выплат за последние периоды Ozon не показал</span>'}
      <span style="color:var(--text-faint);font-size:11px">Это общие деньги магазина. Расчёт по каждому оптовику — справа у его полки.</span>
    </div>`;
}

function wsStatsHtml(group) {
  // Панель «Выплаты Ozon / Tez: <оптовик>» справа у полки пока убрана — забирала ширину,
  // и на маленьком экране не было видно цену, комиссию, логистику, налог и прибыль.
  // Вернуть: return wsPayoutHtml(group). Таблица «выкупы по дням» сверху остаётся.
  if (group.mp === 'OZON' || group.mp === 'TEEZ') return '';
  wsEnsureStats();
  const box = (inner) => `<aside data-ws-stats="${wsEsc(group.key)}" style="flex:0 0 210px;border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-top:10px;font-size:12.5px">
      <div style="font-weight:600;margin-bottom:6px">Продажи: ${wsEsc(group.name)}</div>${inner}</aside>`;
  if (wsStats.error) return box(`<div style="color:var(--loss)">Не удалось загрузить: ${wsEsc(wsStats.error)}</div>`);
  if (!wsStats.rows) return box('<div style="color:var(--text-faint)">Загружаю…</div>');
  const t = wsShelfTotals(group);
  const row = (label, val, cls) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0"><span style="color:var(--text-muted)">${label}</span><b class="${cls || ''}">${val}</b></div>`;
  return box(`
      ${row('Продано, шт', fmt.format(t.quantity))}
      ${row('Выручка', fmtMoney(t.revenue))}
      ${row('Себестоимость к выплате', fmtMoney(t.cogs))}
      ${row('Прибыль', fmtMoney(t.profit), t.profit >= 0 ? 'pos' : 'neg')}
      <div style="margin-top:6px;font-size:10.5px;color:var(--text-faint)">За период и площадку сверху. Только товары этой полки; цифры те же, что в «Финансы».</div>`);
}

function renderWholesalerShelves() {
  const list = document.getElementById('wholesalerShelvesList');
  if (!list) return;
  wsPurInitOnce();
  wsShipInitOnce();
  try {
    if (wholesalersState.error) {
      list.innerHTML = `<p style="color:var(--loss);margin:0">Не удалось загрузить оптовиков: ${wsEsc(wholesalersState.error)}. Общая таблица работает — вкладка «Общая таблица».
        <button class="btn btn--ghost" id="wholesalerRetryBtn" style="margin-left:8px">Повторить</button></p>`;
      document.getElementById('wholesalerRetryBtn').addEventListener('click', loadWholesalers);
      wsUpdateToolbar();
      return;
    }
    if (!wholesalersState.loaded) {
      list.innerHTML = '<p class="panel__hint" style="margin:0">Загружаю полки…</p>';
      wsUpdateToolbar();
      return;
    }
    const groups = wsGroups();
    wsEnsureToday(); // красное «+N» у подписи каждой полки — продано сегодня
    // В выделении остаются только видимые полки: скрытых оптовиков другой площадки «Удалить выбранных» не заденет.
    const known = new Set(groups.filter((g) => g.wholesaler).map((g) => g.key));
    for (const id of [...wsSelectedShelves]) if (!known.has(id)) wsSelectedShelves.delete(id);

    const searching = Boolean(shelfMatcher(wsQuery));
    const info = document.getElementById('wsSearchInfo');
    if (info) {
      const found = groups.reduce((a, g) => a + g.products.length, 0);
      info.textContent = searching ? (found ? `Найдено: ${found}` : 'Ничего не найдено') : '';
    }
    list.innerHTML = wsOzonStoreStrip() + groups.filter((g) => !searching || g.products.length).map((g) => {
      const n = g.products.length;
      // При поиске полки с найденными товарами раскрываются сами.
      const open = n > 0 && (searching || wsOpenShelves.has(g.key));
      return `
        <div class="ws-shelf" data-ws-shelf="${wsEsc(g.key)}" style="border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:8px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
            ${g.wholesaler ? `<input type="checkbox" data-ws-select="${wsEsc(g.key)}" title="Отметить полку для ZIP накладных" ${wsSelectedShelves.has(g.key) ? 'checked' : ''} />` : '<span style="display:inline-block;width:13px"></span>'}
            <div style="flex:1;min-width:160px">
              ${wsEditing && wsEditing.key === g.key
                ? wsEditFormHtml(g)
                : `<div style="font-weight:600"><span class="ws-name">${wsEsc(g.name)}</span>${!state.marketplace && g.mp ? ` <small class="ws-mp" style="font-size:10.5px;font-weight:400;color:var(--text-faint);margin-left:6px">${mpLabel(g.mp)}</small>` : ''}${wsSoldBadge(g)}</div>`}
              <div style="font-size:11.5px;color:var(--text-faint);margin-top:2px">${n ? `${n} ${wsPlural(n, 'товар', 'товара', 'товаров')}` : 'Полка пуста'}</div>
            </div>
            ${g.wholesaler && !(wsEditing && wsEditing.key === g.key) ? `<button class="btn btn--ghost" data-ws-rename="${wsEsc(g.key)}">Переименовать</button>` : ''}
            ${g.wholesaler ? `<button class="btn btn--ghost" data-ws-zip="${wsEsc(g.key)}">📦 Накладные ZIP</button>` : ''}
            ${n ? `<button class="btn btn--ghost" data-ws-toggle="${wsEsc(g.key)}">${open ? 'Свернуть' : 'Показать товары'}</button>` : ''}
          </div>
          ${open ? `<div style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap">
            <div style="flex:1 1 520px;min-width:0">${wsShelfBody(g)}</div>
            ${wsStatsHtml(g)}
          </div>` : ''}
        </div>`;
    }).join('');
    wsUpdateToolbar();
    wsWireBulk(list, groups);
  } catch (err) {
    // Любая ошибка отрисовки полок видна на месте и не ломает общую таблицу.
    list.innerHTML = `<p style="color:var(--loss);margin:0">Ошибка отрисовки полок: ${wsEsc(err.message || err)}</p>`;
  }
}

/** Массовый перенос товаров между полками Kaspi / Ozon / WB: галочки + «Переместить выбранных к …». */
function wsWireBulk(list, groups) {
  const byKey = new Map(groups.map((g) => [g.key, g]));
  list.querySelectorAll('[data-ws-pick]').forEach((c) => c.addEventListener('change', () => {
    const g = byKey.get(c.dataset.wsPickShelf);
    const k = c.dataset.wsPick + '|' + (g?.mp || '');
    if (c.checked) wsPicked.add(k); else wsPicked.delete(k);
    renderWholesalerShelves();
  }));
  list.querySelectorAll('[data-ws-pick-all]').forEach((c) => c.addEventListener('change', () => {
    const g = byKey.get(c.dataset.wsPickAll);
    if (!g) return;
    for (const p of g.products) { const k = p.id + '|' + c.dataset.wsPickMp; if (c.checked) wsPicked.add(k); else wsPicked.delete(k); }
    renderWholesalerShelves();
  }));
  list.querySelectorAll('[data-ws-bulk-price]').forEach((b) => b.addEventListener('click', () => {
    const g = byKey.get(b.dataset.wsBulkPrice);
    if (!g) return;
    const ids = g.products.filter((p) => wsPicked.has(p.id + '|OZON')).map((p) => p.id);
    if (ids.length) wsOpenBulkPrice(ids);
  }));
  list.querySelectorAll('[data-ws-bulk-move]').forEach((b) => b.addEventListener('click', async () => {
    const g = byKey.get(b.dataset.wsBulkMove);
    const mp = b.dataset.wsBulkMp;
    const target = list.querySelector(`[data-ws-bulk-target="${CSS.escape(b.dataset.wsBulkMove)}"]`)?.value;
    if (!g || !target) { alert('Выберите оптовика, к которому переместить'); return; }
    const ids = g.products.filter((p) => wsPicked.has(p.id + '|' + mp)).map((p) => p.id);
    if (!ids.length) return;
    const name = target === '__none__' ? 'Без оптовика' : wsDisplayName(wholesalersState.wholesalers.find((w) => w.id === target) || {});
    if (!confirm(`Переместить ${ids.length} ${wsPlural(ids.length, 'товар', 'товара', 'товаров')} → «${name}»?`)) return;
    b.disabled = true;
    try {
      const r = await api('/wholesalers/move-many', { method: 'POST', body: JSON.stringify({ productIds: ids, marketplace: mp, wholesalerId: target === '__none__' ? null : target }) });
      ids.forEach((id) => wsPicked.delete(id + '|' + mp));
      await loadWholesalers();
      wsSetStatus(`Перемещено: ${r.moved} → «${name}».`);
    } catch (err) {
      b.disabled = false;
      alert('Не удалось переместить: ' + err.message);
    }
  }));
}

// ---------------------------------------------------------------------------
// Массовая смена цен Ozon: отметили товары галочками → «₸ Цены на Ozon выбранным».
// Пустое поле — у каждого товара остаётся его текущее значение.
// ---------------------------------------------------------------------------
function wsOpenBulkPrice(ids) {
  let ov = document.getElementById('ozonBulkPriceOverlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'ozonBulkPriceOverlay';
    ov.className = 'modal-overlay';
    ov.innerHTML = `<div class="modal" style="max-width:460px">
      <div class="modal__head"><h2>Цены на Ozon — сразу всем</h2><button type="button" class="btn btn--ghost" data-bp-close>✕</button></div>
      <p data-bp-count style="margin:0 0 10px;font-size:13px;color:var(--text-muted)"></p>
      <form data-bp-form style="display:grid;gap:10px">
        <label style="display:grid;gap:4px;font-size:13px;font-weight:600">Цена продажи, ₸<input type="number" name="price" min="1" step="1" placeholder="пусто — не менять" style="width:100%" /></label>
        <label style="display:grid;gap:4px;font-size:13px">Старая цена (зачёркнутая), ₸<input type="number" name="oldPrice" min="0" step="1" placeholder="пусто — не менять, 0 — убрать" style="width:100%" /></label>
        <label style="display:grid;gap:4px;font-size:13px">Минимальная цена для акций, ₸<input type="number" name="minPrice" min="0" step="1" placeholder="пусто — не менять" style="width:100%" /></label>
        <p class="panel__hint" style="margin:0">Одинаковые цены поставятся всем выбранным товарам. Зачёркнутая должна быть больше цены продажи, минимальная — не больше. Товары, где это не выполняется, не отправятся — покажу их списком.</p>
        <div data-bp-status class="panel__hint" style="margin:0;white-space:pre-line"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button type="button" class="btn btn--ghost" data-bp-close>Закрыть</button>
          <button type="submit" class="btn btn--accent" data-bp-save>Сохранить на Ozon</button>
        </div>
      </form></div>`;
    document.body.appendChild(ov);
    ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('[data-bp-close]')) ov.hidden = true; });
    ov.querySelector('[data-bp-form]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      const st = ov.querySelector('[data-bp-status]');
      const v = (n) => (f.elements[n].value === '' ? null : Number(f.elements[n].value));
      const body = { productIds: JSON.parse(ov.dataset.ids || '[]'), price: v('price'), oldPrice: v('oldPrice'), minPrice: v('minPrice') };
      if (body.price == null && body.oldPrice == null && body.minPrice == null) { st.textContent = 'Впишите хотя бы одну цену'; st.style.color = 'var(--loss)'; return; }
      const lines = [];
      if (body.price != null) lines.push(`Цена продажи: ${fmtMoney(body.price)}`);
      if (body.oldPrice != null) lines.push(`Старая цена: ${body.oldPrice ? fmtMoney(body.oldPrice) : 'убрать'}`);
      if (body.minPrice != null) lines.push(`Минимальная для акций: ${fmtMoney(body.minPrice)}`);
      if (!confirm(`Поменять цены на Ozon у ${body.productIds.length} ${wsPlural(body.productIds.length, 'товара', 'товаров', 'товаров')}?\n\n${lines.join('\n')}`)) return;
      const btn = ov.querySelector('[data-bp-save]');
      btn.disabled = true;
      st.textContent = 'Отправляю на Ozon…';
      st.style.color = 'var(--text-faint)';
      try {
        const r = await api('/sync/ozon-prices-bulk', { method: 'POST', body: JSON.stringify(body) });
        const bad = (r.failed || []).map((x) => `• ${x.name}: ${x.reason}`).join('\n');
        st.textContent = `Готово: изменено ${r.updated}.` + (bad ? `\nНе изменены (${r.failed.length}):\n${bad}` : ' На витрине Ozon новые цены появятся через несколько минут.');
        st.style.color = r.failed?.length ? 'var(--warn)' : 'var(--accent)';
        try {
          const forecasts = await api('/analytics/forecast');
          productsForecastCache = new Map(forecasts.map((x) => [`${x.productId}:${x.marketplace}`, x]));
          wsPayout.cache.clear();
          renderWholesalerShelves();
        } catch { /* перерисуется при открытии */ }
      } catch (err) {
        st.textContent = err.message;
        st.style.color = 'var(--loss)';
      } finally {
        btn.disabled = false;
      }
    });
  }
  ov.dataset.ids = JSON.stringify(ids);
  ov.querySelector('[data-bp-form]').reset();
  ov.querySelector('[data-bp-status]').textContent = '';
  ov.querySelector('[data-bp-count]').textContent = `Выбрано товаров: ${ids.length}`;
  ov.hidden = false;
}

function wsUpdateToolbar() {
  const count = document.getElementById('wholesalerSelectedCount');
  const btn = document.getElementById('wholesalerZipSelectedBtn');
  const delBtn = document.getElementById('wholesalerDeleteSelectedBtn');
  if (delBtn) delBtn.disabled = wsSelectedShelves.size === 0;
  if (count) count.textContent = `Выбрано полок: ${wsSelectedShelves.size}`;
  if (btn) btn.disabled = wsSelectedShelves.size === 0;
}

/** Параметры накладных: площадка и период — те же, что выбраны сверху на странице. */
function wsWaybillQuery(extra) {
  const params = new URLSearchParams({ ...extra, marketplace: state.marketplace || '' });
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  return params.toString();
}

async function wsDownload(url, fallbackName) {
  const res = await fetch(`/api${url}`);
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error || `Ошибка ${res.status}`);
  }
  const disposition = res.headers.get('Content-Disposition') || '';
  const m = disposition.match(/filename\*=UTF-8''([^;]+)/);
  const filename = m ? decodeURIComponent(m[1]) : fallbackName;
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
  return {
    filename,
    total: Number(res.headers.get('X-Waybills-Total') || 0),
    included: Number(res.headers.get('X-Waybills-Included') || 0),
    failed: Number(res.headers.get('X-Waybills-Failed') || 0),
  };
}

async function wsDownloadZip(url, btn) {
  if (btn) btn.disabled = true;
  wsSetStatus('Собираю накладные…');
  try {
    const r = await wsDownload(url, 'waybills.zip');
    if (r.failed > 0) wsSetStatus(`Скачано ${r.included} из ${r.total}: ${r.failed} накладных не собрались (см. журнал сервера).`, 'warn');
    else if (r.included < r.total) wsSetStatus(`Скачано ${r.included} из ${r.total} — в один ZIP входит не больше ${r.included}. Сузьте период сверху или скачайте по одной полке.`, 'warn');
    else wsSetStatus(`Скачано накладных: ${r.included}.`);
  } catch (err) {
    wsSetStatus(`Накладные: ${err.message}`, 'error');
    alert('Не удалось скачать накладные: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
    wsUpdateToolbar();
  }
}

async function wsDownloadPdf(productId, mp, btn) {
  if (btn) btn.disabled = true;
  try {
    await wsDownload(`/wholesalers/products/${encodeURIComponent(productId)}/waybill.pdf?marketplace=${mp}`, 'waybill.pdf');
    wsSetStatus('Накладная скачана.');
  } catch (err) {
    wsSetStatus(`Накладная: ${err.message}`, 'error');
    alert('Не удалось скачать накладную: ' + err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

/** «Переместить»: вместо кнопки появляется выбор другого оптовика (или «Без оптовика»). */
function wsOpenMove(btn) {
  const shelf = btn.dataset.wsShelf;
  const mp = btn.dataset.wsMoveMp;
  const options = [];
  if (!shelf.startsWith('none')) options.push({ value: '__none__', label: 'Без оптовика' });
  for (const w of wholesalersState.wholesalers) {
    if ((w.marketplace || 'KASPI') !== mp) continue; // только оптовики той же площадки
    if (w.id !== shelf) options.push({ value: w.id, label: wsDisplayName(w) });
  }
  if (!options.length) {
    alert('Сначала добавьте оптовика (кнопка «Добавить оптовика» под полками).');
    return;
  }
  const select = document.createElement('select');
  select.dataset.wsMoveSelect = btn.dataset.wsMove;
  select.dataset.wsMoveMp = mp;
  select.innerHTML = '<option value="" selected disabled>Куда?</option>' + options.map((o) => `<option value="${wsEsc(o.value)}">${wsEsc(o.label)}</option>`).join('');
  select.addEventListener('blur', () => { if (select.isConnected) renderWholesalerShelves(); });
  btn.replaceWith(select);
  select.focus();
}

async function wsMoveProduct(productId, mp, value) {
  try {
    await api('/wholesalers/move', { method: 'POST', body: JSON.stringify({ productId, marketplace: mp, wholesalerId: value === '__none__' ? null : value }) });
    await loadWholesalers(); // перечитываем только привязки; товары и прогноз не трогаем — цифры не меняются
    wsSetStatus('Товар перемещён.');
  } catch (err) {
    wsSetStatus(`Перенос: ${err.message}`, 'error');
    alert('Не удалось переместить товар: ' + err.message);
    renderWholesalerShelves();
  }
}

function wireWholesalersOnce() {
  if (wsWired) return;
  wsWired = true;
  setInterval(wsTodayTick, 60000);

  // Себестоимость прямо в таблице полки: вписал → Enter (или клик мимо) → сохранили и пересчитали прибыль.
  const shelvesRoot = document.getElementById('productsShelvesView');
  shelvesRoot.addEventListener('click', (e) => { wsCalClick(e); });
  shelvesRoot.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-ws-cost]')) e.target.blur();
  });
  shelvesRoot.addEventListener('change', async (e) => {
    const input = e.target.closest('[data-ws-cost]');
    if (!input) return;
    const id = input.dataset.wsCost;
    const value = Number(String(input.value).replace(',', '.'));
    if (!Number.isFinite(value) || value < 0) { input.style.borderColor = 'var(--danger, #d33)'; return; }
    input.disabled = true;
    try {
      await api(`/products/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ costPrice: value }) });
      const p = allProductsCache.find((x) => x.id === id);
      if (p) p.costPrice = value;
      const forecasts = await api('/analytics/forecast');
      productsForecastCache = new Map(forecasts.map((f) => [`${f.productId}:${f.marketplace}`, f]));
      wsPayout.cache.clear();
      renderWholesalerShelves();
      try { renderProductsAdminTable(); } catch { /* общая таблица перерисуется при следующем открытии */ }
    } catch (err) {
      input.disabled = false;
      input.style.borderColor = 'var(--danger, #d33)';
      alert('Не удалось сохранить себестоимость: ' + err.message);
    }
  });

  document.getElementById('productsViewTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#productsViewTabs button').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');
    const shelves = btn.dataset.productsview === 'shelves';
    document.getElementById('productsShelvesView').hidden = !shelves;
    document.getElementById('productsFlatView').hidden = shelves;
  });

  const form = document.getElementById('wholesalerAddForm');
  const NEED_MP = 'Сначала выбери Kaspi, Ozon или WB';
  document.getElementById('wholesalerAddBtn').addEventListener('click', () => {
    if (!state.marketplace) { wsSetStatus(NEED_MP, 'error'); return; }
    form.hidden = false;
    document.getElementById('wholesalerFirstName').focus();
  });
  document.getElementById('wholesalerAddCancel').addEventListener('click', () => {
    form.hidden = true;
    form.reset();
    document.getElementById('wholesalerAddStatus').textContent = '';
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const statusEl = document.getElementById('wholesalerAddStatus');
    if (!state.marketplace) {
      statusEl.style.color = 'var(--loss)';
      statusEl.textContent = NEED_MP;
      return;
    }
    const firstName = document.getElementById('wholesalerFirstName').value.trim();
    const lastName = document.getElementById('wholesalerLastName').value.trim();
    const phone = document.getElementById('wholesalerPhone').value.trim();
    if (!firstName || !lastName) {
      statusEl.style.color = 'var(--loss)';
      statusEl.textContent = 'Впишите имя и фамилию.';
      return;
    }
    const saveBtn = document.getElementById('wholesalerAddSave');
    saveBtn.disabled = true;
    statusEl.style.color = '';
    statusEl.textContent = 'Сохраняю…';
    try {
      await api('/wholesalers', { method: 'POST', body: JSON.stringify({ firstName, lastName, phone, marketplace: state.marketplace }) });
      form.reset();
      form.hidden = true;
      statusEl.textContent = '';
      await loadWholesalers();
      wsSetStatus(`Оптовик «${firstName} ${lastName}» добавлен.`);
    } catch (err) {
      statusEl.style.color = 'var(--loss)';
      statusEl.textContent = 'Ошибка: ' + err.message;
    } finally {
      saveBtn.disabled = false;
    }
  });

  document.getElementById('wholesalerDeleteSelectedBtn').addEventListener('click', () => wsDeleteSelected());

  document.getElementById('wholesalerZipSelectedBtn').addEventListener('click', (e) => {
    if (!wsSelectedShelves.size) return;
    wsDownloadZip(`/wholesalers/waybills.zip?${wsWaybillQuery({ ids: [...wsSelectedShelves].join(',') })}`, e.currentTarget);
  });

  const list = document.getElementById('wholesalerShelvesList');
  list.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.wsRename) {
      const w = wholesalersState.wholesalers.find((x) => x.id === t.dataset.wsRename);
      if (w) {
        wsEditing = { key: w.id, firstName: w.firstName, lastName: w.lastName, phone: w.phone || '', error: '', saving: false };
        renderWholesalerShelves();
      }
    } else if (t.dataset.wsEditCancel) {
      wsEditing = null;
      renderWholesalerShelves();
    } else if (t.dataset.wsToggle) {
      const key = t.dataset.wsToggle;
      if (wsOpenShelves.has(key)) wsOpenShelves.delete(key); else wsOpenShelves.add(key);
      renderWholesalerShelves();
    } else if (t.dataset.wsMore) {
      wsRowLimits.set(t.dataset.wsMore, (wsRowLimits.get(t.dataset.wsMore) || WS_ROWS_STEP) + WS_ROWS_STEP);
      renderWholesalerShelves();
    } else if (t.dataset.wsMove) {
      wsOpenMove(t);
    } else if (t.dataset.wsZip) {
      wsDownloadZip(`/wholesalers/${encodeURIComponent(t.dataset.wsZip)}/waybills.zip?${wsWaybillQuery({})}`, t);
    } else if (t.dataset.wsPdf) {
      wsDownloadPdf(t.dataset.wsPdf, t.dataset.wsMp, t);
    }
  });
  list.addEventListener('input', (e) => {
    const f = e.target && e.target.dataset && e.target.dataset.wsEditField;
    if (f && wsEditing) wsEditing[f] = e.target.value;
  });
  list.addEventListener('submit', (e) => {
    if (e.target && e.target.dataset && e.target.dataset.wsEditForm) {
      e.preventDefault();
      wsSaveEdit();
    }
  });
  list.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset && el.dataset.wsSelect) {
      if (el.checked) wsSelectedShelves.add(el.dataset.wsSelect); else wsSelectedShelves.delete(el.dataset.wsSelect);
      wsUpdateToolbar();
    } else if (el.dataset && el.dataset.wsMoveSelect && el.value) {
      wsMoveProduct(el.dataset.wsMoveSelect, el.dataset.wsMoveMp, el.value);
    }
  });
}

// ---------------------------------------------------------------------
// «Каталог» (My Market): справочник типов и картинок для правой колонки
// каталога в приложении. Данные — /shop-admin/catalog-types; приложение
// читает активные через /shop/catalog-types. Картинки грузятся тем же
// uploadMyMarketFile, что и фото товаров (Vercel Blob). Товары, их
// category/type этим экраном не меняются.
// ---------------------------------------------------------------------
const catState = { categories: [], items: [], category: null, loaded: false, error: null, editing: null, busy: false, wired: false };
const catEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const catErrText = (err) => (err && err.body && err.body.error) ? String(err.body.error) : String(err && err.message || err);

function catSetStatus(text, kind) {
  const el = document.getElementById('catStatus');
  if (!el) return;
  el.style.color = kind === 'error' ? 'var(--loss)' : 'var(--text-muted)';
  el.textContent = text || '';
}

function catItemsOf(category) {
  return catState.items
    .filter((i) => i.category === category)
    .sort((a, b) => (a.sortOrder - b.sortOrder) || String(a.createdAt).localeCompare(String(b.createdAt)));
}

async function loadMyMarketCatalog() {
  catWireOnce();
  try {
    const data = await api('/shop-admin/catalog-types');
    catState.categories = Array.isArray(data.categories) ? data.categories : [];
    catState.items = Array.isArray(data.items) ? data.items : [];
    catState.error = null;
    catState.loaded = true;
    if (!catState.category || !catState.categories.includes(catState.category)) catState.category = catState.categories[0] || null;
  } catch (err) {
    catState.error = catErrText(err);
  }
  renderMyMarketCatalog();
}

function catThumb(url) {
  return url
    ? `<img src="${catEsc(url)}" alt="" style="width:56px;height:56px;object-fit:cover;border-radius:8px;border:1px solid var(--border)" />`
    : '<div style="width:56px;height:56px;border-radius:8px;border:1px dashed var(--border);display:flex;align-items:center;justify-content:center;color:var(--text-faint);font-size:10px;text-align:center">нет фото</div>';
}

function renderMyMarketCatalog() {
  const catList = document.getElementById('catCategoryList');
  const typesList = document.getElementById('catTypesList');
  const title = document.getElementById('catTitle');
  if (!catList || !typesList) return;
  if (catState.error) {
    catList.innerHTML = '';
    title.textContent = '';
    typesList.innerHTML = `<p style="color:var(--loss);margin:0">Не удалось загрузить типы: ${catEsc(catState.error)}
      <button class="btn btn--ghost" id="catRetryBtn" style="margin-left:8px">Повторить</button></p>`;
    document.getElementById('catRetryBtn').addEventListener('click', loadMyMarketCatalog);
    document.getElementById('catAddForm').hidden = true;
    return;
  }
  if (!catState.loaded) { typesList.innerHTML = '<p class="panel__hint">Загружаю…</p>'; return; }
  document.getElementById('catAddForm').hidden = false;

  catList.innerHTML = catState.categories.map((c) => {
    const n = catState.items.filter((i) => i.category === c).length;
    const on = c === catState.category;
    return `<button type="button" class="btn ${on ? 'btn--accent' : 'btn--ghost'}" data-cat-pick="${catEsc(c)}" style="display:flex;justify-content:space-between;width:100%;margin-bottom:4px;text-align:left"><span>${catEsc(c)}</span><span style="opacity:.7">${n || ''}</span></button>`;
  }).join('');

  const items = catItemsOf(catState.category);
  title.textContent = catState.category || '';
  typesList.innerHTML = items.length ? items.map((it, idx) => {
    const editing = catState.editing && catState.editing.id === it.id;
    return `
      <div class="cat-row" data-cat-row="${catEsc(it.id)}" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;border:1px solid var(--border);border-radius:8px;padding:8px 10px;margin-bottom:6px;${it.active ? '' : 'opacity:.55'}">
        ${catThumb(it.imageUrl)}
        <div style="flex:1;min-width:150px">
          ${editing
            ? `<input type="text" data-cat-edit-input value="${catEsc(catState.editing.value)}" maxlength="60" style="max-width:220px" />
               <button type="button" class="btn btn--accent" data-cat-rename-save="${catEsc(it.id)}">Сохранить</button>
               <button type="button" class="btn btn--ghost" data-cat-rename-cancel="1">Отмена</button>`
            : `<div class="cat-name" style="font-weight:600">${catEsc(it.type)}</div>`}
          <div style="font-size:11.5px;color:var(--text-faint)">№ ${idx + 1}${it.active ? '' : ' · скрыт в приложении'}</div>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center">
          <button type="button" class="btn btn--ghost" data-cat-up="${catEsc(it.id)}" title="Выше" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="btn btn--ghost" data-cat-down="${catEsc(it.id)}" title="Ниже" ${idx === items.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="btn btn--ghost" data-cat-rename="${catEsc(it.id)}">Переименовать</button>
          <label class="btn btn--ghost" style="cursor:pointer">Заменить картинку<input type="file" accept="image/jpeg,image/png,image/webp" data-cat-replace="${catEsc(it.id)}" hidden /></label>
          <button type="button" class="btn btn--ghost" data-cat-toggle="${catEsc(it.id)}">${it.active ? 'Скрыть' : 'Показать'}</button>
          <button type="button" class="btn btn--ghost" data-cat-delete="${catEsc(it.id)}">Удалить</button>
        </div>
      </div>`;
  }).join('') : '<p class="panel__hint" style="margin:0">В этом разделе типов пока нет. Добавьте первый ниже.</p>';
}

async function catRun(label, fn) {
  if (catState.busy) return;
  catState.busy = true;
  catSetStatus(label);
  try {
    await fn();
    catSetStatus('Готово.');
  } catch (err) {
    catSetStatus(catErrText(err), 'error');
  } finally {
    catState.busy = false;
  }
}

function catWireOnce() {
  if (catState.wired) return;
  catState.wired = true;

  document.getElementById('catZipBtn').addEventListener('click', () => {
    if (!catState.busy) document.getElementById('catZipFile').click();
  });
  document.getElementById('catZipFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    await catUploadZip(file);
  });
  document.getElementById('catBulkBtn').addEventListener('click', () => {
    const f = document.getElementById('catBulkForm');
    f.hidden = !f.hidden;
    if (!f.hidden) document.getElementById('catBulkText').focus();
  });
  document.getElementById('catBulkCancel').addEventListener('click', () => { document.getElementById('catBulkForm').hidden = true; });
  document.getElementById('catBulkForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (catState.busy) return;
    const ta = document.getElementById('catBulkText');
    if (!ta.value.trim()) { catSetStatus('Вставьте строки «Категория | Тип».', 'error'); return; }
    const btn = document.getElementById('catBulkSave');
    btn.disabled = true;
    let r = null;
    await catRun('Добавляю типы…', async () => {
      r = await api('/shop-admin/catalog-types/bulk', { method: 'POST', body: JSON.stringify({ text: ta.value }) });
      await loadMyMarketCatalog();
    });
    btn.disabled = false;
    if (!r) return;
    if (!r.errors.length) ta.value = '';
    catShowResult(`Добавлено типов — ${r.created}${r.alreadyThere ? `, уже были — ${r.alreadyThere}` : ''}.`, r.errors);
    catSetStatus(`Список обработан: добавлено ${r.created}.`);
  });

  document.getElementById('catImportBtn').addEventListener('click', async () => {
    if (catState.busy) return;
    if (!confirm('Занести в справочник типы, которые система уже знает (картинки останутся пустыми)? Уже существующие типы не изменятся.')) return;
    const btn = document.getElementById('catImportBtn');
    btn.disabled = true;
    let msg = '';
    await catRun('Импортирую типы…', async () => {
      const r = await api('/shop-admin/catalog-types/import', { method: 'POST', body: '{}' });
      await loadMyMarketCatalog();
      msg = r.created
        ? `Импорт: добавлено типов — ${r.created}${r.alreadyThere ? `, уже было — ${r.alreadyThere}` : ''}. Картинки загрузите сами.`
        : `Новых типов нет: всё уже в справочнике (${r.alreadyThere}).`;
    });
    if (msg) catSetStatus(msg);
    btn.disabled = false;
  });

  document.getElementById('catCategoryList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cat-pick]');
    if (!b) return;
    catState.category = b.dataset.catPick;
    catState.editing = null;
    catSetStatus('');
    document.getElementById('catAddStatus').textContent = '';
    renderMyMarketCatalog();
  });

  const list = document.getElementById('catTypesList');
  list.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.catUp || d.catDown) {
      const id = d.catUp || d.catDown;
      await catRun('Меняю порядок…', async () => {
        await api(`/shop-admin/catalog-types/${encodeURIComponent(id)}/move`, { method: 'POST', body: JSON.stringify({ direction: d.catUp ? 'up' : 'down' }) });
        await loadMyMarketCatalog();
      });
    } else if (d.catRename) {
      const it = catState.items.find((x) => x.id === d.catRename);
      if (it) { catState.editing = { id: it.id, value: it.type }; renderMyMarketCatalog(); const inp = list.querySelector('[data-cat-edit-input]'); if (inp) inp.focus(); }
    } else if (d.catRenameCancel) {
      catState.editing = null;
      renderMyMarketCatalog();
    } else if (d.catRenameSave) {
      const inp = list.querySelector('[data-cat-edit-input]');
      const value = inp ? inp.value.trim() : '';
      if (!value) { catSetStatus('Название типа не должно быть пустым.', 'error'); return; }
      await catRun('Сохраняю название…', async () => {
        await api(`/shop-admin/catalog-types/${encodeURIComponent(d.catRenameSave)}`, { method: 'PATCH', body: JSON.stringify({ type: value }) });
        catState.editing = null;
        await loadMyMarketCatalog();
      });
    } else if (d.catToggle) {
      const it = catState.items.find((x) => x.id === d.catToggle);
      if (!it) return;
      await catRun(it.active ? 'Скрываю…' : 'Показываю…', async () => {
        await api(`/shop-admin/catalog-types/${encodeURIComponent(it.id)}`, { method: 'PATCH', body: JSON.stringify({ active: !it.active }) });
        await loadMyMarketCatalog();
      });
    } else if (d.catDelete) {
      const it = catState.items.find((x) => x.id === d.catDelete);
      if (!it || !confirm(`Удалить тип «${it.type}»? Товары это не затронет.`)) return;
      await catRun('Удаляю…', async () => {
        await api(`/shop-admin/catalog-types/${encodeURIComponent(it.id)}`, { method: 'DELETE' });
        await loadMyMarketCatalog();
      });
    }
  });
  list.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-cat-edit-input]')) {
      e.preventDefault();
      const save = list.querySelector('[data-cat-rename-save]');
      if (save) save.click();
    } else if (e.key === 'Escape' && catState.editing) {
      catState.editing = null;
      renderMyMarketCatalog();
    }
  });
  list.addEventListener('change', async (e) => {
    const inp = e.target;
    if (!inp.dataset || !inp.dataset.catReplace || !inp.files || !inp.files[0]) return;
    const id = inp.dataset.catReplace;
    const file = inp.files[0];
    await catRun('Загружаю картинку…', async () => {
      const url = await uploadMyMarketFile(file); // то же место, что и фото товаров
      await api(`/shop-admin/catalog-types/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ imageUrl: url }) });
      await loadMyMarketCatalog();
    });
  });

  document.getElementById('catAddForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const statusEl = document.getElementById('catAddStatus');
    const nameEl = document.getElementById('catAddName');
    const fileEl = document.getElementById('catAddFile');
    const urlEl = document.getElementById('catAddUrl');
    const type = nameEl.value.replace(/\s+/g, ' ').trim();
    const setErr = (t) => { statusEl.style.color = 'var(--loss)'; statusEl.textContent = t; };
    if (!catState.category) { setErr('Сначала выберите раздел слева.'); return; }
    if (!type) { setErr('Впишите название типа.'); return; }
    if (catState.busy) return;
    catState.busy = true;
    const btn = document.getElementById('catAddSave');
    btn.disabled = true;
    statusEl.style.color = '';
    statusEl.textContent = 'Сохраняю…';
    try {
      let imageUrl = urlEl.value.trim() || null;
      if (fileEl.files && fileEl.files[0]) imageUrl = await uploadMyMarketFile(fileEl.files[0]);
      await api('/shop-admin/catalog-types', { method: 'POST', body: JSON.stringify({ category: catState.category, type, imageUrl }) });
      nameEl.value = ''; fileEl.value = ''; urlEl.value = '';
      statusEl.textContent = '';
      catSetStatus(`Тип «${type}» добавлен.`);
      await loadMyMarketCatalog();
    } catch (err) {
      setErr(catErrText(err));
    } finally {
      catState.busy = false;
      btn.disabled = false;
    }
  });
}

/** Итог массовой операции: сводка и список ошибок под заголовком. */
function catShowResult(summary, errors) {
  const box = document.getElementById('catResult');
  if (!box) return;
  const list = (errors || []).map((er) => {
    const where = er.file ? catEsc(er.file) : (er.line ? `строка ${er.line}${er.text ? `: ${catEsc(er.text)}` : ''}` : '');
    return `<li>${where ? `<b>${where}</b> — ` : ''}${catEsc(er.message)}</li>`;
  }).join('');
  box.innerHTML = `<div style="font-weight:600">${catEsc(summary)}</div>${list ? `<div style="margin-top:6px;color:var(--loss)">Не обработано / замечания (${errors.length}):</div><ul style="margin:4px 0 0 18px;padding:0;color:var(--loss)">${list}</ul>` : ''}
    <div style="margin-top:8px"><button type="button" class="btn btn--ghost" id="catResultClose">Скрыть</button></div>`;
  box.hidden = false;
  document.getElementById('catResultClose').addEventListener('click', () => { box.hidden = true; });
}

// Vercel режет тело запроса примерно на 4,5 МБ, поэтому большой ZIP экран сам
// режет на части (до ~3 МБ каждая, папки и имена сохраняются), а сервер
// разбирает каждую часть как обычный архив.
const CAT_ZIP_CHUNK_BYTES = 3 * 1024 * 1024;
const CAT_ZIP_SINGLE_MAX = 3.5 * 1024 * 1024;
const CAT_ZIP_ENDPOINT = '/api/shop-admin/catalog-types/images-zip';

async function catPostZipPart(blob) {
  const res = await fetch(CAT_ZIP_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: blob });
  let body = null;
  try { body = await res.json(); } catch { /* не JSON */ }
  if (!res.ok) {
    const text = (body && body.error) ? body.error + (body.details ? ` — ${typeof body.details === 'string' ? body.details : JSON.stringify(body.details)}` : '') : `HTTP ${res.status}`;
    throw new Error(text);
  }
  return body;
}

async function catSplitZip(file) {
  const zip = await JSZip.loadAsync(file);
  const entries = Object.values(zip.files).filter((f) => !f.dir && !/(^|\/)(__MACOSX|\.[^/]*|thumbs\.db|desktop\.ini)(\/|$)/i.test(f.name));
  const parts = [];
  const tooBig = [];
  let cur = null;
  for (const f of entries) {
    const data = await f.async('uint8array');
    if (data.length > 4 * 1024 * 1024) { tooBig.push({ file: f.name, message: `Файл слишком большой для загрузки: ${(data.length / 1024 / 1024).toFixed(1)} МБ` }); continue; }
    if (!cur || cur.size + data.length > CAT_ZIP_CHUNK_BYTES) { cur = { zip: new JSZip(), size: 0 }; parts.push(cur); }
    cur.zip.file(f.name, data, { binary: true });
    cur.size += data.length;
  }
  const blobs = [];
  for (const p of parts) blobs.push(await p.zip.generateAsync({ type: 'blob', compression: 'STORE' }));
  return { blobs, tooBig };
}

async function catUploadZip(file) {
  if (catState.busy) return;
  catState.busy = true;
  const btn = document.getElementById('catZipBtn');
  btn.disabled = true;
  const total = { created: 0, replaced: 0, attached: 0 };
  const errors = [];
  try {
    let blobs;
    if (file.size <= CAT_ZIP_SINGLE_MAX) {
      blobs = [file];
    } else if (typeof JSZip === 'undefined') {
      throw new Error(`Архив ${(file.size / 1024 / 1024).toFixed(1)} МБ больше лимита одной загрузки (~3,5 МБ), а библиотека для автоматической нарезки не загрузилась. Разделите архив на несколько и загрузите по очереди.`);
    } else {
      catSetStatus('Разбираю большой архив на части…');
      let split;
      try { split = await catSplitZip(file); } catch { throw new Error('Не удалось прочитать архив: файл не похож на ZIP или повреждён.'); }
      blobs = split.blobs;
      errors.push(...split.tooBig);
    }
    for (let i = 0; i < blobs.length; i++) {
      catSetStatus(blobs.length > 1 ? `Загружаю часть ${i + 1} из ${blobs.length}…` : 'Загружаю архив…');
      try {
        const r = await catPostZipPart(blobs[i]);
        total.created += r.created; total.replaced += r.replaced; total.attached += r.attached;
        errors.push(...(r.errors || []));
      } catch (err) {
        errors.push({ file: blobs.length > 1 ? `часть ${i + 1} из ${blobs.length}` : file.name, message: err.message || String(err) });
      }
    }
    await loadMyMarketCatalog();
    const done = total.created + total.replaced + total.attached;
    catShowResult(`Архив «${file.name}»: картинок прикреплено — ${done} (новых типов — ${total.created}, заменено картинок — ${total.replaced}, добавлено к типам без картинки — ${total.attached}).`, errors);
    catSetStatus(done ? `Картинки загружены: ${done}.` : 'Ни одна картинка не загружена — см. список ниже.', done ? '' : 'error');
  } catch (err) {
    catShowResult(`Архив «${file.name}» не загружен.`, [{ message: err.message || String(err) }]);
    catSetStatus('Архив не загружен.', 'error');
  } finally {
    catState.busy = false;
    btn.disabled = false;
  }
}

// =====================================================================
// Мобильное меню (на телефоне боковая панель выезжает по кнопке ☰)
// =====================================================================
(function wireMobileMenu() {
  const toggle = document.getElementById('menuToggle');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (!toggle || !backdrop) return;
  const setOpen = (open) => {
    document.body.classList.toggle('nav-open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  toggle.addEventListener('click', () => setOpen(!document.body.classList.contains('nav-open')));
  backdrop.addEventListener('click', () => setOpen(false));
  // После выбора раздела панель закрываем, чтобы сразу было видно страницу.
  document.querySelectorAll('.sidebar .nav-item').forEach((btn) => btn.addEventListener('click', () => setOpen(false)));
  window.addEventListener('resize', () => { if (window.innerWidth > 860) setOpen(false); });
})();


// =====================================================================
// My Market → «Вау»: подписка (настройки, подписчики) и галочки «Вау» на товарах.
// =====================================================================
const wowState = { settings: null, members: [], summary: null, products: [], tab: 'pending_payment', filter: 'all', q: '', selected: new Set(), wired: false };
const WOW_STATUS_LABELS = {
  pending_payment: 'Ждёт подтверждения оплаты', active: 'Активна', refund_requested: 'Просит вернуть деньги',
  refunded: 'Деньги возвращены', cancelled: 'Отменена', expired: 'Закончилась',
};
const wowDate = (d) => (d ? new Date(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Almaty' }) : '—');

async function loadWowPage() {
  wireWowOnce();
  try {
    const [settings, members, products] = await Promise.all([
      api('/shop-admin/wow/settings'), api('/shop-admin/wow/members'), api('/shop-admin/wow/products'),
    ]);
    wowState.settings = settings;
    wowState.members = members.members;
    wowState.summary = members.summary;
    wowState.products = products;
    document.getElementById('wowEnabled').checked = settings.enabled;
    document.getElementById('wowPrice').value = settings.monthlyPrice;
    document.getElementById('wowDefaultPct').value = settings.defaultPercent;
    document.getElementById('wowPayInfo').value = settings.payInstructions || '';
    const pct = document.getElementById('wowNewPct');
    if (!pct.value) pct.value = settings.defaultPercent;
    renderWowKpis();
    renderWowMembers();
    renderWowProducts();
  } catch (e) {
    showToast('Не удалось загрузить «Вау»: ' + e.message);
  }
}

function renderWowKpis() {
  const s = wowState.summary || {};
  const card = (label, value, cls = '') => `<div class="kpi-card"><div class="kpi-card__label">${label}</div><div class="kpi-card__value ${cls}">${value}</div></div>`;
  const net = (s.paid30d || 0) - (s.discount30d || 0);
  document.getElementById('wowKpis').innerHTML = [
    card('Активных подписчиков', fmt.format(s.active || 0)),
    card('Ждут подтверждения', fmt.format(s.pending || 0)),
    card('Получено за подписки (30 дн.)', fmtMoney(s.paid30d)),
    card('Отдано скидкой (30 дн.)', fmtMoney(s.discount30d)),
    card('Итог подписки (30 дн.)', fmtMoney(net), net >= 0 ? 'pos' : 'neg'),
  ].join('');
  const counts = {};
  for (const m of wowState.members) counts[m.status] = (counts[m.status] || 0) + 1;
  mmSetTabBadges('wowMemberTabs', 'wowstatus', counts, 'mm-tab-badge--red', ['pending_payment', 'refund_requested']);
}

function renderWowMembers() {
  const tbody = document.querySelector('#wowMembersTable tbody');
  const rows = wowState.members.filter((m) => wowState.tab === 'all' || m.status === wowState.tab);
  if (!rows.length) { tbody.innerHTML = '<tr><td colspan="7" style="color:var(--text-faint)">Пока никого</td></tr>'; return; }
  tbody.innerHTML = rows.map((m) => {
    const actions = [];
    if (m.status === 'pending_payment') {
      actions.push(`<button class="btn btn--accent" data-wow-act="confirm" data-id="${m.id}">Подтвердить оплату ${fmtMoney(m.price)}</button>`);
      actions.push(`<button class="btn" data-wow-act="cancel" data-id="${m.id}">Отменить</button>`);
    }
    if (m.status === 'refund_requested' || (m.status === 'active' && !m.discountedOrders)) {
      actions.push(`<button class="btn" data-wow-act="refund" data-id="${m.id}">Деньги вернули</button>`);
    }
    const renew = m.status === 'active' && m.cancelRequested ? ' <span style="color:var(--text-muted)">(без продления)</span>' : '';
    return `<tr>
      <td>${fmtOrderDateTime(m.createdAt)}</td>
      <td class="name-cell">${mmEsc(m.customerName || '—')}</td>
      <td><a href="tel:+${mmEsc(m.phone)}">+${mmEsc(m.phone)}</a></td>
      <td>${WOW_STATUS_LABELS[m.status] || m.status}${renew}</td>
      <td>${wowDate(m.endsAt)}</td>
      <td>${fmtMoney(m.savedTotal)} · ${m.discountedOrders} зак.</td>
      <td style="white-space:nowrap">${actions.join(' ')}</td>
    </tr>`;
  }).join('');
}

function wowVisibleProducts() {
  const q = wowState.q.trim().toLowerCase();
  return wowState.products.filter((p) => (wowState.filter === 'all' || p.enabled)
    && (!q || p.name.toLowerCase().includes(q) || String(p.article || '').includes(q)));
}

function renderWowProducts() {
  const tbody = document.querySelector('#wowProductsTable tbody');
  const rows = wowVisibleProducts();
  if (!rows.length) { tbody.innerHTML = '<tr><td colspan="10" style="color:var(--text-faint)">Товаров нет</td></tr>'; updateWowSelInfo(); return; }
  const money = (n, ok = true) => `<span style="color:${ok ? 'inherit' : 'var(--loss)'}">${fmtMoney(n)}</span>`;
  tbody.innerHTML = rows.map((p) => {
    // Без галочки показываем расчёт по проценту из поля «Скидка, %» — сразу видно, что останется.
    const pct = p.enabled ? p.percent : (Number(document.getElementById('wowNewPct').value) || wowState.settings?.defaultPercent || 5);
    const wowPrice = Math.round(p.price * (1 - pct / 100));
    const profit = Math.round(wowPrice - p.cost);
    const margin = wowPrice > 0 ? (profit / wowPrice) * 100 : 0;
    const costCell = p.costKnown ? fmtMoney(p.cost) : '<span style="color:var(--text-muted)" title="Себестоимость не указана — проверить минус нельзя">не указана</span>';
    return `<tr>
      <td><input type="checkbox" data-wow-sel="${p.id}" ${wowState.selected.has(p.id) ? 'checked' : ''}></td>
      <td><label style="display:flex;align-items:center;gap:4px;white-space:nowrap"><input type="checkbox" data-wow-toggle="${p.id}" ${p.enabled ? 'checked' : ''}> ${p.enabled ? `−${p.percent}%` : ''}</label>${p.expired ? '<div style="font-size:11px;color:var(--text-muted)">срок вышел</div>' : ''}</td>
      <td class="name-cell"><div style="display:flex;gap:8px;align-items:center">${p.image ? `<img src="${mmEsc(p.image)}" alt="" style="width:36px;height:36px;object-fit:cover;border-radius:6px">` : ''}<div>${mmEsc(p.name)}<div style="font-size:11px;color:var(--text-muted)">${mmEsc(p.article || '')}</div></div></div></td>
      <td>${fmtMoney(p.price)}</td>
      <td><b>${fmtMoney(wowPrice)}</b> <span style="color:var(--text-muted);font-size:11px">−${pct}%</span></td>
      <td>${costCell}</td>
      <td>${p.costKnown ? money(p.profitBefore, p.profitBefore >= 0) : '—'}</td>
      <td>${p.costKnown ? money(profit, profit >= 0) : '—'}</td>
      <td>${p.costKnown ? `<span style="color:${margin < 0 ? 'var(--loss)' : 'inherit'}">${margin.toFixed(1)}%</span>` : '—'}</td>
      <td>${p.enabled ? (p.until ? wowDate(p.until) : 'пока не снимут') : '—'}</td>
    </tr>`;
  }).join('');
  updateWowSelInfo();
}

function updateWowSelInfo() {
  const n = wowState.selected.size;
  document.getElementById('wowSelInfo').textContent = n ? `Выбрано: ${n}` : '';
  const all = document.getElementById('wowSelAll');
  const vis = wowVisibleProducts();
  all.checked = vis.length > 0 && vis.every((p) => wowState.selected.has(p.id));
}

async function wowSetProducts(ids, on) {
  if (!ids.length) { showToast('Сначала отметьте товары'); return; }
  const percent = on ? Number(document.getElementById('wowNewPct').value) : null;
  if (on && !(percent >= 1 && percent <= 30)) { showToast('Скидка — от 1 до 30%'); return; }
  const until = on ? (document.getElementById('wowNewUntil').value || null) : null;
  try {
    const r = await api('/shop-admin/wow/products', { method: 'POST', body: JSON.stringify({ ids, percent, until }) });
    if (r.skipped?.length) {
      alertWowSkipped(r.skipped);
    } else {
      showToast(on ? `Скидка Вау включена: ${r.updated}` : `Скидка Вау снята: ${r.updated}`);
    }
    wowState.products = await api('/shop-admin/wow/products');
    renderWowProducts();
  } catch (e) {
    showToast('Не сохранилось: ' + e.message);
    renderWowProducts();
  }
}

function alertWowSkipped(skipped) {
  showToast(`Не включено ${skipped.length}: ${skipped.slice(0, 3).map((s) => `${s.name} — ${s.reason}`).join('; ')}${skipped.length > 3 ? '…' : ''}`);
}

async function wowMemberAction(act, id) {
  const confirmText = {
    confirm: 'Деньги за подписку пришли? Подписка заработает на 1 месяц, покупатель получит уведомление.',
    cancel: 'Отменить подписку, которая ждёт оплаты?',
    refund: 'Вы вернули покупателю деньги за подписку? Скидка выключится.',
  }[act];
  if (!confirm(confirmText)) return;
  try {
    await api(`/shop-admin/wow/members/${id}/${act}`, { method: 'POST', body: '{}' });
    showToast({ confirm: 'Подписка подключена', cancel: 'Подписка отменена', refund: 'Возврат отмечен' }[act]);
  } catch (e) {
    showToast(e.body?.error || e.message);
  }
  const members = await api('/shop-admin/wow/members');
  wowState.members = members.members; wowState.summary = members.summary;
  renderWowKpis(); renderWowMembers();
}

function wireWowOnce() {
  if (wowState.wired) return;
  wowState.wired = true;
  document.getElementById('wowSaveSettings').addEventListener('click', async () => {
    const body = {
      enabled: document.getElementById('wowEnabled').checked,
      monthlyPrice: Number(document.getElementById('wowPrice').value),
      defaultPercent: Number(document.getElementById('wowDefaultPct').value),
      payInstructions: document.getElementById('wowPayInfo').value,
    };
    if (!(body.monthlyPrice > 0)) { showToast('Укажите цену подписки'); return; }
    if (!(body.defaultPercent >= 1 && body.defaultPercent <= 30)) { showToast('Скидка — от 1 до 30%'); return; }
    try {
      wowState.settings = await api('/shop-admin/wow/settings', { method: 'PUT', body: JSON.stringify(body) });
      showToast(body.enabled ? 'Сохранено. Подписка включена' : 'Сохранено. Подписка выключена');
    } catch (e) { showToast('Не сохранилось: ' + e.message); }
  });
  document.getElementById('wowMemberTabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    wowState.tab = b.dataset.wowstatus;
    document.querySelectorAll('#wowMemberTabs button').forEach((x) => x.classList.toggle('is-active', x === b));
    renderWowMembers();
  });
  document.getElementById('wowMembersTable').addEventListener('click', (e) => {
    const b = e.target.closest('[data-wow-act]'); if (!b) return;
    wowMemberAction(b.dataset.wowAct, b.dataset.id);
  });
  document.getElementById('wowProdFilter').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    wowState.filter = b.dataset.wowfilter;
    document.querySelectorAll('#wowProdFilter button').forEach((x) => x.classList.toggle('is-active', x === b));
    renderWowProducts();
  });
  document.getElementById('wowProdSearch').addEventListener('input', (e) => { wowState.q = e.target.value; renderWowProducts(); });
  document.getElementById('wowNewPct').addEventListener('input', () => renderWowProducts());
  document.getElementById('wowProductsTable').addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.wowToggle) { wowSetProducts([t.dataset.wowToggle], t.checked); return; }
    if (t.dataset.wowSel) { if (t.checked) wowState.selected.add(t.dataset.wowSel); else wowState.selected.delete(t.dataset.wowSel); updateWowSelInfo(); }
  });
  document.getElementById('wowSelAll').addEventListener('change', (e) => {
    for (const p of wowVisibleProducts()) { if (e.target.checked) wowState.selected.add(p.id); else wowState.selected.delete(p.id); }
    renderWowProducts();
  });
  document.getElementById('wowBulkOn').addEventListener('click', () => wowSetProducts([...wowState.selected], true));
  document.getElementById('wowBulkOff').addEventListener('click', () => wowSetProducts([...wowState.selected], false));
}


/**
 * My Market → Товары → «Синхронизировать с Ozon»: сначала обновляет список товаров Ozon
 * (как «↻ Каталог Ozon»), затем добавляет в My Market только новые — пачками.
 * Уже существующие товары My Market сервер не трогает (см. ozonToMyMarket.service.ts).
 */
async function runMyMarketOzonImport() {
  const btn = document.getElementById('mmOzonImportBtn');
  const label = btn.textContent;
  btn.disabled = true;
  try {
    btn.textContent = 'Смотрю товары на Ozon…';
    await api('/sync/ozon-catalog', { method: 'POST' });
    let cursor = null;
    let added = 0, noCat = 0, noPrice = 0;
    const unmapped = new Set();
    for (let i = 0; i < 200; i++) {
      btn.textContent = `Добавляю… ${added}`;
      const part = await api('/shop-admin/ozon-import', { method: 'POST', body: JSON.stringify({ cursor }) });
      added += part.added; noCat += part.addedWithoutCategory; noPrice += part.skippedNoPrice;
      (part.unmappedTypes || []).forEach((t) => unmapped.add(t));
      if (part.done || !part.nextCursor) break;
      cursor = part.nextCursor;
    }
    let msg = added
      ? `Добавлено новых товаров с Ozon: ${added}.`
      : 'Новых товаров на Ozon нет — всё уже есть в My Market.';
    if (added) {
      msg += `\n\nОни лежат на «Полках оптовиков» → «Без оптовика» (пока не в продаже): разложите по оптовикам и нажмите «В витрину».`;
      if (noCat) msg += `\nБез категории: ${noCat} — у них кнопка «Выбрать категорию»: откроется карточка, выберите категорию, подкатегорию и тип из каталога приложения.`;
    }
    if (noPrice) msg += `\n\nПропущено без цены на Ozon: ${noPrice}.`;
    if (unmapped.size) msg += `\nТипов Ozon без соответствия в словаре: ${unmapped.size} («Товары» → «Словарь типов Ozon → категория My Market»).`;
    alert(msg);
    try { await loadMyMarketProducts(); } catch (e) { console.warn(e); }
    try { await loadMmShelves(); } catch (e) { console.warn(e); }
  } catch (err) {
    alert('Ошибка синхронизации с Ozon: ' + err.message);
  } finally {
    btn.textContent = label;
    btn.disabled = false;
  }
}


// ---------------------------------------------------------------------------
// «Цена на Ozon»: цена продажи, старая (зачёркнутая) и минимальная для акций —
// меняются из админки и уходят на Ozon. Юнит-экономика — от цены продажи.
// ---------------------------------------------------------------------------
let ozonPriceProductId = null;

async function openOzonPriceDialog(productId) {
  const p = allProductsCache.find((x) => x.id === productId);
  const ov = document.getElementById('ozonPriceOverlay');
  const form = document.getElementById('ozonPriceForm');
  const st = document.getElementById('ozonPriceStatus');
  ozonPriceProductId = productId;
  form.reset();
  document.getElementById('ozonPriceName').textContent = p ? `${p.name} · offer_id ${p.ozonOfferId || '—'}` : '';
  st.textContent = 'Загружаю текущие цены с Ozon…';
  st.style.color = 'var(--text-faint)';
  ov.hidden = false;
  try {
    const d = await api(`/sync/ozon-price/${encodeURIComponent(productId)}`);
    if (ozonPriceProductId !== productId) return;
    form.elements.price.value = d.price ?? '';
    form.elements.oldPrice.value = d.oldPrice ?? '';
    form.elements.minPrice.value = d.minPrice ?? '';
    form.dataset.cur = JSON.stringify(d);
    st.textContent = d.sellingPrice && d.price && d.sellingPrice < d.price
      ? `Сейчас на Ozon продаётся по ${fmtMoney(d.sellingPrice)} (акция продавца).`
      : '';
  } catch (err) {
    st.textContent = 'Не удалось получить цены с Ozon: ' + err.message;
    st.style.color = 'var(--loss)';
  }
}

function closeOzonPriceDialog() {
  document.getElementById('ozonPriceOverlay').hidden = true;
  ozonPriceProductId = null;
}

(function wireOzonPriceDialog() {
  const ov = document.getElementById('ozonPriceOverlay');
  if (!ov) return;
  // Окно лежит в разметке раздела My Market; переносим его на уровень страницы,
  // иначе на «Товарах» (раздел My Market скрыт) оно открывается невидимым.
  document.body.appendChild(ov);
  document.getElementById('ozonPriceClose').addEventListener('click', closeOzonPriceDialog);
  document.getElementById('ozonPriceCancel').addEventListener('click', closeOzonPriceDialog);
  ov.addEventListener('click', (e) => { if (e.target === ov) closeOzonPriceDialog(); });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ozon-price]');
    if (b) { e.preventDefault(); openOzonPriceDialog(b.dataset.ozonPrice); }
  });
  document.getElementById('ozonPriceForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const st = document.getElementById('ozonPriceStatus');
    const id = ozonPriceProductId;
    if (!id) return;
    const price = Number(form.elements.price.value);
    const oldPrice = form.elements.oldPrice.value === '' ? 0 : Number(form.elements.oldPrice.value);
    const minPrice = form.elements.minPrice.value === '' ? null : Number(form.elements.minPrice.value);
    const fail = (m) => { st.textContent = m; st.style.color = 'var(--loss)'; };
    if (!(price > 0)) return fail('Укажите цену продажи');
    if (oldPrice && oldPrice <= price) return fail('Старая цена должна быть больше цены продажи (или оставьте пусто)');
    if (minPrice != null && minPrice > price) return fail('Минимальная цена не может быть больше цены продажи');
    let cur = {};
    try { cur = JSON.parse(form.dataset.cur || '{}'); } catch { cur = {}; }
    const lines = [`Цена продажи: ${cur.price ? fmtMoney(cur.price) + ' → ' : ''}${fmtMoney(price)}`];
    lines.push(`Старая цена: ${oldPrice ? fmtMoney(oldPrice) : 'нет'}`);
    if (minPrice != null) lines.push(`Минимальная для акций: ${fmtMoney(minPrice)}`);
    if (!confirm(`Поменять цену на Ozon?\n\n${lines.join('\n')}`)) return;
    const btn = document.getElementById('ozonPriceSave');
    btn.disabled = true;
    st.textContent = 'Отправляю на Ozon…';
    st.style.color = 'var(--text-faint)';
    try {
      await api(`/sync/ozon-price/${encodeURIComponent(id)}`, {
        method: 'POST',
        body: JSON.stringify({ price, oldPrice, ...(minPrice != null ? { minPrice } : {}) }),
      });
      closeOzonPriceDialog();
      const forecasts = await api('/analytics/forecast');
      productsForecastCache = new Map(forecasts.map((f) => [`${f.productId}:${f.marketplace}`, f]));
      wsPayout.cache.clear();
      try { renderWholesalerShelves(); } catch { /* полки перерисуются при открытии */ }
      try { renderProductsAdminTable(); } catch { /* общая таблица перерисуется при открытии */ }
      alert(`Цена отправлена на Ozon: ${fmtMoney(price)}. На витрине Ozon появится через несколько минут.`);
    } catch (err) {
      fail(err.message);
    } finally {
      btn.disabled = false;
    }
  });
})();


// ---------------------------------------------------------------------------
// «Закупки у оптовиков» (Товары → Полки оптовиков, справа сверху): сколько потрачено на
// закупку — общей суммой или по оптовику, за период из календаря. Только учёт.
// ---------------------------------------------------------------------------
const wsPur = { inited: false, from: null, to: null, cal: false, y: null, m: null, pickStart: null, data: null, wholesalers: [], editId: null, listOpen: false };

function wsPurMonthRange() {
  const [y, m] = wsAlmatyToday().split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: wsIso(y, m, 1), to: wsIso(y, m, last) };
}

function wsPurInitOnce() {
  if (wsPur.inited) return;
  const root = document.getElementById('wsPurchases');
  if (!root) return;
  wsPur.inited = true;
  const r = wsPurMonthRange();
  wsPur.from = r.from; wsPur.to = r.to;
  const form = document.getElementById('wsPurForm');
  form.elements.date.value = wsAlmatyToday();
  form.addEventListener('submit', wsPurSubmit);
  document.getElementById('wsPurCancelEdit').addEventListener('click', wsPurResetForm);
  root.addEventListener('click', wsPurClick);
  wsPurLoad();
}

function wsPurName(id) {
  if (!id || id === '__general__') return 'Общая';
  const w = wsPur.wholesalers.find((x) => x.id === id);
  return w ? `${w.firstName} ${w.lastName}`.trim() : 'Оптовик удалён';
}

async function wsPurLoad() {
  const st = document.getElementById('wsPurStatus');
  try {
    const [data, ws] = await Promise.all([
      api(`/wholesalers/purchases?${qs({ from: wsPur.from, to: wsPur.to })}`),
      wsPur.wholesalers.length ? Promise.resolve(null) : api('/wholesalers'),
    ]);
    wsPur.data = data;
    if (ws) {
      wsPur.wholesalers = ws.wholesalers || [];
      const sel = document.getElementById('wsPurForm').elements.wholesalerId;
      const mpName = { KASPI: 'Kaspi', OZON: 'Ozon', WB: 'WB', TEEZ: 'Tez', APP: 'My Market' };
      sel.innerHTML = '<option value="">Общая (без оптовика)</option>' + wsPur.wholesalers
        .map((w) => `<option value="${wsEsc(w.id)}">${wsEsc(`${w.firstName} ${w.lastName}`.trim())}${mpName[w.marketplace] ? ` · ${mpName[w.marketplace]}` : ''}</option>`).join('');
    }
    st.textContent = '';
    wsPurRender();
  } catch (err) {
    st.textContent = 'Не удалось загрузить закупки: ' + err.message;
    st.style.color = 'var(--loss)';
  }
}

function wsPurCalHtml() {
  const fmtD = (iso) => { const [y, m, d] = String(iso || '').split('-'); return d ? `${d}.${m}.${y}` : ''; };
  const label = wsPur.cal && wsPur.pickStart ? `с ${fmtD(wsPur.pickStart)} — выберите конец`
    : wsPur.from === '2000-01-01' ? 'Всё время' : `${fmtD(wsPur.from)} — ${fmtD(wsPur.to)}`;
  const head = `<button type="button" class="btn btn--ghost" data-pur-cal-toggle style="width:100%;margin:0 0 8px;justify-content:space-between;display:flex">📅 ${label}<span>${wsPur.cal ? '▴' : '▾'}</span></button>`;
  if (!wsPur.cal) return head;
  if (wsPur.y == null) { const [y, m] = wsPur.from.split('-').map(Number); wsPur.y = y; wsPur.m = m; }
  const y = wsPur.y, m = wsPur.m;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const firstDow = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const today = wsAlmatyToday();
  const a = wsPur.pickStart || wsPur.from;
  const b = wsPur.pickStart || wsPur.to;
  let cells = '';
  for (let i = 0; i < firstDow; i++) cells += '<span></span>';
  for (let d = 1; d <= last; d++) {
    const iso = wsIso(y, m, d);
    const inRange = iso >= a && iso <= b;
    const edge = iso === a || iso === b;
    const style = `padding:5px 0;border-radius:6px;border:0;cursor:pointer;font-size:12px;${inRange ? `background:${edge ? '#2563eb' : '#dbeafe'};color:${edge ? '#fff' : '#1e3a8a'};` : 'background:transparent;'}${iso === today ? 'outline:1px solid #2563eb;' : ''}`;
    cells += `<button type="button" data-pur-cal-day="${iso}" style="${style}">${d}</button>`;
  }
  const dow = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((x) => `<span style="font-size:10.5px;color:var(--text-faint);text-align:center">${x}</span>`).join('');
  return `${head}
    <div style="border:1px solid var(--border);border-radius:8px;padding:8px;margin:-4px 0 10px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <button type="button" class="btn btn--ghost" data-pur-cal-nav="-1" style="padding:2px 10px">‹</button>
        <b>${WS_MONTHS[m - 1]} ${y}</b>
        <button type="button" class="btn btn--ghost" data-pur-cal-nav="1" style="padding:2px 10px">›</button>
      </div>
      <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:2px;text-align:center">${dow}${cells}</div>
      <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
        <button type="button" class="btn btn--ghost" data-pur-cal-quick="month" style="padding:3px 8px;font-size:11.5px">Весь месяц</button>
        <button type="button" class="btn btn--ghost" data-pur-cal-quick="year" style="padding:3px 8px;font-size:11.5px">Весь ${y} год</button>
        <button type="button" class="btn btn--ghost" data-pur-cal-quick="all" style="padding:3px 8px;font-size:11.5px">Всё время</button>
      </div>
      <div style="font-size:10.5px;color:var(--text-faint);margin-top:6px">Нажмите день начала, потом день конца.</div>
    </div>`;
}

function wsPurRender() {
  document.getElementById('wsPurCal').innerHTML = wsPurCalHtml();
  const d = wsPur.data;
  if (!d) return;
  const totals = document.getElementById('wsPurTotals');
  const per = Object.entries(d.byWholesaler || {}).sort((a, b) => b[1] - a[1]);
  totals.innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
      <div style="background:var(--surface-2,#f6f6f4);border-radius:8px;padding:8px 10px"><div style="font-size:11.5px;color:var(--text-muted)">Потрачено за период</div><div style="font-size:18px;font-weight:700">${fmtMoney(d.totalPeriod)}</div></div>
      <div style="background:var(--surface-2,#f6f6f4);border-radius:8px;padding:8px 10px"><div style="font-size:11.5px;color:var(--text-muted)">Всего за всё время</div><div style="font-size:18px;font-weight:700">${fmtMoney(d.totalAll)}</div></div>
    </div>
    ${per.length ? `<table style="width:100%;margin-top:8px;font-size:12.5px;border-collapse:collapse">${per.map(([id, sum]) => `<tr><td style="padding:3px 0;color:var(--text-muted)">${wsEsc(wsPurName(id))}</td><td style="padding:3px 0;text-align:right;font-weight:600">${fmtMoney(sum)}</td></tr>`).join('')}</table>` : '<div style="font-size:12px;color:var(--text-faint);margin-top:8px">За этот период закупок нет.</div>'}`;
  const list = document.getElementById('wsPurList');
  const items = d.items || [];
  if (!items.length) { list.innerHTML = ''; return; }
  const fmtD = (iso) => { const [, m, dd] = String(iso).split('-'); return `${dd}.${m}`; };
  list.innerHTML = `
    <button type="button" class="link-btn" data-pur-list-toggle style="margin-top:8px;font-size:12.5px">${wsPur.listOpen ? '▴ Скрыть записи' : `▾ Показать записи (${items.length})`}</button>
    ${wsPur.listOpen ? `<div style="margin-top:4px;max-height:280px;overflow:auto">${items.map((it) => `
      <div style="display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--border)">
        <div style="min-width:0"><span style="color:var(--text-faint)">${fmtD(it.date)}</span> · ${wsEsc(wsPurName(it.wholesalerId))}${it.shipExtra ? ' <span style="font-size:11px;background:#e0f2fe;color:#0369a1;border-radius:6px;padding:0 5px">+ к Ozon</span>' : ''}${it.note ? `<div style="font-size:11.5px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis">${wsEsc(it.note)}</div>` : ''}</div>
        <div style="white-space:nowrap">${fmtMoney(it.amount)}
          <button type="button" class="link-btn" data-pur-edit="${wsEsc(it.id)}" title="Изменить" style="color:var(--accent)">✎</button>
          <button type="button" class="link-btn" data-pur-del="${wsEsc(it.id)}" title="Удалить" style="color:var(--loss)">🗑</button>
        </div>
      </div>`).join('')}</div>` : ''}`;
}

function wsPurResetForm() {
  const form = document.getElementById('wsPurForm');
  form.reset();
  form.elements.date.value = wsAlmatyToday();
  wsPur.editId = null;
  document.getElementById('wsPurSubmit').textContent = '+ Добавить';
  document.getElementById('wsPurCancelEdit').hidden = true;
}

async function wsPurSubmit(e) {
  e.preventDefault();
  const form = e.target;
  const st = document.getElementById('wsPurStatus');
  const amount = Number(form.elements.amount.value);
  if (!(amount > 0)) { st.textContent = 'Укажите сумму больше 0'; st.style.color = 'var(--loss)'; return; }
  const body = {
    amount,
    wholesalerId: form.elements.wholesalerId.value || null,
    note: form.elements.note.value.trim() || null,
    date: form.elements.date.value || undefined,
    shipExtra: !!form.elements.shipExtra.checked,
  };
  const btn = document.getElementById('wsPurSubmit');
  btn.disabled = true;
  try {
    if (wsPur.editId) await api(`/wholesalers/purchases/${encodeURIComponent(wsPur.editId)}`, { method: 'PUT', body: JSON.stringify(body) });
    else await api('/wholesalers/purchases', { method: 'POST', body: JSON.stringify(body) });
    st.textContent = wsPur.editId ? 'Сохранено' : `Добавлено: ${fmtMoney(amount)}`;
    st.style.color = 'var(--gain, #16a34a)';
    wsPurResetForm();
    await wsPurLoad();
    if (body.shipExtra && typeof wsShipLoad === 'function') wsShipLoad();
  } catch (err) {
    st.textContent = err.message; st.style.color = 'var(--loss)';
  } finally { btn.disabled = false; }
}

async function wsPurClick(e) {
  const t = e.target.closest('[data-pur-cal-toggle],[data-pur-cal-nav],[data-pur-cal-day],[data-pur-cal-quick],[data-pur-list-toggle],[data-pur-edit],[data-pur-del]');
  if (!t) return;
  e.preventDefault();
  if (t.dataset.purCalToggle !== undefined) { wsPur.cal = !wsPur.cal; wsPur.pickStart = null; return wsPurRender(); }
  if (t.dataset.purCalNav) {
    wsPur.m += Number(t.dataset.purCalNav);
    if (wsPur.m < 1) { wsPur.m = 12; wsPur.y -= 1; }
    if (wsPur.m > 12) { wsPur.m = 1; wsPur.y += 1; }
    return wsPurRender();
  }
  if (t.dataset.purCalDay) {
    if (!wsPur.pickStart) { wsPur.pickStart = t.dataset.purCalDay; return wsPurRender(); }
    [wsPur.from, wsPur.to] = [wsPur.pickStart, t.dataset.purCalDay].sort();
    wsPur.pickStart = null; wsPur.cal = false;
    return wsPurLoad();
  }
  if (t.dataset.purCalQuick) {
    const q = t.dataset.purCalQuick;
    const last = new Date(Date.UTC(wsPur.y, wsPur.m, 0)).getUTCDate();
    if (q === 'month') { wsPur.from = wsIso(wsPur.y, wsPur.m, 1); wsPur.to = wsIso(wsPur.y, wsPur.m, last); }
    else if (q === 'year') { wsPur.from = `${wsPur.y}-01-01`; wsPur.to = `${wsPur.y}-12-31`; }
    else { wsPur.from = '2000-01-01'; wsPur.to = '2100-12-31'; }
    wsPur.pickStart = null; wsPur.cal = false;
    return wsPurLoad();
  }
  if (t.dataset.purListToggle !== undefined) { wsPur.listOpen = !wsPur.listOpen; return wsPurRender(); }
  if (t.dataset.purEdit) {
    const it = (wsPur.data?.items || []).find((x) => x.id === t.dataset.purEdit);
    if (!it) return;
    const form = document.getElementById('wsPurForm');
    form.elements.amount.value = it.amount;
    form.elements.wholesalerId.value = it.wholesalerId || '';
    form.elements.note.value = it.note || '';
    form.elements.date.value = it.date;
    form.elements.shipExtra.checked = !!it.shipExtra;
    wsPur.editId = it.id;
    document.getElementById('wsPurSubmit').textContent = 'Сохранить';
    document.getElementById('wsPurCancelEdit').hidden = false;
    form.elements.amount.focus();
    return;
  }
  if (t.dataset.purDel) {
    const it = (wsPur.data?.items || []).find((x) => x.id === t.dataset.purDel);
    if (!it || !confirm(`Удалить закупку ${fmtMoney(it.amount)} (${wsPurName(it.wholesalerId)}, ${it.date})?`)) return;
    try {
      await api(`/wholesalers/purchases/${encodeURIComponent(it.id)}`, { method: 'DELETE' });
      if (wsPur.editId === it.id) wsPurResetForm();
      await wsPurLoad();
    } catch (err) {
      alert('Не удалось удалить: ' + err.message);
    }
  }
}


// =====================================================================
// My Market → «Курьеры и креаторы» → Креаторы (My Market Live, шаг 1):
// заявки из приложения, одобрение с процентом, список креаторов (процент, вкл/выкл).
// =====================================================================
let mmPeopleView = 'couriers';
let mmCreatorTab = 'pending';
let mmCreatorRows = [];

const MM_CREATOR_ANSWER_LABELS = {
  ageRange: 'Возраст', language: 'Язык эфиров', socials: 'Соцсети', followers: 'Подписчики',
  experience: 'Опыт обзоров/продаж', phoneModel: 'Телефон', equipment: 'Штатив / свет', stableInternet: 'Стабильный интернет',
  hoursPerWeek: 'Часов в неделю', timeOfDay: 'Удобное время', format: 'Формат', interests: 'Интересные товары',
  kids: 'Дети', motivation: 'Почему хочет стать креатором',
};

async function loadMmCreators() {
  const status = document.getElementById('mmCreatorStatus');
  status.textContent = 'Загружаю…';
  try {
    if (mmCreatorTab === 'creators') {
      const r = await api('/shop-admin/creators');
      mmCreatorRows = Array.isArray(r) ? r : r.items;
      if (!Array.isArray(r)) mmLiveShopCats = r.shopCategories || mmLiveShopCats;
    }
    else if (mmCreatorTab === 'videos') mmCreatorRows = await api('/shop-admin/live/videos?status=pending');
    else if (mmCreatorTab === 'published') mmCreatorRows = await api('/shop-admin/live/videos?status=published');
    else if (mmCreatorTab === 'streams') {
      const r = await api('/shop-admin/live/streams');
      mmCreatorRows = Array.isArray(r) ? r : r.items;
      mmLiveStreamCats = Array.isArray(r) ? [] : (r.categories || []);
    }
    else if (mmCreatorTab === 'livebanners') mmCreatorRows = (await api('/shop-admin/live/banners')).items;
    else if (mmCreatorTab === 'livegifts') {
      const [g, c] = await Promise.all([api('/shop-admin/live/gifts'), api('/shop-admin/live/gifts/creators')]);
      mmCreatorRows = g.items;
      mmLiveGiftDaily = g.daily;
      mmLiveGiftCreators = c;
    }
    else if (mmCreatorTab === 'livecats') {
      const r = await api('/shop-admin/live/categories');
      mmCreatorRows = r.items;
      mmLiveShopCats = r.shopCategories;
    }
    else mmCreatorRows = await api(`/shop-admin/creators/applications?status=${mmCreatorTab === 'rejected' ? 'rejected' : 'pending'}`);
    status.textContent = '';
  } catch (err) {
    mmCreatorRows = [];
    status.textContent = `Ошибка: ${err.message}`;
  }
  renderMmCreators();
}

function mmCreatorDate(v) {
  return v ? new Date(v).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '—';
}

function renderMmCreators() {
  const table = document.getElementById('mmCreatorTable');
  const q = (document.getElementById('mmCreatorSearch').value || '').trim().toLowerCase();
  const rows = mmCreatorRows.filter((r) => !q || [r.name, r.phone, r.city, r.code, r.title, r.creatorName].some((v) => String(v || '').toLowerCase().includes(q)));
  const thead = table.querySelector('thead');
  const tbody = table.querySelector('tbody');

  if (mmCreatorTab === 'videos' || mmCreatorTab === 'published') {
    const pendingTab = mmCreatorTab === 'videos';
    thead.innerHTML = '<tr><th>Дата</th><th>Креатор</th><th>Название</th><th>Видео</th><th>Товары (артикулы)</th><th class="num">Просмотры</th><th class="num">Лайки</th><th></th></tr>';
    tbody.innerHTML = rows.length ? rows.map((v) => `
      <tr>
        <td>${mmCreatorDate(v.createdAt)}</td>
        <td>${mmEsc(v.creatorName)}</td>
        <td>${mmEsc(v.title)}</td>
        <td><video src="${mmEsc(v.videoUrl)}" controls preload="metadata" style="width:120px;max-height:200px;border-radius:8px;background:#000"></video></td>
        <td>${(v.skus || []).map(mmEsc).join(', ')}</td>
        <td class="num">${v.views}</td>
        <td class="num">${v.likes}</td>
        <td style="white-space:nowrap">
          ${pendingTab ? `<button class="link-btn" data-video-status="published" data-video-id="${v.id}" style="color:var(--accent)">Опубликовать</button>` : ''}
          <button class="link-btn" data-video-status="hidden" data-video-id="${v.id}" style="color:var(--loss)">Скрыть</button>
        </td>
      </tr>`).join('') : `<tr><td colspan="8" style="color:var(--text-faint)">${pendingTab ? 'Видео на проверке нет' : 'Опубликованных видео нет'}</td></tr>`;
    tbody.querySelectorAll('[data-video-status]').forEach((b) => b.addEventListener('click', async () => {
      try {
        await api(`/shop-admin/live/videos/${b.dataset.videoId}/status`, { method: 'POST', body: JSON.stringify({ status: b.dataset.videoStatus }) });
        loadMmCreators();
      } catch (err) { alert(err.message); }
    }));
    return;
  }

  if (mmCreatorTab === 'livecats') { renderMmLiveCats(thead, tbody); return; }
  if (mmCreatorTab === 'livebanners') { renderMmLiveBanners(thead, tbody); return; }
  if (mmCreatorTab === 'livegifts') { renderMmLiveGifts(thead, tbody); return; }

  if (mmCreatorTab === 'streams') { renderMmLiveStreams(thead, tbody, rows); return; }

  if (mmCreatorTab === 'creators') {
    thead.innerHTML = '<tr><th>Имя</th><th>Телефон</th><th>Код</th><th>Процент с продаж</th><th>Статус</th><th>Видео без проверки</th><th>Тип</th><th>Раздел в Live</th><th>Рекомендовать</th><th class="num">Подарки, монет</th><th>С какого числа</th></tr>';
    tbody.innerHTML = rows.length ? rows.map((c) => `
      <tr>
        <td style="white-space:nowrap">${c.avatarUrl ? `<img src="${mmEsc(c.avatarUrl)}" alt="" style="width:28px;height:28px;border-radius:50%;object-fit:cover;vertical-align:middle;margin-right:6px" />` : ''}${mmEsc(c.name)}</td>
        <td>+${mmEsc(c.phone)}<div style="font-size:12px;color:var(--text-muted)">${c.requisitesValue ? `${c.requisitesType === 'card' ? 'Карта' : 'Kaspi'}: ${mmEsc(c.requisitesValue)}` : 'реквизитов нет'}</div></td>
        <td><b>${mmEsc(c.code)}</b></td>
        <td>
          <input type="number" min="1" max="50" step="0.5" value="${c.percent}" data-creator-percent="${c.id}" style="width:70px" /> %
          <button class="link-btn" data-creator-save="${c.id}">Сохранить</button>
        </td>
        <td>
          ${c.active ? '<span style="color:var(--accent);font-weight:600">● Активен</span>' : '<span style="color:var(--loss)">● Выключен</span>'}
          <button class="link-btn" data-creator-toggle="${c.id}" data-active="${c.active ? '1' : '0'}">${c.active ? 'Выключить' : 'Включить'}</button>
        </td>
        <td><label style="cursor:pointer"><input type="checkbox" data-creator-auto="${c.id}" ${c.autoPublish ? 'checked' : ''} /> сразу в ленту</label></td>
        <td style="min-width:170px">
          <select data-creator-kind="${c.id}">
            <option value="creator" ${c.kind !== 'seller' ? 'selected' : ''}>Креатор (любые товары)</option>
            <option value="seller" ${c.kind === 'seller' ? 'selected' : ''}>Продавец ИП/ТОО (свои товары)</option>
          </select>
          ${c.kind === 'seller' ? `
            <div style="font-size:12px;margin-top:4px">${mmEsc(c.companyName || 'Название не указано')}${c.bin ? ` · БИН ${mmEsc(c.bin)}` : ''}
              <button class="link-btn" data-seller-edit="${c.id}">изменить</button></div>
            <button class="btn btn--ghost" data-seller-products="${c.id}" style="padding:3px 10px;margin-top:4px">Товары продавца (${c.productsCount || 0})</button>` : ''}
        </td>
        <td>
          <select data-creator-cat="${c.id}" style="max-width:170px">
            <option value="">— сам по товарам —</option>
            ${(mmLiveShopCats || []).map((x) => `<option value="${mmEsc(x)}" ${c.category === x ? 'selected' : ''}>${mmEsc(x)}</option>`).join('')}
          </select>
        </td>
        <td><label style="cursor:pointer"><input type="checkbox" data-creator-featured="${c.id}" ${c.featured ? 'checked' : ''} /> в топ</label></td>
        <td class="num">${c.giftCoins ?? 0}</td>
        <td>${mmCreatorDate(c.createdAt)}</td>
      </tr>`).join('') : '<tr><td colspan="11" style="color:var(--text-faint)">Креаторов пока нет</td></tr>';
  } else {
    const pending = mmCreatorTab === 'pending';
    thead.innerHTML = `<tr><th>Дата</th><th>Имя</th><th>Телефон</th><th>Город</th><th>Формат</th><th>Подписчики</th><th>Пробное видео</th><th></th><th>${pending ? 'Решение' : 'Причина'}</th></tr>`;
    tbody.innerHTML = rows.length ? rows.map((a) => {
      const ans = a.answers || {};
      const video = a.trialVideoUrl ? `<a href="${mmEsc(a.trialVideoUrl)}" target="_blank" rel="noopener">▶ Смотреть</a>` : '<span style="color:var(--text-faint)">нет</span>';
      const decision = pending
        ? `<input type="number" min="1" max="50" step="0.5" value="7" data-app-percent="${a.id}" style="width:62px" title="Процент с продаж" /> %
           <button class="link-btn" data-capp-approve="${a.id}" style="color:var(--accent)">Одобрить</button>
           <button class="link-btn" data-capp-reject="${a.id}" style="color:var(--loss)">Отказать</button>`
        : `${mmEsc(a.rejectReason || '—')} <button class="link-btn" data-capp-reopen="${a.id}">Вернуть в заявки</button>`;
      return `
        <tr>
          <td>${mmCreatorDate(a.createdAt)}</td>
          <td>${mmEsc(a.name)}</td>
          <td>+${mmEsc(a.phone)}</td>
          <td>${mmEsc(a.city)}</td>
          <td>${mmEsc(ans.format || '—')}</td>
          <td>${mmEsc(ans.followers || '—')}</td>
          <td>${video}</td>
          <td><button class="link-btn" data-capp-card="${a.id}">Анкета</button></td>
          <td style="white-space:nowrap">${decision}</td>
        </tr>`;
    }).join('') : `<tr><td colspan="9" style="color:var(--text-faint)">${pending ? 'Новых заявок нет' : 'Отклонённых нет'}</td></tr>`;
  }

  tbody.querySelectorAll('[data-capp-card]').forEach((b) => b.addEventListener('click', () => openMmCreatorCard(b.dataset.cappCard)));
  tbody.querySelectorAll('[data-capp-approve]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.cappApprove;
    const percent = Number(tbody.querySelector(`[data-app-percent="${id}"]`)?.value);
    if (!(percent >= 1 && percent <= 50)) { alert('Процент — от 1 до 50'); return; }
    b.disabled = true;
    try {
      const c = await api(`/shop-admin/creators/applications/${id}/approve`, { method: 'POST', body: JSON.stringify({ percent }) });
      document.getElementById('mmCreatorStatus').textContent = `Одобрено: ${c.name}, код ${c.code}, ${c.percent}%`;
      loadMmCreators();
    } catch (err) { alert(err.message); b.disabled = false; }
  }));
  tbody.querySelectorAll('[data-capp-reject]').forEach((b) => b.addEventListener('click', async () => {
    const reason = prompt('Причина отказа (необязательно):', '');
    if (reason === null) return;
    try {
      await api(`/shop-admin/creators/applications/${b.dataset.cappReject}/reject`, { method: 'POST', body: JSON.stringify({ reason }) });
      loadMmCreators();
    } catch (err) { alert(err.message); }
  }));
  tbody.querySelectorAll('[data-capp-reopen]').forEach((b) => b.addEventListener('click', async () => {
    try {
      await api(`/shop-admin/creators/applications/${b.dataset.cappReopen}/reopen`, { method: 'POST', body: '{}' });
      loadMmCreators();
    } catch (err) { alert(err.message); }
  }));
  tbody.querySelectorAll('[data-creator-save]').forEach((b) => b.addEventListener('click', async () => {
    const id = b.dataset.creatorSave;
    const percent = Number(tbody.querySelector(`[data-creator-percent="${id}"]`)?.value);
    if (!(percent >= 1 && percent <= 50)) { alert('Процент — от 1 до 50'); return; }
    try {
      await api(`/shop-admin/creators/${id}`, { method: 'PATCH', body: JSON.stringify({ percent }) });
      document.getElementById('mmCreatorStatus').textContent = `Процент сохранён: ${percent}%`;
      loadMmCreators();
    } catch (err) { alert(err.message); }
  }));
  tbody.querySelectorAll('[data-creator-kind]').forEach((sel) => sel.addEventListener('change', async () => {
    const id = sel.dataset.creatorKind;
    const body = { kind: sel.value };
    if (sel.value === 'seller') {
      const c = mmCreatorRows.find((x) => x.id === id) || {};
      const company = prompt('Название продавца (например, «ИП Иванов» или «ТОО Ромашка»):', c.companyName || '');
      if (company === null) { sel.value = 'creator'; return; }
      const bin = prompt('ИИН/БИН продавца (12 цифр):', c.bin || '');
      if (bin === null) { sel.value = 'creator'; return; }
      body.companyName = company; body.bin = bin;
    }
    try {
      await api(`/shop-admin/creators/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      document.getElementById('mmCreatorStatus').textContent = sel.value === 'seller' ? 'Теперь это продавец: в эфире — только его товары. Закрепите за ним товары кнопкой «Товары продавца».' : 'Теперь это креатор: в эфире — любые товары приложения';
      loadMmCreators();
    } catch (err) { alert(err.message); loadMmCreators(); }
  }));
  tbody.querySelectorAll('[data-seller-edit]').forEach((b) => b.addEventListener('click', async () => {
    const c = mmCreatorRows.find((x) => x.id === b.dataset.sellerEdit) || {};
    const company = prompt('Название продавца:', c.companyName || '');
    if (company === null) return;
    const bin = prompt('ИИН/БИН (12 цифр):', c.bin || '');
    if (bin === null) return;
    try { await api(`/shop-admin/creators/${c.id}`, { method: 'PATCH', body: JSON.stringify({ companyName: company, bin }) }); loadMmCreators(); } catch (err) { alert(err.message); }
  }));
  tbody.querySelectorAll('[data-seller-products]').forEach((b) => b.addEventListener('click', () => {
    const c = mmCreatorRows.find((x) => x.id === b.dataset.sellerProducts);
    if (c) mmOpenSellerProducts(c);
  }));
  tbody.querySelectorAll('[data-creator-cat]').forEach((b) => b.addEventListener('change', async () => {
    try {
      await api(`/shop-admin/creators/${b.dataset.creatorCat}`, { method: 'PATCH', body: JSON.stringify({ category: b.value }) });
      document.getElementById('mmCreatorStatus').textContent = b.value ? `Раздел в Live: ${b.value}` : 'Раздел считается сам — по товарам креатора';
    } catch (err) { alert(err.message); }
  }));
  tbody.querySelectorAll('[data-creator-featured]').forEach((b) => b.addEventListener('change', async () => {
    try {
      await api(`/shop-admin/creators/${b.dataset.creatorFeatured}`, { method: 'PATCH', body: JSON.stringify({ featured: b.checked }) });
      document.getElementById('mmCreatorStatus').textContent = b.checked ? 'Креатор первым в «Топ креаторов» Live' : 'Креатор в топе по подписчикам и продажам';
    } catch (err) { alert(err.message); b.checked = !b.checked; }
  }));
  tbody.querySelectorAll('[data-creator-auto]').forEach((b) => b.addEventListener('change', async () => {
    try {
      await api(`/shop-admin/creators/${b.dataset.creatorAuto}`, { method: 'PATCH', body: JSON.stringify({ autoPublish: b.checked }) });
      document.getElementById('mmCreatorStatus').textContent = b.checked ? 'Видео этого креатора будут сразу в ленте' : 'Видео этого креатора — сначала на проверку';
    } catch (err) { alert(err.message); b.checked = !b.checked; }
  }));
  tbody.querySelectorAll('[data-creator-toggle]').forEach((b) => b.addEventListener('click', async () => {
    const active = b.dataset.active !== '1';
    try {
      await api(`/shop-admin/creators/${b.dataset.creatorToggle}`, { method: 'PATCH', body: JSON.stringify({ active }) });
      loadMmCreators();
    } catch (err) { alert(err.message); }
  }));
}

function openMmCreatorCard(id) {
  const a = mmCreatorRows.find((r) => r.id === id);
  if (!a) return;
  const ans = a.answers || {};
  const lines = Object.entries(MM_CREATOR_ANSWER_LABELS)
    .filter(([k]) => ans[k] !== undefined && ans[k] !== '' && !(Array.isArray(ans[k]) && !ans[k].length))
    .map(([k, label]) => `<tr><td style="color:var(--text-muted);width:40%">${label}</td><td>${mmEsc(Array.isArray(ans[k]) ? ans[k].join(', ') : ans[k])}</td></tr>`)
    .join('');
  const consents = ans.consents ? `Согласия: персональные данные ✓, правила ✓, 18+ ✓ (${mmCreatorDate(ans.consents.at)})` : '';
  document.getElementById('mmCreatorCardBody').innerHTML = `
    <p><b>${mmEsc(a.name)}</b> · +${mmEsc(a.phone)} · ${mmEsc(a.city)}</p>
    ${a.trialVideoUrl ? `<video src="${mmEsc(a.trialVideoUrl)}" controls style="width:100%;max-height:360px;border-radius:10px;background:#000"></video>` : '<p class="panel__hint">Пробного видео нет</p>'}
    <table class="table" style="margin-top:10px"><tbody>${lines || '<tr><td>Анкета пустая</td></tr>'}</tbody></table>
    <p class="panel__hint">${consents}</p>`;
  document.getElementById('mmCreatorCardOverlay').hidden = false;
}


// ---- Вкладки Live (как у Coupang Live): название + разделы каталога ----
let mmLiveShopCats = [];
let mmLiveCatEditId = null;

function renderMmLiveCats(thead, tbody) {
  const edit = mmCreatorRows.find((c) => c.id === mmLiveCatEditId) || null;
  const checked = new Set(edit ? edit.categories : []);
  thead.innerHTML = '<tr><th>Порядок</th><th>Вкладка</th><th>Разделы каталога</th><th>Показ</th><th></th></tr>';
  // Быстрый способ: галочка у раздела = вкладка с тем же названием, сохраняется сразу.
  const single = new Map(mmCreatorRows.filter((c) => c.categories.length === 1 && c.title === c.categories[0]).map((c) => [c.categories[0], c]));
  const quick = `
    <tr><td colspan="5" style="background:#fff7ec">
      <b>Быстро:</b> поставьте галочку — раздел сразу станет вкладкой в приложении после «Шортс». Снимите — вкладка уберётся.
      <div style="display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:8px">
        ${mmLiveShopCats.map((c) => `<label style="cursor:pointer;font-size:13px"><input type="checkbox" data-livecat-quick="${mmEsc(c)}" ${single.has(c) ? 'checked' : ''} /> ${mmEsc(c)}</label>`).join('')}
      </div>
      <p class="panel__hint" style="margin:8px 0 0">Нужна одна вкладка из нескольких разделов (например «Для дома» = Дом и сад + Мебель + Бытовая химия)? Используйте форму ниже и нажмите «Добавить вкладку».</p>
    </td></tr>`;
  const form = quick + `
    <tr><td colspan="5" style="background:var(--surface-2, #faf8f4)">
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
        <label>Название вкладки<input type="text" id="mmLiveCatTitle" maxlength="40" value="${mmEsc(edit?.title || '')}" placeholder="Например: Красота" style="width:200px" /></label>
        <label>Порядок<input type="number" id="mmLiveCatSort" min="0" max="1000" value="${edit?.sort ?? (mmCreatorRows.length + 1)}" style="width:70px" /></label>
        <label style="cursor:pointer"><input type="checkbox" id="mmLiveCatActive" ${edit ? (edit.active ? 'checked' : '') : 'checked'} /> показывать</label>
        <button class="btn" id="mmLiveCatSave">${edit ? 'Сохранить' : 'Добавить вкладку'}</button>
        ${edit ? '<button class="btn btn--ghost" id="mmLiveCatCancel">Отмена</button>' : ''}
      </div>
      <p class="panel__hint" style="margin:8px 0 4px">Какие разделы каталога входят во вкладку — эфиры и видео с этими товарами появятся в ней сами:</p>
      <div style="display:flex;flex-wrap:wrap;gap:6px 14px">
        ${mmLiveShopCats.map((c) => `<label style="cursor:pointer;font-size:13px"><input type="checkbox" data-livecat-shop="${mmEsc(c)}" ${checked.has(c) ? 'checked' : ''} /> ${mmEsc(c)}</label>`).join('')}
      </div>
    </td></tr>`;
  const rows = mmCreatorRows.map((c) => `
    <tr>
      <td>${c.sort}</td>
      <td><b>${mmEsc(c.title)}</b><br><span style="color:var(--text-faint);font-size:11px">ID: <code>${mmEsc(c.id)}</code></span></td>
      <td>${c.categories.map(mmEsc).join(', ')}</td>
      <td>${c.active ? '<span style="color:var(--accent)">● да</span>' : '<span style="color:var(--text-faint)">скрыта</span>'}</td>
      <td style="white-space:nowrap">
        <button class="link-btn" data-livecat-edit="${c.id}">Изменить</button>
        <button class="link-btn" data-livecat-del="${c.id}" style="color:var(--loss)">Удалить</button>
      </td>
    </tr>`).join('');
  tbody.innerHTML = form + (rows || '<tr><td colspan="5" style="color:var(--text-faint)">Вкладок пока нет. В приложении будут только «Главная · Анонсы · Шортс».</td></tr>');

  document.getElementById('mmLiveCatSave').addEventListener('click', async () => {
    const body = {
      title: document.getElementById('mmLiveCatTitle').value.trim(),
      sort: Number(document.getElementById('mmLiveCatSort').value) || 0,
      active: document.getElementById('mmLiveCatActive').checked,
      categories: [...tbody.querySelectorAll('[data-livecat-shop]:checked')].map((x) => x.dataset.livecatShop),
    };
    if (!body.title && body.categories.length) body.title = body.categories[0];
    if (!body.categories.length) { alert('Отметьте хотя бы один раздел каталога'); return; }
    try {
      if (edit) await api(`/shop-admin/live/categories/${edit.id}`, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/shop-admin/live/categories', { method: 'POST', body: JSON.stringify(body) });
      mmLiveCatEditId = null;
      document.getElementById('mmCreatorStatus').textContent = 'Вкладка сохранена — в приложении появится в течение минуты';
      loadMmCreators();
    } catch (err) { alert(err.message); }
  });
  tbody.querySelectorAll('[data-livecat-quick]').forEach((cb) => cb.addEventListener('change', async () => {
    const section = cb.dataset.livecatQuick;
    const status = document.getElementById('mmCreatorStatus');
    cb.disabled = true;
    try {
      if (cb.checked) {
        const sort = mmCreatorRows.reduce((m, c) => Math.max(m, Number(c.sort) || 0), 0) + 1;
        await api('/shop-admin/live/categories', { method: 'POST', body: JSON.stringify({ title: section, categories: [section], sort, active: true }) });
        status.textContent = `Вкладка «${section}» добавлена — в приложении появится в течение минуты`;
      } else {
        const row = single.get(section);
        if (row) await api(`/shop-admin/live/categories/${row.id}`, { method: 'DELETE' });
        status.textContent = `Вкладка «${section}» убрана`;
      }
      loadMmCreators();
    } catch (err) {
      cb.checked = !cb.checked;
      cb.disabled = false;
      alert(err.message);
    }
  }));
  document.getElementById('mmLiveCatCancel')?.addEventListener('click', () => { mmLiveCatEditId = null; renderMmCreators(); });
  tbody.querySelectorAll('[data-livecat-edit]').forEach((b) => b.addEventListener('click', () => { mmLiveCatEditId = b.dataset.livecatEdit; renderMmCreators(); }));
  tbody.querySelectorAll('[data-livecat-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Удалить вкладку? Видео и эфиры останутся.')) return;
    try { await api(`/shop-admin/live/categories/${b.dataset.livecatDel}`, { method: 'DELETE' }); loadMmCreators(); } catch (err) { alert(err.message); }
  }));
}


// ---- Баннеры Live (как у Coupang Live): карусель сверху, количество не ограничено ----
let mmLiveBannerEditId = null;
let mmLiveBannerImage = '';
const MM_LIVE_LINK_LABELS = { '': 'Без перехода', stream: 'Эфир / повтор (ID эфира)', sku: 'Товар (артикул)', category: 'Вкладка Live (ID вкладки)' };

function renderMmLiveBanners(thead, tbody) {
  const edit = mmCreatorRows.find((b) => b.id === mmLiveBannerEditId) || null;
  if (edit && !mmLiveBannerImage) mmLiveBannerImage = edit.imageUrl;
  thead.innerHTML = '<tr><th>Порядок</th><th>Баннер</th><th>Текст</th><th>Переход</th><th>Показ</th><th></th></tr>';
  const opts = Object.entries(MM_LIVE_LINK_LABELS).map(([k, v]) => `<option value="${k}" ${(edit?.linkType || '') === k ? 'selected' : ''}>${v}</option>`).join('');
  const form = `
    <tr><td colspan="6" style="background:var(--surface-2, #faf8f4)">
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end">
        <div>
          <div id="mmLiveBannerPreview" style="width:240px;height:96px;border-radius:10px;background:#eee center/cover no-repeat;${mmLiveBannerImage ? `background-image:url('${mmEsc(mmLiveBannerImage)}')` : ''};display:flex;align-items:center;justify-content:center;color:#999;font-size:12px">${mmLiveBannerImage ? '' : 'Картинка 1200×480'}</div>
          <input type="file" id="mmLiveBannerFile" accept="image/jpeg,image/png,image/webp" style="margin-top:6px;font-size:12px" />
        </div>
        <label>Текст на баннере (необязательно)<input type="text" id="mmLiveBannerTitle" maxlength="80" value="${mmEsc(edit?.title || '')}" placeholder="Например: Скидки до −40% в эфире" style="width:240px" /></label>
        <label>Куда ведёт<select id="mmLiveBannerLinkType">${opts}</select></label>
        <label>Значение<input type="text" id="mmLiveBannerLinkValue" maxlength="200" value="${mmEsc(edit?.linkValue || '')}" placeholder="ID / артикул" style="width:160px" /></label>
        <label>Порядок<input type="number" id="mmLiveBannerSort" min="0" max="10000" value="${edit?.sort ?? (mmCreatorRows.length + 1)}" style="width:70px" /></label>
        <label style="cursor:pointer"><input type="checkbox" id="mmLiveBannerActive" ${edit ? (edit.active ? 'checked' : '') : 'checked'} /> показывать</label>
        <button class="btn" id="mmLiveBannerSave">${edit ? 'Сохранить' : 'Добавить баннер'}</button>
        ${edit ? '<button class="btn btn--ghost" id="mmLiveBannerCancel">Отмена</button>' : ''}
      </div>
      <p class="panel__hint" style="margin:8px 0 0">Баннеры листаются сами сверху главной Live в приложении. ID эфира — во вкладке «Эфиры», ID вкладки — во «Вкладки Live».</p>
    </td></tr>`;
  const rows = mmCreatorRows.map((b) => `
    <tr>
      <td>${b.sort}</td>
      <td><img src="${mmEsc(b.imageUrl)}" alt="" style="width:160px;height:64px;object-fit:cover;border-radius:8px" /></td>
      <td>${mmEsc(b.title || '—')}</td>
      <td>${b.linkType ? `${mmEsc(MM_LIVE_LINK_LABELS[b.linkType] || b.linkType)}: <code>${mmEsc(b.linkValue || '')}</code>` : '—'}</td>
      <td>${b.active ? '<span style="color:var(--accent)">● да</span>' : '<span style="color:var(--text-faint)">скрыт</span>'}</td>
      <td style="white-space:nowrap">
        <button class="link-btn" data-livebanner-edit="${b.id}">Изменить</button>
        <button class="link-btn" data-livebanner-del="${b.id}" style="color:var(--loss)">Удалить</button>
      </td>
    </tr>`).join('');
  tbody.innerHTML = form + (rows || '<tr><td colspan="6" style="color:var(--text-faint)">Баннеров пока нет — сверху Live их не будет.</td></tr>');

  document.getElementById('mmLiveBannerFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const st = document.getElementById('mmCreatorStatus');
    st.textContent = 'Загружаю картинку…';
    try {
      mmLiveBannerImage = await uploadMyMarketFile(file);
      const pv = document.getElementById('mmLiveBannerPreview');
      pv.style.backgroundImage = `url('${mmLiveBannerImage}')`;
      pv.textContent = '';
      st.textContent = 'Картинка загружена';
    } catch (err) { st.textContent = `Ошибка: ${err.message}`; }
  });
  document.getElementById('mmLiveBannerSave').addEventListener('click', async () => {
    if (!mmLiveBannerImage) { alert('Загрузите картинку баннера'); return; }
    const body = {
      imageUrl: mmLiveBannerImage,
      title: document.getElementById('mmLiveBannerTitle').value.trim(),
      linkType: document.getElementById('mmLiveBannerLinkType').value,
      linkValue: document.getElementById('mmLiveBannerLinkValue').value.trim(),
      sort: Number(document.getElementById('mmLiveBannerSort').value) || 0,
      active: document.getElementById('mmLiveBannerActive').checked,
    };
    try {
      if (edit) await api(`/shop-admin/live/banners/${edit.id}`, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/shop-admin/live/banners', { method: 'POST', body: JSON.stringify(body) });
      mmLiveBannerEditId = null; mmLiveBannerImage = '';
      document.getElementById('mmCreatorStatus').textContent = 'Баннер сохранён — в приложении появится в течение минуты';
      loadMmCreators();
    } catch (err) { alert(err.message); }
  });
  document.getElementById('mmLiveBannerCancel')?.addEventListener('click', () => { mmLiveBannerEditId = null; mmLiveBannerImage = ''; renderMmCreators(); });
  tbody.querySelectorAll('[data-livebanner-edit]').forEach((b) => b.addEventListener('click', () => { mmLiveBannerEditId = b.dataset.livebannerEdit; mmLiveBannerImage = ''; renderMmCreators(); }));
  tbody.querySelectorAll('[data-livebanner-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Удалить баннер?')) return;
    try { await api(`/shop-admin/live/banners/${b.dataset.livebannerDel}`, { method: 'DELETE' }); loadMmCreators(); } catch (err) { alert(err.message); }
  }));
}


/** Звук подарка (MP3/OGG/M4A до 1,5 МБ) — через сервер, как фото. */
async function mmUploadGiftSound(file) {
  if (file.size > 1_500_000) throw new Error(`Файл слишком большой: ${(file.size / 1e6).toFixed(1)} МБ, максимум 1,5 МБ`);
  const type = file.type || (/\.ogg$/i.test(file.name) ? 'audio/ogg' : /\.m4a$/i.test(file.name) ? 'audio/mp4' : 'audio/mpeg');
  const dataBase64 = await readFileAsBase64(file);
  const res = await fetch('/api/shop/admin/upload', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'image', purpose: 'audio', filename: file.name, contentType: type, dataBase64 }),
  });
  if (!res.ok) throw await mmUploadError(res);
  return (await res.json()).url;
}

// ---- Подарки Live: что зрители дарят креаторам в эфире (как в ТикТоке). Пока бесплатно: монеты на день. ----
let mmLiveGiftEditId = null;
let mmLiveGiftImage = '';
let mmLiveGiftAnim = '';
let mmLiveGiftSound = '';
let mmLiveGiftDaily = 100;
let mmLiveGiftCreators = [];

function renderMmLiveGifts(thead, tbody) {
  const edit = mmCreatorRows.find((g) => g.id === mmLiveGiftEditId) || null;
  if (edit && !mmLiveGiftImage) mmLiveGiftImage = edit.imageUrl || '';
  if (edit && !mmLiveGiftAnim) mmLiveGiftAnim = edit.animUrl || '';
  if (edit && !mmLiveGiftSound) mmLiveGiftSound = edit.soundUrl || '';
  thead.innerHTML = '<tr><th>Порядок</th><th>Подарок</th><th class="num">Цена, монет</th><th class="num">Подарено, шт</th><th>Показ</th><th></th></tr>';
  const form = `
    <tr><td colspan="6" style="background:var(--surface-2, #faf8f4)">
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end">
        <div>
          <div id="mmLiveGiftPreview" style="width:64px;height:64px;border-radius:12px;background:#222 center/contain no-repeat;${mmLiveGiftImage ? `background-image:url('${mmEsc(mmLiveGiftImage)}')` : ''};display:flex;align-items:center;justify-content:center;font-size:34px">${mmLiveGiftImage ? '' : mmEsc(edit?.emoji || '🎁')}</div>
          <input type="file" id="mmLiveGiftFile" accept="image/png,image/webp,image/jpeg" style="margin-top:6px;font-size:12px;width:200px" />
        </div>
        <div>
          <div style="font-size:12px;color:var(--text-faint)">Анимация на весь экран</div>
          <div id="mmLiveGiftAnimPreview" style="width:64px;height:64px;border-radius:12px;background:#222 center/contain no-repeat;${mmLiveGiftAnim && !/\.(mp4|webm)(\?|$)/i.test(mmLiveGiftAnim) ? `background-image:url('${mmEsc(mmLiveGiftAnim)}')` : ''};display:flex;align-items:center;justify-content:center;color:#888;font-size:11px">${mmLiveGiftAnim ? (/\.(mp4|webm)(\?|$)/i.test(mmLiveGiftAnim) ? '🎬 MP4' : '') : 'нет'}</div>
          <input type="file" id="mmLiveGiftAnimFile" accept="image/webp,image/gif" style="margin-top:6px;font-size:12px;width:200px" />
        </div>
        <div>
          <div style="font-size:12px;color:var(--text-faint)">Звук подарка</div>
          <div style="height:64px;display:flex;align-items:center">${mmLiveGiftSound ? `<audio controls src="${mmEsc(mmLiveGiftSound)}" style="width:200px;height:32px"></audio>` : '<span style="color:#888;font-size:12px">нет</span>'}</div>
          <input type="file" id="mmLiveGiftSoundFile" accept="audio/mpeg,audio/ogg,audio/aac,audio/mp4,audio/x-m4a,.mp3,.ogg,.m4a" style="margin-top:6px;font-size:12px;width:200px" />
        </div>
        <label>Название<input type="text" id="mmLiveGiftTitle" maxlength="40" value="${mmEsc(edit?.title || '')}" placeholder="Например: Роза" style="width:160px" /></label>
        <label>Эмодзи (если нет картинки)<input type="text" id="mmLiveGiftEmoji" maxlength="8" value="${mmEsc(edit?.emoji || '🎁')}" style="width:70px" /></label>
        <label>Цена, монет<input type="number" id="mmLiveGiftCoins" min="1" max="100000" value="${edit?.coins ?? 1}" style="width:90px" /></label>
        <label>Порядок<input type="number" id="mmLiveGiftSort" min="0" max="1000" value="${edit?.sort ?? (mmCreatorRows.length + 1)}" style="width:70px" /></label>
        <label style="cursor:pointer"><input type="checkbox" id="mmLiveGiftActive" ${edit ? (edit.active ? 'checked' : '') : 'checked'} /> показывать</label>
        <button class="btn" id="mmLiveGiftSave">${edit ? 'Сохранить' : 'Добавить подарок'}</button>
        ${edit ? '<button class="btn btn--ghost" id="mmLiveGiftCancel">Отмена</button>' : ''}
        ${mmLiveGiftImage ? '<button class="btn btn--ghost" id="mmLiveGiftNoImage">Убрать картинку</button>' : ''}
        ${mmLiveGiftAnim ? '<button class="btn btn--ghost" id="mmLiveGiftNoAnim">Убрать анимацию</button>' : ''}
        ${mmLiveGiftSound ? '<button class="btn btn--ghost" id="mmLiveGiftNoSound">Убрать звук</button>' : ''}
      </div>
      <p class="panel__hint" style="margin:8px 0 0">Пока подарки бесплатные: каждый зритель получает <b>${mmLiveGiftDaily} монет в день</b>. Подарок идёт креатору эфира — сколько монет получил каждый, видно ниже и во вкладке «Креаторы». Картинка лучше PNG с прозрачным фоном. <b>Анимация</b> — анимированный WEBP с прозрачным фоном до 3 МБ (ведущего не перекрывает), <b>звук</b> — MP3/OGG до 1,5 МБ (лев, дракон, юрта…): когда дарят этот подарок, она играет на весь экран у всех зрителей эфира, как в ТикТоке.</p>
    </td></tr>`;
  const rows = mmCreatorRows.map((g) => `
    <tr>
      <td>${g.sort}</td>
      <td>${g.imageUrl ? `<img src="${mmEsc(g.imageUrl)}" alt="" style="width:32px;height:32px;object-fit:contain;vertical-align:middle;margin-right:6px" />` : `<span style="font-size:24px;vertical-align:middle;margin-right:6px">${mmEsc(g.emoji)}</span>`}<b>${mmEsc(g.title)}</b>${g.animUrl ? ' <span title="Анимация на весь экран" style="font-size:11px;background:#ffe9d6;color:#c2410c;border-radius:8px;padding:1px 6px">🎬 анимация</span>' : ''}${g.soundUrl ? ' <span title="Звук" style="font-size:11px;background:#e0f2fe;color:#0369a1;border-radius:8px;padding:1px 6px">🔊 звук</span>' : ''}</td>
      <td class="num">${g.coins}</td>
      <td class="num">${g.sent || 0}</td>
      <td>${g.active ? '<span style="color:var(--accent)">● да</span>' : '<span style="color:var(--text-faint)">скрыт</span>'}</td>
      <td style="white-space:nowrap">
        <button class="link-btn" data-livegift-edit="${g.id}">Изменить</button>
        ${g.active ? `<button class="link-btn" data-livegift-del="${g.id}" style="color:var(--loss)">Скрыть</button>` : ''}
      </td>
    </tr>`).join('');
  const creators = mmLiveGiftCreators.filter((c) => c.coins > 0);
  const creatorsBlock = `
    <tr><td colspan="6" style="padding-top:18px"><b>Кому сколько подарили</b></td></tr>
    ${creators.length ? creators.map((c) => `<tr><td colspan="2">${c.avatarUrl ? `<img src="${mmEsc(c.avatarUrl)}" alt="" style="width:24px;height:24px;border-radius:50%;object-fit:cover;vertical-align:middle;margin-right:6px" />` : ''}${mmEsc(c.name)}</td><td class="num">${c.coins}</td><td colspan="3"></td></tr>`).join('')
      : '<tr><td colspan="6" style="color:var(--text-faint)">Подарков пока не дарили</td></tr>'}`;
  tbody.innerHTML = form + (rows || '<tr><td colspan="6" style="color:var(--text-faint)">Подарков пока нет</td></tr>') + creatorsBlock;

  document.getElementById('mmLiveGiftFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const st = document.getElementById('mmCreatorStatus');
    st.textContent = 'Загружаю картинку…';
    try {
      mmLiveGiftImage = await uploadMyMarketFile(file);
      const pv = document.getElementById('mmLiveGiftPreview');
      pv.style.backgroundImage = `url('${mmLiveGiftImage}')`;
      pv.textContent = '';
      st.textContent = 'Картинка загружена';
    } catch (err) { st.textContent = `Ошибка: ${err.message}`; }
  });
  document.getElementById('mmLiveGiftAnimFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const st = document.getElementById('mmCreatorStatus');
    st.textContent = 'Загружаю анимацию…';
    try {
      mmLiveGiftAnim = await uploadMyMarketFile(file, { banner: true });
      const pv = document.getElementById('mmLiveGiftAnimPreview');
      if (/\.(mp4|webm)(\?|$)/i.test(mmLiveGiftAnim)) { pv.style.backgroundImage = ''; pv.textContent = '🎬 MP4'; }
      else { pv.style.backgroundImage = `url('${mmLiveGiftAnim}')`; pv.textContent = ''; }
      st.textContent = 'Анимация загружена — нажмите «Сохранить»';
    } catch (err) { st.textContent = `Ошибка: ${err.message}`; }
  });
  document.getElementById('mmLiveGiftSoundFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const st = document.getElementById('mmCreatorStatus');
    st.textContent = 'Загружаю звук…';
    try {
      mmLiveGiftSound = await mmUploadGiftSound(file);
      st.textContent = 'Звук загружен — нажмите «Сохранить»';
      renderMmCreators();
    } catch (err) { st.textContent = `Ошибка: ${err.message}`; }
  });
  document.getElementById('mmLiveGiftNoSound')?.addEventListener('click', () => { mmLiveGiftSound = ''; if (edit) edit.soundUrl = ''; renderMmCreators(); });
  document.getElementById('mmLiveGiftNoAnim')?.addEventListener('click', () => { mmLiveGiftAnim = ''; if (edit) edit.animUrl = ''; renderMmCreators(); });
  document.getElementById('mmLiveGiftNoImage')?.addEventListener('click', () => { mmLiveGiftImage = ''; if (edit) edit.imageUrl = ''; renderMmCreators(); });
  document.getElementById('mmLiveGiftSave').addEventListener('click', async () => {
    const body = {
      title: document.getElementById('mmLiveGiftTitle').value.trim(),
      emoji: document.getElementById('mmLiveGiftEmoji').value.trim() || '🎁',
      imageUrl: mmLiveGiftImage || '',
      animUrl: mmLiveGiftAnim || '',
      soundUrl: mmLiveGiftSound || '',
      coins: Number(document.getElementById('mmLiveGiftCoins').value) || 1,
      sort: Number(document.getElementById('mmLiveGiftSort').value) || 0,
      active: document.getElementById('mmLiveGiftActive').checked,
    };
    if (!body.title) { alert('Укажите название подарка'); return; }
    try {
      if (edit) await api(`/shop-admin/live/gifts/${edit.id}`, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/shop-admin/live/gifts', { method: 'POST', body: JSON.stringify(body) });
      mmLiveGiftEditId = null; mmLiveGiftImage = ''; mmLiveGiftAnim = ''; mmLiveGiftSound = '';
      document.getElementById('mmCreatorStatus').textContent = 'Подарок сохранён';
      loadMmCreators();
    } catch (err) { alert(err.message); }
  });
  document.getElementById('mmLiveGiftCancel')?.addEventListener('click', () => { mmLiveGiftEditId = null; mmLiveGiftImage = ''; mmLiveGiftAnim = ''; mmLiveGiftSound = ''; renderMmCreators(); });
  tbody.querySelectorAll('[data-livegift-edit]').forEach((b) => b.addEventListener('click', () => { mmLiveGiftEditId = b.dataset.livegiftEdit; mmLiveGiftImage = ''; mmLiveGiftAnim = ''; mmLiveGiftSound = ''; renderMmCreators(); }));
  tbody.querySelectorAll('[data-livegift-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Скрыть подарок? Он пропадёт из списка в приложении.')) return;
    try { await api(`/shop-admin/live/gifts/${b.dataset.livegiftDel}`, { method: 'DELETE' }); loadMmCreators(); } catch (err) { alert(err.message); }
  }));
}


/** Окно с плеером повтора: смотреть прямо в админке, тут же удалить или выбрать срок хранения. */
function mmOpenReplayPlayer(st) {
  document.getElementById('mmReplayModal')?.remove();
  const wrap = document.createElement('div');
  wrap.id = 'mmReplayModal';
  wrap.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.75);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
  wrap.innerHTML = `
    <div style="background:#111;border-radius:14px;padding:12px;max-width:420px;width:100%;color:#fff">
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
        <b style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${mmEsc(st.creatorName)} · ${mmEsc(st.title)}</b>
        <button id="mmReplayClose" style="background:none;border:0;color:#fff;font-size:22px;cursor:pointer">✕</button>
      </div>
      <video src="${mmEsc(st.replayUrl)}" controls autoplay playsinline style="width:100%;max-height:70vh;border-radius:10px;background:#000"></video>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;align-items:center">
        <select id="mmReplayKeep" style="flex:1">
          ${st.replayUntil ? `<option value="" selected disabled>Хранить до ${new Date(st.replayUntil).toLocaleDateString('ru-RU')}</option>` : ''}
          ${[[0, 'Хранить всегда'], [7, 'Хранить 7 дней'], [10, 'Хранить 10 дней'], [30, 'Хранить 30 дней']].map(([d, t]) => `<option value="${d}" ${!st.replayUntil && d === 0 ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
        <button class="btn" id="mmReplayDelete" style="background:var(--loss);border-color:var(--loss)">Удалить повтор</button>
      </div>
      <div style="font-size:12px;color:#aaa;margin-top:6px">${st.replayUntil ? `Сейчас: удалится ${new Date(st.replayUntil).toLocaleDateString('ru-RU')}` : 'Сейчас: хранится всегда'} · ${st.views ?? 0} просмотров</div>
    </div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  document.getElementById('mmReplayClose').addEventListener('click', close);
  document.getElementById('mmReplayKeep').addEventListener('change', async (e) => {
    const days = Number(e.target.value);
    try {
      await api(`/shop-admin/live/streams/${st.id}/replay`, { method: 'PATCH', body: JSON.stringify({ days }) });
      document.getElementById('mmCreatorStatus').textContent = days ? `Повтор удалится через ${days} дн.` : 'Повтор хранится всегда';
      close();
      loadMmCreators();
    } catch (err) { alert(err.message); }
  });
  document.getElementById('mmReplayDelete').addEventListener('click', async () => {
    if (!confirm('Удалить повтор? Запись сотрётся из R2 и пропадёт из приложения. Вернуть будет нельзя.')) return;
    try {
      const r = await api(`/shop-admin/live/streams/${st.id}/replay`, { method: 'DELETE' });
      document.getElementById('mmCreatorStatus').textContent = `Повтор удалён (файлов в R2: ${r.removed})`;
      close();
      loadMmCreators();
    } catch (err) { alert(err.message); }
  });
}


// ---- Эфиры в админке: фильтр по вкладкам-категориям (как в приложении), разделы, массовое удаление ----
let mmLiveStreamCats = [];
let mmLiveStreamCat = '';
const mmStreamSel = new Set();

function renderMmLiveStreams(thead, tbody, allRows) {
  const rows = mmLiveStreamCat ? allRows.filter((s) => (s.cats || []).includes(mmLiveStreamCat)) : allRows;
  const ids = new Set(allRows.map((s) => s.id));
  for (const id of [...mmStreamSel]) if (!ids.has(id)) mmStreamSel.delete(id);
  const live = rows.filter((s) => s.onAir);
  const upcoming = rows.filter((s) => s.status === 'scheduled');
  const ended = rows.filter((s) => s.status === 'ended' || (s.status === 'live' && !s.onAir));
  const cols = 9;
  thead.innerHTML = '<tr><th style="width:28px"></th><th>Креатор</th><th>Название</th><th>Статус</th><th>Начало / анонс</th><th>Окончание</th><th class="num">Пик зрителей</th><th>Повтор</th><th></th></tr>';
  const fmt = (d) => (d ? new Date(d).toLocaleString('ru-RU') : '—');
  const catTitle = (id) => (mmLiveStreamCats.find((c) => c.id === id) || {}).title || '';
  const statusOf = (s) => (s.onAir ? '<span style="color:var(--loss);font-weight:700">● В эфире</span>' : s.status === 'scheduled' ? 'Анонс' : 'Завершён');
  const rowHtml = (s) => `
    <tr>
      <td><input type="checkbox" data-stream-sel="${s.id}" ${mmStreamSel.has(s.id) ? 'checked' : ''} ${s.onAir ? 'disabled title="Идущий эфир сначала остановите"' : ''} /></td>
      <td>${mmEsc(s.creatorName)}</td>
      <td>${mmEsc(s.title)}${(s.cats || []).length ? `<br><span style="font-size:11px;color:var(--accent)">${s.cats.map(catTitle).filter(Boolean).map(mmEsc).join(' · ')}</span>` : ''}<br><span style="color:var(--text-faint);font-size:11px">ID: <code>${mmEsc(s.id)}</code></span></td>
      <td>${statusOf(s)}${s.provider === 'cloudflare' ? '<br><span style="font-size:11px;color:#f38020">Cloudflare</span>' : s.status !== 'scheduled' ? '<br><span style="font-size:11px;color:var(--text-faint)">Agora</span>' : ''}</td>
      <td>${s.startedAt ? fmt(s.startedAt) : fmt(s.scheduledAt)}</td>
      <td>${fmt(s.endedAt)}</td>
      <td class="num">${s.peakViewers ?? 0}</td>
      <td style="white-space:nowrap">${s.replayUrl ? `
        <button class="btn btn--ghost" data-stream-watch="${s.id}" style="padding:4px 10px">▶ Смотреть</button>
        <span style="color:var(--text-faint);font-size:12px">${s.views ?? 0} просм.</span>
        <div style="margin-top:4px">
          <select data-stream-keep="${s.id}" style="font-size:12px">
            ${s.replayUntil ? `<option value="" selected disabled>Хранить до ${new Date(s.replayUntil).toLocaleDateString('ru-RU')}</option>` : ''}
            ${[[0, 'Хранить всегда'], [7, 'Хранить 7 дней'], [10, 'Хранить 10 дней'], [30, 'Хранить 30 дней']].map(([d, t]) => `<option value="${d}" ${!s.replayUntil && d === 0 ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </div>` : (s.status === 'ended' ? '<span style="color:var(--text-faint)">нет</span>' : '—')}</td>
      <td style="white-space:nowrap">
        ${s.status !== 'ended' ? `<button class="link-btn" data-stream-stop="${s.id}" style="color:var(--loss)">Остановить</button>` : ''}
        ${s.replayUrl ? `<button class="link-btn" data-stream-delreplay="${s.id}" style="color:var(--loss)">Удалить повтор</button>` : ''}
      </td>
    </tr>`;
  const section = (key, title, list, empty) => `
    <tr><td colspan="${cols}" style="background:var(--surface-2, #f6f4ef);padding-top:14px">
      <label style="cursor:pointer;font-weight:700">
        <input type="checkbox" data-stream-selall="${key}" ${list.filter((s) => !s.onAir).length && list.filter((s) => !s.onAir).every((s) => mmStreamSel.has(s.id)) ? 'checked' : ''} ${list.filter((s) => !s.onAir).length ? '' : 'disabled'} />
        ${title} <span style="color:var(--text-faint);font-weight:400">(${list.length})</span>
      </label>
    </td></tr>
    ${list.length ? list.map(rowHtml).join('') : `<tr><td colspan="${cols}" style="color:var(--text-faint)">${empty}</td></tr>`}`;
  const n = mmStreamSel.size;
  const toolbar = `
    <tr><td colspan="${cols}">
      <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">
        <b style="margin-right:4px">Вкладка в приложении:</b>
        ${[{ id: '', title: 'Все' }, ...mmLiveStreamCats].map((c) => `<button class="btn ${mmLiveStreamCat === c.id ? '' : 'btn--ghost'}" data-stream-cat="${mmEsc(c.id)}" style="padding:4px 12px">${mmEsc(c.title)}</button>`).join('')}
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px">
        <span>Выбрано: <b>${n}</b></span>
        <button class="btn btn--ghost" id="mmStreamDelReplays" ${n ? '' : 'disabled'}>Удалить повторы выбранных</button>
        <button class="btn" id="mmStreamDelAll" ${n ? '' : 'disabled'} style="background:var(--loss);border-color:var(--loss)">Удалить выбранные эфиры целиком</button>
        ${n ? '<button class="link-btn" id="mmStreamSelClear">снять выбор</button>' : ''}
      </div>
      <p class="panel__hint" style="margin:6px 0 0">«Удалить повторы» — стирает только запись (R2), эфир остаётся в списке. «Целиком» — эфир, запись, чат и напоминания пропадут и из админки, и из приложения. Идущий эфир сначала остановите.</p>
    </td></tr>`;
  tbody.innerHTML = `<tr><td colspan="${cols}" id="mmLiveProvider" style="background:#f3f8ff">Загружаю «Сервис эфиров»…</td></tr>`
    + `<tr><td colspan="${cols}" id="mmAgoraUsage" style="background:#fff7ec">Загружаю расход минут Agora…</td></tr>` + toolbar
    + section('live', '🔴 Сейчас в эфире', live, 'Сейчас никто не в эфире')
    + section('upcoming', '📅 Анонсы', upcoming, 'Анонсов нет')
    + section('ended', '✅ Завершённые', ended, 'Завершённых эфиров нет')
    + section('all', '📋 Все эфиры', rows, mmLiveStreamCat ? 'В этой вкладке эфиров нет' : 'Эфиров пока не было');

  mmLoadLiveProvider();
  mmLoadAgoraUsage();
  const lists = { live, upcoming, ended, all: rows };
  tbody.querySelectorAll('[data-stream-cat]').forEach((b) => b.addEventListener('click', () => { mmLiveStreamCat = b.dataset.streamCat; renderMmCreators(); }));
  tbody.querySelectorAll('[data-stream-sel]').forEach((cb) => cb.addEventListener('change', () => {
    if (cb.checked) mmStreamSel.add(cb.dataset.streamSel); else mmStreamSel.delete(cb.dataset.streamSel);
    renderMmCreators();
  }));
  tbody.querySelectorAll('[data-stream-selall]').forEach((cb) => cb.addEventListener('change', () => {
    for (const s of lists[cb.dataset.streamSelall].filter((x) => !x.onAir)) { if (cb.checked) mmStreamSel.add(s.id); else mmStreamSel.delete(s.id); }
    renderMmCreators();
  }));
  document.getElementById('mmStreamSelClear')?.addEventListener('click', () => { mmStreamSel.clear(); renderMmCreators(); });
  const bulk = async (mode) => {
    const ids = [...mmStreamSel];
    const q = mode === 'replay'
      ? `Удалить повторы у ${ids.length} эфир(ов)? Записи сотрутся из R2 и пропадут из приложения.`
      : `Удалить ${ids.length} эфир(ов) целиком? Пропадут из админки и приложения вместе с записью и чатом. Вернуть нельзя.`;
    if (!confirm(q)) return;
    try {
      const r = await api('/shop-admin/live/streams/bulk-delete', { method: 'POST', body: JSON.stringify({ ids, mode }) });
      document.getElementById('mmCreatorStatus').textContent = `Удалено: ${r.done}${r.skipped ? `, пропущено: ${r.skipped}` : ''}`;
      mmStreamSel.clear();
      loadMmCreators();
    } catch (err) { alert(err.message); }
  };
  document.getElementById('mmStreamDelReplays')?.addEventListener('click', () => bulk('replay'));
  document.getElementById('mmStreamDelAll')?.addEventListener('click', () => bulk('stream'));
  tbody.querySelectorAll('[data-stream-stop]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Остановить эфир?')) return;
    try { await api(`/shop-admin/live/streams/${b.dataset.streamStop}/stop`, { method: 'POST', body: '{}' }); loadMmCreators(); } catch (err) { alert(err.message); }
  }));
  tbody.querySelectorAll('[data-stream-watch]').forEach((b) => b.addEventListener('click', () => {
    const st = allRows.find((x) => x.id === b.dataset.streamWatch);
    if (st) mmOpenReplayPlayer(st);
  }));
  tbody.querySelectorAll('[data-stream-keep]').forEach((sel) => sel.addEventListener('change', async () => {
    const days = Number(sel.value);
    try {
      await api(`/shop-admin/live/streams/${sel.dataset.streamKeep}/replay`, { method: 'PATCH', body: JSON.stringify({ days }) });
      document.getElementById('mmCreatorStatus').textContent = days ? `Повтор удалится через ${days} дн. — сам, из R2 и из приложения` : 'Повтор хранится всегда';
      loadMmCreators();
    } catch (err) { alert(err.message); }
  }));
  tbody.querySelectorAll('[data-stream-delreplay]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Удалить повтор? Запись сотрётся из R2 и пропадёт из приложения. Вернуть будет нельзя.')) return;
    try {
      const r = await api(`/shop-admin/live/streams/${b.dataset.streamDelreplay}/replay`, { method: 'DELETE' });
      document.getElementById('mmCreatorStatus').textContent = `Повтор удалён (файлов в R2: ${r.removed})`;
      loadMmCreators();
    } catch (err) { alert(err.message); }
  }));
}


// ---- Сервис эфиров: бесплатные минуты Agora → Cloudflare Stream Live (сам переключается при лимите) ----
async function mmLoadLiveProvider(data) {
  const box = document.getElementById('mmLiveProvider');
  if (!box) return;
  try {
    const p = data || await api('/shop-admin/live/provider');
    const n = (x) => Number(x || 0).toLocaleString('ru-RU');
    const pct = Math.min(100, Math.round((p.agora.used / p.freeMinutes) * 100));
    const barColor = p.agora.used >= p.limitMinutes ? 'var(--loss)' : p.agora.used >= p.warnMinutes ? '#e6a700' : 'var(--accent)';
    const monthName = new Date(`${p.month}-01T00:00:00Z`).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
    const nextName = p.next.provider === 'cloudflare' ? 'Cloudflare' : 'Agora';
    let note = '';
    if (p.next.reason === 'cloudflare_not_ready') note = '⚠️ Cloudflare Stream ещё не подключён — пока все эфиры идут через Agora.';
    else if (p.next.reason === 'limit_reached') note = `Бесплатные минуты закончились — новые эфиры идут через Cloudflare. 1-го числа вернутся на Agora.`;
    else if (p.agora.used >= p.warnMinutes) note = `Скоро лимит: при ${n(p.limitMinutes)} мин новые эфиры сами пойдут через Cloudflare.`;
    const modeBtn = (m, title, sub) => `<button class="btn ${p.mode === m ? '' : 'btn--ghost'}" data-live-mode="${m}" style="padding:6px 12px;text-align:left;line-height:1.25"><b>${title}</b><br><span style="font-size:11px;opacity:.8">${sub}</span></button>`;
    box.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:18px;align-items:flex-end">
        <div><div style="font-size:12px;color:var(--text-faint)">Сервис эфиров · ${mmEsc(monthName)}</div><b style="font-size:20px">${n(p.agora.used)}</b> <span style="color:var(--text-faint)">из ${n(p.freeMinutes)} бесплатных минут Agora</span></div>
        <div><div style="font-size:12px;color:var(--text-faint)">Новые эфиры сейчас через</div><b style="font-size:20px;color:${p.next.provider === 'cloudflare' ? '#f38020' : 'var(--accent)'}">${nextName}</b></div>
        <div><div style="font-size:12px;color:var(--text-faint)">Cloudflare за месяц</div><b style="font-size:20px">${n(p.cloudflare.minutes)} мин</b> <span style="color:var(--text-faint)">≈ $${Number(p.cloudflare.costUsd).toFixed(2)}</span></div>
        <button class="link-btn" id="mmLiveProviderRefresh">обновить</button>
      </div>
      <div style="height:6px;background:#eee;border-radius:3px;margin-top:8px;overflow:hidden"><div style="height:100%;width:${pct}%;background:${barColor}"></div></div>
      ${note ? `<div style="margin-top:8px;font-size:13px">${mmEsc(note)}</div>` : ''}
      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
        ${modeBtn('auto', 'Авто (рекомендуется)', `Agora до ${n(p.limitMinutes)} мин, потом Cloudflare`)}
        ${modeBtn('agora', 'Только Agora', 'после лимита — платно')}
        ${modeBtn('cloudflare', 'Только Cloudflare', p.cloudflare.ready ? '$1 за 1 000 мин' : 'не подключён')}
      </div>
      <div style="font-size:12px;color:var(--text-faint);margin-top:6px">
        Минуты считает сервер по эфирам (ведущий + зрители + запись) — без задержки${p.agora.reported != null ? `; по отчёту Agora — ${n(p.agora.reported)} мин (обновляется до суток), берётся большее` : ''}.
        Уведомление в Telegram и пуш — при ${n(p.warnMinutes)} и ${n(p.limitMinutes)} мин. Эфир, который уже идёт, площадку не меняет.
        Cloudflare: ${p.cloudflare.configured ? (p.cloudflare.ready ? 'подключён ✅' : 'ключ есть, эфиры через него ещё не включены') : 'нет ключа (Настройки → Ключи сервисов → CLOUDFLARE_STREAM_TOKEN)'}.
      </div>`;
    document.getElementById('mmLiveProviderRefresh')?.addEventListener('click', () => mmLoadLiveProvider());
    box.querySelectorAll('[data-live-mode]').forEach((b) => b.addEventListener('click', async () => {
      const mode = b.dataset.liveMode;
      if (mode === p.mode) return;
      if (mode === 'cloudflare' && !p.cloudflare.ready && !confirm('Cloudflare ещё не подключён — эфиры всё равно пойдут через Agora, пока его не подключат. Сохранить?')) return;
      try {
        const next = await api('/shop-admin/live/provider', { method: 'PATCH', body: JSON.stringify({ mode }) });
        mmLoadLiveProvider(next);
      } catch (err) { alert(err.message); }
    }));
  } catch (err) {
    const el = document.getElementById('mmLiveProvider');
    if (el) el.textContent = `Сервис эфиров: ошибка — ${err.message}`;
  }
}

// ---- Расход минут Agora: бесплатные 10 000 в месяц, сколько потрачено, примерно сколько должны ----
let mmAgoraUsageCache = null;
const MM_USD_KZT = 520; // примерный курс для подсказки в тенге

async function mmLoadAgoraUsage(force = false) {
  const el = document.getElementById('mmAgoraUsage');
  if (!el) return;
  try {
    if (!mmAgoraUsageCache || force) mmAgoraUsageCache = await api('/shop-admin/live/agora-usage');
    const u = mmAgoraUsageCache;
    const box = document.getElementById('mmAgoraUsage');
    if (!box) return;
    if (!u.configured) { box.innerHTML = '<b>Agora:</b> нет ключей AGORA_CUSTOMER_ID / AGORA_CUSTOMER_SECRET — расход посмотреть нельзя.'; return; }
    if (u.error) { box.innerHTML = `<b>Agora:</b> не удалось получить расход — ${mmEsc(u.error)}`; return; }
    const n = (x) => Number(x || 0).toLocaleString('ru-RU');
    const usedFree = u.freeMinutes - u.freeLeft;
    const pct = Math.min(100, Math.round((usedFree / u.freeMinutes) * 100));
    const monthName = new Date(`${u.month}-01T00:00:00Z`).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
    const parts = [
      u.minutes.hd && `HD-видео ${n(u.minutes.hd)}`,
      u.minutes.fullHd && `Full HD ${n(u.minutes.fullHd)}`,
      u.minutes.audio && `только звук ${n(u.minutes.audio)}`,
      (u.minutes.k2 + u.minutes.k4) && `2K/4K ${n(u.minutes.k2 + u.minutes.k4)}`,
    ].filter(Boolean).join(' · ');
    box.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:18px;align-items:flex-end">
        <div><div style="font-size:12px;color:var(--text-faint)">Agora · ${mmEsc(monthName)}</div><b style="font-size:20px">${n(u.minutes.total)} мин</b> <span style="color:var(--text-faint)">эфиры (ведущие + зрители)</span></div>
        <div><div style="font-size:12px;color:var(--text-faint)">Запись повторов</div><b style="font-size:20px">${n(u.recording.total)} мин</b></div>
        <div><div style="font-size:12px;color:var(--text-faint)">Бесплатно осталось</div><b style="font-size:20px;color:${u.freeLeft ? 'var(--accent)' : 'var(--loss)'}">${n(u.freeLeft)}</b> <span style="color:var(--text-faint)">из ${n(u.freeMinutes)}</span></div>
        <div><div style="font-size:12px;color:var(--text-faint)">К оплате за месяц (примерно)</div><b style="font-size:20px;color:${u.costUsd > 0 ? 'var(--loss)' : 'inherit'}">$${u.costUsd.toFixed(2)}</b> <span style="color:var(--text-faint)">≈ ${n(Math.round(u.costUsd * MM_USD_KZT))} ₸</span></div>
        <button class="link-btn" id="mmAgoraRefresh">обновить</button>
      </div>
      <div style="height:6px;background:#eee;border-radius:3px;margin-top:8px;overflow:hidden"><div style="height:100%;width:${pct}%;background:${pct >= 90 ? 'var(--loss)' : pct >= 70 ? '#e6a700' : 'var(--accent)'}"></div></div>
      <div style="font-size:12px;color:var(--text-faint);margin-top:6px">
        ${parts ? `Минуты: ${parts}. ` : ''}Данные Agora за ${mmEsc(u.from)} — ${mmEsc(u.to)} (UTC), обновляются с задержкой до суток.
        Сумма — оценка по прайсу Agora (10 000 мин бесплатно, HD $3.99, запись HD $5.99 за 1 000 мин); точный счёт — в консоли Agora → Billing.
      </div>`;
    document.getElementById('mmAgoraRefresh')?.addEventListener('click', () => mmLoadAgoraUsage(true));
  } catch (err) {
    const box = document.getElementById('mmAgoraUsage');
    if (box) box.textContent = `Agora: ошибка — ${err.message}`;
  }
}


/** Окно «Товары продавца»: какие товары каталога его (в эфире и шортс он берёт только их). */
async function mmOpenSellerProducts(c) {
  document.getElementById('mmSellerModal')?.remove();
  const wrap = document.createElement('div');
  wrap.id = 'mmSellerModal';
  wrap.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
  wrap.innerHTML = `
    <div style="background:var(--surface,#fff);border-radius:14px;padding:16px;max-width:720px;width:100%;max-height:90vh;display:flex;flex-direction:column;gap:10px">
      <div style="display:flex;align-items:center;gap:8px">
        <b style="flex:1">Товары продавца: ${mmEsc(c.companyName || c.name)}</b>
        <button id="mmSellerClose" style="background:none;border:0;font-size:22px;cursor:pointer">✕</button>
      </div>
      <p class="panel__hint" style="margin:0">Вставьте артикулы My Market (7 цифр) или SKU — через запятую, пробел или с новой строки. В эфире и шортс продавец сможет выбрать только эти товары.</p>
      <textarea id="mmSellerCodes" rows="3" placeholder="3092392, 3092393…" style="width:100%"></textarea>
      <div style="display:flex;gap:8px"><button class="btn" id="mmSellerAdd">Закрепить за продавцом</button><span id="mmSellerMsg" style="font-size:12px;align-self:center"></span></div>
      <div id="mmSellerList" style="overflow:auto;flex:1;border-top:1px solid var(--border,#eee);padding-top:8px">Загружаю…</div>
    </div>`;
  document.body.appendChild(wrap);
  const close = () => { wrap.remove(); loadMmCreators(); };
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  document.getElementById('mmSellerClose').addEventListener('click', close);
  const load = async () => {
    const list = document.getElementById('mmSellerList');
    try {
      const rows = await api(`/shop-admin/creators/${c.id}/products`);
      list.innerHTML = rows.length ? `<div style="font-size:12px;color:var(--text-faint);margin-bottom:6px">Закреплено: ${rows.length}</div>` + rows.map((p) => `
        <div style="display:flex;align-items:center;gap:8px;padding:4px 0">
          ${p.image ? `<img src="${mmEsc(p.image)}" style="width:32px;height:32px;object-fit:cover;border-radius:6px" />` : ''}
          <span style="flex:1">${mmEsc(p.name)}<br><span style="font-size:11px;color:var(--text-faint)">${mmEsc(p.article || p.sku)} · ${mmEsc(p.category)} · ${Number(p.price || 0).toLocaleString('ru-RU')} ₸${p.active ? '' : ' · не в продаже'}</span></span>
          <button class="link-btn" data-seller-unlink="${mmEsc(p.sku)}" style="color:var(--loss)">убрать</button>
        </div>`).join('') : '<span style="color:var(--text-faint)">Товаров пока нет</span>';
      list.querySelectorAll('[data-seller-unlink]').forEach((b) => b.addEventListener('click', async () => {
        try { await api(`/shop-admin/creators/${c.id}/products`, { method: 'POST', body: JSON.stringify({ codes: [b.dataset.sellerUnlink], mode: 'remove' }) }); load(); } catch (err) { alert(err.message); }
      }));
    } catch (err) { list.textContent = `Ошибка: ${err.message}`; }
  };
  document.getElementById('mmSellerAdd').addEventListener('click', async () => {
    const codes = document.getElementById('mmSellerCodes').value.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    if (!codes.length) return;
    const msg = document.getElementById('mmSellerMsg');
    try {
      const r = await api(`/shop-admin/creators/${c.id}/products`, { method: 'POST', body: JSON.stringify({ codes, mode: 'add' }) });
      msg.textContent = `Закреплено: ${r.changed}` + (r.notFound.length ? ` · не найдены: ${r.notFound.join(', ')}` : '') + (r.busy.length ? ` · уже у другого продавца: ${r.busy.length}` : '');
      document.getElementById('mmSellerCodes').value = '';
      load();
    } catch (err) { msg.textContent = `Ошибка: ${err.message}`; }
  });
  load();
}


// ---------- Озон: доставленные (выкупленные) FBS и FBO с чистой прибылью ----------
let ozDelivCache = null;

async function loadOzonDeliveredPage() {
  const tbody = document.querySelector('#ozDelivTable tbody');
  tbody.innerHTML = '<tr><td colspan="10" style="color:var(--text-faint)">Загрузка…</td></tr>';
  document.getElementById('ozDelivTotals').innerHTML = '';
  try {
    const scheme = document.getElementById('ozDelivScheme').value;
    ozDelivCache = await api(`/ozon-fbo/delivered?${qs({ from: state.from, to: state.to, scheme })}`);
    renderOzonDelivered();
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="10" style="color:var(--danger,#d33)">Не удалось загрузить: ${ozEsc(e.message)}</td></tr>`;
  }
}

function renderOzonDelivered() {
  const d = ozDelivCache;
  if (!d) return;
  const q = (document.getElementById('ozDelivSearch').value || '').trim().toLowerCase();
  const rows = d.rows.filter((r) => !q || `${r.name} ${r.offerId} ${r.posting}`.toLowerCase().includes(q));
  const tile = (title, t, color) => `<div><div style="font-size:12px;color:var(--text-muted)">${title}</div><b style="font-size:18px">${t.orders} заказ(ов) · ${t.qty} шт</b><div style="font-size:12.5px">выручка ${fmtMoney(t.revenue)} · <b style="color:${t.profit >= 0 ? 'var(--accent)' : 'var(--loss)'}">прибыль ${fmtMoney(t.profit)}</b></div></div>`;
  document.getElementById('ozDelivTotals').innerHTML = tile('Всего доставлено', d.totals.all) + tile('FBS', d.totals.fbs) + tile('FBO', d.totals.fbo)
    + (d.fboError ? `<div style="color:var(--danger,#d33);font-size:12.5px">FBO не загрузились: ${ozEsc(d.fboError)}</div>` : '');
  document.getElementById('ozDelivInfo').textContent = `налог ${d.taxPct}% · строк: ${rows.length}`;
  const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('ru-RU') : '—');
  const tbody = document.querySelector('#ozDelivTable tbody');
  tbody.innerHTML = rows.length ? rows.map((r) => `
    <tr>
      <td>${fmtDate(r.date)}<div style="font-size:11px;color:var(--text-faint)">${ozEsc(r.posting)}</div></td>
      <td><span style="font-weight:700;color:${r.scheme === 'FBO' ? '#005bff' : 'var(--accent)'}">${r.scheme}</span></td>
      <td>${ozEsc(r.name)}<div style="font-size:11.5px;color:var(--text-muted)">${ozEsc(r.offerId)}</div></td>
      <td class="num">${r.qty}</td>
      <td class="num">${fmtMoney(r.price)}</td>
      <td><span style="color:var(--accent);font-weight:700">✓ Выкуплен</span></td>
      <td class="num">${r.noCost ? '<span style="color:var(--loss)" title="Нет себестоимости в «Товарах»">нет</span>' : fmtMoney(r.cogs)}</td>
      <td class="num">${r.estimated ? '≈ ' : ''}${fmtMoney(r.fees)}</td>
      <td class="num">${fmtMoney(r.tax)}</td>
      <td class="num"><b style="color:${r.profit >= 0 ? 'var(--accent)' : 'var(--loss)'}">${r.estimated || r.noCost ? '≈ ' : ''}${fmtMoney(r.profit)}</b></td>
    </tr>`).join('') : '<tr><td colspan="10" style="color:var(--text-faint)">За период доставленных заказов нет</td></tr>';
}


// ---- Отправлено на Ozon (FBS) за период: по каждому товару закуп, продажа, расходы Ozon, налог, чистая ----
let wsShipInited = false;
let wsShipData = null;
const wsShipLimit = { days: 10, items: 10 }; // показываем по 10, дальше — «Показать ещё»
function wsShipInitOnce() {
  if (wsShipInited || !document.getElementById('wsShipped')) return;
  wsShipInited = true;
  const today = wsAlmatyToday();
  const [y, m] = today.split('-').map(Number);
  let from = `${y}-${String(m).padStart(2, '0')}-12`;
  if (from > today) from = wsIso(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1, 12);
  try { from = localStorage.getItem('wsShipFrom') || from; } catch { /* нет хранилища — по умолчанию */ }
  document.getElementById('wsShipFrom').value = from;
  document.getElementById('wsShipTo').value = today;
  document.getElementById('wsShipLoad').addEventListener('click', wsShipLoad);
  document.getElementById('wsShipView').addEventListener('click', (e) => {
    const b = e.target.closest('[data-shipview]');
    if (!b) return;
    document.querySelectorAll('#wsShipView [data-shipview]').forEach((x) => x.classList.toggle('is-active', x === b));
    const days = b.dataset.shipview === 'days';
    document.getElementById('wsShipDays').hidden = !days;
    document.getElementById('wsShipItemsWrap').hidden = days;
  });
  wsShipLoad();
}

async function wsShipLoad() {
  const from = document.getElementById('wsShipFrom').value;
  const to = document.getElementById('wsShipTo').value;
  try { localStorage.setItem('wsShipFrom', from); } catch { /* не важно */ }
  const tbody = document.querySelector('#wsShipTable tbody');
  tbody.innerHTML = '<tr><td colspan="7" style="color:var(--text-faint)">Загрузка…</td></tr>';
  try {
    wsShipPayoutsLoad(from, to);
    wsShipData = await api(`/ozon-fbo/shipped?${qs({ from, to })}`);
    wsShipLimit.days = 10; wsShipLimit.items = 10;
    wsShipRender();
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:var(--loss)">Не удалось загрузить: ${wsEsc(err.message)}</td></tr>`;
  }
}

// Выплаты Ozon за те же даты: сколько выплачено и сколько Ozon ещё должен (по кабинетам).
async function wsShipPayoutsLoad(from, to) {
  const el = document.getElementById('wsShipPayouts');
  if (!el) return;
  el.innerHTML = '<span style="color:var(--text-faint)">Выплаты Ozon: загрузка…</span>';
  try {
    const d = await api(`/ozon-fbo/payouts?${qs({ from, to })}`);
    const ddmm = (s) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}` : '');
    const cab = (c) => {
      if (c.error) return `<div style="color:var(--loss)">${wsEsc(c.name || c.clientId)}: не удалось получить выплаты — ${wsEsc(c.error)}</div>`;
      const list = c.payouts.map((p) => `<div style="display:flex;justify-content:space-between;gap:8px"><span>${ddmm(p.begin)}–${ddmm(p.end)}</span><b>${fmtMoney(p.paid)}</b></div>`).join('');
      return `<div style="margin-top:6px">
        <div style="font-weight:600">${wsEsc(c.name || 'Кабинет ' + c.clientId)}</div>
        Выплачено: <b style="color:var(--accent)">${fmtMoney(c.paid)}</b>${c.payouts.length ? ` <details style="display:inline"><summary style="display:inline;cursor:pointer;color:var(--text-muted)">${c.payouts.length} выпл. ▾</summary><div style="padding:4px 0 2px 10px;max-width:260px">${list}</div></details>` : ''}<br>
        Ozon ещё должен: <b style="font-size:14px">${fmtMoney(c.owed)}</b><br>
        <span style="color:var(--text-muted)">Долг Ozon на начало (${ddmm(c.periodFrom)}): ${fmtMoney(c.openingBalance)}</span>
      </div>`;
    };
    const many = d.cabinets.filter((c) => !c.error).length > 1;
    el.innerHTML = `<div style="border:1px solid var(--border);border-radius:8px;padding:8px 10px;background:#FAFBFC">
      <b>💸 Выплаты Ozon за период</b> <span style="font-size:11px;color:var(--text-faint)">по неделям Ozon (пн–вс)</span>
      ${many ? `<div style="margin-top:4px">Всего выплачено: <b style="color:var(--accent)">${fmtMoney(d.total.paid)}</b> · Ozon ещё должен: <b>${fmtMoney(d.total.owed)}</b></div>` : ''}
      ${d.cabinets.map(cab).join('')}
    </div>`;
  } catch (err) {
    el.innerHTML = `<span style="color:var(--loss)">Выплаты Ozon: не удалось загрузить — ${wsEsc(err.message)}</span>`;
  }
}

function wsShipRender() {
  const d = wsShipData;
  if (!d) return;
  const tbody = document.querySelector('#wsShipTable tbody');
  {
    const t = d.totals;
    const col = (n) => (n >= 0 ? 'var(--accent)' : 'var(--loss)');
    document.getElementById('wsShipTotals').innerHTML = `<b>${t.orders} заказ(ов) · ${t.qty} шт</b><br>
      Закуп <b>${fmtMoney(t.cogs)}</b> · Продажа <b>${fmtMoney(t.revenue)}</b> · Ozon ≈ ${fmtMoney(t.fees)} · Налог ${fmtMoney(t.tax)}<br>
      ${t.extraCogs ? `<span style="color:var(--text-muted)">в т.ч. закуп по товарам ${fmtMoney(t.itemsCogs)} + доплата ${fmtMoney(t.extraCogs)}</span><br>` : ''}
      Чистая прибыль: <b style="color:${col(t.profit)};font-size:14px">${fmtMoney(t.profit)}</b>`;
    const extraRow = t.extraCogs ? `<tr style="color:#0369a1"><td>➕ Доплата к закупу (вручную)</td><td></td><td class="num">${fmtMoney(t.extraCogs)}</td><td></td><td></td><td></td><td class="num">−${fmtMoney(t.extraCogs)}</td></tr>` : '';
    const tot = extraRow + `<tr style="font-weight:700;border-top:2px solid var(--border)"><td>Итого</td><td class="num">${t.qty}</td><td class="num">${fmtMoney(t.cogs)}</td><td class="num">${fmtMoney(t.revenue)}</td><td class="num">${fmtMoney(t.fees)}</td><td class="num">${fmtMoney(t.tax)}</td><td class="num" style="color:${col(t.profit)}">${fmtMoney(t.profit)}</td></tr>`;
    const moreBtn = (kind, left) => `<button type="button" class="btn btn--ghost" data-ship-more="${kind}" style="width:100%;margin-top:6px">Показать ещё ${Math.min(10, left)} ▾ <span style="color:var(--text-faint)">(осталось ${left})</span></button>`;
    const itemsMore = d.rows.length - wsShipLimit.items;
    tbody.innerHTML = d.rows.length ? d.rows.slice(0, wsShipLimit.items).map((r) => `
      <tr>
        <td style="max-width:170px">${wsEsc(r.name)}<div style="font-size:10.5px;color:var(--text-faint)">${wsEsc(r.offerId)} · ${r.orders} зак.</div></td>
        <td class="num">${r.qty}</td>
        <td class="num">${r.noCost ? '<span style="color:var(--loss)" title="Нет себестоимости — заполните в «Товарах»">нет</span>' : fmtMoney(r.cogs)}</td>
        <td class="num">${fmtMoney(r.revenue)}</td>
        <td class="num">${r.estimated ? '≈ ' : ''}${fmtMoney(r.fees)}</td>
        <td class="num">${fmtMoney(r.tax)}</td>
        <td class="num"><b style="color:${col(r.profit)}">${r.estimated || r.noCost ? '≈ ' : ''}${fmtMoney(r.profit)}</b></td>
      </tr>`).join('') + (itemsMore > 0 ? `<tr><td colspan="7">${moreBtn('items', itemsMore)}</td></tr>` : '') + tot : '<tr><td colspan="7" style="color:var(--text-faint)">За период отправок нет</td></tr>';
    // По дням: строка дня (заказы, штук, закуп, продажа, чистая) → раскрывается список товаров дня.
    const fmtDay = (iso) => { const [yy, mm, dd] = iso.split('-'); const wd = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][new Date(`${iso}T12:00:00Z`).getUTCDay()]; return `${dd}.${mm} ${wd}`; };
    const daysMore = d.days.length - wsShipLimit.days;
    document.getElementById('wsShipDays').innerHTML = d.days.length ? d.days.slice(0, wsShipLimit.days).map((day) => `
      <details style="border:1px solid var(--border);border-radius:8px;margin:0 0 6px;padding:6px 8px">
        <summary style="cursor:pointer;display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;font-size:12.5px">
          <span><b>${fmtDay(day.date)}</b> · ${day.orders} зак. · ${day.qty} шт</span>
          <span>закуп <b>${fmtMoney(day.cogs)}</b> · продажа ${fmtMoney(day.revenue)} · <b style="color:${col(day.profit)}">${fmtMoney(day.profit)}</b></span>
        </summary>
        <table class="table" style="font-size:11.5px;margin-top:6px">
          <thead><tr><th>Товар</th><th class="num">Шт</th><th class="num">Закуп</th><th class="num">Продажа</th><th class="num">Чистая</th></tr></thead>
          <tbody>${day.items.map((r, idx) => `<tr ${idx >= 10 ? `data-day-extra="${day.date}" hidden` : ''}>
            <td style="max-width:170px">${wsEsc(r.name)}<div style="font-size:10.5px;color:var(--text-faint)">${wsEsc(r.offerId)}</div></td>
            <td class="num">${r.qty}</td>
            <td class="num">${r.noCost ? '<span style="color:var(--loss)">нет</span>' : fmtMoney(r.cogs)}</td>
            <td class="num">${fmtMoney(r.revenue)}</td>
            <td class="num" style="color:${col(r.profit)}">${r.estimated || r.noCost ? '≈ ' : ''}${fmtMoney(r.profit)}</td>
          </tr>`).join('')}</tbody>
        </table>
        ${day.extraCogs ? `<div style="display:flex;justify-content:space-between;font-size:11.5px;padding:4px 2px;border-top:1px dashed var(--border);color:#0369a1"><span>➕ Доплата к закупу (вручную)</span><b>${fmtMoney(day.extraCogs)}</b></div>` : ''}
        ${day.items.length > 10 ? `<button type="button" class="btn btn--ghost" data-ship-day-more="${day.date}" style="width:100%;margin-top:4px">Показать ещё ${day.items.length - 10} ▾</button>` : ''}
      </details>`).join('') + (daysMore > 0 ? moreBtn('days', daysMore) : '') : '<div style="color:var(--text-faint);font-size:12.5px">За период отправок нет</div>';
    document.getElementById('wsShipHint').textContent = `Отправлено = заказы FBS «в доставке» и «доставлен» (отменённые не входят), по дню, когда Ozon принял отправление. Налог ${d.taxPct}%. Расходы Ozon: для доставленных — реальные, для ещё в пути — по тарифам из карточки (≈).${t.noCost ? ` У ${t.noCost} товар(ов) нет себестоимости — прибыль завышена.` : ''}`;
  }
}

// «Показать ещё»: +10 дней / +10 товаров; внутри дня — раскрыть остальные товары.
document.addEventListener('click', (e) => {
  const more = e.target.closest('[data-ship-more]');
  if (more) { wsShipLimit[more.dataset.shipMore] += 10; wsShipRender(); return; }
  const dm = e.target.closest('[data-ship-day-more]');
  if (dm) {
    document.querySelectorAll(`[data-day-extra="${dm.dataset.shipDayMore}"]`).forEach((tr) => { tr.hidden = false; });
    dm.remove();
  }
});


// ---------------------------------------------------------------------
// Вешалка 360° — одежда как в Shopify: три фото без фона (спереди / сбоку / сзади).
// Фон убирается прямо в браузере (@imgly/background-removal, без платных сервисов),
// фото обрезается по краям вещи и грузится тем же путём, что и обычные фото товара.
// ---------------------------------------------------------------------
const MM_HANGER_SLOTS = [['front', 'Спереди'], ['side', 'Сбоку'], ['back', 'Сзади']];
let mmHanger = { front: null, side: null, back: null };
let mmBgLib = null;

function mmHangerSet(h) {
  mmHanger = { front: h?.front ?? null, side: h?.side ?? null, back: h?.back ?? null };
  const st = document.getElementById('mmHangerStatus');
  if (st) st.textContent = '';
  mmHangerRender();
}

/** Все три фото есть → объект; ни одного → null; часть → null (в приложение не уходит, предупреждаем). */
function mmHangerPayload() {
  const n = MM_HANGER_SLOTS.filter(([k]) => mmHanger[k]).length;
  return n === 3 ? { ...mmHanger } : null;
}

// Режим показа: card — обычная карточка, hanger — вешалка (3 фото), shelf — полочка (1 фото сбоку).
let mmDisplayMode = 'card';

function mmDisplaySet(mode, shelfImage, hanger) {
  const hasHanger = !!(hanger && hanger.front && hanger.side && hanger.back);
  mmDisplayMode = mode || (hasHanger ? 'hanger' : 'card');
  if (mmDisplayMode === 'shelf' && shelfImage) mmHanger.side = shelfImage;
  document.querySelectorAll('input[name="mmDisplayMode"]').forEach((r) => {
    r.checked = r.value === mmDisplayMode;
    r.onchange = () => { mmDisplayMode = r.value; mmHangerRender(); };
  });
  mmHangerRender();
}

function mmHangerRender() {
  const box = document.getElementById('mmHangerSlots');
  if (!box) return;
  const hint = document.getElementById('mmDisplayHint');
  const mode = typeof mmDisplayMode === 'string' ? mmDisplayMode : 'card';
  if (hint) {
    hint.innerHTML = mode === 'hanger'
      ? 'Загрузите 3 фото вещи на вешалке: <b>спереди</b>, <b>сбоку</b> и <b>сзади</b>. В приложении вещь висит боком, по нажатию поворачивается к покупателю, в шторке крутится на 360°.'
      : mode === 'shelf'
        ? 'Загрузите 1 фото пары <b>сбоку</b>. В приложении пара стоит на стеклянной полочке в витрине в 2 колонки, по нажатию «подъезжает» крупно — с ценой, размером и «В корзину».'
        : 'Товар показывается обычной карточкой. Фото ниже не используются.';
  }
  const slots = mode === 'shelf' ? [['side', 'Сбоку (для полочки)']] : MM_HANGER_SLOTS;
  box.style.display = mode === 'card' ? 'none' : 'grid';
  box.style.gridTemplateColumns = mode === 'shelf' ? 'minmax(0,320px)' : 'repeat(3,1fr)';
  box.innerHTML = slots.map(([k, label]) => `
    <div style="border:1px dashed var(--border,#ccc);border-radius:10px;padding:8px;text-align:center;background:linear-gradient(#f3f1f4,#e2e3e6)">
      <div style="font-weight:700;margin-bottom:6px">${label}</div>
      <div style="height:180px;display:flex;align-items:center;justify-content:center">
        ${mmHanger[k] ? `<img src="${mmEsc(mmHanger[k])}" style="max-height:180px;max-width:100%">` : '<span class="panel__hint">нет фото</span>'}
      </div>
      <div style="display:flex;gap:6px;justify-content:center;margin-top:6px">
        <button type="button" class="btn btn--ghost" data-hanger-pick="${k}">${mmHanger[k] ? 'Заменить' : 'Загрузить'}</button>
        ${mmHanger[k] && k === 'side' ? `<button type="button" class="btn btn--ghost" data-hanger-flip="${k}" title="Отразить зеркально — носок смотрит в другую сторону">↔ Отразить</button>` : ''}
        ${mmHanger[k] ? `<button type="button" class="btn btn--ghost" data-hanger-del="${k}">✕</button>` : ''}
      </div>
    </div>`).join('');
  const n = MM_HANGER_SLOTS.filter(([k]) => mmHanger[k]).length;
  const st = document.getElementById('mmHangerStatus');
  if (st && !st.dataset.busy) {
    if (mode === 'shelf') {
      st.style.color = mmHanger.side ? 'var(--text-faint)' : 'var(--warn)';
      st.textContent = mmHanger.side ? 'Готово: пара будет на полочке в приложении после «Сохранить».' : 'Нет фото сбоку — без него товар покажется обычной карточкой.';
    } else if (mode === 'hanger') {
      st.style.color = n === 3 ? 'var(--text-faint)' : 'var(--warn)';
      st.textContent = n === 3 ? 'Готово: вещь будет на вешалке в приложении после «Сохранить».'
        : `Загружено ${n} из 3 — пока нет всех трёх фото, вешалка в приложении не появится.`;
    } else st.textContent = '';
  }
  box.querySelectorAll('[data-hanger-pick]').forEach((b) => b.addEventListener('click', () => mmHangerPick(b.dataset.hangerPick)));
  box.querySelectorAll('[data-hanger-del]').forEach((b) => b.addEventListener('click', () => { mmHanger[b.dataset.hangerDel] = null; mmHangerRender(); }));
  box.querySelectorAll('[data-hanger-flip]').forEach((b) => b.addEventListener('click', () => mmHangerFlip(b.dataset.hangerFlip)));
}

function mmHangerPick(slot) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,image/webp';
  input.onchange = () => { if (input.files[0]) mmHangerUpload(slot, input.files[0]); };
  input.click();
}

async function mmRemoveBg(file) {
  // 1.4.5 на jsdelivr собран с ошибкой (lodash: нет export memoize) — модуль не грузился, фон не убирался.
  if (!mmBgLib) mmBgLib = await import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.5.5/+esm');
  const fn = mmBgLib.removeBackground || mmBgLib.default;
  return fn(file, { output: { format: 'image/png' } });
}

/** Обрезка по краям вещи (прозрачные поля убираем) и уменьшение до 900px по высоте → PNG File. */
async function mmHangerTrim(blob, name) {
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (data[(y * c.width + x) * 4 + 3] > 16) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) { x0 = 0; y0 = 0; x1 = c.width - 1; y1 = c.height - 1; }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const k = Math.min(1, 900 / h);
  const out = document.createElement('canvas');
  out.width = Math.round(w * k); out.height = Math.round(h * k);
  out.getContext('2d').drawImage(c, x0, y0, w, h, 0, 0, out.width, out.height);
  const png = await new Promise((r) => out.toBlob(r, 'image/png'));
  return new File([png], name.replace(/\.[^.]+$/, '') + '-hanger.png', { type: 'image/png' });
}

async function mmHangerUpload(slot, file) {
  const st = document.getElementById('mmHangerStatus');
  st.dataset.busy = '1';
  st.style.color = 'var(--text-faint)';
  try {
    let blob = file;
    if (document.getElementById('mmHangerRemoveBg').checked) {
      st.textContent = 'Убираю фон… (первый раз дольше — загружается модель)';
      try {
        blob = await mmRemoveBg(file);
      } catch (err) {
        console.warn('Фон не убрался:', err);
        st.textContent = 'Фон убрать не получилось — загружаю фото как есть.';
        blob = file;
      }
    }
    st.textContent = 'Загружаю…';
    const trimmed = await mmHangerTrim(blob, file.name);
    mmHanger[slot] = await uploadMyMarketFile(trimmed);
    delete st.dataset.busy;
    mmHangerRender();
  } catch (err) {
    delete st.dataset.busy;
    st.textContent = err.message;
    st.style.color = 'var(--loss)';
  }
}


// ---------------------------------------------------------------------
// Размеры одежды (S, M, L, XL…): строка через запятую + быстрые кнопки.
// ---------------------------------------------------------------------
const MM_SIZE_PRESETS = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL'];

function mmSizesPayload() {
  const el = document.getElementById('mmSizes');
  if (!el) return [];
  return [...new Set(el.value.split(/[,;\/|\s]+/).map((x) => x.trim()).filter(Boolean))].slice(0, 20);
}

/** «Мир одежды» в карточке: для кого + бренд (подсказки — из списка брендов). */
let mmBrandsLoaded = false;
function mmClothesSet(gender, brand) {
  const g = document.getElementById('mmGender');
  const b = document.getElementById('mmBrand');
  if (g) g.value = gender || '';
  if (b) b.value = brand || '';
  if (!mmBrandsLoaded) {
    mmBrandsLoaded = true;
    api('/shop-admin/showcases/clothes-world/brands')
      .then((list) => {
        const dl = document.getElementById('mmBrandList');
        if (dl) dl.innerHTML = list.map((x) => `<option value="${String(x.name).replace(/"/g, '&quot;')}"></option>`).join('');
      })
      .catch(() => { mmBrandsLoaded = false; });
  }
}

function mmSizesSet(list) {
  const el = document.getElementById('mmSizes');
  if (!el) return;
  el.value = Array.isArray(list) ? list.join(', ') : '';
  mmSizesRenderQuick();
  el.oninput = mmSizesRenderQuick;
}

function mmSizesRenderQuick() {
  const box = document.getElementById('mmSizeQuick');
  if (!box) return;
  const cur = mmSizesPayload();
  box.innerHTML = MM_SIZE_PRESETS.map((z) => `<button type="button" class="btn ${cur.includes(z) ? '' : 'btn--ghost'}" data-size="${z}" style="min-width:44px;padding:4px 10px">${z}</button>`).join('');
  box.querySelectorAll('[data-size]').forEach((b) => b.addEventListener('click', () => {
    const z = b.dataset.size;
    const list = mmSizesPayload();
    const next = list.includes(z) ? list.filter((x) => x !== z) : [...list, z];
    // Порядок как в стандартной сетке, свои размеры — в конце.
    next.sort((a, c) => (MM_SIZE_PRESETS.indexOf(a) + 1 || 99) - (MM_SIZE_PRESETS.indexOf(c) + 1 || 99));
    document.getElementById('mmSizes').value = next.join(', ');
    mmSizesRenderQuick();
  }));
}


/** Отразить фото зеркально (кроссовок смотрит носком в другую сторону) и загрузить заново. */
async function mmHangerFlip(slot) {
  const url = mmHanger[slot];
  if (!url) return;
  const st = document.getElementById('mmHangerStatus');
  st.dataset.busy = '1';
  st.style.color = 'var(--text-faint)';
  st.textContent = 'Отражаю…';
  try {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) throw new Error('не удалось открыть фото');
    const bmp = await createImageBitmap(await res.blob());
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext('2d');
    ctx.translate(c.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(bmp, 0, 0);
    const png = await new Promise((r) => c.toBlob(r, 'image/png'));
    const name = (url.split('/').pop() || 'photo').replace(/\.[^.]+$/, '').replace(/-flip$/, '') + '-flip.png';
    mmHanger[slot] = await uploadMyMarketFile(new File([png], name, { type: 'image/png' }));
    delete st.dataset.busy;
    mmHangerRender();
    st.textContent = 'Отражено. Нажмите «Сохранить», чтобы применить.';
  } catch (err) {
    delete st.dataset.busy;
    st.textContent = 'Не получилось отразить: ' + err.message;
    st.style.color = 'var(--loss)';
  }
}


// =====================================================================
// Настройки → Ключи сервисов (ИИ, SMS)
// =====================================================================
function skEsc(v) { return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

async function loadServiceKeys() {
  const box = document.getElementById('serviceKeysList');
  if (!box) return;
  let list;
  try { list = await api('/settings/service-keys'); } catch (e) { box.textContent = 'Не удалось загрузить: ' + e.message; return; }
  box.innerHTML = list.map((k) => `
    <div class="sk-row" data-sk="${skEsc(k.name)}" style="border:1px solid var(--border,#e5e7eb);border-radius:10px;padding:10px 12px;margin:8px 0">
      <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <b>${skEsc(k.label)}</b>
        <span style="color:${k.masked ? '#16a34a' : '#dc2626'}">${k.masked ? 'задан ' + skEsc(k.masked) : 'не задан'}${k.updatedAt ? ' · изменён ' + new Date(k.updatedAt).toLocaleString('ru-RU') : ''}</span>
      </div>
      <div style="color:#6b7280;font-size:12px;margin:2px 0 8px">${skEsc(k.name)} — ${skEsc(k.hint)}</div>
      <form class="inline-form sk-form">
        <input type="password" name="value" placeholder="Вставьте новый ключ" autocomplete="new-password" data-lpignore="true" data-1p-ignore required style="flex:3 1 260px" />
        <button class="btn btn--accent" type="submit">Сохранить</button>
        ${k.canTest ? '<button class="btn sk-test" type="button">Проверить</button>' : ''}
      </form>
      <div class="sk-msg" style="font-size:13px;margin-top:6px"></div>
    </div>`).join('');
  box.querySelectorAll('.sk-row').forEach((row) => {
    const name = row.dataset.sk;
    const msg = row.querySelector('.sk-msg');
    row.querySelector('.sk-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = ev.target.elements.value;
      msg.textContent = 'Сохраняю…';
      try {
        const r = await api('/settings/service-keys/' + encodeURIComponent(name), { method: 'PUT', body: JSON.stringify({ value: input.value }) });
        input.value = '';
        msg.textContent = r.test ? (r.test.ok ? '✓ Сохранено. ' : '⚠️ Сохранено, но: ') + r.test.message : '✓ Сохранено';
        msg.style.color = !r.test || r.test.ok ? '#16a34a' : '#dc2626';
        setTimeout(loadServiceKeys, 2500);
      } catch (e) { msg.textContent = 'Ошибка: ' + e.message; msg.style.color = '#dc2626'; }
    });
    const t = row.querySelector('.sk-test');
    if (t) t.addEventListener('click', async () => {
      msg.textContent = 'Проверяю…'; msg.style.color = '';
      try { const r = await api('/settings/service-keys/' + encodeURIComponent(name) + '/test', { method: 'POST' }); msg.textContent = r.message; msg.style.color = r.ok ? '#16a34a' : '#dc2626'; }
      catch (e) { msg.textContent = 'Ошибка: ' + e.message; msg.style.color = '#dc2626'; }
    });
  });
}
