import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { avatarUrl } from "../lib/avatars";
import { PowerUpBar } from "../components/PowerUpBar";
import { playSfx, useTiempoTick } from "../lib/sfx";

const OPTION_KEYS = ["A", "B", "C", "D"];
const DEFAULT_TURN_MS = 30000;

type PapaQuestionEvent = {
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
  minigame?: string;
};

type PapaRevealEvent = {
  correcta: string;
  explicacion?: string;
  answer?: string;
  correct: boolean;
  points: number;
  bonus?: number;
  answeredBy?: string;
  timedOut?: boolean;
  exploded?: boolean;
  eliminated?: string | null;
  nextHolder?: string | null;
  winner?: string | null;
  roundOver?: boolean;
  aliveIds?: string[];
  awarded?: Array<{ session_id: string; points: number }>;
  timer_ms?: number;
};

type PapaRoundStartEvent = {
  round: number;
  turn: string | null;
  aliveIds?: string[];
  eliminatedIds?: string[];
  passOrder?: string[];
  totalRounds?: number;
};

type PapaPassEvent = {
  from: string;
  to: string;
  round: number;
  exploded?: boolean;
};

export function PapaCalienteGame() {
  const session = useStore((s) => s.session);
  const isBatallonMode = useStore((s) => s.room?.config?.modo) === "batallon";
  const players = useStore((s) => s.players);
  const setError = useStore((s) => s.setError);

  const socket = getSocket();

  const [order, setOrder] = useState<string[]>([]);
  const [aliveIds, setAliveIds] = useState<string[]>([]);
  const [eliminatedIds, setEliminatedIds] = useState<string[]>([]);
  const [holderId, setHolderId] = useState<string | null>(null);
  const [round, setRound] = useState(1);
  const [totalRounds, setTotalRounds] = useState(() =>
    Math.max(
      1,
      Number(useStore.getState().room?.config?.repeticiones?.papa_caliente ?? 1)
    )
  );
  const [question, setQuestion] = useState<PapaQuestionEvent | null>(null);
  const [reveal, setReveal] = useState<PapaRevealEvent | null>(null);
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [answerLocked, setAnswerLocked] = useState(false);
  const [timer, setTimer] = useState(30);
  const [totalTimer, setTotalTimer] = useState(30);
  const [mediaError, setMediaError] = useState(false);
  const mediaRef = useRef<HTMLMediaElement | null>(null);

  const [ringRotation, setRingRotation] = useState(0);
  const ringRotationRef = useRef(0);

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

    const resetTurnState = () => {
      setQuestion(null);
      setReveal(null);
      setSelectedAnswer(null);
      setAnswerLocked(false);
      setMediaError(false);
      setTimer(30);
      setTotalTimer(30);
    };

    const onRoundStart = (data: PapaRoundStartEvent) => {
      const st = useStore.getState();
      const fallbackOrder =
        st.turnOrder.length > 0
          ? st.turnOrder
          : st.players.map((p) => p.session_id);
      const passOrder =
        Array.isArray(data.passOrder) && data.passOrder.length > 0
          ? data.passOrder
          : fallbackOrder;
      setOrder(passOrder);
      setAliveIds(
        Array.isArray(data.aliveIds) && data.aliveIds.length > 0
          ? data.aliveIds
          : passOrder
      );
      setEliminatedIds(
        Array.isArray(data.eliminatedIds) ? data.eliminatedIds : []
      );
      setHolderId(data.turn ?? null);
      setRound(typeof data.round === "number" ? data.round : 1);
      const configuredRounds = Number(
        st.room?.config?.repeticiones?.papa_caliente ?? 1
      );
      setTotalRounds(
        typeof data.totalRounds === "number"
          ? data.totalRounds
          : Math.max(1, configuredRounds)
      );
      resetTurnState();
    };

    const onQuestion = (data: PapaQuestionEvent) => {
      setHolderId(data.turn);
      if (typeof data.round === "number") setRound(data.round);
      // The component may mount after the server emitted game:roundStart on
      // the very first turn; fall back to the store order/all-alive state.
      const st = useStore.getState();
      const fallbackOrder =
        st.turnOrder.length > 0
          ? st.turnOrder
          : st.players.map((p) => p.session_id);
      const fallbackAlive =
        fallbackOrder.length > 0 ? fallbackOrder : [data.turn];
      setOrder((prev) => (prev.length > 0 ? prev : fallbackAlive));
      setAliveIds((prev) => (prev.length > 0 ? prev : fallbackAlive));
      setEliminatedIds((prev) => prev);
      const secs = Math.max(
        1,
        Math.ceil((data.timer_ms ?? DEFAULT_TURN_MS) / 1000)
      );
      setQuestion(data);
      setReveal(null);
      setSelectedAnswer(null);
      setAnswerLocked(false);
      setMediaError(false);
      setTimer(secs);
      setTotalTimer(Math.ceil(DEFAULT_TURN_MS / 1000));
    };

    const onReveal = (data: PapaRevealEvent) => {
      setReveal(data);
      setAnswerLocked(true);
      if (data.exploded) {
        playSfx("explota");
      }
      if (data.roundOver && data.winner) {
        playSfx("ganador", data.exploded ? 400 : 0);
      } else if (!data.exploded) {
        playSfx(data.correct ? "acierto" : "error");
      }
      if (typeof data.timer_ms === "number") {
        setTimer(Math.max(0, Math.ceil(data.timer_ms / 1000)));
        setTotalTimer(Math.ceil(DEFAULT_TURN_MS / 1000));
      }
      if (Array.isArray(data.aliveIds)) {
        setAliveIds(data.aliveIds);
        setEliminatedIds((prev) => {
          const alive = new Set(data.aliveIds);
          const next = new Set(prev);
          for (const id of alive) next.delete(id);
          if (data.eliminated) next.add(data.eliminated);
          return Array.from(next);
        });
      } else if (data.eliminated) {
        setEliminatedIds((prev) =>
          prev.includes(data.eliminated!)
            ? prev
            : [...prev, data.eliminated!]
        );
      }
      if (data.roundOver && data.winner) {
        setHolderId(data.winner);
      }
    };

    const onPotatoPassed = (data: PapaPassEvent) => {
      if (data?.to) setHolderId(data.to);
    };

    const onLeaderboard = (data: any) => {
      const st = useStore.getState();
      st.setLeaderboard(data?.players ?? []);
      st.setPhase("leaderboard");
    };

    socket.on("game:roundStart", onRoundStart);
    socket.on("game:question", onQuestion);
    socket.on("game:reveal", onReveal);
    socket.on("game:potatoPassed", onPotatoPassed);
    socket.on("game:leaderboard", onLeaderboard);

    return () => {
      socket.off("game:roundStart", onRoundStart);
      socket.off("game:question", onQuestion);
      socket.off("game:reveal", onReveal);
      socket.off("game:potatoPassed", onPotatoPassed);
      socket.off("game:leaderboard", onLeaderboard);
    };
  }, [socket]);

  // Keep the current holder at the top of the carousel using the shortest
  // angular path so passes rotate one step instead of spinning full turns.
  useEffect(() => {
    if (!holderId || order.length === 0) return;
    const index = order.indexOf(holderId);
    if (index === -1) return;
    const step = 360 / order.length;
    const target = -index * step;
    const current = ringRotationRef.current;
    const desired = target + 360 * Math.round((current - target) / 360);
    ringRotationRef.current = desired;
    setRingRotation(desired);
  }, [holderId, order]);

  // Visual countdown for the shared 30s round clock. It keeps running across
  // passes/explosions; the server owns the authoritative timeout.
  useEffect(() => {
    if (!question || reveal?.roundOver) return;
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

  useTiempoTick(timer, Boolean(question) && !reveal?.roundOver);

  const sessionId = session?.id ?? null;
  const isHolder = Boolean(sessionId && holderId === sessionId);
  const inQuestionView = Boolean(question) && !reveal;
  const timerVisible = Boolean(question) && !reveal?.roundOver;
  const isLow = timer <= 10;
  const pct = Math.max(0, Math.min(100, (timer / Math.max(1, totalTimer)) * 100));

  const playerById = (id: string | null | undefined) =>
    id ? players.find((p) => p.session_id === id) : undefined;
  const holderName = playerById(holderId)?.nickname ?? "Alguien";
  const winnerName = playerById(reveal?.winner)?.nickname ?? null;
  const eliminatedName =
    playerById(reveal?.eliminated)?.nickname ?? null;
  const nextHolderName = playerById(reveal?.nextHolder)?.nickname ?? null;

  const orderedPlayers = (order.length > 0 ? order : players.map((p) => p.session_id))
    .map((id) => players.find((p) => p.session_id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));

  const activeNickname = playerById(question?.turn ?? holderId)?.nickname;
  const aliveCount =
    aliveIds.length > 0
      ? aliveIds.length
      : Math.max(0, orderedPlayers.length - eliminatedIds.length);
  const isGifOrImage =
    question?.media_type === "image" ||
    (question?.media_type === "video" &&
      typeof question?.media_url === "string" &&
      /\.(gif|png|jpe?g|webp)$/i.test(question.media_url));

  const handleAnswer = (answer: string) => {
    if (!question || reveal || !isHolder || answerLocked) return;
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
    if (reveal.roundOver && reveal.winner) {
      return (
        <>
          🏆 ¡{winnerName ?? "Alguien"} gana la ronda!
          {reveal.exploded && eliminatedName ? (
            <span className="papa-reveal-detail">
              {" "}
              · 💥 Explotó la papa de {eliminatedName}
            </span>
          ) : null}
        </>
      );
    }
    if (reveal.exploded) {
      return (
        <>
          {reveal.timedOut ? "⏰ Se acabó el tiempo: " : "💥 ¡Explotó la papa! "}
          {eliminatedName ?? "Un jugador"} queda eliminado
        </>
      );
    }
    if (reveal.correct) {
      return (
        <>
          ✅ ¡Correcto!
          {nextHolderName
            ? ` La papa pasa a ${nextHolderName}`
            : " La papa sigue girando"}
        </>
      );
    }
    return "La papa sigue girando…";
  };

  const ringCount = Math.max(1, orderedPlayers.length);
  const step = 360 / ringCount;

  return (
    <div
      className={`screen papa-screen${inQuestionView ? " papa-question-view" : ""}`}
    >
      <header className="game-top">
        <div className="game-meta">
          <span className="game-meta-label">Minijuego</span>
          <span className="game-meta-title">Papa caliente</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className={`turn-pill${isHolder ? " me" : ""}`}>
            {isHolder
              ? inQuestionView
                ? "🎯 ¡Tu turno!"
                : "🥔 ¡Tenés la papa!"
              : `Ronda ${round}/${totalRounds}`}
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

      <main
        className={`page page-wide papa-main${
          inQuestionView ? " papa-main-question" : " papa-main-carousel"
        }`}
      >
        {!inQuestionView && (
          <>
            <section
              className={`papa-stage${reveal?.exploded ? " shaking" : ""}`}
            >
              <div className="papa-ring-meta">
                <span className="chip">🥔 {aliveCount} en juego</span>
                {holderId && (
                  <span className={`papa-holder-tag${isHolder ? " me" : ""}`}>
                    {isHolder
                      ? "¡Tenés la papa!"
                      : `${holderName} tiene la papa`}
                  </span>
                )}
              </div>

              <div
                className="papa-stage-circle"
                style={
                  {
                    "--papa-count": ringCount,
                  } as CSSProperties
                }
              >
                <div className="papa-stage-glow" aria-hidden="true" />
                {orderedPlayers.map((player, index) => {
                  const angle = index * step + ringRotation;
                  const active = player.session_id === holderId;
                  const eliminated =
                    eliminatedIds.includes(player.session_id) ||
                    (reveal?.eliminated === player.session_id);
                  const exploded = Boolean(
                    reveal?.exploded && reveal.eliminated === player.session_id
                  );
                  const winner = Boolean(
                    reveal?.roundOver && reveal.winner === player.session_id
                  );
                  const isMe = player.session_id === sessionId;
                  return (
                    <div
                      key={player.session_id}
                      className={`papa-node${active ? " active" : ""}${
                        eliminated ? " eliminated" : ""
                      }${exploded ? " exploded" : ""}${
                        winner ? " winner" : ""
                      }${isMe ? " me" : ""}`}
                      style={{
                        transform: `rotate(${angle}deg) translateY(calc(-1 * var(--papa-radius))) rotate(${-angle}deg)`,
                      }}
                    >
                      <div className="papa-avatar-wrap">
                        <img
                          src={avatarUrl(player.avatar_id)}
                          alt={player.nickname}
                          className="papa-avatar"
                          onError={(e) => {
                            (
                              e.currentTarget as HTMLImageElement
                            ).style.visibility = "hidden";
                          }}
                        />
                        {active && !eliminated && (
                          <span
                            className="papa-potato"
                            aria-label="Papa caliente"
                          >
                            🥔
                          </span>
                        )}
                        {exploded && (
                          <span className="papa-boom" aria-hidden="true">
                            💥
                          </span>
                        )}
                        {winner && (
                          <span
                            className="papa-winner-badge"
                            aria-label="Ganador"
                          >
                            🏆
                          </span>
                        )}
                      </div>
                      <span className="papa-nickname">
                        {player.nickname}
                        {isMe ? " (vos)" : ""}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            {reveal ? (
              <div
                className={`reveal-banner papa-reveal${
                  reveal.roundOver && reveal.winner
                    ? " win"
                    : reveal.exploded
                    ? " bad"
                    : " ok"
                }`}
                role="status"
                aria-live="polite"
              >
                {revealMessage()}
              </div>
            ) : (
              <div className="papa-waiting papa-waiting-banner">
                <span className="dots">
                  <span />
                  <span />
                  <span />
                </span>
                <span>Preparando la próxima pregunta…</span>
              </div>
            )}
          </>
        )}

        {inQuestionView && question && (
          <section className="papa-question-card">
            <div className="papa-question-head">
              <span className="chip">
                {round}/{totalRounds}
              </span>
              <span className={`papa-turn-chip${isHolder ? " me" : ""}`}>
                {isHolder
                  ? "🎯 ¡Tu turno!"
                  : `🥔 ${activeNickname ?? holderName}`}
              </span>
              {question.tematica ? (
                <span className="chip">
                  {question.tematica}
                  {question.subtematica ? ` · ${question.subtematica}` : ""}
                </span>
              ) : null}
            </div>

            <h2 className="question-text papa-question-text">
              {question.enunciado}
            </h2>

            {question.media_url && (
              <div className="question-media papa-question-media">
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

            <div className="option-grid papa-options">
              {(question.opciones ?? []).map((option, index) => {
                const isSelected = selectedAnswer === option;
                const disabled = !isHolder || answerLocked;
                return (
                  <button
                    key={`${option}-${index}`}
                    className={`option${isSelected ? " selected" : ""}`}
                    onClick={() => handleAnswer(option)}
                    disabled={disabled}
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
                enabled={isHolder && inQuestionView && !answerLocked}
                onOptionsFiltered={(opciones) =>
                  setQuestion((prev) =>
                    prev ? { ...prev, opciones } : prev
                  )
                }
              />
            )}
          </section>
        )}
      </main>
    </div>
  );
}
