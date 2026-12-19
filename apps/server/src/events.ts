import { Server as SocketIOServer, Socket } from "socket.io";
import { createServer } from "http";
import dotenv from "dotenv";
import {
  ClientToServerEvents,
  ServerToClientEvents,
  RoomConfigSchema,
} from "@wataquiz/shared";
import { z } from "zod";
import {
  createRoom,
  joinRoom,
  getRoom,
  getRoomByCode,
  leaveRoom,
  updateRoomConfig,
  startCountdown,
  startGame,
  getPublicRooms,
  saveScore,
  getLeaderboard,
  resolveRematch,
  rooms,
} from "./rooms";
import { supabase } from "./supabase";
import {
  createPreguntasPayload,
  nextPlayer,
  processAnswer,
  loadEligibleBank,
  pickRouletteSelection,
  shuffleQuestionOptions,
  getEligibleTematicas,
  getSubtematicasForTematica,
  type PreguntasPayload,
} from "./games/preguntas";
import {
  createPapaCalientePayload,
  passPotato,
  onExplosion,
  onTimerExpired as papaOnTimerExpired,
} from "./games/papa-caliente";
import { createTiebreak, processTiebreakAnswer } from "./games/leaderboard";

dotenv.config();

const PORT = Number(process.env.PORT ?? 4000);
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? "*";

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
  void Promise.resolve(
    supabase
      .from("users_session")
      .update({ connected: false, socket_id: null })
      .eq("id", sessionId)
  ).catch((err: any) => {
    console.warn("Supabase no disponible (sesión offline):", err?.message ?? err);
  });
}

/**
 * Saca al jugador de la sala (leave explícito, beacon de cierre o desconexión),
 * reasigna anfitrión al azar si hacía falta y avisa al resto.
 */
function processSessionLeave(sessionId: string): void {
  const result = leaveRoom(sessionId);
  if (!result) return;

  markSessionOffline(sessionId);

  // Si la sala quedó vacía y se cerró, no debe quedar ningún timer vivo.
  if (result.remaining.length === 0) {
    clearRoomTimer(result.roomId);
    clearRematchState(result.roomId);
  }

  io.to(result.roomId).emit("room:playerLeft", {
    session_id: sessionId,
    players: result.remaining,
    host_id: result.hostId,
    new_host_id: result.newHostId,
  });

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

function handlePlayerExit(socket: Socket): void {
  const sessionId = (socket.data as any).sessionId as string | undefined;
  clearSocketRoom(socket);
  if (!sessionId) return;
  processSessionLeave(sessionId);
}

/** Salida por sendBeacon en pagehide: no depende de que el WebSocket alcance a cerrarse. */
function handleSessionExitBeacon(sessionId: string): void {
  clearSessionSockets(sessionId);
  processSessionLeave(sessionId);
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
// Minijuegos con flujo completo en el servidor; el resto se saltea hasta implementarse.
const IMPLEMENTED_MINIGAMES = new Set<string>(["preguntas"]);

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

  const resolved = resolveRematch(roomId, readyIds);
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
    const started = startCountdown(roomId);
    const gameState = started ? startGame(roomId) : null;
    if (gameState) {
      io.to(roomId).emit("game:minigameStart", {
        minigame: gameState.current_minigame,
        round: gameState.current_round,
        turnOrder: gameState.turn_order,
      });
      if (gameState.current_minigame === "preguntas") {
        startPreguntasGame(roomId);
      }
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
const roomTimers = new Map<string, NodeJS.Timeout>();

function clearRoomTimer(roomId: string): void {
  const existing = roomTimers.get(roomId);
  if (existing) {
    clearTimeout(existing);
    roomTimers.delete(roomId);
  }
}

function setRoomTimer(
  roomId: string,
  delayMs: number,
  callback: () => void
): void {
  clearRoomTimer(roomId);
  const timer = setTimeout(() => {
    if (roomTimers.get(roomId) === timer) {
      roomTimers.delete(roomId);
    }
    callback();
  }, delayMs);
  roomTimers.set(roomId, timer);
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

  if (next === "preguntas") {
    clearRoomTimer(roomId);
    gameState.current_minigame = "preguntas";
    gameState.current_round = 1;
    gameState.phase = "minigame";
    gameState.timer_ends_at = undefined;
    gameState.payload_json = {};
    io.to(roomId).emit("game:minigameStart", {
      minigame: "preguntas",
      round: 1,
      turnOrder: gameState.turn_order,
    });
    startPreguntasGame(roomId);
    return;
  }

  // No quedan minijuegos implementados: termina la partida.
  memory.room.status = "finished";
  gameState.phase = "ended";
  const players = await getLeaderboard(roomId);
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

async function endPreguntas(roomId: string): Promise<void> {
  clearRoomTimer(roomId);
  const ctx = getPreguntasContext(roomId);
  if (!ctx) return;

  ctx.payload.phase = "ended";
  ctx.payload.completed = true;
  ctx.payload.timerEndsAt = undefined;

  io.to(roomId).emit("game:minigameEnd", { minigame: "preguntas" });

  const players = await getLeaderboard(roomId);
  if (!getRoom(roomId)) return;
  io.to(roomId).emit("game:leaderboard", {
    players,
    duration_ms: LEADERBOARD_MS,
  });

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
  payload.answers = new Map();
  payload.timerEndsAt = new Date(
    payload.questionStartedAt + QUESTION_MS
  ).toISOString();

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

  const round = payload.repetition;
  io.to(roomId).emit("game:roulette", {
    stage: "tematica",
    options: getEligibleTematicas(payload.bank),
    selected: selection.tematica,
    duration_ms: ROULETTE_TEMATICA_MS,
    turn: activePlayerId,
    round,
  });

  const selectedTematica = selection.tematica;
  const selectedSubtematica = selection.subtematica;

  setRoomTimer(
    roomId,
    ROULETTE_TEMATICA_MS + ROULETTE_RESULT_HOLD_MS,
    () => {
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

    io.to(roomId).emit("game:roulette", {
      stage: "subtematica",
      options: getSubtematicasForTematica(p.bank, selectedTematica),
      selected: selectedSubtematica,
      duration_ms: ROULETTE_SUBTEMATICA_MS,
      turn,
      round: p.repetition,
      tematica: selectedTematica,
    });

    setRoomTimer(
      roomId,
      ROULETTE_SUBTEMATICA_MS + ROULETTE_RESULT_HOLD_MS,
      () => {
        emitQuestion(roomId);
      }
    );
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

  payload.phase = "reveal";
  payload.timerEndsAt = undefined;

  if (result.points > 0) {
    await saveScore(roomId, activePlayerId, "preguntas", result.points);
  }

  if (!getRoom(roomId)) return result;

  io.to(roomId).emit("game:reveal", {
    correcta: question.correcta,
    explicacion: "",
    answer,
    correct: result.correct,
    points: result.points,
    bonus: result.bonus,
    answeredBy: activePlayerId,
    timedOut,
  });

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

  const repeticiones = memory.room.config.repeticiones.preguntas;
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

function startPreguntasGame(roomId: string): void {
  const memory = getRoom(roomId);
  if (!memory || !memory.gameState) return;
  if (memory.gameState.current_minigame !== "preguntas") return;

  const bank = loadEligibleBank();
  const payload = createPreguntasPayload(
    memory.gameState.turn_order,
    memory.room.config.repeticiones.preguntas,
    bank
  );
  memory.gameState.payload_json = payload as any;

  clearRoomTimer(roomId);

  if (bank.groups.length === 0 || memory.gameState.turn_order.length === 0) {
    payload.phase = "ended";
    payload.completed = true;
    void endPreguntas(roomId);
    return;
  }

  payload.phase = "roulette";
  setRoomTimer(roomId, FIRST_TURN_DELAY_MS, () => {
    startRoulette(roomId);
  });
}

/* ------------------------------------------------------------------ */
/*  Lobby: room:create                                                */
/* ------------------------------------------------------------------ */

io.on("connection", (socket) => {
  console.log("Cliente conectado:", socket.id);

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
    try {
      handlePlayerExit(socket);
      callback({ ok: true });
    } catch (err: any) {
      callback({ error: err.message });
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

      const parsed = RoomConfigSchema.safeParse(data.config);
      if (!parsed.success) {
        callback({ error: "Configuración inválida" });
        return;
      }

      updateRoomConfig(roomId, parsed.data);

      const memory = getRoom(roomId);
      if (memory) {
        io.to(roomId).emit("room:configUpdated", { config: parsed.data });
      }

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

      const started = startCountdown(roomId);
      if (!started) {
        callback({ error: "No se puede iniciar (menos de 3 jugadores)" });
        return;
      }

      // Countdown 3..0: el 0 se muestra y recién después arranca el minijuego.
      let seconds = 3;
      const interval = setInterval(() => {
        io.to(roomId).emit("countdown", { seconds });
        if (seconds === 0) {
          clearInterval(interval);
          setTimeout(() => {
            const gameState = startGame(roomId);
            if (gameState) {
              io.to(roomId).emit("game:minigameStart", {
                minigame: gameState.current_minigame,
                round: gameState.current_round,
                turnOrder: gameState.turn_order,
              });
              if (gameState.current_minigame === "preguntas") {
                startPreguntasGame(roomId);
              }
            }
          }, 800);
          return;
        }
        seconds--;
      }, 1000);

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
  /*  Partida: game:answer                                              */
  /* ------------------------------------------------------------------ */

  socket.on("game:answer", async (data, callback) => {
    try {
      const roomId = getSocketRoom(socket);
      if (!roomId) {
        callback({ error: "No estás en una sala" });
        return;
      }

      const memory = getRoom(roomId);
      if (!memory || !memory.gameState) {
        callback({ error: "No hay partida activa" });
        return;
      }

      if (memory.gameState.current_minigame !== "preguntas") {
        callback({ error: "El minijuego activo no es Preguntas" });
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

      // Para Impostor y Respuestas locas - se implementa en F2
      callback({ ok: true, message: "Voto registrado (F2)" });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Reconexión                                                        */
  /* ------------------------------------------------------------------ */

  socket.on("player:reconnect", async (data, callback) => {
    try {
      // Buscar la sesión del jugador
      const { data: sessionData } = await supabase
        .from("users_session")
        .select("*")
        .eq("id", data.session_id)
        .single();

      if (!sessionData || !sessionData.room_id) {
        callback({ error: "Sesión no encontrada" });
        return;
      }

      const roomId = sessionData.room_id;
      const memory = getRoom(roomId);
      const player = memory?.players.get(data.session_id);

      if (!memory || !player) {
        callback({ error: "La sesión ya no está en la sala" });
        return;
      }

      if (getSocketRoom(socket)) handlePlayerExit(socket);
      setSocketRoom(socket, roomId);
      (socket.data as any).sessionId = data.session_id;

      // Actualizar socket_id
      await supabase
        .from("users_session")
        .update({ socket_id: socket.id, connected: true })
        .eq("id", data.session_id);

      callback({
        ok: true,
        session: sessionData,
        player,
        room: memory.room,
        players: Array.from(memory.players.values()),
      });

      io.to(roomId).emit("player:reconnected", { session: sessionData });
    } catch (err: any) {
      callback({ error: err.message });
    }
  });

  /* ------------------------------------------------------------------ */
  /*  Desconexión                                                       */
  /* ------------------------------------------------------------------ */

  socket.on("disconnect", () => {
    // Cerrar navegador / cortar conexión = abandonar la sala y liberar el lugar.
    handlePlayerExit(socket);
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
        uptimeSeconds: Math.round(process.uptime()),
        time: new Date().toISOString(),
      })
    );
  }
});

/* ------------------------------------------------------------------ */
/*  Iniciar servidor                                                  */
/* ------------------------------------------------------------------ */

httpServer.listen(PORT, () => {
  console.log(`Servidor WATAQUIZ escuchando en http://localhost:${PORT}`);
});
