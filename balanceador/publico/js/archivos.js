'use strict';
/*
 * archivos.js - Convierte lo que escribio Alan en un archivo para descargar.
 *
 * Todo pasa en el navegador (los nodos y el balanceador no cambian):
 *   codigo     el contenido de un bloque de codigo, con la extension de su lenguaje
 *   .docx      escritor propio: un zip sin comprimir con el XML minimo de Word
 *              (titulos, parrafos, listas, negrita, cursiva y codigo)
 *   .md .txt   el texto tal cual (en .txt sin las marcas de formato)
 *   PDF        lo hace la impresion del navegador ("Guardar como PDF"), ver chat.js
 *
 * window.Alan.archivos = { extensionDe, nombreDeCodigo, nombreDeRespuesta, docx, textoPlano, descargar }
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

  const extensionDe = (lenguaje) => EXTENSIONES[(lenguaje || '').toLowerCase()] || 'txt';

  // Nombre seguro para un archivo: sin barras ni caracteres que Windows no acepta.
  function limpiarNombre(nombre, porDefecto) {
    const limpio = (nombre || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
    return limpio && !/^\.+$/.test(limpio) ? limpio : porDefecto;
  }

  /*
   * Nombre para un bloque de codigo. Por orden: el que Alan puso junto al lenguaje
   * (```python calculadora.py), uno con la misma extension mencionado en el texto de
   * antes (`calculadora.py`), o "codigo.<ext>".
   */
  function nombreDeCodigo(lenguaje, indicado, textoAntes) {
    const ext = extensionDe(lenguaje);
    if (indicado && /\.[a-z0-9]+$/i.test(indicado)) return limpiarNombre(indicado.split(/[\\/]/).pop(), `codigo.${ext}`);
    if (ext === 'Dockerfile') return 'Dockerfile';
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

  // Quita las marcas de Markdown (para .txt).
  function textoPlano(texto) {
    return texto.replace(/\r/g, '').split('\n').map((linea) => {
      if (/^\s*```/.test(linea)) return null;
      return linea.replace(/^#{1,6}\s+/, '').replace(/\*\*([^*\n]+?)\*\*/g, '$1').replace(/(^|[^*])\*([^\s*][^*\n]*)\*/g, '$1$2').replace(/`([^`\n]+)`/g, '$1');
    }).filter((l) => l !== null).join('\r\n');
  }

  // ---------- .docx ----------
  const escapar = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

  function corrida(texto, { negrita, cursiva, codigo, tamano } = {}) {
    const p = [];
    if (codigo) p.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>');
    if (negrita) p.push('<w:b/>');
    if (cursiva) p.push('<w:i/>');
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

  function cuerpoDocx(texto) {
    const lineas = texto.replace(/\r/g, '').split('\n');
    const salida = [];
    for (let i = 0; i < lineas.length; i++) {
      const linea = lineas[i];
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
        const tamano = [36, 30, 26, 24, 22, 22][titulo[1].length - 1];
        salida.push(parrafo(corridas(titulo[2], { negrita: true, tamano }).join(''), '<w:keepNext/><w:spacing w:before="240" w:after="120"/>'));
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
      while (i + 1 < lineas.length && lineas[i + 1].trim() && !/^\s*(```|#{1,6}\s|[-*•]\s|\d+[.)]\s)/.test(lineas[i + 1])) juntas.push(lineas[++i]);
      salida.push(parrafo(juntas.map((l) => corridas(l).join('')).join('<w:r><w:br/></w:r>'), ESPACIO));
    }
    return salida.join('');
  }

  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  function partesDocx(texto) {
    return {
      '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
      '_rels/.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/_rels/document.xml.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
      'word/styles.xml': `${XML}<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
        + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="es-PY"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>',
      'word/document.xml': `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`
        + `${cuerpoDocx(texto)}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body></w:document>`,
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

  const docx = (texto) => zip(partesDocx(texto));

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

  window.Alan.archivos = { extensionDe, limpiarNombre, nombreDeCodigo, nombreDeRespuesta, docx, textoPlano, descargar };
})();
