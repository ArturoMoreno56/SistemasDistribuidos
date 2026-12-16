'use strict';
/*
 * probar-balanceador.js - Pruebas automaticas del balanceador, sin GPU.
 *
 * Levanta un balanceador en el puerto 3999, con una base SQLite temporal, y nodos
 * simulados (nodo-simulado.js). Revisa:
 *   - login, sesion, aislamiento entre usuarios, conversaciones, contexto y persistencia
 *   - alta y baja de nodos, rechazo por version distinta
 *   - streaming, reparto por carga relativa, slots, cola y 503
 *   - reintento antes del primer token, fallo a mitad, cancelacion
 *   - estado detallado para el monitoreo y registro de consultas en la base
 *   - importacion de los datos viejos en JSON
 *
 * Uso:  node pruebas/probar-balanceador.js      (o  npm test  dentro de balanceador/)
 * No toca al balanceador real (puerto 3000), ni su base (la del .env), ni a los nodos reales.
 */

const assert = require('assert');
// Tamanos de las pruebas de contexto y documentos, sacados de la configuracion real
const CONTEXTO = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'cluster.json'), 'utf8')).contextoPorConsulta;
const MAX_ADJUNTO = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'config', 'balanceador.json'), 'utf8')).maxCaracteresAdjunto;
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { crearNodoSimulado } = require('./nodo-simulado');

const PUERTO = 3999;
const BASE = `http://127.0.0.1:${PUERTO}`;
const DIR = path.resolve(__dirname, '..');
const DATOS = path.join(os.tmpdir(), `alan-prueba-datos-${process.pid}`);
const RUTA_DB = path.join(DATOS, 'alan.db');

// Lee la base de prueba directamente (solo lectura; el balanceador sigue escribiendo).
function consultarDb(texto, ...parametros) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(RUTA_DB, { readOnly: true });
  try { return db.prepare(texto).all(...parametros).map((f) => ({ ...f })); } finally { db.close(); }
}
const CAMPOS_CONSULTA = 'fecha, usuario, conversacion, nodo, numero, gpu, tokensEntrada, tokensSalida, tokensPorSegundo, '
  + 'msPrimerToken, msTotal, intentos, motivoFin, peso, resultado, modelo';

// Tiempos cortos para que las pruebas no tarden. La expiracion queda en los 10 s reales.
const CONFIG_PRUEBA = {
  maxCola: 1,
  esperaMaxColaMs: 5000,
  timeoutConexionMs: 1000,
  timeoutPrimerTokenMs: 1500,
  timeoutInactividadMs: 1500,
  penalizacionMs: 2500,
  esperaContinuarMs: 1000,
  muestreoMs: 300,
  minimoEnModeloMs: 1500,
  volverAlBaseTrasMs: 2500,
  escalarTrasMs: 1000,
  cederTrasMs: 1000,
  ocupacionParaSumar: 0.5,
  maxCambioModeloMs: 5000,
};

// Los usuarios que crea el balanceador la primera vez (scripts/semilla.js)
const CLAVES = { admin1: 'admin123', admin2: 'admin123', admin3: 'admin123' };
const TEXTO_5 = 'señor p2 p3 p4 p5 '; // lo que genera el nodo simulado para 5 tokens

const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

async function esperar(condicion, descripcion, ms = 5000) {
  const limite = Date.now() + ms;
  for (;;) {
    const valor = await condicion();
    if (valor) return valor;
    if (Date.now() > limite) throw new Error(`no se cumplio a tiempo: ${descripcion}`);
    await pausa(40);
  }
}

let sesionAdmin1 = ''; // cookie; es la que usan las pruebas que no dicen otra cosa

// Pedido a la API. Devuelve { estadoHttp, cuerpo, cabeceras }.
async function api(ruta, opciones = {}) {
  const cabeceras = { ...(opciones.cabeceras || {}) };
  const cookie = opciones.cookie === undefined ? sesionAdmin1 : opciones.cookie;
  if (cookie) cabeceras.Cookie = cookie;
  let body;
  if (opciones.crudo !== undefined) body = opciones.crudo;
  else if (opciones.cuerpo !== undefined) body = JSON.stringify(opciones.cuerpo);
  if (body !== undefined) cabeceras['Content-Type'] = 'application/json';
  const r = await fetch(BASE + ruta, { method: opciones.metodo || 'GET', headers: cabeceras, body, redirect: 'manual' });
  const texto = await r.text();
  let cuerpo = texto;
  try { cuerpo = JSON.parse(texto); } catch { /* no era JSON */ }
  return { estadoHttp: r.status, cuerpo, cabeceras: r.headers };
}

async function iniciarSesion(usuario, clave = CLAVES[usuario]) {
  const r = await api('/api/login', { metodo: 'POST', cuerpo: { usuario, clave }, cookie: '' });
  const cookie = (r.cabeceras.get('set-cookie') || '').split(';')[0];
  return { ...r, cookie };
}

async function estado(consulta = '') { return (await api(`/api/estado${consulta}`)).cuerpo; }
async function nodoEnEstado(id) { return (await estado()).nodos.find((n) => n.id === id); }

async function crearConversacion(cookie) {
  const r = await api('/api/conversaciones', { metodo: 'POST', cookie });
  assert.strictEqual(r.estadoHttp, 201);
  return r.cuerpo.id;
}

/*
 * Envia un mensaje y junta los eventos de la respuesta. Opciones:
 *   conversacion  id (si falta, se crea una nueva)
 *   texto         mensaje ("hola" si falta)
 *   tokens        cuantos tokens tiene que generar el nodo simulado (5 si falta)
 *   adjunto       documento adjunto { nombre, texto } (opcional)
 *   reintentar    true para pedir de nuevo la respuesta pendiente
 *   modelo        id del modelo pedido ("rapido", "avanzado"; si falta, el por defecto)
 *   cookie, senal, alEvento
 */
async function chat(opciones = {}) {
  const cookie = opciones.cookie === undefined ? sesionAdmin1 : opciones.cookie;
  const conversacion = opciones.conversacion || await crearConversacion(cookie);
  let cuerpo;
  if (opciones.reintentar) cuerpo = { reintentar: true };
  else {
    cuerpo = { texto: (opciones.texto ?? 'hola') + (opciones.tokens ? ` tokens:${opciones.tokens}` : '') };
    if (opciones.adjunto !== undefined) cuerpo.adjunto = opciones.adjunto;
  }
  if (opciones.modelo !== undefined) cuerpo.modelo = opciones.modelo;
  const r = await fetch(`${BASE}/api/conversaciones/${conversacion}/mensajes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(cuerpo),
    signal: opciones.senal,
  });
  if (r.status !== 200) return { estadoHttp: r.status, cuerpo: await r.json(), conversacion };
  const eventos = [];
  let texto = '';
  let pendiente = '';
  const decodificador = new TextDecoder();
  for await (const trozo of r.body) {
    pendiente += decodificador.decode(trozo, { stream: true });
    let fin;
    while ((fin = pendiente.indexOf('\n\n')) >= 0) {
      const linea = pendiente.slice(0, fin);
      pendiente = pendiente.slice(fin + 2);
      if (!linea.startsWith('data: ')) continue;
      const evento = JSON.parse(linea.slice(6));
      eventos.push(evento);
      if (evento.tipo === 'texto') texto += evento.texto;
      if (opciones.alEvento) opciones.alEvento(evento);
    }
  }
  return {
    estadoHttp: 200,
    conversacion,
    eventos,
    texto,
    fin: eventos.find((e) => e.tipo === 'fin'),
    error: eventos.find((e) => e.tipo === 'error'),
  };
}

async function leerConversacion(id, cookie) { return api(`/api/conversaciones/${id}`, { cookie }); }

let aprobadas = 0;
const fallidas = [];
async function prueba(nombre, fn) {
  try {
    await fn();
    aprobadas++;
    console.log(`  [OK]    ${nombre}`);
  } catch (e) {
    fallidas.push(nombre);
    console.log(`  [FALLA] ${nombre}\n          ${String(e.message).split('\n').join('\n          ')}`);
  }
}

async function principal() {
  const rutaConfig = path.join(os.tmpdir(), `alan-prueba-balanceador-${process.pid}.json`);
  fs.writeFileSync(rutaConfig, JSON.stringify(CONFIG_PRUEBA));
  let salida = '';
  let balanceador;
  const arrancar = (extra = {}) => {
    balanceador = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'servidor.js'], {
      cwd: DIR,
      // ALAN_DB y ALAN_DATOS_JSON definidos aca ganan sobre los del .env: nunca se toca la base real.
      env: {
        ...process.env, PUERTO: String(PUERTO), BALANCEADOR_CONFIG: rutaConfig,
        ALAN_DB: RUTA_DB, ALAN_DATOS_JSON: path.join(DATOS, 'sin-datos-viejos'), ...extra,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    balanceador.stdout.on('data', (t) => { salida += t; });
    balanceador.stderr.on('data', (t) => { salida += t; });
  };
  arrancar();
  const leerRegistro = () => consultarDb(`SELECT ${CAMPOS_CONSULTA} FROM consultas ORDER BY id`);

  const simulados = [];
  const crear = async (opciones) => {
    const n = await crearNodoSimulado({
      coordinador: BASE, intervaloLatidoMs: 300, palabras: 5, ...opciones,
    }).iniciar();
    simulados.push(n);
    return n;
  };
  let A; // rapido: 100 t/s, 2 slots
  let B; // lento:   40 t/s, 1 slot
  let sesionAdmin2 = '';

  // Cuando los dos estan libres y sin penalizar
  const reposo = () => esperar(async () => {
    const e = await estado();
    return e.balanceador.enCola === 0 && e.nodos.length === 2
      && e.nodos.every((n) => n.estado === 'listo' && !n.penalizado && n.activas === 0);
  }, 'los dos nodos libres y listos', 8000);

  try {
    await esperar(() => fetch(`${BASE}/api/sesion`).then(() => true, () => false), 'el balanceador arranca', 10000);
    console.log('\nPruebas del balanceador (con nodos simulados)\n');

    // ---------- Usuarios y sesion ----------
    await prueba('sin sesion: la API responde 401 y las paginas llevan al login (RNF-08)', async () => {
      for (const ruta of ['/api/estado', '/api/sesion', '/api/conversaciones', '/api/consumo']) {
        const r = await api(ruta, { cookie: '' });
        assert.strictEqual(r.estadoHttp, 401, ruta);
        assert.strictEqual(r.cuerpo.error, 'sin_sesion');
      }
      for (const ruta of ['/', '/nodos', '/consumo', '/js/vistas/chat.js', '/js/vistas/consumo.js', '/css/vistas/chat.css', '/cualquier-cosa']) {
        const r = await api(ruta, { cookie: '' });
        assert.strictEqual(r.estadoHttp, 302, ruta);
        assert.strictEqual(r.cabeceras.get('location'), '/login');
      }
      for (const ruta of ['/login', '/css/base.css', '/css/vistas/login.css', '/js/vistas/login.js', '/js/comun/tema.js', '/favicon.svg']) {
        assert.strictEqual((await api(ruta, { cookie: '' })).estadoHttp, 200, ruta);
      }
      assert.strictEqual((await api('/api/conversaciones', { metodo: 'POST', cookie: '' })).estadoHttp, 401);
    });

    await prueba('login: clave incorrecta 401, clave correcta entrega la sesion (RF-01)', async () => {
      const mal = await iniciarSesion('admin1', 'otra-clave');
      assert.strictEqual(mal.estadoHttp, 401);
      assert.strictEqual(mal.cuerpo.error, 'credenciales');
      assert.strictEqual(mal.cookie, '');
      assert.strictEqual((await iniciarSesion('nadie', 'x')).estadoHttp, 401);
      assert.strictEqual((await api('/api/login', { metodo: 'POST', crudo: 'no es json', cookie: '' })).estadoHttp, 400);

      const bien = await iniciarSesion('admin1');
      assert.strictEqual(bien.estadoHttp, 200);
      assert.deepStrictEqual(bien.cuerpo, { usuario: 'admin1', nombre: 'Admin 1' });
      assert.match(bien.cabeceras.get('set-cookie'), /HttpOnly/);
      sesionAdmin1 = bien.cookie;
      const s = await api('/api/sesion');
      assert.deepStrictEqual(s.cuerpo, {
        usuario: 'admin1', nombre: 'Admin 1', asistente: 'Alan',
        limites: { maxCaracteresMensaje: 8000, maxCaracteresAdjunto: MAX_ADJUNTO },
      });
      // Mayusculas y espacios en el nombre de usuario no impiden entrar
      assert.strictEqual((await iniciarSesion(' ADMIN1 ', CLAVES.admin1)).estadoHttp, 200);
    });

    await prueba('una cookie alterada o vencida no sirve; cerrar sesion la borra (RF-04)', async () => {
      const [datos, firma] = sesionAdmin1.split('=')[1].split('.');
      const deOtro = Buffer.from(JSON.stringify({ u: 'admin2', exp: Date.now() + 3600000 })).toString('base64url');
      assert.strictEqual((await api('/api/sesion', { cookie: `alan_sesion=${deOtro}.${firma}` })).estadoHttp, 401);
      assert.strictEqual((await api('/api/sesion', { cookie: `alan_sesion=${datos}.${firma.slice(0, -2)}xx` })).estadoHttp, 401);
      assert.strictEqual((await api('/api/sesion', { cookie: `alan_sesion=${datos}` })).estadoHttp, 401);
      const salir = await api('/api/logout', { metodo: 'POST' });
      assert.strictEqual(salir.estadoHttp, 200);
      assert.match(salir.cabeceras.get('set-cookie'), /alan_sesion=;.*Max-Age=0/);
      // Con sesion, la pagina de login lleva al chat
      const r = await api('/login');
      assert.strictEqual(r.estadoHttp, 302);
      assert.strictEqual(r.cabeceras.get('location'), '/');
    });

    await prueba('un pedido que cambia datos desde otro sitio web se rechaza (403)', async () => {
      const ajeno = await api('/api/conversaciones', { metodo: 'POST', cabeceras: { Origin: 'http://sitio-ajeno.example' } });
      assert.strictEqual(ajeno.estadoHttp, 403);
      const propio = await api('/api/conversaciones', { metodo: 'POST', cabeceras: { Origin: BASE } });
      assert.strictEqual(propio.estadoHttp, 201);
      assert.strictEqual((await api(`/api/conversaciones/${propio.cuerpo.id}`, { metodo: 'DELETE' })).estadoHttp, 200);
    });

    await prueba('usuarios de prueba con conversaciones de ejemplo; las contrasenas se guardan con hash (RF-02, RNF-07)', async () => {
      const lista = (await api('/api/conversaciones')).cuerpo.conversaciones;
      assert.strictEqual(lista.length, 2);
      assert.ok(lista.every((c) => c.titulo && c.mensajes >= 2));
      const completa = (await leerConversacion(lista[0].id)).cuerpo;
      assert.strictEqual(completa.mensajes[0].rol, 'usuario');
      assert.strictEqual(completa.mensajes[1].rol, 'asistente');
      const guardados = consultarDb('SELECT * FROM usuarios');
      assert.strictEqual(guardados.length, 3);
      assert.ok(guardados.every((u) => /^[a-f0-9]{128}$/.test(u.hash) && /^[a-f0-9]{32}$/.test(u.sal)), 'hash y sal de scrypt');
      const texto = JSON.stringify(guardados);
      for (const clave of Object.values(CLAVES)) assert.ok(!texto.includes(clave), 'la tabla usuarios no puede tener contrasenas en claro');
    });

    await prueba('aislamiento: un usuario no ve, ni usa, ni borra las conversaciones de otro (RF-03)', async () => {
      sesionAdmin2 = (await iniciarSesion('admin2')).cookie;
      const deAdmin1 = (await api('/api/conversaciones')).cuerpo.conversaciones;
      const deAdmin2 = (await api('/api/conversaciones', { cookie: sesionAdmin2 })).cuerpo.conversaciones;
      assert.strictEqual(deAdmin2.length, 2);
      assert.ok(!deAdmin2.some((c) => deAdmin1.some((x) => x.id === c.id)));
      const ajena = deAdmin1[0].id;
      assert.strictEqual((await leerConversacion(ajena, sesionAdmin2)).estadoHttp, 404);
      assert.strictEqual((await api(`/api/conversaciones/${ajena}`, { metodo: 'DELETE', cookie: sesionAdmin2 })).estadoHttp, 404);
      const r = await chat({ conversacion: ajena, cookie: sesionAdmin2 });
      assert.strictEqual(r.estadoHttp, 404);
      assert.strictEqual((await leerConversacion(ajena)).estadoHttp, 200, 'la conversacion de admin1 sigue intacta');
    });

    // ---------- Nodos ----------
    await prueba('sin nodos: la consulta devuelve 503 "sin_nodos" y el mensaje queda guardado para reintentar', async () => {
      assert.deepStrictEqual((await estado()).nodos, []);
      const r = await chat({ texto: 'mensaje sin nodos' });
      assert.strictEqual(r.estadoHttp, 503);
      assert.strictEqual(r.cuerpo.error, 'sin_nodos');
      const c = (await leerConversacion(r.conversacion)).cuerpo;
      assert.strictEqual(c.mensajes.length, 1);
      assert.strictEqual(c.mensajes[0].texto, 'mensaje sin nodos');
      assert.strictEqual(c.titulo, 'mensaje sin nodos');
      await api(`/api/conversaciones/${r.conversacion}`, { metodo: 'DELETE' });
    });

    await prueba('alta automatica: los nodos aparecen con su primer latido y reciben su numero (RF-21)', async () => {
      A = await crear({ id: 'simA', puerto: 18081, tps: 100, paralelo: 2 });
      await esperar(() => nodoEnEstado('simA'), 'simA en la lista');
      B = await crear({ id: 'simB', puerto: 18082, tps: 40, paralelo: 1, amd: true });
      await reposo();
      const a = await nodoEnEstado('simA');
      const b = await nodoEnEstado('simB');
      assert.strictEqual(a.paralelo, 2);
      assert.strictEqual(a.tokensPorSegundo, 100);
      assert.strictEqual(a.urlInferencia, 'http://127.0.0.1:18081');
      assert.strictEqual(a.numero, 1);
      assert.strictEqual(b.numero, 2);
      assert.strictEqual(typeof a.metricas.temperaturaC, 'number');
      assert.strictEqual(b.metricas.temperaturaC, null, 'un nodo sin sensor de temperatura envia null');
      assert.strictEqual(b.metricas.vramTotalMB, 12288);
    });

    await prueba('rechazo de un nodo con otra version de llama.cpp u otro modelo (RNF-13)', async () => {
      const C = await crear({ id: 'simC', puerto: 18083, llamaTag: 'b00001' });
      const e = await esperar(async () => {
        const x = await estado();
        return x.rechazados.some((r) => r.id === 'simC') && x;
      }, 'simC aparece como rechazado');
      assert.ok(!e.nodos.some((n) => n.id === 'simC'), 'simC no tiene que estar en la lista de nodos');
      assert.strictEqual(C.ultimoLatido.estadoHttp, 409);
      assert.match(C.ultimoLatido.cuerpo.error, /version de llama\.cpp distinta/);
      await C.cerrar();
      const D = await crear({ id: 'simD', puerto: 18084, modelo: 'otro-modelo.gguf' });
      await D.latir();
      assert.strictEqual(D.ultimoLatido.estadoHttp, 409);
      assert.match(D.ultimoLatido.cuerpo.error, /modelo distinto/);
      await D.cerrar();
    });

    await prueba('latidos y pedidos mal formados devuelven 400 o 404, sin romper nada', async () => {
      const post = (ruta, crudo) => api(ruta, { metodo: 'POST', crudo });
      assert.strictEqual((await post('/api/nodos/latido', '{}')).estadoHttp, 400);
      assert.strictEqual((await post('/api/nodos/latido', 'esto no es json')).estadoHttp, 400);
      const id = await crearConversacion(sesionAdmin1);
      const vacio = await post(`/api/conversaciones/${id}/mensajes`, '{"texto":"   "}');
      assert.strictEqual(vacio.estadoHttp, 400);
      assert.strictEqual(vacio.cuerpo.error, 'mensaje_vacio');
      assert.strictEqual((await post(`/api/conversaciones/${id}/mensajes`, '{}')).estadoHttp, 400);
      assert.strictEqual((await post(`/api/conversaciones/${id}/mensajes`, 'no es json')).estadoHttp, 400);
      const largo = await post(`/api/conversaciones/${id}/mensajes`, JSON.stringify({ texto: 'x'.repeat(8001) }));
      assert.strictEqual(largo.cuerpo.error, 'mensaje_largo');
      const nada = await post(`/api/conversaciones/${id}/mensajes`, '{"reintentar":true}');
      assert.strictEqual(nada.cuerpo.error, 'nada_para_reintentar');
      assert.strictEqual((await leerConversacion(id)).cuerpo.mensajes.length, 0, 'un pedido invalido no guarda nada');
      assert.strictEqual((await post('/api/conversaciones/0000000000000000/mensajes', '{"texto":"hola"}')).estadoHttp, 404);
      assert.strictEqual((await post('/api/conversaciones/..%2f..%2fusuarios/mensajes', '{"texto":"hola"}')).estadoHttp, 404);
      assert.strictEqual((await api('/api/no-existe')).estadoHttp, 404);
      assert.strictEqual((await api(`/api/conversaciones/${id}`, { metodo: 'DELETE' })).estadoHttp, 200);
    });

    // ---------- Chat ----------
    await prueba('consulta simple: streaming completo, tildes, datos de uso y nodo que atendio (RF-05, RF-06)', async () => {
      const r = await chat();
      assert.strictEqual(r.estadoHttp, 200);
      assert.strictEqual(r.texto, TEXTO_5);
      assert.strictEqual(r.eventos[0].tipo, 'inicio');
      assert.strictEqual(r.eventos[0].numero, 1);
      assert.strictEqual(r.fin.nodo, 'simA', 'con los dos libres tiene que ir al mas rapido');
      assert.strictEqual(r.fin.numero, 1);
      assert.match(r.fin.gpu, /GPU simulada/);
      assert.strictEqual(r.fin.tokensSalida, 5);
      assert.strictEqual(r.fin.tokensPorSegundo, 100);
      assert.strictEqual(r.fin.intentos, 1);
      assert.strictEqual(r.fin.titulo, 'hola');
      assert.ok(r.fin.msPrimerToken >= 0 && r.fin.msTotal >= r.fin.msPrimerToken);
    });

    await prueba('Alan: el balanceador agrega el prompt de mayordomo con el nombre del usuario (RF-11 a RF-13)', async () => {
      await chat({ texto: 'buen dia' });
      const pedido = A.ultimoPedido;
      assert.strictEqual(pedido.messages[0].role, 'system');
      assert.match(pedido.messages[0].content, /Eres Alan, el mayordomo/);
      assert.match(pedido.messages[0].content, /señor Admin 1/);
      assert.ok(!pedido.messages[0].content.includes('{nombre}'));
      assert.strictEqual(pedido.max_tokens, 2048); // mensaje corto: el maximo de config/alan.json
      assert.strictEqual(pedido.temperature, 0.7);
      assert.ok(!pedido.messages[0].content.includes('GUÍA PARA ESCRIBIR DOCUMENTOS'), 'un saludo no lleva la guia de documentos');
      await chat({ texto: 'Hazme un informe en PDF sobre la energia solar' });
      assert.match(A.ultimoPedido.messages[0].content, /GUÍA PARA ESCRIBIR DOCUMENTOS/, 'un pedido de documento lleva la guia');
      await chat({ texto: 'buen dia', cookie: sesionAdmin2 });
      assert.match(A.ultimoPedido.messages[0].content, /señor Admin 2/);
    });

    await prueba('contexto y persistencia: cada consulta lleva el historial y todo queda guardado (RF-07, RF-08, RF-09)', async () => {
      const uno = await chat({ texto: 'primera pregunta' });
      const dos = await chat({ conversacion: uno.conversacion, texto: 'segunda pregunta' });
      assert.strictEqual(dos.estadoHttp, 200);
      assert.deepStrictEqual(A.ultimoPedido.messages.slice(1), [
        { role: 'user', content: 'primera pregunta' },
        { role: 'assistant', content: TEXTO_5 },
        { role: 'user', content: 'segunda pregunta' },
      ]);
      const c = (await leerConversacion(uno.conversacion)).cuerpo;
      assert.strictEqual(c.titulo, 'primera pregunta');
      assert.deepStrictEqual(c.mensajes.map((m) => m.rol), ['usuario', 'asistente', 'usuario', 'asistente']);
      assert.strictEqual(c.mensajes[3].texto, TEXTO_5);
      assert.strictEqual(c.mensajes[3].nodo, 'simA');
      assert.strictEqual(c.mensajes[3].numero, 1);
      assert.strictEqual(c.mensajes[3].tokensSalida, 5);
      assert.ok(!c.mensajes[3].incompleta);
      // En la base: la conversacion es del usuario y tiene una fila por mensaje, en orden
      assert.deepStrictEqual(consultarDb('SELECT usuario FROM conversaciones WHERE id = ?', uno.conversacion), [{ usuario: 'admin1' }]);
      const filas = consultarDb('SELECT orden, rol FROM mensajes WHERE conversacion = ? ORDER BY orden', uno.conversacion);
      assert.deepStrictEqual(filas.map((f) => `${f.orden}:${f.rol}`), ['0:usuario', '1:asistente', '2:usuario', '3:asistente']);
      // Es la primera de la lista y otra conversacion no se mezcla con esta
      const lista = (await api('/api/conversaciones')).cuerpo.conversaciones;
      assert.strictEqual(lista[0].id, uno.conversacion);
      assert.strictEqual(lista[0].mensajes, 4);
      await chat({ texto: 'otra conversacion' });
      assert.strictEqual(A.ultimoPedido.messages.length, 2, 'una conversacion nueva no arrastra el historial de otra');
    });

    await prueba(`una conversacion larga se recorta para no pasar el contexto de ${CONTEXTO} tokens`, async () => {
      const id = await crearConversacion(sesionAdmin1);
      for (let i = 1; i <= 4; i++) await chat({ conversacion: id, texto: `mensaje ${i} ${'x'.repeat(Math.round(CONTEXTO * 0.75))}` });
      const enviados = A.ultimoPedido.messages;
      const caracteres = enviados.reduce((s, m) => s + m.content.length, 0);
      assert.ok(caracteres / 3 < CONTEXTO - 700, `se enviaron ${caracteres} caracteres`);
      assert.strictEqual(enviados[0].role, 'system');
      assert.strictEqual(enviados[1].role, 'user', 'despues del prompt tiene que venir un mensaje del usuario');
      assert.match(enviados[enviados.length - 1].content, /^mensaje 4 /, 'el ultimo mensaje siempre va');
      assert.ok(!enviados.some((m) => m.content.startsWith('mensaje 1 ')), 'el mas viejo queda afuera');
      assert.strictEqual((await leerConversacion(id)).cuerpo.mensajes.length, 8, 'en disco se conserva todo');
      await api(`/api/conversaciones/${id}`, { metodo: 'DELETE' });
    });

    await prueba('documento adjunto: llega al nodo antes del pedido, se guarda y sigue en las preguntas siguientes', async () => {
      const documento = 'Informe de prueba. El presupuesto del club es de 120 mil.\r\n\r\n\r\n\r\nSegunda parte.   \nFin.';
      const uno = await chat({ texto: '¿Cuál es el presupuesto?', adjunto: { nombre: 'informe.docx', texto: documento } });
      assert.strictEqual(uno.estadoHttp, 200);
      const ultimo = A.ultimoPedido.messages[A.ultimoPedido.messages.length - 1];
      assert.strictEqual(ultimo.role, 'user');
      assert.match(ultimo.content, /^Documento adjunto: "informe\.docx"\n<<<\nInforme de prueba\./);
      assert.match(ultimo.content, /120 mil\.\n\nSegunda parte\.\nFin\.\n>>>\n\n¿Cuál es el presupuesto\?$/, 'texto normalizado y el pedido al final');
      // El navegador recibe nombre y largo, no el texto del documento
      const c = (await leerConversacion(uno.conversacion)).cuerpo;
      assert.strictEqual(c.titulo, '¿Cuál es el presupuesto?');
      assert.deepStrictEqual(c.mensajes[0].adjunto, { nombre: 'informe.docx', caracteres: 78 });
      // En la base queda el texto, para las preguntas siguientes
      const datos = JSON.parse(consultarDb('SELECT datos FROM mensajes WHERE conversacion = ? AND orden = 0', uno.conversacion)[0].datos);
      assert.match(datos.adjunto.texto, /120 mil/);
      // Una pregunta despues: el documento sigue en el historial
      await chat({ conversacion: uno.conversacion, texto: '¿Y la segunda parte?' });
      assert.match(A.ultimoPedido.messages[1].content, /^Documento adjunto: "informe\.docx"/);
      assert.strictEqual(A.ultimoPedido.messages[A.ultimoPedido.messages.length - 1].content, '¿Y la segunda parte?');
      // Solo el documento, sin texto: se pide un resumen y el titulo es el nombre del archivo
      const solo = await chat({ texto: '', adjunto: { nombre: 'acta.pdf', texto: 'Acta de la reunion.' } });
      assert.strictEqual(solo.estadoHttp, 200);
      assert.match(A.ultimoPedido.messages[1].content, /\n\nResuma el documento adjunto\.$/);
      assert.strictEqual((await leerConversacion(solo.conversacion)).cuerpo.titulo, 'acta.pdf');
      // Un documento grande deja menos lugar para la respuesta, pero nunca menos de la reserva (700)
      const grande = await chat({ texto: 'resuma', adjunto: { nombre: 'g.txt', texto: 'palabra '.repeat(2400) } });
      assert.strictEqual(grande.estadoHttp, 200);
      assert.ok(A.ultimoPedido.max_tokens < 2048 && A.ultimoPedido.max_tokens >= 700, `max_tokens con documento grande: ${A.ultimoPedido.max_tokens}`);
    });

    await prueba('buscar conversaciones (titulo y mensajes, solo las propias) y leer un documento enviado', async () => {
      const uno = await chat({ texto: 'Consulta sobre el ferrocarril de Asuncion' });
      await chat({ texto: 'ferrocarril de admin2', cookie: sesionAdmin2 });
      const r = await api('/api/conversaciones/buscar?q=ferroCARRIL');
      assert.strictEqual(r.estadoHttp, 200);
      const ids = r.cuerpo.resultados.map((x) => x.id);
      assert.ok(ids.includes(uno.conversacion), 'encuentra la propia');
      const deAdmin2 = (await api('/api/conversaciones', { cookie: sesionAdmin2 })).cuerpo.conversaciones.map((c) => c.id);
      assert.ok(!ids.some((id) => deAdmin2.includes(id)), 'no encuentra las de otro usuario');
      assert.match(r.cuerpo.resultados.find((x) => x.id === uno.conversacion).fragmento, /ferrocarril/i);
      assert.deepStrictEqual((await api('/api/conversaciones/buscar?q=%25%25')).cuerpo.resultados, [], '%% no es comodin');
      assert.deepStrictEqual((await api('/api/conversaciones/buscar?q=a')).cuerpo.resultados, [], 'muy corta: nada');
      // Documento enviado: el texto completo solo por su ruta, y solo para el duenio
      const conDoc = await chat({ texto: 'resuma', adjunto: { nombre: 'nota.txt', texto: 'Texto completo del documento.' } });
      const leido = await api(`/api/conversaciones/${conDoc.conversacion}/adjuntos/0`);
      assert.deepStrictEqual(leido.cuerpo, { nombre: 'nota.txt', texto: 'Texto completo del documento.' });
      assert.strictEqual((await api(`/api/conversaciones/${conDoc.conversacion}/adjuntos/1`)).estadoHttp, 404, 'la respuesta no tiene documento');
      assert.strictEqual((await api(`/api/conversaciones/${conDoc.conversacion}/adjuntos/0`, { cookie: sesionAdmin2 })).estadoHttp, 404, 'otro usuario no lo ve');
    });

    await prueba('perfil: instrucciones propias (llegan al prompt despues de las de todos) y cambio de clave', async () => {
      const p = await api('/api/perfil', { cookie: sesionAdmin2 });
      assert.strictEqual(p.estadoHttp, 200);
      assert.strictEqual(p.cuerpo.usuario, 'admin2');
      assert.strictEqual(p.cuerpo.instrucciones, '');
      const g = await api('/api/perfil', { metodo: 'PUT', cookie: sesionAdmin2, cuerpo: { instrucciones: '  Háblame en inglés.  ' } });
      assert.strictEqual(g.estadoHttp, 200);
      assert.strictEqual(g.cuerpo.instrucciones, 'Háblame en inglés.');
      assert.strictEqual((await api('/api/perfil', { cookie: sesionAdmin2 })).cuerpo.instrucciones, 'Háblame en inglés.');
      await chat({ texto: 'hola', cookie: sesionAdmin2 });
      const sistema = A.ultimoPedido.messages[0].content;
      assert.ok(sistema.indexOf('Eres Alan') < sistema.indexOf('PREFERENCIAS PROPIAS DE ADMIN 2'), 'primero las de todos, despues las del usuario');
      assert.match(sistema, /Háblame en inglés\.$/);
      await chat({ texto: 'hola' }); // otro usuario: sin las instrucciones de admin2
      assert.ok(!A.ultimoPedido.messages[0].content.includes('PREFERENCIAS PROPIAS'));
      assert.strictEqual((await api('/api/perfil', { metodo: 'PUT', cookie: sesionAdmin2, cuerpo: { instrucciones: 'x'.repeat(1001) } })).cuerpo.error, 'instrucciones_largas');
      assert.strictEqual((await api('/api/perfil', { metodo: 'PUT', cookie: sesionAdmin2, cuerpo: { instrucciones: 5 } })).cuerpo.error, 'instrucciones_invalidas');
      await api('/api/perfil', { metodo: 'PUT', cookie: sesionAdmin2, cuerpo: { instrucciones: '' } });
      assert.strictEqual((await api('/api/perfil', { cookie: sesionAdmin2 })).cuerpo.instrucciones, '');
      assert.strictEqual((await api('/api/perfil', { cookie: '' })).estadoHttp, 401, 'sin sesion no hay perfil');

      // Clave: la actual mal -> 400; corta -> 400; bien -> la nueva sirve y la vieja no
      const mal = await api('/api/perfil/clave', { metodo: 'POST', cookie: sesionAdmin2, cuerpo: { actual: 'otra', nueva: 'nueva-clave' } });
      assert.strictEqual(mal.cuerpo.error, 'clave_incorrecta');
      assert.strictEqual((await api('/api/perfil/clave', { metodo: 'POST', cookie: sesionAdmin2, cuerpo: { actual: CLAVES.admin2, nueva: '123' } })).cuerpo.error, 'clave_corta');
      const ok = await api('/api/perfil/clave', { metodo: 'POST', cookie: sesionAdmin2, cuerpo: { actual: CLAVES.admin2, nueva: 'nueva-clave' } });
      assert.strictEqual(ok.estadoHttp, 200);
      assert.strictEqual((await iniciarSesion('admin2', CLAVES.admin2)).estadoHttp, 401, 'la clave vieja ya no sirve');
      assert.strictEqual((await iniciarSesion('admin2', 'nueva-clave')).estadoHttp, 200, 'la nueva si');
      assert.strictEqual((await api('/api/perfil', { cookie: sesionAdmin2 })).estadoHttp, 200, 'la sesion abierta sigue');
      await api('/api/perfil/clave', { metodo: 'POST', cookie: sesionAdmin2, cuerpo: { actual: 'nueva-clave', nueva: CLAVES.admin2 } });
      assert.strictEqual((await iniciarSesion('admin2')).estadoHttp, 200, 'vuelve a la de siempre');
    });

    await prueba('documento adjunto: muy largo, vacio o mal formado se rechaza con 400 y no se guarda', async () => {
      const id = await crearConversacion(sesionAdmin1);
      const largo = await chat({ conversacion: id, texto: 'resumen', adjunto: { nombre: 'libro.pdf', texto: 'palabra '.repeat(Math.ceil(MAX_ADJUNTO / 8) + 100) } });
      assert.strictEqual(largo.estadoHttp, 400);
      assert.strictEqual(largo.cuerpo.error, 'adjunto_grande');
      assert.match(largo.cuerpo.mensaje, new RegExp(String(MAX_ADJUNTO)));
      // Dentro del limite de caracteres pero, con el mensaje, no entra en el contexto
      const justo = await chat({ conversacion: id, texto: 'x'.repeat(7900), adjunto: { nombre: 'a.txt', texto: 'y'.repeat(MAX_ADJUNTO - 100) } });
      assert.strictEqual(justo.estadoHttp, 400);
      assert.strictEqual(justo.cuerpo.error, 'adjunto_grande');
      const vacio = await chat({ conversacion: id, texto: 'hola', adjunto: { nombre: 'escaneo.pdf', texto: '  \n\n ' } });
      assert.strictEqual(vacio.cuerpo.error, 'adjunto_vacio');
      const raro = await chat({ conversacion: id, texto: 'hola', adjunto: { nombre: 5, texto: 'abc' } });
      assert.strictEqual(raro.cuerpo.error, 'adjunto_invalido');
      assert.strictEqual((await chat({ conversacion: id, texto: '', adjunto: 'texto suelto' })).cuerpo.error, 'adjunto_invalido');
      assert.strictEqual((await leerConversacion(id)).cuerpo.mensajes.length, 0, 'nada quedo guardado');
      await api(`/api/conversaciones/${id}`, { metodo: 'DELETE' });
    });

    await prueba('documento adjunto: en una conversacion larga se conserva aunque se recorten mensajes mas nuevos', async () => {
      const id = await crearConversacion(sesionAdmin1);
      await chat({ conversacion: id, texto: 'lea esto', adjunto: { nombre: 'base.txt', texto: 'DOCUMENTO ' + 'z'.repeat(Math.round(CONTEXTO * 1.1)) } });
      for (let i = 1; i <= 3; i++) await chat({ conversacion: id, texto: `pregunta ${i} ${'q'.repeat(Math.round(CONTEXTO * 0.6))}` });
      const enviados = A.ultimoPedido.messages;
      const caracteres = enviados.reduce((s, m) => s + m.content.length, 0);
      assert.ok(caracteres / 3 < CONTEXTO - 700, `se enviaron ${caracteres} caracteres`);
      assert.match(enviados[1].content, /^Documento adjunto: "base\.txt"/, 'el documento sigue, primero');
      assert.match(enviados[enviados.length - 1].content, /^pregunta 3 /, 'el ultimo mensaje siempre va');
      assert.ok(!enviados.some((m) => m.content.startsWith('pregunta 1 ')), 'se recortaron mensajes intermedios');
      await api(`/api/conversaciones/${id}`, { metodo: 'DELETE' });
    });

    await prueba('dos mensajes a la vez en la misma conversacion: el segundo recibe 409', async () => {
      await reposo();
      const id = await crearConversacion(sesionAdmin1);
      const primero = chat({ conversacion: id, tokens: 60 });
      await esperar(async () => (await nodoEnEstado('simA')).activas === 1, 'la primera consulta esta en curso');
      assert.strictEqual((await leerConversacion(id)).cuerpo.enCurso, true);
      const segundo = await chat({ conversacion: id, texto: 'apurado' });
      assert.strictEqual(segundo.estadoHttp, 409);
      assert.strictEqual(segundo.cuerpo.error, 'en_curso');
      assert.strictEqual((await primero).fin.tokensSalida, 60);
      const c = (await leerConversacion(id)).cuerpo;
      assert.strictEqual(c.mensajes.length, 2, 'el mensaje rechazado no se guarda');
      assert.strictEqual(c.enCurso, false);
    });

    await prueba('eliminar una conversacion; si tenia una respuesta en curso, se corta y no reaparece', async () => {
      await reposo();
      const r = await chat({ texto: 'para borrar' });
      assert.strictEqual((await api(`/api/conversaciones/${r.conversacion}`, { metodo: 'DELETE' })).estadoHttp, 200);
      assert.strictEqual((await leerConversacion(r.conversacion)).estadoHttp, 404);
      assert.strictEqual((await api(`/api/conversaciones/${r.conversacion}`, { metodo: 'DELETE' })).estadoHttp, 404);
      assert.ok(!(await api('/api/conversaciones')).cuerpo.conversaciones.some((c) => c.id === r.conversacion));

      const id = await crearConversacion(sesionAdmin1);
      const enCurso = chat({ conversacion: id, tokens: 300 }).catch(() => 'cortada');
      await esperar(async () => (await nodoEnEstado('simA')).activas === 1, 'la consulta esta en curso');
      assert.strictEqual((await api(`/api/conversaciones/${id}`, { metodo: 'DELETE' })).estadoHttp, 200);
      await enCurso;
      await esperar(async () => A.activas === 0 && (await nodoEnEstado('simA')).activas === 0, 'slot liberado', 1500);
      await pausa(100);
      assert.strictEqual((await leerConversacion(id)).estadoHttp, 404, 'la conversacion eliminada no vuelve a aparecer');
    });

    // ---------- Balanceo ----------
    await prueba('slots, cola y contrapresion: 2 a simA, 1 a simB, 1 en cola, la siguiente 503 (RF-10, RF-26)', async () => {
      await reposo();
      A.maxActivas = 0; B.maxActivas = 0;
      const activasTotales = async () => (await estado()).nodos.reduce((s, n) => s + n.activas, 0);
      const enCurso = [];
      for (let i = 1; i <= 3; i++) {
        enCurso.push(chat({ tokens: 100 }));
        await esperar(async () => (await activasTotales()) === i, `${i} consultas activas`);
      }
      const e = await estado();
      assert.strictEqual(e.nodos.find((n) => n.id === 'simA').activas, 2);
      assert.strictEqual(e.nodos.find((n) => n.id === 'simB').activas, 1);
      enCurso.push(chat({ tokens: 100 }));
      await esperar(async () => (await estado()).balanceador.enCola === 1, 'la cuarta consulta queda en cola');
      const quinta = await chat({ tokens: 100 });
      assert.strictEqual(quinta.estadoHttp, 503);
      assert.strictEqual(quinta.cuerpo.error, 'ocupado');
      const resultados = await Promise.all(enCurso);
      assert.ok(resultados.every((r) => r.estadoHttp === 200 && r.fin && r.fin.tokensSalida === 100), 'las 4 tienen que terminar bien');
      assert.deepStrictEqual(resultados.map((r) => r.fin.nodo), ['simA', 'simA', 'simB', 'simA']);
      assert.strictEqual(A.maxActivas, 2, 'simA nunca tiene que pasar de sus 2 slots');
      assert.strictEqual(B.maxActivas, 1, 'simB nunca tiene que pasar de su slot');
    });

    await prueba('carga relativa: la consulta pesada va al nodo con mas capacidad libre (RF-23, RF-24)', async () => {
      await reposo();
      A.paralelo = 4;
      await esperar(async () => (await nodoEnEstado('simA')).paralelo === 4, 'simA anuncia 4 slots');
      // Peso = (prompt de Alan + mensaje) / 4 + 2048 de max_tokens: unos 2200 para un mensaje corto.
      const chica = chat({ tokens: 150 });
      await esperar(async () => (await nodoEnEstado('simA')).activas === 1, 'la consulta chica entra a simA');
      // Pesada: 1000 tokens mas de historial, unos 3200. En simA queda en (2200+3200)/100 = 54; en simB seria 3200/40 = 80.
      const pesada = chat({ tokens: 150, texto: 'x'.repeat(4000) });
      await esperar(async () => (await nodoEnEstado('simA')).activas === 2, 'la consulta pesada entra a simA');
      const a = await nodoEnEstado('simA');
      assert.ok(a.cargaRelativa > 20, `carga relativa de simA: ${a.cargaRelativa}`);
      assert.ok(a.pesoEnProceso > 2400, `peso en proceso de simA: ${a.pesoEnProceso}`);
      // Liviana: en simA quedaria en (5400+2200)/100 = 76; en simB en 2200/40 = 55. Va a simB aunque sea mas lento.
      const liviana = await chat({ tokens: 100 });
      assert.strictEqual(liviana.fin.nodo, 'simB');
      assert.strictEqual((await chica).fin.nodo, 'simA');
      assert.strictEqual((await pesada).fin.nodo, 'simA');
      A.paralelo = 2;
      await esperar(async () => (await nodoEnEstado('simA')).paralelo === 2, 'simA vuelve a 2 slots');
    });

    await prueba('estrategias intercambiables: round-robin alterna y menos-conexiones no mira la velocidad (RF-27)', async () => {
      await reposo();
      const ponerEstrategia = (estrategia) => api('/api/balanceo/estrategia', { metodo: 'PUT', cuerpo: { estrategia } });
      const leida = await api('/api/balanceo/estrategia');
      assert.strictEqual(leida.cuerpo.estrategia, 'carga-relativa');
      assert.deepStrictEqual(leida.cuerpo.estrategias.map((e) => e.id), ['carga-relativa', 'menos-conexiones', 'round-robin']);
      const mala = await ponerEstrategia('al-azar');
      assert.strictEqual(mala.estadoHttp, 400);
      assert.strictEqual(mala.cuerpo.error, 'estrategia_invalida');
      assert.strictEqual((await api('/api/balanceo/estrategia', { metodo: 'PUT', cuerpo: { estrategia: 'round-robin' }, cookie: '' })).estadoHttp, 401);
      try {
        // Round-robin: con los dos libres, uno y otro, aunque simB sea mas lento
        assert.strictEqual((await ponerEstrategia('round-robin')).cuerpo.estrategia, 'round-robin');
        const e = await estado();
        assert.strictEqual(e.balanceador.estrategia, 'round-robin');
        assert.ok(e.eventos.some((ev) => ev.tipo === 'estrategia' && /Round-robin/.test(ev.texto)), 'el cambio queda en los eventos');
        const turnos = [];
        for (let i = 0; i < 4; i++) turnos.push((await chat({ tokens: 5 })).fin.nodo);
        assert.deepStrictEqual(turnos, ['simA', 'simB', 'simA', 'simB']);

        // Menos conexiones: con simA ocupado con 1, la siguiente va a simB (0), aunque en simA
        // quedaria con menos carga relativa ((800+800)/100 = 16 contra 800/40 = 20)
        await ponerEstrategia('menos-conexiones');
        const primera = chat({ tokens: 150 });
        await esperar(async () => (await nodoEnEstado('simA')).activas === 1, 'la primera va a simA (empate, el de numero menor)');
        const segunda = await chat({ tokens: 5 });
        assert.strictEqual(segunda.fin.nodo, 'simB');
        assert.strictEqual((await primera).fin.nodo, 'simA');

        // Con carga relativa, la misma situacion va a simA (el mas rapido)
        await ponerEstrategia('carga-relativa');
        const otra = chat({ tokens: 150 });
        await esperar(async () => (await nodoEnEstado('simA')).activas === 1, 'la primera va a simA');
        assert.strictEqual((await chat({ tokens: 5 })).fin.nodo, 'simA');
        await otra;
      } finally {
        await ponerEstrategia('carga-relativa');
      }
    });

    await prueba('varios modelos: cada consulta va solo a un nodo de su modelo, y sin ese modelo responde 503', async () => {
      await reposo();
      const cluster = require(require('path').resolve(__dirname, '..', '..', 'cluster.json'));
      const avanzado = cluster.modelos.find((m) => m.id === 'avanzado');
      const lista = async () => (await api('/api/modelos')).cuerpo.modelos;
      // Sin nodos del modelo avanzado: figura con 0 nodos y la consulta se rechaza con un mensaje propio
      let m = await lista();
      assert.deepStrictEqual(m.map((x) => x.id), ['rapido', 'avanzado']);
      assert.ok(m[0].porDefecto && m[0].nodos === 2, 'el rapido lo atienden simA y simB');
      assert.strictEqual(m[1].nodos, 0);
      assert.ok(m[1].aviso, 'el avanzado trae la aclaracion para el usuario');
      const sin = await chat({ modelo: 'avanzado' });
      assert.strictEqual(sin.estadoHttp, 503);
      assert.strictEqual(sin.cuerpo.error, 'sin_nodos');
      assert.match(sin.cuerpo.mensaje, /Alan avanzado no está disponible/);
      const mala = await chat({ modelo: 'gigante' });
      assert.strictEqual(mala.estadoHttp, 400);
      assert.strictEqual(mala.cuerpo.error, 'modelo_invalido');

      const G = await crear({ id: 'simG', puerto: 18087, tps: 300, paralelo: 2, modelo: avanzado.archivo });
      try {
        await esperar(async () => (await lista())[1].nodos === 1, 'simG aparece como nodo del modelo avanzado');
        assert.strictEqual((await nodoEnEstado('simG')).modeloId, 'avanzado');
        // El avanzado va siempre a simG, con las opciones propias del modelo (sin razonamiento)
        const r = await chat({ modelo: 'avanzado' });
        assert.strictEqual(r.fin.nodo, 'simG');
        assert.strictEqual(r.fin.modelo, 'avanzado');
        assert.deepStrictEqual(G.ultimoPedido.chat_template_kwargs, { enable_thinking: false });
        assert.strictEqual(G.ultimoPedido.temperature, 0.7, 'la temperatura de Alan no se pisa');
        // El rapido nunca va a simG, aunque sea el mas rapido y este libre
        for (let i = 0; i < 3; i++) {
          const x = await chat();
          assert.notStrictEqual(x.fin.nodo, 'simG');
          assert.strictEqual(x.fin.modelo, 'rapido');
        }
        assert.strictEqual(G.recibidas, 1);
        // Queda en la conversacion y en Consumo
        const conv = (await api(`/api/conversaciones/${r.conversacion}`)).cuerpo;
        assert.strictEqual(conv.mensajes[conv.mensajes.length - 1].modelo, 'avanzado');
        const fila = leerRegistro().filter((l) => l.conversacion === r.conversacion).pop();
        assert.strictEqual(fila.modelo, 'avanzado');
      } finally {
        await G.cerrar();
        await esperar(async () => !(await estado()).nodos.some((n) => n.id === 'simG'), 'simG sale de la lista', 15000);
      }
    });

    await prueba('nodo flexible: carga el modelo que se pide, corta y pasa lo que tenia a otro nodo, y vuelve a su modelo', async () => {
      await reposo();
      const cluster = require(require('path').resolve(__dirname, '..', '..', 'cluster.json'));
      const [rapido, avanzado] = cluster.modelos;
      const F = await crear({
        id: 'simF', puerto: 18088, tps: 200, paralelo: 2, modelo: rapido.archivo, msCambio: 400,
        posibles: [{ modelo: rapido.archivo, paralelo: 2, tps: 200 }, { modelo: avanzado.archivo, paralelo: 1, tps: 80 }],
      });
      try {
        await esperar(async () => (await nodoEnEstado('simF'))?.estado === 'listo', 'simF aparece');
        const n = await nodoEnEstado('simF');
        assert.deepStrictEqual(n.modelosPosibles, ['rapido', 'avanzado']);
        assert.strictEqual(n.modeloBase, 'rapido');
        assert.strictEqual(n.modeloId, 'rapido');
        const avz = (await api('/api/modelos')).cuerpo.modelos.find((m) => m.id === 'avanzado');
        assert.strictEqual(avz.nodos, 0);
        assert.strictEqual(avz.bajoDemanda, 1, 'el avanzado se puede cargar al pedirlo');

        // Una respuesta larga del rapido va a simF (el mas rapido). Mientras escribe, se pide el
        // avanzado: simF no es el ultimo del rapido, asi que cambia enseguida y lo suyo sigue en otro.
        let enF = false;
        const largo = chat({ tokens: 500, alEvento: (e) => { if (e.tipo === 'inicio' && e.nodo === 'simF') enF = true; } });
        await esperar(async () => enF && F.activas > 0, 'la respuesta larga empieza en simF');
        const avanzadoR = await chat({ modelo: 'avanzado' });
        assert.strictEqual(avanzadoR.estadoHttp, 200, JSON.stringify(avanzadoR.cuerpo));
        assert.strictEqual(avanzadoR.fin.nodo, 'simF');
        assert.strictEqual(avanzadoR.fin.modelo, 'avanzado');
        assert.deepStrictEqual(F.cambios, [avanzado.archivo]);
        // Con el avanzado cargado, el rapido no va a simF
        assert.notStrictEqual((await chat()).fin.nodo, 'simF', 'rapido con simF en el avanzado');
        const r = await largo;
        assert.ok(r.fin && !r.error, `la respuesta cortada por el cambio termina en otro nodo: ${JSON.stringify(r.error)}`);
        assert.notStrictEqual(r.fin.nodo, 'simF', 'la respuesta cortada termina en otro nodo');
        const completa = ['señor', ...Array.from({ length: 499 }, (_, k) => `p${k + 2}`)].join(' ') + ' ';
        assert.strictEqual(r.texto, completa, 'sin repetir ni perder texto');
        const e = await estado();
        assert.ok(e.eventos.some((x) => x.tipo === 'cambio' && /pasa de Alan rápido a Alan avanzado/.test(x.texto)));
        assert.ok(e.eventos.some((x) => x.tipo === 'cambio' && /listo con Alan avanzado/.test(x.texto)));
        assert.ok(!e.nodos.find((x) => x.id === 'simF').penalizado, 'cortar por el cambio no es una falla del nodo');

        // Sin pedidos del avanzado, vuelve solo a su modelo de siempre
        await esperar(async () => { const x = await nodoEnEstado('simF'); return x.modeloId === 'rapido' && !x.cambio && x.estado === 'listo'; },
          'simF vuelve al rapido', 10000);
        assert.deepStrictEqual(F.cambios, [avanzado.archivo, rapido.archivo]);
      } finally {
        await F.cerrar();
        await esperar(async () => !(await estado()).nodos.some((x) => x.id === 'simF'), 'simF sale de la lista', 15000);
      }
    });

    await prueba('nodo flexible: libre y con un modelo que nadie pide, pasa al modelo que tiene los slots ocupados', async () => {
      await reposo();
      const cluster = require(require('path').resolve(__dirname, '..', '..', 'cluster.json'));
      const [rapido, avanzado] = cluster.modelos;
      // simH arranca con el avanzado (su modelo de siempre) y puede cargar el rapido
      const H = await crear({
        id: 'simH', puerto: 18089, tps: 200, paralelo: 2, modelo: avanzado.archivo, modeloBase: avanzado.archivo, msCambio: 300,
        posibles: [{ modelo: avanzado.archivo, paralelo: 1, tps: 80 }, { modelo: rapido.archivo, paralelo: 2, tps: 200 }],
      });
      try {
        await esperar(async () => (await nodoEnEstado('simH'))?.estado === 'listo', 'simH aparece');
        assert.strictEqual((await nodoEnEstado('simH')).modeloId, 'avanzado');
        // Dos respuestas largas del rapido ocupan 2 de sus 3 slots (simA 2 + simB 1): sin cola
        const largas = [chat({ tokens: 500 }), chat({ tokens: 500 })];
        await esperar(() => A.activas + B.activas >= 2, 'el rapido con 2 de 3 slots ocupados');
        assert.strictEqual((await estado()).balanceador.enCola, 0, 'no hay cola: el cambio es por ocupacion');
        await esperar(async () => { const x = await nodoEnEstado('simH'); return x.modeloId === 'rapido' && !x.cambio && x.estado === 'listo'; },
          'simH pasa al rapido', 6000);
        assert.deepStrictEqual(H.cambios, [rapido.archivo]);
        const e = await estado();
        assert.ok(e.eventos.some((x) => x.tipo === 'cambio' && /simH.*a Alan rápido: Alan rápido tiene ocupado el \d+ % de sus slots/.test(x.texto)),
          'evento con el motivo');
        for (const r of await Promise.all(largas)) assert.ok(r.fin && !r.error, 'las respuestas en curso terminan bien');
        // Pedir el avanzado de nuevo: nadie lo tiene, simH lo vuelve a cargar
        const avz = await chat({ modelo: 'avanzado' });
        assert.strictEqual(avz.fin.nodo, 'simH');
        assert.deepStrictEqual(H.cambios, [rapido.archivo, avanzado.archivo]);
      } finally {
        await H.cerrar();
        await esperar(async () => !(await estado()).nodos.some((x) => x.id === 'simH'), 'simH sale de la lista', 15000);
      }
    });

    // ---------- Fallas ----------
    await prueba('reintento: error del nodo antes del primer token -> responde otro nodo (RF-25)', async () => {
      await reposo();
      const fallosAntes = (await nodoEnEstado('simA')).fallos;
      A.modo = 'error500';
      const r = await chat();
      A.modo = 'normal';
      assert.strictEqual(r.estadoHttp, 200);
      assert.strictEqual(r.fin.nodo, 'simB');
      assert.strictEqual(r.fin.intentos, 2);
      assert.strictEqual(r.texto, TEXTO_5);
      const a = await nodoEnEstado('simA');
      assert.strictEqual(a.fallos, fallosAntes + 1);
      assert.strictEqual(a.penalizado, false, 'un error 500 puede ser de la consulta: no saca al nodo de servicio');
    });

    await prueba('reintento: nodo cargando (503) -> otro nodo, y queda penalizado un rato', async () => {
      await reposo();
      A.modo = 'cargando';
      const r = await chat();
      assert.strictEqual(r.fin.nodo, 'simB');
      assert.strictEqual(r.fin.intentos, 2);
      assert.strictEqual((await nodoEnEstado('simA')).penalizado, true);
      const recibidas = A.recibidas;
      const r2 = await chat();
      assert.strictEqual(r2.fin.nodo, 'simB');
      assert.strictEqual(r2.fin.intentos, 1, 'penalizado: ni se intenta');
      assert.strictEqual(A.recibidas, recibidas);
      A.modo = 'normal';
      await reposo();
      assert.strictEqual((await chat()).fin.nodo, 'simA', 'pasada la penalizacion vuelve a recibir');
    });

    await prueba('reintento: el nodo corta la conexion antes del primer token', async () => {
      await reposo();
      A.modo = 'cortarAntes';
      const r = await chat();
      A.modo = 'normal';
      assert.strictEqual(r.fin.nodo, 'simB');
      assert.strictEqual(r.fin.intentos, 2);
    });

    await prueba('reintento: nodo colgado, no llega el primer token a tiempo', async () => {
      await reposo();
      A.modo = 'colgar';
      const r = await chat();
      A.modo = 'normal';
      assert.strictEqual(r.fin.nodo, 'simB');
      assert.strictEqual(r.fin.intentos, 2);
      assert.ok(r.fin.msTotal >= 1400, `tendria que esperar el timeout: ${r.fin.msTotal} ms`);
      await esperar(() => A.activas === 0, 'el balanceador cierra la conexion con el nodo colgado');
    });

    await prueba('si fallan todos los nodos: 503, nada queda colgado, y despues se puede reintentar', async () => {
      await reposo();
      A.modo = 'error500'; B.modo = 'error500';
      const r = await chat({ texto: 'pregunta con mala suerte' });
      A.modo = 'normal'; B.modo = 'normal';
      assert.strictEqual(r.estadoHttp, 503);
      const e = await estado();
      assert.ok(e.nodos.every((n) => n.activas === 0));
      const otra = await chat({ conversacion: r.conversacion, reintentar: true });
      assert.strictEqual(otra.estadoHttp, 200);
      assert.strictEqual(otra.texto, TEXTO_5);
      const c = (await leerConversacion(r.conversacion)).cuerpo;
      assert.deepStrictEqual(c.mensajes.map((m) => m.rol), ['usuario', 'asistente'], 'reintentar no repite el mensaje del usuario');
    });

    await prueba('prueba de carga desde la web: usuarios simulados por el camino real, una a la vez, se puede detener', async () => {
      await reposo();
      const d = await api('/api/carga');
      assert.strictEqual(d.estadoHttp, 200);
      assert.ok(d.cuerpo.preguntasPorDefecto.length >= 10, 'trae las preguntas de evaluacion/preguntas.json');
      assert.strictEqual((await api('/api/carga', { metodo: 'POST', cuerpo: { usuarios: 0, consultas: 1, preguntas: ['x'] } })).cuerpo.error, 'usuarios_invalidos');
      assert.strictEqual((await api('/api/carga', { metodo: 'POST', cuerpo: { usuarios: 1, consultas: 1, preguntas: [] } })).cuerpo.error, 'sin_preguntas');
      const recibidas = A.recibidas + B.recibidas;
      const r = await api('/api/carga', { metodo: 'POST', cuerpo: { usuarios: 3, consultas: 2, largo: 'corto', preguntas: ['hola tokens:5', 'chau tokens:5'] } });
      assert.strictEqual(r.estadoHttp, 202);
      assert.strictEqual((await api('/api/carga', { metodo: 'POST', cuerpo: { usuarios: 1, consultas: 1, preguntas: ['x'] } })).estadoHttp, 409, 'una prueba a la vez');
      const fin = await esperar(async () => { const e = (await api('/api/carga')).cuerpo.prueba; return !e.enCurso && e; }, 'la prueba termina', 15000);
      assert.strictEqual(fin.resumen.total, 6);
      assert.strictEqual(fin.resumen.correctas, 6, JSON.stringify(fin.resumen.errores));
      assert.strictEqual(A.recibidas + B.recibidas - recibidas, 6, 'las 6 consultas llegaron a los nodos');
      assert.strictEqual(fin.resumen.porNodo.reduce((s, n) => s + n.consultas, 0), 6);
      assert.strictEqual(A.ultimoPedido.max_tokens, 200, 'largo corto = 200 tokens');
      assert.ok(fin.ultimas.length > 0 && fin.ultimas[0].nodo);
      // Detener: una prueba larga se corta y las consultas en curso se cancelan
      await reposo();
      await api('/api/carga', { metodo: 'POST', cuerpo: { usuarios: 2, consultas: 5, preguntas: ['larga tokens:400'] } });
      await esperar(async () => (await estado()).nodos.some((n) => n.activas > 0), 'la prueba empieza');
      const det = await api('/api/carga/detener', { metodo: 'POST' });
      assert.strictEqual(det.estadoHttp, 200);
      const detenida = await esperar(async () => { const e = (await api('/api/carga')).cuerpo.prueba; return !e.enCurso && e; }, 'la prueba se detiene');
      assert.strictEqual(detenida.detenida, true);
      assert.ok(detenida.resumen.hechas < 10, 'no hizo todas');
      await reposo();
    });

    await prueba('corte a mitad: la respuesta sigue en otro nodo, sin repetir lo escrito ni mostrar error', async () => {
      await reposo();
      A.modo = 'cortarMitadNueva';
      B.modo = 'cortarMitadNueva';
      const r = await chat({ tokens: 20 });
      A.modo = 'normal';
      B.modo = 'normal';
      assert.strictEqual(r.estadoHttp, 200);
      assert.ok(!r.error, `no tiene que llegar un error: ${r.error && r.error.mensaje}`);
      assert.ok(r.fin, 'tiene que llegar el fin');
      const completa = ['señor', ...Array.from({ length: 19 }, (_, k) => `p${k + 2}`)].join(' ') + ' ';
      assert.strictEqual(r.texto, completa, 'el texto es el de una respuesta sin cortes');
      assert.strictEqual(r.fin.intentos, 2);
      const c = (await leerConversacion(r.conversacion)).cuerpo;
      assert.strictEqual(c.mensajes[1].texto, completa);
      assert.ok(!c.mensajes[1].incompleta);
      // El segundo nodo recibio lo ya escrito como respuesta empezada del asistente
      const otro = r.fin.nodo === 'simA' ? A : B;
      const ultimo = otro.ultimoPedido.messages[otro.ultimoPedido.messages.length - 1];
      assert.deepStrictEqual([ultimo.role, ultimo.content], ['assistant', 'señor p2 p3 ']);
    });

    await prueba('largo maximo: se pide la continuacion y la respuesta llega completa', async () => {
      await reposo();
      const tps = [A.tps, B.tps];
      [A.tpsInformado, B.tpsInformado] = tps;
      A.tps = 50000;
      B.tps = 50000;
      const r = await chat({ tokens: 2500 });
      [A.tps, B.tps] = tps;
      A.tpsInformado = null;
      B.tpsInformado = null;
      assert.ok(r.fin, 'tiene que llegar el fin');
      assert.strictEqual(r.fin.tokensSalida, 2500, 'se suman los tokens de los dos tramos');
      assert.strictEqual(r.fin.motivoFin, 'stop');
      const palabras = r.texto.trim().split(' ');
      assert.strictEqual(palabras.length, 2500);
      assert.strictEqual(palabras[2499], 'p2500');
      assert.strictEqual(palabras[2048], 'p2049', 'la segunda parte sigue la numeracion, sin repetir');
    });

    await prueba('nodo que no esta "listo" no recibe consultas; fallo a mitad sin otro nodo -> error, queda incompleta y se puede generar de nuevo', async () => {
      await reposo();
      A.estado = 'cargando';
      await esperar(async () => (await nodoEnEstado('simA')).estado === 'cargando', 'simA figura cargando');
      const recibidasA = A.recibidas;
      const ok = await chat();
      assert.strictEqual(ok.fin.nodo, 'simB');
      B.modo = 'cortarMitad';
      const recibidasB = B.recibidas;
      const r = await chat({ tokens: 20 });
      B.modo = 'normal';
      assert.strictEqual(r.estadoHttp, 200);
      assert.strictEqual(r.texto, 'señor p2 p3 ');
      assert.ok(r.error, 'tiene que llegar un evento de error');
      assert.strictEqual(r.error.codigo, 'cortada');
      assert.ok(!r.fin, 'no tiene que llegar el evento de fin');
      assert.strictEqual(B.recibidas, recibidasB + 1, 'no se reintenta');
      assert.strictEqual(A.recibidas, recibidasA, 'simA no recibio nada mientras cargaba');
      let c = (await leerConversacion(r.conversacion)).cuerpo;
      assert.strictEqual(c.mensajes.length, 2);
      assert.strictEqual(c.mensajes[1].texto, 'señor p2 p3 ');
      assert.strictEqual(c.mensajes[1].incompleta, true);
      assert.strictEqual(c.mensajes[1].motivo, 'cortada');
      assert.strictEqual(c.mensajes[1].nodo, 'simB');
      A.estado = 'listo';

      // El nodo que corto queda penalizado, y deja de estarlo apenas avisa que se recupero.
      const t0 = Date.now();
      assert.strictEqual((await nodoEnEstado('simB')).penalizado, true, 'simB tiene que quedar penalizado');
      B.estado = 'cargando';
      await esperar(async () => (await nodoEnEstado('simB')).estado === 'cargando', 'simB figura cargando');
      B.estado = 'listo';
      const b = await esperar(async () => { const n = await nodoEnEstado('simB'); return n.estado === 'listo' && n; }, 'simB figura listo');
      assert.ok(Date.now() - t0 < CONFIG_PRUEBA.penalizacionMs, 'la prueba tardo demasiado para ser valida');
      assert.strictEqual(b.penalizado, false, 'al recuperarse se levanta la penalizacion');

      // Generar de nuevo: la respuesta incompleta se reemplaza por una completa.
      await reposo();
      const otra = await chat({ conversacion: r.conversacion, reintentar: true });
      assert.strictEqual(otra.fin.tokensSalida, 20);
      c = (await leerConversacion(r.conversacion)).cuerpo;
      assert.strictEqual(c.mensajes.length, 2);
      assert.ok(!c.mensajes[1].incompleta);
      assert.strictEqual(A.ultimoPedido.messages.length, 2, 'la respuesta incompleta no se envia como historial');
    });

    await prueba('si el usuario detiene la respuesta: se corta en el nodo, se libera el slot y queda lo recibido', async () => {
      await reposo();
      const id = await crearConversacion(sesionAdmin1);
      const control = new AbortController();
      let recibidos = 0;
      await assert.rejects(chat({
        conversacion: id,
        tokens: 400,
        senal: control.signal,
        alEvento: (e) => { if (e.tipo === 'texto' && ++recibidos === 3) control.abort(); },
      }));
      await esperar(async () => A.activas === 0 && (await nodoEnEstado('simA')).activas === 0, 'slot liberado', 1500);
      const c = await esperar(async () => {
        const x = (await leerConversacion(id)).cuerpo;
        return x.mensajes.length === 2 && !x.enCurso && x;
      }, 'la respuesta parcial queda guardada');
      assert.strictEqual(c.mensajes[1].incompleta, true);
      assert.strictEqual(c.mensajes[1].motivo, 'detenida');
      assert.ok(c.mensajes[1].texto.startsWith('señor p2 p3 '));
      // Despues de detener se puede seguir conversando
      const sigue = await chat({ conversacion: id, texto: 'sigamos' });
      assert.strictEqual(sigue.estadoHttp, 200);
    });

    await prueba('si el usuario cancela estando en cola, sale de la cola', async () => {
      await reposo();
      const largas = [chat({ tokens: 150 }), chat({ tokens: 150 }), chat({ tokens: 150 })];
      await esperar(async () => (await estado()).nodos.reduce((s, n) => s + n.activas, 0) === 3, '3 activas');
      const control = new AbortController();
      const enCola = chat({ senal: control.signal }).catch(() => 'cancelada');
      await esperar(async () => (await estado()).balanceador.enCola === 1, 'una en cola');
      control.abort();
      assert.strictEqual(await enCola, 'cancelada');
      await esperar(async () => (await estado()).balanceador.enCola === 0, 'cola vacia');
      await Promise.all(largas);
    });

    // ---------- Monitoreo ----------
    await prueba('estado detallado para el monitoreo: totales, muestras, eventos y consultas (RF-28 a RF-31)', async () => {
      await reposo();
      await chat({ tokens: 60 });
      await pausa(CONFIG_PRUEBA.muestreoMs * 2);
      const e = await estado();
      const a = e.nodos.find((n) => n.id === 'simA');
      assert.ok(a.totales.consultas > 5 && a.totales.tokensSalida > 100, JSON.stringify(a.totales));
      assert.strictEqual(a.totales.tokensPorSegundoPromedio, 100);
      assert.ok(a.totales.msPrimerTokenPromedio >= 0);
      assert.strictEqual(typeof a.tokensPorSegundoAhora, 'number');
      assert.strictEqual(a.metricas.fuente, 'simulado');
      assert.strictEqual(e.balanceador.maxCola, 1);

      // Muestras: una lista por nodo, con los campos en el orden anunciado
      assert.deepStrictEqual(e.campos.slice(0, 4), ['fecha', 'activas', 'cargaRelativa', 'tokensPorSegundo']);
      assert.deepStrictEqual(e.series.simA, { numero: 1, gpu: a.gpu });
      const muestras = e.muestras.simA;
      assert.ok(muestras.length > 10, `muestras de simA: ${muestras.length}`);
      assert.ok(muestras.every((m) => m.length === e.campos.length));
      assert.ok(muestras.some((m) => m[1] > 0), 'alguna muestra con consultas activas');
      assert.ok(muestras.some((m) => m[3] > 0), 'alguna muestra con tokens por segundo');
      assert.strictEqual(e.muestras.simB[0][6], null, 'temperatura no disponible en simB');
      // Con "desde" solo llegan las muestras nuevas
      const ultima = muestras[muestras.length - 1][0];
      const nuevas = (await estado(`?desde=${ultima}`)).muestras.simA || [];
      assert.ok(nuevas.length < 5 && nuevas.every((m) => m[0] > ultima), `llegaron ${nuevas.length}`);

      // Eventos: altas, cambios de estado, penalizaciones y rechazos, el mas nuevo primero
      const tipos = new Set(e.eventos.map((x) => x.tipo));
      for (const tipo of ['alta', 'estado', 'fallo', 'rechazo']) assert.ok(tipos.has(tipo), `falta un evento "${tipo}"`);
      assert.ok(e.eventos[0].n > e.eventos[1].n);
      assert.deepStrictEqual((await estado(`?evento=${e.eventos[0].n}`)).eventos, []);
      assert.strictEqual((await estado(`?evento=${e.eventos[2].n}`)).eventos.length, 2);

      // Consultas recientes: sin el texto de los mensajes
      const ultimaConsulta = e.consultas[0];
      assert.strictEqual(ultimaConsulta.usuario, 'admin1');
      assert.strictEqual(ultimaConsulta.resultado, 'ok');
      assert.strictEqual(ultimaConsulta.tokensSalida, 60);
      assert.strictEqual(ultimaConsulta.numero, 1);
      const resultados = new Set(e.consultas.map((c) => c.resultado));
      for (const r of ['ok', 'cancelada', 'cortada', 'ocupado', 'sin_nodos']) assert.ok(resultados.has(r), `falta una consulta "${r}"`);
      assert.ok(e.consultas.some((c) => c.usuario === 'admin2'));
      assert.ok(!JSON.stringify(e.consultas).includes('hola'), 'el registro no guarda el texto de los mensajes');
      assert.deepStrictEqual((await estado(`?consulta=${ultimaConsulta.n}`)).consultas, []);
    });

    await prueba('cada consulta queda en la tabla consultas de la base (RF-31)', async () => {
      const lineas = await esperar(() => { const l = leerRegistro(); return l.length > 20 && l; }, 'la base tiene las consultas');
      const ok = lineas.filter((l) => l.resultado === 'ok').pop();
      for (const campo of ['fecha', 'usuario', 'conversacion', 'nodo', 'numero', 'tokensEntrada', 'tokensSalida', 'tokensPorSegundo', 'msPrimerToken', 'msTotal', 'intentos', 'resultado']) {
        assert.ok(campo in ok, `falta el campo "${campo}"`);
      }
      assert.ok(!('n' in ok), 'el numero de orden es solo para el monitoreo');
    });

    await prueba('consumo: tokens por usuario y por nodo, nodos de cada usuario y ultimas consultas (RF-32 a RF-34)', async () => {
      let c;
      const lineas = await esperar(async () => {
        c = (await api('/api/consumo')).cuerpo;
        const l = leerRegistro();
        return l.length === c.total.consultas && l;
      }, 'el consumo y la base tienen las mismas consultas');
      const suma = (lista, campo) => lista.reduce((total, l) => total + (l[campo] || 0), 0);
      const cuenta = (lista) => ({
        consultas: lista.length,
        correctas: lista.filter((l) => l.resultado === 'ok').length,
        tokensEntrada: suma(lista, 'tokensEntrada'),
        tokensSalida: suma(lista, 'tokensSalida'),
      });
      const soloCuenta = ({ consultas, correctas, tokensEntrada, tokensSalida }) => ({ consultas, correctas, tokensEntrada, tokensSalida });

      assert.deepStrictEqual(soloCuenta(c.total), cuenta(lineas));
      assert.ok(c.total.tokensSalida > 0 && c.total.tokensPorSegundoPromedio > 0 && c.total.msPrimerTokenPromedio >= 0);
      assert.strictEqual(c.primerRegistro, lineas[0].fecha);

      // Por usuario: los tres aparecen (aunque alguno no haya consultado) y cada uno con sus nodos
      assert.deepStrictEqual(c.usuarios.map((u) => u.usuario).sort(), ['admin1', 'admin2', 'admin3']);
      for (const u of c.usuarios) {
        const suyas = lineas.filter((l) => l.usuario === u.usuario);
        assert.deepStrictEqual(soloCuenta(u), cuenta(suyas), u.usuario);
        assert.strictEqual(u.nombre.toLowerCase().replace(' ', ''), u.usuario);
        assert.deepStrictEqual(u.nodos.map((n) => n.nodo).sort(), [...new Set(suyas.filter((l) => l.nodo).map((l) => l.nodo))].sort());
        for (const n of u.nodos) assert.deepStrictEqual(soloCuenta(n), cuenta(suyas.filter((l) => l.nodo === n.nodo)), `${u.usuario} en ${n.nodo}`);
      }
      assert.ok(c.usuarios.find((u) => u.usuario === 'admin1').nodos.length >= 2, 'a admin1 lo atendieron los dos nodos');

      // Por nodo: ordenados por numero, con su GPU; las consultas que no llegaron a un nodo no suman
      assert.deepStrictEqual(c.nodos.map((n) => n.numero), [...c.nodos.map((n) => n.numero)].sort((a, b) => a - b));
      for (const n of c.nodos) {
        assert.deepStrictEqual(soloCuenta(n), cuenta(lineas.filter((l) => l.nodo === n.nodo)), n.nodo);
        assert.ok(n.gpu, `falta la GPU de ${n.nodo}`);
      }
      assert.strictEqual(c.nodos.find((n) => n.nodo === 'simA').numero, 1);
      assert.ok(suma(c.nodos, 'consultas') < c.total.consultas, 'hay consultas rechazadas sin nodo');

      // Ultimas consultas: la mas nueva primero, 50 como mucho y sin el texto de los mensajes
      assert.strictEqual(c.ultimas.length, Math.min(50, lineas.length));
      assert.deepStrictEqual(c.ultimas[0], lineas[lineas.length - 1]);
      assert.ok(!JSON.stringify(c).includes('hola'), 'el consumo no muestra el texto de los mensajes');

      // Con "desde" solo cuenta el periodo; un valor invalido equivale a todo el registro
      const corte = Date.parse(lineas[Math.floor(lineas.length / 2)].fecha);
      const parte = (await api(`/api/consumo?desde=${corte}`)).cuerpo;
      assert.deepStrictEqual(soloCuenta(parte.total), cuenta(lineas.filter((l) => Date.parse(l.fecha) >= corte)));
      assert.ok(parte.total.consultas < c.total.consultas);
      const nada = (await api(`/api/consumo?desde=${Date.now() + 60000}`)).cuerpo;
      assert.strictEqual(nada.total.consultas, 0);
      assert.strictEqual(nada.total.tokensPorSegundoPromedio, null);
      assert.strictEqual(nada.usuarios.length, 3, 'los usuarios aparecen aunque no haya consultas en el periodo');
      assert.deepStrictEqual([nada.nodos, nada.ultimas], [[], []]);
      for (const invalido of ['abc', '-5', '']) {
        assert.strictEqual((await api(`/api/consumo?desde=${invalido}`)).cuerpo.total.consultas, c.total.consultas, `desde=${invalido}`);
      }
    });

    // ---------- Tolerancia a fallos ----------
    await prueba('se apaga un nodo: el chat sigue (RNF-01) y sale de la lista en <= 10 s (RF-22, RNF-02)', async () => {
      await reposo();
      await A.cerrar();
      const t0 = Date.now();
      const r = await chat();
      assert.strictEqual(r.estadoHttp, 200);
      assert.strictEqual(r.fin.nodo, 'simB');
      assert.strictEqual(r.texto, TEXTO_5);
      await esperar(async () => !(await nodoEnEstado('simA')), 'simA sale de la lista', 12000);
      const segundos = (Date.now() - t0) / 1000;
      console.log(`          baja detectada a los ${segundos.toFixed(1)} s`);
      assert.ok(segundos <= 10.3, `tardo ${segundos.toFixed(1)} s`);
      assert.ok(segundos >= 9, `se dio de baja demasiado pronto: ${segundos.toFixed(1)} s`);
      const e = await estado();
      assert.strictEqual(e.eventos[0].tipo, 'baja');
      assert.ok(e.muestras.simA, 'las muestras del nodo que salio se conservan para los graficos');
      assert.deepStrictEqual(e.series.simA.numero, 1);
    });

    await prueba('se enciende de nuevo: vuelve con el mismo numero y recibe consultas sin tocar el balanceador (RNF-03)', async () => {
      const t0 = Date.now();
      A = await crear({ id: 'simA', puerto: 18081, tps: 100, paralelo: 2 });
      await reposo();
      console.log(`          alta detectada a los ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      assert.strictEqual((await nodoEnEstado('simA')).numero, 1);
      assert.strictEqual((await chat()).fin.nodo, 'simA');
    });

    await prueba('paginas por ruta (sin .html) y archivos con sesion; no se puede salir de publico/', async () => {
      for (const ruta of ['/', '/nodos', '/consumo', '/perfil', '/carga', '/login']) {
        const r = await api(ruta, { cookie: ruta === '/login' ? '' : sesionAdmin1 });
        assert.strictEqual(r.estadoHttp, 200, ruta);
        assert.match(r.cabeceras.get('content-type'), /text\/html/);
        assert.match(r.cabeceras.get('content-security-policy'), /script-src 'self' https:\/\/cdn\.jsdelivr\.net;/);
        assert.ok(!/<script(?![^>]*\bsrc=)/.test(r.cuerpo), `${ruta} no puede tener scripts en linea`);
        assert.ok(!/\sstyle=|<style/.test(r.cuerpo), `${ruta} no puede tener estilos en linea`);
      }
      for (const ruta of ['/js/comun/comun.js', '/js/comun/tema.js', '/js/vistas/chat.js', '/js/vistas/nodos.js', '/js/vistas/consumo.js', '/js/vistas/perfil.js', '/js/vistas/carga.js', '/js/chat/archivos.js', '/js/chat/documentos.js', '/vendor/katex/katex.min.js', '/vendor/katex/mhchem.min.js', '/css/base.css', ...['login', 'chat', 'nodos', 'consumo', 'perfil', 'carga'].map((v) => `/css/vistas/${v}.css`)]) {
        assert.strictEqual((await api(ruta)).estadoHttp, 200, ruta);
      }
      assert.strictEqual((await api('/..%2fservidor.js')).estadoHttp, 404);
      assert.strictEqual((await api('/..%5c..%5ccluster.json')).estadoHttp, 404);
      assert.strictEqual((await api('/..%2fdatos%2fusuarios.json')).estadoHttp, 404);
      assert.strictEqual((await api('/no-existe.html')).estadoHttp, 404);
      assert.strictEqual((await api('/no-existe')).estadoHttp, 404);
      // Las direcciones viejas con .html llevan a las nuevas (conservando la consulta)
      for (const [vieja, nueva] of [['/index.html', '/'], ['/nodos.html', '/nodos'], ['/consumo.html', '/consumo'], ['/login.html?x=1', '/login?x=1']]) {
        const r = await api(vieja, { cookie: '' });
        assert.strictEqual(r.estadoHttp, 301, vieja);
        assert.strictEqual(r.cabeceras.get('location'), nueva, vieja);
      }
      // Los enlaces de las paginas ya no llevan .html
      for (const ruta of ['/', '/nodos', '/consumo']) {
        assert.ok(!/href="[^"]*\.html"/.test((await api(ruta)).cuerpo), `${ruta} tiene un enlace con .html`);
      }
      assert.strictEqual((await api('/', { metodo: 'POST' })).estadoHttp, 405);
    });

    // Va al final porque reinicia el balanceador (como despues de un corte de luz).
    const reiniciar = async (env) => {
      const cerrado = new Promise((resolver) => balanceador.once('exit', resolver));
      balanceador.kill(); // en Windows es un cierre de golpe, como un corte de luz
      await cerrado;
      arrancar(env);
      await esperar(() => fetch(`${BASE}/api/sesion`).then(() => true, () => false), 'el balanceador arranca de nuevo', 10000);
    };

    await prueba('al cerrar de golpe y reiniciar el balanceador no se pierden consumo, conversaciones ni sesiones', async () => {
      await reposo();
      const antes = (await api('/api/consumo')).cuerpo;
      const conversacionesAntes = (await api('/api/conversaciones')).cuerpo.conversaciones;
      assert.strictEqual(leerRegistro().length, antes.total.consultas, 'cada consulta se guarda en el momento');
      await reiniciar();

      // La cookie de antes sigue valiendo: la clave de firma esta en la base.
      assert.strictEqual((await api('/api/sesion')).estadoHttp, 200);
      const despues = (await api('/api/consumo')).cuerpo;
      assert.deepStrictEqual(despues.total, antes.total);
      assert.deepStrictEqual(despues.usuarios, antes.usuarios);
      assert.deepStrictEqual(despues.nodos, antes.nodos);
      assert.deepStrictEqual(despues.ultimas, antes.ultimas);
      assert.deepStrictEqual((await api('/api/conversaciones')).cuerpo.conversaciones, conversacionesAntes);

      await reposo();
      assert.strictEqual((await chat()).estadoHttp, 200);
      await esperar(async () => (await api('/api/consumo')).cuerpo.total.consultas === antes.total.consultas + 1, 'se cuenta la consulta nueva');
      const ultima = leerRegistro().pop();
      assert.strictEqual(ultima.usuario, 'admin1');
      assert.strictEqual(ultima.resultado, 'ok');
    });

    await prueba('con una base nueva, importa los datos viejos en JSON (usuarios, conversaciones, consultas, nodos y sesiones)', async () => {
      const viejos = path.join(DATOS, 'json-viejo');
      const usuarios = consultarDb('SELECT usuario, nombre, sal, hash FROM usuarios');
      const secreto = consultarDb("SELECT valor FROM ajustes WHERE clave = 'secretoSesion'")[0].valor;
      fs.mkdirSync(path.join(viejos, 'conversaciones', 'admin2'), { recursive: true });
      fs.writeFileSync(path.join(viejos, 'usuarios.json'), JSON.stringify(usuarios));
      fs.writeFileSync(path.join(viejos, 'secreto.key'), secreto + '\n');
      fs.writeFileSync(path.join(viejos, 'nodos.json'), JSON.stringify({ 'pc-vieja': 7 }));
      fs.writeFileSync(path.join(viejos, 'conversaciones', 'admin2', '0123456789abcdef.json'), JSON.stringify({
        id: '0123456789abcdef', titulo: 'Conversacion vieja', creada: '2026-11-01T10:00:00.000Z', actualizada: '2026-11-01T10:01:00.000Z',
        mensajes: [
          { rol: 'usuario', texto: 'pregunta vieja', fecha: '2026-11-01T10:00:00.000Z' },
          { rol: 'asistente', texto: 'respuesta vieja', fecha: '2026-11-01T10:01:00.000Z', incompleta: true, motivo: 'cortada' },
        ],
      }));
      fs.writeFileSync(path.join(viejos, 'consultas.jsonl'), [
        { fecha: '2026-11-01T10:01:00.000Z', usuario: 'admin2', conversacion: '0123456789abcdef', nodo: 'pc-vieja', numero: 7, gpu: 'GPU vieja', tokensEntrada: 10, tokensSalida: 20, tokensPorSegundo: 40, msPrimerToken: 300, msTotal: 900, intentos: 1, resultado: 'ok' },
        { fecha: '2026-11-01T10:02:00.000Z', usuario: 'admin2', conversacion: '0123456789abcdef', nodo: null, numero: null, gpu: null, tokensEntrada: null, tokensSalida: null, tokensPorSegundo: null, msPrimerToken: null, msTotal: 5, intentos: 0, resultado: 'sin_nodos' },
      ].map((l) => JSON.stringify(l)).join('\n') + '\n{"fecha":"2026-11-01T10:03:00.000Z","usu');

      await reiniciar({ ALAN_DB: path.join(DATOS, 'importada.db'), ALAN_DATOS_JSON: viejos });
      assert.match(salida, /Se importaron los datos viejos .*3 usuarios, 1 conversaciones \(2 mensajes\), 2 consultas, 1 numeros de nodo; 1 registros danados/);
      assert.strictEqual((await api('/api/sesion', { cookie: sesionAdmin2 })).estadoHttp, 200, 'la sesion abierta sigue valiendo');
      const lista = (await api('/api/conversaciones', { cookie: sesionAdmin2 })).cuerpo.conversaciones;
      assert.deepStrictEqual(lista.map((c) => [c.titulo, c.mensajes]), [['Conversacion vieja', 2]]);
      const vieja = (await api('/api/conversaciones/0123456789abcdef', { cookie: sesionAdmin2 })).cuerpo;
      assert.strictEqual(vieja.mensajes[1].incompleta, true);
      assert.strictEqual(vieja.mensajes[1].motivo, 'cortada');
      const consumo = (await api('/api/consumo')).cuerpo;
      assert.deepStrictEqual([consumo.total.consultas, consumo.total.correctas, consumo.total.tokensSalida], [2, 1, 20]);
      assert.deepStrictEqual(consumo.nodos.map((n) => [n.nodo, n.numero, n.gpu]), [['pc-vieja', 7, 'GPU vieja']]);
      assert.strictEqual((await iniciarSesion('admin3')).estadoHttp, 200, 'las contrasenas se importan con su hash');

      // No importa dos veces: al arrancar de nuevo con la misma base no repite nada.
      await reiniciar({ ALAN_DB: path.join(DATOS, 'importada.db'), ALAN_DATOS_JSON: viejos });
      assert.strictEqual((await api('/api/consumo')).cuerpo.total.consultas, 2);
    });
  } finally {
    for (const n of simulados) await n.cerrar().catch(() => {});
    balanceador.kill();
    await pausa(300);
    fs.rmSync(rutaConfig, { force: true });
    fs.rmSync(DATOS, { recursive: true, force: true });
  }

  console.log(`\n${aprobadas} pruebas bien, ${fallidas.length} con fallas.`);
  if (fallidas.length > 0) {
    console.log('\n--- Salida del balanceador ---\n' + salida);
    process.exitCode = 1;
  }
}

principal().catch((e) => { console.error(e); process.exit(1); });
