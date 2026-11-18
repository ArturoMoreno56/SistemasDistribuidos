'use strict';
/*
 * perfil.js - Perfil del usuario: nombre, tema, instrucciones propias para Alan y cambio de
 * clave. Patron de pagina: ajustes (una tarjeta por tema, cada una se guarda por separado).
 *
 *   GET  /api/perfil         nombre e instrucciones
 *   PUT  /api/perfil         { instrucciones }
 *   POST /api/perfil/clave   { actual, nueva }
 */
(() => {
  const { $, api, iniciarPagina, elegirTema, temaElegido } = window.Alan;
  let maxInstrucciones = 1000;
  let guardadas = '';

  // ---------- Tema ----------
  function pintarTema() {
    const opcion = $('p-tema').querySelector(`input[value="${temaElegido()}"]`);
    if (opcion) opcion.checked = true;
  }
  $('p-tema').addEventListener('change', (evento) => elegirTema(evento.target.value));
  window.addEventListener('alan-tema', pintarTema); // tambien cambia con el boton de la barra

  // ---------- Instrucciones ----------
  const campo = $('p-instrucciones');
  const contador = $('p-contador');
  const estadoInstrucciones = $('p-instrucciones-estado');
  function pintarContador() {
    const n = campo.value.trim().length;
    contador.textContent = `${n} / ${maxInstrucciones}`;
    contador.classList.toggle('excedido', n > maxInstrucciones);
  }
  campo.addEventListener('input', () => {
    pintarContador();
    estadoInstrucciones.classList.remove('error');
    estadoInstrucciones.textContent = campo.value.trim() === guardadas ? '' : 'Sin guardar';
  });
  $('f-instrucciones').addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const boton = $('p-guardar');
    boton.disabled = true;
    try {
      const r = await api('/api/perfil', { metodo: 'PUT', cuerpo: { instrucciones: campo.value } });
      guardadas = r.instrucciones;
      campo.value = r.instrucciones;
      pintarContador();
      estadoInstrucciones.classList.remove('error');
      estadoInstrucciones.textContent = r.instrucciones ? 'Guardadas. Alan las usa desde el próximo mensaje.' : 'Sin instrucciones propias.';
    } catch (e) {
      estadoInstrucciones.classList.add('error');
      estadoInstrucciones.textContent = e.message;
    } finally {
      boton.disabled = false;
    }
  });

  // ---------- Clave ----------
  const actual = $('p-actual');
  const nueva = $('p-nueva');
  const repetir = $('p-repetir');
  const errorClave = $('p-clave-error');
  const estadoClave = $('p-clave-estado');
  function mostrarError(texto, campoConError) {
    errorClave.textContent = texto;
    errorClave.hidden = !texto;
    for (const c of [actual, nueva, repetir]) c.toggleAttribute('aria-invalid', c === campoConError);
    if (campoConError) campoConError.setAttribute('aria-invalid', 'true');
  }
  // El error se muestra al salir del campo o al enviar, y se quita apenas se corrige.
  function revisar(alSalir) {
    if (nueva.value && nueva.value.length < 6 && (alSalir || nueva.getAttribute('aria-invalid'))) return mostrarError('La clave nueva tiene que tener al menos 6 caracteres.', nueva), false;
    if (repetir.value && repetir.value !== nueva.value && (alSalir || repetir.getAttribute('aria-invalid'))) return mostrarError('Las dos claves nuevas no coinciden.', repetir), false;
    mostrarError('', null);
    return true;
  }
  nueva.addEventListener('blur', () => revisar(true));
  repetir.addEventListener('blur', () => revisar(true));
  for (const c of [actual, nueva, repetir]) c.addEventListener('input', () => { estadoClave.textContent = ''; if (c.getAttribute('aria-invalid')) revisar(false); });
  $('f-clave').addEventListener('submit', async (evento) => {
    evento.preventDefault();
    estadoClave.textContent = '';
    if (!actual.value) { mostrarError('Escriba su clave actual.', actual); actual.focus(); return; }
    if (nueva.value.length < 6) { mostrarError('La clave nueva tiene que tener al menos 6 caracteres.', nueva); nueva.focus(); return; }
    if (repetir.value !== nueva.value) { mostrarError('Las dos claves nuevas no coinciden.', repetir); repetir.focus(); return; }
    mostrarError('', null);
    const boton = $('p-cambiar');
    boton.disabled = true;
    try {
      await api('/api/perfil/clave', { metodo: 'POST', cuerpo: { actual: actual.value, nueva: nueva.value } });
      actual.value = '';
      nueva.value = '';
      repetir.value = '';
      estadoClave.textContent = 'Clave cambiada. Úsela la próxima vez que inicie sesión.';
    } catch (e) {
      mostrarError(e.message, e.codigo === 'clave_incorrecta' ? actual : e.codigo === 'clave_corta' ? nueva : null);
      if (e.codigo === 'clave_incorrecta') actual.focus();
    } finally {
      boton.disabled = false;
    }
  });

  async function iniciar() {
    pintarTema();
    try {
      await iniciarPagina();
      const perfil = await api('/api/perfil');
      $('p-nombre').textContent = perfil.nombre;
      $('p-usuario').textContent = perfil.usuario;
      maxInstrucciones = perfil.maxInstrucciones;
      guardadas = perfil.instrucciones;
      campo.value = perfil.instrucciones;
      pintarContador();
    } catch (e) {
      estadoInstrucciones.classList.add('error');
      estadoInstrucciones.textContent = e.message;
    }
  }
  iniciar();
})();
