# 帳房（ledger）

進銷存對帳系統。Cloudflare Workers + D1 + R2。本階段為 L1：資料層與網頁基礎。

## 本機預覽（不需 Cloudflare 帳號）

    node --no-warnings scripts/dev-server.mjs
    # 店家端 http://localhost:8787/__dev/login
    # 後台 http://localhost:8787/admin.html （admin / admin-password-1）

## 測試

    npm test

## 部署前準備

1. 建立 D1 資料庫 `ledger`，把 database_id 填入 wrangler.jsonc。
2. 建立 R2 bucket `ledger-files`。
3. 設定 secrets（wrangler secret put）：SESSION_SECRET、ADMIN_PASSWORD（及選填 ADMIN_USERNAME）、LINE_LOGIN_CHANNEL_ID、LINE_LOGIN_CHANNEL_SECRET。
4. LINE Login channel 的 Callback URL 填 `https://<網址>/auth/line/callback`。
5. 部署由 Cloudflare Workers Builds 負責：推送到 main 即自動執行 `wrangler d1 migrations apply DB --remote && wrangler deploy`（在 Cloudflare 的建置設定中設定部署命令）。GitHub Actions 只跑測試。

注意：正式環境不可設定 DEV_LOGIN。

## 專屬網址（每位客戶一個網址）

同一個 Worker、同一個資料庫，每家店可綁自己的網址，資料仍以 store_id 隔離。新增客戶步驟：

1. Cloudflare：Workers 的 Custom Domains 新增網址（例如 mamie.kulalab.app），綁到 ledger。
2. 後台建立店家，在「專屬網址」填同一個主機名稱（小寫、不含 https://）。
3. LINE Login channel 的 Callback URL 加入 `https://<專屬網址>/auth/line/callback`；LIFF 的 Endpoint URL 也用專屬網址。
4. 後台建立負責人、取得綁定連結（連結會自動使用專屬網址）、匯入主檔、開啟需要的模組。

規則：專屬網址只服務該店，不提供後台（/admin.html、/api/admin/*）；有專屬網址的店不能從通用網址登入；後台只能從沒有設定專屬網址的通用網址進入。

## 規則

- 資料一律經 src/db 的範圍層存取（store_id、company_id 強制帶入），測試會掃描原始碼確認。
- 金額為整數元；單價以 x100 整數儲存。
- AI 只讀取與整理，金額比對與對帳由程式規則處理。

## 單據判讀（L2）

需要在 Cloudflare 設定 secret `ANTHROPIC_API_KEY`（選填 `AI_MODEL`，預設 claude-sonnet-5-5），並在後台為該店開啟「單據判讀」。每家店每月上限預設 300 份，可在後台調整。AI 只讀欄位，金額加總與比對由程式處理，讀完一律是草稿。

## 商品對應（確認頁）

- 商品欄可直接打字搜尋（品名、品號任一段，空白隔開多個關鍵字不分順序）；沒打字時先列「最可能的商品」與「這家廠商進過／這位客戶買過的商品」。
- AI 判讀與打開草稿時，程式（public/match.js，前後端共用）會找最可能的商品：人確認過的寫法、品號或品名完全相同才直接帶入；相似但不確定的帶入成「建議」（虛線黃框），仍要人確認。
- 確認入帳後，進貨單與訂單都會學到「單上寫法 → 商品」（product_aliases 全店共用；進貨單另記在該廠商底下，優先採用）。
- 遇到新商品可在確認頁直接新建（POST /api/products/quick，店員也可以），會先列出相似的既有商品避免重複。
