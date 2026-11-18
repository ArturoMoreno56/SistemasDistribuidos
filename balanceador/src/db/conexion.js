'use strict';
/*
 * Base de datos del balanceador: un solo archivo SQLite (RNF-14: sin servidor de base de datos).
 *
 * Usa el modulo nativo node:sqlite (Node 22.13 o superior), asi no hay "npm install".
 * La ruta del archivo sale de ALAN_DB (archivo .env del balanceador, ver src/config.js).
 * Solo existe en el equipo del balanceador: los nodos no guardan nada (RNF-11).
 *
 * Tablas:
 *   usuarios        usuario, nombre, sal y hash scrypt de la contrasena
 *   conversaciones  una fila por conversacion, de un usuario
 *   mensajes        una fila por mensaje, en orden dentro de su conversacion
 *   consultas       una fila por consulta al cluster (RF-31): nodo, tokens, tiempos, resultado.
 *                   No guarda el texto de los mensajes.
 *   nodos           numero fijo de cada nodo ("Nodo 1", "Nodo 2")
 *   ajustes         clave/valor: por ahora, la clave con que se firman las sesiones
 *
 * Modo WAL: las lecturas no esperan a las escrituras, y un corte de luz a mitad de una
 * escritura no deja la base danada (la transaccion se descarta entera).
 *
 * Para cambiar el esquema: agregar un paso al final de MIGRACIONES (nunca editar uno viejo).
 * La version aplicada queda en PRAGMA user_version.
 */

const fs = require('fs');
const path = require('path');
const cfg = require('../config');
const { log } = require('../utils/log');

let sqlite;
try {
  sqlite = require('node:sqlite');
} catch {
  throw new Error(`Este Node.js (${process.version}) no trae SQLite. El balanceador necesita Node.js 22.13 o superior `
    + '(instalar el LTS actual: winget upgrade OpenJS.NodeJS.LTS).');
}

const MIGRACIONES = [
  // 1: esquema inicial
  `
  CREATE TABLE usuarios (
    usuario  TEXT PRIMARY KEY,
    nombre   TEXT NOT NULL,
    sal      TEXT NOT NULL,
    hash     TEXT NOT NULL,
    creado   TEXT NOT NULL
  ) STRICT;

  CREATE TABLE conversaciones (
    id          TEXT PRIMARY KEY,
    usuario     TEXT NOT NULL REFERENCES usuarios(usuario) ON DELETE CASCADE,
    titulo      TEXT NOT NULL,
    creada      TEXT NOT NULL,
    actualizada TEXT NOT NULL
  ) STRICT;
  CREATE INDEX conversaciones_por_usuario ON conversaciones(usuario, actualizada);

  -- "datos": lo propio de cada mensaje en JSON (ejemplo, incompleta, motivo, nodo, tokens...)
  CREATE TABLE mensajes (
    conversacion TEXT NOT NULL REFERENCES conversaciones(id) ON DELETE CASCADE,
    orden        INTEGER NOT NULL,
    rol          TEXT NOT NULL CHECK (rol IN ('usuario', 'asistente')),
    texto        TEXT NOT NULL,
    fecha        TEXT NOT NULL,
    datos        TEXT,
    PRIMARY KEY (conversacion, orden)
  ) STRICT;

  -- Los nombres de columna son los mismos campos que devuelve la API (/api/consumo).
  CREATE TABLE consultas (
    id               INTEGER PRIMARY KEY,
    fecha            TEXT NOT NULL,
    fechaMs          INTEGER NOT NULL,
    usuario          TEXT NOT NULL,
    conversacion     TEXT,
    nodo             TEXT,
    numero           INTEGER,
    gpu              TEXT,
    tokensEntrada    INTEGER,
    tokensSalida     INTEGER,
    tokensPorSegundo REAL,
    msPrimerToken    INTEGER,
    msTotal          INTEGER,
    intentos         INTEGER,
    motivoFin        TEXT,
    peso             INTEGER,
    resultado        TEXT NOT NULL
  ) STRICT;
  CREATE INDEX consultas_por_fecha ON consultas(fechaMs);

  CREATE TABLE nodos (
    id     TEXT PRIMARY KEY,
    numero INTEGER NOT NULL UNIQUE
  ) STRICT;

  CREATE TABLE ajustes (
    clave TEXT PRIMARY KEY,
    valor TEXT NOT NULL
  ) STRICT;
  `,
  // 2: modelo que respondio cada consulta (cluster.json "modelos"); las viejas quedan sin valor.
  'ALTER TABLE consultas ADD COLUMN modelo TEXT;',
  // 3: instrucciones propias de cada usuario para Alan (Perfil)
  'ALTER TABLE usuarios ADD COLUMN instrucciones TEXT;',
];

function abrir(ruta) {
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  const db = new sqlite.DatabaseSync(ruta);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version > MIGRACIONES.length) {
    throw new Error(`La base ${ruta} es de una version mas nueva del balanceador (esquema ${version}). Actualizar el repositorio.`);
  }
  for (let v = version; v < MIGRACIONES.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRACIONES[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`No se pudo actualizar la base al esquema ${v + 1}: ${e.message}`);
    }
    log(`Base de datos: esquema ${v + 1} aplicado en ${ruta}`);
  }
  return db;
}

const db = abrir(cfg.rutaDb);

// Sentencias preparadas una sola vez y reutilizadas.
const preparadas = new Map();
function sql(texto) {
  let s = preparadas.get(texto);
  if (!s) preparadas.set(texto, s = db.prepare(texto));
  return s;
}

// Ejecuta fn dentro de una transaccion: o se guarda todo o nada.
function transaccion(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const resultado = fn();
    db.exec('COMMIT');
    return resultado;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// SQLite solo acepta null, numeros, texto y binario: lo demas (undefined, NaN) va como null.
const valor = (v) => (v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? null : v);
const entero = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
const real = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const texto = (v) => (typeof v === 'string' ? v : null);

function cerrar() {
  try { db.close(); } catch { /* ya cerrada */ }
}

module.exports = { db, sql, transaccion, cerrar, valor, entero, real, texto, ruta: cfg.rutaDb };
