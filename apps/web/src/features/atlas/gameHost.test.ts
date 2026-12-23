import { afterEach, expect, it, vi } from "vitest";
import { type GameState } from "@mafia/game-domain";
import { GameHost } from "./gameHost.js";
import { position } from "./practice.js";

function mount(initial: GameState) {
  vi.useFakeTimers();
  let game = initial;
  const notify = vi.fn();
  const controller = new GameHost(notify);
  const request = vi.fn();
  const allows = vi.fn((expected: GameState) => expected === game);
  const timer = { start: vi.fn(), freeze: vi.fn(), occupied: () => false, clearOwned: vi.fn() };
  const announce = vi.fn<(game: GameState, keys: string[], end?: () => void) => void>();
  controller.update({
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
