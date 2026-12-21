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
