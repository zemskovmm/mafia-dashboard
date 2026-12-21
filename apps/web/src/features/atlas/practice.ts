import {
  beginRoleDraw,
  completeRoleDraw,
  createGame,
  createGameLogEntry,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
  tryApplyGameEvent,
  type CanonicalGameEventDraft,
  type GameState,
  type ReplayFrame,
} from "@mafia/game-domain";
import { readVoice, type Voice } from "./playback.js";

// Rehearsal identities never belong to a real club or session.
export const profiles = Array.from({ length: 10 }, (_, i) => ({
  id: `demo-${i + 1}`,
  seat: i + 1,
  nickname: `№ ${i + 1}`,
}));

export function embeddedVoices() {
  const voices: Voice[] = [];
  for (const el of document.querySelectorAll("script[data-voice]")) {
    try {
      voices.push(readVoice(el.textContent ?? ""));
    } catch {
      // A malformed optional pack cannot block manual play or a fresh import.
    }
  }
  return voices;
}

export function deal() {
  let setup = beginRoleDraw(
    createSetup(profiles.map(({ id, seat }) => ({ id, seat }))),
    createSeededRandom(23),
  );
  for (let seat = 1; seat <= 10; seat++) setup = drawRoleForSeat(setup, seat);
  return createGame(completeRoleDraw(setup));
}

export interface Practice {
  game: GameState;
  frames: readonly ReplayFrame[];
  previous?: Practice;
}

// The board may show provisional shots. Use only accepted facts for the ledger and speech.
export function acceptPractice(current: Practice, draft: CanonicalGameEventDraft): Practice {
  const parent = current.frames.at(-1);
  const before = parent?.after ?? current.game;
  const sequence = current.frames.length + 1;
  const { entry, after } = createGameLogEntry({
    gameId: "practice",
    id: `practice-${sequence}`,
    sequence,
    parentEventId: parent?.entry.id ?? null,
    createdAt: new Date().toISOString(),
    before,
    draft,
  });
  const displayed = current.game !== before ? tryApplyGameEvent(current.game, draft) : null;
  return {
    game: displayed?.ok ? displayed.game : after,
    frames: [...current.frames, { entry, before, after }],
    previous: current,
  };
}

export type Scenario = "startTable" | "ballot" | "deadlock" | "checks";

// Build each starting position with real commands. Opening a shortcut does not replay
// its history to the room, and Undo cannot step into the prepared example.
export function position(scenario: Scenario): Practice {
  let state: Practice = { game: deal(), frames: [] };
  if (scenario === "startTable") return state;
  const step = (draft: CanonicalGameEventDraft) => {
    state = acceptPractice(state, draft);
  };
  step({ type: "phase.changed", payload: { to: "sheriff-identification" } });
  step({ type: "phase.changed", payload: { to: "day" } });
  for (let seat = 1; seat <= 9; seat++) {
    if (scenario !== "checks" && seat <= 2)
      step({
        type: "nomination.selection-set",
        payload: { nominatorSeat: seat, candidateSeat: seat + 6, selected: true },
      });
    step({ type: "turn.completed", payload: { seat } });
  }
  if (scenario === "deadlock") {
    step({ type: "turn.completed", payload: { seat: 10 } });
    for (let voterSeat = 1; voterSeat <= 5; voterSeat++)
      step({ type: "vote.recorded", payload: { voterSeat, candidateSeat: 7 } });
    step({ type: "voting.candidate-selected", payload: { candidateSeat: 8 } });
  }
  return { game: state.game, frames: state.frames };
}
