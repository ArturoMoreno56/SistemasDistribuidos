'use strict';
/*
 * Modelo de las tablas "conversaciones" y "mensajes" (RF-03, RF-07, RF-08, RF-09).
 * Solo acceso a datos; las reglas (titulo, documento adjunto, que ve el navegador) estan en
 * services/conversaciones.service.js.
 *
 *   conversaciones (id, usuario, titulo, creada, actualizada)
 *   mensajes       (conversacion, orden, rol, texto, fecha, datos)
 *
 * Toda lectura y escritura filtra por el usuario de la sesion: el id solo nunca alcanza
 * para abrir, cambiar o borrar la conversacion de otro.
 *
 * Los nodos no guardan nada: en cada consulta el balanceador envia el historial.
 */

const crypto = require('crypto');
const { sql, transaccion } = require('../db/conexion');

const ID_VALIDO = /^[a-f0-9]{16}$/;
const TITULO_SIN_MENSAJES = 'Conversación nueva';
const CAMPOS_PROPIOS = new Set(['rol', 'texto', 'fecha']);

function resumen(c) {
  return { id: c.id, titulo: c.titulo, creada: c.creada, actualizada: c.actualizada, mensajes: c.mensajes.length };
}

// Fila de la tabla -> mensaje como lo usa la API ({ rol, texto, fecha, ...datos })
function mensajeDesde(fila) {
  let datos = {};
  if (fila.datos) { try { datos = JSON.parse(fila.datos); } catch { /* datos danados: se ignoran */ } }
  return { rol: fila.rol, texto: fila.texto, fecha: fila.fecha, ...datos };
}

// Lo que no tiene columna propia va en "datos" como JSON (null si no hay nada).
function datosDe(mensaje) {
  const datos = {};
  for (const [clave, v] of Object.entries(mensaje)) if (!CAMPOS_PROPIOS.has(clave) && v !== undefined) datos[clave] = v;
  return Object.keys(datos).length > 0 ? JSON.stringify(datos) : null;
}

function leer(usuario, id) {
  if (!ID_VALIDO.test(id)) return null;
  const fila = sql('SELECT id, titulo, creada, actualizada FROM conversaciones WHERE id = ? AND usuario = ?').get(id, usuario);
  if (!fila) return null;
  const mensajes = sql('SELECT rol, texto, fecha, datos FROM mensajes WHERE conversacion = ? ORDER BY orden').all(id);
  return { id: fila.id, titulo: fila.titulo, creada: fila.creada, actualizada: fila.actualizada, mensajes: mensajes.map(mensajeDesde) };
}

// Lista las conversaciones del usuario, la mas reciente primero.
function listar(usuario) {
  return sql(`
    SELECT c.id, c.titulo, c.creada, c.actualizada,
           (SELECT COUNT(*) FROM mensajes m WHERE m.conversacion = c.id) AS mensajes
    FROM conversaciones c WHERE c.usuario = ? ORDER BY c.actualizada DESC`).all(usuario)
    .map((f) => ({ id: f.id, titulo: f.titulo, creada: f.creada, actualizada: f.actualizada, mensajes: f.mensajes }));
}

/*
 * Busca en las conversaciones del usuario: titulo o texto de algun mensaje (sin distinguir
 * mayusculas; los acentos si cuentan). Devuelve [{ id, fragmento }] (fragmento: el texto del
 * primer mensaje que coincide, o null si coincidio el titulo), la mas reciente primero.
 */
function buscar(usuario, consulta) {
  // "!" escapa los comodines de LIKE (% y _) que escriba el usuario
  const patron = `%${consulta.replace(/[!%_]/g, (c) => `!${c}`)}%`;
  return sql(`
    SELECT c.id,
           (SELECT m.texto FROM mensajes m WHERE m.conversacion = c.id AND m.texto LIKE ? ESCAPE '!' ORDER BY m.orden LIMIT 1) AS fragmento
    FROM conversaciones c
    WHERE c.usuario = ? AND (c.titulo LIKE ? ESCAPE '!'
      OR EXISTS (SELECT 1 FROM mensajes m WHERE m.conversacion = c.id AND m.texto LIKE ? ESCAPE '!'))
    ORDER BY c.actualizada DESC LIMIT 100`).all(patron, usuario, patron, patron)
    .map((f) => ({ id: f.id, fragmento: f.fragmento }));
}

function escribirMensajes(id, mensajes) {
  const escribir = sql(`
    INSERT INTO mensajes (conversacion, orden, rol, texto, fecha, datos) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (conversacion, orden) DO UPDATE SET rol = excluded.rol, texto = excluded.texto,
      fecha = excluded.fecha, datos = excluded.datos`);
  mensajes.forEach((m, orden) => escribir.run(id, orden, m.rol, String(m.texto ?? ''), m.fecha, datosDe(m)));
  // Los que sobran (por ejemplo, una respuesta incompleta que se descarto al reintentar)
  sql('DELETE FROM mensajes WHERE conversacion = ? AND orden >= ?').run(id, mensajes.length);
}

// Guarda la conversacion completa. Si ya no existe (la eliminaron mientras tanto) no hace nada
// y devuelve null.
function guardar(usuario, conversacion) {
  const actualizada = new Date().toISOString();
  return transaccion(() => {
    const cambio = sql('UPDATE conversaciones SET titulo = ?, actualizada = ? WHERE id = ? AND usuario = ?')
      .run(conversacion.titulo, actualizada, conversacion.id, usuario);
    if (cambio.changes === 0) return null;
    escribirMensajes(conversacion.id, conversacion.mensajes);
    conversacion.actualizada = actualizada;
    return conversacion;
  });
}

function crear(usuario, datos = {}) {
  const ahora = new Date().toISOString();
  const conversacion = {
    id: datos.id && ID_VALIDO.test(datos.id) ? datos.id : crypto.randomBytes(8).toString('hex'),
    titulo: datos.titulo || TITULO_SIN_MENSAJES,
    creada: datos.creada || ahora,
    actualizada: datos.actualizada || ahora,
    mensajes: datos.mensajes || [],
  };
  transaccion(() => {
    sql('INSERT INTO conversaciones (id, usuario, titulo, creada, actualizada) VALUES (?, ?, ?, ?, ?)')
      .run(conversacion.id, usuario, conversacion.titulo, conversacion.creada, conversacion.actualizada);
    escribirMensajes(conversacion.id, conversacion.mensajes);
  });
  return conversacion;
}

function eliminar(usuario, id) {
  if (!ID_VALIDO.test(id)) return false;
  // Los mensajes se borran solos (ON DELETE CASCADE).
  return sql('DELETE FROM conversaciones WHERE id = ? AND usuario = ?').run(id, usuario).changes > 0;
}

module.exports = { TITULO_SIN_MENSAJES, leer, listar, guardar, crear, eliminar, resumen, buscar };
