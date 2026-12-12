// GitHub Pages 不能設定回應標頭，但即時模擬要用 SharedArrayBuffer，
// 瀏覽器要求網頁有 COOP、COEP 兩個標頭（跨來源隔離）。
// 這個 Service Worker 替同一網站的每個回應補上這兩個標頭。
// 第一次打開網頁時會先註冊它，再自動重新整理一次，之後就不用了。
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.status === 0) return res;
      const headers = new Headers(res.headers);
      headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
      headers.set('Cross-Origin-Opener-Policy', 'same-origin');
      headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }),
  );
});
