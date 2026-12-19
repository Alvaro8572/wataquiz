# Persistencia de salas en Supabase + reconexión automática

Objetivo: que una sala sobreviva a un reinicio/deploy del server (lobby restaurado, partida recuperada de forma segura, salidas previas no reaparecen, shutdown sin borrar jugadores).
Branch: main · Delivery: ask-on-risk · Test runner: sin runner configurado; checks = `pnpm typecheck`, `pnpm build`, scripts Node con `socket.io-client` fuera del repo.

## Specs

- S1. En lobby: "al reconectar los clientes, la sala se restaura con mismos jugadores, host, config y código."
- S2. Durante una partida: "no debe desaparecer la sala; los clientes deben reconectarse solos y recuperar la sesión." Comportamiento definido: recuperar sala, jugadores, scores, host, config y estado básico; si el estado exacto de pregunta/timer no se puede reanudar con seguridad, reiniciar el minijuego/ronda actual (Preguntas) conservando scores; nunca "Sala no encontrada".
- S3. "Si un jugador salió voluntariamente o cerró pestaña antes del reinicio, no debe reaparecer al recuperar la sala."
- S4. "Si un deploy apaga el server, los jugadores que estaban jugando no deben borrarse de la sala durante el cierre."
- S5. "Mantener la RAM como caché rápida en runtime; Supabase como respaldo de recuperación." Schema existente (`rooms`, `room_players`, `users_session`, `game_state`, `scores`); sin migración nueva salvo necesidad real.
- S6. "Hacer duraderas las operaciones críticas (await o cola con reintentos razonables, sin colgar la partida si Supabase falla): crear sala, unirse, salir/eliminar jugador, cambio de host, config, status, scores, estado de partida."
- S7. Hidratación desde Supabase en `rooms.ts` que reconstruya `RoomMemory` (room + players + gameState/scores) cuando la sala no está en RAM.
- S8. `player:reconnect` real: server hidrata si falta, valida `session_id` perteneciente a la sala (no expulsado), reasigna `socket.data.roomId`/`sessionId`, `socket.join(roomId)`, actualiza `socket_id`/`connected`, devuelve room/players/gameState/fase actual, emite `player:reconnected`; cliente emite automáticamente al reconectar si tiene `session` y `room_id`, vuelve a la pantalla/fase (lobby, countdown, minigame, leaderboard o ended), evita duplicados/carreras y no reconecta si salió voluntariamente.
- S9. Cierre del server: en `SIGTERM`/`SIGINT` marcar `serverClosing`, cortar timers y cerrar `io`/`httpServer`; si un socket se desconecta mientras `serverClosing`, NO ejecutar `handlePlayerExit`/borrar `room_players`.
- S10. Serializar estado de juego JSON-safe (sin `Map`/`Set` ni banco entero); al recuperar mid-game limpiar/rearmar timers sin duplicarlos.
- S11. "No romper comportamiento actual: `room:leave` + beacon `POST /leave`, desconexión en lobby, migración de host aleatoria, revancha 15s, leaderboard 5s, hold de ruleta, max 25 rondas, etc."
- S12. Idioma: código/comentarios en inglés; strings de UI en español; commits Conventional Commits. Nunca manejar/leer/commitear `.env`.

## Tasks

- T1 — Persistencia durable + hidratación en `apps/server/src/rooms.ts` (S5, S6, S7, S10). Route: inline (cambio único y acoplado; sin trigger de writer). Status: done (commit `d4791f5`). Evidence: cola ordenada con timeout/reintento acotado, upserts/delete idempotentes, `RoomMemory` reconstruido con join `room_players`+`users_session`, normalización de `countdown`/`playing` no reanudable a lobby, snapshots JSON-safe sin banco.
- T2 — Reconnect, graceful shutdown y persistencia del flujo de juego en `apps/server/src/events.ts` (S2, S4, S8, S9, S10). Route: inline. Status: done (commit `d4791f5`). Evidence: `player:reconnect` hidrata, valida membresía, reasigna socket, actualiza sesión, responde room/players/gameState/phase/leaderboard y emite `player:reconnected`; mid-game Preguntas reinicia ronda 1 conservando scores; `gracefulShutdown` corta timers, espera cola y cierra io/http sin `handlePlayerExit`.
- T3 — Auto-reconnect y restauración de fase en cliente (`socket.ts`, `App.tsx`, `store.ts`, `Lobby.tsx`, `Leaderboard.tsx`) (S3, S8, S11). Route: inline. Status: done (commit `bae15b6`). Evidence: `connect` emite `player:reconnect` una sola vez (guard in-flight), aplica sesión/room/players/gameState/fase/leaderboard, limpia sesión al salir voluntariamente y al recibir sesión expulsada.
- T4 — Verificación typecheck/build + scripts socket (restart lobby, restart mid-game, leave/beacon no reaparece, shutdown no borra, regresión Preguntas/beacon/revancha/leaderboard) (S1-S12). Route: inline. Status: done (commits `d4791f5`, `bae15b6`). Evidence: `pnpm typecheck` OK; `pnpm build` OK; `wq-persist-test.cjs` (mock PostgREST local + Supabase env override) 4/4 OK: lobby/config/3 jugadores/host restaurados; `room:leave` y beacon (2-4ms) no reaparecen; graceful shutdown mantuvo 3 `room_players` y `game_state`; restart mid-Preguntas reinició minijuego conservando score (AnaM 30 = 15 pre + 15 post) y emitió minigameStart/roulette/leaderboard; `wq-preguntas-test.cjs` y `wq-rematch-test.cjs` OK (hold 4506/4204ms, revancha 2/3 a lobby, C expulsado, leaderboard único).
- T5 — Release + push + instrucciones de deploy (S12). Route: inline. Status: done. Evidence: `pnpm release minor` → `chore(release): v0.7.0` (commit `1a7179f`, tag `v0.7.0`); push de `main` y tags. Sin migración SQL nueva; deploy manual en Render `wataquiz-server` y `wataquiz-client`.

## Log

- L1 (2026-12-19, usuario): solicitud de persistir salas en Supabase y reconexión automática de jugadores tras reinicio/deploy del server, manteniendo RAM como caché, con operaciones durables, hidratación, `player:reconnect` real, manejo de cierre sin borrar jugadores, serialización JSON-safe del estado de juego, sin romper flujos actuales, verificación con scripts socket, release y deploy en Render.
- L2 (2026-12-19): decisión de diseño: usar schema existente (players reconstruidos por join `room_players` + `users_session`), cola global de persistencia con timeout/reintento acotado, hidratación con dedupe en vuelo, reinicio seguro del minijuego Preguntas actual conservando scores al recuperar mid-game, normalización de countdown/playing no reanudable a lobby.
- L3 (2026-12-19): verificación local: el `.env` local tiene URL placeholder de Supabase (`tu-proyecto.supabase.co`), así que los scripts de persistencia corren contra un mock PostgREST local en `127.0.0.1:4112` inyectado por entorno (sin leer ni tocar `.env`). Pasaron los 4 escenarios de persistencia y las regresiones existentes de Preguntas y revancha. No se requiere migración `0002` (schema actual suficiente).
- L4 (2026-12-19): cierre: commits `d4791f5` (server) y `bae15b6` (client+doc), release `v0.7.0` (`1a7179f`). Queda pendiente sólo el deploy manual en Render (server y client) y verificar `/health` con nueva versión.
