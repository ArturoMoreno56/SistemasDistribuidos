'use strict';
/*
 * servidor.js - Balanceador del cluster Alan
 *
 * Sirve la web (login, chat, monitoreo y consumo), guarda usuarios y conversaciones, y reparte las
 * consultas entre los nodos que se anuncian con latidos.
 *
 *   POST   /api/nodos/latido                  los nodos se anuncian aca cada 3 s (sin sesion)
 *   POST   /api/login                         { usuario, clave } -> cookie de sesion
 *   POST   /api/logout
 *   GET    /api/sesion                        quien esta conectado
 *   GET    /api/conversaciones                conversaciones del usuario
 *   POST   /api/conversaciones                crea una conversacion vacia
 *   GET    /api/conversaciones/<id>           mensajes de una conversacion
 *   DELETE /api/conversaciones/<id>
 *   POST   /api/conversaciones/<id>/mensajes  { texto, adjunto? } o { reintentar: true } -> respuesta de Alan (SSE)
 *                                              adjunto = { nombre, texto } (texto ya extraido del archivo)
 *   GET    /api/estado                        nodos, cola, eventos, consultas y muestras (monitoreo)
 *   GET    /api/consumo?desde=<ms>            tokens por usuario y por nodo, y ultimas consultas (consumo)
 *
 * Todo exige sesion, salvo el latido, el login y la pagina de login (RNF-08).
 * Sin dependencias: solo Node.js 18 o superior.
 * Uso:  node servidor.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const cfg = require('./src/config');
const registro = require('./src/registro');
const balanceo = require('./src/balanceo');
const metricas = require('./src/metricas');
const auth = require('./src/auth');
const conversaciones = require('./src/conversaciones');
const consultas = require('./src/consultas');
const alan = require('./src/alan');
const { atender } = require('./src/inferencia');
const { sembrar } = require('./scripts/semilla');
const migracion = require('./scripts/migrar-json');
const db = require('./src/db');
const { log } = require('./src/log');

const VERSION = '0.3.0';
const inicio = Date.now();

// ---------- Utilidades HTTP ----------
const CABECERAS_SEGURIDAD = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' };
// Sin scripts ni estilos en linea. El unico origen externo es el CDN de Chart.js.
const CSP = "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self'; img-src 'self' data:; "
  + "connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function responderJson(res, estadoHttp, objeto, cabeceras = {}) {
  const cuerpo = JSON.stringify(objeto);
  res.writeHead(estadoHttp, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(cuerpo),
    'Cache-Control': 'no-store',
    ...CABECERAS_SEGURIDAD,
    ...cabeceras,
  });
  res.end(cuerpo);
}

function redirigir(res, destino) {
  res.writeHead(302, { Location: destino, 'Cache-Control': 'no-store', 'Content-Length': 0 });
  res.end();
}

// "codigo" es para el programa y "mensaje" es el texto que la web le muestra al usuario.
function errorHttp(estadoHttp, codigo, mensaje) { return Object.assign(new Error(mensaje), { estadoHttp, codigo }); }

function leerJson(req, limiteBytes) {
  return new Promise((resolver, rechazar) => {
    const trozos = [];
    let total = 0;
    let excedido = false;
    req.on('data', (t) => {
      total += t.length;
      if (total > limiteBytes) excedido = true; else trozos.push(t);
    });
    req.on('end', () => {
      if (excedido) return rechazar(errorHttp(413, 'pedido_grande', 'El pedido es demasiado grande.'));
      try { resolver(JSON.parse(Buffer.concat(trozos).toString('utf8'))); } catch { rechazar(errorHttp(400, 'pedido_invalido', 'El cuerpo del pedido no es JSON válido.')); }
    });
    req.on('error', () => rechazar(errorHttp(400, 'pedido_invalido', 'No se pudo leer el pedido.')));
  });
}

// Un pedido que cambia datos tiene que venir de la propia web del balanceador.
function mismoOrigen(req) {
  const origen = req.headers.origin;
  if (!origen) return true; // no viene de un navegador (agentes, pruebas)
  try { return new URL(origen).host === req.headers.host; } catch { return false; }
}

const TIPOS = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// Lo unico de publico/ que se entrega sin sesion: la pagina de login y lo que ella usa.
const SIN_SESION = new Set(['/login.html', '/estilos.css', '/favicon.svg', '/js/login.js']);

function servirEstatico(res, ruta) {
  const noEncontrado = () => {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...CABECERAS_SEGURIDAD });
    res.end('No existe esa página.');
  };
  let relativa;
  try { relativa = decodeURIComponent(ruta); } catch { return noEncontrado(); }
  if (relativa.endsWith('/')) relativa += 'index.html';
  const archivo = path.join(cfg.dirPublico, relativa);
  if (!archivo.startsWith(cfg.dirPublico + path.sep)) return noEncontrado();
  fs.readFile(archivo, (e, contenido) => {
    if (e) return noEncontrado();
    const extension = path.extname(archivo).toLowerCase();
    res.writeHead(200, {
      'Content-Type': TIPOS[extension] || 'application/octet-stream',
      'Content-Length': contenido.length,
      'Cache-Control': 'no-cache',
      ...CABECERAS_SEGURIDAD,
      ...(extension === '.html' ? { 'Content-Security-Policy': CSP } : {}),
    });
    res.end(contenido);
  });
}

// ---------- Nodos ----------
async function rutaLatido(req, res) {
  const r = registro.recibirLatido(await leerJson(req, 64 * 1024));
  if (r.ok) responderJson(res, 200, { ok: true });
  else responderJson(res, r.estadoHttp, { ok: false, error: r.error });
}

/*
 * Estado del cluster para el monitoreo. La pagina lo pide cada 2 s y, para no recibir todo
 * de nuevo, avisa lo ultimo que ya tiene:
 *   desde     fecha (ms) de la ultima muestra recibida
 *   evento    numero del ultimo evento recibido
 *   consulta  numero de la ultima consulta recibida
 */
function estadoDelCluster(parametros) {
  const ahora = Date.now();
  const positivo = (nombre) => {
    const n = Number(parametros.get(nombre));
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  return {
    ahora,
    balanceador: {
      version: VERSION,
      inicio,
      segundosActivo: Math.round((ahora - inicio) / 1000),
      enCola: balanceo.enCola(),
      maxCola: cfg.maxCola,
      modelo: cfg.modelo,
      llamaTag: cfg.llamaTag,
      contextoPorConsulta: cfg.contextoPorConsulta,
      expiracionNodoMs: cfg.expiracionNodoMs,
      muestreoMs: cfg.muestreoMs,
      historialMinutos: cfg.historialMinutos,
    },
    nodos: registro.listar().map((n) => ({
      id: n.id,
      numero: n.numero,
      gpu: n.info.gpu,
      backend: n.info.backend,
      vramMB: n.info.vramMB,
      estado: n.info.estado,
      penalizado: n.penalizadoHasta > ahora,
      paralelo: n.info.paralelo,
      activas: balanceo.activasDe(n.id),
      pesoEnProceso: balanceo.pesoEnProceso(n.id),
      cargaRelativa: Math.round(balanceo.cargaRelativa(n) * 100) / 100,
      tokensPorSegundo: n.info.tokensPorSegundo,      // capacidad medida en la instalacion
      tokensPorSegundoAhora: metricas.velocidadDe(n.id), // lo que esta generando en este momento
      atendidas: n.atendidas,
      fallos: n.fallos,
      ultimoError: n.ultimoError,
      reinicios: n.info.reinicios,
      segundosActivo: n.info.segundosActivo,
      enListaDesde: n.primerLatido,
      msDesdeLatido: ahora - n.ultimoLatido,
      urlInferencia: n.info.urlInferencia,
      urlAgente: n.info.urlAgente,
      versionAgente: n.info.version,
      modelo: n.info.modelo,
      llamaTag: n.info.llamaTag,
      contextoPorConsulta: n.info.contextoPorConsulta,
      metricas: n.info.metricas,
      totales: metricas.totalesDe(n.id),
    })),
    rechazados: registro.listarRechazados().map((r) => ({
      id: r.id, gpu: r.gpu, motivo: r.motivo, msDesdeLatido: ahora - r.ultimoLatido,
    })),
    eventos: registro.listarEventos(positivo('evento')),
    consultas: consultas.listarRecientes(positivo('consulta')),
    campos: metricas.CAMPOS,
    series: metricas.seriesConocidas(),
    muestras: metricas.muestrasDesde(positivo('desde')),
  };
}

// ---------- Sesion ----------
// Freno simple a quien prueba contrasenas: 10 intentos fallidos por equipo cada 5 minutos.
const MAX_FALLIDOS = 10;
const VENTANA_FALLIDOS_MS = 5 * 60 * 1000;
const fallidos = new Map(); // IP -> { cantidad, desde }

function demasiadosFallidos(ip) {
  const f = fallidos.get(ip);
  if (!f) return false;
  if (Date.now() - f.desde > VENTANA_FALLIDOS_MS) { fallidos.delete(ip); return false; }
  return f.cantidad >= MAX_FALLIDOS;
}

function anotarFallido(ip) {
  const f = fallidos.get(ip);
  if (f) f.cantidad++; else fallidos.set(ip, { cantidad: 1, desde: Date.now() });
}

async function rutaLogin(req, res) {
  const ip = req.socket.remoteAddress;
  if (demasiadosFallidos(ip)) {
    throw errorHttp(429, 'demasiados_intentos', 'Hubo demasiados intentos fallidos. Espere unos minutos y vuelva a intentar.');
  }
  const cuerpo = await leerJson(req, 4096);
  const usuario = await auth.verificarClave(cuerpo && cuerpo.usuario, cuerpo && cuerpo.clave);
  if (!usuario) {
    anotarFallido(ip);
    throw errorHttp(401, 'credenciales', 'El usuario o la contraseña no coinciden. Revise los datos y vuelva a intentar.');
  }
  fallidos.delete(ip);
  log(`Sesion iniciada: ${usuario.usuario}`);
  responderJson(res, 200, { usuario: usuario.usuario, nombre: usuario.nombre }, { 'Set-Cookie': auth.cookieDeSesion(usuario) });
}

// ---------- Conversaciones ----------
const enCurso = new Map(); // "usuario/id" -> AbortController de la respuesta que se esta generando

/*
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
/*
 * Documento adjunto a un mensaje: { nombre, texto }. El navegador ya saco el texto del archivo
 * (PDF, Word o texto); al balanceador solo llega texto. Devuelve { nombre, caracteres, texto },
 * o null si el mensaje no trae documento.
 */
function leerAdjunto(adjunto) {
  if (adjunto === undefined || adjunto === null) return null;
  const invalido = () => errorHttp(400, 'adjunto_invalido', 'No se pudo leer el documento adjunto. Vuelva a adjuntarlo.');
  if (typeof adjunto !== 'object' || typeof adjunto.nombre !== 'string' || typeof adjunto.texto !== 'string') throw invalido();
  // Sin caracteres de control en el nombre; en el texto, saltos de linea normalizados y sin
  // espacios al final de cada linea ni mas de una linea en blanco seguida.
  const nombre = adjunto.nombre.replace(/\p{Cc}/gu, '').trim().slice(0, 120);
  const texto = adjunto.texto.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!nombre) throw invalido();
  if (!texto) throw errorHttp(400, 'adjunto_vacio', 'El documento no tiene texto que se pueda leer. Si es un escaneo o una imagen, no se puede usar.');
  if (texto.length > cfg.maxCaracteresAdjunto) {
    throw errorHttp(400, 'adjunto_grande', `El documento tiene ${texto.length} caracteres y el límite es ${cfg.maxCaracteresAdjunto} (unas 4 páginas). Adjunte una parte más corta.`);
  }
  return { nombre, caracteres: texto.length, texto };
}

async function rutaMensaje(req, res, sesion, id) {
  const cuerpo = await leerJson(req, 256 * 1024);
  const clave = `${sesion.usuario}/${id}`;
  if (enCurso.has(clave)) {
    throw errorHttp(409, 'en_curso', 'Esta conversación todavía tiene una respuesta en curso. Espere a que termine o deténgala.');
  }
  const conversacion = conversaciones.leer(sesion.usuario, id);
  if (!conversacion) throw errorHttp(404, 'no_encontrada', 'Esa conversación ya no existe.');

  if (cuerpo && cuerpo.reintentar === true) {
    // Se descarta la respuesta que quedo por la mitad y se responde otra vez la ultima consulta.
    const ultimo = conversacion.mensajes[conversacion.mensajes.length - 1];
    if (ultimo && ultimo.rol === 'asistente' && ultimo.incompleta) conversacion.mensajes.pop();
    const pendiente = conversacion.mensajes[conversacion.mensajes.length - 1];
    if (!pendiente || pendiente.rol !== 'usuario') {
      throw errorHttp(400, 'nada_para_reintentar', 'No hay ninguna consulta pendiente de respuesta en esta conversación.');
    }
  } else {
    const texto = cuerpo && typeof cuerpo.texto === 'string' ? cuerpo.texto.trim() : '';
    const adjunto = leerAdjunto(cuerpo && cuerpo.adjunto);
    if (!texto && !adjunto) throw errorHttp(400, 'mensaje_vacio', 'Escriba un mensaje antes de enviarlo.');
    if (texto.length > cfg.maxCaracteresMensaje) {
      throw errorHttp(400, 'mensaje_largo', `El mensaje supera los ${cfg.maxCaracteresMensaje} caracteres. Acórtelo y vuelva a enviarlo.`);
    }
    if (adjunto && !alan.entraEnContexto(sesion.nombre, { rol: 'usuario', texto, adjunto })) {
      throw errorHttp(400, 'adjunto_grande', 'El documento y el mensaje juntos superan lo que el modelo puede leer en una consulta. Acorte el mensaje o adjunte un documento más corto.');
    }
    conversaciones.agregarMensajeUsuario(conversacion, texto, adjunto);
  }
  conversaciones.guardar(sesion.usuario, conversacion);

  const recibida = Date.now();
  const consulta = {
    mensajes: alan.armarMensajes(sesion.nombre, conversacion.mensajes),
    maxTokens: alan.maxTokens,
    temperatura: alan.temperatura,
  };
  let respuesta = '';
  let tokensRecibidos = 0;
  const enviar = (evento) => res.write(`data: ${JSON.stringify(evento)}\n\n`);
  const datosNodo = (nodo) => ({ nodo: nodo.id, numero: nodo.numero, gpu: nodo.info.gpu });
  const abrir = (nodo) => {
    if (res.headersSent) return;
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', ...CABECERAS_SEGURIDAD });
    enviar({ tipo: 'inicio', ...datosNodo(nodo) });
  };
  // Guarda la respuesta de Alan, salvo que hayan eliminado la conversacion mientras tanto.
  const guardarRespuesta = (extra) => {
    if (!conversaciones.leer(sesion.usuario, id)) return;
    conversacion.mensajes.push({ rol: 'asistente', texto: respuesta, fecha: new Date().toISOString(), ...extra });
    conversaciones.guardar(sesion.usuario, conversacion);
  };
  const registrar = (resultado, e) => consultas.registrar({
    usuario: sesion.usuario,
    conversacion: id,
    nodo: e && e.nodo ? e.nodo.id : null,
    numero: e && e.nodo ? e.nodo.numero : null,
    gpu: e && e.nodo ? e.nodo.info.gpu : null,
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
  const control = new AbortController();
  enCurso.set(clave, control);
  res.on('close', () => { if (!res.writableEnded) control.abort(); });

  try {
    const r = await atender(consulta, {
      alInicio: abrir,
      alTexto: (texto) => { respuesta += texto; tokensRecibidos++; enviar({ tipo: 'texto', texto }); },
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
    enviar({ tipo: 'fin', ...datos, fecha: new Date().toISOString(), titulo: conversacion.titulo });
    res.end();
    log(`Consulta OK | ${sesion.usuario} | nodo "${r.nodo.id}" | peso ${r.peso} | ${r.tokensEntrada} + ${r.tokensSalida} tokens | `
      + `primer token ${r.msPrimerToken} ms | total ${r.msTotal} ms | ${r.tokensPorSegundo} t/s`
      + (r.intentos > 1 ? ` | ${r.intentos} intentos` : ''));
  } catch (e) {
    const incompleta = (motivo) => ({ incompleta: true, motivo, ...(e.nodo ? datosNodo(e.nodo) : {}) });
    if (e.codigo === 'cancelada') {
      if (respuesta) guardarRespuesta(incompleta('detenida'));
      registrar('cancelada', e);
      log(`Consulta cancelada | ${sesion.usuario}`);
      // Si la cancelo otro pedido (eliminar la conversacion), el navegador sigue esperando
      // esta respuesta: hay que cerrarla. Si el que se fue es el navegador, ya esta cerrada.
      if (!res.destroyed) {
        if (res.headersSent) res.end();
        else responderJson(res, 409, { error: 'cancelada', mensaje: 'La respuesta se canceló antes de empezar.' });
      }
      return;
    }
    if (res.headersSent) {
      // Fallo a mitad de la respuesta: no se reanuda. Lo recibido queda guardado como incompleto.
      guardarRespuesta(incompleta('cortada'));
      registrar('cortada', e);
      log(`Consulta CORTADA a mitad | ${sesion.usuario} | nodo "${e.nodo ? e.nodo.id : '?'}" | ${e.message}`);
      enviar({ tipo: 'error', codigo: 'cortada', mensaje: 'La respuesta se cortó porque el nodo dejó de responder. Puede generarla de nuevo.' });
      res.end();
      return;
    }
    const codigo = e.codigo || (e.consultaInvalida ? 'consulta_invalida' : 'error_del_nodo');
    registrar(codigo, e);
    log(`Consulta RECHAZADA | ${sesion.usuario} | ${codigo} | ${e.message}`);
    if (codigo === 'ocupado') {
      responderJson(res, 503, { error: codigo, mensaje: 'Todos los nodos están ocupados. Espere unos segundos y reintente.' }, { 'Retry-After': '5' });
    } else if (codigo === 'sin_nodos') {
      responderJson(res, 503, { error: codigo, mensaje: 'No hay nodos disponibles en este momento. Reintente en unos segundos.' }, { 'Retry-After': '5' });
    } else if (codigo === 'consulta_invalida') {
      responderJson(res, 400, { error: codigo, mensaje: 'El modelo no pudo procesar la consulta. Pruebe con un mensaje más corto o en una conversación nueva.' });
    } else {
      responderJson(res, 502, { error: codigo, mensaje: 'No se pudo obtener la respuesta. Reintente en unos segundos.' });
    }
  } finally {
    enCurso.delete(clave);
  }
}

async function rutaApi(req, res, url, sesion) {
  const ruta = url.pathname;
  const metodo = req.method;
  if (ruta === '/api/sesion' && metodo === 'GET') {
    return responderJson(res, 200, {
      usuario: sesion.usuario, nombre: sesion.nombre, asistente: cfg.alan.nombre,
      limites: { maxCaracteresMensaje: cfg.maxCaracteresMensaje, maxCaracteresAdjunto: cfg.maxCaracteresAdjunto },
    });
  }
  if (ruta === '/api/estado' && metodo === 'GET') return responderJson(res, 200, estadoDelCluster(url.searchParams));
  if (ruta === '/api/consumo' && metodo === 'GET') {
    const desde = Number(url.searchParams.get('desde'));
    const registrados = auth.listarUsuarios().map((u) => ({ usuario: u.usuario, nombre: u.nombre }));
    return responderJson(res, 200, { ahora: Date.now(), ...consultas.resumir(Number.isFinite(desde) && desde > 0 ? desde : 0, registrados) });
  }
  if (ruta === '/api/conversaciones' && metodo === 'GET') {
    return responderJson(res, 200, { conversaciones: conversaciones.listar(sesion.usuario) });
  }
  if (ruta === '/api/conversaciones' && metodo === 'POST') {
    return responderJson(res, 201, conversaciones.crear(sesion.usuario));
  }
  const partes = /^\/api\/conversaciones\/([a-f0-9]{16})(\/mensajes)?$/.exec(ruta);
  if (partes) {
    const id = partes[1];
    if (partes[2]) {
      if (metodo === 'POST') return rutaMensaje(req, res, sesion, id);
    } else if (metodo === 'GET') {
      // La carpeta sale del usuario de la sesion: nadie abre conversaciones de otro (RF-03).
      const conversacion = conversaciones.leer(sesion.usuario, id);
      if (!conversacion) throw errorHttp(404, 'no_encontrada', 'Esa conversación ya no existe.');
      return responderJson(res, 200, { ...conversaciones.paraLaWeb(conversacion), enCurso: enCurso.has(`${sesion.usuario}/${id}`) });
    } else if (metodo === 'DELETE') {
      const control = enCurso.get(`${sesion.usuario}/${id}`);
      if (control) control.abort();
      if (!conversaciones.eliminar(sesion.usuario, id)) throw errorHttp(404, 'no_encontrada', 'Esa conversación ya no existe.');
      return responderJson(res, 200, { ok: true });
    }
  }
  throw errorHttp(404, 'no_encontrado', 'No existe esa ruta.');
}

// ---------- Servidor ----------
async function atenderPedido(req, res) {
  let url;
  try { url = new URL(req.url, 'http://balanceador'); } catch { throw errorHttp(400, 'pedido_invalido', 'La dirección no es válida.'); }
  const ruta = url.pathname;
  const metodo = req.method;

  if (metodo === 'POST' && ruta === '/api/nodos/latido') return rutaLatido(req, res);

  if (ruta.startsWith('/api/')) {
    if (metodo !== 'GET' && !mismoOrigen(req)) throw errorHttp(403, 'origen_no_permitido', 'El pedido no viene de la web de Alan.');
    if (metodo === 'POST' && ruta === '/api/login') return rutaLogin(req, res);
    if (metodo === 'POST' && ruta === '/api/logout') return responderJson(res, 200, { ok: true }, { 'Set-Cookie': auth.cookieDeCierre() });
    const sesion = auth.sesionDe(req);
    if (!sesion) throw errorHttp(401, 'sin_sesion', 'La sesión venció. Inicie sesión de nuevo.');
    return rutaApi(req, res, url, sesion);
  }

  if (metodo !== 'GET') throw errorHttp(405, 'metodo_no_permitido', 'Método no permitido.');
  const sesion = auth.sesionDe(req);
  if (sesion && ruta === '/login.html') return redirigir(res, '/');
  if (!sesion && !SIN_SESION.has(ruta)) return redirigir(res, '/login.html');
  return servirEstatico(res, ruta);
}

const servidor = http.createServer((req, res) => {
  atenderPedido(req, res).catch((e) => {
    if (!e.estadoHttp) log(`ERROR interno en ${req.method} ${req.url}: ${e.stack || e.message}`);
    if (res.headersSent) { res.end(); return; }
    if (e.estadoHttp) responderJson(res, e.estadoHttp, { error: e.codigo, mensaje: e.message });
    else responderJson(res, 500, { error: 'error_interno', mensaje: 'El balanceador tuvo un error interno. Reintente en unos segundos.' });
  });
});

servidor.on('error', (e) => {
  if (e.code === 'EADDRINUSE') log(`ERROR: el puerto ${cfg.puerto} ya esta en uso. Hay otro balanceador abierto?`);
  else log(`ERROR: no se pudo abrir el puerto ${cfg.puerto} (${e.code || e.message})`);
  process.exit(1);
});

function apagar() {
  log('Apagando balanceador...');
  servidor.close();
  setTimeout(() => { db.cerrar(); process.exit(0); }, 300);
}
process.on('SIGINT', apagar);
process.on('SIGTERM', apagar);

async function iniciar() {
  log(`Base de datos: ${cfg.rutaDb}`);
  // Base nueva y datos de la version anterior (JSON en datos/): se importan.
  if (auth.listarUsuarios().length === 0 && migracion.hayDatosViejos()) {
    const c = migracion.migrar();
    auth.cargarUsuarios();
    log(`Se importaron los datos viejos de ${cfg.dirDatosJson}: ${migracion.describir(c)}`);
  }
  // La primera vez no hay usuarios: se crean los de prueba con sus conversaciones (RF-02).
  if (auth.listarUsuarios().length === 0) {
    const creados = await sembrar();
    log(`Primera vez: se crearon ${creados.length} usuarios de prueba en ${cfg.rutaDb}`);
    for (const u of creados) log(`  usuario: ${u.usuario.padEnd(10)} contrasena: ${u.clave}`);
  }
  servidor.listen(cfg.puerto, '0.0.0.0', () => {
    log(`Balanceador de Alan v${VERSION} en http://localhost:${cfg.puerto}`);
    log(`Se aceptan nodos con: ${cfg.modelo} | llama.cpp ${cfg.llamaTag} | contexto ${cfg.contextoPorConsulta}`);
    log('Esperando latidos de los nodos...');
  });
}

iniciar().catch((e) => { log(`ERROR: no se pudo iniciar el balanceador: ${e.stack || e.message}`); process.exit(1); });
