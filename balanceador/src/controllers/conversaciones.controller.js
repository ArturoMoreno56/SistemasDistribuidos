'use strict';
/*
 * Conversaciones del usuario de la sesion (RF-03, RF-08, RF-09). Toda lectura y escritura
 * filtra por req.sesion.usuario: nadie abre, cambia ni borra conversaciones de otro.
 * El envio de mensajes esta en mensajes.controller.js.
 */

const conversacionModel = require('../models/conversacion.model');
const conversaciones = require('../services/conversaciones.service');
const respuestas = require('../services/respuestas.service');
const { ErrorHttp } = require('../utils/errores');

const noEncontrada = () => new ErrorHttp(404, 'no_encontrada', 'Esa conversación ya no existe.');

// GET /api/conversaciones
function listar(req, res) {
  res.json({ conversaciones: conversacionModel.listar(req.sesion.usuario) });
}

// POST /api/conversaciones -> conversacion vacia
function crear(req, res) {
  res.status(201).json(conversacionModel.crear(req.sesion.usuario));
}

// GET /api/conversaciones/:id -> mensajes, y si hay una respuesta generandose
function leer(req, res) {
  const { usuario } = req.sesion;
  const conversacion = conversacionModel.leer(usuario, req.params.id);
  if (!conversacion) throw noEncontrada();
  res.json({ ...conversaciones.paraLaWeb(conversacion), enCurso: respuestas.hay(usuario, req.params.id) });
}

// DELETE /api/conversaciones/:id (si tenia una respuesta en curso, se corta)
function eliminar(req, res) {
  const { usuario } = req.sesion;
  respuestas.cancelar(usuario, req.params.id);
  if (!conversacionModel.eliminar(usuario, req.params.id)) throw noEncontrada();
  res.json({ ok: true });
}

module.exports = { listar, crear, leer, eliminar };
