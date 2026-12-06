/* =====================================================================
   CHECADOR HPV · Hidropool Vallarta · servidor v1.0
   Cómo se instala (detalle en la guía):
   1. Borra lo que trae este editor y pega TODO este archivo. Guarda (💾).
   2. Arriba elige la función "instalar" y toca ▶ Ejecutar. Acepta los permisos.
   3. Implementar → Nueva implementación → Aplicación web.
      Ejecutar como: Yo · Quién tiene acceso: Cualquier usuario.
   4. Copia la dirección que termina en /exec y pégala en la hoja Config.
   No cambies nada más de este archivo: si algo falla, avísale a Claude.
   ===================================================================== */

/* Jornada · Checador HPV (Hidropool)
   Convierte checadas (entrada, descansos, salida) en días para la nómina.
   Sin dependencias. Corre en Google Apps Script, en el navegador y en Node. */
var Jornada = (function () {
  'use strict';

  var TIPOS = {
    E: 'Entrada',
    DI: 'Salió a desayunar',
    DF: 'Regresó del desayuno',
    CI: 'Salió a comer',
    CF: 'Regresó de comer',
    L: 'Llegó a otro lugar',
    S: 'Salida'
  };

  var DEFAULTS = {
    toleranciaMin: 10,       // minutos de gracia antes de contar retardo
    minExtraMin: 30,         // menos de esto después de su hora de salida no cuenta como extra
    redondeoExtraH: 0.5,     // las horas extra se redondean hacia abajo a este múltiplo
    horasDobleTurno: 6,      // con tantas horas extra o más se sugiere doble turno
    margenDescansoMin: 5,    // tolerancia antes de avisar que se pasó en el descanso
    sinChecadaEsFalta: false, // día de trabajo sin checadas: false = en blanco, true = falta
    offsetMin: -360,         // hora del centro de México (UTC-6, sin horario de verano)
    duplicadoMin: 15,        // mismo tipo de checada dentro de este tiempo = toque repetido
    maxJornadaH: 18          // una entrada sin salida se cierra sola después de esto
  };

  var DIAS = { dom: 0, lun: 1, mar: 2, mie: 3, jue: 4, vie: 5, sab: 6 };

  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d === undefined ? 0 : d); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function sinAcentos(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/[áàä]/g, 'a').replace(/[éèë]/g, 'e').replace(/[íìï]/g, 'i')
      .replace(/[óòö]/g, 'o').replace(/[úùü]/g, 'u').replace(/ñ/g, 'n');
  }

  // ---- Horas y fechas locales ----
  function local(ms, off) {
    var d = new Date(ms + off * 60000);
    return { fecha: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes(), dow: d.getUTCDay() };
  }
  function medianoche(fecha, off) {
    var p = String(fecha).split('-');
    return Date.UTC(+p[0], +p[1] - 1, +p[2]) - off * 60000;
  }
  function hhmm(ms, off) { var d = new Date(ms + off * 60000); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
  function sumarDias(fecha, n) {
    var p = String(fecha).split('-'); var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
    return d.toISOString().slice(0, 10);
  }
  function dowDe(fecha) { var p = String(fecha).split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay(); }

  // "06:30", "6:30", "6.30", "6:30 p.m.", "18:00:00" → minutos desde medianoche
  function parseHM(s) {
    if (s === null || s === undefined || s === '') return null;
    if (typeof s === 'number') return (s >= 0 && s < 1) ? Math.round(s * 1440) : null;
    var t = sinAcentos(s).trim();
    var m = t.match(/^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?$/);
    if (!m) return null;
    var h = +m[1], mi = +(m[2] || 0);
    if (m[3]) { var pm = m[3].charAt(0) === 'p'; if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
    if (h > 24 || mi > 59) return null;
    return h * 60 + mi;
  }

  // "sáb, dom" · "sabado y domingo" · "mar/mié" → [6, 0]
  function parseDias(s) {
    var out = [];
    sinAcentos(s).split(/[^a-z]+/).forEach(function (w) {
      if (w.length < 2) return;
      var k = w.slice(0, 3);
      if (k === 'mi') k = 'mie';
      if (DIAS.hasOwnProperty(k) && out.indexOf(DIAS[k]) < 0) out.push(DIAS[k]);
    });
    return out;
  }

  // Varias opciones separadas por "/" o " o ": "Hotel matutino / Hotel vespertino"
  function opciones(s) {
    return String(s == null ? '' : s).split(/\s*\/\s*|\s+o\s+|\s*;\s*/).map(function (x) { return x.trim(); }).filter(Boolean);
  }

  function horario(h) {
    if (!h) return null;
    var ent = parseHM(h.entrada), sal = parseHM(h.salida);
    if (ent === null || sal === null) return null;
    var dur = sal - ent; if (dur <= 0) dur += 1440;
    return { nombre: h.nombre || '', ent: ent, sal: ent + dur, dur: dur, desMin: num(h.desayunoMin), comMin: num(h.comidaMin) };
  }
  // De varios horarios posibles, el que empieza más cerca de su hora de entrada
  function elegirHorario(lista, entMin) {
    var hs = (lista || []).map(horario).filter(Boolean);
    if (!hs.length) return null;
    if (entMin === null || entMin === undefined || hs.length === 1) return hs[0];
    var best = hs[0], bd = Infinity;
    hs.forEach(function (h) {
      var d = Math.abs(entMin - h.ent); d = Math.min(d, 1440 - d);
      if (d < bd) { bd = d; best = h; }
    });
    return best;
  }

  // ---- Distancia (metros) y sitio más cercano ----
  function distancia(a, b) {
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  }
  function sitioCercano(pos, sitios) {
    if (!pos || !isFinite(pos.lat) || !isFinite(pos.lng)) return null;
    var best = null;
    (sitios || []).forEach(function (s) {
      if (!s || !isFinite(Number(s.lat)) || !isFinite(Number(s.lng)) || s.lat === '' || s.lng === '') return;
      var d = distancia(pos, { lat: Number(s.lat), lng: Number(s.lng) });
      if (!best || d < best.dist) best = { nombre: s.nombre, dist: Math.round(d), radio: num(s.radio, 300) || 300 };
    });
    if (best) best.dentro = best.dist <= best.radio + Math.min(num(pos.acc), 150);
    return best;
  }

  // ---- Sesiones: de una entrada a su salida ----
  function sesiones(checadas, cfg) {
    cfg = conCfg(cfg);
    var lista = (checadas || []).filter(function (c) { return c && TIPOS[c.tipo] && isFinite(c.t); })
      .slice().sort(function (a, b) { return a.t - b.t; });
    var out = [], cur = null, prev = null;
    var maxMs = cfg.maxJornadaH * 3600000, dupMs = cfg.duplicadoMin * 60000;
    lista.forEach(function (c) {
      if (prev && prev.tipo === c.tipo && c.t - prev.t < dupMs) return; // toque repetido
      prev = c;
      if (cur && !cur.S && c.t - cur.inicio > maxMs) { cur.avisos.push('No registró su salida'); cur.cerrada = true; }
      if (c.tipo === 'E') {
        if (cur && !cur.S && !cur.cerrada) cur.avisos.push('No registró su salida');
        cur = { E: c, S: null, inicio: c.t, eventos: [c], avisos: [] };
        out.push(cur);
        return;
      }
      if (!cur || cur.S || cur.cerrada) {
        cur = { E: null, S: null, inicio: c.t, eventos: [], avisos: ['No registró su entrada'] };
        out.push(cur);
      }
      cur.eventos.push(c);
      if (c.tipo === 'S') cur.S = c;
    });
    if (cur && !cur.S && !cur.cerrada) cur.abierta = true;
    out.forEach(function (s) { s.fecha = local(s.inicio, cfg.offsetMin).fecha; });
    return out;
  }

  // Minutos de desayuno y comida dentro de una sesión
  function descansos(s) {
    var r = { des: 0, com: 0, avisos: [] }, abierto = { DI: null, CI: null };
    s.eventos.forEach(function (c) {
      if (c.tipo === 'DI' || c.tipo === 'CI') { abierto[c.tipo] = c.t; return; }
      var ini = c.tipo === 'DF' ? 'DI' : c.tipo === 'CF' ? 'CI' : null;
      if (!ini) return;
      if (abierto[ini] === null) { r.avisos.push(ini === 'DI' ? 'Regresó del desayuno sin registrar su salida' : 'Regresó de comer sin registrar su salida'); return; }
      var m = Math.round((c.t - abierto[ini]) / 60000);
      if (ini === 'DI') r.des += m; else r.com += m;
      abierto[ini] = null;
    });
    if (abierto.DI !== null) r.avisos.push('No registró su regreso del desayuno');
    if (abierto.CI !== null) r.avisos.push('No registró su regreso de comer');
    return r;
  }

  function conCfg(cfg) {
    var o = {}, k;
    for (k in DEFAULTS) o[k] = DEFAULTS[k];
    if (cfg) for (k in cfg) if (cfg[k] !== undefined && cfg[k] !== null && cfg[k] !== '') o[k] = cfg[k];
    return o;
  }

  // ---- Un día de una persona ----
  // emp: {horarios:[{nombre, entrada, salida, desayunoMin, comidaMin}], descanso:[0..6] o null}
  function dia(fecha, sesionesDelDia, emp, cfgIn) {
    var cfg = conCfg(cfgIn), off = cfg.offsetMin;
    var dow = dowDe(fecha);
    var descanso = emp && emp.descanso && emp.descanso.length ? emp.descanso : null;
    var esDescanso = descanso ? descanso.indexOf(dow) >= 0 : false;
    var eventual = !!emp && !(emp.horarios && emp.horarios.length) && !descanso && !num(emp.diasSemana);
    var r = { fecha: fecha, st: '', h: 0, entrada: '', salida: '', presenciaMin: 0, desayunoMin: 0, comidaMin: 0,
      retardoMin: 0, extraMin: 0, horario: '', sitios: [], avisos: [] };
    var ss = sesionesDelDia || [];

    if (!ss.length) {
      r.sinChecadas = true;
      if (esDescanso) r.st = 'D';
      else if (eventual) { /* sin horario ni días por semana: viene solo cuando se necesita */ }
      else if (cfg.sinChecadaEsFalta) { r.st = 'F'; r.avisos.push('Sin checadas: se marcó falta'); }
      else r.avisos.push(descanso ? 'Sin checadas' : 'Sin checadas (¿descanso, permiso o falta?)');
      return r;
    }

    var primeraE = null, ultimaS = null, completa = true, presencia = 0, des = 0, com = 0;
    var tiene = {}, tarde = { S: 0, DI: 0, CI: 0 }, noTomo = [], descansoIncompleto = false;
    ss.forEach(function (s) {
      if (s.E && !primeraE) primeraE = s.E;
      if (s.S) ultimaS = s.S;
      if (s.E && s.S) presencia += Math.round((s.S.t - s.E.t) / 60000); else completa = false;
      if (!s.S) push(r.avisos, 'No registró su salida');
      var d = descansos(s); des += d.des; com += d.com;
      if (d.avisos.length) descansoIncompleto = true;
      s.avisos.concat(d.avisos).forEach(function (a) { if (r.avisos.indexOf(a) < 0) r.avisos.push(a); });
      s.eventos.forEach(function (c) {
        tiene[c.tipo] = 1;
        if (c.sitio && r.sitios.indexOf(c.sitio) < 0) r.sitios.push(c.sitio);
        if (c.sinGPS && !c.despues) push(r.avisos, 'Checó sin ubicación (' + TIPOS[c.tipo].toLowerCase() + ')');
        else if (c.dentro === false) push(r.avisos, 'Checó fuera ' + (c.sitio ? 'de ' + c.sitio : 'del sitio') + (isFinite(c.dist) ? ' (' + fmtDist(c.dist) + ')' : '') + ': ' + TIPOS[c.tipo].toLowerCase());
        if (c.despues && tarde[c.tipo] !== undefined) {
          tarde[c.tipo]++;
          push(r.avisos, c.tipo === 'S' ? 'Salida registrada después: la hora la dio la persona' :
            (c.tipo === 'DI' ? 'Desayuno registrado' : 'Comida registrada') + ' al final del día: la hora la dio la persona');
        }
        (c.noTomo || []).forEach(function (k) { if (noTomo.indexOf(k) < 0) noTomo.push(k); });
        if (Math.abs(num(c.ajusteMin)) > 5) push(r.avisos, 'El reloj del teléfono estaba mal por ' + Math.abs(Math.round(num(c.ajusteMin))) + ' min (se corrigió la hora)');
      });
    });
    noTomo.forEach(function (k) { push(r.avisos, k === 'descanso' ? 'Dijo que no tomó descanso' : 'Dijo que no tomó su ' + k); });
    r.desayunoMin = des; r.comidaMin = com; r.presenciaMin = presencia;
    if (primeraE) r.entrada = hhmm(primeraE.t, off);
    if (ultimaS) r.salida = hhmm(ultimaS.t, off);

    var base = medianoche(fecha, off);
    var entMin = primeraE ? Math.round((primeraE.t - base) / 60000) : null;
    var H = elegirHorario(emp && emp.horarios, entMin);
    r.horario = H ? H.nombre : '';
    r.st = esDescanso ? 'DT' : 'V';

    // Descansos que le tocaban y no registró (si trabajó al menos 5 h; sin horario: 6 h sin ningún descanso)
    var sinRegistrar = [], hayDes = tiene.DI || tiene.DF, hayCom = tiene.CI || tiene.CF;
    if (H) {
      if (H.desMin > 0 && presencia >= MIN_DESCANSO && !hayDes && noTomo.indexOf('desayuno') < 0) sinRegistrar.push('desayuno');
      if (H.comMin > 0 && presencia >= MIN_DESCANSO && !hayCom && noTomo.indexOf('comida') < 0) sinRegistrar.push('comida');
    } else if (presencia >= MIN_DESCANSO_SIN_HORARIO && !hayDes && !hayCom && !noTomo.length) sinRegistrar.push('descanso');
    sinRegistrar.forEach(function (k) { push(r.avisos, k === 'descanso' ? 'No registró ningún descanso en más de 6 h' : 'No registró su ' + k); });
    r.cuentas = { salidaTarde: tarde.S, descansoTarde: tarde.DI + tarde.CI, descansoSinRegistrar: sinRegistrar.length, noTomo: noTomo.length, sinSalida: !ultimaS || !completa ? 1 : 0 };
    // Checador completo: entrada, descansos y salida registrados en su momento
    r.completo = !!(primeraE && ultimaS && completa) && !tarde.S && !tarde.DI && !tarde.CI && !sinRegistrar.length && !descansoIncompleto;

    if (!H) {
      if (!eventual) push(r.avisos, 'Sin horario: no se calcularon retardo ni horas extra');
      return r;
    }
    if (entMin !== null && entMin - H.ent > cfg.toleranciaMin) {
      r.retardoMin = entMin - H.ent;
      if (!esDescanso) r.st = 'T';
    }
    if (H.desMin > 0 && des > H.desMin + cfg.margenDescansoMin) push(r.avisos, 'Se pasó ' + (des - H.desMin) + ' min en el desayuno');
    if (H.comMin > 0 && com > H.comMin + cfg.margenDescansoMin) push(r.avisos, 'Se pasó ' + (com - H.comMin) + ' min en la comida');

    if (primeraE && ultimaS && completa) {
      var salMin = Math.round((ultimaS.t - base) / 60000);
      var exceso = Math.max(0, des - H.desMin) + Math.max(0, com - H.comMin);
      var efectivo = presencia - exceso;
      var extra = Math.min(salMin - H.sal, efectivo - H.dur);
      r.extraMin = Math.max(0, extra);
      if (r.extraMin >= cfg.horasDobleTurno * 60 && !esDescanso) {
        r.st = 'DD';
        push(r.avisos, 'Revisa: se marcó doble turno (' + fmtH(r.extraMin) + ' después de su salida)');
      } else if (r.extraMin >= cfg.minExtraMin) {
        var paso = num(cfg.redondeoExtraH, 0.5) || 0.5;
        r.h = Math.floor((r.extraMin / 60) / paso + 1e-9) * paso;
        if (esDescanso && r.extraMin >= cfg.horasDobleTurno * 60) push(r.avisos, 'Revisa: trabajó ' + fmtH(r.extraMin) + ' de más en su descanso');
      }
    } else if (!ultimaS || !completa) {
      push(r.avisos, 'Sin salida completa: no se calcularon horas extra');
    }
    return r;
  }

  var MIN_DESCANSO = 300, MIN_DESCANSO_SIN_HORARIO = 360;
  // Lo que le faltó registrar de descansos en una jornada que va o fue de 'min' minutos (también lo usa la app)
  function descansosDebidos(H, min, ya) {
    ya = ya || {};
    var hayDes = ya.DI || ya.DF, hayCom = ya.CI || ya.CF, f = [];
    if (H) {
      if (H.desMin > 0 && min >= MIN_DESCANSO && !hayDes) f.push({ k: 'desayuno', ini: 'DI', fin: 'DF', dur: H.desMin });
      if (H.comMin > 0 && min >= MIN_DESCANSO && !hayCom) f.push({ k: 'comida', ini: 'CI', fin: 'CF', dur: H.comMin });
    } else if (min >= MIN_DESCANSO_SIN_HORARIO && !hayDes && !hayCom) f.push({ k: 'descanso', ini: 'CI', fin: 'CF', dur: 30 });
    return f;
  }

  // ---- Resumen de la semana de una persona (para R.H. y los reconocimientos) ----
  function resumen(dias) {
    var o = { trabajados: 0, completos: 0, salidasOlvidadas: 0, salidasTarde: 0, descansosTarde: 0, descansosSinRegistrar: 0, noTomo: 0, retardos: 0 };
    (dias || []).forEach(function (d) {
      if (!d.st || d.st === 'D' || d.st === 'F' || d.sinChecadas) return;
      o.trabajados++;
      if (d.completo) o.completos++;
      if (d.retardoMin > 0 && d.st === 'T') o.retardos++;
      var c = d.cuentas || {};
      o.salidasOlvidadas += num(c.sinSalida); o.salidasTarde += num(c.salidaTarde);
      o.descansosTarde += num(c.descansoTarde); o.descansosSinRegistrar += num(c.descansoSinRegistrar); o.noTomo += num(c.noTomo);
    });
    o.reconocimiento = o.trabajados >= 3 && o.completos === o.trabajados;
    return o;
  }

  function push(arr, a) { if (arr.indexOf(a) < 0) arr.push(a); }
  function fmtH(min) { var h = Math.floor(min / 60), m = min % 60; return h + ' h' + (m ? ' ' + m + ' min' : ''); }
  function fmtDist(m) { return m >= 1000 ? (Math.round(m / 100) / 10) + ' km' : Math.round(m) + ' m'; }

  // ---- Una semana de una persona ----
  // fechas: las 7 fechas AAAA-MM-DD; checadas pueden incluir el día anterior para cerrar sesiones
  function semana(emp, checadas, fechas, cfgIn) {
    var cfg = conCfg(cfgIn);
    var ss = sesiones(checadas, cfg);
    var porFecha = {};
    ss.forEach(function (s) { (porFecha[s.fecha] = porFecha[s.fecha] || []).push(s); });
    var dias = fechas.map(function (f) { return dia(f, porFecha[f], emp, cfg); });
    var avisos = [];
    // Descansos variables (por ejemplo 5 x 2 según la ocupación del hotel): sin días fijos,
    // los días sin checadas cuentan como su descanso hasta completar los que le tocan.
    var fijos = emp && emp.descanso && emp.descanso.length;
    var tocan = num(emp && emp.diasSemana) ? Math.max(0, 7 - num(emp.diasSemana)) : 0;
    if (!fijos && tocan) {
      var libres = dias.filter(function (d) { return d.sinChecadas; });
      if (libres.length && libres.length <= tocan) {
        libres.forEach(function (d) { d.st = 'D'; d.avisos = []; });
      } else if (libres.length > tocan) {
        libres.forEach(function (d) {
          d.avisos = ['Sin checadas: ' + libres.length + ' días sin checar y solo le tocan ' + tocan + ' de descanso'];
          if (cfg.sinChecadaEsFalta) d.avisos.push('Se marcó falta; cambia a descanso los que sí fueron su descanso');
        });
      }
    }
    var trabajados = dias.filter(function (d) { return d.st && d.st !== 'D' && d.st !== 'F'; }).length;
    var porSemana = num(emp && emp.diasSemana);
    if (porSemana && trabajados > porSemana && !(emp.descanso && emp.descanso.length)) {
      avisos.push('Trabajó ' + trabajados + ' días: revisa cuál fue su descanso');
    }
    return { dias: dias, avisos: avisos, resumen: resumen(dias) };
  }

  return {
    TIPOS: TIPOS, DEFAULTS: DEFAULTS,
    parseHM: parseHM, parseDias: parseDias, opciones: opciones, horario: horario, elegirHorario: elegirHorario,
    distancia: distancia, sitioCercano: sitioCercano, sesiones: sesiones, descansos: descansos,
    dia: dia, semana: semana, resumen: resumen, descansosDebidos: descansosDebidos, local: local, medianoche: medianoche, hhmm: hhmm, sumarDias: sumarDias, dowDe: dowDe,
    sinAcentos: sinAcentos, conCfg: conCfg
  };
})();

/* ======================== SERVIDOR DEL CHECADOR ========================
   Todo lo que sigue corre dentro del Google Sheet "Checador HPV".
   Solo entran al Sheet las personas con las que lo compartas por correo.
   Los teléfonos no ven el Sheet: mandan sus checadas con una llave propia.
   ====================================================================== */
// Permiso para adjuntar el Excel en el correo semanal: DriveApp.getFileById
var VERSION_SERVIDOR = '1.3.0';

var H = {
  config: 'Config', sitios: 'Sitios', horarios: 'Horarios', personal: 'Personal',
  tel: 'Teléfonos', checadas: 'Checadas', hoy: 'Hoy', dias: 'Días', semana: 'Semana'
};

var COLS = {
  'Config': ['Ajuste', 'Valor', 'Para qué sirve'],
  'Sitios': ['Sitio', 'Latitud', 'Longitud', 'Radio (m)', 'Notas'],
  'Horarios': ['Horario', 'Entrada', 'Salida', 'Desayuno (min)', 'Comida (min)', 'Aviso desayuno', 'Aviso comida', 'Notas'],
  'Personal': ['Clave', 'Nombre', 'Equipo', 'Sitio', 'Horario', 'Días de descanso', 'Días por semana', 'Correo', 'Activo', 'NIP de la tablet'],
  'Teléfonos': ['Código', 'Clave', 'Nombre', 'Creado', 'Vence', 'Estado', 'Huella', 'Teléfono', 'Vinculado', 'Último contacto', 'Versión', 'Tablet de'],
  'Checadas': ['ID', 'Clave', 'Nombre', 'Checada', 'Fecha', 'Hora', 'Hora del teléfono', 'Recibida', 'Ajuste reloj (min)', 'Latitud', 'Longitud', 'Precisión (m)', 'Sitio', 'Distancia (m)', 'En el sitio', 'Mapa', 'Llegó tarde al Sheet', 'tipo', 't', 'Anulada', 'Registrada después', 'Descansos no tomados', 'Origen', 'Foto'],
  'Hoy': ['Clave', 'Nombre', 'Equipo', 'Cómo va', 'Desde', 'Entrada', 'Lugar', 'Mapa', 'Avisos'],
  'Días': ['Fecha', 'Clave', 'Nombre', 'Equipo', 'Código', 'Horas extra', 'Entrada', 'Salida', 'Horas en el trabajo', 'Desayuno (min)', 'Comida (min)', 'Retardo (min)', 'Horario', 'Sitios', 'Avisos'],
  'Semana': ['Clave', 'Nombre', 'Equipo', 'Días trabajados', 'Días con checador completo', 'Salidas sin registrar', 'Salidas registradas después', 'Descansos registrados al final del día', 'Descansos sin registrar', 'Dijo que no tomó descanso', 'Retardos', 'Reconocimiento']
};
// Columnas que se guardan como texto (0 = primera) para que Sheets no las convierta en fechas
var TEXTO = {
  'Config': [1], 'Horarios': [1, 2, 5, 6], 'Personal': [0, 5, 9], 'Teléfonos': [0, 1, 3, 4, 8, 9, 10, 11],
  'Checadas': [0, 4, 5, 6, 7, 19, 22], 'Hoy': [4, 5], 'Días': [0, 1, 6, 7], 'Semana': [0]
};
var FILA_ENCABEZADO = { 'Días': 3, 'Semana': 3 };

var CONFIG_INICIAL = [
  ['Zona horaria', 'America/Mexico_City', 'No la cambies.'],
  ['Tolerancia de retardo (min)', '10', 'Minutos de gracia después de su hora de entrada.'],
  ['Horas extra desde (min)', '30', 'Menos de esto después de su hora de salida no cuenta como extra.'],
  ['Redondeo de horas extra (h)', '0.5', 'Las horas extra se redondean hacia abajo a este múltiplo.'],
  ['Doble turno desde (h extra)', '6', 'Con tantas horas extra o más se sugiere doble turno.'],
  ['Margen en descansos (min)', '5', 'Tolerancia antes de avisar que alguien se pasó en el desayuno o la comida.'],
  ['Sin checadas en día de trabajo', 'En blanco', 'Escribe Falta para que se marque falta sola. En blanco = lo revisas tú.'],
  ['Correos del resumen semanal', '', 'Separados por coma. Cada lunes a las 7 am les llega el Excel de la semana.'],
  ['Dirección de la app', '', 'La dirección del checador en GitHub Pages (https://…github.io/…/).'],
  ['Dirección del servidor', '', 'La dirección que termina en /exec que te da Apps Script al implementar.'],
  ['Horas para usar un código', '48', 'Cuánto dura un código para vincular un teléfono.'],
  ['Correos del aviso de salidas', '', 'Separados por coma. A la hora del aviso les llega quién checó entrada y no ha checado salida.'],
  ['Hora del aviso de salidas', '19', 'Hora del día (0 a 23) en que se revisan las salidas pendientes. Si la cambias, usa Instalar o reparar.']
];
var CFG_CLAVES = {
  'Zona horaria': 'tz', 'Tolerancia de retardo (min)': 'toleranciaMin', 'Horas extra desde (min)': 'minExtraMin',
  'Redondeo de horas extra (h)': 'redondeoExtraH', 'Doble turno desde (h extra)': 'horasDobleTurno',
  'Margen en descansos (min)': 'margenDescansoMin', 'Sin checadas en día de trabajo': 'sinChecada',
  'Correos del resumen semanal': 'correos', 'Dirección de la app': 'appUrl', 'Dirección del servidor': 'serverUrl',
  'Horas para usar un código': 'horasCodigo', 'Correos del aviso de salidas': 'correosSalidas', 'Hora del aviso de salidas': 'horaSalidas'
};

// Los datos de la empresa (sitios, horarios y personal) NO van en este archivo público:
// se agregan al final del script al instalarlo (bloque DATOS DE LA EMPRESA).
var SITIOS_INICIALES = [];
var HORARIOS_INICIALES = [];
var PERSONAL_INICIAL = [];

/* ---------------------------- Utilidades ---------------------------- */
function ss_() {
  var id = PropertiesService.getScriptProperties().getProperty('SS_ID');
  if (id) { try { return SpreadsheetApp.openById(id); } catch (e) { /* cae al activo */ } }
  return SpreadsheetApp.getActiveSpreadsheet();
}
function hoja_(nombre) {
  var sh = ss_().getSheetByName(nombre);
  if (!sh) throw new Error('Falta la hoja "' + nombre + '". Usa Checador HPV → Instalar o reparar.');
  return sh;
}
function col_(hoja, nombre) { var i = COLS[hoja].indexOf(nombre); if (i < 0) throw new Error('Columna ' + nombre); return i; }
// Filas de datos (sin encabezado). texto=true: como se ven en pantalla
function filas_(hojaNombre, texto) {
  var sh = hoja_(hojaNombre), ini = (FILA_ENCABEZADO[hojaNombre] || 1) + 1;
  var n = sh.getLastRow() - ini + 1;
  if (n < 1) return [];
  var rg = sh.getRange(ini, 1, n, COLS[hojaNombre].length);
  return texto ? rg.getDisplayValues() : rg.getValues();
}
function escribir_(sh, fila, rows, textCols) {
  if (!rows.length) return;
  var nc = rows[0].length, ultima = fila + rows.length - 1;
  if (ultima > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), ultima - sh.getMaxRows() + 200);
  if (nc > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), nc - sh.getMaxColumns());
  (textCols || []).forEach(function (c) { if (c < nc) sh.getRange(fila, c + 1, rows.length, 1).setNumberFormat('@'); });
  sh.getRange(fila, 1, rows.length, nc).setValues(rows);
}
function fmt_(d, tz, f) { return Utilities.formatDate(d, tz, f); }
function offsetMin_(tz) {
  var z = fmt_(new Date(), tz, 'Z'); // -0600
  var s = z.charAt(0) === '-' ? -1 : 1;
  return s * (Number(z.substr(1, 2)) * 60 + Number(z.substr(3, 2)));
}
function n_(v, d) {
  var s = String(v === null || v === undefined ? '' : v).trim().replace(',', '.');
  var x = Number(s);
  return s !== '' && isFinite(x) ? x : d;
}
function limpio_(s) { return String(s === null || s === undefined ? '' : s).replace(/[\u0000-\u001f]/g, ' ').replace(/^[=+\-@\s]+/, '').slice(0, 160); }
function huella_(token) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(token), Utilities.Charset.UTF_8);
  var h = '';
  for (var i = 0; i < b.length; i++) { var x = (b[i] + 256) % 256; h += (x < 16 ? '0' : '') + x.toString(16); }
  return h;
}
// "2026-11-23 06:30" en la zona horaria → Date
function fechaHora_(s, off) {
  var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) - off * 60000);
}
function urlServicio_() {
  try { var u = ScriptApp.getService().getUrl(); return /\/exec$/.test(u || '') ? u : ''; } catch (e) { return ''; }
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ------------------------- Leer la configuración ------------------------- */
function leerConfig_() {
  var o = {};
  filas_(H.config, true).forEach(function (r) { var k = CFG_CLAVES[String(r[0]).trim()]; if (k) o[k] = String(r[1]).trim(); });
  var tz = o.tz || 'America/Mexico_City';
  return {
    tz: tz, offsetMin: offsetMin_(tz),
    toleranciaMin: n_(o.toleranciaMin, 10), minExtraMin: n_(o.minExtraMin, 30), redondeoExtraH: n_(o.redondeoExtraH, 0.5),
    horasDobleTurno: n_(o.horasDobleTurno, 6), margenDescansoMin: n_(o.margenDescansoMin, 5),
    sinChecadaEsFalta: /falta/i.test(o.sinChecada || ''),
    correos: listaCorreos_(o.correos), correosSalidas: listaCorreos_(o.correosSalidas),
    horaSalidas: Math.min(23, Math.max(0, Math.round(n_(o.horaSalidas, 19)))),
    appUrl: String(o.appUrl || '').trim(), serverUrl: String(o.serverUrl || '').trim(), horasCodigo: n_(o.horasCodigo, 48)
  };
}
function listaCorreos_(v) { return String(v || '').split(/[,;\s]+/).filter(function (x) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x); }); }
function cfgJornada_(cfg) {
  return { toleranciaMin: cfg.toleranciaMin, minExtraMin: cfg.minExtraMin, redondeoExtraH: cfg.redondeoExtraH,
    horasDobleTurno: cfg.horasDobleTurno, margenDescansoMin: cfg.margenDescansoMin, sinChecadaEsFalta: cfg.sinChecadaEsFalta, offsetMin: cfg.offsetMin };
}
function leerPersonal_() {
  return filas_(H.personal, true).filter(function (r) { return String(r[0]).trim(); }).map(function (r) {
    return {
      clave: String(r[0]).trim(), nombre: String(r[1]).trim(), equipo: String(r[2]).trim(),
      sitios: Jornada.opciones(r[3]), horarios: Jornada.opciones(r[4]),
      descanso: Jornada.parseDias(r[5]), diasSemana: n_(r[6], 0), correo: String(r[7]).trim(),
      activo: !/^(no|baja|inactivo|0|false)\b/i.test(String(r[8]).trim()), nip: String(r[9] || '').trim()
    };
  });
}
function leerSitios_() {
  var o = {};
  filas_(H.sitios, false).forEach(function (r) {
    var nombre = String(r[0]).trim(); if (!nombre) return;
    var lat = n_(r[1], null), lng = n_(r[2], null);
    o[nombre] = { nombre: nombre, lat: lat, lng: lng, radio: n_(r[3], 300), listo: lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 };
  });
  return o;
}
function leerHorarios_() {
  var o = {};
  filas_(H.horarios, true).forEach(function (r) {
    var nombre = String(r[0]).trim(); if (!nombre) return;
    o[nombre] = { nombre: nombre, entrada: String(r[1]).trim(), salida: String(r[2]).trim(), desayunoMin: n_(r[3], 0), comidaMin: n_(r[4], 0),
      avisoDesayuno: String(r[5]).trim(), avisoComida: String(r[6]).trim() };
  });
  return o;
}
function perfil_(emp, sitios, horarios) {
  var ss = emp.sitios.map(function (n) { return sitios[n]; }).filter(function (s) { return s && s.listo; })
    .map(function (s) { return { nombre: s.nombre, lat: s.lat, lng: s.lng, radio: s.radio }; });
  var hs = emp.horarios.map(function (n) { return horarios[n]; }).filter(function (h) { return h && Jornada.horario(h); });
  return { clave: emp.clave, nombre: emp.nombre, equipo: emp.equipo, sitios: ss, horarios: hs, libre: !ss.length };
}

/* ------------------------------ La app web ------------------------------ */
function doGet() { return json_({ ok: true, app: 'Checador HPV', version: VERSION_SERVIDOR }); }

function doPost(e) {
  var req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: 'formato', mensaje: 'Mensaje ilegible.' }); }
  try {
    if (req.accion === 'vincular') return json_(vincular_(req));
    if (req.accion === 'checadas') return json_(recibir_(req));
    if (req.accion === 'estado') return json_(estado_(req));
    if (req.accion === 'tablet') return json_(estadoTablet_(req));
    return json_({ ok: false, error: 'accion', mensaje: 'Acción desconocida.' });
  } catch (err) {
    console.error(err && err.stack || err);
    return json_({ ok: false, error: 'servidor', mensaje: 'El servidor tuvo un problema. Se reintenta solo.' });
  }
}

function frenoIntentos_(sumar) {
  var c = CacheService.getScriptCache(), k = 'intentos-codigo';
  var n = Number(c.get(k) || 0);
  if (sumar) { n++; c.put(k, String(n), 600); }
  return n;
}

function vincular_(req) {
  if (frenoIntentos_(false) >= 30) return { ok: false, error: 'codigo', mensaje: 'Demasiados intentos. Espera 10 minutos.' };
  var codigo = String(req.codigo || '').replace(/\D/g, '');
  if (codigo.length !== 6) { frenoIntentos_(true); return { ok: false, error: 'codigo', mensaje: 'El código tiene 6 números.' }; }
  var cfg = leerConfig_(), sh = hoja_(H.tel), now = new Date(), token = null, clave = null, tablet = '';
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var v = filas_(H.tel, true), fila = -1;
    for (var i = v.length - 1; i >= 0; i--) if (String(v[i][0]) === codigo) { fila = i; break; }
    if (fila < 0) { frenoIntentos_(true); return { ok: false, error: 'codigo', mensaje: 'Ese código no existe. Revisa los números o pide uno nuevo a R.H.' }; }
    var r = v[fila];
    if (r[5] !== 'Pendiente') return { ok: false, error: 'codigo', mensaje: 'Ese código ya se usó. Pide uno nuevo a R.H.' };
    // Un código de tablet no sirve en un teléfono ni al revés (y no se gasta)
    var esTablet = !!String(r[11] || '').trim();
    if (req.tipo === 'tablet' && !esTablet) return { ok: false, error: 'codigo', mensaje: 'Ese código es para el teléfono de una persona. Para la tablet, genera uno con «Vincular la tablet de un sitio».' };
    if (req.tipo !== 'tablet' && esTablet) return { ok: false, error: 'codigo', mensaje: 'Ese código es para la tablet del sitio: ábrelo en la tablet.' };
    var vence = fechaHora_(r[4], cfg.offsetMin);
    if (vence && vence.getTime() < now.getTime()) {
      sh.getRange(fila + 2, 6).setValue('Vencido');
      return { ok: false, error: 'codigo', mensaje: 'Ese código ya venció. Pide uno nuevo a R.H.' };
    }
    clave = String(r[1]); tablet = String(r[11] || '').trim();
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    // El vínculo anterior de la misma persona (o la tablet anterior del mismo sitio) deja de servir
    v.forEach(function (x, j) {
      if (x[5] !== 'Activo') return;
      var otraTablet = String(x[11] || '').trim();
      if (tablet ? otraTablet === tablet : (!otraTablet && String(x[1]) === clave)) sh.getRange(j + 2, 6).setValue('Reemplazado');
    });
    var ahora = fmt_(now, cfg.tz, 'yyyy-MM-dd HH:mm');
    sh.getRange(fila + 2, 9, 1, 3).setNumberFormat('@');
    sh.getRange(fila + 2, 6, 1, 6).setValues([['Activo', huella_(token), limpio_(req.dispositivo), ahora, ahora, limpio_(req.version)]]);
  } finally { lock.releaseLock(); }
  if (tablet) return { ok: true, token: token, tablet: datosTablet_(tablet), serverTime: Date.now() };
  var emp = leerPersonal_().filter(function (x) { return x.clave === clave; })[0];
  if (!emp) return { ok: false, error: 'codigo', mensaje: 'La persona de ese código ya no está en Personal.' };
  return { ok: true, token: token, perfil: perfil_(emp, leerSitios_(), leerHorarios_()), hoy: recientes_(clave), serverTime: Date.now() };
}

function auth_(token, version) {
  if (!token) return null;
  var h = huella_(token), v = filas_(H.tel, true), cfg = leerConfig_();
  for (var i = v.length - 1; i >= 0; i--) {
    if (v[i][6] === h) {
      if (v[i][5] !== 'Activo') return null;
      try { hoja_(H.tel).getRange(i + 2, 10, 1, 2).setValues([[fmt_(new Date(), cfg.tz, 'yyyy-MM-dd HH:mm'), limpio_(version)]]); } catch (e) { /* no importa */ }
      return { clave: String(v[i][1]), tablet: String(v[i][11] || '').trim() };
    }
  }
  return null;
}
function sinLlave_() { return { ok: false, error: 'token', mensaje: 'Este teléfono ya no está vinculado. Pide un código nuevo a R.H.' }; }

function recibir_(req) {
  var cfg = leerConfig_(), tz = cfg.tz, filas = [], recibidas = [], p = null, anuladas = 0;
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var a = auth_(req.token, req.version); if (!a) return sinLlave_();
    var personal = leerPersonal_(), sitios = leerSitios_(), horarios = leerHorarios_(), empDe;
    if (a.tablet) {
      // La tablet de un sitio checa por varias personas: cada checada trae la clave de quien puso su NIP
      var mapa = {}; personal.forEach(function (x) { mapa[x.clave] = x; });
      empDe = function (c) { return mapa[String(c && c.clave || '')] || null; };
    } else {
      var emp = personal.filter(function (x) { return x.clave === a.clave; })[0]; if (!emp) return sinLlave_();
      p = perfil_(emp, sitios, horarios);
      empDe = function () { return emp; };
    }
    var perfiles = {}, perfilDe = function (e) { return perfiles[e.clave] || (perfiles[e.clave] = perfil_(e, sitios, horarios)); };
    var now = Date.now(), enviado = Number(req.enviadoEn);
    var delta = isFinite(enviado) && enviado > 0 ? now - enviado : 0;
    var corrige = Math.abs(delta) > 120000; // más de 2 min de diferencia: el reloj del teléfono está mal
    var sh = hoja_(H.checadas), ya = idsRecientes_(sh, 6000), anular = [];
    (req.checadas || []).slice(0, 200).forEach(function (c) {
      var id = String(c && c.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
      if (!id) return;
      recibidas.push(id);
      var e = empDe(c); if (!e) return; // clave que ya no existe: se da por recibida para que la tablet no reintente siempre
      // "Deshacer": la checada se queda en el Sheet, marcada como anulada
      if (c.tipo === 'ANULAR') { var ref = String(c.ref || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64); if (ref) anular.push({ ref: ref, clave: e.clave }); return; }
      if (ya[id] || !Jornada.TIPOS[c.tipo] || !isFinite(Number(c.t))) return;
      // Salida o descanso que la persona registró después (la hora la dio ella): no se corrige el reloj
      var desp = c.despues === true && ['S', 'DI', 'DF', 'CI', 'CF'].indexOf(c.tipo) >= 0;
      var noTomo = c.tipo === 'S' && Array.isArray(c.noTomo) ? c.noTomo.filter(function (k, i, l) { return ['desayuno', 'comida', 'descanso'].indexOf(k) >= 0 && l.indexOf(k) === i; }).slice(0, 3) : [];
      if (desp && !(Number(c.t) < now + 120000 && Number(c.t) > now - 8 * 86400000)) return;
      ya[id] = 1;
      var tTel = Number(c.t), t = corrige && !desp ? tTel + delta : tTel;
      var lat = n_(c.lat, null), lng = n_(c.lng, null), acc = n_(c.acc, 0);
      var hayPos = !a.tablet && lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
      var sc = hayPos ? Jornada.sitioCercano({ lat: lat, lng: lng, acc: acc }, perfilDe(e).sitios) : null;
      var foto = '';
      if (a.tablet && c.foto) {
        var url = guardarFoto_(c.foto, fmt_(new Date(t), tz, 'yyyy-MM-dd HH-mm') + ' ' + e.clave + ' ' + e.nombre + ' ' + Jornada.TIPOS[c.tipo] + '.jpg');
        foto = url ? '=HYPERLINK("' + url + '","Ver foto")' : 'No se guardó';
      } else if (a.tablet) foto = 'Sin foto';
      filas.push([
        id, e.clave, e.nombre, Jornada.TIPOS[c.tipo],
        fmt_(new Date(t), tz, 'yyyy-MM-dd'), fmt_(new Date(t), tz, 'HH:mm:ss'), fmt_(new Date(tTel), tz, 'HH:mm:ss'),
        fmt_(new Date(now), tz, 'yyyy-MM-dd HH:mm:ss'), corrige ? Math.round(delta / 60000) : 0,
        hayPos ? lat : '', hayPos ? lng : '', hayPos ? Math.round(acc) : '',
        // La tablet está fija en su sitio
        a.tablet ? a.tablet : (sc ? sc.nombre : ''), sc ? sc.dist : '', a.tablet ? 'Sí' : (sc ? (sc.dentro ? 'Sí' : 'No') : (hayPos ? '—' : 'Sin GPS')),
        hayPos ? '=HYPERLINK("https://www.google.com/maps?q=' + lat + ',' + lng + '","Ver mapa")' : '',
        now - t > 10 * 60000 ? 'Sí' : 'No', c.tipo, t, '', desp ? 'Sí' : '', noTomo.join(', '),
        a.tablet ? 'Tablet ' + a.tablet : 'Teléfono', foto
      ]);
    });
    var marcaAnulada = fmt_(new Date(now), tz, 'yyyy-MM-dd HH:mm:ss'), ai = col_('Checadas', 'Anulada');
    anular.forEach(function (x) {
      var f = filas.filter(function (r) { return r[0] === x.ref; })[0];
      if (f) { if (!f[ai] && f[1] === x.clave) { f[ai] = marcaAnulada; anuladas++; } return; }
      anuladas += marcarAnulada_(sh, x.ref, x.clave, marcaAnulada);
    });
    if (filas.length) escribir_(sh, sh.getLastRow() + 1, filas, TEXTO['Checadas']);
  } finally { lock.releaseLock(); }
  if (filas.length || anuladas) { try { actualizarHoy_(); } catch (e) { console.error(e); } }
  return { ok: true, recibidas: recibidas, guardadas: filas.length, perfil: p, serverTime: Date.now() };
}

/* ------------------------- Tablet fija de un sitio ------------------------- */
// Sal para que la tablet guarde los NIP sin tenerlos a la vista
function salTablet_() {
  var pr = PropertiesService.getScriptProperties(), s = pr.getProperty('SAL_TABLET');
  if (!s) { s = Utilities.getUuid().replace(/-/g, ''); pr.setProperty('SAL_TABLET', s); }
  return s;
}
function personasSitio_(sitio, personal) {
  return (personal || leerPersonal_()).filter(function (e) { return e.activo && e.sitios.indexOf(sitio) >= 0; });
}
function datosTablet_(sitio) {
  var sitios = leerSitios_(), horarios = leerHorarios_(), sal = salTablet_();
  var gente = personasSitio_(sitio);
  var hoy = recientesVarios_(gente.map(function (e) { return e.clave; }), 8 * 24);
  return {
    sitio: sitio, sal: sal,
    personas: gente.map(function (e) {
      var p = perfil_(e, sitios, horarios);
      return { clave: e.clave, nombre: e.nombre, equipo: e.equipo, horarios: p.horarios, nipH: /^\d{4}$/.test(e.nip) ? huella_(sal + ':' + e.clave + ':' + e.nip) : '', hoy: hoy[e.clave] || [] };
    }).sort(function (x, y) { return x.nombre.localeCompare(y.nombre, 'es'); })
  };
}
function estadoTablet_(req) {
  var a = auth_(req.token, req.version); if (!a || !a.tablet) return sinLlave_();
  return { ok: true, tablet: datosTablet_(a.tablet), serverTime: Date.now() };
}
// Checadas de varias personas en las últimas horas (las anuladas no)
function recientesVarios_(claves, horas) {
  var o = {}, quiere = {}; claves.forEach(function (k) { quiere[k] = 1; o[k] = []; });
  var sh = hoja_(H.checadas), last = sh.getLastRow(); if (last < 2) return o;
  var ini = Math.max(2, last - 6000 + 1), desde = Date.now() - horas * 3600000;
  var ci = col_('Checadas', 'Clave'), ti = col_('Checadas', 'tipo'), tt = col_('Checadas', 't'), an = col_('Checadas', 'Anulada');
  sh.getRange(ini, 1, last - ini + 1, COLS['Checadas'].length).getValues().forEach(function (r) {
    var k = String(r[ci]); if (!quiere[k] || !(Number(r[tt]) >= desde) || String(r[an])) return;
    o[k].push({ id: String(r[0]), tipo: String(r[ti]), t: Number(r[tt]) });
  });
  return o;
}
// Fotos de la tablet: en una carpeta del Drive de la cuenta dueña del Sheet
function carpetaFotos_() {
  var pr = PropertiesService.getScriptProperties(), id = pr.getProperty('FOTOS_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* se creó otra */ } }
  var f = DriveApp.createFolder('Checador HPV · Fotos de la tablet');
  pr.setProperty('FOTOS_ID', f.getId());
  return f;
}
function guardarFoto_(dataUrl, nombre) {
  var m = String(dataUrl || '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+\/=]+)$/);
  if (!m || m[1].length > 400000) return '';
  try {
    var blob = Utilities.newBlob(Utilities.base64Decode(m[1]), 'image/jpeg', limpio_(nombre).replace(/[\/\\]/g, '-'));
    return carpetaFotos_().createFile(blob).getUrl();
  } catch (e) { console.error(e); return ''; }
}
// NIP de 4 números para la tablet (ni 0000 ni 1234)
function nipValido_(s) { return /^\d{4}$/.test(s) && !/^(\d)\1{3}$/.test(s) && '0123456789'.indexOf(s) < 0 && '9876543210'.indexOf(s) < 0; }
function sitiosConTablet_() {
  var o = {};
  filas_(H.tel, true).forEach(function (r) { var t = String(r[11] || '').trim(); if (t && (r[5] === 'Activo' || r[5] === 'Pendiente')) o[t] = 1; });
  return o;
}
// Pone NIP a quien no tiene, entre las personas activas de los sitios indicados
function asignarNips_(sitiosObj) {
  var sh = hoja_(H.personal), fh = FILA_ENCABEZADO[H.personal] || 1, v = filas_(H.personal, true), ci = col_('Personal', 'NIP de la tablet'), usados = {}, n = 0;
  var personal = leerPersonal_(), porClave = {}; personal.forEach(function (e) { porClave[e.clave] = e; });
  v.forEach(function (r) { var x = String(r[ci]).trim(); if (x) usados[x] = 1; });
  v.forEach(function (r, i) {
    var e = porClave[String(r[0]).trim()];
    if (!e || !e.activo || String(r[ci]).trim()) return;
    if (!e.sitios.some(function (s) { return sitiosObj[s]; })) return;
    var nip, vueltas = 0;
    do { nip = ('000' + Math.floor(Math.random() * 10000)).slice(-4); vueltas++; } while ((!nipValido_(nip) || usados[nip]) && vueltas < 500);
    usados[nip] = 1;
    sh.getRange(fh + 1 + i, ci + 1).setNumberFormat('@').setValue(nip); n++;
  });
  return n;
}

// Marca como anulada una checada ya guardada (solo si es de la misma persona y no estaba anulada)
function marcarAnulada_(sh, ref, clave, marca) {
  var last = sh.getLastRow(); if (last < 2) return 0;
  var ini = Math.max(2, last - 6000 + 1), ids = sh.getRange(ini, 1, last - ini + 1, 2).getValues();
  for (var i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]) !== ref) continue;
    if (String(ids[i][1]) !== clave) return 0;
    var cel = sh.getRange(ini + i, col_('Checadas', 'Anulada') + 1);
    if (String(cel.getDisplayValue())) return 0;
    cel.setNumberFormat('@').setValue(marca);
    return 1;
  }
  return 0;
}

function estado_(req) {
  var a = auth_(req.token, req.version); if (!a) return sinLlave_();
  var emp = leerPersonal_().filter(function (x) { return x.clave === a.clave; })[0]; if (!emp) return sinLlave_();
  return { ok: true, perfil: perfil_(emp, leerSitios_(), leerHorarios_()), hoy: recientes_(a.clave), serverTime: Date.now() };
}

function idsRecientes_(sh, n) {
  var o = {}, last = sh.getLastRow(); if (last < 2) return o;
  var ini = Math.max(2, last - n + 1);
  sh.getRange(ini, 1, last - ini + 1, 1).getValues().forEach(function (r) { if (r[0]) o[String(r[0])] = 1; });
  return o;
}
// Checadas de las últimas 20 h (para que un teléfono nuevo sepa cómo va el día)
function recientes_(clave) {
  var sh = hoja_(H.checadas), last = sh.getLastRow(); if (last < 2) return [];
  var ini = Math.max(2, last - 3000 + 1), desde = Date.now() - 20 * 3600000;
  var ci = col_('Checadas', 'Clave'), ti = col_('Checadas', 'tipo'), tt = col_('Checadas', 't'), an = col_('Checadas', 'Anulada');
  return sh.getRange(ini, 1, last - ini + 1, COLS['Checadas'].length).getValues()
    .filter(function (r) { return String(r[ci]) === clave && Number(r[tt]) >= desde && !String(r[an]); })
    .map(function (r) { return { id: String(r[0]), tipo: String(r[ti]), t: Number(r[tt]) }; });
}

/* --------------------------- Hoja "Hoy" --------------------------- */
function actualizarHoy_() {
  var cfg = leerConfig_(), tz = cfg.tz, now = Date.now(), hoy = fmt_(new Date(), tz, 'yyyy-MM-dd');
  var sh = hoja_(H.checadas), last = sh.getLastRow();
  var ini = Math.max(2, last - 3000 + 1);
  var rows = last >= 2 ? sh.getRange(ini, 1, last - ini + 1, COLS['Checadas'].length).getValues() : [];
  var C = function (n) { return col_('Checadas', n); };
  var por = {};
  rows.forEach(function (r) {
    var t = Number(r[C('t')]); if (!(t >= now - 20 * 3600000) || String(r[C('Anulada')])) return;
    (por[String(r[C('Clave')])] = por[String(r[C('Clave')])] || []).push(r);
  });
  var horarios = leerHorarios_();
  var ESTADO = { E: 'Trabajando', DF: 'Trabajando', CF: 'Trabajando', L: 'Trabajando', DI: 'En desayuno', CI: 'Comiendo', S: 'Ya salió' };
  var out = leerPersonal_().filter(function (e) { return e.activo; }).map(function (e) {
    var ev = (por[e.clave] || []).sort(function (a, b) { return Number(a[C('t')]) - Number(b[C('t')]); });
    var ult = ev[ev.length - 1];
    if (!ult || (ult[C('tipo')] === 'S' && String(ult[C('Fecha')]) !== hoy)) return [e.clave, e.nombre, e.equipo, 'Sin checar hoy', '', '', '', '', ''];
    var ent = null; ev.forEach(function (r) { if (r[C('tipo')] === 'E') ent = r; });
    var avisos = [];
    var mins = Math.round((now - Number(ult[C('t')])) / 60000);
    var hs = e.horarios.map(function (n) { return horarios[n]; }).filter(Boolean);
    var H0 = Jornada.elegirHorario(hs, ent ? Jornada.local(Number(ent[C('t')]), cfg.offsetMin).min : null);
    if (H0 && ult[C('tipo')] === 'DI' && H0.desMin && mins > H0.desMin + cfg.margenDescansoMin) avisos.push('Lleva ' + mins + ' min en el desayuno');
    if (H0 && ult[C('tipo')] === 'CI' && H0.comMin && mins > H0.comMin + cfg.margenDescansoMin) avisos.push('Lleva ' + mins + ' min en la comida');
    ev.forEach(function (r) { if (r[C('En el sitio')] === 'No') avisos.push('Checó fuera: ' + String(r[C('Checada')]).toLowerCase() + ' ' + String(r[C('Hora')]).slice(0, 5)); });
    var lugar = ult[C('Sitio')] ? String(ult[C('Sitio')]) + (ult[C('En el sitio')] === 'No' ? ' (fuera, ' + ult[C('Distancia (m)')] + ' m)' : '') : (ult[C('En el sitio')] === 'Sin GPS' ? 'Sin GPS' : '');
    var lat = ult[C('Latitud')], lng = ult[C('Longitud')];
    var mapa = lat !== '' && lng !== '' && isFinite(Number(lat)) ? '=HYPERLINK("https://www.google.com/maps?q=' + Number(lat) + ',' + Number(lng) + '","Ver mapa")' : '';
    return [e.clave, e.nombre, e.equipo, ESTADO[ult[C('tipo')]] || '', String(ult[C('Hora')]).slice(0, 5), ent ? String(ent[C('Hora')]).slice(0, 5) : '', lugar, mapa, avisos.join('; ')];
  });
  var sh2 = hoja_(H.hoy), n = sh2.getLastRow();
  if (n > 1) sh2.getRange(2, 1, n - 1, COLS['Hoy'].length).clearContent();
  escribir_(sh2, 2, out, TEXTO['Hoy']);
  sh2.getRange(1, COLS['Hoy'].length + 2).setValue('Actualizado ' + fmt_(new Date(), tz, 'dd/MM HH:mm'));
}

/* ------------------------- Calcular la semana ------------------------- */
function lunesDe_(fecha) { var d = Jornada.dowDe(fecha); return Jornada.sumarDias(fecha, -((d + 6) % 7)); }
function lunesPasado_(tz) { return Jornada.sumarDias(lunesDe_(fmt_(new Date(), tz, 'yyyy-MM-dd')), -7); }
var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
function etiquetaSemana_(lunes) {
  var dom = Jornada.sumarDias(lunes, 6), a = lunes.split('-'), b = dom.split('-');
  return (+a[2]) + (a[1] !== b[1] ? ' ' + MESES[+a[1] - 1] : '') + ' al ' + (+b[2]) + ' ' + MESES[+b[1] - 1] + ' ' + b[0];
}

function calcularSemana_(lunes) {
  var cfg = leerConfig_(), off = cfg.offsetMin, jc = cfgJornada_(cfg);
  var fechas = [0, 1, 2, 3, 4, 5, 6].map(function (i) { return Jornada.sumarDias(lunes, i); });
  var desde = Jornada.medianoche(Jornada.sumarDias(lunes, -1), off), hasta = Jornada.medianoche(Jornada.sumarDias(lunes, 7), off) + 18 * 3600000;
  var C = function (n) { return col_('Checadas', n); };
  var por = {};
  filas_(H.checadas, false).forEach(function (r) {
    var t = Number(r[C('t')]); if (!(t >= desde && t < hasta) || String(r[C('Anulada')])) return;
    var en = String(r[C('En el sitio')]);
    (por[String(r[C('Clave')])] = por[String(r[C('Clave')])] || []).push({
      tipo: String(r[C('tipo')]), t: t, sitio: String(r[C('Sitio')] || ''),
      dentro: en === 'Sí' ? true : en === 'No' ? false : undefined, dist: n_(r[C('Distancia (m)')], NaN),
      sinGPS: en === 'Sin GPS', ajusteMin: n_(r[C('Ajuste reloj (min)')], 0), despues: String(r[C('Registrada después')]) === 'Sí',
      noTomo: String(r[C('Descansos no tomados')] || '').split(/\s*,\s*/).filter(Boolean)
    });
  });
  var horarios = leerHorarios_(), personal = leerPersonal_(), out = [], vistos = {}, resumen = [];
  personal.forEach(function (e) {
    vistos[e.clave] = 1;
    if (!e.activo && !por[e.clave]) return;
    var emp = { horarios: e.horarios.map(function (n) { return horarios[n]; }).filter(Boolean), descanso: e.descanso, diasSemana: e.diasSemana };
    var w = Jornada.semana(emp, por[e.clave] || [], fechas, jc);
    if (w.resumen.trabajados) resumen.push({ clave: e.clave, nombre: e.nombre, equipo: e.equipo, r: w.resumen });
    w.dias.forEach(function (d, i) {
      var av = d.avisos.slice(); if (i === 6) w.avisos.forEach(function (x) { av.push(x); });
      out.push([d.fecha, e.clave, e.nombre, e.equipo, d.st, d.h || '', d.entrada, d.salida,
        d.presenciaMin ? Math.round(d.presenciaMin / 6) / 10 : '', d.desayunoMin || '', d.comidaMin || '', d.retardoMin || '',
        d.horario, d.sitios.join(', '), av.join('; ')]);
    });
  });
  Object.keys(por).forEach(function (k) {
    if (!vistos[k]) out.push([lunes, k, '', '', '', '', '', '', '', '', '', '', '', '', 'Tiene checadas pero su clave ya no está en Personal']);
  });
  var sd = hoja_(H.dias);
  sd.clearContents();
  sd.getRange(1, 1).setValue('Semana del ' + etiquetaSemana_(lunes) + ' · calculada el ' + fmt_(new Date(), cfg.tz, 'dd/MM/yyyy HH:mm'));
  sd.getRange(2, 1).setValue('Lunes ' + lunes).setNumberFormat('@');
  sd.getRange(3, 1, 1, COLS['Días'].length).setValues([COLS['Días']]);
  escribir_(sd, 4, out, TEXTO['Días']);
  // Hoja Semana: una fila por persona que trabajó, con su checador y el reconocimiento
  var sw = hoja_(H.semana);
  sw.clearContents();
  sw.getRange(1, 1).setValue('Semana del ' + etiquetaSemana_(lunes) + ' · checador completo = entrada, descansos y salida registrados en su momento, al menos 3 días');
  sw.getRange(2, 1).setValue('Lunes ' + lunes).setNumberFormat('@');
  sw.getRange(3, 1, 1, COLS['Semana'].length).setValues([COLS['Semana']]);
  escribir_(sw, 4, resumen.map(function (x) {
    var r = x.r;
    return [x.clave, x.nombre, x.equipo, r.trabajados, r.completos, r.salidasOlvidadas, r.salidasTarde, r.descansosTarde, r.descansosSinRegistrar, r.noTomo, r.retardos, r.reconocimiento ? '⭐ Checador completo' : ''];
  }), TEXTO['Semana']);
  return { lunes: lunes, filas: out.length, personas: personal.filter(function (e) { return e.activo; }).length, resumen: resumen,
    revisar: out.filter(function (r) { return r[14] && r[14] !== 'Sin checadas' && r[4] !== 'D'; }).length };
}

/* ---------------------- Aviso de salidas pendientes ---------------------- */
function hm_(min) { min = ((Math.round(min) % 1440) + 1440) % 1440; return ('0' + Math.floor(min / 60)).slice(-2) + ':' + ('0' + (min % 60)).slice(-2); }
// Quién checó hoy y no ha checado salida, cuando ya pasó al menos 1 h de su hora de salida (sin horario o turno que cruza la medianoche: no se avisa)
function salidasPendientes_(ahora) {
  var cfg = leerConfig_(), off = cfg.offsetMin, now = ahora || Date.now();
  var hoy = fmt_(new Date(now), cfg.tz, 'yyyy-MM-dd'), desde = Jornada.medianoche(hoy, off), ahoraMin = Jornada.local(now, off).min;
  var sh = hoja_(H.checadas), last = sh.getLastRow(), por = {};
  var C = function (n) { return col_('Checadas', n); };
  if (last >= 2) {
    var ini = Math.max(2, last - 3000 + 1);
    sh.getRange(ini, 1, last - ini + 1, COLS['Checadas'].length).getValues().forEach(function (r) {
      var t = Number(r[C('t')]); if (!(t >= desde && t <= now) || String(r[C('Anulada')])) return;
      (por[String(r[C('Clave')])] = por[String(r[C('Clave')])] || []).push({ tipo: String(r[C('tipo')]), t: t });
    });
  }
  var horarios = leerHorarios_(), out = [];
  leerPersonal_().filter(function (e) { return e.activo; }).forEach(function (e) {
    var ev = (por[e.clave] || []).sort(function (a, b) { return a.t - b.t; });
    var ult = ev[ev.length - 1]; if (!ult || ult.tipo === 'S') return;
    var ent = ev.filter(function (x) { return x.tipo === 'E'; })[0] || null;
    var hs = e.horarios.map(function (n) { return horarios[n]; }).filter(Boolean);
    var H0 = Jornada.elegirHorario(hs, ent ? Jornada.local(ent.t, off).min : null);
    if (!H0 || H0.sal >= 1440 || ahoraMin < H0.sal + 60) return;
    out.push({ nombre: e.nombre, equipo: e.equipo, entrada: ent ? Jornada.hhmm(ent.t, off) : '', fin: hm_(H0.sal),
      ultima: Jornada.TIPOS[ult.tipo] + ' ' + Jornada.hhmm(ult.t, off) });
  });
  return out;
}
function avisarSalidasPendientes() {
  var cfg = leerConfig_(), lista = salidasPendientes_();
  if (!lista.length) return { enviado: false, pendientes: 0 };
  if (!cfg.correosSalidas.length) { console.log('No hay correos para el aviso de salidas.'); return { enviado: false, pendientes: lista.length }; }
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  var html = '<p>Hola,</p><p>Estas personas checaron hoy y todavía no checan su salida:</p><ul>' +
    lista.map(function (x) { return '<li><b>' + esc(x.nombre) + '</b> (' + esc(x.equipo) + ') · entrada ' + esc(x.entrada || '—') + ' · su horario terminó a las ' + esc(x.fin) + ' · última checada: ' + esc(x.ultima) + '</li>'; }).join('') +
    '</ul><p>Si ya se fueron, pídeles que la registren hoy. Si no, mañana la app les pregunta a qué hora salieron y en el resumen sale marcada para que la revises.</p>' +
    '<p>Si siguen trabajando, ignora este aviso.</p><p style="color:#666">Checador HPV · Hidropool Vallarta</p>';
  MailApp.sendEmail({ to: cfg.correosSalidas.join(','), subject: 'Checador HPV · ' + lista.length + (lista.length === 1 ? ' persona sin checar salida hoy' : ' personas sin checar salida hoy'), htmlBody: html, name: 'Checador HPV' });
  return { enviado: true, pendientes: lista.length, a: cfg.correosSalidas };
}
function menuSalidas() {
  var ui = SpreadsheetApp.getUi(), l = salidasPendientes_();
  ui.alert('Salidas pendientes de hoy', l.length ? l.map(function (x) { return x.nombre + ': entrada ' + (x.entrada || '—') + ', su horario terminó a las ' + x.fin + ' (última: ' + x.ultima + ')'; }).join('\n') :
    'Nadie tiene la salida pendiente (solo cuentan quienes ya pasaron 1 hora de su hora de salida).', ui.ButtonSet.OK);
}

/* -------------------------- Correo semanal -------------------------- */
function enviarResumenSemanal() {
  var cfg = leerConfig_();
  if (!cfg.correos.length) { console.log('No hay correos en Config.'); return { enviado: false }; }
  var lunes = lunesPasado_(cfg.tz), res = calcularSemana_(lunes), etiqueta = etiquetaSemana_(lunes);
  SpreadsheetApp.flush();
  var adjunto = exportarDias_('Checadas ' + etiqueta + '.xlsx');
  var html = '<p>Hola,</p><p>Va el resumen de checadas de la semana del <b>' + etiqueta + '</b>.</p>' +
    '<ul><li>' + res.personas + ' personas</li><li>' + res.revisar + ' días con algo que revisar</li></ul>' +
    htmlReconocimientos_(res.resumen, etiqueta) +
    '<p>Súbelo a la Nómina HPV con el botón <b>Importar checadas</b>. El detalle de cada checada, con su mapa, está en el Sheet (hojas Días y Semana).</p>' +
    '<p style="color:#666">Checador HPV · Hidropool Vallarta</p>';
  MailApp.sendEmail({ to: cfg.correos.join(','), subject: 'Checadas de la semana del ' + etiqueta, htmlBody: html, attachments: [adjunto], name: 'Checador HPV' });
  return { enviado: true, a: cfg.correos, archivo: adjunto.getName() };
}
// Quién tuvo el checador completo (para reconocerlo) y con quién hay que platicar
function htmlReconocimientos_(resumen, etiqueta) {
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  resumen = resumen || [];
  var bien = resumen.filter(function (x) { return x.r.reconocimiento; }).map(function (x) { return x.nombre; });
  var lista = function (a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' y ' + a[a.length - 1]; };
  var h = '<h3 style="color:#152362">⭐ Reconocimientos de la semana</h3>';
  if (bien.length) {
    h += '<p>Tuvieron su <b>checador completo</b> (entrada, descansos y salida en su momento, todos los días que trabajaron): <b>' + esc(lista(bien)) + '</b>.</p>' +
      '<p>Mensaje para el grupo, listo para copiar:</p><blockquote style="border-left:4px solid #4B72B2;margin:0;padding:6px 12px;background:#f4f6fb">⭐ Checador completo de la semana del ' + esc(etiqueta) + ': ' + esc(lista(bien)) + '. ¡Gracias por registrar todo a tiempo! 💪</blockquote>';
  } else h += '<p>Esta semana nadie tuvo el checador completo.</p>';
  var platicar = resumen.map(function (x) {
    var r = x.r, p = [];
    if (r.salidasOlvidadas) p.push(r.salidasOlvidadas + (r.salidasOlvidadas === 1 ? ' salida sin registrar' : ' salidas sin registrar'));
    if (r.salidasTarde) p.push(r.salidasTarde + (r.salidasTarde === 1 ? ' salida registrada al día siguiente' : ' salidas registradas al día siguiente'));
    if (r.descansosSinRegistrar) p.push(r.descansosSinRegistrar + (r.descansosSinRegistrar === 1 ? ' descanso sin registrar' : ' descansos sin registrar'));
    if (r.descansosTarde) p.push(r.descansosTarde + (r.descansosTarde === 1 ? ' descanso registrado hasta la salida' : ' descansos registrados hasta la salida'));
    if (r.noTomo) p.push('dijo ' + r.noTomo + (r.noTomo === 1 ? ' vez' : ' veces') + ' que no tomó descanso (revisa si se le debe ese tiempo)');
    return p.length ? '<li><b>' + esc(x.nombre) + '</b> (' + esc(x.equipo) + '): ' + esc(p.join('; ')) + '</li>' : '';
  }).filter(Boolean);
  if (platicar.length) h += '<h3 style="color:#152362">Para platicar</h3><ul>' + platicar.join('') + '</ul>';
  return h;
}
function exportarDias_(nombre) {
  var ss = ss_(), sh = hoja_(H.dias);
  try {
    var url = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx&gid=' + sh.getSheetId();
    var r = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (r.getResponseCode() === 200) return r.getBlob().setName(nombre);
  } catch (e) { console.error(e); }
  var v = sh.getDataRange().getDisplayValues();
  var csv = v.map(function (r) { return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
  return Utilities.newBlob('﻿' + csv, 'text/csv', nombre.replace(/\.xlsx$/, '.csv'));
}

/* ------------------------------ Menú ------------------------------ */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Checador HPV')
    .addItem('Vincular un teléfono', 'menuVincular')
    .addItem('Vincular la tablet de un sitio', 'menuTablet')
    .addItem('Poner NIP a quien le falte', 'menuNips')
    .addItem('Calcular una semana', 'menuSemana')
    .addItem('Mandar el resumen de la semana pasada', 'menuResumen')
    .addItem('Ver salidas pendientes de hoy', 'menuSalidas')
    .addSeparator()
    .addItem('Revisar la configuración', 'menuRevisar')
    .addItem('Instalar o reparar', 'instalar')
    .addToUi();
}

function menuSemana() {
  var ui = SpreadsheetApp.getUi(), cfg = leerConfig_();
  var r = ui.prompt('Calcular una semana', 'Escribe cualquier día de la semana (25/11/2026 o 2026-11-25). Déjalo vacío para la semana pasada.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var t = r.getResponseText().trim(), lunes;
  if (!t) lunes = lunesPasado_(cfg.tz);
  else {
    var m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/) || null, f = null;
    if (m) f = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
    var m2 = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m2) f = m2[3] + '-' + ('0' + m2[2]).slice(-2) + '-' + ('0' + m2[1]).slice(-2);
    if (!f) { ui.alert('No entendí la fecha', 'Escríbela así: 25/11/2026', ui.ButtonSet.OK); return; }
    lunes = lunesDe_(f);
  }
  var res = calcularSemana_(lunes);
  ss_().setActiveSheet(hoja_(H.dias));
  ui.alert('Listo', 'Semana del ' + etiquetaSemana_(lunes) + ': ' + res.personas + ' personas, ' + res.revisar + ' días con algo que revisar. Está en la hoja Días.', ui.ButtonSet.OK);
}

function menuResumen() {
  var ui = SpreadsheetApp.getUi(), r = enviarResumenSemanal();
  ui.alert(r.enviado ? 'Enviado' : 'No se envió', r.enviado ? 'Se mandó ' + r.archivo + ' a ' + r.a.join(', ') : 'Pon al menos un correo en Config → Correos del resumen semanal.', ui.ButtonSet.OK);
}

function revisarConfig_() {
  var cfg = leerConfig_(), sitios = leerSitios_(), horarios = leerHorarios_(), faltas = [], bien = [], conTablet = sitiosConTablet_();
  if (!cfg.appUrl) faltas.push('Config: falta la dirección de la app.');
  if (!cfg.serverUrl && !urlServicio_()) faltas.push('Config: falta la dirección del servidor (/exec).');
  if (!cfg.correos.length) faltas.push('Config: no hay correos para el resumen semanal.');
  Object.keys(sitios).forEach(function (k) { if (!sitios[k].listo) faltas.push('Sitios: a "' + k + '" le faltan las coordenadas.'); });
  Object.keys(horarios).forEach(function (k) { if (!Jornada.horario(horarios[k])) faltas.push('Horarios: "' + k + '" no tiene entrada y salida.'); });
  leerPersonal_().filter(function (e) { return e.activo; }).forEach(function (e) {
    e.sitios.forEach(function (s) { if (!sitios[s]) faltas.push('Personal: el sitio "' + s + '" de ' + e.nombre + ' no está en Sitios.'); });
    e.horarios.forEach(function (h) { if (!horarios[h]) faltas.push('Personal: el horario "' + h + '" de ' + e.nombre + ' no está en Horarios.'); });
    if (!e.horarios.length && e.diasSemana) faltas.push('Personal: ' + e.nombre + ' no tiene horario (no se calculan retardos ni extras).');
    if (e.sitios.some(function (x) { return conTablet[x]; }) && !/^\d{4}$/.test(e.nip)) faltas.push('Personal: ' + e.nombre + ' no tiene NIP para la tablet (usa Poner NIP a quien le falte).');
  });
  Object.keys(conTablet).forEach(function (x) { bien.push('Hay tablet vinculada (o con código) en ' + x + '.'); });
  var trig = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'enviarResumenSemanal'; });
  if (!trig) faltas.push('No está programado el correo de los lunes: usa Instalar o reparar.'); else bien.push('El correo de los lunes está programado.');
  var trs = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'avisarSalidasPendientes'; });
  if (!cfg.correosSalidas.length) faltas.push('Config: no hay correos para el aviso de salidas pendientes.');
  if (!trs) faltas.push('No está programado el aviso de salidas: usa Instalar o reparar.'); else bien.push('El aviso de salidas está programado a las ' + cfg.horaSalidas + ':00.');
  return { faltas: faltas, bien: bien };
}
function menuRevisar() {
  var r = revisarConfig_(), ui = SpreadsheetApp.getUi();
  ui.alert(r.faltas.length ? 'Pendientes (' + r.faltas.length + ')' : 'Todo en orden',
    (r.faltas.length ? r.faltas.join('\n') : 'No falta nada.') + (r.bien.length ? '\n\n' + r.bien.join('\n') : ''), ui.ButtonSet.OK);
}

/* ------------------------ Vincular un teléfono ------------------------ */
function menuVincular() {
  var personas = leerPersonal_().filter(function (e) { return e.activo; }).map(function (e) { return { clave: e.clave, nombre: e.nombre, equipo: e.equipo }; });
  var html = HtmlService.createHtmlOutput(htmlVincular_(personas)).setWidth(440).setHeight(640);
  SpreadsheetApp.getUi().showModalDialog(html, 'Vincular un teléfono');
}

function generarCodigo(clave) {
  var emp = leerPersonal_().filter(function (e) { return e.clave === clave; })[0];
  if (!emp) throw new Error('No encontré a la persona con clave ' + clave + '.');
  var cfg = leerConfig_(), sh = hoja_(H.tel), code;
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var usados = {};
    filas_(H.tel, true).forEach(function (r) { usados[String(r[0])] = 1; });
    do { code = String(100000 + Math.floor(Math.random() * 900000)); } while (usados[code]);
    var now = new Date(), vence = new Date(now.getTime() + cfg.horasCodigo * 3600000);
    escribir_(sh, sh.getLastRow() + 1, [[code, emp.clave, emp.nombre, fmt_(now, cfg.tz, 'yyyy-MM-dd HH:mm'), fmt_(vence, cfg.tz, 'yyyy-MM-dd HH:mm'), 'Pendiente', '', '', '', '', '', '']], TEXTO['Teléfonos']);
  } finally { lock.releaseLock(); }
  var server = cfg.serverUrl || urlServicio_();
  var app = cfg.appUrl.replace(/#.*$/, '');
  return {
    codigo: code, nombre: emp.nombre, vence: fmt_(vence, cfg.tz, "dd/MM 'a las' HH:mm"),
    link: app && server ? app + '#v=' + code + '&s=' + encodeURIComponent(server) : '',
    falta: !app ? 'Falta la dirección de la app en Config.' : (!server ? 'Falta la dirección del servidor en Config.' : '')
  };
}

function htmlVincular_(personas) {
  var datos = JSON.stringify(personas).replace(/</g, '\\u003c');
  return '<!DOCTYPE html><html><head><base target="_top"><meta charset="utf-8">' +
  '<style>body{font:15px/1.45 Arial,sans-serif;color:#1b2440;margin:0;padding:4px 6px}label{font-weight:bold;display:block;margin:8px 0 4px}' +
  'select,button{font:inherit;width:100%;padding:10px;border-radius:8px;border:1px solid #b9c3dc}button{background:#152362;color:#fff;border:0;margin-top:10px;cursor:pointer}' +
  'button:disabled{opacity:.6}button.sec{background:#e8eef8;color:#152362}.code{font:bold 44px/1 Arial;letter-spacing:6px;color:#152362;text-align:center;margin:14px 0 4px}.muted{color:#5b6684;font-size:13px}' +
  '#qr{display:flex;justify-content:center;margin:12px 0}#qr img,#qr canvas{width:220px;height:220px}.err{color:#b3261e}ol{padding-left:20px;margin:8px 0}li{margin:4px 0}' +
  'h3{font-size:14px;margin:16px 0 6px}textarea{width:100%;box-sizing:border-box;font:13px/1.4 Arial,sans-serif;padding:8px;border:1px solid #b9c3dc;border-radius:8px;height:170px;resize:vertical}</style>' +
  '<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script></head><body>' +
  '<label for="p">¿De quién es el teléfono?</label><select id="p"></select>' +
  '<button id="go">Generar código</button><div id="out"></div>' +
  '<script>var P=' + datos + ';var s=document.getElementById("p");' +
  'P.forEach(function(x){var o=document.createElement("option");o.value=x.clave;o.textContent=x.nombre+" · "+x.equipo;s.appendChild(o);});' +
  'function txt(t,c){var e=document.createElement(t);if(c)e.className=c;return e;}' +
  'function msg(r){var n=r.nombre.split(" ")[0];return "Hola "+n+", este es tu acceso al checador de Hidropool. Es personal: no lo reenvíes.\\n\\nTu código: "+r.codigo+"\\nÁbrelo aquí: "+r.link+' +
  '"\\n\\niPhone: abre el enlace, toca Compartir → Agregar a inicio, abre el ícono Checador y escribe tu código.\\nAndroid: abre el enlace y toca Vincular.\\n\\nEl código vence el "+r.vence+".";}' +
  'document.getElementById("go").onclick=function(){var b=this;b.disabled=true;b.textContent="Generando…";' +
  'google.script.run.withSuccessHandler(function(r){b.disabled=false;b.textContent="Generar otro código";var o=document.getElementById("out");o.innerHTML="";' +
  'var c=txt("div","code");c.textContent=r.codigo;o.appendChild(c);var v=txt("div","muted");v.style.textAlign="center";v.textContent="Para "+r.nombre+" · sirve una vez, hasta el "+r.vence;o.appendChild(v);' +
  'if(r.falta){var f=txt("p","err");f.textContent=r.falta+" Sin eso el teléfono no puede vincularse con el QR.";o.appendChild(f);return;}' +
  'var q=txt("div");q.id="qr";o.appendChild(q);try{new QRCode(q,{text:r.link,width:220,height:220,correctLevel:QRCode.CorrectLevel.M});}catch(e){q.textContent="(No cargó el QR: usa el mensaje de abajo)";}' +
  'var ol=txt("ol");["Con el teléfono de "+r.nombre+", abre la cámara, apunta al QR y toca el enlace que aparece.","iPhone: sigue lo que dice la pantalla (Compartir → Agregar a inicio), abre el ícono Checador y escribe el código.","Android: toca Vincular y luego ⋮ → Instalar app.","Acepta Ubicación y Avisos."].forEach(function(t){var li=txt("li");li.textContent=t;ol.appendChild(li);});o.appendChild(ol);' +
  'var h=txt("h3");h.textContent="Para mandarlo por WhatsApp (solo a "+r.nombre+", nunca a un grupo)";o.appendChild(h);' +
  'var m=txt("textarea");m.readOnly=true;m.value=msg(r);o.appendChild(m);' +
  'var cb=txt("button","sec");cb.textContent="Copiar mensaje";cb.onclick=function(){m.focus();m.select();var ok=false;try{ok=document.execCommand("copy");}catch(e){}cb.textContent=ok?"Copiado ✓ Pégalo en WhatsApp":"Selecciona el mensaje y cópialo";};o.appendChild(cb);' +
  '}).withFailureHandler(function(e){b.disabled=false;b.textContent="Generar código";var o=document.getElementById("out");o.innerHTML="";var f=txt("p","err");f.textContent=e.message||String(e);o.appendChild(f);}).generarCodigo(s.value);};' +
  '</script></body></html>';
}

/* ------------------------ Vincular la tablet de un sitio ------------------------ */
function menuTablet() {
  var sitios = Object.keys(leerSitios_()).filter(function (k) { return leerSitios_()[k].listo; });
  var html = HtmlService.createHtmlOutput(htmlTablet_(sitios)).setWidth(440).setHeight(660);
  SpreadsheetApp.getUi().showModalDialog(html, 'Vincular la tablet de un sitio');
}
function generarCodigoTablet(sitio) {
  sitio = String(sitio || '').trim();
  if (!leerSitios_()[sitio]) throw new Error('El sitio "' + sitio + '" no está en la hoja Sitios.');
  var cfg = leerConfig_(), sh = hoja_(H.tel), code;
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var usados = {};
    filas_(H.tel, true).forEach(function (r) { usados[String(r[0])] = 1; });
    do { code = String(100000 + Math.floor(Math.random() * 900000)); } while (usados[code]);
    var now = new Date(), vence = new Date(now.getTime() + cfg.horasCodigo * 3600000);
    escribir_(sh, sh.getLastRow() + 1, [[code, 'TABLET', 'Tablet · ' + sitio, fmt_(now, cfg.tz, 'yyyy-MM-dd HH:mm'), fmt_(vence, cfg.tz, 'yyyy-MM-dd HH:mm'), 'Pendiente', '', '', '', '', '', sitio]], TEXTO['Teléfonos']);
  } finally { lock.releaseLock(); }
  var o = {}; o[sitio] = 1;
  var nuevos = asignarNips_(o), gente = personasSitio_(sitio);
  var server = cfg.serverUrl || urlServicio_();
  var base = cfg.appUrl.replace(/#.*$/, '').replace(/\?.*$/, '').replace(/[^\/]*$/, '');
  return {
    codigo: code, sitio: sitio, vence: fmt_(vence, cfg.tz, "dd/MM 'a las' HH:mm"), personas: gente.length, nipsNuevos: nuevos,
    sinNip: gente.filter(function (e) { return !/^\d{4}$/.test(e.nip); }).length,
    direccion: base ? base.replace(/^https?:\/\//, '') + 'tablet.html' : '',
    link: base && server ? base + 'tablet.html#v=' + code + '&s=' + encodeURIComponent(server) : '',
    falta: !base ? 'Falta la dirección de la app en Config.' : (!server ? 'Falta la dirección del servidor en Config.' : '')
  };
}
function menuNips() {
  var ui = SpreadsheetApp.getUi(), sitios = sitiosConTablet_();
  if (!Object.keys(sitios).length) { ui.alert('Todavía no hay tablet', 'Primero vincula la tablet de un sitio. Al hacerlo, cada persona de ese sitio recibe su NIP.', ui.ButtonSet.OK); return; }
  var n = asignarNips_(sitios);
  ui.alert('NIP de la tablet', (n ? 'Se puso NIP a ' + n + (n === 1 ? ' persona' : ' personas') + '.' : 'Todos ya tenían NIP.') +
    '\n\nEstán en la hoja Personal, columna «NIP de la tablet». Díselo a cada quien en persona o por mensaje privado, nunca en un grupo. Si alguien lo olvida o lo comparte, borra su NIP y vuelve a usar esta opción.', ui.ButtonSet.OK);
}
function htmlTablet_(sitios) {
  var datos = JSON.stringify(sitios).replace(/</g, '\\u003c');
  return '<!DOCTYPE html><html><head><base target="_top"><meta charset="utf-8">' +
  '<style>body{font:15px/1.45 Arial,sans-serif;color:#1b2440;margin:0;padding:4px 6px}label{font-weight:bold;display:block;margin:8px 0 4px}' +
  'select,button{font:inherit;width:100%;padding:10px;border-radius:8px;border:1px solid #b9c3dc}button{background:#152362;color:#fff;border:0;margin-top:10px;cursor:pointer}' +
  'button:disabled{opacity:.6}.code{font:bold 44px/1 Arial;letter-spacing:6px;color:#152362;text-align:center;margin:14px 0 4px}.muted{color:#5b6684;font-size:13px}' +
  '#qr{display:flex;justify-content:center;margin:12px 0}#qr img,#qr canvas{width:200px;height:200px}.err{color:#b3261e}ol{padding-left:20px;margin:8px 0}li{margin:4px 0}.nota{background:#fff4e5;border-radius:8px;padding:8px 10px;margin-top:10px}</style>' +
  '<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script></head><body>' +
  '<label for="p">¿En qué sitio va la tablet?</label><select id="p"></select>' +
  '<button id="go">Generar código de la tablet</button><div id="out"></div>' +
  '<script>var S=' + datos + ';var s=document.getElementById("p");' +
  'S.forEach(function(x){var o=document.createElement("option");o.value=x;o.textContent=x;s.appendChild(o);});' +
  'function txt(t,c){var e=document.createElement(t);if(c)e.className=c;return e;}' +
  'document.getElementById("go").onclick=function(){var b=this;b.disabled=true;b.textContent="Generando…";' +
  'google.script.run.withSuccessHandler(function(r){b.disabled=false;b.textContent="Generar otro código";var o=document.getElementById("out");o.innerHTML="";' +
  'var c=txt("div","code");c.textContent=r.codigo;o.appendChild(c);var v=txt("div","muted");v.style.textAlign="center";v.textContent="Tablet de "+r.sitio+" · sirve una vez, hasta el "+r.vence;o.appendChild(v);' +
  'if(r.falta){var f=txt("p","err");f.textContent=r.falta;o.appendChild(f);return;}' +
  'var q=txt("div");q.id="qr";o.appendChild(q);try{new QRCode(q,{text:r.link,width:200,height:200,correctLevel:QRCode.CorrectLevel.M});}catch(e){q.textContent="(No cargó el QR)";}' +
  'var ol=txt("ol");["En la tablet, abre la cámara y apunta al QR, o abre Chrome y escribe "+r.direccion+" (ahí escribe el código).","Toca Vincular y permite la Cámara (la tablet toma una foto cada vez que alguien checa).","En Chrome toca ⋮ → Instalar app (o Agregar a pantalla principal) y abre el ícono.","Fija la pantalla para que nadie salga del checador: Ajustes → Seguridad → Fijar aplicaciones."].forEach(function(t){var li=txt("li");li.textContent=t;ol.appendChild(li);});o.appendChild(ol);' +
  'var n=txt("p","nota");n.textContent=r.personas+" personas de "+r.sitio+" aparecerán en la tablet."+(r.nipsNuevos?" Se puso NIP a "+r.nipsNuevos+".":"")+(r.sinNip?" "+r.sinNip+" siguen sin NIP.":"")+" Los NIP están en la hoja Personal, columna «NIP de la tablet»: díselo a cada quien en persona o por mensaje privado, nunca en un grupo.";o.appendChild(n);' +
  '}).withFailureHandler(function(e){b.disabled=false;b.textContent="Generar código de la tablet";var o=document.getElementById("out");o.innerHTML="";var f=txt("p","err");f.textContent=e.message||String(e);o.appendChild(f);}).generarCodigoTablet(s.value);};' +
  '</script></body></html>';
}

/* ------------------------------ Instalar ------------------------------ */
function instalar() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  PropertiesService.getScriptProperties().setProperty('SS_ID', ss.getId());
  try { ss.setSpreadsheetTimeZone('America/Mexico_City'); } catch (e) { /* sigue */ }
  var nuevas = [];
  Object.keys(COLS).forEach(function (nombre) {
    var sh = ss.getSheetByName(nombre);
    if (!sh) { sh = ss.insertSheet(nombre); nuevas.push(nombre); }
    var fh = FILA_ENCABEZADO[nombre] || 1, cols = COLS[nombre].length;
    sh.getRange(fh, 1, 1, cols).setValues([COLS[nombre]]).setFontWeight('bold').setBackground('#152362').setFontColor('#ffffff');
    sh.setFrozenRows(fh);
    (TEXTO[nombre] || []).forEach(function (c) { sh.getRange(fh + 1, c + 1, sh.getMaxRows() - fh, 1).setNumberFormat('@'); });
  });
  sembrar_(H.config, CONFIG_INICIAL);
  completarConfig_();
  sembrar_(H.sitios, SITIOS_INICIALES);
  sembrar_(H.horarios, HORARIOS_INICIALES);
  sembrar_(H.personal, PERSONAL_INICIAL);
  var chk = ss.getSheetByName(H.checadas);
  chk.hideColumns(col_('Checadas', 'tipo') + 1, 2);
  [H.config, H.sitios, H.horarios, H.personal].forEach(function (n) { ss.getSheetByName(n).setColumnWidth(1, 170); });
  ss.getSheetByName(H.config).setColumnWidth(2, 300).setColumnWidth(3, 460);
  // La hoja vacía que trae un Sheet nuevo
  ss.getSheets().forEach(function (sh) {
    if (!COLS[sh.getName()] && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
  });
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'enviarResumenSemanal') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('enviarResumenSemanal').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(7).create();
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'avisarSalidasPendientes') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('avisarSalidasPendientes').timeBased().everyDays(1).atHour(leerConfig_().horaSalidas).create();
  ss.toast('Listo. Sigue con el paso de Implementar de la guía.', 'Checador HPV', 10);
  return { nuevas: nuevas };
}
// Agrega a Config los ajustes nuevos que falten (sin tocar los que ya están)
function completarConfig_() {
  var sh = hoja_(H.config), hay = {};
  filas_(H.config, true).forEach(function (r) { hay[String(r[0]).trim()] = 1; });
  var faltan = CONFIG_INICIAL.filter(function (r) { return !hay[r[0]]; });
  if (faltan.length) escribir_(sh, sh.getLastRow() + 1, faltan, TEXTO['Config']);
}
function sembrar_(nombre, filas) {
  var sh = hoja_(nombre), fh = FILA_ENCABEZADO[nombre] || 1;
  if (sh.getLastRow() > fh) return; // ya tiene datos: no se toca
  escribir_(sh, fh + 1, filas, TEXTO[nombre]);
}
