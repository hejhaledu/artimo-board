// ArtimoBoard v3.1 – start bez internetu. Ukládá jen vlastní stránku, data řeší aplikace sama.
// Od 2.9: když síť do 4 s neodpoví (slabý signál), otevře se uložená verze stránky a nová se uloží na pozadí.
var CACHE = 'artimo-board-v3';
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(['./', './index.html']); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== CACHE && k.indexOf('artimo-board-') === 0; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  var net = fetch(e.request).then(function (n) {
    if (n.ok) { var cp = n.clone(); caches.open(CACHE).then(function (c) { return c.put(e.request, cp); }).catch(function () { }); }
    return n;
  });
  var cached = function () { return caches.match(e.request, { ignoreSearch: true }).then(function (r) { return r || caches.match('./index.html'); }); };
  e.respondWith(new Promise(function (res) {
    var done = false;
    var t = setTimeout(function () { cached().then(function (r) { if (!done && r) { done = true; res(r); } }); }, 4000);
    net.then(function (n) { if (!done) { done = true; clearTimeout(t); res(n); } }, function () {
      clearTimeout(t);
      cached().then(function (r) { if (!done) { done = true; res(r || Response.error()); } });
    });
  }));
  e.waitUntil(net.catch(function () { }));
});
