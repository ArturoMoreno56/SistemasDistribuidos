'use strict';
/*
 * Error con estado HTTP. "codigo" es para el programa (la web decide que hacer con el) y
 * "message" es el texto que la web le muestra al usuario. Lo convierte en respuesta JSON el
 * manejador de errores (middlewares/errores.js).
 */

class ErrorHttp extends Error {
  constructor(estadoHttp, codigo, mensaje, cabeceras = {}) {
    super(mensaje);
    this.estadoHttp = estadoHttp;
    this.codigo = codigo;
    this.cabeceras = cabeceras;
  }
}

module.exports = { ErrorHttp };
