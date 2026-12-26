import type { HybridVoice } from "./hybrid.js";

export const tones = ["calm", "authoritative", "theatrical", "friendly"] as const;
export interface Voice {
  language: "ru" | "en";
  tone: (typeof tones)[number];
  clips: Map<string, string>;
  names: string[];
}
const common = [
  "planning",
  "sleep",
  "greeting",
  "night",
  "don",
  "sheriff",
  "opening",
  "morning",
  "minute",
  "short",
  "nominate",
  "warning",
  "expiry",
  "voting",
  "repeat",
  "tie",
  "both",
  "all",
  "stop",
  "farewell",
  "red",
  "black",
  "draw",
  "cancelled",
  "count0",
];
export const requiredClips = [
  ...common,
  ...Array.from({ length: 10 }, (_, i) =>
    ["vote", "player", "count"].map((k) => k + (i + 1)),
  ).flat(),
];

// Import data only. No URLs, markup, executable model, or raw microphone reference.
export function readVoice(text: string): Voice {
  if (text.length > 32 * 1024 * 1024) throw Error("Large pack");
  const value = JSON.parse(text);
  if (
    value?.version !== 1 ||
    !["ru", "en"].includes(value.language) ||
    !tones.includes(value.tone) ||
    !Array.isArray(value.names) ||
    value.names.length > 32 ||
    !value.names.every((n: unknown) => typeof n === "string" && n.length <= 100)
  )
    throw Error("Invalid pack");
  const names: string[] = value.names;
  const clips = new Map<string, string>();
  for (const key of [...requiredClips, ...names.map((_, i) => `name${i}`)]) {
    const data = value.clips?.[key];
    if (
      typeof data !== "string" ||
      data.length > 1500000 ||
      data.length < 64 ||
      !data.startsWith("UklG")
    )
      throw Error("Invalid clip");
    const bytes = atob(data);
    const header = bytes.slice(0, 44);
    const view = new DataView(Uint8Array.from(header, (c) => c.charCodeAt(0)).buffer);
    if (
      header.slice(0, 4) !== "RIFF" ||
      header.slice(8, 16) !== "WAVEfmt " ||
      header.slice(36, 40) !== "data" ||
      bytes.length < 46 ||
      bytes.length % 2 !== 0 ||
      view.getUint32(4, true) !== bytes.length - 8 ||
      view.getUint32(16, true) !== 16 ||
      view.getUint16(20, true) !== 1 ||
      view.getUint16(22, true) !== 1 ||
      view.getUint32(24, true) !== 24000 ||
      view.getUint32(28, true) !== 48000 ||
      view.getUint16(32, true) !== 2 ||
      view.getUint16(34, true) !== 16 ||
      view.getUint32(40, true) !== bytes.length - 44 ||
      Math.ceil(bytes.length / 3) * 4 !== data.length
    )
      throw Error("Invalid WAV");
    clips.set(key, data);
  }
  return { language: value.language, tone: value.tone, names, clips };
}

async function bounded<T>(operation: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("Audio unavailable")), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export class AtlasAudio {
  brisk = false;
  onInterruption?: () => void;
  private generation = 0;
  private sources: AudioBufferSourceNode[] = [];
  private streaming?: AbortController;
  private context?: AudioContext;
  private buffers = new Map<string, AudioBuffer>();
  constructor(private readonly create = () => new AudioContext()) {}
  cancel() {
    this.generation++;
    this.streaming?.abort();
    this.streaming = undefined;
    for (const node of this.sources) {
      node.onended = null;
      try {
        node.stop();
      } catch {
        /* Already ended. */
      }
      try {
        node.disconnect();
      } catch {
        /* A failed output must not prevent cancellation of the other sources. */
      }
    }
    this.sources = [];
  }
  dispose() {
    this.cancel();
    this.closeContext();
  }
  private closeContext() {
    this.buffers.clear();
    if (this.context) {
      this.context.onstatechange = null;
      void this.context.close().catch(() => {});
    }
    this.context = undefined;
  }
  async unlock() {
    const generation = this.generation;
    const ctx = (this.context ??= this.create());
    try {
      await bounded(ctx.resume());
      if (ctx !== this.context || ctx.state !== "running") throw Error("Audio unavailable");
      ctx.onstatechange = () => {
        if (ctx !== this.context || ctx.state === "running") return;
        // Drop queued prompts before a suspended device resumes.
        this.dispose();
        this.onInterruption?.();
      };
      return ctx;
    } catch (error) {
      if (generation === this.generation && ctx === this.context) this.closeContext();
      throw error;
    }
  }
  async stream(voice: HybridVoice, keys: string[], ended?: () => void) {
    this.cancel();
    const generation = this.generation;
    const controller = (this.streaming = new AbortController());
    let watchdog: number | undefined;
    const arm = () => {
      clearTimeout(watchdog);
      watchdog = window.setTimeout(() => controller.abort(), 4000);
    };
    try {
      const context = await this.unlock();
      if (generation !== this.generation) return;
      let next = 0;
      let pending = 0;
      let complete = false;
      const finish = () => {
        if (complete && !pending && generation === this.generation && context.state === "running") {
          complete = false;
          ended?.();
        }
      };
      arm();
      for await (const pcm of voice(keys, controller.signal)) {
        if (generation !== this.generation) return;
        controller.signal.throwIfAborted();
        if (context.state !== "running") throw Error("Audio interrupted");
        arm();
        const buffer = context.createBuffer(1, pcm.length, 24000);
        buffer.copyToChannel(pcm, 0);
        const node = context.createBufferSource();
        node.buffer = buffer;
        this.sources.push(node);
        node.connect(context.destination);
        pending++;
        node.onended = () => {
          if (!node.onended) return;
          node.onended = null;
          pending--;
          finish();
        };
        const at = Math.max(next, context.currentTime + (next ? 0 : 0.02));
        node.start(at);
        next = at + buffer.duration;
      }
      controller.signal.throwIfAborted();
      if (!next || context.state !== "running") throw Error("No playback");
      complete = true;
      finish();
    } catch (error) {
      if (generation === this.generation) {
        this.cancel();
        throw error;
      }
    } finally {
      clearTimeout(watchdog);
    }
  }
  async play(clips: Map<string, string>, keys: string[], ended?: () => void) {
    this.cancel();
    const generation = this.generation;
    try {
      const context = await this.unlock();
      if (generation !== this.generation) return;
      const buffers = await Promise.all(
        keys.map(async (key) => {
          const encoded = clips.get(key);
          if (!encoded) throw Error("Unknown cue");
          const cached = this.buffers.get(encoded);
          if (cached) return cached;
          const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
          const decoded = await bounded(context.decodeAudioData(bytes.buffer));
          if (generation === this.generation) {
            if (this.buffers.size >= 64) this.buffers.clear();
            this.buffers.set(encoded, decoded);
          }
          return decoded;
        }),
      );
      if (generation !== this.generation) return;
      if (context.state !== "running") throw Error("Audio interrupted");
      let at = context.currentTime;
      for (const buffer of buffers) {
        const node = context.createBufferSource();
        node.buffer = buffer;
        node.connect(context.destination);
        this.sources.push(node);
        if (ended && this.sources.length === buffers.length) {
          node.onended = () => {
            node.onended = null;
            if (generation === this.generation && context.state === "running") ended();
          };
        }
        node.start(at);
        at += buffer.duration + (this.brisk ? 0.035 : 0.08);
      }
    } catch (error) {
      if (generation === this.generation) {
        this.cancel();
        throw error;
      }
    }
  }
}
