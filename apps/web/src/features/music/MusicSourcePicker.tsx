import { useMessages } from "../../i18n/I18nProvider.js";
import { localMusicMessages } from "../../i18n/messages/local-music.js";
import { MUSIC_SOURCES, type MusicSource } from "./music-preferences.js";

export const MusicSourcePicker = ({
  source,
  onChange,
}: {
  readonly source: MusicSource;
  readonly onChange: (source: MusicSource) => void;
}) => {
  const { t } = useMessages(localMusicMessages);
  const labels = { local: t("Local music"), ipad: t("iPad files"), youtube: "YouTube Music" };
  return (
    <fieldset className="music-source-switch">
      <legend>{t("Music source")}</legend>
      {MUSIC_SOURCES.map((item) => (
        <button
          key={item}
          type="button"
          aria-pressed={item === source}
          onClick={() => onChange(item)}
        >
          {labels[item]}
        </button>
      ))}
    </fieldset>
  );
};
