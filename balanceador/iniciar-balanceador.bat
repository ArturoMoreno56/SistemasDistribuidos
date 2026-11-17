@echo off
title Balanceador - cluster Alan
cd /d "%~dp0"
rem La primera vez (o si cambio package-lock.json) se instalan las dependencias (Express).
if not exist node_modules\express (
  echo Instalando dependencias del balanceador...
  call npm ci --omit=dev
  if errorlevel 1 ( echo ERROR: no se pudieron instalar las dependencias. & pause & exit /b 1 )
)
rem SQLite viene con Node.js (node:sqlite) y todavia figura como experimental: se oculta el aviso.
node --disable-warning=ExperimentalWarning servidor.js
pause
