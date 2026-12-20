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
// 同時に2回動くと同じ記録を2回送ってしまうので、送信中は次の呼び出しを待たせずに戻す
let outboxBusy = false;
async function outboxFlush(onError) {
  if (outboxBusy) return { sent: 0, left: outboxList().length };
  outboxBusy = true;
  try { return await outboxFlushRun_(onError); } finally { outboxBusy = false; }
}
async function outboxFlushRun_(onError) {
  let list = outboxList();
  let sent = 0;
  while (list.length) {
    const job = list[0];
    try {
      await callApi(job.action, job.data);
      sent++;
    } catch (e) {
      if (isNetworkError(e)) break;
      if (e.code === "auth") break; // ログインし直した後に送る
      if (onError) onError(job, e);
    }
    list.shift();
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(list));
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
