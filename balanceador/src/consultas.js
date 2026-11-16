'use strict';
/*
 * Registro de consultas (RF-31 a RF-34): una linea por consulta en datos/consultas.jsonl.
 * Es la base del modulo de consumo y de las mediciones. No guarda el texto de los mensajes.
 *
 * Al arrancar se lee el archivo completo, asi el consumo por usuario y por nodo no se
 * pierde cuando se reinicia el balanceador.
 */

const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const almacen = require('./almacen');
const { log } = require('./log');

const RUTA = path.join(cfg.dirDatos, 'consultas.jsonl');
const MAX_RECIENTES = 100;
const MAX_ULTIMAS = 50;
const todas = [];     // todas las consultas del archivo, de la mas vieja a la mas nueva
const fechas = [];    // fecha de cada una en milisegundos, en el mismo orden
const recientes = []; // las ultimas de esta ejecucion, la mas nueva primero (para el monitoreo)
let secuencia = 0;     // numero de orden desde que arranco el balanceador (no va al archivo)

function cargar() {
  let texto;
  try {
    texto = fs.readFileSync(RUTA, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') log(`ERROR: no se pudo leer ${RUTA}: ${e.message}`);
    return;
  }
  let danadas = 0;
  for (const linea of texto.split('\n')) {
    if (!linea.trim()) continue;
    // Una linea danada (por ejemplo, un corte de luz a mitad de la escritura) no tapa a las demas.
    try {
      const consulta = JSON.parse(linea);
      const ms = consulta && typeof consulta === 'object' ? Date.parse(consulta.fecha) : NaN;
      if (Number.isFinite(ms)) { todas.push(consulta); fechas.push(ms); } else danadas++;
    } catch { danadas++; }
  }
  if (danadas > 0) log(`Aviso: ${danadas} lineas de ${RUTA} no se pudieron leer y se ignoran.`);
  // Si la ultima linea quedo cortada (sin salto final), se cierra: asi la proxima consulta
  // empieza en una linea propia y no se pierde pegada a la danada.
  if (texto && !texto.endsWith('\n')) {
    try { fs.appendFileSync(RUTA, '\n'); } catch (e) { log(`ERROR: no se pudo escribir en ${RUTA}: ${e.message}`); }
  }
}
cargar();

function registrar(datos) {
  const ahora = new Date();
  const linea = { fecha: ahora.toISOString(), ...datos };
  todas.push(linea);
  fechas.push(ahora.getTime());
  recientes.unshift({ n: ++secuencia, ...linea });
  if (recientes.length > MAX_RECIENTES) recientes.length = MAX_RECIENTES;
  almacen.agregarLinea(RUTA, linea);
  return linea;
}

// Consultas posteriores al numero "desde" (0 = todas las que se conservan).
function listarRecientes(desde = 0) { return desde > 0 ? recientes.filter((c) => c.n > desde) : recientes; }

const sumar = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : 0);

function contadorVacio() { return { consultas: 0, correctas: 0, tokensEntrada: 0, tokensSalida: 0 }; }

function contar(contador, c) {
  contador.consultas++;
  if (c.resultado === 'ok') contador.correctas++;
  contador.tokensEntrada += sumar(c.tokensEntrada);
  contador.tokensSalida += sumar(c.tokensSalida);
}

// Promedios de velocidad y de primer token: solo cuentan las consultas que terminaron bien.
function medir(contador, c) {
  if (c.resultado !== 'ok') return;
  if (typeof c.tokensPorSegundo === 'number') { contador.sumaVelocidad += c.tokensPorSegundo; contador.conVelocidad++; }
  if (typeof c.msPrimerToken === 'number') { contador.sumaPrimerToken += c.msPrimerToken; contador.conPrimerToken++; }
}

function conPromedios({ sumaVelocidad, conVelocidad, sumaPrimerToken, conPrimerToken, ...resto }) {
  return {
    ...resto,
    tokensPorSegundoPromedio: conVelocidad > 0 ? Math.round((sumaVelocidad / conVelocidad) * 10) / 10 : null,
    msPrimerTokenPromedio: conPrimerToken > 0 ? Math.round(sumaPrimerToken / conPrimerToken) : null,
  };
}

const conMedidas = () => ({ ...contadorVacio(), sumaVelocidad: 0, conVelocidad: 0, sumaPrimerToken: 0, conPrimerToken: 0 });

/*
 * Consumo desde "desdeMs" (0 = todo el registro): tokens por usuario y por nodo, que nodos
 * atendieron a cada usuario y las ultimas consultas (RF-32 a RF-34).
 * "registrados" es la lista de usuarios ({ usuario, nombre }): aparecen aunque no hayan consultado.
 */
function resumir(desdeMs = 0, registrados = []) {
  const total = conMedidas();
  const usuarios = new Map();
  const nodos = new Map();
  for (const u of registrados) usuarios.set(u.usuario, { usuario: u.usuario, nombre: u.nombre, ...contadorVacio(), nodos: new Map() });

  const ultimas = [];
  for (let i = todas.length - 1; i >= 0; i--) { // de la mas nueva a la mas vieja
    if (fechas[i] < desdeMs) continue;
    const c = todas[i];
    if (ultimas.length < MAX_ULTIMAS) ultimas.push(c);
    contar(total, c);
    medir(total, c);

    let usuario = usuarios.get(c.usuario);
    if (!usuario) usuarios.set(c.usuario, usuario = { usuario: c.usuario, nombre: c.usuario, ...contadorVacio(), nodos: new Map() });
    contar(usuario, c);

    if (!c.nodo) continue; // no llego a ningun nodo (sin nodos, cola llena)
    let nodo = nodos.get(c.nodo);
    if (!nodo) nodos.set(c.nodo, nodo = { nodo: c.nodo, numero: c.numero || null, gpu: null, ...conMedidas() });
    if (!nodo.gpu && c.gpu) nodo.gpu = c.gpu;
    contar(nodo, c);
    medir(nodo, c);

    let deEsteNodo = usuario.nodos.get(c.nodo);
    if (!deEsteNodo) usuario.nodos.set(c.nodo, deEsteNodo = { nodo: c.nodo, numero: c.numero || null, ...contadorVacio() });
    contar(deEsteNodo, c);
  }

  const porNumero = (a, b) => (a.numero || Infinity) - (b.numero || Infinity);
  return {
    desde: desdeMs,
    primerRegistro: todas.length > 0 ? todas[0].fecha : null,
    total: conPromedios(total),
    usuarios: [...usuarios.values()].map((u) => ({ ...u, nodos: [...u.nodos.values()].sort(porNumero) })),
    nodos: [...nodos.values()].sort(porNumero).map(conPromedios),
    ultimas,
  };
}

module.exports = { registrar, listarRecientes, resumir };
