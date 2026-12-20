import { useContext, useState, type CSSProperties } from "react";
import { RotateCcw, ScanSearch, SkipForward, ThumbsDown, ThumbsUp } from "lucide-react";
import {
  applyGameEvent,
  completeMafiaShots,
  completeNight,
  continueDonCheck,
  continueSheriffCheck,
  getNightCheckWindowsToOpen,
  getMafiaShotResult,
  isNightCheckEligible,
  performDonCheck,
  performSheriffCheck,
  resolveMafiaShots,
  recordShotObservations,
  skipDonCheck,
  skipSheriffCheck,
  toggleAllMafiaShotsForTarget,
  toggleMafiaShot,
} from "@mafia/game-domain";
import type { CanonicalGameEventDraft, GameState, NightShotResult } from "@mafia/game-domain";
import { useMessages } from "../../i18n/I18nProvider.js";
import { nightMessages } from "../../i18n/messages/night.js";
import { NightShootingObservation, ShotTargetIcon } from "./NightShootingObservation.js";
import type { ShootingLayout } from "./shooting-layout.js";
import type { TableSeatView } from "../table/GameTable.js";
import "./shooting-layout.css";
import "./night-status.css";
import { HostBoard, HostPresentationContext } from "../game/HostBoard.js";
import { TableStatus } from "../game/TableStatus.js";
import { usePlayerDisplayName } from "../players/player-display.js";

interface NightStageProps {
  readonly game: GameState;
  readonly shootingLayout?: ShootingLayout;
  readonly onGameChange: (game: GameState) => void;
  readonly onEvent: (type: string, payload: Record<string, unknown>) => void;
  readonly onAcceptedEvent?: (event: CanonicalGameEventDraft) => void;
  readonly hostName?: string;
  // The parent may supply the daytime toggle, but every NightStage phase is exempt.
  readonly privacyHidden?: boolean;
  readonly onSeatPenalty?: (seat: number) => void;
}

export const NightStage = ({
  game,
  shootingLayout = "original",
  onGameChange,
  onEvent,
  onAcceptedEvent,
  hostName,
  onSeatPenalty,
}: NightStageProps) => {
  const { t } = useMessages(nightMessages);
  const { view, ledger } = useContext(HostPresentationContext);
  const displayName = usePlayerDisplayName();
  const tableHostName = hostName ?? t("night.host");
  // Scope the transient mode to this shooting night; retained facts live in the domain.
  const [observationNight, setObservationNight] = useState<number | null>(null);
  const [shooter, setShooter] = useState<number | null>(null);
  const [focusedSeat, setFocusedSeat] = useState<number | null>(null);
  const observingShots = observationNight === game.day;
  const activePlayers = game.players.filter(({ status }) => status === "active");
  const donEligible = isNightCheckEligible(game, "don");
  const sheriffEligible = isNightCheckEligible(game, "sheriff");
  const acceptNightAdvance = (next: GameState, legacyPayload: Record<string, unknown> = {}) => {
    const roles = getNightCheckWindowsToOpen(game);
    const draft: CanonicalGameEventDraft = roles.length
      ? { type: "night.check-windows-opened", payload: { roles } }
      : { type: "phase.changed", payload: { to: next.phase } };
    if (onAcceptedEvent !== undefined) {
      onAcceptedEvent(draft);
      return;
    }
    onGameChange(roles.length ? applyGameEvent(game, draft) : next);
    if (draft.type === "phase.changed") {
      onEvent(draft.type, { from: game.phase, to: next.phase, ...legacyPayload });
    } else {
      onEvent(draft.type, draft.payload as Record<string, unknown>);
    }
  };
  const skipDon = () => {
    const next = skipDonCheck(game);
    if (getNightCheckWindowsToOpen(game).length) {
      acceptNightAdvance(next);
      return;
    }
    if (onAcceptedEvent !== undefined) {
      onAcceptedEvent({ type: "don.check-skipped", payload: {} });
    } else {
      onGameChange(next);
      onEvent("don.check-skipped", { day: game.day });
    }
  };
  const skipSheriff = () => {
    const next = skipSheriffCheck(game);
    if (onAcceptedEvent !== undefined) {
      onAcceptedEvent({ type: "sheriff.check-skipped", payload: {} });
    } else {
      onGameChange(next);
      onEvent("sheriff.check-skipped", { day: game.day });
    }
  };

  if (game.phase === "night-mafia") {
    const onTable = view === "table" || ledger === null;
    const layout = onTable ? shootingLayout : "original";
    const focus = layout === "focus";
    const evaluateLabel = t("night.evaluateShots");
    const evaluate = () => {
      const { secretShots: shots, result, game: next } = resolveMafiaShots(game);
      if (onAcceptedEvent) {
        onAcceptedEvent({ type: "mafia.shots-resolved", payload: { shots, result } });
      } else {
        onEvent("mafia.shots-resolved", { shots, result, day: game.day });
        onGameChange(next);
      }
    };
    const shooters = activePlayers
      .filter(({ team }) => team === "black")
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    const selectedShooter =
      onTable && !focus && shooter !== null && shooters.includes(shooter) ? shooter : null;
    const assigned = shooters.filter((seat) => game.shotAssignments[seat] !== undefined).length;
    const resetAssignments = () => {
      setObservationNight(null);
      setShooter(null);
      // Only provisional, eligible assignments are editable. Observations are accepted facts.
      let next = game;
      for (const seat of shooters) {
        const target = game.shotAssignments[seat];
        if (target !== undefined) next = toggleMafiaShot(next, seat, target);
      }
      if (next !== game) onGameChange(next);
    };
    const observe = (targetSeat: number, shooterSeats: readonly number[]) => {
      if (shooterSeats.length === 0) return;
      const observations = shooterSeats.map((shooterSeat) => ({ shooterSeat, targetSeat }));
      if (onAcceptedEvent) {
        onAcceptedEvent({
          type: "mafia.shots-observed",
          payload: {
            shotAssignments: { ...game.shotAssignments },
            observations,
          },
        });
      } else {
        onGameChange(recordShotObservations(game, observations));
        onEvent("mafia.shots-observed", { shotAssignments: game.shotAssignments, observations });
      }
    };
    const act = (target: number, source: number | null) => {
      if (observingShots) observe(target, source === null ? shooters : [source]);
      else if (source === null) onGameChange(toggleAllMafiaShotsForTarget(game, target));
      else onGameChange(toggleMafiaShot(game, source, target));
    };
    const allAssigned = (target: TableSeatView) =>
      shooters.every((seat) => game.shotAssignments[seat] === target.seat);
    const actionLabel = (target: TableSeatView, source: number | null) => {
      if (source === null) {
        return t(
          observingShots
            ? "night.observeAllShots"
            : allAssigned(target)
              ? "night.removeAllShots"
              : "night.assignAllShots",
          { name: target.name },
        );
      }
      return t(
        observingShots
          ? "night.observeShooter"
          : game.shotAssignments[source] === target.seat
            ? "night.removeShooter"
            : "night.assignShooter",
        { shooter: source, target: target.name },
      );
    };
    const extraCount = (source: number, target: number) =>
      game.shotObservations?.filter(
        (shot) => shot.additional && shot.shooterSeat === source && shot.targetSeat === target,
      ).length ?? 0;
    const shotFeedback = (target: number) => {
      const marks = shooters
        .map((seat) => ({
          seat,
          selected: game.shotAssignments[seat] === target,
          count: extraCount(seat, target),
        }))
        .filter((mark) => mark.selected || mark.count);
      if (!marks.length) return {};
      const description = marks
        .flatMap(({ seat, selected, count }) => [
          ...(selected ? [t("night.assignedShooter", { shooter: seat })] : []),
          ...(count ? [t("night.extraByShooter", { shooter: seat, count })] : []),
        ])
        .join(". ");
      return {
        description,
        overlay: (
          <span className="shot-marks" aria-hidden="true" title={description}>
            {marks.map(({ seat, selected, count }) => (
              <span key={seat} className={selected ? "is-assigned" : undefined}>
                {seat}
                {count > 0 && <sup>+{count}</sup>}
              </span>
            ))}
          </span>
        ),
      };
    };
    const shooterButtons = (target: TableSeatView) =>
      shooters.map((source) => {
        const selected = game.shotAssignments[source] === target.seat;
        const additionalShots = extraCount(source, target.seat);
        return (
          <button
            type="button"
            key={source}
            className={`shooter-button${selected ? " is-selected" : ""}${additionalShots > 0 ? " has-additional-shots" : ""}`}
            aria-pressed={selected || (observingShots && additionalShots > 0)}
            aria-description={
              additionalShots > 0
                ? t("night.additionalShots", { count: additionalShots })
                : undefined
            }
            aria-label={actionLabel(target, source)}
            onClick={() => act(target.seat, source)}
          >
            #{source}
            {additionalShots > 0 && (
              <span className="additional-shot-count" aria-hidden="true">
                +{additionalShots}
              </span>
            )}
          </button>
        );
      });
    const seats = game.players.map((player) => ({
      playerId: player.id,
      ...player,
      name: displayName(player),
      mafiaShooter: player.status === "active" && player.team === "black",
      pressed: focus ? focusedSeat === player.seat : undefined,
      ...(layout === "original" ? {} : shotFeedback(player.seat)),
    }));
    const target = focus ? seats.find(({ seat }) => seat === focusedSeat) : undefined;
    const stripPressed = (source: number | null) => {
      if (!focus) return selectedShooter === source;
      if (!target) return false;
      if (source === null) return allAssigned(target);
      return (
        game.shotAssignments[source] === target.seat ||
        (observingShots && extraCount(source, target.seat) > 0)
      );
    };
    const count = t("night.shotsAssigned", { assigned, shooters: shooters.length });
    const chooseShooters = (seat: TableSeatView) => t("night.chooseShooters", { name: seat.name });
    return (
      <HostBoard
        mafiaShooting
        hostName={tableHostName}
        privacyHidden={false}
        onSeatPenalty={onSeatPenalty}
        seats={seats}
        seatFocus={target && { seat: target.seat, dismiss: () => setFocusedSeat(null) }}
        seatActionLabel={focus ? chooseShooters : (seat) => actionLabel(seat, selectedShooter)}
        onSeatClick={(seat) => {
          if (focus) setFocusedSeat(seat === focusedSeat ? null : seat);
          else act(seat, selectedShooter);
        }}
        renderSeatActions={layout === "original" ? shooterButtons : undefined}
        center={
          <TableStatus
            className="table-night-center"
            shootingLayout={layout}
            status={t("night.mafiaShots")}
            player={target?.name}
          >
            <span>{count}</span>
            {target && (
              <div
                className="focus-choices"
                role="group"
                aria-label={chooseShooters(target)}
                style={
                  {
                    "--middle": shooters.length / 2,
                    // Read left to right at the ends, top to bottom along the sides.
                    "--direction": target.seat <= 4 || target.seat === 10 ? -1 : 1,
                  } as CSSProperties
                }
              >
                <button
                  type="button"
                  aria-label={actionLabel(target, null)}
                  aria-pressed={allAssigned(target)}
                  onClick={() => act(target.seat, null)}
                >
                  {t("night.all")}
                </button>
                {shooterButtons(target)}
              </div>
            )}
          </TableStatus>
        }
        advance={
          <>
            {onTable && (
              <div className="shooter-strip" role="group" aria-label={t("night.layout.strip")}>
                {[null, ...shooters].map((seat) => {
                  const label = target
                    ? actionLabel(target, seat)
                    : seat === null
                      ? t("night.selectAll")
                      : t("night.selectShooter", { shooter: seat });
                  return (
                    <button
                      type="button"
                      key={seat ?? "all"}
                      disabled={focus && !target}
                      title={label}
                      aria-label={label}
                      aria-pressed={stripPressed(seat)}
                      data-assigned={seat !== null && game.shotAssignments[seat] !== undefined}
                      onClick={() => (target ? act(target.seat, seat) : setShooter(seat))}
                    >
                      {seat === null ? t("night.all") : `#${seat}`}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="phase-action-row">
              {onTable && (
                <button
                  type="button"
                  className="reset-shot-assignments"
                  aria-label={t("night.resetAssignments")}
                  aria-description={t("night.resetHint")}
                  title={t("night.resetHint")}
                  disabled={!assigned && !observingShots && shooter === null}
                  onClick={resetAssignments}
                >
                  <RotateCcw aria-hidden="true" />
                </button>
              )}
              <NightShootingObservation
                active={observingShots}
                iconOnly={onTable}
                onToggle={() => setObservationNight(observingShots ? null : game.day)}
              />
              <button
                type="button"
                className="evaluate-mafia-shots"
                aria-label={evaluateLabel}
                title={evaluateLabel}
                onClick={evaluate}
              >
                {onTable ? <ShotTargetIcon variant="hit" /> : evaluateLabel}
              </button>
            </div>
          </>
        }
      />
    );
  }

  if (game.phase === "night-mafia-result") {
    const result = getMafiaShotResult(game);
    return (
      <HostBoard
        onSeatPenalty={onSeatPenalty}
        hostName={tableHostName}
        privacyHidden={false}
        seats={game.players.map((player) => ({
          playerId: player.id,
          ...player,
          name: displayName(player),
          mafiaShooter: player.team === "black" && game.shotAssignments[player.seat] !== undefined,
          provisionalDeceased: result.kind === "kill" && player.seat === result.targetSeat,
        }))}
        center={<MafiaShotStatus game={game} result={result} />}
        advance={
          <button
            type="button"
            disabled={
              !!game.disciplinaryRemovals?.some(
                (r) => r.departure === "pending" || r.checkCompletionPending,
              )
            }
            onClick={() => {
              const next = completeMafiaShots(game);
              acceptNightAdvance(next);
            }}
          >
            {t("night.continue")}
          </button>
        }
      />
    );
  }

  if (game.phase === "night-don" || game.phase === "night-sheriff") {
    const don = game.phase === "night-don";
    const eligible = don ? donEligible : sheriffEligible;
    return (
      <NightCheckWindow
        key={`${game.day}:${game.phase}:${eligible}`}
        game={game}
        eligible={eligible}
        onSeatPenalty={onSeatPenalty}
        hostName={tableHostName}
        onSkip={don ? skipDon : skipSheriff}
        onCheck={(targetSeat) => {
          const check = don
            ? performDonCheck(game, targetSeat)
            : performSheriffCheck(game, targetSeat);
          const type = don ? "don.checked" : "sheriff.checked";
          if (onAcceptedEvent) {
            onAcceptedEvent({ type, payload: { targetSeat, match: check.result.match } });
          } else {
            onGameChange(check.game);
            onEvent(type, { ...check.result });
          }
        }}
      />
    );
  }

  if (game.phase === "night-don-result" && game.checkResult?.kind === "don-check") {
    const target = game.players.find(({ seat }) => seat === game.checkResult?.targetSeat);
    return (
      <HostBoard
        onSeatPenalty={onSeatPenalty}
        hostName={tableHostName}
        privacyHidden={false}
        seats={game.players.map((player) => ({
          playerId: player.id,
          ...player,
          name: displayName(player),
          mafiaShooter: donEligible && player.role === "don",
          current: player.seat === game.checkResult?.targetSeat,
        }))}
        center={
          <TableStatus
            className="night-status"
            label={t("night.donCheckResult")}
            status={t("night.donCheck")}
            player={target && displayName(target)}
          >
            <span>{game.checkResult.match ? t("night.sheriffFound") : t("night.notSheriff")}</span>
            <small>{t("night.donReadback", { seat: game.checkResult.targetSeat })}</small>
          </TableStatus>
        }
        advance={
          <button
            type="button"
            onClick={() => {
              const next = continueDonCheck(game);
              acceptNightAdvance(next);
            }}
          >
            {sheriffEligible ? t("night.proceedSheriff") : t("night.continue")}
          </button>
        }
      />
    );
  }

  if (game.phase === "night-sheriff-result" && game.checkResult?.kind === "sheriff-check") {
    const target = game.players.find(({ seat }) => seat === game.checkResult?.targetSeat);
    return (
      <HostBoard
        onSeatPenalty={onSeatPenalty}
        hostName={tableHostName}
        privacyHidden={false}
        seats={game.players.map((player) => ({
          playerId: player.id,
          ...player,
          name: displayName(player),
          sheriffHighlight: sheriffEligible && player.role === "sheriff",
          current: player.seat === game.checkResult?.targetSeat,
        }))}
        center={
          <TableStatus
            className="night-status"
            label={t("night.sheriffCheckResult")}
            status={t("night.sheriffCheck")}
            player={target && displayName(target)}
          >
            <span>{game.checkResult.match ? t("night.mafiaFound") : t("night.notMafia")}</span>
            <small>
              {game.checkResult.match ? (
                <ThumbsDown aria-hidden="true" />
              ) : (
                <ThumbsUp aria-hidden="true" />
              )}
              {t(
                game.checkResult.match ? "night.sheriffBlackReadback" : "night.sheriffRedReadback",
                {
                  seat: game.checkResult.targetSeat,
                },
              )}
            </small>
          </TableStatus>
        }
        advance={
          <button
            type="button"
            onClick={() => {
              const next = continueSheriffCheck(game);
              if (onAcceptedEvent !== undefined) {
                onAcceptedEvent({
                  type: "phase.changed",
                  payload: { to: next.phase },
                });
              } else onGameChange(next);
            }}
          >
            {t("night.continue")}
          </button>
        }
      />
    );
  }

  if (game.phase === "night-resolution") {
    const sheriffPending = getNightCheckWindowsToOpen(game).length > 0;
    return (
      <HostBoard
        onSeatPenalty={onSeatPenalty}
        hostName={tableHostName}
        privacyHidden={false}
        seats={game.players.map((player) => ({
          playerId: player.id,
          ...player,
          name: displayName(player),
        }))}
        center={
          sheriffPending || !game.nightResult ? (
            <TableStatus
              className="night-status"
              status={t(sheriffPending ? "night.sheriffPending" : "night.stageComplete")}
            />
          ) : (
            <MafiaShotStatus game={game} result={game.nightResult} />
          )
        }
        advance={
          <button
            type="button"
            disabled={
              !!game.disciplinaryRemovals?.some(
                (r) => r.departure === "pending" || r.checkCompletionPending,
              )
            }
            onClick={() => {
              const next = completeNight(game);
              acceptNightAdvance(next, { day: next.day });
            }}
          >
            {t(sheriffPending ? "night.proceedSheriff" : "night.announceMorning")}
          </button>
        }
      />
    );
  }

  return (
    <section className="night-stage">
      <h2>{t("night.stageComplete")}</h2>
    </section>
  );
};

// The draft belongs to this check window, not to one of the two board renderers.
const NightCheckWindow = ({
  game,
  eligible,
  hostName,
  onSeatPenalty,
  onSkip,
  onCheck,
}: Pick<NightStageProps, "game" | "hostName" | "onSeatPenalty"> & {
  readonly eligible: boolean;
  readonly onSkip: () => void;
  readonly onCheck: (seat: number) => void;
}) => {
  const { t } = useMessages(nightMessages);
  const displayName = usePlayerDisplayName();
  const [targetSeat, setTargetSeat] = useState<number>();
  const target = game.players.find(({ seat }) => seat === targetSeat);
  const don = game.phase === "night-don";
  const checkLabel = t(don ? "night.donCheck" : "night.sheriffCheck");
  const skipLabel = t(don ? "night.skipDon" : "night.skipSheriff");
  const mustComplete = game.disciplinaryRemovals?.some(
    (r) => r.stage === (don ? "don-check" : "sheriff-check") && r.checkCompletionPending,
  );
  return (
    <HostBoard
      onSeatPenalty={onSeatPenalty}
      hostName={hostName}
      privacyHidden={false}
      seats={game.players.map((player) => ({
        playerId: player.id,
        ...player,
        name: displayName(player),
        mafiaShooter: eligible && don && player.role === "don",
        sheriffHighlight: eligible && !don && player.role === "sheriff",
        nightCheckHighlight: eligible && player.role === (don ? "don" : "sheriff"),
        pressed: player.seat === targetSeat,
        votingHighlight: player.seat === targetSeat,
      }))}
      seatActionLabel={
        eligible
          ? (seat) =>
              t(don ? "night.donCheckTarget" : "night.sheriffCheckTarget", { name: seat.name })
          : undefined
      }
      seatActionDisabled={() => !eligible}
      onSeatClick={
        eligible ? (seat) => setTargetSeat(seat === targetSeat ? undefined : seat) : undefined
      }
      center={
        <TableStatus
          className="night-status"
          status={checkLabel}
          player={target && displayName(target)}
        >
          <span>
            {target
              ? t("night.seat", { seat: target.seat })
              : t(eligible ? "night.selectPlayer" : "night.checkUnavailable")}
          </span>
          {eligible && <small>{t("night.checkSeconds")}</small>}
        </TableStatus>
      }
      advance={
        <div className="phase-action-row">
          <button
            type="button"
            className="table-advance-secondary"
            aria-label={skipLabel}
            title={skipLabel}
            disabled={mustComplete || (!eligible && game.nightCheckEligibility !== undefined)}
            onClick={onSkip}
          >
            <SkipForward aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={checkLabel}
            title={checkLabel}
            disabled={!eligible || !target}
            onClick={() => target && onCheck(target.seat)}
          >
            <ScanSearch aria-hidden="true" />
          </button>
        </div>
      }
    />
  );
};

const MafiaShotStatus = ({
  game,
  result,
}: {
  readonly game: GameState;
  readonly result: NightShotResult;
}) => {
  const { t } = useMessages(nightMessages);
  const displayName = usePlayerDisplayName();
  const target =
    result.kind === "miss"
      ? undefined
      : game.players.find(({ seat }) => seat === result.targetSeat);

  const prompt = t(
    result.kind === "kill"
      ? "night.deceasedPlayer"
      : result.kind === "miss"
        ? "night.mafiaMissed"
        : "night.noEffect",
  );
  return (
    <TableStatus
      className="night-status"
      label={result.kind === "no-effect" ? t("night.mafiaNoEffect") : prompt}
      status={prompt}
      player={target && displayName(target)}
    >
      <span>
        {result.kind === "miss"
          ? t("night.noPlayerDied")
          : t("night.seat", { seat: result.targetSeat })}
      </span>
      {result.kind === "no-effect" && <span>{t("night.wasAlreadyOut")}</span>}
      {game.phase === "night-resolution" && <small>{t("night.stageComplete")}</small>}
    </TableStatus>
  );
};
