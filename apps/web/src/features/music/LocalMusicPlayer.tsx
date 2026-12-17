import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { useMessages } from "../../i18n/I18nProvider.js";
import { localMusicMessages } from "../../i18n/messages/local-music.js";
import { musicMessages } from "../../i18n/messages/music.js";
import { LocalAudio, idleLocalPlayback } from "./local-audio.js";
import {
  appendLocalTracks,
  readLocalPlaylist,
  removeLocalTrack,
  type FileDeck,
  type LocalTrack,
} from "./local-music-library.js";
import { MusicSeekBar } from "./MusicSeekBar.js";
import { LiveMusicControls } from "./LiveMusicControls.js";

interface LocalMusicPlayerProps {
  readonly libraryKey: string;
  readonly deck?: FileDeck;
  readonly expanded: boolean;
}

type StorageError =
  | "Could not read the local playlist."
  | "Could not save the selected files on this device."
  | "Could not remove the track from the local playlist.";

type LibraryOperation = (key: string) => Promise<readonly LocalTrack[]>;

export const LocalMusicPlayer = ({
  libraryKey,
  deck = "local",
  expanded,
}: LocalMusicPlayerProps) => {
  const { t } = useMessages(localMusicMessages);
  const { t: label } = useMessages(musicMessages);
  const title = t(deck === "local" ? "Local music" : "iPad files");
  const mediaRef = useRef<HTMLAudioElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const storageRef = useRef<(operation: LibraryOperation, error: StorageError) => void>(null);
  const audioRef = useRef<LocalAudio>(null);
  const [tracks, setTracks] = useState<readonly LocalTrack[]>([]);
  const [playback, setPlayback] = useState(idleLocalPlayback);
  const [busy, setBusy] = useState(true);
  const [hasPlaylist, setHasPlaylist] = useState(false);
  const [storageError, setStorageError] = useState<StorageError | null>(null);

  useEffect(() => {
    const media = mediaRef.current;
    if (media === null) return;
    let snapshot: readonly LocalTrack[] = [];
    let pending = false;
    const audio = new LocalAudio(media, setPlayback, (id) => {
      const index = snapshot.findIndex((track) => track.id === id);
      return index < 0 ? null : (snapshot[index + 1] ?? null);
    });
    audioRef.current = audio;
    setTracks([]);
    setPlayback(idleLocalPlayback);
    setHasPlaylist(false);

    const run = async (operation: LibraryOperation, error: StorageError) => {
      if (pending) return;
      pending = true;
      setBusy(true);
      setStorageError(null);
      try {
        const next = await operation(libraryKey);
        if (audioRef.current !== audio) return;
        const currentId = audio.track?.id;
        const oldIndex = snapshot.findIndex(({ id }) => id === currentId);
        snapshot = next;
        setTracks(next);
        setHasPlaylist(true);
        // Storage returns freshly cloned File objects. Preserve the active
        // source, time, play state and fade whenever its occurrence survives.
        if (!next.some(({ id }) => id === currentId))
          audio.cue(next[Math.min(Math.max(0, oldIndex), next.length - 1)] ?? null);
      } catch {
        if (audioRef.current === audio) setStorageError(error);
      } finally {
        pending = false;
        if (audioRef.current === audio) setBusy(false);
      }
    };
    storageRef.current = (operation, error) => void run(operation, error);
    storageRef.current(readLocalPlaylist, "Could not read the local playlist.");
    return () => {
      storageRef.current = null;
      audioRef.current = null;
      audio.dispose();
    };
  }, [libraryKey]);

  const addTracks = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    if (files.length === 0) return;
    // Clear after capturing the selection, so the same file can be added again.
    event.currentTarget.value = "";
    storageRef.current?.(
      (key) => appendLocalTracks(key, files),
      "Could not save the selected files on this device.",
    );
  };
  const current = playback.track;
  const index = tracks.findIndex((track) => track.id === current?.id);
  const previous = tracks[index - 1];
  const next = index < 0 ? undefined : tracks[index + 1];
  const paused = playback.status === "paused";
  const seek = useCallback(
    (seconds: number) => {
      const audio = audioRef.current;
      if (audio && current && audio.track?.id === current.id) audio.seek(seconds);
    },
    [current],
  );
  const playbackError =
    playback.error === "fade"
      ? t("Local music fading is unavailable in this browser.")
      : playback.error !== null && current !== null
        ? t(playback.error === "seek" ? "Could not seek in {track}." : "Could not play {track}.", {
            track: current.file.name,
          })
        : null;

  return (
    <section className="local-music-player" data-deck={deck} aria-label={title}>
      <header className="local-music-heading">
        <h2>{title}</h2>
        {current !== null && (
          <p className="local-music-current" title={current.file.name}>
            {current.file.name}
          </p>
        )}
        {hasPlaylist && !expanded && current === null && <p>{t("No local tracks yet.")}</p>}
        <div className="local-music-transport">
          <button
            type="button"
            aria-label={label("previous")}
            disabled={!previous}
            onClick={() => previous && audioRef.current?.play(previous)}
          >
            <SkipBack aria-hidden="true" />
          </button>
          <button
            type="button"
            className="local-music-play"
            aria-label={label(paused ? "play" : "pause")}
            disabled={!current}
            onClick={() => {
              if (!paused) audioRef.current?.pause();
              else if (current) audioRef.current?.play(current);
            }}
          >
            {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
          </button>
          <button
            type="button"
            aria-label={label("next")}
            disabled={!next}
            onClick={() => next && audioRef.current?.play(next)}
          >
            <SkipForward aria-hidden="true" />
          </button>
        </div>
        {storageError !== null && <p role="alert">{t(storageError)}</p>}
        {playbackError !== null && <p role="alert">{playbackError}</p>}
      </header>
      <div className="local-music-playlist" hidden={!expanded}>
        {expanded && (
          <>
            {busy && !hasPlaylist && <p role="status">{t("Loading local playlist…")}</p>}
            {hasPlaylist && tracks.length === 0 && <p>{t("No local tracks yet.")}</p>}
            {tracks.length > 0 && (
              <ol role="list">
                {tracks.map((track) => {
                  const name = track.file.name;
                  const selected = track.id === current?.id;
                  return (
                    <li className="local-music-track" key={track.id} aria-current={selected}>
                      <span title={name}>{name}</span>
                      <button
                        type="button"
                        aria-label={t("Select {track}", { track: name })}
                        disabled={selected || playback.status !== "paused"}
                        onClick={() => audioRef.current?.cue(track)}
                      >
                        {t("Select")}
                      </button>
                      <button
                        type="button"
                        aria-label={t("Play now: {track}", { track: name })}
                        disabled={selected && playback.status === "starting"}
                        onClick={() => audioRef.current?.play(track)}
                      >
                        {t("Play now")}
                      </button>
                      <button
                        type="button"
                        aria-label={t("Remove {track}", { track: name })}
                        disabled={busy}
                        onClick={() =>
                          storageRef.current?.(
                            (key) => removeLocalTrack(key, track.id),
                            "Could not remove the track from the local playlist.",
                          )
                        }
                      >
                        {t("Remove")}
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
            {storageError === "Could not read the local playlist." && (
              <button
                type="button"
                disabled={busy}
                onClick={() => storageRef.current?.(readLocalPlaylist, storageError)}
              >
                {t("Retry reading playlist")}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => pickerRef.current?.click()}>
              {t("Add music")}
            </button>
            <input
              hidden
              ref={pickerRef}
              type="file"
              accept="audio/*,.aac,.aif,.aiff,.flac,.m4a,.mp3,.ogg,.opus,.wav"
              multiple
              onChange={addTracks}
            />
          </>
        )}
      </div>
      <audio ref={mediaRef} preload="metadata" hidden />
      <MusicSeekBar
        key={current?.id ?? "empty"}
        label={t(deck === "local" ? "Local music position" : "iPad files position")}
        position={playback.position}
        duration={playback.duration}
        disabled={!playback.seekable || playback.status === "starting"}
        onSeek={seek}
      />
      <LiveMusicControls
        labels={{
          region: t(deck === "local" ? "Local music controls" : "iPad files controls"),
          fadeIn: t(deck === "local" ? "Fade in local music" : "Fade in iPad files"),
          quick: t(deck === "local" ? "Quick fade out local music" : "Quick fade out iPad files"),
          slow: t(deck === "local" ? "Slow fade out local music" : "Slow fade out iPad files"),
        }}
        canFadeIn={current !== null && playback.status === "paused"}
        isPlaying={playback.status === "playing"}
        onFadeIn={() => current !== null && audioRef.current?.play(current, true)}
        onQuickFadeOut={() => audioRef.current?.fadeOut(500)}
        onSlowFadeOut={() => audioRef.current?.fadeOut(3_000)}
      />
    </section>
  );
};
