// 品項欄位設定：每家店可以決定「選填欄位」要不要顯示、要叫什麼名稱。
// 品名與金額一定顯示。隱藏只是畫面不顯示，已讀到的資料不會被刪掉。
export const ITEM_COLUMNS = {
  purchase: { spec: '規格', cases: '箱數', packs: '包數', unit: '單位', unit_price: '單價（元）' },
  order: { spec: '規格', qty: '數量', unit: '單位', unit_price: '單價（元）' },
};
const KEY = 'item_columns';

export const withDefaults = (saved = {}) => Object.fromEntries(Object.entries(ITEM_COLUMNS).map(([kind, cols]) => [kind,
  Object.fromEntries(Object.entries(cols).map(([key, label]) => [key, { show: saved?.[kind]?.[key]?.show !== false, label: String(saved?.[kind]?.[key]?.label || label).slice(0, 10) }]))]));

export async function loadItemColumns(db, storeId) {
  const raw = await db.system.getSetting(storeId, KEY);
  let saved = {};
  try { saved = raw ? JSON.parse(raw) : {}; } catch { /* 壞掉就用預設 */ }
  return withDefaults(saved);
}

export async function saveItemColumns(db, storeId, body) {
  const out = {};
  for (const [kind, cols] of Object.entries(ITEM_COLUMNS)) {
    out[kind] = {};
    for (const key of Object.keys(cols)) {
      const v = body?.[kind]?.[key] ?? {};
      const label = String(v.label ?? '').trim().slice(0, 10);
      out[kind][key] = { show: v.show !== false, label: label || cols[key] };
    }
  }
  await db.system.setSetting(storeId, KEY, JSON.stringify(out));
  return withDefaults(out);
}
