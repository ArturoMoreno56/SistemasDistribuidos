'use strict';
/*
 * nodos.js - Monitoreo de nodos (RF-28 a RF-30). Patron de pagina: analisis, operacional.
 *
 * Cada 2 s pide /api/estado y actualiza indicadores, tarjetas, graficos y tablas. Para no
 * recibir todo de nuevo, le avisa al balanceador la ultima muestra y el ultimo evento que
 * ya tiene. Con la pestana oculta deja de pedir.
 *
 * Graficos: Chart.js desde el CDN. Si no carga (sin internet), el resto funciona igual y
 * los mismos numeros estan en la tabla "Resumen del periodo".
 * El color de cada serie sigue al numero del nodo (ver css/base.css), nunca a su posicion.
 */
(() => {
  const {
    $, crear, api, iniciarPagina, numero, conUnidad, compacto, hora, fechaCorta,
    gpuCorta, nombreNodo, claseSerie, colorSerie, leerVariable, claveNodo, NO_DISPONIBLE,
  } = window.Alan;
  const indicadorDeEstado = window.Alan.estado;

  const ESTADOS = {
    listo: ['bien', 'Listo'],
    cargando: ['aviso', 'Cargando el modelo'],
    penalizado: ['serio', 'En pausa por un fallo'],
    sin_respuesta: ['critico', 'Sin respuesta'],
    caido: ['critico', 'Caído'],
  };
  const EVENTOS = { alta: 'Alta', baja: 'Baja', estado: 'Cambio de estado', fallo: 'Fallo', rechazo: 'Rechazo', estrategia: 'Balanceo', cambio: 'Cambio de modelo' };
  // Que hace cada estrategia de balanceo (RF-27), debajo del selector
  const ESTRATEGIAS = {
    'carga-relativa': 'Cada consulta va al nodo que queda con menos trabajo en relación con su velocidad.',
    'menos-conexiones': 'Cada consulta va al nodo con menos consultas en curso, sin mirar su velocidad.',
    'round-robin': 'Las consultas van a un nodo tras otro, por turno, sin mirar carga ni velocidad.',
  };
  const BACKENDS = { cuda: 'CUDA', vulkan: 'Vulkan' };

  // Un grafico por metrica: nunca dos escalas en el mismo. "campo" es el nombre del valor
  // dentro de cada muestra que guarda el balanceador.
  const GRAFICOS = [
    { id: 'g-tokens', campo: 'tokensPorSegundo', nombre: 'Tokens por segundo', unidad: 'tokens/s', decimales: 1 },
    { id: 'g-activas', campo: 'activas', nombre: 'Consultas en curso', unidad: '', decimales: 0, enteros: true },
    { id: 'g-carga', campo: 'cargaRelativa', nombre: 'Carga relativa', unidad: '', decimales: 1 },
    { id: 'g-gpu', campo: 'gpuPorcentaje', nombre: 'Uso de la GPU', unidad: '%', decimales: 0, maximo: 100, hardware: true },
    { id: 'g-vram', campo: 'vramUsadaMB', nombre: 'Memoria de video usada', unidad: 'GB', decimales: 1, factor: 1 / 1024, hardware: true },
    { id: 'g-temperatura', campo: 'temperaturaC', nombre: 'Temperatura de la GPU', unidad: '°C', decimales: 0, hardware: true },
    { id: 'g-potencia', campo: 'potenciaW', nombre: 'Potencia de la GPU', unidad: 'W', decimales: 0, hardware: true },
  ];
  const PASO_DE_MARCAS = { 5: 1, 15: 3, 60: 10 }; // minutos entre marcas del eje, segun el periodo

  const datos = {
    inicio: null,          // arranque del balanceador: si cambia, se reinicio y se empieza de cero
    ahora: Date.now(),     // reloj del balanceador en la ultima respuesta
    campos: {},            // nombre -> posicion dentro de una muestra
    muestras: new Map(),   // id del nodo -> muestras, de la mas vieja a la mas nueva
    series: {},            // id -> { numero, gpu } de cada nodo que tiene muestras
    eventos: [],           // el mas nuevo primero
    ultimaMuestra: 0,
    ultimoEvento: 0,
    muestreoMs: 2000,
    historialMs: 3600000,
    periodoMin: 5,
    ultimo: null,          // ultima respuesta de /api/estado
  };

  const plural = (n, uno, muchos) => `${numero(n)} ${n === 1 ? uno : muchos}`;
  const suma = (lista, fn) => lista.reduce((total, x) => total + (fn(x) || 0), 0);
  function poner(id, texto) { $(id).textContent = texto; }

  // Nodos con muestras, por numero: asi el orden y el color no dependen de quien esta en linea.
  function seriesOrdenadas() {
    return Object.entries(datos.series).sort((a, b) => (a[1].numero || 999) - (b[1].numero || 999));
  }

  // ---------- Datos ----------
  function empezarDeCero() {
    datos.inicio = null;
    datos.muestras.clear();
    datos.series = {};
    datos.eventos = [];
    datos.ultimaMuestra = 0;
    datos.ultimoEvento = 0;
  }

  function incorporar(e) {
    datos.inicio = e.balanceador.inicio;
    datos.ahora = e.ahora;
    datos.ultimo = e;
    datos.muestreoMs = Math.min(10000, Math.max(1000, e.balanceador.muestreoMs || 2000));
    datos.historialMs = (e.balanceador.historialMinutos || 60) * 60000;
    e.campos.forEach((nombre, i) => { datos.campos[nombre] = i; });
    datos.series = e.series;

    for (const [id, nuevas] of Object.entries(e.muestras)) {
      let lista = datos.muestras.get(id);
      if (!lista) datos.muestras.set(id, lista = []);
      for (const m of nuevas) {
        lista.push(m);
        if (m[0] > datos.ultimaMuestra) datos.ultimaMuestra = m[0];
      }
    }
    const limite = e.ahora - datos.historialMs;
    for (const [id, lista] of datos.muestras) {
      let viejas = 0;
      while (viejas < lista.length && lista[viejas][0] < limite) viejas++;
      if (viejas > 0) lista.splice(0, viejas);
      if (lista.length === 0) datos.muestras.delete(id);
    }

    if (e.eventos.length > 0) {
      datos.eventos = [...e.eventos, ...datos.eventos].slice(0, 100);
      datos.ultimoEvento = Math.max(datos.ultimoEvento, e.eventos[0].n);
    }
  }

  // ---------- Indicadores ----------
  function pintarIndicadores(e) {
    const nodos = e.nodos;
    const listos = nodos.filter((n) => n.estado === 'listo' && !n.penalizado).length;
    poner('i-listos', nodos.length === 0 ? '0' : `${listos} de ${nodos.length}`);
    if (nodos.length === 0) poner('i-listos-nota', 'Ningún nodo anunciado');
    else poner('i-listos-nota', listos === nodos.length ? 'Todos pueden atender' : `${plural(nodos.length - listos, 'nodo', 'nodos')} sin atender`);

    poner('i-activas', numero(suma(nodos, (n) => n.activas)));
    poner('i-activas-nota', `de ${plural(suma(nodos, (n) => n.paralelo), 'lugar', 'lugares')} en paralelo`);

    pintarEstrategia(e.balanceador.estrategia);
    poner('i-cola', numero(e.balanceador.enCola));
    poner('i-cola-nota', `máximo ${numero(e.balanceador.maxCola)}; después se rechaza`);

    poner('i-velocidad', numero(suma(nodos, (n) => n.tokensPorSegundoAhora), 1));
    poner('i-velocidad-nota', `capacidad medida: ${numero(suma(nodos, (n) => n.tokensPorSegundo), 0)} tokens/s`);

    poner('i-atendidas', compacto(suma(nodos, (n) => n.totales.consultas)));
    poner('i-atendidas-nota', `desde que arrancó el balanceador (${fechaCorta(e.balanceador.inicio)})`);
  }

  // ---------- Tarjetas de los nodos ----------
  const tarjetas = new Map(); // id -> tarjeta
  let ordenDeTarjetas = '';

  function crearTarjeta(n) {
    const t = { estadoActual: null, lugares: 0 };
    const medida = (rotulo, conMedidor) => {
      const valor = crear('span', { clase: 'medida-valor' });
      const fila = crear('div', { clase: 'medida' }, crear('span', { clase: 'medida-rotulo', texto: rotulo }), valor);
      let relleno = null;
      if (conMedidor) {
        relleno = crear('span', { clase: 'medidor-relleno' });
        fila.append(crear('span', { clase: 'medidor', 'aria-hidden': 'true' }, relleno));
      }
      return { fila, valor, relleno };
    };
    t.detalle = crear('p', { clase: 'nodo-detalle' });
    t.estado = crear('div');
    t.consultas = medida('Consultas en curso');
    t.slots = crear('span', { clase: 'slots', 'aria-hidden': 'true' });
    t.consultas.fila.append(t.slots);
    t.carga = medida('Carga relativa');
    t.velocidad = medida('Tokens por segundo');
    t.gpu = medida('Uso de la GPU', true);
    t.vram = medida('Memoria de video', true);
    t.temperatura = medida('Temperatura de la GPU');
    t.potencia = medida('Potencia de la GPU');
    t.equipo = medida('Procesador y memoria');
    t.sinMetricas = crear('p', { clase: 'ayuda', texto: 'Este nodo todavía no informa métricas de hardware.' });
    t.hardware = [t.gpu, t.vram, t.temperatura, t.potencia, t.equipo];
    t.pieConsultas = crear('p');
    t.pieLatido = crear('p');
    t.pieFallo = crear('p');
    t.raiz = crear('article', { clase: `tarjeta ${claseSerie(n.numero)}`, 'aria-label': nombreNodo(n.numero, n.id) },
      crear('div', { clase: 'tarjeta-cabecera' },
        crear('div', null,
          crear('h3', { clase: 'nodo-nombre' },
            crear('span', { clase: 'clave-serie', 'aria-hidden': 'true' }), crear('span', { texto: nombreNodo(n.numero, n.id) })),
          t.detalle),
        t.estado),
      crear('div', { clase: 'medidas' },
        t.consultas.fila, t.carga.fila, t.velocidad.fila, ...t.hardware.map((m) => m.fila), t.sinMetricas),
      crear('div', { clase: 'tarjeta-pie numeros' }, t.pieConsultas, t.pieLatido, t.pieFallo));
    return t;
  }

  function llenar(medidor, fraccion) {
    medidor.relleno.style.width = `${Math.round(Math.max(0, Math.min(1, fraccion || 0)) * 100)}%`;
  }

  // "Alan avanzado (Qwen3 14B)", segun la lista de modelos que informa /api/estado
  function nombreModelo(n) {
    const lista = datos.ultimo && datos.ultimo.balanceador.modelos;
    const m = lista && lista.find((x) => x.id === n.modeloId);
    if (!m) return n.modelo || null;
    const nombre = m.descripcion ? `${m.nombre} (${m.descripcion})` : m.nombre;
    // Nodo flexible: carga el modelo que se pide (uno a la vez)
    return n.modelosPosibles && n.modelosPosibles.length > 1 ? `${nombre} · flexible` : nombre;
  }
  function soloNombre(id) {
    const lista = datos.ultimo && datos.ultimo.balanceador.modelos;
    return ((lista && lista.find((x) => x.id === id)) || { nombre: id }).nombre;
  }

  function actualizarTarjeta(t, n) {
    t.detalle.textContent = [
      gpuCorta(n.gpu),
      n.backend ? (BACKENDS[n.backend] || n.backend) : null,
      n.vramMB ? `${numero(n.vramMB / 1024, 0)} GB` : null,
      nombreModelo(n), // que modelo sirve el nodo (cada nodo sirve uno)
    ].filter(Boolean).join(' · ');

    const clave = n.cambio ? `cambio-${n.cambio.a}-${n.cambio.drenando ? 'drena' : n.estado}` : n.penalizado ? 'penalizado' : n.estado;
    if (clave !== t.estadoActual) {
      const [tono, etiqueta] = n.cambio
        ? ['aviso', n.cambio.drenando ? `Termina lo suyo y pasa a ${soloNombre(n.cambio.a)}` : `Cambiando a ${soloNombre(n.cambio.a)}`]
        : ESTADOS[clave] || ['inactivo', clave];
      t.estado.replaceChildren(indicadorDeEstado(tono, etiqueta));
      t.estadoActual = clave;
    }

    t.consultas.valor.textContent = `${numero(n.activas)} de ${numero(n.paralelo)}`;
    if (t.lugares !== n.paralelo) {
      t.slots.replaceChildren(...Array.from({ length: n.paralelo }, () => crear('span', { clase: 'slot' })));
      t.lugares = n.paralelo;
    }
    [...t.slots.children].forEach((lugar, i) => lugar.classList.toggle('ocupado', i < n.activas));
    t.carga.valor.textContent = numero(n.cargaRelativa, 1);
    t.velocidad.valor.textContent = `${numero(n.tokensPorSegundoAhora, 1)} ahora · ${conUnidad(n.tokensPorSegundo, 'de capacidad', 1)}`;

    const m = n.metricas;
    t.sinMetricas.hidden = Boolean(m);
    for (const medida of t.hardware) medida.fila.hidden = !m;
    if (m) {
      t.gpu.valor.textContent = conUnidad(m.gpuPorcentaje, '%');
      llenar(t.gpu, m.gpuPorcentaje / 100);
      const total = m.vramTotalMB || n.vramMB;
      t.vram.valor.textContent = typeof m.vramUsadaMB === 'number' && total
        ? `${numero(m.vramUsadaMB / 1024, 1)} de ${numero(total / 1024, 1)} GB` : NO_DISPONIBLE;
      llenar(t.vram, total ? m.vramUsadaMB / total : 0);
      t.temperatura.valor.textContent = conUnidad(m.temperaturaC, '°C');
      t.potencia.valor.textContent = conUnidad(m.potenciaW, 'W');
      const memoria = typeof m.ramUsadaMB === 'number' && m.ramTotalMB
        ? `${numero(m.ramUsadaMB / 1024, 1)} de ${numero(m.ramTotalMB / 1024, 0)} GB` : null;
      const procesador = numero(m.cpuPorcentaje) === null ? null : `${numero(m.cpuPorcentaje)} %`;
      t.equipo.fila.hidden = !memoria && !procesador;
      t.equipo.valor.textContent = [procesador, memoria].filter(Boolean).join(' · ');
    }

    t.pieConsultas.textContent = `${plural(n.atendidas, 'consulta atendida', 'consultas atendidas')} · `
      + `${plural(n.fallos, 'fallo', 'fallos')} · ${plural(n.reinicios, 'reinicio', 'reinicios')} del modelo`;
    t.pieLatido.textContent = `Último latido hace ${numero(n.msDesdeLatido / 1000, 1)} s · en la lista desde las ${hora(n.enListaDesde)}`;
    t.pieFallo.hidden = !(n.fallos > 0 && n.ultimoError);
    t.pieFallo.textContent = `Último fallo: ${n.ultimoError}`;
  }

  function pintarTarjetas(e) {
    const contenedor = $('tarjetas');
    contenedor.removeAttribute('aria-busy');
    const nodos = [...e.nodos].sort((a, b) => (a.numero || 999) - (b.numero || 999));
    for (const id of [...tarjetas.keys()]) {
      if (!nodos.some((n) => n.id === id)) tarjetas.delete(id);
    }
    for (const n of nodos) {
      if (!tarjetas.has(n.id)) tarjetas.set(n.id, crearTarjeta(n));
      actualizarTarjeta(tarjetas.get(n.id), n);
    }
    // El contenedor solo se toca cuando cambia que nodos hay, para no molestar al que esta leyendo.
    const orden = nodos.length === 0 ? 'vacio' : nodos.map((n) => n.id).join('|');
    if (orden === ordenDeTarjetas) return;
    ordenDeTarjetas = orden;
    if (nodos.length === 0) {
      contenedor.replaceChildren(crear('div', { clase: 'tarjeta tarjeta-vacia vacio' },
        crear('h3', { texto: 'Todavía no se anunció ningún nodo' }),
        crear('p', { texto: 'Los nodos aparecen solos cuando se inician: no hay ninguna lista que editar. Abra «nodo\\iniciar-nodo.bat» en cada equipo del clúster.' })));
    } else {
      contenedor.replaceChildren(...nodos.map((n) => tarjetas.get(n.id).raiz));
    }
  }

  let firmaRechazados = '';
  function pintarRechazados(e) {
    const firma = e.rechazados.map((r) => `${r.id}|${r.motivo}`).join('\n');
    if (firma === firmaRechazados) return;
    firmaRechazados = firma;
    $('rechazados').hidden = e.rechazados.length === 0;
    $('filas-rechazados').replaceChildren(...e.rechazados.map((r) => crear('tr', null,
      crear('th', { scope: 'row', texto: r.id }),
      crear('td', { texto: gpuCorta(r.gpu) }),
      crear('td', { clase: 'largo', texto: r.motivo }))));
  }

  // ---------- Graficos ----------
  let graficos = null; // id -> Chart, o null si Chart.js no cargo
  let tema = null;

  function leerTema() {
    return {
      tinta: leerVariable('--tinta'),
      suave: leerVariable('--tinta-suave'),
      tenue: leerVariable('--tinta-tenue'),
      grilla: leerVariable('--grafico-grilla'),
      eje: leerVariable('--grafico-eje'),
      superficie: leerVariable('--superficie'),
      alta: leerVariable('--superficie-alta'),
      borde: leerVariable('--borde-fuerte'),
      fuente: leerVariable('--fuente'),
    };
  }

  // Linea vertical que marca el instante que muestra el recuadro de valores.
  const mira = {
    id: 'mira',
    beforeDatasetsDraw(grafico) {
      const activos = grafico.tooltip ? grafico.tooltip.getActiveElements() : [];
      if (activos.length === 0) return;
      const { ctx, chartArea } = grafico;
      const x = activos[0].element.x;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.bottom);
      ctx.lineWidth = 1;
      ctx.strokeStyle = tema.eje;
      ctx.stroke();
      ctx.restore();
    },
  };

  function crearGrafico(def) {
    const letra = (tamano, peso) => ({ family: tema.fuente, size: tamano, weight: peso });
    return new window.Chart($(def.id), {
      type: 'line',
      data: { datasets: [] },
      plugins: [mira],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        parsing: false,
        normalized: true,
        layout: { padding: { top: 8, right: 8 } },
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        elements: {
          line: { borderWidth: 2, borderJoinStyle: 'round', borderCapStyle: 'round' },
          point: { hoverRadius: 4, borderWidth: 2, hoverBorderWidth: 2, hitRadius: 8 },
        },
        scales: {
          x: {
            type: 'linear',
            grid: { display: false },
            border: { color: tema.eje },
            ticks: { color: tema.tenue, maxRotation: 0, autoSkip: false, font: letra(12, 400), callback: (valor) => hora(valor) },
            // Marcas en minutos redondos, en vez de las que elige una escala de numeros.
            afterBuildTicks: (escala) => {
              const paso = (PASO_DE_MARCAS[datos.periodoMin] || 5) * 60000;
              const marcas = [];
              for (let t = Math.ceil(escala.min / paso) * paso; t <= escala.max; t += paso) marcas.push({ value: t });
              escala.ticks = marcas;
            },
          },
          y: {
            beginAtZero: true,
            max: def.maximo,
            grid: { color: tema.grilla, drawTicks: false },
            border: { display: false },
            ticks: {
              color: tema.tenue, padding: 8, maxTicksLimit: 5, precision: def.enteros ? 0 : undefined, font: letra(12, 400),
              callback: (valor) => numero(valor, Number.isInteger(valor) ? 0 : 1),
            },
          },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: tema.alta,
            borderColor: tema.borde,
            borderWidth: 1,
            titleColor: tema.suave,
            bodyColor: tema.tinta,
            titleFont: letra(12, 400),
            bodyFont: letra(14, 500),
            padding: 12,
            cornerRadius: 8,
            boxPadding: 4,
            usePointStyle: true,
            callbacks: {
              title: (items) => (items.length > 0 ? hora(items[0].parsed.x, true) : ''),
              // Primero el valor, despues el nodo: quien mira el recuadro busca el numero.
              label: (item) => `${conUnidad(item.parsed.y, def.unidad, def.decimales)} · ${item.dataset.label}`,
              labelPointStyle: () => ({ pointStyle: 'line', rotation: 0 }),
              labelColor: (item) => ({ borderColor: item.dataset.borderColor, backgroundColor: item.dataset.borderColor, borderWidth: 3 }),
            },
          },
        },
      },
    });
  }

  function crearGraficos() {
    if (graficos) for (const g of graficos.values()) g.destroy();
    tema = leerTema();
    graficos = typeof window.Chart === 'function' ? new Map(GRAFICOS.map((def) => [def.id, crearGrafico(def)])) : null;
    for (const def of GRAFICOS) $(def.id).hidden = !graficos;
  }

  // Los puntos de un nodo para una metrica. Si el nodo estuvo fuera un rato, la linea se corta.
  function puntosDe(id, def, desde) {
    const posicion = datos.campos[def.campo];
    const hueco = datos.muestreoMs * 3;
    const puntos = [];
    let anterior = 0;
    for (const m of datos.muestras.get(id) || []) {
      if (m[0] < desde) continue;
      const valor = m[posicion];
      if (typeof valor !== 'number') continue;
      if (anterior && m[0] - anterior > hueco) puntos.push({ x: anterior + 1, y: null });
      puntos.push({ x: m[0], y: def.factor ? valor * def.factor : valor });
      anterior = m[0];
    }
    return puntos;
  }

  const conjuntos = new Map(); // "grafico/nodo" -> conjunto de datos de Chart.js (se reutiliza para no perder el cursor)
  function conjuntoDe(def, id, serie) {
    const clave = `${def.id}/${id}`;
    let conjunto = conjuntos.get(clave);
    if (!conjunto) {
      conjunto = {
        clip: 8,
        spanGaps: false,
        // Solo el ultimo punto lleva marca, con un anillo del color del fondo.
        pointRadius: (contexto) => (contexto.dataIndex === contexto.dataset.data.length - 1 ? 4 : 0),
      };
      conjuntos.set(clave, conjunto);
    }
    const color = colorSerie(serie.numero);
    Object.assign(conjunto, {
      label: nombreNodo(serie.numero, id),
      borderColor: color,
      backgroundColor: color,
      pointBackgroundColor: color,
      pointHoverBackgroundColor: color,
      pointBorderColor: tema.superficie,
      pointHoverBorderColor: tema.superficie,
    });
    return conjunto;
  }

  function pintarGraficos() {
    const hasta = datos.ahora;
    const desde = hasta - datos.periodoMin * 60000;
    const series = seriesOrdenadas();
    for (const def of GRAFICOS) {
      const lista = [];
      const sinDatos = [];
      const lectura = [];
      for (const [id, serie] of series) {
        const puntos = puntosDe(id, def, desde);
        if (!puntos.some((p) => p.y !== null)) { sinDatos.push(nombreNodo(serie.numero, id)); continue; }
        lectura.push(`${nombreNodo(serie.numero, id)}: ${conUnidad(puntos[puntos.length - 1].y, def.unidad, def.decimales)}`);
        if (graficos) {
          const conjunto = conjuntoDe(def, id, serie);
          conjunto.data = puntos;
          lista.push(conjunto);
        }
      }

      // Lo que dice cada grafico con palabras: para lectores de pantalla y cuando no hay nada que dibujar.
      const lienzo = $(def.id);
      lienzo.setAttribute('aria-label', lectura.length > 0 ? `${def.nombre}, último valor. ${lectura.join('. ')}.` : `${def.nombre}: sin datos.`);
      const vacio = $(`${def.id}-vacio`);
      let mensaje = '';
      if (!graficos) mensaje = 'No se pudo cargar la biblioteca de gráficos (cdn.jsdelivr.net). Los mismos números están en el resumen del período.';
      else if (series.length === 0) mensaje = 'Todavía no hay datos. El gráfico empieza cuando se anuncia un nodo.';
      else if (lectura.length === 0) mensaje = def.hardware ? 'Ningún nodo informa esta métrica.' : 'Sin datos en este período.';
      vacio.textContent = mensaje;
      vacio.hidden = !mensaje;
      poner(`${def.id}-nota`, lectura.length > 0 && sinDatos.length > 0 ? `Sin datos de ${sinDatos.join(', ')}` : '');

      if (!graficos) continue;
      const grafico = graficos.get(def.id);
      lienzo.hidden = lectura.length === 0;
      grafico.data.datasets = lista;
      grafico.options.scales.x.min = desde;
      grafico.options.scales.x.max = hasta;
      grafico.update('none');
    }
  }

  let firmaLeyenda = '';
  function pintarLeyenda(e) {
    const enLinea = new Set(e.nodos.map((n) => n.id));
    const series = seriesOrdenadas();
    const firma = series.map(([id, s]) => `${id}|${s.numero}|${s.gpu}|${enLinea.has(id)}`).join('\n');
    if (firma === firmaLeyenda) return;
    firmaLeyenda = firma;
    $('leyenda').replaceChildren(...series.map(([id, s]) => {
      const item = crear('li', null, claveNodo(s.numero, id, s.gpu));
      if (!enLinea.has(id)) item.append(' (fuera de la lista)');
      return item;
    }));
  }

  // ---------- Tablas ----------
  // Los mismos datos de los graficos, en numeros: promedio y maximo de cada nodo en el periodo.
  function pintarResumen() {
    const desde = datos.ahora - datos.periodoMin * 60000;
    const filas = [];
    for (const [id, serie] of seriesOrdenadas()) {
      const muestras = (datos.muestras.get(id) || []).filter((m) => m[0] >= desde);
      const valores = (campo) => muestras.map((m) => m[datos.campos[campo]]).filter((v) => typeof v === 'number');
      const promedio = (campo) => { const v = valores(campo); return v.length > 0 ? v.reduce((a, b) => a + b, 0) / v.length : null; };
      const maximo = (campo) => { const v = valores(campo); return v.length > 0 ? Math.max(...v) : null; };
      const celda = (valor, unidad, decimales) => {
        const hay = typeof valor === 'number';
        return crear('td', { clase: hay ? 'num' : 'num sin-dato', texto: hay ? conUnidad(valor, unidad, decimales) : NO_DISPONIBLE });
      };
      const vram = maximo('vramUsadaMB');
      filas.push(crear('tr', null,
        crear('th', { scope: 'row' }, claveNodo(serie.numero, id, serie.gpu)),
        celda(promedio('tokensPorSegundo'), '', 1),
        celda(maximo('tokensPorSegundo'), '', 1),
        celda(maximo('activas'), '', 0),
        celda(maximo('cargaRelativa'), '', 1),
        celda(promedio('gpuPorcentaje'), '%', 0),
        celda(vram === null ? null : vram / 1024, 'GB', 1),
        celda(maximo('temperaturaC'), '°C', 0),
        celda(promedio('potenciaW'), 'W', 0)));
    }
    if (filas.length === 0) {
      filas.push(crear('tr', null, crear('td', { colspan: '9' },
        crear('div', { clase: 'vacio' },
          crear('h3', { texto: 'Todavía no hay datos' }),
          crear('p', { texto: 'El resumen se llena solo cuando un nodo se anuncia y empieza a enviar latidos.' })))));
    }
    $('filas-resumen').replaceChildren(...filas);
  }

  let eventosPintados = -1;
  function pintarEventos() {
    const ultimo = datos.eventos.length > 0 ? datos.eventos[0].n : 0;
    if (ultimo === eventosPintados) return;
    eventosPintados = ultimo;
    const filas = datos.eventos.map((ev) => crear('tr', null,
      crear('td', { texto: hora(ev.fecha, true) }),
      crear('td', { texto: EVENTOS[ev.tipo] || ev.tipo }),
      crear('td', { texto: ev.nodo ? nombreNodo(ev.numero, ev.nodo) : 'Todo el clúster' }),
      crear('td', { clase: 'largo', texto: ev.texto })));
    if (filas.length === 0) {
      filas.push(crear('tr', null, crear('td', { colspan: '4' },
        crear('div', { clase: 'vacio' },
          crear('h3', { texto: 'Todavía no hay eventos' }),
          crear('p', { texto: 'Acá queda registrado cada nodo que entra, sale, cambia de estado o falla. Inicie un nodo para ver el primero.' })))));
    }
    $('filas-eventos').replaceChildren(...filas);
  }

  // ---------- Ciclo de actualizacion ----------
  let temporizador = null;
  let conectado = null;

  function marcarConexion(si) {
    if (si === conectado) return; // solo se anuncia el cambio, no cada actualizacion
    conectado = si;
    $('conexion').replaceChildren(si
      ? indicadorDeEstado('bien', 'En vivo')
      : indicadorDeEstado('critico', 'Sin conexión con el balanceador. Se reintenta solo.'));
  }

  async function actualizar() {
    clearTimeout(temporizador);
    try {
      let e = await api(`/api/estado?desde=${datos.ultimaMuestra}&evento=${datos.ultimoEvento}`);
      if (datos.inicio !== null && e.balanceador.inicio !== datos.inicio) {
        empezarDeCero(); // el balanceador se reinicio: sus muestras y eventos son otros
        e = await api('/api/estado');
      }
      incorporar(e);
      pintarIndicadores(e);
      pintarTarjetas(e);
      pintarRechazados(e);
      pintarLeyenda(e);
      pintarGraficos();
      pintarResumen();
      pintarEventos();
      marcarConexion(true);
    } catch {
      marcarConexion(false);
    }
    if (!document.hidden) temporizador = setTimeout(actualizar, datos.muestreoMs);
  }

  // ---------- Estrategia de balanceo ----------
  // Se cambia para todo el cluster (afecta a las consultas nuevas de todos los usuarios).
  let cambiandoEstrategia = false;
  let avisoEstrategia = '';
  function pintarEstrategia(actual) {
    if (!actual || cambiandoEstrategia) return;
    const opcion = document.querySelector(`input[name="estrategia"][value="${actual}"]`);
    if (opcion && !opcion.checked) opcion.checked = true;
    $('estrategia-nota').textContent = avisoEstrategia || ESTRATEGIAS[actual] || '';
  }

  for (const opcion of document.querySelectorAll('input[name="estrategia"]')) {
    opcion.addEventListener('change', async () => {
      const anterior = datos.ultimo ? datos.ultimo.balanceador.estrategia : 'carga-relativa';
      cambiandoEstrategia = true;
      avisoEstrategia = '';
      $('estrategia-nota').textContent = 'Cambiando la estrategia…';
      try {
        const r = await api('/api/balanceo/estrategia', { metodo: 'PUT', cuerpo: { estrategia: opcion.value } });
        if (datos.ultimo) datos.ultimo.balanceador.estrategia = r.estrategia;
        cambiandoEstrategia = false;
        pintarEstrategia(r.estrategia);
      } catch (e) {
        cambiandoEstrategia = false;
        avisoEstrategia = `No se pudo cambiar la estrategia: ${e.message}`;
        pintarEstrategia(anterior);
        setTimeout(() => { avisoEstrategia = ''; }, 6000);
      }
    });
  }

  // ---------- Inicio ----------
  function leerPeriodo() {
    let guardado = null;
    try { guardado = localStorage.getItem('alan-periodo-nodos'); } catch { /* sin almacenamiento */ }
    const opcion = document.querySelector(`input[name="periodo"][value="${Number(guardado)}"]`);
    if (opcion) opcion.checked = true;
    datos.periodoMin = Number(document.querySelector('input[name="periodo"]:checked').value);
  }

  for (const opcion of document.querySelectorAll('input[name="periodo"]')) {
    opcion.addEventListener('change', () => {
      datos.periodoMin = Number(opcion.value);
      try { localStorage.setItem('alan-periodo-nodos', opcion.value); } catch { /* sin almacenamiento */ }
      if (datos.ultimo) { pintarGraficos(); pintarResumen(); }
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(temporizador); else actualizar();
  });

  // Si cambia entre claro y oscuro, los graficos toman los colores nuevos.
  window.addEventListener('alan-tema', () => {
    crearGraficos();
    if (datos.ultimo) pintarGraficos();
  });

  async function iniciar() {
    leerPeriodo();
    crearGraficos();
    // Si el estado tarda, se muestran tarjetas de relleno; si llega enseguida, no parpadea nada.
    setTimeout(() => {
      const contenedor = $('tarjetas');
      if (!contenedor.hasAttribute('aria-busy')) return;
      contenedor.replaceChildren(...[1, 2].map(() => crear('div', { clase: 'esqueleto tarjeta-esqueleto', 'aria-hidden': 'true' })));
    }, 150);
    try { await iniciarPagina(); } catch { marcarConexion(false); }
    actualizar();
  }

  iniciar();
})();
