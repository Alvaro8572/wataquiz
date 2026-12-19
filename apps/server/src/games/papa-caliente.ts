/* ------------------------------------------------------------------ */
/*  Papa caliente: lógica del minijuego                               */
/* ------------------------------------------------------------------ */

export interface PapaCalientePayload {
  // Orden de pase sorteado al inicio
  passOrder: string[];
  // Índice actual en passOrder (quién tiene la papa)
  currentHolderIndex: number;
  // Jugadores eliminados de esta ronda
  eliminated: Set<string>;
  // Cronómetro general (60s)
  timerEndsAt?: string;
  // Ronda actual
  round: number;
  // Si la ronda terminó
  roundOver: boolean;
  // Ganador de la ronda
  winner?: string;
  // Puntos acumulados por jugador en esta ronda
  roundScores: Map<string, number>;
}

/* ------------------------------------------------------------------ */
/*  Crear payload inicial                                             */
/* ------------------------------------------------------------------ */

export function createPapaCalientePayload(
  turnOrder: string[]
): PapaCalientePayload {
  // Sortear orden de pase aleatorio
  const shuffled = [...turnOrder].sort(() => Math.random() - 0.5);
  const firstHolder = shuffled[0];

  return {
    passOrder: shuffled,
    currentHolderIndex: 0,
    eliminated: new Set(),
    round: 1,
    roundOver: false,
    roundScores: new Map(),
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
  timerSeconds: 60,
  winnerPoints: 5,
  explosionPoints: 0, // +3 eliminado por decisión del usuario
} as const;
