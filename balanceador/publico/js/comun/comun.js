'use strict';
/*
 * comun.js - Lo que comparten las paginas con sesion (chat, nodos y consumo): pedidos a la
 * API, armado de elementos, formato de numeros y fechas, y la barra superior.
 *
 * Los textos que vienen del balanceador o del modelo se insertan siempre como texto
 * (textContent), nunca como HTML.
 */
window.Alan = (() => {
  const $ = (id) => document.getElementById(id);

  /*
   * Crea un elemento. Atributos especiales: "clase" y "texto"; un valor null, undefined o
   * false no se pone. Los hijos pueden ser elementos o textos.
   */
  function crear(etiqueta, atributos, ...hijos) {
    const elemento = document.createElement(etiqueta);
    for (const [clave, valor] of Object.entries(atributos || {})) {
      if (valor === null || valor === undefined || valor === false) continue;
      if (clave === 'clase') elemento.className = valor;
      else if (clave === 'texto') elemento.textContent = valor;
      else elemento.setAttribute(clave, valor === true ? '' : valor);
    }
    for (const hijo of hijos.flat()) {
      if (hijo !== null && hijo !== undefined && hijo !== false) elemento.append(hijo);
    }
    return elemento;
  }

  // ---------- Pedidos a la API ----------
  const SIN_CONEXION = 'No se pudo conectar con el balanceador. Revise la red y reintente.';

  // "codigo" es para el programa; "message" es el texto que se le muestra al usuario.
  class ErrorApi extends Error {
    constructor(estadoHttp, codigo, mensaje) {
      super(mensaje);
      this.estadoHttp = estadoHttp;
      this.codigo = codigo;
    }
  }

  function irAlLogin() { location.replace('/login'); }

  // Convierte una respuesta con error en un ErrorApi. Sin sesion, lleva al login.
  async function errorDe(respuesta) {
    const cuerpo = await respuesta.json().catch(() => null);
    if (respuesta.status === 401) irAlLogin();
    return new ErrorApi(
      respuesta.status,
      (cuerpo && cuerpo.error) || 'error',
      (cuerpo && cuerpo.mensaje) || 'El balanceador no pudo completar el pedido. Reintente en unos segundos.',
    );
  }

  // Pedido que devuelve JSON. Opciones: metodo, cuerpo (objeto), senal (AbortSignal).
  async function api(ruta, opciones = {}) {
    let respuesta;
    try {
      respuesta = await fetch(ruta, {
        method: opciones.metodo || 'GET',
        headers: opciones.cuerpo === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: opciones.cuerpo === undefined ? undefined : JSON.stringify(opciones.cuerpo),
        signal: opciones.senal,
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new ErrorApi(0, 'sin_conexion', SIN_CONEXION);
    }
    revisarVersion(respuesta);
    if (!respuesta.ok) throw await errorDe(respuesta);
    return respuesta.json();
  }

  /*
   * Version nueva: el balanceador manda su version en cada respuesta (X-Alan-Version). Si
   * cambia mientras la pagina esta abierta, la pagina sigue con el codigo viejo hasta que se
   * recarga: se avisa una vez, con un boton para recargar.
   */
  let versionInicial = null;
  function revisarVersion(respuesta) {
    const version = respuesta.headers.get('X-Alan-Version');
    if (!version) return;
    if (versionInicial === null) { versionInicial = version; return; }
    if (version === versionInicial || document.querySelector('.aviso-version')) return;
    const recargar = crear('button', { type: 'button', clase: 'boton boton-primario', texto: 'Recargar' });
    recargar.addEventListener('click', () => location.reload());
    document.body.append(crear('div', { clase: 'aviso-version', role: 'status' },
      crear('span', { texto: 'Alan se actualizó. Recargue la página para usar la versión nueva.' }), recargar));
  }

  // ---------- Tema claro u oscuro ----------
  // tema.js ya puso el elegido antes de pintar. Aca: el boton de la barra, y el aviso
  // "alan-tema" para lo que dibuja con colores propios (los graficos de Nodos).
  const OSCURO_SISTEMA = window.matchMedia('(prefers-color-scheme: dark)');
  const temaEfectivo = () => document.documentElement.dataset.tema || (OSCURO_SISTEMA.matches ? 'oscuro' : 'claro');
  function pintarBotonTema() {
    const efectivo = temaEfectivo();
    document.documentElement.dataset.temaEfectivo = efectivo;
    const boton = $('cambiar-tema');
    if (!boton) return;
    const texto = efectivo === 'oscuro' ? 'Usar tema claro' : 'Usar tema oscuro';
    boton.setAttribute('aria-label', texto);
    const pista = $('pista-tema');
    if (pista) pista.textContent = efectivo === 'oscuro' ? 'Tema claro' : 'Tema oscuro';
  }
  // tema: 'claro', 'oscuro' o 'sistema'
  function elegirTema(tema) {
    if (tema === 'claro' || tema === 'oscuro') document.documentElement.dataset.tema = tema;
    else delete document.documentElement.dataset.tema;
    try {
      if (tema === 'claro' || tema === 'oscuro') localStorage.setItem('alan-tema', tema); else localStorage.removeItem('alan-tema');
    } catch { /* sin almacenamiento: dura hasta recargar */ }
    pintarBotonTema();
    window.dispatchEvent(new Event('alan-tema'));
  }
  const temaElegido = () => document.documentElement.dataset.tema || 'sistema';
  OSCURO_SISTEMA.addEventListener('change', () => {
    pintarBotonTema();
    if (!document.documentElement.dataset.tema) window.dispatchEvent(new Event('alan-tema'));
  });
  pintarBotonTema();

  // ---------- Barra superior ----------
  // Pide la sesion, muestra el nombre del usuario y conecta el menu y "Cerrar sesion".
  async function iniciarPagina() {
    const botonTema = $('cambiar-tema');
    if (botonTema) botonTema.addEventListener('click', () => elegirTema(temaEfectivo() === 'oscuro' ? 'claro' : 'oscuro'));
    const menu = $('boton-menu');
    const plegable = $('navegacion');
    const abrirMenu = (abierto) => {
      plegable.classList.toggle('abierta', abierto);
      menu.setAttribute('aria-expanded', String(abierto));
      menu.textContent = abierto ? 'Cerrar menú' : 'Abrir menú';
    };
    menu.addEventListener('click', () => abrirMenu(menu.getAttribute('aria-expanded') !== 'true'));
    document.addEventListener('keydown', (evento) => {
      if (evento.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
        abrirMenu(false);
        menu.focus();
      }
    });
    // Etiquetas emergentes de los botones de icono: Escape las cierra, y vuelven a estar
    // disponibles cuando el puntero o el foco salen del boton.
    for (const envoltura of document.querySelectorAll('.con-pista')) {
      const reabrir = () => envoltura.classList.remove('pista-cerrada');
      envoltura.addEventListener('keydown', (evento) => { if (evento.key === 'Escape') envoltura.classList.add('pista-cerrada'); });
      envoltura.addEventListener('pointerleave', reabrir);
      envoltura.addEventListener('focusout', reabrir);
    }
    $('cerrar-sesion').addEventListener('click', async () => {
      try { await api('/api/logout', { metodo: 'POST' }); } catch { /* sin conexion: igual se sale */ }
      irAlLogin();
    });

    const sesion = await api('/api/sesion');
    $('usuario-nombre').textContent = sesion.nombre;
    $('usuario-nombre').setAttribute('aria-label', `Perfil de ${sesion.nombre}`);
    $('usuario-nombre').dataset.inicial = (sesion.nombre || '?').trim().charAt(0).toUpperCase();
    return sesion;
  }

  // ---------- Formato ----------
  const NO_DISPONIBLE = 'No disponible';
  const formatos = new Map();

  // Numero con formato en espanol (coma decimal). Devuelve null si no hay valor.
  function numero(valor, decimales = 0) {
    if (typeof valor !== 'number' || !Number.isFinite(valor)) return null;
    let formato = formatos.get(decimales);
    if (!formato) {
      formato = new Intl.NumberFormat('es', { minimumFractionDigits: decimales, maximumFractionDigits: decimales });
      formatos.set(decimales, formato);
    }
    return formato.format(valor);
  }

  // "68,2 tokens/s", o "No disponible" si el valor falta (por ejemplo, temperatura en AMD).
  function conUnidad(valor, unidad, decimales = 0) {
    const n = numero(valor, decimales);
    return n === null ? NO_DISPONIBLE : `${n} ${unidad}`.trim();
  }

  const formatoCompacto = new Intl.NumberFormat('es', { notation: 'compact', maximumFractionDigits: 1 });
  // Para las cifras grandes de los indicadores: 1284, 12,9 mil, 4,2 M.
  function compacto(valor) {
    if (typeof valor !== 'number' || !Number.isFinite(valor)) return '–';
    return valor < 10000 ? numero(valor) : formatoCompacto.format(valor);
  }

  function segundos(ms) { return conUnidad(typeof ms === 'number' ? ms / 1000 : null, 's', 1); }

  function hora(fecha, conSegundos = false) {
    return new Date(fecha).toLocaleTimeString('es', {
      hour: '2-digit', minute: '2-digit', second: conSegundos ? '2-digit' : undefined, hour12: false,
    });
  }

  const mismoDia = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  // Hoy: la hora. Ayer: "Ayer". Antes: "12 nov" (con el ano si no es el actual).
  function fechaCorta(fecha) {
    const f = new Date(fecha);
    const hoy = new Date();
    if (mismoDia(f, hoy)) return hora(f);
    const ayer = new Date(hoy);
    ayer.setDate(hoy.getDate() - 1);
    if (mismoDia(f, ayer)) return 'Ayer';
    return f.toLocaleDateString('es', {
      day: 'numeric', month: 'short', year: f.getFullYear() === hoy.getFullYear() ? undefined : 'numeric',
    });
  }

  // Dia y hora, para las tablas: "12 nov 14:05:09" (hoy, solo la hora).
  function fechaYHora(fecha) {
    const f = new Date(fecha);
    if (mismoDia(f, new Date())) return hora(f, true);
    return `${f.toLocaleDateString('es', { day: 'numeric', month: 'short' })} ${hora(f, true)}`;
  }

  // ---------- Nodos ----------
  // "NVIDIA GeForce RTX 5060 Ti" -> "RTX 5060 Ti"
  function gpuCorta(gpu) {
    if (!gpu) return 'GPU desconocida';
    return gpu.replace(/^NVIDIA\s+/i, '').replace(/^GeForce\s+/i, '').replace(/^AMD\s+/i, '').replace(/^Radeon\s+/i, '').trim() || gpu;
  }

  function nombreNodo(numeroNodo, id) { return numeroNodo ? `Nodo ${numeroNodo}` : (id || 'Nodo sin número'); }

  // El color de una serie sigue al numero del nodo, nunca a su posicion en la lista. Hay 8
  // colores validados; del noveno nodo en adelante se usa el gris.
  const conColor = (numeroNodo) => Number.isInteger(numeroNodo) && numeroNodo >= 1 && numeroNodo <= 8;
  function claseSerie(numeroNodo) { return conColor(numeroNodo) ? `serie-${numeroNodo}` : 'serie-otra'; }
  function leerVariable(nombre) { return getComputedStyle(document.documentElement).getPropertyValue(nombre).trim(); }
  function colorSerie(numeroNodo) { return leerVariable(conColor(numeroNodo) ? `--serie-${numeroNodo}` : '--serie-otra'); }

  // Trazo del color del nodo + su nombre: la clave que acompana a cada nodo en tarjetas, leyendas y tablas.
  function claveNodo(numeroNodo, id, gpu) {
    const texto = gpu ? `${nombreNodo(numeroNodo, id)} · ${gpuCorta(gpu)}` : nombreNodo(numeroNodo, id);
    return crear('span', { clase: `nodo-nombre ${claseSerie(numeroNodo)}` },
      crear('span', { clase: 'clave-serie', 'aria-hidden': 'true' }), crear('span', { texto }));
  }

  // Indicador de estado: punto de color + etiqueta. tono: bien | aviso | serio | critico | inactivo
  function estado(tono, etiqueta) {
    return crear('span', { clase: `estado estado-${tono}` },
      crear('span', { clase: 'punto', 'aria-hidden': 'true' }), crear('span', { texto: etiqueta }));
  }

  return {
    $, crear, api, errorDe, ErrorApi, SIN_CONEXION, iniciarPagina,
    NO_DISPONIBLE, numero, conUnidad, compacto, segundos, hora, fechaCorta, fechaYHora,
    gpuCorta, nombreNodo, claseSerie, colorSerie, leerVariable, claveNodo, estado, elegirTema, temaElegido };
})();
