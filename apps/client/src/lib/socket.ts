import { io, Socket } from "socket.io-client";
import { useStore } from "../store";

let socket: Socket | null = null;
let lifecycleBound = false;
let reconnectInFlight = false;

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

function handleReconnectError(message: string): void {
  if (
    message !== "Sesión no encontrada" &&
    message !== "La sesión ya no está en la sala"
  ) {
    return;
  }
  const st = useStore.getState();
  const session = st.session;
  if (session) {
    st.setSession({ ...session, room_id: null, connected: false });
  }
  st.setRoom(null);
  st.setPlayers([]);
  st.setLeaderboard([]);
  st.setCurrentMinigame(null);
  st.setCurrentTurn(null);
  st.setTurnOrder([]);
  st.setPhase("menu");
  st.setError("La sala ya no está disponible");
}

async function attemptReconnect(target: Socket): Promise<void> {
  if (!target.connected || socket !== target) return;
  if (reconnectInFlight) return;

  const st = useStore.getState();
  const sessionId = st.session?.id;
  const roomId = st.session?.room_id;
  if (!sessionId || !roomId) return;
  if (st.phase === "creating" || st.phase === "joining") return;

  reconnectInFlight = true;
  try {
    const res = await emitWithAck(
      target,
      "player:reconnect",
      { session_id: sessionId, room_id: roomId },
      6000
    );
    if (socket !== target) return;
    const current = useStore.getState();
    if (current.session?.id !== sessionId) return;
    if (!res) return; // timeout: keep session; next automatic connect retries
    if (res.error) {
      handleReconnectError(String(res.error));
      return;
    }
    applyReconnectState(res);
  } finally {
    reconnectInFlight = false;
  }
}

function bindSocket(s: Socket): void {
  s.on("connect", () => {
    void attemptReconnect(s);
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
  }
}

export function getSocket(): Socket {
  if (!socket) {
    const url = import.meta.env.VITE_SOCKET_URL || "http://localhost:4000";
    const created = io(url, {
      transports: ["websocket", "polling"],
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
