# Avance del proyecto Alan

Registro de lo hecho, lo probado y lo que sigue. Actualizar al cerrar cada sesion de trabajo.

Descripcion completa del proyecto (para armar la documentacion final): `docs/DESCRIPCION_PROYECTO.md`. Guia general del repositorio: `README.md` en la raiz.

## 16/12/2026 (tarde) - Nodos en Linux

- `nodo/scripts/instalar-nodo-linux.sh` y `nodo/iniciar-nodo.sh`: cualquier equipo Linux (x86_64 o ARM64) puede ser nodo. Compila llama.cpp b11714 desde el codigo (no hay binarios CUDA para Linux), con las mismas opciones que `INSTALAR.bat` mas `--servicio` (systemd). Detalle en README, seccion 6b.
- Probado en un contenedor Ubuntu 24.04 con backend cpu: instalacion completa (5,5 min), segunda ejecucion sin recompilar ni volver a verificar, y balanceador + nodo + consulta real a Alan. **Falta probarlo con CUDA y en ARM64.**

## 16/12/2026 - README, carpetas ordenadas y nodos sin Tailscale (agente 1.2.1)

- `README.md` en la raiz para quien recibe el repositorio (el docente lo pidio; el repo pasa a publico): que es (proyecto del curso), guia rapida para armarlo en casa, estructura, modulos y como se conectan, instalacion con y sin Tailscale, los .bat, configuracion, Alan, como agregar modelos, credenciales, pruebas, problemas frecuentes y como publicar la web (Tailscale Funnel, Cloudflare Tunnel, playit + Caddy, puerto del router).
- Carpetas: los scripts del nodo pasan a `nodo/scripts/` (en `nodo/` quedan los .bat, `agente.js` y `LEEME.txt`); `Caddyfile` y `alan-balanceador.service` a `balanceador/despliegue/`; `DESCRIPCION_PROYECTO.md` a `docs/`.
- Sin Tailscale: `INSTALAR.bat --sin-tailscale` (red local). IP de la interfaz con puerta de enlace o `IP_NODO`, id = nombre del equipo, firewall para `LocalSubnet`, se recuerda en `config.json` (`"red": "local"`; `--con-tailscale` lo quita). `config.json` guarda la IP en `ip`.
- Agente 1.2.1: toma la IP de `IP_NODO`, `ip` o `ipTailscale` de `config.json`, o Tailscale; `metricas-gpu.ps1` desde `scripts/`.
- Probado: 46 pruebas del balanceador bien; arranque del README con base temporal y un nodo simulado (login, chat en streaming); deteccion de la IP local en pcarturomesa (192.168.100.7); sintaxis de los .ps1 y del .sh. **No probado:** una instalacion completa con `--sin-tailscale` en un nodo real.
- Al actualizar cada nodo: `git pull` y volver a abrir `iniciar-nodo.bat`. Si un `INSTALAR-FLEXIBLE.bat` viejo hace el `git pull` que mueve los scripts, la primera vez falla al buscar `instalar.ps1`: volver a hacer doble clic.

## 18/11/2026 (tarde) - Flexibles: ceder por ocupacion (balanceador 0.12.2)

- Ariel paso su nodo a flexible con `INSTALAR-FLEXIBLE.bat`. Probado con su RX 9060 XT sola en el cluster: primer pedido del avanzado 26,9 s (cambio ~23 s), despues 0,5 s a 18,9 t/s; vuelta al rapido ~12 s.
- Visto en uso real: con la 3060 en el rapido, los dos flexibles pasaron al avanzado (uno por pedido, otro por cola de 15 s) y quedaron 5 min sin trabajo mientras el rapido iba solo a la 3060 (sin cola, por eso no se sumaban).
- Regla nueva: un flexible libre cuyo modelo nadie pidio en `cederTrasMs` (60 s) pasa a un modelo con al menos `ocupacionParaSumar` (0.5) de sus slots ocupados, sin esperar cola. La vuelta al modelo de siempre no ocurre si sin el nodo su modelo actual queda con la mitad o mas de los slots ocupados (si no, ida y vuelta entre las dos reglas: lo mostro la prueba).
- 46 pruebas (nueva: "libre y con un modelo que nadie pide, pasa al modelo que tiene los slots ocupados").

## 18/11/2026 (noche) - Nodo flexible con un doble clic

- `nodo/INSTALAR-FLEXIBLE.bat` (+ `flexible.ps1`): git pull, cierra el nodo, `instalar-nodo.sh --flexible` y lo vuelve a abrir. Probado de punta a punta en la PC de Arturo: 85,6 y 44,8 t/s medidos, nodo de vuelta en el cluster.
- `instalar-nodo.sh`: los archivos de mas de 300 MB se bajan en 8 partes a la vez (`curl -r`), con avance y retomando cada parte si se corta. Probado con el zip de llama.cpp: cortado a los 4 s (98 de 147 MiB) y retomado, sha256 identico al original.
- Para Ariel: `git pull` (o directamente el .bat, que ya hace el pull) y doble clic en `nodo\INSTALAR-FLEXIBLE.bat`.

## 18/11/2026 (noche) - Frontend ordenado por vista (balanceador 0.12.1)

Pedido de Arturo: ordenar el CSS y el JS de las vistas en carpetas. Los HTML ya no tenian codigo (la politica de contenido no lo permite), pero habia un solo `estilos.css` de 1340 lineas y todo el JS en una carpeta.
- `publico/vistas/` (las 6 paginas), `css/base.css` + `css/vistas/<vista>.css`, `js/comun/`, `js/vistas/`, `js/chat/`. Mapa en `balanceador/LEEME.txt` (CARPETAS).
- El CSS se repartio con un script: cada regla va a la vista cuya clase exige (si la clase solo existe en esa vista) o a `base.css`. Se revisaron los casos en que el orden de la cascada podia cambiar (ninguno cambia el resultado).
- Verificado con capturas de las 6 paginas (y el chat con conversacion, menu de opciones y selector de modelo), en claro y oscuro, a 1280 y 375 px, antes y despues: iguales pixel a pixel salvo lo que cambia solo (graficos y horas en Nodos). 45 pruebas.
- Formulas: tambien se reconocen con espacios dentro de los `$` cuando tienen simbolos de LaTeX o son una letra (`$ A = \pi r^2 $`, como las escribe el 14B); "cuesta $5 y $10" sigue siendo texto.

## 18/11/2026 (tarde) - Nodos flexibles y formulas en el chat (balanceador 0.12.0, agente 1.2.0)

Pedido de Arturo: que la 5060 Ti no quede solo para Alan avanzado (el avanzado no era distribuido y el rapido perdia la GPU mas rapida). Ahora un nodo de 16 GB es **flexible**: atiende el rapido y carga el avanzado cuando se pide.

- Instalador `--flexible`: descarga, verifica y mide los modelos que entran en la GPU (`modelosFlexibles` en `config.json`). Probado en la PC de Arturo: 85,6 t/s (7B, 4 slots) y 44,9 t/s (14B, 2 slots).
- Agente 1.2.0: anuncia `modelosPosibles` y `modeloBase`; obedece `orden: cambiar_modelo` en la respuesta al latido (cierra y abre llama-server con el otro modelo).
- Balanceador: reglas de cambio en `balanceo.service.js` (detalle en `DESCRIPCION_PROYECTO.md`, seccion 6.5, y en `balanceador/LEEME.txt`). Claves nuevas en `config/balanceador.json`: `minimoEnModeloMs`, `volverAlBaseTrasMs`, `escalarTrasMs`, `maxCambioModeloMs`. `/api/modelos` informa `bajoDemanda`; `/api/estado`, `modelosPosibles`, `modeloBase` y `cambio` de cada nodo.
- Web: tarjeta "flexible" y "Cambiando a ..." en Nodos, eventos "Cambio de modelo"; en el chat "Se prepara al pedirlo" y "Preparando Alan avanzado..." mientras espera; en la prueba de carga "(se carga al pedirlo)".
- Probado con la 5060 Ti real y un balanceador de prueba: rapido 0,4 s; primer avanzado 9,1 s (cambio 8,5 s); avanzado cargado 0,1 s; vuelta al rapido con el nodo libre 5,3 s; respuesta larga del rapido + pedido del avanzado: la larga termino entera y despues cambio (el avanzado espero 16 s); sin pedidos, volvio solo al rapido. Prueba automatica nueva con nodos simulados (un nodo que no es el ultimo de su modelo cambia enseguida y la respuesta que tenia sigue en otro, sin repetir): 45 pruebas.
- Formulas: KaTeX 0.16.11 + mhchem (MIT, `publico/vendor/katex/`, sha1 del paquete verificado con npm) en salida MathML. El prompt pide LaTeX (`$...$`, `$$...$$`, `\ce{}`). Probado en Edge con el 14B real: cuadratica, gravitacion y combustion del metano con sus simbolos, sin errores de consola, sin desborde a 375 px. En Word quedan como texto LaTeX.
- Pendiente: reinstalar el nodo de Ariel con `INSTALAR.bat --flexible` y probar el cambio en la RX 9060 XT (Vulkan).

## 18/11/2026 (cierre) - Estado actual del sistema

### Estado revisado en el servidor

- Balanceador **0.11.0** (commit `65d04c6`) activo en `alan-balanceador` (100.81.231.29) como servicio de systemd, sin reinicios inesperados ni errores en el log. Base con esquema 3 (`usuarios.instrucciones`).
- Nodos conectados: solo el **nodo 1** (pcarturomesa, RTX 5060 Ti, agente 1.1.1), sirviendo **Alan avanzado** (Qwen3 14B, 2 slots, 44,9 t/s), `listo`. Ningun nodo rechazado.
- **Alan rapido (Qwen2.5 7B): 0 nodos.** El nodo 2 (pc-ariel, RX 9060 XT) esta apagado y el nodo 3 (RTX 3060 de Guillermo) tampoco esta conectado.
- Ultima consulta real: avanzado, primer token 1,1 s, respuesta en 5,6 s, 43,6 t/s.
- 44 pruebas automaticas del balanceador bien.

### Problema detectado, sin arreglar

- El chat tiene **Alan rapido como modelo por defecto**. Hoy no lo atiende ningun nodo: quien escribe sin cambiar el selector recibe "sin nodos" hasta elegir Alan avanzado. Arreglo propuesto: si el modelo elegido no tiene nodos, elegir solo uno que si tenga (como ya hace la pagina de prueba de carga). Se resuelve tambien encendiendo el nodo 2 o el 3.

### Lo que todavia no se probo

- Alan rapido (7B) con los cambios del 17 y 18/11: documentos en tarjeta, guia de documentos, instrucciones del perfil, continuacion a mitad.
- Abrir los .docx en Word por automatizacion (en esta PC Word se cuelga); se verificaron con python-docx.
- Medicion con 1 nodo y apagar un nodo en vivo con los 3 nodos reales conectados.

### Pendientes vigentes (reemplaza las listas de las entradas anteriores)

1. Encender los nodos 2 y 3 y correr las mediciones con 1, 2 y 3 nodos (`evaluacion/carga.js --etiqueta N-nodos`), y la caida en vivo de un nodo (demo, puntos 3 y 4).
2. Elegir el modelo de la nube y correr `evaluacion/comparacion.js` (RF-36).
3. Modelo por defecto del chat cuando no tiene nodos (ver arriba).
4. Decidir si queda el modelo avanzado: hoy solo lo atiende el nodo 1, y ese nodo ya no suma al 7B (CLAUDE.md, seccion 14).
5. Decidir si se aplica la gramatica contra el desvio al chino.
6. Decidir si entra la parte multiagente (Red de Contratos) o va a fuera de alcance.
7. Red: el puerto 3000 del servidor tambien responde en la red local (ufw inactivo) y existe el acceso publico por playit + Caddy. Si se mantiene, cambiar las claves de prueba antes de compartir el enlace.
8. Cambiar la clave no cierra las sesiones abiertas (la cookie no depende de la clave). Aceptable para el MVP.
9. Documentacion final (a partir de `DESCRIPCION_PROYECTO.md`) y ensayo de la demo con video de respaldo.

## 18/11/2026 - Prueba de carga desde la web (balanceador 0.11.0)

- Pagina /carga (boton "Prueba de carga" en Nodos): usuarios a la vez (1-32), preguntas por usuario (1-10), modelo, largo de cada respuesta (200/400/800 tokens) y preguntas de prueba (las 16 de evaluacion/preguntas.json marcadas por defecto, con insignia corta/larga, y propias, una por linea).
- Las consultas van por el mismo camino que el chat (asignar, cola, inferencia, reintento y continuacion a mitad); no guardan conversaciones ni entran en Consumo. Una prueba a la vez (409), se puede detener (cancela las consultas en los nodos).
- Resultado en vivo cada 1 s: progreso, consultas correctas y errores, t/s del cluster, primer token y respuesta completa (mediana y p95), cola maxima, nodos ahora (en curso / slots, carga relativa), reparto por nodo y ultimas consultas.
- Probado con el 14B real: 4 usuarios x 2 preguntas cortas, 8/8 en 18,9 s, 71 t/s del cluster (2 slots), primer token mediana 3,7 s (cola 2), 42 t/s por consulta. 44 pruebas automaticas.

## 18/11/2026 - Perfil (balanceador 0.10.0)

- Pagina /perfil (el nombre de la barra, con su inicial, lleva ahi): nombre y usuario; tema claro, oscuro o el del sistema; instrucciones propias para Alan; cambio de clave con la actual, errores al salir del campo.
- Instrucciones por usuario: columna usuarios.instrucciones (migracion 3). El prompt lleva primero las reglas de Alan para todos y despues las del usuario, que mandan en idioma, tono y estilo (no en el formato de codigo y documentos). Probado con el 14B: con "Hablame en ingles" respondio "Good evening, señor Arturo..." en ingles y en personaje.
- 43 pruebas (perfil: instrucciones en el prompt solo del duenio, limites, clave vieja deja de servir, sesion abierta sigue).

## 18/11/2026 - Chat: selector, buscador, tema, opciones y documentos (balanceador 0.9.0)

- Selector de modelo propio: boton con punto de estado y lista con nombre, resumen y equipos que lo atienden ("No disponible" en rojo). Teclado: flechas, Inicio/Fin, Enter, Escape.
- Buscador de conversaciones en la lista: titulos y texto de los mensajes, con el trozo encontrado debajo del titulo; "Limpiar busqueda" si no hay nada.
- Tema claro u oscuro: boton sol/luna en la barra de todas las paginas; se recuerda en el navegador y se aplica antes de pintar (tema.js). Los graficos de Nodos cambian de colores al momento.
- "Eliminar conversacion" paso a un menu "Opciones" con "Documentos de este chat": los creados por Alan y los enviados por el usuario, cada uno con "Abrir" (vista previa y descarga) y "Editar con Alan" (queda adjunto para pedir cambios; Alan devuelve el documento completo modificado, segun la guia de documentos).
- Probado en Edge con el 14B real: acta con tabla de acuerdos, editada con "Agrega un punto sobre el modelo avanzado y hazla mas formal" (182 -> 210 palabras, las dos versiones en la lista), busqueda, tema y 375 px sin desborde ni errores. 42 pruebas automaticas.

## 18/11/2026 - Respuestas sin cortes y documentos con plantillas (balanceador 0.8.0)

- Corte a mitad de una respuesta: ya no es un error. La respuesta sigue en otro nodo del mismo modelo o en el mismo cuando se recupera (hasta 30 s): lo escrito va como ultimo mensaje del asistente y llama-server lo continua ("prefill", verificado en b11714: siguio desde "Tie" con "rra..."). Prueba real: se mato llama-server del nodo 1 a los 8 s de un informe del 14B; el agente lo reinicio, el balanceador espero y la respuesta termino sola en 43 s, sin repetir texto y sin error (2 intentos).
- Largo maximo: se pide la continuacion hasta 2 veces mientras entre en el contexto. Pruebas nuevas con nodos simulados (el simulado ahora continua respuestas como llama-server): 41.
- Documentos: indicador "Alan esta redactando «titulo» · N palabras" mientras se escribe y la tarjeta al terminar. Plantillas Clasica, Moderna y Sencilla (Word y PDF): encabezado, pie con "Pagina X de Y", fecha, tablas con color y filas alternas, recuadros "> nota". Vista previa en hoja blanca con la plantilla elegida.
- Guia de documentos para Alan (`guiaDocumentos`): estructura por tipo (informe, carta, CV, acta, plan, propuesta), redaccion, formato, largo y como editar un documento adjunto. Va solo cuando el pedido habla de documentos y si entra en el contexto.
- Aviso "Alan se actualizo" con boton para recargar cuando cambia la version del balanceador (la causa probable de que el primer documento se viera como codigo: la pagina abierta desde antes de publicar).

## 17/11/2026 (noche) - Documentos como Claude o Gemini

- Pedido de Arturo: que "crear documentos" no sea descargar el texto de la respuesta, sino que Alan cree el documento aparte, como Claude o Gemini.
- El prompt le pide a Alan escribir los documentos (informes, cartas, planes, actas, CV...) en un bloque ```documento <titulo>```, con una frase antes y una despues. Probado con el 14B: 3 de 3 pedidos de documento con el formato exacto, y las preguntas comunes y el codigo sin bloque. (El 7B no se pudo probar: el nodo de Ariel estaba apagado; el lector acepta las variantes de formato que se vieron en la primera version del prompt.)
- Chat: el documento se ve como una tarjeta (icono, titulo, palabras y paginas; "Redactando... N palabras" mientras llega). "Abrir" muestra la vista previa como hoja con Word, PDF, Markdown o texto; el otro boton baja el Word directo. Las respuestas con documento no muestran "Descargar como documento" (lo hace la tarjeta).
- Word: estilos Titulo y Titulo 1 a 3 (panel de navegacion de Word), tablas con encabezado, raya horizontal. Tablas de Markdown tambien en el chat, la vista previa y el PDF. Verificado con python-docx (estilos y celdas); Word por automatizacion no abre en esta PC (se cuelga tambien con archivos de la version anterior).
- `max_tokens` dinamico: hasta 2048 si entra en el contexto (un informe de 2 paginas no entraba en 700), minimo 700 (`reservaRespuesta`). Cambia el peso de las consultas en el balanceo (todas suben igual) y el limite de la comparacion con la nube. Balanceador 0.7.0, 39 pruebas.
- Arreglado de paso: en la vista previa los parrafos salian mas chicos y grises que las listas (heredaban el estilo de los textos del dialogo). Nombre de archivo del codigo tambien desde un comentario en la primera linea (`# ordenar.py`), lo que hacia el 14B.
- Prueba completa: balanceador local + llama-server real (14B) + Edge sin ventana: tarjeta "Redactando" a los 9 s, documento de 326 palabras en 15 s, tabla en la vista previa y en el .docx, sin errores en la consola, sin desborde a 375 px.

## 17/11/2026 (noche) - Segundo modelo: Alan avanzado (Qwen3 14B)

- `cluster.json` tiene una lista `modelos`: `rapido` (Qwen2.5 7B, el de siempre) y `avanzado` (`bartowski/Qwen_Qwen3-14B-GGUF`, Q4_K_M, 9,0 GB, sha256 verificado). Cada nodo sirve uno: los dos juntos no entran en 16 GB.
- Instalador: `--modelo <id>` (sin la opcion, el que ya tenia el nodo). Revisa la VRAM minima del modelo (15 GB) y limita los slots (2 para el 14B). Los campos viejos de `cluster.json` (`modeloArchivo`...) siguen, para los nodos que no actualicen.
- Balanceador 0.6.0: acepta cualquier modelo de la lista, cada consulta va solo a un nodo de su modelo (las 3 estrategias), `GET /api/modelos`, modelo en la respuesta, en Consumo (columna nueva) y en las tarjetas de Nodos. Prueba automatica nueva (39).
- Chat: selector de modelo junto a adjuntar y aclaracion debajo de la caja con el avanzado ("mas lento y menos equipos"); "(no disponible)" y aviso en rojo si no hay ningun nodo. Revisado en el navegador (claro, oscuro, 375 px).
- Nodo 1 (pcarturomesa, 5060 Ti) pasado al 14B: llama-bench 45,1 t/s (el 7B daba 85,6), 12,2 GB de VRAM con 2 slots, 42 t/s cada una con 2 a la vez. Sin razonamiento visible ni caracteres chinos en las pruebas; resolvio bien una cuenta de horas que el 7B suele errar.
- Descarga: una sola conexion a Hugging Face iba a 0,4 MB/s; en 8 partes en paralelo, 9 GB en unos 4 minutos.
- Publicado en el servidor (0.6.0, esquema 2 de la base aplicado). Con el cluster real: rapido -> nodo 2 (36 t/s, primer token 0,15 s), avanzado -> nodo 1 (44 t/s, primer token 1,3 s). A la misma pregunta (ano bisiesto) el 7B mezclo un dato falso ("11 minutos y 14 segundos que se suma") y el 14B respondio bien.

## 17/11/2026 (noche) - Estrategias de balanceo intercambiables (RF-27)

- Tres estrategias en `balanceo.service.js`: `carga-relativa` (la de siempre), `menos-conexiones` (menos consultas en curso, sin mirar la velocidad) y `round-robin` (por turno). Todas respetan slots, cola, reintento y penalizacion.
- Se elige en `config/balanceador.json` y se cambia en marcha desde `/nodos` (selector "Balanceo", con la explicacion de cada una) o con `PUT /api/balanceo/estrategia`. El cambio queda en los eventos ("Todo el cluster"). `/api/estado` informa la estrategia. Balanceador 0.5.0.
- `carga.js --estrategia <x>` y `--comparar` (la misma carga con las tres y una tabla final; guarda `estrategias-*.json` y `.md`).
- Prueba automatica nueva (38): round-robin alterna simA/simB; con menos-conexiones la segunda consulta va al nodo lento aunque el rapido tenga lugar; con carga relativa va al rapido.
- Probado con 3 nodos simulados a la velocidad de los reales (12 x 2): funciona de punta a punta; carga relativa no le mando ninguna consulta larga al nodo lento y round-robin le mando 2. El simulador no baja la velocidad con varias consultas a la vez, asi que las diferencias de tiempo solo se ven con el cluster real.
- Publicado en el servidor (0.5.0) y medido con el cluster real, 2 nodos (5060 Ti y RX 9060 XT; el 3 no estaba), 12 usuarios x 3 consultas por estrategia, 36/36 bien en las tres (`resultados/estrategias-2026-11-17-18-00-44-2-nodos.md`):
  - carga-relativa: 58 s, 215,5 t/s del cluster, primer token p95 9,0 s, respuesta p95 29,7 s, reparto 75/25 %.
  - menos-conexiones: 59,4 s, 192,9 t/s, primer token p95 12,4 s, respuesta p95 30,8 s, reparto 78/22 %.
  - round-robin: 65,3 s, 183,6 t/s, primer token p95 10,7 s, respuesta p95 37,4 s, reparto 69/31 %.
  - Carga relativa saca el mayor rendimiento total y la cola de respuestas mas corta; round-robin, al mandarle mas consultas al nodo lento, es la mas lenta. Una sola corrida por estrategia: falta repetirla con los 3 nodos.

## 17/11/2026 (noche) - Crear archivos desde el chat

- Cada bloque de codigo tiene un boton para descargarlo como archivo (`calculadora.py`, `index.html`, ...) y cada respuesta uno para guardarla como documento: Word (.docx), PDF, Markdown o texto. Antes de descargar se abre una vista previa con el nombre (editable) y el formato.
- Todo en el navegador, sin dependencias: `publico/js/archivos.js` arma el .docx (zip sin comprimir con el XML minimo de Word: titulos, parrafos, listas, negrita, cursiva y codigo). El PDF usa la impresion del navegador con estilos de impresion propios. Los nodos y el balanceador no cambian.
- Prompt de Alan: nunca decir que no puede crear archivos; el codigo en un bloque con el nombre junto al lenguaje (`` ```python calculadora.py ``), los documentos con titulos y listas fuera de un bloque.
- Probado en Edge sin ventana con un nodo falso: nombre del archivo tomado del bloque, descarga de .py, .docx y .txt, PDF de una pagina, 375 px y tema oscuro sin desbordes, sin errores en la consola. Word abre el .docx generado. 37 pruebas del balanceador bien.

## 17/11/2026 (tarde) - Prueba de carga con los 3 nodos reales

Los tres nodos conectados con contexto 8192: 5060 Ti (85,6 t/s, 4 slots), RX 9060 XT (38,4 t/s, 4 slots, Vulkan) y RTX 3060 de Guillermo (64,2 t/s, 4 slots). `node carga.js --usuarios 12 --consultas 3` con 2 y con 3 nodos:

| | 2 nodos | 3 nodos |
|---|---|---|
| Consultas bien | 36 de 36 | 36 de 36 |
| Duracion | 57,5 s | 44,5 s |
| Tokens/s del cluster | 190 | 258,5 |
| Primer token p50 / p95 | 4,8 s / 8,0 s | 0,48 s / 3,2 s |
| Cola maxima | 4 | 0 |
| Reparto (nodo 1 / 2 / 3) | 72 % / 28 % / - | 50 % / 17 % / 33 % |

- El reparto sigue a la capacidad (45 % / 20 % / 34 % de la capacidad total).
- Con 12 usuarios y 12 slots ya no hay cola: el primer token baja de 4,8 s a 0,5 s.
- La 3060 con 4 a la vez aporto 85 t/s (64 sola): la cache unificada tambien sirve en CUDA 12 / Ampere.
- Falta la medicion con 1 nodo (que Ariel y Guillermo cierren el suyo un minuto) y la prueba de caida en vivo.

## 17/11/2026 (tarde) - Balanceador reestructurado como aplicacion Express

Pedido de Arturo: el balanceador era un solo `servidor.js` de 500 lineas con todas las rutas a mano. Ahora es una app **Express 5.1.0** por capas (detalle en `balanceador/LEEME.txt`, CARPETAS):
- `src/routes/` (que URL va a que controlador), `src/controllers/` (pedido y respuesta), `src/services/` (logica, sin HTTP), `src/models/` (SQL, una tabla por archivo), `src/db/conexion.js`, `src/middlewares/` (seguridad y CSP, sesion, origen, JSON con limite por ruta, archivos de `publico/` con sesion, errores), `src/utils/` (log, `ErrorHttp`). `src/app.js` las arma; `servidor.js` solo prepara la base y abre el puerto.
- Los servicios ya no tienen SQL: lo usan a traves de los modelos.
- **Mismo comportamiento:** las 37 pruebas pasan sin cambiarlas (codigos, cabeceras, CSP, redirecciones al login, 404 al intentar salir de `publico/`, 405). Tambien las pruebas en el navegador (chat, adjuntos, PDF, codigo, arrastrar, telefono).
- **Dependencia nueva:** Express (unica; 0 vulnerabilidades). `iniciar-balanceador.sh` y `.bat` corren `npm ci` la primera vez. En el servidor, despues de un `git pull` que cambie `package-lock.json`: `npm ci --omit=dev` y reiniciar el servicio.
- **Rutas sin `.html`:** las paginas son `/`, `/login`, `/nodos` y `/consumo` (`routes/paginas.routes.js` + `controllers/paginas.controller.js`). Las direcciones viejas con `.html` redirigen con 301 (conserva la consulta). Los archivos de `publico/` siguen saliendo por `express.static`, pero ningun `.html` directo. Probado: 37 de 37 (la prueba de paginas ahora tambien revisa las redirecciones) y navegando en Edge: login, menu, direccion vieja y cerrar sesion, sin errores.
- `trust proxy` en loopback: detras de Caddy el freno de intentos de login usa la IP del navegador. Por el tunel de playit todas las conexiones llegan desde el mismo agente, asi que ahi sigue contando a todos juntos.
- Nueva seccion "Deseados (no obligatorios)" en CLAUDE.md (temperatura y potencia de AMD, etapa B, mas formatos de adjunto, colores de sintaxis).

## 17/11/2026 (tarde) - Contexto 8192, redactor con iconos y copiar codigo

- **Contexto por consulta 4096 -> 8192** (`cluster.json`): documentos de hasta 20000 caracteres (~9 paginas). La cache con 8192 x 4 slots ocupa ~1,8 GB mas el modelo (4,7 GB): entra en las tres GPUs. **Cada nodo tiene que hacer `git pull` y volver a ejecutar `INSTALAR.bat`**: el balanceador rechaza nodos con otro contexto. Las pruebas sacan los tamanos de `cluster.json`. Falta medir velocidad con 8192 (ver mas abajo).
- **Redactor:** una sola caja con el documento, el texto y botones de icono (adjuntar y enviar/detener), con etiquetas emergentes. Pedido de Arturo; anotado en `.ux-profile.md`.
- **Codigo en las respuestas:** cabecera con el lenguaje y boton para copiar (con HTTPS usa el portapapeles; por Tailscale, que es http, un metodo alternativo).
- **Adjuntos de codigo fuente:** .py, .js, .java, .sql, .json, etc. se leen como texto.
- **Arrastrar y soltar:** un archivo arrastrado a cualquier parte del chat se adjunta; mientras se arrastra, una capa dice donde soltarlo (se oculta sola si se cancela el arrastre).
- **Medido con 8192 en la 5060 Ti:** 1 consulta 82 t/s y primer token 0,13 s; 3 a la vez 74 t/s cada una; documento de 18000 caracteres (4604 tokens) primer token 1,7 s y 76 t/s. Igual que con 4096. VRAM usada 7,2 GB de 16.
- **Probado:** 37 de 37. En Edge sin ventana: bloques con lenguaje, copiar con un clic real deja el codigo exacto en el portapapeles, .py adjunto, claro y oscuro, 375 px sin desborde, sin errores.

## 17/11/2026 (tarde) - Documentos adjuntos en el chat (etapa A)

- **Que hace:** "Adjuntar documento" (o arrastrar el archivo) en el chat. PDF, Word (.docx) y texto. El texto se saca en el navegador; al balanceador llega `adjunto: { nombre, texto }`. Los nodos no cambian.
- **Lectores:** .docx con un lector propio (el .docx es un zip: se descomprime `word/document.xml` con `DecompressionStream`, sin librerias). PDF con pdf.js 4.10.38 copiado en `publico/vendor/pdfjs/` (la politica de contenido no deja scripts de CDN salvo jsdelivr, y el perfil de diseno pide no sumar scripts externos); se carga solo al adjuntar un PDF. Se agrego el tipo `.mjs` al servidor de archivos.
- **Limite:** 9000 caracteres (unas 4 paginas) y que documento + mensaje entren en los 4096 tokens. Avisos claros para documento largo, PDF escaneado, .doc antiguo y PDF con contraseña.
- **Historial:** el documento mas reciente se conserva en las preguntas siguientes aunque se recorten mensajes intermedios.
- **Pruebas:** 37 de 37 (3 nuevas). En un navegador real (Edge sin ventana, por DevTools) con un .docx con tabla, un PDF de 2 paginas, un PDF sin texto, un .txt largo y un .doc: textos extraidos bien, mensajes de error correctos, sin errores en la consola, sin desborde en 375 px, tema claro y oscuro.
- **Fuera:** etapa B (documentos largos repartidos entre nodos).

## 17/11/2026 (tarde) - Herramientas de evaluacion (RF-35 y RF-36)

Carpeta `evaluacion/`, sin dependencias. Comandos en `evaluacion/LEEME.txt`.

- **`carga.js`** (RF-35): N usuarios simulados a la vez, cada uno con su sesion y su conversacion, por la misma API que el navegador. Mira `/api/estado` cada segundo y resume tokens/s del cluster, primer token p50/p95, cola maxima y el reparto por nodo (cortas y largas, slots ocupados, carga relativa maxima). Guarda `.json` y `.csv`.
- **`comparacion.js`** (RF-36): las mismas preguntas al cluster y a un modelo en la nube por la API compatible con OpenAI (Gemini, Groq, OpenAI, OpenRouter, Anthropic). Mismo prompt, temperatura y `max_tokens`. Mide primer token, tiempo total, tokens/s, costo (con el precio cargado en el `.env`) y respuestas que pasan al chino. Deja un `.md` con las respuestas lado a lado para calificar a mano.
- **Probado:** con 2 nodos simulados (300 y 100 t/s): 24 de 24, el rapido recibio el doble de consultas y la cola llego a 2. Contra el nodo 1 real: 4 usuarios x 2, 8 de 8, 4 de 4 slots ocupados, ~68 t/s por consulta, primer token p50 45 ms. La comparacion se probo con una nube simulada y con el cluster real.
- **Calentamiento:** la primera consulta despues de un rato sin uso tardo 2,6 s en el primer token (las siguientes ~0,1 s). `comparacion.js` hace una consulta sin medir antes de empezar.
- **Falta:** que el grupo elija el modelo de la nube y la clave; mediciones con 1, 2 y 3 nodos (`--etiqueta 1-nodo`, etc.).

## 17/11/2026 - El balanceador pasa a un servidor propio

El balanceador ya no corre en la PC de Arturo: ahora esta en un servidor Ubuntu de la red de la casa de Arturo (`arturoervert`, 192.168.100.67), unido a la tailnet como **alan-balanceador (100.81.231.29)**. Asi balanceador y nodos quedan en maquinas distintas y apagar la PC de Arturo solo tumba el nodo 1.

- **Servidor:** Ubuntu 26.04, 8 nucleos, 15 GB de RAM (compartido con un servidor de ARK; el balanceador usa menos de 100 MB). Node 22 (NodeSource). Repo en `/home/arturo/SistemaDistribuido`, clonado con una deploy key de solo lectura (`~/.ssh/alan_deploy`, alias `github-alan`).
- **Servicio:** `alan-balanceador.service` (systemd) -> `iniciar-balanceador.sh`. Arranca con el equipo y se reinicia solo. Logs con `journalctl -u alan-balanceador -f`. Despues de un `git pull`: `sudo systemctl restart alan-balanceador`.
- **Datos:** `ALAN_DB=/home/arturo/alan-datos/alan.db`. Se copio la base de la PC de Arturo (mismo sha256): 3 usuarios, 8 conversaciones, 50 mensajes, 18 consultas, 2 numeros de nodo.
- **Pruebas:** 34 de 34 en el servidor. La web responde por Tailscale desde la PC de Arturo.
- **Tailscale:** ya estaba instalado, pero el equipo estaba borrado de la tailnet ("404: node not found"); se volvio a registrar con `tailscale up --hostname=alan-balanceador`. Conviene desactivar el vencimiento de la llave en el panel. MagicDNS no resuelve nombres desde Windows: se usa la IP.
- **`cluster.json`:** `coordinador` = `http://100.81.231.29:3000`. **Cada nodo tiene que hacer `git pull` y volver a ejecutar `INSTALAR.bat`** (el instalador copia el coordinador en `nodo/config.json`). El instalador no cambia: ve al coordinador como un equipo remoto.
- **Acceso publico por HTTPS:** `https://sistemasdistribuidos.playit.plus`. Tunel de playit.gg (agente `playit.service` en el servidor, origen `127.0.0.1`, puertos 80 y 443) -> **Caddy** en el servidor, que saca y renueva solo el certificado de Let's Encrypt y pasa todo a `localhost:3000` sin acumular (streaming token a token). Configuracion en `balanceador/Caddyfile` (copia de `/etc/caddy/Caddyfile`; despues de cambiarla: `sudo systemctl reload caddy`). Probado desde afuera por IPv4 e IPv6: login, chat con streaming y consulta real (primer token 24 ms en el nodo, ~83 t/s). Playit no maneja el HTTPS por su cuenta: por eso hace falta Caddy. Esto saca la web de la red Tailscale (RNF-09 y "despliegue publico" quedaban fuera de alcance): queda como decision del grupo. **Antes de compartir el enlace hay que cambiar las claves de prueba**, que estan en el repo.
- **Pendiente:** ufw esta inactivo en el servidor, asi que el puerto 3000 tambien responde en la red local (192.168.100.x), no solo por Tailscale (RNF-09). No se activo ufw para no cortar los puertos del servidor de ARK. En la PC de Arturo queda la regla de firewall "Balanceador Alan (Tailscale)" del 3000, ya sin uso.

## 16/11/2026 (noche) - Base de datos SQLite en el balanceador

Los datos del balanceador pasaron de archivos JSON (`balanceador/datos/`) a una base **SQLite** con el modulo nativo `node:sqlite` (sigue sin dependencias). Solo en la PC del balanceador; los nodos no cambian.

- **Ruta:** `ALAN_DB` en `balanceador/.env` (fuera de git; modelo en `.env.ejemplo`). En la PC de Arturo: `C:\Users\Arturo\Desktop\alan-datos\alan.db`.
- **Tablas:** `usuarios`, `conversaciones`, `mensajes` (una fila por mensaje), `consultas`, `nodos` (numero fijo), `ajustes` (clave de firma de sesiones). Esquema y migraciones en `src/db.js` (`PRAGMA user_version`).
- **Consumo:** se calcula con SQL; ya no se carga todo el registro en memoria al arrancar.
- **Importacion:** `scripts/migrar-json.js` pasa los JSON viejos a la base. Lo hace solo el balanceador si la base no tiene usuarios. Se corrio con los datos reales: 3 usuarios, 8 conversaciones (50 mensajes), 18 consultas, 2 numeros de nodo. Los JSON viejos siguen en `balanceador/datos/` y se pueden borrar.
- **Requisito:** el balanceador necesita Node 22.13+. `iniciar-balanceador.bat` oculta el aviso de "experimental" de `node:sqlite`.
- **Se quito:** `src/almacen.js` (escritura atomica de archivos), ya sin uso.
- **Pruebas:** 34 de 34. Se cambio la del archivo `consultas.jsonl` con la ultima linea danada por un cierre de golpe y reinicio: no se pierden ni el consumo, ni las conversaciones, ni las sesiones abiertas. Se agrego una de importacion de JSON viejos. Tambien se arranco el balanceador con el `.env` real en otro puerto: login y conversaciones importadas, bien.

**Metricas de AMD (pc-ariel, RX 9060 XT), sin revisar en la PC real todavia:** temperatura y potencia van vacias a proposito (Windows no las expone de forma estandar y AMD no trae una herramienta como `nvidia-smi`). Uso y memoria de video salen de los contadores de Windows y nunca se probaron en una AMD. Si tambien esos graficos quedan vacios, revisar en esa PC: version del agente (>= 1.1.0), el log del agente (lineas "Metricas de la GPU:") y la salida de `metricas-gpu.ps1` ejecutado a mano.

## 16/11/2026 - Pruebas pendientes: revision de la web y nodo 1 real con todo el sistema

Se retomaron las pruebas que habian quedado cortadas el 15/11: la revision de la interfaz y las pruebas con el nodo 1 real corriendo el agente nuevo detras del balanceador completo. Los nodos 2 y 3 no se pudieron probar: `pc-ariel` y `desktop-3s27g94` estaban apagados.

### Hecho

- **Agente 1.1.1** (`nodo/agente.js`): llama-server arranca con cache unificada (`--kv-unified --kv-unified-per-slot 4096`). Corrige una caida de velocidad con 2 o 3 consultas a la vez (tabla de errores). El limite de 4096 tokens por consulta no cambia.
- **Web**: arreglos de la revision de interfaz (tabla de errores).
- `.ux-profile.md`: anotadas las excepciones a las tres duraciones de animacion (los estados que se repiten mientras se espera).

### Probado con el nodo 1 real (RTX 5060 Ti, agente 1.1.1, balanceador completo)

Con un balanceador de prueba y una carpeta de datos temporal: `balanceador/datos/` no se toco.

| Prueba | Resultado |
|---|---|
| Una consulta | Primer token a los 0,4 s; 82,8 t/s. Alan responde como mayordomo ("señor Arturo") y mantiene el contexto en la segunda pregunta |
| 3 usuarios a la vez | 74,5 / 74,0 / 75,4 t/s (antes del arreglo: 58 / 58 / 73) |
| 6 consultas a la vez (4 slots y 2 en cola) | 5,0 s en total, 200,9 t/s en conjunto (antes: 7,2 s y 148 t/s) |
| Matar llama-server en medio de una respuesta | El usuario recibe el error `cortada` en 0,1 s y la respuesta queda guardada como incompleta. Otra consulta en ese momento recibe 503 `sin_nodos`. El agente reinicia llama-server y el nodo vuelve a `listo` en unos 6 s. "Reintentar" y "generar de nuevo" funcionan |
| Cortar de golpe el agente y llama-server | Los latidos llegaban cada 3 s. El nodo sale de la lista 7,4 s despues del corte, a los 10,0 s de su ultimo latido (RNF-02). La consulta siguiente recibe 503 en 4 ms. No queda ningun proceso y la memoria de video se libera |
| Aislamiento con la cache unificada | 16 conversaciones (4 a la vez, 3 usuarios), cada una con una palabra clave propia: ninguna aparece en otra conversacion. Leer la conversacion de otro usuario da 404 |
| Limite por consulta con la cache unificada | Una consulta de 4816 tokens se rechaza (HTTP 400 de llama-server); una de 3892 tokens mas 100 de respuesta funciona |
| Metricas de hardware | Llegan con `nvidia-smi`. Los siete graficos de `/nodos.html` se llenan (150 puntos en 5 minutos), con temperatura y potencia |
| Web en Edge sin ventana, contra el nodo real | Chat (respuesta con negritas y bloque de codigo), Nodos y Consumo, a 375 y 1280 px, claro y oscuro: sin errores de consola y sin desbordes |
| Consumo | 97 consultas, 82 correctas. Las sumas por usuario y por nodo coinciden con el total |
| Web con nodos simulados (375, 1280 y 1920 px) | Ningun control de menos de 44 px, ningun texto de menos de 12 px, solo tres pesos de letra, sin desbordes |
| Pruebas automaticas del balanceador | 33 de 33 |

Velocidad por consulta, directo en llama-server, segun cuantas corren a la vez:

| Consultas a la vez | Cache separada (antes) | Cache unificada (agente 1.1.1) |
|---|---|---|
| 1 | 83,7 t/s | 84,3 t/s |
| 2 | 35,1 t/s | 79,6 t/s |
| 3 | 33,2 t/s | 75,4 t/s |
| 4 | 68,8 t/s | 69,1 t/s |

Contra de la cache unificada, medida con historiales largos (unos 3100 tokens): con una sola consulta larga tarda algo mas (4,2 s contra 3,6 s) y con los 4 slots llenos tambien (7,8 s contra 6,9 s); con 3 a la vez gana por mucho (6,0 s contra 8,7 s).

### Errores encontrados y corregidos

| Problema | Causa | Arreglo |
|---|---|---|
| Con 2 o 3 consultas a la vez en un nodo, cada una iba a la mitad de velocidad (35 t/s en vez de unos 80). Con 4 no pasaba | Al fijar `-np`, llama-server usa una cache separada por slot y solo procesa juntas las consultas de slots contiguos. Con slots salteados (1 y 3; 0, 1 y 3) las procesa en dos tandas. Se ve en `llama-server.log` | Agente 1.1.1: `--kv-unified --kv-unified-per-slot 4096` |
| Un bloque de codigo con una linea larga, o un titulo largo, ensanchaba el chat; en el telefono el texto se salia de la pantalla (visto con una respuesta real del modelo) | La columna del hilo crecia con su contenido | La columna se fija al ancho disponible y el bloque de codigo se desplaza por dentro (`estilos.css`) |
| La negrita de las respuestas usaba un cuarto peso de letra (700) | Valor por defecto del navegador | `strong` usa el peso fuerte (600) |
| La fila de la conversacion no contaba el mensaje enviado hasta que terminaba la respuesta | La cuenta se actualizaba al final | Se actualiza al enviar, sin redibujar la lista (`chat.js`) |
| El selector de periodo de Nodos media 38 px de alto | | El area que se puede tocar mide 44 px |
| Separaciones de 2 px, fuera de la escala de espaciado, en la lista y en las tarjetas | | Usan la escala (4 px). Los 2 px quedan solo en las marcas de datos |
| La etiqueta del boton de conversaciones podia quedar pegada despues de tocarlo en una pantalla tactil (visto en el codigo) | El estado de puntero encima sigue activo despues de un toque | Con puntero solo aparece donde hay puntero; con teclado sigue igual |

### Hallazgo sin arreglar: Alan a veces pasa al chino (decision del grupo)

El modelo (Qwen2.5-7B Q4) a veces cambia de idioma en medio de una respuesta y sigue en chino, casi siempre justo despues de un titulo en negrita ("1. **Aperitivo**:"). Es propio del modelo y no del sistema: pasa con la cache anterior y con la nueva.

| Medicion (directo en llama-server, con el prompt de Alan) | Respuestas fuera del espanol |
|---|---|
| 10 preguntas variadas, temperatura 0,7, cache anterior | 5 de 400 (1,3 %) |
| 10 preguntas variadas, temperatura 0,7, cache unificada | 9 de 400 (2,3 %) |
| Solo "Recomiendeme un menu para una cena formal de seis personas" | 8 de 120 (6,7 %) |
| La misma, con una frase mas en el prompt ("Respondes unicamente en espanol...") | 5 de 80 (6,3 %): no cambia |
| La misma, con temperatura 0,3 | 14 de 80 (17,5 %): empeora |
| La misma, con una gramatica que no deja generar caracteres chinos, japoneses ni coreanos | 0 de 120, a la misma velocidad (68,9 contra 69,6 t/s) |
| 6 preguntas variadas con esa gramatica | 0 de 48 |

La diferencia entre las dos caches entra en el azar: en la pregunta que mas falla dio 4 de 30 con las dos.

**Remedio medido y no aplicado:** enviar el campo `grammar` en la consulta a llama-server (un cambio chico en `src/inferencia.js`). Contra: Alan deja de poder escribir esos caracteres aunque se los pidan; a "como se dice buenos dias en chino" responde solo con la pronunciacion, y a veces mal. Queda para que lo decida el grupo.

### No probado

- Nodos 2 y 3: estaban apagados. Sigue pendiente el instalador en esas PCs, las pruebas con 2 y 3 nodos reales y apagar uno en vivo.
- Las metricas en una tarjeta AMD real.
- La cache unificada en la RTX 3060 y con Vulkan (RX 9060 XT): se midio solo en la RTX 5060 Ti con CUDA.
- La etiqueta del boton en una pantalla tactil real.

### Para que se vea en la PC de Arturo

- Web: recargar la pagina.
- Agente 1.1.1: cerrar y volver a abrir `nodo\iniciar-nodo.bat`. En los otros nodos, actualizar el proyecto y abrir `iniciar-nodo.bat` (no hace falta reinstalar).
- Para volver a la cache anterior: borrar las dos lineas `--kv-unified` de `argumentosLlama()` en `nodo/agente.js`.

### Pendientes vigentes (reemplaza las listas de las entradas anteriores)

1. Nodo de Ariel (`pc-ariel`) y nodo de Guillermo: `INSTALAR.bat`, `iniciar-nodo.bat`. Tienen que aparecer solos en `/nodos.html`, con sus graficos de hardware. En el de AMD, confirmar que el uso y la memoria de video coinciden con el Administrador de tareas.
2. En cada nodo nuevo, medir 1, 2, 3 y 4 consultas a la vez: la velocidad por consulta no tiene que caerse con 2 y 3.
3. Con 2 y 3 nodos reales: consultas simultaneas y apagar uno en vivo.
4. Decidir si se aplica la gramatica contra el desvio al chino.
5. Etapa 6: herramientas de carga y de comparacion con la nube (`evaluacion/`).
6. Decisiones del grupo: modelo de la nube para la comparacion; si entra la parte multiagente.

## 15/11/2026 (noche, segunda parte) - Metricas de hardware, icono y animaciones del chat

Cierra la etapa 5 del orden de trabajo (faltaba RF-18) y dos pedidos de Arturo sobre el chat.

### Hecho

- **Metricas de hardware en el agente (RF-18)**, `nodo/agente.js` version 1.1.0. Cada 3 s lee uso de GPU, memoria de video, temperatura, potencia, procesador y memoria del equipo, y lo envia en el latido. Detalle en CLAUDE.md seccion 7.
  - NVIDIA: `nvidia-smi`.
  - AMD o Intel: `nodo/metricas-gpu.ps1` (contadores de Windows por WMI). Uso y memoria de video; temperatura y potencia van vacias y la web muestra "No disponible".
  - Una lectura que falla no tumba el nodo.
- **Boton de ocultar conversaciones**: ahora es un icono (panel lateral) en vez de un texto. Cuadrado de 44 px, con nombre para lectores de pantalla y una etiqueta que aparece con el puntero o con el foco del teclado y se cierra con Escape.
- **Animaciones del chat**: el mensaje enviado y la respuesta aparecen subiendo; tres puntos mientras Alan prepara la respuesta y un cursor mientras escribe; el panel de conversaciones se desliza al ocultarse o mostrarse; el hilo aparece al cambiar de conversacion; la lista entra fila por fila la primera vez. En el telefono, la conversacion entra desde el costado. Todo dura 200 ms o menos y se apaga solo si el sistema pide menos movimiento.

### Probado

| Prueba | Resultado |
|---|---|
| Agente en una copia aparte, con `nvidia-smi` (RTX 5060 Ti real) | El balanceador de prueba recibio uso 26 %, 7.075 de 16.311 MB, 45 grados, 53 W, procesador 8 % |
| El mismo agente forzado al lector de contadores de Windows | Uso 27 % y 7.074 MB: coincide con `nvidia-smi`. Temperatura y potencia vacias |
| Cerrar el agente | No queda ningun PowerShell del lector corriendo |
| Las muestras llegan a `/api/estado` | Si, con las dos fuentes |
| Icono y animaciones en Edge sin ventana | Etiqueta visible con puntero y con Tab, Escape la cierra; con "menos movimiento" no corre ninguna animacion; sin errores de consola |
| Pruebas automaticas del balanceador | 33 de 33 |

**No probado:** el lector de contadores en una tarjeta AMD real (se probo en la PC de Arturo, que es NVIDIA). Hay que mirarlo cuando se instale el nodo de la RX 9060 XT.

### Para que se vea en la PC de Arturo

- Web: recargar la pagina.
- Arreglos del balanceador de la entrada anterior: cerrar y volver a abrir `iniciar-balanceador.bat`.
- Graficos de hardware: cerrar y volver a abrir `nodo\iniciar-nodo.bat` (el agente que esta corriendo es el 1.0.0).

### Pendientes al cerrar esta entrada (la lista vigente esta en la entrada de arriba)

1. Nodo de Ariel (`pc-ariel`) y nodo de Guillermo: `INSTALAR.bat`, `iniciar-nodo.bat`. Tienen que aparecer solos en `/nodos.html`, con sus graficos de hardware. En el de AMD, confirmar que el uso y la memoria de video coinciden con el Administrador de tareas.
2. Con 2 y 3 nodos reales: consultas simultaneas y apagar uno en vivo.
3. Etapa 6: herramientas de carga y de comparacion con la nube (`evaluacion/`).
4. Decisiones del grupo: modelo de la nube para la comparacion; si entra la parte multiagente.

## 15/11/2026 (noche) - Web completa: login, chat, nodos y consumo

Etapas 4 y 5 del orden de trabajo, salvo las metricas de hardware del agente. Un corte de luz interrumpio la sesion mientras se hacian los estilos: el servidor quedo intacto y el frontend se rehizo. Detalle de archivos y rutas en `balanceador/LEEME.txt`.

### Hecho

- **Login y usuarios**: tres usuarios de prueba (`arturo`, `ariel`, `guillermo`; clave = usuario + `123`) con conversaciones de ejemplo, creados solos la primera vez. Contrasenas con scrypt, sesion en cookie firmada. Todo exige sesion salvo el latido y el login.
- **Chat** (`/`): conversaciones por usuario guardadas en `datos/`, respuesta en streaming, detener, generar de nuevo, eliminar con confirmacion, borrador que sobrevive a recargar. Personalidad de Alan en `config/alan.json`.
- **Nodos** (`/nodos.html`): tarjeta por nodo, siete graficos en el tiempo (5, 15 o 60 minutos), resumen del periodo en numeros y eventos. El color de cada nodo sigue a su numero.
- **Consumo** (`/consumo.html`): tokens por usuario y por nodo, que nodos atendieron a cada usuario, ultimas 50 consultas. Sale de `datos/consultas.jsonl`, asi que no se pierde al reiniciar el balanceador.
- Estetica en variables de `publico/estilos.css`, tema claro y oscuro segun el sistema. Perfil de diseno en `.ux-profile.md`.
- 33 pruebas automaticas (`node balanceador/pruebas/probar-balanceador.js`).

### Decisiones de Arturo sobre el chat

- Ocupa todo el ancho de la ventana, con las conversaciones pegadas al costado izquierdo y un boton para ocultarlas o mostrarlas.
- Las respuestas no dicen que nodo respondio ni a que velocidad: eso queda en Nodos y Consumo.
- Sin texto de ayuda debajo del campo de mensaje.

### Errores encontrados y corregidos

| Problema | Causa | Arreglo |
|---|---|---|
| Al eliminar una conversacion mientras Alan respondia, el navegador quedaba esperando para siempre | El balanceador cancelaba la consulta pero no cerraba la respuesta HTTP | Se cierra (o se responde 409 si todavia no habia empezado) |
| El nodo simulado generaba siempre 5 tokens | Faltaba una barra en la expresion regular (`d+` en vez de `\d+`) | Corregido; varias pruebas dependian de respuestas largas |
| Despues de un corte de luz, la primera consulta nueva podia perderse del registro (visto al revisar el codigo, no llego a pasar) | Si la ultima linea de `consultas.jsonl` queda cortada, la siguiente se escribe pegada a ella | Al arrancar se ignoran las lineas danadas y se cierra la ultima. Hay una prueba que reinicia el balanceador con una linea cortada |
| Dos consultas que terminaban casi a la vez podian quedar en `consultas.jsonl` en orden invertido | Cada escritura se lanzaba por separado y podia terminar antes la segunda | Las escrituras de un mismo archivo van en fila (`src/almacen.js`) |
| En Consumo, un nodo aparecia sin el nombre de su GPU | Las consultas detenidas o cortadas no guardaban la GPU | Se guarda en todas |

### Revisado en el navegador

Las cuatro paginas en Edge sin ventana, en claro y oscuro, a 375, 1280 y 1920 px, con tres nodos simulados y trafico: sin errores de consola, sin desborde horizontal, todos los controles de 44 px o mas y ningun texto menor a 12 px. Falta mirarlas con los nodos reales.

### Pendientes al cerrar esta entrada (la lista vigente esta en la entrada de arriba)

1. **Metricas de hardware en `nodo/agente.js` (RF-18).** Hasta entonces los nodos reales muestran "todavia no informa metricas de hardware" y los graficos de GPU, memoria, temperatura y potencia quedan vacios.
2. Nodo de Ariel (`pc-ariel`) y nodo de Guillermo: `INSTALAR.bat`, `iniciar-nodo.bat`. Tienen que aparecer solos en `/nodos.html`.
3. Con 2 y 3 nodos reales: consultas simultaneas y apagar uno en vivo.
4. Etapa 6: herramientas de carga y de comparacion con la nube (`evaluacion/`).
5. Decisiones del grupo: modelo de la nube para la comparacion; si entra la parte multiagente.

## 15/11/2026 (tarde) - Balanceador minimo funcionando

Etapas 2 y 3 del orden de trabajo: latidos, lista de nodos, reparto por carga relativa, cola, reintento y streaming. Detalle de archivos en `balanceador/LEEME.txt`.

### Hecho

- `balanceador/` sin dependencias. Se inicia con `iniciar-balanceador.bat`; pagina de prueba en `http://localhost:3000` (o `http://100.67.163.5:3000` desde la red Tailscale).
- Alta de nodos con el primer latido, baja a los 10 s de silencio, rechazo de nodos con otro modelo o version (aparecen como "rechazado" con el motivo).
- Reparto por carga relativa contando la consulta nueva, respetando los slots de cada nodo. Cola de espera (20) y 503 "ocupado" con la cola llena.
- Reintento en otro nodo si el elegido falla antes del primer token; aviso al usuario si falla a mitad.
- `agente.js`: avisa al balanceador en el momento en que cambia el estado de llama-server, y muestra el motivo si el balanceador lo rechaza.
- 18 pruebas automaticas con nodos simulados: `node balanceador/pruebas/probar-balanceador.js`.

### Mediciones con el nodo 1 real (RTX 5060 Ti)

| Prueba | Resultado |
|---|---|
| Primer token sin carga (RNF-05: < 3 s) | 0,2 a 0,3 s |
| 1 consulta | ~82 tokens/s |
| 4 consultas simultaneas (los 4 slots) | ~68 tokens/s cada una, ~270 en conjunto |
| 6 consultas simultaneas | 4 entran, 2 esperan en cola y entran al liberarse un slot (primer token a los 3,3 s) |
| Se mata llama-server a mitad de una respuesta | La respuesta en curso avisa del corte; la consulta siguiente recibe 503 al instante; el nodo vuelve a atender solo a los 5 s |
| Se reinicia el balanceador | El nodo se registra de nuevo solo, en menos de 3 s |
| Baja por silencio (nodo simulado) | 9,9 s (RNF-02: <= 10 s) |

### Pendientes vigentes (reemplaza las listas de las entradas anteriores)

1. Nodo de Ariel (`pc-ariel`): que clone el repo, `INSTALAR.bat`, `iniciar-nodo.bat`. Tiene que aparecer solo en la pagina de prueba. Si figura con fallos o "penalizado", su firewall no deja entrar al puerto 8080: probar con `bash nodo/probar-nodo.sh 100.91.253.100`.
2. Con 2 nodos reales: repetir las consultas simultaneas y apagar uno en vivo.
3. Etapa 4: login, 3 usuarios de prueba, conversaciones guardadas, personalidad de Alan (reemplaza `/api/chat` y la pagina de prueba).
4. Etapa 5: `consultas.jsonl`, modulos de monitoreo y consumo, metricas de hardware en el agente (RF-18).
5. Etapa 6: herramientas de carga y comparacion con la nube.

## 15/11/2026 (tarde) - Nodo 1 verificado despues de reiniciar

- `llama.cpp/` reinstalado desde los zips. Benchmark: 85,6 t/s. `probar-nodo.sh`: NODO OK (83,2 t/s en consulta real).
- **Sin Norton, `/health` es estable**: 0 fallos en 90 s, 0 reinicios. Confirmado que la causa era el antivirus.
- Despues de reiniciar, Tailscale tarda unos segundos en arrancar ("NoState"): si el instalador dice "no conectado", esperar y reintentar.
- `pc-ariel` (100.91.253.100) ya aparece en linea en la tailnet.
- Formato SSE de b11714 verificado (ver CLAUDE.md seccion 5): el ultimo chunk trae `usage` y `timings`.

### Errores encontrados y corregidos

| Problema | Causa | Arreglo |
|---|---|---|
| Instalador: `rm: cannot remove descargas/extraido: Directory not empty` | Windows Defender tiene tomados unos segundos los `.exe` recien extraidos | `borrar_dir` con reintentos (hasta 20 s) |
| Abrir `iniciar-nodo.bat` con un nodo ya corriendo tumbaba al nodo que andaba | El agente nuevo mataba llama-server antes de ver que el puerto 8090 estaba ocupado | El agente ocupa 8090 primero; si esta en uso se cierra sin tocar nada. Probado. |
| Chequeos de salud solapados (detalle menor anotado antes) | timeout 3 s > intervalo 2 s | Bandera `chequeando` |

## 15/11/2026 - Kit del nodo listo para compartir

### Hecho

- **Orden de carpetas.** Todo el nodo vive dentro del proyecto, nada en el Escritorio ni en otro lado:
  - `cluster.json` (raiz): unica fuente de lo que tiene que ser igual en todos los nodos (llama.cpp `b11714`, modelo y su sha256, contexto 4096, puertos 8080/8090/3000) y la direccion del coordinador (`http://100.67.163.5:3000`, PC de Arturo).
  - `nodo/`: scripts versionados. Las carpetas `llama.cpp/`, `modelos/`, `descargas/`, `logs/` y `config.json` son de cada equipo: vacias en el repo (`.gitkeep`) e ignoradas por git.
  - `config.json` usa rutas relativas: se puede mover la carpeta del proyecto sin reinstalar.
- **Instalacion con doble clic** (`nodo/INSTALAR.bat` -> `instalar.ps1` -> `instalar-nodo.sh`):
  - Instala con winget solo lo que falte: Git, Node.js LTS, Tailscale. Espera a que arranque el servicio de Tailscale y abre el login si hace falta.
  - Revisa la GPU y el driver (NVIDIA: avisa si es menor a 550, o 580 para RTX 50).
  - Id del nodo = nombre del equipo en Tailscale (unico en la red).
  - Se frena antes de descargar si: el coordinador no esta en la misma red Tailscale, o el proyecto esta en OneDrive.
  - Avisa si hay un antivirus de terceros y que carpeta excluir.
  - Abre el puerto 3000 solo en el equipo coordinador.
- **`probar-nodo.sh --todos`**: lista los equipos de la red Tailscale y cuales tienen un nodo corriendo.
- **`.gitattributes`**: LF en `.sh`/`.js`/`.json`, CRLF en `.bat`/`.ps1` (verificado en una copia con git).
- **`alan-kit.zip`** en el Escritorio de Arturo (28 KB): el proyecto limpio para pasarlo mientras no haya repositorio.

### Errores encontrados y corregidos

| Problema | Causa | Arreglo |
|---|---|---|
| La instalacion se cortaba: "el zip no contiene llama-server.exe" | El filtro del zip principal de CUDA tambien coincidia con el de `cudart`; se bajaba `cudart` dos veces. Afectaba a toda NVIDIA. | Se excluye `cudart-` del filtro. Verificado contra el release real: 5060 Ti -> CUDA 13.4, 3060 -> CUDA 12.4, AMD -> Vulkan. |
| `$drv:` en `instalar.ps1` no parseaba | Sintaxis de PowerShell | `${drv}:` |
| llama-server dejaba de responder `/health` a los pocos segundos y el agente lo reiniciaba cada minuto; despues `llama-server.exe` desaparecio | **Norton 360 for Gamers**: retenia las conexiones y puso el `.exe` en cuarentena | Norton desinstalado. El instalador ahora avisa si hay antivirus de terceros y verifica que el `.exe` siga existiendo despues de copiarlo. |

### Estado del nodo 1 (PC de Arturo)

- RTX 5060 Ti 16 GB, CUDA0, backend CUDA 13.4, 4 slots x 4096 tokens, **86,9 tokens/s** (llama-bench).
- Modelo descargado y verificado (sha256 correcto) en `nodo/modelos/`.
- Zips de llama.cpp en `nodo/descargas/`. **Falta `nodo/llama.cpp/`**: hay que volver a ejecutar `INSTALAR.bat` (lo extrae de los zips, no descarga nada).
- La carpeta vieja `Escritorio/nodo-llm` se borro.

### Pendiente inmediato

1. Arturo, despues de reiniciar: `nodo\INSTALAR.bat`, despues `nodo\iniciar-nodo.bat`, y `bash nodo/probar-nodo.sh`. **Confirmar que `/health` sigue respondiendo despues de los primeros segundos** (si sigue fallando sin Norton, la causa era otra y hay que investigar).
2. Primer nodo remoto (PC del amigo): invitarlo a Tailscale, pasarle `alan-kit.zip`, descomprimir en `C:\SistemaDistribuido` (no en el Escritorio por OneDrive), `INSTALAR.bat`, `iniciar-nodo.bat`. Probar desde la PC de Arturo con `probar-nodo.sh --todos` y `probar-nodo.sh <ip>`.
   - En la red ya aparece `desktop-3s27g94` (100.96.142.59, apagado): ver si es la PC del amigo.
3. Crear el repositorio privado en GitHub y subir el proyecto (todavia no hay `git init`).

### Detalles menores anotados

- `agente.js`: el chequeo de salud corre cada 2 s con timeout de 3 s, asi que dos chequeos pueden solaparse. Se vio "no responde hace mas de 60 s. Se reinicia" dos veces seguidas en el log. No rompe nada (el segundo `kill` no hace efecto) pero conviene evitar el solapamiento.

### Siguientes etapas (segun CLAUDE.md)

1. Metricas de hardware en el latido del agente (RF-18).
2. Balanceador minimo: latidos, lista de nodos, proxy de streaming, `/api/estado`. Debe leer `cluster.json` para rechazar nodos con otro `modelo` o `llamaTag`.
3. Balanceo por carga relativa, cola, reintento.
4. Login, usuarios, conversaciones, Alan.
5. Monitoreo y consumo.
6. Herramientas de carga y comparacion con la nube.

### Decisiones pendientes del grupo

- Nombres de los 3 usuarios de prueba.
- Modelo de la nube para la comparacion.
- Si entra la parte multiagente (Red de Contratos).
