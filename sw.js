// Service Worker：画面ファイルを端末に保存し、電波がなくてもアプリを開けるようにする。
// 方針：まずネットから取りに行き（最新優先）、取れなければ保存済みのものを使う。電波があるときは毎回最新を取り直す。
// サーバ（script.google.com）への通信はここでは扱わず、そのまま通す。
const CACHE = "shizai-v1.10.0";
const FILES = ["./", "./index.html", "./return.html", "./timer.html", "./stock.html", "./config.js", "./api.js", "./manifest.json", "./icon-180.png", "./icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(e.request);
      if (res.ok) {
        cache.put(e.request, res.clone());
      }
      return res;
    } catch (err) {
      const hit = await cache.match(e.request, { ignoreSearch: true });
      // 電波がないときは、6時間より古い控えでも使う（何も表示できないより安全）
      if (hit) return hit;
      throw err;
    }
  })());
});
