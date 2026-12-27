import type { Question } from "./preguntas";

/* ------------------------------------------------------------------ */
/*  Papa caliente: lógica del minijuego                               */
/* ------------------------------------------------------------------ */

export type PapaCalientePhase = "waiting" | "question" | "reveal" | "ended";

export interface PapaCalientePayload {
  // Orden de pase sorteado al inicio de la ronda
  passOrder: string[];
  // Índice actual en passOrder (quién tiene la papa)
  currentHolderIndex: number;
  // Jugadores eliminados de esta ronda
  eliminated: Set<string>;
  // Cronómetro conjunto de la ronda (30s compartidos; solo se reinicia al llegar a 0 o en nueva ronda)
  timerEndsAt?: string;
  // Ronda actual
  round: number;
  // Si la ronda terminó
  roundOver: boolean;
  // Ganador de la ronda
  winner?: string;
  // Puntos acumulados por jugador en esta ronda
  roundScores: Map<string, number>;
  // Fase en curso (para resync/reconexión)
  phase?: PapaCalientePhase;
  // Pregunta activa del turno
  currentQuestion?: Question;
  questionStartedAt?: number;
  // Preguntas ya usadas en esta partida de Papa caliente
  usedQuestionIds?: Set<string>;
  // Modo Batallón: estado de power-up de la pregunta en curso (se resetea
  // en cada askPapaQuestion cuando el modo es batallon).
  powerUpUsedBy?: string | null;
  plusFiveActive?: boolean;
  shieldActive?: boolean;
  shieldUsed?: boolean;
  filteredOptions?: string[] | null;
}

/* ------------------------------------------------------------------ */
/*  Crear payload inicial                                             */
/* ------------------------------------------------------------------ */

export function createPapaCalientePayload(
  turnOrder: string[],
  round = 1
): PapaCalientePayload {
  // Fisher-Yates shuffle for the pass order
  const shuffled = [...turnOrder];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return {
    passOrder: shuffled,
    currentHolderIndex: 0,
    eliminated: new Set(),
    round,
    roundOver: false,
    roundScores: new Map(),
    phase: "waiting",
    questionStartedAt: 0,
    usedQuestionIds: new Set(),
  };
}

/* ------------------------------------------------------------------ */
/*  Pasar la papa al siguiente jugador vivo                           */
/* ------------------------------------------------------------------ */

export function passPotato(
  payload: PapaCalientePayload
): string | null {
  const alive = payload.passOrder.filter(
    (id) => !payload.eliminated.has(id)
  );

  if (alive.length <= 1) {
    payload.roundOver = true;
    payload.winner = alive[0] || undefined;
    return null;
  }

  // El actual holder responde correctamente → pasa al siguiente vivo
  let nextIndex = (payload.currentHolderIndex + 1) % payload.passOrder.length;
  let nextHolder = payload.passOrder[nextIndex];

  // Saltar eliminados
  while (payload.eliminated.has(nextHolder)) {
    nextIndex = (nextIndex + 1) % payload.passOrder.length;
    nextHolder = payload.passOrder[nextIndex];
    if (nextHolder === payload.passOrder[payload.currentHolderIndex]) {
      // Solo queda uno vivo
      payload.roundOver = true;
      payload.winner = nextHolder;
      return null;
    }
  }

  payload.currentHolderIndex = nextIndex;
  return nextHolder;
}

/* ------------------------------------------------------------------ */
/*  Jugador falla → explota                                           */
/* ------------------------------------------------------------------ */

export function onExplosion(
  payload: PapaCalientePayload,
  holderId: string
): { eliminated: string; nextHolder?: string; gameOver: boolean } {
  payload.eliminated.add(holderId);

  const alive = payload.passOrder.filter(
    (id) => !payload.eliminated.has(id)
  );

  if (alive.length <= 1) {
    payload.roundOver = true;
    payload.winner = alive[0] || undefined;
    return { eliminated: holderId, gameOver: true };
  }

  // Nueva papa a jugador aleatorio entre los vivos
  const randomHolder = alive[Math.floor(Math.random() * alive.length)];
  payload.currentHolderIndex = payload.passOrder.indexOf(randomHolder);

  return { eliminated: holderId, nextHolder: randomHolder, gameOver: false };
}

/* ------------------------------------------------------------------ */
/*  Cronómetro agotado                                                */
/* ------------------------------------------------------------------ */

export function onTimerExpired(
  payload: PapaCalientePayload
): { eliminated: string; nextHolder?: string; gameOver: boolean } {
  const holderId = payload.passOrder[payload.currentHolderIndex];

  if (!holderId) {
    return { eliminated: "", gameOver: true };
  }

  return onExplosion(payload, holderId);
}

/* ------------------------------------------------------------------ */
/*  Validaciones                                                      */
/* ------------------------------------------------------------------ */

export const PAPA_CALIENTE_CONFIG = {
  timerSeconds: 30,
  winnerPoints: 20,
  // F1 rules decision: explosion bonus was removed; only the round winner scores.
  explosionPoints: 0,
} as const;
