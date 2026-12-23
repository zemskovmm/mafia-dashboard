export function normalize(data: Uint8ClampedArray, out: Float32Array) {
  const n = out.length;
  if (n !== 24 * 16 || data.length !== n * 4) return false;
  let sum = 0,
    squares = 0,
    clipped = 0;
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    const y = 0.299 * data[j]! + 0.587 * data[j + 1]! + 0.114 * data[j + 2]!;
    out[i] = y;
    sum += y;
    squares += y * y;
    if (y < 5 || y > 250) clipped++;
  }
  const mean = sum / n,
    sd = Math.sqrt(squares / n - mean * mean);
  if (mean < 25 || mean > 230 || clipped > n / 8 || !(sd >= 8)) {
    out.fill(0);
    return false;
  }
  for (let i = 0; i < n; i++) out[i] = (out[i]! - mean) / sd;
  return true;
}
export function difference(a: Float32Array, b: Float32Array) {
  if (!a.length || a.length !== b.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
}

export type SeatSample = {
  seat: number;
  contact: "neutral" | "fist" | "uncertain";
  mouth: boolean;
};
function valid(samples: readonly SeatSample[]) {
  return (
    samples.length <= 10 &&
    new Set(samples.map((s) => s.seat)).size === samples.length &&
    samples.every(({ seat }) => Number.isInteger(seat) && seat >= 1 && seat <= 10)
  );
}
export function voteWindow() {
  const seen = new Set<number>();
  const placements = new Map<number, { neutralAt: number; since?: number }>();
  let last = -Infinity;
  return (at: number, samples: readonly SeatSample[], open: boolean): number[] => {
    if (!open || !Number.isFinite(at) || at <= last || !valid(samples)) {
      placements.clear();
      return [];
    }
    if (at - last > 200) placements.clear();
    last = at;
    for (const seat of placements.keys())
      if (!samples.some((s) => s.seat === seat)) placements.delete(seat);
    const fresh: number[] = [];
    for (const { seat, contact } of samples) {
      if (seen.has(seat)) continue;
      if (contact === "neutral") {
        placements.set(seat, { neutralAt: at });
        continue;
      }
      const placement = placements.get(seat);
      if (!placement) continue;
      // Allow brief travel into the zone, not a held ambiguous object or a broken hold.
      if (placement.since === undefined && at - placement.neutralAt > 300) {
        placements.delete(seat);
        continue;
      }
      if (contact !== "fist") {
        if (placement.since !== undefined) placements.delete(seat);
        continue;
      }
      const crossing = samples.some((other) => {
        const gap = Math.abs(other.seat - seat);
        return other.contact === "uncertain" && (gap === 1 || gap === 9);
      });
      if (crossing) {
        placements.delete(seat);
        continue;
      }
      placement.since ??= at;
      if (at - placement.since >= 250) {
        seen.add(seat);
        fresh.push(seat);
      }
    }
    return fresh;
  };
}

export type AudioFrame = { wave: Float32Array; spectrum: Float32Array; sampleRate: number };
export type Sound = { level: number; voiceBand: boolean };
export function sound({ wave, spectrum, sampleRate }: AudioFrame): Sound {
  let squares = 0,
    peak = 0,
    total = 0,
    band = 0,
    loudest = 0;
  for (const sample of wave) {
    squares += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  for (let i = 0; i < spectrum.length; i++) {
    const power = 10 ** (spectrum[i]! / 10),
      hz = (i * sampleRate) / wave.length;
    total += power;
    loudest = Math.max(loudest, power);
    if (hz >= 100 && hz <= 4000) band += power;
  }
  return {
    level: Math.sqrt(squares / wave.length),
    voiceBand: peak < 0.98 && band > total * 0.7 && loudest < total * 0.35,
  };
}

// Only a synchrony hint: a single microphone cannot locate or identify a person.
export function envelope() {
  const recent: { x: number; y: number }[] = [];
  let last = -Infinity;
  return (at: number, { level, voiceBand }: Sound, motion: number, floor: number) => {
    if (at <= last || at - last > 200) recent.length = 0;
    last = at;
    if (!voiceBand || !(level > floor * 3) || !(motion > 0)) {
      recent.length = 0;
      return false;
    }
    recent.push({ x: level, y: motion });
    if (recent.length < 5) return false;
    if (recent.length > 5) recent.shift();
    let x = 0,
      y = 0,
      xx = 0,
      yy = 0,
      xy = 0;
    for (const p of recent) {
      x += p.x;
      y += p.y;
      xx += p.x * p.x;
      yy += p.y * p.y;
      xy += p.x * p.y;
    }
    const vx = 5 * xx - x * x,
      vy = 5 * yy - y * y;
    return vx > (x * 0.15) ** 2 && vy > (y * 0.1) ** 2 && 5 * xy - x * y > 0.6 * Math.sqrt(vx * vy);
  };
}

export function interruptionWindow(speaker: number) {
  let candidate: number | undefined,
    began = 0,
    last = -Infinity;
  const seen = new Set<number>();
  return (
    at: number,
    samples: readonly SeatSample[],
    clearSpeech: boolean,
    suppressed: boolean,
  ): number | null => {
    if (at <= last || !Number.isFinite(at)) {
      candidate = undefined;
      return null;
    }
    if (at - last > 200) candidate = undefined;
    last = at;
    const moving = samples.filter((s) => s.mouth);
    const seat =
      clearSpeech &&
      !suppressed &&
      valid(samples) &&
      samples.some((s) => s.seat === speaker) &&
      moving.length === 1
        ? moving[0]?.seat
        : undefined;
    if (seat !== candidate) {
      candidate = seat;
      began = at;
    }
    if (seat === undefined || seat === speaker || seen.has(seat) || at - began < 800) return null;
    seen.add(seat);
    return seat;
  };
}
