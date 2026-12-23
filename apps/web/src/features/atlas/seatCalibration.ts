import { difference, envelope, type Sound } from "./observation.js";
export type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
export type Place = { seat: number; mouth: Box; table: Box };
export type Layout = { reference: Box; places: Place[] };
export type Size = { width: number; height: number };
export function sourcePoint(
  point: Point,
  display: Box,
  source: Size,
  mirror = false,
): Point | null {
  const scale = Math.min(display.width / source.width, display.height / source.height);
  const width = source.width * scale,
    height = source.height * scale;
  const x = (point.x - display.x - (display.width - width) / 2) / width;
  const y = (point.y - display.y - (display.height - height) / 2) / height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x: mirror ? 1 - x : x, y } : null;
}
export function fits(b: Box, existing: Box[], size: Size) {
  return (
    b.width * size.width >= 24 &&
    b.height * size.height >= 16 &&
    b.x >= 0 &&
    b.y >= 0 &&
    b.x + b.width <= 1 &&
    b.y + b.height <= 1 &&
    !existing.some(
      (a) =>
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height,
    )
  );
}
export function layout(seats: number[], boxes: Box[], size: Size): Layout | null {
  if (
    seats.length < 9 ||
    seats.length > 10 ||
    new Set(seats).size !== seats.length ||
    seats.some((n) => !Number.isInteger(n) || n < 1 || n > 10)
  )
    return null;
  if (
    boxes.length !== seats.length * 2 + 1 ||
    !boxes.every((b, i) => fits(b, boxes.slice(0, i), size))
  )
    return null;
  return {
    reference: boxes[0]!,
    places: seats.map((seat, i) => ({ seat, mouth: boxes[i * 2 + 1]!, table: boxes[i * 2 + 2]! })),
  };
}

export type Gestures = { neutral: Float32Array[]; fist: Float32Array[]; palm: Float32Array[] };
export type Contact = "neutral" | "fist" | "uncertain";
export function median(values: number[]) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
}
export function template(rows: Float32Array[]) {
  return rows[0]!.map((_, i) => median(rows.map((row) => row[i]!)));
}

// A second independent take must fit well inside each class boundary.
// A palm is a negative control, not a second way to vote.
export function trainContact(
  train: Gestures,
  challenge: Gestures,
): ((crop: Float32Array) => Contact) | null {
  const labels = ["neutral", "fist", "palm"] as const;
  if (labels.some((key) => train[key].length < 5 || challenge[key].length < 5)) return null;
  const models = labels.map((key) => ({ key, center: template(train[key]) }));
  let separation = Infinity,
    noise = 0;
  for (const a of models) {
    for (const b of models)
      if (a !== b) separation = Math.min(separation, difference(a.center, b.center));
    for (const row of [...train[a.key], ...challenge[a.key]])
      noise = Math.max(noise, difference(row, a.center));
  }
  if (!(separation > 4 * noise)) return null;
  const radius = Math.min(separation / 4, noise * 1.5 + separation / 10);
  return (crop) => {
    for (const { key, center } of models)
      if (key !== "palm" && difference(crop, center) <= radius) return key;
    return "uncertain";
  };
}

export type Utterance = { at: number; crop: Float32Array; sound: Sound };
export type Mouth = { center: Float32Array; move: number; reach: number; floor: number };
export function trainMouth(quiet: Utterance[], speech: Utterance[]): Mouth | null {
  if (quiet.length < 5 || speech.length < 10) return null;
  const center = template(quiet.map((q) => q.crop));
  const floor = Math.max(...quiet.map((q) => q.sound.level));
  const rest = Math.max(...quiet.map((q) => difference(q.crop, center)));
  const moving = speech.slice(1).map((s, i) => difference(s.crop, speech[i]!.crop));
  const check = envelope();
  const clear = moving.map((motion, i) =>
    check(speech[i + 1]!.at, speech[i + 1]!.sound, motion, floor),
  );
  const typical = median(moving);
  if (!(typical > rest * 3) || !clear.some(Boolean)) return null;
  const reach = Math.max(...speech.map((s) => difference(s.crop, center)));
  return { center, move: Math.max(rest * 2, typical / 4), reach: reach * 1.5, floor };
}
