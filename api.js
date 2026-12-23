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
