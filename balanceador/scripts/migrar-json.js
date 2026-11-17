'use strict';
/*
 * migrar-json.js - Pasa los datos de la version anterior (archivos JSON en balanceador/datos/)
 * a la base SQLite.
 *
 * El balanceador lo ejecuta solo al arrancar si la base no tiene usuarios y encuentra
 * datos/usuarios.json. A mano:
 *   node scripts/migrar-json.js            importa desde balanceador/datos/ (o ALAN_DATOS_JSON)
 *
 * Importa: usuarios.json, conversaciones/<usuario>/<id>.json, consultas.jsonl, nodos.json y
 * secreto.key (asi las sesiones abiertas siguen valiendo). Todo en una sola transaccion: si
 * algo falla, la base queda como estaba. Los archivos viejos no se borran.
 * No importa dos veces: lo anota en la tabla "ajustes".
 */

const fs = require('fs');
const path = require('path');
const cfg = require('../src/config');
const { sql, transaccion } = require('../src/db/conexion');
const consultaModel = require('../src/models/consulta.model');
const { log } = require('../src/utils/log');

const leerJson = (ruta) => JSON.parse(fs.readFileSync(ruta, 'utf8'));
const ID_VALIDO = /^[a-f0-9]{16}$/;

function hayDatosViejos(dir = cfg.dirDatosJson) {
  if (!fs.existsSync(path.join(dir, 'usuarios.json'))) return false;
  return !sql("SELECT 1 FROM ajustes WHERE clave = 'importadoJson'").get();
}

function migrar(dir = cfg.dirDatosJson) {
  if (sql('SELECT COUNT(*) AS n FROM usuarios').get().n > 0) {
    throw new Error(`la base ${cfg.rutaDb} ya tiene usuarios. La importacion es solo para una base nueva.`);
  }
  const cuenta = { usuarios: 0, conversaciones: 0, mensajes: 0, consultas: 0, danadas: 0, nodos: 0 };

  transaccion(() => {
    const usuarios = leerJson(path.join(dir, 'usuarios.json'));
    for (const u of usuarios) {
      sql('INSERT INTO usuarios (usuario, nombre, sal, hash, creado) VALUES (?, ?, ?, ?, ?)')
        .run(u.usuario, u.nombre, u.sal, u.hash, new Date().toISOString());
      cuenta.usuarios++;

      const carpeta = path.join(dir, 'conversaciones', u.usuario);
      const archivos = fs.existsSync(carpeta) ? fs.readdirSync(carpeta).filter((a) => a.endsWith('.json')) : [];
      for (const archivo of archivos) {
        let c;
        try { c = leerJson(path.join(carpeta, archivo)); } catch { cuenta.danadas++; continue; }
        if (!c || !ID_VALIDO.test(c.id) || !Array.isArray(c.mensajes)) { cuenta.danadas++; continue; }
        sql('INSERT INTO conversaciones (id, usuario, titulo, creada, actualizada) VALUES (?, ?, ?, ?, ?)')
          .run(c.id, u.usuario, c.titulo || 'Conversación nueva', c.creada, c.actualizada || c.creada);
        c.mensajes.forEach(({ rol, texto, fecha, ...datos }, orden) => {
          sql('INSERT INTO mensajes (conversacion, orden, rol, texto, fecha, datos) VALUES (?, ?, ?, ?, ?, ?)')
            .run(c.id, orden, rol, String(texto ?? ''), fecha, Object.keys(datos).length > 0 ? JSON.stringify(datos) : null);
          cuenta.mensajes++;
        });
        cuenta.conversaciones++;
      }
    }

    const rutaConsultas = path.join(dir, 'consultas.jsonl');
    if (fs.existsSync(rutaConsultas)) {
      for (const linea of fs.readFileSync(rutaConsultas, 'utf8').split('\n')) {
        if (!linea.trim()) continue;
        try {
          const c = JSON.parse(linea);
          if (!c || !Number.isFinite(Date.parse(c.fecha)) || typeof c.usuario !== 'string' || typeof c.resultado !== 'string') throw new Error();
          consultaModel.insertar(c);
          cuenta.consultas++;
        } catch { cuenta.danadas++; }
      }
    }

    const rutaNodos = path.join(dir, 'nodos.json');
    if (fs.existsSync(rutaNodos)) {
      for (const [id, numero] of Object.entries(leerJson(rutaNodos))) {
        sql('INSERT OR IGNORE INTO nodos (id, numero) VALUES (?, ?)').run(id, numero);
        cuenta.nodos++;
      }
    }

    const rutaSecreto = path.join(dir, 'secreto.key');
    if (fs.existsSync(rutaSecreto)) {
      const secreto = fs.readFileSync(rutaSecreto, 'utf8').trim();
      if (secreto.length >= 32) sql("INSERT OR REPLACE INTO ajustes (clave, valor) VALUES ('secretoSesion', ?)").run(secreto);
    }

    sql("INSERT OR REPLACE INTO ajustes (clave, valor) VALUES ('importadoJson', ?)").run(`${new Date().toISOString()} desde ${dir}`);
  });
  return cuenta;
}

function describir(c) {
  return `${c.usuarios} usuarios, ${c.conversaciones} conversaciones (${c.mensajes} mensajes), ${c.consultas} consultas, `
    + `${c.nodos} numeros de nodo${c.danadas > 0 ? `; ${c.danadas} registros danados se saltearon` : ''}`;
}

module.exports = { hayDatosViejos, migrar, describir };

if (require.main === module) {
  try {
    if (!fs.existsSync(path.join(cfg.dirDatosJson, 'usuarios.json'))) {
      console.log(`No hay datos viejos en ${cfg.dirDatosJson} (falta usuarios.json). No se cambio nada.`);
    } else {
      const c = migrar();
      log(`Importado de ${cfg.dirDatosJson} a ${cfg.rutaDb}: ${describir(c)}`);
    }
  } catch (e) {
    console.error(`No se pudo importar: ${e.message}`);
    process.exitCode = 1;
  }
}
