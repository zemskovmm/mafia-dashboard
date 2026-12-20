import { applyGameEvent, countVotes } from "@mafia/game-domain";
import type { CanonicalGameEventDraft } from "@mafia/game-domain";
import { useMessages } from "../../i18n/I18nProvider.js";
import { votingMessages } from "../../i18n/messages/voting.js";
import { HostBoard } from "../game/HostBoard.js";
import { TableStatus } from "../game/TableStatus.js";
import { usePlayerDisplayName } from "../players/player-display.js";
import type { VotingStageProps } from "./VotingStage.js";
import { getNominationSupporterSeats } from "../timeline/nomination-history.js";

import "./FederationBallot.css";

export const FederationBallot = ({
  game,
  onAcceptedEvent,
  onGameChange,
  onEvent,
  onFoul,
  hostName,
  privacyHidden,
  onSeatPenalty,
  canResolve,
  onResolve,
}: VotingStageProps & { readonly canResolve: boolean; readonly onResolve: () => void }) => {
  const { t } = useMessages(votingMessages);
  const displayName = usePlayerDisplayName();
  const ballot = game.ballot;
  if (ballot === undefined) return null;
  const liveSeat = ballot.selectedCandidateSeat;
  const candidate = game.players.find(({ seat }) => seat === liveSeat)!;
  const totals = countVotes(game);
  const nominations = new Map(
    game.nominations.map((nomination) => [
      nomination.candidateSeat,
      getNominationSupporterSeats(nomination).length,
    ]),
  );
  const paused = ballot.dispute !== undefined;
  const open = !paused && !ballot.reviewedCandidateSeats.includes(liveSeat);

  const candidateIndex = game.turnOrder.indexOf(liveSeat);
  const nextSeat = game.turnOrder[candidateIndex + 1];
  // The domain also accepts conclusive partial results for replay, not live entry.
  const complete = game.players.every(
    ({ status, seat }) => status !== "active" || game.voteAssignments[seat] !== undefined,
  );
  const finish = nextSeat === undefined || complete;
  const blocked = paused || (finish && (!complete || !canResolve));
  const submit = (event: CanonicalGameEventDraft) => {
    if (onAcceptedEvent !== undefined) onAcceptedEvent(event);
    else {
      onGameChange(applyGameEvent(game, event));
      onEvent(event.type, { ...event.payload });
    }
  };
  const advance = () => {
    if (nextSeat !== undefined && !paused)
      submit({ type: "voting.candidate-selected", payload: { candidateSeat: nextSeat } });
  };
  return (
    <div className="federation-ballot-workspace">
      <HostBoard
        animateActive
        hostName={hostName}
        privacyHidden={privacyHidden}
        onSeatPenalty={onSeatPenalty}
        seats={game.players.map((player) => ({
          playerId: player.id,
          ...player,
          name: displayName(player),
          muted: player.mutePending,
          nominated: nominations.has(player.seat),
          supportCount: nominations.get(player.seat) ?? 0,
          votingCandidate: player.seat === liveSeat,
          currentVoter: game.voteAssignments[player.seat] === ballot.selectedCandidateSeat,
          voted: game.voteAssignments[player.seat] !== undefined,
          inactive: player.status !== "active",
          voteTargetSeat: game.voteAssignments[player.seat],
        }))}
        onSeatFoul={onFoul}
        seatActionDisabled={(seat) =>
          seat.status !== "active" ||
          !open ||
          ballot.reviewedCandidateSeats.includes(game.voteAssignments[seat.seat] ?? -1)
        }
        seatActionLabel={(seat) =>
          game.voteAssignments[seat.seat] !== undefined
            ? t("votedForSeat", { name: seat.name, seat: game.voteAssignments[seat.seat]! })
            : t("voteAs", { voter: seat.name, candidate: displayName(candidate) })
        }
        onSeatClick={(voterSeat) =>
          submit({
            type: "vote.recorded",
            payload: {
              voterSeat,
              candidateSeat: game.voteAssignments[voterSeat] === liveSeat ? null : liveSeat,
            },
          })
        }
        center={
          <TableStatus
            className="table-vote-center"
            label={t("candidateLabel")}
            status={t("voting")}
            player={displayName(candidate)}
          >
            <span>
              {t("candidate", { current: candidateIndex + 1, total: game.turnOrder.length })}
              {" · "}
              {t("votes", { count: totals[liveSeat] ?? 0 })}
            </span>
            {paused ? <span role="alert">{t("pausedDispute")}</span> : null}
          </TableStatus>
        }
        advance={
          <button
            type="button"
            data-tutorial-action={finish ? "finish-voting" : "next-candidate"}
            disabled={blocked}
            onClick={blocked ? undefined : finish ? onResolve : advance}
          >
            {t(finish ? "resolveVoting" : "nextCandidate")}
          </button>
        }
      />
    </div>
  );
};
