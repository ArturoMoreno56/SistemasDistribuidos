# =====================================================================
#  instalar.ps1 - Prepara CUALQUIER PC con Windows como nodo del cluster Alan
#
#  1. Instala lo que falte con winget: Git (trae Git Bash), Node.js LTS, Tailscale.
#  2. Conecta Tailscale (abre el navegador para iniciar sesion si hace falta).
#  3. Revisa el driver de la GPU.
#  4. Ejecuta instalar-nodo.sh con Git Bash (llama.cpp, modelo, config, firewall).
#
#  Uso: doble clic en nodo\INSTALAR.bat
#       o:  powershell -ExecutionPolicy Bypass -File scripts\instalar.ps1 [--sin-benchmark]
#  Con --sin-tailscale (red local, ver README.md) no instala ni pide Tailscale.
#  Se puede ejecutar las veces que haga falta: solo hace lo que falta.
# =====================================================================
param([Parameter(ValueFromRemainingArguments = $true)] [string[]] $Resto = @())

# 'Continue' a proposito: con 'Stop', PowerShell 5.1 corta el script cuando un
# programa externo escribe en stderr aunque haya funcionado.
$ErrorActionPreference = 'Continue'
$Scripts = $PSScriptRoot                 # nodo\scripts
$Kit = Split-Path $Scripts -Parent       # nodo\

# Red local sin Tailscale: con --sin-tailscale, o si la instalacion anterior fue asi
# (config.json "red": "local") y no se pidio --con-tailscale.
$SinTailscale = $Resto -contains '--sin-tailscale'
if (-not $SinTailscale -and -not ($Resto -contains '--con-tailscale')) {
  $cfgPrevio = Join-Path $Kit 'config.json'
  if ((Test-Path $cfgPrevio) -and ((Get-Content $cfgPrevio -Raw) -match '"red":\s*"local"')) { $SinTailscale = $true }
}

function Paso($t)  { Write-Host "`n== $t ==" -ForegroundColor Cyan }
function Ok($t)    { Write-Host "   [OK]    $t" -ForegroundColor Green }
function Aviso($t) { Write-Host "   [AVISO] $t" -ForegroundColor Yellow }
function Falla($t) { Write-Host "`n   [ERROR] $t`n" -ForegroundColor Red; exit 1 }

function Refrescar-Path {
  # Lo recien instalado queda disponible sin cerrar la ventana.
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
              [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Instalar-Winget($nombre, $id) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Falla "Falta $nombre y este Windows no tiene winget. Instala 'App Installer' desde Microsoft Store, o $nombre a mano."
  }
  Write-Host "   Instalando $nombre (puede pedir permiso de administrador)..."
  winget install --id $id -e --silent --accept-source-agreements --accept-package-agreements | Out-Host
  Refrescar-Path
}

function Buscar-Bash {
  # OJO: C:\Windows\System32\bash.exe es WSL, no Git Bash. No usar.
  $candidatos = @(
    "$env:ProgramFiles\Git\bin\bash.exe",
    "${env:ProgramFiles(x86)}\Git\bin\bash.exe",
    "$env:LOCALAPPDATA\Programs\Git\bin\bash.exe"
  )
  $git = Get-Command git -ErrorAction SilentlyContinue
  if ($git) { $candidatos += Join-Path (Split-Path (Split-Path $git.Source)) 'bin\bash.exe' }
  $candidatos | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}

function Buscar-Tailscale {
  $c = Get-Command tailscale -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  $p = "$env:ProgramFiles\Tailscale\tailscale.exe"
  if (Test-Path $p) { return $p }
  $null
}

function Version-Node {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return 0 }
  [int]((node -p "process.versions.node.split('.')[0]") 2>$null)
}

Write-Host "Instalador del nodo - cluster Alan" -ForegroundColor White
Write-Host "Equipo: $env:COMPUTERNAME    Carpeta del kit: $Kit"

if (-not (Test-Path (Join-Path $Scripts 'instalar-nodo.sh'))) { Falla "No se encontro instalar-nodo.sh junto a este script." }
if (-not (Test-Path (Join-Path $Kit '..\cluster.json'))) {
  Falla "No se encontro cluster.json. Descarga el repositorio completo, no solo la carpeta nodo."
}

# ---------------------------------------------------------------------
Paso "1/4 Programas necesarios"
$bash = Buscar-Bash
if (-not $bash) { Instalar-Winget 'Git for Windows' 'Git.Git'; $bash = Buscar-Bash }
if (-not $bash) { Falla "No se pudo instalar Git. Instalalo a mano: winget install Git.Git" }
Ok "Git Bash: $bash"

$vn = Version-Node
if ($vn -eq 0) { Instalar-Winget 'Node.js LTS' 'OpenJS.NodeJS.LTS'; $vn = Version-Node }
elseif ($vn -lt 18) {
  Write-Host "   Node.js $vn es muy viejo, se actualiza..."
  winget upgrade --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements --accept-package-agreements | Out-Host
  Refrescar-Path; $vn = Version-Node
}
if ($vn -lt 18) { Falla "No se pudo instalar Node.js 18 o superior. Instalalo a mano: winget install OpenJS.NodeJS.LTS" }
Ok "Node.js $(node -v)"

if ($SinTailscale) {
  Ok "Red local (--sin-tailscale): no hace falta Tailscale"
} else {
  $ts = Buscar-Tailscale
  if (-not $ts) { Instalar-Winget 'Tailscale' 'Tailscale.Tailscale'; $ts = Buscar-Tailscale }
  if (-not $ts) { Falla "No se pudo instalar Tailscale. Descargalo de https://tailscale.com/download" }
  Ok "Tailscale: $ts"
}

# ---------------------------------------------------------------------
if ($SinTailscale) {
  Paso "2/4 Red local"
  Ok "Se usa la IP de la red local; la elige instalar-nodo.sh (o la variable IP_NODO)"
} else {
  Paso "2/4 Conexion a Tailscale"
  # Recien instalado, el servicio de Tailscale tarda unos segundos en arrancar.
  for ($i = 0; $i -lt 30; $i++) {
    $svc = Get-Service -Name Tailscale -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -eq 'Running') { break }
    if ($svc -and $i -eq 0) { Start-Service -Name Tailscale -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 1
  }
  $ip = (& $ts ip -4 2>$null | Select-Object -First 1)
  if ("$ip" -notlike '100.*') {
    Aviso "Tailscale no esta conectado."
    Write-Host "   Se abre el navegador: inicia sesion con la cuenta con la que aceptaste"
    Write-Host "   la invitacion a la red del grupo (pedile la invitacion a Arturo)."
    & $ts up | Out-Host
    Start-Sleep -Seconds 2
    $ip = (& $ts ip -4 2>$null | Select-Object -First 1)
  }
  if ("$ip" -notlike '100.*') { Falla "Tailscale sigue sin conectar. Abrilo desde la bandeja del sistema, inicia sesion y volve a ejecutar." }
  Ok "IP de Tailscale: $ip"
}

# ---------------------------------------------------------------------
Paso "3/4 GPU y driver"
$gpus = Get-CimInstance Win32_VideoController
foreach ($g in $gpus) { Write-Host "   - $($g.Name)  (driver $($g.DriverVersion))" }
$nvidia = $gpus | Where-Object { $_.Name -match 'NVIDIA' }
if ($nvidia) {
  $smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  if (-not $smi) {
    Aviso "No se encontro nvidia-smi: instala o actualiza el driver de NVIDIA (nvidia.com/drivers)."
  } else {
    $linea = (& nvidia-smi --query-gpu=name,driver_version --format=csv,noheader 2>$null | Select-Object -First 1)
    $nombre, $drv = ("$linea" -split ',') | ForEach-Object { $_.Trim() }
    $mayor = [int](("$drv" -split '\.')[0])
    # RTX 50xx usa el build CUDA mas nuevo (13.x, driver 580+); el resto CUDA 12.x (driver 550+ recomendado).
    $minimo = if ($nombre -match 'RTX 50\d\d') { 580 } else { 550 }
    if ($mayor -lt $minimo) {
      Aviso "Driver NVIDIA ${drv}: se recomienda $minimo o superior para $nombre. Actualizalo con la app de NVIDIA o nvidia.com/drivers."
    } else { Ok "Driver NVIDIA $drv" }
  }
} elseif ($gpus | Where-Object { $_.Name -match 'AMD|Radeon' }) {
  Ok "GPU AMD: se usa Vulkan. Conviene tener el driver Adrenalin actualizado."
} else {
  Aviso "No hay GPU NVIDIA ni AMD: se intentara con Vulkan (Intel Arc u otra)."
}

# ---------------------------------------------------------------------
Paso "4/4 Instalador del nodo (Git Bash)"
$env:CHERE_INVOKING = '1'   # que Git Bash no cambie de carpeta al iniciar
$script = (Join-Path $Scripts 'instalar-nodo.sh') -replace '\\', '/'
$opciones = @($Resto | Where-Object { $_ -ne '--sin-tailscale' })
if ($SinTailscale) { $opciones += '--sin-tailscale' }
& $bash --login $script @opciones
exit $LASTEXITCODE
