import { useState, type ContextType } from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import * as domain from "@mafia/game-domain";
import type { CanonicalGameEventDraft, GameLogEntry, GameState } from "@mafia/game-domain";
import { namedProfiles, renderWithProfiles } from "../../test-player-directory.js";
import { BallotConfirmation } from "../atlas/BallotConfirmation.js";
import { GameScreen } from "../game/GameScreen.js";
import type { HostView } from "../game/host-view-preferences.js";

const collectiveDecision = (): GameState => {
  let setup = domain.beginRoleDraw(
    domain.createSetup(
      Array.from({ length: 10 }, (_, index) => ({ id: `p-${index + 1}`, seat: index + 1 })),
    ),
    domain.createSeededRandom(9),
  );
  for (let seat = 1; seat <= 10; seat++) setup = domain.drawRoleForSeat(setup, seat);
  let game = domain.createGame(domain.completeRoleDraw(setup));
  while (game.phase !== "day") game = domain.advanceOpeningPhase(game);
  game = domain.startVoting(
    domain.nominate(domain.completeCurrentTurn(domain.nominate(game, 1, 4)), 2, 6),
  );
  const finishTie = (initial: GameState) => {
    let ballot = domain.applyGameEvent(initial, {
      type: "voting.candidate-selected",
      payload: { candidateSeat: 4 },
    });
    for (let voterSeat = 1; voterSeat <= 5; voterSeat++)
      ballot = domain.applyGameEvent(ballot, {
        type: "vote.recorded",
        payload: { voterSeat, candidateSeat: 4 },
      });
    ballot = domain.applyGameEvent(ballot, {
      type: "voting.candidate-selected",
      payload: { candidateSeat: 6 },
    });
    return domain.applyGameEvent(ballot, {
      type: "voting.resolved",
      payload: {
        voteAssignments: ballot.voteAssignments as Record<number, number>,
        result: domain.resolveVote(ballot),
      },
    });
  };
  game = finishTie(game);
  while (game.phase === "car-crash") game = domain.completeCurrentTurn(game);
  return finishTie(game);
};

const mount = (
  view: HostView,
  initial = collectiveDecision(),
  preview = false,
  confirm: ContextType<typeof BallotConfirmation> = null,
) => {
  const baseline = domain.createInitialGameBaseline(initial);
  const root = domain.createGameLogEntry({
    gameId: "collective-card-regression",
    id: "root",
    sequence: 1,
    parentEventId: null,
    createdAt: "2026-11-12T12:00:00.000Z",
    before: initial,
    draft: { type: "game.checkpointed", payload: {} },
  });
  const events: GameLogEntry[] = [root.entry];
  let canonical = root.after;
  let displayed = initial;
  const accepted = vi.fn<(draft: CanonicalGameEventDraft) => void>();
  const Harness = () => {
    const [game, setGame] = useState(initial);
    const [hostView, setHostView] = useState(view);
    displayed = game;
    return (
      <GameScreen
        game={game}
        hostView={hostView}
        onHostViewChange={setHostView}
        hostName="Host"
        privacyHidden
        mode={preview ? "preview" : "live"}
        historyFrames={domain.replayGameLog(baseline, events).frames}
        onGameChange={setGame}
        onEvent={() => undefined}
        onAcceptedEvent={(draft) => {
          accepted(draft);
          const created = domain.createGameLogEntry({
            gameId: "collective-card-regression",
            id: `accepted-${events.length + 1}`,
            sequence: events.length + 1,
            parentEventId: events.at(-1)?.id ?? null,
            createdAt: "2026-11-12T12:00:00.000Z",
            before: canonical,
            draft,
          });
          events.push(created.entry);
          canonical = created.after;
          setGame(created.after);
          return created.after;
        }}
      />
    );
  };
  renderWithProfiles(
    <BallotConfirmation.Provider value={confirm}>
      <Harness />
    </BallotConfirmation.Provider>,
    namedProfiles("p-"),
  );
  return {
    game: () => displayed,
    accepted,
    replay: () => domain.replayGameLog(baseline, events).game,
  };
};
const card = (seat: number) =>
  screen.getByRole("button", {
    name: `Vote as Player ${seat} to eliminate all car-crash players`,
  });
const count = () => screen.getByRole("status", { name: "Car-crash decision" });

it.each([0, 2, 5, 6])("confirms %i hands once across a view switch", async (hands) => {
  const user = userEvent.setup();
  const confirm = vi.fn<(count: number, commit: () => void) => void>();
  const h = mount("table", collectiveDecision(), false, confirm);
  for (let seat = 1; seat <= hands; seat++) await user.click(card(seat));
  expect(confirm).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Finish voting" }));
  expect(confirm).toHaveBeenCalledExactlyOnceWith(hands, expect.any(Function));
  expect(h.accepted).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Ledger" }));
  const commit = confirm.mock.calls[0]![1];
  act(() => {
    commit();
    commit();
  });
  expect(h.accepted).toHaveBeenCalledExactlyOnceWith({
    type: "car-crash.count-completed",
    payload: {
      votes: Object.fromEntries(Array.from({ length: hands }, (_, i) => [i + 1, true])),
      result: { eliminate: hands > 5, seats: [4, 6], yesVotes: hands, eligibleVoters: 10 },
    },
  });
  expect(h.game()).toEqual(h.replay());
});

it("rejects an old collective count even if corrected hands have the same total", async () => {
  const user = userEvent.setup();
  const confirm = vi.fn<(count: number, commit: () => void) => void>();
  const h = mount("ledger", collectiveDecision(), false, confirm);
  await user.click(card(1));
  const finish = screen.getByRole("button", { name: "Finish voting" });
  await user.click(finish);
  expect(confirm).toHaveBeenCalledExactlyOnceWith(1, expect.any(Function));
  await user.click(card(1));
  await user.click(card(2));
  act(confirm.mock.calls[0]![1]);
  expect(h.accepted).not.toHaveBeenCalled();
  expect(h.game().carCrashVotes).toEqual({ 1: false, 2: true });
  await user.click(finish);
  act(confirm.mock.calls[1]![1]);
  expect(h.accepted).toHaveBeenCalledOnce();
  expect(h.game().carCrashVotes).toEqual({ 1: false, 2: true });
  expect(h.game()).toEqual(h.replay());
});

it("invalidates a count as soon as the host corrects a hand, before the next render", () => {
  const confirm = vi.fn<(count: number, commit: () => void) => void>();
  const h = mount("table", collectiveDecision(), false, confirm);
  fireEvent.click(screen.getByRole("button", { name: "Finish voting" }));
  const commit = confirm.mock.calls[0]![1];
  act(() => {
    fireEvent.click(card(3));
    commit();
  });
  expect(h.accepted).not.toHaveBeenCalled();
  expect(h.game().carCrashVotes).toEqual({ 3: true });
});

for (const view of ["table", "ledger"] as const) {
  describe(`${view} collective card actions through GameScreen`, () => {
    it("opens the recorded skip reason read-only even when later seat changes obscure it", async () => {
      const user = userEvent.setup();
      const h = mount(view, {
        ...collectiveDecision(),
        phase: "car-crash-skipped",
        ballotSkipReason: "nine-three-restricted",
        carCrashSeats: [4, 6, 8],
        carCrashVotes: undefined,
      });
      const before = h.game();
      const why = screen.getByRole("button", { name: "Why was this vote skipped?" });
      await user.click(why);
      expect(await screen.findByText(/With nine active/, { selector: "mark" })).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Close book" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(h.game()).toBe(before);
      expect(h.accepted).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "Begin night" }));
      expect(h.game().phase).toBe("night-mafia");
      expect(h.game()).toEqual(h.replay());
    });

    it("keeps a restored prohibited count locked and links its rule instead of a completion action", async () => {
      const user = userEvent.setup();
      const initial = collectiveDecision();
      const h = mount(view, { ...initial, carCrashSeats: initial.players.map((p) => p.seat) });
      expect(screen.queryByText(/All active players are tied/)).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Finish voting|Vote as|Begin night/ }),
      ).toBeNull();
      await user.click(screen.getByRole("button", { name: "Why was this vote skipped?" }));
      expect(
        await screen.findByText(/if every active player is tied/, { selector: "mark" }),
      ).toBeVisible();
      expect(h.accepted).not.toHaveBeenCalled();
      expect(h.game().carCrashVotes).toEqual({});
    });

    it("keeps preview read-only without vote controls or a completion action", () => {
      const h = mount(view, collectiveDecision(), true);
      expect(
        screen.queryByRole("button", { name: /Finish voting|Resolve car crash|Vote as/ }),
      ).toBeNull();
      expect(screen.queryByText("Correct transcription")).toBeNull();
      expect(h.accepted).not.toHaveBeenCalled();
      expect(h.game().carCrashVotes).toEqual({});
    });

    it("counts the first icon/name tap, toggles off/on, and preserves support feedback across views", async () => {
      const user = userEvent.setup();
      const h = mount(view);
      expect(h.game().phase).toBe("car-crash-decision");
      expect(h.game().carCrashVotes).toEqual({});
      const icon = view === "table" ? card(1).querySelector(".person-icon")! : card(1);
      await user.click(icon);
      expect(h.game().carCrashVotes).toEqual({ 1: true });
      expect(count()).toHaveTextContent("1 of 10 eliminate votes");
      expect(card(1)).toHaveAttribute("aria-pressed", "true");
      await user.click(card(1));
      expect(h.game().carCrashVotes).toEqual({ 1: false });
      expect(count()).toHaveTextContent("0 of 10 eliminate votes");
      expect(card(1)).toHaveAttribute("aria-pressed", "false");
      await user.click(screen.getByRole("button", { name: view === "table" ? "Ledger" : "Table" }));
      expect(card(1)).toHaveAttribute("aria-pressed", "false");
      await user.click(card(1));
      expect(h.game().carCrashVotes).toEqual({ 1: true });
      expect(card(1)).toHaveAttribute("aria-pressed", "true");
      expect(h.accepted).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "Finish voting" }));
      expect(h.accepted).toHaveBeenCalledExactlyOnceWith({
        type: "car-crash.count-completed",
        payload: {
          votes: { 1: true },
          result: { eliminate: false, seats: [4, 6], yesVotes: 1, eligibleVoters: 10 },
        },
      });
      expect(h.game()).toEqual(h.replay());
      expect(h.game().carCrashVotes?.[2]).toBeUndefined();
    });

    it("finishes a toggled-off count at zero without assigning the untouched voters", async () => {
      const user = userEvent.setup();
      const h = mount(view);
      await user.click(card(1));
      await user.click(card(1));
      expect(card(1)).toHaveAttribute("aria-pressed", "false");
      if (view === "ledger") expect(card(1).closest("tr")).not.toHaveClass("is-selected");
      expect(count()).toHaveTextContent("0 of 10 eliminate votes");
      await user.click(screen.getByRole("button", { name: "Finish voting" }));
      expect(h.game()).toMatchObject({
        phase: "car-crash-result",
        carCrashVotes: { 1: false },
        carCrashResult: { eliminate: false, yesVotes: 0, eligibleVoters: 10 },
      });
      expect(h.game().carCrashVotes?.[2]).toBeUndefined();
      expect(h.game()).toEqual(h.replay());
    });

    it.each([0, 5, 6])(
      "explicitly completes %i supporting card taps without fabricating other votes",
      async (hands) => {
        const user = userEvent.setup();
        const h = mount(view);
        expect(count()).toHaveTextContent(/^Eliminate-all vote/);
        expect(count()).toHaveTextContent("0 of 10 eliminate votes · 6 required");
        expect(
          screen.queryByRole("button", { name: /Resolve car crash|Next candidate/ }),
        ).toBeNull();
        const finish = screen.getByRole("button", { name: "Finish voting" });
        expect(finish).toBeEnabled();
        for (let seat = 1; seat <= hands; seat++) await user.click(card(seat));
        expect(h.game().phase).toBe("car-crash-decision");
        expect(h.accepted).not.toHaveBeenCalled();
        expect(finish).toBeEnabled();
        await user.click(finish);
        expect(h.game()).toMatchObject({
          phase: "car-crash-result",
          carCrashVotes: Object.fromEntries(
            Array.from({ length: hands }, (_, index) => [index + 1, true]),
          ),
          carCrashResult: { eliminate: hands > 5, yesVotes: hands, eligibleVoters: 10 },
        });
        expect(h.game()).toEqual(h.replay());
        expect(h.game().carCrashVotes?.[10]).toBeUndefined();
        if (hands === 0) {
          expect(h.accepted).toHaveBeenCalledExactlyOnceWith({
            type: "car-crash.count-completed",
            payload: {
              votes: {},
              result: { eliminate: false, seats: [4, 6], yesVotes: 0, eligibleVoters: 10 },
            },
          });
          await user.click(screen.getByRole("button", { name: "Continue" }));
          expect(h.game().phase).toBe("night-mafia");
          expect(h.game().players.every((player) => player.status === "active")).toBe(true);
        }
      },
    );

    it("corrects via taps only, keeps inactive voters disabled and roles private", async () => {
      const user = userEvent.setup();
      const initial = collectiveDecision();
      mount(view, {
        ...initial,
        players: initial.players.map((player) =>
          player.seat === 10 ? { ...player, status: "eliminated" } : player,
        ),
      });
      expect(card(10)).toBeDisabled();
      expect(screen.queryByText("Sheriff", { exact: true })).toBeNull();
      expect(screen.queryByText("Correct transcription")).toBeNull();
      expect(screen.queryByRole("combobox")).toBeNull();
      await user.click(card(1));
      expect(card(1)).toHaveAttribute("aria-pressed", "true");
      expect(count()).toHaveTextContent("1 of 9 eliminate votes · 5 required");
      await user.click(card(1));
      expect(card(1)).toHaveAttribute("aria-pressed", "false");
      expect(count()).toHaveTextContent("0 of 9 eliminate votes · 5 required");
      if (view === "ledger") expect(within(card(1)).getByText("Role hidden")).toBeInTheDocument();
    });
  });
}
