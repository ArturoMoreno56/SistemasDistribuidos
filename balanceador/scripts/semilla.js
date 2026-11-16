'use strict';
/*
 * semilla.js - Crea los 3 usuarios de prueba con conversaciones de ejemplo (RF-02).
 *
 * El balanceador la ejecuta solo la primera vez que arranca sin usuarios.
 * A mano:
 *   node scripts/semilla.js               agrega los usuarios que falten (no toca a los que ya estan)
 *   node scripts/semilla.js --reiniciar   BORRA usuarios y conversaciones y los crea de nuevo
 *
 * Para cambiar nombres o contrasenas: editar USUARIOS y ejecutar con --reiniciar.
 * Las contrasenas se guardan con hash (scrypt); este archivo es el unico lugar donde
 * figuran en claro, y son solo para la demo.
 */

const fs = require('fs');
const path = require('path');
const cfg = require('../src/config');
const auth = require('../src/auth');
const conversaciones = require('../src/conversaciones');

const USUARIOS = [
  { usuario: 'arturo', nombre: 'Arturo', clave: 'arturo123' },
  { usuario: 'ariel', nombre: 'Ariel', clave: 'ariel123' },
  { usuario: 'guillermo', nombre: 'Guillermo', clave: 'guillermo123' },
];

// Conversaciones de ejemplo: [pregunta del usuario, respuesta de Alan]
const EJEMPLOS = {
  arturo: [
    {
      titulo: 'Qué es la tolerancia a fallos',
      pares: [
        ['¿Qué es la tolerancia a fallos en un sistema distribuido?',
          'Con mucho gusto, señor Arturo. La tolerancia a fallos es la capacidad de un sistema de seguir prestando servicio aunque alguno de sus componentes deje de funcionar. En lugar de depender de un único equipo, el trabajo se reparte entre varios, de modo que la caída de uno no interrumpe al resto.'],
        ['¿Y cómo se detecta que un nodo se cayó?',
          'Una técnica habitual, señor, es la de los latidos: cada nodo envía una señal breve a intervalos regulares. Si esa señal deja de llegar durante un tiempo convenido, el coordinador lo da por caído y deja de enviarle trabajo.'],
      ],
    },
    {
      titulo: 'Lista para la defensa del proyecto',
      pares: [
        ['Armame una lista corta de lo que tengo que llevar a la defensa del proyecto.',
          'Por supuesto, señor. Le sugiero lo siguiente:\n\n1. La computadora portátil con el cargador.\n2. Un video de respaldo de la demostración.\n3. Las diapositivas en una memoria USB.\n4. Los resultados de las mediciones impresos.\n\nSi lo desea, puedo ayudarle a ensayar la presentación.'],
      ],
    },
  ],
  ariel: [
    {
      titulo: 'Diferencia entre proceso e hilo',
      pares: [
        ['¿Cuál es la diferencia entre un proceso y un hilo?',
          'Permítame explicarlo, señor Ariel. Un proceso es un programa en ejecución con su propia memoria, aislada de los demás. Un hilo es una línea de ejecución dentro de un proceso: varios hilos comparten la memoria del proceso al que pertenecen, lo que los hace más livianos, aunque exige cuidado al acceder a los mismos datos.'],
      ],
    },
    {
      titulo: 'Receta sencilla para la cena',
      pares: [
        ['Recomendame algo rápido para cenar con pocos ingredientes.',
          'Con gusto, señor. Una tortilla de papas resulta apropiada: solo requiere papas, huevos, cebolla, aceite y sal. Se prepara en unos veinticinco minutos y admite acompañarse con una ensalada sencilla.'],
      ],
    },
  ],
  guillermo: [
    {
      titulo: 'Para qué sirve un balanceador de carga',
      pares: [
        ['¿Para qué sirve un balanceador de carga?',
          'Con mucho gusto, señor Guillermo. Un balanceador de carga recibe las solicitudes de los usuarios y las reparte entre varios servidores, de modo que ninguno quede sobrecargado mientras otros permanecen ociosos. Además, si un servidor deja de responder, dirige el trabajo a los restantes.'],
        ['¿Qué criterio usa para repartir?',
          'Depende de la estrategia elegida, señor. Las más habituales son el turno rotativo, que asigna por orden; la de menos conexiones, que elige al servidor menos ocupado; y la ponderada, que tiene en cuenta la capacidad de cada equipo.'],
      ],
    },
    {
      titulo: 'Correo para pedir una prórroga',
      pares: [
        ['Redactá un correo corto pidiendo una prórroga de dos días para una entrega.',
          'Aquí tiene una propuesta, señor:\n\n**Asunto:** Solicitud de prórroga\n\nEstimado profesor:\n\nMe dirijo a usted para solicitar una prórroga de dos días en la entrega del trabajo, debido a un inconveniente técnico que ya estamos resolviendo. Agradezco de antemano su comprensión.\n\nAtentamente,\nGuillermo'],
      ],
    },
  ],
};

function crearEjemplos(usuario) {
  const dia = 24 * 3600 * 1000;
  (EJEMPLOS[usuario] || []).forEach((ejemplo, indice) => {
    const inicio = Date.now() - (indice + 1) * dia;
    const mensajes = [];
    ejemplo.pares.forEach(([pregunta, respuesta], i) => {
      mensajes.push({ rol: 'usuario', texto: pregunta, fecha: new Date(inicio + i * 120000).toISOString() });
      mensajes.push({ rol: 'asistente', texto: respuesta, fecha: new Date(inicio + i * 120000 + 8000).toISOString(), ejemplo: true });
    });
    conversaciones.crear(usuario, { titulo: ejemplo.titulo, creada: new Date(inicio).toISOString(), mensajes });
  });
}

// Devuelve los usuarios creados en esta ejecucion.
async function sembrar({ reiniciar = false } = {}) {
  if (reiniciar) {
    fs.rmSync(path.join(cfg.dirDatos, 'conversaciones'), { recursive: true, force: true });
    fs.rmSync(path.join(cfg.dirDatos, 'usuarios.json'), { force: true });
    auth.cargarUsuarios();
  }
  const lista = [...auth.listarUsuarios()];
  const creados = [];
  for (const u of USUARIOS) {
    if (lista.some((x) => x.usuario === u.usuario)) continue;
    lista.push(await auth.crearRegistroUsuario(u));
    creados.push(u);
  }
  if (creados.length > 0) {
    auth.guardarUsuarios(lista);
    for (const u of creados) crearEjemplos(u.usuario);
  }
  return creados;
}

module.exports = { sembrar, USUARIOS };

if (require.main === module) {
  sembrar({ reiniciar: process.argv.includes('--reiniciar') }).then((creados) => {
    if (creados.length === 0) {
      console.log('Los usuarios de prueba ya existian. No se cambio nada. (Con --reiniciar se borran y se crean de nuevo.)');
      return;
    }
    console.log(`Usuarios creados en ${cfg.dirDatos}:`);
    for (const u of creados) console.log(`  usuario: ${u.usuario.padEnd(10)} contrasena: ${u.clave}`);
  }).catch((e) => { console.error(`No se pudo crear los usuarios: ${e.message}`); process.exit(1); });
}
