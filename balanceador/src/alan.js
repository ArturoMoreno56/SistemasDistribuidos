'use strict';
/*
 * Personalidad de Alan (RF-11, RF-12, RF-13).
 *
 * El prompt de sistema, la temperatura y max_tokens salen de config/alan.json. El balanceador
 * los agrega al principio de cada consulta; el navegador nunca los envia ni los puede cambiar.
 */

const cfg = require('./config');

// Para recortar el historial se cuenta de mas (3 caracteres por token en vez de 4): es
// preferible mandar un mensaje viejo menos que pasarse del contexto del modelo.
const estimar = (texto) => Math.ceil(texto.length / 3) + 4;
const MARGEN_TOKENS = 200;

/*
 * Arma los mensajes que se envian al nodo: prompt de sistema + historial.
 * Si la conversacion no entra en el contexto (4096 tokens, igual en todos los nodos), se
 * dejan afuera los mensajes mas viejos. El ultimo mensaje siempre va.
 */
function armarMensajes(nombreUsuario, mensajes) {
  const sistema = cfg.alan.promptSistema.replaceAll('{nombre}', nombreUsuario);
  const presupuesto = cfg.contextoPorConsulta - cfg.alan.maxTokens - MARGEN_TOKENS;
  let usados = estimar(sistema);
  const elegidos = [];
  for (let i = mensajes.length - 1; i >= 0; i--) {
    const costo = estimar(mensajes[i].texto);
    if (elegidos.length > 0 && usados + costo > presupuesto) break;
    usados += costo;
    elegidos.unshift(mensajes[i]);
  }
  // El historial tiene que empezar por un mensaje del usuario.
  while (elegidos.length > 1 && elegidos[0].rol !== 'usuario') elegidos.shift();
  return [
    { role: 'system', content: sistema },
    ...elegidos.map((m) => ({ role: m.rol === 'usuario' ? 'user' : 'assistant', content: m.texto })),
  ];
}

module.exports = { armarMensajes, maxTokens: cfg.alan.maxTokens, temperatura: cfg.alan.temperatura };
