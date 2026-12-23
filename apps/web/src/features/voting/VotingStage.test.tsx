import { cancelDialog, swipeCard } from "../../test-card-gestures.js";
import { useState } from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  advanceSetupPhase,
  applyGameEvent,
  resolveVote,
  beginRoleDraw,
  completeCurrentTurn,
  completeRoleDraw,
  createGame,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
  nominate,
  selectVotingCandidate,
  startVoting,
} from "@mafia/game-domain";
import type { CanonicalGameEventDraft, GameState, PlayerInput } from "@mafia/game-domain";
import { I18nProvider, useMessages } from "../../i18n/I18nProvider.js";
import { votingMessages } from "../../i18n/messages/voting.js";
import { BallotConfirmation } from "../atlas/BallotConfirmation.js";
import { VotingStage } from "./VotingStage.js";
import { GameUtilityPanels } from "../game/GameUtilityPanels.js";
import { FederationDisciplineControls } from "../game/FederationDisciplineControls.js";
import { expectServerAcceptsEvent } from "../../test-game-event-contract.js";
import { namedProfiles, renderWithProfiles } from "../../test-player-directory.js";

const render = (ui: Parameters<typeof renderWithProfiles>[0]) =>
  renderWithProfiles(ui, namedProfiles("p-"));

const votingGame = (): GameState => {
  const players: PlayerInput[] = Array.from({ length: 10 }, (_, index) => ({
    id: `p-${index + 1}`,
    seat: index + 1,
  }));
  let setup = beginRoleDraw(createSetup(players), createSeededRandom(9));
  for (let seat = 1; seat <= 10; seat += 1) setup = drawRoleForSeat(setup, seat);
  let game = createGame(completeRoleDraw(setup));
  while (game.phase !== "day") game = advanceSetupPhase(game);
  game = nominate(game, 1, 4);
  game = completeCurrentTurn(game);
  game = nominate(game, 2, 6);
  return startVoting(game);
};

const Harness = ({
  onResolved,
  showUtilities = false,
}: {
  onResolved: (game: GameState, seats: readonly number[]) => void;
  showUtilities?: boolean;
}) => {
  const [game, setGame] = useState(votingGame);
  return (
    <>
      <VotingStage
        game={game}
        onGameChange={setGame}
        onResolved={onResolved}
        onEvent={() => undefined}
      />
      {showUtilities ? (
        <GameUtilityPanels
          game={game}
          onSelectVotingCandidate={(seat) =>
            setGame((current) => selectVotingCandidate(current, seat))
          }
        />
      ) : null}
    </>
  );
};

const federationVotingGame = (nominees = [4, 6]): GameState => {
  const players = Array.from({ length: 10 }, (_, index) => ({
    id: `p-${index + 1}`,
    seat: index + 1,
  }));
  let setup = beginRoleDraw(createSetup(players), createSeededRandom(9));
  for (let seat = 1; seat <= 10; seat += 1) setup = drawRoleForSeat(setup, seat);
  let game = createGame(completeRoleDraw(setup));
  while (game.phase !== "day") game = advanceSetupPhase(game);
  for (const [index, seat] of nominees.entries()) {
    game = nominate(game, index + 1, seat);
    if (index < nominees.length - 1) game = completeCurrentTurn(game);
  }
  return startVoting(game);
};

it("retains nominee markers while moving candidate emphasis independently of voters", async () => {
  const user = userEvent.setup();
  const { container } = render(<Harness onResolved={vi.fn()} />);
  const card = (seat: number) =>
    container.querySelector(`.seat-anchor[data-seat="${seat}"] > .player-seat`)!;
  expect(card(4).querySelector(".card-nomination-symbol")).not.toBeNull();
  expect(card(6).querySelector(".card-nomination-symbol")).not.toBeNull();
  expect(card(4)).toHaveClass("is-voting-candidate");
  expect(card(4)).not.toHaveClass("is-current");
  await user.click(card(1));
  expect(card(1)).toHaveClass("is-current");
  expect(card(1).querySelector(".state-badge")).toHaveTextContent("4");
  await user.click(screen.getByRole("button", { name: "Next candidate" }));
  expect(card(4)).not.toHaveClass("is-voting-candidate");
  expect(card(6)).toHaveClass("is-voting-candidate");
  expect(card(4).querySelector(".card-nomination-symbol")).not.toBeNull();
  expect(card(1).querySelector(".state-badge")).toHaveTextContent("4");
});

const stoppedFederationBallot = (initial: GameState, votes: Record<number, number>): GameState => {
  let game = applyGameEvent(initial, { type: "voting.order-announced", payload: {} });
  game = applyGameEvent(game, { type: "voting.order-announced", payload: {} });
  for (const [index, candidateSeat] of game.turnOrder.entries()) {
    game = applyGameEvent(game, { type: "voting.candidate-mentioned", payload: { candidateSeat } });
    game = applyGameEvent(game, { type: "voting.candidate-mentioned", payload: { candidateSeat } });
    for (const [voter, candidate] of Object.entries(votes)) {
      if (candidate === candidateSeat && game.voteAssignments[Number(voter)] === undefined)
        game = applyGameEvent(game, {
          type: "vote.accepted",
          payload: { voterSeat: Number(voter), candidateSeat },
        });
    }
    game = applyGameEvent(game, { type: "voting.candidate-stopped", payload: { candidateSeat } });
    if (index < game.turnOrder.length - 1)
      game = applyGameEvent(game, {
        type: "voting.live-advanced",
        payload: { candidateSeat: game.turnOrder[index + 1]! },
      });
  }
  return game;
};

const repeatedFederationBallot = (initial: GameState, votes: Record<number, number>): GameState => {
  let game = stoppedFederationBallot(initial, votes);
  game = applyGameEvent(game, {
    type: "voting.resolved",
    payload: { voteAssignments: votes, result: resolveVote(game) },
  });
  while (game.phase === "car-crash") game = completeCurrentTurn(game);
  return stoppedFederationBallot(game, votes);
};

const FederationHarness = ({
  initial = federationVotingGame(),
  onAccepted = () => undefined,
}: {
  initial?: GameState;
  onAccepted?: (event: CanonicalGameEventDraft) => void;
}) => {
  const [game, setGame] = useState(initial);
  const [rulesOpen, setRulesOpen] = useState(false);
  const { t } = useMessages(votingMessages);
  const submit = (event: CanonicalGameEventDraft) => {
    onAccepted(event);
    setGame((current) => applyGameEvent(current, event));
  };
  return (
    <>
      <output data-testid="federation-state">{JSON.stringify(game)}</output>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={rulesOpen}
        onClick={() => setRulesOpen(true)}
      >
        {t("ballotRulesLabel")}
      </button>
      <FederationDisciplineControls
        game={game}
        request={null}
        rulesOpen={rulesOpen}
        onComplete={() => setRulesOpen(false)}
        onGameChange={setGame}
        onEvent={() => undefined}
        onAcceptedEvent={submit}
      />
      <VotingStage
        game={game}
        onGameChange={setGame}
        onResolved={() => undefined}
        onEvent={() => undefined}
        onAcceptedEvent={submit}
        onFoul={() => undefined}
      />
      <GameUtilityPanels
        game={game}
        onSelectVotingCandidate={(seat) =>
          submit({ type: "voting.candidate-selected", payload: { candidateSeat: seat } })
        }
      />
    </>
  );
};

const collectiveCard = (seat: number) =>
  screen.getByRole("button", { name: `Vote as Player ${seat} to eliminate all car-crash players` });

const federationState = (): GameState =>
  JSON.parse(screen.getByTestId("federation-state").textContent!) as GameState;

const delayedBallot = (initial = federationVotingGame()) => {
  const confirm = vi.fn<(count: number, commit: () => void) => void>();
  const accepted = vi.fn();
  const { unmount } = render(
    <BallotConfirmation.Provider value={confirm}>
      <FederationHarness initial={initial} onAccepted={accepted} />
    </BallotConfirmation.Provider>,
  );
  return { confirm, accepted, unmount };
};

const readRuling = async (label: string, chapter: string, sentence: string) => {
  const user = userEvent.setup();
  const why = screen.getByRole("button", { name: label });
  expect(why).toHaveAttribute("title", label);
  expect(why).toHaveAttribute("aria-haspopup", "dialog");
  expect(screen.queryByRole("dialog")).toBeNull();
  why.focus();
  await user.keyboard("{Enter}");
  const mark = await screen.findByText(sentence, { selector: "mark" });
  expect(mark.closest(".rs-body")).toHaveAttribute("data-reading-key", chapter);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveAccessibleDescription(sentence);
  expect(dialog.querySelectorAll("mark")).toHaveLength(1);
  cancelDialog(dialog);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(why).toBeEnabled();
};

describe("Federation voting", () => {
  it("confirms the displayed count before selecting the next candidate once", async () => {
    const user = userEvent.setup();
    const { confirm, accepted } = delayedBallot();
    await user.click(screen.getByRole("button", { name: "Vote as Player 1 for Player 4" }));
    expect(confirm).not.toHaveBeenCalled();
    accepted.mockClear();
    await user.click(screen.getByRole("button", { name: "Next candidate" }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(1, expect.any(Function));
    expect(accepted).not.toHaveBeenCalled();
    expect(federationState().voteAssignments).toEqual({ 1: 4 });
    const status = screen.getByRole("status", { name: "Voting candidate" });
    expect(status).toHaveTextContent("Selecting #6 auto-assigns 9 votes");
    // Atlas ignores another tap while announcing the first request.
    await user.click(screen.getByRole("button", { name: "Next candidate" }));
    const commit = confirm.mock.calls[0]![1];
    act(() => {
      commit();
      commit();
    });
    expect(accepted).toHaveBeenCalledExactlyOnceWith({
      type: "voting.candidate-selected",
      payload: { candidateSeat: 6 },
    });
    expect(federationState().voteAssignments[10]).toBe(6);
    expect(status).not.toHaveTextContent("auto-assigns");
  });

  it("keeps corrections usable after a missing count and rejects a late equal total", async () => {
    const user = userEvent.setup();
    const { confirm, accepted, unmount } = delayedBallot();
    const next = screen.getByRole("button", { name: "Next candidate" });
    await user.click(screen.getByRole("button", { name: "Vote as Player 1 for Player 4" }));
    await user.click(next);
    await user.click(screen.getByRole("button", { name: "Player 1 voted for seat 4" }));
    await user.click(screen.getByRole("button", { name: "Vote as Player 2 for Player 4" }));
    accepted.mockClear();
    act(confirm.mock.calls[0]![1]);
    expect(accepted).not.toHaveBeenCalled();
    expect(federationState().voteAssignments).toEqual({ 2: 4 });
    expect(confirm).toHaveBeenCalledOnce();
    await user.click(next);
    expect(confirm).toHaveBeenCalledTimes(2);
    unmount();
    act(confirm.mock.calls[1]![1]);
    expect(accepted).not.toHaveBeenCalled();
  });

  it("rejects a pending zero count in the same turn as a voter tap", () => {
    const { confirm, accepted } = delayedBallot();
    fireEvent.click(screen.getByRole("button", { name: "Next candidate" }));
    expect(confirm).toHaveBeenCalledExactlyOnceWith(0, expect.any(Function));
    const commit = confirm.mock.calls[0]![1];
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Vote as Player 1 for Player 4" }));
      commit();
    });
    expect(accepted).toHaveBeenCalledExactlyOnceWith({
      type: "vote.recorded",
      payload: { voterSeat: 1, candidateSeat: 4 },
    });
  });

  it("only finishes a complete ballot after the current candidate's count ends", async () => {
    const user = userEvent.setup();
    let game = federationVotingGame();
    for (let voterSeat = 1; voterSeat <= 6; voterSeat++) {
      game = applyGameEvent(game, {
        type: "vote.recorded",
        payload: { voterSeat, candidateSeat: 4 },
      });
    }
    game = applyGameEvent(game, {
      type: "voting.candidate-selected",
      payload: { candidateSeat: 6 },
    });
    const { confirm, accepted } = delayedBallot(game);
    const finish = screen.getByRole("button", { name: "Finish voting" });
    await user.click(finish);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(4, expect.any(Function));
    expect(accepted).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Player 10 voted for seat 6" }));
    expect(resolveVote(federationState())).toMatchObject({ kind: "winner", seats: [4] });
    expect(finish).toBeDisabled();
    await user.click(finish);
    expect(confirm).toHaveBeenCalledOnce();
    act(confirm.mock.calls[0]![1]);
    expect(federationState().voteAssignments[10]).toBeUndefined();

    await user.click(screen.getByRole("button", { name: "Vote as Player 10 for Player 6" }));
    await user.click(finish);
    await user.click(screen.getByRole("button", { name: "#4 Player 4" }));
    accepted.mockClear();
    act(confirm.mock.calls[1]![1]);
    expect(accepted).not.toHaveBeenCalled();
    await user.click(finish);
    expect(confirm).toHaveBeenLastCalledWith(6, expect.any(Function));
    expect(accepted).not.toHaveBeenCalled();
    const commit = confirm.mock.calls[2]![1];
    act(() => {
      commit();
      commit();
    });
    expect(accepted).toHaveBeenCalledExactlyOnceWith({
      type: "voting.resolved",
      payload: { voteAssignments: game.voteAssignments, result: resolveVote(game) },
    });
    expect(federationState().phase).toBe("goodbye-speech");
  });

  it("moves daytime-active voter emphasis with the selected candidate without changing votes", async () => {
    const user = userEvent.setup();
    render(<FederationHarness initial={federationVotingGame([4, 6, 8])} />);
    const first = screen.getByRole("button", { name: "Vote as Player 1 for Player 4" });
    const second = screen.getByRole("button", { name: "Vote as Player 2 for Player 4" });
    await user.click(first);
    expect(first).toHaveClass("is-current", "is-voted");
    expect(first).not.toHaveAttribute("aria-current");
    expect(second).not.toHaveClass("is-current", "is-voted");
    await user.click(screen.getByRole("button", { name: "Next candidate" }));
    expect(first).toHaveClass("is-voted");
    expect(first).not.toHaveClass("is-current");
    await user.click(second);
    expect(second).toHaveClass("is-current", "is-voted");
    const assignments = federationState().voteAssignments;
    expect(assignments).toEqual({ 1: 4, 2: 6 });
    const order = screen.getByRole("region", { name: "Voting order" });
    await user.click(within(order).getByRole("button", { name: "#4 Player 4" }));
    expect(federationState().voteAssignments).toEqual(assignments);
    expect(first).toHaveClass("is-current");
    expect(second).not.toHaveClass("is-current");
    expect(second).toHaveClass("is-voted");
    await user.click(first);
    expect(first).not.toHaveClass("is-current", "is-voted");
    expect(federationState().voteAssignments).toEqual({ 2: 6 });
  });

  it.each([
    ["en", "Rules", "Dispute count", "Dispute reason"],
    ["ru", "Правила", "Оспорить подсчёт", "Причина спора"],
  ] as const)(
    "keeps %s review drafts accessible across native cancel dismissal",
    async (locale, label, dispute, reason) => {
      const user = userEvent.setup();
      render(
        <I18nProvider locale={locale}>
          <FederationHarness />
        </I18nProvider>,
      );
      const toggle = screen.getByRole("button", { name: label });
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      toggle.focus();
      await user.keyboard("{Enter}");
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      cancelDialog(screen.getByRole("dialog"));
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      await user.click(toggle);
      const sheet = screen.getByRole("dialog", { name: label });
      await user.click(within(sheet).getByText(dispute));
      await user.type(within(sheet).getByLabelText(reason), "Recorded draft");
      cancelDialog(screen.getByRole("dialog"));
      expect(sheet).not.toBeVisible();
      await user.click(toggle);
      expect(sheet).toBeVisible();
      expect(within(sheet).getByLabelText(reason)).toHaveValue("Recorded draft");
    },
  );

  it("allows a host-recorded count to be disputed without announcement clicks", async () => {
    const user = userEvent.setup();
    render(<FederationHarness />);
    await user.click(screen.getByRole("button", { name: "Vote as Player 1 for Player 4" }));
    await user.click(screen.getByRole("button", { name: "Rules" }));
    await user.click(screen.getByText("Dispute count"));
    await user.type(screen.getByLabelText("Dispute reason"), "Count contested");
    const pause = screen.getByRole("button", { name: "Pause voting for review" });
    expect(pause).toBeEnabled();
    await user.click(pause);
    expect(federationState().ballot?.dispute?.candidateSeat).toBe(4);
  });

  it("uses the canonical federation resolver even without the accepted-event callback", async () => {
    const user = userEvent.setup();
    const game = stoppedFederationBallot(federationVotingGame(), {
      1: 4,
      2: 4,
      3: 4,
      4: 4,
      5: 4,
      6: 4,
      7: 6,
      8: 6,
      9: 6,
      10: 6,
    });
    const onGameChange = vi.fn();
    const onResolved = vi.fn();
    render(
      <VotingStage
        game={game}
        onGameChange={onGameChange}
        onResolved={onResolved}
        onEvent={() => undefined}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Finish voting" }));
    expect(onResolved).not.toHaveBeenCalled();
    expect(onGameChange.mock.calls[0]?.[0]).toMatchObject({
      phase: "goodbye-speech",
      goodbyeSeats: [4],
    });
  });

  it("links disciplinary cancellation to the rule rather than presenting a generic host skip", async () => {
    const game = applyGameEvent(federationVotingGame(), {
      type: "discipline.removal-observed",
      payload: {
        seat: 1,
        stage: "open-voting",
        rule: "6.2.1",
        reason: "Judge observed violation",
        checkInProgress: false,
      },
    });
    render(<FederationHarness initial={game} />);
    expect(federationState().phase).toBe("voting-cancelled");
    expect(screen.getByText("Voting cancelled")).toBeVisible();
    expect(screen.queryByText(/A disciplinary removal cancels/)).toBeNull();
    expect(screen.queryByText("Voting was skipped by the host.")).toBeNull();
    const before = federationState();
    await readRuling(
      "Why was voting cancelled?",
      "discipline",
      "Removal may cancel the current or next eligible ballot — not a series of future ballots.",
    );
    expect(federationState()).toEqual(before);
    expect(screen.getByRole("button", { name: "Begin night" })).toBeEnabled();
  });

  it.each(["nine-three", "later-five"])(
    "permits a lift only at valid rule boundaries (%s)",
    async (kind) => {
      const nominees = kind === "nine-three" ? [4, 6, 8] : [4, 6, 7, 8, 9];
      const initial = federationVotingGame(nominees);
      const active = kind === "nine-three" ? 9 : 10;
      const game: GameState = {
        ...initial,
        day: 3,
        completedGameNights: 3,
        sheriffChecksPerformed: 2,
        players: initial.players.map((p) =>
          active === 9 && p.seat === 10 ? { ...p, status: "eliminated" } : p,
        ),
      };
      const votes = Object.fromEntries(
        Array.from({ length: active }, (_, index) => [
          index + 1,
          nominees[Math.floor(index / (active / nominees.length))]!,
        ]),
      );
      const repeated = repeatedFederationBallot(game, votes);
      const decision = applyGameEvent(repeated, {
        type: "voting.resolved",
        payload: { voteAssignments: votes, result: resolveVote(repeated) },
      });
      render(<FederationHarness initial={decision} />);
      expect(federationState().phase).toBe("car-crash-decision");
      expect(collectiveCard(1)).toBeEnabled();
      const before = federationState();
      await readRuling(
        "How many votes are needed?",
        "ties",
        "Eliminating all tied candidates requires more than half of eligible voters.",
      );
      expect(federationState()).toEqual(before);
      expect(screen.getByRole("button", { name: "Finish voting" })).toBeEnabled();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it.each([0, 2, 5, 6])(
    "explicitly completes a permitted collective count with %i hands, preserving unknown votes",
    async (count) => {
      const user = userEvent.setup();
      const votes = Object.fromEntries(
        Array.from({ length: 10 }, (_, index) => [index + 1, index < 5 ? 4 : 6]),
      );
      const repeated = repeatedFederationBallot(federationVotingGame(), votes);
      const decision = applyGameEvent(repeated, {
        type: "voting.resolved",
        payload: { voteAssignments: votes, result: resolveVote(repeated) },
      });
      const events = vi.fn();
      render(<FederationHarness initial={decision} onAccepted={events} />);
      expect(screen.queryByRole("button", { name: "Skip voting" })).toBeNull();
      expect(screen.getByRole("button", { name: "Finish voting" })).toBeEnabled();
      for (let seat = 1; seat <= count; seat += 1) {
        await user.click(collectiveCard(seat));
        expect(screen.getByRole("button", { name: "Finish voting" })).toBeEnabled();
      }
      const recorded = Object.fromEntries(
        Array.from({ length: count }, (_, index) => [index + 1, true]),
      );
      expect(federationState().carCrashVotes).toEqual(recorded);
      await user.click(screen.getByRole("button", { name: "Finish voting" }));
      expect(federationState().phase).toBe("car-crash-result");
      expect(federationState().carCrashVotes).toEqual(recorded);
      expect(federationState().carCrashResult?.eliminate).toBe(count > 5);
      expect(events).toHaveBeenLastCalledWith({
        type: "car-crash.count-completed",
        payload: {
          votes: recorded,
          result: { eliminate: count > 5, seats: [4, 6], yesVotes: count, eligibleVoters: 10 },
        },
      });
      await expectServerAcceptsEvent(decision, events.mock.lastCall![0]);
      if (count <= 5) {
        await user.click(screen.getByRole("button", { name: "Continue" }));
        expect(federationState().phase).toBe("night-mafia");
        expect(federationState().players.every((p) => p.status === "active")).toBe(true);
      }
    },
  );

  it("explains the zero-round five-way restriction after a complete repeat-vote journey", async () => {
    const user = userEvent.setup();
    const nominees = [4, 6, 7, 8, 9];
    const votes = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [index + 1, nominees[Math.floor(index / 2)]!]),
    );
    const game = repeatedFederationBallot(federationVotingGame(nominees), votes);
    render(<FederationHarness initial={game} />);
    await user.click(screen.getByRole("button", { name: "Finish voting" }));
    expect(federationState().phase).toBe("car-crash-skipped");
    expect(federationState().ballotSkipReason).toBe("zero-round-five");
    expect(screen.getByText("Eliminate-all vote skipped")).toBeVisible();
    expect(screen.queryByText(/Five players tied again|All active players are tied/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Finish voting" })).toBeNull();
    await readRuling(
      "Why was this vote skipped?",
      "ties",
      "A repeated five-way tie on round zero proceeds to night.",
    );
    expect(screen.getByRole("button", { name: "Begin night" })).toBeEnabled();
  });

  it.each([
    [2, 2],
    [3, 1],
    [1, 0],
  ])(
    "explains the nine/three AND gate without exposing private counters (%i nights, %i checks)",
    async (nights, checks) => {
      const initial = federationVotingGame([4, 6, 8]);
      const game: GameState = {
        ...initial,
        day: nights,
        completedGameNights: nights,
        sheriffChecksPerformed: checks,
        players: initial.players.map((p) => (p.seat === 10 ? { ...p, status: "eliminated" } : p)),
      };
      const votes = Object.fromEntries(
        Array.from({ length: 9 }, (_, index) => [index + 1, [4, 6, 8][Math.floor(index / 3)]!]),
      );
      const repeated = repeatedFederationBallot(game, votes);
      const skipped = applyGameEvent(repeated, {
        type: "voting.resolved",
        payload: { voteAssignments: votes, result: resolveVote(repeated) },
      });
      render(<FederationHarness initial={skipped} />);
      expect(screen.queryByText(/Three tied players with nine active/)).toBeNull();
      await readRuling(
        "Why was this vote skipped?",
        "ties",
        "With nine active and three repeatedly tied, a lift needs completed game night three AND two actual Sheriff checks.",
      );
      expect(screen.queryByText(/Checks performed:|Sheriff result|Sheriff target/)).toBeNull();
    },
  );
  it("permits nine/three lift only after both boundaries, with a strict majority", async () => {
    const user = userEvent.setup();
    const initial = federationVotingGame([4, 6, 8]);
    const game: GameState = {
      ...initial,
      day: 3,
      completedGameNights: 3,
      sheriffChecksPerformed: 2,
      players: initial.players.map((p) => (p.seat === 10 ? { ...p, status: "eliminated" } : p)),
    };
    const votes = Object.fromEntries(
      Array.from({ length: 9 }, (_, index) => [index + 1, [4, 6, 8][Math.floor(index / 3)]!]),
    );
    render(<FederationHarness initial={repeatedFederationBallot(game, votes)} />);
    await user.click(screen.getByRole("button", { name: "Finish voting" }));
    expect(federationState().phase).toBe("car-crash-decision");
    expect(screen.queryByText(/Checks performed:|Sheriff result|Sheriff target/)).toBeNull();
    for (let seat = 1; seat <= 4; seat += 1) await user.click(collectiveCard(seat));
    expect(screen.getByRole("button", { name: "Finish voting" })).toBeEnabled();
    await user.click(collectiveCard(5));
    await user.click(screen.getByRole("button", { name: "Finish voting" }));
    expect(federationState().carCrashResult).toEqual({
      eliminate: true,
      seats: [4, 6, 8],
      yesVotes: 5,
      eligibleVoters: 9,
    });
    expect(Object.keys(federationState().carCrashVotes!)).toHaveLength(5);
  });

  it("permits a later five-way repeated tie rather than applying the zero-round restriction", async () => {
    const user = userEvent.setup();
    const nominees = [4, 6, 7, 8, 9];
    const votes = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [index + 1, nominees[Math.floor(index / 2)]!]),
    );
    const initial = { ...federationVotingGame(nominees), day: 2, completedGameNights: 2 };
    render(<FederationHarness initial={repeatedFederationBallot(initial, votes)} />);
    await user.click(screen.getByRole("button", { name: "Finish voting" }));
    expect(federationState().phase).toBe("car-crash-decision");
    expect(screen.getByRole("button", { name: "Finish voting" })).toBeEnabled();
    expect(screen.queryByText(/Five players tied again on the zero round/)).toBeNull();
  });

  it("retains nomination order for a shrinking tie instead of starting a collective lift", async () => {
    const user = userEvent.setup();
    const nominees = [4, 6, 7, 8, 9];
    const votes = Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => [index + 1, nominees[Math.floor(index / 2)]!]),
    );
    let game = stoppedFederationBallot(federationVotingGame(nominees), votes);
    game = applyGameEvent(game, {
      type: "voting.resolved",
      payload: { voteAssignments: votes, result: resolveVote(game) },
    });
    while (game.phase === "car-crash") game = completeCurrentTurn(game);
    const shrinkingVotes = { 1: 4, 2: 4, 3: 4, 4: 6, 5: 6, 6: 6, 7: 7, 8: 7, 9: 7, 10: 8 };
    render(<FederationHarness initial={stoppedFederationBallot(game, shrinkingVotes)} />);
    await user.click(screen.getByRole("button", { name: "Finish voting" }));
    expect(federationState().phase).toBe("car-crash");
    expect(federationState().turnOrder).toEqual([4, 6, 7]);
    expect(screen.queryByRole("button", { name: "Finish voting" })).toBeNull();
  });

  it("requires all votes even after a decisive lead and keeps Finish in place during correction", async () => {
    const user = userEvent.setup();
    let game = federationVotingGame();
    const drafts: CanonicalGameEventDraft[] = [
      { type: "voting.order-announced", payload: {} },
      { type: "voting.order-announced", payload: {} },
      { type: "voting.candidate-mentioned", payload: { candidateSeat: 4 } },
      { type: "voting.candidate-mentioned", payload: { candidateSeat: 4 } },
    ];
    for (const event of drafts) game = applyGameEvent(game, event);
    for (let voterSeat = 1; voterSeat <= 6; voterSeat += 1)
      game = applyGameEvent(game, {
        type: "vote.accepted",
        payload: { voterSeat, candidateSeat: 4 },
      });
    const events = vi.fn();
    render(<FederationHarness initial={game} onAccepted={events} />);
    expect(screen.queryByRole("button", { name: "Finish voting" })).toBeNull();
    const advance = screen.getByRole("button", { name: "Next candidate" });
    await user.click(screen.getByRole("button", { name: "Player 1 voted for seat 4" }));
    expect(advance).toHaveTextContent("Next candidate");
    await user.click(screen.getByRole("button", { name: "Vote as Player 1 for Player 4" }));
    expect(screen.getByRole("button", { name: "Next candidate" })).toBe(advance);
    expect(federationState().voteAssignments[7]).toBeUndefined();
    await user.click(advance);
    expect(federationState().phase).toBe("voting");
    expect(screen.queryByRole("button", { name: "Next candidate" })).toBeNull();
    expect(screen.getByRole("button", { name: "Finish voting" })).toBe(advance);
    await user.click(screen.getByRole("button", { name: "Player 10 voted for seat 6" }));
    expect(screen.getByRole("button", { name: "Finish voting" })).toBe(advance);
    expect(advance).toBeDisabled();
    events.mockClear();
    await user.click(advance);
    expect(events).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Vote as Player 10 for Player 6" }));
    const votes = { 1: 4, 2: 4, 3: 4, 4: 4, 5: 4, 6: 4, 7: 6, 8: 6, 9: 6, 10: 6 };
    expect(advance).toBeEnabled();
    await user.click(advance);
    expect(federationState().phase).toBe("goodbye-speech");
    expect(federationState().voteAssignments).toEqual(votes);
    expect(events).toHaveBeenLastCalledWith({
      type: "voting.resolved",
      payload: {
        voteAssignments: votes,
        result: { kind: "winner", seats: [4], totals: { 4: 6, 6: 4 } },
      },
    });
  });

  it("does not offer early close for a merely leading STOPped candidate", async () => {
    let game = federationVotingGame();
    const drafts: CanonicalGameEventDraft[] = [
      { type: "voting.order-announced", payload: {} },
      { type: "voting.order-announced", payload: {} },
      { type: "voting.candidate-mentioned", payload: { candidateSeat: 4 } },
      { type: "voting.candidate-mentioned", payload: { candidateSeat: 4 } },
    ];
    for (const event of drafts) game = applyGameEvent(game, event);
    for (let voterSeat = 1; voterSeat <= 5; voterSeat += 1)
      game = applyGameEvent(game, {
        type: "vote.accepted",
        payload: { voterSeat, candidateSeat: 4 },
      });
    game = applyGameEvent(game, {
      type: "voting.candidate-stopped",
      payload: { candidateSeat: 4 },
    });
    render(<FederationHarness initial={game} />);
    expect(screen.queryByRole("button", { name: "Close determined result" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Finish voting" })).toBeNull();
    expect(screen.getByRole("button", { name: "Next candidate" })).toBeEnabled();
  });

  it("freezes a disputed count through restoration until an acknowledged external-review final ruling", async () => {
    const user = userEvent.setup();
    let game = federationVotingGame();
    const drafts: CanonicalGameEventDraft[] = [
      { type: "voting.order-announced", payload: {} },
      { type: "voting.order-announced", payload: {} },
      { type: "voting.candidate-mentioned", payload: { candidateSeat: 4 } },
      { type: "voting.candidate-mentioned", payload: { candidateSeat: 4 } },
      { type: "vote.accepted", payload: { voterSeat: 1, candidateSeat: 4 } },
    ];
    for (const event of drafts) game = applyGameEvent(game, event);
    const events = vi.fn();
    const { rerender } = render(<FederationHarness initial={game} onAccepted={events} />);
    await user.click(screen.getByRole("button", { name: "Rules" }));
    await user.click(screen.getByText("Dispute count"));
    expect(screen.getByRole("button", { name: "Pause voting for review" })).toBeDisabled();
    await user.type(screen.getByLabelText("Dispute reason"), "Count contested");
    await user.click(screen.getByRole("button", { name: "Pause voting for review" }));
    expect(federationState().ballot?.dispute).toEqual({
      candidateSeat: 4,
      reason: "Count contested",
    });
    const paused = JSON.parse(JSON.stringify(federationState())) as GameState;
    rerender(<FederationHarness key="restored" initial={paused} onAccepted={events} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Voting paused — technical dispute");

    expect(screen.getByRole("button", { name: "Next candidate" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Finish voting" })).toBeNull();
    expect(screen.getByRole("button", { name: "#6 Player 6" })).toBeDisabled();
    const pausedCard = screen.getByRole("button", { name: "Vote as Player 2 for Player 4" });
    expect(pausedCard).toHaveAttribute("aria-disabled", "true");
    expect(pausedCard).not.toHaveAttribute("aria-keyshortcuts");
    const beforeTap = federationState();
    await user.click(pausedCard);
    expect(federationState()).toEqual(beforeTap);
    await user.click(screen.getByRole("button", { name: "Rules" }));
    await user.selectOptions(screen.getByLabelText("Reviewed vote for #1 · Player 1"), "6");
    await user.type(screen.getByLabelText("Final ruling reason"), "Recording confirms seat six");
    const rule = screen.getByRole("button", { name: "Accept final reviewed count" });
    expect(rule).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "I reviewed the external recording" }));
    await user.click(rule);
    expect(federationState().voteAssignments).toEqual({ 1: 6 });
    expect(federationState().ballot?.dispute).toBeUndefined();
    expect(federationState().ballot?.finalRuling).toEqual({
      candidateSeat: 4,
      reason: "Recording confirms seat six",
      externalReviewAcknowledged: true,
    });
    expect(screen.getByRole("button", { name: "Next candidate" })).toBeEnabled();
    expect(
      screen.getByText(
        "Reviewed ruling is final for ordinary appeals. Clerical correction remains separate.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByText("Dispute count"));
    expect(screen.getByRole("button", { name: "Pause voting for review" })).toBeDisabled();
    expect(events).toHaveBeenCalledWith({
      type: "voting.count-ruled",
      payload: {
        voteAssignments: { 1: 6 },
        externalReviewAcknowledged: true,
        reason: "Recording confirms seat six",
      },
    });
  });

  it("requires a reasoned transcription correction without recasting or moving the live cursor", async () => {
    const user = userEvent.setup();
    let game = federationVotingGame();
    const drafts: CanonicalGameEventDraft[] = [
      { type: "voting.order-announced", payload: {} },
      { type: "voting.order-announced", payload: {} },
      { type: "voting.candidate-mentioned", payload: { candidateSeat: 4 } },
      { type: "voting.candidate-mentioned", payload: { candidateSeat: 4 } },
      { type: "vote.accepted", payload: { voterSeat: 1, candidateSeat: 4 } },
      { type: "voting.candidate-stopped", payload: { candidateSeat: 4 } },
      { type: "voting.live-advanced", payload: { candidateSeat: 6 } },
    ];
    for (const event of drafts) game = applyGameEvent(game, event);
    const events = vi.fn();
    render(<FederationHarness initial={game} onAccepted={events} />);
    await user.click(screen.getByRole("button", { name: "Rules" }));
    await user.click(screen.getByText("Correct transcription"));
    expect(screen.getByRole("button", { name: "Apply transcription correction" })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("Corrected vote"), "6");
    await user.type(screen.getByLabelText("Correction reason"), "Wrong seat entered");
    await user.click(screen.getByRole("button", { name: "Apply transcription correction" }));
    expect(federationState().voteAssignments).toEqual({ 1: 6 });
    expect(federationState().currentTurnIndex).toBe(1);
    expect(federationState().ballot?.mention).toBe(0);
    expect(events).toHaveBeenCalledWith({
      type: "vote.corrected",
      payload: { voterSeat: 1, candidateSeat: 6, reason: "Wrong seat entered" },
    });
    await user.selectOptions(screen.getByLabelText("Corrected vote"), "unassigned");
    await user.type(screen.getByLabelText("Correction reason"), "Duplicate entry");
    await user.click(screen.getByRole("button", { name: "Apply transcription correction" }));
    expect(federationState().voteAssignments).toEqual({});
  });

  it("keeps a cleared last vote unresolved across restore until explicit row reselection", async () => {
    const user = userEvent.setup();
    const events = vi.fn();
    const { rerender } = render(<FederationHarness onAccepted={events} />);
    for (let seat = 1; seat <= 5; seat++) {
      await user.click(screen.getByRole("button", { name: `Vote as Player ${seat} for Player 4` }));
    }
    const advance = screen.getByRole("button", { name: "Next candidate" });
    await user.click(advance);
    expect(screen.getByRole("button", { name: "Finish voting" })).toBe(advance);
    await user.click(screen.getByRole("button", { name: "Player 10 voted for seat 6" }));
    expect(advance).toBeDisabled();
    const corrected = federationState();
    expect(corrected.voteAssignments[10]).toBeUndefined();
    events.mockClear();
    rerender(<FederationHarness key="restored" initial={corrected} onAccepted={events} />);
    expect(federationState()).toEqual(corrected);
    expect(events).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Finish voting" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Next candidate" })).toBeNull();

    const last = screen.getByRole("button", { name: "#6 Player 6" });
    expect(last).toHaveAttribute("aria-pressed", "true");
    await user.click(last);
    expect(events).toHaveBeenCalledExactlyOnceWith({
      type: "voting.candidate-selected",
      payload: { candidateSeat: 6 },
    });
    expect(federationState().voteAssignments[10]).toBe(6);
    expect(screen.getByRole("button", { name: "Finish voting" })).toBeEnabled();
  });

  it("records and corrects votes with direct taps and deliberate final-candidate selection", async () => {
    const user = userEvent.setup();
    const events = vi.fn();
    render(<FederationHarness onAccepted={events} />);
    expect(screen.queryByRole("button", { name: "Skip voting" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Announce full order|Mention candidate|STOP/ }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Next candidate" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Vote as Player 1 for Player 4" }));
    const accepted = screen.getByRole("button", { name: "Player 1 voted for seat 4" });
    await user.click(accepted);
    expect(federationState().voteAssignments).toEqual({});
    await user.click(screen.getByRole("button", { name: "Vote as Player 1 for Player 4" }));
    await user.click(screen.getByRole("button", { name: "Next candidate" }));
    expect(Object.keys(federationState().voteAssignments)).toHaveLength(10);
    await user.click(screen.getByRole("button", { name: "Player 1 voted for seat 4" }));
    expect(federationState().voteAssignments[1]).toBe(6);
    await user.click(screen.getByRole("button", { name: "Player 1 voted for seat 6" }));
    expect(federationState().voteAssignments[1]).toBeUndefined();
    expect(federationState().ballot).toMatchObject({
      orderAnnouncements: 0,
      mention: 0,
      stopped: false,
    });
    expect(events).toHaveBeenCalledWith({
      type: "vote.recorded",
      payload: { voterSeat: 1, candidateSeat: 4 },
    });
    expect(events).toHaveBeenCalledWith({
      type: "voting.candidate-selected",
      payload: { candidateSeat: 6 },
    });
  });
});

describe("VotingStage", () => {
  it("does not enable Finish for a full-looking but invalid ballot", () => {
    const game = votingGame();
    const invalid = {
      ...game,
      voteAssignments: Object.fromEntries(game.players.map(({ seat }) => [seat, 9])),
    };
    render(
      <VotingStage
        game={invalid}
        onGameChange={() => undefined}
        onResolved={() => undefined}
        onEvent={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: "Finish voting" })).toBeDisabled();
  });

  it("presents the same simple-majority ballot after a two-player repeated tie", () => {
    const game: GameState = {
      ...votingGame(),
      phase: "car-crash-decision",
      carCrashSeats: [4, 6],
      carCrashVotes: {},
    };

    render(
      <VotingStage
        game={game}
        onGameChange={() => undefined}
        onResolved={() => undefined}
        onEvent={() => undefined}
      />,
    );

    expect(screen.getByText("Eliminate-all vote")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Eliminate both nominees" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep both nominees" })).toBeNull();
  });

  it.each([
    {
      phase: "voting-cancelled" as const,
      state: { votingCancellation: { reason: "host-skipped" as const } },
    },
    {
      phase: "car-crash-decision" as const,
      state: { carCrashSeats: [4, 6], carCrashVotes: {} },
    },
    {
      phase: "car-crash-result" as const,
      state: {
        carCrashSeats: [4, 6],
        carCrashVotes: Object.fromEntries(
          Array.from({ length: 10 }, (_, index) => [index + 1, false]),
        ),
        carCrashResult: { eliminate: false, seats: [4, 6], yesVotes: 0, eligibleVoters: 10 },
      },
    },
    {
      phase: "car-crash-skipped" as const,
      state: { carCrashSeats: [4, 6], carCrashVotes: {} },
    },
  ])("keeps card fouls available without buttons during $phase", ({ phase, state }) => {
    const onFoul = vi.fn<(seat: number) => void>();
    render(
      <VotingStage
        game={{ ...votingGame(), phase, ...state }}
        onGameChange={() => undefined}
        onResolved={() => undefined}
        onEvent={() => undefined}
        onFoul={onFoul}
      />,
    );

    expect(screen.queryByRole("button", { name: /^Foul Player/i })).toBeNull();
    expect(screen.getAllByTitle("Swipe down to issue a foul")).toHaveLength(10);
    swipeCard(document.querySelector('.seat-anchor[data-seat="1"] > .player-seat')!, 0, 70);
    expect(onFoul).toHaveBeenCalledWith(1);
  });

  it("uses a zero-valid eliminate-all ballot without separate decision buttons", async () => {
    const user = userEvent.setup();
    const game: GameState = {
      ...votingGame(),
      phase: "car-crash-decision",
      carCrashSeats: [4, 6, 8],
      carCrashVotes: {},
    };

    const DecisionHarness = () => {
      const [current, setCurrent] = useState(game);
      return (
        <>
          <output data-testid="decision-phase">{current.phase}</output>
          <VotingStage
            game={current}
            onGameChange={setCurrent}
            onResolved={() => undefined}
            onEvent={() => undefined}
          />
        </>
      );
    };
    render(<DecisionHarness />);

    expect(screen.getByText("Eliminate-all vote")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Eliminate all nominees" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Keep all nominees" })).toBeNull();
    const resolve = screen.getByRole("button", { name: "Finish voting" });
    expect(resolve).toBeEnabled();
    await user.click(resolve);
    expect(screen.getByRole("status", { name: "Car-crash result" })).toHaveTextContent(
      "Players stay",
    );
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByTestId("decision-phase")).toHaveTextContent("night-mafia");
  });

  it("restores the compact Russian collective count without filling untouched votes", () => {
    const game: GameState = {
      ...votingGame(),
      phase: "car-crash-decision",
      carCrashSeats: [4, 6],
      carCrashVotes: { 1: true, 2: false },
    };
    render(
      <I18nProvider locale="ru">
        <FederationHarness initial={game} />
      </I18nProvider>,
    );
    const status = screen.getByRole("status", { name: "Решение по автокатастрофе" });
    expect(status).toHaveTextContent("Голосование за подъём всех");
    expect(status).toHaveTextContent("За удаление: 1 из 10");
    expect(status).toHaveTextContent("Нужно: 6");
    expect(screen.getByRole("button", { name: "Завершить голосование" })).toBeEnabled();
    expect(federationState().carCrashVotes).toEqual(game.carCrashVotes);
  });

  it("keeps every active player available for the eliminate-all ballot", () => {
    const game: GameState = {
      ...votingGame(),
      phase: "car-crash-decision",
      carCrashSeats: [4, 6],
      carCrashVotes: {},
    };
    render(
      <VotingStage
        game={game}
        onGameChange={() => undefined}
        onResolved={() => undefined}
        onEvent={() => undefined}
      />,
    );

    expect(screen.getByRole("button", { name: /^vote as player 1 /i })).not.toHaveClass(
      "is-inactive",
    );
    expect(screen.getByRole("button", { name: /^vote as player 4 /i })).not.toHaveClass(
      "is-inactive",
    );
  });

  it("explains a skipped eliminate-all ballot before beginning night", async () => {
    const user = userEvent.setup();
    const base = votingGame();
    const activeSeats = base.players
      .filter(({ status }) => status === "active")
      .map(({ seat }) => seat);
    const game: GameState = {
      ...base,
      phase: "car-crash-skipped",
      carCrashSeats: activeSeats,
      carCrashVotes: undefined,
      voteAssignments: {},
    };
    const onAcceptedEvent = vi.fn<(event: CanonicalGameEventDraft) => void>();

    render(
      <VotingStage
        game={game}
        onGameChange={() => undefined}
        onResolved={() => undefined}
        onEvent={() => undefined}
        onAcceptedEvent={onAcceptedEvent}
      />,
    );

    expect(screen.getByText("Eliminate-all vote skipped")).toBeInTheDocument();
    expect(screen.queryByText(/All active players are tied/)).toBeNull();
    await readRuling(
      "Why was this vote skipped?",
      "ties",
      "Skip that ballot if every active player is tied.",
    );
    expect(onAcceptedEvent).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Eliminate all nominees" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Begin night" }));
    expect(onAcceptedEvent).toHaveBeenCalledWith({
      type: "phase.changed",
      payload: { to: "night-mafia" },
    });
    const event = onAcceptedEvent.mock.calls[0]?.[0];
    expect(event).toBeDefined();
    if (event === undefined) throw new Error("Expected an accepted phase change");
    expect(applyGameEvent(game, event)).toMatchObject({
      phase: "night-mafia",
      carCrashSeats: undefined,
      carCrashVotes: undefined,
    });
  });

  it.each([
    [
      "voting-cancelled",
      [],
      "Удаление может отменить текущее или ближайшее допустимое голосование, но не цепочку будущих.",
    ],
    [
      "car-crash-skipped",
      [4, 6, 8],
      "При девяти активных и трёх связанных нужны и завершённая третья ночь, и две проверки Шерифа.",
    ],
    [
      "car-crash-skipped",
      [2, 4, 5, 6, 8],
      "Повторное равенство пяти на нулевом круге ведёт в ночь.",
    ],
    [
      "car-crash-skipped",
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      "Если связаны равенством все активные игроки, подъём не проводят.",
    ],
  ] as const)(
    "opens the Russian rule for a restored %s with seats %j",
    async (phase, seats, text) => {
      const initial = votingGame();
      const cancelled = phase === "voting-cancelled";
      const game: GameState = {
        ...initial,
        phase,
        votingCancellation: cancelled ? { reason: "red-card" } : undefined,
        carCrashSeats: cancelled ? undefined : seats,
        players: initial.players.map((p) =>
          seats.length === 3 && p.seat === 10 ? { ...p, status: "eliminated" } : p,
        ),
      };
      const events = vi.fn();
      render(
        <I18nProvider locale="ru">
          <FederationHarness initial={game} onAccepted={events} />
        </I18nProvider>,
      );
      expect(
        screen.getByText(
          cancelled ? "Голосование отменено" : "Голосование за удаление всех пропущено",
        ),
      ).toBeVisible();
      await readRuling(
        cancelled ? "Почему отменено голосование?" : "Почему пропущено голосование?",
        cancelled ? "discipline" : "ties",
        text,
      );
      expect(events).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Начать ночь" })).toBeEnabled();
    },
  );

  it.each([
    ["no-nominees", "No nominees means no vote."],
    [
      "zero-round-sole-nominee",
      "A lone nominee survives round zero; on a later day the lone nominee leaves as discussion ends.",
    ],
  ] as const)("keeps the recorded %s reason distinct from discipline", async (reason, sentence) => {
    const game: GameState = {
      ...votingGame(),
      phase: "voting-cancelled",
      ballotSkipReason: reason,
    };
    render(<FederationHarness initial={game} />);
    expect(screen.getByText("Voting skipped")).toBeVisible();
    await readRuling("Why was this vote skipped?", "voting", sentence);
  });

  it("does not imply a disciplinary ruling for a restored host skip", async () => {
    const game: GameState = {
      ...votingGame(),
      phase: "voting-cancelled",
      votingCancellation: { reason: "host-skipped" },
    };
    render(<FederationHarness initial={game} />);
    expect(screen.getByText("Voting was skipped by the host.")).toBeVisible();
    await readRuling(
      "How does voting normally finish?",
      "voting",
      "The host explicitly finishes after every eligible vote is assigned.",
    );
  });

  it("toggles a player's vote by tapping the same card again", async () => {
    const user = userEvent.setup();
    render(<Harness onResolved={() => undefined} />);

    await user.click(screen.getByRole("button", { name: /vote as player 1 for player 4/i }));
    const selectedCard = screen.getByRole("button", { name: /player 1 voted for seat 4/i });
    expect(selectedCard).toHaveClass("is-current");
    const candidate = screen.getByRole("status", { name: "Voting candidate" });
    expect(candidate).toHaveTextContent("Candidate 1 of 2 · 1 vote");

    await user.click(selectedCard);

    expect(screen.getByRole("button", { name: /vote as player 1 for player 4/i })).not.toHaveClass(
      "is-current",
    );
    expect(candidate).toHaveTextContent("Candidate 1 of 2 · 0 votes");
  });

  it("submits a completed current ballot exactly once through the accepted event boundary", async () => {
    const user = userEvent.setup();
    const game = stoppedFederationBallot(federationVotingGame(), {
      1: 4,
      2: 4,
      3: 4,
      4: 4,
      5: 4,
      6: 4,
      7: 6,
      8: 6,
      9: 6,
      10: 6,
    });
    const onAcceptedEvent = vi.fn();
    render(
      <VotingStage
        game={game}
        onAcceptedEvent={onAcceptedEvent}
        onGameChange={vi.fn()}
        onResolved={vi.fn()}
        onEvent={vi.fn()}
      />,
    );
    const finish = screen.getByRole("button", { name: "Finish voting" });
    await user.click(finish);
    await user.click(finish);
    expect(onAcceptedEvent).toHaveBeenCalledTimes(1);
    expect(onAcceptedEvent.mock.calls[0]![0].type).toBe("voting.resolved");
    await expectServerAcceptsEvent(game, onAcceptedEvent.mock.calls[0]![0]);
  });

  it.each(["en", "ru"] as const)(
    "uses current ballot controls without arbitrary host skip in %s",
    (locale) => {
      render(
        <I18nProvider locale={locale}>
          <FederationHarness />
        </I18nProvider>,
      );
      expect(
        screen.queryByRole("button", {
          name: locale === "en" ? "Finish voting" : "Завершить голосование",
        }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Skip voting|Пропустить голосование/ }),
      ).toBeNull();
      expect(
        screen.getByRole("button", {
          name: locale === "en" ? "Next candidate" : "Следующий кандидат",
        }),
      ).toBeEnabled();
      expect(
        screen.getByRole("status", {
          name: locale === "en" ? "Voting candidate" : "Кандидат голосования",
        }),
      ).toHaveTextContent(
        locale === "en"
          ? "Selecting #6 auto-assigns 10 votes"
          : "При выборе №6 автоматически: +10 голосов",
      );
    },
  );
});
