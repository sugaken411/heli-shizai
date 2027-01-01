// =====================================================================
// サーバ通信の共通部品（index.html と return.html で使う）
// ・必ずタイムアウト付き（AbortController）
// ・電波切れ（通信断）とアプリ内部のエラーを区別する
//   通信断 → 呼び出し側で端末に保存して静かに再送（警告は出さない）
//   内部エラー → 画面にエラーを表示
// =====================================================================

// 通信断かどうかの判定。iOS Safari は "Load failed"、Chrome は "Failed to fetch" を出す
function isNetworkError(err) {
  if (!err) return false;
  if (err.isNetwork) return true;
  const msg = String(err.message || err);
  return err.name === "AbortError" ||
    msg.indexOf("Load failed") >= 0 || msg.indexOf("Failed to fetch") >= 0 || msg.indexOf("NetworkError") >= 0;
}

// サーバへ1回送る。timeoutMs を過ぎたら打ち切る（既定45秒）
async function callApi(action, data, timeoutMs) {
  if (!GAS_API_URL) throw new Error("サーバのURLが設定されていません（config.js）");
  errTrail(action);
  const body = Object.assign({ action: action }, data || {});
  const token = localStorage.getItem("shizai_token");
  if (token && !body.token) body.token = token;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 45000);
  let res, text;
  try {
    res = await fetch(GAS_API_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), signal: ctrl.signal });
    text = await res.text();
  } catch (e) {
    const err = new Error("通信できませんでした");
    err.isNetwork = true;
    throw err;
  } finally {
    clearTimeout(timer);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    // Google側のエラー画面(HTML)が返ったとき。一時的な不調として通信断と同じ扱いにする
    // サーバが途中で止まった（時間切れ・Googleの上限など）ことが多いので、届けば報告する
    reportClientError("サーバの応答が読めない", { name: "BadResponse", message: "HTTP " + (res && res.status) + " " + String(text || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) }, { op: action });
    const err = new Error("サーバから正しい応答がありませんでした");
    err.isNetwork = true;
    throw err;
  }
  if (json.status !== "success") {
    const err = new Error(json.message || "サーバでエラーが起きました");
    err.code = json.code;
    throw err;
  }
  return json;
}

// ---------- 未送信データの置き場（送信待ちの箱） ----------
const OUTBOX_KEY = "shizai_outbox";
function outboxList() {
  try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]"); } catch (e) { return []; }
}
function outboxPut(action, data) {
  const list = outboxList();
  list.push({ action: action, data: data, at: Date.now() });
  localStorage.setItem(OUTBOX_KEY, JSON.stringify(list));
}
// 箱の中身を順番に送る。通信断なら止めて次の機会に回す。内部エラーは箱から外して知らせる
// 送っている間に箱へ足された分を消さないよう、1件ごとに箱を読み直す。同時に2回は動かさない
let outboxRunning = null;
function outboxFlush(onError) {
  if (!outboxRunning) outboxRunning = outboxRun(onError).finally(() => { outboxRunning = null; });
  return outboxRunning;
}
async function outboxRun(onError) {
  let sent = 0;
  while (outboxList().length) {
    const job = outboxList()[0];
    try {
      await callApi(job.action, job.data);
      sent++;
    } catch (e) {
      if (isNetworkError(e)) break;
      if (e.code === "auth") break; // ログインし直した後に送る
      // 端末に保存していた記録を送れず、送信待ちから外す。記録が失われるので必ず報告する
      const mins = Math.round((Date.now() - (job.at || Date.now())) / 60000);
      reportClientError("送信待ちの記録を送れず外した", { name: "OutboxDropped", message: e.message || String(e) }, { op: job.action, detail: "端末に保存してから約" + mins + "分後に送信。サーバの答え：" + (e.message || "") + (e.code ? "（" + e.code + "）" : "") });
      if (onError) onError(job, e);
    }
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(outboxList().slice(1)));
  }
  return { sent: sent, left: outboxList().length };
}

// ---------- 小さな道具 ----------
function esc(s) {
  return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// 端末の日付（日本時間）を yyyy-MM-dd で
function localYmd(d) {
  const x = d || new Date();
  return x.getFullYear() + "-" + ("0" + (x.getMonth() + 1)).slice(-2) + "-" + ("0" + x.getDate()).slice(-2);
}
function newSubmitId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

// =====================================================================
// エラーの自動報告（画面 1.12.0）
// ・画面で起きた不具合（プログラムの例外）と、送信待ちの記録の取りこぼしをサーバへ知らせる。サーバが記録して管理者にメールする
// ・送るのは、エラー文・スタック・画面の名前・直前の操作（操作名だけ）・端末の種類・版。入力した値やURLのキー（返却キーなど）は送らない
// ・電波切れは報告しない。同じエラーは1回、1つの画面で5件まで。報告の失敗は無視する（利用者の操作を止めない）
// =====================================================================
const ERR_TRAIL = [];
function errTrail(step) {
  if (!step || step === "report_client_error") return;
  ERR_TRAIL.push(String(step).slice(0, 30));
  if (ERR_TRAIL.length > 8) ERR_TRAIL.shift();
}
// プログラムの不具合か（TypeError など）。アプリがわざと出す案内（new Error("…")）とサーバの答え（code あり）と電波切れは除く
function isBug(e) {
  return !!e && typeof e === "object" && !e.code && !isNetworkError(e) && !!e.name && e.name !== "Error";
}
function reportIfBug(e, op) { if (isBug(e)) reportClientError("画面の処理の失敗", e, { op: op || "" }); }
let errReported = 0;
const errSeen = {};
function reportClientError(kind, err, extra) {
  try {
    if (typeof GAS_API_URL === "undefined" || !GAS_API_URL || errReported >= 5) return;
    const e = err || {};
    if (e.isNetwork || (e.name === "AbortError")) return;
    const message = String(e.message || e.reason || (typeof e === "string" ? e : "") || "").slice(0, 400);
    // ほかのサイトのスクリプトや、ブラウザの一時的な警告は報告しない
    if (!message || /^Script error\.?$/i.test(message) || /ResizeObserver loop/i.test(message)) return;
    const sig = kind + "|" + message;
    if (errSeen[sig]) return;
    errSeen[sig] = 1;
    errReported++;
    const body = {
      action: "report_client_error", kind: kind, message: (e.name && e.name !== "Error" ? e.name + ": " : "") + message,
      stack: String(e.stack || "").slice(0, 3000), page: location.pathname.split("/").pop() || "index.html",
      view: window.shizaiView || "", op: (extra && extra.op) || "", detail: (extra && extra.detail) || "",
      trail: ERR_TRAIL.join(" → "), appVersion: typeof APP_VERSION === "undefined" ? "" : APP_VERSION,
      ua: navigator.userAgent + (navigator.standalone || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ? " standalone" : "")
    };
    const token = localStorage.getItem("shizai_token");
    if (token) body.token = token;
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 15000);
    fetch(GAS_API_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(body), signal: ctrl.signal, keepalive: true }).catch(() => {});
  } catch (x) { /* 報告の失敗は無視する */ }
}
window.addEventListener("error", ev => {
  // 画像などの読み込み失敗（ev.error なし・message なし）は除く
  if (!ev || (!ev.error && !ev.message)) return;
  reportClientError("画面の例外", ev.error || { name: "ErrorEvent", message: ev.message, stack: (ev.filename || "") + ":" + (ev.lineno || 0) + ":" + (ev.colno || 0) });
});
window.addEventListener("unhandledrejection", ev => {
  const r = ev && ev.reason;
  if (!r || isNetworkError(r) || r.code) return; // 電波切れとサーバの答えは、それぞれの画面で扱う
  reportClientError("処理の失敗（受け止めていない）", typeof r === "object" ? r : { name: "Rejection", message: String(r) });
});
