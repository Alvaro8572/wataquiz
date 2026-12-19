import { useEffect } from "react";
import { useStore } from "../store";
import { avatarUrl } from "../lib/avatars";
import { getSocket } from "../lib/socket";

export function LeaderboardScreen({ ended = false }: { ended?: boolean }) {
  const leaderboard = useStore((s) => s.leaderboard);

  // El leaderboard se muestra 5s (lo maneja el server); al terminar la
  // partida el server avisa game:end y acá pasamos a resultados finales.
  useEffect(() => {
    if (ended) return;
    const socket = getSocket();

    const onMinigameStart = (data: any) => {
      const st = useStore.getState();
      st.setCurrentMinigame(data.minigame);
      st.setCurrentRound(data.round ?? 1);
      if (Array.isArray(data.turnOrder)) {
        st.setTurnOrder(data.turnOrder);
        st.setCurrentTurn(data.turnOrder[0] ?? null);
      }
      st.setPhase("minigame");
    };

    const onGameEnd = (data: any) => {
      const st = useStore.getState();
      if (Array.isArray(data?.players)) st.setLeaderboard(data.players);
      st.setPhase("ended");
    };

    socket.on("game:minigameStart", onMinigameStart);
    socket.on("game:end", onGameEnd);
    return () => {
      socket.off("game:minigameStart", onMinigameStart);
      socket.off("game:end", onGameEnd);
    };
  }, [ended]);

  return (
    <div className="screen">
      <header className="topbar" style={{ justifyContent: "center" }}>
        <span className="brand-text" style={{ fontSize: "1.1rem" }}>
          {ended ? "🏁 PARTIDA TERMINADA" : "🏆 LEADERBOARD"}
        </span>
      </header>

      <main className="page">
        <h1 className="title-lg anim-in" style={{ textAlign: "center" }}>
          {ended ? "Resultados finales" : "Puntajes acumulados"}
        </h1>
        <p className="muted small anim-in delay-1" style={{ textAlign: "center", marginTop: 0 }}>
          {ended
            ? leaderboard[0]
              ? `Ganador: ${leaderboard[0].nickname} (${leaderboard[0].score} pts)`
              : "Partida terminada"
            : "Tabla al final de cada minijuego · empate al final → muerte súbita"}
        </p>

        <div className="lb-list">
          {leaderboard.length === 0 ? (
            <div className="player-slot" style={{ minHeight: 80 }}>
              Cargando puntajes…
            </div>
          ) : (
            leaderboard.map((p, i) => (
              <div
                key={`${p.nickname}-${i}`}
                className="lb-row"
                style={{ animationDelay: `${i * 60}ms` }}
              >
                <span className="lb-rank">#{p.rank}</span>
                <img
                  src={avatarUrl(p.avatar_id)}
                  alt={p.nickname}
                  className="lb-avatar"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
                  }}
                />
                <span className="lb-name">{p.nickname}</span>
                <span className="lb-score">{p.score} pts</span>
              </div>
            ))
          )}
        </div>
      </main>
    </div>
  );
}
