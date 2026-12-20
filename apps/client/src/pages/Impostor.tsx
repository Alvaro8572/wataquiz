import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { avatarUrl } from "../lib/avatars";

const DEFAULT_ANSWER_MS = 20000;
const DEFAULT_VOTE_MS = 20000;
const OPTION_KEYS = ["A", "B", "C", "D"];

type Stage = "waiting" | "answering" | "impostor" | "voting" | "reveal";

type CrewQuestion = {
  id: string;
  enunciado: string;
  opciones: string[];
  mediaUrl: string;
  mediaType: string;
  round: number;
  totalRounds: number;
};

type VotePlayer = {
  session_id: string;
  answer: string;
};

type VoteState = {
  round: number;
  totalRounds: number;
  players: VotePlayer[];
  ownSessionId: string | null;
  canSelfVote: boolean;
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
  totalRounds: number;
  correcta: string;
  impostorId: string | null;
  discovered: boolean;
  votesCast: number;
  totalPlayers: number;
  results: RevealResult[];
  impostorLeft: boolean;
};

export function ImpostorGame() {
  const players = useStore((s) => s.players);
  const setError = useStore((s) => s.setError);

  const socket = getSocket();

  const [stage, setStage] = useState<Stage>("waiting");
  const [question, setQuestion] = useState<CrewQuestion | null>(null);
  const [fakeAnswer, setFakeAnswer] = useState("");
  const [voteState, setVoteState] = useState<VoteState | null>(null);
  const [revealState, setRevealState] = useState<RevealState | null>(null);
  const [round, setRound] = useState(1);
  const [totalRounds, setTotalRounds] = useState(1);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submittedCount, setSubmittedCount] = useState(0);
  const [totalPlayers, setTotalPlayers] = useState(() => players.length || 3);
  const [selectedTarget, setSelectedTarget] = useState<string | null>(null);
  const [voted, setVoted] = useState(false);
  const [votedCount, setVotedCount] = useState(0);
  const [totalVoters, setTotalVoters] = useState(() => players.length || 3);
  const [timer, setTimer] = useState(0);
  const [totalTimer, setTotalTimer] = useState(20);
  const [timerKey, setTimerKey] = useState(0);
  const [mediaError, setMediaError] = useState(false);
  const mediaRef = useRef<HTMLMediaElement | null>(null);

  useEffect(() => {
    if (!socket) return;

    const resetForNewRound = () => {
      setQuestion(null);
      setFakeAnswer("");
      setVoteState(null);
      setRevealState(null);
      setSelectedOption(null);
      setSubmitted(false);
      setSubmittedCount(0);
      setSelectedTarget(null);
      setVoted(false);
      setVotedCount(0);
      setMediaError(false);
      setTimer(0);
      setTotalTimer(20);
    };

    const onRoundStart = (data: any) => {
      if (data?.minigame && data.minigame !== "impostor") return;
      if (typeof data?.round === "number") setRound(data.round);
      if (typeof data?.totalRounds === "number") {
        setTotalRounds(data.totalRounds);
      }
      resetForNewRound();
      setStage("waiting");
    };

    const onQuestion = (data: any) => {
      if (data?.minigame && data.minigame !== "impostor") return;
      const r = typeof data?.round === "number" ? data.round : 1;
      const total =
        typeof data?.totalRounds === "number" ? data.totalRounds : 1;
      setRound(r);
      setTotalRounds(total);
      setVoteState(null);
      setRevealState(null);
      setSelectedOption(null);
      setMediaError(false);
      setSubmitted(Boolean(data?.has_answered));
      setSubmittedCount(Number(data?.submitted_count) || 0);
      setTotalPlayers(
        Number(data?.total_players) || useStore.getState().players.length || 3
      );
      setSelectedTarget(null);
      setVoted(false);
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
        totalRounds: total,
      });
      setStage("answering");
    };

    const onAnswerUpdate = (data: any) => {
      if (typeof data?.submitted === "number") {
        setSubmittedCount(data.submitted);
      }
      if (typeof data?.total === "number") setTotalPlayers(data.total);
    };

    const onVoteStart = (data: any) => {
      if (data?.minigame && data.minigame !== "impostor") return;
      const r = typeof data?.round === "number" ? data.round : 1;
      const total =
        typeof data?.totalRounds === "number" ? data.totalRounds : 1;
      const votePlayers: VotePlayer[] = Array.isArray(data?.players)
        ? data.players
            .filter(
              (item: any): item is VotePlayer =>
                item &&
                typeof item.session_id === "string" &&
                typeof item.answer === "string"
            )
            .map((item: VotePlayer) => ({
              session_id: item.session_id,
              answer: item.answer,
            }))
        : [];
      setRound(r);
      setTotalRounds(total);
      setVoteState({
        round: r,
        totalRounds: total,
        players: votePlayers,
        ownSessionId:
          typeof data?.own_session_id === "string"
            ? data.own_session_id
            : useStore.getState().session?.id ?? null,
        canSelfVote: Boolean(data?.can_self_vote),
      });
      setRevealState(null);
      setSubmitted(true);
      setVoted(Boolean(data?.has_voted));
      setSelectedTarget(null);
      setVotedCount(Number(data?.voted_count) || 0);
      setTotalVoters(
        Number(data?.total_voters) || useStore.getState().players.length || 3
      );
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
      const total =
        typeof data?.total_rounds === "number"
          ? data.total_rounds
          : typeof data?.totalRounds === "number"
          ? data.totalRounds
          : 1;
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
      setRound(r);
      setTotalRounds(total);
      setRevealState({
        round: r,
        totalRounds: total,
        correcta: typeof data?.correcta === "string" ? data.correcta : "",
        impostorId:
          typeof data?.impostor_id === "string" ? data.impostor_id : null,
        discovered: Boolean(data?.discovered),
        votesCast: Number(data?.votes_cast) || 0,
        totalPlayers: Number(data?.total_players) || results.length,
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
    socket.on("game:voteStart", onVoteStart);
    socket.on("game:voteUpdate", onVoteUpdate);
    socket.on("game:reveal", onReveal);
    socket.on("game:leaderboard", onLeaderboard);

    return () => {
      socket.off("game:roundStart", onRoundStart);
      socket.off("game:question", onQuestion);
      socket.off("game:answerUpdate", onAnswerUpdate);
      socket.off("game:voteStart", onVoteStart);
      socket.off("game:voteUpdate", onVoteUpdate);
      socket.off("game:reveal", onReveal);
      socket.off("game:leaderboard", onLeaderboard);
    };
  }, [socket]);

  // Visual countdown only; the server owns the authoritative timeouts.
  useEffect(() => {
    if (stage !== "answering" && stage !== "impostor" && stage !== "voting") {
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

  const timerVisible =
    stage === "answering" || stage === "impostor" || stage === "voting";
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
    if (stage !== "voting" || voted || !voteState) return;
    if (targetId === voteState.ownSessionId && !voteState.canSelfVote) return;
    setSelectedTarget(targetId);
    setVoted(true);
    setError(null);
    socket.emit("game:vote", { target_id: targetId } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setVoted(false);
        setSelectedTarget(null);
      }
    });
  };

  const playerById = (id: string) => players.find((p) => p.session_id === id);
  const impostorPlayer = revealState?.impostorId
    ? playerById(revealState.impostorId)
    : undefined;
  const impostorName = impostorPlayer?.nickname ?? "Jugador";
  const crewCount = revealState
    ? Math.max(0, revealState.totalPlayers - (revealState.impostorId ? 1 : 0))
    : 0;

  const isImageMedia =
    question?.mediaType === "image" ||
    (question?.mediaType === "video" &&
      /\.(gif|png|jpe?g|webp)$/i.test(question.mediaUrl));

  return (
    <div className="screen rl-screen">
      <header className="game-top">
        <div className="game-meta">
          <span className="game-meta-label">Minijuego</span>
          <span className="game-meta-title">Impostor</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className="turn-pill">
            {stage === "voting"
              ? "🗳️ Votación"
              : stage === "reveal"
              ? "🏁 Resultados"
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

      <main className="page page-wide rl-main">
        {stage === "waiting" && (
          <div className="waiting-screen" style={{ padding: 0 }}>
            <div className="waiting-emoji">🎭</div>
            <h1 className="title-lg" style={{ margin: 0 }}>
              Impostor
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              Preparando la ronda…{" "}
              <span className="dots">
                <span />
                <span />
                <span />
              </span>
            </p>
          </div>
        )}

        {stage === "answering" && question && (
          <section className="question-card rl-card">
            <div className="rl-head">
              <span className="chip">
                Ronda {round}/{totalRounds}
              </span>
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
              <span className="chip">
                Ronda {round}/{totalRounds}
              </span>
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
              respuesta correcta.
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
                  Respuesta defendida · esperando a los demás ({submittedCount}/
                  {totalPlayers})
                </span>
              </div>
            )}
          </section>
        )}

        {stage === "voting" && voteState && (
          <section className="question-card rl-card">
            <div className="rl-head">
              <span className="chip">
                Ronda {round}/{totalRounds}
              </span>
              <span className="chip">🕵️ ¿Quién es el impostor?</span>
              <span className="chip">
                Votos: {votedCount}/{totalVoters}
              </span>
            </div>

            <p className="muted rl-hint">
              Según lo que respondió cada jugador, votá por quién creés que es
              el impostor.
            </p>

            <div className="im-candidate-list">
              {voteState.players.map((candidate) => {
                const player = playerById(candidate.session_id);
                const isOwn = candidate.session_id === voteState.ownSessionId;
                const isSelected = selectedTarget === candidate.session_id;
                const disabled = voted || (isOwn && !voteState.canSelfVote);
                return (
                  <button
                    key={candidate.session_id}
                    className={`im-candidate${isSelected ? " selected" : ""}${
                      isOwn ? " own" : ""
                    }`}
                    onClick={() => castVote(candidate.session_id)}
                    disabled={disabled}
                  >
                    <span className="im-candidate-meta">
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
                      {isOwn && <span className="rl-own-badge">Vos</span>}
                    </span>
                    <span className="im-candidate-answer">
                      {candidate.answer.length > 0 ? (
                        candidate.answer
                      ) : (
                        <span className="muted">(sin respuesta)</span>
                      )}
                    </span>
                    {isSelected && <span className="rl-vote-check">✓</span>}
                  </button>
                );
              })}
            </div>

            {voted ? (
              <div className="rl-waiting" role="status" aria-live="polite">
                <span className="rl-waiting-icon">✅</span>
                <span>
                  Voto enviado · esperando a los demás ({votedCount}/
                  {totalVoters})
                </span>
              </div>
            ) : (
              <p className="muted rl-hint">
                {voteState.canSelfVote
                  ? "El impostor también vota y puede votarse a sí mismo."
                  : "No podés votarte a vos mismo."}
              </p>
            )}
          </section>
        )}

        {stage === "reveal" && revealState && (
          <section className="question-card rl-card">
            <div className="rl-head">
              <span className="chip">
                Ronda {round}/{totalRounds}
              </span>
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
                <span>🎭 El impostor abandonó la ronda</span>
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
              <p className="muted rl-hint">
                {revealState.discovered
                  ? "El impostor no suma puntos. Los tripulantes que lo votaron suman +10."
                  : `El impostor no fue descubierto y suma +${
                      10 * crewCount
                    } pts. Los tripulantes que lo votaron suman +10.`}
              </p>
            )}

            <div className="rl-results">
              {revealState.results.map((result, index) => {
                const player = playerById(result.session_id);
                const isImpostor =
                  Boolean(revealState.impostorId) &&
                  result.session_id === revealState.impostorId;
                const isEmpty = result.answer.length === 0;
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
    </div>
  );
}
