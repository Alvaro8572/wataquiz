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
  rooms,
} from "./rooms";
import { supabase } from "./supabase";
import {
  createPreguntasPayload,
  nextPlayer,
  processAnswer,
  onTimerExpired,
  PREGUNTAS_CONFIG,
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
 * Saca al jugador de la sala (leave explícito o cierre de navegador/desconexión),
 * reasigna anfitrión al azar si hacía falta y avisa al resto.
 */
function handlePlayerExit(socket: Socket): void {
  const roomId = getSocketRoom(socket);
  const sessionId = (socket.data as any).sessionId as string | undefined;
  clearSocketRoom(socket);
  if (!roomId || !sessionId) return;

  const result = leaveRoom(sessionId);
  if (!result) return;

  markSessionOffline(sessionId);

  io.to(roomId).emit("room:playerLeft", {
    session_id: sessionId,
    players: result.remaining,
    host_id: result.hostId,
    new_host_id: result.newHostId,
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

      // Countdown 3..0
      let seconds = 3;
      const interval = setInterval(() => {
        io.to(roomId).emit("countdown", { seconds });
        seconds--;
        if (seconds < 0) {
          clearInterval(interval);
          const gameState = startGame(roomId);
          if (gameState) {
            io.to(roomId).emit("game:minigameStart", {
              minigame: gameState.current_minigame,
              round: gameState.current_round,
            });
          }
        }
      }, 1000);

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

      const payload = memory.gameState.payload_json as any;
      const playerId = (socket.data as any).sessionId ?? socket.id;

      const result = processAnswer(payload, playerId, data.answer, 0);

      // Guardar puntaje
      await saveScore(roomId, playerId, memory.gameState.current_minigame, result.points);

      // Avanzar al siguiente
      const { nextPlayerId, gameOver } = nextPlayer(payload, memory.gameState.turn_order);

      io.to(roomId).emit("game:reveal", {
        correcta: payload.currentQuestion?.correcta ?? "",
        explicacion: "",
      });

      io.to(roomId).emit("game:leaderboard", {
        players: await getLeaderboard(roomId),
      });

      if (gameOver) {
        io.to(roomId).emit("game:minigameEnd", {
          minigame: memory.gameState.current_minigame,
        });
      } else if (nextPlayerId) {
        io.to(roomId).emit("game:roundStart", {
          round: memory.gameState.current_round,
          turn: nextPlayerId,
        });
      }

      callback({ ok: true, correct: result.correct, points: result.points, bonus: result.bonus });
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
  const pathname = (req.url ?? "/").split("?")[0];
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
