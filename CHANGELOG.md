# Changelog

Todos los cambios notables de WATAQUIZ se documentan en este archivo.
El formato sigue [Keep a Changelog](https://keepachangelog.com/es/1.1.0/) y el versionado sigue [SemVer](https://semver.org/lang/es/) (`MAJOR.MINOR.PATCH`).

## [0.12.1] - 2026-12-19

### Commits

- fix(assets): use Spanish name for FPS Arena de Lanzamiento Aereo

## [0.12.0] - 2026-12-19

### Commits

- docs: record Roblox category
- feat(server): support text-only questions in question bank loader
- feat(assets): add Roblox category questions and roblox-games assets

## [0.11.0] - 2026-12-19

### Commits

- docs: record Respuestas locas design and verification
- feat(client): add Respuestas locas game screen
- feat(server): implement Respuestas locas minigame flow
- feat(assets): add new music and Demon Slayer questions plus Respuestas locas prompts

## [0.10.0] - 2026-12-19

### Commits

- docs: record ComboStreak design and verification
- feat(client): add ComboStreak game screen
- feat(server): implement ComboStreak minigame flow
- feat(assets): add escudos and new MHA, pop, rock and reggaeton questions

## [0.9.2] - 2026-12-19

### Commits

- fix(papa-caliente): use shared 30s round timer

## [0.9.1] - 2026-12-19

### Commits

- fix(client): compact Papa Caliente mobile flow and shorten pass transition
- docs: record Papa Caliente verification and release

## [0.9.0] - 2026-12-19

### Commits

- feat(client): add Papa Caliente circular carousel UI
- feat(server): implement Papa Caliente minigame flow

## [0.8.0] - 2026-12-19

### Commits

- feat: add Fútbol Jugadores identification questions
- docs: record reconnect resync fix

## [0.7.1] - 2026-12-19

### Commits

- fix(server): resync live game phase to reconnecting players
- docs: record room persistence verification and release

## [0.7.0] - 2026-12-19

### Commits

- feat(client): auto-reconnect players to their room after server restart
- feat(server): persist room state in Supabase and recover rooms on reconnect

## [0.6.1] - 2026-12-19

### Commits

- fix: send leave beacon on tab close for instant room update

## [0.6.0] - 2026-12-19

### Commits

- feat: allow 25 rounds and improve mobile leave visibility

## [0.5.0] - 2026-12-19

### Commits

- feat: split football bank into Trofeo, Titulos and Datos

## [0.4.1] - 2026-12-19

### Commits

- chore: add Eurocopa and Copa America trophy questions

## [0.4.0] - 2026-12-19

### Commits

- feat: add rematch flow, winner confetti and 3s roulette result hold
- chore: sync MHA and football trophies assets into question bank
- chore: sync inventory with new My Hero Academia assets

## [0.3.5] - 2026-12-19

### Commits

- fix: show leaderboard 5s at minigame end then continue

## [0.3.4] - 2026-12-19

### Commits

- fix: correct music inventory count

## [0.3.3] - 2026-12-19

### Commits

- chore: add Dark Necessities rock question to bank

## [0.3.2] - 2026-12-19

### Commits

- fix: default preguntas to 5 cycles of one question per player

## [0.3.1] - 2026-12-19

### Commits

- fix: shuffle turn order, show it in game, and make countdown reach 0

## [0.3.0] - 2026-12-19

### Commits

- feat: implement preguntas mode with animated roulette

## [0.2.1] - 2026-12-19

### Commits

- chore: fix Render blueprint for public deploy

## [0.2.0] - 2026-12-19

### Commits

- fix: clean up players on disconnect and free lobby on close
- ci: bump checkout and setup-node actions to v5

## [0.1.0] - 2026-12-18

### Added
- Monorepo pnpm con TypeScript: `apps/client` (Vite + React + Zustand), `apps/server` (Node + Socket.IO) y `packages/shared` (contratos Zod).
- Salas multijugador: crear/unirse por código, lobby con jugadores, configuración de los 5 minijuegos con repeticiones y orden editable.
- Minijuego Preguntas y Papa caliente (UI + lógica base), leaderboard y contratos de eventos Socket.IO.
- Sistema de diseño: CSS global con animaciones, fuentes Outfit/Inter/Instrument Serif, selector de avatares con las fotos reales, modales de configuración y salida, "Cómo jugar" con reglas de cada minijuego.
- Endpoint `/health` para ping anti-sueño.
- Migración SQL inicial de Supabase (`apps/server/migrations/0001_initial.sql`).
- CI con GitHub Actions (typecheck + build del cliente) y script de release SemVer (`pnpm release`).
- Configuración de despliegue en Render (`render.yaml`).
