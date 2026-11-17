'use strict';
/*
 * Cabeceras de seguridad de todas las respuestas, y politica de contenido de las paginas.
 */

// Sin scripts ni estilos en linea. El unico origen externo es el CDN de Chart.js.
const CSP = "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self'; img-src 'self' data:; "
  + "connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function cabeceras(req, res, next) {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
  next();
}

// Las respuestas de la API cambian en cada pedido: el navegador no las guarda.
function sinCache(req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

module.exports = { CSP, cabeceras, sinCache };
