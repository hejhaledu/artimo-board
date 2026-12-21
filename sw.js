// ArtimoBoard v4.8 – start bez internetu. Ukládá jen vlastní stránku, data řeší aplikace sama.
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
  // od 4.8: stránku vždy ověřit u serveru (304 je malé) – nová verze se projeví hned, ne až po vypršení mezipaměti prohlížeče
  var net = (e.request.mode === 'navigate' ? fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }) : fetch(e.request)).then(function (n) {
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
// Od 4.6: notifikace (Web Push) – alert pro mě, nově přidělený úkol
self.addEventListener('push', function (e) {
  var d = {}; try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'Artimo Board', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Artimo Board', { body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag, icon: 'icon-192.png', badge: 'favicon-32.png', data: { url: d.url || '' }, lang: 'cs' }));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var hash = (e.notification.data && e.notification.data.url) || '', base = self.registration.scope;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) {
    for (var i = 0; i < cs.length; i++) { var c = cs[i]; if (c.url.indexOf(base) === 0 && 'focus' in c) { c.postMessage({ type: 'open', hash: hash }); return c.focus(); } }
    return self.clients.openWindow(base + hash);
  }));
});
