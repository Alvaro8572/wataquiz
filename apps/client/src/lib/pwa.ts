import { useEffect, useState } from "react";

type InstallOutcome = "accepted" | "dismissed" | "unavailable";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export interface PwaInstallState {
  canPrompt: boolean;
  isStandalone: boolean;
  isIos: boolean;
  isInstalled: boolean;
}

function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ?? false;
  const iosStandalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return standalone || iosStandalone;
}

function isIosDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const touchMac =
    navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return /iPad|iPhone|iPod/.test(ua) || touchMac;
}

function readEnvironment(): PwaInstallState {
  return {
    canPrompt: false,
    isStandalone: isStandaloneMode(),
    isIos: isIosDevice(),
    isInstalled: false,
  };
}

let state: PwaInstallState = readEnvironment();
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let initialized = false;
const listeners = new Set<() => void>();

function updateState(patch: Partial<PwaInstallState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function subscribePwa(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePwaInstall(): PwaInstallState {
  const [snapshot, setSnapshot] = useState<PwaInstallState>(() => state);

  useEffect(() => {
    const sync = () => setSnapshot({ ...state });
    sync();
    return subscribePwa(sync);
  }, []);

  return snapshot;
}

export async function promptPwaInstall(): Promise<InstallOutcome> {
  const event = deferredPrompt;
  if (!event) return "unavailable";

  deferredPrompt = null;
  updateState({ canPrompt: false });

  try {
    await event.prompt();
    const choice = await event.userChoice;
    return choice.outcome;
  } catch {
    return "unavailable";
  }
}

export function initPwa(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  updateState({
    isStandalone: isStandaloneMode(),
    isIos: isIosDevice(),
  });

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    updateState({ canPrompt: true });
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    updateState({ canPrompt: false, isInstalled: true });
  });

  const mediaQuery = window.matchMedia?.("(display-mode: standalone)");
  mediaQuery?.addEventListener?.("change", () => {
    updateState({ isStandalone: isStandaloneMode() });
  });

  registerServiceWorker();
}

function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator) || !import.meta.env.PROD) return;

  const buildId =
    typeof __APP_BUILD_ID__ !== "undefined" && __APP_BUILD_ID__
      ? String(__APP_BUILD_ID__)
      : "dev";
  const swUrl = `/sw.js?v=${encodeURIComponent(buildId)}`;
  const scope = "/";

  const register = () => {
    navigator.serviceWorker.register(swUrl, { scope }).catch((error) => {
      console.warn("[pwa] Service worker registration failed", error);
    });
  };

  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
