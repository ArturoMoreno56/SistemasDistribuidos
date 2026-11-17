'use strict';
/*
 * Algoritmo de balanceo (RF-23, RF-24, RF-26).
 *
 *   Peso de una consulta = tokens estimados del historial (caracteres / 4) + max_tokens.
 *   Capacidad de un nodo = sus tokens por segundo (medidos en la instalacion).
 *   Carga relativa       = suma de los pesos en proceso en el nodo / capacidad.
 *
 * Se elige el nodo "listo" con slot libre que queda con la MENOR carga relativa contando
 * la consulta nueva. Asi, entre dos nodos libres gana el mas rapido, y una consulta pesada
 * va al nodo con mas capacidad libre.
 *
 * Si ningun nodo tiene slot libre, la consulta espera en una cola FIFO de tamano limitado.
 * Con la cola llena se rechaza (HTTP 503 "ocupado"): contrapresion.
 */

const cfg = require('../config');
const registro = require('./registro.service');

class ErrorBalanceo extends Error {
  constructor(codigo, mensaje) { super(mensaje); this.codigo = codigo; }
}

const cargas = new Map(); // id del nodo -> Map(id de consulta -> peso)
const cola = [];          // consultas esperando un slot, en orden de llegada
let secuencia = 0;

function estimarTokens(mensajes) {
  let caracteres = 0;
  for (const m of mensajes) caracteres += m.content.length;
  return Math.ceil(caracteres / 4);
}

function pesoDe(mensajes, maxTokens) { return estimarTokens(mensajes) + maxTokens; }

function activasDe(id) { const m = cargas.get(id); return m ? m.size : 0; }

function pesoEnProceso(id) {
  let suma = 0;
  const m = cargas.get(id);
  if (m) for (const p of m.values()) suma += p;
  return suma;
}

function capacidad(nodo) { return nodo.info.tokensPorSegundo > 0 ? nodo.info.tokensPorSegundo : cfg.capacidadPorDefecto; }

function cargaRelativa(nodo) { return pesoEnProceso(nodo.id) / capacidad(nodo); }

// Devuelve { nodo } o { motivo: 'sin_nodos' | 'sin_slots' }.
function elegir(peso, excluidos) {
  const candidatos = registro.disponibles().filter((n) => !excluidos.has(n.id));
  if (candidatos.length === 0) return { motivo: 'sin_nodos' };
  let mejor = null;
  let menorCarga = Infinity;
  for (const n of candidatos) {
    if (activasDe(n.id) >= n.info.paralelo) continue;
    const carga = (pesoEnProceso(n.id) + peso) / capacidad(n);
    if (carga < menorCarga) { mejor = n; menorCarga = carga; }
  }
  return mejor ? { nodo: mejor } : { motivo: 'sin_slots' };
}

// Ocupa un slot del nodo. Devuelve la funcion que lo libera (se puede llamar mas de una vez).
function reservar(nodo, peso) {
  const id = ++secuencia;
  let m = cargas.get(nodo.id);
  if (!m) cargas.set(nodo.id, m = new Map());
  m.set(id, peso);
  let liberado = false;
  return () => {
    if (liberado) return;
    liberado = true;
    m.delete(id);
    despacharCola();
  };
}

function quitarDeCola(espera, error) {
  const i = cola.indexOf(espera);
  if (i < 0) return;
  cola.splice(i, 1);
  soltar(espera);
  espera.rechazar(error);
}

function soltar(espera) {
  clearTimeout(espera.temporizador);
  if (espera.senal) espera.senal.removeEventListener('abort', espera.alAbortar);
}

// Se llama cuando se libera un slot o cambia la lista de nodos.
function despacharCola() {
  for (let i = 0; i < cola.length;) {
    const espera = cola[i];
    const r = elegir(espera.peso, espera.excluidos);
    if (r.motivo === 'sin_slots') { i++; continue; }
    cola.splice(i, 1);
    soltar(espera);
    if (r.nodo) espera.resolver({ nodo: r.nodo, liberar: reservar(r.nodo, espera.peso) });
    else espera.rechazar(new ErrorBalanceo('sin_nodos', 'No hay nodos disponibles'));
  }
}
registro.alCambiar(despacharCola);

/*
 * Asigna un nodo a una consulta. Resuelve con { nodo, liberar } (hay que llamar a liberar()
 * al terminar) o rechaza con ErrorBalanceo: 'sin_nodos', 'ocupado' o 'cancelada'.
 * "excluidos" son los nodos donde esta consulta ya fallo.
 */
function asignar(peso, excluidos, senal) {
  return new Promise((resolver, rechazar) => {
    if (senal && senal.aborted) return rechazar(new ErrorBalanceo('cancelada', 'Consulta cancelada'));
    const r = elegir(peso, excluidos);
    if (r.nodo) return resolver({ nodo: r.nodo, liberar: reservar(r.nodo, peso) });
    if (r.motivo === 'sin_nodos') return rechazar(new ErrorBalanceo('sin_nodos', 'No hay nodos disponibles'));
    if (cola.length >= cfg.maxCola) return rechazar(new ErrorBalanceo('ocupado', 'Todos los nodos estan ocupados y la cola esta llena'));

    const espera = { peso, excluidos, senal, resolver, rechazar };
    espera.temporizador = setTimeout(
      () => quitarDeCola(espera, new ErrorBalanceo('ocupado', 'Se agoto el tiempo de espera en la cola')),
      cfg.esperaMaxColaMs,
    );
    espera.alAbortar = () => quitarDeCola(espera, new ErrorBalanceo('cancelada', 'Consulta cancelada'));
    if (senal) senal.addEventListener('abort', espera.alAbortar, { once: true });
    cola.push(espera);
  });
}

function enCola() { return cola.length; }

module.exports = { ErrorBalanceo, pesoDe, asignar, activasDe, pesoEnProceso, cargaRelativa, enCola };
