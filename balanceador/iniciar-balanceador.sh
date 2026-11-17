#!/usr/bin/env bash
# Inicia el balanceador de Alan en Linux (equivalente a iniciar-balanceador.bat).
# Uso manual:  bash iniciar-balanceador.sh
# En el servidor lo arranca systemd (ver alan-balanceador.service y LEEME.txt).
set -euo pipefail
cd "$(dirname "$0")"

# node:sqlite necesita Node 22.13 o posterior.
version=$(node -p 'process.versions.node' 2>/dev/null || echo 0)
mayor=${version%%.*}; resto=${version#*.}; menor=${resto%%.*}
if (( mayor < 22 || (mayor == 22 && menor < 13) )); then
  echo "ERROR: el balanceador necesita Node.js 22.13 o posterior (encontrado: $version)." >&2
  exit 1
fi

# SQLite viene con Node.js (node:sqlite) y todavia figura como experimental: se oculta el aviso.
exec node --disable-warning=ExperimentalWarning servidor.js
