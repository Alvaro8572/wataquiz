import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { avatarUrl } from "../lib/avatars";
import { playSfx, useTiempoTick } from "../lib/sfx";

const OPTION_KEYS = ["A", "B", "C", "D"];
const DEFAULT_TIMER_MS = 15000;
const VOTING_TIMER_SECONDS = 20;
const CASINO_START_COINS = 100;
const DIE_PIPS: Record<number, number[]> = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

type CasinoSubgame = "ruleta" | "veintiuna" | "dados" | "reloj" | "todo_o_nada";

const RULETA_CELLS: Array<{
  id: string;
  value: number;
  seconds: number;
  tier: "low" | "medium" | "high";
}> = [
  { id: "c10", value: 10, seconds: 15, tier: "low" },
  { id: "c20", value: 20, seconds: 15, tier: "low" },
  { id: "c40", value: 40, seconds: 15, tier: "low" },
  { id: "c50", value: 50, seconds: 12, tier: "medium" },
  { id: "c75", value: 75, seconds: 12, tier: "medium" },
  { id: "c100", value: 100, seconds: 12, tier: "medium" },
  { id: "c125", value: 125, seconds: 8, tier: "high" },
  { id: "c150", value: 150, seconds: 8, tier: "high" },
  { id: "c200", value: 200, seconds: 8, tier: "high" },
];

const RELOJ_TIERS: Array<{
  tier: number;
  seconds: number;
  multiplier: number;
}> = [
  { tier: 1, seconds: 15, multiplier: 1 },
  { tier: 2, seconds: 10, multiplier: 2 },
  { tier: 3, seconds: 5, multiplier: 3 },
];

const SUBGAMES: Array<{
  key: CasinoSubgame;
  icon: string;
  name: string;
  tag: string;
  text: string;
}> = [
  {
    key: "ruleta",
    icon: "🎡",
    name: "Ruleta de Puntos",
    tag: "Grilla · 8s / 12s / 15s",
    text: "Elegí una celda con su valor en WC. Acierto suma; error resta. Más valor = menos tiempo.",
  },
  {
    key: "veintiuna",
    icon: "🃏",
    name: "21 Preguntas",
    tag: "Cartas · hasta 100 WC",
    text: "Cada acierto suma una carta de 10–30 WC. Plantate para cobrar; pasarte de 100 o fallar pierde todo.",
  },
  {
    key: "dados",
    icon: "🎲",
    name: "Dados del Destino",
    tag: "d6 · paga × dado",
    text: "Apuesta base 10 WC. Acierto paga 10 × dado; error resta 10 WC.",
  },
  {
    key: "reloj",
    icon: "⏱️",
    name: "Contra el Reloj",
    tag: "15s ×1 · 10s ×2 · 5s ×3",
    text: "Elegí el tiempo sobre base 20 WC. Acierto suma 20 × tier; error resta 20 WC.",
  },
  {
    key: "todo_o_nada",
    icon: "💎",
    name: "Todo o Nada",
    tag: "2 opciones · 5s",
    text: "Cada acierto duplica el pozo (empieza en 10 WC). Cobrá cuando quieras o seguí; un error pierde todo.",
  },
];

const SUBGAME_META: Record<string, { name: string; icon: string }> = {
  ruleta: { name: "Ruleta de Puntos", icon: "🎡" },
  veintiuna: { name: "21 Preguntas", icon: "🃏" },
  dados: { name: "Dados del Destino", icon: "🎲" },
  reloj: { name: "Contra el Reloj", icon: "⏱️" },
  todo_o_nada: { name: "Todo o Nada", icon: "💎" },
};

function wcToPoints(wc: number): number {
  if (!Number.isFinite(wc)) return 0;
  const points = Math.trunc(wc / 5);
  return points === 0 ? 0 : points;
}

type CasinoRoundStartEvent = {
  minigame?: string;
  phase?: string;
  round?: number;
  totalRounds?: number;
  turn?: string | null;
  coins?: Record<string, number>;
  pendingChoice?: "ruleta" | "reloj" | null;
  subgame?: string | null;
  roundSubgame?: string | null;
  votes?: Record<string, string>;
  timer_ms?: number | null;
  turn_number?: number;
  turn_total?: number;
};

type CasinoQuestionEvent = {
  minigame?: string;
  subgame: CasinoSubgame;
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
  turn_number?: number;
  turn_total?: number;
  coins?: Record<string, number>;
  dado?: number | null;
  ruletaCellId?: string | null;
  ruletaValue?: number | null;
  relojTier?: number | null;
  relojSeconds?: number | null;
  veintiunaCards?: number[];
  veintiunaPot?: number;
  todoPot?: number | null;
};

type CasinoRevealEvent = {
  minigame?: string;
  subgame: CasinoSubgame;
  stage: "reveal" | "decision";
  correct: boolean;
  timedOut?: boolean;
  answer?: string;
  correcta: string;
  delta: number;
  coins: number;
  coinsByPlayer?: Record<string, number>;
  roundOver: boolean;
  round?: number;
  total_rounds?: number;
  turn?: string;
  ruletaValue?: number;
  dado?: number;
  relojTier?: number;
  relojSeconds?: number;
  card?: number;
  cards?: number[];
  pot?: number;
  todoPot?: number;
  bust?: boolean;
  banked?: boolean;
  lostPot?: number;
  nextTimerMs?: number;
};

type PodiumEntry = {
  session_id: string;
  nickname: string;
  avatar_id: string;
  wc: number;
  points?: number;
  rank: number;
};

export function CasinoGame() {
  const session = useStore((s) => s.session);
  const players = useStore((s) => s.players);
  const setError = useStore((s) => s.setError);

  const socket = getSocket();

  const [roundMeta, setRoundMeta] = useState<CasinoRoundStartEvent | null>(
    null
  );
  const roundMetaRef = useRef<CasinoRoundStartEvent | null>(null);
  const [question, setQuestion] = useState<CasinoQuestionEvent | null>(null);
  const [reveal, setReveal] = useState<CasinoRevealEvent | null>(null);
  const [podium, setPodium] = useState<PodiumEntry[] | null>(null);
  const [coins, setCoins] = useState<Record<string, number>>({});
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [answerLocked, setAnswerLocked] = useState(false);
  const [actionLocked, setActionLocked] = useState(false);
  const [timer, setTimer] = useState(0);
  const [totalTimer, setTotalTimer] = useState(15);
  const [votingTimer, setVotingTimer] = useState(0);
  const [mediaError, setMediaError] = useState(false);
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const [coinFlash, setCoinFlash] = useState<{
    id: number;
    delta: number;
  } | null>(null);
  const coinFlashTimer = useRef<number | null>(null);

  useEffect(() => {
    if (!socket) return;

    const onRoundStart = (data: CasinoRoundStartEvent) => {
      if (data?.minigame && data.minigame !== "casino") return;
      const prev = roundMetaRef.current;
      roundMetaRef.current = data;
      setRoundMeta(data);
      if (data?.coins && typeof data.coins === "object") {
        setCoins(data.coins);
      }
      const st = useStore.getState();
      if (typeof data?.round === "number") st.setCurrentRound(data.round);
      st.setCurrentTurn(data?.turn ?? null);

      if (data?.phase === "voting") {
        const secs = Math.max(
          1,
          Math.ceil((data.timer_ms ?? VOTING_TIMER_SECONDS * 1000) / 1000)
        );
        setVotingTimer(secs);
      }

      const isNewTurn =
        !prev || prev.turn !== data.turn || prev.round !== data.round;
      if (data?.phase === "choosing" || isNewTurn) {
        setQuestion(null);
        setReveal(null);
        setSelectedAnswer(null);
        setAnswerLocked(false);
        setMediaError(false);
        setTimer(0);
        setTotalTimer(15);
      }
      if (data?.phase !== "voting") {
        setVotingTimer(0);
      }
      setActionLocked(false);
    };

    const onQuestion = (data: CasinoQuestionEvent) => {
      if (data?.minigame && data.minigame !== "casino") return;
      setQuestion(data);
      setReveal(null);
      setSelectedAnswer(null);
      setAnswerLocked(false);
      setActionLocked(false);
      setMediaError(false);
      setVotingTimer(0);
      const secs = Math.max(
        1,
        Math.ceil((data.timer_ms ?? DEFAULT_TIMER_MS) / 1000)
      );
      setTimer(secs);
      setTotalTimer(secs);
      if (data.coins && typeof data.coins === "object") {
        setCoins(data.coins);
      }
      const st = useStore.getState();
      if (typeof data.round === "number") st.setCurrentRound(data.round);
      st.setCurrentTurn(data.turn ?? null);

      const meta = roundMetaRef.current;
      const nextMeta: CasinoRoundStartEvent = {
        ...(meta ?? {}),
        minigame: "casino",
        phase: "question",
        round: data.round,
        totalRounds: data.total_rounds ?? meta?.totalRounds ?? 1,
        turn: data.turn,
        turn_number: data.turn_number ?? meta?.turn_number,
        turn_total: data.turn_total ?? meta?.turn_total,
        pendingChoice: null,
        subgame: data.subgame,
        roundSubgame: data.subgame,
        coins: data.coins ?? meta?.coins,
      };
      roundMetaRef.current = nextMeta;
      setRoundMeta(nextMeta);
    };

    const onReveal = (data: CasinoRevealEvent) => {
      if (data?.minigame && data.minigame !== "casino") return;
      setReveal(data);
      setAnswerLocked(true);
      if (data.coinsByPlayer && typeof data.coinsByPlayer === "object") {
        setCoins(data.coinsByPlayer);
      }
      playSfx(data.correct ? "acierto" : "error");
      if (typeof data.delta === "number" && data.delta !== 0) {
        setCoinFlash({ id: Date.now(), delta: data.delta });
        if (coinFlashTimer.current !== null) {
          window.clearTimeout(coinFlashTimer.current);
        }
        coinFlashTimer.current = window.setTimeout(() => {
          setCoinFlash(null);
          coinFlashTimer.current = null;
        }, 1100);
      }
      if (data.stage === "decision") {
        setActionLocked(false);
      }
    };

    const onMinigameEnd = (data: any) => {
      if (data?.minigame !== "casino") return;
      if (Array.isArray(data.podium)) {
        setPodium(data.podium as PodiumEntry[]);
      }
      if (data?.coins && typeof data.coins === "object") {
        setCoins(data.coins);
      }
      playSfx("ganador");
    };

    const onLeaderboard = (data: any) => {
      const st = useStore.getState();
      st.setLeaderboard(data?.players ?? []);
      st.setPhase("leaderboard");
    };

    socket.on("game:roundStart", onRoundStart);
    socket.on("game:question", onQuestion);
    socket.on("game:reveal", onReveal);
    socket.on("game:minigameEnd", onMinigameEnd);
    socket.on("game:leaderboard", onLeaderboard);

    return () => {
      socket.off("game:roundStart", onRoundStart);
      socket.off("game:question", onQuestion);
      socket.off("game:reveal", onReveal);
      socket.off("game:minigameEnd", onMinigameEnd);
      socket.off("game:leaderboard", onLeaderboard);
    };
  }, [socket]);

  useEffect(
    () => () => {
      if (coinFlashTimer.current !== null) {
        window.clearTimeout(coinFlashTimer.current);
      }
    },
    []
  );

  // Visual countdowns only; the server owns the authoritative timer.
  useEffect(() => {
    if (!question || reveal) return;
    const id = window.setInterval(() => {
      setTimer((current) => (current <= 1 ? 0 : current - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [question, reveal]);

  const isVotingPhase = !question && !reveal && !podium && roundMeta?.phase === "voting";

  useEffect(() => {
    if (!isVotingPhase) return;
    const id = window.setInterval(() => {
      setVotingTimer((current) => (current <= 1 ? 0 : current - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isVotingPhase]);

  useEffect(() => {
    if (!question || !question.media_url) return;
    const element = mediaRef.current;
    if (!element) return;
    const playPromise = element.play();
    if (playPromise) playPromise.catch(() => {});
  }, [question]);

  const sessionId = session?.id ?? null;
  const myCoins = sessionId
    ? coins[sessionId] ?? CASINO_START_COINS
    : CASINO_START_COINS;
  const activeTurnId = question?.turn ?? roundMeta?.turn ?? null;
  const activePlayer = players.find((p) => p.session_id === activeTurnId);
  const activeNickname = activePlayer?.nickname ?? "Alguien";
  const isMeActive = Boolean(sessionId && activeTurnId === sessionId);
  const isMyTurn = isMeActive && !podium;
  const roundNumber = question?.round ?? roundMeta?.round ?? 1;
  const totalRounds = question?.total_rounds ?? roundMeta?.totalRounds ?? 1;
  const turnNumber = question?.turn_number ?? roundMeta?.turn_number ?? 1;
  const turnTotal =
    question?.turn_total ?? roundMeta?.turn_total ?? players.length;
  const timerVisible = (Boolean(question) && !reveal) || Boolean(isVotingPhase);
  const displayTimer = isVotingPhase ? votingTimer : timer;
  const displayTotal = isVotingPhase ? VOTING_TIMER_SECONDS : totalTimer;
  const isLow = timerVisible && displayTimer <= 3;
  const pct = Math.max(
    0,
    Math.min(100, (displayTimer / Math.max(1, displayTotal)) * 100)
  );

  useTiempoTick(displayTimer, timerVisible);

  const [lowAnnounce, setLowAnnounce] = useState(false);
  const lowAnnouncedRef = useRef(false);
  useEffect(() => {
    if (!timerVisible) {
      lowAnnouncedRef.current = false;
      setLowAnnounce(false);
      return;
    }
    if (displayTimer <= 3 && displayTimer > 0 && !lowAnnouncedRef.current) {
      lowAnnouncedRef.current = true;
      setLowAnnounce(true);
    } else if (displayTimer > 3) {
      lowAnnouncedRef.current = false;
      setLowAnnounce(false);
    }
  }, [displayTimer, timerVisible]);

  const isGifOrImage =
    question?.media_type === "image" ||
    (question?.media_type === "video" &&
      typeof question?.media_url === "string" &&
      /\.(gif|png|jpe?g|webp)$/i.test(question.media_url));

  const coinsFor = (id: string) => coins[id] ?? CASINO_START_COINS;

  const votes = roundMeta?.votes ?? {};
  const myVote = sessionId ? votes[sessionId] : undefined;
  const votedCount = players.filter((p) => Boolean(votes[p.session_id])).length;
  const totalVoters = players.length || Object.keys(votes).length;
  const voteCounts: Record<string, number> = {};
  for (const id of Object.keys(votes)) {
    const vote = votes[id];
    if (typeof vote === "string") {
      voteCounts[vote] = (voteCounts[vote] ?? 0) + 1;
    }
  }
  const totalVotesCast = Object.keys(votes).length;
  const maxVotes = Math.max(
    0,
    ...SUBGAMES.map((subgame) => voteCounts[subgame.key] ?? 0)
  );
  const canVote = Boolean(
    isVotingPhase && sessionId && !myVote && !actionLocked
  );
  const votersFor = (subgame: string) =>
    Object.entries(votes)
      .filter(([, vote]) => vote === subgame)
      .map(([id]) => players.find((p) => p.session_id === id))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));

  const handleAnswer = (answer: string) => {
    if (!question || reveal || !isMyTurn || answerLocked) return;
    setSelectedAnswer(answer);
    setAnswerLocked(true);
    socket.emit("game:answer", { answer } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setAnswerLocked(false);
        setSelectedAnswer(null);
      }
    });
  };

  const sendAction = (payload: Record<string, unknown>) => {
    if (actionLocked) return;
    setActionLocked(true);
    socket.emit("game:casinoAction", payload as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setActionLocked(false);
      }
    });
  };

  const handleVote = (subgame: CasinoSubgame) => {
    if (!canVote) return;
    sendAction({ action: "vote_subgame", subgame });
  };
  const handleCell = (cellId: string) => {
    if (!isMyTurn) return;
    sendAction({ action: "choose_ruleta_cell", cellId });
  };
  const handleTier = (tier: number) => {
    if (!isMyTurn) return;
    sendAction({ action: "choose_reloj_tier", tier });
  };
  const handleDecision = (
    decision: "hit" | "stand" | "continue" | "collect"
  ) => {
    if (!isMyTurn) return;
    sendAction({ action: "decide", decision });
  };

  const veintiunaCards = reveal?.cards ?? question?.veintiunaCards ?? [];
  const veintiunaPot =
    reveal?.pot ??
    question?.veintiunaPot ??
    veintiunaCards.reduce((sum, value) => sum + value, 0);
  const todoPot = reveal?.todoPot ?? question?.todoPot ?? 10;

  const revealMessage = () => {
    if (!reveal) return null;
    if (reveal.banked) {
      return (
        <>
          💎 ¡Cobraste <strong>{reveal.delta} WC</strong>!
        </>
      );
    }
    if (reveal.bust) {
      return (
        <>
          💥 Te pasaste de 100 · Perdiste{" "}
          <strong>{reveal.lostPot ?? reveal.pot ?? 0} WC</strong>
        </>
      );
    }
    if (!reveal.correct) {
      if (reveal.subgame === "veintiuna" || reveal.subgame === "todo_o_nada") {
        return (
          <>
            ❌ {reveal.timedOut ? "Se acabó el tiempo" : "Incorrecto"} · Perdiste{" "}
            <strong>{reveal.lostPot ?? reveal.pot ?? 0} WC</strong>
          </>
        );
      }
      return (
        <>
          ❌ {reveal.timedOut ? "Se acabó el tiempo" : "Incorrecto"} ·{" "}
          <strong>−{Math.abs(reveal.delta)} WC</strong> · La respuesta era{" "}
          <strong>{reveal.correcta}</strong>
        </>
      );
    }
    return (
      <>
        ✅ ¡Correcto! <strong>+{reveal.delta} WC</strong>
      </>
    );
  };

  const renderCards = (cards: number[], keyPrefix: string) => (
    <div className="casino-cards">
      {cards.map((value, index) => (
        <div
          key={`${keyPrefix}-${index}-${value}`}
          className="casino-card"
          style={{ animationDelay: `${index * 70}ms` }}
        >
          <span className="casino-card-suit">♦</span>
          <span className="casino-card-value">{value}</span>
          <span className="casino-card-unit">WC</span>
        </div>
      ))}
    </div>
  );

  const renderDecisionPanel = () => {
    if (!reveal || reveal.stage !== "decision") return null;
    const isVeintiuna = reveal.subgame === "veintiuna";
    const pot = isVeintiuna ? veintiunaPot : todoPot;
    return (
      <div className="casino-decision-panel">
        {isVeintiuna ? (
          <>
            {renderCards(veintiunaCards, "decision-card")}
            <div className="casino-pot-line">
              <span>Pozo del turno</span>
              <strong>{pot} / 100 WC</strong>
            </div>
            <div className="casino-pot-meter" aria-hidden="true">
              <div
                className="casino-pot-fill"
                style={{ width: `${Math.min(100, (pot / 100) * 100)}%` }}
              />
            </div>
            <p className="casino-decision-note">
              Si superás 100 WC perdés todo. Podés plantarte y cobrar cuando
              quieras.
            </p>
          </>
        ) : (
          <>
            <div className="casino-todo-pot">
              <span className="casino-todo-pot-label">Pozo del turno</span>
              <span className="casino-todo-pot-value">{pot}</span>
              <span className="casino-todo-pot-unit">WC</span>
            </div>
            <p className="casino-decision-note">
              Cada acierto duplica el pozo. Cobrá cuando quieras o seguí; un
              error pierde todo.
            </p>
          </>
        )}

        {isMyTurn ? (
          <div className="casino-decision-actions">
            {isVeintiuna ? (
              <>
                <button
                  className="btn btn-primary casino-btn-primary"
                  disabled={actionLocked}
                  onClick={() => handleDecision("hit")}
                >
                  🃏 Pedir otra carta
                </button>
                <button
                  className="btn btn-ghost casino-btn-ghost"
                  disabled={actionLocked}
                  onClick={() => handleDecision("stand")}
                >
                  🪙 Plantarse y cobrar {pot} WC
                </button>
              </>
            ) : (
              <>
                <button
                  className="btn btn-primary casino-btn-primary"
                  disabled={actionLocked}
                  onClick={() => handleDecision("continue")}
                >
                  🔥 Seguir
                </button>
                <button
                  className="btn btn-ghost casino-btn-ghost"
                  disabled={actionLocked}
                  onClick={() => handleDecision("collect")}
                >
                  🪙 Cobrar {pot} WC
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="casino-waiting-turn">
            <span className="dots">
              <span />
              <span />
              <span />
            </span>
            <span>Decidiendo…</span>
          </div>
        )}
      </div>
    );
  };

  const renderVoting = () => {
    if (!roundMeta) return null;
    const tieNote =
      maxVotes > 0 &&
      SUBGAMES.filter((s) => (voteCounts[s.key] ?? 0) === maxVotes).length > 1;
    return (
      <section className="casino-vote-stage">
        <div className="casino-vote-hero">
          <span className="casino-vote-kicker">🎰 Mesa abierta</span>
          <h2 className="casino-vote-title">Votá el sub-juego de la ronda</h2>
          <p className="casino-vote-sub">
            Todos votan una vez: el sub-juego más votado se juega una ronda
            completa, y <strong>todos los jugadores participan una vez</strong>.
            Si hay empate se elige al azar entre los más votados.
          </p>
          <div className="casino-vote-progress">
            <span className="casino-vote-progress-pill">
              Votos {votedCount}/{totalVoters}
            </span>
            <span className="casino-vote-progress-pill me">
              Arranca: <strong>{isMeActive ? "vos" : activeNickname}</strong>
            </span>
            {tieNote && (
              <span className="casino-vote-progress-pill warn">
                Empate parcial → al azar
              </span>
            )}
          </div>
        </div>

        <div className="casino-vote-grid">
          {SUBGAMES.map((subgame) => {
            const count = voteCounts[subgame.key] ?? 0;
            const percent =
              totalVotesCast > 0 ? (count / totalVotesCast) * 100 : 0;
            const isMine = myVote === subgame.key;
            const isLeader = count > 0 && count === maxVotes;
            const voters = isLeader ? votersFor(subgame.key) : [];
            return (
              <button
                key={subgame.key}
                type="button"
                className={`casino-vote-card${isMine ? " mine" : ""}${
                  isLeader ? " leader" : ""
                }`}
                disabled={!canVote}
                onClick={() => handleVote(subgame.key)}
                aria-pressed={isMine}
              >
                <span className="casino-vote-card-top">
                  <span className="casino-subgame-icon">{subgame.icon}</span>
                  <span className="casino-vote-count">{count}</span>
                </span>
                <span className="casino-vote-name">{subgame.name}</span>
                <span className="casino-vote-tag">{subgame.tag}</span>
                <span className="casino-vote-text">{subgame.text}</span>
                <span className="casino-vote-bar" aria-hidden="true">
                  <span
                    className="casino-vote-bar-fill"
                    style={{ width: `${percent}%` }}
                  />
                </span>
                {voters.length > 0 && (
                  <span className="casino-voters">
                    {voters.map((voter) => (
                      <img
                        key={voter.session_id}
                        className="casino-voter-avatar"
                        src={avatarUrl(voter.avatar_id)}
                        alt={voter.nickname}
                        title={voter.nickname}
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.visibility =
                            "hidden";
                        }}
                      />
                    ))}
                  </span>
                )}
                {isMine && <span className="casino-vote-mine">Tu voto</span>}
              </button>
            );
          })}
        </div>

        <p className="casino-vote-hint">
          {myVote
            ? `Votaste ${SUBGAME_META[myVote]?.name ?? myVote}. Esperando al resto…`
            : "Elegí tu sub-juego. Si se agota el tiempo se resuelven los votos emitidos."}
        </p>
      </section>
    );
  };

  const renderChoosing = () => {
    if (!roundMeta) {
      return (
        <div className="waiting-screen casino-waiting" style={{ padding: 0 }}>
          <div className="waiting-emoji">🎰</div>
          <h1 className="title-lg" style={{ margin: 0 }}>
            Casino
          </h1>
          <p className="muted" style={{ margin: 0 }}>
            Preparando la mesa…{" "}
            <span className="dots">
              <span />
              <span />
              <span />
            </span>
          </p>
        </div>
      );
    }

    if (roundMeta.pendingChoice === "ruleta") {
      return (
        <section className="casino-stage">
          <div className="casino-stage-head">
            <span className="casino-stage-kicker">🎡 Ruleta de Puntos</span>
            <h2 className="casino-stage-title">
              {isMyTurn
                ? "Elegí tu celda"
                : `${activeNickname} está eligiendo celda…`}
            </h2>
            <p className="casino-stage-sub">
              Acierto suma su valor; error lo resta. Más valor = menos tiempo.
            </p>
          </div>
          <div className="casino-ruleta-grid">
            {RULETA_CELLS.map((cell) => (
              <button
                key={cell.id}
                type="button"
                className={`casino-ruleta-cell tier-${cell.tier}`}
                disabled={!isMyTurn || actionLocked}
                onClick={() => handleCell(cell.id)}
              >
                <span className="casino-ruleta-value">{cell.value}</span>
                <span className="casino-ruleta-unit">WC</span>
                <span className="casino-ruleta-timer">{cell.seconds}s</span>
              </button>
            ))}
          </div>
          <div className="casino-ruleta-legend">
            <span className="tier-low">Bajo · 15s</span>
            <span className="tier-medium">Medio · 12s</span>
            <span className="tier-high">Alto · 8s</span>
          </div>
        </section>
      );
    }

    if (roundMeta.pendingChoice === "reloj") {
      return (
        <section className="casino-stage">
          <div className="casino-stage-head">
            <span className="casino-stage-kicker">⏱️ Contra el Reloj</span>
            <h2 className="casino-stage-title">
              {isMyTurn
                ? "Elegí tu tiempo"
                : `${activeNickname} está eligiendo tiempo…`}
            </h2>
            <p className="casino-stage-sub">
              Base 20 WC: acierto suma 20 × tier; error resta 20 WC.
            </p>
          </div>
          <div className="casino-reloj-grid">
            {RELOJ_TIERS.map((tier) => (
              <button
                key={tier.tier}
                type="button"
                className={`casino-reloj-card tier-${tier.tier}`}
                disabled={!isMyTurn || actionLocked}
                onClick={() => handleTier(tier.tier)}
              >
                <span className="casino-reloj-icon">⏱️</span>
                <span className="casino-reloj-seconds">{tier.seconds}s</span>
                <span className="casino-reloj-mult">×{tier.multiplier}</span>
                <span className="casino-reloj-reward">
                  +{20 * tier.multiplier} WC
                </span>
                <span className="casino-reloj-risk">Error −20 WC</span>
              </button>
            ))}
          </div>
        </section>
      );
    }

    return (
      <section className="casino-stage">
        <div className="casino-stage-head">
          <span className="casino-stage-kicker">🎲 Preparando ronda</span>
          <h2 className="casino-stage-title">Sub-juego en camino…</h2>
        </div>
      </section>
    );
  };

  const myPoints = wcToPoints(myCoins);

  return (
    <div className="screen casino-screen">
      <header className="game-top casino-top">
        <div className="casino-brand">
          <span className="casino-brand-icon">🎰</span>
          <div>
            <span className="game-meta-title casino-brand-title">CASINO</span>
            <span className="casino-brand-sub">Mesa de WataCoins</span>
          </div>
        </div>
        <div className="casino-top-right">
          <span className="casino-coin-badge" aria-label="Tus WataCoins">
            <span
              key={coinFlash?.id ?? "idle"}
              className={`casino-coin-main${
                coinFlash
                  ? ` bump ${coinFlash.delta > 0 ? "up" : "down"}`
                  : ""
              }`}
              aria-live="polite"
            >
              🪙 {myCoins} WC
            </span>
            <span className="casino-coin-sub">{myPoints} pts</span>
            {coinFlash && (
              <span
                key={`delta-${coinFlash.id}`}
                className={`casino-coin-delta ${
                  coinFlash.delta > 0 ? "up" : "down"
                }`}
                aria-hidden="true"
              >
                {coinFlash.delta > 0 ? "+" : "−"}
                {Math.abs(coinFlash.delta)}
              </span>
            )}
          </span>
          <span className={`turn-pill${isMyTurn || isVotingPhase ? " me" : ""}`}>
            {podium
              ? "Podio"
              : isVotingPhase
                ? "🗳️ Votación"
                : isMyTurn
                  ? "🎯 ¡Tu turno!"
                  : `Ronda ${roundNumber}/${totalRounds}`}
          </span>
          <div className="timer-wrap">
            <span
              className={`timer-value${isLow ? " low" : ""}`}
              role="timer"
              aria-label={
                timerVisible
                  ? `Tiempo restante: ${displayTimer} segundos`
                  : "Sin tiempo activo"
              }
            >
              {timerVisible ? `${displayTimer}s` : "--"}
            </span>
          </div>
        </div>
      </header>

      <span className="sr-only" role="status" aria-live="assertive">
        {lowAnnounce ? "Quedan 3 segundos" : ""}
      </span>

      <div className="timer-bar">
        <div
          className={`timer-fill${isLow ? " low" : ""}`}
          style={{ width: `${timerVisible ? pct : 0}%` }}
        />
      </div>

      <main className="page page-wide casino-main">
        {podium ? (
          <section className="casino-podium">
            <span className="casino-podium-crown">👑</span>
            <h1 className="casino-podium-title">Podio del Casino</h1>
            <p className="casino-podium-sub">
              WataCoins de la sesión · <strong>5 WC = 1 pt</strong> (se trunca
              la coma)
            </p>
            <div className="casino-podium-list">
              {podium.length === 0 ? (
                <p className="muted">Sin jugadores en el podio.</p>
              ) : (
                podium.map((entry) => {
                  const points = entry.points ?? wcToPoints(entry.wc);
                  const net = entry.wc - CASINO_START_COINS;
                  const medal =
                    entry.rank === 1
                      ? "🥇"
                      : entry.rank === 2
                        ? "🥈"
                        : entry.rank === 3
                          ? "🥉"
                          : `#${entry.rank}`;
                  return (
                    <div
                      key={entry.session_id}
                      className={`casino-podium-row${
                        entry.rank === 1 ? " winner" : ""
                      }`}
                    >
                      <span className="casino-podium-rank">{medal}</span>
                      <img
                        src={avatarUrl(entry.avatar_id)}
                        alt={entry.nickname}
                        className="casino-podium-avatar"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.visibility =
                            "hidden";
                        }}
                      />
                      <span className="casino-podium-name">
                        {entry.nickname}
                        {entry.session_id === sessionId ? " (vos)" : ""}
                      </span>
                      <span className="casino-podium-wc">
                        {entry.wc} WC
                        <span className="casino-podium-points">
                          <span
                            className={`casino-net${
                              net > 0 ? " up" : net < 0 ? " down" : ""
                            }`}
                          >
                            {net > 0
                              ? `+${net}`
                              : net < 0
                                ? `−${Math.abs(net)}`
                                : "0"}
                          </span>{" "}
                          · {points} pts
                        </span>
                      </span>
                    </div>
                  );
                })
              )}
            </div>
            <p className="casino-podium-hint">Continuando con la rotación…</p>
          </section>
        ) : (
          <>
            <div className="casino-standings">
              {players.map((player) => (
                <span
                  key={player.session_id}
                  className={`casino-standing${
                    player.session_id === activeTurnId ? " active" : ""
                  }${player.session_id === sessionId ? " me" : ""}`}
                >
                  <img
                    src={avatarUrl(player.avatar_id)}
                    alt=""
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.visibility =
                        "hidden";
                    }}
                  />
                  <span className="casino-standing-name">
                    {player.nickname}
                    {player.session_id === sessionId ? " (vos)" : ""}
                  </span>
                  <strong>{coinsFor(player.session_id)} WC</strong>
                </span>
              ))}
            </div>

            {!podium && (
              <div className="casino-turn-ribbon">
                <span className="casino-ribbon-round">
                  Ronda {roundNumber}/{totalRounds}
                </span>
                <span
                  className="casino-ribbon-turn"
                  role="status"
                  aria-live="polite"
                >
                  {isVotingPhase ? (
                    <>
                      🗳️ <strong>Todos votan el sub-juego</strong>
                    </>
                  ) : isMeActive ? (
                    <>
                      🎯 <strong>Tu turno</strong> · jugada {turnNumber}/
                      {turnTotal}
                    </>
                  ) : (
                    <>
                      Turno de <strong>{activeNickname}</strong> · jugada{" "}
                      {turnNumber}/{turnTotal}
                    </>
                  )}
                </span>
                {roundMeta?.subgame && roundMeta.phase !== "voting" && (
                  <span className="casino-ribbon-subgame">
                    {SUBGAME_META[roundMeta.subgame]?.icon ?? "🎰"}{" "}
                    {SUBGAME_META[roundMeta.subgame]?.name ??
                      roundMeta.subgame}
                  </span>
                )}
              </div>
            )}

            {question && (
              <section
                className={`question-card casino-question-card casino-table-card${
                  isLow && !reveal ? " casino-urgent" : ""
                }`}
              >
                {!reveal && (
                  <div className="casino-card-timer" aria-hidden="true">
                    <span
                      className="casino-card-timer-fill"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}
                <div className="casino-question-head">
                  <span className="casino-subgame-chip">
                    {SUBGAME_META[question.subgame]?.icon ?? "🎰"}{" "}
                    {SUBGAME_META[question.subgame]?.name ?? question.subgame}
                  </span>
                  {question.tematica && (
                    <span className="chip">
                      {question.tematica}
                      {question.subtematica ? ` · ${question.subtematica}` : ""}
                    </span>
                  )}
                  {isMyTurn && (
                    <span className="casino-player-chip me">🎯 ¡Tu turno!</span>
                  )}
                </div>

                {question.subgame === "ruleta" && (
                  <div className="casino-hud casino-hud-ruleta">
                    <span className="casino-hud-icon">🎡</span>
                    <div>
                      <span className="casino-hud-main">
                        Celda de {question.ruletaValue ?? 0} WC
                      </span>
                      <span className="casino-hud-sub">
                        ✅ +{question.ruletaValue ?? 0} WC · ❌ −
                        {question.ruletaValue ?? 0} WC
                      </span>
                    </div>
                  </div>
                )}

                {question.subgame === "dados" && (
                  <div className="casino-hud casino-dados-hud">
                    <div
                      className="casino-die"
                      key={`${question.id}-${question.dado ?? 1}`}
                      aria-label={`Dado ${question.dado ?? 1}`}
                    >
                      <div className="casino-die-grid">
                        {Array.from({ length: 9 }).map((_, index) => (
                          <span
                            key={index}
                            className={`casino-die-pip${
                              (DIE_PIPS[question.dado ?? 1] ?? []).includes(index)
                                ? " on"
                                : ""
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                    <div>
                      <span className="casino-hud-main">
                        Dado d6: {question.dado ?? 1}
                      </span>
                      <span className="casino-hud-sub">
                        ✅ +{(question.dado ?? 1) * 10} WC · ❌ −10 WC
                      </span>
                    </div>
                  </div>
                )}

                {question.subgame === "reloj" && (
                  <div className="casino-hud casino-hud-reloj">
                    <span className="casino-hud-icon">⏱️</span>
                    <div>
                      <span className="casino-hud-main">
                        {question.relojSeconds ?? 15}s · ×
                        {question.relojTier ?? 1}
                      </span>
                      <span className="casino-hud-sub">
                        ✅ +{20 * (question.relojTier ?? 1)} WC · ❌ −20 WC
                      </span>
                    </div>
                  </div>
                )}

                {question.subgame === "veintiuna" &&
                  (!reveal || reveal.stage !== "decision") && (
                    <div className="casino-hud casino-veintiuna-hud">
                      {veintiunaCards.length === 0 ? (
                        <span className="casino-cards-empty">
                          Acertá para sumar tu primera carta (10–30 WC).
                        </span>
                      ) : (
                        renderCards(veintiunaCards, "question-card")
                      )}
                      <div className="casino-pot-line">
                        <span>Acumulado del turno</span>
                        <strong>{veintiunaPot} / 100 WC</strong>
                      </div>
                      <div className="casino-pot-meter" aria-hidden="true">
                        <div
                          className="casino-pot-fill"
                          style={{
                            width: `${Math.min(100, (veintiunaPot / 100) * 100)}%`,
                          }}
                        />
                      </div>
                      <span className="casino-hud-sub">
                        Pasarse de 100 o fallar pierde lo acumulado.
                      </span>
                    </div>
                  )}

                {question.subgame === "todo_o_nada" && (
                  <div className="casino-hud casino-hud-todo">
                    <div className="casino-todo-pot compact">
                      <span className="casino-todo-pot-label">Pozo</span>
                      <span className="casino-todo-pot-value">{todoPot}</span>
                      <span className="casino-todo-pot-unit">WC</span>
                    </div>
                    <span className="casino-hud-sub">
                      Cada acierto duplica el pozo · Un error pierde todo
                    </span>
                  </div>
                )}

                <h2 className="question-text casino-question-text">
                  {question.enunciado}
                </h2>

                {question.media_url && (
                  <div className="question-media casino-question-media">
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

                <div
                  className={`option-grid casino-options${
                    question.subgame === "todo_o_nada" ? " two-options" : ""
                  }`}
                >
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

                {renderDecisionPanel()}
              </section>
            )}

            {!question && reveal && reveal.stage === "decision" && (
              <section className="question-card casino-question-card casino-table-card">
                <div className="casino-question-head">
                  <span className="casino-subgame-chip">
                    {SUBGAME_META[reveal.subgame]?.icon ?? "🎰"}{" "}
                    {SUBGAME_META[reveal.subgame]?.name ?? reveal.subgame}
                  </span>
                  {isMyTurn && (
                    <span className="casino-player-chip me">🎯 ¡Tu turno!</span>
                  )}
                </div>
                {renderDecisionPanel()}
              </section>
            )}

            {!question && !reveal && isVotingPhase && renderVoting()}

            {!question && !reveal && !isVotingPhase && renderChoosing()}

            {reveal && reveal.stage === "reveal" && (
              <div
                className={`reveal-banner casino-reveal${
                  reveal.correct ? " ok" : " bad"
                }`}
                role="status"
                aria-live="polite"
              >
                {revealMessage()}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
