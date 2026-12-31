import {
  RoomConfigSchema,
  RoomConfig,
  Room,
  RoomPlayer,
  UserSession,
  GameState,
  Score,
  RoomId,
  SessionId,
  Minigame,
  PowerUpInventory,
} from "@wataquiz/shared";
import { supabase } from "./supabase";
import {
  filterEligibleBankByTematicas,
  loadEligibleBank,
} from "./games/preguntas";

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

const PERSIST_ATTEMPT_TIMEOUT_MS = 2500;
const PERSIST_WAIT_TIMEOUT_MS = 1500;
const PERSIST_RETRIES = 1;
const PERSIST_RETRY_DELAY_MS = 120;
const HYDRATE_TIMEOUT_MS = 3500;

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(
  promise: PromiseLike<T>,
  ms: number,
  label: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/** Resolves when `promise` settles or after `timeoutMs`, whichever comes first. */
function settleWithin(promise: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    promise.then(finish, finish);
  });
}

function assertNoError(label: string, result: any): void {
  if (result && typeof result === "object" && result.error) {
    const message = result.error.message ?? JSON.stringify(result.error);
    throw new Error(`${label}: ${message}`);
  }
}

function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin ambigüedad (sin 0,1,O,I)
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

function generateSessionId(): string {
  return `sess_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function asIsoString(value: unknown, fallback = new Date().toISOString()): string {
  if (typeof value === "string" && value.length > 0) return value;
  if (value instanceof Date) return value.toISOString();
  return fallback;
}

/* ------------------------------------------------------------------ */
/*  Persistencia en Supabase (cola ordenada, timeout acotado)         */
/* ------------------------------------------------------------------ */

let persistQueue: Promise<void> = Promise.resolve();

/**
 * Encola una escritura en Supabase. La cola preserva el orden de las
 * operaciones y reintenta una vez; quien la llama nunca espera más de
 * PERSIST_WAIT_TIMEOUT_MS para no colgar la partida si Supabase falla.
 */
function enqueuePersist(
  label: string,
  task: () => Promise<void>
): Promise<void> {
  const run = async (): Promise<void> => {
    for (let attempt = 0; attempt <= PERSIST_RETRIES; attempt++) {
      try {
        await withTimeout(task(), PERSIST_ATTEMPT_TIMEOUT_MS, label);
        return;
      } catch (err: any) {
        if (attempt === PERSIST_RETRIES) {
          const cause = err?.cause
            ? ` (${err.cause.code ?? err.cause.message ?? String(err.cause)})`
            : "";
          console.warn(
            `Supabase no disponible (${label}):`,
            `${err?.message ?? err}${cause}`
          );
          return;
        }
        await delay(PERSIST_RETRY_DELAY_MS);
      }
    }
  };

  const tracked = persistQueue.then(run, run);
  persistQueue = tracked.then(
    () => undefined,
    () => undefined
  );
  return settleWithin(tracked, PERSIST_WAIT_TIMEOUT_MS);
}

/** Espera (como máximo `timeoutMs`) a que se vacíe la cola de escrituras. */
export function flushPersistence(timeoutMs = 2000): Promise<void> {
  return settleWithin(
    persistQueue.then(
      () => undefined,
      () => undefined
    ),
    timeoutMs
  );
}

/* ------------------------------------------------------------------ */
/*  Serialización JSON-safe del estado                                */
/* ------------------------------------------------------------------ */

/** Convierte Map/Set a JSON y descarta el banco de preguntas. */
function toJsonSafe(value: unknown, depth = 0): unknown {
  if (depth > 12) return undefined;
  if (value === null || value === undefined) return value;
  const type = typeof value;
  if (type === "string" || type === "number" || type === "boolean") {
    return value;
  }
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of value.entries()) {
      out[String(key)] = toJsonSafe(item, depth + 1);
    }
    return out;
  }
  if (value instanceof Set) {
    return Array.from(value.values()).map((item) =>
      toJsonSafe(item, depth + 1)
    );
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonSafe(item, depth + 1));
  }
  if (type === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (key === "bank") continue;
      const converted = toJsonSafe(item, depth + 1);
      if (converted !== undefined) out[key] = converted;
    }
    return out;
  }
  return undefined;
}

function deserializePayload(
  minigame: Minigame,
  raw: unknown,
  tematicas?: readonly string[]
): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw ?? {};
  const payload = raw as Record<string, any>;
  const resume = payload.resume;
  const withResume = (value: Record<string, unknown>) =>
    resume !== undefined ? { ...value, resume } : value;

  if (minigame === "preguntas") {
    if (typeof payload.phase !== "string") return raw;

    const bank = filterEligibleBankByTematicas(
      loadEligibleBank(),
      tematicas
    );
    const answers = new Map<string, any>();
    if (payload.answers && typeof payload.answers === "object") {
      for (const [key, value] of Object.entries(payload.answers)) {
        answers.set(key, value);
      }
    }
    const usedQuestionIds = new Set<string>(
      Array.isArray(payload.usedQuestionIds)
        ? payload.usedQuestionIds.filter(
            (id: unknown): id is string => typeof id === "string"
          )
        : []
    );

    return withResume({
      ...payload,
      phase: payload.phase,
      currentPlayerIndex: Number(payload.currentPlayerIndex ?? 0),
      repetition: Number(payload.repetition ?? 1),
      totalRepetitions: Number(payload.totalRepetitions ?? 1),
      questionsAsked: Number(payload.questionsAsked ?? 0),
      currentQuestion: payload.currentQuestion,
      selectedTematica: payload.selectedTematica,
      selectedSubtematica: payload.selectedSubtematica,
      questionStartedAt: Number(payload.questionStartedAt ?? 0),
      timerEndsAt: payload.timerEndsAt,
      answers,
      usedQuestionIds,
      bank,
      completed: Boolean(payload.completed),
    });
  }

  if (minigame === "papa_caliente") {
    const eliminated = new Set<string>(
      Array.isArray(payload.eliminated)
        ? payload.eliminated.filter(
            (id: unknown): id is string => typeof id === "string"
          )
        : []
    );
    const roundScores = new Map<string, number>();
    if (
      payload.roundScores &&
      typeof payload.roundScores === "object" &&
      !Array.isArray(payload.roundScores)
    ) {
      for (const [key, value] of Object.entries(payload.roundScores)) {
        roundScores.set(key, Number(value ?? 0));
      }
    }
    const usedQuestionIds = new Set<string>(
      Array.isArray(payload.usedQuestionIds)
        ? payload.usedQuestionIds.filter(
            (id: unknown): id is string => typeof id === "string"
          )
        : []
    );
    return withResume({
      ...payload,
      eliminated,
      roundScores,
      usedQuestionIds,
    });
  }

  return raw;
}

function serializeGameStateForRow(gameState: GameState) {
  return {
    room_id: gameState.room_id,
    current_minigame: gameState.current_minigame,
    current_round: gameState.current_round,
    phase: gameState.phase,
    turn_order: gameState.turn_order,
    timer_ends_at: gameState.timer_ends_at ?? null,
    payload_json: toJsonSafe(gameState.payload_json) ?? {},
    updated_at: new Date().toISOString(),
  };
}

function deserializeGameState(
  row: any,
  tematicas?: readonly string[]
): GameState | null {
  if (!row) return null;
  const minigame = row.current_minigame as Minigame;
  return {
    room_id: row.room_id,
    current_minigame: minigame,
    current_round: Number(row.current_round ?? 1),
    phase: row.phase,
    turn_order: Array.isArray(row.turn_order) ? row.turn_order : [],
    timer_ends_at: row.timer_ends_at ?? undefined,
    payload_json: deserializePayload(
      minigame,
      row.payload_json,
      tematicas
    ) as Record<string, unknown>,
  };
}

function roomRow(room: Room) {
  return {
    id: room.id,
    code: room.code,
    host_id: room.host_id,
    is_private: room.is_private,
    max_players: room.max_players,
    config_json: room.config,
    status: room.status,
    created_at: room.created_at,
  };
}

function playerRow(player: RoomPlayer) {
  return {
    room_id: player.room_id,
    session_id: player.session_id,
    joined_at: player.joined_at,
    is_host: player.is_host,
  };
}

function sessionRow(session: UserSession) {
  return {
    id: session.id,
    nickname: session.nickname,
    avatar_id: session.avatar_id,
    socket_id: session.socket_id ?? null,
    room_id: session.room_id ?? null,
    connected: session.connected,
    score: session.score ?? 0,
    updated_at: new Date().toISOString(),
  };
}

function enqueueRoomUpsert(room: Room): Promise<void> {
  const row = roomRow(room);
  return enqueuePersist("rooms.upsert", async () => {
    assertNoError(
      "rooms.upsert",
      await supabase.from("rooms").upsert(row, { onConflict: "id" })
    );
  });
}

function enqueueRoomAndGameState(
  room: Room,
  gameState: GameState | null
): Promise<void> {
  const row = roomRow(room);
  const gameStateRow = gameState ? serializeGameStateForRow(gameState) : null;
  return enqueuePersist("room_state.persist", async () => {
    const results = await Promise.all([
      supabase.from("rooms").upsert(row, { onConflict: "id" }),
      gameStateRow
        ? supabase
            .from("game_state")
            .upsert(gameStateRow, { onConflict: "room_id" })
        : supabase.from("game_state").delete().eq("room_id", room.id),
    ]);
    results.forEach((result) => assertNoError("room_state.persist", result));
  });
}

export function persistRoom(roomId: RoomId): Promise<void> {
  const memory = rooms.get(roomId);
  if (!memory) return Promise.resolve();
  return enqueueRoomUpsert(memory.room);
}

export function persistGameState(roomId: RoomId): Promise<void> {
  const memory = rooms.get(roomId);
  if (!memory) return Promise.resolve();
  if (!memory.gameState) {
    return enqueuePersist("game_state.delete", async () => {
      assertNoError(
        "game_state.delete",
        await supabase.from("game_state").delete().eq("room_id", roomId)
      );
    });
  }
  const row = serializeGameStateForRow(memory.gameState);
  return enqueuePersist("game_state.upsert", async () => {
    assertNoError(
      "game_state.upsert",
      await supabase.from("game_state").upsert(row, { onConflict: "room_id" })
    );
  });
}

export function persistRoomAndGameState(roomId: RoomId): Promise<void> {
  const memory = rooms.get(roomId);
  if (!memory) return Promise.resolve();
  return enqueueRoomAndGameState(memory.room, memory.gameState);
}

export function persistSessionConnected(
  sessionId: SessionId,
  socketId: string
): Promise<void> {
  return enqueuePersist("users_session.online", async () => {
    assertNoError(
      "users_session.online",
      await supabase
        .from("users_session")
        .update({
          socket_id: socketId,
          connected: true,
          updated_at: new Date().toISOString(),
        })
        .eq("id", sessionId)
    );
  });
}

export function persistSessionOffline(sessionId: SessionId): Promise<void> {
  return enqueuePersist("users_session.offline", async () => {
    assertNoError(
      "users_session.offline",
      await supabase
        .from("users_session")
        .update({
          connected: false,
          socket_id: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", sessionId)
    );
  });
}

/* ------------------------------------------------------------------ */
/*  Memoria en RAM (caché rápida de la sala)                          */
/* ------------------------------------------------------------------ */

export interface RoomMemory {
  room: Room;
  players: Map<SessionId, RoomPlayer>;
  gameState: GameState | null;
  scores: Map<string, Score>; // key: sessionId:minigame
  needsResume?: boolean;
  // Batallón: inventario de power-ups por session_id. Vive durante toda la
  // partida (entre minijuegos) y se limpia al iniciar una nueva (startGame).
  batallonInventory?: Map<string, PowerUpInventory>;
}

export const rooms = new Map<RoomId, RoomMemory>();

/* ------------------------------------------------------------------ */
/*  Sesión de usuario                                                 */
/* ------------------------------------------------------------------ */

export async function fetchUserSession(
  sessionId: SessionId
): Promise<UserSession | null> {
  try {
    const result = await withTimeout(
      Promise.resolve(
        supabase
          .from("users_session")
          .select("*")
          .eq("id", sessionId)
          .maybeSingle()
      ),
      HYDRATE_TIMEOUT_MS,
      "users_session.select"
    );
    assertNoError("users_session.select", result);
    const row: any = (result as any).data;
    if (!row) return null;
    return {
      id: row.id,
      nickname: row.nickname,
      avatar_id: row.avatar_id,
      socket_id: row.socket_id ?? undefined,
      room_id: row.room_id ?? undefined,
      connected: Boolean(row.connected),
      score: Number(row.score ?? 0),
    };
  } catch (err: any) {
    console.warn(
      "No se pudo leer la sesión desde Supabase:",
      err?.message ?? err
    );
    // Distinguish transient Supabase failures from a missing session so the
    // client can retry during a server restart instead of resetting to menu.
    throw new Error("No se pudo leer la sesión");
  }
}

/* ------------------------------------------------------------------ */
/*  Hidratación desde Supabase                                        */
/* ------------------------------------------------------------------ */

const hydrationInFlight = new Map<string, Promise<RoomMemory | null>>();

function parseRoomConfig(raw: unknown): RoomConfig {
  const parsed = RoomConfigSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  console.warn("[hydrate] config_json inválido; se usa config por defecto");
  return {
    repeticiones: {
      preguntas: 5,
      impostor: 0,
      respuestas_locas: 0,
      combostreak: 0,
      papa_caliente: 1,
      casino: 0,
    },
    modo: "clasico",
    orden: ["preguntas", "papa_caliente"],
  };
}

function runHydration(
  key: string,
  loader: () => Promise<RoomMemory | null>
): Promise<RoomMemory | null> {
  const inflight = hydrationInFlight.get(key);
  if (inflight) return inflight;

  const promise = (async () => {
    try {
      return await withTimeout(loader(), HYDRATE_TIMEOUT_MS, `hydrate ${key}`);
    } catch (err: any) {
      console.warn(
        "No se pudo hidratar la sala desde Supabase:",
        err?.message ?? err
      );
      return null;
    } finally {
      hydrationInFlight.delete(key);
    }
  })();

  hydrationInFlight.set(key, promise);
  return promise;
}

async function hydrateFromRoomRow(row: any): Promise<RoomMemory | null> {
  const roomId = row.id as RoomId;
  const existing = rooms.get(roomId);
  if (existing) return existing;

  const [playersRes, gameStateRes, scoresRes] = await Promise.all([
    supabase.from("room_players").select("*").eq("room_id", roomId),
    supabase
      .from("game_state")
      .select("*")
      .eq("room_id", roomId)
      .maybeSingle(),
    supabase.from("scores").select("*").eq("room_id", roomId),
  ]);
  assertNoError("room_players.select", playersRes);
  assertNoError("game_state.select", gameStateRes);
  assertNoError("scores.select", scoresRes);

  const playerRows: any[] = (playersRes as any).data ?? [];
  const sessionIds = playerRows
    .map((player) => player.session_id)
    .filter((id): id is string => typeof id === "string");

  let sessionRows: any[] = [];
  if (sessionIds.length > 0) {
    const sessionsRes = await supabase
      .from("users_session")
      .select("*")
      .in("id", sessionIds);
    assertNoError("users_session.select", sessionsRes);
    sessionRows = (sessionsRes as any).data ?? [];
  }

  const status = row.status as Room["status"];
  if (status === "closed") return null;

  const room: Room = {
    id: roomId,
    code: row.code,
    host_id: row.host_id,
    is_private: Boolean(row.is_private),
    max_players: Number(row.max_players ?? 10),
    config: parseRoomConfig(row.config_json),
    status,
    created_at: asIsoString(row.created_at),
  };

  const sessionById = new Map<string, any>();
  for (const session of sessionRows) {
    sessionById.set(session.id, session);
  }

  const players = new Map<SessionId, RoomPlayer>();
  for (const rowPlayer of playerRows) {
    const session = sessionById.get(rowPlayer.session_id);
    if (!session) continue;
    players.set(rowPlayer.session_id, {
      room_id: roomId,
      session_id: rowPlayer.session_id,
      nickname: session.nickname,
      avatar_id: session.avatar_id,
      is_host: Boolean(rowPlayer.is_host) || rowPlayer.session_id === room.host_id,
      joined_at: asIsoString(rowPlayer.joined_at),
    });
  }

  if (players.size === 0) return null;

  let roomChanged = false;
  if (!players.has(room.host_id)) {
    const remaining = Array.from(players.values());
    const newHost = remaining[Math.floor(Math.random() * remaining.length)];
    room.host_id = newHost.session_id;
    roomChanged = true;
  }
  players.forEach((player) => {
    const shouldBeHost = player.session_id === room.host_id;
    if (player.is_host !== shouldBeHost) {
      player.is_host = shouldBeHost;
      roomChanged = true;
    }
  });

  const scores = new Map<string, Score>();
  for (const scoreRow of (scoresRes as any).data ?? []) {
    if (!players.has(scoreRow.session_id)) continue;
    const minigame = scoreRow.minigame as Minigame;
    scores.set(`${scoreRow.session_id}:${minigame}`, {
      room_id: roomId,
      session_id: scoreRow.session_id,
      minigame,
      points: Number(scoreRow.points ?? 0),
      updated_at: asIsoString(scoreRow.updated_at),
    });
  }

  let gameState = deserializeGameState(
    (gameStateRes as any).data,
    room.config.tematicas
  );
  let needsResume = false;
  let gameStateChanged = false;

  if (room.status === "lobby") {
    if (gameState) {
      gameState = null;
      gameStateChanged = true;
    }
  } else if (room.status === "countdown") {
    room.status = "lobby";
    gameState = null;
    roomChanged = true;
    gameStateChanged = true;
  } else if (room.status === "playing") {
    const resumableMinigames = new Set<string>([
      "preguntas",
      "impostor",
      "respuestas_locas",
      "combostreak",
      "papa_caliente",
      "casino",
    ]);
    const resumable =
      Boolean(gameState) &&
      resumableMinigames.has(String(gameState?.current_minigame ?? "")) &&
      players.size > 0;
    if (resumable) {
      needsResume = true;
    } else {
      // Cannot safely resume this minigame: return to lobby keeping scores.
      room.status = "lobby";
      gameState = null;
      roomChanged = true;
      gameStateChanged = true;
    }
  }

  // Batallón: restaurar inventario espejado en payload_json, si existe.
  let batallonInventory: RoomMemory["batallonInventory"];
  const rawInventory = (gameState?.payload_json as any)?.powerUpInventory;
  if (rawInventory && typeof rawInventory === "object") {
    batallonInventory = new Map();
    for (const [sid, inv] of Object.entries(rawInventory)) {
      if (players.has(sid)) batallonInventory.set(sid, inv as any);
    }
  }

  const memory: RoomMemory = {
    room,
    players,
    gameState,
    scores,
    needsResume,
    batallonInventory,
  };
  rooms.set(roomId, memory);

  if (roomChanged || gameStateChanged) {
    const roomData = roomRow(room);
    const gameStateData = gameState
      ? serializeGameStateForRow(gameState)
      : null;
    const playerRowsOut = Array.from(players.values()).map(playerRow);
    void enqueuePersist("room.hydrateNormalize", async () => {
      const results = await Promise.all([
        supabase.from("rooms").upsert(roomData, { onConflict: "id" }),
        gameStateData
          ? supabase
              .from("game_state")
              .upsert(gameStateData, { onConflict: "room_id" })
          : supabase.from("game_state").delete().eq("room_id", roomId),
        supabase
          .from("room_players")
          .upsert(playerRowsOut, { onConflict: "room_id,session_id" }),
      ]);
      results.forEach((result) =>
        assertNoError("room.hydrateNormalize", result)
      );
    });
  }

  return memory;
}

export function hydrateRoomById(roomId: RoomId): Promise<RoomMemory | null> {
  const existing = rooms.get(roomId);
  if (existing) return Promise.resolve(existing);
  return runHydration(`id:${roomId}`, async () => {
    const result = await supabase
      .from("rooms")
      .select("*")
      .eq("id", roomId)
      .maybeSingle();
    assertNoError("rooms.select", result);
    const row: any = (result as any).data;
    if (!row) return null;
    const already = rooms.get(row.id as RoomId);
    if (already) return already;
    return hydrateFromRoomRow(row);
  });
}

export function hydrateRoomByCode(code: string): Promise<RoomMemory | null> {
  const existing = getRoomByCode(code);
  if (existing) return Promise.resolve(existing);
  return runHydration(`code:${code}`, async () => {
    const result = await supabase
      .from("rooms")
      .select("*")
      .eq("code", code)
      .maybeSingle();
    assertNoError("rooms.select", result);
    const row: any = (result as any).data;
    if (!row) return null;
    const already = rooms.get(row.id as RoomId);
    if (already) return already;
    return hydrateFromRoomRow(row);
  });
}

/* ------------------------------------------------------------------ */
/*  Validación de config de sala                                      */
/* ------------------------------------------------------------------ */

// Minijuegos con flujo implementado en el servidor. `muerte_subita` existe en
// el enum compartido pero todavía no tiene implementación, así que no se
// permite en el orden de una partida.
const PLAYABLE_MINIGAMES: ReadonlySet<Minigame> = new Set<Minigame>([
  "preguntas",
  "papa_caliente",
  "combostreak",
  "respuestas_locas",
  "impostor",
  "casino",
]);

/**
 * Reglas del `orden`: sin duplicados y solo minijuegos implementados.
 * Duplicados hacen que `advanceAfterLeaderboard` (orden.indexOf) bucee en el
 * mismo minijuego; un minijuego no implementado deja la sala colgada en
 * startGame/startMinigameFlow. El orden y la presencia de cada minijuego son
 * libres (el host decide qué juega y en qué orden).
 */
function assertValidOrden(config: RoomConfig): void {
  if (new Set(config.orden).size !== config.orden.length) {
    throw new Error("El orden no puede repetir minijuegos");
  }
  for (const minigame of config.orden) {
    if (!PLAYABLE_MINIGAMES.has(minigame)) {
      throw new Error(`Minijuego no disponible: ${minigame}`);
    }
  }
}

function assertValidTematicas(config: RoomConfig): void {
  if (!config.tematicas) return;
  if (new Set(config.tematicas).size !== config.tematicas.length) {
    throw new Error("Las categorías no pueden repetirse");
  }
  const available = new Set(loadEligibleBank().tematicas);
  for (const tematica of config.tematicas) {
    if (!available.has(tematica)) {
      throw new Error(`Categoría no disponible: ${tematica}`);
    }
  }
}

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
  assertValidOrden(config);
  assertValidTematicas(config);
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

  const memory: RoomMemory = {
    room,
    players: new Map([[sessionId, player]]),
    gameState: null,
    scores: new Map(),
  };
  rooms.set(roomId, memory);

  await enqueuePersist("room.create", async () => {
    const results = await Promise.all([
      supabase.from("rooms").upsert(roomRow(room), { onConflict: "id" }),
      supabase
        .from("room_players")
        .upsert(playerRow(player), { onConflict: "room_id,session_id" }),
      supabase
        .from("users_session")
        .upsert(sessionRow(session), { onConflict: "id" }),
    ]);
    results.forEach((result) => assertNoError("room.create", result));
  });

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
  // RAM first (runtime source of truth), then hydrate from Supabase.
  let memory: RoomMemory | null | undefined = getRoomByCode(code);
  if (!memory) {
    memory = await hydrateRoomByCode(code);
  }

  if (!memory) {
    throw new Error("Sala no encontrada");
  }

  const room = memory.room;

  // Validar estado
  if (room.status !== "lobby") {
    throw new Error("La partida ya comenzó");
  }

  // Validar capacidad
  if (memory.players.size >= room.max_players) {
    throw new Error("Sala llena");
  }

  // Validar nickname duplicado (case-insensitive)
  const existingNicknames = Array.from(memory.players.values()).map((p) =>
    p.nickname.toLowerCase()
  );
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

  memory.players.set(sessionId, player);

  await enqueuePersist("room.join", async () => {
    const results = await Promise.all([
      supabase
        .from("room_players")
        .upsert(playerRow(player), { onConflict: "room_id,session_id" }),
      supabase
        .from("users_session")
        .upsert(sessionRow(session), { onConflict: "id" }),
    ]);
    results.forEach((result) => assertNoError("room.join", result));
  });

  return {
    room,
    session,
    player,
    players: Array.from(memory.players.values()),
  };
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

export interface LeaveRoomResult {
  roomId: RoomId;
  sessionId: SessionId;
  remaining: RoomPlayer[];
  hostId: SessionId | null;
  newHostId: SessionId | null;
  comboActiveLeft: boolean;
  respuestasPlayerLeft: boolean;
  impostorPlayerLeft: boolean;
  preguntasActiveLeft: boolean;
  papaHolderLeft: boolean;
  casinoActiveLeft: boolean;
  casinoVotingLeft: boolean;
}

/** Jugador activo de Preguntas (turn_order[currentPlayerIndex]) o null. */
function getPreguntasActivePlayerId(gameState: GameState): string | null {
  const payload = gameState.payload_json as any;
  if (!payload || typeof payload !== "object") return null;
  const idx = payload.currentPlayerIndex;
  if (typeof idx !== "number") return null;
  return gameState.turn_order[idx] ?? null;
}

/** Holder actual de Papa caliente (passOrder[currentHolderIndex]) o null. */
function getPapaHolderPlayerId(gameState: GameState): string | null {
  const payload = gameState.payload_json as any;
  if (
    !payload ||
    typeof payload !== "object" ||
    !Array.isArray(payload.passOrder)
  ) {
    return null;
  }
  const idx = payload.currentHolderIndex;
  if (typeof idx !== "number") return null;
  return payload.passOrder[idx] ?? null;
}

/** Quita al jugador del estado de partida en curso sin romper turnos/índices. */
function removeFromGameState(gameState: GameState, sessionId: SessionId): void {
  const turnOrder = gameState.turn_order;
  const removedIndex = turnOrder.indexOf(sessionId);
  if (removedIndex !== -1) {
    turnOrder.splice(removedIndex, 1);
  }

  const payload = gameState.payload_json as any;
  if (!payload || typeof payload !== "object") return;

  // ComboStreak: hay una entrada por ronda en roundOrder; el índice actual
  // debe seguir apuntando a la misma ronda pendiente tras filtrar al que sale.
  if (Array.isArray(payload.roundOrder)) {
    const roundIndex = Number.isFinite(payload.roundIndex)
      ? Math.max(0, Math.floor(payload.roundIndex))
      : 0;
    let removedBefore = 0;
    for (let i = 0; i < roundIndex && i < payload.roundOrder.length; i++) {
      if (payload.roundOrder[i] === sessionId) removedBefore++;
    }
    payload.roundOrder = payload.roundOrder.filter(
      (id: unknown) => id !== sessionId
    );
    payload.roundIndex = Math.max(0, roundIndex - removedBefore);
    payload.totalRounds = payload.roundOrder.length;
  }

  // Casino: hay una entrada por turno en turnOrder; el índice actual debe
  // seguir apuntando a la misma ronda pendiente tras filtrar al que sale.
  if (Array.isArray(payload.turnOrder) && typeof payload.turnIndex === "number") {
    const turnIndex = Number.isFinite(payload.turnIndex)
      ? Math.max(0, Math.floor(payload.turnIndex))
      : 0;
    let removedBefore = 0;
    for (let i = 0; i < turnIndex && i < payload.turnOrder.length; i++) {
      if (payload.turnOrder[i] === sessionId) removedBefore++;
    }
    payload.turnOrder = payload.turnOrder.filter(
      (id: unknown) => id !== sessionId
    );
    payload.turnIndex = Math.max(0, turnIndex - removedBefore);
  }
  if (
    payload.coinsByPlayer &&
    typeof payload.coinsByPlayer === "object" &&
    !Array.isArray(payload.coinsByPlayer)
  ) {
    delete payload.coinsByPlayer[sessionId];
  }
  if (
    payload.votes &&
    typeof payload.votes === "object" &&
    !Array.isArray(payload.votes)
  ) {
    delete payload.votes[sessionId];
  }

  // Respuestas locas: limpiar la respuesta y el voto del jugador que sale.
  if (
    payload.answers &&
    typeof payload.answers === "object" &&
    !(payload.answers instanceof Map) &&
    !Array.isArray(payload.answers)
  ) {
    if (Object.prototype.hasOwnProperty.call(payload.answers, sessionId)) {
      delete payload.answers[sessionId];
    }
    if (payload.answerIds && typeof payload.answerIds === "object") {
      delete payload.answerIds[sessionId];
    }
    if (Array.isArray(payload.ballot)) {
      const removedIds = new Set(
        payload.ballot
          .filter((entry: any) => entry?.playerId === sessionId)
          .map((entry: any) => entry.id)
      );
      payload.ballot = payload.ballot.filter(
        (entry: any) => entry?.playerId !== sessionId
      );
      if (payload.votes && typeof payload.votes === "object") {
        delete payload.votes[sessionId];
        for (const [voterId, targetId] of Object.entries(payload.votes)) {
          if (removedIds.has(targetId)) delete payload.votes[voterId];
        }
      }
    }
    if (payload.totalVotes && typeof payload.totalVotes === "object") {
      delete payload.totalVotes[sessionId];
    }
  }

  // Impostor: limpiar respuesta y voto del jugador que sale, votos hacia él
  // y sacarlo de la lista de jugadores vivos.
  if (gameState.current_minigame === "impostor") {
    if (Array.isArray(payload.aliveIds)) {
      payload.aliveIds = payload.aliveIds.filter(
        (id: unknown) => id !== sessionId
      );
    }
    if (
      payload.answers &&
      typeof payload.answers === "object" &&
      !Array.isArray(payload.answers) &&
      !(payload.answers instanceof Map)
    ) {
      delete payload.answers[sessionId];
    }
    if (
      payload.votes &&
      typeof payload.votes === "object" &&
      !Array.isArray(payload.votes)
    ) {
      delete payload.votes[sessionId];
      for (const [voterId, targetId] of Object.entries(payload.votes)) {
        if (targetId === sessionId) delete payload.votes[voterId];
      }
    }
  }

  // Preguntas: índice del jugador activo dentro de turn_order.
  // Sólo se decrementa cuando sale un jugador ANTERIOR al activo. Si sale el
  // propio jugador activo, el índice queda igual y tras el splice apunta al
  // SIGUIENTE jugador (el turno le pasa a él), no al anterior.
  if (typeof payload.currentPlayerIndex === "number") {
    if (turnOrder.length === 0) {
      payload.currentPlayerIndex = 0;
    } else {
      if (removedIndex !== -1 && removedIndex < payload.currentPlayerIndex) {
        payload.currentPlayerIndex = Math.max(0, payload.currentPlayerIndex - 1);
      }
      payload.currentPlayerIndex = Math.min(
        payload.currentPlayerIndex,
        turnOrder.length - 1
      );
    }
  }

  // Papa caliente: orden de pase, holder actual y eliminatoria
  if (Array.isArray(payload.passOrder) && payload.passOrder.includes(sessionId)) {
    const passIndex = payload.passOrder.indexOf(sessionId);
    const holderId = payload.passOrder[payload.currentHolderIndex];
    payload.passOrder = payload.passOrder.filter(
      (id: string) => id !== sessionId
    );
    if (payload.passOrder.length === 0) {
      payload.currentHolderIndex = 0;
    } else if (holderId === sessionId) {
      payload.currentHolderIndex = Math.min(
        passIndex,
        payload.passOrder.length - 1
      );
    } else if (passIndex <= payload.currentHolderIndex) {
      payload.currentHolderIndex = Math.max(0, payload.currentHolderIndex - 1);
    }
    payload.currentHolderIndex = Math.min(
      payload.currentHolderIndex,
      payload.passOrder.length - 1
    );
  }
  if (payload.eliminated instanceof Set) payload.eliminated.delete(sessionId);
  if (payload.roundScores instanceof Map) payload.roundScores.delete(sessionId);
  if (payload.answers instanceof Map) payload.answers.delete(sessionId);
}

export function leaveRoom(sessionId: SessionId): LeaveRoomResult | null {
  for (const [roomId, memory] of rooms.entries()) {
    if (!memory.players.has(sessionId)) continue;

    const comboActiveLeft =
      memory.gameState?.current_minigame === "combostreak" &&
      (memory.gameState.payload_json as any)?.activePlayerId === sessionId;
    const respuestasPlayerLeft =
      memory.gameState?.current_minigame === "respuestas_locas";
    const impostorPlayerLeft =
      memory.gameState?.current_minigame === "impostor";
    // Preguntas / Papa caliente: importa que se haya ido al jugador ACTIVO o al
    // holder (no a un espectador), así el handler sólo re-emite cuando toca.
    const preguntasActiveLeft =
      memory.gameState != null &&
      memory.gameState.current_minigame === "preguntas" &&
      getPreguntasActivePlayerId(memory.gameState) === sessionId;
    const papaHolderLeft =
      memory.gameState != null &&
      memory.gameState.current_minigame === "papa_caliente" &&
      getPapaHolderPlayerId(memory.gameState) === sessionId;
    const casinoActiveLeft =
      memory.gameState?.current_minigame === "casino" &&
      (memory.gameState.payload_json as any)?.activePlayerId === sessionId;
    const casinoVotingLeft =
      memory.gameState?.current_minigame === "casino" &&
      (memory.gameState.payload_json as any)?.phase === "voting";

    memory.players.delete(sessionId);
    // Limpiar inventario de Batallón del jugador que se fue.
    memory.batallonInventory?.delete(sessionId);
    // Limpiar puntajes del jugador que se fue
    for (const key of Array.from(memory.scores.keys())) {
      if (key.startsWith(`${sessionId}:`)) memory.scores.delete(key);
    }

    let newHostId: SessionId | null = null;

    // Si se fue el host, un jugador restante al azar pasa a ser anfitrión
    if (memory.room.host_id === sessionId) {
      const remainingForHost = Array.from(memory.players.values());
      if (remainingForHost.length > 0) {
        const newHost =
          remainingForHost[Math.floor(Math.random() * remainingForHost.length)];
        memory.room.host_id = newHost.session_id;
        newHostId = newHost.session_id;
        memory.players.forEach((p) => {
          p.is_host = p.session_id === newHost.session_id;
        });
      }
    }

    if (memory.gameState) {
      removeFromGameState(memory.gameState, sessionId);
    }

    const remaining = Array.from(memory.players.values());
    const now = new Date().toISOString();

    if (remaining.length === 0) {
      memory.room.status = "closed";
      const closedRoom = memory.room;
      rooms.delete(roomId);
      void enqueuePersist("room.close", async () => {
        const results = await Promise.all([
          supabase.from("room_players").delete().eq("room_id", roomId),
          supabase.from("scores").delete().eq("room_id", roomId),
          supabase.from("game_state").delete().eq("room_id", roomId),
          supabase
            .from("rooms")
            .upsert(roomRow(closedRoom), { onConflict: "id" }),
          supabase
            .from("users_session")
            .update({
              room_id: null,
              connected: false,
              socket_id: null,
              updated_at: now,
            })
            .eq("id", sessionId),
        ]);
        results.forEach((result) => assertNoError("room.close", result));
      });
      return {
        roomId,
        sessionId,
        remaining: [],
        hostId: null,
        newHostId: null,
        comboActiveLeft,
        respuestasPlayerLeft,
        impostorPlayerLeft,
        preguntasActiveLeft,
        papaHolderLeft,
        casinoActiveLeft,
        casinoVotingLeft,
      };
    }

    const roomData = roomRow(memory.room);
    const gameStateData = memory.gameState
      ? serializeGameStateForRow(memory.gameState)
      : null;
    const remainingRows = remaining.map(playerRow);
    void enqueuePersist("room.leave", async () => {
      const results = await Promise.all([
        supabase
          .from("room_players")
          .delete()
          .eq("room_id", roomId)
          .eq("session_id", sessionId),
        supabase
          .from("scores")
          .delete()
          .eq("room_id", roomId)
          .eq("session_id", sessionId),
        supabase
          .from("users_session")
          .update({
            room_id: null,
            connected: false,
            socket_id: null,
            updated_at: now,
          })
          .eq("id", sessionId),
        supabase.from("rooms").upsert(roomData, { onConflict: "id" }),
        gameStateData
          ? supabase
              .from("game_state")
              .upsert(gameStateData, { onConflict: "room_id" })
          : supabase.from("game_state").delete().eq("room_id", roomId),
        supabase
          .from("room_players")
          .upsert(remainingRows, { onConflict: "room_id,session_id" }),
      ]);
      results.forEach((result) => assertNoError("room.leave", result));
    });

    return {
      roomId,
      sessionId,
      remaining,
      hostId: memory.room.host_id,
      newHostId,
      comboActiveLeft,
      respuestasPlayerLeft,
      impostorPlayerLeft,
      preguntasActiveLeft,
      papaHolderLeft,
      casinoActiveLeft,
      casinoVotingLeft,
    };
  }

  return null;
}

/* ------------------------------------------------------------------ */
/*  Revancha: quedan solo los jugadores que aceptaron                 */
/* ------------------------------------------------------------------ */

export interface ResolveRematchResult {
  room: Room;
  players: RoomPlayer[];
  hostId: SessionId;
  enoughPlayers: boolean;
}

export async function resolveRematch(
  roomId: RoomId,
  readySessionIds: SessionId[]
): Promise<ResolveRematchResult | null> {
  const memory = rooms.get(roomId);
  if (!memory) return null;

  const ready = new Set(readySessionIds);
  const removedIds: SessionId[] = [];
  for (const sessionId of Array.from(memory.players.keys())) {
    if (!ready.has(sessionId)) {
      memory.players.delete(sessionId);
      removedIds.push(sessionId);
    }
  }

  memory.scores.clear();
  memory.gameState = null;

  let remaining = Array.from(memory.players.values());
  const now = new Date().toISOString();

  if (remaining.length === 0) {
    memory.room.status = "closed";
    const closedRoom = memory.room;
    rooms.delete(roomId);
    await enqueuePersist("room.rematchClose", async () => {
      const results = await Promise.all([
        supabase.from("room_players").delete().eq("room_id", roomId),
        supabase.from("scores").delete().eq("room_id", roomId),
        supabase.from("game_state").delete().eq("room_id", roomId),
        supabase
          .from("rooms")
          .upsert(roomRow(closedRoom), { onConflict: "id" }),
        removedIds.length > 0
          ? supabase
              .from("users_session")
              .update({
                room_id: null,
                connected: false,
                socket_id: null,
                updated_at: now,
              })
              .in("id", removedIds)
          : Promise.resolve({ error: null }),
      ]);
      results.forEach((result) => assertNoError("room.rematchClose", result));
    });
    return null;
  }

  // Si el host no vuelve, se elige un host al azar entre los que quedan.
  if (!memory.players.has(memory.room.host_id)) {
    const newHost = remaining[Math.floor(Math.random() * remaining.length)];
    memory.room.host_id = newHost.session_id;
    memory.players.forEach((p) => {
      p.is_host = p.session_id === newHost.session_id;
    });
  } else {
    memory.players.forEach((p) => {
      p.is_host = p.session_id === memory.room.host_id;
    });
  }

  memory.room.status = "lobby";
  remaining = Array.from(memory.players.values());

  const roomData = roomRow(memory.room);
  const remainingRows = remaining.map(playerRow);
  await enqueuePersist("room.rematch", async () => {
    const results = await Promise.all([
      supabase.from("scores").delete().eq("room_id", roomId),
      supabase.from("game_state").delete().eq("room_id", roomId),
      supabase.from("rooms").upsert(roomData, { onConflict: "id" }),
      supabase
        .from("room_players")
        .upsert(remainingRows, { onConflict: "room_id,session_id" }),
      removedIds.length > 0
        ? supabase
            .from("room_players")
            .delete()
            .eq("room_id", roomId)
            .in("session_id", removedIds)
        : Promise.resolve({ error: null }),
      removedIds.length > 0
        ? supabase
            .from("users_session")
            .update({
              room_id: null,
              connected: false,
              socket_id: null,
              updated_at: now,
            })
            .in("id", removedIds)
        : Promise.resolve({ error: null }),
    ]);
    results.forEach((result) => assertNoError("room.rematch", result));
  });

  return {
    room: memory.room,
    players: remaining,
    hostId: memory.room.host_id,
    enoughPlayers: remaining.length >= 3,
  };
}

/* ------------------------------------------------------------------ */
/*  Actualizar configuración                                          */
/* ------------------------------------------------------------------ */

export async function updateRoomConfig(
  roomId: RoomId,
  config: RoomConfig
): Promise<boolean> {
  const memory = rooms.get(roomId);
  if (!memory || memory.room.status !== "lobby") return false;

  // Validar reglas del config
  assertValidOrden(config);
  assertValidTematicas(config);

  memory.room.config = config;
  await enqueueRoomUpsert(memory.room);
  return true;
}

/* ------------------------------------------------------------------ */
/*  Iniciar cuenta regresiva                                          */
/* ------------------------------------------------------------------ */

export async function startCountdown(roomId: RoomId): Promise<boolean> {
  const memory = rooms.get(roomId);
  if (!memory || memory.room.status !== "lobby") return false;
  if (memory.players.size < 3) return false;

  memory.room.status = "countdown";
  await enqueueRoomUpsert(memory.room);
  return true;
}

/* ------------------------------------------------------------------ */
/*  Iniciar partida                                                   */
/* ------------------------------------------------------------------ */

export async function startGame(roomId: RoomId): Promise<GameState | null> {
  const memory = rooms.get(roomId);
  if (!memory || memory.room.status !== "countdown") return null;

  // Orden de turnos sorteado (Fisher-Yates) al iniciar la partida.
  const turnOrder = Array.from(memory.players.keys());
  for (let i = turnOrder.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [turnOrder[i], turnOrder[j]] = [turnOrder[j], turnOrder[i]];
  }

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
  memory.needsResume = false;
  // Partida nueva (o revancha): el inventario de Batallón no persiste.
  memory.batallonInventory = undefined;

  await enqueueRoomAndGameState(memory.room, memory.gameState);

  return gameState;
}

/* ------------------------------------------------------------------ */
/*  Obtener salas públicas para listado                               */
/* ------------------------------------------------------------------ */

export async function getPublicRooms(): Promise<Room[]> {
  const result = await supabase
    .from("rooms")
    .select("*")
    .eq("is_private", false)
    .eq("status", "lobby")
    .order("created_at", { ascending: false });
  assertNoError("rooms.select", result);

  const rows: any[] = (result as any).data ?? [];
  return rows.map((row) => ({
    id: row.id as RoomId,
    code: row.code,
    host_id: row.host_id,
    is_private: Boolean(row.is_private),
    max_players: Number(row.max_players ?? 10),
    config: parseRoomConfig(row.config_json),
    status: row.status as Room["status"],
    created_at: asIsoString(row.created_at),
  }));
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
  const now = new Date().toISOString();
  const memory = rooms.get(roomId);
  let totalPoints = points;

  if (memory) {
    const key = `${sessionId}:${minigame}`;
    const existing = memory.scores.get(key);
    if (existing) {
      existing.points += points;
      existing.updated_at = now;
      memory.scores.set(key, existing);
      totalPoints = existing.points;
    } else {
      memory.scores.set(key, {
        room_id: roomId,
        session_id: sessionId,
        minigame,
        points,
        updated_at: now,
      });
      totalPoints = points;
    }
  }

  await enqueuePersist("scores.upsert", async () => {
    assertNoError(
      "scores.upsert",
      await supabase.from("scores").upsert(
        {
          room_id: roomId,
          session_id: sessionId,
          minigame,
          points: totalPoints,
          updated_at: now,
        },
        { onConflict: "room_id,session_id,minigame" }
      )
    );
  });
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
  const playerTotals = new Map<
    SessionId,
    { nickname: string; avatar_id: string; score: number }
  >();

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

  const sorted = Array.from(playerTotals.values()).sort(
    (a, b) => b.score - a.score
  );

  return sorted.map((p, i) => ({
    nickname: p.nickname,
    avatar_id: p.avatar_id,
    score: p.score,
    rank: i + 1,
  }));
}
