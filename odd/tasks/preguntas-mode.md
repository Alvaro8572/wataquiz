# Modo Preguntas (ruleta + banco filtrado)

Objetivo: implementar el minijuego Preguntas completo con ruleta animada temática→subtemática, banco limitado a subcategorías con ≥5 assets actuales y flujo por turnos con timer 15s + bonus velocidad.
Branch: main · Delivery: ask-on-risk · Test runner: sin runner configurado; checks = `pnpm typecheck`, `pnpm build`, script socket de integración.

## Specs

- S1. "ve construyendo el modo preguntas como hablamos con las categorías/subcategorías que hasta ahora tengan 5 assets o más para probar, segun lo hablado."
  - Subcategorías elegibles con assets actuales ≥5 (snapshot 2026-12-19, 77 assets): Geografía/Europa (9), Geografía/África (5), Geografía/Asia (5), Geografía/América (5), Anime/Jujutsu Kaisen (9), Anime/Pokémon (14), Música/Clásica (7), Música/Phonk (10), Música/Pop (8), Música/Rock (5).
  - Cada asset elegible tiene una pregunta de opción múltiple (4 opciones, 1 correcta) con `media_url` real servido bajo `/questions/...`. Se excluyen preguntas sin media y subcategorías con menos de 5 preguntas con media.
- S2. Preguntas: ciclo J1→…→Jn × `repeticiones.preguntas`; solo el jugador activo responde, el resto espera y ve todo. Timer 15s por pregunta; si no responde = fallida. Puntos = 10 + bonus velocidad (hasta +5) calculado como `5 × (ms restantes / 15000)`, redondeado; incorrecto/tiempo agotado = 0.
- S3. "La rulea va hacer la animación del texto que cambia rapido hasta que pare en 1."
  - El servidor elige temática y subtemática (ruleta autoritativa, todos ven el mismo resultado) y emite `game:roulette` para cada etapa con `options`, `selected` y `duration_ms`.
  - El cliente anima el texto cambiando rápido entre opciones durante `duration_ms` y al terminar muestra únicamente la opción `selected` (se detiene en 1). Si la subtemática es vacía (Memes), se omite esa etapa.
  - Temática → subtemática → pregunta → reveal → siguiente turno (o `game:minigameEnd` + `game:leaderboard` al terminar todas las vueltas).
- S4. Contratos Socket.IO:
  - Nuevo server→client `game:roulette`: `{ stage: "tematica" | "subtematica", options: string[], selected: string, duration_ms: number, turn: string, round: number, tematica?: string }`.
  - `game:question`: `{ id, tematica, subtematica, tipo, enunciado, opciones: string[4], media_url, media_type, timer_ms: 15000, turn, round }` (sin `correcta`; opciones barajadas).
  - `game:reveal`: `{ correcta, explicacion, answer, correct, points, bonus, answeredBy, timedOut }`.
  - `game:answer` solo acepta al jugador activo y una sola respuesta por pregunta; ack `{ ok, correct, points, bonus }` o `{ error }`. El timeout lo maneja el servidor.
  - Al finalizar la última vuelta: `game:minigameEnd` y `game:leaderboard` con acumulados; no emitir leaderboard entre preguntas.
- S5. Cliente Preguntas: pantalla de ruleta con texto cambiando rápido y parada animada, pregunta con media (imagen/gif/audio/video), timer visual, opciones bloqueadas si no es tu turno o ya respondiste, reveal con respuesta correcta y puntos, leaderboard al final. Sin emitir timeout desde el cliente.
- S6. "Recuerda desplegar los agentes." Unidades de escritura delegadas en paralelo con superficies disjuntas (banco/inventario, server, cliente+CSS) y verificación posterior.

## Tasks

- T1 — Banco de preguntas + inventario para subcategorías ≥5 assets (S1, S4). Route: delegated (`deepseek-flash`). Status: done. Files: `assets/questions-bank.json` (77 preguntas/10 subcategorías, incluye assets nuevos yuta-okkotsu y carmen-habanera), `assets/inventory.json`.
- T2 — Motor server Preguntas: carga/filtro de banco, ruleta autoritativa, turnos, timer, scoring, eventos y limpieza (S1-S4). Route: delegated (`deepseek-flash`). Status: done. Files: `apps/server/src/games/preguntas.ts`, `apps/server/src/events.ts`, `packages/shared/src/index.ts`.
- T3 — Cliente Preguntas: ruleta animada, pregunta/reveal, timer visual, CSS (S3, S5). Route: delegated (`deepseek-flash`). Status: done. Files: `apps/client/src/pages/Preguntas.tsx`, `apps/client/src/index.css`.
- T4 — Integración, verificación y docs (S1-S6). Route: inline + verifier independiente (`deepseek-flash`). Status: done. Checks: typecheck OK, build OK, socket e2e 3 jugadores OK (respuesta correcta +15, incorrecta 0, timeout 15s 0, leaderboard final 1 sola vez, 6 eventos roulette, sin leak de `correcta`). Verificador independiente: S1-S6 Met, 0 blockers (reportó asset nuevo yuta-okkotsu; se agregó Yuta Okkotsu y luego Habanera de Carmen, banco final 77).

## Log

- L1 (2026-12-19, usuario): "ve construyendo el modo preguntas como hablamos con las categorías/subcategorías que hasta ahora tengan 5 assets o más para probar, segun lo hablado. Recuerda desplegar los agentes. La rulea va hacer la animación del texto que cambia rapido hasta que pare en 1. Sabes de que te hablo?"
- L2: Decisión de diseño: banco reescrito solo con assets reales elegibles (snapshot final 77 preguntas, 10 subcategorías), ruleta autoritativa en servidor con animación cliente sobre `selected`, scoring con bonus por tiempo restante y leaderboard solo al final del minijuego.
- L3 (2026-12-19): Subagentes iniciales fallaron por timeout del modelo por defecto; se interrumpieron los viejos y se relanzaron T1/T2/T3 con `deepseek/deepseek-flash`. T1 completado: 75 preguntas / 10 subcategorías, inventario actualizado.
- L4 (2026-12-19): Integración y verificación independiente OK (S1-S6 Met, 0 blockers). Mientras se verificaba aparecieron assets nuevos (yuta-okkotsu.jpg, carmen-habanera.mp3); se agregaron sus preguntas → banco final 77 / 10 subcategorías, inventario totalFiles 104.
- L5 (2026-12-19): Feedback en producción: el deploy público de client seguía en v0.2.1 (bundle viejo) mientras server ya estaba en 0.3.0; eso explicaba "nadie puede responder / no aparece ruleta / imágenes faltan" (assets nuevos daban 404). Además se corrigió: countdown ahora muestra 0 antes de arrancar (delay 800ms), y los turnos se sortean Fisher-Yates al iniciar mostrando "Orden sorteado" en pantalla (evento `game:minigameStart` incluye `turnOrder`). Typecheck/build/e2e OK. Release v0.3.1.
- L6 (2026-12-19): Leaderboard solo al final de cada minijuego por 5s (server `LEADERBOARD_MS=5000`) y luego avanza o muestra resultados finales. Nueva revancha al finalizar: botones SALIR y REVANCHA x/y, ventana de 15s desde el primer voto, solo los que aceptan vuelven a jugar (>=3 inicia partida nueva; <3 vuelve a lobby); confeti en pantalla de ganador. La ruleta mantiene el resultado seleccionado 3s antes de pasar a la siguiente etapa. Banco ampliado con MHA (7) y Fútbol/Trofeos (7) → 92 preguntas / 12 subcategorías. Test e2e rematch+hold OK.
- L7 (2026-12-19): Fútbol reestructurado en 3 subcategorías: Trofeo (9 assets, "¿Qué trofeo es este?"), Títulos (20 preguntas por campeonato: Champions, La Liga, Premier, Libertadores, Mundial de Clubes, Copa Mundial, Recopa, Eurocopa [17 ediciones existentes], Copa América = 177) y Datos (15 preguntas de récords: goleadores, más títulos, etc.). Banco total: 286 preguntas / 14 subcategorías.
- L8 (2026-12-19): Rondas configurables hasta 25 por minijuego (schema compartido + stepper lobby). Mejora de salida en móvil: evento `room:leave` en `pagehide`/`beforeunload`, pingInterval/pingTimeout más cortos (10s/8s), y sincronización global de `room:playerLeft`/`room:playerJoined`/host en App para que la salida se refleje en cualquier pantalla (incluso en juego). Test: 25 rondas aceptadas, 26 rechazadas, salida de jugador emite lista actualizada.
- L9 (2026-12-19): Cierre de Firefox no se reflejaba en el teléfono porque `socket.emit` durante unload no siempre alcanza a salir. Se agregó endpoint HTTP `POST /leave?sessionId=...` y `navigator.sendBeacon` en `pagehide`/`beforeunload`; el server ejecuta la misma salida (leaveRoom + broadcast `room:playerLeft`) de forma independiente del WebSocket. Test: beacon leave recibido en 28ms con lista actualizada. Release v0.6.1.
