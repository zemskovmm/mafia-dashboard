import {
  getCurrentTurnSeat,
  getCurrentTurnDuration,
  getActiveNominations,
  type GameState,
} from "@mafia/game-domain";

export const groups = ["night", "day", "timer", "voting", "departures", "results"] as const;
export type Group = (typeof groups)[number];
export type Call = { group: Group; keys: string[] };

export function speechKey(game: GameState | null) {
  if (!game || !["day", "car-crash", "goodbye-speech"].includes(game.phase)) return null;
  const seat = getCurrentTurnSeat(game);
  if (
    !seat ||
    !game.players.some(
      (p) => p.seat === seat && (game.phase === "goodbye-speech" || p.status === "active"),
    )
  )
    return null;
  if (game.phase === "day" && !getCurrentTurnDuration(game)) return null;
  return `${game.day}:${game.phase}:${game.currentTurnIndex}:${seat}`;
}

// Only this projection can create automatic calls. Neither saved events nor
// their private payloads go to the player, recorder or voice preparation tool.
export function calls(before: GameState | null, game: GameState): Call[] {
  const result: Call[] = [];
  const add = (group: Group, ...keys: string[]) => result.push({ group, keys });
  const entered = before?.phase !== game.phase;
  const seat = getCurrentTurnSeat(game);
  const newSpeaker =
    entered ||
    before?.currentTurnIndex !== game.currentTurnIndex ||
    getCurrentTurnSeat(before) !== seat;
  switch (game.phase) {
    case "day":
    case "car-crash":
    case "goodbye-speech": {
      const farewell = game.phase === "goodbye-speech";
      if (
        entered &&
        before &&
        game.day > before.day &&
        (game.phase === "day" || game.goodbyeNext === "day")
      )
        add("day", game.day === 1 ? "opening" : "morning");
      if (entered && game.phase === "car-crash") add("voting", "tie");
      if (
        !newSpeaker ||
        !seat ||
        !game.players.some((p) => p.seat === seat && (farewell || p.status === "active"))
      )
        break;
      if (farewell) add("departures", `player${seat}`, "farewell");
      else {
        const seconds = getCurrentTurnDuration(game);
        add(
          game.phase === "day" ? "day" : "voting",
          `player${seat}`,
          seconds === 60 ? "minute" : seconds === 30 ? "short" : "nominate",
        );
      }
      break;
    }
    case "voting": {
      const ballot = game.ballot;
      if (!ballot || ballot.dispute) break;
      if (entered)
        add(
          "voting",
          game.votingRound === "repeat" ? "repeat" : "voting",
          ...getActiveNominations(game).map((n) => `player${n.candidateSeat}`),
        );
      if (entered || ballot.selectedCandidateSeat !== before?.ballot?.selectedCandidateSeat)
        add("voting", `vote${ballot.selectedCandidateSeat}`);
      break;
    }
    case "car-crash-decision": {
      const seats = game.carCrashSeats ?? [];
      if (
        entered &&
        seats.length >= 2 &&
        seats.length < game.players.filter((p) => p.status === "active").length
      )
        add("voting", seats.length === 2 ? "both" : "all");
      break;
    }
    case "finished":
      if (entered && game.winner) add("results", game.winner);
      break;
    case "draw":
    case "cancelled":
      if (entered) add("results", game.phase);
      break;
    default: {
      // The host can skip intermediate setup steps. Later private windows can
      // be absent, so their two public wake calls are always manual.
      if (game.phase === "sheriff-identification" && before?.phase === "mafia-planning")
        add("night", "sleep");
      const prompts: Partial<Record<GameState["phase"], string>> = {
        "mafia-planning": "planning",
        "mafia-sleep": "sleep",
        "sheriff-identification": "greeting",
        "night-mafia": "night",
      };
      const prompt = prompts[game.phase];
      if (entered && prompt) add("night", prompt);
    }
  }
  return result;
}
