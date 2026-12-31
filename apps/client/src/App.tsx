import { useEffect } from "react";
import { Menu } from "./pages/Menu";
import { Lobby } from "./pages/Lobby";
import { Preguntas } from "./pages/Preguntas";
import { Batallon } from "./pages/Batallon";
import { PapaCalienteGame } from "./pages/PapaCaliente";
import { ComboStreakGame } from "./pages/ComboStreak";
import { RespuestasLocasGame } from "./pages/RespuestasLocas";
import { ImpostorGame } from "./pages/Impostor";
import { CasinoGame } from "./pages/Casino";
import { LeaderboardScreen } from "./pages/Leaderboard";
import { DebugPowerUpPanel } from "./components/DebugPowerUpPanel";
import { PointFxLayer } from "./components/PointFxLayer";
import { TiebreakGame } from "./pages/Tiebreak";
import { useStore } from "./store";
import { getSocket } from "./lib/socket";
import { initSfx } from "./lib/sfx";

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
  const serverRestarting = useStore((state) => state.serverRestarting);
  const serverRestartMessage = useStore((state) => state.serverRestartMessage);
  const versionMismatch = useStore((state) => state.versionMismatch);
  const connectionStatus = useStore((state) => state.connectionStatus);
  const session = useStore((state) => state.session);
  const modo = useStore((state) => state.room?.config?.modo);

  // Precarga los efectos de sonido y los desbloquea tras el primer gesto.
  useEffect(() => {
    initSfx();
  }, []);

  // Sincronización de sala en cualquier pantalla (lobby, pregunta, final):
  // si alguien sale desde el teléfono, su salida se refleja al instante.
  useEffect(() => {
    const socket = getSocket();
    const onPlayerOffline = (data: any) => {
      if (typeof data?.session_id === "string") {
        useStore.getState().markPlayerOffline(data.session_id);
      }
    };
    const onPlayerOnline = (data: any) => {
      if (typeof data?.session_id === "string") {
        useStore.getState().markPlayerOnline(data.session_id);
      }
    };
    const onPlayerLeft = (data: any) => {
      const st = useStore.getState();
      if (data?.session_id) {
        st.markPlayerOnline(data.session_id);
      }
      if (Array.isArray(data?.players)) {
        st.setPlayers(data.players);
        const validIds = new Set(data.players.map((p: any) => p.session_id));
        const remainingOffline = useStore
          .getState()
          .offlineIds.filter((id) => validIds.has(id));
        st.setOfflineIds(remainingOffline);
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
      const sid = data?.player?.session_id ?? data?.session?.id;
      if (typeof sid === "string") st.markPlayerOnline(sid);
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
      st.setOfflineIds([]);
      st.setLeaderboard([]);
      st.setCurrentMinigame(null);
      st.setCurrentTurn(null);
      st.setPhase("lobby");
    };
    const onPowerUpInventory = (data: any) => {
      const st = useStore.getState();
      if (data?.inventory && typeof data.inventory === "object") {
        st.setPowerUpInventory(data.inventory, data.usedThisRound === true);
      }
    };
    const onPowerUpsReset = () => {
      useStore.getState().resetPowerUps();
    };
    socket.on("game:powerupInventory", onPowerUpInventory);
    socket.on("game:end", onPowerUpsReset);
    socket.on("room:playerLeft", onPlayerLeft);
    socket.on("room:playerOffline", onPlayerOffline);
    socket.on("room:playerOnline", onPlayerOnline);
    socket.on("room:playerJoined", onPlayerJoined);
    socket.on("player:reconnected", onPlayerReconnected);
    socket.on("game:rematchLobby", onRematchLobby);
    socket.on("game:rematchLobby", onPowerUpsReset);
    return () => {
      socket.off("game:powerupInventory", onPowerUpInventory);
      socket.off("game:end", onPowerUpsReset);
      socket.off("game:rematchLobby", onPowerUpsReset);
      socket.off("room:playerLeft", onPlayerLeft);
      socket.off("room:playerOffline", onPlayerOffline);
      socket.off("room:playerOnline", onPlayerOnline);
      socket.off("room:playerJoined", onPlayerJoined);
      socket.off("player:reconnected", onPlayerReconnected);
      socket.off("game:rematchLobby", onRematchLobby);
    };
  }, []);

  // Cuando arranca la muerte súbita (empate en el primer puesto), pasamos a la
  // fase tiebreak para mostrar la pantalla correspondiente.
  useEffect(() => {
    const socket = getSocket();
    const onTiebreakStart = (data: any) => {
      if (data?.stage === "start") {
        useStore.getState().setPhase("tiebreak");
      }
    };
    socket.on("game:tiebreak", onTiebreakStart);
    return () => {
      socket.off("game:tiebreak", onTiebreakStart);
    };
  }, []);

  const renderScreen = () => {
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
        if (currentMinigame === "preguntas")
          return modo === "batallon" ? <Batallon /> : <Preguntas />;
        if (currentMinigame === "papa_caliente") return <PapaCalienteGame />;
        if (currentMinigame === "combostreak") return <ComboStreakGame />;
        if (currentMinigame === "respuestas_locas")
          return <RespuestasLocasGame />;
        if (currentMinigame === "impostor") return <ImpostorGame />;
        if (currentMinigame === "casino") return <CasinoGame />;
        return <ComingSoon title={currentMinigame ?? "Minijuego"} />;
      case "leaderboard":
        return <LeaderboardScreen />;
      case "tiebreak":
        return <TiebreakGame />;
      case "ended":
        return <LeaderboardScreen ended />;
      default:
        return <Menu />;
    }
  };

  return (
    <>
      {renderScreen()}
      <PointFxLayer />
      {modo === "batallon" && session && <DebugPowerUpPanel />}
      {connectionStatus === "reconnecting" &&
        session?.room_id &&
        !serverRestarting &&
        !versionMismatch && (
          <div className="conn-banner" role="status" aria-live="polite">
            <span className="conn-banner-spinner" aria-hidden="true" />
            <span>Conectando al servidor…</span>
          </div>
        )}
      {serverRestarting && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9998,
            background: "rgba(8, 12, 24, 0.82)",
            backdropFilter: "blur(3px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            textAlign: "center",
            color: "#fff",
          }}
        >
          <div
            style={{
              maxWidth: 420,
              width: "100%",
              borderRadius: 18,
              padding: "26px 22px",
              background: "rgba(20, 28, 48, 0.96)",
              border: "1px solid rgba(255,255,255,0.14)",
              boxShadow: "0 18px 50px rgba(0,0,0,0.45)",
            }}
          >
            <div style={{ fontSize: 34, marginBottom: 8 }}>🔄</div>
            <h2 style={{ margin: 0, fontSize: 21 }}>
              {serverRestartMessage ?? "Actualizando servidor… reconectando"}
            </h2>
            <p style={{ margin: "10px 0 0", opacity: 0.8, fontSize: 14 }}>
              Tu partida se conserva. Esperá unos segundos.
            </p>
          </div>
        </div>
      )}
      {versionMismatch && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label="Hay una nueva versión del juego"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10001,
            background: "rgba(5, 8, 16, 0.92)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            textAlign: "center",
            color: "#fff",
          }}
        >
          <div
            style={{
              maxWidth: 420,
              width: "100%",
              borderRadius: 18,
              padding: "28px 22px",
              background: "#141c30",
              border: "1px solid rgba(255,255,255,0.16)",
              boxShadow: "0 18px 50px rgba(0,0,0,0.5)",
            }}
          >
            <div style={{ fontSize: 34, marginBottom: 8 }}>✨</div>
            <h2 style={{ margin: 0, fontSize: 22 }}>
              Hay una nueva versión del juego
            </h2>
            <p style={{ margin: "10px 0 18px", opacity: 0.82, fontSize: 14 }}>
              Recargá para seguir con la versión actualizada.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                border: "none",
                borderRadius: 12,
                padding: "12px 22px",
                fontSize: 16,
                fontWeight: 700,
                cursor: "pointer",
                background: "#ffd166",
                color: "#1a1a1a",
              }}
            >
              Recargar
            </button>
          </div>
        </div>
      )}
    </>
  );
}
