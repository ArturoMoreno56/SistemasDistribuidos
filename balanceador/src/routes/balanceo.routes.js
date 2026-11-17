'use strict';
// Rutas de la estrategia de balanceo. Piden sesion (se monta despues de requiereSesion).

const { Router } = require('express');
const { json } = require('../middlewares/json');
const balanceo = require('../controllers/balanceo.controller');

const router = Router();

router.get('/estrategia', balanceo.leer);                  // GET /api/balanceo/estrategia
router.put('/estrategia', json('4kb'), balanceo.cambiar);  // PUT /api/balanceo/estrategia { estrategia }

module.exports = router;
