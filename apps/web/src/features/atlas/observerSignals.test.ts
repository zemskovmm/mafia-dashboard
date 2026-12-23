import { afterEach, expect, it, vi } from "vitest";
import { watchFrames, shadow, type Frame, type Pose } from "./observerSignals.js";
import { layout, type Box } from "./seatCalibration.js";
import type { Sound } from "./observation.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it("only reads requested crops of fresh decoded frames at most 10 Hz; resize cancels and wipes", () => {
  vi.useFakeTimers();
  let callback: VideoFrameRequestCallback = () => {};
  const source = {
    videoWidth: 1280,
    videoHeight: 720,
    readyState: 4,
    requestVideoFrameCallback: vi.fn((cb: VideoFrameRequestCallback) => {
      callback = cb;
      return 7;
    }),
    cancelVideoFrameCallback: vi.fn(),
  };
  const data = Uint8ClampedArray.from({ length: 384 * 4 }, (_, i) => (i % 8 >= 4 ? 90 : 160));
  const context = { drawImage: vi.fn(), getImageData: () => ({ data }), clearRect: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  const box = { x: 0.25, y: 0.25, width: 0.125, height: 0.125 };
  let feature: Float32Array | undefined;
  const read = vi.fn((frame: Frame) => {
    feature = frame.read(box);
  });
  const lost = vi.fn();
  const cancel = watchFrames(source as unknown as HTMLVideoElement, read, lost);
  const next = (at: number, mediaTime = at / 1000) =>
    callback(at, { mediaTime, expectedDisplayTime: at } as VideoFrameCallbackMetadata);
  next(0);
  next(20);
  next(100);
  next(200, 0.1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(context.drawImage).toHaveBeenCalledWith(source, 320, 180, 160, 90, 0, 0, 24, 16);
  expect(feature?.[0]).toBeCloseTo(1);
  source.videoHeight = 1080;
  next(300);
  next(400);
  cancel();
  expect(lost).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledTimes(2);
  expect(context.clearRect).toHaveBeenCalled();
  expect(feature?.[0]).toBe(0);
});

const size = { width: 1280, height: 720 };
const seats = Array.from({ length: 9 }, (_, i) => i + 1);
const map = layout(
  seats,
  Array.from({ length: 19 }, (_, i) => ({
    x: (i % 7) / 7,
    y: Math.floor(i / 7) / 3,
    width: 0.1,
    height: 0.1,
  })),
  size,
)!;
function fixture(speech = false) {
  let at = 0,
    drift = false,
    level = 0;
  const mic = vi.fn((): Sound => ({ level, voiceBand: level > 0.01 }));
  const observer = shadow(map, speech ? mic : undefined);
  const hands = new Map<number, number>(),
    mouths = new Map<number, number>();
  const read = vi.fn((box: Box) => {
    const seat = map.places.find((p) => p.table === box || p.mouth === box);
    return new Float32Array([
      seat ? ((seat.table === box ? hands : mouths).get(seat.seat) ?? 0) : drift ? 2 : 0,
      1,
      -1,
      0,
    ]);
  });
  function tick(delta = 100) {
    at += delta;
    observer.process({ at, size, read });
  }
  function calibrate(fail = false) {
    const values: Record<Pose, number> = { neutral: 0, fist: 1, palm: -1, speaking: 0 };
    for (let n = 0; n < seats.length * (speech ? 7 : 6); n++) {
      const prompt = observer.state().prompt;
      expect(prompt).toBeDefined();
      const { seat, pose, again } = prompt!;
      expect(observer.capture()).toBe(true);
      expect(observer.capture()).toBe(false);
      hands.set(seat, fail && again ? 0 : values[pose]);
      for (let f = 0; f < 18 && observer.state().busy; f++) {
        level = pose === "speaking" ? (f % 2 === 0 ? 0.12 : 0.04) : 0.001;
        mouths.set(seat, (mouths.get(seat) ?? 0) + (f % 4 < 2 ? level : -level));
        tick();
      }
      hands.clear();
      mouths.clear();
    }
    read.mockClear();
    mic.mockClear();
  }
  return {
    observer,
    calibrate,
    tick,
    hands,
    mouths,
    mic,
    read,
    now: () => at,
    noise: (v: number) => {
      level = v;
    },
    drift: () => {
      drift = true;
    },
  };
}
it("uses separate demonstrations, only table crops during a ballot, and a fresh baseline per trial", () => {
  const { observer, calibrate, hands, tick, read, now, drift } = fixture();
  expect(observer.open("ballot", 0)).toBe(false);
  calibrate();
  expect(observer.state()).toMatchObject({ ballot: true, speech: false });
  expect(observer.open("speech", now(), 1)).toBe(false);
  expect(observer.open("ballot", now())).toBe(true);
  hands.set(1, 1);
  tick();
  expect(read).toHaveBeenCalledTimes(10);
  hands.set(2, 1);
  hands.set(7, 1);
  hands.set(5, -1);
  for (let f = 0; f < 50; f++) tick();
  expect(observer.state().result).toEqual({ kind: "ballot", seats: [2, 7] });
  expect(observer.open("ballot", now())).toBe(true);
  expect(observer.state().result).toBeUndefined();
  for (let f = 0; f < 50; f++) tick();
  expect(observer.state().result?.seats).toEqual([]);
  drift();
  expect(() => tick()).toThrow();
});
it("aborts an inseparable calibration rather than guessing", () => {
  const { calibrate } = fixture();
  expect(() => calibrate(true)).toThrow(/calibration/i);
});

it("correlates changing mouth motion with mic power and excludes the speaking seat, overlap, quiet and occlusion", () => {
  const { observer, tick, calibrate, mic, noise, now, mouths, read } = fixture(true);
  calibrate();
  expect(observer.state()).toMatchObject({ speech: true, ballot: true });
  expect(observer.open("speech", now(), 10)).toBe(false);
  expect(observer.open("ballot", now())).toBe(true);
  for (let i = 0; i < 50; i++) tick();
  expect(mic).not.toHaveBeenCalled();
  for (const source of [
    "authorized",
    "overlap",
    "host",
    "chewing",
    "covered",
    "sudden",
    "steady",
    "clear",
  ]) {
    mouths.clear();
    read.mockClear();
    expect(observer.open("speech", now(), 1)).toBe(true);
    for (let f = 0; f < 80; f++) {
      const v = f % 2 === 0 ? 0.12 : 0.04;
      noise(source === "chewing" ? 0.001 : source === "steady" ? 0.15 : v);
      const change = (f % 4 < 2 ? v : -v) * (source === "sudden" ? 8 : 1);
      if (source === "authorized" || source === "overlap")
        mouths.set(1, (mouths.get(1) ?? 0) + change);
      if (source !== "authorized" && source !== "host")
        mouths.set(2, (mouths.get(2) ?? 0) + change);
      if (source === "covered") mouths.set(1, 2);
      tick();
    }
    expect(observer.state().result, source).toEqual({
      kind: "speech",
      seats: source === "clear" ? [2] : [],
    });
    expect(read).not.toHaveBeenCalledWith(map.places[0]!.table);
  }
  observer.clear();
  expect(observer.open("speech", now(), 1)).toBe(false);
  expect(observer.state().result).toBeUndefined();
});

it("does not calibrate across an interrupted capture", () => {
  const { observer, tick } = fixture();
  observer.capture();
  tick();
  expect(() => tick(201)).toThrow(/calibration/i);
});
it("can still test speech alone when the hand challenge fails", () => {
  const { observer, calibrate, now } = fixture(true);
  calibrate(true);
  expect(observer.state()).toMatchObject({ speech: true, ballot: false });
  expect(observer.open("ballot", now())).toBe(false);
  expect(observer.open("speech", now(), 2)).toBe(true);
});

it("skips stale presentations and never queues another decode behind an over-budget frame", () => {
  vi.useFakeTimers();
  let callback: VideoFrameRequestCallback = () => {};
  const source = {
    videoWidth: 1280,
    videoHeight: 720,
    readyState: 4,
    requestVideoFrameCallback: vi.fn((cb: VideoFrameRequestCallback) => {
      callback = cb;
      return 7;
    }),
    cancelVideoFrameCallback: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const slow = vi.fn(() => {
      vi.advanceTimersByTime(81);
    }),
    lost = vi.fn();
  watchFrames(source as unknown as HTMLVideoElement, slow, lost);
  callback(201, { mediaTime: 0.1, expectedDisplayTime: 0 } as VideoFrameCallbackMetadata);
  expect(slow).not.toHaveBeenCalled();
  callback(301, { mediaTime: 0.2, expectedDisplayTime: 300 } as VideoFrameCallbackMetadata);
  expect(lost).toHaveBeenCalledOnce();
  expect(source.requestVideoFrameCallback).toHaveBeenCalledTimes(2);
});
