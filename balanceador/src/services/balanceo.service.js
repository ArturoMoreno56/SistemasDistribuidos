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
 * Estrategias intercambiables (RF-27), para compararlas con la herramienta de carga:
 *   carga-relativa    la de arriba (la normal)
 *   menos-conexiones  el nodo con menos consultas en curso, sin mirar su velocidad
 *   round-robin       uno tras otro en orden de numero, sin mirar carga ni velocidad
 * Todas respetan los slots: un nodo lleno se saltea. Se elige en config/balanceador.json
 * ("estrategia") y se puede cambiar en marcha desde Nodos (PUT /api/balanceo/estrategia).
 *
 * Si ningun nodo tiene slot libre, la consulta espera en una cola FIFO de tamano limitado.
 * Con la cola llena se rechaza (HTTP 503 "ocupado"): contrapresion.
 */

const cfg = require('../config');
const registro = require('./registro.service');
const { log } = require('../utils/log');

class ErrorBalanceo extends Error {
  constructor(codigo, mensaje) { super(mensaje); this.codigo = codigo; }
}

const cargas = new Map(); // id del nodo -> Map(id de consulta -> peso)
const cola = [];          // consultas esperando un slot, en orden de llegada
let secuencia = 0;

const ESTRATEGIAS = {
  'carga-relativa': 'Carga relativa',
  'menos-conexiones': 'Menos conexiones',
  'round-robin': 'Round-robin',
};
let estrategia = cfg.estrategia || 'carga-relativa';
if (!ESTRATEGIAS[estrategia]) {
  log(`AVISO: estrategia "${estrategia}" desconocida en config/balanceador.json; se usa carga-relativa.`);
  estrategia = 'carga-relativa';
}
let ultimoTurno = 0; // round-robin: numero del ultimo nodo elegido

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

// Devuelve { nodo } o { motivo: 'sin_nodos' | 'sin_slots' }. Solo cuentan los nodos que
// sirven el modelo pedido (cada nodo sirve uno, ver cluster.json "modelos").
function elegir(peso, excluidos, modelo) {
  const candidatos = registro.disponibles().filter((n) => !excluidos.has(n.id) && n.info.modeloId === modelo);
  if (candidatos.length === 0) return { motivo: 'sin_nodos' };
  const libres = candidatos.filter((n) => activasDe(n.id) < n.info.paralelo).sort((a, b) => a.numero - b.numero);
  if (libres.length === 0) return { motivo: 'sin_slots' };
  return { nodo: ELEGIR[estrategia](libres, peso) };
}

// Cada estrategia recibe los nodos con slot libre (ordenados por numero) y devuelve uno.
const ELEGIR = {
  'carga-relativa'(libres, peso) {
    let mejor = null;
    let menorCarga = Infinity;
    for (const n of libres) {
      const carga = (pesoEnProceso(n.id) + peso) / capacidad(n);
      if (carga < menorCarga) { mejor = n; menorCarga = carga; }
    }
    return mejor;
  },
  'menos-conexiones'(libres) {
    let mejor = libres[0];
    for (const n of libres) if (activasDe(n.id) < activasDe(mejor.id)) mejor = n;
    return mejor;
  },
  'round-robin'(libres) {
    const nodo = libres.find((n) => n.numero > ultimoTurno) || libres[0];
    ultimoTurno = nodo.numero;
    return nodo;
  },
};

function estrategiaActual() { return estrategia; }

// Cambia la estrategia en marcha. No se guarda: al reiniciar vuelve la del archivo.
function cambiarEstrategia(nueva, quien) {
  if (!ESTRATEGIAS[nueva]) throw new ErrorBalanceo('estrategia_invalida', 'Estrategia desconocida');
  if (nueva === estrategia) return false;
  const antes = estrategia;
  estrategia = nueva;
  ultimoTurno = 0;
  registro.anotar('estrategia', null, `Estrategia de balanceo: ${ESTRATEGIAS[antes]} -> ${ESTRATEGIAS[nueva]}${quien ? ` (lo cambió ${quien})` : ''}`);
  despacharCola();
  return true;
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
    const r = elegir(espera.peso, espera.excluidos, espera.modelo);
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
 * "excluidos" son los nodos donde esta consulta ya fallo; "modelo" es el id del modelo pedido.
 */
function asignar(peso, excluidos, senal, modelo = cfg.modelos[0].id) {
  return new Promise((resolver, rechazar) => {
    if (senal && senal.aborted) return rechazar(new ErrorBalanceo('cancelada', 'Consulta cancelada'));
    const r = elegir(peso, excluidos, modelo);
    if (r.nodo) return resolver({ nodo: r.nodo, liberar: reservar(r.nodo, peso) });
    if (r.motivo === 'sin_nodos') return rechazar(new ErrorBalanceo('sin_nodos', 'No hay nodos disponibles'));
    if (cola.length >= cfg.maxCola) return rechazar(new ErrorBalanceo('ocupado', 'Todos los nodos estan ocupados y la cola esta llena'));

    const espera = { peso, excluidos, senal, modelo, resolver, rechazar };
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

module.exports = { ErrorBalanceo, ESTRATEGIAS, estrategiaActual, cambiarEstrategia, pesoDe, asignar, activasDe, pesoEnProceso, cargaRelativa, enCola };
