import type { LocalTrack } from "./local-music-library.js";

export interface LocalPlayback {
  readonly track: LocalTrack | null;
  readonly position: number;
  readonly duration: number;
  readonly seekable: boolean;
  readonly status: "paused" | "starting" | "playing";
  readonly error: "play" | "seek" | "fade" | null;
}

export const idleLocalPlayback: LocalPlayback = {
  track: null,
  position: 0,
  duration: 0,
  seekable: false,
  status: "paused",
  error: null,
};

interface AudioGraph {
  readonly context: AudioContext;
  readonly source: MediaElementAudioSourceNode;
  readonly gain: GainNode;
}

interface Fade {
  readonly initial: number;
  readonly target: number;
  readonly started: number;
  readonly duration: number;
  readonly timer: ReturnType<typeof setInterval>;
}

const timingEvents = [
  "loadedmetadata",
  "durationchange",
  "progress",
  "canplay",
  "timeupdate",
  "seeked",
];

export class LocalAudio {
  private state = idleLocalPlayback;
  private url: string | null = null;
  private graph: AudioGraph | null = null;
  private fade: Fade | null = null;
  private level = 1;
  private playVersion = 0;

  constructor(
    private readonly audio: HTMLAudioElement,
    private readonly publish: (state: LocalPlayback) => void,
    private readonly nextTrack: (id: number) => LocalTrack | null,
  ) {
    for (const event of timingEvents) audio.addEventListener(event, this.syncTime);
    audio.addEventListener("pause", this.onPause);
    audio.addEventListener("ended", this.onEnded);
    audio.addEventListener("error", this.onError);
  }

  get track(): LocalTrack | null {
    return this.state.track;
  }

  cue(track: LocalTrack | null): void {
    if (this.track?.id !== track?.id) this.setSource(track);
  }

  play(track: LocalTrack, fadeIn = false): void {
    if (this.track?.id !== track.id || this.url === null) this.setSource(track);
    if (this.url === null) return;
    // Both resume() and play() must be called synchronously from the host's
    // gesture. Do not await either before invoking the other on iPad/Safari.
    const ready = this.unlockOutput();
    this.cancelFade();
    if (!this.setLevel(fadeIn ? 0 : 1)) {
      void ready?.catch(() => undefined);
      this.stop("fade");
      return;
    }
    this.start(fadeIn, ready);
  }

  fadeOut(duration: number): void {
    if (this.state.status !== "playing") return;
    this.update({ error: null });
    this.beginFade(0, duration);
  }

  pause(): void {
    this.stop(null);
    this.syncTime();
  }

  seek(seconds: number): void {
    const { duration } = this.state;
    if (duration <= 0 || this.audio.seekable.length === 0 || !Number.isFinite(seconds)) return;
    try {
      this.audio.currentTime = Math.max(0, Math.min(seconds, duration));
      if (this.state.error === "seek") this.update({ error: null });
      this.syncTime();
    } catch {
      this.update({ error: "seek" });
    }
  }

  dispose(): void {
    ++this.playVersion;
    this.cancelFade();
    for (const event of timingEvents) this.audio.removeEventListener(event, this.syncTime);
    this.audio.removeEventListener("pause", this.onPause);
    this.audio.removeEventListener("ended", this.onEnded);
    this.audio.removeEventListener("error", this.onError);
    this.clearSource();
    this.graph?.source.disconnect();
    this.graph?.gain.disconnect();
    void this.graph?.context.close().catch(() => undefined);
    this.graph = null;
  }

  private update(state: Partial<LocalPlayback>): void {
    this.state = { ...this.state, ...state };
    this.publish(this.state);
  }

  private syncTime = (): void => {
    if (this.url === null || this.audio.error) return;
    const { duration, currentTime } = this.audio;
    const length = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const position = Number.isFinite(currentTime) ? Math.max(0, Math.min(currentTime, length)) : 0;
    const seekable = length > 0 && this.audio.seekable.length > 0;
    if (
      length !== this.state.duration ||
      position !== this.state.position ||
      seekable !== this.state.seekable
    )
      this.update({ duration: length, position, seekable });
  };

  private onPause = (): void => {
    // A pause task can also come from loading a different source or from the
    // track reaching its end; only a real pause of the current track stops it.
    if (this.audio.paused && !this.audio.ended && this.state.status === "playing") {
      this.pause();
    }
  };

  private onEnded = (): void => {
    if (!this.audio.ended || this.state.status !== "playing" || this.track === null) return;
    const next = this.nextTrack(this.track.id);
    if (next === null) {
      this.stop(null);
      this.syncTime();
      return;
    }
    // Reuse the gesture-authorized element and any running ramp. A fade-out
    // crossing a track boundary continues to silence/pause its successor.
    this.setSource(next, true);
    if (this.url !== null) this.start(false);
  };

  private onError = (): void => {
    if (this.url === null || !this.audio.error) return;
    this.stop("play");
    this.update({ duration: 0, position: 0, seekable: false });
  };

  private clearSource(): void {
    if (!this.audio.paused) this.audio.pause();
    if (this.url === null) return;
    this.audio.removeAttribute("src");
    this.audio.load();
    URL.revokeObjectURL(this.url);
    this.url = null;
  }

  private setSource(track: LocalTrack | null, preserveFade = false): void {
    ++this.playVersion;
    this.clearSource();
    if (!preserveFade) {
      this.cancelFade();
      if (this.level !== 1) this.setLevel(1);
    }
    this.update({ ...idleLocalPlayback, track });
    if (track === null) return;
    try {
      this.url = URL.createObjectURL(track.file);
      this.audio.src = this.url;
      this.audio.load();
    } catch {
      this.stop("play");
    }
  }

  private start(fadeIn: boolean, ready?: Promise<void>): void {
    const version = ++this.playVersion;
    this.update({ status: "starting", error: null });
    try {
      if (this.audio.error) this.audio.load();
      const playing = this.audio.play();
      void Promise.all([ready, playing]).then(
        () => {
          if (version !== this.playVersion) return;
          if (this.audio.paused) {
            this.stop("play");
            return;
          }
          this.update({ status: "playing" });
          if (fadeIn) this.beginFade(1, 2_000);
        },
        () => {
          if (version === this.playVersion) this.stop("play");
        },
      );
    } catch {
      void ready?.catch(() => undefined);
      this.stop("play");
    }
  }

  private stop(error: LocalPlayback["error"]): void {
    ++this.playVersion;
    this.audio.pause();
    this.cancelFade();
    this.setLevel(1);
    this.update({ status: "paused", error });
  }

  private unlockOutput(): Promise<void> | undefined {
    if (this.graph === null) {
      const Context =
        window.AudioContext ??
        (window as Window & { readonly webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (Context === undefined) return undefined;
      let context: AudioContext | undefined;
      try {
        context = new Context();
        const gain = context.createGain();
        gain.connect(context.destination);
        const source = context.createMediaElementSource(this.audio);
        source.connect(gain);
        this.graph = { context, source, gain };
      } catch {
        void context?.close().catch(() => undefined);
        return undefined;
      }
    }
    try {
      return this.graph.context.state === "running" ? undefined : this.graph.context.resume();
    } catch (error) {
      return Promise.reject(error);
    }
  }

  private setLevel(level: number): boolean {
    this.level = level;
    if (this.graph !== null) {
      const { context, gain } = this.graph;
      gain.gain.setValueAtTime(level, context.currentTime);
      return true;
    }
    try {
      if (Math.abs(this.audio.volume - level) < 0.001) return true;
      this.audio.volume = level;
      return Math.abs(this.audio.volume - level) < 0.001;
    } catch {
      return false;
    }
  }

  private get time(): number {
    return this.graph === null ? performance.now() : this.graph.context.currentTime * 1_000;
  }

  private cancelFade(): void {
    const fade = this.fade;
    if (fade === null) return;
    clearInterval(fade.timer);
    this.fade = null;
    const fraction = Math.max(0, Math.min(1, (this.time - fade.started) / fade.duration));
    if (this.graph !== null) {
      const { context, gain } = this.graph;
      gain.gain.cancelScheduledValues(context.currentTime);
    }
    this.setLevel(fade.initial + (fade.target - fade.initial) * fraction);
  }

  private beginFade(target: number, duration: number): void {
    this.cancelFade();
    const initial = this.level;
    const started = this.time;
    if (this.graph !== null) {
      const { context, gain } = this.graph;
      gain.gain.setValueAtTime(initial, context.currentTime);
      gain.gain.linearRampToValueAtTime(target, (started + duration) / 1_000);
    }
    const timer = setInterval(() => {
      const fraction = Math.min(1, (this.time - started) / duration);
      if (this.graph === null && !this.setLevel(initial + (target - initial) * fraction)) {
        this.stop("fade");
        return;
      }
      if (fraction < 1) return;
      this.cancelFade();
      if (target === 0) this.stop(null);
    }, 25);
    this.fade = { initial, target, started, duration, timer };
  }
}
