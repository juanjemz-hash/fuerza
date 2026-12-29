/* ------------------------------------------------------------------ *
 *  db.js — capa de datos local-first sobre IndexedDB
 *  Un registro = un ejercicio en una sesión, con hasta 4 series (S1–S4)
 * ------------------------------------------------------------------ */
const DB = (() => {
  const DB_NAME = 'fuerza';
  const DB_VERSION = 2;
  const STORE = 'series';
  const STORE_CUERPO = 'cuerpo';   // peso y cintura, un registro por día

  let _dbPromise = null;

  function open() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const os = db.createObjectStore(STORE, { keyPath: 'id' });
          os.createIndex('ejercicio', 'ejercicio', { unique: false });
          os.createIndex('timestamp', 'timestamp', { unique: false });
        }
        // v2: medidas corporales. La fecha es la clave, así que volver a apuntar
        // el mismo día corrige el dato en vez de duplicarlo.
        if (!db.objectStoreNames.contains(STORE_CUERPO)) {
          db.createObjectStore(STORE_CUERPO, { keyPath: 'fecha' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return _dbPromise;
  }

  function reqP(request) {
    return new Promise((res, rej) => {
      request.onsuccess = () => res(request.result);
      request.onerror = () => rej(request.error);
    });
  }

  async function put(entry) {
    const db = await open();
    return reqP(db.transaction(STORE, 'readwrite').objectStore(STORE).put(entry));
  }

  async function getAll() {
    const db = await open();
    const all = await reqP(db.transaction(STORE, 'readonly').objectStore(STORE).getAll());
    // más reciente primero
    return all.sort((a, b) => b.timestamp - a.timestamp);
  }

  async function get(id) {
    const db = await open();
    return reqP(db.transaction(STORE, 'readonly').objectStore(STORE).get(id));
  }

  async function remove(id) {
    const db = await open();
    return reqP(db.transaction(STORE, 'readwrite').objectStore(STORE).delete(id));
  }

  async function bulkPut(entries) {
    const db = await open();
    const tx = db.transaction(STORE, 'readwrite');
    const os = tx.objectStore(STORE);
    entries.forEach((e) => os.put(e));
    return new Promise((res, rej) => {
      tx.oncomplete = () => res(entries.length);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  }

  /* ---------- consultas derivadas (dataset pequeño → en memoria) ---------- */

  // Nombres de ejercicio ya usados, ordenados por uso más reciente
  async function usedExercises() {
    const all = await getAll(); // ya viene desc por timestamp
    const seen = new Set();
    const out = [];
    for (const e of all) {
      if (!seen.has(e.ejercicio)) { seen.add(e.ejercicio); out.push(e.ejercicio); }
    }
    return out;
  }

  // Última sesión registrada de un ejercicio (para "última vez")
  async function lastFor(nombre) {
    const all = await getAll();
    return all.find((e) => e.ejercicio === nombre) || null;
  }

  // Todas las sesiones de un ejercicio, desc
  async function historyFor(nombre) {
    const all = await getAll();
    return all.filter((e) => e.ejercicio === nombre);
  }

  /* ---------- export / import ---------- */

  // days = número de días hacia atrás (null/0 = todo el histórico).
  // Formato compacto: una serie por línea y sin campos vacíos → archivo mucho
  // más pequeño para pegar en un chat, pero sigue siendo JSON válido e importable.
  async function exportJSON(days) {
    let all = await getAll();
    if (days) {
      const limite = Date.now() - days * 86400000;
      all = all.filter((e) => e.timestamp >= limite);
    }
    const lineas = all.map((e) => {
      const o = { id: e.id, fecha: e.fecha, timestamp: e.timestamp, ejercicio: e.ejercicio };
      if (e.grupo) o.grupo = e.grupo;
      o.peso = e.peso;
      const sets = (e.sets || []).slice();
      while (sets.length && (sets[sets.length - 1] === null || sets[sets.length - 1] === undefined)) sets.pop();
      o.sets = sets;
      if (e.rir !== null && e.rir !== undefined) o.rir = e.rir;
      if (e.gym) o.gym = e.gym;
      if (e.fatiga != null) o.fatiga = e.fatiga;
      const desc = e.descansos || [];
      if (desc.some((s) => s > 0)) o.descansos = desc;
      if (e.durSeries && e.durSeries.length) o.durSeries = e.durSeries;
      if (e.molestias) o.molestias = e.molestias;
      if (e.nota) o.nota = e.nota;
      return '  ' + JSON.stringify(o);
    });
    return '[\n' + lineas.join(',\n') + '\n]';
  }

  async function exportCSV() {
    const all = await getAll();
    const head = ['fecha', 'gimnasio', 'ejercicio', 'grupo', 'peso', 's1', 's2', 's3', 's4', 's5', 's6',
      'rir', 'volumen', 'e1rm', 'descanso_medio_seg', 'fatiga', 'molestias', 'nota'];
    const esc = (v) => {
      const s = (v ?? '') + '';
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const rows = all.map((e) => {
      const reps = (e.sets || []).reduce((a, s) => a + (s || 0), 0);
      const vol = Math.round((+e.peso || 0) * reps) || '';
      const d = (e.descansos || []).filter((s) => s > 0);
      const dm = d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : '';
      // Misma formula que e1rmDe en app.js: carga x (1 + (reps + RIR)/30).
      // Ver claude/resumen-semanal-formato.md. Si se cambia aqui, cambiar alli.
      const mejor = Math.max(0, ...(e.sets || []).map((s) => s || 0));
      const rirE = e.rir == null ? 0 : +e.rir;
      const e1 = +e.peso > 0 && mejor > 0
        ? Math.round(+e.peso * (1 + (mejor + rirE) / 30) * 10) / 10 : '';
      return [
        e.fecha, e.gym ?? '', e.ejercicio, e.grupo ?? '', e.peso,
        e.sets?.[0] ?? '', e.sets?.[1] ?? '', e.sets?.[2] ?? '', e.sets?.[3] ?? '',
        e.sets?.[4] ?? '', e.sets?.[5] ?? '',
        e.rir ?? '', vol, e1, dm, e.fatiga ?? '', e.molestias ?? '', e.nota ?? '',
      ].map(esc).join(',');
    });
    return [head.join(','), ...rows].join('\n');
  }

  // Importa un backup JSON. Sobrescribe por id (mismo id = misma serie).
  async function importJSON(text) {
    const data = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error('El archivo no es una lista de series.');
    const clean = data.filter((e) => e && e.id && e.ejercicio);
    if (!clean.length) throw new Error('No se encontraron series válidas.');
    await bulkPut(clean);
    return clean.length;
  }

  // Renombra un ejercicio en todas sus series. Si newName ya existe, se fusionan
  // (las series renombradas adoptan el grupo del ejercicio destino).
  async function renameExercise(oldName, newName) {
    const all = await getAll();
    const target = all.find((e) => e.ejercicio === newName);
    const targetGrupo = target ? target.grupo : null;
    const toUpdate = all
      .filter((e) => e.ejercicio === oldName)
      .map((e) => ({ ...e, ejercicio: newName, grupo: targetGrupo || e.grupo }));
    if (!toUpdate.length) return { count: 0, merged: false };
    await bulkPut(toUpdate);
    return { count: toUpdate.length, merged: !!target };
  }

  // Limpieza del catálogo en una pasada: renombra o fusiona nombres y corrige
  // grupos mal puestos. Solo escribe lo que de verdad cambia, así que se puede
  // dejar corriendo en cada arranque sin reescribir la base ni disparar la nube.
  async function limpiarCatalogo(fusiones, grupos) {
    const all = await getAll();
    const porNombre = {};
    all.forEach((e) => { (porNombre[e.ejercicio] = porNombre[e.ejercicio] || []).push(e); });

    const cambios = new Map();   // id -> registro ya modificado
    const toca = (e) => cambios.get(e.id) || { ...e };
    let renombradas = 0, fusionadas = 0;

    (fusiones || []).forEach(([origen, destino]) => {
      const lista = porNombre[origen];
      if (!lista || !lista.length || origen === destino) return;
      const existia = !!(porNombre[destino] && porNombre[destino].length);
      // Al fusionar, las series absorbidas se quedan con el grupo del destino.
      const grupoDestino = existia ? porNombre[destino][0].grupo : null;
      lista.forEach((e) => {
        const r = toca(e);
        r.ejercicio = destino;
        if (grupoDestino) r.grupo = grupoDestino;
        cambios.set(e.id, r);
      });
      porNombre[destino] = (porNombre[destino] || []).concat(lista);
      delete porNombre[origen];
      if (existia) fusionadas += lista.length; else renombradas += lista.length;
    });

    let reagrupadas = 0;
    Object.entries(grupos || {}).forEach(([nombre, grupo]) => {
      (porNombre[nombre] || []).forEach((e) => {
        const r = toca(e);
        if (r.grupo === grupo) return;
        r.grupo = grupo;
        cambios.set(e.id, r);
        reagrupadas++;
      });
    });

    if (!cambios.size) return { renombradas: 0, fusionadas: 0, reagrupadas: 0, total: 0 };
    await bulkPut([...cambios.values()]);
    return { renombradas, fusionadas, reagrupadas, total: cambios.size };
  }

  // Cambia el grupo muscular de un ejercicio en todas sus series.
  async function regroupExercise(name, grupo) {
    const all = await getAll();
    const toUpdate = all.filter((e) => e.ejercicio === name).map((e) => ({ ...e, grupo }));
    if (!toUpdate.length) return 0;
    await bulkPut(toUpdate);
    return toUpdate.length;
  }

  // Asigna gimnasio a todas las series de un día (para etiquetar sesiones pasadas).
  async function setDayGym(fecha, gym) {
    const all = await getAll();
    const toUpdate = all.filter((e) => e.fecha === fecha).map((e) => (gym ? { ...e, gym } : (() => {
      const o = { ...e }; delete o.gym; return o;
    })()));
    if (!toUpdate.length) return 0;
    await bulkPut(toUpdate);
    return toUpdate.length;
  }

  // Pasa las series de un día de un gimnasio a otro, sin tocar las de otros
  // gimnasios ese mismo día. Devuelve cuántas cambió (0 si ya estaba hecho).
  async function moverDiaGym(fecha, de, a) {
    const all = await getAll();
    const toUpdate = all.filter((e) => e.fecha === fecha && e.gym === de).map((e) => ({ ...e, gym: a }));
    if (!toUpdate.length) return 0;
    await bulkPut(toUpdate);
    return toUpdate.length;
  }

  /* ---------------- medidas corporales (peso y cintura) ---------------- */

  // Guarda o corrige las medidas de un día. Los campos vacíos se quitan, para
  // que apuntar solo la cintura no borre el peso que ya hubiera.
  async function cuerpoPut({ fecha, peso, cintura, nota }) {
    const db = await open();
    const previo = await cuerpoGet(fecha);
    const reg = { fecha, ...(previo || {}) };
    if (peso !== undefined) { if (peso === null || peso === '') delete reg.peso; else reg.peso = +peso; }
    if (cintura !== undefined) { if (cintura === null || cintura === '') delete reg.cintura; else reg.cintura = +cintura; }
    if (nota !== undefined) { if (!nota) delete reg.nota; else reg.nota = nota; }
    reg.fecha = fecha;
    // Un día sin ninguna medida no se guarda: se borra.
    if (reg.peso === undefined && reg.cintura === undefined) return cuerpoRemove(fecha);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CUERPO, 'readwrite');
      tx.objectStore(STORE_CUERPO).put(reg);
      tx.oncomplete = () => resolve(reg);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function cuerpoGet(fecha) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE_CUERPO, 'readonly').objectStore(STORE_CUERPO).get(fecha);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  // Todas las medidas, de la más reciente a la más antigua.
  async function cuerpoAll() {
    const db = await open();
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE_CUERPO, 'readonly').objectStore(STORE_CUERPO).getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => (a.fecha < b.fecha ? 1 : -1)));
      req.onerror = () => reject(req.error);
    });
  }

  async function cuerpoRemove(fecha) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_CUERPO, 'readwrite');
      tx.objectStore(STORE_CUERPO).delete(fecha);
      tx.oncomplete = () => resolve(null);
      tx.onerror = () => reject(tx.error);
    });
  }

  // Para la copia en GitHub: una línea por día, de la más antigua a la más nueva.
  async function exportCuerpo() {
    const all = (await cuerpoAll()).slice().reverse();
    const lineas = all.map((e) => {
      const o = { fecha: e.fecha };
      if (e.peso !== undefined) o.peso = e.peso;
      if (e.cintura !== undefined) o.cintura = e.cintura;
      if (e.nota) o.nota = e.nota;
      return '  ' + JSON.stringify(o);
    });
    return '[\n' + lineas.join(',\n') + '\n]';
  }

  // Renombra gimnasios ya guardados (p. ej. "Curro" -> "Torre Picasso"), para que
  // los días etiquetados con un nombre antiguo no se queden fuera de la lista.
  async function renombrarGyms(mapa) {
    const all = await getAll();
    const toUpdate = all
      .filter((e) => e.gym && mapa[e.gym])
      .map((e) => ({ ...e, gym: mapa[e.gym] }));
    if (!toUpdate.length) return 0;
    await bulkPut(toUpdate);
    return toUpdate.length;
  }

  // Reasigna el grupo muscular de las series que quedaron en "Otros" (o sin grupo),
  // según un mapa ejercicio -> grupo. No toca las que ya tienen un grupo real.
  async function migrarGrupos(mapa) {
    const all = await getAll();
    const toUpdate = all.filter((e) => {
      const destino = mapa[e.ejercicio];
      return destino && (!e.grupo || e.grupo === 'Otros') && e.grupo !== destino;
    }).map((e) => ({ ...e, grupo: mapa[e.ejercicio] }));
    if (!toUpdate.length) return 0;
    await bulkPut(toUpdate);
    return toUpdate.length;
  }

  // Elimina todas las series de un día concreto.
  async function deleteDay(fecha) {
    const all = await getAll();
    const ids = all.filter((e) => e.fecha === fecha).map((e) => e.id);
    if (!ids.length) return 0;
    const db = await open();
    const tx = db.transaction(STORE, 'readwrite');
    const os = tx.objectStore(STORE);
    ids.forEach((id) => os.delete(id));
    return new Promise((res, rej) => {
      tx.oncomplete = () => res(ids.length);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  }

  // Elimina un ejercicio y todas sus series.
  async function deleteExercise(name) {
    const all = await getAll();
    const ids = all.filter((e) => e.ejercicio === name).map((e) => e.id);
    if (!ids.length) return 0;
    const db = await open();
    const tx = db.transaction(STORE, 'readwrite');
    const os = tx.objectStore(STORE);
    ids.forEach((id) => os.delete(id));
    return new Promise((res, rej) => {
      tx.oncomplete = () => res(ids.length);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  }

  return {
    put, getAll, get, remove,
    usedExercises, lastFor, historyFor,
    renameExercise, deleteExercise, regroupExercise, deleteDay,
    setDayGym, migrarGrupos, renombrarGyms, moverDiaGym, limpiarCatalogo,
    cuerpoPut, cuerpoGet, cuerpoAll, cuerpoRemove, exportCuerpo,
    exportJSON, exportCSV, importJSON,
  };
})();
