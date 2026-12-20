# Bug hunt fixes

Fix the 6 verified bugs from the read-only bug hunt (server room/game flow + client touch points). Branch: `fix/game-logic-bugs`. Delivery: work-unit commits on this branch; push/PR only on user request. Test runner: `pnpm typecheck` + `pnpm build` (repo has no server test runner); targeted mock-Supabase script for leave/turn logic where a runnable check is warranted.

## Specs

- S1. Host authorization — `room:updateConfig` and `room:start` must reject callers who are not the room host. Today any room member can start the game or rewrite the config via a raw socket emit (client only hides the controls via `isHost`). Files: `apps/server/src/events.ts` (handlers), `apps/server/src/rooms.ts` (`updateRoomConfig`/`startCountdown` have no host check either).
- S2. Preguntas active-player leave — when the active player leaves, the turn must advance to the NEXT player (not the previous) and the in-progress turn must be re-established for the new active player (no orphaned question that times out against the wrong player). Files: `apps/server/src/rooms.ts` (`removeFromGameState` `currentPlayerIndex`), `apps/server/src/events.ts` (`processSessionLeave` has no preguntas branch).
- S3. Papa caliente holder leave — when the potato holder leaves mid-question, the new holder must receive the question (client unblocked) instead of being silently exploded by the still-running timeout. Files: `apps/server/src/rooms.ts` (`removeFromGameState` passOrder), `apps/server/src/events.ts` (`processSessionLeave`), `apps/client/src/pages/PapaCaliente.tsx` (holderId comes from `question.turn`).
- S4. Orden validation — `config.orden` must not contain duplicates or unimplemented minigames (e.g. `muerte_subita`); `papa_caliente` present and last. Duplicates make `advanceAfterLeaderboard` (`orden.indexOf`) loop forever; an unimplemented first entry deadlocks `startGame`/`startMinigameFlow`. Files: `packages/shared/src/index.ts` (`RoomConfigSchema.orden`), `apps/server/src/rooms.ts` (`createRoom`, `updateRoomConfig`).
- S5. updateConfig stale broadcast — `room:updateConfig` must not emit `room:configUpdated` when the server did not apply the change (room not in `lobby`); currently it ignores the `false` return and broadcasts the parsed config, desyncing clients. Files: `apps/server/src/events.ts`.
- S6. getPublicRooms shape — return properly mapped `Room[]` (config parsed from `config_json`) and surface Supabase errors instead of returning raw rows cast as `Room[]`. Files: `apps/server/src/rooms.ts` (`getPublicRooms`).

## Tasks

- T1 (S1): host authz in `room:updateConfig` + `room:start` — inline — done
- T2 (S4): orden validation in `createRoom` + `updateRoomConfig` — inline — done
- T3 (S5): `room:updateConfig` stale-broadcast guard — inline — done
- T4 (S6): `getPublicRooms` row mapping + error handling — inline — done
- T5 (S2): preguntas leave handler + `currentPlayerIndex` fix — inline — done
- T6 (S3): papa caliente leave handler (re-emit to new holder) — inline — done
- T7: typecheck + build + verification — inline — done

## Log

- L1 (2026-12-20): User: "arreglalos" — fix the 6 bugs from the bug hunt. The prior request ("haz una bug hunt", read-only) produced these 6 verified bugs; this document tracks their fixes.
- L2 (2026-12-20): Verification done by the main agent (the independent subagent died on a transport ECONNRESET, then was slow, so the user asked for it inline). Evidence: `pnpm typecheck` (shared+server+client) OK; `pnpm build` (client) OK; functional script replicating the pure logic of S2 (index fix) and S4 (assertValidOrden) → 19/19 checks pass (active-player leave → NEXT player, bystander leave leaves active untouched, last/only-player guarded, duplicates/muerte_subita/papa-not-last/papa-missing rejected, valid client configs accepted). Full-diff static review: S1–S6 all PASS. Known PRE-EXISTING edge cases (not regressions, left as-is): leaving during preguntas REVEAL can end the game early (questionsAsked vs shrunken totalQuestions); last turn_order player / holder leave reassigns to the last remaining player (imperfect distribution, pre-existing).