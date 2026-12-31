import React, { useEffect, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { AVATARS, avatarUrl, DEFAULT_AVATAR } from "../lib/avatars";
import {
  GearIcon,
  CloseIcon,
  ArrowLeftIcon,
  CheckIcon,
} from "../components/Icons";
import {
  markPwaInstalled,
  promptPwaInstall,
  usePwaInstall,
} from "../lib/pwa";

type View = "home" | "howto" | "play";

const DEFAULT_CONFIG = {
  repeticiones: {
    preguntas: 5,
    impostor: 0,
    respuestas_locas: 0,
    combostreak: 0,
    papa_caliente: 1,
    casino: 0,
  },
  modo: "clasico",
  orden: ["preguntas", "papa_caliente"],
};

const MINIGAMES = [
  {
    icon: "🤔",
    name: "Preguntas",
    tag: "Contrarreloj · por turnos",
    text: "La ruleta elige temática y subtemática; contestás una pregunta de 4 opciones. Son 5 ciclos y en cada ciclo cada jugador responde 1 pregunta. Si no respondés a tiempo, fallás.",
    score: "10 pts + bonus de velocidad (hasta +5)",
  },
  {
    icon: "🎭",
    name: "Impostor",
    tag: "Deducción · votación",
    text: "Uno es impostor y defiende una respuesta incorrecta. Los demás responden y votan quién creen que es. La respuesta correcta se revela al final.",
    score: "Tripulantes que aciertan: 10 c/u · Impostor no descubierto: 10 × tripulantes",
  },
  {
    icon: "😂",
    name: "Respuestas locas",
    tag: "Ingenio · 45 segundos",
    text: "Pregunta abierta tipo «¿Por qué no viniste ayer?». Escribís una respuesta corta y votás la mejor (no podés votar la tuya).",
    score: "+3 pts por cada voto recibido",
  },
  {
    icon: "🔥",
    name: "ComboStreak",
    tag: "Velocidad · multiplicador",
    text: "Categoría nueva en cada ronda y el reloj corre más rápido: 15, 12, 9, 6 y 4 segundos. Si se agota el tiempo, conservás lo que sumaste.",
    score: "10 × multiplicador (1x a 1.8x)",
  },
  {
    icon: "🥔",
    name: "Papa caliente",
    tag: "Explota · supervivencia",
    text: "Quien tiene la papa responde; si acierta se la pasa al siguiente y si falla explota y queda fuera de la ronda. El cronómetro general de la ronda dura 30 s y no se reinicia al pasar la papa.",
    score: "Último en pie: +20 pts",
  },
  {
    icon: "🎰",
    name: "Casino",
    tag: "WataCoins · 5 sub-juegos",
    text: "Cada jugador arranca con 100 WataCoins. En cada ronda todos votan cuál de los 5 sub-juegos se juega (Ruleta de Puntos, 21 Preguntas, Dados del Destino, Contra el Reloj o Todo o Nada), el ganador se juega una ronda completa y todos los jugadores participan una vez; si hay empate se elige al azar entre los más votados.",
    score: "Al final: 5 WC = 1 pt (se trunca la coma)",
  },
];

const POWERUPS = [
  {
    icon: "⭐",
    name: "+5 pts",
    tag: "Común",
    text: "Si respondés bien esa pregunta, sumás 5 puntos extra.",
  },
  {
    icon: "🗑️",
    name: "Descartar una respuesta",
    tag: "Común",
    text: "Elimina una opción incorrecta: quedan 3.",
  },
  {
    icon: "⚖️",
    name: "50/50",
    tag: "Raro",
    text: "Elimina dos opciones incorrectas: quedan 2 (la correcta y una incorrecta).",
  },
  {
    icon: "🛡️",
    name: "Escudo",
    tag: "Raro",
    text: "Si fallás, respondés de nuevo una vez en la misma pregunta. En Papa caliente no explota y en ComboStreak no corta la racha.",
  },
  {
    icon: "⚔️",
    name: "Espada",
    tag: "Épico",
    text: "Quita entre 5 y 10 puntos a un rival al azar (nunca a vos).",
  },
  {
    icon: "💡",
    name: "Decir la respuesta",
    tag: "Máximo",
    text: "Revela la respuesta correcta y sumás los puntos normales, como si hubieras acertado.",
  },
];

type Volumes = { master: number; music: number; sfx: number };

function loadVolumes(): Volumes {
  try {
    const raw = localStorage.getItem("wq-volumes");
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        master: Number(parsed.master ?? 80),
        music: Number(parsed.music ?? 60),
        sfx: Number(parsed.sfx ?? 80),
      };
    }
  } catch {
    /* ignore */
  }
  return { master: 80, music: 60, sfx: 80 };
}

export function Menu() {
  const {
    setPhase,
    setError,
    error,
    session,
    setSession,
    setRoom,
    setPlayers,
  } = useStore();

  const socket = getSocket();

  const [view, setView] = useState<View>("home");
  const [nickname, setNickname] = useState(session?.nickname ?? "");
  const [avatar, setAvatar] = useState(session?.avatar_id ?? DEFAULT_AVATAR);
  const [code, setCode] = useState("");
  const [modo, setModo] = useState<"clasico" | "batallon">("clasico");
  const [createModeOpen, setCreateModeOpen] = useState(false);
  const [busy, setBusy] = useState<"create" | "join" | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exitOpen, setExitOpen] = useState(false);
  const [installHelpOpen, setInstallHelpOpen] = useState(false);
  const pwa = usePwaInstall();
  const [exited, setExited] = useState(false);
  const [volumes, setVolumes] = useState<Volumes>(loadVolumes);

  useEffect(() => {
    try {
      localStorage.setItem("wq-volumes", JSON.stringify(volumes));
    } catch {
      /* ignore */
    }
  }, [volumes]);

  /** Emite un evento con ack y corta por timeout: nunca deja la UI colgada. */
  const emitWithAck = (
    event: string,
    payload: any,
    onResponse: (res: any) => void
  ) => {
    let finished = false;
    const timer = window.setTimeout(() => {
      if (finished) return;
      finished = true;
      onResponse({
        error: "El servidor no respondió a tiempo. Revisá que esté corriendo en el puerto 4000.",
      });
    }, 6000);

    socket.emit(event as any, payload, (res: any) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      onResponse(res);
    });
  };

  const validateNickname = (n: string): string | null => {
    if (!n.trim()) return "Ingresá un nickname";
    if (n.length > 12) return "El nickname puede tener hasta 12 caracteres";
    if (/\s/.test(n)) return "El nickname no puede tener espacios";
    return null;
  };

  const handleCreate = (modeOverride?: "clasico" | "batallon") => {
    const nickError = validateNickname(nickname);
    if (nickError) {
      setError(nickError);
      return;
    }
    if (!socket.connected) socket.connect();
    setBusy("create");
    const chosenMode = modeOverride ?? modo;
    setModo(chosenMode);

    emitWithAck(
      "room:create",
      {
        nickname,
        avatar_id: avatar,
        is_private: false,
        config: { ...DEFAULT_CONFIG, modo: chosenMode },
      },
      (res: any) => {
        setBusy(null);
        setCreateModeOpen(false);
        if (!res || res.error) {
          setError(res?.error ?? "No se pudo crear la sala");
          return;
        }
        setSession({
          id: res.sessionId,
          nickname,
          avatar_id: avatar,
          room_id: res.room?.id ?? null,
          connected: true,
          score: 0,
        });
        if (res.room) setRoom(res.room);
        setPlayers(res.players ?? (res.player ? [res.player] : []));
        setPhase("lobby");
      }
    );
  };

  const handleJoin = () => {
    const cleanCode = code.trim().toUpperCase();
    if (cleanCode.length !== 6) {
      setError("El código de sala tiene 6 caracteres");
      return;
    }
    const nickError = validateNickname(nickname);
    if (nickError) {
      setError(nickError);
      return;
    }
    if (!socket.connected) socket.connect();
    setBusy("join");

    emitWithAck(
      "room:join",
      { code: cleanCode, nickname, avatar_id: avatar },
      (res: any) => {
        setBusy(null);
        if (!res || res.error) {
          setError(res?.error ?? "No se pudo unir a la sala");
          return;
        }
        setSession({
          id: res.sessionId,
          nickname,
          avatar_id: avatar,
          room_id: res.room?.id ?? null,
          connected: true,
          score: 0,
        });
        if (res.room) setRoom(res.room);
        setPlayers(res.players ?? []);
        setPhase("lobby");
      }
    );
  };

  const handleExit = () => {
    setExitOpen(false);
    try {
      window.close();
    } catch {
      /* algunos navegadores bloquean window.close() */
    }
    window.setTimeout(() => setExited(true), 180);
  };

  const handleInstall = async () => {
    if (pwa.canPrompt) {
      const outcome = await promptPwaInstall();
      if (outcome !== "unavailable") return;
    }
    setInstallHelpOpen(true);
  };

  if (exited) {
    return (
      <div className="screen">
        <main
          className="page"
          style={{
            justifyContent: "center",
            alignItems: "center",
            textAlign: "center",
            gap: 14,
          }}
        >
          <div className="waiting-emoji">👋</div>
          <h1 className="title-lg">¡Hasta la próxima!</h1>
          <p className="muted" style={{ margin: 0 }}>
            Podés cerrar la pestaña o volver al menú.
          </p>
          <button
            className="btn btn-primary btn-lg"
            onClick={() => setExited(false)}
            style={{ marginTop: 10 }}
          >
            Volver al menú
          </button>
        </main>
      </div>
    );
  }

  return (
    <div className="screen">
      <header className="topbar">
        <button
          className="brand"
          onClick={() => setView("home")}
          aria-label="Ir al inicio"
        >
          <span className="brand-mark">W</span>
          <span className="brand-text">WATAQUIZ</span>
        </button>

        <div className="topbar-right">
          {view !== "howto" && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setView("howto")}
            >
              Cómo jugar
            </button>
          )}
          <button
            className="icon-btn"
            onClick={() => setSettingsOpen(true)}
            aria-label="Configuraciones"
            title="Configuraciones"
          >
            <GearIcon />
          </button>
          <button
            className="icon-btn danger"
            onClick={() => setExitOpen(true)}
            aria-label="Salir del juego"
            title="Salir"
          >
            <CloseIcon />
          </button>
        </div>
      </header>

      <main className={`page${view === "howto" ? " page-wide" : ""}`}>
        {view === "home" && (
          <>
            <section className="hero">
              <span className="eyebrow">Temporada 01 · show de preguntas</span>
              <h1 className="title-xl hero-title serif gradient-text">Wataquiz</h1>
              <p className="hero-sub">
                Minijuegos de preguntas, rápido y picante. Creá una sala,
                compartí el código y que empiece la joda.
              </p>
              <div className="hero-meta">
                <span>3 a 10 jugadores</span>
                <span>Sin registro</span>
                <span>5 minijuegos</span>
              </div>
            </section>

            <div className="menu-actions">
              <button
                className="btn btn-primary btn-lg btn-glow btn-block anim-in delay-1"
                onClick={() => setView("play")}
              >
                JUGAR
              </button>
              <button
                className="btn btn-ghost btn-lg btn-block anim-in delay-2"
                onClick={() => setView("howto")}
              >
                CÓMO JUGAR
              </button>
              {pwa.isMobile && !pwa.isStandalone && !pwa.isInstalled && (
                <button
                  className="btn btn-ghost btn-block anim-in delay-2"
                  style={{ marginTop: 12 }}
                  onClick={handleInstall}
                >
                  📲 Instalar WATAQUIZ en tu teléfono
                </button>
              )}
            </div>

            <div className="card anim-in delay-3" style={{ marginTop: 22 }}>
              <h2 className="panel-title">Minijuegos</h2>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <span className="chip">🤔 Preguntas</span>
                <span className="chip">🥔 Papa caliente</span>
                <span className="chip">🎭 Impostor</span>
                <span className="chip">🔥 ComboStreak</span>
                <span className="chip">😂 Respuestas locas</span>
              </div>
            </div>
          </>
        )}

        {view === "howto" && (
          <>
            <button className="link-btn" onClick={() => setView("home")}>
              <ArrowLeftIcon /> Volver
            </button>

            <span className="eyebrow" style={{ marginTop: 22 }}>
              Guía de la casa
            </span>
            <h1 className="title-lg serif" style={{ fontSize: "2.7rem" }}>
              Cómo jugar
            </h1>
            <p className="how-intro">
              Cuatro pasos para entrar a la partida y cinco piezas para
              ganarla. Sin cuenta, sin instalar nada: se juega en el navegador.
            </p>

            <div className="how-section-label">
              <h2>Los pasos</h2>
              <span>Del menú a la partida</span>
            </div>

            <div className="steps">
              <div className="step-card">
                <span className="step-num">1</span>
                <h3>Creá o uníte a una sala</h3>
                <p>
                  Código de 6 caracteres. De 3 a 10 jugadores por partida. El
                  anfitrión elige el modo (Clásico o Batallón) y cuántas
                  rondas se juegan de cada minijuego.
                </p>
              </div>
              <div className="step-card">
                <span className="step-num">2</span>
                <h3>Elegí tu nickname y foto</h3>
                <p>
                  Sin espacios, máximo 12 caracteres. Hay 8 fotos graciosas
                  para elegir. Si el nickname ya está en la sala, te lo avisamos.
                </p>
              </div>
              <div className="step-card">
                <span className="step-num">3</span>
                <h3>Jugá los minijuegos</h3>
                <p>
                  El anfitrión arranca la partida y cuenta 3, 2, 1. Cada
                  minijuego se juega por rondas y al terminar se muestra el
                  leaderboard acumulado.
                </p>
              </div>
              <div className="step-card">
                <span className="step-num">4</span>
                <h3>Acumulá puntos y ganá</h3>
                <p>
                  Los puntos se suman entre minijuegos. Si hay empate al final,
                  se define en muerte súbita: preguntas contrarreloj y el
                  primero que falla pierde.
                </p>
              </div>
            </div>

            <div className="how-section-label">
              <h2>Las piezas</h2>
              <span>5 minijuegos</span>
            </div>

            <div className="pieces-grid">
              {MINIGAMES.map((g) => (
                <article className="how-piece" key={g.name}>
                  <div className="how-piece-head">
                    <div className="how-piece-icon">{g.icon}</div>
                    <div>
                      <h3>{g.name}</h3>
                      <div className="how-piece-tag">{g.tag}</div>
                    </div>
                  </div>
                  <p>{g.text}</p>
                  <div className="how-piece-score">
                    Puntos: <strong>{g.score}</strong>
                  </div>
                </article>
              ))}
            </div>

            <div className="how-section-label">
              <h2>Modo Batallón ⚔️</h2>
              <span>Power-ups</span>
            </div>

            <div className="how-piece" style={{ cursor: "default", marginBottom: 14 }}>
              <div className="how-piece-head">
                <div className="how-piece-icon">⚔️</div>
                <div>
                  <h3>El modo Batallón</h3>
                  <div className="how-piece-tag">Se elige al crear la partida</div>
                </div>
              </div>
              <p>
                Es la misma partida clásica, con una capa extra: al terminar
                cada minijuego, el <strong>1° puesto recibe siempre un
                power-up</strong> (común 50 %, raro 30 %, épico 15 %, máximo
                5 %) y el <strong>2° puesto</strong> recibe uno con suerte
                (común 35 %, raro 25 %, épico 8 %, máximo 2 % o nada 30 %).
                El 3° y siguientes no reciben nada. Además,{" "}
                <strong>cada 90 segundos todos los jugadores reciben uno al
                azar</strong> (con un aviso de 10 segundos antes).
              </p>
              <p>
                Los power-ups se <strong>acumulan en tu inventario</strong>{" "}
                durante toda la partida (no pasan a la siguiente) y se usan
                desde los círculos que aparecen <strong>abajo de las
                opciones</strong>, en Preguntas, Papa caliente y ComboStreak.
                Podés usar <strong>uno solo por pregunta</strong>: al usarlo
                se descuenta 1 de tu inventario y el resto se pone gris
                hasta la siguiente. Impostor y
                Respuestas locas se juegan normal, sin power-ups.
              </p>
            </div>

            <div className="pieces-grid">
              {POWERUPS.map((p) => (
                <article className="how-piece" key={p.name}>
                  <div className="how-piece-head">
                    <div className="how-piece-icon">{p.icon}</div>
                    <div>
                      <h3>{p.name}</h3>
                      <div className="how-piece-tag">{p.tag}</div>
                    </div>
                  </div>
                  <p>{p.text}</p>
                </article>
              ))}
            </div>

            <div className="how-section-label">
              <h2>En caso de empate</h2>
              <span>Muerte súbita</span>
            </div>

            <div className="how-piece" style={{ cursor: "default" }}>
              <div className="how-piece-head">
                <div className="how-piece-icon">⚡</div>
                <div>
                  <h3>Muerte súbita</h3>
                  <div className="how-piece-tag">Solo desempate · 0 puntos</div>
                </div>
              </div>
              <p>
                Si dos o más jugadores terminan empatados en el primer puesto,
                juegan preguntas contrarreloj con tiempo que va bajando. El
                primero que falla queda eliminado; se repite hasta que quede
                uno solo. No reparte puntos: define al ganador.
              </p>
            </div>

            <hr className="hairline" />

            <div className="plate">
              <span>🎨</span>
              <span>
                Si el anfitrión configura más de una ronda de cualquier
                minijuego, las reglas de esa pieza se repiten al terminar.
              </span>
            </div>
          </>
        )}

        {view === "play" && (
          <>
            <button className="link-btn" onClick={() => setView("home")}>
              <ArrowLeftIcon /> Volver
            </button>
            <span className="eyebrow" style={{ marginTop: 22 }}>
              Tu butaca
            </span>
            <h1 className="title-lg serif" style={{ fontSize: "2.4rem" }}>
              Armá tu perfil
            </h1>
            <p className="muted" style={{ margin: "0 0 18px" }}>
              Elegí un nickname y una foto. Sin registro, sin vueltas.
            </p>

            <div className="card" style={{ display: "grid", gap: 18 }}>
              <div className="field">
                <label className="label" htmlFor="nickname">
                  Nickname
                </label>
                <input
                  id="nickname"
                  className="input"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="Ej: wachin22"
                  maxLength={12}
                  autoComplete="off"
                  autoFocus
                />
                <span className="small muted">
                  {nickname.length}/12 · sin espacios
                </span>
              </div>

              <div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 8,
                  }}
                >
                  <span className="label">Foto de perfil</span>
                  <span className="small muted">
                    {AVATARS.find((a) => a.id === avatar)?.name}
                  </span>
                </div>
                <div className="avatar-grid">
                  {AVATARS.map((a) => {
                    const selected = avatar === a.id;
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={`avatar-option${selected ? " selected" : ""}`}
                        onClick={() => setAvatar(a.id)}
                        aria-pressed={selected}
                        title={a.name}
                      >
                        {selected && (
                          <span className="avatar-check">
                            <CheckIcon size={11} />
                          </span>
                        )}
                        <img
                          src={avatarUrl(a.id)}
                          alt={a.name}
                          className="avatar-photo"
                          draggable={false}
                        />
                        <span className="avatar-name">{a.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="play-option-grid">
              <button
                className="play-option card-hover"
                onClick={() => {
                  const nickError = validateNickname(nickname);
                  if (nickError) {
                    setError(nickError);
                    return;
                  }
                  if (!socket.connected) socket.connect();
                  setCreateModeOpen(true);
                }}
                disabled={busy !== null}
              >
                <span className="play-option-icon">🎮</span>
                <div>
                  <h3>Crear sala</h3>
                  <p>
                    {busy === "create"
                      ? "Creando sala…"
                      : "Sos el anfitrión. Elegís los minijuegos y las rondas."}
                  </p>
                </div>
              </button>
            </div>

            <div className="card" style={{ marginTop: 14 }}>
              <h2 className="panel-title">…o uníte con un código</h2>
              <div className="field">
                <label className="label" htmlFor="code">
                  Código de sala
                </label>
                <input
                  id="code"
                  className="input input-code"
                  value={code}
                  onChange={(e) =>
                    setCode(
                      e.target.value
                        .toUpperCase()
                        .replace(/[^A-Z0-9]/g, "")
                        .slice(0, 6)
                    )
                  }
                  placeholder="ABC123"
                  maxLength={6}
                  autoComplete="off"
                />
              </div>
              <button
                className="btn btn-ghost btn-block"
                style={{ marginTop: 12 }}
                onClick={handleJoin}
                disabled={busy !== null || code.length !== 6}
              >
                {busy === "join" ? "Uniéndose…" : "Unirse a la sala"}
              </button>
            </div>
          </>
        )}
      </main>

      {/* ---------- Modal: modo al crear la partida ---------- */}
      {createModeOpen && (
        <div
          className="modal-overlay"
          onClick={() => setCreateModeOpen(false)}
          role="presentation"
        >
          <div
            className="modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Crear partida"
          >
            <div className="modal-head">
              <h2 className="modal-title">Crear partida</h2>
              <button
                className="icon-btn"
                onClick={() => setCreateModeOpen(false)}
                aria-label="Cerrar"
              >
                <CloseIcon size={18} />
              </button>
            </div>
            <p className="config-note" style={{ marginTop: 0 }}>
              ¿En qué modo jugamos? Podés cambiarlo después en el lobby.
            </p>
            <div style={{ display: "grid", gap: 10 }}>
              <button
                type="button"
                className="btn btn-ghost btn-block mode-choice"
                disabled={busy !== null}
                onClick={() => handleCreate("clasico")}
              >
                <span className="mode-choice-title">🎮 Clásico</span>
                <span className="mode-choice-desc">
                  La partida de siempre, sin power-ups.
                </span>
              </button>
              <button
                type="button"
                className="btn btn-primary btn-block mode-choice"
                disabled={busy !== null}
                onClick={() => handleCreate("batallon")}
              >
                <span className="mode-choice-title">⚔️ Batallón</span>
                <span className="mode-choice-desc">
                  Con power-ups en Preguntas, Papa y Combo.
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------- Modal de configuraciones ---------- */}
      {settingsOpen && (
        <div
          className="modal-overlay"
          onClick={() => setSettingsOpen(false)}
          role="presentation"
        >
          <div
            className="modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Configuraciones"
          >
            <div className="modal-head">
              <h2 className="modal-title">Configuraciones</h2>
              <button
                className="icon-btn"
                onClick={() => setSettingsOpen(false)}
                aria-label="Cerrar configuraciones"
              >
                <CloseIcon size={18} />
              </button>
            </div>

            {(
              [
                ["master", "Volumen general"],
                ["music", "Música"],
                ["sfx", "Efectos de sonido"],
              ] as const
            ).map(([key, label]) => (
              <div className="volume-row" key={key}>
                <div className="volume-head">
                  <span>{label}</span>
                  <span className="volume-value">{volumes[key]}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  className="slider"
                  value={volumes[key]}
                  onChange={(e) =>
                    setVolumes({ ...volumes, [key]: Number(e.target.value) })
                  }
                  style={
                    { "--fill": `${volumes[key]}%` } as React.CSSProperties
                  }
                  aria-label={label}
                />
              </div>
            ))}

            <a
              className="chaos-btn"
              href="https://alvaro8572.github.io/chaos-button/"
              target="_blank"
              rel="noopener noreferrer"
            >
              ⚡ CHAOS BUTTON
            </a>
            <p
              className="small muted"
              style={{ textAlign: "center", margin: "10px 0 0" }}
            >
              Abrí el caos en una pestaña nueva.
            </p>
          </div>
        </div>
      )}

      {/* ---------- Modal de instalación PWA ---------- */}
      {installHelpOpen && (
        <div
          className="modal-overlay"
          onClick={() => setInstallHelpOpen(false)}
          role="presentation"
        >
          <div
            className="modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Instalar WATAQUIZ"
          >
            <div className="modal-head">
              <h2 className="modal-title">Instalar WATAQUIZ</h2>
              <button
                className="icon-btn"
                onClick={() => setInstallHelpOpen(false)}
                aria-label="Cerrar instalación"
              >
                <CloseIcon size={18} />
              </button>
            </div>

            {pwa.isIos ? (
              <>
                <p className="muted" style={{ marginTop: 0 }}>
                  En iPhone o iPad, desde Safari:
                </p>
                <ol
                  style={{
                    margin: "10px 0 0",
                    paddingLeft: 20,
                    display: "grid",
                    gap: 8,
                    lineHeight: 1.45,
                  }}
                >
                  <li>
                    Tocá <strong>Compartir</strong> (el cuadro con la flecha
                    hacia arriba).
                  </li>
                  <li>
                    Elegí <strong>Agregar a pantalla de inicio</strong>.
                  </li>
                  <li>
                    Tocá <strong>Agregar</strong> para confirmar.
                  </li>
                </ol>
              </>
            ) : (
              <>
                <p className="muted" style={{ marginTop: 0 }}>
                  En Android, desde Chrome:
                </p>
                <ol
                  style={{
                    margin: "10px 0 0",
                    paddingLeft: 20,
                    display: "grid",
                    gap: 8,
                    lineHeight: 1.45,
                  }}
                >
                  <li>
                    Abrí el menú <strong>⋮</strong> del navegador.
                  </li>
                  <li>
                    Elegí <strong>Instalar app</strong> o{" "}
                    <strong>Agregar a pantalla de inicio</strong>.
                  </li>
                  <li>Confirmá para abrir WATAQUIZ como app.</li>
                </ol>
                <p
                  className="small muted"
                  style={{ marginBottom: 0 }}
                >
                  Si ya la instalaste, buscá el ícono de WATAQUIZ en tu
                  launcher.
                </p>
              </>
            )}

            <button
              className="btn btn-ghost btn-block"
              style={{ marginTop: 16 }}
              onClick={() => {
                markPwaInstalled();
                setInstallHelpOpen(false);
              }}
            >
              Ya la instalé, no mostrar más
            </button>
          </div>
        </div>
      )}

      {/* ---------- Modal de salida ---------- */}
      {exitOpen && (
        <div
          className="modal-overlay"
          onClick={() => setExitOpen(false)}
          role="presentation"
        >
          <div
            className="modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="Salir de WATAQUIZ"
          >
            <div className="modal-head">
              <h2 className="modal-title">¿Salir de WATAQUIZ?</h2>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              Si estás en una partida, vas a perder tu lugar.
            </p>
            <div style={{ display: "flex", gap: 10, marginTop: 18 }}>
              <button
                className="btn btn-ghost"
                style={{ flex: 1 }}
                onClick={() => setExitOpen(false)}
              >
                Cancelar
              </button>
              <button
                className="btn btn-danger"
                style={{ flex: 1 }}
                onClick={handleExit}
              >
                Salir
              </button>
            </div>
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
