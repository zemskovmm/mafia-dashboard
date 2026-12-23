import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  advanceSetupPhase,
  beginRoleDraw,
  completeCurrentTurn,
  completeRoleDraw,
  createGame,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
} from "@mafia/game-domain";
import { LiveSidePanel } from "../game/LiveSidePanel.js";
import { AtlasAudio, readVoice, requiredClips } from "./playback.js";
import type { AtlasHandle } from "./clock.js";

function day() {
  let setup = beginRoleDraw(
    createSetup(Array.from({ length: 10 }, (_, i) => ({ id: `person-${i}`, seat: i + 1 }))),
    createSeededRandom(23),
  );
  for (let i = 1; i <= 10; i++) setup = drawRoleForSeat(setup, i);
  let g = createGame(completeRoleDraw(setup));
  while (g.phase !== "day") g = advanceSetupPhase(g);
  return g;
}
function file() {
  const bytes = new Uint8Array(48);
  const h = new DataView(bytes.buffer);
  for (const [offset, text] of [
    [0, "RIFF"],
    [8, "WAVEfmt "],
    [36, "data"],
  ] as const)
    bytes.set(
      [...text].map((c) => c.charCodeAt(0)),
      offset,
    );
  h.setUint32(4, 40, true);
  h.setUint32(16, 16, true);
  h.setUint16(20, 1, true);
  h.setUint16(22, 1, true);
  h.setUint32(24, 24000, true);
  h.setUint32(28, 48000, true);
  h.setUint16(32, 2, true);
  h.setUint16(34, 16, true);
  h.setUint32(40, 4, true);
  const audio = btoa(String.fromCharCode(...bytes));
  const data = JSON.stringify({
    version: 1,
    language: "ru",
    tone: "calm",
    names: [],
    clips: Object.fromEntries(requiredClips.map((key) => [key, audio])),
  });
  return { size: data.length, text: async () => data };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("auditions the same line at either pace without starting a turn", async () => {
  vi.spyOn(AtlasAudio.prototype, "unlock").mockResolvedValue({} as AudioContext);
  const paces: boolean[] = [];
  const play = vi.spyOn(AtlasAudio.prototype, "play").mockImplementation(async function (
    this: AtlasAudio,
  ) {
    paces.push(this.brisk);
  });
  const voice = readVoice(await file().text());
  const advance = vi.fn();
  render(
    <LiveSidePanel
      game={day()}
      atlas={{
        owner: "a",
        live: true,
        reset: 0,
        control: createRef<AtlasHandle>(),
        advance,
        initialVoices: [voice],
      }}
    >
      {null}
    </LiveSidePanel>,
  );
  const tap = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  tap("Atlas");
  expect(screen.queryByRole("button", { name: "Original" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  tap("Sound check");
  tap("Brisk");
  expect(play).toHaveBeenCalledOnce();
  tap("Sound check");
  expect(paces).toEqual([false, true]);
  expect(play.mock.calls).toEqual(Array(2).fill([voice.clips, ["morning", "player1", "minute"]]));
  expect(advance).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("Pause timer")).toBeNull();
  await act(async () => tap("Enable Atlas"));
  vi.useFakeTimers();
  for (const seconds of [60, 30, 20, 10]) {
    tap(`Start ${seconds} second timer`);
    expect(screen.getByLabelText("Pause timer")).toHaveTextContent(String(seconds));
    act(() => vi.advanceTimersByTime(seconds * 1000 - 200));
    expect(screen.getByLabelText("Pause timer")).toHaveTextContent("1");
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByLabelText("Pause timer")).toBeNull();
    expect(play.mock.calls.at(-1)?.[1]).toEqual(["expiry"]);
  }
  expect(advance).not.toHaveBeenCalled();
});

it("routes only public cues to the paired Mac, cancels and fails silent on a lost link", async () => {
  const play = vi.spyOn(AtlasAudio.prototype, "play").mockResolvedValue();
  const sent: unknown[] = [];
  const channel = {
    readyState: "open",
    send: (text: string) => sent.push(JSON.parse(text)),
    close: vi.fn(),
    onopen: () => {},
    onmessage: vi.fn<(event: MessageEvent) => void>(),
    onclose: () => {},
  };
  vi.stubGlobal(
    "RTCPeerConnection",
    class {
      createDataChannel = () => channel;
      iceGatheringState = "complete";
      localDescription = { sdp: "answer" };
      setLocalDescription = vi.fn();
      setRemoteDescription = vi.fn();
      close = vi.fn();
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ ticket: "fixture", sdp: "offer", completion: true })),
  );
  const control = createRef<AtlasHandle>();
  const g = day();
  const next = completeCurrentTurn(g);
  const advance = vi.fn();
  render(
    <LiveSidePanel
      game={g}
      atlas={{
        owner: "A",
        peer: { club: "c", manager: "m" },
        live: true,
        reset: 0,
        control,
        advance,
      }}
    >
      {null}
    </LiveSidePanel>,
  );
  const tap = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  tap("Atlas");
  fireEvent.change(screen.getByLabelText("Mac pairing code"), { target: { value: "123456" } });
  await act(async () => tap("Pair Mac"));
  act(() => {
    channel.onopen();
    channel.onmessage(
      new MessageEvent("message", { data: '["status",100,"idle",false,false,false]' }),
    );
  });
  expect(screen.queryByLabelText("Import voice packs")).toBeNull();
  expect(screen.queryByRole("button", { name: "Brisk" })).toBeNull();
  expect(screen.queryByText("Set cue pace on the Mac.")).not.toBeNull();
  expect(screen.getByRole("button", { name: "Start recording" })).toBeDisabled();
  act(() => control.current?.transition(g, next));
  expect(JSON.stringify(sent)).not.toContain("player");
  await act(async () => tap("Enable Atlas"));
  sent.length = 0;
  act(() => control.current?.transition(g, next));
  expect(sent).toEqual([["cancel"], ["play", 100, "player2", "minute"]]);
  act(() => {
    control.current?.timer("start");
    control.current?.timer("warning");
  });
  expect(sent.at(-1)).toEqual(["play", 100, "warning"]);
  tap("Mute Atlas");
  expect(sent.at(-1)).toEqual(["cancel"]);
  tap("Atlas");
  await act(async () => tap("Enable Atlas"));
  const ended = (id: number) =>
    act(() =>
      channel.onmessage(new MessageEvent("message", { data: JSON.stringify(["ended", id]) })),
    );
  expect(screen.queryByLabelText("Run speaking round")).toBeNull();
  act(() => control.current?.timer("cancel"));
  vi.useFakeTimers();
  const heartbeat = window.setInterval(
    () => channel.onmessage(new MessageEvent("message", { data: '["ping"]' })),
    750,
  );
  tap("Run speaking round");
  expect(sent.at(-1)).toEqual(["speak", 100, 1, "player1", "minute"]);
  tap("Stop automation");
  tap("Run speaking round");
  ended(1);
  expect(screen.queryByLabelText("Pause timer")).toBeNull();
  ended(2);
  expect(screen.getByLabelText("Pause timer")).toHaveTextContent("60");
  act(() => vi.advanceTimersByTime(60000));
  expect(sent.at(-1)).toEqual(["speak", 100, 3, "expiry"]);
  ended(2);
  expect(advance).not.toHaveBeenCalled();
  ended(3);
  ended(3);
  expect(advance).toHaveBeenCalledExactlyOnceWith(1);
  tap("Run speaking round");
  act(() => channel.onclose());
  ended(4);
  clearInterval(heartbeat);
  expect(screen.queryByLabelText("Pause timer")).toBeNull();
  vi.useRealTimers();
  expect(screen.getByRole("alert")).toHaveTextContent("Mac disconnected");
  expect(screen.queryByRole("button", { name: "Mute Atlas" })).toBeNull();
  const count = sent.length;
  act(() => control.current?.transition(g, next));
  expect(sent.length).toBe(count);
  expect(play).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Start 60 second timer" })).toBeEnabled();
});

it("hands over to a nomination-only seat without starting another clock or skipping them", async () => {
  const play = vi.spyOn(AtlasAudio.prototype, "play").mockResolvedValue();
  vi.spyOn(AtlasAudio.prototype, "unlock").mockResolvedValue({} as AudioContext);
  const control = createRef<AtlasHandle>();
  const initial = day();
  const game = {
    ...initial,
    players: initial.players.map((p) => (p.seat === 2 ? { ...p, mutePending: true } : p)),
  };
  const next = completeCurrentTurn(game);
  const advance = vi.fn(() => control.current?.transition(game, next));
  const voice = readVoice(await file().text());
  const panel = (state: ReturnType<typeof day>) => (
    <LiveSidePanel
      game={state}
      atlas={{ owner: "a", live: true, reset: 0, control, advance, initialVoices: [voice] }}
    >
      {null}
    </LiveSidePanel>
  );
  const { rerender } = render(panel(game));
  const tap = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => tap("Enable Atlas"));
  vi.useFakeTimers();
  tap("Run speaking round");
  act(() => play.mock.calls.at(-1)![2]!());
  act(() => vi.advanceTimersByTime(60000));
  act(() => play.mock.calls.at(-1)![2]!());
  rerender(panel(next));
  expect(advance).toHaveBeenCalledExactlyOnceWith(1);
  expect(play.mock.calls.at(-1)?.[1]).toEqual(["player2", "nominate"]);
  expect(screen.queryByLabelText("Stop automation")).toBeNull();
  expect(screen.queryByLabelText("Run speaking round")).toBeNull();
  expect(screen.queryByLabelText("Pause timer")).toBeNull();
});

it("remembers whole-game mode for the manager but never starts on remount or leaks to another manager", () => {
  const g = day();
  const control = createRef<AtlasHandle>();
  const request = vi.fn();
  const play = vi.spyOn(AtlasAudio.prototype, "play").mockResolvedValue();
  const panel = (owner: string) => (
    <LiveSidePanel
      game={g}
      atlas={{
        owner,
        control,
        reset: 0,
        live: true,
        auto: { current: () => g, allows: () => true, request },
      }}
    >
      {null}
    </LiveSidePanel>
  );
  const { rerender } = render(panel("mgr-1"));
  const tap = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  tap("Atlas");
  fireEvent.click(screen.getByLabelText("Automate whole game"));
  tap("Close");
  expect(screen.getByLabelText("Start Auto")).toBeDisabled();
  rerender(panel("mgr-2"));
  expect(screen.queryByLabelText("Start Auto")).toBeNull();
  rerender(panel("mgr-1"));
  expect(screen.getByLabelText("Start Auto")).toBeDisabled();
  expect(play).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("offers one-tap enable in a prepared rehearsal without speaking on load", async () => {
  const play = vi.spyOn(AtlasAudio.prototype, "play").mockResolvedValue();
  vi.spyOn(AtlasAudio.prototype, "unlock").mockResolvedValue({} as AudioContext);
  const voice = readVoice(await file().text());
  const control = createRef<AtlasHandle>();
  render(
    <LiveSidePanel
      game={null}
      atlas={{ owner: "practice", live: true, reset: 0, control, initialVoices: [voice] }}
    >
      {null}
    </LiveSidePanel>,
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enable Atlas" })));
  expect(play).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Mute Atlas" })).toBeEnabled();
});
it("rejects malformed audio anywhere in a pack before enabling it", async () => {
  const raw = JSON.parse(await file().text());
  const original = raw.clips.count10;
  raw.clips.count10 = original.slice(0, -4) + "!!!!";
  expect(() => readVoice(JSON.stringify(raw))).toThrow();
  raw.clips.count10 = original.slice(0, -2) + "==";
  expect(() => readVoice(JSON.stringify(raw))).toThrow();
});
it("keeps controls silent while importing a replacement and rejects ambiguous voices", async () => {
  const voice = readVoice(await file().text());
  const control = createRef<AtlasHandle>();
  render(
    <LiveSidePanel
      game={null}
      atlas={{ owner: "practice", live: true, reset: 0, control, initialVoices: [voice] }}
    >
      {null}
    </LiveSidePanel>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  const input = screen.getByLabelText("Import voice packs");
  let resolve!: (value: string) => void;
  const delayed = new Promise<string>((done) => {
    resolve = done;
  });
  fireEvent.change(input, { target: { files: [{ size: 1024, text: () => delayed }] } });
  expect(screen.getByRole("button", { name: "Enable Atlas" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Sound check" })).toBeDisabled();
  await act(async () => fireEvent.change(input, { target: { files: [file(), file()] } }));
  await act(async () => resolve(await file().text()));
  expect(screen.getByRole("alert")).toHaveTextContent("Cannot read");
  expect(screen.getByRole("button", { name: "Enable Atlas" })).toBeEnabled();
  expect(screen.getAllByRole("option")).toHaveLength(1);
});
it("keeps setup usable after a failed practice load and ignores a late result after Close", async () => {
  let resolve!: () => void;
  const pending = new Promise<void>((done) => {
    resolve = done;
  });
  const loadPractice = vi.fn(async () => {
    await pending;
    return () => <div>Late table</div>;
  });
  loadPractice.mockRejectedValueOnce(Error("Unavailable"));
  render(
    <LiveSidePanel
      game={null}
      atlas={{ owner: "A", live: true, reset: 0, control: createRef<AtlasHandle>(), loadPractice }}
    >
      {null}
    </LiveSidePanel>,
  );
  const tap = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  tap("Atlas");
  await act(async () => tap("Practice table"));
  expect(screen.getByRole("alert")).toHaveTextContent("Could not open practice");
  tap("Practice table");
  expect(screen.getByRole("status")).toHaveTextContent("Opening practice");
  tap("Close");
  await act(async () => resolve());
  expect(screen.queryByText("Late table")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Start 60 second timer" })).toBeEnabled();
});
it("keeps practice out of the way from microphone permission through saving", async () => {
  let grant!: (stream: MediaStream) => void;
  const permission = new Promise<MediaStream>((resolve) => {
    grant = resolve;
  });
  const track = Object.assign(new EventTarget(), {
    enabled: true,
    muted: false,
    readyState: "live",
    stop: vi.fn(),
  });
  const recorder = { state: "recording", start: vi.fn(), stop: vi.fn(), onstop: () => {} };
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: () => permission } });
  vi.stubGlobal("MediaRecorder", function () {
    return recorder;
  });
  const control = createRef<AtlasHandle>();
  const loadPractice = vi.fn();
  render(
    <LiveSidePanel game={null} atlas={{ owner: "A", live: true, reset: 0, control, loadPractice }}>
      {null}
    </LiveSidePanel>,
  );
  const practice = () => screen.queryByRole("button", { name: "Practice table" });
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  expect(practice()).toBeEnabled();
  fireEvent.click(screen.getByLabelText("Everyone has agreed to recording"));
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  expect(practice()).toBeNull();
  await act(async () =>
    grant({ getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream),
  );
  expect(recorder.start).toHaveBeenCalledOnce();
  expect(practice()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
  expect(practice()).toBeNull();
  act(() => recorder.onstop());
  expect(practice()).toBeEnabled();
  expect(loadPractice).not.toHaveBeenCalled();
});
it("does not allow recording to start during preview", () => {
  render(
    <LiveSidePanel
      game={day()}
      atlas={{ owner: "A", live: false, reset: 0, control: createRef<AtlasHandle>() }}
    >
      {null}
    </LiveSidePanel>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  expect(screen.getByLabelText("Everyone has agreed to recording")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Start recording" })).toBeDisabled();
});
it.each(["Cancel request", "Close"])("releases late mic permission after %s", async (action) => {
  let grant!: (stream: MediaStream) => void;
  const stop = vi.fn(),
    recorder = vi.fn();
  const mic = vi.fn(
    () =>
      new Promise<MediaStream>((resolve) => {
        grant = resolve;
      }),
  );
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: mic } });
  vi.stubGlobal("MediaRecorder", recorder);
  render(
    <LiveSidePanel
      game={day()}
      atlas={{ owner: "A", live: true, reset: 0, control: createRef<AtlasHandle>() }}
    >
      {null}
    </LiveSidePanel>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  fireEvent.click(screen.getByLabelText("Everyone has agreed to recording"));
  fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
  fireEvent.click(screen.getByRole("button", { name: action }));
  if (action === "Close") fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  await act(async () => grant({ getTracks: () => [{ stop }] } as unknown as MediaStream));
  expect(stop).toHaveBeenCalledOnce();
  expect(recorder).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Start recording" })).toBeDisabled();
});
it("keeps both neutral night prompts available without exposing eligibility; isolates voice by owner", async () => {
  const play = vi.spyOn(AtlasAudio.prototype, "play").mockResolvedValue();
  vi.spyOn(AtlasAudio.prototype, "unlock").mockResolvedValue({} as AudioContext);
  const ref = createRef<AtlasHandle>();
  const night = {
    ...day(),
    phase: "night-resolution" as const,
    nightCheckEligibility: { don: false, sheriff: false },
  };
  const view = (owner: string) => (
    <LiveSidePanel game={night} atlas={{ owner, live: true, reset: 0, control: ref }}>
      {null}
    </LiveSidePanel>
  );
  const ui = render(view("A"));
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Import voice packs"), { target: { files: [file()] } }),
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enable Atlas" })));
  for (const name of ["Call Don", "Call Sheriff"])
    fireEvent.click(screen.getByRole("button", { name }));
  expect(play.mock.calls.map((c) => c[1])).toEqual([["don"], ["sheriff"]]);
  ui.rerender(view("B"));
  expect(screen.queryByRole("button", { name: "Mute Atlas" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  expect(screen.getByRole("button", { name: "Enable Atlas" })).toBeDisabled();
});
it("falls back to manual play if audio fails and does not retry on the next action", async () => {
  const play = vi.spyOn(AtlasAudio.prototype, "play").mockRejectedValue(new Error("device lost"));
  vi.spyOn(AtlasAudio.prototype, "unlock").mockResolvedValue({} as AudioContext);
  const ref = createRef<AtlasHandle>();
  const g = day(),
    next = completeCurrentTurn(g);
  render(
    <LiveSidePanel game={g} atlas={{ owner: "A", live: true, reset: 0, control: ref }}>
      {null}
    </LiveSidePanel>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Import voice packs"), { target: { files: [file()] } }),
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enable Atlas" })));
  await act(async () => ref.current?.transition(g, next));
  expect(screen.getByRole("alert")).toHaveTextContent("Sound unavailable. Continue manually.");
  const settings = screen.getByRole("button", { name: "Atlas" });
  expect(settings).toHaveAccessibleDescription("Sound unavailable. Continue manually.");
  fireEvent.click(settings);
  expect(screen.getByRole("alert")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("button", { name: "Mute Atlas" })).toBeNull();
  act(() => ref.current?.transition(next, completeCurrentTurn(next)));
  expect(play).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Start 60 second timer" })).toBeEnabled();
});
it("only calls accepted live actions; mute, disabled categories, preview and stale timers remain manual", async () => {
  const play = vi.spyOn(AtlasAudio.prototype, "play").mockResolvedValue();
  const cancel = vi.spyOn(AtlasAudio.prototype, "cancel");
  vi.spyOn(AtlasAudio.prototype, "unlock").mockResolvedValue({} as AudioContext);
  const ref = createRef<AtlasHandle>();
  const g = day(),
    next = completeCurrentTurn(g);
  const view = (game = g, live = true, reset = 0) => (
    <LiveSidePanel game={game} atlas={{ owner: "test", live, reset, control: ref }}>
      <span>Music</span>
    </LiveSidePanel>
  );
  const ui = render(view());
  expect(play).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  await act(async () =>
    fireEvent.change(screen.getByLabelText("Import voice packs"), { target: { files: [file()] } }),
  );
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Enable Atlas" })));
  expect(play).not.toHaveBeenCalled();
  act(() => ref.current?.transition(g, next));
  ui.rerender(view(next));
  expect(play).toHaveBeenLastCalledWith(expect.any(Map), ["player2", "minute"]);
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Start 20 second timer" }));
  act(() => vi.advanceTimersByTime(10100));
  expect(play).toHaveBeenLastCalledWith(expect.any(Map), ["warning"]);
  fireEvent.click(screen.getByRole("button", { name: "Pause timer" }));
  fireEvent.click(screen.getByRole("button", { name: "Resume timer" }));
  act(() => vi.advanceTimersByTime(10100));
  expect(play.mock.calls.map((c) => c[1])).toEqual([
    ["player2", "minute"],
    ["warning"],
    ["expiry"],
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Start 20 second timer" }));
  act(() => ref.current?.transition(next, g));
  ui.rerender(view(g));
  play.mockClear();
  act(() => vi.advanceTimersByTime(21000));
  expect(play).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  fireEvent.click(screen.getByLabelText("Day and speakers"));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  act(() => ref.current?.transition(g, next));
  expect(play).not.toHaveBeenCalled();
  const n = cancel.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Mute Atlas" }));
  expect(cancel.mock.calls.length).toBeGreaterThan(n);
  act(() => ref.current?.transition(next, { ...g, phase: "finished", winner: "red" }));
  expect(play).not.toHaveBeenCalled();
  ui.rerender(view(g, false, 1));
  ui.rerender(view(next, true, 2));
  expect(play).not.toHaveBeenCalled();
  expect(screen.getByText("Music")).toBeInTheDocument();
});
async function startRoom(input: "live" | "muted" | "ended" | "disabled" | "missing") {
  const track = Object.assign(new EventTarget(), {
    enabled: input !== "disabled",
    muted: input === "muted",
    readyState: input === "ended" ? "ended" : "live",
    stop: vi.fn(),
  });
  const tracks = input === "missing" ? [] : [track];
  const stream = { getTracks: () => tracks, getAudioTracks: () => tracks };
  const recorder = {
    state: "recording",
    start: vi.fn(),
    stop: vi.fn(),
    ondataavailable: vi.fn<(event: { data: Blob }) => void>(),
    onstop: () => {},
  };
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: async () => stream } });
  vi.stubGlobal("MediaRecorder", function () {
    return recorder;
  });
  render(
    <LiveSidePanel
      game={day()}
      atlas={{ owner: "A", live: true, reset: 0, control: createRef<AtlasHandle>() }}
    >
      {null}
    </LiveSidePanel>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  fireEvent.click(screen.getByLabelText("Everyone has agreed to recording"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start recording" })));
  return { track, recorder };
}
it.each(["muted", "ended", "disabled", "missing"] as const)(
  "rejects an initially %s microphone before starting the recorder",
  async (input) => {
    const { track, recorder } = await startRoom(input);
    expect(recorder.start).not.toHaveBeenCalled();
    if (input !== "missing") expect(track.stop).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert")).toHaveTextContent("Microphone unavailable");
    expect(screen.getByRole("button", { name: "Start recording" })).toBeDisabled();
  },
);
it("keeps the export warning and partial audio after both backup and microphone fail", async () => {
  vi.stubGlobal("indexedDB", {
    open: () => {
      throw Error("storage unavailable");
    },
  });
  const { track, recorder } = await startRoom("live");
  expect(recorder.start).toHaveBeenCalledOnce();
  await act(async () => {
    recorder.ondataavailable({ data: new Blob(["frame"], { type: "audio/webm" }) });
  });
  const advice = "Download this recording before leaving.";
  expect(screen.getByRole("alert")).toHaveTextContent(advice);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await act(async () => {
    track.dispatchEvent(new Event("mute"));
    recorder.onstop();
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Recording interrupted");
  expect(screen.getByRole("alert")).toHaveTextContent(advice);
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  expect(screen.getByRole("button", { name: /Download .*Partial/ })).toBeEnabled();
  expect(screen.getByRole("alert")).toHaveTextContent(advice);
});
it("does not request a mic on mount or with no consent and handles denial", async () => {
  const mic = vi.fn().mockRejectedValue(new Error("denied"));
  vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia: mic } });
  vi.stubGlobal("MediaRecorder", class {});
  render(
    <LiveSidePanel
      game={day()}
      atlas={{ owner: "A", live: true, reset: 0, control: createRef<AtlasHandle>() }}
    >
      {null}
    </LiveSidePanel>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
  const start = screen.getByRole("button", { name: "Start recording" });
  expect(start).toBeDisabled();
  expect(mic).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Everyone has agreed to recording"));
  fireEvent.click(start);
  expect(await screen.findByText("Microphone unavailable. Continue manually.")).toBeVisible();
  expect(mic).toHaveBeenCalledTimes(1);
});
