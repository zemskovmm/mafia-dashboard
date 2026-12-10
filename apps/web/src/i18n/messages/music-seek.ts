import type { FeatureMessages } from "../I18nProvider.js";

export const musicSeekMessages = {
  en: {
    "Track position": "Track position",
    "{elapsed} of {total}": "{elapsed} of {total}",
    "Track position unavailable": "Track position unavailable",
  },
  ru: {
    "Track position": "Позиция в треке",
    "{elapsed} of {total}": "{elapsed} из {total}",
    "Track position unavailable": "Позиция в треке недоступна",
  },
} satisfies FeatureMessages<
  "Track position" | "{elapsed} of {total}" | "Track position unavailable"
>;
