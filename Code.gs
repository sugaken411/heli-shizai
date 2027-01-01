// =====================================================================
// 資機材管理アプリ サーバ（Google Apps Script Webアプリ）
// ・入口は doGet / doPost の2つだけ（エンドポイントは分けない）
// ・データは1つのスプレッドシート。IDは Script Properties の SHEET_ID に保存
// ・列は必ず1行目の見出し名で探す（固定の列番号は使わない）
// ・秘密情報（署名鍵・返却受付キー）は Script Properties にだけ置く
// =====================================================================
const GAS_VERSION = "s1.13"; // s1.13(2027-01-01): 在庫セット（補充・取り出し・センターへ戻す・点検での照合）。ラベルは手書き / s1.12(2027-01-01): 権限に「資機材管理」（在庫の補充・取り出し・返却）を追加。staffById_ が stock（使えるか）を返す / s1.11(2027-01-01): エラーの自動報告（サーバの例外・画面の不具合・送信待ちの取りこぼしを「DB_エラー」に残し、同じエラーはまとめて管理者にメール） / s1.10(2026-12-31): 利用者を1つの名簿に統合（マスタ_職員 → マスタ_ユーザー。メールのない人は職員IDだけで載る） / s1.8(2026-12-23): 利用登録の承認制と自動の切り替え、在庫管理の登録（職員IDと氏名）、承認待ちの件数 / s1.6(2026-12-23): 職種に関係なく利用者ごとに足せる権限（役割は「一般」「管理者」）と職員ID（6桁）、利用者の保存は全行を確かめてから書く / s1.5(2026-12-23): 点検・補充の時間の記録（タイマー、中断、研究ID、測定期間、出動件数）。点検者ごとの所要時間は管理者だけが履歴で見られ、集計と匿名CSVは研究IDにする / s1.4(2026-12-16): 管理画面にリンク集・記録の確認と修正（操作ログ・期限更新・貸出）・返却キー変更 / s1.3(2026-12-14): 使用期限を品目ごとに複数登録（入庫で追加・使用で削除） / s1.2(2026-12-14): 利用申請と承認、品目・種別・利用者の一括保存（表で編集） / s1.1(2026-12-14): 点検種別・定期予定を管理画面から編集、記録方式（済チェック）追加 / s1.0(2026-12-11): 初版

// ---------- シート定義（見出しの並び）。新しい列は末尾に足す ----------
const SHEETS = {
  users:    { name: "マスタ_ユーザー",   head: ["メールアドレス", "氏名", "役割", "パスワードハッシュ", "パスワードソルト", "有効", "登録日", "職種", "研究ID", "職員ID", "追加権限"] },
  // s1.8 だけで使った名簿。残っている行は mergeStaff_ が「マスタ_ユーザー」へ移し、「有効」を「統合済」にする
  staff:    { name: "マスタ_職員",       head: ["職員ID", "氏名", "職種", "有効", "登録日"] },
  types:    { name: "マスタ_点検種別",   head: ["種別ID", "名称", "頻度", "並び順", "説明", "有効", "記録方式"] },
  items:    { name: "マスタ_品目",       head: ["品目ID", "種別ID", "区分", "品名", "補足", "定数", "点検方法", "期限管理", "使用期限", "期限更新日", "期限更新者", "並び順", "有効", "期限一覧"] },
  schedule: { name: "マスタ_定期予定",   head: ["予定名", "ルール", "説明", "有効"] },
  records:  { name: "DB_点検記録",       head: ["点検ID", "点検日", "種別ID", "種別名", "点検者", "開始時刻", "保存時刻", "所要秒", "総合判定", "異常件数", "異常項目", "期限切れ件数", "期限切れ見逃し件数", "期限間近件数", "備考", "詳細データ", "送信ID", "最終修正", "中断秒", "セット確認数", "セットずれ件数"] },
  expiry:   { name: "DB_期限更新",       head: ["日時", "品目ID", "種別ID", "品名", "旧期限", "新期限", "更新者", "理由"] },
  loans:    { name: "DB_貸出",           head: ["貸出ID", "区分", "物品", "番号", "相手先", "貸出日", "貸出者", "返却日", "返却受付者", "付属品確認", "返却経路", "備考", "登録日時"] },
  logs:     { name: "DB_操作ログ",       head: ["日時", "利用者", "操作", "内容"] },
  links:    { name: "マスタ_リンク",     head: ["リンクID", "名称", "URL", "分類", "説明", "並び順", "有効"] },
  timings:  { name: "DB_作業時間",       head: ["記録ID", "作業日", "研究ID", "測定期間", "方法", "区分", "種別ID", "種別名", "開始時刻", "終了時刻", "中断秒", "作業秒", "状態", "送信ID", "登録日時"] },
  dispatch: { name: "DB_出動件数",       head: ["日付", "出動件数", "更新日時"] },
  setKinds: { name: "マスタ_セット種別", head: ["セット種別ID", "名称", "棚の箱", "品目ID一覧", "棚の最低数", "目安月数", "知らせる月数", "戻す月数", "説明", "並び順", "有効"] },
  sets:     { name: "DB_セット",         head: ["セット番号", "セット種別ID", "名称", "期限", "場所", "品目ID", "組んだ人", "登録日時", "更新日時"] },
  moves:    { name: "DB_セット移動",     head: ["日時", "操作", "セット番号", "名称", "期限", "移動元", "移動先", "操作者", "端末の利用者", "理由", "実際の時刻", "状態", "送信ID"] },
  // s1.11：エラーの自動報告。パスワード・トークン・返却キー・職員IDは書かない（reqSummary_ で外す）
  errors:   { name: "DB_エラー",         head: ["日時", "エラー番号", "分類", "種類", "場所", "操作", "利用者", "エラー", "直す場所", "保存", "入力の要点", "直前の操作", "画面", "端末", "版", "メール", "詳細"] }
};
const RETURN_PARTS = ["バックボード本体", "ヘッドイモビ", "ベルト3本", "頸椎カラー"];
const TOKEN_DAYS = 30;
const TZ = "Asia/Tokyo";

// =====================================================================
// 共通ユーティリティ
// =====================================================================
function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function ok(data) { return jsonOut(Object.assign({ status: "success", gasVersion: GAS_VERSION }, data || {})); }
function ng(message, code) { return jsonOut({ status: "error", code: code || "error", message: message, gasVersion: GAS_VERSION }); }

function props() { return PropertiesService.getScriptProperties(); }

function getSs() {
  const id = props().getProperty("SHEET_ID");
  if (!id) throw new Error("初期設定がまだです（SHEET_IDなし）。管理者が初期設定を実行してください。");
  return SpreadsheetApp.openById(id);
}

// 見出し名→列番号の対応表を作る（見出しの完全一致）
function headerMap(headRow) {
  const m = {};
  headRow.forEach((h, i) => { m[String(h).trim()] = i; });
  return m;
}

// シートを全部読み、見出し名をキーにしたオブジェクトの配列で返す（_rowは実シートの行番号）
function readTable(key) {
  let sh = getSs().getSheetByName(SHEETS[key].name);
  if (!sh) {
    // 新しい版で増えたシートは、最初に使うときに作る（既存のシートは動かさない）
    sh = getSs().insertSheet(SHEETS[key].name);
    sh.getRange(1, 1, 1, SHEETS[key].head.length).setValues([SHEETS[key].head]).setFontWeight("bold");
    sh.setFrozenRows(1);
  }
  let values = sh.getDataRange().getValues();
  if (values.length === 0) return { sheet: sh, map: {}, rows: [] };
  // 新しい版で増えた列が無ければ、見出しを末尾に追加する（既存の列や値は動かさない）
  const missing = SHEETS[key].head.filter(h => values[0].map(x => String(x).trim()).indexOf(h) < 0);
  if (missing.length) {
    sh.getRange(1, values[0].length + 1, 1, missing.length).setValues([missing]).setFontWeight("bold");
    if (key === "types" && missing.indexOf("記録方式") >= 0) migrateTypeMode_(sh, values);
    values = sh.getDataRange().getValues();
  }
  const map = headerMap(values[0]);
  const rows = [];
  for (let r = 1; r < values.length; r++) {
    const o = { _row: r + 1 };
    Object.keys(map).forEach(h => { o[h] = values[r][map[h]]; });
    rows.push(o);
  }
  return { sheet: sh, map: map, rows: rows };
}

// s1.1：「記録方式」列を新しく作ったときの初期値。薬剤は紙の点検表で保管するため「済チェック」、他は「品目ごと」
function migrateTypeMode_(sh, oldValues) {
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(x => String(x).trim());
  const cId = head.indexOf("種別ID"), cMode = head.indexOf("記録方式");
  for (let r = 1; r < oldValues.length; r++) {
    sh.getRange(r + 1, cMode + 1).setValue(String(oldValues[r][cId]) === "drug" ? "済チェック" : "品目ごと");
  }
}

// 1行を見出し名で組み立てて末尾に追加
function appendByHeader(table, obj) {
  const width = Math.max.apply(null, Object.values(table.map)) + 1;
  const row = new Array(width).fill("");
  Object.keys(obj).forEach(k => { if (table.map[k] !== undefined) row[table.map[k]] = obj[k]; });
  table.sheet.appendRow(row);
}

// 既存行の指定列だけを書き換える
function updateByHeader(table, rowNumber, obj) {
  Object.keys(obj).forEach(k => {
    if (table.map[k] !== undefined) table.sheet.getRange(rowNumber, table.map[k] + 1).setValue(obj[k]);
  });
}

// 数式インジェクション対策：=,+,-,@ で始まる文字列は先頭に ' を付けて文字として保存する
function safe(v, maxLen) {
  if (v === null || v === undefined) return "";
  if (typeof v === "number" || typeof v === "boolean") return v;
  let s = String(v).slice(0, maxLen || 2000);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

function isYmd(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")); }
function toYmd(v) {
  if (!v) return "";
  if (v instanceof Date) return Utilities.formatDate(v, TZ, "yyyy-MM-dd");
  const s = String(v).trim().replace(/\//g, "-");
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  return m ? m[1] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[3]).slice(-2) : "";
}
function nowStr() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm:ss"); }
function todayYmd() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd"); }
function isOn(v) { return v === true || String(v).trim() === "○" || String(v).trim().toUpperCase() === "TRUE"; }

function withLock(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error("他の保存処理と重なりました。少し待ってからもう一度保存してください。");
  try { return fn(); } finally { lock.releaseLock(); }
}

function writeLog(user, op, detail) {
  try { appendByHeader(readTable("logs"), { "日時": nowStr(), "利用者": safe(user), "操作": safe(op), "内容": safe(detail, 500) }); } catch (e) { /* ログ失敗で本処理を止めない */ }
}

// =====================================================================
// エラーの自動報告（s1.11）
// ・想定外の例外（サーバ）と、画面で起きた不具合（report_client_error）を「DB_エラー」に1件1行で残す
// ・管理者へメールする。同じ種類のエラーは6時間に1通にまとめ、1日10通まで。
//   点検の異常のお知らせが送れなくならないよう、その日のメールの残りが少ないときは送らない
// ・入力の要点には、パスワード・トークン・返却キー・職員IDを入れない。配列や入れ子は件数と項目名だけ
// ・報告の処理が失敗しても、元の処理の結果は変えない（ここでは例外を外へ出さない）
// =====================================================================
const ERR_MAIL_EVERY_HOURS = 6;   // 同じ種類のエラーは、この時間に1通だけメールする
const ERR_MAIL_PER_DAY = 10;      // エラーのメールは1日にこの通数まで
const ERR_MAIL_KEEP_QUOTA = 30;   // その日のメール残数がこれより少ないときは送らない（点検の異常のお知らせ用に取っておく）
const ERR_CLIENT_PER_DAY = 200;   // 画面からの報告を記録するのは1日にこの件数まで（いたずら対策）
const TEST_ERROR_MESSAGE = "テスト：エラーの自動報告の確認です（管理画面のボタンから送りました）";
const SECRET_KEY_RE = /pass|token|secret|hash|salt|^k$|key|staff|職員|パスワード/i;
const WRITE_ACTION_RE = /^(save_|submit_|update_|return_|cancel_|rotate_|request_|bootstrap_admin$|qr_return$|change_password$)/;
const ACTION_NAMES = {
  login: "ログイン", bootstrap_admin: "最初の管理者の登録", request_access: "アプリの利用登録", request_staff: "在庫管理の登録", qr_return: "QRコードでの返却",
  return_check: "返却QRの確認", fetch_master: "点検の種類と品目の読み込み", submit_inspection: "点検の保存", fetch_records: "点検記録の読み込み",
  update_expiry: "使用期限の更新", fetch_loans: "貸出一覧の読み込み", save_loan: "貸出の登録", return_loan: "返却の登録", change_password: "パスワードの変更",
  fetch_timer: "タイマーの読み込み", submit_timing: "作業時間の保存", cancel_timing: "作業時間の取消", fetch_users: "利用者一覧の読み込み",
  save_users: "利用者の保存", save_user: "利用者の保存", save_staff: "在庫管理の利用者の保存", save_signup_settings: "登録の受け付け方の保存",
  save_items: "品目の保存", save_item: "品目の保存", save_types: "点検の種類の保存", save_type: "点検の種類の保存", save_schedules: "定期予定の保存",
  fetch_expiry_log: "期限更新記録の読み込み", get_return_key: "返却QRの表示", rotate_return_key: "返却キーの変更", fetch_admin_info: "管理画面の読み込み",
  save_links: "リンク集の保存", fetch_table: "記録の読み込み", save_loans: "貸出記録の修正", fetch_timings: "研究データの読み込み",
  fetch_history_detail: "履歴の詳細の読み込み", save_timing_settings: "測定期間の保存", save_dispatch: "出動件数の保存",
  save_error_settings: "エラーのメールの設定の保存", test_error_report: "エラーの自動報告のテスト"
};
function actionLabel_(a) { const s = String(a || ""); return s ? (ACTION_NAMES[s] ? ACTION_NAMES[s] + "（" + s + "）" : s) : "（不明）"; }

// 入力の要点。秘密になりうる項目は名前ごと外し、配列は件数、入れ子は項目名だけにする（中の値は出さない）
function reqSummary_(req) {
  if (!req || typeof req !== "object") return "";
  return Object.keys(req).filter(k => k !== "action" && !SECRET_KEY_RE.test(k)).slice(0, 20).map(k => {
    const v = req[k];
    if (v === null || v === undefined || v === "") return k + "=空";
    if (Array.isArray(v)) return k + "=[" + v.length + "件]";
    if (typeof v === "object") return k + "={" + Object.keys(v).filter(x => !SECRET_KEY_RE.test(x)).slice(0, 10).join(",") + "}";
    const s = String(v).replace(/\s+/g, " ");
    return k + "=" + (s.length > 40 ? s.slice(0, 40) + "…" : s);
  }).join(", ").slice(0, 600);
}

// スタックの中のURLを短くする（画面のファイル名だけ残し、ほかのURLは[URL]に）
function shortenUrls_(s) {
  return String(s || "").replace(/https?:\/\/[^\s)'"]*?\/([\w.-]+\.(?:html|js))(\?[^\s):]*)?/g, "$1").replace(/https?:\/\/[^\s)'"]+/g, "[URL]");
}

// 直す場所の手がかり：スタックのうち、このアプリのファイルの行を上から2つ（例 readTable（Code.gs 62行目） ← fetchLoans（Code.gs 900行目））
// ブラウザの拡張機能など、ほかのスクリプトの行は使わない
const APP_FILES_RE = /^(?:Code|Seed|index\.html|timer\.html|return\.html|stock\.html|api\.js|config\.js|sw\.js)$/;
function whereInCode_(stack) {
  const out = [];
  String(stack || "").split("\n").forEach(line => {
    if (out.length >= 2) return;
    const m = line.match(/(?:at\s+(?:async\s+)?([^\s(]+)\s+\()?(?:([^\s(@]*)@)?\(?(?:[^\s()@]*\/)?([\w.-]+):(\d+)(?::\d+)?\)?\s*$/);
    if (!m || !APP_FILES_RE.test(m[3])) return;
    const file = m[3] === "Code" || m[3] === "Seed" ? m[3] + ".gs" : m[3];
    const fn = String(m[1] || m[2] || "").replace(/^async\*/, "");
    out.push((fn && fn !== "<anonymous>" ? fn : "") + "（" + file + " " + m[4] + "行目）");
  });
  return out.join(" ← ");
}

// 分類。「混み合い」は同時の保存が重なっただけで、不具合とは限らないのでメールしない
function errCategory_(message) {
  const m = String(message || "");
  if (m === TEST_ERROR_MESSAGE) return "テスト";
  if (m.indexOf("他の保存処理と重なりました") >= 0) return "混み合い";
  if (m.indexOf("SHEET_ID") >= 0) return "初期設定";
  if (/too many times|quota|Service invoked|上限|Exceeded maximum execution time|時間を超え/i.test(m)) return "Googleの上限";
  return "不具合";
}

// 同じ種類かどうか：場所・操作・エラー文（数字は除く）・直す場所で見分ける
function errKind_(where, action, message, spot) {
  const base = [where, action, String(message).replace(/\d+/g, "#").slice(0, 200), spot].join("|");
  return bytesToHex(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, base, Utilities.Charset.UTF_8)).slice(0, 8);
}

// メールの送り先の設定（Script Properties の ERROR_SETTINGS）。to が空なら、有効な管理者全員
function errorSettings_() {
  let s = {};
  try { s = JSON.parse(props().getProperty("ERROR_SETTINGS") || "{}"); } catch (e) { s = {}; }
  return { off: s.off === true, to: Array.isArray(s.to) ? s.to.map(emailOf_).filter(x => x) : [] };
}
function activeAdmins_() {
  return readTable("users").rows.filter(r => String(r["役割"]).trim() === "管理者" && isOn(r["有効"]) && emailOf_(r["メールアドレス"]))
    .map(r => ({ email: emailOf_(r["メールアドレス"]), name: String(r["氏名"] || "") }));
}
function errorMailTo_() {
  const admins = activeAdmins_().map(a => a.email), to = errorSettings_().to.filter(x => admins.indexOf(x) >= 0);
  return to.length ? to : admins; // 選んだ人が全員停止・役割変更になっていたら、管理者全員に戻す
}
function errorMailInfo_() {
  const s = errorSettings_();
  let quota = "";
  try { quota = MailApp.getRemainingDailyQuota(); } catch (e) { quota = ""; }
  return { off: s.off, to: s.to, admins: activeAdmins_(), everyHours: ERR_MAIL_EVERY_HOURS, perDay: ERR_MAIL_PER_DAY, quota: quota };
}
function saveErrorSettings(req, admin) {
  const admins = activeAdmins_().map(a => a.email);
  const to = (Array.isArray(req.to) ? req.to : []).map(emailOf_).filter(x => admins.indexOf(x) >= 0);
  props().setProperty("ERROR_SETTINGS", JSON.stringify({ off: req.off === true, to: to }));
  writeLog(admin.email, "エラーのメールの設定", req.off === true ? "メールしない（記録だけ）" : (to.length ? to.length + "人に送る" : "管理者全員に送る"));
  return ok({ mail: errorMailInfo_() });
}

// 1日の数を数える（Script Properties。日付が変わったら0から）
function countToday_(name, add) {
  const key = "ERR_COUNT_" + name, d = todayYmd();
  let c = {};
  try { c = JSON.parse(props().getProperty(key) || "{}"); } catch (e) { c = {}; }
  if (c.d !== d) c = { d: d, n: 0 };
  if (add) { c.n++; props().setProperty(key, JSON.stringify(c)); }
  return c.n;
}

// メールを送るかどうか。送らない理由は「メール」列に残す
function errMailDecision_(kind, o, category) {
  if (o.noMail) return { send: false, label: "送らない（メールの送信そのものの失敗）" };
  if (category === "混み合い") return { send: false, label: "送らない（混み合い。一覧で回数を見る）" };
  if (errorSettings_().off) return { send: false, label: "送らない（設定で記録だけ）" };
  const cache = CacheService.getScriptCache(), ck = "errmail_" + kind;
  let st = {};
  try { st = JSON.parse(cache.get(ck) || "{}"); } catch (e) { st = {}; }
  const now = Date.now();
  if (category !== "テスト" && st.last && now - st.last < ERR_MAIL_EVERY_HOURS * 3600000) {
    st.held = (st.held || 0) + 1;
    cache.put(ck, JSON.stringify(st), 21600);
    return { send: false, label: "まとめた（同じエラーは" + ERR_MAIL_EVERY_HOURS + "時間に1通）" };
  }
  if (countToday_("MAIL", false) >= ERR_MAIL_PER_DAY) return { send: false, label: "控えた（エラーのメールは1日" + ERR_MAIL_PER_DAY + "通まで）" };
  let quota = 100;
  try { quota = MailApp.getRemainingDailyQuota(); } catch (e) { quota = 100; }
  if (quota < ERR_MAIL_KEEP_QUOTA) return { send: false, label: "控えた（点検の異常のお知らせ用に、その日のメールの残りを取っておく）" };
  return { send: true, held: st.last ? (st.held || 0) : 0, label: "送信", cacheKey: ck };
}

// 報告の本体。エラー番号を返す（記録できなかったときは空）
// o: { where:"サーバ"|"画面", action, user, userLabel, req, message, stack, saved, page, ua, version, trail, noMail }
function reportError_(o) {
  try {
    const message = String(o.message || "（内容なし）").slice(0, 500);
    const stack = shortenUrls_(String(o.stack || "")).slice(0, 3000);
    const spot = o.spot || whereInCode_(stack);
    const category = errCategory_(message);
    const kind = errKind_(o.where, o.action, message, spot);
    const id = "E" + Utilities.formatDate(new Date(), TZ, "MMdd-HHmmss") + "-" + Utilities.getUuid().slice(0, 4);
    const who = o.userLabel || (o.user ? o.user.name + "（ログイン中）" : "ログインしていない人");
    const saved = o.saved || (o.where === "サーバ" && WRITE_ACTION_RE.test(String(o.action || "")) ? "保存されていない可能性あり（書き込む操作の途中で止まった）" : "");
    const version = o.version || "サーバ " + GAS_VERSION;
    const summary = o.summary !== undefined ? o.summary : reqSummary_(o.req);
    const row = {
      "日時": nowStr(), "エラー番号": id, "分類": category, "種類": kind, "場所": safe(o.where), "操作": safe(actionLabel_(o.action), 100), "利用者": safe(who, 100),
      "エラー": safe(message, 500), "直す場所": safe(spot, 200), "保存": safe(saved, 100), "入力の要点": safe(summary, 600), "直前の操作": safe(o.trail || "", 300),
      "画面": safe(o.page || "", 100), "端末": safe(o.ua || "", 200), "版": safe(version, 60), "詳細": safe(stack, 3000)
    };
    const mail = errMailDecision_(kind, o, category);
    row["メール"] = mail.label;
    if (mail.send) {
      row["メール"] = sendErrorMail_(row, mail.held) ? "送信" : "送れなかった（メールの送信失敗）";
      if (row["メール"] === "送信") {
        countToday_("MAIL", true);
        CacheService.getScriptCache().put(mail.cacheKey, JSON.stringify({ last: Date.now(), held: 0 }), 21600);
      }
    }
    appendByHeader(readTable("errors"), row);
    return id;
  } catch (e) {
    // 記録もできないとき（初期設定前など）は、GASの実行ログにだけ残す
    try { console.error("エラーの報告に失敗: " + (e && e.message) + " / 元のエラー: " + (o && o.message)); } catch (x) { /* 何もしない */ }
    return "";
  }
}

// エラーのメール。1通で「誰が・何をしていて・何が起き・どこを直すか」がわかるようにする
function sendErrorMail_(row, held) {
  try {
    const to = errorMailTo_();
    if (!to.length) return false;
    const subject = "【資機材管理】" + (row["分類"] === "テスト" ? "エラー報告のテスト" : "エラー（" + row["分類"] + "）") + "：" + String(row["操作"]).replace(/（[a-z_ ]+）$/, "") + " " + row["エラー番号"];
    const L = [];
    L.push("資機材管理アプリでエラーが起きました。内容は次のとおりです。", "");
    L.push("いつ：" + row["日時"]);
    L.push("誰が：" + row["利用者"]);
    L.push("何をしていたか：" + row["操作"]);
    if (row["画面"]) L.push("画面：" + row["画面"]);
    L.push("どんなエラー：" + String(row["エラー"]).replace(/^'/, ""));
    if (row["保存"]) L.push("保存：" + row["保存"]);
    if (row["直す場所"]) L.push("直す場所の手がかり：" + row["直す場所"]);
    if (row["入力の要点"]) L.push("入力の要点：" + String(row["入力の要点"]).replace(/^'/, ""));
    if (row["直前の操作"]) L.push("直前の操作：" + row["直前の操作"]);
    if (row["端末"]) L.push("端末：" + row["端末"]);
    L.push("版：" + row["版"]);
    if (held) L.push("同じエラー：前のメールのあと、ほかに " + held + " 回起きています（同じエラーは" + ERR_MAIL_EVERY_HOURS + "時間に1通にまとめています）");
    L.push("エラー番号：" + row["エラー番号"] + "（種類 " + row["種類"] + "）", "");
    if (row["場所"] === "画面" && row["利用者"] === "ログインしていない人") L.push("※ログインしていない画面からの報告です。内容は送った端末が書いたもので、サーバでは確かめていません。", "");
    L.push("これまでのエラーは、アプリの「管理 → 記録の確認 → エラーの記録」で、回数の多い順に見られます。");
    L.push("直すときは、このメールの本文をそのまま Claude に貼ると、原因を探しやすくなります。", "");
    L.push("---- 開発用の詳しい情報 ----", String(row["詳細"] || "（なし）").replace(/^'/, ""));
    MailApp.sendEmail({ to: to.join(","), subject: subject, body: L.join("\n") });
    return true;
  } catch (e) {
    writeLog("system", "メール送信失敗", "エラーのお知らせ " + row["エラー番号"] + "：" + String(e));
    return false;
  }
}

// 画面からの報告（ログインなしでも受け付ける。返却受付の画面など）。記録は1日に上限まで
function reportClientError(req) {
  let user = null;
  try { user = currentUser(req.token); } catch (e) { user = null; }
  if (countToday_("CLIENT", false) >= ERR_CLIENT_PER_DAY) return ok({ saved: false });
  countToday_("CLIENT", true);
  const kind = String(req.kind || "画面の不具合").slice(0, 40);
  const page = String(req.page || "").split(/[?#]/)[0].replace(/[^\w.\-]/g, "").slice(0, 40) + (req.view ? " の「" + String(req.view).slice(0, 20) + "」" : "");
  const id = reportError_({
    where: "画面", action: String(req.op || kind).slice(0, 60), user: user, summary: req.detail ? shortenUrls_(String(req.detail)).slice(0, 300) : "",
    message: shortenUrls_(kind + "：" + String(req.message || "").slice(0, 400)), stack: String(req.stack || "").slice(0, 3000),
    page: page, ua: shortUa_(req.ua), version: "画面 " + String(req.appVersion || "?").slice(0, 20) + "・サーバ " + GAS_VERSION,
    trail: shortenUrls_(String(req.trail || "")).slice(0, 300)
  });
  return ok({ saved: !!id, id: id });
}

// 端末の名前を短く（例 iPhone iOS 17.2 Safari）
function shortUa_(ua) {
  const s = String(ua || "");
  if (!s) return "";
  const dev = /iPad/.test(s) ? "iPad" : /iPhone/.test(s) ? "iPhone" : /Android/.test(s) ? "Android" : /Macintosh/.test(s) ? "Mac" : /Windows/.test(s) ? "Windows" : "その他";
  const os = (s.match(/OS (\d+[_.]\d+)/) || [])[1];
  const br = /CriOS|Chrome\//.test(s) ? "Chrome" : /Edg\//.test(s) ? "Edge" : /Firefox|FxiOS/.test(s) ? "Firefox" : /Safari/.test(s) ? "Safari" : "";
  return [dev, os ? "iOS " + os.replace("_", ".") : "", br, /standalone/.test(s) ? "ホーム画面から" : ""].filter(x => x).join(" ");
}

// =====================================================================
// 認証（メール＋パスワード → HMAC署名トークン）
// =====================================================================
function bytesToHex(bytes) { return bytes.map(b => (b < 0 ? b + 256 : b).toString(16).padStart(2, "0")).join(""); }
function hashPassword(password, salt) {
  return bytesToHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(salt) + String(password)));
}
function getAuthSecret() {
  let s = props().getProperty("AUTH_SECRET");
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props().setProperty("AUTH_SECRET", s); }
  return s;
}
function signToken(payload) {
  const p = Utilities.base64EncodeWebSafe(JSON.stringify(payload), Utilities.Charset.UTF_8).replace(/=+$/, "");
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(p, getAuthSecret())).replace(/=+$/, "");
  return p + "." + sig;
}
function verifyToken(token) {
  if (!token || String(token).split(".").length !== 2) return null;
  const parts = String(token).split(".");
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[0], getAuthSecret())).replace(/=+$/, "");
  if (sig !== parts[1]) return null;
  try {
    const payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch (e) { return null; }
}

// トークンの本人がまだ名簿で有効かも確認する（退職者などを無効化できるように）
function currentUser(token) {
  const p = verifyToken(token);
  if (!p) return null;
  const u = readTable("users").rows.find(r => String(r["メールアドレス"]).trim().toLowerCase() === p.email);
  if (!u || !isOn(u["有効"])) return null;
  const isAdmin = String(u["役割"]).trim() === "管理者";
  return { email: p.email, name: String(u["氏名"] || p.email), isAdmin: isAdmin, perms: permsOf_(u, isAdmin) };
}

// ---------- 権限（s1.6） ----------
// 役割は「管理者」と「一般」。管理者は全部できる。一般の人には、職種に関係なく下の権限を1人ずつ足せる（シートの「追加権限」列に名前をカンマ区切りで保存）
const PERMS = { stock: "資機材管理", master: "点検内容の編集", records: "記録の確認", research: "研究データ", qr: "返却QR" };
// stock（資機材管理）は、在庫の操作で職員IDを入れた本人が使えるかどうか。端末にログインしている人ではなく、staffById_ の stock で見る
// 操作ごとに必要な権限。ここに無い管理操作（利用者・リンク集など）は管理者だけができる
const ACTION_PERM = {
  save_item: "master", save_items: "master", save_type: "master", save_types: "master", save_schedules: "master",
  fetch_table: "records", fetch_expiry_log: "records", save_loans: "records",
  fetch_timings: "research", save_timing_settings: "research", save_dispatch: "research",
  get_return_key: "qr", rotate_return_key: "qr",
  save_set_kinds: "master", save_stock_settings: "master"
};
function permsOf_(u, isAdmin) {
  if (isAdmin) return Object.keys(PERMS);
  if (!emailOf_(u["メールアドレス"])) return ["stock"]; // 在庫管理だけの人は、いつも在庫だけ使える。止めるときは状態を「停止」にする
  const names = String(u["追加権限"] || "").split(",").map(x => x.trim());
  return Object.keys(PERMS).filter(k => names.indexOf(PERMS[k]) >= 0);
}
// 一般の人は、前の版では「看護師」と保存されていた。古い画面も「看護師」で送ってくるので、管理者以外は「一般」と読む
function roleOf_(v) { return String(v || "").trim() === "管理者" ? "管理者" : "一般"; }
function canDo_(user, action) { return user.isAdmin || user.perms.indexOf(ACTION_PERM[action]) >= 0; }

// 職員ID（6桁）。先頭の0が消えないよう文字で保存し、数字に変わっていたら0を補って読む
function staffIdOf_(u) {
  const v = String(u["職員ID"] === undefined || u["職員ID"] === null ? "" : u["職員ID"]).trim();
  return /^\d{1,6}$/.test(v) ? v.padStart(6, "0") : "";
}
// 職員IDから人を引く（在庫管理で「誰がしたか」を残すとき用）。有効な人だけ。いなければ null
// stock：資機材管理を使ってよい人か。在庫の操作では、名前が見つかっても stock が false なら断る
function staffById_(id) {
  if (!validStaffId(id)) return null;
  const f = r => staffIdOf_(r) === String(id) && isOn(r["有効"]);
  const u = readTable("users").rows.find(f);
  return u ? { name: String(u["氏名"]), job: String(u["職種"] || ""), stock: permsOf_(u, roleOf_(u["役割"]) === "管理者").indexOf("stock") >= 0 } : null;
}
// 名簿の行の見分け方。メールがある人はメール、ない人（在庫管理だけの人）は職員ID
function emailOf_(v) { return String(v || "").trim().toLowerCase(); }
function userKey_(r) { const e = emailOf_(r["メールアドレス"]); return e ? "mail:" + e : "staff:" + staffIdOf_(r); }
function oldStaffRows_() {
  if (!getSs().getSheetByName(SHEETS.staff.name)) return [];
  return readTable("staff").rows.filter(r => String(r["有効"]).trim() !== "統合済" && staffIdOf_(r));
}
// 前の版の「マスタ_職員」に残る人を名簿へ移し、名簿を返す（withLock の中で呼ぶ）
function mergeStaff_() {
  const t = readTable("users"), old = oldStaffRows_();
  if (!old.length) return t;
  const st = readTable("staff"), have = t.rows.map(staffIdOf_);
  old.forEach(r => {
    const id = staffIdOf_(r);
    if (have.indexOf(id) < 0) {
      appendByHeader(t, { "氏名": safe(r["氏名"], 50), "役割": "一般", "職種": safe(r["職種"], 30), "有効": safe(r["有効"]), "登録日": toYmd(r["登録日"]), "職員ID": "'" + id });
      have.push(id);
    }
    updateByHeader(st, r._row, { "有効": "統合済" });
  });
  return readTable("users");
}
function validStaffId(v) { return /^\d{6}$/.test(String(v)); }

// =====================================================================
// 初期設定（1回だけ）：スプレッドシート作成・シート作成・初期データ投入
// =====================================================================
function setup() {
  const pr = props();
  let ss;
  const id = pr.getProperty("SHEET_ID");
  if (id) ss = SpreadsheetApp.openById(id);
  else {
    ss = SpreadsheetApp.create("資機材管理DB");
    pr.setProperty("SHEET_ID", ss.getId());
  }
  Object.keys(SHEETS).forEach(key => {
    if (key === "staff") return;
    const def = SHEETS[key];
    let sh = ss.getSheetByName(def.name);
    if (!sh) sh = ss.insertSheet(def.name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, def.head.length).setValues([def.head]).setFontWeight("bold");
      sh.setFrozenRows(1);
    }
  });
  const first = ss.getSheetByName("シート1") || ss.getSheetByName("Sheet1");
  if (first && ss.getSheets().length > 1) ss.deleteSheet(first);
  // 初期データは空のシートにだけ入れる（2回目以降は何もしない）
  const seed = [["types", SEED_TYPES], ["items", SEED_ITEMS], ["schedule", SEED_SCHEDULE]];
  seed.forEach(pair => {
    const sh = ss.getSheetByName(SHEETS[pair[0]].name);
    if (sh.getLastRow() === 1 && pair[1].length) {
      sh.getRange(2, 1, pair[1].length, pair[1][0].length).setNumberFormat("@").setValues(pair[1]);
    }
  });
  // 日付列は文字列(yyyy-MM-dd)で保存するため、品目の「使用期限」列を書式なしテキストに
  const itemSh = ss.getSheetByName(SHEETS.items.name);
  itemSh.getRange(1, SHEETS.items.head.indexOf("使用期限") + 1, itemSh.getMaxRows(), 1).setNumberFormat("@");
  if (!pr.getProperty("RETURN_KEY")) pr.setProperty("RETURN_KEY", Utilities.getUuid().replace(/-/g, ""));
  getAuthSecret();
  return ss.getUrl();
}

// =====================================================================
// GET：動作確認と初期設定
// =====================================================================
function doGet(e) {
  try {
    const action = e && e.parameter ? e.parameter.action : "";
    if (action === "setup") {
      if (props().getProperty("SHEET_ID")) return ok({ message: "初期設定は完了しています" });
      setup();
      return ok({ message: "初期設定を行いました" });
    }
    return ok({ message: "資機材管理API", ready: !!props().getProperty("SHEET_ID") });
  } catch (err) {
    const message = String(err && err.message || err);
    const id = reportError_({ where: "サーバ", action: "GET " + String(e && e.parameter && e.parameter.action || ""), message: message, stack: err && err.stack });
    return ng(message + (id ? "（エラー番号 " + id + "）" : ""));
  }
}

// =====================================================================
// POST：すべての操作の入口
// =====================================================================
function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return ng("送信データを読み取れませんでした", "bad_request");
  }
  let user = null, action = "";
  try {
    action = String(req.action || "");

    // ---- ログイン不要の操作 ----
    if (action === "bootstrap_status") return ok({ needsAdmin: readTable("users").rows.length === 0 });
    if (action === "bootstrap_admin") return bootstrapAdmin(req);
    if (action === "login") return login(req);
    if (action === "signup_info") return ok({ signup: signupSettings_() });
    if (action === "request_access") return requestAccess(req);
    if (action === "request_staff") return requestStaff(req);
    if (action === "return_check") return ok({ valid: checkReturnKey(req.k), parts: RETURN_PARTS });
    if (action === "qr_return") return qrReturn(req);
    if (action === "report_client_error") return reportClientError(req);

    // ---- ここから先はログイン必須 ----
    user = currentUser(req.token);
    if (!user) return ng("ログインの有効期限が切れました。もう一度ログインしてください。", "auth");

    switch (action) {
      case "fetch_master": return fetchMaster(user);
      case "submit_inspection": return submitInspection(req, user);
      case "fetch_records": return fetchRecords(req, user);
      case "update_expiry": return updateExpiry(req, user);
      case "fetch_loans": return fetchLoans();
      case "save_loan": return saveLoan(req, user);
      case "return_loan": return returnLoan(req, user);
      case "change_password": return changePassword(req, user);
      case "fetch_timer": return fetchTimer(user);
      case "submit_timing": return submitTiming(req, user);
      case "cancel_timing": return cancelTiming(req, user);
      case "stock_fetch": return ok({ stock: stockState_() });
      case "stock_staff": return stockStaff(req, user);
      case "stock_add": return stockAdd(req, user);
      case "stock_take": return stockTake(req, user);
      case "stock_out": return stockOut(req, user);
      case "stock_rush": return stockRush(req, user);
    }

    // ---- ここから先は管理者か、その権限を持つ人のみ ----
    if (!canDo_(user, action)) return ng("この操作の権限がありません。管理者に確認してください。", "forbidden");
    switch (action) {
      case "fetch_users": return fetchUsers(req);
      case "save_user": return saveUsers({ list: [req] }, user);
      case "save_users": return saveUsers(req, user);
      case "save_staff": return saveStaff(req, user);
      case "save_signup_settings": return saveSignupSettings(req, user);
      case "save_item": return saveItems({ list: [req.item || {}] }, user);
      case "save_items": return saveItems(req, user);
      case "save_type": return saveTypes({ list: [req.type || {}] }, user);
      case "save_types": return saveTypes(req, user);
      case "save_schedules": return saveSchedules(req, user);
      case "fetch_expiry_log": return ok({ rows: plainRows(readTable("expiry").rows) });
      case "get_return_key": return ok({ k: props().getProperty("RETURN_KEY") });
      case "rotate_return_key": return rotateReturnKey(user);
      case "fetch_admin_info": return fetchAdminInfo();
      case "save_links": return saveLinks(req, user);
      case "fetch_table": return fetchTable(req, user);
      case "save_loans": return saveLoans(req, user);
      case "fetch_timings": return fetchTimings(req);
      case "fetch_history_detail": return fetchHistoryDetail(req);
      case "save_timing_settings": return saveTimingSettings(req, user);
      case "save_dispatch": return saveDispatch(req, user);
      case "save_set_kinds": return saveSetKinds(req, user);
      case "save_stock_settings": return saveStockSettings(req, user);
      case "save_error_settings": return saveErrorSettings(req, user);
      case "test_error_report": throw new Error(TEST_ERROR_MESSAGE);
    }
    return ng("不明な操作です: " + action, "bad_request");
  } catch (err) {
    // 想定外の例外。誰が・何の操作で・どんなエラーかを「DB_エラー」に残し、管理者に知らせる
    const message = String(err && err.message || err);
    const id = reportError_({ where: "サーバ", action: action, user: user, req: req, message: message, stack: err && err.stack });
    return ng(message + (id ? "（エラー番号 " + id + "。管理者が記録を確認できます）" : ""));
  }
}

function plainRows(rows) {
  return rows.map(r => {
    const o = {};
    Object.keys(r).forEach(k => {
      if (k === "_row") return;
      o[k] = r[k] instanceof Date ? Utilities.formatDate(r[k], TZ, "yyyy-MM-dd HH:mm:ss") : r[k];
    });
    return o;
  });
}

// ---------------------------------------------------------------------
// 認証まわり
// ---------------------------------------------------------------------
function validPassword(p) { return typeof p === "string" && p.length >= 8 && p.length <= 100; }

function bootstrapAdmin(req) {
  return withLock(() => {
    const t = readTable("users");
    if (t.rows.length > 0) return ng("管理者は登録済みです", "forbidden");
    const email = String(req.email || "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) return ng("メールアドレスの形が正しくありません");
    if (!String(req.name || "").trim()) return ng("氏名を入力してください");
    if (!validPassword(req.password)) return ng("パスワードは8文字以上にしてください");
    const salt = Utilities.getUuid();
    appendByHeader(t, { "メールアドレス": safe(email), "氏名": safe(req.name, 50), "役割": "管理者",
      "パスワードハッシュ": hashPassword(req.password, salt), "パスワードソルト": salt, "有効": "○", "登録日": todayYmd() });
    writeLog(email, "初回管理者登録", "");
    return ok({});
  });
}

function login(req) {
  const email = String(req.email || "").trim().toLowerCase();
  if (!email) return ng("メールアドレスまたはパスワードが違います", "login");
  const u = readTable("users").rows.find(r => String(r["メールアドレス"]).trim().toLowerCase() === email);
  if (!u || hashPassword(String(req.password || ""), u["パスワードソルト"]) !== String(u["パスワードハッシュ"])) {
    return ng("メールアドレスまたはパスワードが違います", "login");
  }
  if (String(u["有効"]).trim() === "申請中") return ng("利用申請は受け付け済みです。管理者が承認するまでお待ちください。", "pending");
  if (!isOn(u["有効"])) return ng("このアカウントは停止されています。管理者に確認してください。", "login");
  const isAdmin = String(u["役割"]).trim() === "管理者";
  const token = signToken({ email: email, iat: Date.now(), exp: Date.now() + TOKEN_DAYS * 86400000 });
  writeLog(email, "ログイン", "");
  return ok({ token: token, name: String(u["氏名"] || email), isAdmin: isAdmin });
}

function changePassword(req, user) {
  if (!validPassword(req.newPassword)) return ng("新しいパスワードは8文字以上にしてください");
  return withLock(() => {
    const t = readTable("users");
    const u = t.rows.find(r => String(r["メールアドレス"]).trim().toLowerCase() === user.email);
    if (hashPassword(String(req.oldPassword || ""), u["パスワードソルト"]) !== String(u["パスワードハッシュ"])) return ng("今のパスワードが違います");
    const salt = Utilities.getUuid();
    updateByHeader(t, u._row, { "パスワードハッシュ": hashPassword(req.newPassword, salt), "パスワードソルト": salt });
    writeLog(user.email, "パスワード変更", "");
    return ok({});
  });
}

function userStatus(v) { return String(v).trim() === "申請中" ? "申請中" : isOn(v) ? "有効" : "停止"; }
function fetchUsers(req) {
  const t = oldStaffRows_().length ? withLock(mergeStaff_) : readTable("users");
  const all = t.rows.map(r => ({ key: userKey_(r), email: String(r["メールアドレス"]), name: String(r["氏名"]), role: roleOf_(r["役割"]), job: String(r["職種"] || ""),
    status: userStatus(r["有効"]), registered: toYmd(r["登録日"]), staffId: staffIdOf_(r), perms: permsOf_(r, false) }));
  // 画面1.9.0までは、メールのない人を別の一覧（staff）で受け取る
  const one = req.one === true;
  return ok({ rows: one ? all : all.filter(u => u.email), staff: one ? [] : all.filter(u => !u.email), permNames: PERMS, signup: signupSettings_() });
}

// ---------- 登録の受け付け方（s1.8） ----------
// appAuto：アプリの登録を承認なしで有効にする。staffAuto：在庫管理の登録も同じ。
// staffOpen：本物の職員IDを受け付ける（病院の番号を保存してよいと確認できるまで閉じておく）。どれも最初は false
const PRACTICE_STAFF_ID = "999999"; // 練習用。受付が閉じていても登録でき、何度でも登録し直せる
const SIGNUP_KEYS = ["appAuto", "staffOpen", "staffAuto"];
function signupSettings_() {
  let s = {};
  try { s = JSON.parse(props().getProperty("SIGNUP_SETTINGS") || "{}"); } catch (e) { s = {}; }
  const out = {};
  SIGNUP_KEYS.forEach(k => { out[k] = s[k] === true; });
  return out;
}
function saveSignupSettings(req, admin) {
  const x = req.settings || {}, out = {};
  SIGNUP_KEYS.forEach(k => { out[k] = x[k] === true; });
  return withLock(() => {
    props().setProperty("SIGNUP_SETTINGS", JSON.stringify(out));
    writeLog(admin.email, "登録の受け付け方", "アプリ:" + (out.appAuto ? "自動" : "承認") + "／在庫管理:" + (out.staffAuto ? "自動" : "承認") + "／職員ID:" + (out.staffOpen ? "受付中" : "練習用のみ"));
    return ok({ signup: out });
  });
}
// いたずらで名簿が埋まらないよう、承認待ちは同時に30件、1日の登録は50件まで
function signupFull_(rows) {
  const today = todayYmd();
  return rows.filter(r => String(r["有効"]).trim() === "申請中").length >= 30 || rows.filter(r => toYmd(r["登録日"]) === today).length >= 50;
}
function pendingCount_() {
  return readTable("users").rows.concat(oldStaffRows_()).filter(r => String(r["有効"]).trim() === "申請中").length;
}

// アプリの利用登録（ログイン不要）。承認制なら「申請中」で名簿に入り、管理者が承認すると使えるようになる
function requestAccess(req) {
  const email = String(req.email || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) return ng("メールアドレスの形が正しくありません");
  if (!String(req.name || "").trim()) return ng("氏名を入力してください");
  if (!validPassword(req.password)) return ng("パスワードは8文字以上にしてください");
  const staffId = String(req.staffId || "").trim(); // 任意。入れると在庫管理でも使える
  if (staffId && !validStaffId(staffId)) return ng("職員IDは6桁の数字で入れてください");
  return withLock(() => {
    const t = mergeStaff_();
    if (staffId && !signupSettings_().staffOpen) return ng("職員IDの受付はまだ始まっていません。空欄で登録してください。");
    if (staffId && t.rows.some(r => staffIdOf_(r) === staffId)) return ng("この職員IDは登録済みか、申請中です。管理者に確認してください。");
    if (t.rows.some(r => String(r["メールアドレス"]).trim().toLowerCase() === email)) return ng("このメールアドレスは登録済みか、申請中です。管理者に確認してください。");
    if (signupFull_(t.rows)) return ng("申請が混み合っています。管理者に直接連絡してください。");
    const auto = signupSettings_().appAuto;
    // 職員IDを入れた人は、資機材管理も使う人とみなす。どちらも承認なしになるのは、在庫管理の登録も「自動」のときだけ
    const stock = staffId && (!auto || signupSettings_().staffAuto);
    const salt = Utilities.getUuid();
    appendByHeader(t, { "メールアドレス": safe(email), "氏名": safe(req.name, 50), "役割": "一般", "職種": safe(req.job, 30),
      "パスワードハッシュ": hashPassword(req.password, salt), "パスワードソルト": salt, "有効": auto ? "○" : "申請中", "登録日": todayYmd(),
      "職員ID": staffId ? "'" + staffId : "", "追加権限": stock ? PERMS.stock : "" });
    writeLog(email, auto ? "利用登録（自動）" : "利用申請", String(req.name).slice(0, 50));
    notifyAdmins(auto ? "【資機材管理】新しい利用登録がありました" : "【資機材管理】利用申請が届きました",
      "氏名: " + String(req.name).slice(0, 50) + "\n職種: " + String(req.job || "").slice(0, 30) + "\nメール: " + email.slice(0, 200) + "\n\n" +
      (auto ? "自動で使えるようになっています。心当たりがない人は、アプリの「管理」→「利用者」で停止してください。" : "アプリの「管理」→「利用者」で承認してください。"));
    return ok({ auto: auto });
  });
}

// 在庫管理の登録（ログイン不要）。職員IDと氏名だけ。アプリへのログインはできない
function requestStaff(req) {
  const id = String(req.staffId || "").trim(), name = String(req.name || "").trim();
  if (!validStaffId(id)) return ng("職員IDは6桁の数字で入れてください");
  if (!name) return ng("氏名を入力してください");
  const practice = id === PRACTICE_STAFF_ID;
  return withLock(() => {
    const s = signupSettings_();
    if (!s.staffOpen && !practice) return ng("職員IDの受付はまだ始まっていません。練習用の番号（" + PRACTICE_STAFF_ID + "）だけ登録できます。");
    const t = mergeStaff_();
    const row = t.rows.find(r => staffIdOf_(r) === id);
    // 練習用の番号だけは、登録し直せる（アプリの利用者に付いているときを除く）
    if (row && (!practice || emailOf_(row["メールアドレス"]))) return ng("この職員IDは登録済みか、申請中です。管理者に確認してください。");
    if (!row && signupFull_(t.rows)) return ng("申請が混み合っています。管理者に直接連絡してください。");
    const data = { "職員ID": "'" + id, "役割": "一般", "氏名": safe(name, 50), "職種": safe(req.job, 30), "有効": s.staffAuto ? "○" : "申請中", "登録日": todayYmd() };
    if (row) updateByHeader(t, row._row, data); else appendByHeader(t, data);
    // 操作ログとメールには、職員IDの番号を書かない
    writeLog("在庫管理の登録", s.staffAuto ? "登録（自動）" : "申請", name.slice(0, 50) + (practice ? "（練習用）" : ""));
    if (!practice) notifyAdmins(s.staffAuto ? "【資機材管理】在庫管理に新しい登録がありました" : "【資機材管理】在庫管理の登録申請が届きました",
      "氏名: " + name.slice(0, 50) + "\n職種: " + String(req.job || "").slice(0, 30) + "\n\nアプリの「管理」→「利用者」で確認してください。");
    return ok({ auto: s.staffAuto });
  });
}

// 画面1.9.0までの「在庫管理の職員ID」の保存。同じ名簿に書く
function saveStaff(req, admin) {
  const list = Array.isArray(req.list) ? req.list : [];
  return saveUsers({ list: list.map(x => ({ key: x.isNew ? "" : "staff:" + String(x.staffId || "").trim(), isNew: !!x.isNew, staffId: x.staffId, name: x.name, job: x.job, status: x.status })) }, admin);
}

// 利用者の追加・変更をまとめて保存（表で編集した行を一度に送る）。パスワードを入れた行だけ再設定
// key：どの行か（userKey_）。古い画面は送ってこないので、そのときはメールで探す
// status：有効／停止／申請中（申請中の行を「有効」にすると承認）
// メールのない人（在庫管理だけの人）に、あとからメールとパスワードを足すと、アプリにもログインできるようになる
// staffId・perms は送られたときだけ変える。全行を確かめてから書くので、途中まで保存されることはない
function saveUsers(req, admin) {
  const list = Array.isArray(req.list) ? req.list : [];
  if (!list.length) return ng("保存する行がありません");
  return withLock(() => {
    const t = mergeStaff_();
    const plans = [], used = {};
    // 保存した後の名簿の姿。重なりと、管理者が残るかを確かめる
    const after = t.rows.map(r => ({ row: r._row, key: userKey_(r), id: staffIdOf_(r), on: isOn(r["有効"]), admin: roleOf_(r["役割"]) === "管理者", name: String(r["氏名"]) }));
    for (let k = 0; k < list.length; k++) {
      const x = list[k], n = (list.length > 1 ? (k + 1) + "行目：" : "");
      const typed = emailOf_(x.email);
      const u = x.isNew ? null : t.rows.find(r => userKey_(r) === (x.key ? String(x.key) : "mail:" + typed));
      if (x.key && !u) return ng(n + "利用者が見つかりません。画面を開き直してください");
      const oldMail = u ? emailOf_(u["メールアドレス"]) : "";
      const email = oldMail || typed; // 登録済みのメールは変えられない（記録の名前とつながっているため）
      if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) return ng(n + "メールアドレスの形が正しくありません");
      if (!String(x.name || "").trim()) return ng(n + "氏名を入力してください");
      if (x.password && !validPassword(x.password)) return ng(n + "パスワードは8文字以上にしてください");
      const staffId = x.staffId === undefined ? (u ? staffIdOf_(u) : "") : String(x.staffId).trim();
      if (staffId && !validStaffId(staffId)) return ng(n + "職員IDは6桁の数字で入れてください");
      if (!email && !staffId) return ng(n + "メールアドレスか職員IDの、どちらかを入れてください");
      if (!email && x.password) return ng(n + "パスワードを使うには、メールアドレスも入れてください");
      if (email && !oldMail && !x.password) return ng(n + "アプリにログインする人には初期パスワードが必要です");
      const role = roleOf_(x.role);
      if (!email && role === "管理者") return ng(n + "管理者にするには、メールアドレスとパスワードが必要です");
      // 旧形式（active: true/false）も受け付ける
      const status = x.status || (x.active === false ? "停止" : "有効");
      if (oldMail === admin.email && (role !== "管理者" || status !== "有効")) return ng(n + "自分自身の管理者権限は外せません");
      const data = { "氏名": safe(x.name, 50), "役割": role, "有効": status === "有効" ? "○" : status === "申請中" ? "申請中" : "" };
      if (email && !oldMail) data["メールアドレス"] = safe(email);
      if (x.job !== undefined) data["職種"] = safe(x.job, 30);
      if (x.staffId !== undefined) data["職員ID"] = staffId ? "'" + staffId : "";
      if (!email) data["追加権限"] = "";
      else if (Array.isArray(x.perms)) data["追加権限"] = Object.keys(PERMS).filter(p => x.perms.indexOf(p) >= 0).map(p => PERMS[p]).join(",");
      else if (u && !oldMail) data["追加権限"] = PERMS.stock; // 在庫だけの人にメールを足しても、在庫は使えるまま
      if (x.password) {
        const salt = Utilities.getUuid();
        data["パスワードハッシュ"] = hashPassword(x.password, salt);
        data["パスワードソルト"] = salt;
      }
      const mark = u ? u._row : "new" + k;
      if (used[mark]) return ng(n + "同じ人の行が2つあります");
      used[mark] = true;
      const next = { row: mark, key: email ? "mail:" + email : "staff:" + staffId, id: staffId, on: status === "有効", admin: role === "管理者", name: String(x.name), n: n };
      if (u) after[after.findIndex(a => a.row === u._row)] = next; else after.push(next);
      // 操作ログには、変わったことだけを書く（職員IDの番号そのものは書かない）
      const notes = [status];
      if (!u || roleOf_(u["役割"]) !== role) notes.push("役割:" + role);
      if (email && data["追加権限"] !== undefined && data["追加権限"] !== String(u ? u["追加権限"] : "")) notes.push("追加権限:" + (data["追加権限"] || "なし"));
      if (staffId !== (u ? staffIdOf_(u) : "")) notes.push("職員IDを変更");
      if (u && data["メールアドレス"]) notes.push("アプリのログインを追加");
      if (x.password) notes.push("パスワードを設定");
      plans.push({ row: u ? u._row : 0, data: data, label: email || String(x.name).slice(0, 50) + "（在庫管理のみ）", note: notes.join("／") });
    }
    // 管理者どうしが同時に外し合っても、必ず1人は残す
    if (!after.some(a => a.on && a.admin)) return ng("管理者が1人もいなくなるため保存できません");
    const byKey = {}, byId = {};
    for (let i = 0; i < after.length; i++) {
      const a = after[i], sameKey = byKey[a.key], sameId = a.on && a.id ? byId[a.id] : null;
      if (sameKey && (a.n !== undefined || sameKey.n !== undefined)) return ng((a.n || sameKey.n || "") + (a.key.indexOf("mail:") === 0 ? "このメールアドレスは登録済みです" : "この職員IDは登録済みです") + "（" + sameKey.name + "さん）");
      byKey[a.key] = a;
      // 有効な人どうしで職員IDが同じだと、誰の操作か分からなくなる
      if (sameId && (a.n !== undefined || sameId.n !== undefined)) return ng((a.n || sameId.n || "") + "同じ職員IDの人がすでにいます（" + sameId.name + "さんと" + a.name + "さん）。同じ人なら、片方の状態を「停止」にしてください");
      if (a.on && a.id) byId[a.id] = a;
    }
    plans.forEach(p => {
      if (p.row) updateByHeader(t, p.row, p.data);
      else appendByHeader(t, Object.assign({ "登録日": todayYmd() }, p.data));
      writeLog(admin.email, "利用者保存", p.label + " " + p.note);
    });
    return ok({ saved: plans.length });
  });
}

// ---------------------------------------------------------------------
// マスタ（点検種別・品目・定期予定）をまとめて返す
// ---------------------------------------------------------------------
function fetchMaster(user) {
  // 種別と定期予定は「使わない」ものも返す（管理画面で再開できるように）。画面側で active を見て絞る
  const types = readTable("types").rows.map(r => ({
    id: String(r["種別ID"]), name: String(r["名称"]), freq: String(r["頻度"]), order: Number(r["並び順"]) || 0, desc: String(r["説明"] || ""),
    mode: String(r["記録方式"] || "品目ごと") === "済チェック" ? "済チェック" : "品目ごと", active: isOn(r["有効"])
  })).sort((a, b) => a.order - b.order);
  const items = readTable("items").rows.map(r => ({
    id: String(r["品目ID"]), typeId: String(r["種別ID"]), section: String(r["区分"] || ""), name: String(r["品名"]),
    note: String(r["補足"] || ""), qty: r["定数"] === "" ? "" : Number(r["定数"]), method: String(r["点検方法"] || "確認"),
    hasExpiry: isOn(r["期限管理"]), expiry: toYmd(r["使用期限"]), expiries: expiryListOf_(r), expiryBy: String(r["期限更新者"] || ""),
    order: Number(r["並び順"]) || 0, active: isOn(r["有効"])
  })).sort((a, b) => a.order - b.order);
  const schedule = readTable("schedule").rows.map(r => ({
    name: String(r["予定名"]), rule: String(r["ルール"]), desc: String(r["説明"] || ""), active: isOn(r["有効"])
  }));
  // 在庫セットの読み込みに失敗しても、点検は使えるようにする
  let stock = null;
  try { stock = stockState_(); } catch (e) { writeLog("system", "在庫セットの読み込み失敗", String(e && e.message || e)); }
  // 承認待ちの件数は管理者にだけ返す
  return ok({ pending: user.isAdmin ? pendingCount_() : 0, types: types, items: items, schedule: schedule, user: user, returnParts: RETURN_PARTS, timing: timingSettings_(), stock: stock });
}

// 管理者：品目の追加・変更をまとめて保存（品目IDがあれば更新、なければ新規）
function saveItems(req, admin) {
  const list = Array.isArray(req.list) ? req.list : [];
  if (!list.length) return ng("保存する行がありません");
  for (let k = 0; k < list.length; k++) {
    const it = list[k], n = (list.length > 1 ? (k + 1) + "行目：" : "");
    if (!String(it.typeId || "").trim() || !String(it.name || "").trim()) return ng(n + "種別と品名は必須です");
    const qty = it.qty === "" || it.qty === null || it.qty === undefined ? "" : Number(it.qty);
    if (qty !== "" && (!isFinite(qty) || qty < 0)) return ng(n + "定数は0以上の数字で入力してください（「数枚」などは補足へ）");
  }
  return withLock(() => {
    const t = readTable("items");
    list.forEach(it => {
      const qty = it.qty === "" || it.qty === null || it.qty === undefined ? "" : Number(it.qty);
      const data = { "種別ID": safe(it.typeId, 30), "区分": safe(it.section, 100), "品名": safe(it.name, 200), "補足": safe(it.note, 300),
        "定数": qty, "点検方法": ["数", "確認", "番号", "枚数"].indexOf(it.method) >= 0 ? it.method : "確認",
        "期限管理": it.hasExpiry ? "○" : "", "並び順": Number(it.order) || 0, "有効": it.active === false ? "" : "○" };
      const row = it.id ? t.rows.find(r => String(r["品目ID"]) === String(it.id)) : null;
      if (row) {
        updateByHeader(t, row._row, data);
      } else {
        const sameType = t.rows.filter(r => String(r["種別ID"]) === String(it.typeId)).length;
        data["品目ID"] = safe(it.typeId + "-" + ("00" + (sameType + 1)).slice(-3) + "-" + Utilities.getUuid().slice(0, 4));
        if (!data["並び順"]) data["並び順"] = sameType + 1;
        appendByHeader(t, data);
        t.rows.push(Object.assign({ _row: t.sheet.getLastRow() }, data));
      }
      writeLog(admin.email, "品目保存", (it.id || "新規") + " " + it.name);
    });
    return ok({ saved: list.length });
  });
}

// 管理者：点検の種類の追加・変更をまとめて保存（種別IDがあれば更新、なければ新規）
function saveTypes(req, admin) {
  const list = Array.isArray(req.list) ? req.list : [];
  if (!list.length) return ng("保存する行がありません");
  for (let k = 0; k < list.length; k++) if (!String(list[k].name || "").trim()) return ng((list.length > 1 ? (k + 1) + "行目：" : "") + "点検の名前を入力してください");
  return withLock(() => {
    const tb = readTable("types");
    list.forEach((t, k) => {
      const data = { "名称": safe(t.name, 100), "頻度": safe(t.freq, 50), "並び順": Number(t.order) || 0, "説明": safe(t.desc, 300),
        "記録方式": t.mode === "済チェック" ? "済チェック" : "品目ごと", "有効": t.active === false ? "" : "○" };
      const row = t.id ? tb.rows.find(r => String(r["種別ID"]) === String(t.id)) : null;
      if (row) updateByHeader(tb, row._row, data);
      else {
        data["種別ID"] = "t" + Utilities.formatDate(new Date(), TZ, "yyMMddHHmmss") + k;
        if (!data["並び順"]) data["並び順"] = tb.rows.length + 1;
        appendByHeader(tb, data);
        tb.rows.push(Object.assign({ _row: tb.sheet.getLastRow() }, data));
      }
      writeLog(admin.email, "点検種別保存", (t.id || "新規") + " " + t.name);
    });
    return ok({ saved: list.length });
  });
}

// 管理者：定期予定をまとめて保存（一覧をそのまま置き換える）
function saveSchedules(req, admin) {
  const list = Array.isArray(req.list) ? req.list : null;
  if (!list) return ng("定期予定の一覧がありません");
  for (let i = 0; i < list.length; i++) {
    if (!String(list[i].name || "").trim()) return ng((i + 1) + "行目：予定名を入力してください");
    if (!/^(nth:[1-5]:[0-6]|day:([1-9]|[12][0-9]|3[01])|date:\d{2}-\d{2}(,\d{2}-\d{2})*)$/.test(String(list[i].rule || ""))) return ng((i + 1) + "行目：日にちの決め方が正しくありません");
  }
  return withLock(() => {
    const tb = readTable("schedule");
    const width = Math.max.apply(null, Object.values(tb.map)) + 1;
    if (tb.sheet.getLastRow() > 1) tb.sheet.getRange(2, 1, tb.sheet.getLastRow() - 1, width).clearContent();
    list.forEach(x => appendByHeader(tb, { "予定名": safe(x.name, 100), "ルール": String(x.rule), "説明": safe(x.desc, 300), "有効": x.active === false ? "" : "○" }));
    writeLog(admin.email, "定期予定保存", list.length + "件");
    return ok({});
  });
}

// ---------------------------------------------------------------------
// 使用期限（s1.3：品目ごとに期限の日付を複数持つ）
//   「期限一覧」列：在庫それぞれの使用期限を yyyy-MM-dd のカンマ区切りで保存（同じ日付が2つあれば2個）
//   「使用期限」列：その中で一番早い日付（点検・ホーム・研究集計は従来どおりこの列を見る）
// ---------------------------------------------------------------------
const MAX_EXPIRIES = 50;

// 行から期限の一覧を取り出す（「期限一覧」が空の古い行は「使用期限」1つを一覧とみなす）
function expiryListOf_(row) {
  const raw = row["期限一覧"];
  let list = [];
  if (raw instanceof Date) list = [toYmd(raw)];
  else if (String(raw || "").trim()) list = String(raw).split(/[,、\s]+/).map(toYmd);
  else if (toYmd(row["使用期限"])) list = [toYmd(row["使用期限"])];
  return list.filter(isYmd).sort();
}

// op：add＝在庫を1つ追加（入庫）／remove＝1つ消す（使用・廃棄）／set（または op なし）＝一覧を newDate 1つに置き換え（旧版の画面・未送信データ用）
function updateExpiry(req, user) {
  const op = String(req.op || "set");
  const date = String(req.date || req.newDate || "");
  if (["add", "remove", "set"].indexOf(op) < 0) return ng("期限の操作が正しくありません");
  if ((op !== "set" || date) && !isYmd(date)) return ng("使用期限の日付が正しくありません");
  return withLock(() => {
    const t = readTable("items");
    const row = t.rows.find(r => String(r["品目ID"]) === String(req.itemId));
    if (!row) return ng("品目が見つかりません: " + req.itemId);
    const res = changeExpiry_(t, row, op, date, user.name, req.reason);
    if (res.error) return ng(res.error);
    return ok({ itemId: row["品目ID"], expiry: res.list[0] || "", expiries: res.list });
  });
}

// 期限の一覧を書き換えて、履歴（DB_期限更新）に残す。withLock の中で呼ぶ
function changeExpiry_(t, row, op, date, byName, reason) {
  const before = expiryListOf_(row);
  let list = before.slice();
  if (op === "add") {
    if (list.length >= MAX_EXPIRIES) return { error: "1つの品目に登録できる期限は" + MAX_EXPIRIES + "件までです" };
    list.push(date);
  } else if (op === "remove") {
    const k = list.indexOf(date);
    if (k >= 0) list.splice(k, 1); // 既に消えている（二重送信など）ときは何もしない
  } else {
    list = date ? [date] : [];
  }
  list.sort();
  const oldFirst = before[0] || "", newFirst = list[0] || "";
  // 1つだけの日付が自動で日付型に変わらないよう、期限一覧の列は文字列書式にしてから書く
  if (t.map["期限一覧"] !== undefined) t.sheet.getRange(row._row, t.map["期限一覧"] + 1).setNumberFormat("@").setValue(list.join(","));
  updateByHeader(t, row._row, { "使用期限": newFirst, "期限更新日": todayYmd(), "期限更新者": safe(byName, 50) });
  row["期限一覧"] = list.join(","); row["使用期限"] = newFirst;
  const label = { add: "追加 ", remove: "削除 ", set: "変更 " }[op] + (date || "（なし）");
  appendByHeader(readTable("expiry"), { "日時": nowStr(), "品目ID": safe(row["品目ID"]), "種別ID": safe(row["種別ID"]), "品名": safe(row["品名"]),
    "旧期限": oldFirst, "新期限": newFirst, "更新者": safe(byName, 50), "理由": safe(label + (reason ? "（" + reason + "）" : ""), 200) });
  return { list: list };
}

// ---------------------------------------------------------------------
// 点検の保存
// ---------------------------------------------------------------------
function submitInspection(req, user) {
  const p = req.payload || {};
  if (!isYmd(p.date)) return ng("点検日が正しくありません");
  if (!String(p.typeId || "")) return ng("点検の種類がありません");
  if (!Array.isArray(p.results)) return ng("点検結果がありません");
  return withLock(() => {
    const rec = readTable("records");
    // 同じ送信IDが既にあれば二重保存しない（電波が悪く再送されたとき用）
    if (p.clientSubmitId && rec.rows.some(r => String(r["送信ID"]) === String(p.clientSubmitId))) return ok({ duplicate: true });

    const type = readTable("types").rows.find(r => String(r["種別ID"]) === String(p.typeId));
    if (!type) return ng("点検の種類が見つかりません: " + p.typeId);
    const checkOnly = String(type["記録方式"] || "") === "済チェック";
    // セットの照合を先に反映し、直した後の期限で下の集計をする。ここで失敗しても点検の保存は止めない
    let setCheck = { checked: 0, fixed: 0 };
    if (!checkOnly) {
      try { setCheck = applySetChecks_(p.results, p.typeId, user); }
      catch (e) { writeLog("system", "セット照合の反映失敗", String(e && e.message || e)); }
    }
    const items = checkOnly ? [] : readTable("items").rows.filter(r => String(r["種別ID"]) === String(p.typeId) && isOn(r["有効"]));

    // 期限の集計は、保存時点のマスタの使用期限と点検日を比べる（研究用：見逃しの数を残す）
    const resById = {};
    p.results.forEach(x => { resById[String(x.itemId)] = x; });
    let expired = 0, missed = 0, soon = 0;
    const limit = new Date(p.date + "T00:00:00"); limit.setDate(limit.getDate() + 30);
    const limitYmd = Utilities.formatDate(limit, TZ, "yyyy-MM-dd");
    items.forEach(r => {
      if (!isOn(r["期限管理"])) return;
      const ex = toYmd(r["使用期限"]);
      if (!ex) return;
      if (ex < p.date) {
        expired++;
        const res = resById[String(r["品目ID"])];
        if (res && res.status === "OK") missed++;
      } else if (ex <= limitYmd) soon++;
    });

    const ngList = p.results.filter(x => x.status === "NG").map(x => String(x.name) + (x.note ? "（" + x.note + "）" : ""));
    const started = Number(p.startedAt) || 0, finished = Number(p.finishedAt) || 0;
    const paused = Math.min(Math.max(Number(p.pausedMs) || 0, 0), Math.max(finished - started, 0));
    const seconds = started && finished && finished > started ? Math.round((finished - started - paused) / 1000) : "";
    const id = Utilities.formatDate(new Date(), TZ, "yyyyMMdd-HHmmss") + "-" + Utilities.getUuid().slice(0, 4);
    appendByHeader(rec, {
      "点検ID": id, "点検日": p.date, "種別ID": safe(p.typeId, 30), "種別名": safe(type["名称"]), "点検者": safe(user.name, 50),
      "開始時刻": started ? Utilities.formatDate(new Date(started), TZ, "yyyy-MM-dd HH:mm:ss") : "",
      "保存時刻": nowStr(), "所要秒": seconds, "中断秒": Math.round(paused / 1000), "総合判定": ngList.length ? "異常あり" : "異常なし",
      "異常件数": ngList.length, "異常項目": safe(ngList.join(" / "), 2000), "期限切れ件数": expired,
      "期限切れ見逃し件数": missed, "期限間近件数": soon, "備考": safe(p.memo, 1000),
      "詳細データ": safe(JSON.stringify(p.results), 45000), "送信ID": safe(p.clientSubmitId, 80),
      "セット確認数": setCheck.checked || "", "セットずれ件数": setCheck.checked || setCheck.fixed ? setCheck.fixed : ""
    });
    // 研究用の時間は、氏名のない別の表に研究IDで残す。ここで失敗しても点検の保存は止めない
    if (p.timing && !checkOnly) {
      try { appendTiming_(p.timing, { method: "自動", kind: "点検", type: type, date: p.date, submitId: p.clientSubmitId }, user); }
      catch (e) {
        writeLog("system", "作業時間の記録失敗", String(e && e.message || e));
        reportError_({ where: "サーバ", action: "submit_inspection", user: user, req: p.timing, message: "作業時間の記録失敗：" + String(e && e.message || e), stack: e && e.stack, saved: "点検は保存済み。作業時間だけ残っていない" });
      }
    }
    writeLog(user.email, "点検保存", id + " " + type["名称"]);
    if (ngList.length) notifyAdmins("【資機材管理】" + type["名称"] + "点検で異常が報告されました",
      "点検日: " + p.date + "\n点検者: " + user.name + "\n異常項目:\n・" + ngList.join("\n・") + (p.memo ? "\n備考: " + p.memo : ""));
    return ok({ id: id, expired: expired, missed: missed, soon: soon, setsFixed: setCheck.fixed });
  });
}

// 管理者へのメール。失敗しても保存は成功扱い（メール不達で記録を失わない）
function notifyAdmins(subject, body) {
  try {
    const to = readTable("users").rows.filter(r => String(r["役割"]).trim() === "管理者" && isOn(r["有効"])).map(r => String(r["メールアドレス"])).filter(x => x).join(",");
    if (to) MailApp.sendEmail({ to: to, subject: subject, body: body });
  } catch (e) {
    /* メール失敗は記録だけ */
    writeLog("system", "メール送信失敗", String(e));
    reportError_({ where: "サーバ", action: "メール送信", message: "メール送信失敗：" + String(e && e.message || e) + "（件名 " + subject + "）", stack: e && e.stack, noMail: true });
  }
}

// 期間内の点検記録（詳細データ付き）。日付は文字列で比較
// 誰が何分かかったかを見せないため、時間の列は管理者にだけ返す
function fetchRecords(req, user) {
  const from = isYmd(req.from) ? req.from : "0000-00-00", to = isYmd(req.to) ? req.to : "9999-99-99";
  const rows = plainRows(readTable("records").rows).filter(r => {
    const d = toYmd(r["点検日"]); r["点検日"] = d; return d >= from && d <= to;
  });
  if (!user.isAdmin) rows.forEach(r => { ["開始時刻", "所要秒", "中断秒"].forEach(k => { delete r[k]; }); });
  return ok({ rows: rows });
}

// ---------------------------------------------------------------------
// 貸出・借用
// ---------------------------------------------------------------------
function fetchLoans() {
  // 管理者が「取消」にした記録は画面に出さない（記録はシートに残る）
  const rows = plainRows(readTable("loans").rows).filter(r => String(r["区分"]) !== "取消").map(r => { r["貸出日"] = toYmd(r["貸出日"]); r["返却日"] = toYmd(r["返却日"]); return r; });
  return ok({ rows: rows.reverse() });
}

function saveLoan(req, user) {
  const l = req.loan || {};
  if (["貸出", "借用"].indexOf(l.kind) < 0) return ng("区分が正しくありません");
  if (!String(l.item || "").trim()) return ng("物品を入力してください");
  if (!isYmd(l.date)) return ng("日付が正しくありません");
  return withLock(() => {
    const t = readTable("loans");
    const id = "L" + Utilities.formatDate(new Date(), TZ, "yyyyMMddHHmmss") + Utilities.getUuid().slice(0, 3);
    appendByHeader(t, { "貸出ID": id, "区分": l.kind, "物品": safe(l.item, 100), "番号": safe(l.no, 20), "相手先": safe(l.partner, 100),
      "貸出日": l.date, "貸出者": safe(user.name, 50), "備考": safe(l.memo, 300), "登録日時": nowStr() });
    writeLog(user.email, "貸出登録", id);
    return ok({ id: id });
  });
}

function returnLoan(req, user) {
  if (!isYmd(req.date)) return ng("返却日が正しくありません");
  return withLock(() => {
    const t = readTable("loans");
    const row = t.rows.find(r => String(r["貸出ID"]) === String(req.loanId));
    if (!row) return ng("貸出記録が見つかりません");
    if (toYmd(row["返却日"])) return ng("この貸出は返却済みです");
    updateByHeader(t, row._row, { "返却日": req.date, "返却受付者": safe(req.receiver || user.name, 50),
      "付属品確認": safe(req.parts, 200), "返却経路": "アプリ" });
    writeLog(user.email, "返却登録", row["貸出ID"]);
    return ok({});
  });
}

// ---------------------------------------------------------------------
// QRコードからの返却受付（ログイン不要。返却キーを知っている人だけ）
// ---------------------------------------------------------------------
function checkReturnKey(k) {
  const key = props().getProperty("RETURN_KEY");
  return !!key && String(k || "") === key;
}

function qrReturn(req) {
  if (!checkReturnKey(req.k)) return ng("返却受付のQRコードが無効です。最新のQRコードを読み込んでください。", "forbidden");
  const r = req.ret || {};
  if (!isYmd(r.date)) return ng("返却日が正しくありません");
  const no = String(r.no || "").trim();
  if (!/^[0-9A-Za-z\-]{1,10}$/.test(no)) return ng("バックボード番号を入力してください");
  if (!String(r.receiver || "").trim()) return ng("受け取った人の名前を入力してください");
  const checked = Array.isArray(r.parts) ? r.parts.filter(p => RETURN_PARTS.indexOf(p) >= 0) : [];
  const missing = RETURN_PARTS.filter(p => checked.indexOf(p) < 0);
  const partsText = missing.length ? "不足: " + missing.join("・") : "全部あり";
  return withLock(() => {
    const t = readTable("loans");
    // 同じ番号の未返却バックボード貸出があれば、その行に返却を書き込む
    const open = t.rows.filter(x => String(x["区分"]) === "貸出" && String(x["番号"]).trim() === no && !toYmd(x["返却日"]) && String(x["物品"]).indexOf("バックボード") >= 0);
    const data = { "返却日": r.date, "返却受付者": safe(r.receiver, 50), "付属品確認": partsText, "返却経路": "QR" };
    let matched = false;
    if (open.length) {
      updateByHeader(t, open[open.length - 1]._row, data);
      matched = true;
    } else {
      // 貸出記録がない返却も記録として残す（紙の時代に貸し出した分など）
      appendByHeader(t, Object.assign({ "貸出ID": "R" + Utilities.formatDate(new Date(), TZ, "yyyyMMddHHmmss"), "区分": "貸出", "物品": "バックボード一式",
        "番号": safe(no), "備考": "貸出記録なしで返却受付", "登録日時": nowStr() }, data));
    }
    writeLog("QR:" + String(r.receiver).slice(0, 30), "QR返却", "No." + no + " " + partsText);
    if (missing.length) notifyAdmins("【資機材管理】バックボード返却で付属品が不足しています",
      "返却日: " + r.date + "\nバックボード番号: " + no + "\n受け取り: " + r.receiver + "\n" + partsText);
    return ok({ matched: matched, partsText: partsText });
  });
}

// =====================================================================
// 管理者の中心画面（s1.4）：リンク集・記録の確認と修正・返却キーの変更
// スプレッドシートを直接開かなくても、アプリから全部できるようにする
// =====================================================================

// スプレッドシートとGASのURLはサーバが自分で調べて返す（公開リポジトリに書かないため）
function fetchAdminInfo() {
  const ss = getSs();
  const links = readTable("links").rows.map(r => ({
    id: String(r["リンクID"]), name: String(r["名称"] || ""), url: String(r["URL"] || ""), group: String(r["分類"] || ""),
    desc: String(r["説明"] || ""), order: Number(r["並び順"]) || 0, active: isOn(r["有効"])
  })).sort((a, b) => a.order - b.order);
  return ok({
    spreadsheetUrl: ss.getUrl(), spreadsheetName: ss.getName(),
    scriptUrl: "https://script.google.com/home/projects/" + ScriptApp.getScriptId() + "/edit",
    links: links
  });
}

function validUrl(u) { return /^https:\/\/[^\s"'<>]+$/.test(String(u || "").trim()); }

function saveLinks(req, admin) {
  const list = Array.isArray(req.list) ? req.list : [];
  if (!list.length) return ng("保存する行がありません");
  for (let k = 0; k < list.length; k++) {
    const x = list[k], n = (list.length > 1 ? (k + 1) + "行目：" : "");
    if (!String(x.name || "").trim()) return ng(n + "名称を入れてください");
    if (!validUrl(x.url)) return ng(n + "URLは https:// で始まる形で入れてください");
  }
  return withLock(() => {
    const t = readTable("links");
    list.forEach(x => {
      const data = { "名称": safe(x.name, 100), "URL": safe(String(x.url).trim(), 1000), "分類": safe(x.group, 30), "説明": safe(x.desc, 300),
        "並び順": Number(x.order) || 0, "有効": x.active === false ? "" : "○" };
      const row = x.id ? t.rows.find(r => String(r["リンクID"]) === String(x.id)) : null;
      if (row) updateByHeader(t, row._row, data);
      else {
        data["リンクID"] = "K" + Utilities.formatDate(new Date(), TZ, "yyyyMMddHHmmss") + Utilities.getUuid().slice(0, 4);
        appendByHeader(t, data);
      }
      writeLog(admin.email, "リンク保存", String(x.name).slice(0, 50));
    });
    return ok({ saved: list.length });
  });
}

// 記録の確認（読み取り専用）。パスワードの列は絶対に返さない
const VIEWABLE = { logs: "日時", expiry: "日時", loans: "登録日時", moves: "日時", errors: "日時" };
function fetchTable(req, user) {
  const key = String(req.table || "");
  if (!VIEWABLE[key]) return ng("見られない表です", "bad_request");
  const from = isYmd(req.from) ? req.from : "0000-00-00", to = isYmd(req.to) ? req.to : "9999-99-99";
  const dateCol = VIEWABLE[key];
  const rows = plainRows(readTable(key).rows).filter(r => {
    const d = String(r[dateCol] || "").slice(0, 10); return !d || (d >= from && d <= to);
  }).map(r => {
    if (key === "loans") { r["貸出日"] = toYmd(r["貸出日"]); r["返却日"] = toYmd(r["返却日"]); }
    if (key === "expiry") { r["旧期限"] = toYmd(r["旧期限"]); r["新期限"] = toYmd(r["新期限"]); }
    if (key === "moves") r["期限"] = toYmd(r["期限"]);
    return r;
  }).reverse().slice(0, 1000);
  // エラーの記録：管理者には、メールの送り先の設定も返す
  if (key === "errors" && user && user.isAdmin) return ok({ head: SHEETS[key].head, rows: rows, mail: errorMailInfo_() });
  return ok({ head: SHEETS[key].head, rows: rows });
}

// 貸出記録の修正（入力ミスの訂正・取消）。貸出IDで行を探す
function saveLoans(req, admin) {
  const list = Array.isArray(req.list) ? req.list : [];
  if (!list.length) return ng("保存する行がありません");
  for (let k = 0; k < list.length; k++) {
    const x = list[k], n = (list.length > 1 ? (k + 1) + "行目：" : "");
    if (["貸出", "借用", "取消"].indexOf(x.kind) < 0) return ng(n + "区分は 貸出・借用・取消 のどれかです");
    if (!isYmd(x.date)) return ng(n + "貸出日が正しくありません（例 2026-12-16）");
    if (x.returned && !isYmd(x.returned)) return ng(n + "返却日が正しくありません（例 2026-12-16）。未返却なら空にします");
  }
  return withLock(() => {
    const t = readTable("loans");
    for (let k = 0; k < list.length; k++) {
      const x = list[k];
      const row = t.rows.find(r => String(r["貸出ID"]) === String(x.id));
      if (!row) return ng("貸出記録が見つかりません: " + x.id);
      updateByHeader(t, row._row, { "区分": x.kind, "物品": safe(x.item, 100), "番号": safe(x.no, 20), "相手先": safe(x.partner, 100),
        "貸出日": x.date, "返却日": x.returned || "", "返却受付者": safe(x.receiver, 50), "付属品確認": safe(x.parts, 200), "備考": safe(x.memo, 300) });
      writeLog(admin.email, "貸出修正", String(x.id) + " " + x.kind);
    }
    return ok({ saved: list.length });
  });
}

// 返却QRのキーを新しくする（古いQRは使えなくなる）
function rotateReturnKey(admin) {
  return withLock(() => {
    const k = Utilities.getUuid().replace(/-/g, "");
    props().setProperty("RETURN_KEY", k);
    writeLog(admin.email, "返却キー変更", "");
    return ok({ k: k });
  });
}

// =====================================================================
// 点検・補充の時間（s1.5）：紙の点検はタイマー、アプリの点検は自動で測る
// ・表には氏名を書かず研究IDで残す（対応は マスタ_ユーザー の「研究ID」列だけ）。氏名と結び付けて見られるのは管理者の履歴画面だけ
// ・操作ログには書かない（ログの利用者名から研究IDがわかってしまうため）
// =====================================================================
const REFILLS = [{ id: "refill_dispatch", name: "出動後の補充" }, { id: "refill_stock", name: "ストックの作り足し" }];
// 完了＝そのまま使える。ほかは集計から外す
const TIMING_STATES = ["完了", "あとから入力", "時間不明", "まとめ入力"];
const TIMING_DATES = ["paperFrom", "paperTo", "appFrom", "appTo"];

function timingSettings_() {
  let s = {};
  try { s = JSON.parse(props().getProperty("TIMING_SETTINGS") || "{}"); } catch (e) { s = {}; }
  const out = { longMin: Number(s.longMin) || 30 };
  TIMING_DATES.forEach(k => { out[k] = isYmd(s[k]) ? s[k] : ""; });
  return out;
}
function timingPhase_(ymd, s) {
  if (s.paperFrom && ymd >= s.paperFrom && ymd <= s.paperTo) return "紙";
  if (s.appFrom && ymd >= s.appFrom && ymd <= s.appTo) return "アプリ";
  return "期間外";
}

// 研究IDを返す。まだなければ作る（withLock の中で呼ぶ）。順番から人がわからないよう、ばらばらの文字にする
function researchId_(user, table) {
  const t = table || readTable("users");
  const u = t.rows.find(r => String(r["メールアドレス"]).trim().toLowerCase() === user.email);
  if (!u) throw new Error("利用者が見つかりません");
  const cur = String(u["研究ID"] || "").trim();
  if (cur) return cur;
  let id;
  do { id = "S-" + Utilities.getUuid().slice(0, 4); } while (t.rows.some(r => String(r["研究ID"]) === id));
  updateByHeader(t, u._row, { "研究ID": id });
  u["研究ID"] = id;
  return id;
}

// タイマー専用ページ用。期限や点検結果は返さない（紙の期間に見えると、紙での見落としの数が変わるため）
function fetchTimer(user) {
  const types = readTable("types").rows.filter(r => isOn(r["有効"]) && String(r["記録方式"] || "") !== "済チェック")
    .sort((a, b) => (Number(a["並び順"]) || 0) - (Number(b["並び順"]) || 0))
    .map(r => ({ id: String(r["種別ID"]), name: String(r["名称"]), daily: String(r["頻度"]).trim() === "毎日" }));
  return ok({ name: user.name, types: types, refills: REFILLS, settings: timingSettings_() });
}

// 1件を書き込む（withLock の中で呼ぶ）。x は端末から届いた値なので必ず確かめる
function appendTiming_(x, o, user) {
  const start = Number(x.startedAt) || 0, end = Number(x.finishedAt) || 0;
  let state = TIMING_STATES.indexOf(x.state) >= 0 ? x.state : "時間不明";
  if (!start || start > Date.now() + 10 * 60000) throw new Error("開始時刻が正しくありません");
  const startYmd = Utilities.formatDate(new Date(start), TZ, "yyyy-MM-dd");
  const date = o.date || startYmd;
  // 別の日の分を入力したときは、その場で点検した時間ではない
  if (state === "完了" && startYmd !== date) state = "まとめ入力";
  const paused = Math.max(Number(x.pausedMs) || 0, 0);
  const valid = end > start && end - start < 86400000 && paused <= end - start;
  if (!valid && state !== "時間不明") throw new Error("終了時刻が正しくありません");
  const known = state !== "時間不明";
  const stamp = v => Utilities.formatDate(new Date(v), TZ, "yyyy-MM-dd HH:mm:ss");
  appendByHeader(readTable("timings"), {
    "記録ID": "T" + Utilities.getUuid().slice(0, 13), "作業日": date, "研究ID": researchId_(user), "測定期間": timingPhase_(date, timingSettings_()),
    "方法": o.method, "区分": o.kind, "種別ID": safe(o.type["種別ID"], 40), "種別名": safe(o.type["名称"], 100),
    "開始時刻": stamp(start), "終了時刻": known ? stamp(end) : "", "中断秒": known ? Math.round(paused / 1000) : "",
    "作業秒": known ? Math.round((end - start - paused) / 1000) : "", "状態": state, "送信ID": safe(o.submitId, 80), "登録日時": nowStr()
  });
}

function submitTiming(req, user) {
  const x = req.timing || {};
  if (!String(x.clientSubmitId || "")) return ng("送信IDがありません");
  return withLock(() => {
    if (readTable("timings").rows.some(r => String(r["送信ID"]) === String(x.clientSubmitId))) return ok({ duplicate: true });
    const refill = REFILLS.find(r => r.id === x.typeId);
    const type = refill ? { "種別ID": refill.id, "名称": refill.name } : readTable("types").rows.find(r => String(r["種別ID"]) === String(x.typeId));
    if (!type) return ng("点検の種類が見つかりません: " + x.typeId);
    appendTiming_(x, { method: "タイマー", kind: refill ? "補充" : "点検", type: type, submitId: x.clientSubmitId }, user);
    return ok({});
  });
}

// 「取り消す」を押したとき。自分の記録だけ。行は消さず「取消」にする
function cancelTiming(req, user) {
  return withLock(() => {
    const t = readTable("timings");
    const row = t.rows.find(r => String(r["送信ID"]) === String(req.clientSubmitId || "-"));
    if (!row) return ok({ found: false });
    if (String(row["方法"]) !== "タイマー" || String(row["研究ID"]) !== researchId_(user)) return ng("自分の記録だけ取り消せます", "forbidden");
    updateByHeader(t, row._row, { "状態": "取消" });
    return ok({ found: true });
  });
}

// 管理者：集計とCSVのもとになる記録。氏名は返さない
function fetchTimings(req) {
  const from = isYmd(req.from) ? req.from : "0000-00-00", to = isYmd(req.to) ? req.to : "9999-99-99";
  const inRange = d => d >= from && d <= to;
  const rows = plainRows(readTable("timings").rows).map(r => { r["作業日"] = toYmd(r["作業日"]); delete r["送信ID"]; return r; })
    .filter(r => inRange(r["作業日"]) && String(r["状態"]) !== "取消");
  const dispatch = readTable("dispatch").rows.map(r => ({ date: toYmd(r["日付"]), n: r["出動件数"] === "" ? "" : Number(r["出動件数"]) })).filter(r => inRange(r.date));
  return ok({ head: SHEETS.timings.head.filter(h => h !== "送信ID"), rows: rows, dispatch: dispatch, settings: timingSettings_() });
}

// 管理者の履歴画面用：誰が協力してくれたかがわかるよう、タイマーの記録に氏名を付けて返す
// people は匿名CSVを作るときの「氏名→研究ID」。同じ氏名が2人いて区別できないときは「不明」にする
function fetchHistoryDetail(req) {
  return withLock(() => {
    const users = readTable("users"), people = {}, nameById = {};
    users.rows.filter(r => emailOf_(r["メールアドレス"])).forEach(r => { // 在庫管理だけの人は点検の記録を持たない
      const name = String(r["氏名"] || ""), id = researchId_({ email: String(r["メールアドレス"]).trim().toLowerCase() }, users);
      people[name] = people[name] ? "不明" : id;
      nameById[id] = name;
    });
    const all = JSON.parse(fetchTimings(req).getContent()).rows;
    const rows = all.filter(r => r["方法"] === "タイマー").map(r => { r["氏名"] = nameById[r["研究ID"]] || "不明"; return r; });
    return ok({ rows: rows, people: people });
  });
}

function saveTimingSettings(req, admin) {
  const s = req.settings || {}, out = {};
  for (let i = 0; i < TIMING_DATES.length; i++) {
    const v = String(s[TIMING_DATES[i]] || "");
    if (v && !isYmd(v)) return ng("日付が正しくありません");
    out[TIMING_DATES[i]] = v;
  }
  if (!out.paperFrom !== !out.paperTo || !out.appFrom !== !out.appTo) return ng("始まりの日と終わりの日を両方入れてください");
  if (out.paperFrom > out.paperTo || out.appFrom > out.appTo) return ng("終わりの日が始まりの日より前になっています");
  if (out.paperFrom && out.appFrom && out.paperFrom <= out.appTo && out.appFrom <= out.paperTo) return ng("紙の期間とアプリの期間が重なっています");
  const m = Number(s.longMin);
  if (!isFinite(m) || m < 5 || m > 240) return ng("確認を出す時間は5〜240分で入れてください");
  out.longMin = Math.round(m);
  return withLock(() => {
    props().setProperty("TIMING_SETTINGS", JSON.stringify(out));
    // 期間を直したら、保存済みの記録の「測定期間」もそろえる
    const t = readTable("timings");
    t.rows.forEach(r => {
      const ph = timingPhase_(toYmd(r["作業日"]), out);
      if (String(r["測定期間"]) !== ph) updateByHeader(t, r._row, { "測定期間": ph });
    });
    writeLog(admin.email, "測定期間の設定", JSON.stringify(out));
    return ok({ settings: out });
  });
}

function saveDispatch(req, admin) {
  const list = Array.isArray(req.list) ? req.list : [];
  if (!list.length) return ng("保存する行がありません");
  for (let k = 0; k < list.length; k++) {
    const n = list[k].n;
    if (!isYmd(list[k].date)) return ng((k + 1) + "行目：日付が正しくありません");
    if (n !== "" && !/^\d{1,2}$/.test(String(n))) return ng((k + 1) + "行目：出動件数は0以上の数字で入れてください");
  }
  return withLock(() => {
    const t = readTable("dispatch");
    list.forEach(x => {
      const data = { "出動件数": x.n === "" ? "" : Number(x.n), "更新日時": nowStr() };
      const row = t.rows.find(r => toYmd(r["日付"]) === x.date);
      if (row) updateByHeader(t, row._row, data);
      else { appendByHeader(t, Object.assign({ "日付": x.date }, data)); t.rows.push({ _row: t.sheet.getLastRow(), "日付": x.date }); }
    });
    writeLog(admin.email, "出動件数保存", list.length + "日分");
    return ok({ saved: list.length });
  });
}

// =====================================================================
// 在庫セット（s1.11）：棚のセットの補充・取り出し・センターへ戻す・点検での照合
// ・セットは1つずつ番号を持つ。ラベルは手書き（後でプリンターを足すときは、stock_add が返す label をそのまま印刷に渡す）
// ・点検との連動：セット種別に点検の品目を結び付ける。取り出すと、その品目の「期限一覧」に期限が足され、使うと消える
// ・だれがしたかは職員IDで確かめ、記録には氏名だけを残す（番号は書かない）
// ・実際に起きたこと（電波切れ・あとで入力・点検で見つかった分）は、期限が近くても止めずに記録する
// =====================================================================
const PLACE_SHELF = "棚", PLACE_IN = "搭載";
const TRIAL_STAFF_ID = "999999"; // 仮の番号（実在の職員IDではない）。使えるかどうかは管理画面で切り替える
const OUT_KINDS = { "センターへ戻した": true, "廃棄": true, "取消": true };

function stockSettings_() {
  let s = {};
  try { s = JSON.parse(props().getProperty("STOCK_SETTINGS") || "{}"); } catch (e) { s = {}; }
  return { trialId: s.trialId !== false };
}
function saveStockSettings(req, admin) {
  props().setProperty("STOCK_SETTINGS", JSON.stringify({ trialId: req.trialId !== false }));
  writeLog(admin.email, "在庫セットの設定", "仮の番号:" + (req.trialId !== false ? "使う" : "使わない"));
  return ok({ settings: stockSettings_() });
}

function setNo_(v) { const s = String(v === undefined || v === null ? "" : v).trim(); return /^\d{1,6}$/.test(s) ? s.padStart(4, "0") : ""; }
function months_(v, def) { return v === "" || v === undefined || v === null || !isFinite(Number(v)) ? def : Number(v); }
// 月を足す。月末は、その月の最後の日にそろえる（8/31の6か月後は2月の末日）
function addMonthsYmd_(ymd, n) {
  const p = ymd.split("-").map(Number), m = p[1] - 1 + n;
  const last = new Date(Date.UTC(p[0], m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(p[0], m, Math.min(p[2], last))).toISOString().slice(0, 10);
}

function kindOf_(r) {
  return { id: String(r["セット種別ID"]), name: String(r["名称"]), box: String(r["棚の箱"] || ""),
    itemIds: String(r["品目ID一覧"] || "").split(",").map(x => x.trim()).filter(x => x), min: Number(r["棚の最低数"]) || 0,
    guide: months_(r["目安月数"], 6), soon: months_(r["知らせる月数"], 2), back: months_(r["戻す月数"], 1),
    desc: String(r["説明"] || ""), order: Number(r["並び順"]) || 0, active: isOn(r["有効"]) };
}
function setOf_(r) {
  return { no: setNo_(r["セット番号"]), kindId: String(r["セット種別ID"]), name: String(r["名称"]), exp: toYmd(r["期限"]), place: String(r["場所"]), itemId: String(r["品目ID"] || "") };
}
// 画面に渡す今の状態（使い終わったセットは返さない）
function stockState_() {
  const kinds = readTable("setKinds").rows.map(kindOf_).sort((a, b) => a.order - b.order);
  if (!kinds.length) return { kinds: [], sets: [], waiting: [], places: {}, settings: stockSettings_() };
  const sets = readTable("sets").rows.map(setOf_).filter(x => x.place === PLACE_SHELF || x.place === PLACE_IN)
    .sort((a, b) => a.exp === b.exp ? (a.no < b.no ? -1 : 1) : (a.exp < b.exp ? -1 : 1));
  const waiting = readTable("moves").rows.filter(r => String(r["状態"]) === "未入力").map(r => ({ id: String(r["送信ID"]), at: timeText_(r["実際の時刻"]) }));
  // 入れる場所の名前（在庫の画面は、点検のマスタを読まずに動けるようにする）
  const places = {}, types = readTable("types").rows, items = readTable("items").rows;
  const wanted = kinds.reduce((a, k) => a.concat(k.itemIds), sets.map(x => x.itemId));
  items.filter(r => wanted.indexOf(String(r["品目ID"])) >= 0).forEach(r => {
    const ty = types.find(t => String(t["種別ID"]) === String(r["種別ID"]));
    places[String(r["品目ID"])] = { name: (ty ? String(ty["名称"]) + "／" : "") + String(r["品名"]), qty: Number(r["定数"]) || 0 };
  });
  return { kinds: kinds, sets: sets, waiting: waiting, places: places, settings: stockSettings_() };
}
function timeText_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, "yyyy-MM-dd HH:mm") : String(v || ""); }

// 職員ID → 操作する人 { name }。使えないときは { error, code }
// 端末にログインしている人ではなく、職員IDを入れた本人の権限（資機材管理）で見る
function staffOf_(staffId, user) {
  const id = String(staffId || ""), none = { error: "この番号は登録されていません。もう一度入れてください。", code: "staff" };
  // 練習用の番号を止めているときは、登録があっても使わせない
  if (id === TRIAL_STAFF_ID && !stockSettings_().trialId) return none;
  const u = staffById_(id);
  if (!u) return id === TRIAL_STAFF_ID ? { name: user.name + "（仮の番号）" } : none;
  return u.stock === false ? { error: "資機材管理のチェックが付いていないため、使えません。管理者に頼んでください。", code: "stock" } : { name: u.name };
}
function stockStaff(req, user) {
  const p = staffOf_(req.staffId, user);
  return p.error ? ng(p.error, p.code) : ok({ name: p.name });
}
// 書き込む操作をした人。電波切れで端末にたまっていた分は、番号や権限が合わなくても捨てずに残す（取り出した事実を失わないため）
function operator_(req, user) {
  const p = staffOf_(req.staffId, user);
  if (!p.error || !req.offline) return p;
  const u = staffById_(req.staffId);
  return { name: u ? u.name + "（資機材管理のチェックなし）" : user.name + "（職員IDを確認できず）" };
}

function sameSend_(moves, id) { return id ? moves.rows.find(r => String(r["送信ID"]) === String(id)) : null; }
function addMove_(moves, user, op, set, from, to, by, extra) {
  appendByHeader(moves, Object.assign({ "日時": nowStr(), "操作": op, "セット番号": set ? "'" + set.no : "", "名称": set ? safe(set.name, 100) : "", "期限": set ? set.exp : "",
    "移動元": safe(from, 100), "移動先": safe(to, 100), "操作者": safe(by, 80), "端末の利用者": safe(user.name, 50) }, extra || {}));
}
function placeName_(items, itemId) {
  const it = items.rows.find(r => String(r["品目ID"]) === String(itemId));
  if (!it) return PLACE_IN;
  const ty = readTable("types").rows.find(r => String(r["種別ID"]) === String(it["種別ID"]));
  return (ty ? String(ty["名称"]) + "／" : "") + String(it["品名"]);
}
// セットの場所を変え、点検の品目の期限一覧にも反映する。withLock の中で呼ぶ
function moveSet_(sets, items, row, place, itemId, byName) {
  const set = setOf_(row);
  const find = id => items.rows.find(r => String(r["品目ID"]) === String(id));
  if (set.place === PLACE_IN && find(set.itemId)) changeExpiry_(items, find(set.itemId), "remove", set.exp, byName, "セット" + set.no + " " + place);
  if (place === PLACE_IN && find(itemId)) changeExpiry_(items, find(itemId), "add", set.exp, byName, "セット" + set.no + " 取り出し");
  const data = { "場所": place, "品目ID": place === PLACE_IN ? safe(itemId) : "", "更新日時": nowStr() };
  updateByHeader(sets, row._row, data);
  Object.assign(row, data);
}

// 補充：番号を決めて棚に登録し、手書きする内容を返す
function stockAdd(req, user) {
  const exp = String(req.exp || "");
  if (!isYmd(exp) || addMonthsYmd_(exp.slice(0, 7) + "-01", 0).slice(0, 7) !== exp.slice(0, 7)) return ng("期限の日付が正しくありません");
  return withLock(() => {
    const moves = readTable("moves"), sets = readTable("sets");
    const kindRow = readTable("setKinds").rows.find(r => String(r["セット種別ID"]) === String(req.kindId));
    if (!kindRow || !isOn(kindRow["有効"])) return ng("セットの種類が見つかりません。画面を読み直してください。");
    const kind = kindOf_(kindRow);
    const labelOf = set => ({ no: set.no, name: set.name, box: kind.box, exp: set.exp, made: todayYmd() });
    // 送り直しのときは、前に決めた番号をもう一度返す（同じセットに番号が2つ付かないように）
    const sent = sameSend_(moves, req.sendId);
    if (sent) {
      const old = sets.rows.map(setOf_).find(x => x.no === setNo_(sent["セット番号"]));
      return ok({ label: labelOf(old), duplicate: true, stock: stockState_() });
    }
    const who = operator_(req, user), by = who.name;
    if (who.error) return ng(who.error, who.code);
    const today = todayYmd();
    if (exp < today) return ng("期限が切れています。中身を取り替えてください。");
    if (exp < addMonthsYmd_(today, kind.back)) return ng("残り" + kind.back + "か月を切っているので登録できません。期限の長い物に取り替えてください。");
    const isShort = exp < addMonthsYmd_(today, kind.guide);
    if (isShort && !String(req.reason || "").trim()) return ng("残り" + kind.guide + "か月より短いときは、理由を選んでください。");
    const no = String(sets.rows.reduce((m, r) => Math.max(m, Number(setNo_(r["セット番号"])) || 0), 0) + 1).padStart(4, "0");
    const set = { no: no, name: kind.name, exp: exp };
    appendByHeader(sets, { "セット番号": "'" + no, "セット種別ID": safe(kind.id), "名称": safe(kind.name, 100), "期限": exp, "場所": PLACE_SHELF,
      "組んだ人": safe(by, 80), "登録日時": nowStr(), "更新日時": nowStr() });
    addMove_(moves, user, "補充", set, "", PLACE_SHELF, by, { "理由": isShort ? safe(req.reason, 100) : "", "送信ID": safe(req.sendId, 80) });
    return ok({ label: labelOf(set), stock: stockState_() });
  });
}

// 取り出し：棚のセットを、点検の品目（バッグやヘリ）に入れる。usedNo は代わりに使ったセット
function stockTake(req, user) {
  return withLock(() => {
    const moves = readTable("moves"), sets = readTable("sets"), items = readTable("items");
    if (sameSend_(moves, req.sendId)) return ok({ duplicate: true, stock: stockState_() });
    const who = operator_(req, user), by = who.name;
    if (who.error) return ng(who.error, who.code);
    const row = sets.rows.find(r => setNo_(r["セット番号"]) === setNo_(req.no) && setNo_(req.no));
    if (!row) return ng("セット " + req.no + " が見つかりません");
    const set = setOf_(row);
    if (set.place !== PLACE_SHELF) {
      if (!req.offline) return ng("セット " + set.no + " は棚にありません（今の記録：" + set.place + "）。番号をもう一度見てください。");
      // 電波が戻る前に、別の人がこのセットを動かしていた。場所は変えず、取り出したという記録は残す
      addMove_(moves, user, "取り出し", set, "", placeName_(items, req.itemId), by, { "理由": "別の記録と重なった", "実際の時刻": safe(req.at, 20), "状態": "反映できず", "送信ID": safe(req.sendId, 80) });
      return ng("セット " + set.no + " は、先に別の記録がありました。次の点検で番号を確かめてください。");
    }
    const kindRow = readTable("setKinds").rows.find(r => String(r["セット種別ID"]) === set.kindId);
    const kind = kindRow ? kindOf_(kindRow) : { itemIds: [], back: 1 };
    if (kind.itemIds.indexOf(String(req.itemId)) < 0) return ng("入れる場所が正しくありません。画面を読み直してください。");
    const done = req.offline || req.waitingId; // もう取り出した後の入力
    if (!done && set.exp < addMonthsYmd_(todayYmd(), kind.back)) return ng("セット " + set.no + " は残り" + kind.back + "か月を切っています。箱に戻して、別の番号を取ってください。");
    const used = req.usedNo ? sets.rows.find(r => setNo_(r["セット番号"]) === setNo_(req.usedNo)) : null;
    if (used && setOf_(used).place === PLACE_IN && setOf_(used).itemId === String(req.itemId)) {
      const from = placeName_(items, req.itemId);
      moveSet_(sets, items, used, "使用済み", "", by);
      addMove_(moves, user, "使用", setOf_(used), from, "使用済み", by);
    }
    moveSet_(sets, items, row, PLACE_IN, req.itemId, by);
    const wait = req.waitingId ? sameSend_(moves, req.waitingId) : null;
    const at = wait ? timeText_(wait["実際の時刻"]) : (req.offline && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(String(req.at || "")) ? req.at : "");
    addMove_(moves, user, "取り出し", set, PLACE_SHELF, placeName_(items, req.itemId), by,
      { "理由": safe(req.reason, 100), "実際の時刻": at, "状態": wait ? "あとで入力した" : "", "送信ID": safe(req.sendId, 80) });
    if (wait) updateByHeader(moves, wait._row, { "状態": "入力済み" });
    return ok({ stock: stockState_() });
  });
}

// 急ぐ出動：時刻だけを残す。close のときは「取り出していなかった」として閉じる
function stockRush(req, user) {
  return withLock(() => {
    const moves = readTable("moves"), old = sameSend_(moves, req.sendId);
    if (req.close) {
      if (old && String(old["状態"]) === "未入力") updateByHeader(moves, old._row, { "状態": "取り出しなし", "操作者": safe(user.name, 50) });
    } else if (!old) {
      if (!String(req.sendId || "") || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(String(req.at || ""))) return ng("時刻が正しくありません");
      addMove_(moves, user, "急ぎの取り出し", null, PLACE_SHELF, "", "", { "実際の時刻": req.at, "状態": "未入力", "送信ID": safe(req.sendId, 80) });
    }
    return ok({ stock: stockState_() });
  });
}

// 棚のセットをなくす：センターへ戻した／廃棄／取消（登録のまちがい）
function stockOut(req, user) {
  const kind = String(req.kind || "");
  if (!OUT_KINDS[kind]) return ng("操作が正しくありません");
  return withLock(() => {
    const moves = readTable("moves"), sets = readTable("sets");
    if (sameSend_(moves, req.sendId)) return ok({ duplicate: true, stock: stockState_() });
    const who = operator_(req, user), by = who.name;
    if (who.error) return ng(who.error, who.code);
    const row = sets.rows.find(r => setNo_(r["セット番号"]) === setNo_(req.no) && setNo_(req.no));
    if (!row || setOf_(row).place !== PLACE_SHELF) return ng("セット " + req.no + " は棚にありません。画面を読み直してください。");
    const set = setOf_(row);
    moveSet_(sets, { rows: [] }, row, kind, "", by);
    addMove_(moves, user, kind, set, PLACE_SHELF, kind, by, { "理由": safe(req.reason, 100), "送信ID": safe(req.sendId, 80) });
    return ok({ stock: stockState_() });
  });
}

// 点検での照合を反映する。results[].sets = { ok:[番号], gone:[{no, why}], extra:[番号] }。withLock の中で呼ぶ
// ずれ＝記録にあるのに無かった数＋記録に無いのに入っていた数（研究の「記入漏れ」に使う）
function applySetChecks_(results, typeId, user) {
  const out = { checked: 0, fixed: 0 };
  const targets = results.filter(x => x.sets && typeof x.sets === "object");
  if (!targets.length) return out;
  const sets = readTable("sets"), items = readTable("items"), moves = readTable("moves");
  const find = no => sets.rows.find(r => setNo_(r["セット番号"]) === setNo_(no) && setNo_(no));
  const list = v => Array.isArray(v) ? v.slice(0, 50) : [];
  targets.forEach(x => {
    const item = items.rows.find(r => String(r["品目ID"]) === String(x.itemId) && String(r["種別ID"]) === String(typeId));
    if (!item) return;
    const itemId = String(item["品目ID"]), place = placeName_(items, itemId);
    out.checked += list(x.sets.ok).length + list(x.sets.gone).length;
    list(x.sets.gone).forEach(g => {
      const row = find(g.no);
      // 点検中に別の人が直していたら、何もしない
      if (!row || setOf_(row).place !== PLACE_IN || setOf_(row).itemId !== itemId) return;
      const to = g.why === "使った" ? "使用済み" : "不明";
      moveSet_(sets, items, row, to, "", user.name);
      addMove_(moves, user, "点検で修正", setOf_(row), place, to, user.name, { "理由": "記録にあるが、入っていなかった" });
      out.fixed++;
    });
    list(x.sets.extra).forEach(no => {
      const found = find(no);
      if (found && setOf_(found).place === PLACE_IN && setOf_(found).itemId === itemId) return;
      out.fixed++;
      // 種類の違う番号は書きまちがいのおそれがあるので、場所は動かさず記録だけ残す
      const kind = found && readTable("setKinds").rows.map(kindOf_).find(k => k.id === setOf_(found).kindId);
      const row = kind && kind.itemIds.indexOf(itemId) >= 0 ? found : null;
      if (!row) { addMove_(moves, user, "点検で修正", { no: setNo_(no) || String(no).slice(0, 6), name: "", exp: "" }, "", place, user.name, { "理由": found ? "種類の違う番号が入っていた" : "登録のない番号が入っていた" }); return; }
      const cur = setOf_(row), from = cur.place === PLACE_IN ? placeName_(items, cur.itemId) : cur.place;
      moveSet_(sets, items, row, PLACE_IN, itemId, user.name);
      addMove_(moves, user, "点検で修正", setOf_(row), from, place, user.name, { "理由": "記録にないが、入っていた" });
    });
  });
  return out;
}

// セットの種類をまとめて保存。結び付けた品目は、期限が点検に出るよう「期限管理」を付ける
function saveSetKinds(req, admin) {
  const list = Array.isArray(req.list) ? req.list : [];
  if (!list.length) return ng("保存する行がありません");
  return withLock(() => {
    const t = readTable("setKinds"), items = readTable("items");
    for (let k = 0; k < list.length; k++) {
      const x = list[k], n = (list.length > 1 ? (k + 1) + "行目：" : "");
      if (!String(x.name || "").trim() || !String(x.box || "").trim()) return ng(n + "名前と棚の箱を入れてください");
      const m = [x.guide, x.soon, x.back].map(Number);
      if (m.some(v => !isFinite(v) || v < 0 || v > 60 || v % 1) || m[1] < m[2] || m[0] < m[1]) return ng(n + "月数は「目安 ≧ 知らせる ≧ 戻す」になるように、整数で入れてください");
      const ids = Array.isArray(x.itemIds) ? x.itemIds : [];
      if (x.active !== false && !ids.length) return ng(n + "入れる場所（点検の品目）を1つ以上選んでください");
      if (ids.some(id => !items.rows.some(r => String(r["品目ID"]) === String(id)))) return ng(n + "点検の品目が見つかりません");
    }
    list.forEach((x, k) => {
      const data = { "名称": safe(x.name, 100), "棚の箱": "'" + String(x.box).trim().slice(0, 10) /* 「1-2」が日付に変わらないよう文字で保存 */, "品目ID一覧": safe((x.itemIds || []).join(","), 1000), "棚の最低数": Number(x.min) || 0,
        "目安月数": Number(x.guide), "知らせる月数": Number(x.soon), "戻す月数": Number(x.back), "説明": safe(x.desc, 300), "並び順": Number(x.order) || k + 1, "有効": x.active === false ? "" : "○" };
      const row = x.id ? t.rows.find(r => String(r["セット種別ID"]) === String(x.id)) : null;
      if (row) updateByHeader(t, row._row, data);
      else appendByHeader(t, Object.assign({ "セット種別ID": "SK" + Utilities.getUuid().slice(0, 8) }, data));
      (x.itemIds || []).forEach(id => {
        const it = items.rows.find(r => String(r["品目ID"]) === String(id));
        if (it && !isOn(it["期限管理"])) { updateByHeader(items, it._row, { "期限管理": "○" }); it["期限管理"] = "○"; }
      });
      writeLog(admin.email, "セットの種類を保存", (x.id || "新規") + " " + String(x.name).slice(0, 50));
    });
    return ok({ stock: stockState_() });
  });
}
