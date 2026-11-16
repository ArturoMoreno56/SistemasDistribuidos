'use strict';
/*
 * Conversaciones de cada usuario (RF-03, RF-07, RF-08, RF-09).
 *
 * Un archivo por conversacion: datos/conversaciones/<usuario>/<id>.json
 * Cada usuario solo puede leer su propia carpeta: el id nunca alcanza para abrir la
 * conversacion de otro, porque la ruta siempre empieza por el usuario de la sesion.
 *
 * Los nodos no guardan nada: en cada consulta el balanceador envia el historial.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const almacen = require('./almacen');

const ID_VALIDO = /^[a-f0-9]{16}$/;
const TITULO_SIN_MENSAJES = 'Conversación nueva';

function carpeta(usuario) { return path.join(cfg.dirDatos, 'conversaciones', usuario); }
function rutaDe(usuario, id) { return path.join(carpeta(usuario), `${id}.json`); }

function tituloDesde(texto) {
  const limpio = texto.replace(/\s+/g, ' ').trim();
  return limpio.length > 60 ? `${limpio.slice(0, 57).trimEnd()}...` : limpio;
}

function resumen(c) {
  return { id: c.id, titulo: c.titulo, creada: c.creada, actualizada: c.actualizada, mensajes: c.mensajes.length };
}

function leer(usuario, id) {
  if (!ID_VALIDO.test(id)) return null;
  return almacen.leerJson(rutaDe(usuario, id), null);
}

// Lista las conversaciones del usuario, la mas reciente primero.
function listar(usuario) {
  let archivos;
  try {
    archivos = fs.readdirSync(carpeta(usuario));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const lista = [];
  for (const archivo of archivos) {
    if (!archivo.endsWith('.json')) continue;
    try {
      const c = leer(usuario, archivo.slice(0, -5));
      if (c) lista.push(resumen(c));
    } catch { /* un archivo danado no tiene que tapar a los demas */ }
  }
  return lista.sort((a, b) => (a.actualizada < b.actualizada ? 1 : -1));
}

function guardar(usuario, conversacion) {
  conversacion.actualizada = new Date().toISOString();
  almacen.escribirJson(rutaDe(usuario, conversacion.id), conversacion);
  return conversacion;
}

function crear(usuario, datos = {}) {
  const ahora = new Date().toISOString();
  const conversacion = {
    id: crypto.randomBytes(8).toString('hex'),
    titulo: datos.titulo || TITULO_SIN_MENSAJES,
    creada: datos.creada || ahora,
    actualizada: ahora,
    mensajes: datos.mensajes || [],
  };
  almacen.escribirJson(rutaDe(usuario, conversacion.id), conversacion);
  return conversacion;
}

function eliminar(usuario, id) {
  if (!ID_VALIDO.test(id)) return false;
  try {
    fs.unlinkSync(rutaDe(usuario, id));
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

// Agrega el mensaje del usuario. El primero le da el titulo a la conversacion.
function agregarMensajeUsuario(conversacion, texto) {
  if (!conversacion.mensajes.some((m) => m.rol === 'usuario')) conversacion.titulo = tituloDesde(texto);
  conversacion.mensajes.push({ rol: 'usuario', texto, fecha: new Date().toISOString() });
}

module.exports = { leer, listar, guardar, crear, eliminar, agregarMensajeUsuario, resumen };
