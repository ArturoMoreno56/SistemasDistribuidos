'use strict';
/*
 * Respuestas de Alan que se estan generando ahora, una por conversacion como mucho.
 * Sirve para rechazar un segundo mensaje mientras hay uno en curso (409), para avisar a la web
 * que la conversacion esta respondiendo, y para cortar la respuesta si se elimina la conversacion.
 */

const enCurso = new Map(); // "usuario/id" -> AbortController de la respuesta

const clave = (usuario, id) => `${usuario}/${id}`;

function hay(usuario, id) { return enCurso.has(clave(usuario, id)); }

// Registra la respuesta y devuelve su AbortController.
function empezar(usuario, id) {
  const control = new AbortController();
  enCurso.set(clave(usuario, id), control);
  return control;
}

function terminar(usuario, id) { enCurso.delete(clave(usuario, id)); }

function cancelar(usuario, id) {
  const control = enCurso.get(clave(usuario, id));
  if (control) control.abort();
}

module.exports = { hay, empezar, terminar, cancelar };
