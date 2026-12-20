# WATAQUIZ

Juego multijugador online (3–10 jugadores) de minijuegos de preguntas, competitivo pero no tóxico, mobile-first, en español.

## Deploy público (Render)
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Alvaro8572/wataquiz)

Al desplegar el Blueprint, Render pide `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY`. URLs esperadas:
- App: `https://wataquiz-client.onrender.com`
- Server: `https://wataquiz-server.onrender.com`

## Alcance actual (F0 + F1 + ComboStreak + Respuestas locas + Impostor)
- Infra: Render + Supabase + CI básico + ping anti-sueño.
- Salas + Lobby (código 6 alfanuméricos, toggle público/privado, 3–10 jugadores, nickname sin espacios 12 chars case-insensitive, avatar de 8 fotos).
- Preguntas (contrarreloj, 15s, ruleta temática→subtemática, 4 opciones, bonus velocidad). Banco de 374 preguntas en 6 temáticas (Geografía, Anime, Fútbol, Música, Memes, Roblox; incluye reconocer juegos de Roblox, preguntas generales y memes de video/audio).
- ComboStreak (orden aleatorio, categoría por ronda, racha de hasta 5 preguntas con tiempos 15→12→9→6→4s y multiplicador 1x→1.8x; audio incluido; fallo/timeout conserva puntos).
- Respuestas locas (texto libre 45s, respuestas cortas, votación anónima por ronda sin poder votar la propia, +3 pts por voto recibido; sin filtro de toxicidad).
- Impostor (1 impostor fijo por partida; tripulantes responden opción múltiple y el impostor defiende una respuesta incorrecta sin ver la pregunta; discusión de 45 s con círculo de avatares estilo Papa caliente y chat censurado; votación de 20 s sin autovoto; eliminación por ronda hasta sacar al impostor o quedar 1 impostor y 1 tripulante; tripulantes que votan al impostor +10 c/u, impostor no descubierto +10 × tripulantes; la correcta se revela al final).
- Papa caliente (último en pie +5, cronómetro general de 30s → al llegar a 0 se elimina el de la papa y se reinicia; nueva papa si quedan ≥2).
- Leaderboard acumulado tras cada minigame.
- Muerte súbita (solo empate final, eliminación uno a uno).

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
