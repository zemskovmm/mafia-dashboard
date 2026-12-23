import { completeCurrentTurn, resolveMafiaShots } from "@mafia/game-domain";
import { expect, it } from "vitest";
import { acceptPractice, position } from "./practice.js";
import { routine } from "./routine.js";
it("respects physical sleep confirmation and can then open day", () => {
  const initial = position("startTable");
  expect(routine(initial.game, "clock")).toBeNull();
  const greeting = acceptPractice(initial, {
    type: "phase.changed",
    payload: { to: "sheriff-identification" },
  });
  expect(routine(greeting.game, "clock")).toEqual({
    type: "phase.changed",
    payload: { to: "day" },
  });
});
it("hands the last speaker to the rules, never casts or resolves a ballot", () => {
  const last = position("ballot");
  const draft = routine(last.game, "clock");
  expect(draft).toEqual({ type: "turn.completed", payload: { seat: 10 } });
  if (!draft) throw Error("missing final speaker");
  const ballot = acceptPractice(last, draft);
  expect(ballot.game.phase).toBe("voting");
  expect(routine(ballot.game, "clock")).toBeNull();
  expect(routine(position("deadlock").game, "settled")).toBeNull();
});
it("uses ordinary turn completion even when there were no nominees", () => {
  const p = position("checks");
  const draft = routine(p.game, "clock");
  if (!draft) throw Error("missing final speaker");
  expect(acceptPractice(p, draft).game.phase).not.toBe("voting");
});
it("keeps a later sole nominee for host acceptance, but allows routine handovers", () => {
  const last = position("ballot").game;
  const sole = { ...last, nominations: last.nominations.slice(0, 1) };
  const later = { ...sole, day: 2, completedGameNights: 2 };
  expect(completeCurrentTurn(later).phase).toBe("goodbye-speech");
  expect(routine(later, "clock")).toBeNull();
  expect(routine({ ...later, currentTurnIndex: 8 }, "clock")).toMatchObject({
    type: "turn.completed",
  });
  expect(routine(sole, "clock")).toMatchObject({ type: "turn.completed" });
});
it("never acknowledges a Mafia result by elapsed time", () => {
  const night = completeCurrentTurn(position("checks").game);
  const result = resolveMafiaShots(night).game;
  expect(result.phase).toBe("night-mafia-result");
  expect(routine(result, "settled")).toBeNull();
});
