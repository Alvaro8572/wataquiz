# Batallón (modo clásico + power-ups)

Objetivo: agregar el modo de juego Batallón (`config.modo = "batallon"`, NO un minijuego): la misma rotación clásica, pero con una capa de power-ups que se entregan al terminar cada minijuego, se acumulan en un inventario durante la partida y se usan uno solo por ronda abajo de las preguntas. En modo clásico no hay power-ups. Los power-ups "de preguntas" se usan en Preguntas, Papa caliente y ComboStreak; los de Impostor y Respuestas locas quedan pendientes de idear (L1).

Branch: feat/batallon · Delivery: ask-on-risk · Test runner: sin runner configurado; checks = `pnpm typecheck`, `pnpm build`, script Node con `socket.io-client` fuera del repo.

## Specs

- S1. Batallón es un MODO de juego de la sala (`RoomConfig.modo`: `"clasico"` | `"batallon"`, default `"clasico"`), NO un minijuego: no entra en `MinigameSchema` ni en el `orden`. En modo clásico el juego es idéntico al actual. En modo batallón se agrega la capa de power-ups sobre la rotación clásica.
- S2. Tipos de power-up (código en inglés, UI en español):
  - `plusFive` (+5 pts) — Común. Si respondés correctamente esta pregunta, sumás +5 extra.
  - `discard` (Descartar una respuesta) — Común. Elimina una opción incorrecta (quedan 3).
  - `fiftyFifty` (50/50) — Raro. Elimina dos opciones incorrectas (quedan 2: la correcta + una incorrecta).
  - `shield` (Escudo) — Raro. Si fallás, podés responder una segunda vez en la misma pregunta.
  - `sword` (Espada) — Épico. Quita entre 5 y 10 puntos a un jugador al azar (otro, no vos).
  - `revealAnswer` (Decir la respuesta) — Máximo. Revela la respuesta correcta y recibís los puntos normales (+10 + bonus de velocidad).
- S3. Rarezas: `comun`, `raro`, `epico`, `maximo`.
- S4. Inventario: mapa `powerUpType -> cantidad` por `session_id` dentro de una sala. Persiste entre minijuegos de la misma partida. Se resetea al terminar la partida completa (`game:end`, rematch, o salida de la sala). No persiste entre partidas distintas.
- S5. Entrega al terminar cada minijuego (al emitir `game:leaderboard` del minijuego que cierra):
  - 1° puesto: recibe 1 power-up garantizado, sorteado por rareza (comun 50 %, raro 30 %, epico 15 %, maximo 5 %).
  - 2° puesto: recibe 1 power-up con probabilidades por categoría o nada (comun 35 %, raro 25 %, epico 8 %, maximo 2 %, nada 30 %).
  - 3° y siguientes: nada.
  - Emitir `game:powerupAwarded` `{ session_id, powerUpType, rarity }` a la sala.
- S6. UI del cliente (modo Batallón, abajo de las opciones de respuesta):
  - Fila de círculos uno al lado del otro, cada uno con su ícono (emoji).
  - Círculo rojo pequeño sobresaliendo de la esquina superior derecha con la cantidad que tenés de ese power-up.
  - Gris si cantidad = 0 o si ya usaste 1 power-up en la ronda actual.
  - Al tocar uno disponible: aplica el efecto, se descuenta 1 del contador, se marca "usado en esta ronda" y se grisan los demás hasta la próxima ronda.
  - Íconos propuestos: ⭐ +5 pts, 🗑️ descartar, ⚖️ 50/50, 🛡️ escudo, ⚔️ espada, 💡 decir la respuesta.
- S7. "Uno solo por ronda": en cada pregunta/ronda el jugador puede usar máximo 1 power-up. El estado de "usado" se resetea al empezar la siguiente ronda. El servidor valida que no se use más de uno por ronda por jugador.
- S8. Contratos Socket.IO:
  - `game:usePowerUp` `{ powerUpType }` → ack `{ ok }` o `{ error }`. Servidor valida: tenés el power-up, no usaste uno ya en esta ronda, fase es `question`.
  - `game:powerupUsed` `{ session_id, powerUpType, effect }` broadcast a la sala.
  - `game:powerupSword` `{ target_id, pointsRemoved }` broadcast cuando se usa la espada (víctima elegida al azar entre otros jugadores vivos).
  - `game:powerupAwarded` `{ session_id, powerUpType, rarity }` al cierre de cada minijuego.
- S9. Efectos del lado del servidor al usar cada uno durante una pregunta, en Preguntas, Papa caliente o ComboStreak (los minijuegos de preguntas del modo batallón):
  - `plusFive`: marca `plusFiveActive = true` para ese jugador en esa pregunta; si responde bien, se le suman +5 extra (en Papa caliente, donde la base por pregunta es 0, son +5 directos).
  - `discard`: servidor elimina una opción incorrecta del set de opciones que ve ese cliente en `game:question` (o emite un evento de opciones filtradas).
  - `fiftyFifty`: servidor deja solo 2 opciones (correcta + 1 incorrecta) para ese cliente.
  - `shield`: si el jugador responde mal, se le permite responder de nuevo una vez; la primera respuesta incorrecta no cuenta como fallo (en Papa no explota, en Combo no corta la racha).
  - `sword`: servidor elige un objetivo al azar entre otros jugadores de la sala y le resta 5-10 puntos (saveScore negativo).
  - `revealAnswer`: servidor revela la respuesta correcta al cliente y acredita los puntos normales como si hubiera respondido bien.
- S10. Integración sin romper: NO agregar `batallon` a `MinigameSchema`/`PLAYABLE_MINIGAMES`/`IMPLEMENTED_MINIGAMES`; agregar `modo` a `RoomConfigSchema` (default `"clasico"` para salas legacy). El contexto batallón = `config.modo === "batallon"` + minijuego actual ∈ {preguntas, papa_caliente, combostreak}. Handlers en `game:answer` (escudo en los 3), `emitCurrentGameSync` (sincronizar inventario/opciones filtradas al reconectar en los 3), `resumeRoomAfterRestart`, limpieza de inventario al salir y al arrancar partida (`startGame`), espejado en `payload_json` para restart.
- S11. Cliente: selector de modo (Clásico/Batallón) en el lobby; página `Batallon.tsx` (clon de `Preguntas.tsx` con la fila de power-ups) que se muestra durante Preguntas cuando el modo es batallón; componente `PowerUpBar` reutilizado en Papa caliente y ComboStreak; estado en `store.ts` (`powerUpInventory`, `usedPowerUpThisRound`).

## Tasks

- T1 — Tipos, contratos shared y configuración de sala (S1, S2, S3, S8, S10). Route: inline. Status: done. Files: `packages/shared/src/index.ts`. Risk: item 3 (cambia contratos/enums compartidos que otros minijuegos consumen).
- T2 — Motor server de power-ups y entrega al cierre de minijuego (S4, S5, S7, S8, S9). Route: inline. Status: done. Files: `apps/server/src/games/batallon.ts`, `apps/server/src/events.ts` (integrar start, handler usePowerUp, entrega en leaderboard de minijuego). Risk: item 5 (nueva lógica de puntuación que afecta a otros jugadores; espada modifica scores ajenos).
- T3 — Integración server: registro del minijuego, removeFromGameState, reconect/sync, resume (S10). Route: inline. Status: done. Files: `apps/server/src/events.ts`, `apps/server/src/rooms.ts`. Risk: item 3 (contratos de evento y payloads compartidos).
- T4 — Cliente: página Batallon, store, ruta App, UI de círculos de power-up (S6, S7, S11). Route: inline. Status: done. Files: `apps/client/src/pages/Batallon.tsx`, `apps/client/src/store.ts`, `apps/client/src/App.tsx`, `apps/client/src/index.css`. Risk: none (solo UI cliente).
- T5 — Verificación completa (S1-S11). Route: inline. Status: done. Evidence: tras la corrección L4 (modo, no minijuego): `pnpm typecheck` OK, `pnpm build` OK, unit externa RNG 26/26, E2E socket (3 clientes, Supabase offline) modo batallón: orden preguntas→papa_caliente con descarte en papa (3 opciones, 2° uso rechazado) y preguntas→combostreak con espada (-6) y plusFive en combo; antes de L4 también revealAnswer +15, escudo con reintento en preguntas y segundo uso rechazado. Risk: item 6 (no hay runner de tests configurado; verificación mediante script externo).

## Log

- L1 (2026-12-26, usuario): "NUEVO MODO - BATALLÓN ... Este modo será el mismo que el clásico, pero con powers-ups." Lista de 6 power-ups con rarezas. Lógica: ranking al final, 1° power-up seguro por categoría, 2° probabilidades o nada, uno solo por ronda. UI: círculos con ícono abajo de las preguntas, gris si ya usaste 1 o no tenés, círculo rojo con cantidad. Pendiente: idear power-ups para impostor y respuestas locas.
- L2 (2026-12-26, usuario): "El inventario de power-ups persiste entre juegos, pero no entre partidas. Haz el plan."
- L3 (2026-12-26): Implementado T1-T5 inline. Decisiones tomadas desde las Specs ya escritas: `batallon` es minijuego nuevo en `orden` (S1), inventario reseteado en `game:end`/rematch/salida (S4), entrega al cerrar cada minijuego de una partida con batallón en el orden (S5). Batallon reutiliza el flujo de Preguntas (turnos): solo el jugador activo puede usar un power-up, validado en servidor. Evidencia T5 arriba.
- L4 (2026-12-27, usuario): "EL batallon no es un minijuego, es un modo de juego, es[el] clasico, que es el que ya tenemos, y el nuevo sera el batallon" + "se pueden usar los power-ups de preguntas en papa caliente, combostreak y preguntas. Los que ideamos para impostor en impostor y los de respuestas locas en respuestas locas". Corrección de concepto: Batallón = modo de sala; se rehace la implementación (sin minijuego `batallon`), power-ups usables en Preguntas/Papa/Combo. Impostor y Respuestas locas jugarán normal en modo batallón (sus power-ups quedan pendientes de idear, L1).

## Decisiones cerradas (resuelto por el usuario, L4)

1. Batallón es un MODO de sala (`config.modo`), no un minijuego en el `orden`. El modo clásico queda intacto.
2. El inventario se resetea en `game:end` / inicio de partida nueva (rematch vía `startGame`) / salida de la sala.
3. Los power-ups se entregan al cerrar cada minijuego en modo batallón; se usan en Preguntas, Papa caliente y ComboStreak. Impostor y Respuestas locas: power-ups propios pendientes de idear (L1).

## Riesgo

Item 5 (espada modifica scores de otros jugadores; nueva lógica de puntuación transversal) y item 3 (cambia contratos/enums compartidos). Cuando se implemente T2/T3 se debe activar el verificador independiente por el riesgo de puntuación.
