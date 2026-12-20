/* ------------------------------------------------------------------ *
 *  nube.js — copia automática en un repositorio PRIVADO de GitHub
 *  Sube tus series y el estado del Garmin para que tu coach los lea
 *  sin copiar y pegar. La clave se guarda solo en este iPhone.
 * ------------------------------------------------------------------ */
const Nube = (() => {
  const API = 'https://api.github.com';
  const K_TOKEN = 'fuerza_gh_token';
  const K_REPO = 'fuerza_gh_repo';
  const K_SHA = 'fuerza_gh_sha';      // ruta → sha del archivo subido
  const K_HASH = 'fuerza_gh_hash';    // ruta → huella del contenido subido
  const K_ULTIMA = 'fuerza_gh_ultima';
  const REPO_DEF = 'juanjemz-hash/fuerza-datos';

  const ls = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* */ } },
    json(k) { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch (e) { return {}; } },
  };

  const token = () => ls.get(K_TOKEN) || '';
  const repo = () => ls.get(K_REPO) || REPO_DEF;
  const activa = () => !!token();
  const ultima = () => { const v = parseInt(ls.get(K_ULTIMA), 10); return isNaN(v) ? null : v; };

  function configurar(tok, rep) {
    ls.set(K_TOKEN, tok ? tok.trim() : null);
    ls.set(K_REPO, rep ? rep.trim() : null);
    ls.set(K_SHA, null);
    ls.set(K_HASH, null);
  }

  function b64(texto) {
    const bytes = new TextEncoder().encode(texto);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function huella(texto) { // barata y suficiente para saber si algo cambió
    let h = 5381;
    for (let i = 0; i < texto.length; i++) h = ((h << 5) + h + texto.charCodeAt(i)) | 0;
    return texto.length + ':' + h;
  }

  async function gh(metodo, ruta, cuerpo) {
    let res;
    try {
      res = await fetch(`${API}/repos/${repo()}/contents/${ruta}`, {
        method: metodo,
        headers: {
          Authorization: 'Bearer ' + token(),
          Accept: 'application/vnd.github+json',
          ...(cuerpo ? { 'Content-Type': 'application/json' } : {}),
        },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined,
      });
    } catch (e) { throw new Error('red'); }
    return res;
  }

  async function shaActual(ruta) {
    const r = await gh('GET', ruta);
    if (r.status === 404) return null;
    if (r.status === 401 || r.status === 403) throw new Error('clave');
    if (!r.ok) throw new Error('http-' + r.status);
    return (await r.json()).sha || null;
  }

  // Sube un archivo solo si su contenido ha cambiado. Devuelve true si subió algo.
  async function subir(ruta, texto, mensaje) {
    const hashes = ls.json(K_HASH);
    const h = huella(texto);
    if (hashes[ruta] === h) return false;
    const shas = ls.json(K_SHA);
    for (let intento = 0; intento < 2; intento++) {
      const cuerpo = { message: mensaje, content: b64(texto) };
      if (shas[ruta]) cuerpo.sha = shas[ruta];
      const r = await gh('PUT', ruta, cuerpo);
      if (r.ok) {
        const j = await r.json();
        shas[ruta] = j.content && j.content.sha;
        hashes[ruta] = h;
        ls.set(K_SHA, JSON.stringify(shas));
        ls.set(K_HASH, JSON.stringify(hashes));
        return true;
      }
      if (r.status === 401 || r.status === 403) throw new Error('clave');
      if (r.status === 404) throw new Error('repo');
      // sha desconocido o desfasado (409/422): se pide el actual y se reintenta una vez
      if ((r.status === 409 || r.status === 422) && intento === 0) {
        shas[ruta] = await shaActual(ruta);
        continue;
      }
      throw new Error('http-' + r.status);
    }
    return false;
  }

  let enCurso = null;
  // Sube todo lo que haya cambiado. Nunca lanza: devuelve { ok, subidos, error }.
  async function sincronizar() {
    if (!activa()) return { ok: false, error: 'sin-clave' };
    if (enCurso) return enCurso;
    enCurso = (async () => {
      const ahora = new Date();
      const msg = `Fuerza: copia automática ${ahora.toISOString().slice(0, 16).replace('T', ' ')}`;
      let subidos = 0;
      try {
        const series = await DB.exportJSON();
        if (await subir('datos/series.json', series, msg)) subidos++;

        // Medidas corporales (peso y cintura), apuntadas a mano en la app.
        if (DB.exportCuerpo) {
          const cuerpo = await DB.exportCuerpo();
          if (await subir('datos/cuerpo.json', cuerpo, msg)) subidos++;
        }

        if (typeof Estado !== 'undefined') {
          let wellness = [];
          let leidoEn = null;
          try { const c = Estado.leerCache(); wellness = (c && c.lista) || []; leidoEn = c && c.en; } catch (e) { /* */ }
          let sesiones = {};
          try { sesiones = JSON.parse(localStorage.getItem('fuerza_garmin_hechas2')) || {}; } catch (e) { /* */ }
          const hoy = ahora.toISOString().slice(0, 10);
          const estado = {
            nota: 'Datos del Garmin vía intervals.icu. wellness: sueño (sleepSecs), VFC (hrv, ms), FC en reposo (restingHR). sesiones: tiempos de series y descansos por ejercicio.',
            // hora en que se leyeron los datos del Garmin (no la de subida: así no se sube si nada cambió)
            leido: leidoEn ? new Date(leidoEn).toISOString() : null,
            hoy: wellness.length ? Estado.evaluar(wellness, hoy) : null,
            wellness,
            sesiones: Object.values(sesiones).sort((a, b) => (a.fecha < b.fecha ? 1 : -1)),
          };
          if (await subir('datos/estado.json', JSON.stringify(estado, null, 1), msg)) subidos++;
        }
        ls.set(K_ULTIMA, String(Date.now()));
        // cuenta como copia de seguridad (quita el aviso del Historial)
        const loc = new Date(ahora.getTime() - ahora.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
        ls.set('fuerza_last_backup', loc);
        return { ok: true, subidos };
      } catch (e) {
        console.error(e);
        return { ok: false, error: e.message, subidos };
      } finally {
        enCurso = null;
      }
    })();
    return enCurso;
  }

  // Tras guardar o editar: espera un poco para agrupar varios cambios en una sola subida.
  let espera;
  function programar(ms = 15000) {
    if (!activa()) return;
    clearTimeout(espera);
    espera = setTimeout(() => { sincronizar(); }, ms);
  }

  return { activa, token, repo, configurar, sincronizar, programar, ultima, REPO_DEF };
})();
