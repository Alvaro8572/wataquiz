import { useEffect, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { avatarUrl } from "../lib/avatars";
import { playSfx } from "../lib/sfx";
import { CopyIcon, CheckIcon, CloseIcon, CrownIcon } from "../components/Icons";

type MinigameKey =
  | "preguntas"
  | "impostor"
  | "respuestas_locas"
  | "combostreak"
  | "papa_caliente"
  | "casino";

type MinigameConfig = {
  key: MinigameKey;
  label: string;
  icon: string;
  min: number;
};

const GENERAL_MINIGAMES: MinigameConfig[] = [
  { key: "preguntas", label: "Preguntas", icon: "🤔", min: 0 },
  { key: "impostor", label: "Impostor", icon: "🎭", min: 0 },
  { key: "respuestas_locas", label: "Respuestas locas", icon: "😂", min: 0 },
  { key: "combostreak", label: "ComboStreak", icon: "🔥", min: 0 },
  { key: "papa_caliente", label: "Papa caliente", icon: "🥔", min: 0 },
];

const CASINO_MINIGAMES: MinigameConfig[] = [
  { key: "casino", label: "Casino", icon: "🎰", min: 0 },
];

const MINIGAMES: MinigameConfig[] = [
  ...GENERAL_MINIGAMES,
  ...CASINO_MINIGAMES,
];

const MINIGAME_LABEL: Record<string, string> = Object.fromEntries(
  MINIGAMES.map((m) => [m.key, m.label])
);

export function Lobby() {
  const {
    room,
    players,
    offlineIds,
    session,
    setRoom,
    setPlayers,
    setError,
    setPhase,
    setSession,
    error,
  } = useStore();

  const socket = getSocket();
  const [copied, setCopied] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [tematicas, setTematicas] = useState<string[]>([]);
  const [tematicasError, setTematicasError] = useState(false);

  useEffect(() => {
    if (!socket) return;
    let active = true;

    const loadTematicas = () => {
      socket.emit("get:tematicas", (res: any) => {
        if (!active) return;
        if (res?.error) {
          setTematicasError(true);
          return;
        }
        if (Array.isArray(res?.tematicas)) {
          setTematicas(
            res.tematicas.filter(
              (name: unknown): name is string =>
                typeof name === "string" && name.length > 0
            )
          );
          setTematicasError(false);
        }
      });
    };

    const onPlayerJoined = (data: any) => {
      useStore.getState().addPlayer(data.player);
    };

    const onPlayerLeft = (data: any) => {
      const st = useStore.getState();
      if (Array.isArray(data.players)) {
        st.setPlayers(data.players);
      } else {
        st.removePlayer(data.session_id);
      }
      // El servidor puede haber asignado un nuevo anfitrión al azar.
      if (st.room && data.host_id) {
        st.setRoom({ ...st.room, host_id: data.host_id });
      }
    };

    const onConfigUpdated = (data: any) => {
      const st = useStore.getState();
      if (st.room) st.setRoom({ ...st.room, config: data.config });
    };

    const onCountdown = (data: any) => {
      if (typeof data?.seconds === "number" && data.seconds > 0) {
        playSfx("cuenta");
      }
      setCountdown(data.seconds);
      useStore.getState().setPhase("countdown");
    };

    const onMinigameStart = (data: any) => {
      setCountdown(null);
      const st = useStore.getState();
      st.setCurrentMinigame(data.minigame);
      st.setCurrentRound(data.round);
      if (Array.isArray(data.turnOrder)) {
        st.setTurnOrder(data.turnOrder);
        st.setCurrentTurn(data.turnOrder[0] ?? null);
      }
      st.setPhase("minigame");
    };

    const onRoundStart = (data: any) => {
      const st = useStore.getState();
      st.setCurrentTurn(data.turn);
      st.setCurrentRound(data.round);
    };

    const onLeaderboard = (data: any) => {
      const st = useStore.getState();
      st.setLeaderboard(data.players ?? []);
      st.setPhase("leaderboard");
    };

    const onDisconnect = () => {
      setError("Se cortó la conexión con el servidor");
    };

    socket.on("room:playerJoined", onPlayerJoined);
    socket.on("room:playerLeft", onPlayerLeft);
    socket.on("room:configUpdated", onConfigUpdated);
    socket.on("countdown", onCountdown);
    socket.on("game:minigameStart", onMinigameStart);
    socket.on("game:roundStart", onRoundStart);
    socket.on("game:leaderboard", onLeaderboard);
    socket.on("disconnect", onDisconnect);
    socket.on("connect", loadTematicas);
    loadTematicas();

    return () => {
      active = false;
      socket.off("room:playerJoined", onPlayerJoined);
      socket.off("room:playerLeft", onPlayerLeft);
      socket.off("room:configUpdated", onConfigUpdated);
      socket.off("countdown", onCountdown);
      socket.off("game:minigameStart", onMinigameStart);
      socket.off("game:roundStart", onRoundStart);
      socket.off("game:leaderboard", onLeaderboard);
      socket.off("disconnect", onDisconnect);
      socket.off("connect", loadTematicas);
    };
  }, [socket, setError]);

  if (!room) return null;

  const isHost = !!session && session.id === room.host_id;
  const config = room.config || {};
  const repeticiones = config.repeticiones || {};
  const orden: string[] = config.orden || ["preguntas", "papa_caliente"];
  const missing = Math.max(0, 3 - players.length);

  const configuredTematicas: string[] | null = Array.isArray(config.tematicas)
    ? config.tematicas.filter(
        (name: unknown): name is string =>
          typeof name === "string" && name.length > 0
      )
    : null;
  const categoryNames =
    tematicas.length > 0 ? tematicas : configuredTematicas ?? [];
  const selectedTematicaSet = new Set(configuredTematicas ?? categoryNames);
  const selectedCategoryCount = categoryNames.filter((name) =>
    selectedTematicaSet.has(name)
  ).length;
  const categorySummary =
    tematicas.length === 0
      ? ""
      : selectedCategoryCount >= tematicas.length
        ? "Todas las categorías"
        : `${selectedCategoryCount} de ${tematicas.length} categorías`;

  const toggleTematica = (tematica: string) => {
    if (!isHost) return;
    const orderNames = tematicas.length > 0 ? tematicas : categoryNames;
    const selected = new Set(configuredTematicas ?? orderNames);
    if (selected.has(tematica)) {
      if (selected.size <= 1) return;
      selected.delete(tematica);
    } else {
      selected.add(tematica);
    }
    const next = orderNames.filter((name) => selected.has(name));
    if (next.length === 0) return;
    emitConfig({ ...config, tematicas: next });
  };

  const emitConfig = (nextConfig: any) => {
    // Optimista: actualizamos el store y avisamos al server
    setRoom({ ...room, config: nextConfig });
    socket.emit(
      "room:updateConfig",
      { code: room.code, config: nextConfig } as any,
      (res: any) => {
        if (res?.error) setError(res.error);
      }
    );
  };

  /**
   * Recalcula el orden: solo minijuegos activos (rep > 0). Conserva el orden
   * actual de los activados y agrega al final los que recién se activaron.
   * Ningún minijuego es obligatorio ni tiene posición fija.
   */
  const normalizeOrden = (
    nextReps: Record<string, number>,
    currentOrden: string[]
  ): string[] => {
    const enabled = currentOrden.filter((m) => (nextReps[m] ?? 0) > 0);
    for (const m of MINIGAMES) {
      if ((nextReps[m.key] ?? 0) > 0 && !enabled.includes(m.key)) {
        enabled.push(m.key);
      }
    }
    return enabled;
  };

  const modo: string = config.modo === "batallon" ? "batallon" : "clasico";

  const setModo = (next: "clasico" | "batallon") => {
    if (!isHost || next === modo) return;
    emitConfig({ ...config, modo: next });
  };

  const updateRep = (key: MinigameKey, delta: number) => {
    if (!isHost) return;
    const meta = MINIGAMES.find((m) => m.key === key)!;
    const current = Number(repeticiones[key] ?? meta.min);
    const next = Math.min(25, Math.max(meta.min, current + delta));
    if (next === current) return;
    const nextReps = { ...repeticiones, [key]: next };
    emitConfig({
      ...config,
      repeticiones: nextReps,
      orden: normalizeOrden(nextReps, orden),
    });
  };

  const moveGame = (key: string, dir: -1 | 1) => {
    if (!isHost) return;
    const idx = orden.indexOf(key);
    const target = idx + dir;
    if (idx === -1 || target < 0 || target >= orden.length) return;
    const nextOrden = [...orden];
    [nextOrden[idx], nextOrden[target]] = [
      nextOrden[target],
      nextOrden[idx],
    ];
    emitConfig({ ...config, orden: nextOrden });
  };

  const renderMinigameRow = (m: MinigameConfig) => {
    const value = Number(repeticiones[m.key] ?? m.min);
    const off = m.min === 0 && value === 0;
    return (
      <div className="config-row" key={m.key}>
        <span className="config-name">
          <span style={{ marginRight: 8 }}>{m.icon}</span>
          {m.label}
          {off && (
            <span className="badge badge-red" style={{ marginLeft: 8 }}>
              apagado
            </span>
          )}
        </span>
        {isHost ? (
          <div className="stepper">
            <button
              className="stepper-btn"
              onClick={() => updateRep(m.key, -1)}
              disabled={value <= m.min}
              aria-label={`Restar una repetición de ${m.label}`}
            >
              −
            </button>
            <span className="stepper-value">{value}</span>
            <button
              className="stepper-btn"
              onClick={() => updateRep(m.key, 1)}
              disabled={value >= 25}
              aria-label={`Sumar una repetición de ${m.label}`}
            >
              +
            </button>
          </div>
        ) : (
          <span className="config-value">{value}</span>
        )}
      </div>
    );
  };

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("No se pudo copiar el código");
    }
  };

  const handleStartGame = () => {
    if (!isHost) return;
    socket.emit("room:start", {} as any, (response: any) => {
      if (response?.error) setError(response.error);
    });
  };

  const handleLeaveRoom = () => {
    socket.emit("room:leave", {} as any, () => {
      const st = useStore.getState();
      if (st.session) {
        setSession({ ...st.session, room_id: null, connected: false });
      }
      setPhase("menu");
      setRoom(null);
      setPlayers([]);
      setCountdown(null);
    });
  };

  return (
    <div className="screen">
      <header className="topbar">
        <div className="topbar-right">
          <button
            className="btn btn-ghost btn-sm"
            onClick={handleLeaveRoom}
            aria-label="Salir de la sala"
          >
            <CloseIcon size={15} /> Salir
          </button>
        </div>

        <div className="lobby-code" style={{ marginRight: "auto", marginLeft: 8 }}>
          <span className="lobby-code-label">Sala</span>
          <span className="lobby-code-value">{room.code}</span>
          <button
            className="copy-btn"
            onClick={handleCopyCode}
            aria-label="Copiar código de sala"
            title="Copiar código"
          >
            {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
          </button>
        </div>

        <span className="chip">{players.length}/{room.max_players}</span>
        {room.is_private && <span className="badge badge-red">Privada</span>}
      </header>

      <main className="page page-wide">
        <section className="card anim-in" style={{ marginBottom: 16 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 14,
            }}
          >
            <h2 className="panel-title" style={{ margin: 0 }}>
              Jugadores
            </h2>
            <span className="small muted">
              {players.length >= 3
                ? "Listos para arrancar"
                : `Faltan ${missing} para el mínimo (3)`}
            </span>
          </div>

          <div className="players-grid">
            {players.map((p) => (
              <div
                key={p.session_id}
                className={`player-card${p.is_host ? " host" : ""}${
                  offlineIds.includes(p.session_id) ? " offline" : ""
                }`}
                style={
                  offlineIds.includes(p.session_id)
                    ? { opacity: 0.55 }
                    : undefined
                }
              >
                <img
                  src={avatarUrl(p.avatar_id)}
                  alt={p.nickname}
                  className="player-avatar"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
                  }}
                />
                <div style={{ minWidth: 0 }}>
                  <div className="player-name">
                    {p.nickname}
                    {p.session_id === session?.id ? " (vos)" : ""}
                    {offlineIds.includes(p.session_id) ? " · sin conexión" : ""}
                  </div>
                  {p.is_host && (
                    <div className="player-tag">
                      <CrownIcon size={11} /> Anfitrión
                    </div>
                  )}
                </div>
              </div>
            ))}

            {Array.from({ length: Math.min(missing, 3) }).map((_, i) => (
              <div key={`slot-${i}`} className="player-slot">
                <span className="dots">
                  <span />
                  <span />
                  <span />
                </span>
                Esperando…
              </div>
            ))}
          </div>
        </section>

        <section className="card anim-in delay-1">
          <h2 className="panel-title">Configuración de la partida</h2>

          <div className="config-row">
            <span className="config-name">
              <span style={{ marginRight: 8 }}>⚔️</span>
              Modo de juego
            </span>
            {isHost ? (
              <div className="category-chips" role="group" aria-label="Modo de juego">
                <button
                  type="button"
                  className={`category-chip${modo === "clasico" ? " selected" : ""}`}
                  aria-pressed={modo === "clasico"}
                  onClick={() => setModo("clasico")}
                >
                  Clásico
                </button>
                <button
                  type="button"
                  className={`category-chip${modo === "batallon" ? " selected" : ""}`}
                  aria-pressed={modo === "batallon"}
                  onClick={() => setModo("batallon")}
                >
                  Batallón ⚔️
                </button>
              </div>
            ) : (
              <span className="config-value">
                {modo === "batallon" ? "Batallón ⚔️" : "Clásico"}
              </span>
            )}
          </div>

          <p className="config-note" style={{ marginTop: -6 }}>
            {modo === "batallon"
              ? "Modo Batallón: ganás power-ups al cerrar cada minijuego y los usás en Preguntas, Papa caliente y ComboStreak (uno por pregunta)."
              : "Modo clásico: la partida de siempre, sin power-ups."}
          </p>

          <div className="config-section">
            <h3 className="config-section-title">Generales</h3>
            {GENERAL_MINIGAMES.map((m) => renderMinigameRow(m))}
          </div>

          <div className="config-section">
            <h3 className="config-section-title">Casino</h3>
            <div className="casino-lobby-card">
              {CASINO_MINIGAMES.map((m) => renderMinigameRow(m))}
              <p className="config-note casino-lobby-note">
                5 sub-juegos con WataCoins (100 iniciales): cada ronda se vota
                entre Ruleta de Puntos, 21 Preguntas, Dados del Destino, Contra
                el Reloj y Todo o Nada; el ganador se juega una ronda y todos
                participan una vez. Al final 5 WC = 1 pt.
              </p>
            </div>
          </div>

          <div className="config-row category-config-row">
            <div className="category-header">
              <span className="config-name">Categorías de preguntas</span>
              {categorySummary && (
                <span className="small muted">{categorySummary}</span>
              )}
            </div>

            {categoryNames.length === 0 ? (
              <span className="small muted">
                {isHost
                  ? tematicasError
                    ? "No se pudieron cargar las categorías."
                    : "Cargando categorías…"
                  : "Todas las categorías"}
              </span>
            ) : isHost ? (
              <div
                className="category-chips"
                role="group"
                aria-label="Categorías de preguntas"
              >
                {categoryNames.map((tematica) => {
                  const selected = selectedTematicaSet.has(tematica);
                  const isLastSelected =
                    selected && selectedCategoryCount <= 1;
                  return (
                    <button
                      key={tematica}
                      type="button"
                      className={`category-chip${selected ? " selected" : ""}`}
                      aria-pressed={selected}
                      onClick={() => toggleTematica(tematica)}
                      disabled={isLastSelected}
                      title={
                        isLastSelected
                          ? "Tiene que quedar al menos una categoría activa"
                          : undefined
                      }
                    >
                      {tematica}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="category-chips">
                {categoryNames
                  .filter((tematica) => selectedTematicaSet.has(tematica))
                  .map((tematica) => (
                    <span key={tematica} className="category-chip selected">
                      {tematica}
                    </span>
                  ))}
              </div>
            )}

            <p className="config-note category-note">
              {isHost
                ? "Elegí qué categorías del banco de preguntas se juegan. Tiene que quedar al menos una activa; aplica a Preguntas, Papa caliente, ComboStreak, Impostor, Casino y desempate (Respuestas locas no usa categorías)."
                : "El anfitrión elige qué categorías de preguntas se juegan."}
            </p>
          </div>

          <div className="config-row" style={{ alignItems: "flex-start" }}>
            <span className="config-name">Orden de minijuegos</span>
            <div className="orden-list">
              {orden.map((m, i) => {
                const movableCount = orden.length;
                return (
                  <div className="orden-item" key={m}>
                    <span className="orden-num">{i + 1}</span>
                    <span className="chip">{MINIGAME_LABEL[m] ?? m}</span>
                    {isHost && (
                      <span className="orden-moves">
                        <button
                          className="orden-move-btn"
                          onClick={() => moveGame(m, -1)}
                          disabled={i === 0}
                          aria-label={`Subir ${MINIGAME_LABEL[m] ?? m}`}
                        >
                          ↑
                        </button>
                        <button
                          className="orden-move-btn"
                          onClick={() => moveGame(m, 1)}
                          disabled={i === movableCount - 1}
                          aria-label={`Bajar ${MINIGAME_LABEL[m] ?? m}`}
                        >
                          ↓
                        </button>
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <p className="config-note">
            {isHost
              ? "Todos los minijuegos son opcionales (0 a 25 rondas). Subí las rondas para activarlos y usá las flechas para ordenarlos; no hay minijuegos obligatorios ni posiciones fijas."
              : "El anfitrión es quien configura los minijuegos y las rondas."}
          </p>

          <div style={{ marginTop: 18 }}>
            {isHost ? (
              <>
                <button
                  className="btn btn-primary btn-lg btn-block"
                  onClick={handleStartGame}
                  disabled={players.length < 3}
                >
                  {players.length >= 3
                    ? "Iniciar partida"
                    : `Faltan ${missing} jugador${missing === 1 ? "" : "es"}…`}
                </button>
              </>
            ) : (
              <div className="host-hint">
                <span className="dots">
                  <span />
                  <span />
                  <span />
                </span>
                Esperando que el anfitrión inicie la partida…
              </div>
            )}
          </div>
        </section>
      </main>

      {countdown !== null && (
        <div className="countdown-overlay">
          <div className="countdown-number" key={countdown}>
            {countdown > 0 ? countdown : "¡Ya!"}
          </div>
        </div>
      )}

      {error && (
        <div className="toast toast-danger" role="alert">
          <span>{error}</span>
          <button
            className="toast-close"
            onClick={() => setError(null)}
            aria-label="Cerrar aviso"
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
