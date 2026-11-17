'use strict';
/*
 * Reglas de las conversaciones (RF-05 a RF-10): el titulo sale del primer mensaje, el
 * documento adjunto se valida y se normaliza, y al navegador no se le manda el texto del
 * documento. El acceso a la base esta en models/conversacion.model.js.
 */

const cfg = require('../config');
const { ErrorHttp } = require('../utils/errores');

function tituloDesde(texto) {
  const limpio = texto.replace(/\s+/g, ' ').trim();
  return limpio.length > 60 ? `${limpio.slice(0, 57).trimEnd()}...` : limpio;
}

/*
 * Documento adjunto a un mensaje: { nombre, texto }. El navegador ya saco el texto del archivo
 * (PDF, Word, texto o codigo); al balanceador solo llega texto. Devuelve { nombre, caracteres, texto },
 * o null si el mensaje no trae documento. Lanza ErrorHttp 400 si no sirve.
 */
function leerAdjunto(adjunto) {
  if (adjunto === undefined || adjunto === null) return null;
  const invalido = () => new ErrorHttp(400, 'adjunto_invalido', 'No se pudo leer el documento adjunto. Vuelva a adjuntarlo.');
  if (typeof adjunto !== 'object' || typeof adjunto.nombre !== 'string' || typeof adjunto.texto !== 'string') throw invalido();
  // Sin caracteres de control en el nombre; en el texto, saltos de linea normalizados y sin
  // espacios al final de cada linea ni mas de una linea en blanco seguida.
  const nombre = adjunto.nombre.replace(/\p{Cc}/gu, '').trim().slice(0, 120);
  const texto = adjunto.texto.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!nombre) throw invalido();
  if (!texto) throw new ErrorHttp(400, 'adjunto_vacio', 'El documento no tiene texto que se pueda leer. Si es un escaneo o una imagen, no se puede usar.');
  if (texto.length > cfg.maxCaracteresAdjunto) {
    throw new ErrorHttp(400, 'adjunto_grande', `El documento tiene ${texto.length} caracteres y el límite es ${cfg.maxCaracteresAdjunto} (unas 9 páginas). Adjunte una parte más corta.`);
  }
  return { nombre, caracteres: texto.length, texto };
}

// Agrega el mensaje del usuario. El primero le da el titulo a la conversacion (si solo trae un
// documento, el nombre del documento). "adjunto" ({ nombre, caracteres, texto }) va en "datos".
function agregarMensajeUsuario(conversacion, texto, adjunto) {
  if (!conversacion.mensajes.some((m) => m.rol === 'usuario')) conversacion.titulo = tituloDesde(texto || (adjunto ? adjunto.nombre : ''));
  const mensaje = { rol: 'usuario', texto, fecha: new Date().toISOString() };
  if (adjunto) mensaje.adjunto = adjunto;
  conversacion.mensajes.push(mensaje);
}

// Para el navegador: del documento adjunto basta el nombre y el largo, no hace falta el texto.
function paraLaWeb(conversacion) {
  return {
    ...conversacion,
    mensajes: conversacion.mensajes.map((m) => (m.adjunto
      ? { ...m, adjunto: { nombre: m.adjunto.nombre, caracteres: m.adjunto.caracteres } } : m)),
  };
}

module.exports = { tituloDesde, leerAdjunto, agregarMensajeUsuario, paraLaWeb };
