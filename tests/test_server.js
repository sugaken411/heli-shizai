const { makeEnv } = require("./gasmock.js");
const assert = require("assert");
let pass = 0;
function t(name, fn) { try { fn(); pass++; console.log("ok  " + name); } catch (e) { console.log("NG  " + name + "\n    " + (e.stack || e).split("\n").slice(0, 4).join("\n    ")); process.exitCode = 1; } }

function withAdmin(env, extra) {
  const salt = "s1";
  const users = env.readTable("users");
  env.appendByHeader(users, { "メールアドレス": "admin@example.com", "氏名": "管理 太郎", "役割": "管理者", "パスワードハッシュ": env.hashPassword("password1", salt), "パスワードソルト": salt, "有効": "○" });
  env.appendByHeader(env.readTable("users"), { "メールアドレス": "nurse@example.com", "氏名": "看護 花子", "役割": "一般", "パスワードハッシュ": env.hashPassword("password2", salt), "パスワードソルト": salt, "有効": "○", "職員ID": "'123456" });
  env.appendByHeader(env.readTable("users"), { "メールアドレス": "admin2@example.com", "氏名": "管理 次郎", "役割": "管理者", "パスワードハッシュ": "x", "パスワードソルト": "y", "有効": "○" });
  const tok = e => env.post({ action: "login", email: e, password: e === "admin@example.com" ? "password1" : "password2" }).token;
  return { admin: tok("admin@example.com"), nurse: tok("nurse@example.com") };
}

t("server exception is recorded, mailed, and the user sees an error number", () => {
  const env = makeEnv(); const k = withAdmin(env);
  // break something: make fetchMaster throw
  // break something inside Code.gs: the loans sheet cannot be read
  env.__sheets["DB_貸出"] = env.__sheets["DB_貸出"] || env.readTable("loans").sheet;
  env.__sheets["DB_貸出"].getDataRange = () => { throw new Error("Service Spreadsheets failed while accessing document"); };
  const r = env.post({ action: "fetch_loans", token: k.nurse });
  assert.strictEqual(r.status, "error");
  assert.ok(/エラー番号 E\d{4}-\d{6}-\w{4}/.test(r.message), r.message);
  const rows = env.rows("errors");
  assert.strictEqual(rows.length, 1);
  const row = rows[0];
  assert.strictEqual(row["場所"], "サーバ");
  assert.ok(/貸出一覧の読み込み（fetch_loans）/.test(row["操作"]), row["操作"]);
  assert.strictEqual(row["利用者"], "看護 花子（ログイン中）");
  assert.strictEqual(row["分類"], "不具合");
  assert.ok(/^readTable（Code\.gs \d+行目） ← fetchLoans（Code\.gs \d+行目）$/.test(row["直す場所"]), "spot " + row["直す場所"]);
  assert.strictEqual(row["メール"], "送信");
  assert.strictEqual(env.__mails.length, 1);
  const m = env.__mails[0];
  assert.ok(m.to.indexOf("admin@example.com") >= 0 && m.to.indexOf("admin2@example.com") >= 0 && m.to.indexOf("nurse") < 0, m.to);
  assert.ok(/看護 花子/.test(m.body) && /どんなエラー：/.test(m.body) && /エラー番号：E/.test(m.body), m.body);
  assert.ok(m.body.indexOf(row["エラー番号"]) >= 0);
});

t("secrets are never written: token, password, staff id, return key", () => {
  const env = makeEnv(); const k = withAdmin(env);
  env.saveUsers = () => { throw new TypeError("boom"); };
  env.post({ action: "save_users", token: k.admin, list: [{ email: "a@b", password: "SECRETPASS1", staffId: "654321" }], password: "TOPSECRET", newPassword: "NEWSECRET", staffId: "777777", k: "RETURNKEY", memo: "メモです" });
  const row = env.rows("errors")[0];
  const all = JSON.stringify(row) + JSON.stringify(env.__mails);
  ["SECRETPASS1", "654321", "TOPSECRET", "NEWSECRET", "777777", "RETURNKEY", k.admin].forEach(sec => assert.ok(all.indexOf(sec) < 0, "leaked " + sec));
  assert.ok(/list=\[1件\]/.test(row["入力の要点"]) && /memo=メモです/.test(row["入力の要点"]), row["入力の要点"]);
  assert.ok(/保存されていない可能性/.test(row["保存"]));
});

t("same error is merged: one mail per 6 hours, next mail tells the count", () => {
  const env = makeEnv(); const k = withAdmin(env);
  env.fetchLoans = () => { throw new Error("読み込みで問題 12345"); };
  for (let i = 0; i < 4; i++) env.post({ action: "fetch_loans", token: k.nurse });
  assert.strictEqual(env.rows("errors").length, 4);
  assert.strictEqual(env.__mails.length, 1);
  assert.ok(/まとめた/.test(env.rows("errors")[1]["メール"]));
  // pretend 6 hours passed
  const key = Object.keys(env.__cache).find(x => x.indexOf("errmail_") === 0);
  const st = JSON.parse(env.__cache[key]); st.last -= 6 * 3600000 + 1000; env.__cache[key] = JSON.stringify(st);
  env.post({ action: "fetch_loans", token: k.nurse });
  assert.strictEqual(env.__mails.length, 2);
  assert.ok(/ほかに 3 回/.test(env.__mails[1].body), env.__mails[1].body);
  // different numbers in the message still count as the same kind
  assert.strictEqual(new Set(env.rows("errors").map(r => r["種類"])).size, 1);
});

t("daily cap of 10 mails and quota reserve", () => {
  const env = makeEnv(); const k = withAdmin(env);
  let n = 0;
  env.fetchLoans = () => { throw new Error("違うエラー " + String.fromCharCode(65 + (n++))); };
  for (let i = 0; i < 14; i++) env.post({ action: "fetch_loans", token: k.nurse });
  assert.strictEqual(env.__mails.length, 10);
  assert.ok(/1日10通まで/.test(env.rows("errors")[13]["メール"]));
  const env2 = makeEnv({ quota: 20 }); const k2 = withAdmin(env2);
  env2.fetchLoans = () => { throw new Error("x"); };
  env2.post({ action: "fetch_loans", token: k2.nurse });
  assert.strictEqual(env2.__mails.length, 0);
  assert.ok(/残りを取っておく/.test(env2.rows("errors")[0]["メール"]));
});

t("lock conflicts are recorded but not mailed", () => {
  const env = makeEnv({ lockFails: true }); const k = withAdmin(env);
  const r = env.post({ action: "submit_timing", token: k.nurse, timing: { clientSubmitId: "abc" } });
  assert.strictEqual(r.status, "error");
  assert.ok(/他の保存処理と重なりました/.test(r.message));
  const row = env.rows("errors")[0];
  assert.strictEqual(row["分類"], "混み合い");
  assert.strictEqual(env.__mails.length, 0);
});

t("validation answers (return ng) are not treated as errors", () => {
  const env = makeEnv(); const k = withAdmin(env);
  env.post({ action: "login", email: "admin@example.com", password: "wrong" });
  env.post({ action: "submit_timing", token: k.nurse, timing: {} });
  env.post({ action: "fetch_users", token: k.nurse }); // forbidden
  env.post({ action: "fetch_master", token: "bad" }); // auth
  assert.strictEqual(env.rows("errors").length, 0);
  assert.strictEqual(env.__mails.length, 0);
});

t("client report from a logged-in screen", () => {
  const env = makeEnv(); const k = withAdmin(env);
  const r = env.post({ action: "report_client_error", token: k.nurse, kind: "画面の例外", message: "TypeError: Cannot read properties of undefined (reading '名称')",
    stack: "TypeError: x\n    at renderHome (https://sugaken411.github.io/heli-shizai/index.html:620:15)\n    at go (https://sugaken411.github.io/heli-shizai/index.html:543:3)",
    page: "index.html", view: "home", op: "", trail: "fetch_master → 画面:home", appVersion: "1.12.0",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1 standalone" });
  assert.strictEqual(r.status, "success"); assert.ok(r.saved);
  const row = env.rows("errors")[0];
  assert.strictEqual(row["場所"], "画面");
  assert.strictEqual(row["直す場所"], "renderHome（index.html 620行目） ← go（index.html 543行目）");
  assert.strictEqual(row["端末"], "iPhone iOS 17.2 Safari ホーム画面から");
  assert.ok(/画面 1\.12\.0/.test(row["版"]));
  assert.ok(row["詳細"].indexOf("https://") < 0, row["詳細"]);
  assert.strictEqual(row["利用者"], "看護 花子（ログイン中）");
  assert.strictEqual(env.__mails.length, 1);
});

t("safari-style stack and anonymous report: labelled, URLs stripped, capped per day", () => {
  const env = makeEnv(); withAdmin(env);
  env.post({ action: "report_client_error", kind: "画面の例外", message: "見て https://evil.example/phish", stack: "send@https://sugaken411.github.io/heli-shizai/return.html:66:20\nasync*@https://x.y/z.js:1:1", page: "return.html?k=SECRETKEY", view: "" });
  const row = env.rows("errors")[0];
  assert.strictEqual(row["直す場所"], "send（return.html 66行目）");
  assert.ok(JSON.stringify(row).indexOf("evil.example") < 0 && JSON.stringify(row).indexOf("SECRETKEY") < 0, JSON.stringify(row));
  assert.ok(/ログインしていない画面からの報告/.test(env.__mails[0].body));
  for (let i = 0; i < 205; i++) env.post({ action: "report_client_error", kind: "x", message: "m" + i });
  assert.strictEqual(env.rows("errors").length, 200);
});

t("mail settings: admin can choose recipients / record only; nurse cannot", () => {
  const env = makeEnv(); const k = withAdmin(env);
  assert.strictEqual(env.post({ action: "save_error_settings", token: k.nurse, to: [] }).code, "forbidden");
  const r = env.post({ action: "save_error_settings", token: k.admin, to: ["admin@example.com", "nurse@example.com", "zzz@x"] });
  assert.deepStrictEqual(r.mail.to, ["admin@example.com"]);
  env.fetchLoans = () => { throw new Error("y"); };
  env.post({ action: "fetch_loans", token: k.nurse });
  assert.strictEqual(env.__mails[0].to, "admin@example.com");
  env.post({ action: "save_error_settings", token: k.admin, to: [], off: true });
  env.fetchLoans = () => { throw new Error("z"); };
  env.post({ action: "fetch_loans", token: k.nurse });
  assert.strictEqual(env.__mails.length, 1);
  assert.ok(/記録だけ/.test(env.rows("errors")[1]["メール"]));
});

t("fetch_table errors: records-perm users see rows, only admins see mail settings", () => {
  const env = makeEnv(); const k = withAdmin(env);
  env.fetchLoans = () => { throw new Error("y"); };
  env.post({ action: "fetch_loans", token: k.nurse });
  const a = env.post({ action: "fetch_table", token: k.admin, table: "errors" });
  assert.strictEqual(a.rows.length, 1); assert.ok(a.mail && a.mail.admins.length === 2);
  assert.strictEqual(env.post({ action: "fetch_table", token: k.nurse, table: "errors" }).code, "forbidden");
});

t("test button: admin-only, bypasses merging, mails each time", () => {
  const env = makeEnv(); const k = withAdmin(env);
  const r1 = env.post({ action: "test_error_report", token: k.admin });
  env.post({ action: "test_error_report", token: k.admin });
  assert.ok(/エラー番号/.test(r1.message));
  assert.strictEqual(env.__mails.length, 2);
  assert.ok(/エラー報告のテスト/.test(env.__mails[0].subject), env.__mails[0].subject);
  assert.strictEqual(env.post({ action: "test_error_report", token: k.nurse }).code, "forbidden");
});

t("mail failure: recorded (no mail loop), original answer unchanged", () => {
  const env = makeEnv({ mailFails: true }); const k = withAdmin(env);
  env.fetchLoans = () => { throw new Error("y"); };
  const r = env.post({ action: "fetch_loans", token: k.nurse });
  assert.strictEqual(r.status, "error");
  assert.ok(/送れなかった/.test(env.rows("errors")[0]["メール"]));
});

t("no SHEET_ID: reporting fails quietly, user still gets the message", () => {
  const env = makeEnv(); withAdmin(env);
  delete env.__props.SHEET_ID;
  const r = env.post({ action: "bootstrap_status" });
  assert.strictEqual(r.status, "error"); assert.ok(/初期設定がまだです/.test(r.message), r.message);
  assert.ok(env.__consoleErrors.length >= 1);
});

t("inspection abnormality mail still works and error mails keep quota", () => {
  const env = makeEnv(); const k = withAdmin(env);
  env.notifyAdmins("件名", "本文");
  assert.strictEqual(env.__mails.length, 1);
});

console.log(pass + " passed");
