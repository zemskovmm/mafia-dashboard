import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import * as domain from "@mafia/game-domain";
import { I18nProvider } from "../../i18n/I18nProvider.js";
import { FederationBestMoveStage } from "./FederationBestMoveStage.js";

const bestMove = () => {
  let setup = domain.beginRoleDraw(
    domain.createSetup(
      Array.from({ length: 10 }, (_, index) => ({ id: `player-${index + 1}`, seat: index + 1 })),
    ),
    domain.createSeededRandom(13),
  );
  for (let seat = 1; seat <= 10; seat++) setup = domain.drawRoleForSeat(setup, seat);
  let game = domain.createGame(domain.completeRoleDraw(setup));
  while (game.phase !== "day") game = domain.advanceOpeningPhase(game);
  const victim = game.players.find((player) => player.role === "citizen")!;
  const shots = domain.toggleAllMafiaShotsForTarget(domain.beginNight(game), victim.seat);
  const checks = domain.completeMafiaShots(domain.resolveMafiaShots(shots).game);
  return domain.completeNight(domain.skipSheriffCheck(domain.skipDonCheck(checks)));
};

describe("FederationBestMoveStage", () => {
  it.each(["en", "ru"] as const)(
    "offers localized Skip and Record icons in one row for a restored %s draft",
    async (locale) => {
      const user = userEvent.setup();
      const game = bestMove();
      const targets = game.players.filter((p) => p.seat !== game.bestMove!.playerSeat);
      const accepted = vi.fn();
      const stage = (count: number, blocked = false) => (
        <I18nProvider locale={locale}>
          <FederationBestMoveStage
            game={{
              ...game,
              bestMove: {
                ...game.bestMove!,
                selectedSeats: targets.slice(0, count).map((player) => player.seat),
              },
            }}
            hostName="Host"
            blocked={blocked}
            onAcceptedEvent={accepted}
            onGameChange={vi.fn()}
            onEvent={vi.fn()}
          />
        </I18nProvider>
      );
      const { rerender } = render(stage(2));
      const skip = screen.getByRole("button", {
        name: locale === "en" ? "Skip Best Move" : "Пропустить лучший ход",
      });
      const record = screen.getByRole("button", {
        name: locale === "en" ? "Record Best Move" : "Записать лучший ход",
      });
      const row = document.querySelectorAll(".phase-action-row > button");
      expect(row).toHaveLength(2);
      expect(row[0]).toBe(skip);
      expect(row[1]).toBe(record);
      for (const action of [skip, record]) {
        expect(action.textContent).toBe("");
        expect(action).toHaveAttribute("title", action.getAttribute("aria-label"));
        expect(action.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
      }
      expect(skip).toBeEnabled();
      expect(record).toBeDisabled();
      await user.click(skip);
      expect(accepted).toHaveBeenCalledExactlyOnceWith({ type: "best-move.skipped", payload: {} });
      rerender(stage(3, true));
      expect(skip).toBeDisabled();
      expect(record).toBeDisabled();
      rerender(stage(3));
      expect(record).toBeEnabled();
      expect(skip).toBeEnabled();
      await user.click(record);
      expect(accepted).toHaveBeenCalledTimes(2);
      expect(accepted).toHaveBeenLastCalledWith({ type: "best-move.recorded", payload: {} });
    },
  );
});
