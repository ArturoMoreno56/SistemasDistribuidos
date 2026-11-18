'use strict';
/*
 * Paginas de la web. Cada una tiene su ruta sin ".html" (/, /login, /nodos, /consumo) y se
 * entrega con la politica de contenido (sin scripts ni estilos en linea) y sin guardar en
 * cache, para que cada actualizacion se vea enseguida.
 */

const path = require('path');
const cfg = require('../config');
const { CSP } = require('../middlewares/seguridad');

// Devuelve el controlador que entrega publico/vistas/<archivo>
function pagina(archivo) {
  const ruta = path.join(cfg.dirPublico, 'vistas', archivo);
  return (req, res, next) => {
    res.set({ 'Content-Security-Policy': CSP, 'Cache-Control': 'no-cache' });
    res.sendFile(ruta, (e) => { if (e) next(e); });
  };
}

module.exports = {
  chat: pagina('index.html'),
  login: pagina('login.html'),
  nodos: pagina('nodos.html'),
  consumo: pagina('consumo.html'),
  perfil: pagina('perfil.html'),
  carga: pagina('carga.html'),
};
