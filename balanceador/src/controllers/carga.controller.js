'use strict';
/*
 * Prueba de carga desde la web (services/carga.service.js):
 *
 *   GET  /api/carga            estado de la ultima prueba, preguntas por defecto, limites y modelos
 *   POST /api/carga            { usuarios, consultas, modelo, largo, preguntas: [texto] } la inicia
 *   POST /api/carga/detener    la corta (las consultas en curso se cancelan en los nodos)
 */

const cfg = require('../config');
const carga = require('../services/carga.service');
const registro = require('../services/registro.service');
const balanceo = require('../services/balanceo.service');
const { ErrorHttp } = require('../utils/errores');

function leer(req, res) {
  res.json({
    ...carga.estado(),
    preguntasPorDefecto: carga.preguntasPorDefecto(),
    limites: carga.LIMITES,
    largos: carga.LARGOS,
    modelos: cfg.modelos.map((m) => ({
      id: m.id, nombre: m.nombre, nodos: registro.disponibles().filter((n) => n.info.modeloId === m.id).length,
      aPedido: balanceo.puedeCargar(m.id), // un nodo flexible lo carga al pedirlo
    })),
  });
}

function iniciar(req, res) {
  try {
    res.status(202).json(carga.iniciar(req.body, req.sesion.usuario));
  } catch (e) {
    if (e.codigo === 'en_curso') throw new ErrorHttp(409, e.codigo, e.message);
    if (e.codigo) throw new ErrorHttp(400, e.codigo, e.message);
    throw e;
  }
}

function detener(req, res) {
  res.json(carga.detener(req.sesion.usuario));
}

module.exports = { leer, iniciar, detener };
