# metricas-gpu.ps1 - Uso y memoria de la GPU para tarjetas sin nvidia-smi (AMD, Intel).
#
# Lo inicia agente.js y queda corriendo: cada pocos segundos escribe una linea JSON, por ejemplo
#   {"gpuPorcentaje":37.5,"vramUsadaMB":5620}
# Lee los contadores de rendimiento de Windows por WMI, porque esos nombres de clase son
# iguales en cualquier idioma (los de Get-Counter cambian con el idioma de Windows).
# Temperatura y potencia no se pueden leer de forma estandar: el agente las envia como null.
#
# Uso:  powershell -NoProfile -ExecutionPolicy Bypass -File metricas-gpu.ps1 -IntervaloSegundos 3 -PidAgente 1234

param(
  [int]$IntervaloSegundos = 3,
  [int]$PidAgente = 0   # si se indica, el script termina cuando ese proceso ya no existe
)

$consultaMotores = 'SELECT Name, UtilizationPercentage FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine'
$consultaMemoria = 'SELECT Name, DedicatedUsage FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory'
$sinPunto = [System.Globalization.CultureInfo]::InvariantCulture

while ($true) {
  if ($PidAgente -gt 0 -and -not (Get-Process -Id $PidAgente -ErrorAction SilentlyContinue)) { exit 0 }

  $linea = '{"gpuPorcentaje":null,"vramUsadaMB":null}'
  try {
    # El adaptador que tiene cargado el modelo es el que mas memoria dedicada usa.
    $adaptador = Get-CimInstance -Query $consultaMemoria -ErrorAction Stop |
      Sort-Object DedicatedUsage -Descending | Select-Object -First 1
    if ($adaptador) {
      $luid = $adaptador.Name -replace '_phys_.*$', ''   # luid_0x00000000_0x00017E9B
      $vramMB = [long][math]::Round($adaptador.DedicatedUsage / 1MB)

      # Uso: hay un contador por proceso y por motor (3D, Compute, Copy...). Se suman los
      # procesos de cada motor y vale el motor mas ocupado, como en el Administrador de tareas.
      $porMotor = @{}
      foreach ($m in Get-CimInstance -Query $consultaMotores -ErrorAction Stop) {
        if ($m.Name -notlike "*$luid*") { continue }
        $motor = $m.Name -replace '^.*_phys_\d+_', ''    # eng_0_engtype_3D
        $porMotor[$motor] = [double]$porMotor[$motor] + [double]$m.UtilizationPercentage
      }
      $uso = 0.0
      foreach ($valor in $porMotor.Values) { if ($valor -gt $uso) { $uso = $valor } }
      if ($uso -gt 100) { $uso = 100.0 }

      $linea = '{"gpuPorcentaje":' + [math]::Round($uso, 1).ToString($sinPunto) + ',"vramUsadaMB":' + $vramMB.ToString($sinPunto) + '}'
    }
  } catch {
    # Una lectura que falla no corta el ciclo: se informa "sin dato" y se vuelve a intentar.
  }

  try {
    [Console]::Out.WriteLine($linea)
    [Console]::Out.Flush()
  } catch {
    exit 0   # el agente cerro la tuberia: no queda nadie leyendo
  }
  Start-Sleep -Seconds $IntervaloSegundos
}
