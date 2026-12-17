import { act, fireEvent, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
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

  it("keeps the fixed timer, phase target and ballot usable above the open playlist", () => {
    vi.useFakeTimers();
    try {
      const game = startVoting(nominate(completeCurrentTurn(createDayGame()), 2, 3));
      const select = vi.fn();
      const target = createRef<HTMLDivElement>();
      const panel = (size: string) => (
        <LiveSidePanel game={game} phaseControlsTargetRef={target} onSelectVotingCandidate={select}>
          <div data-music-size={size}>Music</div>
        </LiveSidePanel>
      );
      const { rerender, container } = render(panel("player"));
      const timer = screen.getByRole("region", { name: "Timer controls" });
      expect(container.querySelector(".utility-panels-toggle, .table-timer-target")).toBeNull();
      expect(timer.nextElementSibling).toBe(target.current);
      expect(target.current).toHaveClass("table-advance", "timer-advance");
      fireEvent.click(screen.getByRole("button", { name: "Start 20 second timer" }));
      const face = screen.getByRole("button", { name: "Pause timer" });
      rerender(panel("playlist"));
      act(() => vi.advanceTimersByTime(2000));
      expect(timer).toContainElement(face);
      expect(face.querySelector("strong")).toHaveTextContent("18");
      expect(target.current?.closest("[inert]")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "#3 Player 3" }));
      expect(select).toHaveBeenCalledExactlyOnceWith(3);
      fireEvent.click(face);
      rerender(panel("hidden"));
      rerender(panel("player"));
      act(() => vi.advanceTimersByTime(2000));
      expect(within(timer).getByRole("button", { name: "Resume timer" })).toBe(face);
      expect(face.querySelector("strong")).toHaveTextContent("18");
      fireEvent.click(face);
      act(() => vi.advanceTimersByTime(18000));
      expect(face).toBeDisabled();
      expect(face.querySelector("strong")).toHaveTextContent("00");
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
    expect(rail.firstElementChild).toHaveAttribute("data-panel", "timer");
  });
});
