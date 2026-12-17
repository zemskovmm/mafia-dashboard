import { readLightingRenderer, type LightingRenderer } from "./lighting-preferences.js";

export const GRAPHICS_KEY = "mafia-dashboard.graphics.v1";
export const qualities = ["maximum", "balanced", "saver"] as const;
export type Quality = (typeof qualities)[number];
export const effects = [
  "tableLight",
  "playerLight",
  "flames",
  "ignition",
  "clubFire",
  "entryBurn",
  "localGlass",
  "reveals",
  "shimmer",
  "book",
  "fireworks",
] as const;
export type GraphicsSettings = Readonly<
  { quality: Quality } & Record<(typeof effects)[number], boolean>
>;

export const defaultGraphics: GraphicsSettings = {
  quality: "balanced",
  tableLight: true,
  playerLight: true,
  flames: true,
  ignition: true,
  clubFire: true,
  entryBurn: true,
  localGlass: true,
  reveals: true,
  shimmer: true,
  book: true,
  fireworks: true,
};

export const rendererFor = (settings: GraphicsSettings): LightingRenderer =>
  settings.quality !== "saver" && (settings.tableLight || settings.playerLight) ? "vgpu" : "legacy";

export function readGraphics(): GraphicsSettings {
  let fallback = defaultGraphics;
  try {
    const storage = window.localStorage;
    if (readLightingRenderer(storage) === "legacy") fallback = { ...fallback, quality: "saver" };
    const saved: unknown = JSON.parse(storage.getItem(GRAPHICS_KEY) ?? "null");
    if (!saved || typeof saved !== "object") return fallback;
    const record = saved as Record<string, unknown>;
    const quality = qualities.find((value) => value === record.quality) ?? fallback.quality;
    const settings = { ...fallback, quality };
    for (const key of effects) {
      const value = record[key];
      if (typeof value === "boolean") settings[key] = value;
    }
    return settings;
  } catch {
    return fallback;
  }
}

export function writeGraphics(settings: GraphicsSettings) {
  try {
    window.localStorage.setItem(GRAPHICS_KEY, JSON.stringify(settings));
  } catch {
    // Continue using this session's selection if the browser blocks storage.
  }
}
