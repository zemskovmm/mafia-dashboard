import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  advanceSetupPhase,
  beginRoleDraw,
  completeRoleDraw,
  createGame,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
  nominate,
} from "@mafia/game-domain";
import type { GameState, PlayerInput } from "@mafia/game-domain";
import { LiveSidePanel } from "./LiveSidePanel.js";
import { namedProfiles, renderWithProfiles } from "../../test-player-directory.js";

const render = (ui: Parameters<typeof renderWithProfiles>[0]) =>
  renderWithProfiles(ui, namedProfiles("player-"));

const createDayGame = (): GameState => {
  const players: PlayerInput[] = Array.from({ length: 10 }, (_, index) => ({
    id: `player-${index + 1}`,
    seat: index + 1,
  }));
  let setup = beginRoleDraw(createSetup(players), createSeededRandom(13));
  for (let seat = 1; seat <= 10; seat += 1) setup = drawRoleForSeat(setup, seat);
  let game = createGame(completeRoleDraw(setup));
  while (game.phase !== "day") game = advanceSetupPhase(game);
  return nominate(game, 1, 2);
};

describe("LiveSidePanel", () => {
  it("groups timer, voting, and the persistent player in that order", () => {
    render(
      <LiveSidePanel game={createDayGame()}>
        <div data-testid="persistent-player">Music</div>
      </LiveSidePanel>,
    );

    const rail = screen.getByRole("complementary", { name: "Live game controls" });
    expect(rail).toHaveClass("has-live-utilities");
    expect(within(rail).getByRole("region", { name: "Timer controls" })).toBeInTheDocument();
    expect(within(rail).getByRole("region", { name: "Voting order" })).toBeInTheDocument();
    expect(rail.lastElementChild).toBe(screen.getByTestId("persistent-player"));
  });

  it("keeps the same full panel mounted before a game and while hidden outside Game mode", () => {
    const { rerender } = render(
      <LiveSidePanel game={createDayGame()}>
        <div data-testid="persistent-player">Music</div>
      </LiveSidePanel>,
    );
    const player = screen.getByTestId("persistent-player");

    rerender(
      <LiveSidePanel game={null} hidden>
        <div data-testid="persistent-player">Music</div>
      </LiveSidePanel>,
    );

    expect(screen.getByTestId("persistent-player")).toBe(player);
    expect(screen.getByRole("complementary", { hidden: true })).toHaveClass("has-live-utilities");
    expect(
      screen.getByRole("region", { name: "Timer controls", hidden: true }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Voting order", hidden: true })).toBeNull();
  });

  it("uses one grip to hide both utilities without unmounting the Timer", () => {
    render(
      <LiveSidePanel game={createDayGame()}>
        <div>Music</div>
      </LiveSidePanel>,
    );
    const timer = screen.getByRole("region", { name: "Timer controls" });
    const hide = screen.getByRole("button", { name: "Hide timer and voting" });
    fireEvent.click(hide);

    const show = screen.getByRole("button", { name: "Show timer and voting" });
    expect(screen.getByRole("region", { name: "Timer controls", hidden: true })).toBe(timer);
    expect(screen.getByRole("region", { name: "Voting order", hidden: true })).toBeInTheDocument();
    expect(timer.closest(".panel-reveal")).toHaveAttribute("inert");
    expect(timer.closest(".panel-reveal")).toHaveAttribute("data-expanded", "false");
    expect(screen.queryByRole("region", { name: "Timer controls" })).toBeNull();
    fireEvent.click(show);
    expect(screen.getByRole("region", { name: "Timer controls" })).toBe(timer);
    expect(timer.closest(".panel-reveal")).not.toHaveAttribute("inert");

    const handle = screen.getByRole("button", { name: "Hide timer and voting" });
    fireEvent.touchStart(handle, { touches: [{ clientX: 20, clientY: 80 }] });
    fireEvent.touchEnd(handle, { changedTouches: [{ clientX: 20, clientY: 20 }] });
    fireEvent.click(handle);
    expect(screen.getByRole("region", { name: "Timer controls" })).toBe(timer);
  });

  it("continues a hidden countdown and preserves a paused timer through rapid reversals", () => {
    vi.useFakeTimers();
    try {
      render(
        <LiveSidePanel game={null}>
          <div>Music</div>
        </LiveSidePanel>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Start 60 second timer" }));
      const face = screen.getByRole("button", { name: "Pause timer" });
      fireEvent.click(screen.getByRole("button", { name: "Hide timer and voting" }));
      act(() => vi.advanceTimersByTime(2000));
      expect(face.querySelector("strong")).toHaveTextContent("58");
      fireEvent.click(screen.getByRole("button", { name: "Show timer and voting" }));
      expect(screen.getByRole("button", { name: "Pause timer" })).toBe(face);
      fireEvent.click(face);
      fireEvent.click(screen.getByRole("button", { name: "Hide timer and voting" }));
      fireEvent.click(screen.getByRole("button", { name: "Show timer and voting" }));
      act(() => vi.advanceTimersByTime(2000));
      expect(screen.getByRole("button", { name: "Resume timer" })).toBe(face);
      expect(face.querySelector("strong")).toHaveTextContent("58");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps only an active countdown usable outside the rail while music fills it", () => {
    vi.useFakeTimers();
    try {
      const game = createDayGame();
      const panel = (expanded: boolean) => (
        <LiveSidePanel game={game} musicExpanded={expanded}>
          <div>Music</div>
        </LiveSidePanel>
      );
      const { rerender } = render(panel(false));
      const rail = screen.getByRole("complementary");
      const timer = screen.getByRole("region", { name: "Timer controls" });
      rerender(panel(true));
      expect(screen.queryByRole("region", { name: "Timer controls" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Voting order" })).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();

      rerender(panel(false));
      fireEvent.click(screen.getByRole("button", { name: "Start 20 second timer" }));
      rerender(panel(true));
      act(() => vi.advanceTimersByTime(2000));
      const face = screen.getByRole("button", { name: "Pause timer" });
      expect(rail).not.toContainElement(face);
      expect(face.querySelector("strong")).toHaveTextContent("18");
      fireEvent.click(face);
      rerender(panel(false));
      act(() => vi.advanceTimersByTime(2000));
      expect(timer).toContainElement(screen.getByRole("button", { name: "Resume timer" }));
      expect(timer.querySelector("strong")).toHaveTextContent("18");

      fireEvent.click(screen.getByRole("button", { name: "Hide timer and voting" }));
      rerender(panel(true));
      fireEvent.click(screen.getByRole("button", { name: "Resume timer" }));
      act(() => vi.advanceTimersByTime(18000));
      expect(screen.queryByRole("button")).toBeNull();
      rerender(panel(false));
      expect(screen.getByRole("button", { name: "Show timer and voting" })).toBeVisible();
      expect(timer.querySelector("strong")).toHaveTextContent("00");
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses one CSS-native glass surface for the live rail", () => {
    render(
      <LiveSidePanel game={createDayGame()}>
        <div>Music</div>
      </LiveSidePanel>,
    );

    const rail = screen.getByRole("complementary", { name: "Live game controls" });
    expect(rail).toHaveClass("glass-surface");
    expect(rail).not.toHaveClass("is-glass-fallback", "is-glass-refractive");
    expect(rail).not.toHaveAttribute("theme");
    expect(rail.style.getPropertyValue("--glass-radius")).toBe("20px");
    expect(rail.querySelector(".glass-surface")).toBeNull();
    expect(rail.firstElementChild).toBe(
      screen.getByRole("button", { name: "Hide timer and voting" }),
    );
  });
});
