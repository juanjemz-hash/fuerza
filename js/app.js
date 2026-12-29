/* ------------------------------------------------------------------ *
 *  app.js — UI y lógica de Fuerza
 * ------------------------------------------------------------------ */

// Versión visible de la app (sube junto con la caché del service worker).
const APP_VERSION = 'v40';

// Gimnasios. Las máquinas con la misma etiqueta NO son comparables entre sitios,
// así que cada serie guarda dónde se hizo y las comparaciones se filtran por gimnasio.
const GIMNASIOS = ['Torre Picasso', 'Madrid Río', 'Sol', 'Embajadores', 'Córdoba Gran Capitán', 'Córdoba El Tablero'];

// Nombres antiguos -> nuevos. Se corrigen una vez, al arrancar, para que los días
// ya etiquetados no se queden fuera de la lista.
const RENOMBRAR_GYM = {
  'Curro': 'Torre Picasso',
  'VivaGym': 'Embajadores',
  // v40 (29-dic-2026): en Córdoba hay dos gimnasios. El "Córdoba" de antes era Gran Capitán.
  'Córdoba': 'Córdoba Gran Capitán',
};

// Días concretos que se apuntaron en el gimnasio equivocado. Se corrigen una vez,
// al arrancar, y solo las series de ese día que sigan en el gimnasio de origen.
const MOVER_DIA_GYM = [
  // 29-dic-2026: Pierna A fue en El Tablero, el gimnasio nuevo; se apuntó como "Córdoba".
  { fecha: '2026-12-29', de: 'Córdoba Gran Capitán', a: 'Córdoba El Tablero' },
];

// Ejercicios que quedaron en "Otros" y sí tienen grupo claro. Se corrige una vez,
// al arrancar, sobre las series que estén en "Otros" o sin grupo.
const REAGRUPAR = {
  'Lunges barra asistida': 'Cuádriceps',
  'Leg extensión máquina dual': 'Cuádriceps',
  'Leg curl tumbado': 'Isquios y glúteo',
  'Leg curl sentado máquina dual': 'Isquios y glúteo',
  'Curl martillo mancuernas': 'Bíceps',
  'Curl biceps cuerda': 'Bíceps',
  'Elevación gemelos': 'Gemelos',
  'Extension triceps cuerda': 'Tríceps',
  'Extensión tríceps mancuerna': 'Tríceps',
  'Seated triceps': 'Tríceps',
  'Extension triceps máquina': 'Tríceps',
  'Aperturas mancuernas': 'Pecho',
  'Press tumbado a una mano (prono -discos)': 'Pecho',
  'Press hombro unilateral máquina': 'Hombro',
  'Iso lateral front lat / 1 mano': 'Espalda',
  'Pull down unilateral máquina polea': 'Espalda',
};
// Se quedan fuera a propósito: los dos "Superset bíceps/tríceps" (son dos grupos,
// asignarles uno sería inventar) y "Antebrazo barra Z" (no hay grupo de antebrazo).

// Ejercicios por grupo muscular. Bootstrapea el selector la primera vez;
// cualquier ejercicio que registres pasa a mostrarse por uso reciente.
// Para cambiar los grupos, edita solo esta lista.
const GRUPOS = [
  ['Pecho', ['Press banca', 'Press inclinado mancuernas', 'Aperturas', 'Fondos']],
  ['Espalda', ['Dominadas', 'Jalón al pecho', 'Remo con barra', 'Remo mancuerna']],
  ['Hombro', ['Press militar', 'Elevaciones laterales', 'Face pull']],
  ['Bíceps', ['Curl bíceps', 'Curl martillo']],
  ['Tríceps', ['Extensiones de tríceps', 'Press francés']],
  ['Cuádriceps', ['Sentadilla', 'Prensa', 'Extensión de cuádriceps', 'Zancadas']],
  ['Isquios y glúteo', ['Peso muerto rumano', 'Curl femoral', 'Hip thrust']],
  ['Gemelos', ['Gemelos de pie']],
  ['Core', ['Rueda abdominal', 'Elevaciones de piernas', 'Pallof press']],
];

const GRUPO_NOMBRES = GRUPOS.map((g) => g[0]);
const SEED = GRUPOS.flatMap((g) => g[1]);
const EJ_GRUPO = {};
GRUPOS.forEach(([grupo, ejs]) => ejs.forEach((e) => { EJ_GRUPO[e] = grupo; }));
function grupoDe(nombre) { return EJ_GRUPO[nombre] || state.learnedGroups[nombre] || 'Otros'; }

const state = {
  tab: 'log',
  selectedExercise: null,
  selectedGroup: null,   // null = "Todos"
  detail: null,
  exerciseList: [],
  usedSet: new Set(),
  learnedGroups: {},     // ejercicio -> grupo, aprendido de los datos (importados o registrados)
  usoCount: {},          // ejercicio -> nº de series registradas (para ordenar por uso)
  histGroup: null,       // filtro del historial por grupo muscular
  histExercise: null,    // filtro del historial por ejercicio (dentro del grupo)
  histSearch: '',        // búsqueda de texto en el historial
  estado: null,          // datos del día de intervals.icu (pestaña Estado)
  estadoError: null,     // último error al conectar con intervals.icu
  estadoCargando: false,
  detailVol: 'peso',     // qué dibuja la gráfica del detalle: 'peso' o 'volumen'
  editId: null,          // id de la serie que se está editando
  editPick: false,       // en la pantalla de editar, con el selector de ejercicio abierto
  editDraft: null,       // lo tecleado al editar, para no perderlo al ir al selector
  renameFor: null,       // ejercicio que se está renombrando/fusionando
  renameQuery: '',       // texto escrito en la pantalla de renombrar
  draft: null,           // formulario a medio rellenar, para no perderlo al cambiar de pestaña
  gym: null,             // gimnasio de la sesión de hoy; se pega a todas las series del día
  detailGym: null,       // filtro de gimnasio dentro de la ficha de un ejercicio
  gymPara: null,         // fecha del día del historial cuyo selector de gimnasio está abierto
  fatiga: null,          // 1-5 marcado para el primer ejercicio del día
  cuerpo: [],            // medidas corporales (peso y cintura), de la más reciente a la más antigua
};

/* ---------------------------- helpers ---------------------------- */

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Normaliza para buscar sin distinguir mayúsculas ni tildes ("jalon" encuentra "Jalón").
function normalizar(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Distancia de edición acotada: cuántas letras hay que cambiar, quitar o añadir
// para pasar de a a b. Se corta en `tope` porque más allá no nos sirve de nada.
function distancia(a, b, tope) {
  if (Math.abs(a.length - b.length) > tope) return tope + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const fila = [i];
    let mejor = i;
    for (let j = 1; j <= b.length; j++) {
      const c = Math.min(prev[j] + 1, fila[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      fila[j] = c; if (c < mejor) mejor = c;
    }
    if (mejor > tope) return tope + 1;
    prev = fila;
  }
  return prev[b.length];
}

// ¿Vale este nombre para lo que se está escribiendo? Devuelve una puntuación
// (más alta, mejor) o 0 si no vale. Aguanta erratas de una letra —la ñ en vez
// de la l, que están pegadas en el teclado— y las palabras en cualquier orden.
function puntuaBusqueda(q, nombre) {
  if (!q) return 1;
  const n = normalizar(nombre);
  if (n.includes(q)) return 1e6 - n.indexOf(q);        // lo que encaja literal, primero
  const pal = n.split(/[^a-z0-9]+/).filter(Boolean);
  const term = q.split(/[^a-z0-9]+/).filter(Boolean);
  // Los aciertos valen miles y las adivinanzas unidades, así que por muchas
  // palabras que se escriban una adivinanza nunca alcanza a un acierto.
  let total = 0;
  for (const t of term) {
    let mejor = 0;
    for (const w of pal) {
      if (w.startsWith(t)) { mejor = Math.max(mejor, 30000); continue; }
      if (w.includes(t)) { mejor = Math.max(mejor, 20000); continue; }
      const tope = t.length >= 6 ? 2 : t.length >= 3 ? 1 : 0;
      if (tope) {
        const d = distancia(t, w.slice(0, t.length + tope), tope);
        if (d <= tope) mejor = Math.max(mejor, 15 - d * 4);
      }
    }
    if (!mejor) return 0;      // una palabra que no encaja en nada descarta el nombre
    total += mejor;
  }
  return total;
}

// A partir de aquí es un acierto; por debajo, una adivinanza.
const UMBRAL_ACIERTO = 1000;

// Ordena una lista de nombres por lo bien que encajan con la búsqueda.
function filtraPorBusqueda(lista, q, desempate) {
  if (!q) return lista;
  const res = lista
    .map((nom) => [nom, puntuaBusqueda(q, nom)])
    .filter((x) => x[1] > 0)
    .sort((a, b) => b[1] - a[1] || (desempate ? desempate(b[0]) - desempate(a[0]) : 0));
  // Si hay aciertos de verdad, las adivinanzas sobran: solo estorban.
  const hayAciertos = res.length && res[0][1] >= UMBRAL_ACIERTO;
  return (hayAciertos ? res.filter((x) => x[1] >= UMBRAL_ACIERTO) : res).map((x) => x[0]);
}

// Un nombre con barra quiere decir "no apunté cuál de los dos", y deja series
// del histórico sin saber qué fueron. Un signo suelto al final es un dedazo.
function problemaNombre(nom) {
  const t = String(nom || '').trim();
  if (!t) return 'Ponle nombre al ejercicio';
  if (t.includes('/')) return 'Sin barras: elige uno de los dos o escribe el aparato concreto';
  if (/[-–—·,;:]$/.test(t)) return 'El nombre acaba en un signo suelto';
  return null;
}

// Si ya existe el mismo nombre escrito de otra forma (tildes, mayúsculas),
// se reutiliza en vez de crear un duplicado.
function nombreExistente(nom) {
  const q = normalizar(String(nom || '').trim());
  return (state.exerciseList || []).find((x) => normalizar(x) === q) || null;
}

function todayISO(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtDate(iso, opts = { weekday: 'short', day: 'numeric', month: 'short' }) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('es-ES', opts);
}

function daysAgo(iso) {
  const today = new Date(todayISO() + 'T00:00:00');
  const then = new Date(iso + 'T00:00:00');
  const diff = Math.round((today - then) / 86400000);
  if (diff <= 0) return 'hoy';
  if (diff === 1) return 'ayer';
  return `hace ${diff} días`;
}

function rirColorVar(r) {
  if (r === null || r === undefined) return 'var(--muted)';
  if (r === 0) return 'var(--danger)';
  if (r <= 2) return 'var(--good)';
  if (r === 3) return 'var(--warn)';
  return 'var(--danger)';
}

/* ---- volumen y descansos ---- */

// Volumen de un ejercicio: peso × repeticiones totales. Es el tonelaje movido.
function volumenDe(e) {
  const reps = (e.sets || []).reduce((a, s) => a + (s || 0), 0);
  return Math.round((+e.peso || 0) * reps);
}

function seriesDe(e) {
  return (e.sets || []).filter((s) => s !== null && s !== undefined && s !== '').length;
}

// Por encima de una tonelada se lee mejor en toneladas.
function fmtVol(kg) {
  if (!kg) return '—';
  if (kg >= 1000) return (kg / 1000).toFixed(1).replace('.', ',') + ' t';
  return kg.toLocaleString('es-ES') + ' kg';
}

// Ejercicios sin carga (dominadas, fondos, core…): peso 0 = peso corporal.
function pesoStr(p) { return +p > 0 ? `${+p} kg` : 'Peso corporal'; }

// 1RM estimado (Epley) a partir de la mejor serie. Sin carga no tiene sentido.
// e1RM = carga x (1 + (reps + RIR)/30), segun claude/resumen-semanal-formato.md.
// NO es Epley a secas: el RIR cuenta. Una serie a RIR 3 vale lo que una de 3 reps mas.
// Sin RIR apuntado se cuenta 0, asi que el valor es un suelo, no una estimacion.
function e1rmDe(e) {
  const mejor = Math.max(0, ...(e.sets || []).map((s) => s || 0));
  if (!(+e.peso > 0) || !mejor) return null;
  const rir = e.rir == null ? 0 : +e.rir;
  return Math.round(+e.peso * (1 + (mejor + rir) / 30) * 10) / 10;
}

function fmtE1rm(v) { return v == null ? '—' : String(+v.toFixed(1)).replace('.', ',') + ' kg'; }

// Gimnasios presentes en un conjunto de series, del más reciente al más antiguo.
function gymsDe(entries) {
  const out = [];
  entries.forEach((e) => { if (e.gym && !out.includes(e.gym)) out.push(e.gym); });
  return out;
}

/* ------------------- volumen semanal y fallos del día ------------------- *
 * Objetivos del bloque de volumen: prioritarios 14-18 series/semana, resto
 * 8-12, y como mucho ~10 series directas por músculo en una misma sesión.
 * La regla de fallo: RIR 0 solo en el primer ejercicio del día.
 * ------------------------------------------------------------------------ */
// Objetivos del bloque de volumen, para contrastar las medidas corporales.
// Si cambia el bloque, se cambian aquí.
const OBJ_CUERPO = {
  desde: '2026-12-21',   // lunes del mesociclo 1
  pesoBase: 83,          // kg al empezar
  ritmo: [0.1, 0.2],     // kg por semana
  cinturaBase: 85,       // cm al empezar
  cinturaTope: 87,       // cm: condición de parada del bloque
};

// Mesociclo en curso: semanas de lunes a domingo y la escalera de RIR del bloque.
// Al abrir el siguiente mesociclo se cambia el inicio y el nombre.
const MESOCICLO = {
  nombre: 'M1',
  inicio: '2026-12-21',
  rir: [3, 2, 2, 1, null],   // null = semana de descarga: mitad de series
  diasPlan: 5,               // días de entreno por semana
  descansosMin: 2,
};

const PRIORITARIOS = ['Pecho', 'Hombro', 'Bíceps', 'Tríceps'];
const TOPE_SESION = 10;   // series directas por músculo en una sesión
// ---- Limpieza del catálogo (v39, 28-dic-2026) ----
// Auditoría de los 88 nombres: había el mismo ejercicio escrito de cinco formas,
// tildes a medias, erratas y nombres con barra que quieren decir "no apunté cuál".
// Solo entran aquí las fusiones donde el nombre que se absorbe es claramente el
// mismo movimiento Y lleva tiempo sin usarse, que es lo que pidió Juan.
// Lo dudoso se queda fuera a propósito: ver el resumen de esa fecha.
const FUSIONES = [
  // mismo ejercicio, nombre viejo que ya no usa
  ['Extendsion 1 pierna', 'Leg extension 1 pierna'],              // errata, 3 series, sep
  ['Extension 1 pierna', 'Leg extension 1 pierna'],               // 1 serie, abril
  ['Extensión de pierna', 'Leg extension 2 piernas'],             // 1 serie, abril
  ['Prensa de pierna', 'Leg press'],                              // 1 serie, abril
  ['Pull down unilateral máquina polea', 'Jalón polea'],          // 1 serie, agosto
  ['Press banca barra inclinado', 'Press inclinado barra'],       // 1 serie, 3-dic
  ['Press una mano mancuerna (inclinado)', 'Press inclinado mancuernas'],
  ['Press una mano máquina', 'Press pecho unilateral máquina'],
  ['Press hombro unilateral máquina', 'Press hombro unilateral discos'],
  ['Extension tríceps mancuerna sentado', 'Extensión tríceps mancuerna'],
  ['Curl biceps mancuerna banco inclinado', 'Curl bíceps mancuernas'],
  ['Elevación lateral a una mano disco de pie', 'Elevación lateral una mano'],
  // solo tildes y erratas: se renombra, no se fusiona con nada
  ['Extension triceps cuerda', 'Extensión tríceps cuerda'],
  ['Extension triceps máquina', 'Extensión tríceps máquina'],
  ['Extension gemelos maquina', 'Extensión gemelos máquina'],
  ['Curl biceps barra Z', 'Curl bíceps barra Z'],
  ['Curl biceps cuerda', 'Curl bíceps cuerda'],
  ['Curl biceps polea', 'Curl bíceps polea'],
  ['Elevacion lateral maquina', 'Elevación lateral máquina'],
  ['Curl bíceps barra -', 'Curl bíceps barra'],                   // guion suelto del 26-dic
  // fuera las barras, que escondían qué aparato fue
  ['Press máquina discos / 1 mano', 'Press máquina discos 1 mano'],
  ['Superset bíceps/trícpes mancuernas', 'Superset bíceps-tríceps mancuernas'],
  ['Superset bíceps/tríceps cuerda', 'Superset bíceps-tríceps cuerda'],
  // Estos tres mezclan dos aparatos de verdad (el press inclinado va de 25 a 70
  // kg), así que NO se fusionan con nada: se renombran al estilo que ya usaba
  // Juan en "Remo sin especificar", y con el botón nuevo de editar puede ir
  // resolviéndolos serie a serie cuando le apetezca.
  ['Press inclinado rack/máquina', 'Press inclinado sin especificar'],
  ['Press hombro barra/máquina', 'Press hombro sin especificar'],
  ['Leg curl sentado/tumbado', 'Leg curl sin especificar'],
  ['Shoulder press máquina prono', 'Press hombro máquina prono'],
  // D.Y. es Dorian Yates: es el remo Hammer, no un jalón. Son dos aparatos
  // distintos, así que se aclaran los nombres pero NO se fusionan entre sí.
  ['Iso-lateral D.Y', 'Remo Hammer D.Y.'],
  ['Iso lateral front lat / 1 mano', 'Jalón Hammer front lat 1 mano'],
];

// Grupos que estaban mal y descuadraban el volumen semanal.
const GRUPOS_FIJOS = {
  'Press tumbado (discos)': 'Pecho',          // estaba en Cuádriceps
  'Press banca barra': 'Pecho',               // 1 serie suelta en Hombro
  'Press plano mancuernas': 'Pecho',          // 1 en Pecho, 1 en Hombro
  'Pec fly máquina': 'Pecho',                 // 6 en Hombro, 5 en Pecho
  'Aperturas polea': 'Pecho',                 // 1 en Espalda
  'Elevación lateral': 'Hombro',              // 1 serie en Bíceps
  'Rear delt máquina': 'Hombro',              // estaba partido 10 Espalda / 7 Hombro
  'Extensión tríceps mancuerna': 'Tríceps',
};

const TOPE_DIA = [18, 20]; // regla 6: series de la sesión entera. Nada de añadidos al final

function objetivoDe(grupo) { return PRIORITARIOS.includes(grupo) ? [14, 18] : [8, 12]; }

// Lunes de la semana a la que pertenece una fecha ISO.
function lunesDe(iso) {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return todayISO(d);
}

// El grupo guardado en la serie manda: es el que corrigió la migración y no
// depende de que la lista de ejercicios se haya cargado ya. grupoDe() es el
// respaldo para series antiguas que no lo tengan.
function grupoEntrada(e) { return e.grupo || grupoDe(e.ejercicio); }

// Series por grupo muscular entre dos fechas ISO, ambas incluidas.
function seriesPorGrupo(all, desde, hasta) {
  const out = {};
  all.forEach((e) => {
    if (e.fecha < desde || e.fecha > hasta) return;
    const g = grupoEntrada(e);
    out[g] = (out[g] || 0) + seriesDe(e);
  });
  return out;
}

// Ejercicios llevados a fallo hoy (RIR 0). La regla permite uno, el primero.
function fallosHoy(all) {
  return all.filter((e) => e.fecha === todayISO() && e.rir === 0);
}

// Regla 6: tope de series de la sesion entera, no solo por musculo.
function seriesSesion(all, fecha = todayISO()) {
  return all.reduce((a, e) => a + (e.fecha === fecha ? seriesDe(e) : 0), 0);
}

// Regla 7: el mismo gesto no se repite en una sesion; el volumen se reparte entre dias.
function yaHechoHoy(all, nombre, fecha = todayISO()) {
  return all.some((e) => e.fecha === fecha && e.ejercicio === nombre);
}

// LIMITACIONES ACTIVAS del proyecto.
// CODO DERECHO: alta medica, confirmada por Juan el 25-dic-2026. El veto de
// curl con barra recta o Z, supinacion/pronacion cargada y antebrazo directo
// queda LEVANTADO. Se deja el patron escrito y desactivado por si hubiera que
// volver a ponerlo: basta con devolverlo a la lista de abajo.
// const VETO_CODO = /^(?!.*\bleg\b)(?=.*(curl|antebraz|muñec))(?=.*(barra\s*z|barra\s*recta|barra\b)).*/i;
//
// HOMBRO: alta medica con indicacion de ir con cabeza, asi que esta sigue.
const SIN_FALLO_HOMBRO = /press\s+hombro|press\s+militar|overhead/i;

// 'veto' = prohibido hasta el alta medica. 'cuidado' = permitido pero nunca a fallo.
function limitacionDe(nombre) {
  const n = nombre || '';
  if (SIN_FALLO_HOMBRO.test(n)) {
    return { tipo: 'cuidado', txt: 'Press por encima de la cabeza: <b>nunca a fallo</b>. Deja siempre una repetición dentro.' };
  }
  return null;
}

// Dos maquinas con el mismo nombre. Busca el hueco mas grande entre las cargas
// del historial: si a los dos lados hay al menos 2 sesiones y la de arriba pesa
// mas de 1,5 veces la de abajo, es otro aparato, no progresion.
function dosMaquinas(hist) {
  const pesos = hist.map((e) => +e.peso).filter((p) => p > 0).sort((a, b) => a - b);
  if (pesos.length < 4) return null;
  let corte = -1, mejor = 1.5;
  for (let i = 1; i < pesos.length; i++) {
    const r = pesos[i] / pesos[i - 1];
    if (r > mejor && i >= 2 && pesos.length - i >= 2) { mejor = r; corte = i; }
  }
  if (corte < 0) return null;
  const bajo = pesos.slice(0, corte), alto = pesos.slice(corte);
  const media = (a) => Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10;
  return { bajo: media(bajo), alto: media(alto), nBajo: bajo.length, nAlto: alto.length };
}

// En qué semana del mesociclo estamos y qué RIR toca. null fuera del mesociclo.
function semanaMeso(fecha = todayISO()) {
  const ini = lunesDe(MESOCICLO.inicio);
  const n = Math.floor((new Date(lunesDe(fecha) + 'T00:00:00') - new Date(ini + 'T00:00:00')) / 604800000) + 1;
  if (n < 1 || n > MESOCICLO.rir.length) return null;
  return { n, total: MESOCICLO.rir.length, rir: MESOCICLO.rir[n - 1], descarga: MESOCICLO.rir[n - 1] === null };
}

// Días entrenados en la semana en curso y descansos que quedan.
function semanaEntrenos(all) {
  const desde = lunesDe(todayISO());
  const dias = new Set(all.filter((e) => e.fecha >= desde).map((e) => e.fecha));
  const quedan = 7 - dias.size;
  return { dias: dias.size, plan: MESOCICLO.diasPlan, quedan, apretado: quedan < MESOCICLO.descansosMin };
}

// La fatiga se apunta una vez al día, en el primer ejercicio.
function fatigaHoy(all) {
  const e = all.find((x) => x.fecha === todayISO() && x.fatiga != null);
  return e ? +e.fatiga : null;
}

function luzDe(n, [lo, hi]) {
  if (n > hi) return { clase: 'rojo', txt: `${n - hi} de más` };
  if (n < lo) return { clase: 'gris', txt: `faltan ${lo - n}` };
  return { clase: 'verde', txt: 'en rango' };
}

// Bloque de la semana en curso: una fila por grupo, con su luz.
function semaforoHTML(all) {
  const desde = lunesDe(todayISO());
  const sem = seriesPorGrupo(all, desde, todayISO());
  const grupos = GRUPO_NOMBRES.filter((g) => g !== 'Core' || sem[g]);
  const filas = grupos.map((g) => {
    const n = sem[g] || 0;
    const obj = objetivoDe(g);
    const { clase, txt } = luzDe(n, obj);
    const pct = Math.min(100, Math.round((n / obj[1]) * 100));
    return `
      <div class="sem__row">
        <span class="sem__name">${esc(g)}${PRIORITARIOS.includes(g) ? '<small class="sem__prio">·prioritario</small>' : ''}</span>
        <span class="sem__bar"><i class="sem__fill sem__fill--${clase}" style="width:${pct}%"></i></span>
        <span class="sem__num num">${n}<small>/${obj[0]}-${obj[1]}</small></span>
        <span class="sem__luz sem__luz--${clase}">${txt}</span>
      </div>`;
  }).join('');
  const dias = new Set(all.filter((e) => e.fecha >= desde).map((e) => e.fecha)).size;
  return `
    <section class="sem">
      <p class="section-label">Esta semana · desde el ${fmtDate(desde, { day: 'numeric', month: 'short' })} · ${dias} día${dias === 1 ? '' : 's'}</p>
      ${filas}
    </section>`;
}

/* ---------------------- medidas corporales ---------------------- */

function num1(v) { return v == null ? '—' : String(+(+v).toFixed(1)).replace('.', ','); }
// Igual, pero el decimal no se cae nunca: un ritmo de '+0' parece un error,
// '+0,0' dice lo que es, que esa semana no se ha movido.
function num1f(v) { return v == null ? '—' : (+v).toFixed(1).replace('.', ','); }

function semanasEntre(a, b) { return (new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 604800000; }

// La cintura cierra el bloque de volumen, asi que el veredicto no puede salir de
// una medida suelta: el 26-dic-2026 Juan enseño sus 9 medidas de Salud desde
// finales de septiembre y seis estan en 85, con dos picos (mediados de octubre y
// 17-dic, 88) que vuelven a 85 en la medida siguiente. Un dia hinchado mueve el
// abdomen mas que un mes de grasa, asi que manda la MEDIANA de las 3 ultimas.
// Con menos de 3 el numero se enseña igual, pero marcado como provisional: no se
// cierra un bloque de 16 semanas por una lectura.
const CINTURA_N = 3;
const CINTURA_DIAS = 35;   // 3 medidas semanales caben de sobra, con margen para una semana perdida

function lecturaCintura(lista) {
  const todas = lista.filter((e) => e.cintura != null);     // ya ordenada de nueva a vieja
  if (!todas.length) return { cintura: null, n: 0 };
  const hoy = new Date(todayISO() + 'T00:00:00');
  const diasDe = (f) => Math.round((hoy - new Date(f + 'T00:00:00')) / 86400000);
  const ult = todas[0];
  const dias = diasDe(ult.fecha);

  const recientes = todas.filter((e) => diasDe(e.fecha) <= CINTURA_DIAS).slice(0, CINTURA_N);
  const firme = recientes.length >= CINTURA_N;
  const orden = recientes.map((e) => +e.cintura).sort((a, b) => a - b);
  const base = firme ? orden[Math.floor(CINTURA_N / 2)] : +ult.cintura;
  const margen = +(OBJ_CUERPO.cinturaTope - base).toFixed(1);

  return {
    cintura: base, ultima: +ult.cintura, fecha: ult.fecha, dias,
    n: recientes.length, firme, margen,
    // Sin tres medidas no se pinta alarma: el numero se ve, pero en gris.
    clase: !firme ? 'gris' : margen <= 0 ? 'rojo' : margen <= 0.5 ? 'ambar' : 'verde',
    vieja: dias >= 14 ? 'rojo' : dias >= 7 ? 'ambar' : '',
  };
}

// Pesos que ya vienen de intervals.icu (de la báscula vía Salud, o de Garmin).
// La app los descarga junto al resto del bienestar: aquí solo se leen.
function pesosDeEstado() {
  const lista = (state.estado && state.estado.lista) || [];
  const out = {};
  lista.forEach((w) => { if (w && w.id && w.weight != null) out[w.id] = +w.weight; });
  return out;
}

// La cintura va en el campo 'abdomen' de intervals.icu, en cm. Desde el 25-dic-2026
// el atajo de Juan la escribe junto al peso, asi que ya no hay que apuntarla a mano.
function cinturasDeEstado() {
  const lista = (state.estado && state.estado.lista) || [];
  const out = {};
  lista.forEach((w) => { if (w && w.id && w.abdomen != null) out[w.id] = +w.abdomen; });
  return out;
}

// Una sola serie de medidas. El peso que llega solo manda; el apuntado a mano
// cubre los días que no trae (y los anteriores a la ventana que descarga).
function serieCuerpo() {
  const porFecha = {};
  (state.cuerpo || []).forEach((e) => { porFecha[e.fecha] = { ...e }; });
  Object.entries(pesosDeEstado()).forEach(([fecha, peso]) => {
    porFecha[fecha] = { ...(porFecha[fecha] || { fecha }), peso, pesoAuto: true };
  });
  Object.entries(cinturasDeEstado()).forEach(([fecha, cintura]) => {
    porFecha[fecha] = { ...(porFecha[fecha] || { fecha }), cintura, cinturaAuto: true };
  });
  return Object.values(porFecha).sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
}

// Medias por semana. El objetivo del bloque es +0,1-0,2 kg/semana, asi que la
// fila natural es la semana: una pesada suelta se mueve mas de un kilo por agua
// y comida, y ver diez dias seguidos es ruido, no tendencia.
function semanasCuerpo(lista) {
  const por = {};
  lista.forEach((e) => {
    const k = lunesDe(e.fecha);
    const s = por[k] || (por[k] = { lunes: k, pesos: [], cintura: null, cinturaFecha: null });
    if (e.peso != null) s.pesos.push(+e.peso);
    // La cintura de la semana es la ultima que se midio esa semana.
    if (e.cintura != null && (s.cinturaFecha === null || e.fecha > s.cinturaFecha)) {
      s.cintura = +e.cintura; s.cinturaFecha = e.fecha;
    }
  });
  return Object.values(por)
    .map((s) => ({ ...s, n: s.pesos.length,
      media: s.pesos.length ? s.pesos.reduce((a, b) => a + b, 0) / s.pesos.length : null }))
    .sort((a, b) => (a.lunes < b.lunes ? 1 : -1));
}

// Grafica de las medias por semana. Las filas de numeros decian lo mismo, pero
// habia que leerlas una a una: la tendencia solo se ve dibujada. Entra la semana
// mas antigua primero y solo semanas con peso.
function grafPeso(asc) {
  const W = 320, H = 94, L = 8, R = 8, T = 22, B = 17;
  const v = asc.map((w) => w.media);
  const min = Math.min(...v), max = Math.max(...v);
  const aire = Math.max((max - min) * 0.3, 0.35);     // nunca una linea pegada al borde
  const lo = min - aire, hi = max + aire;
  const px = (i) => L + (W - L - R) * (asc.length < 2 ? 0.5 : i / (asc.length - 1));
  const py = (n) => T + (H - T - B) * (1 - (n - lo) / (hi - lo));
  const pts = v.map((n, i) => [px(i), py(n)]);
  const d = pts.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
  const ini = pts[0], fin = pts[pts.length - 1];
  const rotulo = (p, n, anchor) => `<text x="${p[0].toFixed(1)}" y="${(p[1] - 8).toFixed(1)}"
    text-anchor="${anchor}" font-size="12" font-weight="700" fill="var(--paper)">${num1(n)}</text>`;
  const dia = (w, x, anchor) => `<text x="${x}" y="${H - 4}" text-anchor="${anchor}"
    font-size="10" fill="var(--muted)">${fmtDate(w.lunes, { day: 'numeric', month: 'short' })}</text>`;
  return `<svg class="cuerpo__graf" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Media de peso por semana, de ${num1(v[0])} a ${num1(v[v.length - 1])} kilos"
      xmlns="http://www.w3.org/2000/svg">
    <polygon points="${ini[0].toFixed(1)},${H - B} ${d} ${fin[0].toFixed(1)},${H - B}" fill="var(--azul-soft)"/>
    <polyline points="${d}" fill="none" stroke="var(--azul)" stroke-width="2"
      stroke-linejoin="round" stroke-linecap="round"/>
    ${pts.slice(0, -1).map((p) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.5" fill="var(--azul-dim)"/>`).join('')}
    <circle cx="${fin[0].toFixed(1)}" cy="${fin[1].toFixed(1)}" r="4.5" fill="var(--azul)" stroke="var(--ink-2)" stroke-width="2"/>
    ${asc.length > 1 ? rotulo(ini, v[0], 'start') : ''}
    ${rotulo(fin, v[v.length - 1], asc.length > 1 ? 'end' : 'middle')}
    ${asc.length > 1 ? dia(asc[0], L, 'start') : ''}
    ${dia(asc[asc.length - 1], W - R, asc.length > 1 ? 'end' : 'middle')}
  </svg>`;
}

function cuerpoHTML() {
  const lista = serieCuerpo();
  const sem = semanasCuerpo(lista);
  const conPeso = sem.filter((w) => w.media != null);
  const act = conPeso[0] || null;                      // semana mas reciente con peso
  const prev = conPeso[1] || null;
  const [rLo, rHi] = OBJ_CUERPO.ritmo;

  // Entre dos semanas puede haber saltos: el ritmo se reparte entre las semanas
  // que las separan, no se canta como si fuera de una a la siguiente.
  const salto = prev ? Math.max(1, Math.round(semanasEntre(prev.lunes, act.lunes))) : 0;
  const ritmo = prev ? (act.media - prev.media) / salto : null;
  const rClase = ritmo === null ? 'gris' : ritmo > rHi ? 'rojo' : ritmo < rLo ? 'gris' : 'verde';

  const hero = `
    <div class="cuerpo__hero">
      <div class="cuerpo__caja">
        <b class="num">${act ? num1(act.media) : '—'}</b><span class="cuerpo__u">kg</span>
        <small>${act
          ? 'media de la semana · ' + act.n + (act.n === 1 ? ' pesada' : ' pesadas')
          : 'aún sin pesarte'}</small>
      </div>
      <div class="cuerpo__caja cuerpo__caja--${rClase}">
        <b class="num">${ritmo === null ? '—' : (ritmo >= 0 ? '+' : '') + num1f(ritmo)}</b><span class="cuerpo__u">kg/sem</span>
        <small>${ritmo === null ? 'sale con otra semana' : 'objetivo +' + num1f(rLo) + ' a +' + num1f(rHi)}</small>
      </div>
    </div>`;

  // Cintura: barra de los ultimos 6 cm antes del tope. Cuanto mas a la derecha,
  // mas cerca de cerrar el bloque.
  const c = lecturaCintura(lista);
  const piso = OBJ_CUERPO.cinturaTope - 6;
  const pct = c.cintura == null ? 0
    : Math.max(4, Math.min(100, ((c.cintura - piso) / (OBJ_CUERPO.cinturaTope - piso)) * 100));
  const cuando = c.dias === 0 ? 'hoy' : c.dias === 1 ? 'ayer' : 'hace ' + c.dias + ' días';
  // Si la ultima se aparta de la mediana, se enseña: que se vea el pico sin que mande.
  const pico = c.cintura != null && Math.abs(c.ultima - c.cintura) >= 0.5;
  const cinta = `
    <div class="cinta">
      <div class="cinta__top">
        <span class="cinta__tit">Cintura</span>
        <b class="num">${c.cintura == null ? '—' : num1(c.cintura) + ' cm'}</b>
        ${c.cintura == null ? '' : `<small class="cinta__hace${c.vieja ? ' cinta__hace--' + c.vieja : ''}">${
          pico ? 'última ' + num1(c.ultima) + ' · ' + cuando : cuando}</small>`}
      </div>
      <div class="cinta__track">
        <div class="cinta__fill cinta__fill--${c.cintura == null ? 'gris' : c.clase}" style="width:${num1(pct).replace(',', '.')}%"></div>
      </div>
      <div class="cinta__pie">
        <span>${c.cintura == null ? 'sin medir'
          : c.firme ? 'mediana de 3 · ' + (c.margen > 0 ? 'quedan ' + num1f(c.margen) + ' cm' : 'pasado el tope')
          : c.n + ' de 3 medidas · provisional'}</span>
        <span>tope ${num1(OBJ_CUERPO.cinturaTope)}</span>
      </div>
    </div>`;

  // Peso y cintura son dos cadenas distintas y una puede llegar sin la otra:
  // con cintura y sin pesarse, la barra tiene que salir igual.
  const hay = act || c.cintura != null;
  return `
    <section class="cuerpo">
      <p class="section-label">Peso y cintura</p>
      ${hay ? (act ? hero + grafPeso(conPeso.slice(0, 10).reverse()) : '') + cinta
        : '<p class="backup-note">Aún no ha llegado ninguna medida.</p>'}
    </section>`;
}

// Barra del mesociclo: en qué semana vas, qué RIR toca y cómo van los descansos.
function mesoHTML(todo) {
  const s = semanaMeso();
  if (!s) {
    return `<div class="meso"><span class="meso__fin">Mesociclo terminado · pide el siguiente</span></div>`;
  }
  const w = semanaEntrenos(todo);
  const rirTxt = s.descarga
    ? '<b class="meso__rir meso__rir--descarga">descarga · mitad de series</b>'
    : `RIR objetivo <b class="meso__rir">${s.rir}</b>`;
  return `
    <div class="meso">
      <span class="meso__sem">${esc(MESOCICLO.nombre)} · semana ${s.n} de ${s.total}</span>
      <span class="meso__sep">·</span>
      <span>${rirTxt}</span>
      <span class="meso__dias${w.apretado ? ' meso__dias--apretado' : ''}">${w.dias}/${w.plan} días${
        w.quedan <= 2 ? ` · ${w.quedan} sin entrenar` : ''}</span>
    </div>`;
}

// Cómo llega hoy, de 1 a 5. Solo se pregunta en el primer ejercicio del día.
function fatigaHTML(valor) {
  const etiq = ['', 'fatal', 'justo', 'normal', 'bien', 'pleno'];
  return [1, 2, 3, 4, 5].map((v) => `
    <button class="fat__opt${valor === v ? ' is-active' : ''}" data-action="fatiga-pick" data-fatiga="${v}">
      <span class="fat__num num">${v}</span><span class="fat__lab">${etiq[v]}</span>
    </button>`).join('');
}

function gymBarHTML(selected, action, extra = '') {
  return GIMNASIOS.map((g) => `
    <button class="groupchip${selected === g ? ' is-active' : ''}" data-action="${action}" data-gym="${esc(g)}"${extra}>${esc(g)}</button>`).join('');
}

function hhmm(ms) {
  return new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

// Hora de inicio y fin de la sesión de un día: la del Garmin si existe;
// si no, aproximada por la primera y la última serie guardada.
function horarioDia(fecha, items) {
  const ses = (typeof Tiempos !== 'undefined') ? Tiempos.deFecha(fecha).filter((x) => x.inicio) : [];
  if (ses.length) {
    const ini = Math.min(...ses.map((x) => x.inicio));
    const fin = Math.max(...ses.map((x) => x.fin || x.inicio));
    return `${hhmm(ini)}–${hhmm(fin)}`;
  }
  const ts = items.map((e) => e.timestamp).filter(Boolean);
  if (!ts.length) return '';
  const ini = Math.min(...ts), fin = Math.max(...ts);
  return ini === fin ? `~${hhmm(ini)}` : `~${hhmm(ini)}–${hhmm(fin)}`;
}

function descansoMedio(e) {
  const d = (e.descansos || []).filter((s) => s > 0);
  if (!d.length) return null;
  return Math.round(d.reduce((a, b) => a + b, 0) / d.length);
}

function mmss(seg) {
  const s = Math.max(0, Math.round(seg));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function setsStr(sets) {
  return (sets || []).filter((n) => n !== null && n !== undefined && n !== '')
    .join('<span>·</span>');
}

function sparkline(values) {
  if (values.length < 2) return '';
  const w = 100, h = 30, pad = 3;
  const min = Math.min(...values), max = Math.max(...values);
  const range = (max - min) || 1;
  const step = (w - pad * 2) / (values.length - 1);
  const pts = values.map((v, i) => {
    const x = pad + i * step;
    const y = pad + (h - pad * 2) * (1 - (v - min) / range);
    return [x, y];
  });
  const d = pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
  const last = pts[pts.length - 1];
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    <polyline points="${d}" fill="none" stroke="var(--azul)" stroke-width="1.5"
      stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    <circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2.5" fill="var(--azul)"
      vector-effect="non-scaling-stroke"/>
  </svg>`;
}

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-show'), 1900);
}

function download(filename, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function daysSinceBackup() {
  try {
    const d = localStorage.getItem('fuerza_last_backup');
    if (!d) return Infinity;
    return Math.floor((new Date(todayISO() + 'T00:00:00') - new Date(d + 'T00:00:00')) / 86400000);
  } catch (e) { return Infinity; }
}
function markBackup() {
  try { localStorage.setItem('fuerza_last_backup', todayISO()); } catch (e) { /* sin localStorage */ }
}

async function ensureExerciseList() {
  const all = await DB.getAll(); // desc por timestamp
  const used = [];
  const usedSet = new Set();
  const learned = {};
  const uso = {};
  for (const e of all) {
    if (!usedSet.has(e.ejercicio)) { usedSet.add(e.ejercicio); used.push(e.ejercicio); }
    if (e.grupo && !(e.ejercicio in learned)) learned[e.ejercicio] = e.grupo;
    uso[e.ejercicio] = (uso[e.ejercicio] || 0) + 1;
  }
  const list = [...used];
  list.sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
  state.exerciseList = list;
  state.usedSet = usedSet;
  state.learnedGroups = learned;
  state.usoCount = uso;
}

/* ------------------------------ views ---------------------------- */

function buildGroupBar(active) {
  const present = new Set(state.exerciseList.map((n) => grupoDe(n)));
  const grupos = [...GRUPO_NOMBRES.filter((g) => present.has(g)),
    ...(present.has('Otros') ? ['Otros'] : [])];
  const chip = (label, val) =>
    `<button class="groupchip${active === val ? ' is-active' : ''}" data-action="pick-group" data-group="${val === null ? '' : esc(val)}">${esc(label)}</button>`;
  return chip('Todos', null) + grupos.map((g) => chip(g, g)).join('');
}

function buildChips(query, group) {
  const q = normalizar((query || '').trim());
  let list = state.exerciseList;
  if (group) list = list.filter((n) => grupoDe(n) === group);
  const uso = (n) => state.usoCount[n] || 0;
  if (q) list = filtraPorBusqueda(list, q, uso);
  const chip = (n) =>
    `<button class="chip" data-action="pick-exercise" data-ex="${esc(n)}">${esc(n)}` +
    (state.usedSet.has(n) ? '<span class="chip__recent">✓</span>' : '') +
    `</button>`;

  let html = '';
  if (q) {
    // ya viene ordenado por lo bien que encaja, y a igualdad por uso
    html = list.slice(0, 60).map(chip).join('');
  } else {
    const top = [...list].sort((a, b) => uso(b) - uso(a)).filter((n) => uso(n) > 0).slice(0, 6);
    const rest = list.filter((n) => !top.includes(n));
    if (top.length) {
      html += `<p class="chips__label">Más usados</p>` + top.map(chip).join('');
      if (rest.length) html += `<p class="chips__label">Todos</p>` + rest.map(chip).join('');
    } else {
      html = list.slice(0, 60).map(chip).join('');
    }
  }

  const exact = state.exerciseList.some((n) => normalizar(n) === q);
  if (q && !exact) {
    html += `<button class="chip chip--add" data-action="add-exercise">+ Añadir "${esc(query.trim())}"</button>`;
  }
  return html || '<p class="picker__hint">Escribe el nombre de un ejercicio y pulsa Añadir.</p>';
}

// Celdas de series (S1–S6). valueFor/phFor devuelven el atributo o ''.
function setCellsHTML(valueFor, phFor) {
  return [0, 1, 2, 3, 4, 5].map((i) => `
    <div class="setcell">
      <span class="setcell__tag">S${i + 1}</span>
      <input class="setcell__input num" id="f-s${i + 1}" type="number" inputmode="numeric" maxlength="2" ${valueFor(i)} ${phFor(i)} aria-label="Serie ${i + 1}" />
    </div>`).join('');
}

function rirHTML(selected) {
  return [0, 1, 2, 3, 4].map((v) => `
    <button class="rir__opt num${selected === v ? ' is-active' : ''}" data-action="rir-pick" data-rir="${v}"
      style="color:${rirColorVar(v)}">${v === 4 ? '4+' : v}</button>`).join('');
}

function groupPickerHTML(selected) {
  return [...GRUPO_NOMBRES, 'Otros'].map((g) => `
    <button class="groupchip${selected === g ? ' is-active' : ''}" data-action="group-pick" data-group="${esc(g)}">${esc(g)}</button>`).join('');
}

// Lee el formulario (lo comparten registrar y editar). Hasta 6 series.
function readForm() {
  const pv = parseFloat(document.getElementById('f-peso').value);
  const peso = isNaN(pv) || pv < 0 ? 0 : pv; // sin peso = peso corporal
  const sets = [1, 2, 3, 4, 5, 6].map((i) => {
    const el = document.getElementById('f-s' + i);
    if (!el) return null;
    const v = el.value.trim();
    return v === '' ? null : parseInt(v, 10);
  });
  const rirEl = document.querySelector('#f-rir .rir__opt.is-active');
  const rir = rirEl ? parseInt(rirEl.dataset.rir, 10) : null;
  const molestias = document.getElementById('f-molestias').value.trim();
  const nota = document.getElementById('f-nota').value.trim();
  return { peso, sets, rir, molestias, nota };
}

async function renderLog() {
  const todo = await DB.getAll();
  if (!state.selectedExercise) {
    await ensureExerciseList();
    return `
      ${mesoHTML(todo)}
      <p class="section-label">¿Dónde entrenas hoy?</p>
      <div class="groupbar" id="pick-gymbar">${gymBarHTML(state.gym, 'gym-pick')}</div>
      <p class="section-label">Registrar serie</p>
      <input class="picker__search" type="text" inputmode="search"
        placeholder="Buscar o añadir ejercicio…" autocomplete="off" />
      <div class="groupbar" id="pick-groupbar">${buildGroupBar(state.selectedGroup)}</div>
      <div class="chips">${buildChips('', state.selectedGroup)}</div>
    `;
  }

  const name = state.selectedExercise;
  const histTodo = todo.filter((e) => e.ejercicio === name);
  // Comparar solo contra el mismo gimnasio: la misma etiqueta en otro sitio es otra máquina.
  const mismoGym = state.gym ? histTodo.filter((e) => e.gym === state.gym) : [];
  const soloEsteGym = mismoGym.length > 0;
  const hist = soloEsteGym ? mismoGym : histTodo;
  // Hay historial del ejercicio, pero no en este gimnasio: las cargas no son comparables.
  const otroSitio = !!state.gym && !soloEsteGym && histTodo.some((e) => e.gym && e.gym !== state.gym);
  const last = hist[0] || null;
  const prev = hist[1] || null;
  const draft = (state.draft && state.draft.exercise === name) ? state.draft : null;

  let card;
  if (last) {
    let delta = '';
    // Solo se compara carga con carga del mismo sitio.
    if (prev && last.peso !== prev.peso && (last.gym || null) === (prev.gym || null)) {
      const d = last.peso - prev.peso;
      const up = d > 0;
      delta = `<div class="lastcard__delta">${up ? '▲' : '▼'} <b style="color:${up ? 'var(--good)' : 'var(--danger)'}">${up ? '+' : ''}${(+d.toFixed(2))} kg</b> desde la sesión anterior</div>`;
    }
    if (otroSitio) {
      delta = `<div class="lastcard__delta">⚠ Fue en ${esc(last.gym || 'otro gimnasio')}. La carga no es comparable aquí.</div>`;
    }
    card = `
      <div class="lastcard lastcard--tap" data-action="open-last" data-ex="${esc(name)}">
        <div class="lastcard__top">
          <span class="lastcard__label">Última vez${soloEsteGym ? ` en ${esc(state.gym)}` : ''}</span>
          <span class="lastcard__date">${fmtDate(last.fecha)} · ${daysAgo(last.fecha)} ›</span>
        </div>
        <div class="lastcard__row">
          <span class="lastcard__peso num">${+last.peso > 0 ? `${+last.peso}<small>kg</small>` : '<small>Peso corporal</small>'}</span>
          <span class="lastcard__sets num">${setsStr(last.sets) || '—'}</span>
          ${last.rir !== null && last.rir !== undefined
            ? `<span class="lastcard__rir num" style="color:${rirColorVar(last.rir)}">RIR ${last.rir === 4 ? '4+' : last.rir}</span>`
            : ''}
        </div>
        ${delta}
      </div>`;
  } else {
    card = `<div class="lastcard lastcard--empty">Primera vez con este ejercicio. Marca hoy la referencia.</div>`;
  }

  const ph = (i) => (last && last.sets && last.sets[i] != null ? `placeholder="${last.sets[i]}"` : 'placeholder="–"');

  // Volumen del grupo de ESTE ejercicio: lo que llevas hoy y en la semana.
  const grupoAct = (histTodo[0] && histTodo[0].grupo) || grupoDe(name);
  const objAct = objetivoDe(grupoAct);
  const semAct = (seriesPorGrupo(todo, lunesDe(todayISO()), todayISO())[grupoAct] || 0);
  const hoyAct = (seriesPorGrupo(todo, todayISO(), todayISO())[grupoAct] || 0);
  const luzSem = luzDe(semAct, objAct);
  const luzHoy = hoyAct > TOPE_SESION ? 'rojo' : hoyAct === TOPE_SESION ? 'ambar' : 'verde';
  // Regla 6: el tope de la sesion entera, aparte del tope por musculo.
  const sesAct = seriesSesion(todo);
  const luzSes = sesAct > TOPE_DIA[1] ? 'rojo' : sesAct >= TOPE_DIA[0] ? 'ambar' : 'verde';
  const volChip = grupoAct === 'Otros' ? '' : `
    <div class="volchip">
      <span class="volchip__grupo">${esc(grupoAct)}</span>
      <span class="volchip__dato volchip__dato--${luzHoy}">hoy <b class="num">${hoyAct}</b><small>/${TOPE_SESION}</small></span>
      <span class="volchip__dato volchip__dato--${luzSem.clase}">semana <b class="num">${semAct}</b><small>/${objAct[0]}-${objAct[1]}</small></span>
      <span class="volchip__txt volchip__txt--${luzSem.clase}">${luzSem.txt}</span>
    </div>
    <div class="volchip volchip--sesion">
      <span class="volchip__grupo">Sesión</span>
      <span class="volchip__dato volchip__dato--${luzSes}">series <b class="num">${sesAct}</b><small>/${TOPE_DIA[0]}-${TOPE_DIA[1]}</small></span>
      <span class="volchip__txt volchip__txt--${luzSes}">${
        sesAct > TOPE_DIA[1] ? `${sesAct - TOPE_DIA[1]} de más, nada al final`
        : sesAct >= TOPE_DIA[0] ? 'en el tope' : `caben ${TOPE_DIA[0] - sesAct} más`}</span>
    </div>`;

  // La fatiga se pregunta una sola vez al día, antes de la primera serie.
  const yaHoy = todo.some((e) => e.fecha === todayISO());
  const fatYa = fatigaHoy(todo);
  // Ya empezado el día sin apuntarla: no se pregunta a mitad de sesión.
  const fatigaCampo = (yaHoy && fatYa == null) ? '' : (fatYa != null ? `
    <div class="fat fat--hecho">Hoy llegabas <b>${fatYa}/5</b></div>` : `
    <div class="fat">
      <div class="fat__tit">¿Cómo llegas hoy?</div>
      <div class="fat__ops" id="f-fatiga">${fatigaHTML(state.fatiga)}</div>
    </div>`);

  // Fallos del día. La regla: RIR 0 solo en el primer ejercicio.
  const fallos = fallosHoy(todo);
  const yaFalloEste = fallos.some((e) => e.ejercicio === name);
  const falloAviso = fallos.length === 0 ? '' : `
    <div class="fallos fallos--${fallos.length > 1 ? 'rojo' : 'ambar'}">
      ${fallos.length === 1
        ? `Hoy ya has ido a fallo en <b>${esc(fallos[0].ejercicio)}</b>. Tu regla permite uno al día${yaFalloEste ? '' : ', así que este va a RIR 1 o más'}.`
        : `Hoy llevas <b>${fallos.length} ejercicios a fallo</b> (${fallos.map((e) => esc(e.ejercicio)).join(', ')}). La regla permite uno.`}
    </div>`;

  // Limitaciones activas: codo vetado, hombro nunca a fallo.
  const lim = limitacionDe(name);
  const limAviso = !lim ? '' : `
    <div class="fallos fallos--${lim.tipo === 'veto' ? 'rojo' : 'ambar'}">${lim.txt}</div>`;

  // Regla 7: el mismo gesto no se repite en la misma sesion.
  const repeAviso = !yaHechoHoy(todo, name) ? '' : `
    <div class="fallos fallos--ambar">
      Hoy ya has hecho <b>${esc(name)}</b>. Tu regla dice que el mismo gesto no se repite
      en una sesión: si falta volumen, va a otro día.
    </div>`;

  // Dos maquinas con el mismo nombre: el aviso que evita comparar peras con manzanas.
  const maq = dosMaquinas(histTodo);
  const maqAviso = !maq ? '' : `
    <div class="fallos fallos--ambar">
      Este nombre tiene <b>dos máquinas</b> en tu historial: una sobre
      <b>${String(maq.bajo).replace('.', ',')} kg</b> (${maq.nBajo} series) y otra sobre
      <b>${String(maq.alto).replace('.', ',')} kg</b> (${maq.nAlto}). Comprueba cuál tienes
      delante: entre las dos no hay progresión que valga.
    </div>`;

  return `
    <button class="log__back" data-action="back-to-picker">‹ Cambiar ejercicio</button>
    <h1 class="log__title">${state.usedSet.has(name) ? esc(name) : 'Nuevo ejercicio'}</h1>
    <div class="groupbar groupbar--sub" id="f-gym">${gymBarHTML(state.gym, 'gym-pick')}</div>
    ${limAviso}
    ${mesoHTML(todo)}
    ${fatigaCampo}
    ${volChip}
    ${repeAviso}
    ${maqAviso}
    ${card}
    ${!state.usedSet.has(name) ? `
    <div class="field">
      <div class="field__label"><span>Nombre del ejercicio</span></div>
      <input class="picker__search" id="f-nombre" type="text" value="${esc(draft && draft.nombre != null ? draft.nombre : name)}" placeholder="Nombre del ejercicio" autocomplete="off" />
    </div>
    <div class="field">
      <div class="field__label"><span>Grupo muscular</span></div>
      <div class="groupbar" id="f-grupo">${groupPickerHTML(draft && draft.grupo ? draft.grupo : (grupoDe(name) !== 'Otros' ? grupoDe(name) : null))}</div>
    </div>` : ''}

    <div class="field">
      <div class="field__label"><span>Peso</span><span class="field__note">vacío = peso corporal</span></div>
      <div class="weight">
        <button class="weight__step" data-action="weight-step" data-delta="-2.5" aria-label="Bajar 2,5 kg">−</button>
        <input class="weight__input num" id="f-peso" type="number" inputmode="decimal" step="2.5"
          value="${draft ? esc(draft.peso) : (last && +last.peso > 0 ? (+last.peso) : '')}" placeholder="–" aria-label="Peso en kg (vacío = peso corporal)" />
        <button class="weight__step" data-action="weight-step" data-delta="2.5" aria-label="Subir 2,5 kg">+</button>
      </div>
    </div>

    <div class="field">
      <div class="field__label"><span>Series — repeticiones</span></div>
      <div class="sets">${setCellsHTML(
        (i) => (draft && draft.sets[i] !== '' && draft.sets[i] != null ? `value="${esc(draft.sets[i])}"` : ''),
        (i) => ph(i)
      )}</div>
    </div>

    <div class="field">
      <div class="field__label"><span>RIR</span><span class="field__note">objetivo 1–2</span></div>
      <div class="rir" id="f-rir">${rirHTML(draft && draft.rir != null ? parseInt(draft.rir, 10) : null)}</div>
      <p class="rir__legend">0 fallo · 1–2 productivo · 3 ligero · 4+ demasiado ligero</p>
      ${falloAviso}
    </div>

    <div class="field">
      <div class="field__label"><span>Molestias</span><span class="field__note">opcional</span></div>
      <textarea class="textfield" id="f-molestias" rows="1" placeholder="p. ej. antebrazo / codo">${draft ? esc(draft.molestias) : ''}</textarea>
    </div>

    <div class="field">
      <div class="field__label"><span>Nota</span><span class="field__note">opcional</span></div>
      <textarea class="textfield" id="f-nota" rows="1" placeholder="técnica, tempo, sensaciones…">${draft ? esc(draft.nota) : ''}</textarea>
    </div>

    <button class="btn-primary" data-action="save-set">Guardar serie</button>
  `;
}

// Construye la lista del historial aplicando los filtros activos (grupo / ejercicio / búsqueda).
function buildHistList(all) {
  let entries = all;
  if (state.histExercise) entries = entries.filter((e) => e.ejercicio === state.histExercise);
  else if (state.histGroup) entries = entries.filter((e) => grupoDe(e.ejercicio) === state.histGroup);
  const q = normalizar(state.histSearch.trim());
  if (q) entries = entries.filter((e) => puntuaBusqueda(q, e.ejercicio) > 0);

  if (!entries.length) {
    return `<div class="empty"><div class="empty__icon">▤</div><p class="empty__text">No hay series con este filtro.</p></div>`;
  }

  const groups = [];
  const idx = {};
  for (const e of entries) {
    if (!(e.fecha in idx)) { idx[e.fecha] = groups.length; groups.push({ fecha: e.fecha, items: [] }); }
    groups[idx[e.fecha]].items.push(e);
  }

  const sinFiltro = !state.histGroup && !state.histExercise && !state.histSearch.trim();

  return groups.map((g) => {
    const vol = g.items.reduce((a, e) => a + volumenDe(e), 0);
    const nSeries = g.items.reduce((a, e) => a + seriesDe(e), 0);
    const gymDia = g.items.find((e) => e.gym)?.gym || null;
    const abierto = state.gymPara === g.fecha;
    return `
    <section class="daygroup">
      <h2 class="daygroup__head">
        <span>${fmtDate(g.fecha, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
        ${sinFiltro ? `<button class="daygroup__del" data-action="delete-day" data-fecha="${esc(g.fecha)}" aria-label="Eliminar este día">✕</button>` : ''}
      </h2>
      <p class="daygroup__stats num">${horarioDia(g.fecha, g.items) ? horarioDia(g.fecha, g.items) + ' · ' : ''}${fmtVol(vol)} · ${nSeries} series · ${g.items.length} ejercicio${g.items.length === 1 ? '' : 's'}
        · <button class="daygroup__gym${gymDia ? '' : ' daygroup__gym--falta'}" data-action="day-gym-open" data-fecha="${esc(g.fecha)}">${gymDia ? esc(gymDia) : '⊕ gimnasio'}</button></p>
      ${abierto ? `<div class="groupbar groupbar--sub" style="margin-bottom:10px">${
        gymBarHTML(gymDia, 'day-gym', ` data-fecha="${esc(g.fecha)}"`)}</div>` : ''}
      ${g.items.map((e) => `
        <div class="entry" data-action="open-detail" data-ex="${esc(e.ejercicio)}">
          <div class="entry__main">
            <div class="entry__name">${esc(e.ejercicio)}</div>
            <div class="entry__meta num"><b>${pesoStr(e.peso)}</b> · ${setsStr(e.sets) || '—'}${
              volumenDe(e) ? ` <span class="entry__vol">${fmtVol(volumenDe(e))}</span>` : ''}${
              descansoMedio(e) ? ` <span class="entry__desc">⏱ ${mmss(descansoMedio(e))}</span>` : ''}</div>
            ${e.molestias ? `<div class="entry__molestia">⚠ ${esc(e.molestias)}</div>` : ''}
          </div>
          ${e.rir !== null && e.rir !== undefined
            ? `<span class="entry__rir num" style="color:${rirColorVar(e.rir)}">RIR ${e.rir === 4 ? '4+' : e.rir}</span>`
            : ''}
        </div>`).join('')}
    </section>`;
  }).join('');
}

// Barra de grupos del historial (solo grupos con series).
function buildHistGroupBar(all) {
  const presentes = new Set(all.map((e) => grupoDe(e.ejercicio)));
  const ordered = [...GRUPO_NOMBRES.filter((g) => presentes.has(g)),
    ...(presentes.has('Otros') ? ['Otros'] : [])];
  const gchip = (label, val, active) =>
    `<button class="groupchip${active ? ' is-active' : ''}" data-action="hist-group" data-group="${val === null ? '' : esc(val)}">${esc(label)}</button>`;
  return gchip('Todos', null, !state.histGroup) +
    ordered.map((g) => gchip(g, g, state.histGroup === g)).join('');
}

// Sub-barra de ejercicios del grupo elegido (vacía si no hay grupo activo).
function buildHistExBar(all) {
  if (!state.histGroup) return '';
  const exs = [];
  const seen = new Set();
  for (const e of all) {
    if (grupoDe(e.ejercicio) === state.histGroup && !seen.has(e.ejercicio)) {
      seen.add(e.ejercicio); exs.push(e.ejercicio);
    }
  }
  exs.sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
  const echip = (label, val, active) =>
    `<button class="groupchip${active ? ' is-active' : ''}" data-action="hist-exercise" data-ex="${val === null ? '' : esc(val)}">${esc(label)}</button>`;
  return `<div class="groupbar groupbar--sub">` +
    echip('Todos', null, !state.histExercise) +
    exs.map((n) => echip(n, n, state.histExercise === n)).join('') + `</div>`;
}

async function renderHistory() {
  const all = await DB.getAll();
  state._histAll = all;

  const tools = `
    <div class="history__tools">
      <button class="btn-ghost btn-ghost--primary" data-action="export-copy" data-days="15">Copiar 15 días</button>
      <button class="btn-ghost" data-action="export-copy" data-days="">Copiar todo</button>
    </div>
    <div class="history__tools">
      <button class="btn-ghost" data-action="export-json">Exportar</button>
      <button class="btn-ghost" data-action="export-csv">CSV</button>
      <button class="btn-ghost" data-action="import-open">Importar</button>
    </div>
  `;

  if (!all.length) {
    return tools + `
      <div class="empty">
        <div class="empty__icon">▤</div>
        <p class="empty__text">Aún no hay series.<br>Registra la primera en la pestaña <b>Registrar</b>.</p>
      </div>`;
  }

  const search = `<input class="picker__search hist-search" type="text" inputmode="search"
    placeholder="🔍  Buscar ejercicio…" value="${esc(state.histSearch)}" autocomplete="off" />`;

  const groupBar = `<div class="groupbar" id="hist-groupbar">${buildHistGroupBar(all)}</div>`;
  const exBar = `<div id="hist-exbar">${buildHistExBar(all)}</div>`;

  const filters = groupBar + exBar;

  const dsb = daysSinceBackup();
  const noFilter = (!state.histGroup && !state.histExercise && !state.histSearch.trim());
  const backupWarn = dsb >= 7
    ? `<div class="backup-warn">⚠️ ${dsb === Infinity ? 'Aún no has hecho una copia de seguridad' : 'Hace ' + dsb + ' días de tu última copia'}. Pulsa <b>Exportar</b> y guarda el archivo en <b>Archivos → iCloud Drive</b> para no perder nada.</div>`
    : '';
  const note = (noFilter && dsb < 7 && !(typeof Nube !== 'undefined' && Nube.activa()))
    ? `<p class="backup-note"><b>Copiar 15 días</b> es lo que pegas en un chat para que te analicen la última semana. <b>Exportar</b> guarda el respaldo completo — hazlo cada semana y guárdalo en iCloud Drive: los datos viven solo en este iPhone.</p>`
    : '';

  // El semáforo de la semana va arriba del todo y solo sin filtros puestos:
  // con un filtro aplicado el historial está para buscar, no para revisar volumen.
  const semana = noFilter ? semaforoHTML(all) : '';

  return backupWarn + semana + tools + nubeHTML() + search + filters + note + `<div id="hist-list">${buildHistList(all)}</div>` +
    `<p class="version-tag">Fuerza ${APP_VERSION}${typeof ICU !== 'undefined' && typeof Nube !== 'undefined' ? '' : ' · falta subir algún archivo de js/ o index.html'}</p>`;
}

// Copia automática en GitHub (privado): tu coach lee de ahí sin copiar y pegar.
function nubeHTML() {
  if (typeof Nube === 'undefined') return '';
  if (!Nube.activa()) {
    return `
      <details class="nube">
        <summary class="nube__head">☁︎ Copia automática en GitHub <span>configurar ›</span></summary>
        <p class="backup-note">Sube solas tus series y el estado del Garmin a tu repositorio <b>privado</b>. Tu coach lo lee de ahí y además es tu copia de seguridad. La clave se guarda solo en este iPhone.</p>
        <div class="field">
          <div class="field__label"><span>Repositorio</span></div>
          <input class="picker__search" id="f-gh-repo" type="text" autocomplete="off" autocapitalize="off" value="${esc(Nube.REPO_DEF)}" />
        </div>
        <div class="field">
          <div class="field__label"><span>Clave de GitHub</span><span class="field__note">fine-grained · solo ese repo</span></div>
          <input class="picker__search" id="f-gh-token" type="password" autocomplete="off" placeholder="github_pat_…" />
        </div>
        <button class="btn-primary" data-action="nube-activar">Activar copia automática</button>
      </details>`;
  }
  const u = Nube.ultima();
  const cuando = u ? `${fmtDate(todayISO(new Date(u)))} ${new Date(u).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}` : 'aún no';
  return `
    <div class="nube nube--on">
      <div class="nube__head">☁︎ Copia automática activa <span>última: ${esc(cuando)}</span></div>
      <div class="history__tools">
        <button class="btn-ghost" data-action="nube-ahora">Subir ahora</button>
        <button class="btn-ghost" data-action="nube-quitar">Desactivar</button>
      </div>
    </div>`;
}

async function nubeAhora() {
  toast('Subiendo…');
  const r = await Nube.sincronizar();
  if (r.ok) toast(r.subidos ? 'Copia subida a GitHub ✓' : 'Ya estaba al día ✓');
  else if (r.error === 'clave') toast('Clave de GitHub no válida o sin permiso');
  else if (r.error === 'repo') toast('No encuentro el repositorio');
  else if (r.error === 'red') toast('Sin conexión: se subirá más tarde');
  else toast('No se pudo subir (' + r.error + ')');
  render();
}

async function renderDetail(name) {
  const histTodo = await DB.historyFor(name);
  if (!histTodo.length) { state.detail = null; return renderHistory(); }

  // Las máquinas con la misma etiqueta no son comparables entre gimnasios. Si el
  // ejercicio se ha hecho en más de un sitio, por defecto se mira solo el del
  // último entreno: así la progresión que se ve es real y no un cambio de máquina.
  const gyms = gymsDe(histTodo);
  const porDefecto = gyms.length > 1 ? gyms[0] : null;
  const gymActivo = state.detailGym === null
    ? porDefecto
    : (gyms.includes(state.detailGym) ? state.detailGym : null);
  const hist = gymActivo ? histTodo.filter((e) => e.gym === gymActivo) : histTodo;

  const asc = [...hist].reverse();
  const metrica = state.detailVol;            // 'peso' | 'volumen' | 'e1rm'
  const verVol = metrica === 'volumen';
  // Ejercicio sin carga: la progresión se ve en repeticiones totales.
  const sinPeso = hist.every((e) => !(+e.peso > 0));
  const repsDe = (e) => (e.sets || []).reduce((a, x) => a + (x || 0), 0);
  const valorDe = (e) => {
    if (sinPeso) return repsDe(e);
    if (metrica === 'volumen') return volumenDe(e);
    if (metrica === 'e1rm') return e1rmDe(e) || 0;
    return +e.peso;
  };
  const spark = sparkline(asc.map(valorDe));

  // Regla 5: revisión cada 3 sesiones en el MISMO gimnasio. Si el e1RM no ha
  // subido respecto a 3 sesiones atrás, toca cambiar el estímulo o el ejercicio.
  let avisoRegla5 = '';
  if (!sinPeso && gymActivo && hist.length >= 3) {
    const ahora = e1rmDe(hist[0]);
    const hace3 = e1rmDe(hist[2]);
    if (ahora != null && hace3 != null) {
      if (ahora <= hace3) {
        avisoRegla5 = `<p class="detail__vol" style="color:var(--danger)">⚠ 3 sesiones en ${esc(gymActivo)} sin subir el e1RM (${fmtE1rm(hace3)} → ${fmtE1rm(ahora)}). Toca cambiar el estímulo o el ejercicio.</p>`;
      } else {
        const pct = Math.round(((ahora - hace3) / hace3) * 100);
        avisoRegla5 = `<p class="detail__vol" style="color:var(--good)">e1RM en ${esc(gymActivo)}: ${fmtE1rm(hace3)} → ${fmtE1rm(ahora)} en 3 sesiones${pct ? ` (+${pct}%)` : ''}.</p>`;
      }
    }
  }

  // Resumen: volumen de la última sesión y variación respecto a la anterior
  const volAhora = volumenDe(hist[0]);
  const volAntes = hist[1] ? volumenDe(hist[1]) : null;
  let delta = '';
  if (volAntes && volAhora) {
    const pct = Math.round(((volAhora - volAntes) / volAntes) * 100);
    if (pct !== 0) {
      const sube = pct > 0;
      delta = `<span style="color:${sube ? 'var(--good)' : 'var(--danger)'}">${sube ? '▲' : '▼'} ${sube ? '+' : ''}${pct}%</span> vs. la anterior`;
    } else {
      delta = 'igual que la anterior';
    }
  }

  const sessions = hist.map((e) => `
    <div class="detail__session" data-action="edit-open" data-id="${esc(e.id)}" style="cursor:pointer">
      <span class="detail__date">${fmtDate(e.fecha)}</span>
      <span class="detail__stats num">${pesoStr(e.peso)} <small>· ${setsStr(e.sets) || '—'}${
        e.rir !== null && e.rir !== undefined ? ` · RIR ${e.rir === 4 ? '4+' : e.rir}` : ''}${
        e1rmDe(e) ? ` · e1RM ${fmtE1rm(e1rmDe(e))}` : ''}${
        volumenDe(e) ? ` · ${fmtVol(volumenDe(e))}` : ''}${
        descansoMedio(e) ? ` · ⏱ ${mmss(descansoMedio(e))}` : ''}${
        !gymActivo && e.gym ? ` · ${esc(e.gym)}` : ''}</small><span class="detail__edit" aria-hidden="true">✎</span></span>
    </div>`).join('');

  return `
    <button class="log__back" data-action="close-detail">‹ Historial</button>
    <h1 class="log__title">${esc(name)}</h1>
    <div class="detail__actions">
      <button class="btn-ghost" data-action="rename-exercise" data-ex="${esc(name)}">✎ Renombrar</button>
      <button class="btn-ghost" data-action="delete-exercise" data-ex="${esc(name)}">🗑 Eliminar ejercicio</button>
    </div>
    <div class="field" style="margin-bottom:18px">
      <div class="field__label"><span>Grupo muscular</span></div>
      <div class="groupbar" id="d-grupo">${[...GRUPO_NOMBRES, 'Otros'].map((g) =>
        `<button class="groupchip${grupoDe(name) === g ? ' is-active' : ''}" data-action="detail-group" data-group="${esc(g)}">${esc(g)}</button>`).join('')}</div>
    </div>
    ${gyms.length > 1 ? `
    <div class="field" style="margin-bottom:14px">
      <div class="field__label"><span>Gimnasio</span><span class="field__note">solo se compara dentro del mismo sitio</span></div>
      <div class="groupbar groupbar--sub" id="d-gym">
        <button class="groupchip${gymActivo ? '' : ' is-active'}" data-action="detail-gym" data-gym="">Todos</button>
        ${gyms.map((g) => `<button class="groupchip${gymActivo === g ? ' is-active' : ''}" data-action="detail-gym" data-gym="${esc(g)}">${esc(g)}</button>`).join('')}
      </div>
    </div>` : ''}
    ${sinPeso ? '<p class="section-label">Repeticiones totales por sesión</p>' : `<div class="groupbar groupbar--sub">
      <button class="groupchip${metrica === 'peso' ? ' is-active' : ''}" data-action="detail-metric" data-metric="peso">Peso</button>
      <button class="groupchip${metrica === 'volumen' ? ' is-active' : ''}" data-action="detail-metric" data-metric="volumen">Volumen</button>
      <button class="groupchip${metrica === 'e1rm' ? ' is-active' : ''}" data-action="detail-metric" data-metric="e1rm">e1RM</button>
    </div>`}
    ${spark ? `<div class="detail__spark">${spark}</div>` : ''}
    ${!gymActivo && gyms.length > 1 ? '<p class="detail__vol" style="color:var(--danger)">⚠ Estás viendo sesiones de varios gimnasios mezcladas. La gráfica no es progresión.</p>' : ''}
    ${avisoRegla5}
    ${volAhora ? `<p class="detail__vol num">${fmtVol(volAhora)} la última sesión ${delta}</p>` : ''}
    <p class="section-label">${hist.length === 1 ? '1 sesión' : hist.length + ' sesiones'} · toca una para editar</p>
    ${sessions}
  `;
}

async function renderEdit(id) {
  const entry = await DB.get(id);
  if (!entry) { state.editId = null; return renderDetail(state.detail); }

  // Al ir al selector y volver, lo tecleado no se pierde: se guarda aquí.
  const b = (state.editDraft && state.editDraft.id === id) ? state.editDraft : null;
  const nombre = b && b.ejercicio != null ? b.ejercicio : entry.ejercicio;
  const grupo = b && b.grupo != null ? b.grupo : (entry.grupo || grupoDe(nombre));
  const v = (campo, porDefecto) => (b && b[campo] !== undefined ? b[campo] : porDefecto);
  const sets = v('sets', entry.sets) || [];
  const peso = v('peso', entry.peso);
  const rir = v('rir', entry.rir);
  const molestias = v('molestias', entry.molestias);
  const nota = v('nota', entry.nota);

  return `
    <button class="log__back" data-action="cancel-edit">‹ Cancelar</button>
    <h1 class="log__title">Editar serie</h1>
    <p class="section-label">${fmtDate(entry.fecha)}</p>

    <div class="field">
      <div class="field__label"><span>Ejercicio</span><span class="field__note">solo esta serie</span></div>
      <button class="exswap" data-action="edit-pick-open">
        <span class="exswap__name">${esc(nombre)}</span><span class="exswap__cta">Cambiar ✎</span>
      </button>
    </div>

    <div class="field">
      <div class="field__label"><span>Grupo muscular</span></div>
      <div class="groupbar" id="f-grupo">${groupPickerHTML(grupo)}</div>
    </div>

    <div class="field">
      <div class="field__label"><span>Peso</span><span class="field__note">vacío = peso corporal</span></div>
      <div class="weight">
        <button class="weight__step" data-action="weight-step" data-delta="-2.5" aria-label="Bajar 2,5 kg">−</button>
        <input class="weight__input num" id="f-peso" type="number" inputmode="decimal" step="2.5"
          value="${+peso > 0 ? (+peso) : ''}" placeholder="–" aria-label="Peso en kg (vacío = peso corporal)" />
        <button class="weight__step" data-action="weight-step" data-delta="2.5" aria-label="Subir 2,5 kg">+</button>
      </div>
    </div>

    <div class="field">
      <div class="field__label"><span>Series — repeticiones</span></div>
      <div class="sets">${setCellsHTML(
        (i) => (sets[i] != null ? `value="${sets[i]}"` : ''),
        () => 'placeholder="–"'
      )}</div>
    </div>

    <div class="field">
      <div class="field__label"><span>RIR</span><span class="field__note">objetivo 1–2</span></div>
      <div class="rir" id="f-rir">${rirHTML(rir != null ? rir : null)}</div>
      <p class="rir__legend">0 fallo · 1–2 productivo · 3 ligero · 4+ demasiado ligero</p>
    </div>

    <div class="field">
      <div class="field__label"><span>Molestias</span><span class="field__note">opcional</span></div>
      <textarea class="textfield" id="f-molestias" rows="1" placeholder="p. ej. antebrazo o codo">${esc(molestias)}</textarea>
    </div>

    <div class="field">
      <div class="field__label"><span>Nota</span><span class="field__note">opcional</span></div>
      <textarea class="textfield" id="f-nota" rows="1" placeholder="técnica, tempo, sensaciones…">${esc(nota)}</textarea>
    </div>

    <button class="btn-primary" data-action="save-edit" data-id="${esc(entry.id)}">Guardar cambios</button>
    <button class="btn-danger" data-action="delete-entry" data-id="${esc(entry.id)}">Eliminar serie</button>
  `;
}

// El mismo selector de la pantalla de registrar, pero para cambiar el ejercicio
// de una serie ya guardada. Era lo único que faltaba para no tener que borrarla
// y volver a crearla. Pedido por Juan el 28-dic-2026.
async function renderEditPicker() {
  await ensureExerciseList();
  return `
    <button class="log__back" data-action="edit-pick-cancel">‹ Volver</button>
    <h1 class="log__title">Cambiar ejercicio</h1>
    <input class="picker__search" type="text" inputmode="search"
      placeholder="Buscar o añadir ejercicio…" autocomplete="off" />
    <div class="groupbar" id="pick-groupbar">${buildGroupBar(state.selectedGroup)}</div>
    <div class="chips">${buildChips('', state.selectedGroup)}</div>`;
}

async function render() {
  if (typeof Nube !== 'undefined') Nube.programar(); // sube a GitHub solo si algo cambió
  const view = document.getElementById('view');
  if (state.tab === 'log') view.innerHTML = await renderLog();
  else if (state.tab === 'estado') view.innerHTML = renderEstado();
  else if (state.editId && state.editPick) view.innerHTML = await renderEditPicker();
  else if (state.editId) view.innerHTML = await renderEdit(state.editId);
  else if (state.renameFor) view.innerHTML = renderRename();
  else view.innerHTML = state.detail ? await renderDetail(state.detail) : await renderHistory();
}

/* ------------------------- estado (Garmin) ------------------------ */

const VEREDICTOS = {
  'normal': ['Entrena según el plan', 'Ninguna señal de fatiga que cambie el entreno de hoy.'],
  'sin-fallo': ['Entrena, pero sin fallo', 'RIR 2 o más en todos los ejercicios. Nada de series de carrera: como mucho, rodaje suave.'],
  'descanso': ['Hoy toca descanso', 'Las tres señales apuntan a fatiga. Descanso o movilidad suave.'],
};

function textoError(err) {
  const e = String(err || '');
  if (e === 'clave') return 'La clave no es válida. Genera otra en intervals.icu y vuelve a pegarla.';
  if (e === 'red') return 'No se pudo conectar con intervals.icu. Revisa la conexión y pulsa Actualizar.';
  if (e.startsWith('http-')) return `intervals.icu respondió con un error (${e.slice(5)}). Prueba de nuevo en un rato.`;
  if (e.startsWith('tiempos:')) return 'Estado al día, pero no se pudieron leer los tiempos de la última sesión de fuerza.';
  return 'Algo falló al leer los datos del Garmin.';
}

function mmssCorto(seg) { return seg == null ? '—' : mmss(seg); }

// Panel de progreso: vive fuera de la app, así que solo se enlaza.
const PANEL_URL = 'https://claude.ai/artifact/SnqWppJTRaQ2mEDyiwJeQJ';

function panelHTML() {
  return `
    <a class="panel-link" href="${PANEL_URL}" target="_blank" rel="noopener">
      <span class="panel-link__tit">Progreso y objetivos ›</span>
      <span class="panel-link__sub">e1RM por ejercicio, volumen semanal, fallos y recomposición</span>
    </a>`;
}

function renderEstado() {
  // Las medidas corporales se apuntan a mano y no dependen del Garmin:
  // van arriba y se ven aunque intervals.icu no esté conectado.
  // Peso y cintura van debajo de la recuperación: se consultan menos a diario.
  return renderEstadoGarmin() + cuerpoHTML() + panelHTML();
}

function renderEstadoGarmin() {
  if (typeof ICU === 'undefined') {
    return `<div class="backup-warn">⚠️ Falta subir <b>js/garmin.js</b> e <b>index.html</b> de la v20.</div>`;
  }
  if (!ICU.key()) {
    return `
      <p class="section-label">Estado del día</p>
      <h1 class="log__title">Conecta tu Garmin</h1>
      <p class="backup-note">La app lee tu <b>sueño, VFC y FC en reposo</b>, y los <b>tiempos de cada serie y descanso</b>, desde intervals.icu, que ya recibe los datos de Garmin Connect.</p>
      <ol class="estado__pasos">
        <li>En intervals.icu: <b>Settings → Developer Settings</b>.</li>
        <li>Genera la <b>API key</b> y cópiala.</li>
        <li>Pégala aquí. Solo se guarda en este iPhone.</li>
      </ol>
      <div class="field">
        <input class="picker__search" id="f-icu-key" type="password" autocomplete="off" placeholder="Clave de API de intervals.icu" />
      </div>
      <button class="btn-primary" data-action="icu-save-key">Conectar</button>`;
  }

  const err = state.estadoError ? `<div class="backup-warn">⚠️ ${esc(textoError(state.estadoError))}</div>` : '';
  const botones = `
    <div class="history__tools">
      <button class="btn-ghost btn-ghost--primary" data-action="icu-refresh">${state.estadoCargando ? 'Actualizando…' : 'Actualizar'}</button>
      <button class="btn-ghost" data-action="icu-copy">Copiar 15 días</button>
    </div>`;

  if (!state.estado) {
    return err + `<p class="section-label">Estado del día</p>
      <div class="lastcard lastcard--empty">${state.estadoCargando ? 'Cargando datos del Garmin…' : 'Sin datos todavía. Pulsa Actualizar.'}</div>` + botones;
  }

  const hoy = todayISO();
  const lista = state.estado.lista || [];
  const ev = Estado.evaluar(lista, hoy);
  const w = ev.w;

  let titulo, texto, clase;
  if (ev.sinSincronizar) {
    titulo = 'Sin datos de esta noche';
    texto = 'Abre Garmin Connect para que sincronice el reloj y vuelve aquí.';
    clase = 'pendiente';
  } else {
    [titulo, texto] = VEREDICTOS[ev.veredicto];
    clase = ev.veredicto;
  }

  const senales = ev.senales.length
    ? `<ul class="estado__senales">${ev.senales.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '';

  const marca = (cond) => (cond ? ' estado__dato--mal' : '');
  const vfcMal = w.hrv && ev.refVfc && w.hrv < ev.refVfc.media - ev.refVfc.desv;
  const fcMal = w.restingHR && ev.refFc && w.restingHR >= ev.refFc.media + 5;
  const suenoMal = !ev.sinSincronizar && !(w.sleepSecs >= 6 * 3600);

  const datos = `
    <div class="estado__datos">
      <div class="estado__dato${marca(suenoMal)}">
        <span class="estado__etq">Sueño</span>
        <span class="estado__num num">${w.sleepSecs ? Estado.horas(w.sleepSecs) : '—'}</span>
        <span class="estado__ref">${w.sleepScore ? 'puntuación ' + w.sleepScore : '&nbsp;'}</span>
      </div>
      <div class="estado__dato${marca(vfcMal)}">
        <span class="estado__etq">VFC</span>
        <span class="estado__num num">${w.hrv ? Math.round(w.hrv) + '<small> ms</small>' : '—'}</span>
        <span class="estado__ref">${ev.refVfc ? 'media ' + Math.round(ev.refVfc.media) : 'calibrando'}</span>
      </div>
      <div class="estado__dato${marca(fcMal)}">
        <span class="estado__etq">FC reposo</span>
        <span class="estado__num num">${w.restingHR || '—'}</span>
        <span class="estado__ref">${ev.refFc ? 'media ' + Math.round(ev.refFc.media) : 'calibrando'}</span>
      </div>
    </div>`;

  const desde = Estado.restarDias(hoy, 27);
  const serieVfc = lista.filter((x) => x.id >= desde && x.hrv > 0).sort((a, b) => (a.id < b.id ? -1 : 1)).map((x) => x.hrv);
  const spark = serieVfc.length >= 2
    ? `<p class="section-label">VFC · últimos 28 días</p><div class="detail__spark">${sparkline(serieVfc)}</div>` : '';

  const s = Tiempos.ultima();
  let sesion = '';
  if (s) {
    const ejs = s.ejercicios.map((e) => `
      <div class="entry">
        <div class="entry__main">
          <div class="entry__name">${esc(e.nombre)}</div>
          <div class="entry__meta num">Series ${e.durSeries.length ? e.durSeries.map(mmssCorto).join(' · ') : '—'}</div>
          <div class="entry__meta num">Descansos ${e.descansos.length ? e.descansos.map(mmssCorto).join(' · ') : '—'}</div>
          ${e.avisos.map((a) => `<div class="entry__molestia">⚠ ${esc(a)}</div>`).join('')}
        </div>
      </div>`).join('');
    sesion = `
      <p class="section-label">Última sesión de fuerza · ${fmtDate(s.fecha)}</p>
      <p class="daygroup__stats num">${s.inicio ? hhmm(s.inicio) + (s.fin ? '–' + hhmm(s.fin) : '') + ' · ' : ''}${s.dur ? Math.round(s.dur / 60) + ' min' : ''}${s.fcMedia ? ' · FC media ' + Math.round(s.fcMedia) : ''}${s.rpe ? ' · RPE ' + s.rpe : ''} · ${s.seriesGarmin} series en el reloj / ${s.seriesApuntadas} apuntadas</p>
      ${ejs}
      <button class="btn-ghost estado__reimportar" data-action="icu-refresh" data-forzar="${esc(s.id)}">Volver a leer esta sesión</button>`;
  }

  const hace = state.estado.actualizado
    ? new Date(state.estado.actualizado).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : '';

  return err + `
    <p class="section-label">Estado del día${hace ? ' · actualizado ' + hace : ''}</p>
    <div class="estado__veredicto estado__veredicto--${clase}">
      <div class="estado__titulo">${esc(titulo)}</div>
      <div class="estado__texto">${esc(texto)}</div>
      ${senales}
    </div>
    ${ev.calibrando && !ev.sinSincronizar ? '<p class="backup-note">Calibrando: hacen falta 7 días de datos para compararte contigo mismo.</p>' : ''}
    ${datos}
    ${botones}
    ${spark}
    ${sesion}
    <button class="estado__clave" data-action="icu-change-key">Cambiar clave de intervals.icu</button>`;
}

async function cargarEstado({ forzar = null } = {}) {
  if (typeof ICU === 'undefined' || !ICU.key()) { if (state.tab === 'estado') render(); return; }
  if (state.estadoCargando) return;
  state.estadoCargando = true;
  if (!state.estado) {
    const c = Estado.leerCache();
    if (c) state.estado = { lista: c.lista, actualizado: c.en };
  }
  if (state.tab === 'estado') render();
  const hoy = todayISO();
  try {
    const lista = await Estado.descargar(hoy);
    state.estado = { lista, actualizado: Date.now() };
    state.estadoError = null;
    try {
      const n = await Tiempos.sincronizar(hoy, { forzar });
      if (n) toast(n === 1 ? 'Tiempos de la sesión añadidos ✓' : `Tiempos de ${n} sesiones añadidos ✓`);
    } catch (e) {
      console.error(e);
      state.estadoError = 'tiempos:' + e.message;
    }
  } catch (e) {
    console.error(e);
    state.estadoError = e.message;
  }
  state.estadoCargando = false;
  if (state.tab === 'estado') render();
  if (typeof Nube !== 'undefined') Nube.programar(3000);
}

async function copiarEstado() {
  const lista = state.estado && state.estado.lista;
  if (!lista || !lista.length) { toast('Aún no hay datos que copiar'); return; }
  const texto = Estado.textoCopia(lista, todayISO(), 15);
  try {
    await navigator.clipboard.writeText(texto);
    toast('Estado de 15 días copiado ✓');
  } catch (e) {
    download(`estado-${todayISO()}.txt`, texto, 'text/plain');
    toast('Copia no disponible — descargado');
  }
}

/* --------------------------- interactions ------------------------ */

async function saveSet() {
  const nombreEl = document.getElementById('f-nombre');
  const name = nombreEl ? nombreEl.value.trim() : state.selectedExercise;
  const { peso, sets, rir, molestias, nota } = readForm();
  const grupoEl = document.querySelector('#f-grupo .groupchip.is-active');
  const grupo = grupoEl ? grupoEl.dataset.group : grupoDe(name);

  const malNombre = problemaNombre(name);
  if (malNombre) { toast(malNombre); return; }
  if (!state.gym) { toast('Marca primero el gimnasio'); return; }
  // La fatiga se guarda una sola vez al día, con el primer ejercicio.
  const guardaFatiga = state.fatiga != null && fatigaHoy(await DB.getAll()) == null;
  if (sets.every((s) => s === null)) {
    toast('Añade al menos la serie 1');
    return;
  }

  const entry = {
    id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
    fecha: todayISO(),
    timestamp: Date.now(),
    ejercicio: name,
    grupo,
    gym: state.gym,
    ...(guardaFatiga ? { fatiga: state.fatiga } : {}),
    peso,
    sets,
    rir,
    descansos: [],      // los rellena el Garmin al sincronizar
    molestias,
    nota,
  };

  try {
    await DB.put(entry);
    toast('Serie guardada ✓');
    clearDraft();
    state.selectedExercise = null;
    await ensureExerciseList();
    await render();
  } catch (err) {
    console.error(err);
    toast('Error al guardar');
  }
}

function handleClick(e) {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;

  switch (action) {
    case 'pick-exercise':
      if (state.editPick) { elegirEnEdicion(el.dataset.ex); break; }
      clearDraft();
      state.selectedExercise = el.dataset.ex;
      render();
      break;

    case 'add-exercise': {
      const input = document.querySelector('.picker__search');
      const val = (input && input.value.trim()) || '';
      if (!val) break;
      const mal = problemaNombre(val);
      if (mal) { toast(mal); break; }
      // Si ya existe escrito de otra forma, se usa el que hay: un duplicado por
      // una tilde ensucia la lista y parte el histórico en dos.
      const yaHay = nombreExistente(val);
      const nom = yaHay || val;
      if (yaHay && yaHay !== val) toast(`Ya lo tienes como "${yaHay}"`);
      if (state.editPick) { elegirEnEdicion(nom); break; }
      clearDraft(); state.selectedExercise = nom; render();
      break;
    }

    case 'edit-pick-open':
      guardarBorradorEdicion();
      state.editPick = true;
      state.selectedGroup = null;
      render();
      break;

    case 'edit-pick-cancel':
      state.editPick = false;
      render();
      break;

    case 'pick-group': {
      const g = el.dataset.group || null;
      state.selectedGroup = (state.selectedGroup === g) ? null : g; // volver a pulsar = quitar
      const input = document.querySelector('.picker__search');
      const gb = document.querySelector('.groupbar');
      const chips = document.querySelector('.chips');
      if (gb) gb.innerHTML = buildGroupBar(state.selectedGroup);
      if (chips) chips.innerHTML = buildChips(input ? input.value : '', state.selectedGroup);
      break;
    }

    case 'back-to-picker':
      clearDraft();
      state.selectedExercise = null;
      render();
      break;

    case 'weight-step': {
      const input = document.getElementById('f-peso');
      const cur = parseFloat(input.value) || 0;
      const next = Math.max(0, cur + parseFloat(el.dataset.delta));
      input.value = Number.isInteger(next) ? next : +next.toFixed(2);
      captureDraft();
      break;
    }

    case 'rir-pick': {
      const wasActive = el.classList.contains('is-active');
      document.querySelectorAll('#f-rir .rir__opt').forEach((o) => o.classList.remove('is-active'));
      if (!wasActive) el.classList.add('is-active'); // segundo toque = deseleccionar
      captureDraft();
      // Avisa si el RIR marcado queda por debajo del objetivo de la semana.
      if (!wasActive) {
        const sm = semanaMeso();
        const v = +el.dataset.rir;
        if (sm && !sm.descarga && v < sm.rir) {
          toast(`⚠ Semana ${sm.n}: el objetivo es RIR ${sm.rir}, no ${v === 4 ? '4+' : v}`);
        }
      }
      // Avisa en el momento de marcar fallo si hoy ya se ha ido a fallo en otro ejercicio.
      if (!wasActive && el.dataset.rir === '0') {
        DB.getAll().then((all) => {
          const otros = fallosHoy(all).filter((e) => e.ejercicio !== state.selectedExercise);
          if (otros.length) toast(`⚠ Hoy ya fuiste a fallo en ${otros[0].ejercicio}`);
        }).catch(() => {});
      }
      break;
    }

    case 'group-pick': {
      document.querySelectorAll('#f-grupo .groupchip').forEach((c) => c.classList.remove('is-active'));
      el.classList.add('is-active');
      captureDraft();
      break;
    }

    case 'open-last':
      goToDetail(el.dataset.ex);
      break;

    case 'save-set':
      saveSet();
      break;

    case 'hist-group': {
      const g = el.dataset.group || null;
      state.histGroup = (state.histGroup === g) ? null : g; // volver a pulsar = quitar
      state.histExercise = null;
      render();
      break;
    }

    case 'hist-exercise': {
      const ex = el.dataset.ex || null;
      state.histExercise = (state.histExercise === ex) ? null : ex;
      render();
      break;
    }

    case 'open-detail':
      state.histSearch = ''; // al abrir el ejercicio buscado, se limpia la búsqueda
      state.detail = el.dataset.ex;
      state.detailGym = null;
      render();
      break;

    case 'close-detail':
      state.detail = null;
      state.renameFor = null;
      render();
      break;

    case 'edit-open':
      state.editId = el.dataset.id;
      render();
      break;

    case 'rename-exercise':
      openRename(el.dataset.ex);
      break;

    case 'rename-cancel':
      state.renameFor = null;
      render();
      break;

    case 'rename-save': {
      const input = document.getElementById('f-rename');
      aplicarRename(input ? input.value.trim() : '');
      break;
    }

    case 'rename-pick':
      aplicarRename(el.dataset.ex);
      break;

    case 'detail-group':
      regroupExerciseNow(state.detail, el.dataset.group);
      break;

    case 'detail-metric':
      state.detailVol = el.dataset.metric;
      render();
      break;
    case 'gym-pick':
      // Volver a pulsar el gimnasio activo lo deselecciona.
      state.gym = (state.gym === el.dataset.gym) ? null : el.dataset.gym;
      persistGym();
      render();
      break;
    case 'detail-gym':
      // '' = ver todos los gimnasios mezclados (con aviso); null = automático.
      state.detailGym = el.dataset.gym;
      render();
      break;
    case 'fatiga-pick': {
      const v = +el.dataset.fatiga;
      state.fatiga = state.fatiga === v ? null : v;
      document.querySelectorAll('#f-fatiga .fat__opt').forEach((o) => {
        o.classList.toggle('is-active', +o.dataset.fatiga === state.fatiga);
      });
      break;
    }
    case 'cuerpo-save':
      guardarCuerpo();
      break;
    case 'cuerpo-del':
      borrarCuerpo(el.dataset.fecha);
      break;
    case 'day-gym-open':
      state.gymPara = state.gymPara === el.dataset.fecha ? null : el.dataset.fecha;
      render();
      break;
    case 'day-gym':
      state.gymPara = null;
      setDayGymNow(el.dataset.fecha, el.dataset.gym);
      break;

    case 'delete-exercise':
      deleteExercisePrompt(el.dataset.ex);
      break;

    case 'cancel-edit':
      state.editDraft = null; state.editPick = false;
      state.editId = null;
      render();
      break;

    case 'save-edit':
      saveEdit(el.dataset.id);
      break;

    case 'delete-day':
      deleteDayPrompt(el.dataset.fecha);
      break;

    case 'delete-entry':
      deleteEntry(el.dataset.id);
      break;

    case 'export-copy':
      exportCopy(el.dataset.days ? parseInt(el.dataset.days, 10) : null);
      break;

    case 'export-json':
      DB.exportJSON().then((t) => guardarArchivo(`fuerza-${todayISO()}.json`, t, 'application/json'));
      break;

    case 'export-csv':
      DB.exportCSV().then((t) => guardarArchivo(`fuerza-${todayISO()}.csv`, t, 'text/csv'));
      break;

    case 'import-open':
      document.getElementById('import-input').click();
      break;

    case 'icu-save-key': {
      const input = document.getElementById('f-icu-key');
      const k = input ? input.value.trim() : '';
      if (!k) { toast('Pega la clave de intervals.icu'); break; }
      ICU.setKey(k);
      state.estadoError = null;
      cargarEstado();
      break;
    }

    case 'icu-change-key':
      if (!window.confirm('¿Borrar la clave de intervals.icu de este iPhone?')) break;
      ICU.setKey('');
      state.estado = null;
      render();
      break;

    case 'icu-refresh':
      cargarEstado({ forzar: el.dataset.forzar || null });
      break;

    case 'icu-copy':
      copiarEstado();
      break;

    case 'nube-activar': {
      const tok = (document.getElementById('f-gh-token') || {}).value || '';
      const rep = (document.getElementById('f-gh-repo') || {}).value || '';
      if (!tok.trim()) { toast('Pega la clave de GitHub'); break; }
      if (!/^[\w.-]+\/[\w.-]+$/.test(rep.trim())) { toast('Repositorio: usuario/nombre'); break; }
      Nube.configurar(tok, rep);
      nubeAhora();
      break;
    }

    case 'nube-ahora':
      nubeAhora();
      break;

    case 'nube-quitar':
      if (!window.confirm('¿Desactivar la copia automática y borrar la clave de GitHub de este iPhone?\n\nLo ya subido se queda en el repositorio.')) break;
      Nube.configurar(null, null);
      render();
      break;
  }
}

// Guarda lo tecleado en la pantalla de editar antes de irnos al selector.
function guardarBorradorEdicion() {
  if (!document.getElementById('f-peso')) return;
  const prev = state.editDraft && state.editDraft.id === state.editId ? state.editDraft : {};
  const grupoEl = document.querySelector('#f-grupo .groupchip.is-active');
  const nomEl = document.querySelector('.exswap__name');
  state.editDraft = {
    ...prev, id: state.editId, ...readForm(),
    ejercicio: nomEl ? nomEl.textContent : prev.ejercicio,
    grupo: grupoEl ? grupoEl.dataset.group : prev.grupo,
  };
}

// Vuelve del selector con el ejercicio elegido. El grupo va detrás del nombre:
// cambiarlo a mano y olvidarse del grupo descuadraba el volumen semanal.
function elegirEnEdicion(nombre) {
  const g = grupoDe(nombre);
  state.editDraft = {
    ...(state.editDraft || {}), id: state.editId,
    ejercicio: nombre, grupo: g !== 'Otros' ? g : (state.editDraft && state.editDraft.grupo) || 'Otros',
  };
  state.editPick = false;
  render();
}

async function saveEdit(id) {
  const entry = await DB.get(id);
  if (!entry) { state.editId = null; return render(); }
  const { peso, sets, rir, molestias, nota } = readForm();
  const b = state.editDraft && state.editDraft.id === id ? state.editDraft : null;
  const grupoEl = document.querySelector('#f-grupo .groupchip.is-active');
  const ejercicio = (b && b.ejercicio != null ? b.ejercicio : entry.ejercicio).trim();
  const grupo = grupoEl ? grupoEl.dataset.group : (b && b.grupo) || entry.grupo;

  const mal = problemaNombre(ejercicio);
  if (mal) { toast(mal); return; }
  if (sets.every((s) => s === null)) {
    toast('Añade al menos la serie 1');
    return;
  }

  // se conservan id, fecha y timestamp; cambia el nombre/grupo SOLO de esta serie y sus valores
  const updated = { ...entry, ejercicio, grupo, peso, sets, rir, molestias, nota };

  try {
    await DB.put(updated);
    toast('Cambios guardados ✓');
    state.editId = null; state.editDraft = null; state.editPick = false;
    await ensureExerciseList();
    await render();
  } catch (err) {
    console.error(err);
    toast('Error al guardar');
  }
}

async function cargarCuerpo() {
  try { state.cuerpo = await DB.cuerpoAll(); } catch (e) { console.warn('No se pudieron leer las medidas:', e); }
}

async function guardarCuerpo() {
  const fecha = (document.getElementById('f-cuerpo-fecha') || {}).value || todayISO();
  // Ojo: si el campo no esta en pantalla (porque la medida llega sola), .value es
  // undefined, no ''. Sin el || '' se colaba por las comprobaciones y se guardaba
  // {peso: undefined}. Fallo metido en la v34 y cazado el 25-dic-2026.
  const peso = (document.getElementById('f-cuerpo-peso') || {}).value || '';
  const cintura = (document.getElementById('f-cuerpo-cintura') || {}).value || '';
  if (peso === '' && cintura === '') { toast('Pon el peso, la cintura o las dos'); return; }
  // Avisa de un valor que casi seguro es un error de tecleo, pero no lo impide.
  if (peso !== '' && (+peso < 30 || +peso > 250)) { toast('¿Seguro? ' + peso + ' kg'); return; }
  if (cintura !== '' && (+cintura < 50 || +cintura > 200)) { toast('¿Seguro? ' + cintura + ' cm'); return; }
  try {
    await DB.cuerpoPut({
      fecha,
      ...(peso !== '' ? { peso } : {}),
      ...(cintura !== '' ? { cintura } : {}),
    });
    await cargarCuerpo();
    await render();
    toast('Medida guardada ✓');
    if (typeof Nube !== 'undefined' && Nube.activa && Nube.activa()) Nube.sincronizar();
  } catch (e) {
    console.error(e);
    toast('No se pudo guardar');
  }
}

async function borrarCuerpo(fecha) {
  if (!fecha) return;
  try {
    await DB.cuerpoRemove(fecha);
    await cargarCuerpo();
    await render();
    toast('Medida borrada ✓');
    if (typeof Nube !== 'undefined' && Nube.activa && Nube.activa()) Nube.sincronizar();
  } catch (e) {
    console.error(e);
    toast('No se pudo borrar');
  }
}

// Etiqueta un día pasado con el gimnasio en el que se entrenó. Volver a pulsar el
// mismo gimnasio quita la etiqueta.
async function setDayGymNow(fecha, gym) {
  if (!fecha || !gym) return;
  try {
    const all = await DB.getAll();
    const actual = all.find((e) => e.fecha === fecha && e.gym)?.gym || null;
    const destino = actual === gym ? null : gym;
    const n = await DB.setDayGym(fecha, destino);
    toast(destino ? `${fmtDate(fecha)} → ${destino} (${n}) ✓` : `${fmtDate(fecha)} sin gimnasio ✓`);
    await render();
  } catch (err) {
    console.error(err);
    toast('Error al asignar el gimnasio');
  }
}

async function regroupExerciseNow(name, grupo) {
  if (!name || !grupo || grupoDe(name) === grupo) return;
  try {
    await DB.regroupExercise(name, grupo);
    toast(`Movido a ${grupo} ✓`);
    await ensureExerciseList();
    await render();
  } catch (err) {
    console.error(err);
    toast('Error al cambiar de grupo');
  }
}

/* ---------- renombrar / fusionar ejercicios ---------- */

// Parecido entre dos nombres: palabras en común + bonus si son del mismo grupo.
function parecido(a, b, grupoA, grupoB) {
  const tok = (s) => new Set(normalizar(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  const ta = tok(a); const tb = tok(b);
  let comunes = 0;
  ta.forEach((w) => { if (tb.has(w)) comunes++; });
  const total = new Set([...ta, ...tb]).size || 1;
  return comunes / total + (grupoA && grupoA === grupoB ? 0.15 : 0);
}

async function openRename(nombre) {
  const all = await DB.getAll();
  const uso = {}; const grupos = {};
  for (const e of all) {
    uso[e.ejercicio] = (uso[e.ejercicio] || 0) + 1;
    if (!(e.ejercicio in grupos)) grupos[e.ejercicio] = e.grupo || grupoDe(e.ejercicio);
  }
  const gActual = grupos[nombre] || grupoDe(nombre);
  const otros = Object.keys(uso).filter((n) => n !== nombre)
    .sort((a, b) => parecido(nombre, b, gActual, grupos[b]) - parecido(nombre, a, gActual, grupos[a]));
  state._renameData = { uso, grupos, otros };
  state.renameFor = nombre;
  state.renameQuery = nombre;
  render();
}

function buildRenameList() {
  const d = state._renameData;
  if (!d) return '';
  // si aún no has tocado el nombre, muestra los más parecidos
  const escrito = state.renameQuery.trim();
  const q = (escrito === state.renameFor) ? '' : normalizar(escrito);
  let list = d.otros;
  if (q) list = filtraPorBusqueda(list, q, (nom) => d.uso[nom] || 0);
  else list = list.slice(0, 12);

  if (!list.length) {
    return '<p class="picker__hint">Ningún ejercicio existente coincide. Pulsa «Guardar nombre» para renombrarlo sin fusionar.</p>';
  }
  return list.map((n) => `
    <div class="entry" data-action="rename-pick" data-ex="${esc(n)}">
      <div class="entry__main">
        <div class="entry__name">${esc(n)}</div>
        <div class="entry__meta">${esc(d.grupos[n] || 'Otros')} · ${d.uso[n]} ${d.uso[n] === 1 ? 'serie' : 'series'}</div>
      </div>
      <span class="entry__rir" style="color:var(--azul)">Fusionar</span>
    </div>`).join('');
}

function renderRename() {
  const d = state._renameData || { uso: {} };
  const actual = state.renameFor;
  const n = d.uso[actual] || 0;
  return `
    <button class="log__back" data-action="rename-cancel">‹ Cancelar</button>
    <h1 class="log__title">Renombrar</h1>
    <p class="section-label">${esc(actual)} · ${n} ${n === 1 ? 'serie' : 'series'}</p>

    <div class="field">
      <div class="field__label"><span>Nombre nuevo</span></div>
      <input class="picker__search" id="f-rename" type="text" value="${esc(state.renameQuery)}" autocomplete="off" />
      <button class="btn-primary" data-action="rename-save" style="margin-top:10px">Guardar nombre</button>
    </div>

    <p class="section-label">O fusionar con uno existente</p>
    <p class="backup-note">Al fusionar, las ${n} series de <b>${esc(actual)}</b> pasan al ejercicio que elijas y los dos historiales se unen. Hazlo solo si es el mismo ejercicio.</p>
    <div id="rename-list">${buildRenameList()}</div>
  `;
}

async function aplicarRename(destino) {
  const origen = state.renameFor;
  const d = state._renameData || { uso: {}, otros: [] };
  if (!destino || destino === origen) { toast('Escribe un nombre distinto'); return; }
  const existe = d.otros.includes(destino);
  const nOrigen = d.uso[origen] || 0;
  if (existe) {
    const nDest = d.uso[destino] || 0;
    if (!window.confirm(`¿Fusionar "${origen}" (${nOrigen}) con "${destino}" (${nDest})?\n\nQuedará un solo ejercicio con ${nOrigen + nDest} series. No se puede deshacer.`)) return;
  }
  try {
    const { count, merged } = await DB.renameExercise(origen, destino);
    toast(merged ? `Fusionado en "${destino}" ✓` : `Renombrado (${count} series) ✓`);
    state.renameFor = null;
    state.detail = destino;
    state.detailGym = null;
    state.histExercise = null;
    await ensureExerciseList();
    await render();
  } catch (err) {
    console.error(err);
    toast('Error al renombrar');
  }
}

async function deleteDayPrompt(fecha) {
  const all = state._histAll || await DB.getAll();
  const n = all.filter((e) => e.fecha === fecha).length;
  if (!window.confirm(`¿Eliminar las ${n} series del ${fmtDate(fecha, { weekday: 'long', day: 'numeric', month: 'long' })}?\n\nNo se puede deshacer.`)) return;
  try {
    const borradas = await DB.deleteDay(fecha);
    toast(`${borradas} series eliminadas`);
    await ensureExerciseList();
    await render();
  } catch (err) {
    console.error(err);
    toast('Error al eliminar');
  }
}

async function deleteExercisePrompt(name) {
  const hist = await DB.historyFor(name);
  if (!window.confirm(`¿Eliminar el ejercicio "${name}" y sus ${hist.length} series? No se puede deshacer.`)) return;
  try {
    const n = await DB.deleteExercise(name);
    toast(`Eliminado "${name}" (${n} series)`);
    state.detail = null;
    state.histExercise = null;
    await ensureExerciseList();
    await render();
  } catch (err) {
    console.error(err);
    toast('Error al eliminar');
  }
}

async function deleteEntry(id) {
  if (!window.confirm('¿Eliminar esta serie? No se puede deshacer.')) return;
  try {
    await DB.remove(id);
    toast('Serie eliminada');
    state.editId = null;
    await ensureExerciseList();
    await render();
  } catch (err) {
    console.error(err);
    toast('Error al eliminar');
  }
}

async function exportCopy(days) {
  try {
    const text = await DB.exportJSON(days);
    const series = (text.match(/\n  \{/g) || []).length;
    await navigator.clipboard.writeText(text);
    if (!days) markBackup(); // solo el volcado completo cuenta como respaldo
    toast(days ? `${series} series (${days}d) copiadas ✓` : `${series} series copiadas ✓`);
    render();
  } catch (err) {
    console.error(err);
    // fallback si el portapapeles no está disponible
    DB.exportJSON(days).then((t) => download(`fuerza-${todayISO()}.json`, t, 'application/json'));
    toast('Copia no disponible — descargado');
  }
}

// En iPhone abre el menú de Compartir → "Guardar en Archivos" (iCloud Drive).
// Si no está disponible, descarga el archivo normalmente.
async function guardarArchivo(nombre, texto, tipo) {
  try {
    const file = new File([texto], nombre, { type: tipo });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: nombre });
      markBackup();
      toast('Respaldo guardado ✓');
      render();
      return;
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return; // lo canceló el usuario
    console.error(err);
  }
  download(nombre, texto, tipo);
  markBackup();
  toast('Respaldo descargado ✓');
  render();
}

let autoAdvTimer;
function focusNextSet(input) {
  const m = input.id.match(/^f-s(\d)$/);
  if (!m) return;
  const next = document.getElementById('f-s' + (parseInt(m[1], 10) + 1));
  if (next) next.focus();
}
// Auto-avanza a la siguiente serie: al instante con 2 cifras (10, 12…); con 1 cifra tras una breve pausa.
// (Los tiempos de serie y descanso ya no los mide la app: llegan del Garmin.)
function autoAdvance(input) {
  clearTimeout(autoAdvTimer);
  const len = input.value.length;
  if (len >= 2) focusNextSet(input);
  else if (len === 1) autoAdvTimer = setTimeout(() => {
    if (document.activeElement === input) focusNextSet(input);
  }, 800);
}

let draftTimer;
function handleInput(e) {
  const t = e.target;

  // Renombrar: lo que escribes filtra los candidatos a fusión.
  if (t.id === 'f-rename') {
    state.renameQuery = t.value;
    const list = document.getElementById('rename-list');
    if (list) list.innerHTML = buildRenameList();
    return;
  }

  // Buscar en el historial: al escribir se quita cualquier filtro activo,
  // para que no se quede puesto sin que te des cuenta.
  if (t.classList.contains('hist-search')) {
    state.histSearch = t.value;
    if (t.value.trim() && (state.histGroup || state.histExercise)) {
      state.histGroup = null;
      state.histExercise = null;
      const gb = document.getElementById('hist-groupbar');
      const eb = document.getElementById('hist-exbar');
      if (gb && state._histAll) gb.innerHTML = buildHistGroupBar(state._histAll);
      if (eb) eb.innerHTML = '';
    }
    const list = document.getElementById('hist-list');
    if (list && state._histAll) list.innerHTML = buildHistList(state._histAll);
    return;
  }

  // Buscar ejercicio: igual, la búsqueda manda sobre el filtro de grupo.
  if (t.classList.contains('picker__search')) {
    if (t.value.trim() && state.selectedGroup) {
      state.selectedGroup = null;
      const gb = document.getElementById('pick-groupbar');
      if (gb) gb.innerHTML = buildGroupBar(null);
    }
    const chips = document.querySelector('.chips');
    if (chips) chips.innerHTML = buildChips(t.value, state.selectedGroup);
    return;
  }

  if (t.classList.contains('setcell__input')) autoAdvance(t);

  // Cualquier cambio en el formulario guarda el borrador (con pequeña espera).
  if (t.closest && t.closest('.field, .weight, .sets')) {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(captureDraft, 400);
  }
}

async function handleImportFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = ''; // permite reimportar el mismo archivo
  if (!file) return;
  try {
    const text = await file.text();
    const n = await DB.importJSON(text);
    toast(`Importadas ${n} series ✓`);
    await ensureExerciseList();
    await render();
  } catch (err) {
    console.error(err);
    toast('Archivo no válido');
  }
}

// Guarda el formulario a medio rellenar para que no se pierda al cambiar de pestaña.
function captureDraft() {
  const pesoEl = document.getElementById('f-peso');
  if (!(state.tab === 'log' && state.selectedExercise && pesoEl)) return;
  const rirEl = document.querySelector('#f-rir .rir__opt.is-active');
  const grupoEl = document.querySelector('#f-grupo .groupchip.is-active');
  const nombreEl = document.getElementById('f-nombre');
  state.draft = {
    exercise: state.selectedExercise,
    nombre: nombreEl ? nombreEl.value : null,
    peso: pesoEl.value,
    sets: [1, 2, 3, 4, 5, 6].map((i) => { const el = document.getElementById('f-s' + i); return el ? el.value : ''; }),
    rir: rirEl ? rirEl.dataset.rir : null,
    molestias: document.getElementById('f-molestias').value,
    nota: document.getElementById('f-nota').value,
    grupo: grupoEl ? grupoEl.dataset.group : null,
  };
  persistDraft();
}

/* Borrador en disco: sobrevive a que se cierre la app o iOS la descargue. */
const DRAFT_KEY = 'fuerza_draft';
const GYM_KEY = 'fuerza_gym';

// El gimnasio se pega a la sesión del día: se guarda con la fecha y caduca solo.
function persistGym() {
  try {
    if (state.gym) localStorage.setItem(GYM_KEY, JSON.stringify({ fecha: todayISO(), gym: state.gym }));
    else localStorage.removeItem(GYM_KEY);
  } catch (e) { /* sin localStorage */ }
}

function loadGym() {
  try {
    const raw = localStorage.getItem(GYM_KEY);
    if (!raw) return null;
    const g = JSON.parse(raw);
    if (!g || g.fecha !== todayISO()) return null;
    const gym = RENOMBRAR_GYM[g.gym] || g.gym;   // por si quedó un nombre antiguo
    return GIMNASIOS.includes(gym) ? gym : null;
  } catch (e) { return null; }
}
function persistDraft() {
  try {
    if (state.draft) localStorage.setItem(DRAFT_KEY, JSON.stringify(state.draft));
    else localStorage.removeItem(DRAFT_KEY);
  } catch (e) { /* sin localStorage */ }
}
function loadDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    return (d && d.exercise) ? d : null;
  } catch (e) { return null; }
}
function clearDraft() {
  state.draft = null;
  try { localStorage.removeItem(DRAFT_KEY); } catch (e) { /* sin localStorage */ }
}

// Abre el detalle de un ejercicio sin perder lo que estabas registrando.
function goToDetail(nombre) {
  captureDraft();
  state.tab = 'history';
  state.detail = nombre;
  state.detailGym = null;
  state.editId = null;
  state.renameFor = null;
  state.histSearch = '';
  document.querySelectorAll('.tabbar__btn').forEach((b) =>
    b.setAttribute('aria-selected', b.dataset.tab === 'history' ? 'true' : 'false'));
  render();
}

function switchTab(tab) {
  if (tab !== state.tab) captureDraft(); // conserva lo que estabas rellenando
  state.tab = tab;
  state.detail = null;
  state.editId = null;
  state.renameFor = null;
  state.histSearch = ''; // la búsqueda del historial no persiste entre pantallas
  document.querySelectorAll('.tabbar__btn').forEach((b) =>
    b.setAttribute('aria-selected', b.dataset.tab === tab ? 'true' : 'false'));
  render();
  if (tab === 'estado') cargarEstado();
}

/* ------------------------------- init ---------------------------- */

function init() {
  document.getElementById('topbar-date').textContent =
    fmtDate(todayISO(), { weekday: 'long', day: 'numeric', month: 'short' });

  document.querySelectorAll('.tabbar__btn').forEach((b) =>
    b.addEventListener('click', () => switchTab(b.dataset.tab)));

  const view = document.getElementById('view');
  view.addEventListener('click', handleClick);
  view.addEventListener('input', handleInput);
  document.getElementById('import-input').addEventListener('change', handleImportFile);


  // Guarda el borrador si iOS cierra o manda la app a segundo plano.
  window.addEventListener('pagehide', captureDraft);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      captureDraft();
      if (typeof Nube !== 'undefined' && Nube.activa()) Nube.sincronizar();
    }
    else if (state.tab === 'estado') cargarEstado(); // al volver a la app, datos frescos
  });

  // Si quedó una serie a medio registrar, la recupera tal cual.
  const guardado = loadDraft();
  if (guardado) {
    state.draft = guardado;
    state.selectedExercise = guardado.exercise;
    state.tab = 'log';
  }

  // El gimnasio marcado hoy sigue puesto aunque se recargue la app.
  state.gym = loadGym();

  render();

  // Las medidas corporales se leen aparte: si hay alguna, se repinta.
  cargarCuerpo().then(() => { if (state.cuerpo.length) render(); });

  // Correcciones de una sola vez: nombres antiguos de gimnasio y ejercicios que
  // quedaron en "Otros" teniendo un grupo claro.
  (async () => {
    try {
      let renombrados = await DB.renombrarGyms(RENOMBRAR_GYM);
      for (const m of MOVER_DIA_GYM) {
        const n = await DB.moverDiaGym(m.fecha, m.de, m.a);
        renombrados += n;
        if (n && m.fecha === todayISO() && (RENOMBRAR_GYM[state.gym] || state.gym) === m.de) state.gym = m.a;
      }
      const reagrupados = await DB.migrarGrupos(REAGRUPAR);
      const limpieza = await DB.limpiarCatalogo(FUSIONES, GRUPOS_FIJOS);
      if (!renombrados && !reagrupados && !limpieza.total) return;
      if (renombrados) state.gym = RENOMBRAR_GYM[state.gym] || state.gym;
      persistGym();
      await ensureExerciseList();
      await render();
      const partes = [];
      if (renombrados) partes.push(`${renombrados} series con el gimnasio renombrado`);
      if (reagrupados) partes.push(`${reagrupados} series reagrupadas`);
      if (limpieza.renombradas) partes.push(`${limpieza.renombradas} renombradas`);
      if (limpieza.fusionadas) partes.push(`${limpieza.fusionadas} fusionadas`);
      if (limpieza.reagrupadas) partes.push(`${limpieza.reagrupadas} con el grupo corregido`);
      toast(partes.join(' · ') + ' ✓');
    } catch (err) {
      console.warn('No se pudieron aplicar las correcciones:', err);
    }
  })();

  // Con la clave puesta, al abrir la app trae los datos del día y los tiempos de la última sesión.
  if (typeof ICU !== 'undefined' && ICU.key()) setTimeout(cargarEstado, 400);

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) =>
        console.warn('SW no registrado:', err));
    });
  }
}

document.addEventListener('DOMContentLoaded', init);
