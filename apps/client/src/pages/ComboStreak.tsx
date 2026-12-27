import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { avatarUrl } from "../lib/avatars";
import { PowerUpBar } from "../components/PowerUpBar";
import { playSfx, useTiempoTick } from "../lib/sfx";

const OPTION_KEYS = ["A", "B", "C", "D"];
const DEFAULT_TIMER_MS = 15000;
const CATEGORY_REVEAL_MS = 700;

type ComboRoundStartEvent = {
  minigame?: string;
  round?: number;
  totalRounds?: number;
  turn?: string | null;
  tematica?: string;
  subtematica?: string;
};

type ComboQuestionEvent = {
  minigame?: string;
  id: string;
  tematica?: string;
  subtematica?: string;
  tipo?: string;
  enunciado: string;
  opciones: string[];
  media_url?: string;
  media_type?: string;
  timer_ms?: number;
  turn: string;
  round: number;
  total_rounds?: number;
  question_index?: number;
  streak?: number;
  multiplier?: number;
  points?: number;
};

type ComboRevealEvent = {
  minigame?: string;
  correcta: string;
  answer?: string;
  correct: boolean;
  timedOut?: boolean;
  points: number;
  multiplier?: number;
  streak?: number;
  roundPoints?: number;
  answeredBy?: string;
  roundOver?: boolean;
  reason?: "correct" | "wrong" | "timeout" | "max_streak";
  awarded?: Array<{ session_id: string; points: number }>;
  round?: number;
  total_rounds?: number;
  question_index?: number;
};

function formatMultiplier(multiplier: number): string {
  return `${Number.isInteger(multiplier) ? multiplier : multiplier.toFixed(1)}x`;
}

export function ComboStreakGame() {
  const session = useStore((s) => s.session);
  const isBatallonMode = useStore((s) => s.room?.config?.modo) === "batallon";
  const players = useStore((s) => s.players);
  const setError = useStore((s) => s.setError);

  const socket = getSocket();

  const [roundMeta, setRoundMeta] = useState<ComboRoundStartEvent | null>(
    null
  );
  const [categoryRevealed, setCategoryRevealed] = useState(false);
  const [question, setQuestion] = useState<ComboQuestionEvent | null>(null);
  const [reveal, setReveal] = useState<ComboRevealEvent | null>(null);
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [answerLocked, setAnswerLocked] = useState(false);
  const [timer, setTimer] = useState(0);
  const [totalTimer, setTotalTimer] = useState(15);
  const [mediaError, setMediaError] = useState(false);
  const mediaRef = useRef<HTMLMediaElement | null>(null);

  // Modo Batallón: opciones filtradas por power-up y reintento del escudo.
  useEffect(() => {
    if (!socket) return;
    const onPowerUpOptions = (data: any) => {
      if (Array.isArray(data?.opciones)) {
        setQuestion((prev) =>
          prev ? { ...prev, opciones: data.opciones } : prev
        );
      }
    };
    const onShieldRetry = () => {
      setAnswerLocked(false);
      setSelectedAnswer(null);
    };
    socket.on("game:powerupOptions", onPowerUpOptions);
    socket.on("game:powerupShieldRetry", onShieldRetry);
    return () => {
      socket.off("game:powerupOptions", onPowerUpOptions);
      socket.off("game:powerupShieldRetry", onShieldRetry);
    };
  }, [socket]);

  useEffect(() => {
    if (!socket) return;

    const onRoundStart = (data: ComboRoundStartEvent) => {
      setRoundMeta(data);
      setQuestion(null);
      setReveal(null);
      setSelectedAnswer(null);
      setAnswerLocked(false);
      setMediaError(false);
      setTimer(0);
      setTotalTimer(15);
      const st = useStore.getState();
      if (typeof data?.round === "number") st.setCurrentRound(data.round);
      st.setCurrentTurn(data?.turn ?? null);
    };

    const onQuestion = (data: ComboQuestionEvent) => {
      const secs = Math.max(
        1,
        Math.ceil((data.timer_ms ?? DEFAULT_TIMER_MS) / 1000)
      );
      setRoundMeta((prev) => ({
        minigame: "combostreak",
        round: data.round,
        totalRounds: data.total_rounds ?? prev?.totalRounds ?? 1,
        turn: data.turn,
        tematica: data.tematica ?? prev?.tematica ?? "",
        subtematica: data.subtematica ?? prev?.subtematica ?? "",
      }));
      setQuestion(data);
      setReveal(null);
      setSelectedAnswer(null);
      setAnswerLocked(false);
      setMediaError(false);
      setTimer(secs);
      setTotalTimer(secs);
      const st = useStore.getState();
      if (typeof data.round === "number") st.setCurrentRound(data.round);
      st.setCurrentTurn(data.turn ?? null);
    };

    const onReveal = (data: ComboRevealEvent) => {
      setReveal(data);
      setAnswerLocked(true);
      playSfx(data.correct ? "acierto" : "error");
    };

    const onLeaderboard = (data: any) => {
      const st = useStore.getState();
      st.setLeaderboard(data?.players ?? []);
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
  }, [socket]);

  // Small category "spin" before revealing the round's category.
  useEffect(() => {
    if (!roundMeta) return;
    setCategoryRevealed(false);
    const id = window.setTimeout(
      () => setCategoryRevealed(true),
      CATEGORY_REVEAL_MS
    );
    return () => window.clearTimeout(id);
  }, [roundMeta]);

  // Visual countdown only; the server owns the authoritative timeout.
  useEffect(() => {
    if (!question || reveal) return;
    const id = window.setInterval(() => {
      setTimer((current) => (current <= 1 ? 0 : current - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [question, reveal]);

  // Best-effort autoplay for audio/video media.
  useEffect(() => {
    if (!question || !question.media_url) return;
    const element = mediaRef.current;
    if (!element) return;
    const playPromise = element.play();
    if (playPromise) playPromise.catch(() => {});
  }, [question]);

  useTiempoTick(timer, Boolean(question) && !reveal);

  const sessionId = session?.id ?? null;
  const activeTurnId = question?.turn ?? roundMeta?.turn ?? null;
  const activePlayer = players.find((p) => p.session_id === activeTurnId);
  const activeNickname = activePlayer?.nickname ?? "Alguien";
  const isMeActive = Boolean(sessionId && activeTurnId === sessionId);

  const roundNumber = question?.round ?? roundMeta?.round ?? 1;
  const totalRounds = question?.total_rounds ?? roundMeta?.totalRounds ?? 1;
  const isMyTurn = Boolean(question && sessionId && question.turn === sessionId);
  const timerVisible = Boolean(question) && !reveal;
  const isLow = timerVisible && timer <= 3;
  const pct = Math.max(
    0,
    Math.min(100, (timer / Math.max(1, totalTimer)) * 100)
  );

  const categoryTematica =
    question?.tematica ?? roundMeta?.tematica ?? "";
  const categorySubtematica =
    question?.subtematica ?? roundMeta?.subtematica ?? "";
  const questionIndex = reveal?.question_index ?? question?.question_index ?? 1;
  const multiplier = reveal?.multiplier ?? question?.multiplier ?? 1;

  const isGifOrImage =
    question?.media_type === "image" ||
    (question?.media_type === "video" &&
      typeof question?.media_url === "string" &&
      /\.(gif|png|jpe?g|webp)$/i.test(question.media_url));

  const handleAnswer = (answer: string) => {
    if (!question || reveal || !isMyTurn || answerLocked) return;
    setSelectedAnswer(answer);
    setAnswerLocked(true);
    socket.emit("game:answer", { answer } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setAnswerLocked(false);
        setSelectedAnswer(null);
      } else if (response?.shieldRetry) {
        setAnswerLocked(false);
        setSelectedAnswer(null);
      }
    });
  };

  const revealMessage = () => {
    if (!reveal) return null;
    if (reveal.correct) {
      if (reveal.reason === "max_streak") {
        return (
          <>
            🔥 ¡Combo completo! +{reveal.points} pts
            <span className="combo-reveal-detail">
              {" "}
              · {reveal.roundPoints ?? 0} pts en la ronda
            </span>
          </>
        );
      }
      return (
        <>
          ✅ ¡Correcto! +{reveal.points} pts
          <span className="combo-reveal-detail">
            {" "}
            · Racha {reveal.streak ?? 0}/5 · ×
            {formatMultiplier(reveal.multiplier ?? 1)}
          </span>
        </>
      );
    }
    const kept = reveal.roundPoints ?? 0;
    if (reveal.timedOut) {
      return (
        <>
          ⏰ Se acabó el tiempo · La respuesta era{" "}
          <strong>{reveal.correcta}</strong>
          <span className="combo-reveal-detail"> · Conservás {kept} pts</span>
        </>
      );
    }
    return (
      <>
        ❌ Incorrecto · La respuesta era <strong>{reveal.correcta}</strong>
        <span className="combo-reveal-detail"> · Conservás {kept} pts</span>
      </>
    );
  };

  return (
    <div className="screen combo-screen">
      <header className="game-top">
        <div className="game-meta">
          <span className="game-meta-label">Minijuego</span>
          <span className="game-meta-title">ComboStreak</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span
            className={`turn-pill${isMyTurn && question ? " me" : ""}`}
          >
            {isMyTurn && question
              ? "🎯 ¡Tu turno!"
              : `Ronda ${roundNumber}/${totalRounds}`}
          </span>
          <div className="timer-wrap">
            <span className={`timer-value${isLow ? " low" : ""}`}>
              {timerVisible ? `${timer}s` : "--"}
            </span>
          </div>
        </div>
      </header>

      <div className="timer-bar">
        <div
          className={`timer-fill${isLow ? " low" : ""}`}
          style={{ width: `${timerVisible ? pct : 0}%` }}
        />
      </div>

      <main className="page page-wide combo-main">
        {!question && !reveal && (
          <section className="combo-category-stage">
            {roundMeta ? (
              <>
                <div className="combo-category-head">
                  <span className="chip">
                    Ronda {roundNumber}/{totalRounds}
                  </span>
                  <span className={`combo-player-chip${isMeActive ? " me" : ""}`}>
                    {activePlayer && (
                      <img
                        src={avatarUrl(activePlayer.avatar_id)}
                        alt=""
                        className="combo-mini-avatar"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.visibility =
                            "hidden";
                        }}
                      />
                    )}
                    {isMeActive ? "Tu racha" : activeNickname}
                  </span>
                </div>

                <span className="roulette-label">Categoría</span>
                {categoryRevealed ? (
                  <div className="combo-category-reveal">
                    <span className="combo-category-main">
                      {categoryTematica}
                    </span>
                    {categorySubtematica ? (
                      <span className="chip combo-category-sub">
                        {categorySubtematica}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <div className="roulette-text spinning combo-category-spin">
                    Eligiendo…
                  </div>
                )}

                <p className="muted combo-category-hint">
                  {isMeActive
                    ? "¡Preparate! La racha arranca con 15 s."
                    : `Turno de ${activeNickname} · racha de hasta 5 preguntas`}
                </p>
              </>
            ) : (
              <div className="waiting-screen" style={{ padding: 0 }}>
                <div className="waiting-emoji">🔥</div>
                <h1 className="title-lg" style={{ margin: 0 }}>
                  ComboStreak
                </h1>
                <p className="muted" style={{ margin: 0 }}>
                  Preparando la primera ronda…{" "}
                  <span className="dots">
                    <span />
                    <span />
                    <span />
                  </span>
                </p>
              </div>
            )}
          </section>
        )}

        {question && (
          <section className="question-card combo-question-card">
            <div className="combo-question-head">
              <span className="chip">
                {roundNumber}/{totalRounds}
              </span>
              <span className={`combo-player-chip${isMyTurn ? " me" : ""}`}>
                {isMyTurn ? "🎯 ¡Tu turno!" : `Turno de ${activeNickname}`}
              </span>
              {categoryTematica ? (
                <span className="chip">
                  {categoryTematica}
                  {categorySubtematica ? ` · ${categorySubtematica}` : ""}
                </span>
              ) : null}
              <span className="combo-multiplier-chip">
                🔥 {questionIndex}/5 · ×{formatMultiplier(multiplier)}
              </span>
            </div>

            <h2 className="question-text combo-question-text">
              {question.enunciado}
            </h2>

            {question.media_url && (
              <div className="question-media combo-question-media">
                {mediaError ? (
                  <div className="media-error">
                    No se pudo cargar el medio de la pregunta
                  </div>
                ) : isGifOrImage ? (
                  <img
                    src={question.media_url}
                    alt="Pregunta"
                    onError={() => setMediaError(true)}
                  />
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
                ) : (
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
                    style={{
                      maxWidth: "100%",
                      maxHeight: 180,
                      borderRadius: 14,
                    }}
                    onError={() => setMediaError(true)}
                  />
                )}
              </div>
            )}

            <div className="option-grid combo-options">
              {(question.opciones ?? []).map((option, index) => {
                const isSelected = selectedAnswer === option;
                const isCorrect =
                  Boolean(reveal) && option === reveal?.correcta;
                const isWrong =
                  Boolean(reveal) &&
                  isSelected &&
                  option !== reveal?.correcta;
                return (
                  <button
                    key={`${option}-${index}`}
                    className={`option${isSelected ? " selected" : ""}${
                      isCorrect ? " correct" : ""
                    }${isWrong ? " wrong" : ""}`}
                    onClick={() => handleAnswer(option)}
                    disabled={!isMyTurn || Boolean(reveal) || answerLocked}
                  >
                    <span className="option-key">
                      {OPTION_KEYS[index] ?? index + 1}
                    </span>
                    <span>{option}</span>
                  </button>
                );
              })}
            </div>

            {isBatallonMode && (
              <PowerUpBar
                enabled={isMyTurn && !reveal && !answerLocked}
                onOptionsFiltered={(opciones) =>
                  setQuestion((prev) =>
                    prev ? { ...prev, opciones } : prev
                  )
                }
              />
            )}

            {!isMyTurn && !reveal && (
              <div className="waiting-turn combo-waiting-turn">
                <span className="dots">
                  <span />
                  <span />
                  <span />
                </span>
                <span>
                  Turno de <strong>{activeNickname}</strong> · La racha es suya
                </span>
              </div>
            )}

            {reveal && (
              <div
                className={`reveal-banner combo-reveal${
                  reveal.correct ? " ok" : " bad"
                }`}
                role="status"
                aria-live="polite"
              >
                {revealMessage()}
              </div>
            )}
          </section>
        )}

        {!question && reveal && (
          <section className="combo-category-stage">
            <div
              className={`reveal-banner combo-reveal${
                reveal.correct ? " ok" : " bad"
              }`}
              role="status"
              aria-live="polite"
            >
              {revealMessage()}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
