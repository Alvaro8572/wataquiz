import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";

type FxKind = "gain" | "loss" | "attack" | "shield";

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
      push("shield", "🛡️", "¡El escudo te salvó! Respondé de nuevo", 1900);
    };

    socket.on("game:reveal", onReveal);
    socket.on("game:powerupUsed", onPowerUpUsed);
    socket.on("game:powerupSword", onPowerUpSword);
    socket.on("game:powerupShieldRetry", onShieldRetry);
    return () => {
      socket.off("game:reveal", onReveal);
      socket.off("game:powerupUsed", onPowerUpUsed);
      socket.off("game:powerupSword", onPowerUpSword);
      socket.off("game:powerupShieldRetry", onShieldRetry);
    };
  }, [socket]);

  if (fxList.length === 0) return null;

  return (
    <div className="point-fx-layer" aria-live="polite">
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
