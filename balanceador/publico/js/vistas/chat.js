'use strict';
/*
 * chat.js - Pagina del chat (RF-05 a RF-10). Patron de pagina: panel dividido.
 *
 *   Izquierda: conversaciones del usuario. Derecha: la conversacion abierta y el mensaje nuevo.
 *   La respuesta de Alan llega por SSE y se muestra a medida que se genera.
 *
 * La direccion dice que se ve:  #c=<id> una conversacion,  #nueva una conversacion nueva
 * (se guarda recien con el primer mensaje),  y sin nada la mas reciente. En pantallas
 * angostas se ve una cosa por vez: la lista, o la conversacion a pantalla completa.
 *
 * Despues de cualquier respuesta que no termina bien se vuelve a pedir la conversacion al
 * balanceador: lo que se muestra es siempre lo que quedo guardado.
 *
 * Documento adjunto: el usuario elige (o arrastra) un PDF, Word o texto; documentos.js saca el
 * texto en el navegador y se envia junto con el mensaje como { nombre, texto }. El balanceador
 * revisa que entre en el contexto de una consulta.
 */
(() => {
  const { $, crear, api, errorDe, ErrorApi, SIN_CONEXION, iniciarPagina, fechaCorta, leerVariable } = window.Alan;

  const ANGOSTO = window.matchMedia('(max-width: 767.98px)');
  const TITULO_NUEVA = 'Conversación nueva';
  // Errores con los que el balanceador NO guardo el mensaje: se devuelve al campo.
  const NO_GUARDADO = new Set(['mensaje_vacio', 'mensaje_largo', 'pedido_grande', 'pedido_invalido', 'en_curso', 'no_encontrada',
    'adjunto_grande', 'adjunto_vacio', 'adjunto_invalido']);
  const eliminadas = new Set(); // conversaciones que esta ventana elimino (o esta eliminando)

  const estado = {
    asistente: 'Alan',
    conversaciones: [], // resumenes, la mas reciente primero
    actual: null,       // conversacion abierta con sus mensajes (null = nueva, todavia sin guardar)
    generando: null,    // { id, control } de la respuesta que esta recibiendo esta ventana
    sondeo: null,       // temporizador mientras otra ventana genera la respuesta
    pedido: 0,          // numero de la ultima apertura, para descartar respuestas viejas
    creando: false,
    adjunto: null,      // documento elegido y todavia no enviado: { nombre, texto, paginas }
    leyendo: 0,         // numero de la lectura de documento en curso (para descartar una vieja)
    leyendoNombre: null, // nombre del archivo que se esta leyendo
    limites: { maxCaracteresAdjunto: 20000 }, // lo reemplaza lo que diga /api/sesion
  };

  const ui = {
    listaPanel: document.querySelector('.lista-panel'),
    detalle: document.querySelector('.detalle'),
    lista: $('lista'),
    crear: $('crear'),
    volver: $('volver'),
    alternarLista: $('alternar-lista'),
    pistaLista: $('pista-lista'),
    titulo: $('titulo-conversacion'),
    eliminar: $('eliminar'),
    menuOpciones: $('menu-opciones'),
    opciones: $('opciones-chat'),
    menuChat: $('menu-chat'),
    verDocumentos: $('ver-documentos'),
    dialogoDocumentos: $('dialogo-documentos'),
    documentosContenido: $('documentos-contenido'),
    buscar: $('buscar'),
    hilo: $('hilo'),
    mensajes: $('mensajes'),
    formulario: $('formulario'),
    rotulo: $('rotulo-mensaje'),
    mensaje: $('mensaje'),
    error: $('mensaje-error'),
    enviar: $('enviar'),
    detener: $('detener'),
    adjuntar: $('adjuntar'),
    modelo: $('modelo'),
    modeloNombre: $('modelo-nombre'),
    modeloLista: $('modelo-lista'),
    modeloNota: $('modelo-nota'),
    archivo: $('archivo'),
    adjunto: $('adjunto'),
    adjuntoNombre: $('adjunto-nombre'),
    adjuntoMeta: $('adjunto-meta'),
    quitarAdjunto: $('quitar-adjunto'),
    soltar: $('soltar'),
    caja: document.querySelector('.caja-mensaje'),
    pistaEnviar: $('pista-enviar'),
    anuncio: $('anuncio'),
    dialogo: $('dialogo-eliminar'),
    dialogoTitulo: $('dialogo-titulo'),
    dialogoTexto: $('dialogo-texto'),
    dialogoError: $('dialogo-error'),
    dialogoCancelar: $('dialogo-cancelar'),
    dialogoConfirmar: $('dialogo-confirmar'),
  };

  const pausa = (ms) => new Promise((resolver) => setTimeout(resolver, ms));
  const idActual = () => (estado.actual ? estado.actual.id : null);
  function anunciar(texto) { ui.anuncio.textContent = texto; }

  // ---------- Iconos ----------
  const SVG = 'http://www.w3.org/2000/svg';
  // trazos: lista de "d" de <path>. Trazo de 1,5 px, 20x20, currentColor (perfil de diseno).
  function icono(trazos, clase = '') {
    const svg = document.createElementNS(SVG, 'svg');
    for (const [k, v] of Object.entries({ class: `icono ${clase}`.trim(), width: 20, height: 20, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor',
      'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, v);
    for (const d of trazos) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); svg.append(p); }
    return svg;
  }
  const TRAZOS_COPIAR = ['M7.25 7.25h8v9h-8z', 'M12.75 7.25v-3.5h-8v9h2.5'];
  const TRAZOS_LISTO = ['M4.75 10.5l3.5 3.5 7-8'];
  const TRAZOS_DOCUMENTO = ['M5.75 2.75h5.5l3 3v11.5h-8.5z', 'M11.25 2.75v3h3'];

  const TRAZOS_DESCARGAR = ['M10 3.75v9', 'M6.25 9.25L10 13l3.75-3.75', 'M4.25 16.25h11.5'];

  const conPista = (boton, texto, clasePista = 'pista-derecha') =>
    crear('span', { clase: 'con-pista' }, boton, crear('span', { clase: `pista ${clasePista}`, 'aria-hidden': 'true', texto }));

  // Bloque de codigo: el lenguaje (si el modelo lo indico), y botones para copiarlo y para
  // guardarlo como archivo. "nombre" es el nombre de archivo que le corresponde.
  function bloqueCodigo(lenguaje, codigo, nombre) {
    const copiar = crear('button', { type: 'button', clase: 'boton boton-discreto boton-icono copiar-codigo', 'aria-label': 'Copiar código' },
      icono(TRAZOS_COPIAR, 'icono-copiar'), icono(TRAZOS_LISTO, 'icono-listo'));
    const guardar = crear('button', { type: 'button', clase: 'boton boton-discreto boton-icono descargar-codigo', 'aria-label': `Descargar ${nombre}` },
      icono(TRAZOS_DESCARGAR));
    return crear('div', { clase: 'bloque-codigo', 'data-nombre': nombre, 'data-lenguaje': lenguaje || '' },
      crear('div', { clase: 'bloque-codigo-cabecera' },
        crear('span', { clase: 'bloque-codigo-nombre', texto: nombre && !/^codigo\./.test(nombre) ? nombre : (lenguaje || 'código') }),
        crear('span', { clase: 'bloque-codigo-acciones' },
          conPista(guardar, 'Descargar archivo'),
          conPista(copiar, 'Copiar código'))),
      crear('pre', null, crear('code', { texto: codigo })));
  }

  /*
   * Documento que escribio Alan (bloque ```documento, ver archivos.js): en el chat se ve una
   * tarjeta con el titulo, no el texto. "Abrir" muestra la vista previa con los formatos para
   * descargar; el otro boton baja el Word directo. Mientras Alan escribe, dice "Redactando".
   */
  const PISTA_MENSAJE = document.getElementById('mensaje').placeholder;
  const documentoDe = new WeakMap(); // tarjeta -> { titulo, contenido }
  const contarPalabras = (texto) => (texto.match(/[\p{L}\p{N}]+/gu) || []).length;
  function tarjetaDocumento(doc, enCurso) {
    const palabras = contarPalabras(doc.contenido.replace(/^#\s+.*$/m, ''));
    const redactando = enCurso && !doc.completo;
    if (redactando) {
      return crear('p', { clase: 'mensaje-espera documento-espera' },
        crear('span', { clase: 'puntos', 'aria-hidden': 'true' }, crear('span'), crear('span'), crear('span')),
        crear('span', { texto: `${estado.asistente} está redactando «${doc.titulo}»` }),
        crear('span', { clase: 'documento-espera-cuenta', texto: palabras ? `${palabras} palabras` : '' }));
    }
    const paginas = Math.max(1, Math.round(palabras / 400));
    const meta = redactando ? `Redactando… ${palabras} palabras`
      : `Documento · ${palabras} palabras · ${paginas === 1 ? '1 página' : `unas ${paginas} páginas`}`;
    const abrir = crear('button', { type: 'button', clase: 'tarjeta-documento-abrir abrir-documento', 'aria-label': `Abrir ${doc.titulo}`, disabled: redactando || null },
      crear('span', { clase: 'tarjeta-documento-icono', 'aria-hidden': 'true' }, icono(TRAZOS_DOCUMENTO)),
      crear('span', { clase: 'tarjeta-documento-texto' },
        crear('span', { clase: 'tarjeta-documento-titulo', texto: doc.titulo }),
        crear('span', { clase: 'tarjeta-documento-meta', texto: meta })));
    const word = crear('button', { type: 'button', clase: 'boton boton-discreto boton-icono descargar-documento', 'aria-label': `Descargar ${doc.titulo} en Word`, disabled: redactando || null },
      icono(TRAZOS_DESCARGAR));
    const tarjeta = crear('div', { clase: `tarjeta-documento${redactando ? ' redactando' : ''}` },
      abrir, conPista(word, 'Descargar en Word'));
    documentoDe.set(tarjeta, doc);
    return tarjeta;
  }

  // Copia al portapapeles. navigator.clipboard solo existe con HTTPS o en localhost; por
  // Tailscale (http://100.x...) se usa el metodo viejo con un campo de texto oculto.
  async function copiarTexto(texto) {
    if (window.isSecureContext && navigator.clipboard) {
      try { await navigator.clipboard.writeText(texto); return true; } catch { /* se prueba el otro metodo */ }
    }
    const campo = crear('textarea', { 'aria-hidden': 'true', readonly: true });
    campo.value = texto;
    campo.style.position = 'fixed';
    campo.style.opacity = '0';
    document.body.append(campo);
    campo.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    campo.remove();
    return ok;
  }

  // ---------- Texto con formato ----------
  // Alan responde con Markdown simple (negrita, listas, codigo). Se arma con nodos del DOM,
  // nunca con innerHTML: el texto del modelo no puede inyectar HTML.
  // Formulas matematicas y quimicas en LaTeX: $...$ o \(...\) en la linea, $$...$$ o \[...\]
  // aparte; quimica con \ce{...} (mhchem). Un "$" de precios no cuenta (ver esFormula).
  const EN_LINEA = /(`[^`\n]+`|\$\$[^\n]+?\$\$|\\\[[^\n]+?\\\]|\\\([^\n]+?\\\)|\$[^$\n]+?\$(?!\d)|\*\*[^\n]+?\*\*|\*[^\s*][^\n*]*\*)/g;

  // Lo que hay entre dos "$" es una formula si no tiene espacios en los bordes y no empieza con un
  // numero ("$x^2$"), o si tiene simbolos de LaTeX ("$ A = \pi r^2 $") o es una sola letra
  // ("$ r $"). Asi "cuesta $5 y luego $10" sigue siendo texto.
  function esFormula(dentro) {
    const limpio = dentro.trim();
    if (!limpio) return false;
    if (/[\\^_=]/.test(limpio) || /^[A-Za-z]$/.test(limpio)) return true;
    return limpio === dentro && !/^\d/.test(dentro);
  }

  /*
   * Formula con KaTeX (publico/vendor/katex, MIT), en MathML: lo dibuja el navegador con su
   * fuente matematica y no necesita estilos en linea (la politica de contenido no los permite).
   * KaTeX arma los nodos del DOM sin innerHTML y sin comandos peligrosos (trust: false).
   * Si KaTeX no cargo, se ve el texto de la formula.
   */
  function formula(fuente, bloque) {
    const el = crear(bloque ? 'div' : 'span', { clase: bloque ? 'formula formula-bloque' : 'formula' });
    if (bloque) { el.tabIndex = 0; el.setAttribute('role', 'math'); el.setAttribute('aria-label', fuente); }
    if (window.katex) {
      try {
        window.katex.render(fuente, el, { displayMode: bloque, output: 'mathml', throwOnError: false, strict: 'ignore', trust: false });
        return el;
      } catch { /* se muestra el texto */ }
    }
    el.classList.add('formula-texto');
    el.textContent = fuente;
    return el;
  }

  function enLinea(texto, destino) {
    let ultimo = 0;
    for (const marca of texto.matchAll(EN_LINEA)) {
      if (marca.index > ultimo) destino.append(texto.slice(ultimo, marca.index));
      const trozo = marca[0];
      if (trozo.startsWith('`')) {
        destino.append(crear('code', { texto: trozo.slice(1, -1) }));
      } else if (trozo.startsWith('$$') || trozo.startsWith('\\[')) {
        destino.append(formula(trozo.slice(2, -2), true));
      } else if (trozo.startsWith('\\(')) {
        destino.append(formula(trozo.slice(2, -2).trim(), false));
      } else if (trozo.startsWith('$')) {
        if (esFormula(trozo.slice(1, -1))) destino.append(formula(trozo.slice(1, -1).trim(), false));
        else destino.append(trozo);
      } else {
        const fuerte = trozo.startsWith('**');
        const elemento = crear(fuerte ? 'strong' : 'em');
        enLinea(trozo.slice(fuerte ? 2 : 1, fuerte ? -2 : -1), elemento);
        destino.append(elemento);
      }
      ultimo = marca.index + trozo.length;
    }
    if (ultimo < texto.length) destino.append(texto.slice(ultimo));
  }

  // opciones.enCurso: Alan todavia esta escribiendo (un documento sin cerrar dice "Redactando").
  function conFormato(texto, opciones = {}) {
    const { archivos } = window.Alan;
    const fragmento = document.createDocumentFragment();
    const lineas = texto.replace(/\r/g, '').split('\n');
    if (opciones.enCurso && /^\s*`/.test(lineas[lineas.length - 1])) lineas.pop();
    let parrafo = []; // lineas del parrafo que se esta juntando
    let lista = null; // <ul> u <ol> que se esta llenando
    const cerrarParrafo = () => {
      if (parrafo.length === 0) return;
      const p = crear('p');
      parrafo.forEach((linea, i) => {
        if (i > 0) p.append(crear('br'));
        enLinea(linea, p);
      });
      fragmento.append(p);
      parrafo = [];
    };
    for (let i = 0; i < lineas.length; i++) {
      const linea = lineas[i];
      if (archivos.esDocumento(linea)) {
        cerrarParrafo();
        lista = null;
        const doc = archivos.leerDocumento(lineas, i);
        fragmento.append(tarjetaDocumento(doc, opciones.enCurso));
        i = doc.fin;
        continue;
      }
      // Formula aparte: $$ ... $$ o \[ ... \], en una linea o en varias
      const apertura = /^\s*(\$\$|\\\[)/.exec(linea);
      if (apertura) {
        const cierre = apertura[1] === '$$' ? '$$' : '\\]';
        const resto = linea.trim().slice(2);
        let fuente = null;
        let fin = i;
        if (resto.includes(cierre)) {
          if (!resto.slice(resto.indexOf(cierre) + 2).trim()) fuente = resto.slice(0, resto.indexOf(cierre));
        } else {
          const partes = [resto];
          for (fin = i + 1; fin < lineas.length && !lineas[fin].includes(cierre); fin++) partes.push(lineas[fin]);
          if (fin < lineas.length) {
            partes.push(lineas[fin].slice(0, lineas[fin].indexOf(cierre)));
            fuente = partes.join('\n');
          } else if (opciones.enCurso) {
            cerrarParrafo();
            lista = null;
            fragmento.append(crear('div', { clase: 'formula formula-bloque formula-texto', texto: partes.join('\n') }));
            break; // todavia se esta escribiendo
          }
        }
        if (fuente !== null && fuente.trim()) {
          cerrarParrafo();
          lista = null;
          fragmento.append(formula(fuente.trim(), true));
          i = fin;
          continue;
        }
      }
      if (/^\s*```/.test(linea)) {
        cerrarParrafo();
        lista = null;
        // ```python calculadora.py: lenguaje y, si Alan lo puso, el nombre del archivo
        const [, lenguaje = '', indicado = ''] = /^\s*```\s*([^\s`]*)\s*([^\s`]*)/.exec(linea) || [];
        const inicio = i;
        const codigo = [];
        for (i++; i < lineas.length && !/^\s*```/.test(lineas[i]); i++) codigo.push(lineas[i]);
        const nombre = archivos.nombreDeCodigo(lenguaje, indicado, lineas.slice(Math.max(0, inicio - 3), inicio).join('\n'), codigo[0]);
        fragmento.append(bloqueCodigo(lenguaje, codigo.join('\n'), nombre));
        continue;
      }
      const tabla = archivos.filasDeTabla(lineas, i);
      if (tabla) {
        cerrarParrafo();
        lista = null;
        const [cabecera, ...filas] = tabla.filas;
        const celda = (etiqueta, contenido) => { const c = crear(etiqueta); enLinea(contenido, c); return c; };
        fragmento.append(crear('div', { clase: 'tabla-texto', tabindex: '0', role: 'region', 'aria-label': 'Tabla' },
          crear('table', null,
            crear('thead', null, crear('tr', null, ...cabecera.map((c) => celda('th', c)))),
            crear('tbody', null, ...filas.map((f) => crear('tr', null, ...f.map((c) => celda('td', c))))))));
        i = tabla.fin;
        continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(linea)) {
        cerrarParrafo();
        lista = null;
        fragmento.append(crear('hr'));
        continue;
      }
      if (/^\s*>\s?/.test(linea)) {
        cerrarParrafo();
        lista = null;
        const nota = crear('blockquote');
        for (let primera = true; i < lineas.length && /^\s*>\s?/.test(lineas[i]); i++, primera = false) {
          if (!primera) nota.append(crear('br'));
          enLinea(lineas[i].replace(/^\s*>\s?/, ''), nota);
        }
        i--;
        fragmento.append(nota);
        continue;
      }
      if (!linea.trim()) { cerrarParrafo(); continue; } // una linea en blanco no corta la lista
      const titulo = /^(#{1,6})\s+(.*)$/.exec(linea);
      if (titulo) {
        cerrarParrafo();
        lista = null;
        const h = crear('h4', { clase: `titulo-${Math.min(titulo[1].length, 3)}` }); // el nivel se nota en la vista de hoja
        enLinea(titulo[2], h);
        fragmento.append(h);
        continue;
      }
      const item = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(linea);
      if (item) {
        cerrarParrafo();
        const tipo = item[1] ? 'ul' : 'ol';
        if (!lista || lista.localName !== tipo) {
          lista = crear(tipo, { start: tipo === 'ol' && item[2] !== '1' ? item[2] : null });
          fragmento.append(lista);
        }
        const li = crear('li');
        enLinea(item[3], li);
        lista.append(li);
        continue;
      }
      lista = null;
      parrafo.push(linea);
    }
    cerrarParrafo();
    return fragmento;
  }

  // ---------- Mensajes ----------
  // Nota al pie de una respuesta. El chat no dice que nodo respondio ni a que velocidad
  // (transparencia, RNF-04): eso se ve en los modulos de nodos y de consumo.
  // El modelo si se nota solo cuando no es el de siempre, para que el usuario sepa cual respondio.
  function metaDe(m) {
    const notas = [];
    const modelo = m.modelo && m.modelo !== modeloPorDefecto() ? modelos.find((x) => x.id === m.modelo) : null;
    if (modelo) notas.push(`Respondió ${modelo.nombre}`);
    if (m.ejemplo) notas.push('Conversación de ejemplo');
    else if (m.incompleta) notas.push('Respuesta incompleta');
    else if (m.motivoFin === 'length') notas.push('La respuesta llegó al largo máximo');
    return notas.join(' · ');
  }

  // ---------- Modelo que responde ----------
  // La lista sale de GET /api/modelos (cluster.json "modelos"), con cuantos nodos atienden cada
  // uno en este momento. La eleccion se recuerda en el navegador.
  let modelos = [{ id: 'rapido', nombre: 'Alan rápido', porDefecto: true, nodos: 1, aviso: '' }];
  const CLAVE_MODELO = 'alan-modelo';
  const modeloPorDefecto = () => (modelos.find((m) => m.porDefecto) || modelos[0]).id;
  // Selector propio: un boton con el modelo elegido y una lista (role listbox) que se abre
  // hacia arriba, con el estado de cada modelo (cuantos equipos lo atienden).
  let modeloElegido = '';
  let modeloActiva = -1; // opcion marcada con el teclado mientras la lista esta abierta
  const modeloActual = () => modeloElegido || modeloPorDefecto();
  // Sin equipos con el modelo cargado, pero uno flexible lo puede cargar: "Se prepara al pedirlo".
  const aPedido = (x) => x.nodos === 0 && x.bajoDemanda > 0;
  const disponible = (x) => x.nodos > 0 || aPedido(x);
  const equipos = (x) => (aPedido(x) ? 'Se prepara al pedirlo' : x.nodos === 0 ? 'No disponible' : x.nodos === 1 ? '1 equipo' : `${x.nodos} equipos`);
  function pintarModelos() {
    const elegido = modeloElegido || leerModelo();
    modeloElegido = modelos.some((m) => m.id === elegido) ? elegido : modeloPorDefecto();
    const m = modelos.find((x) => x.id === modeloElegido);
    ui.modeloNombre.textContent = m.nombre;
    ui.modelo.dataset.estado = disponible(m) ? 'disponible' : 'no-disponible';
    ui.modelo.setAttribute('aria-label', `Modelo que responde: ${m.nombre}${disponible(m) ? '' : ' (no disponible)'}`);
    ui.modelo.closest('.selector-modelo').hidden = modelos.length < 2;
    ui.modeloLista.replaceChildren(...modelos.map((x) => crear('li', {
      role: 'option', id: `modelo-opcion-${x.id}`, 'data-id': x.id, 'aria-selected': String(x.id === modeloElegido),
      clase: `selector-modelo-opcion${disponible(x) ? '' : ' no-disponible'}`,
    },
    crear('span', { clase: 'punto-estado', 'aria-hidden': 'true' }),
    crear('span', { clase: 'selector-modelo-texto' },
      crear('span', { clase: 'selector-modelo-titulo', texto: x.nombre }),
      crear('span', { clase: 'selector-modelo-resumen', texto: x.resumen || x.descripcion || '' })),
    crear('span', { clase: 'selector-modelo-estado', texto: equipos(x) }))));
    marcarModeloActiva();
    pintarNotaModelo();
  }
  function marcarModeloActiva() {
    const opciones = [...ui.modeloLista.children];
    opciones.forEach((o, i) => o.classList.toggle('activa', i === modeloActiva));
    const activa = opciones[modeloActiva];
    if (activa) ui.modeloLista.setAttribute('aria-activedescendant', activa.id); else ui.modeloLista.removeAttribute('aria-activedescendant');
  }
  function abrirModelos(abrir, devolverFoco = true) {
    if (abrir === !ui.modeloLista.hidden) return;
    ui.modeloLista.hidden = !abrir;
    ui.modelo.setAttribute('aria-expanded', String(abrir));
    if (abrir) {
      modeloActiva = Math.max(0, modelos.findIndex((m) => m.id === modeloElegido));
      marcarModeloActiva();
      ui.modeloLista.focus();
      cargarModelos();
    } else if (devolverFoco) ui.modelo.focus();
  }
  ui.modelo.addEventListener('click', () => abrirModelos(ui.modeloLista.hidden));
  ui.modelo.addEventListener('keydown', (evento) => {
    if (evento.key === 'ArrowUp' || evento.key === 'ArrowDown') { evento.preventDefault(); abrirModelos(true); }
  });
  ui.modeloLista.addEventListener('keydown', (evento) => {
    const n = ui.modeloLista.children.length;
    if (evento.key === 'ArrowDown' || evento.key === 'ArrowUp') {
      evento.preventDefault();
      modeloActiva = (modeloActiva + (evento.key === 'ArrowDown' ? 1 : n - 1)) % n;
      marcarModeloActiva();
    } else if (evento.key === 'Home' || evento.key === 'End') {
      evento.preventDefault();
      modeloActiva = evento.key === 'Home' ? 0 : n - 1;
      marcarModeloActiva();
    } else if (evento.key === 'Enter' || evento.key === ' ') {
      evento.preventDefault();
      const opcion = ui.modeloLista.children[modeloActiva];
      if (opcion) elegirModelo(opcion.dataset.id);
      abrirModelos(false);
    } else if (evento.key === 'Escape') {
      evento.preventDefault();
      abrirModelos(false);
    } else if (evento.key === 'Tab') {
      abrirModelos(false, false);
    }
  });
  ui.modeloLista.addEventListener('click', (evento) => {
    const opcion = evento.target.closest('[role="option"]');
    if (!opcion) return;
    elegirModelo(opcion.dataset.id);
    abrirModelos(false);
  });
  document.addEventListener('pointerdown', (evento) => {
    if (!ui.modeloLista.hidden && !evento.target.closest('.selector-modelo')) abrirModelos(false, false);
  });
  function pintarNotaModelo() {
    const m = modelos.find((x) => x.id === modeloActual());
    let nota = '';
    if (m && aPedido(m)) nota = `${m.nombre} se prepara cuando lo pide: la primera respuesta tarda unos segundos más, mientras un equipo lo carga.`;
    else if (m && m.nodos === 0) nota = `${m.nombre} no está disponible ahora: ningún equipo que lo atiende está encendido.`;
    else if (m && !m.porDefecto) nota = m.aviso;
    ui.modeloNota.textContent = nota;
    ui.modeloNota.hidden = !nota;
    ui.modeloNota.classList.toggle('no-disponible', Boolean(m && !disponible(m)));
  }
  // Texto mientras se espera el primer token. Si el modelo se carga al pedirlo, se avisa que tarda.
  function esperaDe(id) {
    const m = modelos.find((x) => x.id === id);
    return m && aPedido(m)
      ? `Preparando ${m.nombre}: un equipo lo está cargando, tarda unos segundos…`
      : `${estado.asistente} está preparando la respuesta…`;
  }
  function leerModelo() { try { return localStorage.getItem(CLAVE_MODELO) || ''; } catch { return ''; } }
  function elegirModelo(id) {
    if (!modelos.some((m) => m.id === id)) return;
    modeloElegido = id;
    try { localStorage.setItem(CLAVE_MODELO, id); } catch { /* sin almacenamiento: dura hasta recargar */ }
    pintarModelos();
  }
  async function cargarModelos() {
    try {
      modelos = (await api('/api/modelos')).modelos;
      pintarModelos();
    } catch { /* se queda con la lista anterior; el balanceador valida igual */ }
  }
  ui.modelo.addEventListener('focus', cargarModelos);
  // Al abrir una conversacion, el selector vuelve al modelo que respondio la ultima vez.
  function modeloDeConversacion(c) {
    const ultima = [...c.mensajes].reverse().find((m) => m.rol === 'asistente' && m.modelo);
    if (ultima) elegirModelo(ultima.modelo);
  }

  function mensajeUsuario(m) {
    const raiz = crear('article', { clase: 'mensaje mensaje-usuario' }, crear('h3', { clase: 'solo-lectores', texto: 'Usted' }));
    if (m.adjunto) raiz.append(crear('span', { clase: 'mensaje-adjunto' }, icono(TRAZOS_DOCUMENTO), crear('span', { texto: m.adjunto.nombre })));
    if (m.texto) raiz.append(crear('p', { texto: m.texto }));
    return raiz;
  }

  // Respuesta de Alan. Abajo, la nota y el boton para guardarla como documento (se ve cuando
  // la respuesta termino y tiene texto).
  const textoDe = new WeakMap(); // respuesta de Alan (article) -> su texto en Markdown
  const conDocumento = (texto) => (texto || '').split('\n').some((l) => window.Alan.archivos.esDocumento(l));
  function mensajeAlan(m) {
    const texto = crear('div', { clase: 'prosa' }, conFormato(m.texto || ''));
    const meta = crear('p', { clase: 'mensaje-meta', texto: metaDe(m) });
    meta.hidden = !meta.textContent;
    const guardar = crear('button', { type: 'button', clase: 'boton boton-discreto boton-icono descargar-respuesta', 'aria-label': 'Descargar respuesta como documento' },
      icono(TRAZOS_DESCARGAR));
    const acciones = crear('div', { clase: 'mensaje-acciones' }, conPista(guardar, 'Descargar como documento', ''), meta);
    guardar.hidden = !(m.texto || '').trim() || conDocumento(m.texto);
    acciones.hidden = guardar.hidden && meta.hidden;
    const raiz = crear('article', { clase: 'mensaje mensaje-alan' },
      crear('h3', { clase: 'mensaje-autor', texto: estado.asistente }), texto, acciones);
    textoDe.set(raiz, m.texto || '');
    return { raiz, texto, meta, acciones, guardar };
  }

  function aviso(texto, etiqueta, accion) {
    const caja = crear('div', { clase: 'aviso' }, crear('p', { texto }));
    if (etiqueta) {
      const boton = crear('button', { type: 'button', clase: 'boton boton-secundario', texto: etiqueta });
      boton.addEventListener('click', accion);
      caja.append(boton);
    }
    return caja;
  }

  let hiloPintado = null;    // conversacion que muestra el hilo (su id, o 'nueva')
  let filasPintadas = null;  // ids de las conversaciones ya listadas; null hasta la primera vez
  const cercaDelFinal = () => ui.hilo.scrollHeight - ui.hilo.scrollTop - ui.hilo.clientHeight < 80;
  function alFinal() { ui.hilo.scrollTop = ui.hilo.scrollHeight; }

  // Dibuja la conversacion abierta y, debajo, lo que haya pendiente: una respuesta que
  // falta, una que quedo por la mitad, o una que se esta generando en otra ventana.
  function pintarHilo(mensajeError) {
    detenerSondeo();
    const c = estado.actual;
    ui.titulo.textContent = c ? c.titulo : TITULO_NUEVA;
    ui.menuOpciones.hidden = !c;
    ui.mensajes.replaceChildren();
    // Al pasar a otra conversacion el hilo aparece; al redibujar la misma, no.
    const clave = c ? c.id : 'nueva';
    if (clave !== hiloPintado) {
      hiloPintado = clave;
      ui.mensajes.classList.remove('cambia');
      void ui.mensajes.offsetWidth; // reinicia la animacion
      ui.mensajes.classList.add('cambia');
    }
    if (!c || c.mensajes.length === 0) {
      ui.mensajes.append(crear('div', { clase: 'vacio' },
        crear('h3', { texto: !c && estado.conversaciones.length === 0 ? 'Todavía no hay conversaciones' : TITULO_NUEVA }),
        crear('p', { texto: `Escriba su consulta en el campo de abajo para conversar con ${estado.asistente}.` })));
    }
    if (c) {
      for (const m of c.mensajes) ui.mensajes.append(m.rol === 'usuario' ? mensajeUsuario(m) : mensajeAlan(m).raiz);
      const ultimo = c.mensajes[c.mensajes.length - 1];
      const reintentar = () => generar({ reintentar: true });
      if (c.enCurso) {
        ui.mensajes.append(aviso(`${estado.asistente} está respondiendo esta conversación. La respuesta aparece aquí al terminar.`));
        sondear(c.id);
      } else if (estado.generando && estado.generando.id === c.id) {
        // La respuesta en curso la dibuja generar().
      } else if (ultimo && ultimo.rol === 'usuario') {
        ui.mensajes.append(aviso(mensajeError || 'Este mensaje todavía no tiene respuesta.', 'Reintentar respuesta', reintentar));
      } else if (ultimo && ultimo.incompleta) {
        const motivo = ultimo.motivo === 'detenida'
          ? 'La respuesta se detuvo antes de terminar.'
          : 'La respuesta se cortó porque el nodo dejó de responder.';
        ui.mensajes.append(aviso(mensajeError || motivo, 'Generar de nuevo', reintentar));
      }
    }
    actualizarRedactor();
    alFinal();
  }

  // Otra ventana esta generando la respuesta: se consulta hasta que termine.
  function sondear(id) {
    detenerSondeo();
    estado.sondeo = setTimeout(async () => {
      estado.sondeo = null;
      if (idActual() !== id) return;
      try {
        const c = await api(`/api/conversaciones/${id}`);
        if (idActual() !== id) return;
        if (c.enCurso) { sondear(id); return; }
        estado.actual = c;
        anotarEnLista(c);
        pintarHilo();
      } catch (e) {
        if (e.codigo === 'no_encontrada') { quitarDeLista(id); irA(null, true); } else if (idActual() === id) sondear(id);
      }
    }, 1500);
  }

  function detenerSondeo() {
    clearTimeout(estado.sondeo);
    estado.sondeo = null;
  }

  // Vuelve a pedir la conversacion y la dibuja. "mensajeError" explica por que falta la respuesta.
  async function refrescar(id, mensajeError) {
    if (idActual() !== id) return;
    try {
      const c = await api(`/api/conversaciones/${id}`);
      if (idActual() !== id) return;
      estado.actual = c;
      anotarEnLista(c);
      pintarHilo(mensajeError);
    } catch (e) {
      if (idActual() !== id) return;
      if (e.codigo === 'no_encontrada') { quitarDeLista(id); irA(null, true); return; }
      pintarHilo(mensajeError || e.message); // sin conexion: queda lo que hay en pantalla
    }
  }

  // ---------- Redactor ----------
  function errorRedactor(texto) {
    ui.error.textContent = texto;
    ui.error.hidden = false;
    ui.caja.classList.add('con-error');
  }

  function quitarErrorRedactor() {
    ui.error.hidden = true;
    ui.caja.classList.remove('con-error');
  }

  function ajustarAltura() {
    ui.mensaje.style.height = 'auto';
    ui.mensaje.style.height = `${Math.min(ui.mensaje.scrollHeight + 2, 200)}px`;
  }

  function actualizarRedactor() {
    const aqui = Boolean(estado.generando) && estado.generando.id === idActual();
    ui.enviar.hidden = aqui;
    ui.detener.hidden = !aqui;
    ui.pistaEnviar.replaceChildren(...(aqui ? ['Detener respuesta'] : ['Enviar mensaje ', crear('kbd', { texto: 'Enter' })]));
  }

  // El borrador de cada conversacion sobrevive a cambiar de conversacion y a recargar.
  const claveBorrador = () => `alan-borrador:${idActual() || 'nueva'}`;
  function guardarBorrador() {
    try {
      if (ui.mensaje.value) sessionStorage.setItem(claveBorrador(), ui.mensaje.value);
      else sessionStorage.removeItem(claveBorrador());
    } catch { /* sin almacenamiento: no hay borrador, nada mas */ }
  }
  function restaurarBorrador() {
    let texto = '';
    try { texto = sessionStorage.getItem(claveBorrador()) || ''; } catch { /* idem */ }
    ui.mensaje.value = texto;
    ajustarAltura();
    quitarErrorRedactor();
  }

  // ---------- Documento adjunto ----------
  const miles = (n) => n.toLocaleString('es');

  function pintarAdjunto() {
    const a = estado.adjunto;
    ui.adjunto.hidden = !a && !estado.leyendoNombre;
    ui.adjunto.classList.toggle('leyendo', Boolean(estado.leyendoNombre));
    if (estado.leyendoNombre) {
      ui.adjuntoNombre.textContent = estado.leyendoNombre;
      ui.adjuntoMeta.textContent = 'Leyendo el documento…';
      return;
    }
    if (!a) return;
    ui.adjuntoNombre.textContent = a.nombre;
    const partes = [];
    if (a.paginas) partes.push(a.paginas === 1 ? '1 página' : `${miles(a.paginas)} páginas`);
    partes.push(`${miles(a.texto.length)} caracteres`);
    ui.adjuntoMeta.textContent = partes.join(' · ');
  }

  function quitarAdjunto() {
    estado.leyendo++; // deja sin efecto una lectura que siga en curso
    ui.mensaje.placeholder = PISTA_MENSAJE; // la de "Editar con Alan" dura lo que dura el adjunto
    estado.adjunto = null;
    estado.leyendoNombre = null;
    pintarAdjunto();
  }

  async function elegirArchivo(archivo) {
    if (!archivo) return;
    quitarErrorRedactor();
    const lectura = ++estado.leyendo;
    estado.adjunto = null;
    estado.leyendoNombre = archivo.name;
    pintarAdjunto();
    let documento;
    try {
      documento = await window.Alan.leerDocumento(archivo);
    } catch (e) {
      if (lectura !== estado.leyendo) return;
      estado.leyendoNombre = null;
      pintarAdjunto();
      errorRedactor(e.message || 'No se pudo leer el documento. Pruebe con otro archivo.');
      return;
    }
    if (lectura !== estado.leyendo) return;
    estado.leyendoNombre = null;
    const limite = estado.limites.maxCaracteresAdjunto;
    if (documento.texto.length > limite) {
      pintarAdjunto();
      errorRedactor(`«${documento.nombre}» tiene ${miles(documento.texto.length)} caracteres y ${estado.asistente} puede leer hasta ${miles(limite)} (unas 9 páginas). Adjunte una parte más corta.`);
      return;
    }
    estado.adjunto = documento;
    pintarAdjunto();
    anunciar(`Documento adjunto: ${documento.nombre}.`);
    ui.mensaje.focus();
  }

  // ---------- Respuesta de Alan ----------
  // Lee la respuesta por SSE. Devuelve { fin } si termino bien o { corte } si el balanceador
  // aviso que el nodo fallo a mitad. Sin ninguno de los dos, se perdio la conexion.
  async function recibir(id, cuerpo, senal, alEvento) {
    const respuesta = await fetch(`/api/conversaciones/${id}/mensajes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
      signal: senal,
    });
    if (!respuesta.ok) throw await errorDe(respuesta);
    const lector = respuesta.body.getReader();
    const decodificador = new TextDecoder();
    const resultado = {};
    let pendiente = '';
    for (;;) {
      const { done, value } = await lector.read();
      if (done) return resultado;
      pendiente += decodificador.decode(value, { stream: true });
      let limite;
      while ((limite = pendiente.indexOf('\n\n')) >= 0) {
        const linea = pendiente.slice(0, limite);
        pendiente = pendiente.slice(limite + 2);
        if (!linea.startsWith('data: ')) continue;
        const evento = JSON.parse(linea.slice(6));
        if (evento.tipo === 'fin') resultado.fin = evento;
        else if (evento.tipo === 'error') resultado.corte = evento;
        else alEvento(evento);
      }
    }
  }

  // Envia un mensaje ({ texto }) o pide de nuevo la respuesta que falta ({ reintentar: true }).
  async function generar(cuerpo) {
    const conversacion = estado.actual;
    if (!conversacion) return;
    if (estado.generando) {
      errorRedactor(`${estado.asistente} está respondiendo en otra conversación. Espere a que termine y reintente.`);
      return;
    }
    const id = conversacion.id;
    cuerpo = { ...cuerpo, modelo: modeloActual() };
    const control = new AbortController();
    estado.generando = { id, control };
    conversacion.enCurso = false;

    if (cuerpo.reintentar) {
      const ultimo = conversacion.mensajes[conversacion.mensajes.length - 1];
      if (ultimo && ultimo.rol === 'asistente' && ultimo.incompleta) conversacion.mensajes.pop();
    } else {
      const enviado = { rol: 'usuario', texto: cuerpo.texto, fecha: new Date().toISOString() };
      if (cuerpo.adjunto) enviado.adjunto = { nombre: cuerpo.adjunto.nombre, caracteres: cuerpo.adjunto.texto.length };
      conversacion.mensajes.push(enviado);
      contarEnLista(conversacion); // la lista ya cuenta el mensaje enviado, sin esperar la respuesta
    }
    hiloPintado = id; // es la misma conversacion (aunque recien se haya creado): el hilo no vuelve a aparecer entero
    pintarHilo();
    // Lo nuevo entra con movimiento: el mensaje recien enviado y la respuesta que empieza.
    if (!cuerpo.reintentar) {
      const enviado = [...ui.mensajes.querySelectorAll('.mensaje-usuario')].pop();
      if (enviado) enviado.classList.add('entra');
    }
    const vista = mensajeAlan({ texto: '' });
    vista.raiz.classList.add('entra', 'escribiendo');
    vista.texto.append(crear('p', { clase: 'mensaje-espera' },
      crear('span', { clase: 'puntos', 'aria-hidden': 'true' }, crear('span'), crear('span'), crear('span')),
      crear('span', { texto: esperaDe(cuerpo.modelo) })));
    ui.mensajes.append(vista.raiz);
    alFinal();
    anunciar(`${estado.asistente} está preparando la respuesta.`);

    // El texto se redibuja a lo sumo una vez por cuadro, aunque lleguen muchos tokens juntos.
    let texto = '';
    let cuadro = 0;
    let enCurso = true;
    const pintar = () => {
      cuadro = 0;
      if (!vista.raiz.isConnected) return;
      const pegado = cercaDelFinal();
      vista.texto.replaceChildren(conFormato(texto, { enCurso }));
      if (pegado) alFinal();
    };
    const alEvento = (evento) => {
      if (evento.tipo !== 'texto') return;
      texto += evento.texto;
      if (!cuadro) cuadro = requestAnimationFrame(pintar);
    };

    let resultado;
    try { resultado = await recibir(id, cuerpo, control.signal, alEvento); } catch (e) { resultado = { fallo: e }; }
    cancelAnimationFrame(cuadro);
    enCurso = false;
    estado.generando = null;
    cargarModelos(); // la disponibilidad puede haber cambiado (por ejemplo, si no habia nodos de ese modelo)
    vista.raiz.classList.remove('escribiendo');
    actualizarRedactor();
    if (eliminadas.has(id)) return; // la conversacion se elimino mientras Alan respondia

    const { fin, corte, fallo } = resultado;
    if (fin) {
      const mensaje = { ...fin, rol: 'asistente', texto };
      conversacion.mensajes.push(mensaje);
      if (fin.titulo) conversacion.titulo = fin.titulo;
      conversacion.actualizada = fin.fecha || new Date().toISOString();
      anotarEnLista(conversacion);
      if (estado.actual === conversacion && vista.raiz.isConnected) {
        pintar();
        vista.meta.textContent = metaDe(mensaje);
        vista.meta.hidden = !vista.meta.textContent;
        textoDe.set(vista.raiz, texto);
        vista.guardar.hidden = !texto.trim() || conDocumento(texto);
        vista.acciones.hidden = vista.guardar.hidden && vista.meta.hidden;
        ui.titulo.textContent = conversacion.titulo;
      } else {
        await refrescar(id);
      }
      anunciar('Respuesta completa.');
    } else if (fallo && fallo.name === 'AbortError') {
      await pausa(250); // el balanceador guarda lo que alcanzo a llegar
      await refrescar(id);
      anunciar('Respuesta detenida.');
    } else if (fallo instanceof ErrorApi && NO_GUARDADO.has(fallo.codigo)) {
      await refrescar(id);
      if (idActual() === id) {
        if (cuerpo.texto) {
          ui.mensaje.value = cuerpo.texto;
          ajustarAltura();
          guardarBorrador();
        }
        if (cuerpo.adjunto && !estado.adjunto && !estado.leyendoNombre) {
          estado.adjunto = cuerpo.adjunto;
          pintarAdjunto();
        }
      }
      errorRedactor(fallo.message);
    } else {
      let motivo = 'Se perdió la conexión con el balanceador antes de terminar la respuesta.';
      if (corte) motivo = corte.mensaje;
      else if (fallo) motivo = fallo instanceof ErrorApi ? fallo.message : SIN_CONEXION;
      await refrescar(id, motivo);
      anunciar('No se pudo completar la respuesta.');
    }
  }

  // ---------- Lista de conversaciones ----------
  const cuantos = (n) => (n === 0 ? 'Sin mensajes' : n === 1 ? '1 mensaje' : `${n} mensajes`);
  const metaDeFila = (resumen) => `${fechaCorta(resumen.actualizada)} · ${cuantos(resumen.mensajes)}`;

  /*
   * Buscador: con 2 letras o mas pregunta al balanceador (titulos y texto de los mensajes) y la
   * lista muestra solo las que coinciden, con un trozo del mensaje encontrado.
   */
  let busqueda = null; // { q, fragmentos: Map(id -> fragmento) } o null
  let pedidoBusqueda = 0;
  let esperaBusqueda = 0;
  ui.buscar.addEventListener('input', () => {
    clearTimeout(esperaBusqueda);
    esperaBusqueda = setTimeout(buscarConversaciones, 250);
  });
  ui.buscar.addEventListener('keydown', (evento) => {
    if (evento.key === 'Escape' && ui.buscar.value) { evento.preventDefault(); limpiarBusqueda(); }
  });
  function limpiarBusqueda() {
    ui.buscar.value = '';
    busqueda = null;
    pintarLista();
    ui.buscar.focus();
  }
  async function buscarConversaciones() {
    const q = ui.buscar.value.trim();
    const numero = ++pedidoBusqueda;
    if (q.length < 2) {
      if (busqueda) { busqueda = null; pintarLista(); }
      return;
    }
    try {
      const { resultados } = await api(`/api/conversaciones/buscar?q=${encodeURIComponent(q)}`);
      if (numero !== pedidoBusqueda) return; // llego tarde: ya se escribio otra cosa
      busqueda = { q, fragmentos: new Map(resultados.map((r) => [r.id, r.fragmento])) };
      pintarLista();
      anunciar(resultados.length === 0 ? 'Ninguna conversación coincide.' : resultados.length === 1 ? '1 conversación coincide.' : `${resultados.length} conversaciones coinciden.`);
    } catch { /* sin conexion: la lista queda como estaba */ }
  }

  function pintarLista() {
    const enfocada = document.activeElement && document.activeElement.classList.contains('fila')
      ? document.activeElement.dataset.id : null;
    ui.lista.removeAttribute('aria-busy');
    ui.lista.replaceChildren();
    if (estado.conversaciones.length === 0) {
      ui.lista.append(crear('li', { clase: 'lista-vacia' },
        crear('h2', { texto: 'Todavía no hay conversaciones' }),
        crear('p', { texto: `Envíe su primer mensaje para empezar a conversar con ${estado.asistente}.` })));
      return;
    }
    const visibles = busqueda ? estado.conversaciones.filter((c) => busqueda.fragmentos.has(c.id)) : estado.conversaciones;
    if (busqueda && visibles.length === 0) {
      const limpiar = crear('button', { type: 'button', clase: 'boton boton-secundario', texto: 'Limpiar búsqueda' });
      limpiar.addEventListener('click', limpiarBusqueda);
      ui.lista.append(crear('li', { clase: 'lista-vacia' },
        crear('h2', { texto: `Nada coincide con «${busqueda.q}»` }),
        crear('p', { texto: 'Pruebe con otra palabra. Se busca en los títulos y en el texto de los mensajes.' }), limpiar));
      return;
    }
    // Una sola fila entra en el orden del tabulador; entre filas se pasa con las flechas.
    const actual = idActual();
    const conTab = visibles.some((c) => c.id === actual) ? actual : visibles[0].id;
    // La primera vez las filas aparecen una tras otra; despues solo se anima la que es nueva.
    const inicial = filasPintadas === null;
    ui.lista.classList.toggle('lista-inicial', inicial);
    visibles.forEach((c, i) => {
      const fila = crear('button', {
        type: 'button', clase: 'fila', 'data-id': c.id,
        'aria-current': c.id === actual ? 'true' : null, tabindex: c.id === conTab ? '0' : '-1',
      },
      crear('span', { clase: 'fila-titulo', texto: c.titulo }),
      crear('span', { clase: 'fila-meta', texto: metaDeFila(c) }),
      busqueda && busqueda.fragmentos.get(c.id) ? crear('span', { clase: 'fila-fragmento', texto: busqueda.fragmentos.get(c.id) }) : null);
      if (inicial) fila.style.setProperty('--i', String(i));
      else if (!filasPintadas.has(c.id)) fila.classList.add('entra');
      ui.lista.append(crear('li', null, fila));
      if (c.id === enfocada) fila.focus();
    });
    filasPintadas = new Set(estado.conversaciones.map((c) => c.id));
  }

  // Agrega o actualiza el resumen de una conversacion y la lleva a su lugar en la lista.
  function anotarEnLista(c) {
    const resumen = { id: c.id, titulo: c.titulo, creada: c.creada, actualizada: c.actualizada, mensajes: c.mensajes.length };
    estado.conversaciones = [resumen, ...estado.conversaciones.filter((x) => x.id !== c.id)]
      .sort((a, b) => (a.actualizada < b.actualizada ? 1 : -1));
    pintarLista();
  }

  // Pone al dia la cuenta de mensajes de una fila sin redibujar la lista (asi no se corta
  // la animacion de la fila que acaba de entrar).
  function contarEnLista(c) {
    const resumen = estado.conversaciones.find((x) => x.id === c.id);
    if (!resumen) return;
    resumen.mensajes = c.mensajes.length;
    const meta = ui.lista.querySelector(`.fila[data-id="${c.id}"] .fila-meta`);
    if (meta) meta.textContent = metaDeFila(resumen);
  }

  function quitarDeLista(id) {
    estado.conversaciones = estado.conversaciones.filter((c) => c.id !== id);
    if (idActual() === id) estado.actual = null;
    try { sessionStorage.removeItem(`alan-borrador:${id}`); } catch { /* sin almacenamiento */ }
    pintarLista();
  }

  // ---------- Navegacion ----------
  function idDeLaDireccion() {
    const partes = /^#c=([a-f0-9]{16})$/.exec(location.hash);
    return partes ? partes[1] : null;
  }

  // destino: id de una conversacion, 'nueva', o null (la mas reciente, o la lista si es angosto)
  function irA(destino, reemplazar) {
    const direccion = destino === 'nueva' ? '#nueva' : destino ? `#c=${destino}` : location.pathname;
    if (reemplazar) history.replaceState(history.state, '', direccion);
    else history.pushState({ desdeLista: true }, '', direccion);
    sincronizar();
  }

  function verDetalle() {
    document.body.dataset.vista = 'detalle';
    if (ANGOSTO.matches && !ui.detalle.contains(document.activeElement)) ui.titulo.focus({ preventScroll: true });
  }

  function verLista() {
    document.body.dataset.vista = 'lista';
    if (ui.detalle.contains(document.activeElement)) (ui.lista.querySelector('.fila[tabindex="0"]') || ui.crear).focus();
  }

  function abrirNueva() {
    estado.pedido++;
    estado.actual = null;
    pintarLista();
    pintarHilo();
    restaurarBorrador();
    quitarAdjunto();
  }

  async function abrir(id) {
    const pedido = ++estado.pedido; // deja sin efecto cualquier apertura anterior que siga en camino
    if (idActual() === id) return;
    detenerSondeo();
    try {
      const c = await api(`/api/conversaciones/${id}`);
      if (pedido !== estado.pedido) return;
      estado.actual = c;
      modeloDeConversacion(c);
      pintarLista();
      pintarHilo();
      restaurarBorrador();
      quitarAdjunto();
    } catch (e) {
      if (pedido !== estado.pedido) return;
      if (e.codigo === 'no_encontrada') { quitarDeLista(id); irA(null, true); return; }
      estado.actual = null;
      ui.titulo.textContent = 'No se pudo abrir la conversación';
      ui.menuOpciones.hidden = true;
      ui.mensajes.replaceChildren(aviso(e.message, 'Reintentar apertura', () => abrir(id)));
    }
  }

  // Muestra lo que dice la direccion.
  function sincronizar() {
    const id = idDeLaDireccion();
    if (id) { verDetalle(); abrir(id); return; }
    if (location.hash === '#nueva') { verDetalle(); abrirNueva(); return; }
    if (ANGOSTO.matches) { verLista(); return; }
    verDetalle();
    if (estado.conversaciones.length === 0) { abrirNueva(); return; }
    history.replaceState(history.state, '', `#c=${estado.conversaciones[0].id}`);
    abrir(estado.conversaciones[0].id);
  }

  // ---------- Eliminar (con confirmacion) ----------
  function pedirEliminar() {
    const c = estado.actual;
    if (!c) return;
    const n = c.mensajes.length;
    const respondiendo = estado.generando && estado.generando.id === c.id;
    const alcance = respondiendo ? 'Se detiene la respuesta en curso y se eliminan sus mensajes.'
      : n === 0 ? 'La conversación está vacía.'
        : n === 1 ? 'Se elimina su único mensaje.' : `Se eliminan sus ${n} mensajes.`;
    ui.dialogoTitulo.textContent = `¿Eliminar la conversación «${c.titulo}»?`;
    ui.dialogoTexto.textContent = `${alcance} Esta acción no se puede deshacer.`;
    ui.dialogoError.hidden = true;
    ui.dialogo.dataset.id = c.id;
    ui.dialogo.showModal();
    ui.dialogoCancelar.focus();
  }

  async function confirmarEliminar() {
    const id = ui.dialogo.dataset.id;
    ui.dialogoConfirmar.setAttribute('aria-busy', 'true');
    ui.dialogoConfirmar.disabled = true;
    let fallo = null;
    eliminadas.add(id); // si Alan esta respondiendo ahi, esa respuesta se corta y no hay nada que volver a pedir
    try {
      await api(`/api/conversaciones/${id}`, { metodo: 'DELETE' });
    } catch (e) {
      if (e.codigo !== 'no_encontrada') fallo = e; // si ya no existia, el resultado es el mismo
    }
    ui.dialogoConfirmar.removeAttribute('aria-busy');
    ui.dialogoConfirmar.disabled = false;
    if (fallo) {
      eliminadas.delete(id);
      if (idActual() === id && !estado.generando) refrescar(id);
      ui.dialogoError.textContent = fallo.message;
      ui.dialogoError.hidden = false;
      return;
    }
    if (ui.dialogo.open) ui.dialogo.close();
    quitarDeLista(id);
    anunciar('Conversación eliminada.');
    irA(null, true);
    (ANGOSTO.matches ? ui.crear : ui.mensaje).focus();
  }

  // ---------- Eventos ----------
  ui.formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const texto = ui.mensaje.value.trim();
    if (estado.generando) {
      errorRedactor(estado.generando.id === idActual()
        ? `${estado.asistente} todavía está respondiendo. Espere a que termine o detenga la respuesta.`
        : `${estado.asistente} está respondiendo en otra conversación. Espere a que termine para enviar otro mensaje.`);
      return;
    }
    if (estado.leyendoNombre) {
      errorRedactor('Espere a que termine de leerse el documento.');
      return;
    }
    if (!texto && !estado.adjunto) {
      errorRedactor('Escriba un mensaje antes de enviarlo.');
      ui.mensaje.focus();
      return;
    }
    if (estado.creando) return;
    if (!estado.actual) {
      // Conversacion nueva: se crea recien ahora, con el primer mensaje.
      estado.creando = true;
      try {
        const c = await api('/api/conversaciones', { metodo: 'POST' });
        try { sessionStorage.removeItem(claveBorrador()); } catch { /* sin almacenamiento */ }
        estado.pedido++;
        estado.actual = c;
        history.replaceState(history.state, '', `#c=${c.id}`);
        anotarEnLista(c);
      } catch (e) {
        errorRedactor(e.message);
        return;
      } finally {
        estado.creando = false;
      }
    }
    const cuerpo = { texto };
    if (estado.adjunto) cuerpo.adjunto = estado.adjunto;
    ui.mensaje.value = '';
    ajustarAltura();
    guardarBorrador();
    quitarErrorRedactor();
    quitarAdjunto();
    generar(cuerpo);
  });

  ui.mensajes.addEventListener('click', async (evento) => {
    const boton = evento.target.closest('.copiar-codigo');
    if (!boton) return;
    const codigo = boton.closest('.bloque-codigo').querySelector('pre code').textContent;
    const ok = await copiarTexto(codigo);
    const pista = boton.parentElement.querySelector('.pista');
    boton.classList.toggle('copiado', ok);
    if (pista) pista.textContent = ok ? 'Copiado' : 'No se pudo copiar';
    anunciar(ok ? 'Código copiado.' : 'No se pudo copiar el código. Selecciónelo y cópielo a mano.');
    setTimeout(() => {
      boton.classList.remove('copiado');
      if (pista) pista.textContent = 'Copiar código';
    }, 2000);
  });

  // ---------- Archivos: vista previa y descarga (js/archivos.js) ----------
  // Dos casos: un bloque de codigo (se guarda tal cual, con su extension) o una respuesta
  // entera (Word, PDF, Markdown o texto). Antes de descargar se ve como va a quedar.
  const archivo = {
    dialogo: $('dialogo-archivo'),
    titulo: $('archivo-titulo'),
    nombre: $('archivo-nombre'),
    ext: $('archivo-ext'),
    formatos: $('archivo-formatos'),
    vista: $('archivo-vista'),
    nota: $('archivo-nota'),
    error: $('archivo-error'),
    cancelar: $('archivo-cancelar'),
    descargar: $('archivo-descargar'),
    impresion: $('impresion'),
    actual: null, // { tipo: 'codigo', contenido, lenguaje }, { tipo: 'documento', contenido, titulo } o { tipo: 'respuesta', contenido }
    origen: null, // boton que abrio el dialogo, para devolverle el foco
  };
  const EXT_FORMATO = { docx: '.docx', pdf: '.pdf', md: '.md', txt: '.txt' };
  const formatoElegido = () => archivo.formatos.querySelector('input:checked').value;
  // Plantilla de Word y PDF (clasica, moderna, sencilla): se recuerda en el navegador
  archivo.plantillas = $('archivo-plantillas');
  const CLAVE_PLANTILLA = 'alan-plantilla';
  const plantillaElegida = () => archivo.plantillas.querySelector('input:checked').value;
  try {
    const guardada = localStorage.getItem(CLAVE_PLANTILLA);
    const opcion = guardada && archivo.plantillas.querySelector(`input[value="${guardada}"]`);
    if (opcion) opcion.checked = true;
  } catch { /* sin almacenamiento */ }
  archivo.plantillas.addEventListener('change', () => {
    try { localStorage.setItem(CLAVE_PLANTILLA, plantillaElegida()); } catch { /* sin almacenamiento */ }
    pintarVistaPrevia();
  });
  // El documento como hoja (vista previa e impresion): con la plantilla y la fecha bajo el titulo
  function hoja(contenido, plantilla) {
    const prosa = crear('div', { clase: `prosa hoja plantilla-${plantilla}` }, conFormato(contenido));
    prosa.querySelectorAll('.bloque-codigo-acciones').forEach((b) => b.remove());
    const titulo = prosa.firstElementChild;
    if (titulo && titulo.matches('.titulo-1')) titulo.after(crear('p', { clase: 'hoja-fecha', texto: window.Alan.archivos.fechaLarga() }));
    return prosa;
  }

  function pintarVistaPrevia() {
    const a = archivo.actual;
    if (!a) return;
    archivo.vista.classList.remove('archivo-vista-hoja');
    if (a.tipo === 'codigo') {
      archivo.vista.replaceChildren(crear('pre', null, crear('code', { texto: a.contenido })));
      archivo.nota.hidden = true;
      archivo.plantillas.hidden = true;
      return;
    }
    const formato = formatoElegido();
    archivo.ext.textContent = EXT_FORMATO[formato];
    archivo.descargar.textContent = formato === 'pdf' ? 'Imprimir o guardar PDF' : 'Descargar archivo';
    archivo.plantillas.hidden = !(formato === 'docx' || formato === 'pdf');
    if (formato === 'docx' || formato === 'pdf') {
      archivo.vista.classList.add('archivo-vista-hoja');
      archivo.vista.replaceChildren(hoja(a.contenido, plantillaElegida()));
    } else {
      const texto = formato === 'txt' ? window.Alan.archivos.textoPlano(a.contenido) : a.contenido;
      archivo.vista.replaceChildren(crear('pre', null, crear('code', { texto })));
    }
    archivo.nota.textContent = formato === 'pdf'
      ? 'Se abre la impresión del navegador: elija «Guardar como PDF» como impresora.' : '';
    archivo.nota.hidden = !archivo.nota.textContent;
  }

  function abrirArchivo(datos, origen) {
    const { archivos } = window.Alan;
    archivo.actual = datos;
    archivo.origen = origen;
    archivo.error.hidden = true;
    archivo.nombre.removeAttribute('aria-invalid');
    const esCodigo = datos.tipo === 'codigo';
    archivo.titulo.textContent = esCodigo ? 'Descargar código' : datos.tipo === 'documento' ? datos.titulo : 'Descargar respuesta';
    if (datos.tipo === 'respuesta') datos.contenido = archivos.expandirDocumentos(datos.contenido);
    archivo.formatos.hidden = esCodigo;
    archivo.ext.hidden = esCodigo;
    archivo.descargar.textContent = 'Descargar archivo';
    archivo.nombre.value = esCodigo ? datos.nombre
      : datos.tipo === 'documento' ? archivos.limpiarNombre(datos.titulo, 'Documento')
        : archivos.nombreDeRespuesta(datos.contenido, estado.actual && estado.actual.titulo);
    archivo.vista.scrollTop = 0;
    pintarVistaPrevia();
    archivo.dialogo.showModal();
    archivo.nombre.focus();
    // En el codigo se selecciona el nombre sin la extension, para escribir uno nuevo encima
    const punto = archivo.nombre.value.lastIndexOf('.');
    archivo.nombre.setSelectionRange(0, esCodigo && punto > 0 ? punto : archivo.nombre.value.length);
  }

  function cerrarArchivo() {
    if (archivo.dialogo.open) archivo.dialogo.close();
  }

  // PDF: se imprime solo el documento (estilos de impresion en css/vistas/chat.css) y el navegador
  // ofrece "Guardar como PDF". El titulo de la pagina es el nombre que propone para el archivo.
  function imprimir(contenido, nombre, plantilla) {
    archivo.impresion.replaceChildren(hoja(contenido, plantilla));
    archivo.impresion.hidden = false;
    const tituloPagina = document.title;
    document.title = nombre;
    document.body.classList.add('imprimiendo');
    const limpiar = () => {
      document.body.classList.remove('imprimiendo');
      archivo.impresion.hidden = true;
      archivo.impresion.replaceChildren();
      document.title = tituloPagina;
    };
    window.addEventListener('afterprint', limpiar, { once: true });
    window.print();
  }

  function descargarArchivo() {
    const { archivos } = window.Alan;
    const a = archivo.actual;
    if (!a) return;
    const escrito = archivo.nombre.value.trim();
    if (!escrito) {
      archivo.error.textContent = 'Escriba un nombre para el archivo.';
      archivo.error.hidden = false;
      archivo.nombre.setAttribute('aria-invalid', 'true');
      archivo.nombre.focus();
      return;
    }
    if (a.tipo === 'codigo') {
      const nombre = archivos.limpiarNombre(/\.[a-z0-9]+$/i.test(escrito) || escrito === 'Dockerfile' ? escrito : `${escrito}.${archivos.extensionDe(a.lenguaje)}`, a.nombre);
      archivos.descargar(a.contenido.endsWith('\n') ? a.contenido : `${a.contenido}\n`, nombre);
      cerrarArchivo();
      anunciar(`Archivo ${nombre} descargado.`);
      return;
    }
    const formato = formatoElegido();
    const ext = EXT_FORMATO[formato];
    const base = archivos.limpiarNombre(escrito.toLowerCase().endsWith(ext) ? escrito.slice(0, -ext.length) : escrito, a.tipo === 'documento' ? 'Documento' : 'Respuesta de Alan');
    cerrarArchivo();
    if (formato === 'pdf') {
      imprimir(a.contenido, base, plantillaElegida());
      return;
    }
    const contenido = formato === 'docx' ? archivos.docx(a.contenido, { plantilla: plantillaElegida(), fecha: archivos.fechaLarga() })
      : formato === 'txt' ? archivos.textoPlano(a.contenido) : a.contenido;
    archivos.descargar(contenido, base + ext);
    anunciar(`Archivo ${base + ext} descargado.`);
  }

  ui.mensajes.addEventListener('click', (evento) => {
    const codigo = evento.target.closest('.descargar-codigo');
    if (codigo) {
      const bloque = codigo.closest('.bloque-codigo');
      abrirArchivo({ tipo: 'codigo', contenido: bloque.querySelector('pre code').textContent,
        nombre: bloque.dataset.nombre, lenguaje: bloque.dataset.lenguaje }, codigo);
      return;
    }
    const tarjeta = evento.target.closest('.tarjeta-documento');
    if (tarjeta && documentoDe.has(tarjeta)) {
      const doc = documentoDe.get(tarjeta);
      if (evento.target.closest('.descargar-documento')) {
        const nombre = `${window.Alan.archivos.limpiarNombre(doc.titulo, 'Documento')}.docx`;
        window.Alan.archivos.descargar(window.Alan.archivos.docx(doc.contenido, { plantilla: plantillaElegida(), fecha: window.Alan.archivos.fechaLarga() }), nombre);
        anunciar(`Archivo ${nombre} descargado.`);
      } else if (evento.target.closest('.abrir-documento')) {
        abrirArchivo({ tipo: 'documento', contenido: doc.contenido, titulo: doc.titulo }, evento.target.closest('button'));
      }
      return;
    }
    const respuesta = evento.target.closest('.descargar-respuesta');
    if (respuesta) abrirArchivo({ tipo: 'respuesta', contenido: textoDe.get(respuesta.closest('.mensaje-alan')) || '' }, respuesta);
  });
  archivo.formatos.addEventListener('change', pintarVistaPrevia);
  archivo.nombre.addEventListener('input', () => {
    if (archivo.error.hidden) return;
    archivo.error.hidden = true;
    archivo.nombre.removeAttribute('aria-invalid');
  });
  archivo.nombre.addEventListener('keydown', (evento) => {
    if (evento.key === 'Enter') { evento.preventDefault(); descargarArchivo(); }
  });
  archivo.descargar.addEventListener('click', descargarArchivo);
  archivo.cancelar.addEventListener('click', cerrarArchivo);
  archivo.dialogo.addEventListener('close', () => {
    archivo.actual = null;
    if (archivo.origen && archivo.origen.isConnected) archivo.origen.focus();
    archivo.origen = null;
  });
  archivo.dialogo.addEventListener('click', (evento) => {
    if (evento.target !== archivo.dialogo) return;
    const r = archivo.dialogo.getBoundingClientRect();
    if (evento.clientX < r.left || evento.clientX > r.right || evento.clientY < r.top || evento.clientY > r.bottom) cerrarArchivo();
  });

  ui.caja.addEventListener('click', (evento) => {
    if (evento.target === ui.caja || evento.target.classList.contains('caja-pie')) ui.mensaje.focus();
  });

  ui.adjuntar.addEventListener('click', () => ui.archivo.click());
  ui.archivo.addEventListener('change', () => {
    const archivo = ui.archivo.files && ui.archivo.files[0];
    ui.archivo.value = ''; // permite elegir el mismo archivo otra vez
    elegirArchivo(archivo);
  });
  ui.quitarAdjunto.addEventListener('click', () => {
    quitarAdjunto();
    anunciar('Documento quitado.');
    ui.adjuntar.focus();
  });
  // Arrastrar un archivo a cualquier parte de la pagina lo adjunta. Mientras se arrastra, una
  // capa avisa donde soltarlo. Los eventos de arrastre se disparan en cada elemento que se
  // cruza, por eso se cuentan las entradas y salidas para saber cuando el archivo salio de la
  // ventana.
  const conArchivos = (evento) => evento.dataTransfer && [...evento.dataTransfer.types].includes('Files');
  let arrastres = 0;
  let sinArrastre = 0; // temporizador: si dejan de llegar "dragover", el arrastre se cancelo
  const mostrarSoltar = (visible) => {
    clearTimeout(sinArrastre);
    ui.soltar.hidden = !visible;
    ui.formulario.classList.toggle('arrastrando', visible);
  };
  const ocultarSoltar = () => { arrastres = 0; mostrarSoltar(false); };
  document.addEventListener('dragenter', (evento) => {
    if (!conArchivos(evento)) return;
    evento.preventDefault();
    arrastres++;
    mostrarSoltar(true);
  });
  document.addEventListener('dragover', (evento) => {
    if (!conArchivos(evento)) return;
    evento.preventDefault(); // sin esto el navegador abre el archivo en vez de soltarlo aca
    evento.dataTransfer.dropEffect = 'copy';
    // El navegador repite "dragover" mientras el archivo esta sobre la pagina. Si se cancela
    // el arrastre (Escape) no siempre llega "dragleave": sin "dragover" por un momento, se oculta.
    clearTimeout(sinArrastre);
    sinArrastre = setTimeout(ocultarSoltar, 500);
  });
  document.addEventListener('dragleave', (evento) => {
    if (!conArchivos(evento)) return;
    arrastres = Math.max(0, arrastres - 1);
    if (arrastres === 0 || !evento.relatedTarget) ocultarSoltar();
  });
  document.addEventListener('drop', (evento) => {
    if (!conArchivos(evento)) return;
    evento.preventDefault();
    arrastres = 0;
    mostrarSoltar(false);
    const archivos = evento.dataTransfer.files;
    if (!archivos.length) return;
    if (ANGOSTO.matches && document.body.dataset.vista !== 'detalle') verDetalle();
    elegirArchivo(archivos[0]);
    if (archivos.length > 1) anunciar('Se adjuntó solo el primer documento.');
  });
  window.addEventListener('blur', () => { arrastres = 0; mostrarSoltar(false); });

  ui.mensaje.addEventListener('keydown', (evento) => {
    if (evento.key !== 'Enter' || evento.shiftKey || evento.isComposing) return;
    evento.preventDefault();
    ui.formulario.requestSubmit();
  });
  ui.mensaje.addEventListener('input', () => {
    quitarErrorRedactor();
    ajustarAltura();
    guardarBorrador();
  });

  ui.detener.addEventListener('click', () => {
    if (estado.generando) estado.generando.control.abort();
    ui.mensaje.focus();
  });

  ui.crear.addEventListener('click', () => {
    if (estado.actual || document.body.dataset.vista !== 'detalle') irA('nueva', !ANGOSTO.matches);
    ui.mensaje.focus();
  });

  ui.volver.addEventListener('click', () => {
    if (history.state && history.state.desdeLista) history.back(); else irA(null, true);
  });

  // Mostrar u ocultar el panel de conversaciones (pantallas anchas). La eleccion se recuerda.
  const SIN_MOVIMIENTO = window.matchMedia('(prefers-reduced-motion: reduce)');
  const milisegundos = (variable) => Number.parseFloat(leerVariable(variable)) || 0; // "200ms" -> 200
  let salidaDelPanel = null; // animacion del panel yendose, si hay una en marcha

  function mostrarLista(visible, animar) {
    const conMovimiento = Boolean(animar) && !SIN_MOVIMIENTO.matches && !ANGOSTO.matches;
    // Lo que cambia de lugar con el ancho del panel. Se anota donde estaba para llevarlo
    // suavemente a donde queda, solo con "transform" (no se anima el ancho de nada).
    const corridos = conMovimiento
      ? [ui.alternarLista.parentElement, ui.titulo, ui.mensajes, ui.formulario.firstElementChild] : [];
    const antes = corridos.map((elemento) => elemento.getBoundingClientRect().left);
    salidaDelPanel = null;
    for (const animacion of ui.listaPanel.getAnimations()) animacion.cancel();
    ui.listaPanel.classList.remove('saliendo');

    if (visible) delete document.body.dataset.lista; else document.body.dataset.lista = 'oculta';
    const etiqueta = visible ? 'Ocultar conversaciones' : 'Mostrar conversaciones';
    ui.alternarLista.setAttribute('aria-expanded', String(visible));
    ui.alternarLista.setAttribute('aria-label', etiqueta);
    ui.pistaLista.textContent = etiqueta;
    if (!conMovimiento) return;

    const entrada = { duration: milisegundos('--mov-200'), easing: leerVariable('--entrada') || 'ease-out' };
    corridos.forEach((elemento, i) => {
      const corrimiento = antes[i] - elemento.getBoundingClientRect().left;
      if (corrimiento) elemento.animate([{ transform: `translateX(${corrimiento}px)` }, { transform: 'none' }], entrada);
    });
    if (visible) {
      ui.listaPanel.animate([{ transform: 'translateX(-100%)' }, { transform: 'none' }], entrada);
    } else {
      ui.listaPanel.classList.add('saliendo'); // sigue a la vista mientras se desliza hacia afuera
      const salida = ui.listaPanel.animate([{ transform: 'none' }, { transform: 'translateX(-100%)' }],
        { duration: milisegundos('--mov-150'), easing: leerVariable('--salida') || 'ease-in' });
      salidaDelPanel = salida;
      // Si entre tanto se pidio otra cosa, esta salida ya no manda.
      const terminar = () => { if (salidaDelPanel === salida) ui.listaPanel.classList.remove('saliendo'); };
      salida.onfinish = terminar;
      salida.oncancel = terminar;
    }
  }
  ui.alternarLista.addEventListener('click', () => {
    const visible = document.body.dataset.lista === 'oculta';
    mostrarLista(visible, true);
    try { localStorage.setItem('alan-lista', visible ? 'visible' : 'oculta'); } catch { /* sin almacenamiento */ }
  });
  try { if (localStorage.getItem('alan-lista') === 'oculta') mostrarLista(false); } catch { /* sin almacenamiento */ }

  ui.lista.addEventListener('click', (evento) => {
    const fila = evento.target.closest('.fila');
    if (fila) irA(fila.dataset.id, !ANGOSTO.matches);
  });

  // Flechas: pasan de una conversacion a otra. Intro: lleva el foco al mensaje.
  ui.lista.addEventListener('keydown', (evento) => {
    const fila = evento.target.closest('.fila');
    if (!fila) return;
    const filas = [...ui.lista.querySelectorAll('.fila')];
    const i = filas.indexOf(fila);
    let destino = null;
    if (evento.key === 'ArrowDown') destino = filas[Math.min(i + 1, filas.length - 1)];
    else if (evento.key === 'ArrowUp') destino = filas[Math.max(i - 1, 0)];
    else if (evento.key === 'Home') destino = filas[0];
    else if (evento.key === 'End') destino = filas[filas.length - 1];
    else if (evento.key === 'Enter' && !ANGOSTO.matches) {
      evento.preventDefault();
      irA(fila.dataset.id, true);
      ui.mensaje.focus();
      return;
    }
    if (!destino) return;
    evento.preventDefault();
    if (destino === fila) return;
    fila.tabIndex = -1;
    destino.tabIndex = 0;
    destino.focus();
    if (!ANGOSTO.matches) irA(destino.dataset.id, true);
  });

  /*
   * Menu "Opciones" de la conversacion (patron de menu: flechas, Escape, foco de vuelta al boton).
   */
  const itemsMenu = () => [...ui.menuChat.querySelectorAll('[role="menuitem"]')];
  function abrirMenuChat(abrir, devolverFoco = true) {
    if (abrir === !ui.menuChat.hidden) return;
    ui.menuChat.hidden = !abrir;
    ui.opciones.setAttribute('aria-expanded', String(abrir));
    if (abrir) itemsMenu()[0].focus();
    else if (devolverFoco) ui.opciones.focus();
  }
  ui.opciones.addEventListener('click', () => abrirMenuChat(ui.menuChat.hidden));
  ui.opciones.addEventListener('keydown', (evento) => {
    if (evento.key === 'ArrowDown') { evento.preventDefault(); abrirMenuChat(true); }
  });
  ui.menuChat.addEventListener('keydown', (evento) => {
    const items = itemsMenu();
    const i = items.indexOf(document.activeElement);
    if (evento.key === 'ArrowDown' || evento.key === 'ArrowUp') {
      evento.preventDefault();
      items[(i + (evento.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    } else if (evento.key === 'Escape') {
      evento.preventDefault();
      abrirMenuChat(false);
    } else if (evento.key === 'Tab') abrirMenuChat(false, false);
  });
  document.addEventListener('pointerdown', (evento) => {
    if (!ui.menuChat.hidden && !evento.target.closest('.menu-opciones')) abrirMenuChat(false, false);
  });
  ui.eliminar.addEventListener('click', () => { abrirMenuChat(false); pedirEliminar(); });
  ui.verDocumentos.addEventListener('click', () => { abrirMenuChat(false); verDocumentos(); });

  /*
   * Documentos de la conversacion: los que creo Alan (bloques documento de sus respuestas) y
   * los que mando el usuario (adjuntos; el texto se pide al balanceador al abrirlos).
   * Cada uno se puede abrir (vista previa y descarga) o "Editar con Alan": queda adjunto en
   * la caja del mensaje para pedir los cambios.
   */
  function documentosDe(c) {
    const { archivos } = window.Alan;
    const creados = [];
    const enviados = [];
    c.mensajes.forEach((m, orden) => {
      if (m.rol === 'usuario' && m.adjunto) enviados.push({ orden, nombre: m.adjunto.nombre, caracteres: m.adjunto.caracteres });
      if (m.rol !== 'asistente' || !m.texto) return;
      const lineas = m.texto.replace(/\r/g, '').split('\n');
      for (let i = 0; i < lineas.length; i++) {
        if (!archivos.esDocumento(lineas[i])) continue;
        const d = archivos.leerDocumento(lineas, i);
        creados.push({ titulo: d.titulo, contenido: d.contenido });
        i = d.fin;
      }
    });
    return { creados: creados.reverse(), enviados: enviados.reverse() };
  }
  function filaDocumento(titulo, meta, abrir, editar) {
    const botonAbrir = crear('button', { type: 'button', clase: 'boton boton-secundario', texto: 'Abrir' });
    const botonEditar = crear('button', { type: 'button', clase: 'boton boton-discreto', texto: 'Editar con Alan' });
    botonAbrir.addEventListener('click', abrir);
    botonEditar.addEventListener('click', editar);
    return crear('li', { clase: 'documento-fila' },
      crear('span', { clase: 'tarjeta-documento-icono', 'aria-hidden': 'true' }, icono(TRAZOS_DOCUMENTO)),
      crear('span', { clase: 'documento-fila-texto' },
        crear('span', { clase: 'tarjeta-documento-titulo', texto: titulo }),
        crear('span', { clase: 'tarjeta-documento-meta', texto: meta })),
      crear('span', { clase: 'documento-fila-acciones' }, botonAbrir, botonEditar));
  }
  // Deja el documento adjunto en la caja del mensaje, listo para pedir cambios.
  function editarConAlan(nombre, texto) {
    ui.dialogoDocumentos.close();
    if (estado.generando) { anunciar('Espere a que Alan termine la respuesta en curso.'); return; }
    estado.leyendo++;
    estado.leyendoNombre = null;
    estado.adjunto = { nombre, texto };
    pintarAdjunto();
    ui.mensaje.placeholder = 'Diga qué cambiar del documento (por ejemplo: hazlo más formal y agrega una conclusión)';
    ui.mensaje.focus();
    anunciar(`«${nombre}» quedó adjunto. Escriba qué cambiar y envíe el mensaje.`);
  }
  async function leerEnviado(c, doc) {
    try { return await api(`/api/conversaciones/${c.id}/adjuntos/${doc.orden}`); } catch (e) {
      anunciar(e.message || 'No se pudo leer el documento.');
      return null;
    }
  }
  function verDocumentos() {
    const c = estado.actual;
    if (!c) return;
    const { creados, enviados } = documentosDe(c);
    const grupos = [];
    const nombreMd = (titulo) => `${window.Alan.archivos.limpiarNombre(titulo, 'Documento')}.md`;
    if (creados.length) {
      grupos.push(crear('section', { clase: 'documentos-grupo' }, crear('h3', { texto: `Creados por ${estado.asistente}` }),
        crear('ul', { clase: 'documentos-lista' }, ...creados.map((d) => filaDocumento(d.titulo,
          `${contarPalabras(d.contenido.replace(/^#\s+.*$/m, ''))} palabras`,
          () => { ui.dialogoDocumentos.close(); abrirArchivo({ tipo: 'documento', contenido: d.contenido, titulo: d.titulo }, ui.opciones); },
          () => editarConAlan(nombreMd(d.titulo), d.contenido))))));
    }
    if (enviados.length) {
      grupos.push(crear('section', { clase: 'documentos-grupo' }, crear('h3', { texto: 'Enviados por usted' }),
        crear('ul', { clase: 'documentos-lista' }, ...enviados.map((d) => filaDocumento(d.nombre,
          d.caracteres ? `${miles(d.caracteres)} caracteres` : 'Documento adjunto',
          async () => {
            const leido = await leerEnviado(c, d);
            if (!leido) return;
            ui.dialogoDocumentos.close();
            const titulo = leido.nombre.replace(/\.[a-z0-9]+$/i, '');
            abrirArchivo({ tipo: 'documento', contenido: `# ${titulo}\n\n${leido.texto}`, titulo }, ui.opciones);
          },
          async () => {
            const leido = await leerEnviado(c, d);
            if (leido) editarConAlan(leido.nombre, leido.texto);
          })))));
    }
    if (!grupos.length) {
      grupos.push(crear('p', { clase: 'documentos-vacio', texto: `Todavía no hay documentos en esta conversación. Pídale uno a ${estado.asistente} (por ejemplo: «Hazme un informe sobre…») o adjunte uno con el clip para que lo lea o lo edite.` }));
    }
    ui.documentosContenido.replaceChildren(...grupos);
    ui.dialogoDocumentos.showModal();
  }
  $('documentos-cerrar').addEventListener('click', () => ui.dialogoDocumentos.close());
  ui.dialogoDocumentos.addEventListener('click', (evento) => {
    if (evento.target === ui.dialogoDocumentos) ui.dialogoDocumentos.close();
  });
  ui.dialogoCancelar.addEventListener('click', () => ui.dialogo.close());
  ui.dialogoConfirmar.addEventListener('click', confirmarEliminar);
  // Un clic fuera del cuadro equivale a Cancelar.
  ui.dialogo.addEventListener('click', (evento) => {
    if (evento.target !== ui.dialogo) return;
    const r = ui.dialogo.getBoundingClientRect();
    const dentro = evento.clientX >= r.left && evento.clientX <= r.right && evento.clientY >= r.top && evento.clientY <= r.bottom;
    if (!dentro) ui.dialogo.close();
  });

  document.querySelector('.saltar').addEventListener('click', (evento) => {
    evento.preventDefault(); // sin cambiar la direccion, que dice que conversacion se ve
    if (document.body.dataset.vista !== 'detalle') irA('nueva', false);
    ui.mensaje.focus();
  });

  window.addEventListener('popstate', sincronizar);
  ANGOSTO.addEventListener('change', sincronizar);

  // ---------- Inicio ----------
  async function iniciar() {
    // Si la lista tarda, se muestran filas de relleno; si llega enseguida, no parpadea nada.
    const relleno = setTimeout(() => {
      if (!ui.lista.hasAttribute('aria-busy')) return;
      ui.lista.replaceChildren(...[1, 2, 3].map(() => crear('li', { clase: 'esqueleto fila-esqueleto', 'aria-hidden': 'true' })));
    }, 150);
    try {
      const sesion = await iniciarPagina();
      estado.asistente = sesion.asistente || estado.asistente;
      if (sesion.limites) estado.limites = sesion.limites;
      ui.rotulo.textContent = `Mensaje para ${estado.asistente}`;
      estado.conversaciones = (await api('/api/conversaciones')).conversaciones;
    } catch (e) {
      clearTimeout(relleno);
      ui.lista.removeAttribute('aria-busy');
      ui.lista.replaceChildren();
      document.body.dataset.vista = 'detalle';
      ui.titulo.textContent = 'No se pudo cargar el chat';
      ui.mensajes.replaceChildren(aviso(e.message || SIN_CONEXION, 'Cargar de nuevo', () => location.reload()));
      return;
    }
    clearTimeout(relleno);
    pintarModelos();
    await cargarModelos();
    setInterval(() => { if (!document.hidden) cargarModelos(); }, 30000);
    pintarLista();
    sincronizar();
  }

  iniciar();
})();
