'use strict';
/*
 * tema.js - Tema claro u oscuro, antes de que se pinte la pagina (va en <head>, sin defer,
 * para que no parpadee). "claro" u "oscuro" los elige el usuario (boton de la barra o
 * Perfil); sin valor, el del sistema. El boton y el cambio en marcha estan en comun.js.
 */
(() => {
  try {
    const tema = localStorage.getItem('alan-tema');
    if (tema === 'claro' || tema === 'oscuro') document.documentElement.dataset.tema = tema;
  } catch { /* sin almacenamiento: el del sistema */ }
})();
