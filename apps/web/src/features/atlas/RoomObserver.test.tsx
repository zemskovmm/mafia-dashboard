import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RoomObserver } from "./RoomObserver.js";
import { I18nProvider } from "../../i18n/I18nProvider.js";

afterEach(() => {
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function setup(ipad = false, route = "/observer.html") {
  history.replaceState(null, "", route);
  const track = Object.assign(new EventTarget(), {
    stop: vi.fn(),
    kind: "video",
    enabled: true,
    muted: false,
    readyState: "live",
    getSettings: () => ({ width: 1920, height: 1080 }),
  });
  const camera = { getTracks: () => [track] };
  const get = vi.fn().mockResolvedValueOnce(camera).mockRejectedValue(Error());
  vi.stubGlobal("navigator", {
    platform: "MacIntel",
    languages: ["en"],
    maxTouchPoints: ipad ? 5 : 0,
    mediaDevices: { getUserMedia: get },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const component = render(<RoomObserver />);
  return { track, camera, get, ...component };
}
it("separates camera and microphone consent in Russian too", () => {
  const { get, rerender } = setup();
  rerender(
    <I18nProvider locale="ru">
      <RoomObserver />
    </I18nProvider>,
  );
  expect(screen.getByRole("button", { name: "Начать калибровку" })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: /камеры/ })).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: /микрофона/ })).not.toBeChecked();
  expect(get).not.toHaveBeenCalled();
});
const button = (name: string) => screen.getByRole("button", { name });
const tap = (name: string) => fireEvent.click(button(name));
const consent = () => screen.getByRole("checkbox", { name: /camera/i });
const speech = () => screen.getByRole("checkbox", { name: /microphone/i });
it("never requests on mount, settings alone or a peer packet; cancels a late grant in one tap", async () => {
  const { track, get } = setup();
  expect(button("Start calibration")).toBeDisabled();
  fireEvent.click(speech());
  window.dispatchEvent(new MessageEvent("message", { data: ["observe", 5, 1, "speech"] }));
  expect(get).not.toHaveBeenCalled();
  expect(button("Start calibration")).toBeDisabled();
  fireEvent.click(consent());
  expect(get).not.toHaveBeenCalled();
  tap("Start calibration");
  tap("Stop analysis");
  await act(async () => {});
  expect(track.stop).toHaveBeenCalledOnce();
  expect(get).toHaveBeenCalledOnce();
  expect(consent()).not.toBeChecked();
  expect(speech()).not.toBeChecked();
});
it("does not offer acquisition on an iPad reporting a desktop platform", () => {
  const { get } = setup(true);
  expect(screen.getByText(/Mac required/i)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Start calibration" })).toBeNull();
  expect(get).not.toHaveBeenCalled();
});
it("leaves a muted local preview and explicit stop after microphone denial; a new session forgets consent", async () => {
  const { get, track, video, rerender } = simulated();
  fireEvent.click(consent());
  fireEvent.click(speech());
  await act(async () => {
    tap("Start calibration");
  });
  expect(get).toHaveBeenCalledTimes(2);
  expect(video.muted).toBe(true);
  expect(video.playsInline).toBe(true);
  expect(screen.getByText(/mic analysis: unavailable/i)).toBeInTheDocument();
  expect(button("Stop analysis")).toBeEnabled();
  rerender(<RoomObserver sessionKey="next" />);
  expect(video.srcObject).toBeNull();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(consent()).not.toBeChecked();
  expect(speech()).not.toBeChecked();
});

function simulated() {
  let callback: VideoFrameRequestCallback = () => {};
  let at = 0,
    pose = "neutral",
    crop = 0;
  function advance(count: number) {
    act(() => {
      for (let i = 0; i < count; i++) {
        vi.advanceTimersByTime(100);
        at += 100;
        callback(at, {
          mediaTime: at / 1000,
          expectedDisplayTime: at,
        } as VideoFrameCallbackMetadata);
      }
    });
  }
  const context = {
    clearRect: vi.fn(),
    drawImage: vi.fn((_: unknown, x: number, y: number) => {
      crop = Math.round(x / 192 + (y / 108) * 10);
    }),
    getImageData: () => ({
      data: Uint8ClampedArray.from({ length: 384 * 4 }, (_, i) => {
        const variant = crop === 0 || pose === "neutral" ? 1 : pose === "fist" ? 2 : 4;
        return Math.floor(i / 4) & variant ? 70 : 180;
      }),
    }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  const { container, ...rest } = setup();
  const video = container.querySelector("video")!;
  Object.defineProperties(video, {
    videoWidth: { value: 1920 },
    videoHeight: { value: 1080 },
    readyState: { value: 4 },
  });
  video.requestVideoFrameCallback = vi.fn((cb) => {
    callback = cb;
    return 1;
  });
  video.cancelVideoFrameCallback = vi.fn();
  return {
    ...rest,
    video,
    advance,
    setPose: (p: string) => {
      pose = p;
    },
  };
}
it("maps nine seats, validates separate fist and palm trials and reports a short-lived local test only", async () => {
  vi.useFakeTimers();
  const { get, video, advance, setPose, track } = simulated();
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  const save = vi.spyOn(window.localStorage, "setItem");
  fireEvent.change(screen.getByLabelText("Virtual or empty seat"), { target: { value: "6" } });
  fireEvent.click(consent());
  await act(async () => {
    tap("Start calibration");
  });
  expect(get).toHaveBeenCalledOnce();
  expect(get).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
  advance(1);
  const overlay = button("Mark a corner");
  vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 960, 540));
  for (let i = 0; i < 19; i++) {
    const x = (i % 10) * 96,
      y = Math.floor(i / 10) * 54;
    fireEvent.click(overlay, { clientX: x, clientY: y });
    fireEvent.click(overlay, { clientX: x + 60, clientY: y + 30 });
  }
  tap("Confirm zones");
  for (let seat = 0; seat < 9; seat++)
    for (const pose of ["neutral", "fist", "palm", "neutral", "palm", "fist"]) {
      setPose(pose);
      tap("Sample pose");
      advance(5);
    }
  expect(video).not.toBeVisible();
  expect(screen.queryByRole("button", { name: /test speech/i })).toBeNull();
  setPose("neutral");
  tap("Test ballot · 5 s");
  advance(2);
  setPose("fist");
  advance(48);
  expect(screen.getByText(/Possible placements: 1, 2, 3, 4, 5, 7, 8, 9, 10/)).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  advance(100);
  expect(screen.queryByText(/Possible placements/)).toBeNull();
  tap("Stop analysis");
  expect(track.stop).toHaveBeenCalledOnce();
  expect(video.srcObject).toBeNull();
  expect(video.cancelVideoFrameCallback).toHaveBeenCalled();
});

it("ends analysis before playback and blocks a fresh start through the echo tail", async () => {
  vi.useFakeTimers();
  const { rerender, track, get } = simulated();
  fireEvent.click(consent());
  await act(async () => {
    tap("Start calibration");
  });
  rerender(<RoomObserver playing />);
  expect(track.stop).toHaveBeenCalledOnce();
  expect(consent()).not.toBeChecked();
  rerender(<RoomObserver />);
  fireEvent.click(consent());
  act(() => vi.advanceTimersByTime(499));
  expect(button("Start calibration")).toBeDisabled();
  act(() => vi.advanceTimersByTime(1));
  expect(button("Start calibration")).toBeEnabled();
  expect(get).toHaveBeenCalledOnce();
});
it("abstains and releases on missing video without any automatic restart", async () => {
  vi.useFakeTimers();
  const { advance, get, track, video } = simulated();
  fireEvent.click(consent());
  await act(async () => {
    tap("Start calibration");
  });
  advance(3);
  act(() => vi.advanceTimersByTime(1500));
  expect(video.srcObject).toBeNull();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert")).toHaveTextContent("Analysis stopped");
  advance(2);
  expect(get).toHaveBeenCalledOnce();
  expect(consent()).not.toBeChecked();
});

it("cannot schedule a frame if preview playback settles after unmount", async () => {
  const { video, unmount, track } = simulated();
  let finish: () => void = () => {};
  vi.mocked(video.play).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(consent());
  await act(async () => {
    tap("Start calibration");
  });
  expect(video.play).toHaveBeenCalledOnce();
  unmount();
  await act(async () => finish());
  expect(video.requestVideoFrameCallback).not.toHaveBeenCalled();
  expect(track.stop).toHaveBeenCalledOnce();
  expect(video.srcObject).toBeNull();
});
it.each(["/", "/?atlas=room", "/observer.html?pair=true"])(
  "does not expose media controls at %s",
  (route) => {
    const { get, container } = setup(false, route);
    expect(container).toBeEmptyDOMElement();
    expect(get).not.toHaveBeenCalled();
  },
);

it("ends a grant if navigation leaves the local rehearsal without unloading", async () => {
  const { track } = simulated();
  fireEvent.click(consent());
  await act(async () => {
    tap("Start calibration");
  });
  act(() => {
    history.replaceState(null, "", "/?atlas=room");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(track.stop).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Start calibration" })).toBeNull();
});
