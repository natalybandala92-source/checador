/* Service worker del Checador HPV: hace que la app abra sin internet y manda las checadas pendientes. (v1.3.2) */
importScripts('store.js');
var CACHE = 'checador-hpv-' + APP_VERSION;
var ARCHIVOS = ['./', 'index.html', 'app.js', 'store.js', 'jornada.js', 'config.js', 'manifest.webmanifest',
  'tablet.html', 'tablet.js', 'tablet.webmanifest',
  'icon-192.png', 'icon-512.png', 'icon-maskable.png',
  'fonts/oswald-500.woff2', 'fonts/oswald-600.woff2', 'fonts/opensans-400.woff2', 'fonts/opensans-600.woff2', 'fonts/opensans-700.woff2'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(ARCHIVOS.map(function (u) { return new Request(u, { cache: 'reload' }); })); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k.indexOf('checador-hpv-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

// Primero lo guardado (abre al instante y sin internet); en segundo plano trae la versión nueva
self.addEventListener('fetch', function (e) {
  var req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(caches.open(CACHE).then(function (c) {
    return c.match(req, { ignoreSearch: true }).then(function (hit) {
      var red = fetch(req).then(function (r) {
        if (r && r.ok && r.type === 'basic' && !r.redirected) c.put(req, r.clone());
        return r;
      }).catch(function () { return null; });
      if (hit) { e.waitUntil(red); return hit; }
      return red.then(function (r) {
        if (r) return r;
        if (req.mode === 'navigate') return c.match(/tablet\.html$/.test(url.pathname) ? 'tablet.html' : 'index.html');
        return new Response('', { status: 504 });
      });
    });
  }));
});

// El teléfono recuperó señal: manda lo pendiente aunque la app esté cerrada
self.addEventListener('sync', function (e) {
  if (e.tag !== 'enviar-checadas') return;
  e.waitUntil(Promise.all([HPVStore.enviar(), HPVTablet.enviar()]).then(function (rs) {
    rs.forEach(function (r) { if (!r.ok && r.error !== 'token' && r.error !== 'sin-vincular') throw new Error('reintentar'); });
    return avisarPaginas(rs[0]).then(function () { return avisarPaginas(rs[1], 'tablet'); });
  }));
});

function avisarPaginas(r, de) {
  return self.clients.matchAll({ includeUncontrolled: true }).then(function (cs) {
    cs.forEach(function (c) { c.postMessage({ tipo: de === 'tablet' ? 'enviado-tablet' : 'enviado', r: r }); });
  });
}

self.addEventListener('message', function (e) {
  if (e.data && e.data.tipo === 'enviar') e.waitUntil(HPVStore.enviar().then(avisarPaginas, function () {}));
  if (e.data && e.data.tipo === 'enviar-tablet') e.waitUntil(HPVTablet.enviar().then(function (r) { return avisarPaginas(r, 'tablet'); }, function () {}));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) {
    for (var i = 0; i < cs.length; i++) { if ('focus' in cs[i]) return cs[i].focus(); }
    return self.clients.openWindow('./');
  }));
});
