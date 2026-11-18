'use strict';
/*
 * login.js - Inicio de sesion (RF-01). Es lo unico que se entrega sin sesion, asi que no
 * depende de comun.js.
 *
 * Validacion: un campo recien se marca al salir de el, el error se borra apenas el usuario
 * vuelve a escribir, y el boton se puede pulsar siempre (si falta algo, lo dice).
 */
(() => {
  const formulario = document.getElementById('formulario');
  const boton = document.getElementById('entrar');
  const general = document.getElementById('error-general');
  const SIN_CONEXION = 'No se pudo conectar con el balanceador. Revise la red y vuelva a intentar.';

  const campos = ['usuario', 'clave'].map((nombre) => ({
    entrada: document.getElementById(nombre),
    error: document.getElementById(`${nombre}-error`),
    falta: nombre === 'usuario' ? 'Escriba su usuario.' : 'Escriba su contraseña.',
  }));

  const vacio = (campo) => campo.entrada.value.trim() === '';

  function mostrarError(campo) {
    campo.error.textContent = campo.falta;
    campo.error.hidden = false;
    campo.entrada.setAttribute('aria-invalid', 'true');
  }

  function quitarError(campo) {
    campo.error.hidden = true;
    campo.entrada.removeAttribute('aria-invalid');
  }

  for (const campo of campos) {
    campo.entrada.addEventListener('blur', () => { if (vacio(campo)) mostrarError(campo); });
    campo.entrada.addEventListener('focus', () => quitarError(campo));
    campo.entrada.addEventListener('input', () => { quitarError(campo); general.hidden = true; });
  }

  function ocupado(si) {
    boton.disabled = si;
    if (si) boton.setAttribute('aria-busy', 'true'); else boton.removeAttribute('aria-busy');
  }

  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    if (boton.disabled) return;
    general.hidden = true;
    const faltantes = campos.filter(vacio);
    if (faltantes.length > 0) {
      faltantes[0].entrada.focus(); // primero el foco: al entrar al campo se borra su error
      faltantes.forEach(mostrarError);
      return;
    }

    ocupado(true);
    // Si responde enseguida no se cambia el texto del boton, para que no parpadee.
    const aviso = setTimeout(() => { boton.textContent = 'Iniciando sesión…'; }, 150);
    let mensaje = SIN_CONEXION;
    try {
      const r = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usuario: campos[0].entrada.value, clave: campos[1].entrada.value }),
      });
      if (r.ok) { location.replace('/'); return; }
      const cuerpo = await r.json().catch(() => null);
      mensaje = (cuerpo && cuerpo.mensaje) || 'No se pudo iniciar sesión. Reintente en unos segundos.';
    } catch { /* sin conexion: queda el mensaje por defecto */ }
    clearTimeout(aviso);
    boton.textContent = 'Iniciar sesión';
    ocupado(false);
    general.textContent = mensaje;
    general.hidden = false;
    campos[1].entrada.focus();
    campos[1].entrada.select();
  });

  campos[0].entrada.focus();
})();
