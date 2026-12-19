import { GameState, MinigameSchema, PhaseSchema } from "@wataquiz/shared";
import { z } from "zod";

/* ------------------------------------------------------------------ */
/*  Preguntas: config del minijuego                                   */
/* ------------------------------------------------------------------ */

const PREGUNTAS_TIMER_SECONDS = 15;

/* ------------------------------------------------------------------ */
/*  Estado del minijuego Preguntas                                    */
/* ------------------------------------------------------------------ */

export interface PreguntasPayload {
  currentPlayerIndex: number; // índice en turn_order
  repetition: number;         // 1..repeticiones.preguntas
  questionsAsked: number;     // total preguntas hechas en esta repetición
  currentQuestion?: {
    id: string;
    tematica: string;
    subtematica: string;
    tipo: string;
    enunciado: string;
    opciones: string[];
    correcta: string;
    media_url?: string;
    media_type?: string;
  };
  timerEndsAt?: string;
  answers: Map<string, { answer: string; correct: boolean; responseTimeMs: number }>;
  completed: boolean;
}

/* ------------------------------------------------------------------ */
/*  Crear payload inicial                                             */
/* ------------------------------------------------------------------ */

export function createPreguntasPayload(
  turnOrder: string[],
  repeticionesPreguntas: number
): PreguntasPayload {
  return {
    currentPlayerIndex: 0,
    repetition: 1,
    questionsAsked: 0,
    answers: new Map(),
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
  const totalQuestions = turnOrder.length * repeticionesPreguntas;

  if (payload.questionsAsked >= totalQuestions) {
    payload.completed = true;
    return { nextPlayerId: null, gameOver: true };
  }

  // Avanzar al siguiente jugador (circular)
  payload.currentPlayerIndex = (payload.currentPlayerIndex + 1) % turnOrder.length;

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

  const correct = answer === currentQuestion.correcta;
  let points = 0;
  let bonus = 0;

  if (correct) {
    points = 10;
    // Bonus velocidad: 5 × (tiempo restante / tiempo total)
    // responseTimeMs es cuánto tardó; si es 0, bonus máximo
    const timeRatio = Math.max(0, 1 - responseTimeMs / (PREGUNTAS_TIMER_SECONDS * 1000));
    bonus = Math.round(5 * timeRatio);
    points += bonus;
  }

  payload.answers.set(playerId, { answer, correct, responseTimeMs });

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
  payload.answers.set(playerId, { answer: "", correct: false, responseTimeMs: PREGUNTAS_TIMER_SECONDS * 1000 });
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
