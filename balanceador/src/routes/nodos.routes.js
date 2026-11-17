'use strict';
// Rutas de los nodos. Sin sesion: los agentes de los nodos no inician sesion.

const { Router } = require('express');
const { json } = require('../middlewares/json');
const nodos = require('../controllers/nodos.controller');

const router = Router();

router.post('/latido', json('64kb'), nodos.latido);   // POST /api/nodos/latido

module.exports = router;
