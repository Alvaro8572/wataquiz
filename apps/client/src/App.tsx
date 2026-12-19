import { Menu } from "./pages/Menu";
import { Lobby } from "./pages/Lobby";
import { Preguntas } from "./pages/Preguntas";
import { PapaCalienteGame } from "./pages/PapaCaliente";
import { LeaderboardScreen } from "./pages/Leaderboard";
import { useStore } from "./store";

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
      return <ComingSoon title={currentMinigame ?? "Minijuego"} />;
    case "leaderboard":
      return <LeaderboardScreen />;
    case "tiebreak":
      return <ComingSoon title="Muerte súbita" />;
    case "ended":
      return <ComingSoon title="Partida terminada" />;
    default:
      return <Menu />;
  }
}
