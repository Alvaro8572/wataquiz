import { useEffect, useState, type CSSProperties } from "react";
import { useStore } from "../store";
import { avatarUrl } from "../lib/avatars";
import { getSocket } from "../lib/socket";
import { playSfx } from "../lib/sfx";

type RematchState = {
  ready_ids: string[];
  ready_count: number;
  total: number;
  ends_at: number | null;
  duration_ms: number;
};

const CONFETTI_COLORS = [
  "#fbbf24",
  "#a78bfa",
  "#22d3ee",
  "#34d399",
  "#f87171",
  "#f472b6",
];

export function LeaderboardScreen({ ended = false }: { ended?: boolean }) {
  const leaderboard = useStore((s) => s.leaderboard);
  const session = useStore((s) => s.session);
  const setError = useStore((s) => s.setError);
  const [rematch, setRematch] = useState<RematchState | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [confetti] = useState(() =>
    Array.from({ length: 70 }, (_, i) => ({
      left: Math.random() * 100,
      delay: Math.random() * 0.9,
      duration: 2.8 + Math.random() * 2.4,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      size: 6 + Math.random() * 7,
      rot: Math.random() * 360,
    }))
  );

  useEffect(() => {
    const socket = getSocket();

    const onMinigameStart = (data: any) => {
      const st = useStore.getState();
      st.setCurrentMinigame(data.minigame);
      st.setCurrentRound(data.round ?? 1);
      if (Array.isArray(data.turnOrder)) {
        st.setTurnOrder(data.turnOrder);
        st.setCurrentTurn(data.turnOrder[0] ?? null);
      }
      setRematch(null);
      setSecondsLeft(null);
      st.setPhase("minigame");
    };

    const onGameEnd = (data: any) => {
      const st = useStore.getState();
      if (Array.isArray(data?.players)) st.setLeaderboard(data.players);
      if (data?.rematch) {
        setRematch(data.rematch as RematchState);
      } else {
        setRematch({
          ready_ids: [],
          ready_count: 0,
          total: Array.isArray(data?.players) ? data.players.length : 0,
          ends_at: null,
          duration_ms: 15000,
        });
      }
      st.setPhase("ended");
      playSfx("ganador");
    };

    const onRematchUpdate = (data: RematchState) => {
      setRematch(data);
    };

    const onRematchLobby = (data: any) => {
      const st = useStore.getState();
      st.setRoom(data.room ?? null);
      st.setPlayers(data.players ?? []);
      st.setLeaderboard([]);
      st.setCurrentMinigame(null);
      st.setCurrentTurn(null);
      setRematch(null);
      st.setPhase("lobby");
    };

    const onRematchClosed = () => {
      const st = useStore.getState();
      if (st.session) {
        st.setSession({ ...st.session, room_id: null, connected: false });
      }
      st.setPhase("menu");
      st.setRoom(null);
      st.setPlayers([]);
      st.setLeaderboard([]);
      st.setCurrentMinigame(null);
      st.setCurrentTurn(null);
      setRematch(null);
      st.setError("La revancha empezó sin vos");
    };

    socket.on("game:minigameStart", onMinigameStart);
    socket.on("game:end", onGameEnd);
    socket.on("game:rematchUpdate", onRematchUpdate);
    socket.on("game:rematchLobby", onRematchLobby);
    socket.on("game:rematchClosed", onRematchClosed);
    return () => {
      socket.off("game:minigameStart", onMinigameStart);
      socket.off("game:end", onGameEnd);
      socket.off("game:rematchUpdate", onRematchUpdate);
      socket.off("game:rematchLobby", onRematchLobby);
      socket.off("game:rematchClosed", onRematchClosed);
    };
  }, []);

  useEffect(() => {
    if (!ended || !rematch?.ends_at) {
      setSecondsLeft(null);
      return;
    }
    const update = () => {
      const remaining = Math.max(
        0,
        Math.ceil((rematch.ends_at! - Date.now()) / 1000)
      );
      setSecondsLeft(remaining);
    };
    update();
    const id = window.setInterval(update, 250);
    return () => window.clearInterval(id);
  }, [ended, rematch?.ends_at]);

  const readyIds = rematch?.ready_ids ?? [];
  const readyCount = rematch?.ready_count ?? readyIds.length;
  const total = rematch?.total ?? leaderboard.length;
  const myReady = Boolean(session && readyIds.includes(session.id));

  const handleRematch = () => {
    if (myReady) return;
    const socket = getSocket();
    socket.emit("game:rematch", {} as any, (res: any) => {
      if (res?.error) setError(res.error);
    });
  };

  const handleExit = () => {
    const socket = getSocket();
    socket.emit("room:leave", {} as any, () => {
      const st = useStore.getState();
      if (st.session) {
        st.setSession({ ...st.session, room_id: null, connected: false });
      }
      st.setPhase("menu");
      st.setRoom(null);
      st.setPlayers([]);
      st.setLeaderboard([]);
      st.setCurrentMinigame(null);
      st.setCurrentTurn(null);
      setRematch(null);
    });
  };

  return (
    <div className="screen">
      {ended && leaderboard.length > 0 && (
        <div className="confetti-layer" aria-hidden="true">
          {confetti.map((c, i) => (
            <span
              key={i}
              className="confetti-piece"
              style={
                {
                  left: `${c.left}%`,
                  animationDelay: `${c.delay}s`,
                  animationDuration: `${c.duration}s`,
                  background: c.color,
                  width: c.size,
                  height: c.size * 0.55,
                  "--rot": `${c.rot}deg`,
                } as CSSProperties
              }
            />
          ))}
        </div>
      )}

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

        {ended && (
          <div className="end-actions">
            <button className="btn btn-ghost btn-lg" onClick={handleExit}>
              SALIR
            </button>
            <button
              className="btn btn-primary btn-lg"
              onClick={handleRematch}
              disabled={myReady}
            >
              REVANCHA {readyCount}/{total}
            </button>
          </div>
        )}

        {ended && rematch?.ends_at != null && (
          <p className="rematch-hint">
            {myReady
              ? `La revancha arranca en ${secondsLeft ?? "…"}s`
              : `Revancha en curso: ${secondsLeft ?? "…"}s`}
          </p>
        )}
      </main>
    </div>
  );
}
