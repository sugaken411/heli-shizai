const vm = require("vm"), fs = require("fs"), assert = require("assert");
const dir = require("path").join(__dirname, "..");
function makeWin(fetchImpl) {
  const listeners = {}, store = {}, sent = [];
  const win = {
    location: { pathname: "/heli-shizai/return.html", search: "?k=SECRETKEY", hash: "" },
    navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) Safari/604.1", standalone: false },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    addEventListener: (n, f) => { (listeners[n] = listeners[n] || []).push(f); },
    setTimeout: (f, ms) => 0, clearTimeout: () => {}, AbortController: class { constructor() { this.signal = {}; } abort() {} },
    fetch: (url, o) => { const b = JSON.parse(o.body); if (b.action === "report_client_error") { sent.push(b); return Promise.resolve({ text: async () => "{}" }); } return fetchImpl(b); },
    console, JSON, Promise, Date, Math, String, Error, TypeError, Object, Array
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(fs.readFileSync(dir + "/config.js", "utf8"), win);
  vm.runInContext(fs.readFileSync(dir + "/api.js", "utf8"), win);
  return { win, listeners, store, sent };
}
let pass = 0;
async function t(name, fn) { try { await fn(); pass++; console.log("ok  " + name); } catch (e) { console.log("NG  " + name + "\n    " + String(e.stack).split("\n").slice(0, 3).join("\n    ")); process.exitCode = 1; } }
(async () => {
  await t("isBug: only real programming errors", () => {
    const { win } = makeWin();
    assert.strictEqual(win.isBug(new TypeError("x")), true);
    assert.strictEqual(win.isBug(new Error("電波がないため")), false);
    const se = new Error("サーバの答え"); se.code = "error"; assert.strictEqual(win.isBug(se), false);
    const ne = new TypeError("Failed to fetch"); assert.strictEqual(win.isBug(ne), false);
  });
  await t("window error is reported once, without URL query/hash, with trail and version", async () => {
    const { win, listeners, sent } = makeWin(async b => ({ text: async () => JSON.stringify({ status: "success" }) }));
    win.shizaiView = "home";
    await win.callApi("fetch_master", {});
    const err = new TypeError("Cannot read properties of undefined (reading '名称')");
    listeners.error[0]({ error: err, message: err.message });
    listeners.error[0]({ error: err, message: err.message });
    assert.strictEqual(sent.length, 1);
    const b = sent[0];
    assert.strictEqual(b.page, "return.html");
    assert.ok(JSON.stringify(b).indexOf("SECRETKEY") < 0);
    assert.strictEqual(b.trail, "fetch_master");
    assert.ok(/^\d+\.\d+\.\d+$/.test(b.appVersion), b.appVersion);
    assert.ok(/^TypeError: /.test(b.message));
  });
  await t("limit of 5 reports per page; Script error and resource errors ignored", () => {
    const { win, listeners, sent } = makeWin();
    listeners.error[0]({ message: "Script error." });
    listeners.error[0]({ target: {} });
    for (let i = 0; i < 8; i++) win.reportClientError("k", new TypeError("e" + i));
    assert.strictEqual(sent.length, 5);
  });
  await t("network errors and server answers in unhandled promises are not reported", () => {
    const { listeners, sent } = makeWin();
    const n = new Error("通信できませんでした"); n.isNetwork = true;
    listeners.unhandledrejection[0]({ reason: n });
    const s = new Error("権限がありません"); s.code = "forbidden";
    listeners.unhandledrejection[0]({ reason: s });
    listeners.unhandledrejection[0]({ reason: new TypeError("bug") });
    assert.strictEqual(sent.length, 1);
  });
  await t("token is sent so the server knows who, but not in other fields", () => {
    const { win, store, sent } = makeWin();
    store.shizai_token = "TOKEN123";
    win.reportClientError("k", new TypeError("x"));
    assert.strictEqual(sent[0].token, "TOKEN123");
    const copy = Object.assign({}, sent[0]); delete copy.token;
    assert.ok(JSON.stringify(copy).indexOf("TOKEN123") < 0);
  });
  await t("outbox: a job rejected by the server is reported as dropped; network keeps it", async () => {
    let mode = "ng";
    const { win, sent } = makeWin(async b => {
      if (mode === "net") throw new Error("Load failed");
      return { text: async () => JSON.stringify({ status: "error", code: "error", message: "点検の種類が見つかりません" }) };
    });
    win.outboxPut("submit_inspection", { a: 1 });
    mode = "net"; let r = await win.outboxFlush(); assert.strictEqual(r.left, 1); assert.strictEqual(sent.length, 0);
    mode = "ng"; r = await win.outboxFlush(); assert.strictEqual(r.left, 0);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].op, "submit_inspection");
    assert.ok(/送信待ちの記録を送れず外した/.test(sent[0].kind) && /点検の種類が見つかりません/.test(sent[0].detail));
  });
  await t("HTML answer from Google is reported and still treated as network", async () => {
    const { win, sent } = makeWin(async b => ({ status: 500, text: async () => "<html><body><div>Exceeded maximum execution time</div></body></html>" }));
    let caught;
    try { await win.callApi("submit_inspection", {}); } catch (e) { caught = e; }
    assert.ok(caught && caught.isNetwork);
    assert.strictEqual(sent.length, 1);
    assert.ok(/HTTP 500 Exceeded maximum execution time/.test(sent[0].message), sent[0].message);
  });
  await t("a failing report never throws", () => {
    const { win } = makeWin();
    win.fetch = () => { throw new Error("no fetch"); };
    win.reportClientError("k", new TypeError("x"));
  });
  console.log(pass + " passed");
})();
