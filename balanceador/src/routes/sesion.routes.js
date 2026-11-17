'use strict';
// Rutas de la sesion. Login y logout no piden sesion; /sesion si.

const { Router } = require('express');
const { json } = require('../middlewares/json');
const { requiereSesion } = require('../middlewares/sesion');
const sesion = require('../controllers/sesion.controller');

const router = Router();

router.post('/login', json('4kb'), sesion.login);    // POST /api/login   { usuario, clave }
router.post('/logout', sesion.logout);              // POST /api/logout
router.get('/sesion', requiereSesion, sesion.sesion); // GET /api/sesion

module.exports = router;
