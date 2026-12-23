// «Накладные по районам»: оплаченные заказы разложены по районам и микрорайонам 2ГИС,
// накладные выбранных районов скачиваются одним PDF в порядке доставки.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COLORS = ['#005BFF', '#E5484D', '#12A150', '#D98200', '#8E4EC6', '#0E9BB5', '#D6409F', '#5B6878'];
  const plural = (n, a, b, c) => { const x = Math.abs(n) % 100, y = x % 10; return `${n} ${x > 10 && x < 20 ? c : y === 1 ? a : y >= 2 && y <= 4 ? b : c}`; };
  const zak = (n) => plural(n, 'заказ', 'заказа', 'заказов');
  const st = { data: null, err: '', city: '', level: 'd', sel: new Set(), old: false, busy: false, note: '' };
  let root = null, map = null, marks = [], fitted = '';

  const shown = () => (st.data ? st.data.orders : []).filter((o) => st.old || !o.downloaded);
  const cities = () => { const m = new Map(); shown().forEach((o) => m.set(o.city, (m.get(o.city) || 0) + 1)); return [...m].sort((a, b) => b[1] - a[1]); };
  const inCity = () => shown().filter((o) => o.city === st.city);
  function groups() {
    const m = new Map();
    inCity().filter((o) => o.geoStatus === 'ok').forEach((o) => {
      const key = st.level === 'd' ? o.district : `${o.district}|${o.area || ''}`;
      if (!m.has(key)) m.set(key, { key, name: st.level === 'd' ? o.district : o.area || `${o.district}, остальные адреса`, district: o.district, orders: [], areas: new Set() });
      const g = m.get(key); g.orders.push(o); if (o.area) g.areas.add(o.area);
    });
    const ds = [...new Set([...m.values()].map((g) => g.district))];
    return [...m.values()].map((g, i) => ({ ...g, color: COLORS[(st.level === 'd' ? ds.indexOf(g.district) : i) % COLORS.length] }));
  }
  // Порядок с сервера: сосед к соседу. Здесь только оставляем выбранное.
  const picked = () => { const gs = groups().filter((g) => st.sel.has(g.key)); const ids = new Map(gs.flatMap((g) => g.orders.map((o) => [o.id, g.color]))); return inCity().filter((o) => ids.has(o.id)).map((o) => ({ o, color: ids.get(o.id) })); };
  const mid = (g) => [g.orders.reduce((s, o) => s + o.lng, 0) / g.orders.length, g.orders.reduce((s, o) => s + o.lat, 0) / g.orders.length];
  function nearest() {
    const gs = groups(), on = gs.filter((g) => st.sel.has(g.key)), off = gs.filter((g) => !st.sel.has(g.key));
    if (!on.length || !off.length) return null;
    const d = (g) => Math.min(...on.map((x) => { const a = mid(x), b = mid(g); return Math.hypot((a[0] - b[0]) * 0.73, a[1] - b[1]); }));
    return off.sort((a, b) => d(a) - d(b))[0];
  }

  function render() {
    if (!root) return;
    const gs = groups(), pk = picked(), bad = inCity().filter((o) => o.geoStatus !== 'ok'), nr = nearest();
    const cs = cities();
    root.querySelector('#mmarTop').innerHTML = !st.data ? '' : `<div class="mmar__row" style="margin-top:14px">${cs.map(([c, n]) => `<button class="mmar__chip ${c === st.city ? 'on' : ''}" data-ar-city="${esc(c)}">${esc(c)}<i>${n}</i></button>`).join('')}
      <label style="display:flex;gap:6px;align-items:center;font-size:13px;color:#5B6878;cursor:pointer"><input type="checkbox" id="mmarOld" ${st.old ? 'checked' : ''}> показать уже скачанные</label>
      <div class="mmar__seg"><button data-ar-level="d" class="${st.level === 'd' ? 'on' : ''}">Районы</button><button data-ar-level="m" class="${st.level === 'm' ? 'on' : ''}">Микрорайоны</button></div></div>`;
    const list = root.querySelector('#mmarList');
    if (st.err) list.innerHTML = `<div class="mmar__bad">${esc(st.err)} <button class="link-btn" data-ar-reload="1">Повторить</button></div>`;
    else if (!st.data) list.innerHTML = '<p class="panel__hint">Раскладываю заказы по районам…</p>';
    else if (!cs.length) list.innerHTML = `<p class="panel__hint">${st.data.orders.length ? 'Все накладные уже скачаны. Чтобы скачать ещё раз, отметьте «показать уже скачанные».' : 'Оплаченных заказов нет.'}</p>`;
    else {
      list.innerHTML = (st.data.dgis ? '' : '<div class="mmar__bad" style="margin-bottom:10px">2ГИС не подключён: новые заказы не разложить по районам. Ключ — в «Настройки → Ключи сервисов».</div>')
        + gs.map((g) => `<label class="mmar__g ${st.sel.has(g.key) ? 'on' : ''}"><input type="checkbox" data-ar-group="${esc(g.key)}" ${st.sel.has(g.key) ? 'checked' : ''}><span class="mmar__dot" style="background:${g.color}"></span>
          <div><b>${esc(g.name)}</b><small>${esc(st.level === 'd' ? [...g.areas].join(', ') || 'без микрорайонов' : g.district)}</small></div><span class="mmar__n">${g.orders.length}</span></label>`).join('')
        + (bad.length ? `<div class="mmar__bad"><b>⚠️ Район не определён: ${bad.length}</b><small style="display:block;color:#5B6878;margin-bottom:8px">Уточните адрес у клиента и исправьте, заказ сам попадёт в свой район</small>
          ${bad.map((o) => `<small>№ ${esc(o.number)}</small><form class="mmar__fix" data-ar-fix="${esc(o.id)}"><input name="street" value="${esc(o.street)}" aria-label="Улица" style="flex:1" maxlength="120"><input name="house" value="${esc(o.house)}" aria-label="Дом" style="width:76px" maxlength="20"><button class="btn btn--ghost">Найти</button></form>`).join('')}</div>` : '');
    }
    const bar = root.querySelector('#mmarBar');
    bar.hidden = !gs.length;
    bar.innerHTML = `<div><b>${pk.length ? `Выбрано: ${zak(pk.length)}` : 'Отметьте район'}</b><small>${st.note ? esc(st.note) : pk.length ? esc(gs.filter((g) => st.sel.has(g.key)).map((g) => g.name).join(' + ')) : 'Можно сразу несколько'}</small></div>
      ${nr ? `<button class="btn btn--ghost" data-ar-add="${esc(nr.key)}">+ Рядом: ${esc(nr.name)} (${nr.orders.length})</button>` : ''}
      <button class="btn" data-ar-pdf="1" ${pk.length && !st.busy ? '' : 'disabled'}>${st.busy ? 'Собираю…' : pk.length ? `Скачать накладные (${pk.length})` : 'Скачать накладные'}</button>`;
    root.querySelector('#mmarRoute').innerHTML = pk.length ? `<div class="panel"><b style="font-size:17px">Порядок доставки</b><p class="panel__hint" style="margin:2px 0 8px">Каждый следующий адрес — ближайший к предыдущему. Так же лягут и накладные.</p>
      ${pk.map(({ o, color }, i) => `<div class="mmar__o"><span class="mmar__k" style="background:${color}">${i + 1}</span><div><b>${esc(o.street)}, ${esc(o.house)}${o.apartment ? `, кв. ${esc(o.apartment)}` : ''}</b><small>${esc([o.district, o.area].filter(Boolean).join(' · '))}</small></div><div style="text-align:right">№ ${esc(o.number)}<small>${esc(o.items)}</small></div></div>`).join('')}</div>` : '';
    drawMap(gs, pk).catch((e) => console.warn('Карта районов:', e));
  }

  // --- карта 2ГИС: круги микрорайонов и точки заказов ---
  let glLoading = null;
  const loadGl = () => (window.mapgl ? Promise.resolve() : (glLoading ||= new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://mapgl.2gis.com/api/js/v1'; s.onload = ok; s.onerror = () => { glLoading = null; no(new Error('не загрузилась')); }; document.head.appendChild(s); })));
  async function drawMap(gs, pk) {
    const box = root.querySelector('#mmarMap');
    const pts = gs.flatMap((g) => g.orders);
    box.hidden = !pts.length || !st.data.mapKey;
    if (box.hidden) return;
    try { await loadGl(); } catch { box.hidden = true; return; }
    if (!root || root.hidden) return;
    if (!map) map = new window.mapgl.Map(box, { center: [pts[0].lng, pts[0].lat], zoom: 11, key: st.data.mapKey, lang: 'ru' });
    marks.forEach((m) => m.destroy()); marks = [];
    const num = new Map(pk.map(({ o }, i) => [o.id, i + 1]));
    gs.forEach((g) => {
      const seen = new Set();
      g.orders.forEach((o) => {
        const c = o.circle; const k = c && `${c.lat},${c.lng}`;
        if (c && !seen.has(k)) { seen.add(k); marks.push(new window.mapgl.Circle(map, { coordinates: [c.lng, c.lat], radius: c.radius, color: `${g.color}${st.sel.has(g.key) ? '33' : '14'}`, strokeColor: g.color, strokeWidth: st.sel.has(g.key) ? 2 : 1 })); }
        const n = num.get(o.id);
        marks.push(new window.mapgl.HtmlMarker(map, { coordinates: [o.lng, o.lat], html: `<div style="transform:translate(-50%,-50%);width:${n ? 24 : 14}px;height:${n ? 24 : 14}px;border-radius:50%;background:${g.color};border:2px solid #fff;color:#fff;font:700 11px sans-serif;display:grid;place-items:center;box-shadow:0 1px 4px #0005">${n || ''}</div>` }));
      });
    });
    const key = `${st.city}|${pts.length}`;
    if (fitted !== key) {
      fitted = key;
      const x = pts.map((o) => o.lng), y = pts.map((o) => o.lat), pad = 0.006;
      map.fitBounds({ southWest: [Math.min(...x) - pad, Math.min(...y) - pad], northEast: [Math.max(...x) + pad, Math.max(...y) + pad] }, { padding: { top: 30, bottom: 30, left: 30, right: 30 } });
    }
  }

  async function load() {
    st.err = ''; st.data = null; render();
    try { st.data = await api('/shop-admin/orders/waybills-areas'); } catch (e) { st.err = 'Не удалось загрузить: ' + (e?.body?.error || e?.message || e); }
    pickCity();
    render();
  }
  function pickCity(keep) {
    const cs = cities().map(([c]) => c);
    if (!cs.includes(st.city)) { st.city = cs[0] || ''; keep = false; }
    const keys = groups().map((g) => g.key);
    st.sel = new Set(keep ? [...st.sel].filter((k) => keys.includes(k)) : []);
  }
  async function download() {
    const pk = picked(); if (!pk.length || st.busy) return;
    if (pk.length > 100) { st.note = 'За раз не больше 100 накладных. Уберите часть районов'; render(); return; }
    st.busy = true; st.note = ''; render();
    const names = groups().filter((g) => st.sel.has(g.key)).map((g) => g.name);
    try {
      const res = await fetch('/api/shop-admin/orders/waybills-areas-pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: pk.map(({ o }) => o.id), title: `${st.city}: ${names.join(', ')}`.slice(0, 200) }) });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `ошибка ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a'); a.href = url; a.download = `Накладные ${st.city} ${names.join(' ')} ${new Date().toLocaleDateString('ru-RU')}.pdf`.replace(/[^\p{L}\d .-]+/gu, ' ').slice(0, 120).replace(/(\.pdf)?$/, '.pdf');
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
      const n = Number(res.headers.get('X-Waybills-Included') || pk.length);
      const ids = new Set(pk.map(({ o }) => o.id)); st.data.orders.forEach((o) => { if (ids.has(o.id)) o.downloaded = true; });
      st.busy = false; pickCity(true);
      st.note = `Скачано накладных: ${n}${n < pk.length ? ` из ${pk.length}, остальные уже не ждут сборки` : ''}`;
    } catch (e) { st.busy = false; st.note = 'Не удалось скачать: ' + (e?.message || e); }
    render();
    if (st.note && root.querySelector('#mmarBar').hidden) root.querySelector('#mmarList').insertAdjacentHTML('afterbegin', `<p><b>✓ ${esc(st.note)}</b></p>`);
  }

  function open() {
    if (!root) {
      root = document.createElement('div'); root.className = 'mmar'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Накладные по районам');
      root.innerHTML = '<div class="mmar__in"><div class="mmar__row"><h1>Накладные по районам</h1><button class="btn btn--ghost" data-ar-close="1">Закрыть</button></div><div id="mmarTop"></div><div class="mmar__grid"><div id="mmarList"></div><div id="mmarMap" class="mmar__map" hidden></div></div><div class="mmar__bar" id="mmarBar" hidden></div><div id="mmarRoute"></div></div>';
      document.body.appendChild(root);
      root.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
        if (d.arClose) close();
        else if (d.arReload) load();
        else if (d.arCity) { st.city = d.arCity; st.sel = new Set(); st.note = ''; render(); }
        else if (d.arLevel) { st.level = d.arLevel; st.sel = new Set(); st.note = ''; render(); }
        else if (d.arAdd) { st.sel.add(d.arAdd); st.note = ''; render(); }
        else if (d.arPdf) download();
      });
      root.addEventListener('change', (e) => {
        const g = e.target.dataset.arGroup;
        if (g != null) { e.target.checked ? st.sel.add(g) : st.sel.delete(g); st.note = ''; render(); }
        if (e.target.id === 'mmarOld') { st.old = e.target.checked; st.note = ''; pickCity(true); render(); }
      });
      root.addEventListener('submit', async (e) => {
        const f = e.target.closest('[data-ar-fix]'); if (!f) return; e.preventDefault();
        const btn = f.querySelector('button'); btn.disabled = true; btn.textContent = '…';
        try {
          const r = await api(`/shop-admin/orders/${f.dataset.arFix}/address`, { method: 'POST', body: JSON.stringify({ street: f.street.value.trim(), house: f.house.value.trim() }) });
          if (r.found) { const keep = st.city; await load(); if (cities().some(([c]) => c === keep)) st.city = keep; render(); } else { btn.disabled = false; btn.textContent = 'Не нашёл'; }
        } catch (err) { btn.disabled = false; btn.textContent = 'Найти'; alert(err?.body?.error || err?.message || err); }
      });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && root && !root.hidden) close(); });
    }
    root.hidden = false; document.body.style.overflow = 'hidden'; st.note = ''; st.sel = new Set(); fitted = '';
    load();
  }
  function close() { root.hidden = true; document.body.style.overflow = ''; if (typeof loadMyMarketOrders === 'function') loadMyMarketOrders(); }
  document.addEventListener('click', (e) => { if (e.target.closest('#mmAreasBtn')) open(); });
})();
