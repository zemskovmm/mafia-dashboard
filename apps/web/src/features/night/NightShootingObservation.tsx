import { useMessages } from "../../i18n/I18nProvider.js";
import { nightMessages } from "../../i18n/messages/night.js";

export const ShotTargetIcon = ({ variant }: { readonly variant: "miss" | "hit" }) => (
  <svg
    aria-hidden="true"
    focusable="false"
    width="32"
    height="32"
    viewBox="0 0 32 32"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {variant === "miss" ? (
      <>
        <path d="M9 3h12M3 8h12" />
        <path d="M25 3h4M19 8h4" strokeWidth="3.5" />
        <circle cx="16" cy="21" r="9" />
        <circle cx="16" cy="21" r="4.5" />
        <circle cx="16" cy="21" r="1" fill="currentColor" stroke="none" />
      </>
    ) : (
      <>
        <path d="M20 4a12.65 12.65 0 1 0 8 8M17 9a7.07 7.07 0 1 0 6 6" />
        <path d="M29 3 16 16M28 8l-3 3m-1-7-3 3" />
        <circle cx="16" cy="16" r="3" fill="currentColor" stroke="none" />
      </>
    )}
  </svg>
);

export const NightShootingObservation = ({
  active,
  iconOnly,
  onToggle,
}: {
  readonly active: boolean;
  readonly iconOnly: boolean;
  readonly onToggle: () => void;
}) => {
  const { t } = useMessages(nightMessages);
  const label = t("night.multipleShooting");
  return (
    <div className="federation-shooting-observation">
      <button
        type="button"
        aria-pressed={active}
        aria-label={iconOnly ? label : undefined}
        title={iconOnly ? label : undefined}
        onClick={onToggle}
      >
        {iconOnly ? <ShotTargetIcon variant="miss" /> : label}
      </button>
    </div>
  );
};
