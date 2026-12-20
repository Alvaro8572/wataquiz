import type { EligibleQuestionBank } from "./preguntas";
import { sanitizeChatMessage, CHAT_MAX_LENGTH } from "./chat-censor";

/* ------------------------------------------------------------------ */
/*  Impostor: constantes y helpers de estado                          */
/* ------------------------------------------------------------------ */

export const IMPOSTOR_ANSWER_MS = 20000;
export const IMPOSTOR_DISCUSSION_MS = 45000;
export const IMPOSTOR_VOTE_MS = 20000;
export const IMPOSTOR_REVEAL_MS = 5000;
export const IMPOSTOR_POINTS_CREW_ACCURATE = 10;
export const IMPOSTOR_POINTS_IMPOSTOR_PER_CREW = 10;
export const IMPOSTOR_CHAT_MAX_LENGTH = CHAT_MAX_LENGTH;
export const IMPOSTOR_CHAT_RATE_MS = 500;
export const IMPOSTOR_CHAT_LOG_LIMIT = 100;

export type ImpostorPhase =
  | "answering"
  | "discussion"
  | "voting"
  | "reveal"
  | "ended";

export interface ImpostorQuestion {
  id: string;
  tematica: string;
  subtematica: string;
  tipo: string;
  enunciado: string;
  opciones: string[];
  correcta: string;
  media_url: string;
  media_type: string;
}

export interface ImpostorChatMessage {
  id: string;
  session_id: string;
  text: string;
  at: number;
}

export interface ImpostorPayload {
  phase: ImpostorPhase;
  round: number;
  question?: ImpostorQuestion;
  impostorId?: string;
  fakeAnswer?: string;
  aliveIds: string[];
  crewCount: number;
  usedQuestionIds: string[];
  answers: Record<string, string>;
  votes: Record<string, string>;
  chatLog: ImpostorChatMessage[];
  chatLastAt: Record<string, number>;
  questionStartedAt?: number;
  discussionStartedAt?: number;
  timerEndsAt?: string;
  completed?: boolean;
}

export interface ImpostorRevealResult {
  session_id: string;
  answer: string;
  votes: number;
  voted_for: string | null;
  voted_for_impostor: boolean;
  points: number;
}

export interface ImpostorRoundOutcome {
  results: ImpostorRevealResult[];
  awarded: Array<{ session_id: string; points: number }>;
  votes_cast: number;
  discovered: boolean;
  impostor_id: string | null;
  eliminated_id: string | null;
  tie: boolean;
  game_over: boolean;
}

export function collectImpostorQuestions(
  bank: EligibleQuestionBank
): ImpostorQuestion[] {
  const questions: ImpostorQuestion[] = [];
  for (const group of bank.groups) {
    for (const question of group.questions) {
      questions.push({
        id: question.id,
        tematica: question.tematica,
        subtematica: question.subtematica,
        tipo: question.tipo,
        enunciado: question.enunciado,
        opciones: [...question.opciones],
        correcta: question.correcta,
        media_url: question.media_url,
        media_type: question.media_type,
      });
    }
  }
  return questions;
}

export function pickImpostorQuestion(
  questions: ImpostorQuestion[],
  usedIds: readonly string[]
): ImpostorQuestion | null {
  if (questions.length === 0) return null;
  const used = new Set(usedIds);
  let available = questions.filter((question) => !used.has(question.id));
  if (available.length === 0) available = questions;
  return available[Math.floor(Math.random() * available.length)] ?? null;
}

export function pickWrongAnswer(question: ImpostorQuestion): string {
  const wrong = question.opciones.filter(
    (option) => option !== question.correcta
  );
  if (wrong.length === 0) return "";
  return wrong[Math.floor(Math.random() * wrong.length)] ?? "";
}

export function pickImpostorId(playerIds: readonly string[]): string | null {
  if (playerIds.length === 0) return null;
  return playerIds[Math.floor(Math.random() * playerIds.length)] ?? null;
}

export function createImpostorPayload(playerIds: readonly string[]): ImpostorPayload {
  const aliveIds = [...playerIds];
  return {
    phase: "answering",
    round: 0,
    aliveIds,
    crewCount: Math.max(0, aliveIds.length - 1),
    usedQuestionIds: [],
    answers: {},
    votes: {},
    chatLog: [],
    chatLastAt: {},
  };
}

export function hasAnsweredImpostor(
  payload: ImpostorPayload,
  playerId: string
): boolean {
  return Object.prototype.hasOwnProperty.call(payload.answers ?? {}, playerId);
}

export function countImpostorSubmitted(
  payload: ImpostorPayload,
  aliveIds: string[]
): number {
  return aliveIds.filter((id) => hasAnsweredImpostor(payload, id)).length;
}

export function submitImpostorAnswer(
  payload: ImpostorPayload,
  playerId: string,
  rawText: string
): { ok: true } | { ok: false; error: string } {
  if (payload.phase !== "answering" || !payload.question) {
    return { ok: false, error: "No hay pregunta activa" };
  }
  if (!payload.aliveIds.includes(playerId)) {
    return { ok: false, error: "Ya estás eliminado" };
  }
  if (hasAnsweredImpostor(payload, playerId)) {
    return { ok: false, error: "Ya respondiste" };
  }
  if (playerId === payload.impostorId) {
    // The impostor defends the assigned wrong answer; input text is ignored.
    payload.answers[playerId] = payload.fakeAnswer ?? "";
    return { ok: true };
  }
  const answer = rawText.trim();
  if (!payload.question.opciones.includes(answer)) {
    return { ok: false, error: "Respuesta inválida" };
  }
  payload.answers[playerId] = answer;
  return { ok: true };
}

export function fillMissingImpostorAnswers(payload: ImpostorPayload): void {
  for (const playerId of payload.aliveIds) {
    if (hasAnsweredImpostor(payload, playerId)) continue;
    payload.answers[playerId] =
      playerId === payload.impostorId ? payload.fakeAnswer ?? "" : "";
  }
}

export function submitImpostorVote(
  payload: ImpostorPayload,
  playerId: string,
  targetId: string
): { ok: true; votedCount: number } | { ok: false; error: string } {
  if (payload.phase !== "voting") {
    return { ok: false, error: "No hay votación activa" };
  }
  if (!payload.aliveIds.includes(playerId)) {
    return { ok: false, error: "Ya estás eliminado" };
  }
  if (Object.prototype.hasOwnProperty.call(payload.votes ?? {}, playerId)) {
    return { ok: false, error: "Ya votaste" };
  }
  if (!payload.aliveIds.includes(targetId)) {
    return { ok: false, error: "Jugador inválido" };
  }
  if (targetId === playerId) {
    return { ok: false, error: "No puedes votarte a ti mismo" };
  }
  payload.votes[playerId] = targetId;
  return { ok: true, votedCount: Object.keys(payload.votes).length };
}

export function countImpostorVotes(
  payload: ImpostorPayload,
  aliveIds: string[]
): number {
  const alive = new Set(aliveIds);
  let count = 0;
  for (const [voterId, targetId] of Object.entries(payload.votes ?? {})) {
    if (alive.has(voterId) && alive.has(targetId)) count++;
  }
  return count;
}

export function resolveImpostorVotes(
  payload: ImpostorPayload,
  aliveIds: string[]
): ImpostorRoundOutcome {
  const alive = aliveIds.filter((id) => typeof id === "string" && id.length > 0);
  const aliveSet = new Set(alive);
  const impostorId =
    payload.impostorId && aliveSet.has(payload.impostorId)
      ? payload.impostorId
      : null;

  const received = new Map<string, number>();
  const validVotes = new Map<string, string>();
  for (const [voterId, targetId] of Object.entries(payload.votes ?? {})) {
    if (!aliveSet.has(voterId) || !aliveSet.has(targetId)) continue;
    validVotes.set(voterId, targetId);
    received.set(targetId, (received.get(targetId) ?? 0) + 1);
  }
  const votesCast = validVotes.size;

  let maxVotes = 0;
  for (const id of alive) {
    maxVotes = Math.max(maxVotes, received.get(id) ?? 0);
  }
  const topIds =
    maxVotes > 0
      ? alive.filter((id) => (received.get(id) ?? 0) === maxVotes)
      : [];
  const tie = maxVotes > 0 && topIds.length > 1;
  const eliminatedId = topIds.length === 1 ? topIds[0] : null;

  const discovered = impostorId !== null && eliminatedId === impostorId;
  const removedCrew =
    eliminatedId !== null && eliminatedId !== impostorId
      ? eliminatedId
      : null;
  const nextAlive = removedCrew
    ? alive.filter((id) => id !== removedCrew)
    : alive;
  const impostorStillAlive =
    impostorId !== null && nextAlive.includes(impostorId);
  const gameOver =
    discovered ||
    (removedCrew !== null && impostorStillAlive && nextAlive.length <= 2) ||
    (impostorId !== null && !impostorStillAlive);

  const pointsById = new Map<string, number>();
  for (const voterId of alive) {
    if (voterId === impostorId) continue;
    const target = validVotes.get(voterId);
    if (target && target === impostorId) {
      pointsById.set(voterId, IMPOSTOR_POINTS_CREW_ACCURATE);
    }
  }
  if (gameOver && !discovered && impostorId && impostorStillAlive) {
    const crewCount = Math.max(1, payload.crewCount ?? alive.length - 1);
    pointsById.set(
      impostorId,
      IMPOSTOR_POINTS_IMPOSTOR_PER_CREW * crewCount
    );
  }

  const results: ImpostorRevealResult[] = alive.map((sessionId) => {
    const votedFor = validVotes.get(sessionId) ?? null;
    return {
      session_id: sessionId,
      answer: payload.answers[sessionId] ?? "",
      votes: received.get(sessionId) ?? 0,
      voted_for: votedFor,
      voted_for_impostor: Boolean(impostorId && votedFor === impostorId),
      points: pointsById.get(sessionId) ?? 0,
    };
  });
  results.sort((a, b) => {
    if (b.votes !== a.votes) return b.votes - a.votes;
    if (b.points !== a.points) return b.points - a.points;
    return a.session_id < b.session_id ? -1 : a.session_id > b.session_id ? 1 : 0;
  });

  const awarded = results
    .filter((result) => result.points > 0)
    .map((result) => ({
      session_id: result.session_id,
      points: result.points,
    }));

  payload.aliveIds = nextAlive;

  return {
    results,
    awarded,
    votes_cast: votesCast,
    discovered,
    impostor_id: impostorId,
    eliminated_id: eliminatedId,
    tie,
    game_over: gameOver,
  };
}

export function appendImpostorChatMessage(
  payload: ImpostorPayload,
  sessionId: string,
  rawText: string,
  now = Date.now()
):
  | { ok: true; message: ImpostorChatMessage }
  | { ok: false; error: string } {
  if (payload.phase !== "discussion") {
    return { ok: false, error: "El chat solo está disponible en la discusión" };
  }
  if (!payload.aliveIds.includes(sessionId)) {
    return { ok: false, error: "Ya estás eliminado" };
  }
  const lastAt = payload.chatLastAt?.[sessionId] ?? 0;
  if (now - lastAt < IMPOSTOR_CHAT_RATE_MS) {
    return { ok: false, error: "Esperá un momento antes de escribir de nuevo" };
  }
  if (typeof rawText !== "string") {
    return { ok: false, error: "Mensaje inválido" };
  }
  const text = sanitizeChatMessage(rawText, IMPOSTOR_CHAT_MAX_LENGTH);
  if (!text) {
    return { ok: false, error: "El mensaje está vacío" };
  }
  const message: ImpostorChatMessage = {
    id: `msg_${now}_${Math.random().toString(36).slice(2, 8)}`,
    session_id: sessionId,
    text,
    at: now,
  };
  payload.chatLastAt[sessionId] = now;
  payload.chatLog.push(message);
  if (payload.chatLog.length > IMPOSTOR_CHAT_LOG_LIMIT) {
    payload.chatLog = payload.chatLog.slice(-IMPOSTOR_CHAT_LOG_LIMIT);
  }
  return { ok: true, message };
}

export const IMPOSTOR_CONFIG = {
  answerMs: IMPOSTOR_ANSWER_MS,
  discussionMs: IMPOSTOR_DISCUSSION_MS,
  voteMs: IMPOSTOR_VOTE_MS,
  revealMs: IMPOSTOR_REVEAL_MS,
  crewAccuratePoints: IMPOSTOR_POINTS_CREW_ACCURATE,
  impostorPointsPerCrew: IMPOSTOR_POINTS_IMPOSTOR_PER_CREW,
  chatMaxLength: IMPOSTOR_CHAT_MAX_LENGTH,
  chatRateMs: IMPOSTOR_CHAT_RATE_MS,
} as const;
