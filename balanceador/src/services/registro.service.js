'use strict';
/*
 * Registro dinamico de nodos por latidos (RF-21, RF-22, RNF-03, RNF-13).
 *
 * No hay lista fija: un nodo existe mientras late. El primer latido lo da de alta,
 * y si pasa expiracionNodoMs sin latir sale de la lista. Los nodos con otro modelo,
 * otra version de llama.cpp u otro contexto se rechazan y quedan en una lista
 * aparte, solo para poder mostrarlos.
 *
 * Nodos flexibles (agente 1.2.0): un nodo puede anunciar en "modelosPosibles" otros modelos de
 * cluster.json que tiene descargados (uno cargado a la vez). El balanceador le pide cambiar de
 * modelo segun la demanda (balanceo.service.js); mientras cambia ("cambio") no recibe consultas.
 *
 * Lo unico que se guarda es el numero de cada nodo (tabla "nodos" de la base), para que
 * "Nodo 1" sea siempre el mismo equipo en la web aunque se reinicie el balanceador. No es
 * una lista de nodos: un equipo que no late no existe para el balanceador.
 */

const cfg = require('../config');
const nodoModel = require('../models/nodo.model');
const { log } = require('../utils/log');

const nodos = new Map();      // id -> { id, numero, info, primerLatido, ultimoLatido, penalizadoHasta, fallos, ultimoError, atendidas,
                              //         modeloDesde, cambio: null | { a, de, desde, drenar, motivo } }
const rechazados = new Map(); // id -> { id, gpu, motivo, ultimoLatido }
const oyentes = [];           // funciones a llamar cuando cambia que nodos pueden atender
const eventos = [];           // altas, bajas y cambios de estado, el mas nuevo primero
const MAX_EVENTOS = 100;
let secuenciaEventos = 0;

let numeros = null;           // id -> numero (copia en memoria de la tabla "nodos")

const ESTADOS = ['cargando', 'listo', 'sin_respuesta', 'caido'];

function alCambiar(fn) { oyentes.push(fn); }
function avisar() { for (const fn of oyentes) fn(); }

function numeroDe(id) {
  if (!numeros) numeros = nodoModel.numeros();
  if (!numeros[id]) {
    numeros[id] = Math.max(0, ...Object.values(numeros)) + 1;
    try {
      nodoModel.asignar(id, numeros[id]);
    } catch (e) { log(`ERROR: no se pudo guardar el numero del nodo "${id}": ${e.message}`); }
  }
  return numeros[id];
}

// Queda en el log de la consola y en la lista de eventos que muestra el monitoreo.
function anotar(tipo, id, texto) {
  log(texto);
  eventos.unshift({
    n: ++secuenciaEventos, fecha: new Date().toISOString(), tipo, nodo: id,
    numero: numeros && numeros[id] ? numeros[id] : null, texto,
  });
  if (eventos.length > MAX_EVENTOS) eventos.length = MAX_EVENTOS;
}

const texto = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : null);
const numero = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function urlHttp(v) {
  try {
    const u = new URL(v);
    return u.protocol === 'http:' ? u.origin : null;
  } catch { return null; }
}

// Metricas de hardware del latido (RF-18). Un valor que el nodo no puede leer llega como null.
function sanearMetricas(m) {
  if (!m || typeof m !== 'object') return null;
  return {
    fuente: texto(m.fuente, 40),
    gpuPorcentaje: numero(m.gpuPorcentaje),
    vramUsadaMB: numero(m.vramUsadaMB),
    vramTotalMB: numero(m.vramTotalMB),
    temperaturaC: numero(m.temperaturaC),
    potenciaW: numero(m.potenciaW),
    cpuPorcentaje: numero(m.cpuPorcentaje),
    ramUsadaMB: numero(m.ramUsadaMB),
    ramTotalMB: numero(m.ramTotalMB),
  };
}

// Deja solo los campos del contrato (CLAUDE.md, seccion 5), con el tipo esperado.
function sanear(l) {
  return {
    id: texto(l.id, 64),
    version: texto(l.version, 32),
    urlInferencia: urlHttp(l.urlInferencia),
    urlAgente: urlHttp(l.urlAgente),
    gpu: texto(l.gpu),
    backend: texto(l.backend, 32),
    vramMB: numero(l.vramMB),
    modelo: texto(l.modelo),
    llamaTag: texto(l.llamaTag, 32),
    contextoPorConsulta: numero(l.contextoPorConsulta),
    paralelo: numero(l.paralelo),
    tokensPorSegundo: numero(l.tokensPorSegundo),
    estado: ESTADOS.includes(l.estado) ? l.estado : 'caido',
    reinicios: numero(l.reinicios) || 0,
    segundosActivo: numero(l.segundosActivo) || 0,
    metricas: sanearMetricas(l.metricas),
    modelosPosibles: Array.isArray(l.modelosPosibles) ? l.modelosPosibles.slice(0, 8) : [],
    modeloBase: texto(l.modeloBase),
  };
}

// Modelos que puede cargar un nodo flexible: [{ modeloId, archivo, paralelo, tokensPorSegundo }].
// Solo los de cluster.json; si no incluye el que tiene cargado, o hay uno solo, no es flexible.
function posiblesDe(info) {
  const vistos = new Set();
  const lista = [];
  for (const p of info.modelosPosibles) {
    const m = p && modeloDeArchivo(texto(p.modelo));
    const paralelo = p && numero(p.paralelo);
    if (!m || vistos.has(m.id) || !Number.isInteger(paralelo) || paralelo < 1) continue;
    vistos.add(m.id);
    lista.push({ modeloId: m.id, archivo: m.archivo, paralelo, tokensPorSegundo: numero(p.tokensPorSegundo) });
  }
  return lista.length > 1 && vistos.has(info.modeloId) ? lista : [];
}

// Modelo de cluster.json que corresponde al archivo que anuncia el nodo (o undefined).
const modeloDeArchivo = (archivo) => cfg.modelos.find((m) => m.archivo === archivo);

// Devuelve el motivo por el que el nodo no puede entrar al cluster, o null si esta bien.
function motivoRechazo(info) {
  if (!info.urlInferencia) return 'falta urlInferencia (el nodo no encontro su IP: Tailscale o "ip" en su config.json)';
  if (!Number.isInteger(info.paralelo) || info.paralelo < 1) return 'el campo "paralelo" no es valido';
  if (!modeloDeArchivo(info.modelo)) {
    return `modelo distinto: tiene "${info.modelo}" y el cluster usa ${cfg.modelos.map((m) => `"${m.archivo}"`).join(' o ')}`;
  }
  if (info.llamaTag !== cfg.llamaTag) return `version de llama.cpp distinta: tiene "${info.llamaTag}" y el cluster usa "${cfg.llamaTag}"`;
  if (info.contextoPorConsulta !== cfg.contextoPorConsulta) {
    return `contexto distinto: tiene ${info.contextoPorConsulta} y el cluster usa ${cfg.contextoPorConsulta}`;
  }
  return null;
}

// Procesa un latido. Devuelve { ok: true } o { ok: false, estadoHttp, error }.
function recibirLatido(cuerpo) {
  if (!cuerpo || typeof cuerpo !== 'object') return { ok: false, estadoHttp: 400, error: 'latido sin datos' };
  const info = sanear(cuerpo);
  if (!info.id) return { ok: false, estadoHttp: 400, error: 'latido sin "id"' };
  const ahora = Date.now();

  const motivo = motivoRechazo(info);
  if (motivo) {
    const previo = rechazados.get(info.id);
    if (!previo || previo.motivo !== motivo) anotar('rechazo', info.id, `Nodo "${info.id}" RECHAZADO: ${motivo}`);
    rechazados.set(info.id, { id: info.id, gpu: info.gpu, motivo, ultimoLatido: ahora });
    if (nodos.delete(info.id)) avisar();
    return { ok: false, estadoHttp: 409, error: motivo };
  }
  rechazados.delete(info.id);
  info.modeloId = modeloDeArchivo(info.modelo).id; // que modelo atiende este nodo
  info.posibles = posiblesDe(info);
  delete info.modelosPosibles;
  const base = info.posibles.length && modeloDeArchivo(info.modeloBase);
  info.modeloBaseId = info.posibles.length ? (base && info.posibles.some((p) => p.modeloId === base.id) ? base.id : info.posibles[0].modeloId) : null;

  const nodo = nodos.get(info.id);
  if (!nodo) {
    nodos.set(info.id, {
      id: info.id, numero: numeroDe(info.id), info, primerLatido: ahora, ultimoLatido: ahora,
      penalizadoHasta: 0, fallos: 0, ultimoError: null, atendidas: 0, modeloDesde: ahora, cambio: null,
    });
    anotar('alta', info.id, `Nodo NUEVO: "${info.id}" | ${info.gpu || 'GPU desconocida'} | ${modeloDeArchivo(info.modelo).nombre} | ${info.paralelo} slots | `
      + `${info.tokensPorSegundo || '?'} t/s | ${info.urlInferencia} | estado ${info.estado}`
      + (info.posibles.length ? ` | flexible: ${info.posibles.map((p) => modeloDeArchivo(p.archivo).nombre).join(' o ')}` : ''));
    avisar();
    return { ok: true };
  }
  const antes = nodo.info;
  nodo.info = info;
  nodo.ultimoLatido = ahora;
  if (antes.estado !== info.estado) anotar('estado', info.id, `Nodo "${info.id}": ${antes.estado} -> ${info.estado}`);
  // El nodo aviso que estaba mal y ahora avisa que se recupero: la penalizacion ya no hace falta.
  if (antes.estado !== 'listo' && info.estado === 'listo') nodo.penalizadoHasta = 0;
  if (antes.modeloId !== info.modeloId) {
    nodo.modeloDesde = ahora;
    if (!nodo.cambio) anotar('estado', info.id, `Nodo "${info.id}" cambió de modelo: ${modeloDeArchivo(antes.modelo).nombre} -> ${modeloDeArchivo(info.modelo).nombre}`);
  }
  // Cambio de modelo pedido por el balanceador: termina cuando el nodo late listo con el modelo nuevo.
  if (nodo.cambio && info.modeloId === nodo.cambio.a && info.estado === 'listo') {
    anotar('cambio', info.id, `Nodo "${info.id}" listo con ${modeloDeArchivo(info.modelo).nombre} (cambio de modelo en ${((ahora - nodo.cambio.desde) / 1000).toFixed(1)} s)`);
    nodo.cambio = null;
    avisar();
  }
  if (antes.estado !== info.estado || antes.paralelo !== info.paralelo || antes.urlInferencia !== info.urlInferencia
    || antes.modeloId !== info.modeloId) avisar();
  return { ok: true };
}

// Saca de la lista a los nodos que dejaron de latir.
function purgar() {
  const limite = Date.now() - cfg.expiracionNodoMs;
  let cambio = false;
  for (const [id, nodo] of nodos) {
    if (nodo.ultimoLatido <= limite) {
      nodos.delete(id);
      cambio = true;
      anotar('baja', id, `Nodo "${id}" FUERA de la lista: sin latidos hace ${(cfg.expiracionNodoMs / 1000).toFixed(0)} s`);
    }
  }
  for (const [id, r] of rechazados) if (r.ultimoLatido <= limite) rechazados.delete(id);
  if (cambio) avisar();
}

// Nodos a los que se les puede enviar una consulta ahora.
function disponibles() {
  purgar();
  const ahora = Date.now();
  return [...nodos.values()].filter((n) => n.info.estado === 'listo' && n.penalizadoHasta <= ahora && !n.cambio);
}

function anotarFallo(id, error) {
  const nodo = nodos.get(id);
  if (!nodo) return null;
  nodo.fallos++;
  nodo.ultimoError = error;
  return nodo;
}

// Un nodo que fallo deja de recibir consultas un rato, porque su ultimo latido todavia
// dice "listo". La penalizacion termina cuando el nodo avisa que se recupero (ver
// recibirLatido) o cuando pasa el tiempo; si no volvio, para entonces dejo de latir
// y salio de la lista.
function penalizar(id, error) {
  // Se corto porque el nodo esta cambiando de modelo (lo pidio el balanceador): no es una falla.
  if (nodos.get(id) && nodos.get(id).cambio) return;
  const nodo = anotarFallo(id, error);
  if (!nodo) return;
  nodo.penalizadoHasta = Date.now() + cfg.penalizacionMs;
  anotar('fallo', id, `Nodo "${id}" penalizado ${(cfg.penalizacionMs / 1000).toFixed(0)} s: ${error}`);
  // Cuando vence la penalizacion vuelve a poder atender: hay que revisar la cola.
  setTimeout(avisar, cfg.penalizacionMs + 50).unref();
  avisar();
}

function listar() {
  purgar();
  return [...nodos.values()];
}

function listarRechazados() {
  purgar();
  return [...rechazados.values()];
}

// Eventos posteriores al numero "desde" (0 = todos los que se conservan).
function listarEventos(desde = 0) { return desde > 0 ? eventos.filter((e) => e.n > desde) : eventos; }

// Revisa los vencimientos aunque nadie consulte, para que la baja quede en el log a tiempo.
setInterval(purgar, 1000).unref();

module.exports = { modeloDeArchivo, avisar, anotar, recibirLatido, disponibles, penalizar, anotarFallo, listar, listarRechazados, listarEventos, alCambiar };
