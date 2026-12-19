/* ------------------------------------------------------------------ */
/*  Leaderboard acumulado                                             */
/* ------------------------------------------------------------------ */

export interface LeaderboardEntry {
  nickname: string;
  avatar_id: string;
  score: number;
  rank: number;
}

export function computeLeaderboard(
  players: Array<{ session_id: string; nickname: string; avatar_id: string }>,
  scores: Map<string, { session_id: string; minigame: string; points: number }>
): LeaderboardEntry[] {
  const totals = new Map<string, { nickname: string; avatar_id: string; score: number }>();

  players.forEach((p) => {
    totals.set(p.session_id, {
      nickname: p.nickname,
      avatar_id: p.avatar_id,
      score: 0,
    });
  });

  scores.forEach((s) => {
    const total = totals.get(s.session_id);
    if (total) {
      total.score += s.points;
    }
  });

  const sorted = Array.from(totals.values()).sort((a, b) => b.score - a.score);

  return sorted.map((p, i) => ({
    nickname: p.nickname,
    avatar_id: p.avatar_id,
    score: p.score,
    rank: i + 1,
  }));
}

/* ------------------------------------------------------------------ */
/*  Muerte súbita                                                     */
/* ------------------------------------------------------------------ */

export interface TiebreakState {
  tiedPlayers: string[];
  currentQuestionIndex: number;
  eliminated: Set<string>;
  winner?: string;
  active: boolean;
}

export function createTiebreak(tiedPlayers: string[]): TiebreakState {
  return {
    tiedPlayers,
    currentQuestionIndex: 0,
    eliminated: new Set(),
    winner: undefined,
    active: true,
  };
}

export function processTiebreakAnswer(
  state: TiebreakState,
  playerId: string,
  correct: boolean
): { eliminated?: string; winner?: string; gameOver: boolean } {
  if (!correct) {
    state.eliminated.add(playerId);

    const remaining = state.tiedPlayers.filter(
      (id) => !state.eliminated.has(id)
    );

    if (remaining.length <= 1) {
      state.winner = remaining[0] || undefined;
      state.active = false;
      return { winner: state.winner, gameOver: true };
    }

    return { eliminated: playerId, gameOver: false };
  }

  // Respondió correctamente, sigue en juego
  return { gameOver: false };
}

export const TIEBREAK_CONFIG = {
  timerSeconds: 10,
  timeDecrement: 2, // 10, 8, 6, 4, 2...
} as const;
