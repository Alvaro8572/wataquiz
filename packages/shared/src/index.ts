import { z } from "zod";

/* ------------------------------------------------------------------ */
/*  Identificadores                                                   */
/* ------------------------------------------------------------------ */

export const RoomIdSchema = z.string().min(1);
export const SessionIdSchema = z.string().min(1);
export const UserIdSchema = z.string().min(1);

export type RoomId = z.infer<typeof RoomIdSchema>;
export type SessionId = z.infer<typeof SessionIdSchema>;
export type UserId = z.infer<typeof UserIdSchema>;

/* ------------------------------------------------------------------ */
/*  Enums                                                             */
/* ------------------------------------------------------------------ */

export const MinigameSchema = z.enum([
  "preguntas",
  "impostor",
  "respuestas_locas",
  "combostreak",
  "papa_caliente",
  "casino",
  "muerte_subita",
]);
export type Minigame = z.infer<typeof MinigameSchema>;

export const PhaseSchema = z.enum([
  "lobby",
  "countdown",
  "minigame",
  "round",
  "voting",
  "reveal",
  "leaderboard",
  "tiebreak",
  "ended",
]);
export type Phase = z.infer<typeof PhaseSchema>;

export const RoomStatusSchema = z.enum([
  "lobby",
  "countdown",
  "playing",
  "finished",
  "closed",
]);
export type RoomStatus = z.infer<typeof RoomStatusSchema>;

export const GameModeSchema = z.enum(["clasico", "batallon"]);
export type GameMode = z.infer<typeof GameModeSchema>;

/* ------------------------------------------------------------------ */
/*  Power-ups (modo Batallón)                                         */
/* ------------------------------------------------------------------ */

export const PowerUpTypeSchema = z.enum([
  "plusFive",
  "discard",
  "fiftyFifty",
  "shield",
  "sword",
  "revealAnswer",
]);
export type PowerUpType = z.infer<typeof PowerUpTypeSchema>;

export const PowerUpRaritySchema = z.enum([
  "comun",
  "raro",
  "epico",
  "maximo",
]);
export type PowerUpRarity = z.infer<typeof PowerUpRaritySchema>;

/** Cantidad de cada power-up que un jugador tiene en su inventario. */
export type PowerUpInventory = Record<PowerUpType, number>;

/* ------------------------------------------------------------------ */
/*  Sala                                                              */
/* ------------------------------------------------------------------ */

export const RoomConfigSchema = z.object({
  repeticiones: z.object({
    preguntas: z.number().min(0).max(25),
    impostor: z.number().min(0).max(25),
    respuestas_locas: z.number().min(0).max(25),
    combostreak: z.number().min(0).max(25),
    papa_caliente: z.number().min(0).max(25),
    // Optional on input for legacy persisted rooms; defaults to 0 (off).
    casino: z.number().min(0).max(25).default(0),
  }),
  // Modo de juego de la sala (no es un minijuego): "clasico" es el juego de
  // siempre; "batallon" agrega la capa de power-ups. Optional on input for
  // legacy persisted rooms; defaults to "clasico".
  modo: z.enum(["clasico", "batallon"]).default("clasico"),
  orden: z.array(MinigameSchema).nonempty(),
  // Selected question-bank tematicas. Optional for legacy persisted rooms:
  // omitted means every eligible category is allowed.
  tematicas: z.array(z.string().min(1)).min(1).optional(),
});
export type RoomConfig = z.infer<typeof RoomConfigSchema>;

export const RoomSchema = z.object({
  id: RoomIdSchema,
  code: z.string().length(6),
  host_id: UserIdSchema,
  is_private: z.boolean().default(false),
  max_players: z.number().min(3).max(10),
  config: RoomConfigSchema,
  status: RoomStatusSchema,
  created_at: z.string(),
});
export type Room = z.infer<typeof RoomSchema>;

/* ------------------------------------------------------------------ */
/*  Jugador de sala                                                   */
/* ------------------------------------------------------------------ */

export const RoomPlayerSchema = z.object({
  room_id: RoomIdSchema,
  session_id: SessionIdSchema,
  nickname: z.string().min(1).max(12),
  avatar_id: z.string(),
  is_host: z.boolean().default(false),
  joined_at: z.string(),
});
export type RoomPlayer = z.infer<typeof RoomPlayerSchema>;

/* ------------------------------------------------------------------ */
/*  Sesión de usuario                                                 */
/* ------------------------------------------------------------------ */

export const UserSessionSchema = z.object({
  id: SessionIdSchema,
  nickname: z.string().min(1).max(12),
  avatar_id: z.string(),
  socket_id: z.string().optional(),
  room_id: RoomIdSchema.optional(),
  connected: z.boolean().default(true),
  score: z.number().default(0),
});
export type UserSession = z.infer<typeof UserSessionSchema>;

/* ------------------------------------------------------------------ */
/*  Estado de partida                                                 */
/* ------------------------------------------------------------------ */

export const GameStateSchema = z.object({
  room_id: RoomIdSchema,
  current_minigame: MinigameSchema,
  current_round: z.number().min(1),
  phase: PhaseSchema,
  turn_order: z.array(SessionIdSchema),
  timer_ends_at: z.string().optional(),
  payload_json: z.record(z.unknown()),
});
export type GameState = z.infer<typeof GameStateSchema>;

/* ------------------------------------------------------------------ */
/*  Puntajes                                                          */
/* ------------------------------------------------------------------ */

export const ScoreSchema = z.object({
  room_id: RoomIdSchema,
  session_id: SessionIdSchema,
  minigame: MinigameSchema,
  points: z.number(),
  updated_at: z.string(),
});
export type Score = z.infer<typeof ScoreSchema>;

/* ------------------------------------------------------------------ */
/*  Contratos de eventos Socket.IO                                    */
/* ------------------------------------------------------------------ */

/**
 * Mapa de eventos cliente → servidor (formato EventsMap de Socket.IO).
 * Los payloads se validan en el servidor con Zod (RoomConfigSchema, etc.).
 */
export interface ClientToServerEvents {
  "room:create": (data: any, callback: (res: any) => void) => void;
  "room:join": (data: any, callback: (res: any) => void) => void;
  "room:leave": (data: any, callback: (res: any) => void) => void;
  "room:updateConfig": (data: any, callback: (res: any) => void) => void;
  "room:start": (data: any, callback: (res: any) => void) => void;
  "game:answer": (data: any, callback: (res: any) => void) => void;
  "game:casinoAction": (data: any, callback: (res: any) => void) => void;
  "game:usePowerUp": (data: any, callback: (res: any) => void) => void;
  // Debug SOLO localhost: otorga un power-up al jugador conectado.
  "game:debugGrantPowerUp": (data: any, callback: (res: any) => void) => void;
  "game:vote": (data: any, callback: (res: any) => void) => void;
  "game:chat": (data: any, callback: (res: any) => void) => void;
  "player:reconnect": (data: any, callback: (res: any) => void) => void;
  "game:rematch": (data: any, callback: (res: any) => void) => void;
  "get:publicRooms": (callback: (res: any) => void) => void;
  "get:tematicas": (callback: (res: any) => void) => void;
}

/** Mapa de eventos servidor → cliente. */
export interface ServerToClientEvents {
  "room:created": (data: any) => void;
  "room:joined": (data: any) => void;
  "room:playerJoined": (data: any) => void;
  "room:playerLeft": (data: any) => void;
  "room:playerOffline": (data: any) => void;
  "room:playerOnline": (data: any) => void;
  "room:configUpdated": (data: any) => void;
  countdown: (data: any) => void;
  "game:minigameStart": (data: any) => void;
  "game:roundStart": (data: any) => void;
  "game:roulette": (data: any) => void;
  "game:question": (data: any) => void;
  "game:timeout": (data: any) => void;
  "game:reveal": (data: any) => void;
  "game:potatoPassed": (data: any) => void;
  "game:answerUpdate": (data: any) => void;
  "game:discussionStart": (data: any) => void;
  "game:chatMessage": (data: any) => void;
  "game:voteStart": (data: any) => void;
  "game:voteUpdate": (data: any) => void;
  "game:powerupAwarded": (data: any) => void;
  "game:powerupGrantSoon": (data: any) => void;
  "game:powerupUsed": (data: any) => void;
  "game:powerupSword": (data: any) => void;
  "game:powerupOptions": (data: any) => void;
  "game:powerupInventory": (data: any) => void;
  "game:powerupShieldRetry": (data: any) => void;
  "game:leaderboard": (data: any) => void;
  "game:minigameEnd": (data: any) => void;
  "game:tiebreak": (data: any) => void;
  "game:end": (data: any) => void;
  "player:reconnected": (data: any) => void;
  "game:rematchUpdate": (data: any) => void;
  "game:rematchLobby": (data: any) => void;
  "game:rematchClosed": (data: any) => void;
  "server:restarting": (data: any) => void;
  "server:versionMismatch": (data: any) => void;
  error: (data: any) => void;
}

export interface InterServerEvents {}

export interface SocketData {
  roomId?: string;
  sessionId?: string;
}

/* ------------------------------------------------------------------ */
/*  Pregunta                                                          */
/* ------------------------------------------------------------------ */

export const QuestionSchema = z.object({
  id: z.string(),
  tematica: z.string(),
  subtematica: z.string(),
  tipo: z.string(),
  enunciado: z.string(),
  opciones_json: z.array(z.string()),
  correcta: z.string(),
  media_url: z.string().optional(),
  media_type: z.string().optional(),
});
export type Question = z.infer<typeof QuestionSchema>;
