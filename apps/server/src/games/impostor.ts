import type { EligibleQuestionBank } from "./preguntas";

/* ------------------------------------------------------------------ */
/*  Impostor: constantes y helpers de estado                          */
/* ------------------------------------------------------------------ */

export const IMPOSTOR_ANSWER_MS = 20000;
export const IMPOSTOR_VOTE_MS = 20000;
export const IMPOSTOR_REVEAL_MS = 5000;
export const IMPOSTOR_POINTS_CREW_ACCURATE = 10;
export const IMPOSTOR_POINTS_IMPOSTOR_PER_CREW = 10;

export type ImpostorPhase = "answering" | "voting" | "reveal" | "ended";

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

export interface ImpostorPayload {
  phase: ImpostorPhase;
  round: number;
  totalRounds: number;
  question?: ImpostorQuestion;
  impostorId?: string;
  fakeAnswer?: string;
  usedQuestionIds: string[];
  answers: Record<string, string>;
  votes: Record<string, string>;
  questionStartedAt?: number;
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

export interface ImpostorVotingOutcome {
  results: ImpostorRevealResult[];
  awarded: Array<{ session_id: string; points: number }>;
  votes_cast: number;
  discovered: boolean;
  impostor_id: string | null;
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

export function createImpostorPayload(totalRounds: number): ImpostorPayload {
  return {
    phase: "answering",
    round: 0,
    totalRounds: Math.max(1, Math.floor(totalRounds)),
    usedQuestionIds: [],
    answers: {},
    votes: {},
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
  playerIds: string[]
): number {
  return playerIds.filter((id) => hasAnsweredImpostor(payload, id)).length;
}

export function submitImpostorAnswer(
  payload: ImpostorPayload,
  playerId: string,
  rawText: string
): { ok: true } | { ok: false; error: string } {
  if (payload.phase !== "answering" || !payload.question) {
    return { ok: false, error: "No hay pregunta activa" };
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

export function fillMissingImpostorAnswers(
  payload: ImpostorPayload,
  playerIds: string[]
): void {
  for (const playerId of playerIds) {
    if (hasAnsweredImpostor(payload, playerId)) continue;
    payload.answers[playerId] =
      playerId === payload.impostorId ? payload.fakeAnswer ?? "" : "";
  }
}

export function submitImpostorVote(
  payload: ImpostorPayload,
  playerId: string,
  targetId: string,
  playerIds: string[]
): { ok: true; votedCount: number } | { ok: false; error: string } {
  if (payload.phase !== "voting") {
    return { ok: false, error: "No hay votación activa" };
  }
  if (Object.prototype.hasOwnProperty.call(payload.votes ?? {}, playerId)) {
    return { ok: false, error: "Ya votaste" };
  }
  const players = new Set(playerIds);
  if (!players.has(playerId)) {
    return { ok: false, error: "No estás en la partida" };
  }
  if (!players.has(targetId)) {
    return { ok: false, error: "Jugador inválido" };
  }
  if (targetId === playerId && playerId !== payload.impostorId) {
    return { ok: false, error: "No puedes votarte a ti mismo" };
  }
  payload.votes[playerId] = targetId;
  return { ok: true, votedCount: Object.keys(payload.votes).length };
}

export function countImpostorVotes(
  payload: ImpostorPayload,
  playerIds: string[]
): number {
  const players = new Set(playerIds);
  let count = 0;
  for (const [voterId, targetId] of Object.entries(payload.votes ?? {})) {
    if (players.has(voterId) && players.has(targetId)) count++;
  }
  return count;
}

export function resolveImpostorVotes(
  payload: ImpostorPayload,
  playerIds: string[]
): ImpostorVotingOutcome {
  const players = new Set(playerIds);
  const impostorId =
    payload.impostorId && players.has(payload.impostorId)
      ? payload.impostorId
      : null;

  const received = new Map<string, number>();
  const validVotes = new Map<string, string>();
  for (const [voterId, targetId] of Object.entries(payload.votes ?? {})) {
    if (!players.has(voterId) || !players.has(targetId)) continue;
    validVotes.set(voterId, targetId);
    received.set(targetId, (received.get(targetId) ?? 0) + 1);
  }
  const votesCast = validVotes.size;

  const impostorVotes = impostorId ? received.get(impostorId) ?? 0 : 0;
  let maxOtherVotes = 0;
  for (const id of playerIds) {
    if (id === impostorId) continue;
    maxOtherVotes = Math.max(maxOtherVotes, received.get(id) ?? 0);
  }
  const discovered = impostorId !== null && impostorVotes > maxOtherVotes;

  const crewCount = Math.max(
    0,
    playerIds.filter((id) => id !== impostorId).length
  );
  const pointsById = new Map<string, number>();
  for (const voterId of playerIds) {
    if (voterId === impostorId) continue;
    const target = validVotes.get(voterId);
    if (target && target === impostorId) {
      pointsById.set(voterId, IMPOSTOR_POINTS_CREW_ACCURATE);
    }
  }
  if (impostorId && !discovered) {
    pointsById.set(
      impostorId,
      IMPOSTOR_POINTS_IMPOSTOR_PER_CREW * crewCount
    );
  }

  const results: ImpostorRevealResult[] = playerIds.map((sessionId) => {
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

  return {
    results,
    awarded,
    votes_cast: votesCast,
    discovered,
    impostor_id: impostorId,
  };
}

export const IMPOSTOR_CONFIG = {
  answerMs: IMPOSTOR_ANSWER_MS,
  voteMs: IMPOSTOR_VOTE_MS,
  revealMs: IMPOSTOR_REVEAL_MS,
  crewAccuratePoints: IMPOSTOR_POINTS_CREW_ACCURATE,
  impostorPointsPerCrew: IMPOSTOR_POINTS_IMPOSTOR_PER_CREW,
} as const;
