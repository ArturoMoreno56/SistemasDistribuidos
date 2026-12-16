@echo off
title Nodo flexible - cluster Alan
cd /d "%~dp0"
rem Actualiza el proyecto, cierra el nodo, lo instala como flexible y lo vuelve a abrir (ver scripts\flexible.ps1).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\flexible.ps1" %* & echo. & pause & exit /b
