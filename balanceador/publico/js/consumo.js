'use strict';
/*
 * consumo.js - Modulo de consumo (RF-32 a RF-34). Patron de pagina: analisis.
 * Pide /api/consumo para el periodo elegido y lo vuelve a pedir cada 5 s.
 */
(() => {
  const {
    $, crear, api, iniciarPagina, numero, conUnidad, compacto, segundos, fechaYHora,
    claseSerie, nombreNodo, claveNodo, NO_DISPONIBLE,
  } = window.Alan;
  const indicadorDeEstado = window.Alan.estado;

  const RESULTADOS = {
    ok: ['bien', 'Correcta'],
    cancelada: ['inactivo', 'Detenida'],
    cortada: ['critico', 'Cortada a mitad'],
    ocupado: ['serio', 'Rechazada: clúster ocupado'],
    sin_nodos: ['critico', 'Rechazada: sin nodos'],
    consulta_invalida: ['serio', 'Consulta inválida'],
    error_del_nodo: ['critico', 'Error del nodo'],
  };
  const INTERVALO_MS = 5000;
  let periodo = 'todo';
  let temporizador = null;
  let conectado = null;

  function inicioDelPeriodo() {
    if (periodo === 'hoy') return new Date().setHours(0, 0, 0, 0);
    if (periodo === '7') return Date.now() - 7 * 24 * 3600 * 1000;
    return 0;
  }

  const celda = (valor, decimales = 0) => crear('td', { clase: 'num', texto: numero(valor, decimales) ?? NO_DISPONIBLE });

  function filaVacia(columnas, titulo, texto) {
    const acciones = crear('div', { clase: 'vacio-acciones' });
    if (periodo !== 'todo') {
      const todo = crear('button', { type: 'button', clase: 'boton boton-secundario', texto: 'Ver todo el registro' });
      todo.addEventListener('click', () => {
        const opcion = document.querySelector('input[name="periodo"][value="todo"]');
        opcion.checked = true;
        opcion.dispatchEvent(new Event('change'));
      });
      acciones.append(todo);
    }
    acciones.append(crear('a', { clase: 'boton boton-primario', href: '/', texto: 'Abrir el chat' }));
    return crear('tr', null, crear('td', { colspan: String(columnas) },
      crear('div', { clase: 'vacio' }, crear('h3', { texto: titulo }), crear('p', { texto }), acciones)));
  }

  function pintar(c) {
    const t = c.total;
    $('i-consultas').textContent = compacto(t.consultas);
    $('i-consultas-nota').textContent = t.consultas === 0 ? 'ninguna en el período'
      : `${numero(t.correctas)} correctas, ${numero(t.consultas - t.correctas)} sin respuesta completa`;
    $('i-entrada').textContent = compacto(t.tokensEntrada);
    $('i-salida').textContent = compacto(t.tokensSalida);
    $('i-velocidad').textContent = numero(t.tokensPorSegundoPromedio, 1) ?? '–';
    $('i-primer').textContent = t.msPrimerTokenPromedio === null ? '–' : segundos(t.msPrimerTokenPromedio);

    // Por usuario, con la barra de que nodos lo atendieron (el color sigue al numero del nodo).
    $('filas-usuarios').replaceChildren(...c.usuarios.map((u) => {
      const conNodo = u.nodos.reduce((suma, n) => suma + n.consultas, 0);
      const barra = crear('div', { clase: 'reparto', 'aria-hidden': 'true' });
      for (const n of u.nodos) {
        const tramo = crear('span', { clase: claseSerie(n.numero) });
        tramo.style.flexGrow = String(n.consultas);
        barra.append(tramo);
      }
      const detalle = u.nodos.map((n) => `${nombreNodo(n.numero, n.nodo)}: ${numero(n.consultas)}`).join(' · ');
      return crear('tr', null,
        crear('th', { scope: 'row', texto: u.nombre }),
        celda(u.consultas), celda(u.tokensEntrada), celda(u.tokensSalida),
        crear('td', null, conNodo > 0 ? barra : null),
        crear('td', { clase: conNodo > 0 ? null : 'sin-dato', texto: detalle || 'Todavía sin consultas atendidas' }));
    }));

    const filasNodos = c.nodos.map((n) => crear('tr', null,
      crear('th', { scope: 'row' }, claveNodo(n.numero, n.nodo, n.gpu)),
      celda(n.consultas), celda(n.tokensEntrada), celda(n.tokensSalida),
      celda(n.tokensPorSegundoPromedio, 1),
      crear('td', { clase: 'num', texto: n.msPrimerTokenPromedio === null ? NO_DISPONIBLE : segundos(n.msPrimerTokenPromedio) })));
    if (filasNodos.length === 0) {
      filasNodos.push(filaVacia(6, 'Ningún nodo atendió consultas en este período',
        'Cada consulta que responde un nodo suma acá sus tokens. Envíe una desde el chat para ver el primero.'));
    }
    $('filas-nodos').replaceChildren(...filasNodos);

    const nombres = new Map(c.usuarios.map((u) => [u.usuario, u.nombre]));
    const filasUltimas = c.ultimas.map((q) => {
      const [tono, etiqueta] = RESULTADOS[q.resultado] || ['inactivo', q.resultado];
      return crear('tr', null,
        crear('td', { texto: fechaYHora(q.fecha) }),
        crear('td', { texto: nombres.get(q.usuario) || q.usuario }),
        crear('td', null, q.nodo ? claveNodo(q.numero, q.nodo) : crear('span', { clase: 'sin-dato', texto: 'Ninguno' })),
        celda(q.tokensEntrada), celda(q.tokensSalida), celda(q.tokensPorSegundo, 1),
        crear('td', { clase: 'num', texto: typeof q.msPrimerToken === 'number' ? segundos(q.msPrimerToken) : NO_DISPONIBLE }),
        crear('td', { clase: 'num', texto: typeof q.msTotal === 'number' ? segundos(q.msTotal) : NO_DISPONIBLE }),
        crear('td', null, indicadorDeEstado(tono, etiqueta)));
    });
    if (filasUltimas.length === 0) {
      filasUltimas.push(filaVacia(9, 'No hay consultas en este período',
        'Cada mensaje enviado a Alan queda registrado acá con su nodo, sus tokens y sus tiempos.'));
    }
    $('filas-ultimas').replaceChildren(...filasUltimas);
  }

  function marcarConexion(si) {
    if (si === conectado) return;
    conectado = si;
    $('conexion').replaceChildren(si
      ? indicadorDeEstado('bien', 'Actualizado cada 5 segundos')
      : indicadorDeEstado('critico', 'Sin conexión con el balanceador. Se reintenta solo.'));
  }

  async function actualizar() {
    clearTimeout(temporizador);
    const pedido = periodo;
    try {
      const c = await api(`/api/consumo?desde=${inicioDelPeriodo()}`);
      if (pedido === periodo) pintar(c); // si cambio el periodo mientras tanto, esta respuesta ya no sirve
      marcarConexion(true);
    } catch {
      marcarConexion(false);
    }
    if (!document.hidden) temporizador = setTimeout(actualizar, pedido === periodo ? INTERVALO_MS : 0);
  }

  for (const opcion of document.querySelectorAll('input[name="periodo"]')) {
    opcion.addEventListener('change', () => {
      periodo = opcion.value;
      try { localStorage.setItem('alan-periodo-consumo', periodo); } catch { /* sin almacenamiento */ }
      actualizar();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(temporizador); else actualizar();
  });

  async function iniciar() {
    let guardado = null;
    try { guardado = localStorage.getItem('alan-periodo-consumo'); } catch { /* sin almacenamiento */ }
    const opcion = guardado && document.querySelector(`input[name="periodo"][value="${CSS.escape(guardado)}"]`);
    if (opcion) opcion.checked = true;
    periodo = document.querySelector('input[name="periodo"]:checked').value;
    try { await iniciarPagina(); } catch { marcarConexion(false); }
    actualizar();
  }

  iniciar();
})();
