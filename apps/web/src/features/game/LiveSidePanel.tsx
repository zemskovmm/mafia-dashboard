import type { ReactNode, Ref } from "react";
import type { GameState } from "@mafia/game-domain";
import { GlassSurface } from "../theme/GlassSurface.js";
import { useMessages } from "../../i18n/I18nProvider.js";
import { gameMessages } from "../../i18n/messages/game.js";
import { GameUtilityPanels } from "./GameUtilityPanels.js";

interface LiveSidePanelProps {
  readonly game: GameState | null;
  readonly hidden?: boolean;
  readonly phaseControlsTargetRef?: Ref<HTMLDivElement>;
  readonly onSelectVotingCandidate?: (seat: number) => void;
  readonly children: ReactNode;
}

export const LiveSidePanel = ({
  game,
  hidden = false,
  phaseControlsTargetRef,
  onSelectVotingCandidate,
  children,
}: LiveSidePanelProps) => {
  const { t } = useMessages(gameMessages);

  return (
    <GlassSurface
      as="aside"
      className="live-side-panel has-live-utilities"
      aria-label={t("live.panel")}
      hidden={hidden}
    >
      <GameUtilityPanels
        game={game}
        phaseControlsTargetRef={phaseControlsTargetRef}
        onSelectVotingCandidate={hidden ? undefined : onSelectVotingCandidate}
      />
      {children}
    </GlassSurface>
  );
};
