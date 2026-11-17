'use strict';
/*
 * Registro de consultas (RF-31 a RF-34): una fila por consulta en la tabla "consultas".
 * Es la base del modulo de consumo y de las mediciones. No guarda el texto de los mensajes.
 *
 * El consumo (tokens por usuario y por nodo) se calcula con SQL sobre la tabla, asi no hace
 * falta cargar todo el registro en memoria. Lo unico en memoria son las ultimas consultas
 * de esta ejecucion, para el monitoreo en vivo.
 */

const { sql, entero, real, texto } = require('./db');
const { log } = require('./log');

const MAX_RECIENTES = 100;
const MAX_ULTIMAS = 50;
const recientes = []; // las ultimas de esta ejecucion, la mas nueva primero (para el monitoreo)
let secuencia = 0;     // numero de orden desde que arranco el balanceador (no va a la base)

// Columnas de la tabla, en el orden de los campos que devuelve la API.
const COLUMNAS = ['fecha', 'usuario', 'conversacion', 'nodo', 'numero', 'gpu', 'tokensEntrada', 'tokensSalida',
  'tokensPorSegundo', 'msPrimerToken', 'msTotal', 'intentos', 'motivoFin', 'peso', 'resultado'];
const TIPO = {
  numero: entero, tokensEntrada: entero, tokensSalida: entero, tokensPorSegundo: real,
  msPrimerToken: entero, msTotal: entero, intentos: entero, peso: entero,
};
const LISTA = COLUMNAS.join(', ');

// Guarda una consulta en la base. Tambien la usa la importacion de los datos viejos.
function insertar(linea) {
  const valores = COLUMNAS.map((c) => (TIPO[c] || texto)(linea[c]));
  sql(`INSERT INTO consultas (fechaMs, ${LISTA}) VALUES (?, ${COLUMNAS.map(() => '?').join(', ')})`)
    .run(Date.parse(linea.fecha), ...valores);
}

function registrar(datos) {
  const ahora = new Date();
  const linea = { fecha: ahora.toISOString(), ...datos };
  recientes.unshift({ n: ++secuencia, ...linea });
  if (recientes.length > MAX_RECIENTES) recientes.length = MAX_RECIENTES;
  // Si la base falla, la consulta ya se respondio: no se corta nada, queda en el log.
  try { insertar(linea); } catch (e) { log(`ERROR: no se pudo guardar la consulta en la base: ${e.message}`); }
  return linea;
}

// Consultas posteriores al numero "desde" (0 = todas las que se conservan).
function listarRecientes(desde = 0) { return desde > 0 ? recientes.filter((c) => c.n > desde) : recientes; }

// Conteos que se repiten en cada agrupacion
const CONTEO = `COUNT(*) AS consultas,
  COALESCE(SUM(resultado = 'ok'), 0) AS correctas,
  COALESCE(SUM(tokensEntrada), 0) AS tokensEntrada,
  COALESCE(SUM(tokensSalida), 0) AS tokensSalida`;
// Promedios de velocidad y de primer token: solo cuentan las consultas que terminaron bien.
const PROMEDIOS = `AVG(CASE WHEN resultado = 'ok' THEN tokensPorSegundo END) AS velocidad,
  AVG(CASE WHEN resultado = 'ok' THEN msPrimerToken END) AS primerToken`;

const SIN_CONSULTAS = { consultas: 0, correctas: 0, tokensEntrada: 0, tokensSalida: 0 };
const cuenta = (f) => ({ consultas: f.consultas, correctas: f.correctas, tokensEntrada: f.tokensEntrada, tokensSalida: f.tokensSalida });
const promedios = (f) => ({
  tokensPorSegundoPromedio: f.velocidad === null ? null : Math.round(f.velocidad * 10) / 10,
  msPrimerTokenPromedio: f.primerToken === null ? null : Math.round(f.primerToken),
});
const porNumero = (a, b) => (a.numero || Infinity) - (b.numero || Infinity);

// Fila de la tabla -> consulta como la devuelve la API (sin id ni fechaMs)
function consultaDesde(fila) {
  const c = {};
  for (const col of COLUMNAS) c[col] = fila[col];
  return c;
}

/*
 * Consumo desde "desdeMs" (0 = todo el registro): tokens por usuario y por nodo, que nodos
 * atendieron a cada usuario y las ultimas consultas (RF-32 a RF-34).
 * "registrados" es la lista de usuarios ({ usuario, nombre }): aparecen aunque no hayan consultado.
 */
function resumir(desdeMs = 0, registrados = []) {
  const total = sql(`SELECT ${CONTEO}, ${PROMEDIOS} FROM consultas WHERE fechaMs >= ?`).get(desdeMs);

  // Por usuario: primero los registrados; despues los que ya no existen, el mas reciente primero.
  const usuarios = new Map();
  for (const u of registrados) usuarios.set(u.usuario, { usuario: u.usuario, nombre: u.nombre, ...SIN_CONSULTAS, nodos: [] });
  for (const f of sql(`SELECT usuario, ${CONTEO} FROM consultas WHERE fechaMs >= ? GROUP BY usuario ORDER BY MAX(id) DESC`).all(desdeMs)) {
    const u = usuarios.get(f.usuario);
    if (u) Object.assign(u, cuenta(f));
    else usuarios.set(f.usuario, { usuario: f.usuario, nombre: f.usuario, ...cuenta(f), nodos: [] });
  }
  for (const f of sql(`SELECT usuario, nodo, MAX(numero) AS numero, ${CONTEO} FROM consultas
      WHERE fechaMs >= ? AND nodo IS NOT NULL GROUP BY usuario, nodo`).all(desdeMs)) {
    usuarios.get(f.usuario).nodos.push({ nodo: f.nodo, numero: f.numero || null, ...cuenta(f) });
  }
  for (const u of usuarios.values()) u.nodos.sort(porNumero);

  // Por nodo (las consultas que no llegaron a ningun nodo no suman), con la GPU mas reciente
  const nodos = sql(`SELECT nodo, MAX(numero) AS numero,
      (SELECT gpu FROM consultas g WHERE g.nodo = c.nodo AND g.gpu IS NOT NULL AND g.fechaMs >= ? ORDER BY g.id DESC LIMIT 1) AS gpu,
      ${CONTEO}, ${PROMEDIOS}
    FROM consultas c WHERE fechaMs >= ? AND nodo IS NOT NULL GROUP BY nodo`).all(desdeMs, desdeMs)
    .map((f) => ({ nodo: f.nodo, numero: f.numero || null, gpu: f.gpu, ...cuenta(f), ...promedios(f) }))
    .sort(porNumero);

  const primera = sql('SELECT fecha FROM consultas ORDER BY id LIMIT 1').get();
  return {
    desde: desdeMs,
    primerRegistro: primera ? primera.fecha : null,
    total: { ...cuenta(total), ...promedios(total) },
    usuarios: [...usuarios.values()],
    nodos,
    ultimas: sql(`SELECT ${LISTA} FROM consultas WHERE fechaMs >= ? ORDER BY id DESC LIMIT ${MAX_ULTIMAS}`).all(desdeMs).map(consultaDesde),
  };
}

module.exports = { registrar, insertar, listarRecientes, resumir, COLUMNAS };
