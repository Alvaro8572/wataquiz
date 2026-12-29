import { useEffect, useRef } from "react";

export type SfxName =
  | "cuenta"
  | "acierto"
  | "error"
  | "explota"
  | "tiempo"
  | "ganador";

const SFX_NAMES: SfxName[] = [
  "cuenta",
  "acierto",
  "error",
  "explota",
  "tiempo",
  "ganador",
];

const SFX_BASE_PATH = "/audio/sfx";

type Volumes = { master: number; music: number; sfx: number };

const DEFAULT_VOLUMES: Volumes = { master: 80, music: 60, sfx: 80 };

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function loadVolumes(): Volumes {
  try {
    const raw = localStorage.getItem("wq-volumes");
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        master: clampPercent(Number(parsed.master ?? DEFAULT_VOLUMES.master)),
        music: clampPercent(Number(parsed.music ?? DEFAULT_VOLUMES.music)),
        sfx: clampPercent(Number(parsed.sfx ?? DEFAULT_VOLUMES.sfx)),
      };
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_VOLUMES;
}

const elements = new Map<SfxName, HTMLAudioElement>();
let initialized = false;

function getElement(name: SfxName): HTMLAudioElement | null {
  if (typeof Audio === "undefined") return null;
  let element = elements.get(name);
  if (!element) {
    element = new Audio(`${SFX_BASE_PATH}/${name}.mp3`);
    element.preload = "auto";
    elements.set(name, element);
  }
  return element;
}

function applyVolume(element: HTMLAudioElement): void {
  const volumes = loadVolumes();
  const gain = (volumes.master / 100) * (volumes.sfx / 100);
  element.volume = Math.max(0, Math.min(1, gain));
}

function unlockElement(element: HTMLAudioElement): void {
  try {
    const previousVolume = element.volume;
    element.volume = 0;
    const promise = element.play();
    if (promise && typeof promise.then === "function") {
      promise
        .then(() => {
          element.pause();
          element.currentTime = 0;
          element.volume = previousVolume;
        })
        .catch(() => {
          element.volume = previousVolume;
        });
    } else {
      element.pause();
      element.currentTime = 0;
      element.volume = previousVolume;
    }
  } catch {
    /* ignore */
  }
}

function removeUnlockListeners(): void {
  if (typeof window === "undefined") return;
  window.removeEventListener("pointerdown", handleFirstInteraction);
  window.removeEventListener("keydown", handleFirstInteraction);
  window.removeEventListener("touchstart", handleFirstInteraction);
}

function handleFirstInteraction(): void {
  for (const name of SFX_NAMES) {
    const element = getElement(name);
    if (element) unlockElement(element);
  }
  removeUnlockListeners();
}

/** Preloads the SFX and unlocks autoplay after the first user gesture. */
export function initSfx(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  for (const name of SFX_NAMES) getElement(name);
  window.addEventListener("pointerdown", handleFirstInteraction, {
    passive: true,
  });
  window.addEventListener("keydown", handleFirstInteraction);
  window.addEventListener("touchstart", handleFirstInteraction, {
    passive: true,
  });
}

export function playSfx(name: SfxName, delayMs = 0): void {
  if (typeof window === "undefined") return;
  const run = () => {
    const element = getElement(name);
    if (!element) return;
    applyVolume(element);
    if (element.volume <= 0) return;
    try {
      if (element.readyState > 0) element.currentTime = 0;
    } catch {
      /* ignore */
    }
    try {
      const promise = element.play();
      if (promise && typeof promise.catch === "function") {
        promise.catch(() => {});
      }
    } catch {
      /* ignore */
    }
  };
  if (delayMs > 0) {
    window.setTimeout(run, delayMs);
  } else {
    run();
  }
}

let synthCtx: AudioContext | null = null;

function getSynthCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;
    if (!synthCtx) synthCtx = new Ctor();
    if (synthCtx.state === "suspended") void synthCtx.resume();
    return synthCtx;
  } catch {
    return null;
  }
}

function tone(
  ctx: AudioContext,
  freq: number,
  startAt: number,
  duration: number,
  type: OscillatorType,
  peak: number
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(peak, startAt + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.05);
}

/**
 * Sonidos sintetizados (sin archivos) para animaciones de power-ups:
 * "escudo" = golpe metálico al absorber el fallo; "revelar" = arpegio
 * brillante cuando te dicen la respuesta.
 */
export function playPowerUpSfx(kind: "escudo" | "revelar"): void {
  const ctx = getSynthCtx();
  if (!ctx) return;
  const volumes = loadVolumes();
  const vol = (volumes.master / 100) * (volumes.sfx / 100);
  if (vol <= 0) return;
  const now = ctx.currentTime;
  if (kind === "escudo") {
    tone(ctx, 740, now, 0.16, "triangle", 0.35 * vol);
    tone(ctx, 1108, now + 0.07, 0.28, "triangle", 0.3 * vol);
    tone(ctx, 1480, now + 0.07, 0.2, "sine", 0.18 * vol);
  } else {
    tone(ctx, 659, now, 0.16, "sine", 0.32 * vol);
    tone(ctx, 880, now + 0.09, 0.16, "sine", 0.32 * vol);
    tone(ctx, 1318, now + 0.18, 0.34, "sine", 0.3 * vol);
  }
}

/** Soft tick during the last seconds of a visible countdown. */
export function useTiempoTick(
  timer: number,
  active: boolean,
  threshold = 5
): void {
  const previous = useRef(timer);
  useEffect(() => {
    const prior = previous.current;
    previous.current = timer;
    if (!active) return;
    if (timer > 0 && timer <= threshold && timer < prior) {
      playSfx("tiempo");
    }
  }, [timer, active, threshold]);
}
