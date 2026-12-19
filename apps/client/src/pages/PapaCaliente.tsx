import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";

const OPTION_KEYS = ["A", "B", "C", "D"];

export function PapaCalienteGame() {
  const { session, setError, setPhase, currentRound, setCurrentTurn, setLeaderboard } =
    useStore();

  const socket = getSocket();
  const [question, setQuestion] = useState<any>(null);
  const [timer, setTimer] = useState(60);
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [showReveal, setShowReveal] = useState(false);
  const [holderId, setHolderId] = useState<string | null>(null);
  const timeoutSentRef = useRef(false);

  const players = useStore((s) => s.players);
  const isHolder = !!holderId && holderId === session?.id;
  const holderName =
    players.find((p) => p.session_id === holderId)?.nickname ?? "Alguien";

  useEffect(() => {
    if (!socket) return;

    const onRoundStart = (data: any) => {
      const st = useStore.getState();
      st.setCurrentTurn(data.turn);
      setHolderId(data.turn);
      setTimer(60);
      setQuestion(null);
      setSelectedAnswer(null);
      setShowReveal(false);
      timeoutSentRef.current = false;
    };

    const onQuestion = (data: any) => {
      setQuestion(data);
      setSelectedAnswer(null);
      setShowReveal(false);
    };

    const onReveal = () => setShowReveal(true);

    const onLeaderboard = (data: any) => {
      const st = useStore.getState();
      st.setLeaderboard(data.players ?? []);
      st.setPhase("leaderboard");
    };

    socket.on("game:roundStart", onRoundStart);
    socket.on("game:question", onQuestion);
    socket.on("game:reveal", onReveal);
    socket.on("game:leaderboard", onLeaderboard);

    return () => {
      socket.off("game:roundStart", onRoundStart);
      socket.off("game:question", onQuestion);
      socket.off("game:reveal", onReveal);
      socket.off("game:leaderboard", onLeaderboard);
    };
  }, [socket, setError, setPhase, setLeaderboard, setCurrentTurn]);

  // Cronómetro general de 60s
  useEffect(() => {
    if (!holderId || showReveal) return;

    const id = window.setInterval(() => {
      setTimer((t) => {
        if (t <= 1) {
          window.clearInterval(id);
          if (isHolder && !timeoutSentRef.current) {
            timeoutSentRef.current = true;
            socket.emit("game:answer", { answer: "" } as any, () => {});
          }
          return 0;
        }
        return t - 1;
      });
    }, 1000);

    return () => window.clearInterval(id);
  }, [holderId, isHolder, showReveal, socket]);

  const isLow = timer <= 10;
  const pct = Math.max(0, Math.min(100, (timer / 60) * 100));

  const handleAnswer = (answer: string) => {
    if (showReveal || !isHolder) return;
    setSelectedAnswer(answer);
    socket.emit("game:answer", { answer } as any, (response: any) => {
      if (response?.error) setError(response.error);
    });
  };

  return (
    <div className="screen">
      <header className="game-top">
        <div className="game-meta">
          <span className="game-meta-label">Minijuego</span>
          <span className="game-meta-title">Papa caliente</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className={`turn-pill${isHolder ? " me" : ""}`}>
            {isHolder ? "🥔 ¡Tenés la papa!" : `Ronda ${currentRound}`}
          </span>
          <div className="timer-wrap">
            <span className={`timer-value${isLow ? " low" : ""}`}>{timer}s</span>
          </div>
        </div>
      </header>

      <div className="timer-bar">
        <div
          className={`timer-fill${isLow ? " low" : ""}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <main className="page" style={{ paddingTop: 0 }}>
        <section className="potato-card">
          <div className="potato-emoji">🥔</div>
          <h2 className={`potato-holder${isHolder ? " me" : ""}`}>
            {isHolder
              ? "¡Tú tenés la papa!"
              : holderId
              ? `${holderName} tiene la papa`
              : "Repartiendo papas…"}
          </h2>

          {!question && (
            <div className="host-hint">
              <span>{isHolder ? "Preparate para responder…" : "Esperando la pregunta…"}</span>
            </div>
          )}

          {question && (
            <>
              <h3 className="question-text" style={{ fontSize: "1.25rem" }}>
                {question.enunciado}
              </h3>

              {question.media_url && (
                <div className="question-media">
                  {question.media_type === "audio" ? (
                    <audio controls autoPlay src={question.media_url} />
                  ) : (
                    <img src={question.media_url} alt="Pregunta" />
                  )}
                </div>
              )}

              <div className="option-grid" style={{ gridTemplateColumns: "1fr" }}>
                {(question.opciones ?? []).map((op: string, i: number) => {
                  const isSelected = selectedAnswer === op;
                  const isCorrect = showReveal && op === question.correcta;
                  const isWrong = showReveal && isSelected && op !== question.correcta;
                  return (
                    <button
                      key={`${op}-${i}`}
                      className={`option${isSelected ? " selected" : ""}${
                        isCorrect ? " correct" : ""
                      }${isWrong ? " wrong" : ""}`}
                      onClick={() => handleAnswer(op)}
                      disabled={showReveal || !isHolder}
                    >
                      <span className="option-key">{OPTION_KEYS[i] ?? i + 1}</span>
                      <span>{op}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </section>

        {showReveal && question && (
          <div
            className={`reveal-banner${
              selectedAnswer === question.correcta ? " ok" : " bad"
            }`}
          >
            {selectedAnswer === question.correcta
              ? "✅ ¡Correcto! La papa pasa al siguiente"
              : "💥 ¡Explotó la papa! Quedaste eliminado de la ronda"}
          </div>
        )}
      </main>
    </div>
  );
}
