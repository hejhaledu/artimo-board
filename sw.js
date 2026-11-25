// ArtimoBoard v0.1 – start bez internetu. Maže jen vlastní mezipaměť.
var CACHE = 'artimo-board-v1';
var FB = 'https://www.gstatic.com/firebasejs/10.12.2/';
var CORE = ['./', './index.html', './config.js'];
var LIBS = [FB + 'firebase-app-compat.js', FB + 'firebase-auth-compat.js', FB + 'firebase-firestore-compat.js'];
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(CORE).then(function () { return Promise.all(LIBS.map(function (u) { return c.add(u).catch(function () { }); })); });
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var u = e.request.url;
  if (e.request.method !== 'GET') return;
  if (u.indexOf(FB) === 0) {
    e.respondWith(caches.match(e.request).then(function (r) { return r || fetch(e.request).then(function (n) { var cp = n.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, cp); }); return n; }); }));
    return;
  }
  if (new URL(u).origin !== self.location.origin) return;
  // vlastní soubory: nejdřív síť, při výpadku mezipaměť
  e.respondWith(fetch(e.request).then(function (n) {
    if (n.ok) { var cp = n.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, cp); }); }
    return n;
  }).catch(function () { return caches.match(e.request, { ignoreSearch: true }).then(function (r) { return r || caches.match('./index.html'); }); }));
});
