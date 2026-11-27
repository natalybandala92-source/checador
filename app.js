/* Checador HPV · app del teléfono */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var ETQ = { E: 'Entrada', DI: 'Salí a desayunar', DF: 'Regresé del desayuno', CI: 'Salí a comer', CF: 'Regresé de comer', L: 'Llegué a otro lugar', S: 'Salida' };
  var cfg = null, lista = [], pos = null, posErr = null, watchId = null, instalarEvt = null, actx = null;
  var alertado = {}, confirmaSalida = 0, ocupado = false, servidorPendiente = '', recargar = false, aquiEnSafari = false;

  /* ---------- Formatos ---------- */
  function partes(ms) { var d = new Date(ms), h = d.getHours(); return { hm: (h % 12 || 12) + ':' + String(d.getMinutes()).padStart(2, '0'), ap: h < 12 ? 'a. m.' : 'p. m.' }; }
  function hora(ms) { var p = partes(ms); return p.hm + ' ' + p.ap; }
  function mmss(s) { s = Math.max(0, Math.floor(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function dist(m) { return m >= 1000 ? (Math.round(m / 100) / 10) + ' km' : Math.round(m) + ' m'; }
  function hoyStr(ms) { return new Date(ms).toDateString(); }
  function offMin() { return -new Date().getTimezoneOffset(); }
  function nuevoId() {
    var r = (self.crypto && crypto.randomUUID) ? crypto.randomUUID().replace(/-/g, '').slice(0, 20) : Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
    return 'c' + Date.now().toString(36) + r;
  }
  function toast(t, ms) { var e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(function () { e.classList.remove('on'); }, ms || 3000); }
  function mostrar(id) { ['pVincular', 'pPermisos', 'pPrincipal', 'pRevocado'].forEach(function (p) { $('#' + p).hidden = p !== id; }); if (id !== 'pPrincipal') pararGPS(); }
  function perfil() { return (cfg && cfg.perfil) || { nombre: '', sitios: [], horarios: [], libre: true }; }

  /* ---------- Estado del día ---------- */
  function sesionActual() {
    var desde = Date.now() - 20 * 3600000;
    var ss = Jornada.sesiones(lista.filter(function (c) { return c.t >= desde; }), { offsetMin: offMin() });
    return ss[ss.length - 1] || null;
  }
  function analizar() {
    var s = sesionActual(), r = { st: 'fuera', des: false, com: false, ini: null, entrada: null, salida: null };
    if (!s) return r;
    if (s.S || s.cerrada) { r.salida = s.S; return r; }
    r.st = 'trabajando'; r.entrada = s.E;
    var abierto = null;
    s.eventos.forEach(function (c) {
      if (c.tipo === 'DI') abierto = { k: 'des', t: c.t };
      else if (c.tipo === 'CI') abierto = { k: 'com', t: c.t };
      else if (c.tipo === 'DF') { r.des = true; abierto = null; }
      else if (c.tipo === 'CF') { r.com = true; abierto = null; }
    });
    if (abierto) { r.st = abierto.k; r.ini = abierto.t; r[abierto.k] = true; }
    return r;
  }
  function horarioHoy(a) {
    var ref = a.entrada ? a.entrada.t : Date.now(), d = new Date(ref);
    return Jornada.elegirHorario(perfil().horarios, d.getHours() * 60 + d.getMinutes());
  }
  function horarioCrudo(H) { return H ? perfil().horarios.filter(function (h) { return h.nombre === H.nombre; })[0] : null; }
  function sitioDe(p) { return p && p.lat != null ? Jornada.sitioCercano({ lat: p.lat, lng: p.lng, acc: p.acc }, perfil().sitios) : null; }

  /* ---------- Pantalla principal ---------- */
  function render() {
    if (!cfg || $('#pPrincipal').hidden) return;
    var a = analizar(), H = horarioHoy(a), pf = perfil();
    $('#quien').textContent = pf.nombre || '';
    var est = $('#estado'), txt = 'Sin checar', cls = 'fuera';
    if (a.st === 'fuera' && a.salida && hoyStr(a.salida.t) === hoyStr(Date.now())) txt = 'Saliste a las ' + hora(a.salida.t);
    else if (a.st === 'trabajando') { txt = a.entrada ? 'Trabajando desde las ' + hora(a.entrada.t) : 'Trabajando'; cls = ''; }
    else if (a.st === 'des') { txt = 'En desayuno desde las ' + hora(a.ini); cls = 'pausa'; }
    else if (a.st === 'com') { txt = 'Comiendo desde las ' + hora(a.ini); cls = 'pausa'; }
    est.className = 'estado ' + cls; est.querySelector('span').textContent = txt;

    var acc = $('#acciones'); acc.textContent = '';
    var mk = function (tipo, t, c) { var b = document.createElement('button'); b.className = 'btn ' + c; b.textContent = t; b.dataset.tipo = tipo; return b; };
    if (a.st === 'fuera') acc.appendChild(mk('E', a.salida && hoyStr(a.salida.t) === hoyStr(Date.now()) ? 'Volver a entrar' : 'Registrar entrada', 'primario grande'));
    else if (a.st === 'des') acc.appendChild(mk('DF', 'Regresé del desayuno', 'primario grande'));
    else if (a.st === 'com') acc.appendChild(mk('CF', 'Regresé de comer', 'primario grande'));
    else {
      var pd = !a.des && (!H || H.desMin > 0), pc = !a.com && (!H || H.comMin > 0);
      if (pd || pc) {
        var duo = document.createElement('div'); duo.className = pd && pc ? 'duo' : 'acciones';
        if (pd) duo.appendChild(mk('DI', 'Salgo a desayunar', 'sec'));
        if (pc) duo.appendChild(mk('CI', 'Salgo a comer', 'sec'));
        acc.appendChild(duo);
      }
      if (pf.libre) acc.appendChild(mk('L', 'Llegué a otro lugar', 'sec'));
      var conf = confirmaSalida > Date.now();
      acc.appendChild(mk('S', conf ? 'Toca otra vez para confirmar tu salida' : 'Registrar salida', conf ? 'confirma grande' : 'salida grande'));
    }
    pintarLugar(); pintarTarjeta(); pintarPill(); pintarReloj(); actualizarDescanso(Date.now());
  }

  function pintarLugar() {
    var e = $('#lugar'); if (!e) return;
    var pf = perfil(), sc = sitioDe(pos);
    e.className = 'lugar';
    if (!pos) { e.textContent = posErr === 1 ? 'La ubicación está bloqueada. Actívala en Ajustes del teléfono → Ubicación.' : 'Buscando la señal del GPS…'; return; }
    if (pf.libre || !sc) { e.textContent = 'GPS listo (±' + pos.acc + ' m)'; e.className = 'lugar ok'; return; }
    if (sc.dentro) { e.textContent = 'Estás en ' + sc.nombre; e.className = 'lugar ok'; }
    else { e.textContent = 'Estás a ' + dist(sc.dist) + ' de ' + sc.nombre; e.className = 'lugar lejos'; }
  }

  function pintarTarjeta() {
    var hoy = hoyStr(Date.now()), ol = $('#marcas'); ol.textContent = '';
    var del = lista.filter(function (c) { return hoyStr(c.t) === hoy; });
    $('#cuantas').textContent = del.length ? del.length + (del.length === 1 ? ' checada' : ' checadas') : '';
    if (!del.length) { var p = document.createElement('li'); p.className = 'vacio'; p.textContent = 'Todavía no checas hoy.'; ol.appendChild(p); return; }
    del.forEach(function (c) {
      var li = document.createElement('li');
      var tm = document.createElement('time'); tm.textContent = hora(c.t); li.appendChild(tm);
      var q = document.createElement('span'); q.className = 'que'; q.textContent = ETQ[c.tipo] || c.tipo;
      var d = document.createElement('span'); d.className = 'donde';
      var sc = sitioDe(c);
      if (c.lat == null) d.textContent = c.enviada && !('acc' in c) ? '' : 'Sin ubicación';
      else if (sc && !perfil().libre) { d.textContent = sc.dentro ? sc.nombre : 'A ' + dist(sc.dist) + ' de ' + sc.nombre; if (!sc.dentro) d.className = 'donde lejos'; }
      else d.textContent = 'Ubicación guardada';
      q.appendChild(d); li.appendChild(q);
      var en = document.createElement('span'); en.className = 'env' + (c.enviada ? '' : ' no'); en.textContent = c.enviada ? 'Enviada' : 'En el teléfono';
      li.appendChild(en); ol.appendChild(li);
    });
  }

  function pintarPill(estado) {
    var p = $('#pill'); if (!p) return;
    var pend = lista.filter(function (c) { return !c.enviada; }).length, t, c = '';
    if (estado === 'enviando' && pend) { t = 'Mandando ' + pend + '…'; c = 'pend'; }
    else if (!pend) t = 'Todo enviado';
    else if (!navigator.onLine) { t = 'Sin señal · ' + pend + (pend === 1 ? ' guardada' : ' guardadas'); c = 'off'; }
    else { t = pend + ' por mandar'; c = 'pend'; }
    p.className = 'pill ' + c; p.querySelector('span').textContent = t;
  }

  function pintarReloj() {
    var e = $('#avisoReloj'), r = cfg && cfg.reloj;
    if (r && Math.abs(r.desfaseMin) >= 3) {
      e.hidden = false;
      e.textContent = 'La hora de este teléfono está ' + (r.desfaseMin > 0 ? 'adelantada' : 'atrasada') + ' ' + Math.abs(r.desfaseMin) + ' min. Activa “Fecha y hora automáticas” en Ajustes. Tus checadas se corrigen solas.';
    } else e.hidden = true;
  }

  /* ---------- Reloj, descansos y alarmas ---------- */
  function tick() {
    var now = Date.now(), p = partes(now);
    document.querySelectorAll('[data-reloj]').forEach(function (e) {
      if (e.dataset.v === p.hm + p.ap) return;
      e.dataset.v = p.hm + p.ap; e.textContent = p.hm;
      var s = document.createElement('small'); s.textContent = p.ap; e.appendChild(s);
    });
    var f = $('#fecha'), fs = new Date(now).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
    fs = fs.charAt(0).toUpperCase() + fs.slice(1);
    if (f.textContent !== fs) { f.textContent = fs; if (cfg) render(); }
    if (cfg && !$('#pPrincipal').hidden) { actualizarDescanso(now); revisarAvisos(now); }
  }

  function actualizarDescanso(now) {
    var a = analizar(), panel = $('#descanso');
    if (a.st !== 'des' && a.st !== 'com') { panel.hidden = true; return; }
    panel.hidden = false;
    var H = horarioHoy(a), lim = H ? (a.st === 'des' ? H.desMin : H.comMin) : 0, nom = a.st === 'des' ? 'desayuno' : 'comida';
    var pasa = (now - a.ini) / 1000, cuenta = $('#cuenta');
    $('#dTitulo').textContent = a.st === 'des' ? 'Desayuno' : 'Comida';
    if (lim > 0) {
      var resta = lim * 60 - pasa;
      cuenta.textContent = (resta < 0 ? '+' : '') + mmss(Math.abs(resta));
      cuenta.classList.toggle('pasado', resta < 0);
      $('#dTxt').textContent = resta >= 0 ? 'Termina a las ' + hora(a.ini + lim * 60000) : 'Ya se acabó. Registra tu regreso.';
      $('#barra').style.width = Math.min(100, pasa / (lim * 60) * 100) + '%';
      var k = a.st + a.ini;
      if (resta <= 300 && resta > 0 && !alertado[k + 'a']) { alertado[k + 'a'] = 1; alarma('Te quedan 5 minutos de ' + nom, 'A las ' + hora(a.ini + lim * 60000) + ' registra tu regreso.', false); }
      if (resta <= 0 && !alertado[k + 'b']) { alertado[k + 'b'] = 1; alertado[k + 'a'] = 1; alarma('Se acabó tu ' + nom, 'Abre el checador y toca “Regresé”.', true); }
    } else {
      cuenta.textContent = mmss(pasa); cuenta.classList.remove('pasado');
      $('#dTxt').textContent = 'Desde las ' + hora(a.ini); $('#barra').style.width = '0';
    }
  }

  function revisarAvisos(now) {
    var a = analizar(); if (a.st !== 'trabajando') return;
    var raw = horarioCrudo(horarioHoy(a)); if (!raw) return;
    var d = new Date(now), min = d.getHours() * 60 + d.getMinutes();
    [['des', raw.avisoDesayuno, 'desayuno', a.des, 'desayunar'], ['com', raw.avisoComida, 'comida', a.com, 'comer']].forEach(function (x) {
      var m = Jornada.parseHM(x[1]); if (m === null || x[3]) return;
      var key = 'r' + x[0] + d.toDateString();
      if (min >= m && min < m + 60 && !alertado[key]) { alertado[key] = 1; alarma('Es hora de tu ' + x[2], 'Cuando salgas, toca “Salgo a ' + x[4] + '”.', true); }
    });
  }

  function prepAudio() {
    try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch (e) { actx = null; }
  }
  function sonar() {
    if (!actx) return;
    try {
      var t0 = actx.currentTime;
      [0, 0.35, 0.7, 1.4, 1.75, 2.1].forEach(function (d) {
        var o = actx.createOscillator(), g = actx.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(actx.destination);
        g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.7, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.28);
        o.start(t0 + d); o.stop(t0 + d + 0.3);
      });
    } catch (e) { /* sin sonido */ }
  }
  function alarma(titulo, cuerpo, fuerte) {
    var patron = fuerte ? [600, 250, 600, 250, 1000] : [300];
    try { if (navigator.vibrate) navigator.vibrate(patron); } catch (e) { /* nada */ }
    if (fuerte) sonar();
    toast(titulo, 6000);
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    var op = { body: cuerpo, icon: 'icon-192.png', badge: 'icon-192.png', vibrate: patron, tag: 'checador', renotify: true, requireInteraction: !!fuerte };
    (navigator.serviceWorker ? navigator.serviceWorker.getRegistration() : Promise.resolve(null)).then(function (reg) {
      if (reg) return reg.showNotification(titulo, op);
      try { new Notification(titulo, op); } catch (e) { /* nada */ }
    }).catch(function () {});
  }

  /* ---------- Checar ---------- */
  function ubicacionPara() {
    if (pos && Date.now() - pos.en < 45000 && pos.acc <= 150) return Promise.resolve(pos);
    if (!('geolocation' in navigator)) return Promise.resolve(null);
    return new Promise(function (res) {
      var listo = false, t1, t2;
      var fin = function (v) { if (listo) return; listo = true; clearTimeout(t1); clearTimeout(t2); $('#espera').hidden = true; $('#sinGps').hidden = true; res(v); };
      $('#espera').hidden = false; $('#sinGps').hidden = true;
      t1 = setTimeout(function () { $('#sinGps').hidden = false; }, 8000);
      t2 = setTimeout(function () { fin(null); }, 30000);
      $('#sinGps').onclick = function () { fin(null); };
      navigator.geolocation.getCurrentPosition(function (p) {
        pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), en: Date.now() }; posErr = null; fin(pos);
      }, function (err) { posErr = err.code; if (err.code === 1 || err.code === 3) fin(null); }, { enableHighAccuracy: true, timeout: 28000, maximumAge: 30000 });
    });
  }

  async function checar(tipo) {
    if (ocupado) return;
    if (tipo === 'S' && !(confirmaSalida > Date.now())) { confirmaSalida = Date.now() + 4000; render(); setTimeout(render, 4100); return; }
    confirmaSalida = 0; ocupado = true;
    var t = Date.now();
    if (tipo === 'DI' || tipo === 'CI') prepAudio();
    try {
      var p = await ubicacionPara();
      var c = { id: nuevoId(), tipo: tipo, t: t, enviada: false };
      if (p) { c.lat = p.lat; c.lng = p.lng; c.acc = p.acc; }
      await HPVStore.guardar(c);
      lista.push(c); lista.sort(function (x, y) { return x.t - y.t; });
      render();
      var sc = sitioDe(c), msg = ETQ[tipo] + ' a las ' + hora(t);
      if (!p) msg += ' Se guardó sin ubicación.';
      else if (sc && !perfil().libre) msg += sc.dentro ? ' Estás en ' + sc.nombre + '.' : ' Estás a ' + dist(sc.dist) + ' de ' + sc.nombre + '; se guardó igual.';
      else msg += ' Guardada.';
      toast(msg, 4500);
      pedirEnvio();
    } catch (e) {
      toast('No se pudo guardar. Vuelve a tocar el botón.', 5000);
    } finally { ocupado = false; }
  }

  /* ---------- Envío ---------- */
  function pedirEnvio() {
    if (navigator.serviceWorker) {
      navigator.serviceWorker.getRegistration().then(function (reg) { if (reg && reg.sync) return reg.sync.register('enviar-checadas'); }).catch(function () {});
    }
    enviarYa();
  }
  async function enviarYa() {
    if (!cfg || !cfg.token) return;
    if (!navigator.onLine) { pintarPill(); return; }
    if (!lista.some(function (c) { return !c.enviada; })) { pintarPill(); return; }
    pintarPill('enviando');
    var r = null;
    try { r = await HPVStore.enviar(); } catch (e) { r = { ok: false, error: 'red' }; }
    await despues(r);
  }
  async function despues(r) {
    cfg = await HPVStore.get('cfg'); lista = await HPVStore.todas();
    if ((r && r.error === 'token') || (cfg && cfg.revocado)) { mostrar('pRevocado'); return; }
    render();
  }
  async function refrescarPerfil() {
    if (!cfg || !navigator.onLine || (cfg.perfilEn && Date.now() - cfg.perfilEn < 6 * 3600000)) return;
    try {
      var j = await HPVStore.post(cfg.servidor, { accion: 'estado', token: cfg.token, version: APP_VERSION });
      if (j && j.ok) {
        cfg.perfil = j.perfil; cfg.perfilEn = Date.now();
        if (j.serverTime) cfg.reloj = { desfaseMin: Math.round((Date.now() - j.serverTime) / 60000), en: Date.now() };
        await HPVStore.set('cfg', cfg);
        var ids = {}; lista.forEach(function (c) { ids[c.id] = 1; });
        var nuevas = (j.hoy || []).filter(function (c) { return !ids[c.id]; }).map(function (c) { return { id: c.id, tipo: c.tipo, t: c.t, enviada: true }; });
        if (nuevas.length) { await HPVStore.guardarVarias(nuevas); lista = await HPVStore.todas(); }
        render();
      } else if (j && j.error === 'token') { cfg.revocado = true; await HPVStore.set('cfg', cfg); mostrar('pRevocado'); }
    } catch (e) { /* sin red: luego */ }
  }

  /* ---------- Vincular ---------- */
  function leerHash() {
    var h = location.hash.replace(/^#/, ''), o = {};
    h.split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
    var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(o.s || ''); // solo para pruebas en la computadora
    return { v: (o.v || '').replace(/\D/g, '').slice(0, 6), s: /^https:\/\/script\.google(usercontent)?\.com\//.test(o.s || '') || local ? o.s : '' };
  }
  function describirTel() { var m = navigator.userAgent.match(/\(([^)]+)\)/); return (m ? m[1] : navigator.userAgent).slice(0, 110); }

  function esIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function esApp() { return navigator.standalone === true || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches); }

  function mostrarVincular(h) {
    mostrar('pVincular');
    servidorPendiente = (h && h.s) || (cfg && cfg.servidor) || ((window.CHECADOR_CONFIG || {}).servidor || '');
    if (h && h.v) $('#codigo').value = h.v;
    $('#vVer').textContent = 'Versión ' + APP_VERSION;
    // En iPhone, Safari y el ícono de inicio guardan todo por separado: se vincula desde el ícono
    var ios = esIOS() && !esApp() && !aquiEnSafari;
    $('#vIos').hidden = !ios; $('#vForm').hidden = ios;
    $('#vTitulo').textContent = ios ? 'Primero ponlo en tu inicio' : 'Vincula este teléfono';
    if (ios) {
      var c = $('#codigo').value.replace(/\D/g, '');
      $('#vIosCodigo').textContent = c; $('#vIosCodigo').hidden = !c; $('#btnCopiarCod').hidden = !c;
      $('#vIosSin').hidden = !!c; $('#vIosCon').hidden = !c;
      return;
    }
    var txt = $('#vTxt');
    if (cfg && cfg.token && cfg.perfil) txt.textContent = 'Este teléfono está a nombre de ' + cfg.perfil.nombre + '. Si vinculas este código, quedará a nombre de la persona del código.';
    else if (h && h.v) txt.textContent = 'Tu código ya está escrito. Toca Vincular.';
    else txt.textContent = 'Escribe el código de 6 números que te dio R.H.';
    if (!servidorPendiente) txt.textContent = 'Abre el enlace que te mandó R.H. o escanea su código QR con la cámara.';
  }

  // Borra del teléfono todas las checadas guardadas (ya se mandaron o se apartaron antes)
  async function borrarChecadas() {
    var viejas = await HPVStore.todas();
    await new Promise(function (res) { var r = indexedDB.open('checador-hpv'); r.onsuccess = function () { var d = r.result, t = d.transaction('checadas', 'readwrite'); viejas.forEach(function (c) { t.objectStore('checadas').delete(c.id); }); t.oncomplete = function () { d.close(); res(); }; t.onerror = function () { d.close(); res(); }; }; r.onerror = function () { res(); }; });
    lista = [];
  }

  async function vincular() {
    var err = $('#vErr'), btn = $('#btnVincular'), codigo = $('#codigo').value.replace(/\D/g, '');
    err.textContent = '';
    if (codigo.length !== 6) { err.textContent = 'El código tiene 6 números.'; return; }
    if (!servidorPendiente) { err.textContent = 'Abre el enlace que te mandó R.H.; trae la dirección para mandar tus checadas.'; return; }
    if (!navigator.onLine) { err.textContent = 'Para vincular hace falta internet una sola vez. Conéctate a wifi o datos.'; return; }
    btn.disabled = true; btn.textContent = 'Vinculando…';
    try {
      var j = await HPVStore.post(servidorPendiente, { accion: 'vincular', codigo: codigo, dispositivo: describirTel(), version: APP_VERSION });
      if (!j || !j.ok) { err.textContent = (j && j.mensaje) || 'No se pudo vincular.'; return; }
      var antes = cfg;
      if (antes && antes.perfil && antes.perfil.clave !== j.perfil.clave) {
        // Era de otra persona: lo que no se mandó se aparta para no mezclarlo
        var pend = await HPVStore.pendientes();
        if (pend.length) await HPVStore.set('apartadas-' + antes.perfil.clave, { token: antes.token, servidor: antes.servidor, checadas: pend });
        await borrarChecadas();
      }
      cfg = { token: j.token, servidor: servidorPendiente, perfil: j.perfil, perfilEn: Date.now(), vinculado: Date.now() };
      if (j.serverTime) cfg.reloj = { desfaseMin: Math.round((Date.now() - j.serverTime) / 60000), en: Date.now() };
      await HPVStore.set('cfg', cfg);
      var ids = {}; (await HPVStore.todas()).forEach(function (c) { ids[c.id] = 1; });
      await HPVStore.guardarVarias((j.hoy || []).filter(function (c) { return !ids[c.id]; }).map(function (c) { return { id: c.id, tipo: c.tipo, t: c.t, enviada: true }; }));
      lista = await HPVStore.todas();
      mostrarPermisos();
    } catch (e) {
      err.textContent = 'No hubo conexión con el servidor. Revisa la señal e intenta otra vez.';
    } finally { btn.disabled = false; btn.textContent = 'Vincular'; }
  }

  function mostrarPermisos() {
    mostrar('pPermisos');
    $('#hola').textContent = '¡Listo, ' + (perfil().nombre || '').split(' ')[0] + '!';
    if ('Notification' in window && Notification.permission === 'granted') { $('#permNot').hidden = true; $('#okNot').hidden = false; }
    if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then(function (s) { if (s.state === 'granted') { $('#permGps').hidden = true; $('#okGps').hidden = false; } }).catch(function () {});
    $('#pasoInstalar').hidden = !instalarEvt;
  }

  function mostrarPrincipal() {
    mostrar('pPrincipal');
    if (!document.hidden) iniciarGPS();
    render(); enviarYa(); refrescarPerfil();
  }

  /* ---------- GPS ---------- */
  function iniciarGPS() {
    if (!('geolocation' in navigator) || watchId !== null) return;
    watchId = navigator.geolocation.watchPosition(function (p) {
      pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), en: Date.now() }; posErr = null; pintarLugar();
    }, function (e) { posErr = e.code; pintarLugar(); }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 60000 });
  }
  function pararGPS() { if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }

  /* ---------- Más opciones ---------- */
  function abrirMas() {
    var pf = perfil(), dl = $('#info'); dl.textContent = '';
    var pend = lista.filter(function (c) { return !c.enviada; }).length;
    var ult = lista.reduce(function (m, c) { return Math.max(m, c.enviadaEn || 0); }, 0);
    [['Nombre', pf.nombre], ['Clave', pf.clave], ['Equipo', pf.equipo], ['Lugar', pf.libre ? 'Cualquier lugar' : pf.sitios.map(function (s) { return s.nombre; }).join(', ')],
     ['Horario', pf.horarios.map(function (h) { return h.nombre + ' ' + h.entrada + '–' + h.salida; }).join(' · ') || 'Sin horario'],
     ['Por mandar', String(pend)], ['Último envío', ult ? new Date(ult).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '—'], ['Versión', APP_VERSION]]
      .forEach(function (x) { var dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = x[0]; dd.textContent = x[1] || '—'; dl.appendChild(dt); dl.appendChild(dd); });
    $('#btnInstalar').hidden = !instalarEvt;
    $('#pMas').hidden = false;
  }

  /* ---------- Eventos ---------- */
  $('#acciones').addEventListener('click', function (e) { var b = e.target.closest('button[data-tipo]'); if (b) checar(b.dataset.tipo); });
  $('#btnVincular').addEventListener('click', vincular);
  $('#codigo').addEventListener('keydown', function (e) { if (e.key === 'Enter') vincular(); });
  $('#permGps').addEventListener('click', function () {
    navigator.geolocation.getCurrentPosition(function (p) {
      pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy), en: Date.now() };
      $('#permGps').hidden = true; $('#okGps').hidden = false;
    }, function (e) { if (e.code === 1) toast('No se permitió. Actívala en Ajustes → Ubicación.', 5000); else { $('#permGps').hidden = true; $('#okGps').hidden = false; } }, { enableHighAccuracy: true, timeout: 20000 });
  });
  $('#permNot').addEventListener('click', function () {
    if (!('Notification' in window)) { toast('Este teléfono no acepta avisos.'); return; }
    Notification.requestPermission().then(function (p) { if (p === 'granted') { $('#permNot').hidden = true; $('#okNot').hidden = false; } else toast('Sin avisos no sonará el fin del descanso.', 5000); });
  });
  function instalar() { if (!instalarEvt) return; instalarEvt.prompt(); instalarEvt.userChoice.finally(function () { instalarEvt = null; $('#pasoInstalar').hidden = true; $('#btnInstalar').hidden = true; }); }
  $('#permInst').addEventListener('click', instalar);
  $('#btnInstalar').addEventListener('click', instalar);
  $('#btnEmpezar').addEventListener('click', mostrarPrincipal);
  $('#pill').addEventListener('click', function () { if (!navigator.onLine) toast('Sin señal. Se manda solo cuando vuelva.'); else enviarYa(); });
  $('#btnMas').addEventListener('click', abrirMas);
  $('#btnCerrarMas').addEventListener('click', function () { $('#pMas').hidden = true; });
  $('#btnEnviar').addEventListener('click', function () { $('#pMas').hidden = true; if (!navigator.onLine) toast('Sin señal. Se manda solo cuando vuelva.'); else enviarYa(); });
  $('#btnDesvincular').addEventListener('click', async function () {
    var pend = lista.filter(function (c) { return !c.enviada; }).length;
    if (!window.confirm('¿Desvincular este teléfono?' + (pend ? ' Hay ' + pend + ' checadas sin mandar; se guardan aparte en el teléfono.' : '') + ' Para volver a usarlo necesitarás un código nuevo de R.H.')) return;
    // Lo que no se mandó se aparta (no se mezcla con la siguiente persona) y la tarjeta queda limpia
    var pendientes = lista.filter(function (c) { return !c.enviada; });
    if (pendientes.length && cfg && cfg.perfil) await HPVStore.set('apartadas-' + cfg.perfil.clave, { token: cfg.token, servidor: cfg.servidor, checadas: pendientes });
    await borrarChecadas(); await HPVStore.del('cfg'); location.reload();
  });
  $('#btnOtroCodigo').addEventListener('click', function () { mostrarVincular({}); });
  $('#btnAquiIos').addEventListener('click', function () { aquiEnSafari = true; mostrarVincular({ v: $('#codigo').value, s: servidorPendiente }); });
  $('#btnCopiarCod').addEventListener('click', function () {
    var c = $('#vIosCodigo').textContent, apunta = function () { toast('Apúntalo: ' + c, 6000); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(c).then(function () { toast('Código copiado. Ahora pon el ícono en tu inicio.', 4000); }, apunta);
    else apunta();
  });
  window.addEventListener('online', function () { pintarPill(); enviarYa(); refrescarPerfil(); });
  window.addEventListener('offline', function () { pintarPill(); });
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); instalarEvt = e; if (!$('#pPermisos').hidden) $('#pasoInstalar').hidden = false; });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { pararGPS(); if (recargar) location.reload(); return; }
    if (!$('#pPrincipal').hidden) { iniciarGPS(); tick(); render(); enviarYa(); refrescarPerfil(); }
  });
  setInterval(function () { if (cfg && navigator.onLine && lista.some(function (c) { return !c.enviada; })) enviarYa(); }, 60000);

  /* ---------- Arranque ---------- */
  if ('serviceWorker' in navigator) {
    var tenia = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(function () {});
    navigator.serviceWorker.addEventListener('message', function (e) { if (e.data && e.data.tipo === 'enviado') despues(e.data.r); });
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!tenia) return;
      // Llegó una versión nueva: si no está checando, se recarga ya (sin perder el código escrito)
      if ($('#pPrincipal').hidden && $('#pPermisos').hidden) {
        var c = $('#codigo').value.replace(/\D/g, '');
        if (!$('#pVincular').hidden && c) history.replaceState(null, '', location.pathname + '#v=' + c + (servidorPendiente ? '&s=' + encodeURIComponent(servidorPendiente) : ''));
        location.reload();
      } else recargar = true;
    });
  }
  tick(); setInterval(tick, 1000);
  (async function () {
    try { cfg = await HPVStore.get('cfg'); } catch (e) { cfg = null; }
    var h = leerHash();
    if (h.v || h.s) history.replaceState(null, '', location.pathname + location.search);
    if (h.v && h.s) return mostrarVincular(h);
    if (!cfg || !cfg.token) return mostrarVincular(h);
    lista = await HPVStore.todas();
    HPVStore.limpiar().catch(function () {});
    if (cfg.revocado) return mostrar('pRevocado');
    mostrarPrincipal();
  })();

  window.__checador = { estado: function () { return { cfg: cfg, lista: lista, a: analizar() }; } }; // para pruebas
})();
