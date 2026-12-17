import { useState } from "react";
import type { GameState } from "@mafia/game-domain";
import { CircleQuestionMark } from "lucide-react";
import { RulesBookHost } from "../rules/RulesBookHost.js";
import type { RulePassage } from "../rules/rules-types.js";

export const BallotRuling = ({
  game,
  status,
  question,
  passage,
}: {
  readonly game: GameState;
  readonly status: string;
  readonly question: string;
  readonly passage: RulePassage;
}) => {
  const [readingGame, setReadingGame] = useState<GameState | null>(null);
  return (
    <div className="short-ruling">
      <strong role="status" aria-label={status}>
        {status}
      </strong>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={question}
        title={question}
        onClick={() => setReadingGame(game)}
      >
        <CircleQuestionMark aria-hidden="true" />
      </button>
      <RulesBookHost
        open={readingGame === game}
        passage={passage}
        onClose={() => setReadingGame(null)}
      />
    </div>
  );
};
