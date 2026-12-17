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
import { captureOutgoingCard } from "./outgoing-night-card.js";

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
  expect(container.querySelector(".mafia-night-burn, .mafia-night-before")).toBeNull();
  expect(container.querySelectorAll("button.is-mafia-shooter .mafia-flame-loop")).toHaveLength(3);
});

it("keeps the same outgoing glass frame for every shooter even if a GPU read consumes it", () => {
  const { container, begin } = renderDay();
  const scene = document.createElement("canvas");
  scene.className = "glass-scene-canvas";
  scene.dataset.glassBackground = "black";
  container.classList.add("app-shell");
  container.prepend(scene);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);

  begin();
  const materials = container.querySelectorAll(
    ".mafia-night-before canvas.mafia-night-before__material",
  );
  expect(materials).toHaveLength(3);
  expect(drawImage.mock.calls.filter(([source]) => source === scene)).toHaveLength(1);
});

it("keeps the visible side above the flame when night interrupts a printed privacy turn", () => {
  const { container } = render(
    <span className="printed-player-card" data-turning="true">
      <span className="printed-player-card__motion">
        <span
          className="printed-player-card__surface printed-player-card__outgoing"
          style={{ visibility: "hidden" }}
        >
          Front
        </span>
        <span className="printed-player-card__surface printed-player-card__incoming">Back</span>
      </span>
    </span>,
  );
  const before = captureOutgoingCard(container, []);
  expect(before).toHaveTextContent(/^Back$/);
  expect(before.querySelector(".printed-player-card__incoming")).toBeNull();
});

it("a live night starts slowly, sweeps quickly across the card, and settles at 750 ms", () => {
  const { container, begin } = renderDay();
  expect(container.querySelector(".mafia-night-burn")).toBeNull();
  begin();
  const buttons = [...container.querySelectorAll<HTMLElement>("button.is-mafia-shooter")];
  expect(buttons).toHaveLength(3);
  const lights = buttons.map((button) => button.querySelector<HTMLElement>(".mafia-night-light")!);
  const flames = lights.map((light) => light.querySelector(".mafia-flame-loop"));
  // WebKit clips exterior glow to the button when the entire face has a mask.
  // Start with just the light hidden, leaving the live card painted and tappable.
  expect(buttons.every((button) => !button.style.mask && !button.style.clipPath)).toBe(true);
  expect(lights.every((light) => light.style.clipPath === "inset(100%)")).toBe(true);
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
  }
  const positionAfter = (ms: number) => {
    act(() => vi.advanceTimersByTime(ms));
    const surface = draws.mock.lastCall![3][0]!;
    return surface.front.reduce((sum, [, y]) => sum + y, 0) / surface.front.length;
  };
  // Compare equal intervals while the ember edge is actually on the 140px card.
  const early = positionAfter(224);
  for (const [i, light] of lights.entries()) {
    const cover = buttons[i]!.parentElement!.querySelector<HTMLElement>(".mafia-night-before")!;
    const edge = cover.style.clipPath.split(",").slice(1, -1);
    expect(edge.length).toBeGreaterThan(2);
    expect(light.style.clipPath.split(",").slice(1, -1)).toEqual(edge);
    // Both ends extend beyond the rim to include the red halo during the burn.
    expect(light.style.clipPath).toMatch(/^polygon\(-100% 200%,.*200% 200%\)$/);
  }
  const middle = positionAfter(192);
  const late = positionAfter(192);
  expect(early).toBeLessThan(140);
  expect(middle).toBeLessThan(early);
  expect(late).toBeGreaterThan(0);
  expect(middle - late).toBeGreaterThan(2 * (early - middle));
  act(() => vi.advanceTimersByTime(141)); // 749 ms: still a sweep, not the settled pulse.
  expect(container.querySelector(".mafia-night-burn")).not.toBeNull();
  expect(lights.every((light) => !light.style.clipPath)).toBe(true);
  act(() => vi.advanceTimersToNextFrame());
  expect(container.querySelector(".mafia-night-burn")).toBeNull();
  expect(container.querySelector(".mafia-night-before")).toBeNull();
  for (const [i, light] of lights.entries()) {
    expect(light.isConnected).toBe(true);
    expect(light.querySelector(".mafia-flame-loop")).toBe(flames[i]);
  }
});

it("clears the reveal from the same lights if the sweep is interrupted", () => {
  const { container, begin } = renderDay();
  begin();
  act(() => vi.advanceTimersByTime(384));
  const lights = [...container.querySelectorAll<HTMLElement>(".mafia-night-light")];
  expect(lights).toHaveLength(3);
  expect(lights.every((light) => light.style.clipPath.startsWith("polygon("))).toBe(true);
  act(() => {
    window.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(800);
  });
  expect(container.querySelector(".mafia-night-burn, .mafia-night-before")).toBeNull();
  expect(lights.every((light) => light.isConnected && !light.style.clipPath)).toBe(true);
});
