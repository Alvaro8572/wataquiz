# WATAQUIZ

Juego multijugador online (3–10 jugadores) de minijuegos de preguntas, competitivo pero no tóxico, mobile-first, en español.

## Deploy público (Render)
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Alvaro8572/wataquiz)

Al desplegar el Blueprint, Render pide `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`. URLs esperadas:
- App: `https://wataquiz-client.onrender.com`
- Server: `https://wataquiz-server.onrender.com`

### Resiliencia de deploy y cortes de conexión
- **Grace period de desconexión**: un corte de transporte (socket `disconnect`) marca al jugador como offline (`room:playerOffline` / `room:playerOnline`) sin sacarlo de la sala ni tocar `players`, `scores`, `turn_order` o `payload_json`. Si reconecta dentro de la ventana (`DISCONNECT_GRACE_MS`, por defecto 25000 ms; configurable por entorno), se cancela la expulsión y recibe el sync de la fase actual. Al vencer la gracia se aplica la salida normal (`room:playerLeft`, limpieza de minijuego, host random y persistencia). Las salidas explícitas (`room:leave`, beacon `POST /leave` en `pagehide`/`beforeunload`) y el cambio de sala siguen siendo inmediatos. Un jugador offline no puede responder/votar/chatear.
- **Pausa y reanudación tras restart**: ante `SIGTERM`/`SIGINT`, el server persiste en `game_state.payload_json` un snapshot JSON-safe `resume` (`minigame`, `phase`, `remainingMs`, `savedAt` y datos/sync de la fase), emite `server:restarting { message, retry_ms }` y espera la cola de persistencia antes de cerrar. El proceso nuevo rehidrata la sala y, al primer `player:reconnect`, reanuda los 5 minijuegos (`preguntas`, `impostor`, `respuestas_locas`, `combostreak`, `papa_caliente`) en la misma fase con el tiempo restante (si `remainingMs <= 0` reconcilia disparando el timeout/avance), conservando scores, eliminados, ronda, respuestas y votos, sin duplicar timers ni eventos. El cliente muestra el overlay "Actualizando servidor… reconectando", reintenta reconexiones transitorias y no vuelve al menú durante un restart; sesión inexistente o sala cerrada siguen siendo terminales.
- **Handshake de versión**: el server expone su build (`RENDER_GIT_COMMIT` si existe; si no versión de `package.json` en producción o `dev` en local) y el cliente embebe el suyo (`VITE_BUILD_ID`/`RENDER_GIT_COMMIT` en build; fallback versión de `package.json`/`dev`) y lo envía en `socket.auth.buildId`. Si no coinciden, el server emite `server:versionMismatch` sin cortar la conexión y el cliente muestra el overlay bloqueante "Hay una nueva versión del juego" con botón "Recargar" (auto-recarga controlada en menú/lobby con protección anti-loop; en partida solo botón). En desarrollo local sin build id ambos son compatibles.
- **Build en Render**: el `buildCommand` del cliente exporta `VITE_BUILD_ID=$RENDER_GIT_COMMIT`; el server lee `RENDER_GIT_COMMIT` del entorno. No requiere migración SQL.

### PWA instalable
- `assets/manifest.json` define nombre, colores, modo `standalone`, `start_url` y los iconos en `assets/icons/` (192, 512, maskable y apple-touch).
- `assets/sw.js` cachea el app shell (`index.html`, manifest e iconos) y los bundles con hash de Vite (`/assets/*`) con estrategia cache-first; las navegaciones usan network-first con fallback offline. No intercepta `/socket.io`, requests con `Range` (audio) ni orígenes externos.
- El service worker se registra solo en builds de producción (`pnpm build`), versionado por `__APP_BUILD_ID__` para invalidar cachés viejas en cada deploy. Requiere HTTPS o localhost (Render ya provee HTTPS).
- El menú muestra un botón "Instalar WATAQUIZ en tu teléfono" solo en dispositivos móviles y solo si la app no está instalada: usa `beforeinstallprompt` en navegadores compatibles, `getInstalledRelatedApps()` (con `related_applications` en el manifest) y una marca persistente para no volver a mostrarlo; si el diálogo nativo no está disponible (o en iOS), abre instrucciones para agregar la app a la pantalla de inicio.

## Alcance actual (F0 + F1 + ComboStreak + Respuestas locas + Impostor)
- Infra: Render + Supabase + CI básico + ping anti-sueño.
- Salas + Lobby (código 6 alfanuméricos, toggle público/privado, 3–10 jugadores, nickname sin espacios 12 chars case-insensitive, avatar de 8 fotos).
- Preguntas (contrarreloj, 15s, ruleta temática→subtemática, 4 opciones, bonus velocidad). Banco de 429 preguntas en 7 temáticas (Geografía, Anime, Fútbol, Música, Memes, Roblox, Cine; incluye reconocer juegos de Roblox, preguntas generales, personajes de cine y memes de video/audio).
- Categorías por partida: el anfitrión elige en el lobby qué temáticas del banco se juegan (por defecto todas; al menos una activa). Aplica a Preguntas, Papa caliente, ComboStreak, Impostor y Muerte súbita; Respuestas locas no usa categorías del banco.
- ComboStreak (orden aleatorio, categoría por ronda, racha de hasta 5 preguntas con tiempos 15→12→9→6→4s y multiplicador 1x→1.8x; audio incluido; fallo/timeout conserva puntos).
- Respuestas locas (texto libre 45s, respuestas cortas, votación anónima por ronda sin poder votar la propia, +3 pts por voto recibido; sin filtro de toxicidad).
- Impostor (1 impostor fijo por partida; tripulantes responden opción múltiple y el impostor defiende una respuesta incorrecta sin ver la pregunta; discusión de 45 s con círculo de avatares estilo Papa caliente y chat censurado; votación de 20 s sin autovoto; eliminación por ronda hasta sacar al impostor o quedar 1 impostor y 1 tripulante; tripulantes que votan al impostor +10 c/u, impostor no descubierto +10 × tripulantes; la correcta se revela al final).
- Papa caliente (último en pie +20, cronómetro general de 30s → al llegar a 0 se elimina el de la papa y se reinicia; nueva papa si quedan ≥2).
- Leaderboard acumulado tras cada minigame.
- Muerte súbita (solo empate final, eliminación uno a uno).
- Efectos de sonido (cuenta regresiva, acierto, error, explosión, tic de últimos segundos y ganador) con precarga, desbloqueo tras el primer gesto y volúmenes general/SFX persistentes desde el menú.

## Stack
- Frontend: React + Vite + Socket.IO client + Zustand + Supabase JS.
- Backend: Node.js + Socket.IO + Supabase service role.
- Contratos tipados: Zod en `packages/shared`.

## Estructura
```
apps/client   → frontend (Vite + React)
apps/server   → backend (Socket.IO)
packages/shared → contratos de eventos y schemas (Zod)
```

## Reglas de negocio (F1)
Ver `mvp.txt` + decisiones tomadas (guardadas en memoria del proyecto).

## Ambiente
- `apps/client/.env.local` → `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`
- `apps/server/.env` → `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PORT`, `CORS_ORIGIN`
- Opcionales: `DISCONNECT_GRACE_MS` (ventana de gracia en ms, default 25000), `VITE_BUILD_ID`/`RENDER_GIT_COMMIT` (identificador de build para el aviso de versión)

## Comandos
- `pnpm install`
- `pnpm dev`
- `pnpm typecheck`
- `pnpm build`
- `pnpm release patch|minor|major` — bump de versión + CHANGELOG + commit + tag

## Versionado
- SemVer (`MAJOR.MINOR.PATCH`), versión única para todo el monorepo.
- Commits en formato [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `chore:`…).
- Releases: `pnpm release patch` (etc.) → actualiza `package.json`, `CHANGELOG.md` y crea el tag `vX.Y.Z`.
- CI: GitHub Actions corre typecheck (shared + server + client) y build del cliente en cada push/PR a `main`.
- Tags publicados: `git push && git push --tags`.
