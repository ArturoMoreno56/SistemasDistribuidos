'use strict';
/*
 * Un pedido que cambia datos tiene que venir de la propia web del balanceador: si el navegador
 * manda "Origin", tiene que ser este mismo sitio. Los agentes y las pruebas no mandan "Origin".
 */

const { ErrorHttp } = require('../utils/errores');

function mismoOrigen(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const origen = req.headers.origin;
  if (!origen) return next();
  let host = null;
  try { host = new URL(origen).host; } catch { /* Origin mal formado */ }
  if (host !== req.headers.host) throw new ErrorHttp(403, 'origen_no_permitido', 'El pedido no viene de la web de Alan.');
  next();
}

module.exports = { mismoOrigen };
