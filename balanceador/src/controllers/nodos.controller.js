'use strict';
/*
 * Latido de los nodos (RF-21, RF-22, RNF-13): cada nodo se anuncia aca cada 3 s.
 * Responde 200 { ok: true }, o 409 { ok: false, error } si el nodo se rechaza (otro modelo,
 * otra version de llama.cpp u otro contexto). El agente muestra el motivo en su log.
 * A un nodo flexible la respuesta le puede llevar una orden (agente 1.2.0):
 *   { ok: true, orden: { tipo: "cambiar_modelo", modelo: "<archivo de cluster.json>" } }
 * Un agente anterior ignora el campo.
 */

const registro = require('../services/registro.service');
const balanceo = require('../services/balanceo.service');

function latido(req, res) {
  const r = registro.recibirLatido(req.body);
  if (r.ok) {
    const orden = balanceo.ordenPara(req.body.id);
    res.json(orden ? { ok: true, orden } : { ok: true });
  }
  else res.status(r.estadoHttp).json({ ok: false, error: r.error });
}

module.exports = { latido };
