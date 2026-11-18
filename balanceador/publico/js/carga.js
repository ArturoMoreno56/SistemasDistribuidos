'use strict';
/*
 * carga.js - Prueba de carga desde la web (pagina /carga, se entra desde Nodos).
 * Configura y lanza la prueba (POST /api/carga), la sigue cada 1 s mientras corre
 * (GET /api/carga y GET /api/estado para la carga de cada nodo) y muestra el resultado.
 */
(() => {
  const { $, crear, api, iniciarPagina, numero, segundos } = window.Alan;
  const MAX_PREGUNTAS = 50;
  const RESULTADOS = { ok: 'Correcta', cancelada: 'Detenida', cortada: 'Cortada', ocupado: 'Rechazada: ocupado', sin_nodos: 'Sin nodos', error: 'Error' };
  let temporizador = null;
  let enCurso = false;
  let modelos = [];

  const ms = (v) => (typeof v === 'number' ? (v < 1000 ? `${Math.round(v)} ms` : `${numero(v / 1000, 1)} s`) : '–');
  const marcadas = () => [...$('c-preguntas').querySelectorAll('input:checked')].map((c) => c.value);
  const propias = () => $('c-propias').value.split('\n').map((l) => l.trim()).filter(Boolean);

  function pintarTotal() {
    const u = Number($('c-usuarios').value) || 0;
    const c = Number($('c-consultas').value) || 0;
    const p = marcadas().length + propias().length;
    $('c-total').textContent = `${u * c} consultas en total (${u} usuarios × ${c}), con ${p} ${p === 1 ? 'pregunta distinta' : 'preguntas distintas'}.`;
  }

  function pintarPreguntas(lista) {
    $('c-preguntas').replaceChildren(...lista.map((p) => crear('label', { clase: 'carga-pregunta' },
      crear('input', { type: 'checkbox', value: p.texto, checked: true }),
      crear('span', { clase: 'carga-pregunta-texto', texto: p.texto.length > 160 ? `${p.texto.slice(0, 160)}…` : p.texto }),
      crear('span', { clase: `carga-insignia${p.tipo === 'larga' ? ' larga' : ''}`, texto: p.tipo === 'larga' ? 'Larga' : 'Corta' }))));
  }

  // De entrada, el de la ultima prueba o el primero que tenga equipos que lo atiendan.
  function pintarModelos(lista, elegido) {
    modelos = lista;
    const porDefecto = elegido || (lista.find((m) => m.nodos > 0) || lista[0] || {}).id;
    $('c-modelos').replaceChildren(...lista.map((m) => crear('label', null,
      crear('input', { type: 'radio', name: 'modelo', value: m.id, checked: m.id === porDefecto }),
      crear('span', { texto: m.nodos > 0 ? m.nombre : m.aPedido ? `${m.nombre} (se carga al pedirlo)` : `${m.nombre} (sin equipos)` }))));
  }

  function error(texto) {
    $('c-error').textContent = texto || '';
    $('c-error').hidden = !texto;
  }

  function pintarPrueba(p) {
    $('s-resultado').hidden = !p;
    enCurso = Boolean(p && p.enCurso);
    $('c-iniciar').hidden = enCurso;
    $('c-detener').hidden = !enCurso;
    for (const campo of $('f-carga').querySelectorAll('input, textarea, #c-todas, #c-ninguna')) campo.disabled = enCurso;
    if (!p) return;
    const r = p.resumen;
    const avance = r.total ? Math.round((r.hechas / r.total) * 100) : 0;
    $('r-barra').style.width = `${avance}%`;
    $('r-progreso').setAttribute('aria-valuenow', String(avance));
    const modelo = (modelos.find((m) => m.id === p.config.modelo) || {}).nombre || p.config.modelo;
    $('r-estado').textContent = p.enCurso
      ? `En curso: ${r.hechas} de ${r.total} consultas · ${segundos(r.msDuracion)} · ${modelo}`
      : `${p.detenida ? 'Detenida' : 'Terminada'}: ${r.hechas} de ${r.total} consultas en ${segundos(r.msDuracion)} · ${modelo} · la lanzó ${p.quien}`;
    $('r-consultas').textContent = `${r.correctas} / ${r.total}`;
    const errores = Object.entries(r.errores).map(([k, n]) => `${n} ${RESULTADOS[k] ? RESULTADOS[k].toLowerCase() : k}`);
    $('r-consultas-nota').textContent = errores.length ? errores.join(', ') : r.reintentos ? `${r.reintentos} con reintento` : 'sin errores';
    $('r-tps').textContent = r.tokensPorSegundo === null ? '–' : numero(r.tokensPorSegundo);
    $('r-tps-nota').textContent = `${numero(r.tokens) || 0} tokens generados`;
    $('r-primer').textContent = ms(r.primerTokenP50);
    $('r-primer-nota').textContent = `mediana · p95 ${ms(r.primerTokenP95)}`;
    $('r-respuesta').textContent = ms(r.respuestaP50);
    $('r-respuesta-nota').textContent = `mediana · p95 ${ms(r.respuestaP95)}`;
    $('r-cola').textContent = String(r.maxCola);
    $('r-cola-nota').textContent = `hasta ${r.maxActivas} consultas en curso a la vez`;
    $('r-reparto').replaceChildren(...(r.porNodo.length ? r.porNodo.map((n) => crear('tr', null,
      crear('td', { texto: n.numero ? `Nodo ${n.numero} (${n.nodo})` : n.nodo }),
      crear('td', { clase: 'num', texto: String(n.consultas) }),
      crear('td', { clase: 'num', texto: numero(n.tokens) }),
      crear('td', { clase: 'num', texto: n.tokensPorSegundo === null ? '–' : numero(n.tokensPorSegundo) }))) : [crear('tr', null, crear('td', { colspan: '4', clase: 'sin-dato', texto: 'Todavía ninguna consulta terminada.' }))]));
    $('r-ultimas').replaceChildren(...p.ultimas.map((c) => crear('tr', null,
      crear('td', { texto: `Usuario ${c.usuario}` }),
      crear('td', { clase: 'largo', texto: c.pregunta }),
      crear('td', { texto: c.numero ? `Nodo ${c.numero}` : '–' }),
      crear('td', { clase: 'num', texto: ms(c.msPrimerToken) }),
      crear('td', { clase: 'num', texto: ms(c.msTotal) }),
      crear('td', { clase: 'num', texto: c.tokensPorSegundo ? numero(c.tokensPorSegundo) : '–' }),
      crear('td', { texto: RESULTADOS[c.resultado] || c.resultado }))));
  }

  async function pintarNodos() {
    try {
      const e = await api('/api/estado?desde=0&evento=0');
      $('r-nodos').replaceChildren(...(e.nodos.length ? e.nodos.map((n) => crear('tr', null,
        crear('td', { texto: `Nodo ${n.numero} (${n.id})` }),
        crear('td', { texto: (modelos.find((m) => m.id === n.modeloId) || {}).nombre || '–' }),
        crear('td', { clase: 'num', texto: `${n.activas} / ${n.paralelo}` }),
        crear('td', { clase: 'num', texto: typeof n.cargaRelativa === 'number' ? numero(n.cargaRelativa, 1) : '–' }))) : [crear('tr', null, crear('td', { colspan: '4', clase: 'sin-dato', texto: 'Ningún nodo conectado.' }))]));
    } catch { /* se reintenta en el proximo ciclo */ }
  }

  async function seguir() {
    clearTimeout(temporizador);
    try {
      const d = await api('/api/carga');
      pintarPrueba(d.prueba);
      if (d.prueba) await pintarNodos();
    } catch (e) { error(e.message); }
    if (!document.hidden) temporizador = setTimeout(seguir, enCurso ? 1000 : 4000);
  }

  $('f-carga').addEventListener('submit', async (evento) => {
    evento.preventDefault();
    error('');
    const preguntas = [...marcadas(), ...propias()];
    if (!preguntas.length) { error('Marque o escriba al menos una pregunta de prueba.'); return; }
    if (preguntas.length > MAX_PREGUNTAS) { error(`Como máximo ${MAX_PREGUNTAS} preguntas en total.`); return; }
    const cuerpo = {
      usuarios: Number($('c-usuarios').value),
      consultas: Number($('c-consultas').value),
      modelo: ($('c-modelos').querySelector('input:checked') || {}).value,
      largo: $('f-carga').querySelector('input[name="largo"]:checked').value,
      preguntas,
    };
    $('c-iniciar').disabled = true;
    try {
      const d = await api('/api/carga', { metodo: 'POST', cuerpo });
      pintarPrueba(d.prueba);
      $('s-resultado').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      seguir();
    } catch (e) {
      error(e.message);
    } finally {
      $('c-iniciar').disabled = false;
    }
  });
  $('c-detener').addEventListener('click', async () => {
    try { pintarPrueba((await api('/api/carga/detener', { metodo: 'POST' })).prueba); } catch (e) { error(e.message); }
  });
  $('c-todas').addEventListener('click', () => { $('c-preguntas').querySelectorAll('input').forEach((c) => { c.checked = true; }); pintarTotal(); });
  $('c-ninguna').addEventListener('click', () => { $('c-preguntas').querySelectorAll('input').forEach((c) => { c.checked = false; }); pintarTotal(); });
  $('f-carga').addEventListener('input', pintarTotal);
  $('f-carga').addEventListener('change', pintarTotal);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) seguir(); });

  async function iniciar() {
    try {
      await iniciarPagina();
      const d = await api('/api/carga');
      pintarPreguntas(d.preguntasPorDefecto);
      pintarModelos(d.modelos, d.prueba && d.prueba.config.modelo);
      pintarTotal();
      pintarPrueba(d.prueba);
      if (d.prueba) pintarNodos();
      if (d.prueba && d.prueba.enCurso) seguir();
      else temporizador = setTimeout(seguir, 4000);
    } catch (e) { error(e.message); }
  }
  iniciar();
})();
