'use strict';
/*
 * Persistencia en archivos, sin base de datos. Todo vive en la carpeta de datos del
 * balanceador (los nodos no guardan nada, RNF-11).
 */

const fs = require('fs');
const path = require('path');
const { log } = require('./log');

function leerJson(ruta, porDefecto) {
  let texto;
  try {
    texto = fs.readFileSync(ruta, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return porDefecto;
    throw e;
  }
  return JSON.parse(texto);
}

// Escritura atomica: se escribe a un temporal y se renombra, asi un corte de luz o un
// cierre a mitad de la escritura nunca deja el archivo por la mitad.
function escribirJson(ruta, objeto) {
  fs.mkdirSync(path.dirname(ruta), { recursive: true });
  const temporal = `${ruta}.${process.pid}.tmp`;
  fs.writeFileSync(temporal, JSON.stringify(objeto, null, 1));
  // En Windows el renombrado puede fallar un instante si un antivirus tiene abierto el archivo.
  for (let intento = 1; ; intento++) {
    try {
      fs.renameSync(temporal, ruta);
      return;
    } catch (e) {
      if (intento >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * intento);
    }
  }
}

// Agrega una linea JSON a un archivo .jsonl. No frena al que llama: si falla, queda en el log.
// Las escrituras de un mismo archivo van una detras de otra, asi las lineas quedan en el
// orden en que se pidieron aunque dos consultas terminen casi a la vez.
const escrituras = new Map(); // ruta -> promesa de la ultima escritura pedida
function agregarLinea(ruta, objeto) {
  const linea = JSON.stringify(objeto) + '\n';
  const escritura = (escrituras.get(ruta) || Promise.resolve())
    .then(() => fs.promises.mkdir(path.dirname(ruta), { recursive: true }))
    .then(() => fs.promises.appendFile(ruta, linea))
    .catch((e) => log(`ERROR: no se pudo escribir en ${ruta}: ${e.message}`));
  escrituras.set(ruta, escritura);
}

module.exports = { leerJson, escribirJson, agregarLinea };
