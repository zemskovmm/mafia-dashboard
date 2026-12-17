import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalMusicPlayer } from "./LocalMusicPlayer.js";
import { MusicDock, type MusicSize } from "./MusicDock.js";
import {
  appendLocalTracks,
  readLocalPlaylist,
  removeLocalTrack,
  type LocalTrack,
} from "./local-music-library.js";

vi.mock("./local-music-library.js", () => ({
  readLocalPlaylist: vi.fn(),
  appendLocalTracks: vi.fn(),
  removeLocalTrack: vi.fn(),
}));

const file = (name: string) => new File(["not actual audio"], name, { type: "audio/mpeg" });
const first = { id: 1, file: file("Opening.mp3") };
const second = { id: 2, file: file("Intermission.mp3") };
const third = { id: 3, file: file("Finale.mp3") };
const cloneTrack = ({ id, file: value }: LocalTrack): LocalTrack => ({
  id,
  file: new File([value], value.name, { type: value.type }),
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
};

const FileDock = ({
  libraryKey,
  source = "local",
}: {
  libraryKey: string;
  source?: "local" | "ipad";
}) => {
  const [size, setSize] = useState<MusicSize>("player");
  return (
    <MusicDock
      source={source}
      size={size}
      onSizeChange={setSize}
      showYouTube={false}
      isPlaying={false}
      canFadeIn={false}
      onFadeIn={vi.fn()}
      onQuickFadeOut={vi.fn()}
      onSlowFadeOut={vi.fn()}
    >
      <LocalMusicPlayer libraryKey={libraryKey} deck={source} expanded={size === "playlist"} />
    </MusicDock>
  );
};

const deck = () => screen.getByRole("region", { name: "Local music" });
const slider = () => within(deck()).getByRole("slider", { name: "Local music position" });
const button = (name: string) => screen.getByRole("button", { name });
const media = () => deck().querySelector("audio")!;
const open = () => fireEvent.click(button("Local music playlist"));
const picker = () => deck().querySelector<HTMLInputElement>('input[type="file"]')!;
const selectedTrack = () => deck().querySelector(".local-music-current");

// jsdom does not decode, advance, or play media; drive the actual element and
// events while its native playback state and the device-local store are mocked.
let elapsed = 0;
let duration = Number.NaN;
let hasSeekableRange = false;
let paused = true;
let ended = false;
const load = vi.fn(() => {
  elapsed = 0;
  duration = Number.NaN;
  hasSeekableRange = false;
  paused = true;
  ended = false;
});
const play = vi.fn(async () => {
  if (ended) elapsed = 0;
  paused = false;
  ended = false;
});
const pause = vi.fn(() => {
  paused = true;
});
let objectUrlCount = 0;
const createUrl = vi.fn<(file: Blob) => string>(() => `blob:local-test-${++objectUrlCount}`);
const revokeUrl = vi.fn();

const metadata = (seconds: number, seekable = true) => {
  duration = seconds;
  hasSeekableRange = seekable;
  fireEvent.loadedMetadata(media());
};
const finish = async () => {
  elapsed = duration;
  ended = true;
  paused = true;
  await act(async () => {
    fireEvent.ended(media());
  });
};
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};

beforeEach(() => {
  vi.resetAllMocks();
  objectUrlCount = 0;
  load();
  load.mockClear();
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(load);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused);
  vi.spyOn(HTMLMediaElement.prototype, "ended", "get").mockImplementation(() => ended);
  vi.spyOn(HTMLMediaElement.prototype, "duration", "get").mockImplementation(() => duration);
  vi.spyOn(HTMLMediaElement.prototype, "seekable", "get").mockImplementation(() => ({
    length: hasSeekableRange ? 1 : 0,
    start: () => 0,
    end: () => duration,
  }));
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "get").mockImplementation(() => elapsed);
  vi.spyOn(HTMLMediaElement.prototype, "currentTime", "set").mockImplementation((seconds) => {
    elapsed = seconds;
  });
  vi.stubGlobal(
    "URL",
    Object.assign(class extends URL {}, {
      createObjectURL: createUrl,
      revokeObjectURL: revokeUrl,
    }),
  );
  vi.mocked(readLocalPlaylist).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("LocalMusicPlayer", () => {
  it.each(["local", "ipad"] as const)(
    "plays, pauses and navigates %s from the compact transport and keeps playing while hidden",
    async (source) => {
      vi.mocked(readLocalPlaylist).mockResolvedValue([first, second]);
      const { container } = render(<FileDock source={source} libraryKey="host:club" />);
      await screen.findByText(first.file.name);
      const audio = container.querySelector("audio");
      expect(button("Previous track")).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Add music" })).toBeNull();
      await click("Play track");
      elapsed = 11;
      await click("Hide music");
      expect(screen.queryByRole("slider")).toBeNull();
      expect(paused).toBe(false);
      await click("Show music player");
      expect(container.querySelector("audio")).toBe(audio);
      expect(pause).not.toHaveBeenCalled();
      expect(play).toHaveBeenCalledOnce();
      await click("Pause track");
      expect(paused).toBe(true);
      await click("Play track");
      expect(elapsed).toBe(11);
      await click("Next track");
      expect(screen.getByText(second.file.name)).toBeVisible();
      expect(button("Next track")).toBeDisabled();
      expect(paused).toBe(false);
      await click("Previous track");
      expect(screen.getByText(first.file.name)).toBeVisible();
      expect(paused).toBe(false);
    },
  );

  it("adds multiple files after the rows and recalls the committed order without playing", async () => {
    const user = userEvent.setup();
    const libraryKey = "host:club";
    vi.mocked(appendLocalTracks).mockResolvedValue([first, second]);
    const view = render(<FileDock libraryKey={libraryKey} />);
    expect(slider()).toBeDisabled();
    open();
    expect(await screen.findByText("No local tracks yet.")).toBeInTheDocument();
    const showFilePicker = vi.spyOn(picker(), "click");
    await user.click(button("Add music"));
    expect(showFilePicker).toHaveBeenCalledOnce();
    expect(picker()).toHaveAttribute("multiple");
    fireEvent.change(picker(), { target: { files: [] } });
    expect(appendLocalTracks).not.toHaveBeenCalled();

    await user.upload(picker(), [first.file, second.file]);
    const rows = await screen.findAllByRole("listitem");
    expect(rows.map((row) => row.firstElementChild?.textContent)).toEqual([
      first.file.name,
      second.file.name,
    ]);
    expect(rows[1]!.compareDocumentPosition(button("Add music"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(appendLocalTracks).toHaveBeenCalledWith(libraryKey, [first.file, second.file]);
    expect(createUrl).toHaveBeenCalledExactlyOnceWith(first.file);
    expect(play).not.toHaveBeenCalled();

    view.unmount();
    vi.mocked(readLocalPlaylist).mockResolvedValue([cloneTrack(first), cloneTrack(second)]);
    render(<FileDock libraryKey={libraryKey} />);
    open();
    expect(await screen.findAllByRole("listitem")).toHaveLength(2);
    expect(readLocalPlaylist).toHaveBeenLastCalledWith(libraryKey);
    expect(play).not.toHaveBeenCalled();
  });

  it("preserves the playing occurrence across fresh committed snapshots and only advances on end", async () => {
    const libraryKey = "host:club";
    vi.mocked(readLocalPlaylist).mockResolvedValue([first, second]);
    vi.mocked(appendLocalTracks).mockResolvedValue([first, second, third].map(cloneTrack));
    vi.mocked(removeLocalTrack).mockResolvedValueOnce([first, third].map(cloneTrack));
    render(<FileDock libraryKey={libraryKey} />);
    open();
    await screen.findAllByText(first.file.name);
    await click("Play now: Opening.mp3");
    metadata(30);
    elapsed = 11;
    fireEvent.timeUpdate(media());
    const source = media().src;
    load.mockClear();
    pause.mockClear();

    fireEvent.change(picker(), { target: { files: [third.file] } });
    expect(await screen.findByText(third.file.name)).toBeInTheDocument();
    await click("Remove Intermission.mp3");
    expect(removeLocalTrack).toHaveBeenCalledExactlyOnceWith(libraryKey, second.id);
    expect(screen.queryByText(second.file.name)).not.toBeInTheDocument();
    fireEvent.click(button("Local music playlist"));
    expect(media().src).toBe(source);
    expect(slider()).toHaveValue("11");
    expect(load).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
    expect(play).toHaveBeenCalledOnce();

    const outgoingSeek = slider();
    fireEvent.input(outgoingSeek, { target: { value: "7" } });
    await finish();
    expect(selectedTrack()).toHaveTextContent(third.file.name);
    expect(createUrl.mock.lastCall?.[0]).toBeInstanceOf(File);
    expect(media().src).not.toBe(source);
    expect(revokeUrl).toHaveBeenCalledWith(source);
    expect(play).toHaveBeenCalledTimes(2);
    expect(slider()).toBeDisabled();
    metadata(20);
    fireEvent.change(outgoingSeek, { target: { value: "7" } });
    expect(elapsed).toBe(0);
    await finish();
    expect(slider()).toHaveValue("20");
    expect(button("Fade in local music")).toBeEnabled();
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("prepares another track paused, seeks without playing, then fades and resumes through Web Audio", async () => {
    vi.useFakeTimers();
    const epoch = Date.now();
    vi.mocked(readLocalPlaylist).mockResolvedValue([first, second]);
    const param = {
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    };
    const gain = { gain: param, connect: vi.fn(), disconnect: vi.fn() };
    const source = { connect: vi.fn(), disconnect: vi.fn() };
    const resume = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);
    const createMediaElementSource = vi.fn(() => source);
    vi.stubGlobal(
      "AudioContext",
      class {
        state = "suspended";
        destination = {};
        createGain = () => gain;
        createMediaElementSource = createMediaElementSource;
        resume = () => {
          this.state = "running";
          return resume();
        };
        close = close;
        get currentTime() {
          return (Date.now() - epoch) / 1_000;
        }
      },
    );
    const nativeVolume = vi.spyOn(HTMLMediaElement.prototype, "volume", "set");
    nativeVolume.mockImplementation(() => {
      throw new Error("Native volume is not writable");
    });
    const view = render(<FileDock libraryKey="host:club" />);
    await click("Local music playlist");
    expect(createMediaElementSource).not.toHaveBeenCalled();
    await click("Select Intermission.mp3");
    expect(selectedTrack()).toHaveTextContent(second.file.name);
    expect(slider()).toBeDisabled();
    metadata(75, false);
    expect(slider()).toBeDisabled(); // Knowing the duration alone is not permission to seek.
    hasSeekableRange = true;
    fireEvent.canPlay(media());
    expect(slider()).toBeEnabled();
    fireEvent.input(slider(), { target: { value: "27" } });
    expect(elapsed).toBe(0);
    fireEvent.change(slider());
    expect(elapsed).toBe(27);
    expect(slider()).toHaveAttribute("aria-valuetext", "0:27 of 1:15");
    expect(play).not.toHaveBeenCalled();

    await click("Fade in local music");
    expect(createMediaElementSource).toHaveBeenCalledExactlyOnceWith(media());
    expect(resume).toHaveBeenCalledOnce();
    expect(param.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));
    expect(param.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, expect.any(Number));
    expect(nativeVolume).not.toHaveBeenCalled();
    expect(paused).toBe(false);

    act(() => vi.advanceTimersByTime(1_000));
    const fadedAt = (Date.now() - epoch) / 1_000;
    await click("Quick fade out local music");
    expect(param.setValueAtTime).toHaveBeenCalledWith(0.5, fadedAt);
    expect(param.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, fadedAt + 0.5);
    act(() => vi.advanceTimersByTime(475));
    expect(paused).toBe(false);
    act(() => vi.advanceTimersByTime(25));
    expect(paused).toBe(true);
    expect(elapsed).toBe(27);
    expect(button("Fade in local music")).toBeEnabled();

    await click("Fade in local music");
    expect(elapsed).toBe(27);
    expect(createMediaElementSource).toHaveBeenCalledOnce();
    await click("Slow fade out local music");
    const activeUrl = media().src;
    view.unmount();
    expect(close).toHaveBeenCalledOnce();
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(gain.disconnect).toHaveBeenCalledOnce();
    expect(revokeUrl).toHaveBeenCalledWith(activeUrl);
    expect(paused).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("continues an in-progress fade out into the natural successor without restoring full volume", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    vi.mocked(readLocalPlaylist).mockResolvedValue([first, second]);
    render(<FileDock libraryKey="host:club" />);
    await click("Local music playlist");
    await click("Play now: Opening.mp3");
    metadata(5);
    await click("Slow fade out local music");
    act(() => vi.advanceTimersByTime(1_500));
    expect(media().volume).toBeCloseTo(0.5);

    await finish();
    expect(selectedTrack()).toHaveTextContent(second.file.name);
    expect(media().volume).toBeCloseTo(0.5);
    expect(paused).toBe(false);
    act(() => vi.advanceTimersByTime(1_500));
    expect(paused).toBe(true);
    expect(button("Fade in local music")).toBeEnabled();
    expect(play).toHaveBeenCalledTimes(2);
  });

  it("keeps active playback when a storage operation fails and does not auto-play after removing it", async () => {
    vi.mocked(readLocalPlaylist)
      .mockRejectedValueOnce(new Error("Database unavailable"))
      .mockResolvedValueOnce([first, second]);
    vi.mocked(appendLocalTracks).mockRejectedValueOnce(new Error("Storage quota exceeded"));
    vi.mocked(removeLocalTrack)
      .mockRejectedValueOnce(new Error("Transaction failed"))
      .mockResolvedValueOnce([cloneTrack(second)]);
    render(<FileDock libraryKey="host:club" />);
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not read the local playlist.",
    );
    expect(screen.queryByText("No local tracks yet.")).not.toBeInTheDocument();
    await click("Retry reading playlist");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await click("Play now: Opening.mp3");
    const url = media().src;
    fireEvent.change(picker(), { target: { files: [third.file] } });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save the selected files on this device.",
    );
    expect(screen.queryByText(third.file.name)).not.toBeInTheDocument();
    await click("Remove Opening.mp3");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not remove the track from the local playlist.",
    );
    expect(paused).toBe(false);
    expect(media().src).toBe(url);

    await click("Remove Opening.mp3");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(first.file.name)).not.toBeInTheDocument();
    expect(selectedTrack()).toHaveTextContent(second.file.name);
    expect(play).toHaveBeenCalledOnce();
    expect(paused).toBe(true);
  });

  it("ignores a superseded play rejection and lets the current failure be retried", async () => {
    const oldPlay = deferred<void>();
    vi.mocked(readLocalPlaylist).mockResolvedValue([first, second]);
    play.mockImplementationOnce(() => {
      paused = false;
      return oldPlay.promise;
    });
    render(<FileDock libraryKey="host:club" />);
    open();
    await screen.findAllByText(first.file.name);
    await click("Play now: Opening.mp3");
    await click("Play now: Intermission.mp3");
    await act(async () => oldPlay.reject(new Error("Superseded")));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(selectedTrack()).toHaveTextContent(second.file.name);
    expect(paused).toBe(false);

    play.mockRejectedValueOnce(new Error("Playback blocked"));
    await click("Play now: Intermission.mp3");
    expect(screen.getByRole("alert")).toHaveTextContent("Could not play Intermission.mp3.");
    expect(paused).toBe(true);
    await click("Play now: Intermission.mp3");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(button("Quick fade out local music")).toBeEnabled();
    expect(paused).toBe(false);
  });

  it("does not apply a late recalled playlist after the parent changes library identity", async () => {
    const oldPlaylist = deferred<readonly LocalTrack[]>();
    vi.mocked(readLocalPlaylist)
      .mockReturnValueOnce(oldPlaylist.promise)
      .mockResolvedValueOnce([third]);
    const view = render(<FileDock key="old" libraryKey="old" />);
    view.rerender(<FileDock key="new" libraryKey="new" />);
    expect(await screen.findByText(third.file.name)).toBeInTheDocument();
    await act(async () => oldPlaylist.resolve([first, second]));
    expect(selectedTrack()).toHaveTextContent(third.file.name);
    expect(createUrl).toHaveBeenCalledExactlyOnceWith(third.file);
    expect(play).not.toHaveBeenCalled();
  });
});
