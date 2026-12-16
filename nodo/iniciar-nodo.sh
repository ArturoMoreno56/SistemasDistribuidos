#!/usr/bin/env bash
# Abre el nodo en Linux (equivalente a iniciar-nodo.bat): el agente arranca llama-server y
# envia latidos al balanceador. Dejar la terminal abierta; Ctrl+C lo apaga.
# Para que arranque solo con el equipo: bash scripts/instalar-nodo-linux.sh --servicio
cd "$(dirname "$0")"
[[ -f config.json ]] || { echo "Falta config.json: primero  bash scripts/instalar-nodo-linux.sh"; exit 1; }
exec node agente.js
