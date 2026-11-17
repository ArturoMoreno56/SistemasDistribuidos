'use strict';
/*
 * Paginas de la web (carpeta publico/): login, chat, monitoreo y consumo.
 * Solo GET; nada fuera de publico/; las paginas con la politica de contenido (sin scripts ni
 * estilos en linea) y sin guardar en cache, para que cada actualizacion se vea enseguida.
 */

const path = require('path');
const express = require('express');
const cfg = require('../config');
const { CSP } = require('./seguridad');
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

const archivos = express.static(cfg.dirPublico, {
  index: 'index.html',
  redirect: false,
  dotfiles: 'ignore',
  cacheControl: false,
  setHeaders(res, archivo) {
    res.set('Cache-Control', 'no-cache');
    if (path.extname(archivo).toLowerCase() === '.html') res.set('Content-Security-Policy', CSP);
  },
});

module.exports = { soloLectura, sinSalirDePublico, archivos };
