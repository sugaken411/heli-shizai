# heli-shizai（ドクターヘリ 資機材管理アプリ）

⚠️ 公開リポジトリ（GitHub Pages）。パスワード・トークン・スプレッドシートID・返却キーなどの秘密情報はここに書かない。

## 構成
- 画面：`index.html`（ログイン・ホーム・点検・期限・貸出・履歴・管理）、`return.html`（返却受付。ログイン不要、QRコードのURLに入った返却キーが必要）。共通部品は `api.js`、サーバURLは `config.js`。
- サーバ：`Code.gs`（Google Apps Script Webアプリ。入口は doGet/doPost のみ）。初期データは `Seed.gs`（`seed/*.tsv` から生成）。
- データ：専用スプレッドシート1つ（ID は Script Properties の `SHEET_ID`）。`?action=setup` を1回開くと作成と初期データ投入を行う。
- 本体アプリ（sugaken411/dr-heli-app）とはサーバ・データ・ログインがすべて別。将来の統合に備え、列名や命名の規則は本体とそろえる。

## 守ること
- 列は1行目の見出し名で探す（固定の列番号は使わない）。
- 書き込みは `withLock`、文字は `safe()` で数式インジェクション対策。
- 通信断（電波切れ）は `isNetworkError` で判定し、端末に保存して静かに再送（`outboxPut` / `outboxFlush`）。内部エラーは画面に出す。
- GASへの通信は必ずタイムアウト付き（`callApi`）。
- 認証情報をAIが入力・使用しない。動作確認が要るときは利用者にログインしてもらう。
- `Code.gs` を直したら GAS へデプロイし、既存のデプロイを新バージョンで更新する（URLを変えない）。
