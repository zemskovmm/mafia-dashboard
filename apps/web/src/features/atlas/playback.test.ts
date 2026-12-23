import { it, expect, vi } from "vitest";
import { AtlasAudio, readVoice } from "./playback.js";

it("shortens only Brisk joins after decode without changing playback rate", async () => {
  const starts: number[] = [];
  const rates: { value: number }[] = [];
  const context = {
    currentTime: 0,
    state: "running",
    resume: vi.fn(),
    decodeAudioData: async () => {
      context.currentTime = 0.2;
      return { duration: 1 };
    },
    createBufferSource: () => {
      const playbackRate = { value: 1 };
      rates.push(playbackRate);
      return {
        playbackRate,
        start: (at: number) => starts.push(at),
        stop: vi.fn(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
    },
  };
  const audio = new AtlasAudio(() => context as unknown as AudioContext);
  const clips = new Map([["call", "QUJD"]]);
  for (const gap of [1.08, 1.035]) {
    starts.length = 0;
    await audio.play(clips, ["call", "call"]);
    expect(starts[0]).toBe(0.2);
    expect(starts[1]! - starts[0]!).toBeCloseTo(gap, 5);
    audio.brisk = true;
  }
  expect(rates.map((rate) => rate.value)).toEqual([1, 1, 1, 1]);
});

it("prevents a stopped decode from starting and stops all scheduled sources on mute", async () => {
  let finish!: (value: AudioBuffer) => void;
  const delayed = new Promise<AudioBuffer>((resolve) => {
    finish = resolve;
  });
  const source = () => ({ start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() });
  const a = source(),
    b = source();
  const context = {
    resume: vi.fn().mockResolvedValue(undefined),
    currentTime: 3,
    state: "running",
    decodeAudioData: vi.fn().mockReturnValueOnce(delayed).mockResolvedValue({ duration: 2 }),
    createBufferSource: vi.fn().mockReturnValueOnce(a).mockReturnValueOnce(b),
  };
  const audio = new AtlasAudio(() => context as unknown as AudioContext);
  const clips = new Map([
    ["stop", "QUJD"],
    ["minute", "REVG"],
  ]);
  const first = audio.play(clips, ["stop"]);
  await vi.waitFor(() => expect(context.decodeAudioData).toHaveBeenCalled());
  audio.cancel();
  finish({ duration: 2 } as AudioBuffer);
  await first;
  expect(a.start).not.toHaveBeenCalled();
  await audio.play(clips, ["stop", "minute"]);
  expect(a.start).toHaveBeenCalledOnce();
  expect(b.start).toHaveBeenCalledOnce();
  audio.cancel();
  expect(a.stop).toHaveBeenCalled();
  expect(b.stop).toHaveBeenCalled();
  await expect(audio.play(clips, ["unknown"])).rejects.toThrow();
});
it("acknowledges the end of the last clip, never scheduling or a cancelled source", async () => {
  const nodes: AudioBufferSourceNode[] = [];
  const audio = new AtlasAudio(
    () =>
      ({
        resume: vi.fn(),
        state: "running",
        currentTime: 0,
        decodeAudioData: async () => ({ duration: 1 }),
        createBufferSource: () => {
          const node = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn() };
          nodes.push(node as unknown as AudioBufferSourceNode);
          return node;
        },
      }) as unknown as AudioContext,
  );
  const done = vi.fn();
  const clips = new Map([["call", "QUJD"]]);
  await audio.play(clips, ["call", "call"], done);
  nodes[0]!.onended?.(new Event("ended"));
  expect(done).not.toHaveBeenCalled();
  nodes[1]!.onended?.(new Event("ended"));
  expect(done).toHaveBeenCalledOnce();
  await audio.play(clips, ["call"], done);
  const stale = nodes[2]!.onended;
  audio.cancel();
  stale?.call(nodes[2]!, new Event("ended"));
  expect(done).toHaveBeenCalledOnce();
});

it("disconnects every scheduled cue on output interruption even if stop fails", async () => {
  const disconnect = vi.fn();
  const context = {
    state: "running",
    currentTime: 1,
    resume: vi.fn().mockResolvedValue(undefined),
    decodeAudioData: vi.fn().mockResolvedValue({ duration: 1 }),
    createBufferSource: () => ({
      connect: vi.fn(),
      start: vi.fn(),
      stop: () => {
        throw Error("already ended");
      },
      disconnect,
    }),
    onstatechange: null as null | (() => void),
    close: vi.fn().mockResolvedValue(undefined),
  };
  const audio = new AtlasAudio(() => context as unknown as AudioContext);
  await audio.play(new Map([["call", "QUJD"]]), ["call", "call"]);
  context.state = "interrupted";
  context.onstatechange?.();
  expect(disconnect).toHaveBeenCalledTimes(2);
});
it("keeps manual controls working if a disconnected device rejects cleanup", async () => {
  const context = {
    state: "running",
    resume: vi.fn().mockResolvedValue(null),
    decodeAudioData: vi.fn().mockResolvedValue({ duration: 1 }),
    createBufferSource: () => ({
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      disconnect() {
        throw Error("device lost");
      },
    }),
  };
  const audio = new AtlasAudio(() => context as unknown as AudioContext);
  await audio.play(new Map([["call", "QUJD"]]), ["call"]);
  expect(() => audio.cancel()).not.toThrow();
});
it("bounds a stalled resume and lets the host retry with fresh audio", async () => {
  vi.useFakeTimers();
  try {
    const stalled = { resume: () => new Promise(() => {}), close: vi.fn().mockResolvedValue(null) };
    const fresh = { state: "running", resume: vi.fn().mockResolvedValue(undefined) };
    const audio = new AtlasAudio(vi.fn().mockReturnValueOnce(stalled).mockReturnValue(fresh));
    const error = vi.fn();
    const attempt = audio.unlock().catch(error);
    await vi.advanceTimersByTimeAsync(3500);
    expect(error).toHaveBeenCalledOnce();
    await attempt;
    expect(await audio.unlock()).toBe(fresh);
  } finally {
    vi.useRealTimers();
  }
});
it("rejects remote sources and incomplete packs before changing the selected voice", async () => {
  const raw = {
    version: 1,
    tone: "calm",
    language: "ru",
    clips: { stop: "https://example.invalid/audio" },
    names: [],
  };
  expect(() => readVoice(JSON.stringify(raw))).toThrow();
});
