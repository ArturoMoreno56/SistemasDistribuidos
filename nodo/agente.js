'use strict';
/*
 * agente.js - Agente del NODO del cluster LLM
 *
 * Que hace:
 *   1. Arranca llama-server con la configuracion de config.json y lo reinicia si se cae o se cuelga.
 *   2. Expone GET /estado (puerto 8090) con el estado del nodo.
 *   3. Si hay un coordinador configurado, le envia un "latido" cada 3 segundos.
 *      El coordinador registra a cualquier nodo que late (asi se suma un nodo D sin tocar nada)
 *      y da de baja al que deja de latir (asi un nodo A caido no afecta a B y C).
 *   4. Lee las metricas de hardware (GPU, memoria de video, temperatura, potencia, procesador
 *      y memoria) y las envia en el latido. Lo que no se puede leer va como null.
 *
 * Sin dependencias: solo Node.js 18 o superior.
 * Uso:  node agente.js
 *       COORDINADOR=http://pc-coordinador:3000 node agente.js   (sobrescribe config.json)
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const { spawn, execFile, execFileSync } = require('child_process');

const VERSION_AGENTE = '1.1.1';
const DIR = __dirname;
const RUTA_CONFIG = path.join(DIR, 'config.json');
const DIR_LOGS = path.join(DIR, 'logs');
fs.mkdirSync(DIR_LOGS, { recursive: true });

// ---------- Configuracion ----------
let cfg;
try {
  cfg = JSON.parse(fs.readFileSync(RUTA_CONFIG, 'utf8'));
} catch (e) {
  console.error(`No se pudo leer ${RUTA_CONFIG}: ${e.message}`);
  console.error('Ejecuta primero instalar-nodo.sh');
  process.exit(1);
}
// Las rutas de config.json son relativas a esta carpeta (nodo/). Una ruta absoluta tambien sirve.
cfg.llamaServer = path.resolve(DIR, cfg.llamaServer || 'llama.cpp/llama-server.exe');
cfg.modelo = path.resolve(DIR, cfg.modelo || '');
const COORDINADOR = (process.env.COORDINADOR || cfg.coordinador || '').replace(/\/+$/, '');
const PUERTO_LLAMA = cfg.puertoLlama || 8080;
const PUERTO_AGENTE = cfg.puertoAgente || 8090;
const INTERVALO_SALUD_MS = 2000;
const INTERVALO_LATIDO_MS = 3000;
const INTERVALO_METRICAS_MS = 3000;
const MAX_SIN_RESPUESTA_MS = 60000; // si estaba listo y deja de responder 60 s, se reinicia

// ---------- Log ----------
const archivoLog = path.join(DIR_LOGS, 'agente.log');
function log(...partes) {
  const linea = `[${new Date().toISOString()}] ${partes.join(' ')}`;
  console.log(linea);
  try { fs.appendFileSync(archivoLog, linea + '\n'); } catch { /* sin log en disco */ }
}

// ---------- IP de Tailscale ----------
function ipTailscale() {
  if (cfg.ipTailscale) return cfg.ipTailscale;
  const candidatos = process.platform === 'win32'
    ? ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe']
    : ['tailscale'];
  for (const exe of candidatos) {
    try {
      const ip = execFileSync(exe, ['ip', '-4'], { encoding: 'utf8', timeout: 5000 }).trim().split(/\s+/)[0];
      if (/^100\./.test(ip)) return ip;
    } catch { /* probar el siguiente */ }
  }
  // Ultimo recurso: buscar una interfaz con IP 100.64.0.0/10
  for (const lista of Object.values(os.networkInterfaces())) {
    for (const i of lista || []) {
      if (i.family === 'IPv4' && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(i.address)) return i.address;
    }
  }
  return null;
}
const IP = ipTailscale();
if (!IP) log('AVISO: no se encontro la IP de Tailscale; el coordinador no podra alcanzar este nodo.');

// ---------- Estado ----------
const estado = {
  llama: 'detenido',      // detenido | cargando | listo | sin_respuesta | caido
  reinicios: 0,
  inicioAgente: Date.now(),
  listoDesde: null,
  ultimaRespuestaOk: null,
  coordinadorConectado: null,
};

// Cambia el estado de llama-server y avisa al coordinador en el momento, sin esperar al
// proximo latido: asi deja de mandar consultas a un nodo caido (o vuelve a mandarle) enseguida.
function ponerEstado(nuevo) {
  if (nuevo === estado.llama) return;
  estado.llama = nuevo;
  enviarLatido();
}

function infoNodo() {
  return {
    id: cfg.id,
    version: VERSION_AGENTE,
    urlInferencia: IP ? `http://${IP}:${PUERTO_LLAMA}` : null,
    urlAgente: IP ? `http://${IP}:${PUERTO_AGENTE}` : null,
    gpu: cfg.gpu,
    backend: cfg.backend,
    vramMB: cfg.vramMB,
    modelo: cfg.modeloNombre,
    llamaTag: cfg.llamaTag,
    contextoPorConsulta: cfg.contextoPorConsulta,
    paralelo: cfg.paralelo,
    tokensPorSegundo: cfg.tokensPorSegundo || null,
    estado: estado.llama,
    reinicios: estado.reinicios,
    segundosActivo: Math.round((Date.now() - estado.inicioAgente) / 1000),
    metricas: metricasActuales(),
  };
}

// ---------- Metricas de hardware (RF-18) ----------
// GPU NVIDIA: nvidia-smi, que da uso, memoria, temperatura y potencia.
// Otras GPU en Windows (AMD, Intel): contadores de rendimiento, con metricas-gpu.ps1, que dan
// uso y memoria; temperatura y potencia no se pueden leer de forma estandar y van como null.
// Procesador y memoria del equipo: modulo "os" de Node.
// Nada de esto puede tumbar al agente: si una lectura falla, ese dato va como null.
const SIN_GPU = { gpuPorcentaje: null, vramUsadaMB: null, vramTotalMB: null, temperaturaC: null, potenciaW: null };
const medido = {
  fuente: null,        // 'nvidia-smi' | 'contadores-windows' | null (sin lectura de GPU)
  gpu: SIN_GPU,
  fechaGpu: 0,         // cuando llego la ultima lectura de la GPU
  cpuPorcentaje: null,
};
let avisoMetricas = ''; // ultimo problema informado en el log, para no repetirlo en cada lectura

function avisarMetricas(texto) {
  if (texto === avisoMetricas) return;
  avisoMetricas = texto;
  if (texto) log(`Metricas de la GPU: ${texto}`);
}

const numeroO = (texto) => { const n = Number.parseFloat(texto); return Number.isFinite(n) ? n : null; }; // "[N/A]" -> null

function metricasActuales() {
  // Una lectura vieja (el lector se colgo o murio) no se sigue mostrando como actual.
  const gpu = Date.now() - medido.fechaGpu < INTERVALO_METRICAS_MS * 4 ? medido.gpu : SIN_GPU;
  return {
    fuente: medido.fuente,
    ...gpu,
    vramTotalMB: gpu.vramTotalMB || cfg.vramMB || null,
    cpuPorcentaje: medido.cpuPorcentaje,
    ramUsadaMB: Math.round((os.totalmem() - os.freemem()) / 1048576),
    ramTotalMB: Math.round(os.totalmem() / 1048576),
  };
}

// Uso del procesador entre una lectura y la siguiente.
function tiemposCpu() {
  let inactivo = 0;
  let total = 0;
  for (const nucleo of os.cpus()) {
    for (const t of Object.values(nucleo.times)) total += t;
    inactivo += nucleo.times.idle;
  }
  return { inactivo, total };
}
let cpuAnterior = tiemposCpu();
function leerCpu() {
  const ahora = tiemposCpu();
  const total = ahora.total - cpuAnterior.total;
  const inactivo = ahora.inactivo - cpuAnterior.inactivo;
  cpuAnterior = ahora;
  if (total > 0) medido.cpuPorcentaje = Math.max(0, Math.min(100, Math.round((1 - inactivo / total) * 100)));
}

// Una linea por GPU: "indice, nombre, uso %, memoria usada MiB, memoria total MiB, temperatura C, potencia W"
const CONSULTA_NVIDIA = ['--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw', '--format=csv,noheader,nounits'];
let leyendoNvidia = false;
function leerNvidia() {
  if (leyendoNvidia) return;
  leyendoNvidia = true;
  execFile('nvidia-smi', CONSULTA_NVIDIA, { timeout: 2500, windowsHide: true }, (error, salida) => {
    leyendoNvidia = false;
    if (error) { avisarMetricas(`nvidia-smi no respondio (${error.code || error.message}). Se sigue intentando.`); return; }
    const tarjetas = String(salida).trim().split(/\r?\n/).map((linea) => linea.split(',').map((x) => x.trim())).filter((t) => t.length >= 7);
    if (tarjetas.length === 0) { avisarMetricas('nvidia-smi no informo ninguna tarjeta.'); return; }
    // Con varias tarjetas: la del indice de "dispositivo" (CUDA0 -> 0) si coincide el nombre; si no, la de mas memoria.
    const indice = /(\d+)$/.exec(cfg.dispositivo || '');
    const t = tarjetas.find((x) => indice && x[0] === indice[1] && x[1] === cfg.gpu)
      || tarjetas.filter((x) => x[1] === cfg.gpu).sort((a, b) => numeroO(b[4]) - numeroO(a[4]))[0]
      || tarjetas.sort((a, b) => numeroO(b[4]) - numeroO(a[4]))[0];
    medido.gpu = {
      gpuPorcentaje: numeroO(t[2]),
      vramUsadaMB: numeroO(t[3]),
      vramTotalMB: numeroO(t[4]),
      temperaturaC: numeroO(t[5]),
      potenciaW: numeroO(t[6]),
    };
    medido.fechaGpu = Date.now();
    avisarMetricas('');
  });
}

// Lector de contadores de Windows: un solo PowerShell que queda corriendo y escribe una linea
// JSON por lectura (abrir PowerShell en cada lectura costaria mas que la lectura misma).
let lector = null;
let reiniciosLector = 0;
function iniciarLectorContadores() {
  if (apagando || lector) return;
  const proceso = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(DIR, 'metricas-gpu.ps1'),
    '-IntervaloSegundos', String(Math.round(INTERVALO_METRICAS_MS / 1000)),
    '-PidAgente', String(process.pid),
  ], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  lector = proceso;
  let pendiente = '';
  proceso.stdout.on('data', (trozo) => {
    pendiente += trozo;
    let fin;
    while ((fin = pendiente.indexOf('\n')) >= 0) {
      const linea = pendiente.slice(0, fin).trim();
      pendiente = pendiente.slice(fin + 1);
      if (!linea) continue;
      try {
        const m = JSON.parse(linea);
        medido.gpu = { ...SIN_GPU, gpuPorcentaje: numeroO(m.gpuPorcentaje), vramUsadaMB: numeroO(m.vramUsadaMB) };
        medido.fechaGpu = Date.now();
        reiniciosLector = 0;
        avisarMetricas(medido.gpu.vramUsadaMB === null ? 'Windows no informo los contadores de la GPU. Se sigue intentando.' : '');
      } catch { /* linea que no es JSON: se ignora */ }
    }
  });
  let terminado = false;
  const alTerminar = (motivo) => {
    if (terminado) return;
    terminado = true;
    if (lector === proceso) lector = null;
    if (apagando) return;
    reiniciosLector++;
    const espera = Math.min(60000, 5000 * reiniciosLector);
    avisarMetricas(`el lector de contadores ${motivo}. Se reintenta en ${espera / 1000} s.`);
    setTimeout(iniciarLectorContadores, espera).unref();
  };
  proceso.on('error', (e) => alTerminar(`no pudo iniciar (${e.message})`));
  proceso.on('exit', (codigo) => alTerminar(`termino (codigo ${codigo})`));
}

function iniciarMetricas() {
  setInterval(leerCpu, INTERVALO_METRICAS_MS).unref();
  if (/nvidia/i.test(cfg.gpu || '') || cfg.backend === 'cuda') {
    medido.fuente = 'nvidia-smi';
    leerNvidia();
    setInterval(leerNvidia, INTERVALO_METRICAS_MS).unref();
  } else if (process.platform === 'win32') {
    medido.fuente = 'contadores-windows';
    iniciarLectorContadores();
  } else {
    log('Metricas de la GPU: no hay lector para esta tarjeta en este sistema. Se envian solo procesador y memoria.');
  }
}

// ---------- Manejo de llama-server ----------
let hijo = null;
let apagando = false;
let reinicioProgramado = false;

function argumentosLlama() {
  const a = [
    '-m', cfg.modelo,
    '--host', '0.0.0.0',
    '--port', String(PUERTO_LLAMA),
    '-ngl', '99',
    '-c', String(cfg.contextoPorConsulta * cfg.paralelo),
    '-np', String(cfg.paralelo),
    // Cache unica para todos los slots, con el mismo limite por consulta. Con la cache
    // separada (lo que hace llama-server por defecto al fijar -np), solo se procesan juntas
    // las consultas que caen en slots contiguos: con 2 o 3 a la vez en slots salteados cada
    // una iba a la mitad de velocidad (medido en la RTX 5060 Ti: 35 tokens/s en vez de 79).
    '--kv-unified',
    '--kv-unified-per-slot', String(cfg.contextoPorConsulta),
    '--metrics',
  ];
  if (cfg.dispositivo) a.push('--device', cfg.dispositivo);
  if (Array.isArray(cfg.argumentosExtra)) a.push(...cfg.argumentosExtra);
  return a;
}

function cerrarLlamaPrevios() {
  // Si quedo un llama-server huerfano de una ejecucion anterior, ocupa el puerto y la VRAM.
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/IM', 'llama-server.exe', '/F'], { stdio: 'ignore' });
    } else {
      execFileSync('pkill', ['-x', path.basename(cfg.llamaServer).slice(0, 15)], { stdio: 'ignore' });
    }
    log('Se cerro un llama-server que habia quedado abierto.');
  } catch { /* no habia ninguno */ }
}

function programarReinicio(motivo) {
  if (apagando || reinicioProgramado) return;
  reinicioProgramado = true;
  estado.reinicios++;
  const espera = Math.min(30000, 2000 * estado.reinicios);
  log(`llama-server ${motivo}. Reinicio #${estado.reinicios} en ${espera / 1000} s.`);
  setTimeout(() => { reinicioProgramado = false; iniciarLlama(); }, espera);
}

function iniciarLlama() {
  if (apagando) return;
  if (!fs.existsSync(cfg.llamaServer)) {
    log(`ERROR: no existe ${cfg.llamaServer}. Si hay un antivirus (Norton, Avast...), puede haberlo puesto en cuarentena: `
      + 'restauralo, agrega una exclusion para la carpeta del proyecto y ejecuta de nuevo INSTALAR.bat');
    process.exit(1);
  }
  const salida = fs.openSync(path.join(DIR_LOGS, 'llama-server.log'), 'a');
  log(`Iniciando llama-server en el puerto ${PUERTO_LLAMA} (${cfg.gpu}, ${cfg.backend})...`);
  ponerEstado('cargando');
  estado.listoDesde = null;
  estado.ultimaRespuestaOk = Date.now();

  const proceso = spawn(cfg.llamaServer, argumentosLlama(), {
    cwd: path.dirname(cfg.llamaServer),
    stdio: ['ignore', salida, salida],
    windowsHide: true,
  });
  hijo = proceso;

  let terminado = false;
  const alTerminar = (motivo) => {
    if (terminado) return;
    terminado = true;
    try { fs.closeSync(salida); } catch { /* ya cerrado */ }
    if (hijo === proceso) hijo = null;
    ponerEstado('caido');
    estado.listoDesde = null;
    programarReinicio(motivo);
  };
  proceso.on('error', (e) => alTerminar(`no pudo iniciar (${e.message})`));
  proceso.on('exit', (codigo, senal) => alTerminar(`termino (codigo ${codigo}, senal ${senal})`));
}

// ---------- Chequeo de salud local ----------
let chequeando = false; // evita que dos chequeos se solapen (timeout 3 s > intervalo 2 s)
async function chequearSalud() {
  if (!hijo || chequeando) return;
  chequeando = true;
  try { await chequearSaludUnaVez(); } finally { chequeando = false; }
}

async function chequearSaludUnaVez() {
  let nuevo;
  try {
    const r = await fetch(`http://127.0.0.1:${PUERTO_LLAMA}/health`, { signal: AbortSignal.timeout(3000) });
    if (r.status === 200) nuevo = 'listo';
    else if (r.status === 503) nuevo = 'cargando';
    else nuevo = 'sin_respuesta';
    if (nuevo !== 'sin_respuesta') estado.ultimaRespuestaOk = Date.now();
  } catch {
    nuevo = 'sin_respuesta';
  }
  // Mientras carga el modelo, el puerto puede no responder: no es un fallo todavia.
  if (nuevo === 'sin_respuesta' && !estado.listoDesde) nuevo = 'cargando';

  if (nuevo !== estado.llama) {
    log(`Estado de llama-server: ${estado.llama} -> ${nuevo}`);
    ponerEstado(nuevo);
  }
  if (nuevo === 'listo' && !estado.listoDesde) estado.listoDesde = Date.now();
  // Estable un minuto: se resetea el contador de espera de reinicios.
  if (nuevo === 'listo' && estado.listoDesde && Date.now() - estado.listoDesde > 60000) estado.reinicios = 0;

  // Colgado: estuvo listo y lleva mucho sin responder -> se mata y el 'exit' lo reinicia.
  if (nuevo === 'sin_respuesta' && Date.now() - estado.ultimaRespuestaOk > MAX_SIN_RESPUESTA_MS && hijo) {
    log('llama-server no responde hace mas de 60 s. Se reinicia.');
    hijo.kill();
  }
}

// ---------- Latido al coordinador ----------
async function enviarLatido() {
  if (!COORDINADOR) return;
  // Resultado: 'conectado', 'sin_conexion' o el motivo por el que el coordinador rechaza al nodo.
  let resultado = 'sin_conexion';
  try {
    const r = await fetch(`${COORDINADOR}/api/nodos/latido`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(infoNodo()),
      signal: AbortSignal.timeout(2500),
    });
    if (r.ok) {
      resultado = 'conectado';
    } else {
      let motivo = `HTTP ${r.status}`;
      try { motivo = (await r.json()).error || motivo; } catch { /* la respuesta no era JSON */ }
      resultado = `rechazado: ${motivo}`;
    }
  } catch { /* sin conexion */ }
  // Solo se registra en el log cuando cambia, para no llenar la consola.
  if (resultado !== estado.coordinadorConectado) {
    if (resultado === 'conectado') log(`Conectado al coordinador ${COORDINADOR}`);
    else if (resultado === 'sin_conexion') log(`Sin conexion con el coordinador ${COORDINADOR} (se sigue intentando)`);
    else log(`El coordinador NO acepta este nodo (${resultado}). Hacer "git pull" y volver a ejecutar INSTALAR.bat.`);
    estado.coordinadorConectado = resultado;
  }
}

// ---------- Servidor de estado ----------
const servidor = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/estado' || req.url === '/')) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(infoNodo(), null, 2));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end('{"error":"no encontrado"}');
});
servidor.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    log(`El puerto ${PUERTO_AGENTE} ya esta en uso: este nodo ya esta corriendo en otra ventana. Esta se cierra sin tocar nada.`);
  } else {
    log(`ERROR: no se pudo abrir el puerto ${PUERTO_AGENTE} (${e.code}).`);
  }
  apagar(1);
});

// ---------- Apagado ordenado ----------
function apagar(codigo = 0) {
  if (apagando) return;
  apagando = true;
  log('Apagando nodo...');
  if (hijo) hijo.kill();
  if (lector) lector.kill();
  servidor.close();
  setTimeout(() => process.exit(codigo), 1500);
}
process.on('SIGINT', () => apagar(0));
process.on('SIGTERM', () => apagar(0));

// ---------- Arranque ----------
log(`Nodo "${cfg.id}" | GPU: ${cfg.gpu} | IP Tailscale: ${IP || 'desconocida'}`);
log(COORDINADOR ? `Coordinador: ${COORDINADOR}` : 'Sin coordinador configurado: el nodo funciona solo (edita "coordinador" en config.json).');
// Primero se ocupa el puerto del agente: si ya hay otro agente abierto, este se cierra
// sin tocar su llama-server (antes lo mataba y tiraba abajo el nodo que funcionaba).
servidor.listen(PUERTO_AGENTE, '0.0.0.0', () => {
  log(`Estado del nodo en http://${IP || 'localhost'}:${PUERTO_AGENTE}/estado`);
  if (cfg.cerrarLlamaPrevios !== false) cerrarLlamaPrevios();
  iniciarMetricas();
  iniciarLlama();
  setInterval(chequearSalud, INTERVALO_SALUD_MS);
  setInterval(enviarLatido, INTERVALO_LATIDO_MS);
  enviarLatido();
});
