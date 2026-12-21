import { useRef, type ReactNode, type Ref } from "react";
import type { TimerControlsHandle } from "../timer/TimerControls.js";
import type { GameState } from "@mafia/game-domain";
import { GlassSurface } from "../theme/GlassSurface.js";
import { useMessages } from "../../i18n/I18nProvider.js";
import { gameMessages } from "../../i18n/messages/game.js";
import { GameUtilityPanels } from "./GameUtilityPanels.js";
import { AtlasClock, type AtlasBinding } from "../atlas/clock.js";
import { AtlasControls } from "../atlas/AtlasControls.js";

interface LiveSidePanelProps {
  readonly atlas?: AtlasBinding;
  readonly game: GameState | null;
  readonly hidden?: boolean;
  readonly phaseControlsTargetRef?: Ref<HTMLDivElement>;
  readonly onSelectVotingCandidate?: (seat: number) => void;
  readonly children: ReactNode;
}

export const LiveSidePanel = ({
  atlas,
  game,
  hidden = false,
  phaseControlsTargetRef,
  onSelectVotingCandidate,
  children,
}: LiveSidePanelProps) => {
  const { t } = useMessages(gameMessages);
  const timer = useRef<TimerControlsHandle>(null);

  return (
    <GlassSurface
      as="aside"
      className="live-side-panel has-live-utilities"
      aria-label={t("live.panel")}
      hidden={hidden}
    >
      {atlas && (
        <AtlasControls
          key={atlas.owner}
          binding={atlas}
          game={game}
          hidden={hidden}
          timer={timer}
        />
      )}
      <AtlasClock.Provider value={atlas?.control}>
        <GameUtilityPanels
          timerRef={timer}
          game={game}
          phaseControlsTargetRef={phaseControlsTargetRef}
          onSelectVotingCandidate={hidden ? undefined : onSelectVotingCandidate}
        />
      </AtlasClock.Provider>
      {children}
    </GlassSurface>
  );
};
