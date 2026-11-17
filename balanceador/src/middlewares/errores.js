'use strict';
/*
 * Errores: rutas que no existen y el manejador final, que convierte cualquier error en una
 * respuesta { error, mensaje }. "error" es el codigo para el programa; "mensaje" lo ve el usuario.
 */

const { ErrorHttp } = require('../utils/errores');
const { log } = require('../utils/log');

function apiNoEncontrada(req, res, next) {
  next(new ErrorHttp(404, 'no_encontrado', 'No existe esa ruta.'));
}

function paginaNoEncontrada(req, res) {
  res.status(404).type('text/plain; charset=utf-8').set('Cache-Control', 'no-store').send('No existe esa página.');
}

// Errores de Express al leer el cuerpo (express.json) -> los mismos codigos de siempre.
function desdeExpress(e) {
  if (e.type === 'entity.too.large') return new ErrorHttp(413, 'pedido_grande', 'El pedido es demasiado grande.');
  if (e.type === 'entity.parse.failed' || e.type === 'encoding.unsupported' || e.type === 'charset.unsupported') {
    return new ErrorHttp(400, 'pedido_invalido', 'El cuerpo del pedido no es JSON válido.');
  }
  return null;
}

// eslint-disable-next-line no-unused-vars
function manejador(e, req, res, next) {
  const error = e instanceof ErrorHttp ? e : desdeExpress(e);
  if (!error) log(`ERROR interno en ${req.method} ${req.originalUrl}: ${e.stack || e.message}`);
  // Si la respuesta ya empezo (por ejemplo, una respuesta de Alan en streaming), solo se cierra.
  if (res.headersSent) { res.end(); return; }
  res.set('Cache-Control', 'no-store');
  if (error) res.status(error.estadoHttp).set(error.cabeceras).json({ error: error.codigo, mensaje: error.message });
  else res.status(500).json({ error: 'error_interno', mensaje: 'El balanceador tuvo un error interno. Reintente en unos segundos.' });
}

module.exports = { apiNoEncontrada, paginaNoEncontrada, manejador };
