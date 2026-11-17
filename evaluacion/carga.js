#!/usr/bin/env node
'use strict';
/*
 * Herramienta de carga del cluster Alan (RF-35).
 *
 * Simula N usuarios que chatean a la vez con Alan por la misma API que usa el navegador:
 * cada uno inicia sesion, abre una conversacion propia y envia M preguntas seguidas
 * (de evaluacion/preguntas.json), esperando cada respuesta completa antes de la siguiente.
 * Mientras tanto mira /api/estado para registrar como se reparte la carga entre los nodos.
 *
 * Al final muestra un resumen (tiempos, tokens/s, reparto por nodo, a donde fueron las
 * consultas pesadas) y guarda todo en evaluacion/resultados/ (JSON con el detalle y CSV
 * con una fila por consulta, para planillas).
 *
 * Sin dependencias: Node 18+.
 *
 * Uso:
 *   node carga.js                               6 usuarios, 3 preguntas cada uno
 *   node carga.js --usuarios 12 --consultas 4
 *   node carga.js --url https://sistemasdistribuidos.playit.plus
 *   node carga.js --solo-largas                 todas pesadas
 *   node carga.js --escalonado 500              un usuario nuevo cada 500 ms (no todos juntos)
 *   node carga.js --etiqueta 3-nodos            nombre de la corrida en los archivos de salida
 *   node carga.js --conservar                   no borra las conversaciones de prueba al final
 *
 * Cuentas: los usuarios simulados se reparten entre las cuentas de ALAN_CUENTAS
 * ("usuario:clave,usuario:clave"). Sin esa variable se usan las de scripts/semilla.js.
 * Varios usuarios simulados pueden usar la misma cuenta: cada uno tiene su sesion y su
 * conversacion.
 *
 * Las consultas quedan en el registro de consumo del balanceador como cualquier otra (sirven
 * para la demo). Las conversaciones de prueba se borran al terminar, salvo --conservar.
 */

const fs = require('fs');
const { urlBalanceador, cuentas: leerCuentas, preguntas: leerPreguntas, crearCliente, percentil, promedio, r1, guardar } = require('./cliente');

// ---------- Argumentos ----------
function argumentos(argv) {
  const a = { usuarios: 6, consultas: 3, escalonado: 0, url: null, soloLargas: false, soloCortas: false, conservar: false, etiqueta: '' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const sig = () => { const v = argv[++i]; if (v === undefined) fallar(`Falta el valor de ${k}`); return v; };
    if (k === '--usuarios') a.usuarios = entero(sig(), k);
    else if (k === '--consultas') a.consultas = entero(sig(), k);
    else if (k === '--escalonado') a.escalonado = entero(sig(), k, 0);
    else if (k === '--url') a.url = sig();
    else if (k === '--etiqueta') a.etiqueta = sig().replace(/[^a-zA-Z0-9_-]/g, '-');
    else if (k === '--solo-largas') a.soloLargas = true;
    else if (k === '--solo-cortas') a.soloCortas = true;
    else if (k === '--conservar') a.conservar = true;
    else if (k === '-h' || k === '--help') { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); process.exit(0); }
    else fallar(`Opcion desconocida: ${k} (ver --help)`);
  }
  return a;
}
function entero(v, k, min = 1) { const n = Number(v); if (!Number.isInteger(n) || n < min) fallar(`${k} tiene que ser un entero >= ${min}`); return n; }
function fallar(msg) { console.error(`ERROR: ${msg}`); process.exit(1); }

const args = argumentos(process.argv.slice(2));
const URL_BASE = urlBalanceador(args.url);
let cuentas;
try { cuentas = leerCuentas(); } catch (e) { fallar(e.message); }
const preguntas = leerPreguntas({ soloLargas: args.soloLargas, soloCortas: args.soloCortas });
if (!preguntas.length) fallar('No hay preguntas para usar.');
const { pedir, iniciarSesion, crearConversacion, borrarConversacion, consultar: consultarApi } = crearCliente(URL_BASE);

async function consultar(cookie, idConv, pregunta) {
  const f = await consultarApi(cookie, idConv, pregunta.texto);
  const caracteres = f.respuesta.length;
  delete f.respuesta;
  return { pregunta: pregunta.id, tipo: pregunta.tipo, ...f, caracteres };
}

// ---------- Un usuario simulado ----------
async function usuarioSimulado(n, filas, conversaciones) {
  const cuenta = cuentas[(n - 1) % cuentas.length];
  const cookie = await iniciarSesion(cuenta);
  const idConv = await crearConversacion(cookie);
  conversaciones.push({ cookie, id: idConv });
  for (let i = 0; i < args.consultas; i++) {
    // Cada usuario arranca en otra pregunta, asi no van todos con la misma.
    const pregunta = preguntas[((n - 1) * args.consultas + i) % preguntas.length];
    const fila = await consultar(cookie, idConv, pregunta);
    fila.usuarioSimulado = n; fila.cuenta = cuenta.usuario; fila.orden = i + 1;
    fila.inicio = new Date().toISOString();
    filas.push(fila);
    const marca = fila.resultado === 'ok'
      ? `nodo ${fila.numero} (${fila.gpu}) | ${fila.tokensEntrada}+${fila.tokensSalida} tokens | ${fila.tokensPorSegundo} t/s | primer token ${fila.msPrimerToken} ms | total ${(fila.msTotal / 1000).toFixed(1)} s${fila.intentos > 1 ? ` | ${fila.intentos} intentos` : ''}`
      : `${fila.resultado.toUpperCase()}: ${fila.codigo}`;
    console.log(`  usuario ${String(n).padStart(2)} | ${pregunta.id} ${pregunta.tipo.padEnd(5)} | ${marca}`);
  }
}

// ---------- Muestreo de /api/estado ----------
function muestreador(cookie) {
  const porNodo = new Map(); // id -> { numero, gpu, tps, maxActivas, maxCarga, paralelo, sumaActivas, muestras }
  let maxCola = 0; let muestras = 0; let detenido = false; let error = null;
  const vuelta = async () => {
    while (!detenido) {
      try {
        const r = await pedir('GET', '/api/estado', { cookie });
        if (r.ok) {
          const j = await r.json();
          muestras++;
          maxCola = Math.max(maxCola, (j.balanceador && j.balanceador.enCola) || 0);
          for (const nd of j.nodos || []) {
            const p = porNodo.get(nd.id) || { numero: nd.numero, gpu: nd.gpu, tokensPorSegundo: nd.tokensPorSegundo, paralelo: nd.paralelo, maxActivas: 0, maxCarga: 0, sumaActivas: 0, muestras: 0, estados: new Set() };
            p.maxActivas = Math.max(p.maxActivas, nd.activas || 0);
            p.maxCarga = Math.max(p.maxCarga, nd.cargaRelativa || 0);
            p.sumaActivas += nd.activas || 0; p.muestras++;
            p.estados.add(nd.estado);
            porNodo.set(nd.id, p);
          }
        }
      } catch (e) { error = e.message; }
      await new Promise((r) => setTimeout(r, 1000));
    }
  };
  const promesa = vuelta();
  return {
    async detener() { detenido = true; await promesa; return { muestras, maxCola, error, porNodo }; },
  };
}

// ---------- Resumen ----------
function resumir(filas, segundos, muestreo) {
  const ok = filas.filter((f) => f.resultado === 'ok');
  const nodos = {};
  for (const f of ok) {
    const n = nodos[f.nodo] || (nodos[f.nodo] = { numero: f.numero, gpu: f.gpu, consultas: 0, cortas: 0, largas: 0, tokensEntrada: 0, tokensSalida: 0, tps: [], primerToken: [] });
    n.consultas++; n[f.tipo === 'larga' ? 'largas' : 'cortas']++;
    n.tokensEntrada += f.tokensEntrada || 0; n.tokensSalida += f.tokensSalida || 0;
    n.tps.push(f.tokensPorSegundo); n.primerToken.push(f.msPrimerToken);
  }
  const tablaNodos = Object.entries(nodos).sort((a, b) => a[1].numero - b[1].numero).map(([id, n]) => {
    const m = muestreo.porNodo.get(id);
    return {
      id, numero: n.numero, gpu: n.gpu, consultas: n.consultas, porcentaje: r1((100 * n.consultas) / ok.length),
      cortas: n.cortas, largas: n.largas, tokensEntrada: n.tokensEntrada, tokensSalida: n.tokensSalida,
      tokensPorSegundoPromedio: r1(promedio(n.tps)), msPrimerTokenPromedio: Math.round(promedio(n.primerToken)),
      capacidadMedida: m ? m.tokensPorSegundo : null, slots: m ? m.paralelo : null,
      maxActivas: m ? m.maxActivas : null, activasPromedio: m && m.muestras ? r1(m.sumaActivas / m.muestras) : null,
      maxCargaRelativa: m ? r1(m.maxCarga) : null,
    };
  });
  const tokensSalida = ok.reduce((a, f) => a + (f.tokensSalida || 0), 0);
  const porCodigo = {};
  for (const f of filas) if (f.resultado !== 'ok') porCodigo[f.codigo] = (porCodigo[f.codigo] || 0) + 1;
  return {
    consultas: filas.length, ok: ok.length, rechazadas: filas.filter((f) => f.resultado === 'rechazada').length,
    errores: filas.filter((f) => f.resultado === 'error').length, fallasPorCodigo: porCodigo,
    conReintento: ok.filter((f) => f.intentos > 1).length,
    segundos: r1(segundos), consultasPorMinuto: r1((ok.length / segundos) * 60),
    tokensSalidaTotal: tokensSalida, tokensPorSegundoCluster: r1(tokensSalida / segundos),
    msPrimerToken: { p50: percentil(ok.map((f) => f.msPrimerToken), 50), p95: percentil(ok.map((f) => f.msPrimerToken), 95), max: percentil(ok.map((f) => f.msPrimerToken), 100) },
    sTotal: { p50: r1(percentil(ok.map((f) => f.msTotal), 50) / 1000), p95: r1(percentil(ok.map((f) => f.msTotal), 95) / 1000) },
    tokensPorSegundoPorConsulta: { promedio: r1(promedio(ok.map((f) => f.tokensPorSegundo))), min: percentil(ok.map((f) => f.tokensPorSegundo), 0) },
    maxEnCola: muestreo.maxCola,
    nodosVistos: [...muestreo.porNodo.entries()].map(([id, m]) => ({ id, numero: m.numero, gpu: m.gpu, estados: [...m.estados] })),
    nodos: tablaNodos,
  };
}

function imprimir(r) {
  const l = (t) => console.log(t);
  l('\n=====================================================================');
  l(` RESULTADO  ${args.usuarios} usuarios x ${args.consultas} consultas  (${URL_BASE})`);
  l('=====================================================================');
  l(` Consultas:        ${r.ok} bien de ${r.consultas}` + (r.rechazadas ? ` | ${r.rechazadas} rechazadas (cola llena / sin nodos)` : '') + (r.errores ? ` | ${r.errores} con error` : ''));
  if (Object.keys(r.fallasPorCodigo).length) l(` Fallas:           ${Object.entries(r.fallasPorCodigo).map(([k, v]) => `${k} x${v}`).join(', ')}`);
  if (r.conReintento) l(` Con reintento:    ${r.conReintento} (fallo un nodo antes del primer token y se resolvio en otro)`);
  l(` Duracion:         ${r.segundos} s   (${r.consultasPorMinuto} consultas/min)`);
  l(` Cluster:          ${r.tokensPorSegundoCluster} tokens/s generados en total`);
  l(` Por consulta:     ${r.tokensPorSegundoPorConsulta.promedio} t/s promedio (minimo ${r.tokensPorSegundoPorConsulta.min})`);
  l(` Primer token:     p50 ${r.msPrimerToken.p50} ms | p95 ${r.msPrimerToken.p95} ms | max ${r.msPrimerToken.max} ms   (RNF-05: < 3000 ms sin carga)`);
  l(` Respuesta total:  p50 ${r.sTotal.p50} s | p95 ${r.sTotal.p95} s`);
  l(` Cola:             maximo ${r.maxEnCola} esperando`);
  l('\n Reparto por nodo:');
  l('   Nodo  GPU                          Consultas    Cortas Largas  t/s prom  Capacidad  Max activas/slots  Max carga rel.');
  for (const n of r.nodos) {
    l(`   ${String(n.numero).padEnd(5)} ${String(n.gpu).slice(0, 28).padEnd(28)} ${String(n.consultas).padStart(4)} (${String(n.porcentaje).padStart(4)} %) ${String(n.cortas).padStart(6)} ${String(n.largas).padStart(6)} ${String(n.tokensPorSegundoPromedio).padStart(9)} ${String(n.capacidadMedida ?? '-').padStart(10)} ${String(`${n.maxActivas ?? '-'}/${n.slots ?? '-'}`).padStart(18)} ${String(n.maxCargaRelativa ?? '-').padStart(15)}`);
  }
  const sinTrabajo = r.nodosVistos.filter((v) => !r.nodos.some((n) => n.id === v.id));
  for (const v of sinTrabajo) l(`   ${String(v.numero).padEnd(5)} ${String(v.gpu).slice(0, 28).padEnd(28)}    0   (estado: ${v.estados.join(', ')})`);
  l('=====================================================================');
}

function csv(filas) {
  const cols = ['usuarioSimulado', 'cuenta', 'orden', 'pregunta', 'tipo', 'resultado', 'codigo', 'numero', 'nodo', 'gpu', 'tokensEntrada', 'tokensSalida', 'tokensPorSegundo', 'msPrimerToken', 'msPrimerTokenNodo', 'msTotal', 'intentos', 'inicio'];
  const esc = (v) => (v === null || v === undefined ? '' : /[",\n;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  return [cols.join(','), ...filas.map((f) => cols.map((c) => esc(f[c])).join(','))].join('\n') + '\n';
}

// ---------- Principal ----------
(async () => {
  console.log(`Carga sobre ${URL_BASE}: ${args.usuarios} usuarios simulados x ${args.consultas} consultas` +
    `${args.escalonado ? `, uno nuevo cada ${args.escalonado} ms` : ', todos a la vez'}` +
    ` | preguntas: ${args.soloLargas ? 'solo largas' : args.soloCortas ? 'solo cortas' : 'cortas y largas'}`);

  let cookieMonitor;
  try { cookieMonitor = await iniciarSesion(cuentas[0]); } catch (e) { fallar(`${e.message}. ¿Esta encendido el balanceador en ${URL_BASE}? ¿Cambiaron las claves? (ALAN_CUENTAS)`); }
  const estado = await (await pedir('GET', '/api/estado', { cookie: cookieMonitor })).json();
  const listos = (estado.nodos || []).filter((n) => n.estado === 'listo');
  console.log(`Nodos listos: ${listos.length ? listos.map((n) => `${n.numero} (${n.gpu}, ${n.paralelo} slots, ${n.tokensPorSegundo} t/s)`).join(' | ') : 'ninguno'}`);
  if (!listos.length) console.log('AVISO: no hay nodos listos; las consultas van a fallar con sin_nodos.');
  console.log('');

  const filas = []; const conversaciones = []; const fallasUsuario = [];
  const monitor = muestreador(cookieMonitor);
  const t0 = performance.now();
  const tareas = [];
  for (let n = 1; n <= args.usuarios; n++) {
    tareas.push(usuarioSimulado(n, filas, conversaciones).catch((e) => { fallasUsuario.push(`usuario ${n}: ${e.message}`); console.log(`  usuario ${String(n).padStart(2)} | NO PUDO EMPEZAR: ${e.message}`); }));
    if (args.escalonado && n < args.usuarios) await new Promise((r) => setTimeout(r, args.escalonado));
  }
  await Promise.all(tareas);
  const segundos = (performance.now() - t0) / 1000;
  const muestreo = await monitor.detener();

  if (!args.conservar) {
    await Promise.all(conversaciones.map((c) => borrarConversacion(c.cookie, c.id)));
  }

  if (!filas.length) fallar(`Ninguna consulta llego a enviarse. ${fallasUsuario[0] || ''}`);
  const resumen = resumir(filas, segundos, muestreo);
  imprimir(resumen);

  const base = guardar('carga', args.etiqueta, {
    json: JSON.stringify({ fecha: new Date().toISOString(), url: URL_BASE, parametros: args, fallasUsuario, resumen, consultas: filas }, null, 2),
    csv: csv(filas),
  });
  console.log(` Guardado: ${base}.json y .csv`);
  if (!args.conservar) console.log(' Conversaciones de prueba borradas (las consultas siguen en Consumo).');
})().catch((e) => fallar(e.stack || e.message));
