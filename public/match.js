// 商品比對（前端與 Worker 共用，不依賴任何環境）。
// 只做「找出最可能的商品」：確定的才直接帶入，不確定的只當建議（畫面上仍標黃，由人確認）。

// 正規化：全形轉半形、去空白與標點、小寫。中文、英數字保留
export const norm = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');

// 雙字組（中文品名沒有空白分詞，用兩兩相鄰字比對最穩）
function bigrams(s) {
  if (s.length < 2) return s ? [s] : [];
  const out = [];
  for (let i = 0; i < s.length - 1; i += 1) out.push(s.slice(i, i + 2));
  return out;
}
function dice(a, b) {
  if (!a.length || !b.length) return 0;
  const counts = new Map();
  for (const g of a) counts.set(g, (counts.get(g) ?? 0) + 1);
  let hit = 0;
  for (const g of b) { const n = counts.get(g); if (n) { hit += 1; counts.set(g, n - 1); } }
  return (2 * hit) / (a.length + b.length);
}

// 每個商品的比對資料只算一次
const cache = new WeakMap();
function prep(p) {
  let c = cache.get(p);
  if (!c) {
    const name = norm(p.name), sku = norm(p.sku);
    c = { name, sku, grams: bigrams(name), hay: `${name} ${sku}` };
    cache.set(p, c);
  }
  return c;
}

// 單上寫法和一個商品有多像（0～1）
export function similarity(raw, product) {
  const r = norm(raw);
  if (!r) return 0;
  const p = prep(product);
  if (r === p.name || (p.sku && r === p.sku)) return 1;
  if (p.sku.length >= 4 && r.includes(p.sku)) return 0.95;
  let s = dice(bigrams(r), p.grams);
  const [short, long] = r.length <= p.name.length ? [r, p.name] : [p.name, r];
  if (short.length >= 2 && long.includes(short)) s = Math.max(s, 0.6 + 0.35 * (short.length / long.length));
  return s;
}

const active = (list) => list.filter((p) => p.active !== 0);

/**
 * 找單上一行對應的商品。
 * ctx: { products, vendorId, vendorAliases[{vendor_id, raw_name, product_id}], storeAliases[{raw_name, product_id}], used: Set(此廠商或客戶買賣過的商品 id), vendorSku }
 * 回傳 { id, sure, candidates }：sure=true 是確定（人確認過的寫法、品號或品名完全相同），可以不標黃；
 * sure=false 的 id 只是建議（仍需標黃讓人確認）；candidates 是前幾名候選商品 id。
 */
export function suggestProduct(raw, ctx) {
  const products = active(ctx.products ?? []);
  const byId = new Map(products.map((p) => [p.id, p]));
  const key = norm(raw);
  const none = { id: null, sure: false, candidates: [] };
  if (!key && !ctx.vendorSku) return none;

  const alias = (ctx.vendorAliases ?? []).find((a) => a.vendor_id === ctx.vendorId && norm(a.raw_name) === key && byId.has(a.product_id))
    ?? (ctx.storeAliases ?? []).find((a) => norm(a.raw_name) === key && byId.has(a.product_id));
  if (key && alias) return { id: alias.product_id, sure: true, candidates: [alias.product_id] };
  const sku = norm(ctx.vendorSku);
  if (sku) {
    const hit = products.filter((p) => prep(p).sku === sku);
    if (hit.length === 1) return { id: hit[0].id, sure: true, candidates: [hit[0].id] };
  }
  if (!key) return none;
  const exact = products.filter((p) => prep(p).name === key);
  if (exact.length === 1) return { id: exact[0].id, sure: true, candidates: [exact[0].id] };

  const used = ctx.used ?? new Set();
  const ranked = products
    .map((p) => ({ p, s: similarity(raw, p) + (used.has(p.id) ? 0.08 : 0) }))
    .filter((x) => x.s >= 0.35)
    .sort((a, b) => b.s - a.s)
    .slice(0, 5);
  const candidates = ranked.map((x) => x.p.id);
  const [top, second] = ranked;
  if (top && top.s >= 0.5 && (!second || top.s - second.s >= 0.04)) return { id: top.p.id, sure: false, candidates };
  return { id: null, sure: false, candidates };
}

/**
 * 搜尋框：輸入幾個關鍵字（空白隔開，順序不拘），品名或品號都可以。
 * boost：優先排在前面的商品 id（這家廠商進過的）。全部字都對不上時，改用相似度找最接近的幾筆（錯字、簡寫）。
 */
export function searchProducts(text, products, { boost = new Set(), limit = 50 } = {}) {
  const list = active(products);
  const tokens = String(text ?? '').split(/\s+/).map(norm).filter(Boolean);
  if (!tokens.length) return list.filter((p) => boost.has(p.id)).slice(0, limit);
  const rank = (p) => {
    const c = prep(p);
    let r = 0;
    if (c.sku && c.sku.startsWith(tokens[0])) r -= 3;
    if (c.name.startsWith(tokens[0])) r -= 2;
    if (boost.has(p.id)) r -= 2;
    return r + c.name.length / 100;
  };
  const hits = list.filter((p) => tokens.every((t) => prep(p).hay.includes(t))).sort((a, b) => rank(a) - rank(b));
  if (hits.length) return hits.slice(0, limit);
  return list.map((p) => ({ p, s: similarity(tokens.join(''), p) + (boost.has(p.id) ? 0.08 : 0) }))
    .filter((x) => x.s >= 0.3).sort((a, b) => b.s - a.s).slice(0, 20).map((x) => x.p);
}

// 一般主檔（廠商、客戶）的搜尋：名稱、代號、別名都比對
export function searchRows(text, rows, { fields = ['name'], limit = 50 } = {}) {
  const list = rows.filter((r) => r.active !== 0);
  const tokens = String(text ?? '').split(/\s+/).map(norm).filter(Boolean);
  if (!tokens.length) return list.slice(0, limit);
  const hay = (r) => fields.map((f) => (Array.isArray(r[f]) ? r[f].join(' ') : f === 'aliases' ? safeList(r[f]).join(' ') : r[f] ?? '')).map(norm).join(' ');
  return list.filter((r) => { const h = hay(r); return tokens.every((t) => h.includes(t)); })
    .sort((a, b) => (norm(a[fields[0]]).startsWith(tokens[0]) ? 0 : 1) - (norm(b[fields[0]]).startsWith(tokens[0]) ? 0 : 1))
    .slice(0, limit);
}
function safeList(text) { try { const v = JSON.parse(text ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } }
