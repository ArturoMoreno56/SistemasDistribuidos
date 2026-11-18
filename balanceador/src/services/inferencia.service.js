'use strict';
/*
 * Envio de una consulta a un nodo y reintento (RF-20, RF-25).
 *
 * El balanceador habla directo con llama-server (urlInferencia), con la API compatible
 * con OpenAI y respuesta por SSE. El agente del nodo no esta en este camino.
 *
 *   - Fallo ANTES del primer token: se penaliza al nodo y se reintenta en otro.
 *   - Fallo A MITAD de la respuesta: el nodo queda penalizado y la respuesta SIGUE en otro
 *     nodo del mismo modelo (o en el mismo cuando se recupera), sin repetir lo escrito: lo
 *     recibido va como ultimo mensaje del asistente y llama-server lo continua ("prefill").
 *     Se espera un nodo hasta esperaContinuarMs; si no aparece, error al usuario.
 *   - Respuesta que llega al largo maximo (finish_reason "length"): se pide la continuacion
 *     de la misma forma, hasta maxContinuaciones veces, mientras entre en el contexto.
 *   El usuario ve una sola respuesta, sin cortes.
 */

const http = require('http');
const cfg = require('../config');
const registro = require('./registro.service');
const balanceo = require('./balanceo.service');
const metricas = require('./metricas.service');
const alan = require('./alan.service');
const { log } = require('../utils/log');

// Una conexion nueva por consulta: reusar conexiones contra un nodo que se reinicio
// daria fallos falsos.
const agenteHttp = new http.Agent({ keepAlive: false });

/*
 * Hace la consulta a un nodo y va entregando el texto con alTexto(trozo).
 * Resuelve con { uso, tiempos, motivoFin } o rechaza con un Error que trae:
 *   aMitad            ya se habia entregado texto
 *   reintentable      se puede probar en otro nodo
 *   penalizar         el problema es del nodo (no conecta, no responde, esta cargando)
 *   consultaInvalida  el nodo rechazo la consulta (HTTP 4xx): no sirve reintentar
 */
function consultarNodo(nodo, cuerpo, alTexto, senal) {
  return new Promise((resolver, rechazar) => {
    let resuelto = false;
    let huboTexto = false;
    let terminado = false; // llego el final de la respuesta ([DONE] o finish_reason)
    let uso = null;
    let tiempos = null;
    let motivoFin = null;
    let temporizador = null;

    const datos = Buffer.from(JSON.stringify(cuerpo));
    const pedido = http.request(new URL('/v1/chat/completions', nodo.info.urlInferencia), {
      method: 'POST',
      agent: agenteHttp,
      headers: { 'Content-Type': 'application/json', 'Content-Length': datos.length },
    });

    const limpiar = () => {
      clearTimeout(temporizador);
      if (senal) senal.removeEventListener('abort', alAbortar);
    };
    const completar = () => {
      if (resuelto) return;
      resuelto = true;
      limpiar();
      pedido.destroy();
      resolver({ uso, tiempos, motivoFin });
    };
    const fallar = (mensaje, extra = {}) => {
      if (resuelto) return;
      resuelto = true;
      limpiar();
      pedido.destroy();
      const e = new Error(mensaje);
      e.aMitad = huboTexto;
      e.consultaInvalida = Boolean(extra.consultaInvalida);
      e.reintentable = !huboTexto && !e.consultaInvalida && extra.reintentable !== false;
      e.penalizar = e.reintentable && extra.penalizar !== false;
      rechazar(e);
    };
    const alAbortar = () => fallar('consulta cancelada', { reintentable: false });
    const vigilar = (ms, mensaje) => {
      clearTimeout(temporizador);
      temporizador = setTimeout(() => fallar(mensaje), ms);
    };
    const alCerrar = () => (terminado ? completar() : fallar('el nodo corto la conexion'));

    const procesarLinea = (linea) => {
      if (!linea.startsWith('data:')) return;
      const carga = linea.slice(5).trim();
      if (carga === '[DONE]') { terminado = true; completar(); return; }
      let trozo;
      try { trozo = JSON.parse(carga); } catch { return; }
      if (trozo.error) { fallar(`el nodo devolvio un error: ${trozo.error.message || 'desconocido'}`, { penalizar: false }); return; }
      if (trozo.usage) uso = trozo.usage;
      if (trozo.timings) tiempos = trozo.timings;
      const opcion = trozo.choices && trozo.choices[0];
      if (!opcion) return;
      if (opcion.finish_reason) { motivoFin = opcion.finish_reason; terminado = true; }
      const texto = opcion.delta && opcion.delta.content;
      if (texto) {
        huboTexto = true;
        alTexto(texto);
      }
    };

    pedido.on('response', (respuesta) => {
      respuesta.setEncoding('utf8'); // arma bien las letras con tilde que llegan partidas en dos trozos
      if (respuesta.statusCode !== 200) {
        let cuerpoError = '';
        respuesta.on('data', (t) => { if (cuerpoError.length < 4000) cuerpoError += t; });
        respuesta.on('end', () => {
          let detalle = cuerpoError.slice(0, 300);
          try { detalle = JSON.parse(cuerpoError).error.message || detalle; } catch { /* no era JSON */ }
          const invalida = respuesta.statusCode >= 400 && respuesta.statusCode < 500;
          // Un 503 es "cargando el modelo": el nodo no esta para atender. Otro 5xx puede ser
          // culpa de la consulta: se prueba en otro nodo, pero sin sacar a este de servicio.
          fallar(`HTTP ${respuesta.statusCode}: ${detalle}`, { consultaInvalida: invalida, penalizar: respuesta.statusCode === 503 });
        });
        respuesta.on('error', () => fallar(`HTTP ${respuesta.statusCode}`));
        return;
      }
      let pendiente = '';
      respuesta.on('data', (t) => {
        pendiente += t;
        let fin;
        while ((fin = pendiente.indexOf('\n')) >= 0) {
          const linea = pendiente.slice(0, fin).trim();
          pendiente = pendiente.slice(fin + 1);
          if (linea) procesarLinea(linea);
          if (resuelto) return;
        }
        if (!resuelto && huboTexto) vigilar(cfg.timeoutInactividadMs, 'el nodo dejo de enviar la respuesta');
      });
      respuesta.on('end', alCerrar);
      respuesta.on('close', alCerrar);
      respuesta.on('error', alCerrar);
    });
    pedido.on('error', (e) => fallar(`sin conexion con el nodo (${e.code || e.message})`));
    pedido.on('socket', (socket) => {
      const conectado = () => {
        if (!resuelto && !huboTexto) vigilar(cfg.timeoutPrimerTokenMs, `sin respuesta en ${cfg.timeoutPrimerTokenMs / 1000} s`);
      };
      if (socket.connecting) socket.once('connect', conectado); else conectado();
    });
    if (senal) senal.addEventListener('abort', alAbortar, { once: true });
    vigilar(cfg.timeoutConexionMs, `no se pudo conectar en ${cfg.timeoutConexionMs / 1000} s`);
    pedido.end(datos);
  });
}

/*
 * Atiende una consulta completa: elige nodo, espera en cola si hace falta, reintenta en otro
 * nodo si el elegido falla antes del primer token, y continua la respuesta si se corta a
 * mitad o llega al largo maximo (ver arriba).
 *
 *   consulta: { mensajes, maxTokens, temperatura, modelo, continuarLargo? }   modelo = id de cluster.json "modelos";
 *             continuarLargo = false: no se pide la continuacion al llegar al largo maximo (prueba de carga)
 *   salida:   { alInicio(nodo), alTexto(trozo) }   alInicio se llama justo antes del primer texto
 *
 * Resuelve con el resumen de la consulta. Rechaza con ErrorBalanceo ('sin_nodos', 'ocupado',
 * 'cancelada') o con el error del nodo (aMitad / consultaInvalida).
 */
async function atender(consulta, salida, senal) {
  const inicio = Date.now();
  const modelo = cfg.modelos.find((m) => m.id === consulta.modelo) || cfg.modelos[0];
  const excluidos = new Set();
  let escrito = '';          // texto ya entregado al usuario (de todos los tramos)
  let primerToken = null;
  let intentos = 0;
  let continuaciones = 0;   // por largo maximo
  let reanudaciones = 0;    // por corte a mitad
  let tokensEntrada = null;
  let tokensSalida = 0;
  let ultimaVelocidad = null;
  let pesoInicial = null;
  let limiteEspera = null;  // hasta cuando se espera un nodo para continuar un corte
  let ultimoNodo = null;    // el ultimo que escribio algo (para informar un corte que no se pudo continuar)

  for (;;) {
    intentos++;
    // Desde el segundo tramo, lo escrito va como respuesta empezada del asistente
    const mensajes = escrito ? [...consulta.mensajes, { role: 'assistant', content: escrito }] : consulta.mensajes;
    const maxTokens = escrito ? alan.maxTokensPara(mensajes) : consulta.maxTokens;
    const peso = balanceo.pesoDe(mensajes, maxTokens);
    if (pesoInicial === null) pesoInicial = peso;
    const cuerpo = {
      // Lo propio del modelo (por ejemplo, apagar el razonamiento de Qwen3) va primero:
      // lo de Alan (temperatura, max_tokens) no se puede pisar.
      ...modelo.opcionesConsulta,
      messages: mensajes,
      stream: true,
      max_tokens: maxTokens,
      temperature: consulta.temperatura,
      stream_options: { include_usage: true },
    };

    let asignacion;
    try {
      asignacion = await balanceo.asignar(peso, excluidos, senal, modelo.id);
    } catch (e) {
      // Una respuesta empezada espera un nodo (el mismo, cuando se recupere, u otro).
      if (escrito && e.codigo === 'sin_nodos' && Date.now() < limiteEspera && !(senal && senal.aborted)) {
        excluidos.clear();
        intentos--;
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      if (e.codigo === 'sin_nodos' && excluidos.size > 0) e.message = 'Ningun nodo pudo atender la consulta';
      e.intentos = intentos - 1;
      if (escrito) { e.aMitad = true; e.nodo = ultimoNodo; }
      throw e;
    }
    const { nodo, liberar } = asignacion;
    const inicioTramo = Date.now();
    let primerTokenTramo = null;
    let escritoTramo = '';
    try {
      const r = await consultarNodo(nodo, cuerpo, (texto) => {
        if (primerToken === null) { primerToken = Date.now(); salida.alInicio(nodo); }
        if (primerTokenTramo === null) { primerTokenTramo = Date.now(); ultimoNodo = nodo; }
        metricas.tokenEmitido(nodo.id); // llama-server envia un token por trozo
        escritoTramo += texto;
        escrito += texto;
        salida.alTexto(texto);
      }, senal);
      liberar();
      nodo.atendidas++;
      const fin = Date.now();
      const salidaTramo = r.uso ? r.uso.completion_tokens : null;
      if (tokensEntrada === null && r.uso) tokensEntrada = r.uso.prompt_tokens;
      tokensSalida += salidaTramo || 0;
      let velocidad = r.tiempos && r.tiempos.predicted_per_second ? r.tiempos.predicted_per_second : null;
      if (velocidad === null && salidaTramo && primerTokenTramo !== null && fin > primerTokenTramo) {
        velocidad = salidaTramo / ((fin - primerTokenTramo) / 1000);
      }
      if (velocidad !== null) ultimaVelocidad = Math.round(velocidad * 10) / 10;
      metricas.consultaTerminada(nodo.id, {
        nodo, intentos: 1, peso, tokensEntrada: r.uso ? r.uso.prompt_tokens : null, tokensSalida: salidaTramo,
        tokensPorSegundo: ultimaVelocidad, msPrimerToken: primerTokenTramo === null ? null : primerTokenTramo - inicioTramo,
        msTotal: fin - inicioTramo, motivoFin: r.motivoFin,
      });
      excluidos.clear();
      // Llego al largo maximo: se pide la continuacion si queda lugar en el contexto
      if (r.motivoFin === 'length' && consulta.continuarLargo !== false && continuaciones < (cfg.maxContinuaciones || 0) && escritoTramo) {
        const siguiente = [...consulta.mensajes, { role: 'assistant', content: escrito }];
        if (alan.maxTokensPara(siguiente) >= 256 && alan.cabeEnContexto(siguiente)) {
          continuaciones++;
          log(`Respuesta en el largo maximo en "${nodo.id}": se pide la continuacion (${continuaciones}/${cfg.maxContinuaciones}).`);
          continue;
        }
      }
      return {
        nodo,
        intentos,
        peso: pesoInicial,
        tokensEntrada,
        tokensSalida: tokensSalida || null,
        tokensPorSegundo: ultimaVelocidad,
        msPrimerToken: primerToken === null ? null : primerToken - inicio,
        msTotal: fin - inicio,
        motivoFin: r.motivoFin,
        continuaciones,
        reanudaciones,
      };
    } catch (e) {
      liberar();
      e.nodo = nodo;
      e.intentos = intentos;
      if (senal && senal.aborted) {
        const cancelada = new balanceo.ErrorBalanceo('cancelada', 'Consulta cancelada');
        cancelada.nodo = nodo;
        throw cancelada;
      }
      if (e.consultaInvalida) { if (escrito) e.aMitad = true; throw e; }
      if (e.aMitad || escrito) {
        // Corte a mitad: lo mas probable es que el nodo se haya caido. La respuesta sigue.
        registro.penalizar(nodo.id, e.message);
        excluidos.add(nodo.id);
        if (limiteEspera === null || e.aMitad) limiteEspera = Date.now() + (cfg.esperaContinuarMs || 0);
        if (e.aMitad) reanudaciones++;
        log(`Nodo "${nodo.id}" se corto a mitad de la respuesta (${e.message}). Se continua en otro nodo.`);
        continue;
      }
      if (e.penalizar) registro.penalizar(nodo.id, e.message);
      else registro.anotarFallo(nodo.id, e.message);
      excluidos.add(nodo.id);
      log(`Nodo "${nodo.id}" fallo antes del primer token (${e.message}). Se reintenta en otro nodo.`);
    }
  }
}

module.exports = { atender };
