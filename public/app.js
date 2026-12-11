// 帳房客戶端。不使用任何建置工具；所有使用者資料都用 textContent 寫入畫面（不拼 HTML 字串）。
import { norm, searchProducts, searchRows, suggestProduct } from './match.js';

const $app = document.getElementById('app');

// ---------- 小工具 ----------
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'multiple') el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== undefined && c !== null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const yuan = (x100) => (x100 === null || x100 === undefined ? '' : (x100 / 100).toString());
const money = (n) => (n === null || n === undefined ? '' : Number(n).toLocaleString('en-US'));
// 輸入不合法時原樣回傳文字，讓伺服器的驗證指出是哪個欄位（不默默吞掉）
const toX100 = (text) => { const t = String(text).trim(); if (t === '') return null; const n = Math.round(Number(t) * 100); return Number.isFinite(n) ? n : t; };
const toInt = (text) => { const t = String(text).trim(); if (t === '') return null; const n = Number(t); return Number.isInteger(n) ? n : t; };

async function api(method, path, body) {
  const init = { method, headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data.error || `錯誤 ${res.status}`); err.status = res.status; err.data = data; throw err; }
  return data;
}

const DOC_TYPES = { quote: '估價單', delivery: '送貨單', shipment: '出貨單', sales: '銷貨單' };
const CATEGORIES = { bedding: '寢具', chicken_feet: '鳳爪', ready_meal: '調理包' };
const LINES = { product: '商品', freight: '運費', gift: '贈品' };
const TAX = { unknown: '未標示', excl: '未稅', incl: '含稅' };

// ---------- 主題色（店家可自訂，只動點綴色）----------
function applyTheme(color) {
  const root = document.documentElement.style;
  if (!/^#[0-9a-f]{6}$/.test(color ?? '')) { for (const k of ['--accent', '--accent-soft', '--accent-ink']) root.removeProperty(k); return; }
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const mix = (c) => Math.round(c + (255 - c) * 0.88).toString(16).padStart(2, '0');
  root.setProperty('--accent', color);
  root.setProperty('--accent-soft', `#${mix(r)}${mix(g)}${mix(b)}`);
  root.setProperty('--accent-ink', (0.299 * r + 0.587 * g + 0.114 * b) > 160 ? '#1f2933' : '#ffffff');
}

// ---------- 狀態 ----------
const state = { me: null, companyId: null, masters: {}, hints: { vendor_aliases: [], store_aliases: [], vendor_used: [], customer_used: [] }, listCompany: 'all' };
const remember = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 無痕模式等情況略過 */ } };
const recall = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

async function loadMasters() {
  const kinds = ['vendors', 'products', 'customers'];
  const [hints, ...results] = await Promise.all([api('GET', '/api/product-hints').catch(() => null), ...kinds.map((k) => api('GET', `/api/master/${k}`))]);
  kinds.forEach((k, i) => { state.masters[k] = results[i].rows; });
  state.hints = hints ?? { vendor_aliases: [], store_aliases: [], vendor_used: [], customer_used: [] };
}

// 商品、客戶有上千筆：改用可搜尋的選單（打品名、品號任一段都能找，空白隔開多個關鍵字）。
// 選單只有一份、浮在頁面上（品項表格會左右捲動，放在格子裡會被切掉）
const labelOf = {
  vendors: (r) => r.name,
  products: (r) => (r.sku ? `${r.name}（${r.sku}）` : r.name),
  customers: (r) => (r.code ? `${r.name}（${r.code}）` : r.name),
};
const SEARCH_FIELDS = { vendors: ['name', 'aliases', 'legacy_code'], customers: ['name', 'code', 'aliases'], products: ['name', 'sku'] };
const byId = (kind, id) => (state.masters[kind] ?? []).find((r) => r.id === id);

const combo = { list: null, input: null, options: [], active: -1 };
function comboList() {
  if (combo.list) return combo.list;
  combo.list = h('ul', { class: 'combo-list hidden', role: 'listbox' });
  // 按住選項時不要讓輸入框先失去焦點（否則選單會在點到之前就關掉）
  combo.list.addEventListener('mousedown', (e) => e.preventDefault());
  document.body.append(combo.list);
  const place = () => { if (combo.input && !combo.list.classList.contains('hidden')) positionCombo(); };
  window.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);
  return combo.list;
}
function positionCombo() {
  const r = combo.input.getBoundingClientRect();
  const list = combo.list;
  const width = Math.max(r.width, Math.min(420, window.innerWidth - 16));
  const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
  const below = window.innerHeight - r.bottom;
  list.style.left = `${left}px`;
  list.style.width = `${width}px`;
  if (below < 220 && r.top > below) { list.style.top = ''; list.style.bottom = `${window.innerHeight - r.top + 2}px`; list.style.maxHeight = `${Math.min(320, r.top - 12)}px`; }
  else { list.style.bottom = ''; list.style.top = `${r.bottom + 2}px`; list.style.maxHeight = `${Math.min(320, below - 12)}px`; }
}
function closeCombo() { combo.list?.classList.add('hidden'); combo.input = null; combo.options = []; combo.active = -1; }
function setActive(i) {
  const items = [...combo.list.querySelectorAll('li.opt')];
  if (!items.length) return;
  combo.active = (i + items.length) % items.length;
  items.forEach((el, k) => el.classList.toggle('on', k === combo.active));
  items[combo.active].scrollIntoView({ block: 'nearest' });
}

/**
 * 可搜尋的選擇欄。回傳 <input>（呼叫端可以照舊加減 class）。
 * groups(query)：自訂選項分組 [{ title, rows }]（商品用：建議、這家廠商常進）；沒給就用一般搜尋。
 * onCreate(text)：有給的話，清單最後會有「＋ 新建」，回傳新建的 id。
 * afterPick()：選好之後要做的事（例如跳到下一個待確認的欄位）。
 */
function picker(kind, { value, onpick, disabled, className, placeholder = '輸入名稱或代號搜尋', groups, onCreate, createLabel = '新建', afterPick }) {
  let current = byId(kind, value) ?? null;
  const el = h('input', { value: current ? labelOf[kind](current) : '', disabled, class: className, placeholder, autocomplete: 'off', role: 'combobox', 'aria-autocomplete': 'list', enterkeyhint: 'search' });
  let query = '';

  function choose(row) {
    current = row;
    el.value = row ? labelOf[kind](row) : '';
    el.classList.remove('bad');
    closeCombo();
    onpick(row?.id ?? null);
    afterPick?.();
  }
  async function create() {
    const text = query.trim();
    closeCombo();
    try {
      const id = await onCreate(text);
      if (id) choose(byId(kind, id));
    } catch (e) { alert(e.message); }
  }
  function render() {
    const list = comboList();
    const sections = groups ? groups(query) : [{ rows: kind === 'products' ? searchProducts(query, state.masters.products ?? []) : searchRows(query, state.masters[kind] ?? [], { fields: SEARCH_FIELDS[kind] }) }];
    const seen = new Set();
    const nodes = [];
    combo.options = [];
    for (const sec of sections) {
      const rows = sec.rows.filter((r) => r && !seen.has(r.id));
      if (!rows.length) continue;
      if (sec.title) nodes.push(h('li', { class: 'sec' }, sec.title));
      for (const r of rows) {
        seen.add(r.id);
        const i = combo.options.length;
        combo.options.push(() => choose(r));
        nodes.push(h('li', { class: `opt${r.id === current?.id ? ' cur' : ''}`, role: 'option', onclick: () => combo.options[i]() },
          h('span', {}, r.name), r.sku || r.code ? h('span', { class: 'code' }, r.sku || r.code) : null));
      }
    }
    if (!combo.options.length) nodes.push(h('li', { class: 'sec' }, query ? '找不到符合的項目' : '輸入名稱或代號搜尋'));
    if (onCreate) {
      const i = combo.options.length;
      combo.options.push(create);
      nodes.push(h('li', { class: 'opt create', role: 'option', onclick: create }, `＋ ${createLabel}${query.trim() ? `「${query.trim()}」` : ''}`));
    }
    list.replaceChildren(...nodes);
    combo.input = el;
    list.classList.remove('hidden');
    positionCombo();
    setActive(0);
  }
  el.addEventListener('focus', () => { query = ''; el.select(); render(); });
  el.addEventListener('click', () => { if (combo.input !== el) { query = ''; render(); } });
  el.addEventListener('input', () => { query = el.value; render(); });
  el.addEventListener('keydown', (e) => {
    if (e.isComposing) return; // 注音選字中
    if (combo.input !== el && ['ArrowDown', 'ArrowUp'].includes(e.key)) { query = ''; render(); e.preventDefault(); return; }
    if (combo.input !== el) return;
    if (e.key === 'ArrowDown') { setActive(combo.active + 1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { setActive(combo.active - 1); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); combo.options[combo.active]?.(); }
    else if (e.key === 'Escape') { el.value = current ? labelOf[kind](current) : ''; closeCombo(); }
  });
  el.addEventListener('blur', () => {
    if (combo.input === el) closeCombo();
    const text = el.value.trim();
    if (!text) { if (current) choose(null); return; }
    if (current && text === labelOf[kind](current)) return;
    // 打了字但沒選：完全相同的名稱就直接採用，否則還原，不默默改掉原本的選擇
    const exact = (state.masters[kind] ?? []).filter((r) => r.active !== 0 && (labelOf[kind](r) === text || norm(r.name) === norm(text) || (r.sku && norm(r.sku) === norm(text))));
    if (exact.length === 1) choose(exact[0]);
    else { el.value = current ? labelOf[kind](current) : ''; }
  });
  return el;
}

// 在確認頁直接新建商品：先列出相似的既有商品，避免建出重複的
function createProductDialog({ name = '', unit = '' } = {}) {
  return new Promise((resolve) => {
    const similar = name ? searchProducts(name, state.masters.products ?? [], { limit: 5 }) : [];
    const f = { name, sku: '', unit, category: '' };
    const msg = h('div', {});
    const dlg = h('dialog', { class: 'dlg' });
    const done = (id) => { dlg.close(); dlg.remove(); resolve(id); };
    const fieldIn = (label, key, attrs = {}) => h('label', { class: 'field' }, label, h('input', { value: f[key], oninput: (e) => { f[key] = e.target.value; }, ...attrs }));
    dlg.append(
      h('h2', {}, '新建商品'),
      similar.length ? h('div', { class: 'notice' }, '是不是其中一個？點了直接使用，不用新建：',
        h('div', { class: 'chips' }, similar.map((p) => h('button', { class: 'btn small', type: 'button', onclick: () => done(p.id) }, labelOf.products(p))))) : null,
      h('div', { class: 'grid' },
        fieldIn('品名', 'name', { required: true, maxlength: 80 }),
        fieldIn('品號（選填）', 'sku', { maxlength: 30 }),
        fieldIn('單位（選填）', 'unit', { maxlength: 10 }),
        h('label', { class: 'field' }, '分類（選填）', h('select', { onchange: (e) => { f.category = e.target.value; } }, h('option', { value: '' }, '不分類'), Object.entries(CATEGORIES).map(([v, t]) => h('option', { value: v }, t))))),
      msg,
      h('div', { class: 'actions plain' },
        h('button', { class: 'btn', type: 'button', onclick: () => done(null) }, '取消'),
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          if (!f.name.trim()) { msg.replaceChildren(h('div', { class: 'notice err' }, '請填品名')); return; }
          try {
            const body = { name: f.name.trim(), unit: f.unit.trim() };
            if (f.sku.trim()) body.sku = f.sku.trim();
            if (f.category) body.category = f.category;
            const { id, row } = await api('POST', '/api/products/quick', body);
            state.masters.products = [...(state.masters.products ?? []), row];
            done(id);
          } catch (e) {
            const exist = e.data?.existing;
            msg.replaceChildren(h('div', { class: 'notice err' }, e.message, exist ? [' ', h('button', { class: 'btn small', type: 'button', onclick: () => done(exist.id) }, '改用這個商品')] : null));
          }
        } }, '建立並套用')));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

// 比對提示（人確認過的寫法、各廠商與客戶買賣過的商品）
function usedSet(kind, partyId) {
  const list = kind === 'purchase' ? state.hints.vendor_used : state.hints.customer_used;
  const set = new Set(list.filter((u) => u.party_id === partyId).sort((a, b) => b.n - a.n).map((u) => u.product_id));
  if (kind === 'purchase') for (const a of state.hints.vendor_aliases) if (a.vendor_id === partyId) set.add(a.product_id);
  return set;
}
function suggestFor(kind, partyId, it) {
  return suggestProduct(it.raw_name, {
    products: state.masters.products ?? [], vendorId: kind === 'purchase' ? partyId : null,
    vendorAliases: state.hints.vendor_aliases, storeAliases: state.hints.store_aliases, used: usedSet(kind, partyId), vendorSku: it.vendor_sku,
  });
}
const companyName = (id) => state.me.companies.find((c) => c.id === id)?.name ?? '';
const nameOf = (list, id) => (state.masters[list] ?? []).find((r) => r.id === id)?.name ?? '';
const cid = () => state.companyId;
// 依記住的選擇或第一家公司決定目前公司；建立買方公司後也要呼叫
function pickCompany() {
  const list = state.me.companies;
  state.companyId = list.find((c) => c.id === state.companyId)?.id ?? list.find((c) => c.id === recall('ledger_company'))?.id ?? list[0]?.id ?? null;
}

// ---------- 版面 ----------
const NAV = [['overview', '總覽'], ['upload', '上傳'], ['pending', '待確認'], ['purchases', '進貨'], ['orders', '訂單'], ['statements', '對帳單'], ['settings', '設定']];

function shell(active, ...content) {
  const { me } = state;
  const select = h('select', { onchange: (e) => { state.companyId = e.target.value; remember('ledger_company', state.companyId); route(); }, style: 'width:auto' },
    me.companies.map((c) => h('option', { value: c.id, selected: c.id === cid() }, c.name)));
  return [
    h('header', { class: 'top' },
      h('span', { class: 'brand' }, '帳房'), h('span', { class: 'store' }, me.store.name),
      !me.companies.length ? h('span', { class: 'muted' }, '尚未建立買方公司') : ['statements'].includes(active) ? [h('span', { class: 'muted' }, '公司'), select] : null,
      h('nav', {}, NAV.filter(([key]) => key !== 'statements' || me.modules?.customerStatements?.enabled).map(([key, label]) => h('a', { href: `#/${key}`, class: key === active ? 'on' : '' }, label))),
      h('span', { class: 'muted' }, me.user.display_name),
      h('button', { class: 'btn small', onclick: async () => { await api('POST', '/api/auth/logout'); location.hash = ''; location.reload(); } }, '登出')),
    h('main', {}, ...content),
  ];
}
const mount = (nodes) => { $app.replaceChildren(...[nodes].flat()); };
const needCompany = () => h('div', { class: 'notice warn' }, '請先到「設定」建立買方公司，才能上傳與輸入單據。');

// ---------- 登入 ----------
function loginView() {
  const err = new URLSearchParams(location.search).get('login_error');
  const messages = { unbound: '這個 LINE 帳號還沒有綁定，請向管理者索取綁定連結。', state: '登入逾時，請再試一次。', line: 'LINE 驗證失敗，請再試一次。', invite: '綁定連結無效或已使用。', bind: '綁定失敗，請向管理者重新索取連結。', cancelled: '已取消登入。' };
  mount(h('div', { class: 'center' }, h('h1', {}, '帳房'), h('p', { class: 'muted' }, '進銷存對帳'),
    err ? h('div', { class: 'notice err' }, messages[err] ?? '登入失敗') : null,
    h('p', {}, h('a', { class: 'btn primary', href: '/auth/line/start', style: 'display:inline-block;padding:10px 28px' }, '使用 LINE 登入'))));
}

// ---------- 總覽（跨買方公司，只統計已確認入帳的單據）----------
async function overviewView() {
  mount(shell('overview', h('h1', {}, '總覽'), h('p', { class: 'muted' }, '載入中…')));
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const data = await api('GET', `/api/overview?month=${month}`);
  const byCompany = (list, id) => list.find((r) => r.company_id === id) ?? { drafts: 0, month_count: 0, month_amount: 0 };
  const sum = (list, key) => list.reduce((t, r) => t + (r[key] ?? 0), 0);
  const draftsAll = sum(data.purchases, 'drafts') + sum(data.orders, 'drafts');
  const goList = (page, company) => () => { state.listCompany = company; location.hash = `#/${page}`; };
  const card = (title, p, o, company) => h('div', { class: 'card', style: 'min-width:260px;flex:1' },
    h('h2', { style: 'margin-top:0' }, title),
    h('p', {}, h('span', { class: 'muted' }, `${month} 進貨　`), h('strong', {}, money(p.month_amount)), h('span', { class: 'muted' }, `　${p.month_count} 張`),
      ' ', h('a', { href: '#/purchases', onclick: goList('purchases', company) }, '看清單')),
    h('p', {}, h('span', { class: 'muted' }, `${month} 訂單　`), h('strong', {}, money(o.month_amount)), h('span', { class: 'muted' }, `　${o.month_count} 張`),
      ' ', h('a', { href: '#/orders', onclick: goList('orders', company) }, '看清單')),
    h('p', {}, p.drafts + o.drafts ? h('span', { class: 'tag warn' }, `${p.drafts + o.drafts} 張待確認`) : h('span', { class: 'muted' }, '沒有待確認的單據')));
  const total = card('全部公司合計', { month_amount: sum(data.purchases, 'month_amount'), month_count: sum(data.purchases, 'month_count'), drafts: sum(data.purchases, 'drafts') },
    { month_amount: sum(data.orders, 'month_amount'), month_count: sum(data.orders, 'month_count'), drafts: sum(data.orders, 'drafts') }, 'all');
  const kindLabel = { purchase: '進貨', order: '訂單' };
  mount(shell('overview', h('h1', {}, '總覽'),
    draftsAll ? h('div', { class: 'notice warn' }, `有 ${draftsAll} 張單據還沒確認入帳。`, ' ', h('a', { href: '#/pending' }, '去處理')) : null,
    h('div', { class: 'bar', style: 'align-items:stretch;flex-wrap:wrap' }, total, state.me.companies.map((c) => card(c.name, byCompany(data.purchases, c.id), byCompany(data.orders, c.id), c.id))),
    h('h2', {}, `${month} 進貨金額前 5 名廠商`),
    data.top_vendors.length ? h('table', {}, h('thead', {}, h('tr', {}, ['廠商', '張數', '金額'].map((t, i) => h('th', { class: i ? 'num' : '' }, t)))),
      h('tbody', {}, data.top_vendors.map((v) => h('tr', {}, h('td', {}, nameOf('vendors', v.vendor_id)), h('td', { class: 'num' }, v.count), h('td', { class: 'num' }, money(v.amount)))))) : h('p', { class: 'muted' }, '這個月還沒有已入帳的進貨單。'),
    h('h2', {}, '最近入帳'),
    data.recent.length ? h('table', {}, h('thead', {}, h('tr', {}, ['公司', '類型', '單據日期', '廠商或客戶與單號', '合計'].map((t, i) => h('th', { class: i === 4 ? 'num' : '' }, t)))),
      h('tbody', {}, data.recent.map((d) => h('tr', { class: 'click', onclick: () => { state.companyId = d.company_id; remember('ledger_company', d.company_id); location.hash = `#/doc/${d.kind}/${d.id}`; } },
        h('td', {}, companyName(d.company_id)), h('td', {}, kindLabel[d.kind]), h('td', {}, d.doc_date ?? ''),
        h('td', {}, `${nameOf(d.kind === 'purchase' ? 'vendors' : 'customers', d.party_id)} ${d.doc_no}`), h('td', { class: 'num' }, money(d.total_amount)))))) : h('p', { class: 'muted' }, '還沒有已入帳的單據。')));
}

// ---------- 上傳頁 ----------
// 上傳不用選買方公司：判讀時由單上的買方名稱自動歸到翔慧或翔媁。已上傳但還沒處理的照片會列在下方，可以勾選後再判讀，不必重傳。
const fmtTime = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

function uploadView() {
  const result = h('div', {});
  const pendingBox = h('div', {});
  const selected = new Set();
  let ai = { enabled: false };
  const input = h('input', { type: 'file', multiple: true, accept: 'image/jpeg,image/png,image/webp,application/pdf', class: 'hidden' });
  const zone = h('div', { class: 'dropzone' }, h('p', {}, '把單據照片拖到這裡，或'), h('button', { class: 'btn', onclick: () => input.click() }, '選擇檔案'), h('p', { class: 'muted' }, '可一次多張，每張照片各自判讀成一張單據；JPEG、PNG、WebP 或 PDF，每個檔案 15 MB 內'));

  const aiReady = cid() ? api('GET', `/api/c/${cid()}/ai-usage`).catch(() => ({ enabled: false })) : Promise.resolve({ enabled: false });

  async function recognizeOne(ids) {
    const r = await api('POST', `/api/c/${cid()}/recognize`, { file_ids: ids });
    return r;
  }
  // 每張各自判讀：依序做（一張約 10 到 40 秒），每張的結果列在下方；成功的草稿都在「待確認」
  async function recognizeEach(ids, button) {
    button.disabled = true;
    const rows = ids.map((id) => ({ id, name: fileName(id), td: h('td', {}, h('span', { class: 'muted' }, '等待中…')) }));
    result.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, '檔名'), h('th', {}, '結果'))), h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, r.name), r.td)))));
    let done = 0, failed = 0;
    for (const r of rows) {
      r.td.replaceChildren(h('span', { class: 'muted' }, 'AI 判讀中…'));
      try {
        const out = await recognizeOne([r.id]);
        if (out.status === 'draft') {
          done += 1;
          r.td.replaceChildren(h('span', { class: 'tag ok' }, '已建立草稿'), ' ', h('a', { href: `#/doc/${out.kind}/${out.id}`, onclick: () => { state.companyId = out.company_id; remember('ledger_company', out.company_id); } }, '檢查'));
        } else { failed += 1; r.td.replaceChildren(h('span', { class: 'tag warn' }, out.message ?? '無法處理')); }
      } catch (e) { failed += 1; r.td.replaceChildren(h('span', { class: 'tag warn' }, e.message)); }
      selected.delete(r.id);
    }
    button.disabled = false;
    result.append(h('p', {}, `完成：${done} 張已建立草稿${failed ? `，${failed} 張需要處理` : ''}。`, ' ', h('a', { class: 'btn primary', href: '#/pending' }, '到待確認一張一張核對')));
    ai = await aiReady.then(() => api('GET', `/api/c/${cid()}/ai-usage`)).catch(() => ai);
    await loadPending();
  }
  async function recognizeMerged(ids, button) {
    button.disabled = true;
    result.replaceChildren(h('p', { class: 'muted' }, 'AI 判讀中，通常需要 10 到 40 秒…'));
    try {
      const r = await recognizeOne(ids);
      handleResult(r, ids, button);
    } catch (e) { result.replaceChildren(h('div', { class: 'notice err' }, e.message)); }
    button.disabled = false;
  }
  function handleResult(r, ids, button) {
    if (r.status === 'draft') { if (r.company_id && r.company_id !== state.companyId) { state.companyId = r.company_id; remember('ledger_company', r.company_id); } location.hash = `#/doc/${r.kind}/${r.id}`; return; }
    const box = h('div', { class: 'notice warn' }, r.message);
    if (r.status === 'need_vendor' || r.status === 'need_customer') {
      box.append(h('p', {}, h('a', { class: 'btn', href: `#/settings/${r.status === 'need_vendor' ? 'vendors' : 'customers'}` }, '到設定新增'), ' ',
        h('button', { class: 'btn primary', onclick: async () => {
          try { const again = await api('POST', `/api/c/${cid()}/extractions/${r.extraction_id}/build`, {}); handleResult(again, ids, button); } catch (e) { box.append(h('div', { class: 'notice err' }, e.message)); }
        } }, '建好了，重新比對')));
    }
    result.replaceChildren(box);
  }

  let pendingFiles = [];
  const fileName = (id) => pendingFiles.find((f) => f.id === id)?.original_name ?? '';
  async function loadPending() {
    if (!cid()) return;
    const data = await api('GET', `/api/c/${cid()}/pending`).catch(() => ({ files: [] }));
    pendingFiles = data.files ?? [];
    drawPending();
  }
  function drawPending() {
    if (!pendingFiles.length) return pendingBox.replaceChildren();
    const ids = () => pendingFiles.filter((f) => selected.has(f.id)).map((f) => f.id);
    const mk = (label, cls, fn) => { const b = h('button', { class: cls }, label); b.addEventListener('click', () => fn(ids(), b)); return b; };
    const cards = pendingFiles.map((f) => {
      const img = h('img', { alt: f.original_name, loading: 'lazy' });
      if (f.mime !== 'application/pdf') api('GET', `/api/files/${f.id}/link`).then((l) => { img.src = l.url; }).catch(() => {});
      const box = h('input', { type: 'checkbox', checked: selected.has(f.id) });
      box.addEventListener('change', () => { if (box.checked) selected.add(f.id); else selected.delete(f.id); drawPending(); });
      return h('label', { class: `pcard${selected.has(f.id) ? ' on' : ''}` }, f.mime === 'application/pdf' ? h('div', { class: 'pdfbadge' }, 'PDF') : img, h('span', { class: 'pname' }, f.original_name), h('span', { class: 'muted' }, `上傳 ${fmtTime(f.created_at)}`), box);
    });
    const n = selected.size;
    pendingBox.replaceChildren(
      h('h2', {}, `已上傳、還沒處理的照片（${pendingFiles.length}）`),
      h('p', { class: 'muted' }, '勾選要處理的照片。每張照片會各自判讀成一張單據；如果幾張是同一張單的不同頁，勾選後按「合併成同一份」。'),
      h('div', { class: 'bar' },
        h('button', { class: 'btn small', onclick: () => { for (const f of pendingFiles) selected.add(f.id); drawPending(); } }, '全選'),
        h('button', { class: 'btn small', onclick: () => { selected.clear(); drawPending(); } }, '全不選')),
      h('div', { class: 'pgrid' }, cards),
      h('div', { class: 'actions', style: 'position:static;border:0' },
        h('span', { class: 'muted' }, `已選 ${n} 張`),
        ai.enabled && n ? mk('AI 判讀（每張各自一份單據）', 'btn primary', recognizeEach) : null,
        ai.enabled && n > 1 ? mk('合併成同一份判讀', 'btn', recognizeMerged) : null,
        n ? h('a', { class: 'btn', href: `#/doc/purchase/new?files=${ids().join(',')}` }, '手動建立進貨單') : null,
        n ? h('a', { class: 'btn', href: `#/doc/order/new?files=${ids().join(',')}` }, '手動建立訂單') : null),
      ai.enabled ? h('p', { class: 'muted' }, `本月已判讀 ${ai.used} / ${ai.limit} 份。AI 只負責讀欄位，金額加總由系統計算，讀完一定先是草稿，要你確認才入帳。`) : null);
  }

  async function send(files) {
    if (!files.length) return;
    result.replaceChildren(h('p', { class: 'muted' }, `上傳中（${files.length} 個檔案）…`));
    const form = new FormData();
    for (const f of files) form.append('files', f);
    try {
      const { files: out } = await api('POST', `/api/c/${cid()}/files`, form);
      ai = await aiReady;
      await loadPending();
      for (const f of out) if (f.id && pendingFiles.some((p) => p.id === f.id)) selected.add(f.id);
      drawPending();
      const bad = out.filter((f) => f.error);
      const dup = out.filter((f) => f.duplicate).length;
      result.replaceChildren(
        h('p', {}, `收到 ${out.length - bad.length} 張，已列在下方並勾選。${dup ? `其中 ${dup} 張之前傳過（沿用原來那張）。` : ''}`),
        ...(bad.length ? [h('div', { class: 'notice warn' }, bad.map((f) => `${f.name}：${f.error}`).join('；'))] : []));
    } catch (e) { result.replaceChildren(h('div', { class: 'notice err' }, e.message)); }
  }
  input.addEventListener('change', () => { send([...input.files]); input.value = ''; });
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); send([...e.dataTransfer.files]); });
  mount(shell('upload', h('h1', {}, '上傳單據'), cid() ? [zone, input, result, pendingBox] : needCompany()));
  aiReady.then((r) => { ai = r; return loadPending(); });
}

// ---------- 待確認 ----------
async function pendingView() {
  mount(shell('pending', h('h1', {}, '待確認'), h('p', { class: 'muted' }, '載入中…')));
  if (!cid()) return mount(shell('pending', h('h1', {}, '待確認'), needCompany()));
  // 草稿不分公司一起列（買方公司由判讀自動歸類），點進去會自動切到那家公司
  const [pur, ord, data] = await Promise.all([
    api('GET', '/api/all/purchases?status=draft&limit=200'), api('GET', '/api/all/orders?status=draft&limit=200'), api('GET', `/api/c/${cid()}/pending`)]);
  const row = (kind, d) => h('tr', { class: 'click', onclick: () => { state.companyId = d.company_id; remember('ledger_company', d.company_id); location.hash = `#/doc/${kind}/${d.id}`; } },
    h('td', {}, companyName(d.company_id)), h('td', {}, kind === 'purchase' ? '進貨' : '訂單'), h('td', {}, d.doc_date ?? '（未填）'),
    h('td', {}, kind === 'purchase' ? `${nameOf('vendors', d.vendor_id)} ${d.vendor_doc_no}` : `${nameOf('customers', d.customer_id)} ${d.sales_no}`),
    h('td', { class: 'num' }, money(d.total_amount)), h('td', {}, h('span', { class: 'tag warn' }, '草稿')));
  const rows = [...pur.rows.map((d) => row('purchase', d)), ...ord.rows.map((d) => row('order', d))];
  mount(shell('pending', h('h1', {}, '待確認'),
    rows.length ? h('table', {}, h('thead', {}, h('tr', {}, ['公司', '類型', '單據日期', '廠商或客戶與單號', '合計', '狀態'].map((t) => h('th', { class: t === '合計' ? 'num' : '' }, t)))), h('tbody', {}, rows)) : h('p', { class: 'muted' }, '沒有待確認的單據。'),
    data.files.length ? [h('h2', {}, `還沒建立單據的照片（${data.files.length}）`),
      h('p', { class: 'muted' }, '這些照片已上傳但還沒判讀，到「上傳」頁勾選後處理。'), h('p', {}, h('a', { class: 'btn', href: '#/upload' }, '到上傳頁處理'))] : null));
}

// ---------- 清單頁 ----------
async function listView(kind) {
  const isPurchase = kind === 'purchase';
  const q = { status: '', q: '', from: '', to: '', party: '' };
  const body = h('div', {});
  const title = isPurchase ? '進貨' : '訂單';
  async function load() {
    if (!state.me.companies.length) return body.replaceChildren(needCompany());
    const all = state.listCompany === 'all';
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ status: q.status, q: q.q, from: q.from, to: q.to, [isPurchase ? 'vendor_id' : 'customer_id']: q.party })) if (v) p.set(k, v);
    body.replaceChildren(h('p', { class: 'muted' }, '載入中…'));
    const { rows, total } = await api('GET', `${all ? '/api/all' : `/api/c/${state.listCompany}`}/${isPurchase ? 'purchases' : 'orders'}?${p}`);
    body.replaceChildren(
      h('p', { class: 'muted' }, `共 ${total} 筆`),
      h('table', {}, h('thead', {}, h('tr', {}, [...(all ? ['公司'] : []), '單據日期', isPurchase ? '廠商' : '客戶', isPurchase ? '類型與單號' : '銷貨單號', '合計', '狀態'].map((t) => h('th', { class: t === '合計' ? 'num' : '' }, t)))),
        h('tbody', {}, rows.map((d) => h('tr', { class: 'click', onclick: () => { state.companyId = d.company_id; remember('ledger_company', d.company_id); location.hash = `#/doc/${kind}/${d.id}`; } },
          all ? h('td', {}, companyName(d.company_id)) : null,
          h('td', {}, d.doc_date ?? '（未填）'), h('td', {}, isPurchase ? nameOf('vendors', d.vendor_id) : nameOf('customers', d.customer_id)),
          h('td', {}, isPurchase ? `${DOC_TYPES[d.doc_type]} ${d.vendor_doc_no}` : d.sales_no), h('td', { class: 'num' }, money(d.total_amount)),
          h('td', {}, h('span', { class: `tag ${d.status === 'confirmed' ? 'ok' : 'warn'}` }, d.status === 'confirmed' ? '已入帳' : '草稿')))))));
  }
  const field = (label, el) => h('label', { class: 'field' }, label, el);
  const bar = h('div', { class: 'bar' },
    field('關鍵字（單號、品名、備註）', h('input', { oninput: (e) => { q.q = e.target.value; clearTimeout(bar.t); bar.t = setTimeout(load, 300); } })),
    field('公司', h('select', { onchange: (e) => { state.listCompany = e.target.value; load(); } }, h('option', { value: 'all', selected: state.listCompany === 'all' }, '全部公司'), state.me.companies.map((c) => h('option', { value: c.id, selected: c.id === state.listCompany }, c.name)))),
    field(isPurchase ? '廠商' : '客戶', picker(isPurchase ? 'vendors' : 'customers', { value: q.party, placeholder: '全部', onpick: (id) => { q.party = id ?? ''; load(); } })),
    field('狀態', h('select', { onchange: (e) => { q.status = e.target.value; load(); } }, h('option', { value: '' }, '全部'), h('option', { value: 'draft' }, '草稿'), h('option', { value: 'confirmed' }, '已入帳'))),
    field('日期（起）', h('input', { type: 'date', onchange: (e) => { q.from = e.target.value; load(); } })),
    field('日期（迄）', h('input', { type: 'date', onchange: (e) => { q.to = e.target.value; load(); } })),
    h('a', { class: 'btn primary', href: `#/doc/${kind}/new` }, `新增${title}單`));
  mount(shell(isPurchase ? 'purchases' : 'orders', h('h1', {}, title), bar, body));
  load();
}

// ---------- 判讀確認頁（單據編輯）----------
async function docView(kind, id, query) {
  const isPurchase = kind === 'purchase';
  let doc;
  if (id === 'new') {
    doc = { status: 'draft', doc_type: 'shipment', tax_mode: 'unknown', items: [], files: [], flags: '{}', vendor_id: '', customer_id: '', doc_date: null };
    const fileIds = (query.get('files') ?? '').split(',').filter(Boolean);
    doc.files = fileIds.map((fid) => ({ id: fid }));
  } else doc = await api('GET', `/api/c/${cid()}/${isPurchase ? 'purchases' : 'orders'}/${id}`);
  const readonly = doc.status === 'confirmed';
  const flags = JSON.parse(doc.flags || '{}');
  const items = doc.items.map((i) => ({ ...i, flagsObj: JSON.parse(i.flags || '{}') }));
  if (!items.length && !readonly) items.push({ line_type: 'product', raw_name: '', flagsObj: {} });
  const notice = h('div', {});
  const totalEl = h('strong', { class: 'num' }, '');
  const itemsBody = h('tbody', {});
  const form = { ...doc };

  const input = (opts) => {
    const { get, set, flagKey, flagStore, ...attrs } = opts;
    const el = h('input', { ...attrs, value: get() ?? '', disabled: readonly, class: [attrs.class, flagStore[flagKey] ? 'flag' : ''].filter(Boolean).join(' ') });
    el.addEventListener('input', () => { set(el.value); if (flagStore[flagKey]) { delete flagStore[flagKey]; el.classList.remove('flag'); } recalc(); });
    return el;
  };
  const headerField = (label, key, attrs = {}) => h('label', { class: 'field' }, label, input({ get: () => form[key], set: (v) => { form[key] = v; }, flagKey: key, flagStore: flags, ...attrs }));
  const headerSelect = (label, key, options) => {
    const el = h('select', { disabled: readonly, class: flags[key] ? 'flag' : '' }, options.map(([v, t]) => h('option', { value: v, selected: v === (form[key] ?? '') }, t)));
    el.addEventListener('change', () => { form[key] = el.value; delete flags[key]; el.classList.remove('flag'); });
    return h('label', { class: 'field' }, label, el);
  };

  const headerPicker = (label, key, kind) => {
    const el = picker(kind, { value: form[key], disabled: readonly, className: flags[key] ? 'flag' : '', onpick: (id) => { form[key] = id ?? ''; delete flags[key]; el.classList.remove('flag'); } });
    return h('label', { class: 'field' }, label, el);
  };

  function recalc() { totalEl.textContent = money(items.reduce((s, i) => s + (Number.isInteger(i.amount) ? i.amount : 0), 0)); }
  // 選填欄位依店家設定顯示（設定 → 品項欄位）；品名與金額一定顯示。隱藏欄位的標黃會一併清掉，避免看不到卻擋住入帳
  const colCfg = state.me.item_columns?.[kind] ?? {};
  const colShown = (key) => colCfg[key]?.show !== false;
  const colLabel = (key, fallback) => colCfg[key]?.label || fallback;
  const FLAG_OF = { unit_price: 'unit_price_x100' };
  for (const key of Object.keys(colCfg)) if (!colShown(key)) for (const it of items) delete it.flagsObj[FLAG_OF[key] ?? key];
  const optionalCols = isPurchase ? ['spec', 'cases', 'packs', 'unit', 'unit_price'] : ['spec', 'qty', 'unit', 'unit_price'];
  const optionalCells = (it) => ({
    spec: () => h('td', { class: 'w-spec' }, input({ get: () => it.spec, set: (v) => { it.spec = v; }, flagKey: 'spec', flagStore: it.flagsObj })),
    cases: () => h('td', { class: 'w-num' }, input({ get: () => it.cases, set: (v) => { it.cases = toInt(v); }, flagKey: 'cases', flagStore: it.flagsObj, inputmode: 'decimal', class: 'num' })),
    packs: () => h('td', { class: 'w-num' }, input({ get: () => it.packs, set: (v) => { it.packs = toInt(v); }, flagKey: 'packs', flagStore: it.flagsObj, inputmode: 'decimal', class: 'num' })),
    qty: () => h('td', { class: 'w-num' }, input({ get: () => it.qty, set: (v) => { it.qty = toInt(v); }, flagKey: 'qty', flagStore: it.flagsObj, inputmode: 'decimal', class: 'num' })),
    unit: () => h('td', { class: 'w-num' }, input({ get: () => it.unit, set: (v) => { it.unit = v; }, flagKey: 'unit', flagStore: it.flagsObj })),
    unit_price: () => h('td', { class: 'w-num' }, input({ get: () => yuan(it.unit_price_x100), set: (v) => { it.unit_price_x100 = toX100(v); }, flagKey: 'unit_price_x100', flagStore: it.flagsObj, inputmode: 'decimal', class: 'num' })),
  });
  function itemRow(it, index) {
    const cell = (cls, el) => h('td', { class: cls }, el);
    const partyId = () => (isPurchase ? form.vendor_id : form.customer_id);
    const productSel = picker('products', {
      value: it.product_id, disabled: readonly, className: 'w-name prod', placeholder: '打品名或品號搜尋',
      // 沒打字時先列建議與這家廠商（客戶）買賣過的商品；打字就全部搜尋，常用的排前面
      groups: (q) => {
        const used = usedSet(kind, partyId());
        const all = state.masters.products ?? [];
        if (q.trim()) return [{ rows: searchProducts(q, all, { boost: used }) }];
        const s = suggestFor(kind, partyId(), it);
        return [
          { title: '最可能的商品', rows: s.candidates.map((id) => byId('products', id)) },
          { title: isPurchase ? '這家廠商進過的商品' : '這位客戶買過的商品', rows: [...used].slice(0, 40).map((id) => byId('products', id)) },
        ];
      },
      onCreate: readonly ? null : () => createProductDialog({ name: it.raw_name, unit: it.unit }),
      createLabel: '新建商品',
      onpick: (id) => {
        it.product_id = id;
        if (id) {
          delete it.flagsObj.product_id;
          // 同一張單上相同寫法、還沒對應的行一起套用
          for (const other of items) if (other !== it && !other.product_id && other.line_type === 'product' && norm(other.raw_name) && norm(other.raw_name) === norm(it.raw_name)) { other.product_id = id; delete other.flagsObj.product_id; }
        } else it.flagsObj.product_id = true;
      },
      afterPick: () => { drawItems(); focusNextProduct(index); },
    });
    if (!readonly && it.line_type === 'product' && it.flagsObj.product_id) productSel.classList.add(it.product_id ? 'suggest' : 'flag');
    productSel.dataset.row = String(index);
    const lineSel = h('select', { disabled: readonly }, Object.entries(LINES).map(([v, t]) => h('option', { value: v, selected: v === it.line_type }, t)));
    lineSel.addEventListener('change', () => { it.line_type = lineSel.value; });
    const cells = optionalCells(it);
    return h('tr', {},
      cell('', lineSel),
      cell('w-name', input({ get: () => it.raw_name, set: (v) => { it.raw_name = v; }, flagKey: 'raw_name', flagStore: it.flagsObj })),
      cell('', productSel),
      ...optionalCols.filter(colShown).map((key) => cells[key]()),
      cell('w-num', input({ get: () => it.amount, set: (v) => { it.amount = toInt(v); }, flagKey: 'amount', flagStore: it.flagsObj, inputmode: 'decimal', class: 'num' })),
      cell('', readonly ? null : h('button', { class: 'btn small ghost', onclick: () => { items.splice(index, 1); drawItems(); } }, '刪除')));
  }
  // 商品對應狀況：確定、建議（帶入了最可能的商品，仍需確認）、未對應
  const matchInfo = h('div', { class: 'match-info' });
  function drawMatchInfo() {
    const rows = items.filter((i) => i.line_type === 'product');
    const pending = rows.filter((i) => i.flagsObj.product_id);
    const suggested = pending.filter((i) => i.product_id).length;
    const missing = pending.length - suggested;
    if (readonly || !rows.length) { matchInfo.replaceChildren(); return; }
    matchInfo.replaceChildren(...[
      h('span', { class: 'tag ok' }, `已對應 ${rows.length - pending.length}`),
      suggested ? h('span', { class: 'tag sug' }, `建議 ${suggested}（請確認）`) : null,
      missing ? h('span', { class: 'tag warn' }, `未對應 ${missing}`) : null,
      suggested ? h('button', { class: 'btn small', onclick: () => { for (const i of items) if (i.product_id) delete i.flagsObj.product_id; drawItems(); } }, '建議都正確，全部採用') : null,
      h('span', { class: 'muted' }, '確認入帳後，系統會記住單上寫法，下次自動帶入')].filter(Boolean));
  }
  function drawItems() { itemsBody.replaceChildren(...items.map(itemRow)); recalc(); drawMatchInfo(); }
  function focusNextProduct(from) {
    const inputs = [...itemsBody.querySelectorAll('input.prod')];
    const next = inputs.find((el) => Number(el.dataset.row) > from && (el.classList.contains('flag') || el.classList.contains('suggest')))
      ?? inputs.find((el) => el.classList.contains('flag') || el.classList.contains('suggest'));
    next?.focus();
  }
  // 草稿打開時，對還沒對應的行補上建議（之前判讀的單，或之後才學到的寫法）
  if (!readonly) {
    const partyId = isPurchase ? form.vendor_id : form.customer_id;
    for (const it of items) {
      if (it.line_type !== 'product' || it.product_id || !norm(it.raw_name)) continue;
      const s = suggestFor(kind, partyId, it);
      if (!s.id) continue;
      it.product_id = s.id;
      if (s.sure) delete it.flagsObj.product_id; else it.flagsObj.product_id = true;
    }
  }

  // 左側：原始照片
  const viewer = h('div', { class: 'viewer' });
  const stage = h('div', { class: 'stage' });
  const thumbs = h('div', { class: 'thumbs' });
  // 圖片可旋轉（手機拍的單常常是橫的）與放大；每張照片各自記住旋轉角度
  const view = { rot: 0, zoom: 1 };
  let currentImg = null;
  function layoutImg() {
    if (!currentImg) return;
    const { img, wrap } = currentImg;
    const W = stage.clientWidth * view.zoom;
    const r = (img.naturalHeight || 1) / (img.naturalWidth || 1);
    const turned = view.rot % 180 !== 0;
    const imgW = turned ? W / r : W;
    wrap.style.width = `${W}px`;
    wrap.style.height = `${turned ? imgW : W * r}px`;
    img.style.width = `${imgW}px`;
    img.style.transform = `translate(-50%, -50%) rotate(${view.rot}deg)`;
  }
  const tool = (label, title, fn) => h('button', { class: 'btn small', title, onclick: fn }, label);
  const toolbar = h('div', { class: 'vtools' },
    tool('↺ 左轉', '向左轉 90 度', () => { view.rot = (view.rot + 270) % 360; layoutImg(); }),
    tool('↻ 右轉', '向右轉 90 度', () => { view.rot = (view.rot + 90) % 360; layoutImg(); }),
    tool('＋ 放大', '放大', () => { view.zoom = Math.min(view.zoom * 1.4, 5); layoutImg(); }),
    tool('－ 縮小', '縮小', () => { view.zoom = Math.max(view.zoom / 1.4, 0.4); layoutImg(); }),
    tool('還原', '回到原本大小與方向', () => { view.rot = 0; view.zoom = 1; layoutImg(); }));
  async function showFile(file, button) {
    thumbs.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
    button?.classList.add('on');
    const { url, mime } = await api('GET', `/api/files/${file.id}/link`);
    if (mime === 'application/pdf') { currentImg = null; toolbar.classList.add('hidden'); stage.replaceChildren(h('iframe', { src: url, title: '原始單據' })); return; }
    toolbar.classList.remove('hidden');
    view.rot = 0; view.zoom = 1;
    const img = h('img', { src: url, alt: '原始單據' });
    const wrap = h('div', { class: 'imgwrap' }, img);
    currentImg = { img, wrap };
    img.addEventListener('load', layoutImg);
    stage.replaceChildren(wrap);
    layoutImg();
  }
  window.addEventListener('resize', layoutImg);
  if (doc.files.length) {
    doc.files.forEach((f, i) => { const b = h('button', { onclick: () => showFile(f, b) }, `第 ${i + 1} 頁`); thumbs.append(b); });
    showFile(doc.files[0], thumbs.firstChild).catch((e) => stage.replaceChildren(h('p', { class: 'muted', style: 'padding:12px' }, e.message)));
    viewer.append(toolbar, stage, thumbs);
  } else viewer.append(h('div', { class: 'stage' }, h('p', { class: 'muted', style: 'padding:16px' }, '這張單沒有附原始照片（手動輸入）。')));

  // 買方公司：AI 沒讀到或讀錯時可以在這裡改；改了之後整張草稿（含照片）一起搬過去
  const companySelect = () => {
    const el = h('select', { disabled: readonly }, state.me.companies.map((c) => h('option', { value: c.id, selected: c.id === cid() }, c.name)));
    el.addEventListener('change', async () => {
      try {
        await save();
        await api('POST', `${base}/${id}/company`, { company_id: el.value });
        state.companyId = el.value; remember('ledger_company', el.value);
        route();
      } catch (e) { el.value = cid(); showError(e); }
    });
    return h('label', { class: 'field' }, '買方公司', el);
  };
  const hdr = isPurchase
    ? [...(id !== 'new' && !readonly && state.me.companies.length > 1 ? [companySelect()] : []),
       headerPicker('廠商', 'vendor_id', 'vendors'),
       headerSelect('單據類型', 'doc_type', Object.entries(DOC_TYPES).filter(([v]) => v !== 'sales' || form.doc_type === 'sales')),
       headerField('廠商單號', 'vendor_doc_no'),
       headerField('單據日期', 'doc_date', { type: 'date' }),
       headerField('單上原始日期寫法', 'doc_date_raw', { placeholder: '例如 115/11/10' }),
       headerSelect('稅別', 'tax_mode', Object.entries(TAX))]
    : [...(id !== 'new' && !readonly && state.me.companies.length > 1 ? [companySelect()] : []),
       headerPicker('客戶', 'customer_id', 'customers'),
       headerField('銷貨單號', 'sales_no'), headerField('單據日期', 'doc_date', { type: 'date' }),
       headerField('業務', 'salesperson'), headerField('發票號碼（事後回填）', 'invoice_no')];

  function payload() {
    const clean = (it) => {
      const { flagsObj, id: _id, store_id: _s, purchase_id: _p, order_id: _o, position: _pos, ...rest } = it;
      return { ...rest, flags: flagsObj };
    };
    const body = { ...Object.fromEntries(['vendor_id', 'doc_type', 'vendor_doc_no', 'doc_date', 'doc_date_raw', 'tax_mode', 'customer_id', 'sales_no', 'salesperson', 'invoice_no', 'note'].filter((k) => form[k] !== undefined).map((k) => [k, form[k]])), flags, items: items.map(clean), file_ids: doc.files.map((f) => f.id) };
    if (!body.doc_date) body.doc_date = null;
    return body;
  }
  const base = `/api/c/${cid()}/${isPurchase ? 'purchases' : 'orders'}`;
  const showError = (e) => {
    const fields = e.data?.fields ? Object.entries(e.data.fields).map(([k, v]) => `${k}：${v}`).join('；') : '';
    notice.replaceChildren(h('div', { class: 'notice err' }, e.message + (fields ? `（${fields}）` : '')));
    if (e.data?.duplicates?.length) notice.append(h('div', { class: 'notice warn' }, `已有相同單號的單據（${e.data.duplicates.map((d) => d.doc_date ?? '無日期').join('、')}）。`,
      h('button', { class: 'btn small', style: 'margin-left:10px', onclick: () => finish(true) }, '確認不是重複，仍要入帳')));
  };
  async function save() {
    const body = payload();
    if (id === 'new') { const r = await api('POST', base, body); id = r.id; history.replaceState(null, '', `#/doc/${kind}/${id}`); } else await api('PUT', `${base}/${id}`, body);
    return id;
  }
  async function finish(acknowledge = false) {
    try { await save(); await api('POST', `${base}/${id}/confirm`, { acknowledge_duplicate: acknowledge }); state.hints = await api('GET', '/api/product-hints').catch(() => state.hints); location.hash = `#/${isPurchase ? 'purchases' : 'orders'}`; } catch (e) { showError(e); }
  }
  const anyFlag = () => Object.keys(flags).length || items.some((i) => Object.keys(i.flagsObj).length);
  const buttons = readonly
    ? [h('span', { class: 'tag ok' }, `已入帳 ${doc.confirmed_at?.slice(0, 16).replace('T', ' ')}（UTC）`), h('a', { class: 'btn', href: `#/${isPurchase ? 'purchases' : 'orders'}` }, '返回清單')]
    : [h('button', { class: 'btn', onclick: async () => { try { await save(); notice.replaceChildren(h('div', { class: 'notice' }, '草稿已儲存。')); } catch (e) { showError(e); } } }, '儲存草稿'),
       h('button', { class: 'btn', onclick: () => { for (const k of Object.keys(flags)) delete flags[k]; items.forEach((i) => { i.flagsObj = {}; }); document.querySelectorAll('.flag').forEach((el) => el.classList.remove('flag')); drawItems(); } }, '這些都沒錯'),
       h('button', { class: 'btn primary', onclick: () => { if (anyFlag()) notice.replaceChildren(h('div', { class: 'notice warn' }, '還有標黃的欄位，請修正，或按「這些都沒錯」。')); else finish(); } }, '確認入帳')];

  function render() {
    const head = ['類型', '品名（單上寫法）', '對應商品', ...optionalCols.filter(colShown).map((key) => colLabel(key, key)), '金額（元）', ''];
    const form2 = h('div', {},
      readonly ? h('div', { class: 'notice' }, '這張單已確認入帳，不能再修改。') : null,
      !readonly && (form.note ?? '').startsWith('【判讀提醒】') ? h('div', { class: 'notice warn' }, 'AI 讀完這張單據，請對照左邊照片檢查標黃的欄位。', h('br'), form.note) : null,
      h('div', { class: 'grid' }, ...hdr),
      h('h2', {}, '品項'),
      matchInfo,
      h('div', { style: 'overflow-x:auto' }, h('table', { class: 'items' }, h('thead', {}, h('tr', {}, head.map((t) => h('th', {}, t)))), itemsBody)),
      readonly ? null : h('p', {}, h('button', { class: 'btn small', onclick: () => { items.push({ line_type: 'product', raw_name: '', flagsObj: {} }); drawItems(); } }, '新增一行')),
      h('p', {}, '合計（元）：', totalEl, h('span', { class: 'muted' }, '　由程式加總，金額留空的行不計入')),
      h('label', { class: 'field' }, '備註', h('textarea', { rows: 2, disabled: readonly, oninput: (e) => { form.note = e.target.value; } }, form.note ?? '')),
      notice, h('div', { class: 'actions' }, ...buttons));
    mount(shell(isPurchase ? 'purchases' : 'orders', h('h1', {}, `${isPurchase ? '進貨單' : '訂單'}${id === 'new' ? '（新增）' : ''}`, h('span', { class: 'muted', style: 'font-size:14px;font-weight:400' }, `　${companyName(cid())}`)), h('div', { class: 'split' }, viewer, form2)));
    drawItems();
  }
  render();
}


// ---------- 客戶對帳單（應收）----------
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const slashDate = (d) => (d ? d.replaceAll('-', '/') : '');
const shiftMonth = (month, delta) => { const [y, m] = month.split('-').map(Number); const d = new Date(y, m - 1 + delta, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const billingText = (day) => (day ? `每月 ${day} 日` : '月底');

async function statementsView(monthParam) {
  if (!cid()) return mount(shell('statements', needCompany()));
  const month = /^\d{4}-\d{2}$/.test(monthParam ?? '') ? monthParam : (recall('ledger_stmt_month') ?? thisMonth());
  remember('ledger_stmt_month', month);
  mount(shell('statements', h('h1', {}, '客戶對帳單'), h('p', { class: 'muted' }, '載入中…')));
  const { rows } = await api('GET', `/api/c/${cid()}/statements?month=${month}`);
  const monthInput = h('input', { type: 'month', value: month, style: 'width:auto' });
  monthInput.addEventListener('change', () => { if (monthInput.value) location.hash = `#/statements?month=${monthInput.value}`; });
  const total = rows.reduce((t, r) => t + r.grand_unpaid, 0);
  mount(shell('statements', h('h1', {}, '客戶對帳單'),
    h('p', { class: 'muted' }, `${companyName(cid())}。每位請款客戶依自己的結帳日取區間（月底，或每月固定日），本月沒有交易但還有欠款的客戶也會列出。`),
    h('div', { class: 'bar' }, h('label', { class: 'field' }, '月份（結帳區間結束的月份）', monthInput), h('span', { class: 'muted' }, `共 ${rows.length} 位客戶，未收合計 ${money(total)}`)),
    h('div', { class: 'bar' }, h('label', { class: 'field' }, '找任一位客戶（設定結帳日、稅率、期初餘額；還沒有交易的客戶也能找到）',
      picker('customers', { placeholder: '輸入客戶名稱或代號', onpick: (id) => { if (id) location.hash = `#/statement/${id}?month=${month}`; } }))),
    rows.length ? h('table', {}, h('thead', {}, h('tr', {}, ['代號', '請款客戶', '結帳日', '區間', '本期筆數', '本期應收', '前期', '未收合計'].map((t, i) => h('th', { class: i >= 4 ? 'num' : '' }, t)))),
      h('tbody', {}, rows.map((r) => h('tr', { class: 'click', onclick: () => { location.hash = `#/statement/${r.customer_id}?month=${month}`; } },
        h('td', {}, r.code ?? ''), h('td', {}, r.name), h('td', {}, billingText(r.billing_day)), h('td', {}, `${slashDate(r.start)}～${slashDate(r.end)}`),
        h('td', { class: 'num' }, r.doc_count), h('td', { class: 'num' }, money(r.receivable)), h('td', { class: 'num' }, money(r.prev_balance)), h('td', { class: 'num' }, money(r.grand_unpaid)))))) : h('p', { class: 'muted' }, '這個月沒有需要對帳的客戶。確認入帳的訂單才會出現在這裡。')));
}

async function statementView(customerId, monthParam, flash) {
  if (!cid()) return mount(shell('statements', needCompany()));
  const month = /^\d{4}-\d{2}$/.test(monthParam ?? '') ? monthParam : thisMonth();
  mount(shell('statements', h('p', { class: 'muted' }, '載入中…')));
  const st = await api('GET', `/api/c/${cid()}/statement?customer_id=${customerId}&month=${month}`);
  const owner = state.me.user.role === 'owner';
  const msg = h('div', { class: 'no-print' });
  const say = (text, err) => msg.replaceChildren(h('div', { class: `notice ${err ? 'err' : ''}` }, text));
  const reload = (note) => statementView(customerId, month, note);
  if (flash) say(flash);
  const guard = (fn) => async () => { try { await fn(); } catch (e) { say(e.message + (e.data?.fields ? `（${Object.values(e.data.fields).join('、')}）` : ''), true); } };
  const today = new Date().toISOString().slice(0, 10);

  const doc = (r) => [
    h('tr', { class: 'doc-head' }, h('td', {}, slashDate(r.doc_date)), h('td', {}, r.sales_no), h('td', {}, r.salesperson), h('td', {}, r.invoice_no),
      h('td', { class: 'num' }, money(r.amount)), h('td', { class: 'num' }, money(r.tax)), h('td', { class: 'num' }, money(r.receivable)), h('td', { class: 'num' }, money(r.paid)), h('td', { class: 'num' }, money(r.unpaid))),
    h('tr', { class: 'doc-items' }, h('td', { colspan: 9 },
      h('table', { class: 'inner' }, h('thead', {}, h('tr', {}, ['品號／品名', '數量', '單位', '單價', '金額'].map((t, i) => h('th', { class: i ? 'num' : '' }, t)))),
        h('tbody', {}, r.items.map((it) => h('tr', {}, h('td', {}, it.sku ? `${it.sku}／${it.product_name ?? it.raw_name}` : it.raw_name), h('td', { class: 'num' }, it.qty ?? ''), h('td', { class: 'num' }, it.unit),
          h('td', { class: 'num' }, it.unit_price_x100 === null ? '' : (it.unit_price_x100 / 100).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 })), h('td', { class: 'num' }, money(it.amount)))))),
      [r.shop, r.note].filter(Boolean).length ? h('div', { class: 'doc-note' }, `備註：${[r.shop, r.note].filter(Boolean).join(' ')}`) : null)),
  ];

  const sheet = h('div', { class: 'statement' },
    h('h2', { class: 'st-company' }, st.company.name), h('h1', { class: 'st-title' }, '應收帳款對帳單'),
    h('p', { class: 'st-meta' }, `請款客戶：${st.customer.name}${st.customer.code ? `（${st.customer.code}）` : ''}　單據日期：${slashDate(st.start)}～${slashDate(st.end)}　製表：${st.prepared_by} ${slashDate(today)}`),
    h('table', { class: 'st-table' },
      h('thead', {}, h('tr', {}, ['單據日期', '來源單號', '業務', '發票號碼', '金額', '稅額', '應收金額', '已收金額', '未收金額'].map((t, i) => h('th', { class: i >= 4 ? 'num' : '' }, t)))),
      h('tbody', {},
        h('tr', { class: 'prev' }, h('td', { colspan: 8 }, `前期：${st.prev_paid_in_period ? `（本期已沖 ${money(st.prev_paid_in_period)}）` : ''}`), h('td', { class: 'num' }, money(st.prev_balance))),
        ...(st.rows.length ? st.rows.flatMap(doc) : [h('tr', {}, h('td', { colspan: 9, class: 'muted' }, '本期沒有已入帳的單據。'))]),
        h('tr', { class: 'sum' }, h('td', { colspan: 4 }, `總應收（未收－預收）：${money(st.grand_unpaid)}　預收金額：${money(st.prepaid)}　合計：`),
          h('td', { class: 'num' }, money(st.totals.amount)), h('td', { class: 'num' }, money(st.totals.tax)), h('td', { class: 'num' }, money(st.totals.receivable)), h('td', { class: 'num' }, money(st.totals.paid)), h('td', { class: 'num' }, money(st.grand_unpaid))))));

  // 右側：設定、期初餘額、收款（列印時不顯示）
  const dayInput = h('input', { type: 'number', min: 1, max: 28, value: st.customer.billing_day ?? '', placeholder: '空白＝月底', style: 'width:120px' });
  const rate = h('select', { style: 'width:auto' }, [0, 5].map((v) => h('option', { value: v, selected: v === st.customer.tax_rate_pct }, v === 0 ? '免稅／不加稅（0%）' : '5%')));
  const saveSettings = guard(async () => { await api('PUT', `/api/master/customers/${st.customer.id}`, { billing_day: dayInput.value === '' ? null : Number(dayInput.value), tax_rate_pct: Number(rate.value) }); await loadMasters(); await reload(); });
  const openDate = h('input', { type: 'date', value: st.opening?.as_of ?? '' }), openAmt = h('input', { type: 'number', value: st.opening?.amount ?? '', placeholder: '未收餘額' });
  const saveOpening = guard(async () => { await api('PUT', `/api/c/${cid()}/customer-opening`, { customer_id: st.customer.id, as_of: openDate.value, amount: Number(openAmt.value) }); await reload(); });
  const payDate = h('input', { type: 'date', value: today }), payAmt = h('input', { type: 'number', min: 1, placeholder: '金額' });
  const payMethod = h('select', { style: 'width:auto' }, ['匯款', '現金', '支票', '其他'].map((v) => h('option', { value: v }, v))), payNote = h('input', { placeholder: '備註（選填）' });
  const addPayment = guard(async () => { await api('POST', `/api/c/${cid()}/customer-payments`, { customer_id: st.customer.id, paid_on: payDate.value, amount: Number(payAmt.value), method: payMethod.value, note: payNote.value }); await reload(payDate.value > st.end ? '已登錄收款。收款日在這一期結束之後，會從下一期對帳單開始沖前期，這一期的數字不變。' : '已登錄收款。'); });
  const side = h('div', { class: 'no-print st-side' },
    h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, '收款登錄'), h('p', { class: 'muted' }, '收到的款依先進先出沖銷最早的欠款；沖完還有剩下的記為預收。'),
      h('div', { class: 'grid' }, h('label', { class: 'field' }, '收款日', payDate), h('label', { class: 'field' }, '金額', payAmt), h('label', { class: 'field' }, '方式', payMethod), h('label', { class: 'field' }, '備註', payNote)),
      h('p', {}, h('button', { class: 'btn primary', onclick: addPayment }, '登錄收款')),
      st.payments.length ? h('table', {}, h('thead', {}, h('tr', {}, ['日期', '金額', '方式', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, [...st.payments].reverse().slice(0, 10).map((p) => h('tr', {}, h('td', {}, slashDate(p.paid_on)), h('td', { class: 'num' }, money(p.amount)), h('td', {}, p.method ?? ''),
          h('td', {}, owner ? h('button', { class: 'btn small ghost', onclick: guard(async () => { if (confirm('確定刪除這筆收款？')) { await api('DELETE', `/api/c/${cid()}/customer-payments/${p.id}`); await reload(); } }) }, '刪除') : null))))) : null),
    owner ? h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, '這位客戶的設定'), h('div', { class: 'grid' }, h('label', { class: 'field' }, '結帳日（每月幾號截止）', dayInput), h('label', { class: 'field' }, '稅率', rate)),
      h('p', {}, h('button', { class: 'btn', onclick: saveSettings }, '儲存設定')),
      h('hr'), h('h3', {}, '期初未收餘額（前期）'), h('p', { class: 'muted' }, '剛從鼎新切過來時，填入這位客戶在切換日前還沒收的總額。'),
      h('div', { class: 'grid' }, h('label', { class: 'field' }, '截至日期', openDate), h('label', { class: 'field' }, '未收餘額', openAmt)),
      h('p', {}, h('button', { class: 'btn', onclick: saveOpening }, '儲存期初餘額'))) : null);

  mount(shell('statements',
    h('div', { class: 'bar no-print' }, h('a', { class: 'btn small', href: `#/statements?month=${month}` }, '回清單'),
      h('a', { class: 'btn small', href: `#/statement/${st.customer.id}?month=${shiftMonth(month, -1)}` }, '上個月'), h('strong', {}, month),
      h('a', { class: 'btn small', href: `#/statement/${st.customer.id}?month=${shiftMonth(month, 1)}` }, '下個月'),
      h('button', { class: 'btn primary', onclick: () => window.print() }, '列印／存成 PDF')),
    msg, h('div', { class: 'st-layout' }, sheet, side)));
}

// ---------- 設定 ----------
const SETTINGS = {
  companies: { label: '買方公司', cols: [['name', '名稱'], ['tax_id', '統編']], fields: [['name', '名稱'], ['tax_id', '統編（8 碼，選填）'], ['aliases', '單上的其他名稱（用頓號分隔，選填）', 'list']] },
  vendors: { label: '廠商', cols: [['legacy_code', '代號'], ['name', '名稱'], ['tax_id', '統編'], ['group_name', '分類'], ['phone', '電話']], fields: [['name', '名稱'], ['tax_id', '統編（8 碼，選填；填了 AI 判讀會更準）'], ['aliases', '單上的其他名稱（用頓號分隔，選填）', 'list'], ['category', '類別', 'category']] },
  products: { label: '商品', cols: [['sku', '品號'], ['name', '品名'], ['unit', '單位'], ['group_name', '分類'], ['pack_per_case', '每箱包數']], fields: [['sku', '品號'], ['name', '品名'], ['unit', '單位'], ['pack_per_case', '每箱包數', 'int']] },
  customers: { label: '客戶', cols: [['code', '代號'], ['name', '名稱'], ['customer_type', '類型'], ['bill_to_name', '請款客戶'], ['tax_id', '統編'], ['phone', '電話']], fields: [['code', '客戶代號'], ['name', '名稱'], ['aliases', '單上的其他名稱（用頓號分隔，選填）', 'list']] },
  aliases: { label: '品名對照', cols: [['vendor_id', '廠商', 'vendor'], ['raw_name', '單上寫法'], ['product_id', '對應商品', 'product']], fields: [['vendor_id', '廠商', 'vendor'], ['raw_name', '單上寫法'], ['product_id', '對應商品', 'product']] },
};
async function settingsView(tab = 'companies') {
  const cfg = SETTINGS[tab] ?? SETTINGS.companies;
  mount(shell('settings', h('h1', {}, '設定'), h('p', { class: 'muted' }, '載入中…')));
  const { rows } = await api('GET', `/api/master/${tab}`);
  const owner = state.me.user.role === 'owner';
  const msg = h('div', {});
  const draft = {};
  const display = (row, [key, , kind]) => (kind === 'vendor' ? nameOf('vendors', row[key]) : kind === 'product' ? nameOf('products', row[key]) : key === 'category' ? (CATEGORIES[row[key]] ?? '') : (row[key] ?? ''));
  const formInput = ([key, label, kind]) => {
    let el;
    if (kind === 'category') el = h('select', {}, h('option', { value: '' }, '請選擇'), Object.entries(CATEGORIES).map(([v, t]) => h('option', { value: v }, t)));
    else if (kind === 'vendor' || kind === 'product') return h('label', { class: 'field' }, label, picker(kind === 'vendor' ? 'vendors' : 'products', { onpick: (id) => { draft[key] = id ?? ''; } }));
    else el = h('input', {});
    const read = () => (kind === 'int' ? (el.value === '' ? null : Number(el.value)) : kind === 'list' ? el.value.split(/[、,，]/).map((x) => x.trim()).filter(Boolean) : el.value);
    el.addEventListener('input', () => { draft[key] = read(); });
    el.addEventListener('change', () => { draft[key] = read(); });
    return h('label', { class: 'field' }, label, el);
  };
  const SHOW_MAX = 200;
  const tbody = h('tbody', {});
  const countEl = h('span', { class: 'muted' });
  const drawRows = (text) => {
    const needle = text.trim().toLowerCase();
    const hit = needle ? rows.filter((r) => cfg.cols.some((c) => String(display(r, c)).toLowerCase().includes(needle))) : rows;
    tbody.replaceChildren(...hit.slice(0, SHOW_MAX).map((r) => h('tr', {}, ...cfg.cols.map((c) => h('td', {}, display(r, c))), h('td', {}, r.active === 0 ? h('span', { class: 'tag' }, '停用') : ''))));
    countEl.textContent = hit.length > SHOW_MAX ? `　共 ${hit.length} 筆，只顯示前 ${SHOW_MAX} 筆，請用搜尋縮小範圍` : `　共 ${hit.length} 筆`;
  };
  const searchInput = h('input', { placeholder: '搜尋名稱、代號…', style: 'max-width:280px' });
  searchInput.addEventListener('input', () => drawRows(searchInput.value));
  const searchBar = h('div', { class: 'bar' }, searchInput, countEl);
  drawRows('');
  const tabs = h('p', {}, Object.entries(SETTINGS).map(([k, v]) => h('a', { class: `btn small ${k === tab ? 'primary' : ''}`, href: `#/settings/${k}`, style: 'margin-right:6px' }, v.label)));
  const themeBox = owner ? h('div', { class: 'card', style: 'margin-top:24px;max-width:420px' }, h('h2', { style: 'margin-top:0' }, '主題色'),
    h('p', { class: 'muted' }, '只會改按鈕與點綴色，版面不變。'),
    (() => {
      const picker = h('input', { type: 'color', value: state.me.store.theme_color ?? '#3e5c76', style: 'width:64px;padding:2px' });
      const save = async (color) => { try { await api('PATCH', '/api/store/theme', { theme_color: color }); state.me.store.theme_color = color; applyTheme(color); msg.replaceChildren(h('div', { class: 'notice' }, color ? '已更新主題色。' : '已還原預設色。')); } catch (e) { msg.replaceChildren(h('div', { class: 'notice err' }, e.message)); } };
      return h('div', { class: 'bar', style: 'margin:0' }, picker, h('button', { class: 'btn', onclick: () => save(picker.value.toLowerCase()) }, '套用'), h('button', { class: 'btn ghost', onclick: () => save(null) }, '還原預設'));
    })()) : null;
  // 品項欄位：選填欄位要不要顯示、叫什麼名稱（品名與金額一定顯示）。只是畫面調整，已讀到的資料不會刪掉
  const columnsBox = owner ? (() => {
    const draftCols = JSON.parse(JSON.stringify(state.me.item_columns ?? {}));
    const KIND_TITLE = { purchase: '進貨單品項', order: '訂單品項' };
    const group = (kind) => h('div', { style: 'margin-bottom:12px' }, h('strong', {}, KIND_TITLE[kind]),
      ...Object.entries(draftCols[kind] ?? {}).map(([key, c]) => {
        const box = h('input', { type: 'checkbox', checked: c.show });
        box.addEventListener('change', () => { c.show = box.checked; });
        const name = h('input', { value: c.label, style: 'max-width:160px;margin-left:8px', maxlength: 10 });
        name.addEventListener('input', () => { c.label = name.value; });
        return h('label', { class: 'bar', style: 'margin:4px 0;align-items:center;flex-wrap:nowrap' }, box, '顯示', name);
      }));
    return h('div', { class: 'card', style: 'margin-top:24px;max-width:520px' }, h('h2', { style: 'margin-top:0' }, '品項欄位'),
      h('p', { class: 'muted' }, '不是每家廠商的單都有箱數、包數、規格這些，不需要的就取消勾選，畫面會更簡潔；欄位名稱也可以改成你們習慣的叫法。品名與金額一定會顯示。'),
      group('purchase'), group('order'),
      h('button', { class: 'btn primary', onclick: async () => {
        try { const r = await api('PUT', '/api/store/item-columns', draftCols); state.me.item_columns = r.item_columns; msg.replaceChildren(h('div', { class: 'notice' }, '已儲存。下次開單據就會照新的欄位顯示。')); } catch (e) { msg.replaceChildren(h('div', { class: 'notice err' }, e.message)); }
      } }, '儲存'));
  })() : null;
  mount(shell('settings', h('h1', {}, '設定'), tabs, msg,
    searchBar,
    h('table', {}, h('thead', {}, h('tr', {}, [...cfg.cols.map(([, t]) => h('th', {}, t)), h('th', {}, '狀態')])), tbody),
    owner ? h('div', { class: 'card', style: 'margin-top:16px' }, h('h2', { style: 'margin-top:0' }, `新增${cfg.label}`), h('div', { class: 'grid' }, ...cfg.fields.map(formInput)),
      h('p', {}, h('button', { class: 'btn primary', onclick: async () => {
        try { await api('POST', `/api/master/${tab}`, draft); if (tab === 'companies') { state.me = await api('GET', '/api/me'); pickCompany(); } await loadMasters(); route(); } catch (e) { msg.replaceChildren(h('div', { class: 'notice err' }, e.message + (e.data?.fields ? `（${Object.values(e.data.fields).join('、')}）` : ''))); }
      } }, '新增'))) : h('p', { class: 'muted' }, '只有負責人可以新增或修改設定。'),
    columnsBox, themeBox));
}

// ---------- 路由 ----------
async function route() {
  try {
    const [path, qs] = (location.hash.slice(1) || '/overview').split('?');
    const [, page, a, b] = path.split('/');
    const query = new URLSearchParams(qs ?? '');
    if (page === 'overview') return await overviewView();
    if (page === 'upload') return uploadView();
    if (page === 'statements') return await statementsView(query.get('month'));
    if (page === 'statement') return await statementView(a, query.get('month'));
    if (page === 'pending') return await pendingView();
    if (page === 'purchases') return await listView('purchase');
    if (page === 'orders') return await listView('order');
    if (page === 'doc') { if (!cid()) return mount(shell('upload', needCompany())); return await docView(a, b, query); }
    if (page === 'settings') return await settingsView(a);
    location.hash = '#/overview';
  } catch (e) { mount(shell('overview', h('div', { class: 'notice err' }, e.message))); }
}

async function start() {
  try { state.me = await api('GET', '/api/me'); } catch (e) { if (e.status === 401) return loginView(); throw e; }
  applyTheme(state.me.store.theme_color);
  pickCompany();
  await loadMasters();
  window.addEventListener('hashchange', route);
  route();
}
start().catch((e) => { $app.textContent = `載入失敗：${e.message}`; });
