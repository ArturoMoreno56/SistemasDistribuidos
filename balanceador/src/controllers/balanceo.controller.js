'use strict';
/*
 * Estrategia de balanceo (RF-27): cual se usa y cambiarla en marcha, para comparar
 * estrategias con la herramienta de carga o mostrarlas en la demo.
 */

const balanceo = require('../services/balanceo.service');
const { ErrorHttp } = require('../utils/errores');

function datos() {
  return {
    estrategia: balanceo.estrategiaActual(),
    estrategias: Object.entries(balanceo.ESTRATEGIAS).map(([id, nombre]) => ({ id, nombre })),
  };
}

// GET /api/balanceo/estrategia
function leer(req, res) { res.json(datos()); }

// PUT /api/balanceo/estrategia  { estrategia: "carga-relativa" | "menos-conexiones" | "round-robin" }
function cambiar(req, res) {
  const nueva = req.body && req.body.estrategia;
  if (typeof nueva !== 'string' || !balanceo.ESTRATEGIAS[nueva]) {
    throw new ErrorHttp(400, 'estrategia_invalida', `Estrategia desconocida. Opciones: ${Object.keys(balanceo.ESTRATEGIAS).join(', ')}.`);
  }
  balanceo.cambiarEstrategia(nueva, req.sesion.usuario);
  res.json(datos());
}

module.exports = { leer, cambiar };
