import { afterEach, expect, it, vi } from "vitest";
import { observerGrant } from "./observerMedia.js";
import { captureRoom } from "./recording.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function track(kind = "video") {
  return Object.assign(new EventTarget(), {
    kind,
    stop: vi.fn(),
    enabled: true,
    muted: false,
    readyState: "live",
    getSettings: () => ({ width: 1920, height: 1080, deviceId: "fixed" }),
  });
}
function stream(...tracks: ReturnType<typeof track>[]) {
  return { getTracks: () => tracks } as unknown as MediaStream;
}

it("requires a local start and releases late grants even after a replacement session", async () => {
  const old = track(),
    current = track();
  const get = vi.fn().mockResolvedValueOnce(stream(old)).mockResolvedValueOnce(stream(current));
  const owner = observerGrant(get, vi.fn());
  expect(await owner.begin(false, true)).toBeNull();
  expect(get).not.toHaveBeenCalled();
  const pending = owner.begin(true, false);
  owner.stop();
  const live = await owner.begin(true, false);
  expect(get).toHaveBeenCalledWith({
    audio: false,
    video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 15 } },
  });
  expect(await pending).toBeNull();
  expect(old.stop).toHaveBeenCalledOnce();
  expect(live?.camera.getTracks()).toEqual([current]);
  expect(current.stop).not.toHaveBeenCalled();
  owner.stop();
  owner.stop();
  expect(current.stop).toHaveBeenCalledOnce();
});

it.each(["mute", "ended", "pagehide", "hidden", "lost lease", "invalid window", "device switch"])(
  "drops the camera on %s and cannot rearm",
  async (reason) => {
    vi.useFakeTimers();
    const c = track(),
      lost = vi.fn(),
      get = vi.fn(async () => stream(c));
    const owner = observerGrant(get, lost);
    const grant = await owner.begin(true, false);
    vi.advanceTimersByTime(1400);
    expect(grant?.renew("ballot")).toBe(true);
    vi.advanceTimersByTime(101);
    expect(lost).not.toHaveBeenCalled();
    if (reason === "hidden") {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
    } else if (reason === "pagehide") window.dispatchEvent(new Event(reason));
    else if (reason === "lost lease") vi.advanceTimersByTime(1399);
    else if (reason === "invalid window") grant?.renew(null);
    else if (reason === "device switch") {
      c.getSettings = () => ({ width: 1920, height: 1080, deviceId: "other" });
      grant?.renew("calibration");
    } else c.dispatchEvent(new Event(reason));
    expect(c.stop).toHaveBeenCalledOnce();
    expect(lost).toHaveBeenCalledOnce();
    expect(grant?.renew("ballot")).toBe(false);
    expect(get).toHaveBeenCalledOnce();
  },
);
it("fails closed on denial, stale input, wrong tracks and invalid dimensions", async () => {
  const muted = track(),
    bad = track(),
    mic = track("audio");
  muted.muted = true;
  bad.getSettings = () => ({ width: 0, height: 720, deviceId: "fixed" });
  const get = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(stream(muted))
    .mockResolvedValueOnce(stream(bad))
    .mockResolvedValueOnce(stream(mic));
  const lost = vi.fn(),
    owner = observerGrant(get, lost);
  for (let i = 0; i < 4; i++) expect(await owner.begin(true, false)).toBeNull();
  for (const c of [bad, muted, mic]) expect(c.stop).toHaveBeenCalledOnce();
  expect(lost).toHaveBeenCalledTimes(4);
});

it.each(["granted", "denied", "late", "context failed", "drop speech"])(
  "keeps analysis separate from a recording: mic %s",
  async (mode) => {
    const camera = track(),
      mic = track("audio"),
      rec = track("audio"),
      lost = vi.fn();
    const take = {
      start: vi.fn(),
      stop: vi.fn(),
      state: "recording",
      onstop: () => {},
    };
    const recorder = vi.fn(function () {
      return take;
    });
    vi.stubGlobal("MediaRecorder", recorder);
    const recording = Object.assign(stream(rec), { getAudioTracks: () => [rec] });
    const stopRecording = captureRoom("test", recording, vi.fn(), vi.fn());
    expect(take.start).toHaveBeenCalledOnce();
    const graph = { connect: vi.fn() },
      node = {
        connect: vi.fn(),
        fftSize: 2048,
        frequencyBinCount: 1024,
        getFloatTimeDomainData: vi.fn(),
        getFloatFrequencyData: vi.fn(),
      };
    const context = {
      state: "running",
      close: vi.fn(async () => {}),
      createMediaStreamSource: vi.fn(() => graph),
      createAnalyser: vi.fn(() => {
        if (mode === "context failed") throw Error();
        return node;
      }),
    };
    vi.stubGlobal("AudioContext", function () {
      return context;
    });
    const audio = stream(mic);
    const get = vi.fn().mockResolvedValueOnce(stream(camera));
    const owner = observerGrant(get, lost);
    get.mockImplementationOnce(async () => {
      if (mode === "denied") throw Error();
      if (mode === "late") owner.stop();
      return audio;
    });
    const grant = await owner.begin(true, true);
    expect(get).toHaveBeenNthCalledWith(2, {
      video: false,
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    if (mode === "granted") {
      expect(context.createMediaStreamSource).toHaveBeenCalledWith(audio);
      expect(graph.connect).toHaveBeenCalledWith(node);
      expect(node.connect).not.toHaveBeenCalled();
      expect(grant?.mic?.()).toBeDefined();
      expect(node.getFloatTimeDomainData).toHaveBeenCalledOnce();
      expect(grant?.renew("speech")).toBe(true);
      mic.getSettings = () => ({ width: 1920, height: 1080, deviceId: "other" });
      expect(grant?.renew("speech")).toBe(false);
    } else if (mode === "drop speech") {
      grant?.releaseMic?.();
      expect(mic.stop).toHaveBeenCalledOnce();
      expect(context.close).toHaveBeenCalledOnce();
      expect(grant?.mic?.()).toBeUndefined();
      expect(grant?.renew("ballot")).toBe(true);
      expect(camera.stop).not.toHaveBeenCalled();
    } else if (mode === "late") expect(grant).toBeNull();
    else {
      expect(grant?.mic).toBeNull();
      expect(grant?.renew("ballot")).toBe(true);
      expect(camera.stop).not.toHaveBeenCalled();
    }
    owner.stop();
    expect(recorder).toHaveBeenCalledOnce();
    expect(recorder).toHaveBeenCalledWith(recording);
    expect(take.stop).not.toHaveBeenCalled();
    expect(rec.stop).not.toHaveBeenCalled();
    stopRecording();
    take.onstop();
    expect(take.stop).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledTimes(2);
    expect(grant?.mic?.()).toBeUndefined();
    expect(camera.stop).toHaveBeenCalledOnce();
    if (mode !== "denied") expect(mic.stop).toHaveBeenCalledOnce();
    if (mode === "granted" || mode === "context failed")
      expect(context.close).toHaveBeenCalledOnce();
    expect(lost).toHaveBeenCalledTimes(mode === "granted" ? 1 : 0);
  },
);

it("cannot renew as speech without a mic or escape the ten-minute cap", async () => {
  vi.useFakeTimers();
  const c = track(),
    lost = vi.fn();
  const owner = observerGrant(async () => stream(c), lost);
  const videoOnly = await owner.begin(true, false);
  expect(videoOnly?.renew("speech")).toBe(false);
  expect(c.stop).toHaveBeenCalledOnce();
  const session = await owner.begin(true, false);
  for (let t = 0; t < 599; t++) {
    vi.advanceTimersByTime(1000);
    expect(session?.renew("calibration")).toBe(true);
  }
  vi.advanceTimersByTime(1000);
  expect(session?.renew("calibration")).toBe(false);
  expect(lost).toHaveBeenCalledTimes(2);
});
