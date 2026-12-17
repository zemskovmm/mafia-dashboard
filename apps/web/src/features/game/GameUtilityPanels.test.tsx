import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  advanceSetupPhase,
  beginRoleDraw,
  completeRoleDraw,
  createGame,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
  completeCurrentTurn,
  nominate,
  selectVotingCandidate,
  setNominationSelection,
  startVoting,
} from "@mafia/game-domain";
import type { GameState, PlayerInput } from "@mafia/game-domain";
import { GameUtilityPanels } from "./GameUtilityPanels.js";
import { I18nProvider } from "../../i18n/I18nProvider.js";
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
  return game;
};

describe("GameUtilityPanels", () => {
  it("shows surviving additional supporters separately from actual ballot totals", () => {
    let game = setNominationSelection(createDayGame(), 1, 7, true);
    game = completeCurrentTurn(game);
    game = setNominationSelection(game, 2, 7, true);
    game = setNominationSelection(game, 2, 8, true);
    game = completeCurrentTurn(game);
    game = setNominationSelection(game, 3, 7, true);
    game = setNominationSelection(game, 3, 7, false);
    game = setNominationSelection(game, 3, 7, true);
    game = setNominationSelection(game, 3, 7, false);
    game = setNominationSelection(game, 3, 8, true);
    const view = (locale: "en" | "ru", state = game) => (
      <I18nProvider locale={locale}>
        <GameUtilityPanels game={state} />
      </I18nProvider>
    );
    const { rerender } = render(view("en"));
    const rows = screen.getAllByRole("listitem");
    const savedNominations = JSON.stringify(game.nominations);
    expect(rows[0]!.querySelector(".nomination-initiator")).toHaveTextContent("#1 Player 1");
    expect(screen.getByRole("img", { name: "Initiated by #1 Player 1" })).toBeInTheDocument();
    expect(rows[0]!.querySelector(".nomination-support-count")).toHaveTextContent("+1");
    expect(rows[0]).not.toHaveTextContent(/Initiated by|Additional supporters|#2 Player 2/);
    expect(rows[0]).not.toHaveTextContent("#3 Player 3");
    expect(rows[1]!.querySelector(".nomination-support-count")).toHaveTextContent("+1");
    expect(rows[1]).not.toHaveTextContent("#3 Player 3");
    expect(rows[0]!.querySelector(".nomination-total")).toBeNull();
    rerender(view("ru"));
    expect(screen.getByRole("img", { name: "Выдвинул: №1 Player 1" })).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "Дополнительная поддержка: 1" })).toHaveLength(2);
    rerender(view("en", { ...startVoting(game), voteAssignments: { 1: 7 } }));
    const votingRows = screen.getAllByRole("listitem");
    expect(votingRows[0]!.querySelector(".nomination-total")).toHaveTextContent("1");
    expect(votingRows[1]!.querySelector(".nomination-total")).toHaveTextContent("0");
    expect(votingRows[0]!.querySelector(".nomination-support-count")).toHaveTextContent("+1");
    expect(JSON.stringify(game.nominations)).toBe(savedNominations);
  });

  it("does not invent supporter observations for older nominations", () => {
    const game = nominate(createDayGame(), 1, 7);
    render(<GameUtilityPanels game={game} />);
    expect(screen.getByRole("listitem")).not.toHaveTextContent(/supporter|\+0/i);
    expect(game.nominations[0]).not.toHaveProperty("supporterSeats");
  });

  it.each(["day", "voting"] as const)(
    "registers nomination row hosts with shared glass without decorating names or hit targets in %s",
    async (phase) => {
      const user = userEvent.setup();
      let day = nominate(createDayGame(), 1, 2);
      day = nominate(completeCurrentTurn(day), 2, 3);
      const game = phase === "voting" ? selectVotingCandidate(startVoting(day), 3) : day;
      const onSelectVotingCandidate = vi.fn();
      const { container } = render(
        <GameUtilityPanels game={game} onSelectVotingCandidate={onSelectVotingCandidate} />,
      );
      const rows = screen.getAllByRole("listitem");
      expect(rows).toHaveLength(2);
      expect(container.querySelectorAll("[data-player-glass]")).toHaveLength(rows.length);
      for (const row of rows) {
        expect(row).toHaveAttribute("data-player-glass", "nomination");
        expect(row.firstElementChild).toHaveClass("liquid-card-glass");
        expect(row.firstElementChild).toHaveAttribute("aria-hidden", "true");
        expect(row.querySelectorAll(".liquid-card-glass")).toHaveLength(1);
        expect(row.querySelector(".nomination-copy")).not.toHaveAttribute("data-player-glass");
        expect(row.querySelector("[data-player-glass]")).toBeNull();
      }
      expect(container.querySelector('[data-panel="timer"] [data-player-glass]')).toBeNull();
      if (phase === "voting") {
        const target = screen.getByRole("button", { name: "#2 Player 2" });
        expect(target).toHaveAttribute("aria-pressed", "false");
        expect(target).toHaveClass("nomination-row-target");
        expect(target).not.toHaveAttribute("data-player-glass");
        expect(target.querySelector(".liquid-card-glass")).toBeNull();
        target.focus();
        await user.keyboard("{Enter}");
        expect(onSelectVotingCandidate).toHaveBeenCalledExactlyOnceWith(2);
      } else {
        expect(screen.queryByRole("button", { name: "#2 Player 2" })).toBeNull();
      }
    },
  );

  it("highlights the selected nominee without disclosure or live-cursor reminders", async () => {
    const user = userEvent.setup();
    let day = nominate(createDayGame(), 1, 2);
    day = nominate(completeCurrentTurn(day), 2, 3);
    const game = selectVotingCandidate(startVoting(day), 3);
    const onSelect = vi.fn();
    render(<GameUtilityPanels game={game} onSelectVotingCandidate={onSelect} />);
    expect(screen.getByRole("button", { name: "#2 Player 2" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: "#3 Player 3" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("aria-current", "step");
    expect(screen.queryByText("Live call: #2")).toBeNull();
    expect(
      screen.queryByText(
        "Judge-private nomination list. Do not disclose it in response to player requests.",
      ),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "#2 Player 2" })).toHaveClass(
      "nomination-row-target",
    );
    await user.click(screen.getByRole("button", { name: "#2 Player 2" }));
    expect(onSelect).toHaveBeenCalledWith(2);
  });
  it("scrolls only the voting list far enough to reveal a newly selected row", () => {
    const day = nominate(createDayGame(), 1, 2);
    const game = startVoting(nominate(completeCurrentTurn(day), 2, 3));
    const { rerender } = render(<GameUtilityPanels game={game} />);
    const list = screen.getByRole("list");
    const rows = screen.getAllByRole("listitem");
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 57.75));
    vi.spyOn(rows[1]!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 56, 200, 50));
    rerender(<GameUtilityPanels game={selectVotingCandidate(game, 3)} />);
    expect(list.scrollTop).toBe(49);
    vi.spyOn(rows[0]!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -48.75, 200, 50));
    rerender(<GameUtilityPanels game={game} />);
    expect(list.scrollTop).toBe(0);
  });

  it("offers the nominee names as pressed-state buttons only for an open live ballot", async () => {
    const user = userEvent.setup();
    const onSelectVotingCandidate = vi.fn();
    let day = nominate(createDayGame(), 1, 2);
    day = nominate(completeCurrentTurn(day), 2, 3);
    const game = startVoting(day);
    const { rerender } = render(
      <GameUtilityPanels game={game} onSelectVotingCandidate={onSelectVotingCandidate} />,
    );
    const first = screen.getByRole("button", { name: "#2 Player 2" });
    const second = screen.getByRole("button", { name: "#3 Player 3" });
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveAttribute("aria-pressed", "false");
    second.focus();
    await user.keyboard("{Enter}");
    expect(onSelectVotingCandidate).toHaveBeenCalledExactlyOnceWith(3);
    rerender(
      <GameUtilityPanels
        game={{ ...game, phase: "voting-cancelled" }}
        onSelectVotingCandidate={onSelectVotingCandidate}
      />,
    );
    expect(screen.queryByRole("button", { name: "#3 Player 3" })).toBeNull();
  });
  it("renders the timer and nomination order from the current game", () => {
    const game: GameState = {
      ...createDayGame(),
      nominations: [{ candidateSeat: 2, nominatorSeat: 1, order: 1 }],
    };

    render(<GameUtilityPanels game={game} />);

    expect(screen.getByRole("region", { name: "Timer controls" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Voting order" })).toHaveTextContent("#2 Player 2");
    expect(screen.getByRole("region", { name: "Voting order" })).toHaveTextContent("#1 Player 1");
    expect(screen.getByRole("img", { name: "Initiated by #1 Player 1" })).toBeInTheDocument();
    expect(screen.getByRole("listitem")).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("listitem")).not.toHaveClass("is-voting-highlight");
  });

  it.each(["en", "ru"] as const)(
    "shows candidate totals without an aggregate summary in %s",
    (locale) => {
      const base: GameState = {
        ...createDayGame(),
        day: 2,
        nominations: [{ candidateSeat: 2, nominatorSeat: 1, order: 1 }],
        voteAssignments: { 1: 2 },
      };
      const view = (game: GameState) => (
        <I18nProvider locale={locale}>
          <GameUtilityPanels game={game} />
        </I18nProvider>
      );
      const { rerender } = render(view(base));
      expect(screen.queryByText(/active vote|активн/i)).toBeNull();
      expect(screen.getByRole("listitem").querySelector(".nomination-total")).toBeNull();

      rerender(view({ ...base, phase: "voting", turnOrder: [2], currentTurnIndex: 0 }));
      expect(screen.queryByText(/active vote|активн/i)).toBeNull();
      expect(screen.getByRole("listitem").querySelector(".nomination-total")).toHaveTextContent(
        "1",
      );
      rerender(
        view({
          ...base,
          phase: "voting",
          voteAssignments: {},
          turnOrder: [2],
          currentTurnIndex: 0,
        }),
      );
      expect(screen.queryByText(/active vote|активн/i)).toBeNull();
      expect(screen.getByRole("listitem").querySelector(".nomination-total")).toHaveTextContent(
        "0",
      );
    },
  );

  it("keeps Timer available without an empty voting panel before a game exists", () => {
    render(<GameUtilityPanels game={null} />);

    expect(screen.getByRole("region", { name: "Timer controls" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Voting order" })).toBeNull();
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  });

  it.each([
    "day",
    "voting-cancelled",
    "car-crash",
    "car-crash-decision",
    "car-crash-result",
    "goodbye-speech",
  ] as const)("does not retain the candidate highlight in %s", (phase) => {
    const game = selectVotingCandidate(
      startVoting(nominate(completeCurrentTurn(nominate(createDayGame(), 1, 2)), 2, 3)),
      2,
    );
    const { rerender } = render(<GameUtilityPanels game={game} />);
    expect(screen.getAllByRole("listitem")[0]).toHaveAttribute("aria-current", "step");
    expect(screen.getAllByRole("listitem")[0]).toHaveClass("is-voting-highlight");

    rerender(<GameUtilityPanels game={{ ...game, phase, goodbyeNext: "night" }} />);
    expect(screen.getAllByRole("listitem")[0]).not.toHaveAttribute("aria-current");
    expect(screen.getAllByRole("listitem")[0]).not.toHaveClass("is-voting-highlight");
  });
  it.each([
    "night-mafia",
    "night-don",
    "night-sheriff",
    "night-resolution",
    "best-move",
    "mafia-planning",
    "finished",
    "cancelled",
    "draw",
    "goodbye-speech",
  ] as const)("hides even stale nominations during %s and keeps the timer", (phase) => {
    render(
      <GameUtilityPanels
        game={{
          ...createDayGame(),
          phase,
          goodbyeNext: "day",
          nominations: [{ candidateSeat: 2, nominatorSeat: 1, order: 1 }],
        }}
      />,
    );
    expect(screen.queryByRole("region", { name: "Voting order" })).toBeNull();
    expect(document.querySelector('[data-panel="voting"]')).toBeNull();
    expect(screen.getByRole("region", { name: "Timer controls" })).toBeInTheDocument();
  });
});
