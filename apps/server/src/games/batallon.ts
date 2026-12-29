import type {
  PowerUpInventory,
  PowerUpRarity,
  PowerUpType,
} from "@wataquiz/shared";

/* ------------------------------------------------------------------ */
/*  Catálogo de power-ups (código en inglés, UI en español)           */
/* ------------------------------------------------------------------ */

export const POWERUP_CATALOG: Record<
  PowerUpType,
  { rarity: PowerUpRarity; label: string }
> = {
  plusFive: { rarity: "comun", label: "+5 pts" },
  discard: { rarity: "comun", label: "Descartar una respuesta" },
  fiftyFifty: { rarity: "raro", label: "50/50" },
  shield: { rarity: "raro", label: "Escudo" },
  sword: { rarity: "epico", label: "Espada" },
  revealAnswer: { rarity: "maximo", label: "Decir la respuesta" },
};

export const POWERUP_TYPES = Object.keys(POWERUP_CATALOG) as PowerUpType[];

/** Cada uso de un power-up cuesta 2 unidades del inventario. */
export const POWERUP_COST = 2;

const BY_RARITY: Record<PowerUpRarity, PowerUpType[]> = {
  comun: ["plusFive", "discard"],
  raro: ["fiftyFifty", "shield"],
  epico: ["sword"],
  maximo: ["revealAnswer"],
};

/** Inventario vacío (todas las cantidades en 0). */
export function emptyPowerUpInventory(): PowerUpInventory {
  return {
    plusFive: 0,
    discard: 0,
    fiftyFifty: 0,
    shield: 0,
    sword: 0,
    revealAnswer: 0,
  };
}

/** Normaliza un inventario parcial/persistido a uno completo. */
export function normalizePowerUpInventory(
  raw: unknown
): PowerUpInventory {
  const inv = emptyPowerUpInventory();
  if (!raw || typeof raw !== "object") return inv;
  const obj = raw as Record<string, unknown>;
  for (const type of POWERUP_TYPES) {
    const value = Number(obj[type]);
    if (Number.isFinite(value) && value > 0) inv[type] = Math.floor(value);
  }
  return inv;
}

export function pickPowerUpByRarity(
  rarity: PowerUpRarity,
  rng: () => number = Math.random
): PowerUpType {
  const pool = BY_RARITY[rarity];
  return pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
}

/** 1° puesto: siempre recibe uno (comun 50 %, raro 30 %, epico 15 %, maximo 5 %). */
export function rollPowerUpForFirst(
  rng: () => number = Math.random
): PowerUpType {
  const roll = rng() * 100;
  if (roll < 50) return pickPowerUpByRarity("comun", rng);
  if (roll < 80) return pickPowerUpByRarity("raro", rng);
  if (roll < 95) return pickPowerUpByRarity("epico", rng);
  return pickPowerUpByRarity("maximo", rng);
}

/** 2° puesto: comun 35 %, raro 25 %, epico 8 %, maximo 2 %, nada 30 %. */
export function rollPowerUpForSecond(
  rng: () => number = Math.random
): PowerUpType | null {
  const roll = rng() * 100;
  if (roll < 35) return pickPowerUpByRarity("comun", rng);
  if (roll < 60) return pickPowerUpByRarity("raro", rng);
  if (roll < 68) return pickPowerUpByRarity("epico", rng);
  if (roll < 70) return pickPowerUpByRarity("maximo", rng);
  return null;
}

/** Espada: quita entre 5 y 10 puntos. */
export function swordDamage(rng: () => number = Math.random): number {
  return 5 + Math.floor(rng() * 6);
}

/** Víctima de la espada: otro jugador al azar (nunca el que la usa). */
export function pickSwordTarget(
  userId: string,
  others: readonly string[],
  rng: () => number = Math.random
): string | null {
  const candidates = others.filter((id) => id !== userId);
  if (candidates.length === 0) return null;
  return candidates[Math.min(candidates.length - 1, Math.floor(rng() * candidates.length))];
}

/**
 * Elimina `removeWrong` opciones incorrectas al azar, conservando siempre
 * la correcta. Devuelve las opciones que quedan para ese cliente.
 */
export function filterQuestionOptions(
  opciones: readonly string[],
  correcta: string,
  removeWrong: number,
  rng: () => number = Math.random
): string[] {
  const wrong = opciones.filter((op) => op !== correcta);
  const toRemove = Math.max(0, Math.min(removeWrong, wrong.length));
  const shuffledWrong = [...wrong];
  for (let i = shuffledWrong.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffledWrong[i], shuffledWrong[j]] = [shuffledWrong[j], shuffledWrong[i]];
  }
  const removed = new Set(shuffledWrong.slice(0, toRemove));
  return opciones.filter((op) => op === correcta || !removed.has(op));
}
