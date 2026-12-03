// ---------------------------------------------------------------------
// «Бьюти-полка» — блок в редакторе витрины бренда (showcases.js).
// В приложении: под бегущей строкой товары на подносах, лента сама едет,
// нажали — карточка с «В корзину».
// Здесь продавец САМ загружает готовые фото без фона (PNG): массово (имя файла =
// артикул) или по одному. Фото не уменьшается и не вырезается — только срезаются
// пустые прозрачные края, чтобы все товары стояли на подносе одинаково.
// Помощники: api(), uploadMyMarketFile() — dashboard.js; scEsc(), scErr(), scState — showcases.js.
// ---------------------------------------------------------------------
const BS_DEFAULT_BG = 'https://unit-v4.vercel.app/beauty/bg/shelves.jpg';
const bs = { id: null, data: null, busy: false, status: '', kind: '', err: null, pending: [] };

function bsEl() { return document.getElementById('bsRoot'); }

async function bsMount() {
  const root = bsEl();
  const c = scState.current;
  if (!root || !c) return;
  if (!root.dataset.wired) {
    root.dataset.wired = '1';
    root.addEventListener('click', bsClick);
    root.addEventListener('change', bsChange);
    // Перетаскивание и вставка (Ctrl+V) — на зону «Перетащите сюда фото».
    root.addEventListener('dragover', (e) => { if (e.target.closest('#bsBgPrev')) e.preventDefault(); });
    root.addEventListener('drop', (e) => { if (!e.target.closest('#bsBgPrev')) return; e.preventDefault(); bsSetBgFile([...(e.dataTransfer.files || [])][0]); });
    root.addEventListener('dragover', (e) => { if (e.target.closest('#bsDrop')) { e.preventDefault(); e.target.closest('#bsDrop').style.background = 'var(--surface-2, #f3efe9)'; } });
    root.addEventListener('dragleave', (e) => { const z = e.target.closest('#bsDrop'); if (z) z.style.background = ''; });
    root.addEventListener('drop', (e) => { const z = e.target.closest('#bsDrop'); if (!z) return; e.preventDefault(); z.style.background = ''; bsFromTransfer(e.dataTransfer); });
    root.addEventListener('paste', (e) => { if (e.target.closest('#bsDrop')) { e.preventDefault(); bsFromTransfer(e.clipboardData); } });
  }
  if (bs.id !== c.id || !bs.data) {
    bs.id = c.id; bs.data = null; bs.err = null; bs.status = ''; bs.pending = [];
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

function bsProducts() { return (scState.current.products || []).filter((p) => !p.missing); }

/** Товар витрины по имени файла: артикул витрины, sku или id (без расширения и «-1», «_shelf»). */
function bsMatch(fileName) {
  const base = fileName.replace(/\.[^.]+$/, '').trim().toLowerCase();
  const clean = base.replace(/[-_ ](shelf|polka|полка|cut|png|\d)$/i, '');
  const list = bsProducts();
  for (const key of [base, clean]) {
    const p = list.find((x) => [x.article, x.sku, x.id].filter(Boolean).some((v) => String(v).toLowerCase() === key));
    if (p) return p;
  }
  return null;
}

const bsThumb = (img, size = 54) => `<span style="flex:0 0 ${size}px;width:${size}px;height:${size}px;border-radius:8px;background:#e9dcc9 center/cover url('${BS_DEFAULT_BG}');display:flex;align-items:flex-end;justify-content:center;overflow:hidden">${img ? `<img src="${scEsc(img)}" alt="" style="max-width:${size - 8}px;max-height:${size - 6}px" />` : ''}</span>`;

function bsRender() {
  const root = bsEl();
  const c = scState.current;
  if (!root || !c) return;
  if (bs.err) { root.innerHTML = `<div class="panel__hint" style="color:var(--loss)">Бьюти-полка: ${scEsc(bs.err)}</div>`; return; }
  if (!bs.data) { root.innerHTML = '<p class="panel__hint">Загружаю бьюти-полку…</p>'; return; }
  const d = bs.data;
  const byId = new Map(bsProducts().map((p) => [p.id, p]));
  const items = d.items.filter((i) => i.img);
  const onShelf = new Set(items.map((i) => i.productId));
  const rows = items.map((it, n) => {
    const p = byId.get(it.productId);
    return `<div style="display:flex;gap:10px;align-items:center;padding:6px 0;border-bottom:1px solid var(--border)">
      ${bsThumb(it.img)}
      <span style="flex:1;min-width:0;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${p ? scEsc(p.name) : '<i style="color:var(--loss)">товар убран из витрины — на полке не показывается</i>'}${p && p.article ? ` <span class="panel__hint" style="margin:0">· ${scEsc(p.article)}</span>` : ''}</span>
      <button type="button" class="btn btn--ghost" data-bs="up" data-n="${n}" ${n === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" class="btn btn--ghost" data-bs="down" data-n="${n}" ${n === items.length - 1 ? 'disabled' : ''}>↓</button>
      <button type="button" class="btn btn--ghost" data-bs="replace" data-id="${scEsc(it.productId)}">Заменить фото</button>
      <button type="button" class="btn btn--ghost" data-bs="remove" data-id="${scEsc(it.productId)}">Убрать с полки</button>
    </div>`;
  }).join('');
  const pend = bs.pending.map((f, n) => `
    <div style="display:flex;gap:10px;align-items:center;padding:6px 0;border-bottom:1px dashed var(--border)">
      ${bsThumb(f.preview)}
      <span style="flex:0 0 180px;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${scEsc(f.file.name)}">${scEsc(f.file.name)}</span>
      <select data-bs-pick="${n}" style="flex:1;min-width:0">
        <option value="">— какой это товар? —</option>
        ${bsProducts().map((p) => `<option value="${scEsc(p.id)}" ${f.productId === p.id ? 'selected' : ''}>${scEsc(p.name)}${p.article ? ' · ' + scEsc(p.article) : ''}${onShelf.has(p.id) ? ' (уже на полке — заменится)' : ''}</option>`).join('')}
      </select>
      <button type="button" class="btn btn--ghost" data-bs="pend-del" data-n="${n}">✕</button>
    </div>`).join('');
  root.innerHTML = `
  <div style="margin-top:22px;border-top:1px solid var(--border);padding-top:14px">
    <h3 style="margin:0 0 4px">💄 Бьюти-полка</h3>
    <p class="panel__hint" style="margin:0 0 8px">В приложении под бегущей строкой: товары на подносах, лента сама едет, по нажатию — карточка с «В корзину». На полке только товары, для которых вы загрузили фото без фона.</p>
    <label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" id="bsEnabled" ${d.enabled ? 'checked' : ''} /> Показывать бьюти-полку в приложении</label>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px;max-width:820px">
      <label>Заголовок <input type="text" id="bsTitle" maxlength="60" placeholder="${scEsc(c.title)} на полке" value="${scEsc(d.title || '')}" /></label>
      <div><div style="font-size:13px;margin-bottom:4px">Фон полки — «Загрузить картинку» или перетащите фото на квадратик (сохраняется сразу)</div>
        <div style="display:flex;gap:8px;align-items:center">
          <span id="bsBgPrev" title="Перетащите сюда картинку фона с компьютера" style="flex:0 0 128px;height:80px;border-radius:8px;border:2px dashed var(--border);background:center/cover url('${scEsc(d.bg || BS_DEFAULT_BG)}')"></span>
          <span style="display:flex;flex-direction:column;gap:6px;flex:1">
            <input type="text" id="bsBg" placeholder="https://… (или загрузите)" value="${scEsc(d.bg || '')}" />
            <span style="display:flex;gap:6px"><button type="button" class="btn btn--ghost" data-bs="bg-file">Загрузить картинку</button><button type="button" class="btn btn--ghost" data-bs="bg-reset">Вернуть стандартный</button></span>
          </span>
        </div>
      </div>
    </div>

    <div style="margin:14px 0 6px;max-width:820px;border:1px solid var(--border);border-radius:10px;padding:10px 12px">
      <b style="font-size:13px">Загрузить фото без фона (PNG / WEBP)</b>
      <p class="panel__hint" style="margin:2px 0 8px">Можно сразу много. Имя файла = артикул товара (например <b>3545280.png</b>) — товар подставится сам; иначе выберите его из списка. Фото не уменьшается и не вырезается: срезаются только пустые края, чтобы все стояли на подносе одинаково.</p>
      <div id="bsDrop" tabindex="0" style="border:2px dashed var(--border);border-radius:10px;padding:16px;text-align:center;margin-bottom:8px;transition:background .15s">
        <b>Перетащите сюда фото</b> — с компьютера или прямо с сайта (картинку из другой вкладки браузера)<br>
        <span class="panel__hint" style="margin:0">или скопируйте картинку и нажмите сюда → Ctrl+V</span>
      </div>
      <button type="button" class="btn btn--accent" data-bs="pick" ${bs.busy ? 'disabled' : ''}>Выбрать фото…</button>
      <input type="file" id="bsFiles" accept="image/png,image/webp,image/jpeg" multiple style="display:none" />
      ${pend ? `<div style="margin-top:8px">${pend}</div>
        <div style="margin-top:8px"><button type="button" class="btn btn--accent" data-bs="put" ${bs.busy ? 'disabled' : ''}>Поставить на полку (${bs.pending.length})</button>
        <button type="button" class="btn btn--ghost" data-bs="pend-clear">Отмена</button></div>` : ''}
    </div>

    <b style="font-size:13px">На полке сейчас: ${items.length}</b>
    <div style="max-height:420px;overflow:auto;max-width:820px">${rows || '<p class="panel__hint">Пока пусто — загрузите фото выше.</p>'}</div>
    <div style="display:flex;gap:10px;align-items:center;margin-top:10px">
      <button type="button" class="btn btn--accent" data-bs="save" ${bs.busy ? 'disabled' : ''}>Сохранить бьюти-полку</button>
      <span id="bsStatus" class="panel__hint" style="margin:0;color:${bs.kind === 'error' ? 'var(--loss)' : bs.kind === 'ok' ? 'var(--profit)' : 'var(--text-muted)'}">${scEsc(bs.status)}</span>
    </div>
  </div>`;
}

function bsReadForm() {
  bs.data.enabled = document.getElementById('bsEnabled').checked;
  bs.data.title = document.getElementById('bsTitle').value.trim() || null;
  bs.data.bg = document.getElementById('bsBg').value.trim() || null;
  bs.data.items = bs.data.items.filter((i) => i.img);
}

async function bsSave(msg) {
  bsReadForm();
  const c = scState.current;
  bs.busy = true; bsSay('Сохраняю…');
  try {
    bs.data = await api(`/shop-admin/showcases/${encodeURIComponent(c.id)}/beauty-shelf`, { method: 'PUT', body: JSON.stringify(bs.data) });
    bs.busy = false; bsRender(); bsSay(msg || '✓ Сохранено — в приложении при следующем открытии витрины', 'ok');
    return true;
  } catch (err) {
    bs.busy = false; bsRender(); bsSay(scErr(err), 'error');
    return false;
  }
}

/** Загрузить картинку фона и сразу сохранить полку (без отдельной кнопки «Сохранить»). */
async function bsSetBgFile(file) {
  if (!file || !/^image\/(png|webp|jpeg)$/.test(file.type)) return bsSay('Фон: нужна картинка JPG / PNG / WEBP', 'error');
  bsSay('Загружаю фон…');
  try {
    const u = await uploadMyMarketFile(file);
    document.getElementById('bsBg').value = u; bsBgPreview(u);
    await bsSave('✓ Фон загружен и сохранён — в приложении при следующем открытии витрины');
  } catch (err) { bsSay(scErr(err), 'error'); }
}

function bsBgPreview(u) {
  const el = document.getElementById('bsBgPrev');
  if (el) el.style.backgroundImage = `url('${(u || BS_DEFAULT_BG).replace(/'/g, '%27')}')`;
}

function bsChange(e) {
  const t = e.target;
  if (t.id === 'bsBg') bsBgPreview(t.value.trim());
  if (t.id === 'bsFiles' && t.files.length) {
    const files = [...t.files];
    t.value = '';
    return bsQueue(files);
  }
  if (t.matches('[data-bs-pick]')) { bs.pending[Number(t.dataset.bsPick)].productId = t.value; return; }
  if (t.matches('#bsEnabled, #bsBg, #bsTitle')) bsSay('есть несохранённые изменения');
}

/** Добавить файлы в очередь «Поставить на полку» (товар — по имени файла = артикул). */
function bsQueue(files) {
  const imgs = files.filter((f) => /^image\/(png|webp|jpeg)$/.test(f.type));
  if (!imgs.length) return bsSay('Это не картинка PNG/WEBP/JPEG', 'error');
  for (const file of imgs) {
    const p = bsMatch(file.name);
    bs.pending.push({ file, preview: URL.createObjectURL(file), productId: p ? p.id : '' });
  }
  bsRender();
  const miss = bs.pending.filter((f) => !f.productId).length;
  bsSay(miss ? `Выберите товар у ${miss} фото, потом «Поставить на полку»` : 'Товары подставились по артикулу — нажмите «Поставить на полку»');
}

/** Ссылка на картинку из того, что перетащили с сайта: <img src>, ссылка или текст. */
function bsImageUrlFrom(dt) {
  const ok = (u) => /^https?:\/\//i.test(String(u || '').trim());
  const html = dt.getData && dt.getData('text/html');
  if (html) {
    const src = new DOMParser().parseFromString(html, 'text/html').querySelector('img[src]')?.getAttribute('src');
    if (ok(src)) return src.trim();
  }
  const list = ((dt.getData && dt.getData('text/uri-list')) || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'));
  if (ok(list)) return list.trim();
  const text = dt.getData && dt.getData('text/plain');
  return ok(text) ? text.trim() : null;
}

/** Перетащили/вставили: файлы — сразу; картинка с сайта — сервер скачивает её по ссылке. */
async function bsFromTransfer(dt) {
  const files = [...(dt.files || [])];
  if (files.length) return bsQueue(files);
  const url = bsImageUrlFrom(dt);
  if (!url) return bsSay('Не нашёл картинку. Перетащите сам файл или картинку с сайта.', 'error');
  bsSay('Скачиваю картинку с сайта…');
  try {
    const r = await fetch('/api/shop/admin/fetch-image', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
    if (!r.ok) { let m = `HTTP ${r.status}`; try { const j = await r.json(); m = [j.error, j.details].filter(Boolean).join('. '); } catch { /* текст ошибки не JSON */ } throw new Error(m); }
    const blob = await r.blob();
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'photo').replace(/\.[^.]+$/, '') || 'photo';
    const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
    bsQueue([new File([blob], `${name}.${ext}`, { type: blob.type })]);
  } catch (err) {
    bsSay(`Не удалось взять картинку с сайта: ${err.message}`, 'error');
  }
}

/**
 * Обрезка по самому товару: находим самый большой непрозрачный предмет (и крупные куски
 * рядом с ним), мелкий мусор по краям (значки, полоски, точки от ластика) игнорируем —
 * и срезаем всё вокруг. Качество не меняется: режем исходную картинку без уменьшения.
 * Не PNG с прозрачностью (нет прозрачных пикселей) — файл как есть.
 */
async function bsTrim(file) {
  try {
    const bmp = await createImageBitmap(file);
    const W = bmp.width, H = bmp.height;
    // Маска на уменьшенной копии (до 400 px) — быстро; рамку потом переводим в исходный размер.
    const k = Math.min(1, 400 / Math.max(W, H));
    const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    const sc = document.createElement('canvas');
    sc.width = w; sc.height = h;
    const sctx = sc.getContext('2d');
    sctx.drawImage(bmp, 0, 0, w, h);
    const px = sctx.getImageData(0, 0, w, h).data;
    const mask = new Uint8Array(w * h);
    let transparent = 0;
    for (let i = 0; i < w * h; i++) { const a = px[i * 4 + 3]; if (a > 40) mask[i] = 1; if (a < 250) transparent++; }
    if (!transparent) return file; // нет прозрачности — не трогаем
    // Связные куски (4 соседа).
    const lab = new Int32Array(w * h);
    const parts = [];
    const stack = [];
    for (let i = 0; i < w * h; i++) {
      if (!mask[i] || lab[i]) continue;
      const id = parts.length + 1;
      let area = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
      stack.push(i); lab[i] = id;
      while (stack.length) {
        const j = stack.pop();
        const x = j % w, y = (j - x) / w;
        area++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && mask[j - 1] && !lab[j - 1]) { lab[j - 1] = id; stack.push(j - 1); }
        if (x < w - 1 && mask[j + 1] && !lab[j + 1]) { lab[j + 1] = id; stack.push(j + 1); }
        if (y > 0 && mask[j - w] && !lab[j - w]) { lab[j - w] = id; stack.push(j - w); }
        if (y < h - 1 && mask[j + w] && !lab[j + w]) { lab[j + w] = id; stack.push(j + w); }
      }
      parts.push({ area, x0, y0, x1, y1 });
    }
    if (!parts.length) return file;
    const big = parts.reduce((m, p) => (p.area > m.area ? p : m));
    // Берём главный предмет и крупные куски (≥ 8% от него), что касаются его рамки с запасом 10%.
    const padX = (big.x1 - big.x0) * 0.1, padY = (big.y1 - big.y0) * 0.1;
    let X0 = big.x0, Y0 = big.y0, X1 = big.x1, Y1 = big.y1;
    for (const p of parts) {
      if (p === big || p.area < big.area * 0.08) continue;
      const near = p.x1 >= big.x0 - padX && p.x0 <= big.x1 + padX && p.y1 >= big.y0 - padY && p.y0 <= big.y1 + padY;
      if (near) { X0 = Math.min(X0, p.x0); Y0 = Math.min(Y0, p.y0); X1 = Math.max(X1, p.x1); Y1 = Math.max(Y1, p.y1); }
    }
    // Обратно в исходный размер, +1 px уменьшенной копии запаса.
    const sx = Math.max(0, Math.floor((X0 - 1) / k)), sy = Math.max(0, Math.floor((Y0 - 1) / k));
    const ex = Math.min(W, Math.ceil((X1 + 2) / k)), ey = Math.min(H, Math.ceil((Y1 + 2) / k));
    if (sx === 0 && sy === 0 && ex === W && ey === H) return file;
    // Всё, что вне главного предмета внутри рамки, тоже стираем (мусор рядом).
    const out = document.createElement('canvas');
    out.width = ex - sx; out.height = ey - sy;
    const octx = out.getContext('2d');
    octx.drawImage(bmp, sx, sy, out.width, out.height, 0, 0, out.width, out.height);
    const keep = new Set([lab[0] === 0 ? -1 : -1]);
    parts.forEach((p, n) => { if (p === big || (p.area >= big.area * 0.08 && p.x0 >= X0 && p.x1 <= X1 && p.y0 >= Y0 && p.y1 <= Y1)) keep.add(n + 1); });
    const img = octx.getImageData(0, 0, out.width, out.height);
    const d = img.data;
    for (let y = 0; y < out.height; y++) {
      const my = Math.min(h - 1, Math.floor((y + sy) * k));
      for (let x = 0; x < out.width; x++) {
        const mx = Math.min(w - 1, Math.floor((x + sx) * k));
        const id = lab[my * w + mx];
        // Пиксель мелкого чужого куска — прозрачный; края главного предмета (id 0 рядом) не трогаем.
        if (id && !keep.has(id)) d[(y * out.width + x) * 4 + 3] = 0;
      }
    }
    octx.putImageData(img, 0, 0);
    const png = await new Promise((r) => out.toBlob(r, 'image/png'));
    return new File([png], file.name.replace(/\.[^.]+$/, '') + '-shelf.png', { type: 'image/png' });
  } catch {
    return file;
  }
}

/** Загрузить отложенные фото и поставить товары на полку (тот же товар — фото заменяется). */
async function bsPut() {
  const todo = bs.pending.filter((f) => f.productId);
  if (!todo.length) return bsSay('Выберите, какой товар на каждом фото', 'error');
  bsReadForm();
  bs.busy = true; bsRender();
  let ok = 0;
  for (let n = 0; n < todo.length; n++) {
    const f = todo[n];
    bsSay(`Загружаю ${n + 1} из ${todo.length}…`);
    try {
      const url = await uploadMyMarketFile(await bsTrim(f.file));
      const at = bs.data.items.findIndex((i) => i.productId === f.productId);
      if (at >= 0) bs.data.items[at] = { productId: f.productId, img: url };
      else bs.data.items.push({ productId: f.productId, img: url });
      bs.pending = bs.pending.filter((x) => x !== f);
      ok++;
    } catch (err) {
      console.warn('[beauty] не загрузилось', f.file.name, err);
    }
  }
  bs.busy = false;
  await bsSave(`✓ На полку добавлено: ${ok}${bs.pending.length ? ` · осталось без товара: ${bs.pending.length}` : ''}`);
}

async function bsClick(e) {
  const b = e.target.closest('[data-bs]');
  if (!b || b.disabled) return;
  const a = b.dataset.bs;
  const n = Number(b.dataset.n);
  try {
    if (a === 'save') return bsSave();
    if (a === 'pick') return document.getElementById('bsFiles').click();
    if (a === 'put') return bsPut();
    if (a === 'pend-del') { bs.pending.splice(n, 1); return bsRender(); }
    if (a === 'pend-clear') { bs.pending = []; bsRender(); return bsSay(''); }
    if (a === 'up' || a === 'down') {
      bsReadForm();
      const arr = bs.data.items; const j = n + (a === 'up' ? -1 : 1);
      [arr[n], arr[j]] = [arr[j], arr[n]];
      return bsSave('✓ Порядок сохранён');
    }
    if (a === 'remove') {
      bsReadForm();
      bs.data.items = bs.data.items.filter((i) => i.productId !== b.dataset.id);
      return bsSave('✓ Убрано с полки');
    }
    if (a === 'replace') {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/png,image/webp';
      inp.onchange = () => {
        if (!inp.files[0]) return;
        bs.pending.push({ file: inp.files[0], preview: URL.createObjectURL(inp.files[0]), productId: b.dataset.id });
        bsPut();
      };
      return inp.click();
    }
    if (a === 'bg-file') {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/jpeg,image/png,image/webp';
      inp.onchange = async () => {
        if (!inp.files[0]) return;
        bsSay('Загружаю фон…');
        await bsSetBgFile(inp.files[0]);
      };
      return inp.click();
    }
    if (a === 'bg-reset') { document.getElementById('bsBg').value = ''; bsBgPreview(''); return bsSave('✓ Вернули стандартный фон — уже сохранено'); }
  } catch (err) {
    bsSay(scErr(err), 'error');
  }
}
