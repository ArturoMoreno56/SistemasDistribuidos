@echo off
title Instalar nodo - cluster Alan
cd /d "%~dp0"
rem Instala lo que falte y prepara este equipo como nodo (ver scripts\instalar.ps1).
rem Opciones: --sin-tailscale (red local), --modelo avanzado, --sin-benchmark. Ver README.md.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\instalar.ps1" %*
echo.
pause
