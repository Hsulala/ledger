import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, createEnv, getDb, purchaseBody, seedStore } from './helpers/app.js';
import { norm, searchProducts, similarity, suggestProduct } from '../public/match.js';

const P = [
  { id: 'p1', name: '60支天絲兩用被組（雙人）', sku: '60SAC-EM-5-DY' },
  { id: 'p2', name: '60支天絲兩用被組（加大）', sku: '60SAC-EM-6-DY' },
  { id: 'p3', name: '40支天絲床包組（雙人）', sku: '40TS-BS-5-LM' },
  { id: 'p4', name: '麻辣鳳爪', sku: 'TR101' },
  { id: 'p5', name: '辣味滷鳳爪 5斤裝', sku: 'TR102' },
  { id: 'p6', name: '停用的商品', sku: 'X1', active: 0 },
];

test('正規化：全形、空白、括號、大小寫都不影響', () => {
  assert.equal(norm(' 60支天絲（雙人） '), norm('60支天絲(雙人)'));
  assert.equal(norm('ＴＲ１０１'), 'tr101');
});

test('人確認過的寫法、品號、品名完全相同：確定，不用再確認', () => {
  const ctx = { products: P, vendorId: 'v1', vendorAliases: [{ vendor_id: 'v1', raw_name: '天絲被雙', product_id: 'p1' }], storeAliases: [{ raw_name: '鳳爪大', product_id: 'p4' }] };
  assert.deepEqual(suggestProduct('天絲被雙', ctx).id, 'p1');
  assert.equal(suggestProduct('天絲被雙', ctx).sure, true);
  // 廠商專屬的寫法只對那家廠商有效
  assert.equal(suggestProduct('天絲被雙', { ...ctx, vendorId: 'v2' }).sure, false);
  // 全店對照（訂單學到的）任何廠商、客戶都適用
  assert.equal(suggestProduct('鳳爪 大', ctx).id, 'p4');
  assert.equal(suggestProduct('鳳爪 大', ctx).sure, true);
  assert.equal(suggestProduct('隨便寫', { ...ctx, vendorSku: '40ts-bs-5-lm' }).id, 'p3');
  assert.equal(suggestProduct('麻辣 鳳爪', ctx).sure, true);
});

test('手寫、簡寫：帶入最可能的商品當建議（仍需確認）', () => {
  const s = suggestProduct('天絲兩用被 加大', { products: P });
  assert.equal(s.id, 'p2');
  assert.equal(s.sure, false);
  assert.ok(s.candidates.includes('p1'));
  const s2 = suggestProduct('滷鳳爪5斤', { products: P });
  assert.equal(s2.id, 'p5');
  assert.equal(s2.sure, false);
});

test('相似的兩個分不出來時不猜，只給候選', () => {
  const s = suggestProduct('60支天絲兩用被組', { products: P });
  assert.equal(s.id, null);
  assert.deepEqual(s.candidates.slice(0, 2).sort(), ['p1', 'p2']);
  // 這家廠商進過其中一個，就以它為建議
  const used = suggestProduct('60支天絲兩用被組', { products: P, used: new Set(['p2']) });
  assert.equal(used.id, 'p2');
});

test('完全沒關係的寫法不亂配', () => {
  assert.equal(suggestProduct('運費', { products: P }).id, null);
  assert.ok(similarity('運費', P[0]) < 0.3);
});

test('搜尋：多個關鍵字不分順序、品號也能找；常進的排前面；停用的不出現', () => {
  assert.deepEqual(searchProducts('雙人 天絲', P).map((p) => p.id).sort(), ['p1', 'p3']);
  assert.equal(searchProducts('40ts', P)[0].id, 'p3');
  assert.equal(searchProducts('天絲', P, { boost: new Set(['p3']) })[0].id, 'p3');
  assert.equal(searchProducts('停用', P).length, 0);
  // 錯字：全部字對不上時改用相似度
  assert.equal(searchProducts('麻辣鳯爪', P)[0].id, 'p4');
});

// ---------- 後端 ----------
async function setup() {
  const env = createEnv();
  const a = await seedStore(env, { id: 'alpha', name: '甲店' });
  return { env, a, c1: a.companyIds['翔慧'] };
}

test('訂單確認入帳後也會學到品名對照（之前只有進貨單會學）', async () => {
  const { env, a, c1 } = await setup();
  const body = { customer_id: a.customer, sales_no: 'O-1', doc_date: '2026-11-10', items: [{ line_type: 'product', raw_name: '小辣 鳳爪', product_id: a.product, qty: 2, unit: '箱', unit_price_x100: 10000, amount: 200 }] };
  const made = await call(env, 'POST', `/api/c/${c1}/orders`, { cookie: a.cookie, body });
  assert.equal(made.status, 201);
  assert.equal((await call(env, 'POST', `/api/c/${c1}/orders/${made.data.id}/confirm`, { cookie: a.cookie, body: {} })).status, 200);
  const hints = (await call(env, 'GET', '/api/product-hints', { cookie: a.cookie })).data;
  assert.deepEqual(hints.store_aliases.map((x) => [x.raw_name, x.product_id]), [['小辣 鳳爪', a.product]]);
  assert.deepEqual(hints.customer_used.map((x) => [x.party_id, x.product_id]), [[a.customer, a.product]]);
});

test('進貨單確認：記在廠商底下與全店；同樣寫法再確認次數累加', async () => {
  const { env, a, c1 } = await setup();
  for (const no of ['S-1', 'S-2']) {
    const made = await call(env, 'POST', `/api/c/${c1}/purchases`, { cookie: a.cookie, body: purchaseBody(a, { vendor_doc_no: no }) });
    assert.equal((await call(env, 'POST', `/api/c/${c1}/purchases/${made.data.id}/confirm`, { cookie: a.cookie, body: {} })).status, 200);
  }
  const hints = (await call(env, 'GET', '/api/product-hints', { cookie: a.cookie })).data;
  assert.equal(hints.vendor_aliases.length, 1);
  assert.equal(hints.store_aliases[0].uses, 2);
  assert.equal(hints.vendor_used[0].n, 2);
});

test('比對提示不跨店', async () => {
  const env = createEnv();
  const a = await seedStore(env, { id: 'alpha', name: '甲店' });
  const b = await seedStore(env, { id: 'beta', name: '乙店' });
  const made = await call(env, 'POST', `/api/c/${a.companyIds['翔慧']}/purchases`, { cookie: a.cookie, body: purchaseBody(a) });
  await call(env, 'POST', `/api/c/${a.companyIds['翔慧']}/purchases/${made.data.id}/confirm`, { cookie: a.cookie, body: {} });
  const hints = (await call(env, 'GET', '/api/product-hints', { cookie: b.cookie })).data;
  assert.deepEqual([hints.vendor_aliases, hints.store_aliases, hints.vendor_used, hints.customer_used].map((x) => x.length), [0, 0, 0, 0]);
});

test('確認頁直接新建商品：店員也可以；品號重複會指出既有商品', async () => {
  const env = createEnv();
  const staff = await seedStore(env, { id: 'gamma', name: '丙店', role: 'staff' });
  const ok = await call(env, 'POST', '/api/products/quick', { cookie: staff.cookie, body: { name: '新款天絲枕', sku: 'NEW-1', unit: '個' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.row.name, '新款天絲枕');
  const dup = await call(env, 'POST', '/api/products/quick', { cookie: staff.cookie, body: { name: '另一個', sku: 'A1' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.existing.id, staff.product);
  assert.equal((await call(env, 'POST', '/api/products/quick', { cookie: staff.cookie, body: { name: '' } })).status, 400);
  assert.equal((await call(env, 'POST', '/api/products/quick', { body: { name: 'x' } })).status, 401);
});

test('主檔超過 500 筆時，判讀也比對得到後面的商品', async () => {
  const items = [{ name: '第 777 號商品', packs: 1, unit: '包', unit_price: 10, amount: 10 }];
  const impl = async () => Response.json({ content: [{ type: 'tool_use', name: 'record_document', input: { doc_kind: 'purchase_delivery', doc_title: '出貨單', vendor_name: 'alpha-廠商', doc_no: 'Z1', date_text: '115/10/01', tax_mode: 'excl', items } }], usage: { input_tokens: 1, output_tokens: 1 } });
  const env = createEnv({ ANTHROPIC_API_KEY: 'k', FETCH_IMPL: impl });
  const a = await seedStore(env, { id: 'alpha', name: '甲店' });
  await getDb(env).system.setModules('alpha', { documentRecognition: true });
  const t = new Date().toISOString();
  for (let i = 0; i < 800; i += 1) env.DB.raw.prepare('INSERT INTO products (id, store_id, sku, name, unit, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(`a${String(i).padStart(4, '0')}`, 'alpha', `S${i}`, `第 ${i} 號商品`, '包', t);
  const form = new FormData();
  form.append('files', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 9, 9, 9])], 'p.jpg', { type: 'image/jpeg' }));
  const c1 = a.companyIds['翔慧'];
  const [f] = (await call(env, 'POST', `/api/c/${c1}/files`, { cookie: a.cookie, form })).data.files;
  const res = await call(env, 'POST', `/api/c/${c1}/recognize`, { cookie: a.cookie, body: { file_ids: [f.id] } });
  assert.equal(res.data.status, 'draft');
  const doc = (await call(env, 'GET', `/api/c/${c1}/purchases/${res.data.id}`, { cookie: a.cookie })).data;
  assert.equal(doc.items[0].product_id, 'a0777');
  assert.deepEqual(JSON.parse(doc.items[0].flags), {});
});
