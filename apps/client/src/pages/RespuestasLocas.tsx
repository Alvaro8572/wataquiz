import { useEffect, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { avatarUrl } from "../lib/avatars";

const DEFAULT_ANSWER_MS = 45000;
const DEFAULT_VOTE_MS = 20000;

type Stage = "waiting" | "answering" | "voting" | "reveal";

type PromptState = {
  id: string;
  enunciado: string;
  round: number;
  totalRounds: number;
  maxLength: number;
};

type VoteAnswer = {
  id: string;
  text: string;
};

type VoteState = {
  round: number;
  totalRounds: number;
  promptId: string;
  enunciado: string;
  answers: VoteAnswer[];
  ownAnswerId: string | null;
};

type RevealResult = {
  answer_id: string | null;
  text: string;
  author: string;
  votes: number;
  points: number;
};

type RevealState = {
  round: number;
  totalRounds: number;
  promptId: string;
  enunciado: string;
  results: RevealResult[];
  votesCast: number;
};

export function RespuestasLocasGame() {
  const players = useStore((s) => s.players);
  const setError = useStore((s) => s.setError);

  const socket = getSocket();

  const [stage, setStage] = useState<Stage>("waiting");
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const [voteState, setVoteState] = useState<VoteState | null>(null);
  const [revealState, setRevealState] = useState<RevealState | null>(null);
  const [round, setRound] = useState(1);
  const [totalRounds, setTotalRounds] = useState(1);
  const [answerText, setAnswerText] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [submittedCount, setSubmittedCount] = useState(0);
  const [totalPlayers, setTotalPlayers] = useState(() => players.length || 3);
  const [selectedVoteId, setSelectedVoteId] = useState<string | null>(null);
  const [voted, setVoted] = useState(false);
  const [votedCount, setVotedCount] = useState(0);
  const [totalVoters, setTotalVoters] = useState(() => players.length || 3);
  const [timer, setTimer] = useState(0);
  const [totalTimer, setTotalTimer] = useState(45);
  const [timerKey, setTimerKey] = useState(0);

  useEffect(() => {
    if (!socket) return;

    const resetForNewRound = () => {
      setPrompt(null);
      setVoteState(null);
      setRevealState(null);
      setAnswerText("");
      setSubmitted(false);
      setSubmittedCount(0);
      setSelectedVoteId(null);
      setVoted(false);
      setVotedCount(0);
      setTimer(0);
      setTotalTimer(45);
    };

    const onRoundStart = (data: any) => {
      if (data?.minigame && data.minigame !== "respuestas_locas") return;
      if (typeof data?.round === "number") setRound(data.round);
      if (typeof data?.totalRounds === "number") setTotalRounds(data.totalRounds);
      resetForNewRound();
      setStage("waiting");
    };

    const onQuestion = (data: any) => {
      if (data?.minigame && data.minigame !== "respuestas_locas") return;
      const r = typeof data?.round === "number" ? data.round : 1;
      const total =
        typeof data?.totalRounds === "number" ? data.totalRounds : 1;
      setRound(r);
      setTotalRounds(total);
      setPrompt({
        id: data?.id ?? "",
        enunciado: data?.enunciado ?? "",
        round: r,
        totalRounds: total,
        maxLength: Number(data?.max_length) || 120,
      });
      setVoteState(null);
      setRevealState(null);
      setAnswerText("");
      setSubmitted(Boolean(data?.has_answered));
      setSubmittedCount(Number(data?.submitted_count) || 0);
      setTotalPlayers(
        Number(data?.total_players) || useStore.getState().players.length || 3
      );
      setSelectedVoteId(null);
      setVoted(false);
      const remainingMs = Number(data?.timer_ms) || DEFAULT_ANSWER_MS;
      setTimer(Math.max(1, Math.ceil(remainingMs / 1000)));
      setTotalTimer(Math.round(DEFAULT_ANSWER_MS / 1000));
      setTimerKey((k) => k + 1);
      setStage("answering");
    };

    const onAnswerUpdate = (data: any) => {
      if (typeof data?.submitted === "number") {
        setSubmittedCount(data.submitted);
      }
      if (typeof data?.total === "number") setTotalPlayers(data.total);
    };

    const onVoteStart = (data: any) => {
      if (data?.minigame && data.minigame !== "respuestas_locas") return;
      const r = typeof data?.round === "number" ? data.round : 1;
      const total =
        typeof data?.totalRounds === "number" ? data.totalRounds : 1;
      const answers: VoteAnswer[] = Array.isArray(data?.answers)
        ? data.answers
            .filter(
              (item: any) =>
                item && typeof item.id === "string" && typeof item.text === "string"
            )
            .map((item: any) => ({ id: item.id, text: item.text }))
        : [];
      setRound(r);
      setTotalRounds(total);
      setPrompt({
        id: data?.prompt_id ?? "",
        enunciado: data?.enunciado ?? "",
        round: r,
        totalRounds: total,
        maxLength: 120,
      });
      setVoteState({
        round: r,
        totalRounds: total,
        promptId: data?.prompt_id ?? "",
        enunciado: data?.enunciado ?? "",
        answers,
        ownAnswerId:
          typeof data?.own_answer_id === "string" ? data.own_answer_id : null,
      });
      setRevealState(null);
      setSubmitted(true);
      setVoted(Boolean(data?.has_voted));
      setSelectedVoteId(null);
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
      if (data?.minigame && data.minigame !== "respuestas_locas") return;
      const r = typeof data?.round === "number" ? data.round : 1;
      const total =
        typeof data?.total_rounds === "number"
          ? data.total_rounds
          : typeof data?.totalRounds === "number"
          ? data.totalRounds
          : 1;
      const results: RevealResult[] = Array.isArray(data?.results)
        ? data.results.map((item: any) => ({
            answer_id:
              typeof item?.answer_id === "string" ? item.answer_id : null,
            text: typeof item?.text === "string" ? item.text : "",
            author: typeof item?.author === "string" ? item.author : "",
            votes: Number(item?.votes) || 0,
            points: Number(item?.points) || 0,
          }))
        : [];
      setRound(r);
      setTotalRounds(total);
      setPrompt({
        id: data?.prompt_id ?? "",
        enunciado: data?.enunciado ?? "",
        round: r,
        totalRounds: total,
        maxLength: 120,
      });
      setRevealState({
        round: r,
        totalRounds: total,
        promptId: data?.prompt_id ?? "",
        enunciado: data?.enunciado ?? "",
        results,
        votesCast: Number(data?.votes_cast) || 0,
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
    if (stage !== "answering" && stage !== "voting") return;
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

  const timerVisible = stage === "answering" || stage === "voting";
  const isLow = timerVisible && timer <= 10;
  const pct = Math.max(
    0,
    Math.min(100, (timer / Math.max(1, totalTimer)) * 100)
  );
  const maxLength = prompt?.maxLength ?? 120;
  const trimmedLength = answerText.trim().length;

  const submitAnswer = (text: string) => {
    if (stage !== "answering" || !prompt || submitted) return;
    setSubmitted(true);
    setAnswerText(text);
    socket.emit("game:answer", { answer: text } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setSubmitted(false);
      }
    });
  };

  const castVote = (answerId: string) => {
    if (stage !== "voting" || voted || !voteState) return;
    if (voteState.ownAnswerId === answerId) return;
    setSelectedVoteId(answerId);
    setVoted(true);
    socket.emit("game:vote", { answer_id: answerId } as any, (response: any) => {
      if (response?.error) {
        setError(response.error);
        setVoted(false);
        setSelectedVoteId(null);
      }
    });
  };

  const playerById = (id: string) =>
    players.find((p) => p.session_id === id);
  const maxVotes = revealState
    ? Math.max(0, ...revealState.results.map((r) => r.votes))
    : 0;

  return (
    <div className="screen rl-screen">
      <header className="game-top">
        <div className="game-meta">
          <span className="game-meta-label">Minijuego</span>
          <span className="game-meta-title">Respuestas locas</span>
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
            <div className="waiting-emoji">😂</div>
            <h1 className="title-lg" style={{ margin: 0 }}>
              Respuestas locas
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

        {stage === "answering" && prompt && (
          <section className="question-card rl-card">
            <div className="rl-head">
              <span className="chip">
                Ronda {round}/{totalRounds}
              </span>
              <span className="chip">✍️ Respondé</span>
            </div>

            <h2 className="question-text rl-prompt">{prompt.enunciado}</h2>

            {!submitted ? (
              <>
                <textarea
                  className="rl-textarea"
                  value={answerText}
                  onChange={(e) => setAnswerText(e.target.value)}
                  maxLength={maxLength}
                  rows={3}
                  placeholder="Escribí una respuesta corta y picante…"
                  aria-label="Tu respuesta"
                />
                <div className="rl-input-meta">
                  <span className="muted">
                    Respuestas enviadas: {submittedCount}/{totalPlayers}
                  </span>
                  <span className="muted">
                    {answerText.length}/{maxLength}
                  </span>
                </div>
                <div className="rl-actions">
                  <button
                    className="btn btn-primary"
                    onClick={() => submitAnswer(answerText.trim())}
                    disabled={trimmedLength === 0}
                  >
                    Enviar respuesta
                  </button>
                  <button
                    className="btn btn-ghost"
                    onClick={() => submitAnswer("")}
                  >
                    Dejarla vacía
                  </button>
                </div>
              </>
            ) : (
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

        {stage === "voting" && voteState && (
          <section className="question-card rl-card">
            <div className="rl-head">
              <span className="chip">
                Ronda {round}/{totalRounds}
              </span>
              <span className="chip">🗳️ Votá la más graciosa</span>
              <span className="chip">
                Votos: {votedCount}/{totalVoters}
              </span>
            </div>

            <h2 className="question-text rl-prompt">
              {voteState.enunciado}
            </h2>

            <div className="rl-answer-list">
              {voteState.answers.map((answer) => {
                const isOwn = answer.id === voteState.ownAnswerId;
                const isSelected = selectedVoteId === answer.id;
                const disabled = voted || isOwn;
                return (
                  <button
                    key={answer.id}
                    className={`rl-answer-option${isSelected ? " selected" : ""}${
                      isOwn ? " own" : ""
                    }`}
                    onClick={() => castVote(answer.id)}
                    disabled={disabled}
                  >
                    <span className="rl-answer-text">{answer.text}</span>
                    {isOwn && <span className="rl-own-badge">Tu respuesta</span>}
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
                No podés votar tu propia respuesta. Si no votás a tiempo, no
                suma.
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

            <h2 className="question-text rl-prompt">
              {revealState.enunciado}
            </h2>

            <div
              className="rl-results"
              role="status"
              aria-live="polite"
            >
              {revealState.results.map((result, index) => {
                const author = playerById(result.author);
                const authorName = author?.nickname ?? "Jugador";
                const isTop = maxVotes > 0 && result.votes === maxVotes;
                const isEmpty = result.text.length === 0;
                return (
                  <div
                    key={`${result.author}-${result.answer_id ?? "empty"}-${index}`}
                    className={`rl-result${isTop ? " top" : ""}${
                      isEmpty ? " empty" : ""
                    }`}
                  >
                    <div className="rl-result-author">
                      {author && (
                        <img
                          src={avatarUrl(author.avatar_id)}
                          alt=""
                          className="rl-avatar"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.visibility =
                              "hidden";
                          }}
                        />
                      )}
                      <span className="rl-author-name">{authorName}</span>
                    </div>
                    <div className="rl-result-text">
                      {isEmpty ? (
                        <span className="muted">(sin respuesta)</span>
                      ) : (
                        result.text
                      )}
                    </div>
                    <div className="rl-result-stats">
                      <span className="rl-votes">
                        {result.votes} voto{result.votes === 1 ? "" : "s"}
                      </span>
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
