import { useFancyFeatures } from "../effects/FancyFeaturesContext.js";
import { useGraphics } from "../effects/GraphicsProvider.js";
import "./MafiaFlames.css";

/** All visible cards share one baked image. No video, per-card clock or shader. */
export function MafiaFlames() {
  const fancy = useFancyFeatures();
  const { settings } = useGraphics();
  if (!fancy || !settings.flames) return null;
  return <span aria-hidden="true" className="mafia-flame-loop" data-rate={settings.quality} />;
}
