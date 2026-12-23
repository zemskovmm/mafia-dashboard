import { useMessages } from "../../i18n/I18nProvider.js";
import { messages } from "./messages.js";

export const soundCheck = ["morning", "player1", "minute"];

export function CuePace({
  brisk,
  onChange,
}: {
  brisk: boolean;
  onChange: (value: boolean) => void;
}) {
  const { t } = useMessages(messages);
  return (
    <>
      {(["original", "brisk"] as const).map((pace) => {
        const selected = brisk === (pace === "brisk");
        return (
          <button
            key={pace}
            type="button"
            aria-pressed={selected}
            className={selected ? "atlas-enable" : undefined}
            onClick={() => onChange(pace === "brisk")}
          >
            {t(pace)}
          </button>
        );
      })}
    </>
  );
}
