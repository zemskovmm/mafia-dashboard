import { afterEach, expect, it, vi } from "vitest";
import { applyGameEvent, resolveVote, type GameState } from "@mafia/game-domain";
import { GameHost } from "./gameHost.js";
import { position } from "./practice.js";

function mount(initial: GameState, hybrid = false) {
  vi.useFakeTimers();
  let game = initial;
  const notify = vi.fn();
  const controller = new GameHost(notify);
  const request = vi.fn();
  const allows = vi.fn((expected: GameState) => expected === game);
  const timer = { start: vi.fn(), freeze: vi.fn(), occupied: () => false, clearOwned: vi.fn() };
  const announce = vi.fn<(game: GameState, keys: string[], end?: () => void) => void>();
  controller.update({
    hybrid,
    host: { current: () => game, allows, request },
    timer: { current: timer },
    announce,
    silence: vi.fn(),
    failure: controller.stop,
  });
  controller.start();
  return {
    controller,
    notify,
    timer,
    request,
    allows,
    announce,
    change(next: GameState) {
      const before = game;
      game = next;
      controller.transition(before, next);
    },
    end() {
      const callback = announce.mock.calls.at(-1)?.[2];
      expect(callback).toBeTypeOf("function");
      callback!();
    },
    keys() {
      return announce.mock.calls.map((call) => call[1]);
    },
  };
}
afterEach(() => vi.useRealTimers());

function ballot(count: number) {
  let game = applyGameEvent(position("ballot").game, {
    type: "turn.completed",
    payload: { seat: 10 },
  });
  for (let voterSeat = 1; voterSeat <= count; voterSeat++) {
    game = applyGameEvent(game, {
      type: "vote.recorded",
      payload: { voterSeat, candidateSeat: 7 },
    });
  }
  return game;
}

it.each([4, 5])(
  "joins the confirmed %i votes to the second call without assuming a tie",
  (count) => {
    const first = ballot(count);
    const second = applyGameEvent(first, {
      type: "voting.candidate-selected",
      payload: { candidateSeat: 8 },
    });
    const h = mount(first, true);
    const next = vi.fn(() => h.change(second));
    const finish = vi.fn(() =>
      h.change(
        applyGameEvent(second, {
          type: "voting.resolved",
          payload: {
            voteAssignments: second.voteAssignments as Record<number, number>,
            result: resolveVote(second),
          },
        }),
      ),
    );
    expect(h.keys()).toEqual([["voting", "player7", "player8", "vote7"]]);
    h.end();
    vi.advanceTimersByTime(1000);
    expect(h.keys().at(-1)).toEqual(["stop"]);
    h.end();
    h.controller.confirm(count, next);
    expect(h.keys().at(-1)).toEqual([`count${count}`, "vote8"]);
    expect(next).not.toHaveBeenCalled();
    h.end();
    expect(next).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    expect(h.keys().slice(-2)).toEqual([[`count${count}`, "vote8"], ["stop"]]);
    h.end();
    vi.advanceTimersByTime(30000);
    expect(h.keys().at(-1)).toEqual(["stop"]);
    h.controller.confirm(10 - count, finish);
    expect(h.keys().at(-1)).toEqual(["thanks"]);
    expect(finish).not.toHaveBeenCalled();
    h.end();
    h.end();
    expect(finish).toHaveBeenCalledOnce();
    if (count === 5) expect(h.keys().at(-1)).toEqual(["tie", "player7", "short"]);
    else expect(h.keys().flat()).not.toContain("tie");
  },
);

it("discards a stale combined prompt when hands change and does not invent a next ballot when all voted", () => {
  const first = ballot(4);
  const h = mount(first, true);
  h.end();
  vi.advanceTimersByTime(1000);
  h.end();
  const next = vi.fn();
  h.controller.confirm(4, next);
  h.change(
    applyGameEvent(first, { type: "vote.recorded", payload: { voterSeat: 5, candidateSeat: 7 } }),
  );
  h.end();
  expect(next).not.toHaveBeenCalled();
  h.controller.confirm(5, next);
  expect(h.keys().at(-1)).toEqual(["count5", "vote8"]);
  h.change(ballot(10));
  h.end();
  h.controller.confirm(10, next);
  expect(h.keys().at(-1)).toEqual(["count10"]);
  expect(next).not.toHaveBeenCalled();
});

it("keeps numeric readback for a repeat ballot in hybrid mode", () => {
  const h = mount({ ...position("deadlock").game, votingRound: "repeat" }, true);
  h.end();
  vi.advanceTimersByTime(1000);
  h.end();
  h.controller.confirm(3, vi.fn());
  expect(h.keys().at(-1)).toEqual(["count3"]);
});

it("declines an authorization that became ineligible without starting a clock", () => {
  const h = mount(position("checks").game);
  h.allows.mockReturnValue(false);
  h.end();
  expect(h.timer.start).not.toHaveBeenCalled();
  expect(h.controller.active).toBe(false);
});

it("ignores abandoned introductions even for an identical fresh seat", () => {
  const h = mount(position("checks").game);
  const old = h.announce.mock.calls[0]![2]!;
  h.controller.stop();
  h.controller.start();
  old();
  expect(h.timer.start).not.toHaveBeenCalled();
  h.end();
  h.end();
  expect(h.timer.start).toHaveBeenCalledOnce();
});

it("does not resurrect a reviewed count when paused or corrected", () => {
  const state = position("deadlock").game;
  const h = mount(state);
  const commit = vi.fn();
  h.end();
  vi.advanceTimersByTime(1000);
  h.end();
  h.controller.confirm(5, commit);
  const old = h.announce.mock.calls.at(-1)![2]!;
  h.controller.pause();
  h.controller.start();
  old();
  expect(commit).not.toHaveBeenCalled();
  h.controller.confirm(5, commit);
  h.change({ ...state });
  h.end();
  expect(commit).not.toHaveBeenCalled();
  h.controller.confirm(5, commit);
  h.end();
  h.end();
  expect(commit).toHaveBeenCalledOnce();
});

it.each(["night-don", "night-sheriff", "night-resolution"] as const)(
  "same public slots for private phase %s",
  (phase) => {
    const state = position("checks").game;
    const h = mount({ ...state, phase: "night-mafia-result" });
    vi.advanceTimersByTime(30000);
    expect(h.request).not.toHaveBeenCalled();
    expect(h.keys()).toEqual([]);
    h.change({ ...state, phase });
    expect(h.keys()).toEqual([["don"]]);
    h.end();
    vi.advanceTimersByTime(9999);
    expect(h.keys()).toEqual([["don"]]);
    vi.advanceTimersByTime(1);
    h.end();
    vi.advanceTimersByTime(9999);
    expect(h.keys()).toEqual([["don"], ["sheriff"]]);
    expect(h.request).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(h.request).toHaveBeenCalledTimes(phase === "night-resolution" ? 1 : 0);
  },
);

it("speaks a terminal result once and cannot authorize game closure", () => {
  const state = position("checks").game;
  const h = mount(state);
  const old = h.announce.mock.calls[0]![2]!;
  h.change({ ...state, phase: "finished", winner: "red" });
  old();
  h.end();
  h.end();
  vi.advanceTimersByTime(90000);
  expect(h.keys()).toEqual([["player10", "minute"], ["red"]]);
  expect(h.request).not.toHaveBeenCalled();
  expect(h.controller.active).toBe(false);
  expect(h.notify).toHaveBeenLastCalledWith("complete");
});

it("does not spend a suspended step when a modal has taken over", () => {
  const h = mount(position("checks").game);
  const modal = document.createElement("dialog");
  modal.setAttribute("open", "");
  document.body.appendChild(modal);
  try {
    h.end();
  } finally {
    modal.remove();
  }
  expect(h.timer.start).not.toHaveBeenCalled();
  expect(h.notify).toHaveBeenLastCalledWith("paused");
});
