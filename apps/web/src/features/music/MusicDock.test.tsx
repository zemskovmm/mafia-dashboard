import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n/I18nProvider.js";
import { MusicDock, type MusicSize } from "./MusicDock.js";
import type { MusicSource } from "./music-preferences.js";

const callbacks = () => ({
  isPlaying: false,
  canFadeIn: false,
  onFadeIn: vi.fn(),
  onQuickFadeOut: vi.fn(),
  onSlowFadeOut: vi.fn(),
});

const SwipeHarness = ({ source = "youtube" }: { source?: MusicSource }) => {
  const [size, setSize] = useState<MusicSize>("player");
  return (
    <MusicDock
      {...callbacks()}
      source={source}
      showYouTube={source === "youtube"}
      size={size}
      onSizeChange={setSize}
    >
      <button type="button">Player</button>
      {size === "playlist" && <button type="button">Queue</button>}
    </MusicDock>
  );
};

const swipe = (handle: HTMLElement, dy: number) => {
  fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 100 }] });
  fireEvent.touchEnd(handle, { changedTouches: [{ clientX: 12, clientY: 100 + dy }] });
  fireEvent.click(handle, { detail: 1 });
};

describe("MusicDock", () => {
  it.each(["youtube", "local", "ipad"] as const)(
    "steps through all three %s sizes once per vertical swipe without unmounting",
    (source) => {
      render(<SwipeHarness source={source} />);
      const dock = screen.getByRole("region", { name: "Table music dock" });
      const player = screen.getByRole("button", { name: "Player" });
      const handle = screen.getByTitle("Show playlist");
      expect(dock).toHaveAttribute("data-music-size", "player");
      swipe(handle, -60);
      expect(screen.getByRole("button", { name: "Queue" })).toBeVisible();
      expect(handle).toHaveAttribute("aria-expanded", "true");
      swipe(handle, -60);
      expect(dock).toHaveAttribute("data-music-size", "playlist");
      swipe(handle, 60);
      expect(dock).toHaveAttribute("data-music-size", "player");
      swipe(handle, 60);
      expect(dock).toHaveAttribute("data-music-size", "hidden");
      expect(screen.getAllByRole("button")).toEqual([handle]);
      expect(handle).toHaveAccessibleName("Show music player");
      expect(player).toBeInTheDocument();
      expect(player.closest("[inert]")).toHaveAttribute("aria-hidden", "true");
      swipe(handle, -60);
      expect(dock).toHaveAttribute("data-music-size", "player");
      expect(screen.getByRole("button", { name: "Player" })).toBe(player);
    },
  );

  it("supports taps and native Enter/Space, including after a cancelled swipe", async () => {
    const user = userEvent.setup();
    render(<SwipeHarness />);
    const handle = screen.getByTitle("Show playlist");
    await user.click(handle);
    expect(handle).toHaveAttribute("title", "Close playlist");
    await user.keyboard(" ");
    expect(handle).toHaveAttribute("aria-expanded", "false");
    const hide = screen.getByRole("button", { name: "Hide music" });
    expect(hide).toHaveAttribute("title", "Hide music and pause YouTube");
    await user.click(hide);
    expect(screen.queryByRole("region", { name: "Live music controls" })).toBeNull();
    handle.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("region", { name: "Live music controls" })).toBeVisible();
    fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchCancel(handle);
    fireEvent.touchEnd(handle, { changedTouches: [{ clientX: 12, clientY: 40 }] });
    expect(handle).toHaveAttribute("aria-expanded", "false");
    await user.keyboard("{Enter}");
    expect(handle).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Hide music" }));
    await user.click(screen.getByRole("button", { name: "Show music player" }));
    expect(handle).toHaveAttribute("aria-expanded", "false");
  });

  it("ignores a second touch and its trailing click", () => {
    render(<SwipeHarness />);
    const handle = screen.getByTitle("Show playlist");
    const first = { clientX: 10, clientY: 100 };
    fireEvent.touchStart(handle, { touches: [first] });
    fireEvent.touchStart(handle, { touches: [first, { clientX: 12, clientY: 105 }] });
    fireEvent.touchEnd(handle, { changedTouches: [{ clientX: 12, clientY: 40 }] });
    fireEvent.click(handle, { detail: 1 });
    expect(handle).toHaveAttribute("aria-expanded", "false");
  });

  it("accepts a fresh mouse click if a swipe emitted no compatibility click", async () => {
    const user = userEvent.setup();
    render(<SwipeHarness />);
    const handle = screen.getByTitle("Show playlist");
    fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchEnd(handle, { changedTouches: [{ clientX: 12, clientY: 40 }] });
    expect(handle).toHaveAttribute("aria-expanded", "true");
    await user.click(handle);
    expect(handle).toHaveAttribute("aria-expanded", "false");
  });

  it("ignores the compatibility click after a wrong-axis swipe reaches the threshold", () => {
    render(<SwipeHarness />);
    const handle = screen.getByRole("button", { name: "Music player panel handle" });

    fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 20 }] });
    fireEvent.touchEnd(handle, { changedTouches: [{ clientX: 54, clientY: 20 }] });
    fireEvent.click(handle, { detail: 1 });
    expect(handle).toHaveAttribute("aria-expanded", "false");

    fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 20 }] });
    fireEvent.touchEnd(handle, { changedTouches: [{ clientX: 14, clientY: 24 }] });
    fireEvent.click(handle, { detail: 1 });
    expect(handle).toHaveAttribute("aria-expanded", "true");
  });

  it("uses Russian labels for the dock and its panel handle", () => {
    render(
      <I18nProvider locale="ru">
        <SwipeHarness />
      </I18nProvider>,
    );

    expect(screen.getByRole("region", { name: "Музыкальная панель стола" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Свернуть музыку" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Переключатель панели музыкального проигрывателя" }),
    ).toBeInTheDocument();
  });
});
