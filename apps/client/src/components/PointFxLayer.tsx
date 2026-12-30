import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { POWERUP_META } from "./PowerUpBar";
import { playPowerUpSfx } from "../lib/sfx";

type FxKind = "gain" | "loss" | "attack" | "award" | "shield";

const RARITY_LABEL: Record<string, string> = {
  comun: "Común",
  raro: "Raro",
  epico: "Épico",
  maximo: "Máximo",
};

type Fx = {
  id: number;
  kind: FxKind;
  main: string;
  sub?: string;
};

/**
 * Animaciones flotantes de puntos y escudo:
 * - +pts verde al sumar (reveal con puntos propios).
 * - -pts rojo cuando la espada te quita puntos a vos.
 * - -pts ámbar con el nombre cuando tu espada se los quita a otro.
 * - 🛡️ grande cuando el escudo absorbe tu fallo y respondés de nuevo.
 */
export function PointFxLayer() {
  const [fxList, setFxList] = useState<Fx[]>([]);
  const [warnSec, setWarnSec] = useState(0);

  // Cuenta regresiva del aviso de entrega periódica de power-ups.
  useEffect(() => {
    if (warnSec <= 0) return;
    const id = window.setTimeout(() => setWarnSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [warnSec]);

  // Hitos visibles: solo a los 10 s y a los 5 s, con animación completa.
  const [milestone, setMilestone] = useState<{ sec: number; id: number } | null>(
    null
  );
  useEffect(() => {
    if (warnSec !== 10 && warnSec !== 5) return;
    setMilestone({ sec: warnSec, id: Date.now() });
    // Sin cleanup: el tick siguiente (1 s) no debe cortar la animación (1,8 s).
    window.setTimeout(() => setMilestone(null), 1800);
  }, [warnSec]);
  const idRef = useRef(1);
  const lastSwordAttackerRef = useRef<string | null>(null);
  const socket = getSocket();

  useEffect(() => {
    if (!socket) return;

    const push = (kind: FxKind, main: string, sub?: string, ms = 1500) => {
      const id = idRef.current++;
      setFxList((prev) => [...prev.slice(-3), { id, kind, main, sub }]);
      window.setTimeout(() => {
        setFxList((prev) => prev.filter((f) => f.id !== id));
      }, ms);
    };

    const myId = () => useStore.getState().session?.id;

    const nicknameOf = (sessionId: string | null | undefined) =>
      useStore
        .getState()
        .players.find((p) => p.session_id === sessionId)?.nickname;

    const onReveal = (data: any) => {
      const me = myId();
      if (!me || data?.answeredBy !== me) return;
      const points = Number(data?.points ?? 0);
      if (points > 0) {
        push("gain", `+${points}`, "pts");
      }
    };

    const onPowerUpUsed = (data: any) => {
      if (data?.powerUpType === "sword" && data?.session_id) {
        lastSwordAttackerRef.current = data.session_id;
      }
      // Te dicen la respuesta: sonido solo para quien lo usó.
      if (
        data?.powerUpType === "revealAnswer" &&
        data?.session_id &&
        data.session_id === myId()
      ) {
        playPowerUpSfx("revelar");
      }
    };

    const onPowerUpSword = (data: any) => {
      const me = myId();
      const removed = Number(data?.pointsRemoved ?? 0);
      if (!me || removed <= 0) return;
      if (data?.target_id === me) {
        push("loss", `-${removed} pts`, "⚔️ ¡Te atacaron!", 1900);
      } else if (lastSwordAttackerRef.current === me) {
        const targetName = nicknameOf(data?.target_id);
        push(
          "attack",
          `-${removed} pts`,
          targetName ? `⚔️ a ${targetName}` : "⚔️",
          1600
        );
      }
    };

    const onShieldRetry = () => {
      playPowerUpSfx("escudo");
      push("shield", "🛡️", "¡El escudo te salvó! Respondé de nuevo", 1900);
    };

    const onPowerUpAwarded = (data: any) => {
      const me = myId();
      if (!me || data?.session_id !== me) return;
      const meta = POWERUP_META.find((m) => m.type === data?.powerUpType);
      if (!meta) return;
      const rarity = RARITY_LABEL[String(data?.rarity ?? "")] ?? "";
      push(
        "award",
        `${meta.icon} +1`,
        rarity ? `${meta.label} · ${rarity}` : meta.label,
        2200
      );
    };

    const onGrantSoon = (data: any) => {
      const inSec = Number(data?.inSec ?? 0);
      if (inSec > 0) setWarnSec(Math.ceil(inSec));
    };

    socket.on("game:reveal", onReveal);
    socket.on("game:powerupUsed", onPowerUpUsed);
    socket.on("game:powerupSword", onPowerUpSword);
    socket.on("game:powerupShieldRetry", onShieldRetry);
    socket.on("game:powerupAwarded", onPowerUpAwarded);
    socket.on("game:powerupGrantSoon", onGrantSoon);
    return () => {
      socket.off("game:reveal", onReveal);
      socket.off("game:powerupUsed", onPowerUpUsed);
      socket.off("game:powerupSword", onPowerUpSword);
      socket.off("game:powerupShieldRetry", onShieldRetry);
      socket.off("game:powerupAwarded", onPowerUpAwarded);
      socket.off("game:powerupGrantSoon", onGrantSoon);
    };
  }, [socket]);

  if (fxList.length === 0 && !milestone) return null;

  return (
    <div className="point-fx-layer" aria-live="polite">
      {milestone && (
        <div key={milestone.id} className="grant-soon-text" role="status">
          ⚔️ Power-ups en {milestone.sec} segundos
        </div>
      )}
      {fxList.map((fx) =>
        fx.kind === "shield" ? (
          <div key={fx.id} className="shield-fx">
            <div className="shield-fx-icon">{fx.main}</div>
            {fx.sub && <div className="shield-fx-sub">{fx.sub}</div>}
          </div>
        ) : (
          <div key={fx.id} className={`point-fx ${fx.kind}`}>
            <span className="point-fx-main">{fx.main}</span>
            {fx.sub && <span className="point-fx-sub">{fx.sub}</span>}
          </div>
        )
      )}
    </div>
  );
}
