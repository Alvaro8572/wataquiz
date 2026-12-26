import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

/* ------------------------------------------------------------------ */
/*  Constantes del minijuego Preguntas                                */
/* ------------------------------------------------------------------ */

const PREGUNTAS_TIMER_SECONDS = 15;
const QUESTION_MS = PREGUNTAS_TIMER_SECONDS * 1000;
export const MIN_QUESTIONS_PER_SUBCATEGORY = 5;

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PRIMARY_BANK_PATH = path.resolve(
  MODULE_DIR,
  "../../../../assets/questions-bank.json"
);
const FALLBACK_BANK_PATH = path.resolve(
  process.cwd(),
  "assets/questions-bank.json"
);

/* ------------------------------------------------------------------ */
/*  Tipos del banco de preguntas                                      */
/* ------------------------------------------------------------------ */

export interface Question {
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

export interface QuestionBankGroup {
  tematica: string;
  subtematica: string;
  questions: Question[];
}

export interface EligibleQuestionBank {
  groups: QuestionBankGroup[];
  tematicas: string[];
  subtematicasByTematica: Record<string, string[]>;
}

function createEmptyBank(): EligibleQuestionBank {
  return { groups: [], tematicas: [], subtematicasByTematica: {} };
}

/* ------------------------------------------------------------------ */
/*  Carga y filtrado del banco                                        */
/* ------------------------------------------------------------------ */

export function normalizeMediaUrl(mediaUrl: string): string {
  const trimmed = mediaUrl.trim();
  if (trimmed.startsWith("/assets/")) {
    return trimmed.slice("/assets".length);
  }
  if (trimmed.startsWith("assets/")) {
    return `/${trimmed.slice("assets/".length)}`;
  }
  if (
    !trimmed.startsWith("/") &&
    !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  ) {
    return `/${trimmed}`;
  }
  return trimmed;
}

function readBankFile(): unknown | null {
  const candidates: string[] = [];
  for (const candidate of [PRIMARY_BANK_PATH, FALLBACK_BANK_PATH]) {
    const resolved = path.resolve(candidate);
    if (!candidates.includes(resolved)) {
      candidates.push(resolved);
    }
  }

  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) {
        lastError = new Error(`archivo no encontrado: ${candidate}`);
        continue;
      }
      const text = fs.readFileSync(candidate, "utf8");
      return JSON.parse(text) as unknown;
    } catch (err) {
      lastError = err;
      console.warn(
        `[preguntas] No se pudo leer/parsear el banco en ${candidate}:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  console.warn(
    "[preguntas] Banco de preguntas no disponible; se usará un banco vacío.",
    lastError instanceof Error ? lastError.message : lastError
  );
  return null;
}

function normalizeQuestion(raw: unknown): Question | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;

  if (typeof r.id !== "string" || r.id.length === 0) return null;
  if (typeof r.tematica !== "string" || r.tematica.trim().length === 0) {
    return null;
  }
  if (typeof r.subtematica !== "string") return null;
  if (typeof r.enunciado !== "string") return null;
  if (typeof r.correcta !== "string") return null;
  if (!Array.isArray(r.opciones) || r.opciones.length !== 4) return null;
  if (!r.opciones.every((op): op is string => typeof op === "string")) {
    return null;
  }
  if (!r.opciones.includes(r.correcta)) return null;
  const mediaType = typeof r.media_type === "string" ? r.media_type.trim() : "";
  const rawMediaUrl =
    typeof r.media_url === "string" ? r.media_url.trim() : "";
  // Text-only questions declare media_type "text"; every other question
  // must still provide a media asset.
  if (rawMediaUrl.length === 0 && mediaType !== "text") {
    return null;
  }

  return {
    id: r.id,
    tematica: r.tematica,
    subtematica: r.subtematica,
    tipo: typeof r.tipo === "string" ? r.tipo : "",
    enunciado: r.enunciado,
    opciones: [...r.opciones],
    correcta: r.correcta,
    media_url: rawMediaUrl.length > 0 ? normalizeMediaUrl(rawMediaUrl) : "",
    media_type: mediaType || (rawMediaUrl.length > 0 ? "" : "text"),
  };
}

/**
 * Lee `assets/questions-bank.json`, normaliza los assets y devuelve solo
 * los grupos tematica+subtematica con al menos MIN_QUESTIONS_PER_SUBCATEGORY
 * preguntas válidas (con media, 4 opciones y correcta entre ellas).
 * Nunca lanza: si el archivo falta o está corrupto devuelve banco vacío.
 */
export function loadEligibleBank(): EligibleQuestionBank {
  const raw = readBankFile();
  if (!raw) return createEmptyBank();

  const list = Array.isArray(raw)
    ? raw
    : (raw as { questions?: unknown }).questions;

  if (!Array.isArray(list)) {
    console.warn(
      "[preguntas] Formato de banco inválido (se esperaba { questions: [] })."
    );
    return createEmptyBank();
  }

  const grouped = new Map<string, QuestionBankGroup>();
  for (const rawQuestion of list) {
    const question = normalizeQuestion(rawQuestion);
    if (!question) continue;

    const key = JSON.stringify([question.tematica, question.subtematica]);
    let group = grouped.get(key);
    if (!group) {
      group = {
        tematica: question.tematica,
        subtematica: question.subtematica,
        questions: [],
      };
      grouped.set(key, group);
    }
    group.questions.push(question);
  }

  const groups = Array.from(grouped.values()).filter(
    (group) => group.questions.length >= MIN_QUESTIONS_PER_SUBCATEGORY
  );

  const tematicas: string[] = [];
  const subtematicasByTematica: Record<string, string[]> = {};
  for (const group of groups) {
    if (!tematicas.includes(group.tematica)) {
      tematicas.push(group.tematica);
    }
    if (!subtematicasByTematica[group.tematica]) {
      subtematicasByTematica[group.tematica] = [];
    }
    subtematicasByTematica[group.tematica].push(group.subtematica);
  }

  return { groups, tematicas, subtematicasByTematica };
}

export function getEligibleTematicas(bank: EligibleQuestionBank): string[] {
  return [...bank.tematicas];
}

export function getSubtematicasForTematica(
  bank: EligibleQuestionBank,
  tematica: string
): string[] {
  return [...(bank.subtematicasByTematica[tematica] ?? [])];
}

/**
 * Restricts an eligible bank to the selected tematicas (categories).
 * An omitted/empty selection keeps the full bank for legacy rooms.
 */
export function filterEligibleBankByTematicas(
  bank: EligibleQuestionBank,
  tematicas?: readonly string[] | null
): EligibleQuestionBank {
  if (!tematicas || tematicas.length === 0) return bank;
  const selected = new Set(tematicas);
  const groups = bank.groups.filter((group) => selected.has(group.tematica));
  const filteredTematicas: string[] = [];
  const subtematicasByTematica: Record<string, string[]> = {};
  for (const group of groups) {
    if (!filteredTematicas.includes(group.tematica)) {
      filteredTematicas.push(group.tematica);
    }
    if (!subtematicasByTematica[group.tematica]) {
      subtematicasByTematica[group.tematica] = [];
    }
    subtematicasByTematica[group.tematica].push(group.subtematica);
  }
  return {
    groups,
    tematicas: filteredTematicas,
    subtematicasByTematica,
  };
}

/* ------------------------------------------------------------------ */
/*  Ruleta: selección autoritativa                                    */
/* ------------------------------------------------------------------ */

export interface RouletteSelection {
  tematica: string;
  subtematica: string;
  question: Question;
}

export function pickRouletteSelection(
  bank: EligibleQuestionBank,
  usedQuestionIds: Set<string>
): RouletteSelection | null {
  if (bank.groups.length === 0) return null;

  const tematicas =
    bank.tematicas.length > 0
      ? bank.tematicas
      : Array.from(new Set(bank.groups.map((g) => g.tematica)));
  if (tematicas.length === 0) return null;

  const tematica = tematicas[Math.floor(Math.random() * tematicas.length)];
  const groupsForTematica = bank.groups.filter((g) => g.tematica === tematica);
  if (groupsForTematica.length === 0) return null;

  const group =
    groupsForTematica[Math.floor(Math.random() * groupsForTematica.length)];
  if (!group || group.questions.length === 0) return null;

  let available = group.questions.filter((q) => !usedQuestionIds.has(q.id));
  if (available.length === 0) {
    // Se agotó la subcategoría: se reinicia solo para ese grupo.
    for (const q of group.questions) {
      usedQuestionIds.delete(q.id);
    }
    available = group.questions;
  }

  const question = available[Math.floor(Math.random() * available.length)];
  if (!question) return null;

  usedQuestionIds.add(question.id);
  return { tematica: group.tematica, subtematica: group.subtematica, question };
}

export function shuffleQuestionOptions(question: Question): string[] {
  const opciones = [...question.opciones];
  for (let i = opciones.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [opciones[i], opciones[j]] = [opciones[j], opciones[i]];
  }
  return opciones;
}

/* ------------------------------------------------------------------ */
/*  Estado del minijuego Preguntas                                    */
/* ------------------------------------------------------------------ */

export type PreguntasPhase = "roulette" | "question" | "reveal" | "ended";

export interface PreguntasPayload {
  phase: PreguntasPhase;
  currentPlayerIndex: number; // índice en turn_order
  repetition: number;         // 1..repeticiones.preguntas
  totalRepetitions: number;
  questionsAsked: number;     // total preguntas hechas en la partida
  currentQuestion?: Question;
  selectedTematica?: string;
  selectedSubtematica?: string;
  questionStartedAt: number;  // ms epoch en que se emitió la pregunta
  timerEndsAt?: string;
  answers: Map<
    string,
    { answer: string; correct: boolean; responseTimeMs: number }
  >;
  usedQuestionIds: Set<string>;
  bank: EligibleQuestionBank;
  completed: boolean;
  // Batallón (solo cuando current_minigame === "batallon"): estado de
  // power-ups de la pregunta en curso. Se resetea en cada emitQuestion.
  powerUpUsedBy?: string | null;
  plusFiveActive?: boolean;
  shieldActive?: boolean;
  shieldUsed?: boolean;
  filteredOptions?: string[] | null;
}

/* ------------------------------------------------------------------ */
/*  Crear payload inicial                                             */
/* ------------------------------------------------------------------ */

export function createPreguntasPayload(
  turnOrder: string[],
  repeticionesPreguntas: number,
  bank: EligibleQuestionBank = loadEligibleBank()
): PreguntasPayload {
  return {
    phase: "roulette",
    currentPlayerIndex: 0,
    repetition: 1,
    totalRepetitions: Math.max(1, Math.floor(repeticionesPreguntas)),
    questionsAsked: 0,
    questionStartedAt: 0,
    answers: new Map(),
    usedQuestionIds: new Set(),
    bank,
    completed: false,
  };
}

/* ------------------------------------------------------------------ */
/*  Avanzar a siguiente jugador                                       */
/* ------------------------------------------------------------------ */

export function nextPlayer(
  payload: PreguntasPayload,
  turnOrder: string[],
  repeticionesPreguntas: number = 1
): { nextPlayerId: string | null; gameOver: boolean } {
  payload.questionsAsked++;

  // Si terminamos todas las repeticiones para todos los jugadores
  const totalQuestions =
    turnOrder.length * Math.max(1, Math.floor(repeticionesPreguntas));

  if (turnOrder.length === 0 || payload.questionsAsked >= totalQuestions) {
    payload.completed = true;
    return { nextPlayerId: null, gameOver: true };
  }

  // Avanzar al siguiente jugador (circular)
  payload.currentPlayerIndex =
    (payload.currentPlayerIndex + 1) % turnOrder.length;

  // Si volvimos al inicio, es una nueva repetición
  if (payload.currentPlayerIndex === 0) {
    payload.repetition++;
  }

  return {
    nextPlayerId: turnOrder[payload.currentPlayerIndex],
    gameOver: false,
  };
}

/* ------------------------------------------------------------------ */
/*  Procesar respuesta                                                */
/* ------------------------------------------------------------------ */

export function processAnswer(
  payload: PreguntasPayload,
  playerId: string,
  answer: string,
  responseTimeMs: number
): { correct: boolean; points: number; bonus: number } {
  const currentQuestion = payload.currentQuestion;
  if (!currentQuestion) {
    return { correct: false, points: 0, bonus: 0 };
  }

  const clampedResponseTime = Number.isFinite(responseTimeMs)
    ? Math.max(0, Math.min(QUESTION_MS, responseTimeMs))
    : QUESTION_MS;

  const correct =
    answer.length > 0 && answer === currentQuestion.correcta;
  let points = 0;
  let bonus = 0;

  if (correct) {
    points = 10;
    // Bonus velocidad: 5 × (tiempo restante / tiempo total)
    // responseTimeMs es cuánto tardó; si es 0, bonus máximo
    const timeRatio = Math.max(0, 1 - clampedResponseTime / QUESTION_MS);
    bonus = Math.round(5 * timeRatio);
    points += bonus;
  }

  payload.answers.set(playerId, {
    answer,
    correct,
    responseTimeMs: clampedResponseTime,
  });

  return { correct, points, bonus };
}

/* ------------------------------------------------------------------ */
/*  Timer expires                                                     */
/* ------------------------------------------------------------------ */

export function onTimerExpired(
  payload: PreguntasPayload,
  playerId: string
): { correct: boolean; points: number } {
  // Si no respondió, falla
  payload.answers.set(playerId, {
    answer: "",
    correct: false,
    responseTimeMs: QUESTION_MS,
  });
  return { correct: false, points: 0 };
}

/* ------------------------------------------------------------------ */
/*  Validaciones                                                      */
/* ------------------------------------------------------------------ */

export const PREGUNTAS_CONFIG = {
  timerSeconds: PREGUNTAS_TIMER_SECONDS,
  maxRepetitions: 5,
  basePoints: 10,
  maxBonus: 5,
} as const;
