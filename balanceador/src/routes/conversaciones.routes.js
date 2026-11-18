'use strict';
// Rutas de las conversaciones y sus mensajes. Todas piden sesion (se monta despues de requiereSesion).

const { Router } = require('express');
const { json } = require('../middlewares/json');
const conversaciones = require('../controllers/conversaciones.controller');
const mensajes = require('../controllers/mensajes.controller');

const router = Router();

router.get('/', conversaciones.listar);                         // GET    /api/conversaciones
router.get('/buscar', conversaciones.buscar);                   // GET    /api/conversaciones/buscar?q=
router.post('/', conversaciones.crear);                         // POST   /api/conversaciones
router.get('/:id', conversaciones.leer);                        // GET    /api/conversaciones/:id
router.get('/:id/adjuntos/:orden', conversaciones.adjunto);      // GET    /api/conversaciones/:id/adjuntos/:orden
router.delete('/:id', conversaciones.eliminar);                 // DELETE /api/conversaciones/:id
router.post('/:id/mensajes', json('256kb'), mensajes.enviar);   // POST   /api/conversaciones/:id/mensajes (SSE)

module.exports = router;
