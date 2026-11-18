'use strict';
/*
 * Modelo de la tabla "usuarios": usuario, nombre, sal y hash scrypt de la contrasena.
 * Solo acceso a datos; las contrasenas y las sesiones estan en services/auth.service.js.
 */

const { sql } = require('../db/conexion');

function listar() {
  return sql('SELECT usuario, nombre, sal, hash FROM usuarios ORDER BY creado, usuario').all()
    .map((u) => ({ usuario: u.usuario, nombre: u.nombre, sal: u.sal, hash: u.hash }));
}

// Agrega un usuario ya con su hash. Si ya existia no lo cambia. Devuelve true si lo agrego.
function insertar({ usuario, nombre, sal, hash }) {
  return sql('INSERT OR IGNORE INTO usuarios (usuario, nombre, sal, hash, creado) VALUES (?, ?, ?, ?, ?)')
    .run(usuario, nombre, sal, hash, new Date().toISOString()).changes > 0;
}

// Borra todos los usuarios con sus conversaciones (ON DELETE CASCADE).
function borrarTodos() {
  sql('DELETE FROM usuarios').run();
}

function contar() {
  return sql('SELECT COUNT(*) AS n FROM usuarios').get().n;
}

// Nueva contrasena (sal y hash ya calculados en services/auth.service.js).
function cambiarClave(usuario, sal, hash) {
  return sql('UPDATE usuarios SET sal = ?, hash = ? WHERE usuario = ?').run(sal, hash, usuario).changes > 0;
}

// Instrucciones propias para Alan ('' si no escribio ninguna).
function leerInstrucciones(usuario) {
  const fila = sql('SELECT instrucciones FROM usuarios WHERE usuario = ?').get(usuario);
  return (fila && fila.instrucciones) || '';
}

function guardarInstrucciones(usuario, instrucciones) {
  sql('UPDATE usuarios SET instrucciones = ? WHERE usuario = ?').run(instrucciones || null, usuario);
}

module.exports = { listar, insertar, borrarTodos, contar, cambiarClave, leerInstrucciones, guardarInstrucciones };
