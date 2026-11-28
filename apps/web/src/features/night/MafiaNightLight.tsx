import type { CSSProperties } from "react";
import { useFancyFeatures } from "../effects/FancyFeaturesContext.js";
import { useLightingRenderer } from "../effects/LightingRendererContext.js";
import { VgpuPlayerLightingCanvas } from "../effects/vgpu/VgpuLightingCanvas.js";
import "./mafia-night-light.css";

/** Both layers belong to the revealed face; only the rim follows the pulse setting. */
export function MafiaNightLight() {
  const fancy = useFancyFeatures();
  const { playerPulse } = useLightingRenderer();
  if (!fancy) return null;
  return (
    <span
      className="mafia-night-light"
      aria-hidden="true"
      data-pulse={playerPulse.enabled && playerPulse.strength > 0}
      style={
        {
          "--mafia-pulse-period": `${3 / playerPulse.speed}s`,
          "--mafia-pulse-low": 1 - Math.sqrt(2 * playerPulse.strength) * 0.85,
        } as CSSProperties
      }
    >
      <VgpuPlayerLightingCanvas kind="mafia-flames" />
    </span>
  );
}
