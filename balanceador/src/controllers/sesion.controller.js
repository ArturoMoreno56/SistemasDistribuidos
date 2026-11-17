'use strict';
/*
 * Login, cierre de sesion y datos de la sesion (RF-01, RF-04).
 */

const cfg = require('../config');
const auth = require('../services/auth.service');
const { ErrorHttp } = require('../utils/errores');
const { log } = require('../utils/log');

// Freno simple a quien prueba contrasenas: 10 intentos fallidos por equipo cada 5 minutos.
const MAX_FALLIDOS = 10;
const VENTANA_FALLIDOS_MS = 5 * 60 * 1000;
const fallidos = new Map(); // IP -> { cantidad, desde }

function demasiadosFallidos(ip) {
  const f = fallidos.get(ip);
  if (!f) return false;
  if (Date.now() - f.desde > VENTANA_FALLIDOS_MS) { fallidos.delete(ip); return false; }
  return f.cantidad >= MAX_FALLIDOS;
}

function anotarFallido(ip) {
  const f = fallidos.get(ip);
  if (f) f.cantidad++; else fallidos.set(ip, { cantidad: 1, desde: Date.now() });
}

// POST /api/login  { usuario, clave } -> cookie de sesion
async function login(req, res) {
  const ip = req.ip;
  if (demasiadosFallidos(ip)) {
    throw new ErrorHttp(429, 'demasiados_intentos', 'Hubo demasiados intentos fallidos. Espere unos minutos y vuelva a intentar.');
  }
  const cuerpo = req.body || {};
  const usuario = await auth.verificarClave(cuerpo.usuario, cuerpo.clave);
  if (!usuario) {
    anotarFallido(ip);
    throw new ErrorHttp(401, 'credenciales', 'El usuario o la contraseña no coinciden. Revise los datos y vuelva a intentar.');
  }
  fallidos.delete(ip);
  log(`Sesion iniciada: ${usuario.usuario}`);
  res.set('Set-Cookie', auth.cookieDeSesion(usuario)).json({ usuario: usuario.usuario, nombre: usuario.nombre });
}

// POST /api/logout
function logout(req, res) {
  res.set('Set-Cookie', auth.cookieDeCierre()).json({ ok: true });
}

// GET /api/sesion -> quien esta conectado y los limites que la web tiene que respetar
function sesion(req, res) {
  res.json({
    usuario: req.sesion.usuario,
    nombre: req.sesion.nombre,
    asistente: cfg.alan.nombre,
    limites: { maxCaracteresMensaje: cfg.maxCaracteresMensaje, maxCaracteresAdjunto: cfg.maxCaracteresAdjunto },
  });
}

module.exports = { login, logout, sesion };
