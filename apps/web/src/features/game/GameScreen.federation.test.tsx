import { cancelDialog, swipeCard } from "../../test-card-gestures.js";
import { useState } from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  advanceSetupPhase,
  applyGameEvent,
  beginNight,
  beginRoleDraw,
  completeMafiaShots,
  completeNight,
  completeRoleDraw,
  createGame,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
  resolveMafiaShots,
  skipDonCheck,
  skipSheriffCheck,
  toggleAllMafiaShotsForTarget,
} from "@mafia/game-domain";
import type { CanonicalGameEventDraft, GameState } from "@mafia/game-domain";
import * as domain from "@mafia/game-domain";
import { I18nProvider, useMessages } from "../../i18n/I18nProvider.js";
import { votingMessages } from "../../i18n/messages/voting.js";
import { namedProfiles, renderWithProfiles } from "../../test-player-directory.js";
import { TimerControls } from "../timer/TimerControls.js";
import { GameScreen } from "./GameScreen.js";
import type * as RulesBookAssets from "../rules/rules-book-assets.js";

// jsdom has no image/font decoding; the real readiness boundary is browser-tested.
vi.mock("../rules/rules-book-assets.js", async (importOriginal) => ({
  ...(await importOriginal<typeof RulesBookAssets>()),
  preloadRulesBookAssets: () => Promise.resolve(),
}));

const render = (ui: Parameters<typeof renderWithProfiles>[0]) =>
  renderWithProfiles(ui, namedProfiles("player-"));
afterEach(() => vi.useRealTimers());

const planning = (): GameState => {
  let setup = beginRoleDraw(
    createSetup(
      Array.from({ length: 10 }, (_, index) => ({
        id: `player-${index + 1}`,
        seat: index + 1,
      })),
    ),
    createSeededRandom(13),
  );
  for (let seat = 1; seat <= 10; seat += 1) setup = drawRoleForSeat(setup, seat);
  return createGame(completeRoleDraw(setup));
};
const day = () => {
  let game = planning();
  for (let i = 0; i < 5; i += 1) game = advanceSetupPhase(game);
  return game;
};
const bestMove = () => {
  let game = beginNight(day());
  const victim = game.players.find((p) => p.role === "citizen")!;
  game = completeMafiaShots(
    resolveMafiaShots(toggleAllMafiaShotsForTarget(game, victim.seat)).game,
  );
  game = skipSheriffCheck(skipDonCheck(game));
  return completeNight(game);
};
const Harness = ({
  initial,
  accepted = vi.fn(),
  changed = vi.fn(),
}: {
  initial: GameState;
  accepted?: (event: CanonicalGameEventDraft) => void;
  changed?: (game: GameState) => void;
}) => {
  const [game, setGame] = useState(initial);
  const [rulesFor, setRulesFor] = useState<GameState | null>(null);
  const { t } = useMessages(votingMessages);
  return (
    <>
      <button type="button" onClick={() => setRulesFor(game)}>
        {t("ballotRulesLabel")}
      </button>
      <GameScreen
        game={game}
        rulesOpen={rulesFor === game}
        onRulesClose={() => setRulesFor(null)}
        hostName="Host"
        privacyHidden
        onEvent={() => undefined}
        onGameChange={(next) => {
          setGame(next);
          changed(next);
        }}
        onAcceptedEvent={(event) => {
          const next = applyGameEvent(game, event);
          accepted(event);
          changed(next);
          setGame(next);
          return next;
        }}
      />
    </>
  );
};

const openPenalty = (seat = 2) => {
  const card = document.querySelector<HTMLElement>(`[data-seat="${seat}"] .player-seat`)!;
  fireEvent.touchStart(card, { touches: [{ identifier: 1, clientX: 100, clientY: 180 }] });
  fireEvent.touchEnd(card, { changedTouches: [{ identifier: 1, clientX: 100, clientY: 100 }] });
};
const openGeneralRemoval = () => openPenalty(1);

describe("federation GameScreen table shortcuts", () => {
  it.each(["day", "voting", "night-check"])(
    "does not turn horizontal %s gestures into menus, nominations, votes or checks",
    (phase) => {
      const game =
        phase === "day"
          ? day()
          : phase === "voting"
            ? domain.startVoting(
                domain.nominate(domain.completeCurrentTurn(domain.nominate(day(), 1, 4)), 2, 6),
              )
            : completeMafiaShots(resolveMafiaShots(beginNight(day())).game);
      const onAcceptedEvent = vi.fn();
      const onGameChange = vi.fn();
      const { container } = render(
        <GameScreen
          game={game}
          hostName="Host"
          privacyHidden={false}
          onGameChange={onGameChange}
          onEvent={vi.fn()}
          onAcceptedEvent={onAcceptedEvent}
        />,
      );
      const card = document.querySelector<HTMLButtonElement>('[data-seat="5"] .player-seat')!;
      for (const dx of [-80, 80]) {
        swipeCard(card, dx);
        fireEvent.click(card);
        expect(container.querySelector(".table-swipe-menu")).toBeNull();
      }
      expect(container.querySelector(".table-swipe-menu")).toBeNull();
      expect(screen.queryByRole("button", { name: /Red card/ })).not.toBeInTheDocument();
      expect(onAcceptedEvent).not.toHaveBeenCalled();
      expect(onGameChange).not.toHaveBeenCalled();
    },
  );
  it.each(["en", "ru"] as const)(
    "returns from the real reference reader to the exact unchanged form in %s",
    async (locale) => {
      const user = userEvent.setup();
      const accepted = vi.fn();
      const changed = vi.fn();
      render(
        <I18nProvider locale={locale}>
          <Harness initial={day()} accepted={accepted} changed={changed} />
        </I18nProvider>,
      );
      openPenalty();
      const judge = screen.getByRole("dialog");
      const action = within(judge).getByLabelText(
        locale === "en" ? "Discipline action" : "Дисциплинарное действие",
      );
      const draft = () =>
        [
          ...judge.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
            "input, select, textarea",
          ),
        ].map((field) => [field.value, "checked" in field ? field.checked : undefined]);
      for (const [selection, rule] of [
        ["removal", "6.2.11"],
        ["opponent-victory", "6.3.5"],
      ]) {
        await user.selectOptions(action, selection!);
        const selector = judge.querySelector<HTMLSelectElement>(".discipline-rule-picker select")!;
        await user.selectOptions(selector, rule!);
        await user.type(within(judge).getByRole("textbox"), "Unfinished / Незавершённый текст");
        if (selection === "opponent-victory") await user.click(within(judge).getByRole("checkbox"));
        const before = draft();
        const invoke = within(judge).getByRole("button", { name: new RegExp(rule!) });
        await user.click(invoke);
        const book = await screen.findByRole("dialog", {
          name: locale === "en" ? "Illustrated Mafia rulebook" : "Иллюстрированные правила Мафии",
        });
        expect(within(book).getByText(rule!, { selector: ".rs-reference" })).toBeVisible();
        expect(judge).toHaveAttribute("open");
        expect(judge).toHaveAttribute("inert");
        expect(judge).toHaveAttribute("aria-hidden", "true");
        cancelDialog(screen.getByRole("dialog"));
        expect(book).not.toHaveAttribute("open");
        expect(judge).toHaveAttribute("open");
        expect(judge).not.toHaveAttribute("inert");
        expect(draft()).toEqual(before);
      }
      expect(accepted).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
    },
  );

  it("keeps ballot review open for its own accepted commands without reauthorizing a stale penalty", async () => {
    let game = domain.startVoting({
      ...day(),
      nominations: [2, 3].map((seat, index) => ({
        nominatorSeat: index + 1,
        candidateSeat: seat,
        order: index + 1,
      })),
    });
    game = applyGameEvent(game, {
      type: "voting.candidate-selected",
      payload: { candidateSeat: 2 },
    });
    const accepted = vi.fn();
    const user = userEvent.setup();
    render(<Harness initial={game} accepted={accepted} />);
    openPenalty(1);
    await user.click(screen.getByText("Dispute count", { exact: true }));
    await user.type(screen.getByLabelText("Dispute reason"), "Review this count");
    await user.click(screen.getByRole("button", { name: "Pause voting for review" }));
    expect(screen.getByRole("dialog")).toBeVisible();
    await user.type(screen.getByLabelText("Final ruling reason"), "Count confirmed");
    await user.click(screen.getByLabelText("I reviewed the external recording"));
    await user.click(screen.getByRole("button", { name: "Accept final reviewed count" }));
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(accepted).toHaveBeenCalledTimes(2);
    within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }).focus();
    cancelDialog(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("preserves ballot-wide review edits across dismissal and different player shortcuts", async () => {
    let game = domain.startVoting({
      ...day(),
      nominations: [2, 3].map((seat, index) => ({
        nominatorSeat: index + 1,
        candidateSeat: seat,
        order: index + 1,
      })),
    });
    const drafts: CanonicalGameEventDraft[] = [
      { type: "voting.candidate-selected", payload: { candidateSeat: 2 } },
      { type: "vote.recorded", payload: { voterSeat: 1, candidateSeat: 2 } },
      { type: "voting.count-disputed", payload: { candidateSeat: 2, reason: "Review count" } },
    ];
    for (const draft of drafts) game = applyGameEvent(game, draft);
    const accepted = vi.fn();
    const user = userEvent.setup();
    await act(async () => {
      render(<Harness initial={game} accepted={accepted} />);
    });
    openPenalty();
    expect(
      screen.getByRole("region", { name: "Ballot review · applies to the whole ballot" }),
    ).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Reviewed vote for #1 · Player 1"), "3");
    await user.click(screen.getByLabelText("I reviewed the external recording"));
    await user.type(screen.getByLabelText("Final ruling reason"), "Recording confirms seat three");
    for (const dismissal of ["Escape", "Close"]) {
      if (dismissal === "Escape") cancelDialog(screen.getByRole("dialog"));
      else
        await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      openPenalty(dismissal === "Escape" ? 3 : 2);
      expect(screen.getByLabelText("Reviewed vote for #1 · Player 1")).toHaveValue("3");
      expect(screen.getByLabelText("I reviewed the external recording")).toBeChecked();
      expect(screen.getByLabelText("Final ruling reason")).toHaveValue(
        "Recording confirms seat three",
      );
      expect(accepted).not.toHaveBeenCalled();
    }
    await user.click(screen.getByRole("button", { name: "Accept final reviewed count" }));
    expect(accepted).toHaveBeenCalledExactlyOnceWith({
      type: "voting.count-ruled",
      payload: {
        voteAssignments: { 1: 3 },
        externalReviewAcknowledged: true,
        reason: "Recording confirms seat three",
      },
    });
  });

  const stages = () => {
    const states: GameState[] = [];
    let opening = planning();
    while (opening.phase !== "day") {
      states.push(opening);
      opening = advanceSetupPhase(opening);
    }
    states.push(opening);
    const ballot = domain.startVoting({
      ...opening,
      nominations: [1, 2].map((seat) => ({
        nominatorSeat: seat,
        candidateSeat: seat,
        order: seat,
      })),
    });
    const tie = domain.beginCarCrash(ballot, [1, 2]);
    const repeated = domain.completeCurrentTurn(domain.completeCurrentTurn(tie));
    const collective = domain.beginCarCrashDecision(repeated, [1, 2]);
    const result = domain.acceptCompletedCarCrashCount(collective);
    const allSeats = opening.players.map((p) => p.seat);
    let allTie = domain.beginCarCrash(
      domain.startVoting({
        ...opening,
        nominations: allSeats.map((seat) => ({
          nominatorSeat: seat,
          candidateSeat: seat,
          order: seat,
        })),
      }),
      allSeats,
    );
    for (let i = 0; i < allSeats.length; i++) allTie = domain.completeCurrentTurn(allTie);
    const removed = applyGameEvent(opening, {
      type: "discipline.removal-observed",
      payload: {
        seat: 1,
        stage: "day-discussion",
        rule: "6.2.3",
        reason: "",
        checkInProgress: false,
      },
    });
    states.push(
      ballot,
      tie,
      collective,
      result,
      domain.beginSkippedCarCrashDecision(allTie, allSeats),
      domain.skipFederationVoting(
        applyGameEvent(removed, {
          type: "discipline.removals-announced",
          payload: { seats: [1] },
        }),
        "disciplinary-cancellation",
      ),
    );
    const shooting = beginNight(opening);
    const shootingResult = resolveMafiaShots(shooting).game;
    const don = completeMafiaShots(shootingResult);
    const sheriff = skipDonCheck(don);
    states.push(
      shooting,
      shootingResult,
      don,
      domain.performDonCheck(don, 1).game,
      sheriff,
      domain.performSheriffCheck(sheriff, 1).game,
      skipSheriffCheck(sheriff),
    );
    const best = bestMove();
    states.push(best, completeNight(domain.finalizeBestMove(best, "declined", true)));
    return states;
  };

  it.each(stages().map((game) => [game.phase, game] as const))(
    "opens and confirms the player shortcut at %s",
    (_phase, initial) => {
      // Validate real editioned preconditions, not merely a phase string.
      domain.createGameLogEntry({
        gameId: "penalty-matrix",
        id: "root",
        sequence: 1,
        parentEventId: null,
        createdAt: "2026-10-15T12:00:00.000Z",
        before: initial,
        draft: { type: "game.checkpointed", payload: {} },
      });
      const accepted = vi.fn();
      const changed = vi.fn();
      render(<Harness initial={initial} accepted={accepted} changed={changed} />);
      const seat = initial.players.find((p) => p.status === "active" && p.role === "citizen")!.seat;
      const card = document.querySelector(`[data-seat="${seat}"] .player-seat`)!;
      const swipe = () => {
        fireEvent.touchStart(card, { touches: [{ identifier: 1, clientX: 100, clientY: 180 }] });
        fireEvent.touchEnd(card, {
          changedTouches: [{ identifier: 1, clientX: 100, clientY: 100 }],
        });
      };
      swipe();
      expect(screen.getByRole("dialog")).toHaveAccessibleName(
        `Discipline penalty for #${seat} · Player ${seat}`,
      );
      expect(screen.getByLabelText("Discipline action")).toHaveValue("removal");
      expect(screen.queryByRole("option", { name: "Foul" })).toBeNull();
      expect(accepted).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      cancelDialog(screen.getByRole("dialog"));
      expect(screen.queryByRole("dialog")).toBeNull();
      swipe();
      fireEvent.change(screen.getByLabelText("Removal rule"), { target: { value: "6.2.3" } });
      const confirm = screen.getByRole("button", { name: "Confirm discipline" });
      expect(confirm).toBeEnabled();
      fireEvent.click(confirm);
      expect(accepted).toHaveBeenCalledOnce();
      expect(accepted.mock.lastCall?.[0]).toMatchObject({
        type: "discipline.removal-observed",
        payload: { seat, checkInProgress: false },
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("dismisses a penalty when state or authority changes and leaves preview non-interactive", () => {
    const accepted = vi.fn();
    const initial = day();
    const props = {
      game: initial,
      hostName: "Host",
      privacyHidden: true,
      onGameChange: vi.fn(),
      onEvent: vi.fn(),
      onAcceptedEvent: accepted,
    };
    const { rerender } = render(<GameScreen {...props} />);
    const swipe = () => {
      const card = document.querySelector('[data-seat="2"] .player-seat')!;
      fireEvent.touchStart(card, { touches: [{ identifier: 1, clientX: 100, clientY: 180 }] });
      fireEvent.touchEnd(card, { changedTouches: [{ identifier: 1, clientX: 100, clientY: 100 }] });
    };
    swipe();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    rerender(<GameScreen {...props} game={{ ...initial }} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    swipe();
    rerender(<GameScreen {...props} finishGameState="blocked" />);
    expect(screen.queryByRole("dialog")).toBeNull();
    swipe();
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(<GameScreen {...props} mode="preview" />);
    swipe();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(accepted).not.toHaveBeenCalled();
  });
  it("opens a player penalty without a nomination and pre-fills removal timing", () => {
    const accepted = vi.fn();
    const changed = vi.fn();
    render(<Harness initial={day()} accepted={accepted} changed={changed} />);
    const card = document.querySelector('[data-seat="2"] .player-seat')!;
    fireEvent.touchStart(card, { touches: [{ identifier: 1, clientX: 100, clientY: 180 }] });
    fireEvent.touchEnd(card, { changedTouches: [{ identifier: 1, clientX: 100, clientY: 100 }] });
    expect(
      screen.getByRole("dialog", { name: "Discipline penalty for #2 · Player 2" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Player")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Occurrence timing" })).toBeNull();
    expect(screen.getByText("Day discussion")).toBeInTheDocument();
    expect(screen.getByLabelText("Discipline action")).toHaveValue("removal");
    expect(accepted).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Removal rule"), { target: { value: "6.2.3" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm discipline" }));
    expect(accepted).toHaveBeenCalledExactlyOnceWith({
      type: "discipline.removal-observed",
      payload: {
        seat: 2,
        stage: "day-discussion",
        rule: "6.2.3",
        reason: "",
        checkInProgress: false,
      },
    });
  });

  it("awards the opponent from the same penalty menu without revealing teams or changing players", () => {
    const initial = day();
    const offender = initial.players.find((p) => p.team === "black")!;
    const accepted = vi.fn();
    const changed = vi.fn();
    render(<Harness initial={initial} accepted={accepted} changed={changed} />);
    const card = document.querySelector(`[data-seat="${offender.seat}"] .player-seat`)!;
    fireEvent.touchStart(card, { touches: [{ identifier: 1, clientX: 100, clientY: 180 }] });
    fireEvent.touchEnd(card, { changedTouches: [{ identifier: 1, clientX: 100, clientY: 100 }] });
    fireEvent.change(screen.getByLabelText("Discipline action"), {
      target: { value: "opponent-victory" },
    });
    expect(screen.queryByLabelText("Losing team")).toBeNull();
    expect(screen.queryByText(/Result: (Red|Black) wins/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Applicable rule"), { target: { value: "6.3.5" } });
    const award = screen.getByRole("button", { name: "Award victory to opposing team" });
    expect(award).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Judge's reason"), {
      target: { value: "Confirmed misconduct" },
    });
    expect(award).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Required committee agreement obtained"));
    fireEvent.click(award);
    expect(accepted).toHaveBeenCalledExactlyOnceWith({
      type: "game.adjudicated",
      payload: {
        losingTeam: "black",
        offenderSeat: offender.seat,
        rule: "6.3.5",
        reason: "Confirmed misconduct",
        committeeApproved: true,
      },
    });
    expect(changed.mock.lastCall?.[0]).toMatchObject({
      phase: "finished",
      winner: "red",
      players: initial.players,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it.each(["en", "ru"] as const)(
    "shows short emoji-first removal rules and accepts no extra reason in %s",
    async (locale) => {
      const user = userEvent.setup();
      const accepted = vi.fn();
      render(
        <I18nProvider locale={locale}>
          <Harness initial={day()} accepted={accepted} />
        </I18nProvider>,
      );
      openGeneralRemoval();
      expect(screen.queryByRole("button", { name: /Judge discipline|Дисциплина/ })).toBeNull();
      const rule = screen.getByLabelText(locale === "en" ? "Removal rule" : "Пункт удаления");
      expect(screen.queryByText(locale === "en" ? "Rule reference" : "Справка правил")).toBeNull();
      const help = screen.getByRole("button", {
        name: locale === "en" ? "Choose a rule to read" : "Сначала выберите пункт правил",
      });
      expect(help).toBeDisabled();
      expect(help).toHaveAttribute("type", "button");
      expect(help.closest(".discipline-rule-picker")).toContainElement(rule);
      expect(screen.getByRole("dialog")).toHaveClass("is-discipline");
      const options = within(rule).getAllByRole("option").slice(1);
      expect(options).toHaveLength(13);
      for (const option of options) {
        const [prefix = "", description = ""] = (option.textContent ?? "").split(" · ");
        const [emoji, number] = prefix.split(" ");
        expect(emoji).toMatch(/^\p{Extended_Pictographic}\uFE0F?$/u);
        expect(number).toMatch(/^6\.2\.(?:[1-9]|1[0-3])$/);
        expect(option.getAttribute("value")).toBe(number);
        expect(description.trim().split(/\s+/).length).toBeLessThanOrEqual(2);
        expect(description.trim().length).toBeGreaterThan(0);
      }
      expect(options[1]).toHaveTextContent(
        locale === "en" ? "🗯️ 6.2.2 · Insults" : "🗯️ 6.2.2 · Оскорбления",
      );
      await user.selectOptions(rule, "6.2.2");
      const confirm = screen.getByRole("button", {
        name: locale === "en" ? "Confirm discipline" : "Подтвердить взыскание",
      });
      expect(confirm).toBeEnabled();

      expect(confirm).toBeEnabled();
      await user.click(confirm);
      expect(accepted.mock.lastCall?.[0]).toMatchObject({
        type: "discipline.removal-observed",
        payload: { rule: "6.2.2", reason: "" },
      });
      expect(accepted).toHaveBeenCalledOnce();
      expect(
        screen.queryByRole("button", { name: /Announce removal|Объявить удаление/ }),
      ).toBeNull();
      expect(document.querySelector(".federation-announcements")).toBeNull();
      const next = screen.getByRole("button", {
        name: locale === "en" ? "Next player" : "Следующий игрок",
      });
      expect(next).toBeEnabled();
      await user.click(next);
      expect(accepted.mock.lastCall?.[0].type).toBe("turn.completed");
    },
  );
  it.each(["en", "ru"] as const)(
    "takes two opening advances in %s with a separate Sheriff greeting and no checks or kills",
    async (locale) => {
      const user = userEvent.setup();
      const accepted = vi.fn();
      const changed = vi.fn();
      const headings =
        locale === "en"
          ? ["Mafia agreement", "Sheriff greeting", "Zero round"]
          : ["Договорка мафии", "Приветствие Шерифа", "Нулевой круг"];
      const buttons =
        locale === "en"
          ? ["Mafia asleep", "Begin round zero"]
          : ["Мафия уснула", "Начать нулевой круг"];
      render(
        <I18nProvider locale={locale}>
          <Harness initial={planning()} accepted={accepted} changed={changed} />
        </I18nProvider>,
      );
      for (let i = 0; i < 2; i += 1) {
        expect(
          screen.getByRole("heading", { level: 1, name: locale === "en" ? "Night 1" : "Ночь 1" }),
        ).toBeInTheDocument();
        expect(document.querySelector(".table-prompt")).toHaveTextContent(headings[i]!);
        expect(document.querySelector(".game-shell")).toHaveClass("is-table-cycle-night");
        expect(document.querySelector(".table-center")).not.toHaveTextContent(/masked|маск/i);
        if (i === 1)
          expect(
            screen.getByText(
              locale === "en"
                ? "Wake the Sheriff. Give them 10 seconds to look around the table and greet the host."
                : "Разбудите Шерифа. Дайте ему 10 секунд, чтобы осмотреть стол и поприветствовать ведущего.",
            ),
          ).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: buttons[i] }));
      }
      expect(screen.getByRole("heading", { name: headings[2] })).toBeInTheDocument();
      expect(changed.mock.lastCall?.[0]).toMatchObject({
        day: 1,
        completedGameNights: 1,
        sheriffChecksPerformed: 0,
      });
      expect(
        changed.mock.lastCall?.[0].players.every((p: { status: string }) => p.status === "active"),
      ).toBe(true);
      expect(accepted.mock.calls.map(([event]) => event)).toEqual(
        ["sheriff-identification", "day"].map((to) => ({ type: "phase.changed", payload: { to } })),
      );
    },
  );

  it.each([
    "mafia-planning",
    "mafia-sleep",
    "don-identification",
    "sheriff-identification",
    "free-seating",
  ] as const)(
    "continues %s through the direct-state callback without changing state on render",
    async (phase) => {
      const user = userEvent.setup();
      const changed = vi.fn();
      const event = vi.fn();
      let initial = planning();
      while (initial.phase !== phase) initial = advanceSetupPhase(initial);
      const original = JSON.stringify(initial);
      render(
        <GameScreen
          game={initial}
          hostName="Host"
          privacyHidden
          onGameChange={changed}
          onEvent={event}
        />,
      );
      expect(changed).not.toHaveBeenCalled();
      expect(event).not.toHaveBeenCalled();
      expect(JSON.stringify(initial)).toBe(original);
      const toDay = phase === "sheriff-identification" || phase === "free-seating";
      await user.click(
        screen.getByRole("button", {
          name: toDay
            ? "Begin round zero"
            : phase === "mafia-planning"
              ? "Mafia asleep"
              : "Wake the Sheriff",
        }),
      );
      expect(changed).toHaveBeenCalledTimes(1);
      expect(changed.mock.calls[0]?.[0]).toEqual(
        toDay ? day() : { ...initial, phase: "sheriff-identification" },
      );
      expect(JSON.stringify(initial)).toBe(original);
    },
  );

  it("keeps the Sheriff greeting manual when its ten-second timer expires", () => {
    vi.useFakeTimers();
    const changed = vi.fn();
    const accepted = vi.fn();
    render(
      <>
        <Harness
          initial={{ ...planning(), phase: "sheriff-identification" }}
          changed={changed}
          accepted={accepted}
        />
        <TimerControls />
      </>,
    );
    expect(screen.getByText(/Wake the Sheriff. Give them 10 seconds/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start 10 second timer" }));
    expect(screen.getByRole("button", { name: "Pause timer" })).toHaveTextContent("10");
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole("button", { name: "Timer face" })).toHaveTextContent("00");
    expect(changed).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Begin round zero" })).toBeEnabled();
  });

  it.each(["live", "preview"] as const)(
    "omits the dated badge and deviation notices in Russian %s",
    (mode) => {
      render(
        <I18nProvider locale="ru">
          <GameScreen
            game={day()}
            hostName="Host"
            privacyHidden
            mode={mode}

            onGameChange={vi.fn()}
            onEvent={vi.fn()}
          />
        </I18nProvider>,
      );
      expect(screen.queryByText("MAFGAME · 1 июля 2026")).toBeNull();
      expect(screen.queryByText("Нестандартные клубные отклонения")).toBeNull();
      expect(document.querySelector(".federation-rules-notice")).toBeNull();
    },
  );

  it.each(["live", "preview"] as const)("omits empty rules notices in English %s", (mode) => {
    render(
      <GameScreen
        game={day()}
        hostName="Host"
        privacyHidden
        mode={mode}
        onGameChange={vi.fn()}
        onEvent={vi.fn()}
      />,
    );
    expect(screen.queryByText("MAFGAME · 1 July 2026")).toBeNull();
    expect(document.querySelector(".federation-rules-notice")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Zero round");
  });

  it.each(["en", "ru"] as const)(
    "toggles three other cards and records immediately without ceremony controls in %s",
    async (locale) => {
      const user = userEvent.setup();
      const initial = bestMove();
      const accepted = vi.fn();
      const changed = vi.fn();
      const recordName = locale === "en" ? "Record Best Move" : "Записать лучший ход";
      const skipName = locale === "en" ? "Skip Best Move" : "Пропустить лучший ход";
      render(
        <I18nProvider locale={locale}>
          <Harness initial={initial} accepted={accepted} changed={changed} />
        </I18nProvider>,
      );
      const card = (seat: number) =>
        document.querySelector<HTMLButtonElement>(`[data-seat="${seat}"] .player-seat`)!;
      const targets = initial.players.filter((p) => p.seat !== initial.bestMove!.playerSeat);
      const record = screen.getByRole("button", { name: recordName });
      expect(record).toBeDisabled();
      expect(screen.getByRole("button", { name: skipName })).toBeEnabled();
      expect(card(initial.bestMove!.playerSeat)).toBeDisabled();
      expect(document.querySelectorAll(".table-advance button")).toHaveLength(2);
      expect(document.querySelector(".table-stage input, .table-stage select")).toBeNull();
      expect(document.querySelector(".game-shell")).toHaveClass("is-table-cycle-night");
      await user.click(card(targets[0]!.seat));
      expect(card(targets[0]!.seat)).toHaveAttribute("aria-pressed", "true");
      expect(card(targets[0]!.seat)).toHaveClass("is-voting-highlight");
      await user.click(card(targets[0]!.seat));
      expect(card(targets[0]!.seat)).toHaveAttribute("aria-pressed", "false");
      expect(card(targets[0]!.seat)).not.toHaveClass("is-voting-highlight");
      expect(changed.mock.lastCall?.[0].bestMove.selectedSeats).toEqual([]);
      for (const target of targets.slice(0, 3)) {
        expect(record).toBeDisabled();
        await user.click(card(target.seat));
      }
      expect(record).toBeEnabled();
      expect(card(targets[3]!.seat)).toBeDisabled();
      expect(card(targets[0]!.seat)).toBeEnabled();
      await user.click(card(targets[0]!.seat));
      expect(record).toBeDisabled();
      expect(card(targets[3]!.seat)).toBeEnabled();
      await user.click(card(targets[3]!.seat));
      expect(changed.mock.lastCall?.[0].bestMove.mafiaHits).toBeUndefined();
      await user.click(record);
      expect(changed.mock.lastCall?.[0]).toMatchObject({
        phase: "night-resolution",
        day: 1,
        bestMoveEnabled: true,
        bestMove: {
          selectedSeats: targets.slice(1, 4).map((p) => p.seat),
          completionReason: "complete-list",
        },
      });
      expect(changed.mock.lastCall?.[0].bestMove.readbackAcknowledged).toBeUndefined();
      expect(accepted.mock.lastCall?.[0]).toEqual({ type: "best-move.recorded", payload: {} });
      expect(document.querySelector(".federation-transcript")).toBeNull();
      expect(
        screen.queryByText(locale === "en" ? "Best Move recorded" : "Лучший ход записан"),
      ).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      await user.click(
        screen.getByRole("button", {
          name: locale === "en" ? "Announce morning" : "Объявить утро",
        }),
      );
      expect(changed.mock.lastCall?.[0]).toMatchObject({
        phase: "goodbye-speech",
        day: 2,
        completedGameNights: 2,
      });
      expect(
        accepted.mock.calls.filter(([event]) => event.type === "best-move.recorded"),
      ).toHaveLength(1);
      expect(document.querySelector(".federation-transcript")).toBeNull();
    },
  );

  it("keeps a restored recorded Best Move in state without displaying its result on the table", () => {
    let initial = bestMove();
    for (const player of initial.players
      .filter((p) => p.seat !== initial.bestMove!.playerSeat)
      .slice(0, 3)) {
      initial = applyGameEvent(initial, {
        type: "best-move.selection-toggled",
        payload: { seat: player.seat },
      });
    }
    initial = applyGameEvent(initial, { type: "best-move.recorded", payload: {} });
    const accepted = vi.fn();
    const changed = vi.fn();
    render(<Harness initial={initial} accepted={accepted} changed={changed} />);
    expect(initial.bestMove?.completionReason).toBe("complete-list");
    expect(initial.bestMove?.selectedSeats).toHaveLength(3);
    expect(document.querySelector(".federation-transcript")).toBeNull();
    expect(screen.queryByText("Best Move recorded")).toBeNull();
    expect(screen.getByRole("button", { name: "Announce morning" })).toBeEnabled();
    expect(accepted).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([0, 1, 2, 3])(
    "skips immediately with %i tentative selections and no result",
    async (count) => {
      const user = userEvent.setup();
      const changed = vi.fn();
      const accepted = vi.fn();
      const initial = bestMove();
      const targets = initial.players.filter((p) => p.seat !== initial.bestMove!.playerSeat);
      render(
        <Harness
          initial={{
            ...initial,
            bestMove: {
              ...initial.bestMove!,
              selectedSeats: targets.slice(0, count).map((p) => p.seat),
            },
          }}
          changed={changed}
          accepted={accepted}
        />,
      );
      expect(screen.queryByRole("checkbox")).toBeNull();
      await user.click(screen.getByRole("button", { name: "Skip Best Move" }));
      expect(accepted.mock.lastCall?.[0]).toEqual({
        type: "best-move.skipped",
        payload: {},
      });
      expect(changed.mock.lastCall?.[0]).toMatchObject({
        phase: "night-resolution",
        bestMoveEnabled: true,
        bestMove: { selectedSeats: [], completionReason: "declined" },
      });
      expect(changed.mock.lastCall?.[0].bestMove.mafiaHits).toBeUndefined();
      expect(changed.mock.lastCall?.[0].bestMove.readbackAcknowledged).toBeUndefined();
      expect(screen.getByRole("button", { name: "Announce morning" })).toBeEnabled();
    },
  );

  it("allows explicit deselection of a restored self/duplicate prefix without rewriting it on load", async () => {
    const user = userEvent.setup();
    const initial = bestMove();
    const owner = initial.bestMove!.playerSeat;
    const other = initial.players.find((p) => p.seat !== owner)!.seat;
    const accepted = vi.fn();
    const changed = vi.fn();
    render(
      <Harness
        initial={{
          ...initial,
          bestMove: { ...initial.bestMove!, selectedSeats: [owner, other, other] },
        }}
        accepted={accepted}
        changed={changed}
      />,
    );
    expect(accepted).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Record Best Move" })).toBeDisabled();
    await user.click(
      screen.getByRole("button", { name: `Deselect player ${owner} from Best Move` }),
    );
    expect(changed.mock.lastCall?.[0].bestMove.selectedSeats).toEqual([other, other]);
    expect(
      screen.getByRole("button", { name: `Select player ${owner} for Best Move` }),
    ).toBeDisabled();
    await user.click(
      screen.getByRole("button", { name: `Deselect player ${other} from Best Move` }),
    );
    expect(changed.mock.lastCall?.[0].bestMove.selectedSeats).toEqual([]);
  });

  it("keeps tentative Best Move selections unchanged when the local twenty-second timer expires", () => {
    vi.useFakeTimers();
    const initial = bestMove();
    const changed = vi.fn();
    const accepted = vi.fn();
    render(
      <>
        <Harness
          initial={{ ...initial, bestMove: { ...initial.bestMove!, selectedSeats: [8, 3] } }}
          changed={changed}
          accepted={accepted}
        />
        <TimerControls />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Start 20 second timer" }));
    act(() => vi.advanceTimersByTime(20_000));
    expect(screen.getByRole("button", { name: "Timer face" })).toHaveTextContent("00");
    expect(changed).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
    expect(screen.getByRole("list", { name: "Selected Best Move players" })).toHaveTextContent(
      "#8#3",
    );
    expect(document.querySelector(".game-shell")).toHaveClass("is-table-cycle-night");
    expect(screen.getByRole("button", { name: "Record Best Move" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Skip Best Move" })).toBeEnabled();
  });

  it("allows Finish Game after terminal removal without an announcement acknowledgement", async () => {
    const user = userEvent.setup();
    let initial = day();
    for (const player of initial.players.filter((p) => p.role === "mafia")) {
      initial = applyGameEvent(initial, {
        type: "discipline.removal-observed",
        payload: {
          seat: player.seat,
          stage: "day-discussion",
          rule: "6.2.2",
          reason: "Observed disqualifying misconduct",
          checkInProgress: false,
        },
      });
      initial = applyGameEvent(initial, {
        type: "discipline.removals-announced",
        payload: { seats: [player.seat] },
      });
    }
    initial = completeMafiaShots(resolveMafiaShots(beginNight(initial)).game);
    const don = initial.players.find((p) => p.role === "don")!;
    initial = applyGameEvent(initial, {
      type: "discipline.removal-observed",
      payload: {
        seat: don.seat,
        stage: "don-check",
        rule: "6.2.2",
        reason: "Disqualified before the private check began",
        checkInProgress: false,
      },
    });
    expect(initial.phase).toBe("finished");
    const finish = vi.fn();
    render(
      <GameScreen
        game={initial}
        hostName="Host"
        privacyHidden
        onGameChange={vi.fn()}
        onEvent={vi.fn()}
        onFinishGame={finish}
        finishGameState="ready"
      />,
    );
    expect(screen.queryByRole("button", { name: /Announce removal/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Finish the game" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Finish the game" }));
    expect(finish).toHaveBeenCalledOnce();
  });

  it("shows nomination-only entitlement without consuming it on timer expiry", () => {
    vi.useFakeTimers();
    const initial = day();
    const restricted: GameState = {
      ...initial,
      currentSpeechRestricted: true,
      players: initial.players.map((p) =>
        p.seat === 1 ? { ...p, fouls: 3, mutePending: true } : p,
      ),
    };
    const changed = vi.fn();
    render(
      <>
        <Harness initial={restricted} changed={changed} />
        <TimerControls />
      </>,
    );
    expect(screen.getByText("Nomination only · no ordinary speech")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Nominate Player 2" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Start 20 second timer" }));
    act(() => vi.advanceTimersByTime(20_000));
    expect(changed).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Next player" })).toBeEnabled();
  });

  it("shows the short-table thirty-second entitlement and does not shorten a current speech at foul three", () => {
    const initial = day();
    const short: GameState = {
      ...initial,
      currentSpeechRestricted: true,
      players: initial.players.map((p) => ({
        ...p,
        status: p.seat <= 4 ? "active" : "eliminated",
        ...(p.seat === 1 ? { fouls: 3, mutePending: true } : {}),
      })),
    };
    const { unmount } = render(<Harness initial={short} />);
    expect(screen.getByText("30-second speech · short-table exception")).toBeInTheDocument();
    unmount();
    render(
      <Harness
        initial={{
          ...initial,
          players: initial.players.map((p) => (p.seat === 1 ? { ...p, fouls: 2 } : p)),
        }}
      />,
    );
    swipeCard(document.querySelector('.seat-anchor[data-seat="1"] > .player-seat')!, 0, 70);
    expect(screen.getByText("60-second speech")).toBeInTheDocument();
    expect(screen.queryByText("Nomination only · no ordinary speech")).toBeNull();
  });

  it.each(["shooting-count"])(
    "records displayed %s occurrence and settles departure through actual shot evaluation",
    async (stage) => {
      const user = userEvent.setup();
      const initial = beginNight(day());
      const changed = vi.fn();
      const accepted = vi.fn();
      render(<Harness initial={initial} changed={changed} accepted={accepted} />);
      openGeneralRemoval();

      await user.selectOptions(screen.getByLabelText("Removal rule"), "6.2.2");
      await user.type(
        screen.getByLabelText("Discipline reason (optional)"),
        "Judge observed a violation",
      );
      await user.click(screen.getByRole("button", { name: "Confirm discipline" }));
      expect(accepted.mock.lastCall?.[0]).toEqual({
        type: "discipline.removal-observed",
        payload: {
          seat: 1,
          stage,
          rule: "6.2.2",
          reason: "Judge observed a violation",
          checkInProgress: false,
        },
      });
      expect(changed.mock.lastCall?.[0]).toMatchObject({
        disciplinaryRemovals: [
          {
            seat: 1,
            announcement: "pending",
            departure: stage === "shooting-count" ? "pending" : "departed",
          },
        ],
      });
      expect(screen.queryByRole("button", { name: /Announce removal/ })).toBeNull();
      expect(accepted).toHaveBeenCalledOnce();
      await user.click(screen.getByRole("button", { name: "Evaluate Mafia shots" }));
      expect(changed.mock.lastCall?.[0].disciplinaryRemovals[0]).toMatchObject({
        departure: "departed",
        announcement: "pending",
      });
      expect(screen.getByRole("button", { name: "Continue night" })).toBeEnabled();
      await user.click(screen.getByRole("button", { name: "Continue night" }));
      expect(changed.mock.lastCall?.[0].phase).not.toBe("night-mafia-result");
      expect(
        accepted.mock.calls.some(([event]) => event.type === "discipline.removals-announced"),
      ).toBe(false);
    },
  );

  it("requires explicit fourth-foul timing and records the foul and removal atomically", async () => {
    const user = userEvent.setup();
    const initial = day();
    const changed = vi.fn();
    const accepted = vi.fn();
    render(
      <Harness
        initial={{
          ...initial,
          players: initial.players.map((p) =>
            p.seat === 2 ? { ...p, fouls: 3, mutePending: true } : p,
          ),
        }}
        changed={changed}
        accepted={accepted}
      />,
    );
    const card = document.querySelector('.seat-anchor[data-seat="2"] > .player-seat')!;
    fireEvent.touchStart(card, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchEnd(card, { changedTouches: [{ clientX: 100, clientY: 170 }] });
    expect(changed).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText("Occurrence timing"), "day-discussion");
    await user.type(
      screen.getByLabelText("Discipline reason (optional)"),
      "Fourth foul for speaking out of turn",
    );
    await user.click(screen.getByRole("button", { name: "Confirm discipline" }));
    expect(accepted.mock.lastCall?.[0]).toEqual({
      type: "discipline.foul-issued",
      payload: {
        seat: 2,
        foulNumber: 4,
        redCarded: true,
        removal: {
          seat: 2,
          stage: "day-discussion",
          rule: "6.2.1",
          reason: "Fourth foul for speaking out of turn",
          checkInProgress: false,
        },
      },
    });
    expect(changed.mock.lastCall?.[0]).toMatchObject({ ballotCancellationDay: 1 });
    expect(
      changed.mock.lastCall?.[0].players.find((p: { seat: number }) => p.seat === 2),
    ).toMatchObject({ fouls: 4, status: "red-carded" });
    expect(screen.queryByRole("button", { name: /Announce removal/ })).toBeNull();
    expect(accepted).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Next player" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Next player" }));
    expect(accepted.mock.lastCall?.[0].type).toBe("turn.completed");
    expect(changed.mock.lastCall?.[0].turnOrder[changed.mock.lastCall?.[0].currentTurnIndex]).toBe(
      3,
    );
  });

  it("preserves an underway Don check without requiring an announcement acknowledgement before morning", async () => {
    const user = userEvent.setup();
    const initial = completeMafiaShots(resolveMafiaShots(beginNight(day())).game);
    const owner = initial.players.find((p) => p.role === "don")!;
    const changed = vi.fn();
    render(<Harness initial={initial} changed={changed} />);
    openPenalty(owner.seat);
    // The subject is selected by the actual card gesture.

    await user.selectOptions(screen.getByLabelText("Removal rule"), "6.2.2");
    await user.type(
      screen.getByLabelText("Discipline reason (optional)"),
      "Check already physically underway",
    );
    await user.click(
      screen.getByRole("checkbox", { name: "This player's check was already underway" }),
    );
    await user.click(screen.getByRole("button", { name: "Confirm discipline" }));
    expect(screen.queryByRole("button", { name: /Announce removal/ })).toBeNull();
    expect(changed.mock.lastCall?.[0].disciplinaryRemovals[0]).toMatchObject({
      departure: "pending",
      checkCompletionPending: true,
      announcement: "pending",
    });
    expect(screen.getByRole("button", { name: "Skip Don check" })).toBeDisabled();
    const target = initial.players.find((p) => p.seat !== owner.seat)!;
    await user.click(screen.getByRole("button", { name: "Don check Player " + target.seat }));
    await user.click(screen.getByRole("button", { name: "Don check" }));
    await user.click(screen.getByRole("button", { name: "Proceed to Sheriff check" }));
    await user.click(screen.getByRole("button", { name: "Skip Sheriff check" }));
    expect(changed.mock.lastCall?.[0].disciplinaryRemovals[0]).toMatchObject({
      departure: "departed",
      checkCompletionPending: false,
      announcement: "pending",
    });
    expect(screen.getByRole("button", { name: "Announce morning" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Announce morning" }));
    expect(changed.mock.lastCall?.[0]).toMatchObject({
      phase: "day",
      day: 2,
      ballotCancellationDay: 2,
    });
  });

  it("allows a reasoned sanction on a departing shot victim without fabricating another departure", async () => {
    const user = userEvent.setup();
    let initial = bestMove();
    initial = applyGameEvent(initial, {
      type: "best-move.finalized",
      payload: { reason: "declined", readbackAcknowledged: true },
    });
    initial = completeNight(initial);
    const victim = initial.goodbyeSeats![0]!;
    const changed = vi.fn();
    render(<Harness initial={initial} changed={changed} />);
    openPenalty(victim);
    expect(screen.getByText("Farewell / night resolution")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Removal rule"), "6.2.2");
    await user.type(
      screen.getByLabelText("Discipline reason (optional)"),
      "Disqualified during farewell",
    );
    await user.click(screen.getByRole("button", { name: "Confirm discipline" }));
    expect(changed.mock.lastCall?.[0].ballotCancellationDay).toBeUndefined();
    expect(
      changed.mock.lastCall?.[0].players.filter((p: { status: string }) => p.status !== "active"),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /Announce removal/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Begin day 1" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Begin day 1" }));
    expect(changed.mock.lastCall?.[0].phase).toBe("day");
  });

  it("labels a later sole nominee departure instead of promising an unnecessary open ballot", () => {
    const initial = day();
    render(
      <Harness
        initial={{
          ...initial,
          day: 2,
          completedGameNights: 2,
          currentTurnIndex: 9,
          nominations: [{ nominatorSeat: 1, candidateSeat: 3, order: 1 }],
        }}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Accept sole nominee departure" }),
    ).toBeInTheDocument();
  });
});
