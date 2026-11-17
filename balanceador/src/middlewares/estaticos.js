'use strict';
/*
 * Archivos de la web (carpeta publico/): estilos, scripts, iconos y bibliotecas.
 * Las paginas no se entregan desde aca sino por sus rutas (routes/paginas.routes.js), asi
 * en la barra de direcciones no aparece ".html".
 * Solo GET; nada fuera de publico/; sin guardar en cache, para que cada actualizacion se vea
 * enseguida (el navegador igual revalida con ETag y no baja de nuevo lo que no cambio).
 */

const express = require('express');
const cfg = require('../config');
const { ErrorHttp } = require('../utils/errores');
const { paginaNoEncontrada } = require('./errores');

function soloLectura(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new ErrorHttp(405, 'metodo_no_permitido', 'Método no permitido.');
  next();
}

// Nada de "..", barras invertidas ni caracteres nulos: no se puede salir de publico/.
function sinSalirDePublico(req, res, next) {
  let ruta;
  try { ruta = decodeURIComponent(req.path); } catch { return paginaNoEncontrada(req, res); }
  if (ruta.includes('..') || ruta.includes('\\') || ruta.includes('\0')) return paginaNoEncontrada(req, res);
  next();
}

// Un .html que no es una pagina conocida (las conocidas ya se redirigieron) no existe.
function sinHtmlSuelto(req, res, next) {
  if (req.path.toLowerCase().endsWith('.html')) return paginaNoEncontrada(req, res);
  next();
}

const archivos = express.static(cfg.dirPublico, {
  index: false,
  redirect: false,
  dotfiles: 'ignore',
  cacheControl: false,
  setHeaders(res) { res.set('Cache-Control', 'no-cache'); },
});

module.exports = { soloLectura, sinSalirDePublico, sinHtmlSuelto, archivos };
