import { getCurrentTurnDuration, type GameState } from "@mafia/game-domain";
import type { RefObject } from "react";
import type { TimerControlsHandle } from "../timer/TimerControls.js";
import { calls, speechKey } from "./calls.js";
import type { AtlasHandle, RoutineHost } from "./clock.js";
import { opportunity } from "./hostSession.js";
import type { Trigger } from "./routine.js";
import { blocked } from "./useSpeakingRound.js";

export type Status =
  | "autoReady"
  | "armed"
  | "announcing"
  | "timing"
  | "hostInput"
  | "confirmVotes"
  | "paused"
  | "complete";
type Action = () => void;
type Port = {
  hybrid?: boolean;
  host?: RoutineHost;
  timer: RefObject<TimerControlsHandle | null>;
  announce: (game: GameState, keys: string[], ended?: Action) => void;
  silence: Action;
  failure: Action;
};
const terminal = (g: GameState) => ["finished", "draw", "cancelled"].includes(g.phase);
const privateChecks = (g: GameState) =>
  g.phase.startsWith("night-") && g.phase !== "night-mafia" && g.phase !== "night-mafia-result";
const votes = (g: GameState) => g.phase === "voting" || g.phase === "car-crash-decision";

// One instance per manager / rehearsal. Only explicit Start and accepted events
// begin steps; rendering a game (including a restored game) never does.
export class GameHost {
  private status: Status = "autoReady";
  private state: GameState | null = null;
  private effect = opportunity();
  private timeout?: number;
  private clockOwner?: symbol;
  private starting = false;
  private warned = false;
  private frozen = false;
  private retry?: () => Action;
  private resume?: Action;
  private sleepCalled = false;
  private readingCount = false;
  private announcedNext?: number;
  private cadence: "off" | "running" | "done" = "off";
  private port!: Port;

  constructor(private readonly notify: (status: Status) => void) {}

  update(port: Port) {
    this.port = port;
    if (this.active && (!port.host || port.host.current() !== this.state)) this.stop();
  }
  get active() {
    return this.status !== "autoReady" && this.status !== "complete";
  }
  get running() {
    return this.active && this.status !== "paused";
  }
  private show(next: Status) {
    this.status = next;
    this.notify(next);
  }
  private cancelEffect() {
    this.effect.cancel();
    clearTimeout(this.timeout);
    this.retry = undefined;
    this.readingCount = false;
  }
  // Mute and loss of authority never clear a clock the host can use manually.
  stop = () => {
    this.cancelEffect();
    this.clockOwner = undefined;
    this.frozen = false;
    this.resume = undefined;
    this.state = null;
    this.cadence = "off";
    this.sleepCalled = false;
    if (this.status !== "autoReady") {
      this.show("autoReady");
      this.port.silence();
    }
  };
  private clearClock() {
    if (this.clockOwner) this.port.timer.current?.clearOwned(this.clockOwner);
    this.clockOwner = undefined;
    this.frozen = false;
  }
  pause() {
    if (!this.running) return;
    this.resume = this.readingCount ? undefined : this.retry?.();
    this.cancelEffect();
    if (this.clockOwner) this.frozen = !!this.port.timer.current?.freeze(this.clockOwner, true);
    this.show("paused");
    this.port.silence();
  }
  start() {
    const host = this.port.host;
    if (!host || blocked() || this.running) return;
    if (this.status === "paused") {
      if (host.current() !== this.state) return this.stop();
      if (!this.state) return this.show("armed");
      if (this.clockOwner) {
        if (this.frozen && !this.port.timer.current?.freeze(this.clockOwner, false))
          return this.stop();
        this.frozen = false;
        return this.show("timing");
      }
      const retry = this.resume;
      this.resume = undefined;
      this.wait();
      return retry?.();
    }
    if (this.port.timer.current?.occupied()) return;
    this.state = host.current();
    if (!this.state) return this.show("armed");
    if (terminal(this.state)) return this.show("complete");
    this.wait();
    // Never reconstruct how far an interrupted night or decision has progressed.
    if (privateChecks(this.state) || this.state.phase === "best-move") return;
    this.enter(null, this.state);
  }
  private wait() {
    this.show(this.state && votes(this.state) ? "confirmVotes" : "hostInput");
  }
  private valid() {
    return this.running && !!this.state && !blocked() && !!this.port.host?.allows(this.state);
  }
  private once(key: string, done: Action) {
    const id = this.effect.issue(key);
    return () =>
      this.effect.take(id, key, true, () => {
        clearTimeout(this.timeout);
        if (!document.hidden && blocked()) return this.pause();
        this.retry = undefined;
        if (!this.valid()) return this.stop();
        try {
          done();
        } catch {
          this.port.failure();
        }
      });
  }
  private speak(keys: string[], done: Action) {
    if (!this.state || !keys.length) return this.wait();
    this.show("announcing");
    const chunk = keys.slice(0, 5);
    this.retry = () => () => this.speak(keys, done);
    const ended = this.once(chunk.join(":"), () => {
      if (keys.length > chunk.length) this.speak(keys.slice(chunk.length), done);
      else done();
    });
    this.timeout = window.setTimeout(this.port.failure, 20000);
    this.port.announce(this.state, chunk, ended);
  }
  private delay(ms: number, done: Action) {
    const until = performance.now() + ms;
    this.retry = () => {
      const remaining = Math.max(0, until - performance.now());
      return () => this.delay(remaining, done);
    };
    this.show("timing");
    this.timeout = window.setTimeout(this.once("dwell", done), ms);
  }
  private request(reason: Trigger) {
    this.wait();
    if (this.valid() && this.state) this.port.host?.request(this.state, reason);
  }
  private countdown(seconds: 10 | 20 | 30 | 60) {
    const clock = this.port.timer.current;
    if (!clock || clock.occupied()) return this.stop();
    this.warned = false;
    this.clockOwner = Symbol();
    this.starting = true;
    this.show("timing");
    clock.start(seconds, this.clockOwner);
    this.starting = false;
  }
  timer(event: Parameters<AtlasHandle["timer"]>[0]) {
    if (!this.active) return false;
    if (this.starting) return true;
    if (event === "start" || event === "cancel") {
      this.stop();
      return false;
    }
    if (!this.clockOwner || !this.state) return true;
    if (!this.valid()) {
      this.stop();
      return true;
    }
    if (event === "pause") {
      this.port.silence();
    } else if (event === "warning" && !this.warned && speechKey(this.state)) {
      this.warned = true;
      this.port.announce(this.state, ["warning"]);
    } else if (event === "expiry") {
      this.clockOwner = undefined;
      if (this.state.phase === "mafia-planning") {
        this.sleepCalled = true;
        this.speak(["sleep"], () => this.wait());
      } else if (this.state.phase === "sheriff-identification") this.request("clock");
      else if (this.state.phase === "best-move") this.wait();
      else if (speechKey(this.state)) this.speak(["expiry"], () => this.request("clock"));
      else this.wait();
    }
    return true;
  }
  confirm(count: number, commit: Action) {
    if (!this.running) return commit();
    if (!this.state || !votes(this.state) || this.status !== "confirmVotes" || !this.valid())
      return;
    const reviewed = this.state;
    const pair =
      this.port.hybrid &&
      reviewed.phase === "voting" &&
      reviewed.day === 1 &&
      reviewed.votingRound === "initial" &&
      reviewed.turnOrder.length === 2;
    const seat = reviewed.ballot?.selectedCandidateSeat;
    const final = pair && seat === reviewed.turnOrder[1];
    const next =
      pair &&
      seat === reviewed.turnOrder[0] &&
      reviewed.players.some(
        (p) => p.status === "active" && reviewed.voteAssignments[p.seat] === undefined,
      )
        ? reviewed.turnOrder[1]
        : undefined;
    const keys = final ? ["thanks"] : [`count${count}`];
    if (next) keys.push(`vote${next}`);
    this.readingCount = true;
    this.speak(keys, () => {
      this.readingCount = false;
      this.wait();
      if (this.state !== reviewed) return;
      // Only the synchronous, accepted advance from this review can reuse its prompt.
      this.announcedNext = next;
      try {
        commit();
      } finally {
        this.announcedNext = undefined;
      }
    });
  }
  transition(before: GameState | null, after: GameState) {
    if (!this.active) return false;
    if (this.state !== before || !this.running) {
      this.stop();
      return true;
    }
    this.state = after;
    if (
      after.ballot?.dispute ||
      after.disciplinaryRemovals?.some((r) => r.departure === "pending" || r.checkCompletionPending)
    ) {
      this.cancelEffect();
      this.clearClock();
      this.port.silence();
      this.wait();
      return true;
    }
    if (
      before &&
      (privateChecks(before) || before.phase === "best-move") &&
      (privateChecks(after) || after.phase === "best-move")
    ) {
      if (this.cadence === "done" && before.phase !== after.phase) {
        this.cancelEffect();
        this.clearClock();
        this.afterChecks();
      }
      return true;
    }
    if (
      before &&
      before.phase === after.phase &&
      speechKey(before) === speechKey(after) &&
      before.currentTurnIndex === after.currentTurnIndex &&
      before.ballot?.selectedCandidateSeat === after.ballot?.selectedCandidateSeat &&
      !before.ballot?.dispute
    ) {
      // A nomination/support refreshes the accepted head but not the speech.
      if (this.readingCount) {
        this.cancelEffect();
        this.port.silence();
        this.wait();
      }
      return true;
    }
    this.cancelEffect();
    this.clearClock();
    this.port.silence();
    if (
      this.announcedNext &&
      before?.phase === "voting" &&
      after.phase === "voting" &&
      after.ballot?.selectedCandidateSeat === this.announcedNext
    ) {
      this.stopHands();
      return true;
    }
    this.enter(before, after);
    return true;
  }
  private stopHands() {
    this.delay(1000, () => this.speak(["stop"], () => this.wait()));
  }
  // Neither role availability nor a private result influences these public offsets.
  private checks() {
    this.cadence = "running";
    this.speak(["don"], () =>
      this.delay(10000, () => {
        this.speak(["sheriff"], () =>
          this.delay(10000, () => {
            this.cadence = "done";
            this.afterChecks();
          }),
        );
      }),
    );
  }
  private afterChecks() {
    this.wait();
    if (this.state?.phase === "best-move") this.delay(0, () => this.countdown(20));
    else if (this.state?.phase === "night-resolution") this.delay(0, () => this.request("morning"));
  }
  private enter(before: GameState | null, game: GameState) {
    const keys = calls(before, game)
      .flatMap((c) => c.keys)
      .filter((key) => key !== "sleep" || !this.sleepCalled);
    const phase = game.phase;
    if (terminal(game)) {
      const finish = () => this.show("complete");
      return keys.length ? this.speak(keys, finish) : finish();
    }
    if (phase === "night-mafia") this.cadence = "off";
    if (before?.phase === "night-mafia-result" && (privateChecks(game) || phase === "best-move"))
      return this.checks();
    if (
      phase === "voting-cancelled" ||
      phase === "car-crash-result" ||
      phase === "car-crash-skipped"
    )
      return this.delay(2000, () => this.request("settled"));
    if (!keys.length) return this.wait();
    this.speak(keys, () => {
      if (phase === "mafia-planning") return this.countdown(60);
      if (phase === "sheriff-identification") return this.countdown(10);
      if (phase === "voting") return this.stopHands();
      if (speechKey(game)) {
        const seconds = phase === "goodbye-speech" ? 60 : getCurrentTurnDuration(game);
        if (seconds === 60 || seconds === 30) return this.countdown(seconds);
      }
      this.wait();
    });
  }
}
