// ---------------------------------------------------------------------
// «Бьюти-полка» — блок в редакторе витрины бренда (showcases.js).
// В приложении: под бегущей строкой товары на подставках, лента сама едет,
// нажали — карточка с «В корзину». Здесь: галочка «показывать», заголовок, фон,
// какие товары стоят на полке и их фото без фона (фон убирается в браузере).
// Помощники: api(), uploadMyMarketFile(), mmRemoveBg(), mmHangerTrim() — dashboard.js;
// scEsc(), scErr(), scState — showcases.js.
// ---------------------------------------------------------------------
const bs = { id: null, data: null, busy: false, status: '', kind: '', err: null };

function bsEl() { return document.getElementById('bsRoot'); }

async function bsMount() {
  const root = bsEl();
  const c = scState.current;
  if (!root || !c) return;
  if (!root.dataset.wired) {
    root.dataset.wired = '1';
    root.addEventListener('click', bsClick);
    root.addEventListener('change', bsChange);
  }
  if (bs.id !== c.id || !bs.data) {
    bs.id = c.id; bs.data = null; bs.err = null; bs.status = '';
    bsRender();
    try { bs.data = await api(`/shop-admin/showcases/${encodeURIComponent(c.id)}/beauty-shelf`); }
    catch (err) { bs.err = scErr(err); }
  }
  bsRender();
}

function bsSay(text, kind) {
  bs.status = text || ''; bs.kind = kind || '';
  const el = document.getElementById('bsStatus');
  if (el) { el.textContent = bs.status; el.style.color = kind === 'error' ? 'var(--loss)' : kind === 'ok' ? 'var(--profit)' : 'var(--text-muted)'; }
}

function bsRender() {
  const root = bsEl();
  const c = scState.current;
  if (!root || !c) return;
  if (bs.err) { root.innerHTML = `<div class="panel__hint" style="color:var(--loss)">Бьюти-полка: ${scEsc(bs.err)}</div>`; return; }
  if (!bs.data) { root.innerHTML = '<p class="panel__hint">Загружаю бьюти-полку…</p>'; return; }
  const d = bs.data;
  const products = (c.products || []).filter((p) => !p.missing);
  const onShelf = new Map(d.items.map((i) => [i.productId, i]));
  const all = d.items.length === 0;
  const rows = products.map((p) => {
    const it = onShelf.get(p.id);
    const on = all || !!it;
    const img = (it && it.img) || p.image;
    return `<div style="display:flex;gap:10px;align-items:center;padding:6px 0;border-bottom:1px solid var(--border)">
      <input type="checkbox" data-bs-on="${scEsc(p.id)}" ${on ? 'checked' : ''} />
      <span style="width:46px;height:46px;border-radius:8px;background:linear-gradient(#f9b27a,#e0783c);display:flex;align-items:center;justify-content:center;flex:0 0 46px">${img ? `<img src="${scEsc(img)}" alt="" style="max-width:42px;max-height:42px" />` : ''}</span>
      <span style="flex:1;min-width:0;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${scEsc(p.name)}</span>
      <span class="panel__hint" style="margin:0">${it && it.img ? '✓ без фона' : 'обычное фото'}</span>
    </div>`;
  }).join('');
  root.innerHTML = `
  <div style="margin-top:22px;border-top:1px solid var(--border);padding-top:14px">
    <h3 style="margin:0 0 4px">💄 Бьюти-полка</h3>
    <p class="panel__hint" style="margin:0 0 8px">В приложении под бегущей строкой: товары стоят на подставках, лента сама едет, по нажатию — карточка с «В корзину». Для косметики.</p>
    <label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" id="bsEnabled" ${d.enabled ? 'checked' : ''} /> Показывать бьюти-полку в приложении</label>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px;max-width:760px">
      <label>Заголовок <input type="text" id="bsTitle" maxlength="60" placeholder="${scEsc(c.title)} на полке" value="${scEsc(d.title || '')}" /></label>
      <div><div style="font-size:13px;margin-bottom:4px">Фон полки (своя картинка; пусто — магазин с полками в арках)</div>
        <div style="display:flex;gap:8px;align-items:center">
          <span id="bsBgPrev" style="flex:0 0 128px;height:80px;border-radius:8px;border:1px solid var(--border);background:center/cover url('${scEsc(d.bg || 'https://unit-v4.vercel.app/beauty/bg/shelves.jpg')}')"></span>
          <span style="display:flex;flex-direction:column;gap:6px;flex:1">
            <input type="text" id="bsBg" placeholder="https://… (или загрузите)" value="${scEsc(d.bg || '')}" />
            <span style="display:flex;gap:6px"><button type="button" class="btn btn--ghost" data-bs="bg-file">Загрузить картинку</button><button type="button" class="btn btn--ghost" data-bs="bg-reset">Вернуть стандартный</button></span>
          </span>
        </div>
      </div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:10px 0 6px">
      <b style="font-size:13px">Товары на полке</b>
      <button type="button" class="btn btn--ghost" data-bs="all">Все</button>
      <button type="button" class="btn btn--ghost" data-bs="none">Никого</button>
      <button type="button" class="btn btn--ghost" data-bs="cut" ${bs.busy ? 'disabled' : ''}>✂ Убрать фон у отмеченных</button>
    </div>
    <div style="max-height:360px;overflow:auto;max-width:760px">${rows || '<p class="panel__hint">В витрине пока нет товаров.</p>'}</div>
    <div style="display:flex;gap:10px;align-items:center;margin-top:10px">
      <button type="button" class="btn btn--accent" data-bs="save" ${bs.busy ? 'disabled' : ''}>Сохранить бьюти-полку</button>
      <span id="bsStatus" class="panel__hint" style="margin:0;color:${bs.kind === 'error' ? 'var(--loss)' : bs.kind === 'ok' ? 'var(--profit)' : 'var(--text-muted)'}">${scEsc(bs.status)}</span>
    </div>
  </div>`;
}

/** Отмеченные галочками товары — в порядке витрины, с уже вырезанными фото. */
function bsCollectItems() {
  const c = scState.current;
  const prev = new Map((bs.data.items || []).map((i) => [i.productId, i]));
  const ids = [...bsEl().querySelectorAll('[data-bs-on]')].filter((x) => x.checked).map((x) => x.dataset.bsOn);
  const total = (c.products || []).filter((p) => !p.missing).length;
  // Отмечены все и ни у кого нет своего фото — храним пусто («все товары витрины»).
  if (ids.length === total && !ids.some((id) => prev.get(id)?.img)) return [];
  return ids.map((id) => ({ productId: id, img: prev.get(id)?.img || null }));
}

function bsReadForm() {
  bs.data.enabled = document.getElementById('bsEnabled').checked;
  bs.data.title = document.getElementById('bsTitle').value.trim() || null;
  bs.data.bg = document.getElementById('bsBg').value.trim() || null;
  bs.data.items = bsCollectItems();
}

async function bsSave() {
  bsReadForm();
  const c = scState.current;
  bs.busy = true; bsSay('Сохраняю…');
  try {
    bs.data = await api(`/shop-admin/showcases/${encodeURIComponent(c.id)}/beauty-shelf`, { method: 'PUT', body: JSON.stringify(bs.data) });
    bs.busy = false; bsRender(); bsSay('✓ Сохранено — в приложении при следующем открытии витрины', 'ok');
  } catch (err) {
    bs.busy = false; bsRender(); bsSay(scErr(err), 'error');
  }
}

function bsBgPreview(u) {
  const el = document.getElementById('bsBgPrev');
  if (el) el.style.backgroundImage = `url('${(u || 'https://unit-v4.vercel.app/beauty/bg/shelves.jpg').replace(/'/g, '%27')}')`;
}

function bsChange(e) {
  if (e.target.id === 'bsBg') bsBgPreview(e.target.value.trim());
  if (e.target.matches('[data-bs-on], #bsEnabled, #bsBg')) bsSay('есть несохранённые изменения');
}

async function bsClick(e) {
  const b = e.target.closest('[data-bs]');
  if (!b || b.disabled) return;
  const a = b.dataset.bs;
  try {
    if (a === 'save') return bsSave();
    if (a === 'all' || a === 'none') { bsEl().querySelectorAll('[data-bs-on]').forEach((x) => { x.checked = a === 'all'; }); return bsSay('есть несохранённые изменения'); }
    if (a === 'bg-file') {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/jpeg,image/png,image/webp';
      inp.onchange = async () => {
        if (!inp.files[0]) return;
        bsSay('Загружаю фон…');
        try { const u = await uploadMyMarketFile(inp.files[0]); document.getElementById('bsBg').value = u; bsBgPreview(u); bsSay('Фон загружен — нажмите «Сохранить бьюти-полку»', 'ok'); }
        catch (err) { bsSay(scErr(err), 'error'); }
      };
      return inp.click();
    }
    if (a === 'cut') return bsCut();
    if (a === 'bg-reset') { document.getElementById('bsBg').value = ''; bsBgPreview(''); return bsSay('Стандартный фон — нажмите «Сохранить бьюти-полку»'); }
  } catch (err) {
    bsSay(scErr(err), 'error');
  }
}

/** Убрать фон у отмеченных: фото товара → без фона → обрезать по краям → загрузить. Потом сохранить. */
async function bsCut() {
  bsReadForm();
  const c = scState.current;
  const ids = [...bsEl().querySelectorAll('[data-bs-on]')].filter((x) => x.checked).map((x) => x.dataset.bsOn);
  if (!ids.length) return bsSay('Отметьте товары галочками', 'error');
  const byId = new Map((c.products || []).map((p) => [p.id, p]));
  const prev = new Map((bs.data.items || []).map((i) => [i.productId, i]));
  bs.busy = true; bsRender();
  let ok = 0;
  for (let n = 0; n < ids.length; n++) {
    const p = byId.get(ids[n]);
    if (!p || !p.image) continue;
    bsSay(`Убираю фон ${n + 1} из ${ids.length}${n === 0 ? ' (первый раз ~1 минута — грузится модель)' : ''}…`);
    try {
      const blob = await (await fetch(p.image)).blob();
      const cut = await mmRemoveBg(blob);
      const url = await uploadMyMarketFile(await mmHangerTrim(cut, `${p.sku || p.id}-beauty.png`));
      prev.set(p.id, { productId: p.id, img: url });
      ok++;
    } catch (err) {
      console.warn('[beauty] фон не убрался', p.id, err);
    }
  }
  bs.data.items = ids.map((id) => prev.get(id) || { productId: id, img: null });
  bs.busy = false;
  await bsSave();
  bsSay(`Фон убран у ${ok} из ${ids.length}. Сохранено.`, ok === ids.length ? 'ok' : 'error');
}
