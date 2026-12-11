-- 全店共用的品名對照：進貨單與訂單確認入帳時都會記下「單上寫法 → 商品」，
-- 下次不論哪家廠商或客戶，相同寫法都能自動對應（廠商專屬的對照仍在 vendor_item_aliases，優先採用）。
CREATE TABLE product_aliases (
  id         TEXT PRIMARY KEY,
  store_id   TEXT NOT NULL REFERENCES stores (id) ON DELETE CASCADE,
  raw_key    TEXT NOT NULL,
  raw_name   TEXT NOT NULL,
  product_id TEXT NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  uses       INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (store_id, raw_key)
);
