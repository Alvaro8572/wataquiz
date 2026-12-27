import type {
  EligibleQuestionBank,
  Question,
  QuestionBankGroup,
} from "./preguntas";

/* ------------------------------------------------------------------ */
/*  ComboStreak: lógica del minijuego                                 */
/* ------------------------------------------------------------------ */

// Streak ladder: each consecutive correct answer shrinks the clock and
// raises the multiplier. Points per correct answer = 10 × multiplier.
export const COMBO_STREAK_TIMES_MS = [
  15000, 12000, 9000, 6000, 4000,
] as const;
export const COMBO_STREAK_MULTIPLIERS = [1, 1.2, 1.4, 1.6, 1.8] as const;
export const COMBO_STREAK_BASE_POINTS = 10;
export const COMBO_STREAK_MAX_STREAK = 5;

export type ComboStreakPhase = "category" | "question" | "reveal" | "ended";
export type ComboStreakReason = "correct" | "wrong" | "timeout" | "max_streak";

export interface ComboStreakTier {
  index: number;
  timeMs: number;
  multiplier: number;
  points: number;
}

export interface ComboStreakPayload {
  phase: ComboStreakPhase;
  // One entry per round (player id). Built from shuffled cycles so every
  // player gets `roundsPerPlayer` turns in random order.
  roundOrder: string[];
  roundIndex: number;
  totalRounds: number;
  roundsPerPlayer: number;
  activePlayerId?: string;
  tematica?: string;
  subtematica?: string;
  categoryKey?: string;
  categoryBag?: string[];
  lastCategoryKey?: string;
  currentQuestion?: Question;
  // 1..5: position of the current question inside the round's streak.
  questionIndex?: number;
  // Correct answers already accumulated in this round (0..4 while asking).
  streak?: number;
  roundPoints?: number;
  usedQuestionIds?: string[];
  questionStartedAt?: number;
  timerEndsAt?: string;
  roundOver?: boolean;
  lastReason?: ComboStreakReason;
  completed?: boolean;
  // Modo Batallón: estado de power-up de la pregunta en curso (se resetea
  // en cada askComboQuestion cuando el modo es batallon).
  powerUpUsedBy?: string | null;
  plusFiveActive?: boolean;
  shieldActive?: boolean;
  shieldUsed?: boolean;
  filteredOptions?: string[] | null;
}

export interface ComboAnswerResult {
  correct: boolean;
  timedOut: boolean;
  points: number;
  multiplier: number;
  streak: number;
  roundPoints: number;
  roundOver: boolean;
  reason: ComboStreakReason;
  answeredBy: string;
  correcta: string;
}

export function comboCategoryKey(
  tematica: string,
  subtematica: string
): string {
  return `${tematica}::${subtematica}`;
}

export function getComboTier(streak: number): ComboStreakTier {
  const safe = Number.isFinite(streak) ? Math.max(0, Math.floor(streak)) : 0;
  const index = Math.min(safe, COMBO_STREAK_TIMES_MS.length - 1);
  const multiplier = COMBO_STREAK_MULTIPLIERS[index];
  return {
    index,
    timeMs: COMBO_STREAK_TIMES_MS[index],
    multiplier,
    points: Math.round(COMBO_STREAK_BASE_POINTS * multiplier),
  };
}

function shuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function buildComboRoundOrder(
  playerIds: string[],
  roundsPerPlayer: number
): string[] {
  const rounds = Math.max(1, Math.floor(roundsPerPlayer));
  const order: string[] = [];
  for (let cycle = 0; cycle < rounds; cycle++) {
    order.push(...shuffle(playerIds));
  }
  return order;
}

export function createComboStreakPayload(
  playerIds: string[],
  roundsPerPlayer: number
): ComboStreakPayload {
  const normalizedRounds = Math.max(1, Math.floor(roundsPerPlayer));
  const roundOrder = buildComboRoundOrder(playerIds, normalizedRounds);
  return {
    phase: "category",
    roundOrder,
    roundIndex: 0,
    totalRounds: roundOrder.length,
    roundsPerPlayer: normalizedRounds,
    categoryBag: [],
    usedQuestionIds: [],
    questionStartedAt: 0,
    streak: 0,
    roundPoints: 0,
    roundOver: false,
  };
}

export function findComboGroup(
  bank: EligibleQuestionBank,
  payload: ComboStreakPayload
): QuestionBankGroup | null {
  if (payload.categoryKey) {
    const byKey = bank.groups.find(
      (group) =>
        comboCategoryKey(group.tematica, group.subtematica) ===
        payload.categoryKey
    );
    if (byKey) return byKey;
  }
  if (payload.tematica && payload.subtematica) {
    return (
      bank.groups.find(
        (group) =>
          group.tematica === payload.tematica &&
          group.subtematica === payload.subtematica
      ) ?? null
    );
  }
  return null;
}

/**
 * Picks the next eligible category (temática + subtemática) from a shuffled
 * bag and never repeats the previous round's category when another exists.
 */
export function pickComboCategory(
  bank: EligibleQuestionBank,
  payload: ComboStreakPayload
): { tematica: string; subtematica: string; key: string } | null {
  if (bank.groups.length === 0) return null;

  const groupsByKey = new Map(
    bank.groups.map((group) => [
      comboCategoryKey(group.tematica, group.subtematica),
      group,
    ])
  );
  let bag = (payload.categoryBag ?? []).filter((key) =>
    groupsByKey.has(key)
  );
  if (bag.length === 0) {
    bag = shuffle(
      bank.groups.map((group) =>
        comboCategoryKey(group.tematica, group.subtematica)
      )
    );
  }

  let pickIndex = bag.findIndex((key) => key !== payload.lastCategoryKey);
  if (pickIndex === -1) pickIndex = 0;
  const key = bag[pickIndex];
  bag = bag.filter((_, index) => index !== pickIndex);

  const group = groupsByKey.get(key);
  if (!group) return null;

  payload.categoryBag = bag;
  payload.lastCategoryKey = key;
  payload.categoryKey = key;
  payload.tematica = group.tematica;
  payload.subtematica = group.subtematica;

  return { tematica: group.tematica, subtematica: group.subtematica, key };
}

/**
 * Guarantees the chosen category has enough unused questions for a full
 * 5-question streak by resetting that group's usage when needed.
 */
export function ensureComboCategoryCapacity(
  bank: EligibleQuestionBank,
  payload: ComboStreakPayload
): void {
  const group = findComboGroup(bank, payload);
  if (!group) return;
  const used = new Set(payload.usedQuestionIds ?? []);
  const available = group.questions.filter(
    (question) => !used.has(question.id)
  ).length;
  const needed = Math.min(COMBO_STREAK_MAX_STREAK, group.questions.length);
  if (available < needed) {
    const groupIds = new Set(group.questions.map((question) => question.id));
    payload.usedQuestionIds = (payload.usedQuestionIds ?? []).filter(
      (id) => !groupIds.has(id)
    );
  }
}

export function pickComboQuestion(
  bank: EligibleQuestionBank,
  payload: ComboStreakPayload
): Question | null {
  const group = findComboGroup(bank, payload);
  if (!group || group.questions.length === 0) return null;

  const used = new Set(payload.usedQuestionIds ?? []);
  let available = group.questions.filter((question) => !used.has(question.id));
  if (available.length === 0) {
    const groupIds = new Set(group.questions.map((question) => question.id));
    payload.usedQuestionIds = (payload.usedQuestionIds ?? []).filter(
      (id) => !groupIds.has(id)
    );
    available = group.questions;
  }

  const question =
    available[Math.floor(Math.random() * available.length)];
  if (!question) return null;
  payload.usedQuestionIds = [
    ...(payload.usedQuestionIds ?? []),
    question.id,
  ];
  return question;
}

/**
 * Resolves one question of the active player's streak.
 * - Correct: 10 × current tier multiplier, advances the streak; the 5th
 *   correct answer completes the combo and closes the round.
 * - Wrong/timeout: 0 points for this question, breaks the streak and closes
 *   the round while keeping the points already earned ("conserva puntos").
 */
export function applyComboAnswer(
  payload: ComboStreakPayload,
  answer: string,
  timedOut: boolean
): ComboAnswerResult | null {
  const question = payload.currentQuestion;
  const activePlayerId = payload.activePlayerId;
  if (!question || !activePlayerId) return null;

  const priorStreak = Math.max(0, payload.streak ?? 0);
  const tier = getComboTier(priorStreak);
  const correct = !timedOut && answer.length > 0 && answer === question.correcta;

  let points = 0;
  let streak = 0;
  let roundOver = false;
  let reason: ComboStreakReason;

  if (correct) {
    points = tier.points;
    streak = priorStreak + 1;
    payload.streak = streak;
    payload.roundPoints = (payload.roundPoints ?? 0) + points;
    if (streak >= COMBO_STREAK_MAX_STREAK) {
      roundOver = true;
      reason = "max_streak";
    } else {
      reason = "correct";
    }
  } else {
    payload.streak = 0;
    roundOver = true;
    reason = timedOut ? "timeout" : "wrong";
  }

  payload.roundOver = roundOver;
  payload.lastReason = reason;

  return {
    correct,
    timedOut,
    points,
    multiplier: tier.multiplier,
    streak,
    roundPoints: payload.roundPoints ?? 0,
    roundOver,
    reason,
    answeredBy: activePlayerId,
    correcta: question.correcta,
  };
}

export const COMBO_STREAK_CONFIG = {
  maxStreak: COMBO_STREAK_MAX_STREAK,
  basePoints: COMBO_STREAK_BASE_POINTS,
  timesMs: COMBO_STREAK_TIMES_MS,
  multipliers: COMBO_STREAK_MULTIPLIERS,
} as const;
