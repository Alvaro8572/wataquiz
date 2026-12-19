import {
  RoomIdSchema,
  SessionIdSchema,
  UserIdSchema,
  RoomConfigSchema,
  RoomSchema,
  RoomPlayerSchema,
  UserSessionSchema,
  GameStateSchema,
  ScoreSchema,
  RoomStatusSchema,
  MinigameSchema,
  PhaseSchema,
  RoomConfig,
  Room,
  RoomPlayer,
  UserSession,
  GameState,
  Score,
  RoomId,
  SessionId,
  Minigame,
} from "@wataquiz/shared";
import { z } from "zod";
import { supabase } from "./supabase";

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

const generateRoomCode = (): string => {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin ambigüedad (sin 0,1,O,I)
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
};

const generateSessionId = (): string =>
  `sess_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

/**
 * Persistencia best-effort en Supabase: no bloquea la partida ni el ack de
 * Socket.IO si Supabase está lento/caído o las credenciales no son válidas.
 */
function persist(task: () => Promise<unknown>): void {
  const tracked = task().catch((err: any) => {
    console.warn("Supabase no disponible (seguimos en memoria):", err?.message ?? err);
  });
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 2500));
  void Promise.race([tracked, timeout]);
}

/* ------------------------------------------------------------------ */
/*  Memoria en RAM (estado de sala)                                   */
/* ------------------------------------------------------------------ */

// En producción este estado vive en Supabase; aquí lo cacheamos en RAM para velocidad.
interface RoomMemory {
  room: Room;
  players: Map<SessionId, RoomPlayer>;
  gameState: GameState | null;
  scores: Map<string, Score>; // key: sessionId
}

export const rooms = new Map<RoomId, RoomMemory>();

/* ------------------------------------------------------------------ */
/*  Crear sala                                                        */
/* ------------------------------------------------------------------ */

export async function createRoom(
  hostNickname: string,
  avatarId: string,
  isPrivate: boolean,
  config: RoomConfig,
  socketId: string
): Promise<{ room: Room; session: UserSession; player: RoomPlayer }> {
  const sessionId = generateSessionId();
  const roomId = `room_${Date.now()}`;
  const code = generateRoomCode();

  const now = new Date().toISOString();

  const room: Room = {
    id: roomId,
    code,
    host_id: sessionId,
    is_private: isPrivate,
    max_players: 10,
    config,
    status: "lobby",
    created_at: now,
  };

  const player: RoomPlayer = {
    room_id: roomId,
    session_id: sessionId,
    nickname: hostNickname,
    avatar_id: avatarId,
    is_host: true,
    joined_at: now,
  };

  const session: UserSession = {
    id: sessionId,
    nickname: hostNickname,
    avatar_id: avatarId,
    socket_id: socketId,
    room_id: roomId,
    connected: true,
    score: 0,
  };

  // Guardar en Supabase (mapeando a las columnas reales del schema).
  // Best-effort: no bloquea la creación de la sala.
  persist(async () => {
    await supabase.from("rooms").insert({
      id: room.id,
      code: room.code,
      host_id: room.host_id,
      is_private: room.is_private,
      max_players: room.max_players,
      config_json: room.config,
      status: room.status,
      created_at: room.created_at,
    });
    await supabase.from("room_players").insert({
      room_id: player.room_id,
      session_id: player.session_id,
      joined_at: player.joined_at,
      is_host: player.is_host,
    });
    await supabase.from("users_session").insert(session);
  });

  // Cache en RAM
  const memory: RoomMemory = {
    room,
    players: new Map([[sessionId, player]]),
    gameState: null,
    scores: new Map(),
  };
  rooms.set(roomId, memory);

  return { room, session, player };
}

/* ------------------------------------------------------------------ */
/*  Unirse a sala                                                     */
/* ------------------------------------------------------------------ */

export async function joinRoom(
  code: string,
  nickname: string,
  avatarId: string,
  socketId: string
): Promise<{
  room: Room;
  session: UserSession;
  player: RoomPlayer;
  players: RoomPlayer[];
}> {
  // Buscar sala por código: primero en memoria (fuente de verdad en runtime), después Supabase
  let memory: RoomMemory | undefined;
  for (const m of rooms.values()) {
    if (m.room.code === code) {
      memory = m;
      break;
    }
  }

  let room: Room | undefined = memory?.room;

  if (!room) {
    const lookup = Promise.resolve(
      supabase.from("rooms").select("*").eq("code", code).maybeSingle() as any
    )
      .then((r: any) => r?.data ?? null)
      .catch(() => null);

    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500));
    const roomData = (await Promise.race([lookup, timeout])) as any;

    if (!roomData) {
      throw new Error("Sala no encontrada");
    }

    const row = roomData as any;
    room = {
      id: row.id,
      code: row.code,
      host_id: row.host_id,
      is_private: row.is_private,
      max_players: row.max_players,
      config: row.config_json ?? row.config ?? {},
      status: row.status,
      created_at: row.created_at,
    };
    memory = rooms.get(room.id);

    if (!memory) {
      memory = {
        room,
        players: new Map(),
        gameState: null,
        scores: new Map(),
      };
      rooms.set(room.id, memory);
    }
  }

  // Validar estado
  if (room.status !== "lobby") {
    throw new Error("La partida ya comenzó");
  }

  // Validar capacidad
  const currentPlayers = memory ? memory.players.size : 0;
  if (currentPlayers >= room.max_players) {
    throw new Error("Sala llena");
  }

  // Validar nickname duplicado (case-insensitive)
  const existingNicknames = memory
    ? Array.from(memory.players.values()).map((p) => p.nickname.toLowerCase())
    : [];
  if (existingNicknames.includes(nickname.toLowerCase())) {
    throw new Error("El nickname ya está en uso");
  }

  // Validar longitud y espacios
  if (nickname.length > 12 || nickname.includes(" ")) {
    throw new Error("Nickname inválido (máx 12 chars, sin espacios)");
  }

  const sessionId = generateSessionId();
  const now = new Date().toISOString();

  const player: RoomPlayer = {
    room_id: room.id,
    session_id: sessionId,
    nickname,
    avatar_id: avatarId,
    is_host: false,
    joined_at: now,
  };

  const session: UserSession = {
    id: sessionId,
    nickname,
    avatar_id: avatarId,
    socket_id: socketId,
    room_id: room.id,
    connected: true,
    score: 0,
  };

  // Guardar en Supabase (best-effort, no bloquea el join)
  persist(async () => {
    await supabase.from("room_players").insert({
      room_id: player.room_id,
      session_id: player.session_id,
      joined_at: player.joined_at,
      is_host: player.is_host,
    });
    await supabase.from("users_session").insert(session);
  });

  // Actualizar cache
  if (memory) {
    memory.players.set(sessionId, player);
  }

  const allPlayers = memory ? Array.from(memory.players.values()) : [player];

  return { room, session, player, players: allPlayers };
}

/* ------------------------------------------------------------------ */
/*  Obtener sala                                                      */
/* ------------------------------------------------------------------ */

export function getRoom(roomId: RoomId): RoomMemory | undefined {
  return rooms.get(roomId);
}

export function getRoomByCode(code: string): RoomMemory | undefined {
  for (const memory of rooms.values()) {
    if (memory.room.code === code) return memory;
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/*  Salir de sala                                                     */
/* ------------------------------------------------------------------ */

export function leaveRoom(sessionId: SessionId): void {
  for (const [roomId, memory] of rooms.entries()) {
    if (memory.players.has(sessionId)) {
      memory.players.delete(sessionId);
      // Si se fue el host, asignar nuevo host o cerrar
      if (memory.room.host_id === sessionId) {
        const remaining = Array.from(memory.players.values());
        if (remaining.length > 0) {
          const newHost = remaining[0];
          memory.room.host_id = newHost.session_id;
          // Actualizar is_host
          memory.players.forEach((p) => {
            p.is_host = p.session_id === newHost.session_id;
          });
        } else {
          memory.room.status = "closed";
        }
      }
      break;
    }
  }
}

/* ------------------------------------------------------------------ */
/*  Actualizar configuración                                          */
/* ------------------------------------------------------------------ */

export function updateRoomConfig(
  roomId: RoomId,
  config: RoomConfig
): boolean {
  const memory = rooms.get(roomId);
  if (!memory || memory.room.status !== "lobby") return false;

  // Validar reglas del config
  if (config.repeticiones.preguntas < 1) {
    throw new Error("Preguntas debe ser al menos 1");
  }
  if (config.repeticiones.papa_caliente < 1) {
    throw new Error("Papa caliente debe ser al menos 1");
  }
  if (!config.orden.includes("papa_caliente")) {
    throw new Error("Papa caliente debe estar en el orden");
  }
  if (config.orden[config.orden.length - 1] !== "papa_caliente") {
    throw new Error("Papa caliente debe ser el último");
  }

  memory.room.config = config;
  return true;
}

/* ------------------------------------------------------------------ */
/*  Iniciar cuenta regresiva                                          */
/* ------------------------------------------------------------------ */

export function startCountdown(roomId: RoomId): boolean {
  const memory = rooms.get(roomId);
  if (!memory || memory.room.status !== "lobby") return false;
  if (memory.players.size < 3) return false;

  memory.room.status = "countdown";
  return true;
}

/* ------------------------------------------------------------------ */
/*  Iniciar partida                                                   */
/* ------------------------------------------------------------------ */

export function startGame(roomId: RoomId): GameState | null {
  const memory = rooms.get(roomId);
  if (!memory || memory.room.status !== "countdown") return null;

  const turnOrder = Array.from(memory.players.keys());

  const gameState: GameState = {
    room_id: roomId,
    current_minigame: memory.room.config.orden[0],
    current_round: 1,
    phase: "minigame",
    turn_order: turnOrder,
    timer_ends_at: undefined,
    payload_json: {},
  };

  memory.gameState = gameState;
  memory.room.status = "playing";

  return gameState;
}

/* ------------------------------------------------------------------ */
/*  Obtener salas públicas para listado                               */
/* ------------------------------------------------------------------ */

export async function getPublicRooms(): Promise<Room[]> {
  const { data } = await supabase
    .from("rooms")
    .select("*")
    .eq("is_private", false)
    .eq("status", "lobby")
    .order("created_at", { ascending: false });

  return (data || []) as Room[];
}

/* ------------------------------------------------------------------ */
/*  Guardar puntaje                                                   */
/* ------------------------------------------------------------------ */

export async function saveScore(
  roomId: RoomId,
  sessionId: SessionId,
  minigame: Minigame,
  points: number
): Promise<void> {
  persist(async () => {
    await supabase.from("scores").upsert({
      room_id: roomId,
      session_id: sessionId,
      minigame,
      points,
      updated_at: new Date().toISOString(),
    });
  });

  const memory = rooms.get(roomId);
  if (memory) {
    const key = `${sessionId}:${minigame}`;
    const existing = memory.scores.get(key);
    if (existing) {
      existing.points += points;
      existing.updated_at = new Date().toISOString();
      memory.scores.set(key, existing);
    } else {
      memory.scores.set(key, {
        room_id: roomId,
        session_id: sessionId,
        minigame,
        points,
        updated_at: new Date().toISOString(),
      });
    }
  }
}

/* ------------------------------------------------------------------ */
/*  Obtener leaderboard de sala                                       */
/* ------------------------------------------------------------------ */

export async function getLeaderboard(roomId: RoomId): Promise<
  Array<{ nickname: string; avatar_id: string; score: number; rank: number }>
> {
  const memory = rooms.get(roomId);
  if (!memory) return [];

  // Sumar puntos por jugador
  const playerTotals = new Map<SessionId, { nickname: string; avatar_id: string; score: number }>();

  memory.players.forEach((p) => {
    playerTotals.set(p.session_id, {
      nickname: p.nickname,
      avatar_id: p.avatar_id,
      score: 0,
    });
  });

  memory.scores.forEach((s) => {
    const total = playerTotals.get(s.session_id);
    if (total) {
      total.score += s.points;
    }
  });

  const sorted = Array.from(playerTotals.values()).sort((a, b) => b.score - a.score);

  return sorted.map((p, i) => ({
    nickname: p.nickname,
    avatar_id: p.avatar_id,
    score: p.score,
    rank: i + 1,
  }));
}
