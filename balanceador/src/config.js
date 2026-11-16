'use strict';
/*
 * Configuracion del balanceador.
 *
 *   cluster.json (raiz del repo)   lo que tiene que ser igual en todos los nodos: modelo,
 *                                  version de llama.cpp, contexto y puertos.
 *   config/alan.json               personalidad de Alan: prompt de sistema, temperatura y
 *                                  max_tokens. El navegador nunca la envia ni la cambia (RF-13).
 *   config/balanceador.json        lo propio del balanceador:
 *
 *     expiracionNodoMs      sin latido por este tiempo, el nodo sale de la lista (RNF-02: 10 s)
 *     penalizacionMs        un nodo que fallo no recibe consultas por este tiempo
 *     maxCola               consultas que pueden esperar un slot; con la cola llena se responde 503
 *     esperaMaxColaMs       tiempo maximo de una consulta en la cola
 *     timeoutConexionMs     tiempo maximo para conectar con llama-server
 *     timeoutPrimerTokenMs  tiempo maximo, ya conectado, hasta el primer token
 *     timeoutInactividadMs  tiempo maximo entre dos tokens a mitad de la respuesta
 *     capacidadPorDefecto   tokens/s que se asume para un nodo que no midio su velocidad
 *     sesionHoras           duracion de una sesion iniciada
 *     maxCaracteresMensaje  largo maximo de un mensaje del usuario
 *     muestreoMs            cada cuanto se guarda una muestra de cada nodo para los graficos
 *     historialMinutos      cuanto historial de muestras se conserva en memoria
 *
 * Para las pruebas: PUERTO cambia el puerto, DATOS_DIR la carpeta de datos y
 * BALANCEADOR_CONFIG apunta a un JSON cuyos valores pisan los de config/balanceador.json.
 */

const fs = require('fs');
const path = require('path');

const RAIZ = path.resolve(__dirname, '..', '..');
const leer = (ruta) => JSON.parse(fs.readFileSync(ruta, 'utf8'));

const cluster = leer(path.join(RAIZ, 'cluster.json'));
const propio = leer(path.join(__dirname, '..', 'config', 'balanceador.json'));
const pruebas = process.env.BALANCEADOR_CONFIG ? leer(process.env.BALANCEADOR_CONFIG) : {};

module.exports = {
  ...propio,
  ...pruebas,
  puerto: Number(process.env.PUERTO) || cluster.puertoBalanceador || 3000,
  // Lo que se le exige a cada nodo que se anuncia (RNF-13)
  modelo: cluster.modeloArchivo,
  llamaTag: cluster.llamaTag,
  contextoPorConsulta: cluster.contextoPorConsulta,
  alan: leer(path.join(__dirname, '..', 'config', 'alan.json')),
  dirPublico: path.join(__dirname, '..', 'publico'),
  dirDatos: path.resolve(process.env.DATOS_DIR || path.join(__dirname, '..', 'datos')),
};
