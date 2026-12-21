import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { avatarUrl } from "../lib/avatars";
import { playSfx, useTiempoTick } from "../lib/sfx";

const DEFAULT_ANSWER_MS = 20000;
const DEFAULT_DISCUSSION_MS = 45000;
const DEFAULT_VOTE_MS = 20000;
const DEFAULT_CHAT_MAX_LENGTH = 200;
const OPTION_KEYS = ["A", "B", "C", "D"];

type Stage =
  | "waiting"
  | "spectating"
  | "answering"
  | "impostor"
  | "discussion"
  | "voting"
  | "reveal";

type CrewQuestion = {
  id: string;
  enunciado: string;
  opciones: string[];
  mediaUrl: string;
  mediaType: string;
  round: number;
};

type CirclePlayer = {
  session_id: string;
  answer: string;
  alive: boolean;
};

type VoteState = {
  round: number;
  players: Array<{ session_id: string; answer: string }>;
  ownSessionId: string | null;
  canVote: boolean;
};

type ChatMessage = {
  id: string;
  session_id: string;
  text: string;
  at: number;
};

type RevealResult = {
  session_id: string;
  answer: string;
  votes: number;
  voted_for: string | null;
  voted_for_impostor: boolean;
  points: number;
};

type RevealState = {
  round: number;
  correcta: string;
  impostorId: string | null;
  discovered: boolean;
  votesCast: number;
  eliminatedId: string | null;
  tie: boolean;
  gameOver: boolean;
  results: RevealResult[];
  impostorLeft: boolean;
};

export function ImpostorGame() {
  const players = useStore((s) => s.players);
  const setError = useStore((s) => s.setError);

  const socket = getSocket();

  const [stage, setStage] = useState<Stage>("waiting");
  const [round, setRound] = useState(1);
  const [aliveIds, setAliveIds] = useState<string[]>([]);
  const [question, setQuestion] = useState<CrewQuestion | null>(null);
  const [fakeAnswer, setFakeAnswer] = useState("");
  const [circlePlayers, setCirclePlayers] = useState<CirclePlayer[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatSending, setChatSending] = useState(false);
  const [chatMaxLength, setChatMaxLength] = useState(DEFAULT_CHAT_MAX_LENGTH);
  const [voteState, setVoteState] = useState<VoteState | null>(null);
  const [revealState, setRevealState] = useState<RevealState | null>(null);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submittedCount, setSubmittedCount] = useState(0);
  const [totalPlayers, setTotalPlayers] = useState(() => players.length || 3);
  const [selectedPlayerId, setSelectedPlayerId] = useState<string | null>(null);
  const [voted, setVoted] = useState(false);
  const [votedCount, setVotedCount] = useState(0);
  const [totalVoters, setTotalVoters] = useState(() => players.length || 3);
  const [timer, setTimer] = useState(0);
  const [totalTimer, setTotalTimer] = useState(20);
  const [timerKey, setTimerKey] = useState(0);
  const [mediaError, setMediaError] = useState(false);
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const chatListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!socket) return;

    const resetForNewRound = () => {
      setQuestion(null);
      setFakeAnswer("");
      setCirclePlayers([]);
      setChat([]);
      setChatInput("");
      setChatSending(false);
      setVoteState(null);
      setRevealState(null);
      setSelectedOption(null);
      setSubmitted(false);
      setSubmittedCount(0);
      setSelectedPlayerId(null);
      setVoted(false);
      setVotedCount(0);
      setMediaError(false);
      setTimer(0);
      setTotalTimer(20);
    };

    const onRoundStart = (data: any) => {
      if (data?.minigame && data.minigame !== "impostor") return;
      if (typeof data?.round === "number") setRound(data.round);
      const nextAlive: string[] | null = Array.isArray(data?.alive_ids)
        ? data.alive_ids.filter((id: unknown): id is string => typeof id === "string")
        : null;
      if (nextAlive) setAliveIds(nextAlive);
      resetForNewRound();
      const sid = useStore.getState().session?.id;
      if (nextAlive && sid && !nextAlive.includes(sid)) {
        setStage("spectating");
      } else {
        setStage("waiting");
      }
    };

    const onQuestion = (data: any) => {
      if (data?.minigame && data.minigame !== "impostor") return;
      const r = typeof data?.round === "number" ? data.round : 1;
      setRound(r);
      setVoteState(null);
      setRevealState(null);
      setSelectedOption(null);
      setMediaError(false);
      setSubmitted(Boolean(data?.has_answered));
      setSubmittedCount(Number(data?.submitted_count) || 0);
      setTotalPlayers(
        Number(data?.total_players) || useStore.getState().players.length || 3
      );
      const remainingMs = Number(data?.timer_ms) || DEFAULT_ANSWER_MS;
      setTimer(Math.max(1, Math.ceil(remainingMs / 1000)));
      setTotalTimer(Math.round(DEFAULT_ANSWER_MS / 1000));
      setTimerKey((k) => k + 1);

      if (data?.is_impostor) {
        setQuestion(null);
        setFakeAnswer(
          typeof data?.fake_answer === "string" ? data.fake_answer : ""
        );
        setStage("impostor");
        return;
      }

      setFakeAnswer("");
      setQuestion({
        id: data?.id ?? "",
        enunciado: data?.enunciado ?? "",
        opciones: Array.isArray(data?.opciones)
          ? data.opciones.filter((op: unknown): op is string =>
              typeof op === "string"
            )
          : [],
        mediaUrl: typeof data?.media_url === "string" ? data.media_url : "",
        mediaType: typeof data?.media_type === "string" ? data.media_type : "",
        round: r,
      });
      setStage("answering");
    };

    const onAnswerUpdate = (data: any) => {
      if (typeof data?.submitted === "number") {
        setSubmittedCount(data.submitted);
      }
      if (typeof data?.total === "number") setTotalPlayers(data.total);
    };

    const normalizeChat = (raw: unknown): ChatMessage[] => {
      if (!Array.isArray(raw)) return [];
      return raw
        .filter(
          (item: any) =>
            item &&
            typeof item.id === "string" &&
            typeof item.session_id === "string" &&
            typeof item.text === "string"
        )
        .map((item: any) => ({
          id: item.id,
          session_id: item.session_id,
          text: item.text,
          at: Number(item.at) || 0,
        }));
    };

    const onDiscussionStart = (data: any) => {
      if (data?.minigame && data.minigame !== "impostor") return;
      const r = typeof data?.round === "number" ? data.round : 1;
      const nextAlive: string[] = Array.isArray(data?.alive_ids)
        ? data.alive_ids.filter((id: unknown): id is string => typeof id === "string")
        : [];
      const list: CirclePlayer[] = Array.isArray(data?.players)
        ? data.players
            .filter(
              (item: any) =>
                item && typeof item.session_id === "string"
            )
            .map((item: any) => ({
              session_id: item.session_id,
              answer: typeof item.answer === "string" ? item.answer : "",
              alive: Boolean(item.alive),
            }))
        : [];
      setRound(r);
      setAliveIds(nextAlive);
      setCirclePlayers(list);
      setChat(normalizeChat(data?.chat));
      setQuestion(null);
      setVoteState(null);
      setRevealState(null);
      setVoted(false);
      setSelectedPlayerId(null);
      if (typeof data?.max_length === "number" && data.max_length > 0) {
        setChatMaxLength(data.max_length);
      }
      const remainingMs = Number(data?.timer_ms) || DEFAULT_DISCUSSION_MS;
      setTimer(Math.max(1, Math.ceil(remainingMs / 1000)));
      setTotalTimer(Math.round(DEFAULT_DISCUSSION_MS / 1000));
      setTimerKey((k) => k + 1);
      setStage("discussion");
    };

    const onChatMessage = (data: any) => {
      if (data?.minigame && data.minigame !== "impostor") return;
      const msg = data?.message;
      if (
        !msg ||
        typeof msg.id !== "string" ||
        typeof msg.session_id !== "string" ||
        typeof msg.text !== "string"
      ) {
        return;
      }
      setChat((current) => {
        if (current.some((m) => m.id === msg.id)) return current;
        const next = [
          ...current,
          {
            id: msg.id,
            session_id: msg.session_id,
            text: msg.text,
            at: Number(msg.at) || Date.now(),
          },
        ];
        return next.length > 100 ? next.slice(-100) : next;
      });
    };

    const onVoteStart = (data: any) => {
      if (data?.minigame && data.minigame !== "impostor") return;
      const r = typeof data?.round === "number" ? data.round : 1;
      const votePlayers: Array<{ session_id: string; answer: string }> =
        Array.isArray(data?.players)
          ? data.players
              .filter(
                (item: any) =>
                  item &&
                  typeof item.session_id === "string" &&
                  typeof item.answer === "string"
              )
              .map((item: any) => ({
                session_id: item.session_id,
                answer: item.answer,
              }))
          : [];
      const nextAlive = votePlayers.map((p) => p.session_id);
      const ownId =
        typeof data?.own_session_id === "string"
          ? data.own_session_id
          : useStore.getState().session?.id ?? null;
      setRound(r);
      setAliveIds(nextAlive);
      setCirclePlayers(
        votePlayers.map((p) => ({
          session_id: p.session_id,
          answer: p.answer,
          alive: true,
        }))
      );
      if (Array.isArray(data?.chat)) setChat(normalizeChat(data.chat));
      setVoteState({
        round: r,
        players: votePlayers,
        ownSessionId: ownId,
        canVote: Boolean(data?.can_vote),
      });
      setRevealState(null);
      setQuestion(null);
      setSubmitted(true);
      setVoted(Boolean(data?.has_voted));
      setSelectedPlayerId(null);
      setVotedCount(Number(data?.voted_count) || 0);
      setTotalVoters(Number(data?.total_voters) || votePlayers.length || 3);
      const remainingMs = Number(data?.timer_ms) || DEFAULT_VOTE_MS;
      setTimer(Math.max(1, Math.ceil(remainingMs / 1000)));
      setTotalTimer(Math.round(DEFAULT_VOTE_MS / 1000));
      setTimerKey((k) => k + 1);
      setStage("voting");
    };

    const onVoteUpdate = (data: any) => {
      if (typeof data?.voted_count === "number") setVotedCount(data.voted_count);
      if (typeof data?.total_voters === "number") {
        setTotalVoters(data.total_voters);
      }
    };

    const onReveal = (data: any) => {
      if (data?.minigame && data.minigame !== "impostor") return;
      const r = typeof data?.round === "number" ? data.round : 1;
      const results: RevealResult[] = Array.isArray(data?.results)
        ? data.results.map((item: any) => ({
            session_id:
              typeof item?.session_id === "string" ? item.session_id : "",
            answer: typeof item?.answer === "string" ? item.answer : "",
            votes: Number(item?.votes) || 0,
            voted_for:
              typeof item?.voted_for === "string" ? item.voted_for : null,
            voted_for_impostor: Boolean(item?.voted_for_impostor),
            points: Number(item?.points) || 0,
          }))
        : [];
      const correcta = typeof data?.correcta === "string" ? data.correcta : "";
      const impostorId =
        typeof data?.impostor_id === "string" ? data.impostor_id : null;
      const eliminatedId =
        typeof data?.eliminated_id === "string" ? data.eliminated_id : null;
      const myId = useStore.getState().session?.id ?? null;
      const myResult = results.find((item) => item.session_id === myId);
      if (eliminatedId) {
        playSfx("explota");
      } else if (myResult && myId !== impostorId) {
        playSfx(myResult.answer === correcta ? "acierto" : "error");
      }
      setRound(r);
      setRevealState({
        round: r,
        correcta,
        impostorId,
        discovered: Boolean(data?.discovered),
        votesCast: Number(data?.votes_cast) || 0,
        eliminatedId,
        tie: Boolean(data?.tie),
        gameOver: Boolean(data?.game_over),
        results,
        impostorLeft: Boolean(data?.impostor_left),
      });
      setVoteState(null);
      setTimer(0);
      setStage("reveal");
    };

    const onLeaderboard = (data: any) => {
      const st = useStore.getState();
      st.setLeaderboard(data?.players ?? []);
      st.setPhase("leaderboard");
    };

    socket.on("game:roundStart", onRoundStart);
    socket.on("game:question", onQuestion);
    socket.on("game:answerUpdate", onAnswerUpdate);
    socket.on("game:discussionStart", onDiscussionStart);
    socket.on("game:chatMessage", onChatMessage);
    socket.on("game:voteStart", onVoteStart);
    socket.on("game:voteUpdate", onVoteUpdate);
    socket.on("game:reveal", onReveal);
    socket.on("game:leaderboard", onLeaderboard);

    return () => {
      socket.off("game:roundStart", onRoundStart);
      socket.off("game:question", onQuestion);
      socket.off("game:answerUpdate", onAnswerUpdate);
      socket.off("game:discussionStart", onDiscussionStart);
      socket.off("game:chatMessage", onChatMessage);
      socket.off("game:voteStart", onVoteStart);
      socket.off("game:voteUpdate", onVoteUpdate);
      socket.off("game:reveal", onReveal);
      socket.off("game:leaderboard", onLeaderboard);
    };
  }, [socket]);

  // Visual countdown only; the server owns the authoritative timeouts.
  useEffect(() => {
    if (
      stage !== "answering" &&
      stage !== "impostor" &&
      stage !== "discussion" &&
      stage !== "voting"
    ) {
      return;
    }
    const id = window.setInterval(() => {
      setTimer((current) => {
        if (current <= 1) {
          window.clearInterval(id);
          return 0;
        }
        return current - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [stage, timerKey]);

  // Autoplay best-effort for audio/video media on crew questions.
  useEffect(() => {
    if (!question?.mediaUrl) return;
    const el = mediaRef.current;
    if (!el) return;
    const playPromise = el.play();
    if (playPromise) playPromise.catch(() => {});
  }, [question]);

  useTiempoTick(
    timer,
    stage === "answering" ||
      stage === "impostor" ||
      stage === "discussion" ||
      stage === "voting"
  );

  // Keep the chat pinned to the newest message (internal scroll only).
  useEffect(() => {
    const el = chatListRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [chat, stage]);

  const sessionId = useStore((s) => s.session?.id ?? null);
  const isAlive = !sessionId || aliveIds.length === 0 || aliveIds.includes(sessionId);
  const timerVisible =
    stage === "answering" ||
    stage === "impostor" ||
    stage === "discussion" ||
    stage === "voting";
  const isLow = timerVisible && timer <= 5;
  const pct = Math.max(
    0,
    Math.min(100, (timer / Math.max(1, totalTimer)) * 100)
  );

  const submitAnswer = (answer: string) => {
    if (stage !== "answering" || submitted) return;
    setSelectedOption(answer);
    setSubmitted(true);
    setError(null);
    socket.emit("game:answer", { answer } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setSubmitted(false);
        setSelectedOption(null);
      }
    });
  };

  const defendAnswer = () => {
    if (stage !== "impostor" || submitted) return;
    setSubmitted(true);
    setError(null);
    socket.emit("game:answer", { answer: fakeAnswer } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setSubmitted(false);
      }
    });
  };

  const castVote = (targetId: string) => {
    if (stage !== "voting" || voted || !voteState || !voteState.canVote) return;
    if (targetId === voteState.ownSessionId) return;
    setVoted(true);
    setError(null);
    socket.emit("game:vote", { target_id: targetId } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setVoted(false);
      }
    });
  };

  const sendChat = (event: FormEvent) => {
    event.preventDefault();
    if (stage !== "discussion" || !isAlive || chatSending) return;
    const text = chatInput.trim();
    if (!text) return;
    setChatSending(true);
    setError(null);
    socket.emit("game:chat", { text } as any, (response: any) => {
      setChatSending(false);
      if (response?.error) {
        setError(response.error);
        return;
      }
      setChatInput("");
    });
  };

  const playerById = (id: string | null | undefined) =>
    id ? players.find((p) => p.session_id === id) : undefined;
  const impostorPlayer = revealState?.impostorId
    ? playerById(revealState.impostorId)
    : undefined;
  const impostorName = impostorPlayer?.nickname ?? "Jugador";
  const eliminatedPlayer = revealState?.eliminatedId
    ? playerById(revealState.eliminatedId)
    : undefined;

  const isLive = stage === "discussion" || stage === "voting";
  const isImageMedia =
    question?.mediaType === "image" ||
    (question?.mediaType === "video" &&
      /\.(gif|png|jpe?g|webp)$/i.test(question.mediaUrl));

  /* ---------------- Live circle + chat layout ---------------- */

  const renderCircle = () => {
    const list = circlePlayers;
    const count = Math.max(1, list.length);
    const step = 360 / count;
    const ownId = sessionId ?? voteState?.ownSessionId ?? null;
    const selectedId =
      selectedPlayerId ??
      (stage === "discussion" && ownId && isAlive ? ownId : null);
    const selected = list.find((p) => p.session_id === selectedId);
    const selectedPlayer = playerById(selected?.session_id);
    const selectedIsOwn = Boolean(ownId && selected?.session_id === ownId);

    return (
      <section className="im-live-top">
        <div className="im-stage-head">
          <span className="chip">
            {stage === "discussion"
              ? "💬 Discusión"
              : "🗳️ Votación"}
          </span>
          <span className="chip">
            {stage === "voting"
              ? `Votos: ${votedCount}/${totalVoters}`
              : `${aliveIds.length} en juego`}
          </span>
          <span className="chip">Ronda {round}</span>
        </div>

        <div
          className="im-stage-circle"
          style={{ "--im-count": count } as CSSProperties}
        >
          <div className="im-stage-glow" aria-hidden="true" />
          <div className="im-stage-center" aria-live="polite">
            {selected ? (
              <>
                <span className="im-center-label">
                  {selectedIsOwn
                    ? "Tu respuesta"
                    : `Respuesta de ${selectedPlayer?.nickname ?? "Jugador"}`}
                </span>
                <span className="im-center-answer">
                  {selected.answer.length > 0 ? (
                    selected.answer
                  ) : (
                    <span className="muted">(sin respuesta)</span>
                  )}
                </span>
              </>
            ) : (
              <span className="im-center-hint">
                Tocá un avatar para ver su respuesta
              </span>
            )}
          </div>

          {list.map((person, index) => {
            const player = playerById(person.session_id);
            const isMe = person.session_id === sessionId;
            const isSelected = selected?.session_id === person.session_id;
            const eliminated =
              stage === "discussion"
                ? !person.alive
                : !aliveIds.includes(person.session_id);
            const isOwnVoteTarget = Boolean(
              voteState && person.session_id === voteState.ownSessionId
            );
            const clickable = stage === "discussion" ? person.alive : !eliminated;
            const angle = index * step;
            return (
              <button
                key={person.session_id}
                type="button"
                className={`im-node${isSelected ? " selected" : ""}${
                  eliminated ? " eliminated" : ""
                }${isMe ? " me" : ""}${
                  stage === "voting" && isOwnVoteTarget ? " own" : ""
                }`}
                style={{
                  transform: `rotate(${angle}deg) translateY(calc(-1 * var(--im-radius))) rotate(${-angle}deg)`,
                }}
                onClick={() => {
                  if (!clickable) return;
                  setSelectedPlayerId(person.session_id);
                }}
                disabled={!clickable}
                aria-pressed={isSelected}
                aria-label={`Ver respuesta de ${player?.nickname ?? "Jugador"}`}
              >
                <span className="im-avatar-wrap">
                  {player && (
                    <img
                      src={avatarUrl(player.avatar_id)}
                      alt={player.nickname}
                      className="im-avatar"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.visibility =
                          "hidden";
                      }}
                    />
                  )}
                </span>
                <span className="im-nickname">
                  {player?.nickname ?? "Jugador"}
                  {isMe ? " (vos)" : ""}
                </span>
              </button>
            );
          })}
        </div>

        {stage === "voting" && voteState && isAlive && (
          <div className="im-vote-actions">
            {!voted ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary im-vote-btn"
                  disabled={
                    !selected ||
                    !voteState.canVote ||
                    selected.session_id === voteState.ownSessionId
                  }
                  onClick={() => {
                    if (!selected) return;
                    castVote(selected.session_id);
                  }}
                >
                  {selected
                    ? selected.session_id === voteState.ownSessionId
                      ? "No podés votarte a vos mismo"
                      : `Votar a ${
                          playerById(selected.session_id)?.nickname ?? "Jugador"
                        }`
                    : "Elegí a quién votar"}
                </button>
              </>
            ) : (
              <div className="rl-waiting" role="status" aria-live="polite">
                <span className="rl-waiting-icon">✅</span>
                <span>
                  Voto enviado · esperando a los demás ({votedCount}/
                  {totalVoters})
                </span>
              </div>
            )}
          </div>
        )}

        {stage === "voting" && !isAlive && (
          <p className="muted rl-hint">Estás eliminado: mirás la votación.</p>
        )}
        {stage === "voting" && isAlive && !voted && (
          <p className="muted rl-hint im-live-hint">
            Tocá un avatar y votá · nadie puede votarse a sí mismo
          </p>
        )}
      </section>
    );
  };

  const renderChat = () => {
    const canChat = stage === "discussion" && isAlive;
    return (
      <section className="im-chat-panel" aria-label="Chat de la partida">
        <div className="im-chat-head">
          <span className="im-chat-title">Chat</span>
          <span className="im-chat-state">
            {stage === "discussion"
              ? isAlive
                ? "Censurado automáticamente"
                : "Solo lectura (eliminado)"
              : "Cerrado durante la votación"}
          </span>
        </div>
        <div className="im-chat-list" ref={chatListRef} aria-live="polite">
          {chat.length === 0 ? (
            <p className="im-chat-empty muted">
              {canChat
                ? "Nadie escribió todavía. Arrancá la discusión…"
                : "Sin mensajes en esta ronda."}
            </p>
          ) : (
            chat.map((message) => {
              const author = playerById(message.session_id);
              const isMe = message.session_id === sessionId;
              return (
                <div
                  key={message.id}
                  className={`im-chat-msg${isMe ? " me" : ""}`}
                >
                  <span className="im-chat-author">
                    {author?.nickname ?? "Jugador"}
                    {isMe ? " (vos)" : ""}
                  </span>
                  <span className="im-chat-text">{message.text}</span>
                </div>
              );
            })
          )}
        </div>
        <form className="im-chat-form" onSubmit={sendChat}>
          <input
            className="im-chat-input"
            type="text"
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            maxLength={chatMaxLength}
            placeholder={
              canChat
                ? "Escribí un mensaje…"
                : stage === "discussion"
                ? "Estás eliminado"
                : "Chat cerrado"
            }
            disabled={!canChat || chatSending}
            aria-label="Mensaje para el chat"
            autoComplete="off"
            enterKeyHint="send"
          />
          <button
            className="btn btn-primary im-chat-send"
            type="submit"
            disabled={!canChat || chatSending || chatInput.trim().length === 0}
          >
            Enviar
          </button>
        </form>
      </section>
    );
  };

  return (
    <div className={`screen im-screen${isLive ? " im-live-screen" : ""}`}>
      <header className="game-top">
        <div className="game-meta">
          <span className="game-meta-label">Minijuego</span>
          <span className="game-meta-title">Impostor</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className="turn-pill">
            {stage === "voting"
              ? "🗳️ Votación"
              : stage === "discussion"
              ? "💬 Discusión"
              : stage === "reveal"
              ? "🏁 Resultados"
              : `Ronda ${round}`}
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

      {isLive && (
        <main className="page page-wide im-live-main">
          {renderCircle()}
          {renderChat()}
        </main>
      )}

      {!isLive && (
        <main className="page page-wide rl-main">
          {(stage === "waiting" || stage === "spectating") && (
            <div className="waiting-screen" style={{ padding: 0 }}>
              <div className="waiting-emoji">🎭</div>
              <h1 className="title-lg" style={{ margin: 0 }}>
                {stage === "spectating" ? "Quedaste eliminado" : "Impostor"}
              </h1>
              <p className="muted" style={{ margin: 0 }}>
                {stage === "spectating"
                  ? "Mirá la partida y esperá los resultados…"
                  : "Preparando la ronda…"}{" "}
                {stage === "waiting" && (
                  <span className="dots">
                    <span />
                    <span />
                    <span />
                  </span>
                )}
              </p>
            </div>
          )}

          {stage === "answering" && question && (
            <section className="question-card rl-card">
              <div className="rl-head">
                <span className="chip">Ronda {round}</span>
                <span className="chip">✍️ Respondé</span>
                <span className="chip">
                  Respondieron: {submittedCount}/{totalPlayers}
                </span>
              </div>

              <h2 className="question-text rl-prompt">{question.enunciado}</h2>

              {question.mediaUrl && (
                <div className="question-media">
                  {mediaError ? (
                    <div className="media-error">
                      No se pudo cargar el medio de la pregunta
                    </div>
                  ) : isImageMedia ? (
                    <img
                      src={question.mediaUrl}
                      alt="Pregunta"
                      onError={() => setMediaError(true)}
                    />
                  ) : question.mediaType === "audio" ? (
                    <audio
                      key={question.id}
                      ref={(el) => {
                        mediaRef.current = el;
                      }}
                      controls
                      autoPlay
                      src={question.mediaUrl}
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
                      src={question.mediaUrl}
                      style={{
                        maxWidth: "100%",
                        maxHeight: 240,
                        borderRadius: 14,
                      }}
                      onError={() => setMediaError(true)}
                    />
                  )}
                </div>
              )}

              <div className="option-grid">
                {question.opciones.map((op, i) => {
                  const isSelected = selectedOption === op;
                  return (
                    <button
                      key={`${op}-${i}`}
                      className={`option${isSelected ? " selected" : ""}`}
                      onClick={() => submitAnswer(op)}
                      disabled={submitted}
                    >
                      <span className="option-key">
                        {OPTION_KEYS[i] ?? i + 1}
                      </span>
                      <span>{op}</span>
                    </button>
                  );
                })}
              </div>

              {submitted && (
                <div className="rl-waiting" role="status" aria-live="polite">
                  <span className="rl-waiting-icon">✅</span>
                  <span>
                    Respuesta enviada · esperando a los demás ({submittedCount}/
                    {totalPlayers})
                  </span>
                </div>
              )}
            </section>
          )}

          {stage === "impostor" && (
            <section className="question-card rl-card im-impostor-card">
              <div className="rl-head">
                <span className="chip">Ronda {round}</span>
                <span className="chip im-chip-impostor">🎭 Sos el impostor</span>
                <span className="chip">
                  Respondieron: {submittedCount}/{totalPlayers}
                </span>
              </div>

              <h2 className="question-text rl-prompt">
                Defendé esta respuesta
              </h2>
              <p className="muted rl-hint">
                No ves la pregunta. Convencé a los demás de que esta es la
                respuesta correcta en la discusión.
              </p>

              <div className="im-fake-answer">{fakeAnswer}</div>

              {!submitted ? (
                <div className="rl-actions">
                  <button className="btn btn-primary" onClick={defendAnswer}>
                    Defender esta respuesta
                  </button>
                </div>
              ) : (
                <div className="rl-waiting" role="status" aria-live="polite">
                  <span className="rl-waiting-icon">✅</span>
                  <span>
                    Respuesta defendida · esperando a los demás ({submittedCount}
                    /{totalPlayers})
                  </span>
                </div>
              )}
            </section>
          )}

          {stage === "reveal" && revealState && (
            <section className="question-card rl-card">
              <div className="rl-head">
                <span className="chip">Ronda {round}</span>
                <span className="chip">🏁 Resultados</span>
                <span className="chip">
                  {revealState.votesCast} voto
                  {revealState.votesCast === 1 ? "" : "s"}
                </span>
              </div>

              <div className="im-correct-answer">
                <span className="game-meta-label">Respuesta correcta</span>
                <strong>{revealState.correcta}</strong>
              </div>

              <div
                className={`im-impostor-banner${
                  revealState.impostorLeft
                    ? " left"
                    : revealState.discovered
                    ? " discovered"
                    : " hidden"
                }`}
                role="status"
                aria-live="polite"
              >
                {revealState.impostorLeft ? (
                  <span>🎭 El impostor abandonó la partida</span>
                ) : (
                  <>
                    <span>
                      🎭 El impostor era <strong>{impostorName}</strong>
                    </span>
                    <span className="im-badge">
                      {revealState.discovered
                        ? "¡Descubierto!"
                        : "No descubierto"}
                    </span>
                  </>
                )}
              </div>

              {!revealState.impostorLeft && (
                <div className="im-elimination-line">
                  {revealState.eliminatedId ? (
                    <span>
                      {revealState.eliminatedId === revealState.impostorId
                        ? "🚫 Sacaron al impostor"
                        : `🚫 Eliminaron a ${
                            eliminatedPlayer?.nickname ?? "un tripulante"
                          }`}
                    </span>
                  ) : revealState.tie ? (
                    <span>🤝 Empate: nadie fue eliminado</span>
                  ) : (
                    <span>🤷 Nadie fue eliminado</span>
                  )}
                  {revealState.gameOver && (
                    <span className="im-gameover-tag">
                      {revealState.discovered
                        ? "Ganaron los tripulantes"
                        : "Ganó el impostor"}
                    </span>
                  )}
                </div>
              )}

              {!revealState.impostorLeft && (
                <p className="muted rl-hint">
                  {revealState.discovered
                    ? "El impostor suma 0. Los tripulantes que lo votaron suman +10."
                    : revealState.gameOver
                    ? "El impostor no fue descubierto y suma su bonus."
                    : "Los tripulantes que votaron al impostor suman +10."}
                </p>
              )}

              <div className="rl-results">
                {revealState.results.map((result, index) => {
                  const player = playerById(result.session_id);
                  const isImpostor =
                    Boolean(revealState.impostorId) &&
                    result.session_id === revealState.impostorId;
                  const isEmpty = result.answer.length === 0;
                  const isEliminated =
                    Boolean(revealState.eliminatedId) &&
                    result.session_id === revealState.eliminatedId;
                  return (
                    <div
                      key={`${result.session_id}-${index}`}
                      className={`rl-result${isImpostor ? " top" : ""}${
                        isEmpty ? " empty" : ""
                      }`}
                    >
                      <div className="rl-result-author">
                        {player && (
                          <img
                            src={avatarUrl(player.avatar_id)}
                            alt=""
                            className="rl-avatar"
                            onError={(e) => {
                              (
                                e.currentTarget as HTMLImageElement
                              ).style.visibility = "hidden";
                            }}
                          />
                        )}
                        <span className="rl-author-name">
                          {player?.nickname ?? "Jugador"}
                        </span>
                        {isImpostor && (
                          <span className="rl-own-badge">Impostor</span>
                        )}
                        {isEliminated && (
                          <span className="rl-own-badge">Eliminado</span>
                        )}
                      </div>
                      <div className="rl-result-text">
                        {isEmpty ? (
                          <span className="muted">(sin respuesta)</span>
                        ) : (
                          result.answer
                        )}
                      </div>
                      <div className="rl-result-stats">
                        <span className="rl-votes">
                          {result.votes} voto{result.votes === 1 ? "" : "s"}
                        </span>
                        {result.voted_for_impostor && (
                          <span className="rl-votes">Acertó el voto</span>
                        )}
                        {result.points > 0 && (
                          <span className="rl-points">+{result.points} pts</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </main>
      )}
    </div>
  );
}
