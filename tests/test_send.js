// 送信の知らせ（画面 1.15.0）：完了・送信待ち・失敗・二度押し。画面ごとに、送信のあとで知らせを出しているか
const vm = require("vm"), fs = require("fs"), assert = require("assert");
const dir = require("path").join(__dirname, "..");
function makeWin() {
  const timers = [];
  const mk = tag => ({ tag, id: "", className: "", innerHTML: "", textContent: "", style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, appendChild() {} });
  const body = mk("body"), head = mk("head"); const added = [];
  body.appendChild = e => added.push(e); head.appendChild = e => added.push(e);
  const win = {
    document: { body, head, createElement: mk, getElementById: () => null },
    location: { pathname: "/index.html", search: "", hash: "" }, navigator: { userAgent: "test" },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {}, AbortController: class { constructor() { this.signal = {}; } abort() {} },
    setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: () => {},
    fetch: () => Promise.reject(new Error("no network in tests")), console, JSON, Promise, Date, Math, String, Error, TypeError, Object, Array
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(fs.readFileSync(dir + "/config.js", "utf8"), win);
  vm.runInContext(fs.readFileSync(dir + "/api.js", "utf8"), win);
  const box = () => added.find(e => e.id === "sendStatus");
  return { win, timers, box };
}
let pass = 0;
async function t(name, fn) { try { await fn(); pass++; console.log("ok  " + name); } catch (e) { console.log("NG  " + name + "\n    " + String(e.stack).split("\n").slice(0, 3).join("\n    ")); process.exitCode = 1; } }
(async () => {
  await t("done: fixed box says 送信が完了しました, escapes detail, can be closed, hides after 8s", () => {
    const { win, timers, box } = makeWin();
    win.sendDone("<b>点検</b>を保存しました。");
    const b = box();
    assert.ok(b && b.className === "", "shown");
    assert.ok(b.innerHTML.indexOf("送信が完了しました") >= 0);
    assert.ok(b.innerHTML.indexOf("<b>点検</b>") < 0 && b.innerHTML.indexOf("&lt;b&gt;") >= 0, "escaped");
    assert.ok(b.innerHTML.indexOf("閉じる") >= 0);
    assert.strictEqual(b.attrs.role, "status"); assert.strictEqual(b.attrs["aria-live"], "polite");
    const last = timers[timers.length - 1]; assert.strictEqual(last.ms, 8000);
    last.f(); assert.strictEqual(b.className, "hidden");
  });
  await t("queued never says 完了; it says 送信待ち", () => {
    const { win, box } = makeWin();
    win.sendQueued();
    const title = box().innerHTML.match(/<span class="st-t">([^<]*)</)[1];
    assert.strictEqual(title, "まだ送信していません（送信待ち）");
  });
  await t("fail stays until closed and is announced at once; network text is plain", () => {
    const { win, timers, box } = makeWin();
    const n = timers.length;
    win.sendFail(Object.assign(new Error("通信できませんでした"), { isNetwork: true }));
    assert.strictEqual(timers.length, n, "no auto-hide");
    assert.strictEqual(box().attrs["aria-live"], "assertive");
    assert.ok(box().innerHTML.indexOf("送信できませんでした") >= 0 && box().innerHTML.indexOf("電波がつながりませんでした") >= 0);
    win.sendFail(new Error("権限がありません"));
    assert.ok(box().innerHTML.indexOf("権限がありません") >= 0);
  });
  await t("an old done timer does not hide a newer message", () => {
    const { win, timers, box } = makeWin();
    win.sendDone("1つ目"); const old = timers[timers.length - 1];
    win.sendFail(new Error("2つ目"));
    old.f();
    assert.strictEqual(box().className, "", "still shown");
    assert.ok(box().innerHTML.indexOf("2つ目") >= 0);
  });
  await t("sendOnce: shows 送信中, ignores a second press, clears if nothing was sent", async () => {
    const { win, box } = makeWin();
    let runs = 0, release;
    const p1 = win.sendOnce("k", () => new Promise(r => { runs++; release = r; }), "送っています");
    assert.ok(box().innerHTML.indexOf("送信中") >= 0 && box().innerHTML.indexOf("閉じる") < 0);
    await win.sendOnce("k", async () => { runs++; });
    assert.strictEqual(runs, 1, "second press ignored");
    release(); await p1;
    assert.strictEqual(box().className, "hidden", "cleared");
    await win.sendOnce("k", async () => { win.sendDone("済み"); });
    assert.ok(box().className === "" && box().innerHTML.indexOf("送信が完了しました") >= 0, "done stays");
  });
  // 画面のファイルごとに：書き込みの送信をした関数は、完了と失敗の両方の知らせを出す
  await t("every write action in the screens is followed by a done and a failure notice", () => {
    const WRITES = ["request_access", "request_staff", "bootstrap_admin", "change_password", "submit_inspection", "update_expiry", "save_loan", "return_loan",
      "save_error_settings", "test_error_report", "save_set_kinds", "save_stock_settings", "save_schedules", "save_signup_settings", "save_users", "rotate_return_key",
      "save_timing_settings", "stock_add", "stock_take", "stock_out", "qr_return"];
    const SHEET = ["save_links", "save_loans", "save_types", "save_items", "save_dispatch"]; // 表の「まとめて保存」（sheetSave）で知らせる
    const files = ["index.html", "stock.html", "return.html"].map(f => [f, fs.readFileSync(dir + "/" + f, "utf8")]);
    const seen = {};
    files.forEach(([f, s]) => {
      const re = /callApi\("([a-z_]+)"/g; let m;
      while ((m = re.exec(s))) {
        const a = m[1];
        if (SHEET.indexOf(a) >= 0) { seen[a] = 1; continue; }
        if (WRITES.indexOf(a) < 0) continue;
        if (/async rows => \{\s*$/.test(s.slice(Math.max(0, m.index - 60), m.index).replace(/await\s*$/, ""))) { seen[a] = 1; continue; } // 表の保存
        const start = Math.max(s.lastIndexOf("\nfunction ", m.index), s.lastIndexOf("\nasync function ", m.index));
        const nexts = [s.indexOf("\nfunction ", m.index), s.indexOf("\nasync function ", m.index)].filter(x => x > 0);
        const body = s.slice(start, nexts.length ? Math.min.apply(null, nexts) : s.length);
        const done = /sendDone\(|signupDone\(/.test(body), failed = /sendFail\(|sendError\(|signupError\(|fail\(e\)/.test(body);
        assert.ok(done && failed, f + " " + a + " done=" + done + " fail=" + failed);
        seen[a] = 1;
      }
    });
    WRITES.concat(SHEET).forEach(a => assert.ok(seen[a], "not found: " + a));
    const idx = files[0][1];
    const si = idx.indexOf("async function sheetSave()"), sheet = idx.slice(si, idx.indexOf("\n}\n", si));
    assert.ok(/sendDone\(/.test(sheet) && /sendError\(/.test(sheet), "sheetSave notices");
    // 送信待ちの自動送信が済んだら完了を出す（index・stock・timer）
    ["index.html", "stock.html", "timer.html"].forEach(f => assert.ok(/outboxFlush[\s\S]{0,400}if \(r\.sent\) \{?\s*sendDone\(/.test(fs.readFileSync(dir + "/" + f, "utf8")), f + " flush done"));
  });
  console.log(pass + " passed (send notice)");
})();
