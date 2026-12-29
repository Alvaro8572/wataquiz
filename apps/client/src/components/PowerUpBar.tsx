import { useStore, type PowerUpType } from "../store";
import { getSocket } from "../lib/socket";

/** Cada uso cuesta 2 unidades del inventario (igual que en el servidor). */
export const POWERUP_COST = 2;

export const POWERUP_META: Array<{
  type: PowerUpType;
  label: string;
  icon: string;
}> = [
  { type: "plusFive", label: "+5 pts", icon: "⭐" },
  { type: "discard", label: "Descartar una respuesta", icon: "🗑️" },
  { type: "fiftyFifty", label: "50/50", icon: "⚖️" },
  { type: "shield", label: "Escudo", icon: "🛡️" },
  { type: "sword", label: "Espada", icon: "⚔️" },
  { type: "revealAnswer", label: "Decir la respuesta", icon: "💡" },
];

/**
 * Fila de círculos de power-up (modo Batallón). Solo se muestra/enabled
 * cuando corresponde usar uno en esta pregunta; el servidor valida todo
 * (inventario, uno por ronda, fase y turno) y emite el sync de inventario.
 */
export function PowerUpBar({
  enabled,
  onOptionsFiltered,
}: {
  enabled: boolean;
  onOptionsFiltered?: (opciones: string[]) => void;
}) {
  const powerUpInventory = useStore((s) => s.powerUpInventory);
  const usedPowerUpThisRound = useStore((s) => s.usedPowerUpThisRound);
  const setUsedPowerUpThisRound = useStore((s) => s.setUsedPowerUpThisRound);
  const setPowerUpInventory = useStore((s) => s.setPowerUpInventory);
  const setError = useStore((s) => s.setError);
  const socket = getSocket();

  const handleUse = (powerUpType: PowerUpType) => {
    if (!enabled || usedPowerUpThisRound) return;
    if ((powerUpInventory[powerUpType] ?? 0) < POWERUP_COST) return;
    socket.emit(
      "game:usePowerUp",
      { powerUpType } as any,
      (response: any) => {
        if (response?.error) {
          setError(response.error);
          return;
        }
        if (response?.ok) {
          setUsedPowerUpThisRound(true);
          setPowerUpInventory(
            {
              ...useStore.getState().powerUpInventory,
              [powerUpType]: Math.max(
                0,
                (useStore.getState().powerUpInventory[powerUpType] ?? 0) -
                  POWERUP_COST
              ),
            },
            true
          );
          const opciones = response?.effect?.opciones;
          if (
            (powerUpType === "discard" || powerUpType === "fiftyFifty") &&
            Array.isArray(opciones)
          ) {
            onOptionsFiltered?.(opciones);
          }
        }
      }
    );
  };

  return (
    <div className="powerup-row" aria-label="Tus power-ups">
      {POWERUP_META.map((meta) => {
        const count = powerUpInventory[meta.type] ?? 0;
        const disabled =
          !enabled || usedPowerUpThisRound || count < POWERUP_COST;
        return (
          <button
            key={meta.type}
            type="button"
            className={`powerup-circle${disabled ? " disabled" : ""}`}
            title={meta.label}
            aria-label={`${meta.label} (tenés ${count})`}
            disabled={disabled}
            onClick={() => handleUse(meta.type)}
          >
            <span className="powerup-icon" aria-hidden="true">
              {meta.icon}
            </span>
            <span className="powerup-badge">{count}</span>
          </button>
        );
      })}
    </div>
  );
}
