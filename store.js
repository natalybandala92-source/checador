/* Guardado en el teléfono (o la tablet) y envío al servidor. Lo usan las páginas y el service worker.
   HPVStore: el teléfono de una persona. HPVTablet: la tablet fija de un sitio (checadas de varias personas). */
var APP_VERSION = '1.3.2';
function crearHPVStore(NOMBRE) {
  'use strict';
  var VER = 1;

  function abrir() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(NOMBRE, VER);
      r.onupgradeneeded = function () {
        var d = r.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
        if (!d.objectStoreNames.contains('checadas')) d.createObjectStore('checadas', { keyPath: 'id' });
      };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function tx(store, modo, fn) {
    return abrir().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(store, modo), out;
        var s = t.objectStore(store);
        var req = fn(s);
        if (req) req.onsuccess = function () { out = req.result; };
        t.oncomplete = function () { d.close(); res(out); };
        t.onerror = function () { d.close(); rej(t.error); };
        t.onabort = function () { d.close(); rej(t.error || new Error('abortada')); };
      });
    });
  }
  function get(k) { return tx('kv', 'readonly', function (s) { return s.get(k); }); }
  function set(k, v) { return tx('kv', 'readwrite', function (s) { s.put(v, k); }); }
  function del(k) { return tx('kv', 'readwrite', function (s) { s.delete(k); }); }
  function todas() { return tx('checadas', 'readonly', function (s) { return s.getAll(); }).then(function (l) { return (l || []).sort(function (a, b) { return a.t - b.t; }); }); }
  function guardar(c) { return tx('checadas', 'readwrite', function (s) { s.put(c); }); }
  function guardarVarias(lista) { return tx('checadas', 'readwrite', function (s) { lista.forEach(function (c) { s.put(c); }); }); }
  function pendientes() { return todas().then(function (l) { return l.filter(function (c) { return !c.enviada; }); }); }
  function marcarEnviadas(ids, cuando) {
    if (!ids || !ids.length) return Promise.resolve();
    var set_ = {}; ids.forEach(function (i) { set_[i] = 1; });
    return todas().then(function (l) {
      var cambia = l.filter(function (c) { return set_[c.id] && !c.enviada; });
      cambia.forEach(function (c) { c.enviada = true; c.enviadaEn = cuando; delete c.foto; }); // la foto ya está en el Drive
      return cambia.length ? guardarVarias(cambia) : null;
    });
  }
  // Borra lo ya enviado de hace más de 40 días
  function limpiar() {
    var lim = Date.now() - 40 * 86400000;
    return todas().then(function (l) {
      var viejas = l.filter(function (c) { return c.enviada && c.t < lim; });
      if (!viejas.length) return;
      return tx('checadas', 'readwrite', function (s) { viejas.forEach(function (c) { s.delete(c.id); }); });
    });
  }

  function post(url, body) {
    return fetch(url, {
      method: 'POST', body: JSON.stringify(body), redirect: 'follow', cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  var enviando = null;
  // Manda lo pendiente. Devuelve {ok, enviadas} o {ok:false, error}
  function enviar() {
    if (enviando) return enviando;
    enviando = (async function () {
      var cfg = await get('cfg');
      if (!cfg || !cfg.token || !cfg.servidor) return { ok: false, error: 'sin-vincular' };
      if (cfg.revocado) return { ok: false, error: 'token' };
      var total = 0;
      for (var vuelta = 0; vuelta < 10; vuelta++) {
        var pend = await pendientes();
        pend = pend.slice(0, pend.some(function (c) { return c.foto; }) ? 8 : 100); // con fotos, de pocas en pocas
        if (!pend.length) break;
        var j = await post(cfg.servidor, {
          accion: 'checadas', token: cfg.token, version: APP_VERSION, enviadoEn: Date.now(),
          checadas: pend.map(function (c) { return { id: c.id, clave: c.clave || undefined, tipo: c.tipo, t: c.t, lat: c.lat, lng: c.lng, acc: c.acc, despues: c.despues || undefined, ref: c.ref || undefined, noTomo: c.noTomo && c.noTomo.length ? c.noTomo : undefined, foto: c.foto || undefined }; })
        });
        if (!j || !j.ok) {
          if (j && j.error === 'token') { cfg.revocado = true; await set('cfg', cfg); }
          return { ok: false, error: (j && j.error) || 'servidor', mensaje: j && j.mensaje };
        }
        await marcarEnviadas(j.recibidas || [], Date.now());
        if (j.perfil) { cfg.perfil = j.perfil; }
        if (j.tablet) { cfg.tablet = j.tablet; cfg.tabletEn = Date.now(); }
        if (j.serverTime) cfg.reloj = { desfaseMin: Math.round((Date.now() - j.serverTime) / 60000), en: Date.now() };
        await set('cfg', cfg);
        total += (j.recibidas || []).length;
        if (!(j.recibidas || []).length) break;
      }
      return { ok: true, enviadas: total };
    })().finally(function () { enviando = null; });
    return enviando;
  }

  return { get: get, set: set, del: del, todas: todas, guardar: guardar, guardarVarias: guardarVarias,
    pendientes: pendientes, marcarEnviadas: marcarEnviadas, limpiar: limpiar, enviar: enviar, post: post };
}
var HPVStore = crearHPVStore('checador-hpv');
var HPVTablet = crearHPVStore('checador-hpv-tablet');
