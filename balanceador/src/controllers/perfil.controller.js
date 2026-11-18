'use strict';
/*
 * Perfil del usuario de la sesion:
 *
 *   GET  /api/perfil         { usuario, nombre, instrucciones, maxInstrucciones }
 *   PUT  /api/perfil         { instrucciones }  instrucciones propias para Alan (se suman al
 *                            prompt de todos, despues de el; services/alan.service.js)
 *   POST /api/perfil/clave   { actual, nueva }  cambia la contrasena (scrypt, RNF-07)
 */

const usuarioModel = require('../models/usuario.model');
const auth = require('../services/auth.service');
const { ErrorHttp } = require('../utils/errores');
const { log } = require('../utils/log');

const MAX_INSTRUCCIONES = 1000;
const MIN_CLAVE = 6;

function leer(req, res) {
  const { usuario, nombre } = req.sesion;
  res.json({ usuario, nombre, instrucciones: usuarioModel.leerInstrucciones(usuario), maxInstrucciones: MAX_INSTRUCCIONES });
}

function guardar(req, res) {
  const valor = req.body && req.body.instrucciones;
  if (typeof valor !== 'string') throw new ErrorHttp(400, 'instrucciones_invalidas', 'No se pudieron leer las instrucciones. Vuelva a escribirlas.');
  const instrucciones = valor.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (instrucciones.length > MAX_INSTRUCCIONES) {
    throw new ErrorHttp(400, 'instrucciones_largas', `Las instrucciones tienen ${instrucciones.length} caracteres y el límite es ${MAX_INSTRUCCIONES}. Acórtelas.`);
  }
  usuarioModel.guardarInstrucciones(req.sesion.usuario, instrucciones);
  log(`Perfil: ${req.sesion.usuario} ${instrucciones ? 'guardo sus instrucciones' : 'borro sus instrucciones'}`);
  res.json({ ok: true, instrucciones });
}

async function cambiarClave(req, res) {
  const { actual, nueva } = req.body || {};
  if (typeof nueva !== 'string' || nueva.length < MIN_CLAVE) {
    throw new ErrorHttp(400, 'clave_corta', `La clave nueva tiene que tener al menos ${MIN_CLAVE} caracteres.`);
  }
  if (nueva.length > 200) throw new ErrorHttp(400, 'clave_larga', 'La clave nueva es demasiado larga (más de 200 caracteres).');
  if (!(await auth.verificarClave(req.sesion.usuario, typeof actual === 'string' ? actual : ''))) {
    throw new ErrorHttp(400, 'clave_incorrecta', 'La clave actual no es correcta. Revísela y vuelva a intentar.');
  }
  await auth.cambiarClave(req.sesion.usuario, nueva);
  log(`Perfil: ${req.sesion.usuario} cambio su clave`);
  res.json({ ok: true });
}

module.exports = { leer, guardar, cambiarClave, MAX_INSTRUCCIONES };
