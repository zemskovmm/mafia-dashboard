import {
  advanceOpeningPhase,
  completeCarCrashResult,
  completeGoodbyeSpeech,
  completeNight,
  getCurrentTurnDuration,
  getCurrentTurnSeat,
  getNightCheckWindowsToOpen,
  prepareBestMove,
  tryApplyGameEvent,
  type CanonicalGameEventDraft,
  type GamePhase,
  type GameState,
} from "@mafia/game-domain";
export type Trigger = "clock" | "settled" | "morning";
const phase = (to: GamePhase): CanonicalGameEventDraft => ({
  type: "phase.changed",
  payload: { to },
});
export function routine(g: GameState, trigger: Trigger): CanonicalGameEventDraft | null {
  if (
    g.winner ||
    g.ballot?.dispute ||
    g.disciplinaryRemovals?.some((r) => r.departure === "pending" || r.checkCompletionPending)
  )
    return null;
  const valid = (draft: CanonicalGameEventDraft) => {
    const result = tryApplyGameEvent(g, draft);
    if (!result.ok) return null;
    // The final turn can also resolve a sole nomination, even ending the game.
    // Only the judge can accept that departure, not the speech clock.
    if (
      g.phase === "day" &&
      !["day", "voting", "voting-cancelled", "night-mafia"].includes(result.game.phase)
    )
      return null;
    return draft;
  };
  try {
    if (trigger === "clock") {
      if (g.phase === "sheriff-identification") return valid(phase(advanceOpeningPhase(g).phase));
      if (g.phase === "goodbye-speech" && (g.goodbyeSeats?.length ?? 0) === 1)
        return valid(phase(completeGoodbyeSpeech(g).phase));
      if (g.phase !== "day" && g.phase !== "car-crash" && g.phase !== "goodbye-speech") return null;
      if (g.phase !== "goodbye-speech" && getCurrentTurnDuration(g) === 0) return null;
      const seat = getCurrentTurnSeat(g);
      return seat ? valid({ type: "turn.completed", payload: { seat } }) : null;
    }
    if (trigger === "settled") {
      if (g.phase === "voting-cancelled" || g.phase === "car-crash-skipped")
        return valid(phase("night-mafia"));
      if (g.phase === "car-crash-result") return valid(phase(completeCarCrashResult(g).phase));
      return null;
    }
    if (g.phase !== "night-resolution") return null;
    const roles = getNightCheckWindowsToOpen(g);
    if (roles.length) return valid({ type: "night.check-windows-opened", payload: { roles } });
    if (prepareBestMove(g).phase === "best-move") return valid(phase("best-move"));
    return valid(phase(completeNight(g).phase));
  } catch {
    return null;
  }
}
