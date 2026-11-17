'use strict';
/*
 * Registro de consultas (RF-31 a RF-34). Cada consulta se guarda en la base (models/consulta.model.js)
 * y las ultimas de esta ejecucion quedan tambien en memoria, para el monitoreo en vivo.
 */

const consultaModel = require('../models/consulta.model');
const { log } = require('../utils/log');

const MAX_RECIENTES = 100;
const recientes = []; // las ultimas de esta ejecucion, la mas nueva primero (para el monitoreo)
let secuencia = 0;     // numero de orden desde que arranco el balanceador (no va a la base)

function registrar(datos) {
  const ahora = new Date();
  const linea = { fecha: ahora.toISOString(), ...datos };
  recientes.unshift({ n: ++secuencia, ...linea });
  if (recientes.length > MAX_RECIENTES) recientes.length = MAX_RECIENTES;
  // Si la base falla, la consulta ya se respondio: no se corta nada, queda en el log.
  try { consultaModel.insertar(linea); } catch (e) { log(`ERROR: no se pudo guardar la consulta en la base: ${e.message}`); }
  return linea;
}

// Consultas posteriores al numero "desde" (0 = todas las que se conservan).
function listarRecientes(desde = 0) { return desde > 0 ? recientes.filter((c) => c.n > desde) : recientes; }

module.exports = { registrar, listarRecientes, resumir: consultaModel.resumir };
