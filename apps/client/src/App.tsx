import { useEffect } from "react";
import { Menu } from "./pages/Menu";
import { Lobby } from "./pages/Lobby";
import { Preguntas } from "./pages/Preguntas";
import { PapaCalienteGame } from "./pages/PapaCaliente";
import { ComboStreakGame } from "./pages/ComboStreak";
import { RespuestasLocasGame } from "./pages/RespuestasLocas";
import { ImpostorGame } from "./pages/Impostor";
import { LeaderboardScreen } from "./pages/Leaderboard";
import { useStore } from "./store";
import { getSocket } from "./lib/socket";

function ComingSoon({ title }: { title: string }) {
  return (
    <div className="screen">
      <div className="waiting-screen">
        <div className="waiting-emoji">🚧</div>
        <h1 className="title-lg" style={{ margin: 0 }}>
          {title}
        </h1>
        <p className="muted" style={{ margin: 0 }}>
          Esta pantalla llega en la próxima fase.
        </p>
      </div>
    </div>
  );
}

export default function App() {
  const phase = useStore((state) => state.phase);
  const currentMinigame = useStore((state) => state.currentMinigame);

  // Sincronización de sala en cualquier pantalla (lobby, pregunta, final):
  // si alguien sale desde el teléfono, su salida se refleja al instante.
  useEffect(() => {
    const socket = getSocket();
    const onPlayerLeft = (data: any) => {
      const st = useStore.getState();
      if (Array.isArray(data?.players)) {
        st.setPlayers(data.players);
      } else if (data?.session_id) {
        st.removePlayer(data.session_id);
      }
      if (data?.session_id && st.turnOrder.includes(data.session_id)) {
        st.setTurnOrder(st.turnOrder.filter((id) => id !== data.session_id));
      }
      if (st.room && data?.host_id) {
        st.setRoom({ ...st.room, host_id: data.host_id });
      }
    };
    const onPlayerJoined = (data: any) => {
      if (data?.player) useStore.getState().addPlayer(data.player);
    };
    const onPlayerReconnected = (data: any) => {
      const st = useStore.getState();
      if (Array.isArray(data?.players)) {
        st.setPlayers(data.players);
      }
      if (st.room && data?.host_id) {
        st.setRoom({ ...st.room, host_id: data.host_id });
      }
    };
    const onRematchLobby = (data: any) => {
      const st = useStore.getState();
      st.setRoom(data?.room ?? null);
      st.setPlayers(data?.players ?? []);
      st.setLeaderboard([]);
      st.setCurrentMinigame(null);
      st.setCurrentTurn(null);
      st.setPhase("lobby");
    };
    socket.on("room:playerLeft", onPlayerLeft);
    socket.on("room:playerJoined", onPlayerJoined);
    socket.on("player:reconnected", onPlayerReconnected);
    socket.on("game:rematchLobby", onRematchLobby);
    return () => {
      socket.off("room:playerLeft", onPlayerLeft);
      socket.off("room:playerJoined", onPlayerJoined);
      socket.off("player:reconnected", onPlayerReconnected);
      socket.off("game:rematchLobby", onRematchLobby);
    };
  }, []);

  switch (phase) {
    case "menu":
    case "creating":
    case "joining":
      return <Menu />;
    case "lobby":
    case "countdown":
      return <Lobby />;
    case "minigame":
    case "round":
    case "reveal":
      if (currentMinigame === "preguntas") return <Preguntas />;
      if (currentMinigame === "papa_caliente") return <PapaCalienteGame />;
      if (currentMinigame === "combostreak") return <ComboStreakGame />;
      if (currentMinigame === "respuestas_locas") return <RespuestasLocasGame />;
      if (currentMinigame === "impostor") return <ImpostorGame />;
      return <ComingSoon title={currentMinigame ?? "Minijuego"} />;
    case "leaderboard":
      return <LeaderboardScreen />;
    case "tiebreak":
      return <ComingSoon title="Muerte súbita" />;
    case "ended":
      return <LeaderboardScreen ended />;
    default:
      return <Menu />;
  }
}
