import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { GraphicsProvider } from "./GraphicsProvider.js";
import { defaultGraphics, GRAPHICS_KEY, readGraphics, writeGraphics } from "./graphics-settings.js";
import { LIGHTING_RENDERER_STORAGE_KEY } from "./lighting-preferences.js";
import { VgpuPlayerLightingCanvas, VgpuTableLightingCanvas } from "./vgpu/VgpuLightingCanvas.js";
import { MafiaNightLight } from "../night/MafiaNightLight.js";
import { LiquidCardGlass } from "../theme/LiquidCardGlass.js";
import { ActivationGlassSweep } from "../theme/ActivationGlassSweep.js";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("device graphics", () => {
  it("preserves old opt-outs and rejects malformed values without resetting valid individual choices", () => {
    localStorage.setItem(LIGHTING_RENDERER_STORAGE_KEY, "legacy");
    localStorage.setItem(GRAPHICS_KEY, "not JSON");
    expect(readGraphics().quality).toBe("saver");
    localStorage.setItem(
      GRAPHICS_KEY,
      JSON.stringify({ quality: "invalid", flames: "no", tableLight: false }),
    );
    expect(readGraphics()).toEqual({ ...defaultGraphics, quality: "saver", tableLight: false });
    writeGraphics({ ...defaultGraphics, quality: "maximum", clubFire: false });
    expect(readGraphics()).toEqual({ ...defaultGraphics, quality: "maximum", clubFire: false });
    expect(localStorage.getItem(LIGHTING_RENDERER_STORAGE_KEY)).toBe("legacy");
  });

  it("handles unavailable storage", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readGraphics()).toEqual(defaultGraphics);
    expect(() => writeGraphics(defaultGraphics)).not.toThrow();
  });

  it("can disable local fallback optics without disabling the card or other effects", () => {
    writeGraphics({ ...defaultGraphics, localGlass: false });
    const { container } = render(
      <GraphicsProvider>
        <LiquidCardGlass />
      </GraphicsProvider>,
    );
    expect(container.querySelector(".liquid-card-glass--static")).not.toBeNull();
    expect(container.querySelector(".liquid-card-glass__defs")).toBeNull();
    expect(container.querySelector(".liquid-card-glass__rim")).not.toBeNull();
    expect(container.querySelector(".liquid-card-glass__caustics")).not.toBeNull();
  });

  it.each(["tableLight", "playerLight", "flames", "shimmer"] as const)(
    "omits only the disabled %s layer",
    (key) => {
      writeGraphics({ ...defaultGraphics, [key]: false });
      const { container } = render(
        <GraphicsProvider>
          <VgpuTableLightingCanvas />
          <VgpuPlayerLightingCanvas kind="speaker" />
          <MafiaNightLight />
          <ActivationGlassSweep />
        </GraphicsProvider>,
      );
      expect(Boolean(container.querySelector(".vgpu-table-lighting"))).toBe(key !== "tableLight");
      expect(Boolean(container.querySelector(".vgpu-player-lighting"))).toBe(key !== "playerLight");
      expect(Boolean(container.querySelector(".mafia-flame-loop"))).toBe(key !== "flames");
      expect(Boolean(container.querySelector(".activation-glass-sweep"))).toBe(key !== "shimmer");
      expect(container.querySelector(".mafia-night-light")).not.toBeNull();
    },
  );
});
