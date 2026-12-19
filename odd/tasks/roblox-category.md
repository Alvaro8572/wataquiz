# Categoría Roblox (Reconocer el juego + Preguntas generales)

Objetivo: agregar la temática Roblox al banco de preguntas con dos subcategorías, usando los assets nuevos de `assets/questions/roblox/roblox-games`, y soportar preguntas de texto sin media para las generales.
Branch: feat/roblox-category · Delivery: ask-on-risk · Test runner: sin runner configurado; checks = `pnpm typecheck`, `pnpm build`, scripts Node/tsx de validación del banco y loader.

## Specs

- S1. Pedido (usuario): "sí, y tambien agrega la categoría roblox con 2 subcategorías\n\nReconocer el juego de roblox\nPreguntas generales sobre roblox\n\nEl de reconocer con los assets en roblox-games"
  - Temática `Roblox`, subtemática `Reconocer el juego`: preguntas "¿Qué juego de Roblox es este?" (4 opciones, 1 correcta) con las imágenes válidas de `assets/questions/roblox/roblox-games/`: Brookhaven RP, 99 Nights in the Forest, Build a Boat for Treasure, FPS Arena de Lanzamiento Aéreo (`fps-lanzamiento.jpg`), Grow a Garden, Murder Mystery 2, Dead Rails (`rieles-muertos.jpg`), Rivals y Steal a Brainrot (9 preguntas).
  - `jailbreak.htm` no es una imagen (es una página HTML de resultados de Google guardada por error): no se usa ni se commitea; se deja anotado para que el usuario pase una imagen real de Jailbreak si quiere sumarla.
  - Temática `Roblox`, subtemática `Preguntas generales`: 10 preguntas de opción múltiple (4 opciones) sobre la plataforma Roblox, de texto sin media (`media_url: ""`, `media_type: "text"`): año de lanzamiento (2006), moneda (Robux), empresa (Roblox Corporation), herramienta (Roblox Studio), origen del nombre (robots + bloques), moneda retirada en 2016 (Tickets/Tix), suscripción (Roblox Premium), nombre oficial de los juegos (Experiencias), qué es un obby, qué significa RDC.
  - El banco pasa de 344 a 363 preguntas y de 18 a 20 grupos elegibles (Roblox/Reconocer el juego: 9, Roblox/Preguntas generales: 10). Actualizar `assets/inventory.json` (categoría roblox, count 9 imágenes, totalFiles 183).
- S2. Soporte de preguntas sin media: en `apps/server/src/games/preguntas.ts`, `normalizeQuestion` acepta `media_url` vacío/ausente solo cuando `media_type === "text"`; para el resto mantiene la exigencia de media. Los clientes de Preguntas, Papa caliente y ComboStreak ya omiten el bloque de media cuando `media_url` está vacío. La ruleta y ComboStreak toman la nueva temática automáticamente desde `loadEligibleBank`.
- S3. No romper: banco válido (ids únicos, 4 opciones, correcta incluida, media existente para preguntas con media), `loadEligibleBank` devuelve 20 grupos incluyendo Roblox y acepta las preguntas de texto; `pnpm typecheck` y `pnpm build` OK; sin migración SQL.

## Tasks

- T1 — Banco Roblox (9 reconocimiento + 10 generales), loader text-only e inventario (S1, S2). Route: inline. Status: done. Commit: `ea88f0d`, `44fd2ca`. Evidence: +19 preguntas → banco 363 / 20 subcategorías (Roblox/Reconocer el juego 9 con imágenes de roblox-games; Roblox/Preguntas generales 10 con `media_type: "text"` y `media_url: ""`); `normalizeQuestion` acepta texto solo si `media_type === "text"` y sigue exigiendo media para el resto; inventario totalFiles 183 con categoría roblox (9 imágenes); `jailbreak.htm` excluido localmente por no ser imagen.
- T2 — Verificación (typecheck, build, loader/banco) y documentación (S3). Route: inline. Status: done. Commit: docs en `feat/roblox-category`. Evidence: `pnpm typecheck` OK; `pnpm build` OK; `wq-roblox-check.ts` → 20 grupos elegibles, Roblox con Reconocer el juego:9 y Preguntas generales:10, temáticas Geografía/Anime/Música/Fútbol/Roblox; `wq-roblox-select-check.ts` → 600 selecciones de ruleta: 119 de Roblox (58 texto, 61 imagen); validación 363 preguntas / 0 problemas.

## Log

- L1 (2026-12-19, usuario): "sí, y tambien agrega la categoría roblox con 2 subcategorías

  Reconocer el juego de roblox
  Preguntas generales sobre roblox

  El de reconocer con los assets en roblox-games"
- L2 (2026-12-19): El "sí" aprueba merge/push/release de Respuestas locas: merge fast-forward a main, release v0.11.0 (`a8a0676`) pusheado con tag. Luego se crea `feat/roblox-category` para la categoría Roblox. Assets en `assets/questions/roblox/roblox-games`: 9 imágenes válidas + `jailbreak.htm` (HTML de búsqueda de Google, no imagen) que se excluye localmente y no se commitea.
- L3 (2026-12-19, usuario): "si, es q mis amigos y yo lo conocemos por ese nombre, en castellano" — se confirma que `fps-lanzamiento.jpg` es **FPS Arena de Lanzamiento Aéreo** (título internacional "FPS AirDrop Arena", Havoc Warfare) y se renombra la opción/respuesta en todas las preguntas de Roblox donde aparecía; patch v0.12.1.
