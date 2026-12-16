# Proyecto: Alan, cluster distribuido de IA local

Contexto para Claude Code. Leer completo antes de escribir codigo.

## 1. Que es

Proyecto final de la materia **Sistemas Distribuidos y Multiagentes** (Ingenieria Informatica, UNIDA, Paraguay). Grupo de 3 integrantes, plazo de alrededor de un mes.

Es un MVP de un "ChatGPT propio": un chatbot llamado **Alan** cuyo modelo de lenguaje no corre en la nube sino en las PCs de los integrantes, coordinadas como un sistema distribuido. Un **balanceador** recibe las consultas de los usuarios y las reparte entre los **nodos** segun su carga. Si un nodo cae, el sistema sigue con los demas; si aparece un nodo nuevo, se suma solo.

El foco evaluado es la **infraestructura distribuida** (balanceo, tolerancia a fallos, transparencia, escalabilidad), no las funciones del chat. Ademas se compara el cluster contra un modelo en la nube (velocidad, calidad, costo).

Idioma del proyecto: **espanol** (codigo, comentarios, interfaz, documentacion). Sin emojis.

## 2. Arquitectura

```
Navegador (3 usuarios con login)
        |
        v
Balanceador (Node.js) en el servidor Ubuntu "alan-balanceador" (100.81.231.29)  -- sirve la web, guarda datos, reparte carga
        |  HTTP via Tailscale (red privada 100.x.y.z)
        +--> Nodo 1: RTX 5060 Ti 16 GB  (PC de Arturo, "pcarturomesa")
        +--> Nodo 2: RTX 3060 12 GB
        +--> Nodo 3: RX 9060 XT (AMD)
        +--> Nodo N: cualquiera que se anuncie
```

Cada nodo = `llama-server` (llama.cpp) + `agente.js` (Node.js, sin dependencias).

Principios que NO se negocian:
- **Replicas, no particion:** cada nodo tiene el modelo completo. Una consulta se resuelve entera en un solo nodo. No se divide una consulta entre nodos (la generacion es secuencial, token a token).
- **Nodos sin estado:** las conversaciones, usuarios y registros viven solo en el balanceador. En cada consulta el balanceador envia el historial completo de la conversacion.
- **Registro dinamico por latidos:** el balanceador NO tiene una lista fija de nodos. Los nodos se anuncian con latidos; el que deja de latir sale de la lista.
- **El balanceador habla directo con llama-server** (`urlInferencia`) para la inferencia. El agente no esta en el camino de las respuestas.
- El balanceador corre en una maquina propia (servidor Ubuntu en la casa de Arturo, sin GPU, como servicio de systemd) y los nodos en otras. Apagar la PC de cualquier nodo deja al cluster con los demas. Si se apaga el servidor, cae todo (punto unico de falla aceptado). Hasta el 17/11/2026 el balanceador corria en la PC de Arturo, junto al nodo 1.

## 3. Entorno y versiones fijas

- Windows 11 en todos los nodos; el balanceador en Ubuntu Server 26.04 (Node 22, servicio `alan-balanceador`, instalacion en `balanceador/LEEME.txt`). Scripts de instalacion del nodo en **bash para Git Bash**. Finales de linea **LF** en los `.sh` (CRLF rompe Git Bash).
- Node.js 18+ en los nodos (preferir LTS actual). El balanceador necesita **22.13+** por `node:sqlite`.
- Red: **Tailscale**, una sola tailnet con los 3 integrantes invitados. Firewall de Windows abierto solo para `100.64.0.0/10`.
- llama.cpp release **b11714**. Backend por GPU:
  - NVIDIA RTX 50xx (Blackwell, la 5060 Ti): build CUDA mas nuevo del release (necesita CUDA 12.8+ / 13.x y driver reciente, 580+ para CUDA 13).
  - Otras NVIDIA (3060): build CUDA 12.x + zip `cudart` en la misma carpeta.
  - AMD: build Vulkan (`bin-win-vulkan-x64.zip`).
  - Plan B universal: Vulkan.
- Modelo: `bartowski/Qwen2.5-7B-Instruct-GGUF`, archivo `Qwen2.5-7B-Instruct-Q4_K_M.gguf` (~4,7 GB). **Mismo archivo en todos los nodos que lo sirven**, verificado por sha256.
- Desde el 17/11/2026 hay un segundo modelo, "Alan avanzado": `bartowski/Qwen_Qwen3-14B-GGUF`, `Qwen_Qwen3-14B-Q4_K_M.gguf` (~9 GB). Lista en `cluster.json` (`modelos`). **Cada nodo sirve uno solo** (los dos no entran en 16 GB); el instalador elige con `--modelo <id>`. El 14B necesita 15 GB de VRAM y usa 2 slots (12,2 GB en la 5060 Ti). Qwen3 se usa sin razonamiento (`chat_template_kwargs.enable_thinking = false`, en `opcionesConsulta` del modelo). Desde el 18/11/2026 un nodo con GPU de 16 GB puede ser **flexible** (doble clic en `nodo/INSTALAR-FLEXIBLE.bat`: git pull, cierra el nodo, `instalar-nodo.sh --flexible` y lo vuelve a abrir; logica en `nodo/scripts/flexible.ps1`): tiene los dos modelos descargados, carga uno a la vez y el balanceador le pide cambiar segun la demanda (seccion 6, "Nodos flexibles"). El nodo 1 (pcarturomesa) es flexible: 7B a 85,6 t/s por defecto y 14B a 44,9 t/s cuando se pide el avanzado.
- Contexto **por consulta = 8192 tokens en todos los nodos** (era 4096 hasta el 17/11/2026; se subio para documentos adjuntos de hasta ~9 paginas) (igual en todos, para que cualquier conversacion funcione en cualquier nodo). Lo que varia es `paralelo` (`-np`): 4 si VRAM >= 11 GB, si no 2. `-c` = 8192 x paralelo (`contextoPorConsulta` x paralelo). Desde el agente 1.1.1 esa memoria es una sola cache compartida entre los slots (`--kv-unified`), con el mismo limite de 8192 por consulta (`--kv-unified-per-slot`).
- Puertos: llama-server **8080**, agente del nodo **8090**, balanceador **3000**.

## 4. Estado actual

### Hecho: kit del nodo (`nodo/`)

- `../cluster.json` (raiz del repo): **unica fuente de las versiones fijas** (llamaTag, modelo, sha256, contexto, puertos) y de la direccion del coordinador. Lo leen el instalador y el balanceador (que valida `modelo`, `llamaTag` y contexto de cada nodo). Lo propio de cada equipo queda dentro de `nodo/` en carpetas vacias en el repo e ignoradas por git: `llama.cpp/`, `modelos/`, `descargas/`, `logs/` y `config.json` (rutas relativas a `nodo/`). Nada se instala fuera del proyecto.
- Desde el 16/12/2026 los scripts del nodo estan en `nodo/scripts/` (`instalar.ps1`, `instalar-nodo.sh`, `flexible.ps1`, `metricas-gpu.ps1`, `probar-nodo.sh`); en `nodo/` quedan los `.bat`, `agente.js` y `LEEME.txt`. `instalar-nodo.sh` toma como carpeta del kit la de arriba (`nodo/`). Guia general para quien recibe el repo: `README.md` en la raiz.
- `INSTALAR.bat` + `instalar.ps1`: punto de entrada para cualquier PC nueva. Instala con winget lo que falte (Git, Node LTS, Tailscale), conecta Tailscale, revisa el driver y ejecuta `instalar-nodo.sh` con Git Bash.
- `.gitattributes` fuerza LF en `.sh` y CRLF en `.bat`/`.ps1`.
- `instalar-nodo.sh`: lee `cluster.json`, usa como `id` el nombre del equipo en Tailscale (unico en la tailnet), falla si el coordinador no esta en la misma tailnet, abre el puerto 3000 solo en el equipo coordinador, revisa el equipo (Windows/Git Bash, Node, Tailscale, GPU), descarga la version fija de llama.cpp segun la GPU (elige CUDA o Vulkan, y la version de CUDA para RTX 50), descarga y verifica el modelo, elige la GPU con mas VRAM, mide tokens/s con `llama-bench`, genera `config.json` y abre el firewall. Avisa si hay un antivirus de terceros y falla si el proyecto esta en OneDrive. Idempotente. **Sin Tailscale** (desde el 16/12/2026): `INSTALAR.bat --sin-tailscale` (red local) no instala ni pide Tailscale, usa la IPv4 de la interfaz con puerta de enlace (o `IP_NODO`), el nombre del equipo como `id`, abre el firewall para `LocalSubnet` y lo recuerda en `config.json` (`"red": "local"`; `--con-tailscale` lo quita). `config.json` guarda la IP en `ip` (antes `ipTailscale`, que el agente sigue leyendo).
- `agente.js` (se ejecuta en `nodo/` con `iniciar-nodo.bat`, versionado; version 1.2.1: IP de `IP_NODO`, `ip` o `ipTailscale` de `config.json`, o Tailscale): arranca llama-server, lo reinicia si se cae o se cuelga (espera creciente), expone `GET /estado` en 8090 y envia latidos al balanceador cada 3 s si `config.json` tiene `"coordinador"`. Cuando cambia el estado de llama-server envia un latido en el momento, sin esperar. Si ya hay un agente abierto (puerto 8090 ocupado) se cierra sin tocar nada. Desde la version 1.1.0 el latido lleva `metricas` de hardware (RF-18, seccion 7). Desde la 1.1.1 arranca llama-server con `--kv-unified --kv-unified-per-slot <contexto>`: con la cache separada por slot (lo que hace llama-server al fijar `-np`) solo se procesan juntas las consultas de slots contiguos, y con 2 o 3 a la vez cada una iba a la mitad de velocidad (medido en la 5060 Ti: 35 t/s en vez de unos 80). **No quitarlo sin volver a medir.** Desde la 1.2.0, nodo flexible: con `modelosFlexibles` en `config.json` anuncia `modelosPosibles` en el latido y obedece la orden `cambiar_modelo` de la respuesta (cierra llama-server y lo abre con el otro modelo; arranca siempre con el de siempre).
- Nodo en Linux (desde el 16/12/2026): `nodo/scripts/instalar-nodo-linux.sh` (x86_64 o ARM64) + `nodo/iniciar-nodo.sh`. llama.cpp no tiene binarios CUDA para Linux: se **compila** desde el tar del tag (`-DBUILD_SHARED_LIBS=OFF`, solo `llama-server` y `llama-bench`, `CMAKE_CUDA_ARCHITECTURES` = `compute_cap` de nvidia-smi; `BACKEND=cuda|vulkan|cpu`). Mismas opciones que el de Windows mas `--servicio` (unidad systemd `alan-nodo`). `config.json` con `llamaServer: llama.cpp/llama-server` y `sistema: linux`. Con memoria unificada nvidia-smi puede dar `[N/A]` en memoria: el agente lo toma como null y usa `vramMB`. Probado en un contenedor Ubuntu 24.04 x86_64 con backend cpu (instalacion en 5,5 min, repeticion sin recompilar, balanceador + nodo + consulta real a Alan); **sin probar con CUDA en Linux ni en ARM64**. Al compilar desde el tar se pasa `-DLLAMA_BUILD_NUMBER` (sin eso la interfaz web de llama-server baja otra version y la compilacion falla).
- `metricas-gpu.ps1`: lector de uso y memoria de la GPU para tarjetas sin `nvidia-smi` (AMD, Intel). Lo inicia el agente y termina solo cuando el agente se cierra.
- Descargas grandes (el modelo) en 8 partes a la vez con `curl -r` (`descargar()` en `instalar-nodo.sh`): con una sola conexion Hugging Face iba a 0,4 MB/s. Si se corta, cada parte sigue donde quedo al volver a ejecutar; se verifica el tamano y despues el sha256.
- `probar-nodo.sh`: prueba agente, `/health` y una consulta real (local o remota). `--todos` lista los equipos de la tailnet y cuales tienen agente.

Probado en Linux con un llama-server simulado (arranque, latidos, reinicio, apagado sin huerfanos). Instalado en Windows real en la PC de Arturo (nodo 1, RTX 5060 Ti, CUDA 13.4, 86,9 t/s). **Norton 360 bloqueo las conexiones a llama-server y lo puso en cuarentena**: hace falta una exclusion para la carpeta del proyecto en equipos con antivirus de terceros. (Norton ya se desinstalo de esa PC.) Registro de avance y proximos pasos en `docs/avance.md`.

### Pendiente en el nodo
- Probar el instalador en las 3 PCs.
- ~~Metricas en la RX 9060 XT real~~: confirmado el 17/11 en pc-ariel (uso y VRAM llegan; temperatura y potencia `null`, como se esperaba).
- ~~Velocidad con varias consultas a la vez en la 3060 y la RX 9060 XT~~: confirmado el 17/11 con la cache unificada. RX 9060 XT (Vulkan): 38 t/s sola, 43 a 54 t/s en total con 4 a la vez. RTX 3060: 64 t/s sola, 85 t/s en total con 4 a la vez.

### Hecho: balanceador y web (`balanceador/`)

Aplicacion **Express 5** (unica dependencia, version fija en `package-lock.json`; se instala sola con `npm ci` al iniciar) con SQLite nativo. Organizada por capas: `src/routes/` (URL -> controlador), `src/controllers/` (pedido y respuesta), `src/services/` (logica), `src/models/` (SQL, una tabla por archivo), `src/db/conexion.js`, `src/middlewares/` (seguridad, sesion, origen, JSON, estaticos, errores), armadas en `src/app.js`; `servidor.js` solo prepara la base y abre el puerto. Mapa completo en `balanceador/LEEME.txt` (CARPETAS). En el servidor lo arranca systemd (`despliegue/alan-balanceador.service` -> `iniciar-balanceador.sh`; el HTTPS opcional en `despliegue/Caddyfile`); en Windows, `iniciar-balanceador.bat` (ambos con `--disable-warning=ExperimentalWarning`, porque `node:sqlite` todavia figura como experimental). Rutas, tablas y datos detallados en `balanceador/LEEME.txt`.

- `src/routes/index.js`: todas las rutas de la API, en orden. Latido, login/logout/sesion, conversaciones (listar, crear, leer, eliminar, `POST /api/conversaciones/<id>/mensajes`), `GET /api/estado` (monitoreo) y `GET /api/consumo?desde=<ms>`. Sirve `publico/` con una politica de contenido que **no permite scripts ni estilos en linea** (las pruebas lo verifican).
- `src/services/registro.service.js`: lista de nodos por latidos, baja a los 10 s, rechazo de nodos con otro `modelo`, `llamaTag` o `contextoPorConsulta` (los compara con `cluster.json`; quedan en `rechazados` para mostrarlos), numero fijo de cada nodo y eventos.
- `src/services/balanceo.service.js`: peso, carga relativa, estrategias intercambiables (RF-27), eleccion de nodo (solo entre los nodos del modelo pedido), slots y cola.
- Varios modelos: el chat tiene un selector junto a adjuntar ("Alan rapido" / "Alan avanzado", lista de `GET /api/modelos` con cuantos nodos atienden cada uno) y una aclaracion debajo de la caja cuando se elige el avanzado. El pedido lleva `modelo`; queda en cada respuesta (`datos.modelo`), en la tabla `consultas` (columna `modelo`, migracion 2) y en las tarjetas de Nodos. Sin nodos de ese modelo: 503 `sin_nodos` con un mensaje propio.
- `src/services/inferencia.service.js`: consulta a llama-server en streaming (`http` nativo), tiempos de espera, reintento y penalizacion.
- `src/db/conexion.js`: base **SQLite** (`node:sqlite`, un solo archivo, modo WAL, claves foraneas). Tablas `usuarios`, `conversaciones`, `mensajes` (una fila por mensaje; lo propio de cada uno en la columna JSON `datos`), `consultas`, `nodos` (numero fijo) y `ajustes` (clave de firma de sesiones). Migraciones numeradas con `PRAGMA user_version`: para cambiar el esquema se agrega un paso al final, nunca se edita uno viejo. La ruta sale de `ALAN_DB` en `balanceador/.env` (fuera de git; modelo en `.env.ejemplo`); en el servidor es `/home/arturo/alan-datos/alan.db` (la copia vieja de la PC de Arturo, `C:\Users\Arturo\Desktop\alan-datos\alan.db`, ya no se usa). Sin `.env`: `balanceador/datos/alan.db`. Solo existe en el equipo del balanceador.
- `src/services/`: `auth` (scrypt, cookie firmada), `conversaciones` (titulo, adjunto), `alan` + `config/alan.json`, `consultas` (registro; en memoria solo las ultimas de esta ejecucion, para el monitoreo), `metricas` (muestras para los graficos, en memoria a proposito), `respuestas` (respuestas en curso). `src/models/`: el SQL de cada tabla (el consumo se calcula con SQL en `consulta.model.js`).
- `scripts/migrar-json.js`: importa los datos de la version anterior (JSON en `balanceador/datos/`). Lo corre solo el balanceador si la base no tiene usuarios; no importa dos veces.
- `scripts/semilla.js`: crea en el primer arranque los usuarios genericos `admin1`, `admin2` y `admin3` (clave `admin123`; desde el 16/12/2026, antes `arturo`, `ariel` y `guillermo`) con conversaciones de ejemplo. El repo es publico: cada instalacion cambia esas claves.
- `config/balanceador.json`: tiempos de espera y tamano de la cola (cada clave explicada en `src/config.js`).
- Paginas por ruta, sin `.html` en la direccion: `/` (chat), `/login`, `/nodos`, `/consumo` (`src/routes/paginas.routes.js`; las direcciones viejas con `.html` redirigen con 301).
- `publico/` ordenado por vista (18/11/2026), sin codigo en los HTML: `vistas/` (las paginas: `login.html`, `index.html` del chat, `nodos.html`, `consumo.html`, `perfil.html`, `carga.html`), `css/base.css` (variables, tema claro y oscuro, controles y componentes comunes) + `css/vistas/<vista>.css` (lo propio de cada pagina, se carga despues), `js/comun/` (`comun.js`, `tema.js`), `js/vistas/<vista>.js` (logica de cada pagina), `js/chat/` (`archivos.js`, `documentos.js`, modulos del chat) y `vendor/` (pdfjs, katex). Una clase que usan varias paginas va en `base.css`. Perfil de diseno y decisiones de interfaz en `.ux-profile.md`: **leerlo antes de tocar la web**.
- Documentos adjuntos en el chat (PDF, .docx, texto): el navegador saca el texto (`publico/js/chat/documentos.js`; pdf.js 4.10.38 copiado en `publico/vendor/pdfjs/`, porque la politica de contenido no deja cargarlo de un CDN) y lo envia como `adjunto: { nombre, texto }`. El balanceador valida el largo (`maxCaracteresAdjunto`, 20000) y que entre en el contexto (`src/services/conversaciones.service.js`), lo guarda en `datos` y lo conserva en el historial (`src/services/alan.service.js`). Los nodos no cambian. Detalle en `balanceador/LEEME.txt`.
- Crear archivos desde el chat: cada bloque de codigo se descarga como archivo (con su extension) y cada respuesta como Word, PDF (impresion del navegador), Markdown o texto, con vista previa antes de descargar (`publico/js/chat/archivos.js`, escritor de .docx propio, sin dependencias). El prompt de Alan le pide poner el nombre del archivo junto al lenguaje (`` ```python calculadora.py ``). Detalle en `balanceador/LEEME.txt` (CREAR ARCHIVOS).
- Prueba de carga desde la web (`/carga`, boton en Nodos; `src/services/carga.service.js`): N usuarios simulados x M preguntas por el camino real (asignar, cola, inferencia, reintento), con las preguntas de `evaluacion/preguntas.json` marcables y propias, modelo y largo de respuesta (200/400/800 tokens, sin continuacion por largo). Una prueba a la vez, se puede detener; no guarda conversaciones ni entra en Consumo (los graficos de Nodos si la muestran). Resultado en vivo: progreso, t/s del cluster, primer token y respuesta p50/p95, cola maxima, reparto por nodo. Para mediciones formales con archivos sigue `evaluacion/carga.js`.
- Perfil (`/perfil`, el nombre de la barra lleva ahi): nombre y usuario, tema (claro, oscuro o el del sistema), instrucciones propias para Alan (hasta 1000 caracteres, columna `usuarios.instrucciones`, migracion 3; van en el prompt DESPUES de las de todos y mandan en idioma, tono y estilo, no en el formato de codigo y documentos; probado: "Hablame en ingles" -> responde en ingles como mayordomo) y cambio de clave (`POST /api/perfil/clave`, pide la actual; las sesiones abiertas siguen).
- Chat (18/11/2026): selector de modelo propio (lista con resumen y estado de cada modelo, `resumen` en `cluster.json`), buscador de conversaciones (`GET /api/conversaciones/buscar?q=`, titulo y texto), tema claro u oscuro con boton en la barra (`publico/js/comun/tema.js` en `<head>`, `data-tema` en `<html>`, se guarda en el navegador), menu "Opciones" con "Documentos de este chat" (creados por Alan y enviados por el usuario, `GET /api/conversaciones/<id>/adjuntos/<orden>`) y "Editar con Alan" (deja el documento adjunto para pedir cambios).
- Documentos: plantillas Clasica, Moderna y Sencilla para Word y PDF (encabezado con el titulo, pie "Pagina X de Y", fecha bajo el titulo, tablas con color, recuadros "> nota"); la vista previa es una hoja blanca con la plantilla. Si el pedido habla de documentos (o trae un adjunto), el balanceador agrega al prompt `guiaDocumentos` de `config/alan.json` (como escribir cada tipo de documento), solo si entra en el contexto. Mientras Alan escribe, el chat muestra "Alan esta redactando «titulo»" y la tarjeta aparece al terminar. La pagina avisa si el balanceador se actualizo (cabecera `X-Alan-Version`).
- Documentos como Claude o Gemini: si se pide un informe, carta, plan, etc., Alan lo escribe en un bloque `` ```documento <titulo> `` (pedido en el prompt) y el chat muestra una **tarjeta** (titulo, palabras, "Redactando..." mientras escribe; "Abrir" con vista previa y descarga, o Word directo) en vez del texto. Word con estilos de titulo y tablas. Lector tolerante a variantes del formato en `archivos.js` (`leerDocumento`). `max_tokens` es dinamico: hasta 2048 si entra en el contexto, minimo 700 (`reservaRespuesta` en `config/alan.json`).
- Formulas en el chat (18/11/2026): matematicas y quimicas en LaTeX (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`; quimica con `\ce{}`), dibujadas con KaTeX 0.16.11 + mhchem copiados en `publico/vendor/katex/` (MIT) en salida **MathML** (la dibuja el navegador; no necesita estilos en linea, que la politica de contenido no permite). Tambien en la vista previa y el PDF; en el Word quedan como texto LaTeX. El prompt de Alan le pide ese formato. Un `$` de precios no cuenta como formula.
- Nodos flexibles (balanceador 0.12.0, `balanceo.service.js`): un nodo que anuncia varios modelos posibles sirve uno a la vez y el balanceador le ordena cambiar en la respuesta al latido. Reglas: (1) consulta de un modelo que nadie tiene cargado pero un flexible puede cargar -> espera en la cola y ese nodo cambia (~9 s al 14B, ~5 s al 7B, medido en la 5060 Ti); (2) si un modelo con nodos tiene consultas esperando mas de `escalarTrasMs` (15 s), se suma otro flexible que no sea el ultimo de su modelo; (3) se elige primero uno que no sea el ultimo de su modelo, luego el de menos consultas en curso, luego el mas rapido; (4) si es el ultimo de su modelo drena (termina lo que tiene) y solo cambia libre o tras `minimoEnModeloMs` (60 s) con ese modelo; si no es el ultimo, cambia enseguida y lo que estaba respondiendo sigue en otro nodo (continuacion); (5) un flexible libre cuyo modelo nadie pidio en `cederTrasMs` (60 s) pasa a otro modelo con al menos `ocupacionParaSumar` (la mitad) de sus slots ocupados, sin esperar cola (balanceador 0.12.2); (6) sin pedidos del modelo cargado por `volverAlBaseTrasMs` (5 min) vuelve al de siempre, salvo que sin el los demas nodos de ese modelo queden con la mitad o mas de sus slots ocupados; (7) un cambio que no termina en `maxCambioModeloMs` (2 min) se da por fallido. Mientras cambia no recibe consultas y un corte por el cambio no lo penaliza. Eventos "Cambio de modelo" en Nodos; el chat dice "Se prepara al pedirlo" y "Preparando Alan avanzado..." mientras espera. Probado con la 5060 Ti real (los 5 casos), con la RX 9060 XT de Ariel (cambia en ~20 s al 14B y ~12 s al 7B; 14B a 18,9 t/s) y con nodos simulados.
- `pruebas/nodo-simulado.js` y `pruebas/probar-balanceador.js`: 46 pruebas automaticas con nodos simulados (`node pruebas/probar-balanceador.js`, usa el puerto 3999 y una base temporal; definen `ALAN_DB`, que gana sobre el `.env`, asi nunca tocan la base real). **Correrlas despues de cada cambio en el balanceador.**

Respuesta de `POST /api/conversaciones/<id>/mensajes` al navegador, por SSE con eventos propios (no se reenvia el formato de llama-server): `{tipo:"inicio",nodo,numero,gpu}`, `{tipo:"texto",texto}`, `{tipo:"fin",nodo,numero,gpu,tokensEntrada,tokensSalida,tokensPorSegundo,msPrimerToken,msTotal,intentos,titulo}`, `{tipo:"error",codigo,mensaje}`. La respuesta HTTP empieza recien con el primer token: antes de eso los errores son codigos normales (503 `ocupado` / `sin_nodos`, 400 `consulta_invalida`). El chat no muestra que nodo respondio (decision del grupo); eso se ve en Nodos y Consumo.

Probado contra el nodo 1 real con todo el sistema (agente 1.1.1): primer token en ~0,4 s y ~83 t/s con una consulta, ~75 t/s cada una con 3 usuarios a la vez, ~69 con 4, y 6 a la vez (4 slots y cola) en 5 s. Caida de llama-server a mitad de una respuesta: error `cortada` al usuario, 503 `sin_nodos` mientras tanto y nodo `listo` de nuevo en ~6 s. Agente cortado de golpe: fuera de la lista a los 10 s de su ultimo latido. La web se reviso en el navegador (375 a 1920 px, claro y oscuro, revision de interfaz completa) con nodos simulados y con el nodo 1 real; falta con los tres nodos reales.

**Conocido, sin arreglar:** el modelo a veces pasa al chino en medio de una respuesta (1 a 2 % de las respuestas, cerca del 7 % en algunas preguntas). No lo arreglan ni la temperatura (mas baja empeora) ni una frase en el prompt. Si lo arregla el campo `grammar` en la consulta a llama-server, excluyendo los caracteres chinos, japoneses y coreanos (medido: 0 de 168, misma velocidad), a costa de que Alan no pueda escribirlos aunque se los pidan. No esta aplicado: decision del grupo (seccion 14). Mediciones en `docs/avance.md`, entrada del 16/11/2026.

### Hecho: evaluacion (`evaluacion/`, RF-35 y RF-36)

Sin dependencias (Node 18+). Detalle y comandos en `evaluacion/LEEME.txt`.
- `preguntas.json`: set comun, 12 cortas y 4 largas (las largas traen un texto y pesan mas).
- `carga.js`: N usuarios simulados a la vez por la API del balanceador (login, conversacion propia, M preguntas seguidas). Muestrea `/api/estado` cada 1 s. Resumen con tokens/s del cluster, primer token p50/p95, cola maxima y reparto por nodo (cortas/largas, slots ocupados, carga relativa). Guarda `.json` y `.csv` en `resultados/`. Borra sus conversaciones al final.
- `comparacion.js`: mismas preguntas, prompt, temperatura y `max_tokens` al cluster y a un modelo en la nube (API compatible con OpenAI: `--proveedor gemini|groq|openai|openrouter|anthropic`; clave en `evaluacion/.env`, modelo en `.env.ejemplo`). De a una, con calentamiento sin medir. Mide velocidad, costo y respuestas con caracteres CJK; deja un `.md` con las respuestas lado a lado para calificar a mano.
- `cliente.js`: cliente del balanceador comun a las dos.
- Probado con nodos simulados, con una nube simulada y contra el cluster real (nodo 1). Falta: elegir el modelo de la nube y correr las mediciones con 1, 2 y 3 nodos.

### Pendiente en el balanceador
Los graficos de hardware de `/nodos` se llenan con nodos que corren el agente 1.1.0 o posterior; con un agente anterior quedan vacios.

## 5. Contrato nodo <-> balanceador

**Latido** (nodo -> balanceador), cada 3 s:

```
POST http://<balanceador>:3000/api/nodos/latido
{
  "id": "pcarturomesa",
  "version": "1.1.1",
  "urlInferencia": "http://100.67.163.5:8080",
  "urlAgente": "http://100.67.163.5:8090",
  "gpu": "NVIDIA GeForce RTX 5060 Ti",
  "backend": "cuda",
  "vramMB": 16311,
  "modelo": "Qwen2.5-7B-Instruct-Q4_K_M.gguf",
  "llamaTag": "b11714",
  "contextoPorConsulta": 8192,
  "paralelo": 4,
  "tokensPorSegundo": 85.3,
  "estado": "cargando | listo | sin_respuesta | caido",
  "reinicios": 0,
  "segundosActivo": 1234,
  "modelosPosibles": [  // solo nodos flexibles (agente 1.2.0): modelos que puede cargar
    { "modelo": "Qwen2.5-7B-Instruct-Q4_K_M.gguf", "paralelo": 4, "tokensPorSegundo": 85.6 },
    { "modelo": "Qwen_Qwen3-14B-Q4_K_M.gguf", "paralelo": 2, "tokensPorSegundo": 44.9 }
  ],
  "modeloBase": "Qwen2.5-7B-Instruct-Q4_K_M.gguf",  // al que vuelve sin demanda
  "metricas": {         // ver seccion 7; cualquier valor puede ser null
    "fuente": "nvidia-smi | contadores-windows | null",
    "gpuPorcentaje": 26, "vramUsadaMB": 7075, "vramTotalMB": 16311,
    "temperaturaC": 45, "potenciaW": 53.1,
    "cpuPorcentaje": 8, "ramUsadaMB": 14200, "ramTotalMB": 32000
  }
}
```

Reglas del balanceador:
- Nodo nuevo en el primer latido; sin latido por **10 s** -> fuera de la lista (RNF-02).
- Solo se envian consultas a nodos con `estado: "listo"`.
- Rechazar nodos cuyo `modelo`, `llamaTag` o `contextoPorConsulta` no coincidan con los de `cluster.json` (consistencia, RNF-13).
- Respuesta al latido: `200 {"ok":true}`, o `409 {"ok":false,"error":"motivo"}` si el nodo se rechaza (el agente muestra el motivo en su log). A un nodo flexible: `200 {"ok":true,"orden":{"tipo":"cambiar_modelo","modelo":"<archivo>"}}` (un agente anterior ignora `orden`). La orden va en la respuesta al latido para no abrir otro canal hacia el nodo: el agente solo obedece a su coordinador.

**Inferencia** (balanceador -> llama-server): API compatible con OpenAI.

```
POST <urlInferencia>/v1/chat/completions
{ "messages": [...], "stream": true, "max_tokens": N, "temperature": T,
  "stream_options": { "include_usage": true } }
```

Respuesta por SSE (`data: {...}` ... `data: [DONE]`). **Verificado en b11714:** el ultimo chunk antes de `[DONE]` tiene `choices: []` y trae ambos: `usage` (`prompt_tokens`, `completion_tokens`, `prompt_tokens_details.cached_tokens`) y `timings` (`prompt_n`, `prompt_ms`, `predicted_n`, `predicted_ms`, `predicted_per_second`, `cache_n`). Tokens de entrada/salida de `usage`, velocidad de `timings.predicted_per_second`.

Otros endpoints utiles de llama-server: `GET /health` (200 listo, 503 cargando), `GET /metrics` (formato Prometheus, requiere `--metrics`), `POST /tokenize` (contar tokens exactos).

## 6. Balanceador: diseno esperado

Node.js liviano. Dependencias minimas (Express esta bien; nada de frameworks pesados ni servidor de base de datos). Contrasenas con `crypto.scrypt` (modulo nativo). Sesion con cookie firmada (HMAC con `crypto`) o equivalente simple.

### Algoritmo de balanceo (RF-23, RF-24)
- **Peso de una consulta** = tokens del historial enviado + `max_tokens`. Estimar tokens como `caracteres / 4`, o usar `/tokenize` si no agrega latencia relevante.
- **Capacidad de un nodo** = `tokensPorSegundo` (medido en la instalacion).
- **Carga relativa** = suma de pesos en proceso en ese nodo / capacidad.
- Elegir el nodo `listo` con **menor carga relativa** que tenga un slot libre (consultas activas < `paralelo`). La carga se calcula **contando la consulta nueva**: `(pesos en proceso + peso nuevo) / capacidad`. Asi, entre dos nodos libres gana el mas rapido y una consulta pesada va al nodo con mas capacidad libre.
- Sin slots libres en ningun nodo -> **cola** FIFO de tamano limitado; cola llena -> HTTP 503 "ocupado" (contrapresion).
- Fallo del nodo **antes del primer token** -> reintentar en otro nodo (excluyendo el que fallo). Fallo **a mitad** de la respuesta -> desde el 18/11/2026 **se continua** en otro nodo del mismo modelo (o en el mismo cuando se recupera, esperando hasta `esperaContinuarMs`, 30 s): lo ya escrito va como ultimo mensaje del asistente y llama-server lo sigue ("prefill"), sin repetir. Solo si no aparece ningun nodo, error `cortada` al usuario. Igual con una respuesta que llega a `max_tokens`: se pide la continuacion hasta `maxContinuaciones` (2) veces. Probado matando llama-server a mitad de un informe del 14B: siguio sola y termino sin error.
- Un nodo que falla (no conecta, no responde, HTTP 503, o corta a mitad) queda **penalizado**: no recibe consultas por `penalizacionMs` o hasta que su latido pase de no listo a `listo`. Un HTTP 500 no penaliza (puede ser culpa de la consulta), solo se reintenta en otro nodo.
- Hecho (RF-27): estrategias intercambiables `carga-relativa` (la normal), `menos-conexiones` y `round-robin` (`balanceo.service.js`). La de arranque en `config/balanceador.json` (`estrategia`); se cambia en marcha desde `/nodos` (selector "Balanceo") o con `PUT /api/balanceo/estrategia`, sin guardarse. `node evaluacion/carga.js --comparar` corre la misma carga con las tres y deja una tabla.

### Persistencia (hecho: SQLite)
Un archivo SQLite con el modulo nativo `node:sqlite` (sin servidor de base de datos, RNF-14), solo en el equipo del balanceador. Esquema en `balanceador/src/db.js`:
- `usuarios`: 3 usuarios de prueba con hash de contrasena.
- `conversaciones` + `mensajes`: una fila por mensaje; toda consulta filtra por el usuario de la sesion.
- `consultas`: una fila por consulta (usuario, conversacion, nodo, tokens entrada/salida, tiempo hasta primer token, tiempo total, tokens/s, resultado, fecha). Base de los modulos de consumo y de las pruebas.
- Transacciones para lo que escribe varias filas (guardar una conversacion).
- MySQL se descarto: seria un servidor mas en la misma PC (que ya es el punto unico de falla) y una dependencia, sin mejorar nada de lo que se evalua.
- Script `semilla` que crea los 3 usuarios con conversaciones de ejemplo (RF-02). Usuarios genericos `admin1`, `admin2`, `admin3` (se cambian en `scripts/semilla.js` o desde Perfil).

### Configuracion de Alan (RF-11 a RF-13)
Un unico archivo, por ejemplo `balanceador/config/alan.json`, con prompt de sistema, temperatura y `max_tokens`. Lo agrega el balanceador al principio de cada consulta; el navegador nunca lo envia ni lo puede cambiar. Borrador del prompt:

> Eres Alan, el mayordomo personal del usuario. Hablas siempre en espanol, con un tono formal, cortes y sereno, como un mayordomo ingles de una gran casa. Te diriges al usuario como "señor {nombre}" o simplemente "señor". Eres servicial y preciso: respondes con claridad y sin rodeos innecesarios. Nunca abandonas el personaje. Si no sabes algo, lo reconoces con cortesia.

`{nombre}` lo reemplaza el balanceador con el nombre del usuario logueado.

### Modulos de la web (todo servido por el balanceador)
1. **Login** (RF-01 a RF-04).
2. **Chat** con lista de conversaciones, streaming y conversaciones independientes por usuario (RF-05 a RF-10).
3. **Monitoreo de nodos** (RF-28 a RF-30): tarjeta por nodo ("Nodo 1: RTX 5060 Ti"), estado, consultas activas/slots, carga relativa, tokens/s, metricas de hardware con grafico en el tiempo. Actualizacion cada 1-2 s (polling o SSE).
4. **Consumo** (RF-31 a RF-34): tokens por usuario, tokens por nodo, que nodos atendieron a cada usuario, ultimas consultas.

Frontend: HTML + CSS + JS sin build (sin React ni bundler). Graficos con Chart.js desde CDN. Estilos en un CSS aparte con variables, para poder cambiar la estetica sin tocar la logica (RF-14). Todas las paginas y la API (salvo `/api/nodos/latido` y el login) requieren sesion (RNF-08).

## 7. Metricas de hardware del nodo (hecho, RF-18)

`agente.js` (desde la version 1.1.0) lee las metricas cada 3 s y las envia en el objeto `metricas` del latido (forma en la seccion 5). Tambien se ven en `GET /estado` del agente.

- **NVIDIA** (`fuente: "nvidia-smi"`): `nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits`. Con varias tarjetas se toma la del indice de `dispositivo` en `config.json` (`CUDA0` -> 0) si coincide el nombre; si no, la de mas memoria.
- **AMD o Intel en Windows** (`fuente: "contadores-windows"`): `metricas-gpu.ps1`, un proceso de PowerShell que el agente deja corriendo y que escribe una linea JSON por lectura. Lee los contadores de rendimiento por WMI (`Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine` y `..._GPUAdapterMemory`) y **no** con `Get-Counter`, porque los nombres de `Get-Counter` cambian con el idioma de Windows. Toma el adaptador con mas memoria dedicada en uso; el uso es el del motor mas ocupado (como el Administrador de tareas), no solo el motor 3D, porque Vulkan puede trabajar en otro motor. Temperatura y potencia **no estan disponibles de forma estandar**: van `null` y la web muestra "No disponible".
- **Procesador y memoria del equipo**: modulo `os` de Node, en todos los nodos.
- Una lectura que falla no tumba el agente: ese dato va `null`, el motivo queda en el log (sin repetirse en cada lectura) y el lector de PowerShell se reinicia con espera creciente, hasta 60 s. Si la GPU deja de informar por mas de 12 s, sus valores pasan a `null` en vez de quedar congelados.
- En el balanceador: `src/registro.js` sanea lo que llega, `src/metricas.js` guarda las muestras y `publico/js/vistas/nodos.js` las grafica.

## 8. Requerimientos (resumen)

Prioridad: D = Debe (MVP), Db = Deberia, P = Podria.

- **Usuarios:** RF-01 login (D), RF-02 3 usuarios de prueba con chats de ejemplo (D), RF-03 aislamiento entre usuarios (D), RF-04 cerrar sesion (D).
- **Chat:** RF-05 enviar/recibir (D), RF-06 streaming (D), RF-07 contexto (D), RF-08 varias conversaciones (D), RF-09 persistencia (D), RF-10 uso simultaneo (D).
- **Alan:** RF-11 nombre Alan (D), RF-12 mayordomo, trata de "señor" (D), RF-13 configuracion unica no editable desde el navegador (D), RF-14 estetica personalizable (Db).
- **Nodos:** RF-15 mismo modelo y API (D), RF-16 estado (D), RF-17 caracteristicas (D), RF-18 metricas de hardware (D), RF-19 auto-reinicio (Db).
- **Balanceador:** RF-20 enrutar (D), RF-21 alta automatica (D), RF-22 baja por silencio (D), RF-23 peso y carga relativa (D), RF-24 menor carga relativa (D), RF-25 reintento antes del primer token (D), RF-26 cola y 503 (D), RF-27 estrategias intercambiables (P).
- **Monitoreo:** RF-28 estado por nodo (D), RF-29 metricas en el tiempo (D), RF-30 tokens/s (D).
- **Consumo:** RF-31 registro por consulta (D), RF-32 tokens por usuario y nodo (D), RF-33 nodos por usuario (D), RF-34 ultimas consultas (Db).
- **Evaluacion:** RF-35 herramienta de carga con N usuarios simulados (D), RF-36 comparacion con un modelo en la nube con el mismo set de preguntas (D).

No funcionales: RNF-01 sigue con nodos caidos; RNF-02 baja en <= 10 s; RNF-03 alta sin reiniciar; RNF-04 transparencia; RNF-05 primer token < 3 s sin carga (a validar); RNF-06 escala con nodos; RNF-07 contrasenas con hash; RNF-08 todo con sesion; RNF-09 solo red Tailscale; RNF-10 datos no salen salvo la prueba de nube; RNF-11 nodos sin estado; RNF-12 instalacion con un script; RNF-13 misma version y modelo; RNF-14 tecnologia liviana; RNF-15 costo cero.

**Fuera de alcance:** registro de usuarios y recuperacion de contrasena, despliegue publico, entrenamiento del modelo, dividir una consulta entre nodos, balanceador de respaldo.

## 9. Demo de la defensa (criterios de aceptacion)

1. Los 3 usuarios inician sesion a la vez, cada uno ve solo lo suyo, Alan responde como mayordomo.
2. Con la herramienta de carga, el modulo de monitoreo muestra la carga pareja y las consultas pesadas yendo a los nodos con mas capacidad libre.
3. Se apaga el nodo 2 o 3 en vivo: el chat sigue respondiendo.
4. Se enciende de nuevo: recibe consultas sin tocar el balanceador.
5. El modulo de consumo muestra tokens por usuario y por nodo.
6. Resultados con 1, 2 y 3 nodos, y comparacion con la nube.

## 10. Estructura de carpetas

```
/
  CLAUDE.md
  README.md             guia general (estructura, modulos, sin Tailscale, credenciales, modelos)
  nodo/                 kit del nodo: los .bat, agente.js, LEEME.txt; scripts/ (instaladores, probar-nodo.sh, metricas-gpu.ps1)
  balanceador/
    servidor.js         entrada (prepara la base y abre el puerto)
    src/app.js          app Express
    src/routes/ controllers/ services/ models/ db/ middlewares/ utils/   (ver LEEME.txt)
    config/alan.json    personalidad de Alan
    config/balanceador.json
    publico/            frontend: vistas/ (HTML), css/ (base + vistas/), js/ (comun/, vistas/, chat/), vendor/
    .env                ALAN_DB = ruta de la base SQLite (no versionar; modelo en .env.ejemplo)
    scripts/semilla.js
    despliegue/         alan-balanceador.service (systemd) y Caddyfile
  evaluacion/
    carga.js            usuarios simulados (RF-35)
    comparacion.js      cluster vs nube (RF-36), clave de API por variable de entorno
    preguntas.json
  docs/                 DESCRIPCION_PROYECTO.md (descripcion completa), avance.md
```

## 11. Orden de trabajo sugerido

1. Instalar y probar los 3 nodos (`probar-nodo.sh` entre PCs).
2. Balanceador minimo: latidos, lista de nodos, proxy de streaming a un nodo, endpoint `/api/estado`.
3. Balanceo por carga relativa, cola, reintento. Probar apagando nodos.
4. Login, usuarios de prueba, conversaciones persistentes, Alan.
5. Registro de consultas y modulos de monitoreo y consumo. Metricas de hardware en el agente.
6. Herramientas de carga y comparacion. Mediciones con 1, 2 y 3 nodos.
7. Documentacion y ensayo de la demo (con video de respaldo).

## 12. Reglas para Claude Code

- Mantener la solucion minima y confiable: MVP, no producto completo. Ante la duda, la opcion mas simple.
- No agregar dependencias sin necesidad clara; preferir modulos nativos de Node.
- No cambiar las versiones fijas (llama.cpp b11714, modelo, contexto 8192) en un solo lugar: tienen que ser iguales en todos los nodos.
- Todo lo que se pueda probar sin GPU, probarlo con un llama-server simulado (un servidor HTTP que imite `/health` y `/v1/chat/completions` con SSE).
- Codigo, mensajes y textos de la interfaz en espanol.

## 13. Deseados (no obligatorios)

Para hacer si sobra tiempo; nada de esto lo pide un requerimiento.
- **Temperatura y potencia de GPUs AMD.** Hoy van `null` ("No disponible"): Windows no las expone y AMD no trae un equivalente de `nvidia-smi`. Opcion mas simple: LibreHardwareMonitor (.NET, MPL 2.0) cargado desde `nodo/scripts/metricas-gpu.ps1`, con la misma regla de que si falla los valores quedan `null`. Hay que confirmar que reconozca la RX 9060 XT (probarlo en la PC de Ariel). Alternativa: SDK ADLX de AMD (C++, mas trabajo).
- **Documentos largos repartidos entre nodos** (etapa B): cortar el documento en partes, resumir cada parte en un nodo distinto a la vez y juntar los resultados.
- **Excel, PowerPoint y OpenDocument como adjuntos** (`.xlsx`, `.pptx`, `.odt`): son zip, como el `.docx`; se puede reusar el lector de `publico/js/chat/documentos.js`.
- **Colores de sintaxis en los bloques de codigo** (necesita una biblioteca).
- **Recibir imagenes** con un modelo con vision (por ejemplo Qwen2.5-VL-7B con `--mmproj` en llama-server): cambia el modelo fijo, hay que reinstalar los 3 nodos y repetir las mediciones. Alternativa sin tocar los nodos: OCR en el navegador (solo el texto de la imagen).
- **Generar imagenes** (Stable Diffusion): otro servidor y otro modelo en cada nodo, compitiendo por la memoria de la GPU con llama-server.
- **Vista previa de paginas HTML** que escribe Alan: no se puede mostrar dentro de la web sin aflojar la politica de contenido (scripts del modelo con la sesion del usuario); hoy se ve el codigo.

## 14. Decisiones pendientes del grupo

- Nombres de los 3 usuarios de prueba.
- Modelo de la nube para la comparacion (uno chico y barato, y opcionalmente uno grande como referencia).
- Modelo avanzado (Qwen3 14B): desde el 18/11 el nodo 1 es flexible (atiende el 7B y carga el 14B al pedirlo). Falta pasar a flexible el nodo de Ariel (RX 9060 XT, 16 GB: `INSTALAR.bat --flexible`) para que el avanzado tenga dos nodos posibles. Para las mediciones de 1, 2 y 3 nodos con el 7B, no pedir el avanzado durante la medicion (o instalar con `--sin-flexible`).
- Si entra la parte multiagente (nodos que ofertan por las consultas, protocolo de Red de Contratos). Si no entra, va a fuera de alcance.
- Si se aplica la gramatica que impide que Alan pase al chino en medio de una respuesta (ver "Conocido, sin arreglar" en la seccion 4).
