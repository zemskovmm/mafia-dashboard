import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getCurrentTurnDuration, getCurrentTurnSeat, type GameState } from "@mafia/game-domain";
import type { TimerControlsHandle } from "../timer/TimerControls.js";
import { speechKey } from "./calls.js";
import type { AtlasBinding } from "./clock.js";

type Speech = {
  turn: string;
  phase: "intro" | "starting" | "clock" | "expiry" | "handover";
};

const timedTurn = (game: GameState | null) =>
  game?.phase === "day" || game?.phase === "car-crash" ? speechKey(game) : null;

// A practice table is itself a modal. Never act through another dialog over it.
export const blocked = () =>
  document.hidden ||
  !!document.querySelector('dialog[open]:not(.practice-window), [aria-modal="true"]');

export function useSpeakingRound(
  game: GameState | null,
  advance: AtlasBinding["advance"],
  timer: RefObject<TimerControlsHandle | null>,
  speak: (game: GameState, keys: string[], ended: () => void) => void,
  silence: () => void,
) {
  const [active, setActive] = useState(false);
  const [occupied, setOccupied] = useState(false);
  const current = useRef({ game, advance });
  const speech = useRef<Speech | null>(null);
  const deadline = useRef<number | undefined>(undefined);
  const stop = useCallback(() => {
    clearTimeout(deadline.current);
    speech.current = null;
    setActive(false);
  }, []);
  const turn = timedTurn(game);
  useLayoutEffect(() => {
    current.current = { game, advance };
    if (speech.current && (!advance || speech.current.turn !== turn)) stop();
  });
  useLayoutEffect(() => stop, [stop]);

  // Each completion belongs to one particular utterance, not just a seat number.
  // A missing callback may end delegation, but must never complete an action.
  function wait(state: GameState, step: Speech, keys: string[], done: (live: GameState) => void) {
    const phase = step.phase;
    deadline.current = window.setTimeout(() => {
      stop();
      silence();
    }, 20000);
    speak(state, keys, () => {
      if (speech.current !== step || step.phase !== phase) return;
      clearTimeout(deadline.current);
      const live = current.current.game;
      if (!live || !current.current.advance || timedTurn(live) !== step.turn || blocked())
        return stop();
      done(live);
    });
  }

  function begin(state: GameState) {
    const key = timedTurn(state);
    if (!key || !advance || blocked()) return false;
    const seconds = getCurrentTurnDuration(state);
    if (seconds !== 30 && seconds !== 60) return false;
    const step: Speech = { turn: key, phase: "intro" };
    speech.current = step;
    setActive(true);
    wait(
      state,
      step,
      [`player${getCurrentTurnSeat(state)}`, seconds === 60 ? "minute" : "short"],
      () => {
        step.phase = "starting";
        timer.current?.start(seconds);
        if (step.phase === "starting") stop();
      },
    );
    return true;
  }

  function clock(event: "start" | "cancel" | "expiry") {
    setOccupied(event === "start");
    const step = speech.current;
    if (!step) return false;
    if (event === "start" && step.phase === "starting") {
      step.phase = "clock";
      return false;
    }
    if (event !== "expiry" || step.phase !== "clock" || !game || !advance || blocked()) {
      stop();
      silence();
      return false;
    }
    step.phase = "expiry";
    wait(game, step, ["expiry"], (live) => {
      const seat = getCurrentTurnSeat(live);
      const next = live.turnOrder[live.currentTurnIndex + 1];
      if (!seat || !next || !live.players.some((p) => p.seat === next && p.status === "active"))
        return stop();
      step.phase = "handover";
      // Only a synchronously accepted transition can continue the round.
      try {
        current.current.advance?.(seat);
      } finally {
        if (speech.current === step) stop();
      }
    });
    return true;
  }

  return {
    active,
    stop,
    clock,
    available: !!turn && !!advance && !occupied,
    start: () => game && !occupied && !speech.current && begin(game),
    handover: (after: GameState) => speech.current?.phase === "handover" && begin(after),
  };
}
