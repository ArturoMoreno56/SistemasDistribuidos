#!/usr/bin/env bash
# =====================================================================
#  instalar-nodo.sh  -  Prepara este equipo como NODO del cluster Alan
#
#  Requisitos: Windows 10/11 + Git Bash, Node.js 18+, Tailscale conectado
#              (o --sin-tailscale: todos los equipos en la misma red local).
#  Si falta algo, usar INSTALAR.bat (doble clic): instala lo que falte y
#  despues ejecuta este script.
#
#  Uso (desde Git Bash, en la carpeta nodo/ del repositorio):
#       bash scripts/instalar-nodo.sh
#       bash scripts/instalar-nodo.sh --sin-benchmark     (salta la medicion de velocidad)
#       bash scripts/instalar-nodo.sh --modelo avanzado   (sirve otro modelo de cluster.json "modelos";
#                                                  sin la opcion, el que ya tenia, o el primero)
#       bash scripts/instalar-nodo.sh --flexible          (nodo flexible: descarga y mide todos los
#                                                  modelos que entran en su GPU; arranca con el
#                                                  primero, o el de --modelo, y el balanceador le
#                                                  pide cambiar segun la demanda. Se recuerda en
#                                                  las proximas instalaciones; --sin-flexible lo quita)
#       bash scripts/instalar-nodo.sh --sin-tailscale     (red local, sin Tailscale: la IP es la de la
#                                                  red local, o IP_NODO=...; se recuerda en las
#                                                  proximas instalaciones; --con-tailscale lo quita)
#       COORDINADOR=http://100.x.y.z:3000 bash scripts/instalar-nodo.sh   (otro coordinador)
#       IP_NODO=192.168.1.20 bash scripts/instalar-nodo.sh --sin-tailscale   (elegir la IP a mano)
#       BACKEND=vulkan bash scripts/instalar-nodo.sh      (forzar Vulkan, plan B)
#
#  Todo queda DENTRO del proyecto, en la carpeta nodo/:
#    ../cluster.json   COMPARTIDO (versionado): versiones fijas, modelo,
#                      contexto, puertos, coordinador.
#    agente.js, *.bat, scripts/   versionados, se ejecutan desde aca.
#    llama.cpp/ modelos/ descargas/ logs/ config.json
#                      PROPIO de este equipo: vacios en el repositorio
#                      (.gitignore), los llena este script.
#  Asi un "git pull" nunca pisa la configuracion de un equipo, ningun
#  equipo puede quedar con una version distinta a la del resto, y no se
#  crean carpetas fuera del proyecto.
#
#  Es idempotente: se puede ejecutar de nuevo sin romper nada; solo
#  descarga lo que falta.
# =====================================================================
set -euo pipefail

VRAM_MIN_MB=7000
NODE_MIN=18
MODELO_TAM_MIN=4000000000          # bytes; menos que esto = descarga incompleta

SIN_BENCH=0
MODELO_ID=""
FLEXIBLE=""   # 1 = --flexible, 0 = --sin-flexible, vacio = como estaba
MODO_RED=""   # local = --sin-tailscale, tailscale = --con-tailscale, vacio = como estaba
while (( $# )); do
  case "$1" in
    --sin-benchmark) SIN_BENCH=1 ;;
    --flexible) FLEXIBLE=1 ;;
    --sin-flexible) FLEXIBLE=0 ;;
    --sin-tailscale) MODO_RED=local ;;
    --con-tailscale) MODO_RED=tailscale ;;
    --modelo) MODELO_ID="${2:-}"; [[ -n "$MODELO_ID" ]] || { echo "Falta el id despues de --modelo"; exit 1; }; shift ;;
    *) echo "Opcion desconocida: $1"; exit 1 ;;
  esac
  shift
done

# Este script esta en nodo/scripts/; todo lo del nodo (config.json, llama.cpp/, modelos/...) va en nodo/.
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

paso()  { printf '\n== %s ==\n' "$*"; }
ok()    { printf '   [OK]    %s\n' "$*"; }
aviso() { printf '   [AVISO] %s\n' "$*"; }
falla() { printf '\n   [ERROR] %s\n\n' "$*" >&2; exit 1; }

# PowerShell con salida en UTF-8 y sin \r
pw() { powershell.exe -NoProfile -NonInteractive -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $1" | tr -d '\r'; }

# Descarga con curl. Un archivo grande (el modelo) se baja en PARTES partes a la vez: con una
# sola conexion Hugging Face puede ir a 0,4 MB/s (9 GB en horas); en 8 partes, unos minutos.
# Si se corta, se vuelve a ejecutar el script y cada parte sigue donde quedo.
PARTES=8
MINIMO_PARTES=${MINIMO_PARTES:-300000000}   # bytes: menos que esto, una sola conexion
descargar() { # url destino
  local url="$1" destino="$2" total i ini fin hecho fallas=0
  total=$(curl -sIL --max-time 30 "$url" 2>/dev/null | tr -d '\r' \
          | awk 'tolower($1)=="content-length:"{v=$2} END{print v+0}' || true)
  total=${total:-0}
  if (( total < MINIMO_PARTES )); then
    curl -fL --retry 5 --retry-delay 3 -C - --progress-bar -o "$destino.part" "$url"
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
        hecho=$(stat -c %s "$parte" 2>/dev/null || echo 0)
        if (( hecho == esperado )); then exit 0; fi
        if (( hecho > esperado )); then rm -f "$parte"; continue; fi
        curl -fsL --retry 3 --retry-delay 3 -r "$(( ini + hecho ))-$fin" "$url" >> "$parte" || sleep 3
      done
      hecho=$(stat -c %s "$parte" 2>/dev/null || echo 0)
      (( hecho == esperado ))
    ) &
    pids+=($!)
  done
  # Avance cada 3 s mientras bajan las partes
  while [[ -n "$(jobs -r)" ]]; do
    hecho=0
    for (( i = 0; i < PARTES; i++ )); do hecho=$(( hecho + $(stat -c %s "$destino.parte$i" 2>/dev/null || echo 0) )); done
    printf '\r   %3d %%  (%d de %d MiB)   ' $(( hecho * 100 / total )) $(( hecho / 1048576 )) $(( total / 1048576 ))
    sleep 3
  done
  for p in "${pids[@]}"; do wait "$p" || fallas=$(( fallas + 1 )); done
  printf '\r   100 %%                              \n'
  (( fallas == 0 )) || falla "La descarga no termino ($fallas partes incompletas). Volver a ejecutar el instalador: sigue donde quedo."
  : > "$destino.part"
  for (( i = 0; i < PARTES; i++ )); do cat "$destino.parte$i" >> "$destino.part"; done
  (( $(stat -c %s "$destino.part") == total )) || { rm -f "$destino.part"; falla "La descarga quedo con otro tamano. Volver a ejecutar el instalador."; }
  mv -f "$destino.part" "$destino"
  for (( i = 0; i < PARTES; i++ )); do rm -f "$destino.parte$i"; done
}

# Borra una carpeta reintentando: el antivirus de Windows puede tener tomados
# por unos segundos los .exe recien extraidos.
borrar_dir() { # carpeta
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    rm -rf "$1" 2>/dev/null
    [[ -e "$1" ]] || return 0
    sleep 2
  done
  return 1
}

extraer_zip() { # zip destino
  mkdir -p "$2"
  local zw dw
  zw=$(cygpath -w "$1"); dw=$(cygpath -w "$2")
  powershell.exe -NoProfile -NonInteractive -Command "Expand-Archive -LiteralPath '$zw' -DestinationPath '$dw' -Force" >/dev/null
}

# =====================================================================
paso "1/9 Sistema, herramientas y configuracion compartida"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) ok "Windows con Git Bash" ;;
  *) falla "Este script es para Windows con Git Bash (detectado: $(uname -s)). En Linux: bash scripts/instalar-nodo-linux.sh" ;;
esac
for c in curl cygpath powershell.exe sha256sum; do
  command -v "$c" >/dev/null 2>&1 || falla "Falta la herramienta '$c'. Reinstala Git for Windows."
done
ok "curl, cygpath, powershell, sha256sum"

command -v node >/dev/null 2>&1 || falla "Node.js no esta instalado.
           Usa INSTALAR.bat, o instalalo con:  winget install OpenJS.NodeJS.LTS
           Despues cerra y volve a abrir Git Bash."
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
(( NODE_MAJOR >= NODE_MIN )) || falla "Node.js $(node -v) es muy viejo; se necesita $NODE_MIN o superior (winget upgrade OpenJS.NodeJS.LTS)."
ok "Node.js $(node -v)"

CLUSTER=""
for c in "$KIT_DIR/../cluster.json"; do
  if [[ -f "$c" ]]; then CLUSTER="$(cd "$(dirname "$c")" && pwd)/cluster.json"; break; fi
done
[[ -n "$CLUSTER" ]] || falla "No se encontro cluster.json. Tiene que estar en la carpeta del repositorio, junto a nodo/.
           Descarga el repositorio completo (git clone o git pull), no solo la carpeta nodo/."
VALORES=$(node -e '
  const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const claves = ["coordinador", "llamaTag", "modeloRepo", "modeloArchivo", "modeloSha256",
                  "contextoPorConsulta", "puertoLlama", "puertoAgente", "puertoBalanceador"];
  for (const k of claves) {
    if (!(k in c)) { console.error("   Falta \"" + k + "\" en cluster.json"); process.exit(1); }
    console.log(String(c[k]));
  }' "$(cygpath -m "$CLUSTER")") || falla "cluster.json no es valido (revisa comas y comillas)."
mapfile -t V <<<"$VALORES"
COORDINADOR="${COORDINADOR-${V[0]}}"     # la variable de entorno tiene prioridad
COORDINADOR="${COORDINADOR%/}"
LLAMA_TAG="${V[1]}"
MODELO_REPO="${V[2]}"
MODELO_ARCHIVO="${V[3]}"
MODELO_SHA256="${V[4]}"
CONTEXTO_POR_CONSULTA="${V[5]}"
PUERTO_LLAMA="${V[6]}"
PUERTO_AGENTE="${V[7]}"
PUERTO_BALANCEADOR="${V[8]}"
# Nodo flexible: sin --flexible ni --sin-flexible, queda como estaba en config.json.
if [[ -z "$FLEXIBLE" ]]; then
  FLEXIBLE=$(node -e 'try{const c=require(process.argv[1]);console.log(Array.isArray(c.modelosFlexibles)&&c.modelosFlexibles.length>1?1:0)}catch{console.log(0)}' "$(cygpath -m "$KIT_DIR/config.json")")
fi
# Modelo que sirve este nodo (uno a la vez). Sin --modelo: el que ya tenia config.json, o el primero;
# un nodo flexible arranca con el primero de la lista (el de siempre).
VRAM_MODELO_MB=0
PARALELO_MAX=4
MODELO_NOMBRE_LINDO="$MODELO_ARCHIVO"
ELEGIDO=$(node -e '
  const fs = require("fs");
  const [rutaCluster, rutaConfig, pedido, flexible] = process.argv.slice(1);
  const c = JSON.parse(fs.readFileSync(rutaCluster, "utf8"));
  const lista = Array.isArray(c.modelos) && c.modelos.length ? c.modelos : null;
  if (!lista) process.exit(0); // cluster.json viejo: un solo modelo
  let previo = ""; try { previo = JSON.parse(fs.readFileSync(rutaConfig, "utf8")).modeloNombre || ""; } catch {}
  if (flexible === "1") previo = "";
  const m = pedido ? lista.find((x) => x.id === pedido) : (lista.find((x) => x.archivo === previo) || lista[0]);
  if (!m) { console.error("   Modelo \"" + pedido + "\" desconocido. Opciones: " + lista.map((x) => x.id).join(", ")); process.exit(1); }
  console.log([m.id, m.repo, m.archivo, m.sha256, m.tamanoMinimo || 0, m.vramMinimaMB || 0, m.paraleloMaximo || 4, m.nombre || m.id].join("\n"));
' "$(cygpath -m "$CLUSTER")" "$(cygpath -m "$KIT_DIR/config.json")" "$MODELO_ID" "$FLEXIBLE") || falla "No se pudo elegir el modelo (ver arriba)."
if [[ -n "$ELEGIDO" ]]; then
  mapfile -t M <<<"$ELEGIDO"
  MODELO_ID="${M[0]}"; MODELO_REPO="${M[1]}"; MODELO_ARCHIVO="${M[2]}"; MODELO_SHA256="${M[3]}"
  (( M[4] > 0 )) && MODELO_TAM_MIN=${M[4]}
  VRAM_MODELO_MB=${M[5]}; PARALELO_MAX=${M[6]}; MODELO_NOMBRE_LINDO="${M[7]} ($MODELO_ARCHIVO)"
fi
ok "cluster.json: llama.cpp $LLAMA_TAG, $MODELO_NOMBRE_LINDO, contexto $CONTEXTO_POR_CONSULTA"

# =====================================================================
# Red: Tailscale (lo normal) o red local (--sin-tailscale, todos los equipos en la misma LAN).
# Sin opcion, la de la instalacion anterior (config.json "red").
if [[ -z "$MODO_RED" ]]; then
  MODO_RED=$(node -e 'try{const c=require(process.argv[1]);console.log(c.red==="local"?"local":"tailscale")}catch{console.log("tailscale")}' "$(cygpath -m "$KIT_DIR/config.json")")
fi
ES_COORDINADOR=0
if [[ "$MODO_RED" == "local" ]]; then
  paso "2/9 Red local (sin Tailscale)"
  # IP del nodo: IP_NODO, o la IPv4 de la interfaz conectada que tiene puerta de enlace.
  if [[ -n "${IP_NODO:-}" ]]; then IP_TS="$IP_NODO"
  else
    IP_TS=$(pw "Get-NetIPConfiguration | Where-Object { \$_.IPv4DefaultGateway -and \$_.NetAdapter.Status -eq 'Up' } | ForEach-Object { \$_.IPv4Address.IPAddress } | Select-Object -First 1" || true)
  fi
  [[ "$IP_TS" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || falla "No se encontro la IP de la red local. Indicala a mano:
           IP_NODO=192.168.x.y bash scripts/instalar-nodo.sh --sin-tailscale"
  ok "IP de la red local: $IP_TS (si no es la correcta, volver a instalar con IP_NODO=...)"
  NODO_ID=$(hostname | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n-' '-')
  if [[ -z "$COORDINADOR" ]]; then
    aviso "Sin coordinador configurado: el nodo funcionara solo."
  else
    HOST_COORD=$(node -e 'try{console.log(new URL(process.argv[1]).hostname.toLowerCase())}catch{}' "$COORDINADOR")
    if [[ "$HOST_COORD" == "$IP_TS" || "$HOST_COORD" == "localhost" || "$HOST_COORD" == "127.0.0.1" || "$HOST_COORD" == "$NODO_ID" ]]; then
      ES_COORDINADOR=1; ok "Este equipo es el coordinador del cluster ($COORDINADOR)"
    elif curl -s -o /dev/null --max-time 4 "$COORDINADOR/"; then
      ok "Coordinador $COORDINADOR: responde"
    else
      aviso "El coordinador $COORDINADOR no responde ahora. El nodo se conecta solo cuando se encienda.
           Si esa no es su direccion en esta red, cambiar \"coordinador\" en cluster.json
           (o instalar con COORDINADOR=http://<ip-del-balanceador>:3000)."
    fi
  fi
else
  paso "2/9 Tailscale y red del grupo"
  TS=""
  if command -v tailscale >/dev/null 2>&1; then TS="tailscale"
  elif [[ -x "/c/Program Files/Tailscale/tailscale.exe" ]]; then TS="/c/Program Files/Tailscale/tailscale.exe"
  fi
  [[ -n "$TS" ]] || falla "Tailscale no esta instalado. Usa INSTALAR.bat o descargalo de tailscale.com/download."
  IP_TS=$("$TS" ip -4 2>/dev/null | tr -d '\r' | head -n1 || true)
  [[ "$IP_TS" == 100.* ]] || falla "Tailscale esta instalado pero no conectado. Abrilo e inicia sesion con la cuenta invitada al grupo."
  ok "IP de Tailscale: $IP_TS"

  # Linea 1: id del nodo = nombre del equipo en Tailscale (unico dentro de la red;
  #          si dos PCs se llaman igual, Tailscale le agrega "-1" a una).
  # Linea 2: donde esta el coordinador respecto de este equipo.
  mapfile -t RED < <("$TS" status --json 2>/dev/null | tr -d '\r' | node -e '
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      let j = {}; try { j = JSON.parse(s); } catch {}
      const yo = j.Self || {};
      const id = ((yo.DNSName || "").split(".")[0] || yo.HostName || "").toLowerCase().replace(/[^a-z0-9-]/g, "-");
      console.log(id);
      let host = ""; try { host = new URL(process.argv[1]).hostname.toLowerCase(); } catch {}
      if (!host) { console.log("sin"); return; }
      const nombres = p => [p.HostName || "", (p.DNSName || "").replace(/\.$/, ""), (p.DNSName || "").split(".")[0]]
        .map(x => x.toLowerCase());
      const es = p => (p.TailscaleIPs || []).includes(host) || nombres(p).includes(host);
      if (es(yo)) { console.log("propio"); return; }
      const par = Object.values(j.Peer || {}).find(es);
      console.log(!par ? "ausente" : par.Online ? "conectado" : "apagado");
    });' "$COORDINADOR")
  NODO_ID="${RED[0]:-}"
  [[ -n "$NODO_ID" ]] || NODO_ID=$(hostname | tr '[:upper:]' '[:lower:]')
  case "${RED[1]:-ausente}" in
    sin)       aviso "Sin coordinador configurado: el nodo funcionara solo." ;;
    propio)    ES_COORDINADOR=1; ok "Este equipo es el coordinador del cluster ($COORDINADOR)" ;;
    conectado) ok "Coordinador $COORDINADOR: en la misma red y encendido" ;;
    apagado)   aviso "El coordinador $COORDINADOR esta en la red pero apagado ahora. El nodo se conecta solo cuando se encienda." ;;
    *) falla "El coordinador $COORDINADOR no aparece en tu red Tailscale.
             Este equipo esta en otra red (tailnet). Acepta la invitacion del grupo,
             cerra sesion en Tailscale (tailscale logout) y entra con esa cuenta.
             Si el coordinador cambio de direccion, actualiza cluster.json (git pull)." ;;
  esac
fi
ok "Id del nodo: $NODO_ID"

# =====================================================================
paso "3/9 Carpetas y antivirus"
BASE="$KIT_DIR"
BASE_W="$(cygpath -w "$BASE")"
if [[ "$BASE" == *OneDrive* ]]; then
  # OneDrive intentaria subir 4,7 GB y puede dejar el modelo "solo en la nube".
  falla "El proyecto esta dentro de OneDrive ($BASE_W).
           Move la carpeta del proyecto fuera de OneDrive (por ejemplo a C:\\SistemaDistribuido)
           y volve a ejecutar el instalador desde ahi."
fi
MODELOS_DIR="$BASE/modelos"
mkdir -p "$BASE/descargas" "$BASE/logs" "$MODELOS_DIR" "$BASE/llama.cpp"
ok "Todo el nodo queda dentro del proyecto: $BASE_W"

# Antivirus de terceros (Norton, Avast, Kaspersky...) suelen bloquear o poner en
# cuarentena llama-server.exe por ser un programa nuevo que abre puertos.
AV=$(pw "Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntivirusProduct -ErrorAction SilentlyContinue | Where-Object { \$_.displayName -notmatch 'Defender' } | ForEach-Object { \$_.displayName }" || true)
if [[ -n "$AV" ]]; then
  aviso "Antivirus detectado: $(paste -sd, <<<"$AV")"
  aviso "Agrega una EXCLUSION para la carpeta del proyecto, o va a bloquear o borrar llama-server.exe:"
  echo "      $(cygpath -w "$BASE/..")"
fi

# =====================================================================
paso "4/9 GPU"
GPUS=$(pw 'Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }')
sed 's/^/   - /' <<<"$GPUS"
if [[ -n "${BACKEND:-}" ]]; then
  aviso "Backend forzado por variable de entorno: $BACKEND"
elif grep -qi 'nvidia' <<<"$GPUS"; then BACKEND="cuda"
elif grep -qiE 'amd|radeon' <<<"$GPUS"; then BACKEND="vulkan"
else
  # Intel Arc u otra: Vulkan funciona con cualquier GPU que tenga driver actualizado.
  BACKEND="vulkan"
  aviso "GPU no NVIDIA ni AMD: se usa Vulkan."
fi
ok "Backend: $BACKEND"

# =====================================================================
paso "5/9 llama.cpp $LLAMA_TAG"
LLAMA_DIR="$BASE/llama.cpp"
MARCA="$LLAMA_TAG-$BACKEND"
if [[ -f "$LLAMA_DIR/llama-server.exe" && "$(cat "$LLAMA_DIR/.version" 2>/dev/null)" == "$MARCA" ]]; then
  ok "Ya instalado ($MARCA)"
else
  INFO=$(curl -fsSL "https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/$LLAMA_TAG") \
    || falla "No se pudo consultar GitHub. Revisa la conexion a internet."
  # Elige los zip correctos del release (Vulkan, o CUDA + sus librerias cudart)
  # Las RTX 50xx (Blackwell) necesitan CUDA 12.8 o superior: se elige la version mas nueva.
  # El resto prefiere CUDA 12.x, que funciona con drivers mas viejos.
  if grep -qiE 'RTX 50[0-9]{2}' <<<"$GPUS"; then CUDA_PREF="nueva"; else CUDA_PREF="12"; fi
  mapfile -t URLS < <(node -e '
    const backend = process.argv[1], pref = process.argv[2]; let s = "";
    process.stdin.on("data", d => s += d).on("end", () => {
      const urls = (JSON.parse(s).assets || []).map(a => a.browser_download_url);
      if (backend === "vulkan") {
        const u = urls.find(u => /bin-win-vulkan-x64\.zip$/.test(u));
        if (!u) process.exit(2);
        console.log(u); return;
      }
      const ver = u => (u.match(/cuda-([\d.]+)-x64\.zip$/) || [])[1] || "";
      // Ojo: "cudart-llama-bin-win-cuda-X-x64.zip" tambien termina igual; se excluye.
      const principales = urls.filter(u => /bin-win-cuda-[\d.]+-x64\.zip$/.test(u) && !/\/cudart-/.test(u))
        .sort((a, b) => {
          const desc = ver(b).localeCompare(ver(a), undefined, { numeric: true });
          if (pref === "nueva") return desc;
          return (ver(a).startsWith("12.") ? 0 : 1) - (ver(b).startsWith("12.") ? 0 : 1) || desc;
        });
      for (const p of principales) {
        const rt = urls.find(u => /\/cudart-/.test(u) && u.endsWith("cuda-" + ver(p) + "-x64.zip"));
        if (rt) { console.log(p); console.log(rt); return; }
      }
      process.exit(2);
    });' "$BACKEND" "$CUDA_PREF" <<<"$INFO") || falla "No se encontraron los archivos de $BACKEND en el release $LLAMA_TAG."
  (( ${#URLS[@]} > 0 )) || falla "No se encontraron los archivos de $BACKEND en el release $LLAMA_TAG."

  TMP="$BASE/descargas/extraido"
  borrar_dir "$TMP" || falla "No se pudo borrar $(cygpath -w "$TMP"). Cerra lo que lo este usando y reintenta."
  for u in "${URLS[@]}"; do
    z="$BASE/descargas/$(basename "$u")"
    if [[ -s "$z" ]]; then ok "Ya descargado: $(basename "$u")"
    else echo "   Descargando $(basename "$u")..."; descargar "$u" "$z"; fi
    extraer_zip "$z" "$TMP"
  done
  EXE=$(find "$TMP" -name 'llama-server.exe' -print -quit)
  [[ -n "$EXE" ]] || falla "El zip descargado no contiene llama-server.exe."
  if [[ -d "$LLAMA_DIR" ]]; then
    borrar_dir "$LLAMA_DIR" || falla "No se pudo reemplazar $LLAMA_DIR. Cerra llama-server y el agente, y reintenta."
  fi
  mkdir -p "$LLAMA_DIR"
  cp -r "$(dirname "$EXE")"/. "$LLAMA_DIR"/
  # Las DLL de cudart pueden venir en otra carpeta del zip
  find "$TMP" -iname 'cudart*.dll' -o -iname 'cublas*.dll' | while read -r dll; do cp -n "$dll" "$LLAMA_DIR"/ 2>/dev/null || true; done
  echo "$MARCA" > "$LLAMA_DIR/.version"
  touch "$LLAMA_DIR/.gitkeep"
  borrar_dir "$TMP" || aviso "No se pudo borrar $(cygpath -w "$TMP"); se puede borrar a mano."
  sleep 2
  [[ -f "$LLAMA_DIR/llama-server.exe" ]] || falla "llama-server.exe desaparecio despues de copiarlo: lo borro el antivirus.
           Restauralo desde la cuarentena, agrega la exclusion para la carpeta del proyecto y volve a ejecutar."
  ok "Instalado en $(cygpath -w "$LLAMA_DIR")"
fi

# =====================================================================
paso "6/9 Dispositivo de GPU"
DISP=$("$LLAMA_DIR/llama-server.exe" --list-devices 2>&1 | tr -d '\r' || true)
sed 's/^/   | /' <<<"$DISP"
# Lineas tipo: "  Vulkan0: AMD Radeon RX 5700 XT (8176 MiB, 7382 MiB free)"
# Si hay varias (ej. GPU integrada), se elige la de mas memoria.
LINEA=$(sed -nE 's/^[[:space:]]*([A-Za-z]+[0-9]+): .*\(([0-9]+) MiB.*/\2 \1/p' <<<"$DISP" | sort -rn | head -n1)
[[ -n "$LINEA" ]] || falla "llama-server no detecta ninguna GPU.
           NVIDIA: actualiza el driver. AMD: actualiza el driver Adrenalin.
           Plan B (cualquier marca):  BACKEND=vulkan bash instalar-nodo.sh
           Si sigue fallando, pasa la salida de arriba al grupo."
VRAM_MB=${LINEA%% *}
DISPOSITIVO=${LINEA##* }
GPU_NOMBRE=$(grep -E "^[[:space:]]*${DISPOSITIVO}:" <<<"$DISP" | head -n1 | sed -E 's/^[[:space:]]*[A-Za-z]+[0-9]+: (.*) \([0-9]+ MiB.*/\1/')
(( VRAM_MB >= VRAM_MIN_MB )) || falla "$GPU_NOMBRE tiene $VRAM_MB MiB; se necesitan al menos $VRAM_MIN_MB."
(( VRAM_MB >= VRAM_MODELO_MB )) || falla "$GPU_NOMBRE tiene $VRAM_MB MiB y $MODELO_NOMBRE_LINDO necesita $VRAM_MODELO_MB.
           Instala este nodo con el modelo de siempre (sin --modelo, o --modelo rapido)."
if (( VRAM_MB >= 11000 )); then PARALELO=4; else PARALELO=2; fi
(( PARALELO > PARALELO_MAX )) && PARALELO=$PARALELO_MAX
ok "$DISPOSITIVO = $GPU_NOMBRE ($VRAM_MB MiB) -> $PARALELO consultas en paralelo de $CONTEXTO_POR_CONSULTA tokens"

# =====================================================================
tam() { stat -c %s "$1" 2>/dev/null || echo 0; }
# Descarga (si falta) y verifica el modelo de MODELO_REPO/MODELO_ARCHIVO/MODELO_SHA256. Deja MODELO.
preparar_modelo() {
MODELO="$MODELOS_DIR/$MODELO_ARCHIVO"
if (( $(tam "$MODELO") < MODELO_TAM_MIN )); then
  # Reusar el que ya bajo llama-server -hf, si existe
  CACHE=$(find "$(cygpath -u "${LOCALAPPDATA:-$USERPROFILE/AppData/Local}")/llama.cpp" -iname "*${MODELO_ARCHIVO}" 2>/dev/null | head -n1 || true)
  if [[ -n "$CACHE" ]] && (( $(tam "$CACHE") >= MODELO_TAM_MIN )); then
    echo "   Copiando el modelo ya descargado de $CACHE"
    cp "$CACHE" "$MODELO"
  else
    echo "   Descargando el modelo (~$(( MODELO_TAM_MIN / 1000000000 + 1 )) GB). Si se corta, volve a ejecutar el script: continua donde quedo."
    descargar "https://huggingface.co/$MODELO_REPO/resolve/main/$MODELO_ARCHIVO" "$MODELO"
  fi
fi
# El hash esperado viene de cluster.json: todos los nodos se verifican contra el mismo.
ESPERADO="$MODELO_SHA256"
if [[ -z "$ESPERADO" ]]; then
  ESPERADO=$(curl -fsSL "https://huggingface.co/api/models/$MODELO_REPO/tree/main" 2>/dev/null | node -e '
    let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
      try { const f = JSON.parse(s).find(x => x.path === process.argv[1]); console.log(f && f.lfs ? f.lfs.oid : ""); }
      catch { console.log(""); } });' "$MODELO_ARCHIVO" || true)
fi
if [[ -z "$ESPERADO" ]]; then
  aviso "No se pudo obtener el hash del modelo; se omite la verificacion."
elif [[ "$(tr -d '\r\n' < "$MODELO.verificado" 2>/dev/null)" == "$ESPERADO" ]]; then
  ok "Integridad ya verificada"
else
  echo "   Verificando integridad (sha256, tarda un poco)..."
  REAL=$(sha256sum "$MODELO" | cut -d' ' -f1)
  if [[ "$REAL" != "$ESPERADO" ]]; then
    rm -f "$MODELO" "$MODELO.verificado"
    falla "El modelo descargado esta corrupto o no es el del grupo, y se borro. Ejecuta el script de nuevo."
  fi
  echo "$ESPERADO" > "$MODELO.verificado"
  ok "Integridad verificada (sha256 igual al de cluster.json)"
fi
ok "Modelo listo ($(( $(tam "$MODELO") / 1048576 )) MiB)"
}

# Mide los tokens por segundo de MODELO. Deja TPS (si no se puede medir, el valor anterior: $1).
medir_modelo() {
TPS="${1:-0}"
if (( SIN_BENCH == 1 )); then
  aviso "Omitido (--sin-benchmark)"
elif curl -s --max-time 2 "http://127.0.0.1:$PUERTO_LLAMA/health" >/dev/null 2>&1; then
  aviso "Hay un llama-server corriendo en el puerto $PUERTO_LLAMA; cerralo para medir. Se mantiene el valor anterior ($TPS t/s)."
else
  echo "   Midiendo tokens por segundo (alrededor de un minuto)..."
  MW=$(cygpath -w "$MODELO")
  BENCH=$("$LLAMA_DIR/llama-bench.exe" -m "$MW" -ngl 99 -dev "$DISPOSITIVO" -p 0 -n 64 -r 2 -o json 2>/dev/null | tr -d '\r' \
       || "$LLAMA_DIR/llama-bench.exe" -m "$MW" -ngl 99 -p 0 -n 64 -r 2 -o json 2>/dev/null | tr -d '\r' || true)
  NUEVO=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const r=JSON.parse(s);const t=r.find(x=>x.n_gen>0);console.log(Math.round(t.avg_ts*10)/10)}catch{console.log(0)}})' <<<"$BENCH")
  if [[ "$NUEVO" != "0" ]]; then TPS="$NUEVO"; ok "$TPS tokens/s"; else aviso "No se pudo medir; se puede repetir mas tarde."; fi
fi
}

# Velocidad medida antes para un archivo de modelo (config.json), para no perderla si no se mide.
tps_previo() {
  node -e 'try{const c=require(process.argv[1]);const a=process.argv[2];
    const f=(c.modelosFlexibles||[]).find(m=>m.modeloNombre===a);
    console.log(f&&f.tokensPorSegundo?f.tokensPorSegundo:(c.modeloNombre===a&&c.tokensPorSegundo)||0)}catch{console.log(0)}' \
    "$(cygpath -m "$BASE/config.json")" "$1"
}

paso "7/9 Modelo $MODELO_ARCHIVO"
preparar_modelo
paso "8/9 Velocidad del nodo (benchmark)"
medir_modelo "$(tps_previo "$MODELO_ARCHIVO")"

# Nodo flexible: los demas modelos de cluster.json que entran en esta GPU, cada uno descargado,
# verificado y medido. Van a config.json en "modelosFlexibles" (el de siempre primero).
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
    }' "$(cygpath -m "$CLUSTER")" "$BASE_ARCHIVO" "$VRAM_MB")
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
  # Lo que sigue (config.json) usa el modelo de siempre
  MODELO_ARCHIVO="$BASE_ARCHIVO"; PARALELO="$BASE_PARALELO"; TPS="$BASE_TPS"
  if (( ${#ENTRADAS[@]} > 1 )); then
    FLEXIBLES=$(printf '%s\n' "${ENTRADAS[@]}" | node -e '
      let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(s.trim().split("\n").map(l=>{
        const [modelo, modeloNombre, paralelo, tps] = l.split("|");
        return { modelo, modeloNombre, paralelo: +paralelo, tokensPorSegundo: +tps };
      }))));')
    ok "Nodo flexible: $(( ${#ENTRADAS[@]} )) modelos (arranca con $BASE_ARCHIVO)"
  else
    aviso "En esta GPU ($VRAM_MB MiB) no entra otro modelo de cluster.json: el nodo queda con uno solo."
  fi
fi

# =====================================================================
paso "9/9 Configuracion y firewall"
# config.json: se regenera entero en cada instalacion. El coordinador sale de
# cluster.json (o de la variable COORDINADOR); "argumentosExtra" se conserva.
# Las rutas son relativas a nodo/: si se mueve la carpeta del proyecto, sigue andando.
node -e '
  const fs = require("fs"); const [ruta, json] = process.argv.slice(1);
  const nuevo = JSON.parse(json);
  let viejo = {}; try { viejo = JSON.parse(fs.readFileSync(ruta, "utf8")); } catch {}
  if (Array.isArray(viejo.argumentosExtra)) nuevo.argumentosExtra = viejo.argumentosExtra;
  const flexibles = JSON.parse(process.argv[3]);
  if (flexibles.length > 1) nuevo.modelosFlexibles = flexibles;
  fs.writeFileSync(ruta, JSON.stringify(nuevo, null, 2) + "\n");
' "$(cygpath -m "$BASE/config.json")" "$(node -e 'console.log(JSON.stringify({
    id: process.argv[1], gpu: process.argv[2], backend: process.argv[3], vramMB: +process.argv[4],
    dispositivo: process.argv[5], ip: process.argv[6], red: process.argv[17],
    llamaTag: process.argv[7], llamaServer: process.argv[8],
    modelo: process.argv[9], modeloNombre: process.argv[10],
    contextoPorConsulta: +process.argv[11], paralelo: +process.argv[12],
    tokensPorSegundo: +process.argv[13], puertoLlama: +process.argv[14], puertoAgente: +process.argv[15],
    coordinador: process.argv[16]
  }))' "$NODO_ID" "$GPU_NOMBRE" "$BACKEND" "$VRAM_MB" "$DISPOSITIVO" "$IP_TS" \
       "$LLAMA_TAG" "llama.cpp/llama-server.exe" "modelos/$MODELO_ARCHIVO" "$MODELO_ARCHIVO" \
       "$CONTEXTO_POR_CONSULTA" "$PARALELO" "${TPS:-0}" "$PUERTO_LLAMA" "$PUERTO_AGENTE" "$COORDINADOR" "$MODO_RED")" "$FLEXIBLES"
ok "config.json generado"

# Firewall: puertos del nodo en todos los equipos; el del balanceador solo en el coordinador.
existe_regla() { [[ -n "$(pw "Get-NetFirewallRule -DisplayName '$1' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Name")" ]]; }
# Solo desde la red del cluster: Tailscale (100.64.0.0/10) o, con --sin-tailscale, la subred local.
if [[ "$MODO_RED" == "local" ]]; then REMOTAS="LocalSubnet"; NOMBRE_RED="red local"; else REMOTAS="100.64.0.0/10"; NOMBRE_RED="Tailscale"; fi
comando_regla() { echo "New-NetFirewallRule -DisplayName '$1' -Direction Inbound -Protocol TCP -LocalPort $2 -RemoteAddress $REMOTAS -Action Allow -Profile Any | Out-Null"; }
REGLAS=()   # "nombre|puertos"
REGLA_NODO="Nodo LLM ($NOMBRE_RED)"
REGLA_BAL="Balanceador Alan ($NOMBRE_RED)"
if existe_regla "$REGLA_NODO"; then ok "Regla de firewall '$REGLA_NODO' ya existe"
else REGLAS+=("$REGLA_NODO|$PUERTO_LLAMA,$PUERTO_AGENTE"); fi
if (( ES_COORDINADOR == 1 )); then
  if existe_regla "$REGLA_BAL"; then ok "Regla de firewall '$REGLA_BAL' ya existe"
  else REGLAS+=("$REGLA_BAL|$PUERTO_BALANCEADOR"); fi
fi
if (( ${#REGLAS[@]} > 0 )); then
  FW_PS1="$BASE/descargas/firewall.ps1"
  : > "$FW_PS1"
  for r in "${REGLAS[@]}"; do comando_regla "${r%%|*}" "${r##*|}" >> "$FW_PS1"; done
  echo "   Windows va a pedir permiso de administrador para abrir puertos (solo para la $NOMBRE_RED)."
  pw "Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -File \"$(cygpath -w "$FW_PS1")\"'" >/dev/null 2>&1 || true
  for r in "${REGLAS[@]}"; do
    if existe_regla "${r%%|*}"; then ok "Regla de firewall creada: ${r%%|*} (puertos ${r##*|})"
    else
      aviso "No se creo la regla '${r%%|*}'. En PowerShell como administrador ejecuta:"
      echo "      $(comando_regla "${r%%|*}" "${r##*|}")"
    fi
  done
fi

# =====================================================================
cat <<EOF

=====================================================================
 NODO LISTO: $NODO_ID  |  $GPU_NOMBRE  |  $IP_TS
=====================================================================
 Iniciar:   doble clic en  $BASE_W\\iniciar-nodo.bat
 Probar:    bash scripts/probar-nodo.sh                    (en este equipo)
            bash scripts/probar-nodo.sh $IP_TS          (desde otro nodo)
            bash scripts/probar-nodo.sh --todos            (equipos de la red Tailscale)
 Logs:      $BASE_W\\logs
 Coordinador: ${COORDINADOR:-ninguno}
=====================================================================
EOF
