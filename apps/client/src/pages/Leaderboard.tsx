import { useStore } from "../store";
import { avatarUrl } from "../lib/avatars";

export function LeaderboardScreen() {
  const leaderboard = useStore((s) => s.leaderboard);

  return (
    <div className="screen">
      <header className="topbar" style={{ justifyContent: "center" }}>
        <span className="brand-text" style={{ fontSize: "1.1rem" }}>
          🏆 LEADERBOARD
        </span>
      </header>

      <main className="page">
        <h1 className="title-lg anim-in" style={{ textAlign: "center" }}>
          Puntajes acumulados
        </h1>
        <p className="muted small anim-in delay-1" style={{ textAlign: "center", marginTop: 0 }}>
          Tabla tras cada minijuego · empate al final → muerte súbita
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
