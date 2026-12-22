import { io, Socket } from "socket.io-client";
import { useStore } from "../store";

let socket: Socket | null = null;
let lifecycleBound = false;
// Increments on every socket connect/disconnect so late acks or retry timers
// from a previous connection attempt are ignored.
let connectionEpoch = 0;
let reconnectInFlightEpoch: number | null = null;
let reconnectRetryTimer: ReturnType<typeof setTimeout> | null = null;

const CLIENT_BUILD_ID =
  typeof __APP_BUILD_ID__ !== "undefined" && __APP_BUILD_ID__
    ? String(__APP_BUILD_ID__)
    : "dev";

const RECONNECT_RETRY_DELAY_MS = 1000;

function clearReconnectRetry(): void {
  if (reconnectRetryTimer) {
    clearTimeout(reconnectRetryTimer);
    reconnectRetryTimer = null;
  }
}

function scheduleReconnectRetry(target: Socket, epoch: number): void {
  if (reconnectRetryTimer) return;
  reconnectRetryTimer = setTimeout(() => {
    reconnectRetryTimer = null;
    if (
      socket === target &&
      target.connected &&
      connectionEpoch === epoch
    ) {
      void attemptReconnect(target);
    }
  }, RECONNECT_RETRY_DELAY_MS);
}

function maybeAutoReloadForVersionMismatch(serverBuild: string): void {
  const phase = useStore.getState().phase;
  const canAutoReload =
    phase === "menu" ||
    phase === "creating" ||
    phase === "joining" ||
    phase === "lobby";
  if (!canAutoReload) return;
  if (typeof window === "undefined" || typeof sessionStorage === "undefined") {
    return;
  }
  const key = `wq-version-reload:${serverBuild || "unknown"}`;
  try {
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, String(Date.now()));
  } catch {
    return;
  }
  window.location.reload();
}

function serverBaseUrl(): string {
  return (import.meta.env.VITE_SOCKET_URL || "http://localhost:4000").replace(
    /\/$/,
    ""
  );
}

function emitWithAck(
  target: Socket,
  event: string,
  payload: any,
  timeoutMs = 6000
): Promise<any> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(null);
    }, timeoutMs);
    target.emit(event as any, payload, (res: any) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(res);
    });
  });
}

function applyReconnectState(res: any): void {
  const st = useStore.getState();
  st.setServerRestarting(false);
  st.setConnectionStatus("connected");

  if (res.session) {
    st.setSession({
      id: res.session.id,
      nickname: res.session.nickname,
      avatar_id: res.session.avatar_id,
      room_id: res.session.room_id ?? res.room?.id ?? null,
      connected: true,
      score: Number(res.session.score ?? 0),
    });
  }
  if (res.room) st.setRoom(res.room);
  if (Array.isArray(res.players)) st.setPlayers(res.players);

  const gameState = res.gameState;
  if (gameState) {
    if (gameState.current_minigame) {
      st.setCurrentMinigame(gameState.current_minigame);
    }
    if (typeof gameState.current_round === "number") {
      st.setCurrentRound(gameState.current_round);
    }
    if (Array.isArray(gameState.turn_order)) {
      st.setTurnOrder(gameState.turn_order);
    }
  }
  if (res.currentTurn !== undefined) {
    st.setCurrentTurn(res.currentTurn ?? null);
  } else if (Array.isArray(gameState?.turn_order)) {
    st.setCurrentTurn(gameState.turn_order[0] ?? null);
  }

  switch (res.phase) {
    case "lobby":
      st.setPhase("lobby");
      break;
    case "countdown":
      st.setPhase("countdown");
      break;
    case "minigame":
      st.setPhase("minigame");
      break;
    case "tiebreak":
      st.setPhase("tiebreak");
      break;
    case "leaderboard":
      if (Array.isArray(res.leaderboard)) st.setLeaderboard(res.leaderboard);
      st.setPhase("leaderboard");
      break;
    case "ended":
      if (Array.isArray(res.leaderboard)) st.setLeaderboard(res.leaderboard);
      st.setPhase("ended");
      break;
    default:
      if (res.room?.status === "lobby") st.setPhase("lobby");
      else if (res.room?.status === "finished") st.setPhase("ended");
      else st.setPhase("minigame");
  }

  if (useStore.getState().error === "Se cortó la conexión con el servidor") {
    st.setError(null);
  }
}

function handleReconnectError(
  message: string,
  target: Socket,
  epoch: number
): void {
  const st = useStore.getState();
  const terminal =
    message === "Sesión no encontrada" ||
    message === "La sesión ya no está en la sala";

  if (!terminal) {
    // Transient errors (hydration/Supabase/timeout) must not reset the session.
    scheduleReconnectRetry(target, epoch);
    return;
  }

  if (st.serverRestarting) {
    // During a server restart the old room/session read may still be warming up.
    scheduleReconnectRetry(target, epoch);
    return;
  }

  clearReconnectRetry();
  const session = st.session;
  if (session) {
    st.setSession({ ...session, room_id: null, connected: false });
  }
  st.setRoom(null);
  st.setPlayers([]);
  st.setOfflineIds([]);
  st.setLeaderboard([]);
  st.setCurrentMinigame(null);
  st.setCurrentTurn(null);
  st.setTurnOrder([]);
  st.setPhase("menu");
  st.setServerRestarting(false);
  st.setConnectionStatus("connected");
  st.setError("La sala ya no está disponible");
}

async function attemptReconnect(target: Socket): Promise<void> {
  if (!target.connected || socket !== target) return;
  const epoch = connectionEpoch;
  if (reconnectInFlightEpoch === epoch) return;

  const st = useStore.getState();
  const sessionId = st.session?.id;
  const roomId = st.session?.room_id;
  if (!sessionId || !roomId) return;
  if (st.phase === "creating" || st.phase === "joining") return;

  reconnectInFlightEpoch = epoch;
  try {
    const res = await emitWithAck(
      target,
      "player:reconnect",
      { session_id: sessionId, room_id: roomId },
      6000
    );
    if (socket !== target || connectionEpoch !== epoch) return;
    const current = useStore.getState();
    if (current.session?.id !== sessionId) return;
    if (!res) {
      // Timeout: keep the session and retry while still connected.
      scheduleReconnectRetry(target, epoch);
      return;
    }
    if (res.error) {
      handleReconnectError(String(res.error), target, epoch);
      return;
    }
    clearReconnectRetry();
    applyReconnectState(res);
  } finally {
    if (reconnectInFlightEpoch === epoch) {
      reconnectInFlightEpoch = null;
    }
  }
}

function bindSocket(s: Socket): void {
  s.on("connect", () => {
    connectionEpoch++;
    clearReconnectRetry();
    const st = useStore.getState();
    // El socket ya está conectado: el cartel "Conectando al servidor…" debe
    // desaparecer aunque la resincronización de la sala siga en curso o falle.
    st.setConnectionStatus("connected");
    if (st.session?.id && st.session?.room_id) {
      void attemptReconnect(s);
    } else {
      st.setServerRestarting(false);
      if (st.error === "Se cortó la conexión con el servidor") {
        st.setError(null);
      }
    }
  });

  s.on("disconnect", () => {
    connectionEpoch++;
    clearReconnectRetry();
    // Socket.io se reconecta solo; marcamos "reconnecting" para que el cartel
    // aparezca mientras se recupera la conexión.
    useStore.getState().setConnectionStatus("reconnecting");
  });

  s.on("server:restarting", (data: any) => {
    const message =
      typeof data?.message === "string" && data.message.trim()
        ? data.message
        : "Actualizando servidor… reconectando";
    useStore.getState().setServerRestarting(true, message);
  });

  s.on("server:versionMismatch", (data: any) => {
    const mismatch = {
      message:
        typeof data?.message === "string" && data.message.trim()
          ? data.message
          : "Hay una nueva versión del juego",
      server_build: String(data?.server_build ?? ""),
      client_build:
        typeof data?.client_build === "string" ? data.client_build : null,
    };
    useStore.getState().setVersionMismatch(mismatch);
    maybeAutoReloadForVersionMismatch(mismatch.server_build);
  });

  if (typeof window !== "undefined" && !lifecycleBound) {
    lifecycleBound = true;
    // En móvil el cierre de pestaña puede tardar en cortar el WebSocket y
    // socket.emit no siempre alcanza a salir durante unload: usamos sendBeacon
    // (HTTP POST simple) para que el resto vea la salida al instante.
    const leaveOnExit = () => {
      const sessionId = useStore.getState().session?.id;
      if (sessionId && typeof navigator !== "undefined" && navigator.sendBeacon) {
        try {
          navigator.sendBeacon(
            `${serverBaseUrl()}/leave?sessionId=${encodeURIComponent(sessionId)}`
          );
        } catch {
          /* ignore */
        }
      }
      if (socket?.connected) socket.emit("room:leave", {});
    };
    window.addEventListener("pagehide", leaveOnExit);
    window.addEventListener("beforeunload", leaveOnExit);

    // Al despertar por inactividad (pantalla apagada / app en segundo plano) el
    // WebSocket suele quedar caído y el backoff de socket.io puede tardar. Si
    // hay una sala, mostramos el cartel "conectando al servidor" y empujamos la
    // reconexión en vez de dejar la UI colgada sin feedback.
    const onVisibilityChange = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState !== "visible") return;
      const st = useStore.getState();
      const current = socket;
      if (!current || !st.session?.room_id) return;
      if (current.connected) return;
      st.setConnectionStatus("reconnecting");
      try {
        current.connect();
      } catch {
        /* ignore */
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
}

export function getSocket(): Socket {
  if (!socket) {
    const url = import.meta.env.VITE_SOCKET_URL || "http://localhost:4000";
    const created = io(url, {
      transports: ["websocket", "polling"],
      auth: { buildId: CLIENT_BUILD_ID },
    });
    socket = created;
    bindSocket(created);
  }
  return socket;
}

export function disconnectSocket(): void {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
}
