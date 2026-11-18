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
 *
 * Nodos flexibles (asignacion de modelos segun la demanda): un nodo que anuncia varios modelos
 * posibles (agente 1.2.0, "modelosPosibles" en el latido) sirve uno a la vez y el balanceador le
 * pide cambiar (en la respuesta al latido) cuando hace falta:
 *   - Llega una consulta de un modelo que ningun nodo tiene cargado, pero un nodo flexible lo
 *     puede cargar: la consulta espera en la cola y ese nodo cambia de modelo (unos 10 s).
 *   - Un modelo tiene nodos pero sus consultas esperan en la cola mas de escalarTrasMs: se le
 *     suma otro nodo flexible, siempre que no sea el ultimo de su modelo.
 *   - El nodo que cambia se elige asi: primero uno que no sea el ultimo de su modelo, despues el
 *     que tenga menos consultas en curso, despues el mas rapido con el modelo nuevo. Si es el
 *     ultimo de su modelo, primero termina lo que tiene en curso (drena) y solo cambia si esta
 *     libre o si ya lleva minimoEnModeloMs con ese modelo (asi dos modelos se turnan una GPU sin
 *     cambiar a cada rato). Si no es el ultimo, cambia enseguida: lo que estaba respondiendo se
 *     corta y sigue en otro nodo de su modelo, sin repetir (inferencia.service.js).
 *   - Un nodo flexible libre, cuyo modelo nadie pidio en cederTrasMs, pasa a otro modelo que tiene
 *     ocupados al menos ocupacionParaSumar de sus slots (sin esperar a que haya cola): asi no queda
 *     una GPU quieta con un modelo que nadie usa mientras el otro modelo trabaja con menos nodos.
 *     Si despues se pide el modelo que dejo, se carga como en el primer caso.
 *   - Sin pedidos del modelo que cargo por volverAlBaseTrasMs, vuelve a su modelo de siempre.
 * Mientras cambia, el nodo no recibe consultas. Un cambio que no termina en maxCambioModeloMs se
 * da por fallido.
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
const ultimaDemanda = new Map(); // id del modelo -> ultima vez que se pidio (nodos flexibles)
const nombreModelo = (id) => (cfg.modelos.find((m) => m.id === id) || { nombre: id }).nombre;
const posiblesDe = (n) => (n.info.posibles || []).map((p) => p.modeloId);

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
  // Sin nodos con ese modelo cargado, pero uno flexible lo puede cargar: se espera en la cola.
  if (candidatos.length === 0) return { motivo: puedeCargar(modelo, excluidos) ? 'sin_slots' : 'sin_nodos' };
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

// Algun nodo flexible (encendido, no descartado para esta consulta) puede cargar el modelo.
function puedeCargar(modelo, excluidos = new Set()) {
  return registro.listar().some((n) => !excluidos.has(n.id) && n.info.estado !== 'caido'
    && (n.cambio ? n.cambio.a === modelo : n.info.modeloId !== modelo && posiblesDe(n).includes(modelo)));
}

function ordenarCambio(n, modelo, drenar, motivo) {
  n.cambio = { a: modelo, de: n.info.modeloId, desde: Date.now(), drenar, motivo };
  registro.anotar('cambio', n.id, `Nodo "${n.id}" pasa de ${nombreModelo(n.info.modeloId)} a ${nombreModelo(modelo)}: ${motivo}`
    + (drenar && activasDe(n.id) > 0 ? ' (primero termina lo que tiene en curso)' : ''));
}

// Revisa la demanda y decide que nodos flexibles cambian de modelo. Se llama al encolar una
// consulta, al despachar la cola y cada 1 s.
function revisarFlexibles() {
  const nodos = registro.listar();
  if (!nodos.some((n) => n.info.posibles && n.info.posibles.length)) return;
  const ahora = Date.now();
  const listoCon = (modelo, salvo) => nodos.filter((o) => o !== salvo && !o.cambio && o.info.estado === 'listo' && o.info.modeloId === modelo);
  // Parte de los slots de un modelo en uso (0 a 1), sin contar al nodo "salvo". -1 sin nodos.
  const ocupacionDe = (modelo, salvo) => {
    const con = listoCon(modelo, salvo);
    return con.length ? con.reduce((s, o) => s + activasDe(o.id), 0) / con.reduce((s, o) => s + o.info.paralelo, 0) : -1;
  };

  for (const n of nodos) {
    if (n.cambio && ahora - n.cambio.desde > cfg.maxCambioModeloMs) {
      registro.anotar('fallo', n.id, `Nodo "${n.id}" no terminó de cambiar a ${nombreModelo(n.cambio.a)} en ${Math.round(cfg.maxCambioModeloMs / 1000)} s: sigue como estaba`);
      n.cambio = null;
    }
  }

  // Demanda en la cola por modelo: cuantas y desde cuando espera la mas vieja.
  const esperando = new Map();
  for (const e of cola) {
    const d = esperando.get(e.modelo);
    if (!d) esperando.set(e.modelo, { cantidad: 1, desde: e.llegada });
    else d.cantidad++;
  }
  for (const [modelo, d] of esperando) {
    if (nodos.some((n) => n.cambio && n.cambio.a === modelo)) continue; // ya hay uno cambiando a ese modelo
    const escalar = listoCon(modelo).length > 0;
    if (escalar && ahora - d.desde < cfg.escalarTrasMs) continue;
    const candidatos = nodos
      .filter((n) => !n.cambio && n.info.estado === 'listo' && n.penalizadoHasta <= ahora
        && n.info.modeloId !== modelo && posiblesDe(n).includes(modelo))
      .map((n) => ({
        n,
        ultimo: listoCon(n.info.modeloId, n).length === 0,
        activas: activasDe(n.id),
        velocidad: (n.info.posibles.find((p) => p.modeloId === modelo) || {}).tokensPorSegundo || 0,
      }))
      // Para sumar capacidad no se deja a otro modelo sin nodos. Si es el ultimo de su modelo,
      // cambia solo libre o despues de minimoEnModeloMs con ese modelo.
      .filter((c) => !(escalar && c.ultimo))
      .filter((c) => !c.ultimo || (c.activas === 0 && !esperando.has(c.n.info.modeloId)) || ahora - c.n.modeloDesde >= cfg.minimoEnModeloMs)
      .sort((a, b) => (a.ultimo - b.ultimo) || (a.activas - b.activas) || (b.velocidad - a.velocidad));
    if (!candidatos.length) continue;
    const c = candidatos[0];
    const motivo = escalar
      ? `${d.cantidad} ${d.cantidad === 1 ? 'consulta espera' : 'consultas esperan'} hace ${Math.round((ahora - d.desde) / 1000)} s y se suma capacidad`
      : `${d.cantidad === 1 ? 'hay una consulta' : `hay ${d.cantidad} consultas`} de ${nombreModelo(modelo)} y ningún nodo lo tiene cargado`;
    ordenarCambio(c.n, modelo, c.ultimo, motivo);
  }

  // Un flexible libre con un modelo que nadie pide pasa a uno que tiene sus slots casi llenos.
  for (const n of nodos) {
    const actual = n.info.modeloId;
    if (n.cambio || !n.info.posibles || !n.info.posibles.length || n.info.estado !== 'listo' || n.penalizadoHasta > ahora) continue;
    if (activasDe(n.id) > 0 || esperando.has(actual)) continue;
    const quieto = ahora - Math.max(ultimaDemanda.get(actual) || 0, n.modeloDesde);
    if (quieto < cfg.cederTrasMs) continue;
    let destino = null;
    let mayor = 0;
    for (const m of posiblesDe(n)) {
      if (m === actual || nodos.some((o) => o.cambio && o.cambio.a === m)) continue;
      const ocupacion = ocupacionDe(m); // -1 sin nodos de ese modelo: lo resuelve la cola (primer caso)
      if (ocupacion >= cfg.ocupacionParaSumar && ocupacion > mayor) { destino = m; mayor = ocupacion; }
    }
    if (!destino) continue;
    ordenarCambio(n, destino, true, `${nombreModelo(destino)} tiene ocupado el ${Math.round(mayor * 100)} % de sus slots y nadie pide ${nombreModelo(actual)} hace ${quieto < 120000 ? `${Math.round(quieto / 1000)} s` : `${Math.round(quieto / 60000)} min`}: se suma capacidad`);
  }

  // Sin pedidos del modelo que cargo: vuelve a su modelo de siempre.
  for (const n of nodos) {
    const actual = n.info.modeloId;
    if (n.cambio || !n.info.modeloBaseId || actual === n.info.modeloBaseId || n.info.estado !== 'listo') continue;
    if (activasDe(n.id) > 0 || esperando.has(actual)) continue;
    // Si sin el los demas nodos de este modelo quedan con los slots casi llenos, se queda: si no,
    // la regla de arriba lo volveria a traer (ida y vuelta).
    if (ocupacionDe(actual, n) >= cfg.ocupacionParaSumar) continue;
    const quieto = ahora - Math.max(ultimaDemanda.get(actual) || 0, n.modeloDesde);
    if (quieto < cfg.volverAlBaseTrasMs) continue;
    ordenarCambio(n, n.info.modeloBaseId, true, `sin pedidos de ${nombreModelo(actual)} hace ${quieto < 120000 ? `${Math.round(quieto / 1000)} s` : `${Math.round(quieto / 60000)} min`}, vuelve a su modelo de siempre`);
  }
}
setInterval(revisarFlexibles, 1000).unref();

// Orden para el agente en la respuesta a su latido: cambiar de modelo, cuando ya puede hacerlo
// (si drena, recien cuando termino lo que tenia en curso).
function ordenPara(id) {
  const n = registro.listar().find((x) => x.id === id);
  if (!n || !n.cambio || (n.cambio.drenar && activasDe(n.id) > 0)) return null;
  const p = n.info.posibles.find((x) => x.modeloId === n.cambio.a);
  return p ? { tipo: 'cambiar_modelo', modelo: p.archivo } : null;
}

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
  revisarFlexibles();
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
  ultimaDemanda.set(modelo, Date.now());
  return new Promise((resolver, rechazar) => {
    if (senal && senal.aborted) return rechazar(new ErrorBalanceo('cancelada', 'Consulta cancelada'));
    const r = elegir(peso, excluidos, modelo);
    if (r.nodo) return resolver({ nodo: r.nodo, liberar: reservar(r.nodo, peso) });
    if (r.motivo === 'sin_nodos') return rechazar(new ErrorBalanceo('sin_nodos', 'No hay nodos disponibles'));
    if (cola.length >= cfg.maxCola) return rechazar(new ErrorBalanceo('ocupado', 'Todos los nodos estan ocupados y la cola esta llena'));

    const espera = { peso, excluidos, senal, modelo, resolver, rechazar, llegada: Date.now() };
    espera.temporizador = setTimeout(
      () => quitarDeCola(espera, new ErrorBalanceo('ocupado', 'Se agoto el tiempo de espera en la cola')),
      cfg.esperaMaxColaMs,
    );
    espera.alAbortar = () => quitarDeCola(espera, new ErrorBalanceo('cancelada', 'Consulta cancelada'));
    if (senal) senal.addEventListener('abort', espera.alAbortar, { once: true });
    cola.push(espera);
    revisarFlexibles();
  });
}

function enCola() { return cola.length; }

module.exports = { ErrorBalanceo, ESTRATEGIAS, estrategiaActual, cambiarEstrategia, pesoDe, asignar, activasDe, pesoEnProceso, cargaRelativa, enCola, ordenPara, puedeCargar };
