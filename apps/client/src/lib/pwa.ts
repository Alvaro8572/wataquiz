import { useEffect, useState } from "react";

type InstallOutcome = "accepted" | "dismissed" | "unavailable";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface RelatedApp {
  platform: string;
  id?: string;
  url?: string;
  version?: string;
}

type NavigatorWithRelatedApps = Navigator & {
  getInstalledRelatedApps?: () => Promise<RelatedApp[]>;
};

export interface PwaInstallState {
  canPrompt: boolean;
  isStandalone: boolean;
  isMobile: boolean;
  isIos: boolean;
  isInstalled: boolean;
}

const INSTALLED_STORAGE_KEY = "wq-pwa-installed";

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

function isMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const mobileUa =
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const touchMac =
    navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  const coarsePointer =
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(pointer: coarse)").matches);
  return mobileUa || touchMac || (coarsePointer && navigator.maxTouchPoints > 0);
}

function hasStoredInstalledFlag(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(INSTALLED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function persistInstalledFlag(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(INSTALLED_STORAGE_KEY, "1");
  } catch {
    /* almacenamiento bloqueado: seguimos solo con el estado en memoria */
  }
}

function readEnvironment(): PwaInstallState {
  const standalone = isStandaloneMode();
  return {
    canPrompt: false,
    isStandalone: standalone,
    isMobile: isMobileDevice(),
    isIos: isIosDevice(),
    isInstalled: standalone || hasStoredInstalledFlag(),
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

function markInstalled(): void {
  persistInstalledFlag();
  deferredPrompt = null;
  updateState({ canPrompt: false, isInstalled: true });
}

export function markPwaInstalled(): void {
  markInstalled();
}

async function detectInstalledRelatedApp(): Promise<void> {
  if (state.isInstalled || typeof navigator === "undefined") return;
  const getter = (navigator as NavigatorWithRelatedApps)
    .getInstalledRelatedApps;
  if (typeof getter !== "function") return;

  try {
    const apps = await getter.call(navigator);
    if (Array.isArray(apps) && apps.length > 0) {
      markInstalled();
    }
  } catch {
    /* el navegador puede rechazar la consulta: no es bloqueante */
  }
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
    if (choice.outcome === "accepted") {
      markInstalled();
    }
    return choice.outcome;
  } catch {
    return "unavailable";
  }
}

export function initPwa(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  const standalone = isStandaloneMode();
  if (standalone) persistInstalledFlag();

  updateState({
    isStandalone: standalone,
    isMobile: isMobileDevice(),
    isIos: isIosDevice(),
    isInstalled: standalone || hasStoredInstalledFlag(),
  });

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    updateState({ canPrompt: true });
  });

  window.addEventListener("appinstalled", () => {
    markInstalled();
  });

  window.addEventListener("storage", (event) => {
    if (event.key === INSTALLED_STORAGE_KEY) {
      updateState({ isInstalled: event.newValue === "1" });
    }
  });

  const mediaQuery = window.matchMedia?.("(display-mode: standalone)");
  mediaQuery?.addEventListener?.("change", () => {
    const isStandalone = isStandaloneMode();
    if (isStandalone) persistInstalledFlag();
    updateState({
      isStandalone,
      isInstalled: isStandalone ? true : state.isInstalled,
    });
  });

  document.addEventListener("visibilitychange", () => {
    if (
      document.visibilityState === "visible" &&
      state.isMobile &&
      !state.isInstalled
    ) {
      void detectInstalledRelatedApp();
    }
  });

  if (state.isMobile) {
    void detectInstalledRelatedApp();
  }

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
