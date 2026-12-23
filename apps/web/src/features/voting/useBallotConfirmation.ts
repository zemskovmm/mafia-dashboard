import { useCallback, useContext, useLayoutEffect, useRef } from "react";
import type { GameState } from "@mafia/game-domain";
import { BallotConfirmation } from "../atlas/BallotConfirmation.js";

export function useBallotConfirmation(game: GameState) {
  const delegate = useContext(BallotConfirmation);
  const pending = useRef<symbol | null>(null);
  const invalidate = useCallback(() => {
    pending.current = null;
  }, []);

  // The immutable displayed game includes provisional hands that don't change
  // the history head. Any edit, dispute, eligibility change or exit voids review.
  useLayoutEffect(() => invalidate, [game, delegate !== null, invalidate]);

  const confirm = (count: number, commit: () => void) => {
    if (!delegate) return commit();
    // Atlas may ignore another tap while speaking, or accept a manual retry
    // after playback fails. Both taps authorize only one unchanged draft.
    const review = (pending.current ??= Symbol());
    delegate(count, () => {
      if (pending.current !== review) return;
      invalidate();
      commit();
    });
  };
  return { confirm, invalidate };
}
