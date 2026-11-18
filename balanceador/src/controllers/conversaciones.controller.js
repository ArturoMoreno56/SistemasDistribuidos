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

// GET /api/conversaciones/buscar?q=texto -> { resultados: [{ id, fragmento }] }
// fragmento: un trozo del mensaje que coincide, alrededor de lo buscado.
function buscar(req, res) {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  if (q.length < 2) { res.json({ resultados: [] }); return; }
  const resultados = conversacionModel.buscar(req.sesion.usuario, q).map((r) => {
    if (!r.fragmento) return r;
    const texto = r.fragmento.replace(/\s+/g, ' ');
    const i = texto.toLowerCase().indexOf(q.toLowerCase());
    const desde = Math.max(0, i - 40);
    const trozo = texto.slice(desde, desde + 120);
    return { id: r.id, fragmento: `${desde > 0 ? '…' : ''}${trozo}${desde + 120 < texto.length ? '…' : ''}` };
  });
  res.json({ resultados });
}

// GET /api/conversaciones/:id/adjuntos/:orden -> { nombre, texto } del documento que mando el
// usuario en ese mensaje (orden = posicion del mensaje). La conversacion no manda el texto.
function adjunto(req, res) {
  const conversacion = conversacionModel.leer(req.sesion.usuario, req.params.id);
  if (!conversacion) throw noEncontrada();
  const mensaje = conversacion.mensajes[Number(req.params.orden)];
  if (!/^\d+$/.test(req.params.orden) || !mensaje || !mensaje.adjunto || typeof mensaje.adjunto.texto !== 'string') {
    throw new ErrorHttp(404, 'sin_adjunto', 'Ese documento ya no está en la conversación.');
  }
  res.json({ nombre: mensaje.adjunto.nombre, texto: mensaje.adjunto.texto });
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

module.exports = { listar, buscar, crear, leer, adjunto, eliminar };
