import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

/* ------------------------------------------------------------------ */
/*  Respuestas locas: constantes y banco de prompts                   */
/* ------------------------------------------------------------------ */

export const RESPUESTAS_ANSWER_MS = 45000;
export const RESPUESTAS_VOTE_MS = 20000;
export const RESPUESTAS_MAX_ANSWER_LENGTH = 120;
export const RESPUESTAS_POINTS_PER_VOTE = 3;

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PRIMARY_PROMPTS_PATH = path.resolve(
  MODULE_DIR,
  "../../../../assets/respuestas-locas-prompts.json"
);
const FALLBACK_PROMPTS_PATH = path.resolve(
  process.cwd(),
  "assets/respuestas-locas-prompts.json"
);

export interface RespuestasPrompt {
  id: string;
  enunciado: string;
}

export type RespuestasLocasPhase = "answering" | "voting" | "reveal" | "ended";

export interface RespuestasBallotEntry {
  id: string;
  playerId: string;
  text: string;
}

export interface RespuestasLocasPayload {
  phase: RespuestasLocasPhase;
  round: number;
  totalRounds: number;
  prompt?: RespuestasPrompt;
  promptBag: string[];
  answers: Record<string, string>;
  answerIds: Record<string, string>;
  ballot: RespuestasBallotEntry[];
  votes: Record<string, string>;
  totalVotes: Record<string, number>;
  questionStartedAt?: number;
  timerEndsAt?: string;
  completed?: boolean;
}

export interface RespuestasRevealResult {
  answer_id: string | null;
  text: string;
  author: string;
  votes: number;
  points: number;
}

export interface RespuestasVotingOutcome {
  results: RespuestasRevealResult[];
  awarded: Array<{ session_id: string; points: number }>;
  votes_cast: number;
}

function shuffle<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function readPromptsFile(): unknown | null {
  const candidates: string[] = [];
  for (const candidate of [PRIMARY_PROMPTS_PATH, FALLBACK_PROMPTS_PATH]) {
    const resolved = path.resolve(candidate);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  }

  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      return JSON.parse(fs.readFileSync(candidate, "utf8")) as unknown;
    } catch (err) {
      console.warn(
        `[respuestas-locas] No se pudo leer/parsear prompts en ${candidate}:`,
        err instanceof Error ? err.message : err
      );
    }
  }
  console.warn("[respuestas-locas] Prompts no disponibles; se usará lista vacía.");
  return null;
}

export function loadRespuestasPrompts(): RespuestasPrompt[] {
  const raw = readPromptsFile();
  if (!raw) return [];
  const list = Array.isArray(raw)
    ? raw
    : (raw as { prompts?: unknown }).prompts;
  if (!Array.isArray(list)) return [];

  const prompts: RespuestasPrompt[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const enunciado =
      typeof entry.enunciado === "string" ? entry.enunciado.trim() : "";
    if (!id || !enunciado || seen.has(id)) continue;
    seen.add(id);
    prompts.push({ id, enunciado });
  }
  return prompts;
}

/* ------------------------------------------------------------------ */
/*  Estado y helpers                                                  */
/* ------------------------------------------------------------------ */

export function createRespuestasPayload(
  totalRounds: number
): RespuestasLocasPayload {
  return {
    phase: "answering",
    round: 0,
    totalRounds: Math.max(1, Math.floor(totalRounds)),
    promptBag: [],
    answers: {},
    answerIds: {},
    ballot: [],
    votes: {},
    totalVotes: {},
  };
}

export function pickRespuestasPrompt(
  prompts: RespuestasPrompt[],
  payload: RespuestasLocasPayload
): RespuestasPrompt | null {
  if (prompts.length === 0) return null;
  const byId = new Map(prompts.map((prompt) => [prompt.id, prompt]));

  let bag = (payload.promptBag ?? []).filter((id) => byId.has(id));
  if (bag.length === 0) {
    bag = shuffle(prompts.map((prompt) => prompt.id));
    if (bag.length > 1 && payload.prompt && bag[0] === payload.prompt.id) {
      [bag[0], bag[1]] = [bag[1], bag[0]];
    }
  }

  const id = bag.shift();
  if (!id) return null;
  const prompt = byId.get(id);
  if (!prompt) return null;
  payload.promptBag = bag;
  return prompt;
}

export function normalizeAnswerText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function hasAnswered(
  payload: RespuestasLocasPayload,
  playerId: string
): boolean {
  return Object.prototype.hasOwnProperty.call(payload.answers ?? {}, playerId);
}

export function submitRespuestasAnswer(
  payload: RespuestasLocasPayload,
  playerId: string,
  rawText: string
): { ok: true } | { ok: false; error: string } {
  if (hasAnswered(payload, playerId)) {
    return { ok: false, error: "Ya respondiste" };
  }
  const text = normalizeAnswerText(rawText);
  if (text.length > RESPUESTAS_MAX_ANSWER_LENGTH) {
    return {
      ok: false,
      error: `La respuesta es demasiado larga (máx. ${RESPUESTAS_MAX_ANSWER_LENGTH} caracteres)`,
    };
  }
  payload.answers[playerId] = text;
  return { ok: true };
}

export function fillMissingRespuestasAnswers(
  payload: RespuestasLocasPayload,
  playerIds: string[]
): void {
  for (const playerId of playerIds) {
    if (!hasAnswered(payload, playerId)) {
      payload.answers[playerId] = "";
    }
  }
}

export function buildRespuestasBallot(
  payload: RespuestasLocasPayload,
  playerIds: string[]
): RespuestasBallotEntry[] {
  payload.answerIds = {};
  payload.votes = {};
  payload.ballot = [];

  const withText = shuffle(
    playerIds.filter((id) => (payload.answers[id] ?? "").length > 0)
  );
  payload.ballot = withText.map((playerId, index) => {
    const id = `a${index + 1}`;
    payload.answerIds[playerId] = id;
    return { id, playerId, text: payload.answers[playerId] ?? "" };
  });
  return payload.ballot;
}

export function submitRespuestasVote(
  payload: RespuestasLocasPayload,
  playerId: string,
  answerId: string
): { ok: true; votedCount: number } | { ok: false; error: string } {
  if (Object.prototype.hasOwnProperty.call(payload.votes ?? {}, playerId)) {
    return { ok: false, error: "Ya votaste" };
  }
  const entry = (payload.ballot ?? []).find((item) => item.id === answerId);
  if (!entry) {
    return { ok: false, error: "Respuesta inválida" };
  }
  if (entry.playerId === playerId) {
    return { ok: false, error: "No puedes votar tu propia respuesta" };
  }
  payload.votes[playerId] = answerId;
  return { ok: true, votedCount: Object.keys(payload.votes).length };
}

export function countRespuestasVotes(
  payload: RespuestasLocasPayload,
  playerIds: string[]
): number {
  const players = new Set(playerIds);
  const ballotIds = new Set((payload.ballot ?? []).map((entry) => entry.id));
  let count = 0;
  for (const [voterId, answerId] of Object.entries(payload.votes ?? {})) {
    if (players.has(voterId) && ballotIds.has(answerId)) count++;
  }
  return count;
}

export function resolveRespuestasVotes(
  payload: RespuestasLocasPayload,
  playerIds: string[]
): RespuestasVotingOutcome {
  const players = new Set(playerIds);
  const ballotById = new Map(
    (payload.ballot ?? []).map((entry) => [entry.id, entry])
  );

  const votesByAnswer = new Map<string, number>();
  let votesCast = 0;
  for (const [voterId, answerId] of Object.entries(payload.votes ?? {})) {
    if (!players.has(voterId)) continue;
    if (!ballotById.has(answerId)) continue;
    votesByAnswer.set(answerId, (votesByAnswer.get(answerId) ?? 0) + 1);
    votesCast++;
  }

  const results: RespuestasRevealResult[] = playerIds.map((playerId) => {
    const answerId = payload.answerIds?.[playerId] ?? null;
    const votes = answerId ? votesByAnswer.get(answerId) ?? 0 : 0;
    const points = votes * RESPUESTAS_POINTS_PER_VOTE;
    if (votes > 0) {
      payload.totalVotes[playerId] = (payload.totalVotes[playerId] ?? 0) + votes;
    }
    return {
      answer_id: answerId,
      text: payload.answers[playerId] ?? "",
      author: playerId,
      votes,
      points,
    };
  });

  results.sort((a, b) => {
    const aEmpty = a.text.length === 0 ? 1 : 0;
    const bEmpty = b.text.length === 0 ? 1 : 0;
    if (aEmpty !== bEmpty) return aEmpty - bEmpty;
    return b.votes - a.votes;
  });

  const awarded = results
    .filter((result) => result.points > 0)
    .map((result) => ({ session_id: result.author, points: result.points }));

  return { results, awarded, votes_cast: votesCast };
}

export const RESPUESTAS_LOCAS_CONFIG = {
  answerMs: RESPUESTAS_ANSWER_MS,
  voteMs: RESPUESTAS_VOTE_MS,
  maxAnswerLength: RESPUESTAS_MAX_ANSWER_LENGTH,
  pointsPerVote: RESPUESTAS_POINTS_PER_VOTE,
} as const;
