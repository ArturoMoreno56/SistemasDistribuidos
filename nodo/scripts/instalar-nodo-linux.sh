#!/usr/bin/env bash
# =====================================================================
#  instalar-nodo-linux.sh  -  Prepara un equipo LINUX como NODO del cluster Alan
#
#  El equivalente de INSTALAR.bat para Linux (Ubuntu, Debian y derivados; x86_64 o ARM64,
#  por ejemplo equipos NVIDIA con DGX OS). llama.cpp no publica binarios con CUDA para
#  Linux, asi que este script lo COMPILA en el equipo (unos minutos la primera vez).
#
#  Uso (desde la carpeta nodo/ del repositorio):
#       bash scripts/instalar-nodo-linux.sh
#       bash scripts/instalar-nodo-linux.sh --sin-tailscale     (red local, sin Tailscale)
#       bash scripts/instalar-nodo-linux.sh --modelo avanzado   (otro modelo de cluster.json)
#       bash scripts/instalar-nodo-linux.sh --flexible          (todos los modelos que entran, uno a la vez)
#       bash scripts/instalar-nodo-linux.sh --sin-benchmark     (no mide la velocidad)
#       bash scripts/instalar-nodo-linux.sh --servicio          (ademas lo deja como servicio de systemd)
#  Variables:
#       COORDINADOR=http://<ip>:3000   otro balanceador (si no, el de cluster.json)
#       IP_NODO=192.168.1.20           IP con la que se anuncia el nodo (red local)
#       BACKEND=cuda|vulkan|cpu        forzar el backend de llama.cpp
#       CUDA_ARCH=121                  arquitectura CUDA a compilar (si no, la de la GPU instalada)
#       JOBS=8                         procesos de compilacion (si no, todos los nucleos)
#
#  Requisitos: curl, tar, cmake, compilador C++ (build-essential), Node.js 18+ y, para
#  NVIDIA, el driver y el CUDA Toolkit (nvcc). Si falta algo, el script dice que instalar.
#  No usa sudo salvo para el firewall (ufw) y el servicio (--servicio), y lo avisa antes.
#
#  Igual que en Windows, todo queda DENTRO de nodo/ (llama.cpp/, modelos/, descargas/,
#  logs/, config.json; ignorados por git). Idempotente: se puede repetir sin romper nada.
#  Despues:  bash iniciar-nodo.sh   (en nodo/)
# =====================================================================
set -euo pipefail

VRAM_MIN_MB=7000
NODE_MIN=18
MODELO_TAM_MIN=4000000000

SIN_BENCH=0
MODELO_ID=""
FLEXIBLE=""     # 1 = --flexible, 0 = --sin-flexible, vacio = como estaba
MODO_RED=""     # local | tailscale | vacio = como estaba
SERVICIO=0
while (( $# )); do
  case "$1" in
    --sin-benchmark) SIN_BENCH=1 ;;
    --flexible) FLEXIBLE=1 ;;
    --sin-flexible) FLEXIBLE=0 ;;
    --sin-tailscale) MODO_RED=local ;;
    --con-tailscale) MODO_RED=tailscale ;;
    --servicio) SERVICIO=1 ;;
    --modelo) MODELO_ID="${2:-}"; [[ -n "$MODELO_ID" ]] || { echo "Falta el id despues de --modelo"; exit 1; }; shift ;;
    -h|--help) sed -n '2,30p' "$0"; exit 0 ;;
    *) echo "Opcion desconocida: $1 (ver --help)"; exit 1 ;;
  esac
  shift
done

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"   # nodo/
BASE="$KIT_DIR"

paso()  { printf '\n== %s ==\n' "$*"; }
ok()    { printf '   [OK]    %s\n' "$*"; }
aviso() { printf '   [AVISO] %s\n' "$*"; }
falla() { printf '\n   [ERROR] %s\n\n' "$*" >&2; exit 1; }
tam()   { stat -c %s "$1" 2>/dev/null || echo 0; }

# Descarga con curl; un archivo grande va en PARTES partes a la vez y continua si se corta
# (misma logica que el instalador de Windows).
PARTES=8
MINIMO_PARTES=${MINIMO_PARTES:-300000000}
descargar() { # url destino
  local url="$1" destino="$2" total i ini fin hecho fallas=0
  total=$(curl -sIL --max-time 30 "$url" 2>/dev/null | tr -d '\r' \
          | awk 'tolower($1)=="content-length:"{v=$2} END{print v+0}' || true)
  total=${total:-0}
  if (( total < MINIMO_PARTES )); then
    local avance=(--progress-bar); (( total > 0 )) || avance=(-sS)   # sin tamano conocido, sin barra
    curl -fL --retry 5 --retry-delay 3 -C - "${avance[@]}" -o "$destino.part" "$url"
    mv -f "$destino.part" "$destino"
    return
  fi
  echo "   $(( total / 1048576 )) MiB en $PARTES partes a la vez"
  local pids=()
  for (( i = 0; i < PARTES; i++ )); do
    ini=$(( total * i / PARTES )); fin=$(( total * (i + 1) / PARTES - 1 ))
    (
      parte="$destino.parte$i"; esperado=$(( fin - ini + 1 ))
      for intento in 1 2 3 4 5 6 7 8; do
        hecho=$(tam "$parte")
        if (( hecho == esperado )); then exit 0; fi
        if (( hecho > esperado )); then rm -f "$parte"; continue; fi
        curl -fsL --retry 3 --retry-delay 3 -r "$(( ini + hecho ))-$fin" "$url" >> "$parte" || sleep 3
      done
      hecho=$(tam "$parte")
      (( hecho == esperado ))
    ) &
    pids+=($!)
  done
  while [[ -n "$(jobs -r)" ]]; do
    hecho=0
    for (( i = 0; i < PARTES; i++ )); do hecho=$(( hecho + $(tam "$destino.parte$i") )); done
    printf '\r   %3d %%  (%d de %d MiB)   ' $(( hecho * 100 / total )) $(( hecho / 1048576 )) $(( total / 1048576 ))
    sleep 3
  done
  for p in "${pids[@]}"; do wait "$p" || fallas=$(( fallas + 1 )); done
  printf '\r   100 %%                              \n'
  (( fallas == 0 )) || falla "La descarga no termino ($fallas partes incompletas). Volver a ejecutar: sigue donde quedo."
  : > "$destino.part"
  for (( i = 0; i < PARTES; i++ )); do cat "$destino.parte$i" >> "$destino.part"; done
  (( $(tam "$destino.part") == total )) || { rm -f "$destino.part"; falla "La descarga quedo con otro tamano. Volver a ejecutar."; }
  mv -f "$destino.part" "$destino"
  for (( i = 0; i < PARTES; i++ )); do rm -f "$destino.parte$i"; done
}

# =====================================================================
paso "1/9 Sistema, herramientas y configuracion compartida"
[[ "$(uname -s)" == "Linux" ]] || falla "Este script es para Linux. En Windows usar INSTALAR.bat."
ARQ=$(uname -m)
ok "Linux $ARQ ($(. /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-}"))"

FALTAN=()
for c in curl tar sha256sum cmake make g++; do command -v "$c" >/dev/null 2>&1 || FALTAN+=("$c"); done
if (( ${#FALTAN[@]} )); then
  falla "Faltan herramientas: ${FALTAN[*]}
           En Ubuntu o Debian:  sudo apt update && sudo apt install -y curl tar cmake build-essential
           y volver a ejecutar."
fi
ok "curl, tar, sha256sum, cmake $(cmake --version | head -n1 | awk '{print $3}'), g++"

command -v node >/dev/null 2>&1 || falla "Node.js no esta instalado (hace falta $NODE_MIN o superior). En Ubuntu:
           curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
           sudo apt install -y nodejs"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
(( NODE_MAJOR >= NODE_MIN )) || falla "Node.js $(node -v) es muy viejo; se necesita $NODE_MIN o superior."
ok "Node.js $(node -v)"

CLUSTER="$KIT_DIR/../cluster.json"
[[ -f "$CLUSTER" ]] || falla "No se encontro cluster.json. Descarga el repositorio completo (git clone), no solo nodo/."
CLUSTER="$(cd "$(dirname "$CLUSTER")" && pwd)/cluster.json"
VALORES=$(node -e '
  const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const claves = ["coordinador", "llamaTag", "modeloRepo", "modeloArchivo", "modeloSha256",
                  "contextoPorConsulta", "puertoLlama", "puertoAgente", "puertoBalanceador"];
  for (const k of claves) {
    if (!(k in c)) { console.error("   Falta \"" + k + "\" en cluster.json"); process.exit(1); }
    console.log(String(c[k]));
  }' "$CLUSTER") || falla "cluster.json no es valido (revisa comas y comillas)."
mapfile -t V <<<"$VALORES"
COORDINADOR="${COORDINADOR-${V[0]}}"; COORDINADOR="${COORDINADOR%/}"
LLAMA_TAG="${V[1]}"; MODELO_REPO="${V[2]}"; MODELO_ARCHIVO="${V[3]}"; MODELO_SHA256="${V[4]}"
CONTEXTO_POR_CONSULTA="${V[5]}"; PUERTO_LLAMA="${V[6]}"; PUERTO_AGENTE="${V[7]}"; PUERTO_BALANCEADOR="${V[8]}"

CONFIG="$BASE/config.json"
leer_config() { node -e 'try{const c=require(process.argv[1]);console.log(eval(process.argv[2]))}catch{console.log("")}' "$CONFIG" "$1"; }
[[ -n "$FLEXIBLE" ]] || FLEXIBLE=$( [[ "$(leer_config 'Array.isArray(c.modelosFlexibles)&&c.modelosFlexibles.length>1')" == "true" ]] && echo 1 || echo 0 )
[[ -n "$MODO_RED" ]] || MODO_RED=$( [[ "$(leer_config 'c.red')" == "local" ]] && echo local || echo tailscale )

# Modelo que sirve este nodo (uno a la vez): --modelo, el que ya tenia, o el primero.
VRAM_MODELO_MB=0; PARALELO_MAX=4; MODELO_NOMBRE_LINDO="$MODELO_ARCHIVO"
ELEGIDO=$(node -e '
  const fs = require("fs");
  const [rutaCluster, rutaConfig, pedido, flexible] = process.argv.slice(1);
  const c = JSON.parse(fs.readFileSync(rutaCluster, "utf8"));
  const lista = Array.isArray(c.modelos) && c.modelos.length ? c.modelos : null;
  if (!lista) process.exit(0);
  let previo = ""; try { previo = JSON.parse(fs.readFileSync(rutaConfig, "utf8")).modeloNombre || ""; } catch {}
  if (flexible === "1") previo = "";
  const m = pedido ? lista.find((x) => x.id === pedido) : (lista.find((x) => x.archivo === previo) || lista[0]);
  if (!m) { console.error("   Modelo \"" + pedido + "\" desconocido. Opciones: " + lista.map((x) => x.id).join(", ")); process.exit(1); }
  console.log([m.id, m.repo, m.archivo, m.sha256, m.tamanoMinimo || 0, m.vramMinimaMB || 0, m.paraleloMaximo || 4, m.nombre || m.id].join("\n"));
' "$CLUSTER" "$CONFIG" "$MODELO_ID" "$FLEXIBLE") || falla "No se pudo elegir el modelo (ver arriba)."
if [[ -n "$ELEGIDO" ]]; then
  mapfile -t M <<<"$ELEGIDO"
  MODELO_ID="${M[0]}"; MODELO_REPO="${M[1]}"; MODELO_ARCHIVO="${M[2]}"; MODELO_SHA256="${M[3]}"
  (( M[4] > 0 )) && MODELO_TAM_MIN=${M[4]}
  VRAM_MODELO_MB=${M[5]}; PARALELO_MAX=${M[6]}; MODELO_NOMBRE_LINDO="${M[7]} ($MODELO_ARCHIVO)"
fi
ok "cluster.json: llama.cpp $LLAMA_TAG, $MODELO_NOMBRE_LINDO, contexto $CONTEXTO_POR_CONSULTA"

# =====================================================================
ES_COORDINADOR=0
HOST_COORD=$(node -e 'try{console.log(new URL(process.argv[1]).hostname.toLowerCase())}catch{}' "$COORDINADOR")
if [[ "$MODO_RED" == "local" ]]; then
  paso "2/9 Red local (sin Tailscale)"
  if [[ -n "${IP_NODO:-}" ]]; then IP="$IP_NODO"
  else IP=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true)
       [[ -n "$IP" ]] || IP=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
  fi
  [[ "$IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || falla "No se encontro la IP de la red local. Indicala a mano:
           IP_NODO=192.168.x.y bash scripts/instalar-nodo-linux.sh --sin-tailscale"
  ok "IP de la red local: $IP (si no es la correcta, volver a instalar con IP_NODO=...)"
  NODO_ID=$(hostname | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n-' '-')
  # Subred de la interfaz de esa IP, para el firewall (ej. 192.168.1.0/24)
  SUBRED=$(ip -o -4 addr show 2>/dev/null | awk -v ip="$IP" '{split($4, a, "/"); if (a[1] == ip) print $4}' | head -n1 \
           | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const [ip,b]=s.trim().split("/");if(!b)return;
               const n=ip.split(".").reduce((x,y)=>x*256+ +y,0),m=b==0?0:(0xFFFFFFFF<<(32-b))>>>0,r=(n&m)>>>0;
               console.log([r>>>24,(r>>>16)&255,(r>>>8)&255,r&255].join(".")+"/"+b)})')
  REMOTAS="${SUBRED:-192.168.0.0/16}"
  if [[ -z "$COORDINADOR" ]]; then aviso "Sin coordinador configurado: el nodo funcionara solo."
  elif [[ "$HOST_COORD" == "$IP" || "$HOST_COORD" == "localhost" || "$HOST_COORD" == "127.0.0.1" || "$HOST_COORD" == "$NODO_ID" ]]; then
    ES_COORDINADOR=1; ok "Este equipo es el coordinador del cluster ($COORDINADOR)"
  elif curl -s -o /dev/null --max-time 4 "$COORDINADOR/"; then ok "Coordinador $COORDINADOR: responde"
  else aviso "El coordinador $COORDINADOR no responde ahora; el nodo se conecta solo cuando se encienda.
           Si esa no es su direccion en esta red, cambiar \"coordinador\" en cluster.json."
  fi
else
  paso "2/9 Tailscale y red del grupo"
  command -v tailscale >/dev/null 2>&1 || falla "Tailscale no esta instalado. Opciones:
           - instalarlo: curl -fsSL https://tailscale.com/install.sh | sh  &&  sudo tailscale up
           - o usar la red local: bash scripts/instalar-nodo-linux.sh --sin-tailscale"
  IP=$(tailscale ip -4 2>/dev/null | head -n1 || true)
  [[ "$IP" == 100.* ]] || falla "Tailscale no esta conectado: sudo tailscale up (con la cuenta invitada a la red del grupo)."
  ok "IP de Tailscale: $IP"
  REMOTAS="100.64.0.0/10"
  mapfile -t RED_TS < <(tailscale status --json 2>/dev/null | node -e '
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      let j = {}; try { j = JSON.parse(s); } catch {}
      const yo = j.Self || {};
      console.log(((yo.DNSName || "").split(".")[0] || yo.HostName || "").toLowerCase().replace(/[^a-z0-9-]/g, "-"));
      const host = process.argv[1];
      if (!host) { console.log("sin"); return; }
      const nombres = p => [p.HostName || "", (p.DNSName || "").replace(/\.$/, ""), (p.DNSName || "").split(".")[0]].map(x => x.toLowerCase());
      const es = p => (p.TailscaleIPs || []).includes(host) || nombres(p).includes(host);
      if (es(yo)) { console.log("propio"); return; }
      const par = Object.values(j.Peer || {}).find(es);
      console.log(!par ? "ausente" : par.Online ? "conectado" : "apagado");
    });' "$HOST_COORD")
  NODO_ID="${RED_TS[0]:-}"; [[ -n "$NODO_ID" ]] || NODO_ID=$(hostname | tr '[:upper:]' '[:lower:]')
  case "${RED_TS[1]:-ausente}" in
    sin)       aviso "Sin coordinador configurado: el nodo funcionara solo." ;;
    propio)    ES_COORDINADOR=1; ok "Este equipo es el coordinador del cluster ($COORDINADOR)" ;;
    conectado) ok "Coordinador $COORDINADOR: en la misma red y encendido" ;;
    apagado)   aviso "El coordinador $COORDINADOR esta en la red pero apagado; el nodo se conecta solo cuando se encienda." ;;
    *) falla "El coordinador $COORDINADOR no aparece en tu red Tailscale. Entra con la cuenta invitada a la red
           del grupo, o usa --sin-tailscale si todos los equipos estan en la misma red local." ;;
  esac
fi
ok "Id del nodo: $NODO_ID"

# =====================================================================
paso "3/9 Carpetas"
MODELOS_DIR="$BASE/modelos"; LLAMA_DIR="$BASE/llama.cpp"
mkdir -p "$BASE/descargas" "$BASE/logs" "$MODELOS_DIR" "$LLAMA_DIR"
ok "Todo el nodo queda dentro del proyecto: $BASE"

# =====================================================================
paso "4/9 GPU y backend"
NVCC=""
for c in nvcc /usr/local/cuda/bin/nvcc /usr/local/cuda-*/bin/nvcc; do
  if command -v "$c" >/dev/null 2>&1; then NVCC=$(command -v "$c"); break; fi
done
if [[ -n "${BACKEND:-}" ]]; then aviso "Backend forzado por variable de entorno: $BACKEND"
elif command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi -L >/dev/null 2>&1; then BACKEND=cuda
elif command -v vulkaninfo >/dev/null 2>&1; then BACKEND=vulkan
else BACKEND=cpu
fi
case "$BACKEND" in
  cuda)
    nvidia-smi -L 2>/dev/null | sed 's/^/   - /' || true
    [[ -n "$NVCC" ]] || falla "Hay una GPU NVIDIA pero falta el CUDA Toolkit (nvcc) para compilar llama.cpp.
           Ubuntu: sudo apt install -y nvidia-cuda-toolkit  (o el de developer.nvidia.com/cuda-downloads)
           En DGX OS ya viene en /usr/local/cuda. Plan B: BACKEND=vulkan"
    export PATH="$(dirname "$NVCC"):$PATH"
    ok "CUDA $("$NVCC" --version | sed -nE 's/.*release ([0-9.]+).*/\1/p')" ;;
  vulkan)
    command -v glslc >/dev/null 2>&1 || falla "Para Vulkan hace falta el SDK: sudo apt install -y libvulkan-dev glslc"
    ok "Vulkan" ;;
  cpu)
    aviso "No se encontro una GPU NVIDIA ni Vulkan: se compila para el procesador (MUY lento; sirve solo para probar)." ;;
  *) falla "BACKEND desconocido: $BACKEND (cuda, vulkan o cpu)" ;;
esac

# =====================================================================
paso "5/9 llama.cpp $LLAMA_TAG (compilado en este equipo)"
MARCA="$LLAMA_TAG-$BACKEND-linux-$ARQ"
if [[ -x "$LLAMA_DIR/llama-server" && "$(cat "$LLAMA_DIR/.version" 2>/dev/null)" == "$MARCA" ]]; then
  ok "Ya compilado ($MARCA)"
else
  FUENTE="$BASE/descargas/llama.cpp-$LLAMA_TAG"
  if [[ ! -f "$FUENTE/CMakeLists.txt" ]]; then
    TGZ="$BASE/descargas/llama.cpp-$LLAMA_TAG.tar.gz"
    [[ -s "$TGZ" ]] || { echo "   Descargando el codigo de llama.cpp $LLAMA_TAG..."; descargar "https://github.com/ggml-org/llama.cpp/archive/refs/tags/$LLAMA_TAG.tar.gz" "$TGZ"; }
    rm -rf "$FUENTE"; mkdir -p "$FUENTE"
    tar -xzf "$TGZ" -C "$FUENTE" --strip-components=1 || { rm -f "$TGZ"; falla "El codigo descargado esta danado; se borro. Volver a ejecutar."; }
  fi
  # El codigo viene de un tar (sin git): se le indica la version, que llama-server informa y con
  # la que descarga la interfaz web que corresponde a esa version (sin esto baja otra y falla).
  OPCIONES=(-DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DLLAMA_CURL=OFF -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF
            "-DLLAMA_BUILD_NUMBER=${LLAMA_TAG#b}" "-DLLAMA_BUILD_COMMIT=$LLAMA_TAG")
  case "$BACKEND" in
    cuda)
      OPCIONES+=(-DGGML_CUDA=ON)
      # Solo la arquitectura de esta GPU: compila mucho mas rapido que todas.
      CAP=${CUDA_ARCH:-$(nvidia-smi --query-gpu=compute_cap --format=csv,noheader 2>/dev/null | head -n1 | tr -d ' .' || true)}
      if [[ "$CAP" =~ ^[0-9]+[a-z]?$ ]]; then OPCIONES+=("-DCMAKE_CUDA_ARCHITECTURES=$CAP"); ok "Arquitectura CUDA: $CAP"
      else aviso "No se pudo leer la arquitectura de la GPU: se compila para todas (tarda mas)."; fi ;;
    vulkan) OPCIONES+=(-DGGML_VULKAN=ON) ;;
  esac
  JOBS=${JOBS:-$(nproc)}
  echo "   Compilando con $JOBS procesos (unos minutos; con CUDA puede pasar de 10)..."
  LOG_COMP="$BASE/logs/compilacion-llama.log"
  rm -rf "$FUENTE/build"   # compilacion limpia: no arrastra opciones de un intento anterior
  { cmake -S "$FUENTE" -B "$FUENTE/build" "${OPCIONES[@]}" \
      && cmake --build "$FUENTE/build" --config Release -j "$JOBS" --target llama-server llama-bench; } > "$LOG_COMP" 2>&1 \
    || { tail -n 25 "$LOG_COMP" | sed 's/^/   | /'; falla "La compilacion de llama.cpp fallo. Detalle completo en $LOG_COMP"; }
  for b in llama-server llama-bench; do
    [[ -x "$FUENTE/build/bin/$b" ]] || falla "La compilacion no dejo $b (ver $LOG_COMP)."
    cp -f "$FUENTE/build/bin/$b" "$LLAMA_DIR/"
  done
  echo "$MARCA" > "$LLAMA_DIR/.version"
  touch "$LLAMA_DIR/.gitkeep"
  ok "Compilado e instalado en $LLAMA_DIR"
fi

# =====================================================================
paso "6/9 Dispositivo"
if [[ "$BACKEND" == "cpu" ]]; then
  GPU_NOMBRE="CPU $(grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2 | xargs || echo "$ARQ")"
  VRAM_MB=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024 )); DISPOSITIVO=""
else
  DISP=$("$LLAMA_DIR/llama-server" --list-devices 2>&1 || true)
  sed 's/^/   | /' <<<"$DISP"
  # Lineas tipo "  CUDA0: NVIDIA GB10 (122880 MiB, 119000 MiB free)"; se elige la de mas memoria.
  LINEA=$(sed -nE 's/^[[:space:]]*([A-Za-z]+[0-9]+): .*\(([0-9]+) MiB.*/\2 \1/p' <<<"$DISP" | sort -rn | head -n1)
  [[ -n "$LINEA" ]] || falla "llama-server no detecta ninguna GPU. Revisar el driver (nvidia-smi) o probar BACKEND=vulkan."
  VRAM_MB=${LINEA%% *}; DISPOSITIVO=${LINEA##* }
  GPU_NOMBRE=$(grep -E "^[[:space:]]*${DISPOSITIVO}:" <<<"$DISP" | head -n1 | sed -E 's/^[[:space:]]*[A-Za-z]+[0-9]+: (.*) \([0-9]+ MiB.*/\1/')
fi
(( VRAM_MB >= VRAM_MIN_MB )) || falla "$GPU_NOMBRE tiene $VRAM_MB MiB; se necesitan al menos $VRAM_MIN_MB."
(( VRAM_MB >= VRAM_MODELO_MB )) || falla "$GPU_NOMBRE tiene $VRAM_MB MiB y $MODELO_NOMBRE_LINDO necesita $VRAM_MODELO_MB."
if (( VRAM_MB >= 11000 )); then PARALELO=4; else PARALELO=2; fi
(( PARALELO > PARALELO_MAX )) && PARALELO=$PARALELO_MAX
ok "${DISPOSITIVO:-cpu} = $GPU_NOMBRE ($VRAM_MB MiB) -> $PARALELO consultas en paralelo de $CONTEXTO_POR_CONSULTA tokens"

# =====================================================================
preparar_modelo() {
  MODELO="$MODELOS_DIR/$MODELO_ARCHIVO"
  if (( $(tam "$MODELO") < MODELO_TAM_MIN )); then
    echo "   Descargando el modelo (~$(( MODELO_TAM_MIN / 1000000000 + 1 )) GB). Si se corta, volver a ejecutar: continua donde quedo."
    descargar "https://huggingface.co/$MODELO_REPO/resolve/main/$MODELO_ARCHIVO" "$MODELO"
  fi
  if [[ -z "$MODELO_SHA256" ]]; then
    aviso "cluster.json no tiene el sha256 de este modelo; se omite la verificacion."
  elif [[ "$(cat "$MODELO.verificado" 2>/dev/null | tr -d '\r\n')" == "$MODELO_SHA256" ]]; then
    ok "Integridad ya verificada"
  else
    echo "   Verificando integridad (sha256)..."
    if [[ "$(sha256sum "$MODELO" | cut -d' ' -f1)" != "$MODELO_SHA256" ]]; then
      rm -f "$MODELO" "$MODELO.verificado"
      falla "El modelo descargado esta corrupto o no es el del cluster, y se borro. Volver a ejecutar."
    fi
    echo "$MODELO_SHA256" > "$MODELO.verificado"
    ok "Integridad verificada (sha256 igual al de cluster.json)"
  fi
  ok "Modelo listo ($(( $(tam "$MODELO") / 1048576 )) MiB)"
}

medir_modelo() { # deja TPS; $1 = valor anterior
  TPS="${1:-0}"
  if (( SIN_BENCH == 1 )); then aviso "Omitido (--sin-benchmark)"; return; fi
  if curl -s --max-time 2 "http://127.0.0.1:$PUERTO_LLAMA/health" >/dev/null 2>&1; then
    aviso "Hay un llama-server en el puerto $PUERTO_LLAMA; cerrarlo para medir. Se mantiene $TPS t/s."; return
  fi
  echo "   Midiendo tokens por segundo..."
  local dev=(); [[ -n "$DISPOSITIVO" ]] && dev=(-dev "$DISPOSITIVO")
  BENCH=$("$LLAMA_DIR/llama-bench" -m "$MODELO" -ngl 99 "${dev[@]}" -p 0 -n 64 -r 2 -o json 2>/dev/null \
       || "$LLAMA_DIR/llama-bench" -m "$MODELO" -ngl 99 -p 0 -n 64 -r 2 -o json 2>/dev/null || true)
  NUEVO=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const r=JSON.parse(s);const t=r.find(x=>x.n_gen>0);console.log(Math.round(t.avg_ts*10)/10)}catch{console.log(0)}})' <<<"$BENCH")
  if [[ "$NUEVO" != "0" ]]; then TPS="$NUEVO"; ok "$TPS tokens/s"; else aviso "No se pudo medir; se puede repetir mas tarde."; fi
}

tps_previo() {
  node -e 'try{const c=require(process.argv[1]);const a=process.argv[2];
    const f=(c.modelosFlexibles||[]).find(m=>m.modeloNombre===a);
    console.log(f&&f.tokensPorSegundo?f.tokensPorSegundo:(c.modeloNombre===a&&c.tokensPorSegundo)||0)}catch{console.log(0)}' "$CONFIG" "$1"
}

paso "7/9 Modelo $MODELO_ARCHIVO"
preparar_modelo
paso "8/9 Velocidad del nodo (benchmark)"
medir_modelo "$(tps_previo "$MODELO_ARCHIVO")"

FLEXIBLES="[]"
if (( FLEXIBLE == 1 )); then
  paso "8b/9 Nodo flexible: otros modelos"
  BASE_ARCHIVO="$MODELO_ARCHIVO"; BASE_PARALELO="$PARALELO"; BASE_TPS="$TPS"
  ENTRADAS=("modelos/$BASE_ARCHIVO|$BASE_ARCHIVO|$BASE_PARALELO|${BASE_TPS:-0}")
  OTROS=$(node -e '
    const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    for (const m of c.modelos || []) {
      if (m.archivo === process.argv[2] || (m.vramMinimaMB || 0) > +process.argv[3]) continue;
      console.log([m.repo, m.archivo, m.sha256, m.tamanoMinimo || 0, m.paraleloMaximo || 4, m.nombre || m.id].join("|"));
    }' "$CLUSTER" "$BASE_ARCHIVO" "$VRAM_MB")
  while IFS='|' read -r O_REPO O_ARCHIVO O_SHA O_TAM O_PMAX O_NOMBRE; do
    [[ -n "$O_ARCHIVO" ]] || continue
    echo "   $O_NOMBRE ($O_ARCHIVO)"
    MODELO_REPO="$O_REPO"; MODELO_ARCHIVO="$O_ARCHIVO"; MODELO_SHA256="$O_SHA"
    (( O_TAM > 0 )) && MODELO_TAM_MIN=$O_TAM
    if (( VRAM_MB >= 11000 )); then O_PAR=4; else O_PAR=2; fi
    (( O_PAR > O_PMAX )) && O_PAR=$O_PMAX
    preparar_modelo
    medir_modelo "$(tps_previo "$O_ARCHIVO")"
    ENTRADAS+=("modelos/$O_ARCHIVO|$O_ARCHIVO|$O_PAR|${TPS:-0}")
  done <<<"$OTROS"
  MODELO_ARCHIVO="$BASE_ARCHIVO"; PARALELO="$BASE_PARALELO"; TPS="$BASE_TPS"
  if (( ${#ENTRADAS[@]} > 1 )); then
    FLEXIBLES=$(printf '%s\n' "${ENTRADAS[@]}" | node -e '
      let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(s.trim().split("\n").map(l=>{
        const [modelo, modeloNombre, paralelo, tps] = l.split("|");
        return { modelo, modeloNombre, paralelo: +paralelo, tokensPorSegundo: +tps };
      }))));')
    ok "Nodo flexible: ${#ENTRADAS[@]} modelos (arranca con $BASE_ARCHIVO)"
  else
    aviso "En este equipo ($VRAM_MB MiB) no entra otro modelo de cluster.json: queda con uno solo."
  fi
fi

# =====================================================================
paso "9/9 Configuracion, firewall y servicio"
node -e '
  const fs = require("fs"); const [ruta, json, flex] = process.argv.slice(1);
  const nuevo = JSON.parse(json);
  let viejo = {}; try { viejo = JSON.parse(fs.readFileSync(ruta, "utf8")); } catch {}
  if (Array.isArray(viejo.argumentosExtra)) nuevo.argumentosExtra = viejo.argumentosExtra;
  const flexibles = JSON.parse(flex);
  if (flexibles.length > 1) nuevo.modelosFlexibles = flexibles;
  if (!nuevo.dispositivo) delete nuevo.dispositivo;
  fs.writeFileSync(ruta, JSON.stringify(nuevo, null, 2) + "\n");
' "$CONFIG" "$(node -e 'const a=process.argv; console.log(JSON.stringify({
    id: a[1], gpu: a[2], backend: a[3], vramMB: +a[4], dispositivo: a[5], ip: a[6], red: a[7],
    llamaTag: a[8], llamaServer: "llama.cpp/llama-server", modelo: "modelos/" + a[9], modeloNombre: a[9],
    contextoPorConsulta: +a[10], paralelo: +a[11], tokensPorSegundo: +a[12],
    puertoLlama: +a[13], puertoAgente: +a[14], coordinador: a[15], sistema: "linux"
  }))' "$NODO_ID" "$GPU_NOMBRE" "$BACKEND" "$VRAM_MB" "$DISPOSITIVO" "$IP" "$MODO_RED" \
       "$LLAMA_TAG" "$MODELO_ARCHIVO" "$CONTEXTO_POR_CONSULTA" "$PARALELO" "${TPS:-0}" \
       "$PUERTO_LLAMA" "$PUERTO_AGENTE" "$COORDINADOR")" "$FLEXIBLES"
ok "config.json generado"

# Comandos con sudo: se ejecutan si sudo no pide clave (o el usuario la escribe); si no, se muestran.
con_sudo() {
  if [[ $EUID -eq 0 ]]; then "$@"
  elif command -v sudo >/dev/null 2>&1 && [[ -t 0 ]]; then sudo "$@"
  else return 1; fi
}
PUERTOS="$PUERTO_LLAMA,$PUERTO_AGENTE"; (( ES_COORDINADOR == 1 )) && PUERTOS="$PUERTOS,$PUERTO_BALANCEADOR"
REGLA_UFW="ufw allow from $REMOTAS to any port $PUERTOS proto tcp"
if ! command -v ufw >/dev/null 2>&1; then
  ok "Sin ufw: si hay otro firewall, abrir los puertos $PUERTOS (TCP) para $REMOTAS"
else
  echo "   Firewall: se revisa ufw (puede pedir la clave de sudo)."
  ESTADO_UFW=$(con_sudo ufw status 2>/dev/null || echo "desconocido")
  if grep -q "Status: inactive" <<<"$ESTADO_UFW"; then
    ok "ufw esta inactivo: no hace falta abrir puertos"
  elif grep -q "Status: active" <<<"$ESTADO_UFW" && con_sudo $REGLA_UFW >/dev/null; then
    ok "ufw: puertos $PUERTOS abiertos solo para $REMOTAS"
  else
    aviso "No se pudo revisar o cambiar ufw. Si esta activo, a mano:  sudo $REGLA_UFW"
  fi
fi

UNIDAD="$BASE/descargas/alan-nodo.service"
cat > "$UNIDAD" <<EOF
[Unit]
Description=Nodo del cluster Alan (agente + llama-server)
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=$(id -un)
WorkingDirectory=$BASE
ExecStart=$(command -v node) agente.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
if (( SERVICIO == 1 )); then
  if con_sudo cp "$UNIDAD" /etc/systemd/system/alan-nodo.service && con_sudo systemctl daemon-reload \
     && con_sudo systemctl enable --now alan-nodo; then
    ok "Servicio alan-nodo instalado y encendido (arranca solo con el equipo)"
  else
    aviso "No se pudo instalar el servicio. A mano:"
    echo "      sudo cp $UNIDAD /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now alan-nodo"
  fi
fi

cat <<EOF

=====================================================================
 NODO LISTO: $NODO_ID  |  $GPU_NOMBRE  |  $IP
=====================================================================
 Iniciar:   cd $BASE && bash iniciar-nodo.sh         (Ctrl+C para apagar)
 Servicio:  bash scripts/instalar-nodo-linux.sh --servicio   (arranca solo con el equipo)
            journalctl -u alan-nodo -f                       (log del servicio)
 Probar:    bash scripts/probar-nodo.sh                      (en este equipo)
 Logs:      $BASE/logs
 Coordinador: ${COORDINADOR:-ninguno}
=====================================================================
EOF
