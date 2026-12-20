import { useState } from "react";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  advanceSetupPhase,
  applyGameEvent,
  beginNight,
  beginRoleDraw,
  completeMafiaShots,
  completeRoleDraw,
  createGame,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
  markPlayerInactive,
  resolveMafiaShots,
  skipDonCheck,
  skipSheriffCheck,
  toggleAllMafiaShotsForTarget,
} from "@mafia/game-domain";
import type { CanonicalGameEventDraft, GameState } from "@mafia/game-domain";
import { I18nProvider } from "../../i18n/I18nProvider.js";
import { namedProfiles, playerLabel, renderWithProfiles } from "../../test-player-directory.js";
import { NightStage } from "./NightStage.js";

const render = (ui: Parameters<typeof renderWithProfiles>[0]) =>
  renderWithProfiles(ui, namedProfiles("night-"));
const day = () => {
  let setup = beginRoleDraw(
    createSetup(Array.from({ length: 10 }, (_, i) => ({ id: `night-${i + 1}`, seat: i + 1 }))),
    createSeededRandom(17),
  );
  for (let seat = 1; seat <= 10; seat += 1) setup = drawRoleForSeat(setup, seat);
  let game = createGame(completeRoleDraw(setup));
  for (let i = 0; i < 5; i += 1) game = advanceSetupPhase(game);
  return game;
};
const night = () => beginNight(day());
const Harness = ({
  initial,
  changed,
  accepted,
}: {
  initial: GameState;
  changed: (game: GameState) => void;
  accepted: (draft: CanonicalGameEventDraft) => void;
}) => {
  const [game, setGame] = useState(initial);
  return (
    <NightStage
      game={game}
      onEvent={() => undefined}
      onGameChange={(next) => {
        setGame(next);
        changed(next);
      }}
      onAcceptedEvent={(draft) => {
        accepted(draft);
        const next = applyGameEvent(game, draft);
        setGame(next);
        changed(next);
      }}
    />
  );
};

describe("federation NightStage", () => {
  it("selects and changes a check target without recording it until explicit confirmation", async () => {
    const user = userEvent.setup();
    const initial = completeMafiaShots(resolveMafiaShots(night()).game);
    const sheriff = initial.players.find((player) => player.role === "sheriff")!;
    const don = initial.players.find((player) => player.role === "don")!;
    const changed = vi.fn();
    const accepted = vi.fn();
    render(<Harness initial={initial} changed={changed} accepted={accepted} />);

    const button = (name: string) => screen.getByRole("button", { name });
    const first = button(`Don check ${playerLabel(don)}`);
    const target = button(`Don check ${playerLabel(sheriff)}`);
    await user.click(first);
    expect(accepted).not.toHaveBeenCalled();
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(first).toHaveClass("is-voting-highlight");
    await user.click(first);
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(button("Don check")).toBeDisabled();
    await user.click(first);
    await user.click(target);
    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(target).toHaveAttribute("aria-pressed", "true");
    const selection = screen.getByRole("status");
    expect(selection.querySelector(".table-player-name")).toHaveTextContent(playerLabel(sheriff));
    expect(selection.querySelector(".game-details")).toHaveTextContent(`Seat ${sheriff.seat}`);
    expect(changed).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
    await user.click(button("Don check"));
    expect(accepted).toHaveBeenCalledExactlyOnceWith({
      type: "don.checked",
      payload: { targetSeat: sheriff.seat, match: true },
    });
    await user.click(button("Proceed to Sheriff check"));
    expect(button("Sheriff check")).toBeDisabled();
    await user.click(button(`Sheriff check ${playerLabel(don)}`));
    expect(button("Sheriff check")).toBeEnabled();
    expect(accepted).toHaveBeenCalledTimes(2);
    await user.click(button("Skip Sheriff check"));
    expect(accepted).toHaveBeenLastCalledWith({ type: "sheriff.check-skipped", payload: {} });
    expect(changed.mock.lastCall?.[0]).toMatchObject({
      phase: "night-resolution",
      sheriffChecksPerformed: 0,
    });
  });

  it("records and plays both checks when their owners died on prior nights", async () => {
    const user = userEvent.setup();
    let base = day();
    const don = base.players.find((player) => player.role === "don")!;
    const sheriff = base.players.find((player) => player.role === "sheriff")!;
    const mafia = base.players.find((player) => player.role === "mafia")!;
    base = markPlayerInactive(base, don.seat, "eliminated");
    base = markPlayerInactive(base, sheriff.seat, "eliminated");
    const shooting = resolveMafiaShots(beginNight(base)).game;
    const accepted = vi.fn();
    render(<Harness initial={shooting} changed={vi.fn()} accepted={accepted} />);

    await user.click(screen.getByRole("button", { name: "Continue night" }));
    expect(screen.getByText("Don check")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: `Don check ${playerLabel(sheriff)}` }));
    await user.click(screen.getByRole("button", { name: "Don check" }));
    expect(screen.getByText("Sheriff found")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Proceed to Sheriff check" }));
    await user.click(screen.getByRole("button", { name: `Sheriff check ${playerLabel(mafia)}` }));
    await user.click(screen.getByRole("button", { name: "Sheriff check" }));
    expect(accepted).toHaveBeenLastCalledWith({
      type: "sheriff.checked",
      payload: { targetSeat: mafia.seat, match: true },
    });
    expect(screen.getByText("Mafia found")).toBeInTheDocument();

    expect(accepted.mock.calls.map(([draft]) => draft.type)).toContain(
      "night.check-windows-opened",
    );
    expect(accepted.mock.calls[0]?.[0]).toEqual({
      type: "night.check-windows-opened",
      payload: { roles: ["don", "sheriff"] },
    });
  });

  it.each(["don", "sheriff"] as const)(
    "requires confirmation rather than Skip for an underway sanctioned %s check",
    async (role) => {
      const user = userEvent.setup();
      const donWindow = completeMafiaShots(resolveMafiaShots(night()).game);
      const activeWindow = role === "don" ? donWindow : skipDonCheck(donWindow);
      const owner = activeWindow.players.find((player) => player.role === role)!;
      const target = activeWindow.players.find((player) => player.role === "citizen")!;
      const initial = applyGameEvent(activeWindow, {
        type: "discipline.removal-observed",
        payload: {
          seat: owner.seat,
          stage: role === "don" ? "don-check" : "sheriff-check",
          rule: "6.2.2",
          reason: "",
          checkInProgress: true,
        },
      });
      const accepted = vi.fn();
      render(<Harness initial={initial} changed={vi.fn()} accepted={accepted} />);
      const label = role === "don" ? "Don check" : "Sheriff check";
      expect(screen.getByRole("button", { name: `Skip ${label}` })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: `${label} ${playerLabel(target)}` }));
      expect(accepted).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: label }));
      expect(accepted).toHaveBeenCalledExactlyOnceWith({
        type: `${role}.checked`,
        payload: { targetSeat: target.seat, match: false },
      });
    },
  );

  it("keeps an unavailable restored check unselectable while allowing its legacy skip", async () => {
    const user = userEvent.setup();
    const base = night();
    const owner = base.players.find((player) => player.role === "don")!;
    const initial: GameState = {
      ...markPlayerInactive(base, owner.seat, "eliminated"),
      phase: "night-don",
      nightCheckEligibility: undefined,
    };
    const accepted = vi.fn();
    render(<Harness initial={initial} changed={vi.fn()} accepted={accepted} />);
    expect(screen.queryByRole("button", { name: /^Don check Player/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Don check" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Skip Don check" }));
    expect(accepted).toHaveBeenCalledExactlyOnceWith({ type: "don.check-skipped", payload: {} });
  });

  it.each(["en", "ru"] as const)(
    "records actual multiple shooting separately from target assignments in %s",
    async (locale) => {
      const user = userEvent.setup();
      const initial = night();
      const target = initial.players.find((p) => p.role === "citizen")!;
      const shooter = initial.players.find((p) => p.team === "black")!;
      const changed = vi.fn();
      const accepted = vi.fn();
      render(
        <I18nProvider locale={locale}>
          <Harness
            initial={toggleAllMafiaShotsForTarget(initial, target.seat)}
            changed={changed}
            accepted={accepted}
          />
        </I18nProvider>,
      );
      expect(
        screen.queryByText(
          locale === "en"
            ? "Call every seat: 1–10, even inactive."
            : "Назовите все номера 1–10, включая выбывших.",
        ),
      ).toBeNull();
      const toggle = screen.getByRole("button", {
        name:
          locale === "en" ? "Observed multiple shooting" : "Зафиксирована многократная стрельба",
      });
      const evaluate = screen.getByRole("button", {
        name: locale === "en" ? "Evaluate Mafia shots" : "Определить результат выстрелов мафии",
      });
      const actions = document.querySelectorAll(".phase-action-row > button");
      expect(actions).toHaveLength(3);
      expect(actions[0]).toHaveAccessibleName(
        locale === "en" ? "Reset shot assignments" : "Сбросить назначения выстрелов",
      );
      expect(actions[0]).toBeEnabled();
      expect(actions[1]).toBe(toggle);
      expect(actions[2]).toBe(evaluate);
      for (const action of [toggle, evaluate]) {
        expect(action.textContent).toBe("");
        expect(action.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        expect(action).toHaveAttribute("title", action.getAttribute("aria-label"));
      }
      expect(toggle).toHaveAttribute("aria-pressed", "false");
      await user.click(toggle);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(accepted).not.toHaveBeenCalled();
      expect(toggle).toHaveAttribute("aria-pressed", "true");
      expect(toggle.parentElement?.textContent).toBe(toggle.textContent);
      expect(toggle).not.toHaveAttribute("aria-describedby");
      const observationButton = (seat: number) =>
        screen.getByRole("button", {
          name:
            locale === "en"
              ? `Record observed shot by #${shooter.seat} at Player ${seat}`
              : `Записать наблюдаемый выстрел №${shooter.seat} в игрока Player ${seat}`,
        });
      expect(observationButton(target.seat)).toHaveClass("is-selected");
      expect(observationButton(target.seat)).not.toHaveClass("has-additional-shots");
      for (let repeat = 0; repeat < 12; repeat++) await user.click(observationButton(target.seat));
      await user.click(observationButton(10));
      expect(observationButton(target.seat)).toHaveClass("is-selected", "has-additional-shots");
      expect(
        observationButton(target.seat).querySelector(".additional-shot-count"),
      ).toHaveTextContent("+12");
      expect(observationButton(10).querySelector(".additional-shot-count")).toHaveTextContent("+1");
      expect(observationButton(target.seat)).toHaveAttribute(
        "aria-description",
        locale === "en" ? "Additional shots recorded: 12" : "Дополнительных выстрелов: 12",
      );
      expect(observationButton(10)).toHaveClass("has-additional-shots");
      expect(observationButton(10)).not.toHaveClass("is-selected");
      expect(observationButton(10)).toHaveAttribute("aria-pressed", "true");
      expect(toggle.parentElement?.textContent).toBe(toggle.textContent);
      expect(accepted.mock.lastCall?.[0]).toEqual({
        type: "mafia.shots-observed",
        payload: {
          shotAssignments: toggleAllMafiaShotsForTarget(initial, target.seat).shotAssignments,
          observations: [{ shooterSeat: shooter.seat, targetSeat: 10 }],
        },
      });
      expect(changed.mock.lastCall?.[0].shotAssignments).toEqual(
        toggleAllMafiaShotsForTarget(initial, target.seat).shotAssignments,
      );
      expect(changed.mock.lastCall?.[0].shotObservations).toHaveLength(13);
      await user.click(toggle);
      expect(toggle).toHaveAttribute("aria-pressed", "false");
      const correction = screen.getByRole("button", {
        name:
          locale === "en"
            ? `Assign shooter ${shooter.seat} to target Player 10`
            : `Назначить цель для стрелка ${shooter.seat}: Player 10`,
      });
      expect(correction).toHaveClass("has-additional-shots");
      expect(correction).toHaveAttribute("aria-pressed", "false");
      expect(correction).toHaveAttribute(
        "aria-description",
        locale === "en" ? "Additional shots recorded: 1" : "Дополнительных выстрелов: 1",
      );
      await user.click(toggle);
      expect(changed.mock.lastCall?.[0].shotObservations).toHaveLength(13);
      await user.click(evaluate);
      expect(changed.mock.lastCall?.[0]).toMatchObject({
        phase: "night-mafia-result",
        nightResult: { kind: "miss" },
      });
      expect(
        changed.mock.lastCall?.[0].players.every((p: { status: string }) => p.status === "active"),
      ).toBe(true);
    },
  );

  it.each(["en", "ru"] as const)(
    "shows morning without a Best Move entry button after an explicit skip in %s",
    (locale) => {
      const initial = night();
      const victim = initial.players.find((p) => p.role === "citizen")!;
      const resolved = skipSheriffCheck(
        skipDonCheck(
          completeMafiaShots(
            resolveMafiaShots(toggleAllMafiaShotsForTarget(initial, victim.seat)).game,
          ),
        ),
      );
      const skipped = applyGameEvent(
        applyGameEvent(resolved, { type: "phase.changed", payload: { to: "best-move" } }),
        { type: "best-move.skipped", payload: {} },
      );
      render(
        <I18nProvider locale={locale}>
          <NightStage game={skipped} onGameChange={vi.fn()} onEvent={vi.fn()} />
        </I18nProvider>,
      );
      expect(
        screen.queryByRole("button", {
          name: locale === "en" ? "Record Best Move" : "Записать лучший ход",
        }),
      ).toBeNull();
      expect(
        screen.getByRole("button", {
          name: locale === "en" ? "Announce morning" : "Объявить утро",
        }),
      ).toBeEnabled();
      const morning = screen.getByRole("status");
      expect(morning.querySelector(".table-player-name")).toHaveTextContent(playerLabel(victim));
      expect(morning.querySelector(".game-details")).toHaveTextContent(
        `${locale === "en" ? "Seat" : "Место"} ${victim.seat}`,
      );
    },
  );

  it("does not turn split assignments into an actual-multiple-shot observation", async () => {
    const user = userEvent.setup();
    const initial = night();
    const shooters = initial.players.filter((p) => p.team === "black");
    const changed = vi.fn();
    const accepted = vi.fn();
    render(
      <Harness
        initial={{
          ...initial,
          shotAssignments: Object.fromEntries(shooters.map((p, i) => [p.seat, i + 1])),
        }}
        changed={changed}
        accepted={accepted}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Evaluate Mafia shots" }));
    expect(accepted.mock.lastCall?.[0]).toMatchObject({
      type: "mafia.shots-resolved",
      payload: { result: { kind: "miss" } },
    });
    expect(
      accepted.mock.calls.some(([draft]) => draft.type === "mafia.multiple-shot-observed"),
    ).toBe(false);
    expect(changed.mock.lastCall?.[0].actualMultipleShotSeats).toEqual([]);
  });

  it("allows every seat as a shooting target, including an already inactive player", async () => {
    const user = userEvent.setup();
    const initial = night();
    const inactive = initial.players.find((p) => p.role === "citizen")!;
    const changed = vi.fn();
    const accepted = vi.fn();
    render(
      <Harness
        initial={{
          ...initial,
          players: initial.players.map((p) =>
            p.seat === inactive.seat ? { ...p, status: "eliminated" } : p,
          ),
        }}
        changed={changed}
        accepted={accepted}
      />,
    );
    const target = screen.getByRole("button", {
      name: `Assign all Mafia shots to Player ${inactive.seat}`,
    });
    expect(target).toBeEnabled();
    await user.click(target);
    await user.click(screen.getByRole("button", { name: "Evaluate Mafia shots" }));
    expect(changed.mock.lastCall?.[0]).toMatchObject({
      nightResult: { kind: "no-effect", targetSeat: inactive.seat },
    });
  });
});
