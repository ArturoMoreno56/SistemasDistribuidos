'use strict';
/*
 * Prueba de carga desde la web (pagina /carga, junto a Nodos).
 *
 * Simula N usuarios a la vez; cada uno hace M consultas seguidas (espera cada respuesta antes
 * de la siguiente), con preguntas elegidas en la pagina. Las consultas van por el mismo camino
 * que las del chat: eleccion de nodo, slots, cola, reintento y continuacion
 * (inferencia.service.js). No se guardan conversaciones ni entran en Consumo: los graficos de
 * Nodos si las muestran, y el resultado queda en memoria hasta la prueba siguiente.
 *
 * Una sola prueba a la vez, para no tapar a los nodos sin querer; se puede detener.
 * Para las mediciones formales con archivos de resultados sigue evaluacion/carga.js.
 */

const fs = require('fs');
const path = require('path');
const cfg = require('../config');
const alan = require('./alan.service');
const balanceo = require('./balanceo.service');
const registro = require('./registro.service');
const { atender } = require('./inferencia.service');
const { log } = require('../utils/log');

const LIMITES = { usuarios: 32, consultas: 10, preguntas: 50, caracteresPregunta: 4000 };
const LARGOS = { corto: 200, medio: 400, largo: 800 }; // max_tokens de cada respuesta

// Preguntas por defecto: las de evaluacion/preguntas.json (las mismas de carga.js)
function preguntasPorDefecto() {
  try {
    const archivo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'evaluacion', 'preguntas.json'), 'utf8'));
    return archivo.preguntas.map((p) => ({ id: p.id, tipo: p.tipo, categoria: p.categoria, texto: p.texto }));
  } catch {
    return [
      { id: 'c01', tipo: 'corta', categoria: 'conocimiento', texto: '¿Cuál es la capital de Australia y por qué no es Sídney?' },
      { id: 'c02', tipo: 'corta', categoria: 'conocimiento', texto: 'Explíqueme en tres oraciones qué es la fotosíntesis.' },
    ];
  }
}

let prueba = null; // la ultima (en curso o terminada)

function percentil(valores, p) {
  const v = valores.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.ceil((p / 100) * v.length) - 1)];
}

// Valida lo que pide la pagina. Devuelve la configuracion o lanza un Error con .codigo.
function leerPedido(cuerpo) {
  const fallo = (codigo, mensaje) => Object.assign(new Error(mensaje), { codigo });
  const usuarios = Number(cuerpo.usuarios);
  const consultas = Number(cuerpo.consultas);
  if (!Number.isInteger(usuarios) || usuarios < 1 || usuarios > LIMITES.usuarios) throw fallo('usuarios_invalidos', `Usuarios a la vez: entre 1 y ${LIMITES.usuarios}.`);
  if (!Number.isInteger(consultas) || consultas < 1 || consultas > LIMITES.consultas) throw fallo('consultas_invalidas', `Preguntas por usuario: entre 1 y ${LIMITES.consultas}.`);
  const modelo = cfg.modelos.find((m) => m.id === cuerpo.modelo) || (cuerpo.modelo ? null : cfg.modelos[0]);
  if (!modelo) throw fallo('modelo_invalido', 'Ese modelo no existe.');
  const largo = LARGOS[cuerpo.largo] ? cuerpo.largo : 'medio';
  const preguntas = (Array.isArray(cuerpo.preguntas) ? cuerpo.preguntas : [])
    .filter((p) => typeof p === 'string').map((p) => p.trim()).filter(Boolean);
  if (!preguntas.length) throw fallo('sin_preguntas', 'Elija o escriba al menos una pregunta de prueba.');
  if (preguntas.length > LIMITES.preguntas) throw fallo('muchas_preguntas', `Como máximo ${LIMITES.preguntas} preguntas.`);
  if (preguntas.some((p) => p.length > LIMITES.caracteresPregunta)) throw fallo('pregunta_larga', `Cada pregunta puede tener hasta ${LIMITES.caracteresPregunta} caracteres.`);
  return { usuarios, consultas, modelo: modelo.id, largo, maxTokens: LARGOS[largo], preguntas };
}

function enCurso() { return Boolean(prueba && !prueba.fin); }

// Arranca la prueba (no espera a que termine). Devuelve el estado.
function iniciar(cuerpo, quien) {
  if (enCurso()) throw Object.assign(new Error('Ya hay una prueba de carga en curso. Espere a que termine o deténgala.'), { codigo: 'en_curso' });
  const config = leerPedido(cuerpo || {});
  const control = new AbortController();
  prueba = { id: Date.now().toString(36), config, quien, inicio: Date.now(), fin: null, detenida: false, consultas: [], control, maxCola: 0, maxActivas: 0 };
  const actual = prueba;
  log(`Prueba de carga iniciada por ${quien}: ${config.usuarios} usuarios x ${config.consultas} preguntas, modelo ${config.modelo}, respuestas de hasta ${config.maxTokens} tokens`);

  // Muestra la cola y las consultas en curso mientras dura
  const muestreo = setInterval(() => {
    actual.maxCola = Math.max(actual.maxCola, balanceo.enCola());
    actual.maxActivas = Math.max(actual.maxActivas, registro.disponibles().reduce((s, n) => s + balanceo.activasDe(n.id), 0));
  }, 500);

  const usuario = async (u) => {
    for (let k = 0; k < config.consultas && !control.signal.aborted; k++) {
      const texto = config.preguntas[(u * config.consultas + k) % config.preguntas.length];
      const mensajes = alan.armarMensajes('Prueba', [{ rol: 'usuario', texto }]);
      const fila = { usuario: u + 1, pregunta: texto.slice(0, 80), inicio: Date.now() };
      actual.consultas.push(fila);
      try {
        const r = await atender({ mensajes, maxTokens: config.maxTokens, temperatura: alan.temperatura, modelo: config.modelo, continuarLargo: false },
          { alInicio() {}, alTexto() {} }, control.signal);
        Object.assign(fila, {
          resultado: 'ok', nodo: r.nodo.id, numero: r.nodo.numero, msPrimerToken: r.msPrimerToken, msTotal: r.msTotal,
          tokensSalida: r.tokensSalida, tokensPorSegundo: r.tokensPorSegundo, intentos: r.intentos,
        });
      } catch (e) {
        Object.assign(fila, { resultado: e.codigo || (e.aMitad ? 'cortada' : 'error'), nodo: e.nodo ? e.nodo.id : null, numero: e.nodo ? e.nodo.numero : null, msTotal: Date.now() - fila.inicio });
      }
    }
  };
  Promise.all(Array.from({ length: config.usuarios }, (_, u) => usuario(u))).finally(() => {
    clearInterval(muestreo);
    actual.fin = Date.now();
    const r = resumen(actual);
    log(`Prueba de carga ${actual.detenida ? 'detenida' : 'terminada'}: ${r.correctas}/${r.total} correctas en ${(r.msDuracion / 1000).toFixed(1)} s, `
      + `${r.tokensPorSegundo ?? '-'} t/s del cluster, primer token p95 ${r.primerTokenP95 ?? '-'} ms`);
  });
  return estado();
}

function detener(quien) {
  if (!enCurso()) return estado();
  prueba.detenida = true;
  prueba.control.abort();
  log(`Prueba de carga detenida por ${quien}`);
  return estado();
}

function resumen(p) {
  const fin = p.fin || Date.now();
  const hechas = p.consultas.filter((c) => c.resultado);
  const ok = hechas.filter((c) => c.resultado === 'ok');
  const tokens = ok.reduce((s, c) => s + (c.tokensSalida || 0), 0);
  const porNodo = {};
  for (const c of ok) {
    const n = porNodo[c.nodo] || (porNodo[c.nodo] = { nodo: c.nodo, numero: c.numero, consultas: 0, tokens: 0, velocidades: [] });
    n.consultas++;
    n.tokens += c.tokensSalida || 0;
    if (c.tokensPorSegundo) n.velocidades.push(c.tokensPorSegundo);
  }
  const errores = {};
  for (const c of hechas) if (c.resultado !== 'ok') errores[c.resultado] = (errores[c.resultado] || 0) + 1;
  return {
    total: p.config.usuarios * p.config.consultas,
    hechas: hechas.length,
    correctas: ok.length,
    errores,
    msDuracion: fin - p.inicio,
    tokens,
    tokensPorSegundo: fin > p.inicio && tokens ? Math.round((tokens / ((fin - p.inicio) / 1000)) * 10) / 10 : null,
    primerTokenP50: percentil(ok.map((c) => c.msPrimerToken), 50),
    primerTokenP95: percentil(ok.map((c) => c.msPrimerToken), 95),
    respuestaP50: percentil(ok.map((c) => c.msTotal), 50),
    respuestaP95: percentil(ok.map((c) => c.msTotal), 95),
    reintentos: ok.filter((c) => c.intentos > 1).length,
    maxCola: p.maxCola,
    maxActivas: p.maxActivas,
    porNodo: Object.values(porNodo).sort((a, b) => (a.numero || 0) - (b.numero || 0)).map((n) => ({
      nodo: n.nodo, numero: n.numero, consultas: n.consultas, tokens: n.tokens,
      tokensPorSegundo: n.velocidades.length ? Math.round((n.velocidades.reduce((s, v) => s + v, 0) / n.velocidades.length) * 10) / 10 : null,
    })),
  };
}

function estado() {
  if (!prueba) return { prueba: null };
  const { id, config, quien, inicio, fin, detenida } = prueba;
  return {
    prueba: {
      id, quien, inicio, fin, detenida, enCurso: !fin,
      config: { usuarios: config.usuarios, consultas: config.consultas, modelo: config.modelo, largo: config.largo, preguntas: config.preguntas.length },
      resumen: resumen(prueba),
      ultimas: prueba.consultas.filter((c) => c.resultado).slice(-12).reverse(),
    },
  };
}

module.exports = { iniciar, detener, estado, preguntasPorDefecto, LIMITES, LARGOS };
