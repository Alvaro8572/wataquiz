import { io, Socket } from "socket.io-client";
import { useStore } from "../store";

let socket: Socket | null = null;
let lifecycleBound = false;

function serverBaseUrl(): string {
  return (import.meta.env.VITE_SOCKET_URL || "http://localhost:4000").replace(
    /\/$/,
    ""
  );
}

export function getSocket(): Socket {
  if (!socket) {
    const url = import.meta.env.VITE_SOCKET_URL || "http://localhost:4000";
    socket = io(url, {
      transports: ["websocket", "polling"],
    });

    // En móvil el cierre de pestaña puede tardar en cortar el WebSocket y
    // socket.emit no siempre alcanza a salir durante unload: usamos sendBeacon
    // (HTTP POST simple) para que el resto vea la salida al instante.
    if (typeof window !== "undefined" && !lifecycleBound) {
      lifecycleBound = true;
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
  return socket;
}

export function disconnectSocket(): void {
  if (socket) {
    socket.disconnect();
    socket = null;
  }
}
