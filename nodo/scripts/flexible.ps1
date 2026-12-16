# =====================================================================
#  flexible.ps1 - Convierte este equipo en NODO FLEXIBLE del cluster Alan
#  (lo ejecuta INSTALAR-FLEXIBLE.bat con doble clic)
#
#  Un nodo flexible tiene los dos modelos (Alan rapido y Alan avanzado), carga
#  uno a la vez y el balanceador le pide cambiar segun lo que piden los usuarios.
#  Necesita una GPU de 15 GB o mas para el avanzado; con menos, queda como estaba.
#
#  Pasos:
#    1. Actualiza el proyecto (git pull).
#    2. Cierra el nodo si esta abierto (hace falta para medir la velocidad).
#    3. Ejecuta el instalador con --flexible: descarga el modelo que falte (en
#       partes, continua si se corta), lo verifica, mide los dos y guarda la
#       configuracion. Lo que ya estaba hecho no se repite.
#    4. Vuelve a abrir el nodo (iniciar-nodo.bat).
#  Se puede ejecutar las veces que haga falta.
#  Acepta las mismas opciones que INSTALAR.bat (por ejemplo --sin-tailscale).
# =====================================================================
param([Parameter(ValueFromRemainingArguments = $true)] [string[]] $Resto = @())

$ErrorActionPreference = 'Continue'
$Scripts = $PSScriptRoot                 # nodo\scripts
$Kit = Split-Path $Scripts -Parent       # nodo\
$Raiz = Split-Path $Kit -Parent          # raiz del repositorio

function Paso($t)  { Write-Host "`n== $t ==" -ForegroundColor Cyan }
function Ok($t)    { Write-Host "   [OK]    $t" -ForegroundColor Green }
function Aviso($t) { Write-Host "   [AVISO] $t" -ForegroundColor Yellow }
function Falla($t) { Write-Host "`n   [ERROR] $t`n" -ForegroundColor Red; exit 1 }

# ---------------------------------------------------------------------
Paso "1/4 Actualizar el proyecto (git pull)"
if ((Test-Path (Join-Path $Raiz '.git')) -and (Get-Command git -ErrorAction SilentlyContinue)) {
  git -C $Raiz pull --ff-only
  if ($LASTEXITCODE -eq 0) { Ok "Proyecto actualizado" }
  else { Aviso "git pull no pudo actualizar (cambios locales o sin conexion). Se sigue con la version que hay." }
} else {
  Aviso "Esta carpeta no es un repositorio de git: se sigue sin actualizar."
}

# ---------------------------------------------------------------------
Paso "2/4 Cerrar el nodo si esta abierto"
$cerrados = 0
$agentes = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'agente\.js' }
foreach ($p in $agentes) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; $cerrados++ }
$llama = Get-CimInstance Win32_Process -Filter "Name = 'llama-server.exe'" -ErrorAction SilentlyContinue
foreach ($p in $llama) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; $cerrados++ }
if ($cerrados -gt 0) { Start-Sleep -Seconds 3; Ok "Nodo cerrado (se vuelve a abrir al final)" }
else { Ok "No estaba abierto" }

# ---------------------------------------------------------------------
Paso "3/4 Instalador en modo flexible"
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Scripts 'instalar.ps1') --flexible @Resto
if ($LASTEXITCODE -ne 0) {
  Falla "El instalador no termino (ver arriba). Arreglar lo que dice y volver a ejecutar INSTALAR-FLEXIBLE.bat: continua donde quedo. El nodo queda cerrado: para usarlo como estaba, abrir iniciar-nodo.bat."
}

# ---------------------------------------------------------------------
Paso "4/4 Abrir el nodo"
Start-Process -FilePath (Join-Path $Kit 'iniciar-nodo.bat') -WorkingDirectory $Kit
Ok "Nodo abierto en otra ventana (dejarla abierta)."
$cfg = Join-Path $Kit 'config.json'
if ((Test-Path $cfg) -and ((Get-Content $cfg -Raw) -match 'modelosFlexibles')) {
  Write-Host "`n   LISTO: este equipo es un nodo FLEXIBLE. Atiende Alan rapido y carga Alan avanzado"
  Write-Host "   cuando alguien lo pide (unos 10 a 20 s la primera vez). En la pagina Nodos dice 'flexible'."
} else {
  Aviso "En esta GPU no entra el modelo avanzado: el nodo sigue con un solo modelo."
}
