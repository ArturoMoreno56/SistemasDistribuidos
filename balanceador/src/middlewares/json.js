'use strict';
/*
 * Lee el cuerpo JSON de un pedido con un limite de tamano propio de cada ruta.
 * Se acepta aunque no venga "Content-Type: application/json" (como antes de Express).
 * Un cuerpo mal formado o demasiado grande lo convierte en 400 o 413 el manejador de errores.
 */

const express = require('express');

const json = (limite) => express.json({ limit: limite, type: () => true });

module.exports = { json };
