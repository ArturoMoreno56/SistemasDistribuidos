@echo off
title Balanceador - cluster Alan
cd /d "%~dp0"
rem SQLite viene con Node.js (node:sqlite) y todavia figura como experimental: se oculta el aviso.
node --disable-warning=ExperimentalWarning servidor.js
pause
