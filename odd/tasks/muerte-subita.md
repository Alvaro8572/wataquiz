# Muerte súbita (tiebreak)

Wire up the sudden-death tiebreaker the menu already advertises but was never connected. Branch: `fix/game-logic-bugs`. Reuses existing scaffolding: `TiebreakState`/`createTiebreak`/`processTiebreakAnswer`/`TIEBREAK_CONFIG` in `games/leaderboard.ts`, the `game:tiebreak` server->client event, the `tiebreak` Phase, `current_minigame: "muerte_subita"`, and the `ComingSoon` placeholder in `App.tsx`.

## Objective

When a game ends with 2+ players tied for FIRST place, they play rapid-fire countdown questions (time decreasing each round) until one remains; that player wins. No points are awarded.

## Specs

- S1. Tie detection — in `advanceAfterLeaderboard`'s "no more minigames" branch, find every player whose score equals the maximum. If 2+, sudden death starts instead of emitting `game:end`. (Current `getLeaderboard` ranks by sort index, so ties are not detected today.)
- S2. Participants — only players tied for the HIGHEST score play. A tie for 2nd/3rd does NOT trigger sudden death.
- S3. Rounds — each round shows one question (from the eligible preguntas bank) to all remaining tied players with a time limit. `TIEBREAK_CONFIG`: 10s, decrement 2s per round (10,8,6,4,2, floor 2s).
- S4. Elimination — a player is eliminated on a wrong answer (immediately) or when the timer expires without a correct answer. `processTiebreakAnswer` owns elimination/winner bookkeeping.
- S5. Progression — when every remaining (non-eliminated) player has answered correctly, the next round starts (new question, less time). When one or fewer remain, sudden death ends.
- S6. Winner, no points — the last remaining player wins; nothing is saved via `saveScore`. Winner is ranked #1; the rest are ordered by accumulated score.
- S7. Events + screen — server emits `game:tiebreak` stages (start/round question, elimination, winner/end). Client renders a real Tiebreak screen (replaces `ComingSoon`) with question, options, timer, tied players, eliminations, winner.
- S8. Answer input — tied players answer through the existing `game:answer` event, routed to the tiebreak handler while a tiebreak is active.
- S9. Resume — tiebreak state lives in `gameState.payload_json` and is resumable like other minigames; a reconnected tied player sees the current question.
- S10. End + rematch — after a winner, emit the final `game:end` (winner ranked #1) so the existing end/rematch flow works.

## Design decisions (assumptions, documented)

- Mechanic: all remaining tied players get the same question each round; wrong answer = immediate elimination; timeout = eliminate non-responders; all-correct = next round. Matches "el primero que falla queda eliminado; se repite hasta que quede uno solo".
- Edge case: if a timeout would eliminate every remaining player (zero left; very rare), sudden death ends with no winner and the tie stands.
- Ranking: winner #1, the rest by score.

## Tasks

- T1 (S1,S2): tie-detection helper + trigger in `advanceAfterLeaderboard` — done.
- T2 (S3,S4,S5,S8): server tiebreak flow (state, question, timer, `game:answer` routing, elimination, winner) — done.
- T3 (S6,S10): final results with winner #1 + `game:end`/rematch integration — done.
- T4 (S7): client Tiebreak screen + `game:tiebreak` handling — done.
- T5 (S9): reconnection/resume for the tiebreak — done.
- T6: typecheck + build + verification — done.

## Log

- L1 (2026-12-20): User: "implementalo" (muerte súbita), after the reconnect banner. Found the unused tiebreak scaffolding in `games/leaderboard.ts` and the `game:tiebreak`/`tiebreak` phase already declared in shared.
- L2 (2026-12-20): Implemented end-to-end. Server: `getTiedForFirstSessionIds` + tiebreak flow (`startTiebreak`/`askTiebreakQuestion`/`submitTiebreakAnswer`/`resolveTiebreakTimeout`/`finishTiebreak`) wired into `advanceAfterLeaderboard`; `game:answer` routes `muerte_subita`; `emitCurrentGameSync` + `deriveReconnectPhase` + `applyReconnectState` + `resumeRoomAfterRestart` handle reconnect/resume; `endGameWithLeaderboard` puts the winner #1. Client: new `pages/Tiebreak.tsx`, rendered on phase `tiebreak`; App.tsx switches phase on the `start` stage. Reused `TIEBREAK_CONFIG` (10s→2s). Elimination/winner logic uses JSON-safe arrays (not the Set-based `processTiebreakAnswer`, which stayed unused). Verification: `pnpm typecheck` (3 pkgs) + `pnpm build` OK; functional script replicating tie-detection + elimination + time-calc → 17/17 checks pass. No automated end-to-end test (repo has no test runner); flow reviewed by hand.