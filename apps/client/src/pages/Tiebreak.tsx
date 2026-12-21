import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { playSfx, useTiempoTick } from "../lib/sfx";

const OPTION_KEYS = ["A", "B", "C", "D"];

type TiebreakEvent = {
  stage?: string;
  round?: number;
  id?: string;
  tematica?: string;
  subtematica?: string;
  tipo?: string;
  enunciado?: string;
  opciones?: string[];
  media_url?: string;
  media_type?: string;
  timer_ms?: number;
  players?: string[];
  tied_players?: string[];
  eliminated?: string[];
  winner?: string | null;
  reason?: string;
  spectator?: boolean;
  total_players?: number;
};

export function TiebreakGame() {
  const session = useStore((s) => s.session);
  const players = useStore((s) => s.players);
  const setError = useStore((s) => s.setError);

  const socket = getSocket();
  const [question, setQuestion] = useState<TiebreakEvent | null>(null);
  const [timer, setTimer] = useState(0);
  const [totalTimer, setTotalTimer] = useState(10);
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [answerLocked, setAnswerLocked] = useState(false);
  const [tiedPlayers, setTiedPlayers] = useState<string[]>([]);
  const [eliminated, setEliminated] = useState<string[]>([]);
  const [winner, setWinner] = useState<string | null>(null);
  const [showWinner, setShowWinner] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  const mediaRef = useRef<HTMLMediaElement | null>(null);

  useEffect(() => {
    if (!socket) return;

    const onTiebreak = (data: TiebreakEvent) => {
      const stage = data?.stage;
      if (stage === "start") {
        setTiedPlayers(Array.isArray(data.tied_players) ? data.tied_players : []);
        setEliminated(Array.isArray(data.eliminated) ? data.eliminated : []);
        setWinner(null);
        setShowWinner(false);
        setQuestion(null);
      } else if (stage === "question") {
        setQuestion(data);
        if (Array.isArray(data.tied_players)) setTiedPlayers(data.tied_players);
        if (Array.isArray(data.eliminated)) setEliminated(data.eliminated);
        setSelectedAnswer(null);
        setAnswerLocked(false);
        setMediaError(false);
        const secs = Math.max(1, Math.ceil((data.timer_ms ?? 10000) / 1000));
        setTimer(secs);
        setTotalTimer(secs);
      } else if (stage === "eliminated") {
        const ids = Array.isArray(data.eliminated) ? data.eliminated : [];
        if (ids.length > 0) playSfx("explota");
        setEliminated((prev) => {
          const next = new Set(prev);
          for (const id of ids) next.add(id);
          return Array.from(next);
        });
      } else if (stage === "winner") {
        setWinner(data.winner ?? null);
        setShowWinner(true);
        playSfx("ganador");
      }
    };

    // El game:end final llega mientras estamos en la pantalla de muerte
    // súbita: guardamos el leaderboard y pasamos a la fase de resultados.
    const onGameEnd = (data: any) => {
      const st = useStore.getState();
      if (Array.isArray(data?.players)) st.setLeaderboard(data.players);
      st.setPhase("ended");
    };

    socket.on("game:tiebreak", onTiebreak);
    socket.on("game:end", onGameEnd);
    return () => {
      socket.off("game:tiebreak", onTiebreak);
      socket.off("game:end", onGameEnd);
    };
  }, [socket]);

  // Cuenta regresiva visual (el timeout lo maneja el servidor).
  useEffect(() => {
    if (!question || showWinner) return;
    const id = window.setInterval(() => {
      setTimer((t) => (t <= 1 ? 0 : t - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [question, showWinner]);

  // Autoplay best-effort para audio/video.
  useEffect(() => {
    if (!question?.media_url) return;
    const el = mediaRef.current;
    if (el) {
      const playPromise = el.play();
      if (playPromise) playPromise.catch(() => {});
    }
  }, [question]);

  useTiempoTick(timer, Boolean(question) && !showWinner);

  const sessionId = session?.id ?? null;
  const isAlive = Boolean(
    sessionId && tiedPlayers.includes(sessionId) && !eliminated.includes(sessionId)
  );
  const canAnswer = Boolean(question && isAlive && !answerLocked && !showWinner);
  const nicknameOf = (id: string) =>
    players.find((p) => p.session_id === id)?.nickname ?? "…";
  const winnerNickname = winner ? nicknameOf(winner) : null;
  const pct = Math.max(
    0,
    Math.min(100, (timer / Math.max(1, totalTimer)) * 100)
  );
  const isLow = timer <= 3;

  const handleAnswer = (answer: string) => {
    if (!canAnswer) return;
    setSelectedAnswer(answer);
    setAnswerLocked(true);
    socket.emit("game:answer", { answer } as any, (res: any) => {
      if (res?.error) {
        setError(res.error);
        setAnswerLocked(false);
        setSelectedAnswer(null);
        return;
      }
      if (typeof res?.correct === "boolean") {
        playSfx(res.correct ? "acierto" : "error");
      }
    });
  };

  return (
    <div className="screen">
      <header className="game-top">
        <div className="game-meta">
          <span className="game-meta-label">Final</span>
          <span className="game-meta-title">Muerte súbita</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className={`turn-pill${isAlive ? " me" : ""}`}>
            {showWinner ? "🏆 Fin" : isAlive ? "⚡ Empate" : "💀 Eliminado"}
          </span>
          <div className="timer-wrap">
            <span className={`timer-value${isLow ? " low" : ""}`}>
              {question && !showWinner ? `${timer}s` : "--"}
            </span>
          </div>
        </div>
      </header>

      <div className="timer-bar">
        <div
          className={`timer-fill${isLow ? " low" : ""}`}
          style={{ width: question && !showWinner ? `${pct}%` : 0 }}
        />
      </div>

      {tiedPlayers.length > 0 && (
        <div className="turn-order" aria-label="Jugadores en muerte súbita">
          <span className="turn-order-label">Empate en el primer puesto</span>
          <div className="turn-order-list">
            {tiedPlayers.map((id) => {
              const isElim = eliminated.includes(id);
              return (
                <span
                  key={id}
                  className={`turn-order-chip${id === sessionId ? " me" : ""}`}
                  style={
                    isElim
                      ? { opacity: 0.45, textDecoration: "line-through" }
                      : undefined
                  }
                >
                  {nicknameOf(id)}
                  {id === sessionId ? " (vos)" : ""}
                </span>
              );
            })}
          </div>
        </div>
      )}

      <main className="page">
        {showWinner ? (
          <section className="question-card" style={{ textAlign: "center" }}>
            <div style={{ fontSize: 48, marginBottom: 8 }}>🏆</div>
            <h2 className="question-text">
              {winner
                ? `¡${winnerNickname} gana la muerte súbita!`
                : "Fin de la muerte súbita"}
            </h2>
            <p className="muted" style={{ margin: 0 }}>
              Preparando los resultados…
            </p>
          </section>
        ) : question ? (
          <section className="question-card">
            <h2 className="question-text">{question.enunciado}</h2>
            {question.media_url && (
              <div className="question-media">
                {mediaError ? (
                  <div className="media-error">
                    No se pudo cargar el medio de la pregunta
                  </div>
                ) : question.media_type === "audio" ? (
                  <audio
                    key={question.id}
                    ref={(el) => {
                      mediaRef.current = el;
                    }}
                    controls
                    autoPlay
                    src={question.media_url}
                    onError={() => setMediaError(true)}
                  />
                ) : question.media_type === "video" ? (
                  <video
                    key={question.id}
                    ref={(el) => {
                      mediaRef.current = el;
                    }}
                    controls
                    autoPlay
                    muted
                    playsInline
                    src={question.media_url}
                    onError={() => setMediaError(true)}
                  />
                ) : (
                  <img
                    key={question.id}
                    src={question.media_url}
                    alt=""
                    onError={() => setMediaError(true)}
                  />
                )}
              </div>
            )}
            <div className="option-grid">
              {(question.opciones ?? []).map((op, i) => {
                const isSelected = selectedAnswer === op;
                return (
                  <button
                    key={`${op}-${i}`}
                    className={`option${isSelected ? " selected" : ""}`}
                    onClick={() => handleAnswer(op)}
                    disabled={!canAnswer}
                  >
                    <span className="option-key">{OPTION_KEYS[i] ?? i + 1}</span>
                    <span>{op}</span>
                  </button>
                );
              })}
            </div>
            {!isAlive ? (
              <div className="waiting-turn">
                <span>Estás eliminado. Mirá cómo sigue la muerte súbita…</span>
              </div>
            ) : answerLocked ? (
              <div className="waiting-turn">
                <span className="dots">
                  <span />
                  <span />
                  <span />
                </span>
                <span>Esperando a los demás…</span>
              </div>
            ) : null}
          </section>
        ) : (
          <div className="waiting-screen">
            <div className="waiting-emoji">⚡</div>
            <h1 className="title-lg" style={{ margin: 0 }}>
              Muerte súbita
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              Hay empate en el primer puesto. Preparando la primera pregunta…
            </p>
          </div>
        )}
      </main>
    </div>
  );
}