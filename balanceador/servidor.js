'use strict';
/*
 * servidor.js - Balanceador del cluster Alan (punto de entrada)
 *
 * Sirve la web (login, chat, monitoreo y consumo), guarda usuarios y conversaciones, y reparte
 * las consultas entre los nodos que se anuncian con latidos.
 *
 * Este archivo solo prepara la base (importa datos viejos o crea los usuarios de prueba la
 * primera vez), abre el puerto y apaga ordenado. La aplicacion esta en src/app.js y las rutas
 * de la API en src/routes/index.js.
 *
 * Uso:  npm start   (o: node --disable-warning=ExperimentalWarning servidor.js)
 */

const cfg = require('./src/config');
const db = require('./src/db/conexion');
const auth = require('./src/services/auth.service');
const { crearApp } = require('./src/app');
const { sembrar } = require('./scripts/semilla');
const migracion = require('./scripts/migrar-json');
const { log } = require('./src/utils/log');
const { version: VERSION } = require('./package.json');

async function prepararBase() {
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
}

async function iniciar() {
  await prepararBase();
  const servidor = crearApp().listen(cfg.puerto, '0.0.0.0', () => {
    log(`Balanceador de Alan v${VERSION} en http://localhost:${cfg.puerto}`);
    log(`Se aceptan nodos con: ${cfg.modelos.map((m) => `${m.archivo} (${m.nombre})`).join(' o ')} | llama.cpp ${cfg.llamaTag} | contexto ${cfg.contextoPorConsulta}`);
    log('Esperando latidos de los nodos...');
  });
  servidor.on('error', (e) => {
    if (e.code === 'EADDRINUSE') log(`ERROR: el puerto ${cfg.puerto} ya esta en uso. Hay otro balanceador abierto?`);
    else log(`ERROR: no se pudo abrir el puerto ${cfg.puerto} (${e.code || e.message})`);
    process.exit(1);
  });
  const apagar = () => {
    log('Apagando balanceador...');
    servidor.close();
    setTimeout(() => { db.cerrar(); process.exit(0); }, 300);
  };
  process.on('SIGINT', apagar);
  process.on('SIGTERM', apagar);
}

iniciar().catch((e) => { log(`ERROR: no se pudo iniciar el balanceador: ${e.stack || e.message}`); process.exit(1); });
