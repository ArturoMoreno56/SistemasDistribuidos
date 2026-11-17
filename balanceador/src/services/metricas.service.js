'use strict';
/*
 * Metricas en el tiempo de cada nodo (RF-29, RF-30). Todo en memoria.
 *
 * Cada muestreoMs se guarda una muestra por nodo:
 *   [ fecha, consultas activas, carga relativa, tokens/s, GPU %, VRAM usada MB, temperatura C, potencia W ]
 *
 * Los tokens/s son los reales del momento: el balanceador cuenta los tokens que le llegan
 * de cada nodo entre una muestra y la siguiente. Las metricas de hardware vienen en el
 * latido del nodo (pueden ser null, por ejemplo temperatura y potencia en AMD).
 */

const cfg = require('../config');
const registro = require('./registro.service');
const balanceo = require('./balanceo.service');

const CAMPOS = ['fecha', 'activas', 'cargaRelativa', 'tokensPorSegundo', 'gpuPorcentaje', 'vramUsadaMB', 'temperaturaC', 'potenciaW'];
const muestras = new Map();       // id del nodo -> lista de muestras
const tokensDelPeriodo = new Map(); // id del nodo -> tokens recibidos desde la ultima muestra
const velocidadActual = new Map(); // id del nodo -> tokens/s de la ultima muestra
const totales = new Map();        // id del nodo -> acumulados desde que arranco el balanceador
const etiquetas = new Map();      // id del nodo -> { numero, gpu }, para rotular las series de un nodo que ya salio
let ultimaMuestra = Date.now();

function tokenEmitido(id) { tokensDelPeriodo.set(id, (tokensDelPeriodo.get(id) || 0) + 1); }

function consultaTerminada(id, resumen) {
  let t = totales.get(id);
  if (!t) totales.set(id, t = { consultas: 0, tokensEntrada: 0, tokensSalida: 0, sumaVelocidad: 0, sumaPrimerToken: 0 });
  t.consultas++;
  t.tokensEntrada += resumen.tokensEntrada || 0;
  t.tokensSalida += resumen.tokensSalida || 0;
  t.sumaVelocidad += resumen.tokensPorSegundo || 0;
  t.sumaPrimerToken += resumen.msPrimerToken || 0;
}

function totalesDe(id) {
  const t = totales.get(id);
  if (!t) return { consultas: 0, tokensEntrada: 0, tokensSalida: 0, tokensPorSegundoPromedio: null, msPrimerTokenPromedio: null };
  return {
    consultas: t.consultas,
    tokensEntrada: t.tokensEntrada,
    tokensSalida: t.tokensSalida,
    tokensPorSegundoPromedio: Math.round((t.sumaVelocidad / t.consultas) * 10) / 10,
    msPrimerTokenPromedio: Math.round(t.sumaPrimerToken / t.consultas),
  };
}

function velocidadDe(id) { return velocidadActual.get(id) || 0; }

const redondear = (n, decimales) => (typeof n === 'number' ? Math.round(n * 10 ** decimales) / 10 ** decimales : null);

function muestrear() {
  const ahora = Date.now();
  const segundos = Math.max(0.001, (ahora - ultimaMuestra) / 1000);
  ultimaMuestra = ahora;
  const limite = ahora - cfg.historialMinutos * 60000;
  const vivos = new Set();
  for (const nodo of registro.listar()) {
    vivos.add(nodo.id);
    etiquetas.set(nodo.id, { numero: nodo.numero, gpu: nodo.info.gpu });
    const velocidad = redondear((tokensDelPeriodo.get(nodo.id) || 0) / segundos, 1);
    velocidadActual.set(nodo.id, velocidad);
    const m = nodo.info.metricas || {};
    let lista = muestras.get(nodo.id);
    if (!lista) muestras.set(nodo.id, lista = []);
    lista.push([
      ahora,
      balanceo.activasDe(nodo.id),
      redondear(balanceo.cargaRelativa(nodo), 2),
      velocidad,
      redondear(m.gpuPorcentaje, 1),
      redondear(m.vramUsadaMB, 0),
      redondear(m.temperaturaC, 1),
      redondear(m.potenciaW, 1),
    ]);
  }
  tokensDelPeriodo.clear();
  // Se descartan las muestras viejas, tambien las de nodos que ya no estan.
  for (const [id, lista] of muestras) {
    if (!vivos.has(id)) velocidadActual.delete(id);
    let viejas = 0;
    while (viejas < lista.length && lista[viejas][0] < limite) viejas++;
    if (viejas > 0) lista.splice(0, viejas);
    if (lista.length === 0) { muestras.delete(id); etiquetas.delete(id); }
  }
}

// Muestras posteriores a "desde" (milisegundos), por nodo.
function muestrasDesde(desde) {
  const resultado = {};
  for (const [id, lista] of muestras) {
    let i = lista.length;
    while (i > 0 && lista[i - 1][0] > desde) i--;
    if (i < lista.length) resultado[id] = lista.slice(i);
  }
  return resultado;
}

// Numero y GPU de cada nodo que tiene muestras guardadas.
function seriesConocidas() { return Object.fromEntries(etiquetas); }

setInterval(muestrear, cfg.muestreoMs).unref();

module.exports = { CAMPOS, tokenEmitido, consultaTerminada, totalesDe, velocidadDe, muestrasDesde, seriesConocidas };
