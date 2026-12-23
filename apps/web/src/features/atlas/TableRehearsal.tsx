import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  CirclePlay,
  Equal,
  Eye,
  EyeOff,
  Languages,
  LayoutGrid,
  Moon,
  Undo2,
  Vote,
} from "lucide-react";
import type { CanonicalGameEventDraft } from "@mafia/game-domain";
import { I18nProvider, useMessages, type Locale } from "../../i18n/I18nProvider.js";
import { FancyFeaturesContext } from "../effects/FancyFeaturesContext.js";
import { GameScreen } from "../game/GameScreen.js";
import { FederationJudgeDialog } from "../game/FederationJudgeDialog.js";
import { LiveSidePanel } from "../game/LiveSidePanel.js";
import type { HostView } from "../game/host-view-preferences.js";
import { projectPlayerActions } from "../game/player-action-presentation.js";
import { PlayerDirectoryProvider } from "../players/player-display.js";
import type { AtlasHandle, PracticeSession } from "./clock.js";
import type { Voice } from "./playback.js";
import { routine } from "./routine.js";
import { HostBallot } from "./HostBallot.js";
import { acceptPractice, position, profiles, type Practice, type Scenario } from "./practice.js";
import { rehearsalMessages } from "./rehearsalMessages.js";
import "./practice.css";

type Props = { voices: readonly Voice[] };
const scenarios = [
  ["startTable", "startHint", CirclePlay],
  ["ballot", "ballotHint", Vote],
  ["deadlock", "deadlockHint", Equal],
  ["checks", "checksHint", Moon],
] as const;

export function TableRehearsal({ voices }: Props) {
  const [locale, setLocale] = useState<Locale>("ru");
  return (
    <I18nProvider locale={locale} onLocaleChange={setLocale}>
      <PracticeWorkspace voices={voices} />
    </I18nProvider>
  );
}

export function DashboardPractice(session: PracticeSession) {
  return <PracticeWorkspace voices={[]} session={session} />;
}

type WorkspaceProps = Props & { session?: PracticeSession };

function PracticeWorkspace(props: WorkspaceProps) {
  return (
    <FancyFeaturesContext.Provider value={false}>
      <PlayerDirectoryProvider profiles={profiles}>
        <PracticeTable {...props} />
      </PlayerDirectoryProvider>
    </FancyFeaturesContext.Provider>
  );
}

function PracticeTable({ voices, session }: WorkspaceProps) {
  const { t, locale, setLocale } = useMessages(rehearsalMessages);
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    return () => el.close();
  }, []);
  const control = useRef<AtlasHandle>(null);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<HostView>("table");
  const [masked, setMasked] = useState(true);
  const [practice, setPractice] = useState<Practice | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [generation, setGeneration] = useState(0);
  // The host can accept more than one canonical event within a single tap (Best Move).
  const current = useRef<Practice | null>(null);
  const show = (next: Practice | null) => {
    current.current = next;
    setPractice(next);
  };
  const accept = (draft: CanonicalGameEventDraft) => {
    if (!current.current) return;
    const next = acceptPractice(current.current, draft);
    show(next);
    const frame = next.frames.at(-1)!;
    control.current?.transition(frame.before, frame.after);
    return next.game;
  };
  const start = (scenario: Scenario) => {
    const next = position(scenario);
    show(next);
    if (scenario === "startTable") control.current?.transition(null, next.game);
  };
  const restore = (next: Practice | null) => {
    setGeneration((n) => n + 1);
    setLeaving(false);
    show(next);
  };
  const content = (
    <div
      className={`app-shell has-live-game table-layout-shell is-fancy-off practice-shell${practice ? " has-game-screen" : ""}`}
      data-fancy-features="off"
      data-lighting-renderer="legacy"
      data-flames="off"
    >
      <div className="app-fixed-toolbar">
        {practice && (
          <>
            <button
              type="button"
              className="icon-toolbar-button"
              aria-label={t("scenarios")}
              title={t("scenarios")}
              onClick={() => setLeaving(true)}
            >
              <LayoutGrid />
            </button>
            <button
              type="button"
              className="icon-toolbar-button"
              aria-label={t("undo")}
              title={t("undo")}
              disabled={!practice.previous}
              onClick={() => practice.previous && restore(practice.previous)}
            >
              <Undo2 />
            </button>
          </>
        )}
        {practice && (
          <button
            type="button"
            className="icon-toolbar-button"
            aria-label={t("mask")}
            aria-pressed={masked}
            onClick={() => setMasked(!masked)}
          >
            {masked ? <EyeOff /> : <Eye />}
          </button>
        )}
        {session && !practice && (
          <button
            type="button"
            className="icon-toolbar-button"
            aria-label={t("setup")}
            title={t("setup")}
            onClick={session.onExit}
          >
            <ArrowLeft />
          </button>
        )}
        {!session && (
          <button
            type="button"
            className="icon-toolbar-button"
            aria-label={t("language")}
            title={t("language")}
            onClick={() => setLocale(locale === "ru" ? "en" : "ru")}
          >
            <Languages />
          </button>
        )}
      </div>
      {practice ? (
        <HostBallot control={control}>
          <GameScreen
            game={practice.game}
            key={generation}
            sessionLabel={t("practice")}
            gameName={t("brand")}
            hostName={t("host")}
            privacyHidden={masked}
            hostView={view}
            onHostViewChange={setView}
            phaseControlsTarget={target}
            historyFrames={practice.frames}
            playerPresentation={projectPlayerActions(practice.frames, practice.game)}
            onGameChange={(game) => show({ ...practice, previous: practice, game })}
            onEvent={() => undefined}
            onAcceptedEvent={accept}
            onFinishGame={() => setLeaving(true)}
          />
        </HostBallot>
      ) : (
        <main className="practice-lobby">
          <p className="eyebrow">{t("label")}</p>
          <h1>{t("practice")}</h1>
          <p>{t("guidance")}</p>
          <div className="practice-choices">
            {scenarios.map(([name, hint, Icon]) => (
              <button
                type="button"
                key={name}
                aria-label={t(name)}
                aria-describedby={hint}
                onClick={() => start(name)}
              >
                <Icon aria-hidden="true" />
                <strong>{t(name)}</strong>
                <span id={hint}>{t(hint)}</span>
              </button>
            ))}
          </div>
          <small>{t("privacy")}</small>
        </main>
      )}
      {leaving && (
        <FederationJudgeDialog
          title={t("scenarios")}
          closeLabel={t("resume")}
          onDismiss={() => setLeaving(false)}
          className="atlas-dialog"
        >
          <p>{t(session ? "exitPractice" : "leave")}</p>
          <button type="button" onClick={() => restore(null)}>
            {t("choose")}
          </button>
          {session && (
            <button type="button" onClick={session.onExit}>
              {t("setup")}
            </button>
          )}
        </FederationJudgeDialog>
      )}
      <LiveSidePanel
        atlas={{
          owner: "table-rehearsal",
          live: true,
          reset: generation,
          control,
          auto: leaving
            ? undefined
            : {
                current: () =>
                  current.current?.frames.at(-1)?.after ?? current.current?.game ?? null,
                allows(expected) {
                  return current.current === practice && this.current() === expected;
                },
                request(expected, trigger) {
                  if (!this.allows(expected)) return;
                  const draft = routine(expected, trigger);
                  if (draft) accept(draft);
                },
              },
          advance:
            practice && !leaving
              ? (seat) => {
                  if (current.current === practice)
                    accept({ type: "turn.completed", payload: { seat } });
                }
              : undefined,
          initialVoices: voices,
          practice: session,
        }}
        game={practice?.game ?? null}
        phaseControlsTargetRef={setTarget}
        onSelectVotingCandidate={
          practice?.game.phase === "voting"
            ? (candidateSeat) =>
                accept({ type: "voting.candidate-selected", payload: { candidateSeat } })
            : undefined
        }
      >
        {null}
      </LiveSidePanel>
    </div>
  );
  if (!session) return content;
  return createPortal(
    <dialog
      className="practice-window"
      ref={dialog}
      aria-label={t("practice")}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (practice) setLeaving(true);
        else session.onExit();
      }}
    >
      {content}
    </dialog>,
    document.body,
  );
}
