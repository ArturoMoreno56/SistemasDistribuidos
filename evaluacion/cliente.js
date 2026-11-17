'use strict';
/*
 * Cliente minimo del balanceador de Alan, comun a carga.js y comparacion.js.
 * Usa la misma API que el navegador: login con cookie, conversaciones y mensajes por SSE.
 * Sin dependencias (fetch de Node 18+).
 */

const fs = require('fs');
const path = require('path');

const RAIZ = path.resolve(__dirname, '..');

function urlBalanceador(urlArg) {
  const cluster = JSON.parse(fs.readFileSync(path.join(RAIZ, 'cluster.json'), 'utf8'));
  return (urlArg || process.env.ALAN_URL || cluster.coordinador || 'http://localhost:3000').replace(/\/+$/, '');
}

// ALAN_CUENTAS = "usuario:clave,usuario:clave". Sin la variable, las de scripts/semilla.js.
function cuentas() {
  return (process.env.ALAN_CUENTAS || 'arturo:arturo123,ariel:ariel123,guillermo:guillermo123')
    .split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
      const i = s.indexOf(':');
      if (i < 1) throw new Error(`ALAN_CUENTAS mal escrita: "${s}" (formato usuario:clave)`);
      return { usuario: s.slice(0, i), clave: s.slice(i + 1) };
    });
}

// Preguntas de preguntas.json, intercaladas (2 cortas, 1 larga, ...) para que hasta una
// corrida corta tenga consultas pesadas.
function preguntas({ soloLargas = false, soloCortas = false } = {}) {
  const todas = JSON.parse(fs.readFileSync(path.join(__dirname, 'preguntas.json'), 'utf8')).preguntas;
  const cortas = todas.filter((p) => p.tipo !== 'larga');
  const largas = todas.filter((p) => p.tipo === 'larga');
  if (soloLargas) return largas;
  if (soloCortas) return cortas;
  const lista = [];
  while (cortas.length || largas.length) {
    lista.push(...cortas.splice(0, 2));
    if (largas.length) lista.push(largas.shift());
  }
  return lista;
}

function crearCliente(urlBase) {
  async function pedir(metodo, ruta, { cookie, cuerpo } = {}) {
    return fetch(urlBase + ruta, {
      method: metodo,
      headers: { ...(cuerpo ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
  }

  async function iniciarSesion(cuenta) {
    const res = await pedir('POST', '/api/login', { cuerpo: cuenta });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(`login de "${cuenta.usuario}" fallo: HTTP ${res.status} ${j.mensaje || ''}`.trim());
    }
    const lista = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
    const cookie = lista.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
    if (!cookie) throw new Error('el balanceador no devolvio la cookie de sesion');
    return cookie;
  }

  async function crearConversacion(cookie) {
    const res = await pedir('POST', '/api/conversaciones', { cookie, cuerpo: {} });
    if (!res.ok) throw new Error(`no se pudo crear la conversacion (HTTP ${res.status})`);
    return (await res.json()).id;
  }

  const borrarConversacion = (cookie, id) => pedir('DELETE', `/api/conversaciones/${id}`, { cookie }).catch(() => {});

  // Envia un mensaje y lee la respuesta SSE. Devuelve lo medido y el texto completo.
  // resultado: 'ok' | 'rechazada' (503: cola llena o sin nodos) | 'error'
  async function consultar(cookie, idConv, texto) {
    const t0 = performance.now();
    const fila = {
      resultado: 'ok', codigo: null, nodo: null, numero: null, gpu: null,
      tokensEntrada: null, tokensSalida: null, tokensPorSegundo: null, msPrimerTokenNodo: null,
      msPrimerToken: null, msTotal: null, intentos: null, respuesta: '',
    };
    let res;
    try {
      res = await pedir('POST', `/api/conversaciones/${idConv}/mensajes`, { cookie, cuerpo: { texto } });
    } catch {
      return { ...fila, resultado: 'error', codigo: 'sin_conexion', msTotal: Math.round(performance.now() - t0) };
    }
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      return { ...fila, resultado: res.status === 503 ? 'rechazada' : 'error', codigo: j.error || `http_${res.status}`, msTotal: Math.round(performance.now() - t0) };
    }
    const dec = new TextDecoder();
    let pendiente = '';
    try {
      for await (const trozo of res.body) {
        pendiente += dec.decode(trozo, { stream: true });
        let fin;
        while ((fin = pendiente.indexOf('\n\n')) >= 0) {
          const bloque = pendiente.slice(0, fin);
          pendiente = pendiente.slice(fin + 2);
          const linea = bloque.split('\n').find((l) => l.startsWith('data:'));
          if (!linea) continue;
          let ev; try { ev = JSON.parse(linea.slice(5).trim()); } catch { continue; }
          if (ev.tipo === 'inicio') { fila.nodo = ev.nodo; fila.numero = ev.numero; fila.gpu = ev.gpu; }
          else if (ev.tipo === 'texto') {
            if (fila.msPrimerToken === null) fila.msPrimerToken = Math.round(performance.now() - t0);
            fila.respuesta += ev.texto || '';
          } else if (ev.tipo === 'fin') {
            Object.assign(fila, {
              nodo: ev.nodo, numero: ev.numero, gpu: ev.gpu, tokensEntrada: ev.tokensEntrada, tokensSalida: ev.tokensSalida,
              tokensPorSegundo: ev.tokensPorSegundo, msPrimerTokenNodo: ev.msPrimerToken, intentos: ev.intentos,
            });
          } else if (ev.tipo === 'error') { fila.resultado = 'error'; fila.codigo = ev.codigo || 'error'; }
        }
      }
    } catch {
      fila.resultado = 'error'; fila.codigo = fila.codigo || 'cortada';
    }
    if (fila.resultado === 'ok' && fila.tokensSalida === null) { fila.resultado = 'error'; fila.codigo = 'sin_fin'; }
    fila.msTotal = Math.round(performance.now() - t0);
    return fila;
  }

  return { pedir, iniciarSesion, crearConversacion, borrarConversacion, consultar };
}

// Estadisticas
function percentil(valores, p) {
  const v = valores.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.max(0, Math.min(v.length - 1, Math.ceil((p / 100) * v.length) - 1))];
}
const promedio = (v) => { const x = v.filter((n) => typeof n === 'number'); return x.length ? x.reduce((a, b) => a + b, 0) / x.length : null; };
const r1 = (n) => (n === null || n === undefined || Number.isNaN(n) ? null : Math.round(n * 10) / 10);

function guardar(prefijo, etiqueta, archivos) {
  const dir = path.join(__dirname, 'resultados');
  fs.mkdirSync(dir, { recursive: true });
  const sello = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const base = path.join(dir, `${prefijo}-${sello}${etiqueta ? '-' + etiqueta : ''}`);
  for (const [ext, contenido] of Object.entries(archivos)) fs.writeFileSync(`${base}.${ext}`, contenido);
  return path.relative(RAIZ, base);
}

module.exports = { RAIZ, urlBalanceador, cuentas, preguntas, crearCliente, percentil, promedio, r1, guardar };
