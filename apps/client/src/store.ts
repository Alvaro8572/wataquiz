import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export type UserSession = {
  id: string;
  nickname: string;
  avatar_id: string;
  room_id: string | null;
  connected: boolean;
  score: number;
};

export type RoomPlayer = {
  room_id: string;
  session_id: string;
  nickname: string;
  avatar_id: string;
  is_host: boolean;
  joined_at: string;
};

export type Room = {
  id: string;
  code: string;
  host_id: string;
  is_private: boolean;
  max_players: number;
  config: any;
  status: string;
  created_at: string;
};

/* Power-ups (modo Batallón) */

export type PowerUpType =
  | "plusFive"
  | "discard"
  | "fiftyFifty"
  | "shield"
  | "sword"
  | "revealAnswer";

export type PowerUpInventory = Record<PowerUpType, number>;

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

export type GamePhase =
  | "menu"
  | "creating"
  | "joining"
  | "lobby"
  | "countdown"
  | "minigame"
  | "round"
  | "voting"
  | "reveal"
  | "leaderboard"
  | "tiebreak"
  | "ended";

interface AppState {
  // Sesión
  session: UserSession | null;
  setSession: (session: UserSession) => void;
  clearSession: () => void;

  // Sala
  room: Room | null;
  players: RoomPlayer[];
  offlineIds: string[];
  setRoom: (room: Room | null) => void;
  setPlayers: (players: RoomPlayer[]) => void;
  setOfflineIds: (ids: string[]) => void;
  markPlayerOffline: (sessionId: string) => void;
  markPlayerOnline: (sessionId: string) => void;
  addPlayer: (player: RoomPlayer) => void;
  removePlayer: (sessionId: string) => void;

  // Juego
  phase: GamePhase;
  setPhase: (phase: GamePhase) => void;
  currentMinigame: string | null;
  setCurrentMinigame: (minigame: string | null) => void;
  currentRound: number;
  setCurrentRound: (round: number) => void;
  turnOrder: string[];
  setTurnOrder: (order: string[]) => void;
  currentTurn: string | null;
  setCurrentTurn: (turn: string | null) => void;

  // Power-ups (Batallón): inventario propio y uso en la ronda actual.
  powerUpInventory: PowerUpInventory;
  usedPowerUpThisRound: boolean;
  setPowerUpInventory: (
    inventory: PowerUpInventory,
    usedThisRound?: boolean
  ) => void;
  setUsedPowerUpThisRound: (used: boolean) => void;
  resetPowerUps: () => void;

  // Leaderboard
  leaderboard: Array<{
    nickname: string;
    avatar_id: string;
    score: number;
    rank: number;
  }>;
  setLeaderboard: (lb: Array<{ nickname: string; avatar_id: string; score: number; rank: number }>) => void;

  // UI
  error: string | null;
  setError: (error: string | null) => void;
  serverRestarting: boolean;
  serverRestartMessage: string | null;
  setServerRestarting: (restarting: boolean, message?: string | null) => void;
  versionMismatch: {
    message: string;
    server_build: string;
    client_build: string | null;
  } | null;
  setVersionMismatch: (
    mismatch: {
      message: string;
      server_build: string;
      client_build: string | null;
    } | null
  ) => void;

  // Conexión con el servidor (cartel "conectando" al reconectar, p. ej. al
  // despertar por inactividad). No se persiste: es efímero.
  connectionStatus: "connected" | "reconnecting";
  setConnectionStatus: (status: "connected" | "reconnecting") => void;
}

export const useStore = create<AppState>()(
  persist(
    (set) => ({
      // Sesión
      session: null,
      setSession: (session) => set({ session }),
      clearSession: () => set({ session: null }),

      // Sala
      room: null,
      players: [],
      offlineIds: [],
      setRoom: (room) => set({ room }),
      setPlayers: (players) => set({ players }),
      setOfflineIds: (ids) => set({ offlineIds: ids }),
      markPlayerOffline: (sessionId) =>
        set((state) =>
          state.offlineIds.includes(sessionId)
            ? state
            : { offlineIds: [...state.offlineIds, sessionId] }
        ),
      markPlayerOnline: (sessionId) =>
        set((state) => ({
          offlineIds: state.offlineIds.filter((id) => id !== sessionId),
        })),
      addPlayer: (player) =>
        set((state) =>
          state.players.some((p) => p.session_id === player.session_id)
            ? state
            : { players: [...state.players, player] }
        ),
      removePlayer: (sessionId) =>
        set((state) => ({
          players: state.players.filter((p) => p.session_id !== sessionId),
          offlineIds: state.offlineIds.filter((id) => id !== sessionId),
        })),

      // Juego
      phase: "menu",
      setPhase: (phase) => set({ phase }),
      currentMinigame: null,
      setCurrentMinigame: (minigame) => set({ currentMinigame: minigame }),
      currentRound: 1,
      setCurrentRound: (round) => set({ currentRound: round }),
      turnOrder: [],
      setTurnOrder: (order) => set({ turnOrder: order }),
      currentTurn: null,
      setCurrentTurn: (turn) => set({ currentTurn: turn }),

      powerUpInventory: emptyPowerUpInventory(),
      usedPowerUpThisRound: false,
      setPowerUpInventory: (inventory, usedThisRound) =>
        set((state) => ({
          powerUpInventory: { ...emptyPowerUpInventory(), ...inventory },
          usedPowerUpThisRound:
            usedThisRound ?? state.usedPowerUpThisRound,
        })),
      setUsedPowerUpThisRound: (used) =>
        set({ usedPowerUpThisRound: used }),
      resetPowerUps: () =>
        set({
          powerUpInventory: emptyPowerUpInventory(),
          usedPowerUpThisRound: false,
        }),

      // Leaderboard
      leaderboard: [],
      setLeaderboard: (leaderboard) => set({ leaderboard }),

      // UI
      error: null,
      setError: (error) => set({ error }),
      serverRestarting: false,
      serverRestartMessage: null,
      setServerRestarting: (restarting, message = null) =>
        set({
          serverRestarting: restarting,
          serverRestartMessage: restarting ? message : null,
        }),
      versionMismatch: null,
      setVersionMismatch: (versionMismatch) => set({ versionMismatch }),

      connectionStatus: "connected",
      setConnectionStatus: (connectionStatus) => set({ connectionStatus }),
    }),
    {
      name: "wataquiz-session",
      // sessionStorage: cada pestaña/ventana mantiene su propia sesión y
      // nickname (en localStorage varias ventanas de prueba compartían todo).
      storage: createJSONStorage(() => sessionStorage),
      partialize: (state) => ({ session: state.session }),
    }
  )
);
