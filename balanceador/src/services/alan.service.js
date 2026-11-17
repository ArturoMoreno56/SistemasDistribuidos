'use strict';
/*
 * Personalidad de Alan (RF-11, RF-12, RF-13).
 *
 * El prompt de sistema, la temperatura y max_tokens salen de config/alan.json. El balanceador
 * los agrega al principio de cada consulta; el navegador nunca los envia ni los puede cambiar.
 */

const cfg = require('../config');

// Para recortar el historial se cuenta de mas (3 caracteres por token en vez de 4): es
// preferible mandar un mensaje viejo menos que pasarse del contexto del modelo.
const estimar = (texto) => Math.ceil(texto.length / 3) + 4;
const MARGEN_TOKENS = 200;
const PRESUPUESTO = cfg.contextoPorConsulta - cfg.alan.maxTokens - MARGEN_TOKENS;
const PEDIDO_SIN_TEXTO = 'Resuma el documento adjunto.';

const sistemaPara = (nombreUsuario) => cfg.alan.promptSistema.replaceAll('{nombre}', nombreUsuario);

// Lo que ve el modelo de un mensaje. Un documento adjunto va antes del pedido, entre marcas,
// para que el modelo distinga el documento de lo que pide el usuario.
function contenido(m) {
  if (m.rol !== 'usuario' || !m.adjunto) return m.texto;
  return `Documento adjunto: "${m.adjunto.nombre}"\n<<<\n${m.adjunto.texto}\n>>>\n\n${m.texto || PEDIDO_SIN_TEXTO}`;
}

// Un mensaje nuevo tiene que entrar solo (con el prompt de sistema) en el contexto.
function entraEnContexto(nombreUsuario, mensaje) {
  return estimar(sistemaPara(nombreUsuario)) + estimar(contenido(mensaje)) <= PRESUPUESTO;
}

/*
 * Arma los mensajes que se envian al nodo: prompt de sistema + historial.
 * Si la conversacion no entra en el contexto (contextoPorConsulta de cluster.json, igual en todos los nodos), se
 * dejan afuera los mensajes mas viejos. El ultimo mensaje siempre va. El documento adjunto
 * mas reciente tambien se conserva mientras entre: las preguntas que siguen suelen ser
 * sobre el, aunque ya haya mensajes mas nuevos.
 */
function armarMensajes(nombreUsuario, mensajes) {
  const sistema = sistemaPara(nombreUsuario);
  const costos = mensajes.map((m) => estimar(contenido(m)));
  const ultimo = mensajes.length - 1;
  let usados = estimar(sistema) + (ultimo >= 0 ? costos[ultimo] : 0);
  const elegidos = new Set(ultimo >= 0 ? [ultimo] : []);

  let fijo = -1;
  for (let i = ultimo - 1; i >= 0; i--) if (mensajes[i].rol === 'usuario' && mensajes[i].adjunto) { fijo = i; break; }
  if (fijo >= 0 && usados + costos[fijo] <= PRESUPUESTO) { usados += costos[fijo]; elegidos.add(fijo); }

  for (let i = ultimo - 1; i >= 0; i--) {
    if (elegidos.has(i)) continue;
    if (usados + costos[i] > PRESUPUESTO) break;
    usados += costos[i];
    elegidos.add(i);
  }
  const orden = [...elegidos].sort((a, b) => a - b);
  // El historial tiene que empezar por un mensaje del usuario.
  while (orden.length > 1 && mensajes[orden[0]].rol !== 'usuario') orden.shift();
  return [
    { role: 'system', content: sistema },
    ...orden.map((i) => ({ role: mensajes[i].rol === 'usuario' ? 'user' : 'assistant', content: contenido(mensajes[i]) })),
  ];
}

module.exports = { armarMensajes, entraEnContexto, maxTokens: cfg.alan.maxTokens, temperatura: cfg.alan.temperatura };
