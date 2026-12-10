import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMessages } from "../../i18n/I18nProvider.js";
import { musicSeekMessages } from "../../i18n/messages/music-seek.js";

interface MusicSeekBarProps {
  readonly label: string;
  readonly position: number;
  readonly duration: number;
  readonly disabled?: boolean;
  readonly onSeek: (seconds: number) => void;
}

export const MusicSeekBar = ({
  label,
  position,
  duration,
  disabled,
  onSeek,
}: MusicSeekBarProps) => {
  const { locale, t } = useMessages(musicSeekMessages);
  const inputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const max = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const unavailable = disabled === true || max === 0;
  const current = Number.isFinite(position) ? Math.min(max, Math.max(0, position)) : 0;
  const value = unavailable || preview === null ? current : Math.min(max, preview);
  const format = useMemo(() => {
    const digits = new Intl.NumberFormat(locale, { useGrouping: false });
    const pair = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false });
    return (seconds: number) => {
      const whole = Math.floor(seconds);
      const hours = Math.floor(whole / 3600);
      const minutes = Math.floor(whole / 60) % 60;
      const tail = pair.format(whole % 60);
      return hours > 0
        ? `${digits.format(hours)}:${pair.format(minutes)}:${tail}`
        : `${digits.format(minutes)}:${tail}`;
    };
  }, [locale]);
  const elapsed = max > 0 ? format(value) : "–:––";
  const total = max > 0 ? format(max) : "–:––";

  // Native input events preview the thumb; native change commits the drag or keyboard edit.
  // React's onChange for a range fires during the drag as well.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (input === null || unavailable) return undefined;
    const commit = () => {
      const seconds = input.valueAsNumber;
      setPreview(null);
      if (Number.isFinite(seconds)) onSeek(Math.min(max, Math.max(0, seconds)));
    };
    input.addEventListener("change", commit);
    return () => input.removeEventListener("change", commit);
  }, [max, onSeek, unavailable]);

  return (
    <div className="music-seek-bar">
      <input
        ref={inputRef}
        type="range"
        min={0}
        max={max}
        step="any"
        value={value}
        disabled={unavailable}
        aria-label={label}
        aria-valuetext={
          max > 0 ? t("{elapsed} of {total}", { elapsed, total }) : t("Track position unavailable")
        }
        onInput={(event) => {
          const seconds = event.currentTarget.valueAsNumber;
          if (!unavailable && Number.isFinite(seconds)) setPreview(seconds);
        }}
        onBlur={() => setPreview(null)}
        onPointerCancel={() => setPreview(null)}
      />
      <span className="music-seek-bar-time" aria-hidden="true">
        {elapsed} / {total}
      </span>
    </div>
  );
};
