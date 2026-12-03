// ---------------------------------------------------------------------
// «Мир одежды» — редактор витрины type=clothes (внутри «Подбаннерных витрин»).
// Разделы Женщины / Мужчины / Дети. В каждом, сверху вниз как в телефоне:
//   баннеры → иконки каталога (у иконки — свои баннеры страницы) → акции → «Сейчас в тренде».
// Ниже: массовая загрузка одежды из Excel сразу в раздел, массовая загрузка фото
// для вешалки (артикул_front / _side / _back, фон убирается в браузере), товары
// раздела и бренды (название, логотип, описание под вешалкой).
// Данные: /api/shop-admin/showcases/clothes-world/*. Глобальные помощники —
// api(), uploadMyMarketFile(), mmRemoveBg(), mmHangerTrim() из dashboard.js,
// scParseExcel(), scReadFile(), scEsc(), scErr() из showcases.js.
// ---------------------------------------------------------------------
const CW_SECTIONS = [['women', 'Женщины'], ['men', 'Мужчины'], ['kids', 'Дети']];
const CW_BASE = '/shop-admin/showcases/clothes-world';
const cw = { saveTimer: null, saving: false, saveAgain: false, sec: 'women', sections: null, counts: {}, brands: [], products: [], status: '', kind: '', busy: false, openIcon: null, dirty: false, loadErr: null, editBrand: null };

function cwEl() { return document.getElementById('cwRoot'); }
function cwSec() { return cw.sections ? cw.sections[cw.sec] : null; }

function cwStatus(text, kind) {
  cw.status = text || '';
  cw.kind = kind || '';
  const el = document.getElementById('cwStatus');
  if (el) { el.textContent = cw.status; el.style.color = kind === 'error' ? 'var(--loss)' : kind === 'ok' ? 'var(--profit)' : 'var(--text-muted)'; }
}

async function cwMount() {
  const root = cwEl();
  if (!root) return;
  if (!root.dataset.wired) {
    root.dataset.wired = '1';
    root.addEventListener('click', cwClick);
    root.addEventListener('change', cwChange);
    root.addEventListener('input', cwInput);
    // Ушли со страницы раньше автосохранения — браузер переспросит.
    window.addEventListener('beforeunload', (e) => { if (cw.dirty) { e.preventDefault(); e.returnValue = ''; } });
  }
  if (!cw.sections) await cwLoad();
  else cwRender();
}

async function cwLoad() {
  cw.loadErr = null;
  try {
    const [cfg, brands] = await Promise.all([api(`${CW_BASE}/config`), api(`${CW_BASE}/brands`)]);
    cw.sections = cfg.sections;
    cw.shoesView = cfg.shoesView || 'shelf';
    cw.counts = cfg.counts || {};
    cw.brands = brands;
    cw.dirty = false;
    await cwLoadProducts(false);
  } catch (err) {
    cw.loadErr = scErr(err);
  }
  cwRender();
}

async function cwLoadProducts(render = true) {
  try { cw.products = await api(`${CW_BASE}/products?gender=${cw.sec}`); } catch { cw.products = []; }
  if (render) cwRender();
}

// ------------------------------- разметка -------------------------------
const cwBox = (title, hint, body) => `
  <div style="border:1px solid var(--border);border-radius:12px;padding:12px 14px;margin:12px 0">
    <h3 style="margin:0 0 4px">${title}</h3>
    ${hint ? `<p class="panel__hint" style="margin:0 0 8px">${hint}</p>` : ''}
    ${body}
  </div>`;

const cwImg = (url, w = 56, h = 56) => url
  ? `<img src="${scEsc(url)}" alt="" style="width:${w}px;height:${h}px;object-fit:cover;border-radius:8px;border:1px solid var(--border);background:#fff" />`
  : `<span style="display:inline-block;width:${w}px;height:${h}px;border-radius:8px;border:1px dashed var(--border)"></span>`;

/** Список баннеров. path: banners | promos | icon:<i> */
function cwBannerListHtml(path, list, withTarget) {
  const icons = cwSec().icons;
  const rows = list.map((b, i) => `
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0">
      ${cwImg(b.img, 96, 54)}
      <input type="text" placeholder="Подпись (необязательно)" maxlength="80" value="${scEsc(b.title || '')}" data-cw-f="${path}|${i}|title" style="max-width:200px" />
      ${withTarget ? `<select data-cw-f="${path}|${i}|target">
        <option value="">— никуда не ведёт —</option>
        ${icons.map((ic) => `<option value="${scEsc(ic.id)}" ${b.target && b.target.iconId === ic.id ? 'selected' : ''}>→ ${scEsc(ic.title)}</option>`).join('')}
      </select>` : ''}
      <button type="button" class="btn btn--ghost" data-cw="b-up" data-path="${path}" data-i="${i}" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" class="btn btn--ghost" data-cw="b-down" data-path="${path}" data-i="${i}" ${i === list.length - 1 ? 'disabled' : ''}>↓</button>
      <button type="button" class="btn btn--ghost" data-cw="b-del" data-path="${path}" data-i="${i}">Удалить</button>
    </div>`).join('');
  return `${rows || '<p class="panel__hint" style="margin:4px 0">Пока пусто.</p>'}
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
      <button type="button" class="btn btn--ghost" data-cw="b-file" data-path="${path}" ${list.length >= 10 ? 'disabled' : ''}>+ Картинка с компьютера</button>
      <input type="text" placeholder="или ссылка https://…" data-cw-url="${path}" style="max-width:260px" />
      <button type="button" class="btn btn--ghost" data-cw="b-url" data-path="${path}" ${list.length >= 10 ? 'disabled' : ''}>Добавить по ссылке</button>
    </div>`;
}

function cwIconsHtml() {
  const icons = cwSec().icons;
  const rows = icons.map((ic, i) => {
    const open = cw.openIcon === i;
    return `
    <div style="border:1px solid var(--border);border-radius:10px;padding:8px;margin:6px 0">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <span data-cw="i-img" data-i="${i}" title="Сменить картинку" style="cursor:pointer">${cwImg(ic.img, 52, 52)}</span>
        <input type="text" maxlength="30" value="${scEsc(ic.title)}" data-cw-f="icons|${i}|title" placeholder="Название" style="width:130px" />
        <input type="text" maxlength="80" value="${scEsc(ic.category || '')}" data-cw-f="icons|${i}|category" placeholder="Категория товара" style="width:170px" />
        <input type="text" value="${scEsc(ic.type || '')}" data-cw-f="icons|${i}|type" placeholder="Вид (пусто — вся категория)" maxlength="200" style="width:190px" />
        <select data-cw-f="icons|${i}|page">
          <option value="list" ${ic.page !== 'shoes' ? 'selected' : ''}>Страница: вешалка + карточки</option>
          <option value="shoes" ${ic.page === 'shoes' ? 'selected' : ''}>Страница: полки обуви</option>
        </select>
        <button type="button" class="btn btn--ghost" data-cw="i-up" data-i="${i}" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="btn btn--ghost" data-cw="i-down" data-i="${i}" ${i === icons.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="btn btn--ghost" data-cw="i-open" data-i="${i}">${open ? 'Свернуть' : `Страница иконки (${(ic.promos || []).length + (ic.banners || []).length + (ic.banners2 || []).length})`}</button>
        <button type="button" class="btn btn--ghost" data-cw="i-del" data-i="${i}">Удалить</button>
      </div>
      ${open ? `<div style="margin:8px 0 0 60px">
        <p class="panel__hint" style="margin:0 0 6px">Страница «${scEsc(ic.title)}» сверху вниз: акции → реклама → вешалка → бренды → баннер-акция → товары в 2 колонки.</p>
        <div class="panel__hint" style="font-weight:700">Акции (маленькие плашки в самом верху, листаются):</div>${cwBannerListHtml(`icon:${i}:promos`, ic.promos || [], false)}
        <div class="panel__hint" style="font-weight:700;margin-top:10px">Рекламный баннер (во всю ширину):</div>${cwBannerListHtml(`icon:${i}`, ic.banners || [], false)}
        <div class="panel__hint" style="font-weight:700;margin-top:10px">Баннер-акция после брендов:</div>${cwBannerListHtml(`icon:${i}:banners2`, ic.banners2 || [], false)}
        <label style="display:flex;gap:6px;align-items:center;margin-top:4px"><input type="checkbox" data-cw-auto2="${i}" ${ic.banners2Auto ? 'checked' : ''} /> Листать этот баннер сам</label>
        <p class="panel__hint" style="margin-top:8px">Вид товара: можно несколько написаний через запятую — «Брюки, Брюк, Штаны».</p>
      </div>` : ''}
    </div>`;
  }).join('');
  return `${rows || '<p class="panel__hint" style="margin:4px 0">Иконок нет — нажмите «Заполнить автоматически» или добавьте вручную.</p>'}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
      <button type="button" class="btn btn--ghost" data-cw="i-preset">📋 Заготовить стандартные иконки</button>
      <button type="button" class="btn btn--ghost" data-cw="i-preset-replace" title="Заменить заготовки на фото-иконки из каталога; ваши иконки и иконки с баннерами останутся">🖼 Обновить на фото-иконки</button>
      <button type="button" class="btn btn--ghost" data-cw="i-auto">✨ Заполнить автоматически</button>
      <button type="button" class="btn btn--ghost" data-cw="i-add" ${icons.length >= 40 ? 'disabled' : ''}>+ Иконка</button>
    </div>`;
}

function cwTrendingHtml() {
  const t = cwSec().trending;
  return `
    <label style="display:flex;gap:6px;align-items:center"><input type="radio" name="cwTrend" value="auto" ${t.mode !== 'manual' ? 'checked' : ''} data-cw-trend /> Автоматически — что чаще заказывают за 30 дней</label>
    <label style="display:flex;gap:6px;align-items:center"><input type="radio" name="cwTrend" value="manual" ${t.mode === 'manual' ? 'checked' : ''} data-cw-trend /> Выбрать вручную — артикулы через запятую</label>
    ${t.mode === 'manual' ? `<textarea rows="2" data-cw-trend-skus style="width:100%;margin-top:6px" placeholder="Например: tolstovka-kz-blue, journey-run-black">${scEsc((t.skus || []).join(', '))}</textarea>` : ''}`;
}

function cwBrandsHtml() {
  const rows = cw.brands.map((b) => cw.editBrand === b.id ? cwBrandFormHtml(b) : `
    <div style="display:flex;gap:10px;align-items:center;margin:6px 0">
      ${cwImg(b.logoUrl, 40, 40)}
      <div style="flex:1;min-width:0"><b>${scEsc(b.name)}</b><div class="panel__hint" style="margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${scEsc(b.description || 'без описания')}</div></div>
      <button type="button" class="btn btn--ghost" data-cw="br-edit" data-id="${scEsc(b.id)}">Изменить</button>
      <button type="button" class="btn btn--ghost" data-cw="br-del" data-id="${scEsc(b.id)}">Удалить</button>
    </div>`).join('');
  return `${rows || '<p class="panel__hint" style="margin:4px 0">Брендов пока нет.</p>'}
    ${cw.editBrand === 'new' ? cwBrandFormHtml({ id: 'new', name: '', logoUrl: '', description: '' }) : '<button type="button" class="btn btn--ghost" data-cw="br-new" style="margin-top:6px">+ Бренд</button>'}`;
}

function cwBrandFormHtml(b) {
  return `<div style="display:grid;gap:6px;border:1px solid var(--border);border-radius:10px;padding:10px;margin:6px 0">
    <label>Название <input type="text" id="cwBrName" maxlength="80" value="${scEsc(b.name)}" /></label>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${cwImg(b.logoUrl, 40, 40)}
      <input type="file" id="cwBrLogoFile" accept="image/jpeg,image/png,image/webp" />
      <input type="text" id="cwBrLogo" placeholder="или ссылка на логотип" value="${scEsc(b.logoUrl || '')}" style="max-width:260px" /></div>
    <label>Описание (видно под вешалкой, когда покупатель выбрал бренд)<textarea id="cwBrDesc" rows="3" maxlength="1000">${scEsc(b.description || '')}</textarea></label>
    <div><button type="button" class="btn btn--accent" data-cw="br-save" data-id="${scEsc(b.id)}">Сохранить бренд</button>
      <button type="button" class="btn btn--ghost" data-cw="br-cancel">Отмена</button></div>
  </div>`;
}

function cwProductsHtml() {
  const secTitle = CW_SECTIONS.find(([k]) => k === cw.sec)[1];
  const rows = cw.products.slice(0, 200).map((p) => `
    <tr>
      <td><input type="checkbox" data-cw-pick value="${scEsc(p.id)}" /></td>
      <td>${cwImg(p.image, 36, 36)}</td>
      <td><b>${scEsc(p.name)}</b><div class="panel__hint" style="margin:0">${scEsc(p.sku)}${p.brand ? ` · ${scEsc(p.brand)}` : ''}${p.displayMode === 'hanger' ? ' · на вешалке' : p.displayMode === 'shelf' ? ' · на полочке' : ''}</div></td>
      <td>${scEsc(p.category || '')}</td>
    </tr>`).join('');
  return `
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
      <textarea id="cwAddSkus" rows="1" placeholder="Артикулы через запятую или с новой строки" style="flex:1;min-width:240px"></textarea>
      <button type="button" class="btn btn--ghost" data-cw="p-add">Добавить в «${secTitle}»</button>
    </div>
    ${cw.products.length ? `
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:6px">
        <label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-cw="p-all" /> Выбрать все</label>
        <select id="cwMoveTo"><option value="">Перенести выбранные в…</option>${CW_SECTIONS.filter(([k]) => k !== cw.sec).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}<option value="unisex">Унисекс</option><option value="none">Убрать из «Мира одежды»</option></select>
        <button type="button" class="btn btn--ghost" data-cw="p-move">Применить</button>
        <input type="text" id="cwBrandTo" list="cwBrandDl" placeholder="Бренд выбранным" maxlength="80" style="max-width:180px" />
        <datalist id="cwBrandDl">${cw.brands.map((b) => `<option value="${scEsc(b.name)}"></option>`).join('')}</datalist>
        <button type="button" class="btn btn--ghost" data-cw="p-brand">Поставить бренд</button>
      </div>
      <div style="max-height:420px;overflow:auto"><table class="table"><tbody>${rows}</tbody></table></div>
      ${cw.products.length > 200 ? `<p class="panel__hint">Показаны первые 200 из ${cw.products.length}.</p>` : ''}` : '<p class="panel__hint">В разделе пока нет товаров.</p>'}`;
}

function cwRender() {
  const root = cwEl();
  if (!root) return;
  if (cw.loadErr) {
    root.innerHTML = cwBox('Мир одежды', '', `<p style="color:var(--loss)">${scEsc(cw.loadErr)}</p><button type="button" class="btn btn--ghost" data-cw="reload">Повторить</button>`);
    return;
  }
  if (!cw.sections) { root.innerHTML = '<p class="panel__hint">Загружаю «Мир одежды»…</p>'; return; }
  const s = cwSec();
  const secTitle = CW_SECTIONS.find(([k]) => k === cw.sec)[1];
  const count = (cw.counts[cw.sec] || 0) + (cw.sec !== 'kids' ? (cw.counts.unisex || 0) : 0);
  root.innerHTML = `
    <h2 style="margin:20px 0 6px">Мир одежды</h2>
    <p class="panel__hint" style="margin:0 0 10px">Так покупатель видит раздел в приложении: баннеры → иконки каталога → акции → «Сейчас в тренде». Вешалка, бренды и карточки на странице иконки собираются из товаров раздела сами.</p>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">
      ${CW_SECTIONS.map(([k, t]) => `<button type="button" class="btn ${k === cw.sec ? 'btn--accent' : 'btn--ghost'}" data-cw="sec" data-sec="${k}">${t}${cw.counts[k] ? ` · ${cw.counts[k]}` : ''}</button>`).join('')}
    </div>
    <p id="cwStatus" class="panel__hint" style="min-height:18px;color:${cw.kind === 'error' ? 'var(--loss)' : cw.kind === 'ok' ? 'var(--profit)' : 'var(--text-muted)'}">${scEsc(cw.status)}</p>
    <div style="position:sticky;top:0;z-index:2;background:var(--surface, #fff);padding:6px 0;display:flex;gap:8px;align-items:center">
      <button type="button" class="btn btn--accent" data-cw="save">Сохранить раздел «${secTitle}»</button>
      <span id="cwDirty" class="panel__hint" style="margin:0;color:${cw.dirty ? 'var(--loss)' : 'var(--text-muted)'}">${cw.dirty ? 'сохраняю…' : 'изменения сохраняются сами'}</span>
    </div>
    ${cwBox('👟 Обувь — вид показа', 'Для всех разделов. Фото обуви без фона — те же (вкладка «Полка» в карточке товара).', `
      <label style="display:flex;gap:8px;align-items:center;margin:4px 0"><input type="radio" name="cwShoes" value="shelf" ${cw.shoesView !== 'air' ? 'checked' : ''} data-cw-shoes /> Полки с подсветкой</label>
      <label style="display:flex;gap:8px;align-items:center;margin:4px 0"><input type="radio" name="cwShoes" value="air" ${cw.shoesView === 'air' ? 'checked' : ''} data-cw-shoes /> В воздухе — кроссовки парят по дуге, листаются пальцем как барабан</label>`)}
    ${cwBox('1. Баннеры сверху', 'Большая карусель. Можно указать, какую страницу открывает баннер.', cwBannerListHtml('banners', s.banners, true))}
    ${cwBox('2. Иконки каталога', 'Круглые иконки в 2 ряда, листаются влево. Каждая открывает свою страницу (категория + вид товара). Нажмите на картинку, чтобы сменить её.', cwIconsHtml())}
    ${cwBox('3. Акции', 'Баннеры поменьше под иконками.', cwBannerListHtml('promos', s.promos, true))}
    ${cwBox('4. Сейчас в тренде', '', cwTrendingHtml())}
    ${cwBox(`5. Массовая загрузка одежды в «${secTitle}» (Excel)`, `Тот же шаблон, что и для товаров. Все строки файла попадут в раздел «${secTitle}», колонка «Бренд» запишется в бренд товара.`, `
      <div style="margin:0 0 6px"><button type="button" class="btn btn--ghost" data-sc="pxl-template">Скачать шаблон Excel</button></div>
      <div data-cw="xl-pick" role="button" tabindex="0" style="border:2px dashed var(--border);border-radius:10px;padding:16px;text-align:center;cursor:pointer;max-width:520px">Нажмите, чтобы выбрать Excel</div>
      <input type="file" id="cwXlsx" accept=".xlsx,.xls" style="display:none" />
      <div id="cwXlResult" class="panel__hint"></div>`)}
    ${cwBox(`6. Одежда для вешалки — массово в «${secTitle}»`, 'Выберите сразу много фото. Имя файла: <b>артикул_front</b>, <b>артикул_side</b>, <b>артикул_back</b> (можно _перед / _бок / _спина или _1 / _2 / _3). Фон уберётся сам, товар переключится в режим «На вешалке». Товар с таким артикулом уже должен быть загружен.', `
      <label style="display:flex;gap:6px;align-items:center;margin-bottom:8px"><input type="checkbox" id="cwHangerBg" checked /> Убирать фон (первый раз ~1 минута — грузится модель)</label>
      <button type="button" class="btn btn--accent" data-cw="hg-pick" ${cw.busy ? 'disabled' : ''}>Выбрать фото для вешалки</button>
      <input type="file" id="cwHangerFiles" accept="image/jpeg,image/png,image/webp" multiple style="display:none" />
      <div id="cwHangerLog" class="panel__hint" style="margin-top:8px;white-space:pre-line"></div>`)}
    ${cwBox(`7. Товары раздела «${secTitle}» (${count})`, cw.sec !== 'kids' && cw.counts.unisex ? `Ещё ${cw.counts.unisex} товаров «унисекс» показываются и у женщин, и у мужчин.` : '', cwProductsHtml())}
    ${cwBox('8. Бренды', 'Общие для всех разделов. На странице категории покупатель выбирает бренд — вешалка показывает его вещи, под ней описание.', cwBrandsHtml())}`;
}

// ------------------------------- изменения -------------------------------
function cwListAt(path) {
  const s = cwSec();
  if (path.startsWith('icon:')) {
    // icon:<i> — баннеры страницы; icon:<i>:promos / icon:<i>:banners2 — плашки акций и баннер после брендов
    const [, idx, key = 'banners'] = path.split(':');
    const ic = s.icons[Number(idx)];
    if (!ic[key]) ic[key] = [];
    return ic[key];
  }
  return s[path];
}


function cwInput(e) {
  const f = e.target.dataset.cwF;
  if (f && e.target.tagName === 'INPUT') cwApplyField(f, e.target.value, false);
  if (e.target.matches('[data-cw-trend-skus]')) {
    cwSec().trending.skus = e.target.value.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 30);
    cwTouch();
  }
}

function cwChange(e) {
  const t = e.target;
  if (t.dataset.cwF) { cwApplyField(t.dataset.cwF, t.value, true); return; }
  if (t.matches('[data-cw-auto2]')) { cwSec().icons[Number(t.dataset.cwAuto2)].banners2Auto = t.checked; cwTouch(); return; }
  if (t.matches('[data-cw-shoes]')) { cwSaveShoesView(t.value); return; }
  if (t.matches('[data-cw-trend]')) { cwSec().trending.mode = t.value; cwTouch(); cwRender(); return; }
  if (t.id === 'cwXlsx' && t.files[0]) cwImportExcel(t.files[0]);
  if (t.id === 'cwHangerFiles' && t.files.length) cwHangerBulk([...t.files]);
}

function cwApplyField(f, value, rerender) {
  const [path, iStr, key] = f.split('|');
  const i = Number(iStr);
  const item = path === 'icons' ? cwSec().icons[i] : cwListAt(path)[i];
  if (!item) return;
  if (key === 'target') item.target = value ? { iconId: value } : null;
  else if (key === 'category' || key === 'type') item[key] = value.trim() || null;
  else item[key] = value;
  cwTouch();
  if (rerender) cwRender();
}

function cwMove(arr, i, d) {
  const j = i + d;
  if (j < 0 || j >= arr.length) return;
  [arr[i], arr[j]] = [arr[j], arr[i]];
}

function cwPickFile(accept, multiple) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.multiple = !!multiple;
    inp.onchange = () => resolve([...inp.files]);
    inp.click();
  });
}

async function cwClick(e) {
  const b = e.target.closest('[data-cw]');
  if (!b || b.disabled) return;
  const a = b.dataset.cw;
  const i = Number(b.dataset.i);
  const path = b.dataset.path;
  const s = cwSec();
  try {
    if (a === 'reload') return cwLoad();
    if (a === 'sec') {
      // Несохранённое — сначала дописываем на сервер, потом переключаем раздел.
      if (cw.dirty && !(await cwSave())) return;
      cw.sec = b.dataset.sec; cw.openIcon = null; cw.dirty = false; cwStatus('');
      return cwLoadProducts();
    }
    if (a === 'save') return cwSave();
    // баннеры
    if (a === 'b-up' || a === 'b-down') { cwMove(cwListAt(path), i, a === 'b-up' ? -1 : 1); cwTouch(); return cwRender(); }
    if (a === 'b-del') { cwListAt(path).splice(i, 1); cwTouch(); return cwRender(); }
    if (a === 'b-url') {
      const inp = cwEl().querySelector(`[data-cw-url="${path}"]`);
      const url = (inp && inp.value.trim()) || '';
      if (!/^https?:\/\/\S+$/i.test(url)) return cwStatus('Ссылка должна начинаться с http:// или https://', 'error');
      cwListAt(path).push({ img: url, title: '', target: null }); cwTouch(); return cwRender();
    }
    if (a === 'b-file') {
      const [file] = await cwPickFile('image/jpeg,image/png,image/webp');
      if (!file) return;
      cwStatus('Загружаю картинку…');
      const url = await uploadMyMarketFile(file);
      cwListAt(path).push({ img: url, title: '', target: null }); cwTouch(); cwStatus(''); return cwRender();
    }
    // иконки
    if (a === 'i-up' || a === 'i-down') { cwMove(s.icons, i, a === 'i-up' ? -1 : 1); cw.openIcon = null; cwTouch(); return cwRender(); }
    if (a === 'i-del') {
      const id = s.icons[i].id;
      s.icons.splice(i, 1);
      [...s.banners, ...s.promos].forEach((x) => { if (x.target && x.target.iconId === id) x.target = null; });
      cw.openIcon = null; cwTouch(); return cwRender();
    }
    if (a === 'i-open') { cw.openIcon = cw.openIcon === i ? null : i; return cwRender(); }
    if (a === 'i-add') {
      s.icons.push({ id: `i${Date.now().toString(36)}`, title: 'Новая', img: null, category: null, type: null, page: 'list', banners: [] });
      cwTouch(); return cwRender();
    }
    if (a === 'i-img') {
      const [file] = await cwPickFile('image/jpeg,image/png,image/webp');
      if (!file) return;
      cwStatus('Загружаю картинку…');
      s.icons[i].img = await uploadMyMarketFile(file); cwTouch(); cwStatus(''); return cwRender();
    }
    if (a === 'i-preset' || a === 'i-preset-replace') {
      const replace = a === 'i-preset-replace';
      if (replace && !confirm('Заменить заготовленные иконки на фото-иконки из каталога? Ваши иконки и иконки с баннерами останутся.')) return;
      if (cw.dirty && !(await cwSave())) return;
      cwStatus('Добавляю стандартные иконки…');
      const r = await api(`${CW_BASE}/preset-icons`, { method: 'POST', body: JSON.stringify({ section: cw.sec, replace }) });
      cw.sections = r.sections; cw.dirty = false;
      cwRender();
      if (replace) return cwStatus(`Готово: иконок в разделе ${r.total}. Свои картинки можно поставить, нажав на кружок.`, 'ok');
      return cwStatus(r.added ? `Добавлено иконок: ${r.added}. Свои картинки можно поставить, нажав на кружок.` : 'Все стандартные иконки уже есть', 'ok');
    }
    if (a === 'i-auto') {
      if (s.icons.length && !confirm('Заменить текущие иконки собранными из товаров раздела? Баннеры страниц иконок пропадут.')) return;
      cwStatus('Собираю иконки из товаров…');
      const icons = await api(`${CW_BASE}/auto-icons?section=${cw.sec}`);
      if (!icons.length) return cwStatus('В разделе нет товаров с категорией — сначала загрузите одежду (блок 5) или отметьте товары (блок 7)', 'error');
      s.icons = icons; cwTouch(); cwStatus(`Готово: ${icons.length} иконок. Сохраняю…`, 'ok'); return cwRender();
    }
    // Excel / вешалка
    if (a === 'xl-pick') return document.getElementById('cwXlsx').click();
    if (a === 'hg-pick') return document.getElementById('cwHangerFiles').click();
    // товары
    if (a === 'p-all') { cwEl().querySelectorAll('[data-cw-pick]').forEach((c) => { c.checked = b.checked; }); return; }
    if (a === 'p-add') {
      const skus = document.getElementById('cwAddSkus').value.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
      if (!skus.length) return cwStatus('Впишите артикулы', 'error');
      const r = await api(`${CW_BASE}/products/bulk`, { method: 'POST', body: JSON.stringify({ skus, gender: cw.sec }) });
      cwStatus(`Добавлено: ${r.updated}${r.notFound && r.notFound.length ? ` · не найдены: ${r.notFound.join(', ')}` : ''}`, r.notFound && r.notFound.length ? 'error' : 'ok');
      return cwRefreshCounts();
    }
    if (a === 'p-move' || a === 'p-brand') {
      const ids = [...cwEl().querySelectorAll('[data-cw-pick]:checked')].map((c) => c.value);
      if (!ids.length) return cwStatus('Отметьте товары галочками', 'error');
      let body;
      if (a === 'p-move') {
        const to = document.getElementById('cwMoveTo').value;
        if (!to) return cwStatus('Выберите, куда перенести', 'error');
        body = { productIds: ids, gender: to === 'none' ? null : to };
      } else {
        body = { productIds: ids, brand: document.getElementById('cwBrandTo').value.trim() || null };
      }
      const r = await api(`${CW_BASE}/products/bulk`, { method: 'POST', body: JSON.stringify(body) });
      cwStatus(`Обновлено товаров: ${r.updated}`, 'ok');
      return cwRefreshCounts();
    }
    // бренды
    if (a === 'br-new') { cw.editBrand = 'new'; return cwRender(); }
    if (a === 'br-edit') { cw.editBrand = b.dataset.id; return cwRender(); }
    if (a === 'br-cancel') { cw.editBrand = null; return cwRender(); }
    if (a === 'br-del') {
      if (!confirm('Удалить бренд? У товаров название бренда останется.')) return;
      await api(`${CW_BASE}/brands/${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' });
      cw.brands = await api(`${CW_BASE}/brands`); return cwRender();
    }
    if (a === 'br-save') return cwSaveBrand(b.dataset.id);
  } catch (err) {
    cwStatus(scErr(err), 'error');
  }
}

async function cwRefreshCounts() {
  try { const cfg = await api(`${CW_BASE}/config`); cw.counts = cfg.counts || {}; } catch { /* счётчики не критичны */ }
  await cwLoadProducts();
}

/** Вид обуви сохраняется сразу (общий для всех разделов). */
async function cwSaveShoesView(v) {
  cw.shoesView = v;
  cwDirtyLabel('сохраняю вид обуви…');
  try {
    await api(`${CW_BASE}/config`, { method: 'PUT', body: JSON.stringify({ sections: {}, shoesView: v }) });
    cwDirtyLabel(v === 'air' ? '✓ обувь: «в воздухе»' : '✓ обувь: полки', 'var(--profit)');
  } catch (err) {
    cwDirtyLabel(`не сохранено: ${scErr(err)}`, 'var(--loss)');
  }
}

/** Любое изменение раздела — автосохранение через ~1 с (кнопка «Сохранить раздел» — сразу). */
function cwTouch() {
  cw.dirty = true;
  cwDirtyLabel();
  clearTimeout(cw.saveTimer);
  cw.saveTimer = setTimeout(() => { cwSave(); }, 1000);
}

function cwDirtyLabel(text, color) {
  const el = document.getElementById('cwDirty');
  if (!el) return;
  el.textContent = text || (cw.dirty ? 'сохраняю…' : 'изменения сохраняются сами');
  el.style.color = color || (cw.dirty ? 'var(--loss)' : 'var(--text-muted)');
}

/** Сохраняет открытый раздел, не перерисовывая страницу (курсор в полях остаётся). true — сохранено. */
async function cwSave() {
  clearTimeout(cw.saveTimer);
  if (cw.saving) { cw.saveAgain = true; return false; }
  const secKey = cw.sec;
  const sec = cwSec();
  // Иконка без названия на сервер не пройдёт — подскажем сразу.
  const bad = sec.icons.findIndex((ic) => !String(ic.title || '').trim());
  if (bad >= 0) { cwDirtyLabel(`не сохранено: у иконки №${bad + 1} нет названия`, 'var(--loss)'); return false; }
  cw.saving = true;
  try {
    const sent = JSON.stringify({ sections: { [secKey]: sec } });
    await api(`${CW_BASE}/config`, { method: 'PUT', body: sent });
    // Пока шёл запрос, могли поменять ещё что-то — тогда сохраним ещё раз.
    if (cw.saveAgain || JSON.stringify({ sections: { [secKey]: cwSec() } }) !== sent) {
      cw.saveAgain = false;
      cw.saving = false;
      return cwSave();
    }
    cw.dirty = false;
    cwDirtyLabel('✓ сохранено — в приложении видно при следующем открытии «Мира одежды»', 'var(--profit)');
    return true;
  } catch (err) {
    const d = err && err.body && err.body.details;
    cwDirtyLabel(`не сохранено: ${scErr(err)}${d ? ` (${JSON.stringify(d.fieldErrors || d).slice(0, 200)})` : ''}`, 'var(--loss)');
    return false;
  } finally {
    cw.saving = false;
  }
}

async function cwSaveBrand(id) {
  const name = document.getElementById('cwBrName').value.trim();
  if (!name) return cwStatus('Впишите название бренда', 'error');
  let logoUrl = document.getElementById('cwBrLogo').value.trim() || null;
  const file = document.getElementById('cwBrLogoFile').files[0];
  if (file) { cwStatus('Загружаю логотип…'); logoUrl = await uploadMyMarketFile(file); }
  const body = JSON.stringify({ name, logoUrl, description: document.getElementById('cwBrDesc').value.trim() || null });
  if (id === 'new') await api(`${CW_BASE}/brands`, { method: 'POST', body });
  else await api(`${CW_BASE}/brands/${encodeURIComponent(id)}`, { method: 'PUT', body });
  cw.brands = await api(`${CW_BASE}/brands`);
  cw.editBrand = null;
  cwRender();
  cwStatus('Бренд сохранён', 'ok');
}

// ------------------------------- Excel в раздел -------------------------------
/** Колонка «Бренд» по номеру строки (scParseExcel кладёт бренд только в описание). */
function cwBrandsByRow(buf) {
  const wb = XLSX.read(buf, { type: 'array' });
  const raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  const out = {};
  raw.forEach((line, idx) => {
    const k = Object.keys(line).find((h) => ['бренд', 'brand'].includes(String(h).trim().toLowerCase()));
    if (k && String(line[k]).trim()) out[idx + 2] = String(line[k]).trim();
  });
  return out;
}

async function cwImportExcel(file) {
  const res = document.getElementById('cwXlResult');
  const input = document.getElementById('cwXlsx');
  if (cw.busy) return;
  if (typeof XLSX === 'undefined') return cwStatus('Не загрузилась библиотека Excel — обновите страницу', 'error');
  const showcaseId = scState.current && scState.current.id;
  if (!showcaseId) return;
  cw.busy = true;
  try {
    cwStatus('Читаю файл…');
    const buf = await scReadFile(file);
    const parsed = scParseExcel(buf);
    if (parsed.error) return cwStatus(parsed.error, 'error');
    if (!parsed.rows.length) return cwStatus('В файле нет строк с товарами', 'error');
    const brands = cwBrandsByRow(buf);
    parsed.rows.forEach((r) => { if (brands[r.row]) r.brand = brands[r.row]; });
    const total = { created: 0, updated: 0, errors: [] };
    const BATCH = 50;
    for (let i = 0; i < parsed.rows.length; i += BATCH) {
      cwStatus(`Загружаю… ${Math.min(i + BATCH, parsed.rows.length)} из ${parsed.rows.length}`);
      const batch = parsed.rows.slice(i, i + BATCH);
      try {
        const r = await api(`/shop-admin/showcases/${encodeURIComponent(showcaseId)}/products/import`, { method: 'POST', body: JSON.stringify({ rows: batch, gender: cw.sec }) });
        total.created += r.created || 0; total.updated += r.updated || 0; total.errors.push(...(r.errors || []));
      } catch (err) {
        batch.forEach((x) => total.errors.push({ row: x.row, sku: x.sku, error: scErr(err) }));
      }
    }
    if (res) res.innerHTML = `Добавлено: ${total.created} · обновлено: ${total.updated} · ошибок: ${total.errors.length}${total.errors.length ? `<ul style="color:var(--loss);margin:4px 0 0 18px;padding:0">${total.errors.slice(0, 30).map((x) => `<li>строка ${scEsc(x.row ?? '?')} · ${scEsc(x.sku || '')}: ${scEsc(x.error)}</li>`).join('')}</ul>` : ''}`;
    cwStatus('Excel загружен', total.errors.length ? 'error' : 'ok');
    const keep = res ? res.innerHTML : '';
    await cwRefreshCounts();
    const r2 = document.getElementById('cwXlResult');
    if (r2) r2.innerHTML = keep;
  } finally {
    cw.busy = false;
    if (input) input.value = '';
  }
}

// ------------------------------- вешалка массово -------------------------------
const CW_SLOT = { front: 'front', перед: 'front', '1': 'front', side: 'side', бок: 'side', '2': 'side', back: 'back', спина: 'back', зад: 'back', '3': 'back' };

/** «journey-run_front.jpg» → { sku: 'journey-run', slot: 'front' } */
function cwSlotOf(name) {
  const base = name.replace(/\.[^.]+$/, '').trim();
  const m = base.match(/^(.+?)[_\-\s]+([a-zа-яё0-9]+)$/i);
  if (!m) return null;
  const slot = CW_SLOT[m[2].toLowerCase()];
  return slot ? { sku: m[1].trim(), slot } : null;
}

async function cwHangerBulk(files) {
  const log = document.getElementById('cwHangerLog');
  const input = document.getElementById('cwHangerFiles');
  const removeBg = document.getElementById('cwHangerBg').checked;
  const say = (line) => { if (log) log.textContent += `${line}\n`; };
  if (log) log.textContent = '';
  const groups = new Map();
  for (const f of files) {
    const s = cwSlotOf(f.name);
    if (!s) { say(`⚠ ${f.name}: в имени нет _front / _side / _back — пропущен`); continue; }
    if (!groups.has(s.sku)) groups.set(s.sku, {});
    groups.get(s.sku)[s.slot] = f;
  }
  cw.busy = true;
  let ok = 0;
  try {
    for (const [sku, g] of groups) {
      const miss = ['front', 'side', 'back'].filter((k) => !g[k]);
      if (miss.length) { say(`⚠ ${sku}: не хватает фото ${miss.join(', ')} — пропущен`); continue; }
      say(`… ${sku}: ${removeBg ? 'убираю фон' : 'загружаю'}`);
      try {
        const urls = {};
        for (const slot of ['front', 'side', 'back']) {
          let blob = g[slot];
          if (removeBg) { try { blob = await mmRemoveBg(g[slot]); } catch (err) { console.warn('фон не убрался', err); blob = g[slot]; } }
          urls[slot] = await uploadMyMarketFile(await mmHangerTrim(blob, g[slot].name));
        }
        const r = await api(`${CW_BASE}/products/hanger`, { method: 'POST', body: JSON.stringify({ sku, ...urls, gender: cw.sec }) });
        say(`✓ ${sku}: ${r.name} — на вешалке`);
        ok++;
      } catch (err) {
        say(`✗ ${sku}: ${scErr(err)}`);
      }
    }
  } finally {
    cw.busy = false;
    if (input) input.value = '';
  }
  cwStatus(`Вешалка: готово ${ok} из ${groups.size}`, ok === groups.size ? 'ok' : 'error');
  const text = log ? log.textContent : '';
  await cwRefreshCounts();
  const l2 = document.getElementById('cwHangerLog');
  if (l2) l2.textContent = text;
}
