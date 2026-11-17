'use strict';
/*
 * Sesion (RNF-08): todo exige sesion, salvo el latido de los nodos, el login y la pagina de
 * login con lo que ella usa.
 */

const auth = require('../services/auth.service');
const { ErrorHttp } = require('../utils/errores');

// Lo unico de publico/ que se entrega sin sesion: la pagina de login y lo que ella usa.
const PAGINAS_SIN_SESION = new Set(['/login.html', '/estilos.css', '/favicon.svg', '/js/login.js']);

// API: sin sesion valida, 401. Con sesion, queda en req.sesion ({ usuario, nombre }).
function requiereSesion(req, res, next) {
  req.sesion = auth.sesionDe(req);
  if (!req.sesion) throw new ErrorHttp(401, 'sin_sesion', 'La sesión venció. Inicie sesión de nuevo.');
  next();
}

// Paginas: sin sesion se va al login; con sesion, el login lleva al chat.
function paginas(req, res, next) {
  const sesion = auth.sesionDe(req);
  if (sesion && req.path === '/login.html') return res.redirect(302, '/');
  if (!sesion && !PAGINAS_SIN_SESION.has(req.path)) return res.redirect(302, '/login.html');
  next();
}

module.exports = { requiereSesion, paginas };
