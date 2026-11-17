'use strict';
/*
 * documentos.js - Saca el texto de un documento que el usuario adjunta en el chat.
 *
 * Todo pasa en el navegador: al balanceador solo llega el texto (los nodos no cambian).
 *   texto y codigo      .txt, .md, .csv, .json, .py, .js, .java, .sql, ... se leen tal cual
 *   .docx               lector propio: el .docx es un zip; se descomprime word/document.xml
 *                       con DecompressionStream y se toma el texto de cada parrafo
 *   .pdf                pdf.js (Mozilla, Apache 2.0), copiado en /vendor/pdfjs/ y cargado
 *                       recien cuando hace falta. Un PDF escaneado (solo imagenes) no tiene
 *                       texto: se avisa.
 *
 * window.Alan.leerDocumento(archivo) -> { nombre, texto, paginas }   (paginas: solo PDF)
 * Si no se puede leer, lanza un Error con un mensaje para mostrar al usuario.
 */
(() => {
  const MAX_BYTES = 20 * 1024 * 1024;
  const MAX_PAGINAS_PDF = 100;
  // Se leen tal cual: texto y codigo fuente (la misma lista que "accept" en index.html)
  const TEXTO = new Set(['txt', 'md', 'csv', 'json', 'xml', 'yaml', 'yml', 'html', 'css', 'js', 'ts', 'jsx', 'tsx', 'py', 'java',
    'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php', 'sql', 'sh', 'bat', 'ps1', 'dart', 'swift']);
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  const extension = (nombre) => (/\.([a-z0-9]+)$/i.exec(nombre) || [])[1]?.toLowerCase() || '';

  // ---------- .docx ----------
  // Busca un archivo dentro del zip leyendo el directorio central (al final del archivo).
  async function archivoDelZip(bytes, buscado) {
    const vista = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let fin = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (vista.getUint32(i, true) === 0x06054b50) { fin = i; break; }
    }
    if (fin < 0) throw new Error('no es un zip');
    const entradas = vista.getUint16(fin + 10, true);
    let p = vista.getUint32(fin + 16, true);
    const decodificar = new TextDecoder();
    for (let n = 0; n < entradas && p + 46 <= bytes.length; n++) {
      if (vista.getUint32(p, true) !== 0x02014b50) break;
      const metodo = vista.getUint16(p + 10, true);
      const comprimido = vista.getUint32(p + 20, true);
      const largoNombre = vista.getUint16(p + 28, true);
      const largoExtra = vista.getUint16(p + 30, true);
      const largoComentario = vista.getUint16(p + 32, true);
      const local = vista.getUint32(p + 42, true);
      const nombre = decodificar.decode(bytes.subarray(p + 46, p + 46 + largoNombre));
      if (nombre === buscado) {
        const inicio = local + 30 + vista.getUint16(local + 26, true) + vista.getUint16(local + 28, true);
        const datos = bytes.subarray(inicio, inicio + comprimido);
        if (metodo === 0) return datos;
        if (metodo !== 8) throw new Error('compresion desconocida');
        const flujo = new Blob([datos]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(flujo).arrayBuffer());
      }
      p += 46 + largoNombre + largoExtra + largoComentario;
    }
    return null;
  }

  async function textoDeDocx(archivo) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Este navegador no puede leer archivos de Word. Actualícelo o guarde el documento como PDF.');
    }
    let xml;
    try {
      xml = await archivoDelZip(new Uint8Array(await archivo.arrayBuffer()), 'word/document.xml');
    } catch {
      xml = null;
    }
    if (!xml) throw new Error('No se pudo abrir el archivo de Word. Puede estar dañado; ábralo en Word y guárdelo de nuevo.');
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(xml), 'application/xml');
    const parrafos = [];
    for (const p of doc.getElementsByTagNameNS(W, 'p')) {
      let linea = '';
      for (const nodo of p.getElementsByTagNameNS(W, '*')) {
        if (nodo.localName === 't') linea += nodo.textContent;
        else if (nodo.localName === 'tab') linea += '\t';
        else if (nodo.localName === 'br' || nodo.localName === 'cr') linea += '\n';
      }
      parrafos.push(linea);
    }
    return parrafos.join('\n');
  }

  // ---------- .pdf ----------
  let pdfjs = null;
  async function cargarPdfjs() {
    if (!pdfjs) {
      pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
    }
    return pdfjs;
  }

  async function textoDePdf(archivo) {
    let lib;
    try { lib = await cargarPdfjs(); } catch {
      throw new Error('No se pudo cargar el lector de PDF. Revise la conexión y vuelva a intentar.');
    }
    let pdf;
    try {
      pdf = await lib.getDocument({ data: new Uint8Array(await archivo.arrayBuffer()), isEvalSupported: false }).promise;
    } catch (e) {
      if (e && e.name === 'PasswordException') throw new Error('El PDF tiene contraseña. Quítele la contraseña y vuelva a adjuntarlo.');
      throw new Error('No se pudo abrir el PDF. Puede estar dañado; pruebe con otro archivo.');
    }
    const paginas = Math.min(pdf.numPages, MAX_PAGINAS_PDF);
    const partes = [];
    for (let n = 1; n <= paginas; n++) {
      const pagina = await pdf.getPage(n);
      const contenido = await pagina.getTextContent();
      let texto = '';
      for (const item of contenido.items) {
        texto += item.str || '';
        if (item.hasEOL) texto += '\n';
      }
      partes.push(texto);
    }
    pdf.destroy();
    return { texto: partes.join('\n\n'), paginas: pdf.numPages };
  }

  // ---------- Entrada ----------
  async function leerDocumento(archivo) {
    const ext = extension(archivo.name);
    if (archivo.size > MAX_BYTES) throw new Error('El archivo supera los 20 MB. Adjunte uno más liviano.');
    let texto;
    let paginas = null;
    if (ext === 'pdf') ({ texto, paginas } = await textoDePdf(archivo));
    else if (ext === 'docx') texto = await textoDeDocx(archivo);
    else if (TEXTO.has(ext)) texto = await archivo.text();
    else if (ext === 'doc') throw new Error('Los archivos .doc antiguos no se pueden leer. Guárdelo como .docx o PDF y vuelva a adjuntarlo.');
    else throw new Error('Ese tipo de archivo no se puede adjuntar. Use PDF, Word (.docx), texto o código fuente.');

    texto = texto.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!texto) {
      throw new Error(ext === 'pdf'
        ? 'El PDF no tiene texto que se pueda leer: parece un escaneo o una imagen.'
        : 'El documento está vacío.');
    }
    return { nombre: archivo.name, texto, paginas };
  }

  window.Alan = Object.assign(window.Alan || {}, { leerDocumento });
})();
