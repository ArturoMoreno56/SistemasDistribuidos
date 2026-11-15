# Avance del proyecto Alan

Registro de lo hecho, lo probado y lo que sigue. Actualizar al cerrar cada sesion de trabajo.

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
