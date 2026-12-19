import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";

const OPTION_KEYS = ["A", "B", "C", "D"];

export function Preguntas() {
  const {
    setError,
    setPhase,
    setCurrentTurn,
    currentRound,
    setCurrentRound,
    setLeaderboard,
    currentMinigame,
  } = useStore();

  const socket = getSocket();
  const [question, setQuestion] = useState<any>(null);
  const [timer, setTimer] = useState(15);
  const [totalTimer, setTotalTimer] = useState(15);
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [showReveal, setShowReveal] = useState(false);
  const [revealData, setRevealData] = useState<any>(null);
  const [isMyTurn, setIsMyTurn] = useState(false);
  const timeoutSentRef = useRef(false);

  useEffect(() => {
    if (!socket) return;

    const onRoundStart = (data: any) => {
      const st = useStore.getState();
      st.setCurrentRound(data.round);
      st.setCurrentTurn(data.turn);
      setIsMyTurn(st.session?.id === data.turn);
      setQuestion(null);
      setSelectedAnswer(null);
      setShowReveal(false);
      setRevealData(null);
      setTimer(15);
      setTotalTimer(15);
      timeoutSentRef.current = false;
    };

    const onQuestion = (data: any) => {
      const secs = data.timer_ms ? Math.ceil(data.timer_ms / 1000) : 15;
      setQuestion(data);
      setTimer(secs);
      setTotalTimer(secs);
      setSelectedAnswer(null);
      setShowReveal(false);
      setRevealData(null);
      timeoutSentRef.current = false;
    };

    const onReveal = (data: any) => {
      setShowReveal(true);
      setRevealData(data);
    };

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
  }, [socket, setError, setPhase, setCurrentRound, setCurrentTurn, setLeaderboard]);

  // Cuenta regresiva
  useEffect(() => {
    if (!question || showReveal) return;

    const id = window.setInterval(() => {
      setTimer((t) => {
        if (t <= 1) {
          window.clearInterval(id);
          if (!timeoutSentRef.current) {
            timeoutSentRef.current = true;
            socket.emit("game:answer", { answer: "" } as any, () => {});
          }
          return 0;
        }
        return t - 1;
      });
    }, 1000);

    return () => window.clearInterval(id);
  }, [question, showReveal, socket]);

  const isLow = timer <= 5;

  if (!question) {
    return (
      <div className="screen">
        <div className="waiting-screen">
          <div className="waiting-emoji">🤔</div>
          <h1 className="title-lg" style={{ margin: 0 }}>
            Preguntas
          </h1>
          <p className="muted" style={{ margin: 0 }}>
            {isMyTurn ? (
              <>
                ¡Es tu turno!{" "}
                <span className="dots">
                  <span />
                  <span />
                  <span />
                </span>
              </>
            ) : (
              <>
                Esperando turno
                <span className="dots" style={{ marginLeft: 8 }}>
                  <span />
                  <span />
                  <span />
                </span>
              </>
            )}
          </p>
        </div>
      </div>
    );
  }

  const isGifOrImage =
    question.media_type === "image" ||
    (question.media_type === "video" &&
      typeof question.media_url === "string" &&
      /\.(gif|png|jpe?g|webp)$/i.test(question.media_url));

  const pct = Math.max(0, Math.min(100, (timer / Math.max(1, totalTimer)) * 100));

  return (
    <div className="screen">
      <header className="game-top">
        <div className="game-meta">
          <span className="game-meta-label">Minijuego</span>
          <span className="game-meta-title">
            {currentMinigame === "papa_caliente" ? "Papa caliente" : "Preguntas"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className={`turn-pill${isMyTurn ? " me" : ""}`}>
            {isMyTurn ? "🎯 Es tu turno" : `Ronda ${currentRound}`}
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
        <section className="question-card">
          <h2 className="question-text">{question.enunciado}</h2>

          {question.media_url && (
            <div className="question-media">
              {isGifOrImage ? (
                <img src={question.media_url} alt="Pregunta" />
              ) : question.media_type === "audio" ? (
                <audio controls autoPlay src={question.media_url} />
              ) : (
                <video
                  controls
                  autoPlay
                  muted
                  src={question.media_url}
                  style={{ maxWidth: "100%", maxHeight: 240, borderRadius: 14 }}
                />
              )}
            </div>
          )}

          <div className="option-grid">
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
                  disabled={showReveal || !isMyTurn}
                >
                  <span className="option-key">{OPTION_KEYS[i] ?? i + 1}</span>
                  <span>{op}</span>
                </button>
              );
            })}
          </div>
        </section>

        {showReveal && (
          <div
            className={`reveal-banner${
              selectedAnswer === question.correcta ? " ok" : " bad"
            }`}
          >
            {selectedAnswer === question.correcta ? (
              <>✅ ¡Correcto!</>
            ) : (
              <>
                ❌ Incorrecto · La respuesta era{" "}
                <strong>{revealData?.correcta ?? question.correcta}</strong>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );

  function handleAnswer(answer: string) {
    if (showReveal || !isMyTurn) return;
    setSelectedAnswer(answer);
    socket.emit("game:answer", { answer } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
      }
    });
  }
}
