# Alan: clúster distribuido de IA local

Descripción completa del proyecto, con su alcance y todas sus decisiones técnicas, para armar la documentación final.

- **Materia:** Sistemas Distribuidos y Multiagentes. Ingeniería Informática, UNIDA (Paraguay).
- **Grupo:** 3 integrantes (Arturo, Ariel y Guillermo).
- **Estado al 18/11/2026:** balanceador 0.12.0, agente del nodo 1.2.0, llama.cpp b11714.
- **Registro de avance día a día:** `docs/avance.md`.

---

## 1. Qué es

Alan es un "ChatGPT propio". El modelo de lenguaje no corre en la nube sino en las PC de los integrantes, y esas PC se coordinan como un sistema distribuido.

- **Los nodos:** cada PC con GPU tiene una copia completa del modelo.
- **El balanceador:** un servidor central que recibe las consultas de los usuarios y las reparte entre los nodos según la carga de cada uno.
  - Si un nodo se cae, el sistema sigue con los demás.
  - Si aparece un nodo nuevo, se suma solo, sin configurar nada.

Para el usuario es una sola aplicación web. Inicia sesión, chatea con Alan (un asistente con personalidad de mayordomo inglés), adjunta documentos y pide informes, cartas o código que descarga en Word, PDF o como archivo. No sabe ni le importa qué PC respondió: el sistema es **transparente**.

Lo que se evalúa en la materia es la **infraestructura distribuida**: balanceo, tolerancia a fallos, transparencia y escalabilidad. Las funciones del chat son secundarias. Además se compara el clúster contra un modelo en la nube en velocidad, calidad y costo.

### 1.1 Objetivos

1. Repartir las consultas entre varios equipos heterogéneos (GPU distintas, velocidades distintas) según su capacidad real.
2. Seguir funcionando cuando un equipo se apaga o falla, incluso a mitad de una respuesta.
3. Sumar y quitar equipos en caliente, sin reiniciar nada ni editar listas.
4. Medir el comportamiento del clúster (carga, reparto, tiempos) y compararlo con la nube.
5. Costo cero: hardware propio, software libre y modelos abiertos.

### 1.2 Alcance

**Dentro del alcance (implementado):**

- Kit de instalación del nodo con un solo script, que detecta la GPU, descarga llama.cpp y el modelo, mide la velocidad y genera la configuración.
- Agente del nodo: levanta el servidor de inferencia, lo reinicia si se cae, envía latidos con su estado y métricas de hardware.
- Balanceador con registro dinámico de nodos por latidos y algoritmo de carga relativa.
  - Tres estrategias de balanceo intercambiables en marcha.
  - Slots, cola con contrapresión, reintento, penalización de nodos y continuación de respuestas cortadas.
- Dos modelos ("Alan rápido" y "Alan avanzado"), cada nodo sirve uno y el balanceador enruta por modelo.
- Aplicación web con seis módulos:
  - Login.
  - Chat con streaming.
  - Monitoreo de nodos.
  - Consumo.
  - Prueba de carga.
  - Perfil.
- Documentos adjuntos (PDF, Word, texto, código) y creación de documentos (Word y PDF con plantillas) y archivos de código.
- Persistencia en SQLite: usuarios, conversaciones, mensajes y registro de cada consulta.
- Herramientas de evaluación: carga con N usuarios simulados y comparación con un modelo en la nube.
- 44 pruebas automáticas con nodos simulados.

**Fuera del alcance:**

- Registro de usuarios y recuperación de contraseña: hay 3 usuarios de prueba.
- Despliegue público formal: la red es Tailscale. Existe un acceso HTTPS por túnel, pendiente de decisión del grupo (sección 15).
- Entrenamiento o ajuste del modelo.
- Dividir una consulta entre varios nodos (sección 2.2).
- Balanceador de respaldo: es un punto único de falla aceptado.

---

## 2. Arquitectura

```
          Navegadores (usuarios con sesión)
                        |
                        |  HTTP (web + API + SSE)
                        v
  +--------------------------------------------------+
  |  BALANCEADOR  (servidor Ubuntu "alan-balanceador") |
  |  Node.js 22 + Express 5 + SQLite (node:sqlite)   |
  |  - sirve la web y la API                         |
  |  - registro de nodos por latidos                 |
  |  - balanceo, cola, reintento, continuación       |
  |  - usuarios, conversaciones, consumo             |
  +--------------------------------------------------+
        ^  latidos cada 3 s          |  inferencia (API OpenAI, SSE)
        |  (agente -> balanceador)   v  (balanceador -> llama-server)
  +-------------+   +-------------+   +-------------+
  |  NODO 1     |   |  NODO 2     |   |  NODO 3     |   ... Nodo N
  | RTX 5060 Ti |   | RX 9060 XT  |   | RTX 3060    |
  | agente.js   |   | agente.js   |   | agente.js   |
  | llama-server|   | llama-server|   | llama-server|
  +-------------+   +-------------+   +-------------+
        todo por la red privada Tailscale (100.x.y.z)
```

### 2.1 Componentes

| Componente | Dónde corre | Tecnología | Función |
|---|---|---|---|
| Balanceador | Servidor Ubuntu propio, sin GPU (100.81.231.29, puerto 3000) | Node.js 22.13+, Express 5.1.0, `node:sqlite` | Web, API, registro de nodos, balanceo, persistencia |
| llama-server | Cada nodo (puerto 8080) | llama.cpp b11714 (CUDA o Vulkan) | Inferencia del modelo, API compatible con OpenAI |
| Agente | Cada nodo (puerto 8090) | Node.js 18+, sin dependencias | Arranca y vigila llama-server, latidos, métricas |
| Instalador | Cada nodo, una vez | Batch + PowerShell + bash (Git Bash) | Prepara el nodo de cero |
| Herramientas de evaluación | Cualquier PC de la red | Node.js, sin dependencias | Carga y comparación con la nube |

### 2.2 Principios de diseño

- **Réplicas, no partición.**
  - Cada nodo tiene el modelo completo y cada consulta se resuelve entera en un solo nodo.
  - No se reparte una consulta entre nodos: la generación de un modelo de lenguaje es secuencial, token a token, y cada token depende de todos los anteriores. Partir el modelo entre PC conectadas por internet sería mucho más lento que usar una sola.
  - La escalabilidad viene de atender **más consultas a la vez**, no de hacer una sola más rápida.
- **Nodos sin estado.**
  - Las conversaciones, los usuarios y los registros viven solo en el balanceador. En cada consulta se envía el historial completo.
  - Así cualquier nodo puede atender cualquier conversación, y perder un nodo no pierde datos.
- **Registro dinámico por latidos.**
  - No hay lista fija de nodos: un nodo existe mientras late.
  - El primer latido lo da de alta, y 10 s sin latir lo da de baja.
- **El balanceador habla directo con llama-server.**
  - El agente no está en el camino de las respuestas: no agrega latencia ni es un punto de falla de la inferencia.
  - El agente solo administra el nodo e informa.
- **Consistencia del clúster.**
  - Todos los nodos que sirven un mismo modelo usan el mismo archivo (verificado por sha256), la misma versión de llama.cpp y el mismo contexto por consulta.
  - El balanceador rechaza a los que no coinciden.
- **Tecnología liviana.**
  - Sin servidor de base de datos, sin frameworks de frontend, sin compilación.
  - Una sola dependencia en el balanceador (Express).

### 2.3 Recorrido de una consulta

1. El usuario escribe en el chat. El navegador envía `POST /api/conversaciones/<id>/mensajes` con el texto, el modelo elegido y, si hay, el documento adjunto (ya convertido a texto en el navegador).
2. El balanceador valida la sesión, el largo del mensaje y que el documento entre en el contexto. Luego guarda el mensaje del usuario en SQLite.
3. Arma la consulta en este orden:
   1. El prompt de sistema de Alan.
   2. La guía de documentos, si el pedido es un documento.
   3. Las instrucciones propias del usuario.
   4. El historial, recortado para que entre en 8192 tokens.
4. Calcula el **peso** de la consulta y pide un nodo al módulo de balanceo, que elige según la estrategia activa entre los nodos `listo` del modelo pedido con un slot libre. Si no hay slot libre, la consulta espera en la cola.
5. Envía la consulta a `llama-server` del nodo elegido, en streaming (SSE).
6. Reenvía al navegador cada trozo de texto apenas llega, con eventos propios: `inicio`, `texto`, `fin` y `error`.
7. Si el nodo falla, reintenta o continúa en otro nodo (sección 6).
8. Al terminar, guarda la respuesta y registra la consulta: usuario, nodo, modelo, tokens, tiempos, tokens/s y resultado. Luego libera el slot, y la cola despacha la siguiente consulta.

---

## 3. Infraestructura y red

- **Red privada: Tailscale.**
  - Una sola tailnet con los 3 integrantes. Cada equipo tiene una IP 100.x.y.z fija y el tráfico va cifrado (WireGuard).
  - Los nodos pueden estar en casas distintas, detrás de NAT, sin abrir puertos del router.
  - El firewall de Windows de cada nodo se abre solo para `100.64.0.0/10`.
- **Servidor del balanceador:**
  - Ubuntu Server 26.04 en la casa de Arturo: 8 núcleos, 15 GB de RAM, sin GPU.
  - Corre como servicio de systemd (`balanceador/despliegue/alan-balanceador.service`), arranca con el equipo y se reinicia solo. Usa menos de 100 MB de RAM.
  - La base de datos está fuera del repositorio (`/home/arturo/alan-datos/alan.db`, ruta en `balanceador/.env`).
  - Hasta el 17/11/2026 corría en la PC de Arturo, junto al nodo 1. Se separó para que apagar esa PC solo tumbe un nodo.
- **Puertos:**

  | Servicio | Puerto |
  |---|---|
  | llama-server | 8080 |
  | Agente | 8090 |
  | Balanceador | 3000 |

- **Acceso HTTPS por túnel (opcional):** `https://sistemasdistribuidos.playit.plus`.
  - Túnel de playit.gg hacia Caddy, en el servidor, que obtiene el certificado de Let's Encrypt y reenvía a `localhost:3000` sin acumular el streaming.
  - Saca la web de la red privada: queda como decisión del grupo.
- **Actualización del servidor:** `git pull`, `npm ci --omit=dev` y `systemctl restart alan-balanceador`.
  - Se hace cuando no hay consultas en curso.
  - La web detecta el cambio de versión (cabecera `X-Alan-Version`) y ofrece recargar.

**Versiones fijas.** Están en `cluster.json` en la raíz, que es la única fuente de estos valores.

| Elemento | Valor |
|---|---|
| llama.cpp | release b11714 |
| Modelo rápido | `Qwen2.5-7B-Instruct-Q4_K_M.gguf` (bartowski, unos 4,7 GB) |
| Modelo avanzado | `Qwen_Qwen3-14B-Q4_K_M.gguf` (bartowski, unos 9 GB) |
| Contexto por consulta | 8192 tokens, igual en todos los nodos |
| Sistema de los nodos | Windows 11, scripts en Git Bash |
| Node.js | 18+ en los nodos, 22.13+ en el balanceador |

---

## 4. El nodo

### 4.1 Instalación (`nodo/INSTALAR.bat`)

Un solo punto de entrada para cualquier PC nueva. `INSTALAR.bat` llama a `scripts/instalar.ps1`, que a su vez ejecuta `scripts/instalar-nodo.sh`. Con `--sin-tailscale` se instala para una red local, sin Tailscale (ver `README.md`, sección 6).

1. Instala con winget lo que falte: Git, Node LTS y Tailscale. Conecta Tailscale y revisa el driver de la GPU.
2. Lee `cluster.json`. Usa como identificador del nodo su nombre en Tailscale, que es único en la tailnet. Falla si el coordinador no está en la misma tailnet.
3. Detecta la GPU y elige el build de llama.cpp:
   - RTX 50xx (Blackwell): CUDA 12.8+ o 13.x.
   - Otras NVIDIA: CUDA 12 más `cudart`.
   - AMD: Vulkan.
   - Plan B universal: Vulkan.
4. Descarga y verifica el modelo por sha256. Elige la GPU con más VRAM.
5. Mide la velocidad real con `llama-bench`. Ese número, en tokens/s, es la **capacidad** que usa el balanceo.
6. Genera `nodo/config.json`:
   - Slots: 4 si hay 11 GB de VRAM o más; si no, 2. El 14B usa como máximo 2.
   - Contexto total = 4096 × slots.
7. Abre el firewall solo para Tailscale.

El instalador es idempotente, se puede volver a ejecutar. Avisa si hay un antivirus de terceros: Norton puso llama-server en cuarentena en la PC de Arturo. También falla si el proyecto está en OneDrive. Todo queda dentro de la carpeta `nodo/`.

El modelo se elige con `--modelo rapido|avanzado`. Para el avanzado se exigen 15 GB de VRAM.

Para dejar un nodo **flexible** (sección 6.5) alcanza con un doble clic en `nodo/INSTALAR-FLEXIBLE.bat`, que hace estos pasos solo: actualiza el proyecto (`git pull`), cierra el nodo si está abierto, ejecuta el instalador con `--flexible` y vuelve a abrir el nodo. El instalador baja los archivos grandes en 8 partes a la vez, y si la descarga se corta sigue donde quedó.

Con `--flexible` el instalador:
- Descarga, verifica y mide todos los modelos de `cluster.json` que entran en su GPU.
- Los guarda en `config.json` (`modelosFlexibles`) con los slots y la velocidad de cada uno.
- Arranca con Alan rápido.
- Se recuerda en las próximas instalaciones; `--sin-flexible` lo quita.

### 4.2 Agente (`nodo/agente.js`, versión 1.2.0)

- Arranca `llama-server` con los parámetros de `config.json`, más `--kv-unified --kv-unified-per-slot <contexto>`.
- **Vigila llama-server:** si el proceso muere o deja de responder, lo reinicia con espera creciente (2 s × reinicios, hasta 30 s).
- **Envía un latido** al balanceador cada 3 s. Cuando cambia el estado de llama-server lo envía en el momento, sin esperar.
  - Estados: `cargando`, `listo`, `sin_respuesta` y `caido`.
- **Expone su estado** en `GET /estado` (puerto 8090).
- **Lee métricas de hardware** cada 3 s y las envía en el latido:
  - **NVIDIA:** `nvidia-smi` da uso de GPU, VRAM, temperatura y potencia.
  - **AMD o Intel:** `metricas-gpu.ps1` lee los contadores de Windows por WMI. No usa `Get-Counter`, porque sus nombres cambian con el idioma. Temperatura y potencia van `null`, porque Windows no las expone.
  - **Procesador y RAM:** módulo `os` de Node.
  - Una lectura que falla deja ese dato en `null` y nunca tumba el agente. Si la GPU deja de informar por más de 12 s, sus valores pasan a `null` en vez de quedar congelados.
- Si ya hay un agente abierto (puerto 8090 ocupado), se cierra sin tocar nada.
- **Nodo flexible** (desde 1.2.0):
  - Anuncia en el latido los modelos que puede cargar (`modelosPosibles`) y su modelo de siempre (`modeloBase`).
  - Cuando la respuesta al latido trae `{ orden: { tipo: "cambiar_modelo", modelo } }`, cierra llama-server y lo abre con el otro modelo. Mientras tanto late `cargando` con el modelo nuevo.
  - Solo acepta modelos de su lista y solo órdenes de su coordinador.
  - Mientras se cierra el proceso viejo, no toma en cuenta su `/health`, para no anunciar como listo un modelo que todavía no cargó.

**La caché unificada (`--kv-unified`)** es una decisión medida. Con la caché separada por slot, la que pone llama-server por defecto al fijar `-np`, solo se procesan juntas las consultas de slots contiguos. En la práctica, con 2 o 3 consultas a la vez cada una iba a menos de la mitad de velocidad.

Medido en la RTX 5060 Ti con el 7B:

| Consultas a la vez | Caché separada | Caché unificada |
|---|---|---|
| 1 | 83,7 t/s | 84,3 t/s |
| 2 | 35,1 t/s | 79,6 t/s |
| 3 | 33,2 t/s | 75,4 t/s |
| 4 | 68,8 t/s | 69,1 t/s |

Se confirmó también en la RTX 3060 (CUDA 12) y en la RX 9060 XT (Vulkan).

### 4.3 Nodos del grupo

| Nodo | Equipo | GPU | Backend | Modelo | Velocidad medida | Slots |
|---|---|---|---|---|---|---|
| 1 | pcarturomesa (Arturo) | RTX 5060 Ti 16 GB | CUDA 13 | **Flexible:** rápido por defecto, avanzado al pedirlo | 85,6 t/s (7B) / 44,9 t/s (14B) | 4 / 2 |
| 2 | pc-ariel (Ariel) | RX 9060 XT 16 GB | Vulkan | Rápido (7B) | 38,4 t/s | 4 |
| 3 | Guillermo | RTX 3060 12 GB | CUDA 12 | Rápido (7B) | 64,2 t/s | 4 |

El número de cada nodo es fijo: se guarda en la base del balanceador, así "Nodo 1" es siempre el mismo equipo aunque se reinicie el balanceador.

---

## 5. Modelos: Alan rápido y Alan avanzado

Desde el 17/11/2026 el clúster sirve dos modelos, declarados en `cluster.json` (`modelos`).

| | Alan rápido | Alan avanzado |
|---|---|---|
| Modelo | Qwen2.5 7B Instruct, Q4_K_M | Qwen3 14B, Q4_K_M |
| Tamaño | unos 4,7 GB | unos 9 GB |
| VRAM mínima | cualquiera de las del grupo | 15 GB |
| Slots máximos | 4 | 2 |
| Velocidad (5060 Ti) | unos 85 t/s | unos 45 t/s |
| Uso | día a día, respuestas al instante | mejor razonamiento y redacción |

- **Cada nodo sirve un modelo a la vez:** los dos juntos no entran en 16 GB.
  - El balanceador sabe cuál tiene cargado cada nodo por el archivo que anuncia en el latido.
  - Un nodo flexible cambia de modelo según la demanda (sección 6.5).
- **Opciones del 14B:** cada consulta lleva `opcionesConsulta`:
  - `enable_thinking: false`: sin razonamiento visible.
  - `top_p 0.8` y `top_k 20`.
- **Enrutamiento:** el usuario elige el modelo en el chat y la consulta va **solo** a nodos de ese modelo. El balanceo, la cola y el reintento funcionan por modelo.
- **Sin nodos para el modelo elegido:**
  - Si un nodo flexible lo puede cargar, la consulta espera en la cola mientras ese nodo cambia.
  - Si no, error 503 `sin_nodos` con un mensaje propio.
- **Registro:** el modelo queda guardado en cada respuesta y en el registro de consultas.

---

## 6. El balanceador

### 6.1 Registro dinámico de nodos (`registro.service.js`)

- **Latido:** `POST /api/nodos/latido` cada 3 s. No pide sesión, porque lo usan los agentes. Contenido:
  - Identidad del nodo y direcciones de llama-server y del agente.
  - GPU, backend y VRAM.
  - Modelo, versión de llama.cpp, contexto y slots.
  - Tokens/s medidos, estado, reinicios y tiempo activo.
  - Métricas de hardware.
- **Alta:** con el primer latido válido (RNF-03).
- **Baja:** si pasan **10 s** sin latido, el nodo sale de la lista (RNF-02). Medido: sale a los 10,0 s de su último latido.
- **Validación (RNF-13):**
  - Se rechaza el nodo si su modelo no está en la lista, o si `llamaTag` o `contextoPorConsulta` no coinciden con `cluster.json`.
  - Respuesta: `409 {"ok":false,"error":"motivo"}`. El agente muestra el motivo y el nodo aparece como rechazado en Monitoreo.
- **Saneo:** cada campo se valida por tipo y largo, y las URL tienen que ser `http`.
- **Qué nodos pueden recibir consultas:** solo los que están `listo` y no están penalizados.
- **Eventos:** altas, bajas, cambios de estado, fallos y cambios de estrategia. Quedan en una lista que muestra la página de Nodos.

### 6.2 Cómo se balancea (`balanceo.service.js`)

**Definiciones:**

- **Peso de una consulta** = tokens estimados del historial enviado (caracteres / 4) + `max_tokens` de la respuesta. Mide cuánto trabajo le va a dar la consulta al nodo: leer el contexto y generar la respuesta.
- **Capacidad de un nodo** = sus tokens por segundo, medidos con `llama-bench` en la instalación. Si un nodo no informa velocidad, se usa `capacidadPorDefecto` (20).
- **Carga relativa de un nodo** = suma de los pesos de las consultas que tiene en proceso / capacidad. Se lee como "segundos de trabajo pendiente": un nodo con carga 10 tardaría unos 10 s en vaciarse.
- **Slots:** cada nodo atiende a la vez como máximo `paralelo` consultas (4 o 2). Un nodo con todos los slots ocupados no se elige.

**Elección del nodo, paso a paso:**

1. **Candidatos:** nodos `listo`, no penalizados, del modelo pedido, sin contar los nodos donde esta consulta ya falló.
2. Si no hay ninguno, la consulta se rechaza con `sin_nodos` (503).
3. **Libres:** los candidatos que tienen un slot libre.
4. Si no hay ninguno libre, la consulta va a la **cola**.
5. Entre los libres, elige la **estrategia activa**.

#### Estrategia 1: carga relativa (la normal)

Elige el nodo que queda con **menor carga relativa contando la consulta nueva**:

```
carga(nodo) = (pesos en proceso en el nodo + peso de la consulta nueva) / capacidad del nodo
```

Contar la consulta nueva es lo que hace funcionar el algoritmo:

- **Entre dos nodos libres gana el más rápido.** Con 0 en proceso, la carga es peso / capacidad, y es menor donde la capacidad es mayor.
- **Una consulta pesada va al nodo con más capacidad libre,** no simplemente al de menos consultas.
- **Un nodo lento no se queda sin trabajo:** cuando el rápido se carga, el lento pasa a tener la menor carga relativa y recibe consultas.

*Ejemplo.* Nodo 1 a 85,6 t/s con dos consultas en proceso (peso total 5000), y nodo 2 a 38,4 t/s libre. Llega una consulta de peso 2500.

| Nodo | Cálculo | Carga | Resultado |
|---|---|---|---|
| Nodo 1 | (5000 + 2500) / 85,6 | 87,6 | |
| Nodo 2 | (0 + 2500) / 38,4 | 65,1 | elegido |

Si el nodo 1 hubiera estado libre, su carga habría sido 2500 / 85,6 = 29,2 y lo habría elegido a él.

#### Estrategia 2: menos conexiones

Elige el nodo libre con **menos consultas en curso**, sin mirar su velocidad ni el peso de las consultas. Ante un empate gana el de menor número. Es la estrategia clásica de los balanceadores web. Aquí rinde peor, porque trata igual a una GPU de 85 t/s que a una de 38.

#### Estrategia 3: round-robin

Elige los nodos por turno, en orden de número, sin mirar carga ni velocidad. Se saltean los que no tienen slot libre. Es la referencia más simple.

**Comunes a las tres:**

- Todas respetan los slots, la cola, el reintento, la penalización y el filtro por modelo.
- La estrategia de arranque sale de `config/balanceador.json` (`estrategia`).
- Se cambia en marcha desde la página Nodos (selector "Balanceo") o con `PUT /api/balanceo/estrategia`.
- El cambio queda en los eventos y no se guarda: al reiniciar vuelve la del archivo.
- `node evaluacion/carga.js --comparar` corre la misma carga con las tres estrategias y deja una tabla comparativa.

**Comparación medida con 2 nodos reales.** Nodos: 5060 Ti y RX 9060 XT, con el 7B. Carga: 12 usuarios × 3 consultas por estrategia.

| Estrategia | Duración | t/s del clúster | Primer token p95 | Respuesta p95 | Reparto nodo 1 / nodo 2 |
|---|---|---|---|---|---|
| Carga relativa | 58,0 s | **215,5** | **9,0 s** | **29,7 s** | 75 % / 25 % |
| Menos conexiones | 59,4 s | 192,9 | 12,4 s | 30,8 s | 78 % / 22 % |
| Round-robin | 65,3 s | 183,6 | 10,7 s | 37,4 s | 69 % / 31 % |

Carga relativa saca el mayor rendimiento total y la menor cola de respuestas. Round-robin, al mandarle más trabajo al nodo lento, es la más lenta.

### 6.3 Cola y contrapresión

- **Cola FIFO:** si ningún nodo del modelo tiene un slot libre, la consulta espera su turno en una cola única de tamaño `maxCola` (20).
- **Despacho:** cada vez que se libera un slot o cambia la lista de nodos, la cola se recorre en orden y cada consulta que ya tiene un nodo libre de su modelo sale.
- **Espera máxima:** 60 s (`esperaMaxColaMs`). Pasado ese tiempo, se responde 503 `ocupado`.
- **Cola llena:** 503 `ocupado` en el momento (contrapresión). Es mejor rechazar rápido que acumular esperas infinitas.
- **Cancelación:** si el usuario cancela mientras espera, la consulta sale de la cola.
- **Errores antes de responder:** la respuesta HTTP empieza recién con el primer token. Antes de eso, los errores son códigos HTTP normales: 503 `ocupado` o `sin_nodos`, 400 `consulta_invalida`.

### 6.4 Tolerancia a fallos (`inferencia.service.js`)

| Situación | Qué hace el sistema | Qué ve el usuario |
|---|---|---|
| El nodo falla **antes del primer token** (no conecta, no responde, HTTP 503) | Penaliza el nodo y reintenta en otro, excluyendo el que falló (RF-25) | Nada, solo un poco más de espera |
| El nodo responde HTTP 500 | Reintenta en otro nodo, sin penalizar: puede ser culpa de la consulta | Nada |
| El nodo rechaza la consulta (HTTP 4xx) | No reintenta: no serviría | Error de consulta inválida |
| El nodo se cae **a mitad de la respuesta** | Penaliza el nodo y continúa en otro nodo del mismo modelo, o en el mismo cuando se recupera (espera hasta 30 s) | La respuesta sigue, sin repetir texto y sin error |
| La respuesta llega a `max_tokens` | Pide la continuación hasta 2 veces, mientras entre en el contexto | Una respuesta completa |
| No aparece ningún nodo en 30 s para continuar | Guarda la respuesta como incompleta | Error `cortada` y botón "Reintentar" |
| El nodo deja de latir | Sale de la lista a los 10 s; las consultas nuevas van a los demás | Nada |
| Se apaga el balanceador | Cae todo: punto único de falla aceptado. Al volver, los nodos se registran solos en 3 s y no se pierde nada | No puede usar el sistema |

**Continuación de una respuesta cortada ("prefill").** Lo ya escrito se envía como último mensaje del asistente, y `llama-server` lo continúa desde donde quedó. Se verificó en b11714: siguió "Tie" con "rra...".

- Cada tramo se pide con el `max_tokens` que queda libre en el contexto.
- El usuario ve una sola respuesta.
- El resultado registra cuántos intentos, continuaciones y reanudaciones hubo.

*Prueba real:* se mató llama-server del nodo 1 a los 8 s de un informe del 14B. El agente lo reinició, el balanceador esperó, y la respuesta terminó sola en 43 s, sin repetir texto y sin error.

**Penalización.** Un nodo que falla no recibe consultas por `penalizacionMs` (10 s), o hasta que su latido pase de un estado no listo a `listo`, lo que ocurra primero.

**Tiempos de espera**, en `config/balanceador.json`:

| Clave | Valor | Para qué |
|---|---|---|
| `timeoutConexionMs` | 3 s | conectar con llama-server |
| `timeoutPrimerTokenMs` | 30 s | esperar el primer token |
| `timeoutInactividadMs` | 30 s | silencio a mitad de la respuesta |
| `expiracionNodoMs` | 10 s | baja de un nodo sin latidos |
| `penalizacionMs` | 10 s | penalización de un nodo que falló |
| `maxCola` | 20 | tamaño de la cola |
| `esperaMaxColaMs` | 60 s | espera máxima en la cola |
| `esperaContinuarMs` | 30 s | espera de un nodo para continuar una respuesta |
| `maxContinuaciones` | 2 | continuaciones por largo máximo |

### 6.5 Nodos flexibles: asignación de modelos según la demanda

**El problema.** Con un modelo fijo por nodo, el clúster queda partido en grupos que no se ayudan entre sí.
- Si el avanzado está solo en el nodo 1, ese modelo no tiene balanceo ni tolerancia a fallos.
- Además, el 7B pierde a la GPU más rápida.

**La solución.** Las GPU de 16 GB son **flexibles**: tienen los dos modelos descargados, cargan uno a la vez y el balanceador decide cuál según lo que se pide. Es asignación dinámica de recursos: el rol de cada nodo no es fijo, lo define la demanda.

**Cómo se da la orden.**
- El balanceador no abre otro canal hacia el nodo: la orden va en la **respuesta al latido** (`orden: cambiar_modelo`).
- El agente solo obedece a su coordinador, el mismo en el que ya confía para latir.
- La orden llega en el próximo latido, a lo sumo 3 s después.

**Reglas** (`balanceo.service.js`, revisadas al encolar, al despachar la cola y cada 1 s):

1. **Modelo sin nodos cargados.** Si llega una consulta de un modelo que ningún nodo tiene cargado, pero un nodo flexible lo puede cargar, la consulta **espera en la cola** (no es 503) y ese nodo cambia de modelo.
2. **Escalar.** Si un modelo ya tiene nodos pero sus consultas esperan en la cola más de `escalarTrasMs` (15 s), se suma otro nodo flexible. Para sumar capacidad nunca se toma al último nodo de otro modelo.
3. **Qué nodo cambia.** Primero uno que no sea el último de su modelo; después, el que tenga menos consultas en curso; después, el más rápido con el modelo nuevo.
4. **Último nodo de su modelo: drena.**
   - Primero termina lo que tiene en curso.
   - Solo cambia si está libre (y no hay pedidos de su modelo esperando), o si ya lleva `minimoEnModeloMs` (60 s) con ese modelo.
   - Así dos modelos se turnan una GPU sin cambiar a cada rato.
5. **No es el último de su modelo: cambia enseguida.** Lo que estaba respondiendo se corta y **sigue en otro nodo de su modelo**, con la misma continuación que se usa cuando un nodo se cae (sección 6.4). El corte por el cambio no penaliza al nodo.
6. **Ceder por ocupación.** Un nodo flexible libre, cuyo modelo nadie pidió en `cederTrasMs` (60 s), pasa a otro modelo que tiene ocupada al menos la mitad de sus slots (`ocupacionParaSumar`, 0,5), sin esperar a que haya cola. Así no queda una GPU quieta con un modelo que nadie usa mientras el otro trabaja con menos nodos. Si después se pide el modelo que dejó, se vuelve a cargar con la regla 1.
7. **Vuelta a casa.** Sin pedidos del modelo cargado por `volverAlBaseTrasMs` (5 min), y sin consultas en curso, el nodo vuelve a su modelo de siempre. No vuelve si sin él los demás nodos de ese modelo quedarían con la mitad o más de sus slots ocupados (evita el ida y vuelta con la regla 6).
8. **Cambio fallido.** Un cambio que no termina en `maxCambioModeloMs` (2 min) se da por fallido.
9. **Durante el cambio,** el nodo no recibe consultas.

**Medido con la RTX 5060 Ti real:**

| Caso | Resultado |
|---|---|
| Consulta del rápido | 0,4 s |
| Primer pedido del avanzado (el nodo cambia de modelo) | respuesta a los 9,1 s; cambio en 8,5 s |
| Avanzado ya cargado | 0,1 s |
| Rápido otra vez, con el nodo libre | cambio en 5,3 s |
| Respuesta larga del rápido y, a mitad, un pedido del avanzado (el nodo es el único) | la larga termina entera (8,5 s), después cambia; el avanzado esperó 16 s |
| 90 s sin pedidos del avanzado (configuración de prueba) | vuelve solo al rápido en 6,8 s |

**En la web:**
- **Nodos:** la tarjeta dice "flexible" y "Cambiando a Alan avanzado" o "Termina lo suyo y pasa a…". Cada cambio queda en los eventos ("Cambio de modelo"), con su motivo y su duración.
- **Chat:** el selector muestra "Se prepara al pedirlo", y mientras se espera dice "Preparando Alan avanzado: un equipo lo está cargando…".

**Qué cambia para la defensa:**
- Con el nodo de Ariel también flexible, Alan avanzado tiene dos nodos posibles: si se cae uno, lo carga el otro.
- Cuando nadie usa el avanzado, las tres GPU atienden el 7B.

### 6.6 Estructura del software

Aplicación **Express 5** por capas, sin compilación.

```
balanceador/
  servidor.js               entrada: prepara la base, abre el puerto, apagado ordenado
  src/app.js                arma la app: cabeceras, /api, páginas, errores
  src/routes/               URL -> controlador
  src/controllers/          leen el pedido, llaman a los servicios, arman la respuesta
  src/services/             la lógica, sin HTTP:
    registro                nodos por latidos, eventos, rechazos
    balanceo                peso, carga relativa, estrategias, slots, cola
    inferencia              streaming a llama-server, reintento, continuación
    alan                    prompt, instrucciones del usuario, recorte del historial
    auth                    contraseñas y cookie de sesión
    conversaciones          título, documento adjunto
    consultas, metricas     registro de consultas y muestras para gráficos
    respuestas              respuestas generándose ahora
    carga                   prueba de carga desde la web
  src/models/               SQL, una tabla por archivo
  src/db/conexion.js        conexión SQLite, esquema y migraciones
  src/middlewares/          seguridad (CSP), sesión, origen, JSON, estáticos, errores
  config/alan.json          personalidad de Alan
  config/balanceador.json   tiempos y límites
  publico/                  la web, ordenada por vista (sin código en los HTML):
    vistas/                 las páginas (login, chat, nodos, consumo, perfil, carga)
    css/base.css            variables, tema claro y oscuro, componentes comunes
    css/vistas/             lo propio de cada página
    js/comun/               sesión, barra, tema
    js/vistas/              la lógica de cada página
    js/chat/                módulos del chat (documentos, Word y PDF)
    vendor/                 bibliotecas copiadas (pdf.js, KaTeX)
  pruebas/                  nodo simulado y pruebas automáticas
```

### 6.7 Persistencia (SQLite)

Usa el módulo nativo `node:sqlite`: un solo archivo, modo WAL y claves foráneas, sin servidor de base de datos (RNF-14). Se descartó MySQL porque sería un servidor más en la misma máquina, que ya es el punto único de falla, sin mejorar nada de lo evaluado.

| Tabla | Contenido |
|---|---|
| `usuarios` | usuario, nombre, hash scrypt y sal de la contraseña, instrucciones propias para Alan |
| `conversaciones` | una por conversación, de un usuario |
| `mensajes` | una fila por mensaje, en orden. Lo propio de cada uno (adjunto, modelo, tiempos) en una columna JSON `datos` |
| `consultas` | una fila por consulta: usuario, conversación, nodo, modelo, tokens de entrada y salida, primer token, tiempo total, tokens/s, resultado, fecha. No guarda el texto |
| `nodos` | número fijo de cada nodo |
| `ajustes` | clave de firma de las sesiones |

- **Migraciones:** numeradas con `PRAGMA user_version`. Para cambiar el esquema se agrega un paso al final, nunca se edita uno viejo. Esquema actual: 3.
- **Aislamiento entre usuarios:** toda consulta SQL de conversaciones filtra por el usuario de la sesión (RF-03). Pedir la conversación de otro usuario da 404.
- **Consumo:** se calcula con SQL sobre `consultas`.
- **Escrituras:** las que tocan varias filas van en transacciones.

---

## 7. Alan: personalidad y armado de la consulta

**Configuración única** en `balanceador/config/alan.json`: nombre, prompt de sistema, temperatura 0,7, `maxTokens` 2048, `reservaRespuesta` 700 y la guía de documentos. El balanceador la agrega al principio de cada consulta. El navegador nunca la envía ni la puede cambiar (RF-13).

**Personalidad** (RF-11, RF-12). Alan es un mayordomo inglés:

- Formal, cortés y sereno.
- Trata al usuario de "señor {nombre}", con el nombre del usuario logueado.
- Nunca abandona el personaje.
- Si no sabe algo, lo reconoce.

**Orden del prompt de sistema:**

1. **Prompt de Alan**, igual para todos: personalidad y formato de código y documentos.
2. **Guía de documentos**, solo si el pedido habla de un documento o trae uno adjunto, y solo si entra en el contexto.
   - Explica cómo estructurar cada tipo: informe, carta, CV, acta, plan, propuesta.
   - Incluye redacción, formato (tablas, notas), largo y cómo editar un documento adjunto.
   - No va siempre porque ocupa contexto y no le sirve a una pregunta común.
   - Se detecta con una expresión regular de palabras clave: documento, informe, carta, PDF, Word, redactar, corregir, etc.
3. **Instrucciones propias del usuario**, desde su perfil, hasta 1000 caracteres. Van después de las generales y mandan en idioma, tono y estilo, pero no en el formato de código y documentos. *Ejemplo:* con "Háblame en inglés", Alan responde en inglés y sigue siendo mayordomo.

**Recorte del historial.** El contexto por consulta es de 8192 tokens.

- Se reservan 700 tokens para la respuesta y 200 de margen.
- Para recortar se estima de más, a 3 caracteres por token: es preferible dejar afuera un mensaje viejo que pasarse del contexto.
- Siempre va el último mensaje. Luego se suman mensajes hacia atrás mientras entren.
- El **documento adjunto más reciente se conserva** aunque haya mensajes más nuevos, porque las preguntas que siguen suelen ser sobre él.
- El historial siempre empieza por un mensaje del usuario.

**`max_tokens` dinámico:** lo que queda libre del contexto, entre 700 y 2048. Una pregunta corta deja escribir hasta 2048 tokens, y un documento adjunto grande deja cerca de 700.

**Comportamiento conocido, sin arreglar:**

- El 7B pasa al chino en medio de una respuesta en el 1 a 2 % de los casos.
- La temperatura y el prompt no lo arreglan.
- El campo `grammar` de llama-server, excluyendo los caracteres CJK, lo elimina (0 de 168 en la medición), pero Alan dejaría de poder escribirlos aunque se los pidan.
- Queda como decisión del grupo.

---

## 8. Aplicación web

HTML, CSS y JavaScript sin compilación ni frameworks. Toda la estética está en variables CSS (`css/base.css`), con tema claro y oscuro (RF-14). Cada página tiene su HTML en `publico/vistas/`, su CSS en `css/vistas/` y su JS en `js/vistas/`, sin código mezclado en el HTML: la política de contenido no permite scripts ni estilos en línea. Las páginas no tienen `.html` en la dirección, y todas piden sesión salvo el login (RNF-08).

### 8.1 Login (`/login`)

- Usuario y contraseña, con 3 usuarios de prueba (RF-02):

  | Usuario | Contraseña |
  |---|---|
  | `admin1` | `admin123` |
  | `admin2` | `admin123` |
  | `admin3` | `admin123` |

- Cada uno tiene conversaciones de ejemplo, creadas por `scripts/semilla.js`.
- Freno a la prueba de contraseñas: 10 intentos fallidos por equipo cada 5 minutos.
- Cerrar sesión (RF-04).

### 8.2 Chat (`/`)

- **Conversaciones:**
  - Varias conversaciones por usuario (RF-08), persistentes (RF-09) y con contexto (RF-07). El título se genera solo.
  - Lista lateral que se oculta, y **buscador** de conversaciones por título y por texto de los mensajes, que muestra el fragmento encontrado.
- **Respuesta:**
  - **Streaming** token a token (RF-06), con opciones para detener, generar de nuevo y reintentar si se cortó.
  - Markdown en la respuesta: títulos, listas, tablas, citas y bloques de código con botón de copiar y de descargar como archivo.
  - **Fórmulas matemáticas y químicas** con sus símbolos (fracciones, raíces, exponentes, subíndices, flechas de reacción):
    - Alan las escribe en LaTeX: `$...$` en la línea, `$$...$$` aparte y `\ce{...}` para química.
    - El chat las dibuja con KaTeX 0.16.11 y mhchem, copiados en el proyecto, en formato MathML. Lo dibuja el navegador con su fuente matemática y no hace falta aflojar la política de contenido.
    - Se ven también en la vista previa y en el PDF. En el Word quedan como texto LaTeX.
    - Un `$` de precios ("$5 y $10") no se toma como fórmula.
- **Selector de modelo:** Alan rápido o Alan avanzado, con una descripción corta y cuántos equipos atienden cada uno. Se maneja con el teclado.
- **Documentos adjuntos:**
  - Formatos: PDF, Word (.docx), texto y código.
  - Se adjuntan con el botón o arrastrando el archivo.
  - El navegador saca el texto: un lector propio para .docx y pdf.js 4.10.38 copiado localmente para PDF.
  - Límite: 20000 caracteres (unas 9 páginas), y documento más mensaje tienen que entrar en el contexto.
  - Avisos para PDF escaneado, .doc antiguo y PDF con contraseña.
- **Documentos creados por Alan (como Claude o Gemini):**
  - Si se pide un informe, carta, plan, acta, CV, etc., Alan lo escribe en un bloque especial (`` ```documento <título> ``).
  - El chat no muestra el texto crudo:
    - **Mientras se escribe:** "Alan está redactando «título» · N palabras".
    - **Al terminar:** una **tarjeta** con "Abrir" (vista previa como hoja) y descarga directa en Word.
- **Word y PDF con plantillas:** Clásica, Moderna y Sencilla.
  - Estilos de título reconocidos por Word (panel de navegación).
  - Encabezado con el título, pie "Página X de Y", fecha bajo el título.
  - Tablas con color y filas alternas, recuadros de nota.
  - El .docx lo arma un escritor propio, en el navegador y sin dependencias. El PDF sale de la impresión del navegador con estilos propios.
- **Menú "Opciones":**
  - **Documentos de este chat:** los creados por Alan y los enviados por el usuario. Cada uno con "Abrir" y "Editar con Alan", que deja el documento adjunto para pedir cambios: Alan devuelve el documento completo modificado.
  - **Eliminar conversación.**
- **Transparencia:** el chat no dice qué nodo respondió (decisión del grupo, RNF-04). Eso se ve en Nodos y Consumo.

### 8.3 Monitoreo de nodos (`/nodos`)

- **Tarjeta por nodo** (RF-28):
  - Número y GPU.
  - Estado.
  - Modelo.
  - Consultas activas sobre slots.
  - Carga relativa y tokens/s.
- **Gráficos en el tiempo** (RF-29, RF-30), con Chart.js:
  - Uso de GPU, VRAM, temperatura, potencia.
  - CPU y RAM.
  - Tokens/s y consultas en curso.
- **Resumen del período**, **eventos** (altas, bajas, fallos, cambios de estrategia) y nodos rechazados con su motivo.
- **Selector de estrategia de balanceo** en marcha.
- **Actualización:** cada 1 a 2 s.

### 8.4 Consumo (`/consumo`)

- Tokens por usuario y por nodo (RF-32).
- Qué nodos atendieron a cada usuario (RF-33).
- Últimas 50 consultas (RF-34): nodo, modelo, tokens, tiempos, resultado.
- Filtro por período.

### 8.5 Prueba de carga (`/carga`, desde Nodos)

- **Configuración:**
  - N usuarios simulados (hasta 32) × M preguntas cada uno (hasta 10).
  - Modelo.
  - Largo de cada respuesta: 200, 400 u 800 tokens.
  - Preguntas: las 16 del set de evaluación marcadas por defecto, más preguntas propias.
- **Camino:** las consultas van por el mismo camino real que el chat (asignación, cola, inferencia, reintento). No guardan conversaciones ni entran en Consumo.
- **Resultado en vivo:**
  - Progreso y consultas correctas.
  - t/s del clúster.
  - Primer token y respuesta completa (mediana y p95).
  - Cola máxima.
  - Estado de los nodos, reparto por nodo y últimas consultas.
- **Control:** una prueba a la vez, y se puede detener.

### 8.6 Perfil (`/perfil`, desde el nombre en la barra)

- Nombre y usuario.
- Tema: claro, oscuro o el del sistema.
- **Instrucciones propias para Alan.**
- Cambio de contraseña: pide la actual y un mínimo de 6 caracteres.

---

## 9. API

| Método y ruta | Uso |
|---|---|
| `POST /api/nodos/latido` | Latido de un nodo (sin sesión) |
| `POST /api/login`, `POST /api/logout`, `GET /api/sesion` | Sesión |
| `GET /api/conversaciones` | Conversaciones del usuario |
| `POST /api/conversaciones` | Crea una conversación |
| `GET /api/conversaciones/<id>` | Mensajes de una conversación |
| `DELETE /api/conversaciones/<id>` | Elimina una conversación |
| `POST /api/conversaciones/<id>/mensajes` | `{ texto, adjunto?, modelo? }` o `{ reintentar: true }`. Responde por SSE |
| `GET /api/conversaciones/buscar?q=` | Busca en títulos y mensajes propios |
| `GET /api/conversaciones/<id>/adjuntos/<n>` | Texto de un documento enviado |
| `GET /api/modelos` | Modelos y cuántos nodos los atienden |
| `GET /api/estado` | Nodos, cola, eventos y muestras para los gráficos |
| `GET /api/consumo?desde=<ms>` | Consumo desde una fecha |
| `GET` y `PUT /api/balanceo/estrategia` | Estrategia en uso; cambiarla |
| `GET /api/carga`, `POST /api/carga`, `POST /api/carga/detener` | Prueba de carga |
| `GET` y `PUT /api/perfil`, `POST /api/perfil/clave` | Perfil e instrucciones; contraseña |

**Eventos SSE de la respuesta.** No se reenvía el formato de llama-server.

```
{tipo:"inicio", nodo, numero, gpu}
{tipo:"texto", texto}
{tipo:"fin", nodo, numero, gpu, tokensEntrada, tokensSalida, tokensPorSegundo, msPrimerToken, msTotal, intentos, titulo}
{tipo:"error", codigo, mensaje}
```

**Inferencia** (del balanceador a llama-server): `POST /v1/chat/completions`, compatible con OpenAI.

- **Pedido:** `stream: true` y `stream_options.include_usage`.
- **Último chunk:** trae `usage`, con los tokens de entrada y salida, y `timings`, con la velocidad.

---

## 10. Seguridad

- **Contraseñas:** hash `crypto.scrypt` con sal propia por usuario (RNF-07).
- **Sesión:**
  - Cookie firmada con HMAC-SHA256, `HttpOnly`, `SameSite=Lax`, que dura 12 h.
  - El balanceador no guarda sesiones; la clave de firma está en la base.
- **Todo pide sesión** salvo el login y el latido (RNF-08).
- **Política de contenido (CSP):**
  - No permite scripts ni estilos en línea.
  - Scripts solo propios y de jsdelivr (Chart.js).
  - Probado por las pruebas automáticas.
  - Cabeceras `nosniff` y `Referrer-Policy: same-origin`.
- **Control de origen:** un pedido que cambia datos con cabecera `Origin` de otro sitio se rechaza (403), como protección contra CSRF.
- **Aislamiento entre usuarios** en todas las consultas SQL (RF-03).
- **Validación:**
  - Límites de largo en mensajes (8000 caracteres), adjuntos (20000) e instrucciones (1000).
  - Saneo de todo lo que llega en los latidos.
- **Red:** solo Tailscale (RNF-09), con estos pendientes:
  - En el servidor, el puerto 3000 también responde en la red local.
  - El acceso público por túnel es opcional.
- **Datos que salen del clúster:** ninguno, salvo la prueba de comparación con la nube (RNF-10).
- **Riesgos conocidos y aceptados para el MVP:**
  - Cualquier equipo de la tailnet puede enviar latidos, aunque si no tiene el modelo correcto se rechaza.
  - Cambiar la contraseña no cierra las sesiones abiertas.

---

## 11. Evaluación

Las herramientas están en `evaluacion/`, sin dependencias.

- **`preguntas.json`:** set común de 16 preguntas, 12 cortas y 4 largas. Las largas traen un texto y pesan más en el balanceo.
- **`carga.js` (RF-35):**
  - N usuarios simulados a la vez, cada uno con su sesión y su conversación, por la misma API que el navegador.
  - Muestrea `/api/estado` cada 1 s.
  - Resume tokens/s del clúster, primer token p50 y p95, cola máxima y reparto por nodo (cortas y largas, slots, carga relativa).
  - Guarda los resultados en `.json` y `.csv`.
  - Opciones `--estrategia` y `--comparar`.
- **`comparacion.js` (RF-36):**
  - Envía las mismas preguntas, con el mismo prompt, temperatura y `max_tokens`, al clúster y a un modelo en la nube con API compatible con OpenAI: Gemini, Groq, OpenAI, OpenRouter o Anthropic.
  - Hace una consulta de calentamiento sin medir y luego envía de a una.
  - Mide velocidad, costo y respuestas con caracteres chinos.
  - Deja un `.md` con las respuestas lado a lado para calificar a mano.

### 11.1 Resultados medidos

**Escalabilidad con nodos reales.** Modelo 7B, 12 usuarios × 3 consultas.

| | 2 nodos | 3 nodos |
|---|---|---|
| Consultas correctas | 36 de 36 | 36 de 36 |
| Duración | 57,5 s | 44,5 s |
| Tokens/s del clúster | 190 | 258,5 |
| Primer token p50 / p95 | 4,8 s / 8,0 s | 0,48 s / 3,2 s |
| Cola máxima | 4 | 0 |
| Reparto (nodo 1 / 2 / 3) | 72 % / 28 % / – | 50 % / 17 % / 33 % |

- **Reparto:** sigue a la capacidad de cada nodo, que es el 45 %, el 20 % y el 34 % de la capacidad total.
- **Cola:** con 12 usuarios y 12 slots desaparece, y el primer token baja de 4,8 s a 0,5 s.

**Nodo 1 solo, 7B:**

| Medición | Resultado |
|---|---|
| Primer token | 0,13 a 0,4 s |
| Una consulta | unos 83 t/s |
| 3 a la vez | unos 75 t/s cada una |
| 6 consultas a la vez (4 slots + 2 en cola) | 5 s en total |
| Documento de 4600 tokens | primer token en 1,7 s |

**Nodo 1 con el 14B:**

| Medición | Resultado |
|---|---|
| Primer token sin carga | 1,1 a 1,3 s |
| Velocidad | 43 a 45 t/s |
| Prueba de carga desde la web, 4 × 2 consultas | 8 de 8 en 18,9 s, 71 t/s del clúster |

**Baja de un nodo:** sale a los 10,0 s del último latido. La consulta siguiente va a otro nodo, o recibe 503 en 4 ms si no hay otro.

**Pendiente:** medición con 1 nodo, caída en vivo con los 3 nodos y comparación con la nube (falta elegir el modelo).

---

## 12. Pruebas automáticas

`node balanceador/pruebas/probar-balanceador.js` corre **44 pruebas** con nodos simulados. `pruebas/nodo-simulado.js` imita `/health` y `/v1/chat/completions` con SSE, y también la continuación de respuestas, los cortes y los distintos modos de fallo.

- **Aislamiento:** usan el puerto 3999 y una base temporal, así que nunca tocan la base real.
- **Qué cubren:**
  - Latidos, altas, bajas y rechazos.
  - Las tres estrategias.
  - Slots, cola y 503.
  - Reintento antes del primer token, continuación a mitad y por largo máximo.
  - Penalización.
  - Sesiones, CSP, origen, aislamiento entre usuarios.
  - Adjuntos, búsqueda, perfil, prueba de carga, páginas y redirecciones.
- **Regla:** se corren después de cada cambio en el balanceador.

---

## 13. Configuración

| Archivo | Qué contiene |
|---|---|
| `cluster.json` (raíz) | Versiones fijas, modelos, contexto, puertos y dirección del balanceador. Lo leen el instalador y el balanceador. Cambiarlo exige reinstalar todos los nodos |
| `nodo/config.json` | Lo propio de cada nodo (generado por el instalador, fuera de git) |
| `balanceador/config/balanceador.json` | Estrategia, tiempos de espera, cola, límites de mensaje y adjunto, muestreo |
| `balanceador/config/alan.json` | Personalidad, temperatura, largo de respuesta, guía de documentos |
| `balanceador/.env` | Ruta de la base (`ALAN_DB`, fuera de git) |

---

## 14. Cumplimiento de requerimientos

Prioridad: D = Debe, Db = Debería, P = Podría.

| Requerimiento | Prioridad | Estado |
|---|---|---|
| RF-01 a RF-04: login, 3 usuarios de prueba, aislamiento, cerrar sesión | D | Hecho |
| RF-05 a RF-10: chat, streaming, contexto, varias conversaciones, persistencia, uso simultáneo | D | Hecho |
| RF-11 a RF-13: Alan, mayordomo, configuración no editable desde el navegador | D | Hecho |
| RF-14: estética personalizable (variables CSS, tema claro y oscuro) | Db | Hecho |
| RF-15 a RF-18: mismo modelo y API, estado, características, métricas de hardware | D | Hecho. En AMD, temperatura y potencia no disponibles |
| RF-19: auto-reinicio | Db | Hecho |
| RF-20 a RF-26: enrutar, alta, baja, peso y carga relativa, menor carga, reintento, cola y 503 | D | Hecho, además de la continuación a mitad de respuesta |
| RF-27: estrategias intercambiables | P | Hecho (3, en marcha) |
| RF-28 a RF-30: monitoreo por nodo, métricas en el tiempo, tokens/s | D | Hecho |
| RF-31 a RF-33: registro por consulta, tokens por usuario y nodo, nodos por usuario | D | Hecho |
| RF-34: últimas consultas | Db | Hecho |
| RF-35: herramienta de carga | D | Hecho (por línea de comandos y desde la web) |
| RF-36: comparación con la nube | D | Herramienta hecha. Falta elegir el modelo y medir |
| RNF-01 a RNF-03: sigue con nodos caídos, baja en 10 s o menos, alta sin reiniciar | | Hecho y medido |
| RNF-04: transparencia | | Hecho |
| RNF-05: primer token menor a 3 s sin carga | | Cumple: 0,13 a 0,4 s con el 7B, 1,1 a 1,3 s con el 14B |
| RNF-06: escala con nodos | | Medido: de 190 a 258 t/s al pasar de 2 a 3 nodos |
| RNF-07 y RNF-08: contraseñas con hash, todo con sesión | | Hecho |
| RNF-09: solo red Tailscale | | Parcial: el puerto queda abierto en la red local y hay acceso por túnel opcional |
| RNF-10: datos no salen | | Hecho |
| RNF-11: nodos sin estado | | Hecho |
| RNF-12: instalación con un script | | Hecho |
| RNF-13: misma versión y modelo | | Hecho, con rechazo automático |
| RNF-14 y RNF-15: tecnología liviana, costo cero | | Hecho |

---

## 15. Limitaciones y decisiones pendientes

**Limitaciones conocidas:**

- **El balanceador es punto único de falla.** Aceptado: no hay balanceador de respaldo.
- **Alan avanzado depende de las GPU de 16 GB.**
  - Hoy solo el nodo 1 es flexible: falta reinstalar el de Ariel con `--flexible`.
  - El primer pedido del avanzado después de un rato espera unos 10 s, mientras un nodo lo carga.
- **Fórmulas en Word:** quedan como texto LaTeX.
- **El 7B pasa al chino** en el 1 a 2 % de las respuestas (sección 7).
- **Editar un documento enviado** devuelve uno nuevo con los estilos de Alan, sin el formato original. Si el documento es largo, no entra completo en la respuesta.
- **Métricas de AMD:** temperatura y potencia no disponibles.
- **Pruebas desde la web:** no quedan en Consumo; para mediciones formales se usa `evaluacion/carga.js`.

**Decisiones pendientes del grupo:**

1. Modelo de la nube para la comparación.
2. Para las mediciones de 1, 2 y 3 nodos con el 7B: no pedir el avanzado durante la medición (un nodo flexible cambiaría de modelo), o instalar con `--sin-flexible`.
3. Si se aplica la gramática contra el desvío al chino.
4. Si entra la parte multiagente (nodos que ofertan por las consultas, protocolo de Red de Contratos) o pasa a fuera de alcance.
5. Si se mantiene el acceso público por túnel. En ese caso hay que cambiar las contraseñas de prueba.

**Deseados, no obligatorios:**

- Temperatura de las GPU AMD.
- Documentos largos repartidos entre nodos (resumir partes en paralelo).
- Adjuntos de Excel y PowerPoint.
- Colores de sintaxis.
- Imágenes con un modelo con visión.

---

## 16. Demo de la defensa

1. Los 3 usuarios inician sesión a la vez, cada uno ve solo lo suyo, y Alan responde como mayordomo.
2. Con la prueba de carga, el monitoreo muestra la carga pareja y las consultas pesadas yendo a los nodos con más capacidad libre.
3. Se apaga un nodo en vivo y el chat sigue respondiendo. Una respuesta a mitad continúa en otro nodo.
4. Se enciende de nuevo y recibe consultas sin tocar el balanceador.
5. El módulo de consumo muestra los tokens por usuario y por nodo.
6. Resultados con 1, 2 y 3 nodos, y comparación con la nube.

---

## 17. Glosario

| Término | Significado |
|---|---|
| **Nodo** | PC con GPU que corre llama-server y el agente, y atiende consultas |
| **Balanceador / coordinador** | Servidor que recibe las consultas y elige el nodo |
| **Latido** | Mensaje periódico (3 s) con el que un nodo avisa que está vivo y en qué estado |
| **Slot** | Lugar para una consulta simultánea en un nodo (`-np` de llama-server) |
| **Token** | Unidad de texto del modelo (unos 4 caracteres en español) |
| **Tokens/s** | Velocidad de generación; es la capacidad del nodo |
| **Peso** | Tokens del historial más `max_tokens`: trabajo estimado de una consulta |
| **Carga relativa** | Peso en proceso / capacidad: segundos de trabajo pendiente del nodo |
| **Contrapresión** | Rechazar con 503 cuando la cola está llena, en vez de acumular |
| **Penalización** | Tiempo en que un nodo que falló no recibe consultas |
| **Prefill / continuación** | Enviar lo ya escrito como inicio de la respuesta para que otro nodo la siga |
| **SSE** | Server-Sent Events: streaming de la respuesta, token a token |
| **Contexto** | Máximo de tokens (historial más respuesta) de una consulta: 8192 |
| **Caché KV unificada** | Memoria de atención compartida entre slots (`--kv-unified`) |
| **Q4_K_M** | Cuantización a unos 4 bits que permite que el modelo entre en GPU de consumo |
| **Tailscale** | VPN que une los equipos del grupo en una red privada |
