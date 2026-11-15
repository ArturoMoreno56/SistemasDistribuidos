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
 *
 * Sin dependencias: solo Node.js 18 o superior.
 * Uso:  node agente.js
 *       COORDINADOR=http://pc-coordinador:3000 node agente.js   (sobrescribe config.json)
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');
const { spawn, execFileSync } = require('child_process');

const VERSION_AGENTE = '1.0.0';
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
  };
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
  estado.llama = 'cargando';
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
    estado.llama = 'caido';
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
    estado.llama = nuevo;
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
  let ok = false;
  try {
    const r = await fetch(`${COORDINADOR}/api/nodos/latido`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(infoNodo()),
      signal: AbortSignal.timeout(2500),
    });
    ok = r.ok;
  } catch { ok = false; }
  // Solo se registra en el log cuando cambia, para no llenar la consola.
  if (ok !== estado.coordinadorConectado) {
    log(ok ? `Conectado al coordinador ${COORDINADOR}` : `Sin conexion con el coordinador ${COORDINADOR} (se sigue intentando)`);
    estado.coordinadorConectado = ok;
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
  iniciarLlama();
  setInterval(chequearSalud, INTERVALO_SALUD_MS);
  setInterval(enviarLatido, INTERVALO_LATIDO_MS);
  enviarLatido();
});
