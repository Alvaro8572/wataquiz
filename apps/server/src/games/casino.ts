import type {
  EligibleQuestionBank,
  Question,
} from "./preguntas";

/* ------------------------------------------------------------------ */
/*  Casino: lógica pura del minijuego (RNG inyectable)                */
/* ------------------------------------------------------------------ */

export const CASINO_START_COINS = 100;

export const CASINO_SUBGAMES = [
  "ruleta",
  "veintiuna",
  "dados",
  "reloj",
  "todo_o_nada",
] as const;
export type CasinoSubgame = (typeof CASINO_SUBGAMES)[number];

export type CasinoRng = () => number;

/* ------------------------------------------------------------------ */
/*  Constantes y tablas fijas                                         */
/* ------------------------------------------------------------------ */

export const CASINO_RULETA_LOW_MAX = 40;
export const CASINO_RULETA_MEDIUM_MAX = 100;

export function getRuletaTimerMs(value: number): number {
  if (value <= CASINO_RULETA_LOW_MAX) return 15000;
  if (value <= CASINO_RULETA_MEDIUM_MAX) return 12000;
  return 8000;
}

export interface CasinoRuletaCell {
  id: string;
  value: number;
  timerMs: number;
  tier: "low" | "medium" | "high";
}

export const CASINO_RULETA_CELLS: readonly CasinoRuletaCell[] = [
  { id: "c10", value: 10, timerMs: getRuletaTimerMs(10), tier: "low" },
  { id: "c20", value: 20, timerMs: getRuletaTimerMs(20), tier: "low" },
  { id: "c40", value: 40, timerMs: getRuletaTimerMs(40), tier: "low" },
  { id: "c50", value: 50, timerMs: getRuletaTimerMs(50), tier: "medium" },
  { id: "c75", value: 75, timerMs: getRuletaTimerMs(75), tier: "medium" },
  { id: "c100", value: 100, timerMs: getRuletaTimerMs(100), tier: "medium" },
  { id: "c125", value: 125, timerMs: getRuletaTimerMs(125), tier: "high" },
  { id: "c150", value: 150, timerMs: getRuletaTimerMs(150), tier: "high" },
  { id: "c200", value: 200, timerMs: getRuletaTimerMs(200), tier: "high" },
];

export interface CasinoRelojTier {
  tier: number;
  seconds: number;
  timerMs: number;
  multiplier: number;
}

export const CASINO_RELOJ_TIERS: readonly CasinoRelojTier[] = [
  { tier: 1, seconds: 15, timerMs: 15000, multiplier: 1 },
  { tier: 2, seconds: 10, timerMs: 10000, multiplier: 2 },
  { tier: 3, seconds: 5, timerMs: 5000, multiplier: 3 },
];

export const CASINO_RELOJ_BASE_WC = 20;
export const CASINO_DADOS_BASE_WC = 10;
export const CASINO_DADOS_TIMER_MS = 12000;
export const CASINO_VEINTIUNA_LIMIT = 100;
export const CASINO_VEINTIUNA_TIMER_MS = 15000;
export const CASINO_TODO_O_NADA_TIMER_MS = 5000;
export const CASINO_TODO_O_NADA_START_POT = 10;
export const CASINO_VOTING_MS = 20000;

/** Convierte WataCoins finales a puntos: 5 WC = 1 pt, truncando la coma. */
export function casinoWcToPoints(wc: number): number {
  if (!Number.isFinite(wc)) return 0;
  const points = Math.trunc(wc / 5);
  return points === 0 ? 0 : points;
}

export function getRelojTier(tier: number): CasinoRelojTier | null {
  return CASINO_RELOJ_TIERS.find((entry) => entry.tier === tier) ?? null;
}

/* ------------------------------------------------------------------ */
/*  RNG helpers                                                       */
/* ------------------------------------------------------------------ */

function randomIndex(rng: CasinoRng, length: number): number {
  if (length <= 0) return 0;
  const raw = rng();
  const safe = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0;
  return Math.floor(safe * length);
}

function shuffleWithRng<T>(items: readonly T[], rng: CasinoRng): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomIndex(rng, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function rollDado(rng: CasinoRng = Math.random): number {
  return 1 + randomIndex(rng, 6);
}

/** Carta visible de 21 Preguntas: múltiplo de 5 entre 10 y 30 WC. */
export function rollVeintiunaCard(rng: CasinoRng = Math.random): number {
  return 10 + 5 * randomIndex(rng, 5);
}

/* ------------------------------------------------------------------ */
/*  Estado del minijuego                                              */
/* ------------------------------------------------------------------ */

export type CasinoPhase =
  | "voting"
  | "choosing"
  | "question"
  | "decision"
  | "reveal"
  | "ended";
export type CasinoPendingChoice = "ruleta" | "reloj";

export interface CasinoReveal {
  subgame: CasinoSubgame;
  stage: "reveal" | "decision";
  correct: boolean;
  timedOut: boolean;
  answer: string;
  correcta: string;
  /** Cambio de WC aplicado por este evento (0 si no se movió el saldo). */
  delta: number;
  /** WC del jugador activo después de aplicar delta. */
  coins: number;
  coinsByPlayer: Record<string, number>;
  roundOver: boolean;
  round: number;
  total_rounds: number;
  turn: string;
  ruletaValue?: number;
  dado?: number;
  relojTier?: number;
  relojSeconds?: number;
  card?: number;
  cards?: number[];
  pot?: number;
  todoPot?: number;
  bust?: boolean;
  banked?: boolean;
  lostPot?: number;
  nextTimerMs?: number;
}

export interface CasinoPayload {
  phase: CasinoPhase;
  /** Orden de jugadores de la ronda actual (cada uno juega 1 vez). */
  turnOrder: string[];
  /** Índice del jugador activo dentro de turnOrder. */
  turnIndex: number;
  /** Ronda actual (0-based) y total de rondas (repeticiones.casino). */
  roundIndex: number;
  totalRounds: number;
  /** Sub-juego votado para toda esta ronda. */
  roundSubgame?: CasinoSubgame;
  activePlayerId?: string;
  coinsByPlayer: Record<string, number>;
  usedQuestionIds: string[];
  votes?: Record<string, string>;
  pendingChoice?: CasinoPendingChoice;
  subgame?: CasinoSubgame;
  currentQuestion?: Question;
  options?: string[];
  questionStartedAt?: number;
  timerEndsAt?: string;
  timerMs?: number;
  dado?: number;
  ruletaCellId?: string;
  ruletaValue?: number;
  relojTier?: number;
  veintiunaCards?: number[];
  todoPot?: number;
  lastReveal?: CasinoReveal;
  revealEndsAt?: string;
  completed?: boolean;
}

/* ------------------------------------------------------------------ */
/*  Creación, rondas y turnos                                         */
/* ------------------------------------------------------------------ */

export function buildCasinoRoundOrder(
  playerIds: string[],
  rng: CasinoRng = Math.random
): string[] {
  return shuffleWithRng(playerIds, rng);
}

export function createCasinoPayload(
  playerIds: string[],
  roundsPerPlayer: number
): CasinoPayload {
  const coinsByPlayer: Record<string, number> = {};
  for (const id of playerIds) {
    coinsByPlayer[id] = CASINO_START_COINS;
  }
  return {
    phase: "voting",
    turnOrder: [],
    turnIndex: 0,
    roundIndex: 0,
    totalRounds: Math.max(1, Math.floor(roundsPerPlayer)),
    coinsByPlayer,
    usedQuestionIds: [],
    votes: {},
    completed: false,
  };
}

function resetCasinoAttempt(payload: CasinoPayload): void {
  payload.pendingChoice = undefined;
  payload.subgame = undefined;
  payload.currentQuestion = undefined;
  payload.options = undefined;
  payload.questionStartedAt = 0;
  payload.timerEndsAt = undefined;
  payload.timerMs = undefined;
  payload.dado = undefined;
  payload.ruletaCellId = undefined;
  payload.ruletaValue = undefined;
  payload.relojTier = undefined;
  payload.veintiunaCards = [];
  payload.todoPot = undefined;
  payload.lastReveal = undefined;
  payload.revealEndsAt = undefined;
}

/** Arranca una repetición: todos los jugadores votan el sub-juego de la ronda. */
export function beginCasinoRound(
  payload: CasinoPayload,
  playerIds: string[],
  roundIndex: number,
  rng: CasinoRng = Math.random
): boolean {
  if (playerIds.length === 0) return false;
  payload.roundIndex = roundIndex;
  payload.turnOrder = buildCasinoRoundOrder(playerIds, rng);
  payload.turnIndex = 0;
  payload.activePlayerId = payload.turnOrder[0];
  payload.phase = "voting";
  payload.votes = {};
  payload.roundSubgame = undefined;
  resetCasinoAttempt(payload);
  for (const id of playerIds) {
    if (payload.coinsByPlayer[id] === undefined) {
      payload.coinsByPlayer[id] = CASINO_START_COINS;
    }
  }
  return true;
}

export type CasinoActionOutcome =
  | { ok: true; kind: "choose_cell" }
  | { ok: true; kind: "choose_tier" }
  | { ok: true; kind: "question"; question: Question }
  | { ok: false; error: string };

/** Arranca el intento de un jugador dentro de la ronda con el sub-juego votado. */
export function startCasinoAttempt(
  payload: CasinoPayload,
  turnIndex: number,
  bank: EligibleQuestionBank,
  rng: CasinoRng = Math.random
): CasinoActionOutcome {
  const playerId = payload.turnOrder[turnIndex];
  if (!playerId) return { ok: false, error: "No hay jugador para este turno" };
  const subgame = payload.roundSubgame;
  if (!subgame) return { ok: false, error: "No hay sub-juego votado" };

  resetCasinoAttempt(payload);
  payload.turnIndex = turnIndex;
  payload.activePlayerId = playerId;
  payload.subgame = subgame;

  if (subgame === "ruleta") {
    payload.phase = "choosing";
    payload.pendingChoice = "ruleta";
    return { ok: true, kind: "choose_cell" };
  }
  if (subgame === "reloj") {
    payload.phase = "choosing";
    payload.pendingChoice = "reloj";
    return { ok: true, kind: "choose_tier" };
  }

  if (subgame === "veintiuna") {
    payload.veintiunaCards = [];
  } else if (subgame === "todo_o_nada") {
    payload.todoPot = CASINO_TODO_O_NADA_START_POT;
  } else if (subgame === "dados") {
    payload.dado = rollDado(rng);
  }

  const question = prepareQuestion(payload, subgame, bank, rng);
  if (!question) return { ok: false, error: "No hay preguntas disponibles" };
  return { ok: true, kind: "question", question };
}

/* ------------------------------------------------------------------ */
/*  Preguntas y opciones                                              */
/* ------------------------------------------------------------------ */

export function pickCasinoQuestion(
  bank: EligibleQuestionBank,
  payload: CasinoPayload,
  rng: CasinoRng = Math.random
): Question | null {
  if (bank.groups.length === 0) return null;

  // Categoría (temática) primero: cada una pesa igual sin importar cuántas
  // preguntas tenga el banco (así Fútbol no acapara el sorteo).
  const tematicas =
    bank.tematicas.length > 0
      ? bank.tematicas
      : Array.from(new Set(bank.groups.map((group) => group.tematica)));
  const categories = tematicas
    .map((tematica) =>
      bank.groups
        .filter((group) => group.tematica === tematica)
        .flatMap((group) => group.questions)
    )
    .filter((questions) => questions.length > 0);
  if (categories.length === 0) return null;

  const pool = categories[randomIndex(rng, categories.length)];
  if (!pool || pool.length === 0) return null;

  const used = new Set(payload.usedQuestionIds);
  let available = pool.filter((question) => !used.has(question.id));
  if (available.length === 0) {
    // Se agotó la categoría elegida: se reinicia solo esa categoría para
    // que el peso uniforme entre categorías se mantenga en el tiempo.
    const poolIds = new Set(pool.map((question) => question.id));
    payload.usedQuestionIds = payload.usedQuestionIds.filter(
      (id) => !poolIds.has(id)
    );
    available = pool;
  }

  const question = available[randomIndex(rng, available.length)];
  if (!question) return null;
  payload.usedQuestionIds.push(question.id);
  return question;
}

export function buildCasinoOptions(
  question: Question,
  subgame: CasinoSubgame,
  rng: CasinoRng = Math.random
): string[] {
  if (subgame === "todo_o_nada") {
    const wrong = question.opciones.filter((option) => option !== question.correcta);
    const distractor =
      wrong.length > 0 ? wrong[randomIndex(rng, wrong.length)] : question.correcta;
    return distractor === question.correcta
      ? [question.correcta]
      : shuffleWithRng([question.correcta, distractor], rng);
  }
  return shuffleWithRng(question.opciones, rng);
}

export function getCasinoQuestionTimerMs(payload: CasinoPayload): number {
  switch (payload.subgame) {
    case "ruleta":
      return getRuletaTimerMs(payload.ruletaValue ?? 0);
    case "dados":
      return CASINO_DADOS_TIMER_MS;
    case "reloj":
      return getRelojTier(payload.relojTier ?? 1)?.timerMs ?? 15000;
    case "veintiuna":
      return CASINO_VEINTIUNA_TIMER_MS;
    case "todo_o_nada":
      return CASINO_TODO_O_NADA_TIMER_MS;
    default:
      return 15000;
  }
}

function prepareQuestion(
  payload: CasinoPayload,
  subgame: CasinoSubgame,
  bank: EligibleQuestionBank,
  rng: CasinoRng
): Question | null {
  const question = pickCasinoQuestion(bank, payload, rng);
  if (!question) return null;
  payload.subgame = subgame;
  payload.currentQuestion = question;
  payload.options = buildCasinoOptions(question, subgame, rng);
  payload.phase = "question";
  payload.pendingChoice = undefined;
  payload.lastReveal = undefined;
  payload.timerMs = getCasinoQuestionTimerMs(payload);
  payload.questionStartedAt = 0;
  payload.timerEndsAt = undefined;
  return question;
}

/* ------------------------------------------------------------------ */
/*  Acciones de turno                                                 */
/* ------------------------------------------------------------------ */

export type CasinoVoteOutcome =
  | { ok: true; allVoted: boolean }
  | { ok: false; error: string };

function isValidSubgame(value: unknown): value is CasinoSubgame {
  return (
    typeof value === "string" &&
    (CASINO_SUBGAMES as readonly string[]).includes(value)
  );
}

export function allCasinoVotesCast(
  votes: Record<string, string> | undefined,
  voterIds: string[]
): boolean {
  return (
    voterIds.length > 0 &&
    voterIds.every((id) => isValidSubgame(votes?.[id]))
  );
}

export function submitCasinoVote(
  payload: CasinoPayload,
  playerId: string,
  subgame: string,
  voterIds: string[]
): CasinoVoteOutcome {
  if (payload.phase !== "voting") {
    return { ok: false, error: "No es momento de votar" };
  }
  if (!voterIds.includes(playerId)) {
    return { ok: false, error: "No estás en la partida" };
  }
  if (!isValidSubgame(subgame)) {
    return { ok: false, error: "Sub-juego inválido" };
  }
  if (!payload.votes || typeof payload.votes !== "object") {
    payload.votes = {};
  }
  payload.votes[playerId] = subgame;
  return { ok: true, allVoted: allCasinoVotesCast(payload.votes, voterIds) };
}

export function countCasinoVotes(
  votes: Record<string, string> | undefined,
  voterIds: string[]
): Record<CasinoSubgame, number> {
  const counts: Record<CasinoSubgame, number> = {
    ruleta: 0,
    veintiuna: 0,
    dados: 0,
    reloj: 0,
    todo_o_nada: 0,
  };
  if (!votes || typeof votes !== "object") return counts;
  for (const id of voterIds) {
    const vote = votes[id];
    if (isValidSubgame(vote)) counts[vote] += 1;
  }
  return counts;
}

/** Gana el sub-juego más votado; si hay empate, se elige al azar entre los empatados. */
export function pickVotedSubgame(
  votes: Record<string, string> | undefined,
  voterIds: string[],
  rng: CasinoRng = Math.random
): CasinoSubgame {
  const counts = countCasinoVotes(votes, voterIds);
  let max = 0;
  for (const subgame of CASINO_SUBGAMES) {
    if (counts[subgame] > max) max = counts[subgame];
  }
  if (max <= 0) {
    return CASINO_SUBGAMES[randomIndex(rng, CASINO_SUBGAMES.length)];
  }
  const tied = CASINO_SUBGAMES.filter((subgame) => counts[subgame] === max);
  if (tied.length === 1) return tied[0];
  return tied[randomIndex(rng, tied.length)];
}

/** Cierra la votación de la ronda y arranca el primer turno con el sub-juego ganador. */
export function resolveCasinoVoting(
  payload: CasinoPayload,
  voterIds: string[],
  bank: EligibleQuestionBank,
  rng: CasinoRng = Math.random
): CasinoActionOutcome {
  if (payload.phase !== "voting") {
    return { ok: false, error: "No hay votación pendiente" };
  }
  const subgame = pickVotedSubgame(payload.votes, voterIds, rng);
  payload.roundSubgame = subgame;
  return startCasinoAttempt(payload, payload.turnIndex, bank, rng);
}

export function chooseCasinoRuletaCell(
  payload: CasinoPayload,
  cellId: string,
  bank: EligibleQuestionBank,
  rng: CasinoRng = Math.random
): CasinoActionOutcome {
  if (payload.phase !== "choosing" || payload.pendingChoice !== "ruleta") {
    return { ok: false, error: "No hay elección de celda pendiente" };
  }
  const cell = CASINO_RULETA_CELLS.find((entry) => entry.id === cellId);
  if (!cell) return { ok: false, error: "Celda inválida" };

  payload.ruletaCellId = cell.id;
  payload.ruletaValue = cell.value;
  const question = prepareQuestion(payload, "ruleta", bank, rng);
  if (!question) return { ok: false, error: "No hay preguntas disponibles" };
  return { ok: true, kind: "question", question };
}

export function chooseCasinoRelojTier(
  payload: CasinoPayload,
  tier: number,
  bank: EligibleQuestionBank,
  rng: CasinoRng = Math.random
): CasinoActionOutcome {
  if (payload.phase !== "choosing" || payload.pendingChoice !== "reloj") {
    return { ok: false, error: "No hay elección de tiempo pendiente" };
  }
  const selected = getRelojTier(tier);
  if (!selected) return { ok: false, error: "Tier de tiempo inválido" };

  payload.relojTier = selected.tier;
  const question = prepareQuestion(payload, "reloj", bank, rng);
  if (!question) return { ok: false, error: "No hay preguntas disponibles" };
  return { ok: true, kind: "question", question };
}

/* ------------------------------------------------------------------ */
/*  Resolución de respuestas                                          */
/* ------------------------------------------------------------------ */

function applyCoins(
  payload: CasinoPayload,
  playerId: string,
  delta: number
): number {
  const next = (payload.coinsByPlayer[playerId] ?? CASINO_START_COINS) + delta;
  payload.coinsByPlayer[playerId] = next;
  return next;
}

function finishReveal(
  payload: CasinoPayload,
  reveal: CasinoReveal,
  next: "decision" | "turnEnd"
): CasinoAnswerOutcome {
  payload.phase = next === "decision" ? "decision" : "reveal";
  payload.lastReveal = reveal;
  payload.timerEndsAt = undefined;
  payload.timerMs = undefined;
  return { ok: true, next, reveal };
}

export type CasinoAnswerOutcome =
  | { ok: true; next: "decision" | "turnEnd"; reveal: CasinoReveal }
  | { ok: false; error: string };

export function answerCasinoQuestion(
  payload: CasinoPayload,
  answer: string,
  timedOut: boolean,
  rng: CasinoRng = Math.random
): CasinoAnswerOutcome {
  if (payload.phase !== "question") {
    return { ok: false, error: "No hay pregunta activa" };
  }
  const question = payload.currentQuestion;
  const subgame = payload.subgame;
  const activePlayerId = payload.activePlayerId;
  if (!question || !subgame || !activePlayerId) {
    return { ok: false, error: "No hay pregunta activa" };
  }

  const correct =
    !timedOut && typeof answer === "string" && answer.length > 0 && answer === question.correcta;
  const base = {
    subgame,
    correct,
    timedOut: Boolean(timedOut),
    answer: timedOut ? "" : typeof answer === "string" ? answer : "",
    correcta: question.correcta,
    round: payload.roundIndex + 1,
    total_rounds: payload.totalRounds,
    turn: activePlayerId,
  };

  if (subgame === "ruleta") {
    const value = payload.ruletaValue ?? 0;
    const delta = correct ? value : -value;
    const coins = applyCoins(payload, activePlayerId, delta);
    return finishReveal(
      payload,
      {
        ...base,
        stage: "reveal",
        delta,
        coins,
        coinsByPlayer: { ...payload.coinsByPlayer },
        roundOver: true,
        ruletaValue: value,
      },
      "turnEnd"
    );
  }

  if (subgame === "dados") {
    const dado = payload.dado ?? 1;
    const delta = correct ? CASINO_DADOS_BASE_WC * dado : -CASINO_DADOS_BASE_WC;
    const coins = applyCoins(payload, activePlayerId, delta);
    return finishReveal(
      payload,
      {
        ...base,
        stage: "reveal",
        delta,
        coins,
        coinsByPlayer: { ...payload.coinsByPlayer },
        roundOver: true,
        dado,
      },
      "turnEnd"
    );
  }

  if (subgame === "reloj") {
    const tier = getRelojTier(payload.relojTier ?? 1) ?? CASINO_RELOJ_TIERS[0];
    const delta = correct
      ? CASINO_RELOJ_BASE_WC * tier.multiplier
      : -CASINO_RELOJ_BASE_WC;
    const coins = applyCoins(payload, activePlayerId, delta);
    return finishReveal(
      payload,
      {
        ...base,
        stage: "reveal",
        delta,
        coins,
        coinsByPlayer: { ...payload.coinsByPlayer },
        roundOver: true,
        relojTier: tier.tier,
        relojSeconds: tier.seconds,
      },
      "turnEnd"
    );
  }

  if (subgame === "veintiuna") {
    const cards = payload.veintiunaCards ?? [];
    const currentCoins = payload.coinsByPlayer[activePlayerId] ?? CASINO_START_COINS;
    if (correct) {
      const card = rollVeintiunaCard(rng);
      cards.push(card);
      payload.veintiunaCards = cards;
      const pot = cards.reduce((sum, value) => sum + value, 0);
      if (pot > CASINO_VEINTIUNA_LIMIT) {
        return finishReveal(
          payload,
          {
            ...base,
            stage: "reveal",
            delta: 0,
            coins: currentCoins,
            coinsByPlayer: { ...payload.coinsByPlayer },
            roundOver: true,
            card,
            cards: [...cards],
            pot,
            bust: true,
            lostPot: pot,
          },
          "turnEnd"
        );
      }
      return finishReveal(
        payload,
        {
          ...base,
          stage: "decision",
          delta: 0,
          coins: currentCoins,
          coinsByPlayer: { ...payload.coinsByPlayer },
          roundOver: false,
          card,
          cards: [...cards],
          pot,
          nextTimerMs: CASINO_VEINTIUNA_TIMER_MS,
        },
        "decision"
      );
    }
    const lostPot = cards.reduce((sum, value) => sum + value, 0);
    return finishReveal(
      payload,
      {
        ...base,
        stage: "reveal",
        delta: 0,
        coins: currentCoins,
        coinsByPlayer: { ...payload.coinsByPlayer },
        roundOver: true,
        cards: [...cards],
        pot: lostPot,
        lostPot,
      },
      "turnEnd"
    );
  }

  // todo_o_nada
  const potBefore = payload.todoPot ?? CASINO_TODO_O_NADA_START_POT;
  const currentCoins = payload.coinsByPlayer[activePlayerId] ?? CASINO_START_COINS;
  if (correct) {
    const pot = potBefore * 2;
    payload.todoPot = pot;
    return finishReveal(
      payload,
      {
        ...base,
        stage: "decision",
        delta: 0,
        coins: currentCoins,
        coinsByPlayer: { ...payload.coinsByPlayer },
        roundOver: false,
        pot,
        todoPot: pot,
        nextTimerMs: CASINO_TODO_O_NADA_TIMER_MS,
      },
      "decision"
    );
  }
  payload.todoPot = 0;
  return finishReveal(
    payload,
    {
      ...base,
      stage: "reveal",
      delta: 0,
      coins: currentCoins,
      coinsByPlayer: { ...payload.coinsByPlayer },
      roundOver: true,
      pot: 0,
      todoPot: 0,
      lostPot: potBefore,
    },
    "turnEnd"
  );
}

/* ------------------------------------------------------------------ */
/*  Decisiones (21 Preguntas / Todo o Nada)                           */
/* ------------------------------------------------------------------ */

export type CasinoDecision = "hit" | "stand" | "continue" | "collect";

export type CasinoDecisionOutcome =
  | { ok: true; kind: "question"; question: Question }
  | { ok: true; kind: "reveal"; reveal: CasinoReveal }
  | { ok: false; error: string };

export function decideCasino(
  payload: CasinoPayload,
  decision: string,
  bank: EligibleQuestionBank,
  rng: CasinoRng = Math.random
): CasinoDecisionOutcome {
  if (payload.phase !== "decision") {
    return { ok: false, error: "No hay decisión pendiente" };
  }
  const subgame = payload.subgame;
  const activePlayerId = payload.activePlayerId;
  if (!subgame || !activePlayerId) {
    return { ok: false, error: "No hay decisión pendiente" };
  }
  const base = {
    subgame,
    timedOut: false,
    answer: "",
    correcta: payload.currentQuestion?.correcta ?? "",
    round: payload.roundIndex + 1,
    total_rounds: payload.totalRounds,
    turn: activePlayerId,
  };

  if (subgame === "veintiuna") {
    if (decision === "stand") {
      const cards = [...(payload.veintiunaCards ?? [])];
      const pot = cards.reduce((sum, value) => sum + value, 0);
      const delta = pot;
      const coins = applyCoins(payload, activePlayerId, delta);
      const reveal: CasinoReveal = {
        ...base,
        stage: "reveal",
        correct: true,
        delta,
        coins,
        coinsByPlayer: { ...payload.coinsByPlayer },
        roundOver: true,
        cards,
        pot,
        banked: true,
      };
      payload.phase = "reveal";
      payload.lastReveal = reveal;
      payload.timerEndsAt = undefined;
      payload.timerMs = undefined;
      return { ok: true, kind: "reveal", reveal };
    }
    if (decision === "hit") {
      payload.phase = "question";
      const question = prepareQuestion(payload, "veintiuna", bank, rng);
      if (!question) return { ok: false, error: "No hay preguntas disponibles" };
      return { ok: true, kind: "question", question };
    }
    return { ok: false, error: "Decisión inválida" };
  }

  if (subgame === "todo_o_nada") {
    if (decision === "collect") {
      const pot = payload.todoPot ?? 0;
      const delta = pot;
      const coins = applyCoins(payload, activePlayerId, delta);
      const reveal: CasinoReveal = {
        ...base,
        stage: "reveal",
        correct: true,
        delta,
        coins,
        coinsByPlayer: { ...payload.coinsByPlayer },
        roundOver: true,
        pot,
        todoPot: pot,
        banked: true,
      };
      payload.phase = "reveal";
      payload.lastReveal = reveal;
      payload.timerEndsAt = undefined;
      payload.timerMs = undefined;
      return { ok: true, kind: "reveal", reveal };
    }
    if (decision === "continue") {
      payload.phase = "question";
      const question = prepareQuestion(payload, "todo_o_nada", bank, rng);
      if (!question) return { ok: false, error: "No hay preguntas disponibles" };
      return { ok: true, kind: "question", question };
    }
    return { ok: false, error: "Decisión inválida" };
  }

  return { ok: false, error: "Este sub-juego no tiene decisiones" };
}

/* ------------------------------------------------------------------ */
/*  Podio de WataCoins                                                */
/* ------------------------------------------------------------------ */

export interface CasinoPodiumEntry {
  session_id: string;
  nickname: string;
  avatar_id: string;
  wc: number;
  rank: number;
}

export function buildCasinoPodium(
  coinsByPlayer: Record<string, number>,
  players: Array<{
    session_id: string;
    nickname: string;
    avatar_id: string;
  }>
): CasinoPodiumEntry[] {
  return [...players]
    .map((player) => ({
      ...player,
      wc: coinsByPlayer[player.session_id] ?? 0,
    }))
    .sort((a, b) => b.wc - a.wc)
    .map((player, index) => ({
      session_id: player.session_id,
      nickname: player.nickname,
      avatar_id: player.avatar_id,
      wc: player.wc,
      rank: index + 1,
    }));
}
