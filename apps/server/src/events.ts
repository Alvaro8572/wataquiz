import { Server as SocketIOServer, Socket } from "socket.io";
import { createServer } from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import {
  ClientToServerEvents,
  ServerToClientEvents,
  RoomConfigSchema,
  GameState,
} from "@wataquiz/shared";
import { z } from "zod";
import {
  createRoom,
  joinRoom,
  getRoom,
  leaveRoom,
  updateRoomConfig,
  startCountdown,
  startGame,
  getPublicRooms,
  saveScore,
  getLeaderboard,
  resolveRematch,
  hydrateRoomById,
  fetchUserSession,
  persistGameState,
  persistRoomAndGameState,
  persistSessionConnected,
  persistSessionOffline,
  flushPersistence,
  rooms as roomsStore,
  type RoomMemory,
} from "./rooms";
import {
  createPreguntasPayload,
  nextPlayer,
  processAnswer,
  loadEligibleBank,
  filterEligibleBankByTematicas,
  pickRouletteSelection,
  shuffleQuestionOptions,
  getEligibleTematicas,
  getSubtematicasForTematica,
  type PreguntasPayload,
  type Question,
} from "./games/preguntas";
import {
  createPapaCalientePayload,
  passPotato,
  onExplosion,
  PAPA_CALIENTE_CONFIG,
  type PapaCalientePayload,
} from "./games/papa-caliente";
import {
  createComboStreakPayload,
  pickComboCategory,
  ensureComboCategoryCapacity,
  pickComboQuestion,
  applyComboAnswer,
  getComboTier,
  COMBO_STREAK_MAX_STREAK,
  type ComboStreakPayload,
  type ComboStreakReason,
} from "./games/combo-streak";
import {
  allCasinoVotesCast,
  answerCasinoQuestion,
  beginCasinoRound,
  buildCasinoPodium,
  casinoWcToPoints,
  chooseCasinoRelojTier,
  chooseCasinoRuletaCell,
  createCasinoPayload,
  decideCasino,
  getCasinoQuestionTimerMs,
  getRelojTier,
  resolveCasinoVoting,
  startCasinoAttempt,
  submitCasinoVote,
  CASINO_VOTING_MS,
  type CasinoPayload,
  type CasinoReveal,
} from "./games/casino";
import {
  createRespuestasPayload,
  loadRespuestasPrompts,
  pickRespuestasPrompt,
  submitRespuestasAnswer,
  hasAnswered,
  fillMissingRespuestasAnswers,
  buildRespuestasBallot,
  submitRespuestasVote,
  countRespuestasVotes,
  resolveRespuestasVotes,
  RESPUESTAS_ANSWER_MS,
  RESPUESTAS_VOTE_MS,
  RESPUESTAS_MAX_ANSWER_LENGTH,
  type RespuestasLocasPayload,
  type RespuestasPrompt,
} from "./games/respuestas-locas";
import {
  createImpostorPayload,
  collectImpostorQuestions,
  pickImpostorQuestion,
  pickImpostorId,
  pickWrongAnswer,
  submitImpostorAnswer,
  hasAnsweredImpostor,
  countImpostorSubmitted,
  fillMissingImpostorAnswers,
  submitImpostorVote,
  countImpostorVotes,
  resolveImpostorVotes,
  appendImpostorChatMessage,
  IMPOSTOR_ANSWER_MS,
  IMPOSTOR_DISCUSSION_MS,
  IMPOSTOR_VOTE_MS,
  IMPOSTOR_REVEAL_MS,
  IMPOSTOR_CHAT_MAX_LENGTH,
  type ImpostorPayload,
  type ImpostorQuestion,
  type ImpostorRoundOutcome,
} from "./games/impostor";
import { TIEBREAK_CONFIG } from "./games/leaderboard";
import {
  POWERUP_CATALOG,
  emptyPowerUpInventory,
  normalizePowerUpInventory,
  POWERUP_COST,
  rollPowerUpForFirst,
  rollPowerUpForSecond,
  swordDamage,
  pickSwordTarget,
  filterQuestionOptions,
} from "./games/batallon";
import type {
  PowerUpInventory,
  PowerUpType,
} from "@wataquiz/shared";
import { PowerUpTypeSchema } from "@wataquiz/shared";

dotenv.config();

const PORT = Number(process.env.PORT ?? 4000);
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? "*";

const EXPLICIT_BUILD_ID = (
  process.env.RENDER_GIT_COMMIT ||
  process.env.VITE_BUILD_ID ||
  process.env.BUILD_ID ||
  ""
).trim();

function resolveServerBuildId(): string {
  if (EXPLICIT_BUILD_ID) return EXPLICIT_BUILD_ID;
  // Local development stays compatible with a client without a build id.
  if (process.env.NODE_ENV !== "production") return "dev";
  try {
    const pkgPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../package.json"
    );
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      version?: unknown;
    };
    if (typeof pkg.version === "string" && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    /* ignore */
  }
  return "dev";
}

const SERVER_BUILD_ID = resolveServerBuildId();

function normalizeBuildId(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function isBuildCompatible(clientBuildId: string): boolean {
  if (clientBuildId === SERVER_BUILD_ID) return true;
  // Local development without a build id on either side.
  if (SERVER_BUILD_ID === "dev" && !clientBuildId) return true;
  if (!EXPLICIT_BUILD_ID && !clientBuildId) return true;
  return false;
}

const httpServer = createServer();
const io = new SocketIOServer<ClientToServerEvents, ServerToClientEvents>(httpServer, {
  cors: {
    origin: CORS_ORIGIN,
    methods: ["GET", "POST"],
    credentials: true,
  },
  // Detectar antes desconexiones de móviles/redes inestables (default ~45s).
  pingInterval: 10000,
  pingTimeout: 8000,
});

/* ------------------------------------------------------------------ */
/*  Helpers internos                                                  */
/* ------------------------------------------------------------------ */

// During SIGTERM/SIGINT we must not treat socket disconnects as players
// leaving the room: the next server process will hydrate them from Supabase.
let serverClosing = false;

// Transport disconnects keep the player in the room for this grace window.
// Configurable through DISCONNECT_GRACE_MS (tests use a short value).
function resolveDisconnectGraceMs(): number {
  const raw = process.env.DISCONNECT_GRACE_MS;
  if (raw === undefined || raw === "") return 25000;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 25000;
  return Math.floor(parsed);
}
const DISCONNECT_GRACE_MS = resolveDisconnectGraceMs();

interface GraceTimerEntry {
  timer: NodeJS.Timeout;
  roomId: string;
}
const graceTimers = new Map<string, GraceTimerEntry>();
const offlinePlayersByRoom = new Map<string, Set<string>>();

function getOfflinePlayers(roomId: string): Set<string> {
  let set = offlinePlayersByRoom.get(roomId);
  if (!set) {
    set = new Set<string>();
    offlinePlayersByRoom.set(roomId, set);
  }
  return set;
}

function isSessionOffline(roomId: string, sessionId: string): boolean {
  return offlinePlayersByRoom.get(roomId)?.has(sessionId) ?? false;
}

function clearGraceTimer(sessionId: string): void {
  const entry = graceTimers.get(sessionId);
  if (!entry) return;
  clearTimeout(entry.timer);
  graceTimers.delete(sessionId);
}

function clearRoomGraceTimers(roomId: string): void {
  for (const [sessionId, entry] of Array.from(graceTimers.entries())) {
    if (entry.roomId === roomId) {
      clearTimeout(entry.timer);
      graceTimers.delete(sessionId);
    }
  }
  offlinePlayersByRoom.delete(roomId);
}

function clearAllGraceTimers(): void {
  for (const entry of graceTimers.values()) clearTimeout(entry.timer);
  graceTimers.clear();
  offlinePlayersByRoom.clear();
}

function removeOfflinePlayer(roomId: string, sessionId: string): boolean {
  const set = offlinePlayersByRoom.get(roomId);
  if (!set || !set.delete(sessionId)) return false;
  if (set.size === 0) offlinePlayersByRoom.delete(roomId);
  return true;
}

function emitPlayerOffline(roomId: string, sessionId: string): void {
  getOfflinePlayers(roomId).add(sessionId);
  io.to(roomId).emit("room:playerOffline", { session_id: sessionId });
}

function emitPlayerOnline(roomId: string, sessionId: string): void {
  if (!removeOfflinePlayer(roomId, sessionId)) return;
  io.to(roomId).emit("room:playerOnline", { session_id: sessionId });
}

function scheduleGraceLeave(sessionId: string, roomId: string): void {
  if (serverClosing) return;
  clearGraceTimer(sessionId);
  const timer = setTimeout(() => {
    const current = graceTimers.get(sessionId);
    if (!current || current.timer !== timer) return;
    graceTimers.delete(sessionId);
    if (serverClosing) return;
    processSessionLeave(sessionId);
  }, DISCONNECT_GRACE_MS);
  graceTimers.set(sessionId, { timer, roomId });
}

function getSocketRoom(socket: Socket): string | undefined {
  return (socket.data as any).roomId;
}

function setSocketRoom(socket: Socket, roomId: string): void {
  (socket.data as any).roomId = roomId;
  socket.join(roomId);
}

function clearSocketRoom(socket: Socket): void {
  const roomId = getSocketRoom(socket);
  if (roomId) {
    socket.leave(roomId);
  }
  delete (socket.data as any).roomId;
  delete (socket.data as any).sessionId;
}

function markSessionOffline(sessionId: string): void {
  void persistSessionOffline(sessionId);
}

/**
 * Saca al jugador de la sala (leave explícito, beacon de cierre o desconexión),
 * reasigna anfitrión al azar si hacía falta y avisa al resto.
 * La persistencia de la salida queda encolada en rooms.ts (order-preserving).
 */
function processSessionLeave(sessionId: string): void {
  clearGraceTimer(sessionId);
  const result = leaveRoom(sessionId);
  if (!result) return;

  removeOfflinePlayer(result.roomId, sessionId);

  // Si la sala quedó vacía y se cerró, no debe quedar ningún timer vivo.
  if (result.remaining.length === 0) {
    clearRoomTimer(result.roomId);
    clearBatallonGrantTimer(result.roomId);
    clearRematchState(result.roomId);
    clearCountdown(result.roomId);
    clearGameSyncState(result.roomId);
    clearRoomGraceTimers(result.roomId);
  }

  io.to(result.roomId).emit("room:playerLeft", {
    session_id: sessionId,
    players: result.remaining,
    host_id: result.hostId,
    new_host_id: result.newHostId,
  });

  if (result.remaining.length > 0 && result.comboActiveLeft) {
    void handleComboActivePlayerLeft(result.roomId);
  }
  if (result.remaining.length > 0 && result.respuestasPlayerLeft) {
    handleRespuestasPlayerLeft(result.roomId);
  }
  if (result.remaining.length > 0 && result.impostorPlayerLeft) {
    handleImpostorPlayerLeft(result.roomId);
  }
  if (result.remaining.length > 0 && result.preguntasActiveLeft) {
    handlePreguntasPlayerLeft(result.roomId);
  }
  if (result.remaining.length > 0 && result.papaHolderLeft) {
    handlePapaPlayerLeft(result.roomId);
  }
  if (result.remaining.length > 0 && result.casinoActiveLeft) {
    void handleCasinoActivePlayerLeft(result.roomId);
  } else if (result.remaining.length > 0 && result.casinoVotingLeft) {
    void handleCasinoVotingPlayerLeft(result.roomId);
  }

  const rematch = rematchStates.get(result.roomId);
  if (rematch && result.remaining.length > 0) {
    rematch.ready.delete(sessionId);
    if (rematch.ready.size === 0) {
      // Si se fue el último que había pedido revancha, se cancela el conteo.
      clearRematchState(result.roomId);
      io.to(result.roomId).emit("game:rematchUpdate", {
        ready_ids: [],
        ready_count: 0,
        total: result.remaining.length,
        ends_at: null,
        duration_ms: REMATCH_WINDOW_MS,
      });
    } else {
      broadcastRematchUpdate(result.roomId, result.remaining.length, rematch);
    }
  }
}

function clearSessionSockets(sessionId: string): void {
  for (const sock of io.sockets.sockets.values()) {
    if ((sock.data as any)?.sessionId === sessionId) {
      clearSocketRoom(sock);
    }
  }
}

/** Detaches other sockets bound to the same session without removing the player. */
function detachOtherSockets(sessionId: string, keepSocket: Socket): void {
  for (const sock of io.sockets.sockets.values()) {
    if (sock === keepSocket) continue;
    if ((sock.data as any)?.sessionId === sessionId) {
      clearSocketRoom(sock);
    }
  }
}

function handlePlayerExit(socket: Socket): void {
  if (serverClosing) return;
  const sessionId = (socket.data as any).sessionId as string | undefined;
  clearSocketRoom(socket);
  if (!sessionId) return;
  clearGraceTimer(sessionId);
  processSessionLeave(sessionId);
}

/** Salida por sendBeacon en pagehide: no depende de que el WebSocket alcance a cerrarse. */
function handleSessionExitBeacon(sessionId: string): void {
  if (serverClosing) return;
  clearGraceTimer(sessionId);
  clearSessionSockets(sessionId);
  processSessionLeave(sessionId);
}

function handlePlayerDisconnect(socket: Socket): void {
  const sessionId = (socket.data as any).sessionId as string | undefined;
  const roomId = getSocketRoom(socket);
  if (serverClosing) {
    // Shutdown/deploy: players remain in the room (room_players untouched);
    // only mark the session offline best-effort.
    if (sessionId) markSessionOffline(sessionId);
    return;
  }
  clearSocketRoom(socket);
  if (!sessionId || !roomId) return;
  markSessionOffline(sessionId);

  const memory = getRoom(roomId);
  if (!memory || !memory.players.has(sessionId)) return;

  // Another tab/socket may still be attached to the same session.
  for (const sock of io.sockets.sockets.values()) {
    if (sock !== socket && (sock.data as any)?.sessionId === sessionId) {
      return;
    }
  }

  emitPlayerOffline(roomId, sessionId);
  scheduleGraceLeave(sessionId, roomId);
}

/* ------------------------------------------------------------------ */
/*  Preguntas: timers y flujo de juego                                */
/* ------------------------------------------------------------------ */

const FIRST_TURN_DELAY_MS = 900;
const ROULETTE_TEMATICA_MS = 1500;
const ROULETTE_SUBTEMATICA_MS = 1200;
const REVEAL_MS = 2600;
const QUESTION_MS = 15000;
const LEADERBOARD_MS = 5000;
const ROULETTE_RESULT_HOLD_MS = 3000;
const REMATCH_WINDOW_MS = 15000;
// Papa caliente timings: one shared 30s round clock; it never resets on
// passes/explosions and only restarts when it reaches 0 (or a new round starts).
const PAPA_QUESTION_MS = PAPA_CALIENTE_CONFIG.timerSeconds * 1000;
const PAPA_ROUND_START_DELAY_MS = 900;
const PAPA_TURN_REVEAL_MS = 1600;
const PAPA_ROUND_END_DELAY_MS = 1800;
// ComboStreak timings: category banner, reveal after each answer, initial mount delay.
const COMBO_CATEGORY_MS = 1800;
const COMBO_REVEAL_MS = 2200;
const COMBO_FIRST_ROUND_DELAY_MS = 600;
// Casino timings: initial mount delay, reveal after turn-ending answer, podium hold.
const CASINO_FIRST_TURN_DELAY_MS = 600;
const CASINO_REVEAL_MS = 2200;
const CASINO_PODIUM_MS = 4000;
// Respuestas locas timings: first mount delay and reveal after voting.
const RESPUESTAS_FIRST_DELAY_MS = 600;
const RESPUESTAS_REVEAL_MS = 5000;
// Impostor timings: first mount delay before round 1.
const IMPOSTOR_FIRST_DELAY_MS = 600;
// Minijuegos con flujo completo en el servidor; el resto se saltea hasta implementarse.
const IMPLEMENTED_MINIGAMES = new Set<string>([
  "preguntas",
  "papa_caliente",
  "combostreak",
  "respuestas_locas",
  "impostor",
  "casino",
]);

interface RematchState {
  ready: Set<string>;
  timer: NodeJS.Timeout;
  endsAt: number;
}
const rematchStates = new Map<string, RematchState>();

function clearRematchState(roomId: string): void {
  const state = rematchStates.get(roomId);
  if (!state) return;
  clearTimeout(state.timer);
  rematchStates.delete(roomId);
}

interface CountdownState {
  interval: NodeJS.Timeout;
  timeout: NodeJS.Timeout | null;
}
const countdownStates = new Map<string, CountdownState>();

function clearCountdown(roomId: string): void {
  const state = countdownStates.get(roomId);
  if (!state) return;
  clearInterval(state.interval);
  if (state.timeout) clearTimeout(state.timeout);
  countdownStates.delete(roomId);
}

// Transient live state used to resync a client that reconnects mid-phase
// (so a late phone does not miss roulette/reveal/question events).
interface RouletteSyncState {
  event: {
    stage: "tematica" | "subtematica";
    options: string[];
    selected: string;
    duration_ms: number;
    turn: string;
    round: number;
    tematica?: string;
  };
  startedAt: number;
}
const rouletteStateByRoom = new Map<string, RouletteSyncState>();

interface RevealSyncState {
  event: {
    correcta: string;
    explicacion: string;
    answer: string;
    correct: boolean;
    points: number;
    bonus: number;
    answeredBy: string;
    timedOut: boolean;
  };
  endsAt: number;
}
const revealStateByRoom = new Map<string, RevealSyncState>();

interface PapaRevealSyncState {
  event: any;
  endsAt: number;
}
const papaRevealByRoom = new Map<string, PapaRevealSyncState>();

interface ComboRevealSyncState {
  event: any;
  endsAt: number;
}
const comboRevealByRoom = new Map<string, ComboRevealSyncState>();

interface RespuestasRevealSyncState {
  event: any;
  endsAt: number;
}
const respuestasRevealByRoom = new Map<string, RespuestasRevealSyncState>();

interface ImpostorRevealSyncState {
  event: any;
  endsAt: number;
}
const impostorRevealByRoom = new Map<string, ImpostorRevealSyncState>();

function clearGameSyncState(roomId: string): void {
  rouletteStateByRoom.delete(roomId);
  revealStateByRoom.delete(roomId);
  papaRevealByRoom.delete(roomId);
  comboRevealByRoom.delete(roomId);
  respuestasRevealByRoom.delete(roomId);
  impostorRevealByRoom.delete(roomId);
}

function broadcastRematchUpdate(
  roomId: string,
  total: number,
  state: RematchState
): void {
  const memory = getRoom(roomId);
  const playerIds = memory
    ? new Set(memory.players.keys())
    : new Set<string>();
  const readyIds = Array.from(state.ready).filter(
    (id) => playerIds.size === 0 || playerIds.has(id)
  );
  io.to(roomId).emit("game:rematchUpdate", {
    ready_ids: readyIds,
    ready_count: readyIds.length,
    total: memory ? memory.players.size : total,
    ends_at: state.endsAt,
    duration_ms: REMATCH_WINDOW_MS,
  });
}

async function resolveRematchVote(roomId: string): Promise<void> {
  const state = rematchStates.get(roomId);
  if (!state) return;
  clearTimeout(state.timer);
  rematchStates.delete(roomId);

  const memory = getRoom(roomId);
  if (!memory) return;
  const readyIds = Array.from(state.ready).filter((id) =>
    memory.players.has(id)
  );
  if (readyIds.length === 0) return;

  const resolved = await resolveRematch(roomId, readyIds);
  if (!resolved) return;

  // Sacar de la sala a los que no aceptaron la revancha.
  const sockets = await io.in(roomId).fetchSockets();
  for (const sock of sockets) {
    const sid = (sock.data as any)?.sessionId as string | undefined;
    if (!sid || !readyIds.includes(sid)) {
      sock.leave(roomId);
      try {
        delete (sock.data as any).roomId;
        delete (sock.data as any).sessionId;
      } catch {
        /* ignore */
      }
      sock.emit("game:rematchClosed", {});
    }
  }

  if (!getRoom(roomId)) return;

  if (resolved.enoughPlayers) {
    const started = await startCountdown(roomId);
    const gameState = started ? await startGame(roomId) : null;
    if (gameState) {
      io.to(roomId).emit("game:minigameStart", {
        minigame: gameState.current_minigame,
        round: gameState.current_round,
        turnOrder: gameState.turn_order,
      });
      await startMinigameFlow(roomId);
    }
  } else {
    io.to(roomId).emit("game:rematchLobby", {
      room: resolved.room,
      players: resolved.players,
      host_id: resolved.hostId,
    });
  }
}

// Un único timer activo por sala: nunca se solapan etapas del minijuego.
interface RoomTimerEntry {
  timeout: NodeJS.Timeout;
  endsAt: number;
}
const roomTimers = new Map<string, RoomTimerEntry>();

function clearRoomTimer(roomId: string): void {
  const existing = roomTimers.get(roomId);
  if (existing) {
    clearTimeout(existing.timeout);
    roomTimers.delete(roomId);
  }
}

function setRoomTimer(
  roomId: string,
  delayMs: number,
  callback: () => void
): void {
  clearRoomTimer(roomId);
  const safeDelay = Math.max(0, delayMs);
  const timeout = setTimeout(() => {
    if (roomTimers.get(roomId)?.timeout === timeout) {
      roomTimers.delete(roomId);
    }
    callback();
  }, safeDelay);
  roomTimers.set(roomId, {
    timeout,
    endsAt: Date.now() + safeDelay,
  });
}

function getRoomTimerRemainingMs(roomId: string): number | null {
  const existing = roomTimers.get(roomId);
  if (!existing) return null;
  return Math.max(0, existing.endsAt - Date.now());
}

interface PreguntasContext {
  memory: NonNullable<ReturnType<typeof getRoom>>;
  gameState: NonNullable<
    NonNullable<ReturnType<typeof getRoom>>["gameState"]
  >;
  payload: PreguntasPayload;
}

function getPreguntasContext(roomId: string): PreguntasContext | null {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return null;
  if (memory.gameState.current_minigame !== "preguntas") return null;

  const payload = memory.gameState.payload_json as unknown as
    | PreguntasPayload
    | undefined;
  if (!payload || typeof payload !== "object") return null;
  if (!(payload.answers instanceof Map)) return null;
  if (!payload.bank || !Array.isArray(payload.bank.groups)) return null;

  return { memory, gameState: memory.gameState, payload };
}

function getActivePlayerId(ctx: PreguntasContext): string | undefined {
  const turnOrder = ctx.gameState.turn_order;
  if (turnOrder.length === 0) return undefined;
  return turnOrder[ctx.payload.currentPlayerIndex];
}

/* ------------------------------------------------------------------ */
/*  Batallón: inventario y entrega de power-ups                        */
/* ------------------------------------------------------------------ */

/** Batallón es un MODO de sala (config.modo), no un minijuego. */
function isBatallonRoom(memory: RoomMemory): boolean {
  return (memory.room.config as any)?.modo === "batallon";
}

function isBatallonRoomId(roomId: string): boolean {
  const memory = getRoom(roomId);
  return Boolean(memory && isBatallonRoom(memory));
}

function isBatallonContext(ctx: PreguntasContext): boolean {
  return (
    ctx.gameState.current_minigame === "preguntas" && isBatallonRoom(ctx.memory)
  );
}

function getPreguntasRepeticiones(memory: RoomMemory): number {
  const reps = memory.room.config.repeticiones as any;
  return Math.max(1, Math.floor(reps?.preguntas ?? 1));
}

/** Resetea el estado de power-up de la pregunta en curso (payload ajeno). */
function resetBatallonRoundState(payload: any): void {
  payload.powerUpUsedBy = null;
  payload.plusFiveActive = false;
  payload.shieldActive = false;
  payload.shieldUsed = false;
  payload.filteredOptions = null;
}

/**
 * Escudo (modo Batallón): si la respuesta es incorrecta y el escudo está
 * activo sin usar, lo consume y permite responder de nuevo la misma
 * pregunta (el timer sigue corriendo). Devuelve true si aplicó.
 */
function consumeShieldRetry(
  roomId: string,
  payload: any,
  playerId: string,
  answer: string
): boolean {
  if (!isBatallonRoomId(roomId)) return false;
  if (!payload?.shieldActive || payload?.shieldUsed) return false;
  if (!answer || !payload.currentQuestion) return false;
  if (answer === payload.currentQuestion.correcta) return false;
  payload.shieldUsed = true;
  void persistGameState(roomId);
  io.to(roomId).emit("game:powerupUsed", {
    session_id: playerId,
    powerUpType: "shield",
    effect: { retry: true },
  });
  emitToSession(roomId, playerId, "game:powerupShieldRetry", {});
  return true;
}

function ensureBatallonInventory(
  memory: RoomMemory,
  sessionId: string
): PowerUpInventory {
  if (!memory.batallonInventory) memory.batallonInventory = new Map();
  let inv = memory.batallonInventory.get(sessionId);
  if (!inv) {
    inv = emptyPowerUpInventory();
    memory.batallonInventory.set(sessionId, inv);
  }
  return inv;
}

/** Espeja el inventario en payload_json para que sobreviva a un restart. */
function mirrorBatallonInventory(roomId: string): void {
  const memory = getRoom(roomId);
  if (!memory?.gameState) return;
  const plain: Record<string, PowerUpInventory> = {};
  memory.batallonInventory?.forEach((inv, sid) => {
    plain[sid] = { ...inv };
  });
  const payload = memory.gameState.payload_json as any;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    memory.gameState.payload_json = { ...payload, powerUpInventory: plain };
  }
}

function emitToSession(
  roomId: string,
  sessionId: string,
  event: string,
  data: any
): void {
  for (const sock of io.sockets.sockets.values()) {
    if (
      (sock.data as any)?.sessionId === sessionId &&
      getSocketRoom(sock) === roomId
    ) {
      sock.emit(event as any, data);
    }
  }
}

function syncPowerUpInventoryToSession(
  roomId: string,
  sessionId: string,
  usedThisRound = false
): void {
  const memory = getRoom(roomId);
  if (!memory) return;
  const inv =
    memory.batallonInventory?.get(sessionId) ?? emptyPowerUpInventory();
  emitToSession(roomId, sessionId, "game:powerupInventory", {
    inventory: { ...inv },
    usedThisRound,
  });
}

/**
 * Entrega de power-ups al cerrar cada minijuego (junto al leaderboard):
 * solo si la partida incluye Batallón en el orden. 1° siempre recibe,
 * 2° recibe con probabilidad o nada, el resto nada. Ranking por
 * competencia (los empatados comparten puesto).
 */
function awardPowerUpsAfterMinigame(roomId: string): void {
  const memory = getRoom(roomId);
  if (!memory) return;
  if (!isBatallonRoom(memory)) return;

  const totals = new Map<string, number>();
  for (const sid of memory.players.keys()) totals.set(sid, 0);
  memory.scores.forEach((s) => {
    if (totals.has(s.session_id)) {
      totals.set(s.session_id, (totals.get(s.session_id) ?? 0) + s.points);
    }
  });
  if (totals.size === 0) return;

  const scores = Array.from(totals.values());
  for (const [sid, score] of totals.entries()) {
    const rank = 1 + scores.filter((s) => s > score).length;
    const type: PowerUpType | null =
      rank === 1
        ? rollPowerUpForFirst()
        : rank === 2
          ? rollPowerUpForSecond()
          : null;
    if (!type) continue;
    const inv = ensureBatallonInventory(memory, sid);
    inv[type] += 1;
    io.to(roomId).emit("game:powerupAwarded", {
      session_id: sid,
      powerUpType: type,
      rarity: POWERUP_CATALOG[type].rarity,
    });
    syncPowerUpInventoryToSession(roomId, sid);
  }
  mirrorBatallonInventory(roomId);
  void persistGameState(roomId);
}

/* ------------------------------------------------------------------ */
/*  Batallón: entrega periódica (cada 90 s, con aviso 10 s antes)      */
/* ------------------------------------------------------------------ */

const BATALLON_GRANT_CYCLE_MS = 90_000;
const BATALLON_GRANT_WARN_MS = 10_000;

interface BatallonGrantState {
  warnTimer: NodeJS.Timeout | null;
  grantTimer: NodeJS.Timeout | null;
}
const batallonGrantStates = new Map<string, BatallonGrantState>();

/** Otorga un power-up aleatorio (tabla del 1° puesto) a cada jugador. */
function grantRandomPowerUpsToAll(roomId: string): void {
  const memory = getRoom(roomId);
  if (!memory || !isBatallonRoom(memory)) return;
  for (const sid of memory.players.keys()) {
    const type = rollPowerUpForFirst();
    const inv = ensureBatallonInventory(memory, sid);
    inv[type] += 1;
    io.to(roomId).emit("game:powerupAwarded", {
      session_id: sid,
      powerUpType: type,
      rarity: POWERUP_CATALOG[type].rarity,
    });
    syncPowerUpInventoryToSession(roomId, sid);
  }
  mirrorBatallonInventory(roomId);
  void persistGameState(roomId);
}

function scheduleBatallonGrantCycle(roomId: string): void {
  const state = batallonGrantStates.get(roomId);
  if (!state) return;
  state.warnTimer = setTimeout(() => {
    if (!batallonGrantStates.has(roomId)) return;
    io.to(roomId).emit("game:powerupGrantSoon", {
      inSec: BATALLON_GRANT_WARN_MS / 1000,
    });
    state.grantTimer = setTimeout(() => {
      if (!batallonGrantStates.has(roomId)) return;
      grantRandomPowerUpsToAll(roomId);
      scheduleBatallonGrantCycle(roomId);
    }, BATALLON_GRANT_WARN_MS);
  }, BATALLON_GRANT_CYCLE_MS - BATALLON_GRANT_WARN_MS);
}

/** Arranca el ciclo de entregas si la sala está en modo batallón. */
function ensureBatallonGrantTimer(roomId: string): void {
  const memory = getRoom(roomId);
  if (!memory || !isBatallonRoom(memory)) return;
  if (batallonGrantStates.has(roomId)) return;
  batallonGrantStates.set(roomId, { warnTimer: null, grantTimer: null });
  scheduleBatallonGrantCycle(roomId);
}

function clearBatallonGrantTimer(roomId: string): void {
  const state = batallonGrantStates.get(roomId);
  if (!state) return;
  if (state.warnTimer) clearTimeout(state.warnTimer);
  if (state.grantTimer) clearTimeout(state.grantTimer);
  batallonGrantStates.delete(roomId);
}

async function advanceAfterLeaderboard(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  if (memory.room.status !== "playing") return;
  const { gameState } = memory;
  const orden = memory.room.config.orden;
  const currentIndex = orden.indexOf(gameState.current_minigame);

  let next: string | null = null;
  for (let i = currentIndex + 1; i < orden.length; i++) {
    if (IMPLEMENTED_MINIGAMES.has(orden[i])) {
      next = orden[i];
      break;
    }
  }

  clearRematchState(roomId);

  if (
    next === "preguntas" ||
    next === "papa_caliente" ||
    next === "combostreak" ||
    next === "respuestas_locas" ||
    next === "impostor" ||
    next === "casino"
  ) {
    clearRoomTimer(roomId);
    clearGameSyncState(roomId);
    gameState.current_minigame = next;
    gameState.current_round = 1;
    gameState.phase = "minigame";
    gameState.timer_ends_at = undefined;
    gameState.payload_json = {};
    io.to(roomId).emit("game:minigameStart", {
      minigame: next,
      round: 1,
      turnOrder: gameState.turn_order,
    });
    await startMinigameFlow(roomId);
    return;
  }

  // No quedan minijuegos implementados: si hay empate en el primer puesto se
  // juega muerte súbita; si no, termina la partida.
  const tiedForFirst = getTiedForFirstSessionIds(memory);
  if (tiedForFirst.length >= 2) {
    await startTiebreak(roomId);
    return;
  }
  await endGameWithLeaderboard(roomId);
}

/* ------------------------------------------------------------------ */
/*  Fin de partida + Muerte súbita (tiebreak)                          */
/* ------------------------------------------------------------------ */

// Pausa entre ronda y ronda de la muerte súbita, espera para mostrar al
// ganador antes del game:end final, y respiro antes de la 1ª pregunta para que
// el cliente cambie de fase y monte la pantalla.
const TIEBREAK_START_DELAY_MS = 1500;
const TIEBREAK_ROUND_DELAY_MS = 1200;
const TIEBREAK_WINNER_MS = 3500;

interface TiebreakPayload {
  phase: "question" | "ended";
  tiedPlayers: string[]; // participantes (JSON-safe)
  eliminated: string[]; // eliminados (JSON-safe)
  round: number; // 0-based
  currentQuestion?: Question;
  answers: Record<string, string>; // respuesta de esta ronda por jugador
  timerEndsAt?: string;
  questionStartedAt?: number;
  usedQuestionIds: string[];
  winner?: string;
}

function getSelectedTematicas(roomId: string): readonly string[] | undefined {
  return getRoom(roomId)?.room.config.tematicas;
}

let tiebreakBankCache: ReturnType<typeof loadEligibleBank> | null = null;
function getTiebreakBank(roomId: string): ReturnType<typeof loadEligibleBank> {
  if (!tiebreakBankCache) tiebreakBankCache = loadEligibleBank();
  return filterEligibleBankByTematicas(
    tiebreakBankCache,
    getSelectedTematicas(roomId)
  );
}

interface TiebreakContext {
  memory: RoomMemory;
  gameState: GameState;
  payload: TiebreakPayload;
}

function getTiebreakContext(roomId: string): TiebreakContext | null {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return null;
  if (memory.gameState.current_minigame !== "muerte_subita") return null;
  const raw = memory.gameState.payload_json as any;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.tiedPlayers)) {
    return null;
  }
  if (!raw.answers || typeof raw.answers !== "object") raw.answers = {};
  if (!Array.isArray(raw.eliminated)) raw.eliminated = [];
  if (!Array.isArray(raw.usedQuestionIds)) raw.usedQuestionIds = [];
  if (typeof raw.round !== "number") raw.round = 0;
  if (typeof raw.phase !== "string") raw.phase = "question";
  return { memory, gameState: memory.gameState, payload: raw as TiebreakPayload };
}

/** ids de los jugadores empatados en el máximo puntaje acumulado. */
function getTiedForFirstSessionIds(memory: RoomMemory): string[] {
  const totals = new Map<string, number>();
  memory.players.forEach((p) => totals.set(p.session_id, 0));
  memory.scores.forEach((s) => {
    const current = totals.get(s.session_id);
    if (current !== undefined) totals.set(s.session_id, current + s.points);
  });
  if (totals.size === 0) return [];
  let max = -Infinity;
  totals.forEach((score) => {
    if (score > max) max = score;
  });
  const tied: string[] = [];
  totals.forEach((score, sessionId) => {
    if (score === max) tied.push(sessionId);
  });
  return tied;
}

function getTiebreakRemaining(payload: TiebreakPayload): string[] {
  return payload.tiedPlayers.filter((id) => !payload.eliminated.includes(id));
}

/** 10s, 8s, 6s, 4s, 2s… con piso de 2s (TIEBREAK_CONFIG). */
function tiebreakTimeMs(round: number): number {
  const ms =
    (TIEBREAK_CONFIG.timerSeconds - round * TIEBREAK_CONFIG.timeDecrement) *
    1000;
  return Math.max(2000, ms);
}

/** Leaderboard final con el ganador de la muerte súbita primero (rango #1). */
function buildFinalLeaderboard(
  memory: RoomMemory,
  winnerId?: string
): Array<{ nickname: string; avatar_id: string; score: number; rank: number }> {
  const totals = new Map<
    string,
    { session_id: string; nickname: string; avatar_id: string; score: number }
  >();
  memory.players.forEach((p) =>
    totals.set(p.session_id, {
      session_id: p.session_id,
      nickname: p.nickname,
      avatar_id: p.avatar_id,
      score: 0,
    })
  );
  memory.scores.forEach((s) => {
    const entry = totals.get(s.session_id);
    if (entry) entry.score += s.points;
  });
  const entries = Array.from(totals.values()).sort((a, b) => b.score - a.score);
  if (winnerId) {
    const idx = entries.findIndex((e) => e.session_id === winnerId);
    if (idx > 0) {
      const [winner] = entries.splice(idx, 1);
      entries.unshift(winner);
    }
  }
  return entries.map((e, i) => ({
    nickname: e.nickname,
    avatar_id: e.avatar_id,
    score: e.score,
    rank: i + 1,
  }));
}

/** Marca la partida terminada y emite el game:end final (con revancha). */
async function endGameWithLeaderboard(
  roomId: string,
  winnerId?: string
): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  memory.room.status = "finished";
  memory.gameState.phase = "ended";
  // Partida terminada: el inventario de Batallón no persiste a la próxima.
  memory.batallonInventory = undefined;
  clearBatallonGrantTimer(roomId);
  await persistRoomAndGameState(roomId);
  const players = buildFinalLeaderboard(memory, winnerId);
  if (!getRoom(roomId)) return;
  io.to(roomId).emit("game:end", {
    players,
    rematch: {
      ready_ids: [],
      ready_count: 0,
      total: memory.players.size,
      ends_at: null,
      duration_ms: REMATCH_WINDOW_MS,
    },
  });
}

async function startTiebreak(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  const tiedPlayers = getTiedForFirstSessionIds(memory);
  if (tiedPlayers.length < 2) {
    // Sin empate real: termina la partida normalmente.
    await endGameWithLeaderboard(roomId);
    return;
  }
  const gameState = memory.gameState;
  clearRoomTimer(roomId);
  clearGameSyncState(roomId);
  gameState.current_minigame = "muerte_subita";
  gameState.current_round = 1;
  gameState.phase = "tiebreak";
  gameState.timer_ends_at = undefined;
  const payload: TiebreakPayload = {
    phase: "question",
    tiedPlayers,
    eliminated: [],
    round: 0,
    answers: {},
    usedQuestionIds: [],
  };
  gameState.payload_json = payload as any;
  await persistGameState(roomId);
  io.to(roomId).emit("game:tiebreak", {
    stage: "start",
    tied_players: tiedPlayers,
    eliminated: [],
    total_players: tiedPlayers.length,
  });
  setRoomTimer(roomId, TIEBREAK_START_DELAY_MS, () => {
    void askTiebreakQuestion(roomId);
  });
}

async function askTiebreakQuestion(roomId: string): Promise<void> {
  const ctx = getTiebreakContext(roomId);
  if (!ctx) return;
  const { gameState, payload } = ctx;
  if (payload.phase === "ended") return;
  const remaining = getTiebreakRemaining(payload);
  if (remaining.length <= 1) {
    finishTiebreak(roomId, remaining[0]);
    return;
  }
  const used = new Set(payload.usedQuestionIds);
  const selection = pickRouletteSelection(getTiebreakBank(roomId), used);
  payload.usedQuestionIds = Array.from(used);
  if (!selection) {
    // Banco agotado de forma inesperada: corta sin ganador decisivo.
    finishTiebreak(roomId, undefined);
    return;
  }
  const question = selection.question;
  payload.currentQuestion = question;
  payload.phase = "question";
  payload.answers = {};
  payload.questionStartedAt = Date.now();
  const timeMs = tiebreakTimeMs(payload.round);
  payload.timerEndsAt = new Date(payload.questionStartedAt + timeMs).toISOString();
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);

  io.to(roomId).emit("game:tiebreak", {
    stage: "question",
    round: payload.round + 1,
    id: question.id,
    tematica: question.tematica,
    subtematica: question.subtematica,
    tipo: question.tipo,
    enunciado: question.enunciado,
    opciones: shuffleQuestionOptions(question),
    media_url: question.media_url,
    media_type: question.media_type,
    timer_ms: timeMs,
    players: remaining,
    tied_players: payload.tiedPlayers,
    eliminated: payload.eliminated,
  });

  const questionId = question.id;
  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, timeMs, () => {
    const timeoutCtx = getTiebreakContext(roomId);
    if (!timeoutCtx) return;
    const p = timeoutCtx.payload;
    if (p.phase !== "question") return;
    if (p.currentQuestion?.id !== questionId) return;
    if (p.timerEndsAt !== deadlineIso) return;
    resolveTiebreakTimeout(roomId);
  });
}

/** Elimina a un jugador; devuelve si la muerte súbita terminó y el ganador. */
function eliminateTiebreakPlayer(
  payload: TiebreakPayload,
  playerId: string
): { gameOver: boolean; winner?: string } {
  if (!payload.eliminated.includes(playerId)) payload.eliminated.push(playerId);
  const remaining = getTiebreakRemaining(payload);
  if (remaining.length <= 1) {
    payload.winner = remaining[0];
    payload.phase = "ended";
    return { gameOver: true, winner: payload.winner };
  }
  return { gameOver: false };
}

/** Respuesta de un jugador empatado (llamada desde game:answer). */
function submitTiebreakAnswer(
  roomId: string,
  playerId: string,
  rawAnswer: string
): { ok: true; correct: boolean } | { ok: false; error: string } {
  const ctx = getTiebreakContext(roomId);
  if (!ctx) return { ok: false, error: "No hay pregunta activa" };
  const { payload } = ctx;
  if (payload.phase !== "question" || !payload.currentQuestion) {
    return { ok: false, error: "No hay pregunta activa" };
  }
  const remaining = getTiebreakRemaining(payload);
  if (!remaining.includes(playerId)) {
    return { ok: false, error: "Ya no estás en la muerte súbita" };
  }
  if (Object.prototype.hasOwnProperty.call(payload.answers, playerId)) {
    return { ok: false, error: "Ya respondiste" };
  }
  const answer = rawAnswer.trim();
  if (!payload.currentQuestion.opciones.includes(answer)) {
    return { ok: false, error: "Respuesta inválida" };
  }
  const correct = answer === payload.currentQuestion.correcta;
  payload.answers[playerId] = answer;
  void persistGameState(roomId);

  if (!correct) {
    const result = eliminateTiebreakPlayer(payload, playerId);
    void persistGameState(roomId);
    io.to(roomId).emit("game:tiebreak", {
      stage: "eliminated",
      eliminated: [playerId],
      reason: "wrong",
      remaining: getTiebreakRemaining(payload),
    });
    if (result.gameOver) {
      finishTiebreak(roomId, result.winner);
    }
    return { ok: true, correct: false };
  }

  // Correcta: si todos los restantes acertaron, pasa la ronda.
  const nowRemaining = getTiebreakRemaining(payload);
  const correcta = payload.currentQuestion.correcta;
  const allCorrect = nowRemaining.every(
    (id) => payload.answers[id] === correcta
  );
  if (allCorrect && nowRemaining.length >= 2) {
    clearRoomTimer(roomId);
    payload.round += 1;
    setRoomTimer(roomId, TIEBREAK_ROUND_DELAY_MS, () => {
      void askTiebreakQuestion(roomId);
    });
  }
  return { ok: true, correct: true };
}

/** Se acabó el tiempo: quedan fuera los que no acertaron. */
function resolveTiebreakTimeout(roomId: string): void {
  const ctx = getTiebreakContext(roomId);
  if (!ctx) return;
  const { payload } = ctx;
  if (payload.phase !== "question" || !payload.currentQuestion) return;
  const remaining = getTiebreakRemaining(payload);
  const correcta = payload.currentQuestion.correcta;
  const failed = remaining.filter((id) => payload.answers[id] !== correcta);
  for (const id of failed) {
    if (!payload.eliminated.includes(id)) payload.eliminated.push(id);
  }
  const nowRemaining = getTiebreakRemaining(payload);
  void persistGameState(roomId);
  io.to(roomId).emit("game:tiebreak", {
    stage: "eliminated",
    eliminated: failed,
    reason: "timeout",
    remaining: nowRemaining,
  });
  if (nowRemaining.length <= 1) {
    finishTiebreak(roomId, nowRemaining[0]);
    return;
  }
  // Quedan 2+: sigue la ronda siguiente con menos tiempo.
  clearRoomTimer(roomId);
  payload.round += 1;
  setRoomTimer(roomId, TIEBREAK_ROUND_DELAY_MS, () => {
    void askTiebreakQuestion(roomId);
  });
}

/** Cierra la muerte súbita: anuncia al ganador y emite el game:end final. */
function finishTiebreak(roomId: string, winnerId: string | undefined): void {
  clearRoomTimer(roomId);
  const ctx = getTiebreakContext(roomId);
  if (ctx) {
    ctx.payload.phase = "ended";
    ctx.payload.winner = winnerId;
    ctx.payload.timerEndsAt = undefined;
    ctx.gameState.timer_ends_at = undefined;
    void persistGameState(roomId);
  }
  io.to(roomId).emit("game:tiebreak", {
    stage: "winner",
    winner: winnerId ?? null,
  });
  setRoomTimer(roomId, TIEBREAK_WINNER_MS, () => {
    void endGameWithLeaderboard(roomId, winnerId);
  });
}

async function endPreguntas(roomId: string): Promise<void> {
  clearRoomTimer(roomId);
  const ctx = getPreguntasContext(roomId);
  if (!ctx) return;

  ctx.payload.phase = "ended";
  ctx.payload.completed = true;
  ctx.payload.timerEndsAt = undefined;
  clearGameSyncState(roomId);
  void persistGameState(roomId);

  io.to(roomId).emit("game:minigameEnd", {
    minigame: ctx.gameState.current_minigame,
  });

  const players = await getLeaderboard(roomId);
  if (!getRoom(roomId)) return;
  io.to(roomId).emit("game:leaderboard", {
    players,
    duration_ms: LEADERBOARD_MS,
  });
  awardPowerUpsAfterMinigame(roomId);

  setRoomTimer(roomId, LEADERBOARD_MS, () => {
    void advanceAfterLeaderboard(roomId);
  });
}

function emitQuestion(roomId: string): void {
  const ctx = getPreguntasContext(roomId);
  if (!ctx) return;
  const { payload } = ctx;

  if (payload.phase === "ended" || payload.completed) return;
  if (payload.phase !== "roulette") return;

  const question = payload.currentQuestion;
  if (!question) {
    void endPreguntas(roomId);
    return;
  }

  const activePlayerId = getActivePlayerId(ctx);
  if (!activePlayerId) {
    void endPreguntas(roomId);
    return;
  }

  payload.phase = "question";
  payload.questionStartedAt = Date.now();
  // Batallón: el estado de power-up se resetea al empezar cada ronda.
  payload.powerUpUsedBy = null;
  payload.plusFiveActive = false;
  payload.shieldActive = false;
  payload.shieldUsed = false;
  payload.filteredOptions = null;
  payload.answers = new Map();
  payload.timerEndsAt = new Date(
    payload.questionStartedAt + QUESTION_MS
  ).toISOString();
  rouletteStateByRoom.delete(roomId);
  revealStateByRoom.delete(roomId);
  void persistGameState(roomId);

  io.to(roomId).emit("game:question", {
    id: question.id,
    tematica: question.tematica,
    subtematica: question.subtematica,
    tipo: question.tipo,
    enunciado: question.enunciado,
    opciones: shuffleQuestionOptions(question),
    media_url: question.media_url,
    media_type: question.media_type,
    timer_ms: QUESTION_MS,
    turn: activePlayerId,
    round: payload.repetition,
  });
  if (isBatallonContext(ctx)) {
    syncPowerUpInventoryToSession(roomId, activePlayerId, false);
  }

  const questionId = question.id;
  setRoomTimer(roomId, QUESTION_MS, () => {
    const timeoutCtx = getPreguntasContext(roomId);
    if (!timeoutCtx) return;
    const timeoutPayload = timeoutCtx.payload;
    if (timeoutPayload.phase !== "question") return;
    if (!timeoutPayload.currentQuestion) return;
    if (timeoutPayload.currentQuestion.id !== questionId) return;

    void resolveTurn(roomId, { answer: "", timedOut: true });
  });
}

function startRoulette(roomId: string): void {
  const ctx = getPreguntasContext(roomId);
  if (!ctx) return;
  const { payload } = ctx;

  if (payload.phase === "ended" || payload.completed) return;

  const activePlayerId = getActivePlayerId(ctx);
  if (!activePlayerId) {
    void endPreguntas(roomId);
    return;
  }

  const selection = pickRouletteSelection(
    payload.bank,
    payload.usedQuestionIds
  );
  if (!selection) {
    void endPreguntas(roomId);
    return;
  }

  payload.phase = "roulette";
  payload.answers = new Map();
  payload.selectedTematica = selection.tematica;
  payload.selectedSubtematica = selection.subtematica;
  payload.currentQuestion = selection.question;
  revealStateByRoom.delete(roomId);
  void persistGameState(roomId);

  const round = payload.repetition;
  const tematicaEvent = {
    stage: "tematica" as const,
    options: getEligibleTematicas(payload.bank),
    selected: selection.tematica,
    duration_ms: ROULETTE_TEMATICA_MS,
    turn: activePlayerId,
    round,
  };
  rouletteStateByRoom.set(roomId, {
    event: tematicaEvent,
    startedAt: Date.now(),
  });
  io.to(roomId).emit("game:roulette", tematicaEvent);

  const selectedTematica = selection.tematica;
  const selectedSubtematica = selection.subtematica;

  setRoomTimer(
    roomId,
    ROULETTE_TEMATICA_MS + ROULETTE_RESULT_HOLD_MS,
    () => {
      continueRouletteAfterTematica(
        roomId,
        selectedTematica,
        selectedSubtematica
      );
    }
  );
}

function continueRouletteAfterTematica(
  roomId: string,
  selectedTematica: string,
  selectedSubtematica: string
): void {
  const afterTematica = getPreguntasContext(roomId);
  if (!afterTematica) return;
  const p = afterTematica.payload;
  if (p.phase !== "roulette") return;
  if (p.selectedTematica !== selectedTematica) return;

  // Si la subcategoría es vacía (ej. Memes), se omite esa etapa.
  if (selectedSubtematica === "") {
    emitQuestion(roomId);
    return;
  }

  const turn = getActivePlayerId(afterTematica);
  if (!turn) {
    void endPreguntas(roomId);
    return;
  }

  const subtematicaEvent = {
    stage: "subtematica" as const,
    options: getSubtematicasForTematica(p.bank, selectedTematica),
    selected: selectedSubtematica,
    duration_ms: ROULETTE_SUBTEMATICA_MS,
    turn,
    round: p.repetition,
    tematica: selectedTematica,
  };
  rouletteStateByRoom.set(roomId, {
    event: subtematicaEvent,
    startedAt: Date.now(),
  });
  io.to(roomId).emit("game:roulette", subtematicaEvent);

  setRoomTimer(
    roomId,
    ROULETTE_SUBTEMATICA_MS + ROULETTE_RESULT_HOLD_MS,
    () => {
      emitQuestion(roomId);
    }
  );
}

async function resolveTurn(
  roomId: string,
  options: {
    playerId?: string;
    answer: string;
    timedOut?: boolean;
    responseTimeMs?: number;
  }
): Promise<{ correct: boolean; points: number; bonus: number } | null> {
  clearRoomTimer(roomId);

  const ctx = getPreguntasContext(roomId);
  if (!ctx) return null;
  const { payload } = ctx;
  if (payload.phase !== "question") return null;

  const question = payload.currentQuestion;
  if (!question) return null;

  const activePlayerId = options.playerId ?? getActivePlayerId(ctx);
  if (!activePlayerId) return null;

  const timedOut = Boolean(options.timedOut);
  const answer = timedOut ? "" : options.answer;
  const responseTimeMs = timedOut
    ? QUESTION_MS
    : typeof options.responseTimeMs === "number" &&
        Number.isFinite(options.responseTimeMs)
      ? options.responseTimeMs
      : Math.max(0, Date.now() - (payload.questionStartedAt ?? Date.now()));

  const result = processAnswer(payload, activePlayerId, answer, responseTimeMs);

  // Batallón: +5 extra si el power-up plusFive estaba activo y acertó.
  if (isBatallonContext(ctx) && result.correct && payload.plusFiveActive) {
    result.points += 5;
  }

  payload.phase = "reveal";
  payload.timerEndsAt = undefined;

  if (result.points > 0) {
    // Memory score updates synchronously; Supabase write stays queued so
    // gameplay never waits on network latency.
    void saveScore(
      roomId,
      activePlayerId,
      ctx.gameState.current_minigame,
      result.points
    );
  }

  if (!getRoom(roomId)) return result;
  rouletteStateByRoom.delete(roomId);
  void persistGameState(roomId);

  const revealEvent = {
    correcta: question.correcta,
    explicacion: "",
    answer,
    correct: result.correct,
    points: result.points,
    bonus: result.bonus,
    answeredBy: activePlayerId,
    timedOut,
  };
  revealStateByRoom.set(roomId, {
    event: revealEvent,
    endsAt: Date.now() + REVEAL_MS,
  });
  io.to(roomId).emit("game:reveal", revealEvent);

  setRoomTimer(roomId, REVEAL_MS, () => {
    advanceTurn(roomId);
  });

  return result;
}

function advanceTurn(roomId: string): void {
  const ctx = getPreguntasContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;

  if (payload.phase === "ended" || payload.completed) return;

  const repeticiones = getPreguntasRepeticiones(memory);
  const { nextPlayerId, gameOver } = nextPlayer(
    payload,
    gameState.turn_order,
    repeticiones
  );

  if (gameOver || !nextPlayerId) {
    void endPreguntas(roomId);
    return;
  }

  payload.phase = "roulette";
  startRoulette(roomId);
}

/**
 * El jugador activo de Preguntas se fue: su turno queda huérfano porque la
 * pregunta se emitió con su `turn` y el nuevo activo nunca la recibe. Se
 * reinicia la ruleta para el nuevo jugador activo en vez de dejar que el
 * timeout penalice al equivocado.
 */
function handlePreguntasPlayerLeft(roomId: string): void {
  const ctx = getPreguntasContext(roomId);
  if (!ctx) return;
  const { payload } = ctx;
  if (payload.phase === "ended" || payload.completed) return;
  // Sólo interviene si el turno estaba en curso. En "reveal" la respuesta ya
  // se registró y el reveal sigue su curso normal.
  if (payload.phase !== "question" && payload.phase !== "roulette") return;
  const activePlayerId = getActivePlayerId(ctx);
  if (!activePlayerId) {
    void endPreguntas(roomId);
    return;
  }
  clearRoomTimer(roomId);
  startRoulette(roomId);
}

async function startPreguntasGame(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  if (memory.gameState.current_minigame !== "preguntas") return;

  const bank = filterEligibleBankByTematicas(
    loadEligibleBank(),
    memory.room.config.tematicas
  );
  const payload = createPreguntasPayload(
    memory.gameState.turn_order,
    getPreguntasRepeticiones(memory),
    bank
  );
  memory.gameState.payload_json = payload as any;

  // Batallón: restaurar inventario espejado tras un restart y asegurar el
  // de cada jugador en turno.
  if (isBatallonRoom(memory)) {
    if (!memory.batallonInventory) {
      const raw = (payload as any).powerUpInventory;
      memory.batallonInventory = new Map(
        raw && typeof raw === "object"
          ? Object.entries(raw).map(([sid, inv]) => [
              sid,
              normalizePowerUpInventory(inv),
            ])
          : []
      );
    }
    for (const sid of memory.gameState.turn_order) {
      ensureBatallonInventory(memory, sid);
    }
    mirrorBatallonInventory(roomId);
  }

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  if (bank.groups.length === 0 || memory.gameState.turn_order.length === 0) {
    payload.phase = "ended";
    payload.completed = true;
    await persistGameState(roomId);
    await endPreguntas(roomId);
    return;
  }

  payload.phase = "roulette";
  void persistGameState(roomId);
  setRoomTimer(roomId, FIRST_TURN_DELAY_MS, () => {
    startRoulette(roomId);
  });
}

/* ------------------------------------------------------------------ */
/*  Papa caliente: flujo completo                                     */
/* ------------------------------------------------------------------ */

let papaBankCache: ReturnType<typeof loadEligibleBank> | null = null;

function getPapaBank(roomId: string): ReturnType<typeof loadEligibleBank> {
  if (!papaBankCache) papaBankCache = loadEligibleBank();
  return filterEligibleBankByTematicas(
    papaBankCache,
    getSelectedTematicas(roomId)
  );
}

interface PapaContext {
  memory: RoomMemory;
  gameState: GameState;
  payload: PapaCalientePayload;
}

function getPapaContext(roomId: string): PapaContext | null {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return null;
  if (memory.gameState.current_minigame !== "papa_caliente") return null;

  const raw = memory.gameState.payload_json as any;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.passOrder)) {
    return null;
  }
  if (!(raw.eliminated instanceof Set)) {
    raw.eliminated = new Set(
      Array.isArray(raw.eliminated) ? raw.eliminated : []
    );
  }
  if (!(raw.roundScores instanceof Map)) {
    raw.roundScores = new Map(Object.entries(raw.roundScores ?? {}));
  }
  if (!(raw.usedQuestionIds instanceof Set)) {
    raw.usedQuestionIds = new Set(
      Array.isArray(raw.usedQuestionIds) ? raw.usedQuestionIds : []
    );
  }

  return {
    memory,
    gameState: memory.gameState,
    payload: raw as PapaCalientePayload,
  };
}

function shuffleIds(ids: string[]): string[] {
  const copy = [...ids];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function getPapaHolderId(payload: PapaCalientePayload): string | null {
  return payload.passOrder[payload.currentHolderIndex] ?? null;
}

function getPapaAliveIds(payload: PapaCalientePayload): string[] {
  return payload.passOrder.filter((id) => !payload.eliminated.has(id));
}

function buildPapaRoundStartEvent(
  memory: RoomMemory,
  payload: PapaCalientePayload
) {
  return {
    minigame: "papa_caliente",
    round: payload.round,
    turn: getPapaHolderId(payload),
    aliveIds: getPapaAliveIds(payload),
    eliminatedIds: Array.from(payload.eliminated ?? []),
    passOrder: [...payload.passOrder],
    totalRounds: Math.max(
      1,
      memory.room.config.repeticiones.papa_caliente
    ),
  };
}

function buildPapaQuestionEvent(
  question: Question,
  holderId: string,
  round: number,
  timerMs: number
) {
  return {
    id: question.id,
    tematica: question.tematica,
    subtematica: question.subtematica,
    tipo: question.tipo,
    enunciado: question.enunciado,
    opciones: shuffleQuestionOptions(question),
    media_url: question.media_url,
    media_type: question.media_type,
    timer_ms: timerMs,
    turn: holderId,
    round,
    minigame: "papa_caliente",
  };
}

function awardPapaPoints(
  roomId: string,
  payload: PapaCalientePayload,
  sessionId: string,
  points: number,
  awarded: Map<string, number>
): void {
  if (points <= 0) return;
  payload.roundScores.set(
    sessionId,
    (payload.roundScores.get(sessionId) ?? 0) + points
  );
  awarded.set(sessionId, (awarded.get(sessionId) ?? 0) + points);
  if (getRoom(roomId)) {
    // Memory score updates synchronously; Supabase write stays queued.
    void saveScore(roomId, sessionId, "papa_caliente", points);
  }
}

async function startPapaCalienteGame(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  if (memory.gameState.current_minigame !== "papa_caliente") return;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);
  const ids = Array.from(memory.players.keys());
  if (ids.length === 0) {
    await endPapaCaliente(roomId);
    return;
  }
  if (getPapaBank(roomId).groups.length === 0) {
    await endPapaCaliente(roomId);
    return;
  }

  const payload = createPapaCalientePayload(ids, 1);
  memory.gameState.payload_json = payload as any;
  memory.gameState.current_round = 1;
  memory.gameState.phase = "minigame";
  memory.gameState.timer_ends_at = undefined;
  void persistGameState(roomId);

  await startPapaRound(roomId, 1);
}

async function startPapaRound(roomId: string, round: number): Promise<void> {
  const ctx = getPapaContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  const ids = Array.from(memory.players.keys());
  if (ids.length === 0) {
    await endPapaCaliente(roomId);
    return;
  }

  payload.round = round;
  payload.passOrder = shuffleIds(ids);
  payload.currentHolderIndex = 0;
  payload.eliminated = new Set();
  payload.roundScores = new Map();
  payload.roundOver = false;
  payload.winner = undefined;
  payload.phase = "waiting";
  payload.currentQuestion = undefined;
  payload.questionStartedAt = 0;
  payload.timerEndsAt = undefined;
  if (!payload.usedQuestionIds) payload.usedQuestionIds = new Set();

  gameState.current_round = round;
  gameState.phase = "minigame";
  gameState.timer_ends_at = undefined;
  void persistGameState(roomId);

  io.to(roomId).emit(
    "game:roundStart",
    buildPapaRoundStartEvent(memory, payload)
  );
  setRoomTimer(roomId, PAPA_ROUND_START_DELAY_MS, () => {
    askPapaQuestion(roomId);
  });
}

function askPapaQuestion(roomId: string): void {
  const ctx = getPapaContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;

  if (payload.roundOver || payload.phase === "ended") return;

  const aliveIds = getPapaAliveIds(payload);
  if (aliveIds.length <= 1) {
    // Not enough alive players (e.g. someone left mid-round): round ends.
    payload.roundOver = true;
    payload.winner = aliveIds[0];
    payload.phase = "reveal";
    payload.timerEndsAt = undefined;
    gameState.timer_ends_at = undefined;
    const awarded = new Map<string, number>();
    if (payload.winner) {
      awardPapaPoints(
        roomId,
        payload,
        payload.winner,
        PAPA_CALIENTE_CONFIG.winnerPoints,
        awarded
      );
    }
    void persistGameState(roomId);
    setRoomTimer(roomId, PAPA_ROUND_END_DELAY_MS, () => {
      void finishPapaRound(roomId);
    });
    return;
  }

  let holderId = getPapaHolderId(payload);
  if (!holderId || !memory.players.has(holderId)) {
    const fallback = aliveIds.find((id) => memory.players.has(id));
    if (!fallback) {
      void endPapaCaliente(roomId);
      return;
    }
    payload.currentHolderIndex = payload.passOrder.indexOf(fallback);
    holderId = fallback;
  }

  const now = Date.now();
  let deadlineMs = payload.timerEndsAt
    ? Date.parse(payload.timerEndsAt)
    : NaN;
  if (!Number.isFinite(deadlineMs)) {
    deadlineMs = now + PAPA_QUESTION_MS;
    payload.timerEndsAt = new Date(deadlineMs).toISOString();
    gameState.timer_ends_at = payload.timerEndsAt;
  } else if (deadlineMs <= now) {
    // The shared clock already reached 0 during the reveal delay:
    // eliminate the current holder as a timeout and restart the clock.
    if (payload.currentQuestion) {
      payload.phase = "question";
      void resolvePapaAnswer(roomId, { answer: "", timedOut: true });
      return;
    }
    deadlineMs = now + PAPA_QUESTION_MS;
    payload.timerEndsAt = new Date(deadlineMs).toISOString();
    gameState.timer_ends_at = payload.timerEndsAt;
  }

  const used = payload.usedQuestionIds ?? new Set<string>();
  payload.usedQuestionIds = used;
  const selection = pickRouletteSelection(getPapaBank(roomId), used);
  if (!selection) {
    void endPapaCaliente(roomId);
    return;
  }
  const question = selection.question;

  payload.phase = "question";
  payload.currentQuestion = question;
  payload.questionStartedAt = now;
  if (isBatallonRoom(memory)) resetBatallonRoundState(payload);
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);

  const remainingMs = Math.max(1, deadlineMs - now);
  io.to(roomId).emit(
    "game:question",
    buildPapaQuestionEvent(question, holderId, payload.round, remainingMs)
  );
  if (isBatallonRoom(memory)) {
    syncPowerUpInventoryToSession(roomId, holderId, false);
  }

  const questionId = question.id;
  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, remainingMs, () => {
    const timeoutCtx = getPapaContext(roomId);
    if (!timeoutCtx) return;
    const timeoutPayload = timeoutCtx.payload;
    if (timeoutPayload.phase !== "question") return;
    if (!timeoutPayload.currentQuestion) return;
    if (timeoutPayload.currentQuestion.id !== questionId) return;
    if (timeoutPayload.timerEndsAt !== deadlineIso) return;
    void resolvePapaAnswer(roomId, { answer: "", timedOut: true });
  });
}

/**
 * El holder de Papa caliente se fue con la papa durante una pregunta. El nuevo
 * holder (ya reasignado por removeFromGameState) nunca recibió la pregunta
 * porque el evento en curso lleva el `turn` del que se fue: su cliente lo
 * bloquea y el timeout lo elimina injustamente. Se re-emite la pregunta al
 * nuevo holder con el tiempo restante del reloj compartido.
 */
function handlePapaPlayerLeft(roomId: string): void {
  const ctx = getPapaContext(roomId);
  if (!ctx) return;
  const { memory, payload } = ctx;
  if (payload.phase === "ended" || payload.roundOver) return;
  if (payload.phase !== "question" || !payload.currentQuestion) return;
  const holderId = getPapaHolderId(payload);
  if (!holderId || !memory.players.has(holderId)) return;
  const now = Date.now();
  const endsAt = payload.timerEndsAt ? Date.parse(payload.timerEndsAt) : NaN;
  const remainingMs = Number.isFinite(endsAt)
    ? Math.max(0, endsAt - now)
    : PAPA_QUESTION_MS;
  if (remainingMs <= 0) return; // el reloj ya venció; dejar que resuelva el timeout
  io.to(roomId).emit(
    "game:question",
    buildPapaQuestionEvent(
      payload.currentQuestion,
      holderId,
      payload.round,
      remainingMs
    )
  );
}

async function resolvePapaAnswer(
  roomId: string,
  options: { playerId?: string; answer: string; timedOut?: boolean }
): Promise<{
  correct: boolean;
  points: number;
  exploded: boolean;
  eliminated: string | null;
  nextHolder: string | null;
  winner: string | null;
  roundOver: boolean;
} | null> {
  clearRoomTimer(roomId);

  const ctx = getPapaContext(roomId);
  if (!ctx) return null;
  const { gameState, payload } = ctx;
  if (payload.phase !== "question") return null;

  const question = payload.currentQuestion;
  if (!question) return null;

  const holderId = getPapaHolderId(payload);
  if (!holderId) return null;
  if (options.playerId && options.playerId !== holderId) return null;

  const timedOut = Boolean(options.timedOut);
  const answer = timedOut ? "" : options.answer;
  const correct = answer.length > 0 && answer === question.correcta;

  payload.phase = "reveal";
  if (timedOut) {
    // The shared clock reached 0: only then it restarts for the next turn.
    payload.timerEndsAt = new Date(
      Date.now() + PAPA_QUESTION_MS
    ).toISOString();
  }
  gameState.timer_ends_at = payload.timerEndsAt;

  const awarded = new Map<string, number>();
  let exploded = false;
  let eliminated: string | null = null;
  let nextHolder: string | null = null;
  let winner: string | null = null;
  let roundOver = false;

  if (correct) {
    // Modo Batallón: plusFive suma +5 extra al acertar esta pregunta
    // (la base de Papa es 0 por pregunta; solo gana puntos el ganador).
    if ((payload as any).plusFiveActive && isBatallonRoomId(roomId)) {
      awardPapaPoints(roomId, payload, holderId, 5, awarded);
    }
    nextHolder = passPotato(payload);
    roundOver = Boolean(payload.roundOver);
    winner = payload.winner ?? null;
    if (!roundOver && !nextHolder) {
      roundOver = true;
    }
  } else {
    exploded = true;
    const explosion = onExplosion(payload, holderId);
    eliminated = explosion.eliminated || holderId;
    nextHolder = explosion.nextHolder ?? null;
    roundOver = Boolean(payload.roundOver) || explosion.gameOver;
    winner = payload.winner ?? null;
  }

  const aliveIds = getPapaAliveIds(payload);

  // F1 rules: only the round winner scores; explosion bonus is disabled.
  if (roundOver && winner) {
    awardPapaPoints(
      roomId,
      payload,
      winner,
      PAPA_CALIENTE_CONFIG.winnerPoints,
      awarded
    );
  }

  const awardedList = Array.from(awarded.entries()).map(
    ([session_id, points]) => ({ session_id, points })
  );

  const revealTimerMs = payload.timerEndsAt
    ? Math.max(0, Date.parse(payload.timerEndsAt) - Date.now())
    : 0;
  const revealEvent = {
    correcta: question.correcta,
    explicacion: "",
    answer,
    correct,
    points: awardedList
      .filter((a) => a.session_id === holderId)
      .reduce((sum, a) => sum + a.points, 0),
    bonus: 0,
    answeredBy: holderId,
    timedOut,
    exploded,
    eliminated,
    nextHolder,
    winner,
    roundOver,
    aliveIds,
    awarded: awardedList,
    timer_ms: revealTimerMs,
  };
  papaRevealByRoom.set(roomId, {
    event: revealEvent,
    endsAt: Date.now() + PAPA_TURN_REVEAL_MS,
  });
  void persistGameState(roomId);
  io.to(roomId).emit("game:reveal", revealEvent);

  if (!roundOver && nextHolder) {
    io.to(roomId).emit("game:potatoPassed", {
      from: holderId,
      to: nextHolder,
      round: payload.round,
      exploded,
    });
    setRoomTimer(roomId, PAPA_TURN_REVEAL_MS, () => {
      askPapaQuestion(roomId);
    });
  } else {
    setRoomTimer(roomId, PAPA_ROUND_END_DELAY_MS, () => {
      void finishPapaRound(roomId);
    });
  }

  return {
    correct,
    points: awardedList
      .filter((a) => a.session_id === holderId)
      .reduce((sum, a) => sum + a.points, 0),
    exploded,
    eliminated,
    nextHolder,
    winner,
    roundOver,
  };
}

async function finishPapaRound(roomId: string): Promise<void> {
  const ctx = getPapaContext(roomId);
  if (!ctx) return;
  if (!ctx.payload.roundOver) return;

  const totalRounds = Math.max(
    1,
    ctx.memory.room.config.repeticiones.papa_caliente
  );
  if (ctx.payload.round < totalRounds) {
    await startPapaRound(roomId, ctx.payload.round + 1);
    return;
  }
  await endPapaCaliente(roomId);
}

async function endPapaCaliente(roomId: string): Promise<void> {
  clearRoomTimer(roomId);
  const ctx = getPapaContext(roomId);
  if (!ctx) return;

  ctx.payload.phase = "ended";
  ctx.payload.roundOver = true;
  ctx.payload.timerEndsAt = undefined;
  ctx.gameState.timer_ends_at = undefined;
  clearGameSyncState(roomId);
  void persistGameState(roomId);

  io.to(roomId).emit("game:minigameEnd", { minigame: "papa_caliente" });

  const players = await getLeaderboard(roomId);
  if (!getRoom(roomId)) return;
  io.to(roomId).emit("game:leaderboard", {
    players,
    duration_ms: LEADERBOARD_MS,
  });
  awardPowerUpsAfterMinigame(roomId);

  setRoomTimer(roomId, LEADERBOARD_MS, () => {
    void advanceAfterLeaderboard(roomId);
  });
}

/* ------------------------------------------------------------------ */
/*  Casino: flujo completo                                            */
/* ------------------------------------------------------------------ */

let casinoBankCache: ReturnType<typeof loadEligibleBank> | null = null;

function getCasinoBank(roomId: string): ReturnType<typeof loadEligibleBank> {
  if (!casinoBankCache) casinoBankCache = loadEligibleBank();
  return filterEligibleBankByTematicas(
    casinoBankCache,
    getSelectedTematicas(roomId)
  );
}

interface CasinoContext {
  memory: RoomMemory;
  gameState: GameState;
  payload: CasinoPayload;
}

function getCasinoContext(roomId: string): CasinoContext | null {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return null;
  if (memory.gameState.current_minigame !== "casino") return null;

  const raw = memory.gameState.payload_json as any;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.turnOrder)) {
    return null;
  }
  if (!raw.coinsByPlayer || typeof raw.coinsByPlayer !== "object") {
    raw.coinsByPlayer = {};
  }
  if (!Array.isArray(raw.usedQuestionIds)) raw.usedQuestionIds = [];
  if (typeof raw.turnIndex !== "number") raw.turnIndex = 0;
  if (typeof raw.roundIndex !== "number") raw.roundIndex = 0;
  if (typeof raw.totalRounds !== "number") {
    raw.totalRounds = Math.max(1, raw.roundIndex + 1);
  }

  return {
    memory,
    gameState: memory.gameState,
    payload: raw as CasinoPayload,
  };
}

function getCasinoVotingRemainingMs(payload: CasinoPayload): number {
  if (payload.phase !== "voting") return 0;
  const endsAt = payload.timerEndsAt ? Date.parse(payload.timerEndsAt) : NaN;
  if (!Number.isFinite(endsAt)) return CASINO_VOTING_MS;
  return Math.max(0, endsAt - Date.now());
}

function buildCasinoRoundStartEvent(
  payload: CasinoPayload,
  votingRemainingMs?: number
) {
  return {
    minigame: "casino",
    phase: payload.phase,
    round: (payload.roundIndex ?? 0) + 1,
    totalRounds: payload.totalRounds,
    turn: payload.activePlayerId ?? null,
    turn_number: (payload.turnIndex ?? 0) + 1,
    turn_total: payload.turnOrder.length,
    coins: { ...payload.coinsByPlayer },
    pendingChoice: payload.pendingChoice ?? null,
    subgame: payload.subgame ?? null,
    roundSubgame: payload.roundSubgame ?? null,
    votes: { ...(payload.votes ?? {}) },
    timer_ms:
      payload.phase === "voting"
        ? Math.max(
            0,
            votingRemainingMs ?? getCasinoVotingRemainingMs(payload)
          )
        : null,
  };
}

function buildCasinoQuestionEvent(payload: CasinoPayload, timerMs: number) {
  const question = payload.currentQuestion!;
  const cards = payload.veintiunaCards ?? [];
  const reloj = payload.relojTier
    ? getRelojTier(payload.relojTier)
    : null;
  return {
    minigame: "casino",
    subgame: payload.subgame,
    id: question.id,
    tematica: question.tematica,
    subtematica: question.subtematica,
    tipo: question.tipo,
    enunciado: question.enunciado,
    opciones: payload.options ?? question.opciones,
    media_url: question.media_url,
    media_type: question.media_type,
    timer_ms: timerMs,
    turn: payload.activePlayerId ?? null,
    round: (payload.roundIndex ?? 0) + 1,
    total_rounds: payload.totalRounds,
    turn_number: (payload.turnIndex ?? 0) + 1,
    turn_total: payload.turnOrder.length,
    coins: { ...payload.coinsByPlayer },
    dado: payload.dado ?? null,
    ruletaCellId: payload.ruletaCellId ?? null,
    ruletaValue: payload.ruletaValue ?? null,
    relojTier: reloj?.tier ?? payload.relojTier ?? null,
    relojSeconds: reloj?.seconds ?? null,
    veintiunaCards: [...cards],
    veintiunaPot: cards.reduce((sum, value) => sum + value, 0),
    todoPot: payload.todoPot ?? null,
  };
}

function buildCasinoRevealEvent(reveal: CasinoReveal) {
  return {
    minigame: "casino",
    ...reveal,
    coinsByPlayer: { ...reveal.coinsByPlayer },
  };
}

async function startCasinoGame(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  if (memory.gameState.current_minigame !== "casino") return;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  const bank = getCasinoBank(roomId);
  const ids = Array.from(memory.players.keys());
  const roundsPerPlayer = Math.max(
    1,
    memory.room.config.repeticiones.casino ?? 0
  );
  const payload = createCasinoPayload(ids, roundsPerPlayer);
  memory.gameState.payload_json = payload as any;
  memory.gameState.current_round = 1;
  memory.gameState.phase = "minigame";
  memory.gameState.timer_ends_at = undefined;

  if (ids.length === 0 || bank.groups.length === 0) {
    payload.phase = "ended";
    payload.completed = true;
    payload.turnOrder = [];
    payload.totalRounds = 0;
    await endCasino(roomId);
    return;
  }

  void persistGameState(roomId);
  setRoomTimer(roomId, CASINO_FIRST_TURN_DELAY_MS, () => {
    void startCasinoRound(roomId, 0);
  });
}

async function startCasinoRound(
  roomId: string,
  roundIndex: number
): Promise<void> {
  const ctx = getCasinoContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  if (roundIndex >= payload.totalRounds) {
    await endCasino(roomId);
    return;
  }
  const playerIds = Array.from(memory.players.keys());
  if (!beginCasinoRound(payload, playerIds, roundIndex)) {
    await endCasino(roomId);
    return;
  }

  gameState.current_round = roundIndex + 1;
  gameState.phase = "minigame";
  const now = Date.now();
  payload.timerMs = CASINO_VOTING_MS;
  payload.timerEndsAt = new Date(now + CASINO_VOTING_MS).toISOString();
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);

  io.to(roomId).emit(
    "game:roundStart",
    buildCasinoRoundStartEvent(payload, CASINO_VOTING_MS)
  );

  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, CASINO_VOTING_MS, () => {
    const current = getCasinoContext(roomId);
    if (!current || current.payload.phase !== "voting") return;
    if (current.payload.timerEndsAt !== deadlineIso) return;
    void resolveCasinoVotingTurn(roomId);
  });
}

async function resolveCasinoVotingTurn(roomId: string): Promise<void> {
  const ctx = getCasinoContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  if (payload.phase !== "voting") return;

  clearRoomTimer(roomId);
  payload.timerEndsAt = undefined;
  payload.timerMs = undefined;
  gameState.timer_ends_at = undefined;

  const voterIds = Array.from(memory.players.keys());
  const bank = getCasinoBank(roomId);
  const outcome = resolveCasinoVoting(payload, voterIds, bank);
  if (!outcome.ok) {
    await endCasino(roomId);
    return;
  }

  void persistGameState(roomId);
  if (outcome.kind === "question") {
    emitCasinoQuestion(roomId);
  } else {
    io.to(roomId).emit("game:roundStart", buildCasinoRoundStartEvent(payload));
  }
}

function emitCasinoQuestion(roomId: string): void {
  const ctx = getCasinoContext(roomId);
  if (!ctx) return;
  const { gameState, payload } = ctx;
  if (payload.phase !== "question" || !payload.currentQuestion) return;

  const timerMs = payload.timerMs ?? getCasinoQuestionTimerMs(payload);
  const now = Date.now();
  payload.questionStartedAt = now;
  payload.timerMs = timerMs;
  payload.timerEndsAt = new Date(now + timerMs).toISOString();
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);

  io.to(roomId).emit(
    "game:question",
    buildCasinoQuestionEvent(payload, timerMs)
  );

  const questionId = payload.currentQuestion.id;
  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, timerMs, () => {
    const timeoutCtx = getCasinoContext(roomId);
    if (!timeoutCtx) return;
    const timeoutPayload = timeoutCtx.payload;
    if (timeoutPayload.phase !== "question") return;
    if (!timeoutPayload.currentQuestion) return;
    if (timeoutPayload.currentQuestion.id !== questionId) return;
    if (timeoutPayload.timerEndsAt !== deadlineIso) return;
    void resolveCasinoAnswer(roomId, { answer: "", timedOut: true });
  });
}

async function resolveCasinoAnswer(
  roomId: string,
  options: { playerId?: string; answer: string; timedOut?: boolean }
): Promise<CasinoReveal | null> {
  clearRoomTimer(roomId);

  const ctx = getCasinoContext(roomId);
  if (!ctx) return null;
  const { gameState, payload } = ctx;
  if (payload.phase !== "question") return null;

  const activePlayerId = payload.activePlayerId;
  if (!payload.currentQuestion || !activePlayerId) return null;
  if (options.playerId && options.playerId !== activePlayerId) return null;

  const timedOut = Boolean(options.timedOut);
  const answer = timedOut ? "" : options.answer;
  const outcome = answerCasinoQuestion(payload, answer, timedOut);
  if (!outcome.ok) return null;

  const reveal = outcome.reveal;
  payload.timerEndsAt = undefined;
  payload.timerMs = undefined;
  gameState.timer_ends_at = undefined;

  if (outcome.next === "decision") {
    payload.phase = "decision";
    payload.revealEndsAt = undefined;
    void persistGameState(roomId);
    io.to(roomId).emit("game:reveal", buildCasinoRevealEvent(reveal));
    return reveal;
  }

  payload.phase = "reveal";
  const revealEndsAt = new Date(Date.now() + CASINO_REVEAL_MS).toISOString();
  payload.revealEndsAt = revealEndsAt;
  void persistGameState(roomId);
  io.to(roomId).emit("game:reveal", buildCasinoRevealEvent(reveal));

  setRoomTimer(roomId, CASINO_REVEAL_MS, () => {
    const current = getCasinoContext(roomId);
    if (!current || current.payload.phase !== "reveal") return;
    if (current.payload.revealEndsAt !== revealEndsAt) return;
    void advanceCasinoAttempt(roomId);
  });

  return reveal;
}

async function applyCasinoDecision(
  roomId: string,
  decision: string
): Promise<{ ok: boolean; error?: string }> {
  const ctx = getCasinoContext(roomId);
  if (!ctx) return { ok: false, error: "No hay partida de Casino activa" };
  const { gameState, payload } = ctx;
  if (payload.phase !== "decision") {
    return { ok: false, error: "No hay decisión pendiente" };
  }

  const bank = getCasinoBank(roomId);
  const outcome = decideCasino(payload, decision, bank);
  if (!outcome.ok) return { ok: false, error: outcome.error };

  if (outcome.kind === "question") {
    payload.timerEndsAt = undefined;
    gameState.timer_ends_at = undefined;
    void persistGameState(roomId);
    emitCasinoQuestion(roomId);
    return { ok: true };
  }

  const reveal = outcome.reveal;
  gameState.timer_ends_at = undefined;
  payload.phase = "reveal";
  const revealEndsAt = new Date(Date.now() + CASINO_REVEAL_MS).toISOString();
  payload.revealEndsAt = revealEndsAt;
  void persistGameState(roomId);
  io.to(roomId).emit("game:reveal", buildCasinoRevealEvent(reveal));

  setRoomTimer(roomId, CASINO_REVEAL_MS, () => {
    const current = getCasinoContext(roomId);
    if (!current || current.payload.phase !== "reveal") return;
    if (current.payload.revealEndsAt !== revealEndsAt) return;
    void advanceCasinoAttempt(roomId);
  });

  return { ok: true };
}

async function advanceCasinoAttempt(roomId: string): Promise<void> {
  const ctx = getCasinoContext(roomId);
  if (!ctx) return;
  if (ctx.payload.phase === "ended") return;
  clearRoomTimer(roomId);
  const { payload } = ctx;
  const nextIndex = (payload.turnIndex ?? 0) + 1;
  if (nextIndex < payload.turnOrder.length) {
    const outcome = startCasinoAttempt(
      payload,
      nextIndex,
      getCasinoBank(roomId)
    );
    if (!outcome.ok) {
      await endCasino(roomId);
      return;
    }
    void persistGameState(roomId);
    if (outcome.kind === "question") {
      emitCasinoQuestion(roomId);
    } else {
      io.to(roomId).emit("game:roundStart", buildCasinoRoundStartEvent(payload));
    }
    return;
  }
  await startCasinoRound(roomId, (payload.roundIndex ?? 0) + 1);
}

async function handleCasinoActivePlayerLeft(roomId: string): Promise<void> {
  const ctx = getCasinoContext(roomId);
  if (!ctx) return;
  const { memory, payload } = ctx;
  if (payload.phase === "ended") return;

  if (payload.phase === "voting") {
    const voterIds = Array.from(memory.players.keys());
    if (voterIds.length === 0) {
      await endCasino(roomId);
      return;
    }
    if (allCasinoVotesCast(payload.votes, voterIds)) {
      await resolveCasinoVotingTurn(roomId);
      return;
    }
    if (!payload.activePlayerId || !memory.players.has(payload.activePlayerId)) {
      const maxIndex = Math.max(0, payload.turnOrder.length - 1);
      payload.turnIndex = Math.min(Math.max(0, payload.turnIndex ?? 0), maxIndex);
      payload.activePlayerId = payload.turnOrder[payload.turnIndex];
    }
    void persistGameState(roomId);
    io.to(roomId).emit("game:roundStart", buildCasinoRoundStartEvent(payload));
    return;
  }

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);
  const nextIndex = Math.max(0, payload.turnIndex ?? 0);
  if (nextIndex < payload.turnOrder.length) {
    const outcome = startCasinoAttempt(
      payload,
      nextIndex,
      getCasinoBank(roomId)
    );
    if (!outcome.ok) {
      await endCasino(roomId);
      return;
    }
    void persistGameState(roomId);
    if (outcome.kind === "question") {
      emitCasinoQuestion(roomId);
    } else {
      io.to(roomId).emit("game:roundStart", buildCasinoRoundStartEvent(payload));
    }
    return;
  }
  await startCasinoRound(roomId, (payload.roundIndex ?? 0) + 1);
}

async function handleCasinoVotingPlayerLeft(roomId: string): Promise<void> {
  const ctx = getCasinoContext(roomId);
  if (!ctx) return;
  const { memory, payload } = ctx;
  if (payload.phase !== "voting") return;
  const voterIds = Array.from(memory.players.keys());
  if (voterIds.length === 0) {
    await endCasino(roomId);
    return;
  }
  if (allCasinoVotesCast(payload.votes, voterIds)) {
    await resolveCasinoVotingTurn(roomId);
    return;
  }
  if (!payload.activePlayerId || !memory.players.has(payload.activePlayerId)) {
    const maxIndex = Math.max(0, payload.turnOrder.length - 1);
    payload.turnIndex = Math.min(Math.max(0, payload.turnIndex ?? 0), maxIndex);
    payload.activePlayerId = payload.turnOrder[payload.turnIndex];
  }
  io.to(roomId).emit("game:roundStart", buildCasinoRoundStartEvent(payload));
}

async function endCasino(roomId: string): Promise<void> {
  clearRoomTimer(roomId);
  const ctx = getCasinoContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;

  payload.phase = "ended";
  payload.completed = true;
  payload.timerEndsAt = undefined;
  payload.revealEndsAt = undefined;
  payload.currentQuestion = undefined;
  gameState.timer_ends_at = undefined;
  clearGameSyncState(roomId);
  void persistGameState(roomId);

  const playerList = Array.from(memory.players.values()).map((player) => ({
    session_id: player.session_id,
    nickname: player.nickname,
    avatar_id: player.avatar_id,
  }));
  const pointsByPlayer: Record<string, number> = {};
  for (const player of memory.players.values()) {
    const wc = payload.coinsByPlayer[player.session_id] ?? 0;
    const points = casinoWcToPoints(wc);
    pointsByPlayer[player.session_id] = points;
    if (points !== 0) {
      void saveScore(roomId, player.session_id, "casino", points);
    }
  }
  const podium = buildCasinoPodium(payload.coinsByPlayer, playerList).map(
    (entry) => ({
      ...entry,
      points: pointsByPlayer[entry.session_id] ?? 0,
    })
  );

  io.to(roomId).emit("game:minigameEnd", {
    minigame: "casino",
    podium,
    coins: { ...payload.coinsByPlayer },
    points: pointsByPlayer,
  });

  setRoomTimer(roomId, CASINO_PODIUM_MS, async () => {
    if (!getRoom(roomId)) return;
    const players = await getLeaderboard(roomId);
    if (!getRoom(roomId)) return;
    io.to(roomId).emit("game:leaderboard", {
      players,
      duration_ms: LEADERBOARD_MS,
    });
    awardPowerUpsAfterMinigame(roomId);
    setRoomTimer(roomId, LEADERBOARD_MS, () => {
      void advanceAfterLeaderboard(roomId);
    });
  });
}

/* ------------------------------------------------------------------ */
/*  ComboStreak: flujo completo                                       */
/* ------------------------------------------------------------------ */

let comboBankCache: ReturnType<typeof loadEligibleBank> | null = null;

function getComboBank(roomId: string): ReturnType<typeof loadEligibleBank> {
  if (!comboBankCache) comboBankCache = loadEligibleBank();
  return filterEligibleBankByTematicas(
    comboBankCache,
    getSelectedTematicas(roomId)
  );
}

interface ComboContext {
  memory: RoomMemory;
  gameState: GameState;
  payload: ComboStreakPayload;
}

function getComboContext(roomId: string): ComboContext | null {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return null;
  if (memory.gameState.current_minigame !== "combostreak") return null;

  const raw = memory.gameState.payload_json as any;
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.roundOrder)) {
    return null;
  }
  if (!Array.isArray(raw.categoryBag)) raw.categoryBag = [];
  if (!Array.isArray(raw.usedQuestionIds)) raw.usedQuestionIds = [];
  if (typeof raw.roundIndex !== "number") raw.roundIndex = 0;
  if (typeof raw.totalRounds !== "number") {
    raw.totalRounds = raw.roundOrder.length;
  }
  if (typeof raw.streak !== "number") raw.streak = 0;
  if (typeof raw.roundPoints !== "number") raw.roundPoints = 0;

  return {
    memory,
    gameState: memory.gameState,
    payload: raw as ComboStreakPayload,
  };
}

function buildComboRoundStartEvent(payload: ComboStreakPayload) {
  return {
    minigame: "combostreak",
    round: (payload.roundIndex ?? 0) + 1,
    totalRounds: payload.roundOrder.length,
    turn: payload.activePlayerId ?? null,
    tematica: payload.tematica ?? "",
    subtematica: payload.subtematica ?? "",
  };
}

function buildComboQuestionEvent(
  question: Question,
  payload: ComboStreakPayload,
  timerMs: number
) {
  const streak = payload.streak ?? 0;
  const tier = getComboTier(streak);
  return {
    minigame: "combostreak",
    id: question.id,
    tematica: question.tematica,
    subtematica: question.subtematica,
    tipo: question.tipo,
    enunciado: question.enunciado,
    opciones: shuffleQuestionOptions(question),
    media_url: question.media_url,
    media_type: question.media_type,
    timer_ms: timerMs,
    turn: payload.activePlayerId ?? null,
    round: (payload.roundIndex ?? 0) + 1,
    total_rounds: payload.roundOrder.length,
    question_index: payload.questionIndex ?? streak + 1,
    streak,
    multiplier: tier.multiplier,
    points: tier.points,
  };
}

async function startComboStreakGame(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  if (memory.gameState.current_minigame !== "combostreak") return;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  const bank = getComboBank(roomId);
  const ids = Array.from(memory.players.keys());
  const roundsPerPlayer = Math.max(
    1,
    memory.room.config.repeticiones.combostreak
  );
  const payload = createComboStreakPayload(ids, roundsPerPlayer);
  memory.gameState.payload_json = payload as any;
  memory.gameState.current_round = 1;
  memory.gameState.phase = "minigame";
  memory.gameState.timer_ends_at = undefined;

  if (ids.length === 0 || bank.groups.length === 0) {
    payload.phase = "ended";
    payload.completed = true;
    payload.roundOrder = [];
    payload.totalRounds = 0;
    await endComboStreak(roomId);
    return;
  }

  void persistGameState(roomId);
  setRoomTimer(roomId, COMBO_FIRST_ROUND_DELAY_MS, () => {
    void startComboRound(roomId, 0);
  });
}

async function startComboRound(
  roomId: string,
  roundIndex: number
): Promise<void> {
  const ctx = getComboContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  const order = payload.roundOrder;
  if (roundIndex >= order.length) {
    await endComboStreak(roomId);
    return;
  }
  const activePlayerId = order[roundIndex];
  if (!activePlayerId || !memory.players.has(activePlayerId)) {
    let next = roundIndex + 1;
    while (next < order.length && !memory.players.has(order[next])) next++;
    if (next >= order.length) {
      await endComboStreak(roomId);
      return;
    }
    await startComboRound(roomId, next);
    return;
  }

  const bank = getComboBank(roomId);
  const category = pickComboCategory(bank, payload);
  if (!category) {
    await endComboStreak(roomId);
    return;
  }
  ensureComboCategoryCapacity(bank, payload);

  payload.roundIndex = roundIndex;
  payload.totalRounds = order.length;
  payload.activePlayerId = activePlayerId;
  payload.phase = "category";
  payload.questionIndex = 1;
  payload.streak = 0;
  payload.roundPoints = 0;
  payload.roundOver = false;
  payload.lastReason = undefined;
  payload.currentQuestion = undefined;
  payload.questionStartedAt = 0;
  payload.timerEndsAt = undefined;

  gameState.current_round = roundIndex + 1;
  gameState.phase = "minigame";
  gameState.timer_ends_at = undefined;
  void persistGameState(roomId);

  io.to(roomId).emit("game:roundStart", buildComboRoundStartEvent(payload));
  setRoomTimer(roomId, COMBO_CATEGORY_MS, () => {
    askComboQuestion(roomId);
  });
}

function askComboQuestion(roomId: string): void {
  const ctx = getComboContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  if (payload.phase === "ended") return;

  const activePlayerId = payload.activePlayerId;
  if (!activePlayerId || !memory.players.has(activePlayerId)) {
    void handleComboActivePlayerLeft(roomId);
    return;
  }
  if ((payload.streak ?? 0) >= COMBO_STREAK_MAX_STREAK) {
    void advanceComboRound(roomId);
    return;
  }

  const bank = getComboBank(roomId);
  const question = pickComboQuestion(bank, payload);
  if (!question) {
    void advanceComboRound(roomId);
    return;
  }

  const streak = payload.streak ?? 0;
  const tier = getComboTier(streak);
  const now = Date.now();
  payload.phase = "question";
  payload.currentQuestion = question;
  payload.questionIndex = streak + 1;
  payload.questionStartedAt = now;
  payload.timerEndsAt = new Date(now + tier.timeMs).toISOString();
  payload.roundOver = false;
  payload.lastReason = undefined;
  if (isBatallonRoom(memory)) resetBatallonRoundState(payload);
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);

  io.to(roomId).emit(
    "game:question",
    buildComboQuestionEvent(question, payload, tier.timeMs)
  );
  if (isBatallonRoom(memory)) {
    syncPowerUpInventoryToSession(roomId, activePlayerId, false);
  }

  const questionId = question.id;
  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, tier.timeMs, () => {
    const timeoutCtx = getComboContext(roomId);
    if (!timeoutCtx) return;
    const timeoutPayload = timeoutCtx.payload;
    if (timeoutPayload.phase !== "question") return;
    if (!timeoutPayload.currentQuestion) return;
    if (timeoutPayload.currentQuestion.id !== questionId) return;
    if (timeoutPayload.timerEndsAt !== deadlineIso) return;
    void resolveComboAnswer(roomId, { answer: "", timedOut: true });
  });
}

interface ComboResolveResult {
  correct: boolean;
  points: number;
  multiplier: number;
  streak: number;
  roundPoints: number;
  roundOver: boolean;
  reason: ComboStreakReason;
}

async function resolveComboAnswer(
  roomId: string,
  options: { playerId?: string; answer: string; timedOut?: boolean }
): Promise<ComboResolveResult | null> {
  clearRoomTimer(roomId);

  const ctx = getComboContext(roomId);
  if (!ctx) return null;
  const { gameState, payload } = ctx;
  if (payload.phase !== "question") return null;

  const question = payload.currentQuestion;
  const activePlayerId = payload.activePlayerId;
  if (!question || !activePlayerId) return null;
  if (options.playerId && options.playerId !== activePlayerId) return null;

  const timedOut = Boolean(options.timedOut);
  const answer = timedOut ? "" : options.answer;
  const result = applyComboAnswer(payload, answer, timedOut);
  if (!result) return null;

  // Modo Batallón: plusFive suma +5 extra al acertar esta pregunta.
  if (result.correct && (payload as any).plusFiveActive && isBatallonRoomId(roomId)) {
    result.points += 5;
    result.roundPoints += 5;
    payload.roundPoints = (payload.roundPoints ?? 0) + 5;
  }

  payload.phase = "reveal";
  payload.timerEndsAt = undefined;
  gameState.timer_ends_at = undefined;

  if (result.points > 0) {
    // Memory score updates synchronously; Supabase write stays queued.
    void saveScore(roomId, activePlayerId, "combostreak", result.points);
  }
  if (!getRoom(roomId)) return result;
  void persistGameState(roomId);

  const revealEvent = {
    minigame: "combostreak",
    correcta: result.correcta,
    answer,
    correct: result.correct,
    timedOut: result.timedOut,
    points: result.points,
    multiplier: result.multiplier,
    streak: result.streak,
    roundPoints: result.roundPoints,
    answeredBy: activePlayerId,
    roundOver: result.roundOver,
    reason: result.reason,
    round: (payload.roundIndex ?? 0) + 1,
    total_rounds: payload.roundOrder.length,
    question_index: payload.questionIndex ?? 1,
    awarded:
      result.points > 0
        ? [{ session_id: activePlayerId, points: result.points }]
        : [],
  };
  comboRevealByRoom.set(roomId, {
    event: revealEvent,
    endsAt: Date.now() + COMBO_REVEAL_MS,
  });
  io.to(roomId).emit("game:reveal", revealEvent);

  if (result.roundOver) {
    setRoomTimer(roomId, COMBO_REVEAL_MS, () => {
      void advanceComboRound(roomId);
    });
  } else {
    setRoomTimer(roomId, COMBO_REVEAL_MS, () => {
      askComboQuestion(roomId);
    });
  }

  return {
    correct: result.correct,
    points: result.points,
    multiplier: result.multiplier,
    streak: result.streak,
    roundPoints: result.roundPoints,
    roundOver: result.roundOver,
    reason: result.reason,
  };
}

async function advanceComboRound(roomId: string): Promise<void> {
  const ctx = getComboContext(roomId);
  if (!ctx) return;
  const { payload } = ctx;
  if (payload.phase === "ended") return;
  const nextIndex = (payload.roundIndex ?? 0) + 1;
  await startComboRound(roomId, nextIndex);
}

async function handleComboActivePlayerLeft(roomId: string): Promise<void> {
  const ctx = getComboContext(roomId);
  if (!ctx) return;
  const { payload } = ctx;
  if (payload.phase === "ended") return;
  clearRoomTimer(roomId);
  clearGameSyncState(roomId);
  await startComboRound(roomId, payload.roundIndex ?? 0);
}

async function endComboStreak(roomId: string): Promise<void> {
  clearRoomTimer(roomId);
  const ctx = getComboContext(roomId);
  if (!ctx) return;
  const { gameState, payload } = ctx;

  payload.phase = "ended";
  payload.completed = true;
  payload.timerEndsAt = undefined;
  payload.currentQuestion = undefined;
  gameState.timer_ends_at = undefined;
  clearGameSyncState(roomId);
  void persistGameState(roomId);

  io.to(roomId).emit("game:minigameEnd", { minigame: "combostreak" });

  const players = await getLeaderboard(roomId);
  if (!getRoom(roomId)) return;
  io.to(roomId).emit("game:leaderboard", {
    players,
    duration_ms: LEADERBOARD_MS,
  });
  awardPowerUpsAfterMinigame(roomId);

  setRoomTimer(roomId, LEADERBOARD_MS, () => {
    void advanceAfterLeaderboard(roomId);
  });
}

/* ------------------------------------------------------------------ */
/*  Respuestas locas: flujo completo                                  */
/* ------------------------------------------------------------------ */

let respuestasPromptsCache: RespuestasPrompt[] | null = null;

function getRespuestasPrompts(): RespuestasPrompt[] {
  if (!respuestasPromptsCache) {
    respuestasPromptsCache = loadRespuestasPrompts();
  }
  return respuestasPromptsCache;
}

interface RespuestasContext {
  memory: RoomMemory;
  gameState: GameState;
  payload: RespuestasLocasPayload;
}

function getRespuestasContext(roomId: string): RespuestasContext | null {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return null;
  if (memory.gameState.current_minigame !== "respuestas_locas") return null;

  const raw = memory.gameState.payload_json as any;
  if (!raw || typeof raw !== "object") return null;
  if (!Array.isArray(raw.promptBag)) raw.promptBag = [];
  if (!raw.answers || typeof raw.answers !== "object") raw.answers = {};
  if (!raw.answerIds || typeof raw.answerIds !== "object") raw.answerIds = {};
  if (!Array.isArray(raw.ballot)) raw.ballot = [];
  if (!raw.votes || typeof raw.votes !== "object") raw.votes = {};
  if (!raw.totalVotes || typeof raw.totalVotes !== "object") raw.totalVotes = {};
  if (typeof raw.round !== "number") raw.round = 1;
  if (typeof raw.totalRounds !== "number") {
    raw.totalRounds = Math.max(
      1,
      memory.room.config.repeticiones.respuestas_locas
    );
  }

  return {
    memory,
    gameState: memory.gameState,
    payload: raw as RespuestasLocasPayload,
  };
}

function buildRespuestasQuestionEvent(
  payload: RespuestasLocasPayload,
  timerMs: number
) {
  return {
    minigame: "respuestas_locas",
    id: payload.prompt?.id ?? "",
    round: payload.round,
    totalRounds: payload.totalRounds,
    enunciado: payload.prompt?.enunciado ?? "",
    timer_ms: timerMs,
    max_length: RESPUESTAS_MAX_ANSWER_LENGTH,
  };
}

function emitRespuestasVoteStart(
  roomId: string,
  onlySocket?: Socket
): void {
  const ctx = getRespuestasContext(roomId);
  if (!ctx) return;
  const { memory, payload } = ctx;
  const now = Date.now();
  const endsAt = payload.timerEndsAt
    ? Date.parse(payload.timerEndsAt)
    : now + RESPUESTAS_VOTE_MS;
  const remainingMs = Math.max(0, endsAt - now);
  const playerIds = Array.from(memory.players.keys());
  const base = {
    minigame: "respuestas_locas",
    round: payload.round,
    totalRounds: payload.totalRounds,
    prompt_id: payload.prompt?.id ?? "",
    enunciado: payload.prompt?.enunciado ?? "",
    answers: (payload.ballot ?? []).map((entry) => ({
      id: entry.id,
      text: entry.text,
    })),
    timer_ms: remainingMs,
    voted_count: countRespuestasVotes(payload, playerIds),
    total_voters: playerIds.length,
  };

  const sendTo = (sock: Socket) => {
    const sid = (sock.data as any)?.sessionId as string | undefined;
    if (!sid || !memory.players.has(sid)) return;
    sock.emit("game:voteStart", {
      ...base,
      own_answer_id: payload.answerIds?.[sid] ?? null,
      has_voted: Boolean(payload.votes?.[sid]),
    });
  };

  if (onlySocket) {
    sendTo(onlySocket);
    return;
  }
  for (const sock of io.sockets.sockets.values()) {
    if (getSocketRoom(sock) === roomId) sendTo(sock);
  }
}

async function startRespuestasLocasGame(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  if (memory.gameState.current_minigame !== "respuestas_locas") return;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  const prompts = getRespuestasPrompts();
  const ids = Array.from(memory.players.keys());
  const totalRounds = Math.max(
    1,
    memory.room.config.repeticiones.respuestas_locas
  );
  const payload = createRespuestasPayload(totalRounds);
  memory.gameState.payload_json = payload as any;
  memory.gameState.current_round = 1;
  memory.gameState.phase = "minigame";
  memory.gameState.timer_ends_at = undefined;

  if (ids.length === 0 || prompts.length === 0) {
    payload.phase = "ended";
    payload.completed = true;
    await endRespuestasLocas(roomId);
    return;
  }

  void persistGameState(roomId);
  setRoomTimer(roomId, RESPUESTAS_FIRST_DELAY_MS, () => {
    startRespuestasRound(roomId, 1);
  });
}

function startRespuestasRound(roomId: string, round: number): void {
  const ctx = getRespuestasContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  if (round > payload.totalRounds || memory.players.size === 0) {
    void endRespuestasLocas(roomId);
    return;
  }
  const prompts = getRespuestasPrompts();
  const prompt = pickRespuestasPrompt(prompts, payload);
  if (!prompt) {
    void endRespuestasLocas(roomId);
    return;
  }

  const now = Date.now();
  payload.phase = "answering";
  payload.round = round;
  payload.prompt = prompt;
  payload.answers = {};
  payload.answerIds = {};
  payload.ballot = [];
  payload.votes = {};
  payload.questionStartedAt = now;
  payload.timerEndsAt = new Date(now + RESPUESTAS_ANSWER_MS).toISOString();
  payload.completed = false;

  gameState.current_round = round;
  gameState.phase = "minigame";
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);

  io.to(roomId).emit("game:roundStart", {
    minigame: "respuestas_locas",
    round,
    totalRounds: payload.totalRounds,
  });
  io.to(roomId).emit("game:question", {
    ...buildRespuestasQuestionEvent(payload, RESPUESTAS_ANSWER_MS),
    total_players: memory.players.size,
    submitted_count: 0,
  });

  const promptId = prompt.id;
  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, RESPUESTAS_ANSWER_MS, () => {
    const timeoutCtx = getRespuestasContext(roomId);
    if (!timeoutCtx) return;
    const timeoutPayload = timeoutCtx.payload;
    if (timeoutPayload.phase !== "answering") return;
    if (timeoutPayload.prompt?.id !== promptId) return;
    if (timeoutPayload.timerEndsAt !== deadlineIso) return;
    finishRespuestasAnswering(roomId);
  });
}

function finishRespuestasAnswering(roomId: string): void {
  clearRoomTimer(roomId);
  const ctx = getRespuestasContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  if (payload.phase !== "answering") return;

  const playerIds = Array.from(memory.players.keys());
  fillMissingRespuestasAnswers(payload, playerIds);
  payload.timerEndsAt = undefined;
  gameState.timer_ends_at = undefined;
  void persistGameState(roomId);
  startRespuestasVoting(roomId);
}

function startRespuestasVoting(roomId: string): void {
  const ctx = getRespuestasContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  const playerIds = Array.from(memory.players.keys());
  buildRespuestasBallot(payload, playerIds);
  payload.phase = "voting";

  if (payload.ballot.length === 0) {
    payload.timerEndsAt = undefined;
    gameState.timer_ends_at = undefined;
    void persistGameState(roomId);
    resolveRespuestasVoting(roomId);
    return;
  }

  const now = Date.now();
  payload.timerEndsAt = new Date(now + RESPUESTAS_VOTE_MS).toISOString();
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);
  emitRespuestasVoteStart(roomId);

  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, RESPUESTAS_VOTE_MS, () => {
    const timeoutCtx = getRespuestasContext(roomId);
    if (!timeoutCtx) return;
    const timeoutPayload = timeoutCtx.payload;
    if (timeoutPayload.phase !== "voting") return;
    if (timeoutPayload.timerEndsAt !== deadlineIso) return;
    resolveRespuestasVoting(roomId);
  });
}

function resolveRespuestasVoting(roomId: string): void {
  clearRoomTimer(roomId);
  const ctx = getRespuestasContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  if (payload.phase !== "voting") return;

  const playerIds = Array.from(memory.players.keys());
  const outcome = resolveRespuestasVotes(payload, playerIds);
  for (const award of outcome.awarded) {
    void saveScore(roomId, award.session_id, "respuestas_locas", award.points);
  }

  payload.phase = "reveal";
  payload.timerEndsAt = undefined;
  gameState.timer_ends_at = undefined;
  if (!getRoom(roomId)) return;
  void persistGameState(roomId);

  const revealEvent = {
    minigame: "respuestas_locas",
    round: payload.round,
    total_rounds: payload.totalRounds,
    prompt_id: payload.prompt?.id ?? "",
    enunciado: payload.prompt?.enunciado ?? "",
    results: outcome.results,
    votes_cast: outcome.votes_cast,
    awarded: outcome.awarded,
  };
  respuestasRevealByRoom.set(roomId, {
    event: revealEvent,
    endsAt: Date.now() + RESPUESTAS_REVEAL_MS,
  });
  io.to(roomId).emit("game:reveal", revealEvent);

  setRoomTimer(roomId, RESPUESTAS_REVEAL_MS, () => {
    advanceRespuestasRound(roomId);
  });
}

function advanceRespuestasRound(roomId: string): void {
  const ctx = getRespuestasContext(roomId);
  if (!ctx) return;
  const { payload } = ctx;
  if (payload.phase === "ended") return;
  const next = (payload.round ?? 0) + 1;
  if (next > payload.totalRounds) {
    void endRespuestasLocas(roomId);
    return;
  }
  startRespuestasRound(roomId, next);
}

function handleRespuestasPlayerLeft(roomId: string): void {
  const ctx = getRespuestasContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  if (payload.phase === "ended" || payload.phase === "reveal") return;

  const playerIds = Array.from(memory.players.keys());
  if (playerIds.length === 0) {
    void endRespuestasLocas(roomId);
    return;
  }

  if (payload.phase === "answering") {
    if (
      payload.prompt &&
      playerIds.every((id) => hasAnswered(payload, id))
    ) {
      finishRespuestasAnswering(roomId);
    }
    return;
  }

  if (payload.phase === "voting") {
    if (payload.ballot.length === 0) {
      clearRoomTimer(roomId);
      payload.timerEndsAt = undefined;
      gameState.timer_ends_at = undefined;
      resolveRespuestasVoting(roomId);
      return;
    }
    const allVoted = playerIds.every((id) =>
      Object.prototype.hasOwnProperty.call(payload.votes ?? {}, id)
    );
    if (allVoted) {
      clearRoomTimer(roomId);
      payload.timerEndsAt = undefined;
      gameState.timer_ends_at = undefined;
      resolveRespuestasVoting(roomId);
    }
  }
}

async function endRespuestasLocas(roomId: string): Promise<void> {
  clearRoomTimer(roomId);
  const ctx = getRespuestasContext(roomId);
  if (!ctx) return;
  const { gameState, payload } = ctx;

  payload.phase = "ended";
  payload.completed = true;
  payload.timerEndsAt = undefined;
  gameState.timer_ends_at = undefined;
  clearGameSyncState(roomId);
  void persistGameState(roomId);

  io.to(roomId).emit("game:minigameEnd", { minigame: "respuestas_locas" });

  const players = await getLeaderboard(roomId);
  if (!getRoom(roomId)) return;
  io.to(roomId).emit("game:leaderboard", {
    players,
    duration_ms: LEADERBOARD_MS,
  });
  awardPowerUpsAfterMinigame(roomId);

  setRoomTimer(roomId, LEADERBOARD_MS, () => {
    void advanceAfterLeaderboard(roomId);
  });
}

/* ------------------------------------------------------------------ */
/*  Impostor: flujo completo                                          */
/* ------------------------------------------------------------------ */

let impostorQuestionsCache: ImpostorQuestion[] | null = null;

function getImpostorQuestions(roomId: string): ImpostorQuestion[] {
  if (!impostorQuestionsCache) {
    impostorQuestionsCache = collectImpostorQuestions(loadEligibleBank());
  }
  const tematicas = getSelectedTematicas(roomId);
  if (!tematicas || tematicas.length === 0) return impostorQuestionsCache;
  const allowed = new Set(tematicas);
  return impostorQuestionsCache.filter((question) =>
    allowed.has(question.tematica)
  );
}

interface ImpostorContext {
  memory: RoomMemory;
  gameState: GameState;
  payload: ImpostorPayload;
}

function getImpostorContext(roomId: string): ImpostorContext | null {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return null;
  if (memory.gameState.current_minigame !== "impostor") return null;

  const raw = memory.gameState.payload_json as any;
  if (!raw || typeof raw !== "object") return null;
  if (!Array.isArray(raw.aliveIds)) {
    raw.aliveIds = Array.from(memory.players.keys());
  }
  if (!Array.isArray(raw.usedQuestionIds)) raw.usedQuestionIds = [];
  if (!raw.answers || typeof raw.answers !== "object") raw.answers = {};
  if (!raw.votes || typeof raw.votes !== "object") raw.votes = {};
  if (!Array.isArray(raw.chatLog)) raw.chatLog = [];
  if (!raw.chatLastAt || typeof raw.chatLastAt !== "object") {
    raw.chatLastAt = {};
  }
  if (typeof raw.round !== "number") raw.round = 1;
  if (typeof raw.crewCount !== "number") {
    raw.crewCount = Math.max(0, memory.players.size - 1);
  }
  raw.aliveIds = raw.aliveIds.filter(
    (id: unknown): id is string =>
      typeof id === "string" && memory.players.has(id)
  );

  return {
    memory,
    gameState: memory.gameState,
    payload: raw as ImpostorPayload,
  };
}

function getImpostorAliveIds(
  memory: RoomMemory,
  payload: ImpostorPayload
): string[] {
  return payload.aliveIds.filter((id) => memory.players.has(id));
}

function buildImpostorQuestionEvent(
  payload: ImpostorPayload,
  sessionId: string | undefined,
  timerMs: number,
  submittedCount: number,
  totalPlayers: number
) {
  const isImpostor =
    Boolean(sessionId) && sessionId === payload.impostorId;
  if (isImpostor) {
    // The impostor never sees the question, options, media or correct answer.
    return {
      minigame: "impostor",
      round: payload.round,
      id: payload.question?.id ?? "",
      is_impostor: true,
      fake_answer: payload.fakeAnswer ?? "",
      timer_ms: timerMs,
      has_answered: sessionId
        ? hasAnsweredImpostor(payload, sessionId)
        : false,
      total_players: totalPlayers,
      submitted_count: submittedCount,
    };
  }
  const question = payload.question;
  return {
    minigame: "impostor",
    round: payload.round,
    is_impostor: false,
    id: question?.id ?? "",
    tematica: question?.tematica ?? "",
    subtematica: question?.subtematica ?? "",
    tipo: question?.tipo ?? "",
    enunciado: question?.enunciado ?? "",
    opciones: question ? shuffleQuestionOptions(question) : [],
    media_url: question?.media_url ?? "",
    media_type: question?.media_type ?? "",
    timer_ms: timerMs,
    has_answered: sessionId
      ? hasAnsweredImpostor(payload, sessionId)
      : false,
    total_players: totalPlayers,
    submitted_count: submittedCount,
  };
}

function emitImpostorQuestion(roomId: string, onlySocket?: Socket): void {
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, payload } = ctx;
  const now = Date.now();
  const endsAt = payload.timerEndsAt
    ? Date.parse(payload.timerEndsAt)
    : now + IMPOSTOR_ANSWER_MS;
  const remainingMs = Math.max(0, endsAt - now);
  const aliveIds = getImpostorAliveIds(memory, payload);
  const aliveSet = new Set(aliveIds);
  const submitted = countImpostorSubmitted(payload, aliveIds);

  const sendTo = (sock: Socket) => {
    const sid = (sock.data as any)?.sessionId as string | undefined;
    if (!sid || !memory.players.has(sid)) return;
    if (!aliveSet.has(sid)) return;
    sock.emit(
      "game:question",
      buildImpostorQuestionEvent(
        payload,
        sid,
        remainingMs,
        submitted,
        aliveIds.length
      )
    );
  };

  if (onlySocket) {
    sendTo(onlySocket);
    return;
  }
  for (const sock of io.sockets.sockets.values()) {
    if (getSocketRoom(sock) === roomId) sendTo(sock);
  }
}

function emitImpostorDiscussionStart(
  roomId: string,
  onlySocket?: Socket
): void {
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, payload } = ctx;
  const aliveIds = getImpostorAliveIds(memory, payload);
  const aliveSet = new Set(aliveIds);
  const now = Date.now();
  const endsAt = payload.timerEndsAt
    ? Date.parse(payload.timerEndsAt)
    : now + IMPOSTOR_DISCUSSION_MS;
  const remainingMs = Math.max(0, endsAt - now);
  const event = {
    minigame: "impostor",
    round: payload.round,
    alive_ids: aliveIds,
    players: Array.from(memory.players.keys()).map((id) => ({
      session_id: id,
      answer: payload.answers[id] ?? "",
      alive: aliveSet.has(id),
    })),
    timer_ms: remainingMs,
    chat: payload.chatLog ?? [],
    max_length: IMPOSTOR_CHAT_MAX_LENGTH,
  };
  if (onlySocket) {
    onlySocket.emit("game:discussionStart", event);
    return;
  }
  for (const sock of io.sockets.sockets.values()) {
    if (getSocketRoom(sock) === roomId) {
      sock.emit("game:discussionStart", event);
    }
  }
}

function emitImpostorVoteStart(roomId: string, onlySocket?: Socket): void {
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, payload } = ctx;
  const aliveIds = getImpostorAliveIds(memory, payload);
  const aliveSet = new Set(aliveIds);
  const now = Date.now();
  const endsAt = payload.timerEndsAt
    ? Date.parse(payload.timerEndsAt)
    : now + IMPOSTOR_VOTE_MS;
  const remainingMs = Math.max(0, endsAt - now);
  const base = {
    minigame: "impostor",
    round: payload.round,
    players: aliveIds.map((id) => ({
      session_id: id,
      answer: payload.answers[id] ?? "",
    })),
    timer_ms: remainingMs,
    voted_count: countImpostorVotes(payload, aliveIds),
    total_voters: aliveIds.length,
    chat: payload.chatLog ?? [],
  };

  const sendTo = (sock: Socket) => {
    const sid = (sock.data as any)?.sessionId as string | undefined;
    if (!sid || !memory.players.has(sid)) return;
    sock.emit("game:voteStart", {
      ...base,
      own_session_id: sid,
      can_vote: aliveSet.has(sid),
      has_voted: Object.prototype.hasOwnProperty.call(
        payload.votes ?? {},
        sid
      ),
    });
  };

  if (onlySocket) {
    sendTo(onlySocket);
    return;
  }
  for (const sock of io.sockets.sockets.values()) {
    if (getSocketRoom(sock) === roomId) sendTo(sock);
  }
}

async function startImpostorGame(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  if (memory.gameState.current_minigame !== "impostor") return;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  const questions = getImpostorQuestions(roomId);
  const ids = Array.from(memory.players.keys());
  const payload = createImpostorPayload(ids);
  const impostorId = pickImpostorId(ids);
  if (impostorId) payload.impostorId = impostorId;
  memory.gameState.payload_json = payload as any;
  memory.gameState.current_round = 1;
  memory.gameState.phase = "minigame";
  memory.gameState.timer_ends_at = undefined;

  if (ids.length < 3 || !impostorId || questions.length === 0) {
    payload.phase = "ended";
    payload.completed = true;
    await endImpostor(roomId);
    return;
  }

  void persistGameState(roomId);
  setRoomTimer(roomId, IMPOSTOR_FIRST_DELAY_MS, () => {
    startImpostorRound(roomId, 1);
  });
}

function startImpostorRound(roomId: string, round: number): void {
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;

  clearRoomTimer(roomId);
  clearGameSyncState(roomId);

  const aliveIds = getImpostorAliveIds(memory, payload);
  if (
    aliveIds.length < 3 ||
    !payload.impostorId ||
    !memory.players.has(payload.impostorId)
  ) {
    void endImpostor(roomId);
    return;
  }
  const questions = getImpostorQuestions(roomId);
  const question = pickImpostorQuestion(questions, payload.usedQuestionIds);
  if (!question) {
    void endImpostor(roomId);
    return;
  }
  if (!payload.usedQuestionIds.includes(question.id)) {
    payload.usedQuestionIds.push(question.id);
  }
  if (payload.usedQuestionIds.length >= questions.length) {
    // Bag exhausted: next round starts a fresh shuffle.
    payload.usedQuestionIds = [question.id];
  }

  const now = Date.now();
  payload.phase = "answering";
  payload.round = round;
  payload.question = question;
  payload.fakeAnswer = pickWrongAnswer(question);
  payload.answers = {};
  payload.votes = {};
  payload.chatLog = [];
  payload.chatLastAt = {};
  payload.questionStartedAt = now;
  payload.timerEndsAt = new Date(now + IMPOSTOR_ANSWER_MS).toISOString();
  payload.completed = false;
  payload.aliveIds = aliveIds;

  gameState.current_round = round;
  gameState.phase = "minigame";
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);

  io.to(roomId).emit("game:roundStart", {
    minigame: "impostor",
    round,
    alive_ids: aliveIds,
  });
  emitImpostorQuestion(roomId);

  const questionId = question.id;
  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, IMPOSTOR_ANSWER_MS, () => {
    const timeoutCtx = getImpostorContext(roomId);
    if (!timeoutCtx) return;
    const timeoutPayload = timeoutCtx.payload;
    if (timeoutPayload.phase !== "answering") return;
    if (timeoutPayload.question?.id !== questionId) return;
    if (timeoutPayload.timerEndsAt !== deadlineIso) return;
    finishImpostorAnswering(roomId);
  });
}

function finishImpostorAnswering(roomId: string): void {
  clearRoomTimer(roomId);
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { gameState, payload } = ctx;
  if (payload.phase !== "answering") return;

  fillMissingImpostorAnswers(payload);
  payload.timerEndsAt = undefined;
  gameState.timer_ends_at = undefined;
  void persistGameState(roomId);
  startImpostorDiscussion(roomId);
}

function startImpostorDiscussion(roomId: string): void {
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  const aliveIds = getImpostorAliveIds(memory, payload);
  if (
    aliveIds.length < 3 ||
    !payload.impostorId ||
    !memory.players.has(payload.impostorId)
  ) {
    void endImpostor(roomId);
    return;
  }

  clearRoomTimer(roomId);
  payload.phase = "discussion";
  payload.chatLog = [];
  payload.chatLastAt = {};
  const now = Date.now();
  payload.discussionStartedAt = now;
  payload.timerEndsAt = new Date(now + IMPOSTOR_DISCUSSION_MS).toISOString();
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);
  emitImpostorDiscussionStart(roomId);

  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, IMPOSTOR_DISCUSSION_MS, () => {
    const timeoutCtx = getImpostorContext(roomId);
    if (!timeoutCtx) return;
    const timeoutPayload = timeoutCtx.payload;
    if (timeoutPayload.phase !== "discussion") return;
    if (timeoutPayload.timerEndsAt !== deadlineIso) return;
    startImpostorVoting(roomId);
  });
}

function startImpostorVoting(roomId: string): void {
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  const aliveIds = getImpostorAliveIds(memory, payload);
  if (
    aliveIds.length < 3 ||
    !payload.impostorId ||
    !memory.players.has(payload.impostorId)
  ) {
    void endImpostor(roomId);
    return;
  }

  clearRoomTimer(roomId);
  payload.phase = "voting";
  payload.votes = {};
  const now = Date.now();
  payload.timerEndsAt = new Date(now + IMPOSTOR_VOTE_MS).toISOString();
  gameState.timer_ends_at = payload.timerEndsAt;
  void persistGameState(roomId);
  emitImpostorVoteStart(roomId);

  const deadlineIso = payload.timerEndsAt;
  setRoomTimer(roomId, IMPOSTOR_VOTE_MS, () => {
    const timeoutCtx = getImpostorContext(roomId);
    if (!timeoutCtx) return;
    const timeoutPayload = timeoutCtx.payload;
    if (timeoutPayload.phase !== "voting") return;
    if (timeoutPayload.timerEndsAt !== deadlineIso) return;
    resolveImpostorVoting(roomId);
  });
}

function revealImpostorRound(
  roomId: string,
  outcome: ImpostorRoundOutcome | null,
  extras?: { impostorLeft?: boolean }
): void {
  clearRoomTimer(roomId);
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  const aliveIds = getImpostorAliveIds(memory, payload);
  const impostorId = payload.impostorId ?? null;
  const results = outcome
    ? outcome.results
    : aliveIds.map((sessionId) => ({
        session_id: sessionId,
        answer: payload.answers[sessionId] ?? "",
        votes: 0,
        voted_for: null,
        voted_for_impostor: false,
        points: 0,
      }));
  const awarded = outcome ? outcome.awarded : [];
  if (outcome) {
    for (const award of awarded) {
      void saveScore(roomId, award.session_id, "impostor", award.points);
    }
  }

  payload.phase = "reveal";
  payload.timerEndsAt = undefined;
  gameState.timer_ends_at = undefined;
  if (!getRoom(roomId)) return;
  void persistGameState(roomId);

  const gameOver = outcome ? outcome.game_over : true;
  const revealEvent = {
    minigame: "impostor",
    round: payload.round,
    correcta: payload.question?.correcta ?? "",
    impostor_id: impostorId,
    discovered: outcome ? outcome.discovered : false,
    votes_cast: outcome ? outcome.votes_cast : 0,
    eliminated_id: outcome ? outcome.eliminated_id : null,
    tie: outcome ? outcome.tie : false,
    game_over: gameOver,
    total_players: results.length,
    results,
    awarded,
    ...(extras?.impostorLeft ? { impostor_left: true } : {}),
  };
  impostorRevealByRoom.set(roomId, {
    event: revealEvent,
    endsAt: Date.now() + IMPOSTOR_REVEAL_MS,
  });
  io.to(roomId).emit("game:reveal", revealEvent);

  setRoomTimer(roomId, IMPOSTOR_REVEAL_MS, () => {
    if (gameOver) {
      void endImpostor(roomId);
    } else {
      advanceImpostorRound(roomId);
    }
  });
}

function resolveImpostorVoting(roomId: string): void {
  clearRoomTimer(roomId);
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, payload } = ctx;
  if (payload.phase !== "voting") return;
  const aliveIds = getImpostorAliveIds(memory, payload);
  const outcome = resolveImpostorVotes(payload, aliveIds);
  revealImpostorRound(roomId, outcome);
}

function advanceImpostorRound(roomId: string): void {
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, payload } = ctx;
  if (payload.phase === "ended") return;
  const aliveIds = getImpostorAliveIds(memory, payload);
  if (
    aliveIds.length < 3 ||
    !payload.impostorId ||
    !memory.players.has(payload.impostorId)
  ) {
    void endImpostor(roomId);
    return;
  }
  startImpostorRound(roomId, (payload.round ?? 0) + 1);
}

function handleImpostorPlayerLeft(roomId: string): void {
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { memory, gameState, payload } = ctx;
  if (payload.phase === "ended" || payload.phase === "reveal") return;

  if (payload.impostorId && !memory.players.has(payload.impostorId)) {
    // The impostor left mid-round: close the round without points and end.
    revealImpostorRound(roomId, null, { impostorLeft: true });
    return;
  }

  const aliveIds = getImpostorAliveIds(memory, payload);
  if (aliveIds.length <= 2) {
    void endImpostor(roomId);
    return;
  }

  if (payload.phase === "answering") {
    if (
      payload.question &&
      aliveIds.every((id) => hasAnsweredImpostor(payload, id))
    ) {
      finishImpostorAnswering(roomId);
    }
    return;
  }

  if (payload.phase === "discussion") return;

  if (payload.phase === "voting") {
    const allVoted = aliveIds.every((id) =>
      Object.prototype.hasOwnProperty.call(payload.votes ?? {}, id)
    );
    if (allVoted) {
      clearRoomTimer(roomId);
      payload.timerEndsAt = undefined;
      gameState.timer_ends_at = undefined;
      resolveImpostorVoting(roomId);
    }
  }
}

async function endImpostor(roomId: string): Promise<void> {
  clearRoomTimer(roomId);
  const ctx = getImpostorContext(roomId);
  if (!ctx) return;
  const { gameState, payload } = ctx;

  payload.phase = "ended";
  payload.completed = true;
  payload.timerEndsAt = undefined;
  gameState.timer_ends_at = undefined;
  clearGameSyncState(roomId);
  void persistGameState(roomId);

  io.to(roomId).emit("game:minigameEnd", { minigame: "impostor" });

  const players = await getLeaderboard(roomId);
  if (!getRoom(roomId)) return;
  io.to(roomId).emit("game:leaderboard", {
    players,
    duration_ms: LEADERBOARD_MS,
  });
  awardPowerUpsAfterMinigame(roomId);

  setRoomTimer(roomId, LEADERBOARD_MS, () => {
    void advanceAfterLeaderboard(roomId);
  });
}

async function startMinigameFlow(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  ensureBatallonGrantTimer(roomId);
  const minigame = memory.gameState.current_minigame;
  if (minigame === "preguntas") {
    await startPreguntasGame(roomId);
  } else if (minigame === "papa_caliente") {
    await startPapaCalienteGame(roomId);
  } else if (minigame === "combostreak") {
    await startComboStreakGame(roomId);
  } else if (minigame === "respuestas_locas") {
    await startRespuestasLocasGame(roomId);
  } else if (minigame === "impostor") {
    await startImpostorGame(roomId);
  } else if (minigame === "casino") {
    await startCasinoGame(roomId);
  }
}

interface ResumeSyncSnapshot {
  roulette?: { event: any; remainingMs: number };
  preguntasReveal?: { event: any; remainingMs: number };
  papaReveal?: { event: any; remainingMs: number };
  comboReveal?: { event: any; remainingMs: number };
  respuestasReveal?: { event: any; remainingMs: number };
  impostorReveal?: { event: any; remainingMs: number };
}

interface ResumeSnapshot {
  minigame: string;
  phase: string;
  gamePhase?: string;
  round?: number;
  remainingMs: number;
  savedAt: number;
  sync?: ResumeSyncSnapshot;
}

const resumedRoomIds = new Set<string>();
const resumeScheduledRooms = new Set<string>();

function fallbackRemainingMs(payload: any, now: number): number | null {
  if (typeof payload?.timerEndsAt === "string") {
    const endsAt = Date.parse(payload.timerEndsAt);
    if (Number.isFinite(endsAt)) return Math.max(0, endsAt - now);
  }
  return null;
}

function captureResumeSync(roomId: string, now: number): ResumeSyncSnapshot {
  const sync: ResumeSyncSnapshot = {};

  const roulette = rouletteStateByRoom.get(roomId);
  if (roulette) {
    sync.roulette = {
      event: roulette.event,
      remainingMs: Math.max(
        0,
        roulette.event.duration_ms - (now - roulette.startedAt)
      ),
    };
  }
  const preguntasReveal = revealStateByRoom.get(roomId);
  if (preguntasReveal) {
    sync.preguntasReveal = {
      event: preguntasReveal.event,
      remainingMs: Math.max(0, preguntasReveal.endsAt - now),
    };
  }
  const papaReveal = papaRevealByRoom.get(roomId);
  if (papaReveal) {
    sync.papaReveal = {
      event: papaReveal.event,
      remainingMs: Math.max(0, papaReveal.endsAt - now),
    };
  }
  const comboReveal = comboRevealByRoom.get(roomId);
  if (comboReveal) {
    sync.comboReveal = {
      event: comboReveal.event,
      remainingMs: Math.max(0, comboReveal.endsAt - now),
    };
  }
  const respuestasReveal = respuestasRevealByRoom.get(roomId);
  if (respuestasReveal) {
    sync.respuestasReveal = {
      event: respuestasReveal.event,
      remainingMs: Math.max(0, respuestasReveal.endsAt - now),
    };
  }
  const impostorReveal = impostorRevealByRoom.get(roomId);
  if (impostorReveal) {
    sync.impostorReveal = {
      event: impostorReveal.event,
      remainingMs: Math.max(0, impostorReveal.endsAt - now),
    };
  }
  return sync;
}

function buildResumeSnapshot(
  roomId: string,
  memory: RoomMemory,
  now = Date.now()
): ResumeSnapshot | null {
  if (memory.room.status !== "playing" || !memory.gameState) return null;
  const gameState = memory.gameState;
  const payload: any = gameState.payload_json;
  const payloadPhase =
    typeof payload?.phase === "string" ? payload.phase : gameState.phase;
  const timerRemaining = getRoomTimerRemainingMs(roomId);
  const remainingMs =
    timerRemaining !== null
      ? timerRemaining
      : fallbackRemainingMs(payload, now) ?? 0;
  const sync = captureResumeSync(roomId, now);
  const hasSync = Object.keys(sync).length > 0;
  return {
    minigame: gameState.current_minigame,
    phase: payloadPhase,
    gamePhase: gameState.phase,
    round: gameState.current_round,
    remainingMs: Math.max(0, Math.round(remainingMs)),
    savedAt: now,
    ...(hasSync ? { sync } : {}),
  };
}

function restoreResumeSync(
  roomId: string,
  sync: ResumeSyncSnapshot | undefined
): void {
  if (!sync || typeof sync !== "object") return;
  const now = Date.now();
  if (sync.roulette?.event) {
    rouletteStateByRoom.set(roomId, {
      event: {
        ...sync.roulette.event,
        duration_ms: Math.max(0, Number(sync.roulette.remainingMs) || 0),
      },
      startedAt: now,
    });
  }
  if (sync.preguntasReveal?.event) {
    revealStateByRoom.set(roomId, {
      event: sync.preguntasReveal.event,
      endsAt: now + Math.max(0, Number(sync.preguntasReveal.remainingMs) || 0),
    });
  }
  if (sync.papaReveal?.event) {
    papaRevealByRoom.set(roomId, {
      event: sync.papaReveal.event,
      endsAt: now + Math.max(0, Number(sync.papaReveal.remainingMs) || 0),
    });
  }
  if (sync.comboReveal?.event) {
    comboRevealByRoom.set(roomId, {
      event: sync.comboReveal.event,
      endsAt: now + Math.max(0, Number(sync.comboReveal.remainingMs) || 0),
    });
  }
  if (sync.respuestasReveal?.event) {
    respuestasRevealByRoom.set(roomId, {
      event: sync.respuestasReveal.event,
      endsAt:
        now + Math.max(0, Number(sync.respuestasReveal.remainingMs) || 0),
    });
  }
  if (sync.impostorReveal?.event) {
    impostorRevealByRoom.set(roomId, {
      event: sync.impostorReveal.event,
      endsAt: now + Math.max(0, Number(sync.impostorReveal.remainingMs) || 0),
    });
  }
}

function broadcastRoomGameSync(roomId: string): void {
  for (const sock of io.sockets.sockets.values()) {
    if (getSocketRoom(sock) === roomId) emitCurrentGameSync(sock, roomId);
  }
}

function runOrScheduleResumeTimer(
  roomId: string,
  remainingMs: number,
  callback: () => void
): void {
  if (remainingMs <= 0) {
    callback();
    return;
  }
  setRoomTimer(roomId, remainingMs, callback);
}

async function fallbackRoomToLobby(
  roomId: string,
  memory: RoomMemory
): Promise<void> {
  memory.room.status = "lobby";
  memory.gameState = null;
  await persistRoomAndGameState(roomId);
  io.to(roomId).emit("game:rematchLobby", {
    room: memory.room,
    players: Array.from(memory.players.values()),
    host_id: memory.room.host_id,
  });
}

/**
 * Resumes an interrupted minigame after a server restart using the persisted
 * resume snapshot (same phase and remaining time). Legacy Preguntas rooms
 * without a snapshot still restart from round 1 with fresh timers.
 */
async function resumeRoomAfterRestart(roomId: string): Promise<void> {
  const memory = getRoom(roomId);
  if (!memory) return;
  ensureBatallonGrantTimer(roomId);
  if (memory.room.status !== "playing" || !memory.gameState) return;
  if (resumedRoomIds.has(roomId)) return;
  resumedRoomIds.add(roomId);

  clearRoomTimer(roomId);
  clearRematchState(roomId);
  clearGameSyncState(roomId);
  const gameState = memory.gameState;
  const rawPayload: any = gameState.payload_json;
  const snapshot: ResumeSnapshot | undefined =
    rawPayload && typeof rawPayload === "object" ? rawPayload.resume : undefined;
  if (rawPayload && typeof rawPayload === "object") {
    delete rawPayload.resume;
  }

  if (gameState.current_minigame === "preguntas" && !snapshot) {
    const validTurnOrder = gameState.turn_order.filter((id) =>
      memory.players.has(id)
    );
    gameState.turn_order =
      validTurnOrder.length > 0
        ? validTurnOrder
        : Array.from(memory.players.keys());
    gameState.current_round = 1;
    gameState.phase = "minigame";
    gameState.timer_ends_at = undefined;
    gameState.payload_json = {};

    io.to(roomId).emit("game:minigameStart", {
      minigame: gameState.current_minigame,
      round: 1,
      turnOrder: gameState.turn_order,
    });
    await startPreguntasGame(roomId);
    return;
  }

  restoreResumeSync(roomId, snapshot?.sync);
  const now = Date.now();
  const remainingMs =
    snapshot && Number.isFinite(Number(snapshot.remainingMs))
      ? Math.max(0, Number(snapshot.remainingMs))
      : fallbackRemainingMs(rawPayload, now) ?? 0;

  if (gameState.current_minigame === "impostor") {
    const ictx = getImpostorContext(roomId);
    if (!ictx) {
      await fallbackRoomToLobby(roomId, memory);
      return;
    }
    const { payload } = ictx;
    if (payload.phase === "ended" || payload.completed) {
      runOrScheduleResumeTimer(roomId, remainingMs, () => {
        void advanceAfterLeaderboard(roomId);
      });
      return;
    }
    if (payload.phase === "reveal") {
      const scheduleNext = () => {
        const current = getImpostorContext(roomId);
        if (!current || current.payload.phase !== "reveal") return;
        const reveal = impostorRevealByRoom.get(roomId);
        const gameOver = reveal
          ? Boolean((reveal.event as any)?.game_over)
          : true;
        if (gameOver) void endImpostor(roomId);
        else advanceImpostorRound(roomId);
      };
      if (remainingMs <= 0) {
        scheduleNext();
        return;
      }
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, scheduleNext);
      return;
    }
    if (
      payload.phase === "answering" ||
      payload.phase === "discussion" ||
      payload.phase === "voting"
    ) {
      const phase = payload.phase;
      if (remainingMs <= 0) {
        if (phase === "answering") finishImpostorAnswering(roomId);
        else if (phase === "discussion") startImpostorVoting(roomId);
        else resolveImpostorVoting(roomId);
        return;
      }
      const deadlineIso = new Date(Date.now() + remainingMs).toISOString();
      payload.timerEndsAt = deadlineIso;
      gameState.timer_ends_at = deadlineIso;
      void persistGameState(roomId);
      broadcastRoomGameSync(roomId);
      const questionId = payload.question?.id;
      setRoomTimer(roomId, remainingMs, () => {
        const current = getImpostorContext(roomId);
        if (!current) return;
        const p = current.payload;
        if (p.phase !== phase || p.timerEndsAt !== deadlineIso) return;
        if (phase === "answering") {
          if (p.question?.id !== questionId) return;
          finishImpostorAnswering(roomId);
        } else if (phase === "discussion") {
          startImpostorVoting(roomId);
        } else {
          resolveImpostorVoting(roomId);
        }
      });
      return;
    }
    broadcastRoomGameSync(roomId);
    return;
  }

  if (gameState.current_minigame === "respuestas_locas") {
    const rctx = getRespuestasContext(roomId);
    if (!rctx) {
      await fallbackRoomToLobby(roomId, memory);
      return;
    }
    const { payload } = rctx;
    if (payload.phase === "ended") {
      runOrScheduleResumeTimer(roomId, remainingMs, () => {
        void advanceAfterLeaderboard(roomId);
      });
      return;
    }
    if (payload.phase === "answering") {
      if (!payload.prompt) {
        startRespuestasRound(roomId, Math.max(1, payload.round || 1));
        return;
      }
      if (remainingMs <= 0) {
        finishRespuestasAnswering(roomId);
        return;
      }
      const deadlineIso = new Date(Date.now() + remainingMs).toISOString();
      payload.timerEndsAt = deadlineIso;
      gameState.timer_ends_at = deadlineIso;
      void persistGameState(roomId);
      broadcastRoomGameSync(roomId);
      const promptId = payload.prompt.id;
      setRoomTimer(roomId, remainingMs, () => {
        const current = getRespuestasContext(roomId);
        if (!current) return;
        const p = current.payload;
        if (
          p.phase !== "answering" ||
          p.prompt?.id !== promptId ||
          p.timerEndsAt !== deadlineIso
        ) {
          return;
        }
        finishRespuestasAnswering(roomId);
      });
      return;
    }
    if (payload.phase === "voting") {
      if (remainingMs <= 0) {
        resolveRespuestasVoting(roomId);
        return;
      }
      const deadlineIso = new Date(Date.now() + remainingMs).toISOString();
      payload.timerEndsAt = deadlineIso;
      gameState.timer_ends_at = deadlineIso;
      void persistGameState(roomId);
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, () => {
        const current = getRespuestasContext(roomId);
        if (!current) return;
        if (
          current.payload.phase !== "voting" ||
          current.payload.timerEndsAt !== deadlineIso
        ) {
          return;
        }
        resolveRespuestasVoting(roomId);
      });
      return;
    }
    if (payload.phase === "reveal") {
      if (remainingMs <= 0) {
        advanceRespuestasRound(roomId);
        return;
      }
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, () => {
        const current = getRespuestasContext(roomId);
        if (!current || current.payload.phase !== "reveal") return;
        advanceRespuestasRound(roomId);
      });
      return;
    }
    return;
  }

  if (gameState.current_minigame === "casino") {
    const cctx = getCasinoContext(roomId);
    if (!cctx) {
      await fallbackRoomToLobby(roomId, memory);
      return;
    }
    const { payload } = cctx;
    if (payload.phase === "ended") {
      runOrScheduleResumeTimer(roomId, remainingMs, () => {
        void advanceAfterLeaderboard(roomId);
      });
      return;
    }
    if (payload.phase === "voting") {
      if (remainingMs <= 0) {
        void resolveCasinoVotingTurn(roomId);
        return;
      }
      const deadlineIso = new Date(Date.now() + remainingMs).toISOString();
      payload.timerEndsAt = deadlineIso;
      cctx.gameState.timer_ends_at = deadlineIso;
      void persistGameState(roomId);
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, () => {
        const current = getCasinoContext(roomId);
        if (!current || current.payload.phase !== "voting") return;
        if (current.payload.timerEndsAt !== deadlineIso) return;
        void resolveCasinoVotingTurn(roomId);
      });
      return;
    }
    if (payload.phase === "choosing" || payload.phase === "decision") {
      broadcastRoomGameSync(roomId);
      return;
    }
    if (payload.phase === "question") {
      if (!payload.currentQuestion) {
        const attempt = startCasinoAttempt(
          payload,
          payload.turnIndex ?? 0,
          getCasinoBank(roomId)
        );
        if (!attempt.ok) {
          await endCasino(roomId);
          return;
        }
        void persistGameState(roomId);
        if (attempt.kind === "question") emitCasinoQuestion(roomId);
        else
          io.to(roomId).emit("game:roundStart", buildCasinoRoundStartEvent(payload));
        return;
      }
      if (remainingMs <= 0) {
        void resolveCasinoAnswer(roomId, { answer: "", timedOut: true });
        return;
      }
      const deadlineIso = new Date(Date.now() + remainingMs).toISOString();
      payload.timerEndsAt = deadlineIso;
      cctx.gameState.timer_ends_at = deadlineIso;
      void persistGameState(roomId);
      broadcastRoomGameSync(roomId);
      const questionId = payload.currentQuestion.id;
      setRoomTimer(roomId, remainingMs, () => {
        const current = getCasinoContext(roomId);
        if (!current) return;
        const p = current.payload;
        if (
          p.phase !== "question" ||
          p.currentQuestion?.id !== questionId ||
          p.timerEndsAt !== deadlineIso
        ) {
          return;
        }
        void resolveCasinoAnswer(roomId, { answer: "", timedOut: true });
      });
      return;
    }
    if (payload.phase === "reveal") {
      if (remainingMs <= 0) {
        void advanceCasinoAttempt(roomId);
        return;
      }
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, () => {
        const current = getCasinoContext(roomId);
        if (!current || current.payload.phase !== "reveal") return;
        void advanceCasinoAttempt(roomId);
      });
      return;
    }
    return;
  }

  if (gameState.current_minigame === "combostreak") {
    const cctx = getComboContext(roomId);
    if (!cctx) {
      await fallbackRoomToLobby(roomId, memory);
      return;
    }
    const { payload } = cctx;
    if (payload.phase === "ended") {
      runOrScheduleResumeTimer(roomId, remainingMs, () => {
        void advanceAfterLeaderboard(roomId);
      });
      return;
    }
    if (payload.phase === "category") {
      if (remainingMs <= 0) {
        askComboQuestion(roomId);
        return;
      }
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, () => {
        const current = getComboContext(roomId);
        if (!current || current.payload.phase !== "category") return;
        askComboQuestion(roomId);
      });
      return;
    }
    if (payload.phase === "question") {
      if (!payload.currentQuestion) {
        askComboQuestion(roomId);
        return;
      }
      if (remainingMs <= 0) {
        void resolveComboAnswer(roomId, { answer: "", timedOut: true });
        return;
      }
      const deadlineIso = new Date(Date.now() + remainingMs).toISOString();
      payload.timerEndsAt = deadlineIso;
      gameState.timer_ends_at = deadlineIso;
      void persistGameState(roomId);
      broadcastRoomGameSync(roomId);
      const questionId = payload.currentQuestion.id;
      setRoomTimer(roomId, remainingMs, () => {
        const current = getComboContext(roomId);
        if (!current) return;
        const p = current.payload;
        if (
          p.phase !== "question" ||
          p.currentQuestion?.id !== questionId ||
          p.timerEndsAt !== deadlineIso
        ) {
          return;
        }
        void resolveComboAnswer(roomId, { answer: "", timedOut: true });
      });
      return;
    }
    if (payload.phase === "reveal") {
      const reveal = comboRevealByRoom.get(roomId);
      const roundOver = reveal
        ? Boolean((reveal.event as any)?.roundOver)
        : Boolean(payload.roundOver);
      const scheduleNext = () => {
        const current = getComboContext(roomId);
        if (!current || current.payload.phase !== "reveal") return;
        if (roundOver) void advanceComboRound(roomId);
        else askComboQuestion(roomId);
      };
      if (remainingMs <= 0) {
        scheduleNext();
        return;
      }
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, scheduleNext);
      return;
    }
    return;
  }

  if (gameState.current_minigame === "papa_caliente") {
    const pctx = getPapaContext(roomId);
    if (!pctx) {
      await fallbackRoomToLobby(roomId, memory);
      return;
    }
    const { payload } = pctx;
    if (payload.phase === "ended") {
      runOrScheduleResumeTimer(roomId, remainingMs, () => {
        void advanceAfterLeaderboard(roomId);
      });
      return;
    }
    if (!payload.phase || payload.phase === "waiting") {
      if (remainingMs <= 0) {
        askPapaQuestion(roomId);
        return;
      }
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, () => {
        const current = getPapaContext(roomId);
        if (!current) return;
        if (current.payload.phase && current.payload.phase !== "waiting") return;
        askPapaQuestion(roomId);
      });
      return;
    }
    if (payload.phase === "question") {
      if (!payload.currentQuestion) {
        askPapaQuestion(roomId);
        return;
      }
      if (remainingMs <= 0) {
        void resolvePapaAnswer(roomId, { answer: "", timedOut: true });
        return;
      }
      const deadlineIso = new Date(Date.now() + remainingMs).toISOString();
      payload.timerEndsAt = deadlineIso;
      gameState.timer_ends_at = deadlineIso;
      void persistGameState(roomId);
      broadcastRoomGameSync(roomId);
      const questionId = payload.currentQuestion.id;
      setRoomTimer(roomId, remainingMs, () => {
        const current = getPapaContext(roomId);
        if (!current) return;
        const p = current.payload;
        if (
          p.phase !== "question" ||
          p.currentQuestion?.id !== questionId ||
          p.timerEndsAt !== deadlineIso
        ) {
          return;
        }
        void resolvePapaAnswer(roomId, { answer: "", timedOut: true });
      });
      return;
    }
    if (payload.phase === "reveal") {
      const reveal = papaRevealByRoom.get(roomId);
      const roundOver = reveal
        ? Boolean((reveal.event as any)?.roundOver)
        : Boolean(payload.roundOver);
      const scheduleNext = () => {
        const current = getPapaContext(roomId);
        if (!current || current.payload.phase !== "reveal") return;
        if (roundOver) void finishPapaRound(roomId);
        else askPapaQuestion(roomId);
      };
      if (remainingMs <= 0) {
        scheduleNext();
        return;
      }
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, scheduleNext);
      return;
    }
    return;
  }

  if (gameState.current_minigame === "preguntas") {
    const pctx = getPreguntasContext(roomId);
    if (!pctx) {
      await fallbackRoomToLobby(roomId, memory);
      return;
    }
    const { payload } = pctx;
    if (payload.phase === "ended" || payload.completed) {
      runOrScheduleResumeTimer(roomId, remainingMs, () => {
        void advanceAfterLeaderboard(roomId);
      });
      return;
    }
    if (payload.phase === "question") {
      if (!payload.currentQuestion) {
        void endPreguntas(roomId);
        return;
      }
      if (remainingMs <= 0) {
        void resolveTurn(roomId, { answer: "", timedOut: true });
        return;
      }
      const deadlineIso = new Date(Date.now() + remainingMs).toISOString();
      payload.timerEndsAt = deadlineIso;
      gameState.timer_ends_at = deadlineIso;
      void persistGameState(roomId);
      broadcastRoomGameSync(roomId);
      const questionId = payload.currentQuestion.id;
      setRoomTimer(roomId, remainingMs, () => {
        const current = getPreguntasContext(roomId);
        if (!current) return;
        const p = current.payload;
        if (
          p.phase !== "question" ||
          p.currentQuestion?.id !== questionId ||
          p.timerEndsAt !== deadlineIso
        ) {
          return;
        }
        void resolveTurn(roomId, { answer: "", timedOut: true });
      });
      return;
    }
    if (payload.phase === "roulette") {
      const roulette = rouletteStateByRoom.get(roomId);
      if (!roulette) {
        runOrScheduleResumeTimer(roomId, remainingMs, () => {
          startRoulette(roomId);
        });
        return;
      }
      const stage = roulette.event.stage;
      const selectedTematica = payload.selectedTematica ?? "";
      const selectedSubtematica = payload.selectedSubtematica ?? "";
      const scheduleNext = () => {
        if (stage === "tematica") {
          continueRouletteAfterTematica(
            roomId,
            selectedTematica,
            selectedSubtematica
          );
        } else {
          emitQuestion(roomId);
        }
      };
      if (remainingMs <= 0) {
        scheduleNext();
        return;
      }
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, () => {
        const current = getPreguntasContext(roomId);
        if (!current || current.payload.phase !== "roulette") return;
        scheduleNext();
      });
      return;
    }
    if (payload.phase === "reveal") {
      if (remainingMs <= 0) {
        advanceTurn(roomId);
        return;
      }
      broadcastRoomGameSync(roomId);
      setRoomTimer(roomId, remainingMs, () => {
        const current = getPreguntasContext(roomId);
        if (!current || current.payload.phase !== "reveal") return;
        advanceTurn(roomId);
      });
      return;
    }
    return;
  }

  if (gameState.current_minigame === "muerte_subita") {
    const tctx = getTiebreakContext(roomId);
    if (!tctx) {
      await fallbackRoomToLobby(roomId, memory);
      return;
    }
    const { payload } = tctx;
    if (payload.phase === "ended") {
      runOrScheduleResumeTimer(roomId, remainingMs, () => {
        void endGameWithLeaderboard(roomId, payload.winner);
      });
      return;
    }
    if (payload.phase === "question" && payload.currentQuestion) {
      const resumeMs = Number.isFinite(remainingMs)
        ? remainingMs
        : tiebreakTimeMs(payload.round);
      if (resumeMs <= 0) {
        resolveTiebreakTimeout(roomId);
        return;
      }
      const deadlineIso = new Date(Date.now() + resumeMs).toISOString();
      payload.timerEndsAt = deadlineIso;
      gameState.timer_ends_at = deadlineIso;
      void persistGameState(roomId);
      broadcastRoomGameSync(roomId);
      const questionId = payload.currentQuestion.id;
      setRoomTimer(roomId, resumeMs, () => {
        const current = getTiebreakContext(roomId);
        if (!current) return;
        const p = current.payload;
        if (
          p.phase !== "question" ||
          p.currentQuestion?.id !== questionId ||
          p.timerEndsAt !== deadlineIso
        ) {
          return;
        }
        resolveTiebreakTimeout(roomId);
      });
      return;
    }
    broadcastRoomGameSync(roomId);
    return;
  }

  await fallbackRoomToLobby(roomId, memory);
}

function deriveReconnectPhase(
  memory: RoomMemory
):
  | "lobby"
  | "countdown"
  | "minigame"
  | "leaderboard"
  | "tiebreak"
  | "ended" {
  if (memory.room.status === "lobby") return "lobby";
  if (memory.room.status === "countdown") return "countdown";
  if (memory.room.status === "finished") return "ended";
  if (memory.room.status === "playing") {
    if (memory.gameState?.current_minigame === "muerte_subita") {
      return "tiebreak";
    }
    const payload: any = memory.gameState?.payload_json;
    if (
      memory.gameState &&
      payload?.phase === "ended" &&
      (memory.gameState.current_minigame === "papa_caliente" ||
        payload?.completed)
    ) {
      return "leaderboard";
    }
    return "minigame";
  }
  return "lobby";
}

/**
 * Re-sends the current in-flight Preguntas event to a single reconnected
 * socket so late/mobile clients do not wait for the next round to sync.
 */
function emitCurrentGameSync(socket: Socket, roomId: string): void {
  if (!socket.connected) return;

  const memory = getRoom(roomId);

  if (memory?.gameState?.current_minigame === "impostor") {
    const ictx = getImpostorContext(roomId);
    if (!ictx) return;
    const { payload } = ictx;
    if (payload.phase === "ended") return;
    const sid = (socket.data as any)?.sessionId as string | undefined;
    const aliveIds = getImpostorAliveIds(ictx.memory, payload);
    const aliveSet = new Set(aliveIds);

    socket.emit("game:roundStart", {
      minigame: "impostor",
      round: payload.round,
      alive_ids: aliveIds,
    });

    if (payload.phase === "answering" && payload.question) {
      if (!sid || !aliveSet.has(sid)) return;
      const now = Date.now();
      const endsAt = payload.timerEndsAt
        ? Date.parse(payload.timerEndsAt)
        : (payload.questionStartedAt ?? now) + IMPOSTOR_ANSWER_MS;
      const remainingMs = Math.max(0, endsAt - now);
      if (remainingMs > 0) {
        const submitted = countImpostorSubmitted(payload, aliveIds);
        socket.emit(
          "game:question",
          buildImpostorQuestionEvent(
            payload,
            sid,
            remainingMs,
            submitted,
            aliveIds.length
          )
        );
      }
      return;
    }

    if (payload.phase === "discussion") {
      emitImpostorDiscussionStart(roomId, socket);
      return;
    }

    if (payload.phase === "voting") {
      emitImpostorVoteStart(roomId, socket);
      return;
    }

    if (payload.phase === "reveal") {
      const reveal = impostorRevealByRoom.get(roomId);
      if (reveal && Date.now() <= reveal.endsAt + 500) {
        socket.emit("game:reveal", reveal.event);
      }
    }
    return;
  }

  if (memory?.gameState?.current_minigame === "respuestas_locas") {
    const rctx = getRespuestasContext(roomId);
    if (!rctx) return;
    const { payload } = rctx;
    const sid = (socket.data as any)?.sessionId as string | undefined;

    if (payload.phase === "answering" && payload.prompt) {
      const now = Date.now();
      const endsAt = payload.timerEndsAt
        ? Date.parse(payload.timerEndsAt)
        : (payload.questionStartedAt ?? now) + RESPUESTAS_ANSWER_MS;
      const remainingMs = Math.max(0, endsAt - now);
      if (remainingMs <= 0) return;
      const playerIds = Array.from(rctx.memory.players.keys());
      const submitted = playerIds.filter((id) =>
        hasAnswered(payload, id)
      ).length;
      socket.emit("game:roundStart", {
        minigame: "respuestas_locas",
        round: payload.round,
        totalRounds: payload.totalRounds,
      });
      socket.emit("game:question", {
        ...buildRespuestasQuestionEvent(payload, remainingMs),
        total_players: playerIds.length,
        submitted_count: submitted,
        has_answered: Boolean(sid && hasAnswered(payload, sid)),
      });
      return;
    }

    if (payload.phase === "voting") {
      emitRespuestasVoteStart(roomId, socket);
      return;
    }

    if (payload.phase === "reveal") {
      const reveal = respuestasRevealByRoom.get(roomId);
      if (reveal && Date.now() <= reveal.endsAt + 500) {
        socket.emit("game:reveal", reveal.event);
      }
    }
    return;
  }

  if (memory?.gameState?.current_minigame === "casino") {
    const cctx = getCasinoContext(roomId);
    if (!cctx) return;
    const { payload } = cctx;
    if (payload.phase === "ended") return;

    socket.emit("game:roundStart", buildCasinoRoundStartEvent(payload));

    if (payload.phase === "question" && payload.currentQuestion) {
      const now = Date.now();
      const endsAt = payload.timerEndsAt
        ? Date.parse(payload.timerEndsAt)
        : (payload.questionStartedAt ?? now) +
          (payload.timerMs ?? getCasinoQuestionTimerMs(payload));
      const remainingMs = Math.max(0, endsAt - now);
      if (remainingMs > 0) {
        socket.emit(
          "game:question",
          buildCasinoQuestionEvent(payload, remainingMs)
        );
      }
    } else if (payload.phase === "decision" && payload.lastReveal) {
      socket.emit("game:reveal", buildCasinoRevealEvent(payload.lastReveal));
    } else if (payload.phase === "reveal" && payload.lastReveal) {
      const endsAt = payload.revealEndsAt
        ? Date.parse(payload.revealEndsAt)
        : Date.now();
      if (Date.now() <= endsAt + 500) {
        socket.emit("game:reveal", buildCasinoRevealEvent(payload.lastReveal));
      }
    }
    return;
  }

  if (memory?.gameState?.current_minigame === "combostreak") {
    const cctx = getComboContext(roomId);
    if (!cctx) return;
    const { payload } = cctx;
    if (payload.phase === "ended") return;

    socket.emit("game:roundStart", buildComboRoundStartEvent(payload));

    if (payload.phase === "question" && payload.currentQuestion) {
      const tier = getComboTier(payload.streak ?? 0);
      const now = Date.now();
      const endsAt = payload.timerEndsAt
        ? Date.parse(payload.timerEndsAt)
        : (payload.questionStartedAt ?? now) + tier.timeMs;
      const remainingMs = Math.max(0, endsAt - now);
      if (remainingMs > 0) {
        socket.emit(
          "game:question",
          buildComboQuestionEvent(payload.currentQuestion, payload, remainingMs)
        );
        if (isBatallonRoom(cctx.memory)) {
          const sid = (socket.data as any)?.sessionId as string | undefined;
          if (sid && sid === payload.activePlayerId) {
            syncPowerUpInventoryToSession(
              roomId,
              sid,
              (payload as any).powerUpUsedBy === sid
            );
            const filtered = (payload as any).filteredOptions as
              | string[]
              | undefined;
            if (filtered && filtered.length > 0) {
              socket.emit("game:powerupOptions", { opciones: filtered });
            }
          }
        }
      }
    } else if (payload.phase === "reveal") {
      const reveal = comboRevealByRoom.get(roomId);
      if (reveal && Date.now() <= reveal.endsAt + 500) {
        socket.emit("game:reveal", reveal.event);
      }
    }
    return;
  }

  if (memory?.gameState?.current_minigame === "papa_caliente") {
    const pctx = getPapaContext(roomId);
    if (!pctx) return;
    const { payload } = pctx;
    const holderId = getPapaHolderId(payload);

    socket.emit(
      "game:roundStart",
      buildPapaRoundStartEvent(memory, payload)
    );

    if (payload.phase === "question") {
      const question = payload.currentQuestion;
      if (!question || !holderId) return;
      const now = Date.now();
      const endsAt = payload.timerEndsAt
        ? Date.parse(payload.timerEndsAt)
        : (payload.questionStartedAt ?? now) + PAPA_QUESTION_MS;
      const remainingMs = Math.max(0, endsAt - now);
      if (remainingMs <= 0) return;
      socket.emit(
        "game:question",
        buildPapaQuestionEvent(question, holderId, payload.round, remainingMs)
      );
      if (isBatallonRoom(memory)) {
        const sid = (socket.data as any)?.sessionId as string | undefined;
        if (sid && sid === holderId) {
          syncPowerUpInventoryToSession(
            roomId,
            sid,
            (payload as any).powerUpUsedBy === sid
          );
          const filtered = (payload as any).filteredOptions as
            | string[]
            | undefined;
          if (filtered && filtered.length > 0) {
            socket.emit("game:powerupOptions", { opciones: filtered });
          }
        }
      }
    } else if (payload.phase === "reveal") {
      const reveal = papaRevealByRoom.get(roomId);
      if (reveal && Date.now() <= reveal.endsAt + 500) {
        socket.emit("game:reveal", reveal.event);
      }
    }
    return;
  }

  if (memory?.gameState?.current_minigame === "muerte_subita") {
    const tctx = getTiebreakContext(roomId);
    if (!tctx) return;
    const { payload } = tctx;
    const sid = (socket.data as any)?.sessionId as string | undefined;
    const remaining = getTiebreakRemaining(payload);
    if (payload.phase === "ended") {
      socket.emit("game:tiebreak", {
        stage: "winner",
        winner: payload.winner ?? null,
      });
      return;
    }
    // Eliminado o no participante: sólo ve el estado, no la pregunta.
    if (!sid || !remaining.includes(sid)) {
      socket.emit("game:tiebreak", {
        stage: "start",
        tied_players: payload.tiedPlayers,
        eliminated: payload.eliminated,
        remaining,
        spectator: true,
      });
      return;
    }
    if (payload.currentQuestion) {
      const question = payload.currentQuestion;
      const now = Date.now();
      const endsAt = payload.timerEndsAt
        ? Date.parse(payload.timerEndsAt)
        : (payload.questionStartedAt ?? now) + tiebreakTimeMs(payload.round);
      const remainingMs = Math.max(0, endsAt - now);
      if (remainingMs > 0) {
        socket.emit("game:tiebreak", {
          stage: "question",
          round: payload.round + 1,
          id: question.id,
          tematica: question.tematica,
          subtematica: question.subtematica,
          tipo: question.tipo,
          enunciado: question.enunciado,
          opciones: shuffleQuestionOptions(question),
          media_url: question.media_url,
          media_type: question.media_type,
          timer_ms: remainingMs,
          players: remaining,
          tied_players: payload.tiedPlayers,
          eliminated: payload.eliminated,
        });
      }
    }
    return;
  }

  const ctx = getPreguntasContext(roomId);
  if (!ctx) return;
  const { payload } = ctx;

  if (payload.phase === "question") {
    const question = payload.currentQuestion;
    const activePlayerId = getActivePlayerId(ctx);
    if (!question || !activePlayerId) return;
    const now = Date.now();
    const endsAt = payload.timerEndsAt
      ? Date.parse(payload.timerEndsAt)
      : (payload.questionStartedAt ?? now) + QUESTION_MS;
    const remainingMs = Math.max(0, endsAt - now);
    if (remainingMs <= 0) return;
    socket.emit("game:question", {
      id: question.id,
      tematica: question.tematica,
      subtematica: question.subtematica,
      tipo: question.tipo,
      enunciado: question.enunciado,
      opciones: shuffleQuestionOptions(question),
      media_url: question.media_url,
      media_type: question.media_type,
      timer_ms: remainingMs,
      turn: activePlayerId,
      round: payload.repetition,
    });
    // Batallón: re-sincronizar inventario (y opciones filtradas si las hubo)
    // solo al jugador activo de esta pregunta.
    if (isBatallonContext(ctx)) {
      const sid = (socket.data as any)?.sessionId as string | undefined;
      if (sid === activePlayerId) {
        syncPowerUpInventoryToSession(
          roomId,
          activePlayerId,
          payload.powerUpUsedBy === activePlayerId
        );
        if (payload.filteredOptions && payload.filteredOptions.length > 0) {
          socket.emit("game:powerupOptions", {
            opciones: payload.filteredOptions,
          });
        }
      }
    }
    return;
  }

  if (payload.phase === "roulette") {
    const roulette = rouletteStateByRoom.get(roomId);
    if (!roulette) return;
    const elapsed = Date.now() - roulette.startedAt;
    const remainingMs = Math.max(0, roulette.event.duration_ms - elapsed);
    socket.emit("game:roulette", {
      ...roulette.event,
      duration_ms: remainingMs,
    });
    return;
  }

  if (payload.phase === "reveal") {
    const reveal = revealStateByRoom.get(roomId);
    if (!reveal) return;
    if (Date.now() > reveal.endsAt + 500) return;
    socket.emit("game:reveal", reveal.event);
  }
}

function summarizeGameStateForClient(gameState: GameState | null) {
  if (!gameState) return null;
  return {
    room_id: gameState.room_id,
    current_minigame: gameState.current_minigame,
    current_round: gameState.current_round,
    phase: gameState.phase,
    turn_order: gameState.turn_order,
  };
}

function getActiveTurnId(memory: RoomMemory): string | null {
  const gameState = memory.gameState;
  if (!gameState) return null;
  const payload: any = gameState.payload_json;
  if (
    gameState.current_minigame === "respuestas_locas" ||
    gameState.current_minigame === "impostor"
  ) {
    return null;
  }
  if (
    (gameState.current_minigame === "combostreak" ||
      gameState.current_minigame === "casino") &&
    typeof payload?.activePlayerId === "string"
  ) {
    return payload.activePlayerId;
  }
  if (
    payload &&
    typeof payload.currentPlayerIndex === "number" &&
    Array.isArray(gameState.turn_order)
  ) {
    return (
      gameState.turn_order[payload.currentPlayerIndex] ??
      gameState.turn_order[0] ??
      null
    );
  }
  return gameState.turn_order[0] ?? null;
}

/* ------------------------------------------------------------------ */
/*  Lobby: room:create                                                */
/* ------------------------------------------------------------------ */

io.on("connection", (socket) => {
  console.log("Cliente conectado:", socket.id);

  const clientBuildId = normalizeBuildId(
    (socket.handshake.auth as any)?.buildId
  );
  if (!isBuildCompatible(clientBuildId)) {
    // Warn without dropping the connection; the client shows a blocking
    // reload overlay, and old bundles simply ignore the unknown event.
    socket.emit("server:versionMismatch", {
      message: "Hay una nueva versión del juego",
      server_build: SERVER_BUILD_ID,
      client_build: clientBuildId || null,
    });
  }

  socket.on("room:create", async (data, callback) => {
    try {
      const parsed = RoomConfigSchema.safeParse(data.config);
      if (!parsed.success) {
        callback({ error: "Configuración inválida" });
        return;
      }

      const { room, session, player } = await createRoom(
        data.nickname,
        data.avatar_id,
        data.is_private,
        parsed.data,
        socket.id
      );

      if (getSocketRoom(socket)) handlePlayerExit(socket);
      setSocketRoom(socket, room.id);
      (socket.data as any).sessionId = session.id;

      callback({
        ok: true,
        code: room.code,
        sessionId: session.id,
        room,
        player,
        players: [player],
      });

      // El creador ya recibió la sala completa en el ack; no re-emitimos
      // room:playerJoined para no duplicar al anfitrión en su propia lista.
    } catch (err: any) {
      callback({ error: err.message || "Error creando sala" });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Lobby: room:join                                                  */
  /* ------------------------------------------------------------------ */

  socket.on("room:join", async (data, callback) => {
    try {
      const { room, session, player, players } = await joinRoom(
        data.code,
        data.nickname,
        data.avatar_id,
        socket.id
      );

      if (getSocketRoom(socket)) handlePlayerExit(socket);
      setSocketRoom(socket, room.id);
      (socket.data as any).sessionId = session.id;

      callback({
        ok: true,
        sessionId: session.id,
        room,
        player,
        players,
      });

      // Notificar a los demás
      socket.to(room.id).emit("room:playerJoined", { player });
    } catch (err: any) {
      callback({ error: err.message || "Error uniéndose a sala" });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Lobby: room:leave                                                 */
  /* ------------------------------------------------------------------ */

  socket.on("room:leave", async (data, callback) => {
    // El cliente emite room:leave sin ack en pagehide/beforeunload: nunca
    // asumir que callback existe (eso tiraba TypeError y mataba el server).
    const cb =
      typeof callback === "function" ? callback : (_res: any) => {};
    try {
      handlePlayerExit(socket);
      // Leave ack waits briefly for the queued delete so a quick restart
      // cannot resurrect a player that explicitly left.
      await flushPersistence(1500);
      cb({ ok: true });
    } catch (err: any) {
      cb({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Lobby: room:updateConfig                                          */
  /* ------------------------------------------------------------------ */

  socket.on("room:updateConfig", async (data, callback) => {
    try {
      const roomId = getSocketRoom(socket);
      if (!roomId) {
        callback({ error: "No estás en una sala" });
        return;
      }
      // Solo el anfitrión puede cambiar la configuración.
      const sessionId = (socket.data as any).sessionId as string | undefined;
      const memory = getRoom(roomId);
      if (!memory || !sessionId || memory.room.host_id !== sessionId) {
        callback({ error: "Solo el anfitrión puede cambiar la configuración" });
        return;
      }

      const parsed = RoomConfigSchema.safeParse(data.config);
      if (!parsed.success) {
        callback({ error: "Configuración inválida" });
        return;
      }

      // updateRoomConfig devuelve false si la sala ya no está en lobby:
      // en ese caso no se aplicó el cambio y no debe re-emitirse la config.
      const applied = await updateRoomConfig(roomId, parsed.data);
      if (!applied) {
        callback({
          error: "La configuración solo se puede cambiar en el lobby",
        });
        return;
      }

      io.to(roomId).emit("room:configUpdated", { config: parsed.data });

      callback({ ok: true });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Lobby: room:start                                                 */
  /* ------------------------------------------------------------------ */

  socket.on("room:start", async (data, callback) => {
    try {
      const roomId = getSocketRoom(socket);
      if (!roomId) {
        callback({ error: "No estás en una sala" });
        return;
      }
      // Solo el anfitrión puede iniciar la partida.
      const sessionId = (socket.data as any).sessionId as string | undefined;
      const startMemory = getRoom(roomId);
      if (
        !startMemory ||
        !sessionId ||
        startMemory.room.host_id !== sessionId
      ) {
        callback({ error: "Solo el anfitrión puede iniciar la partida" });
        return;
      }

      const started = await startCountdown(roomId);
      if (!started) {
        callback({ error: "No se puede iniciar (menos de 3 jugadores)" });
        return;
      }

      // Countdown 3..0: el 0 se muestra y recién después arranca el minijuego.
      clearCountdown(roomId);
      let seconds = 3;
      const state: CountdownState = {
        interval: setInterval(() => {
          if (serverClosing) {
            clearCountdown(roomId);
            return;
          }
          io.to(roomId).emit("countdown", { seconds });
          if (seconds === 0) {
            clearInterval(state.interval);
            state.timeout = setTimeout(async () => {
              if (countdownStates.get(roomId) === state) {
                countdownStates.delete(roomId);
              }
              if (serverClosing) return;
              const gameState = await startGame(roomId);
              if (gameState) {
                io.to(roomId).emit("game:minigameStart", {
                  minigame: gameState.current_minigame,
                  round: gameState.current_round,
                  turnOrder: gameState.turn_order,
                });
                await startMinigameFlow(roomId);
              }
            }, 800);
            return;
          }
          seconds--;
        }, 1000),
        timeout: null,
      };
      countdownStates.set(roomId, state);

      callback({ ok: true });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Revancha al terminar la partida                                   */
  /* ------------------------------------------------------------------ */

  socket.on("game:rematch", async (data, callback) => {
    try {
      const roomId = getSocketRoom(socket);
      const sessionId = (socket.data as any).sessionId as string | undefined;
      if (!roomId || !sessionId) {
        callback({ error: "No estás en una sala" });
        return;
      }

      const memory = getRoom(roomId);
      if (!memory) {
        callback({ error: "La sala ya no existe" });
        return;
      }
      if (memory.room.status !== "finished") {
        callback({ error: "La partida todavía no terminó" });
        return;
      }
      if (!memory.players.has(sessionId)) {
        callback({ error: "No estás en la sala" });
        return;
      }

      let state = rematchStates.get(roomId);
      if (!state) {
        const endsAt = Date.now() + REMATCH_WINDOW_MS;
        const newState: RematchState = {
          ready: new Set(),
          endsAt,
          timer: setTimeout(() => {
            void resolveRematchVote(roomId);
          }, REMATCH_WINDOW_MS),
        };
        state = newState;
        rematchStates.set(roomId, state);
      }

      state.ready.add(sessionId);
      broadcastRematchUpdate(roomId, memory.players.size, state);
      callback({ ok: true });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Debug local: game:debugGrantPowerUp (SOLO loopback)               */
  /* ------------------------------------------------------------------ */

  socket.on("game:debugGrantPowerUp", async (data, callback) => {
    try {
      const addr = String(socket.handshake.address || "");
      const isLoopback =
        addr === "::1" ||
        addr === "127.0.0.1" ||
        addr === "::ffff:127.0.0.1";
      if (!isLoopback) {
        callback({ error: "Debug solo disponible en localhost" });
        return;
      }
      const roomId = getSocketRoom(socket);
      if (!roomId) {
        callback({ error: "No estás en una sala" });
        return;
      }
      const playerId = (socket.data as any).sessionId as string | undefined;
      if (!playerId) {
        callback({ error: "No estás en la partida" });
        return;
      }
      const parsed = PowerUpTypeSchema.safeParse(data?.powerUpType);
      if (!parsed.success) {
        callback({ error: "Power-up inválido" });
        return;
      }
      const memory = getRoom(roomId);
      if (!memory || !isBatallonRoom(memory)) {
        callback({ error: "El modo Batallón no está activo en esta sala" });
        return;
      }
      const powerUpType = parsed.data;
      const inv = ensureBatallonInventory(memory, playerId);
      inv[powerUpType] += POWERUP_COST;
      mirrorBatallonInventory(roomId);
      void persistGameState(roomId);
      io.to(roomId).emit("game:powerupAwarded", {
        session_id: playerId,
        powerUpType,
        rarity: POWERUP_CATALOG[powerUpType].rarity,
      });
      const payload: any = memory.gameState?.payload_json;
      syncPowerUpInventoryToSession(
        roomId,
        playerId,
        payload?.powerUpUsedBy === playerId
      );
      callback({ ok: true, powerUpType });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Batallón: game:usePowerUp                                         */
  /* ------------------------------------------------------------------ */

  socket.on("game:usePowerUp", async (data, callback) => {
    try {
      const roomId = getSocketRoom(socket);
      if (!roomId) {
        callback({ error: "No estás en una sala" });
        return;
      }
      const playerId = (socket.data as any).sessionId as string | undefined;
      if (!playerId || isSessionOffline(roomId, playerId)) {
        callback({ error: "No estás en la partida" });
        return;
      }
      const parsed = PowerUpTypeSchema.safeParse(data?.powerUpType);
      if (!parsed.success) {
        callback({ error: "Power-up inválido" });
        return;
      }
      const powerUpType = parsed.data;

      const memory = getRoom(roomId);
      if (!memory || !memory.gameState) {
        callback({ error: "No hay partida activa" });
        return;
      }
      if (!isBatallonRoom(memory)) {
        callback({ error: "Los power-ups solo se usan en modo Batallón" });
        return;
      }
      const minigame = memory.gameState.current_minigame;
      if (
        minigame !== "preguntas" &&
        minigame !== "papa_caliente" &&
        minigame !== "combostreak"
      ) {
        callback({
          error:
            "Estos power-ups se usan en Preguntas, Papa caliente o ComboStreak",
        });
        return;
      }
      let payload: any = null;
      let activePlayerId: string | null | undefined;
      if (minigame === "preguntas") {
        const ctx = getPreguntasContext(roomId);
        if (!ctx) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        payload = ctx.payload;
        activePlayerId = getActivePlayerId(ctx);
      } else if (minigame === "papa_caliente") {
        const pctx = getPapaContext(roomId);
        if (!pctx) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        payload = pctx.payload;
        activePlayerId = getPapaHolderId(payload);
      } else {
        const cctx = getComboContext(roomId);
        if (!cctx) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        payload = cctx.payload;
        activePlayerId = payload.activePlayerId;
      }
      if (!payload || payload.phase !== "question" || !payload.currentQuestion) {
        callback({ error: "No hay pregunta activa" });
        return;
      }
      if (!activePlayerId || playerId !== activePlayerId) {
        callback({ error: "No es tu turno" });
        return;
      }
      if (payload.powerUpUsedBy === playerId) {
        callback({ error: "Ya usaste un power-up en esta ronda" });
        return;
      }
      const inv = ensureBatallonInventory(memory, playerId);
      if ((inv[powerUpType] ?? 0) < POWERUP_COST) {
        callback({
          error: `Este power-up cuesta ${POWERUP_COST} y tenés ${inv[powerUpType] ?? 0}`,
        });
        return;
      }

      const question = payload.currentQuestion;
      let effect: any = {};
      let swordTarget: string | null = null;
      let swordPoints = 0;

      // Validaciones con efecto sobre terceros antes de consumir.
      if (powerUpType === "sword") {
        const others = Array.from(memory.players.keys()).filter(
          (id) => id !== playerId
        );
        swordTarget = pickSwordTarget(playerId, others);
        if (!swordTarget) {
          callback({ error: "No hay objetivos para la espada" });
          return;
        }
        swordPoints = swordDamage();
      }

      // Aplicar el efecto del lado del servidor.
      if (powerUpType === "plusFive") {
        payload.plusFiveActive = true;
        effect = { plusFiveActive: true };
      } else if (powerUpType === "discard" || powerUpType === "fiftyFifty") {
        const removeWrong = powerUpType === "discard" ? 1 : 2;
        payload.filteredOptions = filterQuestionOptions(
          question.opciones,
          question.correcta,
          removeWrong
        );
        effect = { opciones: payload.filteredOptions };
        emitToSession(roomId, playerId, "game:powerupOptions", {
          opciones: payload.filteredOptions,
        });
      } else if (powerUpType === "shield") {
        payload.shieldActive = true;
        payload.shieldUsed = false;
        effect = { shieldActive: true };
      } else if (powerUpType === "sword") {
        effect = { target_id: swordTarget, pointsRemoved: swordPoints };
      } else if (powerUpType === "revealAnswer") {
        effect = { correcta: question.correcta };
      }

      // Consumir: cuesta POWERUP_COST (2) y se marca "usado en esta ronda".
      inv[powerUpType] -= POWERUP_COST;
      payload.powerUpUsedBy = playerId;
      mirrorBatallonInventory(roomId);
      void persistGameState(roomId);

      io.to(roomId).emit("game:powerupUsed", {
        session_id: playerId,
        powerUpType,
        effect,
      });
      syncPowerUpInventoryToSession(roomId, playerId, true);

      if (powerUpType === "sword" && swordTarget) {
        void saveScore(roomId, swordTarget, minigame, -swordPoints);
        io.to(roomId).emit("game:powerupSword", {
          target_id: swordTarget,
          pointsRemoved: swordPoints,
        });
      }

      if (powerUpType === "revealAnswer") {
        let result: any = null;
        if (minigame === "preguntas") {
          result = await resolveTurn(roomId, {
            playerId,
            answer: question.correcta,
            timedOut: false,
          });
        } else if (minigame === "papa_caliente") {
          result = await resolvePapaAnswer(roomId, {
            playerId,
            answer: question.correcta,
            timedOut: false,
          });
        } else {
          result = await resolveComboAnswer(roomId, {
            playerId,
            answer: question.correcta,
            timedOut: false,
          });
        }
        callback({
          ok: true,
          correct: result?.correct ?? true,
          points: result?.points ?? 0,
          bonus: result?.bonus ?? 0,
          effect,
        });
        return;
      }

      callback({ ok: true, effect });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Casino: acciones de turno (sub-juego, celda, tier, decisión)      */
  /* ------------------------------------------------------------------ */

  socket.on("game:casinoAction", async (data, callback) => {
    try {
      const roomId = getSocketRoom(socket);
      if (!roomId) {
        callback({ error: "No estás en una sala" });
        return;
      }
      const playerId = (socket.data as any).sessionId as string | undefined;
      if (!playerId || isSessionOffline(roomId, playerId)) {
        callback({ error: "No estás en la partida" });
        return;
      }
      const memory = getRoom(roomId);
      if (!memory || !memory.gameState) {
        callback({ error: "No hay partida activa" });
        return;
      }
      if (memory.gameState.current_minigame !== "casino") {
        callback({ error: "No hay partida de Casino activa" });
        return;
      }
      const ctx = getCasinoContext(roomId);
      if (!ctx) {
        callback({ error: "No hay partida de Casino activa" });
        return;
      }
      const { memory: casinoMemory, payload } = ctx;
      if (payload.phase === "ended") {
        callback({ error: "El Casino ya terminó" });
        return;
      }

      const action = typeof data?.action === "string" ? data.action : "";
      const bank = getCasinoBank(roomId);

      if (action === "vote_subgame") {
        if (payload.phase !== "voting") {
          callback({ error: "No es momento de votar" });
          return;
        }
        const voterIds = Array.from(casinoMemory.players.keys());
        const outcome = submitCasinoVote(
          payload,
          playerId,
          typeof data?.subgame === "string" ? data.subgame : "",
          voterIds
        );
        if (!outcome.ok) {
          callback({ error: outcome.error });
          return;
        }
        void persistGameState(roomId);
        if (outcome.allVoted) {
          await resolveCasinoVotingTurn(roomId);
        } else {
          io.to(roomId).emit(
            "game:roundStart",
            buildCasinoRoundStartEvent(payload)
          );
        }
        callback({ ok: true, allVoted: outcome.allVoted });
        return;
      }

      if (!payload.activePlayerId || payload.activePlayerId !== playerId) {
        callback({ error: "No es tu turno" });
        return;
      }

      if (action === "choose_ruleta_cell") {
        const outcome = chooseCasinoRuletaCell(
          payload,
          typeof data?.cellId === "string" ? data.cellId : "",
          bank
        );
        if (!outcome.ok) {
          callback({ error: outcome.error });
          return;
        }
        void persistGameState(roomId);
        emitCasinoQuestion(roomId);
        callback({ ok: true, kind: outcome.kind });
        return;
      }

      if (action === "choose_reloj_tier") {
        const outcome = chooseCasinoRelojTier(
          payload,
          Number(data?.tier),
          bank
        );
        if (!outcome.ok) {
          callback({ error: outcome.error });
          return;
        }
        void persistGameState(roomId);
        emitCasinoQuestion(roomId);
        callback({ ok: true, kind: outcome.kind });
        return;
      }

      if (action === "decide") {
        const decision =
          typeof data?.decision === "string" ? data.decision : "";
        const outcome = await applyCasinoDecision(roomId, decision);
        if (!outcome.ok) {
          callback({ error: outcome.error });
          return;
        }
        callback({ ok: true });
        return;
      }

      callback({ error: "Acción inválida" });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Partida: game:answer                                              */
  /* ------------------------------------------------------------------ */

  socket.on("game:answer", async (data, callback) => {
    try {
      const roomId = getSocketRoom(socket);
      if (!roomId) {
        callback({ error: "No estás en una sala" });
        return;
      }
      const boundSessionId = (socket.data as any).sessionId as
        | string
        | undefined;
      if (!boundSessionId || isSessionOffline(roomId, boundSessionId)) {
        callback({ error: "No estás en la partida" });
        return;
      }

      const memory = getRoom(roomId);
      if (!memory || !memory.gameState) {
        callback({ error: "No hay partida activa" });
        return;
      }

      if (memory.gameState.current_minigame === "impostor") {
        const ictx = getImpostorContext(roomId);
        if (!ictx) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        const { payload } = ictx;
        const playerId = (socket.data as any).sessionId ?? socket.id;
        if (!ictx.memory.players.has(playerId)) {
          callback({ error: "No estás en la partida" });
          return;
        }
        if (payload.phase !== "answering" || !payload.question) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        const result = submitImpostorAnswer(
          payload,
          playerId,
          typeof data?.answer === "string" ? data.answer : ""
        );
        if (!result.ok) {
          callback({ error: result.error });
          return;
        }
        void persistGameState(roomId);
        const aliveIds = getImpostorAliveIds(ictx.memory, payload);
        const submitted = countImpostorSubmitted(payload, aliveIds);
        io.to(roomId).emit("game:answerUpdate", {
          submitted,
          total: aliveIds.length,
        });
        const allAnswered = aliveIds.every((id) =>
          hasAnsweredImpostor(payload, id)
        );
        callback({ ok: true });
        if (allAnswered) {
          finishImpostorAnswering(roomId);
        }
        return;
      }

      if (memory.gameState.current_minigame === "respuestas_locas") {
        const rctx = getRespuestasContext(roomId);
        if (!rctx) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        const { payload } = rctx;
        const playerId = (socket.data as any).sessionId ?? socket.id;
        if (!rctx.memory.players.has(playerId)) {
          callback({ error: "No estás en la partida" });
          return;
        }
        if (payload.phase !== "answering" || !payload.prompt) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        if (hasAnswered(payload, playerId)) {
          callback({ error: "Ya respondiste" });
          return;
        }
        const result = submitRespuestasAnswer(
          payload,
          playerId,
          typeof data?.answer === "string" ? data.answer : ""
        );
        if (!result.ok) {
          callback({ error: result.error });
          return;
        }
        void persistGameState(roomId);
        const playerIds = Array.from(rctx.memory.players.keys());
        const submitted = playerIds.filter((id) =>
          hasAnswered(payload, id)
        ).length;
        io.to(roomId).emit("game:answerUpdate", {
          submitted,
          total: playerIds.length,
        });
        const allAnswered = submitted >= playerIds.length;
        callback({ ok: true });
        if (allAnswered) {
          finishRespuestasAnswering(roomId);
        }
        return;
      }

      if (memory.gameState.current_minigame === "casino") {
        const cctx = getCasinoContext(roomId);
        if (!cctx) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        const { payload } = cctx;
        const playerId = (socket.data as any).sessionId ?? socket.id;
        if (payload.phase !== "question" || !payload.currentQuestion) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        if (!payload.activePlayerId || playerId !== payload.activePlayerId) {
          callback({ error: "No es tu turno" });
          return;
        }
        const casinoAnswer =
          typeof data?.answer === "string" ? data.answer : "";
        const reveal = await resolveCasinoAnswer(roomId, {
          playerId,
          answer: casinoAnswer,
          timedOut: false,
        });
        if (!reveal) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        callback({
          ok: true,
          correct: reveal.correct,
          delta: reveal.delta,
          coins: reveal.coins,
          roundOver: reveal.roundOver,
          stage: reveal.stage,
        });
        return;
      }

      if (memory.gameState.current_minigame === "combostreak") {
        const cctx = getComboContext(roomId);
        if (!cctx) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        const { payload } = cctx;
        const playerId = (socket.data as any).sessionId ?? socket.id;
        if (payload.phase !== "question" || !payload.currentQuestion) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        if (!payload.activePlayerId || playerId !== payload.activePlayerId) {
          callback({ error: "No es tu turno" });
          return;
        }
        const comboAnswer =
          typeof data?.answer === "string" ? data.answer : "";
        if (consumeShieldRetry(roomId, payload, playerId, comboAnswer)) {
          callback({
            ok: true,
            correct: false,
            points: 0,
            multiplier: getComboTier(payload.streak ?? 0).multiplier,
            streak: payload.streak ?? 0,
            roundPoints: payload.roundPoints ?? 0,
            roundOver: false,
            reason: "correct",
            shieldRetry: true,
          });
          return;
        }
        const result = await resolveComboAnswer(roomId, {
          playerId,
          answer: comboAnswer,
          timedOut: false,
        });
        if (!result) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        callback({
          ok: true,
          correct: result.correct,
          points: result.points,
          multiplier: result.multiplier,
          streak: result.streak,
          roundPoints: result.roundPoints,
          roundOver: result.roundOver,
          reason: result.reason,
        });
        return;
      }

      if (memory.gameState.current_minigame === "papa_caliente") {
        const pctx = getPapaContext(roomId);
        if (!pctx) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        const { payload } = pctx;
        const playerId = (socket.data as any).sessionId ?? socket.id;
        const holderId = getPapaHolderId(payload);
        if (payload.phase !== "question") {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        if (!holderId || playerId !== holderId) {
          callback({ error: "No tenés la papa" });
          return;
        }
        const papaAnswer =
          typeof data?.answer === "string" ? data.answer : "";
        if (consumeShieldRetry(roomId, payload, playerId, papaAnswer)) {
          callback({
            ok: true,
            correct: false,
            points: 0,
            bonus: 0,
            exploded: false,
            eliminated: null,
            nextHolder: holderId,
            winner: null,
            roundOver: false,
            shieldRetry: true,
          });
          return;
        }
        const result = await resolvePapaAnswer(roomId, {
          playerId,
          answer: papaAnswer,
          timedOut: false,
        });
        if (!result) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        callback({
          ok: true,
          correct: result.correct,
          points: result.points,
          bonus: 0,
          exploded: result.exploded,
          eliminated: result.eliminated,
          nextHolder: result.nextHolder,
          winner: result.winner,
          roundOver: result.roundOver,
        });
        return;
      }

      if (memory.gameState.current_minigame === "muerte_subita") {
        const tctx = getTiebreakContext(roomId);
        if (!tctx) {
          callback({ error: "No hay pregunta activa" });
          return;
        }
        const playerId = (socket.data as any).sessionId ?? socket.id;
        if (!tctx.memory.players.has(playerId)) {
          callback({ error: "No estás en la partida" });
          return;
        }
        const result = submitTiebreakAnswer(
          roomId,
          playerId,
          typeof data?.answer === "string" ? data.answer : ""
        );
        if (!result.ok) {
          callback({ error: result.error });
          return;
        }
        callback({ ok: true, correct: result.correct });
        return;
      }

      if (memory.gameState.current_minigame !== "preguntas") {
        callback({ error: "El minijuego activo no acepta respuestas" });
        return;
      }

      const ctx = getPreguntasContext(roomId);
      if (!ctx) {
        callback({ error: "No hay pregunta activa" });
        return;
      }

      const { payload } = ctx;
      const playerId = (socket.data as any).sessionId ?? socket.id;
      const activePlayerId = getActivePlayerId(ctx);

      if (payload.phase !== "question") {
        if (payload.answers.has(playerId)) {
          callback({ error: "Ya respondiste" });
        } else {
          callback({ error: "No hay pregunta activa" });
        }
        return;
      }

      if (!activePlayerId || playerId !== activePlayerId) {
        callback({ error: "No es tu turno" });
        return;
      }

      if (!payload.currentQuestion) {
        callback({ error: "No hay pregunta activa" });
        return;
      }

      if (payload.answers.has(playerId)) {
        callback({ error: "Ya respondiste" });
        return;
      }

      // Batallón + escudo: la primera respuesta incorrecta no cuenta; el
      // jugador puede responder de nuevo en la misma pregunta (el timer
      // sigue corriendo, por eso NO se limpia acá).
      const rawAnswer = typeof data?.answer === "string" ? data.answer : "";
      if (
        isBatallonContext(ctx) &&
        payload.shieldActive &&
        !payload.shieldUsed &&
        rawAnswer.length > 0 &&
        payload.currentQuestion &&
        rawAnswer !== payload.currentQuestion.correcta
      ) {
        payload.shieldUsed = true;
        void persistGameState(roomId);
        io.to(roomId).emit("game:powerupUsed", {
          session_id: playerId,
          powerUpType: "shield",
          effect: { retry: true },
        });
        emitToSession(roomId, playerId, "game:powerupShieldRetry", {});
        callback({
          ok: true,
          correct: false,
          points: 0,
          bonus: 0,
          shieldRetry: true,
        });
        return;
      }

      const responseTimeMs =
        Date.now() - (payload.questionStartedAt ?? Date.now());
      clearRoomTimer(roomId);

      const result = await resolveTurn(roomId, {
        playerId,
        answer: typeof data?.answer === "string" ? data.answer : "",
        timedOut: false,
        responseTimeMs,
      });

      if (!result) {
        callback({ error: "No hay pregunta activa" });
        return;
      }

      callback({
        ok: true,
        correct: result.correct,
        points: result.points,
        bonus: result.bonus,
      });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Partida: game:vote                                                */
  /* ------------------------------------------------------------------ */

  socket.on("game:vote", async (data, callback) => {
    try {
      const roomId = getSocketRoom(socket);
      if (!roomId) {
        callback({ error: "No estás en una sala" });
        return;
      }
      const boundSessionId = (socket.data as any).sessionId as
        | string
        | undefined;
      if (!boundSessionId || isSessionOffline(roomId, boundSessionId)) {
        callback({ error: "No estás en la partida" });
        return;
      }

      const memory = getRoom(roomId);
      if (!memory || !memory.gameState) {
        callback({ error: "No hay partida activa" });
        return;
      }

      if (memory.gameState.current_minigame === "impostor") {
        const ictx = getImpostorContext(roomId);
        if (!ictx) {
          callback({ error: "No hay votación activa" });
          return;
        }
        const { payload } = ictx;
        const playerId = (socket.data as any).sessionId ?? socket.id;
        if (!ictx.memory.players.has(playerId)) {
          callback({ error: "No estás en la partida" });
          return;
        }
        if (payload.phase !== "voting") {
          callback({ error: "No hay votación activa" });
          return;
        }
        const targetId =
          typeof data?.target_id === "string" ? data.target_id : "";
        const aliveIds = getImpostorAliveIds(ictx.memory, payload);
        const result = submitImpostorVote(payload, playerId, targetId);
        if (!result.ok) {
          callback({ error: result.error });
          return;
        }
        void persistGameState(roomId);
        const votedCount = countImpostorVotes(payload, aliveIds);
        io.to(roomId).emit("game:voteUpdate", {
          voted_count: votedCount,
          total_voters: aliveIds.length,
        });
        const allVoted = aliveIds.every((id) =>
          Object.prototype.hasOwnProperty.call(payload.votes ?? {}, id)
        );
        callback({ ok: true });
        if (allVoted) {
          clearRoomTimer(roomId);
          payload.timerEndsAt = undefined;
          ictx.gameState.timer_ends_at = undefined;
          resolveImpostorVoting(roomId);
        }
        return;
      }

      if (memory.gameState.current_minigame === "respuestas_locas") {
        const rctx = getRespuestasContext(roomId);
        if (!rctx) {
          callback({ error: "No hay votación activa" });
          return;
        }
        const { payload } = rctx;
        const playerId = (socket.data as any).sessionId ?? socket.id;
        if (!rctx.memory.players.has(playerId)) {
          callback({ error: "No estás en la partida" });
          return;
        }
        if (payload.phase !== "voting") {
          callback({ error: "No hay votación activa" });
          return;
        }
        const answerId =
          typeof data?.answer_id === "string" ? data.answer_id : "";
        const result = submitRespuestasVote(payload, playerId, answerId);
        if (!result.ok) {
          callback({ error: result.error });
          return;
        }
        void persistGameState(roomId);
        const playerIds = Array.from(rctx.memory.players.keys());
        const votedCount = countRespuestasVotes(payload, playerIds);
        io.to(roomId).emit("game:voteUpdate", {
          voted_count: votedCount,
          total_voters: playerIds.length,
        });
        const allVoted = playerIds.every((id) =>
          Object.prototype.hasOwnProperty.call(payload.votes ?? {}, id)
        );
        callback({ ok: true });
        if (allVoted) {
          clearRoomTimer(roomId);
          payload.timerEndsAt = undefined;
          rctx.gameState.timer_ends_at = undefined;
          resolveRespuestasVoting(roomId);
        }
        return;
      }

      callback({ error: "El minijuego activo no permite votar" });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Partida: chat de Impostor (solo discusión, censurado)             */
  /* ------------------------------------------------------------------ */

  socket.on("game:chat", async (data, callback) => {
    try {
      const roomId = getSocketRoom(socket);
      if (!roomId) {
        callback({ error: "No estás en una sala" });
        return;
      }
      const boundSessionId = (socket.data as any).sessionId as
        | string
        | undefined;
      if (!boundSessionId || isSessionOffline(roomId, boundSessionId)) {
        callback({ error: "No estás en la partida" });
        return;
      }

      const memory = getRoom(roomId);
      if (
        !memory ||
        !memory.gameState ||
        memory.gameState.current_minigame !== "impostor"
      ) {
        callback({ error: "No hay chat activo" });
        return;
      }

      const ictx = getImpostorContext(roomId);
      if (!ictx) {
        callback({ error: "No hay chat activo" });
        return;
      }
      const playerId = (socket.data as any).sessionId ?? socket.id;
      if (!ictx.memory.players.has(playerId)) {
        callback({ error: "No estás en la partida" });
        return;
      }

      const result = appendImpostorChatMessage(
        ictx.payload,
        playerId,
        typeof data?.text === "string" ? data.text : ""
      );
      if (!result.ok) {
        callback({ error: result.error });
        return;
      }

      io.to(roomId).emit("game:chatMessage", {
        minigame: "impostor",
        message: result.message,
      });
      callback({ ok: true, message: result.message });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Reconexión                                                        */
  /* ------------------------------------------------------------------ */

  socket.on("player:reconnect", async (data, callback) => {
    try {
      const sessionId =
        typeof data?.session_id === "string" ? data.session_id : "";
      if (!sessionId) {
        callback({ error: "Sesión inválida" });
        return;
      }

      // Prefer room state already in RAM so short disconnects recover even if
      // Supabase is slow/unavailable; fall back to persisted data after a
      // server restart (when memory was lost).
      const requestedRoomId =
        typeof data?.room_id === "string" ? data.room_id : "";
      let memory = requestedRoomId ? getRoom(requestedRoomId) : undefined;
      if (!memory || !memory.players.has(sessionId)) {
        const sessionData = await fetchUserSession(sessionId);
        if (!sessionData) {
          callback({ error: "Sesión no encontrada" });
          return;
        }
        if (!sessionData.room_id) {
          callback({ error: "La sesión ya no está en la sala" });
          return;
        }

        const roomId = sessionData.room_id;
        memory = getRoom(roomId);
        if (!memory) {
          // Server restarted/deployed: rebuild room, players, scores and gameState.
          memory = (await hydrateRoomById(roomId)) ?? undefined;
        }
        if (!memory) {
          callback({ error: "La sesión ya no está en la sala" });
          return;
        }
        if (!memory.players.has(sessionId)) {
          // Removed by leave/disconnect/rematch before the restart.
          callback({ error: "La sesión ya no está en la sala" });
          return;
        }
      }

      const player = memory.players.get(sessionId);
      if (!player) {
        callback({ error: "La sesión ya no está en la sala" });
        return;
      }

      if (getSocketRoom(socket) && getSocketRoom(socket) !== memory.room.id) {
        handlePlayerExit(socket);
      }
      clearGraceTimer(sessionId);
      detachOtherSockets(sessionId, socket);
      setSocketRoom(socket, memory.room.id);
      (socket.data as any).sessionId = sessionId;
      emitPlayerOnline(memory.room.id, sessionId);

      const session = {
        id: sessionId,
        nickname: player.nickname,
        avatar_id: player.avatar_id,
        socket_id: socket.id,
        room_id: memory.room.id,
        connected: true,
        score: 0,
      };
      void persistSessionConnected(sessionId, socket.id);

      const resume = Boolean(memory.needsResume);
      if (resume) memory.needsResume = false;
      const targetRoomId = memory.room.id;
      const resumePending =
        resume || resumeScheduledRooms.has(targetRoomId);
      const phase = deriveReconnectPhase(memory);
      const leaderboard =
        phase === "ended" || phase === "leaderboard"
          ? await getLeaderboard(memory.room.id)
          : undefined;

      callback({
        ok: true,
        session,
        player,
        room: memory.room,
        players: Array.from(memory.players.values()),
        gameState: summarizeGameStateForClient(memory.gameState),
        phase,
        currentTurn: getActiveTurnId(memory),
        leaderboard,
      });

      io.to(targetRoomId).emit("player:reconnected", {
        session,
        player,
        players: Array.from(memory.players.values()),
        room: memory.room,
        host_id: memory.room.host_id,
      });

      if (resume) {
        // Give the client a tick to apply the ack state before game events.
        resumeScheduledRooms.add(targetRoomId);
        setTimeout(() => {
          void resumeRoomAfterRestart(targetRoomId).finally(() => {
            resumeScheduledRooms.delete(targetRoomId);
          });
        }, 50);
      } else if (phase === "minigame" && !resumePending) {
        // A late reconnecting client may have missed roulette/question/reveal:
        // resend the current in-flight event once the UI is mounted.
        setTimeout(() => {
          emitCurrentGameSync(socket, targetRoomId);
        }, 150);
      }
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Desconexión                                                       */
  /* ------------------------------------------------------------------ */

  socket.on("disconnect", () => {
    handlePlayerDisconnect(socket);
  });

  /* ------------------------------------------------------------------ */
  /*  Salas públicas                                                    */
  /* ------------------------------------------------------------------ */

  socket.on("get:publicRooms", async (callback) => {
    try {
      const rooms = await getPublicRooms();
      callback({ ok: true, rooms });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  socket.on("get:tematicas", (...args: any[]) => {
    const callback = args.find((arg) => typeof arg === "function");
    if (!callback) return;
    try {
      const tematicas = getEligibleTematicas(loadEligibleBank());
      callback({ ok: true, tematicas });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });
});

/* ------------------------------------------------------------------ */
/*  Health check / ping anti-sueño                                    */
/* ------------------------------------------------------------------ */

httpServer.on("request", (req, res) => {
  const parsedUrl = new URL(req.url ?? "/", "http://localhost");
  const pathname = parsedUrl.pathname;

  // Salida confiable al cerrar pestaña/navegador (sendBeacon en pagehide).
  if (pathname === "/leave") {
    res.setHeader("Access-Control-Allow-Origin", CORS_ORIGIN);
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 4096) req.destroy();
    });
    req.on("end", () => {
      let sessionId = parsedUrl.searchParams.get("sessionId") ?? "";
      if (!sessionId && body) {
        try {
          const payload = JSON.parse(body);
          if (typeof payload?.sessionId === "string") sessionId = payload.sessionId;
        } catch {
          /* ignore */
        }
      }
      if (sessionId) {
        handleSessionExitBeacon(sessionId);
      }
      res.writeHead(204);
      res.end();
    });
    return;
  }

  if (pathname === "/health" || pathname === "/") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        ok: true,
        service: "wataquiz-server",
        version: process.env.npm_package_version ?? "0.1.0",
        build: SERVER_BUILD_ID,
        uptimeSeconds: Math.round(process.uptime()),
        time: new Date().toISOString(),
      })
    );
  }
});

/* ------------------------------------------------------------------ */
/*  Iniciar servidor / cierre ordenado                                */
/* ------------------------------------------------------------------ */

httpServer.listen(PORT, () => {
  console.log(`Servidor WATAQUIZ escuchando en http://localhost:${PORT}`);
});

let shutdownStarted = false;

const SERVER_RESTART_MESSAGE = "Actualizando servidor… reconectando";
const SERVER_RESTART_RETRY_MS = 2000;

export async function gracefulShutdown(signal: string): Promise<void> {
  if (shutdownStarted) return;
  shutdownStarted = true;
  serverClosing = true;
  console.log(
    `[shutdown] ${signal} recibido: cerrando sin eliminar jugadores de las salas...`
  );

  io.emit("server:restarting", {
    message: SERVER_RESTART_MESSAGE,
    retry_ms: SERVER_RESTART_RETRY_MS,
  });

  // Build and enqueue a JSON-safe resume snapshot for every playing room
  // before timers are cleared, so the next process can resume the same phase.
  const persistPromises: Promise<void>[] = [];
  for (const [roomId, memory] of Array.from(roomsStore.entries())) {
    if (memory.room.status !== "playing" || !memory.gameState) continue;
    const snapshot = buildResumeSnapshot(roomId, memory);
    if (!snapshot) continue;
    memory.gameState.payload_json = {
      ...(memory.gameState.payload_json as any),
      resume: snapshot,
    };
    persistPromises.push(persistRoomAndGameState(roomId));
  }

  // Stop every active timer so no minigame/countdown/grace step runs mid-shutdown.
  clearAllGraceTimers();
  for (const roomId of Array.from(roomTimers.keys())) clearRoomTimer(roomId);
  for (const roomId of Array.from(rematchStates.keys())) {
    clearRematchState(roomId);
  }
  for (const roomId of Array.from(countdownStates.keys())) clearCountdown(roomId);

  // Let queued persistence finish before the process exits.
  await Promise.allSettled(persistPromises);
  await flushPersistence(3000);
  await new Promise<void>((resolve) => setTimeout(resolve, 120));

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    try {
      io.close(finish);
    } catch {
      finish();
    }
    setTimeout(finish, 400);
  });

  try {
    httpServer.close();
    (httpServer as any).closeAllConnections?.();
  } catch {
    /* ignore */
  }

  process.exit(0);
}

process.on("SIGTERM", () => {
  void gracefulShutdown("SIGTERM");
});
process.on("SIGINT", () => {
  void gracefulShutdown("SIGINT");
});
