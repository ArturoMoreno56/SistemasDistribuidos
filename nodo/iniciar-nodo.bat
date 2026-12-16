@echo off
title Nodo LLM - cluster Alan
cd /d "%~dp0"
rem Abre el agente del nodo (llama-server + latidos al balanceador). Dejar la ventana abierta.
node agente.js
pause
