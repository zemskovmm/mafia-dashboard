import { useContext, useState, type CSSProperties } from "react";
import { RotateCcw } from "lucide-react";
import {
  applyGameEvent,
  completeMafiaShots,
  completeNight,
  continueDonCheck,
  continueSheriffCheck,
  getNightCheckWindowsToOpen,
  getMafiaShotResult,
  isNightCheckEligible,
  prepareBestMove,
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
import { HostBoard, HostPresentationContext } from "../game/HostBoard.js";
import { LiquidCardGlass } from "../theme/LiquidCardGlass.js";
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
    const strip = layout === "strip";
    const focus = layout === "focus";
    const observation = (
      <NightShootingObservation
        active={observingShots}
        iconOnly={onTable}
        onToggle={() => setObservationNight(observingShots ? null : game.day)}
      />
    );
    const evaluateLabel = t("night.evaluateShots");
    const shooters = activePlayers
      .filter(({ team }) => team === "black")
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    const selectedShooter =
      strip && shooter !== null && shooters.includes(shooter) ? shooter : null;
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
    const actionLabel = (target: TableSeatView, source: number | null) => {
      if (source === null) {
        const allAssigned = shooters.every((seat) => game.shotAssignments[seat] === target.seat);
        return t(
          observingShots
            ? "night.observeAllShots"
            : allAssigned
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
          <div className="table-night-center" data-shooting-layout={layout}>
            <span className="table-prompt">{target ? count : t("night.mafiaShots")}</span>
            <strong>{target ? `#${target.seat} ${target.name}` : count}</strong>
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
                  aria-pressed={shooters.every(
                    (seat) => game.shotAssignments[seat] === target.seat,
                  )}
                  onClick={() => act(target.seat, null)}
                >
                  {t("night.all")}
                </button>
                {shooterButtons(target)}
              </div>
            )}
            {strip && (
              <div className="shooter-strip" role="group" aria-label={t("night.layout.strip")}>
                {[null, ...shooters].map((seat) => (
                  <button
                    type="button"
                    key={seat ?? "all"}
                    aria-label={
                      seat === null
                        ? t("night.selectAll")
                        : t("night.selectShooter", { shooter: seat })
                    }
                    aria-pressed={selectedShooter === seat}
                    data-assigned={seat !== null && game.shotAssignments[seat] !== undefined}
                    onClick={() => setShooter(seat)}
                  >
                    {seat === null ? t("night.all") : `#${seat}`}
                  </button>
                ))}
              </div>
            )}
            {!onTable && observation}
          </div>
        }
        advance={
          <>
            {strip && (
              <button
                type="button"
                className="reset-shot-assignments"
                aria-label={t("night.resetAssignments")}
                aria-description={t("night.resetHint")}
                title={t("night.resetHint")}
                disabled={!assigned && !observingShots && selectedShooter === null}
                onClick={resetAssignments}
              >
                <RotateCcw aria-hidden="true" size={27} />
              </button>
            )}
            {onTable && observation}
            <button
              type="button"
              className="evaluate-mafia-shots"
              aria-label={onTable ? evaluateLabel : undefined}
              title={onTable ? evaluateLabel : undefined}
              onClick={() => {
                const resolution = resolveMafiaShots(game);
                if (onAcceptedEvent !== undefined) {
                  onAcceptedEvent({
                    type: "mafia.shots-resolved",
                    payload: { shots: resolution.secretShots, result: resolution.result },
                  });
                } else {
                  onEvent("mafia.shots-resolved", {
                    shots: resolution.secretShots,
                    result: resolution.result,
                    day: game.day,
                  });
                  onGameChange(resolution.game);
                }
              }}
            >
              {onTable ? <ShotTargetIcon variant="hit" /> : evaluateLabel}
            </button>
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
        center={
          <div className="table-night-center">
            <MafiaShotResultCard game={game} result={result} />
          </div>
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

  if (game.phase === "night-don") {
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
          nightCheckHighlight: donEligible && player.role === "don",
        }))}
        seatActionLabel={
          donEligible ? (seat) => t("night.donCheckTarget", { name: seat.name }) : undefined
        }
        seatActionDisabled={donEligible ? undefined : () => true}
        onSeatClick={
          donEligible
            ? (targetSeat) => {
                const check = performDonCheck(game, targetSeat);
                if (onAcceptedEvent !== undefined) {
                  onAcceptedEvent({
                    type: "don.checked",
                    payload: { targetSeat, match: check.result.match },
                  });
                } else {
                  onGameChange(check.game);
                  onEvent("don.checked", { ...check.result });
                }
              }
            : undefined
        }
        center={
          <div className="table-check-center">
            <span className="table-prompt">{t("night.donCheck")}</span>
            <strong>{t("night.selectDonTarget")}</strong>
          </div>
        }
        advance={
          donEligible ? (
            <div className="table-advance-options">
              <button type="button" disabled>
                {t("night.selectPlayer")}
              </button>
              <button
                type="button"
                className="table-advance-secondary"
                disabled={
                  !!game.disciplinaryRemovals?.some(
                    (r) => r.stage === "don-check" && r.checkCompletionPending,
                  )
                }
                onClick={skipDon}
              >
                {t("night.skipDon")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="table-advance-secondary"
              disabled={
                !!game.disciplinaryRemovals?.some(
                  (r) => r.stage === "don-check" && r.checkCompletionPending,
                )
              }
              onClick={skipDon}
            >
              {t("night.skipDon")}
            </button>
          )
        }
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
          <div className="table-check-center" role="status" aria-label={t("night.donCheckResult")}>
            <strong>
              {t("night.donChecked", {
                seat: game.checkResult.targetSeat,
                name: target === undefined ? t("night.player") : displayName(target),
              })}
            </strong>
            <div className="secret-result">
              {game.checkResult.match ? t("night.sheriffFound") : t("night.notSheriff")}
            </div>
            <small>{t("night.donReadback", { seat: game.checkResult.targetSeat })}</small>
          </div>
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

  if (game.phase === "night-sheriff") {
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
          nightCheckHighlight: sheriffEligible && player.role === "sheriff",
        }))}
        seatActionLabel={
          sheriffEligible ? (seat) => t("night.sheriffCheckTarget", { name: seat.name }) : undefined
        }
        seatActionDisabled={sheriffEligible ? undefined : () => true}
        onSeatClick={
          sheriffEligible
            ? (targetSeat) => {
                const check = performSheriffCheck(game, targetSeat);
                if (onAcceptedEvent !== undefined) {
                  onAcceptedEvent({
                    type: "sheriff.checked",
                    payload: { targetSeat, match: check.result.match },
                  });
                } else {
                  onGameChange(check.game);
                  onEvent("sheriff.checked", { ...check.result });
                }
              }
            : undefined
        }
        center={
          <div className="table-check-center">
            <span className="table-prompt">{t("night.sheriffCheck")}</span>
            <strong>{t("night.selectSheriffTarget")}</strong>
          </div>
        }
        advance={
          sheriffEligible ? (
            <div className="table-advance-options">
              <button type="button" disabled>
                {t("night.selectPlayer")}
              </button>
              <button
                type="button"
                className="table-advance-secondary"
                disabled={
                  !!game.disciplinaryRemovals?.some(
                    (r) => r.stage === "sheriff-check" && r.checkCompletionPending,
                  )
                }
                onClick={skipSheriff}
              >
                {t("night.skipSheriff")}
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="table-advance-secondary"
              disabled={
                !!game.disciplinaryRemovals?.some(
                  (r) => r.stage === "sheriff-check" && r.checkCompletionPending,
                )
              }
              onClick={skipSheriff}
            >
              {t("night.skipSheriff")}
            </button>
          )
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
          <div
            className="table-check-center"
            role="status"
            aria-label={t("night.sheriffCheckResult")}
          >
            <strong>
              {t("night.sheriffChecked", {
                seat: game.checkResult.targetSeat,
                name: target === undefined ? t("night.player") : displayName(target),
              })}
            </strong>
            <div className="secret-result">
              {game.checkResult.match ? t("night.mafiaFound") : t("night.notMafia")}
            </div>
            <small>
              {t(
                game.checkResult.match ? "night.sheriffBlackReadback" : "night.sheriffRedReadback",
                {
                  seat: game.checkResult.targetSeat,
                },
              )}
            </small>
          </div>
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
          <div className="table-check-center">
            <span className="table-prompt">
              {getNightCheckWindowsToOpen(game).length > 0
                ? t("night.sheriffCheck")
                : t("night.stageComplete")}
            </span>
            {game.nightResult === undefined ? null : (
              <MafiaShotResultCard game={game} result={game.nightResult} />
            )}
          </div>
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
            {t(
              getNightCheckWindowsToOpen(game).length > 0
                ? "night.proceedSheriff"
                : prepareBestMove(game).phase === "best-move"
                  ? "night.recordBestMove"
                  : "night.announceMorning",
            )}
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

const MafiaShotResultCard = ({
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

  if (result.kind === "miss") {
    return (
      <div className="night-miss-card" role="group" aria-label={t("night.mafiaMissed")}>
        <span className="table-prompt">{t("night.mafiaMissed")}</span>
        <strong>{t("night.noPlayerDied")}</strong>
      </div>
    );
  }
  if (result.kind === "no-effect") {
    return (
      <div className="night-miss-card" role="status" aria-label={t("night.mafiaNoEffect")}>
        <span className="table-prompt">{t("night.noEffect")}</span>
        <strong>
          {t("night.wasAlreadyOut", {
            name:
              target === undefined
                ? t("night.seat", { seat: result.targetSeat })
                : displayName(target),
          })}
        </strong>
      </div>
    );
  }
  return (
    <div
      className="deceased-player-card"
      data-player-glass="deceased"
      role="group"
      aria-label={t("night.deceasedPlayer")}
    >
      <LiquidCardGlass />
      <span className="table-prompt">{t("night.deceasedPlayer")}</span>
      <strong>#{target?.seat ?? result.targetSeat}</strong>
      <span>
        {target === undefined ? t("night.seat", { seat: result.targetSeat }) : displayName(target)}
      </span>
    </div>
  );
};
