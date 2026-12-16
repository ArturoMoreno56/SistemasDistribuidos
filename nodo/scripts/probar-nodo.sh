#!/usr/bin/env bash
# probar-nodo.sh - Verifica un nodo (local o remoto)
# Uso:  bash probar-nodo.sh               -> este equipo
#       bash probar-nodo.sh 100.67.163.5  -> otro nodo (IP de Tailscale o de la red local)
#       bash probar-nodo.sh --todos       -> lista todos los equipos de la red y cuales son nodos

if [[ "${1:-}" == "--todos" ]]; then
  TS="tailscale"
  command -v tailscale >/dev/null 2>&1 || TS="/c/Program Files/Tailscale/tailscale.exe"
  mapfile -t EQUIPOS < <("$TS" status --json 2>/dev/null | tr -d '\r' | node -e '
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      const j = JSON.parse(s);
      for (const p of [j.Self, ...Object.values(j.Peer || {})]) {
        const ip = (p.TailscaleIPs || []).find(x => x.includes("."));
        const nombre = ((p.DNSName || "").split(".")[0] || p.HostName).toLowerCase();
        if (ip) console.log([ip, nombre, p === j.Self ? "este" : (p.Online ? "en linea" : "apagado")].join("|"));
      }
    });')
  echo "Equipos en la red Tailscale: ${#EQUIPOS[@]}"
  for e in "${EQUIPOS[@]}"; do
    IFS='|' read -r ip nombre red <<<"$e"
    info=""
    if [[ "$red" != "apagado" ]]; then
      info=$(curl -fsS --max-time 3 "http://$ip:8090/estado" 2>/dev/null | node -e '
        let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
          try { const n = JSON.parse(s);
            console.log(`NODO ${n.estado} | ${n.gpu} | ${n.paralelo} slots | ${n.tokensPorSegundo} t/s | ${n.modelo} ${n.llamaTag}`);
          } catch { console.log(""); } });')
    fi
    printf '  %-15s %-22s %-9s %s\n' "$ip" "$nombre" "$red" "${info:-sin agente}"
  done
  exit 0
fi

H="${1:-127.0.0.1}"
fallos=0

echo "== 1. Agente (http://$H:8090/estado) =="
if ! curl -fsS --max-time 4 "http://$H:8090/estado"; then
  echo "   [ERROR] El agente no responde. Esta abierto iniciar-nodo? Firewall?"; fallos=$((fallos+1))
fi

echo; echo "== 2. llama-server (http://$H:8080/health) =="
codigo=$(curl -s -o /dev/null -w '%{http_code}' --max-time 4 "http://$H:8080/health")
case "$codigo" in
  200) echo "   [OK] listo" ;;
  503) echo "   [ESPERA] todavia cargando el modelo, reintenta en unos segundos"; fallos=$((fallos+1)) ;;
  *)   echo "   [ERROR] no responde (codigo $codigo)"; fallos=$((fallos+1)) ;;
esac

if [[ "$codigo" == "200" ]]; then
  echo; echo "== 3. Consulta de prueba =="
  respuesta=$(curl -fsS --max-time 120 "http://$H:8080/v1/chat/completions" \
    -H 'Content-Type: application/json' \
    -d '{"messages":[{"role":"user","content":"Responde en una sola oracion: que es un sistema distribuido?"}],"max_tokens":80}')
  if [[ -n "$respuesta" ]]; then
    node -e 'const r=JSON.parse(process.argv[1]);
      console.log("   Respuesta: " + r.choices[0].message.content.trim());
      if (r.timings) console.log("   Velocidad: " + r.timings.predicted_per_second.toFixed(1) + " tokens/s");' "$respuesta"
  else
    echo "   [ERROR] la consulta fallo"; fallos=$((fallos+1))
  fi
fi

echo
if (( fallos == 0 )); then echo "NODO OK"; else echo "NODO CON PROBLEMAS ($fallos)"; exit 1; fi
