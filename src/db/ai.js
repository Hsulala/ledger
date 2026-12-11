import { norm } from '../../public/match.js';
// AI 用量查詢（本月已判讀份數）。自訂 SQL 只能放在 src/db。
export async function countRecognitions(s, since) {
  const row = await s.prepare('SELECT COUNT(*) AS n FROM ai_usage WHERE store_id = :store AND at >= ? AND purpose = ?', [since, 'recognize']).first();
  return Number(row?.n ?? 0);
}

// 判讀結果與用量一起寫入（一起成功或一起失敗）
export async function recordExtraction(s, { extraction, usage }) {
  await s.batch([s.insertStmt('ai_usage', usage).stmt, s.insertStmt('extractions', extraction).stmt]);
}

// 確認入帳後，把人工確認過的「單上寫法 → 商品」記下來，下次相同寫法自動對應。
// 進貨單：同時記在該廠商底下（廠商專屬、最優先）與全店對照；訂單：記在全店對照。
export async function learnAliases(s, vendorId, items) {
  const t = new Date().toISOString();
  const seen = new Set();
  const stmts = [];
  for (const it of items) {
    const raw = String(it.raw_name ?? '').trim();
    const key = norm(raw);
    if (it.line_type !== 'product' || !it.product_id || !key || seen.has(key)) continue;
    seen.add(key);
    if (vendorId) {
      stmts.push(s.prepare(
        `INSERT INTO vendor_item_aliases (id, store_id, vendor_id, raw_name, vendor_sku, product_id, created_at) VALUES (?, :store, ?, ?, ?, ?, ?)
         ON CONFLICT (store_id, vendor_id, raw_name) DO UPDATE SET product_id = excluded.product_id`,
        [crypto.randomUUID(), vendorId, raw, it.vendor_sku || null, it.product_id, t]));
    }
    stmts.push(s.prepare(
      `INSERT INTO product_aliases (id, store_id, raw_key, raw_name, product_id, uses, created_at, updated_at) VALUES (?, :store, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (store_id, raw_key) DO UPDATE SET product_id = excluded.product_id, raw_name = excluded.raw_name, updated_at = excluded.updated_at,
         uses = CASE WHEN product_aliases.product_id = excluded.product_id THEN product_aliases.uses + 1 ELSE 1 END`,
      [crypto.randomUUID(), key, raw.slice(0, 80), it.product_id, t, t]));
  }
  if (stmts.length) await s.batch(stmts);
}

// 確認頁需要的比對提示：人確認過的寫法、每家廠商與客戶買賣過哪些商品（只算已入帳的單據）
export async function productHints(s) {
  const [vendorAliases, storeAliases, vendorUsed, customerUsed] = await Promise.all([
    s.prepare('SELECT vendor_id, raw_name, product_id FROM vendor_item_aliases WHERE store_id = :store LIMIT 20000').all(),
    s.prepare('SELECT raw_name, product_id, uses FROM product_aliases WHERE store_id = :store ORDER BY uses DESC LIMIT 20000').all(),
    s.prepare(`SELECT p.vendor_id AS party_id, i.product_id, COUNT(*) AS n FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id
               WHERE i.store_id = :store AND p.status = 'confirmed' AND i.product_id IS NOT NULL GROUP BY p.vendor_id, i.product_id LIMIT 20000`).all(),
    s.prepare(`SELECT o.customer_id AS party_id, i.product_id, COUNT(*) AS n FROM order_items i JOIN orders o ON o.id = i.order_id
               WHERE i.store_id = :store AND o.status = 'confirmed' AND i.product_id IS NOT NULL GROUP BY o.customer_id, i.product_id LIMIT 20000`).all(),
  ]);
  const rows = (r) => r?.results ?? [];
  return { vendor_aliases: rows(vendorAliases), store_aliases: rows(storeAliases), vendor_used: rows(vendorUsed), customer_used: rows(customerUsed) };
}

// 單上的買方是另一家公司時，把這些待處理檔案改掛到那家公司（只動尚未建立單據的檔案）
export async function moveFilesToCompany(s, fileIds, companyId) {
  if (!fileIds.length) return;
  await s.prepare(
    `UPDATE source_files SET company_id = ? WHERE store_id = :store AND doc_id IS NULL AND id IN (${fileIds.map(() => '?').join(',')})`,
    [companyId, ...fileIds]).run();
}
