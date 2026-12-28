import { useState } from "react";
import { useStore } from "../store";
import { getSocket } from "../lib/socket";
import { POWERUP_META } from "./PowerUpBar";

function isLocalhost(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1"
  );
}

/**
 * Panel debug de power-ups: SOLO visible en localhost. Cada botón otorga
 * ese power-up al jugador local vía game:debugGrantPowerUp (el servidor
 * también valida que la conexión sea loopback).
 */
export function DebugPowerUpPanel() {
  const [open, setOpen] = useState(false);
  const setError = useStore((s) => s.setError);
  const socket = getSocket();

  if (!isLocalhost()) return null;

  const grant = (powerUpType: string) => {
    socket.emit(
      "game:debugGrantPowerUp",
      { powerUpType } as any,
      (response: any) => {
        if (response?.error) setError(response.error);
      }
    );
  };

  if (!open) {
    return (
      <button
        type="button"
        className="debug-panel-toggle"
        onClick={() => setOpen(true)}
        title="Power-ups debug (solo localhost)"
      >
        🛠 Power-ups
      </button>
    );
  }

  return (
    <div className="debug-panel">
      <div className="debug-panel-head">
        <span>🛠 Power-ups (debug)</span>
        <button
          type="button"
          className="debug-panel-close"
          onClick={() => setOpen(false)}
          aria-label="Cerrar panel debug"
        >
          ✕
        </button>
      </div>
      <div className="debug-panel-grid">
        {POWERUP_META.map((meta) => (
          <button
            key={meta.type}
            type="button"
            className="debug-panel-btn"
            title={`Obtener: ${meta.label}`}
            onClick={() => grant(meta.type)}
          >
            {meta.icon} {meta.label}
          </button>
        ))}
      </div>
    </div>
  );
}
