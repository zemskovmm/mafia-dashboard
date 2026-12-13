import { useRef, useState, type ReactNode, type Ref } from "react";
import type { GameState } from "@mafia/game-domain";
import { GlassSurface } from "../theme/GlassSurface.js";
import { useMessages } from "../../i18n/I18nProvider.js";
import { gameMessages } from "../../i18n/messages/game.js";
import { GameUtilityPanels } from "./GameUtilityPanels.js";
import { CollapsiblePanel } from "./CollapsiblePanel.js";

interface LiveSidePanelProps {
  readonly game: GameState | null;
  readonly hidden?: boolean;
  readonly musicExpanded?: boolean;
  readonly phaseControlsTargetRef?: Ref<HTMLDivElement>;
  readonly onSelectVotingCandidate?: (seat: number) => void;
  readonly children: ReactNode;
}

export const LiveSidePanel = ({
  game,
  hidden = false,
  musicExpanded = false,
  phaseControlsTargetRef,
  onSelectVotingCandidate,
  children,
}: LiveSidePanelProps) => {
  const { t } = useMessages(gameMessages);
  const [utilitiesHidden, setUtilitiesHidden] = useState(false);
  const [timerTarget, setTimerTarget] = useState<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const suppressNextClickRef = useRef(false);

  const panel = (
    <GlassSurface
      as="aside"
      className="live-side-panel has-live-utilities"
      data-music-expanded={musicExpanded}
      aria-label={t("live.panel")}
      hidden={hidden}
    >
      <button
        type="button"
        className="panel-swipe-handle utility-panels-toggle"
        inert={musicExpanded}
        aria-hidden={musicExpanded}
        aria-label={t(utilitiesHidden ? "live.showUtilities" : "live.hideUtilities")}
        aria-controls="game-utility-panels"
        aria-expanded={!utilitiesHidden}
        onClick={() => {
          if (suppressNextClickRef.current) {
            suppressNextClickRef.current = false;
            return;
          }
          setUtilitiesHidden((current) => !current);
        }}
        onTouchStart={(event) => {
          const touch = event.touches[0];
          touchStartRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
          suppressNextClickRef.current = false;
        }}
        onTouchEnd={(event) => {
          const start = touchStartRef.current;
          const touch = event.changedTouches[0];
          touchStartRef.current = null;
          if (!start || !touch) return;
          suppressNextClickRef.current =
            Math.max(Math.abs(touch.clientX - start.x), Math.abs(touch.clientY - start.y)) >= 44;
        }}
      >
        <span aria-hidden="true" />
      </button>
      <CollapsiblePanel id="game-utility-panels" expanded={!utilitiesHidden}>
        <div className="utility-panel-surface" inert={musicExpanded} aria-hidden={musicExpanded}>
          <GameUtilityPanels
            game={game}
            timerTarget={musicExpanded && !hidden ? timerTarget : null}
            phaseControlsTargetRef={phaseControlsTargetRef}
            onSelectVotingCandidate={
              hidden || utilitiesHidden || musicExpanded ? undefined : onSelectVotingCandidate
            }
          />
        </div>
      </CollapsiblePanel>
      {children}
    </GlassSurface>
  );

  return (
    <>
      {panel}
      <div className="table-timer-target" ref={setTimerTarget} hidden={hidden} />
    </>
  );
};
