import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMessages } from "../../i18n/I18nProvider.js";
import { messages } from "./messages.js";
import { captureRoom, savedAudio, savedTakes, type Take } from "./recording.js";

export function useRoom(owner: string, open: boolean, hidden: boolean, live: boolean) {
  const { t, formatDateTime } = useMessages(messages);
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState<"idle" | "waiting" | "recording" | "saving">("idle");
  const permission = useRef(false);
  const [problem, setProblem] = useState<"micError" | "lost" | null>(null);
  const [unbacked, setUnbacked] = useState<string[]>([]);
  const [takes, setTakes] = useState<Take[]>([]);
  const stopRef = useRef<(() => void) | null>(null);
  const request = useRef(0);
  const stop = useCallback(() => {
    permission.current = false;
    request.current++;
    const finish = stopRef.current;
    stopRef.current = null;
    if (finish) {
      setStatus("saving");
      finish();
    } else setStatus((current) => (current === "waiting" ? "idle" : current));
    setConsent(false);
  }, []);
  useLayoutEffect(() => {
    if (hidden) stop();
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      request.current++;
      stopRef.current?.();
      stopRef.current = null;
    };
  }, [hidden, stop]);
  useLayoutEffect(() => {
    if (!open || !live) {
      permission.current = false;
      setConsent(false);
      // Dismissal cancels permission, not an established recording.
      if (status === "waiting") stop();
    }
  }, [live, open, status, stop]);
  useEffect(() => {
    if (!open) return;
    let stale = false;
    void savedTakes(owner)
      .then((saved) => {
        if (!stale)
          setTakes((local) => [
            ...local,
            ...saved.reverse().filter((take) => !local.some((item) => item.id === take.id)),
          ]);
      })
      .catch(() => {
        /* Recording can still be exported if the browser blocks storage. */
      });
    return () => {
      stale = true;
    };
  }, [owner, open]);
  const start = async () => {
    if (!permission.current || !consent || status !== "idle" || !open || !live) return;
    permission.current = false;
    const ticket = ++request.current;
    setConsent(false);
    setProblem(null);
    setStatus("waiting");
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (ticket !== request.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      stopRef.current = captureRoom(
        owner,
        stream,
        (id) => setUnbacked((previous) => [...previous, id]),
        (take) => {
          stopRef.current = null;
          setStatus("idle");
          if (!take?.complete) setProblem("lost");
          if (take)
            setTakes((previous) => [take, ...previous.filter((other) => other.id !== take.id)]);
        },
      );
      setStatus("recording");
    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      if (ticket === request.current) {
        setStatus("idle");
        setProblem("micError");
      }
    }
  };
  const download = async (take: Take) => {
    const ticket = request.current;
    try {
      const blob = await savedAudio(owner, take);
      if (ticket !== request.current) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `atlas-room-${take.id.replaceAll(":", "-")}.${take.type.includes("mp4") ? "m4a" : take.type.includes("ogg") ? "ogg" : "webm"}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      setProblem("lost");
    }
  };
  const active = status !== "idle" && (
    <button
      type="button"
      className="atlas-recorder"
      disabled={status === "saving"}
      onClick={stop}
      aria-label={status === "recording" ? t("finish") : t(status)}
      title={status === "recording" ? t("finish") : t(status)}
    >
      {open
        ? t(status)
        : status === "recording"
          ? t("recordingShort")
          : status === "waiting"
            ? "×"
            : "…"}
    </button>
  );
  return {
    active,
    status,
    consent,
    start,
    stop,
    warning: [problem && t(problem), unbacked.length > 0 && t("storageError")]
      .filter(Boolean)
      .join(" "),
    settings: (
      <section className="atlas-room">
        <strong>{t("record")}</strong>
        <small>{t("privacy")}</small>
        {status === "idle" && (
          <>
            <label>
              <input
                type="checkbox"
                disabled={!live}
                checked={consent}
                onChange={(event) => {
                  permission.current = event.target.checked;
                  setConsent(event.target.checked);
                }}
              />
              {t("consent")}
            </label>
            <button type="button" disabled={!consent || !live} onClick={() => void start()}>
              {t("start")}
            </button>
          </>
        )}
        {status === "idle" &&
          takes.map((take) => (
            <button type="button" key={take.id} onClick={() => void download(take)}>
              {t("download")} · {formatDateTime(take.id)}
              {!take.complete ? ` · ${t("partial")}` : ""}
              {unbacked.includes(take.id) ? ` · ${t("noBackup")}` : ""}
            </button>
          ))}
      </section>
    ),
  };
}
