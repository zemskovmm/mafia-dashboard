import type { Message } from "./types.js";

const en = {
  showPlayer: "Show music player",
  showPlaylist: "Show playlist",
  closePlaylist: "Close playlist",
  hide: "Hide music",
  hideYouTube: "Hide music and pause YouTube",
  previous: "Previous track",
  play: "Play track",
  pause: "Pause track",
  next: "Next track",
} as const satisfies Record<string, Message>;

const ru = {
  showPlayer: "Показать проигрыватель",
  showPlaylist: "Показать плейлист",
  closePlaylist: "Свернуть плейлист",
  hide: "Свернуть музыку",
  hideYouTube: "Свернуть музыку и приостановить YouTube",
  previous: "Предыдущий трек",
  play: "Воспроизвести",
  pause: "Пауза",
  next: "Следующий трек",
} as const satisfies Record<keyof typeof en, Message>;

export const musicMessages = { en, ru } as const;
