import { afterEach, expect, it, vi } from "vitest";
import { captureRoom, savedTakes } from "./recording.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function recording() {
  vi.useFakeTimers();
  const track = Object.assign(new EventTarget(), {
    muted: false,
    enabled: true,
    readyState: "live",
    stop: vi.fn(),
  });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const recorder = {
    start: vi.fn(),
    stop: vi.fn(),
    state: "recording",
    ondataavailable: vi.fn<(event: { data: Blob }) => void>(),
    onstop: () => {},
  };
  vi.stubGlobal("MediaRecorder", function () {
    return recorder;
  });
  vi.stubGlobal("indexedDB", { open: () => ({}) });
  const error = vi.fn();
  const end = vi.fn();
  const stop = captureRoom("club/user", stream as unknown as MediaStream, error, end);
  recorder.ondataavailable({ data: new Blob(["frame"], { type: "audio/webm" }) });
  return { track, recorder, error, end, stop };
}

it("skips invalid journal entries rather than breaking all recovery controls", async () => {
  const take = { id: new Date().toISOString(), type: "audio/webm;codecs=opus", complete: true };
  const result = [null, { ...take, id: "bad date" }, { ...take, type: "text/html" }, take];
  const tx = { objectStore: () => ({ getAll: () => ({ result }) }), oncomplete: () => {} };
  const db = { transaction: () => tx, close: vi.fn() };
  const request = { result: db, onsuccess: () => {} };
  vi.stubGlobal("indexedDB", { open: () => request });
  vi.stubGlobal("IDBKeyRange", { bound: vi.fn() });
  const saved = savedTakes("current");
  request.onsuccess();
  tx.oncomplete();
  expect(await saved).toEqual([take]);
});

it("keeps an export available when the storage request stalls", async () => {
  const { stop, recorder, error, end } = recording();
  stop();
  recorder.onstop();
  await vi.advanceTimersByTimeAsync(6000);
  expect(error).toHaveBeenCalledOnce();
  expect(end).toHaveBeenCalledOnce();
  expect(end.mock.calls[0]?.[0]).toMatchObject({ complete: true, audio: { size: 5 } });
});

it.each(["throws", "no event"])("recovers once when recorder stop fails: %s", async (mode) => {
  const { track, stop, recorder, end } = recording();
  if (mode === "throws")
    recorder.stop.mockImplementation(() => {
      throw Error("device lost");
    });
  expect(stop).not.toThrow();
  expect(track.stop).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(9000);
  expect(end.mock.calls[0]?.[0]).toMatchObject({ complete: false, audio: { size: 5 } });
  recorder.onstop();
  await vi.advanceTimersByTimeAsync(100);
  expect(end).toHaveBeenCalledOnce();
});

it.each(["mute", "ended"])("marks input %s as partial rather than continuing", async (event) => {
  const { track, recorder, end } = recording();
  track.dispatchEvent(new Event(event));
  expect(recorder.stop).toHaveBeenCalledOnce();
  recorder.onstop();
  await vi.advanceTimersByTimeAsync(6000);
  expect(end.mock.calls[0]?.[0]).toMatchObject({ complete: false, audio: { size: 5 } });
});
