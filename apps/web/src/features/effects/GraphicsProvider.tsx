import { createContext, useContext, useState, type ReactNode } from "react";
import { useFancyFeatures } from "./FancyFeaturesContext.js";
import {
  defaultGraphics,
  readGraphics,
  writeGraphics,
  type GraphicsSettings,
} from "./graphics-settings.js";

const GraphicsContext = createContext<{
  settings: GraphicsSettings;
  change: (next: GraphicsSettings) => void;
} | null>(null);

export const useGraphics = () =>
  useContext(GraphicsContext) ?? { settings: defaultGraphics, change: () => undefined };

export const useVisualEffect = (effect: Exclude<keyof GraphicsSettings, "quality">) => {
  const { settings } = useGraphics();
  return useFancyFeatures() && settings[effect];
};

function GraphicsOwner({ children }: { readonly children: ReactNode }) {
  const [settings, setSettings] = useState(readGraphics);
  const change = (next: GraphicsSettings) => {
    setSettings(next);
    writeGraphics(next);
  };
  return (
    <GraphicsContext.Provider value={{ settings, change }}>{children}</GraphicsContext.Provider>
  );
}

// Standalone workspaces and the club picker must share a single live preference owner.
export const GraphicsProvider = ({ children }: { readonly children: ReactNode }) =>
  useContext(GraphicsContext) === null ? <GraphicsOwner>{children}</GraphicsOwner> : children;
