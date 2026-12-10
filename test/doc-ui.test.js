import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, createEnv, getDb, purchaseBody, seedStore } from './helpers/app.js';

const jpeg = (seed) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, seed, seed + 1, seed + 2]);
const form = (seed) => { const f = new FormData(); f.append('files', new File([jpeg(seed)], `p${seed}.jpg`, { type: 'image/jpeg' })); return f; };

const OUTPUT = { doc_kind: 'purchase_delivery', doc_title: '出貨單', vendor_name: '欣洲食品有限公司', buyer_name: null, buyer_tax_id: null, doc_no: 'A1', date_text: '115/10/01', tax_mode: 'excl',
  items: [{ name: '鳳爪', spec: '5斤裝', packs: 10, unit: '包', unit_price: 100, amount: 1000 }] };

async function setup() {
  const impl = async () => Response.json({ content: [{ type: 'tool_use', name: 'record_document', input: OUTPUT }], usage: { input_tokens: 1, output_tokens: 1 } });
  const env = createEnv({ ANTHROPIC_API_KEY: 'k', FETCH_IMPL: impl });
  const a = await seedStore(env, { id: 'alpha', name: '甲店' });
  await getDb(env).system.setModules('alpha', { documentRecognition: true });
  await a.scope.update('vendors', a.vendor, { name: '欣洲' });
  return { env, a, c1: a.companyIds['翔慧'], c2: a.companyIds['翔媁'] };
}

test('同一張照片先前傳在另一家公司：再傳會回既有檔案，判讀也找得到，並改掛到目前這家', async () => {
  const { env, a, c1, c2 } = await setup();
  const first = (await call(env, 'POST', `/api/c/${c2}/files`, { cookie: a.cookie, form: form(11) })).data.files[0];
  const again = (await call(env, 'POST', `/api/c/${c1}/files`, { cookie: a.cookie, form: form(11) })).data.files[0];
  assert.equal(again.duplicate, true);
  assert.equal(again.id, first.id);
  const res = await call(env, 'POST', `/api/c/${c1}/recognize`, { cookie: a.cookie, body: { file_ids: [again.id] } });
  assert.equal(res.data.status, 'draft');
  assert.equal(res.data.company_id, c1);
  const pending = await call(env, 'GET', `/api/c/${c1}/pending`, { cookie: a.cookie });
  assert.equal(pending.data.files.length, 0);
});

test('待確認的照片清單不分公司；規格會存起來', async () => {
  const { env, a, c1, c2 } = await setup();
  await call(env, 'POST', `/api/c/${c2}/files`, { cookie: a.cookie, form: form(21) });
  const pending = await call(env, 'GET', `/api/c/${c1}/pending`, { cookie: a.cookie });
  assert.equal(pending.data.files.length, 1);
  const file = pending.data.files[0];
  const res = await call(env, 'POST', `/api/c/${c1}/recognize`, { cookie: a.cookie, body: { file_ids: [file.id] } });
  const doc = (await call(env, 'GET', `/api/c/${c1}/purchases/${res.data.id}`, { cookie: a.cookie })).data;
  assert.equal(doc.items[0].spec, '5斤裝');
  doc.items[0].spec = '10斤裝';
  const put = await call(env, 'PUT', `/api/c/${c1}/purchases/${res.data.id}`, { cookie: a.cookie, body: { ...doc, flags: {}, items: doc.items.map((i) => ({ ...i, flags: {} })), file_ids: doc.files.map((f) => f.id) } });
  assert.equal(put.status, 200);
  assert.equal((await call(env, 'GET', `/api/c/${c1}/purchases/${res.data.id}`, { cookie: a.cookie })).data.items[0].spec, '10斤裝');
});

test('草稿可以改買方公司，照片跟著搬；已入帳的不能搬', async () => {
  const { env, a, c1, c2 } = await setup();
  const [f] = (await call(env, 'POST', `/api/c/${c1}/files`, { cookie: a.cookie, form: form(31) })).data.files;
  const res = await call(env, 'POST', `/api/c/${c1}/recognize`, { cookie: a.cookie, body: { file_ids: [f.id] } });
  const moved = await call(env, 'POST', `/api/c/${c1}/purchases/${res.data.id}/company`, { cookie: a.cookie, body: { company_id: c2 } });
  assert.equal(moved.status, 200);
  assert.equal(env.DB.raw.prepare('SELECT company_id FROM purchases WHERE id = ?').get(res.data.id).company_id, c2);
  assert.equal(env.DB.raw.prepare('SELECT company_id FROM source_files WHERE id = ?').get(f.id).company_id, c2);
  assert.equal((await call(env, 'GET', `/api/c/${c1}/purchases/${res.data.id}`, { cookie: a.cookie })).status, 404);
  assert.equal((await call(env, 'GET', `/api/c/${c2}/purchases/${res.data.id}`, { cookie: a.cookie })).status, 200);
  const bad = await call(env, 'POST', `/api/c/${c2}/purchases/${res.data.id}/company`, { cookie: a.cookie, body: { company_id: 'nope' } });
  assert.equal(bad.status, 400);
});

test('品項欄位設定：預設全顯示；負責人可隱藏與改名；名稱留空用預設；寫入後 /api/me 帶回', async () => {
  const { env, a } = await setup();
  const me = (await call(env, 'GET', '/api/me', { cookie: a.cookie })).data;
  assert.equal(me.item_columns.purchase.cases.show, true);
  assert.equal(me.item_columns.purchase.packs.label, '包數');
  const put = await call(env, 'PUT', '/api/store/item-columns', { cookie: a.cookie, body: { purchase: { cases: { show: false, label: '箱' }, packs: { show: true, label: '' } } } });
  assert.equal(put.status, 200);
  const again = (await call(env, 'GET', '/api/me', { cookie: a.cookie })).data.item_columns;
  assert.deepEqual(again.purchase.cases, { show: false, label: '箱' });
  assert.equal(again.purchase.packs.label, '包數');
  assert.equal(again.order.qty.show, true);
});
