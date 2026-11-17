'use strict';
/*
 * Aplicacion Express del balanceador: arma la cadena de middlewares y rutas.
 *
 *   /api/...   la API (routes/index.js), siempre JSON salvo la respuesta de Alan (SSE)
 *   el resto   las paginas de publico/ (login, chat, monitoreo y consumo), con sesion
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
const seguridad = require('./middlewares/seguridad');
const sesion = require('./middlewares/sesion');
const estaticos = require('./middlewares/estaticos');
const errores = require('./middlewares/errores');
const api = require('./routes');

function crearApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);            // la API no se guarda en cache (los archivos tienen la suya)
  app.set('trust proxy', 'loopback'); // detras de Caddy, req.ip es el del navegador

  app.use(seguridad.cabeceras);
  app.use('/api', api);

  // Paginas
  app.use(estaticos.soloLectura);
  app.use(estaticos.sinSalirDePublico);
  app.use(sesion.paginas);
  app.use(estaticos.archivos);
  app.use(errores.paginaNoEncontrada);

  app.use(errores.manejador);
  return app;
}

module.exports = { crearApp };
