import { useLayoutEffect, useRef, type Ref } from "react";
import { countVotes } from "@mafia/game-domain";
import type { GameState } from "@mafia/game-domain";
import { Hand } from "lucide-react";
import { useMessages } from "../../i18n/I18nProvider.js";
import { gameMessages } from "../../i18n/messages/game.js";

import { getNominationSupporterSeats } from "../timeline/nomination-history.js";

import { TimerControls, type TimerControlsHandle } from "../timer/TimerControls.js";
import { usePlayerDisplayName } from "../players/player-display.js";
import { LiquidCardGlass } from "../theme/LiquidCardGlass.js";

export interface GameUtilityPanelsProps {
  readonly timerRef?: Ref<TimerControlsHandle>;
  readonly game: GameState | null;
  readonly phaseControlsTargetRef?: Ref<HTMLDivElement>;
  readonly onSelectVotingCandidate?: (seat: number) => void;
}

export const GameUtilityPanels = ({
  timerRef,
  game,
  phaseControlsTargetRef,
  onSelectVotingCandidate,
}: GameUtilityPanelsProps) => {
  const { t } = useMessages(gameMessages);

  const displayName = usePlayerDisplayName();
  const nominationTotals = game === null ? {} : countVotes(game);
  const currentCandidate = game?.phase === "voting" ? game.ballot?.selectedCandidateSeat : null;
  const selectedRow = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    const row = selectedRow.current;
    const list = row?.parentElement;
    if (!row || !list) return;
    // Keep the highlighted nominee in view without scrolling the clock or table.
    const reveal = () => {
      const bounds = list.getBoundingClientRect();
      const item = row.getBoundingClientRect();
      if (item.top < bounds.top) list.scrollTop -= Math.ceil(bounds.top - item.top);
      else if (item.bottom > bounds.bottom)
        list.scrollTop += Math.ceil(item.bottom - bounds.bottom);
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [currentCandidate]);
  const daytime =
    game !== null &&
    ([
      "day",
      "voting",
      "voting-cancelled",
      "car-crash",
      "car-crash-decision",
      "car-crash-result",
      "car-crash-skipped",
    ].includes(game.phase) ||
      (game.phase === "goodbye-speech" && game.goodbyeNext === "night"));
  const showVotingOrder = daytime && game.nominations.length > 0;
  const activeSeats = (game?.players ?? [])
    .filter(({ status }) => status === "active")
    .map(({ seat }) => seat);
  const tiedSeats = new Set(game?.carCrashSeats ?? []);
  const skippedCarCrash =
    game?.phase === "car-crash-skipped" ||
    (game?.phase === "car-crash-decision" &&
      tiedSeats.size === activeSeats.length &&
      activeSeats.every((seat) => tiedSeats.has(seat)));
  const showVoteTotals =
    game?.phase === "voting" ||
    game?.phase === "voting-cancelled" ||
    game?.phase === "car-crash" ||
    (game?.phase === "car-crash-decision" && !skippedCarCrash) ||
    game?.phase === "car-crash-result" ||
    game?.phase === "goodbye-speech";

  return (
    <>
      <div className="utility-panel-section" data-panel="timer">
        <TimerControls ref={timerRef} />
        <div ref={phaseControlsTargetRef} className="table-advance timer-advance" />
      </div>
      {showVotingOrder ? (
        <div className="utility-panel-section" data-panel="voting">
          <section className="nomination-panel" aria-label={t("utility.votingOrder")}>
            <p className="eyebrow">{t("utility.votingOrder")}</p>

            {game === null || game.nominations.length === 0 ? (
              <p className="muted">{t("utility.noNominations")}</p>
            ) : (
              <ol>
                {game.nominations.map((nomination) => {
                  const { candidateSeat, nominatorSeat } = nomination;
                  const supporters = getNominationSupporterSeats(nomination);
                  const candidate = game.players.find(({ seat }) => seat === candidateSeat);
                  const nominator = game.players.find(({ seat }) => seat === nominatorSeat);
                  const current = candidateSeat === currentCandidate;
                  return (
                    <li
                      key={candidateSeat}
                      ref={current ? selectedRow : undefined}
                      data-player-glass="nomination"
                      className={current ? "is-voting-highlight" : undefined}
                      aria-current={current ? "step" : undefined}
                    >
                      <LiquidCardGlass />
                      <span className="nomination-copy">
                        <strong>
                          #{candidateSeat}{" "}
                          {candidate === undefined
                            ? t("utility.seat", { seat: candidateSeat })
                            : displayName(candidate)}
                        </strong>
                        <span
                          className="nomination-initiator"
                          role="img"
                          aria-label={t("utility.initiatedBy", {
                            seat: nominatorSeat,
                            name:
                              nominator === undefined
                                ? t("utility.seat", { seat: nominatorSeat })
                                : displayName(nominator),
                          })}
                        >
                          <Hand aria-hidden="true" />
                          <span className="nomination-initiator-name">
                            #{nominatorSeat}{" "}
                            {nominator === undefined
                              ? t("utility.seat", { seat: nominatorSeat })
                              : displayName(nominator)}
                          </span>
                        </span>
                        {supporters.length === 0 ? null : (
                          <span
                            className="nomination-support-count"
                            role="img"
                            aria-label={t("table.supportCount", { count: supporters.length })}
                          >
                            +{supporters.length}
                          </span>
                        )}
                      </span>
                      {game.phase === "voting" && onSelectVotingCandidate !== undefined ? (
                        <button
                          type="button"
                          className="nomination-row-target"
                          aria-label={`#${candidateSeat} ${candidate === undefined ? t("utility.seat", { seat: candidateSeat }) : displayName(candidate)}`}
                          aria-pressed={current}
                          disabled={game.ballot?.dispute !== undefined}
                          onClick={() => onSelectVotingCandidate(candidateSeat)}
                        />
                      ) : null}
                      {showVoteTotals ? (
                        <span className="nomination-total">
                          {nominationTotals[candidateSeat] ?? 0}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </div>
      ) : null}
    </>
  );
};
