import { useMemo, useRef, useState } from "react";
import {
  advanceOpeningPhase,
  completeEliminations,
  completeGoodbyeSpeech,
  completeCurrentTurn,
  getActiveNominations,
  getCurrentTurnDuration,
  getCurrentTurnSeat,
  getNightCheckWindowsToOpen,
  isVotingRequired,
  issueFoul,
  isNightCheckEligible,
  isTerminalGamePhase,
  prepareBestMove,
  setNominationSelection,
} from "@mafia/game-domain";
import type { CanonicalGameEventDraft, GameState, ReplayFrame } from "@mafia/game-domain";
import { useMessages, type FeatureI18n } from "../../i18n/I18nProvider.js";
import { gameMessages, type GameMessageKey } from "../../i18n/messages/game.js";
import {
  FederationDisciplineControls,
  type DisciplineRequest,
} from "./FederationDisciplineControls.js";
import { FederationBestMoveStage } from "./FederationBestMoveStage.js";
import { RulesBookHost } from "../rules/RulesBookHost.js";
import type { RuleReferenceId } from "../rules/rule-references.js";
import { NightStage } from "../night/NightStage.js";
import type { ShootingLayout } from "../night/shooting-layout.js";
import { MafiaNightEntrance } from "../night/MafiaNightEntrance.js";
import { usePlayerDisplayName } from "../players/player-display.js";
import { HostBoard, HostPresentationContext } from "./HostBoard.js";
import { TableStatus } from "./TableStatus.js";
import { HostViewSwitch } from "./HostViewSwitch.js";
import type { HostView } from "./host-view-preferences.js";
import { projectLedger } from "../ledger/ledger-model.js";
import { PlayerResultFeedback } from "../table/PlayerFeedback.js";
import { isCriticalState } from "./critical-state.js";
import { isGuessingState } from "./guessing-state.js";
import { VotingStage } from "../voting/VotingStage.js";
import { PlayerExitProvider } from "./PlayerExitProvider.js";
import type { PlayerActionPresentation } from "./player-action-presentation.js";
import { GameTutorial, isGameTutorialPhase } from "../tutorial/GameTutorial.js";
import {
  DEFAULT_PLAYER_EXIT_SETTINGS,
  type PlayerExitSettings,
} from "../effects/player-exit-preferences.js";

interface GameScreenProps {
  readonly game: GameState;
  readonly mafiaNightEntryId?: string;
  readonly hostView?: HostView;
  readonly shootingLayout?: ShootingLayout;
  readonly phaseControlsTarget?: HTMLDivElement | null;
  readonly onHostViewChange?: (view: HostView) => void;
  readonly historyFrames?: readonly ReplayFrame[];
  readonly playerExitSettings?: PlayerExitSettings;
  readonly playerPresentation?: PlayerActionPresentation;
  readonly gameName?: string;
  readonly sessionLabel?: string;
  readonly hostName: string;
  readonly onGameChange: (game: GameState) => void;
  readonly onEvent: (type: string, payload: Record<string, unknown>) => void;
  readonly onAcceptedEvent?: (event: CanonicalGameEventDraft) => GameState | void;
  readonly mode?: "live" | "preview";
  readonly showTutorialHelp?: boolean;
  readonly previewSequence?: number;
  readonly onExitPreview?: () => void;
  readonly onResetPreview?: () => void;
  readonly canResetPreview?: boolean;
  readonly privacyHidden: boolean;
  readonly rulesOpen?: boolean;
  readonly onRulesClose?: () => void;
  readonly onFinishGame?: () => void;
  readonly finishGameState?: "ready" | "saving" | "saved" | "queued" | "blocked";
  readonly clubLogo?: string | null;
  readonly clubName?: string;
}

const foulPhases: ReadonlySet<GameState["phase"]> = new Set([
  "day",
  "voting",
  "voting-cancelled",
  "car-crash",
  "car-crash-decision",
  "car-crash-result",
  "car-crash-skipped",
  "goodbye-speech",
]);

const isSkippedCarCrash = (game: GameState): boolean => {
  if (game.phase === "car-crash-skipped") return true;
  if (game.phase !== "car-crash-decision") return false;
  const activeSeats = game.players
    .filter(({ status }) => status === "active")
    .map(({ seat }) => seat);
  const tiedSeats = new Set(game.carCrashSeats ?? []);
  return tiedSeats.size === activeSeats.length && activeSeats.every((seat) => tiedSeats.has(seat));
};

type GameTranslator = FeatureI18n<GameMessageKey>["t"];

const phaseTitle = (game: GameState, t: GameTranslator): string => {
  switch (game.phase) {
    case "mafia-sleep":
      return t("game.mafiaSleep");
    case "don-identification":
      return t("game.donIdentification");
    case "sheriff-identification":
      return t("game.sheriffIdentification");
    case "free-seating":
      return t("game.freeSeating");
    case "mafia-planning":
      return t("game.agreement");
    case "day":
      return game.day === 1 ? t("game.zeroRound") : t("game.day", { day: game.day - 1 });
    case "voting":
    case "voting-cancelled":
      return t("voting.voting");
    case "car-crash":
    case "car-crash-skipped":
      return t("voting.carCrash");
    case "car-crash-decision":
      return isSkippedCarCrash(game) ? t("voting.carCrash") : t("voting.carCrashDecision");
    case "car-crash-result":
      return t("voting.carCrashResult");
    case "goodbye-speech":
      return t("game.goodbyeSpeech");
    case "best-move":
      return t("bestMove.center");
    case "night-mafia":
      return t("night.mafiaShots");
    case "night-mafia-result":
      return t("night.mafiaShots");
    case "night-don":
    case "night-don-result":
      return t("night.donCheck");
    case "night-sheriff":
    case "night-sheriff-result":
      return t("night.sheriffCheck");
    case "night-resolution":
      return getNightCheckWindowsToOpen(game).includes("sheriff")
        ? t("night.sheriffCheck")
        : t("game.nightComplete");
    case "finished":
      return game.winner === "red" ? t("game.citizensWon") : t("game.mafiaWon");
    case "draw":
      return t("game.drawn");
    case "cancelled":
      return t("game.cancelled");
  }
};

const liveStage = (game: GameState) =>
  game.phase === "night-resolution" &&
  !game.disciplinaryRemovals?.some((r) => r.departure === "pending" || r.checkCompletionPending) &&
  getNightCheckWindowsToOpen(game).length === 0
    ? prepareBestMove(game)
    : game;

const enterBestMove = { type: "phase.changed", payload: { to: "best-move" } } as const;

export const GameScreen = ({
  game: sourceGame,
  mafiaNightEntryId,
  hostView = "table",
  shootingLayout = "original",
  phaseControlsTarget = null,
  onHostViewChange = () => undefined,
  historyFrames,
  playerExitSettings = DEFAULT_PLAYER_EXIT_SETTINGS,
  playerPresentation,
  gameName,
  sessionLabel,
  hostName,
  onGameChange,
  onEvent,
  onAcceptedEvent: accept,
  mode = "live",
  showTutorialHelp = true,
  previewSequence,
  onExitPreview = () => undefined,
  onResetPreview = () => undefined,
  canResetPreview = true,
  privacyHidden,
  rulesOpen = false,
  onRulesClose = () => undefined,
  onFinishGame = () => undefined,
  finishGameState = "ready",
  clubLogo = null,
  clubName,
}: GameScreenProps) => {
  // Restore/Undo can land on the intermediate frame. Show the next legal selection
  // immediately, but never append a history entry just because the board rendered.
  const game = useMemo(
    () => (mode === "live" ? liveStage(sourceGame) : sourceGame),
    [mode, sourceGame],
  );
  const onAcceptedEvent = accept
    ? (draft: CanonicalGameEventDraft) => {
        if (game.phase !== sourceGame.phase && accept(enterBestMove)?.phase !== "best-move") return;
        const next = accept(draft);
        // Keep both canonical transitions, including the last private readback/skip.
        return next && liveStage(next).phase !== next.phase ? accept(enterBestMove) : next;
      }
    : undefined;
  const { t } = useMessages(gameMessages);
  const boardRef = useRef<HTMLElement>(null);
  const displayName = usePlayerDisplayName();
  const opening = [
    "mafia-planning",
    "mafia-sleep",
    "don-identification",
    "sheriff-identification",
    "free-seating",
  ].includes(game.phase);
  const displayGameName = gameName ?? t("game.table");
  const [disciplineRequest, setDisciplineRequest] = useState<DisciplineRequest | null>(null);
  const [ruleRequest, setRuleRequest] = useState<{ game: GameState; rule: RuleReferenceId } | null>(
    null,
  );
  const currentSeat = getCurrentTurnSeat(game);
  const currentPlayer = game.players.find(
    ({ seat, status }) =>
      seat === currentSeat && (game.phase === "goodbye-speech" || status === "active"),
  );
  const isLastDayTurn = game.phase === "day" && game.currentTurnIndex === game.turnOrder.length - 1;
  const votingRequired =
    game.redCardIssuedThisDay !== true &&
    isVotingRequired(game.day, getActiveNominations(game).length);
  const nominationView = (seat: number) => {
    const nomination = game.nominations.find(({ candidateSeat }) => candidateSeat === seat);
    return {
      nominated: nomination !== undefined,
      supportCount: nomination?.supporterSeats?.length ?? 0,
      nominationSelected:
        game.phase === "day" && currentPlayer !== undefined
          ? nomination?.nominatorSeat === currentPlayer.seat ||
            (nomination?.supporterSeats?.includes(currentPlayer.seat) ?? false)
          : undefined,
    };
  };
  const activeCitizens = game.players.filter(
    ({ team, status }) => team === "red" && status === "active",
  ).length;
  const activeMafia = game.players.filter(
    ({ team, status }) => team === "black" && status === "active",
  ).length;
  const foulAvailable = mode === "live" && game.day >= 1 && foulPhases.has(game.phase);
  const penaltiesAvailable =
    mode === "live" &&
    finishGameState !== "blocked" &&
    !["finished", "draw", "cancelled"].includes(game.phase);
  const requestedRule =
    penaltiesAvailable && ruleRequest?.game === game ? ruleRequest.rule : undefined;
  const readerOpen = penaltiesAvailable && (rulesOpen || requestedRule !== undefined);
  const openPenalty = penaltiesAvailable
    ? (seat: number) => {
        if (!game.players.some((p) => p.seat === seat)) return;
        setRuleRequest(null);
        onRulesClose();
        setDisciplineRequest((previous) => ({
          seat,
          action: "removal",
          id: (previous?.id ?? 0) + 1,
          game,
          shortcut: true,
        }));
      }
    : undefined;
  const continueSetup = () => {
    const next = advanceOpeningPhase(game);
    if (onAcceptedEvent !== undefined) {
      onAcceptedEvent({ type: "phase.changed", payload: { to: next.phase } });
    } else {
      onGameChange(next);
      onEvent("phase.changed", { from: game.phase, to: next.phase });
    }
  };

  const finishTurn = () => {
    if (currentSeat === undefined) return;
    if (onAcceptedEvent !== undefined) {
      onAcceptedEvent({ type: "turn.completed", payload: { seat: currentSeat } });
    } else {
      const next = completeCurrentTurn(game);
      onGameChange(next);
      onEvent("turn.completed", { seat: currentSeat });
    }
  };

  const foulPlayer = (seat: number) => {
    if (
      !foulAvailable ||
      !game.players.some((player) => player.seat === seat && player.status === "active")
    )
      return;
    if (game.players.find((p) => p.seat === seat)?.fouls === 3) {
      setDisciplineRequest((previous) => ({
        seat,
        action: "foul",
        id: (previous?.id ?? 0) + 1,
        game,
      }));
      return;
    }
    const next = issueFoul(game, seat);
    const player = next.players.find((candidate) => candidate.seat === seat);
    if (onAcceptedEvent !== undefined && player !== undefined) {
      onAcceptedEvent({
        type: "foul.issued",
        payload: {
          seat,
          foulNumber: player.fouls,
          redCarded: player.status === "red-carded",
          phase: game.phase,
          currentTurnIndex: game.currentTurnIndex,
        },
      });
    } else {
      onGameChange(next);
      onEvent("foul.issued", { seat });
    }
  };

  const toggleNomination = (seat: number) => {
    if (
      mode !== "live" ||
      game.phase !== "day" ||
      !currentPlayer ||
      !game.players.some((player) => player.seat === seat && player.status === "active")
    )
      return;
    const selected = !nominationView(seat).nominationSelected;
    const next = setNominationSelection(game, currentPlayer.seat, seat, selected);
    // Preflight against the displayed turn. Ignored second nominations never enter history.
    if (next === game) return;
    const payload = { nominatorSeat: currentPlayer.seat, candidateSeat: seat, selected };
    if (onAcceptedEvent) onAcceptedEvent({ type: "nomination.selection-set", payload });
    else {
      onGameChange(next);
      onEvent("nomination.selection-set", payload);
    }
  };

  const tableCenter = (() => {
    if (mode === "preview") {
      return (
        <div className="preview-state-center" role="group" aria-label={t("game.previewControls")}>
          <span className="table-prompt">
            {t("game.previewLog", { sequence: previewSequence ?? "—" })}
          </span>
          <button type="button" onClick={onExitPreview}>
            {t("game.exitPreview")}
          </button>
          <button
            type="button"
            className="danger-action"
            disabled={!canResetPreview}
            onClick={onResetPreview}
          >
            {t("game.resetPreview")}
          </button>
        </div>
      );
    }
    if (game.phase === "finished" && game.winner !== null) {
      return (
        <PlayerResultFeedback className={`winner-card winner-${game.winner}`}>
          <span className="table-prompt">{t("game.finished")}</span>
          <strong>{game.winner === "red" ? t("game.citizensWon") : t("game.mafiaWon")}</strong>
          {finishGameState === "queued" || finishGameState === "blocked" ? (
            <span className="finish-game-local">
              {t(finishGameState === "blocked" ? "game.saveStateBlocked" : "game.saveStateLocal")}
            </span>
          ) : null}
        </PlayerResultFeedback>
      );
    }
    if (game.phase === "draw" || game.phase === "cancelled") {
      return (
        <div className="winner-card" role="status">
          <span className="table-prompt">{t("game.finished")}</span>
          <strong>{game.phase === "draw" ? t("game.drawn") : t("game.cancelled")}</strong>
          {finishGameState === "ready" ? null : (
            <span className="finish-game-local">
              {finishGameState === "saving"
                ? t("game.saving")
                : finishGameState === "blocked"
                  ? t("game.saveStateBlocked")
                  : finishGameState === "queued"
                    ? t("game.saveStateLocal")
                    : t("game.safelySaved")}
            </span>
          )}
        </div>
      );
    }
    if (game.phase === "goodbye-speech") {
      return (
        <TableStatus
          className="table-check-center"
          status={t("game.finalWords")}
          player={currentPlayer && displayName(currentPlayer)}
        >
          {currentPlayer && <small>{t("game.normalSpeech")}</small>}
        </TableStatus>
      );
    }
    if (opening) {
      const steps: Partial<Record<GameState["phase"], [GameMessageKey, GameMessageKey]>> = {
        "mafia-planning": ["game.agreementStatus", "game.agreementGuide"],
        "mafia-sleep": ["game.mafiaSleepStatus", "game.sleepGuide"],
        "don-identification": ["game.donIdentificationStatus", "game.donGuide"],
        "sheriff-identification": ["game.sheriffIdentificationStatus", "game.sheriffGuide"],
        "free-seating": ["game.freeSeatingStatus", "game.freeSeatingGuide"],
      };
      const [status, guide] = steps[game.phase]!;
      return (
        <TableStatus className="table-check-center" status={t(status)}>
          <small>{t(guide)}</small>
        </TableStatus>
      );
    }
    if (game.phase === "day" || game.phase === "car-crash") {
      const tie = game.phase === "car-crash";
      const duration = currentPlayer ? getCurrentTurnDuration(game) : undefined;
      const allowance = tie
        ? "game.tieSpeech"
        : duration === 0
          ? "game.nominationOnly"
          : duration === 30
            ? "game.shortTableSpeech"
            : "game.normalSpeech";
      return (
        <TableStatus
          className="day-center-stack"
          status={t(tie ? "game.carCrashSpeech" : "game.currentSpeaker")}
          player={currentPlayer && displayName(currentPlayer)}
        >
          <small>
            {currentPlayer
              ? t(allowance)
              : t(tie ? "game.waitingForNominee" : "game.waitingForActivePlayer")}
          </small>
        </TableStatus>
      );
    }
    return <span className="table-prompt">{t("game.waitingForNextAction")}</span>;
  })();

  const dayAdvanceLabel = isLastDayTurn
    ? votingRequired
      ? t(getActiveNominations(game).length === 1 ? "game.laterSoleNominee" : "game.beginVoting")
      : t("game.beginNight")
    : t("game.nextPlayer");
  const tieAdvanceLabel =
    game.currentTurnIndex >= game.turnOrder.length - 1
      ? t("game.beginRevote")
      : t("game.nextNominee");
  const tableAdvance = (() => {
    if (mode === "preview") return undefined;
    if (game.phase === "finished" || game.phase === "draw" || game.phase === "cancelled") {
      return (
        <button type="button" disabled={finishGameState !== "ready"} onClick={onFinishGame}>
          {finishGameState === "saving"
            ? t("game.saving")
            : finishGameState === "queued"
              ? t("game.savedOffline")
              : finishGameState === "blocked"
                ? t("game.saveBlocked")
                : finishGameState === "saved"
                  ? t("game.safelySaved")
                  : t("game.finish")}
        </button>
      );
    }
    if (game.phase === "goodbye-speech") {
      if ((game.goodbyeSeats?.length ?? 0) > 1) {
        return (
          <button type="button" onClick={finishTurn}>
            {t("game.nextPlayer")}
          </button>
        );
      }
      return (
        <button
          type="button"
          onClick={() => {
            const next = completeGoodbyeSpeech(game);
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
          {game.goodbyeNext === "day"
            ? t("game.beginDay", { day: game.day - 1 })
            : t("game.beginNight")}
        </button>
      );
    }
    if (opening) {
      const action: Partial<Record<GameState["phase"], GameMessageKey>> = {
        "mafia-planning": "game.confirmSleep",
        "mafia-sleep": "game.beginSheriffGreeting",
        "don-identification": "game.beginSheriffGreeting",
        "sheriff-identification": "game.beginZeroRound",
        "free-seating": "game.beginZeroRound",
      };
      return (
        <button type="button" onClick={continueSetup}>
          {t(action[game.phase]!)}
        </button>
      );
    }
    if (game.phase === "day") {
      return (
        <button type="button" disabled={currentPlayer === undefined} onClick={finishTurn}>
          {dayAdvanceLabel}
        </button>
      );
    }
    if (game.phase === "car-crash") {
      return (
        <button type="button" disabled={currentPlayer === undefined} onClick={finishTurn}>
          {tieAdvanceLabel}
        </button>
      );
    }
    return (
      <button type="button" disabled>
        {t("game.continue")}
      </button>
    );
  })();

  const endgameLabel = isGuessingState(game) ? t("game.guessingGame") : t("game.critical");
  const tableCycle =
    opening || game.phase === "best-move" || game.phase.startsWith("night-") ? "night" : "day";
  const completed = isTerminalGamePhase(game.phase);
  // The host's official first night is planning; the first discussion is round zero.
  const heading =
    hostView === "table" && mode === "live" && !completed
      ? tableCycle === "night"
        ? t("game.night", { night: game.day + 1 })
        : game.day === 1
          ? t("game.zeroRound")
          : t("game.day", { day: game.day - 1 })
      : phaseTitle(game, t);
  const effectivePrivacyHidden = privacyHidden && tableCycle === "day" && !completed;
  const ledgerScroll = useRef({ left: -1, top: 0 });
  const ledger = useMemo(
    () =>
      hostView === "ledger"
        ? projectLedger({ frames: historyFrames, game, privacyHidden: effectivePrivacyHidden })
        : null,
    [hostView, historyFrames, game, effectivePrivacyHidden],
  );
  const tutorialCheckAvailable =
    game.phase === "night-don"
      ? isNightCheckEligible(game, "don")
      : game.phase === "night-sheriff"
        ? isNightCheckEligible(game, "sheriff")
        : true;
  const tutorialContext = JSON.stringify([
    hostView,
    shootingLayout,
    game.players.map(({ id }) => id),
    game.phase,
    game.day,
    game.currentTurnIndex,
    currentPlayer?.seat,
    game.ballot?.selectedCandidateSeat,
    game.ballot?.dispute !== undefined,
    penaltiesAvailable,
    tutorialCheckAvailable,
  ]);

  return (
    <HostPresentationContext.Provider
      value={{
        view: hostView,
        ledger,
        currentPeriod: completed ? null : tableCycle,
        scroll: ledgerScroll,
        controlsTarget: phaseControlsTarget,
      }}
    >
      <PlayerExitProvider
        game={game}
        presentation={playerPresentation}
        live={mode === "live"}
        privacyHidden={effectivePrivacyHidden}
        settings={playerExitSettings}
      >
        <RulesBookHost
          open={readerOpen}
          rule={requestedRule}
          onClose={() => {
            setRuleRequest(null);
            onRulesClose();
          }}
        />
        <main
          ref={boardRef}
          className={`game-shell phase-${game.phase}${mode === "preview" ? " is-history-preview" : ""} is-table-cycle-${tableCycle} host-view-${hostView}`}
        >
          <MafiaNightEntrance
            board={boardRef}
            entryId={mafiaNightEntryId}
            players={game.players}
            shooting={mode === "live" && hostView === "table" && game.phase === "night-mafia"}
          />
          <header className="game-header">
            {clubLogo === null ? null : (
              <img className="active-club-header-logo" src={clubLogo} alt="" />
            )}
            <div>
              <p className="eyebrow">
                {sessionLabel ?? t("game.live")} · {clubName === undefined ? "" : `${clubName} · `}
                {displayGameName}
              </p>
              <div className="game-tutorial-heading">
                <h1>{mode === "preview" ? `${heading} · ${t("game.preview")}` : heading}</h1>
                {mode === "live" && showTutorialHelp && isGameTutorialPhase(game.phase) && (
                  <GameTutorial
                    key={tutorialContext}
                    hostView={hostView}
                    shootingLayout={shootingLayout}
                    phase={isSkippedCarCrash(game) ? "car-crash-skipped" : game.phase}
                    advanceLabel={game.phase === "car-crash" ? tieAdvanceLabel : dayAdvanceLabel}
                    nominationAvailable={currentPlayer !== undefined}
                    foulAvailable={foulAvailable}
                    penaltyAvailable={penaltiesAvailable}
                    checkAvailable={tutorialCheckAvailable}
                    ballotPaused={game.ballot?.dispute !== undefined}
                  />
                )}
              </div>
            </div>
            <div
              className="team-counts"
              aria-label={
                effectivePrivacyHidden
                  ? t("game.activeTeamCountsHidden")
                  : t("game.activeCitizensAndMafia", {
                      citizens: activeCitizens,
                      mafia: activeMafia,
                    })
              }
            >
              <span className="team-count-values">
                <span>
                  {t("game.citizens")} {effectivePrivacyHidden ? "?" : activeCitizens}
                </span>
                <span>
                  {t("game.mafia")} {effectivePrivacyHidden ? "?" : activeMafia}
                </span>
              </span>
              {!effectivePrivacyHidden && isCriticalState(game) ? (
                <span className="critical-state-pill" role="status" aria-label={endgameLabel}>
                  {endgameLabel}
                </span>
              ) : null}
            </div>
            <HostViewSwitch view={hostView} onChange={onHostViewChange} />
          </header>

          <div className="live-layout">
            <section className="table-workspace">
              {mode !== "preview" ? (
                <FederationDisciplineControls
                  key={game.phase}
                  game={game}
                  request={
                    penaltiesAvailable && disciplineRequest?.game === game
                      ? disciplineRequest
                      : null
                  }
                  readerOpen={readerOpen}
                  onOpenRule={(rule) => {
                    if (!penaltiesAvailable) return;
                    setRuleRequest({ game, rule });
                  }}
                  privacyHidden={effectivePrivacyHidden}
                  onComplete={() => {
                    setDisciplineRequest(null);
                  }}
                  onGameChange={(next) => {
                    onGameChange(next);
                    if (game.phase === "voting" && next.phase === "voting") {
                      setDisciplineRequest((current) =>
                        current?.game === game ? { ...current, game: next } : current,
                      );
                    }
                  }}
                  onEvent={onEvent}
                  onAcceptedEvent={
                    onAcceptedEvent &&
                    ((draft) => {
                      const next = onAcceptedEvent(draft);
                      // Only an acknowledged, locally submitted ballot command may
                      // advance the open review's captured context. External changes close it.
                      if (
                        next &&
                        (draft.type === "voting.count-disputed" ||
                          draft.type === "voting.count-ruled" ||
                          draft.type === "vote.corrected")
                      ) {
                        setDisciplineRequest((current) =>
                          current?.game === game ? { ...current, game: next } : current,
                        );
                      }
                    })
                  }
                />
              ) : null}
              <fieldset className="federation-gameplay-boundary">
                {mode === "preview" ? (
                  <HostBoard
                    completed={completed}
                    winner={game.winner}
                    animateActive={game.phase === "day" || game.phase === "car-crash"}
                    hostName={hostName}
                    privacyHidden={effectivePrivacyHidden}
                    seats={game.players.map((player) => ({
                      playerId: player.id,
                      ...player,
                      name: displayName(player),
                      current:
                        player.seat === currentPlayer?.seat ||
                        game.checkResult?.targetSeat === player.seat,
                      fouls: player.fouls,
                      muted: player.mutePending,
                      ...nominationView(player.seat),
                    }))}
                    center={tableCenter}
                    readOnly
                  />
                ) : game.phase === "voting" ||
                  game.phase === "voting-cancelled" ||
                  game.phase === "car-crash-decision" ||
                  game.phase === "car-crash-result" ||
                  game.phase === "car-crash-skipped" ? (
                  <VotingStage
                    onSeatPenalty={openPenalty}
                    game={game}
                    hostName={hostName}
                    privacyHidden={effectivePrivacyHidden}
                    onFoul={foulAvailable ? foulPlayer : undefined}
                    onGameChange={onGameChange}
                    onEvent={onEvent}
                    onAcceptedEvent={onAcceptedEvent}
                    onResolved={(votingGame, seats) => {
                      onGameChange(completeEliminations(votingGame, seats));
                      for (const seat of seats) {
                        onEvent("player.eliminated", { seat, source: "vote" });
                      }
                    }}
                  />
                ) : game.phase === "best-move" ? (
                  <FederationBestMoveStage
                    onSeatPenalty={openPenalty}
                    game={game}
                    hostName={hostName}
                    onGameChange={onGameChange}
                    onEvent={onEvent}
                    onAcceptedEvent={onAcceptedEvent}
                  />
                ) : game.phase.startsWith("night-") ? (
                  <NightStage
                    shootingLayout={shootingLayout}
                    onSeatPenalty={openPenalty}
                    game={game}
                    hostName={hostName}
                    privacyHidden={effectivePrivacyHidden}
                    onGameChange={onGameChange}
                    onEvent={onEvent}
                    onAcceptedEvent={onAcceptedEvent}
                  />
                ) : (
                  <HostBoard
                    completed={completed}
                    winner={game.winner}
                    onSeatPenalty={openPenalty}
                    onSeatFoul={foulAvailable ? foulPlayer : undefined}
                    animateActive={game.phase === "day" || game.phase === "car-crash"}
                    hostName={hostName}
                    privacyHidden={effectivePrivacyHidden}
                    seats={game.players.map((player) => ({
                      playerId: player.id,
                      seat: player.seat,
                      name: displayName(player),
                      role: player.role,
                      status: player.status,
                      mafiaShooter:
                        game.phase === "mafia-planning" &&
                        player.status === "active" &&
                        player.team === "black",
                      sheriffHighlight:
                        game.phase === "sheriff-identification" &&
                        player.status === "active" &&
                        player.role === "sheriff",
                      dimmed: game.phase === "mafia-planning" && player.team !== "black",
                      inactive:
                        game.phase === "car-crash" && !game.carCrashSeats?.includes(player.seat),
                      votingHighlight:
                        game.phase === "goodbye-speech" && currentSeat === player.seat,
                      current:
                        player.seat === currentPlayer?.seat &&
                        player.status === "active" &&
                        (game.phase === "day" || game.phase === "car-crash"),
                      fouls: player.fouls,
                      muted: player.mutePending,
                      ...nominationView(player.seat),
                    }))}
                    seatActionLabel={(seat) =>
                      game.phase === "day" &&
                      currentPlayer !== undefined &&
                      seat.status === "active"
                        ? t(
                            seat.nominationSelected
                              ? "game.removeSelection"
                              : seat.nominated
                                ? "game.support"
                                : "game.nominate",
                            { name: seat.name },
                          )
                        : t("table.seat", { seat: seat.seat, name: seat.name })
                    }
                    onSeatClick={(seat) => {
                      if (game.phase === "day") toggleNomination(seat);
                    }}
                    center={tableCenter}
                    advance={tableAdvance}
                  />
                )}
              </fieldset>
            </section>
          </div>
        </main>
      </PlayerExitProvider>
    </HostPresentationContext.Provider>
  );
};
