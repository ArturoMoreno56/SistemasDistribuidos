'use strict';
/*
 * Modelo de la tabla "ajustes": pares clave/valor del balanceador.
 *   secretoSesion   clave con que se firman las cookies de sesion
 *   importadoJson   marca de que ya se importaron los datos de la version con JSON
 */

const { sql } = require('../db/conexion');

function leer(clave) {
  const fila = sql('SELECT valor FROM ajustes WHERE clave = ?').get(clave);
  return fila ? fila.valor : null;
}

// Guarda el valor solo si la clave no existe. Devuelve el valor que quedo guardado.
function leerOCrear(clave, valor) {
  sql('INSERT OR IGNORE INTO ajustes (clave, valor) VALUES (?, ?)').run(clave, valor);
  return leer(clave);
}

function guardar(clave, valor) {
  sql('INSERT OR REPLACE INTO ajustes (clave, valor) VALUES (?, ?)').run(clave, valor);
}

module.exports = { leer, leerOCrear, guardar };
