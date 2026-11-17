'use strict';

function log(...partes) {
  console.log(`[${new Date().toISOString()}] ${partes.join(' ')}`);
}

module.exports = { log };
