export const shootingLayouts = ["original", "strip", "focus"] as const;
export type ShootingLayout = (typeof shootingLayouts)[number];
const storageKey = "mafia-dashboard.shooting-layout.v1";

export const shootingLayout = (value: string | null): ShootingLayout =>
  shootingLayouts.find((layout) => layout === value) ?? "original";

export const readShootingLayout = (): ShootingLayout => {
  try {
    return shootingLayout(window.localStorage.getItem(storageKey));
  } catch {
    return "original";
  }
};

export const writeShootingLayout = (layout: ShootingLayout): void => {
  try {
    window.localStorage.setItem(storageKey, layout);
  } catch {
    // The host can still choose a layout for the current session.
  }
};
