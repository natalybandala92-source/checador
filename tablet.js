/* Checador HPV · tablet fija de un sitio: cada quien toca su nombre, pone su NIP, se toma su foto y checa. */
(function () {
  'use strict';
  // El navegador todavía tiene guardada la versión anterior (sin tablet): espera la nueva y recarga (máximo 3 veces)
  if (typeof HPVTablet === 'undefined') {
    var veces = +(sessionStorage.getItem('checador-recargas') || 0);
    if (veces < 3) {
      sessionStorage.setItem('checador-recargas', String(veces + 1));
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('controllerchange', function () { location.reload(); });
        navigator.serviceWorker.register('sw.js').then(function (r) { return r.update(); }).catch(function () {});
      }
      setTimeout(function () { location.reload(); }, 6000);
    }
    return;
  }
  sessionStorage.removeItem('checador-recargas');
  var $ = function (s) { return document.querySelector(s); };
  var DB = HPVTablet;
  var ETQ = { E: 'Entrada', DI: 'Salí a desayunar', DF: 'Regresé del desayuno', CI: 'Salí a comer', CF: 'Regresé de comer', L: 'Llegué a otro lugar', S: 'Salida' };
  var CAPAS = ['tNip', 'tAcc', 'tSalida', 'tDesc', 'tListo', 'tMas'];
  var cfg = null, lista = [], quien = null, nip = '', fotoSesion = null, ocupado = false;
  var stream = null, camPromesa = null, camErr = null, intentos = {}, preguntadas = {}, pendSalida = null, ultimo = null;
  var instalarEvt = null, servidorPendiente = '', recargar = false, idle = null, listoTimer = null, wl = null, refrescando = false, minuto = '';

  /* ---------- Formatos ---------- */
  function partes(ms) { var d = new Date(ms), h = d.getHours(); return { hm: (h % 12 || 12) + ':' + String(d.getMinutes()).padStart(2, '0'), ap: h < 12 ? 'a. m.' : 'p. m.' }; }
  function hora(ms) { var p = partes(ms); return p.hm + ' ' + p.ap; }
  function hoyStr(ms) { return new Date(ms).toDateString(); }
  function offMin() { return -new Date().getTimezoneOffset(); }
  function primerNombre(s) { return String(s || '').split(' ')[0]; }
  function esperar(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function nuevoId() {
    var r = (self.crypto && crypto.randomUUID) ? crypto.randomUUID().replace(/-/g, '').slice(0, 20) : Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
    return 't' + Date.now().toString(36) + r;
  }
  function toast(t, ms) { var e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(function () { e.classList.remove('on'); }, ms || 3500); }
  function mostrar(id) { ['tVincular', 'tPermisos', 'tTablero', 'tRevocado'].forEach(function (p) { $('#' + p).hidden = p !== id; }); }
  async function sha256(s) {
    var b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }

  /* ---------- Personas y su día ---------- */
  function personas() { return (cfg && cfg.tablet && cfg.tablet.personas) || []; }
  function persona(clave) { return personas().filter(function (p) { return p.clave === clave; })[0] || null; }
  function horariosDe(clave) { var p = persona(clave); return (p && p.horarios) || []; }
  // Lo checado en esta tablet + lo que el servidor ya tiene (también lo checado desde su teléfono)
  function eventos(clave) {
    var loc = lista.filter(function (c) { return c.clave === clave; }), ids = {};
    loc.forEach(function (c) { ids[c.id] = 1; if (c.ref) ids[c.ref] = 1; });
    var p = persona(clave), srv = ((p && p.hoy) || []).filter(function (c) { return !ids[c.id]; });
    return loc.filter(function (c) { return c.tipo !== 'ANULAR' && !c.anulada; }).concat(srv).sort(function (a, b) { return a.t - b.t; });
  }
  function sesionActual(clave) {
    var now = Date.now(), desde = now - 20 * 3600000;
    var ss = Jornada.sesiones(eventos(clave).filter(function (c) { return c.t >= desde; }), { offsetMin: offMin() });
    var s = ss[ss.length - 1] || null;
    if (s && !s.S && !s.cerrada && hoyStr(s.inicio) !== hoyStr(now) && now - s.eventos[s.eventos.length - 1].t > 6 * 3600000) return null;
    return s;
  }
  function analizar(clave) {
    var s = sesionActual(clave), r = { st: 'fuera', des: false, com: false, ini: null, entrada: null, salida: null };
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
  function horarioHoy(clave, a) { var ref = a.entrada ? a.entrada.t : Date.now(), d = new Date(ref); return Jornada.elegirHorario(horariosDe(clave), d.getHours() * 60 + d.getMinutes()); }

  /* ---------- Tablero ---------- */
  function pintarTablero() {
    if (!cfg || !cfg.tablet || $('#tTablero').hidden) return;
    $('#sitio').textContent = cfg.tablet.sitio;
    var box = $('#gente'), hoy = hoyStr(Date.now());
    box.textContent = '';
    personas().forEach(function (p) {
      var a = analizar(p.clave), b = document.createElement('button'), cls = 'tile', est = 'Sin checar hoy';
      if (a.st === 'trabajando') { cls += ' dentro'; est = a.entrada ? 'Entró ' + hora(a.entrada.t) : 'Trabajando'; }
      else if (a.st === 'des') { cls += ' pausa'; est = 'En desayuno · ' + hora(a.ini); }
      else if (a.st === 'com') { cls += ' pausa'; est = 'Comiendo · ' + hora(a.ini); }
      else if (a.salida && hoyStr(a.salida.t) === hoy) { cls += ' salio'; est = 'Salió ' + hora(a.salida.t); }
      b.className = cls; b.dataset.clave = p.clave;
      var n = document.createElement('span'); n.className = 'nom'; n.textContent = p.nombre;
      var e = document.createElement('span'); e.className = 'est'; e.appendChild(document.createElement('b')); e.appendChild(document.createTextNode(est));
      b.appendChild(n); b.appendChild(e); box.appendChild(b);
    });
    if (!personas().length) { var v = document.createElement('p'); v.className = 'aviso'; v.textContent = 'No hay personas de ' + cfg.tablet.sitio + ' en el Sheet (hoja Personal, columna Sitio).'; box.appendChild(v); }
    pintarPill(); pintarAviso();
  }
  function pintarPill(estado) {
    var p = $('#pill'); if (!p) return;
    var pend = lista.filter(function (c) { return !c.enviada; }).length, t, c = '';
    if (estado === 'enviando' && pend) { t = 'Mandando ' + pend + '…'; c = 'pend'; }
    else if (!pend) t = 'Todo enviado';
    else if (!navigator.onLine) { t = 'Sin internet · ' + pend + (pend === 1 ? ' guardada' : ' guardadas'); c = 'off'; }
    else { t = pend + ' por mandar'; c = 'pend'; }
    p.className = 'pill ' + c; p.querySelector('span').textContent = t;
  }
  function pintarAviso() {
    var e = $('#avisoTab'), msg = '';
    var pend = lista.filter(function (c) { return !c.enviada && c.tipo !== 'ANULAR'; });
    var mas = pend.reduce(function (m, c) { return Math.min(m, c.guardadaEn || c.t); }, Infinity);
    if (camErr === 'NotAllowedError' || camErr === 'SecurityError') msg = 'La cámara no tiene permiso: las checadas se guardan sin foto. Avísale a R.H.';
    else if (camErr) msg = 'La cámara no funciona: las checadas se guardan sin foto. Avísale a R.H.';
    else if (pend.length && Date.now() - mas > 30 * 60000) msg = 'Hay ' + pend.length + (pend.length === 1 ? ' checada guardada que no se ha podido mandar' : ' checadas guardadas que no se han podido mandar') + '. Revisa el wifi de la tablet.';
    e.textContent = msg; e.hidden = !msg;
  }

  /* ---------- Capas y tiempo sin tocar ---------- */
  function hayCapa() { return CAPAS.some(function (id) { return !$('#' + id).hidden; }); }
  function tocar() { clearTimeout(idle); idle = setTimeout(cerrarTodo, 40000); }
  function cerrarTodo() {
    clearTimeout(idle); clearTimeout(listoTimer);
    CAPAS.forEach(function (id) { $('#' + id).hidden = true; });
    camaraOff(); quien = null; nip = ''; fotoSesion = null; pendSalida = null; ultimo = null;
    if (recargar) { location.reload(); return; }
    pintarTablero();
  }

  /* ---------- Cámara ---------- */
  async function abrirCamara() {
    $('#camSin').hidden = true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { camErr = 'sin-camara'; $('#camSin').hidden = false; pintarAviso(); return; }
    try {
      var s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      if ($('#tNip').hidden) { s.getTracks().forEach(function (t) { t.stop(); }); return; } // ya se cerró
      stream = s; camErr = null;
      var v = $('#cam'); v.srcObject = s;
      try { await v.play(); } catch (e) { /* autoplay */ }
    } catch (e) { camErr = (e && e.name) || 'error'; $('#camSin').hidden = false; }
    pintarAviso();
  }
  function camaraOn() { if (!camPromesa) camPromesa = abrirCamara(); return camPromesa; }
  function camaraOff() {
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    stream = null; camPromesa = null;
    var v = $('#cam'); if (v) v.srcObject = null;
  }
  async function tomarFoto() {
    await Promise.race([camaraOn(), esperar(2500)]);
    var v = $('#cam');
    for (var i = 0; i < 20 && stream && !(v.videoWidth && v.readyState >= 2); i++) await esperar(100);
    if (!stream || !v.videoWidth) return null;
    var w = 320, h = Math.round(v.videoHeight * w / v.videoWidth), cv = $('#lienzo');
    cv.width = w; cv.height = h;
    try { cv.getContext('2d').drawImage(v, 0, 0, w, h); return cv.toDataURL('image/jpeg', 0.6); } catch (e) { return null; }
  }

  /* ---------- NIP ---------- */
  function abrirNip(clave) {
    var p = persona(clave); if (!p) return;
    if (!p.nipH) { toast(primerNombre(p.nombre) + ': todavía no tienes NIP. Pídeselo a R.H.; mientras, checa en tu teléfono.', 6000); return; }
    var bl = intentos[clave];
    if (bl && bl.hasta > Date.now()) { toast('Demasiados intentos. Espera ' + Math.ceil((bl.hasta - Date.now()) / 60000) + ' min o pide tu NIP a R.H.', 5000); return; }
    quien = clave; nip = ''; fotoSesion = null;
    $('#nNombre').textContent = p.nombre; $('#nErr').textContent = ''; pintarPuntos();
    $('#tNip').hidden = false; tocar(); camaraOn();
  }
  function pintarPuntos() { Array.prototype.forEach.call($('#puntos').querySelectorAll('i'), function (x, i) { x.classList.toggle('on', i < nip.length); }); }
  async function tecla(k) {
    tocar();
    if (k === 'x') { cerrarTodo(); return; }
    if (k === 'b') { nip = nip.slice(0, -1); pintarPuntos(); return; }
    if (nip.length >= 4 || !quien) return;
    nip += k; pintarPuntos(); $('#nErr').textContent = '';
    if (nip.length < 4) return;
    var clave = quien, p = persona(clave), h;
    try { h = await sha256(cfg.tablet.sal + ':' + clave + ':' + nip); } catch (e) { $('#nErr').textContent = 'Esta tablet no puede revisar el NIP (abre el checador desde su dirección https).'; nip = ''; pintarPuntos(); return; }
    if (quien !== clave) return;
    if (h !== p.nipH) {
      var x = intentos[clave] = intentos[clave] || { n: 0 }; x.n++;
      nip = ''; var pts = $('#puntos'); pts.classList.remove('mal'); void pts.offsetWidth; pts.classList.add('mal'); pintarPuntos();
      if (x.n >= 5) { x.hasta = Date.now() + 120000; x.n = 0; cerrarTodo(); toast('Demasiados intentos. Espera 2 minutos o pide tu NIP a R.H.', 6000); return; }
      $('#nErr').textContent = 'NIP incorrecto. Intenta otra vez.';
      return;
    }
    delete intentos[clave];
    $('#nTxt').textContent = 'Un momento…';
    fotoSesion = await tomarFoto();
    $('#nTxt').textContent = 'Escribe tu NIP';
    camaraOff();
    if (quien !== clave) return;
    $('#tNip').hidden = true;
    if (revisarSalidaPendiente(clave)) return;
    abrirAcciones(clave);
  }

  /* ---------- Qué quiere checar ---------- */
  function abrirAcciones(clave) {
    var p = persona(clave), a = analizar(clave), H = horarioHoy(clave, a), hoy = hoyStr(Date.now());
    quien = clave;
    $('#aNombre').textContent = 'Hola, ' + primerNombre(p.nombre);
    var est = 'Todavía no checas hoy.';
    if (a.st === 'trabajando') est = a.entrada ? 'Entraste a las ' + hora(a.entrada.t) + '.' : 'Estás trabajando.';
    else if (a.st === 'des') est = 'Estás en tu desayuno desde las ' + hora(a.ini) + '.';
    else if (a.st === 'com') est = 'Estás en tu comida desde las ' + hora(a.ini) + '.';
    else if (a.salida && hoyStr(a.salida.t) === hoy) est = 'Saliste a las ' + hora(a.salida.t) + '.';
    $('#aEstado').textContent = est;
    var box = $('#aBotones'); box.textContent = '';
    var mk = function (tipo, t, c) { var b = document.createElement('button'); b.className = 'btn ' + c; b.textContent = t; b.dataset.tipo = tipo; return b; };
    if (a.st === 'fuera') box.appendChild(mk('E', a.salida && hoyStr(a.salida.t) === hoy ? 'Volver a entrar' : 'Registrar entrada', 'primario grande'));
    else if (a.st === 'des') box.appendChild(mk('DF', 'Regresé del desayuno', 'primario grande'));
    else if (a.st === 'com') box.appendChild(mk('CF', 'Regresé de comer', 'primario grande'));
    else {
      var pd = !a.des && (!H || H.desMin > 0), pc = !a.com && (!H || H.comMin > 0);
      if (pd || pc) {
        var duo = document.createElement('div'); duo.className = pd && pc ? 'duo' : 'acciones';
        if (pd) duo.appendChild(mk('DI', 'Salgo a desayunar', 'sec'));
        if (pc) duo.appendChild(mk('CI', 'Salgo a comer', 'sec'));
        box.appendChild(duo);
      }
      box.appendChild(mk('S', 'Registrar salida', 'salida grande'));
    }
    $('#tAcc').hidden = false; tocar();
  }
  async function elegir(tipo) {
    var clave = quien; if (!clave || ocupado) return;
    if (tipo === 'S') {
      var falt = descansosFaltantes(clave);
      if (falt.length) { $('#tAcc').hidden = true; abrirDescansos(clave, falt); return; }
    }
    $('#tAcc').hidden = true;
    await checar(clave, tipo, {});
  }
  async function checar(clave, tipo, extra) {
    if (ocupado) return; ocupado = true;
    try {
      var c = { id: nuevoId(), clave: clave, tipo: tipo, t: Date.now(), enviada: false, guardadaEn: Date.now() };
      if (fotoSesion) { c.foto = fotoSesion; fotoSesion = null; }
      if (extra && extra.noTomo && extra.noTomo.length) c.noTomo = extra.noTomo;
      await DB.guardar(c);
      lista = await DB.todas();
      ultimo = { id: c.id, clave: clave, hasta: Date.now() + 60000 };
      mostrarListo(clave, c);
      pedirEnvio();
    } catch (e) {
      cerrarTodo(); toast('No se pudo guardar. Vuelve a intentarlo.', 5000);
    } finally { ocupado = false; }
  }
  function mostrarListo(clave, c) {
    var p = persona(clave);
    $('#lTitulo').textContent = '¡Listo, ' + primerNombre(p && p.nombre) + '!';
    $('#lQue').textContent = ETQ[c.tipo] + ' · ' + hora(c.t);
    $('#lTxt').textContent = c.foto ? 'Quedó registrada con tu foto.' : 'Quedó registrada (sin foto).';
    $('#tListo').hidden = false; tocar();
    clearTimeout(listoTimer); listoTimer = setTimeout(cerrarTodo, 7000);
    pintarTablero();
  }
  async function deshacer() {
    var u = ultimo; ultimo = null; clearTimeout(listoTimer);
    var c = u && Date.now() < u.hasta ? lista.filter(function (x) { return x.id === u.id; })[0] : null;
    if (!c || c.anulada) { cerrarTodo(); return; }
    c.anulada = true; c.anuladaEn = Date.now();
    if (!c.enviada) { c.enviada = true; delete c.foto; } // si no se ha mandado, ya no se manda
    await DB.guardar(c);
    await DB.guardar({ id: 'x' + c.id.slice(1), clave: c.clave, tipo: 'ANULAR', ref: c.id, t: Date.now(), enviada: false, guardadaEn: Date.now() });
    lista = await DB.todas();
    var p = persona(c.clave);
    cerrarTodo();
    toast('Se deshizo: ' + primerNombre(p && p.nombre) + ' · ' + ETQ[c.tipo] + ' ' + hora(c.t) + '.', 4500);
    pedirEnvio();
  }

  /* ---------- Descansos que no registró (al checar la salida) ---------- */
  var NOM_DESC = { desayuno: 'tu desayuno', comida: 'tu comida', descanso: 'algún descanso' };
  function contextoDescanso(clave) {
    var s = sesionActual(clave); if (!s || !s.E) return null;
    var ya = {}; s.eventos.forEach(function (c) { ya[c.tipo] = 1; });
    var d = new Date(s.E.t), H = Jornada.elegirHorario(horariosDe(clave), d.getHours() * 60 + d.getMinutes());
    return { s: s, ya: ya, H: H, min: (Date.now() - s.E.t) / 60000 };
  }
  function descansosFaltantes(clave) { var x = contextoDescanso(clave); return x ? Jornada.descansosDebidos(x.H, x.min, x.ya) : []; }
  function hhmmInput(ms) { var d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function abrirDescansos(clave, falt) {
    var x = contextoDescanso(clave), now = Date.now(), e0 = x.s.E.t, cinco = 5 * 60000;
    $('#dsIntro').textContent = primerNombre(persona(clave).nombre) + ', hoy no registraste ' + falt.map(function (f) { return NOM_DESC[f.k]; }).join(' ni ') + '. Cuéntanos antes de registrar tu salida.';
    var box = $('#dsFilas'); box.textContent = '';
    falt.forEach(function (f) {
      var sug = f.k === 'desayuno' ? e0 + 2 * 3600000 : e0 + (now - e0) / 2;
      sug = Math.min(sug, now - f.dur * 60000 - cinco); sug = Math.max(sug, e0 + cinco); sug = Math.round(sug / cinco) * cinco;
      var fs = document.createElement('fieldset'); fs.className = 'dfila'; fs.dataset.k = f.k; fs.dataset.ini = f.ini; fs.dataset.fin = f.fin;
      var durs = [15, 30, 45, 60, 90]; if (durs.indexOf(f.dur) < 0) durs.push(f.dur); durs.sort(function (a, b) { return a - b; });
      fs.innerHTML = '<legend>¿Tomaste ' + NOM_DESC[f.k] + '?</legend>' +
        '<div class="sino"><button type="button" class="btn sec" data-r="si">Sí</button><button type="button" class="btn sec" data-r="no">No ' + (f.k === 'descanso' ? 'descansé' : f.k === 'comida' ? 'la tomé' : 'lo tomé') + '</button></div>' +
        '<div class="dhora" hidden><label>¿A qué hora ' + (f.k === 'desayuno' ? 'saliste a desayunar' : f.k === 'comida' ? 'saliste a comer' : 'empezó') + '?<input type="time" value="' + hhmmInput(sug) + '"></label>' +
        '<label>¿Cuánto duró?<select>' + durs.map(function (m) { return '<option value="' + m + '"' + (m === f.dur ? ' selected' : '') + '>' + (m < 60 ? m + ' min' : (m / 60) + ' h') + '</option>'; }).join('') + '</select></label></div>';
      box.appendChild(fs);
    });
    $('#dsErr').textContent = '';
    $('#tDesc').hidden = false; tocar();
  }
  $('#dsFilas').addEventListener('click', function (ev) {
    var b = ev.target.closest('button[data-r]'); if (!b) return;
    var fs = b.closest('fieldset'); fs.dataset.r = b.dataset.r;
    fs.querySelectorAll('button[data-r]').forEach(function (x) { x.classList.toggle('on', x === b); });
    fs.querySelector('.dhora').hidden = b.dataset.r !== 'si';
    $('#dsErr').textContent = '';
  });
  async function guardarDescansos() {
    var clave = quien, x = clave && contextoDescanso(clave), err = $('#dsErr'), now = Date.now();
    if (!x) { cerrarTodo(); return; }
    var noTomo = [], nuevos = [], fs = Array.prototype.slice.call($('#dsFilas').querySelectorAll('fieldset'));
    for (var i = 0; i < fs.length; i++) {
      var f = fs[i], k = f.dataset.k;
      if (!f.dataset.r) { err.textContent = 'Contesta si tomaste ' + NOM_DESC[k] + '.'; return; }
      if (f.dataset.r === 'no') { noTomo.push(k); continue; }
      var v = f.querySelector('input').value, dur = +f.querySelector('select').value;
      if (!/^\d{1,2}:\d{2}$/.test(v)) { err.textContent = 'Escribe a qué hora fue ' + NOM_DESC[k] + '.'; return; }
      var d = new Date(now); d.setHours(+v.split(':')[0], +v.split(':')[1], 0, 0);
      var ini = d.getTime(); if (ini > now) ini -= 86400000;
      if (ini < x.s.E.t || ini + dur * 60000 > now) { err.textContent = (k === 'desayuno' ? 'Tu desayuno' : k === 'comida' ? 'Tu comida' : 'Tu descanso') + ' tiene que quedar entre tu entrada (' + hora(x.s.E.t) + ') y ahora.'; return; }
      nuevos.push({ id: nuevoId(), clave: clave, tipo: f.dataset.ini, t: ini, enviada: false, despues: true, guardadaEn: now });
      nuevos.push({ id: nuevoId(), clave: clave, tipo: f.dataset.fin, t: ini + dur * 60000, enviada: false, despues: true, guardadaEn: now });
    }
    for (var j = 0; j < nuevos.length; j++) await DB.guardar(nuevos[j]);
    lista = await DB.todas();
    $('#tDesc').hidden = true;
    await checar(clave, 'S', { noTomo: noTomo });
  }

  /* ---------- Salida que faltó de otro día ---------- */
  function fechaClave(ms) { var d = new Date(ms); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function salidaPendiente(clave) {
    var h0 = new Date(); h0.setHours(0, 0, 0, 0); h0 = h0.getTime();
    var ss = Jornada.sesiones(eventos(clave).filter(function (c) { return c.t < h0 && c.t >= h0 - 8 * 86400000; }), { offsetMin: offMin() });
    var s = ss[ss.length - 1];
    if (!s || s.S || !s.E) return null;
    var ult = s.eventos[s.eventos.length - 1], key = clave + ':' + fechaClave(s.E.t);
    if (Date.now() - ult.t < 6 * 3600000 || preguntadas[key]) return null;
    return { clave: clave, s: s, ult: ult, key: key, ayer: fechaClave(h0 - 43200000) === fechaClave(s.E.t) };
  }
  function revisarSalidaPendiente(clave) {
    var p = salidaPendiente(clave); if (!p) return false;
    pendSalida = p;
    var dia = p.ayer ? 'Ayer' : 'El ' + new Date(p.s.E.t).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
    $('#sTxt').textContent = primerNombre(persona(clave).nombre) + ': ' + dia.toLowerCase() + ' registraste tu entrada a las ' + hora(p.s.E.t) + ' pero no tu salida.' +
      (p.ult.tipo !== 'E' ? ' Tu última checada fue «' + ETQ[p.ult.tipo] + '» a las ' + hora(p.ult.t) + '.' : '');
    var d = new Date(p.s.E.t), H = Jornada.elegirHorario(horariosDe(clave), d.getHours() * 60 + d.getMinutes());
    $('#sHora').value = H && H.sal < 1440 ? String(Math.floor(H.sal / 60)).padStart(2, '0') + ':' + String(H.sal % 60).padStart(2, '0') : '';
    $('#sErr').textContent = '';
    $('#tSalida').hidden = false; tocar();
    return true;
  }
  async function guardarSalidaPendiente() {
    var p = pendSalida, v = $('#sHora').value, err = $('#sErr');
    if (!p) { cerrarTodo(); return; }
    if (!/^\d{1,2}:\d{2}$/.test(v)) { err.textContent = 'Escribe la hora en que saliste.'; return; }
    var d = new Date(p.s.E.t); d.setHours(+v.split(':')[0], +v.split(':')[1], 0, 0);
    var t = d.getTime();
    if (t <= p.ult.t && t + 86400000 - p.s.E.t < 18 * 3600000 && t + 86400000 < Date.now()) t += 86400000; // salió después de medianoche
    if (t <= p.ult.t) { err.textContent = 'Tiene que ser después de las ' + hora(p.ult.t) + ', tu última checada de ese día.'; return; }
    if (t > Date.now()) { err.textContent = 'Esa hora todavía no pasa.'; return; }
    await DB.guardar({ id: nuevoId(), clave: p.clave, tipo: 'S', t: t, enviada: false, despues: true, guardadaEn: Date.now() });
    preguntadas[p.key] = 1; await DB.set('salidaPreg', preguntadas);
    lista = await DB.todas(); pendSalida = null; $('#tSalida').hidden = true;
    toast('Tu salida de ' + (p.ayer ? 'ayer' : 'ese día') + ' quedó a las ' + hora(t) + '.', 4000);
    pedirEnvio();
    abrirAcciones(p.clave);
  }
  async function sinSalidaPendiente() {
    var p = pendSalida; pendSalida = null; $('#tSalida').hidden = true;
    if (!p) { cerrarTodo(); return; }
    preguntadas[p.key] = 1; await DB.set('salidaPreg', preguntadas);
    toast('Está bien. R.H. lo revisará contigo.', 3500);
    abrirAcciones(p.clave);
  }

  /* ---------- Envío y datos del sitio ---------- */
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
    try { r = await DB.enviar(); } catch (e) { r = { ok: false, error: 'red' }; }
    await despues(r);
    if (r && r.ok && r.enviadas) setTimeout(function () { refrescar(true); }, 1500);
  }
  async function despues(r) {
    cfg = await DB.get('cfg'); lista = await DB.todas();
    if ((r && r.error === 'token') || (cfg && cfg.revocado)) { cerrarTodo(); mostrar('tRevocado'); return; }
    pintarTablero();
  }
  async function refrescar(forzar) {
    if (!cfg || !cfg.token || cfg.revocado || !navigator.onLine || refrescando) return;
    if (!forzar && cfg.tabletEn && Date.now() - cfg.tabletEn < 5 * 60000) return;
    refrescando = true;
    try {
      var j = await DB.post(cfg.servidor, { accion: 'tablet', token: cfg.token, version: APP_VERSION });
      if (j && j.ok && j.tablet) {
        cfg = (await DB.get('cfg')) || cfg;
        cfg.tablet = j.tablet; cfg.tabletEn = Date.now();
        if (j.serverTime) cfg.reloj = { desfaseMin: Math.round((Date.now() - j.serverTime) / 60000), en: Date.now() };
        await DB.set('cfg', cfg);
        pintarTablero();
      } else if (j && j.error === 'token') { cfg.revocado = true; await DB.set('cfg', cfg); cerrarTodo(); mostrar('tRevocado'); }
    } catch (e) { /* sin red: luego */ } finally { refrescando = false; }
  }

  /* ---------- Vincular la tablet ---------- */
  function leerHash() {
    var h = location.hash.replace(/^#/, ''), o = {};
    h.split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
    var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(o.s || ''); // solo para pruebas en la computadora
    return { v: (o.v || '').replace(/\D/g, '').slice(0, 6), s: /^https:\/\/script\.google(usercontent)?\.com\//.test(o.s || '') || local ? o.s : '' };
  }
  function describir() { var m = navigator.userAgent.match(/\(([^)]+)\)/); return ('Tablet · ' + (m ? m[1] : navigator.userAgent)).slice(0, 110); }
  function mostrarVincular(h) {
    mostrar('tVincular');
    servidorPendiente = (h && h.s) || (cfg && cfg.servidor) || ((window.CHECADOR_CONFIG || {}).servidor || '');
    if (h && h.v) $('#codigo').value = h.v;
    $('#vVer').textContent = 'Versión ' + APP_VERSION;
    if (cfg && cfg.tablet && !cfg.revocado) $('#vTxt').textContent = 'Esta tablet es de ' + cfg.tablet.sitio + '. Si vinculas otro código, quedará para el sitio de ese código.';
    else if (h && h.v) $('#vTxt').textContent = 'El código ya está escrito. Toca Vincular.';
    if (esIOS() && esApp()) $('#vTxt').textContent = 'En iPad el checador se usa en Safari, no desde un ícono de inicio. Abre Safari, escanea el QR y vincúlala ahí.';
  }
  async function vincular() {
    var err = $('#vErr'), btn = $('#btnVincular'), codigo = $('#codigo').value.replace(/\D/g, '');
    err.textContent = '';
    if (codigo.length !== 6) { err.textContent = 'El código tiene 6 números.'; return; }
    if (!servidorPendiente) { err.textContent = 'Abre el enlace del QR que generó R.H.'; return; }
    if (!navigator.onLine) { err.textContent = 'Para vincular hace falta internet una vez. Conecta la tablet al wifi.'; return; }
    btn.disabled = true; btn.textContent = 'Vinculando…';
    try {
      var j = await DB.post(servidorPendiente, { accion: 'vincular', tipo: 'tablet', codigo: codigo, dispositivo: describir(), version: APP_VERSION });
      if (!j || !j.ok || !j.tablet) { err.textContent = (j && j.mensaje) || 'No se pudo vincular.'; return; }
      cfg = { token: j.token, servidor: servidorPendiente, tablet: j.tablet, tabletEn: Date.now(), vinculado: Date.now() };
      if (j.serverTime) cfg.reloj = { desfaseMin: Math.round((Date.now() - j.serverTime) / 60000), en: Date.now() };
      await DB.set('cfg', cfg);
      lista = await DB.todas();
      mostrarPermisos();
      pedirEnvio(); // lo que se haya quedado guardado de antes
    } catch (e) {
      err.textContent = 'No hubo conexión con el servidor. Revisa el wifi e intenta otra vez.';
    } finally { btn.disabled = false; btn.textContent = 'Vincular'; }
  }
  // iPad (que se presenta como Mac con pantalla táctil) o iPhone
  function esIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function esApp() { return navigator.standalone === true || !!(window.matchMedia && matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches); }
  function mostrarPermisos() {
    mostrar('tPermisos');
    $('#hola').textContent = 'Tablet de ' + cfg.tablet.sitio + ' lista';
    if (esIOS()) {
      // En iPad, desde Safari: la cámara de las apps de inicio falla y vuelve a pedir permiso
      $('#pasoInstalar').hidden = true; $('#pasoFijar').hidden = true; $('#pasosIpad').hidden = false;
      $('#pasosTxt').textContent = 'Para dejarla en la pared:';
      if (navigator.permissions) navigator.permissions.query({ name: 'camera' }).then(function (st) { if (st.state === 'granted') { $('#permCam').hidden = true; $('#okCam').hidden = false; } }).catch(function () {});
      return;
    }
    if (navigator.permissions) navigator.permissions.query({ name: 'camera' }).then(function (s) { if (s.state === 'granted') { $('#permCam').hidden = true; $('#okCam').hidden = false; } }).catch(function () {});
    var app = window.matchMedia && matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
    $('#pasoInstalar').hidden = !instalarEvt && !app;
    if (app) { $('#permInst').hidden = true; $('#okInst').hidden = false; }
  }
  function mostrarTablero() {
    mostrar('tTablero');
    pintarTablero(); enviarYa(); refrescar(); pantallaEncendida();
  }
  async function pantallaEncendida() {
    try {
      if ('wakeLock' in navigator && !wl && document.visibilityState === 'visible') {
        wl = await navigator.wakeLock.request('screen');
        wl.addEventListener('release', function () { wl = null; });
      }
    } catch (e) { wl = null; }
  }

  /* ---------- Más opciones ---------- */
  function abrirMas() {
    var dl = $('#info'); dl.textContent = '';
    var pend = lista.filter(function (c) { return !c.enviada; }).length;
    var ult = lista.reduce(function (m, c) { return Math.max(m, c.enviadaEn || 0); }, 0);
    var f = function (ms) { return ms ? new Date(ms).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '—'; };
    [['Sitio', cfg.tablet.sitio], ['Personas', String(personas().length)], ['Sin NIP', personas().filter(function (p) { return !p.nipH; }).map(function (p) { return p.nombre; }).join(', ') || 'Nadie'],
     ['Por mandar', String(pend)], ['Último envío', f(ult)], ['Lista actualizada', f(cfg.tabletEn)], ['Cámara', camErr ? 'No funciona (' + camErr + ')' : 'Bien'], ['Versión', APP_VERSION]]
      .forEach(function (x) { var dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = x[0]; dd.textContent = x[1] || '—'; dl.appendChild(dt); dl.appendChild(dd); });
    $('#tMas').hidden = false; tocar();
  }

  /* ---------- Eventos ---------- */
  $('#gente').addEventListener('click', function (e) { var b = e.target.closest('button[data-clave]'); if (b && !hayCapa()) abrirNip(b.dataset.clave); });
  $('#teclado').addEventListener('click', function (e) { var b = e.target.closest('button[data-k]'); if (b) tecla(b.dataset.k); });
  $('#aBotones').addEventListener('click', function (e) { var b = e.target.closest('button[data-tipo]'); if (b) elegir(b.dataset.tipo); });
  $('#aCancelar').addEventListener('click', cerrarTodo);
  $('#lDeshacer').addEventListener('click', deshacer);
  $('#lListo').addEventListener('click', cerrarTodo);
  $('#btnDsGuardar').addEventListener('click', guardarDescansos);
  $('#btnDsCancelar').addEventListener('click', cerrarTodo);
  $('#btnSGuardar').addEventListener('click', guardarSalidaPendiente);
  $('#btnSNo').addEventListener('click', sinSalidaPendiente);
  $('#sHora').addEventListener('input', function () { $('#sErr').textContent = ''; });
  document.addEventListener('pointerdown', function () { if (hayCapa()) tocar(); }, true);
  document.addEventListener('keydown', function (e) { // teclado físico (o pruebas)
    if ($('#tNip').hidden) return;
    if (/^\d$/.test(e.key)) tecla(e.key); else if (e.key === 'Backspace') tecla('b'); else if (e.key === 'Escape') tecla('x');
  });
  $('#btnVincular').addEventListener('click', vincular);
  $('#codigo').addEventListener('keydown', function (e) { if (e.key === 'Enter') vincular(); });
  $('#permCam').addEventListener('click', function () {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('Esta tablet no tiene cámara disponible.'); return; }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false }).then(function (s) {
      s.getTracks().forEach(function (t) { t.stop(); }); camErr = null; $('#permCam').hidden = true; $('#okCam').hidden = false;
    }, function (e) { camErr = (e && e.name) || 'error'; toast('No se permitió la cámara. Actívala en Ajustes → Aplicaciones → Chrome → Permisos.', 6000); });
  });
  $('#permInst').addEventListener('click', function () {
    if (!instalarEvt) { toast('En Chrome toca ⋮ → Instalar app (o Agregar a pantalla principal).', 6000); return; }
    instalarEvt.prompt(); instalarEvt.userChoice.finally(function () { instalarEvt = null; $('#permInst').hidden = true; $('#okInst').hidden = false; });
  });
  $('#btnEmpezar').addEventListener('click', mostrarTablero);
  $('#pill').addEventListener('click', function () { if (!navigator.onLine) toast('Sin internet. Se manda solo cuando vuelva.'); else enviarYa(); });
  $('#btnMas').addEventListener('click', abrirMas);
  $('#btnCerrarMas').addEventListener('click', cerrarTodo);
  $('#btnEnviar').addEventListener('click', function () { cerrarTodo(); if (!navigator.onLine) toast('Sin internet. Se manda solo cuando vuelva.'); else enviarYa(); });
  $('#btnActualizar').addEventListener('click', function () { cerrarTodo(); if (!navigator.onLine) toast('Sin internet.'); else { refrescar(true); toast('Actualizando…', 2000); } });
  $('#btnDesvincular').addEventListener('click', async function () {
    var pend = lista.filter(function (c) { return !c.enviada; }).length;
    if (!window.confirm('¿Desvincular esta tablet?' + (pend ? ' Hay ' + pend + ' checadas sin mandar; se quedan guardadas y se mandan al volver a vincularla.' : '') + ' Para volver a usarla necesitarás un código nuevo de R.H.')) return;
    await DB.del('cfg'); location.reload();
  });
  $('#btnOtroCodigo').addEventListener('click', function () { mostrarVincular({}); });
  window.addEventListener('online', function () { pintarPill(); enviarYa(); refrescar(); });
  window.addEventListener('offline', function () { pintarPill(); });
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); instalarEvt = e; if (!$('#tPermisos').hidden) $('#pasoInstalar').hidden = false; });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { camaraOff(); return; }
    if (!$('#tTablero').hidden) { pantallaEncendida(); pintarTablero(); enviarYa(); refrescar(); }
  });
  setInterval(function () { if (cfg && navigator.onLine && lista.some(function (c) { return !c.enviada; })) enviarYa(); }, 60000);
  setInterval(function () { if (cfg && !$('#tTablero').hidden) refrescar(); }, 60000);

  /* ---------- Reloj ---------- */
  function tick() {
    var now = Date.now(), p = partes(now);
    document.querySelectorAll('[data-reloj]').forEach(function (e) {
      if (e.dataset.v === p.hm + p.ap) return;
      e.dataset.v = p.hm + p.ap; e.textContent = p.hm;
      var s = document.createElement('small'); s.textContent = p.ap; e.appendChild(s);
    });
    var f = $('#fecha'), fs = new Date(now).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
    fs = fs.charAt(0).toUpperCase() + fs.slice(1);
    if (f.textContent !== fs) f.textContent = fs;
    if (minuto !== p.hm) { minuto = p.hm; if (cfg && !hayCapa()) pintarTablero(); }
  }

  /* ---------- Arranque ---------- */
  if ('serviceWorker' in navigator) {
    var tenia = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(function () {});
    navigator.serviceWorker.addEventListener('message', function (e) { if (e.data && e.data.tipo === 'enviado-tablet') despues(e.data.r); });
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!tenia) return;
      // Versión nueva: se recarga cuando nadie esté checando
      if (!hayCapa() && $('#tPermisos').hidden) {
        var c = $('#codigo').value.replace(/\D/g, '');
        if (!$('#tVincular').hidden && c) history.replaceState(null, '', location.pathname + '#v=' + c + (servidorPendiente ? '&s=' + encodeURIComponent(servidorPendiente) : ''));
        location.reload();
      } else recargar = true;
    });
  }
  tick(); setInterval(tick, 1000);
  (async function () {
    try { cfg = await DB.get('cfg'); } catch (e) { cfg = null; }
    var h = leerHash();
    if (h.v || h.s) history.replaceState(null, '', location.pathname + location.search);
    if (h.v && h.s) return mostrarVincular(h);
    if (!cfg || !cfg.token || !cfg.tablet) return mostrarVincular(h);
    lista = await DB.todas();
    try { preguntadas = (await DB.get('salidaPreg')) || {}; } catch (e) { preguntadas = {}; }
    DB.limpiar().catch(function () {});
    if (cfg.revocado) return mostrar('tRevocado');
    mostrarTablero();
  })();

  window.__tablet = { estado: function () { return { cfg: cfg, lista: lista, camErr: camErr }; } }; // para pruebas
})();
