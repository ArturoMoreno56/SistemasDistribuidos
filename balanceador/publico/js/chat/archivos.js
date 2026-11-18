'use strict';
/*
 * archivos.js - Convierte lo que escribio Alan en un archivo para descargar.
 *
 * Todo pasa en el navegador (los nodos y el balanceador no cambian):
 *   documento  lo que Alan escribe en un bloque ```documento <titulo> (informes, cartas...):
 *              el chat lo muestra como una tarjeta y se descarga como Word, PDF, .md o .txt
 *   codigo     el contenido de un bloque de codigo, con la extension de su lenguaje
 *   .docx      escritor propio: un zip sin comprimir con el XML minimo de Word
 *              (titulo, subtitulos con estilos de Word, parrafos, listas, tablas, negrita,
 *              cursiva y codigo)
 *   .md .txt   el texto tal cual (en .txt sin las marcas de formato)
 *   PDF        lo hace la impresion del navegador ("Guardar como PDF"), ver chat.js
 *
 * window.Alan.archivos = { extensionDe, limpiarNombre, nombreDeCodigo, nombreDeRespuesta, leerDocumento,
 *                          expandirDocumentos, filasDeTabla, docx, textoPlano, descargar }
 */
(() => {
  // Lenguaje del bloque de codigo -> extension del archivo
  const EXTENSIONES = {
    python: 'py', py: 'py', javascript: 'js', js: 'js', node: 'js', typescript: 'ts', ts: 'ts', jsx: 'jsx', tsx: 'tsx',
    html: 'html', css: 'css', json: 'json', xml: 'xml', yaml: 'yml', yml: 'yml', sql: 'sql', java: 'java', kotlin: 'kt', kt: 'kt',
    c: 'c', h: 'h', cpp: 'cpp', 'c++': 'cpp', csharp: 'cs', 'c#': 'cs', cs: 'cs', go: 'go', golang: 'go', rust: 'rs', rs: 'rs',
    ruby: 'rb', rb: 'rb', php: 'php', bash: 'sh', sh: 'sh', shell: 'sh', zsh: 'sh', powershell: 'ps1', ps1: 'ps1', bat: 'bat', batch: 'bat',
    cmd: 'bat', dart: 'dart', swift: 'swift', markdown: 'md', md: 'md', csv: 'csv', ini: 'ini', toml: 'toml', dockerfile: 'Dockerfile',
    text: 'txt', txt: 'txt', plaintext: 'txt', lua: 'lua', r: 'r', scala: 'scala', vue: 'vue', svg: 'svg',
  };
  const TIPOS = { html: 'text/html', css: 'text/css', js: 'text/javascript', json: 'application/json', md: 'text/markdown', csv: 'text/csv', svg: 'image/svg+xml' };

  /*
   * Plantillas de Word y PDF: tipografia y colores. Las mismas claves usa css/vistas/chat.css
   * (.plantilla-clasica, ...) para la vista previa y la impresion.
   */
  const PLANTILLAS = {
    clasica: { nombre: 'Clásica', titulos: 'Cambria', texto: 'Calibri', color: '1F2A44', acento: '8C7A5B', cabecera: '1F2A44', textoCabecera: 'FFFFFF', alterna: 'F6F3EC', nota: 'F4EFE4' },
    moderna: { nombre: 'Moderna', titulos: 'Calibri Light', texto: 'Calibri', color: '0F4C5C', acento: '1F8A70', cabecera: '1F8A70', textoCabecera: 'FFFFFF', alterna: 'EEF6F3', nota: 'E6F2EE' },
    sencilla: { nombre: 'Sencilla', titulos: 'Calibri', texto: 'Calibri', color: '222222', acento: '777777', cabecera: 'EDEDED', textoCabecera: '222222', alterna: 'F7F7F7', nota: 'F1F1F1' },
  };
  const plantillaDe = (id) => PLANTILLAS[id] || PLANTILLAS.clasica;
  // Fecha para debajo del titulo: "18 de noviembre de 2026"
  const fechaLarga = (fecha = new Date()) => fecha.toLocaleDateString('es-PY', { day: 'numeric', month: 'long', year: 'numeric' });

  const extensionDe = (lenguaje) => EXTENSIONES[(lenguaje || '').toLowerCase()] || 'txt';

  // Nombre seguro para un archivo: sin barras ni caracteres que Windows no acepta.
  function limpiarNombre(nombre, porDefecto) {
    const limpio = (nombre || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
    return limpio && !/^\.+$/.test(limpio) ? limpio : porDefecto;
  }

  /*
   * Nombre para un bloque de codigo. Por orden: el que Alan puso junto al lenguaje
   * (```python calculadora.py), uno con la misma extension mencionado en el texto de
   * antes (`calculadora.py`), uno en un comentario en la primera linea del codigo
   * (# calculadora.py), o "codigo.<ext>".
   */
  function nombreDeCodigo(lenguaje, indicado, textoAntes, primeraLinea) {
    const ext = extensionDe(lenguaje);
    if (indicado && /\.[a-z0-9]+$/i.test(indicado)) return limpiarNombre(indicado.split(/[\\/]/).pop(), `codigo.${ext}`);
    if (ext === 'Dockerfile') return 'Dockerfile';
    const comentario = /^\s*(?:#|\/\/|--|\/\*|<!--|;|')\s*(?:archivo:\s*)?([\w.-]+\.([a-z0-9]{1,5}))\s*(?:\*\/|-->)?\s*$/i.exec(primeraLinea || '');
    if (comentario && comentario[2].toLowerCase() === ext.toLowerCase()) return limpiarNombre(comentario[1], `codigo.${ext}`);
    const mencionados = [...(textoAntes || '').matchAll(/[\w.-]+\.([a-z0-9]{1,5})\b/gi)].filter((m) => m[1].toLowerCase() === ext);
    if (mencionados.length) return limpiarNombre(mencionados[mencionados.length - 1][0], `codigo.${ext}`);
    return `codigo.${ext}`;
  }

  // Nombre para una respuesta entera: el primer titulo, o el de la conversacion.
  function nombreDeRespuesta(texto, tituloConversacion) {
    const titulo = (/^#{1,6}\s+(.+)$/m.exec(texto) || [])[1];
    const base = (titulo || tituloConversacion || 'Respuesta de Alan').replace(/[*_`]/g, '');
    return limpiarNombre(base, 'Respuesta de Alan');
  }

  /*
   * Bloque ```documento que empieza en lineas[i]. Devuelve { titulo, contenido, fin, completo }:
   * fin = ultima linea del bloque, completo = si llego el ``` que lo cierra (mientras Alan
   * escribe, todavia no). Un bloque de codigo adentro (```python ... ```) no lo cierra.
   * Acepta las variantes que escriben los modelos: el titulo en la linea siguiente, o
   * "```documento / titulo / ```" con el documento debajo, fuera del bloque.
   * El contenido siempre empieza con "# <titulo>".
   */
  const ABRE_DOCUMENTO = /^\s*```\s*document[oa]?\b\s*(.*)$/i;
  const esDocumento = (linea) => ABRE_DOCUMENTO.test(linea);
  function hastaElCierre(lineas, desde) {
    const cuerpo = [];
    let profundidad = 0;
    for (let j = desde; j < lineas.length; j++) {
      const l = lineas[j];
      if (/^\s*```\s*$/.test(l)) {
        if (!profundidad) return { cuerpo, fin: j, completo: true };
        profundidad--;
      } else if (/^\s*```\S/.test(l)) profundidad++;
      cuerpo.push(l);
    }
    return { cuerpo, fin: lineas.length - 1, completo: false };
  }
  const sinMarcas = (s) => s.replace(/^#+\s*/, '').replace(/[*_`]/g, '').replace(/^["«]|["»]$/g, '').trim();
  function leerDocumento(lineas, i) {
    let titulo = sinMarcas(ABRE_DOCUMENTO.exec(lineas[i])[1].replace(/\.(docx|pdf|md|txt)$/i, ''));
    let { cuerpo, fin, completo } = hastaElCierre(lineas, i + 1);
    const conTexto = cuerpo.filter((l) => l.trim());
    if (completo && conTexto.length <= 1 && fin + 1 < lineas.length) {
      if (!titulo && conTexto.length) titulo = sinMarcas(conTexto[0]);
      ({ cuerpo, fin, completo } = hastaElCierre(lineas, fin + 1));
    }
    while (cuerpo.length && !cuerpo[0].trim()) cuerpo.shift();
    while (cuerpo.length && !cuerpo[cuerpo.length - 1].trim()) cuerpo.pop();
    // Sin titulo en la linea de apertura: el primer "# ..." o una primera linea corta suelta
    const primera = cuerpo[0] || '';
    if (!titulo && /^#\s+/.test(primera)) titulo = sinMarcas(primera);
    else if (!titulo && primera && primera.length <= 90 && !/^\s*([-*•|>]|\d+[.)])\s/.test(primera) && !/[.:]$/.test(primera)) {
      titulo = sinMarcas(primera);
      cuerpo.shift();
      while (cuerpo.length && !cuerpo[0].trim()) cuerpo.shift();
    }
    titulo = titulo || 'Documento';
    const empiezaConTitulo = /^#\s+/.test(cuerpo[0] || '');
    const contenido = (empiezaConTitulo ? cuerpo : [`# ${titulo}`, '', ...cuerpo]).join('\n');
    return { titulo: titulo.slice(0, 120), contenido, fin, completo };
  }

  // La respuesta entera con cada bloque documento reemplazado por su contenido (para guardarla).
  function expandirDocumentos(texto) {
    const lineas = texto.replace(/\r/g, '').split('\n');
    const salida = [];
    for (let i = 0; i < lineas.length; i++) {
      if (!esDocumento(lineas[i])) { salida.push(lineas[i]); continue; }
      const d = leerDocumento(lineas, i);
      salida.push('', d.contenido, '');
      i = d.fin;
    }
    return salida.join('\n');
  }

  // Tabla de Markdown que empieza en lineas[i] (| a | b | y debajo |---|---|): { filas, fin } o null.
  const celdas = (linea) => linea.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const SEPARADOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  function filasDeTabla(lineas, i) {
    if (!/^\s*\|.*\|/.test(lineas[i] || '') || !SEPARADOR.test(lineas[i + 1] || '')) return null;
    const filas = [celdas(lineas[i])];
    let j = i + 2;
    for (; j < lineas.length && /^\s*\|/.test(lineas[j]); j++) filas.push(celdas(lineas[j]));
    const ancho = filas[0].length;
    return { filas: filas.map((f) => Array.from({ length: ancho }, (_, k) => f[k] || '')), fin: j - 1 };
  }

  // Quita las marcas de Markdown (para .txt).
  function textoPlano(texto) {
    return expandirDocumentos(texto).replace(/\r/g, '').split('\n').map((linea) => {
      if (/^\s*```/.test(linea)) return null;
      if (SEPARADOR.test(linea) && linea.includes('-')) return null;
      if (/^\s*\|.*\|\s*$/.test(linea)) return celdas(linea).join('\t');
      if (/^\s*>\s?/.test(linea)) linea = linea.replace(/^\s*>\s?/, '');
      return linea.replace(/^#{1,6}\s+/, '').replace(/\*\*([^*\n]+?)\*\*/g, '$1').replace(/(^|[^*])\*([^\s*][^*\n]*)\*/g, '$1$2').replace(/`([^`\n]+)`/g, '$1');
    }).filter((l) => l !== null).join('\r\n');
  }

  // ---------- .docx ----------
  const escapar = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

  function corrida(texto, { negrita, cursiva, codigo, tamano, color } = {}) {
    const p = [];
    if (codigo) p.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>');
    if (negrita) p.push('<w:b/>');
    if (cursiva) p.push('<w:i/>');
    if (color) p.push(`<w:color w:val="${color}"/>`);
    if (tamano) p.push(`<w:sz w:val="${tamano}"/><w:szCs w:val="${tamano}"/>`);
    if (codigo && !tamano) p.push('<w:sz w:val="20"/>');
    return `<w:r>${p.length ? `<w:rPr>${p.join('')}</w:rPr>` : ''}<w:t xml:space="preserve">${escapar(texto)}</w:t></w:r>`;
  }

  // Negrita, cursiva y codigo dentro de una linea (las mismas marcas que muestra el chat).
  function corridas(texto, base = {}) {
    const salida = [];
    let ultimo = 0;
    for (const m of texto.matchAll(/(`[^`\n]+`|\*\*[^\n]+?\*\*|\*[^\s*][^\n*]*\*)/g)) {
      if (m.index > ultimo) salida.push(corrida(texto.slice(ultimo, m.index), base));
      const t = m[0];
      if (t.startsWith('`')) salida.push(corrida(t.slice(1, -1), { ...base, codigo: true }));
      else if (t.startsWith('**')) salida.push(...corridas(t.slice(2, -2), { ...base, negrita: true }));
      else salida.push(...corridas(t.slice(1, -1), { ...base, cursiva: true }));
      ultimo = m.index + t.length;
    }
    if (ultimo < texto.length) salida.push(corrida(texto.slice(ultimo), base));
    return salida;
  }

  const parrafo = (contenido, propiedades = '') => `<w:p>${propiedades ? `<w:pPr>${propiedades}</w:pPr>` : ''}${contenido}</w:p>`;
  const ESPACIO = '<w:spacing w:after="120" w:line="276" w:lineRule="auto"/>';

  const BORDE = (lado) => `<w:${lado} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`; // el orden de los elementos importa: Word rechaza el archivo si no es el del estandar
  function tablaDocx(filas, p) {
    const columnas = filas[0].length;
    const ancho = Math.floor(9070 / columnas); // ancho util de la hoja A4 con estos margenes
    const fila = (celdasFila, k) => {
      const encabezado = k === 0;
      const relleno = encabezado ? p.cabecera : k % 2 === 0 ? p.alterna : null;
      return `<w:tr>${encabezado ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${celdasFila.map((c) =>
        `<w:tc><w:tcPr><w:tcW w:w="${ancho}" w:type="dxa"/>${relleno ? `<w:shd w:val="clear" w:color="auto" w:fill="${relleno}"/>` : ''}</w:tcPr>`
        + parrafo(corridas(c, encabezado ? { negrita: true, color: p.textoCabecera } : {}).join('') || corrida(''), '<w:spacing w:before="60" w:after="60"/>') + '</w:tc>').join('')}</w:tr>`;
    };
    return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(BORDE).join('')}</w:tblBorders>`
      + `<w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>`
      + `<w:tblGrid>${'<w:gridCol w:w="' + ancho + '"/>'.repeat(columnas)}</w:tblGrid>`
      + filas.map((f, k) => fila(f, k)).join('') + '</w:tbl>' + parrafo('', ESPACIO);
  }

  function cuerpoDocx(texto, p, fecha) {
    const lineas = expandirDocumentos(texto).replace(/\r/g, '').split('\n');
    const salida = [];
    let conTitulo = false; // el primer "# ..." del documento va con el estilo Titulo de Word
    for (let i = 0; i < lineas.length; i++) {
      const linea = lineas[i];
      const tabla = filasDeTabla(lineas, i);
      if (tabla) {
        salida.push(tablaDocx(tabla.filas, p));
        i = tabla.fin;
        continue;
      }
      // "> nota": recuadro con el color de la plantilla (lineas seguidas, un solo recuadro)
      if (/^\s*>\s?/.test(linea)) {
        const juntas = [];
        for (; i < lineas.length && /^\s*>\s?/.test(lineas[i]); i++) juntas.push(lineas[i].replace(/^\s*>\s?/, ''));
        i--;
        salida.push(parrafo(juntas.map((l) => corridas(l).join('')).join('<w:r><w:br/></w:r>'),
          `<w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="${p.acento}"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="${p.nota}"/><w:spacing w:before="120" w:after="200"/><w:ind w:left="200" w:right="200"/>`));
        continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(linea)) {
        salida.push(parrafo('', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr><w:spacing w:after="120"/>'));
        continue;
      }
      if (/^\s*```/.test(linea)) {
        for (i++; i < lineas.length && !/^\s*```/.test(lineas[i]); i++) {
          salida.push(parrafo(corrida(lineas[i] || ' ', { codigo: true }),
            '<w:shd w:val="clear" w:color="auto" w:fill="EFEBE1"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="144" w:right="144"/>'));
        }
        salida.push(parrafo('', ESPACIO));
        continue;
      }
      if (!linea.trim()) continue;
      const titulo = /^(#{1,6})\s+(.*)$/.exec(linea);
      if (titulo) {
        const nivel = titulo[1].length;
        const estilo = nivel === 1 && !conTitulo && !salida.length ? 'Title' : `Heading${Math.min(nivel, 3)}`;
        salida.push(parrafo(corridas(titulo[2].replace(/\*\*/g, '')).join(''), `<w:pStyle w:val="${estilo}"/>`));
        // Debajo del titulo, la fecha en gris
        if (estilo === 'Title' && fecha) salida.push(parrafo(corrida(fecha, { color: '7F7F7F', tamano: 19 }), '<w:spacing w:before="0" w:after="320"/>'));
        if (estilo === 'Title') conTitulo = true;
        continue;
      }
      const item = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(linea);
      if (item) {
        const marca = item[1] ? '•' : `${item[2]}.`;
        salida.push(parrafo(corrida(`${marca}\t`) + corridas(item[3]).join(''),
          '<w:tabs><w:tab w:val="left" w:pos="360"/></w:tabs><w:spacing w:after="60"/><w:ind w:left="360" w:hanging="360"/>'));
        continue;
      }
      // Lineas seguidas forman un parrafo, con saltos de linea entre ellas (como en el chat)
      const juntas = [linea];
      while (i + 1 < lineas.length && lineas[i + 1].trim() && !/^\s*(```|#{1,6}\s|[-*•]\s|\d+[.)]\s|\||>)/.test(lineas[i + 1])) juntas.push(lineas[++i]);
      salida.push(parrafo(juntas.map((l) => corridas(l).join('')).join('<w:r><w:br/></w:r>'), ESPACIO));
    }
    return salida.join('');
  }

  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const fuente = (nombre) => `<w:rFonts w:ascii="${nombre}" w:hAnsi="${nombre}" w:cs="${nombre}"/>`;
  const estiloTitulo = (id, nombre, tamano, color, espacio, nivel, letra) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${nombre}"/>`
    + `<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/>${espacio}${nivel}</w:pPr>`
    + `<w:rPr>${fuente(letra)}${id === 'Title' ? '' : '<w:b/>'}<w:color w:val="${color}"/><w:sz w:val="${tamano}"/><w:szCs w:val="${tamano}"/></w:rPr></w:style>`;
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  // Encabezado: el titulo del documento, chico y a la derecha. Pie: "Pagina X de Y".
  const encabezado = (titulo) => `${XML}<w:hdr ${W}>${parrafo(corrida(titulo, { color: '8C8C8C', tamano: 17 }), '<w:jc w:val="right"/>')}</w:hdr>`;
  const campo = (instr) => `<w:fldSimple w:instr=" ${instr} "><w:r><w:rPr><w:color w:val="8C8C8C"/><w:sz w:val="17"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple>`;
  const pie = () => `${XML}<w:ftr ${W}>${parrafo(corrida('Página ', { color: '8C8C8C', tamano: 17 }) + campo('PAGE') + corrida(' de ', { color: '8C8C8C', tamano: 17 }) + campo('NUMPAGES'), '<w:jc w:val="center"/>')}</w:ftr>`;

  function partesDocx(texto, opciones = {}) {
    const p = plantillaDe(opciones.plantilla);
    const titulo = escapar(opciones.titulo || (/^#\s+(.+)$/m.exec(texto) || [])[1] || '').replace(/[*_`]/g, '');
    return {
      '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        + '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
        + '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>',
      '_rels/.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/_rels/document.xml.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>'
        + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>',
      'word/header1.xml': encabezado(titulo),
      'word/footer1.xml': pie(),
      'word/styles.xml': `${XML}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
        + `<w:docDefaults><w:rPrDefault><w:rPr>${fuente(p.texto)}<w:color w:val="262626"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="es-PY"/></w:rPr></w:rPrDefault>`
        + '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="288" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
        + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
        + estiloTitulo('Title', 'Title', 56, p.color, `<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="6" w:color="${p.acento}"/></w:pBdr><w:spacing w:after="60"/>`, '', p.titulos)
        + estiloTitulo('Heading1', 'heading 1', 32, p.color, '<w:spacing w:before="360" w:after="120"/>', '<w:outlineLvl w:val="0"/>', p.titulos)
        + estiloTitulo('Heading2', 'heading 2', 28, p.color, `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="2" w:color="${p.acento}"/></w:pBdr><w:spacing w:before="320" w:after="100"/>`, '<w:outlineLvl w:val="1"/>', p.titulos)
        + estiloTitulo('Heading3', 'heading 3', 24, p.acento === '777777' ? p.color : p.acento, '<w:spacing w:before="220" w:after="60"/>', '<w:outlineLvl w:val="2"/>', p.titulos)
        + '</w:styles>',
      'word/document.xml': `${XML}<w:document ${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>`
        + `${cuerpoDocx(texto, p, opciones.fecha)}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    };
  }

  // Zip sin comprimir ("stored"): alcanza para Word y no necesita bibliotecas.
  const TABLA_CRC = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xffffffff;
    for (const b of bytes) c = TABLA_CRC[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function zip(archivos) {
    const codificar = new TextEncoder();
    const partes = [];
    const central = [];
    let desplazamiento = 0;
    const ahora = new Date();
    const hora = (ahora.getHours() << 11) | (ahora.getMinutes() << 5) | (ahora.getSeconds() >> 1);
    const fecha = ((ahora.getFullYear() - 1980) << 9) | ((ahora.getMonth() + 1) << 5) | ahora.getDate();
    for (const [nombre, contenido] of Object.entries(archivos)) {
      const n = codificar.encode(nombre);
      const datos = codificar.encode(contenido);
      const crc = crc32(datos);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
      local.setUint16(10, hora, true); local.setUint16(12, fecha, true); local.setUint32(14, crc, true);
      local.setUint32(18, datos.length, true); local.setUint32(22, datos.length, true); local.setUint16(26, n.length, true);
      partes.push(local.buffer, n, datos);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint16(12, hora, true); c.setUint16(14, fecha, true); c.setUint32(16, crc, true);
      c.setUint32(20, datos.length, true); c.setUint32(24, datos.length, true); c.setUint16(28, n.length, true);
      c.setUint32(42, desplazamiento, true);
      central.push(c.buffer, n);
      desplazamiento += 30 + n.length + datos.length;
    }
    const largoCentral = central.reduce((s, p) => s + p.byteLength, 0);
    const fin = new DataView(new ArrayBuffer(22));
    const cantidad = Object.keys(archivos).length;
    fin.setUint32(0, 0x06054b50, true); fin.setUint16(8, cantidad, true); fin.setUint16(10, cantidad, true);
    fin.setUint32(12, largoCentral, true); fin.setUint32(16, desplazamiento, true);
    return new Blob([...partes, ...central, fin.buffer], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  // opciones: { plantilla: 'clasica' | 'moderna' | 'sencilla', titulo, fecha }
  const docx = (texto, opciones) => zip(partesDocx(texto, opciones));

  // Descarga un Blob o un texto con ese nombre.
  function descargar(contenido, nombre) {
    const ext = (/\.([a-z0-9]+)$/i.exec(nombre) || [])[1]?.toLowerCase() || '';
    const blob = contenido instanceof Blob ? contenido : new Blob([contenido], { type: `${TIPOS[ext] || 'text/plain'};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = nombre;
    document.body.append(enlace);
    enlace.click();
    enlace.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  window.Alan.archivos = { extensionDe, limpiarNombre, nombreDeCodigo, nombreDeRespuesta, esDocumento, leerDocumento,
    expandirDocumentos, filasDeTabla, docx, textoPlano, descargar, PLANTILLAS, fechaLarga };
})();
