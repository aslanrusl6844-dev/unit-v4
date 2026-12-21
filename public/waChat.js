// Чат WhatsApp в новой админке (номер My Market): диалоги слева, переписка справа, карточка клиента.
// Входящие сохраняет вебхук Meta; ответить можно в течение 24 ч после сообщения клиента (правило WhatsApp).
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => `${Math.round(Number(n) || 0).toLocaleString('ru-RU')} ₸`;
  const fmtPhone = (p) => { const d = String(p || ''); return d.length === 11 ? `+${d[0]} ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7, 9)} ${d.slice(9)}` : '+' + d; };
  const shellOn = () => document.body.classList.contains('mm-shell');
  const ST = { pending_payment: 'ждёт оплаты', paid: 'оплачен', picked: 'курьер забрал', in_transit: 'в пути', delivered: 'выдан', cancelled: 'отменён' };
  const QUICK = ['Здравствуйте! Чем помочь?', 'Заказ собран, скоро передадим курьеру 📦', 'Курьер уже в пути 🚗', 'Спасибо за покупку! Будем рады отзыву ⭐'];

  function when(d) {
    const t = new Date(d); const now = new Date();
    const same = t.toDateString() === now.toDateString();
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (same) return t.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (t.toDateString() === y.toDateString()) return 'вчера';
    return t.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
  }
  const initials = (name, phone) => (String(name || '').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2) || String(phone).slice(-2)).toUpperCase();
  const tick = (s) => (s === 'read' ? '<span class="wa-tick wa-tick--read">✓✓</span>' : s === 'delivered' ? '<span class="wa-tick">✓✓</span>' : s === 'failed' ? '<span class="wa-tick wa-tick--bad">⚠</span>' : s === 'sent' ? '<span class="wa-tick">✓</span>' : '');

  let st = { threads: [], q: '', phone: null, thread: null, err: '', sending: false };
  let timer = null;

  function page() {
    let p = document.getElementById('page-wachat');
    if (!p) {
      p = document.createElement('section');
      p.className = 'page'; p.id = 'page-wachat'; p.hidden = true;
      p.innerHTML = '<div id="waRoot"></div>';
      document.querySelector('.pages')?.appendChild(p);
    }
    return document.getElementById('waRoot');
  }

  function media(m) {
    if (!m.mediaId) return '';
    const src = `/api/wa-chat/media/${encodeURIComponent(m.mediaId)}`;
    if (m.kind === 'image' || m.kind === 'sticker') return `<a href="${src}" target="_blank" rel="noopener"><img class="wa-img" src="${src}" alt="фото" loading="lazy"></a>`;
    if (m.kind === 'audio') return `<audio controls preload="none" src="${src}"></audio>`;
    if (m.kind === 'video') return `<video controls preload="none" src="${src}" class="wa-img"></video>`;
    return `<a href="${src}" target="_blank" rel="noopener">📄 открыть файл</a>`;
  }

  function render() {
    const root = page(); if (!root) return;
    const t = st.thread;
    const list = st.threads.map((x) => `
      <button class="wa-th ${x.phone === st.phone ? 'on' : ''}" data-wath="${esc(x.phone)}">
        <span class="wa-ava">${esc(initials(x.name, x.phone))}</span>
        <span class="wa-th__mid"><b>${esc(x.name || fmtPhone(x.phone))}</b>
          <small>${esc(x.roles[0] || (x.orders ? `покупатель · заказов ${x.orders}` : 'новый контакт'))}</small>
          <span class="wa-th__last">${x.last.direction === 'out' ? 'Вы: ' : ''}${esc(x.last.text)}</span></span>
        <span class="wa-th__r"><small>${when(x.last.at)}</small>${x.unread ? `<i>${x.unread}</i>` : ''}</span>
      </button>`).join('') || `<p class="wa-empty">${st.q ? 'Ничего не нашлось' : 'Сообщений пока нет. Как только клиент напишет на WhatsApp My Market, чат появится здесь.'}</p>`;

    let right = '<div class="wa-placeholder">Выберите чат слева</div>';
    if (t) {
      const msgs = t.messages.map((m) => `
        <div class="wa-msg wa-msg--${m.direction}">
          ${media(m)}
          ${m.text ? `<div class="wa-msg__t">${esc(m.text)}</div>` : ''}
          <div class="wa-msg__m">${when(m.at)} ${m.direction === 'out' ? tick(m.status) : ''}</div>
          ${m.status === 'failed' ? `<div class="wa-msg__err">Не доставлено: ${esc(m.error || '')}</div>` : ''}
        </div>`).join('');
      const left = t.windowEndsAt ? Math.max(0, Math.round((new Date(t.windowEndsAt) - Date.now()) / 3600000)) : 0;
      right = `
        <div class="wa-head"><span class="wa-ava">${esc(initials(t.name, t.phone))}</span>
          <div style="flex:1;min-width:0"><b>${esc(t.name || fmtPhone(t.phone))}</b><small>${esc(fmtPhone(t.phone))}${t.roles.length ? ' · ' + esc(t.roles.join(', ')) : ''}</small></div>
          <a class="btn btn--ghost" href="tel:+${esc(t.phone)}" title="Позвонить клиенту">📞 Позвонить</a></div>
        <div class="wa-body" id="waBody">${msgs || '<p class="wa-empty">Нет сообщений</p>'}</div>
        <div class="wa-foot">
          ${t.windowOpen ? `<div class="wa-quick">${QUICK.map((q) => `<button data-waq="${esc(q)}">${esc(q)}</button>`).join('')}</div>
            <div class="wa-input"><textarea id="waText" rows="2" maxlength="4000" placeholder="Написать сообщение… (Enter — отправить, Shift+Enter — новая строка)"></textarea><button class="btn" data-wasend="1" ${st.sending ? 'disabled' : ''}>${st.sending ? '…' : 'Отправить'}</button></div>
            <small class="wa-hint">Можно отвечать ещё ~${left} ч — потом WhatsApp разрешит писать только после нового сообщения клиента.</small>`
          : '<div class="wa-closed">Прошло больше 24 часов после сообщения клиента — WhatsApp не разрешает писать первым обычным текстом. Ответить можно, когда клиент снова напишет, или позвоните ему.</div>'}
          ${st.err ? `<div class="wa-closed" style="background:#FDECEE;color:#C21A3E">${esc(st.err)}</div>` : ''}
        </div>`;
    }
    const side = t ? `
      <div class="panel" style="margin:0"><b>Клиент</b>
        <div class="ozline"><span>Телефон</span><b>${esc(fmtPhone(t.phone))}</b></div>
        ${t.roles.map((r) => `<div class="ozline"><span>${esc(r)}</span></div>`).join('')}
        <div style="margin-top:10px;font-weight:600">Заказы</div>
        ${t.orders.map((o) => `<div class="ozline"><span>№ ${esc(o.number)} · ${esc(ST[o.status] || o.status)}</span><b>${money(o.total)}</b></div>`).join('') || '<p style="color:var(--text-muted);font-size:13px">Заказов нет</p>'}
        ${t.orders.length ? '<button class="btn btn--ghost" data-nav="orders" style="margin-top:8px">Открыть «Заказы»</button>' : ''}
      </div>` : '';

    root.innerHTML = `
      <div class="wa">
        <div class="wa-list"><input id="waSearch" placeholder="Поиск: имя, телефон, текст" value="${esc(st.q)}"><div class="wa-list__rows">${list}</div></div>
        <div class="wa-chat">${right}</div>
        <div class="wa-side">${side}</div>
      </div>`;
    const body = document.getElementById('waBody'); if (body) body.scrollTop = body.scrollHeight;
  }

  async function loadThreads() {
    try { st.threads = await api(`/wa-chat/threads?q=${encodeURIComponent(st.q)}`); } catch (e) { st.threads = []; st.err = String(e?.message || e); }
  }
  async function loadThread() {
    if (!st.phone) return;
    try { st.thread = await api(`/wa-chat/threads/${encodeURIComponent(st.phone)}`); } catch (e) { st.err = String(e?.message || e); }
  }
  function keepDraft(fn) {
    const ta = document.getElementById('waText');
    const draft = ta ? ta.value : '';
    const focused = document.activeElement === ta;
    fn();
    const nt = document.getElementById('waText');
    if (nt && draft) nt.value = draft;
    if (nt && focused) nt.focus();
  }
  async function refresh(full) {
    if (document.getElementById('page-wachat')?.hidden) { stop(); return; }
    await Promise.all([loadThreads(), full !== false ? loadThread() : null]);
    keepDraft(render);
    updateBadge();
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }

  window.loadWaChatPage = async function () {
    page(); render();
    await refresh();
    if (!st.phone && st.threads.length && window.innerWidth > 900) { st.phone = st.threads[0].phone; await loadThread(); keepDraft(render); updateBadge(); }
    stop(); timer = setInterval(() => refresh(), 8000);
  };

  async function send() {
    const ta = document.getElementById('waText');
    const text = (ta?.value || '').trim();
    if (!text || !st.phone || st.sending) return;
    st.sending = true; st.err = ''; render();
    try {
      await api(`/wa-chat/threads/${encodeURIComponent(st.phone)}/send`, { method: 'POST', body: JSON.stringify({ text }) });
      await loadThread(); await loadThreads();
    } catch (e) {
      st.err = String(e?.message || e).split(' — ').slice(1).join(' — ') || String(e?.message || e);
      st.sending = false; render();
      const nt = document.getElementById('waText'); if (nt) nt.value = text;
      return;
    }
    st.sending = false; render();
  }

  document.addEventListener('click', async (e) => {
    const root = document.getElementById('waRoot');
    const b = e.target.closest('button'); if (!b || !root || !root.contains(b)) return;
    if (b.dataset.wath) { st.phone = b.dataset.wath; st.err = ''; await loadThread(); await loadThreads(); render(); updateBadge(); }
    if (b.dataset.waq) { const ta = document.getElementById('waText'); if (ta) { ta.value = b.dataset.waq; ta.focus(); } }
    if (b.dataset.wasend) send();
  });
  document.addEventListener('keydown', (e) => {
    if (e.target?.id === 'waText' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  });
  let searchT = null;
  document.addEventListener('input', (e) => {
    if (e.target?.id !== 'waSearch') return;
    st.q = e.target.value;
    clearTimeout(searchT);
    searchT = setTimeout(async () => { await loadThreads(); render(); const s = document.getElementById('waSearch'); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }, 300);
  });

  // Красная точка «есть непрочитанные» у кнопки WhatsApp в шапке.
  async function updateBadge() {
    const el = document.getElementById('mmWaBadge'); if (!el || !shellOn()) return;
    try { const { unread } = await api('/wa-chat/unread'); el.textContent = unread > 99 ? '99+' : String(unread); el.hidden = !unread; } catch { el.hidden = true; }
  }
  setTimeout(updateBadge, 3000);
  setInterval(() => { if (!document.hidden) updateBadge(); }, 30000);

  if (typeof PAGE_LOADERS !== 'undefined') PAGE_LOADERS.wachat = () => window.loadWaChatPage();
  page();
})();
