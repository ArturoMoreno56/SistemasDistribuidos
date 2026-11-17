# Comparación de estrategias de balanceo

17/11/2026, 5:00:44 p. m. · 12 usuarios x 3 consultas · http://100.81.231.29:3000

Nodos: 1 NVIDIA GeForce RTX 5060 Ti (85.6 t/s, 4 slots) · 2 AMD Radeon RX 9060 XT (38.4 t/s, 4 slots)

| Estrategia | Bien | Duración | t/s del clúster | Primer token p50 | Primer token p95 | Respuesta p95 | Cola máx. | Reparto (nodo: %) | Largas por nodo |
|---|---|---|---|---|---|---|---|---|---|
| carga-relativa | 36/36 | 58 s | 215.5 | 6151 ms | 8997 ms | 29.7 s | 4 | 1:75% 2:25% | 1:4 2:5 |
| menos-conexiones | 36/36 | 59.4 s | 192.9 | 5020 ms | 12402 ms | 30.8 s | 4 | 1:77.8% 2:22.2% | 1:7 2:2 |
| round-robin | 36/36 | 65.3 s | 183.6 | 6017 ms | 10689 ms | 37.4 s | 4 | 1:69.4% 2:30.6% | 1:4 2:5 |
