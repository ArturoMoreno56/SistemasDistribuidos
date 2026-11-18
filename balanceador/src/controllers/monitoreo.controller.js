'use strict';
/*
 * Monitoreo de nodos (RF-28 a RF-30) y consumo (RF-31 a RF-34).
 */

const cfg = require('../config');
const registro = require('../services/registro.service');
const balanceo = require('../services/balanceo.service');
const metricas = require('../services/metricas.service');
const consultas = require('../services/consultas.service');
const auth = require('../services/auth.service');
const { version: VERSION } = require('../../package.json');

const inicio = Date.now();

// Numero positivo de la consulta (?nombre=), o 0.
function positivo(req, nombre) {
  const n = Number(req.query[nombre]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/*
 * GET /api/estado - estado del cluster para el monitoreo. La pagina lo pide cada 2 s y, para
 * no recibir todo de nuevo, avisa lo ultimo que ya tiene:
 *   desde     fecha (ms) de la ultima muestra recibida
 *   evento    numero del ultimo evento recibido
 *   consulta  numero de la ultima consulta recibida
 */
function estado(req, res) {
  const ahora = Date.now();
  res.json({
    ahora,
    balanceador: {
      version: VERSION,
      inicio,
      segundosActivo: Math.round((ahora - inicio) / 1000),
      enCola: balanceo.enCola(),
      estrategia: balanceo.estrategiaActual(),
      maxCola: cfg.maxCola,
      modelo: cfg.modelo,
      modelos: cfg.modelos.map((m) => ({ id: m.id, nombre: m.nombre, descripcion: m.descripcion, archivo: m.archivo })),
      llamaTag: cfg.llamaTag,
      contextoPorConsulta: cfg.contextoPorConsulta,
      expiracionNodoMs: cfg.expiracionNodoMs,
      muestreoMs: cfg.muestreoMs,
      historialMinutos: cfg.historialMinutos,
    },
    nodos: registro.listar().map((n) => ({
      id: n.id,
      numero: n.numero,
      gpu: n.info.gpu,
      backend: n.info.backend,
      vramMB: n.info.vramMB,
      estado: n.info.estado,
      penalizado: n.penalizadoHasta > ahora,
      paralelo: n.info.paralelo,
      activas: balanceo.activasDe(n.id),
      pesoEnProceso: balanceo.pesoEnProceso(n.id),
      cargaRelativa: Math.round(balanceo.cargaRelativa(n) * 100) / 100,
      tokensPorSegundo: n.info.tokensPorSegundo,      // capacidad medida en la instalacion
      tokensPorSegundoAhora: metricas.velocidadDe(n.id), // lo que esta generando en este momento
      atendidas: n.atendidas,
      fallos: n.fallos,
      ultimoError: n.ultimoError,
      reinicios: n.info.reinicios,
      segundosActivo: n.info.segundosActivo,
      enListaDesde: n.primerLatido,
      msDesdeLatido: ahora - n.ultimoLatido,
      urlInferencia: n.info.urlInferencia,
      urlAgente: n.info.urlAgente,
      versionAgente: n.info.version,
      modelo: n.info.modelo,
      modeloId: n.info.modeloId,
      // Nodo flexible: modelos que puede cargar, el de siempre y el cambio en curso
      modelosPosibles: (n.info.posibles || []).map((p) => p.modeloId),
      modeloBase: n.info.modeloBaseId,
      cambio: n.cambio ? { a: n.cambio.a, de: n.cambio.de, msDesde: ahora - n.cambio.desde, drenando: n.cambio.drenar && balanceo.activasDe(n.id) > 0, motivo: n.cambio.motivo } : null,
      llamaTag: n.info.llamaTag,
      contextoPorConsulta: n.info.contextoPorConsulta,
      metricas: n.info.metricas,
      totales: metricas.totalesDe(n.id),
    })),
    rechazados: registro.listarRechazados().map((r) => ({
      id: r.id, gpu: r.gpu, motivo: r.motivo, msDesdeLatido: ahora - r.ultimoLatido,
    })),
    eventos: registro.listarEventos(positivo(req, 'evento')),
    consultas: consultas.listarRecientes(positivo(req, 'consulta')),
    campos: metricas.CAMPOS,
    series: metricas.seriesConocidas(),
    muestras: metricas.muestrasDesde(positivo(req, 'desde')),
  });
}

/*
 * GET /api/modelos - modelos que se pueden elegir en el chat y cuantos nodos los atienden
 * ahora (listos y sin penalizar), para que el usuario sepa si hay alguno disponible.
 */
function modelos(req, res) {
  const disponibles = registro.disponibles();
  const todos = registro.listar();
  res.json({
    modelos: cfg.modelos.map((m, i) => {
      const nodos = disponibles.filter((n) => n.info.modeloId === m.id);
      return {
        id: m.id, nombre: m.nombre, descripcion: m.descripcion, resumen: m.resumen, aviso: m.aviso, porDefecto: i === 0,
        nodos: nodos.length,
        slots: nodos.reduce((s, n) => s + n.info.paralelo, 0),
        // Nodos flexibles que lo pueden cargar al pedirlo (o lo estan cargando)
        bajoDemanda: todos.filter((n) => n.info.estado !== 'caido' && (n.cambio ? n.cambio.a === m.id
          : n.info.modeloId !== m.id && (n.info.posibles || []).some((p) => p.modeloId === m.id))).length,
      };
    }),
  });
}

// GET /api/consumo?desde=<ms> - tokens por usuario y por nodo, y ultimas consultas (0 = todo)
function consumo(req, res) {
  const registrados = auth.listarUsuarios().map((u) => ({ usuario: u.usuario, nombre: u.nombre }));
  res.json({ ahora: Date.now(), ...consultas.resumir(positivo(req, 'desde'), registrados) });
}

module.exports = { estado, consumo, modelos };
