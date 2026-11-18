'use strict';
// Rutas de la prueba de carga desde la web (se monta despues de requiereSesion).

const { Router } = require('express');
const { json } = require('../middlewares/json');
const carga = require('../controllers/carga.controller');

const router = Router();

router.get('/', carga.leer);                       // GET  /api/carga
router.post('/', json('256kb'), carga.iniciar);    // POST /api/carga
router.post('/detener', carga.detener);            // POST /api/carga/detener

module.exports = router;
