-- 品項規格（例如「5 斤裝」「1 箱 12 包」），單上有寫就填；沒有可留空
ALTER TABLE purchase_items ADD COLUMN spec TEXT NOT NULL DEFAULT '';
ALTER TABLE order_items ADD COLUMN spec TEXT NOT NULL DEFAULT '';
