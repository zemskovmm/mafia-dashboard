import { useId, useRef, type ReactNode } from "react";
import { AudioLines, ChevronDown, ChevronUp, ChevronsDown, ListMusic } from "lucide-react";
import { classifyPanelSwipe } from "../game/panel-swipe.js";
import { useMessages } from "../../i18n/I18nProvider.js";
import { playersMusicMessages } from "../../i18n/messages/players-music.js";
import { localMusicMessages } from "../../i18n/messages/local-music.js";
import { musicMessages } from "../../i18n/messages/music.js";
import { LiveMusicControls } from "./LiveMusicControls.js";
import type { MusicSource } from "./music-preferences.js";

const PANEL_SWIPE_THRESHOLD = 44;
export type MusicSize = "hidden" | "player" | "playlist";

interface MusicDockProps {
  readonly source: MusicSource;
  readonly showYouTube: boolean;
  readonly size: MusicSize;
  readonly onSizeChange: (size: MusicSize) => void;
  readonly hidden?: boolean;
  readonly children: ReactNode;
  readonly isPlaying: boolean;
  readonly canFadeIn: boolean;
  readonly onFadeIn: () => void;
  readonly onQuickFadeOut: () => void;
  readonly onSlowFadeOut: () => void;
}

export const MusicDock = ({
  source,
  showYouTube,
  size,
  onSizeChange,
  hidden = false,
  children,
  isPlaying,
  canFadeIn,
  onFadeIn,
  onQuickFadeOut,
  onSlowFadeOut,
}: MusicDockProps) => {
  const { t } = useMessages(playersMusicMessages);
  const { t: fileLabel } = useMessages(localMusicMessages);
  const { t: label } = useMessages(musicMessages);
  const contentId = useId();
  const minimized = size === "hidden";
  const expanded = size === "playlist";
  const hasPlaylist = showYouTube || source !== "youtube";
  const handleLabel = minimized
    ? label("showPlayer")
    : !hasPlaylist
      ? label("hide")
      : source === "youtube"
        ? t("Music player panel handle")
        : fileLabel(source === "local" ? "Local music playlist" : "iPad files playlist");
  const title =
    minimized || !hasPlaylist ? handleLabel : label(expanded ? "closePlaylist" : "showPlaylist");
  const nextSize = minimized || expanded ? "player" : hasPlaylist ? "playlist" : "hidden";
  const touchStartRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const suppressNextClickRef = useRef(false);

  return (
    <section
      className={`music-dock youtube-dock is-compact${expanded ? " is-expanded" : ""}`}
      data-source={source}
      data-music-size={size}
      aria-label={t("Table music dock")}
      hidden={hidden}
    >
      <div
        className="music-dock-heading"
        onPointerDown={() => {
          // A fresh pointer gesture is not the previous swipe's compatibility click.
          suppressNextClickRef.current = false;
        }}
        onTouchStart={(event) => {
          const touch = event.touches.length === 1 ? event.touches[0] : null;
          touchStartRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
          suppressNextClickRef.current = !touch;
        }}
        onTouchCancel={() => {
          touchStartRef.current = null;
          suppressNextClickRef.current = true;
        }}
        onTouchEnd={(event) => {
          const start = touchStartRef.current;
          const touch = event.changedTouches[0];
          touchStartRef.current = null;
          if (!start || !touch) return;
          const end = { x: touch.clientX, y: touch.clientY };
          suppressNextClickRef.current =
            Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y)) >= PANEL_SWIPE_THRESHOLD;
          const swipe = classifyPanelSwipe(start, end, PANEL_SWIPE_THRESHOLD);
          if (swipe === "up") onSizeChange(minimized || !hasPlaylist ? "player" : "playlist");
          if (swipe === "down") onSizeChange(expanded ? "player" : "hidden");
        }}
        onClickCapture={(event) => {
          // A swipe can synthesize a click. Never swallow native keyboard activation.
          if (suppressNextClickRef.current && event.detail > 0) event.stopPropagation();
          suppressNextClickRef.current = false;
        }}
      >
        {!minimized && hasPlaylist && (
          <button
            type="button"
            className="music-hide"
            title={label(showYouTube ? "hideYouTube" : "hide")}
            aria-label={label("hide")}
            onClick={() => onSizeChange("hidden")}
          >
            <ChevronsDown aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="panel-swipe-handle music-panel-handle"
          aria-label={handleLabel}
          title={title}
          aria-controls={contentId}
          aria-expanded={hasPlaylist ? expanded : !minimized}
          onClick={() => onSizeChange(nextSize)}
        >
          {minimized || !hasPlaylist ? (
            <>
              <AudioLines aria-hidden="true" className="music-mark" />
              <span aria-hidden="true" />
            </>
          ) : (
            <>
              <ListMusic aria-hidden="true" />
              {fileLabel("Playlist")}
              {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronUp aria-hidden="true" />}
            </>
          )}
        </button>
      </div>
      <div
        className="music-dock-content"
        id={contentId}
        inert={minimized}
        aria-hidden={minimized}
        hidden={minimized}
      >
        {children}
        {showYouTube && (
          <LiveMusicControls
            isPlaying={isPlaying}
            canFadeIn={canFadeIn}
            onFadeIn={onFadeIn}
            onQuickFadeOut={onQuickFadeOut}
            onSlowFadeOut={onSlowFadeOut}
          />
        )}
      </div>
    </section>
  );
};
