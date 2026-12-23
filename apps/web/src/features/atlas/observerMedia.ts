import type { AudioFrame } from "./observation.js";
export type Grant = {
  camera: MediaStream;
  mic: (() => AudioFrame | undefined) | null;
  renew: (kind: WindowKind | null) => boolean;
  releaseMic: () => void;
};
type Acquire = (constraints: MediaStreamConstraints) => Promise<MediaStream>;
export type WindowKind = "calibration" | "ballot" | "speech";
const release = (stream?: MediaStream) => stream?.getTracks().forEach((t) => t.stop());
const healthy = (t: MediaStreamTrack) => t.readyState === "live" && !t.muted && t.enabled;

// Only the explicit local start creates an owner. Renewals belong to that grant,
// never to a later rehearsal, and cannot extend the hard session deadline.
export function observerGrant(get: Acquire, lost: () => void) {
  let active: AbortController | undefined;
  function stop() {
    active?.abort();
    active = undefined;
  }
  async function begin(allowed: boolean, speech: boolean): Promise<Grant | null> {
    stop();
    if (!allowed || document.hidden) return null;
    active = new AbortController();
    const { signal } = active;
    const fail = () => {
      if (!signal.aborted) {
        stop();
        lost();
      }
      return false;
    };
    const end = performance.now() + 600_000;
    const expire = window.setTimeout(fail, 600_000);
    let lease = window.setTimeout(fail, 30_000);
    signal.addEventListener("abort", () => {
      clearTimeout(expire);
      clearTimeout(lease);
    });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) fail();
      },
      { signal },
    );
    window.addEventListener("pagehide", fail, { signal });
    async function request(
      kind: "video" | "audio",
      constraints: MediaStreamConstraints,
      signal: AbortSignal,
    ) {
      const stream = await get(constraints);
      const tracks = stream.getTracks(),
        track = tracks[0];
      if (
        signal.aborted ||
        tracks.length !== 1 ||
        !track ||
        track.kind !== kind ||
        !healthy(track)
      ) {
        release(stream);
        return null;
      }
      signal.addEventListener("abort", () => release(stream));
      for (const event of ["mute", "ended"]) track.addEventListener(event, fail, { signal });
      return { stream, track };
    }
    try {
      const video = await request(
        "video",
        {
          audio: false,
          video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 15 } },
        },
        signal,
      );
      if (!video || signal.aborted) {
        fail();
        return null;
      }
      const { track, stream: camera } = video;
      const { width, height, deviceId } = track.getSettings();
      if (!width || !height) {
        fail();
        return null;
      }
      const audio = new AbortController();
      const releaseMic = () => audio.abort();
      signal.addEventListener("abort", releaseMic);
      const input = speech
        ? await request(
            "audio",
            { video: false, audio: { echoCancellation: true, noiseSuppression: true } },
            audio.signal,
          ).catch(() => null)
        : null;
      if (signal.aborted) return null;
      const mic = input
        ? await analyser(input.stream, audio.signal).catch(() => {
            releaseMic();
            return null;
          })
        : null;
      const micId = mic ? input?.track.getSettings().deviceId : undefined;
      let deadline = Infinity;
      function renew(kind: WindowKind | null) {
        if (signal.aborted) return false;
        const now = performance.now(),
          settings = track.getSettings();
        const speechActive = mic && !audio.signal.aborted;
        if (
          (speechActive &&
            input &&
            (!healthy(input.track) || input.track.getSettings().deviceId !== micId)) ||
          document.hidden ||
          now >= deadline ||
          now >= end ||
          (kind === "speech" && !speechActive) ||
          !healthy(track) ||
          settings.width !== width ||
          settings.height !== height ||
          settings.deviceId !== deviceId ||
          (kind !== "calibration" && kind !== "ballot" && kind !== "speech")
        )
          return fail();
        clearTimeout(lease);
        deadline = now + 1500;
        lease = window.setTimeout(fail, 1500);
        return true;
      }
      if (!renew("calibration")) return null;
      return { camera, renew, mic, releaseMic };
    } catch {
      fail();
      return null;
    }
  }
  return { begin, stop };
}

async function analyser(stream: MediaStream, signal: AbortSignal) {
  const context = new AudioContext();
  const close = () => {
    signal.removeEventListener("abort", close);
    void context.close().catch(() => {});
  };
  signal.addEventListener("abort", close);
  try {
    if (context.state === "suspended") await context.resume();
    if (signal.aborted || context.state !== "running") throw Error();
    const node = context.createAnalyser();
    node.fftSize = 2048;
    node.smoothingTimeConstant = 0;
    context.createMediaStreamSource(stream).connect(node);
    // Deliberately no connection to destination, media recorder or peer.
    const wave = new Float32Array(node.fftSize),
      spectrum = new Float32Array(node.frequencyBinCount);
    signal.addEventListener("abort", () => {
      wave.fill(0);
      spectrum.fill(0);
    });
    return () => {
      if (signal.aborted || context.state !== "running") return;
      node.getFloatTimeDomainData(wave);
      node.getFloatFrequencyData(spectrum);
      return { wave, spectrum, sampleRate: context.sampleRate };
    };
  } catch (error) {
    if (!signal.aborted) close();
    throw error;
  }
}
