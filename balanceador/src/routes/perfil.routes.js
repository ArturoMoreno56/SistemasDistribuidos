'use strict';
// Rutas del perfil del usuario de la sesion (se monta despues de requiereSesion).

const { Router } = require('express');
const { json } = require('../middlewares/json');
const perfil = require('../controllers/perfil.controller');

const router = Router();

router.get('/', perfil.leer);                                  // GET  /api/perfil
router.put('/', json('16kb'), perfil.guardar);                 // PUT  /api/perfil        { instrucciones }
router.post('/clave', json('4kb'), perfil.cambiarClave);       // POST /api/perfil/clave  { actual, nueva }

module.exports = router;
