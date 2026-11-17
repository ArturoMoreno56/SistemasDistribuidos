#!/usr/bin/env node
'use strict';
/*
 * Comparacion del cluster Alan contra un modelo en la nube (RF-36).
 *
 * Hace las mismas preguntas (evaluacion/preguntas.json), con el mismo prompt de sistema,
 * temperatura y max_tokens (balanceador/config/alan.json), al cluster (por la API del
 * balanceador, como un usuario) y a un modelo en la nube. Las consultas van de a una, sin
 * carga, para medir velocidad pura. Mide:
 *   - velocidad: tiempo hasta el primer token, tiempo total, tokens/s
 *   - costo: tokens de entrada y salida x precio del proveedor (el cluster: 0, hardware propio)
 *   - calidad: deja las dos respuestas lado a lado en un .md para calificarlas a mano (1 a 5),
 *     y cuenta automaticamente las respuestas que pasan a caracteres chinos/japoneses/coreanos
 *     (problema conocido del modelo local).
 *
 * La nube se usa con la API compatible con OpenAI (/chat/completions), que ofrecen Gemini,
 * Groq, OpenAI, OpenRouter y otros. Configuracion por variables de entorno, o en
 * evaluacion/.env (fuera de git):
 *   NUBE_API_KEY         clave de API (obligatoria salvo --solo-cluster)
 *   NUBE_MODELO          nombre del modelo en ese proveedor (obligatorio)
 *   NUBE_URL             URL base de la API. Opcional si se usa --proveedor
 *   NUBE_PRECIO_ENTRADA  USD por millon de tokens de entrada (para el costo; opcional)
 *   NUBE_PRECIO_SALIDA   USD por millon de tokens de salida (opcional)
 *
 * Uso:
 *   node comparacion.js --proveedor gemini                 (NUBE_MODELO en el .env)
 *   node comparacion.js --proveedor groq --repeticiones 2
 *   node comparacion.js --solo-cluster                     solo mide el cluster
 *   node comparacion.js --solo-cortas | --solo-largas | --max 5
 *   node comparacion.js --url https://sistemasdistribuidos.playit.plus --etiqueta 3-nodos
 *
 * Los datos de las preguntas salen a la nube solo al correr esta herramienta (RNF-10).
 */

const fs = require('fs');
const path = require('path');
const { RAIZ, urlBalanceador, cuentas, preguntas: leerPreguntas, crearCliente, percentil, promedio, r1, guardar } = require('./cliente');

const PROVEEDORES = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  groq: 'https://api.groq.com/openai/v1',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  anthropic: 'https://api.anthropic.com/v1',
};

function fallar(msg) { console.error(`ERROR: ${msg}`); process.exit(1); }

function argumentos(argv) {
  const a = { url: null, proveedor: null, repeticiones: 1, soloCluster: false, soloCortas: false, soloLargas: false, max: 0, etiqueta: '' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const sig = () => { const v = argv[++i]; if (v === undefined) fallar(`Falta el valor de ${k}`); return v; };
    if (k === '--url') a.url = sig();
    else if (k === '--proveedor') { a.proveedor = sig().toLowerCase(); if (!PROVEEDORES[a.proveedor]) fallar(`Proveedor desconocido. Opciones: ${Object.keys(PROVEEDORES).join(', ')} (u otro con NUBE_URL)`); }
    else if (k === '--repeticiones') { a.repeticiones = Number(sig()); if (!Number.isInteger(a.repeticiones) || a.repeticiones < 1) fallar('--repeticiones tiene que ser un entero >= 1'); }
    else if (k === '--max') { a.max = Number(sig()); if (!Number.isInteger(a.max) || a.max < 1) fallar('--max tiene que ser un entero >= 1'); }
    else if (k === '--etiqueta') a.etiqueta = sig().replace(/[^a-zA-Z0-9_-]/g, '-');
    else if (k === '--solo-cluster') a.soloCluster = true;
    else if (k === '--solo-cortas') a.soloCortas = true;
    else if (k === '--solo-largas') a.soloLargas = true;
    else if (k === '-h' || k === '--help') { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); process.exit(0); }
    else fallar(`Opcion desconocida: ${k} (ver --help)`);
  }
  return a;
}

const args = argumentos(process.argv.slice(2));
const RUTA_ENV = path.join(__dirname, '.env');
if (fs.existsSync(RUTA_ENV)) process.loadEnvFile(RUTA_ENV);

const alan = JSON.parse(fs.readFileSync(path.join(RAIZ, 'balanceador', 'config', 'alan.json'), 'utf8'));
const URL_CLUSTER = urlBalanceador(args.url);
const nube = {
  url: (process.env.NUBE_URL || (args.proveedor && PROVEEDORES[args.proveedor]) || '').replace(/\/+$/, ''),
  modelo: process.env.NUBE_MODELO || '',
  clave: process.env.NUBE_API_KEY || '',
  precioEntrada: Number(process.env.NUBE_PRECIO_ENTRADA) || null,
  precioSalida: Number(process.env.NUBE_PRECIO_SALIDA) || null,
};
if (!args.soloCluster) {
  if (!nube.url) fallar('Falta la nube: use --proveedor (gemini, groq, openai, openrouter, anthropic) o NUBE_URL. Para medir solo el cluster: --solo-cluster');
  if (!nube.modelo) fallar('Falta NUBE_MODELO (nombre del modelo en el proveedor), en evaluacion/.env o como variable de entorno.');
  if (!nube.clave) fallar('Falta NUBE_API_KEY, en evaluacion/.env o como variable de entorno.');
}

let lista = leerPreguntas({ soloCortas: args.soloCortas, soloLargas: args.soloLargas });
if (args.max) lista = lista.slice(0, args.max);

// Caracteres chinos, japoneses y coreanos: el modelo local a veces pasa a ellos a mitad de respuesta.
const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/;

// ---------- Nube ----------
async function consultarNube(promptSistema, texto) {
  const t0 = performance.now();
  const fila = { resultado: 'ok', codigo: null, tokensEntrada: null, tokensSalida: null, tokensPorSegundo: null, msPrimerToken: null, msTotal: null, respuesta: '' };
  let res;
  try {
    res = await fetch(`${nube.url}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${nube.clave}` },
      body: JSON.stringify({
        model: nube.modelo,
        messages: [{ role: 'system', content: promptSistema }, { role: 'user', content: texto }],
        stream: true, max_tokens: alan.maxTokens, temperature: alan.temperatura,
        stream_options: { include_usage: true },
      }),
    });
  } catch (e) {
    return { ...fila, resultado: 'error', codigo: `sin_conexion: ${e.message}`, msTotal: Math.round(performance.now() - t0) };
  }
  if (!res.ok) {
    const cuerpo = await res.text().catch(() => '');
    return { ...fila, resultado: 'error', codigo: `http_${res.status}: ${cuerpo.slice(0, 200)}`, msTotal: Math.round(performance.now() - t0) };
  }
  const dec = new TextDecoder();
  let pendiente = '';
  let tPrimer = null;
  try {
    for await (const trozo of res.body) {
      pendiente += dec.decode(trozo, { stream: true });
      let fin;
      while ((fin = pendiente.indexOf('\n')) >= 0) {
        const linea = pendiente.slice(0, fin).trim();
        pendiente = pendiente.slice(fin + 1);
        if (!linea.startsWith('data:')) continue;
        const dato = linea.slice(5).trim();
        if (dato === '[DONE]') continue;
        let j; try { j = JSON.parse(dato); } catch { continue; }
        const delta = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
        if (delta) {
          if (tPrimer === null) { tPrimer = performance.now(); fila.msPrimerToken = Math.round(tPrimer - t0); }
          fila.respuesta += delta;
        }
        if (j.usage) {
          fila.tokensEntrada = j.usage.prompt_tokens ?? fila.tokensEntrada;
          fila.tokensSalida = j.usage.completion_tokens ?? fila.tokensSalida;
        }
      }
    }
  } catch (e) {
    fila.resultado = 'error'; fila.codigo = `cortada: ${e.message}`;
  }
  const tFin = performance.now();
  fila.msTotal = Math.round(tFin - t0);
  if (fila.tokensSalida === null) fila.tokensSalida = Math.round(fila.respuesta.length / 4); // estimado si el proveedor no informa
  if (tPrimer !== null && tFin - tPrimer > 50) fila.tokensPorSegundo = r1(fila.tokensSalida / ((tFin - tPrimer) / 1000));
  if (fila.resultado === 'ok' && !fila.respuesta) { fila.resultado = 'error'; fila.codigo = 'respuesta_vacia'; }
  return fila;
}

// ---------- Resumen ----------
function resumirLado(filas, conCosto) {
  const ok = filas.filter((f) => f.resultado === 'ok');
  const tokE = ok.reduce((a, f) => a + (f.tokensEntrada || 0), 0);
  const tokS = ok.reduce((a, f) => a + (f.tokensSalida || 0), 0);
  let costo = 0;
  if (conCosto) costo = nube.precioEntrada === null && nube.precioSalida === null ? null : (tokE * (nube.precioEntrada || 0) + tokS * (nube.precioSalida || 0)) / 1e6;
  return {
    consultas: filas.length, ok: ok.length, errores: filas.length - ok.length,
    msPrimerToken: { promedio: Math.round(promedio(ok.map((f) => f.msPrimerToken)) || 0), p50: percentil(ok.map((f) => f.msPrimerToken), 50), p95: percentil(ok.map((f) => f.msPrimerToken), 95) },
    sTotalPromedio: r1((promedio(ok.map((f) => f.msTotal)) || 0) / 1000),
    tokensPorSegundoPromedio: r1(promedio(ok.map((f) => f.tokensPorSegundo))),
    tokensEntrada: tokE, tokensSalida: tokS,
    largoRespuestaPromedio: Math.round(promedio(ok.map((f) => f.respuesta.length)) || 0),
    conCaracteresCJK: ok.filter((f) => CJK.test(f.respuesta)).length,
    costoUSD: costo === null ? null : Math.round(costo * 1e6) / 1e6,
    costoPor1000ConsultasUSD: costo === null || !ok.length ? null : Math.round((costo / ok.length) * 1000 * 1e4) / 1e4,
  };
}

function markdown(resumen, filas) {
  const c = resumen.cluster; const n = resumen.nube;
  const v = (x) => (x === null || x === undefined ? '-' : x);
  const L = [];
  L.push(`# Comparacion: cluster Alan vs ${resumen.nombreNube}`, '');
  L.push(`Fecha: ${resumen.fecha}. Cluster: ${resumen.urlCluster} (${resumen.nodos.map((x) => `nodo ${x.numero}: ${x.gpu}`).join(', ') || 'sin datos de nodos'}).`);
  L.push(`Mismo prompt de sistema, temperatura ${alan.temperatura} y max_tokens ${alan.maxTokens}. Consultas de a una, sin carga. ${resumen.preguntas} preguntas x ${args.repeticiones} repeticion(es).`, '');
  L.push('## Resumen', '');
  L.push(`| | Cluster Alan (Qwen2.5 7B local) | ${resumen.nombreNube} |`, '|---|---|---|');
  const fila = (t, a, b) => L.push(`| ${t} | ${v(a)} | ${v(b)} |`);
  fila('Consultas bien', `${c.ok} de ${c.consultas}`, n && `${n.ok} de ${n.consultas}`);
  fila('Primer token, promedio (ms)', c.msPrimerToken.promedio, n && n.msPrimerToken.promedio);
  fila('Primer token, p95 (ms)', c.msPrimerToken.p95, n && n.msPrimerToken.p95);
  fila('Tiempo total promedio (s)', c.sTotalPromedio, n && n.sTotalPromedio);
  fila('Tokens/s promedio', c.tokensPorSegundoPromedio, n && n.tokensPorSegundoPromedio);
  fila('Tokens de salida (total)', c.tokensSalida, n && n.tokensSalida);
  fila('Largo promedio de respuesta (caracteres)', c.largoRespuestaPromedio, n && n.largoRespuestaPromedio);
  fila('Respuestas con caracteres chinos/japoneses/coreanos', c.conCaracteresCJK, n && n.conCaracteresCJK);
  fila('Costo de esta prueba (USD)', '0 (hardware propio)', n && (n.costoUSD === null ? 'sin precio cargado' : n.costoUSD));
  fila('Costo por 1000 consultas (USD)', '0 (+ electricidad)', n && (n.costoPor1000ConsultasUSD === null ? 'sin precio cargado' : n.costoPor1000ConsultasUSD));
  L.push('', '## Calidad (calificar a mano)', '', 'Para cada pregunta, poner una nota de 1 a 5 a cada respuesta: correcta, completa, en español y en el personaje de mayordomo.', '');
  for (const f of filas) {
    L.push(`### ${f.pregunta} (${f.categoria}, ${f.tipo})${args.repeticiones > 1 ? ` - repeticion ${f.repeticion}` : ''}`, '');
    L.push('> ' + f.texto.split('\n')[0].slice(0, 300) + (f.texto.length > 300 || f.texto.includes('\n') ? ' [...]' : ''), '');
    const cl = f.cluster;
    L.push(`**Cluster** (nodo ${v(cl.numero)}, ${v(cl.msPrimerToken)} ms al primer token, ${v(cl.tokensPorSegundo)} t/s, ${(cl.msTotal / 1000).toFixed(1)} s)${CJK.test(cl.respuesta) ? ' **[caracteres CJK]**' : ''} - Nota: __`, '');
    L.push(cl.resultado === 'ok' ? cl.respuesta.trim() : `_Error: ${cl.codigo}_`, '');
    if (f.nube) {
      const nb = f.nube;
      L.push(`**${resumen.nombreNube}** (${v(nb.msPrimerToken)} ms al primer token, ${v(nb.tokensPorSegundo)} t/s, ${(nb.msTotal / 1000).toFixed(1)} s)${CJK.test(nb.respuesta) ? ' **[caracteres CJK]**' : ''} - Nota: __`, '');
      L.push(nb.resultado === 'ok' ? nb.respuesta.trim() : `_Error: ${nb.codigo}_`, '');
    }
    L.push('---', '');
  }
  return L.join('\n');
}

// ---------- Principal ----------
(async () => {
  const nombreNube = args.soloCluster ? null : `${nube.modelo} (${args.proveedor || new URL(nube.url).host})`;
  console.log(`Cluster: ${URL_CLUSTER}${nombreNube ? ` | Nube: ${nombreNube}` : ' | solo cluster'}`);
  console.log(`${lista.length} preguntas x ${args.repeticiones} repeticion(es), de a una\n`);

  const cliente = crearCliente(URL_CLUSTER);
  const cuenta = cuentas()[0];
  let cookie;
  try { cookie = await cliente.iniciarSesion(cuenta); } catch (e) { fallar(`${e.message}. ¿Esta encendido el balanceador? ¿Cambiaron las claves? (ALAN_CUENTAS)`); }
  const sesion = await (await cliente.pedir('GET', '/api/sesion', { cookie })).json().catch(() => ({}));
  const promptSistema = alan.promptSistema.replace(/\{nombre\}/g, sesion.nombre || cuenta.usuario);
  const estado = await (await cliente.pedir('GET', '/api/estado', { cookie })).json();
  const nodos = (estado.nodos || []).filter((x) => x.estado === 'listo').map((x) => ({ numero: x.numero, gpu: x.gpu, tokensPorSegundo: x.tokensPorSegundo }));
  if (!nodos.length) console.log('AVISO: el cluster no tiene nodos listos.');

  // Calentamiento sin medir: la primera consulta despues de un rato sin uso tarda mas en
  // arrancar (en la prueba, 2,6 s contra ~0,1 s de las siguientes) y ensuciaria el promedio.
  {
    const idConv = await cliente.crearConversacion(cookie);
    await cliente.consultar(cookie, idConv, 'Hola, Alan. Responda solo "Buenos días".');
    await cliente.borrarConversacion(cookie, idConv);
  }

  const filas = [];
  for (let rep = 1; rep <= args.repeticiones; rep++) {
    for (const p of lista) {
      // Una conversacion nueva por pregunta: sin historial, igual que la nube.
      const idConv = await cliente.crearConversacion(cookie);
      const cl = await cliente.consultar(cookie, idConv, p.texto);
      await cliente.borrarConversacion(cookie, idConv);
      const nb = args.soloCluster ? null : await consultarNube(promptSistema, p.texto);
      filas.push({ pregunta: p.id, categoria: p.categoria, tipo: p.tipo, texto: p.texto, repeticion: rep, cluster: cl, nube: nb });
      const m = (f) => (f.resultado === 'ok' ? `${String(f.msPrimerToken).padStart(5)} ms | ${String(f.tokensPorSegundo).padStart(6)} t/s | ${(f.msTotal / 1000).toFixed(1).padStart(5)} s` : `ERROR ${String(f.codigo).slice(0, 80)}`);
      console.log(`  ${p.id} ${p.tipo.padEnd(5)} cluster: ${m(cl)}${nb ? `   nube: ${m(nb)}` : ''}`);
    }
  }

  const resumen = {
    fecha: new Date().toISOString(), urlCluster: URL_CLUSTER, nombreNube: nombreNube || '-', nodos,
    preguntas: lista.length, repeticiones: args.repeticiones,
    configuracion: { temperatura: alan.temperatura, maxTokens: alan.maxTokens },
    cluster: resumirLado(filas.map((f) => f.cluster), false),
    nube: args.soloCluster ? null : resumirLado(filas.map((f) => f.nube), true),
  };

  const c = resumen.cluster; const n = resumen.nube;
  const col = (t, a, b) => console.log(`  ${t.padEnd(30)} ${String(a).padStart(14)}${n ? String(b).padStart(16) : ''}`);
  console.log('\n=====================================================================');
  console.log(' RESULTADO' + (n ? `          cluster vs ${nombreNube}` : ''));
  console.log('=====================================================================');
  col('', 'cluster', 'nube');
  col('Bien', `${c.ok}/${c.consultas}`, n && `${n.ok}/${n.consultas}`);
  col('Primer token promedio (ms)', c.msPrimerToken.promedio, n && n.msPrimerToken.promedio);
  col('Tiempo total promedio (s)', c.sTotalPromedio, n && n.sTotalPromedio);
  col('Tokens/s promedio', c.tokensPorSegundoPromedio, n && n.tokensPorSegundoPromedio);
  col('Con caracteres CJK', c.conCaracteresCJK, n && n.conCaracteresCJK);
  col('Costo (USD)', 0, n && (n.costoUSD === null ? 'sin precio' : n.costoUSD));
  col('Costo por 1000 consultas (USD)', 0, n && (n.costoPor1000ConsultasUSD === null ? 'sin precio' : n.costoPor1000ConsultasUSD));
  console.log('=====================================================================');

  const base = guardar('comparacion', args.etiqueta, {
    json: JSON.stringify({ resumen, consultas: filas }, null, 2),
    md: markdown(resumen, filas),
  });
  console.log(` Guardado: ${base}.json y .md (las respuestas lado a lado, para calificar a mano)`);
})().catch((e) => fallar(e.stack || e.message));
