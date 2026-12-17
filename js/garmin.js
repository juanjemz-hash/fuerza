/* ------------------------------------------------------------------ *
 *  garmin.js — datos del Garmin a través de intervals.icu
 *  - ICU: cliente mínimo de la API de intervals.icu (clave solo en este iPhone)
 *  - FIT: lector de archivos .FIT (solo lo que necesitamos: las series)
 *  - Estado: regla de las tres señales (sueño, VFC, FC en reposo)
 *  - Tiempos: reparte las series de Garmin entre los ejercicios apuntados
 * ------------------------------------------------------------------ */

/* ============================ intervals.icu ============================ */
const ICU = (() => {
  const BASE = 'https://intervals.icu/api/v1';
  const KEY = 'fuerza_icu_key';

  function key() { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } }
  function setKey(k) {
    try {
      if (k) localStorage.setItem(KEY, k.trim());
      else localStorage.removeItem(KEY);
    } catch (e) { /* sin localStorage */ }
  }

  async function get(path, binario) {
    const k = key();
    if (!k) throw new Error('sin-clave');
    let res;
    try {
      res = await fetch(BASE + path, { headers: { Authorization: 'Basic ' + btoa('API_KEY:' + k) } });
    } catch (e) { throw new Error('red'); }
    if (res.status === 401 || res.status === 403) throw new Error('clave');
    if (!res.ok) throw new Error('http-' + res.status);
    return binario ? res.arrayBuffer() : res.json();
  }

  const wellness = (desde, hasta) => get(`/athlete/0/wellness?oldest=${desde}&newest=${hasta}`);
  const actividades = (desde, hasta) => get(`/athlete/0/activities?oldest=${desde}&newest=${hasta}`);

  // El archivo original llega comprimido en gzip (o ya descomprimido si el navegador lo hizo).
  async function archivoFIT(id) {
    const buf = await get(`/activity/${encodeURIComponent(id)}/file`, true);
    const b = new Uint8Array(buf);
    if (b[0] === 0x1f && b[1] === 0x8b) {
      const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).arrayBuffer();
    }
    return buf;
  }

  return { key, setKey, wellness, actividades, archivoFIT };
})();

/* ================================ FIT ================================ */
const FIT = (() => {
  const EPOCH = 631065600; // segundos entre 1970-01-01 y 1989-12-31 (origen FIT)

  // tamaño, lector y valor "no válido" de cada tipo base
  const TIPOS = {
    0x00: [1, 'getUint8', 0xFF], 0x01: [1, 'getInt8', 0x7F], 0x02: [1, 'getUint8', 0xFF],
    0x83: [2, 'getInt16', 0x7FFF], 0x84: [2, 'getUint16', 0xFFFF],
    0x85: [4, 'getInt32', 0x7FFFFFFF], 0x86: [4, 'getUint32', 0xFFFFFFFF],
    0x88: [4, 'getFloat32', null], 0x89: [8, 'getFloat64', null],
    0x0A: [1, 'getUint8', 0], 0x8B: [2, 'getUint16', 0], 0x8C: [4, 'getUint32', 0],
    0x0D: [1, 'getUint8', 0xFF],
  };

  function leerCampo(dv, p, f, le) {
    const t = TIPOS[f.type];
    if (!t) return null; // cadenas y tipos de 64 bits: no los usamos
    const [tam, fn, invalido] = t;
    const n = Math.floor(f.size / tam);
    const vals = [];
    for (let i = 0; i < n; i++) {
      const v = tam === 1 ? dv[fn](p + i) : dv[fn](p + i * tam, le);
      vals.push(v === invalido ? null : v);
    }
    return n === 1 ? vals[0] : vals;
  }

  // Devuelve todos los mensajes de datos como objetos { _g: nº global, [nº campo]: valor }
  function leer(buf) {
    const dv = new DataView(buf);
    if (dv.byteLength < 12) throw new Error('fit-corto');
    const cab = dv.getUint8(0);
    const tamDatos = dv.getUint32(4, true);
    const firma = String.fromCharCode(dv.getUint8(8), dv.getUint8(9), dv.getUint8(10), dv.getUint8(11));
    if (firma !== '.FIT') throw new Error('no-fit');
    const fin = Math.min(dv.byteLength, cab + tamDatos);
    const defs = {};
    const msgs = [];
    let p = cab;
    let ultimoTs = 0;
    while (p < fin) {
      const h = dv.getUint8(p++);
      let local, esDef = false, dev = false, tsComprimido = null;
      if (h & 0x80) {
        local = (h >> 5) & 0x03;
        const off = h & 0x1f;
        tsComprimido = (ultimoTs & ~0x1f) + off;
        if (off < (ultimoTs & 0x1f)) tsComprimido += 0x20;
      } else {
        local = h & 0x0f;
        esDef = !!(h & 0x40);
        dev = !!(h & 0x20);
      }
      if (esDef) {
        p++; // reservado
        const le = dv.getUint8(p++) === 0;
        const g = dv.getUint16(p, le); p += 2;
        const nf = dv.getUint8(p++);
        const campos = [];
        for (let i = 0; i < nf; i++) {
          campos.push({ num: dv.getUint8(p), size: dv.getUint8(p + 1), type: dv.getUint8(p + 2) });
          p += 3;
        }
        let devTam = 0;
        if (dev) {
          const nd = dv.getUint8(p++);
          for (let i = 0; i < nd; i++) { devTam += dv.getUint8(p + 1); p += 3; }
        }
        defs[local] = { g, le, campos, devTam };
      } else {
        const d = defs[local];
        if (!d) throw new Error('fit-corrupto');
        const m = { _g: d.g };
        for (const c of d.campos) { m[c.num] = leerCampo(dv, p, c, d.le); p += c.size; }
        p += d.devTam;
        if (m[253] != null) ultimoTs = m[253];
        else if (tsComprimido !== null) { m[253] = tsComprimido; ultimoTs = tsComprimido; }
        msgs.push(m);
      }
    }
    return msgs;
  }

  // Series del archivo, en orden: { tipo: 'serie'|'descanso', dur (s), inicio (ms), reps, peso }
  function series(buf) {
    return leer(buf)
      .filter((m) => m._g === 225)
      .map((m) => ({
        tipo: m[5] === 1 ? 'serie' : (m[5] === 0 ? 'descanso' : null),
        dur: m[0] != null ? m[0] / 1000 : null,
        inicio: m[6] != null ? (m[6] + EPOCH) * 1000 : null,
        reps: m[3] ?? null,
        peso: m[4] != null ? m[4] / 16 : null,
      }))
      .filter((s) => s.tipo && s.dur != null);
  }

  return { leer, series };
})();

/* ============================ Estado del día ============================ */
const Estado = (() => {
  const CACHE = 'fuerza_wellness';

  function media(a) { return a.reduce((x, y) => x + y, 0) / a.length; }
  function desv(a) { const m = media(a); return Math.sqrt(media(a.map((v) => (v - m) ** 2))); }
  function restarDias(iso, n) {
    const d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() - n);
    return d.toISOString().slice(0, 10);
  }

  function guardarCache(lista) {
    try { localStorage.setItem(CACHE, JSON.stringify({ en: Date.now(), lista })); } catch (e) { /* lleno */ }
  }
  function leerCache() {
    try { return JSON.parse(localStorage.getItem(CACHE)) || null; } catch (e) { return null; }
  }

  async function descargar(hoy) {
    const lista = await ICU.wellness(restarDias(hoy, 35), hoy);
    guardarCache(lista);
    return lista;
  }

  // Referencia personal: los 28 días anteriores (sin contar hoy). Hacen falta 7 datos.
  function referencia(lista, hoy, campo) {
    const desde = restarDias(hoy, 28);
    const v = lista.filter((w) => w.id >= desde && w.id < hoy && typeof w[campo] === 'number' && w[campo] > 0)
      .map((w) => w[campo]);
    return v.length >= 7 ? { media: media(v), desv: desv(v), n: v.length } : null;
  }

  // Regla de las tres señales. 0–1 → normal · 2 → sin fallo · 3 → descanso.
  function evaluar(lista, hoy) {
    const w = lista.find((x) => x.id === hoy) || {};
    const refVfc = referencia(lista, hoy, 'hrv');
    const refFc = referencia(lista, hoy, 'restingHR');
    const senales = [];
    let sinSincronizar = false;

    // Sueño: si no hay sueño pero sí datos de la noche, es que no dormiste (o casi).
    if (w.sleepSecs > 0) {
      if (w.sleepSecs < 6 * 3600) senales.push(`Sueño corto: ${horas(w.sleepSecs)}`);
    } else if (w.hrv || w.restingHR) {
      senales.push('Sin sueño registrado esta noche');
    } else {
      sinSincronizar = true;
    }

    if (w.hrv && refVfc && w.hrv < refVfc.media - refVfc.desv) {
      senales.push(`VFC baja: ${Math.round(w.hrv)} ms (tu media ${Math.round(refVfc.media)})`);
    }
    if (w.restingHR && refFc && w.restingHR >= refFc.media + 5) {
      senales.push(`FC en reposo alta: ${w.restingHR} (tu media ${Math.round(refFc.media)})`);
    }

    let veredicto = 'normal';
    if (senales.length === 2) veredicto = 'sin-fallo';
    if (senales.length >= 3) veredicto = 'descanso';

    return { w, refVfc, refFc, senales, veredicto, sinSincronizar, calibrando: !refVfc || !refFc };
  }

  function horas(seg) {
    const h = Math.floor(seg / 3600);
    const m = Math.round((seg % 3600) / 60);
    return `${h}h ${String(m).padStart(2, '0')}m`;
  }

  // Texto para pegar en el chat del coach
  function textoCopia(lista, hoy, dias = 15) {
    const desde = restarDias(hoy, dias - 1);
    const filas = lista.filter((w) => w.id >= desde && w.id <= hoy).sort((a, b) => (a.id < b.id ? -1 : 1));
    const lineas = filas.map((w) => {
      const e = evaluar(lista, w.id);
      return `${w.id} · sueño ${w.sleepSecs ? horas(w.sleepSecs) : '—'}${w.sleepScore ? ' (' + w.sleepScore + ')' : ''}` +
        ` · VFC ${w.hrv ? Math.round(w.hrv) + ' ms' : '—'} · FC reposo ${w.restingHR || '—'}` +
        ` · ${e.veredicto === 'normal' ? 'normal' : e.veredicto === 'sin-fallo' ? 'SIN FALLO' : 'DESCANSO'}`;
    });
    return `Estado diario (Garmin vía intervals.icu)\n` + lineas.join('\n');
  }

  return { descargar, leerCache, evaluar, horas, textoCopia, restarDias };
})();

/* ===================== Tiempos de series desde Garmin ===================== */
const Tiempos = (() => {
  const HECHAS = 'fuerza_garmin_hechas2'; // v23: se vuelven a leer las sesiones con el filtro de dobles pulsaciones   // id de actividad → resumen
  const DESC_MAX = 1800;

  function leerHechas() { try { return JSON.parse(localStorage.getItem(HECHAS)) || {}; } catch (e) { return {}; } }
  function guardarHechas(h) { try { localStorage.setItem(HECHAS, JSON.stringify(h)); } catch (e) { /* lleno */ } }

  const esFuerza = (a) => /weight|strength/i.test(a.type || '') || /fuerza/i.test(a.name || '');
  const nSeries = (e) => (e.sets || []).filter((s) => s !== null && s !== undefined && s !== '').length;

  function mediana(a) {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? s[Math.floor(s.length / 2)] : 0;
  }

  // Convierte la secuencia del FIT en series activas con el descanso que las sigue.
  // Una "serie" de menos de 10 s es una doble pulsación por error: se suma al descanso.
  const SERIE_MIN = 10;
  function activas(secuencia) {
    const out = [];
    for (const s of secuencia) {
      if (s.tipo === 'serie' && s.dur >= SERIE_MIN) out.push({ dur: s.dur, inicio: s.inicio, descanso: 0 });
      else if (out.length) out[out.length - 1].descanso += s.dur;
    }
    return out;
  }

  /* Reparte las series de Garmin entre los ejercicios apuntados (ordenados por hora).
     Si guardas cada ejercicio al terminarlo, se reparte por la hora de guardado:
     así una pulsación olvidada solo afecta a ese ejercicio. Si lo apuntaste todo
     al final, se reparte en orden según cuántas series apuntaste en cada uno. */
  function repartir(entradas, series) {
    const grupos = entradas.map(() => []);
    if (!series.length || !entradas.length) return grupos;
    const finSesion = series[series.length - 1].inicio + series[series.length - 1].dur * 1000;
    const guardadasDurante = entradas.slice(0, -1).filter((e) => e.timestamp < finSesion).length;
    // Solo se reparte por hora si las horas de guardado caen de verdad dentro de la sesión
    // (si el reloj o el móvil tuvieran la hora desfasada, se reparte en orden).
    const dentro = series.every((s) => s.inicio) && entradas[0].timestamp > series[0].inicio
      && entradas[0].timestamp < finSesion;
    const porHora = entradas.length > 1 && dentro
      && guardadasDurante >= Math.ceil((entradas.length - 1) / 2);

    if (porHora) {
      let j = 0;
      for (const s of series) {
        while (j < entradas.length - 1 && s.inicio > entradas[j].timestamp) j++;
        grupos[j].push(s);
      }
    } else {
      let i = 0;
      entradas.forEach((e, k) => {
        const n = k === entradas.length - 1 ? series.length - i : nSeries(e);
        grupos[k] = series.slice(i, i + n);
        i += n;
      });
    }
    return grupos;
  }

  async function procesarActividad(act, todas) {
    const fecha = (act.start_date_local || '').slice(0, 10);
    const inicio = Date.parse(act.start_date_local) || 0;
    const fin = inicio + ((act.elapsed_time || act.moving_time || 0) * 1000);
    let entradas = todas.filter((e) => e.fecha === fecha);
    // Dos sesiones el mismo día: quédate con lo guardado durante esta (+30 min de margen)
    const enVentana = entradas.filter((e) => e.timestamp >= inicio && e.timestamp <= fin + 30 * 60000);
    if (enVentana.length) entradas = enVentana;
    if (!entradas.length) return null;
    entradas = [...entradas].sort((a, b) => a.timestamp - b.timestamp);

    const secuencia = FIT.series(await ICU.archivoFIT(act.id));
    const series = activas(secuencia);
    const grupos = repartir(entradas, series);
    const med = mediana(series.map((s) => s.dur));

    const ejercicios = [];
    for (let k = 0; k < entradas.length; k++) {
      const e = entradas[k];
      const g = grupos[k];
      const durSeries = g.map((s) => Math.round(s.dur));
      const descansos = g.slice(0, -1).map((s) => Math.round(s.descanso)).map((d) => (d > 0 && d <= DESC_MAX ? d : null));
      const avisos = [];
      if (g.length !== nSeries(e)) avisos.push(`Garmin: ${g.length} series · apuntadas: ${nSeries(e)}`);
      g.forEach((s, i) => {
        if (s.dur > Math.max(120, med * 3)) avisos.push(`S${i + 1} duró ${Math.round(s.dur / 60)} min: ¿olvidaste pulsar al empezar?`);
      });
      await DB.put({ ...e, durSeries, descansos, garmin: String(act.id) });
      ejercicios.push({ nombre: e.ejercicio, durSeries, descansos, avisos });
    }

    return {
      id: String(act.id), fecha,
      inicio: inicio || null,
      fin: fin > inicio ? fin : null,
      dur: act.moving_time || act.elapsed_time || null,
      fcMedia: act.average_heartrate || null,
      rpe: act.icu_rpe ?? act.perceived_exertion ?? null,
      seriesGarmin: series.length,
      seriesApuntadas: entradas.reduce((a, e) => a + nSeries(e), 0),
      ejercicios,
    };
  }

  // Busca sesiones de fuerza de los últimos días que aún no se hayan cruzado con lo apuntado.
  async function sincronizar(hoy, { forzar = null } = {}) {
    const hechas = leerHechas();
    const acts = await ICU.actividades(Estado.restarDias(hoy, 10), hoy);
    const todas = await DB.getAll();
    let nuevas = 0;
    for (const a of (acts || []).filter(esFuerza)) {
      const id = String(a.id);
      if (hechas[id] && id !== forzar) continue;
      const r = await procesarActividad(a, todas);
      if (r) { hechas[id] = r; nuevas++; }
    }
    guardarHechas(hechas);
    return nuevas;
  }

  function ultima() {
    const h = Object.values(leerHechas());
    return h.sort((a, b) => (a.fecha < b.fecha ? 1 : -1))[0] || null;
  }

  // Sesiones de Garmin de un día concreto (normalmente una)
  function deFecha(fecha) {
    return Object.values(leerHechas()).filter((h) => h.fecha === fecha);
  }

  return { sincronizar, ultima, deFecha, repartir, activas };
})();
