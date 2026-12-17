import { act, render } from "@testing-library/react";
import {
  advanceOpeningPhase,
  beginNight,
  beginRoleDraw,
  completeRoleDraw,
  createGame,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
  type GameState,
} from "@mafia/game-domain";
import { afterEach, expect, it, vi } from "vitest";
import { GraphicsProvider } from "../effects/GraphicsProvider.js";
import { GRAPHICS_KEY } from "../effects/graphics-settings.js";
import { GameScreen } from "../game/GameScreen.js";
import type { FireSurface } from "../clubs/club-fire-renderer.js";
import type * as FireRenderer from "../clubs/club-fire-renderer.js";

const draws = vi.hoisted(() => vi.fn<(...args: [number, number, number, FireSurface[]]) => void>());
vi.mock("../clubs/club-fire-renderer.js", async (load) => ({
  ...(await load<typeof FireRenderer>()),
  createClubFireRenderer: () => ({ draw: draws, clear: vi.fn(), dispose: vi.fn() }),
}));

afterEach(() => {
  localStorage.removeItem(GRAPHICS_KEY);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function renderDay() {
  vi.useFakeTimers();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, 140),
  );
  const players = Array.from({ length: 10 }, (_, index) => ({
    id: `p-${index + 1}`,
    seat: index + 1,
  }));
  let setup = beginRoleDraw(createSetup(players), createSeededRandom(17));
  for (const { seat } of players) setup = drawRoleForSeat(setup, seat);
  let game = createGame(completeRoleDraw(setup));
  while (game.phase !== "day") game = advanceOpeningPhase(game);
  const screen = (state: GameState, entry?: string) => (
    <GraphicsProvider>
      <GameScreen
        game={state}
        hostName="Host"
        mafiaNightEntryId={entry}
        privacyHidden
        onEvent={() => {}}
        onGameChange={() => {}}
      />
    </GraphicsProvider>
  );
  const { container, rerender } = render(screen(game));
  return { container, begin: () => rerender(screen(beginNight(game), "fresh")) };
}

it("can skip live ignition without losing the settled flames or shooter cues", () => {
  localStorage.setItem(GRAPHICS_KEY, JSON.stringify({ ignition: false }));
  const { container, begin } = renderDay();
  begin();
  expect(container.querySelector(".mafia-night-burn, .mafia-night-masks")).toBeNull();
  expect(container.querySelectorAll("button.is-mafia-shooter .mafia-flame-loop")).toHaveLength(3);
});

it("a live night starts slowly, sweeps quickly across the card, and settles at 750 ms", () => {
  const { container, begin } = renderDay();
  expect(container.querySelector(".mafia-night-burn")).toBeNull();
  begin();
  const buttons = [...container.querySelectorAll<HTMLElement>("button.is-mafia-shooter")];
  expect(buttons).toHaveLength(3);
  for (const button of buttons) {
    // Night is already actionable. Only the outgoing copy is decorative, and
    // a masked day must not acquire an identity from the incoming role.
    expect(button.querySelector(".player-role-icon[aria-label]")).not.toBeNull();
    const before = button.parentElement!.querySelector<HTMLElement>(".mafia-night-before")!;
    expect(before.inert).toBe(true);
    expect(before.getAttribute("aria-hidden")).toBe("true");
    expect(before.querySelector(".player-role-icon")).not.toBeNull();
    expect(before.querySelector(".player-role-icon[aria-label]")).toBeNull();
    expect(before.querySelector(".vgpu-player-lighting")).toBeNull();
    expect(button.querySelector(".mafia-night-light .mafia-flame-loop")).not.toBeNull();
    expect(button.querySelector(".mafia-night-light canvas")).toBeNull();
    expect(button.style.mask).not.toBe("");
  }
  const positionAfter = (ms: number) => {
    act(() => vi.advanceTimersByTime(ms));
    const surface = draws.mock.lastCall![3][0]!;
    return surface.front.reduce((sum, [, y]) => sum + y, 0) / surface.front.length;
  };
  // Compare equal intervals while the ember edge is actually on the 140px card.
  const early = positionAfter(224);
  const middle = positionAfter(192);
  const late = positionAfter(192);
  expect(early).toBeLessThan(140);
  expect(middle).toBeLessThan(early);
  expect(late).toBeGreaterThan(0);
  expect(middle - late).toBeGreaterThan(2 * (early - middle));
  act(() => vi.advanceTimersByTime(141)); // 749 ms: still a sweep, not the settled pulse.
  expect(container.querySelector(".mafia-night-burn")).not.toBeNull();
  act(() => vi.advanceTimersToNextFrame());
  expect(container.querySelector(".mafia-night-burn")).toBeNull();
  expect(container.querySelector(".mafia-night-before")).toBeNull();
  expect(buttons.every((button) => !button.style.mask)).toBe(true);
  expect(container.querySelectorAll(".mafia-night-light")).toHaveLength(3);
});
