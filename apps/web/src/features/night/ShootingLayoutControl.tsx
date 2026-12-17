import { useMessages } from "../../i18n/I18nProvider.js";
import { nightMessages } from "../../i18n/messages/night.js";
import { shootingLayout, shootingLayouts, type ShootingLayout } from "./shooting-layout.js";

export const ShootingLayoutControl = ({
  value,
  onChange,
}: {
  readonly value: ShootingLayout;
  readonly onChange: (layout: ShootingLayout) => void;
}) => {
  const { t } = useMessages(nightMessages);
  return (
    <label className="player-card-style-field">
      <span>{t("night.layout")}</span>
      <select
        value={value}
        onChange={(event) => onChange(shootingLayout(event.currentTarget.value))}
      >
        {shootingLayouts.map((layout) => (
          <option value={layout} key={layout}>
            {t(`night.layout.${layout}`)}
          </option>
        ))}
      </select>
    </label>
  );
};
