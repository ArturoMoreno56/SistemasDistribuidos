'use strict';
/*
 * Rutas de las paginas (sin ".html"):
 *
 *   GET /          chat (RF-05 a RF-10)
 *   GET /login     inicio de sesion (RF-01)
 *   GET /nodos     monitoreo de nodos (RF-28 a RF-30)
 *   GET /consumo   consumo por usuario y por nodo (RF-31 a RF-34)
 *   GET /carga     prueba de carga de los nodos (desde Nodos)
 *   GET /perfil    nombre, tema, instrucciones para Alan y cambio de clave
 *
 * Las direcciones viejas con ".html" (enlaces y favoritos guardados) redirigen a las nuevas.
 * El control de sesion (sin sesion -> /login) se aplica antes, en middlewares/sesion.js.
 */

const { Router } = require('express');
const paginas = require('../controllers/paginas.controller');

// Direcciones viejas -> nuevas
const VIEJAS = { '/index.html': '/', '/login.html': '/login', '/nodos.html': '/nodos', '/consumo.html': '/consumo' };

function redirigirViejas(req, res, next) {
  const nueva = VIEJAS[req.path];
  if (!nueva) return next();
  const consulta = req.originalUrl.slice(req.path.length); // conserva "?..." si habia
  res.redirect(301, nueva + consulta);
}

const router = Router();

router.get('/', paginas.chat);
router.get('/login', paginas.login);
router.get('/nodos', paginas.nodos);
router.get('/consumo', paginas.consumo);
router.get('/perfil', paginas.perfil);
router.get('/carga', paginas.carga);

module.exports = { router, redirigirViejas };
