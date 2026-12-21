import { describe, it, expect } from "vitest";
import {
  advanceSetupPhase,
  beginRoleDraw,
  completeCurrentTurn,
  completeRoleDraw,
  createGame,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
  nominate,
  startVoting,
  type GameState,
} from "@mafia/game-domain";
import { calls, speechKey } from "./calls.js";

export function opening() {
  const players = Array.from({ length: 10 }, (_, i) => ({ id: `player-${i + 1}`, seat: i + 1 }));
  let setup = beginRoleDraw(createSetup(players), createSeededRandom(13));
  for (let seat = 1; seat <= 10; seat++) setup = drawRoleForSeat(setup, seat);
  return createGame(completeRoleDraw(setup));
}
function day() {
  let g = opening();
  while (g.phase !== "day") g = advanceSetupPhase(g);
  return g;
}
const clips = (before: GameState | null, after: GameState) =>
  calls(before, after).flatMap((c) => c.keys);
describe("public Atlas calls", () => {
  it("announces the combined opening but never signals a skipped private window", () => {
    const g = opening();
    expect(clips(g, { ...g, phase: "sheriff-identification" })).toEqual(["sleep", "greeting"]);
    const shots: GameState = { ...day(), phase: "night-mafia-result" };
    for (const phase of ["night-don", "night-sheriff", "night-resolution"] as const)
      expect(clips(shots, { ...shots, phase })).toEqual([]);
  });
  it("announces an accepted speaker once, never a nomination, private outcome or hidden target", () => {
    const g = day();
    expect(clips(null, opening())).toEqual(["planning"]);
    const nominated = nominate(g, 1, 7);
    expect(clips(g, nominated)).toEqual([]);
    const next = completeCurrentTurn(nominated);
    expect(clips(nominated, next)).toEqual(["player2", "minute"]);
    expect(speechKey(g)).not.toBe(speechKey(next));
    const night: GameState = { ...g, phase: "night-mafia" };
    const secret: GameState = {
      ...night,
      phase: "night-mafia-result",
      nightResult: { kind: "kill", targetSeat: 7 },
    };
    expect(clips(g, night)).toEqual(["night"]);
    expect(clips(night, secret)).toEqual([]);
    expect(speechKey(night)).toBeNull();
    const altered: GameState = {
      ...secret,
      shotAssignments: { 3: 5 },
      nightResult: { kind: "miss" },
      players: secret.players.map((p) => ({ ...p, role: "sheriff" })),
    };
    expect(clips(night, altered)).toEqual([]);
    expect(clips(secret, { ...secret, phase: "night-don" })).toEqual(
      clips(altered, { ...altered, phase: "night-don" }),
    );
    expect(
      clips(secret, {
        ...secret,
        phase: "night-don-result",
        checkResult: { kind: "don-check", secret: true, targetSeat: 2, match: true },
      }),
    ).toEqual([]);
  });
  it("matches the ballot order, avoids drafts, uses the public farewell and winner only", () => {
    const g = nominate(completeCurrentTurn(nominate(day(), 1, 7)), 2, 8);
    const v = startVoting(g);
    expect(clips(g, v)).toEqual(["voting", "player7", "player8", "vote7"]);
    expect(clips(v, { ...v, voteAssignments: { 1: 7 } })).toEqual([]);
    expect(clips(v, { ...v, ballot: { ...v.ballot!, selectedCandidateSeat: 8 } })).toEqual([
      "vote8",
    ]);
    const tie: GameState = {
      ...g,
      phase: "car-crash",
      turnOrder: [7, 8],
      currentTurnIndex: 0,
      carCrashSeats: [7, 8],
    };
    expect(clips(v, tie)).toEqual(["tie", "player7", "short"]);
    expect(clips(tie, { ...tie, phase: "car-crash-decision" })).toEqual(["both"]);
    const bye: GameState = {
      ...g,
      phase: "goodbye-speech",
      goodbyeSeats: [8],
      goodbyeNext: "night",
    };
    expect(clips(v, bye)).toEqual(["player8", "farewell"]);
    expect(clips(bye, { ...bye, phase: "finished", winner: "red" })).toEqual(["red"]);
  });
});
