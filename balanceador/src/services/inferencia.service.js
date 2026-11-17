'use strict';
/*
 * Envio de una consulta a un nodo y reintento (RF-20, RF-25).
 *
 * El balanceador habla directo con llama-server (urlInferencia), con la API compatible
 * con OpenAI y respuesta por SSE. El agente del nodo no esta en este camino.
 *
 *   - Fallo ANTES del primer token: se penaliza al nodo y se reintenta en otro.
 *   - Fallo A MITAD de la respuesta: error al usuario, que reintenta. No se reanuda.
 *     El nodo tambien queda penalizado, asi la consulta siguiente no va a parar ahi.
 */

const http = require('http');
const cfg = require('../config');
const registro = require('./registro.service');
const balanceo = require('./balanceo.service');
const metricas = require('./metricas.service');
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
 * Atiende una consulta completa: elige nodo, espera en cola si hace falta y reintenta
 * en otro nodo si el elegido falla antes del primer token.
 *
 *   consulta: { mensajes, maxTokens, temperatura, modelo }   modelo = id de cluster.json "modelos"
 *   salida:   { alInicio(nodo), alTexto(trozo) }   alInicio se llama justo antes del primer texto
 *
 * Resuelve con el resumen de la consulta. Rechaza con ErrorBalanceo ('sin_nodos', 'ocupado',
 * 'cancelada') o con el error del nodo (aMitad / consultaInvalida).
 */
async function atender(consulta, salida, senal) {
  const inicio = Date.now();
  const peso = balanceo.pesoDe(consulta.mensajes, consulta.maxTokens);
  const modelo = cfg.modelos.find((m) => m.id === consulta.modelo) || cfg.modelos[0];
  const cuerpo = {
    // Lo propio del modelo (por ejemplo, apagar el razonamiento de Qwen3) va primero:
    // lo de Alan (temperatura, max_tokens) no se puede pisar.
    ...modelo.opcionesConsulta,
    messages: consulta.mensajes,
    stream: true,
    max_tokens: consulta.maxTokens,
    temperature: consulta.temperatura,
    stream_options: { include_usage: true },
  };
  const excluidos = new Set();

  for (let intento = 1; ; intento++) {
    let asignacion;
    try {
      asignacion = await balanceo.asignar(peso, excluidos, senal, modelo.id);
    } catch (e) {
      // Fallo en todos los nodos que habia: el motivo real es el ultimo error, no "sin nodos".
      if (e.codigo === 'sin_nodos' && excluidos.size > 0) e.message = 'Ningun nodo pudo atender la consulta';
      e.intentos = intento - 1;
      throw e;
    }
    const { nodo, liberar } = asignacion;
    let primerToken = null;
    try {
      const r = await consultarNodo(nodo, cuerpo, (texto) => {
        if (primerToken === null) { primerToken = Date.now(); salida.alInicio(nodo); }
        metricas.tokenEmitido(nodo.id); // llama-server envia un token por trozo
        salida.alTexto(texto);
      }, senal);
      liberar();
      nodo.atendidas++;
      const fin = Date.now();
      const tokensSalida = r.uso ? r.uso.completion_tokens : null;
      let tokensPorSegundo = r.tiempos && r.tiempos.predicted_per_second ? r.tiempos.predicted_per_second : null;
      if (tokensPorSegundo === null && tokensSalida && primerToken !== null && fin > primerToken) {
        tokensPorSegundo = tokensSalida / ((fin - primerToken) / 1000);
      }
      const resumen = {
        nodo,
        intentos: intento,
        peso,
        tokensEntrada: r.uso ? r.uso.prompt_tokens : null,
        tokensSalida,
        tokensPorSegundo: tokensPorSegundo === null ? null : Math.round(tokensPorSegundo * 10) / 10,
        msPrimerToken: primerToken === null ? null : primerToken - inicio,
        msTotal: fin - inicio,
        motivoFin: r.motivoFin,
      };
      metricas.consultaTerminada(nodo.id, resumen);
      return resumen;
    } catch (e) {
      liberar();
      e.nodo = nodo;
      e.intentos = intento;
      if (senal && senal.aborted) {
        const cancelada = new balanceo.ErrorBalanceo('cancelada', 'Consulta cancelada');
        cancelada.nodo = nodo;
        throw cancelada;
      }
      if (!e.reintentable) {
        // Corte a mitad de la respuesta: lo mas probable es que el nodo se haya caido.
        if (e.aMitad) registro.penalizar(nodo.id, e.message);
        throw e;
      }
      if (e.penalizar) registro.penalizar(nodo.id, e.message);
      else registro.anotarFallo(nodo.id, e.message);
      excluidos.add(nodo.id);
      log(`Nodo "${nodo.id}" fallo antes del primer token (${e.message}). Se reintenta en otro nodo.`);
    }
  }
}

module.exports = { atender };
