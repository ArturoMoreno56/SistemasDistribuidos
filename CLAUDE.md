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
Balanceador (Node.js) en la PC de Arturo  -- sirve la web, guarda datos, reparte carga
        |  HTTP via Tailscale (red privada 100.x.y.z)
        +--> Nodo 1: RTX 5060 Ti 16 GB  (PC de Arturo, mismo equipo que el balanceador)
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
- Balanceador y nodo 1 son procesos separados aunque esten en la misma PC: se puede cerrar el nodo 1 y el balanceador sigue con los nodos 2 y 3. Si se apaga la PC de Arturo, cae todo (punto unico de falla aceptado).

## 3. Entorno y versiones fijas

- Windows 11 en todos los equipos. Scripts de instalacion en **bash para Git Bash**. Finales de linea **LF** en los `.sh` (CRLF rompe Git Bash).
- Node.js 18+ (preferir LTS actual).
- Red: **Tailscale**, una sola tailnet con los 3 integrantes invitados. Firewall de Windows abierto solo para `100.64.0.0/10`.
- llama.cpp release **b11714**. Backend por GPU:
  - NVIDIA RTX 50xx (Blackwell, la 5060 Ti): build CUDA mas nuevo del release (necesita CUDA 12.8+ / 13.x y driver reciente, 580+ para CUDA 13).
  - Otras NVIDIA (3060): build CUDA 12.x + zip `cudart` en la misma carpeta.
  - AMD: build Vulkan (`bin-win-vulkan-x64.zip`).
  - Plan B universal: Vulkan.
- Modelo: `bartowski/Qwen2.5-7B-Instruct-GGUF`, archivo `Qwen2.5-7B-Instruct-Q4_K_M.gguf` (~4,7 GB). **Mismo archivo en todos los nodos**, verificado por sha256.
- Contexto **por consulta = 4096 tokens en todos los nodos** (igual en todos, para que cualquier conversacion funcione en cualquier nodo). Lo que varia es `paralelo` (`-np`): 4 si VRAM >= 11 GB, si no 2. `-c` = 4096 x paralelo.
- Puertos: llama-server **8080**, agente del nodo **8090**, balanceador **3000**.

## 4. Estado actual

### Hecho: kit del nodo (`nodo/`)

- `../cluster.json` (raiz del repo): **unica fuente de las versiones fijas** (llamaTag, modelo, sha256, contexto, puertos) y de la direccion del coordinador. Lo leen el instalador y (pendiente) el balanceador para validar `modelo`/`llamaTag`. Lo propio de cada equipo queda dentro de `nodo/` en carpetas vacias en el repo e ignoradas por git: `llama.cpp/`, `modelos/`, `descargas/`, `logs/` y `config.json` (rutas relativas a `nodo/`). Nada se instala fuera del proyecto.
- `INSTALAR.bat` + `instalar.ps1`: punto de entrada para cualquier PC nueva. Instala con winget lo que falte (Git, Node LTS, Tailscale), conecta Tailscale, revisa el driver y ejecuta `instalar-nodo.sh` con Git Bash.
- `.gitattributes` fuerza LF en `.sh` y CRLF en `.bat`/`.ps1`.
- `instalar-nodo.sh`: lee `cluster.json`, usa como `id` el nombre del equipo en Tailscale (unico en la tailnet), falla si el coordinador no esta en la misma tailnet, abre el puerto 3000 solo en el equipo coordinador, revisa el equipo (Windows/Git Bash, Node, Tailscale, GPU), descarga la version fija de llama.cpp segun la GPU (elige CUDA o Vulkan, y la version de CUDA para RTX 50), descarga y verifica el modelo, elige la GPU con mas VRAM, mide tokens/s con `llama-bench`, genera `config.json` y abre el firewall. Avisa si hay un antivirus de terceros y falla si el proyecto esta en OneDrive. Idempotente.
- `agente.js` (se ejecuta en `nodo/` con `iniciar-nodo.bat`, versionado): arranca llama-server, lo reinicia si se cae o se cuelga (espera creciente), expone `GET /estado` en 8090 y envia latidos al balanceador cada 3 s si `config.json` tiene `"coordinador"`.
- `probar-nodo.sh`: prueba agente, `/health` y una consulta real (local o remota). `--todos` lista los equipos de la tailnet y cuales tienen agente.

Probado en Linux con un llama-server simulado (arranque, latidos, reinicio, apagado sin huerfanos). Instalado en Windows real en la PC de Arturo (nodo 1, RTX 5060 Ti, CUDA 13.4, 86,9 t/s). **Norton 360 bloqueo las conexiones a llama-server y lo puso en cuarentena**: hace falta una exclusion para la carpeta del proyecto en equipos con antivirus de terceros. (Norton ya se desinstalo de esa PC.) Registro de avance y proximos pasos en `docs/avance.md`.

### Pendiente en el nodo
- Agregar metricas de hardware al latido (RF-18), ver seccion 7.
- Probar el instalador en las 3 PCs.

### Pendiente: todo el balanceador (`balanceador/`) y las herramientas de evaluacion (`evaluacion/`).

## 5. Contrato nodo <-> balanceador

**Latido** (nodo -> balanceador), cada 3 s:

```
POST http://<balanceador>:3000/api/nodos/latido
{
  "id": "pcarturomesa",
  "version": "1.0.0",
  "urlInferencia": "http://100.67.163.5:8080",
  "urlAgente": "http://100.67.163.5:8090",
  "gpu": "NVIDIA GeForce RTX 5060 Ti",
  "backend": "cuda",
  "vramMB": 16311,
  "modelo": "Qwen2.5-7B-Instruct-Q4_K_M.gguf",
  "llamaTag": "b11714",
  "contextoPorConsulta": 4096,
  "paralelo": 4,
  "tokensPorSegundo": 85.3,
  "estado": "cargando | listo | sin_respuesta | caido",
  "reinicios": 0,
  "segundosActivo": 1234,
  "metricas": { ... }   // PENDIENTE, ver seccion 7
}
```

Reglas del balanceador:
- Nodo nuevo en el primer latido; sin latido por **10 s** -> fuera de la lista (RNF-02).
- Solo se envian consultas a nodos con `estado: "listo"`.
- Rechazar nodos cuyo `modelo` o `llamaTag` no coincidan con los esperados (consistencia, RNF-13).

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
- Elegir el nodo `listo` con **menor carga relativa** que tenga un slot libre (consultas activas < `paralelo`).
- Sin slots libres en ningun nodo -> **cola** FIFO de tamano limitado; cola llena -> HTTP 503 "ocupado" (contrapresion).
- Fallo del nodo **antes del primer token** -> reintentar en otro nodo (excluyendo el que fallo). Fallo **a mitad** de la respuesta -> error al usuario, que reintenta (no se reanuda).
- Opcional (RF-27): estrategias intercambiables por configuracion (`round-robin`, `menos-conexiones`, `ponderado-por-peso`) para compararlas.

### Persistencia
Archivos en `balanceador/datos/`, sin base de datos:
- `usuarios.json`: 3 usuarios de prueba con hash de contrasena.
- `conversaciones/<usuario>/<id>.json`: mensajes de cada conversacion.
- `consultas.jsonl`: una linea por consulta (usuario, conversacion, nodo, tokens entrada/salida, tiempo hasta primer token, tiempo total, tokens/s, resultado, fecha). Base de los modulos de consumo y de las pruebas.
- Escrituras atomicas (escribir a temporal y renombrar).
- Script `semilla` que crea los 3 usuarios con conversaciones de ejemplo (RF-02). Nombres de usuario: **pendiente de definir por el grupo**.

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

## 7. Metricas de hardware del nodo (pendiente, RF-18)

Agregar a `agente.js` un objeto `metricas` en el latido, leido cada pocos segundos:
- **NVIDIA:** `nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits`.
- **AMD en Windows:** contadores de rendimiento via PowerShell, por ejemplo `Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage'` (sumar por adaptador) y `'\GPU Adapter Memory(*)\Dedicated Usage'`. Temperatura y watts **no estan disponibles de forma estandar**: enviar `null` y que la web muestre "no disponible".
- El comando que falle no debe tumbar el agente.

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

**Fuera de alcance:** registro de usuarios y recuperacion de contrasena, despliegue publico, entrenamiento del modelo, dividir una consulta entre nodos, balanceador de respaldo, reanudar respuestas cortadas.

## 9. Demo de la defensa (criterios de aceptacion)

1. Los 3 usuarios inician sesion a la vez, cada uno ve solo lo suyo, Alan responde como mayordomo.
2. Con la herramienta de carga, el modulo de monitoreo muestra la carga pareja y las consultas pesadas yendo a los nodos con mas capacidad libre.
3. Se apaga el nodo 2 o 3 en vivo: el chat sigue respondiendo.
4. Se enciende de nuevo: recibe consultas sin tocar el balanceador.
5. El modulo de consumo muestra tokens por usuario y por nodo.
6. Resultados con 1, 2 y 3 nodos, y comparacion con la nube.

## 10. Estructura de carpetas sugerida

```
/
  CLAUDE.md
  nodo/                 kit del nodo (instalar-nodo.sh, agente.js, probar-nodo.sh, LEEME.txt)
  balanceador/
    servidor.js         entrada
    src/                registro de nodos, balanceo, proxy de streaming, auth, persistencia, metricas
    config/alan.json    personalidad de Alan
    config/balanceador.json
    publico/            HTML, CSS, JS del frontend
    datos/              usuarios, conversaciones, consultas.jsonl (no versionar datos reales)
    scripts/semilla.js
  evaluacion/
    carga.js            usuarios simulados (RF-35)
    comparacion.js      cluster vs nube (RF-36), clave de API por variable de entorno
    preguntas.json
  docs/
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
- No cambiar las versiones fijas (llama.cpp b11714, modelo, contexto 4096) en un solo lugar: tienen que ser iguales en todos los nodos.
- Todo lo que se pueda probar sin GPU, probarlo con un llama-server simulado (un servidor HTTP que imite `/health` y `/v1/chat/completions` con SSE).
- Codigo, mensajes y textos de la interfaz en espanol.

## 13. Decisiones pendientes del grupo

- Nombres de los 3 usuarios de prueba.
- Modelo de la nube para la comparacion (uno chico y barato, y opcionalmente uno grande como referencia).
- Si entra la parte multiagente (nodos que ofertan por las consultas, protocolo de Red de Contratos). Si no entra, va a fuera de alcance.
