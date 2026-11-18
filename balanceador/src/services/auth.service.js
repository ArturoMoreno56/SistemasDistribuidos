'use strict';
/*
 * Usuarios y sesiones (RF-01, RF-04, RNF-07, RNF-08). Solo modulos nativos.
 *
 *   Contrasenas: crypto.scrypt con una sal propia por usuario, en la tabla "usuarios".
 *                Nunca se guarda la contrasena.
 *   Sesion:      cookie firmada con HMAC-SHA256. El balanceador no guarda sesiones: la cookie
 *                lleva el usuario y el vencimiento, y la firma impide alterarla. La clave de
 *                firma se genera sola la primera vez y queda en la tabla "ajustes".
 *
 * Los datos se leen y escriben con los modelos (models/usuario.model.js, models/ajustes.model.js).
 */

const crypto = require('crypto');
const cfg = require('../config');
const usuarioModel = require('../models/usuario.model');
const ajustesModel = require('../models/ajustes.model');

const COOKIE = 'alan_sesion';
const USUARIO_VALIDO = /^[a-z0-9_-]{1,32}$/;

let usuarios = null; // copia en memoria de la tabla (son pocos y se leen en cada pedido)
let secreto = null;

function cargarUsuarios() {
  usuarios = usuarioModel.listar();
  return usuarios;
}

function listarUsuarios() { return usuarios || cargarUsuarios(); }

function buscarUsuario(nombreUsuario) {
  return listarUsuarios().find((u) => u.usuario === nombreUsuario) || null;
}

function derivar(clave, salHex) {
  return new Promise((resolver, rechazar) => {
    crypto.scrypt(clave, Buffer.from(salHex, 'hex'), 64, (e, clavederivada) => (e ? rechazar(e) : resolver(clavederivada)));
  });
}

async function crearRegistroUsuario({ usuario, nombre, clave }) {
  if (!USUARIO_VALIDO.test(usuario)) throw new Error(`Nombre de usuario no valido: "${usuario}" (solo minusculas, numeros, guion y guion bajo)`);
  const sal = crypto.randomBytes(16).toString('hex');
  return { usuario, nombre, sal, hash: (await derivar(clave, sal)).toString('hex') };
}

// Agrega un usuario ya con su hash (de crearRegistroUsuario). Si ya existia no lo cambia.
// Devuelve true si lo agrego.
function agregarUsuario(registro) {
  const agregado = usuarioModel.insertar(registro);
  cargarUsuarios();
  return agregado;
}

// Cambia la contrasena: sal nueva y hash scrypt. Las sesiones abiertas siguen (la cookie no
// depende de la clave).
async function cambiarClave(nombreUsuario, clave) {
  const sal = crypto.randomBytes(16).toString('hex');
  const hash = (await derivar(clave, sal)).toString('hex');
  usuarioModel.cambiarClave(nombreUsuario, sal, hash);
  cargarUsuarios();
}

// Borra todos los usuarios con sus conversaciones (ON DELETE CASCADE). El registro de
// consultas se conserva. Solo lo usa la semilla con --reiniciar.
function borrarUsuarios() {
  usuarioModel.borrarTodos();
  cargarUsuarios();
}

// Devuelve el usuario si la contrasena coincide, o null. Tarda lo mismo exista o no el
// usuario, para no revelar cuales existen.
const SAL_FALSA = crypto.randomBytes(16).toString('hex');
async function verificarClave(nombreUsuario, clave) {
  const usuario = buscarUsuario(String(nombreUsuario || '').trim().toLowerCase());
  const calculado = await derivar(String(clave || ''), usuario ? usuario.sal : SAL_FALSA);
  if (!usuario) return null;
  const guardado = Buffer.from(usuario.hash, 'hex');
  return guardado.length === calculado.length && crypto.timingSafeEqual(guardado, calculado) ? usuario : null;
}

function claveDeFirma() {
  if (secreto) return secreto;
  // La primera vez se crea; si ya estaba, se conserva (las sesiones abiertas siguen valiendo).
  return (secreto = ajustesModel.leerOCrear('secretoSesion', crypto.randomBytes(32).toString('hex')));
}

function firmar(texto) {
  return crypto.createHmac('sha256', claveDeFirma()).update(texto).digest('base64url');
}

// Valor de la cabecera Set-Cookie para iniciar sesion.
function cookieDeSesion(usuario) {
  const segundos = Math.round(cfg.sesionHoras * 3600);
  const datos = Buffer.from(JSON.stringify({ u: usuario.usuario, exp: Date.now() + segundos * 1000 })).toString('base64url');
  return `${COOKIE}=${datos}.${firmar(datos)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${segundos}`;
}

function cookieDeCierre() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

// Devuelve { usuario, nombre } si el pedido trae una sesion valida, o null.
function sesionDe(req) {
  const cabecera = req.headers.cookie;
  if (!cabecera) return null;
  const par = cabecera.split(';').map((c) => c.trim()).find((c) => c.startsWith(COOKIE + '='));
  if (!par) return null;
  const [datos, firma] = par.slice(COOKIE.length + 1).split('.');
  if (!datos || !firma) return null;
  const esperada = Buffer.from(firmar(datos));
  const recibida = Buffer.from(firma);
  if (esperada.length !== recibida.length || !crypto.timingSafeEqual(esperada, recibida)) return null;
  let contenido;
  try { contenido = JSON.parse(Buffer.from(datos, 'base64url').toString('utf8')); } catch { return null; }
  if (!contenido || typeof contenido.exp !== 'number' || contenido.exp < Date.now()) return null;
  const usuario = buscarUsuario(contenido.u);
  return usuario ? { usuario: usuario.usuario, nombre: usuario.nombre } : null;
}

module.exports = {
  cambiarClave,
  listarUsuarios, cargarUsuarios, agregarUsuario, borrarUsuarios, crearRegistroUsuario, verificarClave,
  cookieDeSesion, cookieDeCierre, sesionDe,
};
