'use strict';
// Rutas del monitoreo y del consumo. Piden sesion (se monta despues de requiereSesion).

const { Router } = require('express');
const monitoreo = require('../controllers/monitoreo.controller');

const router = Router();

router.get('/estado', monitoreo.estado);     // GET /api/estado?desde=&evento=&consulta=
router.get('/consumo', monitoreo.consumo);   // GET /api/consumo?desde=<ms>
router.get('/modelos', monitoreo.modelos);   // GET /api/modelos (selector de modelo del chat)

module.exports = router;
