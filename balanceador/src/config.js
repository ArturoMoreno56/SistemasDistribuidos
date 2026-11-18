'use strict';
/*
 * Configuracion del balanceador.
 *
 *   cluster.json (raiz del repo)   lo que tiene que ser igual en todos los nodos: modelo,
 *                                  version de llama.cpp, contexto y puertos.
 *   config/alan.json               personalidad de Alan: prompt de sistema, temperatura y
 *                                  max_tokens. El navegador nunca la envia ni la cambia (RF-13).
 *   .env (balanceador/)            lo propio de este equipo, fuera del repositorio:
 *                                  ALAN_DB = ruta del archivo SQLite (ver .env.ejemplo).
 *   config/balanceador.json        lo propio del balanceador:
 *
 *     estrategia            como se elige el nodo: carga-relativa (la normal), menos-conexiones
 *                           o round-robin (RF-27, para comparar; se cambia en marcha desde Nodos)
 *     expiracionNodoMs      sin latido por este tiempo, el nodo sale de la lista (RNF-02: 10 s)
 *     penalizacionMs        un nodo que fallo no recibe consultas por este tiempo
 *     maxCola               consultas que pueden esperar un slot; con la cola llena se responde 503
 *     esperaMaxColaMs       tiempo maximo de una consulta en la cola
 *     timeoutConexionMs     tiempo maximo para conectar con llama-server
 *     timeoutPrimerTokenMs  tiempo maximo, ya conectado, hasta el primer token
 *     timeoutInactividadMs  tiempo maximo entre dos tokens a mitad de la respuesta
 *     esperaContinuarMs     si un nodo se corta a mitad de una respuesta, cuanto se espera como
 *                           maximo un nodo del mismo modelo para continuarla (sin repetir lo escrito)
 *     maxContinuaciones     veces que se pide seguir una respuesta que llego al largo maximo
 *   Nodos flexibles (los que pueden cargar mas de un modelo de cluster.json, uno a la vez):
 *     minimoEnModeloMs      si el nodo es el unico de su modelo y esta ocupado, cuanto se queda
 *                           como minimo con ese modelo antes de cambiar a otro que se pide
 *     volverAlBaseTrasMs    sin pedidos del modelo que cargo, vuelve a su modelo de siempre
 *     escalarTrasMs         si una consulta espera en la cola mas que esto aunque su modelo ya
 *                           tenga nodos, se suma otro nodo flexible a ese modelo
 *     cederTrasMs           un nodo libre cuyo modelo nadie pidio en este tiempo pasa a otro modelo
 *                           que tiene ocupados al menos ocupacionParaSumar (0 a 1) de sus slots
 *     ocupacionParaSumar    (ver cederTrasMs), sin esperar a que haya consultas en la cola
 *     maxCambioModeloMs     un cambio de modelo que no termina en este tiempo se da por fallido
 *     capacidadPorDefecto   tokens/s que se asume para un nodo que no midio su velocidad
 *     sesionHoras           duracion de una sesion iniciada
 *     maxCaracteresMensaje  largo maximo de un mensaje del usuario
 *     maxCaracteresAdjunto  largo maximo del texto de un documento adjunto (ademas, mensaje y
 *                           documento juntos tienen que entrar en el contexto por consulta)
 *     muestreoMs            cada cuanto se guarda una muestra de cada nodo para los graficos
 *     historialMinutos      cuanto historial de muestras se conserva en memoria
 *
 * Variables de entorno (una variable ya definida gana sobre la del .env; asi las pruebas
 * nunca tocan la base real):
 *   ALAN_DB             archivo SQLite. Sin valor: balanceador/datos/alan.db
 *   PUERTO              puerto del balanceador
 *   BALANCEADOR_CONFIG  JSON cuyos valores pisan los de config/balanceador.json (pruebas)
 *   ALAN_DATOS_JSON     carpeta con los datos viejos en JSON a importar (scripts/migrar-json.js).
 *                       Sin valor: balanceador/datos/
 */

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..');
const RAIZ = path.resolve(DIR, '..');
const leer = (ruta) => JSON.parse(fs.readFileSync(ruta, 'utf8'));

const RUTA_ENV = path.join(DIR, '.env');
if (fs.existsSync(RUTA_ENV)) process.loadEnvFile(RUTA_ENV);

const cluster = leer(path.join(RAIZ, 'cluster.json'));
const propio = leer(path.join(DIR, 'config', 'balanceador.json'));
const pruebas = process.env.BALANCEADOR_CONFIG ? leer(process.env.BALANCEADOR_CONFIG) : {};

// Una ruta relativa en el .env se toma desde la carpeta del balanceador.
const ruta = (valor, porDefecto) => path.resolve(DIR, valor && valor.trim() ? valor.trim() : porDefecto);

// { id, nombre, descripcion, aviso, archivo, opcionesConsulta }; el primero es el modelo por defecto.
function modelosDe(c) {
  const lista = Array.isArray(c.modelos) && c.modelos.length ? c.modelos
    : [{ id: 'rapido', nombre: 'Alan', archivo: c.modeloArchivo }];
  return lista.map((m) => ({
    id: m.id, nombre: m.nombre || m.id, descripcion: m.descripcion || '', resumen: m.resumen || '', aviso: m.aviso || '',
    archivo: m.archivo, opcionesConsulta: m.opcionesConsulta || {},
  }));
}

module.exports = {
  ...propio,
  ...pruebas,
  puerto: Number(process.env.PUERTO) || cluster.puertoBalanceador || 3000,
  // Lo que se le exige a cada nodo que se anuncia (RNF-13)
  modelo: cluster.modeloArchivo,
  // Modelos que puede servir un nodo (uno por nodo). Sin lista, solo el de modeloArchivo.
  modelos: modelosDe(cluster),
  llamaTag: cluster.llamaTag,
  contextoPorConsulta: cluster.contextoPorConsulta,
  alan: leer(path.join(DIR, 'config', 'alan.json')),
  dirPublico: path.join(DIR, 'publico'),
  rutaDb: ruta(process.env.ALAN_DB, path.join('datos', 'alan.db')),
  dirDatosJson: ruta(process.env.ALAN_DATOS_JSON, 'datos'),
};
