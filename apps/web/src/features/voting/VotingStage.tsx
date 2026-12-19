import { useEffect, useRef } from "react";
import {
  applyGameEvent,
  beginNight,
  completeCarCrashResult,
  getCollectiveLiftEligibility,
  resolveVote,
} from "@mafia/game-domain";
import type { CanonicalGameEventDraft, GameState, LegalVotingSkipReason } from "@mafia/game-domain";
import { useMessages } from "../../i18n/I18nProvider.js";
import { votingMessages } from "../../i18n/messages/voting.js";
import { HostBoard } from "../game/HostBoard.js";
import { TableStatus } from "../game/TableStatus.js";
import { usePlayerDisplayName } from "../players/player-display.js";
import type { RulePassage } from "../rules/rules-types.js";

import { BallotRuling } from "./BallotRuling.js";
import { FederationBallot } from "./FederationBallot.js";
import { FederationCollectiveBallot } from "./FederationCollectiveBallot.js";

type Ruling = LegalVotingSkipReason | "host-skipped";

const passages = {
  "disciplinary-cancellation": { chapter: "discipline", item: 1, sentence: 1 },
  "all-active": { chapter: "ties", item: 1, sentence: 1 },
  "nine-three-restricted": { chapter: "ties", item: 2, sentence: 0 },
  "zero-round-five": { chapter: "ties", item: 2, sentence: 1 },
  "no-nominees": { chapter: "voting", item: 1, sentence: 0 },
  "zero-round-sole-nominee": { chapter: "voting", item: 1, sentence: 1 },
  "host-skipped": { chapter: "voting", item: 2, sentence: 0 },
} as const satisfies Record<Ruling, RulePassage>;

const votingRuling = (game: GameState): Ruling | undefined => {
  if (game.phase === "voting-cancelled") {
    if (game.votingCancellation?.reason === "host-skipped") return "host-skipped";
    return game.ballotSkipReason ?? "disciplinary-cancellation";
  }
  if (game.phase !== "car-crash-skipped" && game.phase !== "car-crash-decision") return;
  if (game.phase === "car-crash-skipped" && game.ballotSkipReason) return game.ballotSkipReason;
  // Restored ties can predate an explicit reason. Never re-evaluate a recorded ruling.
  const eligibility = getCollectiveLiftEligibility(game, game.carCrashSeats ?? []);
  if (!eligibility.permitted) return eligibility.reason;
  return game.phase === "car-crash-skipped" ? "all-active" : undefined;
};

export interface VotingStageProps {
  readonly game: GameState;
  readonly onGameChange: (game: GameState) => void;
  readonly onResolved: (game: GameState, seats: readonly number[]) => void;
  readonly onEvent: (type: string, payload: Record<string, unknown>) => void;
  readonly onAcceptedEvent?: (event: CanonicalGameEventDraft) => void;
  readonly hostName?: string;
  readonly privacyHidden?: boolean;
  readonly onSeatPenalty?: (seat: number) => void;
  readonly onFoul?: (seat: number) => void;
}

export const VotingStage = ({
  game,
  onGameChange,
  onResolved,
  onEvent,
  onAcceptedEvent,
  hostName: suppliedHostName,
  privacyHidden = false,
  onSeatPenalty,
  onFoul,
}: VotingStageProps) => {
  const { formatList, t } = useMessages(votingMessages);
  const displayName = usePlayerDisplayName();
  const hostName = suppliedHostName ?? t("host");
  const resolutionSubmittedRef = useRef(false);
  useEffect(() => {
    if (game.phase !== "voting") resolutionSubmittedRef.current = false;
  }, [game.phase]);
  const canResolve = (() => {
    if (game.phase !== "voting") return false;
    try {
      resolveVote(game);
      return true;
    } catch {
      return false;
    }
  })();

  const beginNightFromAcceptedState = () => {
    if (onAcceptedEvent !== undefined) {
      onAcceptedEvent({
        type: "phase.changed",
        payload: { to: "night-mafia" },
      });
      return;
    }
    const next = beginNight(game);
    onGameChange(next);
    onEvent("phase.changed", { from: game.phase, to: next.phase });
  };

  const resolve = () => {
    if (resolutionSubmittedRef.current || !canResolve) return;
    const result = resolveVote(game);
    resolutionSubmittedRef.current = true;
    if (onAcceptedEvent !== undefined) {
      const voteAssignments = Object.fromEntries(
        Object.entries(game.voteAssignments).flatMap(([seat, candidateSeat]) =>
          candidateSeat === undefined ? [] : [[Number(seat), candidateSeat]],
        ),
      );
      onAcceptedEvent({
        type: "voting.resolved",
        payload: { voteAssignments, result },
      });
      return;
    }
    const event: CanonicalGameEventDraft = {
      type: "voting.resolved",
      payload: {
        voteAssignments: Object.fromEntries(
          Object.entries(game.voteAssignments).filter(
            (entry): entry is [string, number] => entry[1] !== undefined,
          ),
        ),
        result,
      },
    };
    onGameChange(applyGameEvent(game, event));
    onEvent(event.type, event.payload);
  };

  if (game.phase === "voting") {
    return (
      <FederationBallot
        onSeatPenalty={onSeatPenalty}
        game={game}
        onGameChange={onGameChange}
        onResolved={onResolved}
        onEvent={onEvent}
        onAcceptedEvent={onAcceptedEvent}
        hostName={hostName}
        privacyHidden={privacyHidden}
        onFoul={onFoul}
        canResolve={canResolve}
        onResolve={resolve}
      />
    );
  }

  const ruling = votingRuling(game);
  if (ruling) {
    const passage = passages[ruling];
    const status =
      ruling === "host-skipped"
        ? t("hostSkipped")
        : ruling === "disciplinary-cancellation"
          ? t("votingCancelled")
          : t(passage.chapter === "ties" ? "eliminateAllSkipped" : "votingSkipped");
    const question =
      ruling === "host-skipped"
        ? t("normalFinish")
        : t(ruling === "disciplinary-cancellation" ? "whyCancelled" : "whySkipped");
    return (
      <HostBoard
        onSeatPenalty={onSeatPenalty}
        hostName={hostName}
        privacyHidden={privacyHidden}
        seats={game.players.map((player) => ({
          playerId: player.id,
          ...player,
          name: displayName(player),
          muted: player.mutePending,
          current: game.carCrashSeats?.includes(player.seat),
          inactive: player.status !== "active",
        }))}
        onSeatFoul={onFoul}
        center={
          <TableStatus
            label={status}
            status={
              <BallotRuling game={game} status={status} question={question} passage={passage} />
            }
          />
        }
        advance={
          game.phase !== "car-crash-decision" && (
            <button type="button" onClick={beginNightFromAcceptedState}>
              {t("beginNight")}
            </button>
          )
        }
      />
    );
  }

  if (game.phase === "car-crash-decision") {
    return (
      <FederationCollectiveBallot
        onSeatPenalty={onSeatPenalty}
        game={game}
        onGameChange={onGameChange}
        onResolved={onResolved}
        onEvent={onEvent}
        onAcceptedEvent={onAcceptedEvent}
        onFoul={onFoul}
        hostName={hostName}
        privacyHidden={privacyHidden}
      />
    );
  }

  if (game.phase === "car-crash-result" && game.carCrashResult !== undefined) {
    const result = game.carCrashResult;
    const names = formatList(
      result.seats.map((seat) => {
        const player = game.players.find((candidate) => candidate.seat === seat);
        return player === undefined ? t("seat", { seat }) : displayName(player);
      }),
    );
    return (
      <HostBoard
        hostName={hostName}
        privacyHidden={privacyHidden}
        seats={game.players.map((player) => ({
          playerId: player.id,
          ...player,
          name: displayName(player),
          muted: player.mutePending,
          current: result.seats.includes(player.seat),
          provisionalDeceased: result.eliminate && result.seats.includes(player.seat),
        }))}
        onSeatPenalty={onSeatPenalty}
        onSeatFoul={onFoul}
        center={
          <TableStatus
            className="table-vote-center"
            label={t("carCrashResult")}
            status={t("carCrashResult")}
          >
            <span>{result.eliminate ? t("eliminated") : t("playersStay")}</span>
            <span>{names}</span>
            <span>
              {t("eliminateVotes", {
                yesVotes: result.yesVotes,
                eligibleVoters: result.eligibleVoters,
              })}
            </span>
          </TableStatus>
        }
        advance={
          <button
            type="button"
            onClick={() => {
              const next = completeCarCrashResult(game);
              if (onAcceptedEvent !== undefined) {
                onAcceptedEvent({
                  type: "phase.changed",
                  payload: { to: next.phase },
                });
              } else {
                onGameChange(next);
                onEvent("phase.changed", { from: game.phase, to: next.phase });
              }
            }}
          >
            {t("continue")}
          </button>
        }
      />
    );
  }

  return null;
};
