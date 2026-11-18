'use strict';
/*
 * POST /api/conversaciones/:id/mensajes  { texto, adjunto?, modelo? } o { reintentar: true, modelo? }
 * "modelo" es el id de un modelo de cluster.json ("rapido", "avanzado"); sin el, el primero.
 * (RF-05, RF-06, RF-07, RF-25, RF-26)
 *
 * Recibe un mensaje del usuario y responde con la respuesta de Alan por SSE:
 *   { tipo: "inicio", nodo, numero, gpu }
 *   { tipo: "texto", texto }                       uno por token
 *   { tipo: "fin", nodo, numero, gpu, tokensEntrada, tokensSalida, tokensPorSegundo, msPrimerToken, msTotal, intentos, ... }
 *   { tipo: "error", codigo, mensaje }             el nodo fallo a mitad de la respuesta
 *
 * La respuesta HTTP empieza recien con el primer token: hasta ahi, un fallo se reintenta en
 * otro nodo o se informa con un codigo de error normal (503, 502, 400).
 *
 * El mensaje del usuario se guarda apenas llega. Si no se obtiene respuesta, queda pendiente
 * y se puede pedir de nuevo con { reintentar: true }.
 */

const cfg = require('../config');
const conversacionModel = require('../models/conversacion.model');
const conversaciones = require('../services/conversaciones.service');
const respuestas = require('../services/respuestas.service');
const consultas = require('../services/consultas.service');
const alan = require('../services/alan.service');
const usuarioModel = require('../models/usuario.model');
const { atender } = require('../services/inferencia.service');
const { ErrorHttp } = require('../utils/errores');
const { log } = require('../utils/log');

// Agrega a la conversacion el mensaje nuevo, o prepara el reintento de la ultima consulta.
function prepararConsulta(sesion, conversacion, cuerpo, instrucciones) {
  if (cuerpo.reintentar === true) {
    // Se descarta la respuesta que quedo por la mitad y se responde otra vez la ultima consulta.
    const ultimo = conversacion.mensajes[conversacion.mensajes.length - 1];
    if (ultimo && ultimo.rol === 'asistente' && ultimo.incompleta) conversacion.mensajes.pop();
    const pendiente = conversacion.mensajes[conversacion.mensajes.length - 1];
    if (!pendiente || pendiente.rol !== 'usuario') {
      throw new ErrorHttp(400, 'nada_para_reintentar', 'No hay ninguna consulta pendiente de respuesta en esta conversación.');
    }
    return;
  }
  const texto = typeof cuerpo.texto === 'string' ? cuerpo.texto.trim() : '';
  const adjunto = conversaciones.leerAdjunto(cuerpo.adjunto);
  if (!texto && !adjunto) throw new ErrorHttp(400, 'mensaje_vacio', 'Escriba un mensaje antes de enviarlo.');
  if (texto.length > cfg.maxCaracteresMensaje) {
    throw new ErrorHttp(400, 'mensaje_largo', `El mensaje supera los ${cfg.maxCaracteresMensaje} caracteres. Acórtelo y vuelva a enviarlo.`);
  }
  if (adjunto && !alan.entraEnContexto(sesion.nombre, { rol: 'usuario', texto, adjunto }, instrucciones)) {
    throw new ErrorHttp(400, 'adjunto_grande', 'El documento y el mensaje juntos superan lo que el modelo puede leer en una consulta. Acorte el mensaje o adjunte un documento más corto.');
  }
  conversaciones.agregarMensajeUsuario(conversacion, texto, adjunto);
}

// Modelo pedido por el navegador (id de cluster.json). Sin valor, el primero de la lista.
function modeloPedido(valor) {
  if (valor === undefined || valor === null || valor === '') return cfg.modelos[0];
  const modelo = cfg.modelos.find((m) => m.id === valor);
  if (!modelo) throw new ErrorHttp(400, 'modelo_invalido', 'Ese modelo no existe. Elija otro y vuelva a enviar el mensaje.');
  return modelo;
}

// Error de una consulta que no llego a empezar -> respuesta HTTP
function errorAntesDeEmpezar(codigo, modelo) {
  const reintentar = { 'Retry-After': '5' };
  if (codigo === 'ocupado') return new ErrorHttp(503, codigo, 'Todos los nodos están ocupados. Espere unos segundos y reintente.', reintentar);
  if (codigo === 'sin_nodos') {
    if (modelo && modelo !== cfg.modelos[0]) {
      return new ErrorHttp(503, codigo, `${modelo.nombre} no está disponible ahora: ningún equipo que lo atiende está encendido. Reintente más tarde o elija ${cfg.modelos[0].nombre}.`, reintentar);
    }
    return new ErrorHttp(503, codigo, 'No hay nodos disponibles en este momento. Reintente en unos segundos.', reintentar);
  }
  if (codigo === 'consulta_invalida') return new ErrorHttp(400, codigo, 'El modelo no pudo procesar la consulta. Pruebe con un mensaje más corto o en una conversación nueva.');
  return new ErrorHttp(502, codigo, 'No se pudo obtener la respuesta. Reintente en unos segundos.');
}

async function enviar(req, res) {
  const { sesion } = req;
  const { id } = req.params;
  const cuerpo = req.body || {};
  if (respuestas.hay(sesion.usuario, id)) {
    throw new ErrorHttp(409, 'en_curso', 'Esta conversación todavía tiene una respuesta en curso. Espere a que termine o deténgala.');
  }
  const modelo = modeloPedido(cuerpo.modelo);
  const conversacion = conversacionModel.leer(sesion.usuario, id);
  if (!conversacion) throw new ErrorHttp(404, 'no_encontrada', 'Esa conversación ya no existe.');
  const instrucciones = usuarioModel.leerInstrucciones(sesion.usuario);
  prepararConsulta(sesion, conversacion, cuerpo, instrucciones);
  conversacionModel.guardar(sesion.usuario, conversacion);

  const recibida = Date.now();
  const mensajes = alan.armarMensajes(sesion.nombre, conversacion.mensajes, instrucciones);
  const consulta = {
    mensajes,
    maxTokens: alan.maxTokensPara(mensajes),
    temperatura: alan.temperatura,
    modelo: modelo.id,
  };
  let respuesta = '';
  let tokensRecibidos = 0;
  const evento = (datos) => res.write(`data: ${JSON.stringify(datos)}\n\n`);
  const datosNodo = (nodo) => ({ nodo: nodo.id, numero: nodo.numero, gpu: nodo.info.gpu, modelo: modelo.id });
  // La respuesta HTTP se abre con el primer token (o al final, si no hubo ninguno).
  const abrir = (nodo) => {
    if (res.headersSent) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    evento({ tipo: 'inicio', ...datosNodo(nodo) });
  };
  // Guarda la respuesta de Alan, salvo que hayan eliminado la conversacion mientras tanto.
  const guardarRespuesta = (extra) => {
    if (!conversacionModel.leer(sesion.usuario, id)) return;
    conversacion.mensajes.push({ rol: 'asistente', texto: respuesta, fecha: new Date().toISOString(), ...extra });
    conversacionModel.guardar(sesion.usuario, conversacion);
  };
  const registrarFallo = (resultado, e) => consultas.registrar({
    usuario: sesion.usuario,
    conversacion: id,
    nodo: e && e.nodo ? e.nodo.id : null,
    numero: e && e.nodo ? e.nodo.numero : null,
    gpu: e && e.nodo ? e.nodo.info.gpu : null,
    modelo: modelo.id,
    tokensEntrada: null,
    tokensSalida: tokensRecibidos || null,
    tokensPorSegundo: null,
    msPrimerToken: null,
    msTotal: Date.now() - recibida,
    intentos: e && e.intentos ? e.intentos : 0,
    resultado,
  });
  // Si el navegador se va o el usuario detiene la respuesta, se cancela la consulta para
  // liberar el slot del nodo.
  const control = respuestas.empezar(sesion.usuario, id);
  res.on('close', () => { if (!res.writableEnded) control.abort(); });

  try {
    const r = await atender(consulta, {
      alInicio: abrir,
      alTexto: (texto) => { respuesta += texto; tokensRecibidos++; evento({ tipo: 'texto', texto }); },
    }, control.signal);
    const datos = {
      ...datosNodo(r.nodo),
      tokensEntrada: r.tokensEntrada,
      tokensSalida: r.tokensSalida,
      tokensPorSegundo: r.tokensPorSegundo,
      msPrimerToken: r.msPrimerToken,
      msTotal: r.msTotal,
      intentos: r.intentos,
      motivoFin: r.motivoFin,
    };
    guardarRespuesta(datos);
    consultas.registrar({ usuario: sesion.usuario, conversacion: id, ...datos, peso: r.peso, resultado: 'ok' });
    abrir(r.nodo);
    evento({ tipo: 'fin', ...datos, fecha: new Date().toISOString(), titulo: conversacion.titulo });
    res.end();
    log(`Consulta OK | ${sesion.usuario} | ${modelo.id} | nodo "${r.nodo.id}" | peso ${r.peso} | ${r.tokensEntrada} + ${r.tokensSalida} tokens | `
      + `primer token ${r.msPrimerToken} ms | total ${r.msTotal} ms | ${r.tokensPorSegundo} t/s`
      + (r.intentos > 1 ? ` | ${r.intentos} intentos` : '')
      + (r.reanudaciones ? ` | continuada tras ${r.reanudaciones} corte(s)` : '')
      + (r.continuaciones ? ` | ${r.continuaciones} continuacion(es) por largo maximo` : ''));
  } catch (e) {
    const incompleta = (motivo) => ({ incompleta: true, motivo, ...(e.nodo ? datosNodo(e.nodo) : {}) });
    if (e.codigo === 'cancelada') {
      if (respuesta) guardarRespuesta(incompleta('detenida'));
      registrarFallo('cancelada', e);
      log(`Consulta cancelada | ${sesion.usuario}`);
      // Si la cancelo otro pedido (eliminar la conversacion), el navegador sigue esperando
      // esta respuesta: hay que cerrarla. Si el que se fue es el navegador, ya esta cerrada.
      if (!res.destroyed) {
        if (res.headersSent) res.end();
        else res.status(409).json({ error: 'cancelada', mensaje: 'La respuesta se canceló antes de empezar.' });
      }
      return;
    }
    if (res.headersSent) {
      // Fallo a mitad de la respuesta: no se reanuda. Lo recibido queda guardado como incompleto.
      guardarRespuesta(incompleta('cortada'));
      registrarFallo('cortada', e);
      log(`Consulta CORTADA a mitad | ${sesion.usuario} | nodo "${e.nodo ? e.nodo.id : '?'}" | ${e.message}`);
      evento({ tipo: 'error', codigo: 'cortada', mensaje: 'La respuesta se cortó porque el nodo dejó de responder. Puede generarla de nuevo.' });
      res.end();
      return;
    }
    const codigo = e.codigo || (e.consultaInvalida ? 'consulta_invalida' : 'error_del_nodo');
    registrarFallo(codigo, e);
    log(`Consulta RECHAZADA | ${sesion.usuario} | ${codigo} | ${e.message}`);
    throw errorAntesDeEmpezar(codigo, modelo);
  } finally {
    respuestas.terminar(sesion.usuario, id);
  }
}

module.exports = { enviar };
