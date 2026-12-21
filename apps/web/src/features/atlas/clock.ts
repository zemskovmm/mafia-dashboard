import {
  createContext,
  type ComponentType,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { GameState } from "@mafia/game-domain";
import type { Group } from "./calls.js";
import type { Voice } from "./playback.js";
import type { Peer } from "./link.js";

export interface VoiceSettings {
  voices: Map<string, Voice>;
  choice: string;
  flags: Set<Group>;
}
// Only local voice preferences cross the practice boundary. Never share a live
// game, its control ref, microphone consent or an enabled audio session.
export interface PracticeSession {
  settings: VoiceSettings;
  update: Dispatch<SetStateAction<VoiceSettings>>;
  onExit: () => void;
}

export interface AtlasHandle {
  transition(before: GameState | null, after: GameState): void;
  timer(event: "start" | "warning" | "expiry" | "pause" | "cancel"): void;
}
export interface AtlasBinding {
  peer?: Peer;
  /** Same synchronous, guarded action as the host's Next player button. */
  advance?: (seat: number) => void;
  /** Optional local voices in a standalone rehearsal, never server data. */
  initialVoices?: readonly Voice[];
  loadPractice?: () => Promise<ComponentType<PracticeSession>>;
  practice?: PracticeSession;
  owner: string;
  control: RefObject<AtlasHandle | null>;
  live: boolean;
  reset: number;
}
export const AtlasClock = createContext<AtlasBinding["control"] | undefined>(undefined);
