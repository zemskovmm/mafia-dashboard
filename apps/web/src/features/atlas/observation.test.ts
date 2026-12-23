import { expect, it } from "vitest";
import {
  normalize,
  difference,
  voteWindow,
  sound,
  envelope,
  interruptionWindow,
  type SeatSample,
} from "./observation.js";

const sample = (seat: number, contact: SeatSample["contact"] = "neutral", mouth = false) => ({
  seat,
  contact,
  mouth,
});
it("requires fresh neutral-to-fist motion and reports once after 250ms, never reversing on withdrawal", () => {
  const detect = voteWindow(),
    held = [sample(4, "fist"), sample(5, "fist")];
  for (let t = 0; t <= 1000; t += 100) expect(detect(t, held, true)).toEqual([]);
  detect(1100, [sample(4), sample(5)], true);
  for (const t of [1200, 1300, 1449]) expect(detect(t, held, true)).toEqual([]);
  expect(detect(1450, held, true)).toEqual([4, 5]);
  for (let t = 1500; t <= 2500; t += 100) expect(detect(t, held, true)).toEqual([]);
  detect(2600, [sample(4)], true);
  for (let t = 2700; t <= 3200; t += 100) expect(detect(t, held, true)).toEqual([]);
  const next = voteWindow();
  for (let t = 3300; t <= 3900; t += 100) expect(next(t, held, true)).toEqual([]);
});
it.each(["duplicate", "missing", "reach", "cancel", "gap", "invalid seat"])(
  "does not bridge %s",
  (what) => {
    const detect = voteWindow(),
      fist = sample(4, "fist");
    detect(0, [sample(4)], true);
    detect(100, [fist], true);
    if (what !== "gap")
      detect(
        200,
        what === "duplicate"
          ? [fist, fist]
          : what === "missing"
            ? []
            : what === "reach"
              ? [sample(4, "uncertain")]
              : what === "invalid seat"
                ? [fist, sample(11)]
                : [fist],
        what !== "cancel",
      );
    for (const t of [301, 401, 501, 601, 701]) expect(detect(t, [fist], true)).toEqual([]);
    detect(800, [sample(4)], true);
    detect(900, [fist], true);
    detect(1100, [fist], true);
    expect(detect(1200, [fist], false)).toEqual([]);
  },
);

it("rejects unusable frames while preserving edges under an exposure shift", () => {
  const pixels = (level: number, range: number) =>
    Uint8ClampedArray.from({ length: 24 * 16 * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : level + (i % 8 < 4 ? range : 0),
    );
  const a = new Float32Array(384),
    b = new Float32Array(384);
  for (const [level, range] of [
    [0, 0],
    [255, 0],
    [0, 20],
    [70, 1],
    [190, 65],
  ] as const)
    expect(normalize(pixels(level, range), a)).toBe(false);
  expect(normalize(pixels(30, 40), a)).toBe(true);
  expect(normalize(pixels(99, 80), b)).toBe(true);
  expect(difference(a, b)).toBeCloseTo(0);
  expect(normalize(pixels(150, -50), b)).toBe(true);
  expect(difference(a, b)).toBeCloseTo(2);
  expect(normalize(new Uint8ClampedArray(), a)).toBe(false);
});

function signal(level: number, tone = false) {
  const wave = Float32Array.from({ length: 2048 }, (_, i) => (i % 2 === 0 ? level : -level));
  const spectrum = new Float32Array(1024).fill(-Infinity);
  spectrum.fill(-24, 20, tone ? 21 : 80);
  return sound({ wave, spectrum, sampleRate: 48000 });
}
it("requires changing speech-band power synchronized with mouth motion above the quiet floor", () => {
  const hint = envelope();
  const levels = [0.06, 0.1, 0.05, 0.16, 0.09];
  const run = (input: number[], motion: number[], tone = false) =>
    input.map((v, i) => hint(i * 100, signal(v, tone), motion[i]!, 0.01));
  expect(run(levels, levels)).toEqual([false, false, false, false, true]);
  for (const control of [
    [0, 0, 0, 0, 0],
    [0.1, 0.1, 0.1, 0.1, 0.1],
    [0, 0.1, 0, 0, 0],
    [0.001, 0.002, 0.001, 0.005, 0.006],
    [0.1, 0.2, 1, 0.2, 0.1],
  ])
    expect(run(control, control)).not.toContain(true);
  expect(run(levels, levels, true)).not.toContain(true);
  expect(run(levels, [0.2, 0.1, 0.2, 0.01, 0.1])).not.toContain(true);
  expect(run(levels, [0, 0, 0, 0, 0])).not.toContain(true);
  expect(hint(601, signal(0.2), 0.2, 0.01)).toBe(false);
});

it("checks overlap before excluding the authorized speaker, then needs 800ms of one clear source", () => {
  const detect = interruptionWindow(1),
    a = sample(1, "neutral", true),
    b = sample(2, "neutral", true),
    both = [a, b],
    solo = [sample(1), b];
  let t = 0;
  for (const row of [[a], [b, b], both, [], [sample(1), sample(2)]])
    for (let i = 0; i < 12; i++) expect(detect((t += 100), row, true, false)).toBeNull();
  for (let i = 0; i < 12; i++) expect(detect((t += 100), solo, false, false)).toBeNull();
  for (let i = 0; i < 12; i++) expect(detect((t += 100), solo, true, true)).toBeNull();
  for (let i = 0; i < 8; i++) expect(detect((t += 100), solo, true, false)).toBeNull();
  t += 201;
  for (let i = 0; i < 8; i++) expect(detect((t += 100), solo, true, false)).toBeNull();
  expect(detect((t += 100), solo, true, false)).toBe(2);
  for (let i = 0; i < 12; i++) expect(detect((t += 100), solo, true, false)).toBeNull();
});

it("abstains when an adjacent hand obscures ownership during placement, including the 10/1 boundary", () => {
  const detect = voteWindow();
  detect(0, [sample(1), sample(10), sample(5)], true);
  const reaching = [sample(1, "fist"), sample(10, "uncertain"), sample(5, "fist")];
  const held = [sample(1, "fist"), sample(10), sample(5, "fist")];
  expect(detect(100, reaching, true)).toEqual([]);
  detect(200, held, true);
  expect(detect(400, held, true)).toEqual([5]);
  for (let t = 500; t <= 1000; t += 100) expect(detect(t, held, true)).toEqual([]);
});
