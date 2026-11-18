'use strict';
/*
 * Aplicacion Express del balanceador: arma la cadena de middlewares y rutas.
 *
 *   /api/...                          la API (routes/index.js), JSON salvo la respuesta de Alan (SSE)
 *   /, /login, /nodos, /consumo       las paginas (routes/paginas.routes.js), con sesion salvo /login
 *   /css/..., /js/..., /vendor/   los archivos de publico/, con sesion salvo lo que usa /login
 *
 * Capas:
 *   routes/       que URL va a que controlador
 *   controllers/  leen el pedido, llaman a los servicios y arman la respuesta
 *   services/     la logica: balanceo, inferencia, nodos, sesiones, Alan, consumo
 *   models/       acceso a la base SQLite (una por tabla)
 *   db/           la conexion y las migraciones
 *   middlewares/  sesion, origen, cabeceras, JSON, archivos y errores
 */

const express = require('express');
const { version: VERSION } = require('../package.json');
const seguridad = require('./middlewares/seguridad');
const sesion = require('./middlewares/sesion');
const estaticos = require('./middlewares/estaticos');
const errores = require('./middlewares/errores');
const api = require('./routes');
const paginas = require('./routes/paginas.routes');

function crearApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);            // la API no se guarda en cache (los archivos tienen la suya)
  app.set('trust proxy', 'loopback'); // detras de Caddy, req.ip es el del navegador

  app.use(seguridad.cabeceras);
  // Version del balanceador en cada respuesta de la API: la pagina avisa si cambio (publico/js/comun/comun.js)
  app.use('/api', (req, res, next) => { res.set('X-Alan-Version', VERSION); next(); });
  app.use('/api', api);

  // Web: paginas por ruta (/, /login, /nodos, /consumo) y archivos de publico/
  app.use(estaticos.soloLectura);
  app.use(estaticos.sinSalirDePublico);
  app.use(paginas.redirigirViejas);   // /nodos.html -> /nodos, etc.
  app.use(sesion.paginas);            // sin sesion -> /login
  app.use(paginas.router);
  app.use(estaticos.sinHtmlSuelto);
  app.use(estaticos.archivos);
  app.use(errores.paginaNoEncontrada);

  app.use(errores.manejador);
  return app;
}

module.exports = { crearApp };
