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
if (typeof module !== 'undefined' && module.exports) module.exports = Jornada;
