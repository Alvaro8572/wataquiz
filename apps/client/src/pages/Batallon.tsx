import { useEffect, useRef, useState } from "react";
import { useStore, type PowerUpType } from "../store";
import { getSocket } from "../lib/socket";
import { playSfx, useTiempoTick } from "../lib/sfx";

const OPTION_KEYS = ["A", "B", "C", "D"];

const POWERUP_META: Array<{ type: PowerUpType; label: string; icon: string }> = [
  { type: "plusFive", label: "+5 pts", icon: "⭐" },
  { type: "discard", label: "Descartar una respuesta", icon: "🗑️" },
  { type: "fiftyFifty", label: "50/50", icon: "⚖️" },
  { type: "shield", label: "Escudo", icon: "🛡️" },
  { type: "sword", label: "Espada", icon: "⚔️" },
  { type: "revealAnswer", label: "Decir la respuesta", icon: "💡" },
];

type RouletteEvent = {
  stage: "tematica" | "subtematica";
  options: string[];
  selected: string;
  duration_ms: number;
  turn: string;
  round: number;
  tematica?: string;
};

type QuestionEvent = {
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
};

type RevealEvent = {
  correcta: string;
  explicacion?: string;
  answer?: string;
  correct: boolean;
  points: number;
  bonus: number;
  answeredBy?: string;
  timedOut: boolean;
  round?: number;
};

export function Batallon() {
  const {
    session,
    players,
    currentRound,
    currentTurn,
    currentMinigame,
    turnOrder,
    setError,
    setPhase,
    setCurrentRound,
    setCurrentTurn,
    setLeaderboard,
    powerUpInventory,
    usedPowerUpThisRound,
    setPowerUpInventory,
    setUsedPowerUpThisRound,
  } = useStore();

  const socket = getSocket();
  const [roulette, setRoulette] = useState<RouletteEvent | null>(null);
  const [rouletteDisplay, setRouletteDisplay] = useState("");
  const [rouletteStopped, setRouletteStopped] = useState(false);
  const [question, setQuestion] = useState<QuestionEvent | null>(null);
  const [timer, setTimer] = useState(15);
  const [totalTimer, setTotalTimer] = useState(15);
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [answerLocked, setAnswerLocked] = useState(false);
  const [showReveal, setShowReveal] = useState(false);
  const [revealData, setRevealData] = useState<RevealEvent | null>(null);
  const [mediaError, setMediaError] = useState(false);
  const mediaRef = useRef<HTMLMediaElement | null>(null);

  useEffect(() => {
    if (!socket) return;

    const resetRoundState = () => {
      setRoulette(null);
      setQuestion(null);
      setSelectedAnswer(null);
      setAnswerLocked(false);
      setShowReveal(false);
      setRevealData(null);
      setMediaError(false);
      setTimer(15);
      setTotalTimer(15);
    };

    const onRoundStart = (data: any) => {
      if (typeof data?.round === "number") setCurrentRound(data.round);
      setCurrentTurn(data?.turn ?? null);
      setUsedPowerUpThisRound(false);
      resetRoundState();
    };

    const onRoulette = (data: RouletteEvent) => {
      if (typeof data?.round === "number") setCurrentRound(data.round);
      setCurrentTurn(data?.turn ?? null);
      setRoulette({ ...data });
      setQuestion(null);
      setSelectedAnswer(null);
      setAnswerLocked(false);
      setShowReveal(false);
      setRevealData(null);
      setMediaError(false);
      setTimer(15);
      setTotalTimer(15);
    };

    const onQuestion = (data: QuestionEvent) => {
      if (typeof data?.round === "number") setCurrentRound(data.round);
      setCurrentTurn(data?.turn ?? null);
      const secs = data.timer_ms ? Math.ceil(data.timer_ms / 1000) : 15;
      setRoulette(null);
      setQuestion(data);
      setTimer(secs);
      setTotalTimer(secs);
      setSelectedAnswer(null);
      setAnswerLocked(false);
      setShowReveal(false);
      setRevealData(null);
      setMediaError(false);
      setUsedPowerUpThisRound(false);
    };

    const onReveal = (data: RevealEvent) => {
      if (typeof data?.round === "number") setCurrentRound(data.round);
      setShowReveal(true);
      setRevealData(data);
      setAnswerLocked(true);
      playSfx(data.correct ? "acierto" : "error");
    };

    const onLeaderboard = (data: any) => {
      const st = useStore.getState();
      st.setLeaderboard(data?.players ?? []);
      st.setPhase("leaderboard");
    };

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

    const onPowerUpUsed = (data: any) => {
      const st = useStore.getState();
      if (
        data?.session_id &&
        st.session?.id === data.session_id &&
        data?.effect?.retry === true
      ) {
        onShieldRetry();
      }
    };

    socket.on("game:roundStart", onRoundStart);
    socket.on("game:roulette", onRoulette);
    socket.on("game:question", onQuestion);
    socket.on("game:reveal", onReveal);
    socket.on("game:leaderboard", onLeaderboard);
    socket.on("game:powerupOptions", onPowerUpOptions);
    socket.on("game:powerupShieldRetry", onShieldRetry);
    socket.on("game:powerupUsed", onPowerUpUsed);

    return () => {
      socket.off("game:roundStart", onRoundStart);
      socket.off("game:roulette", onRoulette);
      socket.off("game:question", onQuestion);
      socket.off("game:reveal", onReveal);
      socket.off("game:leaderboard", onLeaderboard);
      socket.off("game:powerupOptions", onPowerUpOptions);
      socket.off("game:powerupShieldRetry", onShieldRetry);
      socket.off("game:powerupUsed", onPowerUpUsed);
    };
  }, [
    socket,
    setPhase,
    setCurrentRound,
    setCurrentTurn,
    setLeaderboard,
    setUsedPowerUpThisRound,
  ]);

  // Animación de la ruleta: cicla opciones durante duration_ms y se detiene en selected
  useEffect(() => {
    if (!roulette) return;

    const options =
      roulette.options && roulette.options.length > 0
        ? roulette.options
        : [roulette.selected];
    const duration = Math.max(0, Number(roulette.duration_ms) || 0);

    setRouletteStopped(false);
    setRouletteDisplay(options[0]);

    if (duration <= 0) {
      setRouletteDisplay(roulette.selected);
      setRouletteStopped(true);
      return;
    }

    let idx = 0;
    const intervalId = window.setInterval(() => {
      idx = (idx + 1) % options.length;
      setRouletteDisplay(options[idx]);
    }, 80);

    const stopId = window.setTimeout(() => {
      window.clearInterval(intervalId);
      setRouletteDisplay(roulette.selected);
      setRouletteStopped(true);
    }, duration);

    return () => {
      window.clearInterval(intervalId);
      window.clearTimeout(stopId);
    };
  }, [roulette]);

  // Cuenta regresiva visual (el timeout lo maneja el servidor)
  useEffect(() => {
    if (!question || showReveal) return;

    const id = window.setInterval(() => {
      setTimer((t) => {
        if (t <= 1) {
          window.clearInterval(id);
          return 0;
        }
        return t - 1;
      });
    }, 1000);

    return () => window.clearInterval(id);
  }, [question, showReveal]);

  // Autoplay best-effort para audio/video (los navegadores pueden bloquearlo)
  useEffect(() => {
    if (!question || !question.media_url) return;
    const el = mediaRef.current;
    if (!el) return;
    const playPromise = el.play();
    if (playPromise) playPromise.catch(() => {});
  }, [question]);

  useTiempoTick(timer, Boolean(question) && !showReveal);

  const sessionId = session?.id ?? null;
  const waitingIsMyTurn = Boolean(sessionId) && currentTurn === sessionId;
  const questionIsMyTurn = Boolean(question) && sessionId === question?.turn;
  const pillIsMyTurn = question ? questionIsMyTurn : waitingIsMyTurn;
  const activeTurnId = question?.turn ?? roulette?.turn ?? currentTurn ?? null;
  const activeNickname =
    players.find((p) => p.session_id === activeTurnId)?.nickname ?? null;
  const hasTimer = Boolean(question);
  const isLow = hasTimer && timer <= 5;

  const orderedPlayers = turnOrder
    .map((id) => players.find((p) => p.session_id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  const turnOrderStrip =
    orderedPlayers.length > 0 ? (
      <div className="turn-order" aria-label="Orden sorteado de turnos">
        <span className="turn-order-label">Orden sorteado</span>
        <div className="turn-order-list">
          {orderedPlayers.map((p, idx) => (
            <span
              key={p.session_id}
              className={`turn-order-chip${
                p.session_id === activeTurnId ? " active" : ""
              }${p.session_id === sessionId ? " me" : ""}`}
            >
              <span className="turn-order-num">{idx + 1}</span>
              {p.nickname}
            </span>
          ))}
        </div>
      </div>
    ) : null;

  const header = (
    <header className="game-top">
      <div className="game-meta">
        <span className="game-meta-label">Minijuego</span>
        <span className="game-meta-title">
          {currentMinigame === "papa_caliente"
            ? "Papa caliente"
            : currentMinigame === "batallon"
              ? "Batallón"
              : "Preguntas"}
        </span>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span className={`turn-pill${pillIsMyTurn ? " me" : ""}`}>
          {pillIsMyTurn ? "🎯 Es tu turno" : `Ronda ${currentRound}`}
        </span>
        <div className="timer-wrap">
          <span className={`timer-value${isLow ? " low" : ""}`}>
            {hasTimer ? `${timer}s` : "--"}
          </span>
        </div>
      </div>
    </header>
  );

  if (roulette) {
    return (
      <div className="screen">
        {header}
        {turnOrderStrip}
        <main className="page page-wide" style={{ paddingTop: 0 }}>
          <section className="roulette-stage">
            <span className="roulette-label">
              {roulette.stage === "subtematica" ? "Subtemática" : "Temática"}
            </span>
            {roulette.stage === "subtematica" && roulette.tematica && (
              <span className="chip">{roulette.tematica}</span>
            )}
            <div
              className={`roulette-text${
                rouletteStopped ? " stopped" : " spinning"
              }`}
            >
              {rouletteStopped ? roulette.selected : rouletteDisplay}
            </div>
          </section>
        </main>
      </div>
    );
  }

  if (!question) {
    return (
      <div className="screen">
        {header}
        {turnOrderStrip}
        <div className="waiting-screen">
          <div className="waiting-emoji">🤔</div>
          <h1 className="title-lg" style={{ margin: 0 }}>
            Batallón
          </h1>
          <p className="muted" style={{ margin: 0 }}>
            {waitingIsMyTurn
              ? "¡Es tu turno! Preparando pregunta…"
              : "Preparando pregunta…"}{" "}
            <span className="dots">
              <span />
              <span />
              <span />
            </span>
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
  const isMyTurn = questionIsMyTurn;

  return (
    <div className="screen">
      {header}
      {turnOrderStrip}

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
                  style={{ maxWidth: "100%", maxHeight: 240, borderRadius: 14 }}
                  onError={() => setMediaError(true)}
                />
              )}
            </div>
          )}

          <div className="option-grid">
            {(question.opciones ?? []).map((op: string, i: number) => {
              const isSelected = selectedAnswer === op;
              const isCorrect =
                showReveal && Boolean(revealData) && op === revealData?.correcta;
              const isWrong =
                showReveal &&
                Boolean(revealData) &&
                isSelected &&
                op !== revealData?.correcta;
              return (
                <button
                  key={`${op}-${i}`}
                  className={`option${isSelected ? " selected" : ""}${
                    isCorrect ? " correct" : ""
                  }${isWrong ? " wrong" : ""}`}
                  onClick={() => handleAnswer(op)}
                  disabled={!isMyTurn || showReveal || answerLocked}
                >
                  <span className="option-key">
                    {OPTION_KEYS[i] ?? i + 1}
                  </span>
                  <span>{op}</span>
                </button>
              );
            })}
          </div>

          <div className="powerup-row" aria-label="Tus power-ups">
            {POWERUP_META.map((meta) => {
              const count = powerUpInventory[meta.type] ?? 0;
              const disabled =
                !isMyTurn || showReveal || usedPowerUpThisRound || count <= 0;
              return (
                <button
                  key={meta.type}
                  type="button"
                  className={`powerup-circle${disabled ? " disabled" : ""}`}
                  title={meta.label}
                  aria-label={`${meta.label} (tenés ${count})`}
                  disabled={disabled}
                  onClick={() => handlePowerUp(meta.type)}
                >
                  <span className="powerup-icon" aria-hidden="true">
                    {meta.icon}
                  </span>
                  <span className="powerup-badge">{count}</span>
                </button>
              );
            })}
          </div>

          {!isMyTurn && !showReveal && (
            <div className="waiting-turn">
              <span className="dots">
                <span />
                <span />
                <span />
              </span>
              {activeNickname ? (
                <span>
                  Turno de <strong>{activeNickname}</strong> · Espera tu turno
                </span>
              ) : (
                <span>Esperando la respuesta del jugador activo…</span>
              )}
            </div>
          )}
        </section>

        {showReveal && revealData && (
          <div
            className={`reveal-banner${revealData.correct ? " ok" : " bad"}`}
          >
            {revealData.correct ? (
              <>
                ✅ ¡Correcto! +{revealData.points} pts
                {revealData.bonus > 0 && (
                  <span className="reveal-bonus">
                    ⚡ +{revealData.bonus} bonus
                  </span>
                )}
              </>
            ) : revealData.timedOut ? (
              <>
                ⏰ Se acabó el tiempo · La respuesta era{" "}
                <strong>{revealData.correcta}</strong>
              </>
            ) : (
              <>
                ❌ Incorrecto · La respuesta era{" "}
                <strong>{revealData.correcta}</strong>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );

  function handleAnswer(answer: string) {
    if (!question || showReveal || !isMyTurn || answerLocked) return;
    setSelectedAnswer(answer);
    setAnswerLocked(true);
    socket.emit("game:answer", { answer } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setAnswerLocked(false);
        setSelectedAnswer(null);
      } else if (response?.shieldRetry) {
        // El escudo absorbe el fallo: se puede responder de nuevo.
        setAnswerLocked(false);
        setSelectedAnswer(null);
      }
    });
  }

  function handlePowerUp(powerUpType: PowerUpType) {
    if (!question || showReveal || !isMyTurn || usedPowerUpThisRound) return;
    if ((powerUpInventory[powerUpType] ?? 0) <= 0) return;
    socket.emit(
      "game:usePowerUp",
      { powerUpType } as any,
      (response: any) => {
        if (response?.error) {
          setError(response.error);
          return;
        }
        if (response?.ok) {
          setUsedPowerUpThisRound(true);
          setPowerUpInventory(
            {
              ...useStore.getState().powerUpInventory,
              [powerUpType]: Math.max(
                0,
                (useStore.getState().powerUpInventory[powerUpType] ?? 0) - 1
              ),
            },
            true
          );
          if (powerUpType === "discard" || powerUpType === "fiftyFifty") {
            const opciones = response?.effect?.opciones;
            if (Array.isArray(opciones)) {
              setQuestion((prev) =>
                prev ? { ...prev, opciones } : prev
              );
            }
          }
        }
      }
    );
  }
}
