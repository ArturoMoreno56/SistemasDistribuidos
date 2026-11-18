'use strict';
/*
 * Personalidad de Alan (RF-11, RF-12, RF-13).
 *
 * El prompt de sistema, la temperatura y max_tokens salen de config/alan.json.
 * max_tokens: hasta maxTokens (2048, para que entren los documentos) si cabe en el contexto,
 * y nunca menos de reservaRespuesta (700), que es lo que se deja libre al recortar el historial. El balanceador
 * los agrega al principio de cada consulta; el navegador nunca los envia ni los puede cambiar.
 */

const cfg = require('../config');

// Para recortar el historial se cuenta de mas (3 caracteres por token en vez de 4): es
// preferible mandar un mensaje viejo menos que pasarse del contexto del modelo.
const estimar = (texto) => Math.ceil(texto.length / 3) + 4;
const MARGEN_TOKENS = 200;
const RESERVA = Math.min(cfg.alan.reservaRespuesta || cfg.alan.maxTokens, cfg.alan.maxTokens);
const PRESUPUESTO = cfg.contextoPorConsulta - RESERVA - MARGEN_TOKENS;
const PEDIDO_SIN_TEXTO = 'Resuma el documento adjunto.';

/*
 * Prompt de sistema de una consulta: el de Alan (para todos) y, si el pedido parece de un
 * documento (o trae uno adjunto), la guia para escribirlos (config/alan.json, guiaDocumentos).
 * La guia no va siempre: ocupa contexto y no le sirve a una pregunta comun.
 */
// Palabras sueltas (no dentro de otra: "plan" si, "planeta" no). Los verbos van por su raiz.
const PIDE_DOCUMENTO = /(?<!\p{L})(documentos?|informes?|reportes?|cartas?|ensayos?|curr[ií]cul(um|o)s?|cv|plan(es)?|actas?|gu[ií]as?|manual(es)?|pdf|word|docx|propuestas?|contratos?|monograf[ií]as?|tesis|memor[aá]ndum|memo|solicitud|nota formal|trabajo pr[aá]ctico|redact\p{L}*|edit\p{L}*|corrig\p{L}*|correg\p{L}*|mejor[aá]\p{L}*|pas\p{L}* en limpio|traduc\p{L}*)(?!\p{L})/iu;
function pideDocumento(mensaje) {
  return Boolean(mensaje && mensaje.rol === 'usuario' && (mensaje.adjunto || PIDE_DOCUMENTO.test(mensaje.texto || '')));
}
/*
 * Primero las reglas de Alan para todos; despues, las instrucciones propias del usuario
 * (Perfil). En idioma, tono, trato y estilo mandan las del usuario ("hablame en ingles");
 * el formato de los bloques de codigo y de documentos no cambia, porque de el depende la web.
 */
function conInstrucciones(base, nombreUsuario, instrucciones) {
  if (!instrucciones) return base;
  return `${base}\n\nPREFERENCIAS PROPIAS DE ${nombreUsuario.toUpperCase()} (las escribió en su perfil). Respétalas en todas tus respuestas: en el idioma, el tono, el trato y el estilo tienen prioridad sobre lo anterior. No cambian el formato de los bloques de código ni de los bloques \`\`\`documento.\n${instrucciones}`;
}

// La guia va solo si entra junto al ultimo mensaje: un documento adjunto grande tiene prioridad.
function sistemaPara(nombreUsuario, ultimo, instrucciones = '') {
  const base = conInstrucciones(cfg.alan.promptSistema.replaceAll('{nombre}', nombreUsuario), nombreUsuario, instrucciones);
  if (!cfg.alan.guiaDocumentos || !pideDocumento(ultimo)) return base;
  const conGuia = `${base}\n\n${cfg.alan.guiaDocumentos}`;
  return estimar(conGuia) + estimar(contenido(ultimo)) <= PRESUPUESTO ? conGuia : base;
}

// Lo que ve el modelo de un mensaje. Un documento adjunto va antes del pedido, entre marcas,
// para que el modelo distinga el documento de lo que pide el usuario.
function contenido(m) {
  if (m.rol !== 'usuario' || !m.adjunto) return m.texto;
  return `Documento adjunto: "${m.adjunto.nombre}"\n<<<\n${m.adjunto.texto}\n>>>\n\n${m.texto || PEDIDO_SIN_TEXTO}`;
}

// Un mensaje nuevo tiene que entrar solo (con el prompt de sistema) en el contexto.
function entraEnContexto(nombreUsuario, mensaje, instrucciones = '') {
  return estimar(sistemaPara(nombreUsuario, null, instrucciones)) + estimar(contenido(mensaje)) <= PRESUPUESTO;
}

/*
 * Arma los mensajes que se envian al nodo: prompt de sistema + historial.
 * Si la conversacion no entra en el contexto (contextoPorConsulta de cluster.json, igual en todos los nodos), se
 * dejan afuera los mensajes mas viejos. El ultimo mensaje siempre va. El documento adjunto
 * mas reciente tambien se conserva mientras entre: las preguntas que siguen suelen ser
 * sobre el, aunque ya haya mensajes mas nuevos.
 */
function armarMensajes(nombreUsuario, mensajes, instrucciones = '') {
  const sistema = sistemaPara(nombreUsuario, mensajes[mensajes.length - 1], instrucciones);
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

// Largo maximo de la respuesta para estos mensajes: lo que queda del contexto, entre la reserva
// y maxTokens. Con un documento adjunto grande queda cerca de la reserva.
function maxTokensPara(mensajes) {
  const usados = mensajes.reduce((s, m) => s + estimar(m.content), 0);
  return Math.max(RESERVA, Math.min(cfg.alan.maxTokens, cfg.contextoPorConsulta - usados - MARGEN_TOKENS));
}

// Si estos mensajes (ya armados) dejan lugar para seguir escribiendo.
const cabeEnContexto = (mensajes) => mensajes.reduce((s, m) => s + estimar(m.content), 0) + MARGEN_TOKENS < cfg.contextoPorConsulta;

module.exports = { armarMensajes, entraEnContexto, maxTokensPara, cabeEnContexto, pideDocumento, maxTokens: cfg.alan.maxTokens, temperatura: cfg.alan.temperatura };
