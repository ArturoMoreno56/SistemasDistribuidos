'use strict';
/*
 * Modelo de la tabla "nodos": el numero fijo de cada nodo ("Nodo 1", "Nodo 2"), para que
 * sea siempre el mismo equipo en la web aunque se reinicie el balanceador.
 * No es una lista de nodos: los nodos vivos estan en memoria (services/registro.service.js).
 */

const { sql } = require('../db/conexion');

// { id: numero } de todos los nodos que alguna vez latieron
function numeros() {
  return Object.fromEntries(sql('SELECT id, numero FROM nodos').all().map((f) => [f.id, f.numero]));
}

function asignar(id, numero) {
  sql('INSERT OR IGNORE INTO nodos (id, numero) VALUES (?, ?)').run(id, numero);
}

module.exports = { numeros, asignar };
