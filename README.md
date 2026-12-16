# Alan: clúster distribuido de IA local

> **Proyecto académico.** Trabajo final del curso **Sistemas Distribuidos y Multiagentes**, carrera de Ingeniería Informática, Universidad de la Integración de las Américas (UNIDA), Paraguay, 2026. Grupo: Arturo, Ariel y Guillermo.
>
> El repositorio es público para que cualquiera pueda estudiarlo o armar su propio clúster en casa. Lo evaluado en el curso es la **infraestructura distribuida** (balanceo de carga, tolerancia a fallos, transparencia, escalabilidad); las funciones del chat son secundarias. No es un producto terminado: es un MVP hecho en alrededor de un mes.

Alan es un "ChatGPT propio": un chatbot con personalidad de mayordomo cuyo modelo de lenguaje no corre en la nube, sino en las PC con GPU de los integrantes, coordinadas como un sistema distribuido. Un **balanceador** recibe las consultas de los usuarios y las reparte entre los **nodos** según su carga. Si un nodo se cae, el sistema sigue con los demás; si aparece uno nuevo, se suma solo.

```
 Navegadores (usuarios con login)
        |
        v   HTTP :3000
 +-------------------------------+
 | Balanceador (Node.js+Express) |  web, usuarios, conversaciones (SQLite),
 | balanceador/                  |  registro de nodos, balanceo, cola, reintentos
 +-------------------------------+
     ^ latidos cada 3 s       | consultas (API OpenAI, streaming SSE)
     | (POST :3000)           v
 +-----------+   +-----------+   +-----------+
 | Nodo 1    |   | Nodo 2    |   | Nodo N    |   cada nodo = agente.js (:8090)
 | GPU       |   | GPU       |   | GPU       |              + llama-server (:8080)
 +-----------+   +-----------+   +-----------+   con el modelo completo
        red privada: Tailscale (o una red local, ver más abajo)
```

Descripción completa (decisiones, algoritmo, mediciones, requerimientos): [`docs/DESCRIPCION_PROYECTO.md`](docs/DESCRIPCION_PROYECTO.md).
Registro de avance día a día: [`docs/avance.md`](docs/avance.md).

---

## Índice

0. [Armarlo en tu casa: guía rápida](#0-armarlo-en-tu-casa-guía-rápida)
1. [Estructura de carpetas](#1-estructura-de-carpetas)
2. [Módulos y cómo se conectan](#2-módulos-y-cómo-se-conectan)
3. [Requisitos](#3-requisitos)
4. [Probar sin GPU (lo más rápido)](#4-probar-sin-gpu-lo-más-rápido)
5. [Instalación con Tailscale (como lo usa el grupo)](#5-instalación-con-tailscale-como-lo-usa-el-grupo)
6. [Instalación sin Tailscale (red local)](#6-instalación-sin-tailscale-red-local) y [nodo en Linux](#6b-nodo-en-linux)
7. [Los .bat y scripts](#7-los-bat-y-scripts)
8. [Configuración](#8-configuración)
9. [Alan: personalidad y prompt](#9-alan-personalidad-y-prompt)
10. [Modelos: agregar uno o varios](#10-modelos-agregar-uno-o-varios)
11. [Credenciales y secretos](#11-credenciales-y-secretos)
12. [Pruebas y evaluación](#12-pruebas-y-evaluación)
13. [Problemas frecuentes](#13-problemas-frecuentes)
14. [Publicar la web en Internet](#14-publicar-la-web-en-internet)
15. [Créditos y licencias](#15-créditos-y-licencias)
16. [Hacer tus propios cambios](#16-hacer-tus-propios-cambios)

---

## 0. Armarlo en tu casa: guía rápida

Lo mínimo es **una sola PC con Windows y una GPU de 8 GB o más** (NVIDIA o AMD): esa PC hace de balanceador y de nodo a la vez. Con más PCs en la misma casa se suman nodos y se ve el balanceo y la tolerancia a fallos. Todo es software libre y gratuito; no hace falta ninguna cuenta paga.

**Paso a paso con una PC (o varias en la misma red Wi-Fi o cableada):**

1. Instalar [Git for Windows](https://git-scm.com/download/win) y [Node.js 22 LTS](https://nodejs.org/) (el balanceador necesita 22.13 o superior). En los demás nodos alcanza con `INSTALAR.bat`, que instala lo que falte.
2. Clonar el repositorio **fuera de OneDrive**, por ejemplo en `C:\SistemaDistribuido`:
   ```
   git clone <url-de-este-repo> C:\SistemaDistribuido
   ```
3. Elegir la PC del balanceador y anotar su IP local (`ipconfig` → "Dirección IPv4", por ejemplo `192.168.1.10`). Conviene reservarla en el router para que no cambie.
4. Editar `cluster.json` en la raíz: `"coordinador": "http://192.168.1.10:3000"`. Hacer lo mismo en cada PC, o subir el cambio a tu copia del repositorio y hacer `git pull` en cada una.
5. En la PC del balanceador: doble clic en `balanceador\iniciar-balanceador.bat`. La primera vez instala Express solo. Dejar la ventana abierta y abrir el puerto 3000 a la red local (PowerShell como administrador):
   ```powershell
   New-NetFirewallRule -DisplayName 'Balanceador Alan (red local)' -Direction Inbound -Protocol TCP -LocalPort 3000 -RemoteAddress LocalSubnet -Action Allow
   ```
6. En cada PC con GPU (también la del balanceador, si tiene GPU): abrir una consola en `C:\SistemaDistribuido\nodo` y ejecutar
   ```
   INSTALAR.bat --sin-tailscale
   ```
   Tarda según la conexión: descarga llama.cpp (unos 200 MB) y el modelo (4,7 GB), verifica el sha256 y mide la velocidad de la GPU. Si se corta, se vuelve a ejecutar y sigue donde quedó.
7. En cada nodo: doble clic en `nodo\iniciar-nodo.bat` y dejar la ventana abierta.
8. Desde cualquier equipo de la casa (también un celular en el mismo Wi-Fi): `http://192.168.1.10:3000`. Usuario `admin1`, clave `admin123` (también `admin2` y `admin3`, con la misma clave). **Son genéricas y públicas: cambialas** en "Perfil" o creá tus propios usuarios (sección 11).
9. En la página **Nodos** se ven las PCs conectadas, su carga y sus métricas. Para ver la tolerancia a fallos, cerrar la ventana de un nodo mientras Alan responde: la respuesta sigue en otro.

Si las PCs están en **casas distintas**, la forma simple de unirlas es Tailscale (gratis para uso personal): sección 5. Para probar todo **sin GPU**, con nodos simulados: sección 4. Para que otros entren a la web **desde Internet**: sección 14.

---

## 1. Estructura de carpetas

```
SistemaDistribuido/
  README.md                  este archivo
  cluster.json               configuración COMPARTIDA de todo el clúster (modelos, versiones, puertos, coordinador)
  CLAUDE.md                  contexto técnico para el asistente de código (también sirve de resumen técnico)
  .ux-profile.md             decisiones de diseño de la web
  .gitignore / .gitattributes

  nodo/                      KIT DEL NODO (se ejecuta en cada PC con GPU, Windows o Linux)
    INSTALAR.bat             instala y configura el nodo en Windows (doble clic)
    INSTALAR-FLEXIBLE.bat    instala el nodo como "flexible" (varios modelos, uno a la vez)
    iniciar-nodo.bat         abre el nodo en Windows (agente + llama-server)
    iniciar-nodo.sh          abre el nodo en Linux
    agente.js                agente del nodo: arranca llama-server, latidos, métricas
    LEEME.txt                guía corta del nodo
    scripts/
      instalar.ps1           instala Git, Node.js y Tailscale con winget y llama a instalar-nodo.sh
      instalar-nodo.sh       instalador real en Windows (Git Bash): llama.cpp, modelo, sha256, benchmark, config, firewall
      instalar-nodo-linux.sh instalador en Linux (x86_64 o ARM64): compila llama.cpp y hace lo mismo
      flexible.ps1           git pull + cierra el nodo + instala --flexible + lo vuelve a abrir
      metricas-gpu.ps1       lector de uso y memoria de GPUs AMD/Intel (lo inicia el agente)
      probar-nodo.sh         prueba un nodo (local o remoto)
    llama.cpp/ modelos/ descargas/ logs/ config.json
                             PROPIOS DE CADA EQUIPO: vacíos en el repo, los llena el instalador (git los ignora)

  balanceador/               BALANCEADOR + WEB (un solo equipo, Linux o Windows)
    iniciar-balanceador.bat  lo abre en Windows (doble clic)
    iniciar-balanceador.sh   lo abre en Linux (lo usa systemd)
    servidor.js              entrada: prepara la base y abre el puerto 3000
    package.json             única dependencia: Express 5
    .env.ejemplo             modelo del .env (ruta de la base de datos)
    config/
      alan.json              personalidad de Alan (prompt, temperatura, largo de respuesta)
      balanceador.json       tiempos de espera, cola, estrategia de balanceo, nodos flexibles
    src/                     código por capas
      app.js  config.js
      routes/                URL -> controlador
      controllers/           leen el pedido y arman la respuesta
      services/              la lógica: registro de nodos, balanceo, inferencia, sesiones, Alan...
      models/                SQL, una tabla por archivo
      db/conexion.js         SQLite (node:sqlite), esquema y migraciones
      middlewares/  utils/
    publico/                 la web (HTML + CSS + JS sin build)
      vistas/  css/  js/  vendor/ (pdf.js, KaTeX)
    scripts/
      semilla.js             crea los usuarios de prueba con conversaciones de ejemplo
      migrar-json.js         importa datos de la versión vieja (JSON)
    pruebas/
      probar-balanceador.js  46 pruebas automáticas con nodos simulados
      nodo-simulado.js       un "llama-server + agente" falso, sin GPU
    despliegue/
      alan-balanceador.service   servicio de systemd (servidor Ubuntu)
      Caddyfile                  HTTPS opcional por túnel (Caddy + playit.gg)
    LEEME.txt                guía detallada del balanceador (API, páginas, tablas)

  evaluacion/                HERRAMIENTAS DE MEDICIÓN (cualquier equipo con Node 18+)
    carga.js                 N usuarios simulados a la vez (RF-35)
    comparacion.js           clúster contra un modelo en la nube (RF-36)
    cliente.js               cliente HTTP del balanceador (común a las dos)
    preguntas.json           set de preguntas común
    .env.ejemplo             modelo del .env (clave de la nube, cuentas)
    resultados/              mediciones guardadas (.json, .csv, .md)
    LEEME.txt

  docs/
    DESCRIPCION_PROYECTO.md  descripción completa del proyecto
    avance.md                registro de avance
```

Regla general: **lo compartido está versionado** (scripts, `cluster.json`, configuración de Alan) y **lo propio de cada equipo está fuera de git** (`nodo/config.json`, modelos, binarios, `.env`, la base de datos). Así un `git pull` nunca pisa la configuración de un equipo.

---

## 2. Módulos y cómo se conectan

| Módulo | Dónde corre | Con qué habla | Puerto | Archivos |
|---|---|---|---|---|
| **llama-server** (llama.cpp b11714) | cada nodo | recibe consultas del balanceador (API compatible con OpenAI, streaming) | 8080 | `nodo/llama.cpp/` (lo descarga el instalador) |
| **Agente del nodo** | cada nodo | arranca y vigila llama-server; manda **latidos** al balanceador cada 3 s; obedece la orden de cambiar de modelo | 8090 (`GET /estado`) | `nodo/agente.js`, `nodo/config.json` |
| **Balanceador** | un equipo (servidor) | recibe latidos, elige nodo, consulta a llama-server **directo** (no pasa por el agente), guarda todo en SQLite | 3000 | `balanceador/` |
| **Web** | servida por el balanceador | el navegador habla solo con el balanceador | 3000 | `balanceador/publico/` |
| **Base de datos** | equipo del balanceador | solo el balanceador | archivo | ruta en `balanceador/.env` |
| **Evaluación** | cualquier equipo | API del balanceador (y una API de nube en la comparación) | - | `evaluacion/` |

Recorrido de una consulta:

1. El usuario escribe en el chat. El navegador hace `POST /api/conversaciones/<id>/mensajes` al balanceador.
2. El balanceador arma el pedido: prompt de Alan (`config/alan.json`) + historial completo de la conversación (los nodos **no guardan estado**).
3. Elige el nodo `listo` del modelo pedido con **menor carga relativa** = (tokens en proceso + tokens de esta consulta) / tokens por segundo del nodo, que tenga un slot libre. Sin slots: cola FIFO; cola llena: HTTP 503.
4. Envía la consulta directo a `llama-server` del nodo y reenvía los tokens al navegador por SSE.
5. Si el nodo falla antes del primer token, reintenta en otro. Si falla a mitad, **continúa** la respuesta en otro nodo sin repetir lo escrito.
6. Guarda el mensaje y una fila en `consultas` (tokens, tiempos, nodo) para las páginas de Monitoreo y Consumo.

Registro dinámico: el balanceador **no tiene una lista fija de nodos**. Un nodo entra con su primer latido y sale si pasa 10 s sin latir. Se rechaza un nodo cuyo modelo, versión de llama.cpp o contexto no coincida con `cluster.json`.

Páginas de la web: `/login`, `/` (chat), `/nodos` (monitoreo en vivo), `/consumo`, `/carga` (prueba de carga), `/perfil`. Lista completa de la API en [`balanceador/LEEME.txt`](balanceador/LEEME.txt).

---

## 3. Requisitos

| Equipo | Sistema | Software | Hardware |
|---|---|---|---|
| Nodo (Windows) | Windows 10/11 | Git (Git Bash), Node.js 18+, Tailscale (opcional, ver sección 6). `INSTALAR.bat` instala lo que falte con winget | GPU con 7 GB de VRAM o más (NVIDIA con CUDA, o AMD/Intel con Vulkan) y unos 6 GB de disco por modelo (15 GB con el avanzado) |
| Nodo (Linux) | Ubuntu, Debian o derivados; x86_64 o ARM64 | Node.js 18+, cmake, compilador C++ y, con NVIDIA, el CUDA Toolkit (sección 6b) | GPU NVIDIA (CUDA) o con Vulkan, 7 GB o más |
| Balanceador | Linux o Windows | Node.js **22.13 o superior** (por `node:sqlite`) | sin GPU, menos de 100 MB de RAM |
| Evaluación | cualquiera | Node.js 18+ | - |

No hace falta servidor de base de datos, Docker ni cuenta en Hugging Face (los modelos son públicos).

---

## 4. Probar sin GPU (lo más rápido)

Sirve para ver la web, el balanceo y la tolerancia a fallos en cualquier PC, con nodos simulados.

```bash
git clone <url-del-repo> SistemaDistribuido
cd SistemaDistribuido/balanceador
npm ci --omit=dev
node --disable-warning=ExperimentalWarning servidor.js      # o doble clic en iniciar-balanceador.bat
```

En otras dos consolas, nodos simulados que se anuncian solos al balanceador local (`http://127.0.0.1:3000`):

```bash
cd SistemaDistribuido/balanceador
node pruebas/nodo-simulado.js --id sim1 --puerto 18081 --tps 40 --paralelo 2
node pruebas/nodo-simulado.js --id sim2 --puerto 18082 --tps 80 --paralelo 4
```

Otras opciones del simulado: `--coordinador http://<ip>:3000` (balanceador en otro equipo), `--modelo avanzado`, `--amd si`, `--gpu "Nombre"`, `--palabras 200`.

Abrir `http://localhost:3000`, entrar con `admin1` / `admin123` y chatear. En `/nodos` se ve el reparto; cerrar una consola de nodo simulado muestra la baja a los 10 s.

Pruebas automáticas (46, con base temporal y puerto 3999, no tocan nada real):

```bash
cd balanceador
node pruebas/probar-balanceador.js
```

---

## 5. Instalación con Tailscale (como lo usa el grupo)

Tailscale crea una red privada (100.x.y.z, cifrada con WireGuard) entre PCs que están en casas distintas, sin abrir puertos del router.

1. **Red:** una persona crea la tailnet en tailscale.com e invita a los demás. Cada equipo inicia sesión con la cuenta invitada.
2. **Balanceador** (un equipo que quede siempre encendido):
   - Windows: doble clic en `balanceador/iniciar-balanceador.bat`.
   - Linux (servicio que arranca solo): ver "SERVIDOR LINUX" en [`balanceador/LEEME.txt`](balanceador/LEEME.txt). Resumen:
     ```bash
     echo "ALAN_DB=/home/<usuario>/alan-datos/alan.db" > balanceador/.env
     sudo cp balanceador/despliegue/alan-balanceador.service /etc/systemd/system/   # editar User y WorkingDirectory
     sudo systemctl daemon-reload && sudo systemctl enable --now alan-balanceador
     sudo ufw allow from 100.64.0.0/10 to any port 3000 proto tcp
     ```
3. **`cluster.json`:** poner en `"coordinador"` la IP de Tailscale del balanceador (`http://100.x.y.z:3000`) y subirlo al repo. Todos los nodos leen ese valor.
4. **Cada nodo** (Windows con GPU):
   - Clonar el repo completo **fuera de OneDrive** (por ejemplo `C:\SistemaDistribuido`).
   - Si hay antivirus de terceros (Norton, Avast...), excluir la carpeta del proyecto.
   - Doble clic en `nodo/INSTALAR.bat`. Instala lo que falte, descarga llama.cpp para esa GPU y el modelo (verifica el sha256), mide la velocidad, genera `nodo/config.json` y abre el firewall solo para la red Tailscale.
   - Doble clic en `nodo/iniciar-nodo.bat` y dejar la ventana abierta. El nodo aparece solo en `/nodos`.
5. Entrar desde cualquier equipo de la tailnet a `http://<ip-del-balanceador>:3000`.

---

## 6. Instalación sin Tailscale (red local)

Si todas las PC están en la **misma red local** (por ejemplo un laboratorio o la misma casa), Tailscale no hace falta. Nada del balanceador ni del agente depende de Tailscale: solo necesitan alcanzarse por HTTP. El instalador tiene un modo para eso.

1. **Balanceador:** iniciarlo igual que en la sección 5. Averiguar su IP local (`ipconfig` en Windows, `ip a` en Linux), por ejemplo `192.168.1.10`. Conviene fijarla en el router (reserva DHCP) para que no cambie.
   - Firewall del balanceador: abrir el puerto 3000 para la red local. Windows (PowerShell como administrador):
     ```powershell
     New-NetFirewallRule -DisplayName 'Balanceador Alan (red local)' -Direction Inbound -Protocol TCP -LocalPort 3000 -RemoteAddress LocalSubnet -Action Allow
     ```
     Linux con ufw: `sudo ufw allow from 192.168.1.0/24 to any port 3000 proto tcp` (con la subred que corresponda).
2. **`cluster.json`:** `"coordinador": "http://192.168.1.10:3000"` (la IP local del balanceador). Hacerlo en todos los equipos (commit + `git pull`, o editarlo en cada uno).
3. **Cada nodo:** abrir una consola en `nodo/` y ejecutar
   ```
   INSTALAR.bat --sin-tailscale
   ```
   (o, para un nodo flexible, `INSTALAR-FLEXIBLE.bat --sin-tailscale`). Con esa opción el instalador:
   - no instala ni pide Tailscale;
   - usa como IP del nodo la de la interfaz conectada con puerta de enlace (si la PC tiene varias redes, elegirla a mano desde Git Bash: `IP_NODO=192.168.1.21 bash scripts/instalar-nodo.sh --sin-tailscale`);
   - usa como id del nodo el nombre del equipo (tiene que ser distinto en cada PC);
   - abre los puertos 8080 y 8090 solo para la subred local (`LocalSubnet`);
   - lo recuerda en `nodo/config.json` (`"red": "local"`): las próximas instalaciones no necesitan la opción. Para volver a Tailscale: `INSTALAR.bat --con-tailscale`.
4. `iniciar-nodo.bat` como siempre.

Para una prueba rápida sin reinstalar, el agente acepta la IP por variable de entorno: `set IP_NODO=192.168.1.21` y luego `node agente.js` en `nodo/`.

**Otras alternativas a Tailscale:** cualquier VPN que dé IPs fijas entre los equipos (ZeroTier, WireGuard propio, Radmin VPN) funciona igual que la red local: instalar con `--sin-tailscale` e `IP_NODO=<ip de la VPN>`, y poner esa IP del balanceador en `cluster.json`. Ojo: con `LocalSubnet` el firewall solo deja pasar la subred de la interfaz; si la VPN usa otra subred, ajustar la regla de Windows ("Nodo LLM (red local)") a esa subred.

**Seguridad:** la API de los nodos (8080/8090) no tiene autenticación; por eso el firewall la limita a la red del clúster. No exponer esos puertos a Internet. El acceso por Internet de la web (opcional) se hace solo con el balanceador, detrás de HTTPS (ver `balanceador/despliegue/Caddyfile`).

### 6b. Nodo en Linux

Cualquier equipo Linux con GPU puede ser nodo, también ARM64 (por ejemplo, equipos NVIDIA con DGX OS y memoria unificada). La diferencia con Windows: llama.cpp no publica binarios con CUDA para Linux, así que el instalador **lo compila en el equipo** (la primera vez tarda de 5 a 15 minutos).

1. Herramientas (Ubuntu o Debian):
   ```bash
   sudo apt update && sudo apt install -y git curl tar cmake build-essential
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
   ```
   Con NVIDIA hace falta además el driver y el **CUDA Toolkit** (`nvcc`): `sudo apt install -y nvidia-cuda-toolkit`, o el de developer.nvidia.com. En DGX OS ya viene en `/usr/local/cuda`. Las GPUs más nuevas necesitan un CUDA reciente (12.8 o superior; 13 para las de arquitectura 12.x).
2. Clonar el repositorio y, en `nodo/`:
   ```bash
   bash scripts/instalar-nodo-linux.sh                    # con Tailscale
   bash scripts/instalar-nodo-linux.sh --sin-tailscale    # red local
   ```
   Acepta las mismas opciones que `INSTALAR.bat` (`--modelo`, `--flexible`, `--sin-benchmark`...) y además `--servicio`. Detecta la GPU (CUDA, si no Vulkan, si no procesador), compila solo para la arquitectura de esa GPU, descarga y verifica el modelo, mide la velocidad, genera `config.json` y, si `ufw` está activo, abre los puertos solo para la red del clúster.
3. Abrir el nodo: `bash iniciar-nodo.sh`. O dejarlo como **servicio** que arranca con el equipo: `bash scripts/instalar-nodo-linux.sh --servicio` (log con `journalctl -u alan-nodo -f`).

Variables útiles: `BACKEND=cuda|vulkan|cpu`, `CUDA_ARCH=121` (si no detecta la arquitectura), `JOBS=4` (si se queda sin memoria al compilar), `IP_NODO`, `COORDINADOR`. Si la compilación falla, el detalle queda en `nodo/logs/compilacion-llama.log`.

Con memoria unificada (GPU y procesador comparten la RAM), llama.cpp informa toda la memoria del equipo como disponible: el nodo puede cargar modelos grandes (ver sección 10 para agregar uno que solo atiendan esos equipos, subiendo su `vramMinimaMB`).

---

## 7. Los .bat y scripts

Todos los `.bat` están en la carpeta de su módulo y se abren con doble clic. Los scripts internos están en `nodo/scripts/` y no hace falta abrirlos a mano.

| Archivo | Qué hace | Opciones |
|---|---|---|
| `nodo/INSTALAR.bat` | Prepara el equipo como nodo. Idempotente: se puede repetir, solo hace lo que falta y continúa descargas cortadas. | `--sin-tailscale`, `--con-tailscale`, `--modelo <id>`, `--flexible`, `--sin-flexible`, `--sin-benchmark` |
| `nodo/INSTALAR-FLEXIBLE.bat` | `git pull`, cierra el nodo, lo instala como flexible (descarga y mide todos los modelos que entran en la GPU) y lo vuelve a abrir. | las mismas de `INSTALAR.bat` |
| `nodo/iniciar-nodo.bat` | Abre el agente, que arranca llama-server y empieza a latir. Dejar la ventana abierta; Ctrl+C lo cierra. | variables `COORDINADOR`, `IP_NODO` |
| `balanceador/iniciar-balanceador.bat` | Abre el balanceador en Windows. La primera vez instala Express (`npm ci`). | variable `PUERTO` |
| `balanceador/iniciar-balanceador.sh` | Lo mismo en Linux (lo usa el servicio de systemd). Verifica Node 22.13+. | - |
| `nodo/scripts/instalar-nodo-linux.sh` | Instalador del nodo en Linux (sección 6b). | las de `INSTALAR.bat` y `--servicio`; variables `BACKEND`, `CUDA_ARCH`, `JOBS`, `IP_NODO`, `COORDINADOR` |
| `nodo/iniciar-nodo.sh` | Abre el nodo en Linux (equivalente a `iniciar-nodo.bat`). | - |
| `nodo/scripts/probar-nodo.sh` | Prueba un nodo: agente, `/health` y una consulta real. | `bash scripts/probar-nodo.sh [ip]`, `--todos` (equipos de Tailscale) |
| `nodo/scripts/instalar-nodo.sh` | El instalador real (lo llama `INSTALAR.bat`). Desde Git Bash: `bash scripts/instalar-nodo.sh [opciones]`. | variables `COORDINADOR`, `IP_NODO`, `BACKEND=vulkan` |

Opciones del instalador del nodo:

- `--modelo <id>`: qué modelo de `cluster.json` sirve el nodo (`rapido`, `avanzado`, o el que se agregue). Sin la opción: el que ya tenía, o el primero.
- `--flexible` / `--sin-flexible`: activa o quita el modo flexible (se recuerda).
- `--sin-tailscale` / `--con-tailscale`: red local o Tailscale (se recuerda).
- `--sin-benchmark`: no mide la velocidad (el balanceo usa la velocidad medida; usar solo para probar).
- `BACKEND=vulkan`: fuerza Vulkan en una NVIDIA (plan B si CUDA falla).

---

## 8. Configuración

| Archivo | Alcance | En git | Qué tiene | Después de cambiarlo |
|---|---|---|---|---|
| `cluster.json` | todo el clúster | sí | coordinador, versión de llama.cpp, lista de modelos con sha256, contexto por consulta, puertos | reiniciar el balanceador y **reinstalar todos los nodos** (`INSTALAR.bat`) |
| `balanceador/config/alan.json` | balanceador | sí | personalidad de Alan (sección 9) | reiniciar el balanceador |
| `balanceador/config/balanceador.json` | balanceador | sí | estrategia, tiempos de espera, cola, nodos flexibles | reiniciar el balanceador |
| `balanceador/.env` | equipo del balanceador | **no** | `ALAN_DB` = ruta de la base SQLite | reiniciar el balanceador |
| `nodo/config.json` | cada nodo | **no** | lo genera el instalador: id, GPU, IP, modelo, slots, tokens/s, coordinador. **No editar a mano** (se regenera), salvo `argumentosExtra` | volver a abrir `iniciar-nodo.bat` |
| `evaluacion/.env` | equipo que mide | **no** | clave de la nube, cuentas, URL del balanceador | - |

### `cluster.json` (compartido)

| Clave | Significado |
|---|---|
| `coordinador` | URL del balanceador a la que laten los nodos (`http://<ip>:3000`). |
| `llamaTag` | release de llama.cpp. Igual en todos los nodos; el balanceador rechaza otra. |
| `modeloRepo`, `modeloArchivo`, `modeloSha256` | el modelo "de siempre". Deben coincidir con el **primero** de `modelos`. |
| `modelos` | lista de modelos que puede servir un nodo (sección 10). |
| `contextoPorConsulta` | tokens de contexto por consulta (8192). Igual en todos los nodos. |
| `puertoLlama`, `puertoAgente`, `puertoBalanceador` | 8080, 8090, 3000. |

### `balanceador/config/balanceador.json`

Cada clave está explicada en `balanceador/src/config.js`. Las más útiles:

| Clave | Valor | Qué hace |
|---|---|---|
| `estrategia` | `carga-relativa` | `carga-relativa`, `menos-conexiones` o `round-robin`. También se cambia en marcha desde `/nodos`. |
| `expiracionNodoMs` | 10000 | sin latido por este tiempo, el nodo sale de la lista |
| `penalizacionMs` | 10000 | un nodo que falló no recibe consultas por este tiempo |
| `maxCola` / `esperaMaxColaMs` | 20 / 60000 | tamaño y espera máxima de la cola; llena = HTTP 503 |
| `timeoutConexionMs`, `timeoutPrimerTokenMs`, `timeoutInactividadMs` | 3000 / 30000 / 30000 | tiempos de espera con llama-server |
| `esperaContinuarMs`, `maxContinuaciones` | 30000 / 2 | continuar una respuesta cortada o que llegó al largo máximo |
| `sesionHoras` | 12 | duración de una sesión |
| `maxCaracteresMensaje`, `maxCaracteresAdjunto` | 8000 / 20000 | largo máximo del mensaje y del documento adjunto |
| `minimoEnModeloMs`, `volverAlBaseTrasMs`, `escalarTrasMs`, `cederTrasMs`, `ocupacionParaSumar`, `maxCambioModeloMs` | | reglas de los nodos flexibles (ver `docs/DESCRIPCION_PROYECTO.md`, 6.5) |

Variables de entorno del balanceador: `ALAN_DB` (base), `PUERTO` (puerto, por defecto el de `cluster.json`).

### `nodo/config.json` (lo genera el instalador)

Para pasarle opciones extra a llama-server sin que se pierdan al reinstalar, agregar `"argumentosExtra": ["--opcion", "valor"]`. Es lo único que el instalador conserva. Variables del agente: `COORDINADOR` (otra URL del balanceador) e `IP_NODO` (IP con la que se anuncia).

---

## 9. Alan: personalidad y prompt

Todo en `balanceador/config/alan.json`. El navegador nunca lo envía ni lo puede cambiar (RF-13): el balanceador lo agrega al principio de cada consulta.

| Clave | Qué hace |
|---|---|
| `nombre` | nombre del asistente ("Alan"). |
| `promptSistema` | instrucciones de sistema: personalidad (mayordomo inglés, trata de "señor"), formato de código con nombre de archivo, documentos en bloques ` ```documento `, fórmulas en LaTeX. `{nombre}` se reemplaza por el nombre del usuario que inició sesión. |
| `guiaDocumentos` | guía de redacción que se agrega **solo** si el pedido habla de documentos (o trae un adjunto) y si entra en el contexto. |
| `temperatura` | 0.7. Más baja empeoró el problema de cambio de idioma (ver `docs/avance.md`). |
| `maxTokens` | largo máximo de una respuesta (2048) si entra en el contexto. |
| `reservaRespuesta` | lo mínimo que se reserva para la respuesta al recortar el historial (700). |

Además, cada usuario puede escribir **instrucciones propias** en `/perfil` (hasta 1000 caracteres): van en el prompt después de las de todos y mandan en idioma, tono y estilo.

Opciones por modelo (por ejemplo, desactivar el razonamiento de Qwen3 o cambiar `top_p`) van en `cluster.json`, en `opcionesConsulta` de ese modelo: se agregan a cada consulta a ese modelo.

Para cambiar la personalidad: editar `alan.json` (es JSON: comillas dobles, `\n` para saltos de línea, `\"` para comillas dentro del texto) y reiniciar el balanceador. Los nodos no se tocan.

---

## 10. Modelos: agregar uno o varios

Cada nodo tiene **el modelo completo** (réplicas, no partición). La lista de modelos que existen en el clúster está en `cluster.json` → `modelos`. El chat muestra un selector con todos los de la lista (sale de `GET /api/modelos`), así que **un modelo nuevo aparece solo** en la web.

### Agregar un modelo

1. Elegir un GGUF compatible con llama.cpp b11714 (por ejemplo de `bartowski` en Hugging Face) y anotar su **sha256** (en la página del archivo en Hugging Face, "Copy SHA256", o `sha256sum archivo.gguf` después de bajarlo).
2. Agregar una entrada al final de `modelos` en `cluster.json`:
   ```json
   {
     "id": "codigo",
     "nombre": "Alan programador",
     "descripcion": "Qwen2.5 Coder 7B",
     "resumen": "Especializado en código.",
     "aviso": "Texto opcional que se muestra debajo del chat al elegirlo.",
     "repo": "bartowski/Qwen2.5-Coder-7B-Instruct-GGUF",
     "archivo": "Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf",
     "sha256": "<sha256 del archivo>",
     "tamanoMinimo": 4000000000,
     "vramMinimaMB": 0,
     "paraleloMaximo": 4,
     "opcionesConsulta": {}
   }
   ```
   | Campo | Para qué |
   |---|---|
   | `id` | lo que se pasa a `--modelo` y lo que manda el chat. Sin espacios. |
   | `nombre`, `descripcion`, `resumen`, `aviso` | textos del selector del chat. |
   | `repo`, `archivo`, `sha256` | de dónde se descarga (`https://huggingface.co/<repo>/resolve/main/<archivo>`) y cómo se verifica. |
   | `tamanoMinimo` | bytes; menos que esto se toma como descarga incompleta. |
   | `vramMinimaMB` | GPUs con menos memoria no lo descargan como flexible. |
   | `paraleloMaximo` | tope de consultas simultáneas (slots) en un nodo con ese modelo. |
   | `opcionesConsulta` | campos extra para cada consulta a llama-server con ese modelo. |
3. Commit, `git pull` en todos los equipos y **reiniciar el balanceador** (lee `cluster.json` al arrancar).
4. En los nodos que lo van a servir:
   - un solo modelo: `INSTALAR.bat --modelo codigo`;
   - varios (flexible): `INSTALAR-FLEXIBLE.bat`.

El **primer** modelo de la lista es el de siempre (el que usa el chat por defecto y al que vuelven los flexibles); `modeloRepo`, `modeloArchivo` y `modeloSha256` deben ser los suyos. Para cambiar el modelo de siempre, cambiar los dos lugares y reinstalar todos los nodos.

### Que un nodo descargue N modelos (nodo flexible)

Un nodo **flexible** descarga, verifica y mide **todos los modelos de la lista que entran en su GPU** (según `vramMinimaMB`), y carga uno a la vez. El balanceador le ordena cambiar según la demanda (en la respuesta al latido). Con N modelos en `cluster.json`, `INSTALAR-FLEXIBLE.bat` baja los N que entren: no hay que configurar nada más. El agente anuncia hasta 8 modelos posibles.

- Disco: cada modelo ocupa su tamaño en `nodo/modelos/` (7B Q4 ≈ 4,7 GB, 14B Q4 ≈ 9 GB).
- Las descargas van en 8 partes a la vez y continúan si se cortan.
- Cambiar de modelo tarda unos segundos (5 a 20 s según GPU y tamaño); mientras tanto el nodo no recibe consultas.
- Para que un modelo no lo bajen las GPUs chicas, subir su `vramMinimaMB`.

### Cambiar llama.cpp o el contexto

`llamaTag` y `contextoPorConsulta` en `cluster.json`. Se cambian **para todos a la vez** (el balanceador rechaza nodos distintos) y hay que reinstalar todos los nodos. Si se cambia el contexto, revisar `maxCaracteresAdjunto` y `maxTokens`.

---

## 11. Credenciales y secretos

Ningún secreto está en el repositorio. `.gitignore` excluye `.env`, `*.db`, `nodo/config.json`, modelos y binarios.

| Qué | Tipo | Dónde va | En git | Notas |
|---|---|---|---|---|
| Usuarios de la web | usuario + contraseña | se crean con `balanceador/scripts/semilla.js` y se guardan en la base con hash **scrypt** | solo las de prueba, en claro en `semilla.js` | De fábrica: `admin1`, `admin2`, `admin3`, todos con clave `admin123` (genéricas y públicas). Cambiar la clave desde `/perfil`. Para agregar usuarios: sumarlos a `USUARIOS` en `semilla.js` y ejecutar `node scripts/semilla.js` (agrega los que falten). **Cambiar las claves antes de exponer la web a Internet.** |
| Clave de firma de sesiones | secreto HMAC aleatorio | tabla `ajustes` de la base (se genera sola al primer arranque) | no | Borrar la base genera otra (cierra todas las sesiones). |
| Ruta de la base | ruta de archivo | `balanceador/.env` → `ALAN_DB=...` (modelo en `.env.ejemplo`) | no | Sin `.env`: `balanceador/datos/alan.db`. Fuera de OneDrive. |
| Base de datos | archivo SQLite (usuarios, conversaciones, registro) | donde diga `ALAN_DB` | no | Para copiarla, cerrar antes el balanceador (y copiar también `-wal`). |
| Clave de API de la nube | API key (Gemini, Groq, OpenAI, OpenRouter o Anthropic) | `evaluacion/.env` → `NUBE_API_KEY`, `NUBE_MODELO` (modelo en `evaluacion/.env.ejemplo`) | no | Solo para `comparacion.js`. Precios opcionales en `NUBE_PRECIO_ENTRADA` / `NUBE_PRECIO_SALIDA`. |
| Cuentas para la carga | usuario:clave | `evaluacion/.env` → `ALAN_CUENTAS=admin1:clave,...` | no | Sin la línea usa las de `semilla.js`. |
| Tailscale | cuenta (Google, Microsoft, GitHub...) | en el cliente de Tailscale de cada equipo | no | Solo con Tailscale. El instalador abre el navegador para iniciar sesión. |
| Hugging Face | ninguna | - | - | Los modelos son públicos; no hace falta token. |
| HTTPS público (opcional) | certificado Let's Encrypt + cuenta de playit.gg | Caddy y el agente de playit en el servidor (`balanceador/despliegue/Caddyfile`) | el Caddyfile sí (no tiene secretos) | Caddy obtiene y renueva el certificado solo. |

---

## 12. Pruebas y evaluación

- **Pruebas del balanceador:** `cd balanceador && node pruebas/probar-balanceador.js` (46 pruebas, sin GPU).
- **Probar un nodo:** `cd nodo && bash scripts/probar-nodo.sh [ip]`.
- **Carga (RF-35):** `cd evaluacion && node carga.js --usuarios 12 --consultas 3 --etiqueta 3-nodos`. Compara estrategias con `--comparar`. También desde la web: `/nodos` → "Prueba de carga".
- **Comparación con la nube (RF-36):** completar `evaluacion/.env` y `node comparacion.js --proveedor gemini`.
- Detalle y opciones en [`evaluacion/LEEME.txt`](evaluacion/LEEME.txt). Resultados guardados en `evaluacion/resultados/`.

---

## 13. Problemas frecuentes

| Síntoma | Causa y solución |
|---|---|
| El nodo no aparece en `/nodos` | Ver la ventana de `iniciar-nodo.bat`: "Sin conexión con el coordinador" = IP de `coordinador` mal o firewall del balanceador cerrado. "El coordinador NO acepta este nodo" = otro modelo, llama.cpp o contexto: `git pull` e `INSTALAR.bat`. |
| El nodo aparece pero no responde | El balanceador no alcanza el puerto 8080 del nodo: firewall de Windows del nodo o IP equivocada (`nodo/config.json` → `ip`). Probar desde el balanceador: `curl http://<ip-nodo>:8080/health`. |
| `llama-server.exe` desaparece | Antivirus de terceros: agregar una exclusión para la carpeta del proyecto. |
| Error con los `.sh` en Git Bash | Finales de línea CRLF. No editarlos con el Bloc de notas; `.gitattributes` ya fuerza LF al clonar. |
| El instalador falla "dentro de OneDrive" | Mover el proyecto fuera de OneDrive (el modelo pesa varios GB). |
| El balanceador no arranca: `node:sqlite` | Node.js anterior a 22.13: actualizarlo. |
| Error 503 "ocupado" | Todos los slots ocupados y la cola llena: es la contrapresión esperada. Sumar nodos o subir `maxCola`. |

---

## 14. Publicar la web en Internet

Por defecto la web solo se ve dentro de la red del clúster (red local o Tailscale). Para que otras personas entren desde Internet se publica **solo el balanceador** (puerto 3000) detrás de HTTPS. **Nunca** se publican los puertos de los nodos (8080 y 8090): no tienen contraseña.

### Antes de publicar (obligatorio)

1. **Cambiar las contraseñas de fábrica.** `admin1`, `admin2` y `admin3` con `admin123` están escritas en este repositorio público: cualquiera podría entrar y usar tus GPUs. Opciones:
   - editar `USUARIOS` en `balanceador/scripts/semilla.js` con tus usuarios y claves **antes del primer arranque** (o con el balanceador cerrado, `node scripts/semilla.js --reiniciar`, que borra usuarios y conversaciones);
   - o entrar con cada usuario y cambiar la clave en **Perfil**.
   No subas a git un `semilla.js` con claves reales.
2. Mantener la base (`ALAN_DB` en `balanceador/.env`) fuera del repositorio.
3. No hace falta registro de usuarios (no existe): solo entran los que creaste. El login frena a quien prueba claves (10 intentos fallidos cada 5 minutos por equipo).

### Opción A: Tailscale Funnel (si ya usás Tailscale; la más simple)

En el equipo del balanceador, con Tailscale conectado y Funnel habilitado en la consola de Tailscale:

```
tailscale funnel --bg 3000
```

Da una dirección `https://<equipo>.<tu-tailnet>.ts.net` con certificado incluido. Para quitarla: `tailscale funnel --https=443 off`.

### Opción B: Cloudflare Tunnel (sin abrir puertos del router)

Instalar `cloudflared` en el equipo del balanceador.

- Prueba rápida, sin cuenta (dirección temporal `https://<algo>.trycloudflare.com`): `cloudflared tunnel --url http://localhost:3000`.
- Permanente: con una cuenta gratuita de Cloudflare y un dominio propio, crear un túnel con nombre (`cloudflared tunnel create alan`) y apuntar un subdominio a `http://localhost:3000`. La documentación de Cloudflare explica cómo dejarlo como servicio.

### Opción C: playit.gg + Caddy (la que usó el grupo)

[playit.gg](https://playit.gg) da un túnel TCP gratuito con un subdominio (`<nombre>.playit.plus`) hacia los puertos 80 y 443 del servidor, y [Caddy](https://caddyserver.com) obtiene y renueva solo el certificado de Let's Encrypt y reenvía a `localhost:3000`. Configuración en `balanceador/despliegue/Caddyfile`: cambiar el dominio por el tuyo, copiarlo a `/etc/caddy/Caddyfile` y `sudo systemctl reload caddy`. La línea `flush_interval -1` hace falta para que las respuestas lleguen token a token (streaming) y no todas juntas al final.

### Opción D: abrir un puerto del router + Caddy

Con un dominio (o un DNS dinámico gratuito como DuckDNS) apuntando a tu IP pública, abrir los puertos 80 y 443 del router hacia el equipo del balanceador y usar el mismo `Caddyfile` con tu dominio. Solo si tu proveedor de Internet no usa CG-NAT (si la IP pública del router no coincide con la que ves en un sitio como ifconfig.me, usá las opciones A, B o C).

En todas las opciones el balanceador ya está preparado para estar detrás de un proxy en el mismo equipo (`trust proxy` en loopback, para que el freno de intentos de login vea la IP real). El servidor tiene que quedar encendido: si se apaga, la web cae (es el punto único de falla aceptado del diseño).

---

## 15. Créditos y licencias

**Licencia:** MIT (archivo [`LICENSE`](LICENSE)). Podés usar, copiar, modificar y publicar el código libremente, también con fines comerciales, manteniendo el aviso de copyright.

**Sin garantía ni soporte.** El software se entrega "tal cual". Quien lo instale, lo modifique o lo publique es el único responsable de su instalación: de la seguridad de su red y de sus equipos, de cambiar las claves de fábrica, de lo que se publique en Internet, del uso que terceros hagan de su servidor y de cumplir las licencias de los modelos que descargue. Los autores no se hacen responsables de daños, pérdidas de datos ni costos derivados de su uso.

**Créditos:**

- Proyecto académico del curso **Sistemas Distribuidos y Multiagentes** (Ingeniería Informática, UNIDA, Paraguay, 2026). Grupo: Arturo, Ariel y Guillermo.
- [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT): servidor de inferencia de los nodos, descargado por el instalador.
- Modelos [Qwen2.5 7B Instruct](https://huggingface.co/bartowski/Qwen2.5-7B-Instruct-GGUF) y [Qwen3 14B](https://huggingface.co/bartowski/Qwen_Qwen3-14B-GGUF) (Apache 2.0), cuantizados por bartowski.
- [Express](https://expressjs.com) (MIT), [pdf.js](https://mozilla.github.io/pdf.js/) (Apache 2.0) y [KaTeX](https://katex.org) (MIT), estas dos copiadas en `balanceador/publico/vendor/`.

---

## 16. Hacer tus propios cambios

El proyecto está pensado para modificarse sin herramientas extra: **no hay compilación ni bundler**. El frontend es HTML, CSS y JavaScript planos, y el backend es Node.js con una sola dependencia (Express). Se edita un archivo, se reinicia el balanceador (o se recarga la página si solo cambiaste `publico/`) y listo. Todo el código y los comentarios están en español.

**Antes de empezar:** levantá el entorno sin GPU (sección 4) y, después de cada cambio en el balanceador, corré las pruebas: `cd balanceador && node pruebas/probar-balanceador.js`.

| Quiero cambiar... | Dónde | Notas |
|---|---|---|
| Colores, letras, tema claro y oscuro | `balanceador/publico/css/base.css`, variables al principio (`--acento`, `--lienzo`, `--tinta`...) y bloque `[data-tema="oscuro"]` | Cambiando las variables cambia toda la web. Decisiones de diseño en `.ux-profile.md`. |
| El aspecto de una página | `publico/css/vistas/<página>.css` | Se carga después de `base.css`. Lo que usan varias páginas va en `base.css`. |
| Textos o estructura de una página | `publico/vistas/<página>.html` | Sin código dentro del HTML: la política de seguridad (CSP) **bloquea** `<script>` y `style="..."` en línea. Usar archivos `.js` y `.css`. |
| Lo que hace una página | `publico/js/vistas/<página>.js` (el chat además usa `publico/js/chat/`) | Utilidades comunes (sesión, barra, avisos) en `publico/js/comun/comun.js`. |
| El nombre, el logo o la personalidad del asistente | `balanceador/config/alan.json` (sección 9) y `publico/favicon.svg` | El nombre "Alan" en los textos de las páginas está en los `.html`. |
| Usuarios de fábrica | `balanceador/scripts/semilla.js` | Sección 11. |
| Tiempos, cola, estrategia de balanceo | `balanceador/config/balanceador.json` | Sección 8. |
| Modelos, versión de llama.cpp, puertos | `cluster.json` | Secciones 8 y 10. Reinstalar los nodos. |
| El algoritmo de balanceo | `balanceador/src/services/balanceo.service.js` | Las estrategias son intercambiables: agregar una función nueva junto a `carga-relativa`, `menos-conexiones` y `round-robin`. |
| Qué se le manda al modelo | `balanceador/src/services/alan.service.js` | Arma el prompt y recorta el historial. |
| La base de datos | `balanceador/src/db/conexion.js` (esquema) y `src/models/` (SQL) | Para cambiar el esquema, agregar un paso **al final** de `MIGRACIONES`; nunca editar uno viejo (las bases existentes se actualizan solas). |
| El agente o el instalador del nodo | `nodo/agente.js`, `nodo/scripts/instalar-nodo.sh` | Los `.sh` deben quedar con finales de línea LF (no editarlos con el Bloc de notas). |

**Agregar una página nueva** (por ejemplo `/acerca`):

1. `publico/vistas/acerca.html`, `publico/css/vistas/acerca.css` y `publico/js/vistas/acerca.js` (copiar una página parecida, como `perfil`, como punto de partida).
2. En `src/controllers/paginas.controller.js`: `acerca: pagina('acerca.html'),`.
3. En `src/routes/paginas.routes.js`: `router.get('/acerca', paginas.acerca);`.
4. Si va en la barra de navegación, agregar el enlace en las demás vistas.

**Agregar un endpoint de la API:** la lógica en `src/services/`, el controlador en `src/controllers/` y la ruta en `src/routes/` (un grupo nuevo se monta en `src/routes/index.js`). Todo lo que no sea el latido ni el login pide sesión automáticamente.

Mapa completo del balanceador, con cada archivo y cada ruta de la API: [`balanceador/LEEME.txt`](balanceador/LEEME.txt). Contexto técnico y decisiones (útil también para asistentes de código como Claude Code): [`CLAUDE.md`](CLAUDE.md).

Si hacés un fork y lo publicás, cambiá `coordinador` en `cluster.json` y las claves de fábrica, y no subas tu `.env` ni tu base de datos (ya están en `.gitignore`).
