import { useMessages } from "../../i18n/I18nProvider.js";
import { graphicsMessages } from "../../i18n/messages/graphics.js";
import { useGraphics } from "../effects/GraphicsProvider.js";
import { effects, qualities } from "../effects/graphics-settings.js";
import { DeveloperSettingToggle } from "./DeveloperSettingToggle.js";
import "./GraphicsControls.css";

export function GraphicsControls() {
  const { t } = useMessages(graphicsMessages);
  const { settings, change } = useGraphics();
  return (
    <div className="graphics-controls">
      <label>
        <strong>{t("quality")}</strong>
        <select
          aria-label={t("quality")}
          aria-describedby="graphics-quality-help"
          value={settings.quality}
          onChange={(event) => {
            const quality = qualities.find((value) => value === event.currentTarget.value);
            if (quality) change({ ...settings, quality });
          }}
        >
          {qualities.map((quality) => (
            <option key={quality} value={quality}>
              {t(quality)}
            </option>
          ))}
        </select>
      </label>
      <p className="dev-disclosure-help" id="graphics-quality-help">
        {t(`${settings.quality}Help`)}
      </p>
      <details className="dev-disclosure">
        <summary>{t("individual")}</summary>
        <div className="dev-disclosure-fields">
          <p className="dev-disclosure-help">{t("hint")}</p>
          {effects.map((key) => (
            <DeveloperSettingToggle
              key={key}
              title={t(key)}
              ariaLabel={t(key)}
              pressed={settings[key]}
              stateLabel={t(settings[key] ? "on" : "off")}
              onClick={() => change({ ...settings, [key]: !settings[key] })}
            />
          ))}
        </div>
      </details>
    </div>
  );
}
