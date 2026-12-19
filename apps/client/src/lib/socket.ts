import { io, Socket } from "socket.io-client";

let socket: Socket | null = null;
let lifecycleBound = false;

export function getSocket(): Socket {
  if (!socket) {
    const url = import.meta.env.VITE_SOCKET_URL || "http://localhost:4000";
    socket = io(url, {
      transports: ["websocket", "polling"],
    });

    // En móvil el cierre de pestaña puede tardar en cortar el WebSocket:
    // avisamos room:leave explícitamente para que el resto lo vea al instante.
    if (typeof window !== "undefined" && !lifecycleBound) {
      lifecycleBound = true;
      const leaveOnExit = () => {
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
