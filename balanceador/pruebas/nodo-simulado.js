'use strict';
/*
 * nodo-simulado.js - Un nodo de mentira para probar el balanceador sin GPU.
 *
 * Imita a llama-server (GET /health y POST /v1/chat/completions con SSE) y envia
 * latidos al balanceador como lo hace agente.js. No genera texto de verdad: devuelve
 * "señor p2 p3 ..." a la velocidad indicada. La cantidad de tokens sale de la opcion
 * "palabras", o del ultimo mensaje del usuario si trae "tokens:N" (por ejemplo
 * "hola tokens:300" genera 300). Tambien envia metricas de hardware inventadas.
 *
 * Uso suelto (por ejemplo, para ensayar la demo con mas nodos de los que hay):
 *   node pruebas/nodo-simulado.js --id sim1 --puerto 18081 --tps 60 --paralelo 2
 *   opcionales: --coordinador http://127.0.0.1:3000   --palabras 200   --gpu "Nombre de la GPU"
 *               --amd si   (sin temperatura ni potencia, como una GPU AMD en Windows)
 *               --modelo avanzado   (id de cluster.json "modelos" o nombre de archivo)
 *
 * Las pruebas automaticas lo usan como modulo y le cambian "modo" para simular fallas:
 *   normal        responde bien
 *   error500      responde HTTP 500 antes de generar
 *   cargando      responde HTTP 503 (modelo cargando)
 *   colgar        acepta la conexion y no responde nunca
 *   cortarAntes   corta la conexion antes del primer token
 *   cortarMitad   corta la conexion despues de 3 tokens
 *
 * Nodo flexible (como el agente 1.2.0): con la opcion "posibles" ([{ modelo, paralelo, tps }])
 * anuncia esos modelos en el latido y obedece la orden "cambiar_modelo" de la respuesta: corta
 * lo que estaba respondiendo, late "cargando" con el modelo nuevo y a los msCambio ms, "listo".
 */

const http = require('http');
const path = require('path');
const cluster = require(path.resolve(__dirname, '..', '..', 'cluster.json'));

function crearNodoSimulado(opciones) {
  const nodo = {
    id: opciones.id,
    puerto: opciones.puerto,
    tps: opciones.tps || 100,
    paralelo: opciones.paralelo || 2,
    llamaTag: opciones.llamaTag || cluster.llamaTag,
    modelo: opciones.modelo || cluster.modeloArchivo,
    estado: 'listo',     // lo que dice el latido
    modo: 'normal',
    activas: 0,
    maxActivas: 0,       // maximo de consultas simultaneas que llego a tener
    recibidas: 0,
    ultimoPedido: null,  // cuerpo de la ultima consulta recibida
    ultimoLatido: null,  // { estadoHttp, cuerpo } de la ultima respuesta del balanceador
    posibles: opciones.posibles || null,
    modeloBase: opciones.modeloBase || (opciones.posibles ? opciones.posibles[0].modelo : null),
    cambios: [],         // modelos a los que cambio por orden del balanceador
    msCambio: opciones.msCambio || 300,
  };
  const coordinador = opciones.coordinador || `http://127.0.0.1:${cluster.puertoBalanceador}`;
  const intervaloLatidoMs = opciones.intervaloLatidoMs || 3000;
  const inicio = Date.now();

  const servidor = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"status":"ok"}');
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404); res.end(); return;
    }
    let cuerpo = '';
    req.on('data', (t) => { cuerpo += t; });
    req.on('end', () => {
      const pedido = JSON.parse(cuerpo);
      nodo.recibidas++;
      nodo.ultimoPedido = pedido;
      const modo = nodo.modo;
      if (modo === 'error500' || modo === 'cargando') {
        const estadoHttp = modo === 'cargando' ? 503 : 500;
        res.writeHead(estadoHttp, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: estadoHttp, message: modo === 'cargando' ? 'Loading model' : 'falla simulada' } }));
        return;
      }
      if (modo === 'cortarAntes') { req.socket.destroy(); return; }

      nodo.activas++;
      nodo.maxActivas = Math.max(nodo.maxActivas, nodo.activas);
      let temporizador = null;
      let cerrada = false;
      res.on('close', () => {
        if (cerrada) return;
        cerrada = true;
        clearInterval(temporizador);
        nodo.activas--;
      });
      if (modo === 'colgar') return;

      const delUsuario = pedido.messages.filter((m) => m.role === 'user').pop();
      const marca = delUsuario && /tokens:(\d+)/.exec(delUsuario.content);
      // Si el ultimo mensaje es del asistente, se continua esa respuesta (como llama-server):
      // se cuentan sus palabras y se sigue la numeracion.
      const ultimo = pedido.messages[pedido.messages.length - 1];
      const previo = ultimo && ultimo.role === 'assistant' ? ultimo.content.split(/\s+/).filter(Boolean).length : 0;
      const pedidas = marca ? Number(marca[1]) : (opciones.palabras || 20);
      const total = Math.min(pedido.max_tokens || 20, Math.max(0, pedidas - previo));
      const base = { id: 'chatcmpl-simulado', object: 'chat.completion.chunk', model: nodo.modelo };
      const enviar = (obj) => res.write(`data: ${JSON.stringify({ ...base, ...obj })}\n\n`);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      enviar({ choices: [{ index: 0, finish_reason: null, delta: { role: 'assistant', content: null } }] });
      let n = 0;
      // Con tps alto (mas de 1000) salen varios tokens por intervalo, para que sea rapido de verdad
      const porTick = Math.max(1, Math.round(nodo.tps / 1000));
      const paso = () => {
        // cortarMitad: corta al tercer token. cortarMitadNueva: igual, pero solo respuestas nuevas
        // (no las continuaciones), para probar que la respuesta sigue en otro nodo.
        if ((modo === 'cortarMitad' || (modo === 'cortarMitadNueva' && !previo)) && n === 3) { req.socket.destroy(); return true; }
        if (n < total) {
          n++;
          // "señor" va partido en dos escrituras para probar que las tildes llegan bien
          if (n + previo === 1) {
            const bytes = Buffer.from(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, finish_reason: null, delta: { content: 'señor ' } }] })}\n\n`);
            const corte = bytes.indexOf(0xc3) + 1; // en el medio de la "ñ" (2 bytes en UTF-8)
            if (porTick > 1) res.write(bytes); // varios tokens por intervalo: el resto no puede esperar
            else {
              res.write(bytes.subarray(0, corte));
              setTimeout(() => { if (!cerrada) res.write(bytes.subarray(corte)); }, 2);
            }
          } else {
            enviar({ choices: [{ index: 0, finish_reason: null, delta: { content: `p${n + previo} ` } }] });
          }
          return false;
        }
        clearInterval(temporizador);
        const entrada = Math.ceil(JSON.stringify(pedido.messages).length / 4);
        enviar({ choices: [{ index: 0, finish_reason: n >= (pedido.max_tokens || 20) ? 'length' : 'stop', delta: {} }] });
        enviar({
          choices: [],
          usage: { prompt_tokens: entrada, completion_tokens: n, total_tokens: entrada + n },
          timings: { predicted_n: n, predicted_per_second: nodo.tpsInformado || nodo.tps }, // tpsInformado: generar rapido sin cambiar la velocidad que se mide
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return true;
      };
      temporizador = setInterval(() => {
        for (let k = 0; k < porTick; k++) if (cerrada || paso()) return;
      }, Math.max(1, Math.round(1000 / nodo.tps)));
    });
  });

  // Metricas inventadas, que se mueven con la cantidad de consultas en curso.
  const vramTotalMB = opciones.vramMB || 12288;
  function metricasSimuladas() {
    const uso = Math.min(1, nodo.activas / nodo.paralelo);
    const ruido = () => Math.random() * 4 - 2;
    return {
      fuente: 'simulado',
      gpuPorcentaje: Math.max(0, Math.min(100, Math.round(4 + uso * 90 + ruido()))),
      vramUsadaMB: Math.round(5600 + nodo.activas * 180),
      vramTotalMB,
      temperaturaC: opciones.amd ? null : Math.round(42 + uso * 28 + ruido()),
      potenciaW: opciones.amd ? null : Math.round(28 + uso * 130 + ruido()),
      cpuPorcentaje: Math.max(0, Math.round(6 + uso * 20 + ruido())),
      ramUsadaMB: 9200,
      ramTotalMB: 32768,
    };
  }

  async function latir() {
    try {
      const r = await fetch(`${coordinador}/api/nodos/latido`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: nodo.id,
          version: 'simulado',
          urlInferencia: `http://127.0.0.1:${nodo.puerto}`,
          urlAgente: null,
          gpu: opciones.gpu || `GPU simulada (${nodo.tps} t/s)`,
          backend: 'simulado',
          vramMB: vramTotalMB,
          modelo: nodo.modelo,
          llamaTag: nodo.llamaTag,
          contextoPorConsulta: cluster.contextoPorConsulta,
          paralelo: nodo.paralelo,
          tokensPorSegundo: nodo.tps,
          estado: nodo.estado,
          reinicios: 0,
          segundosActivo: Math.round((Date.now() - inicio) / 1000),
          metricas: metricasSimuladas(),
          ...(nodo.posibles ? {
            modelosPosibles: nodo.posibles.map((p) => ({ modelo: p.modelo, paralelo: p.paralelo, tokensPorSegundo: p.tps })),
            modeloBase: nodo.modeloBase,
          } : {}),
        }),
        signal: AbortSignal.timeout(2000),
      });
      nodo.ultimoLatido = { estadoHttp: r.status, cuerpo: await r.json() };
      const orden = nodo.ultimoLatido.cuerpo.orden;
      if (orden && orden.tipo === 'cambiar_modelo') cambiarModelo(orden.modelo);
    } catch (e) {
      nodo.ultimoLatido = { estadoHttp: 0, cuerpo: { error: e.message } };
    }
  }

  function cambiarModelo(archivo) {
    const p = (nodo.posibles || []).find((x) => x.modelo === archivo);
    if (!p || nodo.cambiando || nodo.modelo === archivo) return;
    nodo.cambiando = true;
    nodo.cambios.push(archivo);
    servidor.closeAllConnections(); // como llama-server cerrandose: corta lo que estaba respondiendo
    nodo.modelo = p.modelo;
    nodo.paralelo = p.paralelo;
    nodo.tps = p.tps;
    nodo.estado = 'cargando';
    latir();
    setTimeout(() => { nodo.cambiando = false; nodo.estado = 'listo'; latir(); }, nodo.msCambio);
  }

  let latidos = null;
  nodo.reanudarLatidos = () => {
    if (latidos) return;
    latidos = setInterval(latir, intervaloLatidoMs);
    return latir();
  };
  nodo.pausarLatidos = () => { clearInterval(latidos); latidos = null; };
  nodo.latir = latir;
  nodo.cerrar = () => {
    nodo.pausarLatidos();
    servidor.closeAllConnections();
    return new Promise((resolver) => servidor.close(resolver));
  };
  nodo.iniciar = () => new Promise((resolver, rechazar) => {
    servidor.once('error', rechazar);
    servidor.listen(nodo.puerto, '127.0.0.1', () => { nodo.reanudarLatidos(); resolver(nodo); });
  });
  return nodo;
}

module.exports = { crearNodoSimulado };

if (require.main === module) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];
  if (!args.id || !args.puerto) {
    console.error('Uso: node nodo-simulado.js --id sim1 --puerto 18081 [--tps 60] [--paralelo 2] [--palabras 200] [--gpu "Nombre"] [--amd si] [--modelo avanzado] [--coordinador http://127.0.0.1:3000]');
    process.exit(1);
  }
  crearNodoSimulado({
    id: args.id,
    puerto: Number(args.puerto),
    tps: Number(args.tps) || 60,
    paralelo: Number(args.paralelo) || 2,
    palabras: Number(args.palabras) || 200,
    gpu: args.gpu,
    amd: Boolean(args.amd),
    coordinador: args.coordinador,
    modelo: args.modelo ? (cluster.modelos || []).find((m) => m.id === args.modelo)?.archivo || args.modelo : undefined,
  }).iniciar().then((n) => {
    console.log(`Nodo simulado "${n.id}" en el puerto ${n.puerto}: ${n.tps} t/s, ${n.paralelo} slots. Ctrl+C para apagar.`);
  }).catch((e) => { console.error(`No se pudo iniciar: ${e.message}`); process.exit(1); });
}
