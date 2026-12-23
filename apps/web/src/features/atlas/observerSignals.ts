import {
  normalize,
  difference,
  voteWindow,
  interruptionWindow,
  envelope,
  type Sound,
} from "./observation.js";
import {
  template,
  trainContact,
  trainMouth,
  type Mouth,
  type Utterance,
  type Box,
  type Size,
  type Layout,
  type Gestures,
  type Contact,
} from "./seatCalibration.js";
export type Frame = { at: number; size: Size; read: (box: Box) => Float32Array };
export function watchFrames(
  video: HTMLVideoElement,
  onFrame: (frame: Frame) => void,
  failed: () => void,
) {
  const canvas = document.createElement("canvas");
  canvas.width = 24;
  canvas.height = 16;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || !video.requestVideoFrameCallback) throw Error();
  let stopped = false,
    last = -Infinity,
    stamp = -Infinity,
    size: Size | undefined;
  const buffers = new Map<Box, Float32Array>();
  const read = (box: Box) => {
    const { videoWidth: w, videoHeight: h } = video;
    ctx.drawImage(video, box.x * w, box.y * h, box.width * w, box.height * h, 0, 0, 24, 16);
    const pixels = ctx.getImageData(0, 0, 24, 16).data;
    const out = buffers.get(box) ?? new Float32Array(24 * 16);
    buffers.set(box, out);
    if (!normalize(pixels, out)) throw Error();
    return out;
  };
  const frame: VideoFrameRequestCallback = (at, { mediaTime, expectedDisplayTime }) => {
    if (stopped) return;
    try {
      if (
        at - last >= 100 &&
        mediaTime > stamp &&
        video.readyState >= 2 &&
        at - expectedDisplayTime <= 100
      ) {
        const start = performance.now();
        const { videoWidth: width, videoHeight: height } = video;
        size ??= { width, height };
        if (!width || !height || size.width !== width || size.height !== height) throw Error();
        last = at;
        stamp = mediaTime;
        onFrame({ at, size, read });
        ctx.clearRect(0, 0, 24, 16);
        if (performance.now() - start > 80) throw Error();
      }
      // One outstanding callback, never queue work behind a slow readback.
      if (!stopped) handle = video.requestVideoFrameCallback(frame);
    } catch {
      cancel();
      failed();
    }
  };
  let handle = video.requestVideoFrameCallback(frame);
  function cancel() {
    stopped = true;
    video.cancelVideoFrameCallback(handle);
    ctx?.clearRect(0, 0, 24, 16);
    for (const vector of buffers.values()) vector.fill(0);
    buffers.clear();
  }
  return cancel;
}

export type Pose = "neutral" | "fist" | "palm" | "speaking";
export type Prompt = { seat: number; pose: Pose; again: boolean };
export type Trial = "speech" | "ballot";
export type Snapshot = {
  prompt?: Prompt;
  busy: boolean;
  ballot: boolean;
  speech: boolean;
  trial?: Trial;
  result?: { kind: Trial; seats: number[] };
};

function speechTrial(
  map: Layout,
  speaker: number,
  mouths: Map<number, Mouth>,
  mic: () => Sound | undefined,
) {
  const detect = interruptionWindow(speaker);
  const previous = new Map<number, Float32Array>();
  let source: number | undefined,
    correlate = envelope();
  return ({ read, at }: Frame) => {
    const audio = mic();
    if (!audio) throw Error("Mic lost");
    let covered = false;
    const samples = map.places.map(({ seat, mouth }) => {
      const profile = mouths.get(seat)!;
      const crop = read(mouth),
        last = previous.get(seat);
      const motion = last ? difference(crop, last) : 0;
      if (difference(crop, profile.center) > profile.reach) covered = true;
      if (last) last.set(crop);
      else previous.set(seat, crop.slice());
      return {
        seat,
        mouth: motion > profile.move,
        contact: "uncertain" as const,
        motion,
        floor: profile.floor,
      };
    });
    const moving = samples.filter((s) => s.mouth);
    const only = !covered && moving.length === 1 ? moving[0] : undefined;
    if (source !== only?.seat) {
      source = only?.seat;
      correlate = envelope();
    }
    const clear = !!only && correlate(at, audio, only.motion, only.floor);
    const seat = detect(at, samples, clear, covered);
    return seat ? [seat] : [];
  };
}

function gestures(): Gestures {
  return { neutral: [], fist: [], palm: [] };
}
function referenceGuard() {
  const burst: Float32Array[] = [];
  let center: Float32Array | undefined,
    limit = 0;
  return (crop: Float32Array) => {
    if (!center) {
      burst.push(crop.slice());
      if (burst.length < 5) return;
      center = template(burst);
      const noise = Math.max(...burst.map((row) => difference(row, center!)));
      if (!(noise < 0.12)) throw Error("Unstable calibration reference");
      limit = Math.max(0.06, 2 * noise);
      burst.length = 0;
    }
    if (!(difference(center, crop) <= limit)) throw Error("Reference moved");
  };
}

// A shadow session has no link, game, recorder or persistence. Only state()
// crosses into the view; it never includes a frame, template or score.
export function shadow(map: Layout, mic?: () => Sound | undefined) {
  const prompts = map.places.flatMap(({ seat }) => {
    const poses: Pose[] = ["neutral", "fist", "palm", "neutral", "palm", "fist"];
    if (mic) poses.push("speaking");
    return poses.map((pose, i) => ({ seat, pose, again: i >= 3 && pose !== "speaking" }));
  });
  let state: Snapshot = { prompt: prompts[0], busy: false, ballot: false, speech: false };
  const mouths = new Map<number, Mouth>();
  const quiet: Utterance[] = [],
    speech: Utterance[] = [];
  const contacts = new Map<number, (crop: Float32Array) => Contact>();
  let guard = referenceGuard(),
    train = gestures(),
    challenge = gestures();
  let frames = 0,
    previous = 0,
    expires = 0,
    discarded = false;
  let trial: ((frame: Frame) => number[]) | undefined;
  const seats = new Set<number>();
  function capture() {
    if (!state.prompt || state.busy || discarded) return false;
    frames = 0;
    state = { ...state, busy: true };
    return true;
  }
  function calibrate({ read, at }: Frame, { seat, pose, again }: Prompt) {
    if (frames && (at <= previous || at - previous > 200)) throw Error("Interrupted calibration");
    previous = at;
    const place = map.places.find((p) => p.seat === seat)!;
    if (pose !== "speaking") (again ? challenge : train)[pose].push(read(place.table).slice());
    if (mic && (pose === "neutral" || pose === "speaking")) {
      const audio = mic();
      if (!audio) throw Error("Mic lost");
      (pose === "neutral" ? quiet : speech).push({
        at,
        crop: read(place.mouth).slice(),
        sound: audio,
      });
    }
    if (++frames < (pose === "speaking" ? 15 : 5)) return;
    prompts.shift();
    if (prompts[0]?.seat !== seat) {
      const contact = trainContact(train, challenge);
      if (contact) contacts.set(seat, contact);
      const mouth = trainMouth(quiet, speech);
      if (mouth) mouths.set(seat, mouth);
      quiet.length = 0;
      speech.length = 0;
      train = gestures();
      challenge = gestures();
    }
    state = {
      ...state,
      prompt: prompts[0],
      busy: false,
      ballot: contacts.size === map.places.length,
      speech: mouths.size === map.places.length,
    };
    if (!state.prompt) {
      if (!state.ballot) contacts.clear();
      if (!state.speech) mouths.clear();
      if (!state.ballot && !state.speech) throw Error("Failed calibration");
    }
  }
  function open(kind: Trial, at: number, speaker?: number) {
    if (discarded || state.busy || state.prompt || !state[kind] || !Number.isFinite(at))
      return false;
    if (kind === "speech") {
      if (!mic || !speaker || !mouths.has(speaker)) return false;
      trial = speechTrial(map, speaker, mouths, mic);
    } else {
      const detect = voteWindow();
      trial = ({ read, at }) =>
        detect(
          at,
          map.places.map(({ seat, table }) => ({
            seat,
            contact: contacts.get(seat)!(read(table)),
            mouth: false,
          })),
          true,
        );
    }
    seats.clear();
    expires = at + (kind === "ballot" ? 5000 : 8000);
    state = { ...state, trial: kind, busy: true, result: undefined };
    return true;
  }
  function process(frame: Frame) {
    if (discarded) return;
    guard(frame.read(map.reference));
    if (state.prompt && state.busy) calibrate(frame, state.prompt);
    else if (state.trial && trial) {
      if (frame.at < expires) {
        for (const seat of trial(frame)) seats.add(seat);
      } else {
        state = {
          ...state,
          busy: false,
          result: { kind: state.trial, seats: [...seats] },
          trial: undefined,
        };
        trial = undefined;
        seats.clear();
        expires = frame.at + 10000;
      }
    } else if (state.result && frame.at >= expires) state = { ...state, result: undefined };
  }
  function clear() {
    discarded = true;
    quiet.length = 0;
    speech.length = 0;
    mouths.clear();
    contacts.clear();
    seats.clear();
    trial = undefined;
    guard = referenceGuard();
    train = gestures();
    challenge = gestures();
    state = { busy: false, ballot: false, speech: false };
  }
  return { state: () => state, capture, open, process, clear };
}
