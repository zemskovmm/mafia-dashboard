import {
  getCollectiveLiftEligibility,
  resolveCompletedCarCrashCount,
  acceptCompletedCarCrashCount,
} from "@mafia/game-domain";
import { useMessages } from "../../i18n/I18nProvider.js";
import { votingMessages } from "../../i18n/messages/voting.js";
import { HostBoard } from "../game/HostBoard.js";
import { TableStatus } from "../game/TableStatus.js";
import { usePlayerDisplayName } from "../players/player-display.js";
import { BallotRuling } from "./BallotRuling.js";
import { useBallotConfirmation } from "./useBallotConfirmation.js";
import type { VotingStageProps } from "./VotingStage.js";
import "./FederationBallot.css";

export const FederationCollectiveBallot = ({
  game,
  onAcceptedEvent,
  onGameChange,
  onEvent,
  onFoul,
  hostName,
  privacyHidden,
  onSeatPenalty,
}: VotingStageProps) => {
  const { t } = useMessages(votingMessages);
  const displayName = usePlayerDisplayName();
  const { confirm, invalidate } = useBallotConfirmation(game);
  const eligibility = getCollectiveLiftEligibility(game, game.carCrashSeats ?? []);
  const voters = game.players.filter((p) => p.status === "active");
  const votes = game.carCrashVotes ?? {};
  const yesVotes = voters.filter((p) => votes[p.seat] === true).length;
  const required = Math.floor(voters.length / 2) + 1;
  let canResolve = false;
  try {
    resolveCompletedCarCrashCount(game);
    canResolve = true;
  } catch {
    /* Completion still validates phase, eligibility and recorded voter inputs. */
  }
  const resolve = () => {
    if (!canResolve) return;
    const result = resolveCompletedCarCrashCount(game);
    const acceptedVotes = Object.fromEntries(
      Object.entries(votes).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
    if (onAcceptedEvent !== undefined)
      onAcceptedEvent({
        type: "car-crash.count-completed",
        payload: { votes: acceptedVotes, result },
      });
    else {
      onGameChange(acceptCompletedCarCrashCount(game));
      onEvent("car-crash.count-completed", { votes, result });
    }
  };
  return (
    <div className="federation-ballot-workspace">
      <HostBoard
        hostName={hostName}
        privacyHidden={privacyHidden}
        onSeatPenalty={onSeatPenalty}
        seats={game.players.map((p) => ({
          playerId: p.id,
          ...p,
          name: displayName(p),
          muted: p.mutePending,
          inactive: p.status !== "active",
          voted: votes[p.seat] !== undefined,
          pressed: votes[p.seat] === true,
          votingHighlight: votes[p.seat] === true,
        }))}
        seatActionDisabled={(seat) => seat.status !== "active" || !eligibility.permitted}
        seatActionLabel={(seat) => t("voteAsEliminateAll", { name: seat.name })}
        onSeatClick={(seat) => {
          if (!eligibility.permitted) return;
          invalidate();
          onGameChange({ ...game, carCrashVotes: { ...votes, [seat]: !votes[seat] } });
        }}
        onSeatFoul={onFoul}
        center={
          <TableStatus
            className="table-vote-center lift-summary"
            label={t("carCrashDecision")}
            status={
              <BallotRuling
                game={game}
                status={t("eliminateAllPlayers")}
                question={t("liftThreshold")}
                passage={{ chapter: "ties", item: 1, sentence: 0 }}
              />
            }
          >
            <span>
              {t("eliminateVotes", { yesVotes, eligibleVoters: voters.length })}
              {" · "}
              {t("requiredVotes", { required })}
            </span>
          </TableStatus>
        }
        advance={
          canResolve && (
            <button
              type="button"
              data-tutorial-action="finish-voting"
              onClick={() => confirm(yesVotes, resolve)}
            >
              {t("resolveVoting")}
            </button>
          )
        }
      />
    </div>
  );
};
