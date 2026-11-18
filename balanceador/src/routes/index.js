'use strict';
/*
 * Todas las rutas de la API, bajo /api:
 *
 *   POST   /api/nodos/latido                   los nodos se anuncian aca cada 3 s (sin sesion)
 *   POST   /api/login                          { usuario, clave } -> cookie de sesion
 *   POST   /api/logout
 *   GET    /api/sesion                         quien esta conectado y los limites de la web
 *   GET    /api/conversaciones                 conversaciones del usuario
 *   POST   /api/conversaciones                 crea una conversacion vacia
 *   GET    /api/conversaciones/:id             mensajes de una conversacion
 *   DELETE /api/conversaciones/:id
 *   POST   /api/conversaciones/:id/mensajes    { texto, adjunto?, modelo? } o { reintentar: true } -> Alan (SSE)
 *   GET    /api/perfil                         nombre e instrucciones propias del usuario
 *   PUT    /api/perfil                         { instrucciones } las guarda (Alan las sigue)
 *   POST   /api/perfil/clave                   { actual, nueva } cambia la contrasena
 *   GET    /api/carga                          prueba de carga desde la web: estado, preguntas por defecto
 *   POST   /api/carga                          { usuarios, consultas, modelo, largo, preguntas } la inicia
 *   POST   /api/carga/detener
 *   GET    /api/modelos                        modelos que se pueden elegir y cuantos nodos los atienden
 *   GET    /api/estado                         nodos, cola, eventos, consultas y muestras (monitoreo)
 *   GET    /api/consumo?desde=<ms>             tokens por usuario y por nodo, y ultimas consultas
 *   GET    /api/balanceo/estrategia            estrategia de balanceo en uso y las posibles (RF-27)
 *   PUT    /api/balanceo/estrategia            { estrategia } la cambia en marcha
 *
 * El orden importa: el latido va antes del control de origen y de sesion; despues, todo lo
 * que cambia datos tiene que venir de la propia web, y todo salvo login/logout pide sesion.
 */

const { Router } = require('express');
const { sinCache } = require('../middlewares/seguridad');
const { mismoOrigen } = require('../middlewares/origen');
const { requiereSesion } = require('../middlewares/sesion');
const { apiNoEncontrada } = require('../middlewares/errores');

const router = Router();

router.use(sinCache);
router.use('/nodos', require('./nodos.routes'));
router.use(mismoOrigen);
router.use('/', require('./sesion.routes'));
router.use(requiereSesion);
router.use('/conversaciones', require('./conversaciones.routes'));
router.use('/perfil', require('./perfil.routes'));
router.use('/carga', require('./carga.routes'));
router.use('/', require('./monitoreo.routes'));
router.use('/balanceo', require('./balanceo.routes'));
router.use(apiNoEncontrada);

module.exports = router;
